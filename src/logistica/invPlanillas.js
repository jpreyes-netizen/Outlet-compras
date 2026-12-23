// ═════════════════════════════════════════════════════════════════════
// invPlanillas.js — Reglas del conteo por planilla (una planilla = una categoría)
// Outlet de Puertas · Módulo Logística
//
// Requerimientos de Christian Reyes (Dir. de Operaciones) del 14-12-2026 para
// el inventario general del CD del 16-12, que se cuenta con planillas en papel:
//   R1 · Cada planilla se registra de una de dos formas: planillas A y B
//        (el sistema compara A contra B) o solo la cantidad final ya cruzada
//        por la pareja. Antes, un solo conteo quedaba como final sin aviso.
//   R2 · Una línea con stock en la foto no pasa a conciliación sin cantidad:
//        se cuenta o se confirma en 0 con nombre. Los productos encontrados
//        que no están en la planilla se agregan como sobrantes.
//   R3 · La categoría es la unidad de trabajo: mismo orden y mismo número de
//        línea en la hoja impresa y en la pantalla (tipo de producto y nombre,
//        con las medidas en orden; no por SKU).
//   R4 · Totales de control de la foto (SKU con stock, unidades, valor,
//        costos en 0 o fuera de rango) para cuadrarla con BSALE antes de contar.
//   R6 · Ajuste para BSALE por diferencia (conteo − foto); si el stock de
//        BSALE cambió desde la foto, sobre el stock actual.
// El estado de las planillas vive en log_inv_cabeceras.toma (jsonb):
//   { forma, planillas:{[categoria]:{forma,pareja,a,b,f,unico,rev}},
//     agregadas:[{sku,motivo,por,at}], control:{...}, impresa:{por,at} }
// Funciones puras: se prueban sin red ni React.
// ═════════════════════════════════════════════════════════════════════

export const FORMA_AB = 'AB'
export const FORMA_FINAL = 'FINAL'
export const SIN_CATEGORIA = 'SIN CATEGORÍA'

// Tolerancia por clase (Manual v2.0, sección 5.1): fuera de tolerancia si la
// diferencia supera las unidades O el monto de su clase.
export const UMBRAL_ABC = {
  A: { uds: 2,  monto: 200000 },
  B: { uds: 3,  monto: 300000 },
  C: { uds: 10, monto: 150000 },
  D: { uds: 10, monto: 150000 },
}
const COSTO_MAX = 1000000   // igual que el análisis de inventario: sobre esto, costo sospechoso
const COSTO_MIN = 10

const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
const n0 = v => Number(v) || 0
const kSku = s => String(s ?? '').trim().toUpperCase()
const sinTilde = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
/** Categoría para comparar: sin tildes, sin espacios repetidos y en mayúsculas. */
const kCat = s => sinTilde(s).replace(/\s+/g, ' ').trim().toUpperCase()
const cmp = new Intl.Collator('es', { numeric: true, sensitivity: 'base' })

/** Categoría (planilla) de una línea: su tipo de producto, en mayúsculas. */
export const categoriaDe = d => String(d?.tipo_producto ?? '').trim().toUpperCase() || SIN_CATEGORIA

export const costoDe = d => (n0(d?.costo_unitario) > 0 ? n0(d.costo_unitario) : n0(d?.precio_costo_ref))

/**
 * Tolerancias que rigen (F7). Se editan en Configuración; al abrir un documento
 * que ya partió se usan las que quedaron guardadas en él.
 */
let toleranciasVigentes = UMBRAL_ABC
export const usarTolerancias = t => { toleranciasVigentes = t && t.D ? t : UMBRAL_ABC }
export const tolerancias = () => toleranciasVigentes

/** ¿La diferencia entre la cantidad y la foto supera la tolerancia de su clase? */
export function fueraDeTolerancia(d, cantidad, tol = toleranciasVigentes) {
  const u = tol[d?.cat_abcd] || tol.D
  const dif = Math.abs(n0(cantidad) - n0(d?.stock_sistema))
  if (dif > u.uds) return true
  const costo = costoDe(d)
  return costo > 0 && dif * costo > u.monto
}

/** Lee la columna toma del documento (objeto o texto JSON); siempre devuelve la forma completa. */
export function leerToma(valor) {
  let t = valor
  if (typeof t === 'string') { try { t = JSON.parse(t) } catch { t = null } }
  if (!t || typeof t !== 'object' || Array.isArray(t)) t = {}
  return {
    ...t,
    forma: t.forma === FORMA_FINAL ? FORMA_FINAL : FORMA_AB,
    planillas: t.planillas && typeof t.planillas === 'object' ? t.planillas : {},
    agregadas: Array.isArray(t.agregadas) ? t.agregadas : [],
    excepciones: t.excepciones && typeof t.excepciones === 'object' && !Array.isArray(t.excepciones) ? t.excepciones : {},
  }
}

