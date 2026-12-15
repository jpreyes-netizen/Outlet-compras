// ═════════════════════════════════════════════════════════════════════
// invPlanillaPdf.js — Planilla de conteo impresa, por categoría
// Outlet de Puertas · Módulo Logística
//
// Requerimiento R3 de Christian Reyes (14-12-2026): a cada pareja se le
// entrega una categoría. Por eso:
//   · se imprime el inventario completo o solo las categorías elegidas;
//   · cada categoría empieza en hoja nueva y una hoja nunca mezcla dos;
//   · cada hoja dice documento, bodega, fecha, categoría y "hoja 3 de 15 de
//     la categoría", con espacio para quién contó, firma y hora de término;
//   · el orden y el número de línea son los mismos de la pantalla de
//     digitación (los entrega ordenarPlanillas);
//   · al final de cada categoría hay líneas en blanco para los productos
//     encontrados que no están en la planilla;
//   · la planilla es ciega: no muestra el stock del sistema.
// La hoja de reconteo usa el mismo formato, solo con las líneas a recontar.
// Recibe jsPDF y autoTable ya cargados: se puede generar fuera del navegador.
// ═════════════════════════════════════════════════════════════════════

export const LINEAS_EN_BLANCO = 5

const NEGRO = [20, 20, 20], GRIS = [110, 110, 110], BORDE = [90, 90, 90], SUAVE = [244, 244, 244]

/**
 * @param lib       {jsPDF, autoTable}
 * @param inv       cabecera del inventario
 * @param planillas [{cat, lineas:[{n, producto, sku, cat_abcd}]}] ya ordenadas y numeradas
 * @param opts      {sucNombre, modo:'conteo'|'reconteo', logo, ahora:Date}
 * @returns {doc, hojas:[{cat, hoja, deCat}]} — el que llama guarda el PDF
 */
