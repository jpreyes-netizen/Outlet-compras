-- ═══════════════════════════════════════════════════════════════════════════
-- INVENTARIO · RENTABILIDAD POR PRODUCTO · v2 (10-dic-2026)
-- Mejoras tras analizar el módulo con los datos de producción (pedido de JP,
-- 10-12-2026). Requiere 2026-12-09_rentabilidad_producto.sql.
--
--  1. Menos venta "sin costo": dos respaldos nuevos para el costo actual, la
--     última recepción de BSALE y el último inventario. Validados contra el
--     PMP de BSALE en los productos que tienen ambos: mediana 1,00 y 95 % dentro
--     de ±25 %. La venta 2026 sin costo baja de $184 MM a ~$36 MM.
--  2. Reposición sin falsas alarmas: un lote solo es "próximo" si es posterior
--     al costo actual (30 días de gracia). Antes una OC de agosto alertaba
--     contra un PMP de octubre que ya la incluye.
--  3. Error de unidad también cuando el costo actual y el del último lote
--     difieren más de N veces (ej.: espuma niveladora 10 m, $2.026 contra
--     $13.595 del costeo).
--  4. "Bajo costo" exige una pérdida mínima en la ventana ($20.000, editable):
--     saca las alertas de $0 a $13 mil.
--  5. Precio de la ventana anterior y su variación, para ver si el margen cae
--     por precio o por costo.
--
-- Solo reemplaza objetos del propio módulo (3 vistas y 1 función) y agrega una
-- columna a rent_config. Rollback: 2026-12-10_rentabilidad_producto_v2_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. Regla nueva: pérdida mínima para alertar "bajo costo" ───────────────
alter table public.rent_config
  add column if not exists perdida_min_alerta numeric not null default 20000 check (perdida_min_alerta >= 0);

