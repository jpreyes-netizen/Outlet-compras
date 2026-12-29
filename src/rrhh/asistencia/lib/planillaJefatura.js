// src/rrhh/asistencia/lib/planillaJefatura.js
// ═══════════════════════════════════════════════════════════════════════════
// PLANILLA DE VALIDACIÓN PARA JEFATURAS (01-12-2026)
// Gestión de Personas emite a cada jefatura lo que tiene por decidir en
// asistencia (horas extra al salir, llegada anticipada, fuera de turno y
// ausencias). La jefatura la llena en Excel (o decide en el ERP) y la planilla
// devuelta se importa con fn_asis_planilla_importar.
//
// · La foto de la planilla la congela la BD: fn_asis_planilla_emitir devuelve
//   { folio, corte, unidad, destinatario, emitida_por, items } y con eso se
//   arman el Excel y el PDF. Este módulo no consulta la base.
// · Cada fila lleva su ID (SAL-125-20261130 = tipo-trabajador-fecha): es la
//   clave con que se importa. La hoja va protegida (sin clave) para que solo se
//   editen Decisión, Min. a pagar y Justificación.
// · Las etiquetas de decisión de la lista desplegable se traducen a los códigos
//   de la BD en leerPlanilla(); si alguien escribe otra cosa, se informa al
//   importar ("Decisión no reconocida").
// ═══════════════════════════════════════════════════════════════════════════
import * as XLSX from 'xlsx'
import jsPDF from 'jspdf'
import 'jspdf-autotable'
import { xlsxBlob, descargarXLSX, serialFecha } from './xlsxEstilo'

export const VERSION_PLANILLA = 'planilla-v1'

// Tipos de pendiente (mismo código que la BD: t = sal | ent | ft | aus)
export const TIPOS = {
  sal: { l: 'Horas extra al salir', corto: 'HE al salir', pref: 'SAL', minJust: 15 },
  ent: { l: 'Llegada anticipada', corto: 'Llegada antic.', pref: 'ENT', minJust: 15 },
  ft:  { l: 'Fuera de turno', corto: 'Fuera de turno', pref: 'FT', minJust: 0 },
  aus: { l: 'Ausencia', corto: 'Ausencia', pref: 'AUS', minJust: 10 },
}
const ORDEN_T = { ent: 0, sal: 1, ft: 2, aus: 3 }

// Opciones de la lista desplegable por tipo: [etiqueta, código en la BD]
export const DECISIONES = {
  sal: [['Autorizar', 'autorizada'], ['Rechazar', 'rechazada']],
  ent: [['Autorizar', 'autorizada'], ['No requerida', 'rechazada']],
  ft:  [['Pagar como horas extra', 'horas_extra'], ['Jornada normal', 'era_su_turno'], ['No corresponde', 'no_corresponde']],
  aus: [['Falta injustificada', 'falta_injustificada'], ['Licencia médica', 'licencia_medica'], ['Permiso con goce', 'permiso_con_goce'],
        ['Permiso sin goce', 'permiso_sin_goce'], ['Vacaciones', 'vacaciones'], ['Otro (justificada)', 'otro']],
}
// Variantes aceptadas al leer (sin tildes, minúsculas): etiqueta, código y participio
const SINONIMOS = {
  sal: { autorizar: 'autorizada', autorizada: 'autorizada', rechazar: 'rechazada', rechazada: 'rechazada' },
  ent: { autorizar: 'autorizada', autorizada: 'autorizada', 'no requerida': 'rechazada', rechazar: 'rechazada', rechazada: 'rechazada' },
  ft:  { 'pagar como horas extra': 'horas_extra', 'horas extra': 'horas_extra', horas_extra: 'horas_extra',
         'jornada normal': 'era_su_turno', era_su_turno: 'era_su_turno', 'era su turno': 'era_su_turno',
         'no corresponde': 'no_corresponde', no_corresponde: 'no_corresponde' },
  aus: { 'falta injustificada': 'falta_injustificada', 'ausencia injustificada': 'falta_injustificada', 'ausencia justificada': 'otro', 'licencia medica': 'licencia_medica', 'permiso con goce': 'permiso_con_goce',
         'permiso sin goce': 'permiso_sin_goce', vacaciones: 'vacaciones', otro: 'otro', 'otro (justificada)': 'otro' },
}
const CLAS_FT = { dia_adicional: 'día adicional a su turno', turno_no_cargado: 'sin turno cargado en Workera', marca_incompleta: 'marca incompleta' }
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
const RX_ID = /^(SAL|ENT|FT|AUS)-(\d{1,9})-(\d{8})$/
const RX_FOLIO = /\bPLA-\d{6}-[A-Z0-9]{1,10}-\d{2}\b/

