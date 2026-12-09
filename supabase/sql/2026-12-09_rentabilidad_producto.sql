-- ═══════════════════════════════════════════════════════════════════════════
-- INVENTARIO · RENTABILIDAD POR PRODUCTO · v1 (09-dic-2026)
-- Pedido de JP (09-12-2026): análisis de rentabilidad por producto en el ERP
-- para advertir y corregir.
--
-- Decisiones de JP (Gate 1, 09-12-2026)
--  · Vive en la app Inventario, módulo "Rentabilidad".
--  · El margen realizado usa el costo histórico de BSALE por SKU (reporte
--    "Detalle de ventas"). Mientras un mes no esté cargado por SKU, el costo
--    se estima con el costo actual y queda marcado como estimado.
--  · Alerta de margen bajo: bajo 20 %, ajustable por categoría. Bajo 0 %
--    siempre alerta.
--  · Ven costos y márgenes solo dirección y analistas: roles globales admin,
--    dir_general, dir_negocios, jefe_admin_finanzas y analista. Sin jefes de
--    tienda, cajeros ni vendedores. La Jefa de Adm. y Finanzas recibe acceso
--    a la app Inventario.
--
-- Tres lentes
--  1. Margen realizado (v_rent_sku_mes): lo que pasó, mes a mes. Venta por SKU
--     del sync diario (cuadra al peso con el libro de ventas ene–oct 2026) y
--     costo real de BSALE cuando el mes está cargado por SKU; si no, estimado
--     con el costo actual. En los meses cargados cuadra con el EERR.
--  2. Margen vigente (v_rent_vigente): precio realizado de los últimos 90 días
--     contra el costo actual. Es lo que se corrige hoy.
--  3. Margen a reposición: ese mismo precio contra el costo del próximo lote
--     (último costeo final de importación o última OC nacional).
--
-- Costo actual por SKU y sucursal (el más reciente y más cercano gana)
--  PMP BSALE de la sucursal (Excel de stock en Compras) o último costo real de
--  venta (Detalle de ventas) → PMP del CD → PMP promedio de la red → maestro
--  de Compras → kardex PMP. Los kits se costean con su receta (componentes).
--
-- Segmentos: primera, segunda selección, kits, mayorista (ventas del CD) y
-- servicios (líneas DESPACHO…). Los servicios no llevan costo de producto.
--
-- Solo crea objetos nuevos: no modifica tablas, vistas ni funciones
-- existentes. Lo único que toca fuera de lo nuevo es el acceso de la Jefa de
-- Adm. y Finanzas a la app Inventario (§ 6).
-- Escrito sin "SELECT ... INTO" dentro de funciones: el SQL Editor de
-- Supabase lo confunde con la creación de una tabla.
-- Rollback: 2026-12-09_rentabilidad_producto_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. Quién ve y quién configura ─────────────────────────────────────────
create or replace function public.fn_rent_puede_ver()
returns boolean language sql stable security definer set search_path = public as $fn$
  select coalesce(fn_rol_actual() in ('admin', 'admin_sistema', 'dir_general', 'dir_negocios', 'jefe_admin_finanzas', 'analista'), false)
$fn$;

create or replace function public.fn_rent_puede_configurar()
returns boolean language sql stable security definer set search_path = public as $fn$
  select coalesce(fn_rol_actual() in ('admin', 'admin_sistema', 'dir_general', 'dir_negocios', 'jefe_admin_finanzas'), false)
$fn$;

-- ─── 2. Tablas ─────────────────────────────────────────────────────────────
-- Reglas de las alertas (una sola fila)
create table if not exists public.rent_config (
  id                   int primary key default 1 check (id = 1),
  margen_min           numeric not null default 0.20 check (margen_min > -1 and margen_min < 1),
  margen_min_mayorista numeric check (margen_min_mayorista is null or (margen_min_mayorista > -1 and margen_min_mayorista < 1)),
  dias_ventana         int not null default 90 check (dias_ventana between 14 and 365),
  venta_min_alerta     numeric not null default 100000 check (venta_min_alerta >= 0),
  ratio_error_dato     numeric not null default 3 check (ratio_error_dato > 1),
  pct_costo_minimo     numeric not null default 0.05 check (pct_costo_minimo >= 0 and pct_costo_minimo < 1),
  dev_alta_pct         numeric not null default 0.20 check (dev_alta_pct > 0 and dev_alta_pct <= 1),
  dev_min_unid         int not null default 3 check (dev_min_unid >= 1),
  actualizado_at       timestamptz not null default now(),
  actualizado_por      text
);
insert into public.rent_config (id) values (1) on conflict (id) do nothing;
comment on table public.rent_config is
  'Rentabilidad por producto: reglas de las alertas. margen_min 0.20 = 20 % (decisión de JP, 09-12-2026). margen_min_mayorista null = igual al general. venta_min_alerta: venta (o devolución) neta mínima en la ventana para alertar margen bajo, reposición, sin costo y devolución; bajo costo y error de dato alertan siempre. dev_alta_pct 0.20: 6 veces la devolución promedio de la empresa (3,3 % de las unidades en sep–dic 2026).';

-- Margen mínimo propio de una categoría (si no hay fila, rige el general)
create table if not exists public.rent_margen_tipo (
  tipo_producto   text primary key,
  margen_min      numeric not null check (margen_min > -1 and margen_min < 1),
  nota            text,
  actualizado_at  timestamptz not null default now(),
  actualizado_por text
);

