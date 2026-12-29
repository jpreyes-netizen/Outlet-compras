-- Vuelta atrás de 2026-12-23_logistica_inv_cierre_revision.sql
-- La vista se borra y se crea de nuevo porque PostgreSQL no permite quitar una columna con REPLACE.
begin;

drop trigger if exists tg_inv_guardia_cierre on public.log_inv_cabeceras;
drop function if exists public.fn_inv_guardia_cierre();

drop view if exists public.v_inv_resumen;
create view public.v_inv_resumen with (security_invoker = on) as
select inventario_id,
       count(*)::integer as lineas,
       count(*) filter (where contador1_cantidad is not null or contador2_cantidad is not null or stock_fisico is not null)::integer as lineas_contadas,
       count(*) filter (where stock_fisico is not null and coalesce(diferencia, 0::numeric) = 0::numeric)::integer as lineas_cuadran,
       count(*) filter (where stock_fisico is not null)::integer as lineas_conciliadas,
       coalesce(sum(diferencia) filter (where stock_fisico is not null), 0::numeric) as dif_unidades,
       coalesce(sum(diferencia * coalesce(costo_unitario, precio_costo_ref::numeric, 0::numeric)) filter (where stock_fisico is not null), 0::numeric) as dif_valor
  from public.log_inv_detalles
 group by inventario_id;
grant all on public.v_inv_resumen to authenticated, service_role;

commit;
