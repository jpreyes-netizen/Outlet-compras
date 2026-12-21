-- ════════════════════════════════════════════════════════════════════
-- COMPRAS · Cobertura por tienda (21-12-2026) — VOLVER ATRÁS
-- ════════════════════════════════════════════════════════════════════

-- Opción 1 (recomendada, 1 a 2 minutos): apagar la regla. La compra vuelve al total de la empresa y el resto queda visible para comparar.
-- También se puede hacer en la app: Configuración › Política de compra › paso 5.
update public.cmp_param_algoritmo set valor = 0, actualizado_at = now(), actualizado_por = 'Rollback' where clave = 'regla_tienda';

-- Opción 2: volver a la función anterior y sacar lo nuevo. Ejecutar completo.
/*
do $do$
begin
  execute replace(pg_get_functiondef('public.fn_cmp_reposicion_v2_respaldo_20261221()'::regprocedure),
                  'FUNCTION public.fn_cmp_reposicion_v2_respaldo_20261221()', 'FUNCTION public.fn_cmp_reposicion_v2()');
end $do$;
select public.fn_cmp_reposicion_v2();
drop function if exists public.fn_cmp_regla_tienda();
drop function if exists public.fn_cmp_rt_calc(numeric, jsonb, jsonb, jsonb, numeric, numeric, numeric, numeric, numeric, jsonb, jsonb, numeric);
delete from public.cmp_param_algoritmo where clave in ('regla_tienda', 'venta_min_tienda', 'meses_reparto_tienda');
-- Las vistas v_cmp_quiebres_sku y v_cmp_resumen_calculo, y fn_com_quiebre_eval, se restauran desde 2026-12-21_quiebres_stock_comercial.sql
-- y desde el historial de este repositorio. La tabla cmp_ruta_traslado y las columnas nuevas de cmp_reposicion_v2 pueden quedar: no afectan el cálculo anterior.
*/
