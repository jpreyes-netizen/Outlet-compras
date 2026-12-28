-- ════════════════════════════════════════════════════════════════════════════
-- 2026-12-28 · Logística · Alertas de reparto en Reposición
-- Pedido de JP: avisar cuando se pide más de lo sugerido y a qué sucursal se deja
-- corta. Topes de días por sucursal: Christian Reyes, 24-12-2026.
--
-- Solo agrega: una columna, tres parámetros y una función de lectura.
-- No cambia el cálculo de lo sugerido, las reservas ni solicitudes existentes.
-- Vuelta atrás: 2026-12-28_logistica_alertas_reparto_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

-- 1 · Lo que se avisó y el motivo con que se envió igual (lista, un registro por momento)
alter table public.log_solicitudes_reposicion add column if not exists alertas_reparto jsonb;
comment on column public.log_solicitudes_reposicion.alertas_reparto is
  'Alertas de reparto vistas al crear o modificar la solicitud y el motivo con que se envió igual: [{momento, por, fecha, motivo, fecha_stock, lineas:[…]}]';

-- 2 · Tope de días de venta por sucursal. No pisa valores existentes.
insert into public.config_sistema (clave, valor) values
  ('rep_tope_dias_lg', '21'),
  ('rep_tope_dias_mp', '21'),
  ('rep_tope_dias_la', '45')
on conflict (clave) do nothing;

