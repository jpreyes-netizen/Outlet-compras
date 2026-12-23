// ═══════════════════════════════════════════════════════════════════
// invReglas.js — Reglas de cierre y revisión de un inventario
// Outlet de Puertas · Módulo Logística
//
// Pedido de la Dirección de Operaciones (22-12-2026, puntos C4, C5, C6 y F7). El jefe
// cierra la misma noche; si se superan los umbrales, el inventario queda en
// revisión del Director hasta por 2 días hábiles. Solo los casos graves piden
// autorización antes de cerrar. Quien contó o recontó no cierra, y quien
// contó, recontó o digitó no autoriza ni revisa.
//
// Los umbrales y las tolerancias se editan en Configuración (clave
// log_inv_reglas de config_sistema). Al cerrar quedan guardados en el
// documento, para que un cambio posterior no altere lo ya decidido.
// Funciones puras: sin red ni React (pruebas/invReglas.test.js).
// ═══════════════════════════════════════════════════════════════════
import { leerToma, costoDe, diferenciaDe, UMBRAL_ABC, resumenExcepciones } from './invPlanillas.js'
import { claveNombre, participantes } from './invParticipantes.js'

export const CLAVE_REGLAS = 'log_inv_reglas'
export const REGLAS_BASE = {
  revision: { pctPerdida: 0.5, pctSkuError: 5, minSkuError: 3, claseA: 500000, plazoHabiles: 2 },
  previa: { general: true, faltante: 500000, claseA: 500000 },
  tolerancias: UMBRAL_ABC,
  avisos: { correos: [] },
}
const pos = (v, def) => (Number.isFinite(Number(v)) && v !== '' && v !== null && Number(v) >= 0 ? Number(v) : def)

/** Reglas guardadas (texto JSON u objeto) completadas con las de base. Un valor inválido vuelve al de base. */
export function leerReglas(valor) {
  let r = valor
  if (typeof r === 'string') { try { r = JSON.parse(r) } catch { r = null } }
  r = r && typeof r === 'object' ? r : {}
  const B = REGLAS_BASE
  const tol = {}
  for (const k of ['A', 'B', 'C', 'D']) tol[k] = { uds: pos(r.tolerancias?.[k]?.uds, B.tolerancias[k].uds), monto: pos(r.tolerancias?.[k]?.monto, B.tolerancias[k].monto) }
  return {
    revision: Object.fromEntries(Object.keys(B.revision).map(k => [k, pos(r.revision?.[k], B.revision[k])])),
    previa: { general: r.previa?.general === undefined ? B.previa.general : !!r.previa.general, faltante: pos(r.previa?.faltante, B.previa.faltante), claseA: pos(r.previa?.claseA, B.previa.claseA) },
    tolerancias: tol,
    avisos: { correos: (Array.isArray(r.avisos?.correos) ? r.avisos.correos : []).map(x => String(x).trim()).filter(x => /^\S+@\S+\.\S+$/.test(x)) },
  }
}

const n0 = v => Number(v) || 0
const clp = n => '$' + new Intl.NumberFormat('es-CL').format(Math.round(n0(n)))
const pct = n => new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 }).format(n) + ' %'

/** Una línea 0/0 (0 en el sistema y 0 contado) no mide nada: no cuenta en ningún porcentaje (C5). */
export const esCeroCero = d => n0(d?.stock_sistema) === 0 && diferenciaDe(d) === 0

/**
 * Cifras del documento para decidir. La pérdida son los faltantes sin los
 * cruces confirmados: de un cruce se descuenta solo lo que calza entre los dos
 * productos. Los sobrantes no la rebajan, porque taparían un faltante grande.
 */
