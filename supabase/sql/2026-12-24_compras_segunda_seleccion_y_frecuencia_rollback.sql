-- Vuelta atrás de 2026-12-24_compras_segunda_seleccion_y_frecuencia.sql
-- Opción 1 · apagar solo la clase A por frecuencia (la segunda selección sigue sin comprarse):
--   update public.cmp_param_algoritmo set valor = 0 where clave = 'abc_frecuencia_min';
--   select public.fn_cmp_reposicion_v2();
-- Opción 2 · volver a la función anterior completa (respaldo en la base del 24-12-2026):
do $do$
begin
  execute replace(pg_get_functiondef('public.fn_cmp_reposicion_v2_respaldo_20261224'::regproc),
                  'FUNCTION public.fn_cmp_reposicion_v2_respaldo_20261224()', 'FUNCTION public.fn_cmp_reposicion_v2()');
end $do$;
delete from public.cmp_param_algoritmo where clave = 'abc_frecuencia_min';
select public.fn_cmp_reposicion_v2();
-- La foto del resultado anterior quedó en public.bkp_cmp_reposicion_v2_20261224.