-- Detalle de ventas de BSALE agregado por período × sucursal × SKU (costo histórico real)
create table if not exists public.bsale_ventas_sku_mes (
  periodo       text not null check (periodo ~ '^\d{4}-\d{2}$'),
  sucursal_id   text not null,
  sku           text not null,
  producto      text,
  tipo_producto text,
  qty           numeric not null default 0,
  venta_neta    numeric not null default 0,
  costo_real    numeric not null default 0,
  lineas        int,
  docs          int,
  archivo       text,
  cargado_at    timestamptz not null default now(),
  cargado_por   text,
  primary key (periodo, sucursal_id, sku)
);
comment on table public.bsale_ventas_sku_mes is
  'Detalle de ventas de BSALE por SKU: el costo con que BSALE registró cada venta. Se llena desde Finanzas › Contabilidad › Control de ventas, junto con bsale_ventas_control. Cada carga reemplaza completo cada par período × sucursal del archivo.';

-- Gestión de las alertas: qué se decidió con cada una
create table if not exists public.rent_alerta_gestion (
  sku             text not null,
  canal           text not null check (canal in ('tiendas', 'mayorista')),
  tipo            text not null check (tipo in ('error_dato', 'sin_costo', 'bajo_costo', 'margen_bajo', 'reposicion', 'devolucion')),
  estado          text not null default 'abierta' check (estado in ('abierta', 'en_gestion', 'resuelta', 'descartada')),
  accion          text,
  responsable     text,
  nota            text,
  creado_at       timestamptz not null default now(),
  actualizado_at  timestamptz not null default now(),
  actualizado_por text,
  primary key (sku, canal, tipo)
);

create table if not exists public.rent_alerta_log (
  id           bigserial primary key,
  sku          text not null,
  canal        text not null,
  tipo         text not null,
  estado_desde text,
  estado_hasta text not null,
  accion       text,
  responsable  text,
  nota         text,
  usuario      text,
  at           timestamptz not null default now()
);
create index if not exists rent_alerta_log_sku_idx on public.rent_alerta_log (sku, canal, tipo, at desc);

-- Lectura solo para quien ve rentabilidad; escritura solo por las funciones (§ 5)
alter table public.rent_config          enable row level security;
alter table public.rent_margen_tipo     enable row level security;
alter table public.bsale_ventas_sku_mes enable row level security;
alter table public.rent_alerta_gestion  enable row level security;
alter table public.rent_alerta_log      enable row level security;

drop policy if exists rent_config_ver on public.rent_config;
create policy rent_config_ver on public.rent_config for select to authenticated using (fn_rent_puede_ver());
drop policy if exists rent_margen_tipo_ver on public.rent_margen_tipo;
create policy rent_margen_tipo_ver on public.rent_margen_tipo for select to authenticated using (fn_rent_puede_ver());
drop policy if exists bsale_ventas_sku_mes_ver on public.bsale_ventas_sku_mes;
create policy bsale_ventas_sku_mes_ver on public.bsale_ventas_sku_mes for select to authenticated
  using (fn_rent_puede_ver() or fn_puede_operar_contabilidad());
drop policy if exists rent_alerta_gestion_ver on public.rent_alerta_gestion;
create policy rent_alerta_gestion_ver on public.rent_alerta_gestion for select to authenticated using (fn_rent_puede_ver());
drop policy if exists rent_alerta_log_ver on public.rent_alerta_log;
create policy rent_alerta_log_ver on public.rent_alerta_log for select to authenticated using (fn_rent_puede_ver());

revoke all on public.rent_config, public.rent_margen_tipo, public.bsale_ventas_sku_mes,
              public.rent_alerta_gestion, public.rent_alerta_log from anon;
revoke insert, update, delete, truncate on public.rent_config, public.rent_margen_tipo, public.bsale_ventas_sku_mes,
              public.rent_alerta_gestion, public.rent_alerta_log from authenticated;
grant select on public.rent_config, public.rent_margen_tipo, public.bsale_ventas_sku_mes,
              public.rent_alerta_gestion, public.rent_alerta_log to authenticated;
revoke all on sequence public.rent_alerta_log_id_seq from anon, authenticated;

-- ─── 3. Producto y costos ──────────────────────────────────────────────────
-- Producto: nombre, categoría, familia y clase (primera, segunda, kit, servicio)
create or replace view public.v_rent_producto with (security_invoker = on) as
with u as (
  select upper(trim(sku)) as sku from public.inv_sku_meta where nullif(trim(sku), '') is not null
  union select upper(trim(sku)) from public.productos where nullif(trim(sku), '') is not null
  union select upper(trim(sku)) from public.inv_ventas_mes where nullif(trim(sku), '') is not null
  union select sku from public.bsale_ventas_sku_mes
),
p as (
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku,
         nullif(trim(producto), '') as producto, nullif(upper(trim(tipo_producto)), '') as tipo
  from public.productos where nullif(trim(sku), '') is not null
  order by upper(trim(sku)), (nullif(trim(tipo_producto), '') is null), updated_at desc nulls last
),
m as (
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku,
         nullif(trim(producto), '') as producto, nullif(upper(trim(tipo_producto)), '') as tipo,
         nullif(trim(marca), '') as marca, activo
  from public.inv_sku_meta where nullif(trim(sku), '') is not null
  order by upper(trim(sku)), updated_at desc nulls last
),
b as (
  select distinct on (sku) sku, nullif(trim(producto), '') as producto, nullif(upper(trim(tipo_producto)), '') as tipo
  from public.bsale_ventas_sku_mes order by sku, periodo desc
),
k as (select distinct upper(trim(kit_sku)) as sku from public.bsale_kits where coalesce(es_kit, true)),
x as (
  select u.sku,
         coalesce(p.producto, m.producto, b.producto, u.sku) as producto,
         coalesce(p.tipo, m.tipo, b.tipo, 'SIN TIPO') as tipo,
         m.marca, coalesce(m.activo, true) as activo, (k.sku is not null) as es_kit
  from u left join p using (sku) left join m using (sku) left join b using (sku) left join k using (sku)
),
y as (
  select x.*,
         case when producto ilike 'DESPACHO%' then 'SERVICIOS'
              when es_kit and tipo in ('SIN TIPO', 'GENERAL') then 'KITS'
              else tipo end as tipo_producto,
         case when producto ilike 'DESPACHO%' then 'servicio'
              when es_kit then 'kit'
              when tipo like '%SEGUNDA SELECCI%' or producto ~* '(2DA|SEGUNDA)\.?\s*SELECCI' then 'segunda'
              else 'primera' end as clase
  from x
)
select sku, producto, tipo_producto, public.fn_inv_familia(tipo_producto) as familia, marca, activo, es_kit, clase
from y
where public.fn_rent_puede_ver();

