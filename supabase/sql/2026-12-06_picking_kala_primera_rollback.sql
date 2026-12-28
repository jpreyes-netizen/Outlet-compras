-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK de 2026-12-06_picking_kala_primera.sql
-- Las KALA 70/80 vuelven a la ZONA SEGUNDA / DESCONTINUADOS. Correr bloque por
-- bloque en el SQL Editor y recargar (F5) las pantallas de Picking abiertas.
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. KALA 70/80 vuelven a la lista de segunda ───────────────────────────
update public.log_sku_segunda
set activo = true,
    nota = concat_ws(' · ', nullif(nota, ''),
      to_char(now() at time zone 'America/Santiago', 'DD-MM-YYYY') || ': rollback, vuelve a segunda / descontinuado.')
where trim(sku) in ('77223179571186', '77706913979858') and not activo
returning sku, producto, activo;

-- ─── 2. Recalcular la marca de segunda de las órdenes abiertas ─────────────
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
