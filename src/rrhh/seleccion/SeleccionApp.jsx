// ═══════════════════════════════════════════════════════════════════════════
// SELECCIÓN DE PERSONAL · app Personas · v1 (09-12-2026)
// Pedido de JP (06-12-2026). Una búsqueda de punta a punta:
//   1. El área solicita: cargo del organigrama, perfil de cargo, motivo, vacantes,
//      candidatos a presentar, fecha límite, condiciones (contrato, jornada,
//      horario, renta), requisitos y orientación para la búsqueda.
//   2. La Gerencia General autoriza (puede ajustar vacantes y renta), observa
//      (vuelve al área) o rechaza. Antes de decidir ve el impacto: dotación
//      aprobada del cargo, perfil, costo referencial, plazo y jornada.
//   3. Gestión de Personas inicia la búsqueda, registra candidatos y su avance, y
//      presenta al área los que pasan su filtro.
//   4. El área decide sobre cada presentado: entrevistar, seleccionar o descartar.
//   5. Gestión de Personas registra la contratación y cierra cubierta o desierta.
// Las reglas viven en la base (fn_rrhh_sel_*, triggers de guardia y RLS); la
// pantalla solo ofrece lo que a cada uno le toca. Cada paso queda en la bitácora
// (rrhh_sel_eventos) y los avisos salen por la cola de correos (notificaciones).
// SQL: supabase/sql/2026-12-09_rrhh_seleccion.sql
// ═══════════════════════════════════════════════════════════════════════════
import { useState, useEffect, useMemo, useCallback } from 'react'
import { supabase } from '../../supabase'
import { deepLink } from '../../core/deeplink'
import { DataGrid } from '../../finanzas/conciliacion/DataGrid'

// ─── Catálogos ────────────────────────────────────────────────────────────────
const ESTADOS = {
  borrador:      { l: 'Borrador', c: '#6E6E73' },
  por_autorizar: { l: 'Por autorizar', c: '#B25E09' },
  observada:     { l: 'Observada', c: '#C11574' },
  rechazada:     { l: 'Rechazada', c: '#B42318' },
  autorizada:    { l: 'Autorizada', c: '#175CD3' },
  en_busqueda:   { l: 'En búsqueda', c: '#6941C6' },
  en_evaluacion: { l: 'En evaluación del área', c: '#0E7490' },
  cerrada:       { l: 'Cubierta', c: '#1E7A44' },
  desierta:      { l: 'Desierta', c: '#6E6E73' },
  cancelada:     { l: 'Cancelada', c: '#6E6E73' },
}
const est = k => ESTADOS[k] || { l: k || '—', c: '#6E6E73' }
const TERMINALES = ['rechazada', 'cerrada', 'desierta', 'cancelada']
const ABIERTAS = ['autorizada', 'en_busqueda', 'en_evaluacion']
const MOTIVOS = { reemplazo: 'Reemplazo', cargo_nuevo: 'Cargo nuevo', aumento_dotacion: 'Aumento de dotación', temporada: 'Temporada o peak de venta', apertura: 'Apertura de sucursal', practica: 'Práctica profesional' }
const CONTRATOS = { plazo_fijo: 'Plazo fijo', indefinido: 'Indefinido', part_time: 'Part time', honorarios: 'Honorarios', practica: 'Práctica' }
const JORNADAS = { completa: 'Completa', parcial: 'Parcial', art22: 'Excluida de jornada (art. 22)' }
const PRIORIDAD = { alta: { l: 'Alta', c: '#B42318', o: 0 }, media: { l: 'Media', c: '#B25E09', o: 1 }, baja: { l: 'Baja', c: '#6E6E73', o: 2 } }
const FUENTE_BUSQ = { ambas: 'Interna y externa', externa: 'Solo externa', interna: 'Solo interna (promoción o traslado)' }
const ETAPAS = [
  { k: 'postulante', l: 'Postulante', c: '#6E6E73' },
  { k: 'preseleccionado', l: 'Preseleccionado', c: '#175CD3' },
  { k: 'entrevista_gp', l: 'Entrevista GP', c: '#6941C6' },
  { k: 'presentado', l: 'Presentado al área', c: '#0E7490' },
  { k: 'entrevista_area', l: 'Entrevista del área', c: '#0E7490' },
  { k: 'oferta', l: 'Seleccionado, en oferta', c: '#B25E09' },
  { k: 'contratado', l: 'Contratado', c: '#1E7A44' },
  { k: 'descartado', l: 'Descartado', c: '#B42318' },
  { k: 'desistio', l: 'Desistió', c: '#6E6E73' },
]
const ETAPA = Object.fromEntries(ETAPAS.map(e => [e.k, e]))
const etp = k => ETAPA[k] || { l: k || '—', c: '#6E6E73' }
const FUENTES_CAND = { laborum: 'Laborum', trabajando: 'Trabajando.com', indeed: 'Indeed', linkedin: 'LinkedIn', computrabajo: 'Computrabajo', referido: 'Referido', interno: 'Interno', espontaneo: 'Postulación espontánea', otro: 'Otro' }
const TIPO_REQ = { formacion: 'Formación', experiencia: 'Experiencia', conocimiento: 'Conocimiento', licencia: 'Licencia o certificación', otro: 'Otro' }
const DECISION = { entrevistar: { l: 'Entrevistar', c: '#0E7490' }, seleccionar: { l: 'Seleccionado', c: '#1E7A44' }, descartar: { l: 'Descartado', c: '#B42318' } }
const EVENTOS = {
  creada: 'Solicitud creada', enviada: 'Enviada a autorización', reenviada: 'Reenviada corregida', autorizada: 'Autorizada', observada: 'Observada',
  rechazada: 'Rechazada', condicion_cumplida: 'Condición previa confirmada', busqueda_iniciada: 'Búsqueda iniciada', candidato_agregado: 'Candidato registrado',
  candidato_etapa: 'Cambio de etapa', candidato_eliminado: 'Candidato eliminado', presentados: 'Candidatos presentados al área', decision_area: 'Decisión del área',
  vuelta_busqueda: 'Vuelve a búsqueda', cerrada: 'Búsqueda cubierta', desierta: 'Búsqueda desierta', cancelada: 'Solicitud cancelada', comentario: 'Comentario',
}
const PASOS = ['Solicitud', 'Autorización', 'Búsqueda', 'Evaluación del área', 'Cierre']
const PASO_DE = { borrador: 0, observada: 0, por_autorizar: 1, rechazada: 1, autorizada: 2, en_busqueda: 2, en_evaluacion: 3, cerrada: 4, desierta: 4, cancelada: -1 }
const ESTADO_CARGO = { ocupado: 'ocupado', vacante: 'vacante', propuesto: 'propuesto', por_crear: 'por crear' }
const VISTAS = ['solicitudes', 'nueva', 'autorizar', 'busquedas']
const BUCKET = 'rrhh-seleccion'
const NAVY = '#16213E', AMBAR = '#B25E09', ROJO = '#B42318', VERDE = '#1E7A44'

// Columnas que el área llena (las mismas que la base deja editar en borrador u observada)
const CAMPOS = ['cargo_id', 'cargo_nombre', 'area', 'sucursal_id', 'perfil_id', 'motivo', 'reemplazo_cod', 'reemplazo_nombre', 'vacantes', 'candidatos_presentar',
  'fecha_limite', 'fecha_ingreso', 'prioridad', 'tipo_contrato', 'duracion_meses', 'jornada', 'horas_semanales', 'horario', 'renta_min', 'renta_max', 'renta_tipo',
  'renta_variable', 'justificacion', 'descripcion', 'requisitos', 'competencias', 'conocimientos', 'senales', 'descartar', 'pregunta_filtro', 'prueba_practica',
  'fuente', 'candidatos_internos', 'entrevistador_id', 'confidencial', 'condicion_previa', 'observaciones']
const NUMS = ['cargo_id', 'perfil_id', 'reemplazo_cod', 'vacantes', 'candidatos_presentar', 'duracion_meses', 'horas_semanales', 'renta_min', 'renta_max']

// ─── Utilidades ───────────────────────────────────────────────────────────────
const hoyCL = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())
const diaCL = v => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(d) }
const fFecha = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : '—' }
const fFechaHora = v => { if (!v) return '—'; const d = new Date(v); return Number.isNaN(d.getTime()) ? '—' : new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d) }
const fmtCLP = n => (n == null || n === '') ? '—' : new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(Number(n))
const diasEntre = (a, b) => (a && b) ? Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 864e5) : null
const masDias = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const num = v => (v === '' || v == null || Number.isNaN(Number(v))) ? null : Number(v)
const txt = v => { const t = String(v ?? '').trim(); return t === '' ? null : t }
const pl = (n, s, p) => `${n} ${n === 1 ? s : (p || `${s}s`)}`
const nombreSeguro = s => String(s || 'archivo').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-120)
const esFaltaTabla = e => /does not exist|schema cache|could not find the (table|function)/i.test(String(e?.message || e || ''))
const errTxt = e => {
  const m = String(e?.message || e || 'Error desconocido')
  if (/rrhh_sel_renta_rango_chk/.test(m)) return 'La renta mínima no puede ser mayor que la máxima.'
  if (/row-level security/.test(m)) return 'No tienes permiso para esta acción.'
  return m
}
const rpc = async (fn, args) => { const { data, error } = await supabase.rpc(fn, args); if (error) throw error; return data }
// El enlace de los correos (#go/rrhh/seleccion/solicitudes?id=N) abre la ficha una sola vez por carga de página
let deepLinkUsado = false
const tomarIdDeepLink = () => {
  if (deepLinkUsado) return null
  deepLinkUsado = true
  const id = deepLink?.app === 'rrhh' && deepLink?.modulo === 'seleccion' ? Number(deepLink?.params?.id) : NaN
  return Number.isFinite(id) && id > 0 ? id : null
}
const JORNADA_PERFIL = { ordinaria: 'completa', art22: 'art22', parcial: 'parcial' }
const reqDe = det => det.req.map(r => ({ tipo: r.tipo, descripcion: r.descripcion, exigencia: r.exigencia }))
const compDe = det => det.comp.map(c => ({ competencia: c.competencia }))
const rentaTxt = s => {
  const t = s.renta_tipo === 'bruta' ? 'bruta' : 'líquida'
  if (s.renta_min != null && s.renta_max != null) return `${fmtCLP(s.renta_min)} a ${fmtCLP(s.renta_max)} ${t}`
  if (s.renta_max != null) return `hasta ${fmtCLP(s.renta_max)} ${t}`
  if (s.renta_min != null) return `desde ${fmtCLP(s.renta_min)} ${t}`
  return 'Sin definir'
}

function plazo(s) {
  if (!s.fecha_limite || TERMINALES.includes(s.estado)) return null
  const d = diasEntre(hoyCL(), s.fecha_limite)
  if (d == null) return null
  return { d, c: d < 0 ? ROJO : d <= 7 ? AMBAR : VERDE, l: d < 0 ? `vencida hace ${pl(-d, 'día')}` : d === 0 ? 'vence hoy' : `quedan ${pl(d, 'día')}` }
}

// Lo mismo que exige fn_rrhh_sel_enviar, para avisar antes de enviar
function faltantes(f) {
  const x = []
  if (!txt(f.cargo_nombre)) x.push('cargo')
  if (!f.motivo) x.push('motivo')
  if (f.motivo === 'reemplazo' && !f.reemplazo_cod && !txt(f.reemplazo_nombre)) x.push('persona a reemplazar')
  if (!f.fecha_limite) x.push('fecha límite')
  else if (f.fecha_limite < hoyCL()) x.push('una fecha límite que no haya pasado')
  if (!f.tipo_contrato) x.push('tipo de contrato')
  if (f.tipo_contrato === 'plazo_fijo' && !num(f.duracion_meses)) x.push('duración del plazo fijo')
  if (!f.jornada) x.push('jornada')
  if (!txt(f.justificacion)) x.push('por qué se necesita el cargo')
  if (!f.perfil_id && !txt(f.descripcion)) x.push('perfil de cargo o descripción de funciones')
  if (num(f.renta_min) != null && num(f.renta_max) != null && num(f.renta_min) > num(f.renta_max)) x.push('un rango de renta válido (mínimo bajo el máximo)')
  return x
}

function payloadDe(f) {
  const p = {}
  for (const k of CAMPOS) {
    let v = f[k]
    if (NUMS.includes(k)) v = num(v)
    else if (k === 'requisitos') v = (Array.isArray(v) ? v : []).filter(r => txt(r.descripcion)).map(r => ({ tipo: TIPO_REQ[r.tipo] ? r.tipo : 'otro', descripcion: r.descripcion.trim(), exigencia: r.exigencia === 'excluyente' ? 'excluyente' : 'deseable' }))
    else if (k === 'competencias') v = (Array.isArray(v) ? v : []).filter(c => txt(c.competencia)).map(c => ({ competencia: c.competencia.trim() }))
    else if (k === 'confidencial') v = !!v
    else if (typeof v === 'string') v = txt(v)
    else if (v === undefined) v = null
    p[k] = v
  }
  if (p.vacantes == null) p.vacantes = 1
  if (p.candidatos_presentar == null) p.candidatos_presentar = 3
  if (!p.prioridad) p.prioridad = 'media'
  if (!p.fuente) p.fuente = 'ambas'
  if (p.tipo_contrato !== 'plazo_fijo') p.duracion_meses = null
  if (p.motivo !== 'reemplazo') { p.reemplazo_cod = null; p.reemplazo_nombre = null }
  if (p.jornada === 'art22') p.horas_semanales = null
  return p
}

