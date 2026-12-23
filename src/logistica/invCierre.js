// ═══════════════════════════════════════════════════════════════════
// invCierre.js — Cumplimiento del cierre documental de un inventario
// Outlet de Puertas · Módulo Logística
//
// Instrucción de Christian Reyes (Dir. Operaciones, 17-12-2026): todo
// inventario cerrado debe quedar con sus respaldos en el ERP y con el informe
// de cierre del jefe de bodega, al día hábil siguiente al conteo y como
// máximo en 2 días hábiles. Este módulo dice, para cada documento, qué se
// exige, qué está, desde cuándo y si se cumplió el plazo; y lo resume por
// bodega y por jefe de bodega.
//
// Qué se exige (cada requisito solo cuando corresponde):
//   · Hojas de conteo firmadas (1, 2 y 3 en limpio)   siempre
//   · Hojas de reconteo                                 si hubo líneas recontadas
//   · Excel Reposición de stock usado para cuadrar      si se registró la cuadratura de la foto
//   · Checklist de pre-inventario                       en el ERP o, si se hizo en papel, el archivo
//   · Comprobantes BSALE (recepción y consumo)          según sobrantes y faltantes;
//                                                       se toman de "Respaldo del ajuste"
//   · Informe de cierre                                 en el ERP o como archivo
//
// Plazo: días hábiles de Outlet (no se trabaja domingo ni los días de la tabla
// feriados con opera = false: irrenunciables, 17-sep, 24 y 31-dic).
// Rige para inventarios reales cerrados con fecha de conteo desde el 16-12-2026.
// Funciones puras: se prueban sin red ni React.
// ═══════════════════════════════════════════════════════════════════

import { leerToma } from './invPlanillas.js'

export const CIERRE_VIGENTE_DESDE = '2026-12-16'
export const PLAZO_DIAS_HABILES = 2        // máximo
export const OBJETIVO_DIAS_HABILES = 1     // el día hábil siguiente

/** Contenidos que un documento puede respaldar (tipo o "también contiene"). */
export const CONTENIDOS = {
  hojas_conteo:      'Hojas de conteo firmadas (1, 2 y 3)',
  hojas_reconteo:    'Hojas de reconteo',
  reporte_stock:     'Excel Reposición de stock',
  checklist:         'Checklist de pre-inventario',
  informe_cierre:    'Informe de cierre',
  comprobante_bsale: 'Comprobante BSALE',
}
export const CLAVES_CONTENIDO = Object.keys(CONTENIDOS)

/** Requisitos en el orden en que se muestran. doc = clave de contenido que lo cumple. */
export const REQUISITOS = [
  { k: 'hojas_conteo',   l: 'Hojas de conteo firmadas (1, 2 y 3 en limpio)', doc: 'hojas_conteo' },
  { k: 'hojas_reconteo', l: 'Hojas de reconteo', doc: 'hojas_reconteo', na: 'no hubo reconteo' },
  { k: 'reporte_stock',  l: 'Excel Reposición de stock usado para cuadrar la foto', doc: 'reporte_stock', na: 'no se registró cuadratura' },
  { k: 'checklist',      l: 'Checklist de pre-inventario', doc: 'checklist' },
  { k: 'comprobantes',   l: 'Comprobantes BSALE (recepción y consumo)', na: 'sin diferencias' },
  { k: 'informe_cierre', l: 'Informe de cierre del jefe de bodega', doc: 'informe_cierre' },
]

export const ESTADOS_CIERRE = {
  A_TIEMPO: { l: 'Completo a tiempo', c: 'verde' },
  ATRASADO: { l: 'Completo con atraso', c: 'ambar' },
  EN_PLAZO: { l: 'Pendiente, en plazo', c: 'azul' },
  VENCIDO:  { l: 'Vencido', c: 'rojo' },
}

const num = v => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
const iso = f => String(f || '').slice(0, 10)

/** Fecha 'YYYY-MM-DD' en Chile de un timestamp (o null). */
export const fechaCL = ts => {
  if (!ts) return null
  const d = new Date(ts)
  return isNaN(d) ? null : d.toLocaleDateString('en-CA', { timeZone: 'America/Santiago' })
}
export const hoyCL = () => fechaCL(new Date().toISOString())

/** Fecha efectiva del conteo. */
export const fechaConteo = inv => iso(inv?.fecha_ejecucion_real || inv?.fecha_planificada) || null

/** ¿Es día hábil? noHabiles = Set de 'YYYY-MM-DD' (feriados con opera = false). */
export function esHabil(f, noHabiles = new Set()) {
  const d = new Date(iso(f) + 'T12:00:00Z')
  if (isNaN(d)) return false
  return d.getUTCDay() !== 0 && !noHabiles.has(iso(f))
}