-- Costo actual por SKU y sucursal (para estimar y para el margen vigente)
create or replace view public.v_rent_costo_actual with (security_invoker = on) as
with suc(sucursal_id) as (values ('suc-lg'), ('suc-la'), ('suc-maipu'), ('suc-mp')),
pr as (select sku, es_kit from public.v_rent_producto),
ps as (   -- PMP de BSALE de la sucursal (Excel de stock cargado en Compras)
  select distinct on (upper(trim(sku)), sucursal) upper(trim(sku)) as sku, sucursal as sucursal_id,
         costo_unitario as cu, coalesce(sync_date, updated_at::date) as fecha
  from public.productos_sucursal
  where costo_unitario > 0 and nullif(trim(sku), '') is not null
  order by upper(trim(sku)), sucursal, sync_date desc nulls last, updated_at desc nulls last
),
ru as (   -- último costo real de venta en la sucursal (Detalle de ventas)
  select distinct on (sku, sucursal_id) sku, sucursal_id, costo_real / qty as cu,
         (to_date(periodo, 'YYYY-MM') + interval '1 month' - interval '1 day')::date as fecha
  from public.bsale_ventas_sku_mes
  where qty > 0 and costo_real > 0
  order by sku, sucursal_id, periodo desc
),
loc as (
  select coalesce(ps.sku, ru.sku) as sku, coalesce(ps.sucursal_id, ru.sucursal_id) as sucursal_id,
         (ru.fecha is not null and (ps.fecha is null or ru.fecha > ps.fecha)) as usa_real,
         ps.cu as cu_ps, ps.fecha as f_ps, ru.cu as cu_ru, ru.fecha as f_ru
  from ps full join ru on ru.sku = ps.sku and ru.sucursal_id = ps.sucursal_id
),
l2 as (
  select sku, sucursal_id,
         case when usa_real then cu_ru else cu_ps end as cu,
         case when usa_real then 'real_ultimo' else 'pmp_sucursal' end as fuente,
         case when usa_real then f_ru else f_ps end as fecha
  from loc
),
cd  as (select sku, cu, fecha from l2 where sucursal_id = 'suc-mp'),
red as (select sku, avg(cu) as cu, max(fecha) as fecha from l2 group by sku),
erp as (
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku, costo_unitario as cu, updated_at::date as fecha
  from public.productos where costo_unitario > 0 and nullif(trim(sku), '') is not null
  order by upper(trim(sku)), updated_at desc nulls last
),
kdx as (
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku, pmp as cu,
         (to_date(periodo, 'YYYY-MM') + interval '1 month' - interval '1 day')::date as fecha
  from public.inv_kardex_pmp where pmp > 0
  order by upper(trim(sku)), periodo desc
),
base as (
  select pr.sku, s.sucursal_id, pr.es_kit,
         coalesce(l.cu, cd.cu, red.cu, erp.cu, kdx.cu) as cu,
         case when l.cu is not null then l.fuente when cd.cu is not null then 'pmp_cd' when red.cu is not null then 'pmp_red'
              when erp.cu is not null then 'maestro' when kdx.cu is not null then 'kardex' end as fuente,
         case when l.cu is not null then l.fecha when cd.cu is not null then cd.fecha when red.cu is not null then red.fecha
              when erp.cu is not null then erp.fecha else kdx.fecha end as fecha
  from pr cross join suc s
  left join l2 l on l.sku = pr.sku and l.sucursal_id = s.sucursal_id
  left join cd  on cd.sku  = pr.sku
  left join red on red.sku = pr.sku
  left join erp on erp.sku = pr.sku
  left join kdx on kdx.sku = pr.sku
),
kit as (  -- receta: suma de componentes a su costo en la misma sucursal; solo si todos tienen costo
  select upper(trim(c.kit_sku)) as sku, s.sucursal_id,
         sum(c.cantidad * b.cu) as cu, bool_and(coalesce(b.cu, 0) > 0) as completo, min(b.fecha) as fecha
  from public.bsale_kit_componentes c
  cross join suc s
  left join base b on b.sku = upper(trim(c.componente_sku)) and b.sucursal_id = s.sucursal_id
  group by 1, 2
)
select b.sku, b.sucursal_id,
       case when b.es_kit and coalesce(b.fuente, '') <> 'real_ultimo' and k.completo then k.cu    else b.cu     end as costo_unit,
       case when b.es_kit and coalesce(b.fuente, '') <> 'real_ultimo' and k.completo then 'receta_kit' else b.fuente end as fuente,
       case when b.es_kit and coalesce(b.fuente, '') <> 'real_ultimo' and k.completo then k.fecha else b.fecha  end as fecha_costo