// Lo que la Gerencia debe saber antes de autorizar
function impactoDe(s, ix) {
  const out = []
  const vac = Number(s.vacantes_autorizadas ?? s.vacantes ?? 1)
  const cargo = s.cargo_id ? ix.cargoPorId[s.cargo_id] : null
  if (!s.cargo_id) out.push({ n: 'alerta', t: 'El cargo no existe en el organigrama: autorizar la búsqueda crea un cargo nuevo.' })
  else if (cargo && ['propuesto', 'por_crear'].includes(cargo.estado)) out.push({ n: 'alerta', t: `En el organigrama el cargo está ${ESTADO_CARGO[cargo.estado]}: no tiene plazas aprobadas.` })
  else {
    const dt = ix.dotPorCargo[s.cargo_id]
    if (dt) {
      const plazas = dt.plazas_aprobadas || 0, tit = dt.n_titulares || 0, libres = Math.max(plazas - tit, 0)
      if (s.motivo === 'reemplazo') out.push({ n: 'info', t: `Reemplazo: no cambia la dotación (${tit} de ${pl(plazas, 'plaza aprobada', 'plazas aprobadas')} ocupadas).` })
      else if (vac > libres) out.push({ n: 'alerta', t: `Pide ${pl(vac, 'vacante')} y el cargo tiene ${pl(libres, 'plaza libre', 'plazas libres')} (${tit} de ${plazas} ocupadas): sube la dotación aprobada en ${vac - libres}.` })
      else out.push({ n: 'ok', t: `Dentro de la dotación aprobada: ${pl(libres, 'plaza libre', 'plazas libres')} (${tit} de ${plazas} ocupadas).` })
    }
  }
  const pf = s.perfil_id ? ix.perfilPorId[s.perfil_id] : null
  if (!s.perfil_id) out.push({ n: 'alerta', t: 'Sin perfil de cargo: la búsqueda se hará solo con la descripción del área.' })
  else if (pf && pf.estado !== 'vigente') out.push({ n: 'info', t: `El perfil ${pf.codigo} está ${pf.estado === 'borrador' ? 'en borrador (aún no aprobado)' : pf.estado}.` })
  const renta = s.renta_max_autorizada ?? s.renta_max
  if (renta != null) out.push({ n: 'info', t: `Costo referencial: ${fmtCLP(Number(renta) * vac)} al mes (renta ${s.renta_tipo === 'bruta' ? 'bruta' : 'líquida'} máxima × ${pl(vac, 'vacante')}, sin aportes del empleador).` })
  else out.push({ n: 'alerta', t: 'Sin rango de renta: conviene fijar la renta máxima al autorizar.' })
  const d = s.fecha_limite ? diasEntre(hoyCL(), s.fecha_limite) : null
  if (d != null && d >= 0 && d < 15 && !TERMINALES.includes(s.estado)) out.push({ n: 'alerta', t: `Plazo corto: ${pl(d, 'día')} para presentar candidatos.` })
  if (s.jornada === 'art22') out.push({ n: 'info', t: 'Excluida del control de jornada (art. 22): debe justificarse por la naturaleza del cargo.' })
  else if (Number(s.horas_semanales) > 42) out.push({ n: 'alerta', t: `${s.horas_semanales} horas semanales superan la jornada legal de 42 horas.` })
  if (s.motivo === 'reemplazo') {
    const e = s.reemplazo_cod ? ix.empPorCod[s.reemplazo_cod] : null
    const nom = e?.nombre || s.reemplazo_nombre
    if (nom) out.push({ n: 'info', t: e && e.activo === false ? `Reemplaza a ${nom}, que egresó el ${fFecha(e.fecha_egreso)}.` : `Reemplaza a ${nom}${e?.activo ? ', que sigue activo' : ''}.` })
  }
  if (s.confidencial) out.push({ n: 'info', t: `Búsqueda confidencial${txt(s.condicion_previa) ? `. Antes de publicar: ${s.condicion_previa}` : ''}.` })
  return out
}
const COLOR_IMP = { alerta: AMBAR, info: '#175CD3', ok: VERDE }

// Qué le toca hacer a quien mira, en cada solicitud
function pendienteDe(s, cs, cu, gestor, aprobador) {
  const yo = cu?.id
  const sol = s.solicitante_id === yo
  const area = sol || s.entrevistador_id === yo
  const condPend = !!txt(s.condicion_previa) && !s.condicion_cumplida_at
  if (aprobador && s.estado === 'por_autorizar') return 'Autorizar'
  if (sol && s.estado === 'borrador') return 'Completar y enviar'
  if (sol && s.estado === 'observada') return 'Corregir y reenviar'
  if ((sol || aprobador) && s.estado === 'autorizada' && condPend) return 'Confirmar condición previa'
  if (gestor && s.estado === 'autorizada') return condPend ? 'Esperar condición previa' : 'Iniciar búsqueda'
  const porRevisar = cs.filter(c => ['presentado', 'entrevista_area'].includes(c.etapa)).length
  if (area && porRevisar && ['en_busqueda', 'en_evaluacion'].includes(s.estado)) return `Decidir sobre ${pl(porRevisar, 'candidato')}`
  if (gestor && s.estado === 'en_busqueda') return 'Buscar y presentar candidatos'
  if (gestor && s.estado === 'en_evaluacion') {
    const of = cs.filter(c => c.etapa === 'oferta').length
    return of ? `Ofertar a ${pl(of, 'seleccionado')}` : 'Esperar decisión del área'
  }
  return ''
}

// ─── Carga e índices ─────────────────────────────────────────────────────────
async function cargarBase() {
  const hace180 = masDias(hoyCL(), -180)
  const [s, c, u, cg, dot, lk, pf, su, em, ap] = await Promise.all([
    supabase.from('rrhh_sel_solicitudes').select('*').order('created_at', { ascending: false }).limit(2000),
    supabase.from('rrhh_sel_candidatos').select('id,solicitud_id,etapa,presentado_at,decision_area').limit(20000),
    supabase.from('usuarios').select('id,nombre,correo,rol,activo,cod_contaline'),
    supabase.from('org_cargos').select('id,nombre,area,sucursal_id,estado,rol_codigo,cuenta_dotacion').eq('activo', true).order('nombre'),
    supabase.from('v_org_dotacion').select('cargo_id,plazas_aprobadas,n_titulares,brecha').limit(5000),
    supabase.from('org_cargo_perfil').select('cargo_id,perfil_id,es_principal').eq('activo', true).limit(5000),
    supabase.from('org_perfiles').select('id,codigo,nombre,estado,proposito,rol_codigo,jornada,turno').eq('activo', true).order('nombre'),
    supabase.from('sucursales').select('id,nombre,orden').order('orden'),
    supabase.from('rrhh_empleados').select('cod_contaline,nombre,cargo,sucursal_id,activo,fecha_egreso').is('fusionada_en', null)
      .or(`activo.eq.true,fecha_egreso.gte.${hace180}`).order('nombre').limit(3000),
    supabase.from('rrhh_sel_responsables').select('usuario_id,funcion').eq('activo', true),
  ])
  if (s.error) { if (esFaltaTabla(s.error)) return { falta: true }; throw s.error }
  if (c.error) throw c.error
  const ok = r => (r.error ? [] : r.data || [])   // catálogos de apoyo: si alguno falla, el módulo igual funciona
  return {
    sols: s.data || [], cands: c.data || [], usuarios: ok(u), cargos: ok(cg), dot: ok(dot), links: ok(lk), perfiles: ok(pf),
    sucs: ok(su), emps: ok(em), responsables: ok(ap),
  }
}

function indexar(d) {
  const candsDe = {}
  for (const c of d.cands) (candsDe[c.solicitud_id] = candsDe[c.solicitud_id] || []).push(c)
  const perfilDeCargo = {}
  for (const l of d.links) if (l.es_principal || perfilDeCargo[l.cargo_id] == null) perfilDeCargo[l.cargo_id] = l.perfil_id
  const usrPorId = Object.fromEntries(d.usuarios.map(u => [u.id, u]))
  return {
    candsDe, perfilDeCargo, usrPorId,
    cargoPorId: Object.fromEntries(d.cargos.map(c => [c.id, c])),
    dotPorCargo: Object.fromEntries(d.dot.map(x => [x.cargo_id, x])),
    perfilPorId: Object.fromEntries(d.perfiles.map(p => [p.id, p])),
    sucPorId: Object.fromEntries(d.sucs.map(s => [s.id, s.nombre])),
    empPorCod: Object.fromEntries(d.emps.map(e => [e.cod_contaline, e])),
    autorizan: d.responsables.filter(r => r.funcion === 'autoriza').map(r => usrPorId[r.usuario_id]?.nombre || r.usuario_id),
    nombre: id => (id ? (usrPorId[id]?.nombre || id) : '—'),
  }
}

function resumen(s, ix, cu, gestor, aprobador) {
  const cs = ix.candsDe[s.id] || []
  const p = plazo(s)
  return {
    ...s,
    creada: diaCL(s.created_at),
    sucTxt: ix.sucPorId[s.sucursal_id] || s.sucursal_id || '—',
    solicitanteTxt: ix.nombre(s.solicitante_id),
    responsableTxt: s.responsable_gp_id ? ix.nombre(s.responsable_gp_id) : '',
    motivoTxt: MOTIVOS[s.motivo] || '',
    vacantesTxt: s.vacantes_autorizadas != null && s.vacantes_autorizadas !== s.vacantes ? `${s.vacantes_autorizadas} de ${s.vacantes}` : String(s.vacantes),
    nCand: cs.length,
    nPres: cs.filter(c => c.presentado_at).length,
    nContr: cs.filter(c => c.etapa === 'contratado').length,
    dias: p?.d ?? null, plazoC: p?.c, plazoL: p?.l || '',
    autorizadaDia: s.resuelta_at && ABIERTAS.concat(['cerrada', 'desierta']).includes(s.estado) ? diaCL(s.resuelta_at) : null,
    diasBusqueda: s.busqueda_inicio ? diasEntre(diaCL(s.busqueda_inicio), hoyCL()) : null,
    accion: pendienteDe(s, cs, cu, gestor, aprobador),
  }
}

function kpisDe(sols) {
  const hoy = hoyCL(), anio = hoy.slice(0, 4)
  const cubiertas = sols.filter(s => s.estado === 'cerrada' && String(diaCL(s.cerrada_at) || '').startsWith(anio))
  const tiempos = cubiertas.map(s => diasEntre(diaCL(s.enviada_at || s.created_at), diaCL(s.cerrada_at))).filter(x => x != null)
  return {
    porAutorizar: sols.filter(s => s.estado === 'por_autorizar').length,
    porIniciar: sols.filter(s => s.estado === 'autorizada').length,
    enCurso: sols.filter(s => ['en_busqueda', 'en_evaluacion'].includes(s.estado)).length,
    vencidas: sols.filter(s => ABIERTAS.includes(s.estado) && s.fecha_limite && s.fecha_limite < hoy).length,
    cubiertas: cubiertas.length,
    tiempoMedio: tiempos.length ? Math.round(tiempos.reduce((a, b) => a + b, 0) / tiempos.length) : null,
  }
}

// Funciones, requisitos y competencias del perfil (para mostrarlo y precargar la solicitud)
function usePerfilDetalle(perfilId) {
  const [det, setDet] = useState(null)
  useEffect(() => {
    if (!perfilId) { setDet(null); return undefined }
    let cancel = false
    setDet(null)
    Promise.all([
      supabase.from('org_perfil_funciones').select('descripcion,criticidad,orden').eq('perfil_id', perfilId).eq('activo', true).order('orden'),
      supabase.from('org_perfil_requisitos').select('tipo,descripcion,exigencia,orden').eq('perfil_id', perfilId).eq('activo', true).order('orden'),
      supabase.from('org_perfil_competencias').select('competencia,orden').eq('perfil_id', perfilId).eq('activo', true).order('orden'),
    ]).then(([f, r, c]) => { if (!cancel) setDet({ id: perfilId, fun: f.data || [], req: r.data || [], comp: c.data || [] }) },
      () => { if (!cancel) setDet({ id: perfilId, fun: [], req: [], comp: [] }) })
    return () => { cancel = true }
  }, [perfilId])
  return det
}

// ─── Estilos (mismos tokens que Perfiles de cargo y el Maestro de dotación) ──
const card = { background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 10 }
const inp = { padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 12.5, background: '#fff', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box' }
const btn = { padding: '7px 13px', borderRadius: 7, border: '1px solid var(--border)', background: '#fff', color: NAVY, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }
const btnP = { ...btn, background: NAVY, color: '#fff', border: `1px solid ${NAVY}` }
const btnV = { ...btn, background: VERDE, color: '#fff', border: `1px solid ${VERDE}` }
const btnR = { ...btn, color: ROJO, border: '1px solid #FECDCA' }
const lnk = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--accent)', fontSize: 'inherit', fontWeight: 600, textDecoration: 'underline', fontFamily: 'inherit' }
const th = { textAlign: 'left', padding: '7px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', background: 'var(--bg-card)' }
const td = { padding: '6px 10px', fontSize: 12.5, borderBottom: '1px solid var(--border)', verticalAlign: 'top' }
const chip = c => ({ display: 'inline-block', fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 4, background: `${c}18`, color: c, whiteSpace: 'nowrap' })
const lbl = { display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }
const secT = { fontSize: 10.5, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(230px,1fr))', gap: 12, padding: '12px 14px' }
const area3 = { ...inp, width: '100%', resize: 'vertical', minHeight: 64 }

function Kpi({ l, v, s, c }) {
  return (
    <div style={{ ...card, padding: '10px 14px', minWidth: 0 }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{l}</div>
      <div style={{ fontSize: 21, fontWeight: 800, color: c || 'var(--text)', lineHeight: 1.25 }}>{v}</div>
      {s && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{s}</div>}
    </div>
  )
}

function Seccion({ titulo, nota, extra, children, borde }) {
  return (
    <div style={{ ...card, marginBottom: 12, overflow: 'hidden', ...(borde ? { borderLeft: `4px solid ${borde}` } : {}) }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13.5, fontWeight: 700 }}>{titulo}</div>
        {nota && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{nota}</div>}
        {extra && <div style={{ marginLeft: 'auto' }}>{extra}</div>}
      </div>
      {children}
    </div>
  )
}

function Fila({ l, v }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '170px 1fr', gap: 10, padding: '5px 14px', fontSize: 12.5, borderBottom: '1px solid var(--border)' }}>
      <span style={{ color: 'var(--text-muted)' }}>{l}</span>
      <span style={{ fontWeight: 600, whiteSpace: 'pre-wrap', minWidth: 0 }}>{v ?? '—'}</span>
    </div>
  )
}

function Campo({ l, req, ayuda, full, children }) {
  return (
    <label style={{ display: 'block', minWidth: 0, gridColumn: full ? '1 / -1' : undefined }}>
      <span style={lbl}>{l}{req && <span style={{ color: ROJO }}> *</span>}</span>
      {children}
      {ayuda && <span style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>{ayuda}</span>}
    </label>
  )
}

const Vacio = ({ t }) => <div style={{ padding: '12px 14px', fontSize: 12.5, color: 'var(--text-muted)' }}>{t}</div>

function Aviso({ c, children, extra }) {
  return (
    <div style={{ ...card, padding: '9px 14px', marginBottom: 10, fontSize: 12.5, color: c, background: `${c}0D`, border: `1px solid ${c}40`, display: 'flex', gap: 10, alignItems: 'center' }}>
      <span style={{ flex: 1 }}>{children}</span>{extra}
    </div>
  )
}

