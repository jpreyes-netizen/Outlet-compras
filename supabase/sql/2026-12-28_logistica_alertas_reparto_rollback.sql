-- Vuelta atrás de 2026-12-28_logistica_alertas_reparto.sql
-- Publicar antes una versión de la app sin las alertas: la actual lee la función y escribe la columna.
-- La columna guarda los motivos con que se envió sobre lo sugerido: se conserva salvo que se
-- decida lo contrario (última línea, comentada).
drop function if exists public.log_fn_base_reparto(text[], integer, uuid);
delete from public.config_sistema where clave in ('rep_tope_dias_lg', 'rep_tope_dias_mp', 'rep_tope_dias_la');
-- alter table public.log_solicitudes_reposicion drop column if exists alertas_reparto;
