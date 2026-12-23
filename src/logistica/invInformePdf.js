// ═══════════════════════════════════════════════════════════════════
// invInformePdf.js — Informe del inventario en PDF (D3)
// Outlet de Puertas · Módulo Logística
// Recibe los datos de invInforme.js y jsPDF ya cargado: se puede generar y
// revisar fuera del navegador. No incluye indicadores reservados de Dirección.
// ═══════════════════════════════════════════════════════════════════
import { fechaCL, fechaHoraCL } from './invFecha.js'

const NAVY = [22, 33, 62], TINTA = [28, 28, 30], GRIS = [110, 110, 115], LINEA = [218, 218, 223], SUAVE = [244, 245, 247]
const VERDE = [30, 122, 68], ROJO = [180, 35, 24], AMBAR = [178, 94, 9]
const fN = n => new Intl.NumberFormat('es-CL').format(Math.round((Number(n) || 0) * 100) / 100)
const fP = n => (n < 0 ? '-$' : '$') + new Intl.NumberFormat('es-CL').format(Math.abs(Math.round(Number(n) || 0)))
const sg = n => (n > 0 ? '+' : '') + fN(n)
const sgP = n => (n > 0 ? '+' : '') + fP(n)
const pct = v => (v === null || v === undefined ? '—' : new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 }).format(v) + ' %')
// Helvetica de jsPDF no trae estos signos
const limpio = s => String(s ?? '').replace(/[−–—]/g, '-').replace(/≤/g, 'hasta').replace(/≥/g, 'desde').replace(/[“”]/g, '"').replace(/…/g, '...').replace(/×/g, 'x')
const DECISION = { CONFORME: 'Conforme', PEDIR_RESPALDO: 'Pide respaldo', RESPUESTA: 'Respuesta', AUDITORIA: 'Pide auditoría' }
const ESTADO = { PRE_INVENTARIO: 'Preparación', EN_CONTEO: 'Inicio del conteo', CONCILIACION: 'Conciliación', EN_AUDITORIA: 'Auditoría', CERRADO: 'Cierre', ANULADO: 'Anulado', REVISION: 'Revisión', FOTO_RETOMADA: 'Foto retomada', CAMBIO_FECHA: 'Fecha corregida', RESTAURACION: 'Restaurado', ANULACION: 'Anulado', REAPERTURA: 'Reabierto', CANTIDAD: 'Cantidad final corregida' }
export const nombreHistorial = h => (h.que === 'REVISION' ? `Revisión: ${(DECISION[h.h?.decision] || '').toLowerCase()}` : ESTADO[h.que] || h.que)