function Modal({ titulo, onCerrar, children }) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onCerrar() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onCerrar])
  return (
    <div role="dialog" aria-modal="true" aria-label={titulo} onMouseDown={e => { if (e.target === e.currentTarget) onCerrar() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div style={{ ...card, width: '100%', maxWidth: 540, maxHeight: '88vh', overflowY: 'auto', padding: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 10 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: NAVY }}>{titulo}</div>
          <button onClick={onCerrar} aria-label="Cerrar" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: 'var(--text-muted)' }}>✕</button>
        </div>
        {children}
      </div>
    </div>
  )
}

function Pasos({ estado }) {
  const actual = PASO_DE[estado] ?? 0
  const cubierta = estado === 'cerrada'
  const cortada = ['rechazada', 'desierta'].includes(estado)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }} aria-label={`Etapa: ${est(estado).l}`}>
      {PASOS.map((p, i) => {
        const hecho = cubierta || actual > i
        const aqui = !cubierta && actual === i
        const c = aqui ? (cortada ? est(estado).c : NAVY) : hecho ? VERDE : 'var(--text-muted)'
        return (
          <div key={p} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {i > 0 && <span style={{ width: 18, height: 1, background: 'var(--border)' }} />}
            <span style={{ width: 20, height: 20, borderRadius: 100, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 10.5, fontWeight: 800,
              background: hecho ? VERDE : aqui ? c : 'transparent', color: hecho || aqui ? '#fff' : 'var(--text-muted)', border: `1.5px solid ${hecho ? VERDE : c}` }}>
              {hecho ? '✓' : i + 1}
            </span>
            <span style={{ fontSize: 12, fontWeight: aqui ? 700 : 500, color: aqui ? c : hecho ? 'var(--text)' : 'var(--text-muted)' }}>{p}</span>
          </div>
        )
      })}
      {estado === 'cancelada' && <span style={{ ...chip(est(estado).c), marginLeft: 8 }}>Cancelada</span>}
    </div>
  )
}

function Impacto({ items }) {
  if (!items.length) return null
  return (
    <div style={{ display: 'grid', gap: 5 }}>
      {items.map((x, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, fontSize: 12.5, lineHeight: 1.45 }}>
          <span style={{ width: 8, height: 8, borderRadius: 100, background: COLOR_IMP[x.n], marginTop: 5, flexShrink: 0 }} />
          <span>{x.t}</span>
        </div>
      ))}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// PANTALLA PRINCIPAL
// ═══════════════════════════════════════════════════════════════════════════
export function SeleccionApp({ cu, sub, onSub, gestor = false, aprobador = false, puedeVerPerfiles = false, onPendientes }) {
  const [d, setD] = useState(null)
  const [error, setError] = useState(null)
  const [msg, setMsg] = useState(null)
  const [vista, setVista] = useState(VISTAS.includes(sub) ? sub : 'solicitudes')
  const [selId, setSelId] = useState(null)
  const [editando, setEditando] = useState(null)

  useEffect(() => { const id = tomarIdDeepLink(); if (id) setSelId(id) }, [])
  useEffect(() => { if (VISTAS.includes(sub) && sub !== vista) { setVista(sub); setSelId(null); setEditando(null) } }, [sub]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onSub?.(vista) }, [vista]) // eslint-disable-line react-hooks/exhaustive-deps

  const refrescarPendientes = useCallback(() => {
    if (!onPendientes) return
    supabase.rpc('fn_rrhh_sel_pendientes').then(r => { if (!r.error) onPendientes(r.data) }, () => {})
  }, [onPendientes])

  const cargar = useCallback(async () => {
    setError(null)
    try { setD(await cargarBase()) } catch (e) {
      setError(errTxt(e))
      setD(x => x || { sols: [], cands: [], usuarios: [], cargos: [], dot: [], links: [], perfiles: [], sucs: [], emps: [], responsables: [] })
    }
  }, [])
  useEffect(() => { cargar() }, [cargar])

  // Ejecuta una acción, recarga y avisa. Devuelve el error (texto) o null.
  const ejecutar = useCallback(async (fn, ok) => {
    setMsg(null)
    try {
      await fn()
      await cargar()
      refrescarPendientes()
      if (ok) setMsg({ tipo: 'ok', t: ok })
      return null
    } catch (e) {
      const m = errTxt(e)
      setMsg({ tipo: 'error', t: m })
      return m
    }
  }, [cargar, refrescarPendientes])

  const onResolver = useCallback((s, dec, o) => ejecutar(() => rpc('fn_rrhh_sel_resolver', {
    p_id: s.id, p_decision: dec, p_comentario: txt(o.comentario),
    p_vacantes: dec === 'autorizar' ? o.vacantes : null, p_renta_max: dec === 'autorizar' ? o.renta : null,
  }), {
    autorizar: `${s.folio} autorizada: Gestión de Personas recibe el aviso para iniciar la búsqueda.`,
    observar: `${s.folio} devuelta al área con tus observaciones.`,
    rechazar: `${s.folio} rechazada.`,
  }[dec]), [ejecutar])

  const ix = useMemo(() => (d && !d.falta ? indexar(d) : null), [d])
  const filas = useMemo(() => (ix ? d.sols.map(s => resumen(s, ix, cu, gestor, aprobador)) : []), [d, ix, cu, gestor, aprobador])
  const kpi = useMemo(() => (ix ? kpisDe(d.sols) : null), [d, ix])

  async function guardado(id, texto, tipo = 'ok') {
    setEditando(null)
    await cargar()
    refrescarPendientes()
    setVista('solicitudes')
    setSelId(id)
    setMsg({ tipo, t: texto })
  }
  const abrir = id => { setEditando(null); setSelId(id); try { window.scrollTo({ top: 0 }) } catch { /* sin ventana */ } }
  const irVista = v => { setSelId(null); setEditando(null); setVista(v) }

  if (!d) return <div style={{ padding: 60, textAlign: 'center', color: 'var(--text-muted)' }}>Cargando selección de personal…</div>
  if (d.falta) return <Aviso c={AMBAR}>La base aún no tiene las tablas de Selección de personal. Falta aplicar el SQL 2026-12-09_rrhh_seleccion.</Aviso>

  let cuerpo
  if (editando) {
    cuerpo = <Formulario key={`e-${editando.id}`} sol={editando} d={d} ix={ix} cu={cu} gestor={gestor} onCancelar={() => setEditando(null)} onGuardado={guardado} />
  } else if (selId != null) {
    cuerpo = <Ficha key={selId} id={selId} d={d} ix={ix} cu={cu} gestor={gestor} aprobador={aprobador} puedeVerPerfiles={puedeVerPerfiles}
      onVolver={() => setSelId(null)} onEditar={s => setEditando(s)} ejecutar={ejecutar} onResolver={onResolver} />
  } else if (vista === 'nueva') {
    cuerpo = <Formulario key="nueva" sol={null} d={d} ix={ix} cu={cu} gestor={gestor} onCancelar={() => irVista('solicitudes')} onGuardado={guardado} />
  } else if (vista === 'autorizar' && aprobador) {
    cuerpo = <BandejaAutorizar filas={filas} ix={ix} onAbrir={abrir} onResolver={onResolver} />
  } else if (vista === 'busquedas' && gestor) {
    cuerpo = <Busquedas filas={filas} onAbrir={abrir} />
  } else {
    cuerpo = <Lista filas={filas} kpi={kpi} gestor={gestor} aprobador={aprobador} onAbrir={abrir} onNueva={() => irVista('nueva')} />
  }

  const tabs = [
    { k: 'solicitudes', l: gestor || aprobador ? 'Solicitudes' : 'Mis solicitudes' },
    ...(aprobador ? [{ k: 'autorizar', l: 'Por autorizar', n: kpi?.porAutorizar }] : []),
    ...(gestor ? [{ k: 'busquedas', l: 'Búsquedas en curso', n: kpi?.porIniciar }] : []),
  ]

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 700, color: NAVY }}>Selección de personal</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>El área pide la búsqueda, la Gerencia General la autoriza, Gestión de Personas busca y el área elige.</div>
        </div>
        <div style={{ display: 'flex', gap: 2, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 9, padding: 3, marginLeft: 'auto' }}>
          {tabs.map(t => {
            const on = vista === t.k && selId == null && !editando
            return (
              <button key={t.k} onClick={() => irVista(t.k)} aria-pressed={on}
                style={{ padding: '6px 13px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 600, fontFamily: 'inherit',
                  background: on ? 'var(--bg-app)' : 'transparent', color: on ? 'var(--text)' : 'var(--text-muted)', boxShadow: on ? 'inset 0 0 0 1px var(--border)' : 'none' }}>
                {t.l}{t.n ? <span style={{ ...chip(AMBAR), marginLeft: 6 }}>{t.n}</span> : null}
              </button>
            )
          })}
        </div>
        <button onClick={() => irVista('nueva')} style={btnP}>Nueva solicitud</button>
      </div>
      {error && <Aviso c={ROJO}>No se pudo cargar todo: {error}</Aviso>}
      {msg && (
        <Aviso c={msg.tipo === 'error' ? ROJO : VERDE}
          extra={<button onClick={() => setMsg(null)} aria-label="Cerrar aviso" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}>✕</button>}>
          {msg.t}
        </Aviso>
      )}
      {cuerpo}
    </div>
  )
}

// ─── Lista de solicitudes ────────────────────────────────────────────────────
function Lista({ filas, kpi, gestor, aprobador, onAbrir, onNueva }) {
  const [todas, setTodas] = useState(false)
  const visibles = useMemo(() => (todas ? filas : filas.filter(f => !TERMINALES.includes(f.estado))), [filas, todas])
  const cols = useMemo(() => [
    { key: 'folio', label: 'Folio', width: 118, render: r => <strong>{r.folio}</strong> },
    { key: 'creada', label: 'Creada', width: 95, fecha: true },
    { key: 'cargo_nombre', label: 'Cargo', width: 220, value: r => r.cargo_nombre || '' },
    { key: 'sucTxt', label: 'Sucursal', width: 120 },
    ...(gestor || aprobador ? [{ key: 'solicitanteTxt', label: 'Solicita', width: 150 }] : []),
    { key: 'motivoTxt', label: 'Motivo', width: 140 },
    { key: 'vacantesTxt', label: 'Vacantes', width: 80, align: 'right' },
    { key: 'estado', label: 'Estado', width: 165, value: r => est(r.estado).l, render: r => <span style={chip(est(r.estado).c)}>{est(r.estado).l}</span> },
    { key: 'prioridad', label: 'Prioridad', width: 85, value: r => PRIORIDAD[r.prioridad]?.l || '', render: r => <span style={chip(PRIORIDAD[r.prioridad]?.c || '#6E6E73')}>{PRIORIDAD[r.prioridad]?.l || '—'}</span> },
    { key: 'fecha_limite', label: 'Fecha límite', width: 100, fecha: true },
    { key: 'dias', label: 'Plazo', width: 145, value: r => r.dias ?? '', render: r => (r.plazoL ? <strong style={{ color: r.plazoC }}>{r.plazoL}</strong> : <span style={{ color: 'var(--text-muted)' }}>—</span>) },
    { key: 'nPres', label: gestor || aprobador ? 'Presentados' : 'Candidatos', width: 95, align: 'right' },
    { key: 'nContr', label: 'Contratados', width: 95, align: 'right' },
    { key: 'accion', label: 'Tu acción', width: 215, render: r => (r.accion ? <strong style={{ color: AMBAR }}>{r.accion}</strong> : <span style={{ color: 'var(--text-muted)' }}>—</span>) },
  ], [gestor, aprobador])

  if (!filas.length) return (
    <Seccion titulo="Solicitudes de búsqueda">
      <div style={{ padding: '14px', fontSize: 13, lineHeight: 1.55 }}>
        Aún no hay solicitudes. Para pedir a alguien nuevo, crea una solicitud con el cargo, el perfil, cuántas vacantes, cuántos candidatos quieres
        ver y para cuándo. La Gerencia General la autoriza y Gestión de Personas hace la búsqueda.
        <div style={{ marginTop: 10 }}><button onClick={onNueva} style={btnP}>Nueva solicitud</button></div>
      </div>
    </Seccion>
  )
  return (
    <div>
      {kpi && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8, marginBottom: 12 }}>
          <Kpi l="Por autorizar" v={kpi.porAutorizar} c={kpi.porAutorizar ? AMBAR : undefined} s="esperan a la Gerencia General" />
          <Kpi l="Por iniciar" v={kpi.porIniciar} c={kpi.porIniciar ? AMBAR : undefined} s="autorizadas sin búsqueda" />
          <Kpi l="En curso" v={kpi.enCurso} s="en búsqueda o evaluación" />
          <Kpi l="Vencidas" v={kpi.vencidas} c={kpi.vencidas ? ROJO : undefined} s="pasaron su fecha límite" />
          <Kpi l="Cubiertas este año" v={kpi.cubiertas} c={kpi.cubiertas ? VERDE : undefined} />
          <Kpi l="Tiempo de cobertura" v={kpi.tiempoMedio != null ? `${kpi.tiempoMedio} días` : '—'} s="del envío al cierre, promedio" />
        </div>
      )}
      <DataGrid columns={cols} rows={visibles} getRowId={r => r.id} onRowClick={r => onAbrir(r.id)}
        title={gestor || aprobador ? 'Solicitudes de búsqueda' : 'Mis solicitudes de búsqueda'} exportName="seleccion_solicitudes"
        emptyText="No hay solicitudes abiertas."
        toolbar={(
          <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={todas} onChange={e => setTodas(e.target.checked)} /> Incluir cubiertas, rechazadas y canceladas
          </label>
        )} />
    </div>
  )
}