-- 3 · Todo lo que necesita el cálculo, en una sola lectura.
--     Stock: la última foto de BSALE (inv_stock_snap: automática 01:30 y a pedido). La tabla de
--     Reposición usa el Excel que se sube a mano y puede tener días de atraso (el cargado el 23-12
--     traía el stock del 22-12 en la madrugada), así que la alerta no parte de ahí. Se entrega
--     también el stock que muestra la app, para avisar cuando difiere. Si el Excel fuera posterior
--     a la foto, o el producto no está en ella, se usa el de la app.
--     · Una bodega auxiliar se suma a su sucursal; la venta es la de la sala (regla R7).
--     · Pedido: solicitado que no ha salido del CD (mismo criterio de log_fn_reaplicar_reservas).
--     · En camino: despachado que todavía no entra al stock BSALE de la tienda. En La Granja y Maipú
--       BSALE lo suma el mismo día del despacho (137 de 155 casos medidos en nov-dic, antes de
--       recibirlo en la app); en Los Ángeles, después de recibirlo. Por eso se mira si el stock de
--       la tienda ya subió, en vez de sumar siempre el tránsito.
--     · p_excluir_sol: al modificar una solicitud, la propia no cuenta como pedido.
create or replace function public.log_fn_base_reparto(p_skus text[], p_meses integer default 6, p_excluir_sol uuid default null)
returns jsonb
language sql
stable
security invoker
set search_path to 'public'
as $function$
  with suc as (
    select codigo, coalesce(codigo_padre, codigo) as grupo, coalesce(es_centro_distribucion, false) as es_cd, bsale_office_id as office
      from log_sucursales
     where activa
  ),
  k as (select distinct sku from unnest(p_skus) as t(sku) where coalesce(sku, '') <> ''),
  ref as (
    select f.d as foto, e.d as excel, coalesce(f.d >= e.d, f.d is not null) as usar
      from (select max(snap_date) as d from inv_stock_snap) f
     cross join (select max(case when valor ~ '^\d{4}-\d{2}-\d{2}' then left(valor, 10)::date end) as d
                   from config_sistema where clave = 'log_fecha_stock_bsale') e
  ),
  foto as (
    select n.sku, s.codigo, sum(n.qty) as qty, max(n.updated_at) as hora
      from inv_stock_snap n
      join k on k.sku = n.sku
      join suc s on s.office = n.office_id
     where n.snap_date = (select foto from ref where usar)
     group by n.sku, s.codigo
  ),
  prod as (
    select p.sku, s.codigo, s.grupo, s.es_cd, f.qty as bsale, f.sku is not null as en_foto,
           coalesce(p.stock_actual, 0) as app, coalesce(p.stock_maipu, 0) as disponible, coalesce(p.stock_transito, 0) as transito,
           p.venta_mes_1, p.venta_mes_2, p.venta_mes_3, p.venta_mes_4,
           p.dias_fabricacion, p.dias_emergencia, p.dias_cobertura_objetivo
      from log_productos p
      join k on k.sku = p.sku
      join suc s on s.codigo = p.sucursal_codigo
      left join foto f on f.sku = p.sku and f.codigo = p.sucursal_codigo
     where p.activo
  ),
  -- Solicitudes que salen del CD, en curso o recibidas hace poco, con lo despachado de cada ítem
  item as (
    select i.sku, sd.grupo, s.id as sol_id, s.folio, s.etapa, s.fecha_recepcion, coalesce(s.tipo_sol, 'normal') as tipo,
           coalesce(i.cantidad_a_despachar, 0) as pedido, coalesce(d.u, 0) as despachado, d.fecha
      from log_solicitudes_reposicion s
      join log_sol_rep_items i on i.sol_id = s.id and not coalesce(i.eliminado, false)
      join k on k.sku = i.sku
      left join suc sd on sd.codigo = s.sucursal_codigo
      left join lateral (
        select sum(di.cantidad_despachada) as u, min(dp.fecha_despacho) as fecha
          from log_sol_despacho_items di
          join log_sol_despachos dp on dp.id = di.despacho_id
         where di.sol_item_id = i.id and coalesce(dp.estado, '') <> 'cancelado' and not coalesce(di.no_carga, false)) d on true
     where (s.etapa in ('solicitado', 'suc_confirma', 'analisis', 'cd_valida', 'despachado')
            or (s.etapa = 'recibido' and s.fecha_recepcion >= (select foto from ref) - 3))
       and coalesce(s.sucursal_origen_codigo, 'cd_mp') = 'cd_mp'
       and not coalesce(s.es_flujo_inverso, false)
       and coalesce(s.tipo_sol, 'normal') in ('normal', 'extraordinaria', 'venta_directa')
  ),
  pedido as (
    select sku, grupo, sol_id, folio, tipo, greatest(0, pedido - despachado) as u
      from item where etapa in ('solicitado', 'suc_confirma', 'analisis', 'cd_valida')
  ),
  pend as (
    select sku, grupo, sum(u) as u, string_agg(distinct folio, ', ') as folios
      from pedido
     where u > 0 and grupo is not null and tipo <> 'venta_directa' and (p_excluir_sol is null or sol_id <> p_excluir_sol)
     group by sku, grupo
  ),
  comprometido as (
    select sku, sum(u) as u from pedido where p_excluir_sol is null or sol_id <> p_excluir_sol group by sku
  ),
  propio as (
    select sku, sum(u) as u from pedido where sol_id = p_excluir_sol group by sku
  ),
  -- Despachado hace poco (con tope en lo pedido, por si un despacho quedó registrado dos veces)
  salida as (
    select sku, grupo, tipo, fecha, least(despachado, pedido) as u
      from item
     where least(despachado, pedido) > 0 and fecha >= (select foto from ref) - 10
  ),
  camino as (
    select x.sku, x.grupo, sum(x.u) as u
      from salida x
     where x.tipo <> 'venta_directa'
       and not exists (select 1
                         from inv_stock_snap a
                         join inv_stock_snap b on b.sku = a.sku and b.office_id = a.office_id and b.snap_date = a.snap_date - 1
                         join suc s on s.office = a.office_id and s.grupo = x.grupo and not s.es_cd
                        where a.sku = x.sku and a.snap_date >= x.fecha - 1 and a.qty - b.qty >= 0.5 * x.u)
     group by x.sku, x.grupo
  ),
  -- Salió del CD y BSALE todavía no lo rebaja (en 95 % de los casos lo rebaja el mismo día)
  sin_rebajar as (
    select x.sku, sum(x.u) as u
      from salida x
     where x.fecha >= (select foto from ref) - 1
       and not exists (select 1
                         from inv_stock_snap a
                         join inv_stock_snap b on b.sku = a.sku and b.office_id = a.office_id and b.snap_date = a.snap_date - 1
                         join suc s on s.office = a.office_id and s.es_cd
                        where a.sku = x.sku and a.snap_date >= x.fecha - 1 and b.qty - a.qty >= 0.5 * x.u)
     group by x.sku
  ),
  serie as (
    select sku, sucursal_codigo as grupo,
           jsonb_agg(jsonb_build_array(anio || '-' || lpad(mes::text, 2, '0'), cantidad) order by anio, mes) as s
      from (select h.sku, h.sucursal_codigo, h.anio, h.mes, h.cantidad,
                   row_number() over (partition by h.sku, h.sucursal_codigo order by h.anio desc, h.mes desc) as n
              from log_ventas_historicas h
              join k on k.sku = h.sku
             where h.sucursal_codigo in (select codigo from suc where not es_cd and codigo = grupo)) z
     where n <= greatest(2, p_meses + 1)
     group by sku, sucursal_codigo
  ),
  -- Venta del mes en curso (sincronización diaria de BSALE): el cálculo usa meses cerrados y no la ve
  mes as (
    select v.sku, s.grupo, sum(v.qty_neta) as u
      from inv_ventas_dia v
      join k on k.sku = v.sku
      join suc s on s.office = v.office_id and not s.es_cd
     where v.fecha >= date_trunc('month', now() at time zone 'America/Santiago')::date
     group by v.sku, s.grupo
  ),
  tienda as (
    select p.sku, p.grupo, bool_or(p.en_foto) as en_foto,
           sum(coalesce(p.bsale, p.app)) as stock, sum(p.app) as app, sum(p.transito) as transito_app,
           (array_agg(jsonb_build_array(coalesce(p.venta_mes_1, 0), coalesce(p.venta_mes_2, 0), coalesce(p.venta_mes_3, 0), coalesce(p.venta_mes_4, 0))
              order by (p.codigo = p.grupo) desc))[1] as vm,
           max(coalesce(p.dias_fabricacion, 15) + coalesce(p.dias_emergencia, 0)) as minimo,
           max(coalesce(p.dias_cobertura_objetivo, 30)) as objetivo
      from prod p
     where not p.es_cd
     group by p.sku, p.grupo
  ),
  por_suc as (
    select t.sku,
           jsonb_object_agg(t.grupo, jsonb_build_object(
             'stock', t.stock, 'app', t.app,
             'transito', case when t.en_foto then coalesce(ca.u, 0) else t.transito_app end,
             'pendiente', coalesce(pe.u, 0), 'folios', coalesce(pe.folios, ''),
             'vm', t.vm, 'serie', coalesce(se.s, '[]'::jsonb), 'mes', coalesce(me.u, 0), 'minimo', t.minimo, 'objetivo', t.objetivo)) as sucs
      from tienda t
      left join camino ca on ca.sku = t.sku and ca.grupo = t.grupo
      left join pend pe on pe.sku = t.sku and pe.grupo = t.grupo
      left join serie se on se.sku = t.sku and se.grupo = t.grupo
      left join mes me on me.sku = t.sku and me.grupo = t.grupo
     group by t.sku
  ),
  cd as (
    select sku, max(disponible) as app, sum(bsale) filter (where es_cd) as bsale from prod group by sku
  )
  select jsonb_build_object(
           'foto', (select max(hora) from foto), 'excel', (select excel from ref),
           'skus', coalesce(jsonb_object_agg(k.sku, jsonb_build_object(
             -- disponible: BSALE menos lo pedido por otras solicitudes y lo que ya salió sin rebajar
             'cd', case when cd.bsale is null then coalesce(cd.app, 0) + coalesce(pr.u, 0)
                        else greatest(0, cd.bsale - coalesce(co.u, 0) - coalesce(sr.u, 0)) end,
             'cd_app', coalesce(cd.app, 0) + coalesce(pr.u, 0),
             'sucs', coalesce(ps.sucs, '{}'::jsonb))) filter (where k.sku is not null), '{}'::jsonb))
    from (select 1) uno
    left join k on true
    left join cd on cd.sku = k.sku
    left join por_suc ps on ps.sku = k.sku
    left join propio pr on pr.sku = k.sku
    left join comprometido co on co.sku = k.sku
    left join sin_rebajar sr on sr.sku = k.sku;
$function$;

comment on function public.log_fn_base_reparto(text[], integer, uuid) is
  'Datos para las alertas de reparto de Reposición (solo lectura): disponible del CD y stock BSALE, en camino, pedido y venta por sucursal.';

revoke all on function public.log_fn_base_reparto(text[], integer, uuid) from public, anon;
grant execute on function public.log_fn_base_reparto(text[], integer, uuid) to authenticated, service_role;
