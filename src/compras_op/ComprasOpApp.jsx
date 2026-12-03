import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { supabase, signOut } from '../supabase'
import { preloadCaps, canSync } from '../core/permisos'
import { deepLink } from '../core/deeplink'
import { DataGrid } from '../finanzas/conciliacion/DataGrid'
import { PmoGestion } from '../proyectos/ProyectosApp'
import { Toaster, toast } from 'sonner'
import { LayoutDashboard, ClipboardList, CheckSquare, ShoppingCart, BarChart3, FolderKanban, Settings, LayoutGrid, LogOut, Plus, ArrowLeft } from 'lucide-react'

/* ═══════════════════════════════════════════════════════════════════════════
   COMPRAS OPERACIÓN — compras indirectas (insumos, aseo, herramientas, servicios)
   Flujo (dic-2026): 4 pasos, cada uno con un verbo, un responsable y un estado visible
     1. Autorización  "Autorizar"  firma 1 (Jefa Adm. y Finanzas, > $20.000) + firma 2 (Director
        General, > $300.000). Nadie firma lo propio ni dos firmas. Suplentes cuando el titular no
        puede; firma 1 admite "firma en reemplazo" con motivo.         → hito: Autorizada
     2. Compra        "Registrar compra" (CA, ≤ $300.000) / "Emitir OC" (> $300.000) · Finanzas
     3. Recepción     "Confirmar recepción" · quien pidió (Finanzas solo en reemplazo con motivo)
     4. Cierre        "Cerrar con factura" · Finanzas                   → hito: Cerrada (lista)
   Estados internos (sin cambio): Borrador → Pend. aprobación → Aprobada → OC emitida
          → Recibida / Recibida con obs. → Cerrada. El turno (paso, a quién le toca, días) lo
          calcula la BD en la columna cop_turno: la app, el AppHub y los correos usan la misma.
   Todo cambio de estado va por RPC fn_cop_* (SECURITY DEFINER): el cliente solo
   edita borradores. Triggers en BD bloquean saltos de flujo y la bitácora es
   inmutable. Tablas propias cop_*; maestros compartidos: proveedores,
   sucursales, centros_costo, plan_cuentas, libro_compras.
   Estética: la misma de Finanzas — navy institucional, sidebar por dominios,
   densidad profesional, sin emojis.
   ═══════════════════════════════════════════════════════════════════════════ */

const NAVY = '#16213E', NAVY_HOVER = '#1E2B50', NAVY_ACTIVE = '#25355F'
const INK = '#1C1C1E', SLATE = '#6E6E73', FONDO = '#F4F5F7', BORDE = '#E5E7EB'
const ROJO = '#B42318', VERDE = '#1E7A44', AMBAR = '#B25E09', AZUL = '#175CD3'
const C1 = NAVY, C2 = NAVY_ACTIVE
const APP = 'compras_op'
const SIDEBAR_W = 232

// jsPDF + autotable se cargan solo al generar un PDF. IMPORTANTE: con "type":"module" el build (Rolldown)
// entrega module.exports como `default` de jspdf-autotable, así que `import autoTable from ...` NO es una
// función en producción (el botón no hacía nada). Se resuelve de forma tolerante, igual que Logística.
let _pdf = null
async function cargarPDF() {
  if (_pdf) return _pdf
  const [m1, m2] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const J = typeof m1.jsPDF === 'function' ? m1.jsPDF : typeof m1.default === 'function' ? m1.default : m1.default?.jsPDF
  const fn = typeof m2.default === 'function' ? m2.default : typeof m2.default?.default === 'function' ? m2.default.default : typeof m2.autoTable === 'function' ? m2.autoTable : null
  if (typeof J !== 'function') throw new Error('No se pudo cargar el generador de PDF')
  _pdf = { jsPDF: J, autoTable: (doc, o) => { if (fn) return fn(doc, o); if (typeof doc.autoTable === 'function') return doc.autoTable(o); throw new Error('No se pudo cargar el generador de tablas PDF') } }
  return _pdf
}

const fmt = n => '$' + Math.round(Number(n) || 0).toLocaleString('es-CL')
const fN = n => Math.round(Number(n) || 0).toLocaleString('es-CL')
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' })
const fFecha = s => { if (!s) return '—'; const d = String(s).slice(0, 10).split('-'); return d.length === 3 ? `${d[2]}-${d[1]}-${d[0]}` : s }
const fFechaHora = s => s ? new Date(s).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
const fDia = s => s ? new Date(s).toLocaleDateString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'
const diasEntre = (a, b) => (a && b) ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 86400000)) : null
const errMsg = e => String(e?.message || e || 'Error').replace(/^COP:\s*/, '')

const ESTADOS = {
  'Borrador':          { c: '#475467', bg: '#F2F4F7' },
  'Pend. aprobación':  { c: AMBAR, bg: '#FEF3C7' },
  'Aprobada':          { c: AZUL, bg: '#EFF8FF' },
  'OC emitida':        { c: NAVY, bg: '#E8EBF3' },
  'Recibida':          { c: VERDE, bg: '#ECFDF3' },
  'Recibida con obs.': { c: '#B54708', bg: '#FFF4E5' },
  'Cerrada':           { c: '#344054', bg: '#EAECF0' },
  'Rechazada':         { c: ROJO, bg: '#FEF3F2' },
  'Anulada':           { c: '#98A2B3', bg: '#F9FAFB' },
}
const ABIERTAS = ['Borrador', 'Pend. aprobación', 'Aprobada', 'OC emitida', 'Recibida', 'Recibida con obs.']
const URG = { normal: { l: 'Normal', c: SLATE }, alta: { l: 'Alta', c: AMBAR }, critica: { l: 'Crítica', c: ROJO } }
// Tipos de compra del manual PR-AF-002 (sección 2)
const TIPOS_COMPRA = {
  canasta: { l: 'Canasta mensual', d: 'Insumos recurrentes planificados del mes: aseo, cafetería, oficina, impresión, bodega. Una por área al mes, días 25 a 28.' },
  unica: { l: 'Compra única', d: 'Ítem no recurrente: reparaciones, muebles, electrónicos, materiales puntuales.' },
  urgente: { l: 'Urgente', d: 'Falla técnica que detiene la venta o bodega, reparación crítica o proveedor único con plazo. No es falta de planificación.' },
  servicio_recurrente: { l: 'Servicio recurrente', d: 'Servicio mensual con contrato: basura, estacionamiento, cuidado de vehículos, apoyo de bodega.' },
  activo_fijo: { l: 'Activo fijo menor', d: 'Bien duradero de más de un año: mobiliario, equipos, herramientas. Se registra y etiqueta con número AF.' },
}
const DOCS = { factura: 'Factura', factura_exenta: 'Factura exenta', boleta: 'Boleta', boleta_honorarios: 'Boleta de honorarios' }
// Tramo del manual 4.1 para un neto dado
const tramoDe = (neto, tramos) => (tramos || []).find(t => t.monto_hasta == null || Number(neto) <= Number(t.monto_hasta)) || null
// "OC emitida" con folio CA- es una compra registrada con orden interna, sin OC formal (hasta $300.000)
const esCA = s => String(s?.oc_numero || '').startsWith('CA-')
// Nombres visibles de los estados internos: un solo verbo por acto ("autorizar" solo para las firmas)
const ESTADO_TXT = { 'Borrador': 'Borrador', 'Pend. aprobación': 'Por autorizar', 'Aprobada': 'Autorizada', 'OC emitida': 'OC emitida', 'Recibida': 'Recibida', 'Recibida con obs.': 'Recibida con obs.', 'Cerrada': 'Cerrada', 'Rechazada': 'Rechazada', 'Anulada': 'Anulada' }
const estadoCorto = (e, ca) => e === 'OC emitida' && ca ? 'Comprada' : (ESTADO_TXT[e] || e)
const estadoTxt = s => estadoCorto(s.estado, esCA(s))
const ACCION_TXT = { enviar: 'Envió a autorización', aprobar: 'Autorizó', rechazar: 'Rechazó', emitir_oc: 'Registró la compra', recibir: 'Confirmó la recepción', cerrar: 'Cerró con factura', anular: 'Anuló', reabrir: 'Reabrió para corregir', reaprobacion: 'Volvió a autorización (precio final mayor)', corregir: 'Corrigió' }
const accionTxt = e => e.accion === 'emitir_oc' ? (String(e.comentario || '').startsWith('CA-') ? 'Registró la compra' : 'Emitió la OC') : (ACCION_TXT[e.accion] || e.accion)
const MODALIDAD_TXT = { reemplazo: 'en reemplazo', suplente: 'como suplente', correccion: 'corrección administrativa' }

// Turno de la solicitud: lo calcula la BD (columna cop_turno) → paso, acción, etiqueta, responsables,
// reemplazo (quién puede actuar con motivo) y días esperando. Sin cop_turno se cae a la lógica antigua.
const TURNO0 = { paso: null, accion: null, etiqueta: null, responsables: [], reemplazo: [], dias: null }
const turno = s => s?.cop_turno || TURNO0
const etiquetaDe = s => turno(s).etiqueta || estadoTxt(s)
const leTocaA = s => (turno(s).responsables || []).map(r => r.nombre).join(' o ')
const esMiTurno = (s, uid) => (turno(s).responsables || []).some(r => r.id === uid)
const puedoReemplazar = (s, uid) => (turno(s).reemplazo || []).some(r => r.id === uid)
// Nombres de quienes firman un nivel según la configuración vigente (fn_cop_firmantes_resumen)
const firmaDe = (firmantes, nivel) => (firmantes?.firmas || []).find(f => f.nivel === nivel)
const titularesTxt = (firmantes, regla) => { const f = firmaDe(firmantes, regla?.nivel); return f?.titulares?.length ? f.titulares.join(' o ') : (regla?.nombre || '') }
const cadenaFirmas = (reglas, firmantes, nivel) => nivel === 0 ? 'No requiere firma' : (reglas || []).filter(r => r.activo !== false && r.nivel <= nivel).map(r => titularesTxt(firmantes, r)).join(' → ')
// Sucursal → sufijo del centro de costo (tabla centros_costo: 10X01 CD, 02 Maipú, 03 LA, 04 LG)
const SUF_CECO = { 'suc-mp': '01', 'suc-maipu': '02', 'suc-la': '03', 'suc-lg': '04' }

// Pago de la factura asociada: conciliada en banco = pagada
function estadoPago(s, pagos) {
  if (!s.factura_folio) return { t: '—', c: '#98A2B3' }
  const f = s.libro_compras_id ? pagos[s.libro_compras_id] : null
  if (!f) return { t: 'Sin libro', c: SLATE }
  if (f.movimiento_id || f.conciliado_at) return { t: 'Pagada', c: VERDE, b: true }
  if (f.fecha_vencimiento && f.fecha_vencimiento < hoy()) return { t: 'Vencida', c: ROJO, b: true }
  return { t: 'Por pagar', c: AMBAR }
}

