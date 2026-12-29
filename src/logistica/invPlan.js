// ═══════════════════════════════════════════════════════════════════
// invPlan.js — Plan de inventarios por fecha exacta (F12) y su cumplimiento (F13)
// Outlet de Puertas · Módulo Logística
//
// La tabla log_plan_inventarios guarda una fila por categoría. Aquí se agrupan en
// conteos (fecha + bodega + tipo) y se enlazan con el documento que los cumplió:
// el que se creó desde el calendario o, si no, uno de la misma bodega con alguna
// de sus categorías entre 1 día antes y 7 después (el jueves es el respaldo).
// Funciones puras (pruebas/invPlan.test.js).
// ═══════════════════════════════════════════════════════════════════
import { tipoConteo } from './invAlcance.js'
import { fechaInventario } from './invEri.js'

export const TIPOS_PLAN = { CICLICO: 'Cíclico', GENERAL: 'General', MUESTRA: 'Muestra al azar', RECONTEO: 'Recontar lo que más falla' }
const iso = f => String(f || '').slice(0, 10)
const may = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim()
export const sumarDias = (f, n) => { const d = new Date(iso(f) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/** Filas del plan → conteos: [{clave, fecha, sucursal, tipo, categorias, filas, responsable, horario, nota, inventario_id}]. */
export function agruparPlan(filas = []) {
  const m = new Map()
  for (const p of filas || []) {
    const fecha = iso(p.fecha_inicio); if (!fecha || p.estado === 'anulado') continue
    const tipo = p.tipo || 'CICLICO', k = `${fecha}|${p.sucursal_codigo}|${tipo}`
    const x = m.get(k) || { clave: k, fecha, sucursal: p.sucursal_codigo, tipo, categorias: [], filas: [], responsable: '', horario: '', nota: '', inventario_id: null }
    if (p.categoria && !x.categorias.includes(p.categoria)) x.categorias.push(p.categoria)
    x.filas.push(p); x.responsable ||= p.responsable || ''; x.horario ||= p.horario || ''; x.nota ||= p.justificacion || ''; x.inventario_id ||= p.inventario_id || null
    m.set(k, x)
  }
  return [...m.values()].sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.sucursal < b.sucursal ? -1 : 1))
}

const catsDe = i => (Array.isArray(i.categorias_asignadas) && i.categorias_asignadas.length ? i.categorias_asignadas : [i.categoria_asignada]).filter(Boolean).map(may)
/** Enlaza cada conteo planificado con su documento. Un documento cumple un solo conteo: el más cercano. */
export function enlazar(eventos = [], inventarios = []) {
  const vivos = inventarios.filter(i => i.estado !== 'ANULADO' && !i.es_prueba && !i.es_historico), usados = new Set()
  const porId = Object.fromEntries(vivos.map(i => [i.id, i]))
  const out = eventos.map(e => { const d = e.inventario_id && porId[e.inventario_id]; if (d) usados.add(d.id); return { ...e, doc: d || null } })
  const pares = []
  out.forEach((e, n) => { if (e.doc) return
    for (const i of vivos) {
      if (usados.has(i.id) || i.sucursal_codigo !== e.sucursal) continue
      const f = iso(i.fecha_planificada) || fechaInventario(i), dist = Math.round((new Date(f) - new Date(e.fecha)) / 864e5)
      if (dist < -1 || dist > 7) continue
      const t = tipoConteo(i)
      if (e.tipo === 'GENERAL' ? t !== 'GENERAL' : t === 'GENERAL') continue
      if (e.tipo === 'MUESTRA' ? t !== 'PARCIAL' : e.tipo === 'CICLICO' && (t === 'PARCIAL' || !e.categorias.some(c => catsDe(i).includes(may(c))))) continue
      pares.push({ n, i, dist: Math.abs(dist) })
    } })
  pares.sort((a, b) => a.dist - b.dist).forEach(({ n, i }) => { if (!out[n].doc && !usados.has(i.id)) { out[n].doc = i; usados.add(i.id) } })
  return { eventos: out, fueraDePlan: vivos.filter(i => !usados.has(i.id)) }
}