export function armarInformePdf({ jsPDF, autoTable }, D, { logo = null, ahora = new Date(), max = 10 } = {}) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), mx = 14
  doc.setFillColor(...NAVY); doc.rect(0, 0, W, 26, 'F')
  if (logo) { try { doc.addImage(logo, 'PNG', W - mx - 24, 5, 24, 16) } catch { /* sin logo */ } }
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text('Informe del inventario', mx, 12)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.text(limpio(`${D.id} · ${D.bodega}${D.esPrueba ? ' · PRUEBA' : ''}`), mx, 19)
  let y = 34
  const base = { margin: { left: mx, right: mx, bottom: 16 }, theme: 'plain', styles: { font: 'helvetica', fontSize: 9, textColor: TINTA, cellPadding: { top: 1.7, bottom: 1.7, left: 2, right: 2 }, lineColor: LINEA, lineWidth: { bottom: 0.15 }, overflow: 'linebreak' },
    headStyles: { fontStyle: 'bold', fontSize: 8.5, textColor: GRIS, fillColor: SUAVE } }
  const titulo = t => { if (y > H - 34) { doc.addPage(); y = 18 } doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.setTextColor(...NAVY); doc.text(limpio(t), mx, y); y += 2.5 }
  const tabla = (head, body, extra = {}) => { autoTable(doc, { ...base, startY: y, head: head ? [head.map((h, i) => ({ content: limpio(h), styles: { halign: extra.columnStyles?.[i]?.halign || 'left' } }))] : undefined, body: body.map(f => f.map(c => (typeof c === 'object' && c !== null ? { ...c, content: limpio(c.content) } : limpio(c)))), ...extra }); y = doc.lastAutoTable.finalY + 7 }
  const der = (...cols) => Object.fromEntries(cols.map(c => [c, { halign: 'right' }]))

  titulo('Identificación')
  tabla(null, D.identificacion.map(([a, b]) => [{ content: a, styles: { textColor: GRIS } }, b]), { columnStyles: { 0: { cellWidth: 46 } } })
  titulo('Resultado')
  tabla(['', 'Productos', 'Unidades', 'Monto a costo'], D.resultados.map(([l, n, u, m], i) => [{ content: l, styles: { fontStyle: 'bold' } }, fN(n), i >= 2 ? sg(u) : fN(u), i >= 2 && l !== 'Sin contar o por excepción' ? sgP(m) : fP(m)]), { columnStyles: der(1, 2, 3) })
  const notas = [`Exactitud (ERI): ${pct(D.eri.oficial)} de los productos cuadran.${D.eri.ambas && D.eri.cero ? ` Sin ${D.eri.cero === 1 ? 'el que estaba en 0 y se contó' : `los ${D.eri.cero} que estaban en 0 y se contaron`} en 0: ${pct(D.eri.limpio)}.` : ''}`,
    D.metricas.enCruce ? `De los faltantes, ${fP(D.metricas.enCruce)} son cruces de código confirmados.` : ''].filter(Boolean)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...GRIS); notas.forEach(n => { const l = doc.splitTextToSize(limpio(n), W - mx * 2); doc.text(l, mx, y - 2.5); y += l.length * 4 }); y += 3

  if (D.diferencias.length) {
    titulo(D.diferencias.length > max ? `Las ${max} diferencias más grandes, de ${D.diferencias.length}` : 'Diferencias')
    tabla(['Producto', 'Foto', 'Final', 'Dif.', 'Monto', 'Causa'], D.diferencias.slice(0, max).map(d => [`${d.producto}\n${d.sku}`, fN(d.foto), fN(d.final), { content: sg(d.dif), styles: { textColor: d.dif < 0 ? ROJO : NAVY, fontStyle: 'bold' } }, sgP(d.monto), d.causa || 'Sin informar']),
      { columnStyles: { 0: { cellWidth: 66 }, ...der(1, 2, 3, 4), 5: { cellWidth: 46 } } })
  }
  if (D.reconteos.length) {
    titulo(`Reconteos (${D.reconteos.length})`)
    tabla(['Producto', 'Motivo', 'Conteo', 'Reconteo', 'Resultado', 'Recontó'], D.reconteos.slice(0, 40).map(r => [`${r.producto}\n${r.sku}`, r.tipo, String(r.antes ?? '-'), fN(r.reconteo), r.resultado, r.por]), { columnStyles: { 0: { cellWidth: 58 }, ...der(2, 3) } })
  }
  titulo('Cuadre del ajuste: conteo, ERP y BSALE')
  tabla(['Documento', 'Hoja de ajuste y ERP', 'BSALE', 'Diferencia', 'Estado'], D.cuadre.map(c => [c.nombre, c.aplica ? `${fN(c.uds)} u · ${fP(c.monto)}` : '-',
    !c.aplica ? '-' : !c.hay ? 'Falta registrar' : `N° ${c.folio || 'sin número'} · ${fechaCL(c.fecha)}\n${c.udsBsale !== null ? fN(c.udsBsale) + ' u · ' : ''}${c.montoBsale === null ? 'sin monto' : fP(c.montoBsale)}`, c.dif === null ? '-' : sgP(c.dif),
    { content: c.estado, styles: { fontStyle: 'bold', textColor: c.estado === 'Cuadra' || c.estado === 'No aplica' ? VERDE : c.estado === 'Falta registrar' ? ROJO : AMBAR } }]), { columnStyles: der(3) })
  if (D.respaldos.length) { titulo('Respaldos'); tabla(null, D.respaldos.map(r => [r.l, { content: r.d, styles: { textColor: !r.aplica ? GRIS : r.ok ? VERDE : ROJO } }]), { columnStyles: { 0: { cellWidth: 100 } } }) }
  if (D.informe) {
    titulo(`Informe del jefe de bodega${D.informe.enviado ? ` · ${D.informe.por} · ${fechaHoraCL(D.informe.enviado)}` : ' · borrador'}`)
    if (D.informe.acciones.length) tabla(['Acción correctiva', 'Responsable', 'Plazo'], D.informe.acciones.map(a => [a.accion, a.responsable || '', fechaCL(a.plazo)]), { columnStyles: { 1: { cellWidth: 45 }, 2: { cellWidth: 26 } } })
    const txt = [D.informe.observaciones && ['Observaciones', D.informe.observaciones], D.informe.retro && ['Propuesta de mejora', D.informe.retro]].filter(Boolean)
    if (txt.length) tabla(null, txt.map(([a, b]) => [{ content: a, styles: { textColor: GRIS } }, b]), { columnStyles: { 0: { cellWidth: 38 } } })
    if (!D.informe.acciones.length && !txt.length) y += 2
  }
  if (D.revision) { titulo(`Revisión del Director: ${D.revision.estado.toLowerCase()}`)
    tabla(null, [[{ content: 'Motivo', styles: { textColor: GRIS } }, D.revision.razones.join(' · ')], ...D.revision.eventos.map(e => [{ content: `${DECISION[e.tipo]}\n${e.por}\n${fechaHoraCL(e.at)}`, styles: { textColor: GRIS } }, [e.texto, e.inventario ? `${e.inventario}: ${(e.skus || []).join(', ')}` : ''].filter(Boolean).join('\n') || '-'])], { columnStyles: { 0: { cellWidth: 46 } } }) }
  if (D.historial.length) { titulo('Historial'); tabla(['Fecha y hora', 'Etapa', 'Quién', 'Detalle'], D.historial.map(h => [h.cuando, nombreHistorial(h), h.quien, h.motivo]), { columnStyles: { 0: { cellWidth: 32 }, 1: { cellWidth: 40 }, 2: { cellWidth: 36 } } }) }

  const n = doc.internal.getNumberOfPages()
  for (let p = 1; p <= n; p++) { doc.setPage(p); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...GRIS); doc.text(limpio(`${D.id} · Generado el ${fechaHoraCL(ahora)}`), mx, H - 8); doc.text(`Página ${p} de ${n}`, W - mx, H - 8, { align: 'right' }) }
  return doc
}