/* ── UI mínima (mismo lenguaje visual que Finanzas) ─────────────────────── */
const st = {
  input: { width: '100%', boxSizing: 'border-box', padding: '7px 9px', border: '1px solid #D0D5DD', borderRadius: 6, fontSize: 13, fontFamily: 'inherit', background: '#fff', color: INK },
  lbl: { fontSize: 11, color: SLATE, fontWeight: 600, marginBottom: 4, display: 'block' },
  card: { background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 8, padding: 16 },
  seccion: { fontSize: 10.5, fontWeight: 700, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
}
function Btn({ children, onClick, kind = 'pri', disabled, small, title }) {
  const k = {
    pri: { background: NAVY, color: '#fff', border: `1px solid ${NAVY}` },
    sec: { background: '#fff', color: INK, border: '1px solid #D0D5DD' },
    ok: { background: VERDE, color: '#fff', border: `1px solid ${VERDE}` },
    bad: { background: '#fff', color: ROJO, border: '1px solid #FDA29B' },
  }[kind]
  return <button title={title} disabled={disabled} onClick={onClick}
    style={{ ...k, padding: small ? '4px 10px' : '7px 14px', borderRadius: 6, fontSize: small ? 12 : 12.5, fontWeight: 600, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1, fontFamily: 'inherit', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }}>{children}</button>
}
function Estado({ e, l }) {
  const s = ESTADOS[e] || ESTADOS.Borrador
  return <span style={{ fontSize: 11, fontWeight: 700, color: s.c, background: s.bg, padding: '2px 8px', borderRadius: 999, whiteSpace: 'nowrap' }}>{l || e}</span>
}
function Campo({ label, children, span = 1 }) {
  return <div style={{ gridColumn: `span ${span}` }}><label style={st.lbl}>{label}</label>{children}</div>
}
// Tarjeta KPI tipo Finanzas: borde izquierdo semántico + cifra monoespaciada
function Kpi({ v, l, d, c = NAVY, warn, onClick }) {
  const col = warn ? AMBAR : c
  const Tag = onClick ? 'button' : 'div'
  return <Tag onClick={onClick} style={{ textAlign: 'left', background: '#fff', border: `1px solid ${BORDE}`, borderLeft: `4px solid ${col}`, borderRadius: 8, padding: '12px 14px', cursor: onClick ? 'pointer' : 'default', fontFamily: 'inherit' }}>
    <div style={{ fontSize: 11, color: SLATE, fontWeight: 600 }}>{l}</div>
    <div style={{ fontSize: 22, fontWeight: 700, color: col, fontFamily: 'ui-monospace, monospace', marginTop: 2 }}>{v}</div>
    {d && <div style={{ fontSize: 10.5, color: SLATE }}>{d}</div>}
  </Tag>
}

/* ═══ APP ═════════════════════════════════════════════════════════════════ */
export function ComprasOpApp({ cu, setAppActual }) {
  const [capsOk, setCapsOk] = useState(false)
  const [tab, setTab] = useState(() => {
    if (deepLink?.app === APP && deepLink.modulo) return deepLink.modulo
    try { return localStorage.getItem('cop_tab') || 'inicio' } catch (e) { return 'inicio' }
  })
  const [sols, setSols] = useState([])
  const [cat, setCat] = useState({ categorias: [], reglas: [], sucursales: [], cecos: [], proveedores: [], cuentas: [], tramos: [], firmantes: null })
  const [cargando, setCargando] = useState(true)
  const [err, setErr] = useState(null)
  const [selId, setSelId] = useState(() => (deepLink?.app === APP && deepLink.params?.sol) || null)
  const [editando, setEditando] = useState(null)   // null | 'nueva' | id
  const [pagos, setPagos] = useState({})           // libro_compras_id → factura (pago/conciliación)
  const [umbral, setUmbral] = useState(0)          // config_sistema.cop_umbral_caja_chica
  const [miDefault, setMiDefault] = useState(null) // cop_usuario_defaults: sucursal y centro de costo del usuario
  const [adjCnt, setAdjCnt] = useState({})         // solicitud → { cotizacion: n, contrato: n, ... }
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' ? window.innerWidth < 768 : false)

  useEffect(() => { if (cu?.id) preloadCaps(cu, APP).then(() => setCapsOk(true)) }, [cu?.id])
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  useEffect(() => { try { localStorage.setItem('cop_tab', tab) } catch (e) { } }, [tab])
  const can = useCallback(cap => capsOk && (canSync(cu, APP, cap) !== false || canSync(cu, APP, 'cop.admin') !== false), [capsOk, cu])

  const cargar = useCallback(async () => {
    setErr(null)
    try {
      // cop_turno = columna calculada en la BD (paso, a quién le toca, días). Si aún no existe, se carga sin ella.
      const qSol = cols => supabase.from('cop_solicitudes').select(cols).is('deleted_at', null).order('created_at', { ascending: false }).limit(3000)
      let [s, c, r, su, cc, pr, pc, tr, ad] = await Promise.all([
        qSol('*,cop_turno'),
        supabase.from('cop_categorias').select('*').order('orden'),
        supabase.from('cop_reglas_aprobacion').select('*').order('nivel'),
        supabase.from('sucursales').select('id,nombre,activo,orden').order('orden'),
        supabase.from('centros_costo').select('codigo,nombre,activo').eq('activo', true).order('codigo'),
        supabase.from('proveedores').select('id,nombre,rut,correo,telefono,condicion_pago,activo').order('nombre'),
        supabase.from('plan_cuentas').select('codigo,nombre,tipo_eeff').in('tipo_eeff', ['gasto', 'activo']).eq('acepta_movimientos', true).eq('activa', true).order('codigo'),
        supabase.from('cop_tramos').select('*').order('orden'),
        supabase.from('cop_adjuntos').select('solicitud_id,tipo').limit(20000),
      ])
      if (s.error && /cop_turno/i.test(`${s.error.message || ''} ${s.error.details || ''} ${s.error.hint || ''}`)) s = await qSol('*')
      for (const x of [s, c, r, su, cc, pr, pc, tr, ad]) if (x.error) throw x.error
      const fr = await supabase.rpc('fn_cop_firmantes_resumen')   // quién firma cada nivel (nombres); tolera error
      const cnt = {}; (ad.data || []).forEach(a => { cnt[a.solicitud_id] = cnt[a.solicitud_id] || {}; cnt[a.solicitud_id][a.tipo] = (cnt[a.solicitud_id][a.tipo] || 0) + 1 })
      setAdjCnt(cnt)
      // Estado de pago de las facturas asociadas (libro de compras: movimiento_id / conciliado_at)
      const ids = [...new Set((s.data || []).map(x => x.libro_compras_id).filter(Boolean))]
      const pg = {}
      for (let i = 0; i < ids.length; i += 150) {
        const q = await supabase.from('libro_compras').select('id,folio,monto_total,fecha_vencimiento,movimiento_id,conciliado_at').in('id', ids.slice(i, i + 150))
        if (!q.error) (q.data || []).forEach(f => { pg[f.id] = f })
      }
      setPagos(pg)
      const u = await supabase.from('config_sistema').select('valor').eq('clave', 'cop_umbral_caja_chica').maybeSingle()
      setUmbral(Number(u.data?.valor) || 0)
      const d = await supabase.from('cop_usuario_defaults').select('sucursal_id,centro_costo_codigo').eq('usuario_id', cu.id).maybeSingle()
      setMiDefault(d.data || null)
      setSols(s.data || [])
      setCat({ categorias: c.data || [], reglas: r.data || [], sucursales: (su.data || []).filter(x => x.activo !== false), cecos: cc.data || [], proveedores: pr.data || [], cuentas: pc.data || [], tramos: tr.data || [], firmantes: fr.error ? null : (fr.data || null) })
    } catch (e) { setErr(errMsg(e)) } finally { setCargando(false) }
  }, [cu.id])
  useEffect(() => { cargar() }, [cargar])

  const provNom = useMemo(() => Object.fromEntries(cat.proveedores.map(p => [p.id, p.nombre])), [cat.proveedores])
  const sucNom = useMemo(() => Object.fromEntries(cat.sucursales.map(p => [p.id, p.nombre])), [cat.sucursales])
  const catNom = useMemo(() => Object.fromEntries(cat.categorias.map(p => [p.id, p.nombre])), [cat.categorias])
  const cecoNom = useMemo(() => Object.fromEntries(cat.cecos.map(p => [p.codigo, p.nombre])), [cat.cecos])
  const regla = n => cat.reglas.find(r => r.nivel === n)

  // ¿Le toca a este usuario la firma pendiente de s? (el turno lo calcula la BD: titular o suplente)
  const puedeFirmar = s => {
    if (s.estado !== 'Pend. aprobación') return false
    if (s.cop_turno) return esMiTurno(s, cu.id)
    const r = regla(s.nivel_aprobado + 1)             // respaldo si la BD aún no entrega cop_turno
    return !!r && can(r.capability_id) && s.solicitante_id !== cu.id
  }
  // ¿Puede firmar en reemplazo del titular (con motivo)?
  const puedeReemplazarFirma = s => s.estado === 'Pend. aprobación' && !puedeFirmar(s) && puedoReemplazar(s, cu.id)
  const firmante = can('cop.aprobar_n1') || can('cop.aprobar_n2') || can('cop.suplente_n1') || can('cop.suplente_n2')
  const gestor = can('cop.gestionar')
  const receptor = can('cop.recibir') || gestor

  const mias = sols.filter(s => s.solicitante_id === cu.id)
  const misAbiertas = mias.filter(s => ABIERTAS.includes(s.estado))
  const porFirmar = sols.filter(puedeFirmar)
  const esperaOtros = sols.filter(s => s.estado === 'Pend. aprobación' && !puedeFirmar(s))
  const porComprar = sols.filter(s => s.estado === 'Aprobada' && !s.es_reembolso)
  const ocCurso = sols.filter(s => s.estado === 'OC emitida')
  const porRecibir = ocCurso.filter(s => s.solicitante_id === cu.id)                 // te toca confirmar
  const porRecibirOtros = ocCurso.filter(s => s.solicitante_id !== cu.id)            // solo en reemplazo
  const porCerrar = sols.filter(s => ['Recibida', 'Recibida con obs.'].includes(s.estado) || (s.estado === 'Aprobada' && s.es_reembolso))

  /* ── Navegación por dominios (misma arquitectura que Finanzas) ── */
  const DOMINIOS = [
    { k: 'vision', l: 'Inicio', Icono: LayoutDashboard, hojas: [{ k: 'inicio', l: 'Inicio — qué hacer hoy', show: true }] },
    { k: 'dom_sol', l: 'Solicitudes', Icono: ClipboardList, hojas: [
      { k: 'solicitudes', l: 'Mis solicitudes', n: misAbiertas.length, show: true },
      { k: 'todas', l: 'Todas las solicitudes', show: can('cop.ver_todo') },
    ]},
    { k: 'dom_apr', l: 'Autorizaciones', Icono: CheckSquare, hojas: [
      { k: 'aprobar', l: 'Por autorizar', n: porFirmar.length, warn: true, show: firmante || porFirmar.length > 0 },
    ]},
    { k: 'dom_com', l: 'Compras', Icono: ShoppingCart, hojas: [
      { k: 'gestion', l: 'Gestión de compras', n: porComprar.length + porCerrar.length, warn: true, show: gestor },
      { k: 'recepcion', l: 'Recepción', n: porRecibir.length, warn: true, show: porRecibir.length > 0 || receptor },
    ]},
    { k: 'dom_ctrl', l: 'Control de gasto', Icono: BarChart3, hojas: [{ k: 'panel', l: 'Panel de gasto', show: can('cop.ver_todo') }] },
    { k: 'dom_gest', l: 'Gestión', Icono: FolderKanban, hojas: [{ k: 'pmo', l: 'Tareas y reuniones', show: can('cop.ver_todo') || can('cop.gestionar') }] },
    { k: 'dom_conf', l: 'Configuración', Icono: Settings, hojas: [{ k: 'config', l: 'Tramos y categorías', show: can('cop.config') }] },
  ].map(d => ({ ...d, hojas: d.hojas.filter(h => h.show) })).filter(d => d.hojas.length)
  const hojas = DOMINIOS.flatMap(d => d.hojas)
  const tabValido = hojas.some(h => h.k === tab) ? tab : (capsOk ? 'inicio' : tab)
  const dominioActivo = DOMINIOS.find(d => d.hojas.some(h => h.k === tabValido)) || DOMINIOS[0]
  const hojaActiva = hojas.find(h => h.k === tabValido)
  const irA = k => { setTab(k); setSelId(null); setEditando(null) }

  const sel = sols.find(s => s.id === selId) || null
  const cambiarApp = () => { try { localStorage.removeItem('outlet_app_actual') } catch (e) { } setAppActual && setAppActual(null) }
  const cerrarSesion = async () => {
    try { await signOut() } catch (e) { }
    try { localStorage.removeItem('erp_cu_id'); localStorage.removeItem('outlet_app_actual') } catch (e) { }
    window.location.reload()
  }
  const nueva = () => { setEditando('nueva'); setSelId(null); if (['inicio', 'pmo', 'config', 'panel'].includes(tabValido)) setTab('solicitudes') }
  const rolNombre = cu.rol === 'admin' ? 'Administrador'
    : can('cop.aprobar_n1') && gestor ? 'Autoriza (firma 1) y compra'
    : can('cop.aprobar_n1') ? 'Autoriza (firma 1)' : can('cop.aprobar_n2') ? 'Autoriza (firma 2)'
    : can('cop.suplente_n2') ? 'Firma 2 suplente' : gestor ? 'Gestor de compras' : 'Solicitante'

  const colsBase = [
    { key: 'id', label: 'Solicitud', width: 100, render: r => <b style={{ fontFamily: 'ui-monospace,monospace', fontSize: 12, color: INK }}>{r.id}</b> },
    { key: 'oc_numero', label: 'OC / CA', width: 110, render: r => r.oc_numero ? <span style={{ fontFamily: 'ui-monospace,monospace', fontSize: 12, color: NAVY, fontWeight: 700 }}>{r.oc_numero}</span> : '—' },
    { key: 'estado', label: 'Estado', width: 200, render: r => <Estado e={r.estado} l={etiquetaDe(r)} />, value: r => etiquetaDe(r) },
    { key: 'etapas', label: 'Etapas', width: 120, render: r => <EtapasMini s={r} cat={cat} />, value: r => progresoEtapas(r, cat) },
    { key: 'le_toca', label: 'Le toca a', width: 160, value: r => turno(r).paso === 'fin' ? '' : leTocaA(r),
      render: r => turno(r).paso === 'fin' || !leTocaA(r) ? <span style={{ color: '#98A2B3' }}>—</span>
        : esMiTurno(r, cu.id) ? <b style={{ color: NAVY }}>Tú</b> : <span>{leTocaA(r)}</span> },
    { key: 'dias', label: 'Espera', align: 'right', width: 92, value: r => turno(r).dias ?? -1,
      render: r => { const d = turno(r).dias; return d == null ? <span style={{ color: '#98A2B3' }}>—</span> : <span style={{ fontFamily: 'ui-monospace,monospace', fontWeight: d > 2 ? 700 : 400, color: d > 7 ? ROJO : d > 2 ? AMBAR : SLATE }}>{d} d</span> } },
    { key: 'titulo', label: 'Título', width: 240 },
    { key: 'tipo_compra', label: 'Tipo de compra', width: 130, value: r => TIPOS_COMPRA[r.tipo_compra]?.l || r.tipo_compra, render: r => <span style={{ color: r.tipo_compra === 'urgente' ? ROJO : INK, fontWeight: r.tipo_compra === 'urgente' ? 700 : 400 }}>{TIPOS_COMPRA[r.tipo_compra]?.l || r.tipo_compra}{r.es_reembolso ? ' · reembolso' : ''}</span> },
    { key: 'cot', label: 'Cotiz.', width: 70, value: r => `${adjCnt[r.id]?.cotizacion || 0}/${r.cotizaciones_requeridas || tramoDe(r.total_neto, cat.tramos)?.cotizaciones || 0}`, render: r => { const n = adjCnt[r.id]?.cotizacion || 0, q = r.cotizaciones_requeridas || tramoDe(r.total_neto, cat.tramos)?.cotizaciones || 0; return <span style={{ color: n < q ? AMBAR : SLATE, fontWeight: n < q ? 700 : 400 }}>{n}/{q}</span> } },
    { key: 'tipo', label: 'Bien/servicio', width: 90, value: r => r.tipo === 'servicio' ? 'Servicio' : 'Bien' },
    { key: 'categoria_id', label: 'Categoría', width: 160, value: r => catNom[r.categoria_id] || r.categoria_id || '' },
    { key: 'sucursal_id', label: 'Sucursal', width: 120, value: r => sucNom[r.sucursal_id] || r.sucursal_id || '' },
    { key: 'centro_costo_codigo', label: 'C. costo', width: 150, value: r => r.centro_costo_codigo ? `${r.centro_costo_codigo} ${cecoNom[r.centro_costo_codigo] || ''}` : '' },
    { key: 'solicitante_nombre', label: 'Solicitante', width: 140 },
    { key: 'proveedor_id', label: 'Proveedor', width: 170, value: r => provNom[r.proveedor_id] || (r.proveedor_sugerido ? `(sug.) ${r.proveedor_sugerido}` : '') },
    { key: 'total_neto', label: 'Neto', align: 'right', width: 100, value: r => Number(r.total_neto) || 0, render: r => <span style={{ fontFamily: 'ui-monospace,monospace' }}>{fmt(r.total_neto)}</span> },
    { key: 'pago', label: 'Pago', width: 90, value: r => estadoPago(r, pagos).t, render: r => { const e = estadoPago(r, pagos); return <span style={{ color: e.c, fontWeight: e.b ? 700 : 400 }}>{e.t}</span> } },
    { key: 'nivel', label: 'Firmas', width: 70, value: r => r.nivel_requerido ? `${r.nivel_aprobado}/${r.nivel_requerido}` : '—' },
    { key: 'urgencia', label: 'Urgencia', width: 80, value: r => URG[r.urgencia]?.l || r.urgencia, render: r => <span style={{ color: URG[r.urgencia]?.c, fontWeight: r.urgencia !== 'normal' ? 700 : 400 }}>{URG[r.urgencia]?.l}</span> },
    { key: 'fecha_requerida', label: 'Requerida', width: 90, value: r => r.fecha_requerida || '', render: r => fFecha(r.fecha_requerida) },
    { key: 'created_at', label: 'Creada', width: 90, value: r => r.created_at, render: r => fFecha(r.created_at) },
  ]
  const grid = (rows, title, name) => <DataGrid columns={colsBase} rows={rows} getRowId={r => r.id} selectedId={selId}
    onRowClick={r => { setSelId(r.id); setEditando(null) }} title={title} exportName={name} loading={cargando} emptyText="Sin solicitudes" />

  const panelLateral = tabValido !== 'pmo' && tabValido !== 'inicio' && (editando || sel)
  const lateral = <>
    {editando && <Editor key={editando} id={editando === 'nueva' ? null : editando} cu={cu} cat={cat} umbral={umbral} def={miDefault} sols={sols}
      onClose={() => setEditando(null)} onSaved={async (id) => { await cargar(); setEditando(null); setSelId(id); toast.success(`Solicitud ${id} guardada`) }} />}
    {!editando && sel && <Detalle key={sel.id} s={sel} sols={sols} cu={cu} cat={cat} can={can} pago={sel.libro_compras_id ? pagos[sel.libro_compras_id] : null} puedeFirmar={puedeFirmar(sel)} puedeReemplazar={puedeReemplazarFirma(sel)} regla={regla}
      provNom={provNom} sucNom={sucNom} catNom={catNom} cecoNom={cecoNom}
      onClose={() => setSelId(null)} onEditar={() => setEditando(sel.id)} onChanged={cargar} />}
  </>

  const vista = <>
    {err && <div style={{ ...st.card, borderColor: '#FDA29B', borderLeft: `4px solid ${ROJO}`, color: ROJO, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10 }}>No se pudo cargar: {err} <Btn small kind="sec" onClick={cargar}>Reintentar</Btn></div>}
    {capsOk && !can('cop.solicitar') && !can('cop.ver_todo') && !gestor && !receptor && !firmante &&
      <div style={{ ...st.card, borderLeft: `4px solid ${AMBAR}`, marginBottom: 12 }}>No tienes atribuciones en Compras Operación. Pide a Administración que te asigne un rol.</div>}
    {tabValido === 'inicio' && <Inicio cu={cu} can={can} irA={irA} nueva={nueva} mias={mias} misAbiertas={misAbiertas} porFirmar={porFirmar} esperaOtros={esperaOtros} porComprar={porComprar}
      ocCurso={ocCurso} porRecibir={porRecibir} porCerrar={porCerrar} firmante={firmante} gestor={gestor} receptor={receptor}
      reglas={cat.reglas} tramos={cat.tramos} firmantes={cat.firmantes} umbral={umbral} abrir={id => { const s0 = sols.find(x => x.id === id); setTab(s0?.solicitante_id === cu.id ? 'solicitudes' : (can('cop.ver_todo') ? 'todas' : 'solicitudes')); setSelId(id); setEditando(null) }} />}
    {tabValido === 'solicitudes' && grid(mias, 'Mis solicitudes', 'mis_solicitudes')}
    {tabValido === 'aprobar' && <div style={{ display: 'grid', gap: 14 }}>
      {grid(porFirmar, `Te toca autorizar (${porFirmar.length})`, 'por_autorizar')}
      {esperaOtros.length > 0 && grid(esperaOtros, `Esperando la firma de otra persona (${esperaOtros.length}) · solo para seguimiento`, 'esperando_otra_firma')}
    </div>}
    {tabValido === 'gestion' && <div style={{ display: 'grid', gap: 14 }}>
      {grid(porComprar, `Autorizadas: te toca comprar (${porComprar.length})`, 'por_comprar')}
      {grid(porCerrar, `Recibidas y reembolsos: te toca cerrar con factura (${porCerrar.length})`, 'por_cerrar')}
      {grid(ocCurso, `Compradas: esperan que quien pidió confirme la recepción (${ocCurso.length})`, 'compras_en_curso')}
    </div>}
    {tabValido === 'recepcion' && <div style={{ display: 'grid', gap: 14 }}>
      {(porRecibir.length > 0 || !receptor || porRecibirOtros.length === 0) && grid(porRecibir, `Te toca confirmar la recepción (${porRecibir.length})`, 'por_recibir')}
      {receptor && porRecibirOtros.length > 0 && grid(porRecibirOtros, `De otras personas (${porRecibirOtros.length}) · solo en su reemplazo, con motivo`, 'por_recibir_otros')}
    </div>}
    {tabValido === 'todas' && grid(sols, 'Todas las solicitudes', 'solicitudes_compras_op')}
    {tabValido === 'panel' && <Panel sols={sols} pagos={pagos} adjCnt={adjCnt} tramos={cat.tramos} catNom={catNom} cecoNom={cecoNom} sucNom={sucNom} provNom={provNom} />}
    {tabValido === 'config' && <Config cat={cat} onSaved={cargar} />}
    {tabValido === 'pmo' && <PmoGestion cu={cu} area="finanzas" />}
  </>

  const estilosGlobales = <style>{`
    input:focus,select:focus,textarea:focus{outline:none;border-color:${NAVY}!important;box-shadow:0 0 0 3px rgba(22,33,62,0.08)}
    ::selection{background:${NAVY};color:#fff}
    ::-webkit-scrollbar{width:10px;height:10px}
    ::-webkit-scrollbar-track{background:${FONDO};border-radius:5px}
    ::-webkit-scrollbar-thumb{background:#C7C7CC;border-radius:5px;border:2px solid ${FONDO}}
    ::-webkit-scrollbar-thumb:hover{background:#8E8E93}
  `}</style>
  const raiz = { fontFamily: "-apple-system,BlinkMacSystemFont,'SF Pro Display',system-ui,sans-serif", background: FONDO, minHeight: '100vh', fontSize: 13, color: INK }

  /* ── MÓVIL: header navy + chips de hojas + bottom bar de dominios ── */
  if (isMobile) return <div style={{ ...raiz, padding: '0 10px calc(90px + env(safe-area-inset-bottom))' }}>
    {estilosGlobales}
    <div style={{ position: 'sticky', top: 0, zIndex: 50, background: NAVY, margin: '0 -10px 10px', padding: '10px 14px 8px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em' }}>Compras Op. <span style={{ fontWeight: 400, opacity: 0.55 }}>· {hojaActiva?.l}</span></div>
          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.55)', fontWeight: 600 }}>{rolNombre} · {cu.nombre}</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          {can('cop.solicitar') && <button onClick={nueva} title="Nueva solicitud" style={{ width: 32, height: 32, borderRadius: 8, background: '#fff', border: 'none', cursor: 'pointer', color: NAVY, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Plus size={16} /></button>}
          <button onClick={cambiarApp} title="Apps" style={{ width: 32, height: 32, borderRadius: 8, background: 'rgba(255,255,255,0.12)', border: 'none', cursor: 'pointer', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LayoutGrid size={15} /></button>
          <button onClick={cerrarSesion} title="Cerrar sesión" style={{ width: 32, height: 32, borderRadius: 8, background: 'rgba(255,255,255,0.12)', border: 'none', cursor: 'pointer', color: '#FDA29B', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LogOut size={15} /></button>
        </div>
      </div>
    </div>
    {dominioActivo && dominioActivo.hojas.length > 1 && !panelLateral && <div style={{ display: 'flex', gap: 6, marginBottom: 12, overflowX: 'auto', paddingBottom: 2 }}>
      {dominioActivo.hojas.map(h => <button key={h.k} onClick={() => irA(h.k)} style={{ padding: '6px 12px', borderRadius: 999, whiteSpace: 'nowrap', fontSize: 12, fontWeight: 600, cursor: 'pointer', background: tabValido === h.k ? NAVY : '#fff', color: tabValido === h.k ? '#fff' : SLATE, border: `1px solid ${tabValido === h.k ? NAVY : BORDE}` }}>{h.l}{h.n > 0 ? ` · ${h.n}` : ''}</button>)}
    </div>}
    {panelLateral
      ? <><button onClick={() => { setSelId(null); setEditando(null) }} style={{ display: 'flex', alignItems: 'center', gap: 6, border: 'none', background: 'none', color: NAVY, fontWeight: 700, fontSize: 13, marginBottom: 8, cursor: 'pointer' }}><ArrowLeft size={15} /> Volver a la lista</button>{lateral}</>
      : vista}
    <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, background: '#fff', borderTop: `1px solid ${BORDE}`, display: 'flex', justifyContent: 'center', padding: '6px 0 env(safe-area-inset-bottom,6px)', zIndex: 50, boxShadow: '0 -2px 10px rgba(0,0,0,0.04)' }}>
      <div style={{ display: 'flex', maxWidth: 700, width: '100%' }}>
        {DOMINIOS.map(d => { const activo = dominioActivo?.k === d.k; const Ic = d.Icono; const n = d.hojas.reduce((t, h) => t + (h.n || 0), 0)
          return <button key={d.k} onClick={() => irA(d.hojas[0].k)} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, padding: '5px 2px', background: 'none', border: 'none', cursor: 'pointer', position: 'relative' }}>
            <Ic size={19} color={activo ? NAVY : '#98A2B3'} strokeWidth={activo ? 2.4 : 2} />
            {n > 0 && <span style={{ position: 'absolute', top: 0, right: '22%', fontSize: 9, fontWeight: 800, color: '#fff', background: AMBAR, borderRadius: 999, padding: '0 5px' }}>{n}</span>}
            <span style={{ fontSize: 9, fontWeight: activo ? 800 : 600, color: activo ? NAVY : '#98A2B3' }}>{d.l.split(' ')[0]}</span>
          </button> })}
      </div>
    </div>
    <Toaster richColors position="top-center" />
  </div>

  /* ── DESKTOP: sidebar navy tipo ERP + área de trabajo ── */
  return <div style={raiz}>
    {estilosGlobales}
    <div style={{ display: 'flex', minHeight: '100vh' }}>
      {/* SIDEBAR */}
      <div style={{ width: SIDEBAR_W, flexShrink: 0, background: NAVY, position: 'sticky', top: 0, height: '100vh', overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '18px 16px 14px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em' }}>OUTLET DE PUERTAS</div>
          <div style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.45)', letterSpacing: '0.14em', marginTop: 2 }}>ERP · COMPRAS OPERACIÓN</div>
        </div>
        {can('cop.solicitar') && <div style={{ padding: '12px 12px 4px' }}>
          <button onClick={nueva} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '8px 0', borderRadius: 8, background: '#fff', color: NAVY, border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 700 }}><Plus size={14} /> Nueva solicitud</button>
        </div>}
        <div style={{ flex: 1, padding: '10px 8px' }}>
          {DOMINIOS.map(d => {
            const domActivo = dominioActivo?.k === d.k
            const Ic = d.Icono
            const unaHoja = d.hojas.length === 1
            const nDom = unaHoja ? (d.hojas[0].n || 0) : 0
            return <div key={d.k} style={{ marginBottom: 2 }}>
              <button onClick={() => irA(d.hojas[0].k)}
                style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '9px 10px', borderRadius: 8, cursor: 'pointer', background: domActivo && unaHoja ? NAVY_ACTIVE : 'transparent', border: 'none', textAlign: 'left', borderLeft: domActivo && unaHoja ? '3px solid #fff' : '3px solid transparent' }}
                onMouseEnter={e => { if (!(domActivo && unaHoja)) e.currentTarget.style.background = NAVY_HOVER }}
                onMouseLeave={e => { if (!(domActivo && unaHoja)) e.currentTarget.style.background = 'transparent' }}>
                <Ic size={16} color={domActivo ? '#fff' : 'rgba(255,255,255,0.55)'} strokeWidth={domActivo ? 2.4 : 2} />
                <span style={{ flex: 1, fontSize: 13, fontWeight: domActivo ? 700 : 500, color: domActivo ? '#fff' : 'rgba(255,255,255,0.75)', letterSpacing: '-0.01em' }}>{d.l}</span>
                {nDom > 0 && <Contador n={nDom} warn={d.hojas[0].warn} />}
              </button>
              {!unaHoja && d.hojas.map(h => {
                const activa = tabValido === h.k
                return <button key={h.k} onClick={() => irA(h.k)}
                  style={{ display: 'flex', alignItems: 'center', width: '100%', textAlign: 'left', padding: '7px 10px 7px 36px', borderRadius: 8, cursor: 'pointer', background: activa ? NAVY_ACTIVE : 'transparent', border: 'none', borderLeft: activa ? '3px solid #fff' : '3px solid transparent', fontSize: 12.5, fontWeight: activa ? 700 : 400, color: activa ? '#fff' : 'rgba(255,255,255,0.6)' }}
                  onMouseEnter={e => { if (!activa) e.currentTarget.style.background = NAVY_HOVER }}
                  onMouseLeave={e => { if (!activa) e.currentTarget.style.background = 'transparent' }}>
                  <span style={{ flex: 1 }}>{h.l}</span>{h.n > 0 && <Contador n={h.n} warn={h.warn} />}
                </button>
              })}
            </div>
          })}
        </div>
        <div style={{ padding: '12px 14px', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cu.nombre}</div>
          <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.5)', fontWeight: 600, marginBottom: 10 }}>{rolNombre}</div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={cambiarApp} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '7px 0', borderRadius: 8, background: 'rgba(255,255,255,0.1)', border: 'none', cursor: 'pointer', color: '#fff', fontSize: 11.5, fontWeight: 600 }}><LayoutGrid size={13} /> Apps</button>
            <button onClick={cerrarSesion} title="Cerrar sesión" style={{ width: 34, borderRadius: 8, background: 'rgba(255,255,255,0.1)', border: 'none', cursor: 'pointer', color: '#FDA29B', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LogOut size={13} /></button>
          </div>
        </div>
      </div>

      {/* ÁREA DE TRABAJO */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ position: 'sticky', top: 0, zIndex: 40, background: '#fff', borderBottom: `1px solid ${BORDE}`, padding: '12px 22px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 16, fontWeight: 800, color: INK, letterSpacing: '-0.02em' }}>{dominioActivo?.l}</span>
            {dominioActivo && dominioActivo.hojas.length > 1 && <span style={{ fontSize: 12.5, color: SLATE, fontWeight: 500 }}>/ {hojaActiva?.l}</span>}
            {editando && <span style={{ fontSize: 12.5, color: SLATE, fontWeight: 500 }}>/ {editando === 'nueva' ? 'Nueva solicitud' : `Editar ${editando}`}</span>}
            {!editando && sel && panelLateral && <span style={{ fontSize: 12.5, color: SLATE, fontWeight: 500, fontFamily: 'ui-monospace,monospace' }}>/ {sel.id}</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
            <span style={{ fontSize: 11.5, color: NAVY, fontWeight: 700 }}>{rolNombre} · {cu.nombre}</span>
          </div>
        </div>
        <div style={{ padding: '18px 22px 40px', display: 'grid', gridTemplateColumns: panelLateral ? 'minmax(0,1fr) minmax(430px, 560px)' : '1fr', gap: 16, alignItems: 'start' }}>
          <div style={{ minWidth: 0 }}>{vista}</div>
          {panelLateral && lateral}
        </div>
      </div>
    </div>
    <Toaster richColors position="top-right" />
  </div>
}

function Contador({ n, warn }) {
  return <span style={{ fontSize: 10.5, fontWeight: 800, minWidth: 20, textAlign: 'center', padding: '1px 6px', borderRadius: 999, background: warn ? '#FEF3C7' : 'rgba(255,255,255,0.16)', color: warn ? '#92400E' : '#fff' }}>{n}</span>
}

/* ═══ INICIO — qué hacer hoy (mismo patrón que Finanzas) ═══════════════════ */
function Inicio({ cu, can, irA, nueva, mias, misAbiertas, porFirmar, esperaOtros, porComprar, ocCurso, porRecibir, porCerrar, firmante, gestor, receptor, reglas, tramos, firmantes, umbral, abrir }) {
  const nombre = (cu?.nombre || '').split(' ')[0]
  const tot = arr => fmt(arr.reduce((t, s) => t + Number(s.total_neto || 0), 0))
  // "Te toca" = el turno lo dice la BD; sin cop_turno se usa la atribución (respaldo)
  const mio = (s, fallback) => s.cop_turno ? esMiTurno(s, cu.id) : fallback
  const miComprar = porComprar.filter(s => mio(s, gestor))
  const miCerrar = porCerrar.filter(s => mio(s, gestor))
  const atrasadas = porRecibir.filter(s => s.fecha_entrega_comprometida && s.fecha_entrega_comprometida < hoy()).length
  const pend = [
    { l: 'Te toca autorizar', v: porFirmar.length, d: porFirmar.length ? tot(porFirmar) + ' neto' : 'al día', c: porFirmar.length ? AMBAR : VERDE, go: 'aprobar', show: firmante || porFirmar.length > 0 },
    { l: 'Te toca comprar', v: miComprar.length, d: miComprar.length ? tot(miComprar) + ' neto autorizado' : 'al día', c: miComprar.length ? AMBAR : VERDE, go: 'gestion', show: miComprar.length > 0 || (gestor && cu.rol !== 'admin') },
    { l: 'Te toca confirmar recepción', v: porRecibir.length, d: atrasadas ? `${atrasadas} con entrega atrasada` : 'cuando llegue', c: atrasadas ? ROJO : porRecibir.length ? AMBAR : VERDE, go: 'recepcion', show: porRecibir.length > 0 || receptor },
    { l: 'Te toca cerrar con factura', v: miCerrar.length, d: 'recibidas y reembolsos', c: miCerrar.length ? AMBAR : VERDE, go: 'gestion', show: miCerrar.length > 0 || (gestor && cu.rol !== 'admin') },
    { l: 'Mis solicitudes abiertas', v: misAbiertas.length, d: misAbiertas.filter(s => s.estado === 'Borrador').length + ' en borrador', c: NAVY, go: 'solicitudes', show: true },
  ].filter(p => p.show)
  // Seguimiento: lo que está en manos de otra persona (no es tu turno)
  const ajenas = arr => arr.filter(s => !mio(s, false))
  const seg = can('cop.ver_todo') ? [
    { l: 'Esperando otra firma', v: esperaOtros.length, d: esperaOtros.length ? tot(esperaOtros) + ' neto' : 'nada pendiente', go: 'aprobar' },
    { l: 'Autorizadas por comprar', v: ajenas(porComprar).length, d: 'en manos de Finanzas', go: gestor ? 'gestion' : 'todas' },
    { l: 'Esperan recepción', v: ajenas(ocCurso).length, d: 'la confirma quien pidió', go: receptor ? 'recepcion' : 'todas' },
    { l: 'Recibidas sin factura', v: ajenas(porCerrar).length, d: 'en manos de Finanzas', go: gestor ? 'gestion' : 'todas' },
  ].filter(x => x.v > 0) : []
  const recientes = mias.slice(0, 6)

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 1180 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
      <div>
        <div style={{ fontSize: 20, fontWeight: 700, color: NAVY }}>{nombre ? `Hola, ${nombre}.` : 'Compras Operación'} ¿Qué necesitas comprar?</div>
        <div style={{ fontSize: 12.5, color: SLATE, marginTop: 4, maxWidth: 760 }}>
          Toda compra interna se gestiona aquí con Administración y Finanzas, según el Manual de Compras Internas PR-AF-002. {umbral > 0 && <>La caja chica de la sucursal es solo para imprevistos bajo <b>{fmt(umbral)}</b>.</>}
        </div>
      </div>
      {can('cop.solicitar') && <Btn onClick={nueva}><Plus size={14} /> Nueva solicitud</Btn>}
    </div>

    <div>
      <div style={st.seccion}>Te toca hoy</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
        {pend.map(p => <Kpi key={p.l} l={p.l} v={p.v} d={p.d} c={p.c} onClick={() => irA(p.go)} />)}
      </div>
    </div>

    {seg.length > 0 && <div>
      <div style={st.seccion}>Seguimiento: en manos de otra persona</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
        {seg.map(p => <Kpi key={p.l} l={p.l} v={p.v} d={p.d} c={SLATE} onClick={() => irA(p.go)} />)}
      </div>
    </div>}

    <div>
      <div style={st.seccion}>Cómo funciona: quién hace qué y cuándo queda lista</div>
      <FiguraFlujo reglas={reglas} tramos={tramos} firmantes={firmantes} />
    </div>

    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 14, alignItems: 'start' }}>
      <div>
        <div style={st.seccion}>Mis últimas solicitudes</div>
        <div style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 8 }}>
          {recientes.length === 0 && <div style={{ padding: '14px 16px', fontSize: 12.5, color: SLATE }}>Aún no tienes solicitudes. {can('cop.solicitar') && <button onClick={nueva} style={{ border: 'none', background: 'none', color: NAVY, fontWeight: 700, cursor: 'pointer', padding: 0, fontSize: 12.5 }}>Crear la primera →</button>}</div>}
          {recientes.map((s, i) => <button key={s.id} onClick={() => abrir(s.id)} style={{ display: 'grid', gridTemplateColumns: '92px 1fr auto auto auto', gap: 10, alignItems: 'center', width: '100%', textAlign: 'left', padding: '10px 14px', background: 'none', border: 'none', borderBottom: i < recientes.length - 1 ? `1px solid ${BORDE}` : 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
            <span style={{ fontFamily: 'ui-monospace,monospace', fontSize: 12, fontWeight: 700, color: INK }}>{s.id}</span>
            <span style={{ fontSize: 12.5, color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.titulo}</span>
            <span style={{ fontSize: 12, fontFamily: 'ui-monospace,monospace', color: SLATE }}>{fmt(s.total_neto)}</span>
            <EtapasMini s={s} cat={{ reglas, firmantes }} />
            <Estado e={s.estado} l={etiquetaDe(s)} />
          </button>)}
        </div>
      </div>
      {tramos?.length > 0 && <div>
        <div style={st.seccion}>Tramos: cotizaciones y firmas</div>
        <div style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 8, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead><tr style={{ background: '#F9FAFB', color: SLATE, textAlign: 'left' }}>{['Monto neto', 'Cotizaciones', 'Autorizan', 'Documento'].map(h => <th key={h} style={{ padding: '8px 14px', fontWeight: 600, borderBottom: `1px solid ${BORDE}` }}>{h}</th>)}</tr></thead>
            <tbody>{tramos.map((t, i) => { const desde = i === 0 ? 0 : Number(tramos[i - 1].monto_hasta) + 1
              const niv = Math.max(0, ...reglas.filter(r => r.activo && (t.monto_hasta == null ? Infinity : Number(t.monto_hasta)) > Number(r.monto_desde)).map(r => r.nivel))
              return <tr key={t.orden} style={{ borderBottom: i < tramos.length - 1 ? `1px solid ${BORDE}` : 'none' }}>
                <td style={{ padding: '8px 14px', fontFamily: 'ui-monospace,monospace', whiteSpace: 'nowrap' }}>{t.monto_hasta == null ? `Sobre ${fmt(desde - 1)}` : `${fmt(desde)} – ${fmt(t.monto_hasta)}`}</td>
                <td style={{ padding: '8px 14px', fontWeight: 700, color: t.cotizaciones ? NAVY : SLATE }}>{t.cotizaciones || 'No requiere'}</td>
                <td style={{ padding: '8px 14px' }}>{cadenaFirmas(reglas, firmantes, niv)}</td>
                <td style={{ padding: '8px 14px' }}>{t.orden === 1 ? 'Reembolso directo' : t.genera_oc ? 'OC formal' : 'Orden interna (CA)'}</td>
              </tr> })}</tbody>
          </table>
        </div>
      </div>}
    </div>
  </div>
}

/* Figura del flujo: 4 pasos con verbo, responsable y regla + los dos hitos (Autorizada / Cerrada) */
function FiguraFlujo({ reglas, tramos, firmantes }) {
  const r1 = (reglas || []).find(r => r.nivel === 1), r2 = (reglas || []).find(r => r.nivel === 2)
  const f1 = firmaDe(firmantes, 1), f2 = firmaDe(firmantes, 2)
  const gest = firmantes?.gestores?.length ? firmantes.gestores.join(' o ') : 'Administración y Finanzas'
  const iOC = (tramos || []).findIndex(t => t.genera_oc)
  const topeCA = iOC > 0 ? Number(tramos[iOC - 1].monto_hasta) : 300000
  const lst = a => (a || []).join(' o ')
  const PASOS = [
    { t: 'Autorización', v: 'Autorizar', q: [r1 && `Firma 1: ${titularesTxt(firmantes, r1)} · sobre ${fmt(r1.monto_desde)}`, r2 && `Firma 2: ${titularesTxt(firmantes, r2)} · sobre ${fmt(r2.monto_desde)}`].filter(Boolean),
      d: `${r1 ? `Hasta ${fmt(r1.monto_desde)} no requiere firma. ` : ''}Nadie firma lo propio ni dos firmas.${f1?.suplentes?.length ? ` Suplente firma 1: ${lst(f1.suplentes)}${f1.permite_reemplazo ? ' (o en reemplazo, con motivo)' : ''}.` : ''}${f2?.suplentes?.length ? ` Suplente firma 2: ${lst(f2.suplentes)}, solo si ${lst(f2.titulares) || 'el titular'} pidió o ya firmó.` : ''}`,
      hito: 'Autorizada: ya se puede comprar' },
    { t: 'Compra', v: `Registrar compra / Emitir OC`, q: [gest], d: `Hasta ${fmt(topeCA)} se registra con orden interna (CA); sobre eso, OC formal al proveedor.` },
    { t: 'Recepción', v: 'Confirmar recepción', q: ['Quien pidió'], d: 'Confirma que llegó o que se prestó el servicio y adjunta la guía o el acta. Finanzas solo en su reemplazo, con motivo.' },
    { t: 'Cierre', v: 'Cerrar con factura', q: [gest], d: 'Asocia la factura (obligatoria sobre $20.000) y queda programado el pago del viernes.', hito: 'Cerrada: lista' },
  ]
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
    {PASOS.map((p, i) => <div key={p.t} style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 8, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ width: 22, height: 22, borderRadius: 999, background: NAVY, color: '#fff', fontSize: 11, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{i + 1}</div>
        <b style={{ fontSize: 13.5, color: NAVY }}>{p.t}</b>
        <span style={{ marginLeft: 'auto', fontSize: 10.5, fontWeight: 700, color: NAVY, background: '#E8EBF3', padding: '2px 8px', borderRadius: 999, whiteSpace: 'nowrap' }}>{p.v}</span>
      </div>
      {p.q.map(x => <div key={x} style={{ fontSize: 12.5, fontWeight: 700, color: INK }}>{x}</div>)}
      <div style={{ fontSize: 12, color: SLATE, lineHeight: 1.5 }}>{p.d}</div>
      {p.hito && <div style={{ marginTop: 'auto', fontSize: 11.5, fontWeight: 700, color: VERDE, background: '#ECFDF3', padding: '4px 8px', borderRadius: 6 }}>✓ {p.hito}</div>}
    </div>)}
  </div>
}

/* ═══ EDITOR DE BORRADOR ══════════════════════════════════════════════════ */
function Editor({ id, cu, cat, umbral, def, sols, onClose, onSaved }) {
  // Default del usuario (área + sucursal) desde cop_usuario_defaults; si no hay, se deduce de su sucursal
  const sucDef = def?.sucursal_id || (cu.sucursal_id && SUF_CECO[cu.sucursal_id] ? cu.sucursal_id : '')
  const cecoDef = def?.centro_costo_codigo || (sucDef && SUF_CECO[sucDef] ? `102${SUF_CECO[sucDef]}` : '')
  const [f, setF] = useState({ titulo: '', categoria_id: '', sucursal_id: sucDef, centro_costo_codigo: cecoDef, urgencia: 'normal', fecha_requerida: '', proveedor_sugerido: '', justificacion: '', aplica_iva: true, tipo_compra: 'unica', motivo_urgencia: '', es_reembolso: false })
  const [items, setItems] = useState([{ descripcion: '', cantidad: 1, unidad: 'un', precio_unit: 0 }])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  useEffect(() => {
    if (!id) return
    ;(async () => {
      const [s, it] = await Promise.all([
        supabase.from('cop_solicitudes').select('*').eq('id', id).single(),
        supabase.from('cop_items').select('*').eq('solicitud_id', id).order('linea'),
      ])
      if (s.data) setF({ titulo: s.data.titulo || '', categoria_id: s.data.categoria_id || '', sucursal_id: s.data.sucursal_id || '', centro_costo_codigo: s.data.centro_costo_codigo || '', urgencia: s.data.urgencia || 'normal', fecha_requerida: s.data.fecha_requerida || '', proveedor_sugerido: s.data.proveedor_sugerido || '', justificacion: s.data.justificacion || '', aplica_iva: s.data.aplica_iva !== false, tipo_compra: s.data.tipo_compra || 'unica', motivo_urgencia: s.data.motivo_urgencia || '', es_reembolso: !!s.data.es_reembolso })
      if (it.data?.length) setItems(it.data.map(x => ({ descripcion: x.descripcion, cantidad: Number(x.cantidad), unidad: x.unidad, precio_unit: Number(x.precio_unit) })))
    })()
  }, [id])

  const set = (k, v) => setF(p => {
    const n = { ...p, [k]: v }
    // Al cambiar sucursal, sugerir centro de costo del mismo área
    if (k === 'sucursal_id') {
      const area = (p.centro_costo_codigo || cecoDef || '102').slice(0, 3)
      const suf = SUF_CECO[v] || (v === 'suc-admin' ? '01' : null)
      const cand = suf && (v === 'suc-admin' ? cat.cecos.find(c => c.codigo.startsWith(area) && /matriz/i.test(c.nombre))?.codigo : `${area}${suf}`)
      if (cand && cat.cecos.some(c => c.codigo === cand)) n.centro_costo_codigo = cand
    }
    // Categoría de canasta sugiere el tipo "canasta mensual"
    if (k === 'categoria_id' && p.tipo_compra === 'unica' && cat.categorias.find(c => c.id === v)?.es_canasta) n.tipo_compra = 'canasta'
    if (k === 'tipo_compra') { n.urgencia = v === 'urgente' ? 'critica' : (p.urgencia === 'critica' ? 'normal' : p.urgencia); if (v !== 'unica') n.es_reembolso = false }
    return n
  })
  const setIt = (i, k, v) => setItems(p => p.map((x, j) => j === i ? { ...x, [k]: v } : x))
  const neto = items.reduce((s, x) => s + Math.round((Number(x.cantidad) || 0) * (Number(x.precio_unit) || 0)), 0)
  const iva = f.aplica_iva ? Math.round(neto * 0.19) : 0
  const nivel = Math.max(0, ...cat.reglas.filter(r => r.activo && neto > Number(r.monto_desde)).map(r => r.nivel))
  const catSel = cat.categorias.find(c => c.id === f.categoria_id)
  const t = tramoDe(neto, cat.tramos)
  const t1 = (cat.tramos || []).find(x => x.orden === 1)
  const reembolsoPosible = f.tipo_compra === 'unica' && t1 && neto > 0 && neto <= Number(t1.monto_hasta)
  const cotReq = f.tipo_compra === 'urgente' ? 0 : (t?.cotizaciones || 0)
  const reqAdjuntos = cotReq > 0 || f.tipo_compra === 'servicio_recurrente'
  // Canasta: una por área (centro de costo) al mes — manual 3.1 "no por goteo"
  const mes = hoy().slice(0, 7)
  const otrasCanastas = f.tipo_compra === 'canasta' ? (sols || []).filter(x => x.id !== id && x.tipo_compra === 'canasta' && x.centro_costo_codigo === f.centro_costo_codigo && String(x.created_at).slice(0, 7) === mes && !['Anulada', 'Rechazada'].includes(x.estado)) : []
  const diaMes = Number(hoy().slice(8, 10))

  const guardar = async (enviar) => {
    setMsg(null)
    const faltan = []
    if (!f.titulo.trim()) faltan.push('título')
    if (!f.categoria_id) faltan.push('categoría')
    if (!f.sucursal_id) faltan.push('sucursal')
    if (!f.centro_costo_codigo) faltan.push('centro de costo')
    const its = items.filter(x => x.descripcion.trim())
    if (enviar) {
      if (!f.justificacion.trim()) faltan.push('justificación')
      if (!its.length || neto <= 0) faltan.push('ítems con precio estimado')
      if (f.tipo_compra === 'urgente' && !f.motivo_urgencia.trim()) faltan.push('motivo de la urgencia')
    }
    if (faltan.length) { setMsg({ bad: true, t: 'Falta: ' + faltan.join(', ') }); return }
    setBusy(true)
    try {
      const row = { ...f, titulo: f.titulo.trim(), fecha_requerida: f.fecha_requerida || null, proveedor_sugerido: f.proveedor_sugerido.trim() || null, justificacion: f.justificacion.trim() || null,
        motivo_urgencia: f.tipo_compra === 'urgente' ? (f.motivo_urgencia.trim() || null) : null, es_reembolso: reembolsoPosible && f.es_reembolso,
        tipo: catSel?.tipo || 'bien', cuenta_codigo: (f.tipo_compra === 'activo_fijo' && catSel?.cuenta_activo_codigo) || catSel?.cuenta_codigo || null, total_neto: neto, iva_monto: iva, total: neto + iva }
      let sid = id
      if (!sid) {
        const r = await supabase.from('cop_solicitudes').insert(row).select('id').single()
        if (r.error) throw r.error
        sid = r.data.id
      } else {
        const r = await supabase.from('cop_solicitudes').update(row).eq('id', sid)
        if (r.error) throw r.error
        const d = await supabase.from('cop_items').delete().eq('solicitud_id', sid)
        if (d.error) throw d.error
      }
      if (its.length) {
        const r = await supabase.from('cop_items').insert(its.map((x, i) => ({ solicitud_id: sid, linea: i + 1, descripcion: x.descripcion.trim(), cantidad: Number(x.cantidad) || 1, unidad: x.unidad || 'un', precio_unit: Number(x.precio_unit) || 0, subtotal: Math.round((Number(x.cantidad) || 0) * (Number(x.precio_unit) || 0)) })))
        if (r.error) throw r.error
      }
      if (enviar) {
        const r = await supabase.rpc('fn_cop_enviar', { p_id: sid })
        if (r.error) throw r.error
      }
      await onSaved(sid)
    } catch (e) { setMsg({ bad: true, t: errMsg(e) }) } finally { setBusy(false) }
  }

  const bienes = cat.categorias.filter(c => c.activo && c.tipo === 'bien')
  const servicios = cat.categorias.filter(c => c.activo && c.tipo === 'servicio')
  const aviso = (c, bg, txt) => <div style={{ fontSize: 12, color: c, background: bg, padding: '6px 9px', borderRadius: 6 }}>{txt}</div>

  return <div style={{ ...st.card, position: 'sticky', top: 66, maxHeight: 'calc(100vh - 86px)', overflowY: 'auto' }}>
    <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
      <div style={{ flex: 1, fontSize: 15, fontWeight: 800, color: NAVY }}>{id ? `Editar ${id}` : 'Nueva solicitud de compra'}</div>
      <button onClick={onClose} style={{ border: 'none', background: 'none', fontSize: 18, cursor: 'pointer', color: SLATE }}>×</button>
    </div>

    <label style={st.lbl}>Tipo de compra</label>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
      {Object.entries(TIPOS_COMPRA).map(([k, v]) => <button key={k} onClick={() => set('tipo_compra', k)} style={{ padding: '5px 11px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
        background: f.tipo_compra === k ? (k === 'urgente' ? ROJO : NAVY) : '#fff', color: f.tipo_compra === k ? '#fff' : SLATE, border: `1px solid ${f.tipo_compra === k ? (k === 'urgente' ? ROJO : NAVY) : BORDE}` }}>{v.l}</button>)}
    </div>
    <div style={{ fontSize: 11.5, color: SLATE, marginBottom: 10 }}>{TIPOS_COMPRA[f.tipo_compra]?.d}</div>

    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
      <Campo label="Qué necesitas" span={2}><input style={st.input} value={f.titulo} onChange={e => set('titulo', e.target.value)} placeholder={f.tipo_compra === 'canasta' ? 'Ej: Canasta octubre · Aseo y cafetería tienda La Granja' : 'Ej: Reparación portón de carga La Granja'} /></Campo>
      {f.tipo_compra === 'urgente' && <Campo label="Motivo de la urgencia (obligatorio)" span={2}>
        <textarea style={{ ...st.input, minHeight: 46, borderColor: '#FDA29B' }} value={f.motivo_urgencia} onChange={e => set('motivo_urgencia', e.target.value)} placeholder="Qué se detuvo o qué riesgo hay si no se compra hoy. Llama a Administración y Finanzas antes de comprar." />
      </Campo>}
      <Campo label="Categoría" span={2}>
        <select style={st.input} value={f.categoria_id} onChange={e => set('categoria_id', e.target.value)}>
          <option value="">— Elegir —</option>
          <optgroup label="Bienes">{bienes.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}</optgroup>
          <optgroup label="Servicios">{servicios.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}</optgroup>
        </select>
        {catSel && <div style={{ fontSize: 11, color: SLATE, marginTop: 3 }}>{catSel.tipo === 'servicio' ? 'Servicio' : 'Bien'} · cuenta {(f.tipo_compra === 'activo_fijo' && catSel.cuenta_activo_codigo) || catSel.cuenta_codigo} {cat.cuentas.find(x => x.codigo === ((f.tipo_compra === 'activo_fijo' && catSel.cuenta_activo_codigo) || catSel.cuenta_codigo))?.nombre || ''}{f.tipo_compra === 'activo_fijo' && !catSel.cuenta_activo_codigo ? ' · sin cuenta de activo definida para esta categoría' : ''}</div>}
      </Campo>
      <Campo label="Sucursal destino">
        <select style={st.input} value={f.sucursal_id} onChange={e => set('sucursal_id', e.target.value)}>
          <option value="">— Elegir —</option>{cat.sucursales.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
        </select>
      </Campo>
      <Campo label="Centro de costo (área)">
        <select style={st.input} value={f.centro_costo_codigo} onChange={e => set('centro_costo_codigo', e.target.value)}>
          <option value="">— Elegir —</option>{cat.cecos.map(c => <option key={c.codigo} value={c.codigo}>{c.codigo} · {c.nombre}</option>)}
        </select>
      </Campo>
      <Campo label="Prioridad">
        <select style={st.input} value={f.urgencia} onChange={e => set('urgencia', e.target.value)}>
          {Object.entries(URG).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
        </select>
      </Campo>
      <Campo label="Fecha requerida"><input type="date" style={st.input} value={f.fecha_requerida} min={hoy()} onChange={e => set('fecha_requerida', e.target.value)} /></Campo>
      <Campo label="Proveedor propuesto (opcional)" span={2}><input style={st.input} value={f.proveedor_sugerido} onChange={e => set('proveedor_sugerido', e.target.value)} placeholder="Si ya tienes uno o una cotización" /></Campo>
      <Campo label="Justificación operacional (para qué y por qué ahora)" span={2}><textarea style={{ ...st.input, minHeight: 56, resize: 'vertical' }} value={f.justificacion} onChange={e => set('justificacion', e.target.value)} /></Campo>
    </div>

    <div style={{ marginTop: 14, fontSize: 12, fontWeight: 700, color: '#344054' }}>Ítems <span style={{ fontWeight: 400, color: SLATE }}>· descripción concreta, cantidad y unidad (no "materiales" ni "insumos varios")</span></div>
    <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 6, fontSize: 12 }}>
      <thead><tr style={{ color: SLATE, textAlign: 'left' }}>
        <th style={{ padding: 4, fontWeight: 600 }}>Descripción</th><th style={{ padding: 4, width: 60, fontWeight: 600 }}>Cant.</th>
        <th style={{ padding: 4, width: 60, fontWeight: 600 }}>Unidad</th><th style={{ padding: 4, width: 95, fontWeight: 600 }}>$ unit. neto</th>
        <th style={{ padding: 4, width: 85, textAlign: 'right', fontWeight: 600 }}>Subtotal</th><th style={{ width: 22 }} />
      </tr></thead>
      <tbody>{items.map((x, i) => <tr key={i}>
        <td style={{ padding: 2 }}><input style={st.input} value={x.descripcion} onChange={e => setIt(i, 'descripcion', e.target.value)} /></td>
        <td style={{ padding: 2 }}><input type="number" min="0" step="any" style={st.input} value={x.cantidad} onChange={e => setIt(i, 'cantidad', e.target.value)} /></td>
        <td style={{ padding: 2 }}><input style={st.input} value={x.unidad} onChange={e => setIt(i, 'unidad', e.target.value)} /></td>
        <td style={{ padding: 2 }}><input type="number" min="0" style={st.input} value={x.precio_unit} onChange={e => setIt(i, 'precio_unit', e.target.value)} /></td>
        <td style={{ padding: 4, textAlign: 'right', fontFamily: 'ui-monospace,monospace' }}>{fmt((Number(x.cantidad) || 0) * (Number(x.precio_unit) || 0))}</td>
        <td><button onClick={() => setItems(p => p.length > 1 ? p.filter((_, j) => j !== i) : p)} style={{ border: 'none', background: 'none', color: '#98A2B3', cursor: 'pointer' }}>×</button></td>
      </tr>)}</tbody>
    </table>
    <div style={{ marginTop: 6 }}><Btn small kind="sec" onClick={() => setItems(p => [...p, { descripcion: '', cantidad: 1, unidad: 'un', precio_unit: 0 }])}>+ Ítem</Btn></div>

    <div style={{ marginTop: 12, padding: 10, background: '#F9FAFB', borderRadius: 6, display: 'grid', gridTemplateColumns: '1fr auto', gap: 4, fontSize: 12 }}>
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={f.aplica_iva} onChange={e => set('aplica_iva', e.target.checked)} /> Afecto a IVA (desmarca para boleta de honorarios o exento)</label><span />
      <span>Neto estimado</span><b style={{ textAlign: 'right', fontFamily: 'ui-monospace,monospace' }}>{fmt(neto)}</b>
      <span>IVA</span><span style={{ textAlign: 'right', fontFamily: 'ui-monospace,monospace' }}>{fmt(iva)}</span>
      <span>Total</span><b style={{ textAlign: 'right', fontFamily: 'ui-monospace,monospace' }}>{fmt(neto + iva)}</b>
    </div>

    {/* Qué exige el manual PR-AF-002 para este monto y tipo */}
    {neto > 0 && t && <div style={{ marginTop: 10, border: `1px solid ${BORDE}`, borderRadius: 8, padding: '10px 12px', display: 'grid', gap: 6 }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.6 }}>Lo que exige el manual para esta compra</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, fontSize: 12 }}>
        <div><div style={{ color: SLATE }}>Cotizaciones</div><b style={{ color: cotReq ? AMBAR : VERDE }}>{f.tipo_compra === 'urgente' ? `${t.cotizaciones} después de comprar` : cotReq ? `${cotReq} antes de enviar` : 'No requiere'}</b></div>
        <div><div style={{ color: SLATE }}>Autorizan</div><b style={{ color: INK }}>{cadenaFirmas(cat.reglas, cat.firmantes, nivel)}</b></div>
        <div><div style={{ color: SLATE }}>Documento</div><b style={{ color: INK }}>{t.genera_oc ? 'OC formal al proveedor' : 'Orden interna (CA)'}</b></div>
      </div>
      {reembolsoPosible && <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, marginTop: 2 }}><input type="checkbox" checked={f.es_reembolso} onChange={e => set('es_reembolso', e.target.checked)} /> <b>Ya lo compré:</b> solicito reembolso directo contra factura o boleta (hasta {fmt(t1.monto_hasta)})</label>}
      {umbral > 0 && neto <= umbral && f.tipo_compra === 'unica' && aviso('#92400E', '#FEF3C7', `Imprevisto de mostrador bajo ${fmt(umbral)}: también puede ir por la caja chica de emergencia de la sucursal.`)}
      {f.tipo_compra === 'urgente' && aviso('#912018', '#FEF3F2', 'Urgente: llama primero a Administración y Finanzas. La cotización de referencia se adjunta después, antes del cierre. Más de 3 urgencias al mes en un área activan una revisión.')}
      {f.tipo_compra === 'servicio_recurrente' && aviso('#1E2B50', '#E8EBF3', 'Servicio recurrente: adjunta el contrato. No se inicia la prestación sin contrato firmado.')}
      {f.tipo_compra === 'activo_fijo' && aviso('#1E2B50', '#E8EBF3', 'Activo fijo menor: al cerrar se asigna un número AF para etiquetar el bien.')}
      {f.tipo_compra === 'canasta' && (diaMes < 25 || diaMes > 28) && aviso('#92400E', '#FEF3C7', `La canasta del mes se envía entre los días 25 y 28 del mes anterior. Hoy es día ${diaMes}.`)}
      {otrasCanastas.length > 0 && aviso('#92400E', '#FEF3C7', `Ya existe ${otrasCanastas.length === 1 ? 'una canasta' : otrasCanastas.length + ' canastas'} de este centro de costo este mes (${otrasCanastas.map(x => x.id).join(', ')}). La canasta es una sola compra planificada: agrega los ítems a esa solicitud si aún está en borrador.`)}
      {reqAdjuntos && !id && aviso(NAVY, '#E8EBF3', `Guarda el borrador y luego adjunta ${cotReq > 0 ? `${cotReq === 1 ? 'la cotización' : `las ${cotReq} cotizaciones`} (proveedor y monto de cada una)` : 'el contrato'} desde el detalle, antes de enviar.`)}
    </div>}

    {msg && <div style={{ marginTop: 10, fontSize: 12, color: msg.bad ? ROJO : VERDE }}>{msg.t}</div>}
    <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <Btn kind="sec" disabled={busy} onClick={() => guardar(false)}>{reqAdjuntos ? 'Guardar y adjuntar' : 'Guardar borrador'}</Btn>
      {!(reqAdjuntos && !id) && <Btn disabled={busy} onClick={() => guardar(true)}>{busy ? 'Enviando…' : f.es_reembolso && reembolsoPosible ? 'Enviar reembolso' : 'Enviar a autorización'}</Btn>}
    </div>
  </div>
}