// ─── Bandeja de la Gerencia General ──────────────────────────────────────────
function BandejaAutorizar({ filas, ix, onAbrir, onResolver }) {
  const pend = useMemo(() => filas.filter(f => f.estado === 'por_autorizar')
    .sort((a, b) => ((PRIORIDAD[a.prioridad]?.o ?? 9) - (PRIORIDAD[b.prioridad]?.o ?? 9)) || String(a.fecha_limite || '9').localeCompare(String(b.fecha_limite || '9'))), [filas])
  const recientes = useMemo(() => filas.filter(f => f.resuelta_at).sort((a, b) => String(b.resuelta_at).localeCompare(String(a.resuelta_at))).slice(0, 8), [filas])
  return (
    <div>
      {!pend.length && <Seccion titulo="Por autorizar"><Vacio t="No hay solicitudes esperando tu autorización." /></Seccion>}
      {pend.map(s => <TarjetaAutorizar key={s.id} s={s} ix={ix} onAbrir={onAbrir} onResolver={onResolver} />)}
      {recientes.length > 0 && (
        <Seccion titulo="Resueltas recientemente">
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th}>Folio</th><th style={th}>Cargo</th><th style={th}>Resolución</th><th style={th}>Fecha</th><th style={th}>Comentario</th></tr></thead>
            <tbody>{recientes.map(s => (
              <tr key={s.id} onClick={() => onAbrir(s.id)} style={{ cursor: 'pointer' }}>
                <td style={td}><strong>{s.folio}</strong></td><td style={td}>{s.cargo_nombre}</td>
                <td style={td}><span style={chip(est(s.estado).c)}>{est(s.estado).l}</span></td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{fFecha(diaCL(s.resuelta_at))}</td><td style={td}>{s.resolucion_comentario || '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        </Seccion>
      )}
    </div>
  )
}

function TarjetaAutorizar({ s, ix, onAbrir, onResolver }) {
  const pf = s.perfil_id ? ix.perfilPorId[s.perfil_id] : null
  return (
    <Seccion borde={PRIORIDAD[s.prioridad]?.c || NAVY}
      titulo={`${s.cargo_nombre} · ${s.sucTxt}`}
      nota={`${s.folio}, pedida por ${s.solicitanteTxt} el ${fFecha(diaCL(s.enviada_at))}`}
      extra={<button onClick={() => onAbrir(s.id)} style={{ ...lnk, fontSize: 12 }}>Ver solicitud completa</button>}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(360px,1fr))' }}>
        <div>
          <Fila l="Prioridad" v={<span style={chip(PRIORIDAD[s.prioridad]?.c || '#6E6E73')}>{PRIORIDAD[s.prioridad]?.l || '—'}</span>} />
          <Fila l="Motivo" v={MOTIVOS[s.motivo] || '—'} />
          <Fila l="Vacantes" v={`${s.vacantes}; quiere ver ${pl(s.candidatos_presentar, 'candidato')}`} />
          <Fila l="Fecha límite" v={`${fFecha(s.fecha_limite)}${s.plazoL ? ` (${s.plazoL})` : ''}`} />
          <Fila l="Ingreso deseado" v={fFecha(s.fecha_ingreso)} />
          <Fila l="Contrato" v={`${CONTRATOS[s.tipo_contrato] || '—'}${s.duracion_meses ? ` por ${pl(s.duracion_meses, 'mes', 'meses')}` : ''}`} />
          <Fila l="Jornada" v={`${JORNADAS[s.jornada] || '—'}${s.horas_semanales ? `, ${s.horas_semanales} h semanales` : ''}${s.horario ? `\n${s.horario}` : ''}`} />
          <Fila l="Renta" v={rentaTxt(s)} />
          <Fila l="Perfil de cargo" v={pf ? `${pf.codigo} · ${pf.nombre}` : 'Sin perfil'} />
        </div>
        <div style={{ padding: '10px 14px', borderLeft: '1px solid var(--border)' }}>
          <div style={secT}>Por qué se necesita</div>
          <div style={{ fontSize: 12.5, whiteSpace: 'pre-wrap', marginBottom: 12, lineHeight: 1.5 }}>{s.justificacion || '—'}</div>
          <div style={secT}>Antes de decidir</div>
          <Impacto items={impactoDe(s, ix)} />
        </div>
      </div>
      <div style={{ borderTop: '1px solid var(--border)' }}><Resolver s={s} onResolver={onResolver} /></div>
    </Seccion>
  )
}

function Resolver({ s, onResolver }) {
  const [com, setCom] = useState('')
  const [vac, setVac] = useState(String(s.vacantes))
  const [renta, setRenta] = useState(s.renta_max != null ? String(Math.round(Number(s.renta_max))) : '')
  const [trab, setTrab] = useState(false)
  const [err, setErr] = useState(null)
  async function go(dec) {
    if (dec !== 'autorizar' && !com.trim()) { setErr('Para observar o rechazar escribe el motivo: el área lo recibe por correo.'); return }
    const v = num(vac)
    if (dec === 'autorizar' && (v == null || v < 1 || v > s.vacantes)) { setErr(`Las vacantes autorizadas van de 1 a ${s.vacantes}.`); return }
    setTrab(true); setErr(null)
    const e = await onResolver(s, dec, { comentario: com, vacantes: v, renta: num(renta) })
    setTrab(false)
    if (e) setErr(e)
  }
  return (
    <div style={{ padding: '10px 14px', display: 'grid', gap: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '160px 200px minmax(240px,1fr)', gap: 10, alignItems: 'end' }}>
        <Campo l="Vacantes que autorizas"><input type="number" min={1} max={s.vacantes} value={vac} onChange={e => setVac(e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l={`Renta máxima ${s.renta_tipo === 'bruta' ? 'bruta' : 'líquida'}`}><input type="number" min={0} step={10000} value={renta} onChange={e => setRenta(e.target.value)} placeholder="Sin definir" style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Comentario (obligatorio para observar o rechazar)"><input value={com} onChange={e => setCom(e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
      </div>
      {err && <div style={{ color: ROJO, fontSize: 12.5 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button disabled={trab} onClick={() => go('autorizar')} style={btnV}>Autorizar</button>
        <button disabled={trab} onClick={() => go('observar')} style={btn}>Observar y devolver al área</button>
        <button disabled={trab} onClick={() => go('rechazar')} style={btnR}>Rechazar</button>
      </div>
    </div>
  )
}

// ─── Búsquedas en curso (Gestión de Personas) ───────────────────────────────
function Busquedas({ filas, onAbrir }) {
  const rows = useMemo(() => filas.filter(f => ABIERTAS.includes(f.estado)), [filas])
  const k = {
    porIniciar: rows.filter(r => r.estado === 'autorizada').length,
    enBusq: rows.filter(r => r.estado === 'en_busqueda').length,
    enEval: rows.filter(r => r.estado === 'en_evaluacion').length,
    venc: rows.filter(r => r.dias != null && r.dias < 0).length,
  }
  const cols = useMemo(() => [
    { key: 'folio', label: 'Folio', width: 118, render: r => <strong>{r.folio}</strong> },
    { key: 'cargo_nombre', label: 'Cargo', width: 220, value: r => r.cargo_nombre || '' },
    { key: 'sucTxt', label: 'Sucursal', width: 120 },
    { key: 'estado', label: 'Estado', width: 165, value: r => est(r.estado).l, render: r => <span style={chip(est(r.estado).c)}>{est(r.estado).l}</span> },
    { key: 'prioridad', label: 'Prioridad', width: 85, value: r => PRIORIDAD[r.prioridad]?.l || '', render: r => <span style={chip(PRIORIDAD[r.prioridad]?.c || '#6E6E73')}>{PRIORIDAD[r.prioridad]?.l || '—'}</span> },
    { key: 'solicitanteTxt', label: 'Solicita', width: 150 },
    { key: 'responsableTxt', label: 'Responsable', width: 150 },
    { key: 'autorizadaDia', label: 'Autorizada', width: 95, fecha: true },
    { key: 'diasBusqueda', label: 'Días buscando', width: 105, align: 'right', value: r => r.diasBusqueda ?? '' },
    { key: 'fecha_limite', label: 'Fecha límite', width: 100, fecha: true },
    { key: 'dias', label: 'Plazo', width: 145, value: r => r.dias ?? '', render: r => (r.plazoL ? <strong style={{ color: r.plazoC }}>{r.plazoL}</strong> : '—') },
    { key: 'vacantesTxt', label: 'Vacantes', width: 80, align: 'right' },
    { key: 'nCand', label: 'Candidatos', width: 90, align: 'right' },
    { key: 'nPres', label: 'Presentados', width: 95, align: 'right' },
    { key: 'nContr', label: 'Contratados', width: 95, align: 'right' },
    { key: 'accion', label: 'Siguiente paso', width: 210, render: r => (r.accion ? <strong style={{ color: AMBAR }}>{r.accion}</strong> : '—') },
  ], [])
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8, marginBottom: 12 }}>
        <Kpi l="Por iniciar" v={k.porIniciar} c={k.porIniciar ? AMBAR : undefined} s="autorizadas" />
        <Kpi l="En búsqueda" v={k.enBusq} />
        <Kpi l="En evaluación del área" v={k.enEval} />
        <Kpi l="Vencidas" v={k.venc} c={k.venc ? ROJO : undefined} s="pasaron su fecha límite" />
      </div>
      <DataGrid columns={cols} rows={rows} getRowId={r => r.id} onRowClick={r => onAbrir(r.id)} title="Búsquedas en curso"
        exportName="seleccion_busquedas" emptyText="No hay búsquedas abiertas." />
    </div>
  )
}

// ─── Formulario de solicitud ─────────────────────────────────────────────────
function Formulario({ sol, d, ix, cu, gestor, onCancelar, onGuardado }) {
  const nueva = !sol?.id
  const [f, setF] = useState(() => (sol?.id
    ? { ...sol, requisitos: Array.isArray(sol.requisitos) ? sol.requisitos : [], competencias: Array.isArray(sol.competencias) ? sol.competencias : [] }
    : { solicitante_id: cu?.id, vacantes: 1, candidatos_presentar: 3, prioridad: 'media', fuente: 'ambas', jornada: 'completa', horas_semanales: 42,
        tipo_contrato: 'plazo_fijo', duracion_meses: 3, renta_tipo: 'liquida', requisitos: [], competencias: [], entrevistador_id: cu?.id, confidencial: false }))
  const [cargoNuevo, setCargoNuevo] = useState(!!sol?.id && !sol.cargo_id && !!sol.cargo_nombre)
  const [precargar, setPrecargar] = useState(!sol?.id)   // traer requisitos y competencias del perfil que se elija
  const [trab, setTrab] = useState(false)
  const [err, setErr] = useState(null)
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  const det = usePerfilDetalle(f.perfil_id)

  // Al elegir un perfil, sus requisitos y competencias quedan como punto de partida editable
  useEffect(() => {
    if (!det || !precargar || det.id !== f.perfil_id) return
    setF(x => (x.perfil_id !== det.id ? x : { ...x, requisitos: reqDe(det), competencias: compDe(det) }))
    setPrecargar(false)
  }, [det, precargar, f.perfil_id])

  const cargosPorSuc = useMemo(() => {
    const g = {}
    for (const c of d.cargos) {
      if (c.cuenta_dotacion === false) continue
      const k = ix.sucPorId[c.sucursal_id] || c.sucursal_id || 'Sin sucursal';
      (g[k] = g[k] || []).push(c)
    }
    return Object.entries(g).sort(([a], [b]) => a.localeCompare(b)).map(([suc, cs]) => [suc, cs.sort((a, b) => a.nombre.localeCompare(b.nombre))])
  }, [d.cargos, ix])
  const emps = useMemo(() => [...d.emps].sort((a, b) => ((a.activo === b.activo) ? 0 : a.activo ? -1 : 1) || String(a.nombre).localeCompare(String(b.nombre))), [d.emps])
  const usuarios = useMemo(() => d.usuarios.filter(u => u.activo !== false).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre))), [d.usuarios])
  const falta = faltantes(f)
  const cargo = f.cargo_id ? ix.cargoPorId[f.cargo_id] : null
  const dt = f.cargo_id ? ix.dotPorCargo[f.cargo_id] : null
  const pfCargo = f.cargo_id ? ix.perfilDeCargo[f.cargo_id] : null

  // Otro perfil: requisitos y competencias se vuelven a traer de él, y su jornada y turno quedan sugeridos
  function conPerfil(x, pid) {
    if (pid === x.perfil_id) return x
    const pf = pid ? ix.perfilPorId[pid] : null
    const jor = JORNADA_PERFIL[pf?.jornada]
    return {
      ...x, perfil_id: pid, requisitos: [], competencias: [],
      ...(jor ? { jornada: jor } : {}),
      ...(jor === 'art22' ? { horas_semanales: null } : jor === 'completa' && x.horas_semanales == null ? { horas_semanales: 42 } : {}),
      ...(pf?.turno && !txt(x.horario) ? { horario: pf.turno } : {}),
    }
  }
  function elegirCargo(v) {
    if (v === '__nuevo') { setCargoNuevo(true); setF(x => ({ ...conPerfil(x, null), cargo_id: null, cargo_nombre: '' })); return }
    setCargoNuevo(false)
    const c = ix.cargoPorId[Number(v)]
    if (!c) { setF(x => ({ ...x, cargo_id: null, cargo_nombre: '' })); return }
    const pid = ix.perfilDeCargo[c.id] ?? null
    if (pid !== f.perfil_id) setPrecargar(true)
    setF(x => conPerfil({ ...x, cargo_id: c.id, cargo_nombre: c.nombre, area: c.area || null, sucursal_id: c.sucursal_id || null }, pid))
  }
  function elegirPerfil(v) {
    const pid = num(v)
    if (pid !== f.perfil_id) setPrecargar(true)
    setF(x => conPerfil(x, pid))
  }
  function usarPerfil() {
    if (!det) return
    setF(x => ({ ...x, requisitos: reqDe(det), competencias: compDe(det) }))
  }
  function elegirReemplazo(v) {
    if (v === '__otro') { setF(x => ({ ...x, reemplazo_cod: null, reemplazo_nombre: x.reemplazo_cod ? '' : (x.reemplazo_nombre ?? '') })); return }
    const e = ix.empPorCod[Number(v)]
    setF(x => ({ ...x, reemplazo_cod: e ? e.cod_contaline : null, reemplazo_nombre: e ? e.nombre : null }))
  }

  async function guardar(enviar) {
    setTrab(true); setErr(null)
    try {
      const p = payloadDe(f)
      let id = f.id
      if (id) {
        const { error } = await supabase.from('rrhh_sel_solicitudes').update(p).eq('id', id)
        if (error) throw error
      } else {
        const { data, error } = await supabase.from('rrhh_sel_solicitudes')
          .insert({ ...p, solicitante_id: f.solicitante_id || cu?.id, estado: 'borrador' }).select('id').single()
        if (error) throw error
        id = data.id
        setF(x => ({ ...x, id }))
      }
      if (enviar) {
        try { await rpc('fn_rrhh_sel_enviar', { p_id: id }) } catch (e) { await onGuardado(id, `Quedó guardada como borrador, pero no se envió: ${errTxt(e)}`, 'error'); return }
      }
      await onGuardado(id, enviar ? 'Solicitud enviada a la Gerencia General para su autorización.' : 'Borrador guardado. Puedes completarlo y enviarlo cuando quieras.')
    } catch (e) { setErr(errTxt(e)) } finally { setTrab(false) }
  }

  const valCargo = cargoNuevo ? '__nuevo' : (f.cargo_id ? String(f.cargo_id) : '')
  const reemplazoOtro = f.motivo === 'reemplazo' && !f.reemplazo_cod && f.reemplazo_nombre != null
  return (
    <div>
      <div style={{ ...card, padding: '10px 14px', marginBottom: 12, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={onCancelar} style={{ ...btn, padding: '5px 10px' }}>← Volver</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 800, color: NAVY }}>{nueva ? 'Nueva solicitud de búsqueda' : `Editar ${sol.folio}`}</div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {sol?.estado === 'observada'
              ? `Observada por la Gerencia General: ${sol.resolucion_comentario || 'sin comentario'}. Corrígela y vuelve a enviarla.`
              : 'Todo lo que escribas aquí es lo que la Gerencia General revisa para autorizar y lo que Gestión de Personas usa para buscar.'}
          </div>
        </div>
      </div>

      <Seccion titulo="Cargo y perfil">
        <div style={grid}>
          {gestor && nueva && (
            <Campo l="Solicitante" ayuda="Gestión de Personas puede registrar la solicitud a nombre de un área.">
              <select value={f.solicitante_id || ''} onChange={e => set('solicitante_id', e.target.value)} style={{ ...inp, width: '100%' }}>
                {usuarios.map(u => <option key={u.id} value={u.id}>{u.nombre}</option>)}
              </select>
            </Campo>
          )}
          <Campo l="Cargo del organigrama" req>
            <select value={valCargo} onChange={e => elegirCargo(e.target.value)} style={{ ...inp, width: '100%' }}>
              <option value="">Elegir cargo…</option>
              {cargosPorSuc.map(([suc, cs]) => (
                <optgroup key={suc} label={suc}>
                  {cs.map(c => <option key={c.id} value={c.id}>{c.nombre} ({ESTADO_CARGO[c.estado] || c.estado})</option>)}
                </optgroup>
              ))}
              <option value="__nuevo">Cargo nuevo, no está en el organigrama</option>
            </select>
          </Campo>
          {cargoNuevo && <>
            <Campo l="Nombre del cargo nuevo" req><input value={f.cargo_nombre || ''} onChange={e => set('cargo_nombre', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
            <Campo l="Área"><input value={f.area || ''} onChange={e => set('area', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
            <Campo l="Sucursal">
              <select value={f.sucursal_id || ''} onChange={e => set('sucursal_id', e.target.value || null)} style={{ ...inp, width: '100%' }}>
                <option value="">Elegir…</option>
                {d.sucs.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </Campo>
          </>}
          <Campo l="Perfil de cargo" ayuda={f.perfil_id && pfCargo && f.perfil_id !== pfCargo ? 'Distinto al perfil que el organigrama asocia a este cargo.' : (f.perfil_id ? null : 'Sin perfil: describe las funciones más abajo.')}>
            <select value={f.perfil_id ? String(f.perfil_id) : ''} onChange={e => elegirPerfil(e.target.value)} style={{ ...inp, width: '100%' }}>
              <option value="">Sin perfil de cargo</option>
              {d.perfiles.map(p => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}{p.estado !== 'vigente' ? ' (borrador)' : ''}</option>)}
            </select>
          </Campo>
        </div>
        {cargo && (
          <div style={{ padding: '0 14px 12px', fontSize: 12, color: 'var(--text-muted)' }}>
            {[cargo.area, ix.sucPorId[cargo.sucursal_id], `cargo ${ESTADO_CARGO[cargo.estado] || cargo.estado}`].filter(Boolean).join(' · ')}
            {dt && ` · ${dt.n_titulares || 0} de ${pl(dt.plazas_aprobadas || 0, 'plaza aprobada', 'plazas aprobadas')} ocupadas`}
          </div>
        )}
        {f.perfil_id && <PerfilResumen det={det} perfil={ix.perfilPorId[f.perfil_id]} />}
      </Seccion>

      <Seccion titulo="Motivo y vacantes">
        <div style={grid}>
          <Campo l="Motivo" req>
            <select value={f.motivo || ''} onChange={e => set('motivo', e.target.value || null)} style={{ ...inp, width: '100%' }}>
              <option value="">Elegir…</option>
              {Object.entries(MOTIVOS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Campo>
          {f.motivo === 'reemplazo' && (
            <Campo l="Persona a reemplazar" req>
              <select value={f.reemplazo_cod ? String(f.reemplazo_cod) : (reemplazoOtro ? '__otro' : '')} onChange={e => elegirReemplazo(e.target.value)} style={{ ...inp, width: '100%' }}>
                <option value="">Elegir…</option>
                {emps.map(e => <option key={e.cod_contaline} value={e.cod_contaline}>{e.nombre}{e.cargo ? ` · ${e.cargo}` : ''}{e.activo === false ? ` (egresó ${fFecha(e.fecha_egreso)})` : ''}</option>)}
                <option value="__otro">Otra persona (escribir)</option>
              </select>
            </Campo>
          )}
          {reemplazoOtro && (
            <Campo l="Nombre de la persona a reemplazar" req><input value={f.reemplazo_nombre || ''} onChange={e => set('reemplazo_nombre', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
          )}
          <Campo l="Vacantes" req><input type="number" min={1} max={50} value={f.vacantes ?? ''} onChange={e => set('vacantes', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="Candidatos que quieres ver" req ayuda="Cuántos finalistas te presenta Gestión de Personas.">
            <input type="number" min={1} max={30} value={f.candidatos_presentar ?? ''} onChange={e => set('candidatos_presentar', e.target.value)} style={{ ...inp, width: '100%' }} />
          </Campo>
          <Campo l="Prioridad">
            <select value={f.prioridad || 'media'} onChange={e => set('prioridad', e.target.value)} style={{ ...inp, width: '100%' }}>
              {Object.entries(PRIORIDAD).map(([k, p]) => <option key={k} value={k}>{p.l}</option>)}
            </select>
          </Campo>
        </div>
      </Seccion>

      <Seccion titulo="Plazos y condiciones">
        <div style={grid}>
          <Campo l="Fecha límite para presentar candidatos" req>
            <input type="date" min={hoyCL()} value={f.fecha_limite || ''} onChange={e => set('fecha_limite', e.target.value || null)} style={{ ...inp, width: '100%' }} />
          </Campo>
          <Campo l="Fecha de ingreso deseada"><input type="date" min={hoyCL()} value={f.fecha_ingreso || ''} onChange={e => set('fecha_ingreso', e.target.value || null)} style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="Tipo de contrato" req>
            <select value={f.tipo_contrato || ''} onChange={e => set('tipo_contrato', e.target.value || null)} style={{ ...inp, width: '100%' }}>
              <option value="">Elegir…</option>
              {Object.entries(CONTRATOS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Campo>
          {f.tipo_contrato === 'plazo_fijo' && (
            <Campo l="Duración del plazo fijo (meses)" req><input type="number" min={1} max={36} value={f.duracion_meses ?? ''} onChange={e => set('duracion_meses', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
          )}
          <Campo l="Jornada" req>
            <select value={f.jornada || ''} onChange={e => set('jornada', e.target.value || null)} style={{ ...inp, width: '100%' }}>
              <option value="">Elegir…</option>
              {Object.entries(JORNADAS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Campo>
          {f.jornada !== 'art22' && (
            <Campo l="Horas semanales" ayuda={Number(f.horas_semanales) > 42 ? 'Supera la jornada legal de 42 horas.' : null}>
              <input type="number" min={1} max={45} step={0.5} value={f.horas_semanales ?? ''} onChange={e => set('horas_semanales', e.target.value)} style={{ ...inp, width: '100%' }} />
            </Campo>
          )}
          <Campo l="Horario o turno"><input value={f.horario || ''} onChange={e => set('horario', e.target.value)} placeholder="Ej. lunes a viernes 10:00 a 18:30 y sábado 10:00 a 14:30" style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="Renta mínima"><input type="number" min={0} step={10000} value={f.renta_min ?? ''} onChange={e => set('renta_min', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="Renta máxima"><input type="number" min={0} step={10000} value={f.renta_max ?? ''} onChange={e => set('renta_max', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="La renta es">
            <select value={f.renta_tipo || 'liquida'} onChange={e => set('renta_tipo', e.target.value)} style={{ ...inp, width: '100%' }}>
              <option value="liquida">Líquida</option><option value="bruta">Bruta</option>
            </select>
          </Campo>
          <Campo l="Renta variable"><input value={f.renta_variable || ''} onChange={e => set('renta_variable', e.target.value)} placeholder="Comisiones, bonos" style={{ ...inp, width: '100%' }} /></Campo>
        </div>
      </Seccion>

      <Seccion titulo="La necesidad">
        <div style={grid}>
          <Campo l="Por qué se necesita el cargo" req full ayuda="El problema que resuelve y qué pasa si no se cubre. Es lo primero que lee la Gerencia General.">
            <textarea value={f.justificacion || ''} onChange={e => set('justificacion', e.target.value)} style={area3} />
          </Campo>
          <Campo l="Funciones o necesidades específicas" full req={!f.perfil_id} ayuda="Lo que el perfil no dice o lo que cambia para esta búsqueda. Si no hay perfil de cargo, describe aquí las funciones.">
            <textarea value={f.descripcion || ''} onChange={e => set('descripcion', e.target.value)} style={area3} />
          </Campo>
          <Campo l="Conocimientos o herramientas" full><input value={f.conocimientos || ''} onChange={e => set('conocimientos', e.target.value)} placeholder="Ej. BSALE, Excel, licencia clase D" style={{ ...inp, width: '100%' }} /></Campo>
        </div>
      </Seccion>

      <Seccion titulo="Requisitos y competencias" nota={f.perfil_id ? 'precargados desde el perfil de cargo; ajústalos a esta búsqueda' : null}
        extra={det && (det.req.length || det.comp.length) ? <button onClick={usarPerfil} style={{ ...lnk, fontSize: 12 }}>Volver a cargar los del perfil</button> : null}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(420px,1fr))', gap: 14, padding: '12px 14px' }}>
          <div><div style={secT}>Requisitos</div><EditorRequisitos items={f.requisitos || []} onChange={v => set('requisitos', v)} /></div>
          <div><div style={secT}>Competencias clave</div><EditorCompetencias items={f.competencias || []} onChange={v => set('competencias', v)} /></div>
        </div>
      </Seccion>

      <Seccion titulo="Orientación para la búsqueda" nota="ayuda a Gestión de Personas a separar al candidato correcto">
        <div style={grid}>
          <Campo l="Cómo reconocer al candidato correcto" full><textarea value={f.senales || ''} onChange={e => set('senales', e.target.value)} style={area3} placeholder="Experiencias, logros o señales que buscas en el currículum" /></Campo>
          <Campo l="Perfiles a descartar" full><textarea value={f.descartar || ''} onChange={e => set('descartar', e.target.value)} style={area3} placeholder="Lo que parece calzar y no calza" /></Campo>
          <Campo l="Pregunta de filtro"><input value={f.pregunta_filtro || ''} onChange={e => set('pregunta_filtro', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="Prueba práctica"><input value={f.prueba_practica || ''} onChange={e => set('prueba_practica', e.target.value)} placeholder="Si aplica, en qué consiste" style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="Dónde buscar">
            <select value={f.fuente || 'ambas'} onChange={e => set('fuente', e.target.value)} style={{ ...inp, width: '100%' }}>
              {Object.entries(FUENTE_BUSQ).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Campo>
          <Campo l="Candidatos internos sugeridos"><input value={f.candidatos_internos || ''} onChange={e => set('candidatos_internos', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
          <Campo l="Quién entrevista por el área">
            <select value={f.entrevistador_id || ''} onChange={e => set('entrevistador_id', e.target.value || null)} style={{ ...inp, width: '100%' }}>
              <option value="">Solo quien solicita</option>
              {usuarios.map(u => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </Campo>
          <Campo l="Búsqueda confidencial">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, minHeight: 32 }}>
              <input type="checkbox" checked={!!f.confidencial} onChange={e => set('confidencial', e.target.checked)} /> No publicar el aviso con el nombre de la empresa
            </span>
          </Campo>
          <Campo l="Condición antes de publicar" full ayuda="Si se escribe, Gestión de Personas no puede iniciar la búsqueda hasta que tú o la Gerencia General confirmen que se cumplió.">
            <textarea value={f.condicion_previa || ''} onChange={e => set('condicion_previa', e.target.value)} style={area3} placeholder="Ej. conversar primero con la persona que hoy cubre la función" />
          </Campo>
          <Campo l="Observaciones" full><textarea value={f.observaciones || ''} onChange={e => set('observaciones', e.target.value)} style={area3} /></Campo>
        </div>
      </Seccion>

      <div style={{ ...card, padding: '12px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', position: 'sticky', bottom: 8 }}>
        <div style={{ flex: 1, minWidth: 260, fontSize: 12.5, color: falta.length ? AMBAR : VERDE }}>
          {falta.length ? `Para enviar falta: ${falta.join(', ')}.` : 'Lista para enviar a la Gerencia General.'}
        </div>
        {err && <div style={{ flexBasis: '100%', color: ROJO, fontSize: 12.5 }}>{err}</div>}
        <button onClick={onCancelar} style={btn} disabled={trab}>Cancelar</button>
        <button onClick={() => guardar(false)} style={btn} disabled={trab}>Guardar borrador</button>
        <button onClick={() => guardar(true)} disabled={trab || falta.length > 0} style={{ ...btnP, opacity: trab || falta.length ? 0.5 : 1 }}>Enviar a autorización</button>
      </div>
    </div>
  )
}

function EditorRequisitos({ items, onChange }) {
  const upd = (i, k, v) => onChange(items.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
  return (
    <div>
      {!items.length && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>Sin requisitos. Agrega los que el candidato debe cumplir.</div>}
      {items.map((r, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '140px 1fr 112px 30px', gap: 6, marginBottom: 6 }}>
          <select aria-label="Tipo de requisito" value={r.tipo || 'otro'} onChange={e => upd(i, 'tipo', e.target.value)} style={inp}>
            {Object.entries(TIPO_REQ).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <input aria-label="Requisito" value={r.descripcion || ''} onChange={e => upd(i, 'descripcion', e.target.value)} style={inp} />
          <select aria-label="Exigencia" value={r.exigencia || 'deseable'} onChange={e => upd(i, 'exigencia', e.target.value)} style={inp}>
            <option value="excluyente">Excluyente</option><option value="deseable">Deseable</option>
          </select>
          <button onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Quitar requisito" style={{ ...btn, padding: '4px 0', color: ROJO }}>✕</button>
        </div>
      ))}
      <button onClick={() => onChange([...items, { tipo: 'experiencia', descripcion: '', exigencia: 'excluyente' }])} style={{ ...btn, padding: '5px 10px', fontSize: 12 }}>Agregar requisito</button>
    </div>
  )
}

function EditorCompetencias({ items, onChange }) {
  return (
    <div>
      {!items.length && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>Sin competencias definidas.</div>}
      {items.map((c, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 30px', gap: 6, marginBottom: 6 }}>
          <input aria-label="Competencia" value={c.competencia || ''} onChange={e => onChange(items.map((x, j) => (j === i ? { competencia: e.target.value } : x)))} style={inp} />
          <button onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Quitar competencia" style={{ ...btn, padding: '4px 0', color: ROJO }}>✕</button>
        </div>
      ))}
      <button onClick={() => onChange([...items, { competencia: '' }])} style={{ ...btn, padding: '5px 10px', fontSize: 12 }}>Agregar competencia</button>
    </div>
  )
}

function PerfilResumen({ det, perfil, onAbrirPerfil }) {
  if (!perfil) return null
  const crit = det ? det.fun.filter(x => x.criticidad === 'A') : []
  const excl = det ? det.req.filter(r => r.exigencia === 'excluyente') : []
  return (
    <div style={{ margin: '0 14px 12px', padding: '10px 12px', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12.5, lineHeight: 1.5 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <strong>{perfil.codigo} · {perfil.nombre}</strong>
        {perfil.estado !== 'vigente' && <span style={chip(AMBAR)}>Perfil en borrador</span>}
        {onAbrirPerfil && <button onClick={onAbrirPerfil} style={{ ...lnk, fontSize: 12, marginLeft: 'auto' }}>Abrir el perfil completo</button>}
      </div>
      {perfil.proposito && <div style={{ color: 'var(--text-muted)', marginTop: 3 }}>{perfil.proposito}</div>}
      {!det ? <div style={{ color: 'var(--text-muted)', marginTop: 4 }}>Cargando el perfil…</div> : (
        <div style={{ marginTop: 6 }}>
          {pl(det.fun.length, 'función', 'funciones')}{crit.length ? `, ${crit.length} críticas` : ''}
          {crit.length > 0 && <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{crit.slice(0, 6).map((x, i) => <li key={i}>{x.descripcion}</li>)}</ul>}
          {excl.length > 0 && <div style={{ marginTop: 4 }}><span style={{ color: 'var(--text-muted)' }}>Excluyente: </span>{excl.map(r => r.descripcion).join(' · ')}</div>}
        </div>
      )}
    </div>
  )
}

// ─── Ficha de la solicitud ───────────────────────────────────────────────────
function Ficha({ id, d, ix, cu, gestor, aprobador, puedeVerPerfiles, onVolver, onEditar, ejecutar, onResolver }) {
  const s = d.sols.find(x => x.id === id) || null
  const [cands, setCands] = useState(null)
  const [evs, setEvs] = useState(null)
  const [dlg, setDlg] = useState(null)
  const det = usePerfilDetalle(s?.perfil_id)

  const cargarDetalle = useCallback(async () => {
    const [c, e] = await Promise.all([
      supabase.from('rrhh_sel_candidatos').select('*').eq('solicitud_id', id).order('created_at'),
      supabase.from('rrhh_sel_eventos').select('*').eq('solicitud_id', id).order('created_at', { ascending: false }).limit(500),
    ])
    setCands(c.error ? [] : (c.data || []))
    setEvs(e.error ? [] : (e.data || []))
  }, [id])
  useEffect(() => { cargarDetalle() }, [cargarDetalle, s?.updated_at])
  const accion = useCallback(async (fn, ok) => { const e = await ejecutar(fn, ok); await cargarDetalle(); return e }, [ejecutar, cargarDetalle])

  if (!s) return (
    <div style={{ ...card, padding: 18 }}>
      <button onClick={onVolver} style={btn}>← Volver</button>
      <div style={{ marginTop: 12, fontSize: 13, color: 'var(--text-muted)' }}>La solicitud no existe o no tienes acceso a ella.</div>
    </div>
  )

  const yo = cu?.id
  const esSolicitante = s.solicitante_id === yo
  const esArea = esSolicitante || s.entrevistador_id === yo
  const editable = (esSolicitante || gestor) && ['borrador', 'observada'].includes(s.estado)
  const abierta = !TERMINALES.includes(s.estado)
  const condPend = !!txt(s.condicion_previa) && !s.condicion_cumplida_at
  const lista = cands || []
  const contratados = lista.filter(c => c.etapa === 'contratado').length
  const p = plazo(s)
  const perfil = s.perfil_id ? ix.perfilPorId[s.perfil_id] : null
  const cargo = s.cargo_id ? ix.cargoPorId[s.cargo_id] : null
  const porRevisar = lista.filter(c => ['presentado', 'entrevista_area'].includes(c.etapa)).length
  const abrirPerfil = puedeVerPerfiles && perfil
    ? () => { try { window.dispatchEvent(new CustomEvent('rrhh:perfil-cargo', { detail: { id: perfil.id } })) } catch { /* sin ventana */ } }
    : null

  const avisos = {
    borrador: 'Borrador: aún no llega a la Gerencia General. Complétalo y envíalo a autorización.',
    por_autorizar: `Esperando la autorización de la Gerencia General${ix.autorizan.length ? ` (${ix.autorizan.join(', ')})` : ''}.`,
    observada: `La Gerencia General la devolvió: ${s.resolucion_comentario || 'sin comentario'}. Corrígela y vuelve a enviarla.`,
    rechazada: `Rechazada por la Gerencia General: ${s.resolucion_comentario || 'sin comentario'}.`,
    autorizada: condPend
      ? `Autorizada. Antes de iniciar la búsqueda falta confirmar la condición previa: ${s.condicion_previa}`
      : 'Autorizada: Gestión de Personas debe iniciar la búsqueda.',
    en_busqueda: 'Gestión de Personas está buscando. El área ve a los candidatos cuando se le presentan.',
    en_evaluacion: porRevisar ? `Hay ${pl(porRevisar, 'candidato presentado', 'candidatos presentados')} esperando la decisión del área.` : 'El área ya decidió sobre los presentados: Gestión de Personas sigue con la oferta o vuelve a buscar.',
    cerrada: `Cubierta el ${fFecha(diaCL(s.cerrada_at))}: ${pl(contratados, 'contratado')}.${s.motivo_cierre ? ` ${s.motivo_cierre}` : ''}`,
    desierta: `Desierta: ${s.motivo_cierre || 'sin comentario'}.`,
    cancelada: `Cancelada: ${s.motivo_cierre || 'sin comentario'}.`,
  }

  async function confirmar(v) {
    const c = dlg?.cand
    const upd = async (patch, ok) => accion(async () => { const { error } = await supabase.from('rrhh_sel_candidatos').update(patch).eq('id', c.id); if (error) throw error }, ok)
    switch (dlg?.tipo) {
      case 'eliminar': {
        const e = await accion(async () => { const { error } = await supabase.from('rrhh_sel_solicitudes').delete().eq('id', s.id); if (error) throw error }, 'Borrador eliminado.')
        if (!e) onVolver()
        return e
      }
      case 'condicion': return accion(() => rpc('fn_rrhh_sel_confirmar_condicion', { p_id: s.id }), 'Condición previa confirmada: Gestión de Personas ya puede iniciar la búsqueda.')
      case 'iniciar': return accion(() => rpc('fn_rrhh_sel_iniciar', { p_id: s.id, p_canales: v.texto || null }), 'Búsqueda iniciada. Quedas como responsable.')
      case 'volver': return accion(() => rpc('fn_rrhh_sel_volver_busqueda', { p_id: s.id, p_comentario: v.texto || null }), 'La solicitud vuelve a búsqueda.')
      case 'cerrar': return accion(() => rpc('fn_rrhh_sel_cerrar', { p_id: s.id, p_resultado: 'cerrada', p_comentario: v.texto || null }), 'Búsqueda cerrada como cubierta.')
      case 'desierta': return accion(() => rpc('fn_rrhh_sel_cerrar', { p_id: s.id, p_resultado: 'desierta', p_comentario: v.texto }), 'Búsqueda declarada desierta.')
      case 'cancelar': return accion(() => rpc('fn_rrhh_sel_cancelar', { p_id: s.id, p_motivo: v.texto }), 'Solicitud cancelada.')
      case 'descartar_cand': return upd({ etapa: 'descartado', motivo_descarte: v.texto }, `${c.nombre} descartado.`)
      case 'contratar': return upd({ etapa: 'contratado', fecha_ingreso: v.fecha || null }, `${c.nombre} quedó como contratado.`)
      case 'decidir': return accion(() => rpc('fn_rrhh_sel_decidir', { p_cand: c.id, p_decision: dlg.decision, p_comentario: v.texto || null }),
        `${c.nombre}: ${dlg.decision === 'entrevistar' ? 'queda para entrevista' : dlg.decision === 'seleccionar' ? 'seleccionado' : 'descartado'}.`)
      default: return null
    }
  }

  return (
    <div>
      <div style={{ ...card, padding: '12px 16px', marginBottom: 12, borderLeft: `4px solid ${est(s.estado).c}` }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <button onClick={onVolver} style={{ ...btn, padding: '5px 10px' }}>← Volver</button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 18, fontWeight: 800, color: NAVY, lineHeight: 1.25 }}>{s.cargo_nombre || 'Solicitud sin cargo'}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span>{s.folio}</span>
              <span style={chip(est(s.estado).c)}>{est(s.estado).l}</span>
              <span style={chip(PRIORIDAD[s.prioridad]?.c || '#6E6E73')}>Prioridad {(PRIORIDAD[s.prioridad]?.l || '—').toLowerCase()}</span>
              {s.confidencial && <span style={chip('#6941C6')}>Confidencial</span>}
              <span>{ix.sucPorId[s.sucursal_id] || s.sucursal_id || 'Sin sucursal'}</span>
              <span>Solicita {ix.nombre(s.solicitante_id)} el {fFecha(diaCL(s.created_at))}</span>
              {p && <strong style={{ color: p.c }}>Fecha límite {fFecha(s.fecha_limite)}, {p.l}</strong>}
            </div>
          </div>
        </div>
        <div style={{ marginTop: 12 }}><Pasos estado={s.estado} /></div>
        <div style={{ marginTop: 10, fontSize: 12.5, padding: '7px 10px', borderRadius: 6, background: `${est(s.estado).c}10`, color: est(s.estado).c === '#6E6E73' ? 'var(--text)' : est(s.estado).c }}>
          {avisos[s.estado]}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          {editable && <button onClick={() => onEditar(s)} style={btn}>Editar</button>}
          {editable && <button onClick={() => accion(() => rpc('fn_rrhh_sel_enviar', { p_id: s.id }), 'Solicitud enviada a la Gerencia General para su autorización.')} style={btnP}>
            {s.estado === 'observada' ? 'Reenviar a autorización' : 'Enviar a autorización'}
          </button>}
          {s.estado === 'borrador' && (esSolicitante || gestor) && <button onClick={() => setDlg({ tipo: 'eliminar' })} style={btnR}>Eliminar borrador</button>}
          {condPend && abierta && s.estado !== 'borrador' && (esSolicitante || aprobador) && <button onClick={() => setDlg({ tipo: 'condicion' })} style={btnP}>Confirmar condición previa</button>}
          {gestor && s.estado === 'autorizada' && (
            <button onClick={() => setDlg({ tipo: 'iniciar' })} disabled={condPend} title={condPend ? 'Falta confirmar la condición previa' : undefined} style={{ ...btnP, opacity: condPend ? 0.5 : 1 }}>Iniciar búsqueda</button>
          )}
          {gestor && s.estado === 'en_evaluacion' && <button onClick={() => setDlg({ tipo: 'volver' })} style={btn}>Volver a búsqueda</button>}
          {(gestor || aprobador) && ['en_busqueda', 'en_evaluacion'].includes(s.estado) && <>
            <button onClick={() => setDlg({ tipo: 'cerrar' })} disabled={!contratados} title={!contratados ? 'Registra al menos un contratado' : undefined} style={{ ...btnV, opacity: contratados ? 1 : 0.5 }}>Cerrar cubierta</button>
            <button onClick={() => setDlg({ tipo: 'desierta' })} style={btn}>Declarar desierta</button>
          </>}
          {abierta && s.estado !== 'borrador' && (gestor || aprobador || (esSolicitante && ['por_autorizar', 'observada'].includes(s.estado))) && (
            <button onClick={() => setDlg({ tipo: 'cancelar' })} style={btnR}>Cancelar solicitud</button>
          )}
        </div>
      </div>

      {aprobador && s.estado === 'por_autorizar' && (
        <Seccion titulo="Tu autorización" borde={AMBAR}>
          <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}><Impacto items={impactoDe(s, ix)} /></div>
          <Resolver s={s} onResolver={onResolver} />
        </Seccion>
      )}

      {s.resuelta_at && (
        <Seccion titulo="Resolución de la Gerencia General">
          <Fila l="Resolvió" v={`${ix.nombre(s.resuelta_por)} el ${fFechaHora(s.resuelta_at)}`} />
          {s.vacantes_autorizadas != null && <Fila l="Vacantes autorizadas" v={`${s.vacantes_autorizadas} de ${s.vacantes} pedidas`} />}
          {s.renta_max_autorizada != null && <Fila l="Renta máxima autorizada" v={`${fmtCLP(s.renta_max_autorizada)} ${s.renta_tipo === 'bruta' ? 'bruta' : 'líquida'}`} />}
          <Fila l="Comentario" v={s.resolucion_comentario || '—'} />
        </Seccion>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(400px,1fr))', gap: 12, alignItems: 'start' }}>
        <Seccion titulo="Cargo y perfil">
          <Fila l="Cargo" v={`${s.cargo_nombre || '—'}${cargo ? ` (${ESTADO_CARGO[cargo.estado] || cargo.estado} en el organigrama)` : s.cargo_nombre ? ' (cargo nuevo)' : ''}`} />
          <Fila l="Área" v={s.area || cargo?.area || '—'} />
          <Fila l="Sucursal" v={ix.sucPorId[s.sucursal_id] || s.sucursal_id || '—'} />
          <Fila l="Motivo" v={`${MOTIVOS[s.motivo] || '—'}${s.motivo === 'reemplazo' ? ` de ${ix.empPorCod[s.reemplazo_cod]?.nombre || s.reemplazo_nombre || '—'}` : ''}`} />
          <Fila l="Vacantes" v={s.vacantes_autorizadas != null && s.vacantes_autorizadas !== s.vacantes ? `${s.vacantes_autorizadas} autorizadas de ${s.vacantes} pedidas` : String(s.vacantes)} />
          <Fila l="Candidatos a presentar" v={String(s.candidatos_presentar)} />
          <Fila l="Perfil de cargo" v={perfil ? `${perfil.codigo} · ${perfil.nombre}` : 'Sin perfil'} />
        </Seccion>
        <Seccion titulo="Plazos y condiciones">
          <Fila l="Fecha límite" v={fFecha(s.fecha_limite)} />
          <Fila l="Ingreso deseado" v={fFecha(s.fecha_ingreso)} />
          <Fila l="Contrato" v={`${CONTRATOS[s.tipo_contrato] || '—'}${s.duracion_meses ? ` por ${pl(s.duracion_meses, 'mes', 'meses')}` : ''}`} />
          <Fila l="Jornada" v={`${JORNADAS[s.jornada] || '—'}${s.horas_semanales ? `, ${s.horas_semanales} h semanales` : ''}`} />
          <Fila l="Horario" v={s.horario || '—'} />
          <Fila l="Renta" v={rentaTxt(s)} />
          <Fila l="Renta variable" v={s.renta_variable || '—'} />
        </Seccion>
      </div>

      {perfil && <Seccion titulo="Perfil de cargo"><div style={{ paddingTop: 12 }}><PerfilResumen det={det} perfil={perfil} onAbrirPerfil={abrirPerfil} /></div></Seccion>}

      <Seccion titulo="La necesidad">
        <Fila l="Por qué se necesita" v={s.justificacion || '—'} />
        <Fila l="Funciones o necesidades" v={s.descripcion || '—'} />
        <Fila l="Conocimientos" v={s.conocimientos || '—'} />
        {Array.isArray(s.requisitos) && s.requisitos.length > 0 && (
          <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)' }}>
            <div style={secT}>Requisitos</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>{s.requisitos.map((r, i) => (
                <tr key={i}>
                  <td style={{ ...td, width: 150, color: 'var(--text-muted)' }}>{TIPO_REQ[r.tipo] || r.tipo}</td>
                  <td style={td}>{r.descripcion}</td>
                  <td style={{ ...td, width: 100 }}><span style={chip(r.exigencia === 'excluyente' ? ROJO : '#6E6E73')}>{r.exigencia === 'excluyente' ? 'Excluyente' : 'Deseable'}</span></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {Array.isArray(s.competencias) && s.competencias.length > 0 && <Fila l="Competencias clave" v={s.competencias.map(c => c.competencia).join(' · ')} />}
      </Seccion>

      <Seccion titulo="Orientación para la búsqueda">
        <Fila l="Candidato correcto" v={s.senales || '—'} />
        <Fila l="Perfiles a descartar" v={s.descartar || '—'} />
        <Fila l="Pregunta de filtro" v={s.pregunta_filtro || '—'} />
        <Fila l="Prueba práctica" v={s.prueba_practica || '—'} />
        <Fila l="Dónde buscar" v={FUENTE_BUSQ[s.fuente] || '—'} />
        <Fila l="Internos sugeridos" v={s.candidatos_internos || '—'} />
        <Fila l="Entrevista por el área" v={s.entrevistador_id ? ix.nombre(s.entrevistador_id) : ix.nombre(s.solicitante_id)} />
        <Fila l="Confidencial" v={s.confidencial ? 'Sí' : 'No'} />
        <Fila l="Condición antes de publicar" v={txt(s.condicion_previa)
          ? `${s.condicion_previa}${s.condicion_cumplida_at ? `\nConfirmada por ${ix.nombre(s.condicion_cumplida_por)} el ${fFechaHora(s.condicion_cumplida_at)}` : '\nPendiente de confirmar'}`
          : '—'} />
        {(s.canales || s.responsable_gp_id) && <Fila l="Búsqueda" v={`${s.responsable_gp_id ? `Responsable: ${ix.nombre(s.responsable_gp_id)}, desde el ${fFecha(diaCL(s.busqueda_inicio))}` : ''}${s.canales ? `\nPublicada en: ${s.canales}` : ''}`} />}
        <Fila l="Observaciones" v={s.observaciones || '—'} />
      </Seccion>

      {(['en_busqueda', 'en_evaluacion'].includes(s.estado) || lista.length > 0) && (
        <PanelCandidatos s={s} cands={cands} d={d} gestor={gestor} puedeDecidir={esArea || aprobador || gestor} esArea={esArea} accion={accion} setDlg={setDlg} />
      )}

      <Bitacora evs={evs} ix={ix} onComentar={t => accion(() => rpc('fn_rrhh_sel_comentar', { p_id: s.id, p_texto: t }), null)} />

      {dlg && <DialogoAccion key={`${dlg.tipo}-${dlg.cand?.id ?? ''}`} cfg={cfgDialogo(dlg, s, contratados)} onCerrar={() => setDlg(null)} onConfirmar={confirmar} />}
    </div>
  )
}

function cfgDialogo(dlg, s, contratados) {
  const c = dlg.cand
  switch (dlg.tipo) {
    case 'eliminar': return { titulo: 'Eliminar borrador', desc: `Se elimina el borrador ${s.folio}. No queda registro.`, boton: 'Eliminar', estilo: btnR }
    case 'condicion': return { titulo: 'Confirmar condición previa', desc: `Condición: ${s.condicion_previa}\n\nConfírmala solo si ya se cumplió: desde ese momento Gestión de Personas puede iniciar la búsqueda.`, boton: 'Confirmo que se cumplió' }
    case 'iniciar': return { titulo: 'Iniciar búsqueda', desc: 'Quedas como responsable de la búsqueda y el área recibe el aviso.', campo: 'Dónde se publicará (opcional)', texto0: s.canales || '', boton: 'Iniciar búsqueda' }
    case 'volver': return { titulo: 'Volver a búsqueda', desc: 'Úsalo cuando el área no eligió a ninguno de los presentados y hay que buscar más candidatos.', campo: 'Comentario (opcional)', boton: 'Volver a búsqueda' }
    case 'cerrar': return { titulo: 'Cerrar búsqueda cubierta', desc: `Con ${pl(contratados, 'contratado')} de ${pl(s.vacantes_autorizadas ?? s.vacantes, 'vacante')}. Los candidatos que sigan abiertos quedan descartados por cierre.`, campo: 'Comentario (opcional)', boton: 'Cerrar cubierta', estilo: btnV }
    case 'desierta': return { titulo: 'Declarar desierta', desc: 'La búsqueda termina sin contratación. Los candidatos abiertos quedan descartados por cierre.', campo: 'Por qué queda desierta', req: true, boton: 'Declarar desierta', estilo: btnR }
    case 'cancelar': return { titulo: `Cancelar ${s.folio}`, desc: 'La solicitud se cierra y avisa a los involucrados.', campo: 'Motivo de la cancelación', req: true, boton: 'Cancelar solicitud', estilo: btnR }
    case 'descartar_cand': return { titulo: `Descartar a ${c.nombre}`, campo: 'Motivo del descarte', req: true, boton: 'Descartar', estilo: btnR }
    case 'contratar': return { titulo: `Registrar contratación de ${c.nombre}`, desc: 'Queda como contratado en esta búsqueda. Cuando ingrese al maestro de empleados, asígnalo a su cargo en el Organigrama.', campoFecha: 'Fecha de ingreso', fecha0: s.fecha_ingreso || '', boton: 'Registrar contratación', estilo: btnV }
    case 'decidir': {
      const t = { entrevistar: 'Entrevistar', seleccionar: 'Seleccionar', descartar: 'Descartar' }[dlg.decision]
      const desc = { entrevistar: 'Queda para entrevista con el área. Después decides si lo seleccionas o lo descartas.', seleccionar: 'Gestión de Personas pide referencias y prepara la oferta.', descartar: 'Gestión de Personas recibe tu motivo.' }[dlg.decision]
      return { titulo: `${t}: ${c.nombre}`, desc, campo: dlg.decision === 'descartar' ? 'Por qué se descarta' : 'Comentario para Gestión de Personas (opcional)', req: dlg.decision === 'descartar', boton: t, estilo: dlg.decision === 'descartar' ? btnR : dlg.decision === 'seleccionar' ? btnV : btnP }
    }
    default: return { titulo: '', boton: 'Aceptar' }
  }
}

function DialogoAccion({ cfg, onCerrar, onConfirmar }) {
  const [t, setT] = useState(cfg.texto0 || '')
  const [fecha, setFecha] = useState(cfg.fecha0 || '')
  const [trab, setTrab] = useState(false)
  const [err, setErr] = useState(null)
  async function ok() {
    if (cfg.req && !t.trim()) { setErr(`Completa: ${cfg.campo.toLowerCase()}.`); return }
    setTrab(true); setErr(null)
    const e = await onConfirmar({ texto: t.trim(), fecha: fecha || null })
    setTrab(false)
    if (e) setErr(e); else onCerrar()
  }
  return (
    <Modal titulo={cfg.titulo} onCerrar={onCerrar}>
      {cfg.desc && <div style={{ fontSize: 13, lineHeight: 1.5, marginBottom: 12, whiteSpace: 'pre-wrap' }}>{cfg.desc}</div>}
      {cfg.campo && <Campo l={cfg.campo} req={cfg.req}><textarea value={t} onChange={e => setT(e.target.value)} rows={3} style={area3} /></Campo>}
      {cfg.campoFecha && <Campo l={cfg.campoFecha}><input type="date" value={fecha} onChange={e => setFecha(e.target.value)} style={inp} /></Campo>}
      {err && <div style={{ color: ROJO, fontSize: 12.5, marginTop: 8 }}>{err}</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        <button onClick={onCerrar} style={btn}>Volver</button>
        <button onClick={ok} disabled={trab} style={{ ...(cfg.estilo || btnP), opacity: trab ? 0.6 : 1 }}>{trab ? 'Guardando…' : cfg.boton}</button>
      </div>
    </Modal>
  )
}

// ─── Candidatos ──────────────────────────────────────────────────────────────
function PanelCandidatos({ s, cands, d, gestor, puedeDecidir, esArea, accion, setDlg }) {
  const [sel, setSel] = useState(() => new Set())
  const [nuevo, setNuevo] = useState(false)
  const [abierto, setAbierto] = useState(null)
  const [err, setErr] = useState(null)
  const abierta = ['en_busqueda', 'en_evaluacion'].includes(s.estado)
  const lista = cands || []
  const conteo = ETAPAS.map(e => ({ ...e, n: lista.filter(c => c.etapa === e.k).length })).filter(e => e.n)
  const presentable = c => ['postulante', 'preseleccionado', 'entrevista_gp'].includes(c.etapa)
  const elegidos = lista.filter(c => sel.has(c.id) && presentable(c))
  const tog = id => setSel(x => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const opciones = c => {
    if (c.etapa === 'contratado') return ['contratado', 'desistio']
    const base = c.presentado_at ? ['entrevista_area', 'descartado', 'desistio'] : ['postulante', 'preseleccionado', 'entrevista_gp', 'descartado', 'desistio']
    if (c.etapa === 'oferta') base.push('contratado')
    return [...new Set([c.etapa, ...base])].filter(k => !(k === 'entrevista_area' && c.decision_area === 'descartar' && c.etapa !== 'entrevista_area'))
  }

  async function cambiarEtapa(c, etapa) {
    if (etapa === c.etapa) return
    if (etapa === 'descartado') { setDlg({ tipo: 'descartar_cand', cand: c }); return }
    if (etapa === 'contratado') { setDlg({ tipo: 'contratar', cand: c }); return }
    await accion(async () => { const { error } = await supabase.from('rrhh_sel_candidatos').update({ etapa }).eq('id', c.id); if (error) throw error }, `${c.nombre}: ${etp(etapa).l.toLowerCase()}.`)
  }
  async function presentar() {
    const e = await accion(() => rpc('fn_rrhh_sel_presentar', { p_id: s.id, p_candidatos: elegidos.map(c => c.id) }),
      `${pl(elegidos.length, 'candidato presentado', 'candidatos presentados')} al área. Recibe el aviso por correo.`)
    if (!e) setSel(new Set())
  }
  async function verCV(c) {
    setErr(null)
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(c.cv_path, 300)
    if (error) { setErr(`No se pudo abrir el CV: ${error.message}`); return }
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  async function subirCV(c, file) {
    if (!file) return
    const path = `sol/${s.id}/${c.id}/${Date.now()}_${nombreSeguro(file.name)}`
    await accion(async () => {
      const up = await supabase.storage.from(BUCKET).upload(path, file, { upsert: false, contentType: file.type || undefined })
      if (up.error) throw up.error
      const { error } = await supabase.from('rrhh_sel_candidatos').update({ cv_path: path, cv_nombre: file.name }).eq('id', c.id)
      if (error) throw error
    }, `CV de ${c.nombre} cargado.`)
  }

  const nota = gestor
    ? `${pl(lista.length, 'candidato')}; el área solicitó ver ${s.candidatos_presentar}`
    : 'los que Gestión de Personas te presentó'
  return (
    <Seccion titulo="Candidatos" nota={nota}
      extra={gestor && abierta ? <button onClick={() => setNuevo(v => !v)} style={{ ...btn, padding: '5px 10px', fontSize: 12 }}>{nuevo ? 'Cerrar' : 'Registrar candidato'}</button> : null}>
      {conteo.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '8px 14px', borderBottom: '1px solid var(--border)' }}>
          {conteo.map(e => <span key={e.k} style={chip(e.c)}>{e.l}: {e.n}</span>)}
        </div>
      )}
      {nuevo && <NuevoCandidato s={s} d={d} accion={accion} onListo={() => setNuevo(false)} />}
      {gestor && abierta && elegidos.length > 0 && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 14px', background: '#0E749010', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 12.5 }}>{pl(elegidos.length, 'candidato elegido', 'candidatos elegidos')} para presentar al área.</span>
          <button onClick={presentar} style={btnP}>Presentar al área</button>
        </div>
      )}
      {err && <div style={{ padding: '6px 14px', fontSize: 12, color: ROJO }}>{err}</div>}
      {!lista.length ? (
        <Vacio t={gestor ? 'Aún no hay candidatos registrados. Registra a los postulantes y presenta al área los que pasen tu filtro.' : 'Gestión de Personas aún no te presenta candidatos.'} />
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              {gestor && abierta && <th style={{ ...th, width: 28 }} aria-label="Elegir" />}
              <th style={th}>Candidato</th><th style={th}>Contacto</th><th style={{ ...th, textAlign: 'right' }}>Pretensión</th>
              <th style={th}>Etapa</th><th style={th}>Nota GP</th><th style={th}>CV</th><th style={th}>Decisión del área</th><th style={th} />
            </tr></thead>
            <tbody>{lista.map(c => {
              const decide = puedeDecidir && abierta && c.presentado_at && ['presentado', 'entrevista_area'].includes(c.etapa)
              const ab = abierto === c.id
              return [
                <tr key={c.id} style={{ background: c.etapa === 'contratado' ? '#1E7A440A' : ['descartado', 'desistio'].includes(c.etapa) ? '#6E6E7308' : undefined }}>
                  {gestor && abierta && <td style={td}>{presentable(c) && <input type="checkbox" aria-label={`Elegir a ${c.nombre}`} checked={sel.has(c.id)} onChange={() => tog(c.id)} />}</td>}
                  <td style={{ ...td, minWidth: 170 }}>
                    <strong>{c.nombre}</strong>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{[FUENTES_CAND[c.fuente], c.cod_contaline ? 'interno' : null, c.rut].filter(Boolean).join(' · ') || '—'}</div>
                  </td>
                  <td style={{ ...td, fontSize: 12 }}>{[c.email, c.telefono].filter(Boolean).join('\n') || '—'}</td>
                  <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtCLP(c.pretension_renta)}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    {gestor && abierta ? (
                      <select aria-label={`Etapa de ${c.nombre}`} value={c.etapa} onChange={e => cambiarEtapa(c, e.target.value)} style={{ ...inp, padding: '4px 6px', fontSize: 12, color: etp(c.etapa).c, fontWeight: 700 }}>
                        {opciones(c).map(k => <option key={k} value={k}>{etp(k).l}</option>)}
                      </select>
                    ) : <span style={chip(etp(c.etapa).c)}>{etp(c.etapa).l}</span>}
                    {c.etapa === 'descartado' && c.motivo_descarte && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, whiteSpace: 'normal' }}>{c.motivo_descarte}</div>}
                    {c.etapa === 'contratado' && <div style={{ fontSize: 11, color: VERDE, marginTop: 2 }}>Ingreso {fFecha(c.fecha_ingreso)}</div>}
                  </td>
                  <td style={td}>{c.puntaje ? `${c.puntaje} de 5` : '—'}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    {c.cv_path ? <button onClick={() => verCV(c)} style={{ ...lnk, fontSize: 12 }}>Abrir CV</button> : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                    {gestor && abierta && (
                      <label style={{ ...lnk, fontSize: 12, textDecoration: 'none', marginLeft: 8 }}>
                        {c.cv_path ? 'Cambiar' : 'Subir'}
                        <input type="file" style={{ display: 'none' }} accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,.heic" onChange={e => { subirCV(c, e.target.files?.[0]); e.target.value = '' }} />
                      </label>
                    )}
                  </td>
                  <td style={{ ...td, minWidth: 160 }}>
                    {c.decision_area ? <span style={chip(DECISION[c.decision_area]?.c || '#6E6E73')}>{DECISION[c.decision_area]?.l}</span> : c.presentado_at ? <span style={{ color: AMBAR, fontWeight: 600 }}>Por decidir</span> : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                    {c.comentario_area && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{c.comentario_area}</div>}
                    {decide && (
                      <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                        {c.etapa === 'presentado' && <button onClick={() => setDlg({ tipo: 'decidir', decision: 'entrevistar', cand: c })} style={{ ...lnk, fontSize: 12 }}>Entrevistar</button>}
                        <button onClick={() => setDlg({ tipo: 'decidir', decision: 'seleccionar', cand: c })} style={{ ...lnk, fontSize: 12, color: VERDE }}>Seleccionar</button>
                        <button onClick={() => setDlg({ tipo: 'decidir', decision: 'descartar', cand: c })} style={{ ...lnk, fontSize: 12, color: ROJO }}>Descartar</button>
                      </div>
                    )}
                  </td>
                  <td style={{ ...td, textAlign: 'right' }}>
                    <button onClick={() => setAbierto(ab ? null : c.id)} aria-expanded={ab} style={{ ...lnk, fontSize: 12, textDecoration: 'none' }}>{ab ? 'Cerrar' : 'Detalle'}</button>
                  </td>
                </tr>,
                ab && (
                  <tr key={`d-${c.id}`}>
                    <td colSpan={gestor && abierta ? 9 : 8} style={{ ...td, background: 'var(--bg-card)' }}>
                      <DetalleCandidato c={c} editable={gestor && abierta} accion={accion} onCerrar={() => setAbierto(null)} esArea={esArea} />
                    </td>
                  </tr>
                ),
              ]
            })}</tbody>
          </table>
        </div>
      )}
    </Seccion>
  )
}

function NuevoCandidato({ s, d, accion, onListo }) {
  const [f, setF] = useState({ nombre: '', rut: '', email: '', telefono: '', fuente: '', etapa: 'postulante', pretension_renta: '', disponibilidad: '', comentario_gp: '', cod_contaline: '' })
  const [file, setFile] = useState(null)
  const [err, setErr] = useState(null)
  const [trab, setTrab] = useState(false)
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  const internos = useMemo(() => d.emps.filter(e => e.activo).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre))), [d.emps])
  async function guardar() {
    if (!txt(f.nombre)) { setErr('Escribe el nombre del candidato.'); return }
    setTrab(true); setErr(null)
    const e = await accion(async () => {
      const { data, error } = await supabase.from('rrhh_sel_candidatos').insert({
        solicitud_id: s.id, nombre: f.nombre.trim(), rut: txt(f.rut), email: txt(f.email), telefono: txt(f.telefono), fuente: f.fuente || null,
        cod_contaline: num(f.cod_contaline), pretension_renta: num(f.pretension_renta), disponibilidad: txt(f.disponibilidad),
        comentario_gp: txt(f.comentario_gp), etapa: f.etapa,
      }).select('id').single()
      if (error) throw error
      if (file) {
        const path = `sol/${s.id}/${data.id}/${Date.now()}_${nombreSeguro(file.name)}`
        const up = await supabase.storage.from(BUCKET).upload(path, file, { upsert: false, contentType: file.type || undefined })
        if (up.error) throw new Error(`El candidato quedó registrado, pero el CV no se subió: ${up.error.message}`)
        const r2 = await supabase.from('rrhh_sel_candidatos').update({ cv_path: path, cv_nombre: file.name }).eq('id', data.id)
        if (r2.error) throw r2.error
      }
    }, `${f.nombre.trim()} registrado.`)
    setTrab(false)
    if (e) setErr(e); else onListo()
  }
  return (
    <div style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg-card)' }}>
      <div style={grid}>
        <Campo l="Fuente">
          <select value={f.fuente} onChange={e => set('fuente', e.target.value)} style={{ ...inp, width: '100%' }}>
            <option value="">Elegir…</option>
            {Object.entries(FUENTES_CAND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Campo>
        {f.fuente === 'interno' && (
          <Campo l="Trabajador">
            <select value={f.cod_contaline} onChange={e => { const emp = internos.find(x => String(x.cod_contaline) === e.target.value); setF(x => ({ ...x, cod_contaline: e.target.value, nombre: emp ? emp.nombre : x.nombre })) }} style={{ ...inp, width: '100%' }}>
              <option value="">Elegir…</option>
              {internos.map(e => <option key={e.cod_contaline} value={e.cod_contaline}>{e.nombre}{e.cargo ? ` · ${e.cargo}` : ''}</option>)}
            </select>
          </Campo>
        )}
        <Campo l="Nombre" req><input value={f.nombre} onChange={e => set('nombre', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="RUT"><input value={f.rut} onChange={e => set('rut', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Correo"><input type="email" value={f.email} onChange={e => set('email', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Teléfono"><input value={f.telefono} onChange={e => set('telefono', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Pretensión de renta"><input type="number" min={0} step={10000} value={f.pretension_renta} onChange={e => set('pretension_renta', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Disponibilidad"><input value={f.disponibilidad} onChange={e => set('disponibilidad', e.target.value)} placeholder="Ej. inmediata" style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Entra como">
          <select value={f.etapa} onChange={e => set('etapa', e.target.value)} style={{ ...inp, width: '100%' }}>
            {['postulante', 'preseleccionado', 'entrevista_gp'].map(k => <option key={k} value={k}>{etp(k).l}</option>)}
          </select>
        </Campo>
        <Campo l="CV"><input type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,.heic" onChange={e => setFile(e.target.files?.[0] || null)} style={{ fontSize: 12 }} /></Campo>
        <Campo l="Comentario de Gestión de Personas" full><textarea value={f.comentario_gp} onChange={e => set('comentario_gp', e.target.value)} style={area3} /></Campo>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '0 14px 12px' }}>
        {err && <span style={{ color: ROJO, fontSize: 12.5, flex: 1 }}>{err}</span>}
        <button onClick={onListo} style={{ ...btn, marginLeft: 'auto' }} disabled={trab}>Cancelar</button>
        <button onClick={guardar} style={btnP} disabled={trab}>Registrar candidato</button>
      </div>
    </div>
  )
}

function DetalleCandidato({ c, editable, accion, onCerrar }) {
  const [f, setF] = useState({ rut: c.rut || '', email: c.email || '', telefono: c.telefono || '', pretension_renta: c.pretension_renta ?? '', disponibilidad: c.disponibilidad || '', puntaje: c.puntaje ?? '', comentario_gp: c.comentario_gp || '', fecha_ingreso: c.fecha_ingreso || '' })
  const [err, setErr] = useState(null)
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  async function guardar() {
    const e = await accion(async () => {
      const { error } = await supabase.from('rrhh_sel_candidatos').update({
        rut: txt(f.rut), email: txt(f.email), telefono: txt(f.telefono), pretension_renta: num(f.pretension_renta), disponibilidad: txt(f.disponibilidad),
        puntaje: num(f.puntaje), comentario_gp: txt(f.comentario_gp), fecha_ingreso: f.fecha_ingreso || null,
      }).eq('id', c.id)
      if (error) throw error
    }, `Antecedentes de ${c.nombre} guardados.`)
    if (e) setErr(e); else onCerrar()
  }
  async function eliminar() {
    const e = await accion(async () => { const { error } = await supabase.from('rrhh_sel_candidatos').delete().eq('id', c.id); if (error) throw error }, `${c.nombre} eliminado.`)
    if (e) setErr(e)
  }
  if (!editable) return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 10, fontSize: 12.5 }}>
      <div><span style={lbl}>Comentario de Gestión de Personas</span>{c.comentario_gp || '—'}</div>
      <div><span style={lbl}>Disponibilidad</span>{c.disponibilidad || '—'}</div>
      <div><span style={lbl}>Presentado</span>{fFechaHora(c.presentado_at)}</div>
      <div><span style={lbl}>Decisión del área</span>{c.decision_area_at ? `${DECISION[c.decision_area]?.l || '—'} el ${fFechaHora(c.decision_area_at)}` : '—'}</div>
    </div>
  )
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(200px,1fr))', gap: 10 }}>
        <Campo l="RUT"><input value={f.rut} onChange={e => set('rut', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Correo"><input value={f.email} onChange={e => set('email', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Teléfono"><input value={f.telefono} onChange={e => set('telefono', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Pretensión de renta"><input type="number" min={0} value={f.pretension_renta} onChange={e => set('pretension_renta', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Disponibilidad"><input value={f.disponibilidad} onChange={e => set('disponibilidad', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>
        <Campo l="Nota de Gestión de Personas">
          <select value={f.puntaje} onChange={e => set('puntaje', e.target.value)} style={{ ...inp, width: '100%' }}>
            <option value="">Sin nota</option>{[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} de 5</option>)}
          </select>
        </Campo>
        {c.etapa === 'contratado' && <Campo l="Fecha de ingreso"><input type="date" value={f.fecha_ingreso} onChange={e => set('fecha_ingreso', e.target.value)} style={{ ...inp, width: '100%' }} /></Campo>}
        <Campo l="Comentario (lo ve el área cuando se presenta)" full><textarea value={f.comentario_gp} onChange={e => set('comentario_gp', e.target.value)} style={area3} /></Campo>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
        {err && <span style={{ color: ROJO, fontSize: 12.5, flex: 1 }}>{err}</span>}
        {!c.presentado_at && <button onClick={eliminar} style={btnR}>Eliminar candidato</button>}
        <button onClick={onCerrar} style={{ ...btn, marginLeft: 'auto' }}>Cerrar</button>
        <button onClick={guardar} style={btnP}>Guardar</button>
      </div>
    </div>
  )
}

// ─── Bitácora ────────────────────────────────────────────────────────────────
function Bitacora({ evs, ix, onComentar }) {
  const [t, setT] = useState('')
  const [trab, setTrab] = useState(false)
  const etq = k => (k ? (ESTADOS[k]?.l || ETAPA[k]?.l || k) : '')
  async function comentar() {
    if (!t.trim()) return
    setTrab(true)
    const e = await onComentar(t.trim())
    setTrab(false)
    if (!e) setT('')
  }
  return (
    <Seccion titulo="Bitácora" nota="cada paso queda registrado con quién y cuándo">
      <div style={{ display: 'flex', gap: 8, padding: '10px 14px', borderBottom: '1px solid var(--border)', alignItems: 'flex-start' }}>
        <textarea aria-label="Comentario" value={t} onChange={e => setT(e.target.value)} placeholder="Escribe un comentario para el área, Gestión de Personas o la Gerencia" style={{ ...area3, minHeight: 38, flex: 1 }} />
        <button onClick={comentar} disabled={trab || !t.trim()} style={{ ...btnP, opacity: trab || !t.trim() ? 0.5 : 1 }}>Comentar</button>
      </div>
      {evs == null ? <Vacio t="Cargando…" /> : !evs.length ? <Vacio t="Sin movimientos." /> : evs.map(e => (
        <div key={e.id} style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 10, padding: '7px 14px', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
          <span style={{ color: 'var(--text-muted)' }}>{fFechaHora(e.created_at)}</span>
          <div style={{ minWidth: 0 }}>
            <strong>{EVENTOS[e.tipo] || e.tipo}</strong>
            {(e.de_estado || e.a_estado) && e.de_estado !== e.a_estado && <span style={{ color: 'var(--text-muted)' }}> · {[etq(e.de_estado), etq(e.a_estado)].filter(Boolean).join(' → ')}</span>}
            <span style={{ color: 'var(--text-muted)' }}> · {e.usuario_nombre || ix.nombre(e.usuario_id)}</span>
            {e.comentario && <div style={{ marginTop: 2, whiteSpace: 'pre-wrap' }}>{e.comentario}</div>}
          </div>
        </div>
      ))}
    </Seccion>
  )
}