/** Suma n días hábiles a una fecha (el día del conteo no cuenta). */
export function sumarHabiles(f, n, noHabiles = new Set()) {
  if (!iso(f)) return null
  const d = new Date(iso(f) + 'T12:00:00Z')
  let k = 0
  while (k < n) {
    d.setUTCDate(d.getUTCDate() + 1)
    if (esHabil(d.toISOString().slice(0, 10), noHabiles)) k++
  }
  return d.toISOString().slice(0, 10)
}

/** Días hábiles entre dos fechas (b posterior a a); negativo si b es anterior. */
export function habilesEntre(a, b, noHabiles = new Set()) {
  if (!iso(a) || !iso(b)) return null
  if (iso(b) === iso(a)) return 0
  const sig = iso(b) > iso(a) ? 1 : -1
  const [x, y] = sig > 0 ? [iso(a), iso(b)] : [iso(b), iso(a)]
  const d = new Date(x + 'T12:00:00Z')
  let k = 0
  while (d.toISOString().slice(0, 10) < y) {
    d.setUTCDate(d.getUTCDate() + 1)
    if (esHabil(d.toISOString().slice(0, 10), noHabiles)) k++
  }
  return k * sig
}

/** ¿El documento entra en la medición? */
export const aplicaCierre = inv => !!inv && inv.estado === 'CERRADO' && !inv.es_prueba && !inv.es_historico &&
  (fechaConteo(inv) || '') >= CIERRE_VIGENTE_DESDE

/** Contenidos que respalda un documento subido: su tipo y lo que marcó que también contiene. */
export function contenidoDe(doc) {
  const s = new Set((Array.isArray(doc?.contenido) ? doc.contenido : []).filter(k => CONTENIDOS[k]))
  if (CONTENIDOS[doc?.tipo]) s.add(doc.tipo)
  return s
}

/**
 * ¿Una línea fue recontada de verdad? Confirmar en 0 una línea sin conteo
 * también marca reconteo_completado, pero no deja hoja de reconteo.
 */
export const fueRecontada = d => !!d?.reconteo_completado &&
  !(num(d.contador1_cantidad) === null && num(d.contador2_cantidad) === null && num(d.reconteo_cantidad) === 0)

/**
 * Respaldo BSALE desde la cabecera y las líneas con diferencia (misma regla
 * que evaluarRespaldo y v_inv_ajuste_pendiente).
 */
export function respaldoBsale(inv = {}, lineasSobrante = 0, lineasFaltante = 0) {
  const reqA = lineasSobrante > 0, reqC = lineasFaltante > 0
  const okA = !!(inv.ajuste_doc_url && inv.ajuste_fecha), okC = !!(inv.consumo_doc_url && inv.consumo_fecha)
  if (!reqA && !reqC) return { aplica: false, ok: true, at: null, falta: [] }
  if (inv.ajuste_sin_movimiento) return { aplica: false, ok: true, at: null, falta: [], excepcion: true }
  if (inv.respaldo_legado) {
    const ok = !!(inv.ajuste_doc_url && inv.ajuste_folio_bsale)
    return { aplica: true, ok, at: ok ? inv.ajuste_registrado_at || null : null, falta: ok ? [] : ['ajuste'] }
  }
  const falta = [...(reqA && !okA ? ['recepción'] : []), ...(reqC && !okC ? ['consumo'] : [])]
  const ats = [reqA ? inv.ajuste_registrado_at : null, reqC ? inv.consumo_registrado_at : null].filter(Boolean)
  const at = falta.length ? null : (ats.sort().pop() || null)
  // Folio: se pide en el informe; si falta o no parece un número de documento, se avisa (no resta)
  const folioMalo = f => !f || String(f).replace(/\D/g, '').length < 3
  const avisos = [...(reqA && okA && folioMalo(inv.ajuste_folio_bsale) ? ['recepción sin N° de documento BSALE válido'] : []),
                  ...(reqC && okC && folioMalo(inv.consumo_folio_bsale) ? ['consumo sin N° de documento BSALE válido'] : [])]
  return { aplica: true, ok: !falta.length, at, falta, avisos }
}

/**
 * Evalúa el cierre documental de un inventario.
 * ctx = { docs: [{tipo, contenido, subido_at, nombre}], recontadas, lineasSobrante,
 *         lineasFaltante, noHabiles: Set, hoy: 'YYYY-MM-DD' }
 */
