// ═══════════════════════════════════════════════════════════════════
// invFecha.js — Fechas y horas en horario de Chile (America/Santiago)
//
// Antes las fechas salían de toISOString() (UTC): desde las 21:00 el ERP
// guardaba el día siguiente (INV-2026-LA-004 se contó el 16-12 a las 21:09 y
// quedó con fecha 17-12). Funciones puras.
// ═══════════════════════════════════════════════════════════════════
export const TZ_CL = 'America/Santiago'
const aFecha = d => (d instanceof Date ? d : new Date(d))

/** Fecha del día en Chile: '2026-12-22'. */
export const hoyCL = (d = new Date()) => aFecha(d).toLocaleDateString('en-CA', { timeZone: TZ_CL })

/** Hora en Chile con 24 horas: '21:09'. */
export const horaCL = (d = new Date()) =>
  aFecha(d).toLocaleTimeString('en-GB', { timeZone: TZ_CL, hour: '2-digit', minute: '2-digit', hour12: false })

/** '2026-12-22' → '22-12-2026'. Acepta también una marca de tiempo. */
export const fechaCL = v => {
  if (!v) return '—'
  const s = String(v)
  const f = /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : (Number.isNaN(aFecha(v).getTime()) ? '' : hoyCL(v))
  return f ? f.split('-').reverse().join('-') : '—'
}

/** Marca de tiempo → '22-12-2026 21:09' en horario de Chile. */
export const fechaHoraCL = v => (!v || Number.isNaN(aFecha(v).getTime()) ? '—' : `${fechaCL(hoyCL(v))} ${horaCL(v)}`)

/**
 * Fecha en que se hizo el conteo que se cierra ahora. Un conteo nocturno que
 * se cierra pasada la medianoche (hasta las 06:00) es del día anterior.
 */
export const fechaDeConteo = (ahora = new Date()) =>
  (Number(horaCL(ahora).slice(0, 2)) < 6 ? hoyCL(new Date(aFecha(ahora).getTime() - 6 * 3600000)) : hoyCL(ahora))

/**
 * Día en que se contó: el del último conteo digitado, y no el del cierre. Un
 * documento contado el 22 y cerrado el 23 en la mañana es del 22. Sin conteos
 * digitados se usa la hora del cierre.
 */
export const fechaEjecucion = (lineas = [], ahora = new Date()) => {
  let max = 0
  for (const d of lineas || []) for (const v of [d?.contador1_at, d?.contador2_at]) {
    const t = v ? new Date(v).getTime() : NaN
    if (t > max) max = t
  }
  return fechaDeConteo(max ? new Date(max) : ahora)
}

/** Entrada del historial del documento con usuario, fecha y hora de Chile. */
export const entradaHistorial = (estado, usuario, extra = {}) => {
  const t = new Date()
  return { estado, usuario, fecha: hoyCL(t), hora: horaCL(t), timestamp: t.toISOString(), ...extra }
}

/** Fecha y hora con que se muestra una entrada del historial (las antiguas guardaron la fecha UTC). */
export const cuandoHistorial = h => (h?.timestamp ? fechaHoraCL(h.timestamp) : [fechaCL(h?.fecha), h?.hora].filter(x => x && x !== '—').join(' '))
