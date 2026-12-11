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
  const items = arr.map(x => {
    const it = {
      k:     String(x?.k ?? '').trim(),
      l:     String(x?.l ?? '').trim(),
      grupo: String(x?.grupo ?? '').trim() || null,
      parte: String(x?.parte ?? '').trim() || null,
    }
    // Alcance (opcional): categorías a las que aplica y tipo de bodega
    const cats = Array.isArray(x?.cats) ? x.cats.map(c => String(c ?? '').trim()).filter(Boolean) : []
    if (cats.length) it.cats = cats
    const bod = String(x?.bodega ?? '').trim().toLowerCase()
    if (bod === 'cd' || bod === 'sucursal') it.bodega = bod
    return it
  })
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

// ── Alcance del checklist (propuesta de Christian Reyes, 11-12-2026) ────
// Parte A: todo conteo. Parte B: solo inventario general. Un ítem con `cats`
// es específico: aparece solo si el conteo incluye alguna de esas categorías
// (un general las incluye todas). `bodega`: 'cd' o 'sucursal' lo limita a ese
// tipo de bodega. Sin esos campos, el ítem aplica siempre.

const sinTildes = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase()

/** Ítems de la definición que aplican a un inventario: {tipo, categorias, esCD}. */
export function checklistAplicable(def = [], { tipo, categorias = [], esCD = false } = {}) {
  const general = tipo === 'GENERAL'
  const enConteo = new Set((categorias || []).map(sinTildes).filter(Boolean))
  return (def || []).filter(it => {
    if (!it) return false
    if (sinTildes(it.parte) === 'B' && !general) return false
    if (it.bodega === 'cd' && !esCD) return false
    if (it.bodega === 'sucursal' && esCD) return false
    if (it.cats?.length && !general && !it.cats.some(c => enConteo.has(sinTildes(c)))) return false
    return true
  })
}

// ── Foto de stock en vivo desde BSALE ──────────────────────────────────
// La app Inventario guarda en inv_stock_snap el stock de BSALE por bodega
// (API stocks.json: cron diario de la 01:30 y a pedido en ~1 minuto). El
// 11-12-2026 se validó contra el Excel de BSALE: en las 5 bodegas las
// cantidades calzan en el 100 % de los SKU comunes. Dos diferencias: la API
// entrega el SKU en mayúsculas y no trae las variantes inactivas en BSALE que
// aún tienen stock (CD: 1 SKU; LG: 5; LA: 9). Esas líneas conservan el stock
// que ya tenían.

/**
 * Aplica la foto en vivo (filas {sku, qty}) a las líneas de un inventario.
 * Compara SKU sin mayúsculas ni espacios. Devuelve cuántas tienen dato, qué
 * líneas cambian, las que no tienen registro en BSALE (sinRegistro; si traían
 * stock van también en sinDato y lo conservan) y qué SKU con stock en BSALE no
 * están en el documento. Sin registro en BSALE y sin stock: no hay nada que hacer.
 */
export function aplicarFotoEnVivo(lineas = [], snap = []) {
  const k = s => String(s ?? '').trim().toUpperCase()
  const porSku = new Map()
  for (const r of snap || []) {
    const key = k(r?.sku)
    if (key) porSku.set(key, (porSku.get(key) || 0) + (Number(r.qty) || 0))
  }
  const enDoc = new Set()
  const cambios = [], sinDato = []
  let conDato = 0, sinRegistro = 0
  for (const d of lineas || []) {
    const key = k(d?.sku)
    if (!key) continue
    enDoc.add(key)
    if (!porSku.has(key)) {
      sinRegistro++
      if ((Number(d.stock_sistema) || 0) !== 0) sinDato.push(d)
      continue
    }
    conDato++
    const antes = Number(d.stock_sistema) || 0
    const ahora = porSku.get(key)
    if (antes !== ahora) cambios.push({ id: d.id, sku: d.sku, antes, ahora })
  }
  const fueraDelDoc = [...porSku].filter(([key, q]) => q > 0 && !enDoc.has(key)).map(([sku, qty]) => ({ sku, qty }))
  return { conDato, cambios, sinDato, sinRegistro, fueraDelDoc }
}

// ── Paso de conteo a conciliación ──────────────────────────────────────
// Hasta el 11-12-2026 ningún inventario podía pasar de EN_CONTEO a
// CONCILIACIÓN: el aviso de "SKU sin contar" volvía a abrirse después de
// elegir una opción. Estas reglas se usan en ese paso.

/** Líneas que ningún equipo contó (sin físico, sin conteo A y sin conteo B). */
export const lineasSinContar = (dets = []) =>
  (dets || []).filter(d => d && d.stock_fisico == null && d.contador1_cantidad == null && d.contador2_cantidad == null)

/**
 * Resultado del conteo de una línea al pasar a conciliación (regla vigente):
 * nadie contó → queda como está; solo A o solo B → ese valor; A = B → ese
 * valor, salvo 0 y 0 con stock en sistema, que pide reconteo; A ≠ B → reconteo.
 */
export function resolverConteo(d) {
  const a = d?.contador1_cantidad ?? null
  const b = d?.contador2_cantidad ?? null
  if (a === null && b === null) return { stock_fisico: d?.stock_fisico ?? null, requiere_reconteo: false }
  if (b === null) return { stock_fisico: a, requiere_reconteo: false }
  if (a === null) return { stock_fisico: b, requiere_reconteo: false }
  if (Number(a) === 0 && Number(b) === 0 && (Number(d?.stock_sistema) || 0) > 0) return { stock_fisico: null, requiere_reconteo: true }
  if (Number(a) === Number(b)) return { stock_fisico: a, requiere_reconteo: false }
  return { stock_fisico: null, requiere_reconteo: true }
}

/** Ejecuta fn sobre los ítems en lotes (50 en paralelo por defecto); devuelve los resultados en orden. */
export async function enLotes(items = [], fn, tam = 50) {
  const out = []
  for (let i = 0; i < (items || []).length; i += tam) out.push(...await Promise.all(items.slice(i, i + tam).map(fn)))
  return out
}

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
