-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK de 2026-12-04_logistica_inv_anulacion.sql
-- Correr bloque por bloque en el SQL Editor.
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 0. Antes de nada: inventarios anulados ────────────────────────────────
-- La versión anterior de la app no conoce el estado ANULADO. Revisa cuáles hay
-- y decide si vuelven a su estado anterior (bloque opcional de abajo).
select id, sucursal_codigo, fecha_planificada, estado_antes_anulacion, anulado_nombre, anulado_at, motivo_anulacion
from public.log_inv_cabeceras where estado = 'ANULADO' order by anulado_at;

-- Opcional: devolverlos a su estado anterior (queda anotado en el historial).
-- do $$
-- begin
--   perform set_config('app.inv_anulacion', 'on', true);
--   update public.log_inv_cabeceras c set
--     estado = coalesce(nullif(c.estado_antes_anulacion, ''), 'CERRADO'),
--     historial_estados = coalesce(c.historial_estados, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
--       'estado', coalesce(nullif(c.estado_antes_anulacion, ''), 'CERRADO'), 'tipo', 'RESTAURACION',
--       'motivo', 'Rollback de la funcionalidad de anulación', 'usuario', 'Soporte ERP',
--       'fecha', to_char(now() at time zone 'America/Santiago', 'YYYY-MM-DD'),
--       'hora', to_char(now() at time zone 'America/Santiago', 'HH24:MI')))
--   where c.estado = 'ANULADO';
-- end $$;

-- ─── 1. Vistas y detección de duplicados: quitar el filtro de ANULADO ──────
do $$
declare
  d text;
begin
  d := pg_get_viewdef('public.v_log_bit_evidencia'::regclass, true);
  execute 'create or replace view public.v_log_bit_evidencia with (security_invoker = on) as ' ||
    replace(d, ' AND c.estado::text <> ''ANULADO''::text AND d.fecha IS NOT NULL', ' AND d.fecha IS NOT NULL');

  d := pg_get_viewdef('public.v_log_bit_riesgo_inventario'::regclass, true);
  execute 'create or replace view public.v_log_bit_riesgo_inventario with (security_invoker = on) as ' ||
    replace(d, 'WHERE (c.estado::text <> ALL (ARRAY[''CERRADO''::text, ''ANULADO''::text])) AND NOT c.es_prueba',
               'WHERE c.estado::text <> ''CERRADO''::text AND NOT c.es_prueba');

  d := pg_get_viewdef('public.v_log_movimientos_dia'::regclass, true);
  execute 'create or replace view public.v_log_movimientos_dia with (security_invoker = on) as ' ||
    replace(d, 'WHERE NOT c.es_prueba AND c.estado::text <> ''ANULADO''::text;', 'WHERE NOT c.es_prueba;');

  d := pg_get_functiondef('public.fn_inv_duplicado_por_contenido(jsonb)'::regprocedure);
  execute replace(d, ' AND c.estado::text <> ''ANULADO''', '');
end
$$;

-- ─── 2. Índice único original de cargas históricas ─────────────────────────
-- Falla si hay una carga anulada y otra vigente con el mismo folio y fecha:
-- en ese caso, resolver antes cuál queda.
drop index if exists public.uq_inv_hist_suc_folio_fecha;
create unique index uq_inv_hist_suc_folio_fecha
  on public.log_inv_cabeceras (sucursal_codigo, folio_original, fecha_planificada)
  where es_historico;

-- ─── 3. Funciones, guardia y columnas ──────────────────────────────────────
drop function if exists public.fn_inv_anular(text, text, text);
drop function if exists public.fn_inv_restaurar(text, text);
drop function if exists public.fn_log_es_admin();
drop trigger  if exists tg_inv_guardia_anulacion on public.log_inv_cabeceras;
drop function if exists public.fn_inv_guardia_anulacion();
alter table public.log_inv_cabeceras drop constraint if exists ck_inv_anulado_con_motivo;
alter table public.log_inv_cabeceras
  drop column if exists anulado_at,
  drop column if exists anulado_por,
  drop column if exists anulado_nombre,
  drop column if exists motivo_anulacion,
  drop column if exists estado_antes_anulacion,
  drop column if exists reemplazado_por;
