-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK de 2026-12-10_rentabilidad_producto_v2.sql: vuelve a la v1 (09-dic-2026)
-- Las vistas se borran y se recrean porque la v2 les agregó columnas.
-- ═══════════════════════════════════════════════════════════════════════════
drop view if exists public.v_rent_alertas;
drop view if exists public.v_rent_vigente;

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

revoke all on public.v_rent_vigente, public.v_rent_alertas from anon;
revoke insert, update, delete, truncate on public.v_rent_vigente, public.v_rent_alertas from authenticated;
grant select on public.v_rent_vigente, public.v_rent_alertas to authenticated;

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

alter table public.rent_config drop column if exists perdida_min_alerta;
