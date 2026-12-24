-- ═══════════════════════════════════════════════════════════════════════════
-- Reposición de sucursales · Etapa 1: limpieza de datos (24-12-2026)
-- Visto bueno de Christian Reyes (correo del 24-12-2026) a la propuesta del 21-12.
-- Detalle: claude/reposicion_etapa1_24dic.md (documento del proyecto).
--
-- 1. Respaldo de todo lo que se cambia  (bkp_reposicion_etapa1_20261224)
-- 2. Parámetros de cálculo a sus valores de diseño
-- 3. Productos basura de log_productos (sucursal = código de barras o título)
-- 4. Solicitudes pegadas desde agosto–octubre
-- 5. venta_mes_1..4: de semanas a meses, desde log_ventas_historicas
-- 6. Función log_fn_reaplicar_reservas(): la carga del Excel deja de borrar
--    las reservas del CD y el tránsito a tiendas
--
-- Vuelta atrás: 2026-12-24_logistica_reposicion_etapa1_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Respaldo ────────────────────────────────────────────────────────────
create table if not exists public.bkp_reposicion_etapa1_20261224 (
  id bigserial primary key,
  tabla text not null,
  clave text,
  fila jsonb not null,
  respaldado_at timestamptz not null default now()
);
alter table public.bkp_reposicion_etapa1_20261224 enable row level security;

insert into public.bkp_reposicion_etapa1_20261224 (tabla, clave, fila)
select 'config_sistema', c.clave, to_jsonb(c) from public.config_sistema c
 where c.clave in ('rep_meses_analisis','rep_umbral_quiebre_pct','rep_outlier_factor','rep_excluir_mes_actual')
   and not exists (select 1 from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'config_sistema');

insert into public.bkp_reposicion_etapa1_20261224 (tabla, clave, fila)
select 'log_productos_basura', p.sku || '|' || p.sucursal_codigo, to_jsonb(p) from public.log_productos p
 where p.sucursal_codigo not in (select codigo from public.log_sucursales)
   and not exists (select 1 from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'log_productos_basura');

insert into public.bkp_reposicion_etapa1_20261224 (tabla, clave, fila)
select 'log_solicitudes_reposicion', s.folio, to_jsonb(s) from public.log_solicitudes_reposicion s
 where s.folio in ('REP000222','REP000231','REP000287','REP000327','REP000374','REP000391')
   and not exists (select 1 from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'log_solicitudes_reposicion');

insert into public.bkp_reposicion_etapa1_20261224 (tabla, clave, fila)
select 'log_productos_venta_mes', p.sku || '|' || p.sucursal_codigo,
       jsonb_build_object('sku', p.sku, 'sucursal_codigo', p.sucursal_codigo,
                          'venta_mes_1', p.venta_mes_1, 'venta_mes_2', p.venta_mes_2, 'venta_mes_3', p.venta_mes_3, 'venta_mes_4', p.venta_mes_4)
  from public.log_productos p
 where p.sucursal_codigo in (select codigo from public.log_sucursales)
   and not exists (select 1 from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'log_productos_venta_mes');

insert into public.bkp_reposicion_etapa1_20261224 (tabla, clave, fila)
select 'log_ventas_historicas_basura', v.sku || '|' || v.sucursal_codigo || '|' || v.anio || '-' || v.mes, to_jsonb(v) from public.log_ventas_historicas v
 where v.sucursal_codigo not in (select codigo from public.log_sucursales)
   and not exists (select 1 from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'log_ventas_historicas_basura');

-- ── 2. Parámetros de cálculo ───────────────────────────────────────────────
-- Estaban en 9 meses · quiebre 10 % · pico 3× · mes en curso incluido (cambiados el 3 y 4 de septiembre).
-- Vuelven a los valores de diseño: 6 meses cerrados · quiebre 30 % · pico 2× · mes en curso excluido.
insert into public.config_sistema (clave, valor, descripcion) values
  ('rep_meses_analisis', '6', 'Reposición: meses cerrados que entran al promedio de venta'),
  ('rep_umbral_quiebre_pct', '30', 'Reposición: un mes bajo este % del mejor mes se trata como quiebre'),
  ('rep_outlier_factor', '2', 'Reposición: un mes sobre este múltiplo de la mediana se acota'),
  ('rep_excluir_mes_actual', 'true', 'Reposición: el mes en curso, incompleto, no entra al promedio'),
  ('rep_params_modificado', 'Etapa 1 · visto bueno de Christian Reyes · 24-12-2026', 'Reposición: quién y cuándo cambió los parámetros de cálculo')
