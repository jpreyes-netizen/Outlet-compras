-- ═══════════════════════════════════════════════════════════════════
-- Inventario · paquete 2: ERI sin 0/0 y guardia de cierre (C2 y F13)
-- Outlet de Puertas · 23-12-2026
--
-- 1. v_inv_resumen suma la columna lineas_cero_cero: productos en 0 en el
--    sistema que se contaron en 0. La pantalla decide cuándo se usan (desde
--    enero de 2027 no cuentan en el ERI). Las demás columnas no cambian.
-- 2. Guardia en la base: un inventario no pasa a CERRADO con reconteos por
--    digitar, aunque alguien tenga abierta una versión anterior del ERP.
--
-- Es aditivo: la versión publicada funciona igual con o sin este archivo.
-- Vuelta atrás: 2026-12-23_logistica_inv_cierre_revision_rollback.sql
-- ═══════════════════════════════════════════════════════════════════
begin;

create or replace view public.v_inv_resumen with (security_invoker = on) as
select inventario_id,
       count(*)::integer as lineas,
       count(*) filter (where contador1_cantidad is not null or contador2_cantidad is not null or stock_fisico is not null)::integer as lineas_contadas,
       count(*) filter (where stock_fisico is not null and coalesce(diferencia, 0::numeric) = 0::numeric)::integer as lineas_cuadran,
       count(*) filter (where stock_fisico is not null)::integer as lineas_conciliadas,
       coalesce(sum(diferencia) filter (where stock_fisico is not null), 0::numeric) as dif_unidades,
       coalesce(sum(diferencia * coalesce(costo_unitario, precio_costo_ref::numeric, 0::numeric)) filter (where stock_fisico is not null), 0::numeric) as dif_valor,
       count(*) filter (where stock_fisico = 0 and coalesce(stock_sistema, 0::numeric) = 0::numeric)::integer as lineas_cero_cero
  from public.log_inv_detalles
 group by inventario_id;

create or replace function public.fn_inv_guardia_cierre()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  n integer;
begin
  if new.estado = 'CERRADO' and old.estado is distinct from 'CERRADO' and not coalesce(new.es_historico, false) then
    select count(*) into n
      from public.log_inv_detalles d
     where d.inventario_id = new.id
       and coalesce(d.requiere_reconteo, false)
       and not coalesce(d.reconteo_completado, false)
       -- los productos declarados como no inventariados no se recuentan
       and not coalesce((new.toma -> 'excepciones') ? d.id::text, false);
    if n > 0 then
      raise exception 'No se puede cerrar %: quedan % reconteo(s) por digitar.', new.id, n using errcode = 'check_violation';
    end if;
  end if;
  return new;
end
$$;

drop trigger if exists tg_inv_guardia_cierre on public.log_inv_cabeceras;
create trigger tg_inv_guardia_cierre
  before update of estado on public.log_inv_cabeceras
  for each row execute function public.fn_inv_guardia_cierre();

commit;