/** Forma de registro de una planilla: la suya o, si no tiene, la del documento. */
export function formaPlanilla(toma, cat) {
  const t = leerToma(toma)
  const f = t.planillas[cat]?.forma
  return f === FORMA_FINAL || f === FORMA_AB ? f : t.forma
}

/**
 * Orden y numeración de las planillas. Categorías en orden alfabético; dentro
 * de cada una, por nombre de producto con las medidas en orden (60x200,
 * 65x200, 70x200) y no por SKU. Las líneas agregadas después (productos
 * encontrados o SKU que trajo la foto) van al final, en el orden en que se
 * agregaron, para no mover los números de una hoja ya impresa.
 * Devuelve [{cat, lineas:[{...d, n}]}] con n = número de línea en su planilla.
 */
export function ordenarPlanillas(lineas = [], toma = null) {
  const t = leerToma(toma)
  const posAgregada = new Map(t.agregadas.map((a, i) => [kSku(a?.sku), i]))
  const esAgregada = d => posAgregada.has(kSku(d?.sku)) || !!d?.hallazgo_inesperado
  const grupos = new Map()
  for (const d of lineas || []) {
    if (!d) continue
    const cat = categoriaDe(d)
    if (!grupos.has(cat)) grupos.set(cat, [])
    grupos.get(cat).push(d)
  }
  return [...grupos.keys()].sort(cmp.compare).map(cat => {
    const orden = grupos.get(cat).slice().sort((x, y) => {
      const ax = esAgregada(x), ay = esAgregada(y)
      if (ax !== ay) return ax ? 1 : -1
      if (ax) {
        const px = posAgregada.get(kSku(x.sku)) ?? Infinity, py = posAgregada.get(kSku(y.sku)) ?? Infinity
        if (px !== py) return px - py
      }
      return cmp.compare(x.producto || x.sku || '', y.producto || y.sku || '') || cmp.compare(String(x.sku || ''), String(y.sku || ''))
    })
    return { cat, lineas: orden.map((d, i) => ({ ...d, n: i + 1, agregada: esAgregada(d) })) }
  })
}

const tieneA = d => num(d?.contador1_cantidad) !== null
const tieneB = d => num(d?.contador2_cantidad) !== null
/** Confirmada por el jefe (reconteo o "confirmada en 0"): ya tiene cantidad oficial. */
const confirmada = d => !!d?.reconteo_completado && num(d?.stock_fisico) !== null

/**
 * Resultado de una línea al pasar a conciliación, según la forma de su planilla.
 *   · bloquea 'sin_contar': nadie la contó y la foto tiene stock.
 *   · bloquea 'unico': planilla A/B con un solo conteo y sin aceptación del jefe.
 *   · requiere_reconteo: A ≠ B, 0 y 0 con stock en la foto, o cantidad fuera de
 *     tolerancia contra la foto (solo esas líneas se recuentan).
 * Una línea sin contar y sin stock en la foto queda en 0 (no se encontró).
 */
export function resolverLinea(d, forma = FORMA_AB, { unicoAceptado = false, excepcion = false } = {}) {
  // No inventariado por excepción: no se cuenta, no se ajusta y no entra en el ERI
  if (excepcion) return { stock_fisico: null, requiere_reconteo: false, marca: 'excepcion', bloquea: null }
  if (confirmada(d)) return { stock_fisico: num(d.stock_fisico), requiere_reconteo: false, marca: 'confirmada', bloquea: null }
  const a = num(d?.contador1_cantidad), b = num(d?.contador2_cantidad)
  const foto = n0(d?.stock_sistema)
  const ok = (v, marca) => ({ stock_fisico: v, requiere_reconteo: fueraDeTolerancia(d, v), marca, bloquea: null })
  if (a === null && b === null) {
    if (foto > 0) return { stock_fisico: null, requiere_reconteo: false, marca: 'sin_contar', bloquea: 'sin_contar' }
    return { stock_fisico: 0, requiere_reconteo: false, marca: 'sin_stock', bloquea: null }
  }
  if (forma === FORMA_FINAL) return ok(a ?? b, 'final')
  if (a === null || b === null) {
    // Un contador anotó 0 y el otro lo dejó en blanco, sin stock en la foto: no hay
    if ((a ?? b) === 0 && foto <= 0) return { stock_fisico: 0, requiere_reconteo: false, marca: 'sin_stock', bloquea: null }
    if (!unicoAceptado) return { stock_fisico: null, requiere_reconteo: false, marca: 'unico', bloquea: 'unico' }
    return ok(a ?? b, 'unico')
  }
  if (a !== b) return { stock_fisico: null, requiere_reconteo: true, marca: 'ab_distinto', bloquea: null }
  if (a === 0 && foto > 0) return { stock_fisico: null, requiere_reconteo: true, marca: 'ab_cero', bloquea: null }
  return ok(a, 'ab')
}

