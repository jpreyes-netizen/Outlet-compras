-- Vuelta atrás de 2026-12-23_compras_equivalencias.sql

-- OPCIÓN 1 (recomendada): apagar la regla. La compra vuelve a pedir producto por producto en 1 a 2 minutos y los grupos se conservan.
--   También se hace en Planificación › Equivalencias o en Configuración › Política de compra, paso 8.
-- update public.cmp_param_algoritmo set valor = 0, actualizado_at = now(), actualizado_por = 'NOMBRE' where clave = 'regla_equivalencias';

-- OPCIÓN 2: quitar todo. Primero volver la pantalla a la versión anterior y después correr lo que sigue.
-- OJO: borra los grupos y las excepciones. Respaldar antes si se van a reutilizar:
--   create table cmp_equiv_grupo_bak as select * from cmp_equiv_grupo;
--   create table cmp_equiv_sku_bak   as select * from cmp_equiv_sku;
begin;

-- La función diaria, como estaba antes del cambio
do $do$
begin
  execute replace(pg_get_functiondef('public.fn_cmp_reposicion_v2_respaldo_20261223()'::regprocedure),
                  'FUNCTION public.fn_cmp_reposicion_v2_respaldo_20261223()', 'FUNCTION public.fn_cmp_reposicion_v2()');
end $do$;

-- Quiebres de stock, sin la señal «lo cubre un equivalente»
do $do$
declare v_def text := pg_get_viewdef('public.v_cmp_quiebres_sku'::regclass); v_n text;
begin
  v_n := regexp_replace(v_def, E'\\n\\s*WHEN [^\\n]*''En quiebre, lo cubre un equivalente''::text', '');
  if v_n = v_def then raise exception 'No se encontró la señal en v_cmp_quiebres_sku'; end if;
  execute 'create or replace view public.v_cmp_quiebres_sku with (security_invoker = on) as ' || v_n;
end $do$;

-- Resumen del cálculo, sin las cuatro columnas nuevas (quitar columnas obliga a crear la vista de nuevo)
do $do$
declare v_def text := pg_get_viewdef('public.v_cmp_resumen_calculo'::regclass); v_n text;
begin
  v_n := regexp_replace(v_def, E',\\s*\\(?COALESCE\\(\\( SELECT p\\.valor\\s+FROM cmp_param_algoritmo p\\s+WHERE \\(?p\\.clave = ''regla_equivalencias''.*(\\n\\s*FROM cmp_reposicion_v2;\\s*)$', E'\\1');
  if v_n = v_def or v_n ilike '%equiv%' then raise exception 'No se pudo limpiar v_cmp_resumen_calculo'; end if;
  drop view public.v_cmp_resumen_calculo;
  execute 'create view public.v_cmp_resumen_calculo with (security_invoker = true) as ' || v_n;
  revoke all on public.v_cmp_resumen_calculo from anon;
  grant all on public.v_cmp_resumen_calculo to authenticated, service_role;
end $do$;

drop function if exists public.fn_cmp_equivalencias();
drop view     if exists public.v_cmp_equiv_oferta;
drop table    if exists public.cmp_equiv_miembro, public.cmp_equiv_resultado, public.cmp_equiv_sku, public.cmp_equiv_grupo;
drop function if exists public.fn_cmp_equiv_log();
drop function if exists public.fn_cmp_equiv_factor(text, text, numeric);
drop function if exists public.fn_cmp_equiv_norm(text);
alter table public.cmp_reposicion_v2
  drop column if exists equiv_grupo, drop column if exists equiv_linea, drop column if exists repo_bruta,
  drop column if exists repo_equiv, drop column if exists por_reaprobar, drop column if exists por_aprobar;
delete from public.cmp_param_algoritmo where clave in ('regla_equivalencias', 'equiv_reaprobacion', 'equiv_dias_vencida');
drop function if exists public.fn_cmp_reposicion_v2_respaldo_20261223();
commit;

-- El borrado de los parámetros queda en el historial y el sistema recalcula solo en 1 a 2 minutos.
