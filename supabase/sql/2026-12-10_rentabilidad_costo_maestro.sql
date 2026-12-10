-- INVENTARIO · RENTABILIDAD · Costo del maestro fuera de rango (10-dic-2026)
-- Pedido de JP: corregir el costo de la Puerta HDF Phuket HDL-0370 y evitar que un costo mal cargado en el maestro
-- de Compras llegue al margen.
--
-- Causa (audit_log): el 14-10-2026, al crear la OC-IMP-000034, la pantalla Nueva OC copió al maestro el costo FOB en USD
-- de sus 18 productos (puertas HDF Phuket a 30, cielos PVC y esquinero a 1, perfiles a 0). La carga del Excel de stock de BSALE repuso
-- los demás; la HDL-0370 tenía stock 0 y quedó en 30. El código actual ya no copia costos de OC de importación al maestro.
--
-- 1. Corrige el maestro de la HDL-0370: 30 → 15.675 (costo de sus inventarios de sep–nov y de sus 8 modelos hermanos).
-- 2. v_rent_costo_actual: el maestro se descarta si difiere rent_config.ratio_error_dato veces o más (hoy 3) de la última
--    recepción y del último inventario que existan; el costo pasa a la recepción o al inventario.
-- 3. v_rent_costo_inconsistente: la causa "Posible costo en dólares" pasa a "Costo fuera de rango (revisar moneda o digitación)".

-- 1. Dato
update public.productos set costo_unitario = 15675
where upper(trim(sku)) = 'HDL-0370' and costo_unitario = 30;