const sinTilde = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const norm = s => sinTilde(s).toLowerCase().replace(/\s+/g, ' ').trim()
const fFecha = d => { if (!d) return ''; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}-${m}-${y}` }
const dowDe = f => DIAS[new Date(String(f).slice(0, 10) + 'T12:00:00Z').getUTCDay()]
const aMin = hhmm => { const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null }
const fMin = m => { if (m == null) return ''; const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`) : `${r} min` }
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e'])
// Nombres de Workera vienen en mayúsculas o mixtos: se muestran en formato nombre propio
export const nombreProp = s => String(s || '').toLowerCase().split(/\s+/).filter(Boolean)
  .map((w, i) => i > 0 && PARTICULAS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
const textoProp = s => s && s === s.toUpperCase() ? nombreProp(s) : (s || '')

export const idItem = it => `${TIPOS[it.t].pref}-${it.cod}-${String(it.fecha).slice(0, 10).replace(/-/g, '')}`
export const ordenarItems = items => [...items].sort((a, b) =>
  String(a.empleado).localeCompare(String(b.empleado)) || String(a.fecha).localeCompare(String(b.fecha)) || ORDEN_T[a.t] - ORDEN_T[b.t])

// Qué marcó ese día, en una línea (lo que la jefatura necesita para decidir)
// Un atraso de 30 min o más el mismo día de las horas extra se marca con OJO: el tiempo
// después del turno no descuenta la llegada tarde (art. 27: hasta 5 min no es atraso).
export function detalleItem(it) {
  const nomTurno = it.turno ? (/^turno/i.test(it.turno) ? it.turno : `Turno ${it.turno}`) : 'Turno'
  const turno = it.ent_esp && it.sal_esp ? `${nomTurno} ${it.ent_esp}–${it.sal_esp}` : nomTurno
  if (it.t === 'sal') {
    const atraso = aMin(it.ent_real) != null && aMin(it.ent_esp) != null ? aMin(it.ent_real) - aMin(it.ent_esp) : 0
    return `${turno} · salió ${it.sal_real || '—'}` +
      (atraso >= 30 ? ` · OJO: llegó ${it.ent_real} (${fMin(atraso)} tarde)` : atraso > 5 ? ` · llegó ${it.ent_real} (${fMin(atraso)} tarde)` : '') +
      (it.minutos > 120 ? ' · sobre 2 h (Art. 31)' : '')
  }
  if (it.t === 'ent') return `Llegó ${it.ent_real || '—'} · su turno empezaba ${it.ent_esp || '—'}${it.turno ? ` (${it.turno})` : ''}`
  if (it.t === 'ft') return `Sin turno · marcó ${it.ent_real || '—'} a ${it.sal_real || '—'} · ${CLAS_FT[it.clasificacion] || 'sin clasificar'}`
  return `${turno} · sin marcas · se justifica hasta el ${fFecha(it.plazo)}`
}

const nombreArchivoBase = em => {
  const slug = sinTilde(em.destinatario?.nombre || 'jefatura').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')
  return `planilla_asistencia_${slug}_${em.folio}`
}
export const nombreArchivo = (em, ext) => `${nombreArchivoBase(em)}.${ext}`

// Agrupa números de fila en rangos de una columna: [8,9,10,12] → 'J8:J10 J12'
function refsColumna(col, filas) {
  const xs = [...new Set(filas)].sort((a, b) => a - b), out = []
  for (let i = 0; i < xs.length; i++) {
    let j = i
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++
    out.push(xs[i] === xs[j] ? `${col}${xs[i]}` : `${col}${xs[i]}:${col}${xs[j]}`)
    i = j
  }
  return out.join(' ')
}

// ── Excel ────────────────────────────────────────────────────────────────────
const AZUL = '16213E', TINTA = '1C1C1E', GRIS = '6E6E73', AMARILLO = 'FFF4CE', ZEBRA = 'F5F6F8', AMBAR = 'B25E09', ROJO = 'B42318'
const st = {
  titulo: { b: true, sz: 13, color: 'FFFFFF', fill: AZUL, ind: 1 },
  banda:  { sz: 9.5, color: 'D9DEEA', fill: AZUL, ind: 1 },
  instr:  { sz: 9.5, color: '3A3A3C', wrap: true, v: 'top', ind: 1 },
  lab:    { b: true, sz: 9.5, color: AZUL, h: 'right', v: 'top' },
  general:{ sz: 10, fill: AMARILLO, bloq: false, wrap: true, v: 'top', borde: 'fino' },
  nota:   { i: true, sz: 8.5, color: GRIS, wrap: true, v: 'top' },
  resumen:{ b: true, sz: 10, color: AZUL, ind: 1 },
  cab:    { b: true, sz: 9.5, color: 'FFFFFF', fill: AZUL, h: 'center', wrap: true, borde: 'cab' },
  cabIn:  { b: true, sz: 9.5, color: TINTA, fill: 'F4D35E', h: 'center', wrap: true, borde: 'cab' },
  input:  { sz: 10, fill: AMARILLO, bloq: false, borde: 'fino', wrap: true, v: 'top' },
  inputN: { sz: 10, fill: AMARILLO, bloq: false, borde: 'fino', h: 'center', v: 'top', fmt: '0' },
  noAplica:{ sz: 10, color: 'A1A1A6', fill: 'EDEDF0', borde: 'fino', h: 'center', v: 'top' },
}
// Estilos de datos con y sin fondo alternado por persona (mismo objeto = mismo estilo)
const base = {
  id:    { sz: 8.5, color: GRIS, borde: 'fino', v: 'top' },
  txt:   { sz: 10, color: TINTA, borde: 'fino', v: 'top', wrap: true },
  nom:   { sz: 10, b: true, color: TINTA, borde: 'fino', v: 'top', wrap: true },
  fecha: { sz: 10, color: TINTA, borde: 'fino', v: 'top', h: 'center', fmt: 'dd-mm-yyyy' },
  cen:   { sz: 10, color: TINTA, borde: 'fino', v: 'top', h: 'center' },
  min:   { sz: 10, color: TINTA, borde: 'fino', v: 'top', h: 'right', fmt: '0" min"' },
  per:   { sz: 9.5, color: TINTA, borde: 'fino', v: 'top', h: 'center' },
  perA:  { sz: 9.5, b: true, color: AMBAR, borde: 'fino', v: 'top', h: 'center', wrap: true },
  alerta:{ sz: 10, color: ROJO, borde: 'fino', v: 'top', wrap: true },
  rev:   { sz: 9, i: true, color: GRIS, borde: 'fino', v: 'top', wrap: true },
}
const conZebra = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, { ...v, fill: ZEBRA }]))
const E = (k, z) => (z ? conZebra : base)[k]

