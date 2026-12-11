-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Rentabilidad · regalos con los totales del período (11-12-2026)
--
-- 1. fn_rent_composicion: lineas_resumen suma también las unidades entregadas sin cobro
--    (cobradas en $0) y lo cobrado aparte, sobre TODO el período. El diagnóstico los
--    calculaba con las 400 líneas más recientes: la espuma niveladora 10 m de La Granja en
--    2026 mostraba 662 unidades regaladas y eran 4.232 ($8,5 MM de costo).
--    Rollback: volver a correr la función de 2026-12-10_rentabilidad_composicion.sql.
--
-- 2. (Ya aplicado el 11-12-2026 como migración rentabilidad_rls_sku_mes_initplan.)
--    La política de lectura de bsale_ventas_sku_mes evaluaba los permisos en cada fila;
--    con el detalle por SKU cargado (12.958 filas) v_rent_resumen_mes tardaba 7,7 s como
--    authenticated y Rentabilidad no cargaba (timeout de 8 s). Envuelta en (select …) se
--    evalúa una vez por consulta: 0,56 s.
-- ═══════════════════════════════════════════════════════════════════════════════════════

alter policy bsale_ventas_sku_mes_ver on public.bsale_ventas_sku_mes
  using ((select public.fn_rent_puede_ver()) or (select public.fn_puede_operar_contabilidad()));

create or replace function public.fn_rent_composicion(p_sku text, p_desde date, p_hasta date,
                                                      p_sucursal text default null, p_canal text default null)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_sku text := upper(trim(p_sku));
  v_pd text := to_char(p_desde, 'YYYY-MM');
  v_ph text := to_char(p_hasta, 'YYYY-MM');
  v_res jsonb;
