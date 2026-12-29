// src/rrhh/asistencia/tabs/AsisHHEE.jsx  (v2 — sistema de validación)
// Horas Extraordinarias — validación explícita de jefatura + reporte
// · Cada jornada con minutos extra requiere decisión de jefatura
//   (autorizar / rechazar) con justificación obligatoria.
// · Reporte clasifica: Autorizada ≤ tope 2h · Autorizada con exceso ·
//   Rechazada · Pendiente (no autorizada).
// · RBAC: capability rrhh.asistencia.validar_hhee
//   (jefes de sucursal validan solo su sucursal vía scopeSuc).
// · Llegada anticipada (v3, 30-10-2026): autorización parcial —todo, rango
//   horario o cantidad de minutos— con el día completo a la vista. Lo aprobado
//   va a min_extra_snapshot (tope que paga la pre-nómina); el tramo queda en
//   aut_desde/aut_hasta y lo detectado en min_detectados.
// · Reporte de horas extra (v5, 26-11-2026): lee la fuente única de la base,
//   v_asis_hhee_dia (salida + entrada + fuera de turno, misma regla que la
//   pre-nómina y las vistas de costo). La app no recalcula la regla.
// · Bandeja única "Todo por decidir" (27-11-2026): salida, llegada anticipada y
//   fuera de turno juntos, por persona y día, en la ventana única de pendientes;
//   cada decisión usa el flujo de su bandeja. El reporte suma el gráfico "Días
//   por trabajador" (una celda por día, color por origen y estado).
//   La bandeja única separa el período actual (vista principal) de lo que quedó
//   sin decidir en períodos ya pagados (pestaña "Períodos anteriores").
// · Lectura paginada (lib/paginar): la API corta cada respuesta en 1.000 filas
//   aunque se pida más; las decisiones de un período (≈1.450) llegaban truncadas.
// · Planillas para jefaturas (01-12-2026): pestaña «Planillas» (AsisPlanillas).
//   Gestión de Personas emite por jefatura un Excel para llenar o un PDF para
//   firmar, y carga las devueltas (fn_asis_planilla_emitir / _importar).
// · Salida después del turno (18-12-2026, pedido de Gestión de Personas): mismas
//   opciones que la llegada anticipada —todo, rango, minutos o nada— más "hasta
//   completar 2 h del día" (cuenta la llegada anticipada ya autorizada). Si el
//   día queda sobre 2 h se advierte y se pide confirmarlo (sin bloqueo); el
//   exceso se paga al 1,8. Lo aprobado va a min_extra_snapshot, igual que la entrada.

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { supabase } from '../../../supabase'
import { aplicarAlcance, enAlcance } from '../alcance'
import { can } from '../../../core/permisos'
import { useResponsive } from '../../../core/responsive'
import { AsisFicha } from './AsisFicha'
import { AsisAcuse } from './AsisAcuse'
import { AsisPlanillas } from './AsisPlanillas'
import * as XLSX from 'xlsx'
import jsPDF from 'jspdf'
import 'jspdf-autotable'
import { descargarXLSX, colLetra, serialFecha, serialFechaHora, serialHora } from '../lib/xlsxEstilo'
import { traerTodas, traerTodasRes } from '../lib/paginar'
import { pendientesDesde, periodoActualDesde } from '../lib/pendientes'

const TOPE_MIN = 120   // tope 2 horas extraordinarias por día

const hoyISO = () => new Date().toISOString().slice(0,10)
const iniMes = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01` }
// VISTAS DE PERÍODO · las horas extra se pueden mirar de dos formas:
//   · Período de pago: del 26 de un mes al 25 del siguiente (así se liquidan).
//     Se identifica por el mes en que termina: '2026-09' = 26-08 al 25-09.
//     Misma regla que fn_periodo_pago() en la base de datos.
//   · Mes calendario: del 1 al último día.
// Ninguna de las dos bloquea decisiones: las horas extra no tienen cierre de
// validación. Las AUSENCIAS se calculan siempre por mes calendario y
// conservan su regla: solo el mes en curso admite gestión.
const abierto = fecha => String(fecha).slice(0,10) >= iniMes()     // usado solo por ausencias
const periodoPago = fecha => {
  const [y, m, d] = String(fecha).slice(0,10).split('-').map(Number)
  let yy = y, mm = m
  if (d >= 26) { mm += 1; if (mm > 12) { mm = 1; yy += 1 } }
  return `${yy}-${String(mm).padStart(2,'0')}`
}
const mesMas = (p, n) => { const t = new Date(Date.UTC(Number(p.slice(0,4)), Number(p.slice(5,7)) - 1 + n, 1))
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth()+1).padStart(2,'0')}` }
const ultimoDia = p => new Date(Date.UTC(Number(p.slice(0,4)), Number(p.slice(5,7)), 0)).getUTCDate()
const MESES_L = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre']
const MESES_C = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic']
// Rango de un período según el modo. p = 'YYYY-MM'
const rangoDe = (modo, p) => modo === 'pago'
  ? { desde: `${mesMas(p,-1)}-26`, hasta: `${p}-25` }
  : { desde: `${p}-01`, hasta: `${p}-${String(ultimoDia(p)).padStart(2,'0')}` }
const etiquetaDe = (modo, p) => {
  if (modo === 'mes') return MESES_L[Number(p.slice(5,7)) - 1]
  const a = mesMas(p,-1)
  return `26 ${MESES_C[Number(a.slice(5,7))-1]} – 25 ${MESES_C[Number(p.slice(5,7))-1]}`
}
// Período por defecto: el que contiene "hace una semana". Así, a fines de mes
// se muestra el período que se está terminando de validar, no uno recién
// empezado y casi vacío.
const periodoPorDefecto = modo => {
  const d = new Date(Date.now() - 7*86400000).toISOString().slice(0,10)
  return modo === 'pago' ? periodoPago(d) : d.slice(0,7)
}
const rangoPorDefecto = modo => {
  const r = rangoDe(modo, periodoPorDefecto(modo)), h = hoyISO()
  return { desde: r.desde, hasta: r.hasta < h ? r.hasta : h }
}
// Texto del rango para reportes: dice si es un período de pago o un mes
// calendario (completo o parcial) o solo las fechas si es un rango libre.
const etiquetaPeriodo = (d, h) => {
  const txt = `${fFecha(d)} al ${fFecha(h)}`
  if (!d || !h || h < d) return txt
  const pp = periodoPago(d), rp = rangoDe('pago', pp)
  if (d === rp.desde && h <= rp.hasta) return `${txt} · período de pago ${etiquetaDe('pago', pp)}${h < rp.hasta ? ' (parcial)' : ''}`
  const pm = d.slice(0, 7), rm = rangoDe('mes', pm)
  if (d === rm.desde && h <= rm.hasta) return `${txt} · mes de ${etiquetaDe('mes', pm)} ${pm.slice(0, 4)}${h < rm.hasta ? ' (parcial)' : ''}`
  return txt
}
// Bandeja única: toda la ventana vigente de pendientes (tres últimos períodos)
const rangoTodo = () => ({ desde: pendientesDesde(), hasta: hoyISO() })
// Ausencias: siempre el mes en curso (es el único que admite gestión)
const rangoAusencias = () => ({ desde: iniMes(), hasta: hoyISO() })
const fFecha = d => { if(!d) return '—'; const [y,m,dd]=String(d).slice(0,10).split('-'); return `${dd}-${m}-${y}` }
const fMin = m => { if(!m) return '0m'; const h=Math.floor(m/60), r=m%60; return h>0 ? (r>0?`${h}h ${r}m`:`${h}h`) : `${r}m` }

const CATS = {
  aut_tope:   { l:'Autorizada ≤ tope 2h',    c:'#34C759', ic:'' },
  aut_exceso: { l:'Autorizada con exceso',   c:'#FF9500', ic:'' },
  rechazada:  { l:'Rechazada',               c:'#FF3B30', ic:'' },
  pendiente:  { l:'Pendiente (no autorizada)', c:'#8E8E93', ic:'' },
}
// La salida se puede autorizar en parte: se clasifica por lo autorizado del día
// (salida aprobada + llegada anticipada aprobada), no por lo marcado. Mismo
// criterio de tope diario que el reporte.
const clasificar = (j, val, entAut = 0) =>
  val?.decision === 'autorizada'
    ? (Math.min(j.min_extra_dia || 0, val.min_extra_snapshot ?? j.min_extra_dia ?? 0) + entAut <= TOPE_MIN ? 'aut_tope' : 'aut_exceso')
  : val?.decision === 'rechazada' ? 'rechazada'
  : 'pendiente'

// ── Horas extra del día ──
// La regla vive en la base: v_asis_hhee_dia (salida autorizada menos lo
// compensado + entrada autorizada + fuera de turno autorizado; feriado y licencia
// no generan HE; tramo diario 120 min al 1,5 y el exceso al factor configurado).
// Aquí solo se muestra lo que la vista entrega; no se recalcula nada.
const COLS_HHEE_DIA = 'cod_contaline,empleado,sucursal_id,sucursal_nombre,departamento,fecha,tipo_dia,workshift_name,es_feriado,feriado_nombre,' +
  'min_salida_det,salida_decision,min_salida_aut,min_salida_aprob,salida_validado_por,salida_validado_at,salida_justificacion,' +
  'min_entrada_det,entrada_decision,min_entrada_aut,min_entrada_aprob,entrada_validado_por,entrada_validado_at,entrada_justificacion,' +
  'ft_clasificacion,ft_decision,min_ft_trab,min_ft_aut,min_ft_aprob,ft_decidido_por,ft_decidido_por_nombre,ft_decidido_at,ft_motivo,' +
  'min_autorizados,min_tramo_150,min_tramo_exceso,min_pend_salida,min_pend_entrada,min_pend_ft,min_pendientes,dia_pendiente,' +
  'min_rech_salida,min_rech_ft,min_rechazados'
// Fila de v_asis_hhee_dia → modelo que usan el reporte, los KPIs y los exports
function deVistaHE(r) {
  const fecha = String(r.fecha).slice(0, 10), esFT = r.tipo_dia === 'fuera_turno'
  const val = (decision, validado_por, validado_at, justificacion) => decision ? { decision, validado_por, validado_at, justificacion } : null
  const quien = r.ft_decidido_por_nombre || r.ft_decidido_por
  return {
    key: `${r.cod_contaline}|${fecha}`, cod_contaline: r.cod_contaline, nombre: r.empleado, sucursal_id: r.sucursal_nombre,
    departamento: r.departamento, fecha, workshift_name: r.workshift_name, feriado: !!r.es_feriado, feriado_nombre: r.feriado_nombre,
    ex: r.min_salida_det || 0, an: r.min_entrada_det || 0,
    valSal: val(r.salida_decision, r.salida_validado_por, r.salida_validado_at, r.salida_justificacion),
    valEnt: val(r.entrada_decision, r.entrada_validado_por, r.entrada_validado_at, r.entrada_justificacion),
    ftRow: esFT ? { estado: r.ft_decision || 'pendiente', clasificacion: r.ft_clasificacion, min_trabajados: r.min_ft_trab,
      minutos_autorizados: r.min_ft_aprob, motivo: r.ft_motivo, decidido_por: quien } : null,
    ftDec: !esFT && r.ft_decision === 'horas_extra' ? { decision: r.ft_decision, minutos_autorizados: r.min_ft_aprob, motivo: r.ft_motivo, decidido_por: quien } : null,
    salA: r.min_salida_aprob || 0, entA: r.min_entrada_aprob || 0, ftA: r.min_ft_aprob || 0,
    sal: r.min_salida_aut || 0, ent: r.min_entrada_aut || 0, ft: r.min_ft_aut || 0,
    pSal: r.min_pend_salida || 0, pEnt: r.min_pend_entrada || 0, pFt: r.min_pend_ft || 0,
    rSal: r.min_rech_salida || 0, rFt: r.min_rech_ft || 0,
    tot: r.min_autorizados || 0, t15: r.min_tramo_150 || 0, t18: r.min_tramo_exceso || 0,
    pend: r.min_pendientes || 0, rech: r.min_rechazados || 0,
    pendDia: !!r.dia_pendiente, ftPendDia: esFT && !r.ft_decision && !r.es_feriado,
  }
}
const enCatHE = (f, c) => c === 'feriado' ? f.feriado : c === 'pendiente' ? f.pendDia : c === 'rechazada' ? f.rech > 0
  : c === 'aut_tope' ? f.tot > 0 && f.tot <= TOPE_MIN : c === 'aut_exceso' ? f.tot > TOPE_MIN : false
const minCatHE = (f, c) => c === 'pendiente' ? f.pend : c === 'rechazada' ? f.rech : c === 'feriado' ? 0 : f.tot
const ORIGENES = [
  { k:'sal', l:'Salida',         c:'#16213E', desc:'después del turno' },
  { k:'ent', l:'Entrada',        c:'#B25E09', desc:'llegada anticipada' },
  { k:'ft',  l:'Fuera de turno', c:'#6941C6', desc:'sábados y días sin turno' },
]
// Texto y color de cada componente del día, para el reporte y los exports
function parteHE(f, k) {
  if (k === 'sal') {
    if (!(f.ex > 0) || f.ftRow) return null
    if (f.valSal?.decision === 'autorizada') return { t: f.salA < f.ex ? `${fMin(f.salA)} de ${fMin(f.ex)}` : fMin(f.salA), e:'Autorizada', c:'#1E7A44' }
    if (f.valSal) return { t:`${fMin(f.ex)} rechazada`, e:'Rechazada', c:'#B42318' }
    if (f.ftDec?.decision === 'horas_extra') return null
    return { t:`${fMin(f.ex)} por decidir`, e:'Por decidir', c:'#8E8E93' }
  }
  if (k === 'ent') {
    if (!(f.an > 0) || f.ftRow) return null
    if (f.valEnt?.decision === 'autorizada') return { t: f.entA < f.an ? `${fMin(f.entA)} de ${fMin(f.an)}` : fMin(f.entA), e:'Autorizada', c:'#1E7A44' }
    if (f.valEnt) return { t:'no requerida', e:'No requerida', c:'#8E8E93' }
    return { t:`${fMin(f.an)} por decidir`, e:'Por decidir', c:'#8E8E93' }
  }
  const e = f.ftRow?.estado
  if (f.ftRow) return e === 'horas_extra' ? { t:fMin(f.ftA), e:'Autorizada', c:'#1E7A44' }
    : e === 'pendiente' ? { t:`${f.ftRow.min_trabajados != null ? fMin(f.ftRow.min_trabajados) : 'sin minutos'} por decidir`, e:'Por decidir', c:'#8E8E93' }
    : { t:'no corresponde', e:'No corresponde', c:'#B42318' }
  if (f.ftDec?.decision === 'horas_extra' && f.ftA > 0) return { t:fMin(f.ftA), e:'Autorizada', c:'#1E7A44' }
  return null
}
const justifHE = f => [
  f.valSal?.justificacion && (f.ex > 0) && ['Salida', f.valSal.justificacion],
  f.valEnt?.justificacion && (f.an > 0) && ['Entrada', f.valEnt.justificacion],
  (f.ftRow?.motivo || f.ftDec?.motivo) && ['Fuera de turno', f.ftRow?.motivo || f.ftDec?.motivo],
].filter(Boolean)
const decidioHE = (f, noms) => [...new Set([f.valSal?.validado_por, f.valEnt?.validado_por, f.ftRow?.decidido_por, f.ftDec?.decidido_por]
  .filter(Boolean).map(id => noms?.[id] || id))].join(', ')

// ── Ausencias ──
const AUS_CATS = {
  falta_injustificada: { l:'Ausencia injustificada', c:'#C4281C', ic:'', justificada:false, d:'Se descuenta y cuenta como falta' },
  otro:                { l:'Ausencia justificada', c:'#5B6270', ic:'', justificada:true, d:'Por otro motivo: escríbelo abajo' },
  licencia_medica:     { l:'Licencia médica',     c:'#0A84FF', ic:'', justificada:true  },
  permiso_con_goce:    { l:'Permiso con goce',     c:'#34C759', ic:'', justificada:true  },
  permiso_sin_goce:    { l:'Permiso sin goce',     c:'#FF9500', ic:'', justificada:true  },
  vacaciones:          { l:'Vacaciones',           c:'#AF52DE', ic:'', justificada:true  },
}
// Estado en la cola: 'pendiente' (sin gestionar → cuenta como falta por defecto) o la clasificación
const clasificarAus = (a, ges) => ges?.clasificacion || a.novedad_tipo || 'pendiente'
const AUS_PEND = { l:'Pendiente (falta por defecto)', c:'#8E8E93', ic:'' }
// Respaldo opcional de una ausencia: archivo privado, en la carpeta del trabajador.
const BUCKET_AUS = 'rrhh-ausencias'
async function subirRespaldoAus(cod, archivo) {
  if (!archivo) return {}
  const path = `${cod}/${Date.now()}_${archivo.name.normalize('NFD').replace(/[^\w.-]+/g, '_').slice(-80)}`
  const { error } = await supabase.storage.from(BUCKET_AUS).upload(path, archivo)
  if (error) throw new Error(/bucket/i.test(error.message) ? 'Todavía no se pueden adjuntar archivos: falta aplicar la actualización de la base de datos. Guarda sin archivo.' : error.message)
  return { respaldo_path: path, respaldo_nombre: archivo.name }
}
async function abrirRespaldoAus(path) {
  const { data, error } = await supabase.storage.from(BUCKET_AUS).createSignedUrl(path, 120)
  if (error || !data?.signedUrl) return window.alert('No se pudo abrir el respaldo. Puede que no tengas permiso para verlo.')
  window.open(data.signedUrl, '_blank', 'noopener')
}