from base b
left join kit k on k.sku = b.sku and k.sucursal_id = b.sucursal_id
where public.fn_rent_puede_ver();

-- Costo de reposición por SKU: el costo del próximo lote
create or replace view public.v_rent_costo_reposicion with (security_invoker = on) as
with imp as (   -- último costeo final de importación (sin IVA, con internación)
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku, costo_unit_clp as cu, fecha,
         ('Costeo ' || oc_id) as origen, 'importacion'::text as tipo
  from public.v_costo_importacion_sku
  where nullif(trim(sku), '') is not null and not coalesce(sku_manual, false) and costo_unit_clp > 0 and fecha is not null
  order by upper(trim(sku)), fecha desc, costeo_id desc
),
nac as (        -- última OC nacional vigente (costo neto)
  select distinct on (upper(trim(i.sku))) upper(trim(i.sku)) as sku, i.costo_unitario as cu, o.fecha_creacion as fecha,
         o.id as origen, 'nacional'::text as tipo
  from public.oc_items i
  join public.ordenes_compra o on o.id = i.oc_id
  where o.tipo_oc = 'Nacional' and o.deleted_at is null and coalesce(o.estado, '') not in ('Anulada', 'Rechazada')
    and i.costo_unitario > 0 and nullif(trim(i.sku), '') is not null and o.fecha_creacion is not null
  order by upper(trim(i.sku)), o.fecha_creacion desc, o.created_at desc nulls last
),
ult as (
  select distinct on (sku) sku, cu, fecha, origen, tipo
  from (select * from imp union all select * from nac) u
  order by sku, fecha desc, (tipo = 'importacion') desc
),
kit as (
  select upper(trim(c.kit_sku)) as sku, sum(c.cantidad * u.cu) as cu, min(u.fecha) as fecha,
         bool_and(u.cu is not null) as completo
  from public.bsale_kit_componentes c
  left join ult u on u.sku = upper(trim(c.componente_sku))
  group by 1
)
select sku, cu as costo_repo, fecha as fecha_repo, origen as origen_repo, tipo as tipo_repo
from ult
where public.fn_rent_puede_ver()
union all
select k.sku, k.cu, k.fecha, 'Receta del kit', 'kit'
from kit k
where k.completo and not exists (select 1 from ult where ult.sku = k.sku) and public.fn_rent_puede_ver();

-- ─── 4. Márgenes ───────────────────────────────────────────────────────────
-- Margen realizado por período × sucursal × SKU
create or replace view public.v_rent_sku_mes with (security_invoker = on) as
with iv as (
  select periodo, sucursal_id, upper(trim(sku)) as sku,
         sum(qty_venta) as qty_venta, sum(qty_devolucion) as qty_dev, sum(qty_neta) as qty_neta,
         sum(neto_venta) as neto_venta, sum(neto_devolucion) as neto_dev, sum(neto_neto) as venta
  from public.inv_ventas_mes
  where sucursal_id is not null and nullif(trim(sku), '') is not null
  group by 1, 2, 3
),
bu as (   -- costo unitario real del mes según BSALE
  select periodo, sucursal_id, sku,
         case when qty <> 0 and costo_real / qty > 0 then costo_real / qty end as cu_real
  from public.bsale_ventas_sku_mes
),
j as (
  select iv.*, pr.producto, pr.tipo_producto, pr.familia,
         case when pr.clase = 'servicio' then 'servicio'
              when iv.sucursal_id = 'suc-mp' then 'mayorista'
              else coalesce(pr.clase, 'primera') end as segmento,
         case when iv.sucursal_id = 'suc-mp' then 'mayorista' else 'tiendas' end as canal,
         bu.cu_real, ca.costo_unit as cu_est, ca.fuente as fuente_est
  from iv
  left join public.v_rent_producto pr on pr.sku = iv.sku
  left join bu on bu.periodo = iv.periodo and bu.sucursal_id = iv.sucursal_id and bu.sku = iv.sku
  left join public.v_rent_costo_actual ca on ca.sku = iv.sku and ca.sucursal_id = iv.sucursal_id
),
c as (
  select j.*,
         case when segmento = 'servicio' then null when cu_real is not null then cu_real when cu_est > 0 then cu_est end as costo_unit,
         case when segmento = 'servicio' then 'servicio' when cu_real is not null then 'real' when cu_est > 0 then 'estimado' else 'sin_costo' end as fuente_costo,
         case when segmento = 'servicio' then null when cu_real is not null then 'bsale_detalle' when cu_est > 0 then fuente_est end as fuente_detalle
  from j
)
select periodo, sucursal_id, sku, producto, tipo_producto, familia, segmento, canal,
       qty_venta, qty_dev, qty_neta, neto_venta, neto_dev, venta,
       costo_unit, fuente_costo, fuente_detalle,
       case when costo_unit is not null then round(qty_neta * costo_unit) end as costo,
       case when costo_unit is not null then venta - round(qty_neta * costo_unit) end as margen
from c
where public.fn_rent_puede_ver();

