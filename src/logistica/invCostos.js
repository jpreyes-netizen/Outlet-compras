// ═══════════════════════════════════════════════════════════════════
// invCostos.js — Costo de los productos encontrados (B4)
// Outlet de Puertas · Módulo Logística
//
// Un producto que estaba en 0 en la foto y aparece en el conteo no trae costo
// en el reporte de BSALE. Orden pedido por la Dirección de Operaciones (22-12-2026):
// promedio de BSALE en la empresa, última compra y, si no hay, a mano con
// motivo. Antes de pedirlo a mano se ofrece el último costo del ERP.
// El promedio de la empresa es productos.costo_unitario: valor ÷ stock de todas
// las bodegas en el último reporte cargado en Compras.
// Funciones puras (pruebas/invCostos.test.js).
// ═══════════════════════════════════════════════════════════════════
import { costoDe, leerToma } from './invPlanillas.js'
import { fechaCL } from './invFecha.js'

const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
const conFecha = f => (f ? ` (${fechaCL(String(f).slice(0, 10))})` : '')

/** Primera fuente con costo, en el orden pedido. null si ninguna tiene. */
export function elegirCosto({ promedio = null, compra = null, ultimo = null } = {}) {
  if (Number(promedio?.valor) > 0) return { valor: Number(promedio.valor), origen: `Promedio de BSALE en la empresa${conFecha(promedio.fecha)}`, fuente: 'promedio' }
  if (Number(compra?.valor) > 0) return { valor: Number(compra.valor), origen: `Última compra${compra.origen ? ' ' + compra.origen : ''}${conFecha(compra.fecha)}`, fuente: 'compra' }
  if (Number(ultimo?.valor) > 0) return { valor: Number(ultimo.valor), origen: `Último costo en el ERP${ultimo.origen ? ', ' + ultimo.origen : ''}${conFecha(ultimo.fecha)}`, fuente: 'erp' }
  return null
}

/** Stock que decía la foto, aunque después la línea se haya comparado con el stock nuevo por un movimiento. */
export const fotoOriginal = (d, toma) => num(leerToma(toma).movimientos?.[d?.id]?.foto) ?? num(d?.stock_sistema) ?? 0

/** Líneas contadas cuyo costo no salió del reporte: estaban en 0 en la foto, o no tienen costo. */
export function lineasPorCostear(lineas = [], toma = null) {
  const t = leerToma(toma)
  return (lineas || []).filter(d => d && num(d.stock_fisico) > 0 && !t.excepciones[d.id] && (fotoOriginal(d, t) === 0 || !(costoDe(d) > 0)))
}
/** De ellas, las que todavía no tienen un costo tomado con el orden de arriba ni puesto a mano. */
export const lineasSinRevisarCosto = (lineas = [], toma = null) => lineasPorCostear(lineas, toma).filter(d => !leerToma(toma).costosLinea?.[d.id] || !(costoDe(d) > 0))
/** Líneas que irían al ajuste valorizadas en $0: no se cierra con ellas. */
export const lineasSinCosto = (lineas = []) => (lineas || []).filter(d => d && num(d.stock_fisico) > 0 && num(d.stock_fisico) !== (num(d.stock_sistema) ?? 0) && !(costoDe(d) > 0))
