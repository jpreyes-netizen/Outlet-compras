-- INVENTARIO · RENTABILIDAD · Ventas escritas como texto libre en BSALE (10-dic-2026)
-- Los códigos "SIN TIPO" que veía JP son líneas de BSALE vendidas con el producto genérico (producto 266, sin nombre):
-- el vendedor escribe la descripción ("Despachos", "PLACA PUERTAS 6 PANELES 721X2153") y BSALE crea una variante con un
-- código numérico. No tienen costo ni descuentan el stock del producto real.
-- 1. v_rent_producto: el nombre es lo que escribió el vendedor y la columna venta_libre los marca.
-- 2. Completa bsale_sku_nombre con las líneas ya cargadas por la v1 de bsale-ventas-lineas (no guardaba esos nombres).

create or replace view public.v_rent_producto with (security_invoker = on) as
with u as (
  select upper(trim(sku)) as sku from public.inv_sku_meta where nullif(trim(sku), '') is not null
  union
  select upper(trim(sku)) from public.productos where nullif(trim(sku), '') is not null
  union
  select upper(trim(sku)) from public.inv_ventas_mes where nullif(trim(sku), '') is not null
  union
  select sku from public.bsale_ventas_sku_mes
),
p as (
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku, nullif(trim(producto), '') as producto,
         nullif(upper(trim(tipo_producto)), '') as tipo
  from public.productos
  where nullif(trim(sku), '') is not null
  order by upper(trim(sku)), (nullif(trim(tipo_producto), '') is null), updated_at desc nulls last
),
m as (
  select distinct on (upper(trim(sku))) upper(trim(sku)) as sku, nullif(trim(producto), '') as producto,
         nullif(upper(trim(tipo_producto)), '') as tipo, nullif(trim(marca), '') as marca, activo
  from public.inv_sku_meta
  where nullif(trim(sku), '') is not null
  order by upper(trim(sku)), updated_at desc nulls last
),
b as (
  select distinct on (sku) sku, nullif(trim(producto), '') as producto, nullif(upper(trim(tipo_producto)), '') as tipo
  from public.bsale_ventas_sku_mes
  order by sku, periodo desc
),
bn as (
  select upper(trim(sku)) as sku, nullif(trim(producto), '') as producto,
         nullif(trim(concat_ws(' ', nullif(trim(producto), ''), nullif(trim(variante), ''))), '') as nombre
  from public.bsale_sku_nombre
),
k as (
  select distinct upper(trim(kit_sku)) as sku from public.bsale_kits where coalesce(es_kit, true)
),
x as (
  select u.sku,
         coalesce(p.producto, m.producto, b.producto, bn.nombre, u.sku) as producto,
         coalesce(p.tipo, m.tipo, b.tipo, 'SIN TIPO') as tipo,
         m.marca,
         coalesce(m.activo, true) as activo,
         k.sku is not null as es_kit,
         (p.sku is not null or m.sku is not null) as en_maestro,
         bn.nombre as nombre_bsale,
         (p.sku is null and m.sku is null and bn.sku is not null and bn.producto is null) as venta_libre
  from u
  left join p using (sku)
  left join m using (sku)
  left join b using (sku)
  left join bn using (sku)
  left join k using (sku)
),
y as (
  select x.*,
         case when x.producto ilike 'DESPACHO%' then 'SERVICIOS'
              when x.es_kit and x.tipo in ('SIN TIPO', 'GENERAL') then 'KITS'
              else x.tipo end as tipo_producto,
         case when x.producto ilike 'DESPACHO%' then 'servicio'
              when x.es_kit then 'kit'
              when x.tipo like '%SEGUNDA SELECCI%' or x.producto ~* '(2DA|SEGUNDA)\.?\s*SELECCI' then 'segunda'
              else 'primera' end as clase
  from x
)
select sku, producto, tipo_producto, public.fn_inv_familia(tipo_producto) as familia, marca, activo, es_kit, clase,
       en_maestro, nombre_bsale, venta_libre
from y
where public.fn_rent_puede_ver();

insert into public.bsale_sku_nombre (sku, producto, variante, variant_id, actualizado_at)
select distinct on (sku) sku, producto_bsale, variante_bsale, variant_id, now()
from public.inv_ventas_linea
where producto_bsale is not null or variante_bsale is not null
order by sku, fecha desc
on conflict (sku) do nothing;

-- ROLLBACK: volver a correr la sección 3 de 2026-12-10_rentabilidad_composicion.sql (sin venta_libre: drop view ... cascade
-- y recrear las vistas dependientes, porque la columna nueva quedó al final). Los nombres agregados no hacen daño.
