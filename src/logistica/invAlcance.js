// ═══════════════════════════════════════════════════════════════════
// invAlcance.js — Qué cuenta un cíclico: categoría completa o parcial (F6 y F11)
// Outlet de Puertas · Módulo Logística
//
// Parcial: por modelo, por medida, productos elegidos o una muestra al azar que
// sortea el ERP al crear el documento. El parcial se identifica como tal, su ERI
// se informa aparte y no marca la categoría como contada.
// Funciones puras (pruebas/invAlcance.test.js).
// ═══════════════════════════════════════════════════════════════════
import { leerToma } from './invPlanillas.js'

const sinTildes = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim()
const num = v => Number(v) || 0

export const alcanceDe = inv => leerToma(inv?.toma).alcance || inv?.alcance || null
export const esParcial = inv => alcanceDe(inv)?.tipo === 'PARCIAL'
export const TIPO_INV = { GENERAL: 'General', COMPLETO: 'Cíclico completo', PARCIAL: 'Cíclico parcial' }
/** GENERAL | COMPLETO | PARCIAL: así se separan los indicadores (F13). */
export const tipoConteo = inv => (inv?.tipo_inventario === 'GENERAL' ? 'GENERAL' : esParcial(inv) ? 'PARCIAL' : 'COMPLETO')

export const MODOS = [
  { k: 'MODELO', l: 'Por modelo', d: 'Todas las medidas de los modelos que elijas.' },
  { k: 'MEDIDA', l: 'Por medida', d: 'Todos los modelos de las medidas que elijas.' },
  { k: 'PRODUCTOS', l: 'Productos elegidos', d: 'Uno por uno, con buscador.' },
  { k: 'AZAR', l: 'Muestra al azar', d: 'El ERP sortea los productos al crear el documento.' },
]

const RE_MEDIDA = /(\d+(?:[.,]\d+)?)\s*(?:mm|cm|mts?|m)?\s*[x×*]\s*(\d+(?:[.,]\d+)?)(?:\s*(?:mm|cm|mts?|m)?\s*[x×*]\s*(\d+(?:[.,]\d+)?))?(?:\s*(?:mm|cm|mts?|m)\b)?/i
/** "PUERTA PINO 70 X 200" → "70x200". Sin medida en el nombre: ''. */
export function medidaDe(nombre) {
  const m = String(nombre || '').match(RE_MEDIDA)
  return m ? m.slice(1).filter(Boolean).map(x => x.replace(',', '.')).join('x') : ''
}
/** Nombre sin medidas ni espesor: lo que comparten las variantes de un mismo modelo. */
export function modeloDe(nombre) {
  return sinTildes(String(nombre || '').replace(new RegExp(RE_MEDIDA, 'gi'), ' '))
    .replace(/\b(?:MM\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*(?:MM|CM|MTS?|M2|M))\b/g, ' ')
    .replace(/[^A-Z0-9ÑÁÉÍÓÚ/ .-]/g, ' ').replace(/\s*\/\s*/g, ' / ').replace(/\s+/g, ' ').replace(/^[ .\-/]+|[ .\-/]+$/g, '')
}

const orden = new Intl.Collator('es', { numeric: true, sensitivity: 'base' })
/** Grupos de una lista de productos: [{k, l, n, conStock}], en orden natural. Los sin medida quedan al final. */
export function agruparPor(productos = [], modo) {
  const f = modo === 'MEDIDA' ? p => medidaDe(p.producto) : p => modeloDe(p.producto)
  const m = new Map()
  for (const p of productos || []) {
    const k = f(p), x = m.get(k) || { k, l: k || (modo === 'MEDIDA' ? 'Sin medida en el nombre' : 'Sin nombre'), n: 0, conStock: 0 }
    x.n++; if (num(p.stock_actual) !== 0) x.conStock++
    m.set(k, x)
  }
  return [...m.values()].sort((a, b) => (a.k === '') - (b.k === '') || orden.compare(a.l, b.l))
}

