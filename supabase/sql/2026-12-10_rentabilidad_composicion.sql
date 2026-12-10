-- INVENTARIO · RENTABILIDAD · Composición del margen (10-dic-2026)
-- Pedido de JP: al pinchar una fila de Rentabilidad ver cómo se compone el margen (precio, descuento, costo, documentos)
-- y saber qué son los códigos "SIN TIPO" que sólo muestran un número.
--
-- 1. inv_ventas_linea: cada línea de boleta, factura y nota de crédito de BSALE (folio, sala, vendedor, precio de lista,
--    descuento, neto, total). La llena la edge function bsale-ventas-lineas: cron diario (5 días hacia atrás) y carga
--    histórica por tramos desde la cola rent_lineas_cola.
-- 2. bsale_sku_nombre: nombre en BSALE de cada SKU vendido (sirve para los códigos que no están en el maestro).
-- 3. bsale_precio_lista: precio de lista vigente en BSALE por variante.
-- 4. v_rent_producto: usa el nombre de BSALE cuando el SKU no está en el maestro y agrega en_maestro y nombre_bsale.
-- 5. fn_rent_composicion: todo lo que muestra el detalle de una fila en una sola consulta.

-- ═══ 1. Tablas ═══════════════════════════════════════════════════════════════
create table if not exists public.inv_ventas_linea (
  detalle_id        bigint primary key,          -- id de la línea en BSALE
  documento_id      bigint not null,
  codesii           int not null,
  tipo              text not null check (tipo in ('venta', 'nc')),
  doc_tipo          text,
  folio             bigint,
  fecha             date not null,
  office_id         int,
  sucursal_id       text,
  sku               text not null,
  variant_id        bigint,
  producto_bsale    text,
  variante_bsale    text,
  qty               numeric not null default 0,
  precio_lista_unit numeric,                     -- con IVA, antes del descuento registrado
  descuento_total   numeric not null default 0,  -- con IVA
  descuento_neto    numeric not null default 0,
  neto              numeric not null default 0,
  total             numeric not null default 0,  -- con IVA
  price_list_id     int,
  vendedor_id       int,
  vendedor          text,
  emisor_id         int,
  cliente_id        bigint,
  nota              text,
  sincronizado_at   timestamptz not null default now()
);
create index if not exists inv_ventas_linea_sku_fecha on public.inv_ventas_linea (sku, fecha);
create index if not exists inv_ventas_linea_fecha on public.inv_ventas_linea (fecha, codesii);

create table if not exists public.bsale_sku_nombre (
  sku            text primary key,
  producto       text,
  variante       text,
  variant_id     bigint,
  actualizado_at timestamptz not null default now()
);

create table if not exists public.bsale_precio_lista (
  price_list_id  int not null,
  variant_id     bigint not null,
  valor_neto     numeric,
  valor_bruto    numeric,
  actualizado_at timestamptz not null default now(),
  primary key (price_list_id, variant_id)
);

alter table public.inv_ventas_linea  enable row level security;
alter table public.bsale_sku_nombre   enable row level security;
alter table public.bsale_precio_lista enable row level security;
drop policy if exists inv_ventas_linea_ver on public.inv_ventas_linea;
create policy inv_ventas_linea_ver on public.inv_ventas_linea for select to authenticated using (public.fn_rent_puede_ver());
drop policy if exists bsale_sku_nombre_ver on public.bsale_sku_nombre;
create policy bsale_sku_nombre_ver on public.bsale_sku_nombre for select to authenticated using (true);
drop policy if exists bsale_precio_lista_ver on public.bsale_precio_lista;
create policy bsale_precio_lista_ver on public.bsale_precio_lista for select to authenticated using (public.fn_rent_puede_ver());
revoke all on public.inv_ventas_linea, public.bsale_sku_nombre, public.bsale_precio_lista from anon;
revoke insert, update, delete, truncate on public.inv_ventas_linea, public.bsale_sku_nombre, public.bsale_precio_lista from authenticated;
grant select on public.inv_ventas_linea, public.bsale_sku_nombre, public.bsale_precio_lista to authenticated;

-- ═══ 2. Cola de carga histórica (tramos de días → bsale-ventas-lineas) ═══════
create table if not exists public.rent_lineas_cola (
  id          bigserial primary key,
  fecha_desde date not null,
  fecha_hasta date not null,
  estado      text not null default 'pendiente',
  intentos    int not null default 0,
  req_id      bigint,
  resultado   text,
  creado_at   timestamptz not null default now(),
  enviado_at  timestamptz,
  cerrado_at  timestamptz
);
alter table public.rent_lineas_cola enable row level security;
revoke all on public.rent_lineas_cola from anon, authenticated;

create or replace function public.fn_rent_lineas_encolar(p_desde date, p_hasta date, p_dias int default 7)
returns int language plpgsql security definer set search_path = public as $$
declare v_ini date := p_desde; v_fin date; v_n int := 0;
begin
  while v_ini <= p_hasta loop
    v_fin := least(v_ini + (p_dias - 1), p_hasta);
    insert into rent_lineas_cola (fecha_desde, fecha_hasta) values (v_ini, v_fin);
    v_ini := v_fin + 1; v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- Un tramo por llamada; si BSALE o la función fallan, el tramo se parte en dos