on conflict (clave) do update set valor = excluded.valor, descripcion = excluded.descripcion;

-- ── 3. Productos basura ────────────────────────────────────────────────────
-- Filas creadas por cargas de Excel con las columnas corridas: la "sucursal" es un código de barras o un título.
delete from public.log_productos p where p.sucursal_codigo not in (select codigo from public.log_sucursales);
delete from public.log_ventas_historicas v where v.sucursal_codigo not in (select codigo from public.log_sucursales);

-- ── 4. Solicitudes pegadas ─────────────────────────────────────────────────
-- Cierre administrativo, igual que el cambio de etapa del Súper Admin: no mueve stock
-- (el stock de las tiendas lo manda BSALE) y no entra a los tiempos de entrega (sin fecha de recepción).
update public.log_solicitudes_reposicion s
   set etapa = 'recibido', es_correccion_admin = true,
       forzado_por = 'Juan Pablo Reyes', fecha_forzado = now(),
       motivo_forzado = 'Cierre administrativo etapa 1 de reposición: despachada entre agosto y octubre y nunca recepcionada en el ERP',
       motivo_rechazo = '[CIERRE ADMINISTRATIVO · Juan Pablo Reyes · 24-12-2026] Despachada entre agosto y octubre y nunca recepcionada en el ERP. Sin movimiento de stock.',
       hora_inicio_etapa = now()
 where s.folio in ('REP000222','REP000287','REP000327','REP000374','REP000391') and s.etapa = 'despachado';

update public.log_solicitudes_reposicion s
   set etapa = 'anulado', es_correccion_admin = true,
       motivo_rechazo = '[CIERRE ADMINISTRATIVO · Juan Pablo Reyes · 24-12-2026] Traspaso entre tiendas en validación desde el 26-08-2026, nunca despachado.',
       hora_inicio_etapa = now()
 where s.folio = 'REP000231' and s.etapa = 'cd_valida';

-- ── 5. venta_mes_1..4 en meses ─────────────────────────────────────────────
-- El Excel venía con períodos semanales y la app los leía como meses. Se reponen los cuatro
-- últimos meses de la serie mensual (septiembre a diciembre de 2026; diciembre va en curso).
with vh as (
  select sku, sucursal_codigo,
         max(cantidad) filter (where mes = 9)  m1, max(cantidad) filter (where mes = 10) m2,
         max(cantidad) filter (where mes = 11) m3, max(cantidad) filter (where mes = 12) m4
    from public.log_ventas_historicas where anio = 2026 and mes between 9 and 12 group by 1, 2)
update public.log_productos p
   set venta_mes_1 = coalesce(vh.m1, 0), venta_mes_2 = coalesce(vh.m2, 0), venta_mes_3 = coalesce(vh.m3, 0), venta_mes_4 = coalesce(vh.m4, 0)
  from vh where vh.sku = p.sku and vh.sucursal_codigo = p.sucursal_codigo;

update public.log_productos p
   set venta_mes_1 = 0, venta_mes_2 = 0, venta_mes_3 = 0, venta_mes_4 = 0
 where p.sucursal_codigo in (select codigo from public.log_sucursales)
   and not exists (select 1 from public.log_ventas_historicas v
                    where v.sku = p.sku and v.sucursal_codigo = p.sucursal_codigo and v.anio = 2026 and v.mes between 9 and 12);