/** Estado de una planilla: PENDIENTE, EN_DIGITACION, DIGITADA o REVISADA. */
export function estadoPlanilla(lineas = [], forma = FORMA_AB, meta = {}) {
  const m = meta || {}
  const a = lineas.filter(tieneA).length, b = lineas.filter(tieneB).length
  const lista = forma === FORMA_FINAL ? !!m.f : !!m.a && !!m.b
  if (lista && m.rev) return 'REVISADA'
  if (lista) return 'DIGITADA'
  if (a || b || m.a || m.b || m.f) return 'EN_DIGITACION'
  return 'PENDIENTE'
}

/**
 * Planillas del documento con su forma, estado y avance, y las líneas que
 * frenan el paso a conciliación (sin contar con stock, conteo único).
 */
export function armarPlanillas(lineas = [], toma = null) {
  const t = leerToma(toma)
  return ordenarPlanillas(lineas, t).map(({ cat, lineas: ls }) => {
    const meta = t.planillas[cat] || {}
    const forma = formaPlanilla(t, cat)
    const res = ls.map(d => ({ d, r: resolverLinea(d, forma, { unicoAceptado: !!meta.unico, excepcion: !!t.excepciones[d.id] }) }))
    return {
      cat, forma, meta, lineas: ls, resueltas: res,
      excepciones: res.filter(x => x.r.marca === 'excepcion').map(x => x.d),
      aRecontar: res.filter(x => x.r.requiere_reconteo || x.r.bloquea).map(x => x.d),
      estado: estadoPlanilla(ls, forma, meta),
      total: ls.length,
      conA: ls.filter(tieneA).length,
      conB: ls.filter(tieneB).length,
      conStock: ls.filter(d => n0(d.stock_sistema) > 0).length,
      claseA: ls.filter(d => d.cat_abcd === 'A').length,
      sinContar: res.filter(x => x.r.bloquea === 'sin_contar').map(x => x.d),
      unicos: res.filter(x => x.r.bloquea === 'unico').map(x => x.d),
    }
  })
}

/** Avance general: "18 de 67 planillas digitadas". */
export function avancePlanillas(planillas = []) {
  const lista = p => p.estado === 'DIGITADA' || p.estado === 'REVISADA'
  return {
    total: planillas.length,
    digitadas: planillas.filter(lista).length,
    revisadas: planillas.filter(p => p.estado === 'REVISADA').length,
    sinContar: planillas.reduce((s, p) => s + p.sinContar.length, 0),
    unicos: planillas.reduce((s, p) => s + p.unicos.length, 0),
  }
}

/** Forma sugerida para una planilla: A/B si tiene productos clase A; si no, cantidad final. */
export const formaSugerida = planilla => (planilla?.claseA > 0 ? FORMA_AB : FORMA_FINAL)

/**
 * Resolución de todo el documento al pasar a conciliación.
 * Devuelve {frenos:{sinContar,unicos}, cambios:[{id,stock_fisico,requiere_reconteo}]}.
 */
export function resolverDocumento(lineas = [], toma = null) {
  const t = leerToma(toma)
  const frenos = { sinContar: [], unicos: [] }
  const cambios = []
  for (const d of lineas || []) {
    if (!d) continue
    const cat = categoriaDe(d)
    const r = resolverLinea(d, formaPlanilla(t, cat), { unicoAceptado: !!t.planillas[cat]?.unico, excepcion: !!t.excepciones[d.id] })
    if (r.bloquea === 'sin_contar') frenos.sinContar.push(d)
    else if (r.bloquea === 'unico') frenos.unicos.push(d)
    else cambios.push({ id: d.id, stock_fisico: r.stock_fisico, requiere_reconteo: r.requiere_reconteo })
  }
  return { frenos, cambios }
}

// ── R4 · Totales de control de la foto ────────────────────────────────
/**
 * Resumen de la foto del documento para cuadrarla con el reporte de stock de
 * BSALE antes de contar: SKU con stock, unidades y valor; y los costos que
 * distorsionan el valor (con stock y costo 0, o costo fuera de rango).
 */