export function metricas(lineas = []) {
  const contadas = (lineas || []).filter(d => d && diferenciaDe(d) !== null)
  const porSku = new Map(contadas.map(d => [String(d.sku), d]))
  const m = { contadas: contadas.length, ceroCero: 0, medibles: 0, conError: 0, valorContado: 0, faltante: 0, faltanteUds: 0, sobrante: 0, sobranteUds: 0, enCruce: 0, claseA: [] }
  for (const d of contadas) {
    const dif = diferenciaDe(d), costo = costoDe(d), monto = Math.abs(dif) * costo
    m.valorContado += n0(d.stock_fisico) * costo
    if (esCeroCero(d)) { m.ceroCero++; continue }
    m.medibles++
    if (dif === 0) continue
    m.conError++
    if (dif > 0) { m.sobrante += monto; m.sobranteUds += dif } else {
      m.faltante += monto; m.faltanteUds -= dif
      const par = d.cruce_confirmado_con ? porSku.get(String(d.cruce_confirmado_con)) : null
      const difPar = par ? diferenciaDe(par) : 0
      if (difPar > 0) m.enCruce += Math.min(-dif, difPar) * costo
    }
    if (d.cat_abcd === 'A') m.claseA.push({ id: d.id, sku: d.sku, producto: d.producto, dif, monto: Math.round(monto) })
  }
  for (const k of ['valorContado', 'faltante', 'sobrante', 'enCruce']) m[k] = Math.round(m[k])
  m.perdida = m.faltante - m.enCruce
  m.neto = m.sobrante - m.faltante
  m.pctPerdida = m.valorContado > 0 ? m.perdida / m.valorContado * 100 : (m.perdida > 0 ? 100 : 0)
  m.pctSku = m.medibles > 0 ? m.conError / m.medibles * 100 : 0
  m.claseA.sort((a, b) => b.monto - a.monto)
  return m
}

/**
 * ¿El documento queda en revisión después del cierre? ¿Necesita autorización
 * antes? Devuelve las razones en palabras, listas para mostrar.
 */
export function evaluarCierreConteo(lineas = [], inv = {}, reglas = REGLAS_BASE) {
  const R = leerReglas(reglas), m = metricas(lineas)
  const mayorA = m.claseA[0]
  const razones = []
  if (m.pctPerdida > R.revision.pctPerdida) razones.push(`Pérdida de ${clp(m.perdida)}, ${pct(m.pctPerdida)} de lo contado (límite ${pct(R.revision.pctPerdida)})`)
  if (m.pctSku > R.revision.pctSkuError && m.conError >= R.revision.minSkuError)
    razones.push(`${m.conError} de ${m.medibles} productos con diferencia, ${pct(m.pctSku)} (límite ${pct(R.revision.pctSkuError)}, desde ${R.revision.minSkuError} productos)`)
  if (mayorA && mayorA.monto > R.revision.claseA) razones.push(`Diferencia de ${clp(mayorA.monto)} en ${mayorA.producto || mayorA.sku}, clase A (límite ${clp(R.revision.claseA)})`)
  const exc = resumenExcepciones(lineas, inv?.toma)
  if (exc.productos > 0 && !exc.validada) razones.push(`${exc.productos} ${exc.productos === 1 ? 'producto no inventariado' : 'productos no inventariados'} por validar`)

  const previas = []
  if (R.previa.general && inv?.tipo_inventario === 'GENERAL') previas.push('Es un inventario general')
  if (m.perdida > R.previa.faltante) previas.push(`Faltan ${clp(m.perdida)} (límite para cerrar sin autorización: ${clp(R.previa.faltante)})`)
  if (mayorA && mayorA.monto > R.previa.claseA) previas.push(`Diferencia de ${clp(mayorA.monto)} en ${mayorA.producto || mayorA.sku}, clase A (límite ${clp(R.previa.claseA)})`)
  return { metricas: m, revision: { requiere: razones.length > 0, razones }, previa: { requiere: previas.length > 0, razones: previas } }
}

/**
 * ¿Es la misma persona? Compara nombre y apellido sin tildes ni mayúsculas:
 * "Ana Soto" es "Ana María Soto Díaz", pero "Ana" no alcanza para decirlo.
 */
export function mismaPersona(a, b) {
  const x = claveNombre(a).split(' ').filter(Boolean), y = claveNombre(b).split(' ').filter(Boolean)
  if (!x.length || !y.length) return false
  if (x.join(' ') === y.join(' ')) return true
  const [corto, largo] = x.length <= y.length ? [x, y] : [y, x]
  return corto.length >= 2 && corto.every(p => largo.includes(p))
}
const esta = (lista, nombre) => (lista || []).some(n => mismaPersona(n, nombre))

/**
 * Una autorización vale por las cifras que vio quien la dio: si después la pérdida o el
 * sobrante suben (otro reconteo, un cruce descartado), se pide de nuevo.
 */
export const autorizacionVigente = (aut, m = {}) => !!aut && (Number(m.perdida) || 0) <= (Number(aut.perdida) || 0) + 1 && (Number(m.sobrante) || 0) <= (Number(aut.sobrante) || 0) + 1