// onCambio: avisa al contenedor tras validar/anular para que el contador de
// pendientes de la pestaña se actualice sin recargar la página.
export function AsisHHEE({ cu, scopeSuc, scopeCods, areaScope, initDominio, initCat, onCambio }) {
  const [dominio, setDominio] = useState(initDominio || 'todo')  // 'todo' | 'hhee' | 'entrada' | 'ausencias'
  const [filtroTodo, setFiltroTodo] = useState('todo')
  const [vistaTodo, setVistaTodo] = useState('actual')   // 'actual' | 'anteriores'
  const [vista, setVista] = useState(initCat ? 'reporte' : 'validacion')
  const [modoPer, setModoPer] = useState('pago')   // 'pago' (26 al 25) | 'mes' (calendario)
  const [fil, setFil] = useState(() => ({ ...(dominio === 'ausencias' ? rangoAusencias() : dominio === 'todo' ? rangoTodo() : rangoPorDefecto('pago')), sucursal: 'todas' }))
  // Ausencias se calculan por mes calendario: al entrar a esa bandeja se usa el
  // mes en curso; al volver a horas extra se restaura el modo elegido.
  const modoEfectivo = dominio === 'ausencias' ? 'mes' : modoPer
  const aplicarRango = r => setFil(f => ({ ...f, desde: r.desde, hasta: r.hasta }))
  const [jornadas, setJornadas] = useState([])
  const [vals, setVals] = useState([])
  const [ausencias, setAusencias] = useState([])
  const [gestiones, setGestiones] = useState([])
  const [previasAus, setPreviasAus] = useState([])   // clasificaciones anteriores, ya cambiadas o anuladas
  const [nomValidadores, setNomValidadores] = useState({})
  // Horas de una jefatura las valida su superior directo (usuarios.reporta_a).
  // La base de datos lo hace cumplir (tg_asis_hhee_validador_check); acá solo
  // se evita ofrecer botones que fallarían.
  const [jefaturas, setJefaturas] = useState({})   // cod_contaline -> { userId, supId, supNombre }
  const [sucursales, setSucursales] = useState([])
  const [cargando, setCargando] = useState(true)
  const [puedeValidar, setPuedeValidar] = useState(false)
  const [puedeAusencia, setPuedeAusencia] = useState(false)
  const [msg, setMsg] = useState(null)
  const [dia, setDia]   = useState(null)   // filtro común: un día puntual (YYYY-MM-DD) o todos
  const [busq, setBusq] = useState('')     // filtro común: nombre de persona
  const [sel, setSel] = useState(new Set())          // jornadas seleccionadas (key cod|fecha)
  const [modal, setModal] = useState(null)           // { tipo, decision, items }
  const [jorEntrada, setJorEntrada] = useState([])   // llegadas anticipadas
  const [heDia, setHeDia] = useState([])            // horas extra por día (fuente única v_asis_hhee_dia)
  const [errHE, setErrHE] = useState(null)          // si no se pudo leer la fuente única
  const [pendAntes, setPendAntes] = useState(null)  // por decidir en períodos vigentes anteriores al rango visible
  const [cargos, setCargos] = useState({})          // cod_contaline → cargo
  const [filtroCat, setFiltroCat] = useState(null)  // categoría activa al clickear un KPI
  const [ficha, setFicha] = useState(null)          // { cod, nombre } — panel de trabajador
  const [acuse, setAcuse] = useState(null)          // { cod, nombre, fecha, tipoAlerta }

  useEffect(() => {
    supabase.from('usuarios').select('id,nombre,cod_contaline,reporta_a,activo').then(({ data }) => {
      const us = data || []
      const nom = Object.fromEntries(us.map(u => [u.id, u.nombre]))
      const m = {}
      for (const u of us) if (u.activo && u.cod_contaline != null && u.reporta_a)
        m[u.cod_contaline] = { userId: u.id, supId: u.reporta_a, supNombre: nom[u.reporta_a] || u.reporta_a }
      setJefaturas(m)
    })
  }, [])
  // Devuelve el nombre de quien debe validar, si NO es el usuario actual.
  const reservaDe = cod => {
    const j = jefaturas[cod]
    if (!j || cu?.rol === 'admin' || j.supId === cu?.id) return null
    return j.supNombre
  }

  useEffect(() => {
    supabase.from('sucursales').select('id,nombre').order('nombre').then(({data})=>setSucursales(data||[]))
    can(cu, 'rrhh', 'rrhh.asistencia.validar_hhee')
      .then(s => setPuedeValidar(s !== false && s != null))
      .catch(() => setPuedeValidar(['admin','dir_general','dir_finanzas'].includes(cu?.rol)))
    can(cu, 'rrhh', 'rrhh.asistencia.gestionar_ausencia')
      .then(s => setPuedeAusencia(s !== false && s != null))
      .catch(() => setPuedeAusencia(['admin','dir_general','dir_finanzas'].includes(cu?.rol)))
  }, [cu?.id])

  useEffect(() => {
    if (initDominio) setDominio(initDominio)
    if (initCat) { setVista('reporte'); setFiltroCat(initCat) }
  }, [initDominio, initCat])

  useEffect(() => { cargar() }, [fil, scopeSuc, scopeCods])
  async function cargar() {
    setCargando(true)
    try {
      // Llegada anticipada: minutos ANTES del turno. Se decide aparte porque
      // no son horas extraordinarias por sí solas; lo son solo si la jefatura
      // las requirió. Por eso el sistema sugiere no autorizarlas.
      // Todo se lee paginado: la API entrega como máximo 1.000 filas por consulta
      // aunque se pida más (lib/paginar). Antes las decisiones del período
      // (≈1.450) llegaban truncadas y días ya decididos aparecían por decidir.
      const alcance = q => scopeSuc ? aplicarAlcance(q, scopeSuc, scopeCods)
        : fil.sucursal !== 'todas' ? q.eq('sucursal_id', fil.sucursal) : q
      traerTodasRes(() => alcance(supabase.from('v_asis_jornadas')
        .select('cod_contaline,empleado,fecha,sucursal_id,sucursal_nombre,departamento,min_antes_turno_contable,' +
          'workshift_name,schedule_name,entrada_real,entrada_esperada,salida_real,salida_esperada,' +
          'inicio_colacion_real,fin_colacion_real,min_colacion_real,min_colacion_esperada,min_presencia,' +
          'min_trabajados_efectivos,min_turno_neto,min_extra_dia,min_salida_anticipada_contable,' +
          'estado_dia,es_feriado,feriado_nombre,turno_corregido,n_marcas_dia')
        .gt('min_antes_turno_contable', 0)
        .gte('fecha', fil.desde).lte('fecha', fil.hasta)), ['cod_contaline', 'fecha'])
        .then(r => setJorEntrada(r.data || []))
      // Horas extra del período: fuente única v_asis_hhee_dia (misma regla que la
      // pre-nómina y las vistas de costo). Si falla, el reporte lo avisa y queda
      // vacío antes que mostrar cifras incompletas.
      traerTodasRes(() => alcance(supabase.from('v_asis_hhee_dia').select(COLS_HHEE_DIA)
        .gte('fecha', fil.desde).lte('fecha', fil.hasta)), ['cod_contaline', 'fecha'])
        .then(r => {
          if (r.error) { setHeDia([]); setErrHE(r.error.message || String(r.error)) }
          else { setHeDia(r.data || []); setErrHE(null) }
        })
      // Lo que sigue por decidir en períodos vigentes anteriores al rango a la vista
      // (ventana única, lib/pendientes): se avisa para que no quede invisible.
      const desdeP = pendientesDesde()
      if (fil.desde > desdeP) {
        const cuenta = campo => alcance(supabase.from('v_asis_hhee_dia').select('cod_contaline', { count: 'exact', head: true })
          .gte('fecha', desdeP).lt('fecha', fil.desde).gt(campo, 0))
        Promise.all([cuenta('min_pend_salida'), cuenta('min_pend_entrada')])
          .then(([a, b]) => setPendAntes(a.error || b.error ? null : { desde: desdeP, sal: a.count || 0, ent: b.count || 0 }), () => setPendAntes(null))
      } else setPendAntes(null)

      // Salida: además del total, el contexto del día para decidir cuánto se
      // autoriza (turno, marcas, colación, llegada anticipada del mismo día).
      const qJ = traerTodasRes(() => alcance(supabase.from('v_asis_jornadas')
        .select('cod_contaline,empleado,fecha,sucursal_id,sucursal_nombre,departamento,estado_dia,min_extra_dia,workshift_name,entrada_real,salida_real,extra_reparo,es_feriado,feriado_nombre,' +
          'schedule_name,entrada_esperada,salida_esperada,inicio_colacion_real,fin_colacion_real,min_colacion_real,min_colacion_esperada,' +
          'min_presencia,min_trabajados_efectivos,min_turno_neto,min_antes_turno_contable,min_salida_anticipada_contable,turno_corregido,n_marcas_dia')
        .gt('min_extra_dia', 0)
        .gte('fecha', fil.desde).lte('fecha', fil.hasta)), [['fecha', false], 'cod_contaline'])

      // El área se decide por departamento + cargo: Workera no tiene el
      // departamento cargado en todas las sucursales, y el cargo lo suple.
      supabase.from('rrhh_empleados').select('cod_contaline,cargo').limit(20000)
        .then(r => { const m = {}; for (const e of (r.data||[])) m[e.cod_contaline] = e.cargo || ''
                     setCargos(m) }, () => setCargos({}))

      const qV = traerTodasRes(() => supabase.from('asis_hhee_validaciones')
        .select('*').eq('activo', true)
        .gte('fecha', fil.desde).lte('fecha', fil.hasta), ['id'])

      // Ausencias: sin_marcas con fecha < hoy (solo días cerrados)
      const ayer = new Date(); ayer.setDate(ayer.getDate()-1)
      const topeAus = ayer.toISOString().slice(0,10)
      const qA = traerTodasRes(() => alcance(supabase.from('v_asis_jornadas')
        .select('cod_contaline,empleado,fecha,sucursal_nombre,departamento,workshift_name,novedad_tipo')
        .eq('estado_dia','sin_marcas')
        .gte('fecha', fil.desde).lte('fecha', fil.hasta < topeAus ? fil.hasta : topeAus)), [['fecha', false], 'cod_contaline'])

      // También las anuladas: muestran cómo estaba clasificada antes y quién la cambió
      const qG = traerTodasRes(() => supabase.from('asis_ausencias')
        .select('*')
        .gte('fecha', fil.desde).lte('fecha', fil.hasta), ['id'])

      const [{ data: j, error: e1 }, { data: v, error: e2 },
             { data: a, error: e3 }, { data: g, error: e4 }] =
        await Promise.all([qJ, qV, qA, qG])
      if (e1) throw e1
      if (e2) throw e2
      if (e3) throw e3
      if (e4) throw e4
      setJornadas(j||[]); setVals(v||[]); setAusencias(a||[]); setGestiones((g||[]).filter(x=>x.activo)); setPreviasAus((g||[]).filter(x=>!x.activo && x.anulado_at)); setSel(new Set())

      const ids = [...new Set([...(v||[]).map(x=>x.validado_por), ...(g||[]).flatMap(x=>[x.gestionado_por, x.anulado_por]).filter(Boolean)])]
      if (ids.length) {
        const { data: us } = await supabase.from('usuarios').select('id,nombre').in('id', ids)
        setNomValidadores(prev => ({ ...prev, ...Object.fromEntries((us||[]).map(u=>[u.id,u.nombre])) }))
      }
    } catch(e) { setMsg({tipo:'error', txt:e.message}) }
    finally { setCargando(false) }
  }

  // Clave con tipo: entrada y salida se deciden por separado y no deben
  // pisarse entre sí. Las filas antiguas sin tipo se asumen 'salida'.
  const valPor = useMemo(() => {
    const m = {}
    for (const v of vals) m[`${v.cod_contaline}|${v.fecha}|${v.tipo || 'salida'}`] = v
    return m
  }, [vals])

  // Alcance por área: una jefatura solo ve y decide sobre su propio equipo.
  // Si no hay área definida (jefaturas de sucursal única, o dirección), pasa todo.
  // Desde la fase 5 el equipo lo resuelve la BD (fn_asis_mi_alcance): organigrama
  // + trabajadores sin cargo de la propia sucursal/área. Ya no se usa la regex.
  const enArea = useMemo(() => enAlcance(scopeCods), [scopeCods])

  const filas = useMemo(() => jornadas.filter(enArea).map(j => {
    const val = valPor[`${j.cod_contaline}|${j.fecha}|salida`] || null
    // Llegada anticipada del mismo día: cuenta para el tope de 2 h al decidir la salida
    const valEnt = valPor[`${j.cod_contaline}|${j.fecha}|entrada`] || null
    const minAntes = j.min_antes_turno_contable || 0
    const entAutDia = minAutorizados(valEnt, minAntes)
    // Horas extra: sin cierre de validación, cualquier fecha es decidible.
    const reservadoA = reservaDe(j.cod_contaline), mesCerrado = false
    return { ...j, nombre: j.empleado, sucursal_id: j.sucursal_nombre,
      val, valSal: val, valEnt, minAntes, entAutDia, entPendDia: valEnt ? 0 : minAntes,
      cat: clasificar(j, val, entAutDia), mesCerrado, reservadoA, cerrado: mesCerrado || !!reservadoA,
      key: `${j.cod_contaline}|${j.fecha}` }
  }), [jornadas, valPor, enArea, jefaturas])

  // Pendiente = sin decisión Y dentro del mes en curso. Lo de meses cerrados
  // queda visible como historial, pero no engrosa la cola de trabajo.
  const pendientes = useMemo(() => filas.filter(f=>f.cat==='pendiente' && !f.cerrado), [filas])

  // Entrada: mismo esquema de decisión, con su propia validación (tipo='entrada')
  const filasEnt = useMemo(() => jorEntrada.filter(enArea).map(j => {
    const val = valPor[`${j.cod_contaline}|${j.fecha}|entrada`] || null
    const minAut = minAutorizados(val, j.min_antes_turno_contable)
    return { ...j, nombre: j.empleado, sucursal_id: j.sucursal_nombre,
      minutos: j.min_antes_turno_contable, val, minAut,
      parcial: val?.decision === 'autorizada' && minAut < j.min_antes_turno_contable,
      // Decisión de la salida del mismo día: contexto para el total de HE
      valSal: valPor[`${j.cod_contaline}|${j.fecha}|salida`] || null,
      cat: val ? val.decision : 'pendiente', reservadoA: reservaDe(j.cod_contaline),
      mesCerrado: false,
      cerrado: !!reservaDe(j.cod_contaline),
      key: `E|${j.cod_contaline}|${j.fecha}` }
  }), [jorEntrada, valPor, enArea, jefaturas])
  const entPendientes = useMemo(() => filasEnt.filter(f=>f.cat==='pendiente' && !f.cerrado), [filasEnt])

  // Horas extra del período por día, tal como las entrega la fuente única
  // (v_asis_hhee_dia). Es lo que muestran los KPIs y el reporte de horas extra;
  // la bandeja "Por decidir" sigue siendo la salida.
  const filasHE = useMemo(() => heDia.map(deVistaHE).filter(enArea)
    .sort((a, b) => b.fecha.localeCompare(a.fecha) || String(a.nombre).localeCompare(String(b.nombre))), [heDia, enArea])

  const gesPor = useMemo(() => {
    const m = {}; for (const g of gestiones) m[`${g.cod_contaline}|${g.fecha}`] = g; return m
  }, [gestiones])
  const prevPor = useMemo(() => {
    const m = {}; for (const g of [...previasAus].sort((a, b) => String(a.anulado_at).localeCompare(String(b.anulado_at)))) (m[`${g.cod_contaline}|${g.fecha}`] ??= []).push(g); return m
  }, [previasAus])
  const filasAus = useMemo(() => ausencias.filter(enArea).map(a => {
    const ges = gesPor[`${a.cod_contaline}|${a.fecha}`] || null
    return { ...a, nombre: a.empleado, sucursal_id: a.sucursal_nombre,
      ges, previas: prevPor[`${a.cod_contaline}|${a.fecha}`] || [], porNovedad: !ges && !!a.novedad_tipo,
      cat: clasificarAus(a, ges), cerrado: !abierto(a.fecha),
      key:`${a.cod_contaline}|${a.fecha}` }
  }), [ausencias, gesPor, prevPor, enArea])
  const ausPendientes = useMemo(() => filasAus.filter(f=>f.cat==='pendiente' && !f.cerrado), [filasAus])

  // ── Filtro común a las tres bandejas ──
  // Se aplica a lo que se muestra para decidir. Los KPIs y reportes siguen
  // mostrando el período completo, para no confundir totales.
  const normTxt = t => String(t||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  const pasa = useCallback(f =>
    (!dia || String(f.fecha).slice(0,10) === dia) &&
    (!busq.trim() || normTxt(f.nombre).includes(normTxt(busq.trim()))), [dia, busq])
  const filasV        = useMemo(() => filas.filter(pasa),         [filas, pasa])
  const pendientesV   = useMemo(() => pendientes.filter(pasa),    [pendientes, pasa])
  const filasEntV     = useMemo(() => filasEnt.filter(pasa),      [filasEnt, pasa])
  const entPendV      = useMemo(() => entPendientes.filter(pasa), [entPendientes, pasa])
  const filasAusV     = useMemo(() => filasAus.filter(pasa),      [filasAus, pasa])
  const ausPendV      = useMemo(() => ausPendientes.filter(pasa), [ausPendientes, pasa])
  const selEnt        = useMemo(() => entPendientes.filter(p => sel.has(p.key)), [entPendientes, sel])

  // Pendientes del dominio activo (para contadores y para el filtro por día)
  // Bandeja única: todo lo por decidir de horas extra, cada ítem con el registro de su bandeja
  const todoItems = useMemo(() => {
    const out = [], f10 = f => String(f).slice(0, 10)
    for (const f of filas) if (f.cat === 'pendiente') out.push({ tipo:'sal', key:`sal|${f.key}`, cod:f.cod_contaline, nombre:f.nombre, suc:f.sucursal_id,
      fecha:f10(f.fecha), min:f.min_extra_dia || 0, item:f, reservadoA: f.cerrado ? f.reservadoA : null })
    for (const f of filasEnt) if (f.cat === 'pendiente') out.push({ tipo:'ent', key:`ent|${f.key}`, cod:f.cod_contaline, nombre:f.nombre, suc:f.sucursal_id,
      fecha:f10(f.fecha), min:f.minutos || 0, item:f, reservadoA: f.cerrado ? f.reservadoA : null })
    for (const h of heDia) if (h.tipo_dia === 'fuera_turno' && !h.ft_decision && !h.es_feriado && enArea(h)) out.push({ tipo:'ft',
      key:`ft|${h.cod_contaline}|${f10(h.fecha)}`, cod:h.cod_contaline, nombre:nombreProp(h.empleado), suc:h.sucursal_nombre,
      fecha:f10(h.fecha), min:h.min_ft_trab || 0, item:h })
    return out
  }, [filas, filasEnt, heDia, enArea])
  // Período actual (vista principal) y períodos ya pagados (otra pestaña)
  const corteTodo = periodoActualDesde()
  const todoAct = useMemo(() => todoItems.filter(x => x.fecha >= corteTodo), [todoItems, corteTodo])
  const todoAnt = useMemo(() => todoItems.filter(x => x.fecha < corteTodo), [todoItems, corteTodo])
  const todoVis = vistaTodo === 'actual' ? todoAct : todoAnt
  const diaAntes = f => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10) }
  const pendDominio  = dominio==='todo' ? todoItems : dominio==='hhee' ? pendientes : dominio==='entrada' ? entPendientes : ausPendientes
  const pendVisibles = dominio==='hhee' ? pendientesV : dominio==='entrada' ? entPendV : ausPendV
  // Llegada anticipada: al recargar tras cada decisión la bandeja sigue montada
  // (no vuelve a "Cargando…"), así no se pierden el scroll ni los filtros.
  const entVivo = dominio === 'entrada' && jorEntrada.length > 0

  // Cambiar de bandeja o de filtro limpia la selección: nunca se decide sobre
  // algo que el usuario ya no está viendo.
  useEffect(() => { setDia(null); setBusq('') }, [dominio])
  // Al cambiar de bandeja o de modo, se muestra el período por defecto de ese modo
  const primeraCarga = useRef(true)
  useEffect(() => {
    if (primeraCarga.current) { primeraCarga.current = false; return }
    // Planillas usa la misma ventana que «Todo por decidir»: cambiar entre ambas no recarga
    const comoTodo = dominio === 'todo' || dominio === 'planillas'
    aplicarRango(dominio === 'ausencias' ? rangoAusencias() : comoTodo ? rangoTodo() : rangoPorDefecto(modoEfectivo))
  }, [modoEfectivo, dominio === 'ausencias' ? 'aus' : (dominio === 'todo' || dominio === 'planillas') ? 'todo' : 'periodo'])
  useEffect(() => { setSel(new Set()) }, [dominio, dia, busq])
  const kpisAus = useMemo(() => {
    const k = { pendiente:{n:filasAus.filter(f=>f.cat==='pendiente').length} }
    for (const c of Object.keys(AUS_CATS)) k[c] = { n: filasAus.filter(f=>f.cat===c).length }
    return k
  }, [filasAus])
  const kpis = useMemo(() => {
    const k = {}
    for (const c of Object.keys(CATS)) {
      const fs = filasHE.filter(f => enCatHE(f, c))
      k[c] = { n: fs.length, min: fs.reduce((s, f) => s + minCatHE(f, c), 0) }
    }
    // Dónde se decide lo pendiente: cada bandeja tiene su propio origen
    k.pendPor = { sal: filasHE.filter(f => f.pSal > 0).length, ent: filasHE.filter(f => f.pEnt > 0).length, ft: filasHE.filter(f => f.ftPendDia).length }
    return k
  }, [filasHE])

  // Inserción idempotente. Si la vista quedó desactualizada (otra pestaña
  // abierta, el enlace del correo, otra jefatura decidiendo el mismo día),
  // lo ya decidido se omite en vez de chocar con el índice único. Si aun así
  // hay una carrera, el 23505 se trata como "ya estaba decidido".
  async function insertarNuevas(tabla, payload, conTipo, opcionales = []) {
    if (!payload.length) return { guardadas: 0, omitidas: 0 }
    const clave = r => `${r.cod_contaline}|${r.fecha}${conTipo ? '|' + (r.tipo || 'salida') : ''}`
    const { data: ya, error: eY } = await traerTodasRes(() => supabase.from(tabla)
      .select(conTipo ? 'id,cod_contaline,fecha,tipo' : 'id,cod_contaline,fecha')
      .eq('activo', true)
      .in('cod_contaline', [...new Set(payload.map(r => r.cod_contaline))])
      .in('fecha', [...new Set(payload.map(r => r.fecha))]), ['id'])
    if (eY) throw eY
    const existentes = new Set((ya || []).map(clave))
    const nuevas = payload.filter(r => !existentes.has(clave(r)))
    let omitidas = payload.length - nuevas.length
    if (nuevas.length) {
      let { error } = await supabase.from(tabla).insert(nuevas)
      // Columnas opcionales que la base aún no tiene (SQL pendiente): se guarda
      // sin ellas antes que perder la decisión; la traza queda en la justificación.
      if (error && opcionales.length && (error.code === 'PGRST204' ||
          opcionales.some(c => String(error.message || '').includes(c)))) {
        const r2 = await supabase.from(tabla).insert(nuevas.map(r =>
          Object.fromEntries(Object.entries(r).filter(([k]) => !opcionales.includes(k)))))
        error = r2.error
      }
      if (error) {
        if (error.code !== '23505') throw error
        omitidas = payload.length   // carrera: otro usuario decidió en el mismo instante
        return { guardadas: 0, omitidas }
      }
    }
    return { guardadas: nuevas.length, omitidas }
  }
  const avisoOmitidas = n => n > 0
    ? ` · ${n} ya estaba${n===1?'':'n'} decidida${n===1?'':'s'} (vista desactualizada, se refrescó)` : ''

  // Decisión sobre llegada anticipada. Cada plan trae lo que se autoriza ese
  // día (todo, un tramo o nada). Lo aprobado va a min_extra_snapshot: es el
  // tope que paga la pre-nómina (least(min_antes, snapshot)); min_detectados y
  // aut_desde/aut_hasta dejan la traza de qué se detectó y qué tramo se aprobó.
  async function decidirEntrada(planes, justificacion) {
    try {
      const payload = planes.map(p => {
        const aut = p.decision === 'autorizada'
        return {
          cod_contaline: p.item.cod_contaline, fecha: p.item.fecha, tipo: 'entrada',
          min_extra_snapshot: aut ? p.min : p.item.minutos,
          min_detectados: p.item.minutos,
          aut_desde: aut ? p.desde : null, aut_hasta: aut ? p.hasta : null,
          decision: p.decision,
          justificacion: p.nota ? `${justificacion} (${p.nota})` : justificacion,
          validado_por: cu.id,
        }
      })
      const { guardadas, omitidas } = await insertarNuevas('asis_hhee_validaciones', payload, true,
        ['min_detectados', 'aut_desde', 'aut_hasta'])
      const minAut = planes.reduce((s, p) => s + (p.decision === 'autorizada' ? p.min : 0), 0)
      setModal(null); setSel(new Set())
      setMsg({tipo:'ok', txt:`${guardadas} día(s) registrado(s) · ${fMin(minAut)} autorizados${avisoOmitidas(omitidas)}`})
      await cargar(); onCambio?.()
    } catch (e) {
      // No dejar el modal colgado en "Guardando...": cerrar y refrescar.
      setModal(null); setMsg({tipo:'error', txt:e.message}); await cargar()
    }
  }

  // Decisión sobre horas extra al término del turno (salida). Igual que la
  // llegada anticipada: cada plan trae lo que se autoriza ese día (todo, hasta
  // completar 2 h, un tramo, unos minutos o nada). Lo aprobado va a
  // min_extra_snapshot: v_asis_hhee_dia y la pre-nómina pagan
  // least(detectado, snapshot) menos lo compensado.
  async function decidirSalida(planes, justificacion) {
    try {
      const payload = planes.map(p => {
        const aut = p.decision === 'autorizada'
        return {
          cod_contaline: p.item.cod_contaline, fecha: p.item.fecha, tipo: 'salida',
          min_extra_snapshot: aut ? p.min : p.item.min_extra_dia,
          min_detectados: p.item.min_extra_dia,
          aut_desde: aut ? p.desde : null, aut_hasta: aut ? p.hasta : null,
          decision: p.decision,
          justificacion: p.nota ? `${justificacion} (${p.nota})` : justificacion,
          validado_por: cu.id,
        }
      })
      const { guardadas, omitidas } = await insertarNuevas('asis_hhee_validaciones', payload, true,
        ['min_detectados', 'aut_desde', 'aut_hasta'])
      const minAut = planes.reduce((s, p) => s + (p.decision === 'autorizada' ? p.min : 0), 0)
      const nRech = planes.filter(p => p.decision !== 'autorizada').length
      setModal(null); setSel(new Set())
      setMsg({tipo:'ok', txt:`${guardadas} jornada(s) registrada(s) · ${fMin(minAut)} autorizados${nRech ? ` · ${nRech} rechazada(s)` : ''}${avisoOmitidas(omitidas)}`})
      await cargar(); onCambio?.()
    } catch(e) {
      setModal(null); setMsg({tipo:'error', txt:e.message}); await cargar()
    }
  }

  // Fuera de turno: mismo registro que la bandeja "Trabajo fuera de turno". Devuelve el error, si hubo.
  async function decidirFT(fila, { decision, min, motivo }) {
    const { error } = await supabase.from('asis_fuera_turno_decisiones').insert({
      cod_contaline: fila.cod_contaline, fecha: String(fila.fecha).slice(0, 10), decision, minutos_autorizados: min,
      min_trabajados_snapshot: fila.min_ft_trab ?? null, motivo: motivo || null,
      decidido_por: cu?.nombre || null, decidido_por_id: cu?.id ? String(cu.id) : null,
    })
    if (error) return /row-level security/i.test(error.message)
      ? 'No tienes permiso para decidir sobre este trabajador (las horas de una jefatura las decide su superior).' : error.message
    setModal(null)
    setMsg({ tipo:'ok', txt: decision === 'horas_extra' ? `Fuera de turno: ${fMin(min)} se pagan como horas extra` : decision === 'era_su_turno' ? 'Fuera de turno: jornada normal, sin pago extra' : 'Fuera de turno: no corresponde pagar' })
    await cargar(); onCambio?.()
    return null
  }

  async function anular(f) {
    if (!window.confirm(`¿Anular la validación de ${f.nombre} del ${fFecha(f.fecha)}? Volverá a estado pendiente.`)) return
    try {
      const { error } = await supabase.from('asis_hhee_validaciones')
        .update({ activo:false, anulado_por: cu.id, anulado_at: new Date().toISOString() })
        .eq('id', f.val.id)
      if (error) throw error
      await cargar(); onCambio?.()
    } catch(e) { setMsg({tipo:'error', txt:e.message}) }
  }

  const toggleSel = key => setSel(prev => { const n = new Set(prev); n.has(key)?n.delete(key):n.add(key); return n })
  const selItems = useMemo(() => pendientes.filter(p=>sel.has(p.key)), [pendientes, sel])
  const selAus   = useMemo(() => ausPendientes.filter(p=>sel.has(p.key)), [ausPendientes, sel])

  // Cambiar una ausencia ya clasificada: la anterior queda anulada, con quién y cuándo, y se guarda la nueva.
  async function reclasificarAus(f, clasificacion, justificacion, archivo) {
    try {
      const respaldo = await subirRespaldoAus(f.cod_contaline, archivo)
      const { data, error } = await supabase.from('asis_ausencias')
        .update({ activo:false, anulado_por:cu.id, anulado_at:new Date().toISOString() }).eq('id', f.ges.id).eq('activo', true).select('id')
      if (error) throw error
      if (!data?.length) throw new Error('Otra persona la cambió recién. La lista se actualizó.')
      const { error: e2 } = await supabase.from('asis_ausencias').insert({ cod_contaline:f.cod_contaline, fecha:f.fecha, workshift_name:f.workshift_name||null, clasificacion, justificacion, gestionado_por:cu.id, ...respaldo })
      if (e2) { await supabase.from('asis_ausencias').update({ activo:true, anulado_por:null, anulado_at:null }).eq('id', f.ges.id); throw e2 }
      setModal(null)
      setMsg({ tipo:'ok', txt:`${f.nombre}, ${fFecha(f.fecha)}: ahora es ${AUS_CATS[clasificacion].l.toLowerCase()}.` })
      await cargar(); onCambio?.()
    } catch(e) { setModal(null); setMsg({tipo:'error', txt:e.message}); await cargar() }
  }
  async function gestionarAus(items, clasificacion, justificacion, archivo) {
    try {
      const respaldo = await subirRespaldoAus(items[0]?.cod_contaline, archivo)
      const payload = items.map(a => ({
        cod_contaline: a.cod_contaline, fecha: a.fecha, workshift_name: a.workshift_name || null,
        clasificacion, justificacion, gestionado_por: cu.id, ...respaldo,
      }))
      const { guardadas, omitidas } = await insertarNuevas('asis_ausencias', payload, false)
      setModal(null); setSel(new Set())
      setMsg({tipo:'ok', txt:`${guardadas} ausencia(s) clasificada(s) como ${AUS_CATS[clasificacion].l}${avisoOmitidas(omitidas)}`})
      await cargar(); onCambio?.()
    } catch(e) {
      setModal(null); setMsg({tipo:'error', txt:e.message}); await cargar()
    }
  }
  async function anularAus(f) {
    if (!window.confirm(`¿Anular la gestión de ${f.nombre} del ${fFecha(f.fecha)}? Volverá a falta pendiente.`)) return
    try {
      const { error } = await supabase.from('asis_ausencias')
        .update({ activo:false, anulado_por:cu.id, anulado_at:new Date().toISOString() }).eq('id', f.ges.id)
      if (error) throw error
      await cargar(); onCambio?.()
    } catch(e) { setMsg({tipo:'error', txt:e.message}) }
  }

  // ─── Exports del reporte ───
  // Encabezado común de los reportes: período, alcance, quién y cuándo.
  function ctxReporte() {
    const nomSuc = id => sucursales.find(x => x.id === id)?.nombre || id
    const equipo = Array.isArray(scopeCods) || scopeSuc === '__equipo__'
    const sucSel = equipo ? null : scopeSuc || (fil.sucursal !== 'todas' ? fil.sucursal : null)
    const t = new Date(), d2 = n => String(n).padStart(2, '0')
    const slug = x => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return {
      periodo: etiquetaPeriodo(fil.desde, fil.hasta),
      alcance: equipo ? 'Tu equipo (organigrama)' : sucSel ? `Sucursal ${nomSuc(sucSel)}` : 'Todas las sucursales',
      generado: `${d2(t.getDate())}-${d2(t.getMonth() + 1)}-${t.getFullYear()} ${d2(t.getHours())}:${d2(t.getMinutes())}${cu?.nombre ? ` · ${cu.nombre}` : ''}`,
      sufijo: `${fil.desde}_${fil.hasta}${sucSel ? '_' + slug(nomSuc(sucSel)) : ''}`,
    }
  }

  // Horas extra: las mismas filas del reporte en pantalla (salida + entrada +
  // fuera de turno, criterio de la pre-nómina).
  function exportXLSX() {
    if (!filasHE.length) { setMsg({ tipo:'error', txt:'No hay horas extra en el período para exportar.' }); return }
    const c = ctxReporte()
    try {
      descargarXLSX(hojasHHEE(filasHE, { cargos, noms: nomValidadores, periodo: c.periodo, alcance: c.alcance, generado: c.generado, avisoFT: errHE }),
        `horas_extra_${c.sufijo}.xlsx`, { titulo: 'Reporte de horas extra', autor: cu?.nombre })
    } catch (e) { setMsg({ tipo:'error', txt:`No se pudo generar el Excel: ${e.message}` }) }
  }

  function exportPDF() {
    const doc = new jsPDF({ orientation:'landscape', unit:'mm', format:'a4' })
    const azul = [26,26,46], c = ctxReporte()
    doc.setFillColor(...azul); doc.rect(0,0,297,22,'F')
    doc.setTextColor(255,255,255); doc.setFontSize(12); doc.setFont(undefined,'bold')
    doc.text('REPORTE DE HORAS EXTRAORDINARIAS — SALIDA, ENTRADA Y FUERA DE TURNO', 14, 10)
    doc.setFontSize(8); doc.setFont(undefined,'normal')
    doc.text(`Outlet de Puertas SpA · ${c.periodo} · ${c.alcance} · Criterio de la pre-nómina · Tope diario: 2h`, 14, 16)
    doc.setTextColor(0,0,0)
    // La fuente estándar del PDF no trae "≤": se escribe en palabras
    const pdfTxt = x => String(x).replace(/≤/g, 'hasta'), fz = m => m ? fMin(m) : '—'
    const res = resumenTrabajador(filasHE)
    const t = res.reduce((a, x) => ({ sal:a.sal + x.sal, ent:a.ent + x.ent, ft:a.ft + x.ft, tot:a.tot + x.tot }), { sal:0, ent:0, ft:0, tot:0 })

    doc.autoTable({ startY: 27, theme:'grid', headStyles:{fillColor:azul,fontSize:8.5}, styles:{fontSize:8.5},
      head: [['Categoría','Días','Horas']],
      body: [...Object.entries(CATS).map(([k,cc]) => [pdfTxt(cc.l), kpis[k].n, fMin(kpis[k].min)]),
        [`Total autorizado · salida ${fMin(t.sal)} · entrada ${fMin(t.ent)} · fuera de turno ${fMin(t.ft)}`, '', fMin(t.tot)]] })

    doc.autoTable({ startY: doc.lastAutoTable.finalY + 4, theme:'grid',
      headStyles:{fillColor:azul,fontSize:8}, styles:{fontSize:7.5},
      head: [['Trabajador','Suc.','Días','Salida','Entrada','F. turno','Hrs autorizadas','Al 1,5','Al 1,8','Pendientes','Rechazadas']],
      body: res.map(r => [r.nombre, r.sucursal_id, r.n, fz(r.sal), fz(r.ent), fz(r.ft), fz(r.tot), fz(r.t15), fz(r.t18),
        r.pendiente.n ? `${r.pendiente.n} (${fMin(r.pendiente.min)})` : '—', r.rechazada.n ? `${r.rechazada.n} (${fMin(r.rechazada.min)})` : '—'])})

    doc.autoTable({ startY: doc.lastAutoTable.finalY + 4, theme:'grid',
      headStyles:{fillColor:azul,fontSize:8}, styles:{fontSize:7},
      head: [['Fecha','Trabajador','Salida','Entrada','F. turno','HE del día','Estado','Justificación','Validó']],
      body: filasHE.map(f => [
        fFecha(f.fecha), f.nombre, parteHE(f,'sal')?.t || '—', parteHE(f,'ent')?.t || '—', parteHE(f,'ft')?.t || '—',
        f.feriado ? 'Feriado' : `${fz(f.tot)}${f.pend ? ` (+${fMin(f.pend)} por decidir)` : ''}`,
        f.feriado ? 'Feriado, se paga aparte' : Object.entries(CATS).filter(([k]) => enCatHE(f, k)).map(([, cc]) => pdfTxt(cc.l)).join(', '),
        justifHE(f).map(([o, x]) => `${o}: ${x}`).join(' · ') || '—', decidioHE(f, nomValidadores) || '—',
      ])})

    doc.setFontSize(6.5); doc.setTextColor(120)
    doc.text('Generado por el ERP Outlet de Puertas · Horas extra = salida + llegada anticipada + fuera de turno autorizados (criterio de la pre-nómina). Tramo diario: 2 h al 1,5 y el exceso al 1,8.', 14, 205)
    doc.save(`horas_extra_${c.sufijo}.pdf`)
  }

  function exportAusXLSX() {
    const ws = XLSX.utils.json_to_sheet(filasAus.map(f => ({
      Fecha:f.fecha, Trabajador:f.nombre, Sucursal:f.sucursal_id, Turno:f.workshift_name||'',
      Clasificación: f.cat==='pendiente' ? 'Pendiente (falta por defecto)' : AUS_CATS[f.cat].l,
      Justificada: f.cat==='pendiente' ? 'No' : (AUS_CATS[f.cat].justificada ? 'Sí' : 'No'),
      Justificación: f.ges?.justificacion || (f.porNovedad ? 'Novedad registrada en Dotación' : ''), 'Gestionado por': f.ges?(nomValidadores[f.ges.gestionado_por]||f.ges.gestionado_por):(f.porNovedad?'Automático (Dotación)':''),
    })))
    const wsR = XLSX.utils.json_to_sheet(resumenAus(filasAus).map(r => ({ Trabajador:r.nombre, Sucursal:r.sucursal_id, Injustificadas:r.falta_injustificada, 'Por clasificar':r.pendiente, Justificadas:r.justificadas||0,
      'Otro motivo':r.otro, Licencias:r.licencia_medica, 'Permiso con goce':r.permiso_con_goce, 'Permiso sin goce':r.permiso_sin_goce, Vacaciones:r.vacaciones, 'Total días':r.n })))
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, wsR, 'Por trabajador'); XLSX.utils.book_append_sheet(wb, ws, 'Ausencias')
    XLSX.writeFile(wb, `ausencias_${fil.desde}_${fil.hasta}.xlsx`)
  }
  function exportAusPDF() {
    const doc = new jsPDF({ orientation:'landscape', unit:'mm', format:'a4' })
    const azul=[26,26,46]
    doc.setFillColor(...azul); doc.rect(0,0,297,22,'F')
    doc.setTextColor(255,255,255); doc.setFontSize(12); doc.setFont(undefined,'bold')
    doc.text('REPORTE DE AUSENCIAS', 14, 10)
    doc.setFontSize(8); doc.setFont(undefined,'normal')
    doc.text(`Outlet de Puertas SpA · Período ${fFecha(fil.desde)} a ${fFecha(fil.hasta)}${scopeSuc && scopeSuc !== '__equipo__' ?` · Sucursal ${scopeSuc}`:''} · Ausencia = día con turno sin marcas`, 14, 16)
    doc.setTextColor(0,0,0)
    const cats = ['pendiente',...Object.keys(AUS_CATS)]
    const lbl = k => k==='pendiente'?AUS_PEND.l:AUS_CATS[k].l
    doc.autoTable({ startY:27, theme:'grid', headStyles:{fillColor:azul,fontSize:8.5}, styles:{fontSize:8.5},
      head:[['Clasificación','Días']], body: cats.map(k=>[lbl(k), (kpisAus[k]?.n||0)]) })
    doc.autoTable({ startY:doc.lastAutoTable.finalY+4, theme:'grid', headStyles:{fillColor:azul,fontSize:8}, styles:{fontSize:7.5},
      head:[['Trabajador','Suc.','Injustificadas','Por clasificar','Justificadas','Otro motivo','Licencias','Perm. c/goce','Perm. s/goce','Vacaciones','Total']],
      body: resumenAus(filasAus).map(r=>[r.nombre, r.sucursal_id, r.falta_injustificada, r.pendiente, r.justificadas||0, r.otro, r.licencia_medica, r.permiso_con_goce, r.permiso_sin_goce, r.vacaciones, r.n]) })
    doc.autoTable({ startY:doc.lastAutoTable.finalY+4, theme:'grid', headStyles:{fillColor:azul,fontSize:8}, styles:{fontSize:7},
      head:[['Fecha','Trabajador','Turno','Clasificación','Justificación','Gestionó']],
      body: filasAus.map(f=>[fFecha(f.fecha), f.nombre, f.workshift_name||'', f.cat==='pendiente'?AUS_PEND.l:AUS_CATS[f.cat].l, f.ges?.justificacion||'—', f.ges?(nomValidadores[f.ges.gestionado_por]||f.ges.gestionado_por):'—']) })
    doc.setFontSize(6.5); doc.setTextColor(120)
    doc.text('Generado por el ERP Outlet de Puertas · Las ausencias no gestionadas se contabilizan como falta injustificada por defecto.', 14, 205)
    doc.save(`ausencias_${fil.desde}_${fil.hasta}.pdf`)
  }

  // Reporte Excel de llegada anticipada: el período completo dentro del alcance
  // del usuario. Los filtros de día y persona de la bandeja no se aplican,
  // igual que en los demás reportes (en el Excel queda el autofiltro).
  function exportEntXLSX() {
    if (!filasEnt.length) return
    const c = ctxReporte()
    try {
      descargarXLSX(
        hojasLlegadas(filasEnt, { cargos, noms: nomValidadores, periodo: c.periodo, alcance: c.alcance, generado: c.generado }),
        `llegadas_anticipadas_${c.sufijo}.xlsx`,
        { titulo: 'Reporte de llegadas anticipadas', autor: cu?.nombre })
    } catch (e) { setMsg({ tipo:'error', txt:`No se pudo generar el Excel: ${e.message}` }) }
  }

  // Selector de dominio. «Planillas» (01-12-2026): planillas por jefatura para llenar
  // en Excel o firmar en PDF, y carga de las devueltas (AsisPlanillas).
  const selectorDominio = (
      <div style={{display:'flex',gap:2,background:'var(--bg-app)',border:'1px solid var(--border)',borderRadius:10,padding:3,width:'fit-content',marginBottom:14}}>
        <button onClick={()=>{setDominio('todo');setVista('validacion');setSel(new Set())}} style={{...tabB,padding:'8px 16px', ...(dominio==='todo'?tabBOn:{})}}>
          Todo por decidir {dominio==='todo' && todoItems.length>0 && <B n={todoItems.length} c='#9A3412'/>}
        </button>
        <button onClick={()=>{setDominio('hhee');setVista('validacion');setSel(new Set())}} style={{...tabB,padding:'8px 16px', ...(dominio==='hhee'?tabBOn:{})}}>
          Horas extra {pendientes.length>0 && <B n={pendientes.length}/>}
        </button>
        <button onClick={()=>{setDominio('entrada');setVista('validacion');setSel(new Set())}} style={{...tabB,padding:'8px 16px', ...(dominio==='entrada'?tabBOn:{})}}>
          Llegada anticipada {entPendientes.length>0 && <B n={entPendientes.length} c='#B25E09'/>}
        </button>
        <button onClick={()=>{setDominio('ausencias');setVista('validacion');setSel(new Set())}} style={{...tabB,padding:'8px 16px', ...(dominio==='ausencias'?tabBOn:{})}}>
          Ausencias {ausPendientes.length>0 && <B n={ausPendientes.length} c='#FF3B30'/>}
        </button>
        {(puedeValidar || puedeAusencia) && (
          <button onClick={()=>{setDominio('planillas');setSel(new Set())}} style={{...tabB,padding:'8px 16px', ...(dominio==='planillas'?tabBOn:{})}}
            title='Planillas por jefatura (Excel para llenar o PDF para firmar) y carga de las devueltas'>
            Planillas
          </button>
        )}
      </div>
  )
  if (dominio === 'planillas') return (
    <div>
      {selectorDominio}
      <AsisPlanillas cu={cu} onCambio={() => { cargar(); onCambio?.() }}/>
    </div>
  )

  return (
    <div>
      {selectorDominio}

      {/* Sub-tabs + filtros */}
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:10,marginBottom:14}}>
        <div style={{display:'flex',gap:2,background:'var(--bg-surface)',border:'1px solid var(--border)',borderRadius:10,padding:3}}>
          {dominio === 'todo' ? (<>
            <button onClick={()=>setVistaTodo('actual')} style={{...tabB, ...(vistaTodo==='actual'?tabBOn:{})}}>
              Período actual {todoAct.length>0 && <span style={{marginLeft:6,fontSize:10,fontWeight:800,padding:'1px 7px',borderRadius:100,background:'#FF950020',color:'#FF9500'}}>{todoAct.length}</span>}
            </button>
            <button onClick={()=>setVistaTodo('anteriores')} style={{...tabB, ...(vistaTodo==='anteriores'?tabBOn:{})}}>
              Períodos anteriores {todoAnt.length>0 && <span style={{marginLeft:6,fontSize:10,fontWeight:800,padding:'1px 7px',borderRadius:100,background:'#B4231820',color:'#B42318'}}>{todoAnt.length}</span>}
            </button>
          </>) : (
          <button onClick={()=>{setVista('validacion');setFiltroCat(null)}} style={{...tabB, ...(vista==='validacion'?tabBOn:{})}}>
            Por decidir {pendDominio.length>0 && <span style={{marginLeft:6,fontSize:10,fontWeight:800,padding:'1px 7px',borderRadius:100,background:'#FF950020',color:'#FF9500'}}>{pendDominio.length}</span>}
          </button>)}
          {dominio !== 'entrada' && dominio !== 'todo' && (
            <button onClick={()=>{setVista('reporte');setFiltroCat(null)}} style={{...tabB, ...(vista==='reporte'?tabBOn:{})}}>Reporte</button>
          )}
        </div>
        <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
          {dominio === 'todo' ? (
            <span style={{fontSize:12,color:'var(--text-muted)'}}>{vistaTodo === 'actual'
              ? <>Período actual: desde el <b>{fFecha(corteTodo)}</b> hasta hoy</>
              : <>Períodos ya pagados: <b>{fFecha(fil.desde)}</b> al <b>{fFecha(diaAntes(corteTodo))}</b></>}</span>
          ) : (<>
          <SelectorPeriodo modo={modoEfectivo} fijo={dominio === 'ausencias'}
            onModo={setModoPer} fil={fil} onRango={aplicarRango}/>
          <input type='date' value={fil.desde} onChange={e=>setFil(f=>({...f,desde:e.target.value}))} style={inp}/>
          <span style={{color:'var(--text-muted)',fontSize:12}}>→</span>
          <input type='date' value={fil.hasta} onChange={e=>setFil(f=>({...f,hasta:e.target.value}))} style={inp}/>
          </>)}
          {!scopeSuc && (
            <select value={fil.sucursal} onChange={e=>setFil(f=>({...f,sucursal:e.target.value}))} style={inp}>
              <option value='todas'>Todas las sucursales</option>
              {sucursales.map(s=><option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          )}
        </div>
      </div>

      {(() => {
        const propias = [...filas, ...filasEnt].filter(f => f.cat === 'pendiente' && !f.mesCerrado
          && jefaturas[f.cod_contaline]?.userId === cu?.id && f.reservadoA)
        if (!propias.length) return null
        return (
          <div style={{marginBottom:12,padding:'9px 14px',borderRadius:8,fontSize:12.5,
            background:'var(--bg-surface)',border:'1px solid var(--border)',color:'var(--text-muted)'}}>
            Tus propias horas ({propias.length} día{propias.length===1?'':'s'}) no aparecen para decidir:
            las valida <b style={{color:'var(--text)'}}>{propias[0].reservadoA}</b>.
          </div>
        )
      })()}

      {msg && (
        <div style={{marginBottom:12,padding:'9px 14px',borderRadius:8,fontSize:13,
          background: msg.tipo==='error'?'#FF3B3012':'#34C75912',
          border:`1px solid ${msg.tipo==='error'?'#FF3B3040':'#34C75940'}`,
          display:'flex',justifyContent:'space-between'}}>
          <span>{msg.txt}</span>
          <button onClick={()=>setMsg(null)} style={{background:'none',border:'none',cursor:'pointer',color:'var(--text-muted)'}}>✕</button>
        </div>
      )}

      {pendAntes && (dominio === 'hhee' ? pendAntes.sal : dominio === 'entrada' ? pendAntes.ent : 0) > 0 && (
        <div style={{marginBottom:12,padding:'9px 14px',borderRadius:10,fontSize:12.5,display:'flex',alignItems:'center',gap:12,flexWrap:'wrap',
          background:'#FFFAF2',border:'1px solid #F5D3A4',borderLeft:'4px solid #B25E09'}}>
          <span style={{flex:1,minWidth:260}}>
            {(() => { const k = dominio === 'hhee' ? pendAntes.sal : pendAntes.ent, uno = k === 1
              return <><b>{k} {dominio === 'hhee' ? (uno ? 'día con horas extra de salida' : 'días con horas extra de salida') : (uno ? 'llegada anticipada' : 'llegadas anticipadas')}</b>{uno ? ' sigue' : ' siguen'}</> })()}
            {' '}sin decidir en períodos anteriores (desde el {fFecha(pendAntes.desde)}). Si se autorizan, se pagan como ajuste en la liquidación siguiente.
          </span>
          <button onClick={() => setFil(f => ({ ...f, desde: pendAntes.desde }))} style={btnSec}>Incluirlos en la bandeja</button>
        </div>
      )}

      {/* KPIs — dependen del dominio */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:10,marginBottom:16}}>
        {dominio==='todo' ? <KpisTodo items={todoVis} filtro={filtroTodo} setFiltro={setFiltroTodo}
            sub={vistaTodo === 'actual' ? 'en el período actual' : 'de períodos ya pagados'}/> :
         dominio==='hhee' ? Object.entries(CATS).map(([k,c])=>(
          <button key={k} onClick={()=>{ setVista('reporte'); setFiltroCat(k) }}
            title="Ver estas jornadas en el reporte"
            style={{textAlign:'left',cursor:'pointer',background:'var(--bg-surface)',
              border:`1px solid ${filtroCat===k?c.c:`${c.c}35`}`,borderLeft:`4px solid ${c.c}`,borderRadius:10,padding:'10px 14px',
              boxShadow: filtroCat===k?`0 0 0 2px ${c.c}30`:'none',transition:'box-shadow .15s'}}>
            <div style={{fontSize:10.5,fontWeight:800,color:c.c,textTransform:'uppercase',letterSpacing:'0.04em'}}>{c.ic} {c.l}</div>
            <div style={{fontSize:22,fontWeight:800,marginTop:3}}>{kpis[k]?.n ?? 0}
              <span style={{fontSize:12,fontWeight:600,color:'var(--text-muted)',marginLeft:8}}>{fMin(kpis[k]?.min||0)}</span>
            </div>
            {k === 'pendiente' && kpis.pendPor && kpis[k]?.n > 0 && (
              <div style={{fontSize:10.5,color:'var(--text-muted)',marginTop:2}}>
                {[['sal','salida'],['ent','entrada'],['ft','fuera de turno']].filter(([o]) => kpis.pendPor[o]).map(([o, l]) => `${l} ${kpis.pendPor[o]}`).join(' · ')}
              </div>
            )}
            <div style={{fontSize:10,color:'var(--accent)',marginTop:3,fontWeight:600}}>Ver en reporte →</div>
          </button>
        )) : dominio==='entrada' ? (
          [['pendiente','Por decidir','#8E8E93'],['autorizada','Autorizadas por la jefatura','#1E7A44'],['rechazada','No requeridas','#B25E09']]
          .map(([k,l,c]) => {
            const fs = filasEnt.filter(f => f.cat === k && (k !== 'pendiente' || !f.cerrado))
            const parc = k === 'autorizada' ? fs.filter(f => f.parcial).length : 0
            return (
              <div key={k} style={{background:'var(--bg-surface)',border:`1px solid ${c}35`,borderLeft:`4px solid ${c}`,
                borderRadius:10,padding:'10px 14px'}}>
                <div style={{fontSize:10.5,fontWeight:800,color:c,textTransform:'uppercase',letterSpacing:'0.04em'}}>{l}</div>
                <div style={{fontSize:22,fontWeight:800,marginTop:3}}>{fs.length}
                  <span style={{fontSize:12,fontWeight:600,color:'var(--text-muted)',marginLeft:8}}>{fMin(fs.reduce((a,f)=>a+(k==='autorizada' ? (f.minAut||0) : (f.minutos||0)),0))}</span>
                </div>
                {parc > 0 && <div style={{fontSize:11,color:'var(--text-muted)',marginTop:2}}>{parc} parcial{parc===1?'':'es'} · {fMin(fs.reduce((a,f)=>a+(f.minutos||0),0))} detectados</div>}
              </div>
            )
          })
        ) : (
          [['pendiente',AUS_PEND],...Object.entries(AUS_CATS)].map(([k,c])=>(
            <button key={k} onClick={()=>{ setVista('reporte'); setFiltroCat(k) }}
              title="Ver estos días en el reporte"
              style={{textAlign:'left',cursor:'pointer',background:'var(--bg-surface)',
                border:`1px solid ${filtroCat===k?c.c:`${c.c}35`}`,borderLeft:`4px solid ${c.c}`,borderRadius:10,padding:'10px 14px',
                boxShadow: filtroCat===k?`0 0 0 2px ${c.c}30`:'none',transition:'box-shadow .15s'}}>
              <div style={{fontSize:10.5,fontWeight:800,color:c.c,textTransform:'uppercase',letterSpacing:'0.04em'}}>{c.ic} {c.l}</div>
              <div style={{fontSize:22,fontWeight:800,marginTop:3}}>{kpisAus[k]?.n ?? 0}<span style={{fontSize:12,fontWeight:600,color:'var(--text-muted)',marginLeft:6}}>días</span></div>
              <div style={{fontSize:10,color:'var(--accent)',marginTop:3,fontWeight:600}}>Ver en reporte →</div>
            </button>
          ))
        )}
      </div>

      {(!cargando || entVivo) && dominio !== 'todo' && (vista === 'validacion' || dominio === 'entrada') && (
        <BarraFiltro dia={dia} setDia={setDia} busq={busq} setBusq={setBusq}
          pendientes={pendDominio} visibles={pendVisibles}
          puede={dominio==='ausencias' ? puedeAusencia : puedeValidar}
          onSeleccionarVisibles={() => setSel(new Set(pendVisibles.map(p => p.key)))}/>
      )}

      {cargando && !entVivo ? <div style={{padding:50,textAlign:'center',color:'var(--text-muted)'}}>Cargando…</div> :
       dominio === 'todo' ? (
         <VistaTodo items={todoVis} puede={puedeValidar} filtro={filtroTodo} setFiltro={setFiltroTodo} cargos={cargos}
           vacio={vistaTodo === 'actual' ? 'Nada por decidir en el período actual.' : 'Nada pendiente de períodos anteriores.'}
           aviso={vistaTodo === 'anteriores' && todoAnt.length > 0
             ? `Estos días quedaron sin decidir en períodos ya pagados (${fFecha(fil.desde)} al ${fFecha(diaAntes(corteTodo))}). Si se autorizan, se pagan como ajuste en la liquidación siguiente.` : null}
           otros={vistaTodo === 'actual' && todoAnt.length > 0 ? { n: todoAnt.length, ir: () => setVistaTodo('anteriores') } : null}
           onSal={(it, dec) => setModal({ tipo:'hhee', decision:dec, items:[it] })}
           onEnt={(it, modo) => setModal({ tipo:'entrada', modo, items:[it] })}
           onFt={(fila, dec) => setModal({ tipo:'ft', fila, decision:dec })}
           onFicha={(cod,nom)=>setFicha({cod,nombre:nom})}/>
       ) : dominio === 'entrada' ? (
         <VistaEntrada filas={filasEntV} pendientes={entPendV} puede={puedeValidar}
           sel={sel} toggleSel={toggleSel} selItems={selEnt} setSel={setSel}
           onDecidir={(items,modo)=>setModal({ tipo:'entrada', modo, items })}
           onAnular={anular} cargos={cargos}
           onFicha={(cod,nom)=>setFicha({cod,nombre:nom})} noms={nomValidadores}
           onXLSX={exportEntXLSX} nPeriodo={filasEnt.length}/>
       ) : dominio === 'hhee' ? (
         vista === 'validacion'
          ? <VistaValidacion filas={filasV} pendientes={pendientesV} puedeValidar={puedeValidar}
              sel={sel} toggleSel={toggleSel} selItems={selItems} setSel={setSel}
              onDecidir={(items,dec)=>setModal({ tipo:'hhee', decision:dec, items })}
              onAnular={anular} nomValidadores={nomValidadores}
              onFicha={(cod,nom)=>setFicha({cod,nombre:nom})}/>
          : <VistaReporte filas={filasHE} nomValidadores={nomValidadores} onXLSX={exportXLSX} onPDF={exportPDF} catInicial={filtroCat} avisoFT={errHE}
              rango={fil} onFicha={(cod,nom)=>setFicha({cod,nombre:nom})}/>
       ) : (
         vista === 'validacion'
          ? <VistaAusencias filas={filasAusV} pendientes={ausPendV} puede={puedeAusencia}
              sel={sel} toggleSel={toggleSel} selItems={selAus} setSel={setSel}
              onGestionar={(items)=>setModal({ tipo:'aus', items })} onCambiar={f=>setModal({ tipo:'aus', items:[f], cambio:true })}
              onAnular={anularAus} noms={nomValidadores}
              onFicha={(cod,nom)=>setFicha({cod,nombre:nom})}
              onAcuse={(f)=>setAcuse({cod:f.cod_contaline, nombre:f.nombre, fecha:f.fecha, tipoAlerta:'sin_marcas'})}/>
          : <VistaReporteAus filas={filasAus} noms={nomValidadores} onXLSX={exportAusXLSX} onPDF={exportAusPDF} catInicial={filtroCat}/>
       )}

      {ficha && <AsisFicha cod={ficha.cod} nombre={ficha.nombre} onCerrar={()=>setFicha(null)}/>}
      {acuse && <AsisAcuse cu={cu} cod={acuse.cod} nombre={acuse.nombre} fecha={acuse.fecha}
                  tipoAlerta={acuse.tipoAlerta} onCerrar={()=>setAcuse(null)} onListo={cargar}/>}

      {modal?.tipo==='ft' && (
        <ModalFueraTurno fila={modal.fila} decision={modal.decision} onCerrar={()=>setModal(null)}
          onConfirmar={d => decidirFT(modal.fila, d)}/>
      )}
      {modal?.tipo==='hhee' && (
        <ModalSalida items={modal.items} modoInicial={modal.decision === 'rechazada' ? 'nada' : null}
          onCerrar={()=>setModal(null)}
          onConfirmar={(planes, just)=>decidirSalida(planes, just)}/>
      )}
      {modal?.tipo==='entrada' && (
        <ModalEntrada items={modal.items} modoInicial={modal.modo}
          onCerrar={()=>setModal(null)}
          onConfirmar={(planes, just)=>decidirEntrada(planes, just)}/>
      )}
      {modal?.tipo==='aus' && (
        <ModalAusencia items={modal.items} cambio={modal.cambio}
          onCerrar={()=>setModal(null)}
          onConfirmar={(clasif,just,archivo)=>modal.cambio ? reclasificarAus(modal.items[0], clasif, just, archivo) : gestionarAus(modal.items, clasif, just, archivo)}/>
      )}
    </div>
  )
}