/* ═══ DETALLE + ACCIONES DE FLUJO ═════════════════════════════════════════ */
function Detalle({ s, sols, cu, cat, can, pago, puedeFirmar, puedeReemplazar, regla, provNom, sucNom, catNom, cecoNom, onClose, onEditar, onChanged }) {
  const [items, setItems] = useState([])
  const [evs, setEvs] = useState([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [accion, setAccion] = useState(null)       // 'rechazar' | 'reemplazo' | 'emitir' | 'recibir' | 'cerrar' | 'anular'
  const [txt, setTxt] = useState('')
  const [motivo, setMotivo] = useState('')          // firma o recepción en reemplazo
  const [oc, setOc] = useState({ proveedor_id: s.proveedor_id || '', condicion: '', fecha: '', notas: '', q: '' })
  const [precios, setPrecios] = useState({})
  const [recib, setRecib] = useState({})
  const [facts, setFacts] = useState(null)
  const [factSel, setFactSel] = useState(null)
  const [folio, setFolio] = useState('')
  const [provNuevo, setProvNuevo] = useState(false)
  const [adjs, setAdjs] = useState([])               // adjuntos (lo reporta <Adjuntos/>)
  const [justElec, setJustElec] = useState(s.justificacion_eleccion || '')
  const [tipoDoc, setTipoDoc] = useState('factura')
  const [generando, setGenerando] = useState(false)

  const cargarDet = useCallback(async () => {
    const [it, ev] = await Promise.all([
      supabase.from('cop_items').select('*').eq('solicitud_id', s.id).order('linea'),
      supabase.from('cop_eventos').select('*').eq('solicitud_id', s.id).order('created_at'),
    ])
    setItems(it.data || []); setEvs(ev.data || [])
  }, [s.id])
  useEffect(() => { cargarDet() }, [cargarDet])

  const rpc = async (fn, args, okTxt) => {
    setBusy(true); setMsg(null)
    try {
      const r = await supabase.rpc(fn, args)
      if (r.error) throw r.error
      const extra = r.data?.motivo === 'precio_final_supera_tramo' ? ' · El precio final superó el tramo: volvió a autorización.' : ''
      setMsg({ t: okTxt + extra }); setAccion(null); setTxt(''); setMotivo(''); toast.success(okTxt + extra)
      await onChanged(); await cargarDet()
    } catch (e) { setMsg({ bad: true, t: errMsg(e) }); toast.error(errMsg(e)) } finally { setBusy(false) }
  }

  const esMia = s.solicitante_id === cu.id
  const gestor = can('cop.gestionar')
  const receptor = can('cop.recibir') || gestor
  // Ciclo vigente de firmas: desde el último envío (si se rechazó y reenvió, parte de cero)
  const iEnvio = evs.map(e => e.accion).lastIndexOf('enviar')
  const evsCiclo = iEnvio >= 0 ? evs.slice(iEnvio) : evs
  const firmasCiclo = evsCiclo.filter(e => e.accion === 'aprobar')
  const prov = cat.proveedores.find(p => p.id === (s.proveedor_id || oc.proveedor_id))
  const provFil = cat.proveedores.filter(p => p.id === oc.proveedor_id || (p.activo !== false && (!oc.q || `${p.nombre} ${p.rut || ''}`.toLowerCase().includes(oc.q.toLowerCase())))).slice(0, 80)
  const netoFinal = items.reduce((t, x) => t + Math.round(Number(x.cantidad) * Number(precios[x.id] ?? x.precio_unit)), 0)
  const tramo = tramoDe(s.total_neto, cat.tramos)
  const tramoFinal = tramoDe(netoFinal || s.total_neto, cat.tramos)
  const cots = adjs.filter(a => a.tipo === 'cotizacion')
  const cotReq = s.tipo_compra === 'urgente' ? 0 : (tramo?.cotizaciones || 0)
  const minCot = cots.length ? Math.min(...cots.map(c => Number(c.monto_neto) || Infinity)) : null
  const elegida = cots.find(c => c.elegida)
  const faltaJust = cots.length >= 2 && elegida && Number(elegida.monto_neto) > minCot
  const guardarJust = async () => {
    const r = await supabase.from('cop_solicitudes').update({ justificacion_eleccion: justElec.trim() || null }).eq('id', s.id)
    if (r.error) toast.error(errMsg(r.error)); else { toast.success('Justificación guardada'); await onChanged() }
  }
  // Fraccionamiento (manual 4.6): misma área y categoría dentro de 30 días que en conjunto suben de tramo
  const fracc = (() => {
    const t0 = new Date(s.created_at).getTime()
    const rel = (sols || []).filter(x => x.id !== s.id && x.centro_costo_codigo === s.centro_costo_codigo && x.categoria_id === s.categoria_id
      && !['Anulada', 'Rechazada', 'Borrador'].includes(x.estado) && Math.abs(new Date(x.created_at).getTime() - t0) <= 30 * 86400000)
    if (!rel.length) return null
    const suma = rel.reduce((a, x) => a + Number(x.total_neto || 0), Number(s.total_neto || 0))
    const tSuma = tramoDe(suma, cat.tramos)
    return tSuma && tramo && tSuma.orden > tramo.orden ? { rel, suma, tSuma } : null
  })()
  const esGestorOAprob = can('cop.gestionar') || can('cop.aprobar_n1') || can('cop.aprobar_n2')

  const buscarFacturas = async () => {
    setFacts('cargando')
    const p = cat.proveedores.find(x => x.id === s.proveedor_id)
    const rut = (p?.rut || '').replace(/[^0-9kK]/g, '')
    let q = supabase.from('libro_compras').select('id,folio,tipo_doc,fecha_emision,rut_proveedor,razon_social,monto_neto,monto_total,anulado')
      .gte('fecha_emision', new Date(Date.now() - 150 * 86400000).toISOString().slice(0, 10)).order('fecha_emision', { ascending: false }).limit(50)
    if (!rut) { setFacts([]); return }
    q = q.ilike('rut_proveedor', `%${rut.slice(0, -1)}%`)
    const r = await q
    setFacts(r.error ? [] : (r.data || []).filter(x => !x.anulado))
  }

  // Orden de compra (PDF). Hasta $300.000 es una orden INTERNA (folio CA: respalda la compra autorizada y su
  // trazabilidad); sobre $300.000 es la OC formal (OC-GEN / OC-SRV) que además se envía al proveedor.
  const pdfOC = async () => {
    if (generando) return
    setGenerando(true)
    try {
      const { jsPDF, autoTable } = await cargarPDF()
      const interna = esCA(s)
      const folio = s.oc_numero
      const d = new jsPDF({ unit: 'mm', format: 'a4' })
      const W = 210, M = 14, LIM = 278
      let y = 0
      const txt = (v, f = '—') => String(v == null || v === '' ? f : v)
      const fHora = v => v ? new Date(v).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '') : '—'
      const need = h => { if (y + h > LIM) { d.addPage(); y = 18 } }
      const titulo = t => { need(14); d.setFont('helvetica', 'bold'); d.setFontSize(10); d.setTextColor(22, 33, 62); d.text(t.toUpperCase(), M, y); y += 1.6; d.setDrawColor(208, 213, 221); d.setLineWidth(0.2); d.line(M, y, W - M, y); y += 5; d.setTextColor(30, 30, 30) }

      // Encabezado
      d.setFillColor(22, 33, 62); d.rect(0, 0, W, 34, 'F')
      d.setTextColor(180, 190, 215); d.setFont('helvetica', 'normal'); d.setFontSize(8.5); d.text('OUTLET DE PUERTAS SpA', M, 10)
      d.setTextColor(255, 255, 255); d.setFont('helvetica', 'bold'); d.setFontSize(19); d.text(interna ? 'Orden de Compra Interna' : 'Orden de Compra', M, 21)
      d.setFontSize(9); d.setFont('helvetica', 'normal'); d.setTextColor(200, 208, 228)
      d.text(interna ? 'Documento de gestión interna · respalda la compra autorizada' : 'Documento para el proveedor y para la gestión interna', M, 28)
      d.setTextColor(255, 255, 255); d.setFont('helvetica', 'bold'); d.setFontSize(15); d.text(folio, W - M, 18, { align: 'right' })
      d.setFont('helvetica', 'normal'); d.setFontSize(9); d.setTextColor(200, 208, 228)
      d.text(`Emitida ${fFecha(s.oc_emitida_at)} · ${s.tipo === 'servicio' ? 'Servicio' : 'Bienes'}`, W - M, 25, { align: 'right' })
      d.text(`Solicitud ${s.id}`, W - M, 30, { align: 'right' })
      d.setTextColor(30, 30, 30); y = 44

      // Urgencia
      if (s.tipo_compra === 'urgente') {
        const l = d.splitTextToSize(`URGENTE · ${txt(s.motivo_urgencia)}`, W - 2 * M - 6)
        d.setFillColor(254, 243, 242); d.rect(M, y - 4, W - 2 * M, l.length * 4.4 + 4, 'F')
        d.setFont('helvetica', 'bold'); d.setFontSize(9); d.setTextColor(180, 35, 24); d.text(l, M + 3, y); y += l.length * 4.4 + 6; d.setTextColor(30, 30, 30)
      }

      // Datos de la compra (dos columnas con ajuste de línea)
      titulo('Datos de la compra')
      const reemb = !!s.es_reembolso
      const cuentaNom = cat.cuentas.find(c => c.codigo === s.cuenta_codigo)?.nombre
      const colL = [
        [reemb ? 'Beneficiario' : 'Proveedor', reemb ? `${txt(s.solicitante_nombre)} (reembolso directo)` : txt(prov?.nombre, 'Sin asignar')],
        ['Contacto', reemb ? '—' : txt(prov?.correo || prov?.telefono)],
        ['Entregar en', txt(sucNom[s.sucursal_id])],
        ['Solicitante', txt(s.solicitante_nombre)],
        ['Categoría', txt(catNom[s.categoria_id])],
        ['Tipo de compra', `${TIPOS_COMPRA[s.tipo_compra]?.l || '—'}${reemb ? ' · reembolso' : ''}`],
      ]
      const colR = [
        ['RUT', reemb ? '—' : txt(prov?.rut)],
        ['Cond. de pago', txt(s.condicion_pago)],
        ['Fecha de entrega', fFecha(s.fecha_entrega_comprometida)],
        ['Centro de costo', `${txt(s.centro_costo_codigo)} ${txt(cecoNom[s.centro_costo_codigo], '')}`.trim()],
        ['Cuenta contable', `${txt(s.cuenta_codigo)} ${txt(cuentaNom, '')}`.trim()],
        ['Prioridad', URG[s.urgencia]?.l || '—'],
      ]
      for (let i = 0; i < colL.length; i++) {
        const lv = d.splitTextToSize(colL[i][1], 58), rv = d.splitTextToSize(colR[i][1], 44)
        const h = Math.max(lv.length, rv.length) * 4.4 + 1.2
        need(h)
        d.setFontSize(9)
        d.setFont('helvetica', 'bold'); d.text(colL[i][0], M, y); d.text(colR[i][0], 112, y)
        d.setFont('helvetica', 'normal'); d.text(lv, M + 30, y); d.text(rv, 112 + 32, y)
        y += h
      }
      if (s.estado === 'Cerrada' && s.factura_folio) {
        need(6); d.setFont('helvetica', 'bold'); d.setFontSize(9); d.text('Documento', M, y); d.setFont('helvetica', 'normal')
        d.text(`${DOCS[s.documento_tipo] || 'Factura'} ${s.factura_folio}${s.fecha_pago_programada ? ` · pago programado viernes ${fFecha(s.fecha_pago_programada)}` : ''}`, M + 30, y); y += 5.6
      }
      if (s.activo_fijo_numero) { need(6); d.setFont('helvetica', 'bold'); d.setFontSize(9); d.text('Activo fijo', M, y); d.setFont('helvetica', 'normal'); d.text(`${s.activo_fijo_numero} · etiquetar el bien con este número`, M + 30, y); y += 5.6 }
      y += 3

      // Ítems
      titulo('Detalle de la compra')
      autoTable(d, {
        startY: y, head: [['#', 'Descripción', 'Cant.', 'Unidad', 'P. unit. neto', 'Subtotal']],
        body: items.map((x, i) => [i + 1, x.descripcion, fN(x.cantidad), x.unidad, fmt(x.precio_unit), fmt(x.subtotal || Number(x.cantidad) * Number(x.precio_unit))]),
        styles: { fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: [22, 33, 62] }, alternateRowStyles: { fillColor: [247, 248, 250] }, rowPageBreak: 'avoid',
        columnStyles: { 0: { cellWidth: 9 }, 2: { halign: 'right', cellWidth: 18 }, 3: { cellWidth: 18 }, 4: { halign: 'right', cellWidth: 30 }, 5: { halign: 'right', cellWidth: 30 } },
        margin: { left: M, right: M },
      })
      y = (d.lastAutoTable?.finalY ?? y + 10) + 5
      need(22)
      const tot = [['Neto', s.total_neto], ['IVA', s.iva_monto], ['Total', s.total]]
      tot.forEach(([l, v], i) => { d.setFont('helvetica', i === 2 ? 'bold' : 'normal'); d.setFontSize(i === 2 ? 11 : 9.5); d.text(l, 148, y); d.text(fmt(v), W - M, y, { align: 'right' }); y += i === 2 ? 7 : 5 })
      y += 2

      // Justificación
      if (s.justificacion) {
        titulo('Justificación operacional')
        const l = d.splitTextToSize(s.justificacion, W - 2 * M)
        need(l.length * 4.4 + 2); d.setFont('helvetica', 'normal'); d.setFontSize(9); d.text(l, M, y); y += l.length * 4.4 + 5
      }

      // Cotizaciones (Anexo A-1)
      const cotsPdf = adjs.filter(a => a.tipo === 'cotizacion')
      if (cotsPdf.length) {
        titulo(`Cotizaciones (${cotsPdf.length})`)
        const minC = Math.min(...cotsPdf.map(c => Number(c.monto_neto) || Infinity))
        autoTable(d, {
          startY: y, head: [['Proveedor', 'Monto neto', 'Observación']],
          body: cotsPdf.map(c => [txt(c.proveedor_nombre), fmt(c.monto_neto), [c.elegida ? 'ELEGIDA' : '', Number(c.monto_neto) === minC && cotsPdf.length > 1 ? 'más económica' : ''].filter(Boolean).join(' · ') || '—']),
          styles: { fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: [71, 84, 103] }, columnStyles: { 1: { halign: 'right', cellWidth: 34 }, 2: { cellWidth: 56 } }, rowPageBreak: 'avoid', margin: { left: M, right: M },
        })
        y = (d.lastAutoTable?.finalY ?? y + 10) + 5
        if (s.justificacion_eleccion) { const l = d.splitTextToSize(`Justificación de la elección: ${s.justificacion_eleccion}`, W - 2 * M); need(l.length * 4.4 + 2); d.setFont('helvetica', 'italic'); d.setFontSize(8.5); d.text(l, M, y); y += l.length * 4.4 + 4 }
      }

      // Autorizaciones y trazabilidad (control interno)
      titulo('Autorizaciones y trazabilidad')
      const filas = [['Solicitud creada', txt(s.solicitante_nombre), fHora(s.created_at), '']]
      evs.forEach(e => {
        const mod = e.modalidad && e.modalidad !== 'titular' ? ` (${MODALIDAD_TXT[e.modalidad] || e.modalidad})` : ''
        const etapa = e.accion === 'aprobar' ? `Autorización · firma ${e.nivel} · ${regla(e.nivel)?.nombre || ''}${mod}`
          : e.accion === 'rechazar' ? `Rechazo · firma ${e.nivel}${mod}`
          : e.accion === 'emitir_oc' ? (interna ? 'Compra registrada · orden interna' : 'Orden de compra emitida')
          : `${accionTxt(e)}${mod}`
        filas.push([etapa, txt(e.usuario_nombre), fHora(e.created_at), txt(e.comentario, '')])
      })
      autoTable(d, {
        startY: y, head: [['Etapa', 'Responsable', 'Fecha', 'Detalle']], body: filas,
        styles: { fontSize: 8.5, cellPadding: 1.8, overflow: 'linebreak' }, headStyles: { fillColor: [71, 84, 103] },
        columnStyles: { 0: { cellWidth: 50 }, 1: { cellWidth: 34 }, 2: { cellWidth: 32 } }, rowPageBreak: 'avoid', margin: { left: M, right: M },
      })
      y = (d.lastAutoTable?.finalY ?? y + 10) + 7

      // Firmas (uso físico: archivo y recepción): cada firma por separado, con nombre y fecha
      need(32)
      const caja = (x, w, t, n, f) => { d.setDrawColor(150, 158, 170); d.setLineWidth(0.25); d.line(x, y + 11, x + w, y + 11); d.setFont('helvetica', 'bold'); d.setFontSize(8.5); d.setTextColor(30, 30, 30); d.text(t, x, y + 16); d.setFont('helvetica', 'normal'); d.setTextColor(90, 98, 112); if (n) d.text(d.splitTextToSize(String(n), w)[0], x, y + 20.5); if (f) d.text(String(f), x, y + 24.5) }
      const envio = evsCiclo.find(e => e.accion === 'enviar')
      const recep = evs.filter(e => e.accion === 'recibir').slice(-1)[0]
      const cajas = [['Solicita', s.solicitante_nombre, fFecha(envio?.created_at || s.created_at)]]
      firmasCiclo.forEach(e => cajas.push([`Autoriza · firma ${e.nivel}`, `${e.usuario_nombre}${e.modalidad === 'reemplazo' ? ' (reemplazo)' : e.modalidad === 'suplente' ? ' (suplente)' : ''}`, fFecha(e.created_at)]))
      if (!firmasCiclo.length) cajas.push(['Registra la compra', s.oc_emitida_por || 'Administración y Finanzas', s.oc_emitida_at ? fFecha(s.oc_emitida_at) : ''])
      cajas.push(['Recibe conforme', recep ? `${recep.usuario_nombre}${recep.modalidad === 'reemplazo' ? ' (reemplazo)' : ''}` : 'Nombre, firma y fecha', recep ? fFecha(recep.created_at) : ''])
      const gw = (W - 2 * M - 6 * (cajas.length - 1)) / cajas.length
      cajas.forEach((c, i) => caja(M + i * (gw + 6), gw, c[0], c[1], c[2]))
      y += 31

      // Nota legal (cabe hasta el pie de página)
      if (y + 12 > 287) { d.addPage(); y = 18 }
      d.setFont('helvetica', 'normal'); d.setFontSize(8); d.setTextColor(90, 98, 112)
      const nota = interna
        ? `Documento de uso interno que respalda la compra registrada según el Manual de Compras Internas PR-AF-002; no se envía al proveedor ni reemplaza la factura. La factura debe emitirse a nombre de Outlet de Puertas SpA e indicar el N° ${folio}; sobre $20.000 no se acepta boleta. Pago según calendario de Administración y Finanzas (viernes).`
        : `La factura debe emitirse a nombre de Outlet de Puertas SpA e indicar el N° ${folio}. Sobre $20.000 no se acepta boleta. Pago según calendario de Administración y Finanzas (viernes). Emitida por ${txt(s.oc_emitida_por)} según el Manual de Compras Internas PR-AF-002.`
      d.text(d.splitTextToSize(nota, W - 2 * M), M, y)

      // Pie de página con paginación
      const n = d.getNumberOfPages()
      for (let i = 1; i <= n; i++) { d.setPage(i); d.setFont('helvetica', 'normal'); d.setFontSize(7.5); d.setTextColor(140, 148, 160); d.text(`Outlet de Puertas SpA · ${folio} · ${s.id}`, M, 290); d.text(`Página ${i} de ${n}`, W - M, 290, { align: 'right' }) }
      d.save(`Orden_de_Compra_${folio}.pdf`)
      toast.success(`Orden de compra ${folio} generada`)
    } catch (e) {
      console.error('Error generando la orden de compra', e)
      toast.error(`No se pudo generar el PDF: ${errMsg(e)}`)
    } finally { setGenerando(false) }
  }

  const ev = evs.find(e => e.accion === 'rechazar' && s.estado === 'Rechazada')
  const edadDias = diasEntre(s.created_at, new Date().toISOString())

  return <div style={{ ...st.card, position: 'sticky', top: 66, maxHeight: 'calc(100vh - 86px)', overflowY: 'auto' }}>
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <b style={{ fontFamily: 'ui-monospace,monospace' }}>{s.id}</b><Estado e={s.estado} l={etiquetaDe(s)} />
          <span style={{ fontSize: 11, fontWeight: 700, color: s.tipo_compra === 'urgente' ? ROJO : NAVY, background: s.tipo_compra === 'urgente' ? '#FEF3F2' : '#E8EBF3', padding: '2px 8px', borderRadius: 999 }}>{TIPOS_COMPRA[s.tipo_compra]?.l}{s.es_reembolso ? ' · reembolso' : ''}</span>
          {s.oc_numero && <b style={{ fontFamily: 'ui-monospace,monospace', color: C2 }}>{s.oc_numero}</b>}
          {s.urgencia !== 'normal' && <span style={{ fontSize: 11, fontWeight: 700, color: URG[s.urgencia]?.c }}>● {URG[s.urgencia]?.l}</span>}
        </div>
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 4 }}>{s.titulo}</div>
      </div>
      <button onClick={onClose} style={{ border: 'none', background: 'none', fontSize: 18, cursor: 'pointer', color: '#6E6E73' }}>×</button>
    </div>

    <AvisoTurno s={s} cu={cu} puedeReemplazar={puedeReemplazar} reemplazoRecepcion={s.estado === 'OC emitida' && !esMia && receptor} />
    <EtapasBar s={s} cat={cat} ev={{ evs, evsCiclo, firmasCiclo }} />

    <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto 1fr', gap: '4px 10px', fontSize: 12, marginTop: 10 }}>
      <span style={{ color: '#6E6E73' }}>Solicitante</span><span>{s.solicitante_nombre}</span>
      <span style={{ color: '#6E6E73' }}>Creada</span><span>{fFecha(s.created_at)} ({edadDias} d)</span>
      <span style={{ color: '#6E6E73' }}>Categoría</span><span>{catNom[s.categoria_id]}</span>
      <span style={{ color: '#6E6E73' }}>Cuenta</span><span>{s.cuenta_codigo || '—'}</span>
      <span style={{ color: '#6E6E73' }}>Sucursal</span><span>{sucNom[s.sucursal_id]}</span>
      <span style={{ color: '#6E6E73' }}>C. costo</span><span>{s.centro_costo_codigo} {cecoNom[s.centro_costo_codigo] || ''}</span>
      <span style={{ color: '#6E6E73' }}>Requerida</span><span>{fFecha(s.fecha_requerida)}</span>
      <span style={{ color: '#6E6E73' }}>Firmas</span><span>{s.nivel_requerido ? `${s.nivel_aprobado} de ${s.nivel_requerido}` : s.estado === 'Borrador' ? 'Se definen al enviar' : 'No requiere'}</span>
      <span style={{ color: '#6E6E73' }}>Tramo</span><span style={{ gridColumn: 'span 3' }}>{tramo ? `${fmt(s.total_neto)} neto · ${tramo.cotizaciones} cotización(es) · ${tramo.genera_oc ? 'OC formal' : 'orden interna (CA)'}` : '—'}</span>
      {s.motivo_urgencia && <><span style={{ color: ROJO }}>Urgencia</span><span style={{ gridColumn: 'span 3', color: ROJO }}>{s.motivo_urgencia}</span></>}
      <span style={{ color: '#6E6E73' }}>Proveedor</span><span style={{ gridColumn: 'span 3' }}>{provNom[s.proveedor_id] || (s.proveedor_sugerido ? `Sugerido: ${s.proveedor_sugerido}` : '—')}</span>
      {s.justificacion && <><span style={{ color: '#6E6E73' }}>Justificación</span><span style={{ gridColumn: 'span 3' }}>{s.justificacion}</span></>}
      {s.justificacion_eleccion && s.estado !== 'Borrador' && <><span style={{ color: '#6E6E73' }}>Elección</span><span style={{ gridColumn: 'span 3' }}>{s.justificacion_eleccion}</span></>}
      {s.activo_fijo_numero && <><span style={{ color: '#6E6E73' }}>Activo fijo</span><span style={{ gridColumn: 'span 3' }}><b style={{ fontFamily: 'ui-monospace,monospace', color: NAVY }}>{s.activo_fijo_numero}</b> · etiquetar el bien con este número</span></>}
      {s.fecha_pago_programada && !(pago && (pago.movimiento_id || pago.conciliado_at)) && <><span style={{ color: '#6E6E73' }}>Pago</span><span style={{ gridColumn: 'span 3' }}>Programado viernes <b>{fFecha(s.fecha_pago_programada)}</b></span></>}
      {s.recepcion_fecha && <><span style={{ color: '#6E6E73' }}>Recepción</span><span style={{ gridColumn: 'span 3' }}>{fFecha(s.recepcion_fecha)} · {s.recepcion_por} · {s.recepcion_conforme ? 'Conforme' : `Con obs.: ${s.recepcion_obs}`}</span></>}
      {s.factura_folio && <><span style={{ color: '#6E6E73' }}>Documento</span><span style={{ gridColumn: 'span 3' }}>{DOCS[s.documento_tipo] || 'Factura'} {s.factura_folio}{s.libro_compras_id ? ' (libro de compras)' : ' (folio manual)'}
        {pago && <> · total {fmt(pago.monto_total)} · {pago.movimiento_id || pago.conciliado_at ? <b style={{ color: '#1E7A44' }}>Pagada{pago.conciliado_at ? ` (conciliada ${fFecha(pago.conciliado_at)})` : ''}</b> : <b style={{ color: pago.fecha_vencimiento && pago.fecha_vencimiento < hoy() ? '#B42318' : '#B25E09' }}>Por pagar{pago.fecha_vencimiento ? ` · vence ${fFecha(pago.fecha_vencimiento)}` : ''}</b>}</>}
      </span></>}
    </div>

    {ev && <div style={{ marginTop: 10, padding: 8, background: '#FEF3F2', borderRadius: 6, fontSize: 12, color: '#912018' }}>Rechazada por {ev.usuario_nombre}: {ev.comentario}</div>}

    <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 12, fontSize: 12 }}>
      <thead><tr style={{ color: '#6E6E73', borderBottom: '1px solid #E5E7EB', textAlign: 'left' }}>
        <th style={{ padding: '4px 2px', fontWeight: 600 }}>Ítem</th><th style={{ padding: '4px 2px', textAlign: 'right', fontWeight: 600 }}>Cant.</th>
        <th style={{ padding: '4px 2px', textAlign: 'right', fontWeight: 600 }}>$ unit.</th><th style={{ padding: '4px 2px', textAlign: 'right', fontWeight: 600 }}>Subtotal</th>
        {s.recepcion_fecha && <th style={{ padding: '4px 2px', textAlign: 'right', fontWeight: 600 }}>Recib.</th>}
      </tr></thead>
      <tbody>{items.map(x => <tr key={x.id} style={{ borderBottom: '1px solid #F2F4F7' }}>
        <td style={{ padding: '4px 2px' }}>{x.descripcion}</td>
        <td style={{ padding: '4px 2px', textAlign: 'right' }}>{fN(x.cantidad)} {x.unidad}</td>
        <td style={{ padding: '4px 2px', textAlign: 'right' }}>{fmt(x.precio_unit)}</td>
        <td style={{ padding: '4px 2px', textAlign: 'right' }}>{fmt(x.subtotal || x.cantidad * x.precio_unit)}</td>
        {s.recepcion_fecha && <td style={{ padding: '4px 2px', textAlign: 'right', color: Number(x.cantidad_recibida) < Number(x.cantidad) ? '#B54708' : undefined }}>{x.cantidad_recibida == null ? '—' : fN(x.cantidad_recibida)}</td>}
      </tr>)}</tbody>
      <tfoot><tr><td colSpan={3} style={{ padding: '6px 2px', textAlign: 'right', color: '#6E6E73' }}>Neto · IVA · Total</td>
        <td colSpan={s.recepcion_fecha ? 2 : 1} style={{ padding: '6px 2px', textAlign: 'right', fontWeight: 700 }}>{fmt(s.total_neto)} · {fmt(s.iva_monto)} · {fmt(s.total)}</td></tr></tfoot>
    </table>

    {/* ── Requisitos del manual para enviar (borrador) ── */}
    {s.estado === 'Borrador' && (cotReq > 0 || s.tipo_compra === 'servicio_recurrente' || s.tipo_compra === 'urgente') && <div style={{ marginTop: 12, border: `1px solid ${BORDE}`, borderRadius: 8, padding: '10px 12px', display: 'grid', gap: 6 }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.6 }}>Antes de enviar</div>
      {cotReq > 0 && <div style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 8 }}>
        <b style={{ color: cots.length >= cotReq ? VERDE : AMBAR, fontFamily: 'ui-monospace,monospace' }}>{cots.length}/{cotReq}</b> cotizaciones adjuntas con proveedor y monto
        {cots.length >= 2 && !elegida && <span style={{ color: AMBAR }}>· marca la elegida</span>}
      </div>}
      {s.tipo_compra === 'urgente' && <div style={{ fontSize: 12.5, color: SLATE }}>Urgente: la cotización de referencia ({tramo?.cotizaciones || 0}) se adjunta después de comprar, antes del cierre.</div>}
      {s.tipo_compra === 'servicio_recurrente' && <div style={{ fontSize: 12.5, color: adjs.some(a => a.tipo === 'contrato') ? VERDE : AMBAR }}>{adjs.some(a => a.tipo === 'contrato') ? 'Contrato adjunto' : 'Falta adjuntar el contrato del servicio (se exige antes de autorizar la compra)'}</div>}
      {faltaJust && <div style={{ display: 'grid', gap: 6 }}>
        <div style={{ fontSize: 12.5, color: AMBAR }}>La cotización elegida no es la más económica ({fmt(minCot)}). Justifica la elección: plazo, calidad, posventa o cercanía.</div>
        <textarea style={{ ...st.input, minHeight: 44 }} value={justElec} onChange={e => setJustElec(e.target.value)} />
        <div><Btn small kind="sec" onClick={guardarJust}>Guardar justificación</Btn></div>
      </div>}
    </div>}
    {fracc && esGestorOAprob && !['Cerrada', 'Anulada'].includes(s.estado) && <div style={{ marginTop: 10, padding: '8px 10px', background: '#FEF3C7', borderRadius: 6, fontSize: 12, color: '#92400E' }}>
      <b>Posible fraccionamiento:</b> con {fracc.rel.map(x => x.id).join(', ')} (misma área y categoría, 30 días) suman {fmt(fracc.suma)}, que corresponde al tramo "{fracc.tSuma.etiqueta}". Revisa antes de aprobar (manual 4.6).
    </div>}

    {/* ── Acciones según estado y atribuciones ── */}
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12 }}>
      {s.estado === 'Borrador' && (esMia || gestor) && <>
        <Btn kind="sec" onClick={onEditar}>Editar</Btn>
        <Btn disabled={busy} onClick={() => rpc('fn_cop_enviar', { p_id: s.id }, 'Enviada a autorización')}>Enviar a autorización</Btn>
      </>}
      {puedeFirmar && <>
        <Btn kind="ok" disabled={busy} onClick={() => rpc('fn_cop_aprobar', { p_id: s.id, p_aprobar: true, p_comentario: txt || null }, 'Firma registrada')}>Autorizar · firma {s.nivel_aprobado + 1} de {s.nivel_requerido}</Btn>
        <Btn kind="bad" disabled={busy} onClick={() => setAccion('rechazar')}>Rechazar</Btn>
      </>}
      {puedeReemplazar && <Btn kind="sec" disabled={busy} onClick={() => { setAccion('reemplazo'); setMotivo('') }}>Firmar en reemplazo</Btn>}
      {s.estado === 'Rechazada' && (esMia || gestor) && <Btn kind="sec" disabled={busy} onClick={() => rpc('fn_cop_reabrir', { p_id: s.id }, 'Reabierta como borrador')}>Corregir y reenviar</Btn>}
      {s.estado === 'Aprobada' && gestor && !s.es_reembolso && <Btn onClick={() => setAccion('emitir')}>{tramo?.genera_oc ? 'Emitir OC' : 'Registrar compra'}</Btn>}
      {s.estado === 'Aprobada' && gestor && s.es_reembolso && <Btn onClick={() => { setAccion('cerrar'); setTipoDoc('boleta'); setFacts([]) }}>Cerrar reembolso</Btn>}
      {s.oc_numero && <Btn kind="sec" disabled={generando} onClick={pdfOC}>{generando ? 'Generando PDF…' : esCA(s) ? 'PDF orden interna' : 'PDF orden de compra'}</Btn>}
      {s.estado === 'OC emitida' && esMia && <Btn kind="ok" onClick={() => { setAccion('recibir'); setMotivo('') }}>Confirmar recepción</Btn>}
      {s.estado === 'OC emitida' && !esMia && receptor && <Btn kind="sec" onClick={() => { setAccion('recibir'); setMotivo('') }}>Registrar en reemplazo</Btn>}
      {['Recibida', 'Recibida con obs.'].includes(s.estado) && gestor && <Btn onClick={() => { setAccion('cerrar'); setTipoDoc('factura'); buscarFacturas() }}>Cerrar con factura</Btn>}
      {!['Cerrada', 'Anulada'].includes(s.estado) && (gestor || (esMia && ['Borrador', 'Pend. aprobación', 'Rechazada', 'Aprobada'].includes(s.estado))) &&
        <Btn kind="bad" onClick={() => setAccion('anular')}>Anular</Btn>}
    </div>
    {puedeFirmar && !accion && <input style={{ ...st.input, marginTop: 6 }} placeholder="Comentario de la firma (opcional)" value={txt} onChange={e => setTxt(e.target.value)} />}

    {accion === 'rechazar' && <Caja titulo="Motivo del rechazo" onCancel={() => setAccion(null)}>
      <textarea style={{ ...st.input, minHeight: 50 }} value={txt} onChange={e => setTxt(e.target.value)} placeholder="El solicitante lo verá y podrá corregir" />
      <Btn kind="bad" disabled={busy || !txt.trim()} onClick={() => rpc('fn_cop_aprobar', { p_id: s.id, p_aprobar: false, p_comentario: txt }, 'Rechazada')}>Confirmar rechazo</Btn>
    </Caja>}

    {accion === 'reemplazo' && <Caja titulo={`Firmar en reemplazo · firma ${s.nivel_aprobado + 1} de ${s.nivel_requerido}`} onCancel={() => setAccion(null)}>
      <div style={{ fontSize: 12, color: SLATE }}>Esta firma le corresponde a <b style={{ color: INK }}>{leTocaA(s) || 'otra persona'}</b>. Firmar en su reemplazo queda marcado en la bitácora y en el PDF, con el motivo.</div>
      <textarea style={{ ...st.input, minHeight: 50 }} value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Motivo del reemplazo (obligatorio). Ej: vacaciones, licencia, urgencia operativa" />
      <div style={{ display: 'flex', gap: 6 }}>
        <Btn kind="ok" disabled={busy || !motivo.trim()} onClick={() => rpc('fn_cop_aprobar', { p_id: s.id, p_aprobar: true, p_comentario: motivo.trim(), p_reemplazo: true }, 'Firma en reemplazo registrada')}>Autorizar en reemplazo</Btn>
        <Btn kind="bad" disabled={busy || !motivo.trim()} onClick={() => rpc('fn_cop_aprobar', { p_id: s.id, p_aprobar: false, p_comentario: motivo.trim(), p_reemplazo: true }, 'Rechazada')}>Rechazar en reemplazo</Btn>
      </div>
    </Caja>}

    {accion === 'anular' && <Caja titulo="Motivo de anulación" onCancel={() => setAccion(null)}>
      <textarea style={{ ...st.input, minHeight: 50 }} value={txt} onChange={e => setTxt(e.target.value)} />
      {s.oc_numero && <div style={{ fontSize: 11, color: '#B25E09' }}>La OC {s.oc_numero} ya fue emitida: avisa al proveedor.</div>}
      <Btn kind="bad" disabled={busy || !txt.trim()} onClick={() => rpc('fn_cop_anular', { p_id: s.id, p_motivo: txt }, 'Anulada')}>Confirmar anulación</Btn>
    </Caja>}

    {accion === 'emitir' && <Caja titulo={tramoFinal?.genera_oc ? 'Emitir orden de compra' : 'Registrar la compra con el proveedor'} onCancel={() => setAccion(null)}>
      <div style={{ fontSize: 11.5, color: SLATE }}>{tramoFinal?.genera_oc ? 'Sobre $300.000: OC formal con detalle de ítem, cantidad, precio, plazo y forma de pago (manual 4.2).' : 'Hasta $300.000 no se emite OC formal: se registra la compra con orden interna (CA) y se paga contra factura.'}{s.tipo_compra !== 'urgente' && cotReq > 0 ? ` Cotizaciones: ${cots.length}/${tramoFinal?.cotizaciones || cotReq}.` : ''}{s.tipo_compra === 'servicio_recurrente' ? ' Requiere contrato adjunto.' : ''}</div>
      <input style={st.input} placeholder="Buscar proveedor por nombre o RUT" value={oc.q} onChange={e => setOc(p => ({ ...p, q: e.target.value }))} />
      <select style={st.input} size={6} value={oc.proveedor_id} onChange={e => setOc(p => ({ ...p, proveedor_id: e.target.value }))}>
        {provFil.map(p => <option key={p.id} value={p.id}>{p.nombre}{p.rut ? ` · ${p.rut}` : ''}</option>)}
      </select>
      {s.proveedor_sugerido && <div style={{ fontSize: 11, color: '#6E6E73' }}>Sugerido por el solicitante: {s.proveedor_sugerido}</div>}
      {!provNuevo ? <div><Btn small kind="sec" onClick={() => setProvNuevo(true)}>+ Proveedor que no está en la lista</Btn></div>
        : <NuevoProveedor cat={cat} sugerido={oc.q || s.proveedor_sugerido || ''} onCancel={() => setProvNuevo(false)}
            onCreated={async (id, existente) => { setProvNuevo(false); await onChanged(); setOc(p => ({ ...p, proveedor_id: id, q: '' })); setMsg({ t: existente ? 'Ese RUT ya existía: quedó seleccionado.' : 'Proveedor creado y seleccionado.' }) }} />}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Campo label="Condición de pago"><input style={st.input} value={oc.condicion} placeholder={cat.proveedores.find(p => p.id === oc.proveedor_id)?.condicion_pago || 'Ej: 30 días'} onChange={e => setOc(p => ({ ...p, condicion: e.target.value }))} /></Campo>
        <Campo label="Fecha de entrega"><input type="date" style={st.input} value={oc.fecha} onChange={e => setOc(p => ({ ...p, fecha: e.target.value }))} /></Campo>
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, marginTop: 4 }}>Precio cotizado final (neto)</div>
      {items.map(x => <div key={x.id} style={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: 6, alignItems: 'center', fontSize: 12 }}>
        <span>{x.descripcion} · {fN(x.cantidad)} {x.unidad}</span>
        <input type="number" min="0" style={st.input} value={precios[x.id] ?? x.precio_unit} onChange={e => setPrecios(p => ({ ...p, [x.id]: e.target.value }))} />
      </div>)}
      <div style={{ fontSize: 12 }}>Neto final: <b>{fmt(netoFinal)}</b>{netoFinal > Number(s.total_neto) && <span style={{ color: '#B25E09' }}> (+{fmt(netoFinal - s.total_neto)} vs lo autorizado; si exige otra firma, vuelve a autorización)</span>}</div>
      <textarea style={{ ...st.input, minHeight: 40 }} placeholder="Notas para el proveedor (opcional)" value={oc.notas} onChange={e => setOc(p => ({ ...p, notas: e.target.value }))} />
      <Btn disabled={busy || !oc.proveedor_id} onClick={() => rpc('fn_cop_emitir_oc', {
        p_id: s.id, p_proveedor_id: oc.proveedor_id, p_condicion: oc.condicion || cat.proveedores.find(p => p.id === oc.proveedor_id)?.condicion_pago || null,
        p_fecha_entrega: oc.fecha || null, p_notas: oc.notas || null,
        p_items: Object.keys(precios).length ? items.map(x => ({ id: x.id, precio_unit: Number(precios[x.id] ?? x.precio_unit) || 0 })) : null,
      }, tramoFinal?.genera_oc ? 'OC emitida' : 'Compra registrada')}>{tramoFinal?.genera_oc ? 'Emitir OC' : 'Registrar compra'}</Btn>
    </Caja>}

    {accion === 'recibir' && <Caja titulo={`${s.tipo === 'servicio' ? 'Recepción del servicio' : 'Recepción de bienes'}${esMia ? '' : ` · en reemplazo de ${s.solicitante_nombre}`}`} onCancel={() => setAccion(null)}>
      {!esMia && <>
        <div style={{ fontSize: 12, color: SLATE }}>La recepción la confirma quien pidió. Registrarla en su reemplazo queda marcado en la bitácora, con el motivo, y se le avisa.</div>
        <textarea style={{ ...st.input, minHeight: 44 }} value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Motivo del reemplazo (obligatorio). Ej: recepción en bodega central, licencia" />
      </>}
      {items.map(x => <div key={x.id} style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 6, alignItems: 'center', fontSize: 12 }}>
        <span>{x.descripcion} · pedido {fN(x.cantidad)} {x.unidad}</span>
        <input type="number" min="0" style={st.input} value={recib[x.id] ?? x.cantidad} onChange={e => setRecib(p => ({ ...p, [x.id]: e.target.value }))} />
      </div>)}
      <textarea style={{ ...st.input, minHeight: 44 }} placeholder="Observaciones (obligatorio si no está conforme)" value={txt} onChange={e => setTxt(e.target.value)} />
      <div style={{ display: 'flex', gap: 6 }}>
        <Btn kind="ok" disabled={busy || (!esMia && !motivo.trim())} onClick={() => rpc('fn_cop_recibir', { p_id: s.id, p_conforme: true, p_obs: txt || null, p_items: items.map(x => ({ id: x.id, cantidad_recibida: Number(recib[x.id] ?? x.cantidad) })), ...(esMia ? {} : { p_reemplazo: true, p_motivo: motivo.trim() }) }, 'Recepción conforme registrada')}>Conforme</Btn>
        <Btn kind="bad" disabled={busy || !txt.trim() || (!esMia && !motivo.trim())} onClick={() => rpc('fn_cop_recibir', { p_id: s.id, p_conforme: false, p_obs: txt, p_items: items.map(x => ({ id: x.id, cantidad_recibida: Number(recib[x.id] ?? x.cantidad) })), ...(esMia ? {} : { p_reemplazo: true, p_motivo: motivo.trim() }) }, 'Recepción con observaciones registrada')}>Con observaciones</Btn>
      </div>
    </Caja>}

    {accion === 'cerrar' && <Caja titulo={s.es_reembolso ? 'Cerrar reembolso contra documento' : 'Asociar factura y cerrar'} onCancel={() => setAccion(null)}>
      <div style={{ fontSize: 11, color: '#6E6E73' }}>{s.es_reembolso ? 'Registra la factura o boleta de la compra que hizo el solicitante; se le reembolsa en el próximo viernes de pago.' : <>Facturas de los últimos 150 días de {prov?.nombre || 'este proveedor'} en el libro de compras (BSALE/SII).</>} Neto: <b>{fmt(s.total_neto)}</b>. {tramo?.orden > 1 ? 'Sobre $20.000 la factura es obligatoria (no boleta).' : 'Bajo $20.000 se acepta boleta si el proveedor no emite factura.'}</div>
      {facts === 'cargando' ? <div style={{ fontSize: 12 }}>Buscando…</div> :
        <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid #E5E7EB', borderRadius: 6 }}>
          {(facts || []).length === 0 && <div style={{ padding: 8, fontSize: 12, color: '#6E6E73' }}>Sin facturas del proveedor en el libro. Usa el folio manual.</div>}
          {(facts || []).map(fc => {
            const dif = Number(fc.monto_neto) - Number(s.total_neto)
            return <label key={fc.id} style={{ display: 'grid', gridTemplateColumns: '18px 1fr auto', gap: 6, padding: '5px 8px', fontSize: 12, borderBottom: '1px solid #F2F4F7', cursor: 'pointer', background: factSel === fc.id ? '#E8EBF3' : undefined }}>
              <input type="radio" checked={factSel === fc.id} onChange={() => setFactSel(fc.id)} />
              <span>Folio {fc.folio} · {fFecha(fc.fecha_emision)} · {fc.razon_social}</span>
              <span style={{ textAlign: 'right' }}>{fmt(fc.monto_neto)} {dif !== 0 && <span style={{ color: Math.abs(dif) > 1000 ? '#B25E09' : '#6E6E73' }}>({dif > 0 ? '+' : ''}{fmt(dif)})</span>}</span>
            </label>
          })}
        </div>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 170px', gap: 6 }}>
        <input style={st.input} placeholder="…o folio manual (si aún no está en el libro)" value={folio} onChange={e => { setFolio(e.target.value); if (e.target.value) setFactSel(null) }} />
        <select style={st.input} value={tipoDoc} disabled={!!factSel} onChange={e => setTipoDoc(e.target.value)}>{Object.entries(DOCS).filter(([k]) => !(k === 'boleta' && tramo?.orden > 1) && !(k === 'boleta_honorarios' && s.tipo !== 'servicio')).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </div>
      {s.tipo_compra === 'urgente' && !cots.length && <div style={{ fontSize: 11.5, color: ROJO }}>Compra urgente: adjunta abajo la cotización de referencia posterior antes de cerrar.</div>}
      <Btn disabled={busy || (!factSel && !folio.trim())} onClick={() => rpc('fn_cop_cerrar', { p_id: s.id, p_libro_compras_id: factSel, p_factura_folio: factSel ? null : folio.trim(), p_comentario: null, p_tipo_doc: factSel ? null : tipoDoc }, s.es_reembolso ? 'Reembolso cerrado' : 'Cerrada')}>{s.es_reembolso ? 'Cerrar reembolso' : 'Cerrar'}</Btn>
    </Caja>}

    {msg && <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600, color: msg.bad ? '#B42318' : '#1E7A44' }}>{msg.t}</div>}

    <Adjuntos s={s} cu={cu} gestor={gestor} onLista={setAdjs} sugerido={accion === 'recibir' ? (s.tipo === 'servicio' ? 'acta' : 'guia') : accion === 'cerrar' ? (s.tipo_compra === 'urgente' && !cots.length ? 'cotizacion' : 'factura') : s.estado === 'Borrador' ? (s.tipo_compra === 'servicio_recurrente' && !adjs.some(a => a.tipo === 'contrato') ? 'contrato' : 'cotizacion') : 'otro'} />

    <div style={{ marginTop: 16, fontSize: 12, fontWeight: 700, color: '#344054' }}>Bitácora</div>
    <div style={{ marginTop: 6, borderLeft: `2px solid ${C1}33`, paddingLeft: 10 }}>
      <div style={{ fontSize: 12, marginBottom: 6 }}><span style={{ color: '#6E6E73' }}>{fFechaHora(s.created_at)}</span> · {s.solicitante_nombre} creó la solicitud</div>
      {evs.map(e => <div key={e.id} style={{ fontSize: 12, marginBottom: 6 }}>
        <span style={{ color: '#6E6E73' }}>{fFechaHora(e.created_at)}</span> · <b>{e.usuario_nombre}</b> {accionTxt(e)}
        {['aprobar', 'rechazar'].includes(e.accion) && e.nivel ? ` · firma ${e.nivel}${regla(e.nivel)?.nombre ? ` (${regla(e.nivel).nombre})` : ''}` : ''}
        {e.modalidad && e.modalidad !== 'titular' && <b style={{ color: AMBAR }}> · {MODALIDAD_TXT[e.modalidad] || e.modalidad}</b>} → <Estado e={e.estado_hasta} l={estadoCorto(e.estado_hasta, esCA(s))} />
        {e.comentario && <div style={{ color: '#475467', marginTop: 2 }}>{e.comentario}</div>}
      </div>)}
    </div>
  </div>
}