export function evaluarCierre(inv, ctx = {}) {
  const { docs = [], recontadas = 0, lineasSobrante = 0, lineasFaltante = 0, noHabiles = new Set(), hoy = hoyCL() } = ctx
  const fecha = fechaConteo(inv)
  const vence = sumarHabiles(fecha, PLAZO_DIAS_HABILES, noHabiles)
  const objetivo = sumarHabiles(fecha, OBJETIVO_DIAS_HABILES, noHabiles)
  const control = leerToma(inv?.toma).control || null
  const bsale = respaldoBsale(inv || {}, lineasSobrante, lineasFaltante)

  const items = REQUISITOS.map(r => {
    let aplica = true
    if (r.k === 'hojas_reconteo') aplica = recontadas > 0
    if (r.k === 'reporte_stock') aplica = !!(control && (control.cuadra || control.excepcion))
    if (r.k === 'comprobantes') aplica = bsale.aplica
    if (!aplica) return { ...r, aplica: false, ok: true, at: null, archivos: [], motivo: bsale.excepcion && r.k === 'comprobantes' ? 'excepción registrada' : r.na }
    if (r.k === 'comprobantes') {
      return { ...r, aplica: true, ok: bsale.ok, at: bsale.at, archivos: [], falta: bsale.falta, avisos: bsale.avisos || [], fuente: 'Respaldo del ajuste' }
    }
    // Hecho en el ERP: el informe del jefe enviado y el checklist digital no se suben en papel (D4 y D6)
    const enErp = r.k === 'informe_cierre' ? leerToma(inv?.toma).informe?.enviado_at : r.k === 'checklist' && inv?.checklist_pre_completado ? inv.checklist_completado_at : null
    if (enErp) return { ...r, aplica: true, ok: true, at: enErp, archivos: [], fuente: r.k === 'informe_cierre' ? 'Enviado en el ERP' : 'Completado en el ERP' }
    const archivos = docs.filter(d => contenidoDe(d).has(r.doc))
      .sort((a, b) => String(a.subido_at || '').localeCompare(String(b.subido_at || '')))
    return { ...r, aplica: true, ok: archivos.length > 0, at: archivos[0]?.subido_at || null, archivos }
  })

  const aplicables = items.filter(i => i.aplica)
  const cumplidos = aplicables.filter(i => i.ok)
  const completo = cumplidos.length === aplicables.length
  const completadoAt = completo ? (aplicables.map(i => i.at).filter(Boolean).sort().pop() || null) : null
  const diaCompleto = fechaCL(completadoAt)
  const aTiempo = it => it.ok && (!it.at || (fechaCL(it.at) || '') <= (vence || ''))
  let estado
  if (completo) estado = !diaCompleto || diaCompleto <= vence ? 'A_TIEMPO' : 'ATRASADO'
  else estado = hoy > vence ? 'VENCIDO' : 'EN_PLAZO'
  const informe = items.find(i => i.k === 'informe_cierre')
  return {
    id: inv?.id, bodega: inv?.sucursal_nombre || inv?.sucursal_codigo || '—', responsable: inv?.supervisor_nombre || '—',
    tipo: inv?.tipo_inventario, fecha, objetivo, vence, items,
    aplicables: aplicables.length, cumplidos: cumplidos.length,
    cumplidosATiempo: aplicables.filter(aTiempo).length,
    pct: aplicables.length ? Math.round(cumplidos.length / aplicables.length * 100) : 100,
    completo, completadoAt, estado,
    diasHabiles: diaCompleto ? habilesEntre(fecha, diaCompleto, noHabiles) : null,
    enObjetivo: completo && !!diaCompleto && diaCompleto <= objetivo,
    informe: { ok: !!informe?.ok, at: informe?.at || null },
    faltan: aplicables.filter(i => !i.ok).map(i => i.l),
    validadoDirector: !!inv?.validado_por_director,
  }
}

/**
 * Indicador y resumen de una lista de evaluaciones.
 * Cumplimiento = documentos completos a tiempo / documentos exigibles
 * (completos, o vencidos sin completar). Los que siguen en plazo no cuentan aún.
 */
export function resumenCierre(evals = []) {
  const base = () => ({ n: 0, A_TIEMPO: 0, ATRASADO: 0, EN_PLAZO: 0, VENCIDO: 0, aplicables: 0, cumplidos: 0, informes: 0 })
  const sumar = (acc, e) => {
    acc.n++; acc[e.estado]++; acc.aplicables += e.aplicables; acc.cumplidos += e.cumplidos
    if (e.informe.ok) acc.informes++
    return acc
  }
  const cerrar = acc => {
    const exigibles = acc.A_TIEMPO + acc.ATRASADO + acc.VENCIDO
    return { ...acc, exigibles,
      pctCumplimiento: exigibles ? Math.round(acc.A_TIEMPO / exigibles * 100) : null,
      pctAvance: acc.aplicables ? Math.round(acc.cumplidos / acc.aplicables * 100) : null }
  }
  const total = cerrar(evals.reduce(sumar, base()))
  const agrupar = campo => {
    const m = {}
    evals.forEach(e => { const k = e[campo] || '—'; m[k] = sumar(m[k] || base(), e) })
    return Object.entries(m).map(([k, v]) => ({ k, ...cerrar(v) }))
      .sort((a, b) => (a.pctCumplimiento ?? 101) - (b.pctCumplimiento ?? 101) || b.n - a.n)
  }
  return { total, porResponsable: agrupar('responsable'), porBodega: agrupar('bodega') }
}
