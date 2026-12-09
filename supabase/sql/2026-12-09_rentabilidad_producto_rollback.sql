-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK de 2026-12-09_rentabilidad_producto.sql
-- Correr bloque por bloque en el SQL Editor.
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 0. Antes de nada: respaldo de lo que se perdería ─────────────────────
-- bsale_ventas_sku_mes guarda el Detalle de ventas por SKU que se cargó desde
-- Finanzas; rent_alerta_gestion y rent_alerta_log, lo que el equipo decidió
-- con cada alerta. Si tienen filas, exportarlas antes de borrar.
select 'bsale_ventas_sku_mes' as tabla, count(*) from public.bsale_ventas_sku_mes
union all select 'rent_alerta_gestion', count(*) from public.rent_alerta_gestion
union all select 'rent_alerta_log', count(*) from public.rent_alerta_log
union all select 'rent_margen_tipo', count(*) from public.rent_margen_tipo;

-- ─── 1. Vistas (de la más dependiente a la base) ───────────────────────────
drop view if exists public.v_rent_alertas;
drop view if exists public.v_rent_vigente;
drop view if exists public.v_rent_control_mes;
drop view if exists public.v_rent_resumen_mes;
drop view if exists public.v_rent_sku_mes;
drop view if exists public.v_rent_costo_reposicion;
drop view if exists public.v_rent_costo_actual;
drop view if exists public.v_rent_producto;

-- ─── 2. Funciones ──────────────────────────────────────────────────────────
drop function if exists public.fn_rent_base(text, text);
drop function if exists public.fn_bsale_sku_cargar(jsonb, text);
drop function if exists public.fn_rent_gestionar(text, text, text, text, text, text, text);
drop function if exists public.fn_rent_guardar_config(jsonb);
drop function if exists public.fn_rent_guardar_margen_tipo(text, numeric, text);

-- ─── 3. Tablas (borra los datos: ver bloque 0) ─────────────────────────────
drop table if exists public.rent_alerta_log;
drop table if exists public.rent_alerta_gestion;
drop table if exists public.rent_margen_tipo;
drop table if exists public.rent_config;
drop table if exists public.bsale_ventas_sku_mes;

-- Las políticas de las tablas ya no existen; las funciones de permiso se quitan al final
drop function if exists public.fn_rent_puede_configurar();
drop function if exists public.fn_rent_puede_ver();

-- ─── 4. Acceso de la Jefa de Adm. y Finanzas a Inventario ──────────────────
-- Solo si se quiere revertir también el acceso (se dio para ver rentabilidad).
delete from public.usuario_acceso
where usuario_id = 'USR-FIN-022' and app_codigo = 'inventario'
  and asignado_por = 'Rentabilidad por producto (aprobado por JP 09-12-2026)';