// Fórmula de la columna Revisión: avisa en el mismo Excel qué le falta a la fila.
// $D$4 = justificación general (se usa cuando la fila no trae la suya).
function formulaRevision(t, r) {
  const J = `J${r}`, K = `K${r}`, H = `H${r}`
  const just = `LEN(TRIM(IF(L${r}<>"",L${r},$D$4)))`
  const minMal = `AND(${K}<>"",OR(NOT(ISNUMBER(${K})),${K}<1,${K}>${H}))`
  const lista = `{${DECISIONES[t].map(d => `"${d[0]}"`).join(',')}}`
  const enLista = cola => `IF(ISNA(MATCH(${J},${lista},0)),"Elige una opción de la lista",${cola})`
  if (t === 'sal') return `IF(${J}="","Por decidir",${enLista(`IF(${just}<15,"Falta justificación (mín. 15)","Lista")`)})`
  if (t === 'aus') return `IF(${J}="","Por decidir",${enLista(`IF(${just}<10,"Falta justificación (mín. 10)","Lista")`)})`
  if (t === 'ent') return `IF(${J}="","Por decidir",${enLista(`IF(AND(${J}="Autorizar",${minMal}),"Minutos: entre 1 y "&${H},IF(${just}<15,"Falta justificación (mín. 15)","Lista"))`)})`
  return `IF(${J}="","Por decidir",${enLista(`IF(AND(${J}="Pagar como horas extra",${minMal}),"Minutos: entre 1 y "&${H},` +
    `IF(AND(${J}="Pagar como horas extra",${K}="",OR(${H}="",${H}=0)),"Indica los minutos a pagar",` +
    `IF(AND(${J}="No corresponde",${just}<5),"Falta motivo (mín. 5)","Lista")))`)})`
}