-- Resumen mensual por sucursal y segmento (tendencia y año en curso)
create or replace view public.v_rent_resumen_mes with (security_invoker = on) as
select periodo, sucursal_id, segmento,
       count(*) filter (where qty_venta > 0)                      as skus,
       sum(venta)                                                 as venta,
       sum(venta) filter (where costo is not null)                as venta_con_costo,
       sum(costo)                                                 as costo,
       sum(margen)                                                as margen,
       sum(venta) filter (where fuente_costo = 'real')            as venta_real,
       sum(venta) filter (where fuente_costo = 'estimado')        as venta_estimada,
       sum(venta) filter (where fuente_costo = 'sin_costo')       as venta_sin_costo,
       sum(venta) filter (where fuente_costo = 'servicio')        as venta_servicio,
       sum(neto_dev)                                              as devoluciones
from public.v_rent_sku_mes
group by 1, 2, 3;

-- Control por mes: venta, costo real aplicado y cuadratura con el EERR
create or replace view public.v_rent_control_mes with (security_invoker = on) as
with r as (
  select periodo, sum(venta) as venta,
         sum(venta) filter (where fuente_costo = 'real')     as venta_real,
         sum(costo) filter (where fuente_costo = 'real')     as costo_real_aplicado,
         sum(venta) filter (where fuente_costo = 'estimado') as venta_estimada,
         sum(venta) filter (where fuente_costo = 'sin_costo') as venta_sin_costo,
         sum(venta) filter (where fuente_costo = 'servicio') as venta_servicio
  from public.v_rent_sku_mes group by periodo
),
b as (
  select periodo, sum(venta_neta) as venta_detalle, sum(costo_real) as costo_detalle,
         count(distinct sucursal_id) as sucursales_detalle, max(cargado_at) as cargado_at
  from public.bsale_ventas_sku_mes group by periodo
),
e as (
  select periodo, sum(venta_neta) as venta_control, sum(costo_real) as costo_control
  from public.bsale_ventas_control group by periodo
)
select r.periodo, r.venta, r.venta_real, r.costo_real_aplicado, r.venta_estimada, r.venta_sin_costo, r.venta_servicio,
       b.venta_detalle, b.costo_detalle, b.sucursales_detalle, b.cargado_at,
       e.venta_control, e.costo_control
from r left join b using (periodo) left join e using (periodo)
where public.fn_rent_puede_ver();

-- Margen vigente: precio de la ventana (90 días) contra el costo actual y el de reposición, por SKU y canal
create or replace view public.v_rent_vigente with (security_invoker = on) as
with cfg as (select * from public.rent_config where id = 1),
hoy as (select (now() at time zone 'America/Santiago')::date as d),
d as (
  select upper(trim(v.sku)) as sku, v.sucursal_id,
         sum(v.qty_venta) as qv, sum(v.qty_devolucion) as qd, sum(v.qty_neta) as qn,
         sum(v.neto_venta) as nv, sum(v.neto_devolucion) as nd, sum(v.neto_neto) as nn,
         max(v.fecha) filter (where v.qty_venta > 0) as ultima_venta
  from public.inv_ventas_dia v cross join cfg cross join hoy
  where v.fecha > hoy.d - cfg.dias_ventana and v.fecha <= hoy.d
    and v.sucursal_id is not null and nullif(trim(v.sku), '') is not null
  group by 1, 2
),
dc as (
  select d.*, case when d.sucursal_id = 'suc-mp' then 'mayorista' else 'tiendas' end as canal,
         ca.costo_unit as cu, ca.fuente, ca.fecha_costo
  from d left join public.v_rent_costo_actual ca on ca.sku = d.sku and ca.sucursal_id = d.sucursal_id
),
a as (
  select sku, canal,
         sum(qv) as qty_venta, sum(qd) as qty_dev, sum(qn) as qty_neta,
         sum(nv) as neto_venta, sum(nd) as neto_dev, sum(nn) as venta,
         sum(qv * cu) filter (where cu > 0) as costo_bruto, sum(qv) filter (where cu > 0) as qv_costo,
         sum(round(qn * cu)) filter (where cu > 0) as costo, sum(nn) filter (where cu > 0) as venta_con_costo,
         string_agg(sucursal_id, ',' order by sucursal_id) filter (where qv > 0 or qn <> 0) as sucursales,
         max(ultima_venta) as ultima_venta,
         (array_agg(fuente order by qv desc nulls last) filter (where cu > 0))[1] as fuente_costo,
         min(fecha_costo) filter (where cu > 0) as fecha_costo
  from dc group by sku, canal
),
b as (
  select a.*, pr.producto, pr.tipo_producto, pr.familia,
         case when pr.clase = 'servicio' then 'servicio' when a.canal = 'mayorista' then 'mayorista'
              else coalesce(pr.clase, 'primera') end as segmento,
         a.neto_venta / nullif(a.qty_venta, 0) as precio_n,
         a.costo_bruto / nullif(a.qv_costo, 0) as costo_n,
         r.costo_repo, r.fecha_repo, r.origen_repo, r.tipo_repo,
         coalesce(t.margen_min, case when a.canal = 'mayorista' then cfg.margen_min_mayorista end, cfg.margen_min) as margen_min,
         cfg.venta_min_alerta, cfg.ratio_error_dato, cfg.pct_costo_minimo, cfg.dev_alta_pct, cfg.dev_min_unid
  from a cross join cfg
  left join public.v_rent_producto pr on pr.sku = a.sku
  left join public.v_rent_costo_reposicion r on r.sku = a.sku
  left join public.rent_margen_tipo t on t.tipo_producto = pr.tipo_producto
),
m as (
  select b.*,
         case when precio_n > 0 and costo_n > 0 then 1 - costo_n / precio_n end as margen_pct,
         case when precio_n > 0 and costo_repo > 0 then 1 - costo_repo / precio_n end as margen_repo_pct,
         venta_con_costo - costo as margen,
         coalesce(segmento <> 'servicio' and qty_venta > 0 and precio_n > 0 and costo_n > 0
           and (costo_n > ratio_error_dato * precio_n or costo_n < pct_costo_minimo * precio_n), false) as f_error_dato,
         coalesce(segmento <> 'servicio' and qty_venta > 0 and coalesce(costo_n, 0) = 0 and neto_venta >= venta_min_alerta, false) as f_sin_costo
  from b
),
f as (
  select m.*,
         coalesce(not f_error_dato and segmento <> 'servicio' and margen_pct < 0, false) as f_bajo_costo,
         coalesce(not f_error_dato and segmento in ('primera', 'kit', 'mayorista')
                  and margen_pct >= 0 and margen_pct < margen_min and neto_venta >= venta_min_alerta, false) as f_margen_bajo,
         coalesce(not f_error_dato and segmento in ('primera', 'kit', 'mayorista')
                  and margen_pct >= margen_min and margen_repo_pct < margen_min
                  and costo_repo <= ratio_error_dato * precio_n and costo_repo >= pct_costo_minimo * precio_n
                  and neto_venta >= venta_min_alerta, false) as f_reposicion,
         coalesce(segmento <> 'servicio' and qty_venta > 0 and qty_dev >= dev_min_unid and qty_dev / qty_venta >= dev_alta_pct
                  and neto_dev >= venta_min_alerta, false) as f_devolucion
  from m
)
select sku, canal, producto, tipo_producto, familia, segmento, sucursales,
       qty_venta, qty_dev, qty_neta, neto_venta, neto_dev, venta, venta_con_costo, costo, margen,
       round(precio_n) as precio, round(costo_n) as costo_unit, fuente_costo, fecha_costo, margen_pct,
       round(costo_repo) as costo_repo, fecha_repo, origen_repo, tipo_repo, margen_repo_pct,
       margen_min,
       case when greatest(coalesce(costo_n, 0), coalesce(costo_repo, 0)) > 0
            then round(greatest(coalesce(costo_n, 0), coalesce(costo_repo, 0)) / (1 - margen_min)) end as precio_min_neto,
       ultima_venta,
       f_error_dato, f_sin_costo, f_bajo_costo, f_margen_bajo, f_reposicion, f_devolucion