begin
  if not public.fn_rent_puede_ver() then
    raise exception 'Sin acceso a Rentabilidad';
  end if;

  with
  mes as (   -- margen oficial del módulo por mes y sala (el mismo de la planilla)
    select m.* from public.v_rent_sku_mes m
    where m.sku = v_sku
      and (p_sucursal is null or m.sucursal_id = p_sucursal)
      and (p_canal is null or m.canal = p_canal)
  ),
  lin as (   -- líneas de BSALE del SKU en la sala o canal pedidos
    select l.*, case when l.sucursal_id = 'suc-mp' then 'mayorista' else 'tiendas' end as canal
    from public.inv_ventas_linea l
    where l.sku = v_sku
      and (p_sucursal is null or l.sucursal_id = p_sucursal)
      and (p_canal is null or (case when l.sucursal_id = 'suc-mp' then 'mayorista' else 'tiendas' end) = p_canal)
  ),
  per as (   -- líneas del período con el costo unitario que el módulo aplica a ese mes y sala
    select l.*, m.costo_unit as cu, m.fuente_costo, m.fuente_detalle
    from lin l
    left join mes m on m.periodo = to_char(l.fecha, 'YYYY-MM') and m.sucursal_id = l.sucursal_id
    where l.fecha between p_desde and p_hasta
  ),
  tot as (
    select coalesce(sum(qty) filter (where tipo = 'venta'), 0) as qty_venta,
           coalesce(sum(qty) filter (where tipo = 'nc'), 0) as qty_nc,
           coalesce(sum(qty * precio_lista_unit) filter (where tipo = 'venta'), 0) as lista_bruto,
           coalesce(sum(descuento_total) filter (where tipo = 'venta'), 0) as descuento,
           coalesce(sum(total) filter (where tipo = 'venta'), 0) as total_bruto,
           coalesce(sum(neto) filter (where tipo = 'venta'), 0) as neto_venta,
           coalesce(sum(neto) filter (where tipo = 'nc'), 0) as neto_nc,
           count(distinct documento_id) filter (where tipo = 'venta') as documentos,
           count(*) as lineas,
           -- 11-12-2026: regalos (líneas de venta cobradas en $0, casi siempre con 100 % de descuento) sobre el período completo;
           -- el detalle por línea trae solo las 400 más recientes y subestimaba los regalos de productos con mucho movimiento
           coalesce(sum(qty) filter (where tipo = 'venta' and qty > 0 and coalesce(total, 0) = 0), 0) as qty_sin_cobro,
           coalesce(sum(qty * cu) filter (where tipo = 'venta' and qty > 0 and coalesce(total, 0) = 0), 0) as costo_sin_cobro,
           coalesce(sum(descuento_total) filter (where tipo = 'venta' and qty > 0 and coalesce(total, 0) = 0), 0) as desc_sin_cobro,
           coalesce(sum(qty) filter (where tipo = 'venta' and total > 0), 0) as qty_cobrada,
           coalesce(sum(neto) filter (where tipo = 'venta' and total > 0), 0) as neto_cobrado
    from per
  ),
  ref as (   -- precio habitual: el precio con IVA (antes del descuento registrado) más repetido en las salas, 12 meses
    select mode() within group (order by l.precio_lista_unit) as habitual, count(*) as lineas
    from public.inv_ventas_linea l
    where l.sku = v_sku and l.tipo = 'venta' and l.sucursal_id is distinct from 'suc-mp'
      and l.fecha > p_hasta - 365 and l.fecha <= p_hasta and l.precio_lista_unit > 0
  ),
  lista as (   -- precio de lista vigente en BSALE (lista de la última venta en sala)
    select pl.valor_bruto, pl.valor_neto, pl.actualizado_at
    from (select variant_id, price_list_id from public.inv_ventas_linea
          where sku = v_sku and tipo = 'venta' and price_list_id is not null
          order by (sucursal_id = 'suc-mp'), fecha desc limit 1) u
    join public.bsale_precio_lista pl on pl.variant_id = u.variant_id and pl.price_list_id = u.price_list_id
  ),
  lineas as (
    select coalesce(jsonb_agg(jsonb_build_object(
             'detalle_id', q.detalle_id, 'fecha', q.fecha, 'tipo', q.tipo, 'doc_tipo', q.doc_tipo, 'folio', q.folio, 'documento_id', q.documento_id,
             'sucursal_id', q.sucursal_id, 'vendedor', q.vendedor, 'cliente', c.nombre,
             'qty', q.qty, 'precio_lista_unit', q.precio_lista_unit, 'descuento', q.descuento_total, 'total', q.total, 'neto', q.neto,
             'costo_unit', q.cu, 'fuente_costo', q.fuente_costo, 'fuente_detalle', q.fuente_detalle, 'nota', q.nota)
             order by q.fecha desc, q.folio desc), '[]'::jsonb) as j
    from (select * from per order by fecha desc, folio desc limit 400) q
    left join public.bsale_clientes c on c.bsale_id = q.cliente_id
  ),
  dias as (   -- respaldo mientras un período no tenga líneas cargadas
    select coalesce(jsonb_agg(jsonb_build_object('fecha', d.fecha, 'sucursal_id', d.sucursal_id, 'qty', d.qty_venta, 'qty_dev', d.qty_devolucion,
             'neto', d.neto_venta, 'neto_dev', d.neto_devolucion, 'bruto', d.bruto_venta, 'documentos', d.n_documentos) order by d.fecha desc), '[]'::jsonb) as j
    from (select * from public.inv_ventas_dia v
          where upper(trim(v.sku)) = v_sku and v.fecha between p_desde and p_hasta
            and (p_sucursal is null or v.sucursal_id = p_sucursal)
            and (p_canal is null or (case when v.sucursal_id = 'suc-mp' then 'mayorista' else 'tiendas' end) = p_canal)
          order by v.fecha desc limit 400) d
  ),
  res as (   -- totales oficiales del período (cuadran con la fila de la planilla)
    select coalesce(sum(qty_neta), 0) as qty, coalesce(sum(venta), 0) as venta, sum(costo) as costo, sum(margen) as margen,
           coalesce(sum(qty_venta), 0) as qty_venta, coalesce(sum(qty_dev), 0) as qty_dev, coalesce(sum(neto_dev), 0) as neto_dev,
           coalesce(sum(venta) filter (where fuente_costo = 'real'), 0) as venta_real,
           coalesce(sum(venta) filter (where fuente_costo = 'estimado'), 0) as venta_estimada,
           coalesce(sum(venta) filter (where fuente_costo = 'sin_costo'), 0) as venta_sin_costo,
           string_agg(distinct fuente_detalle, ',') as fuentes
    from mes where periodo between v_pd and v_ph
  ),
  meses as (   -- historia de 13 meses hasta el cierre del período
    select coalesce(jsonb_agg(jsonb_build_object('periodo', a.periodo, 'qty', a.qty, 'venta', a.venta, 'costo', a.costo, 'margen', a.margen,
             'venta_real', a.v_real, 'venta_sin_costo', a.v_sc, 'qty_lineas', b.qty, 'lista_bruto', b.lista_bruto, 'total_bruto', b.total_bruto,
             'descuento', b.descuento, 'documentos', b.documentos) order by a.periodo desc), '[]'::jsonb) as j
    from (select periodo, sum(qty_neta) as qty, sum(venta) as venta, sum(costo) as costo, sum(margen) as margen,
                 sum(venta) filter (where fuente_costo = 'real') as v_real, sum(venta) filter (where fuente_costo = 'sin_costo') as v_sc
          from mes where periodo <= v_ph and periodo > to_char(p_hasta - interval '13 months', 'YYYY-MM') group by periodo) a
    left join (select to_char(fecha, 'YYYY-MM') as periodo, sum(qty) as qty, sum(qty * precio_lista_unit) as lista_bruto,
                      sum(total) as total_bruto, sum(descuento_total) as descuento, count(distinct documento_id) as documentos
               from lin where tipo = 'venta' group by 1) b using (periodo)
  ),
  fuentes as (   -- todas las fuentes de costo del SKU
    select coalesce(jsonb_agg(jsonb_build_object('fuente', f.fuente, 'sucursal_id', f.sucursal_id, 'costo', round(f.cu), 'fecha', f.fecha, 'nota', f.nota)
             order by f.orden, f.fecha desc nulls last), '[]'::jsonb) as j
    from (
      select 'pmp' as fuente, 1 as orden, a.sucursal as sucursal_id, a.costo_unitario as cu, a.sync_date as fecha, null::text as nota
      from (select distinct on (sucursal) sucursal, costo_unitario, sync_date from public.productos_sucursal
            where upper(trim(sku)) = v_sku and costo_unitario > 0
            order by sucursal, sync_date desc nulls last, updated_at desc nulls last) a
      union all
      select 'real_bsale', 2, r.sucursal_id, r.costo_real / r.qty, (to_date(r.periodo, 'YYYY-MM') + interval '1 month' - interval '1 day')::date, r.periodo
      from (select distinct on (sucursal_id) sucursal_id, periodo, costo_real, qty from public.bsale_ventas_sku_mes
            where sku = v_sku and qty > 0 and costo_real > 0 order by sucursal_id, periodo desc) r
      union all
      select 'maestro', 3, null, b.costo_unitario, b.updated_at::date, null
      from (select costo_unitario, updated_at from public.productos
            where upper(trim(sku)) = v_sku and costo_unitario > 0 order by updated_at desc nulls last limit 1) b
      union all
      select 'recepcion', 4, null, c.costo, c.fecha, coalesce(nullif(trim(c.documento), ''), 'Sin documento') || ' · ' || coalesce(c.oficina, '')
      from (select costo, fecha, documento, oficina from public.aud_bsale_recepciones
            where upper(trim(sku)) = v_sku and costo > 0 order by fecha desc, bsale_rec_id desc limit 3) c
      union all
      select 'inventario', 5, null, e.cu, e.fecha, e.nota
      from (select d.costo_unitario as cu, i.created_at::date as fecha, i.sucursal_nombre as nota
            from public.log_inv_detalles d join public.log_inv_cabeceras i on i.id = d.inventario_id
            where upper(trim(d.sku)) = v_sku and d.costo_unitario > 0 and coalesce(i.estado, '') <> 'ANULADO'
            order by i.created_at desc limit 1) e
      union all
      select case r.tipo_repo when 'importacion' then 'costeo' else 'oc' end, 6, null, r.costo_repo, r.fecha_repo, r.origen_repo
      from public.v_rent_costo_reposicion r where r.sku = v_sku and r.tipo_repo in ('importacion', 'nacional')
      union all
      select 'kardex', 7, null, k.pmp, (to_date(k.periodo, 'YYYY-MM') + interval '1 month' - interval '1 day')::date, k.periodo
      from (select pmp, periodo from public.inv_kardex_pmp where upper(trim(sku)) = v_sku and pmp > 0 order by periodo desc limit 1) k
    ) f
  ),
  actual as (
    select coalesce(jsonb_agg(jsonb_build_object('sucursal_id', a.sucursal_id, 'costo', round(a.costo_unit), 'fuente', a.fuente, 'fecha', a.fecha_costo)
             order by a.sucursal_id), '[]'::jsonb) as j
    from public.v_rent_costo_actual a where a.sku = v_sku
  )
  select jsonb_build_object(
    'producto', (select to_jsonb(p) from public.v_rent_producto p where p.sku = v_sku),
    'periodo', jsonb_build_object('desde', p_desde, 'hasta', p_hasta, 'sucursal_id', p_sucursal, 'canal', p_canal),
    'resumen', (select to_jsonb(r) from res r),
    'lineas_resumen', (select to_jsonb(t) from tot t),
    'lineas', (select j from lineas),
    'dias', (select j from dias),
    'meses', (select j from meses),
    'fuentes', (select j from fuentes),
    'costo_actual', (select j from actual),
    'precio', jsonb_build_object('habitual', (select habitual from ref), 'habitual_lineas', (select lineas from ref),
                                 'lista_bruto', (select valor_bruto from lista), 'lista_al', (select actualizado_at from lista)),
    'lineas_desde', (select min(fecha) from public.inv_ventas_linea)
  ) into v_res;
  return v_res;
end $$;

revoke all on function public.fn_rent_composicion(text, date, date, text, text) from public, anon;
grant execute on function public.fn_rent_composicion(text, date, date, text, text) to authenticated;
