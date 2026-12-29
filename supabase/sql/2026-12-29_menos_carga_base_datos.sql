-- 2026-12-29 · Menos carga a la base (caída del ERP de las 10:48 a 11:24)
-- Causa: el servidor (Small, 2 GB) se quedó sin memoria. Cada conexión de la API guarda el plan de
-- cada consulta distinta mientras vive (hasta 30 min). En una tabla simple son 0,016 MB; en las vistas
-- de Personas: v_asis_jornadas 1 MB, v_asis_hhee_dia 3 MB, v_rrhh_integridad 8 MB y
-- v_asis_remuneracion_mes 16 MB por cada forma de consulta. Con 26 conexiones eso ocupó también el
-- servidor nuevo (Medium, 4 GB): 4,76 GB comprometidos de 4,73.

-- 1) La API deja de guardar planes en cada conexión. APLICADO en producción el 29-12-2026 a las 11:52
--    con el visto bueno de JP. No requiere reinicio.
alter role authenticator set pgrst.db_prepared_statements = 'false';
notify pgrst, 'reload config';

-- 2) Primera gestión de cada cotización en una sola consulta (app Comercial: Seguimiento y Mi día).
--    Antes la app leía com_seguimiento_log de a 150 cotizaciones (unas 40 consultas por carga).
--    Misma regla que tenía la app: primer registro de la bitácora que no sea "sin_contactar",
--    con la fecha en UTC, tal como la recortaba la pantalla. Respeta los permisos de quien consulta.
create or replace function public.fn_com_primera_gestion(p_ids text[])
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(jsonb_object_agg(x.doc_id, x.f), '{}'::jsonb)
  from (
    select l.doc_id, to_char(min(l.created_at) at time zone 'UTC', 'YYYY-MM-DD') as f
    from com_seguimiento_log l
    where l.doc_id = any (p_ids)
      and l.estado is distinct from 'sin_contactar'
    group by l.doc_id
  ) x
$$;
revoke all on function public.fn_com_primera_gestion(text[]) from public, anon;
grant execute on function public.fn_com_primera_gestion(text[]) to authenticated, service_role;