export function resumenFoto(lineas = []) {
  const r = { lineas: 0, skuConStock: 0, unidades: 0, valor: 0, negativos: [], costoCero: [], costoFueraRango: [] }
  for (const d of lineas || []) {
    if (!d) continue
    r.lineas++
    const q = n0(d.stock_sistema), c = costoDe(d)
    if (q > 0) r.skuConStock++
    if (q < 0) r.negativos.push(d)
    r.unidades += q
    r.valor += q * c
    if (q > 0 && c <= 0) r.costoCero.push(d)
    if (c > COSTO_MAX || (c > 0 && c < COSTO_MIN)) r.costoFueraRango.push(d)
  }
  r.valor = Math.round(r.valor)
  return r
}

/** Margen del valor de la foto contra el reporte de BSALE, en pesos (B1). */
export const TOLERANCIA_VALOR = 1

/**
 * Compara los totales de la foto con los del reporte de stock de BSALE. SKU con
 * stock y unidades deben ser iguales; el valor, con un margen de $1: la foto
 * se valoriza con el costo del mismo reporte, con decimales.
 */
export function cuadraFoto(resumen, bsale = {}) {
  const dSku = num(bsale.skuConStock) === null ? null : resumen.skuConStock - Number(bsale.skuConStock)
  const dUds = num(bsale.unidades) === null ? null : resumen.unidades - Number(bsale.unidades)
  const dVal = num(bsale.valor) === null ? null : resumen.valor - Number(bsale.valor)
  const tolValor = TOLERANCIA_VALOR
  const okSku = dSku === 0, okUds = dUds === 0
  const okVal = dVal === null ? null : Math.abs(dVal) <= tolValor
  return { dSku, dUds, dVal, okSku, okUds, okVal, tolValor, cuadra: okSku && okUds && okVal === true }
}

/** Categorías que cuenta el documento; null en un general, que cuenta todas. */
export function categoriasDelDocumento(inv = {}) {
  if (inv?.tipo_inventario !== 'CICLICO') return null
  const cats = inv.categorias_asignadas?.length ? inv.categorias_asignadas : [inv.categoria_asignada]
  const limpias = cats.map(c => String(c ?? '').trim()).filter(Boolean)
  return limpias.length ? limpias : null
}

/**
 * SKU con stock en BSALE que faltan en el documento y le corresponden: en un
 * general, todos menos los servicios; en un cíclico, los de sus categorías. Un
 * cíclico parcial cuenta solo los productos elegidos: no se le agrega nada.
 */
export function faltantesDelDocumento(nuevas = [], inv = {}) {
  if (leerToma(inv?.toma).alcance?.tipo === 'PARCIAL') return []
  const cats = categoriasDelDocumento(inv)
  const set = cats ? new Set(cats.map(kCat)) : null
  return (nuevas || []).filter(l => seInventaria(l) && (!set || set.has(kCat(l.tipo_producto))))
}

/**
 * Líneas que hay que agregar al documento porque BSALE tiene stock de un SKU
 * que no está en él. Toma nombre, categoría y costo del maestro de la bodega;
 * si no está, del catálogo de la app Inventario; si tampoco, queda con el SKU
 * como nombre y sin categoría.
 */
export function lineasDesdeFoto(fueraDelDoc = [], maestro = [], catalogo = []) {
  const m = new Map((maestro || []).map(p => [kSku(p.sku), p]))
  const c = new Map((catalogo || []).map(p => [kSku(p.sku), p]))
  return (fueraDelDoc || []).filter(f => n0(f.qty) > 0).map(f => {
    const p = m.get(kSku(f.sku)), q = c.get(kSku(f.sku))
    const costo = Math.round(n0(p?.precio_costo) || n0(q?.costo_unit))
    return {
      sku: p?.sku || q?.sku || f.sku,
      producto: p?.producto || q?.producto || String(f.sku),
      tipo_producto: p?.tipo_producto || q?.tipo_producto || '',
      stock_sistema: n0(f.qty),
      costo_unitario: costo,
      precio_costo_ref: costo,
      tiene_precio_real: costo > 0,
    }
  })
}

// ── R3 · Conciliación por categoría ───────────────────────────────────
/** Líneas de la hoja de reconteo: fuera de tolerancia o con reconteo pendiente, y las sin cantidad. */
export const lineasReconteo = (lineas = [], toma = null) => {
  const exc = leerToma(toma).excepciones
  return (lineas || []).filter(d => !exc[d.id] && ((d.requiere_reconteo && !d.reconteo_completado) || num(d.stock_fisico) === null))
}