/* Aviso de turno: a quién le toca, qué acción y desde cuándo (lo calcula la BD en cop_turno) */
function AvisoTurno({ s, cu, puedeReemplazar, reemplazoRecepcion }) {
  if (!s.cop_turno) return null
  const t = turno(s)
  const caja = (c, bg) => ({ marginTop: 10, padding: '9px 12px', borderRadius: 6, background: bg, borderLeft: `4px solid ${c}`, fontSize: 12.5, color: INK, display: 'grid', gap: 3 })
  if (t.paso === 'fin') {
    if (s.estado === 'Cerrada') return <div style={caja(VERDE, '#ECFDF3')}><div><b style={{ color: VERDE }}>Cerrada: lista.</b>{s.fecha_pago_programada ? ` Pago programado el viernes ${fFecha(s.fecha_pago_programada)}.` : ''}</div></div>
    if (s.estado === 'Anulada') return <div style={caja('#98A2B3', '#F9FAFB')}><div><b style={{ color: '#475467' }}>Anulada.</b> No sigue el flujo.</div></div>
    return null
  }
  const mio = esMiTurno(s, cu.id)
  const d = t.dias
  const col = d > 7 ? ROJO : d > 2 ? AMBAR : NAVY
  const bg = d > 7 ? '#FEF3F2' : d > 2 ? '#FEF3C7' : '#E8EBF3'
  return <div style={caja(col, bg)}>
    <div><b style={{ color: col }}>{mio ? 'Te toca a ti' : `Le toca a ${leTocaA(s) || 'nadie asignado'}`}</b> · {t.accion}</div>
    <div style={{ fontSize: 11.5, color: SLATE }}>Esperando desde el {fDia(t.desde)}{d != null ? ` (${d === 0 ? 'hoy' : `${d} ${d === 1 ? 'día' : 'días'}`})` : ''}</div>
    {!mio && puedeReemplazar && <div style={{ fontSize: 11.5, color: SLATE }}>Puedes firmar en su reemplazo, indicando el motivo.</div>}
    {!mio && reemplazoRecepcion && <div style={{ fontSize: 11.5, color: SLATE }}>Puedes registrarla en su reemplazo, indicando el motivo.</div>}
    {t.paso === 'autorizacion' && !(t.responsables || []).length && <div style={{ fontSize: 11.5, color: ROJO, fontWeight: 700 }}>No hay quién pueda dar esta firma: revisa titulares y suplentes en Configuración.</div>}
  </div>
}