from f
where public.fn_rent_puede_ver();

-- Alertas: una fila por SKU × canal × tipo, con su gestión
create or replace view public.v_rent_alertas with (security_invoker = on) as
select v.sku, v.canal, x.tipo, x.prioridad, greatest(round(coalesce(x.impacto, 0)), 0) as impacto,
       v.producto, v.tipo_producto, v.familia, v.segmento, v.sucursales,
       v.qty_venta, v.qty_dev, v.neto_venta, v.neto_dev, v.venta, v.margen, v.precio, v.costo_unit, v.fuente_costo, v.fecha_costo,
       v.margen_pct, v.costo_repo, v.fecha_repo, v.origen_repo, v.margen_repo_pct, v.margen_min, v.precio_min_neto, v.ultima_venta,
       coalesce(g.estado, 'abierta') as estado, g.accion, g.responsable, g.nota, g.actualizado_at, g.actualizado_por, g.creado_at
from public.v_rent_vigente v
cross join lateral (values
  ('error_dato',  1, v.neto_venta,                                                     v.f_error_dato),
  ('sin_costo',   2, v.neto_venta,                                                     v.f_sin_costo),
  ('bajo_costo',  3, -v.margen,                                                        v.f_bajo_costo),
  ('margen_bajo', 4, v.margen_min * v.venta_con_costo - v.margen,                      v.f_margen_bajo),
  ('reposicion',  5, v.margen_min * v.venta - (v.venta - v.qty_neta * v.costo_repo),   v.f_reposicion),
  ('devolucion',  6, v.neto_dev,                                                       v.f_devolucion)
) as x(tipo, prioridad, impacto, activa)
left join public.rent_alerta_gestion g on g.sku = v.sku and g.canal = v.canal and g.tipo = x.tipo
where x.activa;

revoke all on public.v_rent_producto, public.v_rent_costo_actual, public.v_rent_costo_reposicion, public.v_rent_sku_mes,
              public.v_rent_resumen_mes, public.v_rent_control_mes, public.v_rent_vigente, public.v_rent_alertas from anon;
revoke insert, update, delete, truncate on public.v_rent_producto, public.v_rent_costo_actual, public.v_rent_costo_reposicion,
              public.v_rent_sku_mes, public.v_rent_resumen_mes, public.v_rent_control_mes, public.v_rent_vigente,
              public.v_rent_alertas from authenticated;
grant select on public.v_rent_producto, public.v_rent_costo_actual, public.v_rent_costo_reposicion, public.v_rent_sku_mes,
              public.v_rent_resumen_mes, public.v_rent_control_mes, public.v_rent_vigente, public.v_rent_alertas to authenticated;