/** Resumen por categoría: líneas, contadas, faltantes y sobrantes en unidades y pesos, sin contar y reconteos. */
export function resumenCategorias(lineas = [], toma = null) {
  const t = leerToma(toma)
  return ordenarPlanillas(lineas, t).map(({ cat, lineas: ls }) => {
    const r = { cat, lineas: ls.length, contadas: 0, sinContar: 0, reconteo: 0, conDiferencia: 0, excepcion: 0,
      faltUds: 0, faltMonto: 0, sobUds: 0, sobMonto: 0, revisada: !!t.planillas[cat]?.rev, forma: formaPlanilla(t, cat) }
    for (const d of ls) {
      if (t.excepciones[d.id]) { r.excepcion++; continue }
      if (d.requiere_reconteo && !d.reconteo_completado) r.reconteo++
      const f = num(d.stock_fisico)
      if (f === null) { r.sinContar++; continue }
      r.contadas++
      const dif = f - n0(d.stock_sistema)
      if (dif === 0) continue
      r.conDiferencia++
      const monto = Math.abs(dif) * costoDe(d)
      if (dif < 0) { r.faltUds += -dif; r.faltMonto += monto } else { r.sobUds += dif; r.sobMonto += monto }
    }
    r.faltMonto = Math.round(r.faltMonto); r.sobMonto = Math.round(r.sobMonto)
    r.neto = r.sobMonto - r.faltMonto
    return r
  })
}

// ── R6 y D1 · Ajuste para BSALE ───────────────────────────────────────
/**
 * Filas del ajuste que se ingresa en BSALE, por diferencia y no por total:
 * ajuste = conteo − foto. Usa solo la foto guardada y lo digitado, nunca el
 * stock de este minuto: una venta posterior al conteo ya está descontada en
 * BSALE y restarla otra vez deja mal el ajuste (foto 100, conteo 98 y 3
 * vendidas después: el ajuste es −2, no +1). Los movimientos entre la foto y
 * el conteo se resuelven antes, con la marca "con movimiento" (F8).
 * Solo líneas con cantidad final; las que tienen reconteo pendiente van en
 * `pendientes` y no se exportan.
 */
export function ajusteBsale(lineas = []) {
  const filas = [], pendientes = []
  for (const d of lineas || []) {
    if (!d) continue
    if (esReconteoPendiente(d)) { pendientes.push(d); continue }
    const fisico = num(d.stock_fisico)
    if (fisico === null) continue
    const foto = n0(d.stock_sistema)
    const ajuste = fisico - foto
    if (ajuste === 0) continue
    const costo = costoDe(d)
    filas.push({
      id: d.id, sku: d.sku, producto: d.producto, categoria: categoriaDe(d), clase: d.cat_abcd || '',
      foto, conteo: fisico, ajuste,
      tipo: ajuste > 0 ? 'Recepción de stock (sobrante)' : 'Consumo de stock (faltante)',
      costo, monto: Math.round(Math.abs(ajuste) * costo),
      causa: String(d.observacion || '').trim(),
    })
  }
  filas.sort((x, y) => cmp.compare(x.categoria, y.categoria) || cmp.compare(x.producto || '', y.producto || ''))
  return { filas, pendientes }
}

/** Reconteo marcado (obligatorio o pedido a mano) que todavía no se digita. */
export const esReconteoPendiente = d => !!d?.requiere_reconteo && !d?.reconteo_completado

/** Reconteos por digitar del documento, sin las excepciones (C2). */
export function reconteosPendientes(lineas = [], toma = null) {
  const exc = leerToma(toma).excepciones
  return (lineas || []).filter(d => d && !exc[d.id] && esReconteoPendiente(d))
}

/** Por qué la línea está en reconteo, sin revelar cantidades (el reconteo es ciego). */
export function motivoReconteo(d, toma = null) {
  if (leerToma(toma).movimientos?.[d?.id]) return 'Se movió durante el conteo'
  if (num(d?.stock_fisico) === null) return num(d?.contador1_cantidad) !== null && num(d?.contador2_cantidad) !== null ? 'A y B no coinciden' : 'Sin cantidad final'
  if (fueraDeTolerancia(d, d.stock_fisico)) return 'Obligatorio: supera la tolerancia'
  return d?.reconteo_solicitado_por ? `Lo pidió ${d.reconteo_solicitado_por}` : 'Pedido por el jefe de bodega'
}

/**
 * Cantidad escrita a mano → número; null si está vacía, NaN si no se entiende.
 * "1.250" son mil doscientas cincuenta (punto de miles) y "1,5" es uno y medio.
 */
export function leerCantidad(texto) {
  const s = String(texto ?? '').trim()
  if (s === '') return null
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) return Number(s.replace(/\./g, '').replace(',', '.'))
  return Number(s.replace(',', '.'))
}

/** Diferencia de una línea con cantidad final (conteo − foto); null si todavía no la tiene. */
export const diferenciaDe = d => (num(d?.stock_fisico) === null ? null : num(d.stock_fisico) - n0(d?.stock_sistema))

