-- ═══════════════════════════════════════════════════════════════════
-- 2026-12-18 · Logística · Cierre documental de inventarios
-- Instrucción del Director de Operaciones (Christian Reyes, 17-12-2026):
-- cada inventario cerrado debe quedar con sus respaldos y el informe de
-- cierre en "Documentos del inventario". Para medirlo:
--   · tipo admite qué respalda el archivo (hojas de conteo, hojas de
--     reconteo, Excel Reposición de stock, checklist, informe de cierre,
--     comprobante BSALE); los tipos anteriores siguen valiendo
--   · contenido (text[]) guarda lo demás que trae un mismo archivo
--     (por ejemplo, un PDF con las hojas y el checklist)
-- Reglas del indicador: src/logistica/invCierre.js
-- Rollback: volver a crear el CHECK con los 5 tipos anteriores (después de
--           pasar a 'otro' los documentos con tipos nuevos) y borrar contenido.
-- ═══════════════════════════════════════════════════════════════════

alter table public.log_inv_documentos drop constraint if exists log_inv_documentos_tipo_check;
alter table public.log_inv_documentos add constraint log_inv_documentos_tipo_check check (tipo = any (array[
  'planilla', 'excel_importado', 'foto', 'acta', 'otro',
  'hojas_conteo', 'hojas_reconteo', 'reporte_stock', 'checklist', 'informe_cierre', 'comprobante_bsale']));

alter table public.log_inv_documentos add column if not exists contenido text[] not null default '{}';

comment on column public.log_inv_documentos.contenido is
  'Respaldos que trae el archivo además de su tipo (claves de invCierre.js). Cierre documental, 18-12-2026.';