export function hojasPlanilla(em, { muestra = false } = {}) {
  const items = ordenarItems(em.items || [])
  const sucs = new Set(items.map(i => i.sucursal).filter(Boolean))
  const varias = sucs.size > 1
  const dest = em.destinatario || {}, quien = em.emitida_por || {}
  const emitida = em.emitida_at ? new Date(em.emitida_at) : new Date()
  const d2 = n => String(n).padStart(2, '0')
  const fEmit = `${d2(emitida.getDate())}-${d2(emitida.getMonth() + 1)}-${emitida.getFullYear()} ${d2(emitida.getHours())}:${d2(emitida.getMinutes())}`
  const por = t => items.filter(i => i.t === t)
  const nAnt = items.filter(i => i.periodo === 'anterior').length
  const resumen = `${items.length} por decidir: ` + ['sal', 'ent', 'ft', 'aus'].filter(t => por(t).length)
    .map(t => `${por(t).length} ${por(t).length === 1 ? TIPOS[t].l.toLowerCase() : { sal: 'horas extra al salir', ent: 'llegadas anticipadas', ft: 'días fuera de turno', aus: 'ausencias' }[t]}`).join(' · ') +
    (nAnt ? ` · ${nAnt} de períodos ya pagados (si se autorizan, se pagan como ajuste)` : '')
  const devolver = quien.nombre ? `Devuélvela a ${quien.nombre}${quien.correo ? ` (${quien.correo})` : ''}.` : 'Devuélvela a Gestión de Personas.'

  const filas = [
    [{ v: `${muestra ? 'MUESTRA — ' : ''}Planilla de validación de asistencia · ${dest.nombre || ''}${em.unidad ? ` · ${em.unidad}` : ''}`, s: st.titulo }],
    [{ v: `Folio ${em.folio} · Pendientes hasta el ${fFecha(em.corte)} · Emitida el ${fEmit}${quien.nombre ? ` por ${quien.nombre}` : ''}` +
          (muestra ? ' · Archivo de muestra: no se puede importar' : ''), s: st.banda }],
    [{ v: 'Llena solo las celdas amarillas: Decisión (lista), Min. a pagar (solo llegada anticipada y fuera de turno; vacío = todo) y Justificación. ' +
          `La columna Revisión te avisa si a una fila le falta algo. ${devolver} También puedes decidir directo en el ERP ` +
          '(Gestión de Personas › Asistencia › Por validar): lo que ya esté decidido allá se respeta.', s: st.instr }],
    [{ v: 'Justificación general', s: st.lab }, null, null, { v: '', s: st.general }, ...Array(8).fill({ v: '', s: st.general }),
     { v: 'Opcional: se usa en las filas que no traen justificación propia.', s: st.nota }],
    [{ v: resumen, s: st.resumen }],
    [],
    [...['ID', 'Trabajador', varias ? 'Cargo · sucursal' : 'Cargo', 'Fecha', 'Día', 'Tipo', 'Qué marcó ese día', 'Detectado', 'Período']
        .map(v => ({ v, s: st.cab })),
     ...['Decisión', 'Min. a pagar', 'Justificación'].map(v => ({ v, s: st.cabIn })), { v: 'Revisión', s: st.cab }],
  ]
  const FILA0 = filas.length + 1   // primera fila de datos (1 = primera fila de Excel)
  const altos = { 0: 26, 1: 17, 2: 40, 3: 34, 4: 18, 6: 30 }
  const validaciones = [], porTipo = { sal: [], ent: [], ft: [], aus: [] }
  let zebra = false, ultimo = null
  items.forEach((it, i) => {
    const r = FILA0 + i
    if (it.empleado !== ultimo) { zebra = ultimo === null ? false : !zebra; ultimo = it.empleado }
    const primera = i === 0 || items[i - 1].empleado !== it.empleado
    const conMin = it.t === 'ent' || it.t === 'ft'
    const det = detalleItem(it)
    porTipo[it.t].push(r)
    if (conMin) {
      const max = it.minutos > 0 ? it.minutos : 1440
      validaciones.push({ ref: `K${r}`, entero: [1, max], titulo: 'Minutos a pagar',
        mensaje: it.t === 'ent' ? `Vacío = todo (${it.minutos} min). Si autorizas una parte, indica los minutos (se cuentan hacia el inicio del turno).`
          : `Vacío = lo trabajado${it.minutos ? ` (${it.minutos} min)` : ''}. O indica cuántos minutos se pagan.`,
        error: `Indica un número entero de minutos entre 1 y ${max}.` })
    }
    filas.push([
      { v: idItem(it), s: E('id', zebra) },
      { v: nombreProp(it.empleado), s: E(primera ? 'nom' : 'txt', zebra) },   // en cada fila: el filtro la necesita
      { v: textoProp(it.cargo) + (varias && it.sucursal ? ` · ${it.sucursal}` : ''), s: E('txt', zebra) },
      { v: serialFecha(it.fecha), s: E('fecha', zebra) },
      { v: dowDe(it.fecha), s: E('cen', zebra) },
      { v: TIPOS[it.t].l, s: E('txt', zebra) },
      { v: det, s: E(det.includes('OJO:') || det.includes('Art. 31') ? 'alerta' : 'txt', zebra) },
      it.minutos != null ? { v: it.minutos, s: E('min', zebra) } : { v: '', s: E('cen', zebra) },
      it.periodo === 'anterior' ? { v: 'Ya pagado · ajuste', s: E('perA', zebra) } : { v: 'Actual', s: E('per', zebra) },
      { v: '', s: st.input },
      conMin ? { v: '', s: st.inputN } : { v: '—', s: st.noAplica },
      { v: '', s: st.input },
      { v: 'Por decidir', f: formulaRevision(it.t, r), s: E('rev', zebra) },
    ])
    altos[r - 1] = 30
  })
  for (const t of Object.keys(porTipo)) if (porTipo[t].length) validaciones.push({
    ref: refsColumna('J', porTipo[t]), lista: DECISIONES[t].map(d => d[0]), titulo: TIPOS[t].l,
    mensaje: `Elige: ${DECISIONES[t].map(d => d[0]).join(' / ')}`, error: 'Elige una opción de la lista.' })
  const ultima = FILA0 + Math.max(items.length, 1) - 1

  const planilla = {
    nombre: 'Planilla', filas, altos, validaciones, proteger: true,
    anchos: [18, 30, 24, 11, 5.5, 18, 46, 11, 13, 22, 10, 46, 26],
    combinar: ['A1:M1', 'A2:M2', 'A3:M3', 'A4:C4', 'D4:L4', 'A5:M5'],
    congelar: { filas: FILA0 - 1, cols: 2 }, filtro: `A${FILA0 - 1}:M${ultima}`, repetir: [FILA0 - 1, FILA0 - 1], sinCuadricula: true,
  }

  const guia = {
    nombre: 'Cómo llenar', sinCuadricula: true, vertical: false,
    anchos: [24, 34, 70, 26],
    combinar: ['A1:D1', 'A2:D2', 'A3:D3', 'A4:D4', 'A5:D5', 'A6:D6', 'A14:D14', 'A18:D18', 'A19:D19', 'A20:D20', 'A21:D21'],
    altos: { 0: 26, 1: 30, 2: 30, 3: 42, 4: 30, 5: 30, 7: 20, 8: 34, 9: 46, 10: 58, 11: 46 },
    filas: [
      [{ v: 'Cómo llenar la planilla', s: st.titulo }],
      [{ v: `1. En la hoja Planilla, revisa cada fila: quién, qué día, qué marcó y cuánto tiempo se detectó (corte: ${fFecha(em.corte)}).`, s: st.instr }],
      [{ v: '2. Elige la decisión en la lista de la celda amarilla. Si autorizas solo una parte de una llegada anticipada o de un día fuera de turno, escribe los minutos en «Min. a pagar»; vacío = todo.', s: st.instr }],
      [{ v: '3. Escribe la justificación: es obligatoria y queda en el registro de la decisión (mínimo 15 caracteres en horas extra y llegadas anticipadas, 10 en ausencias y 5 si un día fuera de turno no corresponde). Si la misma razón sirve para varias filas, escríbela una vez en «Justificación general».', s: st.instr }],
      [{ v: `4. La columna «Revisión» te avisa si a una fila le falta algo. ${devolver} No le cambies el nombre al archivo ni las columnas grises: identifican cada registro.`, s: st.instr }],
      [{ v: 'También puedes decidir directo en el ERP (Gestión de Personas › Asistencia › Por validar). Lo que ya esté decidido en el ERP se respeta y esa fila se omite al cargar la planilla. Las filas sin decisión siguen pendientes.', s: st.instr }],
      [],
      ['Tipo', 'Decisiones posibles', 'Qué significa', 'Justificación'].map(v => ({ v, s: st.cab })),
      [{ v: 'Horas extra al salir', s: base.nom }, { v: 'Autorizar · Rechazar', s: base.txt },
       { v: 'Autorizar paga todo el tiempo detectado después del término del turno. Rechazar: no se paga.', s: base.txt }, { v: 'Obligatoria (mín. 15)', s: base.txt }],
      [{ v: 'Llegada anticipada', s: base.nom }, { v: 'Autorizar · No requerida', s: base.txt },
       { v: 'Autorizar paga el tiempo antes del inicio del turno (todo, o solo los minutos que indiques, contados hacia el inicio del turno). No requerida: llegó antes por decisión propia, no se paga.', s: base.txt }, { v: 'Obligatoria (mín. 15)', s: base.txt }],
      [{ v: 'Fuera de turno', s: base.nom }, { v: 'Pagar como horas extra · Jornada normal · No corresponde', s: base.txt },
       { v: 'Pagar: el tiempo trabajado (o los minutos que indiques) entra como horas extra del día. Jornada normal: era su día de trabajo y el turno no estaba cargado, sin pago extra. No corresponde: no se paga (por ejemplo, vino a un trámite personal).', s: base.txt }, { v: 'Mín. 5 si no corresponde', s: base.txt }],
      [{ v: 'Ausencia', s: base.nom }, { v: 'Falta injustificada · Licencia médica · Permiso con goce · Permiso sin goce · Vacaciones · Otro (justificada)', s: base.txt },
       { v: 'Clasifica el día con turno y sin marcas. Se justifica dentro del mes calendario; después del último día del mes queda como falta.', s: base.txt }, { v: 'Obligatoria (mín. 10)', s: base.txt }],
      [],
      [{ v: 'Ejemplo de filas llenas (solo referencia: no está en la planilla)', s: st.resumen }],
      [{ v: 'Tipo y decisión', s: st.cab }, { v: 'Min. a pagar', s: st.cabIn }, { v: 'Justificación', s: st.cabIn }, { v: 'Revisión', s: st.cab }],
      [{ v: 'Llegada anticipada · Autorizar', s: base.txt }, { v: 30, s: base.cen }, { v: 'Le pedí llegar 08:30 para recibir el camión de cerraduras.', s: base.txt }, { v: 'Lista', s: base.rev }],
      [{ v: 'Horas extra al salir · Rechazar', s: base.txt }, { v: '—', s: base.cen }, { v: 'No hubo requerimiento: se quedó por decisión propia.', s: base.txt }, { v: 'Lista', s: base.rev }],
      [{ v: 'Reglas', s: st.resumen }],
      [{ v: '· Solo se pagan las horas extra autorizadas por la jefatura (Art. 32 CT). Tope legal: 2 horas extra por día (Art. 31 CT).', s: st.instr }],
      [{ v: '· Las horas de una jefatura las decide su director; nadie valida sus propias horas.', s: st.instr }],
      [{ v: '· Lo que se autorice de un período de pago ya cerrado en la liquidación se paga como ajuste en la liquidación siguiente.', s: st.instr }],
    ],
  }

  const control = {
    nombre: '_control', oculta: true, anchos: [18, 60],
    filas: [
      ['Hoja de control de la planilla. No la modifiques.'],
      ['folio', em.folio], ['version', VERSION_PLANILLA], ['destinatario_id', dest.id || ''], ['destinatario', dest.nombre || ''],
      ['unidad', em.unidad || ''], ['corte', em.corte || ''], ['emitida_at', em.emitida_at || ''], ['emitida_por', quien.nombre || ''],
      ['items', items.length], ['muestra', muestra ? 'si' : 'no'],
      ...items.map(it => ['id', idItem(it)]),
    ],
  }
  return [planilla, guia, control]
}