-- ── 6. Reservas del CD y tránsito a tiendas ────────────────────────────────
-- La carga del Excel deja stock_maipu = stock del CD en BSALE y stock_transito = 0, con lo que
-- lo solicitado y aún no despachado vuelve a aparecer como disponible para otra tienda.
-- Esta función lo recompone desde las solicitudes, que son el registro oficial:
--   · Reservado del CD  = lo pedido y aún no despachado de las solicitudes vivas que salen del CD
--                         (BSALE descuenta del CD recién al emitir la guía).
--   · Tránsito a tienda = lo despachado y aún no recibido (BSALE lo suma a la tienda al recibir).
-- Se llama justo después de cargar el Excel, cuando stock_actual del CD es el de BSALE.
-- p_aplicar = false solo calcula y devuelve el resumen, sin escribir.
create or replace function public.log_fn_reaplicar_reservas(p_aplicar boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_res jsonb;
begin
  drop table if exists t_rr_items, t_rr_res, t_rr_tra;

  create temp table t_rr_items on commit drop as
  select s.id sol_id, s.folio, s.etapa, s.sucursal_codigo destino, coalesce(s.tipo_sol, 'normal') tipo,
         i.id item_id, i.sku, coalesce(i.cantidad_a_despachar, 0) pedido,
         coalesce((select sum(di.cantidad_despachada) from public.log_sol_despacho_items di
                     join public.log_sol_despachos d on d.id = di.despacho_id
                    where di.sol_item_id = i.id and coalesce(d.estado, '') <> 'cancelado' and not coalesce(di.no_carga, false)), 0) despachado,
         coalesce((select sum(coalesce(di.cantidad_recibida, di.cantidad_despachada)) from public.log_sol_despacho_items di
                     join public.log_sol_despachos d on d.id = di.despacho_id
                    where di.sol_item_id = i.id and d.estado = 'recibido' and not coalesce(di.no_carga, false)), 0) recibido
    from public.log_solicitudes_reposicion s
    join public.log_sol_rep_items i on i.sol_id = s.id and not coalesce(i.eliminado, false)
   where s.etapa in ('solicitado', 'suc_confirma', 'analisis', 'cd_valida', 'despachado')
     and coalesce(s.sucursal_origen_codigo, 'cd_mp') = 'cd_mp'
     and not coalesce(s.es_flujo_inverso, false)
     and coalesce(s.tipo_sol, 'normal') in ('normal', 'extraordinaria', 'venta_directa')
     and coalesce(i.sku, '') <> '';

  -- Reservado: pedido menos despachado, mientras la solicitud no esté despachada completa
  create temp table t_rr_res on commit drop as
  select sku, sum(greatest(0, pedido - despachado)) reservado, count(distinct folio) solicitudes
    from t_rr_items where etapa <> 'despachado' group by sku having sum(greatest(0, pedido - despachado)) > 0;

  -- Tránsito: despachado (con tope en lo pedido, por si un despacho quedó registrado dos veces) menos recibido
  create temp table t_rr_tra on commit drop as
  select destino, sku, sum(greatest(0, least(despachado, pedido) - recibido)) transito
    from t_rr_items where tipo <> 'venta_directa' and destino in (select codigo from public.log_sucursales where codigo <> 'cd_mp')
   group by destino, sku having sum(greatest(0, least(despachado, pedido) - recibido)) > 0;

  select jsonb_build_object(
           'aplicado', p_aplicar,
           'skus_reservados', (select count(*) from t_rr_res),
           'unidades_reservadas', (select coalesce(sum(reservado), 0) from t_rr_res),
           'solicitudes_con_reserva', (select count(distinct folio) from t_rr_items where etapa <> 'despachado' and pedido > despachado),
           'skus_en_transito', (select count(*) from t_rr_tra),
           'unidades_en_transito', (select coalesce(sum(transito), 0) from t_rr_tra),
           'reservas_sobre_stock', (select count(*) from t_rr_res r
                                      left join public.log_productos cd on cd.sku = r.sku and cd.sucursal_codigo = 'cd_mp'
                                     where r.reservado > coalesce(cd.stock_actual, 0)))
    into v_res;

  if p_aplicar then
    -- stock_maipu (copia en todas las filas del producto) = stock del CD menos lo reservado
    update public.log_productos p
       set stock_maipu = greatest(0, coalesce(cd.stock_actual, 0) - coalesce(r.reservado, 0))
      from public.log_productos cd
      left join t_rr_res r on r.sku = cd.sku
     where cd.sucursal_codigo = 'cd_mp' and p.sku = cd.sku
       and p.stock_maipu is distinct from greatest(0, coalesce(cd.stock_actual, 0) - coalesce(r.reservado, 0));

    update public.log_productos p
       set stock_transito = coalesce(t.transito, 0)
      from (select p2.sku, p2.sucursal_codigo, tr.transito
              from public.log_productos p2
              left join t_rr_tra tr on tr.sku = p2.sku and tr.destino = p2.sucursal_codigo
             where p2.sucursal_codigo in (select codigo from public.log_sucursales where codigo <> 'cd_mp')) t
     where p.sku = t.sku and p.sucursal_codigo = t.sucursal_codigo
       and coalesce(p.stock_transito, 0) is distinct from coalesce(t.transito, 0);
  end if;

  return v_res;
end $function$;

revoke all on function public.log_fn_reaplicar_reservas(boolean) from public, anon;
grant execute on function public.log_fn_reaplicar_reservas(boolean) to authenticated, service_role;
