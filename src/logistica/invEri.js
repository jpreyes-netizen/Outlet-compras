// ═══════════════════════════════════════════════════════════════════
// invEri.js — ERI: exactitud del registro de inventario
// Outlet de Puertas · Módulo Logística
//
// ERI = productos que cuadran exacto ÷ productos contados. Una línea 0/0 (0 en
// el sistema y 0 contado) cuadra siempre y sube el indicador sin medir nada.
// Pedido de la Dirección de Operaciones (22-12-2026, F13): desde enero de 2027 no cuenta.
// Lo anterior se sigue informando igual, para no cambiar la historia; en el
// último trimestre de 2026 se muestran las dos cifras. Metas comunicadas a las
// bodegas el 11-12-2026: 90 % por producto y 95 % valorizada.
// Funciones puras (pruebas/invEri.test.js).
// ═══════════════════════════════════════════════════════════════════
export const ERI_SIN_CERO_DESDE = '2027-01-01'
export const ERI_AMBAS_DESDE = '2026-10-01'
export const ERI_META = 90, ERI_MINIMO = 70            // por producto (SKU)
export const ERI_META_VALOR = 95, ERI_MINIMO_VALOR = 85  // valorizada

const n0 = v => Number(v) || 0
const iso = f => String(f || '').slice(0, 10)
export const sinCero = fecha => iso(fecha) >= ERI_SIN_CERO_DESDE
export const muestraAmbas = fecha => iso(fecha) >= ERI_AMBAS_DESDE && !sinCero(fecha)
export const fechaInventario = inv => iso(inv?.fecha_ejecucion_real || inv?.fecha_inicio_conteo || inv?.fecha_planificada)

const contada = d => d && d.stock_fisico !== null && d.stock_fisico !== undefined && d.stock_fisico !== ''
const cuadra = d => Math.round(n0(d.stock_fisico) - n0(d.stock_sistema)) === 0
export const esCero = d => n0(d?.stock_sistema) === 0 && n0(d?.stock_fisico) === 0
const pct = (a, b) => (b > 0 ? a / b * 100 : null)
/** ¿Esta línea contada entra en el ERI de esa fecha? Desde enero de 2027 las 0/0 no entran. */
export const entraEnEri = (d, fecha) => contada(d) && !(sinCero(fecha) && esCero(d))

/** ERI de un conjunto de líneas: con todo (`todo`) y sin las 0/0 (`limpio`). `oficial` es el que rige a esa fecha. */
export function eriLineas(lineas = [], fecha = null) {
  let n = 0, ok = 0, cero = 0
  for (const d of lineas || []) { if (!contada(d)) continue; n++; if (cuadra(d)) ok++; if (esCero(d)) cero++ }
  return armar(n, ok, cero, fecha)
}
/** Lo mismo desde los totales de v_inv_resumen. Sin la columna lineas_cero_cero solo existe la cifra con todo. */
export const eriResumen = (r, fecha = null) =>
  armar(n0(r?.lineas_conciliadas), n0(r?.lineas_cuadran), r?.lineas_cero_cero === undefined || r?.lineas_cero_cero === null ? null : n0(r.lineas_cero_cero), fecha)

function armar(n, ok, cero, fecha) {
  const todo = pct(ok, n), limpio = cero === null ? null : pct(ok - cero, n - cero)
  const usa = sinCero(fecha) && cero !== null
  return { n, ok, cero, todo, limpio, oficial: usa ? limpio : todo, base: usa ? n - cero : n, cuadran: usa ? ok - cero : ok }
}
/**
 * Exactitud valorizada: 100 − diferencias en costo (sin compensar faltantes con
 * sobrantes) ÷ valor del inventario contado. Es la meta de 95 % comunicada a las bodegas.
 */
export function exactitudValor(lineas = [], costoDe = d => d?.costo_unitario) {
  let valor = 0, dif = 0
  for (const d of lineas || []) { if (!contada(d)) continue; const c = n0(costoDe(d)); valor += n0(d.stock_sistema) * c; dif += Math.abs(n0(d.stock_fisico) - n0(d.stock_sistema)) * c }
  return valor > 0 ? Math.max(0, 100 - dif / valor * 100) : null
}
export const colorEri = (v, meta = ERI_META, minimo = ERI_MINIMO) => (v === null || v === undefined ? '#6E6E73' : v >= meta ? '#1E7A44' : v >= minimo ? '#B25E09' : '#B42318')