export const planillaXLSXBlob = (em, opts) => xlsxBlob(hojasPlanilla(em, opts),
  { titulo: `Planilla de validación ${em.folio}`, autor: em.emitida_por?.nombre })
export function descargarPlanillaXLSX(em, opts) {
  descargarXLSX(hojasPlanilla(em, opts), nombreArchivo(em, 'xlsx'),
    { titulo: `Planilla de validación ${em.folio}`, autor: em.emitida_por?.nombre })
}

// ── PDF (para revisar o firmar a mano) ───────────────────────────────────────
// La fuente estándar del PDF (WinAnsi) no trae "≤" ni casillas: se dibujan.
export function planillaPDF(em, { muestra = false } = {}) {
  const items = ordenarItems(em.items || [])
  const dest = em.destinatario || {}, quien = em.emitida_por || {}
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const azul = [22, 33, 62], W = 297
  doc.setFillColor(...azul); doc.rect(0, 0, W, 23, 'F')
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5)
  doc.text(`${muestra ? 'MUESTRA — ' : ''}PLANILLA DE VALIDACIÓN DE ASISTENCIA`, 12, 10)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5)
  doc.text(`${dest.nombre || ''}${em.unidad ? ` · ${em.unidad}` : ''} · Folio ${em.folio} · Pendientes hasta el ${fFecha(em.corte)}` +
    `${quien.nombre ? ` · Emitida por ${quien.nombre}` : ''}`, 12, 16.5)
  doc.setTextColor(30, 30, 30); doc.setFontSize(8.5)
  const intro = 'Marca una decisión por fila, indica los minutos si autorizas solo una parte (llegada anticipada o fuera de turno) y escribe la justificación. ' +
    `Firma al final y devuélvela a ${quien.nombre || 'Gestión de Personas'}${quien.correo ? ` (${quien.correo})` : ''}. ` +
    'También puedes decidir directo en el ERP (Gestión de Personas › Asistencia › Por validar). Solo se pagan las horas extra autorizadas (Art. 32 CT).'
  doc.text(doc.splitTextToSize(intro, W - 24), 12, 29)

  const por = t => items.filter(i => i.t === t)
  doc.autoTable({
    startY: 37, theme: 'grid', margin: { left: 12, right: 12 }, tableWidth: 120,
    headStyles: { fillColor: azul, fontSize: 8 }, styles: { fontSize: 8, cellPadding: 1.4 },
    head: [['Tipo', 'Ítems', 'Tiempo detectado']],
    body: ['sal', 'ent', 'ft', 'aus'].filter(t => por(t).length).map(t => [TIPOS[t].l, por(t).length,
      t === 'aus' ? '—' : fMin(por(t).reduce((s, i) => s + (i.minutos || 0), 0))]),
  })

  const opciones = it => DECISIONES[it.t].map(d => d[0])
  const filas = items.map((it, i) => {
    const primera = i === 0 || items[i - 1].empleado !== it.empleado
    return [primera ? nombreProp(it.empleado) : '', `${dowDe(it.fecha)} ${fFecha(it.fecha).slice(0, 5)}`, TIPOS[it.t].corto,
      detalleItem(it) + (it.periodo === 'anterior' ? ' · período ya pagado' : ''),
      it.minutos != null ? fMin(it.minutos) : '—',
      opciones(it).map(o => `      ${o}`).join('\n'), it.t === 'ent' || it.t === 'ft' ? '' : '—', '']
  })
  const COL_DEC = 5
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 4, theme: 'grid', margin: { left: 12, right: 12, bottom: 14 },
    headStyles: { fillColor: azul, fontSize: 7.8, valign: 'middle' }, styles: { fontSize: 7.6, cellPadding: 1.5, valign: 'top', lineColor: [205, 208, 214] },
    columnStyles: { 0: { cellWidth: 38, fontStyle: 'bold' }, 1: { cellWidth: 16 }, 2: { cellWidth: 21 }, 3: { cellWidth: 66 },
      4: { cellWidth: 16, halign: 'right' }, 5: { cellWidth: 40 }, 6: { cellWidth: 16, halign: 'center' }, 7: { cellWidth: 60, minCellHeight: 9.5 } },
    head: [['Trabajador', 'Día', 'Tipo', 'Qué marcó ese día', 'Detectado', 'Decisión (marca una)', 'Min. a pagar', 'Justificación']],
    body: filas,
    didParseCell: d => {
      if (d.section === 'body' && d.column.index === 3 && /OJO:|Art\. 31/.test(String(d.cell.raw))) d.cell.styles.textColor = [180, 35, 24]
    },
    didDrawCell: d => {
      if (d.section !== 'body' || d.column.index !== COL_DEC) return
      const n = String(d.cell.raw).split('\n').length
      const lh = d.cell.styles.fontSize * doc.getLineHeightFactor() * 25.4 / 72
      const lado = 2.4, x = d.cell.x + d.cell.padding('left') + 0.3
      for (let k = 0; k < n; k++) {
        const y = d.cell.y + d.cell.padding('top') + k * lh + (lh - lado) / 2
        doc.setDrawColor(60, 60, 67); doc.setLineWidth(0.25); doc.rect(x, y, lado, lado)
      }
    },
  })

  // Firma: en la misma hoja si cabe (bloque de 17 mm sobre el pie de página)
  let y = doc.lastAutoTable.finalY + 4
  if (y + 17 > 200) { doc.addPage(); y = 20 }
  doc.setDrawColor(120); doc.setLineWidth(0.3)
  doc.line(12, y + 7, 92, y + 7); doc.line(110, y + 7, 180, y + 7); doc.line(198, y + 7, 250, y + 7)
  doc.setFontSize(8); doc.setTextColor(80)
  doc.text(`Firma · ${dest.nombre || 'jefatura'}`, 12, y + 10.5); doc.text('Nombre', 110, y + 10.5); doc.text('Fecha', 198, y + 10.5)
  doc.setFontSize(7); doc.setTextColor(110)
  doc.text('Al firmar, la jefatura declara haber revisado cada registro. Gestión de Personas registra estas decisiones en el ERP a nombre de la jefatura; la planilla firmada queda como respaldo.', 12, y + 14.5)

  const n = doc.getNumberOfPages()
  for (let p = 1; p <= n; p++) {
    doc.setPage(p); doc.setFontSize(6.8); doc.setTextColor(130)
    doc.text(`Outlet de Puertas SpA · Folio ${em.folio} · Generado por el ERP${muestra ? ' · MUESTRA' : ''}`, 12, 205)
    doc.text(`Página ${p} de ${n}`, W - 12, 205, { align: 'right' })
  }
  return doc
}