/** n productos distintos al azar. */
export function sortear(productos = [], n, azar = Math.random) {
  const a = [...(productos || [])]
  const k = Math.min(Math.max(0, Math.floor(Number(n) || 0)), a.length)
  for (let i = 0; i < k; i++) { const j = i + Math.floor(azar() * (a.length - i)); [a[i], a[j]] = [a[j], a[i]] }
  return a.slice(0, k)
}

/** Productos que entran según el alcance: {modo, elegidos:Set (modelos, medidas o SKU), n, soloConStock}. */
export function productosDelAlcance(productos = [], { modo, elegidos = new Set(), n = 0, soloConStock = true } = {}, azar = Math.random) {
  if (modo === 'MODELO') return productos.filter(p => elegidos.has(modeloDe(p.producto)))
  if (modo === 'MEDIDA') return productos.filter(p => elegidos.has(medidaDe(p.producto)))
  if (modo === 'PRODUCTOS') return productos.filter(p => elegidos.has(p.sku))
  if (modo === 'AZAR') return sortear(soloConStock ? productos.filter(p => num(p.stock_actual) > 0) : productos, n, azar)
  return productos
}

/** "Parcial por medida: 70x200, 80x200" */
export function textoAlcance(inv) {
  const a = alcanceDe(inv)
  if (a?.tipo !== 'PARCIAL') return ''
  if (a.modo === 'AUDITORIA') return `Auditoría${leerToma(inv?.toma).origen?.inventario ? ` de ${leerToma(inv.toma).origen.inventario}` : ''}`
  const que = { MODELO: 'por modelo', MEDIDA: 'por medida', PRODUCTOS: 'de productos elegidos', AZAR: 'con muestra al azar' }[a.modo] || ''
  const det = (a.detalle || []).filter(Boolean)
  return `Parcial ${que}${det.length ? `: ${det.slice(0, 4).join(', ')}${det.length > 4 ? ` y ${det.length - 4} más` : ''}` : a.productos ? `: ${a.productos} productos` : ''}`.replace(/\s+/g, ' ').trim()
}

// ── Categorías ─────────────────────────────────────────────────────────
/** ¿Es mercadería de segunda selección? Mira la categoría y, si no lo dice, el nombre. */
export const esSegunda = x => /SEGUNDA SELECCION|\b2DA\b|\b2° ?SELECCION/.test(sinTildes(typeof x === 'string' ? x : `${x?.tipo_producto || ''} ${x?.producto || ''}`))
/**
 * Categorías que en BSALE están escritas de dos maneras. Mientras no se unifiquen
 * allá, el ERP avisa para contarlas juntas.
 */
const REPETIDAS = [['PUERTA INTERIOR 2DA', 'PUERTA INTERIOR SEGUNDA SELECCION'], ['MARCO DE PUERTA', 'MARCOS DE PUERTAS']]
export function hermanaDe(cat, categorias = []) {
  const c = sinTildes(cat), par = REPETIDAS.find(p => p.includes(c))
  return par ? categorias.find(x => sinTildes(x) !== c && par.includes(sinTildes(x))) || null : null
}
/** Resumen por categoría: [{cat, n, conStock, unidades, segunda, hermana}]. Las sin stock no se eliminan: se marcan. */
export function resumenCategoriasBodega(productos = []) {
  const m = new Map()
  for (const p of productos || []) {
    const c = String(p.tipo_producto || '').trim(); if (!c) continue
    const x = m.get(c) || { cat: c, n: 0, conStock: 0, unidades: 0 }
    x.n++; if (num(p.stock_actual) > 0) { x.conStock++; x.unidades += num(p.stock_actual) }
    m.set(c, x)
  }
  const cats = [...m.keys()]
  return [...m.values()].map(x => ({ ...x, segunda: esSegunda(x.cat), hermana: hermanaDe(x.cat, cats) })).sort((a, b) => orden.compare(a.cat, b.cat))
}