/** Deja la diferencia de cada línea igual a la que calcula la base (conteo − foto). No toca las que ya están bien. */
export const recalcularDiferencias = (lineas = []) => (lineas || []).map(d => {
  const x = diferenciaDe(d)
  return num(d?.diferencia) === x ? d : { ...d, diferencia: x }
})

/** ¿La línea tiene diferencia? Una diferencia 0 cuadra: no es sobrante ni se recuenta (C1). */
export const conDiferencia = d => { const x = diferenciaDe(d); return x !== null && x !== 0 }

/** Líneas con diferencia que el jefe puede mandar a recontar: ni marcadas ni ya recontadas (C1). */
export function diferenciasSinRecontar(lineas = [], toma = null) {
  const exc = leerToma(toma).excepciones
  return (lineas || []).filter(d => d && !exc[d.id] && conDiferencia(d) && !d.requiere_reconteo && !d.reconteo_completado)
}

// ── F8 · Movimientos entre la foto y la conciliación ──────────────────
/**
 * SKU del documento cuyo stock en BSALE cambió desde la foto (venta, traspaso
 * o recepción mientras se contaba). Se revisa una sola vez, al pasar a
 * Conciliación. La línea se compara contra el stock nuevo y se recuenta: no se
 * sabe si el movimiento fue antes o después de contarla.
 * actual = Map SKU → unidades en BSALE; un SKU sin dato no se toca.
 */
export function movimientosDesdeFoto(lineas = [], actual = null, toma = null) {
  if (!(actual instanceof Map)) return []
  const exc = leerToma(toma).excepciones
  return (lineas || []).filter(d => d && !exc[d.id] && actual.has(kSku(d.sku)) && n0(actual.get(kSku(d.sku))) !== n0(d.stock_sistema))
    .map(d => ({ id: d.id, sku: d.sku, producto: d.producto, foto: n0(d.stock_sistema), actual: n0(actual.get(kSku(d.sku))) }))
}

/** Stock por SKU a partir de las filas {sku, qty} de la foto en vivo. */
export function mapaStock(filas = []) {
  const m = new Map()
  for (const f of filas || []) { const k = kSku(f?.sku); if (k) m.set(k, (m.get(k) || 0) + n0(f.qty)) }
  return m
}

// ── R4 · Cuadrar la foto con el reporte de stock de BSALE (archivo) ────
const fechaDeCelda = v => {
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10)
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10)
  const m = String(v ?? '').match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  const iso = String(v ?? '').match(/(\d{4})-(\d{2})-(\d{2})/)
  return iso ? iso[0] : null
}

/**
 * Lee la hoja reposition_stock del reporte de stock de BSALE (filas como
 * arreglos) y devuelve las cantidades y el valor de una bodega.
 * codigoDe(nombreSucursal) entrega el código del ERP (cd_mp, lg, ...).
 * Formato: B1 = sucursal ("Todas" o una), B2 = fecha, encabezados en la fila 5.
 */
export function leerReporteStockBsale(raw = [], codigoDe = () => null, bodega = '') {
  const sucB1 = String(raw?.[0]?.[1] ?? '').trim()
  const fecha = fechaDeCelda(raw?.[1]?.[1])
  const hi = filaEncabezados(raw)
  if (hi < 0) return { error: 'No se encontró la columna SKU. Sube el reporte de stock de BSALE sin modificar (hoja reposition_stock).' }
  const h = raw[hi].map(x => String(x ?? '').trim().toLowerCase())
  const iSku = h.indexOf('sku')
  const iStock = h.findIndex(x => x.includes('stock actual')) >= 0 ? h.findIndex(x => x.includes('stock actual')) : h.findIndex(x => x.includes('stock'))
  const iValor = h.findIndex(x => x.includes('valor total'))
  const iSuc = h.findIndex(x => x === 'sucursal' || x === 'nombre sucursal')
  const iCat = h.findIndex(x => /^tipo|categor/.test(sinTilde(x))), iProd = h.findIndex(x => /^(nombre )?(del )?producto/.test(sinTilde(x)))
  if (iStock < 0) return { error: 'No se encontró la columna de stock en el archivo.' }
  if (iSuc < 0 && codigoDe(sucB1) !== bodega)
    return { error: `El archivo es de "${sucB1 || 'una sucursal no identificada'}" y este inventario es de otra bodega.` }
  const porSku = new Map()
  const sucursales = new Set()
  for (const r of raw.slice(hi + 1)) {
    const sku = kSku(r?.[iSku])
    if (!sku) continue
    const suc = iSuc >= 0 ? String(r[iSuc] ?? '').trim() : sucB1
    sucursales.add(suc)
    if (codigoDe(suc) !== bodega) continue
    const a = porSku.get(sku) || { sku, qty: 0, valor: 0, categoria: iCat >= 0 ? categoriaDe({ tipo_producto: r[iCat] }) : null, producto: iProd >= 0 ? String(r[iProd] ?? '').trim() : '' }
    a.qty += n0(r[iStock]); a.valor += iValor >= 0 ? n0(r[iValor]) : 0
    porSku.set(sku, a)
  }
  if (!porSku.size) return { error: `El archivo no trae productos de esta bodega (trae: ${[...sucursales].slice(0, 5).join(', ') || 'ninguna'}).` }
  return { fecha, sucursales: [...sucursales], conValor: iValor >= 0, conCategoria: iCat >= 0, filas: [...porSku.values()] }
}

