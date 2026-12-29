// ═══════════════════════════════════════════════════════════════════
// invCalce.js — ¿Este consumo de BSALE es el del inventario?
// Outlet de Puertas · Módulo Logística
//
// Pedido de la Dirección de Operaciones (22-12-2026, D2). Antes bastaba el total de
// unidades: en Pisos del CD se sugirió otro consumo que coincidía solo en el
// total. Ahora calza si trae los mismos productos y las mismas unidades de
// cada uno, y la fecha es igual o posterior al corte. Funciones puras.
// ═══════════════════════════════════════════════════════════════════
const n0 = v => Number(v) || 0
const k = s => String(s ?? '').trim().toUpperCase()
/** BSALE entrega el detalle de a 50 líneas: uno con 50 justas puede venir cortado. */
const TOPE = 50

/**
 * items: detalle del documento de BSALE [{sku, bsale_variant_id, cantidad}].
 * lineas: [{sku, unidades}] del ajuste. skuDe: Map variante → SKU, porque BSALE
 * a veces entrega el código de barras en vez del SKU.
 */
export function compararDocumento(items = [], lineas = [], skuDe = new Map()) {
  const doc = new Map(), inv = new Map()
  for (const i of items || []) { const s = k(skuDe.get(String(i.bsale_variant_id)) || i.sku); if (s) doc.set(s, (doc.get(s) || 0) + Math.abs(n0(i.cantidad))) }
  for (const l of lineas || []) { const s = k(l.sku); if (s) inv.set(s, (inv.get(s) || 0) + Math.abs(n0(l.unidades))) }
  const iguales = [], distintos = [], sobran = []
  for (const [s, q] of doc) (!inv.has(s) ? sobran : inv.get(s) === q ? iguales : distintos).push(s)
  const faltan = [...inv.keys()].filter(s => !doc.has(s))
  const cortado = (items || []).length === TOPE && inv.size > TOPE
  const calza = doc.size > 0 && !distintos.length && !sobran.length && (cortado ? iguales.length === doc.size : !faltan.length)
  return { calza, cortado, iguales: iguales.length, distintos, sobran, faltan, productos: inv.size, enDocumento: doc.size }
}

/** Documentos que se sugieren: desde la fecha de corte y con algo en común con el conteo; los que calzan primero. */
export function sugerirDocumentos(docs = [], lineas = [], { corte = '', skuDe = new Map(), max = 4 } = {}) {
  return (docs || []).filter(d => String(d.fecha || '').slice(0, 10) >= String(corte).slice(0, 10))
    .map(d => ({ ...d, calce: compararDocumento(d.items, lineas, skuDe) }))
    .filter(d => d.calce.calza || d.calce.iguales > 0)
    .sort((a, b) => (b.calce.calza ? 1 : 0) - (a.calce.calza ? 1 : 0) || b.calce.iguales - a.calce.iguales || String(a.fecha).localeCompare(String(b.fecha)))
    .slice(0, max)
}
