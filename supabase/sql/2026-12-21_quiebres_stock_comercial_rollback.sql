-- Rollback de 2026-12-21_quiebres_stock_comercial.sql
-- OJO: borra los reportes de quiebre registrados. Respaldar antes si ya hay datos:
--   create table com_quiebres_reporte_bak as select * from com_quiebres_reporte;
--   create table com_quiebres_reporte_sku_bak as select * from com_quiebres_reporte_sku;
select cron.unschedule('cmp-quiebre-empresa-diario');
drop view if exists public.v_com_arribos;
drop view if exists public.v_cmp_quiebres_sku;
drop view if exists public.v_com_quiebre_catalogo;
drop function if exists public.fn_cmp_quiebre_empresa_refrescar();
drop function if exists public.fn_cmp_quiebre_gestionar(bigint[], text, text);
drop function if exists public.fn_com_quiebre_anular(bigint, text);
drop function if exists public.fn_com_quiebre_reportar(text, text, numeric, text, text, date);
drop function if exists public.fn_com_quiebre_eval(text, text, numeric);
drop function if exists public.fn_com_precio_ref(text);
drop table if exists public.cmp_quiebre_empresa;
drop table if exists public.com_quiebres_reporte_sku;
drop table if exists public.com_quiebres_reporte;