// ── Lectura de la planilla devuelta ──────────────────────────────────────────
export function mapearDecision(t, texto) {
  const k = norm(texto)
  if (!k) return null
  return SINONIMOS[t]?.[k] ?? null
}
// Minutos escritos por la jefatura: número, texto con dígitos o una hora (1:30 → 90).
// Devuelve texto de dígitos (lo valida la BD) o el texto original si no se reconoce.
function minutosDe(v) {
  if (v == null || v === '') return ''
  if (typeof v === 'number') return String(v > 0 && v < 1 ? Math.round(v * 1440) : Math.round(v))
  const s = String(v).trim()
  if (/^\d{1,4}$/.test(s)) return s
  const m = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (m) return String(Number(m[1]) * 60 + Number(m[2]))
  const num = /^(\d{1,4})\s*(min|minutos)?$/i.exec(s)
  return num ? num[1] : s
}

// buf: ArrayBuffer/Uint8Array del .xlsx devuelto.
// → { folio, version, destinatarioId, general, filas:[{fila,id,decision,decision_txt,minutos,justificacion}], avisos }
export function leerPlanilla(buf) {
  const wb = XLSX.read(buf, { type: buf instanceof ArrayBuffer ? 'array' : 'buffer' })
  const avisos = []
  const kv = {}
  const ctl = wb.Sheets._control
  if (ctl) for (const [k, v] of XLSX.utils.sheet_to_json(ctl, { header: 1, raw: true, defval: null }))
    if (k && k !== 'id' && v != null) kv[String(k).trim()] = v
  const ws = wb.Sheets.Planilla || wb.Sheets[wb.SheetNames.find(n => n !== '_control' && n !== 'Cómo llenar')]
  if (!ws) throw new Error('El archivo no trae la hoja «Planilla».')
  const m = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true })

  // Folio: hoja de control; si no está (se copió la planilla a otro libro), el de la cabecera
  let folio = kv.folio ? String(kv.folio).trim() : null
  if (!folio) {
    for (const fila of m.slice(0, 8)) for (const c of fila || []) {
      const x = RX_FOLIO.exec(String(c ?? '')); if (x) { folio = x[0]; break }
    }
    if (folio) avisos.push('La hoja de control no venía en el archivo: el folio se tomó de la cabecera.')
  }

  // Encabezado de la tabla y columnas por nombre (por si cambió el orden)
  const iCab = m.findIndex(f => (f || []).some(c => norm(c) === 'id') && (f || []).some(c => norm(c) === 'decision'))
  if (iCab < 0) throw new Error('No se encontró la tabla de la planilla (fila de títulos con «ID» y «Decisión»).')
  const cab = m[iCab].map(norm)
  const col = n => cab.findIndex(c => c === n)
  const cId = col('id'), cDec = col('decision'), cMin = col('min. a pagar'), cJust = col('justificacion')
  const cNom = col('trabajador'), cTipo = col('tipo')
  if (cDec < 0 || cJust < 0) throw new Error('Faltan las columnas «Decisión» o «Justificación».')

  // Justificación general: celda combinada D:L de la fila rotulada «Justificación general» (rótulo en A:C)
  let general = ''
  for (const fila of m.slice(0, iCab)) {
    const i = (fila || []).findIndex(c => norm(c) === 'justificacion general')
    if (i >= 0) { general = String(fila[i + 3] ?? '').trim(); break }
  }

  const filas = []
  for (let r = iCab + 1; r < m.length; r++) {
    const f = m[r] || []
    const id = String(f[cId] ?? '').trim().toUpperCase()
    const x = RX_ID.exec(id)
    if (!x) { if (id) avisos.push(`Fila ${r + 1}: el ID «${id}» no tiene el formato de la planilla y se ignora.`); continue }
    const t = x[1].toLowerCase()
    const decTxt = f[cDec] == null ? '' : String(f[cDec]).trim()
    filas.push({
      fila: r + 1, id, decision: mapearDecision(t, decTxt), decision_txt: decTxt,
      nombre: cNom >= 0 ? String(f[cNom] ?? '') : '', tipo: cTipo >= 0 ? String(f[cTipo] ?? '') : TIPOS[t].l,
      minutos: cMin >= 0 ? minutosDe(f[cMin] === '—' ? null : f[cMin]) : '',
      justificacion: f[cJust] == null ? '' : String(f[cJust]).trim(),
    })
  }
  if (!filas.length) avisos.push('La planilla no trae filas con ID.')
  return { folio, version: kv.version || null, destinatarioId: kv.destinatario_id || null, muestra: kv.muestra === 'si',
           general, filas, avisos }
}

// Huella del archivo devuelto (respaldo): SHA-256 en hexadecimal
export async function sha256Hex(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
}
