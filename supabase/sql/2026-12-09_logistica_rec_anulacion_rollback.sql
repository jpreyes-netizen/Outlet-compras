-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK · Anulación de recepciones (2026-12-09_logistica_rec_anulacion.sql)
-- Ejecutar en orden. El bloque 1 devuelve las anuladas al estado que tenían.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Devolver las anuladas a su estado anterior ─────────────────────────
do $do$
begin
  perform set_config('app.log_rec_anulacion', 'on', true);
  update public.log_recepciones set
    estado = coalesce(nullif(btrim(coalesce(estado_antes_anulacion, '')), ''), 'completado'),
    notas  = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''),
               '[Rollback de anulación · estuvo anulada: ' || coalesce(motivo_anulacion, '—') || ']')
  where estado = 'anulada';
end
$do$;

-- ─── 2. Vistas: quitar el filtro de anuladas ───────────────────────────────
do $do$
declare v_def text;
begin
  v_def := pg_get_viewdef('public.v_log_movimientos_dia'::regclass, true);
  v_def := replace(v_def, E'\n  WHERE lower(COALESCE(r.estado, ''''::text)) <> ''anulada''::text\nUNION ALL', E'\nUNION ALL');
  execute 'create or replace view public.v_log_movimientos_dia with (security_invoker = on) as ' || rtrim(v_def, E'; \n');

  v_def := pg_get_viewdef('public.v_oc_vinculo_sugerencias'::regclass, true);
  v_def := replace(v_def, ' AND COALESCE(lr.estado, ''''::text) <> ''anulada''::text) AS recepciones_logistica', ') AS recepciones_logistica');
  execute 'create or replace view public.v_oc_vinculo_sugerencias as ' || rtrim(v_def, E'; \n');
end
$do$;

-- ─── 3. Funciones, trigger y regla ─────────────────────────────────────────
drop trigger if exists tg_logrec_guardia_anulacion on public.log_recepciones;
drop function if exists public.tg_logrec_guardia_anulacion();
drop function if exists public.fn_log_rec_anular(uuid, text, uuid);
drop function if exists public.fn_log_rec_restaurar(uuid, text);
alter table public.log_recepciones drop constraint if exists ck_logrec_anulada_con_motivo;
drop index if exists public.idx_logrec_duplicado_de;

-- ─── 4. Columnas (solo si se quiere borrar el historial de anulaciones) ────
-- alter table public.log_recepciones
--   drop column if exists duplicado_de, drop column if exists estado_antes_anulacion,
--   drop column if exists motivo_anulacion, drop column if exists anulado_nombre,
--   drop column if exists anulado_por, drop column if exists anulado_at;