-- ─── 5. Funciones ──────────────────────────────────────────────────────────
-- Base de datos: margen realizado por SKU × sucursal en un rango de meses
create or replace function public.fn_rent_base(p_desde text, p_hasta text)
returns table (
  sku text, sucursal_id text, producto text, tipo_producto text, familia text, segmento text, canal text,
  meses int, qty_venta numeric, qty_dev numeric, qty_neta numeric, neto_venta numeric, neto_dev numeric, venta numeric,
  venta_con_costo numeric, costo numeric, margen numeric, venta_real numeric, venta_estimada numeric, venta_sin_costo numeric
) language sql stable set search_path = public as $fn$
  select sku, sucursal_id, max(producto), max(tipo_producto), max(familia), max(segmento), max(canal),
         count(distinct periodo)::int, sum(qty_venta), sum(qty_dev), sum(qty_neta), sum(neto_venta), sum(neto_dev), sum(venta),
         sum(venta) filter (where costo is not null), sum(costo), sum(margen),
         sum(venta) filter (where fuente_costo = 'real'), sum(venta) filter (where fuente_costo = 'estimado'),
         sum(venta) filter (where fuente_costo = 'sin_costo')
  from public.v_rent_sku_mes
  where periodo between p_desde and p_hasta
  group by sku, sucursal_id
$fn$;

-- Carga del Detalle de ventas por SKU (la llama Finanzas › Control de ventas).
-- p_filas: [{periodo, sucursal_id, sku, producto, tipo_producto, qty, venta_neta, costo_real, lineas, docs}]
-- Cada par período × sucursal que viene en el lote se reemplaza completo: la
-- pantalla manda los pares enteros, así que volver a cargar un archivo no duplica.
create or replace function public.fn_bsale_sku_cargar(p_filas jsonb, p_archivo text default null)
returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '120s' as $fn$
declare
  v_user     text;
  v_n        int := 0;
  v_pares    int := 0;
  v_periodos text[];
begin
  if not fn_puede_operar_contabilidad() then
    return jsonb_build_object('ok', false, 'error', 'Sin permiso para cargar el detalle de ventas');
  end if;
  if p_filas is null or jsonb_typeof(p_filas) <> 'array' then
    return jsonb_build_object('ok', false, 'error', 'Formato inválido: se esperaba una lista de filas');
  end if;
  v_user := coalesce((select u.nombre from usuarios u where u.auth_uid = auth.uid() limit 1), auth.uid()::text, 'sistema');

  delete from bsale_ventas_sku_mes b
  using (select distinct x->>'periodo' as periodo, x->>'sucursal_id' as sucursal_id
         from jsonb_array_elements(p_filas) x) p
  where b.periodo = p.periodo and b.sucursal_id = p.sucursal_id;

  insert into bsale_ventas_sku_mes (periodo, sucursal_id, sku, producto, tipo_producto, qty, venta_neta, costo_real,
                                    lineas, docs, archivo, cargado_por)
  select x->>'periodo', x->>'sucursal_id', upper(trim(x->>'sku')),
         max(nullif(trim(x->>'producto'), '')), max(nullif(upper(trim(x->>'tipo_producto')), '')),
         sum(coalesce(nullif(x->>'qty', '')::numeric, 0)),
         sum(coalesce(nullif(x->>'venta_neta', '')::numeric, 0)),
         sum(coalesce(nullif(x->>'costo_real', '')::numeric, 0)),
         sum(coalesce(nullif(x->>'lineas', '')::int, 0)), sum(coalesce(nullif(x->>'docs', '')::int, 0)),
         p_archivo, v_user
  from jsonb_array_elements(p_filas) x
  where x->>'periodo' ~ '^\d{4}-\d{2}$'
    and exists (select 1 from sucursales s where s.id = x->>'sucursal_id')
    and nullif(trim(x->>'sku'), '') is not null
  group by 1, 2, 3;
  get diagnostics v_n = row_count;

  v_pares := (select count(*) from (select distinct x->>'periodo', x->>'sucursal_id' from jsonb_array_elements(p_filas) x) s);
  v_periodos := (select array_agg(distinct x->>'periodo' order by x->>'periodo') from jsonb_array_elements(p_filas) x);

  insert into cont_auditoria (usuario, accion, objeto, objeto_id, nota)
  values (v_user, 'detalle_ventas_sku_cargar', 'bsale_ventas_sku_mes', array_to_string(v_periodos, ', '),
          coalesce(p_archivo, 'sin archivo') || ' · ' || v_n || ' filas · ' || v_pares || ' pares período×sucursal');

  return jsonb_build_object('ok', true, 'filas', v_n, 'pares', v_pares, 'periodos', v_periodos);
end $fn$;