// ─── Vista: llegada anticipada ────────────────────────────────────────────────
// Criterio: llegar antes del turno no genera horas extraordinarias por sí solo.
// Solo las genera si la jefatura las requirió (Art. 32 CT: pacto previo). La
// jefatura decide cuánto: todo, un rango horario, una cantidad de minutos o
// nada; el resto queda como no requerido. Cada día se muestra con su contexto
// completo (turno, presencia, colación, salida) para decidir sabiendo qué pasó.
// Lo aprobado se guarda en min_extra_snapshot: es el tope que paga la
// pre-nómina (fn_asis_prenomina_calc: least(min_antes, snapshot)).

const LT = { turno:'#16213E', presencia:'#A9AFB9', antes:'#B25E09', aut:'#1E7A44', despues:'#6941C6', salida:'#B42318' }
const RAYADO = c => `repeating-linear-gradient(135deg, ${c} 0 2px, transparent 2px 5px)`
const DEF_NADA = 'No requerida por la jefatura.'
const DIAS_LARGO = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado']
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s
const fDiaLargo = iso => {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  return `${DIAS_LARGO[new Date(y, m - 1, d).getDay()]} ${d} de ${MESES_L[m - 1]}`
}
// Workera trae nombres en MAYÚSCULAS, minúsculas o mezcla: se muestran parejos
const nombreProp = s => String(s || '').toLowerCase()
  .replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
  .replace(/ (De|Del|La|Las|Los|Y) /g, w => w.toLowerCase())

// Minuto del día (desde las 00:00 de `fecha`) de un timestamp sin zona
// 'YYYY-MM-DDTHH:MM:SS'. Se lee del texto para no depender de la zona horaria
// del navegador; si cruza medianoche pasa de 1440.
const minDia = (ts, fecha) => {
  if (!ts || !fecha) return null
  const [d, t = '00:00:00'] = String(ts).replace(' ', 'T').split('T')
  const [y, m, dd] = d.split('-').map(Number)
  const [hh = 0, mi = 0, ss = 0] = t.slice(0, 8).split(':').map(Number)
  const [fy, fm, fd] = String(fecha).slice(0, 10).split('-').map(Number)
  if ([y, m, dd, fy, fm, fd, hh, mi].some(Number.isNaN)) return null
  return Math.round((Date.UTC(y, m - 1, dd) - Date.UTC(fy, fm - 1, fd)) / 86400000) * 1440 + hh * 60 + mi + (ss || 0) / 60
}
// 'HH:MM' de un minuto del día (trunca los segundos, como el reloj control)
const hhmm = m => {
  if (m == null || Number.isNaN(m)) return '—'
  const t = Math.floor(m + 1e-6)
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}
const deHHMM = s => {
  const r = /^(\d{1,2}):(\d{2})/.exec(String(s || ''))
  return r ? Number(r[1]) * 60 + Number(r[2]) : null
}

// Minutos de entrada que paga la pre-nómina: lo aprobado (snapshot) con tope
// en lo detectado. Mismo criterio que fn_asis_prenomina_calc.
const minAutorizados = (val, detectados) =>
  val?.decision === 'autorizada' ? Math.min(detectados || 0, val.min_extra_snapshot ?? detectados ?? 0) : 0

// Qué se autoriza un día según la regla. El tramo autorizable es
// [llegada, inicio del turno]: lo que la regla pida fuera de ese tramo no cuenta.
// regla = { modo:'todo'|'rango'|'minutos'|'nada', desde, hasta (null = inicio
// del turno), minutos } con horas en minutos del día.
function planDia(f, regla) {
  const det = f.minutos || 0
  if (!regla?.modo || regla.modo === 'nada') return { decision:'rechazada', min:0 }
  const lleg = minDia(f.entrada_real, f.fecha), ini = minDia(f.entrada_esperada, f.fecha)
  if (lleg == null || ini == null || lleg >= ini)
    return regla.modo === 'todo' ? { decision:'autorizada', min:det }
      : { decision:'rechazada', min:0, nota:'sin horas de marcaje para calcular el tramo' }
  let a = lleg, b = ini
  if (regla.modo === 'rango') { a = Math.max(lleg, regla.desde ?? lleg); b = Math.min(ini, regla.hasta ?? ini) }
  else if (regla.modo === 'minutos') a = Math.max(lleg, ini - Math.max(0, regla.minutos || 0))
  // Tramo completo: se usan los minutos del motor (la vista redondea los segundos)
  const completo = a <= lleg + 1e-6 && b >= ini - 1e-6
  const min = completo ? det : Math.max(0, Math.min(det, Math.round(b - a)))
  if (min <= 0) return { decision:'rechazada', min:0, nota:'sin minutos dentro del tramo autorizado' }
  return { decision:'autorizada', min, desde:a, hasta:b,
    nota: min < det ? `autorizado ${hhmm(a)}–${hhmm(b)}: ${fMin(min)} de ${fMin(det)}` : null }
}

// Horas extra que quedarían ese día para la pre-nómina: la entrada aprobada más
// la salida ya autorizada (menos lo compensado). En feriado no hay HE: el día
// trabajado se paga aparte. Tramo diario: 120 min al 1,5 y el exceso al 1,8.
function heDia(f, minEnt) {
  if (f.es_feriado) return { feriado:true, tot:0, t15:0, t18:0, sal:0, salPend:0 }
  const vs = f.valSal, extra = f.min_extra_dia || 0
  const sal = vs?.decision === 'autorizada'
    ? Math.max(Math.min(extra, vs.min_extra_snapshot ?? extra) - (vs.min_compensados || 0), 0) : 0
  const salPend = !vs && extra > 0 ? extra : 0
  const tot = minEnt + sal
  return { feriado:false, tot, sal, salPend, t15:Math.min(tot, TOPE_MIN), t18:Math.max(tot - TOPE_MIN, 0) }
}

// ── Salida después del turno ──
// Minutos de salida que caben en el tope de 2 h del día, descontada la llegada
// anticipada ya autorizada.
const holguraTope = f => Math.max(0, TOPE_MIN - (f.entAutDia || 0))
// El día pasaría de 2 h si se autoriza toda la salida (en feriado no hay HE)
const salidaExcede = f => !f.es_feriado && (f.entAutDia || 0) + (f.min_extra_dia || 0) > TOPE_MIN

// Qué se autoriza de la salida un día según la regla. El tramo autorizable es
// [término del turno, salida]: lo que la regla pida fuera de ese tramo no cuenta.
// regla = { modo:'todo'|'tope'|'rango'|'minutos'|'nada', desde (null = término
// del turno), hasta, minutos } con horas en minutos del día.
function planSalida(f, regla) {
  const det = f.min_extra_dia || 0
  if (!regla?.modo || regla.modo === 'nada') return { decision:'rechazada', min:0 }
  const ter = minDia(f.salida_esperada, f.fecha), sal = minDia(f.salida_real, f.fecha)
  if (ter == null || sal == null || sal <= ter) {
    // Sin horas de marcaje no hay tramo: se decide solo por minutos
    const m = regla.modo === 'todo' ? det
      : regla.modo === 'tope' ? Math.min(det, holguraTope(f))
      : regla.modo === 'minutos' ? Math.min(det, Math.max(0, regla.minutos || 0)) : 0
    if (m <= 0) return { decision:'rechazada', min:0,
      nota: regla.modo === 'rango' ? 'sin horas de marcaje para calcular el tramo' : 'sin minutos que autorizar' }
    return { decision:'autorizada', min:m, nota: m < det ? `autorizado ${fMin(m)} de ${fMin(det)}` : null }
  }
  let a = ter, b = sal
  if (regla.modo === 'rango') { a = Math.max(ter, regla.desde ?? ter); b = Math.min(sal, regla.hasta ?? sal) }
  else if (regla.modo === 'minutos') b = Math.min(sal, ter + Math.max(0, regla.minutos || 0))
  else if (regla.modo === 'tope') b = Math.min(sal, ter + holguraTope(f))
  // Tramo completo: se usan los minutos del motor (la vista redondea los segundos)
  const completo = a <= ter + 1e-6 && b >= sal - 1e-6
  const min = completo ? det : Math.max(0, Math.min(det, Math.round(b - a)))
  if (min <= 0) return { decision:'rechazada', min:0,
    nota: regla.modo === 'tope' ? 'la llegada anticipada autorizada ya completa las 2 h del día' : 'sin minutos dentro del tramo autorizado' }
  return { decision:'autorizada', min, desde:a, hasta:b,
    nota: min < det ? `autorizado ${hhmm(a)}–${hhmm(b)}: ${fMin(min)} de ${fMin(det)}` : null }
}

// Horas extra del día si se autorizan `minSal` de salida: se suma la llegada
// anticipada ya autorizada. Tramo diario: 120 min al 1,5 y el exceso al 1,8.
function heSal(f, minSal) {
  if (f.es_feriado) return { feriado:true, tot:0, t15:0, t18:0, ent:0, entPend:0 }
  const ent = f.entAutDia || 0, tot = ent + minSal
  return { feriado:false, tot, ent, entPend:f.entPendDia || 0, t15:Math.min(tot, TOPE_MIN), t18:Math.max(tot - TOPE_MIN, 0) }
}

// La fila de salida trae su propia decisión en cat/val; para dibujar la
// llegada anticipada del mismo día, la línea necesita la decisión de entrada.
const comoEntrada = f => ({ ...f, cat: f.valEnt ? f.valEnt.decision : 'pendiente', val: f.valEnt, minAut: f.entAutDia || 0 })

// Eje horario común a un conjunto de días (horas completas)
function ejeDe(filas, pad = 15) {
  let ini = Infinity, fin = -Infinity
  for (const f of filas) {
    for (const ts of [f.entrada_real, f.entrada_esperada, f.inicio_colacion_real]) { const m = minDia(ts, f.fecha); if (m != null) ini = Math.min(ini, m) }
    for (const ts of [f.salida_real, f.salida_esperada, f.fin_colacion_real]) { const m = minDia(ts, f.fecha); if (m != null) fin = Math.max(fin, m) }
  }
  if (!Number.isFinite(ini) || !Number.isFinite(fin) || fin <= ini) return { ini:7 * 60, fin:21 * 60 }
  return { ini:Math.max(0, Math.floor((ini - pad) / 60) * 60), fin:Math.ceil((fin + pad) / 60) * 60 }
}

// Línea de tiempo de un día. Todas las filas comparten el eje para compararse
// a simple vista. Capas: turno (marco), presencia real (gris, con el hueco de
// la colación), tiempo antes del turno (lo que se decide), lo autorizado,
// extra después del turno y salida anticipada.
// tramoSal (al decidir la salida): undefined = barra llena como siempre;
// null = no se autoriza (rayado gris); { desde, hasta } = lo autorizado en verde.
function LineaDia({ f, ax, alto = 20, tramo, tramoSal, marcas, detalle = false }) {
  const F = f.fecha, span = Math.max(ax.fin - ax.ini, 60)
  const cl = m => Math.min(Math.max(m, ax.ini), ax.fin)
  const L = m => `${(cl(m) - ax.ini) / span * 100}%`
  const W = (a, b) => `${Math.max(cl(b) - cl(a), 0) / span * 100}%`
  const seg = (a, b, top, h, extra) => ({ position:'absolute', left:L(a), width:W(a, b), top:`${top}%`, height:`${h}%`,
    boxSizing:'border-box', borderRadius:2, ...extra })
  const eEsp = minDia(f.entrada_esperada, F), sEsp = minDia(f.salida_esperada, F)
  const eReal = minDia(f.entrada_real, F), sReal = minDia(f.salida_real, F)
  const cIni = minDia(f.inicio_colacion_real, F), cFin = minDia(f.fin_colacion_real, F)
  const resuelto = !!f.cat && f.cat !== 'pendiente'
  const rech = f.cat === 'rechazada'
  let tr = tramo
  if (tr === undefined) {
    tr = null
    if (f.cat === 'autorizada' && eReal != null && eEsp != null) {
      const d = deHHMM(f.val?.aut_desde), h = deHHMM(f.val?.aut_hasta)
      tr = d != null && h != null ? { desde:d, hasta:h } : { desde:Math.max(eReal, eEsp - (f.minAut || 0)), hasta:eEsp }
    }
  }
  const horas = []
  for (let h = Math.ceil(ax.ini / 60); h <= Math.floor(ax.fin / 60); h++) horas.push(h)
  const presencia = eReal != null && sReal != null && sReal > eReal
    ? (cIni != null && cFin != null && cIni > eReal && cFin < sReal && cFin > cIni ? [[eReal, cIni], [cFin, sReal]] : [[eReal, sReal]])
    : []
  const titulo = [
    eEsp != null && sEsp != null ? `Turno ${hhmm(eEsp)}–${hhmm(sEsp)}` : null,
    eReal != null ? `llegó ${hhmm(eReal)}` : 'sin marca de entrada',
    sReal != null ? `salió ${hhmm(sReal)}` : 'sin marca de salida',
    cIni != null && cFin != null ? `colación ${hhmm(cIni)}–${hhmm(cFin)}` : null,
  ].filter(Boolean).join(' · ')
  return (
    <div title={detalle ? undefined : titulo} style={{ position:'relative', height:alto }}>
      {horas.map(h => (
        <span key={h} style={{ position:'absolute', top:0, bottom:0, left:L(h * 60), width:1,
          background: detalle || h % 2 === 0 ? 'var(--border)' : 'transparent' }}/>
      ))}
      {eEsp != null && sEsp != null && (
        <span style={seg(eEsp, sEsp, 0, 100, { background:'rgba(22,33,62,.05)', border:'1px solid rgba(22,33,62,.22)', borderRadius:3 })}/>
      )}
      {presencia.map(([a, b], i) => <span key={i} style={seg(a, b, 37, 26, { background:LT.presencia })}/>)}
      {presencia.length > 1 && (
        <span style={{ position:'absolute', left:L(cIni), width:W(cIni, cFin), top:'50%', borderTop:`1px dotted ${LT.presencia}` }}/>
      )}
      {eReal != null && eEsp != null && eReal < eEsp && (
        <span style={seg(eReal, eEsp, 18, 64, (tr || resuelto)
          ? { background:RAYADO(rech && !tr ? 'rgba(110,110,115,.38)' : 'rgba(178,94,9,.38)'),
              border:`1px solid ${rech && !tr ? 'rgba(110,110,115,.45)' : 'rgba(178,94,9,.5)'}` }
          : { background:LT.antes })}/>
      )}
      {tr && tr.hasta > tr.desde && <span style={seg(tr.desde, tr.hasta, 18, 64, { background:LT.aut })}/>}
      {sEsp != null && sReal != null && sReal > sEsp && (f.min_extra_dia || 0) > 0 && (
        <span style={seg(sEsp, sReal, 18, 64, tramoSal === undefined
          ? { background:LT.despues, opacity:.85 }
          : { background:RAYADO(tramoSal ? 'rgba(105,65,198,.38)' : 'rgba(110,110,115,.38)'),
              border:`1px solid ${tramoSal ? 'rgba(105,65,198,.5)' : 'rgba(110,110,115,.45)'}` })}/>
      )}
      {tramoSal && tramoSal.hasta > tramoSal.desde && <span style={seg(tramoSal.desde, tramoSal.hasta, 18, 64, { background:LT.aut })}/>}
      {sEsp != null && sReal != null && sReal < sEsp && (f.min_salida_anticipada_contable || 0) > 0 && (
        <span style={seg(sReal, sEsp, 18, 64, { border:`1px dashed ${LT.salida}`, background:'rgba(180,35,24,.06)' })}/>
      )}
      {eEsp != null && (
        <span style={{ position:'absolute', top:-2, bottom:-2, left:L(eEsp), width:2, marginLeft:-1, background:LT.turno, borderRadius:1 }}/>
      )}
      {detalle && (marcas || []).map((mk, i) => {
        const m = minDia(mk.hora, F)
        return m == null ? null : (
          <span key={i} title={`${hhmm(m)} · ${mk.tipo === 0 ? 'entrada' : 'salida'}`}
            style={{ position:'absolute', top:-5, bottom:-5, left:L(m), width:1, background:'var(--text)', opacity:.5 }}/>
        )
      })}
    </div>
  )
}

function EjeHoras({ ax, cada = 1 }) {
  const span = Math.max(ax.fin - ax.ini, 60), hs = []
  for (let h = Math.ceil(ax.ini / 60); h <= Math.floor(ax.fin / 60); h++) if (h % cada === 0) hs.push(h)
  return (
    <div style={{ position:'relative', height:13 }}>
      {hs.map(h => (
        <span key={h} style={{ position:'absolute', top:0, left:`${(h * 60 - ax.ini) / span * 100}%`, transform:'translateX(-50%)',
          fontSize:10, lineHeight:'13px', color:'var(--text-muted)', fontVariantNumeric:'tabular-nums', whiteSpace:'nowrap' }}>
          {String(h % 24).padStart(2, '0')}
        </span>
      ))}
    </div>
  )
}

function Leyenda() {
  const it = (st, l) => (
    <span style={{ display:'inline-flex', alignItems:'center', gap:6, whiteSpace:'nowrap' }}>
      <span style={{ display:'inline-block', width:18, height:9, borderRadius:2, boxSizing:'border-box', ...st }}/>{l}
    </span>
  )
  return (
    <span style={{ display:'flex', gap:'6px 14px', flexWrap:'wrap', fontSize:11.5, color:'var(--text-muted)' }}>
      {it({ background:'rgba(22,33,62,.05)', border:'1px solid rgba(22,33,62,.22)' }, 'Turno')}
      {it({ background:LT.presencia, height:5 }, 'Presencia')}
      {it({ background:LT.antes }, 'Antes del turno')}
      {it({ background:LT.aut }, 'Autorizado')}
      {it({ background:LT.despues }, 'Después del turno')}
      {it({ border:`1px dashed ${LT.salida}`, background:'rgba(180,35,24,.06)' }, 'Salida anticipada')}
    </span>
  )
}

