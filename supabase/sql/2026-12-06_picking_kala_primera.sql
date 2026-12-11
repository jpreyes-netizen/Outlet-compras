-- ═══════════════════════════════════════════════════════════════════════════
-- LOGÍSTICA · PICKING · PUERTAS KALA VUELVEN A PRIMERA (06-dic-2026)
-- Pedido de Omar Márquez (Jefe de Bodega Maipú), reenviado por Christian Reyes
-- (correo "ERP Boletas", 03-12-2026). Instruido por JP el 06-12-2026.
--
-- Problema
--  · En la Sucursal Maipú las KALA BLANCA 70X200 y 80X200 salían en la
--    ZONA SEGUNDA / DESCONTINUADOS (carpa) porque estaban en la lista manual
--    log_sku_segunda como "descontinuado" (carga del 11-08-2026). En BSALE son
--    PUERTA INTERIOR 1RA y cambiaron de precio: van en la ZONA BODEGA · PRIMERA.
--  · La 65X200 y la 75X200 nunca estuvieron en la lista: ya salían en primera.
--
-- Qué hace
--  1. Desactiva las dos KALA en log_sku_segunda (no se borran: queda la nota).
--     Esa lista la leen el Picking (zona y aviso de segunda), el motor
--     picking-motor (tiene_segunda de las órdenes nuevas) y Comercial: las KALA
--     quedan con descuento por tabla, como cualquier puerta de primera.
--  2. Recalcula tiene_segunda de las órdenes abiertas que traen KALA 70/80, con
--     las mismas reglas del motor (tipo 2DA/SEGUNDA, nombre DESCONTINUADA o SKU
--     en la lista activa). Las órdenes cerradas no se tocan: son historia.
--
-- Aplicado en producción el 06-12-2026 a las 23:30 (Chile), vía MCP:
-- 2 SKU desactivados y 10 órdenes abiertas recalculadas (5 La Granja, 5 Maipú).
-- Las pantallas de Picking abiertas deben recargarse (F5): la lista se lee al
-- abrir el módulo. El motor la relee solo en pocos minutos.
-- Rollback: 2026-12-06_picking_kala_primera_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. KALA 70/80 salen de la lista de segunda ────────────────────────────
update public.log_sku_segunda
set activo = false,
    nota = concat_ws(' · ', nullif(nota, ''),
      '06-12-2026: vuelve a 1ª selección por cambio de precio; pasa al picking de bodega (zona primera). Solicitud Omar Márquez vía Christian Reyes, instruido por JP.')
where trim(sku) in ('77223179571186', '77706913979858') and activo
returning sku, producto, activo;

-- ─── 2. Marca de segunda de las órdenes abiertas con KALA 70/80 ────────────
with afectadas as (
  select distinct o.id
  from public.log_picking_ordenes o
  join public.log_picking_items i on i.orden_id = o.id
  where trim(i.sku) in ('77223179571186', '77706913979858')
    and o.estado not in ('entregada', 'anulada', 'desistida')
    and coalesce(o.archivada, false) = false
),
recalc as (
  select a.id,
    exists (
      select 1 from public.log_picking_items i
      where i.orden_id = a.id
        and ( coalesce(i.tipo_producto, '') ~* '(^|[^A-Z0-9])(2DA|SEGUNDA)([^A-Z0-9]|$)'
           or coalesce(i.producto, '') ~* '(^|[^A-ZÁÉÍÓÚ0-9])DESCONTINUAD[OA]S?([^A-ZÁÉÍÓÚ0-9]|$)'
           or exists (select 1 from public.log_sku_segunda s
                      where s.activo and trim(s.sku) = trim(i.sku)) )
    ) as seg
  from afectadas a
)
update public.log_picking_ordenes o
set tiene_segunda = r.seg
from recalc r
where o.id = r.id and o.tiene_segunda is distinct from r.seg
returning o.folio, o.sucursal_codigo, o.estado, o.tiene_segunda;