/**
 * Compara la foto del documento con el reporte de BSALE, línea por línea.
 * El reporte se sube completo: de sus filas se usan las de los productos del
 * documento y, para detectar lo que falta, solo las de sus categorías (B2). Sin
 * `categorias` (inventario general) se comparan todas.
 * Los productos inactivos en BSALE no salen en ese reporte: si tienen stock van
 * en `inactivos`, como aviso, y no cuentan como diferencia.
 * Devuelve los totales de la foto y del reporte para esas filas, los SKU con
 * cantidad distinta, los SKU con stock que no están en el documento, los costos
 * que hay que llevar a la foto (valor ÷ stock, con decimales) y las líneas con
 * stock que en BSALE no tienen costo.
 */
export function compararFotoConReporte(lineas = [], filas = [], { categorias = null, inactivos = null, soloDocumento = false } = {}) {
  const enDoc = new Set((lineas || []).map(d => kSku(d?.sku)).filter(Boolean))
  const cats = categorias && categorias.length ? new Set(categorias.map(kCat)) : null
  const excluidas = new Set(CATEGORIAS_EXCLUIDAS.map(kCat))
  const delDoc = (filas || []).filter(f => enDoc.has(kSku(f.sku))
    || (!soloDocumento && !excluidas.has(kCat(f.categoria)) && (!cats || f.categoria == null || cats.has(kCat(f.categoria)))))
  const rep = new Map(delDoc.map(f => [kSku(f.sku), f]))
  const difs = [], costos = [], sinCosto = [], inactivosConStock = [], comparadas = []
  let valorSinCosto = 0
  for (const d of lineas || []) {
    const k = kSku(d?.sku)
    if (!k) continue
    const f = rep.get(k)
    const b = f ? n0(f.qty) : 0
    if (!f && inactivos?.has(k)) { if (n0(d.stock_sistema) !== 0) inactivosConStock.push(d); continue }
    comparadas.push(d)
    if (n0(d.stock_sistema) !== b) difs.push({ id: d.id, sku: d.sku, producto: d.producto, categoria: categoriaDe(d), foto: n0(d.stock_sistema), bsale: b })
    if (!f || b === 0) continue
    const c = costoExacto(f.valor, b)
    if (c > 0) { if (Math.abs(c - costoDe(d)) > 1e-6) costos.push({ id: d.id, sku: d.sku, antes: costoDe(d), ahora: c }) }
    else if (costoDe(d) > 0) { sinCosto.push(d); valorSinCosto += b * costoDe(d) }
  }
  const fueraDelDoc = delDoc.filter(f => n0(f.qty) > 0 && !enDoc.has(kSku(f.sku)))
    .map(f => ({ sku: f.sku, producto: f.producto || '', categoria: f.categoria || '', qty: n0(f.qty), valor: n0(f.valor) }))
  const reporte = {
    skuConStock: delDoc.filter(f => n0(f.qty) > 0).length,
    unidades: delDoc.reduce((s, f) => s + n0(f.qty), 0),
    valor: Math.round(delDoc.reduce((s, f) => s + n0(f.valor), 0)),
  }
  return {
    reporte, foto: resumenFoto(comparadas), difs, fueraDelDoc, costos, sinCosto, valorSinCosto: Math.round(valorSinCosto),
    inactivos: inactivosConStock, filasUsadas: delDoc.length, filasReporte: (filas || []).length,
  }
}

/** Cuadratura del valor, sin contar lo que BSALE tiene sin costo (la foto lo valoriza con el maestro). */
export function cuadraValor(c) {
  const dif = n0(c?.foto?.valor) - n0(c?.reporte?.valor) - n0(c?.valorSinCosto)
  return { dif, ok: Math.abs(dif) <= TOLERANCIA_VALOR }
}

/** Costo unitario del reporte (valor ÷ stock) con 6 decimales: en 100.000 unidades el error queda bajo $0,1. */
export const costoExacto = (valor, unidades) => Math.round(n0(valor) / n0(unidades) * 1e6) / 1e6