-- ─── 2. Costo actual con respaldos ─────────────────────────────────────────
-- Costo actual por SKU y sucursal (para estimar y para el margen vigente)
-- v2: si ninguna fuente vigente tiene costo (productos descontinuados o con costo 0 en
-- los maestros), usa la última recepción de BSALE y después el último inventario.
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
rec as (  -- última recepción registrada en BSALE (costo neto unitario con que entró)
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku, costo as cu, fecha
  from public.aud_bsale_recepciones
  where costo > 0 and nullif(trim(sku), '') is not null
  order by upper(trim(sku)), fecha desc, bsale_rec_id desc
),
inv as (  -- costo con que se valorizó el producto en su último inventario no anulado
  select distinct on (upper(trim(d.sku))) upper(trim(d.sku)) as sku, d.costo_unitario as cu, i.created_at::date as fecha
  from public.log_inv_detalles d
  join public.log_inv_cabeceras i on i.id = d.inventario_id
  where d.costo_unitario > 0 and nullif(trim(d.sku), '') is not null and coalesce(i.estado, '') <> 'ANULADO'
  order by upper(trim(d.sku)), i.created_at desc
),
base as (
  select pr.sku, s.sucursal_id, pr.es_kit,
         coalesce(l.cu, cd.cu, red.cu, erp.cu, kdx.cu, rec.cu, inv.cu) as cu,
         case when l.cu is not null then l.fuente when cd.cu is not null then 'pmp_cd' when red.cu is not null then 'pmp_red'
              when erp.cu is not null then 'maestro' when kdx.cu is not null then 'kardex'
              when rec.cu is not null then 'recepcion' when inv.cu is not null then 'inventario' end as fuente,
         case when l.cu is not null then l.fecha when cd.cu is not null then cd.fecha when red.cu is not null then red.fecha
              when erp.cu is not null then erp.fecha when kdx.cu is not null then kdx.fecha
              when rec.cu is not null then rec.fecha else inv.fecha end as fecha
  from pr cross join suc s
  left join l2 l on l.sku = pr.sku and l.sucursal_id = s.sucursal_id
  left join cd  on cd.sku  = pr.sku
  left join red on red.sku = pr.sku
  left join erp on erp.sku = pr.sku
  left join kdx on kdx.sku = pr.sku
  left join rec on rec.sku = pr.sku
  left join inv on inv.sku = pr.sku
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

-- ─── 3. Margen vigente ─────────────────────────────────────────────────────
-- Margen vigente: precio de la ventana (90 días) contra el costo actual y el de reposición, por SKU y canal
-- v2: · el próximo lote solo cuenta si es posterior al costo actual (con 30 días de gracia): un lote
--        más antiguo ya está dentro del PMP y no es "próximo";
--      · si el costo actual y el del último lote difieren más de N veces, es un error de unidad o de costo;
--      · "bajo costo" exige una pérdida mínima en la ventana (rent_config.perdida_min_alerta);
--      · agrega el precio de la ventana anterior y su variación.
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
prev as (  -- ventana anterior del mismo largo, por SKU y canal
  select upper(trim(v.sku)) as sku, case when v.sucursal_id = 'suc-mp' then 'mayorista' else 'tiendas' end as canal,
         sum(v.qty_venta) as qv, sum(v.neto_venta) as nv
  from public.inv_ventas_dia v cross join cfg cross join hoy
  where v.fecha > hoy.d - 2 * cfg.dias_ventana and v.fecha <= hoy.d - cfg.dias_ventana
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
         coalesce(r.costo_repo > 0 and (a.fecha_costo is null or r.fecha_repo >= a.fecha_costo - 30), false) as repo_vigente,
         case when pv.qv >= 3 and pv.nv > 0 then pv.nv / pv.qv end as precio_prev_n,
         coalesce(t.margen_min, case when a.canal = 'mayorista' then cfg.margen_min_mayorista end, cfg.margen_min) as margen_min,
         cfg.venta_min_alerta, cfg.ratio_error_dato, cfg.pct_costo_minimo, cfg.dev_alta_pct, cfg.dev_min_unid, cfg.perdida_min_alerta
  from a cross join cfg
  left join public.v_rent_producto pr on pr.sku = a.sku
  left join public.v_rent_costo_reposicion r on r.sku = a.sku
  left join public.rent_margen_tipo t on t.tipo_producto = pr.tipo_producto
  left join prev pv on pv.sku = a.sku and pv.canal = a.canal
),
m as (
  select b.*,
         case when precio_n > 0 and costo_n > 0 then 1 - costo_n / precio_n end as margen_pct,
         case when precio_n > 0 and costo_repo > 0 then 1 - costo_repo / precio_n end as margen_repo_pct,
         venta_con_costo - costo as margen,
         coalesce(segmento <> 'servicio' and qty_venta > 0 and precio_n > 0 and costo_n > 0
           and (costo_n > ratio_error_dato * precio_n or costo_n < pct_costo_minimo * precio_n
                or (costo_repo > 0 and (costo_repo > ratio_error_dato * costo_n or costo_n > ratio_error_dato * costo_repo))), false) as f_error_dato,
         coalesce(segmento <> 'servicio' and qty_venta > 0 and coalesce(costo_n, 0) = 0 and neto_venta >= venta_min_alerta, false) as f_sin_costo
  from b
),
f as (
  select m.*,
         coalesce(not f_error_dato and segmento <> 'servicio' and margen_pct < 0
                  and (costo - venta_con_costo) >= perdida_min_alerta, false) as f_bajo_costo,
         coalesce(not f_error_dato and segmento in ('primera', 'kit', 'mayorista')
                  and margen_pct >= 0 and margen_pct < margen_min and neto_venta >= venta_min_alerta, false) as f_margen_bajo,
         coalesce(not f_error_dato and segmento in ('primera', 'kit', 'mayorista')
                  and margen_pct >= margen_min and margen_repo_pct < margen_min and repo_vigente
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
       case when f_error_dato then null
            when greatest(coalesce(costo_n, 0), case when repo_vigente then costo_repo else 0 end) > 0
            then round(greatest(coalesce(costo_n, 0), case when repo_vigente then costo_repo else 0 end) / (1 - margen_min)) end as precio_min_neto,
       ultima_venta,
       f_error_dato, f_sin_costo, f_bajo_costo, f_margen_bajo, f_reposicion, f_devolucion,
       repo_vigente, round(precio_prev_n) as precio_previo,
       case when precio_prev_n > 0 and precio_n > 0 then precio_n / precio_prev_n - 1 end as var_precio_pct
from f
where public.fn_rent_puede_ver();

-- Alertas: una fila por SKU × canal × tipo, con su gestión
create or replace view public.v_rent_alertas with (security_invoker = on) as
select v.sku, v.canal, x.tipo, x.prioridad, greatest(round(coalesce(x.impacto, 0)), 0) as impacto,
       v.producto, v.tipo_producto, v.familia, v.segmento, v.sucursales,
       v.qty_venta, v.qty_dev, v.neto_venta, v.neto_dev, v.venta, v.margen, v.precio, v.costo_unit, v.fuente_costo, v.fecha_costo,
       v.margen_pct, v.costo_repo, v.fecha_repo, v.origen_repo, v.margen_repo_pct, v.margen_min, v.precio_min_neto, v.ultima_venta,
       coalesce(g.estado, 'abierta') as estado, g.accion, g.responsable, g.nota, g.actualizado_at, g.actualizado_por, g.creado_at,
       v.repo_vigente, v.precio_previo, v.var_precio_pct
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

-- ─── 4. Reglas ─────────────────────────────────────────────────────────────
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
    perdida_min_alerta   = coalesce((p->>'perdida_min_alerta')::numeric, perdida_min_alerta),
    actualizado_at = now(), actualizado_por = v_user
  where id = 1;
  return jsonb_build_object('ok', true, 'por', v_user);
end $fn$;