-- Gestión de una alerta (estado, acción, responsable y nota), con historial
create or replace function public.fn_rent_gestionar(
  p_sku text, p_canal text, p_tipo text, p_estado text,
  p_accion text default null, p_responsable text default null, p_nota text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_user  text;
  v_sku   text := upper(trim(coalesce(p_sku, '')));
  v_antes text;
begin
  if not fn_rent_puede_ver() then
    return jsonb_build_object('ok', false, 'error', 'Sin permiso para gestionar alertas de rentabilidad');
  end if;
  if v_sku = '' or p_canal not in ('tiendas', 'mayorista')
     or p_tipo not in ('error_dato', 'sin_costo', 'bajo_costo', 'margen_bajo', 'reposicion', 'devolucion')
     or p_estado not in ('abierta', 'en_gestion', 'resuelta', 'descartada') then
    return jsonb_build_object('ok', false, 'error', 'Datos de la alerta no válidos');
  end if;
  if p_estado in ('resuelta', 'descartada') and nullif(trim(coalesce(p_nota, '')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Para cerrar o descartar una alerta hay que escribir qué se hizo o por qué');
  end if;
  v_user  := coalesce((select u.nombre from usuarios u where u.auth_uid = auth.uid() limit 1), 'sistema');
  v_antes := (select g.estado from rent_alerta_gestion g where g.sku = v_sku and g.canal = p_canal and g.tipo = p_tipo);

  insert into rent_alerta_gestion (sku, canal, tipo, estado, accion, responsable, nota, actualizado_at, actualizado_por)
  values (v_sku, p_canal, p_tipo, p_estado, nullif(trim(p_accion), ''), nullif(trim(p_responsable), ''), nullif(trim(p_nota), ''), now(), v_user)
  on conflict (sku, canal, tipo) do update set
    estado = excluded.estado, accion = excluded.accion, responsable = excluded.responsable, nota = excluded.nota,
    actualizado_at = now(), actualizado_por = excluded.actualizado_por;

  insert into rent_alerta_log (sku, canal, tipo, estado_desde, estado_hasta, accion, responsable, nota, usuario)
  values (v_sku, p_canal, p_tipo, coalesce(v_antes, 'abierta'), p_estado,
          nullif(trim(p_accion), ''), nullif(trim(p_responsable), ''), nullif(trim(p_nota), ''), v_user);

  return jsonb_build_object('ok', true, 'por', v_user);
end $fn$;

-- Reglas generales (solo dirección y Jefa de Adm. y Finanzas)
create or replace function public.fn_rent_guardar_config(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare v_user text;
begin
  if not fn_rent_puede_configurar() then
    return jsonb_build_object('ok', false, 'error', 'Sin permiso para cambiar las reglas de rentabilidad');
  end if;
  v_user := coalesce((select u.nombre from usuarios u where u.auth_uid = auth.uid() limit 1), 'sistema');
  update rent_config set
    margen_min           = coalesce((p->>'margen_min')::numeric, margen_min),
    margen_min_mayorista = case when p ? 'margen_min_mayorista' then (p->>'margen_min_mayorista')::numeric else margen_min_mayorista end,
    dias_ventana         = coalesce((p->>'dias_ventana')::int, dias_ventana),
    venta_min_alerta     = coalesce((p->>'venta_min_alerta')::numeric, venta_min_alerta),
    ratio_error_dato     = coalesce((p->>'ratio_error_dato')::numeric, ratio_error_dato),
    pct_costo_minimo     = coalesce((p->>'pct_costo_minimo')::numeric, pct_costo_minimo),
    dev_alta_pct         = coalesce((p->>'dev_alta_pct')::numeric, dev_alta_pct),
    dev_min_unid         = coalesce((p->>'dev_min_unid')::int, dev_min_unid),
    actualizado_at = now(), actualizado_por = v_user
  where id = 1;
  return jsonb_build_object('ok', true, 'por', v_user);
end $fn$;

-- Margen mínimo de una categoría (p_margen null = vuelve al general)
create or replace function public.fn_rent_guardar_margen_tipo(p_tipo text, p_margen numeric, p_nota text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_user text;
  v_tipo text := upper(trim(coalesce(p_tipo, '')));
begin
  if not fn_rent_puede_configurar() then
    return jsonb_build_object('ok', false, 'error', 'Sin permiso para cambiar las reglas de rentabilidad');
  end if;
  if v_tipo = '' then return jsonb_build_object('ok', false, 'error', 'Falta la categoría'); end if;
  v_user := coalesce((select u.nombre from usuarios u where u.auth_uid = auth.uid() limit 1), 'sistema');
  if p_margen is null then
    delete from rent_margen_tipo where tipo_producto = v_tipo;
  else
    insert into rent_margen_tipo (tipo_producto, margen_min, nota, actualizado_at, actualizado_por)
    values (v_tipo, p_margen, nullif(trim(p_nota), ''), now(), v_user)
    on conflict (tipo_producto) do update set margen_min = excluded.margen_min, nota = excluded.nota,
      actualizado_at = now(), actualizado_por = excluded.actualizado_por;
  end if;
  return jsonb_build_object('ok', true, 'por', v_user);
end $fn$;

revoke all on function public.fn_rent_puede_ver(), public.fn_rent_puede_configurar(), public.fn_rent_base(text, text),
  public.fn_bsale_sku_cargar(jsonb, text), public.fn_rent_gestionar(text, text, text, text, text, text, text),
  public.fn_rent_guardar_config(jsonb), public.fn_rent_guardar_margen_tipo(text, numeric, text) from public, anon;
grant execute on function public.fn_rent_puede_ver(), public.fn_rent_puede_configurar(), public.fn_rent_base(text, text),
  public.fn_bsale_sku_cargar(jsonb, text), public.fn_rent_gestionar(text, text, text, text, text, text, text),
  public.fn_rent_guardar_config(jsonb), public.fn_rent_guardar_margen_tipo(text, numeric, text) to authenticated;

-- ─── 6. Acceso: la Jefa de Adm. y Finanzas entra a la app Inventario ───────
insert into public.usuario_acceso (usuario_id, app_codigo, rol_id, sucursal_id, activo, asignado_por, asignado_at)
values ('USR-FIN-022', 'inventario', 'inventario.admin', null, true, 'Rentabilidad por producto (aprobado por JP 09-12-2026)', now())
on conflict (usuario_id, app_codigo) do nothing;
