// ═════════════════════════════════════════════════════════════════════
// invTomaNativa.js — Reglas para tomar el inventario directo en el ERP
// Outlet de Puertas · Módulo Logística
//
// Plan de inventarios dic-2026 a mar-2027 de Christian Reyes (Dir. de
// Operaciones), revisado por JP el 10-12-2026. Antes del general del CD del
// 16-12 el módulo tiene que poder crear, contar y cerrar un inventario real:
//   · Folio: el mayor correlativo existente + 1. Antes era la cantidad de
//     documentos + 1, que repite un folio cuando falta un número intermedio
//     (en el CD existían 001–006 y 008–010: calculaba 010, que ya existe).
//   · Clase ABC por valor en la bodega, con la misma regla del análisis de
//     inventario (clasificarABC): se ordena por stock × costo; A hasta el
//     80 % acumulado, B hasta el 95 %, el resto C; sin stock o sin costo, D.
//     Define el doble ciego (A), la verificación del 20 % (B) y el umbral de
//     auditoría. log_productos.clasif_abcd viene vacío desde BSALE.
//   · Checklist de pre-inventario: lo define Operaciones en config_sistema
//     (clave log_inv_checklist_pre, JSON); si no está, se usa el base.
//   · Bloqueo de movimientos: se revisan todos los inventarios en conteo de
//     la bodega, primero el general.
//   · Bloqueo en origen y destino (10-12-2026): un movimiento se frena si
//     la bodega de donde sale o la que recibe tiene un inventario en conteo
//     que lo afecte (general: todo; cíclico: sus categorías). Antes el
//     despacho miraba solo la tienda de destino y la recepción nunca
//     detectaba el cíclico (leía un campo que sus ítems no traen).
// Funciones puras: se prueban sin red ni React.
// ═════════════════════════════════════════════════════════════════════

export const CLAVE_CHECKLIST_PRE = 'log_inv_checklist_pre'
export const CLAVE_DEF_CHECKLIST = '__def'   // definición aplicada, guardada dentro de checklist_items
const COSTO_MAX = 1000000                     // igual que el análisis: costos mayores se tratan como corruptos

const escaparRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Siguiente folio "<prefijo>nnn" según los ids existentes; ignora ids de otro formato. */
export function siguienteFolioInv(ids = [], prefijo = '') {
  const re = new RegExp('^' + escaparRe(prefijo) + '(\\d+)$')
  let max = 0
  for (const id of ids || []) {
    const m = String(id || '').match(re)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return prefijo + String(max + 1).padStart(3, '0')
}

/** Clase ABC (Map sku → 'A'|'B'|'C'|'D') por valor de stock en una bodega. */
export function clasesABCBodega(prods = []) {
  const vals = new Map()
  for (const p of prods || []) {
    const sku = String(p?.sku || '').trim()
    if (!sku) continue
    const st = parseFloat(p.stock_actual) || 0
    const c = parseFloat(p.precio_costo) || 0
    const v = st > 0 && c > 0 && c <= COSTO_MAX ? st * c : 0
    vals.set(sku, (vals.get(sku) || 0) + v)
  }
  const conValor = [...vals].filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const tot = conValor.reduce((s, [, v]) => s + v, 0)
  const out = new Map()
  let acc = 0
  for (const [sku, v] of conValor) {
    const previo = acc / tot
    out.set(sku, previo < 0.80 ? 'A' : previo < 0.95 ? 'B' : 'C')
    acc += v
  }
  for (const sku of vals.keys()) if (!out.has(sku)) out.set(sku, 'D')
  return out
}

/** Campos de la línea que dependen de la clase: A doble ciego, B único con muestra del 20 %, C/D único. */
export function metodoConteo(clase, azar = Math.random) {
  const c = ['A', 'B', 'C', 'D'].includes(clase) ? clase : 'D'
  return {
    cat_abcd:                c,
    metodo_conteo:           c === 'A' ? 'DOBLE_CIEGO' : c === 'B' ? 'UNICO_VERIF' : 'UNICO_SIN_VERIF',
    requiere_verificacion_b: c === 'B' && azar() < 0.20,
  }
}

/** Definición del checklist desde config_sistema (texto JSON o arreglo). null si no es válida. */
export function parseChecklistDef(valor) {
  let arr = valor
  if (typeof valor === 'string') {
    try { arr = JSON.parse(valor) } catch { return null }
  }
  if (!Array.isArray(arr) || arr.length === 0) return null
  const items = arr.map(x => ({
    k:     String(x?.k ?? '').trim(),
    l:     String(x?.l ?? '').trim(),
    grupo: String(x?.grupo ?? '').trim() || null,
    parte: String(x?.parte ?? '').trim() || null,
  }))
  if (items.some(x => !x.k || !x.l || x.k === CLAVE_DEF_CHECKLIST)) return null
  if (new Set(items.map(x => x.k)).size !== items.length) return null
  return items
}

/**
 * Definición que rige un inventario: mientras no parte el conteo, la vigente;
 * desde EN_CONTEO, la que quedó guardada en el documento (si la tiene).
 */
export function checklistDelInventario(estado, checklistItems, defVigente) {
  const guardada = parseChecklistDef(checklistItems?.[CLAVE_DEF_CHECKLIST])
  if (['BORRADOR', 'PRE_INVENTARIO'].includes(estado) || !guardada) return defVigente
  return guardada
}

/** Copia del checklist con la definición aplicada, para guardarla en el documento. */
export const conDefinicion = (checklistItems, def) =>
  ({ ...(checklistItems || {}), [CLAVE_DEF_CHECKLIST]: (def || []).map(({ k, l, grupo, parte }) => ({ k, l, grupo, parte })) })

/** Inventarios en conteo ordenados para revisar bloqueos: primero los generales. */
export const ordenBloqueo = invs =>
  [...(invs || [])].sort((a, b) => (a?.tipo_inventario === 'GENERAL' ? 0 : 1) - (b?.tipo_inventario === 'GENERAL' ? 0 : 1))

// ── Bloqueo de movimientos en origen y destino ────────────────────────

export const CD_CODIGO = 'cd_mp'

/**
 * Bodega de donde sale la mercadería de una solicitud: la de origen si viene;
 * si no, la tienda en el flujo inverso y el CD en el resto.
 */
export const origenSolicitud = (sol, cd = CD_CODIGO) =>
  sol?.sucursal_origen_codigo || (sol?.es_flujo_inverso ? sol?.sucursal_codigo : cd) || null

/** Bodega que recibe la mercadería de una solicitud: el flujo inverso vuelve al CD. */
export const destinoSolicitud = (sol, cd = CD_CODIGO) =>
  (sol?.es_flujo_inverso ? cd : sol?.sucursal_codigo) || null

/** Categorías (tipo de producto) de los ítems que se mueven; ignora los eliminados. */
export const categoriasDeItems = (items = []) =>
  [...new Set((items || []).filter(it => it && !it.eliminado)
    .map(it => String(it.tipo_producto || it._tipo_prod || '').trim()).filter(Boolean))]

const normCat = c => String(c ?? '').trim().toUpperCase()

/**
 * ¿Algún inventario en conteo impide el movimiento?
 * invs: cabeceras EN_CONTEO de las bodegas involucradas. categorias: tipos de
 * producto que se mueven. Un general frena todo; un cíclico, solo sus
 * categorías (sin importar mayúsculas ni espacios). Revisa primero los generales.
 */
export function evaluarBloqueo(invs = [], categorias = []) {
  const moviendo = new Set((categorias || []).map(normCat).filter(Boolean))
  for (const inv of ordenBloqueo(invs)) {
    const donde = inv?.sucursal_nombre || inv?.sucursal_codigo || 'esta bodega'
    const base = { bloqueado: true, invId: inv?.id, sucursal: inv?.sucursal_codigo || null, sucursalNombre: donde }
    if (inv?.tipo_inventario === 'GENERAL') {
      return { ...base, tipo: 'GENERAL',
        motivo: `🔒 Inventario general activo en ${donde} (${inv.id}).

Durante un inventario general NO se pueden generar movimientos de stock.

Coordina con el supervisor del inventario antes de continuar.` }
    }
    if (inv?.tipo_inventario === 'CICLICO') {
      const asignadas = inv.categorias_asignadas?.length ? inv.categorias_asignadas
        : (inv.categoria_asignada ? [inv.categoria_asignada] : [])
      const cat = asignadas.find(a => moviendo.has(normCat(a)))
      if (cat) {
        return { ...base, tipo: 'CICLICO', categoriaAfectada: cat,
          motivo: `🔒 Inventario cíclico activo en ${donde} (${inv.id}) incluye la categoría "${cat}".

No se pueden mover productos de esa categoría mientras se inventarian.

Si el movimiento es urgente, coordina con el supervisor del inventario.` }
      }
    }
  }
  return { bloqueado: false }
}
