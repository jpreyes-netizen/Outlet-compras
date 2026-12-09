-- ════════════════════════════════════════════════════════════════════════════
-- REVERSA · Selección de personal (2026-12-09_rrhh_seleccion.sql)
-- Borra las solicitudes, candidatos y bitácora del módulo. No toca tablas
-- existentes. Si el bucket rrhh-seleccion tiene archivos, vaciarlo antes desde
-- Storage (Supabase no permite borrar archivos con SQL).
-- ════════════════════════════════════════════════════════════════════════════
drop policy if exists rrhh_sel_obj_sel on storage.objects;
drop policy if exists rrhh_sel_obj_ins on storage.objects;
drop policy if exists rrhh_sel_obj_upd on storage.objects;
drop policy if exists rrhh_sel_obj_del on storage.objects;
delete from storage.buckets where id = 'rrhh-seleccion';

drop table if exists public.rrhh_sel_eventos;
drop table if exists public.rrhh_sel_candidatos;
drop table if exists public.rrhh_sel_solicitudes;
drop table if exists public.rrhh_sel_responsables;

drop function if exists public.fn_rrhh_sel_pendientes();
drop function if exists public.fn_rrhh_sel_comentar(bigint, text);
drop function if exists public.fn_rrhh_sel_cancelar(bigint, text);
drop function if exists public.fn_rrhh_sel_cerrar(bigint, text, text);
drop function if exists public.fn_rrhh_sel_volver_busqueda(bigint, text);
drop function if exists public.fn_rrhh_sel_decidir(bigint, text, text);
drop function if exists public.fn_rrhh_sel_presentar(bigint, bigint[]);
drop function if exists public.fn_rrhh_sel_iniciar(bigint, text);
drop function if exists public.fn_rrhh_sel_confirmar_condicion(bigint);
drop function if exists public.fn_rrhh_sel_resolver(bigint, text, text, integer, numeric);
drop function if exists public.fn_rrhh_sel_enviar(bigint);
drop function if exists public.fn_rrhh_sel_cand_log();
drop function if exists public.fn_rrhh_sel_cand_guardia();
drop function if exists public.fn_rrhh_sel_sol_creada();
drop function if exists public.fn_rrhh_sel_sol_guardia();
drop function if exists public.fn_rrhh_sel_nombre(text);
drop function if exists public.fn_rrhh_sel_resp(text);
drop function if exists public.fn_rrhh_sel_notificar(bigint, text[], text, text);
drop function if exists public.fn_rrhh_sel_log(bigint, text, text, text, text, bigint);
drop function if exists public.fn_rrhh_sel_puede_ver(bigint);
drop function if exists public.fn_rrhh_sel_es_aprobador();
drop function if exists public.fn_rrhh_sel_uid();
