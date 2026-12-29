// ═══════════════════════════════════════════════════════════════════════════
// bitacoraDias.js — Una sola lectura de los días de bitácora
// Outlet de Puertas · Módulo Logística
//
// Bitácora › Día, Bitácora › Cumplimiento y Panel de control leen la misma vista
// (v_log_bit_cumplimiento) y la explican con estas funciones: qué días cuentan,
// en qué estado quedó cada uno, por qué, y qué lleva el Excel de respaldo.
//
// Reglas (Director de Operaciones, 29-12-2026), desde el 01-12-2026:
//   · cuenta el día en que la bodega opera según la planificación de turnos
//   · un borrador no es una bitácora enviada en ninguna pantalla
//   · plazo: 12:00 del día de operación siguiente (tabla log_bit_plazos)
//   · un día justificado se excluye o cuenta como enviado fuera de plazo
//
// SQL: supabase/sql/2026-12-29_logistica_bitacora_calendario.sql
// Sin ese SQL aplicado la vista no trae fuente_dia: tieneReglasNuevas() lo dice y
// las pantallas muestran lo de siempre, sin los botones nuevos.
// ═══════════════════════════════════════════════════════════════════════════

export const NOMBRE_BODEGA = { cd_mp: 'CD Maipú', lg: 'La Granja', mp: 'Tienda Maipú', la: 'Los Ángeles' }
export const nomBodega = c => NOMBRE_BODEGA[c] || c || '—'

export const MIN_COMENTARIO = 10

// Motivos de justificación y los resultados que admite cada uno (la base valida lo mismo)
export const TIPOS_JUSTIFICACION = [
  { k: 'BLOQUEO_SISTEMA', l: 'Bloqueo del sistema', res: ['EXCLUIR', 'FUERA_DE_PLAZO'],
    ayuda: 'El ERP no dejó crear o enviar la bitácora.' },
  { k: 'SIN_OPERACION', l: 'Día sin operación no cargado', res: ['EXCLUIR'], todas: true,
    ayuda: 'La bodega no abrió y la planificación no lo tenía. También corre el plazo del día anterior.' },
  { k: 'AUSENCIA_SIN_SUBROGANTE', l: 'Ausencia del responsable sin subrogante', res: ['FUERA_DE_PLAZO'],
    ayuda: 'El día sigue siendo de la sucursal: cuenta como enviado fuera de plazo.' },
  { k: 'OTRO', l: 'Otro', res: ['EXCLUIR', 'FUERA_DE_PLAZO'], ayuda: 'Explícalo en el comentario.' },
]
export const RESULTADOS = {
  EXCLUIR: { l: 'Excluir del indicador', hecho: 'Excluido del indicador', d: 'El día deja de ser obligatorio.' },
  FUERA_DE_PLAZO: { l: 'Contar como enviada fuera de plazo', hecho: 'Cuenta como enviada fuera de plazo', d: 'El día sigue contando, como tarde.' },
}

export const ENVIADAS = ['ENVIADO', 'VALIDADO', 'OBSERVADO']
export const fueEnviada = r => ENVIADAS.includes(r?.estado)
export const tieneReglasNuevas = r => !!r && Object.prototype.hasOwnProperty.call(r, 'fuente_dia')

