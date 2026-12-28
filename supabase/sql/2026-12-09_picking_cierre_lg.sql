-- ═══════════════════════════════════════════════════════════════════════════
-- LOGÍSTICA · PICKING · CIERRE ADMINISTRATIVO LA GRANJA (09-dic-2026)
-- Reclamo de Francisco Tapia (La Granja): en Picking aparecían pedidos web de
-- septiembre con fecha reciente. No era un cambio del sistema: desde el 01-12
-- Bayron Maureira venía cerrando como entregadas órdenes de agosto a octubre
-- que seguían abiertas, y el ERP registra el cierre como fecha de entrega.
--  · 321 cerradas así: 289 despachos que quedaron despachados en diciembre a
--    nombre de Daniel Cartes (167 con la guía igual al folio) y 32 retiros con
--    comprobante fechado en diciembre.
--  · 414 seguían abiertas desde antes del 01-11.
--
-- Mismo criterio que el CIERRE MB LA del 24-11-2026: se archivan con nota y sin
-- exigir respaldo; el estado no se toca. Aprobado por JP el 09-12-2026.
--  · cerrada_limpieza: recibidas antes del 01-11 y registradas como entregadas
--    desde el 01-12 (321).
--  · abierta_antigua: recibidas antes del 01-11 y todavía abiertas (414).
--
-- Efecto: salen de la cola y del KPI de abiertas +7 días (La Granja: 776 → 362),
-- en Respaldos quedan EXENTAS y las abiertas archivadas quedan fuera del OTIF
-- ("archivada sin cierre"). Las 321 entregadas siguen contando en el OTIF y en
-- firmas de agosto a octubre, igual que las 82 de Los Ángeles.
--
-- Aplicado en producción el 09-12-2026 a las 16:55 (Chile), vía MCP: 735 órdenes.
-- Respaldo completo: public._backup_picking_cierre_lg_20261209 (RLS sin políticas).
-- Rollback: 2026-12-09_picking_cierre_lg_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. Respaldo de las órdenes que se tocan ───────────────────────────────
create table public._backup_picking_cierre_lg_20261209 as
select case when o.estado = 'entregada' then 'cerrada_limpieza' else 'abierta_antigua' end as grupo,
       now() as respaldado_at, o.*
from public.log_picking_ordenes o
where o.sucursal_codigo = 'lg' and coalesce(o.archivada, false) = false
  and o.recibida_at < '2026-11-01 03:00:00+00'                       -- 01-11-2026 00:00 Chile
  and ( (o.estado = 'entregada' and o.entregada_at >= '2026-12-01 03:00:00+00')
        or o.estado not in ('entregada', 'anulada', 'desistida') );

alter table public._backup_picking_cierre_lg_20261209 enable row level security;

-- ─── 2. Cierre administrativo: archivada + nota (la nota anterior se conserva) ─
with upd as (
  update public.log_picking_ordenes o
  set archivada = true,
      obs = concat_ws(' · ',
        case when b.grupo = 'cerrada_limpieza' then
          '[CIERRE LG 09-12-2026] Orden recibida el ' || to_char(o.recibida_at at time zone 'America/Santiago', 'DD-MM-YYYY')
          || ' y registrada como entregada el ' || to_char(o.entregada_at at time zone 'America/Santiago', 'DD-MM-YYYY')
          || ' por ' || coalesce(nullif(o.entregado_por, ''), 'bodega')
          || ' en la limpieza de pendientes antiguos; esa es la fecha del cierre en el ERP, no necesariamente la de la entrega. Se archiva sin exigir respaldo.'
        else
          '[CIERRE LG 09-12-2026] Orden recibida el ' || to_char(o.recibida_at at time zone 'America/Santiago', 'DD-MM-YYYY')
          || ' sin entrega registrada en el ERP (pendientes anteriores al 01-11-2026). Se archiva sin exigir respaldo.'
        end,
        nullif(o.obs, ''))
  from public._backup_picking_cierre_lg_20261209 b
  where b.id = o.id and o.estado = b.estado and coalesce(o.archivada, false) = false
  returning b.grupo, o.estado
)
select grupo, estado, count(*) as archivadas from upd group by 1, 2 order by 1, 2;