create or replace function public.fn_rent_lineas_procesar_cola()
returns text language plpgsql security definer set search_path = public as $$
declare v_env record; v_resp record; v_next record; v_req bigint; v_mitad date;
begin
  for v_env in select * from rent_lineas_cola where estado = 'enviado' order by id loop
    select status_code, left(content, 400) as body into v_resp from net._http_response where id = v_env.req_id;
    if found then
      if v_resp.status_code = 200 then
        update rent_lineas_cola set estado = 'ok', resultado = v_resp.body, cerrado_at = now() where id = v_env.id;
      elsif v_env.fecha_hasta > v_env.fecha_desde then
        v_mitad := v_env.fecha_desde + ((v_env.fecha_hasta - v_env.fecha_desde) / 2);
        insert into rent_lineas_cola (fecha_desde, fecha_hasta) values (v_env.fecha_desde, v_mitad), (v_mitad + 1, v_env.fecha_hasta);
        update rent_lineas_cola set estado = 'error', resultado = 'partido: ' || coalesce(v_resp.status_code, 0) || ' ' || coalesce(v_resp.body, ''), cerrado_at = now() where id = v_env.id;
      else
        update rent_lineas_cola set estado = 'error', resultado = 'día indivisible: ' || coalesce(v_resp.status_code, 0) || ' ' || coalesce(v_resp.body, ''), cerrado_at = now() where id = v_env.id;
      end if;
    elsif v_env.enviado_at < now() - interval '10 minutes' then
      if v_env.intentos < 2 then update rent_lineas_cola set estado = 'pendiente' where id = v_env.id;
      else update rent_lineas_cola set estado = 'error', resultado = 'sin respuesta', cerrado_at = now() where id = v_env.id; end if;
    else
      return 'esperando tramo ' || v_env.id;
    end if;
  end loop;

  select * into v_next from rent_lineas_cola where estado = 'pendiente' order by id limit 1;
  if not found then
    perform cron.unschedule('rent-lineas-cola');
    return 'cola vacía: job desprogramado';
  end if;

  select net.http_post(
    url := 'https://hutrxzxygjkemgcirqid.supabase.co/functions/v1/bsale-ventas-lineas',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := jsonb_build_object('fecha_desde', v_next.fecha_desde::text, 'fecha_hasta', v_next.fecha_hasta::text, 'user_id', 'carga-historica'),
    timeout_milliseconds := 200000) into v_req;
  update rent_lineas_cola set estado = 'enviado', req_id = v_req, intentos = intentos + 1, enviado_at = now() where id = v_next.id;
  return 'enviado tramo ' || v_next.id;
end $$;

revoke all on function public.fn_rent_lineas_encolar(date, date, int) from public, anon, authenticated;
revoke all on function public.fn_rent_lineas_procesar_cola() from public, anon, authenticated;

-- ═══ 3. Producto: nombre de BSALE para los códigos que no están en el maestro ═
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
  select upper(trim(sku)) as sku, nullif(trim(producto), '') as producto, nullif(trim(variante), '') as variante
  from public.bsale_sku_nombre
),
k as (
  select distinct upper(trim(kit_sku)) as sku from public.bsale_kits where coalesce(es_kit, true)
),
x as (
  select u.sku,
         coalesce(p.producto, m.producto, b.producto, bn.producto || coalesce(' ' || bn.variante, ''), u.sku) as producto,
         coalesce(p.tipo, m.tipo, b.tipo, 'SIN TIPO') as tipo,
         m.marca,
         coalesce(m.activo, true) as activo,
         k.sku is not null as es_kit,
         (p.sku is not null or m.sku is not null) as en_maestro,
         bn.producto || coalesce(' ' || bn.variante, '') as nombre_bsale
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
       en_maestro, nombre_bsale
from y
where public.fn_rent_puede_ver();

-- ═══ 4. Composición del margen de un SKU en un período ═══════════════════════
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
           count(*) as lineas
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

-- ═══ 5. Programación (corrida el 10-12-2026 después de desplegar bsale-ventas-lineas) ═════
-- Diario 02:20 de Chile: los últimos 5 días y las listas de precio usadas.
-- select cron.schedule('rent-lineas-diario', '20 5 * * *', $c$
--   select net.http_post(url := 'https://hutrxzxygjkemgcirqid.supabase.co/functions/v1/bsale-ventas-lineas',
--                        headers := '{"Content-Type":"application/json"}'::jsonb,
--                        body := '{"dias": 5, "precios": true}'::jsonb, timeout_milliseconds := 200000)
-- $c$);
-- Carga histórica en tramos de 7 días, 2026 primero; el job se desprograma solo al vaciar la cola.
-- select public.fn_rent_lineas_encolar('2026-01-01', '2026-12-10', 7);   -- 50 tramos
-- select public.fn_rent_lineas_encolar('2025-01-01', '2025-12-31', 7);   -- 53 tramos
-- select cron.schedule('rent-lineas-cola', '30 seconds', 'select public.fn_rent_lineas_procesar_cola()');

-- ═══ ROLLBACK ════════════════════════════════════════════════════════════════
-- select cron.unschedule('rent-lineas-diario');  select cron.unschedule('rent-lineas-cola');
-- drop function if exists public.fn_rent_composicion(text, date, date, text, text);
-- Volver a crear v_rent_producto con la definición de 2026-12-09_rentabilidad_producto.sql (sin bn, en_maestro ni nombre_bsale):
--   como las columnas nuevas están al final, hay que hacer drop view ... cascade y recrear las dependientes, o dejarla.
-- drop function if exists public.fn_rent_lineas_procesar_cola(); drop function if exists public.fn_rent_lineas_encolar(date, date, int);
-- drop table if exists public.rent_lineas_cola, public.bsale_precio_lista, public.bsale_sku_nombre, public.inv_ventas_linea;