const DIA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
const DIA_LARGO = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const dow = f => new Date(`${f}T12:00:00Z`).getUTCDay()
/** '2026-12-28' → 'lun 28-12' (o 'lunes 28-12' con largo) */
export const fDia = (f, largo = false) => {
  if (!f) return ''
  const s = String(f).slice(0, 10)
  return `${(largo ? DIA_LARGO : DIA)[dow(s)]} ${s.slice(8, 10)}-${s.slice(5, 7)}`
}
/** Fecha y hora que la vista ya entrega en hora de Chile: '2026-12-28T12:00:00' → '28-12 12:00' */
export const fHoraLocal = t => {
  if (!t) return ''
  const s = String(t).replace(' ', 'T')
  return `${s.slice(8, 10)}-${s.slice(5, 7)} ${s.slice(11, 16)}`
}
/** '2026-12-28T12:00:00' → 'lunes 28-12 a las 12:00' */
export const fPlazo = t => t ? `${fDia(String(t).slice(0, 10), true)} a las ${String(t).replace(' ', 'T').slice(11, 16)}` : ''
/** Instante UTC → 'dd-mm-aaaa hh:mm' en hora de Chile */
export const fInstante = ts => {
  if (!ts) return ''
  const d = new Date(ts)
  if (isNaN(d)) return ''
  const p = Object.fromEntries(new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit',
    year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]))
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}`
}

/** ¿El día entra en el indicador? (obligatorio y con el plazo vencido) */
export const diaMedido = r => !!r?.obligatorio && r.estado_registro !== 'EN_PLAZO'

/**
 * Cómo se lee un día.
 * @returns {{ texto:string, corto:string, tono:'ok'|'warn'|'bad'|'neutro', cuenta:'Sí'|'No'|'Aún no' }}
 */
export function estadoDia(r) {
  if (!r) return { texto: 'Sin registro', corto: '', tono: 'neutro', cuenta: 'No' }
  const reg = r.regularizada ? ' · Regularizada' : ''
  const cuenta = diaMedido(r) ? 'Sí' : r.obligatorio ? 'Aún no' : 'No'
  switch (r.estado_registro) {
    case 'NO_OPERATIVO': return { texto: `No operativo · ${r.motivo_dia || 'sin operación'}`, corto: 'No opera', tono: 'neutro', cuenta }
    case 'EXCUSADO':     return { texto: `Excluido · ${r.justificacion_motivo || r.excepcion || 'justificado'}${reg}`, corto: 'Excluido', tono: 'neutro', cuenta }
    case 'A_TIEMPO':     return { texto: 'Enviada a tiempo', corto: 'A tiempo', tono: 'ok', cuenta }
    case 'TARDIO':       return fueEnviada(r)
      ? { texto: `Enviada fuera de plazo${reg}`, corto: 'Tarde', tono: 'warn', cuenta }
      : { texto: `Cuenta como fuera de plazo · ${r.justificacion_motivo || 'justificado'}`, corto: 'Tarde', tono: 'warn', cuenta }
    case 'EN_PLAZO':     return { texto: r.estado === 'BORRADOR' ? 'Borrador, todavía en plazo' : 'En plazo', corto: r.estado === 'BORRADOR' ? 'Borrador' : 'En plazo', tono: 'neutro', cuenta }
    case 'SIN_ENVIAR':   return { texto: 'Borrador (no cuenta)', corto: 'Borrador', tono: 'bad', cuenta }
    case 'FALTANTE':     return { texto: 'Sin bitácora', corto: 'Falta', tono: 'bad', cuenta }
    default:             return { texto: r.estado_registro || '—', corto: '', tono: 'neutro', cuenta }
  }
}

/** Tipo de validación: Automática, Manual, Pendiente o vacío si no se envió */
export const validacionDia = r => !fueEnviada(r) ? '' : r.estado === 'VALIDADO' ? (r.validacion_auto ? 'Automática' : 'Manual')
  : r.estado === 'OBSERVADO' ? 'Observada' : 'Pendiente'

/** Por qué el día no cuenta o cuenta distinto, con quién lo decidió */
export function motivoDia(r) {
  if (r?.justificacion_motivo) {
    const quien = [r.justificado_por, r.justificado_at ? fInstante(r.justificado_at) : ''].filter(Boolean).join(', ')
    return `${r.justificacion_motivo}: ${r.justificacion_comentario || 'sin comentario'}${quien ? ` (${quien})` : ''}`
  }
  if (r?.estado_registro === 'NO_OPERATIVO') return r.motivo_dia || ''
  return r?.excepcion || ''
}

/** De dónde sale que el día cuente o no: «Planificador · 8 en turno», «Calendario», … */
export const fuenteDia = r => !r?.fuente_dia ? '' : r.fuente_dia === 'Planificador' && r.es_dia_habil && r.personas_turno > 0
  ? `Planificador · ${r.personas_turno} en turno` : r.fuente_dia

/** Con qué regla se midió un grupo de días: 'anterior' (lunes a sábado, 09:00), 'actual' o null si la base no lo dice */
export const reglaBitacora = rows => !rows?.length || !tieneReglasNuevas(rows[0]) ? null
  : rows.some(r => /regla anterior/.test(r.fuente_dia || '')) ? 'anterior' : 'actual'

/** ¿Se puede justificar? Días vencidos que no llegaron a tiempo y sin justificación vigente. */
export const sePuedeJustificar = r => tieneReglasNuevas(r) && !r.justificacion_id && !!r.obligatorio
  && ['FALTANTE', 'SIN_ENVIAR', 'TARDIO'].includes(r.estado_registro)

/**
 * Filas y columnas de «Registros que respaldan el dato». Las usan el Panel de control y
 * Bitácora › Cumplimiento, así el Excel es el mismo salga de donde salga.
 */
export function filasBitacora(rows, nombre = nomBodega) {
  return (rows || []).map(r => {
    const e = estadoDia(r)
    return {
      id: `${r.sucursal_codigo}-${r.fecha}`, fecha: r.fecha, dia: DIA[dow(String(r.fecha).slice(0, 10))], suc: nombre(r.sucursal_codigo),
      est: e.texto, tono: e.tono, cuenta: e.cuenta,
      envio: fueEnviada(r) ? fHoraLocal(r.enviado_local) : '', plazo: r.estado_registro === 'NO_OPERATIVO' ? '' : fHoraLocal(r.plazo_local),
      por: fueEnviada(r) ? (r.enviado_por_nombre || r.responsable_nombre || '') : '',
      val: validacionDia(r), valPor: r.estado === 'VALIDADO' && !r.validacion_auto ? (r.validado_nombre || '') : r.validacion_auto ? 'Sistema' : '',
      motivo: motivoDia(r), fuente: fuenteDia(r), pend: r.pend_personas || '', origen: r,
    }
  })
}
export const COLS_BITACORA = [
  { key: 'fecha', label: 'Día', width: 92, fecha: true },
  { key: 'dia', label: 'Semana', width: 104 },
  { key: 'suc', label: 'Bodega', width: 116 },
  { key: 'est', label: 'Estado frente al plazo', width: 230 },
  { key: 'cuenta', label: 'Se mide', width: 90 },
  { key: 'envio', label: 'Hora de envío', width: 112 },
  { key: 'plazo', label: 'Plazo', width: 96 },
  { key: 'por', label: 'Enviado por', width: 140 },
  { key: 'val', label: 'Validación', width: 112 },
  { key: 'valPor', label: 'Validado por', width: 130 },
  { key: 'motivo', label: 'Motivo de exclusión o justificación', width: 280 },
  { key: 'fuente', label: 'Fuente del día', width: 170 },
  { key: 'pend', label: 'Por resolver en Personas', width: 240 },
]

/** Resumen por bodega de un período. Las cifras son las mismas del Panel de control. */
export function resumenBodega(rows) {
  const medidos = (rows || []).filter(diaMedido)
  const env = medidos.filter(fueEnviada)
  const conPct = env.filter(r => r.cumplimiento_pct != null)
  const cuenta = f => medidos.filter(f).length
  const aTiempo = cuenta(r => r.estado_registro === 'A_TIEMPO')
  return {
    dias: medidos.length, aTiempo, enviadas: env.length,
    tarde: cuenta(r => r.estado_registro === 'TARDIO'),
    borrador: cuenta(r => r.estado_registro === 'SIN_ENVIAR'),
    faltan: cuenta(r => r.estado_registro === 'FALTANTE'),
    noCuentan: (rows || []).filter(r => !r.obligatorio && ['NO_OPERATIVO', 'EXCUSADO'].includes(r.estado_registro)).length,
    inc: env.reduce((s, r) => s + (r.parciales || 0) + (r.no_realizadas || 0), 0),
    pctTiempo: medidos.length ? Math.round(1000 * aTiempo / medidos.length) / 10 : null,
    pct: conPct.length ? Math.round(conPct.reduce((s, r) => s + Number(r.cumplimiento_pct), 0) / conPct.length) : null,
  }
}

// Si el SQL todavía no está aplicado, la función no existe: se dice así y no con el error técnico
const SIN_SQL = /Could not find the function|PGRST202|does not exist|schema cache/i
export const errorBase = (error, porDefecto = 'No se pudo guardar.') => {
  const m = String(error?.message || error || '').trim()
  if (SIN_SQL.test(m)) return 'Falta aplicar en la base la actualización de la bitácora (SQL del 29-12-2026). Avisa a soporte.'
  return m || porDefecto
}