// Una fila por día: fecha y turno · llegó / debía · anticipación · línea del
// día · resto del día · estado o acción.
function FilaEntrada({ f, ax, cols, angosto, puede, marcado, onToggle, onDecidir, onAnular, noms }) {
  const F = f.fecha
  const eEsp = minDia(f.entrada_esperada, F), eReal = minDia(f.entrada_real, F), sReal = minDia(f.salida_real, F)
  const resuelto = f.cat !== 'pendiente'
  const elegible = puede && !resuelto && !f.cerrado
  const salAnt = f.min_salida_anticipada_contable || 0, extra = f.min_extra_dia || 0
  const estSal = f.valSal ? (f.valSal.decision === 'autorizada' ? 'autorizada' : 'rechazada') : 'por decidir'

  const cFecha = (
    <div style={{ minWidth:0 }}>
      <div style={{ fontSize:13, fontWeight:650, whiteSpace:'nowrap' }}>{fDiaFecha(F)}</div>
      <div style={{ fontSize:11, color:'var(--text-muted)', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
        {f.es_feriado ? <span style={{ color:LT.turno, fontWeight:700 }}>Feriado</span> : `Turno ${f.workshift_name || '—'}`}
        {f.turno_corregido ? ' · corregido' : ''}
      </div>
    </div>
  )
  const cLlegada = (
    <div style={{ fontVariantNumeric:'tabular-nums', whiteSpace:'nowrap' }}>
      <div style={{ fontSize:13 }}>Llegó <b style={{ fontWeight:700 }}>{hhmm(eReal)}</b></div>
      <div style={{ fontSize:11.5, color:'var(--text-muted)' }}>debía {hhmm(eEsp)}</div>
    </div>
  )
  const cAntes = (
    <div style={{ fontVariantNumeric:'tabular-nums', whiteSpace:'nowrap' }}>
      <div style={{ fontSize:15, fontWeight:700, lineHeight:1.25,
        color: resuelto ? 'var(--text-muted)' : f.minutos > 30 ? LT.antes : 'var(--text)',
        textDecoration: f.cat === 'rechazada' ? 'line-through' : 'none' }}>{fMin(f.minutos)}</div>
      <div style={{ fontSize:11, color:'var(--text-muted)' }}>antes del turno</div>
    </div>
  )
  const cResto = (
    <div style={{ minWidth:0, fontVariantNumeric:'tabular-nums' }}>
      <div style={{ fontSize:12.5, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
        {sReal != null ? <>Salió <b style={{ fontWeight:650 }}>{hhmm(sReal)}</b></> : <span style={{ color:'var(--text-muted)' }}>Sin marca de salida</span>}
        {salAnt > 0 && <span style={{ color:LT.salida, fontWeight:600 }}> · {fMin(salAnt)} antes</span>}
        {extra > 0 && <span style={{ color:LT.despues, fontWeight:600 }}> · +{fMin(extra)} después</span>}
      </div>
      <div style={{ fontSize:11.5, color:'var(--text-muted)', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
        Trabajó {fMin(f.min_trabajados_efectivos)}
        {extra > 0 ? ` · salida ${estSal}` : f.min_turno_neto ? ` · turno ${fMin(f.min_turno_neto)}` : ''}
      </div>
    </div>
  )
  const cEstado = resuelto ? (
    <div style={{ textAlign:'right', minWidth:0 }}>
      <div style={{ fontSize:12.5, fontWeight:650, whiteSpace:'nowrap', color: f.cat === 'autorizada' ? LT.aut : 'var(--text-muted)' }}>
        {f.cat === 'autorizada'
          ? (f.parcial ? `Autorizada ${fMin(f.minAut)} de ${fMin(f.minutos)}` : `Autorizada ${fMin(f.minAut)}`)
          : 'No requerida'}
      </div>
      <div style={{ fontSize:11, color:'var(--text-muted)', display:'flex', gap:8, justifyContent:'flex-end', alignItems:'baseline', whiteSpace:'nowrap' }}>
        <span title={f.val?.justificacion || ''} style={{ overflow:'hidden', textOverflow:'ellipsis', maxWidth:150 }}>
          {f.parcial && f.val?.aut_desde && f.val?.aut_hasta ? `${String(f.val.aut_desde).slice(0, 5)}–${String(f.val.aut_hasta).slice(0, 5)} · ` : ''}
          {noms?.[f.val?.validado_por] || f.val?.validado_por || ''}
        </span>
        {puede && f.val && !f.cerrado && (
          <button onClick={() => onAnular?.(f)} title='Volver a dejarla pendiente' style={stLink}>Deshacer</button>
        )}
      </div>
    </div>
  ) : f.reservadoA ? (
    <span title='Horas de una jefatura: las valida su superior directo'
      style={{ fontSize:11, fontWeight:600, color:'var(--text-muted)', border:'1px solid var(--border)', borderRadius:4, padding:'3px 8px', whiteSpace:'nowrap' }}>
      la valida {f.reservadoA}
    </span>
  ) : elegible ? (
    <button onClick={onDecidir} style={{ ...btnSec, fontWeight:650, padding:'6px 16px' }}>Decidir</button>
  ) : null

  const cCheck = (
    <div>{elegible && (
      <input type='checkbox' checked={marcado} onChange={onToggle} aria-label={`Seleccionar ${fDiaFecha(F)}`} style={{ cursor:'pointer' }}/>
    )}</div>
  )
  const fondo = marcado ? 'rgba(22,33,62,.05)' : 'transparent'
  if (angosto) return (
    <div data-fila={f.key} style={{ display:'grid', gridTemplateColumns:cols, columnGap:10, rowGap:7, alignItems:'center',
      padding:'10px 14px', borderTop:'1px solid var(--border)', background:fondo }}>
      {cCheck}{cFecha}{cLlegada}{cAntes}
      <div style={{ justifySelf:'end' }}>{cEstado}</div>
      <div style={{ gridColumn:'2 / -1' }}><LineaDia f={f} ax={ax} alto={18}/></div>
      <div style={{ gridColumn:'2 / -1' }}>{cResto}</div>
    </div>
  )
  return (
    <div data-fila={f.key} style={{ display:'grid', gridTemplateColumns:cols, columnGap:14, alignItems:'center',
      padding:'9px 14px', borderTop:'1px solid var(--border)', background:fondo }}>
      {cCheck}{cFecha}{cLlegada}{cAntes}
      <LineaDia f={f} ax={ax} alto={20}/>
      {cResto}
      <div style={{ justifySelf:'end', minWidth:0, maxWidth:'100%' }}>{cEstado}</div>
    </div>
  )
}

function VistaEntrada({ filas, pendientes, puede, sel, toggleSel, selItems = [], setSel, onDecidir, onAnular, onFicha, noms, cargos = {}, onXLSX, nPeriodo = 0 }) {
  const [verTodas, setVerTodas] = useState(false)
  const [soloLargas, setSoloLargas] = useState(false)
  const [contraidos, setContraidos] = useState(() => new Set())
  const { w } = useResponsive()
  const angosto = w < 1180
  const COLS = angosto ? '24px minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) auto'
                       : '24px 96px 92px 100px minmax(260px,1fr) 230px 196px'

  const base = verTodas ? filas : pendientes
  const lista = useMemo(() => soloLargas ? base.filter(f => f.minutos > 30) : base, [base, soloLargas])
  const nLargas = base.filter(f => f.minutos > 30).length
  const totMin = pendientes.reduce((s, f) => s + (f.minutos || 0), 0)
  const ax = useMemo(() => ejeDe(lista), [lista])
  const cada = (ax.fin - ax.ini) / 60 > 12 ? 2 : 1

  // Por persona: primero quien tiene más tiempo esperando decisión; sus días
  // en orden cronológico para leer la semana de corrido.
  const grupos = useMemo(() => {
    const m = new Map()
    for (const f of lista) {
      let g = m.get(f.cod_contaline)
      if (!g) { g = { cod:f.cod_contaline, nombre:f.nombre, suc:f.sucursal_id, items:[], min:0, minPend:0, nPend:0, reservadoA:null }
                m.set(f.cod_contaline, g) }
      g.items.push(f); g.min += f.minutos || 0
      if (f.cat === 'pendiente' && !f.cerrado) { g.nPend++; g.minPend += f.minutos || 0 }
      if (f.reservadoA) g.reservadoA = f.reservadoA
    }
    const gs = [...m.values()]
    for (const g of gs) g.items.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)))
    return gs.sort((a, b) => b.minPend - a.minPend || b.min - a.min || String(a.nombre).localeCompare(String(b.nombre)))
  }, [lista])

  // Patrón sobre todo el período (no sobre el filtro): muchos días llegando más
  // de una hora antes suele ser un turno mal cargado en Workera.
  const patron = useMemo(() => {
    const m = {}
    for (const f of filas) {
      if ((f.minutos || 0) < 60) continue
      const p = (m[f.cod_contaline] ??= { n:0, min:0 })
      p.n++; p.min += f.minutos
    }
    return m
  }, [filas])

  const selGrupo = (g, on) => setSel(prev => {
    const n = new Set(prev)
    for (const it of g.items) if (it.cat === 'pendiente' && !it.cerrado) on ? n.add(it.key) : n.delete(it.key)
    return n
  })
  const todasDe = g => g.nPend > 0 && g.items.every(i => i.cat !== 'pendiente' || i.cerrado || sel?.has(i.key))
  const alternar = cod => setContraidos(p => { const n = new Set(p); n.has(cod) ? n.delete(cod) : n.add(cod); return n })

  return (
    <div>
      <div style={{ marginBottom:12, padding:'10px 14px', borderRadius:9, background:'var(--bg-surface)', border:'1px solid var(--border)',
        display:'flex', gap:'8px 24px', alignItems:'center', flexWrap:'wrap' }}>
        <span style={{ flex:'1 1 460px', fontSize:12.5, lineHeight:1.5 }}>
          Llegar antes del turno <b>no genera horas extra por sí solo</b>: cuenta solo lo que la jefatura pidió (Art. 32, pacto previo).
          Puedes autorizar todo, un rango horario o una cantidad de minutos; el resto queda como no requerido.
        </span>
        <Leyenda/>
      </div>

      {!puede && (
        <div style={{ marginBottom:10, padding:'9px 13px', borderRadius:7, fontSize:12, background:'var(--bg-surface)',
          border:'1px solid var(--border)', color:'var(--text-muted)' }}>
          Modo consulta: puedes revisar cada día, pero no decidir.
        </div>
      )}

      <div style={{ display:'flex', alignItems:'center', gap:12, flexWrap:'wrap', marginBottom:12 }}>
        <span style={{ fontSize:13, fontWeight:650, fontVariantNumeric:'tabular-nums' }}>
          {pendientes.length ? `${pendientes.length} por decidir · ${fMin(totMin)}` : 'Nada por decidir en el período'}
        </span>
        {puede && pendientes.length > 0 && (
          <button onClick={() => onDecidir(pendientes, 'nada')} style={{ ...btnPri, background:LT.antes, padding:'7px 15px' }}>
            {pendientes.length === 1 ? 'Marcar como no requerida' : `Marcar las ${pendientes.length} como no requeridas`}
          </button>
        )}
        {nLargas > 0 && (
          <button onClick={() => setSoloLargas(v => !v)} style={stChipNum(soloLargas)}>Solo sobre 30 min ({nLargas})</button>
        )}
        <label style={{ fontSize:12, color:'var(--text-muted)', display:'flex', alignItems:'center', gap:6, cursor:'pointer' }}>
          <input type='checkbox' checked={verTodas} onChange={e => setVerTodas(e.target.checked)}/>
          Ver también las ya resueltas
        </label>
        <div style={{ marginLeft:'auto', display:'flex', alignItems:'center', gap:14 }}>
          {grupos.length > 1 && (
            <button onClick={() => setContraidos(contraidos.size ? new Set() : new Set(grupos.map(g => g.cod)))} style={stLink}>
              {contraidos.size ? 'Expandir todo' : 'Contraer todo'}
            </button>
          )}
          {onXLSX && (
            <button onClick={onXLSX} disabled={!nPeriodo}
              title={nPeriodo ? 'Descarga el período completo: todas las llegadas anticipadas, decididas y por decidir' : 'No hay llegadas anticipadas en el período'}
              style={{ ...btnSec, opacity: nPeriodo ? 1 : .5, cursor: nPeriodo ? 'pointer' : 'default' }}>Excel</button>
          )}
        </div>
      </div>

      {lista.length === 0 ? (
        <div style={{ padding:'44px 20px', textAlign:'center', border:'1px solid var(--border)', borderRadius:10, background:'var(--bg-surface)' }}>
          <div style={{ fontWeight:650, fontSize:15, marginBottom:4 }}>Nada que decidir acá</div>
          <div style={{ fontSize:12.5, color:'var(--text-muted)' }}>No hay llegadas anticipadas esperando tu decisión en este período.</div>
        </div>
      ) : (
        <div style={{ border:'1px solid var(--border)', borderRadius:10, overflow:'hidden', background:'var(--bg-surface)' }}>
          {grupos.map((g, gi) => {
            const abierto = !contraidos.has(g.cod)
            const p = patron[g.cod]
            return (
              <div key={g.cod} style={{ borderTop: gi ? '1px solid var(--border)' : 'none' }}>
                <div style={{ display:'grid', gridTemplateColumns:COLS, columnGap: angosto ? 10 : 14, alignItems:'center',
                  padding:'10px 14px', background:'var(--bg-card)' }}>
                  <div>{puede && g.nPend > 0 && !g.reservadoA && (
                    <input type='checkbox' checked={todasDe(g)} onChange={e => selGrupo(g, e.target.checked)}
                      title={`Seleccionar los ${g.nPend} días pendientes`} style={{ cursor:'pointer' }}/>
                  )}</div>
                  <div style={{ gridColumn: angosto ? '2 / 4' : '2 / 5', minWidth:0, display:'flex', alignItems:'center', gap:8 }}>
                    <button onClick={() => alternar(g.cod)} aria-label={abierto ? 'Contraer' : 'Expandir'}
                      style={{ background:'none', border:'none', cursor:'pointer', padding:0, width:14, color:'var(--text-muted)', fontSize:11 }}>
                      {abierto ? '▾' : '▸'}
                    </button>
                    <div style={{ minWidth:0 }}>
                      <span onClick={() => onFicha?.(g.cod, g.nombre)} title='Ver la ficha del mes'
                        style={{ fontWeight:650, fontSize:13.5, cursor:'pointer', textDecoration:'underline', textDecorationStyle:'dotted',
                          textUnderlineOffset:3, display:'block', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                        {nombreProp(g.nombre)}
                      </span>
                      <span style={{ fontSize:11.5, color:'var(--text-muted)', display:'block', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                        {[cargos[g.cod], g.suc].filter(Boolean).join(' · ')}
                        {g.reservadoA && <b style={{ fontWeight:600 }}> · la valida {g.reservadoA}</b>}
                      </span>
                    </div>
                  </div>
                  {!angosto && <div style={{ alignSelf:'end' }}><EjeHoras ax={ax} cada={cada}/></div>}
                  <div style={{ fontVariantNumeric:'tabular-nums', textAlign: angosto ? 'right' : 'left' }}>
                    <div style={{ fontSize:13.5, fontWeight:700 }}>{fMin(g.nPend ? g.minPend : g.min)}</div>
                    <div style={{ fontSize:11, color:'var(--text-muted)', whiteSpace:'nowrap' }}>
                      {g.nPend ? `${g.nPend} ${g.nPend === 1 ? 'día' : 'días'} por decidir`
                               : `${g.items.length} ${g.items.length === 1 ? 'día' : 'días'} · resuelto`}
                    </div>
                  </div>
                  <div style={{ justifySelf:'end' }}>
                    {puede && g.nPend > 0 && !g.reservadoA && (
                      <button onClick={() => onDecidir(g.items.filter(i => i.cat === 'pendiente' && !i.cerrado), null)}
                        style={{ ...btnSec, fontWeight:650, padding:'6px 12px', whiteSpace:'nowrap' }}>
                        {g.nPend === 1 ? 'Decidir el día' : `Decidir los ${g.nPend} días`}
                      </button>
                    )}
                  </div>
                </div>
                {p && p.n >= 3 && (
                  <div style={{ padding:`0 14px 9px ${angosto ? 70 : 74}px`, fontSize:12, color:LT.antes, background:'var(--bg-card)', lineHeight:1.45 }}>
                    Llegó más de 1 h antes en {p.n} días del período (promedio {fMin(Math.round(p.min / p.n))}).
                    Revisa si el turno cargado en Workera es el que realmente hace.
                  </div>
                )}
                {abierto && g.items.map(f => (
                  <FilaEntrada key={f.key} f={f} ax={ax} cols={COLS} angosto={angosto} puede={puede}
                    marcado={!!sel?.has(f.key)} onToggle={() => toggleSel?.(f.key)}
                    onDecidir={() => onDecidir([f], null)} onAnular={onAnular} noms={noms}/>
                ))}
              </div>
            )
          })}
        </div>
      )}

      {puede && selItems.length > 0 && (
        <div style={{ position:'sticky', bottom:16, marginTop:14, display:'flex', alignItems:'center', justifyContent:'space-between',
          gap:12, flexWrap:'wrap', padding:'11px 16px', borderRadius:9, background:'var(--text)', color:'var(--bg-surface)',
          boxShadow:'0 6px 22px rgba(0,0,0,.18)', zIndex:20 }}>
          <span style={{ fontSize:13, fontWeight:600, fontVariantNumeric:'tabular-nums' }}>
            {selItems.length} {selItems.length === 1 ? 'día seleccionado' : 'días seleccionados'} · {fMin(selItems.reduce((a, i) => a + (i.minutos || 0), 0))} antes del turno
          </span>
          <div style={{ display:'flex', gap:8, alignItems:'center' }}>
            <button onClick={() => setSel(new Set())} style={{ background:'none', border:'none', color:'var(--bg-surface)',
              opacity:.7, cursor:'pointer', fontSize:12.5 }}>Quitar selección</button>
            <button onClick={() => onDecidir(selItems, null)} style={{ ...btnPri, background:LT.aut, padding:'7px 16px' }}>
              {selItems.length === 1 ? 'Decidir el día' : `Decidir los ${selItems.length}`}
            </button>
            <button onClick={() => onDecidir(selItems, 'nada')} style={{ ...btnPri, background:LT.antes, padding:'7px 16px' }}>No requeridas</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Reporte Excel de llegadas anticipadas (26-11-2026) ───────────────────────
// Tres hojas: Resumen (totales, efecto en remuneraciones, por sucursal y
// criterios), Por trabajador y Detalle (un día por fila, con la decisión y el
// contexto del día). Minutos en número entero (se suman y cuadran con la
// pre-nómina); fechas y horas como valores de Excel para ordenar y filtrar.
// Los totales sobre el encabezado usan SUBTOTAL: siguen al autofiltro.
const XS = {
  titulo: { b:true, sz:14, color:'FFFFFF', fill:'16213E', ind:1 },
  sub:    { color:'D5D9E4', fill:'16213E', ind:1 },
  sec:    { b:true, sz:11, color:'16213E' },
  lbl:    { b:true, color:'6E6E73' },
  txt:    {},
  th:     { b:true, color:'FFFFFF', fill:'16213E', h:'center', wrap:true, borde:'cab' },
  thL:    { b:true, color:'FFFFFF', fill:'16213E', wrap:true, borde:'cab' },
  td:     { borde:'fino' },
  tdB:    { borde:'fino', b:true },
  tdC:    { borde:'fino', h:'center' },
  tdSub:  { borde:'fino', i:true, color:'6E6E73', ind:2 },
  num:    { borde:'fino', fmt:'#,##0', h:'right' },
  numB:   { borde:'fino', fmt:'#,##0', h:'right', b:true },
  hm:     { borde:'fino', fmt:'[h]:mm', h:'right' },
  hmB:    { borde:'fino', fmt:'[h]:mm', h:'right', b:true },
  fecha:  { borde:'fino', fmt:'dd-mm-yyyy', h:'center' },
  fechaH: { borde:'fino', fmt:'dd-mm-yyyy hh:mm', h:'center' },
  hora:   { borde:'fino', fmt:'hh:mm', h:'center' },
  pend:   { borde:'fino', b:true, color:'9A3412', fill:'FFF1DE' },
  pendN:  { borde:'fino', fmt:'#,##0', h:'right', b:true, color:'9A3412', fill:'FFF1DE' },
  aut:    { borde:'fino', b:true, color:'1E7A44' },
  noreq:  { borde:'fino', color:'6E6E73' },
  tope:   { borde:'fino', fmt:'#,##0', h:'right', b:true, color:'B42318', fill:'FDECEC' },
  obs:    { borde:'fino', color:'B25E09' },
  rech:   { borde:'fino', color:'B42318' },
  totL:   { b:true, fill:'E9ECF3', borde:'total' },
  totN:   { b:true, fill:'E9ECF3', borde:'total', fmt:'#,##0', h:'right' },
  totD:   { b:true, fill:'E9ECF3', borde:'total', fmt:'#,##0" días"' },
  totP:   { b:true, fill:'E9ECF3', borde:'total', fmt:'#,##0" personas"' },
  nota:   { color:'3A3A3C', wrap:true, v:'top' },
}
const CRITERIOS_ENT = [
  'Llegar antes del turno no genera horas extra por sí solo: cuenta solo lo que la jefatura pidió (Art. 32, pacto previo). La jefatura puede autorizar todo, un tramo horario o una cantidad de minutos; el resto queda como no requerido.',
  'Autorizado: lo que paga la pre-nómina, el mínimo entre lo detectado y lo aprobado. Detectado = por decidir + autorizado + no autorizado; el no autorizado incluye los días no requeridos y el saldo de las autorizaciones parciales.',
  'Por decidir: días sin decisión de la jefatura. No se pagan como horas extra mientras no se decidan.',
  'En feriado no se generan horas extra: el día trabajado se paga aparte (6 h al 2,0). Lo decidido queda registrado, pero no cambia el pago.',
  'HE del día (hoja Detalle): entrada autorizada + salida autorizada, menos lo compensado. Las primeras 2 h se pagan al 1,5 y el exceso al 1,8; ese exceso es lo que supera el tope legal de 2 horas extraordinarias por día (Art. 31).',
  'Las horas extra se liquidan con corte del 26 al 25. Minutos en número entero; la columna Horas muestra el mismo valor en h:mm.',
]

function hojasLlegadas(filas, { cargos = {}, noms = {}, periodo = '', alcance = '', generado = '' } = {}) {
  const estadoDe = f => f.cat === 'pendiente' ? 'Por decidir' : f.cat === 'autorizada' ? (f.parcial ? 'Autorizada parcial' : 'Autorizada') : 'No requerida'
  const areaDe = d => d ? nombreProp(String(d).replace(/^\s*DEPARTAMENTO\s+DE\s+/i, '')) : ''
  const reloj = m => m == null ? null : serialHora(Math.floor(m + 1e-6) % 1440)
  // Tramo aprobado: columnas aut_desde/aut_hasta si existen; si no, la nota que
  // la bandeja agrega a la justificación ("autorizado 09:30–11:30: …"). Una
  // autorización total cubre desde la llegada hasta el inicio del turno.
  const tramoDe = (f, lleg, ini) => {
    if (f.cat !== 'autorizada') return ''
    const v = f.val || {}
    if (v.aut_desde && v.aut_hasta) return `${String(v.aut_desde).slice(0, 5)}–${String(v.aut_hasta).slice(0, 5)}`
    const m = /autorizado (\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})/.exec(v.justificacion || '')
    if (m) return `${m[1]}–${m[2]}`
    return !f.parcial && lleg != null && ini != null && lleg < ini ? `${hhmm(lleg)}–${hhmm(ini)}` : ''
  }

  const dias = filas.map(f => {
    const F = String(f.fecha).slice(0, 10)
    const ini = minDia(f.entrada_esperada, F), lleg = minDia(f.entrada_real, F), sal = minDia(f.salida_real, F)
    const det = f.minutos || 0
    const aut = f.cat === 'autorizada' ? (f.minAut || 0) : 0
    const he = heDia(f, aut)
    const [y, mo, d] = F.split('-').map(Number)
    const obs = []
    if (f.es_feriado) obs.push(`Feriado${f.feriado_nombre ? ` (${f.feriado_nombre})` : ''}: no genera HE, se paga aparte`)
    if (f.turno_corregido) obs.push('Turno corregido')
    if (sal == null) obs.push('Sin marca de salida')
    if ((f.min_presencia || 0) > 600) obs.push(`${fMin(f.min_presencia)} de presencia`)
    return { f, F, ini, lleg, sal, det, aut, he, obs, extra: f.min_extra_dia || 0,
      nombre: nombreProp(f.nombre), suc: f.sucursal_id || '—', dow: DIAS_SEM[new Date(y, mo - 1, d).getDay()],
      noAut: f.cat === 'pendiente' ? null : Math.max(det - aut, 0),
      sobre: he.tot > TOPE_MIN ? he.tot - TOPE_MIN : 0 }
  }).sort((a, b) => a.suc.localeCompare(b.suc, 'es') || a.nombre.localeCompare(b.nombre, 'es') || a.F.localeCompare(b.F))

  // Acumuladores: total, por sucursal y por trabajador
  const k0 = () => ({ n:0, m:0, p:new Set() })
  const nuevo = () => ({ n:0, det:0, p:new Set(), largas:0,
    pend:k0(), aut:k0(), no:k0(), parc:k0(), pag:k0(), fer:k0(), tope:k0() })
  const acumular = (a, r) => {
    const c = r.f.cod_contaline, cat = r.f.cat
    a.n++; a.det += r.det; a.p.add(c)
    if (r.det >= 60) a.largas++
    // Sobre el tope cuenta aunque la entrada esté por decidir: la salida
    // autorizada sola puede pasar las 2 h del día.
    if (r.sobre > 0) { a.tope.n++; a.tope.m += r.sobre; a.tope.p.add(c) }
    if (cat === 'pendiente') { a.pend.n++; a.pend.m += r.det; a.pend.p.add(c); return }
    a.no.m += r.noAut
    if (cat !== 'autorizada') { a.no.n++; a.no.p.add(c) }
    else {
      a.aut.n++; a.aut.m += r.aut; a.aut.p.add(c)
      if (r.f.parcial) { a.parc.n++; a.parc.m += r.noAut; a.parc.p.add(c) }
      const k = r.f.es_feriado ? a.fer : a.pag
      k.n++; k.m += r.aut; k.p.add(c)
    }
  }
  const tot = nuevo(), porSuc = new Map(), porTrab = new Map()
  for (const r of dias) {
    acumular(tot, r)
    if (!porSuc.has(r.suc)) porSuc.set(r.suc, nuevo())
    acumular(porSuc.get(r.suc), r)
    const c = r.f.cod_contaline
    if (!porTrab.has(c)) porTrab.set(c, { cod:c, nombre:r.nombre, suc:r.suc, cargo:cargos[c] || '', reservadoA:null, a:nuevo() })
    const w = porTrab.get(c)
    acumular(w.a, r)
    if (r.f.reservadoA) w.reservadoA = r.f.reservadoA
  }

  const banda = (v, s, n) => [{ v, s }, ...Array.from({ length: n - 1 }, () => ({ v:null, s }))]
  const cab = (titulos, izq = []) => titulos.map((v, i) => ({ v, s: izq.includes(i) ? XS.thL : XS.th }))

  // ── Hoja 1: Resumen ──
  const NC = 9, R = [], combR = [], altR = {}
  const push = (fila, alto) => { R.push(fila); if (alto) altR[R.length - 1] = alto; return R.length }
  let n = push(banda('REPORTE DE LLEGADAS ANTICIPADAS', XS.titulo, NC), 26); combR.push(`A${n}:I${n}`)
  n = push(banda('Outlet de Puertas SpA · Control de Asistencia', XS.sub, NC), 18); combR.push(`A${n}:I${n}`)
  push([])
  for (const [l, v] of [['Período', periodo], ['Alcance', alcance], ['Generado', generado]]) {
    n = push([{ v:l, s:XS.lbl }, { v, s:XS.txt }]); combR.push(`B${n}:I${n}`)
  }
  const kpi = (l, k, st = 'n') => push([
    { v:l, s: st === 'b' ? XS.tdB : st === 'sub' ? XS.tdSub : XS.td },
    ...[k.n, k.p.size, k.m].map(v => ({ v, s: st === 'b' ? XS.numB : XS.num })),
    { v:serialHora(k.m), s: st === 'b' ? XS.hmB : XS.hm }])
  const cabK = cab(['Indicador', 'Días', 'Personas', 'Minutos', 'Horas (h:mm)'], [0])
  push([]); push([{ v:'Resumen del período', s:XS.sec }], 18); push(cabK, 20)
  kpi('Llegadas anticipadas detectadas', { n:tot.n, p:tot.p, m:tot.det }, 'b')
  kpi('Por decidir', tot.pend)
  kpi('Autorizado por la jefatura', tot.aut)
  kpi('No autorizado (días no requeridos)', tot.no)
  if (tot.parc.n) kpi(`incluye el saldo de ${tot.parc.n} autorizaci${tot.parc.n === 1 ? 'ón parcial' : 'ones parciales'}`, tot.parc, 'sub')
  push([]); push([{ v:'Efecto en remuneraciones', s:XS.sec }], 18); push(cabK, 20)
  kpi('HE de entrada pagables en la pre-nómina (sin feriados)', tot.pag)
  kpi('Autorizado en feriado (no genera HE)', tot.fer)
  kpi('Días con HE sobre el tope legal de 2 h · min en exceso', tot.tope)
  push([]); push([{ v:'Por sucursal', s:XS.sec }], 18)
  push(cab(['Sucursal', 'Personas', 'Días', 'Detectado (min)', 'Por decidir (días)', 'Por decidir (min)', 'Autorizado (min)', 'No autorizado (min)', 'Días sobre tope 2 h'], [0]), 30)
  const filaSuc = (l, a, t) => push([{ v:l, s: t ? XS.totL : XS.td },
    ...[a.p.size, a.n, a.det, a.pend.n, a.pend.m, a.aut.m, a.no.m, a.tope.n].map(v => ({ v, s: t ? XS.totN : XS.num }))])
  for (const [sn, a] of [...porSuc].sort((x, y) => x[0].localeCompare(y[0], 'es'))) filaSuc(sn, a)
  filaSuc('Total', tot, true)
  push([]); push([{ v:'Criterios', s:XS.sec }], 18)
  for (const t of CRITERIOS_ENT) { n = push(banda(t, XS.nota, NC), 30); combR.push(`A${n}:I${n}`) }

  // ── Hoja 2: Por trabajador ──
  const trab = [...porTrab.values()].sort((x, y) => x.suc.localeCompare(y.suc, 'es') || x.nombre.localeCompare(y.nombre, 'es'))
  const cabT = ['Trabajador', 'Cód.', 'Cargo', 'Sucursal', 'Días', 'Detectado (min)', 'Promedio por día (min)', 'Por decidir (días)',
    'Por decidir (min)', 'Autorizadas (días)', 'Parciales (días)', 'Autorizado (min)', 'No requeridas (días)', 'No autorizado (min)',
    'Días 1 h o más antes', 'Días sobre tope 2 h', 'Observación']
  const finT = 4 + trab.length
  const stT = (ci, v) => ({ f:`SUBTOTAL(109,${colLetra(ci)}5:${colLetra(ci)}${finT})`, v, s:XS.totN })
  const T = [banda('LLEGADAS ANTICIPADAS · POR TRABAJADOR', XS.titulo, cabT.length), banda(`${periodo} · ${alcance}`, XS.sub, cabT.length)]
  T.push([{ f:`SUBTOTAL(103,A5:A${finT})`, v:trab.length, s:XS.totP }, { v:null, s:XS.totL },
    { v:'Total de las filas visibles', s:XS.totL }, { v:null, s:XS.totL },
    stT(4, tot.n), stT(5, tot.det), { f:'IF(E3>0,ROUND(F3/E3,0),0)', v: tot.n ? Math.round(tot.det / tot.n) : 0, s:XS.totN },
    stT(7, tot.pend.n), stT(8, tot.pend.m), stT(9, tot.aut.n), stT(10, tot.parc.n), stT(11, tot.aut.m),
    stT(12, tot.no.n), stT(13, tot.no.m), stT(14, tot.largas), stT(15, tot.tope.n), { v:null, s:XS.totL }])
  T.push(cab(cabT, [0, 2, 3, 16]))
  for (const w of trab) {
    const a = w.a, obs = []
    if (a.largas >= 3) obs.push(`Llegó 1 h o más antes en ${a.largas} días: revisar el turno cargado en Workera`)
    if (w.reservadoA && a.pend.n) obs.push(`Sus días los valida ${w.reservadoA}`)
    const nv = (v, s = XS.num) => ({ v: v || null, s })
    T.push([{ v:w.nombre, s:XS.tdB }, { v:w.cod, s:XS.tdC }, { v:w.cargo, s:XS.td }, { v:w.suc, s:XS.td },
      nv(a.n), nv(a.det), nv(Math.round(a.det / Math.max(a.n, 1))),
      nv(a.pend.n, a.pend.n ? XS.pendN : XS.num), nv(a.pend.m, a.pend.n ? XS.pendN : XS.num),
      nv(a.aut.n), nv(a.parc.n), nv(a.aut.m), nv(a.no.n), nv(a.no.m), nv(a.largas),
      nv(a.tope.n, a.tope.n ? XS.tope : XS.num), { v:obs.join(' · '), s: obs.length ? XS.obs : XS.td }])
  }

  // ── Hoja 3: Detalle ──
  const cabD = ['Fecha', 'Día', 'Trabajador', 'Cód.', 'Cargo', 'Sucursal', 'Área', 'Turno', 'Horario', 'Entrada turno', 'Llegada',
    'Antes del turno (min)', 'Estado', 'Autorizado (min)', 'No autorizado (min)', 'Tramo autorizado', 'Decidió', 'Fecha decisión',
    'Justificación', 'Salida', 'Salida anticipada (min)', 'Extra después del turno (min)', 'Decisión salida', 'HE del día (min)',
    'Al 1,5 (min)', 'Al 1,8 (min) · sobre el tope de 2 h', 'Trabajó (min)', 'Observaciones']
  const finD = 4 + dias.length
  const sumD = k => dias.reduce((s, r) => s + (k(r) || 0), 0)
  const stD = (ci, v) => ({ f:`SUBTOTAL(109,${colLetra(ci)}5:${colLetra(ci)}${finD})`, v, s:XS.totN })
  const totD = cabD.map(() => ({ v:null, s:XS.totL }))
  totD[0] = { f:`SUBTOTAL(103,A5:A${finD})`, v:dias.length, s:XS.totD }
  totD[2] = { v:'Total de las filas visibles', s:XS.totL }
  totD[11] = stD(11, tot.det); totD[13] = stD(13, tot.aut.m); totD[14] = stD(14, tot.no.m)
  totD[20] = stD(20, sumD(r => r.f.min_salida_anticipada_contable)); totD[21] = stD(21, sumD(r => r.extra))
  totD[23] = stD(23, sumD(r => r.he.tot)); totD[24] = stD(24, sumD(r => r.he.t15)); totD[25] = stD(25, sumD(r => r.he.t18))
  totD[26] = stD(26, sumD(r => r.f.min_trabajados_efectivos))
  const D = [banda('LLEGADAS ANTICIPADAS · DETALLE', XS.titulo, cabD.length), banda(`Período ${periodo.split(' · ')[0]}`, XS.sub, cabD.length), totD, cab(cabD, [2, 4, 18, 27])]
  for (const r of dias) {
    const f = r.f, v = f.val
    D.push([
      { v:serialFecha(r.F), s:XS.fecha }, { v:r.dow, s:XS.tdC }, { v:r.nombre, s:XS.td }, { v:f.cod_contaline, s:XS.tdC },
      { v:cargos[f.cod_contaline] || '', s:XS.td }, { v:r.suc, s:XS.td }, { v:areaDe(f.departamento), s:XS.td },
      { v:f.workshift_name || '', s:XS.td }, { v:f.schedule_name || '', s:XS.td },
      { v:reloj(r.ini), s:XS.hora }, { v:reloj(r.lleg), s:XS.hora }, { v:r.det, s:XS.num },
      { v:estadoDe(f), s: f.cat === 'pendiente' ? XS.pend : f.cat === 'autorizada' ? XS.aut : XS.noreq },
      { v: f.cat === 'pendiente' ? null : r.aut, s:XS.num }, { v:r.noAut, s:XS.num },
      { v:tramoDe(f, r.lleg, r.ini), s:XS.tdC },
      { v: v ? (noms[v.validado_por] || v.validado_por || '') : f.reservadoA ? `La valida ${f.reservadoA}` : '', s:XS.td },
      { v: v?.validado_at ? serialFechaHora(v.validado_at) : null, s:XS.fechaH },
      { v: v?.justificacion || '', s:XS.td },
      { v:reloj(r.sal), s:XS.hora },
      { v:f.min_salida_anticipada_contable || null, s:XS.num }, { v:r.extra || null, s:XS.num },
      { v: r.extra > 0 ? (f.valSal ? (f.valSal.decision === 'autorizada' ? 'Autorizada' : 'Rechazada') : 'Por decidir') : '', s:XS.td },
      // Lo que se paga al 1,8 es justo lo que pasa el tope legal de 2 h del día
      { v:r.he.tot || null, s:XS.num }, { v:r.he.t15 || null, s:XS.num }, { v:r.he.t18 || null, s: r.he.t18 ? XS.tope : XS.num },
      { v:f.min_trabajados_efectivos ?? null, s:XS.num },
      { v:r.obs.join(' · '), s: r.obs.length ? XS.obs : XS.td },
    ])
  }

  return [
    { nombre:'Resumen', filas:R, anchos:[62, 11, 11, 12, 12, 12, 12, 13, 12], altos:altR, combinar:combR, sinCuadricula:true },
    { nombre:'Por trabajador', filas:T, altos:{ 0:24, 3:44 }, congelar:{ filas:4 }, filtro:`A4:Q${finT}`, repetir:[4, 4],
      anchos:[34, 7, 26, 13, 7, 11, 10, 10, 10, 11, 9, 11, 11, 11, 10, 10, 58] },
    { nombre:'Detalle', filas:D, altos:{ 0:24, 3:44 }, congelar:{ filas:4, cols:3 }, filtro:`A4:AB${finD}`, repetir:[4, 4],
      anchos:[11, 5, 32, 7, 28, 13, 20, 16, 26, 9, 9, 10, 17, 11, 11, 12, 20, 16, 48, 9, 10, 11, 12, 10, 9, 13, 10, 40] },
  ]
}

// ─── Reporte Excel de horas extra (26-11-2026) ───────────────────────────────
// Salida + entrada + fuera de turno desde la fuente única v_asis_hhee_dia.
// Tres hojas: Resumen (autorizado por origen y tramo, pendientes por bandeja,
// por sucursal y criterios), Por trabajador y Detalle (un día por fila).
const CRITERIOS_HE = [
  'Horas extra = salida autorizada (menos lo compensado) + llegada anticipada autorizada + trabajo fuera de turno autorizado como horas extra. Es el mismo criterio con que la pre-nómina las paga.',
  'Tramo diario sobre el total del día: las primeras 2 h al 1,5 y el exceso al 1,8; ese exceso es lo que supera el tope legal de 2 horas extraordinarias por día (Art. 31).',
  'Pendientes: tiempo sin decisión de la jefatura, que no se paga mientras no se decida. Incluye el trabajo fuera de turno por decidir (por ejemplo, los sábados del CD Maipú), que se decide en Trabajo fuera de turno.',
  'Rechazadas: salidas no autorizadas y fuera de turno marcado "no corresponde". Las llegadas anticipadas no requeridas no son horas extra; se ven en el reporte de Llegada anticipada.',
  'Feriados: no generan horas extra; el día trabajado se paga aparte (6 h al 2,0).',
  'Las horas extra se liquidan con corte del 26 al 25. Minutos en número entero; la columna Horas muestra el mismo valor en h:mm.',
]

function hojasHHEE(filas, { cargos = {}, noms = {}, periodo = '', alcance = '', generado = '', avisoFT = null } = {}) {
  const dias = filas.map(f => {
    const [y, mo, d] = String(f.fecha).slice(0, 10).split('-').map(Number)
    const obs = []
    if (f.feriado) obs.push(`Feriado${f.feriado_nombre ? ` (${f.feriado_nombre})` : ''}: se paga aparte`)
    if (f.ftRow) obs.push(f.ftRow.clasificacion === 'marca_incompleta' ? 'Fuera de turno con marca incompleta'
      : f.ftRow.clasificacion === 'turno_no_cargado' ? 'Fuera de turno: turno no cargado en Workera' : 'Fuera de turno: día adicional')
    if (f.ftDec && !f.ftRow) obs.push('Decidido como fuera de turno antes de cargarse el turno')
    if (f.pSal) obs.push('Salida por decidir en Horas extra')
    if (f.pEnt) obs.push('Entrada por decidir en Llegada anticipada')
    if (f.ftPendDia) obs.push('Por decidir en Trabajo fuera de turno')
    return { f, obs, nombre: nombreProp(f.nombre), suc: f.sucursal_id || '—', dow: DIAS_SEM[new Date(y, mo - 1, d).getDay()] }
  }).sort((a, b) => a.suc.localeCompare(b.suc, 'es') || a.nombre.localeCompare(b.nombre, 'es') || String(a.f.fecha).localeCompare(String(b.f.fecha)))

  const k0 = () => ({ n:0, m:0, p:new Set() })
  const CLAVES = ['sal', 'ent', 'ft', 'tot', 't15', 't18', 'pend', 'pSal', 'pEnt', 'pFt', 'rech']
  const nuevo = () => ({ n:0, p:new Set(), fer:k0(), ...Object.fromEntries(CLAVES.map(k => [k, k0()])) })
  const sumar = (a, r) => {
    const f = r.f, c = f.cod_contaline
    a.n++; a.p.add(c)
    for (const k of CLAVES) {
      const v = f[k] || 0, cuenta = k === 'pend' ? f.pendDia : k === 'pFt' ? f.ftPendDia : v > 0
      if (cuenta) { a[k].n++; a[k].m += v; a[k].p.add(c) }
    }
    if (f.feriado) { a.fer.n++; a.fer.p.add(c) }
  }
  const tot = nuevo(), porSuc = new Map(), porTrab = new Map()
  for (const r of dias) {
    sumar(tot, r)
    if (!porSuc.has(r.suc)) porSuc.set(r.suc, nuevo())
    sumar(porSuc.get(r.suc), r)
    const c = r.f.cod_contaline
    if (!porTrab.has(c)) porTrab.set(c, { cod:c, nombre:r.nombre, suc:r.suc, cargo:cargos[c] || '', a:nuevo() })
    sumar(porTrab.get(c).a, r)
  }
  const banda = (v, s, n) => [{ v, s }, ...Array.from({ length: n - 1 }, () => ({ v:null, s }))]
  const cab = (titulos, izq = []) => titulos.map((v, i) => ({ v, s: izq.includes(i) ? XS.thL : XS.th }))

  // ── Hoja 1: Resumen ──
  const NC = 9, R = [], combR = [], altR = {}
  const push = (fila, alto) => { R.push(fila); if (alto) altR[R.length - 1] = alto; return R.length }
  let n = push(banda('REPORTE DE HORAS EXTRA', XS.titulo, NC), 26); combR.push(`A${n}:I${n}`)
  n = push(banda('Outlet de Puertas SpA · Control de Asistencia · salida, entrada y fuera de turno', XS.sub, NC), 18); combR.push(`A${n}:I${n}`)
  push([])
  const meta = [['Período', periodo], ['Alcance', alcance], ['Generado', generado]]
  if (avisoFT) meta.push(['Aviso', `No se pudieron leer las horas extra del período (${avisoFT}).`])
  for (const [l, v] of meta) { n = push([{ v:l, s:XS.lbl }, { v, s: l === 'Aviso' ? XS.obs : XS.txt }]); combR.push(`B${n}:I${n}`) }
  const kpi = (l, k, st = 'n') => push([
    { v:l, s: st === 'b' ? XS.tdB : st === 'sub' ? XS.tdSub : st === 'p' ? XS.pend : XS.td },
    ...[k.n, k.p.size, k.m].map(v => ({ v, s: st === 'b' ? XS.numB : st === 'p' ? XS.pendN : XS.num })),
    { v:serialHora(k.m), s: st === 'b' ? XS.hmB : XS.hm }])
  const cabK = cab(['Indicador', 'Días', 'Personas', 'Minutos', 'Horas (h:mm)'], [0])
  push([]); push([{ v:'Horas extra autorizadas', s:XS.sec }], 18); push(cabK, 20)
  kpi('HE autorizadas (las que paga la pre-nómina)', tot.tot, 'b')
  kpi('de salida (después del turno)', tot.sal, 'sub')
  kpi('de entrada (llegada anticipada autorizada)', tot.ent, 'sub')
  kpi('fuera de turno (sábados y días sin turno)', tot.ft, 'sub')
  kpi('Al 1,5 (hasta 2 h por día)', tot.t15)
  kpi('Al 1,8 (exceso sobre el tope legal de 2 h)', tot.t18)
  push([]); push([{ v:'Pendientes de decisión', s:XS.sec }], 18); push(cabK, 20)
  kpi('Pendientes (no se pagan mientras no se decidan)', tot.pend, 'p')
  kpi('salida, en la bandeja Horas extra', tot.pSal, 'sub')
  kpi('entrada, en la bandeja Llegada anticipada', tot.pEnt, 'sub')
  kpi('fuera de turno, en Trabajo fuera de turno', tot.pFt, 'sub')
  push([]); push([{ v:'Otros', s:XS.sec }], 18); push(cabK, 20)
  kpi('Rechazadas (salida no autorizada y fuera de turno que no corresponde)', tot.rech)
  kpi('Feriados con tiempo extra (se pagan aparte, no como HE)', { n:tot.fer.n, p:tot.fer.p, m:0 })
  push([]); push([{ v:'Por sucursal', s:XS.sec }], 18)
  push(cab(['Sucursal', 'Personas', 'Días con HE', 'De salida (min)', 'De entrada (min)', 'Fuera de turno (min)', 'HE autorizadas (min)',
    'Al 1,8 (min)', 'Pendientes (min)'], [0]), 30)
  const filaSuc = (l, a, t) => push([{ v:l, s: t ? XS.totL : XS.td },
    ...[a.p.size, a.n, a.sal.m, a.ent.m, a.ft.m, a.tot.m, a.t18.m, a.pend.m].map(v => ({ v, s: t ? XS.totN : XS.num }))])
  for (const [sn, a] of [...porSuc].sort((x, y) => x[0].localeCompare(y[0], 'es'))) filaSuc(sn, a)
  filaSuc('Total', tot, true)
  push([]); push([{ v:'Criterios', s:XS.sec }], 18)
  for (const t of CRITERIOS_HE) { n = push(banda(t, XS.nota, NC), 30); combR.push(`A${n}:I${n}`) }

  // ── Hoja 2: Por trabajador ──
  const trab = [...porTrab.values()].sort((x, y) => x.suc.localeCompare(y.suc, 'es') || x.nombre.localeCompare(y.nombre, 'es'))
  const cabT = ['Trabajador', 'Cód.', 'Cargo', 'Sucursal', 'Días con HE', 'De salida (min)', 'De entrada (min)', 'Fuera de turno (min)',
    'HE autorizadas (min)', 'Al 1,5 (min)', 'Al 1,8 (min)', 'Días sobre 2 h', 'Pendiente (min)', 'Rechazado (min)', 'Observación']
  const finT = 4 + trab.length
  const stT = (ci, v) => ({ f:`SUBTOTAL(109,${colLetra(ci)}5:${colLetra(ci)}${finT})`, v, s:XS.totN })
  const T = [banda('HORAS EXTRA · POR TRABAJADOR', XS.titulo, cabT.length), banda(`${periodo} · ${alcance}`, XS.sub, cabT.length)]
  T.push([{ f:`SUBTOTAL(103,A5:A${finT})`, v:trab.length, s:XS.totP }, { v:null, s:XS.totL },
    { v:'Total de las filas visibles', s:XS.totL }, { v:null, s:XS.totL },
    stT(4, tot.n), stT(5, tot.sal.m), stT(6, tot.ent.m), stT(7, tot.ft.m), stT(8, tot.tot.m), stT(9, tot.t15.m), stT(10, tot.t18.m),
    stT(11, tot.t18.n), stT(12, tot.pend.m), stT(13, tot.rech.m), { v:null, s:XS.totL }])
  T.push(cab(cabT, [0, 2, 3, 14]))
  const pl = (k, uno, varios) => k === 1 ? uno : varios
  for (const w of trab) {
    const a = w.a, nv = (v, s = XS.num) => ({ v: v || null, s })
    const obs = [
      a.pFt.n && `${a.pFt.n} ${pl(a.pFt.n, 'día', 'días')} fuera de turno por decidir`,
      a.pEnt.n && `${a.pEnt.n} ${pl(a.pEnt.n, 'entrada', 'entradas')} por decidir`,
      a.pSal.n && `${a.pSal.n} ${pl(a.pSal.n, 'salida', 'salidas')} por decidir`,
      a.fer.n && `${a.fer.n} ${pl(a.fer.n, 'feriado', 'feriados')} (se pagan aparte)`,
    ].filter(Boolean)
    T.push([{ v:w.nombre, s:XS.tdB }, { v:w.cod, s:XS.tdC }, { v:w.cargo, s:XS.td }, { v:w.suc, s:XS.td },
      nv(a.n), nv(a.sal.m), nv(a.ent.m), nv(a.ft.m), nv(a.tot.m, XS.numB), nv(a.t15.m), nv(a.t18.m, a.t18.m ? XS.tope : XS.num),
      nv(a.t18.n), nv(a.pend.m, a.pend.m ? XS.pendN : XS.num), nv(a.rech.m), { v:obs.join(' · '), s: obs.length ? XS.obs : XS.td }])
  }

  // ── Hoja 3: Detalle ──
  const cabD = ['Fecha', 'Día', 'Trabajador', 'Cód.', 'Cargo', 'Sucursal', 'Turno',
    'Salida detectada (min)', 'Salida autorizada (min)', 'Salida', 'Entrada detectada (min)', 'Entrada autorizada (min)', 'Entrada',
    'Fuera de turno trabajado (min)', 'Fuera de turno autorizado (min)', 'Fuera de turno',
    'HE del día (min)', 'Al 1,5 (min)', 'Al 1,8 (min) · sobre el tope de 2 h', 'Pendiente (min)', 'Rechazado (min)',
    'Observaciones', 'Justificación', 'Decidió']
  const finD = 4 + dias.length
  const sumD = k => dias.reduce((s, r) => s + (k(r) || 0), 0)
  const stD = (ci, v) => ({ f:`SUBTOTAL(109,${colLetra(ci)}5:${colLetra(ci)}${finD})`, v, s:XS.totN })
  const totD = cabD.map(() => ({ v:null, s:XS.totL }))
  totD[0] = { f:`SUBTOTAL(103,A5:A${finD})`, v:dias.length, s:XS.totD }
  totD[2] = { v:'Total de las filas visibles', s:XS.totL }
  totD[7] = stD(7, sumD(r => r.f.ftRow ? 0 : r.f.ex)); totD[8] = stD(8, tot.sal.m)
  totD[10] = stD(10, sumD(r => r.f.ftRow ? 0 : r.f.an)); totD[11] = stD(11, tot.ent.m)
  totD[13] = stD(13, sumD(r => r.f.ftRow?.min_trabajados)); totD[14] = stD(14, tot.ft.m)
  totD[16] = stD(16, tot.tot.m); totD[17] = stD(17, tot.t15.m); totD[18] = stD(18, tot.t18.m)
  totD[19] = stD(19, tot.pend.m); totD[20] = stD(20, tot.rech.m)
  const D = [banda('HORAS EXTRA · DETALLE', XS.titulo, cabD.length), banda(`Período ${periodo.split(' · ')[0]}`, XS.sub, cabD.length),
    totD, cab(cabD, [2, 4, 21, 22, 23])]
  for (const r of dias) {
    const f = r.f, js = justifHE(f)
    const st = k => {
      const p = parteHE(f, k)
      if (!p) return { v:'', s:XS.td }
      return { v: f.feriado && p.e === 'Autorizada' ? 'Autorizada · feriado' : p.e,
        s: p.e === 'Autorizada' ? XS.aut : p.e === 'Por decidir' ? XS.pend : p.e === 'Rechazada' || p.e === 'No corresponde' ? XS.rech : XS.noreq }
    }
    D.push([
      { v:serialFecha(f.fecha), s:XS.fecha }, { v:r.dow, s:XS.tdC }, { v:r.nombre, s:XS.td }, { v:f.cod_contaline, s:XS.tdC },
      { v:cargos[f.cod_contaline] || '', s:XS.td }, { v:r.suc, s:XS.td }, { v:f.workshift_name || (f.ftRow ? 'Sin turno' : ''), s:XS.td },
      { v: f.ftRow ? null : (f.ex || null), s:XS.num }, { v:f.sal || null, s:XS.num }, st('sal'),
      { v: f.ftRow ? null : (f.an || null), s:XS.num }, { v:f.ent || null, s:XS.num }, st('ent'),
      { v: f.ftRow ? (f.ftRow.min_trabajados ?? null) : null, s:XS.num }, { v:f.ft || null, s:XS.num }, st('ft'),
      { v:f.tot || null, s:XS.numB }, { v:f.t15 || null, s:XS.num }, { v:f.t18 || null, s: f.t18 ? XS.tope : XS.num },
      { v:f.pend || null, s: f.pend ? XS.pendN : XS.num }, { v:f.rech || null, s:XS.num },
      { v:r.obs.join(' · '), s: r.obs.length ? XS.obs : XS.td },
      { v: js.map(([o, t]) => js.length > 1 ? `${o}: ${t}` : t).join(' · '), s:XS.td },
      { v: decidioHE(f, noms), s:XS.td },
    ])
  }

  return [
    { nombre:'Resumen', filas:R, anchos:[68, 11, 11, 12, 12, 12, 13, 12, 12], altos:altR, combinar:combR, sinCuadricula:true },
    { nombre:'Por trabajador', filas:T, altos:{ 0:24, 3:44 }, congelar:{ filas:4 }, filtro:`A4:O${finT}`, repetir:[4, 4],
      anchos:[34, 7, 26, 13, 9, 11, 11, 12, 12, 10, 10, 9, 11, 11, 52] },
    { nombre:'Detalle', filas:D, altos:{ 0:24, 3:44 }, congelar:{ filas:4, cols:3 }, filtro:`A4:X${finD}`, repetir:[4, 4],
      anchos:[11, 5, 32, 7, 26, 13, 16, 10, 10, 12, 10, 10, 12, 11, 11, 12, 10, 9, 13, 10, 10, 40, 48, 22] },
  ]
}

// ─── Modal de decisión de llegada anticipada ──────────────────────────────────
// Sirve para uno o varios días: la regla (todo, rango, minutos o nada) se aplica
// a cada día con sus propias horas, y la vista previa muestra el resultado y
// cómo queda el día en los tramos de pago (1,5 / 1,8).
function Opcion({ k, modo, onElegir, titulo, desc, children }) {
  const on = modo === k, gris = k === 'nada'
  return (
    <div onClick={() => { if (!on) onElegir(k) }}
      style={{ padding:'10px 12px', borderRadius:10, cursor: on ? 'default' : 'pointer',
        border:`1.5px solid ${on ? (gris ? '#8E8E93' : LT.aut) : 'var(--border)'}`,
        background: on ? (gris ? 'rgba(142,142,147,.07)' : 'rgba(30,122,68,.05)') : 'var(--bg-surface)' }}>
      <label style={{ display:'flex', alignItems:'center', gap:9, cursor:'pointer' }}>
        <input type='radio' name='modo-entrada' checked={on} onChange={() => onElegir(k)}/>
        <span style={{ fontWeight:650, fontSize:13.5 }}>{titulo}</span>
        {desc && <span style={{ marginLeft:'auto', fontSize:12, color:'var(--text-muted)', fontVariantNumeric:'tabular-nums', textAlign:'right' }}>{desc}</span>}
      </label>
      {on && children && <div style={{ marginTop:10, paddingLeft:25 }}>{children}</div>}
    </div>
  )
}

// foco: qué se está decidiendo ('entrada' o 'salida'); la otra fila muestra su estado
function ContextoDia({ f, ax, tramo, tramoSal, marcas, foco = 'entrada' }) {
  const F = f.fecha
  const eEsp = minDia(f.entrada_esperada, F), sEsp = minDia(f.salida_esperada, F)
  const eReal = minDia(f.entrada_real, F), sReal = minDia(f.salida_real, F)
  const cIni = minDia(f.inicio_colacion_real, F), cFin = minDia(f.fin_colacion_real, F)
  const span = Math.max(ax.fin - ax.ini, 60)
  const px = m => `${(Math.min(Math.max(m, ax.ini), ax.fin) - ax.ini) / span * 100}%`
  // Etiquetas sobre la barra: las vecinas se abren hacia lados opuestos
  const etq = []
  if (eReal != null) etq.push({ m:eReal, t:`llegó ${hhmm(eReal)}`, izq: eEsp == null || eReal <= eEsp, fuerte:true })
  if (eEsp != null) etq.push({ m:eEsp, t:`inicio turno ${hhmm(eEsp)}`, izq: eReal != null && eReal > eEsp })
  const salidaJunta = sReal != null && sEsp != null && Math.abs(sReal - sEsp) < 3
  if (sEsp != null && !salidaJunta) etq.push({ m:sEsp, t:`término ${hhmm(sEsp)}`, izq: sReal != null && sReal > sEsp })
  if (sReal != null) etq.push({ m:sReal, t:`salió ${hhmm(sReal)}`, izq: !salidaJunta && sEsp != null && sReal < sEsp, fuerte:true })
  const salAnt = f.min_salida_anticipada_contable || 0, extra = f.min_extra_dia || 0
  const estSal = f.valSal ? (f.valSal.decision === 'autorizada' ? 'autorizada' : 'rechazada') : 'por decidir'
  const antesSal = f.minAntes || 0
  const estEnt = f.valEnt ? (f.valEnt.decision === 'autorizada' ? `autorizada ${fMin(f.entAutDia || 0)}` : 'no requerida') : 'por decidir'
  return (
    <div>
      <div style={{ position:'relative', height:18, marginBottom:4 }}>
        {etq.map((e, i) => (
          <span key={i} style={{ position:'absolute', left:px(e.m), bottom:0, whiteSpace:'nowrap', fontSize:11.5,
            transform: e.izq ? 'translateX(calc(-100% - 5px))' : 'translateX(5px)', fontVariantNumeric:'tabular-nums',
            fontWeight: e.fuerte ? 700 : 500, color: e.fuerte ? 'var(--text)' : 'var(--text-muted)' }}>{e.t}</span>
        ))}
      </div>
      <LineaDia f={f} ax={ax} alto={30} tramo={tramo} tramoSal={tramoSal} marcas={marcas} detalle/>
      <div style={{ marginTop:5 }}><EjeHoras ax={ax}/></div>

      <table style={{ marginTop:12, borderCollapse:'collapse', fontSize:12.5, fontVariantNumeric:'tabular-nums' }}>
        <thead>
          <tr>{['', 'Debía', 'Marcó', ''].map((h, i) => <th key={i} style={stTh}>{h}</th>)}</tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ ...stTd, color:'var(--text-muted)' }}>Entrada</td>
            <td style={stTd}>{hhmm(eEsp)}</td>
            <td style={stTd}><b>{eReal != null ? hhmm(eReal) : 'sin marca'}</b></td>
            {foco === 'salida' ? (
              <td style={stTd}>
                {antesSal > 0
                  ? <span style={{ color:LT.antes, fontWeight:650 }}>{fMin(antesSal)} antes del turno · {estEnt}</span>
                  : <span style={{ color:'var(--text-muted)' }}>sin llegada anticipada</span>}
              </td>
            ) : (
              <td style={{ ...stTd, color:LT.antes, fontWeight:700 }}>{fMin(f.minutos)} antes del turno</td>
            )}
          </tr>
          <tr>
            <td style={{ ...stTd, color:'var(--text-muted)' }}>Salida</td>
            <td style={stTd}>{hhmm(sEsp)}</td>
            <td style={stTd}><b>{sReal != null ? hhmm(sReal) : 'sin marca'}</b></td>
            <td style={stTd}>
              {sReal == null ? '—'
                : salAnt > 0 ? <span style={{ color:LT.salida, fontWeight:650 }}>{fMin(salAnt)} antes del término</span>
                : extra > 0 ? (foco === 'salida'
                  ? <span style={{ color:LT.despues, fontWeight:700 }}>+{fMin(extra)} después del turno</span>
                  : <span style={{ color:LT.despues, fontWeight:650 }}>+{fMin(extra)} después del turno · {estSal}</span>)
                : <span style={{ color:'var(--text-muted)' }}>a la hora</span>}
            </td>
          </tr>
          <tr>
            <td style={{ ...stTd, color:'var(--text-muted)' }}>Colación</td>
            <td style={stTd}>{f.min_colacion_esperada ? fMin(f.min_colacion_esperada) : '—'}</td>
            <td style={stTd}>{cIni != null && cFin != null ? <b>{hhmm(cIni)}–{hhmm(cFin)}</b> : 'no marcada'}</td>
            <td style={{ ...stTd, color:'var(--text-muted)' }}>{f.min_colacion_real > 0 ? fMin(f.min_colacion_real) : ''}</td>
          </tr>
          <tr>
            <td style={{ ...stTd, color:'var(--text-muted)' }}>Jornada</td>
            <td style={stTd}>{fMin(f.min_turno_neto)}</td>
            <td style={stTd}><b>{fMin(f.min_trabajados_efectivos)}</b></td>
            <td style={{ ...stTd, color:'var(--text-muted)' }}>trabajados · {fMin(f.min_presencia)} de presencia</td>
          </tr>
        </tbody>
      </table>

      <div style={{ display:'flex', gap:6, flexWrap:'wrap', alignItems:'center', marginTop:10, fontSize:11.5 }}>
        <span style={{ color:'var(--text-muted)', marginRight:2 }}>Marcas del reloj</span>
        {marcas == null ? <span style={{ color:'var(--text-muted)' }}>cargando…</span>
          : marcas.length === 0 ? <span style={{ color:'var(--text-muted)' }}>sin detalle</span>
          : marcas.map((mk, i) => (
            <span key={i} style={{ padding:'2px 9px', borderRadius:100, border:'1px solid var(--border)', background:'var(--bg-card)',
              fontVariantNumeric:'tabular-nums', whiteSpace:'nowrap' }}>
              <b style={{ fontWeight:650 }}>{hhmm(minDia(mk.hora, F))}</b> {mk.tipo === 0 ? 'entrada' : 'salida'}
              {mk.origen && String(mk.origen).toUpperCase() !== 'RELOJ' ? ` · ${String(mk.origen).toLowerCase()}` : ''}
            </span>
          ))}
      </div>
    </div>
  )
}

function TablaDias({ planes, modo, ax }) {
  const varias = new Set(planes.map(p => p.item.cod_contaline)).size > 1
  const cab = [varias ? 'Persona' : null, 'Día', 'Llegó', 'Debía', 'Antes', modo ? 'Se autoriza' : null, 'Día completo'].filter(Boolean)
  return (
    <div style={{ maxHeight:300, overflowY:'auto', border:'1px solid var(--border)', borderRadius:10 }}>
      <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12.5, fontVariantNumeric:'tabular-nums' }}>
        <thead>
          <tr>{cab.map(h => (
            <th key={h} style={{ ...stTh, padding:'8px 10px', position:'sticky', top:0, background:'var(--bg-card)', zIndex:1 }}>{h}</th>
          ))}</tr>
        </thead>
        <tbody>
          {planes.map(p => {
            const f = p.item, aut = p.decision === 'autorizada'
            const fv = modo ? { ...f, cat: aut ? 'autorizada' : 'rechazada' } : f
            const td = { ...stTd, padding:'6px 10px' }
            return (
              <tr key={f.key}>
                {varias && <td style={{ ...td, maxWidth:170, overflow:'hidden', textOverflow:'ellipsis' }}>{nombreProp(f.nombre).split(' ').slice(0, 2).join(' ')}</td>}
                <td style={td}>{fDiaFecha(f.fecha)}{f.es_feriado && <span style={{ color:LT.turno, fontWeight:650 }}> · feriado</span>}</td>
                <td style={td}>{hhmm(minDia(f.entrada_real, f.fecha))}</td>
                <td style={td}>{hhmm(minDia(f.entrada_esperada, f.fecha))}</td>
                <td style={td}>{fMin(f.minutos)}</td>
                {modo && (
                  <td style={{ ...td, fontWeight:650, color: aut ? LT.aut : 'var(--text-muted)' }}>
                    {aut ? fMin(p.min) : 'no requerida'}
                    {aut && p.desde != null && p.min < (f.minutos || 0) && (
                      <span style={{ fontWeight:400, color:'var(--text-muted)' }}> · {hhmm(p.desde)}–{hhmm(p.hasta)}</span>
                    )}
                  </td>
                )}
                <td style={{ ...td, width:'42%', minWidth:220, whiteSpace:'normal' }}>
                  <LineaDia f={fv} ax={ax} alto={14} tramo={modo ? (aut && p.desde != null ? { desde:p.desde, hasta:p.hasta } : null) : undefined}/>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function AvisosEntrada({ items }) {
  const av = []
  if (items.length === 1) {
    const f = items[0]
    if (f.es_feriado) av.push([LT.turno, `Feriado${f.feriado_nombre ? ` (${f.feriado_nombre})` : ''}: en feriado no se generan horas extra; el día trabajado se paga aparte (6 h al 2,0). Lo que decidas queda registrado, pero no cambia el pago.`])
    if ((f.min_salida_anticipada_contable || 0) > 0) av.push([LT.salida, `Ese día salió ${fMin(f.min_salida_anticipada_contable)} antes del término de su turno.`])
    if ((f.min_presencia || 0) > 600) av.push([LT.antes, `Estuvo ${fMin(f.min_presencia)} en la empresa ese día.`])
    if (f.turno_corregido) av.push(['#6E6E73', 'El turno de este día fue corregido manualmente.'])
  } else {
    const nFer = items.filter(i => i.es_feriado).length
    const nSal = items.filter(i => (i.min_salida_anticipada_contable || 0) > 0).length
    const nLar = items.filter(i => (i.min_presencia || 0) > 600).length
    if (nFer) av.push([LT.turno, `${nFer} ${nFer === 1 ? 'día es feriado' : 'días son feriado'}: no generan horas extra (el día trabajado se paga aparte).`])
    if (nSal) av.push([LT.salida, `${nSal} ${nSal === 1 ? 'día tiene' : 'días tienen'} salida anticipada: revísalos en la columna "Día completo".`])
    if (nLar) av.push([LT.antes, `${nLar} ${nLar === 1 ? 'día' : 'días'} con más de 10 h de presencia.`])
  }
  if (!av.length) return null
  return (
    <div style={{ display:'grid', gap:6 }}>
      {av.map(([c, t], i) => (
        <div key={i} style={{ fontSize:12.5, lineHeight:1.45, padding:'7px 11px', borderRadius:8, borderLeft:`3px solid ${c}`, background:'var(--bg-card)' }}>{t}</div>
      ))}
    </div>
  )
}

function ModalEntrada({ items, modoInicial = null, onCerrar, onConfirmar }) {
  const uno = items.length === 1 ? items[0] : null
  const lleg1 = uno ? minDia(uno.entrada_real, uno.fecha) : null
  const ini1 = uno ? minDia(uno.entrada_esperada, uno.fecha) : null
  const [modo, setModo] = useState(modoInicial)
  const [desde, setDesde] = useState(() => lleg1 != null && ini1 != null ? hhmm(Math.max(lleg1, ini1 - 60)) : '')
  const [hasta, setHasta] = useState(() => ini1 != null ? hhmm(ini1) : '')
  const [hastaInicio, setHastaInicio] = useState(true)
  const [minutos, setMinutos] = useState(() => uno ? String(Math.min(uno.minutos || 0, 60)) : '')
  const [just, setJust] = useState(modoInicial === 'nada' ? DEF_NADA : '')
  const [enviando, setEnviando] = useState(false)
  const [marcas, setMarcas] = useState(null)

  // Las marcas del reloj se traen solo al abrir un día (no en la carga masiva)
  useEffect(() => {
    if (!uno) return
    let vivo = true
    supabase.from('v_asis_jornadas').select('marcajes_detalle')
      .eq('cod_contaline', uno.cod_contaline).eq('fecha', uno.fecha).maybeSingle()
      .then(({ data }) => { if (vivo) setMarcas(Array.isArray(data?.marcajes_detalle) ? data.marcajes_detalle : []) },
            () => { if (vivo) setMarcas([]) })
    return () => { vivo = false }
  }, [uno])
  useEffect(() => {
    const k = e => { if (e.key === 'Escape' && !enviando) onCerrar() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [enviando, onCerrar])

  const desdeM = deHHMM(desde), hastaM = hastaInicio ? null : deHHMM(hasta)
  const minN = Math.floor(Number(minutos) || 0)
  const regla = useMemo(() => ({ modo, desde:desdeM, hasta:hastaM, minutos:minN }), [modo, desdeM, hastaM, minN])
  const planes = useMemo(() => items.map(item => ({ item, ...planDia(item, regla) })), [items, regla])
  const he = useMemo(() => planes.map(p => heDia(p.item, p.decision === 'autorizada' ? p.min : 0)), [planes])
  const axUno = useMemo(() => uno ? ejeDe([uno], 45) : null, [uno])
  const axVarios = useMemo(() => ejeDe(items), [items])

  const totDet = items.reduce((s, i) => s + (i.minutos || 0), 0)
  const totAut = planes.reduce((s, p) => s + (p.decision === 'autorizada' ? p.min : 0), 0)
  const nAut = planes.filter(p => p.decision === 'autorizada').length
  const t15 = he.reduce((s, h) => s + h.t15, 0), t18 = he.reduce((s, h) => s + h.t18, 0)
  const sobreTope = he.filter(h => h.tot > TOPE_MIN).length
  const personas = new Set(items.map(i => i.cod_contaline)).size
  const rangoMal = modo === 'rango' && !hastaInicio && desdeM != null && hastaM != null && hastaM <= desdeM
  const reglaOk = modo === 'todo' || modo === 'nada'
    || (modo === 'rango' && desdeM != null && (hastaInicio || (hastaM != null && !rangoMal)))
    || (modo === 'minutos' && minN > 0)
  const p1 = planes[0]
  const sinEfecto = !!uno && (modo === 'rango' || modo === 'minutos') && reglaOk && p1.decision !== 'autorizada'
  const ok = !!modo && reglaOk && !sinEfecto && just.trim().length >= 15 && !enviando
  const fVista = uno && modo ? { ...uno, cat: p1.decision === 'autorizada' ? 'autorizada' : 'rechazada' } : uno
  const tramo1 = uno && modo ? (p1.decision === 'autorizada' && p1.desde != null ? { desde:p1.desde, hasta:p1.hasta } : null) : undefined

  const elegir = k => {
    setModo(k)
    setJust(j => k === 'nada' ? (j.trim() ? j : DEF_NADA) : (j === DEF_NADA ? '' : j))
  }
  async function confirmar() {
    if (!ok) return
    setEnviando(true)
    await onConfirmar(planes.map(p => ({ item:p.item, decision:p.decision, min:p.min || 0,
      desde: p.desde != null ? hhmm(p.desde) : null, hasta: p.hasta != null ? hhmm(p.hasta) : null,
      nota: p.nota || null })), just.trim())
  }
  const etiqueta = enviando ? 'Guardando…' : !modo ? 'Elige qué autorizar'
    : uno ? (p1.decision === 'autorizada' ? `Autorizar ${fMin(p1.min)}` : 'Marcar como no requerida')
    : `Registrar ${items.length} días`

  return (
    <div onClick={() => { if (!enviando) onCerrar() }} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:1000,
      display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}>
      <div onClick={e => e.stopPropagation()} role='dialog' aria-modal='true' aria-label='Decidir llegada anticipada'
        style={{ background:'var(--bg-surface)', borderRadius:14, width:'100%', maxWidth:880, maxHeight:'92vh', overflowY:'auto',
          border:'1px solid var(--border)', boxShadow:'0 18px 50px rgba(0,0,0,.22)' }}>
        <div style={{ padding:'18px 22px 12px', borderBottom:'1px solid var(--border)', display:'flex', gap:12, alignItems:'flex-start' }}>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:12, color:'var(--text-muted)', marginBottom:2 }}>Llegada anticipada</div>
            {uno ? (
              <>
                <div style={{ fontSize:17, fontWeight:700 }}>{nombreProp(uno.nombre)}</div>
                <div style={{ fontSize:12.5, color:'var(--text-muted)', marginTop:2 }}>
                  {cap(fDiaLargo(uno.fecha))} · {uno.sucursal_id} · turno {uno.workshift_name || '—'} ({uno.schedule_name || `${hhmm(ini1)} - ${hhmm(minDia(uno.salida_esperada, uno.fecha))}`})
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize:17, fontWeight:700 }}>
                  {items.length} días · {personas > 1 ? `${personas} personas` : nombreProp(items[0].nombre)}
                </div>
                <div style={{ fontSize:12.5, color:'var(--text-muted)', marginTop:2 }}>{fMin(totDet)} detectados antes del turno</div>
              </>
            )}
          </div>
          <button onClick={onCerrar} disabled={enviando} aria-label='Cerrar'
            style={{ background:'none', border:'none', fontSize:18, cursor:'pointer', color:'var(--text-muted)', lineHeight:1 }}>✕</button>
        </div>

        <div style={{ padding:'16px 22px', display:'grid', gap:16 }}>
          {uno ? <ContextoDia f={fVista} ax={axUno} tramo={tramo1} marcas={marcas}/> : <TablaDias planes={planes} modo={modo} ax={axVarios}/>}
          <AvisosEntrada items={items}/>

          <div>
            <div style={{ fontSize:13.5, fontWeight:700, marginBottom:8 }}>
              ¿Cuánto de este tiempo pediste?
              {!uno && <span style={{ fontWeight:400, fontSize:12, color:'var(--text-muted)' }}> Se aplica a cada día con sus propias horas.</span>}
            </div>
            <div style={{ display:'grid', gap:8 }}>
              <Opcion k='todo' modo={modo} onElegir={elegir} titulo='Todo lo que llegó antes'
                desc={uno ? `${fMin(uno.minutos)} · ${hhmm(lleg1)} → ${hhmm(ini1)}` : `${fMin(totDet)} en ${items.length} días`}/>
              <Opcion k='rango' modo={modo} onElegir={elegir} titulo='Un rango horario'
                desc={uno ? `entre ${hhmm(lleg1)} y ${hhmm(ini1)}` : 'mismo horario para cada día'}>
                <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', fontSize:12.5 }}>
                  <span>Desde</span>
                  <input type='time' value={desde} onChange={e => setDesde(e.target.value)} aria-label='Desde' style={inp}/>
                  <span>hasta</span>
                  <input type='time' value={hastaInicio ? (uno ? hhmm(ini1) : '') : hasta} disabled={hastaInicio}
                    onChange={e => setHasta(e.target.value)} aria-label='Hasta' style={{ ...inp, opacity: hastaInicio ? .55 : 1 }}/>
                  <label style={{ display:'inline-flex', alignItems:'center', gap:5, color:'var(--text-muted)', cursor:'pointer' }}>
                    <input type='checkbox' checked={hastaInicio} onChange={e => {
                      setHastaInicio(e.target.checked)
                      if (!e.target.checked && !hasta && ini1 != null) setHasta(hhmm(ini1))
                    }}/>
                    el inicio del turno
                  </label>
                </div>
                <div style={stHint}>
                  {!uno && hastaInicio ? '"Hasta" usa el inicio del turno de cada día. ' : ''}
                  Nunca se autoriza antes de que llegara ni después de que empezara su turno.
                </div>
                {rangoMal && <div style={{ ...stHint, color:LT.salida }}>La hora de término debe ser posterior a la de inicio.</div>}
              </Opcion>
              <Opcion k='minutos' modo={modo} onElegir={elegir} titulo='Una cantidad de minutos'
                desc={uno ? `hasta ${fMin(uno.minutos)}` : 'contados desde el inicio del turno'}>
                <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', fontSize:12.5 }}>
                  <input type='number' min={1} max={600} step={5} value={minutos} onChange={e => setMinutos(e.target.value)}
                    aria-label='Minutos' style={{ ...inp, width:84 }}/>
                  <span>min</span>
                  {[15, 30, 45, 60, 90, 120].map(n => (
                    <button key={n} type='button' onClick={() => setMinutos(String(n))} style={stChipNum(minN === n)}>{n}</button>
                  ))}
                </div>
                <div style={stHint}>Se cuentan hacia atrás desde el inicio del turno, con tope en lo que llegó antes.</div>
              </Opcion>
              <Opcion k='nada' modo={modo} onElegir={elegir} titulo='Nada: no la pedí' desc='queda como no requerida'/>
            </div>
          </div>

          {modo && (
            <div style={{ padding:'11px 14px', borderRadius:10, background:'var(--bg-card)', border:'1px solid var(--border)',
              fontSize:13, lineHeight:1.55, fontVariantNumeric:'tabular-nums' }}>
              {uno ? (
                sinEfecto ? (
                  <div style={{ color:LT.salida }}>El tramo elegido no cubre tiempo antes del turno (llegó {hhmm(lleg1)} y su turno empezaba a las {hhmm(ini1)}).</div>
                ) : p1.decision === 'autorizada' ? (
                  <div>
                    Se autoriza <b style={{ color:LT.aut }}>{fMin(p1.min)}</b>{p1.min < (uno.minutos || 0) ? ` de ${fMin(uno.minutos)}` : ''}
                    {p1.desde != null && <span style={{ color:'var(--text-muted)' }}> · de {hhmm(p1.desde)} a {hhmm(p1.hasta)}</span>}
                    {p1.min < (uno.minutos || 0) && <span style={{ color:'var(--text-muted)' }}>; el resto ({fMin((uno.minutos || 0) - p1.min)}) queda como no requerido</span>}.
                  </div>
                ) : (
                  <div>Queda como <b>no requerida</b>: no se paga como hora extra.</div>
                )
              ) : (
                <div>
                  {nAut > 0
                    ? <>Se autoriza{nAut === 1 ? '' : 'n'} <b style={{ color:LT.aut }}>{fMin(totAut)}</b> de {fMin(totDet)} en {nAut} {nAut === 1 ? 'día' : 'días'}</>
                    : <>Ningún día queda autorizado</>}
                  {items.length - nAut > 0 && (
                    <span style={{ color:'var(--text-muted)' }}> · {items.length - nAut} {items.length - nAut === 1 ? 'queda' : 'quedan'} como no requerida{items.length - nAut === 1 ? '' : 's'}{modo !== 'nada' ? ' (sin tiempo dentro del tramo)' : ''}</span>
                  )}.
                </div>
              )}
              {totAut > 0 && !sinEfecto && (
                <div style={{ fontSize:12.5, color:'var(--text-muted)', marginTop:4 }}>
                  {uno ? (he[0].feriado
                    ? 'Es feriado: no genera horas extra; el día trabajado se paga aparte.'
                    : <>
                        Horas extra del día con esta decisión: <b style={{ color:'var(--text)' }}>{fMin(he[0].tot)}</b>
                        {he[0].sal > 0 && ` (incluye ${fMin(he[0].sal)} de salida ya autorizada)`}
                        {' → '}{fMin(he[0].t15)} al 1,5{he[0].t18 > 0 && ` · ${fMin(he[0].t18)} al 1,8`}.
                        {he[0].tot > TOPE_MIN && <b style={{ color:LT.salida }}> Supera el tope legal de 2 h diarias (Art. 31).</b>}
                        {he[0].salPend > 0 && ` La salida de ese día (+${fMin(he[0].salPend)}) está por decidir: si se autoriza, se suma.`}
                      </>)
                  : <>
                      Horas extra de esos días: <b style={{ color:'var(--text)' }}>{fMin(t15)}</b> al 1,5
                      {t18 > 0 && <> · <b style={{ color:'var(--text)' }}>{fMin(t18)}</b> al 1,8</>}
                      {sobreTope > 0 && <b style={{ color:LT.salida }}> · {sobreTope} {sobreTope === 1 ? 'día supera' : 'días superan'} el tope legal de 2 h (Art. 31)</b>}.
                    </>}
                </div>
              )}
            </div>
          )}

          <div>
            <label style={{ display:'block', fontSize:12.5, fontWeight:650, marginBottom:5 }}>
              Justificación <span style={{ fontWeight:400, color:'var(--text-muted)' }}>· obligatoria, queda en el registro de la decisión</span>
            </label>
            <textarea value={just} onChange={e => setJust(e.target.value)} rows={2}
              placeholder={modo === 'nada' ? 'Ej: No hubo requerimiento; llegó antes por decisión propia.' : 'Ej: Le pedí llegar a las 10:30 para recibir el camión de cerraduras.'}
              style={{ width:'100%', boxSizing:'border-box', padding:'8px 10px', border:'1px solid var(--border)', borderRadius:8, fontSize:13,
                background:'var(--bg-app)', color:'var(--text)', fontFamily:'inherit', resize:'vertical' }}/>
            <div style={{ fontSize:11, marginTop:3, color: just.trim().length >= 15 ? LT.aut : 'var(--text-muted)' }}>
              {just.trim().length}/15 caracteres mínimos
            </div>
          </div>
        </div>

        <div style={{ padding:'12px 22px 18px', display:'flex', justifyContent:'flex-end', gap:8, borderTop:'1px solid var(--border)' }}>
          <button onClick={onCerrar} disabled={enviando} style={btnSec}>Cancelar</button>
          <button disabled={!ok} onClick={confirmar}
            style={{ ...btnPri, background: !modo || modo === 'nada' ? LT.antes : LT.aut, opacity: ok ? 1 : .5, cursor: ok ? 'pointer' : 'not-allowed' }}>
            {etiqueta}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Salida después del turno: autorización total o parcial ──────────────────
// Mismo esquema que la llegada anticipada (pedido de Gestión de Personas,
// 18-12-2026): todo, hasta completar 2 h del día, un rango, unos minutos o nada.
// Si el día queda sobre 2 h se advierte y se pide confirmarlo (sin bloqueo).
function TablaSalidas({ planes, ax }) {
  const varias = new Set(planes.map(p => p.item.cod_contaline)).size > 1
  const cab = [varias ? 'Persona' : null, 'Día', 'Término', 'Salió', 'Después', 'Se autoriza', 'HE del día', 'Día completo'].filter(Boolean)
  return (
    <div style={{ maxHeight:300, overflowY:'auto', border:'1px solid var(--border)', borderRadius:10 }}>
      <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12.5, fontVariantNumeric:'tabular-nums' }}>
        <thead>
          <tr>{cab.map(h => (
            <th key={h} style={{ ...stTh, padding:'8px 10px', position:'sticky', top:0, background:'var(--bg-card)', zIndex:1 }}>{h}</th>
          ))}</tr>
        </thead>
        <tbody>
          {planes.map(p => {
            const f = p.item, aut = p.decision === 'autorizada', h = p.he, det = f.min_extra_dia || 0
            const sobre = aut && !h.feriado && h.tot > TOPE_MIN
            const td = { ...stTd, padding:'6px 10px' }
            return (
              <tr key={f.key}>
                {varias && <td style={{ ...td, maxWidth:150, overflow:'hidden', textOverflow:'ellipsis' }}>{nombreProp(f.nombre).split(' ').slice(0, 2).join(' ')}</td>}
                <td style={td}>{fDiaFecha(f.fecha)}{f.es_feriado && <span style={{ color:LT.turno, fontWeight:650 }}> · feriado</span>}</td>
                <td style={td}>{hhmm(minDia(f.salida_esperada, f.fecha))}</td>
                <td style={td}>{hhmm(minDia(f.salida_real, f.fecha))}</td>
                <td style={td}>{fMin(det)}</td>
                <td style={{ ...td, fontWeight:650, color: aut ? LT.aut : 'var(--text-muted)' }}>
                  {aut ? fMin(p.min) : 'rechazada'}
                  {aut && p.desde != null && p.min < det && (
                    <span style={{ fontWeight:400, color:'var(--text-muted)' }}> · {hhmm(p.desde)}–{hhmm(p.hasta)}</span>
                  )}
                </td>
                <td style={{ ...td, fontWeight: sobre ? 700 : 500, color: sobre ? LT.salida : 'var(--text)' }}>
                  {h.feriado ? '—' : fMin(h.tot)}
                  {h.ent > 0 && <span style={{ fontWeight:400, color:'var(--text-muted)' }}> (entrada {fMin(h.ent)})</span>}
                </td>
                <td style={{ ...td, width:'32%', minWidth:170, whiteSpace:'normal' }}>
                  <LineaDia f={comoEntrada(f)} ax={ax} alto={14}
                    tramoSal={aut ? (p.desde != null ? { desde:p.desde, hasta:p.hasta } : undefined) : null}/>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function AvisosSalida({ items }) {
  const av = []
  if (items.length === 1) {
    const f = items[0], rep = REPARO[f.extra_reparo]
    if (f.es_feriado) av.push([LT.turno, `Feriado${f.feriado_nombre ? ` (${f.feriado_nombre})` : ''}: en feriado no se generan horas extra; el día trabajado se paga aparte (6 h al 2,0). Lo que decidas queda registrado, pero no cambia el pago.`])
    if (rep) av.push([rep.c, `Revisa el marcaje antes de decidir: ${rep.l}.`])
    if ((f.min_presencia || 0) > 600) av.push([LT.antes, `Estuvo ${fMin(f.min_presencia)} en la empresa ese día.`])
    if (f.turno_corregido) av.push(['#6E6E73', 'El turno de este día fue corregido manualmente.'])
  } else {
    const nFer = items.filter(i => i.es_feriado).length
    const nRep = items.filter(i => REPARO[i.extra_reparo]).length
    const nLar = items.filter(i => (i.min_presencia || 0) > 600).length
    if (nFer) av.push([LT.turno, `${nFer} ${nFer === 1 ? 'día es feriado' : 'días son feriado'}: no generan horas extra (el día trabajado se paga aparte).`])
    if (nRep) av.push([LT.antes, `${nRep} ${nRep === 1 ? 'día tiene' : 'días tienen'} un reparo de marcaje (llegó tarde o sin marca de entrada): revísalos antes de decidir en lote.`])
    if (nLar) av.push([LT.antes, `${nLar} ${nLar === 1 ? 'día' : 'días'} con más de 10 h de presencia.`])
  }
  if (!av.length) return null
  return (
    <div style={{ display:'grid', gap:6 }}>
      {av.map(([c, t], i) => (
        <div key={i} style={{ fontSize:12.5, lineHeight:1.45, padding:'7px 11px', borderRadius:8, borderLeft:`3px solid ${c}`, background:'var(--bg-card)' }}>{t}</div>
      ))}
    </div>
  )
}

function ModalSalida({ items, modoInicial = null, onCerrar, onConfirmar }) {
  const uno = items.length === 1 ? items[0] : null
  const ter1 = uno ? minDia(uno.salida_esperada, uno.fecha) : null
  const sal1 = uno ? minDia(uno.salida_real, uno.fecha) : null
  const det1 = uno ? (uno.min_extra_dia || 0) : 0
  const nExc = items.filter(salidaExcede).length
  // Al autorizar se propone lo que cabe en 2 h si el día se pasa; si no, todo
  const [modo, setModo] = useState(() => modoInicial ?? (nExc > 0 ? 'tope' : 'todo'))
  const [desdeTermino, setDesdeTermino] = useState(true)
  const [desde, setDesde] = useState(() => ter1 != null ? hhmm(ter1) : '')
  const [hasta, setHasta] = useState(() => ter1 != null && sal1 != null ? hhmm(Math.min(sal1, ter1 + 60)) : '')
  const [minutos, setMinutos] = useState(() => String(uno ? Math.min(det1, 60) : 60))
  const [just, setJust] = useState(modoInicial === 'nada' ? DEF_NADA : '')
  const [aceptaExceso, setAceptaExceso] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [marcas, setMarcas] = useState(null)

  // Las marcas del reloj se traen solo al abrir un día (no en la carga masiva)
  useEffect(() => {
    if (!uno) return
    let vivo = true
    supabase.from('v_asis_jornadas').select('marcajes_detalle')
      .eq('cod_contaline', uno.cod_contaline).eq('fecha', uno.fecha).maybeSingle()
      .then(({ data }) => { if (vivo) setMarcas(Array.isArray(data?.marcajes_detalle) ? data.marcajes_detalle : []) },
            () => { if (vivo) setMarcas([]) })
    return () => { vivo = false }
  }, [uno])
  useEffect(() => {
    const k = e => { if (e.key === 'Escape' && !enviando) onCerrar() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [enviando, onCerrar])

  const desdeM = desdeTermino ? null : deHHMM(desde), hastaM = deHHMM(hasta)
  const minN = Math.floor(Number(minutos) || 0)
  const regla = useMemo(() => ({ modo, desde:desdeM, hasta:hastaM, minutos:minN }), [modo, desdeM, hastaM, minN])
  const planes = useMemo(() => items.map(item => {
    const p = planSalida(item, regla)
    return { item, ...p, he: heSal(item, p.decision === 'autorizada' ? p.min : 0) }
  }), [items, regla])
  const pTope1 = useMemo(() => uno ? planSalida(uno, { modo:'tope' }) : null, [uno])
  const axUno = useMemo(() => uno ? ejeDe([uno], 45) : null, [uno])
  const axVarios = useMemo(() => ejeDe(items), [items])

  const totDet = items.reduce((s, i) => s + (i.min_extra_dia || 0), 0)
  const totAut = planes.reduce((s, p) => s + (p.decision === 'autorizada' ? p.min : 0), 0)
  const nAut = planes.filter(p => p.decision === 'autorizada').length
  const t15 = planes.reduce((s, p) => s + p.he.t15, 0), t18 = planes.reduce((s, p) => s + p.he.t18, 0)
  const sobre = planes.filter(p => p.decision === 'autorizada' && !p.he.feriado && p.he.tot > TOPE_MIN)
  const nEntPend = items.filter(i => !i.es_feriado && (i.entPendDia || 0) > 0).length
  const personas = new Set(items.map(i => i.cod_contaline)).size
  const rangoMal = modo === 'rango' && desdeM != null && hastaM != null && hastaM <= desdeM
  const reglaOk = modo === 'todo' || modo === 'tope' || modo === 'nada'
    || (modo === 'rango' && hastaM != null && (desdeTermino || desdeM != null) && !rangoMal)
    || (modo === 'minutos' && minN > 0)
  const p1 = planes[0], he1 = p1.he
  const sinEfecto = !!uno && !!modo && modo !== 'nada' && reglaOk && p1.decision !== 'autorizada'
  const ok = !!modo && reglaOk && !sinEfecto && (sobre.length === 0 || aceptaExceso) && just.trim().length >= 15 && !enviando
  const tramoSal1 = uno && modo ? (p1.decision === 'autorizada' ? (p1.desde != null ? { desde:p1.desde, hasta:p1.hasta } : undefined) : null) : undefined

  const elegir = k => {
    setModo(k); setAceptaExceso(false)
    setJust(j => k === 'nada' ? (j.trim() ? j : DEF_NADA) : (j === DEF_NADA ? '' : j))
  }
  async function confirmar() {
    if (!ok) return
    setEnviando(true)
    await onConfirmar(planes.map(p => {
      const sob = p.decision === 'autorizada' && !p.he.feriado && p.he.tot > TOPE_MIN
      const nota = [p.nota, sob ? `sobre el tope de 2 h: el día queda con ${fMin(p.he.tot)}` : null].filter(Boolean).join('; ')
      return { item:p.item, decision:p.decision, min:p.min || 0,
        desde: p.desde != null ? hhmm(p.desde) : null, hasta: p.hasta != null ? hhmm(p.hasta) : null,
        nota: nota || null }
    }), just.trim())
  }
  const etiqueta = enviando ? 'Guardando…' : !modo ? 'Elige qué autorizar'
    : uno ? (p1.decision === 'autorizada' ? `Autorizar ${fMin(p1.min)}` : 'Rechazar')
    : `Registrar ${items.length} días`
  const descTope = uno
    ? (pTope1?.decision === 'autorizada'
        ? `${fMin(pTope1.min)}${pTope1.desde != null ? ` · ${hhmm(pTope1.desde)} → ${hhmm(pTope1.hasta)}` : ''}`
        : 'ya tiene 2 h con la llegada anticipada')
    : `${nExc} ${nExc === 1 ? 'día pasa' : 'días pasan'} de 2 h`

  return (
    <div onClick={() => { if (!enviando) onCerrar() }} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:1000,
      display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}>
      <div onClick={e => e.stopPropagation()} role='dialog' aria-modal='true' aria-label='Decidir horas extra después del turno'
        style={{ background:'var(--bg-surface)', borderRadius:14, width:'100%', maxWidth:880, maxHeight:'92vh', overflowY:'auto',
          border:'1px solid var(--border)', boxShadow:'0 18px 50px rgba(0,0,0,.22)' }}>
        <div style={{ padding:'18px 22px 12px', borderBottom:'1px solid var(--border)', display:'flex', gap:12, alignItems:'flex-start' }}>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:12, color:'var(--text-muted)', marginBottom:2 }}>Horas extra después del turno</div>
            {uno ? (
              <>
                <div style={{ fontSize:17, fontWeight:700 }}>{nombreProp(uno.nombre)}</div>
                <div style={{ fontSize:12.5, color:'var(--text-muted)', marginTop:2 }}>
                  {cap(fDiaLargo(uno.fecha))} · {uno.sucursal_id} · turno {uno.workshift_name || '—'} ({uno.schedule_name || `${hhmm(minDia(uno.entrada_esperada, uno.fecha))} - ${hhmm(ter1)}`})
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize:17, fontWeight:700 }}>
                  {items.length} días · {personas > 1 ? `${personas} personas` : nombreProp(items[0].nombre)}
                </div>
                <div style={{ fontSize:12.5, color:'var(--text-muted)', marginTop:2 }}>{fMin(totDet)} detectados después del turno</div>
              </>
            )}
          </div>
          <button onClick={onCerrar} disabled={enviando} aria-label='Cerrar'
            style={{ background:'none', border:'none', fontSize:18, cursor:'pointer', color:'var(--text-muted)', lineHeight:1 }}>✕</button>
        </div>

        <div style={{ padding:'16px 22px', display:'grid', gap:16 }}>
          {uno
            ? <ContextoDia f={comoEntrada(uno)} ax={axUno} tramoSal={tramoSal1} marcas={marcas} foco='salida'/>
            : <TablaSalidas planes={planes} ax={axVarios}/>}
          <AvisosSalida items={items}/>

          <div>
            <div style={{ fontSize:13.5, fontWeight:700, marginBottom:8 }}>
              ¿Cuánto de este tiempo pediste?
              {!uno && <span style={{ fontWeight:400, fontSize:12, color:'var(--text-muted)' }}> Se aplica a cada día con sus propias horas.</span>}
            </div>
            <div style={{ display:'grid', gap:8 }}>
              <Opcion k='todo' modo={modo} onElegir={elegir} titulo='Todo lo que se quedó después del turno'
                desc={uno ? `${fMin(det1)}${ter1 != null && sal1 != null ? ` · ${hhmm(ter1)} → ${hhmm(sal1)}` : ''}` : `${fMin(totDet)} en ${items.length} días`}/>
              {(nExc > 0 || modo === 'tope') && (
                <Opcion k='tope' modo={modo} onElegir={elegir} titulo='Hasta completar 2 h del día' desc={descTope}>
                  <div style={{ ...stHint, marginTop:0 }}>
                    Máximo legal de 2 horas extra por día (art. 31). Cuenta la llegada anticipada ya autorizada
                    {uno && (uno.entAutDia || 0) > 0 ? ` (${fMin(uno.entAutDia)})` : ''}; lo que pase de 2 h queda sin autorizar.
                  </div>
                </Opcion>
              )}
              <Opcion k='rango' modo={modo} onElegir={elegir} titulo='Un rango horario'
                desc={uno && ter1 != null && sal1 != null ? `entre ${hhmm(ter1)} y ${hhmm(sal1)}` : 'mismo horario para cada día'}>
                <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', fontSize:12.5 }}>
                  <span>Desde</span>
                  <input type='time' value={desdeTermino ? (uno && ter1 != null ? hhmm(ter1) : '') : desde} disabled={desdeTermino}
                    onChange={e => setDesde(e.target.value)} aria-label='Desde' style={{ ...inp, opacity: desdeTermino ? .55 : 1 }}/>
                  <label style={{ display:'inline-flex', alignItems:'center', gap:5, color:'var(--text-muted)', cursor:'pointer' }}>
                    <input type='checkbox' checked={desdeTermino} onChange={e => {
                      setDesdeTermino(e.target.checked)
                      if (!e.target.checked && !desde && ter1 != null) setDesde(hhmm(ter1))
                    }}/>
                    el término del turno
                  </label>
                  <span>hasta</span>
                  <input type='time' value={hasta} onChange={e => setHasta(e.target.value)} aria-label='Hasta' style={inp}/>
                </div>
                <div style={stHint}>
                  {!uno && desdeTermino ? '"Desde" usa el término del turno de cada día. ' : ''}
                  Nunca se autoriza antes del término del turno ni después de que saliera.
                </div>
                {rangoMal && <div style={{ ...stHint, color:LT.salida }}>La hora de término debe ser posterior a la de inicio.</div>}
              </Opcion>
              <Opcion k='minutos' modo={modo} onElegir={elegir} titulo='Una cantidad de minutos'
                desc={uno ? `hasta ${fMin(det1)}` : 'contados desde el término del turno'}>
                <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', fontSize:12.5 }}>
                  <input type='number' min={1} max={600} step={5} value={minutos} onChange={e => setMinutos(e.target.value)}
                    aria-label='Minutos' style={{ ...inp, width:84 }}/>
                  <span>min</span>
                  {[15, 30, 60, 90, 120].map(n => (
                    <button key={n} type='button' onClick={() => setMinutos(String(n))} style={stChipNum(minN === n)}>{n}</button>
                  ))}
                </div>
                <div style={stHint}>Se cuentan desde el término del turno, con tope en lo que se quedó.</div>
              </Opcion>
              <Opcion k='nada' modo={modo} onElegir={elegir} titulo='Nada: no la pedí' desc='queda rechazada'/>
            </div>
          </div>

          {modo && (
            <div style={{ padding:'11px 14px', borderRadius:10, background:'var(--bg-card)', border:'1px solid var(--border)',
              fontSize:13, lineHeight:1.55, fontVariantNumeric:'tabular-nums' }}>
              {uno ? (
                sinEfecto ? (
                  <div style={{ color:LT.salida }}>
                    {modo === 'tope'
                      ? `La llegada anticipada autorizada (${fMin(uno.entAutDia || 0)}) ya completa las 2 h del día: no queda salida dentro del tope. Si corresponde pagarla, elige otra opción.`
                      : `Lo elegido no cubre tiempo después del turno (su turno terminaba a las ${hhmm(ter1)} y salió a las ${hhmm(sal1)}).`}
                  </div>
                ) : p1.decision === 'autorizada' ? (
                  <div>
                    Se autoriza <b style={{ color:LT.aut }}>{fMin(p1.min)}</b>{p1.min < det1 ? ` de ${fMin(det1)}` : ''}
                    {p1.desde != null && <span style={{ color:'var(--text-muted)' }}> · de {hhmm(p1.desde)} a {hhmm(p1.hasta)}</span>}
                    {p1.min < det1 && <span style={{ color:'var(--text-muted)' }}>; el resto ({fMin(det1 - p1.min)}) queda sin autorizar</span>}.
                  </div>
                ) : (
                  <div>Queda <b>rechazada</b>: no se paga como hora extra.</div>
                )
              ) : (
                <div>
                  {nAut > 0
                    ? <>Se autoriza{nAut === 1 ? '' : 'n'} <b style={{ color:LT.aut }}>{fMin(totAut)}</b> de {fMin(totDet)} en {nAut} {nAut === 1 ? 'día' : 'días'}</>
                    : <>Ningún día queda autorizado</>}
                  {items.length - nAut > 0 && (
                    <span style={{ color:'var(--text-muted)' }}> · {items.length - nAut} {items.length - nAut === 1 ? 'queda rechazado' : 'quedan rechazados'}{modo !== 'nada' ? ' (sin tiempo dentro de lo elegido)' : ''}</span>
                  )}.
                </div>
              )}
              {totAut > 0 && !sinEfecto && (
                <div style={{ fontSize:12.5, color:'var(--text-muted)', marginTop:4 }}>
                  {uno ? (he1.feriado
                    ? 'Es feriado: no genera horas extra; el día trabajado se paga aparte.'
                    : <>
                        Horas extra del día con esta decisión: <b style={{ color:'var(--text)' }}>{fMin(he1.tot)}</b>
                        {he1.ent > 0 && ` (incluye ${fMin(he1.ent)} de llegada anticipada ya autorizada)`}
                        {' → '}{fMin(he1.t15)} al 1,5{he1.t18 > 0 && ` · ${fMin(he1.t18)} al 1,8`}.
                        {he1.entPend > 0 && ` La llegada anticipada de ese día (+${fMin(he1.entPend)}) está por decidir: si se autoriza, se suma.`}
                      </>)
                  : <>
                      Horas extra de esos días: <b style={{ color:'var(--text)' }}>{fMin(t15)}</b> al 1,5
                      {t18 > 0 && <> · <b style={{ color:'var(--text)' }}>{fMin(t18)}</b> al 1,8</>}.
                      {nEntPend > 0 && ` ${nEntPend} ${nEntPend === 1 ? 'día tiene' : 'días tienen'} llegada anticipada por decidir: si se autoriza, se suma.`}
                    </>}
                </div>
              )}
            </div>
          )}

          {sobre.length > 0 && !sinEfecto && (
            <label style={{ display:'flex', gap:10, alignItems:'flex-start', padding:'11px 14px', borderRadius:10, cursor:'pointer',
              border:`1.5px solid ${aceptaExceso ? LT.antes : 'rgba(178,94,9,.45)'}`, background:'rgba(178,94,9,.07)',
              fontSize:12.5, lineHeight:1.5 }}>
              <input type='checkbox' checked={aceptaExceso} onChange={e => setAceptaExceso(e.target.checked)} style={{ marginTop:3 }}/>
              <span>
                <b>Autorizo sobre el máximo de 2 h diarias (art. 31 del Código del Trabajo).</b>{' '}
                {uno ? `El día queda con ${fMin(he1.tot)} de horas extra; ${fMin(he1.t18)} se pagan al 1,8.`
                  : `${sobre.length} ${sobre.length === 1 ? 'día queda' : 'días quedan'} sobre 2 h; ${fMin(t18)} se pagan al 1,8.`}
                {' '}Deja el motivo en la justificación.
                {modo !== 'tope' && nExc > 0 && <> Si no corresponde, elige «Hasta completar 2 h del día».</>}
              </span>
            </label>
          )}

          <div>
            <label style={{ display:'block', fontSize:12.5, fontWeight:650, marginBottom:5 }}>
              Justificación <span style={{ fontWeight:400, color:'var(--text-muted)' }}>· obligatoria, queda en el registro de la decisión</span>
            </label>
            <textarea value={just} onChange={e => setJust(e.target.value)} rows={2}
              placeholder={modo === 'nada' ? 'Ej: No hubo requerimiento; se quedó por decisión propia.' : 'Ej: Le pedí quedarse hasta las 20:30 para recibir el camión de puertas.'}
              style={{ width:'100%', boxSizing:'border-box', padding:'8px 10px', border:'1px solid var(--border)', borderRadius:8, fontSize:13,
                background:'var(--bg-app)', color:'var(--text)', fontFamily:'inherit', resize:'vertical' }}/>
            <div style={{ fontSize:11, marginTop:3, color: just.trim().length >= 15 ? LT.aut : 'var(--text-muted)' }}>
              {just.trim().length}/15 caracteres mínimos
            </div>
          </div>
        </div>

        <div style={{ padding:'12px 22px 18px', display:'flex', justifyContent:'flex-end', gap:8, borderTop:'1px solid var(--border)' }}>
          <button onClick={onCerrar} disabled={enviando} style={btnSec}>Cancelar</button>
          <button disabled={!ok} onClick={confirmar}
            style={{ ...btnPri, background: modo === 'nada' ? LT.salida : LT.aut, opacity: ok ? 1 : .5, cursor: ok ? 'pointer' : 'not-allowed' }}>
            {etiqueta}
          </button>
        </div>
      </div>
    </div>
  )
}

const stLink = { background:'none', border:'none', padding:0, color:'var(--accent)', cursor:'pointer', fontSize:12, fontWeight:600, fontFamily:'inherit' }
const stChipNum = on => ({ padding:'4px 11px', borderRadius:100, fontSize:12, cursor:'pointer', fontFamily:'inherit', fontVariantNumeric:'tabular-nums',
  border:`1px solid ${on ? 'transparent' : 'var(--border)'}`, background: on ? 'var(--text)' : 'var(--bg-surface)',
  color: on ? 'var(--bg-surface)' : 'var(--text)', fontWeight: on ? 650 : 500 })
const stTh = { textAlign:'left', fontSize:11, fontWeight:600, color:'var(--text-muted)', padding:'0 16px 5px 0', whiteSpace:'nowrap' }
const stTd = { padding:'5px 16px 5px 0', borderTop:'1px solid var(--border)', whiteSpace:'nowrap' }
const stHint = { fontSize:11.5, color:'var(--text-muted)', marginTop:6, lineHeight:1.45 }

// ─── Selector de período ──────────────────────────────────────────────────────
// Dos formas de mirar las horas extra: período de pago (26 al 25) o mes
// calendario. Accesos directos a los tres últimos períodos del modo elegido;
// las fechas manuales siguen disponibles para cualquier otro rango.
function SelectorPeriodo({ modo, fijo, onModo, fil, onRango }) {
  const base = modo === 'pago' ? periodoPago(hoyISO()) : hoyISO().slice(0,7)
  const periodos = [mesMas(base,-2), mesMas(base,-1), base]
  const h = hoyISO()
  const seg = on => ({padding:'5px 11px',border:'none',borderRadius:7,cursor:'pointer',fontSize:12,
    fontFamily:'inherit',fontWeight: on ? 650 : 500,
    background: on ? 'var(--text)' : 'transparent', color: on ? 'var(--bg-surface)' : 'var(--text-muted)'})
  return (
    <div style={{display:'flex',gap:6,alignItems:'center',flexWrap:'wrap'}}>
      {fijo ? (
        <span style={{fontSize:11.5,color:'var(--text-muted)'}} title='Las ausencias se calculan por mes calendario'>
          Mes calendario
        </span>
      ) : (
        <div style={{display:'flex',gap:2,padding:2,border:'1px solid var(--border)',borderRadius:9,background:'var(--bg-surface)'}}>
          <button onClick={()=>onModo('pago')} style={seg(modo==='pago')} title='Del 26 de un mes al 25 del siguiente: así se pagan las horas extra'>
            Período de pago
          </button>
          <button onClick={()=>onModo('mes')} style={seg(modo==='mes')} title='Del 1 al último día del mes'>
            Mes calendario
          </button>
        </div>
      )}
      {periodos.map(p => {
        const r = rangoDe(modo, p)
        const hasta = r.hasta < h ? r.hasta : h
        const on = fil.desde === r.desde && fil.hasta === hasta
        return (
          <button key={p} onClick={() => onRango({ desde: r.desde, hasta })}
            title={`${fFecha(r.desde)} al ${fFecha(r.hasta)}`}
            style={{padding:'5px 10px',borderRadius:100,fontSize:12,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap',
              border:`1px solid ${on ? 'transparent' : 'var(--border)'}`,
              background: on ? 'var(--accent)' : 'var(--bg-surface)', color: on ? 'white' : 'var(--text)',
              fontWeight: on ? 650 : 500}}>
            {etiquetaDe(modo, p)}{p === base && <span style={{opacity:.7}}> · en curso</span>}
          </button>
        )
      })}
    </div>
  )
}

// ─── Filtro común a las tres bandejas ─────────────────────────────────────────
// Un mismo lenguaje en todas: buscar persona, acotar a un día, seleccionar lo
// visible. Resuelve los casos reales: "el 15 fue la convivencia" (un día, todos)
// y "a Bairon solo le pedí 2 sábados" (una persona, algunos días).
function BarraFiltro({ dia, setDia, busq, setBusq, pendientes, visibles, puede, onSeleccionarVisibles }) {
  const dias = useMemo(() => {
    const m = new Map()
    for (const p of pendientes) { const d = String(p.fecha).slice(0,10); m.set(d, (m.get(d)||0) + 1) }
    return [...m.entries()].sort((a,b) => a[0].localeCompare(b[0]))
  }, [pendientes])
  const DS = ['dom','lun','mar','mié','jue','vie','sáb']
  const chipSt = on => ({padding:'4px 10px',borderRadius:100,fontSize:11.5,cursor:'pointer',whiteSpace:'nowrap',
    fontFamily:'inherit',fontVariantNumeric:'tabular-nums',
    border:`1px solid ${on ? 'transparent' : 'var(--border)'}`,
    background: on ? 'var(--text)' : 'var(--bg-surface)', color: on ? 'var(--bg-surface)' : 'var(--text)',
    fontWeight: on ? 650 : 500})
  if (!pendientes.length && !dia && !busq) return null
  return (
    <div style={{marginBottom:14,padding:'10px 12px',border:'1px solid var(--border)',borderRadius:10,
      background:'var(--bg-surface)',display:'grid',gap:9}}>
      <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
        <input value={busq} onChange={e=>setBusq(e.target.value)} placeholder='Buscar persona…'
          style={{...inp,width:210}}/>
        {(dia || busq) && (
          <button onClick={()=>{setDia(null);setBusq('')}}
            style={{background:'none',border:'none',color:'var(--accent)',cursor:'pointer',fontSize:12,fontWeight:600}}>
            Limpiar filtros
          </button>
        )}
        <span style={{marginLeft:'auto',fontSize:12,color:'var(--text-muted)'}}>
          {visibles.length} por decidir{(dia||busq) ? ' con este filtro' : ''}
        </span>
        {puede && visibles.length > 1 && (
          <button onClick={onSeleccionarVisibles}
            style={{...btnMini,padding:'5px 11px',fontSize:12,fontWeight:600}}>
            Seleccionar los {visibles.length}
          </button>
        )}
      </div>
      {dias.length > 1 && (
        <div style={{display:'flex',gap:5,alignItems:'center',overflowX:'auto',paddingBottom:2}}>
          <span style={{fontSize:11,color:'var(--text-muted)',fontWeight:600,marginRight:3,whiteSpace:'nowrap'}}>Día:</span>
          <button onClick={()=>setDia(null)} style={chipSt(!dia)}>Todos</button>
          {dias.map(([d,n]) => {
            const dt = new Date(d + 'T12:00:00')
            return (
              <button key={d} onClick={()=>setDia(dia===d ? null : d)} style={chipSt(dia===d)}
                title={`${n} pendiente${n===1?'':'s'} el ${fFecha(d)}`}>
                {DS[dt.getDay()]} {d.slice(8,10)}<span style={{opacity:.6,marginLeft:4}}>{n}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ─── Vista: bandeja de validación ─────────────────────────────────────────────
// Agrupada por trabajador. Una jefatura con 100+ días pendientes no puede
// resolverlos fila por fila: lo que decide es "a esta persona le autorizo su
// semana", no "autorizo el martes 5". Cada bloque se resuelve de una vez y el
// detalle queda a un clic para cuando haya que mirar un día puntual.
// Huella del cálculo: por qué esta hora extra requiere una mirada extra.
// Nace de la corrección al motor — antes estos días simplemente no aparecían.
const REPARO = {
  dia_con_atraso:    { l:'ese día llegó tarde',        c:'#B25E09' },
  sin_marca_entrada: { l:'sin marca de entrada',       c:'#8E8E93' },
}
const DIAS_SEM = ['dom','lun','mar','mié','jue','vie','sáb']
const fDiaFecha = iso => {
  const [y,m,d] = String(iso).slice(0,10).split('-')
  const dd = new Date(+y, +m-1, +d)
  return `${DIAS_SEM[dd.getDay()]} ${d}-${m}`
}

function VistaValidacion({ filas, pendientes, puedeValidar, sel, toggleSel, selItems, setSel, onDecidir, onAnular, nomValidadores, onFicha }) {
  const [verTodas, setVerTodas] = useState(false)
  const [chip, setChip]         = useState('todas')
  const [abiertos, setAbiertos] = useState(() => new Set())

  const base = verTodas ? filas : pendientes

  // Recurrencia: más de 10 días con horas extra es habitualidad y el Art. 31
  // no la permite. Se marca sobre el total del período, no sobre el filtro.
  const diasPorPersona = {}
  for (const f of filas) diasPorPersona[f.cod_contaline] = (diasPorPersona[f.cod_contaline]||0) + 1

  const haceSieteDias = (() => { const d = new Date(); d.setDate(d.getDate()-7); return d.toISOString().slice(0,10) })()
  const CHIPS = [
    { k:'todas',       l:'Todas',        test: () => true },
    { k:'excede',      l:'Sobre 2 horas', test: f => f.min_extra_dia > TOPE_MIN },
    { k:'menor30',     l:'Menos de 30 min', test: f => f.min_extra_dia < 30 },
    { k:'semana',      l:'Últimos 7 días', test: f => f.fecha >= haceSieteDias },
    { k:'recurrentes', l:'Recurrentes',  test: f => (diasPorPersona[f.cod_contaline]||0) > 10 },
  ].map(c => ({ ...c, n: base.filter(c.test).length }))

  const lista = base.filter((CHIPS.find(c=>c.k===chip) || CHIPS[0]).test)

  // Agrupar por persona y ordenar por volumen pendiente: primero quien más
  // tiempo tiene esperando decisión.
  const grupos = []
  const idx = new Map()
  for (const f of lista) {
    let g = idx.get(f.cod_contaline)
    if (!g) {
      g = { cod:f.cod_contaline, nombre:f.nombre, sucursal:f.sucursal_id,
            items:[], min:0, minPend:0, nPend:0, excede:0, reparos:0, cerrados:0,
            recurrente:(diasPorPersona[f.cod_contaline]||0) > 10 }
      idx.set(f.cod_contaline, g); grupos.push(g)
    }
    g.items.push(f)
    g.min += f.min_extra_dia
    if (f.cat === 'pendiente') { g.nPend++; g.minPend += f.min_extra_dia }
    if (f.min_extra_dia > TOPE_MIN) g.excede++
    if (f.extra_reparo) g.reparos++
    if (f.mesCerrado) g.cerrados++
    if (f.reservadoA) g.reservadoA = f.reservadoA
  }
  grupos.sort((a,b) => b.minPend - a.minPend || b.min - a.min || a.nombre.localeCompare(b.nombre))
  for (const g of grupos) g.items.sort((a,b) => a.fecha.localeCompare(b.fecha))

  const resueltas = filas.length - pendientes.length
  const avance    = filas.length ? Math.round(resueltas / filas.length * 100) : 0
  const minPend   = pendientes.reduce((s,f) => s + f.min_extra_dia, 0)

  const abrir = cod => setAbiertos(p => {
    const n = new Set(p); n.has(cod) ? n.delete(cod) : n.add(cod); return n
  })
  const selGrupo = (g, on) => {
    const n = new Set(sel)
    for (const it of g.items) if (it.cat === 'pendiente' && !it.cerrado) on ? n.add(it.key) : n.delete(it.key)
    setSel(n)
  }
  const todasDe = g => g.nPend > 0 && g.items.every(i => i.cat !== 'pendiente' || sel.has(i.key))

  return (
    <div style={{position:'relative'}}>
      {/* Avance del período: da sensación de progreso y cierra el ciclo */}
      {filas.length > 0 && (
        <div style={{display:'flex',alignItems:'center',gap:14,marginBottom:12,flexWrap:'wrap'}}>
          <div style={{flex:'1 1 260px',minWidth:220}}>
            <div style={{display:'flex',justifyContent:'space-between',fontSize:12,marginBottom:5}}>
              <span style={{fontWeight:600}}>
                {pendientes.length > 0
                  ? `${pendientes.length} por resolver · ${fMin(minPend)}`
                  : 'Todo resuelto en el período'}
              </span>
              <span style={{color:'var(--text-muted)',fontVariantNumeric:'tabular-nums'}}>
                {resueltas} de {filas.length} · {avance}%
              </span>
            </div>
            <div style={{height:5,background:'var(--border)',borderRadius:3,overflow:'hidden'}}>
              <div style={{width:`${avance}%`,height:'100%',background:avance===100?'#1E7A44':'#0A6EBD',
                transition:'width .3s ease'}}/>
            </div>
          </div>
          <label style={{fontSize:12,color:'var(--text-muted)',display:'flex',alignItems:'center',gap:6,cursor:'pointer'}}>
            <input type='checkbox' checked={verTodas} onChange={e=>{setVerTodas(e.target.checked);setSel(new Set())}}/>
            Ver también las ya resueltas
          </label>
        </div>
      )}

      {/* Regla del período: se dice una vez, arriba, y no se repite por fila */}
      {filas.some(f=>f.mesCerrado && f.cat==='pendiente') && (
        <div style={{marginBottom:12,padding:'9px 13px',borderRadius:7,fontSize:12.5,
          background:'var(--bg-surface)',border:'1px solid var(--border)',color:'var(--text-muted)'}}>
          Solo se pueden decidir las horas del mes en curso. Las de meses anteriores
          ya pasaron por remuneraciones: quedan visibles como historial, marcadas como
          <b style={{color:'var(--text)'}}> período cerrado</b>.
        </div>
      )}

      {/* Filtros rápidos: los tres cortes que una jefatura pide de verdad */}
      <div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:12}}>
        {CHIPS.map(c => (
          <button key={c.k} onClick={()=>setChip(c.k)} disabled={c.n===0 && c.k!=='todas'}
            style={{padding:'5px 12px',borderRadius:100,fontSize:12,cursor:c.n===0&&c.k!=='todas'?'default':'pointer',
              border:`1px solid ${chip===c.k?'transparent':'var(--border)'}`,
              background: chip===c.k ? 'var(--text)' : 'transparent',
              color: chip===c.k ? 'var(--bg-surface)' : c.n===0&&c.k!=='todas' ? 'var(--text-muted)' : 'var(--text)',
              fontWeight: chip===c.k?650:500,opacity:c.n===0&&c.k!=='todas'?.45:1}}>
            {c.l}{c.n>0 && <span style={{marginLeft:6,fontVariantNumeric:'tabular-nums',opacity:.75}}>{c.n}</span>}
          </button>
        ))}
      </div>

      {!puedeValidar && (
        <div style={{marginBottom:10,padding:'9px 13px',borderRadius:7,fontSize:12,
          background:'var(--bg-surface)',border:'1px solid var(--border)',color:'var(--text-muted)'}}>
          Modo consulta: puedes revisar el estado y el reporte, pero no decidir sobre las horas.
        </div>
      )}

      {lista.length === 0 ? (
        <div style={{padding:'48px 20px',textAlign:'center',border:'1px solid var(--border)',
          borderRadius:10,background:'var(--bg-surface)'}}>
          <div style={{fontWeight:650,fontSize:15,marginBottom:4}}>
            {chip === 'todas' ? 'No hay horas extra esperando decisión' : 'Ningún caso con este filtro'}
          </div>
          <div style={{fontSize:12.5,color:'var(--text-muted)'}}>
            {chip === 'todas'
              ? 'Cuando alguien salga después de su turno, aparecerá acá para que decidas.'
              : 'Prueba con otro filtro o vuelve a “Todas”.'}
          </div>
        </div>
      ) : (
        <div style={{border:'1px solid var(--border)',borderRadius:10,overflow:'hidden',background:'var(--bg-surface)'}}>
          {grupos.map((g,gi) => {
            const abierto = abiertos.has(g.cod)
            return (
              <div key={g.cod} style={{borderTop: gi ? '1px solid var(--border)' : 'none'}}>
                {/* Cabecera de persona */}
                <div style={{display:'flex',alignItems:'center',gap:10,padding:'11px 14px',
                  background: abierto ? 'var(--bg-app)' : 'transparent'}}>
                  {puedeValidar && g.nPend > 0 && (
                    <input type='checkbox' checked={todasDe(g)} onChange={e=>selGrupo(g, e.target.checked)}
                      title={`Seleccionar los ${g.nPend} días pendientes`} style={{cursor:'pointer'}}/>
                  )}
                  <button onClick={()=>abrir(g.cod)} style={{flex:1,minWidth:0,display:'flex',alignItems:'center',
                    gap:10,background:'none',border:'none',cursor:'pointer',padding:0,textAlign:'left'}}>
                    <span style={{fontSize:10,color:'var(--text-muted)',width:10,flexShrink:0}}>{abierto?'▾':'▸'}</span>
                    <span style={{minWidth:0}}>
                      <span onClick={e=>{e.stopPropagation();onFicha?.(g.cod,g.nombre)}}
                        title="Ver la ficha del mes de esta persona"
                        style={{fontWeight:650,fontSize:13.5,display:'block',whiteSpace:'nowrap',
                        overflow:'hidden',textOverflow:'ellipsis',textDecoration:'underline',
                        textDecorationStyle:'dotted',textUnderlineOffset:3}}>{g.nombre}</span>
                      <span style={{fontSize:11.5,color:'var(--text-muted)'}}>
                        {g.sucursal}
                        {g.excede > 0 && <span style={{color:'#B42318',fontWeight:600}}> · {g.excede} sobre 2 h</span>}
                        {g.reparos > 0 && <span style={{color:'#B25E09',fontWeight:600}}> · {g.reparos} con reparo de marcaje</span>}
                        {g.cerrados > 0 && <span> · {g.cerrados} de meses cerrados</span>}
                        {g.reservadoA && <span style={{fontWeight:600}}> · las valida {g.reservadoA}</span>}
                        {g.recurrente && <span style={{color:'#B25E09',fontWeight:600}}> · recurrente</span>}
                        {g.items.length > 1 && (
                          <span style={{color:'var(--accent)',fontWeight:600}}>
                            {' · '}{abierto ? 'ocultar días' : 'ver y decidir día por día'}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                  <div style={{textAlign:'right',whiteSpace:'nowrap',fontVariantNumeric:'tabular-nums'}}>
                    <div style={{fontSize:13.5,fontWeight:700}}>{fMin(g.minPend || g.min)}</div>
                    <div style={{fontSize:11,color:'var(--text-muted)'}}>
                      {g.nPend > 0 ? `${g.nPend} ${g.nPend===1?'día':'días'} por decidir` : 'resuelto'}
                    </div>
                  </div>
                  {puedeValidar && g.nPend > 0 && (
                    <div style={{display:'flex',gap:6}}>
                      <button onClick={()=>onDecidir(g.items.filter(i=>i.cat==='pendiente' && !i.cerrado),'autorizada')}
                        style={{...btnPri,background:'#1E7A44',padding:'6px 12px',fontSize:12}}>
                        {g.nPend === 1 ? 'Autorizar…' : `Autorizar los ${g.nPend}…`}
                      </button>
                      <button onClick={()=>onDecidir(g.items.filter(i=>i.cat==='pendiente' && !i.cerrado),'rechazada')}
                        style={{...btnMini,color:'#B42318',borderColor:'#B4231840',padding:'6px 10px',fontSize:12}}>
                        {g.nPend === 1 ? 'Rechazar' : `Rechazar los ${g.nPend}`}
                      </button>
                    </div>
                  )}
                </div>

                {/* Detalle día a día */}
                {abierto && (
                  <div style={{padding:'0 14px 10px 40px'}}>
                    <table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
                      <tbody>
                        {g.items.map(f => {
                          const cat = CATS[f.cat]
                          // Autorizada en parte: se muestra lo aprobado sobre lo marcado
                          const autS = f.val?.decision === 'autorizada'
                            ? Math.min(f.min_extra_dia || 0, f.val.min_extra_snapshot ?? f.min_extra_dia ?? 0) : null
                          const parcialS = autS != null && autS < (f.min_extra_dia || 0)
                          const excede = (autS ?? f.min_extra_dia) > TOPE_MIN
                          return (
                            <tr key={f.key} style={{borderTop:'1px solid var(--border)',
                              background: sel.has(f.key) ? 'var(--bg-app)' : 'transparent'}}>
                              <td style={{padding:'7px 8px 7px 0',width:26}}>
                                {puedeValidar && f.cat==='pendiente' && !f.cerrado &&
                                  <input type='checkbox' checked={sel.has(f.key)} onChange={()=>toggleSel(f.key)} style={{cursor:'pointer'}}/>}
                              </td>
                              <td style={{padding:'7px 10px 7px 0',whiteSpace:'nowrap'}}>{fDiaFecha(f.fecha)}</td>
                              <td style={{padding:'7px 10px 7px 0',color:'var(--text-muted)',fontSize:11.5}}>
                                {f.workshift_name || '—'}
                              </td>
                              <td style={{padding:'7px 10px 7px 0',color:'var(--text-muted)',fontSize:11.5,whiteSpace:'nowrap'}}>
                                {f.salida_real ? `salió ${String(f.salida_real).slice(11,16)}` : '—'}
                              </td>
                              <td style={{padding:'7px 10px 7px 0',textAlign:'right',whiteSpace:'nowrap',
                                fontVariantNumeric:'tabular-nums'}}>
                                <span style={{fontWeight:700,color:excede?'#B42318':'var(--text)'}}>{fMin(parcialS ? autS : f.min_extra_dia)}</span>
                                {parcialS && <span title='Autorizada en parte' style={{fontSize:11,color:'var(--text-muted)'}}> de {fMin(f.min_extra_dia)}</span>}
                                {excede && <span style={{marginLeft:6,fontSize:9.5,fontWeight:800,padding:'1px 6px',
                                  borderRadius:3,background:'#B4231812',color:'#B42318'}}>SOBRE 2 H</span>}
                                {REPARO[f.extra_reparo] && (
                                  <span title="Revisa el marcaje de ese día antes de decidir"
                                    style={{marginLeft:6,fontSize:9.5,fontWeight:700,padding:'1px 6px',borderRadius:3,
                                    background:`${REPARO[f.extra_reparo].c}14`,color:REPARO[f.extra_reparo].c}}>
                                    {REPARO[f.extra_reparo].l}</span>
                                )}
                              </td>
                              <td style={{padding:'7px 0 7px 10px',textAlign:'right',whiteSpace:'nowrap',minWidth:150}}>
                                {f.reservadoA && f.cat === 'pendiente' ? (
                                  <span title='Horas de una jefatura: las valida su superior directo'
                                    style={{fontSize:10.5,fontWeight:700,color:'var(--text-muted)',
                                    border:'1px solid var(--border)',borderRadius:3,padding:'2px 7px'}}>
                                    valida {f.reservadoA}</span>
                                ) : f.cerrado && f.cat === 'pendiente' ? (
                                  <span title='Mes ya procesado en remuneraciones; no se regulariza'
                                    style={{fontSize:10.5,fontWeight:700,color:'var(--text-muted)',
                                    border:'1px solid var(--border)',borderRadius:3,padding:'2px 7px'}}>
                                    período cerrado</span>
                                ) : f.cat === 'pendiente' ? (
                                  puedeValidar && (
                                    <>
                                      <button onClick={()=>onDecidir([f],'autorizada')} title='Autorizar este día'
                                        style={{...btnMini,color:'#1E7A44',borderColor:'#1E7A4440'}}>Autorizar…</button>
                                      <button onClick={()=>onDecidir([f],'rechazada')} title='Rechazar este día'
                                        style={{...btnMini,color:'#B42318',borderColor:'#B4231840'}}>Rechazar</button>
                                    </>
                                  )
                                ) : (
                                  <span style={{display:'inline-flex',alignItems:'center',gap:8}}>
                                    <span style={{fontSize:11,fontWeight:700,color:cat.c}}>{cat.l}</span>
                                    {puedeValidar && f.val &&
                                      <button onClick={()=>onAnular(f)} title='Volver a dejarlo pendiente'
                                        style={btnMini}>Deshacer</button>}
                                  </span>
                                )}
                                {f.val && (
                                  <div style={{fontSize:10,color:'var(--text-muted)',marginTop:2,textAlign:'right'}}>
                                    {nomValidadores[f.val.validado_por]||f.val.validado_por} · {fFecha(f.val.validado_at)}
                                    {f.val.justificacion && <div style={{fontStyle:'italic'}}>“{f.val.justificacion}”</div>}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Barra de acción fija: aparece solo con selección activa */}
      {puedeValidar && selItems.length > 0 && (
        <div style={{position:'sticky',bottom:16,marginTop:14,display:'flex',alignItems:'center',
          justifyContent:'space-between',gap:12,flexWrap:'wrap',padding:'11px 16px',borderRadius:9,
          background:'var(--text)',color:'var(--bg-surface)',boxShadow:'0 6px 22px rgba(0,0,0,.18)',zIndex:20}}>
          <span style={{fontSize:13,fontWeight:600,fontVariantNumeric:'tabular-nums'}}>
            {selItems.length} {selItems.length===1?'día seleccionado':'días seleccionados'} · {fMin(selItems.reduce((s,i)=>s+i.min_extra_dia,0))}
          </span>
          <div style={{display:'flex',gap:8,alignItems:'center'}}>
            <button onClick={()=>setSel(new Set())} style={{background:'none',border:'none',
              color:'var(--bg-surface)',opacity:.7,cursor:'pointer',fontSize:12.5}}>Quitar selección</button>
            <button onClick={()=>onDecidir(selItems,'autorizada')}
              style={{...btnPri,background:'#1E7A44',padding:'7px 16px'}}>Autorizar…</button>
            <button onClick={()=>onDecidir(selItems,'rechazada')}
              style={{...btnPri,background:'#B42318',padding:'7px 16px'}}>Rechazar</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Vista: reporte clasificado ───────────────────────────────────────────────
// ─── Bandeja única: todo lo por decidir (27-11-2026) ─────────────────────────
// Salida después del turno, llegada anticipada y trabajo fuera de turno (p. ej.
// sábados del CD) en una sola lista por persona y día. Cada botón abre el mismo
// flujo de su bandeja especializada (que sigue disponible para decidir en lote).
const TIPO_PEND = {
  sal: { l: 'Después del turno', plural: 'Horas extra de salida', c: '#16213E', bg: '#EEF0F5' },
  ent: { l: 'Llegada anticipada', plural: 'Llegadas anticipadas', c: '#B25E09', bg: '#FFF1DE' },
  ft:  { l: 'Fuera de turno', plural: 'Fuera de turno', c: '#6941C6', bg: '#F1ECFB' },
}
const DOW_C = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
const dowDe = f => DOW_C[new Date(String(f).slice(0, 10) + 'T12:00:00Z').getUTCDay()]
const horaTs = ts => ts ? String(ts).slice(11, 16) : '—'
const CLAS_FT = { dia_adicional: 'día adicional a su turno', turno_no_cargado: 'sin turno cargado en Workera', marca_incompleta: 'marca incompleta' }
const btnD = (c, lleno) => ({ padding: '5px 11px', borderRadius: 7, fontSize: 12, fontWeight: 650, cursor: 'pointer', whiteSpace: 'nowrap',
  border: `1px solid ${c}`, background: lleno ? c : 'var(--bg-surface)', color: lleno ? '#fff' : c })

function KpisTodo({ items, sub, filtro, setFiltro }) {
  const tot = items.reduce((a, x) => a + (x.min || 0), 0)
  const card = (k, l, n, m, c, sub) => (
    <button key={k} onClick={() => setFiltro(k)} style={{ textAlign: 'left', cursor: 'pointer', background: 'var(--bg-surface)', borderRadius: 10, padding: '10px 14px',
      border: `1px solid ${filtro === k ? c : `${c}35`}`, borderLeft: `4px solid ${c}`, boxShadow: filtro === k ? `0 0 0 2px ${c}30` : 'none' }}>
      <div style={{ fontSize: 10.5, fontWeight: 800, color: c, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{l}</div>
      <div style={{ fontSize: 22, fontWeight: 800, marginTop: 3 }}>{n}<span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginLeft: 8 }}>{fMin(m)}</span></div>
      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>{sub}</div>
    </button>
  )
  const de = t => items.filter(x => x.tipo === t), mm = xs => xs.reduce((a, x) => a + (x.min || 0), 0)
  return [
    card('todo', 'Todo por decidir', items.length, tot, '#9A3412', sub),
    ...['sal', 'ent', 'ft'].map(t => card(t, TIPO_PEND[t].plural, de(t).length, mm(de(t)), TIPO_PEND[t].c,
      t === 'ft' ? 'sábados y días sin turno' : t === 'ent' ? 'antes del inicio del turno' : 'después del término del turno')),
  ]
}

function VistaTodo({ items, puede, filtro, setFiltro, vacio, aviso, otros, onSal, onEnt, onFt, onFicha, cargos = {} }) {
  const [busq, setBusq] = useState('')
  const vis = useMemo(() => {
    const q = busq.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    return items.filter(x => (filtro === 'todo' || x.tipo === filtro)
      && (!q || String(x.nombre).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(q)))
  }, [items, filtro, busq])
  const grupos = useMemo(() => {
    const m = new Map()
    for (const x of vis) { let g = m.get(x.cod); if (!g) m.set(x.cod, g = { cod: x.cod, nombre: x.nombre, suc: x.suc, xs: [], min: 0 }); g.xs.push(x); g.min += x.min || 0 }
    for (const g of m.values()) g.xs.sort((a, b) => a.fecha.localeCompare(b.fecha) || 'salentft'.indexOf(a.tipo) - 'salentft'.indexOf(b.tipo))
    return [...m.values()].sort((a, b) => b.min - a.min || String(a.nombre).localeCompare(String(b.nombre)))
  }, [vis])
  return (
    <div>
      {aviso && <div style={{ marginBottom: 10, padding: '9px 14px', borderRadius: 10, fontSize: 12.5, background: '#FEF3F2', border: '1px solid #F3C5C0', borderLeft: '4px solid #B42318', color: '#7A271A' }}>{aviso}</div>}
      {otros && <div style={{ marginBottom: 10, padding: '8px 14px', borderRadius: 10, fontSize: 12.5, background: 'var(--bg-surface)', border: '1px solid var(--border)', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>Además hay <b>{otros.n}</b> {otros.n === 1 ? 'ítem' : 'ítems'} sin decidir de períodos ya pagados.</span>
        <button onClick={otros.ir} style={stLink}>Ver períodos anteriores →</button></div>}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
          {vis.length} {vis.length === 1 ? 'ítem' : 'ítems'} de {grupos.length} {grupos.length === 1 ? 'persona' : 'personas'}
          {filtro !== 'todo' && <> · <button onClick={() => setFiltro('todo')} style={stLink}>ver todo</button></>}
        </span>
        <span style={{ display: 'inline-flex', gap: 10, fontSize: 11.5, color: 'var(--text-muted)', flexWrap: 'wrap' }}>
          {['sal', 'ent', 'ft'].map(t => <span key={t} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <i style={{ width: 10, height: 10, borderRadius: 3, background: TIPO_PEND[t].c, display: 'inline-block' }} />{TIPO_PEND[t].l}</span>)}
        </span>
        <input placeholder='Buscar persona…' value={busq} onChange={e => setBusq(e.target.value)} style={{ ...inp, marginLeft: 'auto', minWidth: 220 }} />
      </div>
      {grupos.length === 0
        ? <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 30, textAlign: 'center', color: '#1E7A44', fontWeight: 650 }}>
            {vacio}</div>
        : grupos.map(g => (
          <div key={g.cod} style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12, marginBottom: 10, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', background: 'var(--bg-app)' }}>
              <button onClick={() => onFicha(g.cod, g.nombre)} title='Ver su asistencia día a día'
                style={{ ...stLink, fontSize: 14, fontWeight: 700, color: 'var(--text)', textDecoration: 'none' }}>{g.nombre}</button>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{[cargos[g.cod], g.suc].filter(Boolean).join(' · ')}</span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {['sal', 'ent', 'ft'].map(t => { const n = g.xs.filter(x => x.tipo === t).length
                  return n ? <span key={t} style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 100, background: TIPO_PEND[t].bg, color: TIPO_PEND[t].c }}>
                    {n} {TIPO_PEND[t].l.toLowerCase()}</span> : null })}
                <span style={{ fontSize: 12, fontWeight: 700 }}>{fMin(g.min)} por decidir</span>
              </span>
            </div>
            {g.xs.map(x => <FilaPend key={x.key} x={x} puede={puede} onSal={onSal} onEnt={onEnt} onFt={onFt} />)}
          </div>
        ))}
    </div>
  )
}

function FilaPend({ x, puede, onSal, onEnt, onFt }) {
  const T = TIPO_PEND[x.tipo], it = x.item, ancho = Math.min(100, (x.min || 0) / 3)
  const det = x.tipo === 'sal' ? `salió ${horaTs(it.salida_real)}${it.workshift_name ? ` · turno ${it.workshift_name}` : ''}`
    : x.tipo === 'ent' ? `llegó ${horaTs(it.entrada_real)} · su turno empezaba ${horaTs(it.entrada_esperada)}`
    : `trabajó ${fMin(it.min_ft_trab || 0)} sin turno · ${CLAS_FT[it.ft_clasificacion] || 'sin clasificar'}`
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '118px 200px minmax(160px,1fr) auto', gap: 12, alignItems: 'center', padding: '9px 14px',
      borderTop: '1px solid var(--border)', borderLeft: `4px solid ${T.c}` }}>
      <div>
        <div style={{ fontWeight: 700, fontSize: 13 }}><span style={{ textTransform: 'capitalize' }}>{dowDe(x.fecha)}</span> {fFecha(x.fecha).slice(0, 5)}</div>
      </div>
      <div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span style={{ fontSize: 11, fontWeight: 800, color: T.c, textTransform: 'uppercase', letterSpacing: '.03em' }}>{T.l}</span>
          <b style={{ fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>{fMin(x.min)}</b>
        </div>
        <div style={{ height: 6, borderRadius: 100, background: 'var(--border)', marginTop: 4, overflow: 'hidden' }}>
          <div style={{ width: `${ancho}%`, height: '100%', background: T.c, opacity: .8 }} /></div>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{det}</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {x.reservadoA ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>La decide {x.reservadoA}</span>
          : !puede ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Sin permiso para decidir</span>
          : x.tipo === 'sal' ? (<>
              <button onClick={() => onSal(it, 'autorizada')} style={btnD('#1E7A44', true)}>Autorizar…</button>
              <button onClick={() => onSal(it, 'rechazada')} style={btnD('#B42318')}>Rechazar</button></>)
          : x.tipo === 'ent' ? (<>
              <button onClick={() => onEnt(it, null)} style={btnD('#1E7A44', true)}>Autorizar…</button>
              <button onClick={() => onEnt(it, 'nada')} style={btnD('#6E6E73')}>No requerida</button></>)
          : (<>
              <button onClick={() => onFt(it, 'horas_extra')} style={btnD('#1E7A44', true)}>Pagar como HE…</button>
              <button onClick={() => onFt(it, 'era_su_turno')} style={btnD('#475467')}>Jornada normal</button>
              <button onClick={() => onFt(it, 'no_corresponde')} style={btnD('#B42318')}>No corresponde</button></>)}
      </div>
    </div>
  )
}

function ModalFueraTurno({ fila, decision: dec0, onCerrar, onConfirmar }) {
  const m0 = fila.min_ft_trab || 0
  const [decision, setDecision] = useState(dec0)
  const [h, setH] = useState(Math.floor(m0 / 60)), [mm, setMm] = useState(m0 % 60)
  const [motivo, setMotivo] = useState('')
  const [guard, setGuard] = useState(false), [err, setErr] = useState(null)
  const min = (Number(h) || 0) * 60 + (Number(mm) || 0)
  async function ok() {
    if (decision === 'horas_extra' && min <= 0) return setErr('Indica cuánto tiempo se paga.')
    if (decision === 'no_corresponde' && motivo.trim().length < 5) return setErr('Indica el motivo (mínimo 5 caracteres).')
    setGuard(true); setErr(null)
    const e = await onConfirmar({ decision, min: decision === 'horas_extra' ? min : 0, motivo: motivo.trim() })
    setGuard(false); if (e) setErr(e)
  }
  const OPC = [['horas_extra', 'Se paga como horas extra', 'El tiempo indicado entra a la pre-nómina como hora extra del día.'],
    ['era_su_turno', 'Jornada normal (sin pago extra)', 'Era su día de trabajo; el turno no estaba cargado.'],
    ['no_corresponde', 'No corresponde pagar', 'Por ejemplo, vino por un trámite personal.']]
  return (
    <div role='dialog' aria-modal='true' onMouseDown={() => !guard && onCerrar()}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onMouseDown={e => e.stopPropagation()} style={{ background: 'var(--bg-surface)', borderRadius: 14, width: 'min(520px,100%)', padding: 20, boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>Trabajo fuera de turno</div>
        <div style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '3px 0 14px' }}>
          {nombreProp(fila.empleado)} · <span style={{ textTransform: 'capitalize' }}>{dowDe(fila.fecha)}</span> {fFecha(fila.fecha)} · trabajó {fMin(m0)} sin turno</div>
        <div style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
          {OPC.map(([k, l, d]) => (
            <label key={k} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 10px', borderRadius: 9, cursor: 'pointer',
              border: `1px solid ${decision === k ? '#16213E' : 'var(--border)'}`, background: decision === k ? 'var(--bg-app)' : 'transparent' }}>
              <input type='radio' checked={decision === k} onChange={() => setDecision(k)} style={{ marginTop: 3 }} />
              <span><b style={{ fontSize: 13 }}>{l}</b><div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{d}</div></span>
            </label>
          ))}
        </div>
        {decision === 'horas_extra' && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, fontSize: 13 }}>
            Se pagan <input type='number' min='0' value={h} onChange={e => setH(e.target.value)} style={{ ...inp, width: 64 }} /> h
            <input type='number' min='0' max='59' value={mm} onChange={e => setMm(e.target.value)} style={{ ...inp, width: 64 }} /> min
            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{min > TOPE_MIN ? `· ${fMin(min - TOPE_MIN)} sobre el tope de 2 h (al 1,8)` : ''}</span>
          </div>
        )}
        <textarea value={motivo} onChange={e => setMotivo(e.target.value)} rows={2} placeholder={decision === 'no_corresponde' ? 'Motivo (obligatorio)' : 'Motivo o justificación (opcional)'}
          style={{ ...inp, width: '100%', boxSizing: 'border-box', resize: 'vertical' }} />
        {err && <div style={{ color: '#B42318', fontSize: 12.5, marginTop: 8 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}>
          <button onClick={onCerrar} disabled={guard} style={btnD('#6E6E73')}>Cancelar</button>
          <button onClick={ok} disabled={guard} style={btnD('#16213E', true)}>{guard ? 'Guardando…' : 'Guardar decisión'}</button>
        </div>
      </div>
    </div>
  )
}

// ─── Días por trabajador: una celda por día (color por origen, borde punteado = por decidir) ──
const COL_ORIG = { sal: '#16213E', ent: '#B25E09', ft: '#6941C6' }
const corto = m => m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}` : `${Math.round(m)}m`
const alfa = (hex, a) => hex + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0')
function MatrizDias({ filas, desde, hasta, onFicha }) {
  const dias = useMemo(() => {
    const out = []; let f = desde
    while (f && f <= hasta && out.length < 62) { out.push(f); const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); f = d.toISOString().slice(0, 10) }
    return out
  }, [desde, hasta])
  const filasT = useMemo(() => {
    const m = new Map()
    for (const f of filas) { let r = m.get(f.cod_contaline); if (!r) m.set(f.cod_contaline, r = { cod: f.cod_contaline, nombre: f.nombre, d: {}, tot: 0, pend: 0 })
      r.d[f.fecha] = f; r.tot += f.tot; r.pend += f.pend }
    return [...m.values()].sort((a, b) => b.tot - a.tot || b.pend - a.pend || String(a.nombre).localeCompare(String(b.nombre)))
  }, [filas])
  if (!filasT.length || !dias.length) return null
  const celda = f => {
    if (!f) return null
    if (f.feriado) return { bg: 'repeating-linear-gradient(45deg,#E4E7EC,#E4E7EC 3px,#F9FAFB 3px,#F9FAFB 6px)', txt: 'F', fg: '#667085' }
    const pT = f.pFt > 0 || f.ftPendDia ? 'ft' : f.pEnt > 0 ? 'ent' : 'sal'
    if (f.tot > 0) {
      const dom = f.ft >= f.sal && f.ft >= f.ent ? 'ft' : f.ent > f.sal ? 'ent' : 'sal', a = .45 + f.tot / 300
      return { bg: alfa(COL_ORIG[dom], a), txt: corto(f.tot), fg: a > .62 ? '#fff' : COL_ORIG[dom], borde: f.pendDia ? `2px dashed ${COL_ORIG[pT]}` : null, peso: 700 }
    }
    if (f.pendDia) return { bg: alfa(COL_ORIG[pT], .08), txt: f.pend ? corto(f.pend) : '?', fg: COL_ORIG[pT], borde: `1.5px dashed ${COL_ORIG[pT]}`, peso: 700 }
    if (f.rech > 0) return { bg: '#F2F4F7', txt: '×', fg: '#98A2B3' }
    return null
  }
  const titulo = (r, d, f) => {
    const partes = f ? ['sal', 'ent', 'ft'].map(k => { const p = parteHE(f, k); return p ? `${TIPO_PEND[k].l}: ${p.t}` : null }).filter(Boolean) : []
    return [`${r.nombre} · ${dowDe(d)} ${fFecha(d)}`, ...partes, f ? (f.feriado ? 'Feriado: se paga aparte' : `HE del día: ${fMin(f.tot)}${f.pend ? ` · por decidir ${fMin(f.pend)}` : ''}`) : 'Sin horas extra', 'Clic: ver su asistencia'].join('\n')
  }
  const finde = d => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return w === 0 || w === 6 }
  return (
    <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 12px 8px', marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13.5 }}>Días por trabajador</b>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>horas extra de cada día · color = origen · borde punteado = por decidir · clic para ver el detalle</span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'separate', borderSpacing: 2, fontSize: 10.5, fontVariantNumeric: 'tabular-nums' }}>
          <thead><tr>
            <th style={{ position: 'sticky', left: 0, background: 'var(--bg-surface)', textAlign: 'left', padding: '0 8px 0 0', fontSize: 10.5, color: 'var(--text-muted)', zIndex: 1 }}>Trabajador</th>
            {dias.map(d => <th key={d} style={{ width: 34, minWidth: 34, fontWeight: 700, color: finde(d) ? '#6941C6' : 'var(--text-muted)', textAlign: 'center', lineHeight: 1.1 }}>
              {+d.slice(8)}<div style={{ fontSize: 9, fontWeight: 600 }}>{dowDe(d).slice(0, 2)}</div></th>)}
            <th style={{ textAlign: 'right', padding: '0 0 0 8px', color: 'var(--text-muted)', fontSize: 10.5 }}>Autorizadas</th>
          </tr></thead>
          <tbody>
            {filasT.map(r => (
              <tr key={r.cod}>
                <td style={{ position: 'sticky', left: 0, background: 'var(--bg-surface)', padding: '0 8px 0 0', whiteSpace: 'nowrap', maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 11.5, fontWeight: 600, zIndex: 1 }}>
                  <button onClick={() => onFicha?.(r.cod, r.nombre)} style={{ ...stLink, color: 'var(--text)', fontWeight: 600, fontSize: 11.5, textDecoration: 'none' }}>{r.nombre}</button></td>
                {dias.map(d => { const f = r.d[d], c = celda(f)
                  return <td key={d} title={titulo(r, d, f)} onClick={() => onFicha?.(r.cod, r.nombre)}
                    style={{ width: 34, minWidth: 34, height: 24, textAlign: 'center', borderRadius: 5, cursor: 'pointer', padding: 0,
                      background: c?.bg || (finde(d) ? 'var(--bg-app)' : 'transparent'), color: c?.fg, fontWeight: c?.peso || 500,
                      border: c?.borde || '1px solid var(--border)', boxSizing: 'border-box' }}>{c?.txt || ''}</td> })}
                <td style={{ textAlign: 'right', padding: '0 0 0 8px', whiteSpace: 'nowrap', fontSize: 11.5 }}>
                  <b>{r.tot ? fMin(r.tot) : '—'}</b>{r.pend ? <span style={{ color: '#9A3412' }}> +{fMin(r.pend)} ?</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: '4px 14px', flexWrap: 'wrap', marginTop: 8, fontSize: 11, color: 'var(--text-muted)' }}>
        {['sal', 'ent', 'ft'].map(k => <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i style={{ width: 11, height: 11, borderRadius: 3, background: COL_ORIG[k], display: 'inline-block' }} />{TIPO_PEND[k].l} (autorizada)</span>)}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i style={{ width: 11, height: 11, borderRadius: 3, border: '1.5px dashed #9A3412', display: 'inline-block' }} />Por decidir</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i style={{ width: 11, height: 11, borderRadius: 3, background: '#F2F4F7', display: 'inline-block' }} />× Rechazada</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i style={{ width: 11, height: 11, borderRadius: 3, background: 'repeating-linear-gradient(45deg,#E4E7EC,#E4E7EC 3px,#F9FAFB 3px,#F9FAFB 6px)', display: 'inline-block' }} />F Feriado (se paga aparte)</span>
      </div>
    </div>
  )
}

function resumenTrabajador(filas) {
  const m = {}
  for (const f of filas) {
    const r = (m[f.cod_contaline] ??= { cod:f.cod_contaline, nombre:f.nombre, sucursal_id:f.sucursal_id, n:0,
      sal:0, ent:0, ft:0, tot:0, t15:0, t18:0, pSal:0, pEnt:0, pFt:0, feriados:0,
      aut_tope:{n:0,min:0}, aut_exceso:{n:0,min:0}, rechazada:{n:0,min:0}, pendiente:{n:0,min:0} })
    r.n++
    r.sal += f.sal; r.ent += f.ent; r.ft += f.ft; r.tot += f.tot; r.t15 += f.t15; r.t18 += f.t18
    r.pSal += f.pSal; r.pEnt += f.pEnt; r.pFt += f.pFt
    if (f.feriado) r.feriados++
    for (const c of Object.keys(CATS)) if (enCatHE(f, c)) { r[c].n++; r[c].min += minCatHE(f, c) }
  }
  return Object.values(m).sort((a, b) => b.tot - a.tot || b.pendiente.min - a.pendiente.min || String(a.nombre).localeCompare(String(b.nombre)))
}

function VistaReporte({ filas, nomValidadores, onXLSX, onPDF, catInicial, avisoFT, rango, onFicha }) {
  const [fCat, setFCat] = useState(catInicial || 'todas')
  useEffect(()=>{ if(catInicial) setFCat(catInicial) }, [catInicial])
  const resumen = useMemo(()=>resumenTrabajador(filas),[filas])
  const detalle = useMemo(()=> fCat==='todas' ? filas : filas.filter(f=>enCatHE(f, fCat)), [filas,fCat])
  const tot = useMemo(() => filas.reduce((a, f) => ({ sal:a.sal + f.sal, ent:a.ent + f.ent, ft:a.ft + f.ft, tot:a.tot + f.tot, pend:a.pend + f.pend }),
    { sal:0, ent:0, ft:0, tot:0, pend:0 }), [filas])
  const nFer = filas.filter(f => f.feriado).length
  const nm = (n, m) => n > 0 ? `${n} · ${fMin(m)}` : '—'
  const celda = p => p ? <span style={{color:p.c, fontWeight: p.e === 'Autorizada' ? 650 : 400}}>{p.t}</span> : <span style={{color:'var(--text-muted)'}}>—</span>

  return (
    <div>
      {avisoFT && (
        <div style={{marginBottom:10,padding:'8px 12px',borderRadius:8,fontSize:12,background:'#FF950012',border:'1px solid #FF950040'}}>
          No se pudieron leer las horas extra del período ({avisoFT}). El reporte queda vacío para no mostrar cifras incompletas; vuelve a cargar.
        </div>
      )}
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:10,marginBottom:12}}>
        {/* Composición de lo autorizado, por origen */}
        <div style={{flex:1,minWidth:260,maxWidth:620}}>
          <div style={{display:'flex',height:12,borderRadius:100,overflow:'hidden',background:'var(--border)'}}>
            {ORIGENES.map(o => tot[o.k] > 0
              ? <span key={o.k} title={`${o.l}: ${fMin(tot[o.k])}`} style={{width:`${tot[o.k]/Math.max(tot.tot,1)*100}%`,background:o.c}}/> : null)}
          </div>
          <div style={{fontSize:11,color:'var(--text-muted)',marginTop:4,display:'flex',gap:'2px 12px',flexWrap:'wrap'}}>
            <b style={{color:'var(--text)'}}>{fMin(tot.tot)} autorizadas</b>
            {ORIGENES.map(o => (
              <span key={o.k} style={{display:'inline-flex',alignItems:'center',gap:5}}>
                <span style={{width:9,height:9,borderRadius:2,background:o.c,display:'inline-block'}}/>{o.l} {fMin(tot[o.k])}
              </span>
            ))}
            {tot.pend > 0 && <span>· {fMin(tot.pend)} por decidir</span>}
          </div>
        </div>
        <div style={{display:'flex',gap:8}}>
          <button onClick={onXLSX} style={btnSec}>Excel</button>
          <button onClick={onPDF} style={btnSec}>PDF</button>
        </div>
      </div>
      <div style={{fontSize:11.5,color:'var(--text-muted)',marginBottom:10,lineHeight:1.45}}>
        Mismo criterio que la pre-nómina: salida autorizada + llegada anticipada autorizada + trabajo fuera de turno autorizado,
        con el tramo de 1,5 / 1,8 sobre el total de cada día. Los feriados no generan horas extra (se pagan aparte).
      </div>

      {/* Días por trabajador: cada celda es un día, color por origen y estado */}
      {rango && <MatrizDias filas={filas} desde={rango.desde} hasta={rango.hasta} onFicha={onFicha}/>}

      {/* Resumen por trabajador */}
      <div style={{background:'var(--bg-surface)',border:'1px solid var(--border)',borderRadius:12,overflow:'auto',marginBottom:16}}>
        <table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5,minWidth:1080}}>
          <thead><tr style={{borderBottom:'1px solid var(--border)'}}>
            {['Trabajador','Sucursal','Días c/HE','Salida','Entrada','Fuera de turno','Hrs autorizadas','Al 1,5','Al 1,8','Días > 2 h','Pendientes','Rechazadas'].map(h=><th key={h} style={th}>{h}</th>)}
          </tr></thead>
          <tbody>
            {resumen.map(r=>(
              <tr key={r.cod} style={{borderBottom:'1px solid var(--border)'}}>
                <td style={{...td,fontWeight:600}}>{r.nombre}</td>
                <td style={td}>{r.sucursal_id}</td>
                <td style={{...td,textAlign:'center'}}>{r.n}</td>
                <td style={td}>{r.sal ? fMin(r.sal) : '—'}</td>
                <td style={{...td,color:r.ent?'#B25E09':'var(--text-muted)'}}>{r.ent ? fMin(r.ent) : '—'}</td>
                <td style={{...td,color:r.ft?'#6941C6':'var(--text-muted)'}}>{r.ft ? fMin(r.ft) : '—'}</td>
                <td style={{...td,fontWeight:800}}>{r.tot ? fMin(r.tot) : '—'}</td>
                <td style={td}>{r.t15 ? fMin(r.t15) : '—'}</td>
                <td style={{...td,color:r.t18?'#FF3B30':'var(--text-muted)',fontWeight:r.t18?700:400}}>{r.t18 ? fMin(r.t18) : '—'}</td>
                <td style={{...td,textAlign:'center',color:r.aut_exceso.n?'#FF9500':'var(--text-muted)'}}>{r.aut_exceso.n || '—'}</td>
                <td style={{...td,color:'var(--text-muted)'}} title={[r.pSal && `salida ${fMin(r.pSal)}`, r.pEnt && `entrada ${fMin(r.pEnt)}`, r.pFt && `fuera de turno ${fMin(r.pFt)}`].filter(Boolean).join(' · ')}>
                  {nm(r.pendiente.n, r.pendiente.min)}</td>
                <td style={{...td,color:'#FF3B30'}}>{nm(r.rechazada.n, r.rechazada.min)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Detalle por día */}
      <div style={{display:'flex',gap:6,marginBottom:8,flexWrap:'wrap'}}>
        <button onClick={()=>setFCat('todas')} style={{...chip, ...(fCat==='todas'?chipOn:{})}}>Todas ({filas.length})</button>
        {Object.entries(CATS).map(([k,c])=>(
          <button key={k} onClick={()=>setFCat(k)}
            style={{...chip, ...(fCat===k?{background:`${c.c}18`,color:c.c,borderColor:c.c}:{})}}>
            {c.ic} {c.l} ({filas.filter(f=>enCatHE(f, k)).length})
          </button>
        ))}
        {nFer > 0 && (
          <button onClick={()=>setFCat('feriado')} style={{...chip, ...(fCat==='feriado'?chipOn:{})}}>Feriado, se paga aparte ({nFer})</button>
        )}
      </div>
      <div style={{background:'var(--bg-surface)',border:'1px solid var(--border)',borderRadius:12,overflow:'auto'}}>
        <table style={{width:'100%',borderCollapse:'collapse',fontSize:12,minWidth:1080}}>
          <thead><tr style={{borderBottom:'1px solid var(--border)'}}>
            {['Fecha','Trabajador','Sucursal','Salida','Entrada','Fuera de turno','HE del día','Estado','Justificación','Validó'].map(h=><th key={h} style={th}>{h}</th>)}
          </tr></thead>
          <tbody>
            {detalle.map(f=>{
              const js = justifHE(f)
              return (
                <tr key={f.key} style={{borderBottom:'1px solid var(--border)'}}>
                  <td style={{...td,whiteSpace:'nowrap'}}>{fFecha(f.fecha)}</td>
                  <td style={{...td,fontWeight:600}}>{f.nombre}</td>
                  <td style={td}>{f.sucursal_id}</td>
                  <td style={{...td,whiteSpace:'nowrap'}}>{celda(parteHE(f, 'sal'))}</td>
                  <td style={{...td,whiteSpace:'nowrap'}}>{celda(parteHE(f, 'ent'))}</td>
                  <td style={{...td,whiteSpace:'nowrap'}}>{celda(parteHE(f, 'ft'))}</td>
                  <td style={{...td,fontWeight:700,whiteSpace:'nowrap',color:f.tot>TOPE_MIN?'#FF3B30':'var(--text)'}}>
                    {f.feriado ? <span style={{fontWeight:600,color:'var(--text-muted)'}}>Feriado</span> : f.tot ? fMin(f.tot) : '—'}
                    {f.pend > 0 && <div style={{fontSize:10.5,fontWeight:500,color:'var(--text-muted)'}}>+{fMin(f.pend)} por decidir</div>}
                  </td>
                  <td style={td}>
                    <span style={{display:'flex',gap:4,flexWrap:'wrap'}}>
                      {f.feriado
                        ? <span style={{fontSize:10.5,fontWeight:800,color:'#6E6E73'}}>Feriado, se paga aparte</span>
                        : Object.entries(CATS).filter(([k]) => enCatHE(f, k)).map(([k, c]) => (
                            <span key={k} style={{fontSize:10.5,fontWeight:800,color:c.c,whiteSpace:'nowrap'}}>{c.l}</span>))}
                    </span>
                  </td>
                  <td style={{...td,fontSize:11,fontStyle:js.length?'italic':'normal',color:js.length?'var(--text)':'var(--text-muted)'}}>
                    {js.length ? js.map(([o, t]) => js.length > 1 ? `${o}: ${t}` : t).join(' · ') : '—'}
                  </td>
                  <td style={{...td,fontSize:11,color:'var(--text-muted)'}}>{decidioHE(f, nomValidadores) || '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── Badge de conteo ──────────────────────────────────────────────────────────
function B({ n, c='#FF9500' }) {
  return <span style={{marginLeft:6,fontSize:10,fontWeight:800,padding:'1px 7px',borderRadius:100,background:`${c}20`,color:c}}>{n}</span>
}

// ─── Vista: cola de ausencias ─────────────────────────────────────────────────
function VistaAusencias({ filas, pendientes, puede, sel, toggleSel, selItems, setSel, onGestionar, onCambiar, onAnular, noms, onFicha, onAcuse }) {
  const [verTodas, setVerTodas] = useState(false)
  const lista = verTodas ? filas : pendientes
  return (
    <div>
      <div style={{marginBottom:10,padding:'8px 12px',borderRadius:8,fontSize:12,background:'#FF3B3008',border:'1px solid #FF3B3030',color:'var(--text)'}}>
        Una ausencia es un día con turno asignado y <strong>cero marcas</strong> (solo días ya cerrados). Mientras no se gestione, <strong>se contabiliza como falta injustificada</strong>.
      </div>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:10,marginBottom:10}}>
        <label style={{fontSize:12.5,color:'var(--text-muted)',display:'flex',alignItems:'center',gap:6,cursor:'pointer'}}>
          <input type='checkbox' checked={verTodas} onChange={e=>setVerTodas(e.target.checked)}/>
          Ver también las ya gestionadas
        </label>
        {puede && selItems.length>0 && (
          <div style={{display:'flex',gap:8,alignItems:'center'}}>
            <span style={{fontSize:12.5,fontWeight:600}}>{selItems.length} seleccionada(s)</span>
            <button onClick={()=>onGestionar(selItems)} style={btnPri}>Clasificar seleccionadas</button>
          </div>
        )}
      </div>
      {!puede && (
        <div style={{marginBottom:10,padding:'8px 12px',borderRadius:8,fontSize:12,background:'var(--bg-surface)',border:'1px solid var(--border)',color:'var(--text-muted)'}}>
          Modo consulta: puedes revisar el estado, pero no clasificar ausencias.
        </div>
      )}
      {lista.length===0 ? (
        <div style={{padding:'44px 20px',textAlign:'center',border:'1px solid var(--border)',
          borderRadius:10,background:'var(--bg-surface)'}}>
          <div style={{fontWeight:650,fontSize:15,marginBottom:4}}>Sin ausencias por gestionar</div>
          <div style={{fontSize:12.5,color:'var(--text-muted)'}}>
            Cuando alguien tenga turno asignado y no marque, aparecerá acá para que clasifiques el motivo.
          </div>
        </div>
      ) : (
        <div style={{background:'var(--bg-surface)',border:'1px solid var(--border)',borderRadius:12,overflow:'auto'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5,minWidth:820}}>
            <thead><tr style={{borderBottom:'1px solid var(--border)'}}>
              {puede && <th style={{...th,width:34}}>
                <input type='checkbox' checked={pendientes.length>0 && selItems.length===pendientes.length}
                  onChange={e=>setSel(e.target.checked ? new Set(pendientes.map(p=>p.key)) : new Set())}/>
              </th>}
              {['Fecha','Trabajador','Sucursal','Turno esperado','Estado',''].map(h=><th key={h} style={th}>{h}</th>)}
            </tr></thead>
            <tbody>
              {lista.map(f=>{
                const cat = f.cat==='pendiente' ? AUS_PEND : AUS_CATS[f.cat]
                return (
                  <tr key={f.key} style={{borderBottom:'1px solid var(--border)',background:sel.has(f.key)?'var(--bg-app)':'transparent'}}>
                    {puede && <td style={td}>{f.cat==='pendiente' && <input type='checkbox' checked={sel.has(f.key)} onChange={()=>toggleSel(f.key)}/>}</td>}
                    <td style={{...td,whiteSpace:'nowrap'}}>{fFecha(f.fecha)}</td>
                    <td style={{...td,fontWeight:600}}>
                      <span onClick={()=>onFicha?.(f.cod_contaline, f.nombre)}
                        title="Ver la ficha del mes de esta persona"
                        style={{cursor:'pointer',textDecoration:'underline',
                          textDecorationStyle:'dotted',textUnderlineOffset:3}}>{f.nombre}</span>
                    </td>
                    <td style={td}>{f.sucursal_id}</td>
                    <td style={{...td,fontSize:11.5,color:'var(--text-muted)'}}>{f.workshift_name||'—'}</td>
                    <td style={td}>
                      <span style={{fontSize:10.5,fontWeight:800,color:cat.c}}>{cat.ic} {cat.l}</span>
                      {f.ges && (
                        <div style={{fontSize:10,color:'var(--text-muted)',marginTop:2}}>
                          {noms[f.ges.gestionado_por]||f.ges.gestionado_por} · {fFecha(f.ges.gestionado_at)}
                          <div style={{fontStyle:'italic'}}>"{f.ges.justificacion}"</div>
                          {f.ges.respaldo_path && <button onClick={()=>abrirRespaldoAus(f.ges.respaldo_path)} style={{...btnMini,marginLeft:0,marginTop:3}}>Ver respaldo: {f.ges.respaldo_nombre}</button>}
                        </div>
                      )}
                      {f.previas.map(p => (
                        <div key={p.id} style={{fontSize:10,color:'var(--text-muted)',marginTop:2}}>Antes: {(AUS_CATS[p.clasificacion]||{}).l||p.clasificacion} ("{p.justificacion}"). La cambió {noms[p.anulado_por]||p.anulado_por} el {fFecha(p.anulado_at)}</div>
                      ))}
                      {f.porNovedad && (
                        <div style={{fontSize:10,color:'var(--text-muted)',marginTop:2}}>Justificada automáticamente · novedad registrada en Dotación</div>
                      )}
                    </td>
                    <td style={{...td,textAlign:'right',whiteSpace:'nowrap'}}>
                      {puede && f.cat==='pendiente' && <button onClick={()=>onGestionar([f])} style={btnMini}>Clasificar</button>}
                      {puede && <button onClick={()=>onAcuse?.(f)} style={btnMini}
                        title='Registrar qué acción tomaste y ver cuántas veces se repite'>Acuse</button>}
                      {puede && f.ges && !f.cerrado && <button onClick={()=>onCambiar?.(f)} title='Cambiar la clasificación; la anterior queda registrada' style={btnMini}>Cambiar</button>}
                      {puede && f.ges && <button onClick={()=>onAnular(f)} title='Volver a dejarla pendiente' style={btnMini}>Deshacer</button>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ─── Reporte de ausencias ─────────────────────────────────────────────────────
function resumenAus(filas) {
  const m = {}
  for (const f of filas) {
    const r = (m[f.cod_contaline] ??= { nombre:f.nombre, sucursal_id:f.sucursal_id, n:0,
      pendiente:0, falta_injustificada:0, licencia_medica:0, permiso_con_goce:0, permiso_sin_goce:0, vacaciones:0, otro:0 })
    r.n++; r[f.cat] = (r[f.cat]||0) + 1
    if (AUS_CATS[f.cat]?.justificada) r.justificadas = (r.justificadas||0) + 1
  }
  // faltas efectivas = pendientes (falta por defecto) + faltas injustificadas
  return Object.values(m).sort((a,b)=> (b.pendiente+b.falta_injustificada)-(a.pendiente+a.falta_injustificada))
}
function VistaReporteAus({ filas, noms, onXLSX, onPDF, catInicial }) {
  const [fCat, setFCat] = useState(catInicial || 'todas')
  useEffect(()=>{ if(catInicial) setFCat(catInicial) }, [catInicial])
  const resumen = useMemo(()=>resumenAus(filas),[filas])
  const detalle = useMemo(()=> fCat==='todas'?filas:filas.filter(f=>f.cat===fCat),[filas,fCat])
  const totalDias = filas.length
  const chip = {padding:'5px 12px',borderRadius:100,border:'1px solid var(--border)',background:'transparent',color:'var(--text-muted)',fontSize:11.5,fontWeight:600,cursor:'pointer'}
  const chipOn = {background:'var(--bg-app)',color:'var(--text)',borderColor:'var(--text-muted)'}
  const catLabel = k => k==='pendiente'?AUS_PEND:AUS_CATS[k]
  return (
    <div>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:10,marginBottom:12}}>
        <div style={{flex:1,minWidth:260,maxWidth:520}}>
          <div style={{display:'flex',height:12,borderRadius:100,overflow:'hidden'}}>
            {[['pendiente',AUS_PEND],...Object.entries(AUS_CATS)].map(([k,c])=>{
              const n = filas.filter(f=>f.cat===k).length
              return n>0 ? <span key={k} title={`${c.l}: ${n}`} style={{width:`${n/Math.max(totalDias,1)*100}%`,background:c.c}}/> : null
            })}
          </div>
          <div style={{fontSize:10.5,color:'var(--text-muted)',marginTop:4}}>Distribución de {totalDias} día(s) de ausencia del período</div>
        </div>
        <div style={{display:'flex',gap:8}}>
          <button onClick={onXLSX} style={btnSec}>Excel</button>
          <button onClick={onPDF} style={btnSec}>PDF</button>
        </div>
      </div>
      <div style={{background:'var(--bg-surface)',border:'1px solid var(--border)',borderRadius:12,overflow:'auto',marginBottom:16}}>
        <table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5,minWidth:820}}>
          <thead><tr style={{borderBottom:'1px solid var(--border)'}}>
            {['Trabajador','Sucursal','Injustificadas','Por clasificar','Justificadas','Otro motivo','Licencias','Perm. c/goce','Perm. s/goce','Vacaciones','Total días'].map(h=><th key={h} style={th}>{h}</th>)}
          </tr></thead>
          <tbody>
            {resumen.map(r=>(
              <tr key={r.nombre} style={{borderBottom:'1px solid var(--border)'}}>
                <td style={{...td,fontWeight:600}}>{r.nombre}</td>
                <td style={td}>{r.sucursal_id}</td>
                <td style={{...td,color:'#C4281C',fontWeight:800}}>{r.falta_injustificada||'—'}</td>
                <td style={{...td,color:'#B25E09',fontWeight:700}}>{r.pendiente||'—'}</td>
                <td style={{...td,fontWeight:800}}>{r.justificadas||'—'}</td>
                <td style={{...td,color:'var(--text-muted)'}}>{r.otro||'—'}</td>
                <td style={{...td,color:'var(--text-muted)'}}>{r.licencia_medica||'—'}</td>
                <td style={{...td,color:'var(--text-muted)'}}>{r.permiso_con_goce||'—'}</td>
                <td style={{...td,color:'var(--text-muted)'}}>{r.permiso_sin_goce||'—'}</td>
                <td style={{...td,color:'var(--text-muted)'}}>{r.vacaciones||'—'}</td>
                <td style={{...td,fontWeight:800}}>{r.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{display:'flex',gap:6,marginBottom:8,flexWrap:'wrap'}}>
        <button onClick={()=>setFCat('todas')} style={{...chip, ...(fCat==='todas'?chipOn:{})}}>Todas ({filas.length})</button>
        {[['pendiente',AUS_PEND],...Object.entries(AUS_CATS)].map(([k,c])=>(
          <button key={k} onClick={()=>setFCat(k)} style={{...chip, ...(fCat===k?{background:`${c.c}18`,color:c.c,borderColor:c.c}:{})}}>{c.ic} {c.l} ({filas.filter(f=>f.cat===k).length})</button>
        ))}
      </div>
      <div style={{background:'var(--bg-surface)',border:'1px solid var(--border)',borderRadius:12,overflow:'auto'}}>
        <table style={{width:'100%',borderCollapse:'collapse',fontSize:12,minWidth:820}}>
          <thead><tr style={{borderBottom:'1px solid var(--border)'}}>
            {['Fecha','Trabajador','Sucursal','Turno','Clasificación','Justificación','Gestionó'].map(h=><th key={h} style={th}>{h}</th>)}
          </tr></thead>
          <tbody>
            {detalle.map(f=>{
              const c = catLabel(f.cat)
              return (
                <tr key={f.key} style={{borderBottom:'1px solid var(--border)'}}>
                  <td style={{...td,whiteSpace:'nowrap'}}>{fFecha(f.fecha)}</td>
                  <td style={{...td,fontWeight:600}}>{f.nombre}</td>
                  <td style={td}>{f.sucursal_id}</td>
                  <td style={{...td,fontSize:11.5,color:'var(--text-muted)'}}>{f.workshift_name||'—'}</td>
                  <td style={td}><span style={{fontSize:10.5,fontWeight:800,color:c.c}}>{c.ic} {c.l}</span></td>
                  <td style={{...td,fontSize:11,fontStyle:f.ges?'italic':'normal',color:f.ges?'var(--text)':'var(--text-muted)'}}>{f.ges?.justificacion||'—'}</td>
                  <td style={{...td,fontSize:11,color:'var(--text-muted)'}}>{f.ges?(noms[f.ges.gestionado_por]||f.ges.gestionado_por):'—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── Modal de clasificación de ausencia ───────────────────────────────────────
function ModalAusencia({ items, cambio, onCerrar, onConfirmar }) {
  const [clasif, setClasif] = useState(null)
  const [archivo, setArchivo] = useState(null)
  const unaPersona = new Set(items.map(i=>i.cod_contaline)).size === 1
  const [just, setJust] = useState('')
  const [enviando, setEnviando] = useState(false)
  const ok = clasif && just.trim().length >= 10
  return (
    <div onClick={onCerrar} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:1000,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div onClick={e=>e.stopPropagation()} style={{background:'var(--bg-surface)',borderRadius:14,padding:22,width:'100%',maxWidth:480,border:'1px solid var(--border)',maxHeight:'88vh',overflowY:'auto'}}>
        <div style={{fontSize:16,fontWeight:700,marginBottom:4}}>{cambio?'Cambiar la clasificación':'Clasificar ausencia'}</div>
        {cambio && <div style={{fontSize:12,color:'var(--text-muted)',marginBottom:4}}>Hoy es {(AUS_CATS[items[0].cat]||{}).l?.toLowerCase()}. La clasificación anterior queda registrada.</div>}
        <div style={{fontSize:12,color:'var(--text-muted)',marginBottom:12}}>
          {items.length===1 ? <>{items[0].nombre} · {fFecha(items[0].fecha)}</> : <>{items.length} ausencias seleccionadas</>}
        </div>
        {items.length>1 && (
          <div style={{maxHeight:110,overflowY:'auto',fontSize:11.5,background:'var(--bg-app)',borderRadius:8,padding:'8px 11px',marginBottom:10}}>
            {items.map(i=><div key={i.key} style={{padding:'2px 0'}}>{i.nombre} · {fFecha(i.fecha)}</div>)}
          </div>
        )}
        <div style={{display:'grid',gap:7,marginBottom:12}}>
          {Object.entries(AUS_CATS).filter(([k])=>!cambio||k!==items[0].cat).map(([k,c])=>(
            <button key={k} onClick={()=>setClasif(k)} style={{display:'flex',alignItems:'center',gap:10,padding:'9px 12px',borderRadius:10,cursor:'pointer',textAlign:'left',
              background: clasif===k?`${c.c}14`:'var(--bg-app)', border:`1.5px solid ${clasif===k?c.c:'var(--border)'}`}}>
              <span style={{fontSize:16}}>{c.ic}</span>
              <div>
                <div style={{fontSize:13,fontWeight:700,color:clasif===k?c.c:'var(--text)'}}>{c.l}</div>
                <div style={{fontSize:10.5,color:'var(--text-muted)'}}>{c.d||'Ausencia justificada'}</div>
              </div>
            </button>
          ))}
        </div>
        <label style={{display:'block',fontSize:11,fontWeight:700,color:'var(--text-muted)',textTransform:'uppercase',letterSpacing:'0.04em',marginBottom:4}}>Motivo (obligatorio)</label>
        <textarea autoFocus value={just} onChange={e=>setJust(e.target.value)} rows={3}
          placeholder='Ej: Presentó licencia médica folio 12345 por 3 días / Permiso avisado con 48h / No avisó ni justificó...'
          style={{width:'100%',boxSizing:'border-box',padding:'8px 10px',border:'1px solid var(--border)',borderRadius:8,fontSize:13,background:'var(--bg-app)',color:'var(--text)',fontFamily:'inherit',resize:'vertical'}}/>
        <div style={{fontSize:10.5,marginTop:3,color:ok?'#34C759':'var(--text-muted)'}}>{just.trim().length}/10 caracteres mínimos</div>
        {unaPersona && <label style={{display:'block',fontSize:12,fontWeight:600,marginTop:10}}>Respaldo (opcional, hasta 10 MB)
          <input type='file' accept='.pdf,image/*' onChange={e=>setArchivo(e.target.files?.[0]||null)} style={{display:'block',marginTop:4,fontSize:12,maxWidth:'100%'}}/>
          {archivo && archivo.size > 10485760 && <span style={{color:'#C4281C'}}>El archivo supera los 10 MB.</span>}</label>}
        <div style={{display:'flex',gap:8,justifyContent:'flex-end',marginTop:14}}>
          <button onClick={onCerrar} disabled={enviando} style={btnSec}>Cancelar</button>
          <button disabled={!ok||enviando||(archivo?.size > 10485760)} onClick={async()=>{setEnviando(true); await onConfirmar(clasif, just.trim(), archivo)}}
            style={{...btnPri,opacity:(!ok||enviando)?0.5:1}}>{enviando?'Guardando...':cambio?'Guardar el cambio':`Clasificar ${items.length>1?`(${items.length})`:''}`}</button>
        </div>
      </div>
    </div>
  )
}

// ─── Estilos ──────────────────────────────────────────────────────────────────
const th = {padding:'9px 12px',textAlign:'left',fontSize:10.5,fontWeight:800,color:'var(--text-muted)',textTransform:'uppercase',letterSpacing:'0.05em',whiteSpace:'nowrap'}
const td = {padding:'8px 12px',verticalAlign:'top'}
const inp = {padding:'7px 10px',border:'1px solid var(--border)',borderRadius:8,fontSize:12.5,background:'var(--bg-surface)',color:'var(--text)',fontFamily:'inherit'}
const btnPri = {padding:'7px 14px',background:'var(--accent)',color:'white',border:'none',borderRadius:8,cursor:'pointer',fontSize:12.5,fontWeight:700}
const btnSec = {padding:'7px 12px',background:'var(--bg-card)',color:'var(--text)',border:'1px solid var(--border)',borderRadius:8,cursor:'pointer',fontSize:12.5,fontWeight:500}
const btnMini = {padding:'4px 8px',background:'transparent',border:'1px solid var(--border)',borderRadius:7,cursor:'pointer',fontSize:12,marginLeft:4}
const tabB = {padding:'7px 14px',borderRadius:8,border:'none',background:'transparent',color:'var(--text-muted)',fontSize:12.5,fontWeight:600,cursor:'pointer'}
const tabBOn = {background:'var(--bg-app)',color:'var(--text)',boxShadow:'inset 0 0 0 1px var(--border)'}
const chip = {padding:'5px 12px',borderRadius:100,border:'1px solid var(--border)',background:'transparent',color:'var(--text-muted)',fontSize:11.5,fontWeight:600,cursor:'pointer'}
const chipOn = {background:'var(--bg-app)',color:'var(--text)',borderColor:'var(--text-muted)'}
