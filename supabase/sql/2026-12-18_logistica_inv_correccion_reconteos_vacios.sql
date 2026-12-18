-- ═══════════════════════════════════════════════════════════════════
-- 2026-12-18 · Logística · Corrección de datos: reconteos guardados vacíos
--
-- El botón "Guardar reconteos" de la conciliación (quitado en esta versión)
-- guardaba como recontadas, sin cantidad, las líneas que solo estaban marcadas
-- para reconteo. Quedaban con stock_fisico vacío y el cierre las dejaba fuera
-- del ajuste sin aviso. En producción pasó en dos documentos reales:
--
--   INV-2026-LG-006  La Granja, cíclico Molduras y Terminaciones, 16-12-2026.
--                    12 líneas, forma FINAL, nunca se recontaron: la cantidad
--                    final es la digitada (contador1_cantidad).
--                    BSALE se ajustó con esas cantidades (recepción $155.354 y
--                    consumo $176.605 vs $155.612 y $177.883 recalculados aquí).
--   INV-2026-CD-MP-020  CD Maipú, general, 16-12-2026. 1 línea (2 puertas
--                    Huerquehue 100x210) recontada por Cristian Diaz: la
--                    cantidad final es la del reconteo (reconteo_cantidad).
--                    BSALE no recibió esas 2 unidades (la recepción salió del
--                    Excel del ERP): eso lo resuelve Operaciones en BSALE.
--
-- No toca log_productos: el stock del maestro viene de BSALE.
-- Solo corrige líneas con reconteo_completado = true y stock_fisico vacío.
-- Para revisar antes: el SELECT del final debe dar 12 y 1.
-- ═══════════════════════════════════════════════════════════════════

begin;

-- La Granja: la cantidad final es la digitada; no hubo reconteo
update public.log_inv_detalles set
  stock_fisico        = contador1_cantidad,
  reconteo_completado = false,
  requiere_reconteo   = false,
  contador2_nombre    = null,
  contador2_at        = null
where inventario_id = 'INV-2026-LG-006'
  and reconteo_completado and stock_fisico is null
  and reconteo_cantidad is null and contador1_cantidad is not null;

-- CD: la cantidad final es la del reconteo de Cristian Diaz
update public.log_inv_detalles set
  stock_fisico     = reconteo_cantidad,
  contador2_nombre = null,
  contador2_at     = null
where inventario_id = 'INV-2026-CD-MP-020'
  and reconteo_completado and stock_fisico is null
  and reconteo_cantidad is not null;

-- Neto del conteo guardado con el respaldo, recalculado con las líneas corregidas
update public.log_inv_cabeceras c set ajuste_monto_clp = x.neta
from (select inventario_id, round(coalesce(sum(diferencia * costo_unitario)
        filter (where stock_fisico is not null and costo_unitario > 0 and costo_unitario < 1000000), 0)) neta
      from public.log_inv_detalles where inventario_id in ('INV-2026-LG-006', 'INV-2026-CD-MP-020')
      group by inventario_id) x
where c.id = x.inventario_id and c.ajuste_monto_clp is not null;

-- Historial del documento y auditoría
update public.log_inv_cabeceras set historial_estados = coalesce(historial_estados, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
  'estado', estado, 'tipo', 'CORRECCION_DATOS',
  'motivo', case id when 'INV-2026-LG-006'
    then 'Se recuperan 12 líneas que el botón "Guardar reconteos" dejó sin cantidad final (cantidad digitada).'
    else 'Se recupera 1 línea que el botón "Guardar reconteos" dejó sin cantidad final (reconteo de Cristian Diaz: 2).' end,
  'usuario', 'Juan Pablo Reyes (aprobó la corrección)',
  'fecha', to_char(now() at time zone 'America/Santiago', 'YYYY-MM-DD'),
  'hora', to_char(now() at time zone 'America/Santiago', 'HH24:MI'),
  'timestamp', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
where id in ('INV-2026-LG-006', 'INV-2026-CD-MP-020');

insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre, detalle, antes, despues, origen)
values
  ('USR-005', 'Juan Pablo Reyes', 'corregir', 'log_inv_detalles', 'INV-2026-LG-006', null,
   jsonb_build_object('lineas', 12, 'causa', 'reconteo guardado vacío (botón Guardar reconteos)'),
   jsonb_build_object('stock_fisico', null), jsonb_build_object('stock_fisico', 'contador1_cantidad'), 'sql:2026-12-18'),
  ('USR-005', 'Juan Pablo Reyes', 'corregir', 'log_inv_detalles', 'INV-2026-CD-MP-020', null,
   jsonb_build_object('lineas', 1, 'causa', 'reconteo guardado vacío (botón Guardar reconteos)'),
   jsonb_build_object('stock_fisico', null), jsonb_build_object('stock_fisico', 'reconteo_cantidad'), 'sql:2026-12-18');

-- Control: líneas que quedaban sin cantidad final en estos documentos (debe dar 0 y 0)
select inventario_id, count(*) filter (where stock_fisico is null) sin_final
from public.log_inv_detalles where inventario_id in ('INV-2026-LG-006', 'INV-2026-CD-MP-020') group by 1;

commit;
