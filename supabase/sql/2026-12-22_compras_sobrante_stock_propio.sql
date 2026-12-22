-- COMPRAS · Cobertura por tienda (22-12-2026) — corrección del sobrante. Aplicada en producción el 22-12-2026
-- como migración compras_cobertura_por_tienda_5_sobrante_fisico. Va después de 2026-12-21_compras_cobertura_por_tienda.sql.
-- Error: una tienda podía entregar su stock contando con una compra que todavía no llega
--        (ej. cerradura 1332: sacaba las 73 u de La Granja, 11 días de su propia venta).
-- Regla: la tienda que entrega se queda siempre con stock propio para plazo + seguridad.
-- Efecto al aplicarla: 2 productos (1332: compra 270 → 342; 1428: entra con 66) y 56 → 54 traslados.
do $mig$
declare
  def text;
  a1 constant text := 's[i]   := greatest(0, floor(least(greatest(0, st[i] - d[i] * n), pp[i] - d[i] * h) + c_eps));';
  a2 constant text := 's[i]   := greatest(0, floor(least(greatest(0, st[i] - d[i] * n) - d[i] * w, pp[i] - d[i] * h) + c_eps));  -- 22-12-2026: se queda con stock propio para plazo + seguridad; lo que viene en camino no se puede trasladar hoy';
begin
  if (select md5(prosrc) from pg_proc where oid = 'public.fn_cmp_rt_calc'::regproc) <> 'c9d28103b1b2c20f81e110004a52daad' then
    raise exception 'fn_cmp_rt_calc no es la versión del 21-12-2026: revisar antes de aplicar';
  end if;
  def := pg_get_functiondef('public.fn_cmp_rt_calc'::regproc);
  if (length(def) - length(replace(def, a1, ''))) / length(a1) <> 1 then
    raise exception 'La línea del sobrante no calza: no se aplicó nada';
  end if;
  execute replace(def, a1, a2);
end $mig$;

comment on column public.cmp_reposicion_v2.sobrante_tienda is
  'Unidades que cada tienda puede entregar: no las vende en plazo + seguridad + cobertura y se queda con stock propio para plazo + seguridad.';

-- VOLVER ATRÁS: volver a correr el bloque "create or replace function public.fn_cmp_rt_calc" de
-- 2026-12-21_compras_cobertura_por_tienda.sql y recalcular con: select public.fn_cmp_reposicion_v2();
