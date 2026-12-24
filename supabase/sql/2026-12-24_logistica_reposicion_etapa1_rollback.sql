-- Vuelta atrás de 2026-12-24_logistica_reposicion_etapa1.sql
-- Repone desde bkp_reposicion_etapa1_20261224. Cada bloque es independiente: se puede correr solo el que haga falta.

-- 2. Parámetros de cálculo
update public.config_sistema c set valor = b.fila->>'valor'
  from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'config_sistema' and b.clave = c.clave;
delete from public.config_sistema where clave = 'rep_params_modificado';

-- 3. Productos basura e historial basura
insert into public.log_productos
select (jsonb_populate_record(null::public.log_productos, b.fila)).*
  from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'log_productos_basura'
on conflict do nothing;
insert into public.log_ventas_historicas
select (jsonb_populate_record(null::public.log_ventas_historicas, b.fila)).*
  from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'log_ventas_historicas_basura'
on conflict do nothing;

-- 4. Solicitudes pegadas
update public.log_solicitudes_reposicion s
   set etapa = b.fila->>'etapa', es_correccion_admin = (b.fila->>'es_correccion_admin')::boolean,
       forzado_por = b.fila->>'forzado_por', fecha_forzado = (b.fila->>'fecha_forzado')::timestamptz,
       motivo_forzado = b.fila->>'motivo_forzado', motivo_rechazo = b.fila->>'motivo_rechazo',
       hora_inicio_etapa = (b.fila->>'hora_inicio_etapa')::timestamptz
  from public.bkp_reposicion_etapa1_20261224 b where b.tabla = 'log_solicitudes_reposicion' and b.clave = s.folio;

-- 5. venta_mes_1..4
update public.log_productos p
   set venta_mes_1 = (b.fila->>'venta_mes_1')::numeric, venta_mes_2 = (b.fila->>'venta_mes_2')::numeric,
       venta_mes_3 = (b.fila->>'venta_mes_3')::numeric, venta_mes_4 = (b.fila->>'venta_mes_4')::numeric
  from public.bkp_reposicion_etapa1_20261224 b
 where b.tabla = 'log_productos_venta_mes' and b.fila->>'sku' = p.sku and b.fila->>'sucursal_codigo' = p.sucursal_codigo;

-- 6. Función (la app publicada el 24-12 la llama después de cargar el Excel: volver antes a la versión anterior de la app)
-- drop function if exists public.log_fn_reaplicar_reservas(boolean);