export const ESTADO_PLAN = { HECHO: { l: 'Hecho', c: '#1E7A44' }, TARDE: { l: 'Hecho con atraso', c: '#B25E09' }, EN_CURSO: { l: 'En curso', c: '#6941C6' }, PENDIENTE: { l: 'Planificado', c: '#175CD3' }, VENCIDO: { l: 'No se hizo', c: '#B42318' } }
/** Estado de un conteo planificado. Con 1 día de holgura: si el miércoles no se pudo, el jueves vale. */
export function estadoEvento(e, hoy) {
  if (e.doc?.estado === 'CERRADO') return fechaInventario(e.doc) > sumarDias(e.fecha, 1) ? 'TARDE' : 'HECHO'
  if (e.doc && !['BORRADOR', 'PRE_INVENTARIO'].includes(e.doc.estado)) return 'EN_CURSO'
  return hoy > sumarDias(e.fecha, 1) ? 'VENCIDO' : 'PENDIENTE'
}
/** Cumplimiento entre dos fechas: solo cuentan los que ya debían estar hechos. */
export function cumplimiento(eventos = [], hoy, { desde = '0000', hasta = '9999' } = {}) {
  const r = { total: 0, exigibles: 0, hechos: 0, tarde: 0, vencidos: 0 }
  for (const e of eventos) {
    if (e.fecha < desde || e.fecha > hasta) continue
    const s = estadoEvento(e, hoy); r.total++
    if (s === 'HECHO') { r.exigibles++; r.hechos++ } else if (s === 'TARDE') { r.exigibles++; r.tarde++ } else if (s === 'VENCIDO') { r.exigibles++; r.vencidos++ }
  }
  return { ...r, pct: r.exigibles ? Math.round(r.hechos / r.exigibles * 100) : null }
}

/** Semanas de un mes para dibujarlo, de lunes a domingo: [[{f, mes}]]. */
export function semanasMes(anio, mes) {
  const uno = new Date(Date.UTC(anio, mes, 1, 12)), ini = new Date(uno); ini.setUTCDate(1 - ((uno.getUTCDay() + 6) % 7))
  const out = []
  for (let s = 0; s < 6; s++) {
    const fila = []
    for (let d = 0; d < 7; d++) { const x = new Date(ini); x.setUTCDate(ini.getUTCDate() + s * 7 + d); fila.push({ f: x.toISOString().slice(0, 10), mes: x.getUTCMonth() === mes }) }
    if (fila.some(c => c.mes)) out.push(fila)
  }
  return out
}

/**
 * Propuesta de fechas para las categorías que faltan: las 4 de más valor, una por
 * fecha; el resto, de a dos. fechas: los días de conteo disponibles, en orden.
 */
export function proponerPlan({ productos = [], yaPlanificadas = [], fechas = [] }) {
  const v = new Map(), ya = new Set(yaPlanificadas.map(may))
  for (const p of productos) { const c = String(p.tipo_producto || '').trim(); if (c) v.set(c, (v.get(c) || 0) + (Number(p.stock_actual) || 0) * (Number(p.precio_costo) || 0)) }
  const total = [...v.values()].reduce((s, x) => s + x, 0)
  const cats = [...v].filter(([c, x]) => x > 0 && !ya.has(may(c))).sort((a, b) => b[1] - a[1]).map(([categoria, valor], i) => ({ categoria, valor: Math.round(valor), pct: total ? Math.round(valor / total * 1000) / 10 : 0, orden: i + 1 }))
  const grandes = cats.splice(0, 4), out = []
  fechas.forEach((fecha, i) => { if (grandes[i]) out.push({ fecha, ...grandes[i] }); cats.splice(0, 2).forEach(c => out.push({ fecha, ...c })) })
  return { filas: out, sinFecha: cats.length }
}
/** Miércoles (o el día que se pida, 1 = lunes) entre dos fechas. */
export function diasDeConteo(desde, hasta, diaSemana = 3) {
  const out = []
  for (let f = iso(desde); f <= hasta; f = sumarDias(f, 1)) if (new Date(f + 'T12:00:00Z').getUTCDay() === diaSemana) out.push(f)
  return out
}
