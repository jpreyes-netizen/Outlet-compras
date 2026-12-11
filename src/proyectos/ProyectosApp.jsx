import { useState, useEffect, useMemo, useRef } from 'react'
import * as XLSX from 'xlsx'
import jsPDF from 'jspdf'
import autoTablePlugin from 'jspdf-autotable'
import { supabase, signOut } from '../supabase'
import { canSync, preloadCaps } from '../core/permisos'
import { css, Bd, Bt, Fl, Sheet } from '../components/UI'
import { uid, hoy, hora } from '../lib/constants'
import { deepLink } from '../core/deeplink'

/* ═══ CATÁLOGOS DEL MÓDULO ═══ */
const AREAS = {
  finanzas:  { l: "Finanzas",  c: "#0C447C", bg: "#E6F1FB" },
  comercial: { l: "Comercial", c: "#085041", bg: "#E1F5EE" },
  negocios:  { l: "Negocios",  c: "#3C3489", bg: "#EEEDFE" },
  operacion: { l: "Operación", c: "#712B13", bg: "#FAECE7" },
  personas:  { l: "Personas",  c: "#72243E", bg: "#FBEAF0" }
}
const ESTADOS = {
  propuesto:  { l: "Propuesto",  c: "#5F5E5A", dot: "#8E8E93" },
  aprobado:   { l: "Aprobado",   c: "#185FA5", dot: "#185FA5" },
  en_curso:   { l: "En curso",   c: "#3B6D11", dot: "#639922" },
  en_riesgo:  { l: "En riesgo",  c: "#854F0B", dot: "#BA7517" },
  completado: { l: "Completado", c: "#27500A", dot: "#34C759" },
  cancelado:  { l: "Cancelado",  c: "#A32D2D", dot: "#E24B4A" }
}
const PRIORIDADES = { baja: "Baja", media: "Media", alta: "Alta", critica: "Crítica" }
const SUCURSALES = [
  { id: "", l: "Transversal (todas)" },
  { id: "suc-la", l: "Los Ángeles" },
  { id: "suc-mp", l: "Maipú" },
  { id: "suc-lg", l: "La Granja" },
  { id: "suc-web", l: "Web" }
]
const TABS = [
  { k: "semana",      l: "Mi semana",   ic: "🎯" },
  { k: "equipo",      l: "Mi equipo",   ic: "👥" },
  { k: "objetivos",   l: "Objetivos",   ic: "🧭" },
  { k: "panel",       l: "Panel",       ic: "📊" },
  { k: "proyectos",   l: "Proyectos",   ic: "📋" },
  { k: "reuniones",   l: "Reuniones",   ic: "🗓" },
  { k: "rutinas",     l: "Rutinas",     ic: "↻" },
  { k: "informes",    l: "Informes",    ic: "📈" },
  { k: "organigrama", l: "Organigrama", ic: "🏛", admin: true }
]
// Tabs disponibles cuando el módulo corre embebido como "Gestión" dentro de una app de área
const TABS_EMBEBIDO = new Set(["semana", "equipo", "objetivos", "proyectos", "reuniones", "rutinas"])
const SUBTABS = [
  { k: "resumen",     l: "Resumen",     ic: "📌" },
  { k: "tareas",      l: "Tareas",      ic: "✅" },
  { k: "gantt",       l: "Gantt",       ic: "📅" },
  { k: "entregables", l: "Entregables", ic: "📎" },
  { k: "reuniones",   l: "Reuniones",   ic: "🗓" },
  { k: "informe",     l: "Informe",     ic: "📈" }
]
const BIT_IC = { comentario: "💬", cambio_estado: "🔄", derivacion: "↘", sistema: "⚙", entrega: "📎", aprobacion: "✅", rechazo: "⛔" }
const ETIPOS = { documento: "Documento", enlace: "Enlace", foto: "Foto", aprobacion: "Aprobación" }
const EESTADOS = {
  pendiente: { l: "Pendiente",   c: "#5F5E5A", bg: "#F2F2F7" },
  entregado: { l: "Por revisar", c: "#0C447C", bg: "#E6F1FB" },
  aprobado:  { l: "Aprobado",    c: "#27500A", bg: "#E1F5EE" },
  rechazado: { l: "Rechazado",   c: "#A32D2D", bg: "#FDEAEA" }
}
const ENT_FORM_VACIO = { nombre: "", descripcion: "", tipo: "documento", proyecto_id: "", tarea_id: "", fecha_limite: "" }
const REU_FORM_VACIO = { titulo: "", fecha: "", hora: "", lugar: "", proyecto_id: "", asistentes: [], resumen: "", tipo: "operativa", area: "", pauta: [], modo: "realizada", citar: true }
const TEMA_VACIO = { tema: "", acuerdo: "", responsable_id: "", corresponsables: [], fecha_compromiso: "", proyecto_id: "", estado: "no_iniciado", crear: true }
const RTIPOS = { operativa: "Reunión de trabajo", directorio: "Directorio" }
// Tipo de punto del acta: se traduce al estado con que nace (no agrega columnas a la BD)
const TEMA_TIPOS = {
  compromiso: { l: "Compromiso", ic: "🎯", c: "#0C447C", bg: "#E6F1FB", d: "Alguien hace algo, con plazo", estado: "no_iniciado" },
  decision:   { l: "Decisión",   ic: "✅", c: "#185FA5", bg: "#EAF2FB", d: "Se resolvió en la reunión: no lleva plazo", estado: "aprobada" },
  estandar:   { l: "Estándar",   ic: "♾", c: "#5F5E5A", bg: "#F2F2F7", d: "Regla de trabajo permanente: no vence", estado: "permanente" }
}
const tipoTema = t => t.estado === "aprobada" ? "decision" : t.estado === "permanente" ? "estandar" : "compromiso"
const temaConTexto = t => !!((t.tema || "").trim() || (t.acuerdo || "").trim())
// Qué le falta a un punto nuevo: "error" bloquea el guardado, "aviso" solo advierte
const faltaTema = t => {
  if (!temaConTexto(t) || tipoTema(t) !== "compromiso") return null
  if (!t.responsable_id) return { nivel: "aviso", x: "sin responsable" }
  if (!t.fecha_compromiso) return { nivel: "error", x: "falta fecha" }
  return null
}
const fechaLocal = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0")
const sumaDias = (base, n) => { const d = new Date(base + "T12:00:00"); d.setDate(d.getDate() + n); return fechaLocal(d) }
const finDeMes = base => { const d = new Date(base + "T12:00:00"); return fechaLocal(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12)) }
// Texto seguro para el PDF: la fuente estándar no trae emojis ni símbolos fuera de Latin-1
// Mismo patrón que Compras: el plugin se engancha a jsPDF; si no, se usa como función
const autoTable = (d, o) => typeof d.autoTable === "function" ? d.autoTable(o) : (autoTablePlugin.default || autoTablePlugin)(d, o)
const pdfTxt = s => String(s ?? "").replace(/[\u2013\u2014]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u2026/g, "...").replace(/\u2192/g, "->").replace(/\t/g, " ").replace(/[^\x0A\x20-\x7E\u00A0-\u00FF]/g, "").replace(/ +/g, " ").trim()
// Una MESA es una serie de gobierno instalada (comités + directorio). El resto son reuniones de trabajo.
const esMesaRaiz = r => !r.reunion_padre_id && (String(r.id).startsWith("REU-COM-") || r.id === "REU-DIR-SOCIOS-001" || /^comité\s/i.test(r.titulo || ""))
const TEMA_ESTADOS = {
  no_iniciado: { l: "No se ha iniciado", c: "#5F5E5A", dot: "#8E8E93" },
  en_curso:    { l: "En curso",          c: "#3B6D11", dot: "#639922" },
  cumplido:    { l: "Cumplido",          c: "#27500A", dot: "#34C759" },
  aprobada:    { l: "Aprobada",          c: "#185FA5", dot: "#185FA5" },
  permanente:  { l: "Permanente",        c: "#0C447C", dot: "#5A8FD0" }
}
const TEMA_CERRADOS = ["cumplido", "aprobada", "permanente"]   // no vencen, no envejecen, no castigan la tasa
/* ═══ ASUNTOS: grandes temas de la mesa con su bajada por punto ═══
   Un asunto (pmo_asuntos) agrupa puntos del acta (pmo_reunion_temas.asunto_id). Cada bajada es un punto
   normal —responsable, plazo, avances, plan de acción, reprogramación, escalamiento— y el asunto suma
   dueño, contexto, prioridad, fecha objetivo, novedades propias y un cierre con conclusión. */
const ASU_PRIOR = {
  alta:  { l: "Alta",  c: "#A32D2D", bg: "#FDEAEA", n: 0 },
  media: { l: "Media", c: "#854F0B", bg: "#fdf3e6", n: 1 },
  baja:  { l: "Baja",  c: "#5F5E5A", bg: "#F2F2F7", n: 2 }
}
const ASU_SALUD = {
  critico:  { l: "Crítico",           c: "#A32D2D", bg: "#FDEAEA", n: 0 },
  riesgo:   { l: "En riesgo",         c: "#854F0B", bg: "#fdf3e6", n: 1 },
  vacio:    { l: "Sin bajadas",       c: "#854F0B", bg: "#fdf3e6", n: 2 },
  listo:    { l: "Listo para cerrar", c: "#0C447C", bg: "#E6F1FB", n: 3 },
  ok:       { l: "En curso",          c: "#27500A", bg: "#E1F5EE", n: 4 },
  resuelto: { l: "Resuelto",          c: "#8E8E93", bg: "#F2F2F7", n: 5 }
}
const letraAsunto = i => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26) + 1) : "")
const ASUNTO_VACIO = () => ({ id: "ASU-" + uid(), titulo: "", contexto: "", responsable_id: "", prioridad: "media", fecha_objetivo: "", proyecto_id: "", verCtx: false })
// Propone bajadas desde un detalle escrito de corrido: "1) … 2) …", viñetas, saltos de línea, ".-" o ";"
const dividirBajadas = txt => {
  let s = String(txt || "").replace(/\r/g, "")
  s = s.replace(/(^|\s)(\d{1,2}|[a-hA-H])[).]\s+/g, "\n").replace(/\.\s*-\s+/g, ".\n").replace(/;\s+/g, "\n").replace(/(^|\n)\s*[-•·*]\s+/g, "\n")
  return s.split("\n").map(x => x.trim().replace(/^[-–—:,.;\s]+|[-–—:,.;\s]+$/g, "")).filter(x => x.length >= 3)
}
const textoCorto = (t, n = 70) => { const v = String((t && (t.tema || t.acuerdo)) || "").trim(); return v.length > n ? v.slice(0, n) + "…" : v }
const TESTADOS = {
  pendiente:   { l: "Pendiente",   c: "#5F5E5A", dot: "#8E8E93" },
  en_curso:    { l: "En curso",    c: "#3B6D11", dot: "#639922" },
  en_revision: { l: "En revisión", c: "#185FA5", dot: "#185FA5" },
  bloqueada:   { l: "Bloqueada",   c: "#A32D2D", dot: "#E24B4A" },
  completada:  { l: "Completada",  c: "#27500A", dot: "#34C759" }
}
const TAREA_FORM_VACIO = {
  titulo: "", descripcion: "", responsable_id: "",
  fecha_inicio: "", fecha_vencimiento: "", prioridad: "media",
  estado: "pendiente", avance_pct: 0, requiere_entregable: false, es_hito: false
}

const NAVY = "#16213e"
const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Display',system-ui,sans-serif"

const OBJ_ESTADOS = {
  activo:     { l: "Activo",      c: "#0C447C", bg: "#E6F1FB" },
  logrado:    { l: "Logrado",     c: "#27500A", bg: "#E1F5EE" },
  no_logrado: { l: "No logrado",  c: "#A32D2D", bg: "#FDEAEA" },
  pausado:    { l: "Pausado",     c: "#5F5E5A", bg: "#F2F2F7" }
}
const OBJ_UNIDADES = ["%", "CLP", "un", "d", "pts"]
const OBJ_FORM_VACIO = {
  nombre: "", descripcion: "", indicador: "", unidad: "%",
  valor_inicial: "", valor_meta: "", fecha_inicio: "", fecha_meta: "",
  responsable_id: "", area: "operacion", estado: "activo",
  frecuencia_dias: "15", fuente_dato: "", alcance: "empresa"
}
const OBJ_FREQ = [{ v: "7", l: "Semanal" }, { v: "15", l: "Quincenal" }, { v: "30", l: "Mensual" }, { v: "90", l: "Trimestral" }]
const OBJ_ALCANCE = { empresa: "Toda la empresa", area: "Un área", sucursal: "Una sucursal" }
/* ═══ MANUAL OPERATIVO — el método detrás de la app ═══ */
const AYUDA_FLUJO = [
  { n: "1", t: "La reunión produce compromisos", d: "Cada punto del acta queda con responsable y fecha. Regla de oro: si tiene responsable y fecha, no es del Directorio — se gestiona en un comité." },
  { n: "2", t: "El compromiso se abre en un plan de acción", d: "Tareas concretas con dueño y plazo. El % de avance del compromiso se calcula solo desde su plan: no se declara, se demuestra." },
  { n: "3", t: "La gestión se registra", d: "Avances, entregables y checklist quedan en la bitácora. Lo que no está registrado no existe: el sistema mide lo escrito, no lo conversado." },
  { n: "4", t: "El sistema persigue solo", d: "Todos los días a las 08:00 cada persona recibe UN correo con lo que vence hoy, lo vencido y lo sin movimiento. Nadie tiene que acordarse de cobrar." },
  { n: "5", t: "Lo estancado escala", d: "A las 08:15: un compromiso reprogramado 2 veces y vencido, con 21 días quieto, o 15 días vencido sin gestión, sube automáticamente a la jefatura. No es castigo: significa que faltan decisiones o recursos de otro nivel." },
  { n: "6", t: "La sesión se conduce con Modo Reunión", d: "El acta se ordena sola por urgencia (vencidos → sin movimiento → vence esta semana) y abre con la rendición nominal: prometido vs cumplido, persona por persona." },
  { n: "7", t: "Las metas se miden", d: "Cada meta es \"de X a Y para cuándo\", con dueño, cadencia y fuente del dato. El marcador dice en 5 segundos si vamos ganando o perdiendo, y la alineación muestra cuánto del trabajo empuja las metas." }
]
const AYUDA_CONCEPTOS = [
  ["Compromiso", "Un acuerdo de reunión con responsable y fecha. Vive en el acta de su serie y se arrastra de sesión en sesión hasta cumplirse."],
  ["Tarea", "La unidad de trabajo. Puede ser de un proyecto, del plan de acción de un compromiso, o directa. Tiene dueño, plazo y avance."],
  ["Plan de acción", "Las tareas que demuestran el avance de un compromiso. El % del compromiso se calcula desde aquí automáticamente."],
  ["Serie y sesión", "Cada comité o mesa es una serie; cada encuentro es una sesión. Los compromisos abiertos pasan solos a la sesión siguiente (arrastre)."],
  ["Vencido", "Pasó su fecha comprometida y sigue abierto. Aparece en rojo y encabeza el Modo Reunión."],
  ["Sin movimiento 🔕", "Lleva 14+ días sin ningún registro de avance. Compromiso quieto es compromiso en riesgo."],
  ["Reprogramación ⟳", "Mover un plazo es legítimo, pero exige motivo y queda contado: \"reprogramado 2×\" es información pública en la mesa."],
  ["Escalamiento ⬆", "La única vía formal entre niveles: lo que un nivel no resuelve sube al siguiente con motivo y correo. Lo cierra el jefe que lo recibió."],
  ["Permanente", "Un estándar de trabajo continuo (ej: supervisión de conducta). No vence, no envejece y no castiga la tasa de cumplimiento."],
  ["Cumplido vs Aprobada", "Cumplido: se hizo lo comprometido. Aprobada: el punto era una decisión y quedó tomada; no requería ejecución."],
  ["Meta (de X a Y)", "Objetivo trimestral medible con dueño: \"exactitud de inventario de 50% a 70% al 16-09\". Pocas: si hay más de 5, ninguna es crucial."],
  ["Medición y cadencia", "Cada meta declara cada cuánto se mide y de dónde sale el número. Solo su responsable (o gerencia) registra mediciones. Meta sin medir = meta sin gestionar."],
  ["Alineación / Torbellino", "% de iniciativas activas que empujan una meta. El resto es torbellino: trabajo real que no mueve las metas del trimestre."],
  ["Rendición nominal", "El tablero del Modo Reunión: cumplidos/total, vencidos y reprogramaciones por persona, de peor a mejor. El compromiso tiene peso público."],
  ["Regla de oro", "Si un punto tiene responsable y fecha, va a un comité. El Directorio decide y asigna; no hace seguimiento de tareas."],
  ["Niveles de reunión", "Directorio (mensual · gobierno) → Comité de Gestión (semanal · coordina entre áreas) → Comités de área (operan) → Huddles diarios (10 min, sin acta)."],
  ["Eliminación con huella 🗑", "Borrar archiva, no destruye: queda quién, cuándo y por qué en la bitácora de eliminaciones. Gerencia puede restaurar (↩)."],
  ["Avisar y agendar 📧", "Desde una tarea: correo al responsable con link directo, copia a ti y evento en su calendario. El aviso queda como gestión en la bitácora."],
  ["Pauta y citación 📅", "La próxima sesión se agenda con fecha, convocados y pauta (tema, quién expone y minutos). La citación llega por correo con los compromisos que cada uno debe rendir."],
  ["Asuntos y bajadas 📂", "Un gran tema de la mesa se registra como asunto: dueño, prioridad, contexto y fecha objetivo. Debajo van sus bajadas (A.1, A.2…), cada una con responsable y plazo, y se siguen una por una. El asunto muestra cuántas se cerraron y cuáles vencieron, guarda sus novedades y se cierra con una conclusión. Un compromiso que traía varias acciones en su detalle se desglosa desde su menú ⋯."],
  ["Asistencia y quórum", "Al iniciar la sesión los convocados quedan presentes: se marca quién faltó. En los comités el quórum usa el mínimo del reglamento."],
  ["Salud del proyecto ●", "Se calcula sola desde las tareas: vencidas, hitos atrasados, bloqueadas y avance vs tiempo transcurrido. No cambia el estado: lo alerta, y con un clic lo marcas En riesgo."],
  ["Buscador 🔍", "Ctrl+K (o Cmd+K) busca en proyectos, tareas, compromisos y actas que puedes ver, y abre el resultado directo."]
]
const AYUDA_TABS = [
  ["🎯 Mi semana", "Tu día en una pantalla: agenda de Google, tareas vencidas, de esta semana y tus compromisos. Aquí se trabaja a diario — completa, registra avances o reprograma."],
  ["🧭 Objetivos", "El marcador de la empresa: las metas \"de X a Y\", su semáforo y la alineación. El responsable de cada meta registra su medición aquí."],
  ["📊 Panel", "La foto ejecutiva del portafolio: proyectos por estado, avance y responsables."],
  ["📋 Proyectos", "Los proyectos con sus tareas, subtareas, entregables y bitácora. Desde la ficha de una tarea puedes avisar y agendar por correo."],
  ["🗓 Reuniones", "Las series de cada comité y sus actas. Aquí vive el método: compromisos con plan de acción, arrastre entre sesiones y el ▶ Modo Reunión para conducir. Las sesiones se agendan con pauta y citación, y el acta se envía por correo con los compromisos de cada uno."],
  ["📈 Informes", "Cumplimiento por responsable y por proyecto, exportable a Excel. Gerencia además audita las eliminaciones."],
  ["🏢 Organigrama", "Quién reporta a quién. Define la ruta del escalamiento automático: lo estancado sube por esta estructura."]
]
const GUIA_TABS = {
  semana:     "Esto es tuyo y solo tuyo: lo que vence, lo que prometiste y tu agenda. Trabaja de arriba hacia abajo.",
  objetivos:  "¿Vamos ganando o perdiendo? La marca negra en la barra dice dónde deberíamos ir hoy.",
  panel:      "La foto del portafolio. El avance de cada proyecto se calcula solo desde sus tareas.",
  proyectos:  "Abre un proyecto para ver tareas y entregables. En la ficha de una tarea: 📧 avisar y agendar.",
  equipo:     "Lo de las personas que te reportan (según el organigrama): qué tienen abierto, qué está vencido y qué te escalaron. Solo lectura: cada uno gestiona lo suyo.",
  rutinas:    "Tareas que se repiten solas: define qué, quién y cada cuánto. El sistema crea la tarea del día temprano, antes del correo diario, y aparece en Mi semana.",
  reuniones:  "Cada comité es una serie. Los grandes temas van como asuntos con su bajada por punto. Agenda la próxima sesión con pauta y citación, conduce con ▶ Modo Reunión y al cerrar envía el acta.",
  informes:   "Prometido vs cumplido, por persona y por proyecto. Lo que se mide, mejora.",
  organigrama:"Esta estructura define hacia dónde escala lo estancado: cada quien responde a su jefatura."
}
const FORM_VACIO = {
  nombre: "", objetivo: "", objetivo_id: "", descripcion: "", area: "operacion",
  patrocinador_id: "", responsable_id: "", sucursal_id: "",
  prioridad: "media", estado: "propuesto", avance_pct: 0,
  fecha_inicio: "", fecha_fin_obj: ""
}

const fFecha = d => {
  if (!d) return "—"
  const [a, m, dd] = String(d).slice(0, 10).split("-")
  return `${dd}/${m}/${a.slice(2)}`
}
const fFechaHora = ts => {
  if (!ts) return ""
  const [f, h] = String(ts).split("T")
  return fFecha(f) + " " + (h || "").slice(0, 5)
}
const atrasado = p =>
  p.fecha_fin_obj && p.fecha_fin_obj < hoy() &&
  !["completado", "cancelado"].includes(p.estado)

/* ═══ Enlaces directos, sesiones, pauta y salud de proyecto ═══ */
// Abren la app Proyectos en el punto exacto (formato #go de core/deeplink.js: sobrevive al login)
const APP_URL = "https://outletdepuertas-erp.netlify.app"
const linkPmo = (tab, params) => APP_URL + "/#go/proyectos/" + tab + (params ? "?" + new URLSearchParams(params).toString() : "")
let dlConsumido = false   // el enlace de entrada se usa una sola vez por carga de página
// Una sesión está "programada" (aún no ocurre) o "realizada". Sin la columna estado, se deduce de la fecha.
const estadoReu = r => (r && r.estado) || (r && r.fecha && r.fecha > hoy() ? "programada" : "realizada")
// Presentes: si nunca se registró la asistencia, los convocados cuentan como presentes (actas antiguas)
const presentesDe = r => Array.isArray(r && r.presentes) ? r.presentes : (Array.isArray(r && r.asistentes) ? r.asistentes : [])
const pautaDe = r => Array.isArray(r && r.pauta) ? r.pauta : []
const limpiarPauta = arr => (Array.isArray(arr) ? arr : []).filter(x => String(x.texto || "").trim()).map(x => ({
  id: x.id || ("PA-" + uid()), texto: String(x.texto).trim(), resp: x.resp || "",
  min: Number(x.min) > 0 ? Math.round(Number(x.min)) : null, tratado: !!x.tratado
}))
const DIA_CORTO = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"]
const fDia = f => { if (!f) return "—"; const d = new Date(String(f).slice(0, 10) + "T12:00:00"); return DIA_CORTO[d.getDay()] + " " + fFecha(f).slice(0, 5) }
const fDiaRel = f => f === hoy() ? "Hoy" : f === sumaDias(hoy(), 1) ? "Mañana" : fDia(f)
const difDias = (a, b) => Math.round((new Date(String(b).slice(0, 10) + "T12:00:00") - new Date(String(a).slice(0, 10) + "T12:00:00")) / 86400000)
// Salud calculada desde las tareas: no cambia el estado del proyecto, lo alerta con sus motivos
const SALUD = {
  ok:      { l: "En plazo",  c: "#27500A", bg: "#E1F5EE", n: 0 },
  riesgo:  { l: "En riesgo", c: "#854F0B", bg: "#fdf3e6", n: 1 },
  critico: { l: "Crítico",   c: "#A32D2D", bg: "#FDEAEA", n: 2 },
  cerrado: { l: "Cerrado",   c: "#8E8E93", bg: "#F2F2F7", n: -1 }
}
function calcSalud(p, tp) {
  if (!p || ["completado", "cancelado"].includes(p.estado)) return { k: "cerrado", motivos: [] }
  const h = hoy()
  const lista = tp || []
  const abiertas = lista.filter(t => t.estado !== "completada")
  const venc = abiertas.filter(t => t.fecha_vencimiento && t.fecha_vencimiento < h)
  const hitos = venc.filter(t => t.es_hito)
  const bloq = abiertas.filter(t => t.estado === "bloqueada")
  const motivos = []
  let n = 0
  if (p.fecha_fin_obj && p.fecha_fin_obj < h) { motivos.push("pasó su fecha de término (" + fFecha(p.fecha_fin_obj) + ")"); n = 2 }
  if (hitos.length) { motivos.push(hitos.length + " hito(s) vencido(s)"); n = 2 }
  if (venc.length) { motivos.push(venc.length + " tarea(s) vencida(s)"); n = Math.max(n, venc.length >= 3 ? 2 : 1) }
  if (bloq.length) { motivos.push(bloq.length + " tarea(s) bloqueada(s)"); n = Math.max(n, 1) }
  if (lista.length && ["aprobado", "en_curso", "en_riesgo"].includes(p.estado) && p.fecha_inicio && p.fecha_fin_obj && p.fecha_inicio < h && h <= p.fecha_fin_obj) {
    const tot = difDias(p.fecha_inicio, p.fecha_fin_obj)
    if (tot > 0) {
      const esp = Math.round(100 * difDias(p.fecha_inicio, h) / tot), av = Math.round(Number(p.avance_pct) || 0)
      if (esp - av >= 25) { motivos.push("avance " + av + "% vs " + esp + "% esperado a hoy"); n = Math.max(n, 1) }
    }
  }
  return { k: n === 2 ? "critico" : n === 1 ? "riesgo" : "ok", motivos }
}
// Estilo común de tablas PDF (actas e informes)
const ESTILO_PDF = {
  theme: "grid", margin: { left: 14, right: 14, bottom: 16 },
  styles: { font: "helvetica", fontSize: 8.6, cellPadding: 1.9, textColor: [28, 28, 30], lineColor: [222, 226, 236], lineWidth: 0.2, valign: "top", overflow: "linebreak" },
  headStyles: { fillColor: [22, 33, 62], textColor: 255, fontStyle: "bold", fontSize: 8.4 },
  alternateRowStyles: { fillColor: [248, 249, 252] },
  didParseCell: d => {
    if (d.section !== "body") return
    const v = String(d.cell.raw || "")
    if (v.startsWith("Vencid")) { d.cell.styles.textColor = [163, 45, 45]; d.cell.styles.fontStyle = "bold" }
    if (v === "Cumplido" || v === "Completada") { d.cell.styles.textColor = [39, 80, 10]; d.cell.styles.fontStyle = "bold" }
  }
}

// Enlace de evento prellenado de Google Calendar (mismo mecanismo que usa Compras)
function linkCalendar({ titulo, fecha, detalles, correo }) {
  if (!fecha) return null
  const f = String(fecha).slice(0, 10)
  const d1 = f.replace(/-/g, "")
  const dd = new Date(f + "T00:00:00"); dd.setDate(dd.getDate() + 1)
  const d2 = fechaLocal(dd).replace(/-/g, "")
  const inv = correo && correo.includes("@") ? "&add=" + encodeURIComponent(correo) : ""
  return "https://calendar.google.com/calendar/r/eventedit?text=" + encodeURIComponent(titulo || "Tarea") +
    "&dates=" + d1 + "/" + d2 + "&details=" + encodeURIComponent(detalles || "") + inv + "&trp=false"
}

/* ═══ COMPONENTE RAÍZ ═══ */
export function ProyectosApp({ cu, setAppActual, embedded = false, area = null }) {
  const [tab, setTab] = useState(() => {
    try {
      if (!embedded && !dlConsumido && deepLink && deepLink.app === "proyectos" && TABS.some(x => x.k === deepLink.modulo && !x.admin)) return deepLink.modulo
      const t = localStorage.getItem(embedded ? "pmo_tab_emb" : "pmo_tab")
      const valida = TABS.some(x => x.k === t) && (!embedded || TABS_EMBEBIDO.has(t))
      return valida ? t : "semana"  // guard: tabs antiguas guardadas no rompen la vista
    } catch (e) { return "semana" }
  })
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  )
  const [verificando, setVerificando] = useState(true)
  const [tieneAcceso, setTieneAcceso] = useState(false)
  const [capsReady, setCapsReady] = useState(false)

  const [proyectos, setProyectos] = useState([])
  const [objetivos, setObjetivos] = useState([])
  const [objMed, setObjMed] = useState([])
  const [showObj, setShowObj] = useState(false)
  const [objForm, setObjForm] = useState(OBJ_FORM_VACIO)
  const [objEdit, setObjEdit] = useState(null)
  const [objBusy, setObjBusy] = useState(false)
  const [showMedir, setShowMedir] = useState(null)
  const [medForm, setMedForm] = useState({ valor: "", fecha: "", nota: "", evidencia: "" })
  const [usuarios, setUsuarios] = useState([])
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState(null)

  const [fArea, setFArea] = useState("")
  const [fEstado, setFEstado] = useState("")
  const [fTexto, setFTexto] = useState("")
  const [sortKey, setSortKey] = useState("created_at")
  const [sortDir, setSortDir] = useState(-1)

  const [showForm, setShowForm] = useState(false)
  const [editando, setEditando] = useState(null)     // objeto proyecto en edición (o null)
  const [form, setForm] = useState(FORM_VACIO)
  const [guardando, setGuardando] = useState(false)
  const [bitacora, setBitacora] = useState([])
  const [bitLoading, setBitLoading] = useState(false)
  // Tareas
  const [tareas, setTareas] = useState([])
  const [tareaVista, setTareaVista] = useState("proyecto")
  const [tareaProyId, setTareaProyId] = useState("")
  const [showTarea, setShowTarea] = useState(false)
  const [editandoTarea, setEditandoTarea] = useState(null)
  const [tareaCtx, setTareaCtx] = useState({ proyecto_id: "", tarea_padre_id: null, tema_id: null })
  const [tareaForm, setTareaForm] = useState(TAREA_FORM_VACIO)
  const [guardandoTarea, setGuardandoTarea] = useState(false)
  // Organigrama
  const [orgEdit, setOrgEdit] = useState({})
  const [orgBase, setOrgBase] = useState({})
  const [orgFiltro, setOrgFiltro] = useState("")
  const [orgSaving, setOrgSaving] = useState(false)
  // Historial y comentarios de tarea
  const [tareaBitacora, setTareaBitacora] = useState([])
  const [tareaBitLoading, setTareaBitLoading] = useState(false)
  const [comentario, setComentario] = useState("")
  const [comentando, setComentando] = useState(false)
  // Carga rápida
  const [showRapida, setShowRapida] = useState(false)
  const [rapidaText, setRapidaText] = useState("")
  const [rapidaResp, setRapidaResp] = useState("")
  const [rapidaVence, setRapidaVence] = useState("")
  const [rapidaSaving, setRapidaSaving] = useState(false)
  // Gantt
  const [ganttProyId, setGanttProyId] = useState("")
  const [vistaPanel, setVistaPanel] = useState("tarjetas")
  // Entregables
  const [entregables, setEntregables] = useState([])
  const [entProyFiltro, setEntProyFiltro] = useState("")
  const [entEstadoFiltro, setEntEstadoFiltro] = useState("")
  const [showEnt, setShowEnt] = useState(false)
  const [entForm, setEntForm] = useState(ENT_FORM_VACIO)
  const [entSaving, setEntSaving] = useState(false)
  const [showEntrega, setShowEntrega] = useState(false)
  const [entSel, setEntSel] = useState(null)
  const [entFile, setEntFile] = useState(null)
  const [entUrl, setEntUrl] = useState("")
  const [entregando, setEntregando] = useState(false)
  const [showRevision, setShowRevision] = useState(false)
  const [entComent, setEntComent] = useState("")
  const [revisando, setRevisando] = useState(false)
  // Workspace de proyecto
  const [proyOpen, setProyOpen] = useState(null)
  const [subTab, setSubTab] = useState("resumen")
  // Checklist de cumplimiento
  const [checklist, setChecklist] = useState([])
  const [chkNuevo, setChkNuevo] = useState("")
  const [chkBusy, setChkBusy] = useState(false)
  // Reuniones
  const [reuniones, setReuniones] = useState([])
  const [reunionTemas, setReunionTemas] = useState([])
  const [showReunion, setShowReunion] = useState(false)
  const [reunionSel, setReunionSel] = useState(null)
  const [reunionForm, setReunionForm] = useState(REU_FORM_VACIO)
  const [temasNuevos, setTemasNuevos] = useState([])
  const [reuSaving, setReuSaving] = useState(false)
  const [nuevoPadreId, setNuevoPadreId] = useState(null)
  const [reuMas, setReuMas] = useState(false)           // datos secundarios de la sesión (tipo, área, proyecto, resumen)
  const [showImport, setShowImport] = useState(false)
  const [importFile, setImportFile] = useState(null)
  const [importText, setImportText] = useState("")
  const [importSerie, setImportSerie] = useState("")
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState("")
  const [reuVista, setReuVista] = useState("actas")
  const [temaAvances, setTemaAvances] = useState([])
  const [temaOpen, setTemaOpen] = useState(null)
  const [avanceTxt, setAvanceTxt] = useState("")
  const [avBusy, setAvBusy] = useState(false)
  const [segTema, setSegTema] = useState(null)
  const [cumplidosOpen, setCumplidosOpen] = useState(false)
  const [fijosOpen, setFijosOpen] = useState(true)
  const [editTema, setEditTema] = useState(null)        // acuerdo guardado que se está corrigiendo
  const [editForm, setEditForm] = useState({ tema: "", acuerdo: "", responsable_id: "", fecha: "" })
  const [editBusy, setEditBusy] = useState(false)
  const [editHead, setEditHead] = useState(true)
  const [modoReunion, setModoReunion] = useState(false)
  const [verSenales, setVerSenales] = useState(false)
  const [showAyuda, setShowAyuda] = useState(false)
  const [showOnboard, setShowOnboard] = useState(() => { if (embedded) return false; try { return !localStorage.getItem("pmo_onboard_v1") } catch (e) { return false } })
  const cerrarOnboard = irManual => {
    try { localStorage.setItem("pmo_onboard_v1", "1") } catch (e) { }
    setShowOnboard(false)
    if (irManual) { setAyudaSec("flujo"); setShowAyuda(true) }
  }
  const [ayudaSec, setAyudaSec] = useState("flujo")
  const [guiaOculta, setGuiaOculta] = useState(() => { try { return JSON.parse(localStorage.getItem("pmo_guia_oculta") || "{}") } catch (e) { return {} } })
  const ocultarGuia = k => setGuiaOculta(g => { const n = { ...g, [k]: true }; try { localStorage.setItem("pmo_guia_oculta", JSON.stringify(n)) } catch (e) { }; return n })
  const [reprog, setReprog] = useState(null)
  const [elimTema, setElimTema] = useState(null)
  const [elimMotivo, setElimMotivo] = useState("")
  const [elimBusy, setElimBusy] = useState(false)
  const [verElim, setVerElim] = useState(false)
  const [elimLog, setElimLog] = useState([])
  const [menuTema, setMenuTema] = useState(null)
  const [derivaTema, setDerivaTema] = useState(null)
  const [resolverEsc, setResolverEsc] = useState(null)      // guía: resolver escalamiento
  const [resTexto, setResTexto] = useState("")
  const [estConfirm, setEstConfirm] = useState(null)         // guía: cierre de estado {t, v}
  const [estNota, setEstNota] = useState("")
  const [derivaSel, setDerivaSel] = useState("")
  const [derivaBusy, setDerivaBusy] = useState(false)
  const [elimTarea, setElimTarea] = useState(null)
  const [elimTareaMotivo, setElimTareaMotivo] = useState("")
  const [restBusy, setRestBusy] = useState("")
  const [restConfirm, setRestConfirm] = useState("")
  const [archReu, setArchReu] = useState(null)          // reunión a archivar
  const [archMotivo, setArchMotivo] = useState("")
  const [envioBusy, setEnvioBusy] = useState(false)
  const [reprogForm, setReprogForm] = useState({ fecha: "", motivo: "" })
  const [reprogBusy, setReprogBusy] = useState(false)
  const [planOpen, setPlanOpen] = useState(null)
  const [planAdd, setPlanAdd] = useState({ padreId: null, titulo: "", resp: "", fecha: "" })
  const [planBusy, setPlanBusy] = useState(false)
  const [cfgSys, setCfgSys] = useState({})
  const [comites, setComites] = useState([])   // reglamento de comités (app Procesos · prc_comites), solo lectura
  const [agenda, setAgenda] = useState(null)
  const [agendaMsg, setAgendaMsg] = useState("")
  const [agendaTareas, setAgendaTareas] = useState([])
  const [showCampana, setShowCampana] = useState(false)
  const [showRapidaMia, setShowRapidaMia] = useState(false)
  const [rmForm, setRmForm] = useState({ titulo: "", resp: "", fecha: "" })
  const [rmBusy, setRmBusy] = useState(false)
  // Planificación de reuniones, envíos, búsqueda y recargas silenciosas
  const [reuExt, setReuExt] = useState(false)      // columnas de planificación (estado, pauta, presentes, envíos) disponibles en la BD
  const [sesForm, setSesForm] = useState(null)     // próxima sesión de una serie: agendarla o crearla ahora
  const [pautaEdit, setPautaEdit] = useState([])   // pauta del acta abierta
  const [pautaEditando, setPautaEditando] = useState(false)
  const [envio, setEnvio] = useState(null)         // confirmar envío por correo: { tipo: "citacion" | "acta", r, dest }
  const [envBusy, setEnvBusy] = useState(false)
  const [showBuscar, setShowBuscar] = useState(false)
  const [sync, setSync] = useState(false)          // recarga silenciosa en curso
  const cargadoRef = useRef(false)
  const snapRef = useRef({})
  // Asuntos: grandes temas del acta con su bajada por punto
  const [asuExt, setAsuExt] = useState(false)               // tablas de asuntos disponibles en la BD
  const [asuntos, setAsuntos] = useState([])
  const [asuAvances, setAsuAvances] = useState([])
  const [asuntosNuevos, setAsuntosNuevos] = useState([])     // asuntos que se están creando en el acta abierta
  const [asuCerrOpen, setAsuCerrOpen] = useState(null)       // asunto con sus bajadas cerradas desplegadas
  const [asuBitOpen, setAsuBitOpen] = useState(null)         // asunto con su bitácora de novedades abierta
  const [asuNovTxt, setAsuNovTxt] = useState("")
  const [asuResOpen, setAsuResOpen] = useState(false)        // asuntos resueltos desplegados
  const [asuForm, setAsuForm] = useState(null)               // editar asunto
  const [asuCierre, setAsuCierre] = useState(null)           // cerrar (con conclusión) o reabrir (con motivo)
  const [asuElim, setAsuElim] = useState(null)               // eliminar la agrupación
  const [moverT, setMoverT] = useState(null)                 // agrupar un punto en un asunto
  const [desglose, setDesglose] = useState(null)             // desglosar un compromiso en asunto con bajadas
  const [asuBusy, setAsuBusy] = useState(false)
  const asuGuardadosRef = useRef(new Set())                  // asuntos ya insertados si un guardado falla a mitad

  /* ── Verificación de acceso + precarga de capabilities ── */
  useEffect(() => {
    let cancel = false
    const init = async () => {
      try {
        await preloadCaps(cu, 'proyectos')
        if (!cancel) setCapsReady(true)
        // Embebido como "Gestión": el acceso lo dio la app anfitriona; no se exige acceso a la app Proyectos
        if (embedded) { if (!cancel) setTieneAcceso(true); return }
        const { data, error } = await supabase
          .from('usuario_acceso')
          .select('app_codigo')
          .eq('usuario_id', cu.id)
          .eq('app_codigo', 'proyectos')
          .eq('activo', true)
          .maybeSingle()
        if (cancel) return
        if (error || !data) setTieneAcceso(cu.rol === 'admin' || cu.rol === 'dir_general')
        else setTieneAcceso(true)
      } catch (e) {
        if (!cancel) setTieneAcceso(cu.rol === 'admin' || cu.rol === 'dir_general')
      } finally {
        if (!cancel) setVerificando(false)
      }
    }
    init()
    return () => { cancel = true }
  }, [cu.id, cu.rol])

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768)
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])

  useEffect(() => { try { localStorage.setItem(embedded ? "pmo_tab_emb" : "pmo_tab", tab) } catch (e) { } }, [tab, embedded])

  /* ── Formularios: cerrar con cambios sin guardar pide confirmación (antes un clic afuera borraba lo escrito) ── */
  const snapDe = v => JSON.stringify(v ?? null)
  useEffect(() => { if (showForm) snapRef.current.proy = snapDe(form) }, [showForm, editando])
  useEffect(() => { if (showTarea) snapRef.current.tarea = snapDe([tareaForm, comentario]) }, [showTarea, editandoTarea])
  useEffect(() => { if (showRapida) snapRef.current.rap = snapDe(rapidaText) }, [showRapida])
  useEffect(() => { if (showObj) snapRef.current.obj = snapDe(objForm) }, [showObj, objEdit])
  useEffect(() => { if (showRapidaMia) snapRef.current.rm = snapDe(rmForm) }, [showRapidaMia])
  useEffect(() => { if (showEnt) snapRef.current.ent = snapDe(entForm) }, [showEnt])
  useEffect(() => { if (editTema) snapRef.current.edt = snapDe(editForm) }, [editTema])
  useEffect(() => { if (reprog) snapRef.current.rep = snapDe(reprogForm) }, [reprog])
  useEffect(() => { if (segTema) snapRef.current.seg = snapDe("") }, [segTema && segTema.id])
  const cerrarForm = (k, v, fn) => {
    const s = snapRef.current[k]
    if (s !== undefined && s !== snapDe(v) && !window.confirm("Tienes cambios sin guardar.\n\n¿Cerrar y perderlos?")) return
    delete snapRef.current[k]
    fn()
  }

  /* ── Mensajes: se cierran solos a los 4s ── */
  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 4000)
    return () => clearTimeout(t)
  }, [msg])

  /* ── Agenda real del usuario desde su Google Calendar ── */
  useEffect(() => {
    if (tab !== "semana" || cfgSys.gcal_activo !== "true") return
    let cancel = false
    const correo = (usuarios.find(u => u.id === cu.id) || {}).correo || cu.correo
    if (!correo) return
    ;(async () => {
      try {
        const { data, error } = await supabase.functions.invoke('google-calendar', { body: { accion: "listar", correo, fecha: hoy() } })
        if (error) throw error
        if (!cancel) {
          setAgenda((data && data.eventos) || [])
          setAgendaTareas((data && data.tareas) || [])
          setAgendaMsg(data && data.tareasError ? "tasks_no_autorizado" : "")
        }
      } catch (e) { if (!cancel) { setAgenda([]); setAgendaTareas([]); setAgendaMsg("No se pudo leer tu agenda de Google.") } }
    })()
    return () => { cancel = true }
  }, [tab, cfgSys.gcal_activo, cu.id, usuarios])

  /* ── El acta abierta se refresca con cada recarga ── */
  useEffect(() => {
    if (!reunionSel) return
    const f = reuniones.find(x => x.id === reunionSel.id)
    if (f && f !== reunionSel) {
      if (JSON.stringify(limpiarPauta(pautaEdit)) === JSON.stringify(limpiarPauta(pautaDe(reunionSel)))) setPautaEdit(pautaDe(f))
      setReunionSel(f)
    }
  }, [reuniones])

  /* ── El compromiso en seguimiento se refresca con cada recarga ── */
  useEffect(() => {
    if (!segTema) return
    const f = reunionTemas.find(x => x.id === segTema.id)
    if (f && f !== segTema) setSegTema(f)
  }, [reunionTemas])

  /* ── El proyecto abierto se refresca con cada recarga de datos ── */
  useEffect(() => {
    if (!proyOpen) return
    const f = proyectos.find(x => x.id === proyOpen.id)
    if (!f || (!esGlobal && !participaProy(f))) setProyOpen(null)
    else if (f !== proyOpen) setProyOpen(f)
  }, [proyectos])

  /* ── Carga de datos ── */
  // PostgREST entrega como máximo 1.000 filas por consulta (ajuste por defecto de Supabase): un .limit(20000) no lo cambia.
  // Se pagina para no perder registros en silencio cuando una tabla pasa las 1.000 filas.
  const traerTodo = async mk => {
    let out = []
    for (let i = 0; i < 60000; i += 1000) {
      const { data, error } = await mk().range(i, i + 999)
      if (error) return { data: null, error }
      out = out.concat(data || [])
      if (!data || data.length < 1000) break
    }
    return { data: out, error: null }
  }
  const qTareas = () => traerTodo(() => supabase.from('pmo_tareas').select('*').order('orden').order('created_at', { ascending: true }).order('id'))
  const qReus = () => traerTodo(() => supabase.from('pmo_reuniones').select('*').order('fecha', { ascending: false }).order('id'))
  const qTemas = () => traerTodo(() => supabase.from('pmo_reunion_temas').select('*').order('orden').order('id'))
  const qAvances = () => traerTodo(() => supabase.from('pmo_tema_avances').select('*').order('created_at', { ascending: false }).order('id'))
  const qAsuntos = () => traerTodo(() => supabase.from('pmo_asuntos').select('*').order('orden').order('created_at', { ascending: true }).order('id'))
  const qAsuAv = () => traerTodo(() => supabase.from('pmo_asunto_avances').select('*').order('created_at', { ascending: false }).order('id'))
  const aplicarReu = (rt, rr, rm, ra, rs, rsa) => {
    if (rt.data) setTareas(rt.data.filter(t => !t.eliminado_en))
    if (rr.data && rm.data) {
      const reuArch = new Set(rr.data.filter(r => r.eliminado_en).map(r => r.id))
      setReuniones(rr.data.filter(r => !r.eliminado_en))
      setReunionTemas(rm.data.filter(t => !t.eliminado_en && !reuArch.has(t.reunion_id)))
      // Sin las tablas de asuntos (SQL no corrido) el acta sigue funcionando como antes
      if (rs) { if (rs.data) { setAsuntos(rs.data.filter(a => !a.eliminado_en && !reuArch.has(a.reunion_id))); setAsuExt(true) } else { setAsuntos([]); setAsuExt(false) } }
    }
    if (ra.data) setTemaAvances(ra.data)
    if (rsa && rsa.data) setAsuAvances(rsa.data)
  }
  // cargar('reu'): recarga solo reuniones, acuerdos, avances y tareas, sin el "Cargando..." general (lo usan las acciones del acta)
  const cargar = async solo => {
    if (solo === 'reu') {
      setSync(true)
      try {
        const [rt, rr, rm, ra, rs, rsa] = await Promise.all([qTareas(), qReus(), qTemas(), qAvances(), qAsuntos(), qAsuAv()])
        const err = rr.error || rm.error
        if (err) throw err
        aplicarReu(rt, rr, rm, ra, rs, rsa)
      } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setSync(false) }
      return
    }
    // Solo la primera carga muestra "Cargando...": las siguientes son silenciosas y la pantalla no parpadea
    if (!cargadoRef.current) setLoading(true); else setSync(true)
    try {
      const [rp, ru, rt, re, rc, rr, rm, ra, ro, rom, rs, rsa] = await Promise.all([
        supabase.from('pmo_proyectos').select('*').order('created_at', { ascending: false }).limit(2000),
        supabase.from('usuarios').select('id,nombre,correo,reporta_a').order('nombre'),
        qTareas(),
        traerTodo(() => supabase.from('pmo_entregables').select('*').order('created_at', { ascending: false }).order('id')),
        traerTodo(() => supabase.from('pmo_checklist').select('*').order('orden').order('id')),
        qReus(), qTemas(), qAvances(),
        supabase.from('pmo_objetivos').select('*').order('orden').limit(200),
        traerTodo(() => supabase.from('pmo_objetivo_mediciones').select('*').order('fecha', { ascending: false }).order('id')),
        qAsuntos(), qAsuAv()
      ])
      if (rp.error) throw rp.error
      setProyectos(rp.data || [])
      setUsuarios(ru.data || [])
      setEntregables(re.data || [])
      setChecklist(rc.data || [])
      aplicarReu({ data: rt.data || [] }, { data: rr.data || [] }, { data: rm.data || [] }, { data: ra.data || [] }, rs, rsa)
      setObjetivos(ro.error ? [] : (ro.data || []))     // si la Fase 9 no está corrida, el módulo queda vacío sin romper
      setObjMed(rom.error ? [] : (rom.data || []))
      try {
        const { data: cfg } = await supabase.from('config_sistema').select('clave,valor')
        const m = {}; (cfg || []).forEach(c => { m[c.clave] = c.valor })
        setCfgSys(m)
      } catch (e) { /* config no disponible: integraciones opcionales quedan apagadas */ }
      try {
        const { data: cm } = await supabase.from('prc_comites').select('codigo,nombre,proposito,integrantes,secretario,responsable,quorum_min,periodicidad,dia_semana,hora_inicio,hora_fin,lugar,orden_dia_estandar,duracion_min')
        setComites(cm || [])
      } catch (e) { /* sin reglamento disponible: el acta funciona igual */ }
      if (!cargadoRef.current) {
        // ¿Ya corrió el SQL de planificación de reuniones? Sin esas columnas la app sigue funcionando como antes
        try {
          const { error: eX } = await supabase.from('pmo_reuniones').select('id,estado,pauta,presentes,citacion_enviada_en,acta_enviada_en').limit(1)
          setReuExt(!eX)
        } catch (e) { setReuExt(false) }
      }
      const ob = {}; (ru.data || []).forEach(u => { ob[u.id] = u.reporta_a || "" })
      setOrgBase(ob); setOrgEdit(ob)
    } catch (e) {
      setMsg({ t: "error", x: e.message })
    } finally {
      cargadoRef.current = true
      setLoading(false); setSync(false)
    }
  }
  useEffect(() => { if (tieneAcceso) cargar() }, [tieneAcceso])

  /* ── Enlaces directos (correos y "Copiar enlace"): #go/proyectos/<tab>?tarea=|reunion=|tema=|proyecto=
     También acepta el formato antiguo ?tarea=TSK-xxx de los correos ya enviados. Se usa una sola vez por carga. ── */
  const destinoRef = useRef(null)
  if (destinoRef.current === null) {
    const d = {}
    try {
      if (!embedded && !dlConsumido) {
        if (deepLink && deepLink.app === "proyectos") Object.assign(d, deepLink.params || {})
        const sp = new URLSearchParams(window.location.search)
        ;["tarea", "reunion", "tema", "proyecto", "vista", "asunto"].forEach(k => { if (!d[k] && sp.get(k)) d[k] = sp.get(k) })
      }
    } catch (e) { }
    destinoRef.current = d
  }
  const [deepLinkHecho, setDeepLinkHecho] = useState(false)
  useEffect(() => {
    if (embedded || deepLinkHecho || loading || !capsReady) return
    setDeepLinkHecho(true)
    dlConsumido = true
    const d = destinoRef.current || {}
    if (!d.tarea && !d.reunion && !d.tema && !d.proyecto && !d.asunto) return
    try { if (window.location.search) window.history.replaceState(null, "", window.location.pathname + window.location.hash) } catch (e) { }
    if (d.tarea) {
      const t = tareas.find(x => x.id === d.tarea)
      if (!t) { setMsg({ t: "error", x: "No se encontró esa tarea (puede haber sido eliminada)" }); return }
      setTab(t.proyecto_id ? "proyectos" : "semana")
      abrirEditarTarea(t)
      return
    }
    if (d.proyecto) {
      const pr = proyectos.find(x => x.id === d.proyecto)
      if (!pr || (!esGlobal && !participaProy(pr))) { setMsg({ t: "error", x: "No se encontró ese proyecto o no participas en él." }); return }
      setTab("proyectos"); setProyOpen(pr); setTareaProyId(pr.id)
      setSubTab(d.vista && SUBTABS.some(s => s.k === d.vista) ? d.vista : "resumen")
      return
    }
    if (d.asunto) {
      const a = asuntos.find(x => x.id === d.asunto)
      if (!a) { setMsg({ t: "error", x: "No se encontró ese asunto (puede haber sido eliminado)." }); return }
      abrirAsunto(a)
      return
    }
    const tm = d.tema ? reunionTemas.find(x => x.id === d.tema) : null
    const rid = d.reunion || (tm && tm.reunion_id)
    const r = rid ? reuniones.find(x => x.id === rid) : null
    if (!r) { setMsg({ t: "error", x: "No se encontró esa reunión (puede haber sido archivada)." }); return }
    setTab("reuniones")
    if (abrirReunionVer(r, true) && tm) enfocarTema(tm)
  }, [loading, capsReady, deepLinkHecho])

  /* ── La dirección refleja lo que está abierto (proyecto o acta): recargar o compartir la URL vuelve al mismo punto ── */
  useEffect(() => {
    if (embedded || !deepLinkHecho) return
    try {
      const h = showReunion && reunionSel ? "#go/proyectos/reuniones?reunion=" + encodeURIComponent(reunionSel.id)
        : proyOpen ? "#go/proyectos/proyectos?proyecto=" + encodeURIComponent(proyOpen.id) + (subTab && subTab !== "resumen" ? "&vista=" + subTab : "")
        : ""
      const actual = window.location.hash || ""
      if (h !== actual && (h || actual.startsWith("#go/proyectos"))) window.history.replaceState(null, "", window.location.pathname + window.location.search + h)
    } catch (e) { }
  }, [showReunion, reunionSel, proyOpen, subTab, deepLinkHecho, embedded])
  const linkReunion = id => linkPmo("reuniones", { reunion: id })
  const linkProyecto = id => linkPmo("proyectos", { proyecto: id })
  const copiarEnlace = async (url, que) => {
    try { await navigator.clipboard.writeText(url); setMsg({ t: "ok", x: "Enlace " + (que ? "de " + que + " " : "") + "copiado: pégalo en un correo, chat o WhatsApp" }) }
    catch (e) { try { window.prompt("Copia el enlace:", url) } catch (e2) { } }
  }

  /* ── Buscador general: Ctrl+K (o Cmd+K) desde cualquier pantalla ── */
  useEffect(() => {
    const onKey = e => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === "k") { e.preventDefault(); setShowBuscar(v => !v) } }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  /* ── Derivados ── */
  const nombreDe = useMemo(() => {
    const m = {}
    usuarios.forEach(u => { m[u.id] = u.nombre || u.correo || "—" })
    return id => (id ? (m[id] || "—") : "—")
  }, [usuarios])

  /* ── Visibilidad por participación: quien no participa, no ve (gerencia/admin ve todo) ── */
  // Embebido es SIEMPRE estricto: cada persona ve solo lo suyo; la mirada global vive en la app Proyectos (gerencia)
  const esGlobal = !embedded && capsReady && (cu.rol === 'admin' || canSync(cu, 'proyectos', 'proyectos.admin') === 'all')
  const participaProy = useMemo(() => {
    const conTarea = new Set(tareas.filter(t => t.responsable_id === cu.id || t.asignado_por_id === cu.id).map(t => t.proyecto_id).filter(Boolean))
    const conTema = new Set(reunionTemas.filter(t => t.responsable_id === cu.id || (Array.isArray(t.corresponsables) && t.corresponsables.includes(cu.id))).map(t => t.proyecto_id).filter(Boolean))
    return p => p.responsable_id === cu.id || p.patrocinador_id === cu.id || p.created_by === cu.id || conTarea.has(p.id) || conTema.has(p.id)
  }, [tareas, reunionTemas, cu.id])
  const participaReu = useMemo(() => {
    const temasMios = new Set(reunionTemas.filter(t => t.responsable_id === cu.id || (Array.isArray(t.corresponsables) && t.corresponsables.includes(cu.id))).map(t => t.reunion_id))
    const tareaMiaEnReu = new Set()
    reunionTemas.forEach(t => { if (t.tarea_id) { const tk = tareas.find(x => x.id === t.tarea_id); if (tk && tk.responsable_id === cu.id) tareaMiaEnReu.add(t.reunion_id) } })
    const byId = {}; reuniones.forEach(x => { byId[x.id] = x })
    const raiz = r => { let x = r, g = 0; while (x && x.reunion_padre_id && byId[x.reunion_padre_id] && g++ < 100) x = byId[x.reunion_padre_id]; return x ? x.id : null }
    const seriesAsu = new Set(asuntos.filter(a => a.responsable_id === cu.id && byId[a.reunion_id]).map(a => raiz(byId[a.reunion_id])))
    return r => r.convocante_id === cu.id || r.created_by === cu.id || (Array.isArray(r.asistentes) && r.asistentes.includes(cu.id)) || temasMios.has(r.id) || tareaMiaEnReu.has(r.id) || (Array.isArray(r.pauta) && r.pauta.some(x => x && x.resp === cu.id)) || (seriesAsu.size > 0 && seriesAsu.has(raiz(r)))
  }, [reunionTemas, tareas, cu.id, reuniones, asuntos])
  const proyVis = useMemo(() => esGlobal ? proyectos : proyectos.filter(participaProy), [proyectos, esGlobal, participaProy])
  const reuVis = useMemo(() => esGlobal ? reuniones : reuniones.filter(participaReu), [reuniones, esGlobal, participaReu])
  const proyVisIds = useMemo(() => new Set(proyVis.map(p => p.id)), [proyVis])
  const reuVisIds = useMemo(() => new Set(reuVis.map(r => r.id)), [reuVis])
  // Estricta: en los listados agregados cada persona ve solo SUS compromisos.
  // (dentro de un acta en la que participó sigue viendo el documento completo)
  const temasVis = useMemo(() => esGlobal ? reunionTemas : reunionTemas.filter(t =>
    t.responsable_id === cu.id || (Array.isArray(t.corresponsables) && t.corresponsables.includes(cu.id)) || t.escalado_a === cu.id
  ), [reunionTemas, esGlobal, cu.id])
  const temaVisIds = useMemo(() => new Set(temasVis.map(t => t.id)), [temasVis])
  // Estricta: solo las tareas propias o las que yo asigné (para poder seguirlas)
  const tareasVis = useMemo(() => esGlobal ? tareas : tareas.filter(t => t.responsable_id === cu.id || t.asignado_por_id === cu.id), [tareas, esGlobal, cu.id])
  // Embebido estricto: en Objetivos cada persona ve solo las metas de las que es responsable
  const objetivosVis = useMemo(() => embedded ? objetivos.filter(o => o.responsable_id === cu.id) : objetivos, [objetivos, embedded, cu.id])
  // Buscador: tareas propias, asignadas o de proyectos en que participo; acuerdos de actas visibles
  const tareasBusq = useMemo(() => esGlobal ? tareas : tareas.filter(t => t.responsable_id === cu.id || t.asignado_por_id === cu.id || (t.proyecto_id && proyVisIds.has(t.proyecto_id))), [tareas, esGlobal, cu.id, proyVisIds])
  const temasBusq = useMemo(() => esGlobal ? reunionTemas : reunionTemas.filter(t => temaVisIds.has(t.id) || reuVisIds.has(t.reunion_id)), [reunionTemas, esGlobal, temaVisIds, reuVisIds])
  // Un acuerdo es del proyecto si lo apunta directo o si nació en una reunión del proyecto sin proyecto propio
  const reunionesDeProyecto = pid => {
    const idsProy = new Set(reuniones.filter(r => r.proyecto_id === pid).map(r => r.id))
    const temasP = reunionTemas.filter(t => (t.proyecto_id === pid || (!t.proyecto_id && idsProy.has(t.reunion_id))) && (esGlobal || reuVisIds.has(t.reunion_id) || temaVisIds.has(t.id)))
    const ids = new Set([...idsProy, ...temasP.map(t => t.reunion_id)])
    const reus = reuniones.filter(r => ids.has(r.id) && (esGlobal || reuVisIds.has(r.id))).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)))
    return { reus, temas: temasP }
  }
  const reuProy = useMemo(() => proyOpen ? reunionesDeProyecto(proyOpen.id) : { reus: [], temas: [] }, [proyOpen, reuniones, reunionTemas, esGlobal, reuVisIds, temaVisIds])

  // Salud calculada de cada proyecto desde sus tareas (alerta; el estado lo sigue decidiendo una persona)
  const saludMap = useMemo(() => {
    const porP = {}
    tareas.forEach(t => { if (t.proyecto_id) (porP[t.proyecto_id] = porP[t.proyecto_id] || []).push(t) })
    const m = {}
    proyectos.forEach(pr => { m[pr.id] = calcSalud(pr, porP[pr.id] || []) })
    return m
  }, [proyectos, tareas])
  const kpis = useMemo(() => ({
    activos: proyVis.filter(p => ["aprobado", "en_curso"].includes(p.estado)).length,
    riesgo: proyVis.filter(p => p.estado === "en_riesgo" || ["riesgo", "critico"].includes((saludMap[p.id] || {}).k)).length,
    atrasados: proyVis.filter(atrasado).length,
    completados: proyVis.filter(p => p.estado === "completado").length
  }), [proyVis, saludMap])

  const porArea = useMemo(() => {
    const vivos = proyVis.filter(p => !["completado", "cancelado"].includes(p.estado))
    return Object.keys(AREAS).map(k => ({ k, n: vivos.filter(p => p.area === k).length })).filter(a => a.n > 0)
  }, [proyVis])

  const filtrados = useMemo(() => {
    const t = fTexto.trim().toLowerCase()
    const base = proyVis.filter(p =>
      (!fArea || p.area === fArea) &&
      (!fEstado || p.estado === fEstado) &&
      (!t || (p.nombre || "").toLowerCase().includes(t) || (p.objetivo || "").toLowerCase().includes(t) || (p.codigo || "").toLowerCase().includes(t))
    )
    const val = p => {
      if (sortKey === "salud") return (SALUD[(saludMap[p.id] || {}).k] || SALUD.ok).n
      if (sortKey === "responsable") return (nombreDe(p.responsable_id) || "").toLowerCase()
      if (sortKey === "avance_pct") return Number(p.avance_pct) || 0
      return (p[sortKey] ?? "") === null ? "" : String(p[sortKey] ?? "").toLowerCase()
    }
    return [...base].sort((a, b) => {
      const va = val(a), vb = val(b)
      if (va < vb) return -sortDir
      if (va > vb) return sortDir
      return 0
    })
  }, [proyVis, fArea, fEstado, fTexto, sortKey, sortDir, nombreDe, saludMap])

  const puedeCrear = capsReady && !!canSync(cu, 'proyectos', 'proyectos.proyecto.crear')
  const puedeEditar = capsReady && !!canSync(cu, 'proyectos', 'proyectos.proyecto.editar')
  const esAdmin = capsReady && (cu.rol === 'admin' || canSync(cu, 'proyectos', 'proyectos.admin') === 'all')
  const scopeDerivar = capsReady ? canSync(cu, 'proyectos', 'proyectos.tarea.derivar') : false
  const puedeTareas = capsReady && (!!scopeDerivar || !!canSync(cu, 'proyectos', 'proyectos.tarea.crear'))
  const puedeSubirEnt = capsReady && !!canSync(cu, 'proyectos', 'proyectos.entregable.subir')
  const puedeAprobarEnt = capsReady && (!!canSync(cu, 'proyectos', 'proyectos.entregable.aprobar') || esAdmin)

  const subordinadosDe = useMemo(() => {
    const hijos = {}
    usuarios.forEach(u => { if (u.reporta_a) (hijos[u.reporta_a] = hijos[u.reporta_a] || []).push(u.id) })
    return jefeId => {
      const out = new Set(), pila = [...(hijos[jefeId] || [])]
      while (pila.length) { const x = pila.pop(); if (out.has(x)) continue; out.add(x); (hijos[x] || []).forEach(h => pila.push(h)) }
      return out
    }
  }, [usuarios])

  const misSubordinados = useMemo(() => subordinadosDe(cu.id), [subordinadosDe, cu.id])
  const tieneEquipo = misSubordinados.size > 0
  useEffect(() => { if (!loading && tab === "equipo" && !tieneEquipo) setTab("semana") }, [loading, tab, tieneEquipo])

  const usuariosDerivables = useMemo(() => {
    if (scopeDerivar === 'all') return usuarios
    const subs = subordinadosDe(cu.id)
    return usuarios.filter(u => u.id === cu.id || subs.has(u.id))
  }, [usuarios, scopeDerivar, subordinadosDe, cu.id])

  const tareasProyecto = useMemo(() => tareas.filter(t => t.proyecto_id === tareaProyId), [tareas, tareaProyId])
  const misTareas = useMemo(() => tareas.filter(t => t.responsable_id === cu.id && t.estado !== "completada"), [tareas, cu.id])
  const nombreProy = useMemo(() => { const m = {}; proyectos.forEach(p => { m[p.id] = p.nombre }); return id => m[id] || "—" }, [proyectos])
  const chkMap = useMemo(() => {
    const m = {}
    checklist.forEach(c => { const x = m[c.tarea_id] = m[c.tarea_id] || { tot: 0, done: 0 }; x.tot++; if (c.hecho) x.done++ })
    return m
  }, [checklist])
  const chkDe = tareaId => checklist.filter(c => c.tarea_id === tareaId)
  /* Estado unificado de un compromiso de acta: si tiene tarea, manda la tarea */
  const estadoTema = t => {
    if (t.tarea_id) {
      const tk = tareas.find(x => x.id === t.tarea_id)
      if (!tk) return t.estado || "no_iniciado"
      if (tk.estado === "completada") return "cumplido"
      if (tk.estado === "pendiente") return "no_iniciado"
      return "en_curso"
    }
    return t.estado || "no_iniciado"
  }
  const vencidoTema = t => t.fecha_compromiso && t.fecha_compromiso < hoy() && !TEMA_CERRADOS.includes(estadoTema(t))
  const diasDesde = f => { if (!f) return null; const a = new Date(hoy() + "T00:00:00"), b = new Date(String(f).slice(0, 10) + "T00:00:00"); return Math.max(0, Math.round((a - b) / 86400000)) }
  const avancesDe = temaId => temaAvances.filter(a => a.tema_id === temaId)
  const avMap = useMemo(() => {
    const m = {}
    temaAvances.forEach(a => { const x = m[a.tema_id] = m[a.tema_id] || { n: 0, ult: null }; x.n++; if (!x.ult || a.created_at > x.ult) x.ult = a.created_at })
    return m
  }, [temaAvances])
  const diasAbiertoTema = (t, fechaReunion) => {
    const creado = String(t.created_at || "").slice(0, 10) || fechaReunion
    // Acta anotada días después de la reunión: cuenta desde la reunión. Punto agregado semanas después a una sesión antigua: desde que se anotó
    const base = fechaReunion && fechaReunion < creado && difDias(fechaReunion, creado) <= 7 ? fechaReunion : creado
    return diasDesde(base) ?? 0
  }
  /* ── Mi semana: lo mío, ordenado por urgencia ── */
  const misCompromisos = useMemo(() => temasVis.filter(t => {
    if (!(t.responsable_id === cu.id || (Array.isArray(t.corresponsables) && t.corresponsables.includes(cu.id)))) return false
    return !TEMA_CERRADOS.includes(estadoTema(t))
  }), [temasVis, cu.id, tareas])
  const misEntregables = useMemo(() => puedeAprobarEnt ? entregables.filter(e => e.estado === "entregado") : [], [entregables, puedeAprobarEnt])
  const finSemana = useMemo(() => { const d = new Date(hoy() + "T00:00:00"); d.setDate(d.getDate() + (7 - (d.getDay() || 7))); return fechaLocal(d) }, [])
  const misGrupos = useMemo(() => {
    const h = hoy(), g = { vencido: [], hoy: [], semana: [], despues: [], sinfecha: [] }
    misTareas.forEach(t => {
      const f = t.fecha_vencimiento
      if (!f) g.sinfecha.push(t)
      else if (f < h) g.vencido.push(t)
      else if (f === h) g.hoy.push(t)
      else if (f <= finSemana) g.semana.push(t)
      else g.despues.push(t)
    })
    const ord = (a, b) => String(a.fecha_vencimiento || "9999").localeCompare(String(b.fecha_vencimiento || "9999"))
    Object.keys(g).forEach(k => g[k].sort(ord))
    return g
  }, [misTareas, finSemana])
  const misQuietos = useMemo(() => misCompromisos.filter(t => {
    const a = avMap[t.id]
    const org = reuniones.find(x => x.id === t.reunion_id)
    const d = a?.ult ? diasDesde(a.ult) : diasAbiertoTema(t, org?.fecha)
    return d !== null && d >= 14
  }), [misCompromisos, avMap, reuniones])
  const escaladosAmi = useMemo(() => temasVis.filter(t => t.escalado_a === cu.id && !TEMA_CERRADOS.includes(estadoTema(t))), [temasVis, cu.id, tareas])
  /* ── Objetivos: el marcador de 5 segundos ── */
  const objStats = o => {
    const ini = Number(o.valor_inicial) || 0
    const meta = Number(o.valor_meta) || 0
    const sinMedir = o.valor_actual === null || o.valor_actual === undefined || o.valor_actual === ""
    const act = sinMedir ? ini : Number(o.valor_actual)
    const rango = meta - ini
    let pct = rango === 0 ? (act >= meta ? 100 : 0) : ((act - ini) / rango) * 100
    pct = Math.max(0, Math.min(100, Math.round(pct)))
    const d0 = new Date((o.fecha_inicio || hoy()) + "T00:00:00")
    const d1 = new Date((o.fecha_meta || hoy()) + "T00:00:00")
    const dh = new Date(hoy() + "T00:00:00")
    const tot = Math.max(1, (d1 - d0) / 86400000)
    const tr = Math.max(0, Math.min(tot, (dh - d0) / 86400000))
    const esperado = Math.round((tr / tot) * 100)
    const brecha = pct - esperado
    const diasRest = Math.round((d1 - dh) / 86400000)
    const meds = objMed.filter(m => m.objetivo_id === o.id && !m.anulada_en)
    const ultMed = meds.length ? meds.map(m => m.fecha).sort().slice(-1)[0] : null
    const diasSinMedir = Math.round((dh - new Date((ultMed || o.fecha_inicio || hoy()) + "T00:00:00")) / 86400000)
    const cadencia = Number(o.frecuencia_dias) || 30
    const medAtrasada = diasSinMedir > cadencia
    const est = sinMedir ? "sin_medicion"
      : (o.estado === "logrado" || pct >= 100) ? "logrado"
      : o.estado === "pausado" ? "pausado"
      : diasRest < 0 ? "vencido"
      : brecha >= 0 ? "ganando" : brecha >= -10 ? "riesgo" : "perdiendo"
    return { ini, meta, act, pct, esperado, brecha, diasRest, est, sinMedir, ultMed, diasSinMedir, cadencia, medAtrasada, nMed: meds.length }
  }
  const alertas = useMemo(() => {
    const out = []
    misGrupos.vencido.forEach(t => out.push({ id: "v" + t.id, ic: "⚠", c: "#A32D2D", txt: "Tarea vencida: " + t.titulo, sub: "venció " + fFecha(t.fecha_vencimiento), go: "semana" }))
    misGrupos.hoy.forEach(t => out.push({ id: "h" + t.id, ic: "📅", c: "#854F0B", txt: "Vence hoy: " + t.titulo, sub: "hoy", go: "semana" }))
    misCompromisos.filter(vencidoTema).forEach(t => out.push({ id: "c" + t.id, ic: "🎯", c: "#A32D2D", txt: "Compromiso vencido: " + (t.tema || t.acuerdo || ""), sub: "plazo " + fFecha(t.fecha_compromiso), go: "reuniones" }))
    misQuietos.forEach(t => out.push({ id: "q" + t.id, ic: "🔕", c: "#854F0B", txt: "Sin movimiento: " + (t.tema || t.acuerdo || ""), sub: "+14 días sin registro", go: "reuniones" }))
    misEntregables.forEach(e => out.push({ id: "e" + e.id, ic: "📎", c: "#0C447C", txt: "Por revisar: " + e.nombre, sub: "esperando tu aprobación", go: "proyectos" }))
    objetivos.filter(o => o.estado === "activo" && o.responsable_id === cu.id).forEach(o => {
      const st = objStats(o)
      if (st.medAtrasada) out.push({ id: "m" + o.id, ic: "🧭", c: "#854F0B", txt: "Meta sin medir: " + o.nombre, sub: st.sinMedir ? "nunca se ha medido" : "última hace " + st.diasSinMedir + " d (cadencia " + st.cadencia + " d)", go: "objetivos" })
    })
    escaladosAmi.forEach(t => out.push({ id: "esc" + t.id, ic: "⬆", c: "#7A1FA2", txt: "Escalado hacia ti: " + (t.tema || t.acuerdo || ""), sub: (t.escalado_motivo || "requiere tu intervención") + " · " + nombreDe(t.responsable_id), go: "reuniones" }))
    return out
  }, [misGrupos, misCompromisos, misQuietos, misEntregables, escaladosAmi, objetivos, objMed])

  /* ── Tarea rápida desde cualquier pantalla ── */
  const guardarRapidaMia = async () => {
    if (!rmForm.titulo.trim()) return
    setRmBusy(true)
    try {
      const idT = "TSK-" + uid()
      const resp = rmForm.resp || cu.id
      const { error } = await supabase.from('pmo_tareas').insert({
        id: idT, proyecto_id: null, tarea_padre_id: null, tema_id: null,
        titulo: rmForm.titulo.trim(), descripcion: 'Tarea rápida',
        responsable_id: resp, asignado_por_id: cu.id, created_by: cu.id,
        fecha_vencimiento: rmForm.fecha || null, estado: 'pendiente', prioridad: 'media', avance_pct: 0, orden: 0
      })
      if (error) throw error
      if (resp !== cu.id) {
        const u = usuarios.find(x => x.id === resp)
        await notificarAsignacion({ responsableId: resp, asunto: "Nueva tarea asignada: " + rmForm.titulo.trim().slice(0, 90),
          mensaje: "Se te asigno una tarea.\n\nTarea: " + rmForm.titulo.trim() + (rmForm.fecha ? "\nVence: " + rmForm.fecha : "") + "\nAsignada por: " + (cu.nombre || cu.id) + "\n\n- ERP Proyectos - Outlet de Puertas SpA" })
        await crearEventoCalendar({ correo: u?.correo, titulo: "Tarea: " + rmForm.titulo.trim(), descripcion: "Asignada por " + (cu.nombre || cu.id), fecha: rmForm.fecha })
      } else if (rmForm.fecha) {
        await crearEventoCalendar({ correo: (usuarios.find(u => u.id === cu.id) || {}).correo || cu.correo, titulo: "Tarea: " + rmForm.titulo.trim(), descripcion: "Tarea propia", fecha: rmForm.fecha })
      }
      setMsg({ t: "ok", x: "Tarea creada" })
      setShowRapidaMia(false); setRmForm({ titulo: "", resp: "", fecha: "" })
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setRmBusy(false) }
  }

  const objVinculos = useMemo(() => {
    const m = {}
    const tocar = oid => (m[oid] = m[oid] || { proy: 0, comp: 0, compCumpl: 0 })
    proyectos.forEach(p => { if (p.objetivo_id && !["completado", "cancelado"].includes(p.estado)) tocar(p.objetivo_id).proy++ })
    reunionTemas.forEach(t => {
      if (!t.objetivo_id) return
      const e = estadoTema(t)
      if (e === "cumplido") tocar(t.objetivo_id).compCumpl++
      else if (!TEMA_CERRADOS.includes(e)) tocar(t.objetivo_id).comp++
    })
    return m
  }, [proyectos, reunionTemas, tareas])
  const alineacion = useMemo(() => {
    const pv = proyVis.filter(p => !["completado", "cancelado"].includes(p.estado))
    const cv = temasVis.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
    const tot = pv.length + cv.length
    const proySin = pv.filter(p => !p.objetivo_id).length
    const compSin = cv.filter(t => !t.objetivo_id).length
    const ali = tot - proySin - compSin
    const gp = proyectos.filter(p => !["completado", "cancelado"].includes(p.estado))
    const gc = reunionTemas.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
    const gTot = gp.length + gc.length
    const gAli = gp.filter(p => p.objetivo_id).length + gc.filter(t => t.objetivo_id).length
    if (esGlobal) return { tot: gTot, ali: gAli, pct: gTot ? Math.round((gAli / gTot) * 100) : 0, proySin: gp.filter(p => !p.objetivo_id).length, compSin: gc.filter(t => !t.objetivo_id).length, propio: false }
    return { tot, ali, pct: tot ? Math.round((ali / tot) * 100) : 0, proySin, compSin, propio: true }
  }, [proyVis, temasVis, tareas, proyectos, reunionTemas, esGlobal])

  const guardarObjetivo = async () => {
    if (!objForm.nombre.trim() || objForm.valor_meta === "" || !objForm.fecha_meta) { setMsg({ t: "error", x: "Nombre, valor meta y fecha meta son obligatorios" }); return }
    if (!objForm.responsable_id) { setMsg({ t: "error", x: "La meta necesita un responsable: sin dueño no hay quien la mida" }); return }
    if (Number(objForm.valor_meta) === Number(objForm.valor_inicial || 0)) { setMsg({ t: "error", x: "El valor meta debe ser distinto del valor inicial" }); return }
    setObjBusy(true)
    try {
      const row = {
        nombre: objForm.nombre.trim(), descripcion: objForm.descripcion || null,
        indicador: objForm.indicador || null, unidad: objForm.unidad || "%",
        valor_inicial: Number(objForm.valor_inicial) || 0, valor_meta: Number(objForm.valor_meta),
        fecha_inicio: objForm.fecha_inicio || hoy(), fecha_meta: objForm.fecha_meta,
        responsable_id: objForm.responsable_id || null, area: objForm.area, estado: objForm.estado,
        frecuencia_dias: Number(objForm.frecuencia_dias) || 30,
        fuente_dato: objForm.fuente_dato || null, alcance: objForm.alcance || "empresa",
        updated_at: new Date().toISOString()
      }
      let error
      if (objEdit) { ;({ error } = await supabase.from('pmo_objetivos').update(row).eq('id', objEdit.id)) }
      else {
        row.id = "OBJ-" + uid(); row.created_by = cu.id; row.orden = objetivos.length + 1
        ;({ error } = await supabase.from('pmo_objetivos').insert(row))
      }
      if (error) throw error
      setMsg({ t: "ok", x: objEdit ? "Meta actualizada" : "Meta creada" })
      setShowObj(false); setObjEdit(null); setObjForm(OBJ_FORM_VACIO)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setObjBusy(false) }
  }
  const puedeMedirObj = o => esGlobal || (o && o.responsable_id === cu.id)
  const anularMedicion = async (m, motivo) => {
    if (!motivo || !motivo.trim()) { setMsg({ t: "error", x: "Indica por qué se anula la medición" }); return }
    try {
      const { error } = await supabase.from('pmo_objetivo_mediciones').update({
        anulada_en: new Date().toISOString(), anulada_por: cu.id, anulada_motivo: motivo.trim()
      }).eq('id', m.id)
      if (error) throw error
      setMsg({ t: "ok", x: "Medición anulada — queda en el historial" })
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) }
  }
  const guardarMedicion = async () => {
    if (medForm.valor === "" || !showMedir) return
    setObjBusy(true)
    try {
      if (!puedeMedirObj(showMedir)) throw new Error("Solo el responsable de la meta o gerencia pueden registrar mediciones")
      const { error } = await supabase.from('pmo_objetivo_mediciones').insert({
        id: "MED-" + uid(), objetivo_id: showMedir.id, fecha: medForm.fecha || hoy(),
        valor: Number(medForm.valor), nota: medForm.nota || null, evidencia: medForm.evidencia || null, autor_id: cu.id
      })
      if (error) throw error
      if (!showMedir.baseline_validado) await supabase.from('pmo_objetivos').update({ baseline_validado: true }).eq('id', showMedir.id)
      setMsg({ t: "ok", x: "Medición registrada" + (!showMedir.baseline_validado ? " — línea base validada" : "") })
      setShowMedir(null); setMedForm({ valor: "", fecha: "", nota: "", evidencia: "" })
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setObjBusy(false) }
  }

  const agregarAvance = async t => {
    if (!avanceTxt.trim()) return
    setAvBusy(true)
    try {
      const { error } = await supabase.from('pmo_tema_avances').insert({ id: "AVA-" + uid(), tema_id: t.id, contenido: avanceTxt.trim(), autor_id: cu.id })
      if (error) throw error
      // El primer registro de gestión activa el compromiso: no_iniciado → en_curso
      if (!t.tarea_id && (t.estado || "no_iniciado") === "no_iniciado") {
        await supabase.from('pmo_reunion_temas').update({ estado: "en_curso" }).eq('id', t.id)
      }
      setAvanceTxt("")
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setAvBusy(false) }
  }

  /* ── Serie de sesiones: cada acta puede encadenarse a la anterior ── */
  const serieDe = r => {
    if (!r) return []
    const byId = {}; reuniones.forEach(x => { byId[x.id] = x })
    let root = byId[r.id] || r, guard = 0
    while (root.reunion_padre_id && byId[root.reunion_padre_id] && guard++ < 100) root = byId[root.reunion_padre_id]
    const out = [root]; let cur = root; guard = 0
    while (guard++ < 100) { const c = reuniones.find(x => x.reunion_padre_id === cur.id); if (!c) break; out.push(c); cur = c }
    return out
  }
  const serieSel = reunionSel ? serieDe(reunionSel) : []
  const serieIds = serieSel.map(x => x.id)
  const temasSerie = reunionTemas.filter(t => serieIds.includes(t.reunion_id))
  const temasAbiertos = temasSerie.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
  const fijosSerie = temasSerie.filter(t => ["aprobada", "permanente"].includes(estadoTema(t)))
  /* ── Asuntos: bajadas, salud y numeración estable (A, B… · A.1, A.2…) ── */
  const asuntoDe = id => id ? asuntos.find(a => a.id === id) || null : null
  const puntosMap = useMemo(() => {
    const m = {}
    reunionTemas.forEach(t => { if (t.asunto_id) (m[t.asunto_id] = m[t.asunto_id] || []).push(t) })
    Object.values(m).forEach(arr => arr.sort((a, b) => (a.asunto_orden || 0) - (b.asunto_orden || 0) || String(a.created_at || "").localeCompare(String(b.created_at || "")) || (a.orden || 0) - (b.orden || 0) || String(a.id).localeCompare(String(b.id))))
    return m
  }, [reunionTemas])
  // Posición que toma la próxima bajada de un asunto: siempre al final, para que A.1, A.2… no cambien
  const sigOrdenAsu = aid => Math.max((puntosMap[aid] || []).length, ...(puntosMap[aid] || []).map(t => t.asunto_orden || 0)) + 1
  const quietoTema = t => {
    if (TEMA_CERRADOS.includes(estadoTema(t))) return false
    const a = avMap[t.id]; const org = reuniones.find(x => x.id === t.reunion_id)
    const d = a?.ult ? diasDesde(a.ult) : diasAbiertoTema(t, org?.fecha)
    return d !== null && d >= 14
  }
  const saludAsunto = a => {
    const pts = puntosMap[a.id] || []
    const ab = pts.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
    const ven = ab.filter(vencidoTema).length
    const qui = ab.filter(quietoTema).length
    const h = hoy()
    const prox = ab.map(t => t.fecha_compromiso).filter(Boolean).sort()[0] || null
    const movs = [...pts.map(t => (avMap[t.id] && avMap[t.id].ult) || String(t.created_at || "").slice(0, 10)), ...asuAvances.filter(x => x.asunto_id === a.id).map(x => String(x.created_at || "").slice(0, 10)), String(a.created_at || "").slice(0, 10)]
    const ult = movs.filter(Boolean).sort().slice(-1)[0] || null
    const dObj = a.fecha_objetivo ? difDias(h, a.fecha_objetivo) : null
    const motivos = []
    let k
    if (a.estado === "resuelto") { k = "resuelto"; if (ab.length) motivos.push(ab.length + " bajada(s) reabiertas") }
    else if (!pts.length) { k = "vacio"; motivos.push("aún no tiene bajadas") }
    else if (!ab.length) { k = "listo"; motivos.push("todas sus bajadas están cerradas") }
    else {
      if (ven) motivos.push(ven + " bajada(s) vencida(s)")
      if (dObj !== null && dObj < 0) motivos.push("pasó su fecha objetivo (" + fFecha(a.fecha_objetivo) + ")")
      if (qui) motivos.push(qui + " bajada(s) sin movimiento")
      if (dObj !== null && dObj >= 0 && dObj <= 7) motivos.push("su fecha objetivo vence en " + dObj + " d")
      k = ven || (dObj !== null && dObj < 0) ? "critico" : (qui || (dObj !== null && dObj <= 7)) ? "riesgo" : "ok"
    }
    return { k, motivos, pts, tot: pts.length, cerr: pts.length - ab.length, ab: ab.length, ven, qui, prox, ult, dObj, pct: pts.length ? Math.round(100 * (pts.length - ab.length) / pts.length) : 0 }
  }
  // Letra de cada asunto en su serie y número de cada bajada: no cambian aunque se cierren puntos
  const mapaAsuntosSerie = idsSerie => {
    const lista = asuntos.filter(a => idsSerie.has(a.reunion_id))
    const letra = {}, num = {}
    lista.forEach((a, i) => {
      letra[a.id] = letraAsunto(i)
      ;(puntosMap[a.id] || []).forEach((t, j) => { num[t.id] = letraAsunto(i) + "." + (j + 1) })
    })
    return { lista, letra, num }
  }
  const mapaSerie = mapaAsuntosSerie(new Set(serieIds))
  const asuIdsSerie = new Set(mapaSerie.lista.map(a => a.id))
  const esSuelto = t => !t.asunto_id || !asuIdsSerie.has(t.asunto_id)
  const asuAbiertosSerie = mapaSerie.lista.filter(a => a.estado !== "resuelto")
  const asuResueltosSerie = mapaSerie.lista.filter(a => a.estado === "resuelto")
  const fijosSueltos = fijosSerie.filter(esSuelto)
  // Visibles en listados agregados: lo que lidero, lo que creé, lo de mesas en que participo o donde tengo una bajada
  const asuntosVis = useMemo(() => esGlobal ? asuntos : asuntos.filter(a =>
    a.responsable_id === cu.id || a.created_by === cu.id || reuVisIds.has(a.reunion_id) || (puntosMap[a.id] || []).some(t => temaVisIds.has(t.id))
  ), [asuntos, esGlobal, cu.id, reuVisIds, puntosMap, temaVisIds])
  const proximasReu = useMemo(() => {
    const h = hoy(), lim = sumaDias(h, 14)
    return reuniones.filter(r => r.fecha >= h && r.fecha <= lim && (r.fecha > h || estadoReu(r) === "programada")).map(r => {
      const ids = new Set(serieDe(r).map(x => x.id))
      const mios = reunionTemas.filter(t => ids.has(t.reunion_id) && (t.responsable_id === cu.id || (Array.isArray(t.corresponsables) && t.corresponsables.includes(cu.id))) && !TEMA_CERRADOS.includes(estadoTema(t)))
      const expongo = pautaDe(r).filter(x => x.resp === cu.id).length
      const convocado = r.convocante_id === cu.id || r.created_by === cu.id || (Array.isArray(r.asistentes) && r.asistentes.includes(cu.id))
      return { r, mios, venc: mios.filter(vencidoTema).length, expongo, convocado }
    }).filter(x => x.convocado || x.mios.length || x.expongo)
      .sort((a, b) => String(a.r.fecha + (a.r.hora || "")).localeCompare(String(b.r.fecha + (b.r.hora || ""))))
  }, [reuniones, reunionTemas, tareas, cu.id])
  const rankTema = t => {
    const e = estadoTema(t)
    if (TEMA_CERRADOS.includes(e)) return 5
    if (vencidoTema(t)) return 0
    const a = avMap[t.id]; const org = reuniones.find(x => x.id === t.reunion_id)
    const d = a?.ult ? diasDesde(a.ult) : diasAbiertoTema(t, org?.fecha)
    if (d !== null && d >= 14) return 1
    if (t.fecha_compromiso && t.fecha_compromiso <= finSemana) return 2
    return 3
  }
  const temasVista = modoReunion
    ? [...temasAbiertos].sort((a, b) => rankTema(a) - rankTema(b) || String(a.fecha_compromiso || "9999").localeCompare(String(b.fecha_compromiso || "9999")))
    : temasAbiertos
  const conteoModo = modoReunion ? {
    ven: temasAbiertos.filter(t => rankTema(t) === 0).length,
    qui: temasAbiertos.filter(t => rankTema(t) === 1).length,
    sem: temasAbiertos.filter(t => rankTema(t) === 2).length
  } : null
  // Rendición nominal: qué prometió y qué cumplió cada persona en esta serie
  const rendicion = useMemo(() => {
    if (!modoReunion) return []
    const m = {}
    temasSerie.forEach(t => {
      const ids = [t.responsable_id, ...(Array.isArray(t.corresponsables) ? t.corresponsables : [])].filter(Boolean)
      if (!ids.length) return
      const id = ids[0]
      const x = m[id] = m[id] || { id, tot: 0, cum: 0, ven: 0, rep: 0, qui: 0 }
      const e = estadoTema(t)
      x.tot++
      if (e === "cumplido") x.cum++
      if (vencidoTema(t)) x.ven++
      x.rep += (t.reprogramaciones || 0)
      if (rankTema(t) === 1) x.qui++
    })
    return Object.values(m).sort((a, b) => (b.ven - a.ven) || (a.cum / Math.max(1, a.tot) - b.cum / Math.max(1, b.tot)))
  }, [modoReunion, temasSerie, tareas, avMap])
  const cumplidosSerie = temasSerie.filter(t => estadoTema(t) === "cumplido")
  const cumplidosSueltos = cumplidosSerie.filter(esSuelto)
  const temasVistaSueltos = temasVista.filter(esSuelto)
  // En Modo Reunión los asuntos también van por urgencia: el que tiene la bajada más urgente, primero
  const rankAsunto = a => { const ab = (puntosMap[a.id] || []).filter(t => !TEMA_CERRADOS.includes(estadoTema(t))); return ab.length ? Math.min(...ab.map(rankTema)) : 4 }
  const asuAbiertosVista = modoReunion
    ? [...asuAbiertosSerie].sort((a, b) => rankAsunto(a) - rankAsunto(b) || (ASU_PRIOR[a.prioridad] || ASU_PRIOR.media).n - (ASU_PRIOR[b.prioridad] || ASU_PRIOR.media).n)
    : asuAbiertosSerie
  const serieStats = (() => {
    const cs = temasSerie.filter(t => t.responsable_id)
    const cum = cs.filter(t => estadoTema(t) === "cumplido").length
    const seg = cs.filter(t => !["aprobada", "permanente"].includes(estadoTema(t))).length
    const ven = cs.filter(vencidoTema).length
    const qui = cs.filter(t => {
      const e = estadoTema(t)
      if (TEMA_CERRADOS.includes(e)) return false
      const a = avMap[t.id]
      const org = reuniones.find(x => x.id === t.reunion_id)
      const d = a?.ult ? diasDesde(a.ult) : diasAbiertoTema(t, org?.fecha)
      return d !== null && d >= 14
    }).length
    return { tot: cs.length, cum, ven, qui, tasa: seg ? Math.round(100 * cum / seg) : null }
  })()
  /* ── Tarjeta de un compromiso del acta (lista suelta y bajadas de un asunto) ── */
  const tarjetaTema = (t, num) => {
              const est = estadoTema(t)
              const ec = TEMA_ESTADOS[est] || TEMA_ESTADOS.no_iniciado
              const corr = Array.isArray(t.corresponsables) ? t.corresponsables : []
              const origen = reuniones.find(x => x.id === t.reunion_id) || reunionSel
              const cerrado = TEMA_CERRADOS.includes(est)
              const abierto = diasAbiertoTema(t, origen.fecha)
              const av = avMap[t.id]
              const ultD = av?.ult ? diasDesde(av.ult) : null
              const quieto = !cerrado && (ultD === null ? abierto : ultD) >= 14
              const agingC = cerrado ? "#AEAEB2" : abierto >= 30 ? "#A32D2D" : abierto >= 15 ? "#854F0B" : "#8E8E93"
              const abiertoSeg = temaOpen === t.id
              return (
                <div key={t.id} id={"tema-" + t.id} style={{ border: "1px solid #eceef3", borderLeft: "3px solid " + ec.dot, borderRadius: 12, padding: "10px 14px", marginBottom: 8, background: quieto ? "#fffbf2" : "#fff" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                    <div style={{ flex: 1, minWidth: 260 }}>
                      <div style={{ fontSize: 13.5, color: "#1C1C1E", fontWeight: 700 }}>{(String(num).includes(".") ? num + " · " : num + ". ") + (t.tema || "(sin tema)")}{t.reunion_id !== reunionSel.id && <span style={{ marginLeft: 8, fontSize: 9.5, fontWeight: 800, color: "#3C3489", background: "#EEEDFE", borderRadius: 6, padding: "2px 7px", verticalAlign: "middle" }}>↩ SESIÓN {fFecha(origen.fecha)}</span>}</div>
                      {t.acuerdo && <div style={{ fontSize: 12.5, color: "#3A3A3C", whiteSpace: "pre-wrap", marginTop: 2, lineHeight: 1.45 }}>{t.acuerdo}</div>}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      {t.tarea_id
                        ? <><span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><span style={{ width: 7, height: 7, borderRadius: "50%", background: ec.dot }} /><span style={{ fontSize: 12, color: ec.c, fontWeight: 600 }}>{ec.l}</span></span>
                          <button onClick={() => { const tk = tareas.find(x => x.id === t.tarea_id); if (tk && cerrarReunion()) abrirEditarTarea(tk) }} style={{ border: "none", background: "#f4f5f9", borderRadius: 6, padding: "3px 9px", fontSize: 11, color: NAVY, cursor: "pointer", fontWeight: 600 }}>Abrir tarea ↗</button></>
                        : <select value={t.estado || "no_iniciado"} onChange={e => marcarTema(t, e.target.value)} style={{ ...css.select, padding: "4px 10px", fontSize: 12, width: "auto", fontWeight: 600, color: ec.c }}>
                            {Object.entries(TEMA_ESTADOS).map(([k, x]) => <option key={k} value={k}>{x.l}</option>)}
                          </select>}
                    </div>
                  </div>
                  <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 7, display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center" }}>
                    {t.responsable_id && <span>👤 {nombreDe(t.responsable_id)}{corr.length ? " + " + corr.map(nombreDe).join(", ") : ""}</span>}
                    {t.fecha_compromiso && (vencidoTema(t)
                      ? <span style={{ background: "#FDEAEA", color: "#A32D2D", fontWeight: 800, borderRadius: 999, padding: "2px 10px" }}>📅 vencido hace {diasDesde(t.fecha_compromiso)} d</span>
                      : <span>📅 plazo {fFecha(t.fecha_compromiso)}</span>)}
                    {(t.reprogramaciones || 0) > 0 && (
                      <span title={"Plazo original: " + fFecha(t.fecha_original)} style={{ background: (t.reprogramaciones || 0) >= 2 ? "#FDEAEA" : "#fdf3e6", color: (t.reprogramaciones || 0) >= 2 ? "#A32D2D" : "#854F0B", fontWeight: 800, borderRadius: 999, padding: "2px 10px" }}>⟳ reprogramado {t.reprogramaciones}× · original {fFecha(t.fecha_original)}</span>
                    )}
                    {t.escalado_a && (
                      <span title={t.escalado_motivo || ""} style={{ background: "#7A1FA2", color: "#fff", fontWeight: 800, borderRadius: 999, padding: "2px 10px", fontSize: 10.5, letterSpacing: "0.03em" }}>⬆ ESCALADO A {(nombreDe(t.escalado_a) || "").split(" ")[0].toUpperCase()}</span>
                    )}
                    {t.escalado_a === cu.id && <button onClick={() => { setResolverEsc(t); setResTexto("") }} style={{ border: "none", background: "#7A1FA2", borderRadius: 6, padding: "3px 10px", fontSize: 11, color: "#fff", cursor: "pointer", fontWeight: 700 }}>⬇ Resolver escalamiento</button>}
                    {!cerrado && (t.fecha_compromiso || puedeEliminarTema(t)) && (
                      <span style={{ position: "relative", display: "inline-block" }}>
                        <button onClick={() => setMenuTema(menuTema === t.id ? null : t.id)} title="Más acciones" style={{ border: "1px solid #e3e6f0", background: "#fff", borderRadius: 6, padding: "3px 10px", fontSize: 12, color: "#5F5E5A", cursor: "pointer", fontWeight: 800 }}>⋯</button>
                        {menuTema === t.id && (
                          <>
                            <span onClick={() => setMenuTema(null)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                            <span style={{ position: "absolute", top: 26, right: 0, zIndex: 41, background: "#fff", borderRadius: 10, boxShadow: "0 10px 32px rgba(0,0,0,0.18)", border: "1px solid #eceef3", minWidth: 210, overflow: "hidden", display: "block" }}>
                              {puedeEliminarTema(t) && (
                                <button onClick={() => abrirEditarTema(t)} style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "#fff", padding: "9px 13px", fontSize: 12.5, color: NAVY, cursor: "pointer", fontWeight: 700, borderBottom: "1px solid #f4f5f9" }}>✎ Editar acuerdo</button>
                              )}
                              {asuExt && puedeEliminarTema(t) && (
                                <button onClick={() => abrirMoverTema(t)} style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "#fff", padding: "9px 13px", fontSize: 12.5, color: NAVY, cursor: "pointer", fontWeight: 700, borderBottom: "1px solid #f4f5f9" }}>📂 {t.asunto_id ? "Mover a otro asunto…" : "Agrupar en un asunto…"}</button>
                              )}
                              {asuExt && puedeEliminarTema(t) && !t.asunto_id && (
                                <button onClick={() => abrirDesglose(t)} style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "#fff", padding: "9px 13px", fontSize: 12.5, color: "#1F6E54", cursor: "pointer", fontWeight: 700, borderBottom: "1px solid #f4f5f9" }}>⤵ Desglosar en asunto con bajadas…</button>
                              )}
                              {t.fecha_compromiso && (
                                <button onClick={() => { setMenuTema(null); setReprog(t); setReprogForm({ fecha: "", motivo: "" }) }} style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "#fff", padding: "9px 13px", fontSize: 12.5, color: "#854F0B", cursor: "pointer", fontWeight: 700 }}>⟳ Reprogramar plazo…</button>
                              )}
                              {puedeEliminarTema(t) && mesasCabeceras.length > 0 && !esMesaRaiz(serieSel[0] || {}) && (
                                <button onClick={() => { setMenuTema(null); setDerivaTema(t); setDerivaSel("") }} style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "#fff", padding: "9px 13px", fontSize: 12.5, color: NAVY, cursor: "pointer", fontWeight: 700, borderTop: "1px solid #f4f5f9" }}>→ Derivar a una mesa…</button>
                              )}
                              {puedeEliminarTema(t) && (
                                <button onClick={() => { setMenuTema(null); setElimTema(t); setElimMotivo("") }} style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "#fff", padding: "9px 13px", fontSize: 12.5, color: "#A32D2D", cursor: "pointer", fontWeight: 700, borderTop: "1px solid #f4f5f9" }}>🗑 Eliminar punto…</button>
                              )}
                            </span>
                          </>
                        )}
                      </span>
                    )}
                    <span style={{ background: cerrado ? "#F2F2F7" : abierto >= 30 ? "#FDEAEA" : abierto >= 15 ? "#fdf3e6" : "#F2F2F7", color: agingC, fontWeight: 800, borderRadius: 999, padding: "2px 10px" }}>⏱ {abierto} d abierto</span>
                    <span>💬 {av?.n || 0} avance(s){av?.ult ? " · últ. " + (ultD === 0 ? "hoy" : "hace " + ultD + " d") : ""}</span>
                    {quieto && <span style={{ background: "#A32D2D", color: "#fff", fontWeight: 800, borderRadius: 999, padding: "2px 10px", fontSize: 10.5, letterSpacing: "0.04em" }}>🔕 SIN MOVIMIENTO</span>}
                    {planMap[t.id] && <span style={{ background: planMap[t.id].done === planMap[t.id].tot ? "#E1F5EE" : "#eef1f8", color: planMap[t.id].done === planMap[t.id].tot ? "#27500A" : NAVY, fontWeight: 800, borderRadius: 999, padding: "2px 10px" }}>📋 {planMap[t.id].done}/{planMap[t.id].tot} tareas</span>}
                    <button onClick={() => { setTemaOpen(abiertoSeg ? null : t.id); setAvanceTxt("") }} style={{ border: "none", background: abiertoSeg ? NAVY : "#f4f5f9", borderRadius: 6, padding: "3px 10px", fontSize: 11, color: abiertoSeg ? "#fff" : NAVY, cursor: "pointer", fontWeight: 700 }}>{abiertoSeg ? "Ocultar ▴" : "💬 Registrar avance ▾"}</button>
                    <button onClick={() => { setPlanOpen(planOpen === t.id ? null : t.id); setPlanAdd({ padreId: null, titulo: "", resp: "", fecha: "" }) }} style={{ border: "none", background: planOpen === t.id ? "#1F6E54" : "#e9f4ef", borderRadius: 6, padding: "3px 10px", fontSize: 11, color: planOpen === t.id ? "#fff" : "#1F6E54", cursor: "pointer", fontWeight: 700 }}>{planOpen === t.id ? "Ocultar plan ▴" : "📋 Plan de acción ▾"}</button>
                  </div>
                  {abiertoSeg && <SeguimientoTema avances={avancesDe(t.id)} nombreDe={nombreDe} valor={avanceTxt} setValor={setAvanceTxt} onAgregar={() => agregarAvance(t)} busy={avBusy} />}
                  {planOpen === t.id && (
                    <PlanAccionTema tema={t} lista={tareasDeTema(t.id)} nombreDe={nombreDe} usuariosDerivables={usuariosDerivables} cuId={cu.id}
                      planAdd={planAdd} setPlanAdd={setPlanAdd} busy={planBusy} chkMap={chkMap}
                      onCrear={() => crearTareaCompromiso(t)}
                      onCompletar={tt => avanceRapido(tt, "completada")} onAvisar={enviarAsignacion}
                      onAbrir={tt => { if (cerrarReunion()) abrirEditarTarea(tt) }}
                      planListo={planMap[t.id] && planMap[t.id].tot > 0 && planMap[t.id].done === planMap[t.id].tot && estadoTema(t) !== "cumplido"}
                      onCumplir={() => marcarTema(t, "cumplido")} />
                  )}
                </div>
              )
  }
  /* ── Tarjeta de un asunto: cabecera de seguimiento + su bajada por punto ── */
  const btnAsu = { border: "none", borderRadius: 7, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, cursor: "pointer", background: "#eef0f7", color: NAVY }
  const filaCerrada = (t, num, bloqueada) => {
    const est = estadoTema(t)
    const tp = est === "cumplido" ? { l: "Cumplido", c: "#27500A", bg: "#E1F5EE" } : TEMA_TIPOS[tipoTema({ estado: est })]
    return (
      <div key={t.id} id={"tema-" + t.id} style={{ display: "flex", gap: 9, alignItems: "flex-start", border: "1px solid #eceef3", borderRadius: 10, padding: "7px 11px", marginTop: 6, background: "#fff", flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, fontWeight: 800, color: "#8E8E93", minWidth: 30, paddingTop: 2 }}>{num}</span>
        <span style={{ fontSize: 9.5, fontWeight: 800, color: tp.c, background: tp.bg, borderRadius: 6, padding: "2px 7px", marginTop: 1 }}>{tp.l.toUpperCase()}</span>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: "#1C1C1E" }}>{t.tema || t.acuerdo}</div>
          {t.tema && t.acuerdo && <div style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "pre-wrap", marginTop: 1, lineHeight: 1.4 }}>{t.acuerdo}</div>}
          <div style={{ fontSize: 11, color: "#8E8E93", marginTop: 2 }}>{t.responsable_id ? "👤 " + nombreDe(t.responsable_id) : "sin responsable"}{est === "cumplido" && t.fecha_cumplido ? " · cumplido el " + fFecha(t.fecha_cumplido) + (t.cumplido_por ? " por " + nombreDe(t.cumplido_por) : "") : ""}</div>
        </div>
        {!bloqueada && puedeEliminarTema(t) && <button onClick={() => abrirEditarTema(t)} title="Editar" style={{ ...btnAsu, padding: "3px 9px" }}>✎</button>}
        {!bloqueada && !t.tarea_id && (
          <select value={t.estado || "no_iniciado"} onChange={e => marcarTema(t, e.target.value)} title="Cambiar estado o reabrir" style={{ ...css.select, padding: "3px 8px", fontSize: 11.5, width: "auto" }}>
            {Object.entries(TEMA_ESTADOS).map(([k, x]) => <option key={k} value={k}>{x.l}</option>)}
          </select>
        )}
      </div>
    )
  }
  const tarjetaAsunto = (a, L) => {
    const s = saludAsunto(a)
    const S = ASU_SALUD[s.k] || ASU_SALUD.ok
    const pr = ASU_PRIOR[a.prioridad] || ASU_PRIOR.media
    const puedeG = puedeGestionarAsunto(a)
    const resuelto = a.estado === "resuelto"
    const prog = !!reunionSel && estadoReu(reunionSel) === "programada"
    const num = {}
    s.pts.forEach((t, j) => { num[t.id] = L + "." + (j + 1) })
    let abiertos = s.pts.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
    if (modoReunion) abiertos = [...abiertos].sort((x, y) => rankTema(x) - rankTema(y) || String(x.fecha_compromiso || "9999").localeCompare(String(y.fecha_compromiso || "9999")))
    const cerrados = s.pts.filter(t => TEMA_CERRADOS.includes(estadoTema(t)))
    const nCum = cerrados.filter(t => estadoTema(t) === "cumplido").length
    const nDec = cerrados.filter(t => estadoTema(t) === "aprobada").length
    const nEst = cerrados.filter(t => estadoTema(t) === "permanente").length
    const nuevasAqui = temasNuevos.some(t => t.asunto_id === a.id)
    const org = reuniones.find(x => x.id === a.reunion_id)
    const bit = asuAvances.filter(x => x.asunto_id === a.id)
    const novs = bit.filter(x => x.tipo === "novedad")
    const bitOpen = asuBitOpen === a.id
    const cerrOpen = asuCerrOpen === a.id
    const sangria = { marginTop: 10, paddingLeft: isMobile ? 0 : 12, borderLeft: isMobile ? "none" : "2px solid #e3e7f3" }
    return (
      <div key={a.id} id={"asunto-" + a.id} style={{ border: "1px solid #d9dff0", borderLeft: "4px solid " + S.c, borderRadius: 14, background: resuelto ? "#fafafa" : "#fbfcff", padding: "12px 14px", marginBottom: 12 }}>
        <div style={{ display: "flex", gap: 11, alignItems: "flex-start", flexWrap: "wrap" }}>
          <span style={{ width: 30, height: 30, borderRadius: 8, background: resuelto ? "#AEAEB2" : "#16213e", color: "#fff", fontSize: 14, fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{L}</span>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.08em", color: "#8E8E93" }}>ASUNTO</span>
              <span title={s.motivos.join(" · ") || "Sin alertas"} style={{ fontSize: 10.5, fontWeight: 800, color: S.c, background: S.bg, borderRadius: 999, padding: "2px 9px" }}>● {S.l}</span>
              {!resuelto && <span style={{ fontSize: 10.5, fontWeight: 700, color: pr.c, background: pr.bg, borderRadius: 999, padding: "2px 9px" }}>Prioridad {pr.l.toLowerCase()}</span>}
            </div>
            <div style={{ fontSize: 15.5, fontWeight: 800, color: "#1C1C1E", marginTop: 3, lineHeight: 1.3 }}>{a.titulo}</div>
            <div style={{ fontSize: 11.5, color: "#5F5E5A", marginTop: 4, display: "flex", gap: 12, flexWrap: "wrap" }}>
              <span>👤 Dueño: <strong>{nombreDe(a.responsable_id)}</strong></span>
              {a.fecha_objetivo && <span style={{ color: !resuelto && s.dObj < 0 ? "#A32D2D" : !resuelto && s.dObj <= 7 ? "#854F0B" : "#5F5E5A", fontWeight: !resuelto && s.dObj <= 7 ? 700 : 400 }}>🎯 Objetivo {fFecha(a.fecha_objetivo)}{resuelto ? "" : s.dObj < 0 ? " · atrasado " + (-s.dObj) + " d" : s.dObj === 0 ? " · hoy" : " · en " + s.dObj + " d"}</span>}
              {a.proyecto_id && <span>📋 {nombreProy(a.proyecto_id)}</span>}
              {org && <span style={{ color: "#8E8E93" }}>planteado el {fFecha(org.fecha)}</span>}
              {!resuelto && s.prox && <span style={{ color: "#8E8E93" }}>próximo plazo {fFecha(s.prox)}</span>}
            </div>
          </div>
          <div style={{ width: isMobile ? "100%" : 180, flexShrink: 0 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#5F5E5A", marginBottom: 4 }}><span><strong>{s.cerr}</strong> de {s.tot} bajada(s) cerradas</span><span style={{ fontWeight: 800 }}>{s.pct}%</span></div>
            <div style={{ height: 7, borderRadius: 999, background: "#e6e9f2", overflow: "hidden" }}><div style={{ width: s.pct + "%", height: "100%", background: S.c }} /></div>
            {(s.ven > 0 || s.qui > 0) && !resuelto && (
              <div style={{ fontSize: 11, marginTop: 5, display: "flex", gap: 8, flexWrap: "wrap" }}>
                {s.ven > 0 && <span style={{ color: "#A32D2D", fontWeight: 800 }}>⚠ {s.ven} vencida(s)</span>}
                {s.qui > 0 && <span style={{ color: "#854F0B", fontWeight: 800 }}>🔕 {s.qui} sin movimiento</span>}
              </div>
            )}
          </div>
        </div>
        {a.contexto && (
          <div style={{ fontSize: 12.5, color: "#3A3A3C", marginTop: 9, lineHeight: 1.5, whiteSpace: "pre-wrap", background: "#fff", border: "1px solid #eceef3", borderRadius: 10, padding: "8px 11px" }}>
            <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.06em", color: "#8E8E93", marginRight: 7 }}>CONTEXTO</span>{a.contexto}
          </div>
        )}
        {resuelto && (
          <div style={{ fontSize: 12.5, color: "#27500A", marginTop: 9, lineHeight: 1.5, background: "#eef7ea", borderRadius: 10, padding: "8px 11px" }}>
            <strong>✓ Resuelto</strong>{a.cerrado_en ? " el " + fFecha(String(a.cerrado_en).slice(0, 10)) : ""}{a.cerrado_por ? " por " + nombreDe(a.cerrado_por) : ""}{a.conclusion ? " — " + a.conclusion : ""}
          </div>
        )}
        {!bitOpen && novs[0] && (
          <div style={{ fontSize: 11.5, color: "#5F5E5A", marginTop: 7, lineHeight: 1.45 }}>📝 <strong>Última novedad</strong> ({fFecha(String(novs[0].created_at).slice(0, 10))} · {nombreDe(novs[0].autor_id)}): {novs[0].contenido}</div>
        )}
        <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}>
          {!resuelto && !prog && <button onClick={() => agregarBajada(a)} style={{ ...btnAsu, background: "#16213e", color: "#fff" }}>＋ Agregar bajada</button>}
          <button onClick={() => { setAsuBitOpen(bitOpen ? null : a.id); setAsuNovTxt("") }} style={{ ...btnAsu, background: bitOpen ? NAVY : "#eef0f7", color: bitOpen ? "#fff" : NAVY }}>📝 Novedades ({novs.length}) {bitOpen ? "▴" : "▾"}</button>
          {puedeG && !resuelto && s.ab === 0 && <button onClick={() => setAsuCierre({ a, modo: "cerrar", texto: "" })} style={{ ...btnAsu, background: "#27500A", color: "#fff" }}>✓ Cerrar asunto</button>}
          {puedeG && resuelto && <button onClick={() => setAsuCierre({ a, modo: "reabrir", texto: "" })} style={btnAsu}>↺ Reabrir</button>}
          {puedeG && <button onClick={() => abrirEditarAsunto(a)} style={btnAsu}>✎ Editar</button>}
          <button onClick={() => copiarEnlace(linkPmo("reuniones", { asunto: a.id }), "el asunto")} title="Copiar el enlace directo a este asunto" style={btnAsu}>🔗</button>
          {puedeG && <button onClick={() => setAsuElim({ a, motivo: "" })} title="Eliminar la agrupación (las bajadas siguen como compromisos)" style={{ ...btnAsu, color: "#A32D2D", background: "#fdf0f0" }}>🗑</button>}
        </div>
        {bitOpen && (
          <div style={{ marginTop: 9, background: "#fff", border: "1px solid #eceef3", borderRadius: 10, padding: "9px 11px" }}>
            <div style={{ display: "flex", gap: 6 }}>
              <input value={asuNovTxt} onChange={e => setAsuNovTxt(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); agregarNovedadAsunto(a) } }}
                placeholder="Novedad del asunto: gestiones, acuerdos con terceros, cambios de escenario…" style={{ ...css.input, padding: "7px 10px", fontSize: 12.5, flex: 1 }} />
              <Bt v="pri" sm dis={!asuNovTxt.trim() || asuBusy} onClick={() => agregarNovedadAsunto(a)}>Registrar</Bt>
            </div>
            <div style={{ maxHeight: 240, overflowY: "auto", marginTop: 6 }}>
              {bit.map(x => (
                <div key={x.id} style={{ display: "flex", gap: 8, padding: "6px 0", borderTop: "1px solid #f4f5f9", fontSize: 12, alignItems: "flex-start" }}>
                  <span>{x.tipo === "novedad" ? "📝" : "⚙"}</span>
                  <div style={{ flex: 1 }}>
                    <div style={{ color: x.tipo === "novedad" ? "#1C1C1E" : "#5F5E5A", fontWeight: x.tipo === "novedad" ? 600 : 400, whiteSpace: "pre-wrap" }}>{x.contenido}</div>
                    <div style={{ fontSize: 10.5, color: "#AEAEB2", marginTop: 1 }}>{fFechaHora(x.created_at)}{x.autor_id ? " · " + nombreDe(x.autor_id) : ""}</div>
                  </div>
                </div>
              ))}
              {!bit.length && <div style={{ fontSize: 12, color: "#AEAEB2", padding: "6px 0" }}>Sin novedades registradas aún.</div>}
            </div>
          </div>
        )}
        {resuelto && s.ab > 0 && (
          <div style={{ marginTop: 9, fontSize: 12.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 10, padding: "8px 11px", lineHeight: 1.45 }}>
            ⚠ El asunto está resuelto pero tiene {s.ab} bajada(s) reabiertas: {puedeG ? "reábrelo para seguirlas en la mesa." : "su dueño debe reabrirlo para seguirlas."}
          </div>
        )}
        {!resuelto && s.k === "listo" && (
          <div style={{ marginTop: 9, fontSize: 12.5, color: "#0C447C", background: "#E6F1FB", borderRadius: 10, padding: "8px 11px", lineHeight: 1.45 }}>
            ✓ Todas las bajadas están cerradas. Si el asunto quedó resuelto, {puedeG ? "ciérralo con su conclusión." : "su dueño puede cerrarlo con la conclusión."}
          </div>
        )}
        {!resuelto && s.k === "vacio" && !nuevasAqui && (
          <div style={{ marginTop: 9, fontSize: 12.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 10, padding: "8px 11px", lineHeight: 1.45 }}>
            Este asunto aún no tiene bajadas: define qué se hará, quién y para cuándo{prog ? " (al iniciar la sesión)." : "."}
          </div>
        )}
        {abiertos.length > 0 && <div style={sangria}>{abiertos.map(t => tarjetaTema(t, num[t.id]))}</div>}
        {nuevasAqui && (
          <div style={sangria}>
            <div style={{ fontSize: 10.5, fontWeight: 800, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 6 }}>Bajadas nuevas · se guardan con «Guardar» abajo</div>
            <CapturaAcuerdos temas={temasNuevos} setTemas={setTemasNuevos} usuariosDerivables={usuariosDerivables} asistentes={reunionForm.asistentes}
              cuId={cu.id} nombreDe={nombreDe} proyVis={proyVis} proyReunion={a.proyecto_id || reunionForm.proyecto_id} fechaReunion={reunionForm.fecha}
              objetivosActivos={objetivos.filter(o => o.estado === "activo")} isMobile={isMobile} filtro={a.id} letra={L} numBase={s.tot} />
          </div>
        )}
        {cerrados.length > 0 && (
          <div style={{ ...sangria, marginTop: 8 }}>
            <button onClick={() => setAsuCerrOpen(cerrOpen ? null : a.id)} style={{ border: "none", background: "#eef7ea", color: "#27500A", borderRadius: 8, padding: "5px 12px", fontSize: 11.5, fontWeight: 800, cursor: "pointer" }}>
              ✔ {cerrados.length} bajada(s) cerrada(s){nCum ? " · " + nCum + " cumplida(s)" : ""}{nDec ? " · " + nDec + " decisión(es)" : ""}{nEst ? " · " + nEst + " estándar(es)" : ""} {cerrOpen ? "▴" : "▾"}
            </button>
            {cerrOpen && cerrados.map(t => filaCerrada(t, num[t.id], resuelto))}
          </div>
        )}
      </div>
    )
  }
  /* ── Plan de acción por compromiso: tareas/subtareas colgando del acta ── */
  const planMap = useMemo(() => {
    const m = {}
    tareas.forEach(t => { if (!t.tema_id) return; const x = m[t.tema_id] = m[t.tema_id] || { tot: 0, done: 0 }; x.tot++; if (t.estado === "completada") x.done++ })
    return m
  }, [tareas])
  const tareasDeTema = temaId => tareas.filter(t => t.tema_id === temaId)
  const logAvanceTemaAuto = async (temaId, contenido) => {
    try { await supabase.from('pmo_tema_avances').insert({ id: "AVA-" + uid(), tema_id: temaId, contenido, autor_id: cu.id }) } catch (e) { }
  }
  const crearTareaCompromiso = async tema => {
    if (!planAdd.titulo.trim()) return
    setPlanBusy(true)
    try {
      const proyDest = tema.proyecto_id || reunionSel?.proyecto_id || null
      const idT = "TSK-" + uid()
      const { error } = await supabase.from('pmo_tareas').insert({
        id: idT, proyecto_id: proyDest, tarea_padre_id: planAdd.padreId || null, tema_id: tema.id,
        titulo: planAdd.titulo.trim(),
        descripcion: 'Plan de acción del compromiso: ' + (tema.tema || tema.acuerdo || ''),
        responsable_id: planAdd.resp || null, asignado_por_id: cu.id, created_by: cu.id,
        fecha_vencimiento: planAdd.fecha || null,
        estado: 'pendiente', prioridad: 'media', avance_pct: 0, orden: tareasDeTema(tema.id).length
      })
      if (error) throw error
      await logAvanceTemaAuto(tema.id, (planAdd.padreId ? 'Subtarea' : 'Tarea') + ' del plan creada: ' + planAdd.titulo.trim() + (planAdd.resp && planAdd.resp !== cu.id ? ' → ' + nombreDe(planAdd.resp) : ''))
      if (proyDest) { await logTarea(proyDest, idT, 'derivacion', 'Tarea de compromiso de acta: ' + planAdd.titulo.trim()); await syncAvanceProyecto(proyDest) }
      if (planAdd.resp && planAdd.resp !== cu.id) {
        const u = usuarios.find(x => x.id === planAdd.resp)
        const link = linkCalendar({ titulo: "Tarea: " + planAdd.titulo.trim(), fecha: planAdd.fecha, detalles: "Compromiso de acta: " + (tema.tema || tema.acuerdo || "") + "\nGenerado desde ERP Proyectos - Outlet de Puertas SpA", correo: u?.correo })
        await notificarAsignacion({
          responsableId: planAdd.resp,
          asunto: "Nueva tarea de compromiso: " + planAdd.titulo.trim().slice(0, 90),
          mensaje: "Se te asigno una tarea del plan de accion de un compromiso de acta.\n\nTarea: " + planAdd.titulo.trim() + "\nCompromiso: " + (tema.tema || tema.acuerdo || "-") + (planAdd.fecha ? "\nVence: " + planAdd.fecha : "") + "\nAsignada por: " + (cu.nombre || cu.id) + (link ? "\n\nAgregala a tu Google Calendar:\n" + link : "") + "\n\n- ERP Proyectos - Outlet de Puertas SpA"
        })
        await crearEventoCalendar({ correo: u?.correo, titulo: "Tarea: " + planAdd.titulo.trim(), descripcion: "Compromiso: " + (tema.tema || tema.acuerdo || ""), fecha: planAdd.fecha })
      }
      setPlanAdd({ padreId: null, titulo: "", resp: "", fecha: "" })
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setPlanBusy(false) }
  }

  const nuevaSesion = async (rBase, op = {}) => {
    setReuSaving(true)
    try {
      const serie = serieDe(rBase)
      const ult = serie[serie.length - 1] || rBase
      const id = "REU-" + uid()
      const agendar = op.cuando === "agendar"
      const row = {
        id, titulo: ult.titulo, fecha: agendar && op.fecha ? op.fecha : hoy(),
        hora: (agendar ? op.hora : ult.hora) || null, lugar: String((agendar ? op.lugar : ult.lugar) || "").trim() || null,
        tipo: ult.tipo || "operativa", proyecto_id: ult.proyecto_id || null,
        asistentes: agendar && Array.isArray(op.asistentes) && op.asistentes.length ? op.asistentes : (Array.isArray(ult.asistentes) ? ult.asistentes : []), resumen: null,
        convocante_id: cu.id, created_by: cu.id, reunion_padre_id: ult.id, area: ult.area || null, comite_codigo: ult.comite_codigo || null
      }
      if (reuExt) { row.estado = agendar ? "programada" : "realizada"; row.pauta = agendar ? limpiarPauta(op.pauta) : [] }
      const { error } = await supabase.from('pmo_reuniones').insert(row)
      if (error) throw error
      let gcalWarn2 = ""
      if (row.hora) {
        const correoConv = (usuarios.find(x => x.id === cu.id) || {}).correo || cu.correo
        const invitados = row.asistentes.map(idd => (usuarios.find(x => x.id === idd) || {}).correo).filter(c => c && c.includes("@") && c !== correoConv)
        const ev = await crearEventoCalendar({ correo: correoConv, titulo: "Reunión: " + row.titulo, descripcion: (agendar ? "Sesión agendada" : "Sesión de seguimiento") + " · ERP Proyectos - Outlet de Puertas SpA\n\n" + linkReunion(id), fecha: row.fecha, hora: row.hora, invitados })
        if (ev && ev.ok === false && !ev.skip) gcalWarn2 = " · ⚠ la cita de calendario falló: " + (ev.error || "ver consola")
      }
      let citada = ""
      if (agendar && op.citar) {
        const n = await enviarCorreoSesion("citacion", row, row.asistentes)
        citada = n ? " · citación enviada a " + n + " persona(s)" : " · ⚠ no se pudo enviar la citación"
      }
      setMsg({ t: "ok", x: (agendar ? "Sesión agendada para el " + fDia(row.fecha) + (row.hora ? " " + row.hora : "") : "Nueva sesión creada — los compromisos abiertos se arrastran automáticamente") + citada + gcalWarn2 })
      await cargar('reu')
      const { data: nv } = await supabase.from('pmo_reuniones').select('*').eq('id', id).maybeSingle()
      if (abrirReunionVer(nv || row) && !agendar) setModoReunion(true)
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setReuSaving(false) }
  }

  /* ── Planificación: la próxima sesión se agenda con fecha, convocados, pauta y citación ── */
  const comiteDeSerie = rBase => {
    const serie = serieDe(rBase)
    const cod = (serie[0] || {}).comite_codigo || (rBase && rBase.comite_codigo)
    return cod ? comites.find(x => x.codigo === cod) || null : null
  }
  const sugerirFecha = rBase => {
    const serie = serieDe(rBase), ult = serie[serie.length - 1] || rBase
    const c = comiteDeSerie(rBase)
    const h = hoy()
    if (c && c.dia_semana) {   // reglamento constituido: el próximo día de sesión (1 = lunes … 7 = domingo)
      const d = new Date(h + "T12:00:00")
      for (let i = 0; i < 7; i++) { d.setDate(d.getDate() + 1); if ((d.getDay() || 7) === Number(c.dia_semana)) return fechaLocal(d) }
    }
    const per = String((c && c.periodicidad) || (String((serie[0] || {}).resumen || "").match(/^(SEMANAL|QUINCENAL|MENSUAL)/i) || [])[0] || "").toUpperCase()
    const paso = per === "QUINCENAL" ? 14 : per === "MENSUAL" ? 30 : 7
    let f = sumaDias(ult.fecha || h, paso), g = 0
    while (f <= h && g++ < 60) f = sumaDias(f, paso)
    return f
  }
  const abrirAgendar = rBase => {
    const serie = serieDe(rBase), ult = serie[serie.length - 1] || rBase
    const c = comiteDeSerie(rBase)
    // Pauta sugerida: orden del día estándar del comité + lo que quedó sin tratar en la sesión anterior
    const std = (Array.isArray(c && c.orden_dia_estandar) ? c.orden_dia_estandar : []).map(x => ({ id: "PA-" + uid(), texto: typeof x === "string" ? x : String((x && (x.texto || x.tema || x.titulo || x.nombre)) || ""), resp: "", min: (x && x.min) || "", tratado: false })).filter(x => x.texto.trim())
    const pend = pautaDe(ult).filter(x => !x.tratado && String(x.texto || "").trim()).map(x => ({ ...x, id: "PA-" + uid(), tratado: false }))
    setSesForm({
      base: rBase, cuando: "agendar", fecha: sugerirFecha(rBase),
      hora: ult.hora || (c && c.hora_inicio ? String(c.hora_inicio).slice(0, 5) : ""),
      lugar: ult.lugar || (c && c.lugar) || "",
      asistentes: Array.isArray(ult.asistentes) && ult.asistentes.length ? ult.asistentes : [cu.id],
      pauta: [...std, ...pend], citar: true
    })
  }
  // La sesión agendada se realiza: pasa a "realizada", todos presentes por defecto y Modo Reunión encendido
  const iniciarSesion = async r => {
    if (!r) return
    const h = hoy()
    const usarHoy = r.fecha === h || !reuExt || window.confirm("Esta sesión estaba agendada para el " + fDia(r.fecha) + ".\n\nAceptar: se realiza hoy y el acta queda con fecha " + fFecha(h) + ".\nCancelar: mantener la fecha agendada.")
    if (!usarHoy && !reuExt) return
    try {
      const upd = { fecha: usarHoy ? h : r.fecha, updated_at: new Date().toISOString() }
      if (reuExt) { upd.estado = "realizada"; if (!Array.isArray(r.presentes)) upd.presentes = Array.isArray(r.asistentes) ? r.asistentes : [] }
      const { error } = await supabase.from('pmo_reuniones').update(upd).eq('id', r.id)
      if (error) throw error
      setModoReunion(true)
      setMsg({ t: "ok", x: "Sesión iniciada: marca quién faltó, recorre la pauta y registra los acuerdos" })
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) }
  }
  const guardarPauta = async (r, items) => {
    try {
      const { error } = await supabase.from('pmo_reuniones').update({ pauta: limpiarPauta(items), updated_at: new Date().toISOString() }).eq('id', r.id)
      if (error) throw error
      setPautaEditando(false)
      setMsg({ t: "ok", x: "Pauta guardada" })
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) }
  }
  const marcarTratado = async (r, pid) => {
    const nv = pautaEdit.map(x => x.id === pid ? { ...x, tratado: !x.tratado } : x)
    setPautaEdit(nv)
    try {
      const { error } = await supabase.from('pmo_reuniones').update({ pauta: limpiarPauta(nv), updated_at: new Date().toISOString() }).eq('id', r.id)
      if (error) throw error
      cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) }
  }
  // Asistencia: convocados (asistentes) y quiénes estuvieron (presentes). Se guarda al tocar, sin botón.
  const guardarAsistencia = async (r, conv, pres) => {
    setReunionSel(s => s && s.id === r.id ? { ...s, asistentes: conv, presentes: pres } : s)
    setReunionForm(f => ({ ...f, asistentes: conv }))
    try {
      const { error } = await supabase.from('pmo_reuniones').update({ asistentes: conv, presentes: pres, updated_at: new Date().toISOString() }).eq('id', r.id)
      if (error) throw error
    } catch (e) { setMsg({ t: "error", x: e.message }) }
    cargar('reu')
  }
  const togglePresente = (r, idU) => {
    const pres = presentesDe(r)
    guardarAsistencia(r, Array.isArray(r.asistentes) ? r.asistentes : [], pres.includes(idU) ? pres.filter(x => x !== idU) : [...pres, idU])
  }
  const agregarAsistente = (r, idU) => {
    const conv = Array.isArray(r.asistentes) ? r.asistentes : []
    guardarAsistencia(r, conv.includes(idU) ? conv : [...conv, idU], [...new Set([...presentesDe(r), idU])])
  }

  /* ── Citación y acta por correo: un correo por persona, con SUS compromisos de la mesa ── */
  const textoTema = t => {
    const e = estadoTema(t)
    const tp = e === "aprobada" ? "Decisión" : e === "permanente" ? "Estándar" : "Compromiso"
    const txt = t.tema && t.acuerdo ? t.tema + " — " + t.acuerdo : (t.tema || t.acuerdo || "")
    return tp + ": " + txt + (t.responsable_id ? " · " + nombreDe(t.responsable_id) : "") +
      (t.fecha_compromiso && !["aprobada", "permanente"].includes(e) ? " · plazo " + fFecha(t.fecha_compromiso) + (vencidoTema(t) ? " (VENCIDO)" : "") : "")
  }
  const enviarCorreoSesion = async (tipo, r, destIds) => {
    // La sesión recién creada aún no está en el estado local: se agrega al final de su serie
    const serie0 = serieDe(r)
    const serie = serie0.some(x => x.id === r.id) ? serie0 : [...serie0, r]
    const ids = new Set(serie.map(x => x.id))
    const pos = Math.max(0, serie.findIndex(x => x.id === r.id))
    const abiertos = reunionTemas.filter(t => ids.has(t.reunion_id) && t.responsable_id && !TEMA_CERRADOS.includes(estadoTema(t)))
    const nVenc = abiertos.filter(vencidoTema).length
    const propios = reunionTemas.filter(t => t.reunion_id === r.id).sort((a, b) => (a.orden || 0) - (b.orden || 0))
    const previos = abiertos.filter(t => t.reunion_id !== r.id)
    const cuando = fDia(r.fecha) + (r.hora ? " · " + String(r.hora).slice(0, 5) + " h" : "")
    const pauta = pautaDe(r)
    const link = linkReunion(r.id)
    const pres = presentesDe(r)
    const asis = Array.isArray(r.asistentes) ? r.asistentes : []
    // Asuntos de la mesa: los correos ordenan los acuerdos por gran tema
    const mS = mapaAsuntosSerie(ids)
    const etq = t => (mS.num[t.id] ? mS.num[t.id] + " " : "")
    const asuAb = mS.lista.filter(a => a.estado !== "resuelto" && ((reuniones.find(x => x.id === a.reunion_id) || {}).fecha || "") <= (r.fecha || "9999"))
    const lineaAsu = (a, did) => {
      const s = saludAsunto(a)
      return "· " + mS.letra[a.id] + " — " + a.titulo + " (dueño " + nombreDe(a.responsable_id) + " · " + s.cerr + " de " + s.tot + " bajadas cerradas" + (s.ven ? ", " + s.ven + " vencida(s)" : "") + (a.fecha_objetivo ? " · objetivo " + fFecha(a.fecha_objetivo) : "") + ")" + (did && a.responsable_id === did ? "  ← lo lideras" : "")
    }
    const acuerdosTxt = lista => {
      const porAsu = {}, sueltos = []
      lista.forEach(t => { if (t.asunto_id && mS.letra[t.asunto_id]) (porAsu[t.asunto_id] = porAsu[t.asunto_id] || []).push(t); else sueltos.push(t) })
      const out = []
      mS.lista.forEach(a => {
        const xs = porAsu[a.id]
        if (!xs) return
        out.push("Asunto " + mS.letra[a.id] + ": " + a.titulo + " (dueño " + nombreDe(a.responsable_id) + ")")
        xs.forEach(t => out.push("· " + etq(t) + textoTema(t)))
      })
      if (sueltos.length && out.length) out.push("Otros acuerdos:")
      sueltos.forEach(t => out.push("· " + textoTema(t)))
      return out.join("\n")
    }
    let n = 0
    for (const did of destIds || []) {
      const u = usuarios.find(x => x.id === did)
      if (!u || !u.correo || !u.correo.includes("@")) continue
      const nom = (u.nombre || "").split(" ")[0] || ""
      const mios = abiertos.filter(t => t.responsable_id === did || (Array.isArray(t.corresponsables) && t.corresponsables.includes(did)))
        .sort((a, b) => String(a.fecha_compromiso || "9999").localeCompare(String(b.fecha_compromiso || "9999")))
      const bloqueMios = mios.length
        ? (tipo === "citacion" ? "Llega preparado(a): rindes " : "Tus compromisos abiertos en esta mesa: ") + mios.length + "\n" + mios.map(t => "· " + etq(t) + textoTema(t)).join("\n")
        : "No tienes compromisos abiertos en esta mesa."
      let asunto, cuerpo
      if (tipo === "citacion") {
        asunto = "Citación: " + r.titulo + " · " + cuando
        cuerpo = "Hola " + nom + ",\n\n" +
          "Quedaste convocado(a) a la sesión " + (pos + 1) + " de \"" + r.titulo + "\".\n" +
          "· Cuándo: " + cuando + "\n" + (r.lugar ? "· Dónde: " + r.lugar + "\n" : "") + "· Convoca: " + nombreDe(r.convocante_id || cu.id) + "\n\n" +
          "Pauta:\n" +
          (abiertos.length ? "· Revisión de compromisos abiertos (" + abiertos.length + (nVenc ? ", " + nVenc + " vencido(s)" : "") + ")\n" : "") +
          pauta.map(x => "· " + x.texto + (x.resp ? " — expone " + nombreDe(x.resp) : "") + (x.min ? " (" + x.min + " min)" : "")).join("\n") + (pauta.length ? "\n" : "") +
          (!abiertos.length && !pauta.length ? "· Por definir\n" : "") + "\n" +
          (asuAb.length ? "Asuntos en curso:\n" + asuAb.map(a => lineaAsu(a, did)).join("\n") + "\n\n" : "") +
          bloqueMios + "\n\n" +
          "Abre la sesión aquí:\n" + link + "\n\n" + (cu.nombre || "")
      } else {
        asunto = "Acta: " + r.titulo + " · " + fFecha(r.fecha)
        const ausentes = asis.filter(x => !pres.includes(x))
        const nPrevV = previos.filter(vencidoTema).length
        cuerpo = "Hola " + nom + ",\n\n" +
          "Te comparto el acta de la sesión " + (pos + 1) + " de \"" + r.titulo + "\" (" + cuando + ").\n" +
          "· Presentes: " + (pres.map(nombreDe).join(", ") || "—") + "\n" + (ausentes.length ? "· Ausentes: " + ausentes.map(nombreDe).join(", ") + "\n" : "") + "\n" +
          "Acuerdos de esta sesión (" + propios.length + "):\n" + (propios.length ? acuerdosTxt(propios) : "· No se registraron acuerdos nuevos.") + "\n\n" +
          (asuAb.length ? "Asuntos en seguimiento:\n" + asuAb.map(a => lineaAsu(a, did)).join("\n") + "\n\n" : "") +
          (previos.length ? "Siguen abiertos " + previos.length + " compromiso(s) de sesiones anteriores" + (nPrevV ? " (" + nPrevV + " vencidos)" : "") + ".\n\n" : "") +
          bloqueMios + "\n\n" +
          "El acta completa, con el PDF, está aquí:\n" + link + "\n\n" + (cu.nombre || "")
      }
      const { error } = await supabase.from('notificaciones').insert({
        id: uid(), tipo: "Email", destino_correo: u.correo, destino_nombre: u.nombre || u.correo,
        asunto: asunto.slice(0, 180), mensaje: cuerpo, estado: "Pendiente", usuario: cu.nombre || cu.id, rol: cu.rol || null,
        fecha: hoy(), hora: hora()
      })
      if (!error) n++
    }
    if (n && reuExt) {
      const campo = tipo === "citacion" ? "citacion_enviada_en" : "acta_enviada_en"
      try { await supabase.from('pmo_reuniones').update({ [campo]: new Date().toISOString() }).eq('id', r.id) } catch (e) { }
    }
    return n
  }
  const conCorreo = idU => { const u = usuarios.find(x => x.id === idU); return !!(u && u.correo && u.correo.includes("@")) }
  const abrirEnvio = (tipo, r) => {
    if (!r) return
    if (tipo === "acta" && sinGuardar) { setMsg({ t: "error", x: "Guarda primero los " + sinGuardar + " acuerdo(s) escritos: el acta se envía con lo guardado." }); return }
    const cand = [...new Set([...(Array.isArray(r.asistentes) ? r.asistentes : []), ...presentesDe(r)])]
    setEnvio({ tipo, r, dest: cand.filter(conCorreo) })
  }
  const confirmarEnvio = async () => {
    if (!envio) return
    setEnvBusy(true)
    try {
      const n = await enviarCorreoSesion(envio.tipo, envio.r, envio.dest)
      setMsg(n ? { t: "ok", x: (envio.tipo === "citacion" ? "Citación" : "Acta") + " enviada a " + n + " persona(s)" } : { t: "error", x: "No se pudo enviar: revisa que tengan correo registrado" })
      setEnvio(null)
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setEnvBusy(false) }
  }

  /* ── Asuntos: crear, editar, novedades, cerrar, reabrir, agrupar, desglosar ── */
  const logAsunto = async (aid, contenido, tipo = "sistema") => {
    try { await supabase.from('pmo_asunto_avances').insert({ id: "AAV-" + uid(), asunto_id: aid, tipo, contenido, autor_id: cu.id }) } catch (e) { }
  }
  const puedeGestionarAsunto = a => {
    if (!a) return false
    if (esGlobal || a.responsable_id === cu.id || a.created_by === cu.id) return true
    const r = reuniones.find(x => x.id === a.reunion_id)
    const raiz = r ? serieDe(r)[0] : null
    return !!((r && (r.convocante_id === cu.id || r.created_by === cu.id)) || (raiz && (raiz.convocante_id === cu.id || raiz.created_by === cu.id)))
  }
  const enfocarAsunto = a => {
    setTimeout(() => {
      try { const el = document.getElementById("asunto-" + a.id); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }) } catch (e) { }
    }, 350)
  }
  // Se abre la sesión vigente de la serie (la última realizada): ahí se rinde y se agregan bajadas
  const sesionVigente = r => { const s = serieDe(r); return s.filter(x => estadoReu(x) !== "programada").slice(-1)[0] || s.slice(-1)[0] || r }
  const abrirAsunto = a => {
    const r = reuniones.find(x => x.id === a.reunion_id)
    if (!r) { setMsg({ t: "error", x: "No se encontró la reunión de ese asunto" }); return }
    setTab("reuniones")
    if (abrirReunionVer(sesionVigente(r))) { if (a.estado === "resuelto") setAsuResOpen(true); enfocarAsunto(a) }
  }
  const notificarDuenoAsunto = async (a, reuTitulo, bajadas) => {
    if (!a.responsable_id || a.responsable_id === cu.id) return
    await notificarAsignacion({
      responsableId: a.responsable_id,
      asunto: "Asunto a tu cargo: " + String(a.titulo || "").slice(0, 90),
      mensaje: "Quedaste como dueño del asunto '" + a.titulo + "'" + (reuTitulo ? " de la reunión '" + reuTitulo + "'" : "") + ".\n\n" +
        (a.contexto ? "Contexto: " + a.contexto + "\n\n" : "") +
        (a.fecha_objetivo ? "Fecha objetivo: " + fFecha(a.fecha_objetivo) + "\n\n" : "") +
        (bajadas.length ? "Bajadas:\n" + bajadas.map(t => "· " + textoCorto(t, 140) + (t.responsable_id ? " — " + nombreDe(t.responsable_id) : "") + (t.fecha_compromiso ? " · plazo " + fFecha(t.fecha_compromiso) : "")).join("\n") + "\n\n" : "") +
        "Como dueño respondes por el asunto completo: que cada bajada avance y cerrarlo con su conclusión cuando se resuelva.\n\n" +
        linkPmo("reuniones", { asunto: a.id }) + "\n\n" + (cu.nombre || "")
    })
  }
  const nuevoAsuntoCaptura = () => {
    const b = { ...ASUNTO_VACIO(), responsable_id: cu.id }
    setAsuntosNuevos(xs => [...xs, b])
    setTemasNuevos(ts => [...ts, { ...TEMA_VACIO, asunto_id: b.id }])
    setTimeout(() => { try { const el = document.querySelector('[data-asu="' + b.id + '"]'); if (el) { el.focus(); el.scrollIntoView({ behavior: "smooth", block: "center" }) } } catch (e) { } }, 90)
  }
  const agregarBajada = a => {
    const idx = temasNuevos.length
    setTemasNuevos(ts => [...ts, { ...TEMA_VACIO, asunto_id: a.id }])
    setTimeout(() => { try { const el = document.querySelector('[data-acu="' + idx + '"]'); if (el) { el.focus(); el.scrollIntoView({ behavior: "smooth", block: "center" }) } } catch (e) { } }, 90)
  }
  const abrirEditarAsunto = a => setAsuForm({ a, titulo: a.titulo || "", contexto: a.contexto || "", responsable_id: a.responsable_id || "", prioridad: a.prioridad || "media", fecha_objetivo: a.fecha_objetivo || "", proyecto_id: a.proyecto_id || "", objetivo_id: a.objetivo_id || "" })
  const guardarAsuntoEdit = async () => {
    const f = asuForm, a = f && f.a
    if (!a) return
    if (!f.titulo.trim()) { setMsg({ t: "error", x: "El asunto necesita un título" }); return }
    if (!f.responsable_id) { setMsg({ t: "error", x: "Todo asunto tiene un dueño que responde por él" }); return }
    const cambios = []
    if (f.titulo.trim() !== (a.titulo || "").trim()) cambios.push("título: «" + a.titulo + "» → «" + f.titulo.trim() + "»")
    if (f.responsable_id !== (a.responsable_id || "")) cambios.push("dueño: " + nombreDe(a.responsable_id) + " → " + nombreDe(f.responsable_id))
    if ((f.fecha_objetivo || "") !== (a.fecha_objetivo || "")) cambios.push("fecha objetivo: " + (a.fecha_objetivo ? fFecha(a.fecha_objetivo) : "sin fecha") + " → " + (f.fecha_objetivo ? fFecha(f.fecha_objetivo) : "sin fecha"))
    if ((f.prioridad || "media") !== (a.prioridad || "media")) cambios.push("prioridad: " + (ASU_PRIOR[a.prioridad] || ASU_PRIOR.media).l + " → " + (ASU_PRIOR[f.prioridad] || ASU_PRIOR.media).l)
    if (f.contexto.trim() !== (a.contexto || "").trim()) cambios.push("contexto actualizado")
    if ((f.proyecto_id || "") !== (a.proyecto_id || "")) cambios.push("proyecto: " + (a.proyecto_id ? nombreProy(a.proyecto_id) : "ninguno") + " → " + (f.proyecto_id ? nombreProy(f.proyecto_id) : "ninguno"))
    if ((f.objetivo_id || "") !== (a.objetivo_id || "")) cambios.push("meta de empresa actualizada")
    if (!cambios.length) { setAsuForm(null); return }
    setAsuBusy(true)
    try {
      const { error } = await supabase.from('pmo_asuntos').update({
        titulo: f.titulo.trim(), contexto: f.contexto.trim() || null, responsable_id: f.responsable_id, prioridad: f.prioridad || "media",
        fecha_objetivo: f.fecha_objetivo || null, proyecto_id: f.proyecto_id || null, objetivo_id: f.objetivo_id || null, updated_at: new Date().toISOString()
      }).eq('id', a.id)
      if (error) throw error
      await logAsunto(a.id, "✎ Asunto actualizado por " + (cu.nombre || cu.id) + " — " + cambios.join(" · "))
      if (f.responsable_id !== (a.responsable_id || "")) {
        const r = reuniones.find(x => x.id === a.reunion_id)
        await notificarDuenoAsunto({ ...a, titulo: f.titulo.trim(), contexto: f.contexto.trim(), fecha_objetivo: f.fecha_objetivo, responsable_id: f.responsable_id }, r ? r.titulo : "", (puntosMap[a.id] || []).filter(t => !TEMA_CERRADOS.includes(estadoTema(t))))
      }
      setMsg({ t: "ok", x: "Asunto actualizado — el cambio queda en su bitácora" })
      setAsuForm(null)
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setAsuBusy(false) }
  }
  const agregarNovedadAsunto = async a => {
    const x = asuNovTxt.trim()
    if (!x) return
    setAsuBusy(true)
    try {
      const { error } = await supabase.from('pmo_asunto_avances').insert({ id: "AAV-" + uid(), asunto_id: a.id, tipo: "novedad", contenido: x, autor_id: cu.id })
      if (error) throw error
      setAsuNovTxt("")
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setAsuBusy(false) }
  }
  // Cerrar exige bajadas cerradas y una conclusión; reabrir exige motivo. Ambos quedan en la bitácora del asunto.
  const guardarCierreAsunto = async () => {
    const c = asuCierre
    if (!c) return
    const a = c.a
    const txt = (c.texto || "").trim()
    if (c.modo === "cerrar") {
      const ab = (puntosMap[a.id] || []).filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
      if (ab.length) { setMsg({ t: "error", x: "Quedan " + ab.length + " bajada(s) abiertas: ciérralas, reprográmalas o sácalas del asunto antes de cerrarlo" }); return }
      if (!txt) { setMsg({ t: "error", x: "Escribe la conclusión: cómo se resolvió el asunto" }); return }
    } else if (!txt) { setMsg({ t: "error", x: "Indica por qué se reabre" }); return }
    setAsuBusy(true)
    try {
      const upd = c.modo === "cerrar"
        ? { estado: "resuelto", conclusion: txt, cerrado_en: new Date().toISOString(), cerrado_por: cu.id, updated_at: new Date().toISOString() }
        : { estado: "abierto", cerrado_en: null, cerrado_por: null, updated_at: new Date().toISOString() }
      const { error } = await supabase.from('pmo_asuntos').update(upd).eq('id', a.id)
      if (error) throw error
      await logAsunto(a.id, c.modo === "cerrar" ? "✓ Asunto resuelto por " + (cu.nombre || cu.id) + ": " + txt : "↺ Asunto reabierto por " + (cu.nombre || cu.id) + ": " + txt)
      setMsg({ t: "ok", x: c.modo === "cerrar" ? "Asunto cerrado como resuelto" : "Asunto reabierto" })
      setAsuCierre(null)
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setAsuBusy(false) }
  }
  // Eliminar la agrupación no borra compromisos: las bajadas siguen vigentes como compromisos sueltos
  const eliminarAsunto = async () => {
    const e0 = asuElim
    if (!e0) return
    if (!e0.motivo.trim()) { setMsg({ t: "error", x: "Indica el motivo" }); return }
    setAsuBusy(true)
    try {
      const a = e0.a
      const pts = puntosMap[a.id] || []
      const { error } = await supabase.from('pmo_asuntos').update({ eliminado_en: new Date().toISOString(), eliminado_por: cu.id, eliminado_motivo: e0.motivo.trim() }).eq('id', a.id)
      if (error) throw error
      if (pts.length) {
        const { error: e2 } = await supabase.from('pmo_reunion_temas').update({ asunto_id: null, asunto_orden: null }).eq('asunto_id', a.id)
        if (e2) throw e2
        for (const t of pts) await logAvanceTemaAuto(t.id, "📂 Se eliminó la agrupación «" + a.titulo + "»: el punto sigue vigente como compromiso suelto")
      }
      await logAsunto(a.id, "🗑 Agrupación eliminada por " + (cu.nombre || cu.id) + " — motivo: " + e0.motivo.trim())
      setMsg({ t: "ok", x: "Asunto eliminado" + (pts.length ? " — sus " + pts.length + " punto(s) siguen como compromisos sueltos" : "") })
      setAsuElim(null)
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setAsuBusy(false) }
  }
  // Agrupar un punto en un asunto existente o en uno nuevo (útil para ordenar actas anteriores)
  const abrirMoverTema = t => { setMenuTema(null); setMoverT({ t, sel: t.asunto_id || "", nuevo: "", resp: t.responsable_id || cu.id }) }
  const guardarMoverTema = async () => {
    const m = moverT
    if (!m) return
    const t = m.t
    let destino = m.sel || null
    const antes = asuntoDe(t.asunto_id)
    if (destino !== "__nuevo" && (destino || null) === (t.asunto_id || null)) { setMoverT(null); return }
    setAsuBusy(true)
    try {
      let tituloDst = destino && destino !== "__nuevo" ? (asuntoDe(destino) || {}).titulo : ""
      if (destino === "__nuevo") {
        if (!m.nuevo.trim()) throw new Error("Escribe el título del nuevo asunto")
        const nid = "ASU-" + uid()
        const { error: eA } = await supabase.from('pmo_asuntos').insert({
          id: nid, reunion_id: reunionSel ? sesionVigente(reunionSel).id : t.reunion_id, titulo: m.nuevo.trim(), responsable_id: m.resp || cu.id,
          prioridad: "media", estado: "abierto", orden: asuntos.length, created_by: cu.id, proyecto_id: t.proyecto_id || null
        })
        if (eA) throw eA
        await logAsunto(nid, "📂 Asunto creado al agrupar puntos existentes del acta")
        destino = nid; tituloDst = m.nuevo.trim()
      }
      const { error } = await supabase.from('pmo_reunion_temas').update({ asunto_id: destino, asunto_orden: destino ? sigOrdenAsu(destino) : null }).eq('id', t.id)
      if (error) throw error
      await logAvanceTemaAuto(t.id, destino ? "📂 Agrupado en el asunto «" + tituloDst + "»" + (antes ? " (antes en «" + antes.titulo + "»)" : "") : "📂 Sacado del asunto «" + (antes ? antes.titulo : "") + "»: queda como compromiso suelto")
      if (antes) await logAsunto(antes.id, "↗ Salió del asunto el punto «" + textoCorto(t) + "»")
      if (destino) await logAsunto(destino, "↳ Se incorporó el punto «" + textoCorto(t) + "»")
      setMsg({ t: "ok", x: destino ? "Punto agrupado en «" + tituloDst + "»" : "El punto quedó como compromiso suelto" })
      setMoverT(null)
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setAsuBusy(false) }
  }
  // Desglosar: el compromiso pasa a ser la bajada 1 (con su historial) y se crean las demás bajadas
  const abrirDesglose = t => {
    setMenuTema(null)
    const partes = dividirBajadas(t.acuerdo)
    const tit = (t.tema || "").trim()
    setDesglose({
      t, id: "ASU-" + uid(), titulo: tit || partes[0] || "", contexto: (t.acuerdo || "").trim(),
      responsable_id: t.responsable_id || cu.id, prioridad: "media", fecha_objetivo: t.fecha_compromiso && t.fecha_compromiso >= hoy() ? t.fecha_compromiso : "",
      base: ((partes.length ? partes[0] : tit) || "").slice(0, 300),
      // Las bajadas nuevas heredan responsable; el plazo solo si aún no vence (si venció, se define de nuevo)
      filas: (partes.length > 1 ? partes.slice(1) : [""]).map(x => ({ texto: x.slice(0, 300), estado: "no_iniciado", responsable_id: t.responsable_id || "", fecha_compromiso: t.fecha_compromiso && t.fecha_compromiso >= hoy() ? t.fecha_compromiso : "" })),
      paso: 0, hechas: 0
    })
  }
  const guardarDesglose = async () => {
    const d = desglose
    if (!d) return
    const t = d.t
    if (!d.titulo.trim()) { setMsg({ t: "error", x: "El asunto necesita un título" }); return }
    if (!d.responsable_id) { setMsg({ t: "error", x: "El asunto necesita un dueño" }); return }
    if (!d.base.trim()) { setMsg({ t: "error", x: "La bajada 1 necesita texto" }); return }
    const nuevas = d.filas.filter(x => x.texto.trim())
    const malas = nuevas.filter(x => { const f = faltaTema({ tema: x.texto, acuerdo: "", estado: x.estado, responsable_id: x.responsable_id, fecha_compromiso: x.fecha_compromiso }); return f && f.nivel === "error" })
    if (malas.length) { setMsg({ t: "error", x: malas.length + " bajada(s) tienen responsable pero no fecha. Sin plazo no hay seguimiento." }); return }
    const destReu = reunionSel ? sesionVigente(reunionSel).id : t.reunion_id   // nunca en una sesión solo agendada
    const r = reuniones.find(x => x.id === destReu)
    setAsuBusy(true)
    let paso = d.paso || 0, hechas = d.hechas || 0
    try {
      if (paso < 1) {
        const { error } = await supabase.from('pmo_asuntos').insert({
          id: d.id, reunion_id: t.reunion_id, titulo: d.titulo.trim(), contexto: d.contexto.trim() || null, responsable_id: d.responsable_id,
          prioridad: d.prioridad || "media", fecha_objetivo: d.fecha_objetivo || null, proyecto_id: t.proyecto_id || null, objetivo_id: t.objetivo_id || null,
          estado: "abierto", orden: asuntos.length, created_by: cu.id
        })
        if (error) throw error
        paso = 1
      }
      if (paso < 2) {
        const original = ((t.tema || "") + (t.tema && t.acuerdo ? " — " : "") + (t.acuerdo || "")).trim()
        const updT = { asunto_id: d.id, asunto_orden: 1 }
        if (d.base.trim() !== (t.tema || "").trim() || (t.acuerdo || "").trim()) { updT.tema = d.base.trim(); updT.acuerdo = null }
        const { error } = await supabase.from('pmo_reunion_temas').update(updT).eq('id', t.id)
        if (error) throw error
        await logAvanceTemaAuto(t.id, "📂 Desglosado en el asunto «" + d.titulo.trim() + "» como su bajada 1. Texto original: «" + original + "»")
        paso = 2
      }
      const base = reunionTemas.filter(x => x.reunion_id === destReu).length
      for (let i = hechas; i < nuevas.length; i++) {
        const x = nuevas[i]
        const fijo = ["aprobada", "permanente"].includes(x.estado)
        const row = {
          id: "TEM-" + uid(), reunion_id: destReu, orden: base + i, tema: x.texto.trim(), acuerdo: null,
          responsable_id: x.responsable_id || null, corresponsables: [], proyecto_id: t.proyecto_id || null,
          estado: x.estado || "no_iniciado", fecha_compromiso: fijo ? null : (x.fecha_compromiso || null), tarea_id: null,
          asunto_id: d.id, asunto_orden: i + 2, objetivo_id: t.objetivo_id || null
        }
        const { error } = await supabase.from('pmo_reunion_temas').insert(row)
        if (error) throw error
        hechas = i + 1
        if (row.responsable_id && row.responsable_id !== cu.id && !fijo) {
          await notificarAsignacion({
            responsableId: row.responsable_id,
            asunto: "Compromiso de reunion asignado: " + row.tema.slice(0, 90),
            mensaje: "En la reunion '" + (r ? r.titulo : "") + "' se te asigno una bajada del asunto '" + d.titulo.trim() + "'.\n\nCompromiso: " + row.tema + (row.fecha_compromiso ? "\nPlazo: " + fFecha(row.fecha_compromiso) : "") + "\nDueño del asunto: " + nombreDe(d.responsable_id) + "\nAsignado por: " + (cu.nombre || cu.id) + "\n\n" + linkPmo("reuniones", { asunto: d.id })
          })
        }
      }
      await logAsunto(d.id, "📂 Asunto creado al desglosar «" + textoCorto(t, 90) + "» en " + (nuevas.length + 1) + " bajada(s)")
      await notificarDuenoAsunto({ id: d.id, titulo: d.titulo.trim(), contexto: d.contexto.trim(), fecha_objetivo: d.fecha_objetivo, responsable_id: d.responsable_id }, r ? r.titulo : "", [{ ...t, tema: d.base.trim(), acuerdo: null }, ...nuevas.map(x => ({ tema: x.texto, responsable_id: x.responsable_id, fecha_compromiso: x.fecha_compromiso }))])
      setMsg({ t: "ok", x: "Asunto creado con " + (nuevas.length + 1) + " bajada(s) — el compromiso original quedó como la bajada 1, con su historial" })
      setDesglose(null)
      await cargar('reu')
      enfocarAsunto({ id: d.id })
    } catch (e) {
      setDesglose(v => v ? { ...v, paso, hechas } : v)
      setMsg({ t: "error", x: (paso || hechas ? "Se guardó una parte; vuelve a confirmar para completar. Detalle: " : "") + e.message })
      if (paso || hechas) { try { await cargar('reu') } catch (e2) { } }
    } finally { setAsuBusy(false) }
  }

  const logTarea = async (proyId, tareaId, tipo, contenido) => {
    try { await supabase.from('pmo_bitacora').insert({ proyecto_id: proyId, tarea_id: tareaId, tipo, contenido, autor_id: cu.id }) } catch (e) { }
  }
  // Correo de asignación: inserta en 'notificaciones' → el trigger + edge function envían (igual que Compras)
  const notificarAsignacion = async ({ responsableId, asunto, mensaje }) => {
    try {
      if (!responsableId || responsableId === cu.id) return
      const u = usuarios.find(x => x.id === responsableId)
      if (!u || !u.correo || !u.correo.includes("@")) return
      await supabase.from('notificaciones').insert({
        id: uid(), tipo: "Email", destino_correo: u.correo, destino_nombre: u.nombre || u.correo,
        asunto, mensaje, estado: "Pendiente", usuario: cu.nombre || cu.id, rol: cu.rol || null,
        fecha: hoy(), hora: hora()
      })
    } catch (e) { /* la notificación nunca bloquea la operación */ }
  }
  // Evento real en el Google Calendar del usuario (requiere edge function 'google-calendar' + flag gcal_activo)
  const crearEventoCalendar = async ({ correo, titulo, descripcion, fecha, hora: horaEv, duracionMin, invitados }) => {
    try {
      if (cfgSys.gcal_activo !== "true" || !correo || !fecha) return { ok: false, skip: true }
      const { data, error } = await supabase.functions.invoke('google-calendar', {
        body: { correo, titulo, descripcion: descripcion || "", fecha, hora: horaEv || null, duracion_min: duracionMin || 60, invitados: invitados || [] }
      })
      if (error) throw error
      if (data && data.ok === false) throw new Error(data.error || "rechazado por la función")
      return { ok: true }
    } catch (e) {
      console.warn("[google-calendar]", e)   // visible en consola para diagnóstico
      return { ok: false, error: (e && e.message) || String(e) }
    }
  }
  // Cambiar estado de un compromiso de acta (los sin tarea vinculada)
  const marcarTema = (t, nuevoEstado) => {
    // Los estados de cierre son decisiones: se confirman con guía. El resto es directo.
    if (["cumplido", "aprobada", "permanente"].includes(nuevoEstado)) { setEstConfirm({ t, v: nuevoEstado }); setEstNota(""); return }
    return marcarTemaDirecto(t, nuevoEstado)
  }
  const marcarTemaDirecto = async (t, nuevoEstado, nota) => {
    try {
      const upd = { estado: nuevoEstado }
      if (nuevoEstado === "cumplido") { upd.cumplido_por = cu.id; upd.fecha_cumplido = hoy() }
      else { upd.cumplido_por = null; upd.fecha_cumplido = null }
      const { error } = await supabase.from('pmo_reunion_temas').update(upd).eq('id', t.id)
      if (error) throw error
      try { await supabase.from('pmo_tema_avances').insert({ id: "AVA-" + uid(), tema_id: t.id, contenido: "Estado cambiado a: " + ((TEMA_ESTADOS[nuevoEstado] || {}).l || nuevoEstado) + (nota ? " — " + nota : ""), autor_id: cu.id }) } catch (e2) { }
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) }
  }
  /* ── Corregir un acuerdo ya guardado (texto / responsable): mismo permiso que eliminar, y deja huella ── */
  const abrirEditarTema = t => { setMenuTema(null); setEditTema(t); setEditForm({ tema: t.tema || "", acuerdo: t.acuerdo || "", responsable_id: t.responsable_id || "", fecha: "", asunto_id: t.asunto_id || "" }) }
  const guardarEdicionTema = async () => {
    const t = editTema
    if (!t) return
    const tema = editForm.tema.trim(), acuerdo = editForm.acuerdo.trim(), resp = editForm.responsable_id || null
    if (!tema && !acuerdo) { setMsg({ t: "error", x: "El acuerdo no puede quedar sin texto" }); return }
    const esFijo = ["aprobada", "permanente"].includes(estadoTema(t))
    const fecha = t.fecha_compromiso || editForm.fecha || null
    if (resp && !fecha && !esFijo) { setMsg({ t: "error", x: "Un compromiso con responsable necesita fecha: indícala para guardar" }); return }
    const corta = x => { const v = String(x || "").trim(); return v ? '"' + (v.length > 70 ? v.slice(0, 70) + "…" : v) + '"' : "(vacío)" }
    const cambios = []
    if (tema !== (t.tema || "").trim()) cambios.push("título: " + corta(t.tema) + " → " + corta(tema))
    if (acuerdo !== (t.acuerdo || "").trim()) cambios.push("detalle: " + corta(t.acuerdo) + " → " + corta(acuerdo))
    if (resp !== (t.responsable_id || null)) cambios.push("responsable: " + (t.responsable_id ? nombreDe(t.responsable_id) : "sin responsable") + " → " + (resp ? nombreDe(resp) : "sin responsable"))
    if (!t.fecha_compromiso && fecha) cambios.push("plazo: " + fFecha(fecha))
    const asuAntes = t.asunto_id || null, asuDesp = asuExt ? (editForm.asunto_id || null) : asuAntes
    if (asuDesp !== asuAntes) cambios.push("asunto: " + (asuAntes ? "«" + ((asuntoDe(asuAntes) || {}).titulo || "") + "»" : "ninguno") + " → " + (asuDesp ? "«" + ((asuntoDe(asuDesp) || {}).titulo || "") + "»" : "ninguno"))
    if (!cambios.length) { setEditTema(null); return }
    setEditBusy(true)
    try {
      const upd = { tema: tema || null, acuerdo: acuerdo || null, responsable_id: resp }
      if (!t.fecha_compromiso && fecha) upd.fecha_compromiso = fecha
      if (asuDesp !== asuAntes) { upd.asunto_id = asuDesp; upd.asunto_orden = asuDesp ? sigOrdenAsu(asuDesp) : null }
      if (resp) upd.corresponsables = (Array.isArray(t.corresponsables) ? t.corresponsables : []).filter(x => x !== resp)
      const { error } = await supabase.from('pmo_reunion_temas').update(upd).eq('id', t.id)
      if (error) throw error
      // La tarea vinculada sigue al acuerdo: mismo título y mismo responsable
      if (t.tarea_id) {
        const updT = { titulo: (acuerdo || tema).slice(0, 200) }
        if (resp) updT.responsable_id = resp
        await supabase.from('pmo_tareas').update(updT).eq('id', t.tarea_id)
      }
      await logAvanceTemaAuto(t.id, "✎ Acuerdo corregido por " + (cu.nombre || cu.id) + " — " + cambios.join(" · "))
      if (asuDesp !== asuAntes) {
        if (asuAntes) await logAsunto(asuAntes, "↗ Salió del asunto el punto «" + textoCorto({ tema, acuerdo }) + "»")
        if (asuDesp) await logAsunto(asuDesp, "↳ Se incorporó el punto «" + textoCorto({ tema, acuerdo }) + "»")
      }
      if (resp && resp !== (t.responsable_id || null) && resp !== cu.id) {
        const r = reuniones.find(x => x.id === t.reunion_id)
        await notificarAsignacion({
          responsableId: resp,
          asunto: "Compromiso de reunion asignado: " + (acuerdo || tema).slice(0, 90),
          mensaje: "Se te asigno un compromiso de la reunion '" + (r?.titulo || "") + "'.\n\nAcuerdo: " + (tema || acuerdo) + (tema && acuerdo ? "\nDetalle: " + acuerdo : "") + (fecha ? "\nPlazo: " + fecha : "") + "\nAsignado por: " + (cu.nombre || cu.id)
        })
      }
      setMsg({ t: "ok", x: "Acuerdo corregido — el cambio queda en su historial" })
      setEditTema(null)
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setEditBusy(false) }
  }

  /* ── Reprogramar un compromiso: exige motivo y queda contado ── */
  const guardarReprog = async () => {
    if (!reprog || !reprogForm.fecha || !reprogForm.motivo.trim()) { setMsg({ t: "error", x: "La nueva fecha y el motivo son obligatorios" }); return }
    setReprogBusy(true)
    try {
      const { error } = await supabase.from('pmo_reunion_temas').update({ fecha_compromiso: reprogForm.fecha }).eq('id', reprog.id)
      if (error) throw error
      // el trigger cuenta la reprogramación; aquí queda el motivo declarado
      await supabase.from('pmo_tema_avances').insert({ id: "AVA-" + uid(), tema_id: reprog.id, contenido: "Motivo de la reprogramación: " + reprogForm.motivo.trim(), autor_id: cu.id })
      setMsg({ t: "ok", x: "Plazo reprogramado — queda registrado en la traza" })
      setReprog(null); setReprogForm({ fecha: "", motivo: "" })
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setReprogBusy(false) }
  }
  const resolverEscalamiento = async (t, queSeResolvio) => {
    try {
      const { error } = await supabase.from('pmo_reunion_temas').update({ escalado_a: null, escalado_en: null, escalado_motivo: null }).eq('id', t.id)
      if (error) throw error
      await supabase.from('pmo_tema_avances').insert({ id: "AVA-" + uid(), tema_id: t.id, contenido: "⬇ Escalamiento resuelto por " + (cu.nombre || cu.id) + ": " + queSeResolvio, autor_id: cu.id })
      setMsg({ t: "ok", x: "Escalamiento resuelto — el compromiso vuelve a su responsable con el camino destrabado" })
      setResolverEsc(null); setResTexto("")
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) }
  }

  /* ── Eliminar un punto: solo quien diseñó la reunión/proyecto, con motivo ── */
  const puedeEliminarTema = t => {
    if (esGlobal) return true
    const r = reuniones.find(x => x.id === t.reunion_id)
    if (r && (r.convocante_id === cu.id || r.created_by === cu.id)) return true      // dueño del acta
    if (t.proyecto_id) {
      const p = proyectos.find(x => x.id === t.proyecto_id)
      if (p && (p.responsable_id === cu.id || p.created_by === cu.id)) return true   // dueño del proyecto
    }
    return false
  }
  const eliminarTema = async () => {
    if (!elimTema || !elimMotivo.trim()) { setMsg({ t: "error", x: "El motivo es obligatorio: la eliminación queda registrada" }); return }
    setElimBusy(true)
    try {
      const { error } = await supabase.from('pmo_reunion_temas').update({
        eliminado_en: new Date().toISOString(), eliminado_por: cu.id, eliminado_motivo: elimMotivo.trim()
      }).eq('id', elimTema.id)
      if (error) throw error
      // las tareas del plan de ese punto se eliminan con él (misma huella)
      const hijas = tareas.filter(x => x.tema_id === elimTema.id)
      for (const h of hijas) {
        await supabase.from('pmo_tareas').update({
          eliminado_en: new Date().toISOString(), eliminado_por: cu.id,
          eliminado_motivo: 'Punto eliminado: ' + elimMotivo.trim()
        }).eq('id', h.id)
      }
      if (hijas.length && hijas[0].proyecto_id) await syncAvanceProyecto(hijas[0].proyecto_id)
      setMsg({ t: "ok", x: "Punto eliminado" + (hijas.length ? " con sus " + hijas.length + " tarea(s)" : "") + " — queda registrado en la bitácora" })
      setElimTema(null); setElimMotivo("")
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setElimBusy(false) }
  }
  /* ── Eliminar una tarea suelta, con el mismo estándar de huella ── */
  const puedeEliminarTarea = t => {
    if (esGlobal) return true
    if (t.created_by === cu.id || t.asignado_por_id === cu.id) return true
    if (t.proyecto_id) {
      const p = proyectos.find(x => x.id === t.proyecto_id)
      if (p && (p.responsable_id === cu.id || p.created_by === cu.id)) return true
    }
    if (t.tema_id) {
      const tm = reunionTemas.find(x => x.id === t.tema_id)
      if (tm) { const r = reuniones.find(x => x.id === tm.reunion_id); if (r && (r.convocante_id === cu.id || r.created_by === cu.id)) return true }
    }
    return false
  }
  const eliminarTarea = async () => {
    if (!elimTarea || !elimTareaMotivo.trim()) { setMsg({ t: "error", x: "El motivo es obligatorio" }); return }
    setElimBusy(true)
    try {
      const hijas = tareas.filter(x => x.tarea_padre_id === elimTarea.id)
      const stamp = new Date().toISOString()
      for (const h of hijas) {
        await supabase.from('pmo_tareas').update({ eliminado_en: stamp, eliminado_por: cu.id, eliminado_motivo: 'Tarea padre eliminada: ' + elimTareaMotivo.trim() }).eq('id', h.id)
      }
      const { error } = await supabase.from('pmo_tareas').update({ eliminado_en: stamp, eliminado_por: cu.id, eliminado_motivo: elimTareaMotivo.trim() }).eq('id', elimTarea.id)
      if (error) throw error
      if (elimTarea.tema_id) await logAvanceTemaAuto(elimTarea.tema_id, '🗑 Tarea del plan eliminada: ' + elimTarea.titulo + ' — motivo: ' + elimTareaMotivo.trim())
      await syncAvanceProyecto(elimTarea.proyecto_id)
      setMsg({ t: "ok", x: "Tarea eliminada" + (hijas.length ? " con sus " + hijas.length + " subtarea(s)" : "") + " — queda en la bitácora" })
      setElimTarea(null); setElimTareaMotivo(""); setShowTarea(false)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setElimBusy(false) }
  }

  /* ── Archivar una reunión: solo su convocante (o gerencia), con motivo y huella.
        Bloqueos: no se archiva una sesión con continuación (cortaría la serie) ni con compromisos abiertos
        (se derivan o se cierran primero). Los temas cerrados quedan archivados junto a la reunión. ── */
  const puedeArchivarReu = r => !!r && (esGlobal || r.convocante_id === cu.id || r.created_by === cu.id)
  const bloqueosArchivo = r => {
    if (!r) return []
    const out = []
    const hijas = reuniones.filter(x => x.reunion_padre_id === r.id)
    if (hijas.length) out.push("Tiene " + hijas.length + " sesión(es) de seguimiento posteriores: archiva primero la última de la serie.")
    const abiertos = reunionTemas.filter(t => t.reunion_id === r.id && !TEMA_CERRADOS.includes(estadoTema(t)))
    if (abiertos.length) out.push("Tiene " + abiertos.length + " compromiso(s) abierto(s): derívalos a otra mesa, ciérralos o elimínalos antes de archivar.")
    return out
  }
  const archivarReunion = async () => {
    const r = archReu
    if (!r || !archMotivo.trim()) { setMsg({ t: "error", x: "El motivo es obligatorio: el archivo queda registrado" }); return }
    if (!puedeArchivarReu(r)) { setMsg({ t: "error", x: "Solo quien convocó la reunión puede archivarla" }); return }
    const bl = bloqueosArchivo(r)
    if (bl.length) { setMsg({ t: "error", x: bl[0] }); return }
    setElimBusy(true)
    try {
      const { error } = await supabase.from('pmo_reuniones').update({
        eliminado_en: new Date().toISOString(), eliminado_por: cu.id, eliminado_motivo: archMotivo.trim()
      }).eq('id', r.id).is('eliminado_en', null)
      if (error) throw error
      // si tenía sesión anterior en la serie, se vuelve a abrir esa; si no, se cierra el acta
      const previa = r.reunion_padre_id ? reuniones.find(x => x.id === r.reunion_padre_id) : null
      setArchReu(null); setArchMotivo("")
      await cargar()
      if (previa) abrirReunionVer(previa); else { setReunionSel(null); setShowReunion(false) }
      setMsg({ t: "ok", x: "Reunión archivada — queda en la bitácora de eliminaciones y gerencia puede restaurarla" })
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setElimBusy(false) }
  }

  /* ── Restaurar: el error humano tiene salida, y también deja huella ── */
  const restaurar = async reg => {
    if (!esGlobal) { setMsg({ t: "error", x: "Solo gerencia puede restaurar" }); return }
    setRestBusy(reg.id)
    try {
      const tabla = reg.entidad === 'tarea' ? 'pmo_tareas' : reg.entidad === 'reunion' ? 'pmo_reuniones' : 'pmo_reunion_temas'
      const { error } = await supabase.from(tabla).update({ eliminado_en: null, eliminado_por: null, eliminado_motivo: null }).eq('id', reg.entidad_id)
      if (error) throw error
      await supabase.from('pmo_eliminaciones').insert({
        id: "ELR-" + uid(), entidad: reg.entidad, entidad_id: reg.entidad_id,
        titulo: "↩ RESTAURADO: " + (reg.titulo || ""), contexto: reg.contexto, responsable: reg.responsable,
        motivo: "Restaurado por " + (cu.nombre || cu.id) + " (se había eliminado por: " + reg.motivo + ")",
        eliminado_por: cu.id
      })
      if (reg.entidad === 'tema') {
        await supabase.from('pmo_tema_avances').insert({ id: "AVA-" + uid(), tema_id: reg.entidad_id, contenido: "↩ Punto restaurado por " + (cu.nombre || cu.id), autor_id: cu.id })
      }
      setMsg({ t: "ok", x: "Restaurado — vuelve a estar visible" })
      await cargarElimLog()
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setRestBusy("") }
  }

  /* ── Derivar un compromiso a una mesa: la reunión de trabajo produce, la mesa hace el seguimiento ── */
  const mesasCabeceras = useMemo(() => reuniones.filter(esMesaRaiz), [reuniones])
  const ultimaSesionDe = raizId => {
    let cur = reuniones.find(r => r.id === raizId), guard = 0
    while (cur && guard++ < 100) { const c = reuniones.find(x => x.reunion_padre_id === cur.id); if (!c) break; cur = c }
    return cur
  }
  const derivarTema = async () => {
    if (!derivaTema || !derivaSel) return
    setDerivaBusy(true)
    try {
      const destinoRaiz = reuniones.find(r => r.id === derivaSel)
      const destino = ultimaSesionDe(derivaSel) || destinoRaiz
      const origen = reuniones.find(r => r.id === derivaTema.reunion_id)
      const updD = { reunion_id: destino.id }
      if (asuExt && derivaTema.asunto_id) { updD.asunto_id = null; updD.asunto_orden = null }
      const { error } = await supabase.from('pmo_reunion_temas').update(updD).eq('id', derivaTema.id)
      if (error) throw error
      if (asuExt && derivaTema.asunto_id) await logAsunto(derivaTema.asunto_id, "→ El punto «" + textoCorto(derivaTema) + "» se derivó a «" + (destinoRaiz?.titulo || "otra mesa") + "» y salió del asunto")
      await supabase.from('pmo_tema_avances').insert({
        id: "AVA-" + uid(), tema_id: derivaTema.id,
        contenido: '→ Derivado a "' + (destinoRaiz?.titulo || "mesa") + '" para su seguimiento' + (origen ? ' (origen: ' + origen.titulo + ' · ' + fFecha(origen.fecha) + ')' : ''),
        autor_id: cu.id
      })
      setMsg({ t: "ok", x: 'Compromiso derivado a "' + (destinoRaiz?.titulo || "la mesa") + '" — conserva su plan y su historia' })
      setDerivaTema(null); setDerivaSel("")
      await cargar('reu')
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setDerivaBusy(false) }
  }

  const cargarElimLog = async () => {
    try {
      const { data } = await supabase.from('pmo_eliminaciones').select('*').order('created_at', { ascending: false }).limit(300)
      const regs = data || []
      // marcar cuáles siguen eliminados (restaurables) consultando el estado real
      const ids = { tema: [], tarea: [], reunion: [] }
      regs.forEach(r => { if (ids[r.entidad]) ids[r.entidad].push(r.entidad_id) })
      const vivos = new Set()
      if (ids.tema.length) {
        const { data: dt } = await supabase.from('pmo_reunion_temas').select('id,eliminado_en').in('id', ids.tema)
        ;(dt || []).forEach(x => { if (!x.eliminado_en) vivos.add(x.id) })
      }
      if (ids.tarea.length) {
        const { data: dk } = await supabase.from('pmo_tareas').select('id,eliminado_en').in('id', ids.tarea)
        ;(dk || []).forEach(x => { if (!x.eliminado_en) vivos.add(x.id) })
      }
      if (ids.reunion.length) {
        const { data: dr } = await supabase.from('pmo_reuniones').select('id,eliminado_en').in('id', ids.reunion)
        ;(dr || []).forEach(x => { if (!x.eliminado_en) vivos.add(x.id) })
      }
      setElimLog(regs.map(r => ({ ...r, activo: vivos.has(r.entidad_id) })))
      setVerElim(true)
    } catch (e) { setMsg({ t: "error", x: "No se pudo leer la bitácora de eliminaciones" }) }
  }

  const [confCompleta, setConfCompleta] = useState(null)
  const avanceRapido = (t, nuevoEstado) => {
    if (nuevoEstado === "completada") {
      const subAbiertas = tareas.filter(x => x.tarea_padre_id === t.id && x.estado !== "completada")
      const chkPend = checklist.filter(c => c.tarea_id === t.id && !c.hecho)   // fix: chkMap guarda contadores {tot, done}, no la lista
      if (subAbiertas.length || chkPend.length) { setConfCompleta({ t, subAbiertas, chkPend }); return }
    }
    return avanceRapidoDirecto(t, nuevoEstado)
  }
  const avanceRapidoDirecto = async (t, nuevoEstado) => {
    const completadaYa = nuevoEstado === "completada"
    setTareas(ts => ts.map(x => x.id === t.id ? { ...x, estado: nuevoEstado, avance_pct: completadaYa ? 100 : x.avance_pct } : x))
    try {
      const completada = nuevoEstado === "completada"
      const { error } = await supabase.from('pmo_tareas').update({
        estado: nuevoEstado, avance_pct: completada ? 100 : t.avance_pct,
        fecha_completada: completada ? hoy() : null, updated_at: new Date().toISOString()
      }).eq('id', t.id)
      if (error) throw error
      await logTarea(t.proyecto_id, t.id, 'cambio_estado', 'Tarea "' + t.titulo + '": ' + (TESTADOS[t.estado]?.l || t.estado) + ' → ' + (TESTADOS[nuevoEstado]?.l || nuevoEstado))
      if (t.tema_id && nuevoEstado === "completada") await logAvanceTemaAuto(t.tema_id, 'Tarea del plan completada: ' + t.titulo)
      await syncAvanceProyecto(t.proyecto_id)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }); cargar() }
  }
  const abrirNuevaTarea = (proyId, padreId = null) => {
    setEditandoTarea(null)
    setTareaCtx({ proyecto_id: proyId, tarea_padre_id: padreId, tema_id: null })
    setTareaForm({ ...TAREA_FORM_VACIO, responsable_id: cu.id })
    setTareaBitacora([]); setComentario("")
    setShowTarea(true)
  }
  /* ── Aviso manual: correo al responsable + copia a quien envía + agenda ── */
  const linkTarea = id => linkPmo("semana", { tarea: id })   // antes ?app=proyectos&tarea=: la raíz ignoraba "app" y abría la última app usada
  const correoDe = id => (usuarios.find(x => x.id === id) || {}).correo || ""
  const enviarAsignacion = async t => {
    if (!t || !t.responsable_id) { setMsg({ t: "error", x: "La tarea necesita un responsable para poder avisarle" }); return }
    setEnvioBusy(true)
    try {
      const u = usuarios.find(x => x.id === t.responsable_id)
      if (!u || !u.correo || !u.correo.includes("@")) throw new Error("El responsable no tiene correo registrado")
      const miCorreo = correoDe(cu.id) || cu.correo
      const ctx = t.proyecto_id ? nombreProy(t.proyecto_id) : (t.tema_id ? "Compromiso de acta" : "Tarea directa")
      const link = linkTarea(t.id)
      const asunto = "Tarea para ti: " + t.titulo.slice(0, 80)
      const cuerpo =
        "Hola " + ((u.nombre || "").split(" ")[0] || "") + "," + "\n\n" +
        "Te asigné esta tarea:" + "\n" +
        "· " + t.titulo + "\n" +
        (t.descripcion ? "· " + t.descripcion + "\n" : "") +
        (t.fecha_vencimiento ? "· Vence el " + fFecha(t.fecha_vencimiento) + "\n" : "· Sin fecha definida\n") +
        "· " + ctx + "\n\n" +
        "Ábrela aquí para marcarla resuelta o subir el entregable:" + "\n" +
        link + "\n\n" +
        (t.fecha_vencimiento ? "Ya quedó agendada en tu calendario." + "\n\n" : "") +
        (cu.nombre || cu.id)

      // 1) correo al responsable
      await supabase.from('notificaciones').insert({
        id: uid(), tipo: "Email", destino_correo: u.correo, destino_nombre: u.nombre || u.correo,
        asunto, mensaje: cuerpo, estado: "Pendiente", usuario: cu.nombre || cu.id, rol: cu.rol || null,
        fecha: hoy(), hora: hora()
      })
      // 2) copia al remitente
      if (miCorreo && miCorreo.includes("@") && miCorreo !== u.correo) {
        await supabase.from('notificaciones').insert({
          id: uid(), tipo: "Email", destino_correo: miCorreo, destino_nombre: cu.nombre || cu.id,
          asunto: "[Copia] " + asunto,
          mensaje: "Copia del aviso que le enviaste a " + (u.nombre || u.correo) + ":\n\n" + cuerpo,
          estado: "Pendiente", usuario: cu.nombre || cu.id, rol: cu.rol || null, fecha: hoy(), hora: hora()
        })
      }
      // 3) evento en el calendario del responsable (con copia al remitente como invitado)
      let avisoCal = ""
      if (t.fecha_vencimiento) {
        const ev = await crearEventoCalendar({
          correo: u.correo, titulo: "Tarea: " + t.titulo.slice(0, 100),
          descripcion: ctx + "\nAsignada por " + (cu.nombre || cu.id) + "\n\n" + link,
          fecha: t.fecha_vencimiento, invitados: miCorreo && miCorreo !== u.correo ? [miCorreo] : []
        })
        if (ev && ev.ok === false && !ev.skip) avisoCal = " · ⚠ el calendario falló: " + (ev.error || "ver consola")
        if (ev && ev.skip) avisoCal = " · (calendario desactivado)"
      } else {
        avisoCal = " · sin fecha, no se agendó"
      }
      await logTarea(t.proyecto_id, t.id, 'sistema', 'Aviso enviado a ' + (u.nombre || u.correo) + ' con copia a ' + (cu.nombre || cu.id))
      if (t.tema_id) await logAvanceTemaAuto(t.tema_id, '📧 Aviso de tarea enviado a ' + (u.nombre || u.correo) + ': ' + t.titulo)
      setMsg({ t: "ok", x: "Aviso enviado a " + (u.nombre || u.correo) + " con copia a ti" + avisoCal })
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setEnvioBusy(false) }
  }

  const abrirEditarTarea = t => {
    setEditandoTarea(t)
    setTareaCtx({ proyecto_id: t.proyecto_id, tarea_padre_id: t.tarea_padre_id, tema_id: t.tema_id || null })
    setTareaForm({
      titulo: t.titulo || "", descripcion: t.descripcion || "", responsable_id: t.responsable_id || "",
      fecha_inicio: t.fecha_inicio || "", fecha_vencimiento: t.fecha_vencimiento || "",
      prioridad: t.prioridad || "media", estado: t.estado || "pendiente",
      avance_pct: t.avance_pct ?? 0, requiere_entregable: !!t.requiere_entregable, es_hito: !!t.es_hito
    })
    setComentario("")
    setShowTarea(true)
    cargarBitacoraTarea(t.id)
  }
  const guardarTarea = async () => {
    if (!tareaForm.titulo.trim()) return
    setGuardandoTarea(true)
    try {
      const completada = tareaForm.estado === "completada"
      const row = {
        titulo: tareaForm.titulo.trim(),
        descripcion: tareaForm.descripcion.trim() || null,
        responsable_id: tareaForm.responsable_id || null,
        fecha_inicio: tareaForm.fecha_inicio || null,
        fecha_vencimiento: tareaForm.fecha_vencimiento || null,
        prioridad: tareaForm.prioridad || "media",
        estado: tareaForm.estado || "pendiente",
        avance_pct: completada ? 100 : (Number(tareaForm.avance_pct) || 0),
        requiere_entregable: !!tareaForm.requiere_entregable,
        es_hito: !!tareaForm.es_hito,
        fecha_completada: completada ? (editandoTarea?.fecha_completada || hoy()) : null,
        updated_at: new Date().toISOString()
      }
      let error, idTarea, proyId = tareaCtx.proyecto_id
      const cambioResp = !editandoTarea || editandoTarea.responsable_id !== row.responsable_id
      if (editandoTarea) {
        idTarea = editandoTarea.id
        if (cambioResp) row.asignado_por_id = cu.id
        ;({ error } = await supabase.from('pmo_tareas').update(row).eq('id', idTarea))
      } else {
        idTarea = "TSK-" + uid()
        row.id = idTarea; row.proyecto_id = proyId || null; row.tarea_padre_id = tareaCtx.tarea_padre_id; row.tema_id = tareaCtx.tema_id || null
        row.asignado_por_id = cu.id; row.created_by = cu.id
        ;({ error } = await supabase.from('pmo_tareas').insert(row))
      }
      if (error) throw error
      if (!editandoTarea) {
        const deriv = row.responsable_id && row.responsable_id !== cu.id
        await logTarea(proyId, idTarea, deriv ? 'derivacion' : 'sistema', 'Tarea creada: ' + row.titulo + (deriv ? ' · derivada a ' + nombreDe(row.responsable_id) : ''))
      } else {
        if (editandoTarea.estado !== row.estado)
          await logTarea(proyId, idTarea, 'cambio_estado', 'Tarea "' + row.titulo + '": ' + (TESTADOS[editandoTarea.estado]?.l || editandoTarea.estado) + ' → ' + (TESTADOS[row.estado]?.l || row.estado))
        if (cambioResp && row.responsable_id)
          await logTarea(proyId, idTarea, 'derivacion', 'Tarea "' + row.titulo + '" derivada a ' + nombreDe(row.responsable_id))
      }
      if (cambioResp && row.responsable_id && row.responsable_id !== cu.id) {
        const u = usuarios.find(x => x.id === row.responsable_id)
        const pn = proyId ? nombreProy(proyId) : "Compromiso de acta"
        const link = linkCalendar({ titulo: "Tarea: " + row.titulo, fecha: row.fecha_vencimiento, detalles: "Proyecto: " + pn + "\nResponsable: " + (u?.nombre || "") + "\nGenerado desde ERP Proyectos - Outlet de Puertas SpA", correo: u?.correo })
        await notificarAsignacion({
          responsableId: row.responsable_id,
          asunto: "Nueva tarea asignada: " + row.titulo,
          mensaje: "Se te asigno una tarea en Proyectos.\n\nTarea: " + row.titulo + "\nProyecto: " + pn + (row.fecha_vencimiento ? "\nVence: " + row.fecha_vencimiento : "") + "\nAsignada por: " + (cu.nombre || cu.id) + (link ? "\n\nAgregala a tu Google Calendar:\n" + link : "") + "\n\nAbrela en el ERP: " + (typeof window !== "undefined" ? window.location.origin : "") + "\n\n- ERP Proyectos - Outlet de Puertas SpA"
        })
        await crearEventoCalendar({ correo: u?.correo, titulo: "Tarea: " + row.titulo, descripcion: "Proyecto: " + pn + " · Asignada por " + (cu.nombre || cu.id), fecha: row.fecha_vencimiento })
      }
      setMsg({ t: "ok", x: editandoTarea ? "Tarea actualizada" : "Tarea creada" })
      setShowTarea(false)
      await syncAvanceProyecto(proyId)
      await cargar()
    } catch (e) {
      setMsg({ t: "error", x: e.message })
    } finally {
      setGuardandoTarea(false)
    }
  }

  /* ── Roll-up: el avance del proyecto se calcula desde sus tareas hoja ── */
  const syncAvanceProyecto = async proyId => {
    try {
      if (!proyId) return
      const { data } = await supabase.from('pmo_tareas').select('id,tarea_padre_id,avance_pct').eq('proyecto_id', proyId)
      if (!data || !data.length) return
      const conHijos = new Set(data.filter(t => t.tarea_padre_id).map(t => t.tarea_padre_id))
      const hojas = data.filter(t => !conHijos.has(t.id))
      if (!hojas.length) return
      const prom = Math.round(hojas.reduce((sm, t) => sm + (Number(t.avance_pct) || 0), 0) / hojas.length)
      await supabase.from('pmo_proyectos').update({ avance_pct: prom, updated_at: new Date().toISOString() }).eq('id', proyId)
    } catch (e) { /* el roll-up nunca bloquea */ }
  }

  /* ── Historial + comentarios por tarea ── */
  const cargarBitacoraTarea = async tareaId => {
    setTareaBitLoading(true)
    try {
      const { data } = await supabase.from('pmo_bitacora').select('*').eq('tarea_id', tareaId).order('created_at', { ascending: false }).limit(30)
      setTareaBitacora(data || [])
    } catch (e) { setTareaBitacora([]) } finally { setTareaBitLoading(false) }
  }
  const agregarComentario = async () => {
    if (!comentario.trim() || !editandoTarea) return
    setComentando(true)
    try {
      const { error } = await supabase.from('pmo_bitacora').insert({
        proyecto_id: editandoTarea.proyecto_id, tarea_id: editandoTarea.id,
        tipo: 'comentario', contenido: comentario.trim(), autor_id: cu.id
      })
      if (error) throw error
      setComentario("")
      await cargarBitacoraTarea(editandoTarea.id)
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setComentando(false) }
  }

  /* ── Carga rápida: un plan completo en un paso ── */
  const guardarRapida = async () => {
    const lineas = rapidaText.split("\n").map(l => l.trim()).filter(Boolean)
    if (!lineas.length || !tareaProyId) return
    setRapidaSaving(true)
    try {
      const rows = lineas.map((titulo, i) => ({
        id: "TSK-" + uid() + i,
        proyecto_id: tareaProyId, tarea_padre_id: null, titulo,
        responsable_id: rapidaResp || null, fecha_vencimiento: rapidaVence || null,
        estado: 'pendiente', prioridad: 'media', avance_pct: 0,
        asignado_por_id: cu.id, created_by: cu.id, orden: i
      }))
      const { error } = await supabase.from('pmo_tareas').insert(rows)
      if (error) throw error
      await logTarea(tareaProyId, null, 'sistema', rows.length + ' tareas creadas (carga rápida)' + (rapidaResp ? ' · derivadas a ' + nombreDe(rapidaResp) : ''))
      if (rapidaResp && rapidaResp !== cu.id) {
        const pn = nombreProy(tareaProyId)
        await notificarAsignacion({
          responsableId: rapidaResp,
          asunto: rows.length + " tareas nuevas asignadas - " + pn,
          mensaje: "Se te asignaron " + rows.length + " tareas en el proyecto " + pn + ".\n\n" + rows.map(r => "- " + r.titulo).join("\n") + (rapidaVence ? "\n\nVencimiento: " + rapidaVence : "") + "\nAsignadas por: " + (cu.nombre || cu.id) + "\n\n- ERP Proyectos - Outlet de Puertas SpA"
        })
      }
      setMsg({ t: "ok", x: rows.length + " tareas creadas" })
      setShowRapida(false); setRapidaText("")
      await syncAvanceProyecto(tareaProyId)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setRapidaSaving(false) }
  }

  /* ── Checklist de cumplimiento: el avance de la tarea sale de aquí ── */
  const recalcChecklist = async tarea => {
    try {
      const { data } = await supabase.from('pmo_checklist').select('hecho').eq('tarea_id', tarea.id)
      if (!data || !data.length) return
      const av = Math.round(100 * data.filter(x => x.hecho).length / data.length)
      await supabase.from('pmo_tareas').update({ avance_pct: av, updated_at: new Date().toISOString() }).eq('id', tarea.id)
      await syncAvanceProyecto(tarea.proyecto_id)
    } catch (e) { /* nunca bloquea */ }
  }
  const agregarChkItem = async () => {
    if (!chkNuevo.trim() || !editandoTarea) return
    setChkBusy(true)
    try {
      const { error } = await supabase.from('pmo_checklist').insert({
        id: "CHK-" + uid(), tarea_id: editandoTarea.id, texto: chkNuevo.trim(), orden: chkDe(editandoTarea.id).length
      })
      if (error) throw error
      setChkNuevo("")
      await recalcChecklist(editandoTarea)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setChkBusy(false) }
  }
  const toggleChkItem = async item => {
    setChkBusy(true)
    try {
      const nuevo = !item.hecho
      const { error } = await supabase.from('pmo_checklist').update({
        hecho: nuevo, hecho_por: nuevo ? cu.id : null, fecha_hecho: nuevo ? hoy() : null
      }).eq('id', item.id)
      if (error) throw error
      await recalcChecklist(editandoTarea)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setChkBusy(false) }
  }
  const evidenciaChkItem = async (item, file) => {
    if (!file || !editandoTarea) return
    setChkBusy(true)
    try {
      const limpio = file.name.replace(/[^a-zA-Z0-9._-]/g, "_")
      const path = editandoTarea.proyecto_id + "/" + item.tarea_id + "/chk_" + Date.now() + "_" + limpio
      const { error: eUp } = await supabase.storage.from('pmo').upload(path, file)
      if (eUp) throw eUp
      const url = supabase.storage.from('pmo').getPublicUrl(path).data.publicUrl
      const { error } = await supabase.from('pmo_checklist').update({ evidencia_url: url }).eq('id', item.id)
      if (error) throw error
      setMsg({ t: "ok", x: "Evidencia adjuntada" })
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setChkBusy(false) }
  }
  const eliminarChkItem = async item => {
    setChkBusy(true)
    try {
      const { error } = await supabase.from('pmo_checklist').delete().eq('id', item.id)
      if (error) throw error
      await recalcChecklist(editandoTarea)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setChkBusy(false) }
  }

  /* ── Reuniones: acta + acuerdos que se convierten en tareas derivadas ── */
  // op.modo: "realizada" (registrar lo que ya ocurrió) o "agendar" (programar con pauta y citación); op.proyecto_id: desde un proyecto
  const abrirNuevaReunion = (op = {}) => {
    const agendar = op.modo === "agendar"
    setReunionSel(null)
    setReunionForm({ ...REU_FORM_VACIO, fecha: agendar ? sumaDias(hoy(), 1) : hoy(), asistentes: [cu.id], area: area && AREAS[area] ? area : "", proyecto_id: op.proyecto_id || "", modo: agendar ? "agendar" : "realizada" })
    setTemasNuevos(agendar ? [] : [{ ...TEMA_VACIO }]); setAsuntosNuevos([])
    setPautaEdit([]); setPautaEditando(false)
    setEditHead(true); setCumplidosOpen(false); setTemaOpen(null); setNuevoPadreId(null); setReuMas(!!op.proyecto_id)
    setShowReunion(true)
  }
  const cambiarModoNueva = m => {
    if (m === reunionForm.modo) return
    if (m === "agendar" && sinGuardar && !window.confirm("Tienes " + sinGuardar + " acuerdo(s) escritos. Una reunión agendada aún no lleva acuerdos: ¿descartarlos?")) return
    if (m === "agendar") { setTemasNuevos([]); setAsuntosNuevos([]) }
    else if (!temasNuevos.length) setTemasNuevos([{ ...TEMA_VACIO }])
    setReunionForm(f => ({ ...f, modo: m, fecha: m === "agendar" ? (f.fecha > hoy() ? f.fecha : sumaDias(hoy(), 1)) : (f.fecha && f.fecha <= hoy() ? f.fecha : hoy()) }))
  }
  const formDeReunion = r => ({
    titulo: r.titulo || "", fecha: r.fecha || "", hora: r.hora || "", lugar: r.lugar || "",
    proyecto_id: r.proyecto_id || "", asistentes: Array.isArray(r.asistentes) ? r.asistentes : [], resumen: r.resumen || "",
    tipo: r.tipo || "operativa", area: r.area || "",   // fix: sin esto, editar la cabecera reescribía tipo (Directorio→operativa) y borraba el área
    pauta: pautaDe(r), modo: estadoReu(r) === "programada" ? "agendar" : "realizada", citar: false
  })
  // Acuerdos escritos y aún no guardados: no se pierden sin confirmar
  const sinGuardar = showReunion ? temasNuevos.filter(temaConTexto).length + asuntosNuevos.filter(b => b.titulo.trim()).length : 0
  const confirmarDescarte = () => !sinGuardar || window.confirm("Tienes " + sinGuardar + " acuerdo(s) escritos sin guardar.\n\n¿Salir y perderlos?")
  const cerrarReunion = () => { if (!confirmarDescarte()) return false; setShowReunion(false); return true }
  const abrirReunionVer = (r, forzar) => {
    if (!esGlobal && !participaReu(r)) { setMsg({ t: "error", x: "No participas en esta reunión, no puedes abrirla." }); return false }
    if (!forzar && !confirmarDescarte()) return false
    setReunionSel(r)
    setReunionForm(formDeReunion(r))
    setPautaEdit(pautaDe(r)); setPautaEditando(false)
    setTemasNuevos([]); setAsuntosNuevos([]); setAsuCerrOpen(null); setAsuBitOpen(null); setAsuResOpen(false)
    setEditHead(false); setCumplidosOpen(false); setTemaOpen(null); setModoReunion(false)
    setShowReunion(true)
    return true
  }
  // Lleva la vista al compromiso dentro del acta (abre su bitácora y lo centra en pantalla)
  const enfocarTema = tm => {
    const est = estadoTema(tm)
    const asu = asuntoDe(tm.asunto_id)
    if (asu) {
      if (TEMA_CERRADOS.includes(est)) setAsuCerrOpen(asu.id)
      if (asu.estado === "resuelto") setAsuResOpen(true)
    } else {
      if (est === "cumplido") setCumplidosOpen(true)
      if (est === "aprobada" || est === "permanente") setFijosOpen(true)
    }
    setTimeout(() => {
      setTemaOpen(tm.id)
      try { const el = document.getElementById("tema-" + tm.id); if (el) el.scrollIntoView({ behavior: "smooth", block: "center" }) } catch (e) { }
    }, 350)
  }
  // Destino elegido en el buscador
  const irA = (k, x) => {
    setShowBuscar(false)
    if (!x) return
    if (k === "proyecto") { setTab("proyectos"); setProyOpen(x); setSubTab("resumen"); setTareaProyId(x.id); return }
    if (k === "tarea") { abrirEditarTarea(x); return }
    if (k === "asunto") { abrirAsunto(x); return }
    const r = k === "reunion" ? x : reuniones.find(z => z.id === x.reunion_id)
    if (!r) { setMsg({ t: "error", x: "No se encontró la reunión de ese acuerdo" }); return }
    if (abrirReunionVer(r) && k === "tema") enfocarTema(x)
  }
  const toggleAsistente = id => setReunionForm(f => ({
    ...f, asistentes: f.asistentes.includes(id) ? f.asistentes.filter(x => x !== id) : [...f.asistentes, id]
  }))
  const updTema = (i, campo, valor) => setTemasNuevos(ts => ts.map((t, j) => j === i ? { ...t, [campo]: valor } : t))
  /* ── Importar acta de Gemini (.docx) ── */
  // El lector de Word viaja con la app (dependencia npm, se descarga solo al importar un acta)
  const cargarMammoth = async () => {
    try { const m = await import('mammoth/mammoth.browser'); return m.default || m }
    catch (e) { throw new Error("No se pudo cargar el lector de Word. Recarga la página e inténtalo de nuevo.") }
  }
  const matchUsuario = (nombre, arr) => {
    const n = normTxt(nombre); if (!n) return null
    let best = null
    arr.forEach(u => {
      const un = normTxt(u.nombre || ""), corr = normTxt((u.correo || "").split("@")[0])
      if (un && un.length > 2 && (n === un || n.startsWith(un) || un.startsWith(n) || n.includes(un))) { if (!best || un.length > normTxt(best.nombre || "").length) best = u }
      else if (corr && corr.length > 2 && n.includes(corr) && !best) best = u
    })
    return best
  }
  const separarResp = (raw, arr) => {
    let r = (raw || "").replace(/^\[|\]$/g, "").trim()
    const low = normTxt(r)
    if (/^(el grupo|el equipo|todos|grupo|equipo)\b/.test(low)) return { u: null, titulo: r.replace(/^(el grupo|el equipo|todos|grupo|equipo)\s*/i, "").trim() || r }
    let best = null
    arr.forEach(u => { const un = normTxt(u.nombre || ""); if (un && un.length > 2 && low.startsWith(un) && (!best || (u.nombre || "").length > (best.nombre || "").length)) best = u })
    if (best) return { u: best, titulo: r.slice((best.nombre || "").length).trim() || r }
    return { u: null, titulo: r }
  }
  const parsearImport = async () => {
    setImportBusy(true); setImportErr("")
    try {
      let texto = importText.trim()
      if (!texto) {
        if (!importFile) throw new Error("Sube el archivo .docx del acta o pega el texto.")
        const mammoth = await cargarMammoth()
        const buf = await importFile.arrayBuffer()
        const out = await mammoth.extractRawText({ arrayBuffer: buf })
        texto = (out && out.value) || ""
      }
      if (!texto.trim()) throw new Error("El archivo no tiene texto legible.")
      const p = parseActaGemini(texto)
      if (!p.titulo && !p.pasos.length) throw new Error("No reconocí el formato de Gemini (no encontré 'Próximos pasos'). Revisa el archivo o pega el texto.")
      const asis = []
      if (p.invitadosRaw) usuarios.forEach(u => { if ((u.nombre || "").length > 2 && normTxt(p.invitadosRaw).includes(normTxt(u.nombre))) asis.push(u.id) })
      if (!asis.includes(cu.id)) asis.push(cu.id)
      setReunionForm({ titulo: p.titulo || "Reunión importada", fecha: p.fecha || hoy(), hora: "", lugar: "Google Meet", proyecto_id: "", asistentes: asis, resumen: p.resumen || "", tipo: "operativa", area: area && AREAS[area] ? area : "" })
      setTemasNuevos((p.pasos.length ? p.pasos : [{ responsableBracket: "", raw: "", desc: "" }]).map(ps => {
        let u = ps.responsableBracket ? matchUsuario(ps.responsableBracket, usuarios) : null
        let titulo = ps.raw
        if (!u) { const sep = separarResp(ps.raw, usuarios); u = sep.u; titulo = sep.titulo }
        return { tema: titulo || "", acuerdo: ps.desc || "", responsable_id: u ? u.id : "", corresponsables: [], fecha_compromiso: "", proyecto_id: "", estado: "no_iniciado", crear: !!u }
      }))
      setNuevoPadreId(importSerie || null); setAsuntosNuevos([])
      setReunionSel(null); setEditHead(true); setCumplidosOpen(false); setTemaOpen(null)
      setShowImport(false); setShowReunion(true)
      setMsg({ t: "ok", x: "Acta interpretada — revisa responsables y fechas antes de guardar" })
    } catch (e) { setImportErr(e.message) } finally { setImportBusy(false) }
  }

  const guardarReunion = async () => {
    if (!reunionForm.titulo.trim() || !reunionForm.fecha) return
    const nuevaAgendada = !reunionSel && reunionForm.modo === "agendar"
    if (nuevaAgendada && reunionForm.fecha < hoy()) { setMsg({ t: "error", x: "Una reunión agendada va de hoy en adelante: corrige la fecha." }); return }
    if (!reunionSel && !nuevaAgendada && reunionForm.fecha > hoy()) { setMsg({ t: "error", x: "La fecha es futura: usa \"📅 Agendar reunión\" arriba para programarla." }); return }
    // Regla de oro del método: compromiso = responsable + fecha. Decisiones (aprobada) y estándares (permanente) no llevan plazo.
    const sinFecha = temasNuevos.filter(t => (t.tema.trim() || t.acuerdo.trim()) && t.responsable_id && !t.fecha_compromiso && !["aprobada", "permanente"].includes(t.estado))
    if (sinFecha.length) {
      setMsg({ t: "error", x: sinFecha.length + " compromiso(s) tienen responsable pero no fecha: " + sinFecha.map(t => "\"" + (t.tema || t.acuerdo).trim().slice(0, 40) + "\"").join(", ") + ". Sin plazo no hay seguimiento — asigna fecha, o márcalo como Aprobada (decisión) o Permanente (estándar)." })
      return
    }
    // Asuntos nuevos: título y dueño obligatorios (el dueño responde por el asunto completo)
    const asuConTexto = nuevaAgendada ? [] : asuntosNuevos.filter(b => b.titulo.trim() || temasNuevos.some(t => t.asunto_id === b.id && temaConTexto(t)))
    if (asuConTexto.some(b => !b.titulo.trim())) { setMsg({ t: "error", x: "Hay un asunto con bajadas pero sin título: escribe cuál es el gran tema." }); return }
    const asuSinDueno = asuConTexto.filter(b => !b.responsable_id)
    if (asuSinDueno.length) { setMsg({ t: "error", x: "Todo asunto necesita un dueño: «" + asuSinDueno[0].titulo.trim() + "»" }); return }
    setReuSaving(true)
    let creada = null, hechos = 0   // para reintentar sin duplicar si algo falla a mitad de camino
    const validos = nuevaAgendada ? [] : temasNuevos.filter(temaConTexto)
    try {
      const head = {
        titulo: reunionForm.titulo.trim(), fecha: reunionForm.fecha,
        hora: reunionForm.hora || null, lugar: reunionForm.lugar.trim() || null,
        proyecto_id: reunionForm.proyecto_id || null, tipo: reunionForm.tipo || "operativa",
        asistentes: reunionForm.asistentes, resumen: reunionForm.resumen.trim() || null,
        area: reunionForm.area || null,
        updated_at: new Date().toISOString()
      }
      if (reunionSel && reuExt && Array.isArray(reunionSel.presentes)) head.presentes = reunionSel.presentes.filter(x => reunionForm.asistentes.includes(x))
      let reuId = reunionSel?.id, error
      if (reuId) {
        ;({ error } = await supabase.from('pmo_reuniones').update(head).eq('id', reuId))
      } else {
        reuId = "REU-" + uid()
        const fila = { ...head, id: reuId, convocante_id: cu.id, created_by: cu.id, reunion_padre_id: nuevoPadreId || null }
        if (reuExt) { fila.estado = nuevaAgendada ? "programada" : "realizada"; fila.pauta = nuevaAgendada ? limpiarPauta(reunionForm.pauta) : [] }
        ;({ error } = await supabase.from('pmo_reuniones').insert(fila))
        if (!error) creada = fila
      }
      if (error) throw error
      // Cita en el Calendar de los asistentes (solo al crear, si tiene hora y la integración está activa)
      let gcalWarn = ""
      if (!reunionSel && reunionForm.hora) {
        const correoConv = (usuarios.find(x => x.id === cu.id) || {}).correo || cu.correo
        const invitados = reunionForm.asistentes.map(id => (usuarios.find(x => x.id === id) || {}).correo).filter(c => c && c.includes("@") && c !== correoConv)
        const ev = await crearEventoCalendar({ correo: correoConv, titulo: "Reunión: " + reunionForm.titulo.trim(), descripcion: (reunionForm.lugar ? "Lugar: " + reunionForm.lugar + "\n" : "") + "Convocada desde ERP Proyectos - Outlet de Puertas SpA", fecha: reunionForm.fecha, hora: reunionForm.hora, invitados })
        if (ev && ev.ok === false && !ev.skip) gcalWarn = " · ⚠ la cita de calendario falló: " + (ev.error || "ver consola")
      }

      // Asuntos nuevos primero: sus bajadas los referencian
      const asuValidos = nuevaAgendada || !asuExt ? [] : asuntosNuevos.filter(b => b.titulo.trim())
      for (let i = 0; i < asuValidos.length; i++) {
        const b = asuValidos[i]
        if (asuGuardadosRef.current.has(b.id)) continue
        const filaA = {
          id: b.id, reunion_id: reuId, titulo: b.titulo.trim(), contexto: (b.contexto || "").trim() || null, responsable_id: b.responsable_id,
          prioridad: b.prioridad || "media", fecha_objetivo: b.fecha_objetivo || null, proyecto_id: b.proyecto_id || reunionForm.proyecto_id || null,
          estado: "abierto", orden: asuntos.length + i, created_by: cu.id
        }
        const { error: eA } = await supabase.from('pmo_asuntos').insert(filaA)
        if (eA) throw eA
        asuGuardadosRef.current.add(b.id)
        const susBajadas = validos.filter(t => t.asunto_id === b.id)
        await logAsunto(b.id, "📂 Asunto planteado en la sesión del " + fFecha(reunionForm.fecha) + " con " + susBajadas.length + " bajada(s)")
        await notificarDuenoAsunto(filaA, reunionForm.titulo.trim(), susBajadas)
      }
      const asuIdsOk = new Set([...asuntos.map(a => a.id), ...asuGuardadosRef.current])
      const asuTit = id => { const b = asuntosNuevos.find(x => x.id === id) || asuntos.find(x => x.id === id); return b ? (b.titulo || "").trim() : "" }
      const asuProy = id => { const b = asuntosNuevos.find(x => x.id === id) || asuntos.find(x => x.id === id); return b ? b.proyecto_id || "" : "" }
      const ordAsu = {}
      let generadas = 0
      const proysAfectados = new Set()
      const base = reunionTemas.filter(t => t.reunion_id === reuId).length
      for (let i = 0; i < validos.length; i++) {
        const t = validos[i]
        const asuIdT = asuExt && t.asunto_id && asuIdsOk.has(t.asunto_id) ? t.asunto_id : null
        const proyDest = t.proyecto_id || (asuIdT ? asuProy(asuIdT) : "") || reunionForm.proyecto_id || null
        const corr = (t.corresponsables || []).filter(x => x && x !== t.responsable_id)
        const temaId = "TEM-" + uid()
        let tareaId = null
        if (t.crear && t.responsable_id && proyDest) {
          tareaId = "TSK-" + uid()
          const { error: eT } = await supabase.from('pmo_tareas').insert({
            id: tareaId, proyecto_id: proyDest, tarea_padre_id: null, tema_id: temaId,
            titulo: (t.acuerdo.trim() || t.tema.trim()).slice(0, 200),
            descripcion: 'Acuerdo de reunión: ' + reunionForm.titulo.trim() + ' (' + reunionForm.fecha + ')' + (t.tema.trim() && t.acuerdo.trim() ? '\nTema: ' + t.tema.trim() : '') + (corr.length ? '\nCorresponsables: ' + corr.map(nombreDe).join(', ') : ''),
            responsable_id: t.responsable_id, asignado_por_id: cu.id, created_by: cu.id,
            fecha_vencimiento: t.fecha_compromiso || null,
            estado: 'pendiente', prioridad: 'media', avance_pct: 0, orden: base + i
          })
          if (eT) throw eT
          proysAfectados.add(proyDest)
          await logTarea(proyDest, tareaId, 'derivacion', 'Acuerdo de reunión "' + reunionForm.titulo.trim() + '": ' + (t.acuerdo.trim() || t.tema.trim()) + ' → ' + nombreDe(t.responsable_id))
          generadas++
        }
        // Notificar el compromiso (con o sin tarea) a propietario y corresponsables
        const dests = [t.responsable_id, ...corr].filter((x, ix, arr) => x && arr.indexOf(x) === ix)
        for (const rid of dests) {
          if (rid === cu.id) continue
          const u = usuarios.find(x => x.id === rid)
          const acu = (t.acuerdo.trim() || t.tema.trim())
          const link = linkCalendar({ titulo: "Compromiso: " + acu, fecha: t.fecha_compromiso, detalles: "Reunión: " + reunionForm.titulo.trim() + (proyDest ? "\nProyecto: " + nombreProy(proyDest) : "") + "\nGenerado desde ERP Proyectos - Outlet de Puertas SpA", correo: u?.correo })
          await notificarAsignacion({
            responsableId: rid,
            asunto: "Compromiso de reunion asignado: " + acu.slice(0, 90),
            mensaje: "En la reunion '" + reunionForm.titulo.trim() + "' (" + reunionForm.fecha + ") se te asigno un compromiso.\n\n" + (asuIdT ? "Asunto: " + asuTit(asuIdT) + "\n" : "") + "Tema: " + (t.tema.trim() || "-") + "\nDecision/acuerdo: " + acu + (proyDest ? "\nProyecto: " + nombreProy(proyDest) : "") + (t.fecha_compromiso ? "\nPlazo: " + t.fecha_compromiso : "") + "\nAsignado por: " + (cu.nombre || cu.id) + (link ? "\n\nAgregalo a tu Google Calendar:\n" + link : "") + "\n\n- ERP Proyectos - Outlet de Puertas SpA"
          })
          await crearEventoCalendar({ correo: u?.correo, titulo: "Compromiso: " + acu.slice(0, 100), descripcion: "Reunión: " + reunionForm.titulo.trim() + (proyDest ? " · Proyecto: " + nombreProy(proyDest) : ""), fecha: t.fecha_compromiso })
        }
        const filaT = {
          id: temaId, reunion_id: reuId, orden: base + i, objetivo_id: t.objetivo_id || null,
          tema: t.tema.trim() || null, acuerdo: t.acuerdo.trim() || null,
          responsable_id: t.responsable_id || null, corresponsables: corr,
          proyecto_id: t.proyecto_id || (asuIdT ? asuProy(asuIdT) : "") || null, estado: t.estado || "no_iniciado",
          fecha_compromiso: t.fecha_compromiso || null, tarea_id: tareaId
        }
        if (asuExt) {
          filaT.asunto_id = asuIdT
          if (asuIdT) { ordAsu[asuIdT] = (ordAsu[asuIdT] || sigOrdenAsu(asuIdT) - 1) + 1; filaT.asunto_orden = ordAsu[asuIdT] }
        }
        const { error: eM } = await supabase.from('pmo_reunion_temas').insert(filaT)
        if (eM) throw eM
        hechos++
        if (asuIdT && !asuntosNuevos.some(b => b.id === asuIdT)) await logAsunto(asuIdT, "↳ Nueva bajada en la sesión del " + fFecha(reunionForm.fecha) + ": «" + textoCorto(t, 90) + "»")
      }
      for (const pd of proysAfectados) await syncAvanceProyecto(pd)
      let citada = ""
      if (nuevaAgendada && creada && reunionForm.citar) {
        const nC = await enviarCorreoSesion("citacion", creada, creada.asistentes || [])
        citada = nC ? " · citación enviada a " + nC + " persona(s)" : " · ⚠ no se pudo enviar la citación"
      }
      setMsg({ t: "ok", x: (reunionSel ? "Acta actualizada" + (generadas ? " · " + generadas + " tarea(s) generada(s)" : "") : (nuevaAgendada ? "Reunión agendada para el " + fDia(reunionForm.fecha) : "Reunión registrada") + (generadas ? " · " + generadas + " tarea(s) generada(s)" : "")) + citada + gcalWarn })
      // El acta queda abierta y guardada: desde ahí se descarga el PDF o se siguen agregando acuerdos
      setNuevoPadreId(null); setTemasNuevos([]); setAsuntosNuevos([]); asuGuardadosRef.current = new Set(); setEditHead(false)
      await cargar(proysAfectados.size ? undefined : 'reu')
      const { data: nv } = await supabase.from('pmo_reuniones').select('*').eq('id', reuId).maybeSingle()
      if (nv) { setReunionSel(nv); setReunionForm(formDeReunion(nv)); setPautaEdit(pautaDe(nv)); setPautaEditando(false) } else setShowReunion(false)
    } catch (e) {
      // Lo que alcanzó a guardarse no se vuelve a enviar: la reunión ya existe y solo quedan los acuerdos pendientes
      if (creada) { setReunionSel(creada); setNuevoPadreId(null) }
      if (hechos) setTemasNuevos(validos.slice(hechos))
      setMsg({ t: "error", x: (hechos || creada ? "Se guardó una parte (" + hechos + " de " + validos.length + " acuerdos). Revisa y vuelve a guardar los que quedan. Detalle: " : "") + e.message })
      if (creada || hechos) { try { await cargar() } catch (e2) { } }
    } finally { setReuSaving(false) }
  }

  /* ── PDF de acuerdos de una sesión, para compartir ── */
  const exportarActaPDF = async (r, compartir) => {
    if (!r) return
    try {
      const h = hoy()
      const serie = serieDe(r)
      const pos = Math.max(0, serie.findIndex(x => x.id === r.id))
      const previas = new Set(serie.slice(0, pos).map(x => x.id))
      const propios = reunionTemas.filter(t => t.reunion_id === r.id).sort((a, b) => (a.orden || 0) - (b.orden || 0))
      const arrastre = reunionTemas.filter(t => previas.has(t.reunion_id) && !TEMA_CERRADOS.includes(estadoTema(t)))
        .sort((a, b) => String(a.fecha_compromiso || "9999").localeCompare(String(b.fecha_compromiso || "9999")))
      const esFijo = t => ["aprobada", "permanente"].includes(estadoTema(t))
      const abierto = t => !TEMA_CERRADOS.includes(estadoTema(t))
      // Estado que se entiende solo: primero la urgencia del plazo, después el avance
      const estTxt = t => {
        const e = estadoTema(t)
        if (e === "aprobada") return "Decisión"
        if (e === "permanente") return "Estándar"
        if (e === "cumplido") return "Cumplido"
        if (!t.fecha_compromiso) return "Sin plazo"
        const d = difDias(h, t.fecha_compromiso)
        if (d < 0) return "Vencido hace " + (-d) + " d"
        if (d === 0) return "Vence hoy"
        if (d <= 7) return "Vence en " + d + " d"
        return e === "en_curso" ? "En curso" : "Pendiente"
      }
      const respTxt = t => {
        if (!t.responsable_id) return esFijo(t) || !abierto(t) ? "-" : "Sin asignar"
        const c = (Array.isArray(t.corresponsables) ? t.corresponsables : []).filter(Boolean)
        return pdfTxt(nombreDe(t.responsable_id) + (c.length ? "\n+ " + c.map(nombreDe).join(", ") : ""))
      }
      const puntoTxt = t => pdfTxt((t.tema || "").trim() + (t.tema && t.acuerdo ? "\n" : "") + (t.acuerdo || "").trim()) || "(sin texto)"
      // Día en que se anotó cada punto (hora local): si la sesión se reutilizó en varias reuniones, el acta lo muestra
      const regDe = t => { const d = new Date(t.created_at || ""); return isNaN(d) ? String(t.created_at || "").slice(0, 10) : fechaLocal(d) }
      const regs = [...new Set(propios.map(regDe).filter(Boolean))].sort()
      const ultReg = regs[regs.length - 1] || r.fecha
      const varias = regs.length > 1 && difDias(regs[0], ultReg) > 3
      // Numeración: A.1, A.2… en los asuntos (estable en la serie), 1, 2… los sueltos y P1, P2… los pendientes anteriores
      const mS = mapaAsuntosSerie(new Set(serie.map(x => x.id)))
      const enAsunto = t => !!(t.asunto_id && mS.letra[t.asunto_id])
      const numSuelto = {}
      propios.filter(t => !enAsunto(t)).forEach((t, i) => { numSuelto[t.id] = String(i + 1) })
      arrastre.filter(t => !enAsunto(t)).forEach((t, i) => { numSuelto[t.id] = "P" + (i + 1) })
      const numT = t => mS.num[t.id] || numSuelto[t.id] || "-"
      // Los puntos se agrupan por asunto (A, B…) y al final los sueltos
      const grupos = lista => {
        const porAsu = {}, sueltos = []
        lista.forEach(t => { if (enAsunto(t)) (porAsu[t.asunto_id] = porAsu[t.asunto_id] || []).push(t); else sueltos.push(t) })
        const out = []
        mS.lista.forEach(a => {
          const xs = porAsu[a.id]
          if (!xs || !xs.length) return
          out.push({ titulo: "Asunto " + mS.letra[a.id] + " · " + a.titulo + "   -   dueño: " + nombreDe(a.responsable_id),
            puntos: xs.sort((p1, p2) => String(mS.num[p1.id]).localeCompare(String(mS.num[p2.id]), undefined, { numeric: true })) })
        })
        if (sueltos.length) out.push({ titulo: out.length ? "Otros acuerdos" : "", puntos: sueltos })
        return out
      }
      // Cifras del acta: lo de esta sesión más lo que sigue abierto de las anteriores
      const universo = [...propios, ...arrastre]
      const compromisos = universo.filter(t => !esFijo(t))
      const nAbiertos = compromisos.filter(abierto).length
      const vencidos = universo.filter(vencidoTema).sort((a, b) => String(a.fecha_compromiso).localeCompare(String(b.fecha_compromiso)))
      const nPronto = compromisos.filter(t => abierto(t) && t.fecha_compromiso && t.fecha_compromiso >= h && difDias(h, t.fecha_compromiso) <= 7).length
      const nCumpl = propios.filter(t => estadoTema(t) === "cumplido").length
      const nDec = propios.filter(t => estadoTema(t) === "aprobada").length
      const nEst = propios.filter(t => estadoTema(t) === "permanente").length
      // Asuntos abiertos y los resueltos desde esta sesión
      const fechaOrigen = a => (reuniones.find(x => x.id === a.reunion_id) || {}).fecha || ""
      const asuPdf = mS.lista.filter(a => fechaOrigen(a) <= (r.fecha || "") && (a.estado !== "resuelto" || String(a.cerrado_en || "").slice(0, 10) >= (r.fecha || "")))

      const C = { navy: [22, 33, 62], txt: [28, 28, 30], gris: [95, 94, 90], tenue: [142, 142, 147], rojo: [163, 45, 45], ambar: [133, 79, 11], verde: [39, 80, 10], azul: [24, 95, 165], fondo: [244, 245, 249] }
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" })
      const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 14
      // Encabezado corporativo
      doc.setFillColor(...C.navy); doc.rect(0, 0, W, 30, "F")
      doc.setTextColor(202, 220, 252); doc.setFont("helvetica", "bold"); doc.setFontSize(8.5)
      doc.text("OUTLET DE PUERTAS SpA", M, 10)
      doc.setTextColor(255, 255, 255); doc.setFontSize(17)
      doc.text("ACTA DE ACUERDOS", M, 20)
      doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(202, 220, 252)
      doc.text(pdfTxt(RTIPOS[r.tipo] || "Reunión de trabajo") + (serie.length > 1 ? "  ·  Sesión " + (pos + 1) + " de " + serie.length : ""), W - M, 10, { align: "right" })
      doc.text(fFecha(r.fecha) + (r.hora ? "  ·  " + String(r.hora).slice(0, 5) : ""), W - M, varias ? 17 : 20, { align: "right" })
      if (varias) doc.text("Acuerdos registrados al " + fFecha(ultReg), W - M, 24, { align: "right" })

      let y = 40
      doc.setTextColor(...C.txt); doc.setFont("helvetica", "bold"); doc.setFontSize(14)
      const tit = doc.splitTextToSize(pdfTxt(r.titulo) || "Reunión", W - 2 * M)
      doc.text(tit, M, y); y += tit.length * 6 + 2
      const dato = (l, v) => {
        if (!v) return
        doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(...C.gris); doc.text(l, M, y)
        doc.setFont("helvetica", "normal"); doc.setTextColor(...C.txt)
        const lin = doc.splitTextToSize(pdfTxt(v), W - 2 * M - 26)
        doc.text(lin, M + 26, y); y += lin.length * 4.4 + 1.2
      }
      dato("Fecha", fFecha(r.fecha) + (r.hora ? " · " + String(r.hora).slice(0, 5) + " h" : ""))
      dato("Lugar", r.lugar)
      dato("Área", AREAS[r.area] ? AREAS[r.area].l : "")
      dato("Proyecto", r.proyecto_id ? nombreProy(r.proyecto_id) : "")
      dato("Convoca", r.convocante_id ? nombreDe(r.convocante_id) : "")
      // Si se marcó la asistencia, el acta distingue presentes y ausentes
      const nombres = ids => ids.map(nombreDe).filter(n => n && n !== "—")
      const pres = nombres(presentesDe(r))
      const aus = nombres((Array.isArray(r.asistentes) ? r.asistentes : []).filter(x => !presentesDe(r).includes(x)))
      dato(Array.isArray(r.presentes) ? "Presentes" : "Asistentes", pres.length ? pres.join(", ") + " (" + pres.length + ")" : "")
      dato("Ausentes", aus.join(", "))
      if ((r.resumen || "").trim()) { y += 1; dato("Resumen", r.resumen) }
      y += 3
      if (varias) {
        const nota = "Esta acta reúne acuerdos registrados en " + regs.length + " fechas distintas, del " + fFecha(regs[0]) + " al " + fFecha(ultReg) +
          ". La columna Registro indica cuándo se anotó cada uno; los del " + fFecha(ultReg) + " van destacados en negrita."
        doc.setFont("helvetica", "normal"); doc.setFontSize(8.4)
        const ln = doc.splitTextToSize(pdfTxt(nota), W - 2 * M - 8)
        const bh = ln.length * 3.7 + 4
        doc.setFillColor(...C.fondo); doc.roundedRect(M, y - 1, W - 2 * M, bh, 2, 2, "F")
        doc.setTextColor(...C.gris); doc.text(ln, M + 4, y + 3)
        y += bh + 5
      }

      // Resumen en cifras: lo que un socio mira primero
      const tiles = [
        [nAbiertos, "Compromisos abiertos", C.navy, [234, 238, 248]],
        [vencidos.length, "Vencidos", vencidos.length ? C.rojo : C.tenue, vencidos.length ? [253, 234, 234] : C.fondo],
        [nPronto, "Vencen en los próximos 7 días", nPronto ? C.ambar : C.tenue, nPronto ? [253, 243, 230] : C.fondo],
        [nCumpl, "Cumplidos", nCumpl ? C.verde : C.tenue, nCumpl ? [225, 245, 238] : C.fondo],
        [nDec + nEst, "Decisiones y estándares", nDec + nEst ? C.azul : C.tenue, nDec + nEst ? [230, 241, 251] : C.fondo]
      ]
      const gap = 3, tw = (W - 2 * M - gap * (tiles.length - 1)) / tiles.length, th = 18
      tiles.forEach(([n, l, c, bg], i) => {
        const x = M + i * (tw + gap)
        doc.setFillColor(...bg); doc.roundedRect(x, y, tw, th, 2, 2, "F")
        doc.setFont("helvetica", "bold"); doc.setFontSize(17); doc.setTextColor(...c)
        doc.text(String(n), x + tw / 2, y + 8.6, { align: "center" })
        doc.setFont("helvetica", "normal"); doc.setFontSize(7.4); doc.setTextColor(...C.gris)
        doc.text(doc.splitTextToSize(pdfTxt(l), tw - 4), x + tw / 2, y + 13, { align: "center" })
      })
      y += th + 9

      const seccion = (txt, col, min = 40) => {   // min: espacio que necesita para no quedar huérfana al pie
        if (y > H - min) { doc.addPage(); y = 18 }
        doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(...(col || C.navy))
        doc.text(pdfTxt(txt), M, y); y += 2.5
      }
      const estilo = {
        theme: "grid", margin: { left: M, right: M, bottom: 16 }, rowPageBreak: "avoid",
        styles: { font: "helvetica", fontSize: 8.6, cellPadding: 1.9, textColor: C.txt, lineColor: [222, 226, 236], lineWidth: 0.2, valign: "top", overflow: "linebreak" },
        headStyles: { fillColor: C.navy, textColor: 255, fontStyle: "bold", fontSize: 8.4 },
        alternateRowStyles: { fillColor: [248, 249, 252] }
      }
      const colorEstado = (d, v) => {
        const s = d.cell.styles
        if (v.startsWith("Vencido")) { s.textColor = C.rojo; s.fontStyle = "bold" }
        else if (v === "Vence hoy") { s.textColor = C.ambar; s.fontStyle = "bold" }
        else if (v.startsWith("Vence en") || v === "Sin plazo") s.textColor = C.ambar
        else if (v === "Cumplido") { s.textColor = C.verde; s.fontStyle = "bold" }
        else if (v === "Decisión" || v === "Estándar") { s.textColor = C.azul; s.fontStyle = "bold" }
        else if (v === "En curso") s.textColor = C.verde
        else if (v === "Pendiente") s.textColor = C.gris
      }
      // Cada asunto va como tarjeta: franja con el asunto, títulos de columna y sus bajadas. En las filas: estado con color,
      // lo cumplido atenuado, lo sin responsable marcado y lo recién anotado destacado
      const tarjetas = (lista, head, filaFn, columnStyles, colEst, colReg) => grupos(lista).map(g => ({
        ...estilo, columnStyles,
        head: g.titulo ? [[{ content: pdfTxt(g.titulo), colSpan: head.length, styles: { fillColor: C.navy, textColor: 255, fontStyle: "bold", fontSize: 8.8, halign: "left" } }], head] : [head],
        headStyles: g.titulo ? { fillColor: [234, 238, 248], textColor: C.navy, fontStyle: "bold", fontSize: 7.8 } : estilo.headStyles,
        body: g.puntos.map(t => { const f = filaFn(t); f.t = t; return f }),
        didParseCell: d => {
          if (d.section !== "body") return
          const t = d.row.raw && d.row.raw.t
          if (!t) return
          const v = String(d.cell.raw ?? "")
          if (d.column.index === colEst) colorEstado(d, v)
          else if (d.column.index === 2 && v === "Sin asignar") { d.cell.styles.textColor = C.ambar; d.cell.styles.fontStyle = "italic" }
          else if (colReg != null && d.column.index === colReg) { if (regDe(t) === ultReg) { d.cell.styles.textColor = C.navy; d.cell.styles.fontStyle = "bold" } else d.cell.styles.textColor = C.tenue }
          else if (d.column.index === 1 && estadoTema(t) === "cumplido") d.cell.styles.textColor = C.tenue
        }
      }))
      // Alto real de una tarjeta: se dibuja en un borrador para decidir dónde cortar la página
      const altoDe = o => { const tmp = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" }); autoTable(tmp, { ...o, startY: 20 }); return tmp.getNumberOfPages() > 1 ? Infinity : tmp.lastAutoTable.finalY - 20 }
      const CHICA = 75, MIN_CORTE = 35   // una tarjeta chica no se parte; una grande se parte solo si caben su franja y un par de filas
      const espacioPrimera = ops => { if (!ops.length) return 0; const a = altoDe(ops[0]); return a <= CHICA ? a : MIN_CORTE }
      const dibujar = ops => ops.forEach(o => {
        const alto = altoDe(o), libre = H - 16 - y
        if (alto > libre && (alto <= CHICA || libre < MIN_CORTE)) { doc.addPage(); y = 18 }
        autoTable(doc, { ...o, startY: y })
        y = doc.lastAutoTable.finalY + (ops.length > 1 ? 4 : 0)
      })

      // 1. Lo urgente arriba: compromisos vencidos, de esta sesión y de las anteriores
      if (vencidos.length) {
        seccion("Requiere atención: " + vencidos.length + (vencidos.length === 1 ? " compromiso vencido" : " compromisos vencidos"), C.rojo)
        y += 1.5
        autoTable(doc, {
          ...estilo, startY: y, headStyles: { ...estilo.headStyles, fillColor: C.rojo },
          head: [["N°", "Compromiso", "Responsable", "Plazo", "Atraso"]],
          body: vencidos.map(t => { const d = difDias(t.fecha_compromiso, h); return [numT(t), puntoTxt(t), respTxt(t), fFecha(t.fecha_compromiso), d + (d === 1 ? " día" : " días")] }),
          columnStyles: { 0: { cellWidth: 11, halign: "center" }, 2: { cellWidth: 38 }, 3: { cellWidth: 19, halign: "center" }, 4: { cellWidth: 19, halign: "center", textColor: C.rojo, fontStyle: "bold" } }
        })
        y = doc.lastAutoTable.finalY + 9
      }
      // 2. Los grandes temas: avance, próximo plazo y por qué está como está
      if (asuPdf.length) {
        seccion("Asuntos en seguimiento (" + asuPdf.length + ")")
        y += 1.5
        const motivoCorto = s => s.k === "critico" ? (s.ven ? s.ven + (s.ven === 1 ? " bajada vencida" : " bajadas vencidas") : "pasó su objetivo")
          : s.k === "riesgo" ? (s.dObj !== null && s.dObj >= 0 && s.dObj <= 7 ? (s.dObj === 0 ? "objetivo hoy" : "objetivo en " + s.dObj + " d") : s.qui + " sin movimiento")
          : s.k === "vacio" ? "sin bajadas" : s.k === "listo" ? "todo cerrado" : ""
        autoTable(doc, {
          ...estilo, startY: y,
          head: [["", "Asunto", "Dueño", "Avance", "Próx. plazo", "Objetivo", "Estado"]],
          body: asuPdf.map(a => {
            const s = saludAsunto(a), mc = motivoCorto(s)
            return [mS.letra[a.id], pdfTxt(a.titulo + (a.estado === "resuelto" && a.conclusion ? "\nConclusión: " + a.conclusion : "")), pdfTxt(nombreDe(a.responsable_id)),
              s.cerr + " de " + s.tot, s.prox ? fFecha(s.prox) : "-", a.fecha_objetivo ? fFecha(a.fecha_objetivo) : "-", pdfTxt(((ASU_SALUD[s.k] || {}).l || "") + (mc ? "\n" + mc : ""))]
          }),
          columnStyles: { 0: { cellWidth: 8, halign: "center", fontStyle: "bold" }, 2: { cellWidth: 30 }, 3: { cellWidth: 16, halign: "center" }, 4: { cellWidth: 18, halign: "center" }, 5: { cellWidth: 18, halign: "center" }, 6: { cellWidth: 29 } },
          didParseCell: d => {
            if (d.section !== "body" || d.column.index !== 6) return
            const v = String(d.cell.raw || ""), s = d.cell.styles
            if (v.startsWith("Crítico")) { s.textColor = C.rojo; s.fontStyle = "bold" }
            else if (v.startsWith("En riesgo") || v.startsWith("Sin bajadas")) { s.textColor = C.ambar; s.fontStyle = "bold" }
            else if (v.startsWith("Resuelto") || v.startsWith("Listo")) { s.textColor = C.verde; s.fontStyle = "bold" }
            else if (v.startsWith("En curso")) s.textColor = C.verde
          }
        })
        y = doc.lastAutoTable.finalY + 9
      }
      // 3. El detalle: cada acuerdo con su responsable, plazo y estado
      const head = varias ? ["N°", "Acuerdo", "Responsable", "Registro", "Plazo", "Estado"] : ["N°", "Acuerdo", "Responsable", "Plazo", "Estado"]
      const fila = t => {
        const p = t.fecha_compromiso ? fFecha(t.fecha_compromiso) : "-"
        return varias ? [numT(t), puntoTxt(t), respTxt(t), fFecha(regDe(t)), p, estTxt(t)] : [numT(t), puntoTxt(t), respTxt(t), p, estTxt(t)]
      }
      const opsP = tarjetas(propios, head, fila, varias
        ? { 0: { cellWidth: 11, halign: "center" }, 2: { cellWidth: 34 }, 3: { cellWidth: 17, halign: "center" }, 4: { cellWidth: 17, halign: "center" }, 5: { cellWidth: 24 } }
        : { 0: { cellWidth: 11, halign: "center" }, 2: { cellWidth: 38 }, 3: { cellWidth: 19, halign: "center" }, 4: { cellWidth: 25 } },
        head.length - 1, varias ? 3 : null)
      seccion("Acuerdos de esta sesión (" + propios.length + ")", null, 16 + 12 + espacioPrimera(opsP))   // el título no queda solo al pie
      if (propios.length) {
        const nCompP = propios.filter(t => !esFijo(t)).length
        const resumen = [nCompP ? nCompP + (nCompP === 1 ? " compromiso" : " compromisos") + (nCumpl ? " (" + nCumpl + (nCumpl === 1 ? " cumplido)" : " cumplidos)") : "") : "",
          nDec ? nDec + (nDec === 1 ? " decisión" : " decisiones") : "", nEst ? nEst + (nEst === 1 ? " estándar" : " estándares") : ""].filter(Boolean).join("  ·  ")
        doc.setFont("helvetica", "normal"); doc.setFontSize(8.4); doc.setTextColor(...C.gris)
        y += 2.5; doc.text(resumen, M, y); y += 2.5
        dibujar(opsP)
        y += 9
      } else {
        doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(...C.tenue)
        y += 5; doc.text("Esta sesión no registró acuerdos nuevos.", M, y); y += 9
      }
      // 4. Lo que sigue abierto de sesiones anteriores
      if (arrastre.length) {
        const opsA = tarjetas(arrastre, ["N°", "Compromiso", "Responsable", "Plazo", "Estado", "Origen"],
          t => { const o = serie.find(x => x.id === t.reunion_id); return [numT(t), puntoTxt(t), respTxt(t), t.fecha_compromiso ? fFecha(t.fecha_compromiso) : "-", estTxt(t), o ? fFecha(o.fecha) : "-"] },
          { 0: { cellWidth: 11, halign: "center" }, 2: { cellWidth: 34 }, 3: { cellWidth: 17, halign: "center" }, 4: { cellWidth: 24 }, 5: { cellWidth: 17, halign: "center" } }, 4, null)
        seccion("Compromisos pendientes de sesiones anteriores (" + arrastre.length + ")", null, 16 + 6 + espacioPrimera(opsA))
        y += 1.5
        dibujar(opsA)
      }
      // Pie en todas las páginas
      const ahora = new Date(), np = doc.getNumberOfPages()
      const gen = "Generado desde ERP Proyectos · Outlet de Puertas SpA · " + fFecha(fechaLocal(ahora)) + " " + String(ahora.getHours()).padStart(2, "0") + ":" + String(ahora.getMinutes()).padStart(2, "0") + " · " + pdfTxt(cu.nombre || "")
      for (let i = 1; i <= np; i++) {
        doc.setPage(i); doc.setDrawColor(222, 226, 236); doc.setLineWidth(0.2); doc.line(M, H - 11, W - M, H - 11)
        doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...C.tenue)
        doc.text(gen, M, H - 7); doc.text("Página " + i + " de " + np, W - M, H - 7, { align: "right" })
      }
      const slug = normTxt(r.titulo || "reunion").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "reunion"
      const nombre = "Acta_" + slug + "_" + (varias ? ultReg : (r.fecha || hoy())) + ".pdf"
      if (compartir && navigator.canShare) {
        const file = new File([doc.output("blob")], nombre, { type: "application/pdf" })
        if (navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: "Acta de acuerdos: " + (r.titulo || "") }); return }
          catch (e) { if (e && e.name === "AbortError") return }
        }
      }
      doc.save(nombre)
      setMsg({ t: "ok", x: "PDF generado: " + nombre + (sinGuardar ? " · ojo: hay " + sinGuardar + " acuerdo(s) sin guardar que no salen en el PDF" : "") })
    } catch (e) { setMsg({ t: "error", x: "No se pudo generar el PDF: " + e.message }) }
  }

  /* ── Informe de estado del proyecto en PDF: para directorio, patrocinador o archivo ── */
  const exportarInformeProyectoPDF = async pr => {
    if (!pr) return
    try {
      const h = hoy()
      const tp = tareas.filter(t => t.proyecto_id === pr.id)
      const ep = entregables.filter(e => e.proyecto_id === pr.id)
      const sal = calcSalud(pr, tp)
      const ab = tp.filter(t => t.estado !== "completada")
      const porFecha = (a, b) => String(a.fecha_vencimiento || "9999").localeCompare(String(b.fecha_vencimiento || "9999"))
      const venc = ab.filter(t => t.fecha_vencimiento && t.fecha_vencimiento < h).sort(porFecha)
      const lim = sumaDias(h, 14)
      const prox = ab.filter(t => t.fecha_vencimiento && t.fecha_vencimiento >= h && t.fecha_vencimiento <= lim).sort(porFecha)
      const hitos = tp.filter(t => t.es_hito).sort(porFecha)
      const temasAb = reunionesDeProyecto(pr.id).temas.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
        .sort((a, b) => String(a.fecha_compromiso || "9999").localeCompare(String(b.fecha_compromiso || "9999")))
      let bitP = []
      try { const { data } = await supabase.from('pmo_bitacora').select('*').eq('proyecto_id', pr.id).order('created_at', { ascending: false }).limit(12); bitP = data || [] } catch (e) { }

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" })
      const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 14
      doc.setFillColor(22, 33, 62); doc.rect(0, 0, W, 30, "F")
      doc.setTextColor(202, 220, 252); doc.setFont("helvetica", "bold"); doc.setFontSize(8.5)
      doc.text("OUTLET DE PUERTAS SpA", M, 10)
      doc.setTextColor(255, 255, 255); doc.setFontSize(16)
      doc.text("INFORME DE ESTADO DE PROYECTO", M, 20)
      doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(202, 220, 252)
      doc.text(pdfTxt(pr.codigo || ""), W - M, 10, { align: "right" })
      doc.text("Al " + fFecha(h), W - M, 20, { align: "right" })

      let y = 40
      doc.setTextColor(28, 28, 30); doc.setFont("helvetica", "bold"); doc.setFontSize(14)
      const tit = doc.splitTextToSize(pdfTxt(pr.nombre) || "Proyecto", W - 2 * M)
      doc.text(tit, M, y); y += tit.length * 6 + 2
      const dato = (l, v, col) => {
        if (!v) return
        doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(95, 94, 90); doc.text(l, M, y)
        doc.setFont("helvetica", "normal"); doc.setTextColor(...(col || [28, 28, 30]))
        const lin = doc.splitTextToSize(pdfTxt(v), W - 2 * M - 30)
        doc.text(lin, M + 30, y); y += lin.length * 4.4 + 1.2
      }
      const st = SALUD[sal.k] || SALUD.ok
      dato("Área", (AREAS[pr.area] || {}).l || pr.area)
      dato("Responsable", nombreDe(pr.responsable_id))
      dato("Patrocina", pr.patrocinador_id ? nombreDe(pr.patrocinador_id) : "")
      dato("Período", fFecha(pr.fecha_inicio) + " al " + fFecha(pr.fecha_fin_obj))
      dato("Estado", (ESTADOS[pr.estado] || {}).l || pr.estado)
      dato("Salud", st.l + (sal.motivos.length ? ": " + sal.motivos.join("; ") : ""), sal.k === "critico" ? [163, 45, 45] : sal.k === "riesgo" ? [133, 79, 11] : [39, 80, 10])
      dato("Avance", Math.round(Number(pr.avance_pct) || 0) + "% (calculado desde las tareas)")
      dato("Objetivo", pr.objetivo)
      y += 3

      const cifras = [
        ["Tareas", tp.filter(t => t.estado === "completada").length + " de " + tp.length + " completadas"],
        ["Vencidas", String(venc.length)],
        ["Hitos", hitos.filter(t => t.estado === "completada").length + " de " + hitos.length + " cumplidos"],
        ["Entregables", ep.filter(e => e.estado === "aprobado").length + " de " + ep.length + " aprobados"],
        ["Compromisos de acta", temasAb.length + " abiertos"]
      ]
      autoTable(doc, { ...ESTILO_PDF, startY: y, head: [cifras.map(c => c[0])], body: [cifras.map(c => c[1])], styles: { ...ESTILO_PDF.styles, halign: "center" } })
      y = doc.lastAutoTable.finalY + 9
      const seccion = txt => {
        if (y > H - 40) { doc.addPage(); y = 18 }
        doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(22, 33, 62)
        doc.text(txt, M, y); y += 2.5
      }
      const tabla = (titulo, head, body, colSt) => {
        if (!body.length) return
        seccion(titulo); y += 1.5
        autoTable(doc, { ...ESTILO_PDF, startY: y, head: [head], body, columnStyles: colSt || {} })
        y = doc.lastAutoTable.finalY + 9
      }
      const estT = t => t.estado !== "completada" && t.fecha_vencimiento && t.fecha_vencimiento < h ? "Vencido" : pdfTxt((TESTADOS[t.estado] || {}).l || t.estado || "")
      tabla("Hitos (" + hitos.length + ")", ["Hito", "Responsable", "Fecha", "Estado"],
        hitos.map(t => [pdfTxt(t.titulo), pdfTxt(nombreDe(t.responsable_id)), fFecha(t.fecha_vencimiento), estT(t)]),
        { 1: { cellWidth: 40 }, 2: { cellWidth: 20, halign: "center" }, 3: { cellWidth: 26 } })
      tabla("Tareas vencidas (" + venc.length + ")", ["Tarea", "Responsable", "Venció", "Atraso"],
        venc.map(t => [pdfTxt(t.titulo), pdfTxt(nombreDe(t.responsable_id)), fFecha(t.fecha_vencimiento), "Vencida hace " + difDias(t.fecha_vencimiento, h) + " d"]),
        { 1: { cellWidth: 40 }, 2: { cellWidth: 20, halign: "center" }, 3: { cellWidth: 30 } })
      tabla("Vencen en los próximos 14 días (" + prox.length + ")", ["Tarea", "Responsable", "Vence", "Estado"],
        prox.map(t => [pdfTxt(t.titulo), pdfTxt(nombreDe(t.responsable_id)), fFecha(t.fecha_vencimiento), estT(t)]),
        { 1: { cellWidth: 40 }, 2: { cellWidth: 20, halign: "center" }, 3: { cellWidth: 26 } })
      const asuPr = asuntosVis.filter(a => a.proyecto_id === pr.id)
      tabla("Asuntos de reunión (" + asuPr.length + ")", ["Asunto", "Dueño", "Avance", "Objetivo", "Estado"],
        asuPr.map(a => { const s = saludAsunto(a); return [pdfTxt(a.titulo), pdfTxt(nombreDe(a.responsable_id)), s.cerr + " de " + s.tot, a.fecha_objetivo ? fFecha(a.fecha_objetivo) : "-", pdfTxt((ASU_SALUD[s.k] || {}).l || "")] }),
        { 1: { cellWidth: 36 }, 2: { cellWidth: 20, halign: "center" }, 3: { cellWidth: 20, halign: "center" }, 4: { cellWidth: 28 } })
      tabla("Compromisos de reunión abiertos (" + temasAb.length + ")", ["Compromiso", "Responsable", "Plazo", "Reunión"],
        temasAb.map(t => {
          const r = reuniones.find(x => x.id === t.reunion_id)
          return [pdfTxt((t.tema || "").trim() + (t.tema && t.acuerdo ? "\n" : "") + (t.acuerdo || "").trim()) || "-", pdfTxt(nombreDe(t.responsable_id)),
            t.fecha_compromiso ? (vencidoTema(t) ? "Vencido " : "") + fFecha(t.fecha_compromiso) : "-", r ? pdfTxt(r.titulo) + "\n" + fFecha(r.fecha) : "-"]
        }), { 1: { cellWidth: 36 }, 2: { cellWidth: 26, halign: "center" }, 3: { cellWidth: 40 } })
      tabla("Últimas novedades de la bitácora", ["Fecha", "Autor", "Registro"],
        bitP.map(b => [fFechaHora(b.created_at), pdfTxt(nombreDe(b.autor_id)), pdfTxt(b.contenido)]),
        { 0: { cellWidth: 26 }, 1: { cellWidth: 34 } })

      const ahora = new Date(), np = doc.getNumberOfPages()
      const gen = "Generado desde ERP Proyectos · Outlet de Puertas SpA · " + fFecha(fechaLocal(ahora)) + " " + String(ahora.getHours()).padStart(2, "0") + ":" + String(ahora.getMinutes()).padStart(2, "0") + " · " + pdfTxt(cu.nombre || "")
      for (let i = 1; i <= np; i++) {
        doc.setPage(i); doc.setDrawColor(222, 226, 236); doc.setLineWidth(0.2); doc.line(M, H - 11, W - M, H - 11)
        doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(142, 142, 147)
        doc.text(gen, M, H - 7); doc.text("Página " + i + " de " + np, W - M, H - 7, { align: "right" })
      }
      const slug = normTxt(pr.codigo || pr.nombre || "proyecto").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "proyecto"
      const nombre = "Informe_" + slug + "_" + h + ".pdf"
      doc.save(nombre)
      setMsg({ t: "ok", x: "Informe generado: " + nombre })
    } catch (e) { setMsg({ t: "error", x: "No se pudo generar el informe: " + e.message }) }
  }

  /* ── Entregables: definir, entregar, revisar ── */
  const abrirNuevoEnt = () => { setEntForm({ ...ENT_FORM_VACIO, proyecto_id: entProyFiltro || "" }); setShowEnt(true) }
  const guardarEnt = async () => {
    if (!entForm.nombre.trim() || !entForm.proyecto_id) return
    setEntSaving(true)
    try {
      const row = {
        id: "ENT-" + uid(),
        nombre: entForm.nombre.trim(),
        descripcion: entForm.descripcion.trim() || null,
        tipo: entForm.tipo || "documento",
        proyecto_id: entForm.proyecto_id,
        tarea_id: entForm.tarea_id || null,
        fecha_limite: entForm.fecha_limite || null,
        estado: "pendiente"
      }
      const { error } = await supabase.from('pmo_entregables').insert(row)
      if (error) throw error
      await logTarea(row.proyecto_id, row.tarea_id, 'sistema', 'Entregable definido: ' + row.nombre)
      setMsg({ t: "ok", x: "Entregable definido" })
      setShowEnt(false)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setEntSaving(false) }
  }
  const abrirEntrega = e => { setEntSel(e); setEntUrl(""); setEntFile(null); setShowEntrega(true) }
  const confirmarEntrega = async () => {
    if (!entSel) return
    setEntregando(true)
    try {
      let url = entUrl.trim() || null
      if (entSel.tipo !== "enlace") {
        if (!entFile) throw new Error("Adjunta un archivo antes de entregar.")
        const limpio = entFile.name.replace(/[^a-zA-Z0-9._-]/g, "_")
        const path = entSel.proyecto_id + "/" + entSel.id + "/" + Date.now() + "_" + limpio
        const { error: eUp } = await supabase.storage.from('pmo').upload(path, entFile)
        if (eUp) throw eUp
        url = supabase.storage.from('pmo').getPublicUrl(path).data.publicUrl
      } else if (!url) {
        throw new Error("Pega el enlace del entregable.")
      }
      const { error } = await supabase.from('pmo_entregables').update({
        archivo_url: url, estado: "entregado",
        entregado_por: cu.id, fecha_entrega: new Date().toISOString()
      }).eq('id', entSel.id)
      if (error) throw error
      await logTarea(entSel.proyecto_id, entSel.tarea_id, 'entrega', 'Entregable "' + entSel.nombre + '" entregado por ' + (cu.nombre || cu.id))
      setMsg({ t: "ok", x: "Entregable enviado a revisión" })
      setShowEntrega(false)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setEntregando(false) }
  }
  const abrirRevision = e => { setEntSel(e); setEntComent(""); setShowRevision(true) }
  const resolverRevision = async aprobado => {
    if (!entSel) return
    setRevisando(true)
    try {
      const { error } = await supabase.from('pmo_entregables').update({
        estado: aprobado ? "aprobado" : "rechazado",
        verificado_por: cu.id, fecha_verificacion: new Date().toISOString(),
        comentario_verificacion: entComent.trim() || null
      }).eq('id', entSel.id)
      if (error) throw error
      await logTarea(entSel.proyecto_id, entSel.tarea_id, aprobado ? 'aprobacion' : 'rechazo',
        'Entregable "' + entSel.nombre + '" ' + (aprobado ? 'APROBADO' : 'RECHAZADO') + ' por ' + (cu.nombre || cu.id) + (entComent.trim() ? ' · ' + entComent.trim() : ''))
      setMsg({ t: "ok", x: aprobado ? "Entregable aprobado" : "Entregable rechazado" })
      setShowRevision(false)
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setRevisando(false) }
  }

  const orgDirty = useMemo(() => Object.keys(orgEdit).some(k => (orgEdit[k] || "") !== (orgBase[k] || "")), [orgEdit, orgBase])
  const creaCiclo = (userId, jefeId) => {
    let cur = jefeId, guard = 0
    while (cur && guard++ < 200) { if (cur === userId) return true; cur = orgEdit[cur] || "" }
    return false
  }
  const guardarOrganigrama = async () => {
    setOrgSaving(true)
    try {
      const cambios = Object.keys(orgEdit).filter(k => (orgEdit[k] || "") !== (orgBase[k] || ""))
      for (const k of cambios) { const v = orgEdit[k] || null; if (v && creaCiclo(k, v)) throw new Error("Ciclo en la jerarquía (" + nombreDe(k) + "). Revisa las líneas de reporte.") }
      for (const k of cambios) { const { error } = await supabase.from('usuarios').update({ reporta_a: orgEdit[k] || null }).eq('id', k); if (error) throw error }
      setMsg({ t: "ok", x: cambios.length + " línea(s) de reporte actualizada(s)" })
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setOrgSaving(false) }
  }

  /* ── Correlativo legible PRY-000001 ── */
  const sigCodigo = () => {
    let mx = 0
    proyectos.forEach(p => {
      const m = /^PRY-(\d+)$/.exec(p.codigo || "")
      if (m) mx = Math.max(mx, parseInt(m[1], 10))
    })
    return "PRY-" + String(mx + 1).padStart(6, "0")
  }

  /* ── Bitácora ── */
  const cargarBitacora = async proyectoId => {
    setBitLoading(true)
    try {
      const { data } = await supabase.from('pmo_bitacora')
        .select('*').eq('proyecto_id', proyectoId)
        .order('created_at', { ascending: false }).limit(30)
      setBitacora(data || [])
    } catch (e) { setBitacora([]) } finally { setBitLoading(false) }
  }
  const logBitacora = async (proyectoId, tipo, contenido) => {
    try {
      await supabase.from('pmo_bitacora').insert({ proyecto_id: proyectoId, tipo, contenido, autor_id: cu.id })
    } catch (e) { /* la bitácora nunca bloquea el guardado */ }
  }

  /* ── Acciones ── */
  // Embebido: el proyecto nuevo parte en el área de la app anfitriona (editable). Standalone (area=null) → sin cambio
  /* ── Proyecto: cambiar estado con huella, comentar en la bitácora ── */
  const cambiarEstadoProyecto = async (pr, est, nota) => {
    try {
      const { error } = await supabase.from('pmo_proyectos').update({ estado: est, updated_at: new Date().toISOString() }).eq('id', pr.id)
      if (error) throw error
      await logBitacora(pr.id, 'cambio_estado', 'Estado: ' + ((ESTADOS[pr.estado] || {}).l || pr.estado) + ' → ' + ((ESTADOS[est] || {}).l || est) + (nota ? ' · ' + nota : ''))
      setMsg({ t: "ok", x: "Proyecto marcado como " + ((ESTADOS[est] || {}).l || est) })
      await cargar()
    } catch (e) { setMsg({ t: "error", x: e.message }) }
  }
  const comentarProyecto = async (pr, texto) => {
    const { error } = await supabase.from('pmo_bitacora').insert({ proyecto_id: pr.id, tarea_id: null, tipo: 'comentario', contenido: texto, autor_id: cu.id })
    if (error) { setMsg({ t: "error", x: error.message }); return false }
    return true
  }
  const abrirNuevo = () => { setEditando(null); setForm(area && AREAS[area] ? { ...FORM_VACIO, area } : FORM_VACIO); setBitacora([]); setShowForm(true) }
  const abrirEditar = p => {
    setEditando(p)
    setForm({
      nombre: p.nombre || "", objetivo: p.objetivo || "", objetivo_id: p.objetivo_id || "", descripcion: p.descripcion || "",
      area: p.area || "operacion", patrocinador_id: p.patrocinador_id || "",
      responsable_id: p.responsable_id || "", sucursal_id: p.sucursal_id || "",
      prioridad: p.prioridad || "media", estado: p.estado || "propuesto",
      avance_pct: p.avance_pct ?? 0, fecha_inicio: p.fecha_inicio || "", fecha_fin_obj: p.fecha_fin_obj || ""
    })
    setShowForm(true)
    cargarBitacora(p.id)
  }

  const guardar = async () => {
    if (!form.nombre.trim()) return
    setGuardando(true)
    try {
      const completado = form.estado === "completado"
      const row = {
        nombre: form.nombre.trim(),
        objetivo: form.objetivo.trim() || null,
        objetivo_id: form.objetivo_id || null,
        descripcion: form.descripcion.trim() || null,
        area: form.area || null,
        patrocinador_id: form.patrocinador_id || null,
        responsable_id: form.responsable_id || null,
        sucursal_id: form.sucursal_id || null,
        prioridad: form.prioridad || "media",
        estado: form.estado || "propuesto",
        avance_pct: completado ? 100 : (Number(form.avance_pct) || 0),
        fecha_inicio: form.fecha_inicio || null,
        fecha_fin_obj: form.fecha_fin_obj || null,
        fecha_cierre: completado ? (editando?.fecha_cierre || hoy()) : null,
        updated_at: new Date().toISOString()
      }
      let error, idProyecto
      if (editando) {
        idProyecto = editando.id
        ;({ error } = await supabase.from('pmo_proyectos').update(row).eq('id', idProyecto))
      } else {
        idProyecto = "PRY-" + uid()
        row.id = idProyecto
        row.codigo = sigCodigo()
        row.created_by = cu.id
        ;({ error } = await supabase.from('pmo_proyectos').insert(row))
      }
      if (error) throw error
      // Bitácora automática (nunca bloquea)
      if (!editando) {
        await logBitacora(idProyecto, 'sistema', 'Proyecto creado (' + row.codigo + ')')
      } else if (editando.estado !== row.estado) {
        const de = ESTADOS[editando.estado]?.l || editando.estado
        const a = ESTADOS[row.estado]?.l || row.estado
        await logBitacora(idProyecto, 'cambio_estado', 'Estado: ' + de + ' → ' + a)
      }
      setMsg({ t: "ok", x: editando ? "Proyecto actualizado" : "Proyecto creado" })
      setShowForm(false)
      await cargar()
    } catch (e) {
      setMsg({ t: "error", x: e.message })
    } finally {
      setGuardando(false)
    }
  }

  /* ── Export XLSX (estándar del ecosistema) ── */
  const exportar = () => {
    const filas = filtrados.map(p => ({
      "Código": p.codigo || p.id,
      "Proyecto": p.nombre,
      "Objetivo": p.objetivo || "",
      "Área": AREAS[p.area]?.l || p.area || "",
      "Sucursal": SUCURSALES.find(s => s.id === (p.sucursal_id || ""))?.l || p.sucursal_id || "",
      "Patrocinador": nombreDe(p.patrocinador_id),
      "Responsable": nombreDe(p.responsable_id),
      "Prioridad": PRIORIDADES[p.prioridad] || p.prioridad || "",
      "Estado": ESTADOS[p.estado]?.l || p.estado || "",
      "Avance %": Math.round(p.avance_pct || 0),
      "Inicio": p.fecha_inicio || "",
      "Vence": p.fecha_fin_obj || "",
      "Cierre": p.fecha_cierre || "",
      "Atrasado": atrasado(p) ? "SÍ" : ""
    }))
    const ws = XLSX.utils.json_to_sheet(filas)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, "Proyectos")
    XLSX.writeFile(wb, "proyectos_" + hoy() + ".xlsx")
  }

  const toggleSort = k => {
    if (sortKey === k) setSortDir(d => -d)
    else { setSortKey(k); setSortDir(k === "created_at" ? -1 : 1) }
  }

  const cambiarApp = () => {
    try { localStorage.removeItem("outlet_app_actual") } catch (e) { }
    setAppActual(null)
  }
  const cerrarSesion = async () => {
    try { await signOut() } catch (e) { }
    try { localStorage.removeItem("erp_cu_id") } catch (e) { }
    try { localStorage.removeItem("outlet_app_actual") } catch (e) { }
    window.location.reload()
  }

  /* ── Pantallas de guardia ── */
  if (verificando) {
    if (embedded) return <div style={{ padding: "48px 0", textAlign: "center", fontFamily: FONT, fontSize: 13, color: "#8E8E93" }}>Cargando tu gestión...</div>
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#f4f5f9", fontFamily: FONT }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>📋</div>
          <div style={{ fontSize: 14, color: "#8E8E93" }}>Verificando acceso...</div>
        </div>
      </div>
    )
  }
  if (!tieneAcceso) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#f4f5f9", fontFamily: FONT, padding: 20 }}>
        <div style={{ textAlign: "center", maxWidth: 420, background: "#fff", padding: 40, borderRadius: 20, boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🚫</div>
          <div style={{ fontSize: 20, fontWeight: 700, color: "#1C1C1E", marginBottom: 8 }}>Acceso denegado</div>
          <div style={{ fontSize: 14, color: "#8E8E93", marginBottom: 24, lineHeight: 1.5 }}>
            No tienes permiso para acceder al módulo de Proyectos.
          </div>
          <button onClick={cambiarApp} style={{ padding: "10px 20px", borderRadius: 12, background: NAVY, color: "#fff", border: "none", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
            ← Volver al inicio
          </button>
        </div>
      </div>
    )
  }

  const selStyle = { ...css.select, padding: "8px 12px", fontSize: 13 }

  return (
    <div style={{ fontFamily: FONT, margin: 0, padding: embedded ? "0 0 70px" : (isMobile ? "0 10px 60px" : "0 20px 80px"), background: embedded ? "transparent" : "#f4f5f9", minHeight: embedded ? undefined : "100vh", fontSize: 14 }}>
      <style>{`
        @keyframes slideUp{from{transform:translateY(100%)}to{transform:translateY(0)}}
        *{box-sizing:border-box}
        input:focus,select:focus,textarea:focus{border-color:${NAVY}!important;box-shadow:0 0 0 3px rgba(22,33,62,0.1)}
        .pmo-th{font-size:11px;font-weight:700;color:#8E8E93;text-transform:uppercase;letter-spacing:0.03em;text-align:left;padding:8px 10px;white-space:nowrap;cursor:pointer;user-select:none}
        .pmo-th:hover{color:${NAVY}}
        .pmo-td{padding:9px 10px;border-top:1px solid #eceef3;vertical-align:middle}
        .pmo-tr:hover{background:#f8f9fc}
      `}</style>

      {/* HEADER — solo standalone; embebido usa el chrome de la app anfitriona */}
      {!embedded && <div style={{ position: "sticky", top: 0, zIndex: 50, background: NAVY, padding: "12px 16px", margin: isMobile ? "0 -10px 10px" : "0 -20px 12px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
          <div style={{ width: 34, height: 34, borderRadius: 8, background: "#26305a", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18 }}>📋</div>
          <div>
            <div style={{ fontSize: isMobile ? 16 : 18, fontWeight: 700, color: "#eef1f8", letterSpacing: "-0.01em", lineHeight: 1.1 }}>Proyectos</div>
            <div style={{ fontSize: 11, color: "#9aa3bd" }}>{sync ? "Actualizando…" : "Control de gestión"}</div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {!isMobile && (
            <div style={{ textAlign: "right", marginRight: 4 }}>
              <div style={{ fontSize: 13, color: "#eef1f8", lineHeight: 1.1 }}>{cu?.nombre}</div>
              <div style={{ fontSize: 11, color: "#9aa3bd" }}>Gestión de proyectos</div>
            </div>
          )}
          <button onClick={() => setShowBuscar(true)} title="Buscar proyectos, tareas, compromisos y actas (Ctrl+K)" style={{ height: 34, borderRadius: 9, background: "#26305a", border: "none", cursor: "pointer", color: "#c7cee6", padding: "0 11px", display: "flex", alignItems: "center", gap: 7 }}>
            <span style={{ fontSize: 13 }}>🔍</span>
            {!isMobile && <span style={{ fontSize: 12, fontWeight: 600 }}>Buscar</span>}
            {!isMobile && <span style={{ fontSize: 9.5, color: "#9aa3bd", border: "1px solid #4a5680", borderRadius: 4, padding: "0 4px" }}>Ctrl K</span>}
          </button>
          <button onClick={() => { setAyudaSec("flujo"); setShowAyuda(true) }} title="Manual y flujo de trabajo" style={{ width: 34, height: 34, borderRadius: 9, background: "#26305a", border: "none", cursor: "pointer", fontSize: 15, color: "#c7cee6", fontWeight: 800 }}>?</button>
          <div style={{ position: "relative" }}>
            <button onClick={() => setShowCampana(v => !v)} title="Alertas" style={{ width: 34, height: 34, borderRadius: 9, background: "#26305a", border: "none", cursor: "pointer", fontSize: 15, color: "#c7cee6", position: "relative" }}>
              🔔
              {alertas.length > 0 && <span style={{ position: "absolute", top: -3, right: -3, minWidth: 17, height: 17, borderRadius: 999, background: "#E24B4A", color: "#fff", fontSize: 10, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px" }}>{alertas.length > 99 ? "99+" : alertas.length}</span>}
            </button>
            {showCampana && (
              <>
                <div onClick={() => setShowCampana(false)} style={{ position: "fixed", inset: 0, zIndex: 60 }} />
                <div style={{ position: "absolute", top: 42, right: 0, width: isMobile ? 290 : 340, maxHeight: 400, overflowY: "auto", background: "#fff", borderRadius: 12, boxShadow: "0 12px 40px rgba(0,0,0,0.25)", zIndex: 61, padding: 6 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, color: "#8E8E93", textTransform: "uppercase", padding: "8px 10px 6px" }}>Requieren tu atención ({alertas.length})</div>
                  {!alertas.length && <div style={{ fontSize: 12.5, color: "#AEAEB2", padding: "10px 10px 14px" }}>Todo al día. Sin alertas pendientes.</div>}
                  {alertas.map(a => (
                    <button key={a.id} onClick={() => { setTab(a.go); setProyOpen(null); setShowCampana(false) }} style={{ display: "flex", gap: 9, alignItems: "flex-start", width: "100%", textAlign: "left", border: "none", background: "transparent", cursor: "pointer", padding: "8px 10px", borderRadius: 9 }} className="pmo-tr">
                      <span style={{ fontSize: 14, lineHeight: "18px" }}>{a.ic}</span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: "block", fontSize: 12.5, fontWeight: 600, color: a.c, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.txt}</span>
                        <span style={{ display: "block", fontSize: 10.5, color: "#AEAEB2" }}>{a.sub}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <button onClick={cambiarApp} title="Cambiar de aplicación" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 1, padding: "6px 10px", borderRadius: 9, background: "#26305a", border: "none", cursor: "pointer", color: "#c7cee6" }}>
            <span style={{ fontSize: 14, lineHeight: 1 }}>⊞</span>
            <span style={{ fontSize: 9, fontWeight: 700 }}>Apps</span>
          </button>
          <button onClick={cerrarSesion} title="Cerrar sesión" style={{ width: 34, height: 34, borderRadius: 9, background: "#3a2036", border: "none", cursor: "pointer", fontSize: 13, color: "#f0a5b5" }}>⏻</button>
        </div>
      </div>}

      {/* MENSAJE */}
      {msg && (
        <div onClick={() => setMsg(null)} style={{ padding: "9px 13px", borderRadius: 9, marginBottom: 10, fontSize: 13, fontWeight: 500, cursor: "pointer", background: msg.t === "error" ? "#fdeaea" : "#e6f6ec", color: msg.t === "error" ? "#A32D2D" : "#1f6e54" }}>
          {msg.t === "error" ? "⚠ " : "✓ "}{msg.x}
        </div>
      )}

      {/* ═══ BUSCADOR GENERAL ═══ */}
      <BuscadorGlobal show={showBuscar} onClose={() => setShowBuscar(false)} isMobile={isMobile}
        proyectos={proyVis} tareas={tareasBusq} temas={temasBusq} reuniones={reuVis} asuntos={asuExt ? asuntosVis : []}
        nombreDe={nombreDe} nombreProy={nombreProy} estadoTema={estadoTema} onIr={irA} />

      {/* ═══ BIENVENIDA · primera vez ═══ */}
      {showOnboard && (
        <>
          <div onClick={() => cerrarOnboard(false)} style={{ position: "fixed", inset: 0, background: "rgba(16,20,40,0.55)", zIndex: 200 }} />
          <div style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: isMobile ? "92%" : 640, background: "#fff", borderRadius: 18, zIndex: 201, padding: isMobile ? 20 : 28, boxShadow: "0 24px 80px rgba(0,0,0,0.35)" }}>
            <div style={{ fontSize: isMobile ? 19 : 22, fontWeight: 800, color: "#1C1C1E", letterSpacing: "-0.01em" }}>Bienvenido a Proyectos 👋</div>
            <div style={{ fontSize: 13, color: "#8E8E93", marginTop: 4, marginBottom: 16 }}>La app donde viven las mesas, los compromisos y las metas de Outlet. Tres cosas para partir:</div>
            {[
              ["🎯", "Mi semana es tu página", "Lo que vence, lo que prometiste y tu agenda. Si trabajas desde ahí, no se te escapa nada."],
              ["🗓", "Las reuniones son series", "Cada comité tiene su acta. Los compromisos quedan con responsable y fecha, y se arrastran solos hasta cumplirse."],
              ["🤖", "El sistema persigue solo", "Correo diario a las 08:00 con lo tuyo; lo estancado escala a la jefatura a las 08:15. Lo que no está registrado no existe."]
            ].map(([ic, t, d]) => (
              <div key={t} style={{ display: "flex", gap: 13, padding: "10px 0", borderTop: "1px solid #f0f1f5" }}>
                <div style={{ width: 40, height: 40, borderRadius: 11, background: "#eef1f8", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 19, flexShrink: 0 }}>{ic}</div>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#1C1C1E" }}>{t}</div>
                  <div style={{ fontSize: 12.5, color: "#5F5E5A", lineHeight: 1.5, marginTop: 2 }}>{d}</div>
                </div>
              </div>
            ))}
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <button onClick={() => cerrarOnboard(true)} style={{ flex: 1, padding: "11px 14px", borderRadius: 10, border: "1px solid #d8dcea", background: "#fff", color: NAVY, fontSize: 13.5, fontWeight: 700, cursor: "pointer" }}>Ver el manual completo</button>
              <button onClick={() => cerrarOnboard(false)} style={{ flex: 1, padding: "11px 14px", borderRadius: 10, border: "none", background: NAVY, color: "#fff", fontSize: 13.5, fontWeight: 700, cursor: "pointer" }}>Empezar →</button>
            </div>
            <div style={{ fontSize: 11, color: "#AEAEB2", marginTop: 10, textAlign: "center" }}>El botón "?" arriba abre esta guía cuando quieras.</div>
          </div>
        </>
      )}

      {/* GUÍA CONTEXTUAL */}
      {!proyOpen && GUIA_TABS[tab] && !guiaOculta[tab] && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, background: "#E6F1FB", border: "1px solid #cfe3f7", borderRadius: 10, padding: "8px 13px", marginBottom: 10 }}>
          <span style={{ fontSize: 14 }}>💡</span>
          <span style={{ flex: 1, fontSize: 12.5, color: "#0C447C", lineHeight: 1.4 }}>{GUIA_TABS[tab]}</span>
          <button onClick={() => { setAyudaSec("flujo"); setShowAyuda(true) }} style={{ border: "none", background: "#0C447C", color: "#fff", borderRadius: 7, padding: "4px 11px", fontSize: 11.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}>Ver manual</button>
          <button onClick={() => ocultarGuia(tab)} title="No mostrar más en esta pestaña" style={{ border: "none", background: "transparent", color: "#7ba7d4", fontSize: 14, cursor: "pointer", fontWeight: 700 }}>✕</button>
        </div>
      )}

      {/* TABS */}
      {!proyOpen && <div style={{ display: "flex", gap: 3, marginBottom: 14, background: "#e6e8f2", borderRadius: 10, padding: 3, overflowX: "auto" }}>
        {TABS.filter(t => (!t.admin || esAdmin) && (!embedded || TABS_EMBEBIDO.has(t.k)) && (t.k !== "equipo" || tieneEquipo)).map(t => (
          <button key={t.k} onClick={() => setTab(t.k)} style={{
            flex: isMobile ? "0 0 auto" : 1, padding: "9px 12px", borderRadius: 8, fontSize: 13, fontWeight: 600,
            border: "none", cursor: "pointer", whiteSpace: "nowrap",
            background: tab === t.k ? "#fff" : "transparent",
            color: tab === t.k ? NAVY : "#7c839a",
            boxShadow: tab === t.k ? "0 1px 3px rgba(0,0,0,0.08)" : "none",
            display: "flex", alignItems: "center", justifyContent: "center", gap: 6
          }}>
            <span>{t.ic}</span><span>{t.l}</span>
            {t.soon && <span style={{ fontSize: 8, fontWeight: 700, color: "#b0b6c8", border: "1px solid #d3d7e3", borderRadius: 6, padding: "1px 4px" }}>PRONTO</span>}
          </button>
        ))}
        {embedded && <button onClick={() => setShowBuscar(true)} title="Buscar (Ctrl+K)" style={{ flex: "0 0 auto", padding: "9px 12px", borderRadius: 8, fontSize: 13, border: "none", cursor: "pointer", background: "transparent", color: "#7c839a" }}>🔍</button>}
      </div>}

      {/* ═══ PANEL ═══ */}
      {/* ═══ OBJETIVOS ═══ */}
      {!proyOpen && tab === "objetivos" && (
        <ObjetivosPanel objetivos={objetivosVis} objStats={objStats} vinculos={objVinculos} alineacion={alineacion}
          mediciones={objMed} nombreDe={nombreDe} isMobile={isMobile} loading={loading} puedeEditar={esGlobal}
          puedeMedir={puedeMedirObj} onAnular={anularMedicion} cuId={cu.id}
          onNueva={() => { setObjEdit(null); setObjForm({ ...OBJ_FORM_VACIO, fecha_inicio: hoy() }); setShowObj(true) }}
          onEditar={o => { setObjEdit(o); setObjForm({ nombre: o.nombre || "", descripcion: o.descripcion || "", indicador: o.indicador || "", unidad: o.unidad || "%", valor_inicial: o.valor_inicial ?? "", valor_meta: o.valor_meta ?? "", fecha_inicio: o.fecha_inicio || "", fecha_meta: o.fecha_meta || "", responsable_id: o.responsable_id || "", area: o.area || "operacion", estado: o.estado || "activo", frecuencia_dias: String(o.frecuencia_dias || 15), fuente_dato: o.fuente_dato || "", alcance: o.alcance || "empresa" }); setShowObj(true) }}
          onMedir={o => { setShowMedir(o); setMedForm({ valor: "", fecha: hoy(), nota: "", evidencia: "" }) }} />
      )}

      {/* ═══ MI SEMANA ═══ */}
      {!proyOpen && tab === "semana" && (
        <MiSemanaPanel
          cu={cu} isMobile={isMobile} loading={loading} grupos={misGrupos} compromisos={misCompromisos}
          entregablesRev={misEntregables} agenda={agenda} agendaTareas={agendaTareas} agendaMsg={agendaMsg} gcalOn={cfgSys.gcal_activo === "true"}
          nombreDe={nombreDe} nombreProy={nombreProy} reuniones={reuniones} avMap={avMap} diasDesde={diasDesde}
          estadoTema={estadoTema} vencidoTema={vencidoTema} diasAbiertoTema={diasAbiertoTema} chkMap={chkMap}
          onCompletar={t => avanceRapido(t, "completada")} onAbrirTarea={abrirEditarTarea}
          onAvanceComp={t => { setSegTema(t); setAvanceTxt("") }} onRevisarEnt={abrirRevision}
          proximas={proximasReu} onAbrirActa={(r, t) => { if (abrirReunionVer(r) && t) enfocarTema(t) }}
          asuntosMios={asuntosVis.filter(a => a.responsable_id === cu.id && a.estado !== "resuelto").map(a => { const r = reuniones.find(x => x.id === a.reunion_id); const raiz = r ? serieDe(r)[0] : null; return { a, s: saludAsunto(a), mesa: raiz ? raiz.titulo : "" } }).sort((x, y) => (ASU_SALUD[x.s.k] || ASU_SALUD.ok).n - (ASU_SALUD[y.s.k] || ASU_SALUD.ok).n)}
          onAbrirAsunto={abrirAsunto} asuntoTit={t => { const a = asuntoDe(t.asunto_id); return a ? a.titulo : "" }}
          onNueva={() => { setRmForm({ titulo: "", resp: "", fecha: "" }); setShowRapidaMia(true) }} />
      )}

      {/* Botón flotante: registrar sin buscar dónde */}
      {!showRapidaMia && (
        <button onClick={() => { setRmForm({ titulo: "", resp: "", fecha: "" }); setShowRapidaMia(true) }} title="Nueva tarea rápida"
          style={{ position: "fixed", right: 18, bottom: embedded ? "calc(84px + env(safe-area-inset-bottom, 0px))" : 18, width: 52, height: 52, borderRadius: 999, background: NAVY, color: "#fff", border: "none", cursor: "pointer", fontSize: 25, lineHeight: "52px", boxShadow: "0 6px 20px rgba(22,33,62,0.4)", zIndex: 90 }}>+</button>
      )}

      {!proyOpen && tab === "panel" && (
        <>
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
            <div style={{ display: "inline-flex", background: "#e6e8f2", borderRadius: 9, padding: 3, gap: 2 }}>
              {[["tarjetas", "📊 Tarjetas"], ["gantt", "📅 Carta Gantt"]].map(([k, l]) => (
                <button key={k} onClick={() => setVistaPanel(k)} style={{ border: "none", cursor: "pointer", borderRadius: 7, padding: "6px 14px", fontSize: 12, fontWeight: 700, background: vistaPanel === k ? "#fff" : "transparent", color: vistaPanel === k ? NAVY : "#7c839a" }}>{l}</button>
              ))}
            </div>
          </div>
          {vistaPanel === "gantt" && (
            <GanttPanel proyectos={proyVis} tareas={tareasVis} ganttProyId={ganttProyId} setGanttProyId={setGanttProyId}
              isMobile={isMobile} nombreDe={nombreDe} onEditarProyecto={abrirEditar} onEditarTarea={abrirEditarTarea} />
          )}
          {vistaPanel === "tarjetas" && (<>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(4,1fr)", gap: 10, marginBottom: 12 }}>
            <KpiCard l="Proyectos activos" v={kpis.activos} sub="aprobados + en curso" c={NAVY} />
            <KpiCard l="En riesgo" v={kpis.riesgo} sub="por su estado o por sus tareas" c="#BA7517" />
            <KpiCard l="Atrasados" v={kpis.atrasados} sub="vencidos sin cerrar" c="#E24B4A" />
            <KpiCard l="Completados" v={kpis.completados} sub="cerrados con éxito" c="#3B6D11" />
          </div>
          {porArea.length > 0 && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16, alignItems: "center" }}>
              <span style={{ fontSize: 11, color: "#8E8E93", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.03em" }}>Vivos por área:</span>
              {porArea.map(a => (
                <Bd key={a.k} c={AREAS[a.k].c} bg={AREAS[a.k].bg}>{AREAS[a.k].l} · {a.n}</Bd>
              ))}
            </div>
          )}
          {misTareas.length > 0 && (
            <>
              <div style={{ fontSize: 13, fontWeight: 600, color: "#3A3A3C", marginBottom: 8 }}>Mis pendientes ({misTareas.length})</div>
              <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden", marginBottom: 16 }}>
                {misTareas.slice(0, 6).map(t => (
                  <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderTop: "1px solid #eceef3" }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: (TESTADOS[t.estado] || {}).dot || "#8E8E93", flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{(t.es_hito ? "◆ " : "") + t.titulo}</div>
                      <div style={{ fontSize: 11, color: "#AEAEB2" }}>{(t.proyecto_id ? nombreProy(t.proyecto_id) : (t.tema_id ? "🗓 Compromiso de acta" : "—")) + " · vence " + fFecha(t.fecha_vencimiento)}</div>
                    </div>
                    {t.fecha_vencimiento && <a href={linkCalendar({ titulo: "Tarea: " + t.titulo, fecha: t.fecha_vencimiento, detalles: "Proyecto: " + nombreProy(t.proyecto_id) + "\nGenerado desde ERP Proyectos - Outlet de Puertas SpA" })} target="_blank" rel="noreferrer" title="Agregar a Google Calendar" style={{ fontSize: 14, textDecoration: "none", flexShrink: 0 }}>📆</a>}
                    <Bt v="suc" sm onClick={() => avanceRapido(t, "completada")}>✓</Bt>
                    <button onClick={() => abrirEditarTarea(t)} title="Abrir" style={{ width: 28, height: 28, borderRadius: 7, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 13, color: NAVY, flexShrink: 0 }}>✎</button>
                  </div>
                ))}
              </div>
            </>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: "#3A3A3C" }}>Últimos proyectos</span>
            <span style={{ fontSize: 12, color: "#8E8E93" }}>{proyectos.length} en total · clic para abrir el expediente</span>
          </div>
          <TablaProyectos saludMap={saludMap} rows={proyVis.slice(0, 8)} loading={loading} nombreDe={nombreDe} onEditar={puedeEditar ? abrirEditar : null} onAbrir={p => { setProyOpen(p); setSubTab("resumen"); setTareaProyId(p.id) }} isMobile={isMobile} />
          </>)}
        </>
      )}

      {/* ═══ PROYECTOS ═══ */}
      {!proyOpen && tab === "proyectos" && (
        <>
          <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
            <input value={fTexto} onChange={e => setFTexto(e.target.value)} placeholder="Buscar por nombre, objetivo o código..." style={{ ...css.input, flex: "1 1 200px", padding: "8px 12px", fontSize: 13 }} />
            <select value={fArea} onChange={e => setFArea(e.target.value)} style={{ ...selStyle, width: "auto" }}>
              <option value="">Todas las áreas</option>
              {Object.entries(AREAS).map(([k, a]) => <option key={k} value={k}>{a.l}</option>)}
            </select>
            <select value={fEstado} onChange={e => setFEstado(e.target.value)} style={{ ...selStyle, width: "auto" }}>
              <option value="">Todos los estados</option>
              {Object.entries(ESTADOS).map(([k, s]) => <option key={k} value={k}>{s.l}</option>)}
            </select>
            <Bt v="gry" sm ic="📥" onClick={exportar} dis={!filtrados.length}>Excel</Bt>
            {puedeCrear && <Bt v="pri" sm ic="➕" onClick={abrirNuevo}>Nuevo proyecto</Bt>}
          </div>
          <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 6 }}>{filtrados.length} proyecto(s) · click en encabezado para ordenar</div>
          <TablaProyectos saludMap={saludMap} rows={filtrados} loading={loading} nombreDe={nombreDe} onEditar={puedeEditar ? abrirEditar : null} onAbrir={p => { setProyOpen(p); setSubTab("resumen"); setTareaProyId(p.id) }} isMobile={isMobile} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
        </>
      )}

      {/* ═══ REUNIONES ═══ */}
      {!proyOpen && tab === "reuniones" && (
        <>
          <div style={{ display: "flex", gap: 3, background: "#e6e8f2", borderRadius: 9, padding: 3, marginBottom: 12, width: "fit-content" }}>
            {[["actas", "🗓 Actas"], ["compromisos", "🎯 Compromisos"], ...(asuExt ? [["asuntos", "📂 Asuntos"]] : [])].map(([k, l]) => (
              <button key={k} onClick={() => setReuVista(k)} style={{ padding: "7px 14px", borderRadius: 7, fontSize: 13, fontWeight: 600, border: "none", cursor: "pointer", background: reuVista === k ? "#fff" : "transparent", color: reuVista === k ? NAVY : "#7c839a" }}>{l}</button>
            ))}
          </div>
          {reuVista === "actas" && (
            <ReunionesPanel reuniones={reuVis} temas={temasVis} tareas={tareasVis} nombreDe={nombreDe} nombreProy={nombreProy}
              isMobile={isMobile} loading={loading} puedeCrear={puedeTareas} estadoTema={estadoTema}
              onNueva={() => abrirNuevaReunion()} onAgendar={() => abrirNuevaReunion({ modo: "agendar" })} onAbrir={abrirReunionVer}
              onImportar={() => { setImportFile(null); setImportText(""); setImportSerie(""); setImportErr(""); setShowImport(true) }} />
          )}
          {reuVista === "compromisos" && (
            <CompromisosPanel temas={temasVis} reuniones={reuVis} tareas={tareasVis} usuarios={usuarios}
              nombreDe={nombreDe} nombreProy={nombreProy} isMobile={isMobile}
              estadoTema={estadoTema} vencidoTema={vencidoTema} onMarcar={marcarTema}
              avMap={avMap} diasDesde={diasDesde} onSeguimiento={t => { setSegTema(t); setAvanceTxt("") }}
              onAbrirTarea={t => abrirEditarTarea(t)} onAbrirActa={abrirReunionVer} asuntoDe={asuExt ? asuntoDe : null} />
          )}
          {reuVista === "asuntos" && asuExt && (
            <AsuntosPanel filas={asuntosVis.map(a => { const r = reuniones.find(x => x.id === a.reunion_id); const raiz = r ? serieDe(r)[0] : null; return { a, s: saludAsunto(a), mesa: raiz ? raiz.titulo : "—" } })}
              nombreDe={nombreDe} nombreProy={nombreProy} isMobile={isMobile} loading={loading} estadoTema={estadoTema} onAbrir={abrirAsunto} />
          )}
        </>
      )}

      {/* ═══ MI EQUIPO (supervisión de jefaturas, solo lectura) ═══ */}
      {!proyOpen && tab === "equipo" && tieneEquipo && (
        <EquipoPanel cuId={cu.id} subs={misSubordinados} usuarios={usuarios} tareas={tareas} temas={reunionTemas}
          estadoTema={estadoTema} avMap={avMap} nombreDe={nombreDe} nombreProy={nombreProy} isMobile={isMobile} loading={loading} />
      )}

      {/* ═══ RUTINAS (tareas programadas) ═══ */}
      {!proyOpen && tab === "rutinas" && (
        <RutinasPanel cu={cu} usuarios={usuarios} nombreDe={nombreDe} esGlobal={esGlobal} puedeAsignar={puedeTareas || esAdmin}
          areaDefault={area} isMobile={isMobile} setMsg={setMsg} onGenerado={cargar} />
      )}

      {/* ═══ ORGANIGRAMA ═══ */}
      {!proyOpen && tab === "organigrama" && esAdmin && (
        <OrganigramaEditor
          usuarios={usuarios} orgEdit={orgEdit} setOrgEdit={setOrgEdit} orgBase={orgBase}
          orgFiltro={orgFiltro} setOrgFiltro={setOrgFiltro} orgDirty={orgDirty} orgSaving={orgSaving}
          onGuardar={guardarOrganigrama} nombreDe={nombreDe} isMobile={isMobile}
        />
      )}

      {/* ═══ INFORMES (globales) ═══ */}
      {!proyOpen && tab === "informes" && (
        <>
          {esGlobal && (
            <SaludPanel temas={reunionTemas} tareas={tareas} reuniones={reuniones} proyectos={proyectos} objetivos={objetivos}
              temaAvances={temaAvances} usuarios={usuarios} estadoTema={estadoTema} nombreDe={nombreDe} isMobile={isMobile} />
          )}
          <InformesPanel tareas={tareasVis} proyectos={proyVis} nombreDe={nombreDe} isMobile={isMobile} />
          {esGlobal && (
            <div style={{ marginTop: 22, paddingTop: 16, borderTop: "1px solid #eceef3" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#1C1C1E" }}>🗑 Auditoría de eliminaciones</div>
                  <div style={{ fontSize: 12, color: "#8E8E93" }}>Todo lo que se borró del sistema: qué era, de quién, quién lo borró y por qué.</div>
                </div>
                <Bt v="gry" sm onClick={cargarElimLog}>Abrir bitácora</Bt>
              </div>
            </div>
          )}
        </>
      )}

      {/* ═══ WORKSPACE DE PROYECTO ═══ */}
      {proyOpen && (
        <ProyectoDetalle
          p={proyOpen} subTab={subTab} setSubTab={setSubTab} onBack={() => setProyOpen(null)}
          tareas={tareas} entregables={entregables} chkMap={chkMap} misTareas={misTareas}
          nombreDe={nombreDe} nombreProy={nombreProy} isMobile={isMobile} loading={loading}
          puedeTareas={puedeTareas} puedeSubirEnt={puedeSubirEnt} puedeAprobarEnt={puedeAprobarEnt}
          onEditarProyecto={puedeEditar ? abrirEditar : null}
          onNuevaTarea={abrirNuevaTarea} onEditarTarea={abrirEditarTarea} onAvance={avanceRapido}
          onRapida={() => setShowRapida(true)}
          onNuevoEnt={() => { setEntForm({ ...ENT_FORM_VACIO, proyecto_id: proyOpen.id }); setShowEnt(true) }}
          onEntregar={abrirEntrega} onRevisar={abrirRevision}
          fEstadoEnt={entEstadoFiltro} setFEstadoEnt={setEntEstadoFiltro}
          salud={saludMap[proyOpen.id]} reusP={reuProy.reus} temasP={reuProy.temas}
          asuP={asuExt ? asuntosVis.filter(a => a.proyecto_id === proyOpen.id).map(a => ({ a, s: saludAsunto(a) })).sort((x, y) => (ASU_SALUD[x.s.k] || ASU_SALUD.ok).n - (ASU_SALUD[y.s.k] || ASU_SALUD.ok).n) : []}
          onAbrirAsunto={abrirAsunto}
          estadoTema={estadoTema} vencidoTema={vencidoTema}
          onAbrirActa={(r, t) => { if (abrirReunionVer(r) && t) enfocarTema(t) }}
          onNuevaReunion={puedeTareas ? (modo => abrirNuevaReunion({ modo, proyecto_id: proyOpen.id })) : null}
          onCambiarEstado={puedeEditar ? cambiarEstadoProyecto : null}
          onInforme={exportarInformeProyectoPDF}
          onCopiarLink={pr => copiarEnlace(linkProyecto(pr.id), "el proyecto")}
          onComentar={comentarProyecto}
        />
      )}

      {/* ═══ FORMULARIO ═══ */}
      <Sheet show={showForm} onClose={() => cerrarForm("proy", form, () => setShowForm(false))} title={editando ? ((editando.codigo || "") + " · Editar proyecto") : "Nuevo proyecto"}>
        <Fl l="Nombre del proyecto" req>
          <input value={form.nombre} onChange={e => setForm(f => ({ ...f, nombre: e.target.value }))} placeholder="Ej: Apertura sucursal Maipú" style={css.input} autoFocus />
        </Fl>
        <Fl l="Objetivo">
          <textarea value={form.objetivo} onChange={e => setForm(f => ({ ...f, objetivo: e.target.value }))} placeholder="¿Qué se busca lograr?" rows={2} style={{ ...css.input, resize: "vertical" }} />
        </Fl>
        <Fl l="Meta de empresa a la que aporta">
          <select value={form.objetivo_id} onChange={e => setForm(f => ({ ...f, objetivo_id: e.target.value }))} style={css.select}>
            <option value="">— Sin meta asociada (torbellino) —</option>
            {objetivos.filter(o => o.estado === "activo").map(o => <option key={o.id} value={o.id}>{o.nombre}</option>)}
          </select>
        </Fl>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Área">
            <select value={form.area} onChange={e => setForm(f => ({ ...f, area: e.target.value }))} style={css.select}>
              {Object.entries(AREAS).map(([k, a]) => <option key={k} value={k}>{a.l}</option>)}
            </select>
          </Fl>
          <Fl l="Sucursal">
            <select value={form.sucursal_id} onChange={e => setForm(f => ({ ...f, sucursal_id: e.target.value }))} style={css.select}>
              {SUCURSALES.map(s => <option key={s.id} value={s.id}>{s.l}</option>)}
            </select>
          </Fl>
          <Fl l="Patrocinador">
            <select value={form.patrocinador_id} onChange={e => setForm(f => ({ ...f, patrocinador_id: e.target.value }))} style={css.select}>
              <option value="">— Sin asignar —</option>
              {usuarios.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
            </select>
          </Fl>
          <Fl l="Responsable">
            <select value={form.responsable_id} onChange={e => setForm(f => ({ ...f, responsable_id: e.target.value }))} style={css.select}>
              <option value="">— Sin asignar —</option>
              {usuarios.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
            </select>
          </Fl>
          <Fl l="Prioridad">
            <select value={form.prioridad} onChange={e => setForm(f => ({ ...f, prioridad: e.target.value }))} style={css.select}>
              {Object.entries(PRIORIDADES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Fl>
          <Fl l="Estado">
            <select value={form.estado} onChange={e => setForm(f => ({ ...f, estado: e.target.value }))} style={css.select}>
              {Object.entries(ESTADOS).map(([k, s]) => <option key={k} value={k}>{s.l}</option>)}
            </select>
          </Fl>
          <Fl l="Fecha inicio">
            <input type="date" value={form.fecha_inicio} onChange={e => setForm(f => ({ ...f, fecha_inicio: e.target.value }))} style={css.input} />
          </Fl>
          <Fl l="Fecha objetivo término">
            <input type="date" value={form.fecha_fin_obj} onChange={e => setForm(f => ({ ...f, fecha_fin_obj: e.target.value }))} style={css.input} />
          </Fl>
        </div>
        {form.estado === "completado"
          ? <div style={{ fontSize: 12, color: "#3B6D11", background: "#eef7e6", borderRadius: 8, padding: "8px 12px", marginBottom: 14 }}>✓ Al guardar como Completado, el avance queda en 100% y se registra la fecha de cierre.</div>
          : <Fl l={"Avance: " + form.avance_pct + "%"}>
              <input type="range" min="0" max="100" step="5" value={form.avance_pct} onChange={e => setForm(f => ({ ...f, avance_pct: e.target.value }))} style={{ width: "100%" }} />
            </Fl>
        }
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <Bt v="gry" full onClick={() => setShowForm(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={!form.nombre.trim() || guardando} onClick={guardar}>
            {guardando ? "Guardando..." : (editando ? "Guardar cambios" : "Crear proyecto")}
          </Bt>
        </div>

        {/* Historial (solo en edición) */}
        {editando && (
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#3A3A3C", marginBottom: 8 }}>Historial</div>
            {bitLoading && <div style={{ fontSize: 12, color: "#8E8E93" }}>Cargando historial...</div>}
            {!bitLoading && !bitacora.length && <div style={{ fontSize: 12, color: "#AEAEB2" }}>Sin registros aún.</div>}
            {!bitLoading && bitacora.map(b => (
              <div key={b.id} style={{ display: "flex", gap: 8, padding: "7px 0", borderTop: "1px solid #f0f1f5", alignItems: "flex-start" }}>
                <span style={{ fontSize: 13, lineHeight: "18px" }}>{BIT_IC[b.tipo] || "•"}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, color: "#3A3A3C" }}>{b.contenido}</div>
                  <div style={{ fontSize: 10, color: "#AEAEB2", marginTop: 1 }}>{fFechaHora(b.created_at)} · {nombreDe(b.autor_id)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Sheet>

      {/* ═══ FORMULARIO TAREA ═══ */}
      <Sheet show={showTarea} onClose={() => cerrarForm("tarea", [tareaForm, comentario], () => setShowTarea(false))} title={editandoTarea ? "Editar tarea" : (tareaCtx.tarea_padre_id ? "Nueva subtarea" : "Nueva tarea")}>
        <Fl l="Título de la tarea" req>
          <input value={tareaForm.titulo} onChange={e => setTareaForm(f => ({ ...f, titulo: e.target.value }))} placeholder="Ej: Definir layout de la tienda" style={css.input} autoFocus />
        </Fl>
        <Fl l="Descripción">
          <textarea value={tareaForm.descripcion} onChange={e => setTareaForm(f => ({ ...f, descripcion: e.target.value }))} rows={2} style={{ ...css.input, resize: "vertical" }} />
        </Fl>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Derivar a (responsable)">
            <select value={tareaForm.responsable_id} onChange={e => setTareaForm(f => ({ ...f, responsable_id: e.target.value }))} style={css.select}>
              <option value="">— Sin asignar —</option>
              {usuariosDerivables.map(u => <option key={u.id} value={u.id}>{(u.nombre || u.correo) + (u.id === cu.id ? " (yo)" : "")}</option>)}
            </select>
          </Fl>
          <Fl l="Prioridad">
            <select value={tareaForm.prioridad} onChange={e => setTareaForm(f => ({ ...f, prioridad: e.target.value }))} style={css.select}>
              {Object.entries(PRIORIDADES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Fl>
          <Fl l="Fecha inicio">
            <input type="date" value={tareaForm.fecha_inicio} onChange={e => setTareaForm(f => ({ ...f, fecha_inicio: e.target.value }))} style={css.input} />
          </Fl>
          <Fl l="Fecha vencimiento">
            <input type="date" value={tareaForm.fecha_vencimiento} onChange={e => setTareaForm(f => ({ ...f, fecha_vencimiento: e.target.value }))} style={css.input} />
          </Fl>
          <Fl l="Estado">
            <select value={tareaForm.estado} onChange={e => setTareaForm(f => ({ ...f, estado: e.target.value }))} style={css.select}>
              {Object.entries(TESTADOS).map(([k, es]) => <option key={k} value={k}>{es.l}</option>)}
            </select>
          </Fl>
          {(editandoTarea && chkDe(editandoTarea.id).length > 0) ? (
            <Fl l={"Avance (automático por checklist): " + (chkMap[editandoTarea.id] ? Math.round(100 * chkMap[editandoTarea.id].done / chkMap[editandoTarea.id].tot) : 0) + "%"}>
              <div style={{ height: 8, borderRadius: 999, background: "#eceef3", overflow: "hidden", marginTop: 6 }}>
                <div style={{ width: (chkMap[editandoTarea.id] ? Math.round(100 * chkMap[editandoTarea.id].done / chkMap[editandoTarea.id].tot) : 0) + "%", height: "100%", background: NAVY }} />
              </div>
            </Fl>
          ) : (
            <Fl l={"Avance: " + tareaForm.avance_pct + "%"}>
              <input type="range" min="0" max="100" step="5" value={tareaForm.avance_pct} disabled={tareaForm.estado === "completada"} onChange={e => setTareaForm(f => ({ ...f, avance_pct: e.target.value }))} style={{ width: "100%" }} />
            </Fl>
          )}
        </div>
        <div style={{ display: "flex", gap: 16, margin: "2px 0 14px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "#3A3A3C", cursor: "pointer" }}>
            <input type="checkbox" checked={tareaForm.requiere_entregable} onChange={e => setTareaForm(f => ({ ...f, requiere_entregable: e.target.checked }))} /> Requiere entregable
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "#3A3A3C", cursor: "pointer" }}>
            <input type="checkbox" checked={tareaForm.es_hito} onChange={e => setTareaForm(f => ({ ...f, es_hito: e.target.checked }))} /> Es hito
          </label>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Bt v="gry" full onClick={() => setShowTarea(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={!tareaForm.titulo.trim() || guardandoTarea} onClick={guardarTarea}>{guardandoTarea ? "Guardando..." : (editandoTarea ? "Guardar" : "Crear tarea")}</Bt>
        </div>
        {editandoTarea && editandoTarea.responsable_id && editandoTarea.responsable_id !== cu.id && (
          <button onClick={() => enviarAsignacion(editandoTarea)} disabled={envioBusy}
            style={{ width: "100%", marginTop: 10, padding: "11px 14px", borderRadius: 10, border: "none", background: envioBusy ? "#9fb4d4" : NAVY, color: "#fff", fontSize: 13.5, fontWeight: 700, cursor: envioBusy ? "wait" : "pointer" }}>
            {envioBusy ? "Enviando..." : "📧 Avisar y agendar a " + (nombreDe(editandoTarea.responsable_id) || "").split(" ")[0]}
          </button>
        )}
        {editandoTarea && editandoTarea.responsable_id && editandoTarea.responsable_id !== cu.id && (
          <div style={{ fontSize: 11, color: "#8E8E93", marginTop: 6, lineHeight: 1.45 }}>
            Envía el correo con el enlace directo a esta tarea, deja copia en tu bandeja y la agenda en el calendario del responsable{editandoTarea.fecha_vencimiento ? "" : " (define una fecha para que se agende)"}.
          </div>
        )}
        {editandoTarea && puedeEliminarTarea(editandoTarea) && (
          <button onClick={() => { setElimTarea(editandoTarea); setElimTareaMotivo("") }}
            style={{ width: "100%", marginTop: 10, padding: "9px 14px", borderRadius: 10, border: "1px solid #f3d0d0", background: "#FDEAEA", color: "#A32D2D", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
            🗑 Eliminar esta tarea{tareas.filter(x => x.tarea_padre_id === editandoTarea.id).length > 0 ? " y sus subtareas" : ""}
          </button>
        )}
        {editandoTarea && (editandoTarea.fecha_vencimiento || editandoTarea.fecha_inicio) && (
          <a href={linkCalendar({ titulo: "Tarea: " + editandoTarea.titulo, fecha: editandoTarea.fecha_vencimiento || editandoTarea.fecha_inicio, detalles: "Proyecto: " + nombreProy(editandoTarea.proyecto_id) + "\nGenerado desde ERP Proyectos - Outlet de Puertas SpA", correo: (usuarios.find(x => x.id === editandoTarea.responsable_id) || {}).correo })}
            target="_blank" rel="noreferrer" style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 12, fontSize: 13, color: "#185FA5", fontWeight: 600, textDecoration: "none" }}>📆 Agregar a Google Calendar</a>
        )}

        {/* Checklist de cumplimiento (solo en edición) */}
        {editandoTarea && (
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#3A3A3C", marginBottom: 4 }}>
              Checklist de cumplimiento
              {chkMap[editandoTarea.id] && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: chkMap[editandoTarea.id].done === chkMap[editandoTarea.id].tot ? "#3B6D11" : "#854F0B" }}>✔ {chkMap[editandoTarea.id].done}/{chkMap[editandoTarea.id].tot}</span>}
            </div>
            <div style={{ fontSize: 11, color: "#AEAEB2", marginBottom: 8 }}>Cada ítem admite evidencia adjunta. Con checklist, el avance de la tarea se calcula solo.</div>
            {chkDe(editandoTarea.id).map(item => (
              <div key={item.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: "7px 0", borderTop: "1px solid #f0f1f5" }}>
                <input type="checkbox" checked={!!item.hecho} disabled={chkBusy} onChange={() => toggleChkItem(item)} style={{ marginTop: 2, cursor: "pointer" }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, color: item.hecho ? "#AEAEB2" : "#1C1C1E", textDecoration: item.hecho ? "line-through" : "none" }}>{item.texto}</div>
                  {item.hecho && <div style={{ fontSize: 10, color: "#AEAEB2" }}>✓ {nombreDe(item.hecho_por)} · {fFecha(item.fecha_hecho)}</div>}
                </div>
                {item.evidencia_url && <a href={item.evidencia_url} target="_blank" rel="noreferrer" title="Ver evidencia" style={{ fontSize: 14, textDecoration: "none", flexShrink: 0 }}>🔗</a>}
                <label title="Adjuntar evidencia" style={{ fontSize: 14, cursor: "pointer", flexShrink: 0 }}>
                  📎<input type="file" style={{ display: "none" }} disabled={chkBusy} onChange={e => { const f = e.target.files?.[0]; if (f) evidenciaChkItem(item, f); e.target.value = "" }} />
                </label>
                <button onClick={() => eliminarChkItem(item)} disabled={chkBusy} title="Eliminar ítem" style={{ width: 22, height: 22, borderRadius: 6, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 11, color: "#A32D2D", flexShrink: 0 }}>✕</button>
              </div>
            ))}
            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <input value={chkNuevo} onChange={e => setChkNuevo(e.target.value)} onKeyDown={e => { if (e.key === "Enter") agregarChkItem() }} placeholder="Nuevo ítem de cumplimiento..." style={{ ...css.input, padding: "8px 12px", fontSize: 13 }} />
              <Bt v="pri" sm dis={!chkNuevo.trim() || chkBusy} onClick={agregarChkItem}>{chkBusy ? "..." : "Agregar"}</Bt>
            </div>
          </div>
        )}

        {/* Historial y comentarios (solo en edición) */}
        {editandoTarea && (
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#3A3A3C", marginBottom: 8 }}>Historial y comentarios</div>
            <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
              <input value={comentario} onChange={e => setComentario(e.target.value)} onKeyDown={e => { if (e.key === "Enter") agregarComentario() }} placeholder="Escribe un comentario..." style={{ ...css.input, padding: "8px 12px", fontSize: 13 }} />
              <Bt v="pri" sm dis={!comentario.trim() || comentando} onClick={agregarComentario}>{comentando ? "..." : "Comentar"}</Bt>
            </div>
            {tareaBitLoading && <div style={{ fontSize: 12, color: "#8E8E93" }}>Cargando historial...</div>}
            {!tareaBitLoading && !tareaBitacora.length && <div style={{ fontSize: 12, color: "#AEAEB2" }}>Sin registros aún.</div>}
            {!tareaBitLoading && tareaBitacora.map(b => (
              <div key={b.id} style={{ display: "flex", gap: 8, padding: "7px 0", borderTop: "1px solid #f0f1f5", alignItems: "flex-start" }}>
                <span style={{ fontSize: 13, lineHeight: "18px" }}>{BIT_IC[b.tipo] || "•"}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, color: "#3A3A3C" }}>{b.contenido}</div>
                  <div style={{ fontSize: 10, color: "#AEAEB2", marginTop: 1 }}>{fFechaHora(b.created_at)} · {nombreDe(b.autor_id)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Sheet>

      {/* ═══ CARGA RÁPIDA ═══ */}
      <Sheet show={showRapida} onClose={() => cerrarForm("rap", rapidaText, () => setShowRapida(false))} title="Carga rápida de tareas">
        <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 10, lineHeight: 1.5 }}>
          Escribe un plan completo: <strong>una tarea por línea</strong>. Todas se crean en el proyecto seleccionado, derivadas al responsable que elijas.
        </div>
        <Fl l="Tareas (una por línea)" req>
          <textarea value={rapidaText} onChange={e => setRapidaText(e.target.value)} rows={7} placeholder={"Definir layout de tienda\nCotizar racks y mobiliario\nContratar personal de sala\nHabilitar sistemas TI"} style={{ ...css.input, resize: "vertical", fontFamily: "inherit" }} />
        </Fl>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Derivar todas a">
            <select value={rapidaResp} onChange={e => setRapidaResp(e.target.value)} style={css.select}>
              <option value="">— Sin asignar —</option>
              {usuariosDerivables.map(u => <option key={u.id} value={u.id}>{(u.nombre || u.correo) + (u.id === cu.id ? " (yo)" : "")}</option>)}
            </select>
          </Fl>
          <Fl l="Vencimiento común (opcional)">
            <input type="date" value={rapidaVence} onChange={e => setRapidaVence(e.target.value)} style={css.input} />
          </Fl>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <Bt v="gry" full onClick={() => setShowRapida(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={!rapidaText.trim() || rapidaSaving} onClick={guardarRapida}>{rapidaSaving ? "Creando..." : "Crear tareas"}</Bt>
        </div>
      </Sheet>

      {/* ═══ REUNIÓN / ACTA ═══ */}
      <FullSheet show={showReunion} onClose={cerrarReunion} title={reunionSel ? "Acta: " + (reunionSel.titulo || "") : (reunionForm.tipo === "directorio" ? "Nueva acta de directorio" : "Nueva reunión")}>
        {reunionSel && (
          <div style={{ background: "linear-gradient(135deg,#1a1a2e,#16213e)", borderRadius: 14, padding: "16px 20px", marginBottom: 14, color: "#eef1f8" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
              <div style={{ flex: 1, minWidth: 260 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.08em", background: reunionSel.tipo === "directorio" ? "#3C3489" : "#26305a", borderRadius: 6, padding: "3px 8px" }}>{(RTIPOS[reunionSel.tipo] || "Operativa").toUpperCase()}</span>
                  <span style={{ fontSize: 11, color: "#9aa3bd" }}>Sesión {serieSel.findIndex(x => x.id === reunionSel.id) + 1} de {serieSel.length}</span>
                  {estadoReu(reunionSel) === "programada" && <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.06em", background: reunionSel.fecha < hoy() ? "#f2707a" : "#f0b25a", color: "#16213e", borderRadius: 6, padding: "3px 8px" }}>{reunionSel.fecha < hoy() ? "AGENDADA · SIN INICIAR" : "AGENDADA"}</span>}
                </div>
                <div style={{ fontSize: 21, fontWeight: 800, letterSpacing: "-0.01em", margin: "6px 0 3px" }}>{reunionSel.titulo}</div>
                <div style={{ fontSize: 12, color: "#9aa3bd" }}>📅 {fFecha(reunionSel.fecha)}{reunionSel.hora ? " · " + reunionSel.hora : ""}{reunionSel.lugar ? " · " + reunionSel.lugar : ""} · {estadoReu(reunionSel) === "programada" ? (Array.isArray(reunionSel.asistentes) ? reunionSel.asistentes.length : 0) + " convocados" : presentesDe(reunionSel).length + " asistentes"} · convoca {nombreDe(reunionSel.convocante_id)}</div>
                {!editHead && reunionForm.resumen && <div style={{ fontSize: 12, color: "#c7cee6", marginTop: 6, lineHeight: 1.5, maxWidth: 760 }}>{reunionForm.resumen}</div>}
                {(() => {
                  const cod = (serieSel[0] || {}).comite_codigo || reunionSel.comite_codigo
                  const c = cod && comites.find(x => x.codigo === cod)
                  if (!c) return null
                  const DS = ["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]
                  const integ = Array.isArray(c.integrantes) ? c.integrantes.filter(Boolean) : []
                  const constituido = integ.length >= 3 && c.dia_semana
                  return (
                    <div style={{ marginTop: 8, fontSize: 11.5, color: "#c7cee6", background: "rgba(255,255,255,0.06)", borderRadius: 8, padding: "7px 11px", maxWidth: 760, lineHeight: 1.5 }}>
                      🏛 <b style={{ color: "#eef1f8" }}>Reglamento {c.codigo} · {c.nombre}</b>{c.proposito ? " — " + c.proposito : ""}
                      <div style={{ color: constituido ? "#c7cee6" : "#f0b25a" }}>
                        {constituido
                          ? "Sesiona " + String(c.periodicidad || "").toLowerCase() + " · " + (DS[c.dia_semana] || "") + " " + String(c.hora_inicio || "").slice(0, 5) + (c.lugar ? " · " + c.lugar : "") + " · " + integ.length + " integrantes · quórum " + (c.quorum_min ?? "—") + (c.secretario ? " · secretaría: " + c.secretario : "")
                          : "⚠ Comité sin constituir: falta definir integrantes, día y hora en Procesos → Comités → \"Constituirlos ahora\"."}
                      </div>
                    </div>
                  )
                })()}
              </div>
              <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
                <div style={{ textAlign: "center" }}>
                  <div style={{ fontSize: 32, fontWeight: 800, lineHeight: 1, color: serieStats.tasa === null ? "#9aa3bd" : serieStats.tasa >= 80 ? "#7ed957" : serieStats.tasa >= 50 ? "#f0b25a" : "#f2707a" }}>{serieStats.tasa === null ? "—" : serieStats.tasa + "%"}</div>
                  <div style={{ fontSize: 10, color: "#9aa3bd", marginTop: 3, textTransform: "uppercase", letterSpacing: "0.05em" }}>Cumplimiento serie</div>
                </div>
                <div style={{ fontSize: 12, color: "#c7cee6", lineHeight: 1.8 }}>
                  <div>🎯 {serieStats.tot} compromisos · ✔ {serieStats.cum} cumplidos</div>
                  <div>{serieStats.ven ? "⚠ " + serieStats.ven + " vencidos" : "sin vencidos"} · {serieStats.qui ? "🔕 " + serieStats.qui + " sin movimiento" : "sin puntos estancados"}</div>
                </div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 6, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
              {serieSel.map((sx, i) => (esGlobal || reuVisIds.has(sx.id)) ? (
                <button key={sx.id} onClick={() => abrirReunionVer(sx)} style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: sx.id === reunionSel.id ? "#fff" : "#26305a", color: sx.id === reunionSel.id ? "#16213e" : "#c7cee6" }}>{estadoReu(sx) === "programada" ? "📅 " : ""}Sesión {i + 1} · {fFecha(sx.fecha)}</button>
              ) : null)}
              <button onClick={cargarElimLog} title="Ver puntos eliminados de la serie" style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#26305a", color: "#c7cee6" }}>🗑 Eliminados</button>
              {estadoReu(reunionSel) !== "programada" && <button onClick={() => setModoReunion(v => !v)} style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: modoReunion ? "#7ed957" : "#26305a", color: modoReunion ? "#16213e" : "#c7cee6" }}>{modoReunion ? "■ Salir del modo reunión" : "▶ Modo reunión"}</button>}
              {estadoReu(reunionSel) !== "programada" && <button onClick={() => exportarActaPDF(reunionSel)} title="Descargar los acuerdos de esta sesión en PDF" style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#fff", color: "#16213e" }}>📄 PDF de acuerdos</button>}
              {typeof navigator !== "undefined" && navigator.canShare && estadoReu(reunionSel) !== "programada" && (
                <button onClick={() => exportarActaPDF(reunionSel, true)} title="Compartir el PDF por correo, WhatsApp u otra app" style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#26305a", color: "#c7cee6" }}>📤 Compartir</button>
              )}
              {serieSel.length > 0 && serieSel[serieSel.length - 1].id === reunionSel.id && estadoReu(reunionSel) !== "programada" && (
                <button onClick={() => abrirAgendar(reunionSel)} disabled={reuSaving} title="Agendar la próxima sesión (o crearla ahora)" style={{ border: "1px dashed #4a5680", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "transparent", color: "#7ed957" }}>＋ Próxima sesión</button>
              )}
              {estadoReu(reunionSel) === "programada" && (
                <button onClick={() => iniciarSesion(reunionSel)} style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 800, background: "#7ed957", color: "#16213e" }}>▶ Iniciar reunión</button>
              )}
              {estadoReu(reunionSel) === "programada"
                ? <button onClick={() => abrirEnvio("citacion", reunionSel)} title={reunionSel.citacion_enviada_en ? "Enviada " + fFechaHora(reunionSel.citacion_enviada_en) : "Enviar la citación a los convocados"} style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#26305a", color: reunionSel.citacion_enviada_en ? "#7ed957" : "#f0b25a" }}>✉ {reunionSel.citacion_enviada_en ? "Citación enviada ✓" : "Enviar citación"}</button>
                : <button onClick={() => abrirEnvio("acta", reunionSel)} title={reunionSel.acta_enviada_en ? "Enviada " + fFechaHora(reunionSel.acta_enviada_en) : "Enviar el acta por correo a los asistentes"} style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#26305a", color: reunionSel.acta_enviada_en ? "#7ed957" : "#c7cee6" }}>✉ {reunionSel.acta_enviada_en ? "Acta enviada ✓" : "Enviar acta"}</button>}
              <button onClick={() => copiarEnlace(linkReunion(reunionSel.id), "la sesión")} title="Copiar el enlace directo a esta sesión" style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#26305a", color: "#c7cee6" }}>🔗 Enlace</button>
              <button onClick={() => { if (!editHead) setReunionForm(formDeReunion(reunionSel)); setEditHead(v => !v) }} style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#26305a", color: "#c7cee6", marginLeft: "auto" }}>{editHead ? "Cerrar edición ▴" : "✎ Editar datos de la sesión"}</button>
              {puedeArchivarReu(reunionSel) && (
                <button onClick={() => { setArchReu(reunionSel); setArchMotivo("") }} title="Archivar esta sesión (queda en la bitácora)" style={{ border: "none", cursor: "pointer", borderRadius: 8, padding: "5px 11px", fontSize: 11.5, fontWeight: 700, background: "#26305a", color: "#f2a3a9" }}>Archivar sesión</button>
              )}
            </div>
          </div>
        )}
        {reunionSel && !editHead && (reuExt || estadoReu(reunionSel) === "programada") && (() => {
          const prog = estadoReu(reunionSel) === "programada"
          const conv = Array.isArray(reunionSel.asistentes) ? reunionSel.asistentes : []
          const pres = presentesDe(reunionSel)
          const todos = [...new Set([...conv, ...pres])]
          const com = comiteDeSerie(reunionSel)
          const q = com ? Number(com.quorum_min) || 0 : 0
          const minQ = !com || !conv.length || !q ? 0 : q <= 1 ? Math.ceil(q * conv.length) : Math.round(q)
          const nPres = todos.filter(x => pres.includes(x)).length
          const pautaCambio = JSON.stringify(limpiarPauta(pautaEdit)) !== JSON.stringify(limpiarPauta(pautaDe(reunionSel)))
          const editPauta = prog || pautaEditando
          return (
            <div style={{ display: "grid", gridTemplateColumns: isMobile || !reuExt ? "1fr" : "1fr 1.3fr", gap: 12, marginBottom: 14 }}>
              <div style={{ background: "#fff", border: "1px solid #eceef3", borderRadius: 12, padding: "11px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em" }}>{prog ? "Convocados (" + conv.length + ")" : "Asistencia · " + nPres + " de " + todos.length}</span>
                  {!prog && minQ > 0 && <span style={{ fontSize: 11.5, fontWeight: 800, color: nPres >= minQ ? "#27500A" : "#A32D2D" }}>{nPres >= minQ ? "✓ Con quórum" : "✗ Sin quórum"} · mínimo {minQ}</span>}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {todos.map(x => {
                    const on = pres.includes(x)
                    if (prog || !reuExt) return <span key={x} style={{ borderRadius: 999, padding: "3px 10px", fontSize: 12, fontWeight: 600, background: "#f4f5f9", color: "#3A3A3C" }}>{nombreDe(x)}</span>
                    return <button key={x} onClick={() => togglePresente(reunionSel, x)} title={on ? "Marcar ausente" : "Marcar presente"} style={{ border: "none", borderRadius: 999, padding: "3px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer", background: on ? "#E1F5EE" : "#f4f5f9", color: on ? "#27500A" : "#AEAEB2", textDecoration: on ? "none" : "line-through" }}>{on ? "✓ " : ""}{nombreDe(x)}</button>
                  })}
                  {!todos.length && <span style={{ fontSize: 12, color: "#AEAEB2" }}>Sin convocados: agrégalos en "Editar datos de la sesión".</span>}
                </div>
                {!prog && reuExt && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
                    <select value="" onChange={e => { if (e.target.value) agregarAsistente(reunionSel, e.target.value) }} style={{ ...css.select, padding: "4px 8px", fontSize: 11.5, width: "auto" }}>
                      <option value="">＋ Asistió alguien más…</option>
                      {usuarios.filter(u => !todos.includes(u.id)).map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
                    </select>
                    <span style={{ fontSize: 10.5, color: "#AEAEB2" }}>Toca un nombre para marcarlo ausente o presente</span>
                  </div>
                )}
                {prog && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, flexWrap: "wrap" }}>
                    <Bt v="pri" sm onClick={() => iniciarSesion(reunionSel)}>▶ Iniciar reunión</Bt>
                    <Bt v="gry" sm ic="✉" onClick={() => abrirEnvio("citacion", reunionSel)}>{reunionSel.citacion_enviada_en ? "Reenviar citación" : "Enviar citación"}</Bt>
                    <span style={{ fontSize: 11, color: reunionSel.citacion_enviada_en ? "#27500A" : "#854F0B" }}>{reunionSel.citacion_enviada_en ? "✓ Citación enviada " + fFechaHora(reunionSel.citacion_enviada_en) : "Citación sin enviar"}</span>
                  </div>
                )}
              </div>
              {reuExt && (
                <div style={{ background: "#fff", border: "1px solid #eceef3", borderRadius: 12, padding: "11px 14px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em" }}>Pauta{!editPauta && pautaEdit.length ? " · marca lo tratado" : ""}</span>
                    <span style={{ display: "flex", gap: 6 }}>
                      {!prog && <button onClick={() => { if (pautaEditando && pautaCambio && !window.confirm("¿Descartar los cambios de la pauta?")) return; if (pautaEditando) setPautaEdit(pautaDe(reunionSel)); setPautaEditando(v => !v) }} style={{ border: "none", background: "#f4f5f9", borderRadius: 7, padding: "4px 10px", fontSize: 11.5, fontWeight: 700, color: NAVY, cursor: "pointer" }}>{pautaEditando ? "Cancelar" : "✎ Editar"}</button>}
                      {editPauta && pautaCambio && <Bt v="pri" sm onClick={() => guardarPauta(reunionSel, pautaEdit)}>Guardar pauta</Bt>}
                    </span>
                  </div>
                  <PautaEditor items={pautaEdit} setItems={setPautaEdit} usuarios={usuarios} nombreDe={nombreDe}
                    modo={editPauta ? "editar" : "tratar"} onToggle={editPauta ? null : pid => marcarTratado(reunionSel, pid)}
                    compromisosN={temasAbiertos.filter(t => t.responsable_id).length} vencidosN={temasAbiertos.filter(vencidoTema).length} isMobile={isMobile} />
                </div>
              )}
            </div>
          )
        })()}
        {(!reunionSel || editHead) && (<>
        {!reunionSel && (
          <div style={{ display: "flex", gap: 3, background: "#e6e8f2", borderRadius: 10, padding: 3, marginBottom: 14, maxWidth: 520 }}>
            {[["realizada", "📝 Registrar reunión realizada"], ["agendar", "📅 Agendar reunión futura"]].map(([k, l]) => (
              <button key={k} onClick={() => cambiarModoNueva(k)} style={{ flex: 1, border: "none", cursor: "pointer", borderRadius: 8, padding: "8px 10px", fontSize: 12.5, fontWeight: 700, background: reunionForm.modo === k ? "#fff" : "transparent", color: reunionForm.modo === k ? NAVY : "#7c839a", boxShadow: reunionForm.modo === k ? "0 1px 3px rgba(0,0,0,0.08)" : "none" }}>{l}</button>
            ))}
          </div>
        )}
        {!reunionSel && <div style={{ fontSize: 13, fontWeight: 800, color: "#1C1C1E", marginBottom: 8 }}><span style={{ display: "inline-block", width: 20, height: 20, lineHeight: "20px", textAlign: "center", borderRadius: "50%", background: NAVY, color: "#fff", fontSize: 11, marginRight: 7 }}>1</span>La reunión</div>}
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "2.2fr 1fr 0.8fr 1.4fr", gap: 12 }}>
          <Fl l="Título de la reunión" req>
            <input value={reunionForm.titulo} onChange={e => setReunionForm(f => ({ ...f, titulo: e.target.value }))} placeholder="Ej: Comité de apertura Maipú" style={css.input} autoFocus={!reunionSel} />
          </Fl>
          <Fl l="Fecha" req>
            <input type="date" value={reunionForm.fecha} min={!reunionSel && reunionForm.modo === "agendar" ? hoy() : undefined} max={!reunionSel && reunionForm.modo !== "agendar" ? hoy() : undefined} onChange={e => setReunionForm(f => ({ ...f, fecha: e.target.value }))} style={css.input} />
          </Fl>
          <Fl l="Hora">
            <input type="time" value={reunionForm.hora} onChange={e => setReunionForm(f => ({ ...f, hora: e.target.value }))} style={css.input} />
          </Fl>
          <Fl l="Lugar / medio">
            <input value={reunionForm.lugar} onChange={e => setReunionForm(f => ({ ...f, lugar: e.target.value }))} placeholder="Sala, Meet, etc." style={css.input} />
          </Fl>
        </div>
        <Fl l={((!reunionSel && reunionForm.modo === "agendar") || (reunionSel && estadoReu(reunionSel) === "programada") ? "Convocados (" : "Asistentes (") + reunionForm.asistentes.length + ")"}>
          <SelectorAsistentes usuarios={usuarios} sel={reunionForm.asistentes} cuId={cu.id}
            onToggle={toggleAsistente} onSet={ids => setReunionForm(f => ({ ...f, asistentes: ids }))} />
        </Fl>
        {(() => {
          const verMas = reuMas || !!reunionSel || !!reunionForm.resumen || reunionForm.tipo === "directorio"
          return (<>
            {!reunionSel && !reunionForm.resumen && reunionForm.tipo !== "directorio" && (
              <button onClick={() => setReuMas(v => !v)} style={{ border: "none", background: "none", color: NAVY, fontSize: 12.5, fontWeight: 700, cursor: "pointer", padding: 0, marginBottom: 12 }}>{reuMas ? "▾ Ocultar" : "▸ Más datos"} <span style={{ color: "#8E8E93", fontWeight: 500 }}>· tipo, área, proyecto y resumen (opcional)</span></button>
            )}
            {verMas && (<>
              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr 2fr", gap: 12 }}>
                <Fl l="Tipo de reunión">
                  <select value={reunionForm.tipo} onChange={e => setReunionForm(f => ({ ...f, tipo: e.target.value }))} style={css.select}>
                    {Object.entries(RTIPOS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </Fl>
                <Fl l="Área">
                  <select value={reunionForm.area || ""} onChange={e => setReunionForm(f => ({ ...f, area: e.target.value }))} style={css.select}>
                    <option value="">Transversal</option>
                    {Object.entries(AREAS).map(([k, a]) => <option key={k} value={k}>{a.l}</option>)}
                  </select>
                </Fl>
                <Fl l="Proyecto por defecto de los acuerdos">
                  <select value={reunionForm.proyecto_id} onChange={e => setReunionForm(f => ({ ...f, proyecto_id: e.target.value }))} style={css.select}>
                    <option value="">— Sin proyecto —</option>
                    {proyVis.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
                  </select>
                </Fl>
              </div>
              <Fl l="Resumen del acta">
                <textarea value={reunionForm.resumen} onChange={e => setReunionForm(f => ({ ...f, resumen: e.target.value }))} rows={3} placeholder="Síntesis de lo tratado..." style={{ ...css.input, resize: "vertical" }} />
              </Fl>
            </>)}
          </>)
        })()}
        </>)}

        {/* Compromisos de la serie: los abiertos se arrastran entre sesiones */}
        {reunionSel && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
              <span style={{ fontSize: 14.5, fontWeight: 800, color: "#1C1C1E" }}>Seguimiento de compromisos <span style={{ color: "#8E8E93", fontWeight: 600 }}>· {temasAbiertos.length} abiertos en la serie</span>
                <button onClick={() => setVerSenales(v => !v)} style={{ marginLeft: 10, border: "none", background: verSenales ? NAVY : "#eef0f7", color: verSenales ? "#fff" : "#5F5E5A", borderRadius: 999, padding: "2px 11px", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>ℹ ¿Qué significan las señales?</button>
                {asuExt && estadoReu(reunionSel) !== "programada" && <button onClick={nuevoAsuntoCaptura} title="Registrar un gran tema con su bajada por punto" style={{ marginLeft: 6, border: "none", background: "#16213e", color: "#fff", borderRadius: 999, padding: "2px 11px", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>📂 Nuevo asunto</button>}
              </span>
              <span style={{ fontSize: 11, color: "#AEAEB2" }}>Los compromisos abiertos se arrastran automáticamente entre sesiones</span>
            </div>
            {!temasSerie.length && <div style={{ fontSize: 12.5, color: "#AEAEB2", padding: "14px 0" }}>Esta serie aún no tiene compromisos registrados.</div>}
            {verSenales && (
              <div style={{ background: "#fff", border: "1px solid #eceef3", borderRadius: 12, padding: "11px 14px", marginBottom: 12, display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: "6px 20px", fontSize: 12, color: "#3A3A3C", lineHeight: 1.45 }}>
                <span><span style={{ background: "#FDEAEA", color: "#A32D2D", fontWeight: 800, borderRadius: 999, padding: "1px 8px", fontSize: 10.5 }}>vencido hace N d</span> pasó su fecha y sigue abierto — encabeza la reunión.</span>
                <span><span style={{ background: "#A32D2D", color: "#fff", fontWeight: 800, borderRadius: 999, padding: "1px 8px", fontSize: 10.5 }}>🔕 SIN MOVIMIENTO</span> 14+ días sin ningún avance registrado.</span>
                <span><span style={{ background: "#fdf3e6", color: "#854F0B", fontWeight: 800, borderRadius: 999, padding: "1px 8px", fontSize: 10.5 }}>⟳ reprogramado N×</span> el plazo se movió N veces; con 2× vencido, escala solo.</span>
                <span><span style={{ background: "#7A1FA2", color: "#fff", fontWeight: 800, borderRadius: 999, padding: "1px 8px", fontSize: 10.5 }}>⬆ ESCALADO</span> subió a la jefatura por falta de avance; lo cierra quien lo recibió.</span>
                <span><span style={{ color: "#5F5E5A", fontWeight: 700 }}>⏱ N d abierto</span> días desde que el compromiso nació en su reunión de origen.</span>
                <span><span style={{ color: "#0C447C", fontWeight: 800 }}>Permanente</span> estándar de trabajo continuo: no vence ni castiga la tasa.</span>
                <span style={{ gridColumn: "1 / -1" }}><span style={{ background: "#16213e", color: "#fff", fontWeight: 800, borderRadius: 6, padding: "1px 7px", fontSize: 10.5 }}>A</span> <strong>Asunto</strong>: gran tema con dueño, prioridad y fecha objetivo; sus bajadas (A.1, A.2…) se siguen una por una y se cierra con una conclusión cuando todas están cerradas.</span>
                <span style={{ gridColumn: "1 / -1", color: "#8E8E93" }}>Acción principal: <strong>💬 Registrar avance</strong>. El estado se cambia en el selector de la derecha. Reprogramar y eliminar viven en el menú ⋯.</span>
              </div>
            )}
            {modoReunion && (
              <div style={{ position: "sticky", top: 0, zIndex: 5, background: "#16213e", color: "#eef1f8", borderRadius: 10, padding: "8px 14px", marginBottom: 10, display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", fontSize: 12, fontWeight: 700 }}>
                <span>▶ MODO REUNIÓN · orden por urgencia</span>
                <span style={{ color: "#f2707a" }}>⚠ {conteoModo.ven} vencidos</span>
                <span style={{ color: "#f0b25a" }}>🔕 {conteoModo.qui} sin movimiento</span>
                <span style={{ color: "#7ec8f2" }}>📅 {conteoModo.sem} vencen esta semana</span>
                <span style={{ color: "#9aa3bd", fontWeight: 500 }}>Recorre de arriba hacia abajo: avance, nueva fecha o escalamiento por punto.</span>
              </div>
            )}
            {modoReunion && rendicion.length > 0 && (
              <div style={{ background: "#fff", border: "1px solid #eceef3", borderRadius: 12, padding: "12px 14px", marginBottom: 12 }}>
                <div style={{ fontSize: 11.5, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 9 }}>Rendición de cuentas · uno por uno</div>
                {rendicion.map(r => {
                  const tasa = Math.round((r.cum / Math.max(1, r.tot)) * 100)
                  const col = tasa >= 70 ? "#27500A" : tasa >= 40 ? "#854F0B" : "#A32D2D"
                  return (
                    <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", borderTop: "1px solid #f4f5f9", flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: "#1C1C1E", minWidth: 140 }}>{nombreDe(r.id)}</span>
                      <span style={{ fontSize: 12, fontWeight: 800, color: col, minWidth: 92 }}>{r.cum}/{r.tot} cumplidos</span>
                      {r.ven > 0 && <span style={{ fontSize: 11, fontWeight: 700, color: "#A32D2D", background: "#FDEAEA", borderRadius: 999, padding: "1px 9px" }}>⚠ {r.ven} vencido(s)</span>}
                      {r.rep > 0 && <span style={{ fontSize: 11, fontWeight: 700, color: "#854F0B", background: "#fdf3e6", borderRadius: 999, padding: "1px 9px" }}>⟳ {r.rep} reprogramación(es)</span>}
                      {r.qui > 0 && <span style={{ fontSize: 11, fontWeight: 700, color: "#854F0B", background: "#fdf3e6", borderRadius: 999, padding: "1px 9px" }}>🔕 {r.qui} sin movimiento</span>}
                      {r.ven === 0 && r.rep === 0 && r.qui === 0 && <span style={{ fontSize: 11, color: "#27500A", fontWeight: 700 }}>✔ al día</span>}
                    </div>
                  )
                })}
              </div>
            )}
            {!temasAbiertos.length && !cumplidosSerie.length && !fijosSerie.length && !mapaSerie.lista.length && estadoReu(reunionSel) !== "programada" && (
              <div style={{ textAlign: "center", padding: "30px 20px", background: "#fff", borderRadius: 14, border: "1px dashed #d8dcea" }}>
                <div style={{ fontSize: 30, marginBottom: 8 }}>🗒</div>
                <div style={{ fontSize: 14, fontWeight: 800, color: "#3A3A3C" }}>Esta mesa aún no tiene compromisos</div>
                <div style={{ fontSize: 12.5, color: "#8E8E93", marginTop: 5, maxWidth: 460, margin: "5px auto 0", lineHeight: 1.55 }}>
                  Escríbelos abajo, en <strong>"Agregar acuerdos a esta sesión"</strong>, con responsable y fecha. En la próxima sesión llegarán arrastrados automáticamente, y la reunión se conduce con <strong>▶ Modo Reunión</strong>.
                </div>
              </div>
            )}
            {asuAbiertosVista.length > 0 && (
              <div style={{ display: "flex", alignItems: "baseline", gap: 8, margin: "6px 0 8px", flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.04em" }}>📂 Asuntos en seguimiento · {asuAbiertosVista.length}</span>
                <span style={{ fontSize: 11, color: "#AEAEB2" }}>cada asunto con su bajada por punto{modoReunion ? " · ordenados por urgencia" : ""}</span>
              </div>
            )}
            {asuAbiertosVista.map(a => tarjetaAsunto(a, mapaSerie.letra[a.id]))}
            {asuAbiertosVista.length > 0 && temasVistaSueltos.length > 0 && (
              <div style={{ fontSize: 12, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.04em", margin: "14px 0 8px" }}>🎯 Compromisos sueltos · {temasVistaSueltos.length}</div>
            )}
            {temasVistaSueltos.map((t, idx) => tarjetaTema(t, String(idx + 1)))}
            {fijosSueltos.length > 0 && (
              <div style={{ marginTop: 8, marginBottom: 4 }}>
                <button onClick={() => setFijosOpen(v => !v)} style={{ border: "none", background: "#EAF2FB", color: "#185FA5", borderRadius: 8, padding: "6px 13px", fontSize: 12, fontWeight: 800, cursor: "pointer" }}>✅ Decisiones y estándares de la serie ({fijosSueltos.length}) {fijosOpen ? "▴" : "▾"}</button>
                {fijosOpen && fijosSueltos.map(t => {
                  const org = reuniones.find(x => x.id === t.reunion_id)
                  const tp = TEMA_TIPOS[tipoTema({ estado: estadoTema(t) })]
                  return (
                    <div key={t.id} id={"tema-" + t.id} style={{ border: "1px solid #e3e9f3", borderLeft: "3px solid " + tp.c, background: "#fbfcfe", borderRadius: 10, padding: "8px 12px", marginTop: 6 }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                        <span style={{ fontSize: 10, fontWeight: 800, color: tp.c, background: tp.bg, borderRadius: 6, padding: "2px 8px", marginTop: 1 }}>{tp.l.toUpperCase()}</span>
                        <div style={{ flex: 1, minWidth: 220 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: "#1C1C1E" }}>{t.tema || t.acuerdo}</div>
                          {t.tema && t.acuerdo && <div style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "pre-wrap", marginTop: 2, lineHeight: 1.45 }}>{t.acuerdo}</div>}
                          <div style={{ fontSize: 11, color: "#8E8E93", marginTop: 3 }}>sesión {fFecha(org?.fecha)}{t.responsable_id ? " · 👤 " + nombreDe(t.responsable_id) : ""}</div>
                        </div>
                        {puedeEliminarTema(t) && <button onClick={() => abrirEditarTema(t)} style={{ border: "none", background: "#f4f5f9", borderRadius: 6, padding: "3px 9px", fontSize: 11, color: NAVY, cursor: "pointer", fontWeight: 700 }}>✎ Editar</button>}
                        {!t.tarea_id && (
                          <select value={t.estado || "aprobada"} onChange={e => marcarTema(t, e.target.value)} title="Cambiar tipo o reabrir como compromiso" style={{ ...css.select, padding: "3px 8px", fontSize: 11.5, width: "auto", fontWeight: 600, color: tp.c }}>
                            {Object.entries(TEMA_ESTADOS).map(([k, x]) => <option key={k} value={k}>{x.l}</option>)}
                          </select>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {cumplidosSueltos.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <button onClick={() => setCumplidosOpen(v => !v)} style={{ border: "none", background: "#eef7ea", color: "#27500A", borderRadius: 8, padding: "6px 13px", fontSize: 12, fontWeight: 800, cursor: "pointer" }}>✔ Cumplidos de la serie ({cumplidosSueltos.length}) {cumplidosOpen ? "▴" : "▾"}</button>
                {cumplidosOpen && cumplidosSueltos.map(t => {
                  const org = reuniones.find(x => x.id === t.reunion_id)
                  const abiertoSeg = temaOpen === t.id
                  return (
                    <div key={t.id} id={"tema-" + t.id} style={{ borderLeft: "3px solid #34C759", background: "#fbfefb", border: "1px solid #e3efe3", borderRadius: 10, padding: "8px 12px", marginTop: 6 }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
                        <span style={{ fontWeight: 700, color: "#1C1C1E" }}>✔ {t.tema || t.acuerdo}</span>
                        <span style={{ fontSize: 11, color: "#8E8E93" }}>cumplido el {fFecha(t.fecha_cumplido)}{t.cumplido_por ? " por " + nombreDe(t.cumplido_por) : ""} · nació sesión {fFecha(org?.fecha)} · 💬 {(avMap[t.id] || {}).n || 0} registro(s)</span>
                        <button onClick={() => { setTemaOpen(abiertoSeg ? null : t.id); setAvanceTxt("") }} style={{ border: "none", background: "#f4f5f9", borderRadius: 6, padding: "2px 9px", fontSize: 11, color: NAVY, cursor: "pointer", fontWeight: 700, marginLeft: "auto" }}>{abiertoSeg ? "Historial ▴" : "Historial ▾"}</button>
                      </div>
                      {abiertoSeg && <SeguimientoTema avances={avancesDe(t.id)} nombreDe={nombreDe} valor={avanceTxt} setValor={setAvanceTxt} onAgregar={() => agregarAvance(t)} busy={avBusy} />}
                    </div>
                  )
                })}
              </div>
            )}
            {asuResueltosSerie.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <button onClick={() => setAsuResOpen(v => !v)} style={{ border: "none", background: "#eef0f7", color: "#3A3A3C", borderRadius: 8, padding: "6px 13px", fontSize: 12, fontWeight: 800, cursor: "pointer" }}>📂 Asuntos resueltos de la serie ({asuResueltosSerie.length}) {asuResOpen ? "▴" : "▾"}</button>
                {asuResOpen && <div style={{ marginTop: 8 }}>{asuResueltosSerie.map(a => tarjetaAsunto(a, mapaSerie.letra[a.id]))}</div>}
              </div>
            )}
          </div>
        )}

        {reunionSel && estadoReu(reunionSel) === "programada" ? (
          <div style={{ background: "#f8f9fc", border: "1px dashed #d8dcea", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, color: "#5F5E5A", lineHeight: 1.55 }}>
            📅 Sesión agendada para el <strong>{fDia(reunionSel.fecha)}{reunionSel.hora ? " · " + reunionSel.hora : ""}</strong>. Prepara la pauta y envía la citación; los acuerdos se registran al <strong>▶ Iniciar reunión</strong>.
          </div>
        ) : !reunionSel && reunionForm.modo === "agendar" ? (<>
          <div style={{ fontSize: 13, fontWeight: 800, color: "#1C1C1E", marginBottom: 6 }}>
            <span style={{ display: "inline-block", width: 20, height: 20, lineHeight: "20px", textAlign: "center", borderRadius: "50%", background: NAVY, color: "#fff", fontSize: 11, marginRight: 7 }}>2</span>La pauta
          </div>
          {reuExt ? (
            <PautaEditor items={reunionForm.pauta} setItems={v => setReunionForm(f => ({ ...f, pauta: v }))} usuarios={usuarios} nombreDe={nombreDe} modo="editar" compromisosN={0} vencidosN={0} isMobile={isMobile} />
          ) : (
            <div style={{ fontSize: 11.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 9, padding: "8px 11px" }}>La pauta se habilita al correr el SQL de planificación de reuniones. Igual puedes agendar y enviar la citación.</div>
          )}
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, color: "#3A3A3C", marginTop: 12, cursor: "pointer", lineHeight: 1.45 }}>
            <input type="checkbox" checked={!!reunionForm.citar} onChange={e => setReunionForm(f => ({ ...f, citar: e.target.checked }))} style={{ marginTop: 2 }} />
            <span>Enviar la citación por correo a los asistentes al agendar (fecha, lugar y pauta).</span>
          </label>
        </>) : (<>
        {/* Acuerdos nuevos: captura rápida */}
        <div style={{ fontSize: 13, fontWeight: 800, color: "#1C1C1E", marginBottom: 2 }}>
          {!reunionSel && <span style={{ display: "inline-block", width: 20, height: 20, lineHeight: "20px", textAlign: "center", borderRadius: "50%", background: NAVY, color: "#fff", fontSize: 11, marginRight: 7 }}>2</span>}
          {reunionSel ? "Agregar acuerdos a esta sesión" : "Los acuerdos"}
        </div>
        <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 8, lineHeight: 1.45 }}>Escribe el acuerdo y presiona <strong>Enter</strong> para pasar al siguiente. Un <strong>compromiso</strong> lleva responsable y fecha; una <strong>decisión</strong> o un <strong>estándar</strong> no llevan plazo.{asuExt ? <> Un tema grande con varias acciones va como <strong>📂 asunto con bajadas</strong>: el asunto lleva dueño y fecha objetivo, y cada bajada su responsable y plazo.</> : null}</div>
        <CapturaAcuerdos temas={temasNuevos} setTemas={setTemasNuevos} usuariosDerivables={usuariosDerivables} asistentes={reunionForm.asistentes}
          cuId={cu.id} nombreDe={nombreDe} proyVis={proyVis} proyReunion={reunionForm.proyecto_id} fechaReunion={reunionForm.fecha}
          objetivosActivos={objetivos.filter(o => o.estado === "activo")} isMobile={isMobile}
          asuntosNuevos={asuntosNuevos} setAsuntosNuevos={setAsuntosNuevos} excluir={new Set(asuAbiertosSerie.map(a => a.id))}
          letraInicial={reunionSel ? mapaSerie.lista.length : 0} conAsuntos={asuExt} onNuevoAsunto={nuevoAsuntoCaptura} />
        </>)}
        {(() => {
          const val = temasNuevos.filter(temaConTexto)
          const err = val.filter(t => (faltaTema(t) || {}).nivel === "error").length
          const avi = val.filter(t => (faltaTema(t) || {}).nivel === "aviso").length
          const nAsu = asuntosNuevos.filter(b => b.titulo.trim()).length
          const sinCambios = !!reunionSel && !editHead && !val.length && !nAsu
          return (
            <div style={{ position: "sticky", bottom: 0, zIndex: 6, background: "#fff", borderTop: "1px solid #eceef3", margin: "14px -22px -18px", padding: "10px 22px" }}>
              {msg && (
                <div onClick={() => setMsg(null)} style={{ padding: "8px 12px", borderRadius: 9, marginBottom: 8, fontSize: 12.5, fontWeight: 600, cursor: "pointer", background: msg.t === "error" ? "#fdeaea" : "#e6f6ec", color: msg.t === "error" ? "#A32D2D" : "#1f6e54" }}>
                  {msg.t === "error" ? "⚠ " : "✓ "}{msg.x}
                </div>
              )}
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ flex: 1, minWidth: 180, fontSize: 12, color: err ? "#A32D2D" : "#5F5E5A", fontWeight: err ? 700 : 500 }}>
                  {val.length || nAsu
                    ? (nAsu ? nAsu + " asunto(s) · " : "") + val.length + " acuerdo(s) por guardar" + (err ? " · a " + err + " le falta la fecha" : avi ? " · " + avi + " sin responsable (quedará solo como punto del acta)" : " · listos")
                    : (reunionSel ? (estadoReu(reunionSel) === "programada" ? "Sesión agendada: la pauta se guarda en su recuadro" : "Sin acuerdos nuevos por guardar") : reunionForm.modo === "agendar" ? "Se agenda con " + limpiarPauta(reunionForm.pauta).length + " tema(s) en la pauta" + (reunionForm.citar ? " · se enviará la citación" : "") : "Aún no escribes acuerdos: puedes registrar la reunión y agregarlos después")}
                </span>
                <Bt v="gry" sm onClick={cerrarReunion}>{sinCambios ? "Cerrar" : "Cancelar"}</Bt>
                {reunionSel && estadoReu(reunionSel) !== "programada" && <Bt v="gry" sm ic="📄" onClick={() => exportarActaPDF(reunionSel)}>PDF de acuerdos</Bt>}
                {reunionSel && estadoReu(reunionSel) !== "programada" && <Bt v="gry" sm ic="✉" onClick={() => abrirEnvio("acta", reunionSel)}>{reunionSel.acta_enviada_en ? "Reenviar acta" : "Enviar acta"}</Bt>}
                <Bt v="pri" sm dis={!reunionForm.titulo.trim() || !reunionForm.fecha || reuSaving || sinCambios || err > 0} onClick={guardarReunion}>{reuSaving ? "Guardando..." : (reunionSel ? "Guardar" + (val.length ? " " + val.length + " acuerdo(s)" : " cambios") : (reunionForm.modo === "agendar" ? (reunionForm.citar ? "📅 Agendar y enviar citación" : "📅 Agendar reunión") : "Registrar reunión" + (val.length ? " · " + val.length + " acuerdo(s)" : "")))}</Bt>
              </div>
            </div>
          )
        })()}
      </FullSheet>

      {/* ═══ SEGUIMIENTO DE COMPROMISO (desde la matriz) ═══ */}
      <Sheet show={!!segTema} onClose={() => cerrarForm("seg", avanceTxt, () => setSegTema(null))} title={"Seguimiento: " + (segTema?.tema || segTema?.acuerdo || "")}>
        {segTema && (
          <>
            {segTema.acuerdo && <div style={{ fontSize: 13, color: "#3A3A3C", whiteSpace: "pre-wrap", marginBottom: 6, lineHeight: 1.45 }}>{segTema.acuerdo}</div>}
            <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 10, display: "flex", gap: 12, flexWrap: "wrap" }}>
              {segTema.responsable_id && <span>👤 {nombreDe(segTema.responsable_id)}</span>}
              {segTema.fecha_compromiso && <span>📅 plazo {fFecha(segTema.fecha_compromiso)}</span>}
              {!segTema.tarea_id && (
                <select value={segTema.estado || "no_iniciado"} onChange={e => marcarTema(segTema, e.target.value)} style={{ ...css.select, padding: "2px 8px", fontSize: 11, width: "auto" }}>
                  {Object.entries(TEMA_ESTADOS).map(([k, x]) => <option key={k} value={k}>{x.l}</option>)}
                </select>
              )}
            </div>
            <SeguimientoTema avances={avancesDe(segTema.id)} nombreDe={nombreDe} valor={avanceTxt} setValor={setAvanceTxt} onAgregar={() => agregarAvance(segTema)} busy={avBusy} />
          </>
        )}
      </Sheet>

      {/* ═══ GUÍA · COMPLETAR CON PENDIENTES ═══ */}
      <Sheet show={!!confCompleta} onClose={() => setConfCompleta(null)} title="Completar tarea con pendientes">
        {confCompleta && (
          <>
            <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 12 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E" }}>{confCompleta.t.titulo}</div>
            </div>
            <div style={{ fontSize: 12.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 10, padding: "10px 13px", marginBottom: 12, lineHeight: 1.6 }}>
              Esta tarea aún tiene
              {confCompleta.subAbiertas.length ? <> <strong>{confCompleta.subAbiertas.length} subtarea(s) abierta(s)</strong> ({confCompleta.subAbiertas.slice(0, 3).map(x => x.titulo).join(" · ")}{confCompleta.subAbiertas.length > 3 ? "…" : ""})</> : null}
              {confCompleta.subAbiertas.length && confCompleta.chkPend.length ? " y" : ""}
              {confCompleta.chkPend.length ? <> <strong>{confCompleta.chkPend.length} ítem(s) del checklist sin marcar</strong></> : null}.
            </div>
            <div style={{ fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.55, marginBottom: 12 }}>
              Completarla dice <strong>"esto se hizo y se puede verificar"</strong>. Si esos pendientes son parte del trabajo, ciérralos primero; confirma solo si ya no aplican (y explícalo en un avance para que quede registro).
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Bt v="gry" full onClick={() => setConfCompleta(null)}>Volver a revisar</Bt>
              <Bt v="pri" full onClick={() => { const c = confCompleta; setConfCompleta(null); avanceRapidoDirecto(c.t, "completada") }}>Completar de todos modos</Bt>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ GUÍA · RESOLVER ESCALAMIENTO ═══ */}
      <Sheet show={!!resolverEsc} onClose={() => setResolverEsc(null)} title="Resolver escalamiento">
        {resolverEsc && (
          <>
            <div style={{ background: "#F5EFFA", border: "1px solid #e3d1f0", borderRadius: 10, padding: "11px 14px", marginBottom: 12 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#7A1FA2" }}>{resolverEsc.tema || resolverEsc.acuerdo}</div>
              <div style={{ fontSize: 11.5, color: "#7A1FA2", opacity: 0.85, marginTop: 3 }}>
                Responsable: {nombreDe(resolverEsc.responsable_id)} · escaló hacia ti el {fFecha(resolverEsc.escalado_en)}{resolverEsc.escalado_motivo ? " — " + resolverEsc.escalado_motivo : ""}
              </div>
            </div>
            <div style={{ fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.55, marginBottom: 10 }}>
              Este botón <strong>no marca el compromiso como cumplido</strong>: solo declara que tú, como jefatura, ya destrabaste lo que lo tenía detenido, y lo devuelve a gestión normal. Antes de confirmar:
            </div>
            <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "11px 14px", marginBottom: 12, fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.7 }}>
              <strong>1 · Destraba.</strong> Habla con {String(nombreDe(resolverEsc.responsable_id) || "el responsable").split(" ")[0]}: ¿qué falta — una decisión tuya, recursos, prioridad?<br/>
              <strong>2 · Acuerda la acción concreta</strong> y, si el plazo ya no sirve, reprográmalo con motivo (menú ⋯).<br/>
              <strong>3 · Escribe abajo qué se resolvió</strong> — queda como avance en la bitácora del compromiso.
            </div>
            <Fl l="¿Qué se resolvió? (queda en la bitácora)" req>
              <textarea value={resTexto} onChange={e => setResTexto(e.target.value)} rows={3}
                placeholder={'Ej: "Conversado con ' + String(nombreDe(resolverEsc.responsable_id) || "el responsable").split(" ")[0] + ': la sesión de inventario queda agendada para el miércoles 12:00; se priorizó sobre X"'}
                style={{ ...css.input, resize: "vertical" }} autoFocus />
            </Fl>
            <div style={{ fontSize: 11.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 9, padding: "8px 12px", marginBottom: 12, lineHeight: 1.5 }}>
              ⚠ Si resuelves sin destrabar nada, el compromiso seguirá quieto y volverá a escalar en unos días — con tu nombre en la bitácora. Si el compromiso ya no tiene sentido, no lo resuelvas: ciérralo (Cumplido/Aprobada) o elimínalo con motivo.
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Bt v="gry" full onClick={() => setResolverEsc(null)}>Cancelar</Bt>
              <Bt v="pri" full dis={!resTexto.trim()} onClick={() => resolverEscalamiento(resolverEsc, resTexto.trim())}>⬇ Resolver y devolver a gestión</Bt>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ GUÍA · CIERRE DE ESTADO ═══ */}
      <Sheet show={!!estConfirm} onClose={() => setEstConfirm(null)} title={estConfirm ? "Marcar como " + ((TEMA_ESTADOS[estConfirm.v] || {}).l || "") : ""}>
        {estConfirm && (() => {
          const t = estConfirm.t, v = estConfirm.v
          const plan = tareas.filter(x => x.tema_id === t.id)
          const abiertasPlan = plan.filter(x => x.estado !== "completada")
          const G = {
            cumplido: {
              que: "Se hizo lo comprometido y se puede verificar. El compromiso sale del seguimiento y suma a la tasa de cumplimiento.",
              ej: 'Ej: "Protocolo de desvinculación entregado y revisado con Rocío — documento en el plan de acción".',
              nota: "¿Cómo se verificó? (recomendado — queda en la bitácora)"
            },
            aprobada: {
              que: "El punto era una DECISIÓN y quedó tomada: no requería ejecución ni seguimiento. No suma ni resta a la tasa.",
              ej: 'Ej: "Se aprueba abrir los domingos en Maipú desde septiembre". Si además genera trabajo, ese trabajo debe quedar como un compromiso aparte con responsable y fecha.',
              nota: "¿Qué se decidió? (recomendado)"
            },
            permanente: {
              que: "Es un ESTÁNDAR de trabajo continuo, no un compromiso que vence: sale de vencidos, de sin-movimiento y de la tasa. Úsalo solo para prácticas permanentes.",
              ej: 'Ej: "Supervisión de conducta del equipo" o "Liderar reposiciones semanales". Si tiene una fecha de término real, NO es permanente.',
              nota: "Nota (opcional)"
            }
          }[v]
          return (
            <>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 12 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E" }}>{t.tema || t.acuerdo}</div>
                <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 2 }}>{t.responsable_id ? "Responsable: " + nombreDe(t.responsable_id) : ""}</div>
              </div>
              <div style={{ fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.55, marginBottom: 8 }}>{G.que}</div>
              <div style={{ fontSize: 12, color: "#8E8E93", fontStyle: "italic", marginBottom: 12, lineHeight: 1.5 }}>{G.ej}</div>
              {v === "cumplido" && abiertasPlan.length > 0 && (
                <div style={{ fontSize: 12, color: "#854F0B", background: "#fdf3e6", borderRadius: 9, padding: "9px 12px", marginBottom: 12, lineHeight: 1.5 }}>
                  ⚠ Su plan de acción tiene <strong>{abiertasPlan.length} tarea(s) abierta(s)</strong> ({plan.length - abiertasPlan.length}/{plan.length} completadas). Si de verdad está cumplido, ciérralas primero en el Plan de acción — o confirma solo si esas tareas ya no aplican.
                </div>
              )}
              <Fl l={G.nota}>
                <textarea value={estNota} onChange={e => setEstNota(e.target.value)} rows={2} style={{ ...css.input, resize: "vertical" }} autoFocus />
              </Fl>
              <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                <Bt v="gry" full onClick={() => setEstConfirm(null)}>Cancelar</Bt>
                <Bt v="pri" full onClick={() => { const c = estConfirm; setEstConfirm(null); marcarTemaDirecto(c.t, c.v, estNota.trim() || null) }}>Confirmar: {(TEMA_ESTADOS[v] || {}).l}</Bt>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ GUÍA · NUEVA SESIÓN ═══ */}
      <Sheet show={!!sesForm} onClose={() => setSesForm(null)} title={sesForm ? "Próxima sesión · " + ((serieDe(sesForm.base)[0] || {}).titulo || "") : ""}>
        {sesForm && (() => {
          const serie = serieDe(sesForm.base)
          const ids = new Set(serie.map(x => x.id))
          const abiertos = reunionTemas.filter(t => ids.has(t.reunion_id) && t.responsable_id && !TEMA_CERRADOS.includes(estadoTema(t)))
          const venc = abiertos.filter(vencidoTema).length
          const agendar = sesForm.cuando === "agendar"
          const set = (k, v) => setSesForm(f => ({ ...f, [k]: v }))
          const fechaMal = agendar && (!sesForm.fecha || sesForm.fecha < hoy())
          return (
            <>
              <div style={{ display: "flex", gap: 3, background: "#e6e8f2", borderRadius: 10, padding: 3, marginBottom: 12 }}>
                {[["agendar", "📅 Agendar la próxima"], ["ahora", "▶ Se reúnen ahora"]].map(([k, l]) => (
                  <button key={k} onClick={() => set("cuando", k)} style={{ flex: 1, border: "none", cursor: "pointer", borderRadius: 8, padding: "8px 10px", fontSize: 12.5, fontWeight: 700, background: sesForm.cuando === k ? "#fff" : "transparent", color: sesForm.cuando === k ? NAVY : "#7c839a", boxShadow: sesForm.cuando === k ? "0 1px 3px rgba(0,0,0,0.08)" : "none" }}>{l}</button>
                ))}
              </div>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "9px 13px", marginBottom: 12, fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.6 }}>
                Será la <strong>sesión {serie.length + 1}</strong>. Los <strong>{abiertos.length} compromiso(s) abierto(s)</strong>{venc ? <> (<span style={{ color: "#A32D2D", fontWeight: 700 }}>{venc} vencido(s)</span>)</> : null} se arrastran solos: no se copian ni se pierden.
              </div>
              {agendar && (<>
                <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr 1fr" : "1fr 0.8fr 1.6fr", gap: 10 }}>
                  <Fl l="Fecha" req><input type="date" value={sesForm.fecha} min={hoy()} onChange={e => set("fecha", e.target.value)} style={css.input} /></Fl>
                  <Fl l="Hora"><input type="time" value={sesForm.hora} onChange={e => set("hora", e.target.value)} style={css.input} /></Fl>
                  <div style={{ gridColumn: isMobile ? "1 / -1" : "auto" }}><Fl l="Lugar / medio"><input value={sesForm.lugar} onChange={e => set("lugar", e.target.value)} placeholder="Sala, Meet, etc." style={css.input} /></Fl></div>
                </div>
                <Fl l={"Convocados (" + sesForm.asistentes.length + ")"}>
                  <SelectorAsistentes usuarios={usuarios} sel={sesForm.asistentes} cuId={cu.id}
                    onToggle={idU => set("asistentes", sesForm.asistentes.includes(idU) ? sesForm.asistentes.filter(x => x !== idU) : [...sesForm.asistentes, idU])}
                    onSet={lst => set("asistentes", lst)} />
                </Fl>
                {reuExt ? (
                  <Fl l="Pauta · temas a tratar">
                    <PautaEditor items={sesForm.pauta} setItems={v => set("pauta", v)} usuarios={usuarios} nombreDe={nombreDe} modo="editar" compromisosN={abiertos.length} vencidosN={venc} isMobile={isMobile} />
                  </Fl>
                ) : (
                  <div style={{ fontSize: 11.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 9, padding: "8px 11px", marginBottom: 12 }}>La pauta se habilita al correr el SQL de planificación de reuniones. Igual puedes agendar y enviar la citación.</div>
                )}
                <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, color: "#3A3A3C", marginBottom: 12, cursor: "pointer", lineHeight: 1.45 }}>
                  <input type="checkbox" checked={!!sesForm.citar} onChange={e => set("citar", e.target.checked)} style={{ marginTop: 2 }} />
                  <span>Enviar la citación por correo a los convocados: fecha, lugar, pauta y <strong>los compromisos que cada uno debe rendir</strong>.</span>
                </label>
              </>)}
              {!agendar && (
                <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>
                  El acta queda con fecha de hoy y se abre en <strong>Modo Reunión</strong>: vencidos primero, luego lo quieto y lo que vence esta semana.
                </div>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                <Bt v="gry" full onClick={() => setSesForm(null)}>Cancelar</Bt>
                <Bt v="pri" full dis={reuSaving || fechaMal || (agendar && !sesForm.asistentes.length)} onClick={() => { const f = sesForm; setSesForm(null); nuevaSesion(f.base, f) }}>
                  {reuSaving ? "..." : agendar ? "📅 Agendar " + (sesForm.fecha ? fDia(sesForm.fecha) : "") : "▶ Crear sesión de hoy"}
                </Bt>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ ASUNTOS: editar ═══ */}
      <Sheet show={!!asuForm} onClose={() => setAsuForm(null)} title="Editar asunto">
        {asuForm && (() => {
          const f = asuForm
          const set = (k, v) => setAsuForm(x => ({ ...x, [k]: v }))
          const ops = usuariosDerivables.some(u => u.id === f.responsable_id) || !f.responsable_id ? usuariosDerivables : [...usuariosDerivables, ...usuarios.filter(u => u.id === f.responsable_id)]
          return (
            <>
              <Fl l="Asunto" req><input value={f.titulo} onChange={e => set("titulo", e.target.value)} style={css.input} autoFocus /></Fl>
              <Fl l="Contexto"><textarea rows={3} value={f.contexto} onChange={e => set("contexto", e.target.value)} placeholder="El problema u oportunidad, cifras y cómo se verá resuelto" style={{ ...css.input, resize: "vertical", fontFamily: "inherit" }} /></Fl>
              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10 }}>
                <Fl l="Dueño" req>
                  <select value={f.responsable_id} onChange={e => set("responsable_id", e.target.value)} style={css.select}>
                    <option value="">— Elige al dueño —</option>
                    {ops.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
                  </select>
                </Fl>
                <Fl l="Fecha objetivo"><input type="date" value={f.fecha_objetivo} onChange={e => set("fecha_objetivo", e.target.value)} style={css.input} /></Fl>
              </div>
              <Fl l="Prioridad">
                <span style={{ display: "inline-flex", background: "#eef0f7", borderRadius: 9, padding: 2 }}>
                  {Object.entries(ASU_PRIOR).map(([k, x]) => <button key={k} onClick={() => set("prioridad", k)} style={{ border: "none", cursor: "pointer", borderRadius: 7, padding: "6px 14px", fontSize: 12, fontWeight: 700, background: f.prioridad === k ? "#fff" : "transparent", color: f.prioridad === k ? x.c : "#8E8E93", boxShadow: f.prioridad === k ? "0 1px 3px rgba(0,0,0,0.12)" : "none" }}>{x.l}</button>)}
                </span>
              </Fl>
              <div style={{ display: "grid", gridTemplateColumns: isMobile || !objetivos.length ? "1fr" : "1fr 1fr", gap: 10 }}>
                <Fl l="Proyecto">
                  <select value={f.proyecto_id} onChange={e => set("proyecto_id", e.target.value)} style={css.select}>
                    <option value="">— Sin proyecto —</option>
                    {proyVis.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
                  </select>
                </Fl>
                {objetivos.length > 0 && (
                  <Fl l="Meta de empresa">
                    <select value={f.objetivo_id} onChange={e => set("objetivo_id", e.target.value)} style={css.select}>
                      <option value="">— Sin meta asociada —</option>
                      {objetivos.filter(o => o.estado === "activo" || o.id === f.objetivo_id).map(o => <option key={o.id} value={o.id}>🧭 {o.nombre}</option>)}
                    </select>
                  </Fl>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 12, lineHeight: 1.45 }}>Los cambios quedan en la bitácora del asunto. Si cambias el dueño, le llega un aviso por correo con las bajadas abiertas.</div>
              {msg && msg.t === "error" && <div style={{ padding: "8px 12px", borderRadius: 9, marginBottom: 10, fontSize: 12.5, fontWeight: 600, background: "#fdeaea", color: "#A32D2D" }}>⚠ {msg.x}</div>}
              <div style={{ display: "flex", gap: 8 }}>
                <Bt v="gry" full onClick={() => setAsuForm(null)}>Cancelar</Bt>
                <Bt v="pri" full dis={asuBusy || !f.titulo.trim() || !f.responsable_id} onClick={guardarAsuntoEdit}>{asuBusy ? "Guardando..." : "Guardar"}</Bt>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ ASUNTOS: cerrar con conclusión o reabrir con motivo ═══ */}
      <Sheet show={!!asuCierre} onClose={() => setAsuCierre(null)} title={asuCierre ? (asuCierre.modo === "cerrar" ? "Cerrar asunto" : "Reabrir asunto") : ""}>
        {asuCierre && (() => {
          const a = asuCierre.a
          const s = saludAsunto(a)
          const ab = s.pts.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
          const cerrar = asuCierre.modo === "cerrar"
          return (
            <>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 12 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E" }}>{a.titulo}</div>
                <div style={{ fontSize: 12, color: "#5F5E5A", marginTop: 3 }}>{s.cerr} de {s.tot} bajada(s) cerradas · dueño {nombreDe(a.responsable_id)}</div>
              </div>
              {cerrar && ab.length > 0 && (
                <div style={{ fontSize: 12.5, color: "#A32D2D", background: "#FDEAEA", borderRadius: 10, padding: "9px 12px", marginBottom: 12, lineHeight: 1.5 }}>
                  Quedan <strong>{ab.length} bajada(s) abiertas</strong>: {ab.slice(0, 4).map(t => textoCorto(t, 50)).join(" · ")}{ab.length > 4 ? "…" : ""}. Ciérralas, reprográmalas o sácalas del asunto antes de cerrarlo.
                </div>
              )}
              <Fl l={cerrar ? "Conclusión" : "Motivo"} req>
                <textarea rows={3} value={asuCierre.texto} onChange={e => setAsuCierre(x => ({ ...x, texto: e.target.value }))} autoFocus
                  placeholder={cerrar ? "Cómo se resolvió: resultado obtenido, cifras y qué queda instalado" : "Qué cambió o qué faltó para reabrirlo"} style={{ ...css.input, resize: "vertical", fontFamily: "inherit" }} />
              </Fl>
              {msg && msg.t === "error" && <div style={{ padding: "8px 12px", borderRadius: 9, marginBottom: 10, fontSize: 12.5, fontWeight: 600, background: "#fdeaea", color: "#A32D2D" }}>⚠ {msg.x}</div>}
              <div style={{ display: "flex", gap: 8 }}>
                <Bt v="gry" full onClick={() => setAsuCierre(null)}>Cancelar</Bt>
                <Bt v={cerrar ? "suc" : "pri"} full dis={asuBusy || !asuCierre.texto.trim() || (cerrar && ab.length > 0)} onClick={guardarCierreAsunto}>{asuBusy ? "Guardando..." : cerrar ? "✓ Cerrar como resuelto" : "↺ Reabrir asunto"}</Bt>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ ASUNTOS: eliminar la agrupación ═══ */}
      <Sheet show={!!asuElim} onClose={() => setAsuElim(null)} title="Eliminar asunto">
        {asuElim && (
          <>
            <div style={{ fontSize: 12.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 10, padding: "10px 13px", marginBottom: 12, lineHeight: 1.55 }}>
              Se elimina la agrupación <strong>«{asuElim.a.titulo}»</strong>. Sus {(puntosMap[asuElim.a.id] || []).length} bajada(s) <strong>no se borran</strong>: siguen vigentes como compromisos sueltos, con su historial.
            </div>
            <Fl l="Motivo" req><input value={asuElim.motivo} onChange={e => setAsuElim(x => ({ ...x, motivo: e.target.value }))} placeholder="Ej: se creó por error, se fusionó con otro asunto" style={css.input} autoFocus /></Fl>
            {msg && msg.t === "error" && <div style={{ padding: "8px 12px", borderRadius: 9, marginBottom: 10, fontSize: 12.5, fontWeight: 600, background: "#fdeaea", color: "#A32D2D" }}>⚠ {msg.x}</div>}
            <div style={{ display: "flex", gap: 8 }}>
              <Bt v="gry" full onClick={() => setAsuElim(null)}>Cancelar</Bt>
              <Bt v="dan" full dis={asuBusy || !asuElim.motivo.trim()} onClick={eliminarAsunto}>{asuBusy ? "..." : "Eliminar asunto"}</Bt>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ ASUNTOS: agrupar un punto ═══ */}
      <Sheet show={!!moverT} onClose={() => setMoverT(null)} title={moverT && moverT.t.asunto_id ? "Mover a otro asunto" : "Agrupar en un asunto"}>
        {moverT && (() => {
          const t = moverT.t
          const rT = reuniones.find(x => x.id === t.reunion_id)
          const mS = rT ? mapaAsuntosSerie(new Set(serieDe(rT).map(x => x.id))) : { lista: [], letra: {} }
          const op = mS.lista.filter(a => a.estado !== "resuelto" || a.id === t.asunto_id)
          const opc = (v, contenido, key) => (
            <button key={key} onClick={() => setMoverT(m => ({ ...m, sel: v }))} style={{ display: "flex", gap: 9, alignItems: "center", width: "100%", textAlign: "left", border: "1.5px solid " + (moverT.sel === v ? NAVY : "#e3e6f0"), background: moverT.sel === v ? "#eef1f8" : "#fff", borderRadius: 10, padding: "9px 12px", cursor: "pointer", fontSize: 13, color: "#1C1C1E" }}>{contenido}</button>
          )
          return (
            <>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 12, fontSize: 13, fontWeight: 700, color: "#1C1C1E" }}>{t.tema || t.acuerdo}</div>
              <div style={{ display: "grid", gap: 6, marginBottom: 12 }}>
                {op.map(a => opc(a.id, <><span style={{ width: 24, height: 24, borderRadius: 7, background: "#16213e", color: "#fff", fontSize: 12, fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{mS.letra[a.id]}</span><span style={{ flex: 1 }}><strong>{a.titulo}</strong><span style={{ display: "block", fontSize: 11.5, color: "#8E8E93" }}>dueño {nombreDe(a.responsable_id)} · {(puntosMap[a.id] || []).length} bajada(s){a.id === t.asunto_id ? " · su asunto actual" : ""}</span></span></>, a.id))}
                {opc("__nuevo", <><span style={{ width: 24, textAlign: "center", fontSize: 15 }}>＋</span><strong>Nuevo asunto…</strong></>, "nuevo")}
                {t.asunto_id && opc("", <><span style={{ width: 24, textAlign: "center" }}>↩</span><span>Sin asunto (queda como compromiso suelto)</span></>, "sin")}
              </div>
              {moverT.sel === "__nuevo" && (
                <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1.6fr 1fr", gap: 10 }}>
                  <Fl l="Título del nuevo asunto" req><input value={moverT.nuevo} onChange={e => setMoverT(m => ({ ...m, nuevo: e.target.value }))} placeholder="El gran tema" style={css.input} autoFocus /></Fl>
                  <Fl l="Dueño">
                    <select value={moverT.resp} onChange={e => setMoverT(m => ({ ...m, resp: e.target.value }))} style={css.select}>
                      {usuariosDerivables.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
                    </select>
                  </Fl>
                </div>
              )}
              <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 12, lineHeight: 1.45 }}>El punto conserva su responsable, plazo e historial; solo cambia de agrupación, y queda registrado.</div>
              {msg && msg.t === "error" && <div style={{ padding: "8px 12px", borderRadius: 9, marginBottom: 10, fontSize: 12.5, fontWeight: 600, background: "#fdeaea", color: "#A32D2D" }}>⚠ {msg.x}</div>}
              <div style={{ display: "flex", gap: 8 }}>
                <Bt v="gry" full onClick={() => setMoverT(null)}>Cancelar</Bt>
                <Bt v="pri" full dis={asuBusy || (moverT.sel === "__nuevo" && !moverT.nuevo.trim())} onClick={guardarMoverTema}>{asuBusy ? "Guardando..." : "Guardar"}</Bt>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ ASUNTOS: desglosar un compromiso en asunto con bajadas ═══ */}
      <Sheet show={!!desglose} onClose={() => setDesglose(null)} title="Desglosar en asunto con bajadas">
        {desglose && (() => {
          const d = desglose
          const t = d.t
          const setD = (k, v) => setDesglose(x => ({ ...x, [k]: v }))
          const setFila = (i, c) => setDesglose(x => ({ ...x, filas: x.filas.map((f, j) => j === i ? { ...f, ...c } : f) }))
          const nuevas = d.filas.filter(x => x.texto.trim()).length
          const selS = { ...css.select, padding: "6px 9px", fontSize: 12.5 }
          return (
            <>
              <div style={{ fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.55, marginBottom: 10 }}>
                El compromiso se convierte en un <strong>asunto</strong> con su bajada por punto. El original queda como la <strong>bajada 1</strong>, con su responsable, plazo e historial; las demás nacen en esta sesión.
              </div>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "9px 12px", marginBottom: 12, fontSize: 12, color: "#5F5E5A", lineHeight: 1.5, whiteSpace: "pre-wrap" }}><strong style={{ color: "#1C1C1E" }}>Hoy dice:</strong> {t.tema}{t.acuerdo ? " — " + t.acuerdo : ""}</div>
              <Fl l="Asunto (el gran tema)" req><input value={d.titulo} onChange={e => setD("titulo", e.target.value)} style={css.input} /></Fl>
              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10 }}>
                <Fl l="Dueño" req>
                  <select value={d.responsable_id} onChange={e => setD("responsable_id", e.target.value)} style={css.select}>
                    <option value="">— Elige al dueño —</option>
                    {usuariosDerivables.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
                  </select>
                </Fl>
                <Fl l="Fecha objetivo"><input type="date" value={d.fecha_objetivo} onChange={e => setD("fecha_objetivo", e.target.value)} style={css.input} /></Fl>
              </div>
              <Fl l="Contexto"><textarea rows={2} value={d.contexto} onChange={e => setD("contexto", e.target.value)} style={{ ...css.input, resize: "vertical", fontFamily: "inherit" }} /></Fl>
              <div style={{ fontSize: 12, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em", margin: "2px 0 6px" }}>Bajadas</div>
              <div style={{ border: "1px solid #d8def0", background: "#f7f9fe", borderRadius: 10, padding: "8px 10px", marginBottom: 6 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: NAVY, width: 18, textAlign: "right" }}>1</span>
                  <input value={d.base} onChange={e => setD("base", e.target.value)} placeholder="Qué queda como bajada 1" style={{ ...css.input, padding: "7px 10px", fontSize: 12.5, flex: 1 }} />
                </div>
                <div style={{ fontSize: 11, color: "#5F5E5A", marginTop: 5, paddingLeft: 24 }}>El compromiso actual: 👤 {nombreDe(t.responsable_id)}{t.fecha_compromiso ? " · 📅 " + fFecha(t.fecha_compromiso) : ""} · conserva su historial (para mover el plazo usa ⟳ Reprogramar)</div>
              </div>
              {d.filas.map((f, i) => {
                const tk = tipoTema({ estado: f.estado })
                return (
                  <div key={i} style={{ border: "1px solid #e3e6f0", borderRadius: 10, padding: "8px 10px", marginBottom: 6, background: "#fff" }}>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: "#8E8E93", width: 18, textAlign: "right" }}>{i + 2}</span>
                      <input value={f.texto} onChange={e => setFila(i, { texto: e.target.value })} placeholder="Bajada: qué se hará o se decidió" style={{ ...css.input, padding: "7px 10px", fontSize: 12.5, flex: 1 }} />
                      <button onClick={() => setDesglose(x => ({ ...x, filas: x.filas.filter((_, j) => j !== i) }))} title="Quitar" style={{ width: 26, height: 26, borderRadius: 7, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 12, color: "#A32D2D", flexShrink: 0 }}>✕</button>
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap", alignItems: "center", paddingLeft: 24 }}>
                      <span style={{ display: "inline-flex", background: "#f4f5f9", borderRadius: 8, padding: 2 }}>
                        {Object.entries(TEMA_TIPOS).map(([k, x]) => <button key={k} onClick={() => setFila(i, { estado: x.estado, fecha_compromiso: k === "compromiso" ? f.fecha_compromiso : "" })} style={{ border: "none", cursor: "pointer", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, background: tk === k ? "#fff" : "transparent", color: tk === k ? x.c : "#8E8E93" }}>{x.ic} {x.l}</button>)}
                      </span>
                      <select value={f.responsable_id} onChange={e => setFila(i, { responsable_id: e.target.value })} style={{ ...selS, width: "auto", minWidth: 160 }}>
                        <option value="">{tk === "compromiso" ? "— ¿Quién? —" : "— Responsable (opcional) —"}</option>
                        {usuariosDerivables.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
                      </select>
                      {tk === "compromiso" && <input type="date" value={f.fecha_compromiso} onChange={e => setFila(i, { fecha_compromiso: e.target.value })} style={{ ...css.input, padding: "6px 9px", fontSize: 12.5, width: "auto" }} />}
                    </div>
                  </div>
                )
              })}
              <button onClick={() => setDesglose(x => ({ ...x, filas: [...x.filas, { texto: "", estado: "no_iniciado", responsable_id: "", fecha_compromiso: "" }] }))} style={{ width: "100%", border: "1.5px dashed #c9cfe2", background: "#fafbfd", borderRadius: 10, padding: "8px 12px", fontSize: 12.5, fontWeight: 700, color: NAVY, cursor: "pointer", marginBottom: 12 }}>＋ Agregar bajada</button>
              {msg && msg.t === "error" && <div style={{ padding: "8px 12px", borderRadius: 9, marginBottom: 10, fontSize: 12.5, fontWeight: 600, background: "#fdeaea", color: "#A32D2D" }}>⚠ {msg.x}</div>}
              <div style={{ display: "flex", gap: 8 }}>
                <Bt v="gry" full onClick={() => setDesglose(null)}>Cancelar</Bt>
                <Bt v="pri" full dis={asuBusy || !d.titulo.trim() || !d.responsable_id || !d.base.trim()} onClick={guardarDesglose}>{asuBusy ? "Guardando..." : "📂 Crear asunto con " + (nuevas + 1) + " bajada(s)"}</Bt>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ CONFIRMAR ENVÍO: citación o acta ═══ */}
      <Sheet show={!!envio} onClose={() => setEnvio(null)} title={envio ? (envio.tipo === "citacion" ? "Enviar citación" : "Enviar acta") + " · " + (envio.r.titulo || "") : ""}>
        {envio && (() => {
          const r = envio.r
          const cand = [...new Set([...(Array.isArray(r.asistentes) ? r.asistentes : []), ...presentesDe(r)])]
          const prev = envio.tipo === "citacion" ? r.citacion_enviada_en : r.acta_enviada_en
          return (
            <>
              <div style={{ fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.6, marginBottom: 10 }}>
                {envio.tipo === "citacion"
                  ? <>Cada convocado recibe fecha, lugar y pauta, más <strong>su propia lista de compromisos por rendir</strong> en esta mesa y el enlace directo a la sesión.</>
                  : <>Cada persona recibe los acuerdos de la sesión, quiénes asistieron y <strong>sus compromisos abiertos</strong>, con el enlace al acta (desde ahí descarga el PDF).</>}
              </div>
              {prev && <div style={{ fontSize: 11.5, color: "#854F0B", background: "#fdf3e6", borderRadius: 8, padding: "7px 10px", marginBottom: 10 }}>Ya se envió el {fFechaHora(prev)}. Si envías de nuevo, les llegará otra vez.</div>}
              <div style={{ fontSize: 11, fontWeight: 800, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 6 }}>Destinatarios ({envio.dest.length}) · toca para quitar o agregar</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 14 }}>
                {cand.map(idU => {
                  const on = envio.dest.includes(idU), ok = conCorreo(idU)
                  return (
                    <button key={idU} disabled={!ok} onClick={() => setEnvio(v => ({ ...v, dest: on ? v.dest.filter(x => x !== idU) : [...v.dest, idU] }))} title={ok ? "" : "Sin correo registrado"}
                      style={{ border: "none", borderRadius: 999, padding: "4px 11px", fontSize: 12, fontWeight: 600, cursor: ok ? "pointer" : "not-allowed", background: on ? NAVY : "#f4f5f9", color: on ? "#fff" : ok ? "#3A3A3C" : "#C7C7CC" }}>
                      {on ? "✓ " : ""}{nombreDe(idU)}{ok ? "" : " (sin correo)"}
                    </button>
                  )
                })}
                {!cand.length && <span style={{ fontSize: 12, color: "#AEAEB2" }}>La sesión no tiene convocados: agrégalos en "Editar datos de la sesión".</span>}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <Bt v="gry" full onClick={() => setEnvio(null)}>Cancelar</Bt>
                <Bt v="pri" full dis={envBusy || !envio.dest.length} onClick={confirmarEnvio}>{envBusy ? "Enviando..." : "✉ Enviar a " + envio.dest.length + " persona(s)"}</Bt>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ DERIVAR A UNA MESA ═══ */}
      <Sheet show={!!derivaTema} onClose={() => setDerivaTema(null)} title="Derivar compromiso a una mesa">
        {derivaTema && (
          <>
            <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 12 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E" }}>{derivaTema.tema || derivaTema.acuerdo}</div>
              <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 3 }}>{derivaTema.responsable_id ? "Responsable: " + nombreDe(derivaTema.responsable_id) : "Sin responsable"}</div>
            </div>
            <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>
              La reunión de trabajo produce el compromiso; <strong>la mesa le hace el seguimiento semanal</strong>. Se moverá a la sesión vigente de la mesa que elijas, con su plan de acción y su historia, y quedará la huella del traslado.
            </div>
            <Fl l="Mesa que hará el seguimiento" req>
              <select value={derivaSel} onChange={e => setDerivaSel(e.target.value)} style={css.select}>
                <option value="">— Selecciona la mesa —</option>
                {mesasCabeceras.map(m => <option key={m.id} value={m.id}>{m.titulo}</option>)}
              </select>
            </Fl>
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <Bt v="gry" full onClick={() => setDerivaTema(null)}>Cancelar</Bt>
              <Bt v="pri" full dis={!derivaSel || derivaBusy} onClick={derivarTema}>{derivaBusy ? "..." : "Derivar a la mesa"}</Bt>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ ELIMINAR TAREA ═══ */}
      <Sheet show={!!elimTarea} onClose={() => setElimTarea(null)} title="Eliminar tarea">
        {elimTarea && (
          <>
            <div style={{ background: "#FDEAEA", borderRadius: 10, padding: "11px 14px", marginBottom: 14 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#A32D2D" }}>{elimTarea.titulo}</div>
              <div style={{ fontSize: 11.5, color: "#A32D2D", opacity: 0.85, marginTop: 3 }}>
                {elimTarea.responsable_id ? "Responsable: " + nombreDe(elimTarea.responsable_id) : "Sin responsable"}
                {tareas.filter(x => x.tarea_padre_id === elimTarea.id).length > 0 ? " · arrastra " + tareas.filter(x => x.tarea_padre_id === elimTarea.id).length + " subtarea(s)" : ""}
              </div>
            </div>
            <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>
              Queda archivada con tu nombre, la fecha y el motivo. El avance del proyecto se recalcula sin ella.
            </div>
            <Fl l="Motivo de la eliminación" req>
              <textarea value={elimTareaMotivo} onChange={e => setElimTareaMotivo(e.target.value)} rows={3} placeholder="Ej: duplicada · ya no aplica tras el cambio de alcance" style={{ ...css.input, resize: "vertical" }} autoFocus />
            </Fl>
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <Bt v="gry" full onClick={() => setElimTarea(null)}>Cancelar</Bt>
              <button onClick={eliminarTarea} disabled={!elimTareaMotivo.trim() || elimBusy}
                style={{ flex: 1, padding: "11px 16px", borderRadius: 10, border: "none", background: (!elimTareaMotivo.trim() || elimBusy) ? "#e8b4b4" : "#A32D2D", color: "#fff", fontSize: 14, fontWeight: 700, cursor: (!elimTareaMotivo.trim() || elimBusy) ? "not-allowed" : "pointer" }}>
                {elimBusy ? "..." : "Eliminar tarea"}
              </button>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ ELIMINAR PUNTO ═══ */}
      <Sheet show={!!elimTema} onClose={() => setElimTema(null)} title="Eliminar punto del acta">
        {elimTema && (
          <>
            <div style={{ background: "#FDEAEA", borderRadius: 10, padding: "11px 14px", marginBottom: 14 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#A32D2D" }}>{elimTema.tema || elimTema.acuerdo}</div>
              <div style={{ fontSize: 11.5, color: "#A32D2D", opacity: 0.85, marginTop: 3 }}>
                {elimTema.responsable_id ? "Responsable: " + nombreDe(elimTema.responsable_id) : "Sin responsable"}
                {tareas.filter(x => x.tema_id === elimTema.id).length > 0 ? " · se eliminarán también sus " + tareas.filter(x => x.tema_id === elimTema.id).length + " tarea(s) del plan" : ""}
              </div>
            </div>
            <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>
              El punto sale de la vista, pero <strong>no se destruye</strong>: queda archivado con tu nombre, la fecha y el motivo, visible en la bitácora de eliminaciones. Los compromisos de directorio son trazables.
            </div>
            <Fl l="Motivo de la eliminación" req>
              <textarea value={elimMotivo} onChange={e => setElimMotivo(e.target.value)} rows={3} placeholder="Ej: duplicado del punto 4 · quedó sin sentido tras la decisión del 05/08" style={{ ...css.input, resize: "vertical" }} autoFocus />
            </Fl>
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <Bt v="gry" full onClick={() => setElimTema(null)}>Cancelar</Bt>
              <button onClick={eliminarTema} disabled={!elimMotivo.trim() || elimBusy} style={{ flex: 1, padding: "11px 16px", borderRadius: 10, border: "none", background: (!elimMotivo.trim() || elimBusy) ? "#e8b4b4" : "#A32D2D", color: "#fff", fontSize: 14, fontWeight: 700, cursor: (!elimMotivo.trim() || elimBusy) ? "not-allowed" : "pointer" }}>{elimBusy ? "..." : "Eliminar punto"}</button>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ ARCHIVAR REUNIÓN ═══ */}
      <Sheet show={!!archReu} onClose={() => setArchReu(null)} title="Archivar reunión">
        {archReu && (() => {
          const bl = bloqueosArchivo(archReu)
          const nCerr = reunionTemas.filter(t => t.reunion_id === archReu.id).length
          const dis = !archMotivo.trim() || elimBusy || bl.length > 0
          return (
            <>
              <div style={{ background: "#FDEAEA", borderRadius: 10, padding: "11px 14px", marginBottom: 14 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#A32D2D" }}>{archReu.titulo}</div>
                <div style={{ fontSize: 11.5, color: "#A32D2D", opacity: 0.85, marginTop: 3 }}>
                  {fFecha(archReu.fecha)}{archReu.hora ? " · " + archReu.hora : ""}{archReu.area && AREAS[archReu.area] ? " · " + AREAS[archReu.area].l : ""} · convocó {nombreDe(archReu.convocante_id)}
                  {nCerr > 0 && !bl.length ? " · sus " + nCerr + " punto(s) cerrado(s) se archivan con ella" : ""}
                </div>
              </div>
              {bl.length > 0 ? (
                <div style={{ background: "#FFF4E5", borderRadius: 10, padding: "10px 14px", marginBottom: 14, fontSize: 12.5, color: "#854F0B", lineHeight: 1.5 }}>
                  <strong>No se puede archivar todavía:</strong>
                  {bl.map((b, i) => <div key={i}>· {b}</div>)}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>
                  La reunión sale de la vista, pero <strong>no se destruye</strong>: queda archivada con tu nombre, la fecha y el motivo en la bitácora de eliminaciones, y gerencia puede restaurarla.
                </div>
              )}
              <Fl l="Motivo del archivo" req>
                <textarea value={archMotivo} onChange={e => setArchMotivo(e.target.value)} rows={3} disabled={bl.length > 0} placeholder="Ej: sesión duplicada · reunión que no se realizó · reemplazada por el Comité de Operaciones" style={{ ...css.input, resize: "vertical" }} autoFocus />
              </Fl>
              <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                <Bt v="gry" full onClick={() => setArchReu(null)}>Cancelar</Bt>
                <button onClick={archivarReunion} disabled={dis} style={{ flex: 1, padding: "11px 16px", borderRadius: 10, border: "none", background: dis ? "#e8b4b4" : "#A32D2D", color: "#fff", fontSize: 14, fontWeight: 700, cursor: dis ? "not-allowed" : "pointer" }}>{elimBusy ? "..." : "Archivar reunión"}</button>
              </div>
            </>
          )
        })()}
      </Sheet>

      {/* ═══ BITÁCORA DE ELIMINACIONES ═══ */}
      <Sheet show={verElim} onClose={() => setVerElim(false)} title="Bitácora de eliminaciones">
        <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12 }}>Todo lo eliminado queda aquí: qué era, de quién, quién lo borró y por qué.</div>
        {!elimLog.length && <div style={{ fontSize: 13, color: "#AEAEB2", padding: "16px 0" }}>No hay eliminaciones registradas.</div>}
        {elimLog.map(e => (
          <div key={e.id} style={{ borderTop: "1px solid #f0f1f5", padding: "10px 0" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#1C1C1E" }}>
              <span style={{ fontSize: 10, fontWeight: 800, color: "#A32D2D", background: "#FDEAEA", borderRadius: 5, padding: "1px 6px", marginRight: 7, textTransform: "uppercase" }}>{e.entidad}</span>
              {e.titulo || "(sin título)"}
            </div>
            <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 3 }}>
              {e.contexto ? e.contexto + " · " : ""}{e.responsable ? "era de " + e.responsable + " · " : ""}borrado por {nombreDe(e.eliminado_por)} el {fFecha(String(e.created_at).slice(0, 10))}
            </div>
            <div style={{ fontSize: 12, color: "#3A3A3C", marginTop: 4, fontStyle: "italic" }}>“{e.motivo}”</div>
            {esGlobal && !String(e.titulo || "").startsWith("↩") && (
              e.activo
                ? <span style={{ display: "inline-block", marginTop: 6, fontSize: 11, fontWeight: 700, color: "#27500A", background: "#E1F5EE", borderRadius: 999, padding: "2px 10px" }}>✓ ya restaurado / activo</span>
                : (restConfirm === e.id
                  ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 11, color: "#5F5E5A" }}>Vuelve a estar visible y activo, con huella "restaurado por ti".</span>
                      <button onClick={() => { setRestConfirm(""); restaurar(e) }} disabled={restBusy === e.id} style={{ border: "none", background: NAVY, color: "#fff", borderRadius: 8, padding: "4px 11px", fontSize: 11.5, cursor: "pointer", fontWeight: 700 }}>{restBusy === e.id ? "..." : "✓ Confirmar"}</button>
                      <button onClick={() => setRestConfirm("")} style={{ border: "1px solid #d8dcea", background: "#fff", color: "#5F5E5A", borderRadius: 8, padding: "4px 10px", fontSize: 11.5, cursor: "pointer", fontWeight: 700 }}>Cancelar</button>
                    </span>
                  : <button onClick={() => setRestConfirm(e.id)} style={{ marginTop: 6, border: "1px solid #cfd6e6", background: "#fff", borderRadius: 8, padding: "4px 11px", fontSize: 11.5, color: NAVY, cursor: "pointer", fontWeight: 700 }}>↩ Restaurar…</button>)
            )}
          </div>
        ))}
      </Sheet>

      {/* ═══ REPROGRAMAR COMPROMISO ═══ */}
      <Sheet show={!!editTema} onClose={() => cerrarForm("edt", editForm, () => setEditTema(null))} title="Editar acuerdo">
        {editTema && (
          <>
            <Fl l="Acuerdo" req>
              <input value={editForm.tema} onChange={e => setEditForm(f => ({ ...f, tema: e.target.value }))} style={css.input} autoFocus />
            </Fl>
            <Fl l="Detalle">
              <textarea value={editForm.acuerdo} onChange={e => setEditForm(f => ({ ...f, acuerdo: e.target.value }))} rows={3} style={{ ...css.input, resize: "vertical" }} />
            </Fl>
            <Fl l="Responsable">
              <select value={editForm.responsable_id} onChange={e => setEditForm(f => ({ ...f, responsable_id: e.target.value }))} style={css.select}>
                <option value="">— Sin responsable —</option>
                {(usuariosDerivables.some(u => u.id === editForm.responsable_id) || !editForm.responsable_id ? usuariosDerivables : [...usuariosDerivables, ...usuarios.filter(u => u.id === editForm.responsable_id)]).map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
              </select>
            </Fl>
            {asuExt && (() => {
              const rT = reuniones.find(x => x.id === editTema.reunion_id)
              const mS = rT ? mapaAsuntosSerie(new Set(serieDe(rT).map(x => x.id))) : { lista: [], letra: {} }
              const op = mS.lista.filter(a => a.estado !== "resuelto" || a.id === editTema.asunto_id)
              if (!op.length) return null
              return (
                <Fl l="Asunto">
                  <select value={editForm.asunto_id || ""} onChange={e => setEditForm(f => ({ ...f, asunto_id: e.target.value }))} style={css.select}>
                    <option value="">— Sin asunto (compromiso suelto) —</option>
                    {op.map(a => <option key={a.id} value={a.id}>{(mS.letra[a.id] ? mS.letra[a.id] + " · " : "") + a.titulo}</option>)}
                  </select>
                </Fl>
              )
            })()}
            {!editTema.fecha_compromiso && !["aprobada", "permanente"].includes(estadoTema(editTema)) && (
              <Fl l="Plazo">
                <input type="date" value={editForm.fecha} onChange={e => setEditForm(f => ({ ...f, fecha: e.target.value }))} style={css.input} />
              </Fl>
            )}
            <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 12, lineHeight: 1.45 }}>
              La corrección queda registrada en el historial del acuerdo con el antes y el después.{editTema.fecha_compromiso ? " Para mover el plazo usa ⟳ Reprogramar, que exige motivo y se cuenta." : ""}{editTema.tarea_id ? " La tarea vinculada se actualiza con el mismo título y responsable." : ""}
            </div>
            {msg && msg.t === "error" && <div style={{ padding: "8px 12px", borderRadius: 9, marginBottom: 10, fontSize: 12.5, fontWeight: 600, background: "#fdeaea", color: "#A32D2D" }}>⚠ {msg.x}</div>}
            <div style={{ display: "flex", gap: 8 }}>
              <Bt v="gry" full onClick={() => setEditTema(null)}>Cancelar</Bt>
              <Bt v="pri" full dis={editBusy} onClick={guardarEdicionTema}>{editBusy ? "Guardando..." : "Guardar corrección"}</Bt>
            </div>
          </>
        )}
      </Sheet>

      <Sheet show={!!reprog} onClose={() => cerrarForm("rep", reprogForm, () => setReprog(null))} title="Reprogramar plazo">
        {reprog && (
          <>
            <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 14 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E" }}>{reprog.tema || reprog.acuerdo}</div>
              <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 3 }}>
                Plazo actual: {fFecha(reprog.fecha_compromiso)}
                {reprog.fecha_original && reprog.fecha_original !== reprog.fecha_compromiso ? " · original: " + fFecha(reprog.fecha_original) : ""}
                {(reprog.reprogramaciones || 0) > 0 ? " · ya reprogramado " + reprog.reprogramaciones + " vez(ces)" : ""}
              </div>
            </div>
            {(reprog.reprogramaciones || 0) >= 1 && (
              <div style={{ background: "#FDEAEA", color: "#A32D2D", borderRadius: 10, padding: "9px 13px", marginBottom: 12, fontSize: 12, fontWeight: 600, lineHeight: 1.45 }}>
                ⚠ Este compromiso ya se movió {reprog.reprogramaciones} vez(ces). Con 2 reprogramaciones vencidas, el sistema lo escala automáticamente a la jefatura.
              </div>
            )}
            <Fl l="Nueva fecha" req>
              <input type="date" value={reprogForm.fecha} onChange={e => setReprogForm(f => ({ ...f, fecha: e.target.value }))} style={css.input} />
            </Fl>
            <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 8, lineHeight: 1.5 }}>
              Un buen motivo dice <strong>qué cambió y cuál es el nuevo plan</strong>. Ej: "el proveedor confirmó entrega para el 22, se recibe ese día" — no "falta tiempo".
            </div>
            <Fl l="¿Por qué se mueve? (queda en la traza)" req>
              <textarea value={reprogForm.motivo} onChange={e => setReprogForm(f => ({ ...f, motivo: e.target.value }))} rows={3} placeholder="Ej: el proveedor confirmó entrega para la semana siguiente" style={{ ...css.input, resize: "vertical" }} />
            </Fl>
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <Bt v="gry" full onClick={() => setReprog(null)}>Cancelar</Bt>
              <Bt v="pri" full dis={!reprogForm.fecha || !reprogForm.motivo.trim() || reprogBusy} onClick={guardarReprog}>{reprogBusy ? "..." : "Reprogramar"}</Bt>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ MANUAL OPERATIVO ═══ */}
      <FullSheet show={showAyuda} onClose={() => setShowAyuda(false)} title="Manual operativo — cómo trabajamos">
        <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap" }}>
          {[["flujo", "▶ El flujo de trabajo"], ["conceptos", "📖 Conceptos"], ["pestanas", "🧩 Qué hace cada pestaña"]].map(([k, l]) => (
            <button key={k} onClick={() => setAyudaSec(k)} style={{ border: "none", cursor: "pointer", borderRadius: 9, padding: "8px 16px", fontSize: 13, fontWeight: 700, background: ayudaSec === k ? NAVY : "#eef0f7", color: ayudaSec === k ? "#fff" : "#5F5E5A" }}>{l}</button>
          ))}
        </div>

        {ayudaSec === "flujo" && (
          <>
            <div style={{ fontSize: 13, color: "#5F5E5A", lineHeight: 1.55, marginBottom: 16, maxWidth: 760 }}>
              La app implementa el modelo de gestión que aprobamos: <strong>el Directorio gobierna, los comités operan, y todo compromiso tiene dueño, fecha y seguimiento automático</strong>. Este es el ciclo completo:
            </div>
            {AYUDA_FLUJO.map((f, i) => (
              <div key={f.n} style={{ display: "flex", gap: 14, marginBottom: 4 }}>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                  <div style={{ width: 34, height: 34, borderRadius: 999, background: NAVY, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: 15, flexShrink: 0 }}>{f.n}</div>
                  {i < AYUDA_FLUJO.length - 1 && <div style={{ width: 2, flex: 1, background: "#dfe3ef", minHeight: 22 }} />}
                </div>
                <div style={{ paddingBottom: 16, maxWidth: 720 }}>
                  <div style={{ fontSize: 15, fontWeight: 800, color: "#1C1C1E" }}>{f.t}</div>
                  <div style={{ fontSize: 13, color: "#5F5E5A", lineHeight: 1.55, marginTop: 3 }}>{f.d}</div>
                </div>
              </div>
            ))}
            <div style={{ background: "#16213e", borderRadius: 12, padding: "14px 18px", marginTop: 8, maxWidth: 770 }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: "#f0b25a", letterSpacing: "0.06em", marginBottom: 5 }}>LAS 5 REGLAS DEL JUEGO</div>
              <div style={{ fontSize: 12.5, color: "#eef1f8", lineHeight: 1.7 }}>
                1 · Los plazos se comprometen, no se estiman. &nbsp; 2 · La cadencia es innegociable. &nbsp; 3 · El escalamiento es procedimiento, no delación. &nbsp; 4 · Lo que no está en el acta no existe. &nbsp; 5 · Si tiene responsable y fecha, va a un comité.
              </div>
            </div>
          </>
        )}

        {ayudaSec === "conceptos" && (
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10, maxWidth: 980 }}>
            {AYUDA_CONCEPTOS.map(([t, d]) => (
              <div key={t} style={{ background: "#f8f9fc", borderRadius: 10, padding: "11px 14px", border: "1px solid #eceef3" }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: NAVY }}>{t}</div>
                <div style={{ fontSize: 12.5, color: "#5F5E5A", lineHeight: 1.5, marginTop: 3 }}>{d}</div>
              </div>
            ))}
          </div>
        )}

        {ayudaSec === "pestanas" && (
          <div style={{ maxWidth: 780 }}>
            {AYUDA_TABS.map(([t, d]) => (
              <div key={t} style={{ display: "flex", gap: 12, padding: "11px 0", borderBottom: "1px solid #f0f1f5" }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: "#1C1C1E", minWidth: 150 }}>{t}</div>
                <div style={{ fontSize: 12.5, color: "#5F5E5A", lineHeight: 1.5, flex: 1 }}>{d}</div>
              </div>
            ))}
            <div style={{ fontSize: 12, color: "#8E8E93", marginTop: 14, fontStyle: "italic" }}>
              Los avisos 💡 de cada pestaña se pueden ocultar con ✕ y este manual queda siempre disponible en el botón "?" de la cabecera.
            </div>
          </div>
        )}
      </FullSheet>

      {/* ═══ NUEVA / EDITAR META ═══ */}
      <Sheet show={showObj} onClose={() => cerrarForm("obj", objForm, () => setShowObj(false))} title={objEdit ? "Editar meta" : "Nueva meta de empresa"}>
        <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>
          Formúlala como <strong>"de X a Y para cuándo"</strong>. Pocas, medibles y con dueño: si tienes más de 5 activas, ninguna es crucial.
        </div>
        <Fl l="Nombre de la meta" req>
          <input value={objForm.nombre} onChange={e => setObjForm(f => ({ ...f, nombre: e.target.value }))} placeholder="Ej: Exactitud de inventario a 70%" style={css.input} />
        </Fl>
        <Fl l="Indicador que se mide">
          <input value={objForm.indicador} onChange={e => setObjForm(f => ({ ...f, indicador: e.target.value }))} placeholder="Ej: Exactitud de Registro de Inventario (ERI)" style={css.input} />
        </Fl>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr 1fr" : "1fr 1fr 1fr", gap: 12 }}>
          <Fl l="Desde (X)"><input type="number" value={objForm.valor_inicial} onChange={e => setObjForm(f => ({ ...f, valor_inicial: e.target.value }))} style={css.input} /></Fl>
          <Fl l="Hasta (Y)" req><input type="number" value={objForm.valor_meta} onChange={e => setObjForm(f => ({ ...f, valor_meta: e.target.value }))} style={css.input} /></Fl>
          <Fl l="Unidad">
            <select value={objForm.unidad} onChange={e => setObjForm(f => ({ ...f, unidad: e.target.value }))} style={css.select}>
              {OBJ_UNIDADES.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
          </Fl>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Desde fecha"><input type="date" value={objForm.fecha_inicio} onChange={e => setObjForm(f => ({ ...f, fecha_inicio: e.target.value }))} style={css.input} /></Fl>
          <Fl l="Fecha meta" req><input type="date" value={objForm.fecha_meta} onChange={e => setObjForm(f => ({ ...f, fecha_meta: e.target.value }))} style={css.input} /></Fl>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Responsable de la meta">
            <select value={objForm.responsable_id} onChange={e => setObjForm(f => ({ ...f, responsable_id: e.target.value }))} style={css.select}>
              <option value="">— Selecciona —</option>
              {usuarios.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
            </select>
          </Fl>
          <Fl l="Área">
            <select value={objForm.area} onChange={e => setObjForm(f => ({ ...f, area: e.target.value }))} style={css.select}>
              {Object.keys(AREAS).map(k => <option key={k} value={k}>{AREAS[k].l}</option>)}
            </select>
          </Fl>
        </div>
        {objEdit && (
          <Fl l="Estado de la meta">
            <select value={objForm.estado} onChange={e => setObjForm(f => ({ ...f, estado: e.target.value }))} style={css.select}>
              {Object.keys(OBJ_ESTADOS).map(k => <option key={k} value={k}>{OBJ_ESTADOS[k].l}</option>)}
            </select>
          </Fl>
        )}
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Cadencia de medición">
            <select value={objForm.frecuencia_dias} onChange={e => setObjForm(f => ({ ...f, frecuencia_dias: e.target.value }))} style={css.select}>
              {OBJ_FREQ.map(x => <option key={x.v} value={x.v}>{x.l} (cada {x.v} d)</option>)}
            </select>
          </Fl>
          <Fl l="Alcance">
            <select value={objForm.alcance} onChange={e => setObjForm(f => ({ ...f, alcance: e.target.value }))} style={css.select}>
              {Object.entries(OBJ_ALCANCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Fl>
        </div>
        <Fl l="Fuente del dato (¿de dónde sale el número?)">
          <input value={objForm.fuente_dato} onChange={e => setObjForm(f => ({ ...f, fuente_dato: e.target.value }))} placeholder="Ej: inventario cíclico · módulo SW" style={css.input} />
        </Fl>
        <Fl l="Contexto (opcional)">
          <textarea value={objForm.descripcion} onChange={e => setObjForm(f => ({ ...f, descripcion: e.target.value }))} rows={2} placeholder="¿De dónde viene esta meta? ¿Por qué es crucial?" style={{ ...css.input, resize: "vertical" }} />
        </Fl>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <Bt v="gry" full onClick={() => setShowObj(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={objBusy} onClick={guardarObjetivo}>{objBusy ? "Guardando..." : (objEdit ? "Guardar cambios" : "Crear meta")}</Bt>
        </div>
      </Sheet>

      {/* ═══ REGISTRAR MEDICIÓN ═══ */}
      <Sheet show={!!showMedir} onClose={() => setShowMedir(null)} title="Registrar medición">
        {showMedir && (
          <>
            <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 14 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E" }}>{showMedir.nombre}</div>
              <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 2 }}>{showMedir.indicador || "Indicador"} · meta {showMedir.valor_meta}{showMedir.unidad === "%" ? "%" : " " + (showMedir.unidad || "")} al {fFecha(showMedir.fecha_meta)}</div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Fl l={"Valor actual (" + (showMedir.unidad || "%") + ")"} req>
                <input type="number" value={medForm.valor} onChange={e => setMedForm(f => ({ ...f, valor: e.target.value }))} style={css.input} autoFocus />
              </Fl>
              <Fl l="Fecha"><input type="date" value={medForm.fecha} onChange={e => setMedForm(f => ({ ...f, fecha: e.target.value }))} style={css.input} /></Fl>
            </div>
            <Fl l="Nota (opcional)">
              <input value={medForm.nota} onChange={e => setMedForm(f => ({ ...f, nota: e.target.value }))} placeholder="Ej: conteo cíclico de cerraduras" style={css.input} />
            </Fl>
            <Fl l="Respaldo del dato (planilla, informe, N° de conteo)">
              <input value={medForm.evidencia} onChange={e => setMedForm(f => ({ ...f, evidencia: e.target.value }))} placeholder="Ej: informe SW 12-08 · conteo #34" style={css.input} />
            </Fl>
            {!showMedir.baseline_validado && (
              <div style={{ fontSize: 11.5, color: "#0C447C", background: "#E6F1FB", borderRadius: 9, padding: "8px 12px", marginBottom: 12, lineHeight: 1.45 }}>
                ℹ Esta meta aún no tiene línea base validada. Este primer registro la establece: usa el valor real medido, no una estimación.
              </div>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <Bt v="gry" full onClick={() => setShowMedir(null)}>Cancelar</Bt>
              <Bt v="pri" full dis={medForm.valor === "" || objBusy} onClick={guardarMedicion}>{objBusy ? "..." : "Registrar medición"}</Bt>
            </div>
          </>
        )}
      </Sheet>

      {/* ═══ TAREA RÁPIDA ═══ */}
      <Sheet show={showRapidaMia} onClose={() => cerrarForm("rm", rmForm, () => setShowRapidaMia(false))} title="Nueva tarea rápida">
        <Fl l="¿Qué hay que hacer?" req>
          <input value={rmForm.titulo} onChange={e => setRmForm(f => ({ ...f, titulo: e.target.value }))} onKeyDown={e => { if (e.key === "Enter") guardarRapidaMia() }} placeholder="Ej: Enviar correo con fecha de inventario" style={css.input} autoFocus />
        </Fl>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Responsable">
            <select value={rmForm.resp} onChange={e => setRmForm(f => ({ ...f, resp: e.target.value }))} style={css.select}>
              <option value="">Yo ({cu.nombre || cu.id})</option>
              {usuariosDerivables.filter(u => u.id !== cu.id).map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
            </select>
          </Fl>
          <Fl l="Vence">
            <input type="date" value={rmForm.fecha} onChange={e => setRmForm(f => ({ ...f, fecha: e.target.value }))} style={css.input} />
          </Fl>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <Bt v="gry" full onClick={() => setShowRapidaMia(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={!rmForm.titulo.trim() || rmBusy} onClick={guardarRapidaMia}>{rmBusy ? "Creando..." : "Crear tarea"}</Bt>
        </div>
      </Sheet>

      {/* ═══ IMPORTAR ACTA GEMINI ═══ */}
      <Sheet show={showImport} onClose={() => setShowImport(false)} title="Importar acta de Gemini">
        <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>
          Sube el <strong>.docx</strong> que genera Gemini en Meet. La app detecta título, fecha, asistentes, resumen y convierte los <strong>"Próximos pasos"</strong> en compromisos. <strong>Revisarás y ajustarás todo antes de guardar.</strong>
        </div>
        <Fl l="Archivo del acta (.docx)">
          <input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={e => setImportFile(e.target.files?.[0] || null)} style={{ ...css.input, padding: "9px 12px" }} />
          {importFile && <div style={{ fontSize: 11, color: "#3B6D11", marginTop: 5 }}>✓ {importFile.name} ({Math.round(importFile.size / 1024)} KB)</div>}
        </Fl>
        <details style={{ marginBottom: 12 }}>
          <summary style={{ fontSize: 12, color: "#185FA5", cursor: "pointer" }}>…o pega el texto si el archivo falla</summary>
          <textarea value={importText} onChange={e => setImportText(e.target.value)} rows={5} placeholder="Pega aquí el contenido del acta de Gemini..." style={{ ...css.input, resize: "vertical", marginTop: 6 }} />
        </details>
        <Fl l="¿Encadenar a una serie existente? (opcional)">
          <select value={importSerie} onChange={e => setImportSerie(e.target.value)} style={css.select}>
            <option value="">— Acta suelta (reunión nueva) —</option>
            {reuVis.map(r => <option key={r.id} value={r.id}>Nueva sesión tras: {r.titulo} · {fFecha(r.fecha)}</option>)}
          </select>
        </Fl>
        {importErr && <div style={{ fontSize: 12, color: "#A32D2D", background: "#FDEAEA", borderRadius: 9, padding: "8px 12px", marginBottom: 10 }}>⚠ {importErr}</div>}
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <Bt v="gry" full onClick={() => setShowImport(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={(!importFile && !importText.trim()) || importBusy} onClick={parsearImport}>{importBusy ? "Interpretando..." : "Interpretar acta"}</Bt>
        </div>
      </Sheet>

      {/* ═══ NUEVO ENTREGABLE ═══ */}
      <Sheet show={showEnt} onClose={() => cerrarForm("ent", entForm, () => setShowEnt(false))} title="Definir entregable">
        <Fl l="Nombre del entregable" req>
          <input value={entForm.nombre} onChange={e => setEntForm(f => ({ ...f, nombre: e.target.value }))} placeholder="Ej: Contrato de arriendo firmado" style={css.input} autoFocus />
        </Fl>
        <Fl l="Descripción / medio de verificación">
          <textarea value={entForm.descripcion} onChange={e => setEntForm(f => ({ ...f, descripcion: e.target.value }))} rows={2} placeholder="¿Qué evidencia se espera?" style={{ ...css.input, resize: "vertical" }} />
        </Fl>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <Fl l="Proyecto" req>
            <select value={entForm.proyecto_id} onChange={e => setEntForm(f => ({ ...f, proyecto_id: e.target.value, tarea_id: "" }))} style={css.select}>
              <option value="">— Selecciona —</option>
              {proyVis.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
            </select>
          </Fl>
          <Fl l="Tarea asociada (opcional)">
            <select value={entForm.tarea_id} onChange={e => setEntForm(f => ({ ...f, tarea_id: e.target.value }))} style={css.select} disabled={!entForm.proyecto_id}>
              <option value="">— Sin tarea —</option>
              {tareas.filter(t => t.proyecto_id === entForm.proyecto_id).map(t => <option key={t.id} value={t.id}>{t.titulo}</option>)}
            </select>
          </Fl>
          <Fl l="Tipo">
            <select value={entForm.tipo} onChange={e => setEntForm(f => ({ ...f, tipo: e.target.value }))} style={css.select}>
              {Object.entries(ETIPOS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Fl>
          <Fl l="Fecha límite">
            <input type="date" value={entForm.fecha_limite} onChange={e => setEntForm(f => ({ ...f, fecha_limite: e.target.value }))} style={css.input} />
          </Fl>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <Bt v="gry" full onClick={() => setShowEnt(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={!entForm.nombre.trim() || !entForm.proyecto_id || entSaving} onClick={guardarEnt}>{entSaving ? "Guardando..." : "Definir entregable"}</Bt>
        </div>
      </Sheet>

      {/* ═══ ENTREGAR ═══ */}
      <Sheet show={showEntrega} onClose={() => setShowEntrega(false)} title={"Entregar: " + (entSel?.nombre || "")}>
        {entSel?.descripcion && <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 12, lineHeight: 1.5 }}>{entSel.descripcion}</div>}
        {entSel?.tipo === "enlace" ? (
          <Fl l="Enlace del entregable" req>
            <input value={entUrl} onChange={e => setEntUrl(e.target.value)} placeholder="https://..." style={css.input} autoFocus />
          </Fl>
        ) : (
          <Fl l={"Archivo (" + (ETIPOS[entSel?.tipo] || "Documento") + ")"} req>
            <input type="file" accept={entSel?.tipo === "foto" ? "image/*" : undefined} onChange={e => setEntFile(e.target.files?.[0] || null)} style={{ ...css.input, padding: "9px 12px" }} />
            {entFile && <div style={{ fontSize: 11, color: "#3B6D11", marginTop: 5 }}>✓ {entFile.name} ({Math.round(entFile.size / 1024)} KB)</div>}
          </Fl>
        )}
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <Bt v="gry" full onClick={() => setShowEntrega(false)}>Cancelar</Bt>
          <Bt v="pri" full dis={entregando || (entSel?.tipo === "enlace" ? !entUrl.trim() : !entFile)} onClick={confirmarEntrega}>{entregando ? "Subiendo..." : "Entregar a revisión"}</Bt>
        </div>
      </Sheet>

      {/* ═══ REVISAR ═══ */}
      <Sheet show={showRevision} onClose={() => setShowRevision(false)} title={"Revisar: " + (entSel?.nombre || "")}>
        {entSel?.archivo_url && (
          <div style={{ marginBottom: 12 }}>
            <a href={entSel.archivo_url} target="_blank" rel="noreferrer" style={{ fontSize: 13, color: "#185FA5", fontWeight: 600 }}>🔗 Ver entregable adjunto</a>
          </div>
        )}
        <div style={{ background: "#f8f9fc", borderRadius: 10, padding: "10px 13px", marginBottom: 12, fontSize: 12, color: "#3A3A3C", lineHeight: 1.6 }}>
          <strong>✓ Aprobar</strong> es la verificación formal: declaras que lo revisaste y cumple lo pedido — queda con tu nombre y cierra el ciclo del entregable.<br/>
          <strong>✕ Rechazar</strong> lo devuelve a quien lo subió con tus observaciones; vuelve al estado pendiente hasta la nueva entrega.<br/>
          <span style={{ color: "#8E8E93", fontStyle: "italic" }}>Ej. de rechazo útil: "falta la columna de costos y la firma del proveedor en la página 2" — no "está incompleto".</span>
        </div>
        <Fl l="Comentario de verificación (obligatorio si rechazas)">
          <textarea value={entComent} onChange={e => setEntComent(e.target.value)} rows={3} placeholder="Observaciones de la revisión..." style={{ ...css.input, resize: "vertical" }} />
        </Fl>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <Bt v="dan" full dis={revisando || !entComent.trim()} onClick={() => resolverRevision(false)}>✕ Rechazar</Bt>
          <Bt v="suc" full dis={revisando} onClick={() => resolverRevision(true)}>✓ Aprobar</Bt>
        </div>
      </Sheet>
    </div>
  )
}

/* ═══ COMPONENTES INTERNOS ═══ */
function KpiCard({ l, v, sub, c }) {
  return (
    <div style={{ background: "#fff", borderRadius: 10, padding: "12px 14px", border: "1px solid #eceef3" }}>
      <div style={{ fontSize: 12, color: "#8E8E93", marginBottom: 6 }}>{l}</div>
      <div style={{ fontSize: 24, fontWeight: 700, color: c, lineHeight: 1, letterSpacing: "-0.02em" }}>{v}</div>
      <div style={{ fontSize: 11, color: "#AEAEB2", marginTop: 5 }}>{sub}</div>
    </div>
  )
}

function TablaProyectos({ rows, loading, nombreDe, onEditar, onAbrir, isMobile, sortKey, sortDir, onSort, saludMap }) {
  if (loading) return <div style={{ textAlign: "center", padding: 40, color: "#8E8E93", fontSize: 13 }}>Cargando proyectos...</div>
  if (!rows.length) return (
    <div style={{ textAlign: "center", padding: 40, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13 }}>
      No hay proyectos que mostrar. Crea el primero con “Nuevo proyecto”.
    </div>
  )
  const Th = ({ k, children, w }) => (
    <th className="pmo-th" style={{ width: w }} onClick={onSort ? () => onSort(k) : undefined}>
      {children}{onSort && sortKey === k && <span style={{ marginLeft: 3 }}>{sortDir === 1 ? "▲" : "▼"}</span>}
    </th>
  )
  return (
    <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: isMobile ? 800 : 0 }}>
          <thead>
            <tr style={{ background: "#f8f9fc" }}>
              <Th k="codigo" w={92}>Código</Th>
              <Th k="nombre">Proyecto</Th>
              <Th k="area">Área</Th>
              <Th k="responsable">Responsable</Th>
              <Th k="avance_pct" w={130}>Avance</Th>
              <Th k="fecha_fin_obj">Vence</Th>
              <Th k="salud" w={112}>Salud</Th>
              <Th k="estado">Estado</Th>
              {onEditar && <th className="pmo-th" style={{ width: 40, cursor: "default" }}></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(p => {
              const ar = AREAS[p.area] || { l: p.area || "—", c: "#5F5E5A", bg: "#F2F2F7" }
              const es = ESTADOS[p.estado] || { l: p.estado || "—", c: "#5F5E5A", dot: "#8E8E93" }
              const av = Math.round(p.avance_pct || 0)
              const atr = atrasado(p)
              return (
                <tr key={p.id} className="pmo-tr" onClick={() => onAbrir && onAbrir(p)} style={{ cursor: onAbrir ? "pointer" : "default" }}>
                  <td className="pmo-td" style={{ fontSize: 11, color: "#8E8E93", fontFamily: "ui-monospace,Menlo,monospace", whiteSpace: "nowrap" }}>{p.codigo || "—"}</td>
                  <td className="pmo-td">
                    <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E" }}>{p.nombre}</div>
                    {p.objetivo && <div style={{ fontSize: 11, color: "#AEAEB2", maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.objetivo}</div>}
                  </td>
                  <td className="pmo-td"><Bd c={ar.c} bg={ar.bg}>{ar.l}</Bd></td>
                  <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "nowrap" }}>{nombreDe(p.responsable_id)}</td>
                  <td className="pmo-td">
                    <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                      <div style={{ flex: 1, height: 6, borderRadius: 999, background: "#eceef3", overflow: "hidden" }}>
                        <div style={{ width: av + "%", height: "100%", background: NAVY }} />
                      </div>
                      <span style={{ fontSize: 11, color: "#8E8E93", minWidth: 28, textAlign: "right" }}>{av}%</span>
                    </div>
                  </td>
                  <td className="pmo-td" style={{ fontSize: 12, color: atr ? "#E24B4A" : "#8E8E93", fontWeight: atr ? 600 : 400, whiteSpace: "nowrap" }}>{fFecha(p.fecha_fin_obj)}{atr && " ⚠"}</td>
                  <td className="pmo-td">{(() => {
                    const s = saludMap && saludMap[p.id]
                    if (!s || s.k === "cerrado") return <span style={{ fontSize: 11, color: "#C7C7CC" }}>—</span>
                    const S = SALUD[s.k]
                    return <span title={s.motivos.join(" · ") || "Sin alertas"} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, fontWeight: 700, color: S.c, background: S.bg, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap" }}>● {S.l}</span>
                  })()}</td>
                  <td className="pmo-td">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: es.dot }} />
                      <span style={{ fontSize: 12, color: es.c, fontWeight: 500 }}>{es.l}</span>
                    </span>
                  </td>
                  {onEditar && (
                    <td className="pmo-td">
                      <button onClick={ev => { ev.stopPropagation(); onEditar(p) }} title="Editar" style={{ width: 28, height: 28, borderRadius: 7, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 13, color: NAVY }}>✎</button>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}


/* ═══ PANEL DE TAREAS (árbol de derivación) ═══ */
function TareasPanel({ isMobile, proyectos, tareasProyecto, misTareas, tareaVista, setTareaVista, tareaProyId, setTareaProyId, nombreDe, nombreProy, puedeTareas, loading, onNueva, onEditar, onAvance, onRapida, fijo, chkMap }) {
  const vista = fijo ? "proyecto" : tareaVista
  const h = hoy()
  // Filtros (texto, responsable, estado o vencidas) y ocultar completadas (se recuerda)
  const [fTx, setFTx] = useState("")
  const [fRe, setFRe] = useState("")
  const [fEs, setFEs] = useState("")
  const [ocultarComp, setOcultarComp] = useState(() => { try { return localStorage.getItem("pmo_ocultar_completadas") === "1" } catch (e) { return false } })
  const [pleg, setPleg] = useState(() => new Set())
  useEffect(() => { setPleg(new Set()) }, [tareaProyId])
  const togOcultar = () => setOcultarComp(v => { const n = !v; try { localStorage.setItem("pmo_ocultar_completadas", n ? "1" : "0") } catch (e) { } return n })
  const hijosMap = useMemo(() => {
    const m = {}
    tareasProyecto.forEach(t => { if (t.tarea_padre_id) (m[t.tarea_padre_id] = m[t.tarea_padre_id] || []).push(t) })
    return m
  }, [tareasProyecto])
  // Rama cerrada: la tarea y toda su descendencia están completadas
  const ramaCerrada = useMemo(() => {
    const memo = {}
    const f = t => {
      if (memo[t.id] !== undefined) return memo[t.id]
      memo[t.id] = false
      memo[t.id] = t.estado === "completada" && (hijosMap[t.id] || []).every(f)
      return memo[t.id]
    }
    tareasProyecto.forEach(f)
    return memo
  }, [tareasProyecto, hijosMap])
  const nq = normTxt(fTx)
  const filtrando = !!(nq || fRe || fEs)
  const vencidaT = t => t.fecha_vencimiento && t.fecha_vencimiento < h && t.estado !== "completada"
  const coincide = t => (!nq || normTxt((t.titulo || "") + " " + (t.descripcion || "")).includes(nq)) &&
    (!fRe || t.responsable_id === fRe) && (!fEs || (fEs === "vencida" ? vencidaT(t) : t.estado === fEs)) && (!ocultarComp || t.estado !== "completada")
  const visible = t => !ocultarComp || !ramaCerrada[t.id]
  const roots = tareasProyecto.filter(t => !t.tarea_padre_id && visible(t))
  const hijosDe = pid => (hijosMap[pid] || []).filter(visible)
  const planos = filtrando ? tareasProyecto.filter(coincide).sort((a, b) => String(a.fecha_vencimiento || "9999").localeCompare(String(b.fecha_vencimiento || "9999"))) : []
  const rutaDe = t => { const out = []; let x = tareasProyecto.find(z => z.id === t.tarea_padre_id), g = 0; while (x && g++ < 20) { out.unshift(x.titulo); const pid = x.tarea_padre_id; x = tareasProyecto.find(z => z.id === pid) } return out.join(" › ") }
  const responsables = [...new Set(tareasProyecto.map(t => t.responsable_id).filter(Boolean))]
  const conHijos = Object.keys(hijosMap)
  const ocultas = ocultarComp ? tareasProyecto.filter(t => ramaCerrada[t.id]).length : 0
  const togPleg = id => setPleg(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const chipB = { border: "none", borderRadius: 7, padding: "6px 10px", fontSize: 11.5, fontWeight: 700, cursor: "pointer", background: "#eef0f7", color: NAVY }
  const caja = { background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }
  const vacio = { textAlign: "center", padding: 40, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13 }
  const nodo = (t, extra) => <TareaNodo key={t.id} t={t} nivel={0} hijosDe={hijosDe} nombreDe={nombreDe} puedeTareas={puedeTareas} onNueva={onNueva} onEditar={onEditar} onAvance={onAvance} isMobile={isMobile} chkMap={chkMap} {...extra} />
  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {!fijo && <div style={{ display: "flex", gap: 3, background: "#e6e8f2", borderRadius: 9, padding: 3 }}>
          {[["proyecto", "Por proyecto"], ["mias", "Mis tareas"]].map(([k, l]) => (
            <button key={k} onClick={() => setTareaVista(k)} style={{ padding: "7px 14px", borderRadius: 7, fontSize: 13, fontWeight: 600, border: "none", cursor: "pointer", background: tareaVista === k ? "#fff" : "transparent", color: tareaVista === k ? NAVY : "#7c839a" }}>{l}</button>
          ))}
        </div>}
        {vista === "proyecto" && (
          <>
            {!fijo && <select value={tareaProyId} onChange={e => setTareaProyId(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, flex: "1 1 240px" }}>
              <option value="">— Selecciona un proyecto —</option>
              {proyectos.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
            </select>}
            {puedeTareas && tareaProyId && <Bt v="pri" sm ic="➕" onClick={() => onNueva(tareaProyId, null)}>Nueva tarea</Bt>}
            {puedeTareas && tareaProyId && <Bt v="gry" sm ic="⚡" onClick={onRapida}>Carga rápida</Bt>}
          </>
        )}
      </div>

      {!loading && vista === "proyecto" && tareaProyId && tareasProyecto.length > 0 && (
        <div style={{ display: "flex", gap: 6, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input value={fTx} onChange={e => setFTx(e.target.value)} placeholder="Filtrar tareas…" style={{ ...css.input, padding: "6px 10px", fontSize: 12.5, flex: "1 1 160px", maxWidth: 260 }} />
          <select value={fRe} onChange={e => setFRe(e.target.value)} style={{ ...css.select, padding: "6px 10px", fontSize: 12.5, width: "auto" }}>
            <option value="">Todos los responsables</option>
            {responsables.map(id => <option key={id} value={id}>{nombreDe(id)}</option>)}
          </select>
          <select value={fEs} onChange={e => setFEs(e.target.value)} style={{ ...css.select, padding: "6px 10px", fontSize: 12.5, width: "auto" }}>
            <option value="">Todos los estados</option>
            {Object.entries(TESTADOS).map(([k, x]) => <option key={k} value={k}>{x.l}</option>)}
            <option value="vencida">⚠ Vencidas</option>
          </select>
          <label style={{ fontSize: 12, color: "#5F5E5A", display: "flex", alignItems: "center", gap: 5, cursor: "pointer", whiteSpace: "nowrap" }}>
            <input type="checkbox" checked={ocultarComp} onChange={togOcultar} /> Ocultar completadas{ocultas ? " (" + ocultas + ")" : ""}
          </label>
          {!filtrando && conHijos.length > 0 && <button onClick={() => setPleg(pleg.size ? new Set() : new Set(conHijos))} style={chipB}>{pleg.size ? "Expandir todo" : "Plegar subtareas"}</button>}
          {filtrando && <button onClick={() => { setFTx(""); setFRe(""); setFEs("") }} style={chipB}>Limpiar filtros</button>}
          {filtrando && <span style={{ fontSize: 11.5, color: "#8E8E93" }}>{planos.length} de {tareasProyecto.length}</span>}
        </div>
      )}

      {loading && <div style={{ textAlign: "center", padding: 40, color: "#8E8E93", fontSize: 13 }}>Cargando...</div>}
      {!loading && vista === "proyecto" && !tareaProyId && (
        <div style={vacio}>Selecciona un proyecto para ver y derivar sus tareas.</div>
      )}
      {!loading && vista === "proyecto" && tareaProyId && !tareasProyecto.length && (
        <div style={vacio}>Este proyecto aún no tiene tareas. Crea la primera con “Nueva tarea”.</div>
      )}
      {!loading && vista === "proyecto" && tareaProyId && tareasProyecto.length > 0 && !filtrando && (roots.length ? (
        <div style={caja}>{roots.map(t => nodo(t, { pleg, onPleg: togPleg }))}</div>
      ) : (
        <div style={vacio}>Todas las tareas están completadas. Desmarca "Ocultar completadas" para verlas.</div>
      ))}
      {!loading && vista === "proyecto" && tareaProyId && filtrando && (planos.length ? (
        <div style={caja}>{planos.map(t => nodo(t, { hijosDe: () => [], ruta: rutaDe(t) }))}</div>
      ) : (
        <div style={vacio}>Ninguna tarea calza con el filtro.</div>
      ))}

      {!loading && vista === "mias" && (misTareas.length ? (
        <div style={caja}>
          {misTareas.map(t => (
            <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 14px", borderTop: "1px solid #eceef3" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: (TESTADOS[t.estado] || {}).dot || "#8E8E93", flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E" }}>{(t.es_hito ? "◆ " : "") + t.titulo}</div>
                <div style={{ fontSize: 11, color: "#AEAEB2" }}>{(t.proyecto_id ? nombreProy(t.proyecto_id) : (t.tema_id ? "🗓 Compromiso de acta" : "—")) + " · vence " + fFecha(t.fecha_vencimiento)}</div>
              </div>
              {t.fecha_vencimiento && <a href={linkCalendar({ titulo: "Tarea: " + t.titulo, fecha: t.fecha_vencimiento, detalles: "Proyecto: " + nombreProy(t.proyecto_id) + "\nGenerado desde ERP Proyectos - Outlet de Puertas SpA" })} target="_blank" rel="noreferrer" title="Agregar a Google Calendar" style={{ fontSize: 14, textDecoration: "none", flexShrink: 0 }}>📆</a>}
              {t.estado !== "completada" && <Bt v="suc" sm onClick={() => onAvance(t, "completada")}>✓ Completar</Bt>}
              <button onClick={() => onEditar(t)} title="Editar" style={{ width: 28, height: 28, borderRadius: 7, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 13, color: NAVY, flexShrink: 0 }}>✎</button>
            </div>
          ))}
        </div>
      ) : (
        <div style={vacio}>No tienes tareas pendientes asignadas.</div>
      ))}
    </>
  )
}

/* ═══ NODO DE TAREA (recursivo, con subtareas plegables) ═══ */
function TareaNodo({ t, nivel, hijosDe, nombreDe, puedeTareas, onNueva, onEditar, onAvance, isMobile, chkMap, pleg, onPleg, ruta }) {
  const hijos = hijosDe(t.id)
  const plegado = !!(pleg && pleg.has(t.id))
  const es = TESTADOS[t.estado] || { l: t.estado, c: "#5F5E5A", dot: "#8E8E93" }
  const av = Math.round(t.avance_pct || 0)
  const atr = t.fecha_vencimiento && t.fecha_vencimiento < hoy() && t.estado !== "completada"
  return (
    <>
      <div className="pmo-tr" style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", paddingLeft: 10 + nivel * 22, borderTop: "1px solid #eceef3" }}>
        {onPleg && hijos.length > 0
          ? <button onClick={() => onPleg(t.id)} title={plegado ? "Mostrar subtareas" : "Ocultar subtareas"} style={{ width: 18, height: 18, border: "none", background: "transparent", cursor: "pointer", fontSize: 11, color: "#8E8E93", padding: 0, flexShrink: 0 }}>{plegado ? "▸" : "▾"}</button>
          : <span style={{ width: 18, flexShrink: 0 }} />}
        <span style={{ width: 8, height: 8, borderRadius: "50%", background: es.dot, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          {ruta && <div style={{ fontSize: 10.5, color: "#AEAEB2", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>↳ {ruta}</div>}
          <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {(t.es_hito ? "◆ " : "") + t.titulo}{t.requiere_entregable ? " 📎" : ""}{chkMap && chkMap[t.id] ? <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: chkMap[t.id].done === chkMap[t.id].tot ? "#3B6D11" : "#854F0B", background: chkMap[t.id].done === chkMap[t.id].tot ? "#E1F5EE" : "#fdf3e6", borderRadius: 6, padding: "1px 6px" }}>✔ {chkMap[t.id].done}/{chkMap[t.id].tot}</span> : null}
            {plegado && hijos.length > 0 && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: "#8E8E93" }}>· {hijos.length} subtarea(s)</span>}
          </div>
          <div style={{ fontSize: 11, color: atr ? "#A32D2D" : "#AEAEB2", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {nombreDe(t.responsable_id) + (t.asignado_por_id && t.asignado_por_id !== t.responsable_id ? " · por " + nombreDe(t.asignado_por_id) : "") + " · vence " + fFecha(t.fecha_vencimiento) + (atr ? " ⚠" : "")}
          </div>
        </div>
        {!isMobile && (
          <div style={{ width: 80, flexShrink: 0 }}>
            <div style={{ height: 5, borderRadius: 999, background: "#eceef3", overflow: "hidden" }}><div style={{ width: av + "%", height: "100%", background: NAVY }} /></div>
          </div>
        )}
        <span style={{ fontSize: 12, color: es.c, fontWeight: 500, minWidth: 76, textAlign: "right", flexShrink: 0 }}>{es.l}</span>
        {t.estado !== "completada" && <Bt v="suc" sm onClick={() => onAvance(t, "completada")}>✓</Bt>}
        {puedeTareas && <button onClick={() => onNueva(t.proyecto_id, t.id)} title="Agregar subtarea" style={{ width: 28, height: 28, borderRadius: 7, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 15, color: NAVY, flexShrink: 0 }}>+</button>}
        <button onClick={() => onEditar(t)} title="Editar" style={{ width: 28, height: 28, borderRadius: 7, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 13, color: NAVY, flexShrink: 0 }}>✎</button>
      </div>
      {!plegado && hijos.map(hh => <TareaNodo key={hh.id} t={hh} nivel={nivel + 1} hijosDe={hijosDe} nombreDe={nombreDe} puedeTareas={puedeTareas} onNueva={onNueva} onEditar={onEditar} onAvance={onAvance} isMobile={isMobile} chkMap={chkMap} pleg={pleg} onPleg={onPleg} />)}
    </>
  )
}

/* ═══ EDITOR DE ORGANIGRAMA ═══ */
function OrganigramaEditor({ usuarios, orgEdit, setOrgEdit, orgBase, orgFiltro, setOrgFiltro, orgDirty, orgSaving, onGuardar, nombreDe, isMobile }) {
  const f = orgFiltro.trim().toLowerCase()
  const lista = usuarios.filter(u => !f || (u.nombre || "").toLowerCase().includes(f) || (u.correo || "").toLowerCase().includes(f))
  return (
    <>
      <div style={{ background: "#eef1f8", border: "1px solid #dfe3ef", borderRadius: 10, padding: "10px 14px", marginBottom: 12, fontSize: 12, color: "#3A3A3C", lineHeight: 1.5 }}>
        <strong>Líneas de reporte.</strong> Define de quién depende cada persona. Esto controla la cascada: cada jefe solo puede derivar tareas a quienes están debajo suyo. La cúspide (Gerente General) queda en “— Nadie —”.
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <input value={orgFiltro} onChange={e => setOrgFiltro(e.target.value)} placeholder="Buscar persona..." style={{ ...css.input, flex: "1 1 200px", padding: "8px 12px", fontSize: 13 }} />
        <Bt v="pri" sm dis={!orgDirty || orgSaving} onClick={onGuardar}>{orgSaving ? "Guardando..." : "Guardar organigrama"}</Bt>
      </div>
      <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: isMobile ? 520 : 0 }}>
            <thead><tr style={{ background: "#f8f9fc" }}>
              <th className="pmo-th" style={{ cursor: "default" }}>Persona</th>
              <th className="pmo-th" style={{ cursor: "default" }}>Reporta a</th>
            </tr></thead>
            <tbody>
              {lista.map(u => {
                const cambiado = (orgEdit[u.id] || "") !== (orgBase[u.id] || "")
                return (
                  <tr key={u.id} className="pmo-tr">
                    <td className="pmo-td" style={{ fontSize: 13 }}>
                      {cambiado && <span style={{ color: "#BA7517", marginRight: 5 }}>●</span>}
                      <span style={{ fontWeight: 600, color: "#1C1C1E" }}>{u.nombre || u.correo}</span>
                    </td>
                    <td className="pmo-td">
                      <select value={orgEdit[u.id] || ""} onChange={e => setOrgEdit(o => ({ ...o, [u.id]: e.target.value }))} style={{ ...css.select, padding: "7px 10px", fontSize: 13, maxWidth: 320 }}>
                        <option value="">— Nadie (cúspide) —</option>
                        {usuarios.filter(x => x.id !== u.id).map(x => <option key={x.id} value={x.id}>{x.nombre || x.correo}</option>)}
                      </select>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}


/* ═══ PANEL DE INFORMES — medición de cumplimiento ═══ */
function InformesPanel({ tareas, proyectos, nombreDe, isMobile, fijoProy }) {
  const [fProy, setFProy] = useState("")
  const h = hoy()
  const efProy = fijoProy || fProy
  const base = efProy ? tareas.filter(t => t.proyecto_id === efProy) : tareas

  const clasif = t => {
    if (t.estado === "completada") {
      if (!t.fecha_vencimiento || (t.fecha_completada || h) <= t.fecha_vencimiento) return "atiempo"
      return "tarde"
    }
    if (t.fecha_vencimiento && t.fecha_vencimiento < h) return "vencida"
    return "abierta"
  }
  const stats = arr => {
    const st = { tot: arr.length, atiempo: 0, tarde: 0, vencida: 0, abierta: 0 }
    arr.forEach(t => st[clasif(t)]++)
    const den = st.atiempo + st.tarde + st.vencida
    st.tasa = den ? Math.round(100 * st.atiempo / den) : null
    return st
  }
  const g = stats(base)

  const porResp = {}
  base.forEach(t => { const k = t.responsable_id || "_sin"; (porResp[k] = porResp[k] || []).push(t) })
  const filasResp = Object.entries(porResp)
    .map(([k, arr]) => ({ k, n: k === "_sin" ? "— Sin asignar —" : nombreDe(k), ...stats(arr) }))
    .sort((a, b) => b.tot - a.tot)

  const porProy = {}
  base.forEach(t => { (porProy[t.proyecto_id] = porProy[t.proyecto_id] || []).push(t) })
  const filasProy = Object.entries(porProy)
    .map(([k, arr]) => {
      const p = proyectos.find(x => x.id === k) || {}
      const nn = p.nombre ? (p.codigo ? p.codigo + " · " : "") + p.nombre : "🗓 Compromisos de acta"
      return { k, n: nn, avance: p.nombre ? Math.round(p.avance_pct || 0) : 0, ...stats(arr) }
    })
    .sort((a, b) => b.tot - a.tot)

  const exportarInforme = () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filasResp.map(r => ({
      "Responsable": r.n, "Tareas": r.tot, "A tiempo": r.atiempo, "Tarde": r.tarde,
      "Vencidas abiertas": r.vencida, "En plazo (abiertas)": r.abierta,
      "Tasa cumplimiento %": r.tasa === null ? "" : r.tasa
    }))), "Por responsable")
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filasProy.map(r => ({
      "Proyecto": r.n, "Avance %": r.avance, "Tareas": r.tot, "A tiempo": r.atiempo,
      "Tarde": r.tarde, "Vencidas abiertas": r.vencida, "En plazo (abiertas)": r.abierta,
      "Tasa cumplimiento %": r.tasa === null ? "" : r.tasa
    }))), "Por proyecto")
    XLSX.writeFile(wb, "cumplimiento_" + h + ".xlsx")
  }

  const Tasa = ({ v }) => v === null
    ? <span style={{ fontSize: 12, color: "#AEAEB2" }}>—</span>
    : <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
        <div style={{ flex: 1, height: 6, borderRadius: 999, background: "#eceef3", overflow: "hidden", minWidth: 50 }}>
          <div style={{ width: v + "%", height: "100%", background: v >= 80 ? "#639922" : v >= 50 ? "#BA7517" : "#E24B4A" }} />
        </div>
        <span style={{ fontSize: 12, fontWeight: 600, color: v >= 80 ? "#3B6D11" : v >= 50 ? "#854F0B" : "#A32D2D", minWidth: 34, textAlign: "right" }}>{v}%</span>
      </div>

  const TablaCump = ({ titulo, filas, extra }) => (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "#3A3A3C", marginBottom: 8 }}>{titulo}</div>
      <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 640 }}>
            <thead><tr style={{ background: "#f8f9fc" }}>
              <th className="pmo-th" style={{ cursor: "default" }}>{extra ? "Proyecto" : "Responsable"}</th>
              {extra && <th className="pmo-th" style={{ cursor: "default" }}>Avance</th>}
              <th className="pmo-th" style={{ cursor: "default" }}>Tareas</th>
              <th className="pmo-th" style={{ cursor: "default" }}>A tiempo</th>
              <th className="pmo-th" style={{ cursor: "default" }}>Tarde</th>
              <th className="pmo-th" style={{ cursor: "default" }}>Vencidas</th>
              <th className="pmo-th" style={{ cursor: "default" }}>En plazo</th>
              <th className="pmo-th" style={{ cursor: "default", width: 140 }}>Tasa cumplimiento</th>
            </tr></thead>
            <tbody>
              {filas.map(r => (
                <tr key={r.k} className="pmo-tr">
                  <td className="pmo-td" style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E" }}>{r.n}</td>
                  {extra && <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C" }}>{r.avance}%</td>}
                  <td className="pmo-td" style={{ fontSize: 12 }}>{r.tot}</td>
                  <td className="pmo-td" style={{ fontSize: 12, color: "#3B6D11", fontWeight: 600 }}>{r.atiempo}</td>
                  <td className="pmo-td" style={{ fontSize: 12, color: "#854F0B" }}>{r.tarde}</td>
                  <td className="pmo-td" style={{ fontSize: 12, color: r.vencida ? "#A32D2D" : "#AEAEB2", fontWeight: r.vencida ? 700 : 400 }}>{r.vencida}</td>
                  <td className="pmo-td" style={{ fontSize: 12, color: "#8E8E93" }}>{r.abierta}</td>
                  <td className="pmo-td"><Tasa v={r.tasa} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {!fijoProy && <select value={fProy} onChange={e => setFProy(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, flex: "1 1 240px", maxWidth: 420 }}>
          <option value="">Todos los proyectos</option>
          {proyectos.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
        </select>}
        <Bt v="gry" sm ic="📥" onClick={exportarInforme} dis={!base.length}>Excel</Bt>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(5,1fr)", gap: 10, marginBottom: 8 }}>
        <KpiCard l="Tareas totales" v={g.tot} sub="en el alcance filtrado" c={NAVY} />
        <KpiCard l="A tiempo" v={g.atiempo} sub="completadas en plazo" c="#3B6D11" />
        <KpiCard l="Tarde" v={g.tarde} sub="completadas fuera de plazo" c="#854F0B" />
        <KpiCard l="Vencidas abiertas" v={g.vencida} sub="requieren acción" c="#A32D2D" />
        <KpiCard l="Tasa cumplimiento" v={g.tasa === null ? "—" : g.tasa + "%"} sub="a tiempo / ya exigible" c={g.tasa === null ? "#8E8E93" : g.tasa >= 80 ? "#3B6D11" : g.tasa >= 50 ? "#854F0B" : "#A32D2D"} />
      </div>
      <div style={{ fontSize: 11, color: "#AEAEB2", marginBottom: 16 }}>
        Tasa de cumplimiento = tareas completadas a tiempo ÷ todo lo que ya debía estar resuelto (a tiempo + tarde + vencidas abiertas). Las tareas en plazo aún no exigibles no castigan la tasa.
      </div>

      <TablaCump titulo="Cumplimiento por responsable" filas={filasResp} />
      {!fijoProy && <TablaCump titulo="Cumplimiento por proyecto" filas={filasProy} extra />}
    </>
  )
}


/* ═══ CARTA GANTT ═══ */
function GanttPanel({ proyectos, tareas, ganttProyId, setGanttProyId, isMobile, onEditarTarea, onEditarProyecto, nombreDe, fijo }) {
  const dISO = x => new Date(String(x).slice(0, 10) + "T00:00:00")
  const dif = (a, b) => Math.round((dISO(b) - dISO(a)) / 86400000)

  // Filas: portafolio (proyectos) o detalle (tareas del proyecto, en orden de árbol)
  let filas = []
  if (!ganttProyId) {
    filas = proyectos.filter(p => p.estado !== "cancelado").map(p => ({
      id: p.id, nivel: 0, label: (p.codigo ? p.codigo + " · " : "") + p.nombre,
      resp: nombreDe ? nombreDe(p.responsable_id) : "", por: null,
      ini: p.fecha_inicio || p.fecha_fin_obj, fin: p.fecha_fin_obj || p.fecha_inicio,
      av: Math.round(p.avance_pct || 0), hito: false,
      done: p.estado === "completado", atr: atrasado(p), obj: p, esProy: true
    }))
  } else {
    const tp = tareas.filter(t => t.proyecto_id === ganttProyId)
    const hijosDe = pid => tp.filter(t => t.tarea_padre_id === pid)
    const walk = (lista, nivel) => lista.forEach(t => {
      filas.push({
        id: t.id, nivel, label: (t.es_hito ? "◆ " : "") + t.titulo,
        resp: nombreDe ? nombreDe(t.responsable_id) : "",
        por: t.asignado_por_id && t.asignado_por_id !== t.responsable_id && nombreDe ? nombreDe(t.asignado_por_id) : null,
        ini: t.fecha_inicio || t.fecha_vencimiento, fin: t.fecha_vencimiento || t.fecha_inicio,
        av: Math.round(t.avance_pct || 0), hito: !!t.es_hito,
        done: t.estado === "completada",
        atr: t.fecha_vencimiento && t.fecha_vencimiento < hoy() && t.estado !== "completada",
        obj: t, esProy: false
      })
      walk(hijosDe(t.id), nivel + 1)
    })
    walk(tp.filter(t => !t.tarea_padre_id), 0)
  }

  const conFecha = filas.filter(f => f.ini && f.fin)
  const sinFecha = filas.filter(f => !f.ini && !f.fin)

  let cuerpo = null
  if (!conFecha.length) {
    cuerpo = <div style={{ textAlign: "center", padding: 40, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13 }}>
      {ganttProyId ? "Este proyecto no tiene tareas con fechas. Asigna fechas de inicio y vencimiento para verlas en la Gantt." : "No hay proyectos con fechas definidas."}
    </div>
  } else {
    let minS = conFecha[0].ini, maxS = conFecha[0].fin
    conFecha.forEach(f => { if (f.ini < minS) minS = f.ini; if (f.fin > maxS) maxS = f.fin })
    const min = dISO(minS); min.setDate(min.getDate() - 3)
    const max = dISO(maxS); max.setDate(max.getDate() + 3)
    const total = Math.max(dif(min.toISOString(), max.toISOString()), 1)
    const pos = d => Math.min(Math.max(dif(min.toISOString(), d) / total * 100, 0), 100)

    const meses = []
    let c = new Date(min.getFullYear(), min.getMonth(), 1)
    while (c <= max) {
      const finMes = new Date(c.getFullYear(), c.getMonth() + 1, 0)
      const a = c < min ? min : c, b = finMes > max ? max : finMes
      meses.push({ l: c.toLocaleDateString("es-CL", { month: "short" }) + " " + String(c.getFullYear()).slice(2), w: (dif(a.toISOString(), b.toISOString()) + 1) / total * 100 })
      c = new Date(c.getFullYear(), c.getMonth() + 1, 1)
    }
    const h = hoy()
    const hoyPct = (h >= fechaLocal(min) && h <= fechaLocal(max)) ? pos(h) : null
    const wLbl = isMobile ? 130 : 210

    cuerpo = (
      <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <div style={{ minWidth: isMobile ? 680 : 0 }}>
            {/* Header de meses */}
            <div style={{ display: "flex", borderBottom: "1px solid #eceef3", background: "#f8f9fc", position: "relative" }}>
              {hoyPct !== null && <span style={{ position: "absolute", left: "calc(" + wLbl + "px + (100% - " + wLbl + "px) * " + (hoyPct / 100) + " - 14px)", top: 4, fontSize: 8.5, fontWeight: 800, color: "#fff", background: "#E24B4A", borderRadius: 4, padding: "1px 5px", zIndex: 3 }}>HOY</span>}
              <div style={{ width: wLbl, flexShrink: 0, padding: "8px 12px", fontSize: 11, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase" }}>{ganttProyId ? "Tarea" : "Proyecto"}</div>
              <div style={{ flex: 1, display: "flex" }}>
                {meses.map((m, i) => <div key={i} style={{ width: m.w + "%", padding: "8px 6px", fontSize: 10, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase", borderLeft: "1px solid #eceef3", whiteSpace: "nowrap", overflow: "hidden" }}>{m.l}</div>)}
              </div>
            </div>
            {/* Filas */}
            {conFecha.map(f => {
              const izq = pos(f.ini)
              const ancho = Math.max((dif(f.ini, f.fin) + 1) / total * 100, 1.2)
              const bg = f.done ? "#cde8cf" : f.atr ? "#F5C4B3" : "#c2d1ec"
              const fill = f.done ? "#34C759" : f.atr ? "#D85A30" : NAVY
              return (
                <div key={f.id} style={{ display: "flex", alignItems: "center", borderTop: "1px solid #f0f1f5", cursor: (f.esProy ? onEditarProyecto : onEditarTarea) ? "pointer" : "default" }}
                  onClick={() => { if (f.esProy && onEditarProyecto) onEditarProyecto(f.obj); else if (!f.esProy && onEditarTarea) onEditarTarea(f.obj) }}
                  className="pmo-tr">
                  <div style={{ width: wLbl, flexShrink: 0, padding: "5px 12px", paddingLeft: 12 + f.nivel * 16, overflow: "hidden" }} title={f.label + (f.resp && f.resp !== "—" ? " · " + f.resp : "")}>
                    <div style={{ fontSize: 12, color: "#1C1C1E", fontWeight: f.nivel === 0 ? 600 : 400, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{f.label}</div>
                    {f.resp && f.resp !== "—" && <div style={{ fontSize: 10, color: "#8E8E93", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>👤 {f.resp}{f.por ? " · por " + f.por : ""}</div>}
                  </div>
                  <div style={{ flex: 1, position: "relative", height: 36 }}>
                    {hoyPct !== null && <div style={{ position: "absolute", left: hoyPct + "%", top: 0, bottom: 0, width: 2, background: "#E24B4A", opacity: 0.6, zIndex: 2 }} />}
                    {f.hito ? (
                      <span title={fFecha(f.fin)} style={{ position: "absolute", left: "calc(" + pos(f.fin) + "% - 6px)", top: 12, width: 12, height: 12, background: f.done ? "#34C759" : "#BA7517", transform: "rotate(45deg)", zIndex: 1 }} />
                    ) : (
                      <>
                        <div title={fFecha(f.ini) + " → " + fFecha(f.fin) + " · " + f.av + "%"} style={{ position: "absolute", left: izq + "%", width: ancho + "%", top: 9, height: 18, borderRadius: 5, background: bg, overflow: "hidden", zIndex: 1, boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.06)" }}>
                          <div style={{ width: f.av + "%", height: "100%", background: fill }} />
                          {ancho > 9 && <span style={{ position: "absolute", left: 6, top: 0, lineHeight: "18px", fontSize: 10, fontWeight: 800, color: f.av > 45 ? "#fff" : "#1C1C1E", textShadow: f.av > 45 ? "0 1px 2px rgba(0,0,0,0.25)" : "none" }}>{f.av}%</span>}
                        </div>
                        {(izq + ancho) < 88 && <span style={{ position: "absolute", left: "calc(" + (izq + ancho) + "% + 6px)", top: 11, fontSize: 9.5, color: f.atr ? "#A32D2D" : "#AEAEB2", fontWeight: 700, whiteSpace: "nowrap", zIndex: 1 }}>{fFecha(f.fin)}</span>}
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {!fijo && <select value={ganttProyId} onChange={e => setGanttProyId(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, flex: "1 1 260px", maxWidth: 460 }}>
          <option value="">— Portafolio (todos los proyectos) —</option>
          {proyectos.filter(p => p.estado !== "cancelado").map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
        </select>}
        <div style={{ display: "flex", gap: 12, fontSize: 11, color: "#8E8E93", flexWrap: "wrap" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: NAVY }} /> En curso</span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "#D85A30" }} /> Atrasado</span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "#34C759" }} /> Completado</span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 9, height: 9, background: "#BA7517", transform: "rotate(45deg)", display: "inline-block" }} /> Hito</span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 2, height: 11, background: "#E24B4A", display: "inline-block" }} /> Hoy</span>
        </div>
      </div>
      {cuerpo}
      {sinFecha.length > 0 && (
        <div style={{ marginTop: 10, fontSize: 12, color: "#854F0B", background: "#fdf3e6", border: "1px solid #f3dfc0", borderRadius: 9, padding: "8px 12px" }}>
          ⚠ {sinFecha.length} {ganttProyId ? "tarea(s)" : "proyecto(s)"} sin fechas no aparecen en la carta: {sinFecha.slice(0, 4).map(f => f.label).join(", ")}{sinFecha.length > 4 ? "…" : ""}
        </div>
      )}
    </>
  )
}

/* ═══ PANEL DE ENTREGABLES ═══ */
function EntregablesPanel({ entregables, proyectos, tareas, nombreDe, nombreProy, isMobile, loading, fProy, setFProy, fEstado, setFEstado, puedeCrear, puedeSubir, puedeAprobar, onNuevo, onEntregar, onRevisar, fijoProy }) {
  const tituloTarea = id => (tareas.find(t => t.id === id) || {}).titulo || ""
  const h = hoy()
  const vencido = e => e.fecha_limite && e.fecha_limite < h && (e.estado === "pendiente" || e.estado === "rechazado")
  const scopeEnt = fijoProy ? entregables.filter(x => x.proyecto_id === fijoProy) : entregables
  const lista = scopeEnt.filter(e =>
    (fijoProy || !fProy || e.proyecto_id === fProy) &&
    (!fEstado || (fEstado === "vencido" ? vencido(e) : e.estado === fEstado))
  )
  const k = {
    pend: scopeEnt.filter(e => e.estado === "pendiente").length,
    rev: scopeEnt.filter(e => e.estado === "entregado").length,
    apr: scopeEnt.filter(e => e.estado === "aprobado").length,
    venc: scopeEnt.filter(vencido).length
  }
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(4,1fr)", gap: 10, marginBottom: 14 }}>
        <KpiCard l="Pendientes" v={k.pend} sub="por entregar" c="#5F5E5A" />
        <KpiCard l="Por revisar" v={k.rev} sub="esperando aprobación" c="#0C447C" />
        <KpiCard l="Aprobados" v={k.apr} sub="verificados" c="#3B6D11" />
        <KpiCard l="Vencidos" v={k.venc} sub="fuera de plazo sin entregar" c="#A32D2D" />
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {!fijoProy && <select value={fProy} onChange={e => setFProy(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, flex: "1 1 220px", maxWidth: 380 }}>
          <option value="">Todos los proyectos</option>
          {proyectos.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
        </select>}
        <select value={fEstado} onChange={e => setFEstado(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, width: "auto" }}>
          <option value="">Todos los estados</option>
          {Object.entries(EESTADOS).map(([kk, es]) => <option key={kk} value={kk}>{es.l}</option>)}
          <option value="vencido">⚠ Vencidos</option>
        </select>
        {puedeCrear && <Bt v="pri" sm ic="➕" onClick={onNuevo}>Definir entregable</Bt>}
      </div>
      {loading && <div style={{ textAlign: "center", padding: 40, color: "#8E8E93", fontSize: 13 }}>Cargando...</div>}
      {!loading && !lista.length && (
        <div style={{ textAlign: "center", padding: 40, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13 }}>
          No hay entregables en este filtro. Define el primero: qué evidencia se espera, de qué proyecto y para cuándo.
        </div>
      )}
      {!loading && lista.length > 0 && isMobile && (
        <div style={{ display: "grid", gap: 8 }}>
          {lista.map(e => {
            const es = EESTADOS[e.estado] || EESTADOS.pendiente
            const vc = vencido(e)
            return (
              <div key={e.id} style={{ background: "#fff", border: "1px solid #eceef3", borderRadius: 12, padding: "10px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E", lineHeight: 1.3 }}>{e.nombre}</span>
                  <Bd c={es.c} bg={es.bg}>{es.l}</Bd>
                </div>
                <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 4 }}>{nombreProy(e.proyecto_id)}{e.tarea_id ? " · ↳ " + tituloTarea(e.tarea_id) : ""}</div>
                <div style={{ fontSize: 11.5, color: vc ? "#A32D2D" : "#8E8E93", fontWeight: vc ? 700 : 400, marginTop: 2 }}>{ETIPOS[e.tipo] || e.tipo} · límite {fFecha(e.fecha_limite)}{vc ? " ⚠" : ""}{e.entregado_por ? " · entregó " + nombreDe(e.entregado_por) : ""}</div>
                {e.comentario_verificacion && <div style={{ fontSize: 11.5, color: e.estado === "rechazado" ? "#A32D2D" : "#8E8E93", marginTop: 3 }}>{e.comentario_verificacion}</div>}
                <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center" }}>
                  {e.archivo_url && <a href={e.archivo_url} target="_blank" rel="noreferrer" style={{ fontSize: 12, fontWeight: 700, color: "#185FA5", textDecoration: "none" }}>🔗 Ver adjunto</a>}
                  <span style={{ flex: 1 }} />
                  {puedeSubir && (e.estado === "pendiente" || e.estado === "rechazado") && e.tipo !== "aprobacion" && <Bt v="pri" sm onClick={() => onEntregar(e)}>Entregar</Bt>}
                  {puedeAprobar && (e.estado === "entregado" || (e.tipo === "aprobacion" && e.estado === "pendiente")) && <Bt v="amb" sm onClick={() => onRevisar(e)}>Revisar</Bt>}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {!loading && lista.length > 0 && !isMobile && (
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
              <thead><tr style={{ background: "#f8f9fc" }}>
                <th className="pmo-th" style={{ cursor: "default" }}>Entregable</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Proyecto / Tarea</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Tipo</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Límite</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Entregado</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Estado</th>
                <th className="pmo-th" style={{ cursor: "default", width: 170 }}>Acciones</th>
              </tr></thead>
              <tbody>
                {lista.map(e => {
                  const es = EESTADOS[e.estado] || EESTADOS.pendiente
                  const vc = vencido(e)
                  return (
                    <tr key={e.id} className="pmo-tr">
                      <td className="pmo-td">
                        <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E" }}>{e.nombre}</div>
                        {e.comentario_verificacion && <div style={{ fontSize: 11, color: e.estado === "rechazado" ? "#A32D2D" : "#AEAEB2", maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={e.comentario_verificacion}>💬 {e.comentario_verificacion}</div>}
                      </td>
                      <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C" }}>
                        <div style={{ whiteSpace: "nowrap", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>{nombreProy(e.proyecto_id)}</div>
                        {e.tarea_id && <div style={{ fontSize: 11, color: "#AEAEB2", whiteSpace: "nowrap", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>↳ {tituloTarea(e.tarea_id)}</div>}
                      </td>
                      <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "nowrap" }}>{ETIPOS[e.tipo] || e.tipo}</td>
                      <td className="pmo-td" style={{ fontSize: 12, color: vc ? "#A32D2D" : "#8E8E93", fontWeight: vc ? 700 : 400, whiteSpace: "nowrap" }}>{fFecha(e.fecha_limite)}{vc && " ⚠"}</td>
                      <td className="pmo-td" style={{ fontSize: 11, color: "#8E8E93", whiteSpace: "nowrap" }}>{e.entregado_por ? nombreDe(e.entregado_por) + " · " + fFecha(e.fecha_entrega) : "—"}</td>
                      <td className="pmo-td"><Bd c={es.c} bg={es.bg}>{es.l}</Bd></td>
                      <td className="pmo-td">
                        <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                          {e.archivo_url && <a href={e.archivo_url} target="_blank" rel="noreferrer" title="Ver adjunto" style={{ fontSize: 14, textDecoration: "none" }}>🔗</a>}
                          {puedeSubir && (e.estado === "pendiente" || e.estado === "rechazado") && e.tipo !== "aprobacion" && <Bt v="pri" sm onClick={() => onEntregar(e)}>Entregar</Bt>}
                          {puedeAprobar && (e.estado === "entregado" || (e.tipo === "aprobacion" && e.estado === "pendiente")) && <Bt v="amb" sm onClick={() => onRevisar(e)}>Revisar</Bt>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}


/* ═══ WORKSPACE DE PROYECTO — expediente con bitácora, tareas, gantt, entregables e informe ═══ */
function ProyectoDetalle({ p, subTab, setSubTab, onBack, tareas, entregables, chkMap, misTareas, nombreDe, nombreProy, isMobile, loading, puedeTareas, puedeSubirEnt, puedeAprobarEnt, onEditarProyecto, onNuevaTarea, onEditarTarea, onAvance, onRapida, onNuevoEnt, onEntregar, onRevisar, fEstadoEnt, setFEstadoEnt,
  salud, reusP = [], temasP = [], estadoTema, vencidoTema, onAbrirActa, onNuevaReunion, onCambiarEstado, onInforme, onCopiarLink, onComentar, asuP = [], onAbrirAsunto }) {
  const [bit, setBit] = useState([])
  const [bitLoad, setBitLoad] = useState(false)
  const [bitTick, setBitTick] = useState(0)
  const [coment, setComent] = useState("")
  const [comBusy, setComBusy] = useState(false)
  const [soloCom, setSoloCom] = useState(false)
  const publicar = async () => {
    const x = coment.trim()
    if (!x || !onComentar || comBusy) return
    setComBusy(true)
    try { if (await onComentar(p, x)) { setComent(""); setBitTick(v => v + 1) } } catch (e) { } finally { setComBusy(false) }
  }
  useEffect(() => {
    let cancel = false
    const load = async () => {
      setBitLoad(true)
      try {
        const { data } = await supabase.from('pmo_bitacora').select('*').eq('proyecto_id', p.id).order('created_at', { ascending: false }).limit(80)
        if (!cancel) setBit(data || [])
      } catch (e) { if (!cancel) setBit([]) } finally { if (!cancel) setBitLoad(false) }
    }
    load()
    return () => { cancel = true }
  }, [p.id, tareas, entregables, bitTick])
  const bitVis = soloCom ? bit.filter(b => b.tipo === "comentario") : bit
  const secT = { fontSize: 12, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 6 }

  const tp = tareas.filter(t => t.proyecto_id === p.id)
  const ep = entregables.filter(e => e.proyecto_id === p.id)
  const ar = AREAS[p.area] || { l: p.area || "—", c: "#5F5E5A", bg: "#F2F2F7" }
  const es = ESTADOS[p.estado] || { l: p.estado || "—", c: "#5F5E5A", dot: "#8E8E93" }
  const av = Math.round(p.avance_pct || 0)
  const atr = atrasado(p)
  const h = hoy()
  const st = {
    tot: tp.length,
    comp: tp.filter(t => t.estado === "completada").length,
    venc: tp.filter(t => t.fecha_vencimiento && t.fecha_vencimiento < h && t.estado !== "completada").length,
    entPend: ep.filter(e => e.estado === "pendiente" || e.estado === "rechazado").length,
    entRev: ep.filter(e => e.estado === "entregado").length,
    entApr: ep.filter(e => e.estado === "aprobado").length
  }

  return (
    <>
      {/* Cabecera del expediente */}
      <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", padding: "14px 16px", marginBottom: 12 }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <button onClick={onBack} title="Volver" style={{ width: 34, height: 34, borderRadius: 9, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 15, color: NAVY, flexShrink: 0 }}>←</button>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, color: "#8E8E93", fontFamily: "ui-monospace,Menlo,monospace" }}>{p.codigo || p.id}</span>
              <Bd c={ar.c} bg={ar.bg}>{ar.l}</Bd>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: es.dot }} />
                <span style={{ fontSize: 12, color: es.c, fontWeight: 600 }}>{es.l}</span>
              </span>
              {atr && <span style={{ fontSize: 11, color: "#A32D2D", fontWeight: 700 }}>⚠ Atrasado</span>}
              {salud && salud.k !== "cerrado" && <span title={salud.motivos.join(" · ") || "Sin alertas"} style={{ fontSize: 10.5, fontWeight: 800, color: SALUD[salud.k].c, background: SALUD[salud.k].bg, borderRadius: 999, padding: "2px 9px" }}>● Salud: {SALUD[salud.k].l}</span>}
            </div>
            <div style={{ fontSize: isMobile ? 16 : 19, fontWeight: 700, color: "#1C1C1E", letterSpacing: "-0.01em", margin: "3px 0 4px" }}>{p.nombre}</div>
            <div style={{ fontSize: 12, color: "#8E8E93", display: "flex", gap: 14, flexWrap: "wrap" }}>
              <span>👤 {nombreDe(p.responsable_id)}</span>
              {p.patrocinador_id && <span>🏛 Patrocina: {nombreDe(p.patrocinador_id)}</span>}
              <span>📅 {fFecha(p.fecha_inicio)} → {fFecha(p.fecha_fin_obj)}</span>
            </div>
            {salud && ["riesgo", "critico"].includes(salud.k) && (
              <div style={{ fontSize: 11.5, color: SALUD[salud.k].c, marginTop: 6, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span>⚠ {salud.motivos.join(" · ")}</span>
                {onCambiarEstado && ["aprobado", "en_curso"].includes(p.estado) && (
                  <button onClick={() => onCambiarEstado(p, "en_riesgo", "salud calculada: " + salud.motivos.join(", "))} style={{ border: "none", background: SALUD[salud.k].bg, color: SALUD[salud.k].c, borderRadius: 7, padding: "3px 10px", fontSize: 11.5, fontWeight: 800, cursor: "pointer" }}>Marcar "En riesgo"</button>
                )}
              </div>
            )}
            {salud && salud.k === "ok" && p.estado === "en_riesgo" && onCambiarEstado && (
              <div style={{ fontSize: 11.5, color: "#27500A", marginTop: 6, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span>Las tareas están al día.</span>
                <button onClick={() => onCambiarEstado(p, "en_curso", "tareas al día")} style={{ border: "none", background: "#E1F5EE", color: "#27500A", borderRadius: 7, padding: "3px 10px", fontSize: 11.5, fontWeight: 800, cursor: "pointer" }}>Volver a "En curso"</button>
              </div>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
            <div style={{ width: 120 }}>
              <div style={{ fontSize: 10, color: "#8E8E93", marginBottom: 3, textAlign: "right" }}>Avance {av}%</div>
              <div style={{ height: 7, borderRadius: 999, background: "#eceef3", overflow: "hidden" }}>
                <div style={{ width: av + "%", height: "100%", background: NAVY }} />
              </div>
            </div>
            {onInforme && <button onClick={() => onInforme(p)} title="Informe de estado en PDF" style={{ height: 32, borderRadius: 8, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 12, color: NAVY, fontWeight: 700, padding: "0 10px", whiteSpace: "nowrap" }}>📄 Informe</button>}
            {onCopiarLink && <button onClick={() => onCopiarLink(p)} title="Copiar el enlace directo a este proyecto" style={{ width: 32, height: 32, borderRadius: 8, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 13 }}>🔗</button>}
            {onEditarProyecto && <button onClick={() => onEditarProyecto(p)} title="Editar proyecto" style={{ width: 32, height: 32, borderRadius: 8, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 14, color: NAVY }}>✎</button>}
          </div>
        </div>
      </div>

      {/* Sub-navegación del expediente */}
      <div style={{ display: "flex", gap: 3, marginBottom: 14, background: "#e6e8f2", borderRadius: 10, padding: 3, overflowX: "auto" }}>
        {SUBTABS.map(t => (
          <button key={t.k} onClick={() => setSubTab(t.k)} style={{
            flex: isMobile ? "0 0 auto" : 1, padding: "8px 12px", borderRadius: 8, fontSize: 13, fontWeight: 600,
            border: "none", cursor: "pointer", whiteSpace: "nowrap",
            background: subTab === t.k ? "#fff" : "transparent",
            color: subTab === t.k ? NAVY : "#7c839a",
            boxShadow: subTab === t.k ? "0 1px 3px rgba(0,0,0,0.08)" : "none",
            display: "flex", alignItems: "center", justifyContent: "center", gap: 6
          }}><span>{t.ic}</span><span>{t.l}</span></button>
        ))}
      </div>

      {/* RESUMEN: ficha + bitácora del expediente */}
      {subTab === "resumen" && (
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <div>
            {(p.objetivo || p.descripcion) && (
              <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", padding: "13px 15px", marginBottom: 12 }}>
                {p.objetivo && <><div style={{ fontSize: 11, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase", marginBottom: 4 }}>Objetivo</div>
                <div style={{ fontSize: 13, color: "#1C1C1E", lineHeight: 1.5, marginBottom: p.descripcion ? 12 : 0 }}>{p.objetivo}</div></>}
                {p.descripcion && <><div style={{ fontSize: 11, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase", marginBottom: 4 }}>Descripción</div>
                <div style={{ fontSize: 13, color: "#3A3A3C", lineHeight: 1.5 }}>{p.descripcion}</div></>}
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 8, marginBottom: 12 }}>
              <KpiCard l="Tareas" v={st.comp + "/" + st.tot} sub="completadas" c={NAVY} />
              <KpiCard l="Vencidas" v={st.venc} sub="requieren acción" c={st.venc ? "#A32D2D" : "#8E8E93"} />
              <KpiCard l="Entregables" v={st.entApr + "/" + ep.length} sub={st.entRev + " por revisar"} c={st.entRev ? "#0C447C" : "#3B6D11"} />
            </div>
          </div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", padding: "13px 15px", maxHeight: 520, overflowY: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase" }}>Bitácora del proyecto</span>
              <span style={{ display: "inline-flex", background: "#eef0f7", borderRadius: 7, padding: 2, gap: 2 }}>
                {[[false, "Todo"], [true, "💬 Comentarios"]].map(([v, l]) => (
                  <button key={l} onClick={() => setSoloCom(v)} style={{ border: "none", cursor: "pointer", borderRadius: 6, padding: "3px 9px", fontSize: 11, fontWeight: 700, background: soloCom === v ? "#fff" : "transparent", color: soloCom === v ? NAVY : "#7c839a" }}>{l}</button>
                ))}
              </span>
            </div>
            {onComentar && (
              <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                <input value={coment} onChange={e => setComent(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); publicar() } }}
                  placeholder="Escribe una novedad, decisión o comentario del proyecto…" style={{ ...css.input, padding: "7px 10px", fontSize: 12.5, flex: 1 }} />
                <Bt v="pri" sm dis={!coment.trim() || comBusy} onClick={publicar}>{comBusy ? "..." : "Publicar"}</Bt>
              </div>
            )}
            {bitLoad && !bit.length && <div style={{ fontSize: 12, color: "#8E8E93" }}>Cargando...</div>}
            {!bitLoad && !bitVis.length && <div style={{ fontSize: 12, color: "#AEAEB2" }}>{soloCom ? "Aún no hay comentarios en este proyecto." : "Sin movimientos registrados aún."}</div>}
            {bitVis.map(b => (
              <div key={b.id} style={{ display: "flex", gap: 8, padding: "7px 0", borderTop: "1px solid #f0f1f5", alignItems: "flex-start" }}>
                <span style={{ fontSize: 13, lineHeight: "18px" }}>{BIT_IC[b.tipo] || "•"}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, color: b.tipo === "comentario" ? "#1C1C1E" : "#3A3A3C", fontWeight: b.tipo === "comentario" ? 600 : 400, whiteSpace: "pre-wrap" }}>{b.contenido}</div>
                  <div style={{ fontSize: 10, color: "#AEAEB2", marginTop: 1 }}>{fFechaHora(b.created_at)} · {nombreDe(b.autor_id)}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAREAS del proyecto */}
      {subTab === "tareas" && (
        <TareasPanel fijo isMobile={isMobile} proyectos={[]} tareasProyecto={tp} misTareas={misTareas}
          tareaVista="proyecto" setTareaVista={() => { }} tareaProyId={p.id} setTareaProyId={() => { }}
          nombreDe={nombreDe} nombreProy={nombreProy} puedeTareas={puedeTareas} loading={loading}
          onNueva={onNuevaTarea} onEditar={onEditarTarea} onAvance={onAvance} onRapida={onRapida} chkMap={chkMap} />
      )}

      {/* GANTT del proyecto (con responsables visibles) */}
      {subTab === "gantt" && (
        <GanttPanel fijo proyectos={[]} tareas={tareas} ganttProyId={p.id} setGanttProyId={() => { }}
          isMobile={isMobile} onEditarTarea={onEditarTarea} onEditarProyecto={null} nombreDe={nombreDe} />
      )}

      {/* ENTREGABLES del proyecto */}
      {subTab === "entregables" && (
        <EntregablesPanel fijoProy={p.id} entregables={entregables} proyectos={[]} tareas={tareas} nombreDe={nombreDe} nombreProy={nombreProy}
          isMobile={isMobile} loading={loading} fProy="" setFProy={() => { }} fEstado={fEstadoEnt} setFEstado={setFEstadoEnt}
          puedeCrear={puedeTareas} puedeSubir={puedeSubirEnt} puedeAprobar={puedeAprobarEnt}
          onNuevo={onNuevoEnt} onEntregar={onEntregar} onRevisar={onRevisar} />
      )}

      {/* REUNIONES del proyecto: compromisos ligados y sesiones */}
      {subTab === "reuniones" && (() => {
        const est = t => (estadoTema ? estadoTema(t) : (t.estado || "no_iniciado"))
        const venc = t => (vencidoTema ? vencidoTema(t) : false)
        const ab = temasP.filter(t => !TEMA_CERRADOS.includes(est(t)))
        const nVen = ab.filter(venc).length
        const cum = temasP.filter(t => est(t) === "cumplido").length
        const exig = temasP.filter(t => t.responsable_id && !["aprobada", "permanente"].includes(est(t))).length
        const tasa = exig ? Math.round(100 * cum / exig) : null
        const rk = t => venc(t) ? 0 : t.fecha_compromiso ? 1 : 2
        const abOrd = [...ab].sort((a, b) => rk(a) - rk(b) || String(a.fecha_compromiso || "9999").localeCompare(String(b.fecha_compromiso || "9999")))
        const cerr = temasP.length - ab.length
        const reuDe = id => reusP.find(r => r.id === id)
        const nProg = reusP.filter(r => estadoReu(r) === "programada").length
        return (<>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(4,1fr)", gap: 8, marginBottom: 12 }}>
            <KpiCard l="Reuniones" v={reusP.length - nProg} sub={nProg ? "realizadas · " + nProg + " agendada(s)" : "realizadas"} c={NAVY} />
            <KpiCard l="Compromisos abiertos" v={ab.length} sub="del proyecto" c="#0C447C" />
            <KpiCard l="Vencidos" v={nVen} sub="fuera de plazo" c={nVen ? "#A32D2D" : "#8E8E93"} />
            <KpiCard l="Cumplimiento" v={tasa === null ? "—" : tasa + "%"} sub="cumplidos / exigibles" c={tasa === null ? "#8E8E93" : tasa >= 80 ? "#3B6D11" : tasa >= 50 ? "#854F0B" : "#A32D2D"} />
          </div>
          {onNuevaReunion && (
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginBottom: 10, flexWrap: "wrap" }}>
              <Bt v="gry" sm ic="📅" onClick={() => onNuevaReunion("agendar")}>Agendar reunión</Bt>
              <Bt v="pri" sm ic="➕" onClick={() => onNuevaReunion("realizada")}>Registrar reunión</Bt>
            </div>
          )}
          {asuP.length > 0 && (<>
            <div style={secT}>📂 Asuntos del proyecto ({asuP.length})</div>
            <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden", marginBottom: 14 }}>
              {asuP.map(({ a, s }) => {
                const S = ASU_SALUD[s.k] || ASU_SALUD.ok
                return (
                  <div key={a.id} onClick={() => onAbrirAsunto && onAbrirAsunto(a)} className="pmo-tr" style={{ display: "flex", gap: 10, alignItems: "center", padding: "10px 13px", borderTop: "1px solid #f0f1f5", cursor: "pointer" }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: S.c, flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.titulo}</div>
                      <div style={{ fontSize: 11, color: "#8E8E93" }}>👤 {nombreDe(a.responsable_id)} · {s.cerr}/{s.tot} bajadas cerradas{s.ven ? " · ⚠ " + s.ven + " vencida(s)" : ""}{a.fecha_objetivo ? " · objetivo " + fFecha(a.fecha_objetivo) : ""}</div>
                    </div>
                    <span title={s.motivos.join(" · ") || "Sin alertas"} style={{ fontSize: 10.5, fontWeight: 800, color: S.c, background: S.bg, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap" }}>{S.l}</span>
                  </div>
                )
              })}
            </div>
          </>)}
          <div style={secT}>Compromisos abiertos ({ab.length})</div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden", marginBottom: 8 }}>
            {abOrd.map(t => {
              const r = reuDe(t.reunion_id), vc = venc(t)
              const ec = TEMA_ESTADOS[est(t)] || TEMA_ESTADOS.no_iniciado
              return (
                <div key={t.id} onClick={() => r && onAbrirActa && onAbrirActa(r, t)} className="pmo-tr" style={{ display: "flex", gap: 10, alignItems: "center", padding: "10px 13px", borderTop: "1px solid #f0f1f5", cursor: r ? "pointer" : "default" }}>
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: ec.dot, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.tema || t.acuerdo}</div>
                    <div style={{ fontSize: 11, color: "#8E8E93", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>👤 {nombreDe(t.responsable_id)}{r ? " · 🗓 " + r.titulo + " (" + fFecha(r.fecha) + ")" : ""}</div>
                  </div>
                  <span style={{ fontSize: 12, color: vc ? "#A32D2D" : "#8E8E93", fontWeight: vc ? 700 : 400, whiteSpace: "nowrap" }}>{t.fecha_compromiso ? (vc ? "⚠ " : "") + fFecha(t.fecha_compromiso) : "sin plazo"}</span>
                </div>
              )
            })}
            {!ab.length && <div style={{ padding: 14, fontSize: 12.5, color: "#AEAEB2" }}>{temasP.length ? "Sin compromisos abiertos." : "Ningún acuerdo de reunión apunta a este proyecto todavía."}</div>}
          </div>
          {cerr > 0 && <div style={{ fontSize: 11.5, color: "#8E8E93", marginBottom: 14 }}>✔ {cerr} acuerdo(s) cerrado(s): cumplidos, decisiones o estándares.</div>}
          <div style={{ ...secT, marginTop: cerr > 0 ? 0 : 14 }}>Reuniones ({reusP.length})</div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
            {reusP.map(r => {
              const prog = estadoReu(r) === "programada"
              const n = temasP.filter(t => t.reunion_id === r.id).length
              return (
                <div key={r.id} onClick={() => onAbrirActa && onAbrirActa(r)} className="pmo-tr" style={{ display: "flex", gap: 10, alignItems: "center", padding: "10px 13px", borderTop: "1px solid #f0f1f5", cursor: "pointer" }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: prog ? "#854F0B" : "#3A3A3C", width: 78, flexShrink: 0, whiteSpace: "nowrap" }}>{prog ? "📅 " : ""}{fFecha(r.fecha)}</span>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.titulo}</span>
                  <span style={{ fontSize: 11.5, color: "#8E8E93", whiteSpace: "nowrap" }}>{prog ? "agendada" : n + " acuerdo(s)"}</span>
                </div>
              )
            })}
            {!reusP.length && <div style={{ padding: 14, fontSize: 12.5, color: "#AEAEB2" }}>Este proyecto aún no tiene reuniones. Al registrarla o agendarla desde aquí, sus acuerdos quedan ligados al proyecto.</div>}
          </div>
        </>)
      })()}

      {/* INFORME del proyecto */}
      {subTab === "informe" && (
        <InformesPanel fijoProy={p.id} tareas={tareas} proyectos={[]} nombreDe={nombreDe} isMobile={isMobile} />
      )}
    </>
  )
}

/* ═══ PANEL DE REUNIONES — actas y seguimiento de acuerdos ═══ */
function ReunionesPanel({ reuniones, temas, tareas, nombreDe, nombreProy, isMobile, loading, puedeCrear, estadoTema, onNueva, onAgendar, onAbrir, onImportar }) {
  const [soloPend, setSoloPend] = useState(false)
  const [fAreaR, setFAreaR] = useState("")   // "" todas · "_sin" transversales · clave de AREAS
  const pasaArea = x => !fAreaR || (fAreaR === "_sin" ? !x.raiz.area : x.raiz.area === fAreaR)
  /* Agrupar por serie: cada raíz con su cadena de sesiones */
  const series = useMemo(() => {
    const raices = reuniones.filter(r => !r.reunion_padre_id)
    return raices.map(raiz => {
      const cadena = [raiz]; let cur = raiz, guard = 0
      while (guard++ < 100) { const c = reuniones.find(x => x.reunion_padre_id === cur.id); if (!c) break; cadena.push(c); cur = c }
      const ids = new Set(cadena.map(x => x.id))
      const ts = temas.filter(t => ids.has(t.reunion_id))
      const conResp = ts.filter(t => t.responsable_id)
      const abiertos = conResp.filter(t => !TEMA_CERRADOS.includes(estadoTema(t)))
      const vencidos = abiertos.filter(t => t.fecha_compromiso && t.fecha_compromiso < hoy())
      const exigibles = conResp.filter(t => !["aprobada", "permanente"].includes(estadoTema(t)))
      const cumplidos = conResp.filter(t => estadoTema(t) === "cumplido")
      const ult = cadena[cadena.length - 1]
      const cad = (String(raiz.resumen || "").match(/^(SEMANAL|QUINCENAL|MENSUAL)/i) || [])[0] || null
      return { raiz, ult, n: cadena.length, abiertos: abiertos.length, vencidos: vencidos.length,
               tasa: exigibles.length ? Math.round(100 * cumplidos.length / exigibles.length) : null,
               cadencia: cad, esMesa: esMesaRaiz(raiz), futura: ult.fecha >= hoy() }
    })
  }, [reuniones, temas, tareas])
  const mesas = series.filter(x => x.esMesa).filter(pasaArea).sort((a, b) => (a.raiz.tipo === "directorio" ? 1 : 0) - (b.raiz.tipo === "directorio" ? 1 : 0) || String(a.ult.fecha).localeCompare(String(b.ult.fecha)))
  const trabajo = series.filter(x => !x.esMesa).filter(pasaArea).filter(x => !soloPend || x.abiertos > 0).sort((a, b) => String(b.ult.fecha).localeCompare(String(a.ult.fecha)))
  const compromisos = temas.filter(t => t.responsable_id)
  const cumplidos = compromisos.filter(t => estadoTema(t) === "cumplido")
  const seguibles = compromisos.filter(t => !["aprobada", "permanente"].includes(estadoTema(t)))
  const tasa = seguibles.length ? Math.round(100 * cumplidos.length / seguibles.length) : null
  // Sesiones agendadas (aún no realizadas), de la más próxima a la más lejana; las atrasadas primero
  const agendadas = reuniones.filter(r => estadoReu(r) === "programada").sort((a, b) => String(a.fecha + (a.hora || "")).localeCompare(String(b.fecha + (b.hora || ""))))
  const statsDe = r => {
    const ts = temas.filter(t => t.reunion_id === r.id)
    const acs = ts.filter(t => t.responsable_id)
    const cmp = acs.filter(t => estadoTema(t) === "cumplido")
    return { temas: ts.length, acuerdos: acs.length, cumplidos: cmp.length }
  }
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(4,1fr)", gap: 10, marginBottom: 14 }}>
        <KpiCard l="Reuniones" v={reuniones.length - agendadas.length} sub={agendadas.length ? "realizadas · " + agendadas.length + " agendada(s)" : "realizadas"} c={NAVY} />
        <KpiCard l="Compromisos" v={compromisos.length} sub="con propietario asignado" c="#185FA5" />
        <KpiCard l="Cumplidos" v={cumplidos.length} sub="verificados" c="#3B6D11" />
        <KpiCard l="Cumplimiento" v={tasa === null ? "—" : tasa + "%"} sub="cumplidos / exigibles" c={tasa === null ? "#8E8E93" : tasa >= 80 ? "#3B6D11" : tasa >= 50 ? "#854F0B" : "#A32D2D"} />
      </div>
      {/* ── SESIONES AGENDADAS ── */}
      {agendadas.length > 0 && (
        <div style={{ marginBottom: 18 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 8 }}>📅 Sesiones agendadas <span style={{ color: "#AEAEB2", fontWeight: 600 }}>· prepara la pauta y envía la citación</span></div>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fill, minmax(290px, 1fr))", gap: 8 }}>
            {agendadas.map(r => {
              const atr = r.fecha < hoy()
              return (
                <div key={r.id} onClick={() => onAbrir(r)} className="pmo-tr" style={{ background: "#fff", border: "1px solid " + (atr ? "#f2c4c4" : "#eceef3"), borderLeft: "3px solid " + (atr ? "#E24B4A" : "#f0b25a"), borderRadius: 12, padding: "10px 13px", cursor: "pointer" }}>
                  <div style={{ fontSize: 12, fontWeight: 800, color: atr ? "#A32D2D" : "#854F0B" }}>{fDiaRel(r.fecha)}{r.hora ? " · " + String(r.hora).slice(0, 5) : ""}{atr ? " · sin iniciar" : ""}</div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E", marginTop: 2 }}>{r.titulo}</div>
                  <div style={{ fontSize: 11, color: "#8E8E93", marginTop: 3 }}>
                    {(Array.isArray(r.asistentes) ? r.asistentes.length : 0)} convocado(s) · {pautaDe(r).length} tema(s) en pauta · <span style={{ color: r.citacion_enviada_en ? "#27500A" : "#854F0B", fontWeight: 700 }}>{r.citacion_enviada_en ? "✓ citación enviada" : "citación pendiente"}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* ── MESAS DE GOBIERNO Y COMITÉS ── */}
      {mesas.length > 0 && (
        <>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 8 }}>🏛 Mesas de gobierno y comités <span style={{ color: "#AEAEB2", fontWeight: 600 }}>· cadencia fija, compromisos que se arrastran</span></div>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fill, minmax(330px, 1fr))", gap: 10, marginBottom: 20 }}>
            {mesas.map(m => (
              <div key={m.raiz.id} onClick={() => onAbrir(m.ult)} className="pmo-tr" style={{ background: m.raiz.tipo === "directorio" ? "#1A1A2E" : "#fff", border: "1px solid " + (m.raiz.tipo === "directorio" ? "#1A1A2E" : "#eceef3"), borderRadius: 14, padding: "13px 15px", cursor: "pointer" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: m.raiz.tipo === "directorio" ? "#fff" : "#1C1C1E", lineHeight: 1.25 }}>{m.raiz.titulo}{AREAS[m.raiz.area] && <span style={{ marginLeft: 7, verticalAlign: "middle", fontSize: 9.5, fontWeight: 800, borderRadius: 6, padding: "2px 7px", color: AREAS[m.raiz.area].c, background: AREAS[m.raiz.area].bg }}>{AREAS[m.raiz.area].l}</span>}</div>
                  {m.cadencia && <span style={{ fontSize: 9.5, fontWeight: 800, color: m.raiz.tipo === "directorio" ? "#CADCFC" : NAVY, background: m.raiz.tipo === "directorio" ? "#26305a" : "#eef1f8", borderRadius: 6, padding: "2px 8px", whiteSpace: "nowrap" }}>{m.cadencia.toUpperCase()}</span>}
                </div>
                <div style={{ fontSize: 11.5, color: m.raiz.tipo === "directorio" ? "#9aa3bd" : "#8E8E93", marginTop: 3 }}>
                  Convoca {nombreDe(m.raiz.convocante_id)} · {m.n} sesión(es) · {m.futura ? "próxima" : "última"}: {fFecha(m.ult.fecha)}{m.ult.hora ? " " + m.ult.hora : ""}
                </div>
                <div style={{ display: "flex", gap: 7, alignItems: "center", marginTop: 9, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 11, fontWeight: 700, borderRadius: 999, padding: "2px 10px", background: m.abiertos ? "#E6F1FB" : "#F2F2F7", color: m.abiertos ? "#0C447C" : "#8E8E93" }}>{m.abiertos} abierto(s)</span>
                  {m.vencidos > 0 && <span style={{ fontSize: 11, fontWeight: 800, borderRadius: 999, padding: "2px 10px", background: "#FDEAEA", color: "#A32D2D" }}>⚠ {m.vencidos} vencido(s)</span>}
                  {m.tasa !== null && <span style={{ fontSize: 11, fontWeight: 700, color: m.raiz.tipo === "directorio" ? "#CADCFC" : (m.tasa >= 70 ? "#3B6D11" : m.tasa >= 40 ? "#854F0B" : "#A32D2D") }}>{m.tasa}% cumplimiento</span>}
                  <span style={{ flex: 1 }} />
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: m.raiz.tipo === "directorio" ? "#CADCFC" : NAVY }}>Abrir acta →</span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* ── REUNIONES DE TRABAJO (agrupadas por serie) ── */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
        <span style={{ fontSize: 12.5, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em" }}>💼 Reuniones de trabajo <span style={{ color: "#AEAEB2", fontWeight: 600 }}>· análisis, definiciones, 1:1 — sus compromisos pueden derivarse a una mesa</span></span>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <select value={fAreaR} onChange={e => setFAreaR(e.target.value)} title="Filtrar mesas y reuniones por área" style={{ ...css.select, padding: "5px 10px", fontSize: 12, width: "auto" }}>
            <option value="">Todas las áreas</option>
            {Object.entries(AREAS).map(([k, a]) => <option key={k} value={k}>{a.l}</option>)}
            <option value="_sin">Transversales</option>
          </select>
          <label style={{ fontSize: 11.5, color: "#5F5E5A", display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
            <input type="checkbox" checked={soloPend} onChange={e => setSoloPend(e.target.checked)} /> Solo con pendientes
          </label>
          {puedeCrear && <Bt v="gry" sm ic="⬆" onClick={onImportar}>Importar (Gemini)</Bt>}
          {puedeCrear && onAgendar && <Bt v="gry" sm ic="📅" onClick={onAgendar}>Agendar</Bt>}
          {puedeCrear && <Bt v="pri" sm ic="➕" onClick={onNueva}>Nueva reunión</Bt>}
        </div>
      </div>
      {loading && <div style={{ textAlign: "center", padding: 40, color: "#8E8E93", fontSize: 13 }}>Cargando...</div>}
      {!loading && !reuniones.length && (
        <div style={{ textAlign: "center", padding: 40, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13 }}>
          Aún no hay reuniones registradas. Registra la primera: acta, acuerdos y tareas derivadas en un solo paso.
        </div>
      )}
      {!loading && reuniones.length > 0 && isMobile && (
        <div style={{ display: "grid", gap: 8 }}>
          {trabajo.map(x => {
            const prog = estadoReu(x.ult) === "programada"
            return (
              <div key={x.raiz.id} onClick={() => onAbrir(x.ult)} style={{ background: "#fff", border: "1px solid #eceef3", borderRadius: 12, padding: "10px 13px", cursor: "pointer" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E", lineHeight: 1.3 }}>{x.raiz.titulo}</span>
                  <span style={{ fontSize: 11.5, color: prog ? "#854F0B" : "#8E8E93", fontWeight: prog ? 700 : 500, whiteSpace: "nowrap" }}>{prog ? "📅 " : ""}{fFecha(x.ult.fecha)}</span>
                </div>
                <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 3 }}>{x.n > 1 ? x.n + " sesiones · " : ""}convoca {nombreDe(x.raiz.convocante_id)}{x.raiz.proyecto_id ? " · 📋 " + nombreProy(x.raiz.proyecto_id) : ""}</div>
                <div style={{ display: "flex", gap: 10, marginTop: 6, fontSize: 11.5, flexWrap: "wrap" }}>
                  {x.abiertos ? <span style={{ fontWeight: 800, color: "#0C447C" }}>{x.abiertos} abierto(s)</span> : <span style={{ color: "#AEAEB2" }}>al día</span>}
                  {x.vencidos > 0 && <span style={{ fontWeight: 800, color: "#A32D2D" }}>⚠ {x.vencidos} vencido(s)</span>}
                  {x.tasa !== null && <span style={{ color: "#5F5E5A" }}>{x.tasa}% cumplimiento</span>}
                </div>
              </div>
            )
          })}
          {!trabajo.length && <div style={{ textAlign: "center", color: "#AEAEB2", fontSize: 12.5, padding: 18 }}>Sin reuniones de trabajo{soloPend ? " con pendientes" : ""}.</div>}
        </div>
      )}
      {!loading && reuniones.length > 0 && !isMobile && (
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 700 }}>
              <thead><tr style={{ background: "#f8f9fc" }}>
                <th className="pmo-th" style={{ cursor: "default" }}>Fecha</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Reunión</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Proyecto</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Convoca</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Asist.</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Compromisos</th>
                <th className="pmo-th" style={{ cursor: "default", width: 150 }}>Cumplimiento serie</th>
              </tr></thead>
              <tbody>
                {trabajo.map(x => (
                  <tr key={x.raiz.id} className="pmo-tr" onClick={() => onAbrir(x.ult)} style={{ cursor: "pointer" }}>
                    <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "nowrap" }}>{estadoReu(x.ult) === "programada" && <span title="Sesión agendada" style={{ color: "#854F0B" }}>📅 </span>}{fFecha(x.ult.fecha)}{x.ult.hora ? " " + x.ult.hora : ""}</td>
                    <td className="pmo-td">
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        {x.raiz.titulo}
                        {x.n > 1 && <span style={{ fontSize: 9, fontWeight: 700, color: "#0C447C", background: "#E6F1FB", borderRadius: 6, padding: "1px 6px" }}>SERIE · {x.n} SESIONES</span>}
                      </div>
                      {x.raiz.lugar && <div style={{ fontSize: 11, color: "#AEAEB2" }}>{x.raiz.lugar}</div>}
                    </td>
                    <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "nowrap", maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis" }}>{x.raiz.proyecto_id ? nombreProy(x.raiz.proyecto_id) : "—"}</td>
                    <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "nowrap" }}>{nombreDe(x.raiz.convocante_id)}</td>
                    <td className="pmo-td" style={{ fontSize: 12 }}>{Array.isArray(x.ult.asistentes) ? x.ult.asistentes.length : 0}</td>
                    <td className="pmo-td" style={{ fontSize: 12 }}>
                      {x.abiertos ? <span style={{ fontWeight: 800, color: "#0C447C" }}>{x.abiertos} abierto(s)</span> : <span style={{ color: "#AEAEB2" }}>al día</span>}
                      {x.vencidos > 0 && <span style={{ fontWeight: 800, color: "#A32D2D" }}> · ⚠ {x.vencidos}</span>}
                    </td>
                    <td className="pmo-td">
                      {x.tasa === null ? <span style={{ fontSize: 12, color: "#AEAEB2" }}>sin acuerdos</span> : (
                        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                          <div style={{ flex: 1, height: 6, borderRadius: 999, background: "#eceef3", overflow: "hidden", minWidth: 50 }}>
                            <div style={{ width: x.tasa + "%", height: "100%", background: x.tasa >= 80 ? "#639922" : x.tasa >= 50 ? "#BA7517" : "#E24B4A" }} />
                          </div>
                          <span style={{ fontSize: 11, fontWeight: 600, color: "#3A3A3C", whiteSpace: "nowrap" }}>{x.tasa}%</span>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {!trabajo.length && <tr><td className="pmo-td" colSpan={7} style={{ textAlign: "center", color: "#AEAEB2", fontSize: 12.5, padding: 22 }}>Sin reuniones de trabajo{soloPend ? " con pendientes" : ""}.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}


/* ═══ PANEL DE COMPROMISOS — seguimiento transversal del acta (Tema/Decisión/Propietario/Estado) ═══ */
/* ═══ ASUNTOS — cartera de grandes temas de todas las mesas (mirada de director) ═══ */
function AsuntosPanel({ filas, nombreDe, nombreProy, isMobile, loading, estadoTema, onAbrir }) {
  const [fEst, setFEst] = useState("abiertos")
  const [fMesa, setFMesa] = useState("")
  const [fDueno, setFDueno] = useState("")
  const [fAlerta, setFAlerta] = useState(false)
  const [q, setQ] = useState("")
  const h = hoy()
  const mesas = [...new Set(filas.map(f => f.mesa))].sort((a, b) => String(a).localeCompare(String(b)))
  const duenos = [...new Set(filas.map(f => f.a.responsable_id).filter(Boolean))].sort((a, b) => String(nombreDe(a)).localeCompare(String(nombreDe(b))))
  const nq = normTxt(q)
  const ab = filas.filter(f => f.a.estado !== "resuelto")
  const salN = f => (ASU_SALUD[f.s.k] || ASU_SALUD.ok).n
  const priN = f => (ASU_PRIOR[f.a.prioridad] || ASU_PRIOR.media).n
  const lista = filas.filter(f =>
    (fEst === "todos" || (fEst === "abiertos" ? f.a.estado !== "resuelto" : f.a.estado === "resuelto")) &&
    (!fMesa || f.mesa === fMesa) && (!fDueno || f.a.responsable_id === fDueno) &&
    (!fAlerta || ["critico", "riesgo", "vacio", "listo"].includes(f.s.k)) &&
    (!nq || normTxt(f.a.titulo + " " + (f.a.contexto || "") + " " + nombreDe(f.a.responsable_id) + " " + f.mesa).includes(nq))
  ).sort((x, y) => salN(x) - salN(y) || priN(x) - priN(y) || String(x.a.fecha_objetivo || "9999").localeCompare(String(y.a.fecha_objetivo || "9999")))
  const k = {
    ab: ab.length,
    crit: ab.filter(f => f.s.k === "critico").length,
    riesgo: ab.filter(f => f.s.k === "riesgo" || f.s.k === "vacio").length,
    listos: ab.filter(f => f.s.k === "listo").length,
    res: filas.filter(f => f.a.estado === "resuelto" && f.a.cerrado_en && difDias(String(f.a.cerrado_en).slice(0, 10), h) <= 30).length
  }
  const totB = ab.reduce((s, f) => s + f.s.tot, 0), cerrB = ab.reduce((s, f) => s + f.s.cerr, 0)
  const avance = totB ? Math.round(100 * cerrB / totB) : null
  const objTxt = f => {
    if (!f.a.fecha_objetivo) return "—"
    if (f.a.estado === "resuelto") return fFecha(f.a.fecha_objetivo)
    const d = f.s.dObj
    return fFecha(f.a.fecha_objetivo) + (d < 0 ? " · atrasado " + (-d) + " d" : d === 0 ? " · hoy" : " · en " + d + " d")
  }
  const exportar = () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lista.map(f => ({
      "Asunto": f.a.titulo, "Mesa": f.mesa, "Dueño": nombreDe(f.a.responsable_id), "Prioridad": (ASU_PRIOR[f.a.prioridad] || ASU_PRIOR.media).l,
      "Estado": (ASU_SALUD[f.s.k] || {}).l || "", "Bajadas": f.s.tot, "Cerradas": f.s.cerr, "Vencidas": f.s.ven, "Sin movimiento": f.s.qui,
      "Próximo plazo": f.s.prox || "", "Fecha objetivo": f.a.fecha_objetivo || "", "Último movimiento": f.s.ult || "",
      "Proyecto": f.a.proyecto_id ? nombreProy(f.a.proyecto_id) : "", "Contexto": f.a.contexto || "", "Conclusión": f.a.conclusion || ""
    }))), "Asuntos")
    const bajadas = []
    lista.forEach(f => f.s.pts.forEach((t, j) => bajadas.push({
      "Asunto": f.a.titulo, "N°": j + 1, "Bajada": t.tema || "", "Detalle": t.acuerdo || "", "Responsable": nombreDe(t.responsable_id),
      "Plazo": t.fecha_compromiso || "", "Estado": (TEMA_ESTADOS[estadoTema(t)] || {}).l || ""
    })))
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bajadas.length ? bajadas : [{ "Asunto": "", "Bajada": "" }]), "Bajadas")
    XLSX.writeFile(wb, "asuntos_" + h + ".xlsx")
  }
  const barra = f => {
    const S = ASU_SALUD[f.s.k] || ASU_SALUD.ok
    return (
      <div style={{ minWidth: 110 }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#5F5E5A", marginBottom: 3 }}><span>{f.s.cerr} de {f.s.tot}</span><span style={{ fontWeight: 700 }}>{f.s.pct}%</span></div>
        <div style={{ height: 6, borderRadius: 999, background: "#eceef3", overflow: "hidden" }}><div style={{ width: f.s.pct + "%", height: "100%", background: S.c }} /></div>
      </div>
    )
  }
  const badge = f => { const S = ASU_SALUD[f.s.k] || ASU_SALUD.ok; return <span title={f.s.motivos.join(" · ") || "Sin alertas"} style={{ fontSize: 11, fontWeight: 800, color: S.c, background: S.bg, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap" }}>● {S.l}</span> }
  const alertas = f => (
    <span style={{ display: "inline-flex", gap: 8, fontSize: 11.5, whiteSpace: "nowrap" }}>
      {f.s.ven > 0 && <span style={{ color: "#A32D2D", fontWeight: 800 }}>⚠ {f.s.ven} vencida(s)</span>}
      {f.s.qui > 0 && <span style={{ color: "#854F0B", fontWeight: 800 }}>🔕 {f.s.qui}</span>}
      {!f.s.ven && !f.s.qui && <span style={{ color: "#AEAEB2" }}>—</span>}
    </span>
  )
  const selS = { ...css.select, padding: "8px 12px", fontSize: 13, width: "auto" }
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(6,1fr)", gap: 10, marginBottom: 14 }}>
        <KpiCard l="Asuntos abiertos" v={k.ab} sub="en todas las mesas" c={NAVY} />
        <KpiCard l="Críticos" v={k.crit} sub="bajadas vencidas u objetivo pasado" c={k.crit ? "#A32D2D" : "#8E8E93"} />
        <KpiCard l="En riesgo" v={k.riesgo} sub="sin movimiento, objetivo cerca o sin bajadas" c={k.riesgo ? "#854F0B" : "#8E8E93"} />
        <KpiCard l="Listos para cerrar" v={k.listos} sub="bajadas cerradas, falta la conclusión" c={k.listos ? "#0C447C" : "#8E8E93"} />
        <KpiCard l="Resueltos" v={k.res} sub="en los últimos 30 días" c="#27500A" />
        <KpiCard l="Avance de bajadas" v={avance === null ? "—" : avance + "%"} sub="cerradas / total en abiertos" c={avance === null ? "#8E8E93" : avance >= 70 ? "#3B6D11" : avance >= 40 ? "#854F0B" : "#A32D2D"} />
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar asunto, dueño o mesa…" style={{ ...css.input, padding: "8px 12px", fontSize: 13, flex: "1 1 200px", maxWidth: 300 }} />
        <select value={fEst} onChange={e => setFEst(e.target.value)} style={selS}>
          <option value="abiertos">Abiertos</option>
          <option value="resueltos">Resueltos</option>
          <option value="todos">Todos</option>
        </select>
        <select value={fMesa} onChange={e => setFMesa(e.target.value)} style={selS}>
          <option value="">Todas las mesas</option>
          {mesas.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
        <select value={fDueno} onChange={e => setFDueno(e.target.value)} style={selS}>
          <option value="">Todos los dueños</option>
          {duenos.map(id => <option key={id} value={id}>{nombreDe(id)}</option>)}
        </select>
        <label style={{ fontSize: 12.5, color: "#5F5E5A", display: "flex", alignItems: "center", gap: 5, cursor: "pointer", whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={fAlerta} onChange={e => setFAlerta(e.target.checked)} /> Solo con alertas
        </label>
        <Bt v="gry" sm ic="📥" onClick={exportar} dis={!lista.length}>Excel</Bt>
        <span style={{ fontSize: 12, color: "#8E8E93" }}>{lista.length} asunto(s)</span>
      </div>
      {loading && <div style={{ textAlign: "center", padding: 40, color: "#8E8E93", fontSize: 13 }}>Cargando...</div>}
      {!loading && !lista.length && (
        <div style={{ textAlign: "center", padding: 40, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13, lineHeight: 1.6 }}>
          {filas.length ? "Ningún asunto en este filtro." : <>Aún no hay asuntos. Se crean en el acta de una reunión con <strong>📂 Nuevo asunto</strong>, o desglosando un compromiso que traía varias acciones en su detalle (menú ⋯ del compromiso).</>}
        </div>
      )}
      {!loading && lista.length > 0 && isMobile && (
        <div style={{ display: "grid", gap: 8 }}>
          {lista.map(f => (
            <div key={f.a.id} onClick={() => onAbrir(f.a)} style={{ background: "#fff", border: "1px solid #eceef3", borderLeft: "3px solid " + (ASU_SALUD[f.s.k] || ASU_SALUD.ok).c, borderRadius: 12, padding: "10px 12px", cursor: "pointer" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                <span style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E", lineHeight: 1.3 }}>{f.a.titulo}</span>
                {badge(f)}
              </div>
              <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 3 }}>👤 {nombreDe(f.a.responsable_id)} · {f.mesa}</div>
              <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 120px" }}>{barra(f)}</div>
                {alertas(f)}
              </div>
              <div style={{ fontSize: 11.5, color: "#5F5E5A", marginTop: 6 }}>🎯 {objTxt(f)}{f.s.prox && f.a.estado !== "resuelto" ? " · próximo plazo " + fFecha(f.s.prox) : ""}</div>
            </div>
          ))}
        </div>
      )}
      {!loading && lista.length > 0 && !isMobile && (
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 980 }}>
              <thead><tr style={{ background: "#f8f9fc" }}>
                {["Asunto", "Mesa", "Dueño", "Avance", "Alertas", "Próx. plazo", "Objetivo", "Últ. mov.", "Estado"].map(x => <th key={x} className="pmo-th" style={{ cursor: "default" }}>{x}</th>)}
              </tr></thead>
              <tbody>
                {lista.map(f => (
                  <tr key={f.a.id} className="pmo-tr" onClick={() => onAbrir(f.a)} style={{ cursor: "pointer" }}>
                    <td className="pmo-td" style={{ maxWidth: 320 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "#1C1C1E" }}>{f.a.titulo}</div>
                      {(f.a.contexto || f.a.conclusion) && <div style={{ fontSize: 11, color: "#8E8E93", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 320 }} title={f.a.conclusion || f.a.contexto}>{f.a.estado === "resuelto" && f.a.conclusion ? "✓ " + f.a.conclusion : f.a.contexto}</div>}
                      {f.a.proyecto_id && <div style={{ fontSize: 10.5, color: "#AEAEB2" }}>📋 {nombreProy(f.a.proyecto_id)}</div>}
                    </td>
                    <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", maxWidth: 170 }}>{f.mesa}</td>
                    <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", whiteSpace: "nowrap" }}>{nombreDe(f.a.responsable_id)}<div style={{ fontSize: 10.5, color: (ASU_PRIOR[f.a.prioridad] || ASU_PRIOR.media).c, fontWeight: 700 }}>prioridad {(ASU_PRIOR[f.a.prioridad] || ASU_PRIOR.media).l.toLowerCase()}</div></td>
                    <td className="pmo-td">{barra(f)}</td>
                    <td className="pmo-td">{alertas(f)}</td>
                    <td className="pmo-td" style={{ fontSize: 12, color: "#5F5E5A", whiteSpace: "nowrap" }}>{f.a.estado === "resuelto" ? "—" : fFecha(f.s.prox)}</td>
                    <td className="pmo-td" style={{ fontSize: 12, whiteSpace: "nowrap", color: f.a.estado !== "resuelto" && f.s.dObj !== null && f.s.dObj < 0 ? "#A32D2D" : "#5F5E5A", fontWeight: f.a.estado !== "resuelto" && f.s.dObj !== null && f.s.dObj < 0 ? 700 : 400 }}>{objTxt(f)}</td>
                    <td className="pmo-td" style={{ fontSize: 11.5, color: "#8E8E93", whiteSpace: "nowrap" }}>{f.s.ult ? (f.s.ult === h ? "hoy" : "hace " + difDias(f.s.ult, h) + " d") : "—"}</td>
                    <td className="pmo-td">{badge(f)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}

function CompromisosPanel({ temas, reuniones, tareas, usuarios, nombreDe, nombreProy, isMobile, estadoTema, vencidoTema, onMarcar, onAbrirTarea, onAbrirActa, avMap, diasDesde, onSeguimiento, asuntoDe = null }) {
  const [fResp, setFResp] = useState("")
  const [fAsu, setFAsu] = useState("")
  const asuTit = t => { const a = asuntoDe && t.asunto_id ? asuntoDe(t.asunto_id) : null; return a ? a.titulo : "" }
  const [fEst, setFEst] = useState("")
  const [fTipo, setFTipo] = useState("")
  const reuDe = id => reuniones.find(r => r.id === id) || {}
  const todos = temas.filter(t => t.responsable_id)
  const lista = todos.filter(t => {
    const r = reuDe(t.reunion_id)
    const est = estadoTema(t)
    return (!fResp || t.responsable_id === fResp || (Array.isArray(t.corresponsables) && t.corresponsables.includes(fResp))) &&
      (!fTipo || (r.tipo || "operativa") === fTipo) &&
      (!fEst || (fEst === "vencido" ? vencidoTema(t) : est === fEst)) &&
      (!fAsu || (fAsu === "_sin" ? !asuTit(t) : t.asunto_id === fAsu))
  }).sort((a, b) => String(a.fecha_compromiso || "9999").localeCompare(String(b.fecha_compromiso || "9999")))
  const abiertoDe = t => {
    const r = reuDe(t.reunion_id)
    const creado = String(t.created_at || "").slice(0, 10) || r.fecha
    const base = r.fecha && r.fecha < creado ? r.fecha : creado
    return diasDesde(base) ?? 0
  }
  const quietoDe = t => {
    const est = estadoTema(t)
    if (TEMA_CERRADOS.includes(est)) return false
    const a = avMap[t.id]
    const d = a?.ult ? diasDesde(a.ult) : abiertoDe(t)
    return d !== null && d >= 14
  }
  const k = {
    tot: todos.length,
    cum: todos.filter(t => estadoTema(t) === "cumplido").length,
    cur: todos.filter(t => estadoTema(t) === "en_curso").length,
    ven: todos.filter(vencidoTema).length,
    qui: todos.filter(quietoDe).length
  }
  const seguibles = todos.filter(t => !["aprobada", "permanente"].includes(estadoTema(t))).length
  const tasa = seguibles ? Math.round(100 * k.cum / seguibles) : null

  const exportar = () => {
    const filas = lista.map(t => {
      const r = reuDe(t.reunion_id)
      return {
        "Reunión": r.titulo || "", "Fecha reunión": r.fecha || "", "Tipo": RTIPOS[r.tipo] || "Operativa",
        "Tema": t.tema || "", "Decisión/Acuerdo": t.acuerdo || "",
        "Propietario": nombreDe(t.responsable_id),
        "Corresponsables": (Array.isArray(t.corresponsables) ? t.corresponsables : []).map(nombreDe).join(", "),
        "Proyecto": t.proyecto_id ? nombreProy(t.proyecto_id) : "",
        "Plazo": t.fecha_compromiso || "", "Estado": (TEMA_ESTADOS[estadoTema(t)] || {}).l || "",
        "Vencido": vencidoTema(t) ? "SÍ" : "",
        "Asunto": asuTit(t)
      }
    })
    const ws = XLSX.utils.json_to_sheet(filas)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, "Compromisos")
    XLSX.writeFile(wb, "compromisos_" + hoy() + ".xlsx")
  }

  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(6,1fr)", gap: 10, marginBottom: 14 }}>
        <KpiCard l="Compromisos" v={k.tot} sub="con propietario" c={NAVY} />
        <KpiCard l="Cumplidos" v={k.cum} sub="verificados" c="#3B6D11" />
        <KpiCard l="En curso" v={k.cur} sub="en ejecución" c="#639922" />
        <KpiCard l="Vencidos" v={k.ven} sub="fuera de plazo" c="#A32D2D" />
        <KpiCard l="Sin movimiento" v={k.qui} sub="+14 d sin registro" c={k.qui ? "#854F0B" : "#8E8E93"} />
        <KpiCard l="Cumplimiento" v={tasa === null ? "—" : tasa + "%"} sub="cumplidos / exigibles" c={tasa === null ? "#8E8E93" : tasa >= 80 ? "#3B6D11" : tasa >= 50 ? "#854F0B" : "#A32D2D"} />
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <select value={fResp} onChange={e => setFResp(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, width: "auto" }}>
          <option value="">Todos los propietarios</option>
          {usuarios.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
        </select>
        <select value={fEst} onChange={e => setFEst(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, width: "auto" }}>
          <option value="">Todos los estados</option>
          {Object.entries(TEMA_ESTADOS).map(([kk, x]) => <option key={kk} value={kk}>{x.l}</option>)}
          <option value="vencido">⚠ Vencidos</option>
        </select>
        <select value={fTipo} onChange={e => setFTipo(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, width: "auto" }}>
          <option value="">Todas las reuniones</option>
          {Object.entries(RTIPOS).map(([kk, l]) => <option key={kk} value={kk}>{l}</option>)}
        </select>
        {asuntoDe && (() => {
          const ids = [...new Set(todos.map(t => t.asunto_id).filter(Boolean))].filter(id => asuntoDe(id))
          if (!ids.length) return null
          return (
            <select value={fAsu} onChange={e => setFAsu(e.target.value)} style={{ ...css.select, padding: "8px 12px", fontSize: 13, width: "auto", maxWidth: 260 }}>
              <option value="">Todos los asuntos</option>
              {ids.map(id => <option key={id} value={id}>📂 {asuntoDe(id).titulo}</option>)}
              <option value="_sin">Sin asunto</option>
            </select>
          )
        })()}
        <Bt v="gry" sm ic="📥" onClick={exportar} dis={!lista.length}>Excel</Bt>
        <span style={{ fontSize: 12, color: "#8E8E93" }}>{lista.length} compromiso(s)</span>
      </div>
      {!lista.length ? (
        <div style={{ textAlign: "center", padding: 40, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13 }}>
          No hay compromisos en este filtro.
        </div>
      ) : isMobile ? (
        <div style={{ display: "grid", gap: 8 }}>
          {lista.map(t => {
            const r = reuDe(t.reunion_id)
            const ec = TEMA_ESTADOS[estadoTema(t)] || TEMA_ESTADOS.no_iniciado
            const corr = Array.isArray(t.corresponsables) ? t.corresponsables : []
            const vc = vencidoTema(t)
            const tk = t.tarea_id ? tareas.find(x => x.id === t.tarea_id) : null
            const quieto = quietoDe(t)
            return (
              <div key={t.id} style={{ background: quieto ? "#fffbf2" : "#fff", border: "1px solid #eceef3", borderLeft: "3px solid " + ec.dot, borderRadius: 12, padding: "10px 12px" }}>
                {asuTit(t) && <div style={{ fontSize: 10.5, color: "#3C3489", fontWeight: 700, marginBottom: 2 }}>📂 {asuTit(t)}</div>}
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1C1C1E", lineHeight: 1.35 }}>{t.tema || t.acuerdo || "—"}</div>
                {t.tema && t.acuerdo && <div style={{ fontSize: 12, color: "#3A3A3C", marginTop: 2, lineHeight: 1.4 }}>{t.acuerdo}</div>}
                <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 6, display: "flex", gap: 10, flexWrap: "wrap" }}>
                  <span>👤 {nombreDe(t.responsable_id)}{corr.length ? " + " + corr.length : ""}</span>
                  <span style={{ color: vc ? "#A32D2D" : undefined, fontWeight: vc ? 700 : 400 }}>📅 {fFecha(t.fecha_compromiso)}{vc ? " ⚠" : ""}</span>
                  <span>⏱ {abiertoDe(t)} d</span>
                  {quieto && <span style={{ color: "#854F0B", fontWeight: 700 }}>🔕 sin movimiento</span>}
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
                  {tk
                    ? <button onClick={() => onAbrirTarea(tk)} style={{ border: "none", background: "#f4f5f9", borderRadius: 7, padding: "5px 10px", fontSize: 12, color: ec.c, cursor: "pointer", fontWeight: 700 }}>● {ec.l} · tarea ↗</button>
                    : <select value={t.estado || "no_iniciado"} onChange={e => onMarcar(t, e.target.value)} style={{ ...css.select, padding: "5px 8px", fontSize: 12, width: "auto" }}>
                        {Object.entries(TEMA_ESTADOS).map(([kk, x]) => <option key={kk} value={kk}>{x.l}</option>)}
                      </select>}
                  <button onClick={() => onSeguimiento(t)} style={{ border: "none", background: "#f4f5f9", borderRadius: 7, padding: "5px 10px", fontSize: 12, cursor: "pointer", fontWeight: 700, color: NAVY }}>💬 Avance</button>
                  {r.id && <button onClick={() => onAbrirActa(r)} style={{ border: "none", background: "transparent", padding: "5px 2px", fontSize: 11.5, color: "#185FA5", cursor: "pointer", fontWeight: 600, textAlign: "left", flex: "1 1 120px", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>🗓 {r.titulo} · {fFecha(r.fecha)}</button>}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1020 }}>
              <thead><tr style={{ background: "#f8f9fc" }}>
                <th className="pmo-th" style={{ cursor: "default" }}>Tema</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Decisión / acuerdo</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Propietario(s)</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Reunión</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Plazo</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Abierto</th>
                <th className="pmo-th" style={{ cursor: "default" }}>Últ. avance</th>
                <th className="pmo-th" style={{ cursor: "default", width: 200 }}>Estado / gestión</th>
              </tr></thead>
              <tbody>
                {lista.map(t => {
                  const r = reuDe(t.reunion_id)
                  const est = estadoTema(t)
                  const ec = TEMA_ESTADOS[est] || TEMA_ESTADOS.no_iniciado
                  const corr = Array.isArray(t.corresponsables) ? t.corresponsables : []
                  const vc = vencidoTema(t)
                  const tk = t.tarea_id ? tareas.find(x => x.id === t.tarea_id) : null
                  const cerrado = TEMA_CERRADOS.includes(est)
                  const abierto = abiertoDe(t)
                  const av = avMap[t.id]
                  const ultD = av?.ult ? diasDesde(av.ult) : null
                  const quieto = quietoDe(t)
                  const agingC = cerrado ? "#AEAEB2" : abierto >= 30 ? "#A32D2D" : abierto >= 15 ? "#854F0B" : "#8E8E93"
                  return (
                    <tr key={t.id} className="pmo-tr">
                      <td className="pmo-td" style={{ fontSize: 13, fontWeight: 600, color: "#1C1C1E", maxWidth: 200 }}>{asuTit(t) && <div style={{ fontSize: 10, color: "#3C3489", fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={"Asunto: " + asuTit(t)}>📂 {asuTit(t)}</div>}{t.tema || "—"}{t.proyecto_id && <div style={{ fontSize: 10, color: "#AEAEB2", fontWeight: 400 }}>📋 {nombreProy(t.proyecto_id)}</div>}</td>
                      <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C", maxWidth: 280 }}><div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 280 }} title={t.acuerdo || ""}>{t.acuerdo || "—"}</div></td>
                      <td className="pmo-td" style={{ fontSize: 12, color: "#3A3A3C" }}>{nombreDe(t.responsable_id)}{corr.length > 0 && <div style={{ fontSize: 10, color: "#AEAEB2" }}>+ {corr.map(nombreDe).join(", ")}</div>}</td>
                      <td className="pmo-td" style={{ fontSize: 11, color: "#8E8E93" }}>
                        <button onClick={() => onAbrirActa(r)} style={{ border: "none", background: "none", cursor: "pointer", padding: 0, fontSize: 11, color: "#185FA5", textAlign: "left", fontWeight: 600 }}>{r.titulo || "—"}</button>
                        <div>{fFecha(r.fecha)}{r.tipo === "directorio" ? " · Directorio" : ""}</div>
                      </td>
                      <td className="pmo-td" style={{ fontSize: 12, color: vc ? "#A32D2D" : "#8E8E93", fontWeight: vc ? 700 : 400, whiteSpace: "nowrap" }}>{fFecha(t.fecha_compromiso)}{vc && " ⚠"}</td>
                      <td className="pmo-td" style={{ fontSize: 12, color: agingC, fontWeight: !cerrado && abierto >= 15 ? 700 : 400, whiteSpace: "nowrap" }}>⏱ {abierto} d</td>
                      <td className="pmo-td" style={{ fontSize: 11.5, color: quieto ? "#854F0B" : "#8E8E93", fontWeight: quieto ? 700 : 400, whiteSpace: "nowrap" }}>{av?.n ? ((ultD === 0 ? "hoy" : "hace " + ultD + " d") + " · " + av.n + " reg.") : "—"}{quieto ? " 🔕" : ""}</td>
                      <td className="pmo-td">
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          {tk
                            ? <><span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><span style={{ width: 7, height: 7, borderRadius: "50%", background: ec.dot }} /><span style={{ fontSize: 12, color: ec.c, fontWeight: 600, whiteSpace: "nowrap" }}>{ec.l}</span></span>
                              <button onClick={() => onAbrirTarea(tk)} title="Abrir tarea" style={{ border: "none", background: "#f4f5f9", borderRadius: 6, padding: "2px 7px", fontSize: 11, color: NAVY, cursor: "pointer", fontWeight: 600 }}>↗</button></>
                            : <select value={t.estado || "no_iniciado"} onChange={e => onMarcar(t, e.target.value)} style={{ ...css.select, padding: "3px 8px", fontSize: 11, width: "auto" }}>
                                {Object.entries(TEMA_ESTADOS).map(([kk, x]) => <option key={kk} value={kk}>{x.l}</option>)}
                              </select>}
                          <button onClick={() => onSeguimiento(t)} title="Registrar avance" style={{ border: "none", background: "#f4f5f9", borderRadius: 6, padding: "3px 8px", fontSize: 12, cursor: "pointer" }}>💬</button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}


/* ═══ PAUTA DE UNA SESIÓN: temas a tratar, quién expone y cuánto tiempo ═══
   modo "editar": agregar, reordenar, quitar · modo "tratar": marcar lo tratado durante la reunión */
const btnMini = { width: 24, height: 24, borderRadius: 6, border: "none", background: "#f4f5f9", cursor: "pointer", fontSize: 12, color: NAVY, padding: 0, flexShrink: 0 }
function PautaEditor({ items, setItems, usuarios, nombreDe, modo, onToggle, compromisosN, vencidosN, isMobile }) {
  const [nuevo, setNuevo] = useState("")
  const lista = Array.isArray(items) ? items : []
  const editar = modo === "editar"
  const upd = (pid, k, v) => setItems(lista.map(x => x.id === pid ? { ...x, [k]: v } : x))
  const quitar = pid => setItems(lista.filter(x => x.id !== pid))
  const mover = (i, d) => { const j = i + d; if (j < 0 || j >= lista.length) return; const a = [...lista]; const tmp = a[i]; a[i] = a[j]; a[j] = tmp; setItems(a) }
  const agregar = () => { const t = nuevo.trim(); if (!t) return; setItems([...lista, { id: "PA-" + uid(), texto: t, resp: "", min: "", tratado: false }]); setNuevo("") }
  const totMin = lista.reduce((s, x) => s + (Number(x.min) || 0), 0)
  const hechos = lista.filter(x => x.tratado).length
  return (
    <div>
      {compromisosN > 0 && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, color: "#3A3A3C", background: "#f8f9fc", borderRadius: 9, padding: "7px 11px", marginBottom: 6 }}>
          <span style={{ flex: 1 }}>Revisión de compromisos abiertos: <strong>{compromisosN}</strong>{vencidosN ? <span style={{ color: "#A32D2D", fontWeight: 700 }}> · {vencidosN} vencido(s)</span> : null}</span>
          <span style={{ fontSize: 10.5, color: "#8E8E93", whiteSpace: "nowrap" }}>siempre primero</span>
        </div>
      )}
      {lista.map((x, i) => (
        <div key={x.id} style={{ display: "flex", gap: 7, alignItems: "center", padding: "5px 0", borderTop: "1px solid #f0f1f5", flexWrap: isMobile ? "wrap" : "nowrap" }}>
          {editar
            ? <span style={{ width: 18, fontSize: 12, fontWeight: 800, color: NAVY, textAlign: "right", flexShrink: 0 }}>{i + 1}.</span>
            : <input type="checkbox" checked={!!x.tratado} disabled={!onToggle} onChange={() => onToggle && onToggle(x.id)} title="Marcar como tratado" style={{ width: 17, height: 17, flexShrink: 0, cursor: onToggle ? "pointer" : "default" }} />}
          {editar
            ? <input value={x.texto} onChange={e => upd(x.id, "texto", e.target.value)} style={{ ...css.input, padding: "6px 9px", fontSize: 12.5, flex: "1 1 200px", minWidth: 0 }} />
            : <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: x.tratado ? "#8E8E93" : "#1C1C1E", textDecoration: x.tratado ? "line-through" : "none", fontWeight: 600 }}>{x.texto}</span>}
          {editar
            ? <select value={x.resp || ""} onChange={e => upd(x.id, "resp", e.target.value)} title="Quién expone" style={{ ...css.select, padding: "5px 8px", fontSize: 12, width: isMobile ? "auto" : 160, flex: isMobile ? "1 1 130px" : "none" }}>
                <option value="">— Expone —</option>
                {usuarios.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
              </select>
            : (x.resp ? <span style={{ fontSize: 11.5, color: "#5F5E5A", whiteSpace: "nowrap" }}>👤 {nombreDe(x.resp)}</span> : null)}
          {editar
            ? <input type="number" min="0" step="5" value={x.min || ""} onChange={e => upd(x.id, "min", e.target.value)} placeholder="min" title="Minutos estimados" style={{ ...css.input, padding: "5px 7px", fontSize: 12, width: 62 }} />
            : (x.min ? <span style={{ fontSize: 11, color: "#8E8E93", whiteSpace: "nowrap" }}>⏱ {x.min} min</span> : null)}
          {editar && (
            <span style={{ display: "flex", gap: 2, flexShrink: 0 }}>
              <button onClick={() => mover(i, -1)} disabled={i === 0} title="Subir" style={btnMini}>↑</button>
              <button onClick={() => mover(i, 1)} disabled={i === lista.length - 1} title="Bajar" style={btnMini}>↓</button>
              <button onClick={() => quitar(x.id)} title="Quitar" style={{ ...btnMini, color: "#A32D2D" }}>✕</button>
            </span>
          )}
        </div>
      ))}
      {editar && (
        <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
          <input value={nuevo} onChange={e => setNuevo(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); agregar() } }}
            placeholder="Escribe un tema y presiona Enter…" style={{ ...css.input, padding: "7px 10px", fontSize: 12.5, flex: 1 }} />
          <Bt v="gry" sm onClick={agregar} dis={!nuevo.trim()}>Agregar</Bt>
        </div>
      )}
      <div style={{ fontSize: 11, color: "#8E8E93", marginTop: 6 }}>
        {lista.length
          ? (editar ? lista.length + " tema(s)" : hechos + " de " + lista.length + " tratado(s)") + (totMin ? " · " + totMin + " min estimados" : "")
          : (editar ? "Sin temas aún: la sesión igual parte por la revisión de compromisos." : "Esta sesión no tiene pauta.")}
      </div>
    </div>
  )
}

/* ═══ BUSCADOR GENERAL (Ctrl+K): proyectos, compromisos, tareas y reuniones visibles para el usuario ═══ */
function BuscadorGlobal({ show, onClose, isMobile, proyectos, tareas, temas, reuniones, asuntos = [], nombreDe, nombreProy, estadoTema, onIr }) {
  const [q, setQ] = useState("")
  const [sel, setSel] = useState(0)
  const inp = useRef(null)
  useEffect(() => {
    if (!show) return
    setQ(""); setSel(0)
    const t = setTimeout(() => { try { inp.current && inp.current.focus() } catch (e) { } }, 30)
    return () => clearTimeout(t)
  }, [show])
  const nq = normTxt(q)
  const res = useMemo(() => {
    const ws = nq.split(/\s+/).filter(Boolean)
    if (nq.length < 2 || !ws.length) return []
    const ok = (...xs) => { const n = normTxt(xs.filter(Boolean).join(" ")); return ws.every(w => n.includes(w)) }
    const out = []
    proyectos.filter(p => ok(p.codigo, p.nombre, p.objetivo, nombreDe(p.responsable_id))).slice(0, 5).forEach(p => out.push({
      k: "proyecto", g: "Proyectos", x: p, ic: "📋", tit: (p.codigo ? p.codigo + " · " : "") + p.nombre,
      sub: ((ESTADOS[p.estado] || {}).l || p.estado || "") + " · " + nombreDe(p.responsable_id)
    }))
    asuntos.filter(a => ok(a.titulo, a.contexto, nombreDe(a.responsable_id))).slice(0, 5).forEach(a => out.push({
      k: "asunto", g: "Asuntos", x: a, ic: "📂", tit: a.titulo,
      sub: (a.estado === "resuelto" ? "Resuelto" : "Abierto") + " · dueño " + nombreDe(a.responsable_id) + (a.fecha_objetivo ? " · objetivo " + fFecha(a.fecha_objetivo) : "")
    }))
    temas.filter(t => ok(t.tema, t.acuerdo, nombreDe(t.responsable_id))).slice(0, 6).forEach(t => {
      const r = reuniones.find(z => z.id === t.reunion_id)
      out.push({ k: "tema", g: "Compromisos y acuerdos", x: t, ic: "🎯", tit: t.tema && t.acuerdo ? t.tema + " — " + t.acuerdo : (t.tema || t.acuerdo || "(sin texto)"),
        sub: ((TEMA_ESTADOS[estadoTema(t)] || {}).l || "") + (t.responsable_id ? " · " + nombreDe(t.responsable_id) : "") + (t.fecha_compromiso ? " · plazo " + fFecha(t.fecha_compromiso) : "") + (r ? " · " + r.titulo : "") })
    })
    tareas.filter(t => ok(t.titulo, t.descripcion, nombreDe(t.responsable_id))).slice(0, 6).forEach(t => out.push({
      k: "tarea", g: "Tareas", x: t, ic: t.estado === "completada" ? "✔" : "☐", tit: (t.es_hito ? "◆ " : "") + t.titulo,
      sub: ((TESTADOS[t.estado] || {}).l || t.estado || "") + " · " + nombreDe(t.responsable_id) + (t.proyecto_id ? " · " + nombreProy(t.proyecto_id) : "") + (t.fecha_vencimiento ? " · vence " + fFecha(t.fecha_vencimiento) : "")
    }))
    reuniones.filter(r => ok(r.titulo, r.lugar, r.resumen)).slice(0, 5).forEach(r => out.push({
      k: "reunion", g: "Reuniones", x: r, ic: "🗓", tit: r.titulo,
      sub: fFecha(r.fecha) + (r.hora ? " " + String(r.hora).slice(0, 5) : "") + (estadoReu(r) === "programada" ? " · agendada" : "") + (r.lugar ? " · " + r.lugar : "")
    }))
    return out
  }, [nq, proyectos, tareas, temas, reuniones, asuntos])
  useEffect(() => { setSel(0) }, [nq])
  if (!show) return null
  const elegir = it => { if (it) onIr(it.k, it.x) }
  const onKey = e => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); return }
    if (e.key === "ArrowDown") { e.preventDefault(); setSel(s => Math.min(res.length - 1, s + 1)) }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel(s => Math.max(0, s - 1)) }
    else if (e.key === "Enter") { e.preventDefault(); elegir(res[sel]) }
  }
  let grupo = ""
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,20,40,0.45)", zIndex: 1100, display: "flex", justifyContent: "center", alignItems: "flex-start", padding: isMobile ? 10 : "70px 16px" }}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 640, background: "#fff", borderRadius: 14, boxShadow: "0 20px 60px rgba(0,0,0,0.3)", overflow: "hidden", fontFamily: FONT }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid #eceef3" }}>
          <span style={{ fontSize: 16 }}>🔍</span>
          <input ref={inp} autoFocus value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey} placeholder="Buscar proyecto, compromiso, tarea o reunión…"
            style={{ flex: 1, border: "none", outline: "none", boxShadow: "none", fontSize: 15, fontFamily: FONT, background: "transparent", color: "#1C1C1E" }} />
          <button onClick={onClose} style={{ border: "none", background: "#f4f5f9", borderRadius: 7, padding: "4px 9px", fontSize: 11, color: "#5F5E5A", cursor: "pointer", fontWeight: 700 }}>Esc</button>
        </div>
        <div style={{ maxHeight: isMobile ? "70vh" : 460, overflowY: "auto", padding: res.length ? "6px 6px 8px" : 0 }}>
          {nq.length < 2 && <div style={{ padding: "16px 18px", fontSize: 12.5, color: "#8E8E93", lineHeight: 1.6 }}>Escribe al menos 2 letras: busca en nombres, textos de acuerdos y responsables. Muévete con ↑ ↓ y abre con Enter.</div>}
          {nq.length >= 2 && !res.length && <div style={{ padding: "16px 18px", fontSize: 12.5, color: "#8E8E93" }}>Sin resultados para "{q}" entre lo que puedes ver.</div>}
          {res.map((it, i) => {
            const cab = it.g !== grupo ? (grupo = it.g) : null
            return (
              <div key={it.k + it.x.id}>
                {cab && <div style={{ fontSize: 10.5, fontWeight: 800, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.04em", padding: "8px 10px 4px" }}>{cab}</div>}
                <button onMouseEnter={() => setSel(i)} onClick={() => elegir(it)} style={{ display: "flex", gap: 10, alignItems: "flex-start", width: "100%", textAlign: "left", border: "none", cursor: "pointer", borderRadius: 9, padding: "8px 10px", background: i === sel ? "#eef1f8" : "transparent" }}>
                  <span style={{ fontSize: 14, lineHeight: "18px", flexShrink: 0, width: 18, textAlign: "center" }}>{it.ic}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: 13, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.tit}</span>
                    <span style={{ display: "block", fontSize: 11, color: "#8E8E93", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.sub}</span>
                  </span>
                  {i === sel && !isMobile && <span style={{ fontSize: 10.5, color: "#8E8E93", alignSelf: "center", whiteSpace: "nowrap" }}>Enter ↵</span>}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/* ═══ SHEET A PANTALLA COMPLETA (para el acta) ═══ */
/* ═══ ASISTENTES: marcados arriba, buscador para sumar ═══ */
function SelectorAsistentes({ usuarios, sel, onToggle, onSet, cuId }) {
  const [q, setQ] = useState("")
  const selSet = new Set(sel)
  const nq = normTxt(q)
  const nom = u => u.nombre || u.correo || "—"
  const marcados = usuarios.filter(u => selSet.has(u.id))
  const disp = usuarios.filter(u => !selSet.has(u.id) && (!nq || normTxt((u.nombre || "") + " " + (u.correo || "")).includes(nq)))
  const chip = { border: "none", borderRadius: 999, padding: "4px 11px", fontSize: 12, fontWeight: 600, cursor: "pointer" }
  return (
    <div style={{ border: "1px solid #e5e5ea", borderRadius: 12, padding: "9px 11px" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
        {marcados.map(u => (
          <button key={u.id} onClick={() => onToggle(u.id)} title="Quitar" style={{ ...chip, background: NAVY, color: "#fff" }}>{nom(u)}{u.id === cuId ? " (yo)" : ""} <span style={{ opacity: 0.7, marginLeft: 3 }}>✕</span></button>
        ))}
        {!marcados.length && <span style={{ fontSize: 12, color: "#AEAEB2" }}>Nadie marcado todavía</span>}
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: disp.length ? 7 : 0 }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar persona para agregar…"
          onKeyDown={e => { if (e.key === "Enter" && nq && disp.length) { e.preventDefault(); onToggle(disp[0].id); setQ("") } }}
          style={{ ...css.input, padding: "7px 11px", fontSize: 12.5, flex: 1, minWidth: 180 }} />
        <button onClick={() => onSet(usuarios.map(u => u.id))} style={{ ...chip, background: "#eef1f8", color: NAVY }}>Todos</button>
        <button onClick={() => onSet(cuId ? [cuId] : [])} style={{ ...chip, background: "#f4f5f9", color: "#5F5E5A" }}>Limpiar</button>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 92, overflowY: "auto" }}>
        {disp.map(u => <button key={u.id} onClick={() => { onToggle(u.id); setQ("") }} style={{ ...chip, background: "#f4f5f9", color: "#3A3A3C", fontWeight: 500 }}>＋ {nom(u)}</button>)}
        {!disp.length && nq && <span style={{ fontSize: 12, color: "#AEAEB2" }}>Sin coincidencias</span>}
      </div>
    </div>
  )
}

/* ═══ CAPTURA RÁPIDA DE ACUERDOS: una línea por acuerdo, lo opcional queda plegado ═══ */
function CapturaAcuerdos({ temas, setTemas, usuariosDerivables, asistentes, cuId, nombreDe, proyVis, proyReunion, fechaReunion, objetivosActivos, isMobile,
  filtro = null, letra = "", numBase = 0, asuntosNuevos = [], setAsuntosNuevos = null, excluir = null, letraInicial = 0, conAsuntos = false, onNuevoAsunto = null }) {
  // filtro = id de un asunto existente: solo sus bajadas nuevas (se muestran dentro de su tarjeta)
  const [foco, setFoco] = useState(null)
  const cont = useRef(null)
  useEffect(() => {
    if (foco === null || !cont.current) return
    const el = cont.current.querySelector('[data-acu="' + foco + '"]')
    if (el) el.focus()
    setFoco(null)
  }, [foco, temas.length])
  const upd = (i, cambios) => setTemas(ts => ts.map((t, j) => j === i ? { ...t, ...cambios } : t))
  const grupo = t => t.asunto_id || null
  const agregarEn = g => { setTemas(ts => [...ts, { ...TEMA_VACIO, asunto_id: g }]); setFoco(temas.length) }
  const duplicar = i => { setTemas(ts => [...ts.slice(0, i + 1), { ...ts[i], tema: "", acuerdo: "", det: false }, ...ts.slice(i + 1)]); setFoco(i + 1) }
  const setTipo = (i, k) => upd(i, k === "compromiso" ? { estado: "no_iniciado", crear: true } : { estado: TEMA_TIPOS[k].estado, crear: false, fecha_compromiso: "" })
  const hoyL = fechaLocal(new Date())
  const base = fechaReunion && fechaReunion > hoyL ? fechaReunion : hoyL
  const atajos = [["+3 d", sumaDias(base, 3)], ["+1 sem", sumaDias(base, 7)], ["+2 sem", sumaDias(base, 14)], ["fin de mes", finDeMes(base)]]
  const asisSet = new Set(asistentes || [])
  const deAsis = usuariosDerivables.filter(u => asisSet.has(u.id)), otros = usuariosDerivables.filter(u => !asisSet.has(u.id))
  const opU = u => <option key={u.id} value={u.id}>{(u.nombre || u.correo) + (u.id === cuId ? " (yo)" : "")}</option>
  const opciones = deAsis.length > 0 && otros.length > 0
    ? <><optgroup label="Asistentes">{deAsis.map(opU)}</optgroup><optgroup label="Otras personas">{otros.map(opU)}</optgroup></>
    : usuariosDerivables.map(opU)
  const sel = { ...css.select, padding: "7px 10px", fontSize: 12.5 }
  const BORDE = (String(css.input.border || "").match(/#[0-9a-fA-F]{3,8}/) || ["#e5e5ea"])[0]   // el borde va siempre en la propiedad completa: mezclar border y borderColor lo rompe al re-renderizar
  const lnk = { border: "none", background: "none", color: NAVY, fontSize: 11.5, fontWeight: 700, cursor: "pointer", padding: 0 }
  const ico = { width: 26, height: 26, borderRadius: 7, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 12, flexShrink: 0 }
  const punteado = { width: "100%", border: "1.5px dashed #c9cfe2", background: "#fafbfd", borderRadius: 10, padding: "7px 12px", fontSize: 12.5, fontWeight: 700, color: NAVY, cursor: "pointer" }
  const updAsu = (id, cambios) => setAsuntosNuevos && setAsuntosNuevos(xs => xs.map(b => b.id === id ? { ...b, ...cambios } : b))
  const quitarAsu = b => {
    const n = temas.filter(t => t.asunto_id === b.id && temaConTexto(t)).length
    if ((b.titulo.trim() || n) && !window.confirm("¿Quitar el asunto «" + (b.titulo.trim() || "sin título") + "»" + (n ? " y sus " + n + " bajada(s) escritas" : "") + "?")) return
    setAsuntosNuevos(xs => xs.filter(x => x.id !== b.id))
    setTemas(ts => ts.filter(t => t.asunto_id !== b.id))
  }
  const fila = (t, i, numTxt, g) => {
    const tk = tipoTema(t), tp = TEMA_TIPOS[tk], f = faltaTema(t)
    const proyEfect = t.proyecto_id || proyReunion
    const verDet = t.det || !!(t.acuerdo || "").trim()
    const listo = temaConTexto(t) && !f
    const ancho = String(numTxt).length > 2 ? 32 : 18
    const padL = isMobile ? 0 : ancho + 8
    const siguiente = () => {
      const idxs = temas.map((x, k) => [x, k]).filter(([x]) => grupo(x) === g).map(([, k]) => k)
      const pos = idxs.indexOf(i)
      if (pos > -1 && pos < idxs.length - 1) setFoco(idxs[pos + 1])
      else if (temaConTexto(t)) agregarEn(g)
    }
    return (
      <div key={i} style={{ border: "1px solid " + (f && f.nivel === "error" ? "#f0b9b9" : "#e3e6f0"), borderLeft: "3px solid " + tp.c, borderRadius: 12, padding: "10px 12px", marginBottom: 8, background: "#fff" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: isMobile ? "wrap" : "nowrap", justifyContent: "flex-end" }}>
          {!isMobile && <span style={{ fontSize: 12, fontWeight: 800, color: g ? NAVY : "#8E8E93", width: ancho, textAlign: "right", flexShrink: 0 }}>{numTxt}</span>}
          <input data-acu={i} value={t.tema} onChange={e => upd(i, { tema: e.target.value })} placeholder={g ? "Bajada: ¿qué se hará o se decidió?" : "¿Qué se acordó?"}
            onKeyDown={e => { if (e.key !== "Enter") return; e.preventDefault(); siguiente() }}
            style={{ ...css.input, padding: "8px 12px", fontSize: 13.5, fontWeight: 600, flex: isMobile ? "1 1 100%" : 1, minWidth: 0 }} />
          {f && <span style={{ fontSize: 10.5, fontWeight: 800, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap", background: f.nivel === "error" ? "#FDEAEA" : "#fdf3e6", color: f.nivel === "error" ? "#A32D2D" : "#854F0B" }}>{f.x}</span>}
          {listo && <span style={{ fontSize: 10.5, fontWeight: 800, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap", background: "#E1F5EE", color: "#27500A" }}>✔ listo</span>}
          <button onClick={() => duplicar(i)} title="Otro acuerdo con el mismo responsable y fecha" style={{ ...ico, color: NAVY }}>⧉</button>
          <button onClick={() => setTemas(ts => ts.filter((_, j) => j !== i))} title="Quitar" style={{ ...ico, color: "#A32D2D" }}>✕</button>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8, paddingLeft: padL }}>
          <span style={{ display: "inline-flex", background: "#f4f5f9", borderRadius: 9, padding: 2, flexShrink: 0 }}>
            {Object.entries(TEMA_TIPOS).map(([k, x]) => (
              <button key={k} onClick={() => setTipo(i, k)} title={x.d} style={{ border: "none", cursor: "pointer", borderRadius: 7, padding: "5px 10px", fontSize: 11.5, fontWeight: 700, background: tk === k ? "#fff" : "transparent", color: tk === k ? x.c : "#8E8E93", boxShadow: tk === k ? "0 1px 3px rgba(0,0,0,0.12)" : "none" }}>{x.ic} {x.l}</button>
            ))}
          </span>
          <select value={t.responsable_id} onChange={e => upd(i, { responsable_id: e.target.value })} style={{ ...sel, width: "auto", minWidth: 170, flex: isMobile ? 1 : "0 1 220px", border: "1px solid " + (f && f.x === "sin responsable" ? "#e8c48a" : BORDE) }}>
            <option value="">{tk === "compromiso" ? "— ¿Quién? —" : "— Responsable (opcional) —"}</option>
            {opciones}
          </select>
          {tk === "compromiso" ? (<>
            <input type="date" value={t.fecha_compromiso} onChange={e => upd(i, { fecha_compromiso: e.target.value })} style={{ ...css.input, padding: "7px 10px", fontSize: 12.5, width: "auto", border: "1px solid " + (f && f.nivel === "error" ? "#E24B4A" : BORDE) }} />
            <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
              {atajos.map(([l, v]) => (
                <button key={l} onClick={() => upd(i, { fecha_compromiso: v })} title={fFecha(v)} style={{ border: "1px solid " + (t.fecha_compromiso === v ? NAVY : "#e3e6f0"), background: t.fecha_compromiso === v ? NAVY : "#fff", color: t.fecha_compromiso === v ? "#fff" : "#5F5E5A", borderRadius: 999, padding: "3px 9px", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{l}</button>
              ))}
            </span>
          </>) : <span style={{ fontSize: 11.5, color: "#8E8E93" }}>{tp.d}</span>}
        </div>
        <div style={{ display: "flex", gap: 16, marginTop: 8, paddingLeft: padL, flexWrap: "wrap" }}>
          {!verDet && <button onClick={() => upd(i, { det: true })} style={lnk}>＋ Agregar detalle</button>}
          <button onClick={() => upd(i, { mas: !t.mas })} style={lnk}>{t.mas ? "▾ Menos opciones" : "▸ Más opciones"} <span style={{ color: "#8E8E93", fontWeight: 500 }}>· corresponsables, proyecto, meta{(t.corresponsables || []).length || t.proyecto_id || t.objetivo_id ? " ●" : ""}</span></button>
        </div>
        {verDet && (
          <textarea value={t.acuerdo} onChange={e => upd(i, { acuerdo: e.target.value })} placeholder="Detalle: alcance, condiciones, cómo se va a verificar…" rows={2}
            style={{ ...css.input, padding: "8px 12px", fontSize: 12.5, resize: "vertical", marginTop: 8, marginLeft: padL, width: isMobile ? "100%" : "calc(100% - " + padL + "px)", boxSizing: "border-box" }} />
        )}
        {t.mas && (
          <div style={{ marginTop: 8, marginLeft: padL, padding: "10px 12px", background: "#fafbfd", borderRadius: 10, border: "1px solid #eceef3" }}>
            <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 8 }}>
              <select value="" onChange={e => { const v = e.target.value; if (v && !(t.corresponsables || []).includes(v) && v !== t.responsable_id) upd(i, { corresponsables: [...(t.corresponsables || []), v] }) }} style={sel}>
                <option value="">＋ Corresponsable...</option>
                {usuariosDerivables.map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
              </select>
              <select value={t.proyecto_id} onChange={e => upd(i, { proyecto_id: e.target.value })} style={sel}>
                <option value="">{proyReunion ? (g ? "Proyecto: el del asunto o la reunión" : "Proyecto: el de la reunión") : "— Sin proyecto (compromiso de acta) —"}</option>
                {proyVis.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
              </select>
              {objetivosActivos.length > 0 && (
                <select value={t.objetivo_id || ""} onChange={e => upd(i, { objetivo_id: e.target.value })} style={sel}>
                  <option value="">— Sin meta de empresa asociada —</option>
                  {objetivosActivos.map(o => <option key={o.id} value={o.id}>🧭 {o.nombre}</option>)}
                </select>
              )}
              {tk === "compromiso" && (
                <select value={t.estado} onChange={e => upd(i, { estado: e.target.value })} style={sel} title="Estado con que nace el compromiso">
                  {["no_iniciado", "en_curso", "cumplido"].map(k => <option key={k} value={k}>Nace como: {TEMA_ESTADOS[k].l}</option>)}
                </select>
              )}
            </div>
            {(t.corresponsables || []).length > 0 && (
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 8 }}>
                {t.corresponsables.map(cid => (
                  <span key={cid} style={{ fontSize: 11, background: "#e6e8f2", color: "#3A3A3C", borderRadius: 999, padding: "2px 8px", display: "inline-flex", alignItems: "center", gap: 4 }}>
                    {nombreDe(cid)}<button onClick={() => upd(i, { corresponsables: t.corresponsables.filter(x => x !== cid) })} style={{ border: "none", background: "none", cursor: "pointer", fontSize: 10, color: "#A32D2D", padding: 0 }}>✕</button>
                  </span>
                ))}
              </div>
            )}
            {tk === "compromiso" && (
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: proyEfect ? "#3A3A3C" : "#8E8E93", cursor: proyEfect ? "pointer" : "default", marginTop: 8 }}>
                <input type="checkbox" checked={!!t.crear && !!proyEfect} disabled={!proyEfect} onChange={e => upd(i, { crear: e.target.checked })} /> Crear también la tarea en el proyecto{proyEfect ? "" : " (elige un proyecto para activarlo; sin proyecto queda como compromiso de acta)"}
              </label>
            )}
          </div>
        )}
      </div>
    )
  }

  // Bajadas nuevas de un asunto existente (dentro de su tarjeta)
  if (filtro) {
    const rows = temas.map((t, i) => [t, i]).filter(([t]) => t.asunto_id === filtro)
    return (
      <div ref={cont}>
        {rows.map(([t, i], j) => fila(t, i, letra + "." + (numBase + j + 1), filtro))}
        <button onClick={() => agregarEn(filtro)} style={punteado}>＋ Otra bajada</button>
      </div>
    )
  }

  // Captura general: asuntos nuevos (cada uno con sus bajadas) y acuerdos sueltos
  const nuevosIds = new Set(asuntosNuevos.map(b => b.id))
  const sueltos = temas.map((t, i) => [t, i]).filter(([t]) => !t.asunto_id || (!nuevosIds.has(t.asunto_id) && !(excluir && excluir.has(t.asunto_id))))
  return (
    <div ref={cont}>
      {asuntosNuevos.map((b, bi) => {
        const L = letraAsunto(letraInicial + bi)
        const rows = temas.map((t, i) => [t, i]).filter(([t]) => t.asunto_id === b.id)
        const faltaTit = rows.some(([t]) => temaConTexto(t)) && !b.titulo.trim()
        return (
          <div key={b.id} style={{ border: "1.5px solid " + (faltaTit ? "#f0b9b9" : "#c9d3ee"), borderRadius: 14, padding: "11px 12px", marginBottom: 10, background: "#f7f9fe" }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: isMobile ? "wrap" : "nowrap" }}>
              <span style={{ width: 26, height: 26, borderRadius: 7, background: "#16213e", color: "#fff", fontSize: 12.5, fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{L}</span>
              <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.08em", color: "#8E8E93", flexShrink: 0 }}>ASUNTO</span>
              <input data-asu={b.id} value={b.titulo} onChange={e => updAsu(b.id, { titulo: e.target.value })} placeholder="El gran tema (ej. Quiebre de stock en siding)"
                onKeyDown={e => { if (e.key !== "Enter") return; e.preventDefault(); if (rows[0]) setFoco(rows[0][1]); else agregarEn(b.id) }}
                style={{ ...css.input, padding: "8px 12px", fontSize: 14, fontWeight: 700, flex: isMobile ? "1 1 100%" : 1, minWidth: 0, border: "1px solid " + (faltaTit ? "#E24B4A" : BORDE) }} />
              {faltaTit && <span style={{ fontSize: 10.5, fontWeight: 800, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap", background: "#FDEAEA", color: "#A32D2D" }}>falta el tema</span>}
              <button onClick={() => quitarAsu(b)} title="Quitar el asunto" style={{ ...ico, color: "#A32D2D" }}>✕</button>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8, paddingLeft: isMobile ? 0 : 34 }}>
              <select value={b.responsable_id} onChange={e => updAsu(b.id, { responsable_id: e.target.value })} title="Dueño: responde por el asunto completo" style={{ ...sel, width: "auto", minWidth: 200, border: "1px solid " + (b.responsable_id ? BORDE : "#e8c48a") }}>
                <option value="">— Dueño del asunto —</option>
                {opciones}
              </select>
              <span style={{ fontSize: 11.5, color: "#8E8E93" }}>Objetivo</span>
              <input type="date" value={b.fecha_objetivo} onChange={e => updAsu(b.id, { fecha_objetivo: e.target.value })} title="Fecha en que el asunto debería quedar resuelto" style={{ ...css.input, padding: "7px 10px", fontSize: 12.5, width: "auto" }} />
              <span style={{ display: "inline-flex", background: "#eef0f7", borderRadius: 9, padding: 2 }}>
                {Object.entries(ASU_PRIOR).map(([k, x]) => <button key={k} onClick={() => updAsu(b.id, { prioridad: k })} title={"Prioridad " + x.l.toLowerCase()} style={{ border: "none", cursor: "pointer", borderRadius: 7, padding: "5px 10px", fontSize: 11.5, fontWeight: 700, background: b.prioridad === k ? "#fff" : "transparent", color: b.prioridad === k ? x.c : "#8E8E93", boxShadow: b.prioridad === k ? "0 1px 3px rgba(0,0,0,0.12)" : "none" }}>{x.l}</button>)}
              </span>
              <button onClick={() => updAsu(b.id, { verCtx: !b.verCtx })} style={lnk}>{b.verCtx ? "▾" : "▸"} Contexto y proyecto{(b.contexto || "").trim() || b.proyecto_id ? " ●" : ""}</button>
            </div>
            {b.verCtx && (
              <div style={{ paddingLeft: isMobile ? 0 : 34, marginTop: 8, display: "grid", gap: 8 }}>
                <textarea value={b.contexto} onChange={e => updAsu(b.id, { contexto: e.target.value })} rows={2} placeholder="Contexto: el problema u oportunidad, cifras, por qué importa y cómo se verá resuelto…" style={{ ...css.input, padding: "8px 12px", fontSize: 12.5, resize: "vertical" , fontFamily: "inherit" }} />
                <select value={b.proyecto_id} onChange={e => updAsu(b.id, { proyecto_id: e.target.value })} style={sel}>
                  <option value="">{proyReunion ? "Proyecto: el de la reunión" : "— Sin proyecto —"}</option>
                  {proyVis.map(p => <option key={p.id} value={p.id}>{(p.codigo ? p.codigo + " · " : "") + p.nombre}</option>)}
                </select>
              </div>
            )}
            <div style={{ marginTop: 10, marginLeft: isMobile ? 0 : 12, paddingLeft: isMobile ? 0 : 14, borderLeft: isMobile ? "none" : "2px solid #d8def0" }}>
              <div style={{ fontSize: 10.5, fontWeight: 800, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 6 }}>Bajadas · cada una con su responsable y plazo</div>
              {rows.map(([t, i], j) => fila(t, i, L + "." + (j + 1), b.id))}
              <button onClick={() => agregarEn(b.id)} style={punteado}>＋ Agregar bajada</button>
            </div>
          </div>
        )
      })}
      {sueltos.map(([t, i], j) => fila(t, i, String(j + 1), null))}
      <div style={{ display: "flex", gap: 8, flexWrap: isMobile ? "wrap" : "nowrap" }}>
        <button onClick={() => agregarEn(null)} style={{ flex: "1 1 200px", border: "1.5px dashed #c9cfe2", background: "#fafbfd", borderRadius: 12, padding: temas.length ? "9px 12px" : "18px 12px", fontSize: 13, fontWeight: 700, color: NAVY, cursor: "pointer" }}>＋ {sueltos.length ? "Agregar otro acuerdo" : "Agregar un acuerdo"}</button>
        {conAsuntos && onNuevoAsunto && <button onClick={onNuevoAsunto} title="Un gran tema con varias acciones: dueño, fecha objetivo y su bajada por punto" style={{ flex: "1 1 200px", border: "1.5px dashed #9fb0db", background: "#f3f6fd", borderRadius: 12, padding: temas.length ? "9px 12px" : "18px 12px", fontSize: 13, fontWeight: 700, color: "#16213e", cursor: "pointer" }}>📂 Agregar asunto con bajadas</button>}
      </div>
    </div>
  )
}

function FullSheet({ show, onClose, title, children }) {
  if (!show) return null
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,20,40,0.45)", zIndex: 200, display: "flex", alignItems: "stretch", justifyContent: "center", padding: 14 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 16, width: "100%", maxWidth: 1500, display: "flex", flexDirection: "column", overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,0.28)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "13px 22px", borderBottom: "1px solid #eceef3", background: "#f8f9fc", flexShrink: 0 }}>
          <div style={{ fontSize: 17, fontWeight: 700, color: "#1C1C1E" }}>{title}</div>
          <button onClick={onClose} style={{ width: 32, height: 32, borderRadius: 9, border: "none", background: "#eceef3", cursor: "pointer", fontSize: 14, color: "#3A3A3C" }}>✕</button>
        </div>
        <div style={{ overflowY: "auto", padding: "18px 22px" }}>
          <div style={{ maxWidth: 1400, margin: "0 auto" }}>{children}</div>
        </div>
      </div>
    </div>
  )
}

/* ═══ BITÁCORA DE GESTIÓN DE UN COMPROMISO ═══ */
function SeguimientoTema({ avances, nombreDe, valor, setValor, onAgregar, busy }) {
  return (
    <div style={{ marginTop: 10, borderTop: "1px dashed #dfe3ef", paddingTop: 10 }}>
      <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
        <input value={valor} onChange={e => setValor(e.target.value)} onKeyDown={e => { if (e.key === "Enter") onAgregar() }} placeholder="Registrar avance, gestión o novedad de este compromiso..." style={{ ...css.input, padding: "8px 12px", fontSize: 13 }} autoFocus />
        <Bt v="pri" sm dis={!valor.trim() || busy} onClick={onAgregar}>{busy ? "..." : "Registrar"}</Bt>
      </div>
      {!avances.length && <div style={{ fontSize: 12, color: "#AEAEB2" }}>Sin avances registrados. El primer registro pasa el compromiso a "En curso" automáticamente.</div>}
      {avances.map(a => (
        <div key={a.id} style={{ display: "flex", gap: 8, padding: "6px 0", borderTop: "1px solid #f0f1f5" }}>
          <span style={{ fontSize: 12, lineHeight: "18px" }}>📝</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 12.5, color: "#3A3A3C" }}>{a.contenido}</div>
            <div style={{ fontSize: 10, color: "#AEAEB2", marginTop: 1 }}>{fFechaHora(a.created_at)} · {nombreDe(a.autor_id)}</div>
          </div>
        </div>
      ))}
    </div>
  )
}


/* ═══ PLAN DE ACCIÓN DE UN COMPROMISO — tareas y subtareas con check ═══ */
function PlanAccionTema({ tema, lista, nombreDe, usuariosDerivables, cuId, planAdd, setPlanAdd, busy, chkMap, onCrear, onCompletar, onAbrir, planListo, onCumplir, onAvisar }) {
  const roots = lista.filter(t => !t.tarea_padre_id || !lista.some(x => x.id === t.tarea_padre_id))
  const hijosDe = pid => lista.filter(t => t.tarea_padre_id === pid)
  const padreSel = planAdd.padreId ? lista.find(x => x.id === planAdd.padreId) : null
  const h = hoy()
  const Fila = ({ t, nivel }) => {
    const done = t.estado === "completada"
    const atr = t.fecha_vencimiento && t.fecha_vencimiento < h && !done
    const chk = chkMap && chkMap[t.id]
    return (
      <>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", paddingLeft: nivel * 22, borderTop: "1px solid #eef1f5" }}>
          <button onClick={() => !done && onCompletar(t)} disabled={done || busy} title={done ? "Completada" : "Marcar completada"}
            style={{ width: 20, height: 20, borderRadius: 6, border: done ? "none" : "2px solid #c3c9d9", background: done ? "#34C759" : "#fff", color: "#fff", cursor: done ? "default" : "pointer", fontSize: 12, lineHeight: "16px", flexShrink: 0, fontWeight: 800 }}>{done ? "✓" : ""}</button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 12.5, color: done ? "#AEAEB2" : "#1C1C1E", fontWeight: 600, textDecoration: done ? "line-through" : "none" }}>{t.titulo}</span>
            {chk && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: chk.done === chk.tot ? "#3B6D11" : "#854F0B" }}>✔ {chk.done}/{chk.tot}</span>}
            <div style={{ fontSize: 10.5, color: atr ? "#A32D2D" : "#AEAEB2", fontWeight: atr ? 700 : 400 }}>
              👤 {nombreDe(t.responsable_id)}{t.fecha_vencimiento ? " · 📅 " + fFecha(t.fecha_vencimiento) + (atr ? " ⚠ vencida" : "") : ""}{done && t.fecha_completada ? " · ✓ " + fFecha(t.fecha_completada) : ""}
            </div>
          </div>
          {t.responsable_id && t.responsable_id !== cuId && onAvisar && (
            <button onClick={() => onAvisar(t)} title="Avisar por correo y agendar" style={{ width: 24, height: 24, borderRadius: 6, background: "#eef1f8", border: "none", cursor: "pointer", fontSize: 11, color: NAVY, flexShrink: 0 }}>📧</button>
          )}
          <button onClick={() => setPlanAdd({ padreId: t.id, titulo: "", resp: "", fecha: "" })} title="Agregar subtarea" style={{ width: 24, height: 24, borderRadius: 6, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 13, color: "#1F6E54", flexShrink: 0, fontWeight: 800 }}>+</button>
          <button onClick={() => onAbrir(t)} title="Abrir detalle (checklist, evidencia, historial)" style={{ width: 24, height: 24, borderRadius: 6, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 11, color: NAVY, flexShrink: 0 }}>✎</button>
        </div>
        {hijosDe(t.id).map(hh => <Fila key={hh.id} t={hh} nivel={nivel + 1} />)}
      </>
    )
  }
  return (
    <div style={{ marginTop: 10, borderTop: "1px dashed #dfe3ef", paddingTop: 10 }}>
      {planListo && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: "#E1F5EE", border: "1px solid #bfe3d2", borderRadius: 10, padding: "8px 12px", marginBottom: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12.5, color: "#085041", fontWeight: 700 }}>✔ Plan de acción completado — todas las tareas están cerradas.</span>
          <Bt v="suc" sm onClick={onCumplir}>Marcar compromiso como Cumplido</Bt>
        </div>
      )}
      {!lista.length && <div style={{ fontSize: 12, color: "#AEAEB2", marginBottom: 6 }}>Sin tareas aún. Baja el compromiso a acciones concretas: cada tarea admite responsable, fecha, subtareas y checklist con evidencia (ábrela con ✎).</div>}
      {roots.map(t => <Fila key={t.id} t={t} nivel={0} />)}
      <div style={{ marginTop: 8, background: "#f8f9fc", border: "1px solid #eceef3", borderRadius: 10, padding: "8px 10px" }}>
        {padreSel && (
          <div style={{ fontSize: 11, color: "#1F6E54", fontWeight: 700, marginBottom: 6 }}>
            ↳ Subtarea de: {padreSel.titulo}
            <button onClick={() => setPlanAdd(p => ({ ...p, padreId: null }))} style={{ marginLeft: 8, border: "none", background: "none", color: "#A32D2D", cursor: "pointer", fontSize: 11, fontWeight: 700 }}>✕ quitar</button>
          </div>
        )}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <input value={planAdd.titulo} onChange={e => setPlanAdd(p => ({ ...p, titulo: e.target.value }))} onKeyDown={e => { if (e.key === "Enter") onCrear() }} placeholder={padreSel ? "Nueva subtarea..." : "Nueva tarea del compromiso..."} style={{ ...css.input, padding: "8px 12px", fontSize: 13, flex: "2 1 220px" }} />
          <select value={planAdd.resp} onChange={e => setPlanAdd(p => ({ ...p, resp: e.target.value }))} style={{ ...css.select, padding: "8px 10px", fontSize: 12.5, flex: "1 1 150px" }}>
            <option value="">— Responsable —</option>
            {usuariosDerivables.map(u => <option key={u.id} value={u.id}>{(u.nombre || u.correo) + (u.id === cuId ? " (yo)" : "")}</option>)}
          </select>
          <input type="date" value={planAdd.fecha} onChange={e => setPlanAdd(p => ({ ...p, fecha: e.target.value }))} style={{ ...css.input, padding: "8px 10px", fontSize: 12.5, flex: "0 1 150px" }} />
          <Bt v="pri" sm dis={!planAdd.titulo.trim() || busy} onClick={onCrear}>{busy ? "..." : "＋ Agregar"}</Bt>
        </div>
      </div>
    </div>
  )
}


/* ═══ PARSER DETERMINISTA DE ACTAS DE GEMINI ═══ */
const MESES_ES = { ene:1,feb:2,mar:3,abr:4,may:5,jun:6,jul:7,ago:8,sep:9,set:9,oct:10,nov:11,dic:12,
  enero:1,febrero:2,marzo:3,abril:4,mayo:5,junio:6,julio:7,agosto:8,septiembre:9,setiembre:9,octubre:10,noviembre:11,diciembre:12 }
function normTxt(s) { return (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim() }
function parseFechaActa(t) {
  let m = t.match(/(\d{1,2})\s+de\s+([a-zA-Zá\u00e9í\u00f3ú]+)\s+de\s+(\d{4})/i)
  if (m) { const mes = MESES_ES[normTxt(m[2])]; if (mes) return m[3] + "-" + String(mes).padStart(2, "0") + "-" + String(+m[1]).padStart(2, "0") }
  m = t.match(/([a-zA-Zá\u00e9í\u00f3ú]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/i)
  if (m) { const mes = MESES_ES[normTxt(m[1])]; if (mes) return m[3] + "-" + String(mes).padStart(2, "0") + "-" + String(+m[2]).padStart(2, "0") }
  return ""
}
function parseActaGemini(texto) {
  const lines = texto.split(/\r?\n/).map(l => l.replace(/^\s*[-*\u2022]\s*/, "").trim()).filter(Boolean)
  const idxDe = re => lines.findIndex(l => re.test(normTxt(l)))
  const iRes = idxDe(/^resumen$/)
  const iPas = idxDe(/^proximos pasos$/)
  const iDet = idxDe(/^detalles$/)
  let fecha = ""
  for (const l of lines.slice(0, 6)) { const f = parseFechaActa(l); if (f) { fecha = f; break } }
  let titulo = ""
  for (const l of lines) {
    const n = normTxt(l)
    if (parseFechaActa(l)) continue
    if (/^(invitad|archivos adjuntos|registros de la reunion|resumen|proximos pasos|detalles|transcripcion)/.test(n)) continue
    if (l.length < 6) continue
    titulo = l.replace(/\s+/g, " ").trim(); break
  }
  let invitadosRaw = ""
  const li = lines.find(l => /^invitad/i.test(normTxt(l)))
  if (li) invitadosRaw = li.replace(/^invitad[oa]s?/i, "").trim()
  let resumen = ""
  if (iRes >= 0) { const fin = iPas >= 0 ? iPas : (iDet >= 0 ? iDet : lines.length); resumen = lines.slice(iRes + 1, fin).join("\n").slice(0, 1400) }
  const pasos = []
  if (iPas >= 0) {
    const fin = iDet >= 0 ? iDet : lines.length
    for (const l of lines.slice(iPas + 1, fin)) {
      const s = l.trim(); if (!s) continue
      const mb = s.match(/^\[([^\]]+)\]\s*(.+)$/)
      let responsableBracket = "", cuerpo = s
      if (mb) { responsableBracket = mb[1].trim(); cuerpo = mb[2].trim() }
      const ci = cuerpo.indexOf(":")
      let raw = cuerpo, desc = ""
      if (ci > 0 && ci < 90) { raw = cuerpo.slice(0, ci).trim(); desc = cuerpo.slice(ci + 1).trim() }
      pasos.push({ responsableBracket, raw, desc })
    }
  }
  return { titulo, fecha, invitadosRaw, resumen, pasos }
}


/* ═══ MI SEMANA — la pantalla diaria de cada persona (móvil primero) ═══ */
function MiSemanaPanel({ cu, isMobile, loading, grupos, compromisos, entregablesRev, agenda, agendaTareas, agendaMsg, gcalOn, nombreDe, nombreProy, reuniones, avMap, diasDesde, estadoTema, vencidoTema, diasAbiertoTema, chkMap, onCompletar, onAbrirTarea, onAvanceComp, onRevisarEnt, onNueva, proximas, onAbrirActa, asuntosMios = [], onAbrirAsunto, asuntoTit }) {
  const h = hoy()
  const hora0 = new Date().getHours()
  const saludo = hora0 < 12 ? "Buenos días" : hora0 < 20 ? "Buenas tardes" : "Buenas noches"
  const fechaLarga = new Date(h + "T00:00:00").toLocaleDateString("es-CL", { weekday: "long", day: "numeric", month: "long" })
  const totalHoy = grupos.vencido.length + grupos.hoy.length
  const quietos = compromisos.filter(t => {
    if (TEMA_CERRADOS.includes(estadoTema(t))) return false
    const a = avMap[t.id], org = reuniones.find(x => x.id === t.reunion_id)
    const d = a?.ult ? diasDesde(a.ult) : diasAbiertoTema(t, org?.fecha)
    return d !== null && d >= 14
  }).length
  // Compromisos por urgencia: vencidos → sin movimiento → vencen esta semana → con plazo → sin plazo
  const finSem = (() => { const d = new Date(h + "T12:00:00"); d.setDate(d.getDate() + (7 - (d.getDay() || 7))); return fechaLocal(d) })()
  const rankC = t => {
    if (vencidoTema(t)) return 0
    const a = avMap[t.id], org = reuniones.find(x => x.id === t.reunion_id)
    const d = a?.ult ? diasDesde(a.ult) : diasAbiertoTema(t, org?.fecha)
    if (d !== null && d >= 14) return 1
    if (t.fecha_compromiso && t.fecha_compromiso <= finSem) return 2
    return t.fecha_compromiso ? 3 : 4
  }
  const compOrd = [...compromisos].sort((a, b) => rankC(a) - rankC(b) || String(a.fecha_compromiso || "9999").localeCompare(String(b.fecha_compromiso || "9999")))
  const prox = proximas || []

  const irA = id => { try { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }) } catch (e) { } }
  const Chip = ({ n, l, c, bg, go }) => (
    <div onClick={go ? () => irA(go) : undefined} title={go ? "Ver la lista" : undefined}
      style={{ flex: "1 1 90px", background: bg, borderRadius: 12, padding: "10px 12px", minWidth: 84, cursor: go ? "pointer" : "default", transition: "transform .12s", border: "1px solid transparent" }}
      onMouseEnter={e => { if (go) e.currentTarget.style.transform = "translateY(-2px)" }}
      onMouseLeave={e => { e.currentTarget.style.transform = "none" }}>
      <div style={{ fontSize: 22, fontWeight: 800, color: c, lineHeight: 1 }}>{n}</div>
      <div style={{ fontSize: 10.5, color: c, opacity: 0.85, fontWeight: 600, marginTop: 3 }}>{l}{go ? " ↓" : ""}</div>
    </div>
  )

  const TareaRow = ({ t, tono }) => {
    const chk = chkMap && chkMap[t.id]
    const ctx = t.proyecto_id ? nombreProy(t.proyecto_id) : (t.tema_id ? "🗓 Compromiso de acta" : "Tarea propia")
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 13px", borderTop: "1px solid #f0f1f5" }}>
        <button onClick={() => onCompletar(t)} title="Completar" style={{ width: 30, height: 30, borderRadius: 9, border: "2px solid #c3c9d9", background: "#fff", cursor: "pointer", fontSize: 13, color: "#34C759", flexShrink: 0, fontWeight: 800 }}>✓</button>
        <div style={{ flex: 1, minWidth: 0 }} onClick={() => onAbrirTarea(t)}>
          <div style={{ fontSize: 13.5, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {(t.es_hito ? "◆ " : "") + t.titulo}
            {chk && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: chk.done === chk.tot ? "#3B6D11" : "#854F0B" }}>✔ {chk.done}/{chk.tot}</span>}
          </div>
          <div style={{ fontSize: 11, color: tono || "#AEAEB2", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {ctx}{t.fecha_vencimiento ? " · " + fFecha(t.fecha_vencimiento) : ""}
          </div>
        </div>
        <button onClick={() => onAbrirTarea(t)} title="Abrir" style={{ width: 30, height: 30, borderRadius: 9, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 13, color: NAVY, flexShrink: 0 }}>✎</button>
      </div>
    )
  }

  const Bloque = ({ titulo, items, color, bg, vacio }) => {
    if (!items.length) return vacio ? <div style={{ fontSize: 12.5, color: "#AEAEB2", padding: "10px 2px" }}>{vacio}</div> : null
    return (
      <div style={{ marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: 12.5, fontWeight: 800, color, textTransform: "uppercase", letterSpacing: "0.03em" }}>{titulo}</span>
          <span style={{ fontSize: 11, fontWeight: 700, color, background: bg, borderRadius: 999, padding: "1px 8px" }}>{items.length}</span>
        </div>
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          {items.map(t => <TareaRow key={t.id} t={t} tono={color === "#A32D2D" ? "#A32D2D" : undefined} />)}
        </div>
      </div>
    )
  }

  return (
    <>
      {/* Cabecera personal */}
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontSize: isMobile ? 19 : 23, fontWeight: 800, color: "#1C1C1E", letterSpacing: "-0.02em" }}>{saludo}, {(cu.nombre || "").split(" ")[0] || "equipo"}</div>
        <div style={{ fontSize: 12.5, color: "#8E8E93", textTransform: "capitalize" }}>{fechaLarga}</div>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        <Chip n={grupos.vencido.length} l="Vencidas" c="#A32D2D" bg="#FDEAEA" go="sec-vencidas" />
        <Chip n={grupos.hoy.length} l="Vencen hoy" c="#854F0B" bg="#fdf3e6" go="sec-hoy" />
        <Chip n={grupos.semana.length} l="Esta semana" c="#0C447C" bg="#E6F1FB" go="sec-semana" />
        <Chip n={compromisos.length} l="Compromisos" c="#3C3489" bg="#EEEDFE" go="sec-compromisos" />
        {quietos > 0 && <Chip n={quietos} l="Sin movimiento" c="#854F0B" bg="#fdf3e6" go="sec-compromisos" />}
        {prox.length > 0 && <Chip n={prox.length} l="Reuniones" c="#0C447C" bg="#eef1f8" go="sec-reuniones" />}
        {asuntosMios.length > 0 && <Chip n={asuntosMios.length} l="Asuntos" c="#16213e" bg="#eef0f7" go="sec-asuntos" />}
      </div>

      {/* Próximas reuniones: qué viene y qué me toca rendir o exponer */}
      {prox.length > 0 && (
        <div id="sec-reuniones" style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#0C447C", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 6 }}>🗓 Tus próximas reuniones</div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
            {prox.map(({ r, mios, venc, expongo }) => {
              const esHoy = r.fecha === h
              return (
                <div key={r.id} onClick={() => onAbrirActa && onAbrirActa(r)} className="pmo-tr" style={{ display: "flex", alignItems: "center", gap: 11, padding: "10px 13px", borderTop: "1px solid #f0f1f5", cursor: "pointer" }}>
                  <div style={{ width: 50, flexShrink: 0, textAlign: "center", borderRadius: 9, background: esHoy ? "#FDEAEA" : "#eef1f8", padding: "5px 0" }}>
                    <div style={{ fontSize: 9.5, fontWeight: 800, color: esHoy ? "#A32D2D" : NAVY, textTransform: "uppercase", letterSpacing: "0.04em" }}>{esHoy ? "Hoy" : fDiaRel(r.fecha).split(" ")[0]}</div>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: "#1C1C1E" }}>{r.hora ? String(r.hora).slice(0, 5) : fFecha(r.fecha).slice(0, 5)}</div>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.titulo}</div>
                    <div style={{ fontSize: 11, color: "#8E8E93", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {fDiaRel(r.fecha)}{r.hora ? " " + String(r.hora).slice(0, 5) : ""}{r.lugar ? " · " + r.lugar : ""}
                      {mios.length > 0 && <span style={{ color: venc ? "#A32D2D" : "#3C3489", fontWeight: 700 }}> · rindes {mios.length} compromiso(s){venc ? " (" + venc + " vencido)" : ""}</span>}
                      {expongo > 0 && <span style={{ color: "#0C447C", fontWeight: 700 }}> · expones {expongo} tema(s)</span>}
                    </div>
                  </div>
                  <span style={{ fontSize: 12, color: NAVY, fontWeight: 700, flexShrink: 0 }}>Abrir →</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Agenda real de Google */}
      {gcalOn && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#3A3A3C", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 6 }}>📆 Tu agenda de hoy</div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
            {agenda === null && <div style={{ padding: "12px 14px", fontSize: 12.5, color: "#8E8E93" }}>Cargando tu agenda...</div>}
            {agenda !== null && !agenda.length && !(agendaTareas || []).length && <div style={{ padding: "12px 14px", fontSize: 12.5, color: "#AEAEB2" }}>{agendaMsg === "tasks_no_autorizado" ? "Sin eventos hoy en tu calendario." : (agendaMsg || "Sin eventos hoy en tu calendario.")}</div>}
            {(agenda || []).map((ev, i) => (
              <div key={i} style={{ display: "flex", gap: 12, padding: "10px 14px", borderTop: i ? "1px solid #f0f1f5" : "none", alignItems: "center" }}>
                <span style={{ fontSize: 12, fontWeight: 800, color: NAVY, minWidth: 46 }}>{ev.hora || "Día"}</span>
                <span style={{ flex: 1, fontSize: 13, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ev.titulo}</span>
                {ev.link && <a href={ev.link} target="_blank" rel="noreferrer" style={{ fontSize: 13, textDecoration: "none" }}>↗</a>}
              </div>
            ))}
            {(agendaTareas || []).map((tk, i) => (
              <div key={"gt" + i} style={{ display: "flex", gap: 12, padding: "10px 14px", borderTop: "1px solid #f0f1f5", alignItems: "center" }}>
                <span style={{ fontSize: 13, color: tk.vencida ? "#A32D2D" : "#8E8E93", minWidth: 46, fontWeight: 700 }}>○ Tarea</span>
                <span style={{ flex: 1, fontSize: 13, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {tk.titulo}
                  <span style={{ fontSize: 11, color: tk.vencida ? "#A32D2D" : "#AEAEB2", marginLeft: 7 }}>
                    {tk.lista ? tk.lista : ""}{tk.vence ? (tk.vencida ? " · venció " + fFecha(tk.vence) : " · vence hoy") : " · sin fecha"}
                  </span>
                </span>
                {tk.link && <a href={tk.link} target="_blank" rel="noreferrer" style={{ fontSize: 13, textDecoration: "none" }}>↗</a>}
              </div>
            ))}
            {agendaMsg === "tasks_no_autorizado" && (
              <div style={{ padding: "8px 14px", borderTop: "1px solid #f0f1f5", fontSize: 11, color: "#AEAEB2" }}>
                Las tareas de Google no están autorizadas todavía (falta el permiso de Tasks en la delegación de dominio).
              </div>
            )}
          </div>
        </div>
      )}

      {loading && <div style={{ textAlign: "center", padding: 30, color: "#8E8E93", fontSize: 13 }}>Cargando...</div>}

      <div id="sec-vencidas" /><Bloque titulo="⚠ Vencidas" items={grupos.vencido} color="#A32D2D" bg="#FDEAEA" />
      <div id="sec-hoy" /><Bloque titulo="Hoy" items={grupos.hoy} color="#854F0B" bg="#fdf3e6" />
      <div id="sec-semana" /><Bloque titulo="Esta semana" items={grupos.semana} color="#0C447C" bg="#E6F1FB" />
      <Bloque titulo="Más adelante" items={grupos.despues} color="#5F5E5A" bg="#F2F2F7" />
      <Bloque titulo="Sin fecha" items={grupos.sinfecha} color="#5F5E5A" bg="#F2F2F7" />

      {!loading && !grupos.vencido.length && !grupos.hoy.length && !grupos.semana.length && !grupos.despues.length && !grupos.sinfecha.length && (
        <div style={{ textAlign: "center", padding: "34px 20px", background: "#fff", borderRadius: 14, border: "1px solid #eceef3", marginBottom: 14 }}>
          <div style={{ fontSize: 34, marginBottom: 8 }}>✅</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#3A3A3C" }}>No tienes tareas pendientes</div>
          <div style={{ fontSize: 12.5, color: "#8E8E93", marginTop: 4 }}>Usa el botón + para agregar una.</div>
        </div>
      )}

      <div id="sec-compromisos" />
      {/* Asuntos que lidero: el gran tema y cómo van sus bajadas */}
      {asuntosMios.length > 0 && (
        <div id="sec-asuntos" style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#16213e", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 6 }}>📂 Asuntos que lideras</div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
            {asuntosMios.map(({ a, s, mesa }) => {
              const S = ASU_SALUD[s.k] || ASU_SALUD.ok
              return (
                <div key={a.id} onClick={() => onAbrirAsunto && onAbrirAsunto(a)} className="pmo-tr" style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 13px", borderTop: "1px solid #f0f1f5", cursor: "pointer", flexWrap: isMobile ? "wrap" : "nowrap" }}>
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: S.c, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.titulo}</div>
                    <div style={{ fontSize: 11, color: "#8E8E93", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{mesa}{a.fecha_objetivo ? " · objetivo " + fFecha(a.fecha_objetivo) : ""}{s.prox ? " · próximo plazo " + fFecha(s.prox) : ""}</div>
                  </div>
                  <div style={{ width: 130, flexShrink: 0 }}>
                    <div style={{ fontSize: 10.5, color: "#5F5E5A", marginBottom: 3 }}>{s.cerr}/{s.tot} bajadas cerradas{s.ven ? <span style={{ color: "#A32D2D", fontWeight: 800 }}> · ⚠ {s.ven}</span> : null}</div>
                    <div style={{ height: 5, borderRadius: 999, background: "#eceef3", overflow: "hidden" }}><div style={{ width: s.pct + "%", height: "100%", background: S.c }} /></div>
                  </div>
                  <span title={s.motivos.join(" · ") || "Sin alertas"} style={{ fontSize: 10.5, fontWeight: 800, color: S.c, background: S.bg, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap", flexShrink: 0 }}>{S.l}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Mis compromisos de acta */}
      {compromisos.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#3C3489", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 6 }}>🎯 Mis compromisos de acta</div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
            {compOrd.map(t => {
              const org = reuniones.find(x => x.id === t.reunion_id)
              const a = avMap[t.id]
              const ultD = a?.ult ? diasDesde(a.ult) : null
              const abierto = diasAbiertoTema(t, org?.fecha)
              const quieto = (ultD === null ? abierto : ultD) >= 14
              const vc = vencidoTema(t)
              const ec = TEMA_ESTADOS[estadoTema(t)] || TEMA_ESTADOS.no_iniciado
              return (
                <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 13px", borderTop: "1px solid #f0f1f5" }}>
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: ec.dot, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.tema || t.acuerdo}</div>
                    <div style={{ fontSize: 11, color: quieto || vc ? "#A32D2D" : "#AEAEB2", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {asuntoTit && asuntoTit(t) ? "📂 " + asuntoTit(t) + " · " : ""}{org ? "🗓 " + org.titulo + " · " : ""}{ec.l}{vc ? " · vencido hace " + diasDesde(t.fecha_compromiso) + " d" : (t.fecha_compromiso ? " · plazo " + fFecha(t.fecha_compromiso) : "")}{quieto ? " · 🔕 sin movimiento" : (ultD !== null ? " · últ. avance hace " + ultD + " d" : "")}
                    </div>
                  </div>
                  {org && onAbrirActa && <button onClick={() => onAbrirActa(org, t)} title={"Abrir el acta: " + org.titulo} style={{ padding: "7px 10px", borderRadius: 9, background: "#f4f5f9", border: "none", cursor: "pointer", fontSize: 12, color: NAVY, flexShrink: 0, fontWeight: 700 }}>🗓 Acta</button>}
                  <button onClick={() => onAvanceComp(t)} title="Registrar avance" style={{ padding: "7px 12px", borderRadius: 9, background: quieto ? "#A32D2D" : "#f4f5f9", border: "none", cursor: "pointer", fontSize: 12, color: quieto ? "#fff" : NAVY, flexShrink: 0, fontWeight: 700 }}>💬 Avance</button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Entregables esperando mi aprobación */}
      {entregablesRev.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#0C447C", textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: 6 }}>📎 Esperan tu revisión</div>
          <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
            {entregablesRev.map(e => (
              <div key={e.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 13px", borderTop: "1px solid #f0f1f5" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "#1C1C1E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.nombre}</div>
                  <div style={{ fontSize: 11, color: "#AEAEB2" }}>{nombreProy(e.proyecto_id)} · entregó {nombreDe(e.entregado_por)}</div>
                </div>
                <Bt v="amb" sm onClick={() => onRevisarEnt(e)}>Revisar</Bt>
              </div>
            ))}
          </div>
        </div>
      )}

      {!gcalOn && (
        <div style={{ fontSize: 11.5, color: "#8E8E93", background: "#F2F2F7", borderRadius: 10, padding: "9px 12px", marginBottom: 60 }}>
          📆 La sincronización automática con Google Calendar está desactivada. Al activarla, tus tareas se agendan solas y verás aquí tu agenda del día.
        </div>
      )}
    </>
  )
}


/* ═══ OBJETIVOS — el marcador: ¿vamos ganando o perdiendo? ═══ */
const OBJ_SEM = {
  sin_medicion: { l: "Sin medición", c: "#5F5E5A", bg: "#F2F2F7", bar: "#C7C7CC", ic: "○" },
  ganando:   { l: "Vamos ganando",   c: "#27500A", bg: "#E1F5EE", bar: "#34C759", ic: "▲" },
  riesgo:    { l: "En riesgo",       c: "#854F0B", bg: "#fdf3e6", bar: "#FF9F0A", ic: "≈" },
  perdiendo: { l: "Vamos perdiendo", c: "#A32D2D", bg: "#FDEAEA", bar: "#E24B4A", ic: "▼" },
  vencido:   { l: "Plazo vencido",   c: "#A32D2D", bg: "#FDEAEA", bar: "#A32D2D", ic: "⚠" },
  logrado:   { l: "Meta lograda",    c: "#27500A", bg: "#E1F5EE", bar: "#34C759", ic: "✔" },
  pausado:   { l: "Pausada",         c: "#5F5E5A", bg: "#F2F2F7", bar: "#AEAEB2", ic: "❙❙" }
}
function ObjetivosPanel({ objetivos, objStats, vinculos, alineacion, mediciones, nombreDe, isMobile, loading, puedeEditar, puedeMedir, onAnular, cuId, onNueva, onEditar, onMedir }) {
  const [anulaMed, setAnulaMed] = useState(null)   // { m, o }
  const [anulaMotivo, setAnulaMotivo] = useState("")
  const activos = objetivos.filter(o => o.estado === "activo")
  const cerrados = objetivos.filter(o => o.estado !== "activo")
  const fmtVal = (v, u) => (u === "CLP" ? fmt(v) : (u === "%" ? v + "%" : v + " " + (u || "")))

  const Card = ({ o }) => {
    const st = objStats(o)
    const sem = OBJ_SEM[st.est] || OBJ_SEM.riesgo
    const v = vinculos[o.id] || { proy: 0, comp: 0, compCumpl: 0 }
    const meds = mediciones.filter(m => m.objetivo_id === o.id).slice(0, 6)
    return (
      <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", padding: isMobile ? 14 : 18, marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
          <div style={{ flex: 1, minWidth: 190 }}>
            <div style={{ fontSize: isMobile ? 15 : 17, fontWeight: 800, color: "#1C1C1E", letterSpacing: "-0.01em" }}>{o.nombre}</div>
            <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 3 }}>
              {o.indicador ? o.indicador + " · " : ""}de {fmtVal(st.ini, o.unidad)} a {fmtVal(st.meta, o.unidad)} · al {fFecha(o.fecha_meta)}
              {o.responsable_id ? " · 👤 " + nombreDe(o.responsable_id) : ""}
            </div>
          </div>
          <span style={{ background: sem.bg, color: sem.c, fontSize: 11.5, fontWeight: 800, borderRadius: 999, padding: "5px 12px", height: "fit-content", whiteSpace: "nowrap" }}>{sem.ic} {sem.l}</span>
        </div>

        <div style={{ display: "flex", alignItems: "flex-end", gap: 16, flexWrap: "wrap", marginBottom: 6 }}>
          <div>
            <div style={{ fontSize: isMobile ? 29 : 37, fontWeight: 800, color: sem.c, lineHeight: 1, letterSpacing: "-0.03em" }}>{st.sinMedir ? "—" : fmtVal(st.act, o.unidad)}</div>
            <div style={{ fontSize: 10, color: "#AEAEB2", fontWeight: 700, marginTop: 3, letterSpacing: "0.04em" }}>
              {st.sinMedir ? "SIN MEDIR AÚN" : ((o.indicador || "VALOR").toUpperCase().slice(0, 22) + " HOY")}
            </div>
          </div>
          <div style={{ flex: 1, minWidth: 170 }}>
            <div style={{ position: "relative", height: 14, background: "#f0f1f5", borderRadius: 999 }}>
              <div style={{ width: st.pct + "%", height: "100%", background: sem.bar, borderRadius: 999, transition: "width .3s" }} />
              {st.est !== "logrado" && st.esperado > 0 && st.esperado < 100 && (
                <div title={"Deberíamos ir en " + st.esperado + "%"} style={{ position: "absolute", left: st.esperado + "%", top: -4, width: 2, height: 22, background: "#1C1C1E", opacity: 0.5 }} />
              )}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 10.5, color: "#8E8E93", marginTop: 5, flexWrap: "wrap" }}>
              <span><strong style={{ color: sem.c }}>{st.pct}%</strong> del camino</span>
              <span>esperado {st.esperado}%{st.est !== "logrado" && st.brecha !== 0 ? (st.brecha > 0 ? " (+" + st.brecha + ")" : " (" + st.brecha + ")") : ""}</span>
              <span>{st.diasRest >= 0 ? st.diasRest + " d restantes" : Math.abs(st.diasRest) + " d de atraso"}</span>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", paddingTop: 11, marginTop: 6, borderTop: "1px dashed #eceef3" }}>
          <span style={{ fontSize: 11, color: "#5F5E5A", background: "#F2F2F7", borderRadius: 999, padding: "3px 10px", fontWeight: 600 }}>📋 {v.proy} proyecto(s)</span>
          <span style={{ fontSize: 11, color: "#5F5E5A", background: "#F2F2F7", borderRadius: 999, padding: "3px 10px", fontWeight: 600 }}>🎯 {v.comp} compromiso(s) abierto(s)</span>
          {v.compCumpl > 0 && <span style={{ fontSize: 11, color: "#27500A", background: "#E1F5EE", borderRadius: 999, padding: "3px 10px", fontWeight: 700 }}>✔ {v.compCumpl} cumplido(s)</span>}
          {v.proy + v.comp + v.compCumpl === 0 && <span style={{ fontSize: 11.5, color: "#A32D2D", fontWeight: 600 }}>⚠ Nada enganchado: nadie está empujando esta meta</span>}
          <span style={{ flex: 1 }} />
          {puedeMedir && puedeMedir(o)
            ? <Bt v="pri" sm onClick={() => onMedir(o)}>＋ Medición</Bt>
            : <span title="Solo el responsable de la meta puede medirla" style={{ fontSize: 11, color: "#AEAEB2", fontWeight: 600 }}>🔒 mide {(nombreDe(o.responsable_id) || "el responsable").split(" ")[0]}</span>}
          {puedeEditar && <Bt v="gry" sm onClick={() => onEditar(o)}>✎</Bt>}
        </div>

        {/* Gobierno del dato: cadencia, fuente y estado de la línea base */}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 9, fontSize: 11, color: "#8E8E93" }}>
          <span>⏱ cadencia {st.cadencia} d</span>
          {st.medAtrasada && <span style={{ color: "#854F0B", fontWeight: 700 }}>⚠ medición atrasada ({st.sinMedir ? "nunca medida" : "hace " + st.diasSinMedir + " d"})</span>}
          {!st.medAtrasada && st.ultMed && <span>última medición {fFecha(st.ultMed)}</span>}
          {!o.baseline_validado && <span style={{ color: "#0C447C", fontWeight: 700 }}>ℹ línea base sin validar</span>}
          {o.fuente_dato && <span>📄 {o.fuente_dato}</span>}
          <span>🏷 {o.alcance === "sucursal" ? "sucursal" : o.alcance === "area" ? "área" : "empresa"}</span>
        </div>

        {meds.length > 0 && (
          <div style={{ marginTop: 10, borderTop: "1px dashed #f0f1f5", paddingTop: 8 }}>
            {meds.map(m => (
              <div key={m.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 11, color: "#8E8E93", padding: "2px 0", textDecoration: m.anulada_en ? "line-through" : "none", opacity: m.anulada_en ? 0.6 : 1 }}>
                <strong style={{ color: "#3A3A3C", fontSize: 12 }}>{fmtVal(Number(m.valor), o.unidad)}</strong>
                <span>{fFecha(m.fecha)}</span>
                <span>· midió {nombreDe(m.autor_id)}</span>
                {m.evidencia && <span>· 📄 {m.evidencia}</span>}
                {m.nota && <span>· {m.nota}</span>}
                {m.anulada_en && <span style={{ color: "#A32D2D", fontWeight: 700 }}>· ANULADA: {m.anulada_motivo}</span>}
                {!m.anulada_en && puedeMedir && puedeMedir(o) && (
                  <button onClick={() => { setAnulaMed({ m, o }); setAnulaMotivo("") }} title="Anular medición errónea" style={{ border: "none", background: "transparent", color: "#A32D2D", cursor: "pointer", fontSize: 11, fontWeight: 700 }}>anular</button>
                )}
              </div>
            ))}
          </div>
        )}
        {o.descripcion && <div style={{ fontSize: 11.5, color: "#8E8E93", marginTop: 9, lineHeight: 1.5 }}>{o.descripcion}</div>}
      </div>
    )
  }

  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: isMobile ? 17 : 20, fontWeight: 800, color: "#1C1C1E", letterSpacing: "-0.02em" }}>Metas de la empresa</div>
          <div style={{ fontSize: 12, color: "#8E8E93" }}>Pocas, medibles y con dueño. Todo lo que hacemos debería empujar una de estas.</div>
        </div>
        {puedeEditar && <Bt v="pri" sm ic="➕" onClick={onNueva}>Nueva meta</Bt>}
      </div>

      <div style={{ background: NAVY, borderRadius: 14, padding: isMobile ? 14 : 18, marginBottom: 16, color: "#eef1f8" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 34, fontWeight: 800, lineHeight: 1, color: alineacion.pct >= 60 ? "#7ed957" : alineacion.pct >= 30 ? "#f0b25a" : "#f2707a" }}>{alineacion.pct}%</div>
            <div style={{ fontSize: 10, color: "#9aa3bd", fontWeight: 700, marginTop: 4, letterSpacing: "0.04em" }}>{alineacion.propio ? "TU ALINEACIÓN" : "ALINEACIÓN"}</div>
          </div>
          <div style={{ flex: 1, minWidth: 210 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 3 }}>
              {alineacion.propio
                ? "De tus " + alineacion.tot + " iniciativas activas, " + alineacion.ali + " empujan una meta"
                : alineacion.ali + " de " + alineacion.tot + " iniciativas de la empresa empujan una meta"}
            </div>
            <div style={{ fontSize: 11.5, color: "#9aa3bd", lineHeight: 1.5 }}>
              Sin meta asociada: {alineacion.proySin} proyecto(s) y {alineacion.compSin} compromiso(s).
              {alineacion.propio ? " Etiqueta tus compromisos a una meta para que tu trabajo cuente en el marcador." : " Eso es el torbellino: trabajo real que no mueve las metas del trimestre."}
            </div>
          </div>
        </div>
      </div>

      {loading && <div style={{ textAlign: "center", padding: 30, color: "#8E8E93", fontSize: 13 }}>Cargando...</div>}

      {!loading && !objetivos.length && (
        <div style={{ textAlign: "center", padding: "40px 24px", background: "#fff", borderRadius: 14, border: "1px solid #eceef3" }}>
          <div style={{ fontSize: 36, marginBottom: 10 }}>🧭</div>
          <div style={{ fontSize: 15, fontWeight: 700, color: "#3A3A3C" }}>Aún no hay metas definidas</div>
          <div style={{ fontSize: 12.5, color: "#8E8E93", marginTop: 6, maxWidth: 430, margin: "6px auto 0", lineHeight: 1.55 }}>
            Define 3 a 5 metas para el trimestre en formato "de X a Y para cuándo". Ejemplo real salido de tus actas: <strong>exactitud de inventario de 50% a 70% al 16 de septiembre</strong>.
          </div>
          {puedeEditar && <div style={{ marginTop: 14 }}><Bt v="pri" onClick={onNueva}>Crear la primera meta</Bt></div>}
        </div>
      )}

      {activos.map(o => <Card key={o.id} o={o} />)}

      {cerrados.length > 0 && (
        <>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.03em", margin: "18px 0 8px" }}>Cerradas ({cerrados.length})</div>
          {cerrados.map(o => <Card key={o.id} o={o} />)}
        </>
      )}

      {/* GUÍA · ANULAR MEDICIÓN */}
      <Sheet show={!!anulaMed} onClose={() => setAnulaMed(null)} title="Anular medición">
        {anulaMed && (
          <>
            <div style={{ background: "#FDEAEA", borderRadius: 10, padding: "10px 13px", marginBottom: 12 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#A32D2D" }}>{fmtVal(Number(anulaMed.m.valor), anulaMed.o.unidad)} · {fFecha(anulaMed.m.fecha)}</div>
              <div style={{ fontSize: 11.5, color: "#A32D2D", opacity: 0.85, marginTop: 2 }}>Medición de "{anulaMed.o.nombre}" registrada por {nombreDe(anulaMed.m.autor_id)}</div>
            </div>
            <div style={{ fontSize: 12.5, color: "#3A3A3C", lineHeight: 1.6, marginBottom: 12 }}>
              Anular <strong>no borra</strong>: la medición queda tachada en el historial con tu motivo, y el <strong>valor actual de la meta vuelve a la medición válida anterior</strong>. Úsalo para errores de digitación o datos de fuente equivocada — nunca para "mejorar" el marcador.
            </div>
            <Fl l="¿Por qué se anula? (queda visible en el historial)" req>
              <textarea value={anulaMotivo} onChange={e => setAnulaMotivo(e.target.value)} rows={2}
                placeholder={'Ej: "error de digitación: era 5' + '4%, no 45%" · "se contó solo La Granja, la meta es de empresa"'}
                style={{ ...css.input, resize: "vertical" }} autoFocus />
            </Fl>
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <Bt v="gry" full onClick={() => setAnulaMed(null)}>Cancelar</Bt>
              <button onClick={() => { const a = anulaMed; setAnulaMed(null); onAnular(a.m, anulaMotivo.trim()) }} disabled={!anulaMotivo.trim()}
                style={{ flex: 1, padding: "11px 16px", borderRadius: 10, border: "none", background: !anulaMotivo.trim() ? "#e8b4b4" : "#A32D2D", color: "#fff", fontSize: 14, fontWeight: 700, cursor: !anulaMotivo.trim() ? "not-allowed" : "pointer" }}>
                Anular medición
              </button>
            </div>
          </>
        )}
      </Sheet>
    </>
  )
}

/* ═══ MODO EMBEBIDO — tab "Gestión" dentro de las apps de área ═══
   Uso: <PmoGestion cu={cu} area="comercial" />
   área ∈ AREAS (finanzas · comercial · negocios · operacion · personas); la app Compras usa "negocios".
   Reglas: estricto SIEMPRE (cada usuario ve solo lo asignado o donde participa, incluso admin);
   sin header propio, sin onboarding, sin deep-link ?tarea=; tab persistida en pmo_tab_emb.
   `area` queda reservada para defaults de la Etapa 1 (no altera visibilidad: lo estricto manda). */
export function PmoGestion({ cu, area = null }) {
  return <ProyectosApp cu={cu} setAppActual={() => { }} embedded area={area} />
}

/* ═══ RUTINAS — tareas programadas recurrentes ═══
   Tabla pmo_rutinas · generador fn_pmo_generar_rutinas() · cron pmo_rutinas_generar 11:30 UTC.
   Cada ocurrencia es una pmo_tarea normal (origen_tipo='rutina'): aparece en Mi semana, en el correo
   diario y en la rendición. Visibilidad estricta: responsable o creador (gerencia ve todo en standalone). */
const DIAS_SEM = [[1, "L"], [2, "M"], [3, "X"], [4, "J"], [5, "V"], [6, "S"], [7, "D"]]
const RUT_VACIA = { titulo: "", descripcion: "", responsable_id: "", frecuencia: "dias", dias_semana: [1, 2, 3, 4, 5], dia_mes: "1", fecha_inicio: "", fecha_fin: "", prioridad: "media", area: "" }
const RUT_FREC = { dias: "Días de la semana", quincenal: "Cada 2 semanas", mensual: "Mensual" }
const descFrec = r => {
  if (r.frecuencia === "quincenal") return "Cada 2 semanas"
  if (r.frecuencia === "mensual") return "Mensual · día " + r.dia_mes
  const d = (r.dias_semana || []).slice().sort()
  if (d.length === 7) return "Todos los días"
  if (d.join() === "1,2,3,4,5") return "Lunes a viernes"
  return DIAS_SEM.filter(([n]) => d.includes(n)).map(([, l]) => l).join(" · ") || "—"
}

function RutinasPanel({ cu, usuarios, nombreDe, esGlobal, puedeAsignar, areaDefault, isMobile, setMsg, onGenerado }) {
  const [rows, setRows] = useState([])
  const [conteo, setConteo] = useState({})
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState("")
  const [show, setShow] = useState(false)
  const [edit, setEdit] = useState(null)
  const [f, setF] = useState(RUT_VACIA)
  const [busy, setBusy] = useState(false)

  const cargarR = async () => {
    setLoading(true); setErr("")
    try {
      const { data, error } = await supabase.from('pmo_rutinas').select('*').order('created_at', { ascending: false })
      if (error) throw error
      const vis = esGlobal ? (data || []) : (data || []).filter(r => r.responsable_id === cu.id || r.created_by === cu.id)
      setRows(vis)
      const ids = vis.map(r => r.id)
      const m = {}
      if (ids.length) {
        const desde = fechaLocal(new Date(Date.now() - 30 * 864e5))
        const { data: ts } = await supabase.from('pmo_tareas').select('origen_id,estado,eliminado_en')
          .eq('origen_tipo', 'rutina').in('origen_id', ids).gte('fecha_vencimiento', desde).lte('fecha_vencimiento', hoy())
        ;(ts || []).filter(t => !t.eliminado_en).forEach(t => { const x = m[t.origen_id] = m[t.origen_id] || { tot: 0, ok: 0 }; x.tot++; if (t.estado === "completada") x.ok++ })
      }
      setConteo(m)
    } catch (e) { setErr(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { cargarR() }, [cu.id, esGlobal])

  const puedeEditarR = r => esGlobal || r.created_by === cu.id
  const abrirNueva = () => { setEdit(null); setF({ ...RUT_VACIA, responsable_id: cu.id, fecha_inicio: hoy(), area: areaDefault && AREAS[areaDefault] ? areaDefault : "" }); setShow(true) }
  const abrirEdit = r => {
    setEdit(r)
    setF({ titulo: r.titulo || "", descripcion: r.descripcion || "", responsable_id: r.responsable_id || "", frecuencia: r.frecuencia || "dias",
      dias_semana: Array.isArray(r.dias_semana) ? r.dias_semana : [], dia_mes: String(r.dia_mes || 1), fecha_inicio: r.fecha_inicio || hoy(),
      fecha_fin: r.fecha_fin || "", prioridad: r.prioridad || "media", area: r.area || "" })
    setShow(true)
  }
  const togDia = d => setF(x => ({ ...x, dias_semana: x.dias_semana.includes(d) ? x.dias_semana.filter(y => y !== d) : [...x.dias_semana, d].sort() }))

  const guardar = async () => {
    if (!f.titulo.trim()) { setMsg({ t: "error", x: "La rutina necesita un título" }); return }
    if (!f.responsable_id) { setMsg({ t: "error", x: "La rutina necesita un responsable" }); return }
    if (f.responsable_id !== cu.id && !puedeAsignar) { setMsg({ t: "error", x: "Solo puedes programar rutinas para ti" }); return }
    if (f.frecuencia === "dias" && !f.dias_semana.length) { setMsg({ t: "error", x: "Elige al menos un día de la semana" }); return }
    const dm = Number(f.dia_mes)
    if (f.frecuencia === "mensual" && !(dm >= 1 && dm <= 28)) { setMsg({ t: "error", x: "El día del mes debe estar entre 1 y 28" }); return }
    if (!f.fecha_inicio) { setMsg({ t: "error", x: "Indica desde cuándo corre la rutina" }); return }
    if (f.fecha_fin && f.fecha_fin < f.fecha_inicio) { setMsg({ t: "error", x: "La fecha de término no puede ser anterior al inicio" }); return }
    setBusy(true)
    try {
      const row = {
        titulo: f.titulo.trim(), descripcion: f.descripcion.trim() || null, responsable_id: f.responsable_id,
        area: f.area || null, frecuencia: f.frecuencia,
        dias_semana: f.frecuencia === "dias" ? f.dias_semana : null,
        dia_mes: f.frecuencia === "mensual" ? dm : null,
        fecha_inicio: f.fecha_inicio, fecha_fin: f.fecha_fin || null, prioridad: f.prioridad,
        updated_at: new Date().toISOString()
      }
      let error
      if (edit) ({ error } = await supabase.from('pmo_rutinas').update(row).eq('id', edit.id))
      else ({ error } = await supabase.from('pmo_rutinas').insert({ ...row, id: "RUT-" + uid(), created_by: cu.id, activo: true }))
      if (error) throw error
      // Genera ya la ocurrencia de hoy (idempotente: no duplica lo que el cron haya creado)
      let n = 0
      try { const r = await supabase.rpc('fn_pmo_generar_rutinas'); n = Number(r.data) || 0 } catch (e) { }
      setMsg({ t: "ok", x: (edit ? "Rutina actualizada" : "Rutina programada") + (n ? " · " + n + " tarea(s) de hoy creadas" : "") })
      setShow(false); setEdit(null)
      await cargarR()
      if (n && onGenerado) await onGenerado()
    } catch (e) { setMsg({ t: "error", x: e.message }) } finally { setBusy(false) }
  }
  const togActivo = async r => {
    const { error } = await supabase.from('pmo_rutinas').update({ activo: !r.activo, updated_at: new Date().toISOString() }).eq('id', r.id)
    if (error) { setMsg({ t: "error", x: error.message }); return }
    setMsg({ t: "ok", x: r.activo ? "Rutina pausada: no generará más tareas" : "Rutina reactivada" })
    cargarR()
  }
  const eliminar = async r => {
    if (!window.confirm("¿Eliminar la rutina \"" + r.titulo + "\"? Las tareas ya generadas se conservan.")) return
    const { error } = await supabase.from('pmo_rutinas').delete().eq('id', r.id)
    if (error) { setMsg({ t: "error", x: error.message }); return }
    setMsg({ t: "ok", x: "Rutina eliminada (sus tareas históricas se conservan)" })
    cargarR()
  }

  const th = { fontSize: 11, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.03em", textAlign: "left", padding: "8px 10px", whiteSpace: "nowrap" }
  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 800, color: "#1C1C1E" }}>↻ Rutinas · tareas programadas</div>
          <div style={{ fontSize: 12, color: "#8E8E93" }}>Lo que se repite no se recuerda: se programa. Cada día que toca, la tarea aparece sola en Mi semana y en el correo diario de la mañana.</div>
        </div>
        <Bt v="pri" sm ic="➕" onClick={abrirNueva}>Nueva rutina</Bt>
      </div>
      {err && <div style={{ padding: 12, background: "#fdeaea", color: "#A32D2D", borderRadius: 10, fontSize: 12.5, marginBottom: 10 }}>⚠ {err}</div>}
      {loading ? <div style={{ textAlign: "center", padding: 40, color: "#8E8E93", fontSize: 13 }}>Cargando...</div> : !rows.length ? (
        <div style={{ textAlign: "center", padding: 36, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#8E8E93", fontSize: 13, lineHeight: 1.6 }}>
          Aún no tienes rutinas.<br />Ejemplos: "Revisar cuadratura de caja" (lunes a viernes) · "Conteo cíclico clase A" (lunes y jueves) · "Informe de ventas al directorio" (mensual, día 5).
        </div>
      ) : (
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr style={{ background: "#fafbfd" }}>
                <th style={th}>Rutina</th><th style={th}>Responsable</th><th style={th}>Frecuencia</th><th style={th}>Área</th>
                <th style={th}>Vigencia</th><th style={th}>Cumplimiento 30 d</th><th style={th}>Estado</th><th style={th}></th>
              </tr></thead>
              <tbody>
                {rows.map(r => {
                  const c = conteo[r.id]; const pct = c && c.tot ? Math.round(100 * c.ok / c.tot) : null
                  return (
                    <tr key={r.id} className="pmo-tr" style={{ opacity: r.activo ? 1 : 0.55 }}>
                      <td className="pmo-td"><div style={{ fontWeight: 700, color: "#1C1C1E" }}>{r.titulo}</div>{r.descripcion && <div style={{ fontSize: 11, color: "#AEAEB2", maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.descripcion}</div>}</td>
                      <td className="pmo-td" style={{ whiteSpace: "nowrap" }}>{nombreDe(r.responsable_id)}</td>
                      <td className="pmo-td" style={{ whiteSpace: "nowrap" }}>{descFrec(r)}</td>
                      <td className="pmo-td">{AREAS[r.area] ? <Bd c={AREAS[r.area].c} bg={AREAS[r.area].bg}>{AREAS[r.area].l}</Bd> : <span style={{ color: "#AEAEB2", fontSize: 12 }}>—</span>}</td>
                      <td className="pmo-td" style={{ whiteSpace: "nowrap", fontSize: 12 }}>{fFecha(r.fecha_inicio)}{r.fecha_fin ? " → " + fFecha(r.fecha_fin) : " → sin término"}</td>
                      <td className="pmo-td" style={{ whiteSpace: "nowrap" }}>{pct === null ? <span style={{ color: "#AEAEB2", fontSize: 12 }}>sin ocurrencias</span> : <span style={{ fontWeight: 800, color: pct >= 80 ? "#3B6D11" : pct >= 50 ? "#854F0B" : "#A32D2D" }}>{pct}% <span style={{ fontWeight: 500, color: "#8E8E93", fontSize: 11 }}>({c.ok}/{c.tot})</span></span>}</td>
                      <td className="pmo-td">{r.activo ? <Bd c="#27500A" bg="#E1F5EE">Activa</Bd> : <Bd c="#5F5E5A" bg="#F2F2F7">Pausada</Bd>}</td>
                      <td className="pmo-td" style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                        {puedeEditarR(r) && <>
                          <Bt v="gry" sm onClick={() => abrirEdit(r)}>✎</Bt>{" "}
                          <Bt v="gry" sm onClick={() => togActivo(r)}>{r.activo ? "⏸" : "▶"}</Bt>{" "}
                          <Bt v="gry" sm onClick={() => eliminar(r)}>🗑</Bt>
                        </>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Sheet show={show} onClose={() => { setShow(false); setEdit(null) }} title={edit ? "Editar rutina" : "Nueva rutina"}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Fl l="¿Qué hay que hacer?" req>
            <input value={f.titulo} onChange={e => setF(x => ({ ...x, titulo: e.target.value }))} placeholder="Ej: Revisar cuadratura de caja del día anterior" style={css.input} autoFocus />
          </Fl>
          <Fl l="Detalle / criterio de cumplimiento">
            <textarea value={f.descripcion} onChange={e => setF(x => ({ ...x, descripcion: e.target.value }))} rows={2} placeholder="Cómo se sabe que quedó hecha" style={{ ...css.input, resize: "vertical" }} />
          </Fl>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr 1fr", gap: 12 }}>
            <Fl l="Responsable" req>
              <select value={f.responsable_id} onChange={e => setF(x => ({ ...x, responsable_id: e.target.value }))} style={css.select} disabled={!puedeAsignar}>
                {(puedeAsignar ? usuarios : usuarios.filter(u => u.id === cu.id)).map(u => <option key={u.id} value={u.id}>{u.nombre || u.correo}</option>)}
              </select>
            </Fl>
            <Fl l="Área">
              <select value={f.area} onChange={e => setF(x => ({ ...x, area: e.target.value }))} style={css.select}>
                <option value="">Transversal</option>
                {Object.entries(AREAS).map(([k, a]) => <option key={k} value={k}>{a.l}</option>)}
              </select>
            </Fl>
            <Fl l="Prioridad">
              <select value={f.prioridad} onChange={e => setF(x => ({ ...x, prioridad: e.target.value }))} style={css.select}>
                {Object.entries(PRIORIDADES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Fl>
          </div>
          <Fl l="Frecuencia" req>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {Object.entries(RUT_FREC).map(([k, l]) => (
                <button key={k} onClick={() => setF(x => ({ ...x, frecuencia: k }))} style={{ border: "1px solid " + (f.frecuencia === k ? NAVY : "#d8dcea"), background: f.frecuencia === k ? NAVY : "#fff", color: f.frecuencia === k ? "#fff" : NAVY, borderRadius: 8, padding: "7px 12px", fontSize: 12.5, fontWeight: 700, cursor: "pointer" }}>{l}</button>
              ))}
            </div>
          </Fl>
          {f.frecuencia === "dias" && (
            <Fl l="¿Qué días?">
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                {DIAS_SEM.map(([d, l]) => (
                  <button key={d} onClick={() => togDia(d)} style={{ width: 38, height: 38, borderRadius: 10, border: "1px solid " + (f.dias_semana.includes(d) ? NAVY : "#d8dcea"), background: f.dias_semana.includes(d) ? NAVY : "#fff", color: f.dias_semana.includes(d) ? "#fff" : NAVY, fontWeight: 800, cursor: "pointer" }}>{l}</button>
                ))}
                <button onClick={() => setF(x => ({ ...x, dias_semana: [1, 2, 3, 4, 5] }))} style={{ border: "none", background: "transparent", color: "#185FA5", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>L a V</button>
                <button onClick={() => setF(x => ({ ...x, dias_semana: [1, 2, 3, 4, 5, 6, 7] }))} style={{ border: "none", background: "transparent", color: "#185FA5", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>Todos</button>
              </div>
            </Fl>
          )}
          {f.frecuencia === "quincenal" && <div style={{ fontSize: 12, color: "#5F5E5A", background: "#f4f5f9", borderRadius: 8, padding: "8px 11px" }}>Se repite cada 14 días, el mismo día de la semana de la fecha de inicio.</div>}
          {f.frecuencia === "mensual" && (
            <Fl l="Día del mes (1 a 28)">
              <input type="number" min={1} max={28} value={f.dia_mes} onChange={e => setF(x => ({ ...x, dia_mes: e.target.value }))} style={{ ...css.input, width: 110 }} />
            </Fl>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Fl l="Desde" req><input type="date" value={f.fecha_inicio} onChange={e => setF(x => ({ ...x, fecha_inicio: e.target.value }))} style={css.input} /></Fl>
            <Fl l="Hasta (opcional)"><input type="date" value={f.fecha_fin} onChange={e => setF(x => ({ ...x, fecha_fin: e.target.value }))} style={css.input} /></Fl>
          </div>
          <Bt v="pri" onClick={guardar} dis={busy}>{busy ? "Guardando..." : (edit ? "Guardar cambios" : "Programar rutina")}</Bt>
        </div>
      </Sheet>
    </>
  )
}

/* ═══ FRANJA "TU GESTIÓN HOY" — para las bitácoras de las apps de área ═══
   Solo lectura sobre pmo_*: no escribe nada ni toca tablas de la app anfitriona.
   Uso: <PmoResumenHoy cu={cu} onAbrir={() => irAGestion()} /> */
export function PmoResumenHoy({ cu, onAbrir }) {
  const [d, setD] = useState(null)
  useEffect(() => {
    if (!cu?.id) return
    let cancel = false
    ;(async () => {
      try {
        const h = hoy()
        const [rt, r1, r2] = await Promise.all([
          supabase.from('pmo_tareas').select('id,fecha_vencimiento').eq('responsable_id', cu.id).neq('estado', 'completada')
            .is('eliminado_en', null).not('fecha_vencimiento', 'is', null).lte('fecha_vencimiento', h),
          supabase.from('pmo_reunion_temas').select('id,fecha_compromiso,estado').eq('responsable_id', cu.id).is('eliminado_en', null),
          supabase.from('pmo_reunion_temas').select('id,fecha_compromiso,estado').contains('corresponsables', [cu.id]).is('eliminado_en', null)
        ])
        if (rt.error) throw rt.error
        const vistos = new Set()
        const temas = [...(r1.data || []), ...(r2.data || [])].filter(t => !vistos.has(t.id) && vistos.add(t.id))
          .filter(t => !TEMA_CERRADOS.includes(t.estado || "no_iniciado") && t.fecha_compromiso && t.fecha_compromiso <= h)
        const tareas = rt.data || []
        if (!cancel) setD({
          tVenc: tareas.filter(t => t.fecha_vencimiento < h).length, tHoy: tareas.filter(t => t.fecha_vencimiento === h).length,
          cVenc: temas.filter(t => t.fecha_compromiso < h).length, cHoy: temas.filter(t => t.fecha_compromiso === h).length
        })
      } catch (e) { if (!cancel) setD(null) }
    })()
    return () => { cancel = true }
  }, [cu?.id])
  if (!d) return null
  const venc = d.tVenc + d.cVenc, hoyN = d.tHoy + d.cHoy
  const alDia = !venc && !hoyN
  const partes = []
  if (hoyN) partes.push(hoyN + " para hoy")
  if (venc) partes.push(venc + " vencido(s)")
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: alDia ? "#E1F5EE" : venc ? "#FDEAEA" : "#E6F1FB", border: "1px solid " + (alDia ? "#bfe6d4" : venc ? "#f3c7c7" : "#cfe3f7"), borderRadius: 10, padding: "8px 13px", marginBottom: 12, fontFamily: FONT }}>
      <span style={{ fontSize: 15 }}>🎯</span>
      <span style={{ flex: 1, minWidth: 180, fontSize: 12.5, color: alDia ? "#27500A" : venc ? "#A32D2D" : "#0C447C", lineHeight: 1.4 }}>
        <b>Tu gestión:</b> {alDia ? "al día, sin tareas ni compromisos pendientes para hoy." : partes.join(" · ") + " — entre tareas (" + (d.tHoy + d.tVenc) + ") y compromisos de reunión (" + (d.cHoy + d.cVenc) + ")."}
      </span>
      {onAbrir && <button onClick={onAbrir} style={{ border: "none", background: alDia ? "#27500A" : venc ? "#A32D2D" : "#0C447C", color: "#fff", borderRadius: 7, padding: "5px 12px", fontSize: 12, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}>Ver en Gestión →</button>}
    </div>
  )
}

/* ═══ MI EQUIPO — supervisión de jefaturas (solo lectura) ═══
   Muestra lo de quienes reportan al usuario según usuarios.reporta_a (directos e indirectos).
   No habilita edición: cada responsable gestiona lo suyo; la jefatura ve, prioriza y conversa. */
function EquipoPanel({ cuId, subs, usuarios, tareas, temas, estadoTema, avMap, nombreDe, nombreProy, isMobile, loading }) {
  const h = hoy()
  const quieto = t => { const u = (avMap[t.id] || {}).ult || t.created_at; if (!u) return false; return (new Date(h) - new Date(String(u).slice(0, 10))) / 864e5 >= 14 }
  const filas = useMemo(() => [...subs].map(id => {
    const u = usuarios.find(x => x.id === id) || { id, nombre: id }
    const tAb = tareas.filter(t => t.responsable_id === id && t.estado !== "completada")
    const cAb = temas.filter(t => (t.responsable_id === id || (Array.isArray(t.corresponsables) && t.corresponsables.includes(id))) && !TEMA_CERRADOS.includes(estadoTema(t)))
    return {
      id, nombre: u.nombre || u.correo || id, jefe: u.reporta_a,
      tAb: tAb.length, tVen: tAb.filter(t => t.fecha_vencimiento && t.fecha_vencimiento < h).length,
      cAb: cAb.length, cVen: cAb.filter(t => t.fecha_compromiso && t.fecha_compromiso < h).length,
      cQui: cAb.filter(quieto).length, cSinF: cAb.filter(t => !t.fecha_compromiso).length
    }
  }).sort((a, b) => (b.tVen + b.cVen) - (a.tVen + a.cVen) || a.nombre.localeCompare(b.nombre)), [subs, usuarios, tareas, temas, avMap])
  const escaladosAMi = temas.filter(t => t.escalado_a === cuId && !TEMA_CERRADOS.includes(estadoTema(t)))
  const vencidos = useMemo(() => [
    ...tareas.filter(t => subs.has(t.responsable_id) && t.estado !== "completada" && t.fecha_vencimiento && t.fecha_vencimiento < h)
      .map(t => ({ k: "t" + t.id, tipo: "Tarea", txt: t.titulo, quien: t.responsable_id, f: t.fecha_vencimiento, ctx: t.proyecto_id ? nombreProy(t.proyecto_id) : (t.origen_tipo === "rutina" ? "↻ Rutina" : "") })),
    ...temas.filter(t => subs.has(t.responsable_id) && !TEMA_CERRADOS.includes(estadoTema(t)) && t.fecha_compromiso && t.fecha_compromiso < h)
      .map(t => ({ k: "c" + t.id, tipo: "Compromiso", txt: t.tema || t.acuerdo, quien: t.responsable_id, f: t.fecha_compromiso, ctx: t.escalado_a ? "⬆ escalado" : "" }))
  ].sort((a, b) => String(a.f).localeCompare(String(b.f))), [tareas, temas, subs])
  const dias = f => Math.round((new Date(h) - new Date(f)) / 864e5)
  const tot = filas.reduce((a, x) => ({ ab: a.ab + x.tAb + x.cAb, ven: a.ven + x.tVen + x.cVen }), { ab: 0, ven: 0 })
  const th = { fontSize: 11, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.03em", textAlign: "left", padding: "8px 10px", whiteSpace: "nowrap" }
  const num = (v, rojo) => <span style={{ fontWeight: 800, color: v ? (rojo ? "#A32D2D" : "#1C1C1E") : "#C7C7CC" }}>{v}</span>
  if (loading) return <div style={{ textAlign: "center", padding: 40, color: "#8E8E93", fontSize: 13 }}>Cargando...</div>
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(4,1fr)", gap: 10, marginBottom: 14 }}>
        <KpiCard l="Personas a cargo" v={filas.length} sub="directos e indirectos" c={NAVY} />
        <KpiCard l="Abierto del equipo" v={tot.ab} sub="tareas + compromisos" c="#185FA5" />
        <KpiCard l="Vencido del equipo" v={tot.ven} sub="requiere conversación" c={tot.ven ? "#A32D2D" : "#8E8E93"} />
        <KpiCard l="Escalado hacia ti" v={escaladosAMi.length} sub="lo cierras tú" c={escaladosAMi.length ? "#854F0B" : "#8E8E93"} />
      </div>
      <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden", marginBottom: 16 }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr style={{ background: "#fafbfd" }}>
              <th style={th}>Persona</th><th style={th}>Reporta a</th><th style={th}>Tareas abiertas</th><th style={th}>Tareas vencidas</th>
              <th style={th}>Compromisos abiertos</th><th style={th}>Vencidos</th><th style={th}>Sin mov. 14 d</th><th style={th}>Sin fecha</th>
            </tr></thead>
            <tbody>{filas.map(x => (
              <tr key={x.id} className="pmo-tr">
                <td className="pmo-td" style={{ fontWeight: 700 }}>{x.nombre}</td>
                <td className="pmo-td" style={{ color: "#8E8E93", fontSize: 12 }}>{x.jefe === cuId ? "Directo" : nombreDe(x.jefe)}</td>
                <td className="pmo-td">{num(x.tAb)}</td><td className="pmo-td">{num(x.tVen, true)}</td>
                <td className="pmo-td">{num(x.cAb)}</td><td className="pmo-td">{num(x.cVen, true)}</td>
                <td className="pmo-td">{num(x.cQui, true)}</td><td className="pmo-td">{num(x.cSinF, true)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      {escaladosAMi.length > 0 && (
        <div style={{ background: "#FFF8EC", border: "1px solid #f3dcb0", borderRadius: 12, padding: "10px 14px", marginBottom: 16 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: "#854F0B", marginBottom: 6 }}>⬆ Escalado hacia ti ({escaladosAMi.length}) — destrábalo desde Mi semana o en el acta</div>
          {escaladosAMi.slice(0, 12).map(t => (
            <div key={t.id} style={{ fontSize: 12.5, padding: "3px 0", color: "#3A3A3C" }}>• <b>{nombreDe(t.responsable_id)}</b>: {(t.tema || t.acuerdo || "").slice(0, 110)} <span style={{ color: "#AEAEB2" }}>· {t.escalado_motivo || ""}</span></div>
          ))}
        </div>
      )}
      <div style={{ fontSize: 13, fontWeight: 700, color: "#3A3A3C", marginBottom: 8 }}>Lo vencido del equipo ({vencidos.length})</div>
      {!vencidos.length ? (
        <div style={{ textAlign: "center", padding: 28, background: "#fff", borderRadius: 14, border: "1px solid #eceef3", color: "#27500A", fontSize: 13 }}>Tu equipo no tiene nada vencido. 👌</div>
      ) : (
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          {vencidos.slice(0, 40).map(v => (
            <div key={v.k} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 14px", borderTop: "1px solid #eceef3", fontSize: 12.5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 800, color: v.tipo === "Tarea" ? "#185FA5" : "#3C3489", width: 78, flexShrink: 0 }}>{v.tipo.toUpperCase()}</span>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><b>{v.txt}</b>{v.ctx ? <span style={{ color: "#AEAEB2" }}> · {v.ctx}</span> : null}</span>
              <span style={{ color: "#5F5E5A", whiteSpace: "nowrap" }}>{nombreDe(v.quien)}</span>
              <span style={{ color: "#A32D2D", fontWeight: 800, whiteSpace: "nowrap", width: 86, textAlign: "right" }}>{dias(v.f)} d vencido</span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

/* ═══ SALUD DE LA GESTIÓN — tablero de gerencia ═══
   Mide si el sistema se está usando bien: vencimientos, quietud, compromisos sin plazo, escalamientos,
   alineación a metas y última actividad, por área y por persona. Solo gerencia (standalone, esGlobal). */
function SaludPanel({ temas, tareas, reuniones, proyectos, objetivos, temaAvances, usuarios, estadoTema, nombreDe, isMobile }) {
  const h = hoy()
  const d = useMemo(() => {
    const byId = {}; reuniones.forEach(r => { byId[r.id] = r })
    const raiz = r => { let x = r, g = 0; while (x && x.reunion_padre_id && byId[x.reunion_padre_id] && g++ < 100) x = byId[x.reunion_padre_id]; return x }
    const proyArea = {}; proyectos.forEach(p => { proyArea[p.id] = p.area })
    const ultAv = {}; temaAvances.forEach(a => { if (a.autor_id && (!ultAv[a.tema_id] || a.created_at > ultAv[a.tema_id])) ultAv[a.tema_id] = a.created_at })
    const diasDe = f => f ? Math.round((new Date(h) - new Date(String(f).slice(0, 10))) / 864e5) : null
    const areaTema = t => { const r = raiz(byId[t.reunion_id]); return (r && r.area) || proyArea[t.proyecto_id] || "_trans" }
    const ab = temas.filter(t => t.responsable_id && !TEMA_CERRADOS.includes(estadoTema(t)))
    const exig = temas.filter(t => t.responsable_id && !["aprobada", "permanente"].includes(estadoTema(t)))
    const tAb = tareas.filter(t => t.estado !== "completada")
    const met = arr => {
      const n = arr.length, pc = k => n ? Math.round(100 * arr.filter(k).length / n) : 0
      return { n, ven: pc(t => t.fecha_compromiso && t.fecha_compromiso < h), qui: pc(t => (diasDe(ultAv[t.id] || t.created_at) ?? 0) >= 14),
        sinF: pc(t => !t.fecha_compromiso), esc: pc(t => t.escalado_a), ali: pc(t => t.objetivo_id) }
    }
    const tasa = arr => { const e = arr.length; return e ? Math.round(100 * arr.filter(t => estadoTema(t) === "cumplido").length / e) : null }
    const areas = [...Object.keys(AREAS), "_trans"].map(k => {
      const a = ab.filter(t => areaTema(t) === k), e = exig.filter(t => areaTema(t) === k)
      const ta = tAb.filter(t => (proyArea[t.proyecto_id] || "_trans") === k)
      return { k, l: k === "_trans" ? "Transversal" : AREAS[k].l, ...met(a), tasa: tasa(e), tAb: ta.length, tVen: ta.filter(t => t.fecha_vencimiento && t.fecha_vencimiento < h).length }
    }).filter(x => x.n || x.tAb)
    const resp = [...new Set([...ab.map(t => t.responsable_id), ...tAb.map(t => t.responsable_id)].filter(Boolean))].map(id => {
      const a = ab.filter(t => t.responsable_id === id), e = exig.filter(t => t.responsable_id === id), ta = tAb.filter(t => t.responsable_id === id)
      const ult = [...temaAvances.filter(x => x.autor_id === id).map(x => x.created_at), ...tareas.filter(t => t.responsable_id === id).map(t => t.updated_at)].filter(Boolean).sort().pop()
      return { id, nombre: nombreDe(id), ...met(a), tasa: tasa(e), tAb: ta.length, tVen: ta.filter(t => t.fecha_vencimiento && t.fecha_vencimiento < h).length, ult: ult ? String(ult).slice(0, 10) : null }
    }).sort((x, y) => (y.tVen + Math.round(y.ven * y.n / 100)) - (x.tVen + Math.round(x.ven * x.n / 100)))
    const ultima = [...temas.map(t => t.created_at), ...tareas.map(t => t.created_at), ...temaAvances.filter(a => a.autor_id).map(a => a.created_at)].filter(Boolean).sort().pop()
    return { g: met(ab), tasaG: tasa(exig), tAb: tAb.length, tVenPct: tAb.length ? Math.round(100 * tAb.filter(t => t.fecha_vencimiento && t.fecha_vencimiento < h).length / tAb.length) : 0,
      metas: objetivos.filter(o => o.estado === "activo").length, ultima: ultima ? String(ultima).slice(0, 10) : null, diasUlt: diasDe(ultima), areas, resp }
  }, [temas, tareas, reuniones, proyectos, objetivos, temaAvances, usuarios])
  // semáforo: valor bajo es bueno salvo alineación y tasa (alto es bueno)
  const sem = (v, am, rj, inverso) => { if (v === null || v === undefined) return "#8E8E93"; const x = inverso ? 100 - v : v; return x <= am ? "#3B6D11" : x <= rj ? "#854F0B" : "#A32D2D" }
  const exportar = () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.areas.map(a => ({ "Área": a.l, "Compromisos abiertos": a.n, "% vencidos": a.ven, "% sin mov 14d": a.qui, "% sin fecha": a.sinF, "% escalados": a.esc, "% alineados a meta": a.ali, "Cumplimiento %": a.tasa, "Tareas abiertas": a.tAb, "Tareas vencidas": a.tVen }))), "Por área")
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.resp.map(r => ({ "Persona": r.nombre, "Compromisos abiertos": r.n, "% vencidos": r.ven, "% sin mov 14d": r.qui, "% sin fecha": r.sinF, "% escalados": r.esc, "Cumplimiento %": r.tasa, "Tareas abiertas": r.tAb, "Tareas vencidas": r.tVen, "Última gestión": r.ult || "" }))), "Por persona")
    XLSX.writeFile(wb, "salud_gestion_" + hoy() + ".xlsx")
  }
  const th = { fontSize: 10.5, fontWeight: 700, color: "#8E8E93", textTransform: "uppercase", letterSpacing: "0.03em", textAlign: "right", padding: "7px 9px", whiteSpace: "nowrap" }
  const td = (v, c, suf = "%") => <td className="pmo-td" style={{ textAlign: "right", fontWeight: 700, color: c, whiteSpace: "nowrap" }}>{v === null || v === undefined ? "—" : v + suf}</td>
  const g = d.g
  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 800, color: "#1C1C1E" }}>🩺 Salud de la gestión</div>
          <div style={{ fontSize: 12, color: "#8E8E93" }}>¿Se está usando bien el sistema? Lo que no se registra no existe: estos números miden disciplina, no resultados.</div>
        </div>
        <Bt v="gry" sm ic="📥" onClick={exportar}>Excel</Bt>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(8,1fr)", gap: 8, marginBottom: 12 }}>
        <KpiCard l="Compromisos abiertos" v={g.n} sub="con responsable" c={NAVY} />
        <KpiCard l="Vencidos" v={g.ven + "%"} sub="meta ≤ 10%" c={sem(g.ven, 10, 25)} />
        <KpiCard l="Sin movimiento" v={g.qui + "%"} sub="+14 d · meta ≤ 20%" c={sem(g.qui, 20, 40)} />
        <KpiCard l="Sin fecha" v={g.sinF + "%"} sub="meta 0%" c={sem(g.sinF, 0, 10)} />
        <KpiCard l="Escalados" v={g.esc + "%"} sub="meta ≤ 15%" c={sem(g.esc, 15, 30)} />
        <KpiCard l="Alineados a meta" v={g.ali + "%"} sub="meta ≥ 60%" c={sem(g.ali, 40, 70, true)} />
        <KpiCard l="Metas activas" v={d.metas} sub="ideal 3 a 5" c={d.metas >= 3 && d.metas <= 5 ? "#3B6D11" : "#854F0B"} />
        <KpiCard l="Última actividad" v={d.diasUlt === null ? "—" : d.diasUlt + " d"} sub={d.ultima ? "el " + fFecha(d.ultima) : "sin registros"} c={sem(d.diasUlt, 2, 7)} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1.4fr", gap: 12 }}>
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#3A3A3C", padding: "10px 12px 4px" }}>Por área</div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead><tr><th style={{ ...th, textAlign: "left" }}>Área</th><th style={th}>Abiertos</th><th style={th}>Venc.</th><th style={th}>Quietos</th><th style={th}>S/fecha</th><th style={th}>Cumpl.</th><th style={th}>Tareas venc.</th></tr></thead>
              <tbody>{d.areas.map(a => (
                <tr key={a.k} className="pmo-tr">
                  <td className="pmo-td" style={{ fontWeight: 700 }}>{a.l}</td>{td(a.n, "#1C1C1E", "")}{td(a.ven, sem(a.ven, 10, 25))}{td(a.qui, sem(a.qui, 20, 40))}{td(a.sinF, sem(a.sinF, 0, 10))}{td(a.tasa, sem(a.tasa, 20, 50, true))}{td(a.tVen, a.tVen ? "#A32D2D" : "#C7C7CC", "")}
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
        <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #eceef3", overflow: "hidden" }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#3A3A3C", padding: "10px 12px 4px" }}>Por persona <span style={{ fontWeight: 500, color: "#AEAEB2" }}>· de más a menos vencido</span></div>
          <div style={{ overflowX: "auto", maxHeight: 360, overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead><tr><th style={{ ...th, textAlign: "left" }}>Persona</th><th style={th}>Abiertos</th><th style={th}>Venc.</th><th style={th}>Quietos</th><th style={th}>S/fecha</th><th style={th}>Cumpl.</th><th style={th}>Tareas venc.</th><th style={th}>Últ. gestión</th></tr></thead>
              <tbody>{d.resp.map(r => (
                <tr key={r.id} className="pmo-tr">
                  <td className="pmo-td" style={{ fontWeight: 700, whiteSpace: "nowrap" }}>{r.nombre}</td>{td(r.n, "#1C1C1E", "")}{td(r.ven, sem(r.ven, 10, 25))}{td(r.qui, sem(r.qui, 20, 40))}{td(r.sinF, sem(r.sinF, 0, 10))}{td(r.tasa, sem(r.tasa, 20, 50, true))}{td(r.tVen, r.tVen ? "#A32D2D" : "#C7C7CC", "")}
                  <td className="pmo-td" style={{ textAlign: "right", fontSize: 12, color: "#5F5E5A", whiteSpace: "nowrap" }}>{r.ult ? fFecha(r.ult) : "nunca"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}