/** Resultado de la cuadratura: 'cuadra', 'cantidades' (hay diferencias de stock) o 'fecha' (reporte de otro día). */
export function resultadoCuadratura(cmpReporte, fechaReporte, hoy) {
  if (!cmpReporte) return null
  if (fechaReporte && fechaReporte !== hoy) return 'fecha'
  return cmpReporte.difs.length || cmpReporte.fueraDelDoc.length ? 'cantidades' : 'cuadra'
}

// ── Ajustes del ensayo del 15-12-2026 (Christian Reyes) ────────────────

/** Causas de "No inventariado — excepción" (producto o categoría que no se alcanzó a contar). */
export const CAUSAS_EXCEPCION = ['Zona de cuarentena', 'Sin acceso', 'Falta de tiempo', 'Recepción pendiente', 'Mal clasificado', 'Fuera de horario planificado', 'Otra']

/**
 * Excepciones del documento: productos, unidades y valor que quedaron sin
 * inventariar, y qué parte del valor de la foto representan. No generan
 * ajuste ni entran en el ERI o en la pérdida.
 */
export function resumenExcepciones(lineas = [], toma = null) {
  const t = leerToma(toma)
  const ls = (lineas || []).filter(d => d && t.excepciones[d.id])
  const valor = Math.round(ls.reduce((s, d) => s + n0(d.stock_sistema) * costoDe(d), 0))
  const total = (lineas || []).reduce((s, d) => s + n0(d?.stock_sistema) * costoDe(d), 0)
  const porCausa = {}
  ls.forEach(d => { const c = t.excepciones[d.id]?.causa || 'Sin causa'; porCausa[c] = (porCausa[c] || 0) + 1 })
  return {
    lineas: ls.map(d => ({ ...d, excepcion: t.excepciones[d.id] })),
    productos: ls.length,
    unidades: ls.reduce((s, d) => s + n0(d.stock_sistema), 0),
    valor, pctValor: total > 0 ? Math.round(valor / total * 1000) / 10 : 0,
    porCausa, validada: t.excepcionesVal || null,
  }
}

/**
 * Líneas que no pueden cerrar: sin cantidad final y sin excepción registrada.
 * Solo en documentos con planillas (columna toma con datos); los documentos
 * antiguos se cierran como antes. Una línea así quedaba fuera del ajuste sin
 * aviso (INV-2026-LG-006, 16-12-2026: 12 líneas).
 */
export function lineasSinFinal(lineas = [], inv = null) {
  if (!inv?.toma) return []
  const t = leerToma(inv.toma)
  return (lineas || []).filter(d => d && num(d.stock_fisico) === null && !t.excepciones[d.id])
}

/** Unidades y valor que quedan como faltante al confirmar líneas en 0 (se muestra antes de confirmar). */
export const faltanteAlConfirmar = (lineas = []) => ({
  lineas: lineas.length,
  unidades: lineas.reduce((s, d) => s + Math.max(0, n0(d.stock_sistema)), 0),
  valor: Math.round(lineas.reduce((s, d) => s + Math.max(0, n0(d.stock_sistema)) * costoDe(d), 0)),
})

/** Líneas con cantidad oficial fuera de tolerancia que todavía no están marcadas ni recontadas. */
export const pendientesDeMarcar = (lineas = []) =>
  (lineas || []).filter(d => num(d.stock_fisico) !== null && !d.reconteo_completado && !d.requiere_reconteo && fueraDeTolerancia(d, d.stock_fisico))

/**
 * Fila de encabezados de un reporte de BSALE: la primera, entre las 12
 * iniciales, que tiene una celda "SKU". El reporte Reposición de stock trae
 * 5 filas antes de los títulos (Sucursal, Fecha, Attr. Producto, Solo
 * Vendido y una en blanco); otros reportes traen 4.
 */
export function filaEncabezados(raw = []) {
  for (let i = 0; i < Math.min(12, raw.length); i++) {
    if ((raw[i] || []).some(h => String(h ?? '').trim().toLowerCase() === 'sku')) return i
  }
  return -1
}

/** Categorías que no se inventarían (servicios): por defecto DESPACHO. */
export const CATEGORIAS_EXCLUIDAS = ['DESPACHO']
export function seInventaria(prod, { excluidas = CATEGORIAS_EXCLUIDAS, inactivos = null } = {}) {
  const cat = String(prod?.tipo_producto ?? '').trim().toUpperCase()
  if ((excluidas || []).some(c => String(c).trim().toUpperCase() === cat)) return false
  // Inactivo en BSALE y sin stock: no va a la planilla. Con stock sí va (hay que revisarlo).
  if (inactivos && inactivos.has(kSku(prod?.sku)) && n0(prod?.stock_actual) <= 0) return false
  return true
}