/* ═══ ETAPAS: cuáles aplican a cada solicitud (las firmas dependen del monto) y en cuál va ═══ */
// "Juan Pablo Reyes" → "Juan Pablo R." · "Claudia Anabalon" → "Claudia A."
const nombreCorto = n => { const t = String(n || '').trim().split(/\s+/).filter(Boolean); if (!t.length) return ''; if (t.length === 1) return t[0]
  return t.length >= 3 ? `${t[0]} ${t[1]} ${t[2][0]}.` : `${t[0]} ${t[1][0]}.` }
const nombresCortos = arr => (arr || []).map(nombreCorto).filter(Boolean).join(' o ')
const nivelPorMonto = (neto, reglas) => Math.max(0, ...(reglas || []).filter(r => r.activo !== false && Number(neto || 0) > Number(r.monto_desde)).map(r => r.nivel))
const isoStgo = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d))
const diaCorto = d => d ? fFecha(isoStgo(d)).slice(0, 5) : ''                      // dd-mm, hora de Chile
const MOD_CORTO = { reemplazo: 'reemplazo', suplente: 'suplente' }
const DIA_SEM = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
const diaSem = f => f ? `${DIA_SEM[new Date(String(f).slice(0, 10) + 'T12:00:00').getDay()]} ${fFecha(f).slice(0, 5)}` : ''
// st: ok · actual · rechazada · pendiente · na (no aplica) · anulada
function etapasDe(s, cat, ev = {}) {
  const est = s.estado, t = turno(s), an = est === 'Anulada', reemb = !!s.es_reembolso
  const { evs = [], evsCiclo = [], firmasCiclo = [] } = ev
  const ult = acc => [...evs].reverse().find(e => e.accion === acc)
  const nivelReq = est === 'Borrador' ? nivelPorMonto(s.total_neto, cat?.reglas) : Number(s.nivel_requerido || 0)
  const aprob = Number(s.nivel_aprobado || 0)
  const postAut = ['Aprobada', 'OC emitida', 'Recibida', 'Recibida con obs.', 'Cerrada'].includes(est)
  const resp = nombresCortos((t.responsables || []).map(r => r.nombre))
  const espera = t.dias == null ? 'en curso' : t.dias === 0 ? 'desde hoy' : `${t.dias} ${t.dias === 1 ? 'día' : 'días'} esperando`
  const gest = nombresCortos(cat?.firmantes?.gestores) || 'Finanzas'
  const sol = nombreCorto(s.solicitante_nombre)
  const E = []
  const env = evsCiclo.find(e => e.accion === 'enviar')
  E.push({ k: 'solicitud', l: 'Solicitud', st: ['Borrador', 'Rechazada'].includes(est) ? 'actual' : (an && !aprob && !s.oc_numero) ? 'anulada' : 'ok',
    quien: sol, full: s.solicitante_nombre,
    cuando: est === 'Borrador' ? 'borrador' : est === 'Rechazada' ? 'corregir y reenviar' : diaCorto(env?.created_at || s.created_at) })
  if (nivelReq === 0) {
    const tope = (cat?.reglas || []).find(r => r.nivel === 1)?.monto_desde ?? 20000
    E.push({ k: 'firma0', l: 'Firma', g: 'aut', st: 'na', quien: 'No requiere', full: `Hasta ${fmt(tope)} no requiere firma`, cuando: `hasta ${fmt(tope)}` })
  } else for (let n = 1; n <= nivelReq; n++) {
    const e = firmasCiclo.find(x => x.nivel === n), r = (cat?.reglas || []).find(x => x.nivel === n)
    const hecha = postAut || (n <= aprob && ['Pend. aprobación', 'Rechazada', 'Anulada'].includes(est))
    const st = hecha ? 'ok' : est === 'Rechazada' && n === aprob + 1 ? 'rechazada' : est === 'Pend. aprobación' && n === aprob + 1 ? 'actual' : an ? 'anulada' : 'pendiente'
    const tit = titularesTxt(cat?.firmantes, r), rech = st === 'rechazada' ? ult('rechazar') : null
    E.push({ k: 'firma' + n, l: `Firma ${n}`, g: 'aut', st, rol: r?.nombre,
      quien: hecha ? (e ? nombreCorto(e.usuario_nombre) : 'firmada')
        : st === 'actual' ? resp : rech ? nombreCorto(rech.usuario_nombre) : nombresCortos(tit ? tit.split(' o ') : []),
      full: hecha ? (e ? `${e.usuario_nombre}${e.modalidad && e.modalidad !== 'titular' ? ` (${MODALIDAD_TXT[e.modalidad] || e.modalidad})` : ''}` : 'Firmada') : st === 'actual' ? `Le toca a ${leTocaA(s)}` : rech ? `Rechazó ${rech.usuario_nombre}: ${rech.comentario || ''}` : tit,
      cuando: hecha ? [diaCorto(e?.created_at), MOD_CORTO[e?.modalidad]].filter(Boolean).join(' · ') : st === 'actual' ? espera : st === 'rechazada' ? 'rechazó' : '' })
  }
  E.push({ k: 'compra', l: 'Compra', st: reemb ? 'na' : s.oc_numero ? 'ok' : est === 'Aprobada' ? 'actual' : an ? 'anulada' : 'pendiente',
    quien: reemb ? 'No aplica' : s.oc_numero ? nombreCorto(s.oc_emitida_por) : est === 'Aprobada' ? resp : gest,
    full: reemb ? 'Reembolso directo: ya compró quien pidió' : s.oc_numero ? `${s.oc_numero} · ${s.oc_emitida_por || ''}` : est === 'Aprobada' ? `Le toca a ${leTocaA(s)}` : 'Finanzas registra la compra',
    cuando: reemb ? 'reembolso' : s.oc_numero ? diaCorto(s.oc_emitida_at) : est === 'Aprobada' ? espera : '' })
  const recEv = ult('recibir')
  E.push({ k: 'recepcion', l: 'Recepción', st: reemb ? 'na' : s.recepcion_fecha ? 'ok' : est === 'OC emitida' ? 'actual' : an ? 'anulada' : 'pendiente',
    quien: reemb ? 'No aplica' : s.recepcion_fecha ? nombreCorto(s.recepcion_por) : sol,
    full: reemb ? 'Reembolso directo: no requiere recepción' : s.recepcion_fecha ? `${s.recepcion_por} · ${s.recepcion_conforme ? 'conforme' : 'con observaciones'}` : `La confirma ${s.solicitante_nombre}`,
    cuando: reemb ? 'reembolso' : s.recepcion_fecha ? [fFecha(s.recepcion_fecha).slice(0, 5), MOD_CORTO[recEv?.modalidad]].filter(Boolean).join(' · ') : est === 'OC emitida' ? espera : '' })
  const enCierre = ['Recibida', 'Recibida con obs.'].includes(est) || (est === 'Aprobada' && reemb), cieEv = ult('cerrar')
  E.push({ k: 'cierre', l: 'Cierre', st: est === 'Cerrada' ? 'ok' : enCierre ? 'actual' : an ? 'anulada' : 'pendiente',
    quien: est === 'Cerrada' ? (nombreCorto(cieEv?.usuario_nombre) || gest) : enCierre ? resp : gest,
    full: est === 'Cerrada' ? `${DOCS[s.documento_tipo] || 'Factura'} ${s.factura_folio || ''}` : 'Finanzas asocia la factura',
    cuando: est === 'Cerrada' ? (s.fecha_pago_programada ? `pago ${diaSem(s.fecha_pago_programada)}` : diaCorto(cieEv?.created_at)) : enCierre ? espera : '' })
  return { etapas: E, nivelReq, postAut, rechazada: est === 'Rechazada' }
}
const ETAPA_COLOR = {
  ok: { bg: VERDE, bd: VERDE, fg: '#fff', ic: '✓', tx: INK },
  actual: { bg: '#FEF3C7', bd: AMBAR, fg: '#92400E', tx: '#92400E' },
  rechazada: { bg: ROJO, bd: ROJO, fg: '#fff', ic: '✕', tx: ROJO },
  pendiente: { bg: '#fff', bd: '#D0D5DD', fg: '#98A2B3', tx: SLATE },
  na: { bg: '#F9FAFB', bd: '#D0D5DD', fg: '#98A2B3', ic: '–', tx: '#98A2B3', dash: true },
  anulada: { bg: '#F2F4F7', bd: '#D0D5DD', fg: '#98A2B3', ic: '✕', tx: '#98A2B3' },
}
// Tramo entre dos etapas: verde si la anterior se cumplió (o no aplicaba y el flujo ya pasó por ahí)
const tramoVerde = (a, b) => a.st === 'ok' || (a.st === 'na' && !['pendiente', 'anulada'].includes(b.st))
const etapaTip = e => `${e.l}${e.rol ? ` · ${e.rol}` : ''}: ${e.full || e.quien || '—'}${e.cuando ? ` · ${e.cuando}` : ''}`

