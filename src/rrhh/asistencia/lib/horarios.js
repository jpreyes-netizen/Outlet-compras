// src/rrhh/asistencia/lib/horarios.js
// ═══════════════════════════════════════════════════════════════════════════
// HORARIO OFICIAL POR SUCURSAL Y DÍA (22-12-2026, pedido de la Dirección de Operaciones)
// Se guarda en asis_turno_reglas. La vista v_asis_horario_efectivo aplica la regla
// más nueva que rija ese día, así que un cambio es una fila nueva y las anteriores
// quedan como historial. Sin regla, rige el turno de Workera de cada persona.
// Funciones puras (pruebas/horarios.test.js).
// ═══════════════════════════════════════════════════════════════════════════
export const DIAS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [7, 'Dom']]
const hm = t => String(t || '').slice(0, 5)
const iso = f => String(f || '').slice(0, 10)
/** Día de la semana de una fecha: 1 = lunes … 7 = domingo. */
export const diaDe = f => ((new Date(iso(f) + 'T12:00:00Z').getUTCDay() + 6) % 7) + 1
export const sumarDias = (f, n) => { const d = new Date(iso(f) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
/** Colación que descuenta el control de asistencia: 1 hora en turnos de más de 6 horas. */
export const colacionMin = (entrada, salida) => (minutos(salida) - minutos(entrada) > 360 ? 60 : 0)
export const minutos = t => { const [h, m] = hm(t).split(':').map(Number); return h * 60 + (m || 0) }

/** La regla que rige en una sucursal un día de la semana, a cierta fecha. Misma prioridad que la base. */
export function reglaVigente(reglas = [], sucursal, dia, fecha) {
  const f = iso(fecha)
  return reglas.filter(r => r.activo !== false && (r.sucursales || []).includes(sucursal) && (r.dias || []).map(Number).includes(dia) && iso(r.vigente_desde) <= f && (!r.vigente_hasta || iso(r.vigente_hasta) >= f))
    .sort((a, b) => (iso(a.vigente_desde) < iso(b.vigente_desde) ? 1 : iso(a.vigente_desde) > iso(b.vigente_desde) ? -1 : b.id - a.id))[0] || null
}

const turno = r => (r?.entrada_esperada && r?.salida_esperada ? `${String(r.entrada_esperada).slice(11, 16)}–${String(r.salida_esperada).slice(11, 16)}` : null)
const masFrecuente = m => [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] || null
const sumar = (m, k, v) => { const x = m.get(k) || new Map(); x.set(v, (x.get(v) || 0) + 1); m.set(k, x) }

/** Turno más repetido de Workera por sucursal y día: Map 'suc|dia' → {t: '09:00–18:30', n: personas que lo tienen}. */
export function turnoHabitual(filas = []) {
  const m = new Map(), quienes = new Map()
  for (const r of filas) {
    const t = turno(r); if (!t || !r.sucursal_id) continue
    const k = `${r.sucursal_id}|${diaDe(r.fecha)}`; sumar(m, k, t)
    const q = quienes.get(k + t) || new Set(); q.add(r.cod_contaline); quienes.set(k + t, q)
  }
  return new Map([...m].map(([k, v]) => { const t = masFrecuente(v); return [k, { t, n: quienes.get(k + t).size }] }))
}
/**
 * Quienes hoy tienen en Workera un turno distinto al nuevo y al del resto de su sucursal, en
 * los días elegidos: [{cod, turno}]. Son los que conviene decidir si se dejan fuera del cambio.
 */
export function conOtroTurno(filas = [], { sucursales = [], dias = [], entrada, salida } = {}) {
  const nuevo = `${hm(entrada)}–${hm(salida)}`, comun = turnoHabitual(filas), m = new Map()
  for (const r of filas) {
    const t = turno(r), d = diaDe(r.fecha); if (!t || !r.cod_contaline || !sucursales.includes(r.sucursal_id) || !dias.includes(d)) continue
    const x = m.get(r.cod_contaline) || { n: 0, raros: new Map(), nr: 0 }; x.n++
    if (t !== nuevo && t !== comun.get(`${r.sucursal_id}|${d}`)?.t) { x.nr++; x.raros.set(t, (x.raros.get(t) || 0) + 1) }
    m.set(r.cod_contaline, x)
  }
  return [...m].filter(([, x]) => x.nr > x.n / 2).map(([cod, x]) => ({ cod, turno: masFrecuente(x.raros) }))
}
/** Primer problema del formulario, o null. No deja cambiar días de hace más de un mes. */
export function problemaHorario({ sucursales = [], dias = [], entrada, salida, desde } = {}, hoy) {
  if (!sucursales.length) return 'Elige al menos una sucursal.'
  if (!dias.length) return 'Elige al menos un día.'
  if (!hm(entrada) || !hm(salida)) return 'Falta la hora de entrada o de salida.'
  if (minutos(salida) <= minutos(entrada)) return 'La salida debe ser después de la entrada.'
  if (!desde) return 'Falta la fecha desde la que rige.'
  if (iso(desde) < sumarDias(hoy, -31)) return 'No se puede cambiar un horario con más de un mes hacia atrás.'
  return null
}
/** "Lun a Jue", "Sáb", "Lun, Mié y Vie". */
export function textoDias(dias = []) {
  const d = [...new Set(dias.map(Number))].sort((a, b) => a - b), n = Object.fromEntries(DIAS)
  if (!d.length) return '—'
  if (d.length > 2 && d.at(-1) - d[0] === d.length - 1) return `${n[d[0]]} a ${n[d.at(-1)]}`
  return d.length === 1 ? n[d[0]] : d.slice(0, -1).map(x => n[x]).join(', ') + ' y ' + n[d.at(-1)]
}