-- 2. Costo actual con resguardo del maestro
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
erp_ok as (  -- el maestro se descarta si difiere N veces o más de la recepción y del inventario disponibles
  select erp.sku, erp.cu, erp.fecha
  from erp
  left join rec on rec.sku = erp.sku
  left join inv on inv.sku = erp.sku
  cross join (select coalesce(max(ratio_error_dato), 3) as ratio from public.rent_config where id = 1) cfg
  where not ((rec.cu is not null or inv.cu is not null)
    and (rec.cu is null or greatest(erp.cu / rec.cu, rec.cu / erp.cu) >= cfg.ratio)
    and (inv.cu is null or greatest(erp.cu / inv.cu, inv.cu / erp.cu) >= cfg.ratio))
),
base as (
  select pr.sku, s.sucursal_id, pr.es_kit,
         coalesce(l.cu, cd.cu, red.cu, erp.cu, rec.cu, inv.cu, kdx.cu) as cu,
         case when l.cu is not null then l.fuente when cd.cu is not null then 'pmp_cd' when red.cu is not null then 'pmp_red'
              when erp.cu is not null then 'maestro' when rec.cu is not null then 'recepcion'
              when inv.cu is not null then 'inventario' when kdx.cu is not null then 'kardex' end as fuente,
         case when l.cu is not null then l.fecha when cd.cu is not null then cd.fecha when red.cu is not null then red.fecha
              when erp.cu is not null then erp.fecha when rec.cu is not null then rec.fecha
              when inv.cu is not null then inv.fecha else kdx.fecha end as fecha
  from pr cross join suc s
  left join l2 l on l.sku = pr.sku and l.sucursal_id = s.sucursal_id
  left join cd  on cd.sku  = pr.sku
  left join red on red.sku = pr.sku
  left join erp_ok erp on erp.sku = pr.sku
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

-- 3. Etiqueta de la causa probable
create or replace view public.v_rent_costo_inconsistente with (security_invoker = on) as
with cfg as (select ratio_error_dato, dias_ventana from public.rent_config where id = 1),
hoy as (select (now() at time zone 'America/Santiago')::date as d),
f as (
  select upper(trim(sku)) as sku, 'PMP ' || case sucursal when 'suc-lg' then 'La Granja' when 'suc-la' then 'Los Ángeles'
           when 'suc-maipu' then 'Tienda Maipú' when 'suc-mp' then 'CD Maipú' else sucursal end as fuente,
         1 as orden, costo_unitario as cu, sync_date as fecha
  from (select distinct on (upper(trim(sku)), sucursal) sku, sucursal, costo_unitario, sync_date from public.productos_sucursal
        where costo_unitario > 0 and nullif(trim(sku), '') is not null
        order by upper(trim(sku)), sucursal, sync_date desc nulls last, updated_at desc nulls last) a
  union all
  select upper(trim(sku)), 'Maestro de Compras', 2, costo_unitario, updated_at::date
  from (select distinct on (upper(trim(sku))) sku, costo_unitario, updated_at from public.productos
        where costo_unitario > 0 and nullif(trim(sku), '') is not null order by upper(trim(sku)), updated_at desc nulls last) b
  union all   -- última recepción con documento (las sin documento son ajustes y reingresos desde mermas)
  select upper(trim(sku)), 'Recepción BSALE', 3, costo, fecha
  from (select distinct on (upper(trim(sku))) sku, costo, fecha from public.aud_bsale_recepciones
        where costo > 0 and nullif(trim(sku), '') is not null and coalesce(nullif(trim(documento), ''), 'Sin Documento') <> 'Sin Documento'
        order by upper(trim(sku)), fecha desc, bsale_rec_id desc) c
  union all
  select upper(trim(sku)), 'Último inventario', 4, cu, fecha
  from (select distinct on (upper(trim(d.sku))) d.sku, d.costo_unitario as cu, i.created_at::date as fecha
        from public.log_inv_detalles d join public.log_inv_cabeceras i on i.id = d.inventario_id
        where d.costo_unitario > 0 and nullif(trim(d.sku), '') is not null and coalesce(i.estado, '') <> 'ANULADO'
        order by upper(trim(d.sku)), i.created_at desc) e
  union all
  select r.sku, case r.tipo_repo when 'importacion' then r.origen_repo else 'OC ' || r.origen_repo end, 5, r.costo_repo, r.fecha_repo
  from public.v_rent_costo_reposicion r where r.tipo_repo in ('importacion', 'nacional')
),
g as (
  select sku, count(*) as fuentes, min(cu) as cu_min, max(cu) as cu_max,
         percentile_cont(0.5) within group (order by cu) as mediana,
         string_agg(fuente || ' $' || replace(to_char(round(cu), 'FM999,999,999'), ',', '.') || coalesce(' (' || to_char(fecha, 'DD-MM-YY') || ')', ''), ' · ' order by orden, fuente) as detalle
  from f group by sku
),
x as (  -- la fuente más lejos de la mediana
  select distinct on (f.sku) f.sku, f.fuente as fuente_fuera, f.cu as cu_fuera
  from f join g using (sku)
  order by f.sku, abs(ln(f.cu / g.mediana)) desc, f.orden
),
v as (
  select upper(trim(v.sku)) as sku, sum(v.neto_venta) as neto_venta, sum(v.qty_venta) as qty_venta
  from public.inv_ventas_dia v cross join cfg cross join hoy
  where v.fecha > hoy.d - cfg.dias_ventana and v.fecha <= hoy.d group by 1
)
select g.sku, pr.producto, pr.tipo_producto, g.fuentes, round(g.cu_min) as costo_min, round(g.cu_max) as costo_max,
       round((g.cu_max / g.cu_min)::numeric, 1) as veces, round(g.mediana::numeric) as costo_mediana,
       x.fuente_fuera, round(x.cu_fuera) as costo_fuera,
       case when x.cu_fuera * 10   between 0.87 * g.mediana and 1.15 * g.mediana then 'Falta un cero (×10)'
            when x.cu_fuera * 100  between 0.87 * g.mediana and 1.15 * g.mediana then 'Decimal corrido (×100)'
            when x.cu_fuera * 1000 between 0.87 * g.mediana and 1.15 * g.mediana then 'Miles leídos como decimales (×1000)'
            when x.cu_fuera / 10   between 0.87 * g.mediana and 1.15 * g.mediana then 'Sobra un cero (÷10)'
            when x.cu_fuera / 100  between 0.87 * g.mediana and 1.15 * g.mediana then 'Decimal corrido (÷100)'
            when x.cu_fuera / 1000 between 0.87 * g.mediana and 1.15 * g.mediana then 'Decimales leídos como miles (÷1000)'
            when x.cu_fuera < 200 and g.mediana > 5000 then 'Costo fuera de rango (revisar moneda o digitación)'
            else 'Unidad distinta o costo mal cargado' end as causa_probable,
       g.detalle, coalesce(v.neto_venta, 0) as neto_venta, coalesce(v.qty_venta, 0) as qty_venta,
       ca.costo_unit as costo_usado, ca.fuente as fuente_usada
from g
join x using (sku)
cross join cfg
left join public.v_rent_producto pr on pr.sku = g.sku
left join v on v.sku = g.sku
left join public.v_rent_costo_actual ca on ca.sku = g.sku and ca.sucursal_id = 'suc-lg'
where g.fuentes >= 2 and g.cu_max >= cfg.ratio_error_dato * g.cu_min and public.fn_rent_puede_ver();

-- ROLLBACK
-- update public.productos set costo_unitario = 30 where upper(trim(sku)) = 'HDL-0370';   -- no recomendado
-- Volver a correr las secciones de vistas de supabase/sql/2026-12-10_rentabilidad_costos_inconsistentes.sql