/* Barra horizontal de etapas (detalle). Las firmas que aplican van bajo la banda "Autorización". */
function EtapasBar({ s, cat, ev }) {
  const { etapas, nivelReq, postAut, rechazada } = etapasDe(s, cat, ev)
  const n = etapas.length, ref = useRef(null)
  // En pantallas angostas la barra se desplaza: deja visible la etapa en curso
  useEffect(() => { const c = ref.current, el = c?.querySelector('[data-st="actual"],[data-st="rechazada"]')
    if (c && el && c.scrollWidth > c.clientWidth) c.scrollLeft = el.offsetLeft - (c.clientWidth - el.offsetWidth) / 2 }, [s.id, s.estado])
  const i0 = etapas.findIndex(e => e.g === 'aut'), i1 = etapas.map(e => e.g).lastIndexOf('aut')
  const firmas = `${nivelReq} ${nivelReq === 1 ? 'firma' : 'firmas'}`
  const banda = nivelReq === 0 ? { t: 'Autorización: no requiere', c: '#98A2B3' }
    : rechazada ? { t: '✕ Rechazada', c: ROJO }
    : postAut ? { t: `✓ Autorizada · ${firmas}`, c: VERDE }
    : s.estado === 'Pend. aprobación' ? { t: `Autorización · ${firmas}`, c: AMBAR }
    : { t: `Autorización · ${firmas}`, c: '#98A2B3' }
  return <div ref={ref} style={{ marginTop: 10, border: `1px solid ${BORDE}`, borderRadius: 8, padding: '8px 6px 10px', overflowX: 'auto' }}>
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${n}, minmax(84px, 1fr))`, minWidth: n * 84, position: 'relative' }}>
      <div style={{ gridColumn: `${i0 + 1} / ${i1 + 2}`, gridRow: 1, margin: '0 8px 6px', height: 6, position: 'relative', ...(i1 > i0 ? { borderTop: `2px solid ${banda.c}`, borderLeft: `2px solid ${banda.c}`, borderRight: `2px solid ${banda.c}` } : {}) }}>
        <span style={{ position: 'absolute', top: -9, left: '50%', transform: 'translateX(-50%)', background: '#fff', padding: '0 6px', fontSize: 10.5, fontWeight: 800, color: banda.c, whiteSpace: 'nowrap' }}>{banda.t}</span>
      </div>
      {etapas.map((e, i) => { const c = ETAPA_COLOR[e.st]
        return <div key={e.k} title={etapaTip(e)} data-etapa={e.k} data-st={e.st} style={{ gridColumn: i + 1, gridRow: 2, display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', position: 'relative', minWidth: 0, paddingTop: 2 }}>
          {i > 0 && <div style={{ position: 'absolute', top: 13, right: '50%', width: '100%', height: 2, background: tramoVerde(etapas[i - 1], e) ? VERDE : '#E4E7EC' }} />}
          <div style={{ position: 'relative', zIndex: 1, width: 24, height: 24, borderRadius: 999, background: c.bg, border: `2px ${c.dash ? 'dashed' : 'solid'} ${c.bd}`, color: c.fg, fontSize: 11, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box', boxShadow: e.st === 'actual' ? '0 0 0 4px #FEF3C7' : 'none' }}>{c.ic || i + 1}</div>
          <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 700, color: c.tx, textDecoration: e.st === 'anulada' ? 'line-through' : 'none' }}>{e.l}</div>
          <div style={{ fontSize: 11, color: e.st === 'actual' ? '#92400E' : e.st === 'rechazada' ? ROJO : '#475467', fontWeight: e.st === 'actual' ? 700 : 400, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '0 3px', boxSizing: 'border-box' }}>{e.quien || '—'}</div>
          <div style={{ fontSize: 10.5, color: e.st === 'actual' ? '#92400E' : SLATE, whiteSpace: 'nowrap' }}>{e.cuando || ' '}</div>
        </div> })}
    </div>
  </div>
}

/* Mini barra de etapas para grillas y listas: un punto por etapa (la actual más grande) */
const MINI = { ok: [VERDE, VERDE], actual: [AMBAR, AMBAR], rechazada: [ROJO, ROJO], pendiente: ['#fff', '#D0D5DD'], na: ['#F2F4F7', '#D0D5DD'], anulada: ['#D0D5DD', '#D0D5DD'] }
function EtapasMini({ s, cat }) {
  const { etapas } = etapasDe(s, cat)
  const cur = etapas.find(e => ['actual', 'rechazada'].includes(e.st))
  const tip = etapas.map(e => `${e.st === 'ok' ? '✓' : e.st === 'actual' ? '●' : e.st === 'rechazada' ? '✕' : e.st === 'na' ? '–' : '○'} ${e.l}`).join('   ') + (cur ? `\n${etapaTip(cur)}` : '')
  const out = []
  etapas.forEach((e, i) => {
    if (i > 0) out.push(<span key={'l' + i} style={{ width: 7, height: 2, flexShrink: 0, background: tramoVerde(etapas[i - 1], e) ? VERDE : '#E4E7EC' }} />)
    const [bg, bd] = MINI[e.st], big = e.st === 'actual' || e.st === 'rechazada'
    out.push(<span key={e.k} style={{ width: big ? 11 : 8, height: big ? 11 : 8, flexShrink: 0, borderRadius: 999, background: bg, border: `1.5px ${e.st === 'na' ? 'dashed' : 'solid'} ${bd}`, boxSizing: 'border-box' }} />)
  })
  return <span title={tip} data-etapas={etapas.map(e => e.st).join(',')} style={{ display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle' }}>{out}</span>
}
const progresoEtapas = (s, cat) => { const { etapas } = etapasDe(s, cat); const c = etapas.findIndex(e => ['actual', 'rechazada'].includes(e.st)); const cur = etapas[c]
  return cur ? `${c + 1}/${etapas.length} · ${cur.l}` : etapas.every(e => ['ok', 'na'].includes(e.st)) ? `${etapas.length}/${etapas.length} · Lista` : s.estado }

function Caja({ titulo, children, onCancel }) {
  return <div style={{ marginTop: 10, padding: 10, border: `1px solid ${BORDE}`, borderLeft: `4px solid ${NAVY}`, background: '#F8F9FB', borderRadius: 8, display: 'grid', gap: 8 }}>
    <div style={{ display: 'flex', alignItems: 'center' }}><b style={{ flex: 1, fontSize: 13 }}>{titulo}</b><button onClick={onCancel} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#6E6E73' }}>Cancelar</button></div>
    {children}
  </div>
}

/* ═══ PANEL DE GASTO + CONTROLES E INDICADORES DEL MANUAL (secciones 9 y 10) ═══ */
function Panel({ sols, pagos, adjCnt, tramos, catNom, cecoNom, sucNom, provNom }) {
  const [desde, setDesde] = useState(() => hoy().slice(0, 8) + '01')
  const [hasta, setHasta] = useState(hoy())
  const enRango = d => { const x = String(d || '').slice(0, 10); return x >= desde && x <= hasta }
  const comprometidas = sols.filter(s => s.oc_numero && s.estado !== 'Anulada' && enRango(s.oc_emitida_at))
  const tot = comprometidas.reduce((t, s) => t + Number(s.total_neto || 0), 0)
  const pend = sols.filter(s => s.estado === 'Pend. aprobación')
  const pendViejas = pend.filter(s => (s.cop_turno?.dias ?? diasEntre(s.updated_at || s.created_at, new Date().toISOString())) > 2).length
  const sinCerrar = sols.filter(s => ['Recibida', 'Recibida con obs.'].includes(s.estado))
  const oc = sols.filter(s => s.estado === 'OC emitida')
  const atrasadas = oc.filter(s => s.fecha_entrega_comprometida && s.fecha_entrega_comprometida < hoy()).length

  // Indicadores del manual (sección 10) sobre solicitudes del período
  const periodo = sols.filter(s => enRango(s.created_at) && !['Borrador', 'Anulada'].includes(s.estado))
  const recep = periodo.filter(s => s.recepcion_fecha)
  const tProceso = recep.length ? (recep.reduce((a, s) => a + diasEntre(s.created_at, s.recepcion_fecha), 0) / recep.length) : null
  const urg = periodo.filter(s => s.tipo_compra === 'urgente')
  const pctUrg = periodo.length ? Math.round(urg.length / periodo.length * 100) : 0
  const conReq = periodo.filter(s => s.tipo_compra !== 'urgente' && (s.cotizaciones_requeridas || 0) > 0)
  const cotOk = conReq.filter(s => (adjCnt[s.id]?.cotizacion || 0) >= s.cotizaciones_requeridas).length
  const pctCot = conReq.length ? Math.round(cotOk / conReq.length * 100) : 100
  const cerr = periodo.filter(s => s.estado === 'Cerrada')
  const docOk = cerr.filter(s => ['factura', 'factura_exenta', 'boleta_honorarios'].includes(s.documento_tipo) || (s.documento_tipo === 'boleta' && tramoDe(s.total_neto, tramos)?.orden === 1)).length
  const pctDoc = cerr.length ? Math.round(docOk / cerr.length * 100) : 100
  const reemb = periodo.filter(s => s.es_reembolso).length

  // Pagos del viernes (manual 4.5): cerradas con pago programado que aún no aparecen pagadas
  const porPagar = sols.filter(s => s.estado === 'Cerrada' && s.fecha_pago_programada && !(pagos[s.libro_compras_id]?.movimiento_id || pagos[s.libro_compras_id]?.conciliado_at))
    .sort((x, y) => String(x.fecha_pago_programada).localeCompare(String(y.fecha_pago_programada)))
  const viernes = [...new Set(porPagar.map(s => s.fecha_pago_programada))]

  // Urgencias por área en el mes en curso (más de 3 activa revisión)
  const mes = hoy().slice(0, 7)
  const urgArea = {}
  sols.filter(s => s.tipo_compra === 'urgente' && String(s.created_at).slice(0, 7) === mes && s.estado !== 'Anulada').forEach(s => { urgArea[s.centro_costo_codigo] = (urgArea[s.centro_costo_codigo] || 0) + 1 })
  // Fraccionamiento (C-07): misma área + categoría en ventanas de 30 días que juntas suben de tramo
  const fracc = []
  const vigentes = sols.filter(s => !['Anulada', 'Rechazada', 'Borrador'].includes(s.estado))
  const grupos = {}
  vigentes.forEach(s => { const k = s.centro_costo_codigo + '|' + s.categoria_id; (grupos[k] = grupos[k] || []).push(s) })
  Object.values(grupos).forEach(g => {
    if (g.length < 2) return
    g.sort((x, y) => new Date(x.created_at) - new Date(y.created_at))
    for (let i = 0; i < g.length; i++) {
      const ventana = g.filter(x => { const d = new Date(x.created_at) - new Date(g[i].created_at); return d >= 0 && d <= 30 * 86400000 })
      if (ventana.length < 2) continue
      const suma = ventana.reduce((a, x) => a + Number(x.total_neto || 0), 0)
      const tMax = Math.max(...ventana.map(x => tramoDe(x.total_neto, tramos)?.orden || 0))
      const tS = tramoDe(suma, tramos)
      if (tS && tS.orden > tMax) { fracc.push({ k: ventana.map(x => x.id).join(', '), area: `${g[i].centro_costo_codigo} ${cecoNom[g[i].centro_costo_codigo] || ''}`, cat: catNom[g[i].categoria_id], n: ventana.length, suma, tramo: tS.etiqueta }); break }
    }
  })

  const agrupar = keyFn => {
    const m = {}
    comprometidas.forEach(s => { const k = keyFn(s); m[k] = m[k] || { k, n: 0, neto: 0 }; m[k].n++; m[k].neto += Number(s.total_neto || 0) })
    return Object.values(m).sort((a, b) => b.neto - a.neto).map(r => ({ ...r, pct: tot ? Math.round(r.neto / tot * 1000) / 10 : 0 }))
  }
  const colsAg = label => [
    { key: 'k', label, width: 260 },
    { key: 'n', label: 'Compras', align: 'right', width: 70 },
    { key: 'neto', label: 'Neto comprometido', align: 'right', width: 140, render: r => fmt(r.neto) },
    { key: 'pct', label: '% del total', align: 'right', width: 90, render: r => r.pct + '%' },
  ]
  const meta = (v, ok) => ok ? VERDE : AMBAR
  return <div style={{ display: 'grid', gap: 16 }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
      <Campo label="Desde"><input type="date" style={st.input} value={desde} onChange={e => setDesde(e.target.value)} /></Campo>
      <Campo label="Hasta"><input type="date" style={st.input} value={hasta} onChange={e => setHasta(e.target.value)} /></Campo>
    </div>
    <div>
      <div style={st.seccion}>Operación</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 10 }}>
        <Kpi v={fmt(tot)} l="Gasto comprometido" d={`${comprometidas.length} compras registradas en el período`} />
        <Kpi v={pend.length} l="Por autorizar" d={`${pendViejas} con más de 2 días`} warn={pendViejas > 0} />
        <Kpi v={oc.length} l="Compras en curso" d={`${atrasadas} con entrega atrasada`} c={atrasadas ? ROJO : NAVY} />
        <Kpi v={sinCerrar.length} l="Recibidas sin documento" d="por cerrar" warn={sinCerrar.length > 0} />
        <Kpi v={reemb} l="Reembolsos directos" d="hasta $20.000, revisión posterior (C-02)" />
      </div>
    </div>
    <div>
      <div style={st.seccion}>Indicadores del manual PR-AF-002</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 10 }}>
        <Kpi v={tProceso == null ? '—' : tProceso.toFixed(1) + ' d'} l="Solicitud → recepción" d="meta ≤ 5 días" c={tProceso == null ? SLATE : meta(tProceso, tProceso <= 5)} />
        <Kpi v={pctUrg + '%'} l="Uso de vía urgente" d={`${urg.length} de ${periodo.length} · meta ≤ 10%`} c={meta(pctUrg, pctUrg <= 10)} />
        <Kpi v={pctCot + '%'} l="Cotizaciones cumplidas" d={`${cotOk} de ${conReq.length} · meta 100%`} c={meta(pctCot, pctCot === 100)} />
        <Kpi v={pctDoc + '%'} l="Documento tributario válido" d={`${docOk} de ${cerr.length} cerradas · meta 100%`} c={meta(pctDoc, pctDoc === 100)} />
        <Kpi v={fracc.length} l="Posible fraccionamiento" d="misma área y categoría en 30 días (C-07)" c={fracc.length ? ROJO : VERDE} />
      </div>
    </div>

    <div>
      <div style={st.seccion}>Pagos programados (viernes)</div>
      {viernes.length === 0 ? <div style={{ ...st.card, fontSize: 12.5, color: SLATE }}>No hay compras cerradas pendientes de pago.</div>
        : viernes.map(v => { const rows = porPagar.filter(s => s.fecha_pago_programada === v)
          return <div key={v} style={{ marginBottom: 12 }}>
            <DataGrid columns={[
              { key: 'oc_numero', label: 'OC / CA', width: 110 },
              { key: 'titulo', label: 'Compra', width: 240 },
              { key: 'proveedor_id', label: 'Proveedor', width: 190, value: r => provNom[r.proveedor_id] || (r.es_reembolso ? `Reembolso a ${r.solicitante_nombre}` : '—') },
              { key: 'doc', label: 'Documento', width: 150, value: r => `${DOCS[r.documento_tipo] || ''} ${r.factura_folio || ''}` },
              { key: 'total', label: 'Total', align: 'right', width: 110, value: r => Number(pagos[r.libro_compras_id]?.monto_total || r.total || 0), render: r => fmt(pagos[r.libro_compras_id]?.monto_total || r.total) },
            ]} rows={rows} getRowId={r => r.id} title={`Viernes ${fFecha(v)} · ${rows.length} pago(s) · ${fmt(rows.reduce((a, r) => a + Number(pagos[r.libro_compras_id]?.monto_total || r.total || 0), 0))}`} exportName={`pagos_${v}`} />
          </div> })}
    </div>

    {(fracc.length > 0 || Object.values(urgArea).some(n => n > 3)) && <div>
      <div style={st.seccion}>Alertas de control</div>
      <div style={{ ...st.card, display: 'grid', gap: 6, fontSize: 12.5 }}>
        {Object.entries(urgArea).filter(([, n]) => n > 3).map(([k, n]) => <div key={k}><b style={{ color: ROJO }}>{n} urgencias este mes</b> en {k} {cecoNom[k] || ''}: más de 3 activa una revisión de planificación con la jefatura (C-08).</div>)}
        {fracc.map(f => <div key={f.k}><b style={{ color: ROJO }}>Posible fraccionamiento</b> · {f.area} · {f.cat}: {f.n} compras ({f.k}) suman {fmt(f.suma)}, tramo "{f.tramo}".</div>)}
      </div>
    </div>}

    <DataGrid columns={colsAg('Centro de costo')} rows={agrupar(s => `${s.centro_costo_codigo} ${cecoNom[s.centro_costo_codigo] || ''}`)} getRowId={r => r.k} title="Gasto por centro de costo" exportName="cop_gasto_ceco" />
    <DataGrid columns={colsAg('Tipo de compra')} rows={agrupar(s => TIPOS_COMPRA[s.tipo_compra]?.l || s.tipo_compra)} getRowId={r => r.k} title="Gasto por tipo de compra" exportName="cop_gasto_tipo" />
    <DataGrid columns={colsAg('Categoría')} rows={agrupar(s => catNom[s.categoria_id] || s.categoria_id)} getRowId={r => r.k} title="Gasto por categoría" exportName="cop_gasto_categoria" />
    <DataGrid columns={colsAg('Proveedor')} rows={agrupar(s => provNom[s.proveedor_id] || (s.es_reembolso ? 'Reembolsos' : '—'))} getRowId={r => r.k} title="Gasto por proveedor" exportName="cop_gasto_proveedor" />
  </div>
}

/* ═══ CONFIGURACIÓN ═══════════════════════════════════════════════════════ */
function Config({ cat, onSaved }) {
  const [reglas, setReglas] = useState(cat.reglas)
  const [cats, setCats] = useState(cat.categorias)
  const [tramos, setTramos] = useState(cat.tramos)
  const [msg, setMsg] = useState(null)
  useEffect(() => { setReglas(cat.reglas); setCats(cat.categorias); setTramos(cat.tramos) }, [cat])
  const guardar = async () => {
    setMsg(null)
    try {
      for (const r of reglas) {
        const o = cat.reglas.find(x => x.nivel === r.nivel)
        if (o && (o.monto_desde !== r.monto_desde || o.nombre !== r.nombre || o.activo !== r.activo || o.permite_reemplazo !== r.permite_reemplazo)) {
          const x = await supabase.from('cop_reglas_aprobacion').update({ monto_desde: Number(r.monto_desde) || 0, nombre: r.nombre, activo: r.activo, ...(r.permite_reemplazo === undefined ? {} : { permite_reemplazo: !!r.permite_reemplazo }) }).eq('nivel', r.nivel)
          if (x.error) throw x.error
        }
      }
      for (const t of tramos) {
        const o = cat.tramos.find(x => x.orden === t.orden)
        if (o && (o.monto_hasta !== t.monto_hasta || o.cotizaciones !== t.cotizaciones || o.genera_oc !== t.genera_oc || o.etiqueta !== t.etiqueta)) {
          const x = await supabase.from('cop_tramos').update({ monto_hasta: t.monto_hasta === '' || t.monto_hasta == null ? null : Number(t.monto_hasta), cotizaciones: Number(t.cotizaciones) || 0, genera_oc: t.genera_oc, etiqueta: t.etiqueta }).eq('orden', t.orden)
          if (x.error) throw x.error
        }
      }
      for (const c of cats) {
        const o = cat.categorias.find(x => x.id === c.id)
        if (o && (o.cuenta_codigo !== c.cuenta_codigo || o.cuenta_activo_codigo !== c.cuenta_activo_codigo || o.activo !== c.activo || o.nombre !== c.nombre || o.es_canasta !== c.es_canasta)) {
          const x = await supabase.from('cop_categorias').update({ cuenta_codigo: c.cuenta_codigo, cuenta_activo_codigo: c.cuenta_activo_codigo || null, activo: c.activo, nombre: c.nombre, es_canasta: c.es_canasta }).eq('id', c.id)
          if (x.error) throw x.error
        }
      }
      setMsg({ t: 'Guardado' }); toast.success('Configuración guardada'); await onSaved()
    } catch (e) { setMsg({ bad: true, t: errMsg(e) }) }
  }
  const gastos = cat.cuentas.filter(x => x.tipo_eeff !== 'activo')
  const activos = cat.cuentas.filter(x => x.tipo_eeff === 'activo')
  const anterior = i => i === 0 ? 0 : Number(tramos[i - 1]?.monto_hasta || 0) + 1
  return <div style={{ display: 'grid', gap: 14 }}>
    <div style={st.card}>
      <b style={{ color: NAVY }}>Tramos del manual PR-AF-002 (sección 4.1)</b>
      <div style={{ fontSize: 12, color: SLATE, margin: '4px 0 10px' }}>Definen cuántas cotizaciones se exigen y si se emite OC formal. Quién autoriza lo definen los niveles de abajo. Montos netos.</div>
      <div style={{ display: 'grid', gridTemplateColumns: '150px 130px 110px 110px 1fr', gap: 8, fontSize: 11, color: SLATE, fontWeight: 600, marginBottom: 4 }}><span>Desde</span><span>Hasta (vacío = sin tope)</span><span>Cotizaciones</span><span>OC formal</span><span>Etiqueta</span></div>
      {tramos.map((t, i) => <div key={t.orden} style={{ display: 'grid', gridTemplateColumns: '150px 130px 110px 110px 1fr', gap: 8, alignItems: 'center', marginBottom: 6, fontSize: 12 }}>
        <span style={{ fontFamily: 'ui-monospace,monospace' }}>{fmt(anterior(i))}</span>
        <input type="number" style={st.input} value={t.monto_hasta ?? ''} onChange={e => setTramos(p => p.map((x, j) => j === i ? { ...x, monto_hasta: e.target.value } : x))} />
        <input type="number" min="0" style={st.input} value={t.cotizaciones} onChange={e => setTramos(p => p.map((x, j) => j === i ? { ...x, cotizaciones: e.target.value } : x))} />
        <label><input type="checkbox" checked={t.genera_oc} onChange={e => setTramos(p => p.map((x, j) => j === i ? { ...x, genera_oc: e.target.checked } : x))} /> OC</label>
        <input style={st.input} value={t.etiqueta} onChange={e => setTramos(p => p.map((x, j) => j === i ? { ...x, etiqueta: e.target.value } : x))} />
      </div>)}
    </div>
    <div style={st.card}>
      <b style={{ color: NAVY }}>Firmas de autorización</b>
      <div style={{ fontSize: 12, color: SLATE, margin: '4px 0 8px', lineHeight: 1.5 }}>Una firma aplica cuando el neto supera su "desde"; se dan en orden. Nadie firma lo propio ni dos firmas de la misma solicitud (tampoco un administrador). <b>Titular</b>: firma normalmente. <b>Suplente</b>: firma solo si ningún titular puede (pidió él o ya firmó la otra). <b>En reemplazo</b>: el suplente firma aunque el titular pueda, con motivo obligatorio, si la firma lo permite. Titulares y suplentes se asignan en Administración → Matriz de accesos.</div>
      {reglas.map((r, i) => { const f = firmaDe(cat.firmantes, r.nivel)
        return <div key={r.nivel} style={{ borderTop: i ? `1px solid ${BORDE}` : 'none', padding: '8px 0', display: 'grid', gap: 6 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '60px 1fr 150px 150px 70px', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <b>Firma {r.nivel}</b>
            <input style={st.input} value={r.nombre} onChange={e => setReglas(p => p.map((x, j) => j === i ? { ...x, nombre: e.target.value } : x))} />
            <input type="number" style={st.input} value={r.monto_desde} onChange={e => setReglas(p => p.map((x, j) => j === i ? { ...x, monto_desde: e.target.value } : x))} />
            <span style={{ color: SLATE }}>neto &gt; {fmt(r.monto_desde)}</span>
            <label><input type="checkbox" checked={r.activo} onChange={e => setReglas(p => p.map((x, j) => j === i ? { ...x, activo: e.target.checked } : x))} /> activa</label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '60px 1fr', gap: 8, fontSize: 12, color: INK }}>
            <span />
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
              <span><span style={{ color: SLATE }}>Titular:</span> <b>{f?.titulares?.length ? f.titulares.join(', ') : '—'}</b></span>
              <span><span style={{ color: SLATE }}>Suplente:</span> <b>{f?.suplentes?.length ? f.suplentes.join(', ') : '—'}</b></span>
              {r.permite_reemplazo !== undefined && <label><input type="checkbox" checked={!!r.permite_reemplazo} onChange={e => setReglas(p => p.map((x, j) => j === i ? { ...x, permite_reemplazo: e.target.checked } : x))} /> el suplente puede firmar en reemplazo, con motivo</label>}
            </div>
          </div>
        </div> })}
    </div>
    <div style={st.card}>
      <b style={{ color: NAVY }}>Categorías y cuentas contables</b>
      <div style={{ fontSize: 12, color: SLATE, margin: '4px 0 8px' }}>La cuenta de gasto define dónde cae en el EERR; la de activo se usa cuando la compra es "Activo fijo menor". "Canasta" marca las categorías del catálogo mensual (manual 3.2). Valídalo con contabilidad.</div>
      {cats.map((c, i) => <div key={c.id} style={{ display: 'grid', gridTemplateColumns: '64px 1fr 70px 230px 200px 80px 64px', gap: 6, alignItems: 'center', marginBottom: 4, fontSize: 12 }}>
        <span style={{ fontFamily: 'ui-monospace,monospace' }}>{c.id}</span>
        <input style={st.input} value={c.nombre} onChange={e => setCats(p => p.map((x, j) => j === i ? { ...x, nombre: e.target.value } : x))} />
        <span>{c.tipo}</span>
        <select style={st.input} value={c.cuenta_codigo || ''} onChange={e => setCats(p => p.map((x, j) => j === i ? { ...x, cuenta_codigo: e.target.value || null } : x))}>
          <option value="">—</option>{gastos.map(x => <option key={x.codigo} value={x.codigo}>{x.codigo} · {x.nombre}</option>)}
        </select>
        <select style={st.input} value={c.cuenta_activo_codigo || ''} onChange={e => setCats(p => p.map((x, j) => j === i ? { ...x, cuenta_activo_codigo: e.target.value || null } : x))}>
          <option value="">Activo: —</option>{activos.map(x => <option key={x.codigo} value={x.codigo}>{x.codigo} · {x.nombre}</option>)}
        </select>
        <label><input type="checkbox" checked={!!c.es_canasta} onChange={e => setCats(p => p.map((x, j) => j === i ? { ...x, es_canasta: e.target.checked } : x))} /> canasta</label>
        <label><input type="checkbox" checked={c.activo} onChange={e => setCats(p => p.map((x, j) => j === i ? { ...x, activo: e.target.checked } : x))} /> activa</label>
      </div>)}
    </div>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Btn onClick={guardar}>Guardar configuración</Btn>{msg && <span style={{ fontSize: 12, color: msg.bad ? ROJO : VERDE }}>{msg.t}</span>}</div>
    <div style={{ ...st.card, fontSize: 12, color: '#475467' }}>Los roles y usuarios de esta app se asignan en <b>Administración → Matriz de accesos</b> (app "Compras Operación").</div>
  </div>
}

/* ═══ ADJUNTOS (bucket privado cop-adjuntos, carpeta = id de la solicitud) ═══ */
const TIPOS_ADJ = { cotizacion: 'Cotización', contrato: 'Contrato de servicio', inicio_actividades: 'Inicio de actividades SII', foto: 'Foto', guia: 'Guía de despacho', acta: 'Acta / recepción servicio', factura: 'Factura / boleta', otro: 'Otro' }
function Adjuntos({ s, cu, sugerido, gestor, onLista }) {
  const [lista, setLista] = useState([])
  const [tipo, setTipo] = useState(sugerido)
  const [cotProv, setCotProv] = useState('')
  const [cotMonto, setCotMonto] = useState('')
  const [subiendo, setSubiendo] = useState(false)
  const [err, setErr] = useState(null)
  const cerrada = ['Cerrada', 'Anulada'].includes(s.estado)
  // Las cotizaciones se editan mientras la solicitud está abierta (solicitante o gestor)
  const editaCot = !cerrada && (s.solicitante_id === cu.id || gestor)
  useEffect(() => { setTipo(sugerido) }, [sugerido])
  const cargar = useCallback(async () => {
    const r = await supabase.from('cop_adjuntos').select('id,tipo,path,nombre,mime,bytes,subido_por,subido_por_nombre,created_at,proveedor_nombre,monto_neto,elegida').eq('solicitud_id', s.id).order('created_at')
    setLista(r.data || []); onLista && onLista(r.data || [])
  }, [s.id]) // eslint-disable-line
  useEffect(() => { cargar() }, [cargar])

  const esCot = tipo === 'cotizacion'
  const subir = async (files) => {
    setErr(null)
    if (esCot && (!cotProv.trim() || !(Number(cotMonto) > 0))) { setErr('Para una cotización indica proveedor y monto neto antes de subir el archivo'); return }
    setSubiendo(true)
    try {
      for (const f of files) {
        if (f.size > 10 * 1024 * 1024) throw new Error(`${f.name} supera 10 MB`)
        const limpio = f.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-80)
        const path = `${s.id}/${Date.now()}_${limpio}`
        const up = await supabase.storage.from('cop-adjuntos').upload(path, f, { contentType: f.type || undefined, upsert: false })
        if (up.error) throw up.error
        const primera = esCot && !lista.some(x => x.tipo === 'cotizacion')
        const ins = await supabase.from('cop_adjuntos').insert({ solicitud_id: s.id, tipo, path, nombre: f.name, mime: f.type || null, bytes: f.size,
          proveedor_nombre: esCot ? cotProv.trim() : null, monto_neto: esCot ? Math.round(Number(cotMonto)) : null, elegida: primera })
        if (ins.error) { await supabase.storage.from('cop-adjuntos').remove([path]); throw ins.error }
      }
      if (esCot) { setCotProv(''); setCotMonto('') }
      await cargar()
    } catch (e) { setErr(errMsg(e)) } finally { setSubiendo(false) }
  }
  const abrir = async (a) => {
    const r = await supabase.storage.from('cop-adjuntos').createSignedUrl(a.path, 300)
    if (r.error) { setErr(errMsg(r.error)); return }
    window.open(r.data.signedUrl, '_blank', 'noopener')
  }
  const borrar = async (a) => {
    if (!window.confirm(`¿Eliminar ${a.nombre}?`)) return
    const d = await supabase.from('cop_adjuntos').delete().eq('id', a.id).select('id')
    if (d.error || !d.data?.length) { setErr(d.error ? errMsg(d.error) : 'Solo quien lo subió puede eliminarlo, y no en solicitudes cerradas'); return }
    await supabase.storage.from('cop-adjuntos').remove([a.path])
    await cargar()
  }
  const elegir = async (a) => {
    setErr(null)
    const otros = lista.filter(x => x.tipo === 'cotizacion' && x.elegida && x.id !== a.id).map(x => x.id)
    if (otros.length) { const r0 = await supabase.from('cop_adjuntos').update({ elegida: false }).in('id', otros); if (r0.error) { setErr(errMsg(r0.error)); return } }
    const r = await supabase.from('cop_adjuntos').update({ elegida: true }).eq('id', a.id)
    if (r.error) setErr(errMsg(r.error)); else await cargar()
  }
  const kb = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round((n || 0) / 1024) + ' KB'
  const cots = lista.filter(x => x.tipo === 'cotizacion')
  const minCot = cots.length ? Math.min(...cots.map(c => Number(c.monto_neto) || Infinity)) : null

  return <div style={{ marginTop: 16 }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <b style={{ fontSize: 12, color: '#344054', flex: 1 }}>Adjuntos ({lista.length})</b>
      {!cerrada && <>
        <select style={{ ...st.input, width: 185, padding: '4px 6px', fontSize: 12 }} value={tipo} onChange={e => setTipo(e.target.value)}>
          {Object.entries(TIPOS_ADJ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label style={{ fontSize: 12, fontWeight: 700, color: NAVY, cursor: subiendo ? 'wait' : 'pointer', whiteSpace: 'nowrap' }}>
          {subiendo ? 'Subiendo…' : '+ Adjuntar'}
          <input type="file" multiple={!esCot} accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.docx,image/*" style={{ display: 'none' }} disabled={subiendo}
            onChange={e => { const fs = [...(e.target.files || [])]; e.target.value = ''; if (fs.length) subir(fs) }} />
        </label>
      </>}
    </div>
    {!cerrada && esCot && <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px', gap: 6, marginTop: 6 }}>
      <input style={{ ...st.input, fontSize: 12 }} placeholder="Proveedor de esta cotización" value={cotProv} onChange={e => setCotProv(e.target.value)} />
      <input type="number" min="0" style={{ ...st.input, fontSize: 12 }} placeholder="Monto neto $" value={cotMonto} onChange={e => setCotMonto(e.target.value)} />
    </div>}
    {err && <div style={{ fontSize: 12, color: ROJO, marginTop: 4 }}>{err}</div>}
    {lista.length > 0 && <div style={{ marginTop: 6, border: `1px solid ${BORDE}`, borderRadius: 6 }}>
      {lista.map(a => { const cot = a.tipo === 'cotizacion'
        return <div key={a.id} style={{ display: 'grid', gridTemplateColumns: '120px 1fr auto auto', gap: 8, alignItems: 'center', padding: '6px 8px', fontSize: 12, borderBottom: '1px solid #F2F4F7', background: cot && a.elegida ? '#F4F6FB' : undefined }}>
          <span style={{ color: SLATE }}>{TIPOS_ADJ[a.tipo] || a.tipo}</span>
          <div style={{ minWidth: 0 }}>
            <button onClick={() => abrir(a)} style={{ textAlign: 'left', border: 'none', background: 'none', color: NAVY, cursor: 'pointer', padding: 0, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }} title={`${a.subido_por_nombre} · ${fFechaHora(a.created_at)}`}>{a.nombre}</button>
            {cot && <div style={{ fontSize: 11.5, color: INK }}>{a.proveedor_nombre || '—'} · <b style={{ fontFamily: 'ui-monospace,monospace' }}>{fmt(a.monto_neto)}</b>{Number(a.monto_neto) === minCot && cots.length > 1 && <span style={{ color: VERDE }}> · más económica</span>}
              {a.elegida ? <b style={{ color: NAVY }}> · elegida</b> : editaCot && cots.length > 1 && <button onClick={() => elegir(a)} style={{ marginLeft: 6, border: `1px solid ${BORDE}`, background: '#fff', borderRadius: 4, fontSize: 11, padding: '0 6px', cursor: 'pointer', color: NAVY }}>Elegir</button>}</div>}
          </div>
          <span style={{ color: '#98A2B3' }}>{kb(a.bytes)}</span>
          {!cerrada && a.subido_por === cu.id ? <button onClick={() => borrar(a)} title="Eliminar" style={{ border: 'none', background: 'none', color: '#98A2B3', cursor: 'pointer' }}>×</button> : <span />}
        </div> })}
    </div>}
  </div>
}

/* ═══ NUEVO PROVEEDOR (busca primero en el libro de compras: RUT y razón social del SII) ═══ */
function NuevoProveedor({ cat, sugerido, onCancel, onCreated }) {
  const [q, setQ] = useState(sugerido || '')
  const [res, setRes] = useState([])
  const [f, setF] = useState({ rut: '', nombre: '', correo: '', telefono: '', condicion: '', encargado: '', inicio: false })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const norm = r => String(r || '').replace(/[^0-9kK]/g, '').toUpperCase()
  const existentes = useMemo(() => new Set(cat.proveedores.map(p => norm(p.rut)).filter(Boolean)), [cat.proveedores])

  useEffect(() => {
    const t = setTimeout(async () => {
      const txt = q.trim()
      if (txt.length < 3) { setRes([]); return }
      const soloRut = norm(txt)
      let qq = supabase.from('libro_compras').select('rut_proveedor,razon_social,fecha_emision').order('fecha_emision', { ascending: false }).limit(300)
      qq = /^[0-9kK.\-\s]+$/.test(txt) && soloRut.length >= 5 ? qq.ilike('rut_proveedor', `%${soloRut.slice(0, 6)}%`) : qq.ilike('razon_social', `%${txt}%`)
      const r = await qq
      const m = new Map()
      ;(r.data || []).forEach(x => { const k = norm(x.rut_proveedor); if (k && !m.has(k)) m.set(k, { rut: x.rut_proveedor, nombre: x.razon_social, ult: x.fecha_emision, n: 0 }); if (k) m.get(k).n++ })
      setRes([...m.values()].slice(0, 12))
    }, 300)
    return () => clearTimeout(t)
  }, [q])

  const crear = async () => {
    setErr(null)
    if (!f.rut.trim() || !f.nombre.trim()) { setErr('RUT y razón social son obligatorios'); return }
    setBusy(true)
    try {
      if (!f.inicio) throw new Error('Confirma que verificaste el inicio de actividades vigente en el SII')
      const r = await supabase.rpc('fn_cop_crear_proveedor', { p_rut: f.rut, p_nombre: f.nombre, p_correo: f.correo || null, p_telefono: f.telefono || null, p_condicion: f.condicion || null, p_encargado: f.encargado || null, p_inicio_verificado: true })
      if (r.error) throw r.error
      await onCreated(r.data.id, r.data.existente)
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  return <div style={{ padding: 10, border: `1px dashed #D0D5DD`, borderRadius: 8, background: '#fff', display: 'grid', gap: 8 }}>
    <div style={{ display: 'flex' }}><b style={{ flex: 1, fontSize: 12 }}>Nuevo proveedor</b><button onClick={onCancel} style={{ border: 'none', background: 'none', color: '#6E6E73', cursor: 'pointer', fontSize: 12 }}>Cancelar</button></div>
    <input style={st.input} placeholder="Busca en el libro de compras por razón social o RUT" value={q} onChange={e => setQ(e.target.value)} />
    {res.length > 0 && <div style={{ maxHeight: 150, overflowY: 'auto', border: '1px solid #E5E7EB', borderRadius: 6 }}>
      {res.map(x => { const ya = existentes.has(norm(x.rut))
        return <div key={x.rut} onClick={() => !ya && setF(p => ({ ...p, rut: x.rut, nombre: x.nombre }))}
          style={{ padding: '5px 8px', fontSize: 12, borderBottom: '1px solid #F2F4F7', cursor: ya ? 'default' : 'pointer', color: ya ? '#98A2B3' : undefined, background: norm(f.rut) === norm(x.rut) ? '#E8EBF3' : undefined }}>
          <b>{x.nombre}</b> · {x.rut} · {x.n} factura{x.n > 1 ? 's' : ''}, última {fFecha(x.ult)}{ya && ' · ya está en proveedores'}
        </div> })}
    </div>}
    <div style={{ display: 'grid', gridTemplateColumns: '130px 1fr', gap: 6 }}>
      <input style={st.input} placeholder="RUT" value={f.rut} onChange={e => setF(p => ({ ...p, rut: e.target.value }))} />
      <input style={st.input} placeholder="Razón social" value={f.nombre} onChange={e => setF(p => ({ ...p, nombre: e.target.value }))} />
      <input style={st.input} placeholder="Contacto" value={f.encargado} onChange={e => setF(p => ({ ...p, encargado: e.target.value }))} />
      <input style={st.input} placeholder="Correo" value={f.correo} onChange={e => setF(p => ({ ...p, correo: e.target.value }))} />
      <input style={st.input} placeholder="Teléfono" value={f.telefono} onChange={e => setF(p => ({ ...p, telefono: e.target.value }))} />
      <input style={st.input} placeholder="Condición de pago (ej: 30 días)" value={f.condicion} onChange={e => setF(p => ({ ...p, condicion: e.target.value }))} />
    </div>
    <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12 }}><input type="checkbox" checked={f.inicio} onChange={e => setF(p => ({ ...p, inicio: e.target.checked }))} style={{ marginTop: 2 }} /> Verifiqué en el SII que tiene inicio de actividades vigente y emite factura a nombre de la empresa (manual PR-AF-002, 3.5). Adjunta el comprobante como "Inicio de actividades SII".</label>
    {err && <div style={{ fontSize: 12, color: '#B42318' }}>{err}</div>}
    <div><Btn small disabled={busy} onClick={crear}>{busy ? 'Creando…' : 'Crear y seleccionar'}</Btn></div>
  </div>
}
