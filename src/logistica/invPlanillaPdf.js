// ═════════════════════════════════════════════════════════════════════
// invPlanillaPdf.js — Planilla de conteo y checklist impresos
// Outlet de Puertas · Módulo Logística
//
// Planilla por categoría (R3, 14-12-2026, y D6, 22-12-2026): a cada pareja se
// le entrega una categoría. Por eso:
//   · se imprime el inventario completo o solo las categorías elegidas;
//   · cada categoría empieza en hoja nueva y una hoja nunca mezcla dos;
//   · cada hoja dice documento, bodega, fecha, categoría y "hoja 3 de 15 de
//     la categoría", con espacio para quién contó, firma y hora de término;
//   · el SKU va antes del nombre; hay cuatro casillas para anotar cada pallet o
//     caja, una para el total y otra para el reconteo;
//   · el orden y el número de línea son los mismos de la pantalla de
//     digitación (los entrega ordenarPlanillas);
//   · al final de cada categoría hay líneas en blanco para los productos
//     encontrados y un espacio de observaciones;
//   · la planilla es ciega: no muestra el stock del sistema.
// La hoja de reconteo usa el mismo formato, solo con las líneas a recontar.
// El checklist de pre-inventario sale con el mismo encabezado, separado en la
// parte del sistema y la parte física de la bodega.
// Recibe jsPDF y autoTable ya cargados: se puede generar fuera del navegador.
// ═════════════════════════════════════════════════════════════════════

export const LINEAS_EN_BLANCO = 5
const CASILLAS = 4                      // pallets o cajas que se anotan por separado

const NEGRO = [20, 20, 20], GRIS = [110, 110, 110], BORDE = [90, 90, 90], SUAVE = [244, 244, 244], TENUE = [175, 175, 175], BLANCO = [255, 255, 255]
const MX = 12, TOP = 47

const fechaHora = ahora => ({
  fecha: ahora.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' }),
  hora: ahora.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }),
})
const fechaDoc = (f, siNo) => (/^\d{4}-\d{2}-\d{2}/.test(String(f || '')) ? String(f).slice(0, 10).split('-').reverse().join('-') : siNo)

/** Franja superior, título de la hoja y datos del documento. Común a planilla, reconteo y checklist. */
function encabezado(doc, { inv, logo, tipo, titulo, derecha, detalle }) {
  const W = doc.internal.pageSize.getWidth()
  doc.setFillColor(...NEGRO); doc.rect(0, 0, W, 13, 'F')
  if (logo) { try { doc.addImage(logo, 'PNG', MX, 2.5, 16, 8) } catch { /* sin logo */ } }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(255, 255, 255)
  doc.text(tipo, logo ? MX + 20 : MX, 8.5)
  doc.setFontSize(9)
  doc.text(`${inv?.id || ''}${inv?.es_prueba ? ' · PRUEBA' : ''}`, W - MX, 8.5, { align: 'right' })
  doc.setTextColor(...NEGRO); doc.setFontSize(15)
  doc.text(doc.splitTextToSize(titulo || '—', W - MX * 2 - 52)[0], MX, 21.5)
  doc.setFontSize(9); doc.text(derecha, W - MX, 20, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...GRIS)
  doc.text(detalle, W - MX, 24.5, { align: 'right' })
  doc.setDrawColor(...BORDE); doc.setLineWidth(0.3)
  doc.roundedRect(MX, 27, W - MX * 2, 16.5, 1.2, 1.2, 'D')
  doc.setTextColor(...NEGRO); doc.setFontSize(8); doc.setFont('helvetica', 'bold')
}
function pie(doc, texto, pg, total) {
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight()
  doc.setFont('helvetica', 'normal'); doc.setDrawColor(...BORDE); doc.setLineWidth(0.2); doc.line(MX, H - 10, W - MX, H - 10)
  doc.setFontSize(6.8); doc.setTextColor(...GRIS)
  doc.text(texto, MX, H - 6)
  doc.text(`Página ${pg} de ${total}`, W - MX, H - 6, { align: 'right' })
}
/** Etiqueta con línea para escribir: campo(doc, 'Firma:', x, y, hasta). */
function campo(doc, etiqueta, x, y, hasta) {
  doc.text(etiqueta, x, y)
  doc.line(x + doc.getTextWidth(etiqueta) + 1.5, y + 0.4, hasta, y + 0.4)
}
/** "Caja 10 · Pallet 250", si el maestro de embalaje los tiene. */
export const textoEmbalaje = e => [e?.caja > 0 && `Caja ${e.caja}`, e?.pallet > 0 && `Pallet ${e.pallet}`].filter(Boolean).join(' · ')

