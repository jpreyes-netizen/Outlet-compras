-- ROLLBACK · Comercial · módulo de descuentos v1 (04-dic-2026)
-- Borra TODO lo creado por 2026-12-04_comercial_descuentos.sql, incluidas las
-- solicitudes registradas. Respaldar antes si ya hay datos de marcha blanca:
--   create table _bkp_com_desc_solicitudes as select * from com_desc_solicitudes;
--   create table _bkp_com_desc_eventos as select * from com_desc_eventos;
-- Los archivos del bucket com-descuentos se borran desde Storage (el bucket
-- debe quedar vacío antes del último paso).

select cron.unschedule('com-desc-vencer') where exists (select 1 from cron.job where jobname = 'com-desc-vencer');

do $do$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'com_desc_solicitudes') then
    execute 'alter publication supabase_realtime drop table public.com_desc_solicitudes';
  end if;
end $do$;

drop policy if exists com_desc_obj_ins on storage.objects;
drop policy if exists com_desc_obj_sel on storage.objects;
drop policy if exists com_desc_obj_del on storage.objects;

drop table if exists public.com_desc_eventos cascade;
drop table if exists public.com_desc_solicitudes cascade;
drop table if exists public.com_desc_tramos cascade;
drop table if exists public.com_desc_categorias cascade;
drop table if exists public.com_desc_parametros cascade;
drop table if exists public.com_desc_tablas_log cascade;

drop function if exists public.com_desc_crear(jsonb);
drop function if exists public.com_desc_decidir(uuid, text, numeric, text);
drop function if exists public.com_desc_cerrar(uuid, text, text, text, text);
drop function if exists public.com_desc_anular(uuid, text);
drop function if exists public.com_desc_verificar(bigint);
drop function if exists public.com_desc_guardar_categoria(jsonb);
drop function if exists public.com_desc_guardar_parametros(jsonb);
drop function if exists public.fn_com_desc_vencer();
drop function if exists public.fn_com_desc_avisos();
drop function if exists public.fn_com_desc_tramos_check();
drop function if exists public.fn_com_desc_sucs_visibles();
drop function if exists public.fn_com_desc_uid();
drop function if exists public.fn_com_desc_ve_todo();
drop function if exists public.fn_com_desc_actor();
drop function if exists public.fn_com_desc_estado_label(text);
drop function if exists public.fn_com_desc_plazo(int);
drop function if exists public.fn_com_desc_clp(numeric);
drop function if exists public.fn_com_desc_pct(numeric);
drop function if exists public.fn_com_desc_num(numeric);

-- Último paso, con el bucket ya vacío:
-- delete from storage.buckets where id = 'com-descuentos';
