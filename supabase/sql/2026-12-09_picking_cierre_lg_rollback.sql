-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK de 2026-12-09_picking_cierre_lg.sql
-- Devuelve archivada y obs de las 735 órdenes de La Granja a como estaban,
-- desde el respaldo. Vuelven a la cola de Picking al recargar (F5).
-- ═══════════════════════════════════════════════════════════════════════════
update public.log_picking_ordenes o
set archivada = b.archivada,
    obs = b.obs
from public._backup_picking_cierre_lg_20261209 b
where b.id = o.id
returning o.folio, o.estado, o.archivada;

-- Cuando ya no se necesite el respaldo:
-- drop table public._backup_picking_cierre_lg_20261209;