/**
 * @param lib       {jsPDF, autoTable}
 * @param inv       cabecera del inventario
 * @param planillas [{cat, lineas:[{n, producto, sku, cat_abcd, embalaje?}]}] ya ordenadas y numeradas
 * @param opts      {sucNombre, modo:'conteo'|'reconteo', logo, ahora:Date}
 * @returns {doc, hojas:[{cat, hoja, deCat}]} — el que llama guarda el PDF
 */
export function armarPlanillaPdf(lib, inv, planillas = [], opts = {}) {
  const { jsPDF, autoTable } = lib
  const { sucNombre = inv?.sucursal_codigo || '', modo = 'conteo', logo = null, ahora = new Date(), fechaInventario = null } = opts
  const reconteo = modo === 'reconteo'
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth()
  const { fecha, hora } = fechaHora(ahora)
  // En la hoja va la fecha planificada del inventario; la de impresión queda en el pie
  const fechaInv = fechaDoc(fechaInventario, fecha)
  const hojas = []          // una entrada por página: a qué categoría pertenece
  const conLineas = planillas.filter(p => p?.lineas?.length)
  const head = reconteo ? ['N°', 'SKU', 'PRODUCTO', 'RECONTEO POR PALLET O CAJA', 'TOTAL', 'OBSERVACIÓN'] : ['N°', 'SKU', 'PRODUCTO', 'CONTEO POR PALLET O CAJA', 'TOTAL', 'RECONTEO']
  const anchos = reconteo ? [9, 29, 55, 48, 19, 26] : [9, 29, 58, 52, 19, 19]

  conLineas.forEach((p, i) => {
    if (i > 0) doc.addPage()                       // cada categoría empieza en hoja nueva
    const desde = doc.internal.getNumberOfPages()
    const cuerpo = p.lineas.map(d => { const e = textoEmbalaje(d.embalaje); return [String(d.n), d.sku || '', (d.producto || d.sku || '—') + (e ? `\n${e}` : ''), '', '', ''] })
    if (!reconteo) for (let k = 0; k < LINEAS_EN_BLANCO; k++) cuerpo.push(['+', '', '', '', '', ''])
    cuerpo.push([{ content: 'Observaciones:', colSpan: 6, styles: { halign: 'left', minCellHeight: 15, valign: 'top', fontStyle: 'bold', fontSize: 8, fillColor: BLANCO } }])
    autoTable(doc, {
      startY: TOP,
      margin: { left: MX, right: MX, top: TOP, bottom: 14 },
      head: [head], body: cuerpo, rowPageBreak: 'avoid',
      styles: { font: 'helvetica', fontSize: 8.5, textColor: NEGRO, lineColor: BORDE, lineWidth: 0.2,
        cellPadding: { top: 1.4, bottom: 1.4, left: 1.8, right: 1.8 }, minCellHeight: 10.6, valign: 'middle', overflow: 'linebreak' },
      headStyles: { fillColor: NEGRO, textColor: BLANCO, fontStyle: 'bold', fontSize: 7.2, halign: 'center', minCellHeight: 6 },
      alternateRowStyles: { fillColor: SUAVE },
      columnStyles: {
        0: { cellWidth: anchos[0], halign: 'center', fontStyle: 'bold' },
        1: { cellWidth: anchos[1], fontSize: 7.6, fontStyle: 'bold' },
        2: { cellWidth: anchos[2] },
        3: { cellWidth: anchos[3], fillColor: BLANCO },
        4: { cellWidth: anchos[4], fillColor: BLANCO, lineWidth: 0.5, lineColor: NEGRO },
        5: { cellWidth: anchos[5], fillColor: BLANCO },
      },
      didParseCell: c => {
        if (c.section === 'body' && c.row.raw?.[0] === '+') {
          c.cell.styles.fillColor = BLANCO
          if (c.column.index === 0) { c.cell.styles.textColor = GRIS; c.cell.styles.fontStyle = 'normal' }
        }
      },
      // Casillas para anotar cada pallet o caja por separado
      didDrawCell: c => {
        if (c.section !== 'body' || c.column.index !== 3 || c.cell.colSpan > 1 || typeof c.row.raw?.[0] !== 'string') return
        doc.setDrawColor(...TENUE); doc.setLineWidth(0.15)
        for (let k = 1; k < CASILLAS; k++) { const x = c.cell.x + c.cell.width / CASILLAS * k; doc.line(x, c.cell.y, x, c.cell.y + c.cell.height) }
      },
    })
    const hasta = doc.internal.getNumberOfPages()
    for (let pg = desde; pg <= hasta; pg++) hojas[pg - 1] = { cat: p.cat, hoja: pg - desde + 1, deCat: hasta - desde + 1, lineas: p.lineas.length }
  })

  if (!conLineas.length) {
    doc.setFontSize(12); doc.setTextColor(...NEGRO)
    doc.text(reconteo ? 'No hay líneas para recontar.' : 'No hay líneas para imprimir.', MX, 55)
    hojas[0] = { cat: '', hoja: 1, deCat: 1, lineas: 0 }
  }

  // Encabezado y pie de cada hoja (al final, cuando ya se sabe cuántas hojas tiene cada categoría)
  const total = doc.internal.getNumberOfPages()
  for (let pg = 1; pg <= total; pg++) {
    const h = hojas[pg - 1] || { cat: '', hoja: 1, deCat: 1 }
    doc.setPage(pg)
    encabezado(doc, { inv, logo, tipo: reconteo ? 'HOJA DE RECONTEO' : 'PLANILLA DE CONTEO', titulo: h.cat, derecha: `Hoja ${h.hoja} de ${h.deCat} de la categoría`,
      detalle: `${h.lineas || 0} ${h.lineas === 1 ? 'línea' : 'líneas'} · ${sucNombre} · inventario del ${fechaInv}${reconteo ? '' : ' · conteo ciego'}` })
    const fin = W - MX - 3
    if (reconteo) {
      campo(doc, 'Recontó (otra pareja o jefe de bodega):', MX + 3, 33, fin)
      campo(doc, 'Firma:', MX + 3, 40, MX + 110); campo(doc, 'Hora de término:', MX + 116, 40, fin)
    } else {
      const caja = (x, etiqueta) => { doc.rect(x, 30, 3.4, 3.4, 'D'); doc.text(etiqueta, x + 4.8, 33) }
      doc.text('Planilla:', MX + 3, 33); caja(MX + 17, 'A'); caja(MX + 28, 'B'); caja(MX + 39, 'Final (pareja)')
      campo(doc, 'Contó:', MX + 68, 33, fin)
      campo(doc, 'Firma:', MX + 3, 40, MX + 64); campo(doc, 'Hora de término:', MX + 68, 40, MX + 112); campo(doc, 'Recontó:', MX + 116, 40, fin)
    }
    pie(doc, `${inv?.id || ''} · ${h.cat} · impreso ${fecha} ${hora}${reconteo ? '' : ' · "+" = producto encontrado que no está en la planilla'}`, pg, total)
  }
  return { doc, hojas }
}