export function armarPlanillaPdf(lib, inv, planillas = [], opts = {}) {
  const { jsPDF, autoTable } = lib
  const { sucNombre = inv?.sucursal_codigo || '', modo = 'conteo', logo = null, ahora = new Date(), fechaInventario = null } = opts
  const reconteo = modo === 'reconteo'
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight()
  const mx = 12, top = 47
  const fecha = ahora.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' })
  const hora = ahora.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })
  // En la hoja va la fecha planificada del inventario; la de impresión queda en el pie
  const fechaInv = /^\d{4}-\d{2}-\d{2}/.test(String(fechaInventario || '')) ? String(fechaInventario).slice(0, 10).split('-').reverse().join('-') : fecha
  const hojas = []          // una entrada por página: a qué categoría pertenece
  const conLineas = planillas.filter(p => p?.lineas?.length)

  conLineas.forEach((p, i) => {
    if (i > 0) doc.addPage()                       // cada categoría empieza en hoja nueva
    const desde = doc.internal.getNumberOfPages()
    const cuerpo = p.lineas.map(d => [String(d.n), d.producto || d.sku || '—', d.sku || '', '', ''])
    if (!reconteo) for (let k = 0; k < LINEAS_EN_BLANCO; k++) cuerpo.push(['+', '', '', '', ''])
    autoTable(doc, {
      startY: top,
      margin: { left: mx, right: mx, top, bottom: 14 },
      head: [['N°', 'PRODUCTO', 'SKU', reconteo ? 'RECONTEO' : 'CONTEO', 'OBSERVACIÓN']],
      body: cuerpo,
      rowPageBreak: 'avoid',
      styles: { font: 'helvetica', fontSize: 8.5, textColor: NEGRO, lineColor: BORDE, lineWidth: 0.2,
        cellPadding: { top: 1.6, bottom: 1.6, left: 2, right: 2 }, minCellHeight: 8.6, valign: 'middle', overflow: 'linebreak' },
      headStyles: { fillColor: NEGRO, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7.5, halign: 'center', minCellHeight: 6 },
      alternateRowStyles: { fillColor: SUAVE },
      columnStyles: {
        0: { cellWidth: 11, halign: 'center', fontStyle: 'bold' },
        1: { cellWidth: 96 },
        2: { cellWidth: 27, fontSize: 6.5, textColor: GRIS },
        3: { cellWidth: 26, halign: 'center', fillColor: [255, 255, 255], lineWidth: 0.5, lineColor: NEGRO },
        4: { cellWidth: 'auto', fillColor: [255, 255, 255] },
      },
      didParseCell: c => {
        if (c.section === 'body' && c.row.raw?.[0] === '+') {
          c.cell.styles.fillColor = [255, 255, 255]
          if (c.column.index === 0) { c.cell.styles.textColor = GRIS; c.cell.styles.fontStyle = 'normal' }
        }
      },
    })
    const hasta = doc.internal.getNumberOfPages()
    for (let pg = desde; pg <= hasta; pg++) hojas[pg - 1] = { cat: p.cat, hoja: pg - desde + 1, deCat: hasta - desde + 1, lineas: p.lineas.length }
  })

  if (!conLineas.length) {
    doc.setFontSize(12); doc.setTextColor(...NEGRO)
    doc.text(reconteo ? 'No hay líneas para recontar.' : 'No hay líneas para imprimir.', mx, 30)
    hojas[0] = { cat: '', hoja: 1, deCat: 1, lineas: 0 }
  }

  // Encabezado y pie de cada hoja (al final, cuando ya se sabe cuántas hojas tiene cada categoría)
  const total = doc.internal.getNumberOfPages()
  for (let pg = 1; pg <= total; pg++) {
    const h = hojas[pg - 1] || { cat: '', hoja: 1, deCat: 1 }
    doc.setPage(pg)
    doc.setFillColor(...NEGRO); doc.rect(0, 0, W, 13, 'F')
    if (logo) { try { doc.addImage(logo, 'PNG', mx, 2.5, 16, 8) } catch { /* sin logo */ } }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(255, 255, 255)
    doc.text(reconteo ? 'HOJA DE RECONTEO' : 'PLANILLA DE CONTEO', logo ? mx + 20 : mx, 8.5)
    doc.setFontSize(9)
    doc.text(`${inv?.id || ''}${inv?.es_prueba ? ' · PRUEBA' : ''}`, W - mx, 8.5, { align: 'right' })

    doc.setTextColor(...NEGRO); doc.setFontSize(15)
    doc.text(doc.splitTextToSize(h.cat || '—', W - mx * 2 - 52)[0], mx, 21.5)
    doc.setFontSize(9)
    doc.text(`Hoja ${h.hoja} de ${h.deCat} de la categoría`, W - mx, 20, { align: 'right' })
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...GRIS)
    doc.text(`${h.lineas || 0} línea(s) · ${sucNombre} · inventario del ${fechaInv}${reconteo ? '' : ' · conteo ciego'}`, W - mx, 24.5, { align: 'right' })

    // Quién contó, firma y hora de término
    doc.setDrawColor(...BORDE); doc.setLineWidth(0.3)
    doc.roundedRect(mx, 27, W - mx * 2, 16.5, 1.2, 1.2, 'D')
    doc.setTextColor(...NEGRO); doc.setFontSize(8); doc.setFont('helvetica', 'bold')
    const caja = (x, y, etiqueta) => { doc.rect(x, y - 3, 3.4, 3.4, 'D'); doc.text(etiqueta, x + 4.8, y) }
    if (reconteo) {
      doc.text('Recontó (otra pareja o jefe de bodega):', mx + 3, 33)
      doc.line(mx + 62, 33.4, W - mx - 3, 33.4)
    } else {
      doc.text('Planilla:', mx + 3, 33)
      caja(mx + 17, 33, 'A'); caja(mx + 28, 33, 'B'); caja(mx + 39, 33, 'Final (pareja)')
      doc.text('Contó:', mx + 68, 33)
      doc.line(mx + 79, 33.4, W - mx - 3, 33.4)
    }
    doc.text('Firma:', mx + 3, 40)
    doc.line(mx + 14, 40.4, mx + 82, 40.4)
    doc.text('Hora de término:', mx + 88, 40)
    doc.line(mx + 113, 40.4, mx + 138, 40.4)
    doc.setFont('helvetica', 'normal')

    doc.setDrawColor(...BORDE); doc.setLineWidth(0.2); doc.line(mx, H - 10, W - mx, H - 10)
    doc.setFontSize(6.8); doc.setTextColor(...GRIS)
    doc.text(`${inv?.id || ''} · ${h.cat} · impreso ${fecha} ${hora}${reconteo ? '' : ' · "+" = producto encontrado que no está en la planilla'}`, mx, H - 6)
    doc.text(`Página ${pg} de ${total}`, W - mx, H - 6, { align: 'right' })
  }
  return { doc, hojas }
}

/** Nombre del archivo: Planilla_INV-2026-CD-MP-013_completo.pdf / _PISOS.pdf / _3-categorias.pdf */
export function nombrePlanillaPdf(inv, planillas = [], { modo = 'conteo', completo = false } = {}) {
  const limpio = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const alcance = completo ? 'completo' : planillas.length === 1 ? limpio(planillas[0].cat) : `${planillas.length}-categorias`
  return `${modo === 'reconteo' ? 'Reconteo' : 'Planilla'}_${inv?.id || 'inventario'}_${alcance}.pdf`
}