/** «digitar 3 reconteos, el costo de 1 producto y la autorización de un administrador» */
export const fraseFalta = (falta = []) => falta.map(f => f.n).reduce((t, x, i, a) => t + (i === 0 ? '' : i === a.length - 1 ? ' y ' : ', ') + x, '')

/**
 * Qué hizo la persona en el documento y qué no puede hacer por eso (C6). Rige
 * también para los administradores: si el jefe contó, cierra otra persona.
 */
export function permisosPersona(inv = {}, lineas = [], nombre = '') {
  const p = participantes(inv, lineas)
  const conto = esta(p.contaron, nombre), reconto = esta(p.recontaron, nombre), digito = esta(p.digitaron, nombre)
  const cerro = !!p.cerro && mismaPersona(p.cerro, nombre)
  const hizo = [conto && 'contaste', reconto && 'recontaste', digito && 'digitaste'].filter(Boolean)
  const junta = arr => (arr.length > 1 ? arr.slice(0, -1).join(', ') + ' y ' + arr.at(-1) : arr[0])
  const partes = [hizo.length > 0 && `${junta(hizo)} en este inventario`, cerro && 'lo cerraste tú'].filter(Boolean)
  return {
    conto, reconto, digito, cerro,
    puedeCerrar: !conto && !reconto,
    motivoCierre: conto || reconto ? `${conto && reconto ? 'Contaste y recontaste' : conto ? 'Contaste' : 'Recontaste'} en este inventario: lo cierra otra persona.` : '',
    puedeAutorizar: !hizo.length,
    motivoAutorizar: hizo.length ? `No puedes autorizar: ${junta(hizo)} en este inventario.` : '',
    puedeRevisar: !hizo.length && !cerro,
    motivoRevisar: partes.length ? `No puedes revisar: ${partes.join(' y ')}. Lo revisa otro administrador.` : '',
  }
}

// ── Revisión posterior al cierre (C4) ──────────────────────────────────
export const REVISION = {
  PENDIENTE: { l: 'En revisión', c: '#B25E09' }, RESPALDO: { l: 'Falta respaldo', c: '#B25E09' }, VENCIDA: { l: 'Revisión vencida', c: '#B42318' },
  CONFORME: { l: 'Revisado', c: '#1E7A44' }, AUDITORIA: { l: 'Revisado, con auditoría', c: '#6941C6' },
}
export const revisionDe = inv => leerToma(inv?.toma).revision || null
/** Estado visible de la revisión; null si el inventario no la necesita. VENCIDA se calcula con la fecha. */
export function estadoRevision(inv, hoy) {
  const r = revisionDe(inv)
  if (!r || !REVISION[r.estado]) return null
  if ((r.estado === 'PENDIENTE' || r.estado === 'RESPALDO') && r.vence && hoy > r.vence) return 'VENCIDA'
  return r.estado
}
export const revisionAbierta = inv => ['PENDIENTE', 'RESPALDO'].includes(revisionDe(inv)?.estado)

/** Revisión nueva al cerrar. vence = 2 días hábiles después del cierre. */
export const nuevaRevision = (ev, { vence, por, at }) => ({ estado: 'PENDIENTE', razones: ev.revision.razones, vence, at, por, eventos: [] })

/** Decisión del revisor o respuesta del jefe: devuelve la revisión nueva, sin tocar la anterior. */
export function registrarEvento(rev, { tipo, por, at, texto = '', inventario = null, skus = null }) {
  const estado = { CONFORME: 'CONFORME', PEDIR_RESPALDO: 'RESPALDO', RESPUESTA: 'PENDIENTE', AUDITORIA: 'AUDITORIA' }[tipo]
  if (!estado) throw new Error('Decisión no válida.')
  if (!rev || !['PENDIENTE', 'RESPALDO'].includes(rev.estado)) throw new Error('La revisión ya está cerrada.')
  if (tipo === 'PEDIR_RESPALDO' && String(texto).trim().length < 10) throw new Error('Escribe qué respaldo falta (al menos 10 caracteres).')
  if (tipo === 'RESPUESTA' && String(texto).trim().length < 5) throw new Error('Escribe la respuesta.')
  return { ...rev, estado, ...(tipo === 'CONFORME' || tipo === 'AUDITORIA' ? { revisado_por: por, revisado_at: at } : {}), ...(inventario ? { auditoria: inventario } : {}),
    eventos: [...(rev.eventos || []), { tipo, por, at, texto: String(texto).trim(), ...(inventario ? { inventario } : {}), ...(skus ? { skus } : {}) }] }
}