const esDelSistema = g => /sistema|erp|bsale|digital/i.test(String(g || ''))
/** Orden del checklist impreso: primero la parte del sistema y después la bodega, en el orden de cada grupo. */
export function partesChecklist(items = []) {
  const grupos = []
  for (const it of items || []) {
    const g = it.grupo || 'Checklist'
    let x = grupos.find(y => y.grupo === g)
    if (!x) { x = { grupo: g, sistema: esDelSistema(g), items: [] }; grupos.push(x) }
    x.items.push(it)
  }
  return [{ parte: 'En el sistema', grupos: grupos.filter(g => g.sistema) }, { parte: 'En la bodega', grupos: grupos.filter(g => !g.sistema) }].filter(p => p.grupos.length)
}

/** Checklist de pre-inventario. `marcados`: {clave: true}, para imprimirlo ya completado. */
export function armarChecklistPdf(lib, inv, items = [], opts = {}) {
  const { jsPDF, autoTable } = lib
  const { sucNombre = inv?.sucursal_codigo || '', logo = null, ahora = new Date(), fechaInventario = null, marcados = {}, alcance = '' } = opts
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const { fecha, hora } = fechaHora(ahora)
  const cuerpo = []
  let n = 0
  for (const p of partesChecklist(items)) {
    cuerpo.push([{ content: p.parte.toUpperCase(), colSpan: 5, styles: { halign: 'left', fillColor: [70, 70, 70], textColor: BLANCO, fontStyle: 'bold', fontSize: 9, minCellHeight: 7 } }])
    for (const g of p.grupos) {
      cuerpo.push([{ content: g.grupo, colSpan: 5, styles: { halign: 'left', fillColor: [226, 226, 226], fontStyle: 'bold', fontSize: 8, minCellHeight: 6 } }])
      for (const it of g.items) cuerpo.push([String(++n), it.l, marcados?.[it.k] === true ? 'X' : '', '', ''])
    }
  }
  autoTable(doc, {
    startY: TOP, margin: { left: MX, right: MX, top: TOP, bottom: 14 }, rowPageBreak: 'avoid',
    head: [['N°', 'PUNTO', 'SÍ', 'NO', 'OBSERVACIÓN']], body: cuerpo,
    styles: { font: 'helvetica', fontSize: 8.8, textColor: NEGRO, lineColor: BORDE, lineWidth: 0.2, cellPadding: { top: 1.4, bottom: 1.4, left: 2, right: 2 }, minCellHeight: 8.4, valign: 'middle', overflow: 'linebreak' },
    headStyles: { fillColor: NEGRO, textColor: BLANCO, fontStyle: 'bold', fontSize: 7.5, halign: 'center', minCellHeight: 6 },
    columnStyles: { 0: { cellWidth: 10, halign: 'center', fontStyle: 'bold' }, 1: { cellWidth: 98 }, 2: { cellWidth: 12, halign: 'center', fontStyle: 'bold' }, 3: { cellWidth: 12, halign: 'center' }, 4: { cellWidth: 'auto' } },
  })
  const total = doc.internal.getNumberOfPages(), W = doc.internal.pageSize.getWidth()
  for (let pg = 1; pg <= total; pg++) {
    doc.setPage(pg)
    encabezado(doc, { inv, logo, tipo: 'CHECKLIST DE PRE-INVENTARIO', titulo: sucNombre, derecha: `${n} puntos`, detalle: `inventario del ${fechaDoc(fechaInventario, fecha)}${alcance ? ' · ' + alcance : ''}` })
    campo(doc, 'Revisó:', MX + 3, 33, W - MX - 3)
    campo(doc, 'Firma:', MX + 3, 40, MX + 110); campo(doc, 'Hora:', MX + 116, 40, W - MX - 3)
    pie(doc, `${inv?.id || ''} · impreso ${fecha} ${hora} · si se completa en el ERP, no hace falta adjuntar el papel`, pg, total)
  }
  return doc
}

const limpio = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')
/** Nombre del archivo: Planilla_INV-2026-CD-MP-013_completo.pdf / _PISOS.pdf / _3-categorias.pdf */
export function nombrePlanillaPdf(inv, planillas = [], { modo = 'conteo', completo = false } = {}) {
  const alcance = completo ? 'completo' : planillas.length === 1 ? limpio(planillas[0].cat) : `${planillas.length}-categorias`
  return `${modo === 'reconteo' ? 'Reconteo' : 'Planilla'}_${inv?.id || 'inventario'}_${alcance}.pdf`
}
