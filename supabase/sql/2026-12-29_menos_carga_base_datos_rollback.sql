-- Vuelta atrás de 2026-12-29_menos_carga_base_datos.sql
-- Primero revertir el PR en la app (si no, Comercial queda sin la fecha de primera gestión).
drop function if exists public.fn_com_primera_gestion(text[]);
alter role authenticator reset pgrst.db_prepared_statements;
notify pgrst, 'reload config';
