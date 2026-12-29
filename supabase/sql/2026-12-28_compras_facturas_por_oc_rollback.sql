-- ════════════════════════════════════════════════════════════════════
-- DESHACER Facturas por OC (28-12-2026)
-- Borra la tarea diaria, las vistas, las funciones y las tablas del módulo. No toca nada anterior.
-- Las facturas que ya quedaron asociadas siguen asociadas: el paso 0 las suelta, solo si se quiere.
-- Aparte de este archivo: borrar la edge function cmp-agente-facturas, volver oc-vigia-diaria a su versión anterior y
-- revertir el PR. La pantalla sin estas tablas muestra un error solo dentro de Facturas por OC.
-- ════════════════════════════════════════════════════════════════════

-- 0. Opcional: soltar lo que asoció el agente, y respaldar antes quién era quién
-- create table public.bkp_facturas_oc_agente as select id, folio, oc_id, oc_match, now() respaldo_at from public.libro_compras where oc_match = 'agente';
-- update public.libro_compras set oc_id = null, oc_match = null where oc_match = 'agente';

do $do$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'cmp-agente-facturas-diario';
  end if;
end $do$;

drop function if exists public.fn_cmp_fact_listado(jsonb), public.fn_cmp_fact_pendientes();

drop view if exists public.v_cmp_fact_aviso, public.v_cmp_fact_proveedor, public.v_cmp_fact_factura, public.v_cmp_fact_oc, public.v_cmp_fact_oc_item, public.v_cmp_fact_reparto, public.v_cmp_fact_recibido, public.v_cmp_fact_saldo, public.v_cmp_fact_doc, public.v_cmp_fact_codigo, public.v_cmp_fact_oc_de, public.v_cmp_fact_oc_producto;

drop function if exists public.fn_cmp_fact_cerrar(bigint, integer, integer, text), public.fn_cmp_fact_pagos(), public.fn_cmp_fact_corregidas(timestamptz), public.fn_cmp_danadas(text), public.fn_cmp_bsale_guardar(uuid, jsonb), public.fn_cmp_fact_por_verificar(integer), public.fn_cmp_dte_error(uuid, text, boolean), public.fn_cmp_fact_auto(boolean), public.fn_cmp_fact_estado(),
  public.fn_cmp_fact_por_leer(integer), public.fn_cmp_fact_gestionar(text, numeric, text, text, date), public.fn_cmp_fact_descartar(uuid, text, text), public.fn_cmp_fact_desasociar(uuid, text), public.fn_cmp_fact_aceptar(bigint[]), public.fn_cmp_fact_asociar(uuid, text),
  public.fn_cmp_fact_quien(text), public.fn_cmp_fact_sugerir(boolean), public.fn_cmp_fact_candidatas(uuid[]), public.fn_cmp_fact_donde(numeric, text, numeric, text, boolean), public.fn_cmp_miles(numeric), public.fn_cmp_sucursal(text), public.fn_cmp_fact_parear(uuid[]), public.fn_cmp_dte_guardar(uuid, jsonb),
  public.fn_cmp_factor(numeric, numeric, numeric, numeric), public.fn_cmp_parecido(text, integer[], text[], numeric, numeric, text, integer[], text[], numeric, numeric), public.fn_cmp_linea_uds(text, numeric), public.fn_cmp_palabras(text), public.fn_cmp_medidas_calzan(integer[], integer[]),
  public.fn_cmp_medidas(text), public.fn_cmp_docs(text), public.fn_cmp_oc_citada(text);

drop table if exists public.cmp_fact_corrida, public.cmp_fact_anticipo, public.cmp_fact_pago, public.cmp_fact_gestion, public.cmp_fact_sugerencia, public.cmp_bsale_recepcion, public.cmp_dte_linea, public.cmp_dte;

delete from public.config_sistema where clave = 'facturas_oc_auto';
