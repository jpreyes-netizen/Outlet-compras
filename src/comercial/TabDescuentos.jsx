import { useEffect, useMemo, useRef, useState, Fragment } from 'react'
import { createPortal } from 'react-dom'
import * as XLSX from 'xlsx'
import { supabase } from '../supabase'

/* ═══════════════════════════════════════════════════════════════════════════
   DESCUENTOS — autorización de descuentos fuera de tabla (v1 · 04-dic-2026)
   Especificación de Francisco León (03-dic-2026). Diciembre = marcha blanca.

   · Dentro de su tabla, cada perfil aplica el descuento directo en Bsale: no se
     registra aquí. Fuera de su tabla, pide autorización con la cotización.
   · Las reglas (tabla, topes, ruteo, estados) viven en la base: funciones
     com_desc_* (SECURITY DEFINER). Esta pantalla solo las llama; si el usuario
     intenta saltarse un tope desde la consola, la base lo rechaza igual.
   · El precio de lista sale de la cotización en Bsale (Edge Function
     com-descuentos): lista = total de la línea + su descuento.
   · Perfiles: ejecutivo (vendedor), jefe de tienda y gerente comercial. El
     coordinador se trata como ejecutivo o como jefe según Configuración.
   · Una solicitud puede llevar varias categorías (22-dic-2026): cada una con su
     cantidad, su tramo y su %. El detalle va en "categorias"; el resto es el total.
   ═══════════════════════════════════════════════════════════════════════════ */

const C1 = '#5856D6'
const C2 = '#3d3ba3'
const TZ = 'America/Santiago'

const fmt = n => '$' + Math.round(Number(n) || 0).toLocaleString('es-CL')
const fNum = n => { const v = Number(n) || 0; return Number.isInteger(v) ? v.toLocaleString('es-CL') : v.toLocaleString('es-CL', { maximumFractionDigits: 2 }) }
const fPct = n => (n === null || n === undefined || n === '' || isNaN(Number(n))) ? '—' : fNum(Math.round(Number(n) * 100) / 100) + '%'
const sd = n => 'SD-' + String(n || 0).padStart(4, '0')
const hoyCL = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ })
const fechaHora = iso => iso ? new Date(iso).toLocaleString('es-CL', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
const fechaCorta = d => { if (!d) return '—'; const p = String(d).slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(d) }
const minDesde = (a, b) => a ? (new Date(b || Date.now()).getTime() - new Date(a).getTime()) / 60000 : null
const durTxt = min => {
  if (min === null || min === undefined) return '—'
  const m = Math.max(0, Math.round(min))
  if (m < 60) return `${m} min`
  if (m < 1440) return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`
  return `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`
}
const norm = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const numIn = t => { const v = Number(String(t ?? '').replace(/\s/g, '').replace(',', '.')); return isFinite(v) ? v : 0 }
const montoIn = t => Number(String(t ?? '').replace(/\D/g, '')) || 0
const nuevoId = () => (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

export const EST_D = {
  pendiente_jefe:    { l: 'Pendiente jefe de tienda', c: '#B25E09', bg: '#FFF4E5', ic: '⏳' },
  pendiente_gerente: { l: 'Pendiente gerente',        c: '#9A3412', bg: '#FFEDD5', ic: '⏳' },
  aprobada:          { l: 'Aprobada',                 c: '#1D7A3E', bg: '#E8F7EE', ic: '✅' },
  rechazada:         { l: 'Rechazada',                c: '#B91C1C', bg: '#FEECEC', ic: '⛔' },
  cerrada_vendida:   { l: 'Cerrada – vendida',        c: '#0F5132', bg: '#D7F2E3', ic: '🧾' },
  cerrada_perdida:   { l: 'Cerrada – perdida',        c: '#6B7280', bg: '#F1F1F4', ic: '✖️' },
  vencida:           { l: 'Vencida',                  c: '#7C2D12', bg: '#FDE7DB', ic: '⌛' },
  anulada:           { l: 'Anulada',                  c: '#8E8E93', bg: '#F2F2F7', ic: '🚫' },
}
const MOTIVO_D = { tabla_jefatura: 'Tabla de jefatura', competencia: 'Precio de la competencia' }
const ABIERTAS = ['pendiente_jefe', 'pendiente_gerente', 'aprobada', 'vencida']
// Una aprobada cuya vigencia ya pasó se muestra vencida aunque el cron (cada 10 min) aún no la marque
const estadoEf = s => (s?.estado === 'aprobada' && s.vence_at && new Date(s.vence_at) < new Date()) ? 'vencida' : s?.estado
// Desglose por categoría. Las solicitudes anteriores al 22-12-2026 traen una sola, en las columnas de la solicitud
export const catsDe = s => (Array.isArray(s?.categorias) && s.categorias.length) ? s.categorias : [{
  categoria: s.categoria, unidad: s.unidad, cantidad: s.cantidad, cantidad_bsale: s.cantidad_bsale, precio_lista: s.precio_lista,
  pct_tabla_solicitante: s.pct_tabla_solicitante, pct_tabla_jefe: s.pct_tabla_jefe, pct_pedido: s.pct_pedido, pct_aprobado: s.pct_aprobado }]
const descCat = (c, pct) => Number(c.precio_lista || 0) * Number(pct || 0) / 100
const montoDesc = s => catsDe(s).reduce((a, c) => a + descCat(c, c.pct_aprobado ?? c.pct_pedido), 0)
const conAprob = s => s.pct_aprobado !== null && s.pct_aprobado !== undefined
const cantCat = c => `${fNum(c.cantidad)} ${c.unidad || ''}`.trim()
// Dentro de la tabla de quien pide: lo aplica igual, no depende de la autorización
const enSuTabla = c => Number(c.pct_pedido) <= Number(c.pct_tabla_solicitante)
const autorizado = c => Number(c.pct_aprobado) > 0 ? `${fPct(c.pct_aprobado)} en ${c.categoria} (${cantCat(c)})` : `${c.categoria}: no autorizada, solo su tabla (${fPct(c.pct_tabla_solicitante)})`

const ChipD = ({ estado }) => {
  const e = EST_D[estado] || { l: estado, c: '#8b88a8', bg: '#f2f2f7', ic: '' }
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 800, color: e.c, background: e.bg, whiteSpace: 'nowrap' }}>{e.ic} {e.l}</span>
}
const Kpi = ({ l, v, c = C2, sub }) => (
  <div style={{ background: '#fff', border: '1px solid #eceaf6', borderRadius: 12, padding: '10px 12px' }}>
    <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '.04em', color: '#8b88a8' }}>{l}</div>
    <div style={{ fontSize: 19, fontWeight: 800, color: c, marginTop: 2 }}>{v}</div>
    {sub && <div style={{ fontSize: 11, color: '#8b88a8', marginTop: 1 }}>{sub}</div>}
  </div>
)
const Campo = ({ l, children, ayuda }) => (
  <div style={{ marginBottom: 11 }}>
    <label style={{ fontSize: 12, fontWeight: 700, color: '#3a3a3c', display: 'block', marginBottom: 4 }}>{l}</label>
    {children}
    {ayuda && <div style={{ fontSize: 11, color: '#8b88a8', marginTop: 3 }}>{ayuda}</div>}
  </div>
)
const Aviso = ({ tono = 'info', children }) => {
  const t = { info: ['#16213E', '#f3f6ff', '#dfe4fb'], ok: ['#1D7A3E', '#E8F7EE', '#c6ebd3'], warn: ['#B25E09', '#FFF4E5', '#FFD9A8'], err: ['#B91C1C', '#FEECEC', '#f8c9c9'] }[tono]
  return <div style={{ fontSize: 12.5, color: t[0], background: t[1], border: `1px solid ${t[2]}`, borderRadius: 9, padding: '8px 11px', marginBottom: 10, lineHeight: 1.45 }}>{children}</div>
}
const btn = (bg = `linear-gradient(135deg,${C1},${C2})`, color = '#fff') => ({ padding: '9px 15px', borderRadius: 9, background: bg, color, border: 'none', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' })
const btnSec = { padding: '9px 15px', borderRadius: 9, background: '#f2f2f7', color: '#3a3a3c', border: 'none', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }
const card = { background: '#fff', borderRadius: 14, border: '1px solid #eceaf6', marginBottom: 12 }
const tit = { padding: '10px 14px 6px', fontWeight: 800, fontSize: 12, textTransform: 'uppercase', letterSpacing: '.04em', color: '#8b88a8' }

// Ventana centrada en la pantalla, con margen y scroll interno: nunca queda cortada abajo.
// Se monta en <body> para que ningún contenedor de la app la recorte ni la desplace.
function Modal({ children, onClose, ancho = 620 }) {
  const cerrar = useRef(onClose)
  cerrar.current = onClose
  useEffect(() => {
    const previo = document.body.style.overflow
    document.body.style.overflow = 'hidden'            // la página de fondo no se mueve mientras la ventana está abierta
    return () => { document.body.style.overflow = previo }
  }, [])
  return createPortal(
    <div onClick={() => cerrar.current && cerrar.current()} data-sin-ayuda="1"
      style={{ position: 'fixed', inset: 0, background: 'rgba(20,18,30,.5)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'clamp(10px, 4vh, 40px) 12px', zIndex: 1000 }}>
      <div role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}
        style={{ background: '#fff', borderRadius: 18, boxShadow: '0 24px 70px rgba(20,18,30,.30)', padding: '18px 22px 22px', width: '100%', maxWidth: ancho, maxHeight: '100%', overflowY: 'auto', overscrollBehavior: 'contain' }}>
        {children}
      </div>
    </div>,
    document.body
  )
}
const Cerrar = ({ onClose }) => <button onClick={onClose} aria-label="Cerrar" style={{ width: 30, height: 30, borderRadius: 15, background: '#f2f2f7', border: 'none', fontSize: 14, cursor: 'pointer', color: '#8b88a8', flexShrink: 0 }}>✕</button>

// Nombre de la empresa de la competencia tal como se escribió, sin espacios de más
const limpiaEmpresa = t => String(t || '').trim().replace(/\s+/g, ' ')

/* ─── Perfil para descuentos (espejo de fn_com_desc_actor en la base) ─── */
// Sucursal que autoriza y ve el jefe de tienda: la de su ficha (especificación: "su sucursal")
export const sucDelJefe = perfil => perfil?.sucPropia || perfil?.vendedor?.sucursal_id || null
// Sucursal de una cotización según su oficina en Bsale
export const sucDeCot = (cot, sucursales) => {
  const off = String(cot?.office?.id ?? cot?.office_id ?? '')
  const s = (sucursales || []).find(x => x.bsale_office_id && String(x.bsale_office_id) === off)
  return s?.sucursal_id || cot?.sucursal_id || null
}
// Se pide descuento sobre cualquier cotización de la propia tienda (pedido de F. León, 04-dic-2026):
// en tienda la cotización puede quedar a nombre de quien estaba en el puesto, no de quien atiende
export const esCotDeMiTienda = (cot, perfil, sucursales) => !!perfil?.vendedor && !!sucDelJefe(perfil) && sucDeCot(cot, sucursales) === sucDelJefe(perfil)

export function perfilDescuento(perfil, prm, cu) {
  if (!perfil) return null
  if (perfil.rol === 'gerente') return 'gerente'
  // La base reconoce la ficha solo por usuario vinculado; una coincidencia por nombre no basta
  if (cu?.id && perfil.vendedor && perfil.vendedor.usuario_id !== cu.id) return null
  if (perfil.rol === 'jefe') return 'jefe'
  if (perfil.rol === 'coordinador') return prm?.coordinador_como === 'jefe' ? 'jefe' : 'ejecutivo'
  return perfil.vendedor ? 'ejecutivo' : null
}

/* ─── Catálogo: categorías, tramos y parámetros (caché corto) ─── */
let _cat = null, _catT = 0
async function leerCatalogo(forzar = false) {
  if (!forzar && _cat && Date.now() - _catT < 120000) return _cat
  const [c, t, p] = await Promise.all([
    supabase.from('com_desc_categorias').select('*').order('orden'),
    supabase.from('com_desc_tramos').select('*').order('categoria').order('desde'),
    supabase.from('com_desc_parametros').select('*').eq('id', 1).maybeSingle(),
  ])
  const err = c.error?.message || t.error?.message || p.error?.message || ''
  const r = { cats: c.data || [], tramos: t.data || [], prm: p.data || null, err }
  if (!err) { _cat = r; _catT = Date.now() }
  return r
}
function useCatalogo() {
  const [st, setSt] = useState(() => _cat ? { ..._cat, cargando: false } : { cats: [], tramos: [], prm: null, err: '', cargando: true })
  const recargar = async (forzar = true) => { const r = await leerCatalogo(forzar); setSt({ ...r, cargando: false }) }
  useEffect(() => { recargar(false) /* eslint-disable-next-line */ }, [])
  return { ...st, recargar }
}
export const tramoDe = (tramos, categoria, cantidad) => {
  const q = Math.floor(Number(cantidad) || 0)
  return (tramos || []).filter(t => t.categoria === categoria && Number(t.desde) <= q && (t.hasta === null || t.hasta === undefined || q <= Number(t.hasta)))
    .sort((a, b) => Number(b.desde) - Number(a.desde))[0] || null
}
const tramoTxt = t => t.hasta === null || t.hasta === undefined ? `${fNum(t.desde)} o más` : `${fNum(t.desde)} a ${fNum(t.hasta)}`

/* Sugerencia de categoría a partir del tipo de producto Bsale y el nombre.
   Solo sugiere: quien pide confirma la categoría. */
export function sugerirCategoria(tipo, producto) {
  const t = norm(tipo), n = norm(producto)
  if (/(^|\s)(2da|segunda)(\s|$)/.test(`${t} ${n}`) || t.includes('kit')) return null
  const es = (tp, re) => t === tp || (!t && re.test(n))
  if (t.includes('puerta interior') || (!t && /puerta interior/.test(n))) return /sinfon/.test(n) ? 'Puertas Interior 1era · Sinfonía' : 'Puertas Interior 1era'
  if (t.includes('puerta exterior') || (!t && /puerta exterior/.test(n))) return 'Puertas Exterior 1era'
  if (t.startsWith('marco') || (!t && /^marco/.test(n))) return 'Marcos de puertas'
  if (es('cerraduras', /cerradura/)) return 'Cerraduras'
  if (es('mamparas', /mampara/)) return 'Mamparas'
  if (es('porcelanato', /porcelanato/)) return 'Porcelanato'
  if (t === 'pisos' || (!t && /\bpiso\b/.test(n))) {
    if (/espuma|zocalo|guardapolvo|perfil|clic|adhesivo|nivelador/.test(n)) return null
    if (/\bspc\b/.test(n)) return 'Pisos SPC'
    if (/hidrof|waterproof|water proof|resistente al agua/.test(n)) return 'Pisos Flotantes Hidrófugos'
    return 'Pisos Flotantes'
  }
  if (es('siding', /^siding/)) return 'Siding metálico'
  if (es('wall panel', /^wall panel/)) return 'Wall Panel'
  if (/\b(panel|plancha) uv\b/.test(n) && !t.includes('perfil')) return 'Planchas UV'
  if (es('cielo', /^cielo/)) return 'Cielo'
  if (es('panel acustico', /panel acustico/)) return 'Panel acústico'
  if (es('separador de ambiente', /separador/)) return 'Separador de ambiente'
  if (es('piedra flex', /piedra flex/)) return 'Piedra flex'
  if (es('deck', /^deck/)) return /modular/.test(n) ? 'Deck' : 'Deck tabla'
  if (es('cortavista', /cortavista/)) return 'Cortavista'
  if (t === 'molduras y terminaciones') return 'Molduras y terminaciones'
  if (t === 'molduras') return 'Molduras'
  return null
}

// Producto sin categoría en la tabla (perfil de siding, espuma…): entra con la elegida que más se le parece
const catParecida = (l, elegidas) => {
  const t = norm(`${l.tipo} ${l.producto}`)
  return elegidas.find(c => norm(c).split(' ').some(p => p.length > 3 && t.includes(p.replace(/s$/, '')))) || elegidas[0] || ''
}

/* ─── Costo de los productos de una solicitud (margen de gerencia) ───
   Costo del ERP y, si falta, el del módulo Rentabilidad (última recepción, inventario, receta del kit).
   Un producto escrito a mano en Bsale trae un código propio que no está en el catálogo: se usa el costo
   del producto con ese mismo nombre y, si no hay, el gerente indica a cuál corresponde. */
const esAMano = sku => /^1[78]\d{14}$/.test(String(sku || ''))   // código que Bsale pone a un producto escrito a mano: la hora, en microsegundos
const patron = t => String(t || '').normalize('NFC').replace(/\s+/g, ' ').trim().replace(/[\\%_]/g, m => '\\' + m).replace(/[^\x20-\x7e]|\*/g, '_')   // tildes y comodines: cualquier carácter
async function costosDe(skus, sucursalId) {
  const m = {}
  if (!skus.length) return m
  const { data, error } = await supabase.from('v_inv_costo_sku').select('sku,costo_unit').in('sku', skus)
  if (error) throw error
  ;(data || []).forEach(x => { m[x.sku] = Number(x.costo_unit || 0) })   // 0: está en el catálogo, sin costo
  const faltan = skus.filter(k => !(m[k] > 0))
  if (faltan.length) {
    const { data: r } = await supabase.from('v_rent_costo_actual').select('sku,costo_unit').eq('sucursal_id', sucursalId).in('sku', faltan)
    ;(r || []).forEach(x => { if (Number(x.costo_unit) > 0) m[x.sku] = Number(x.costo_unit) })
  }
  return m
}
async function costosDeLineas(lineas, sucursalId) {
  const cs = await costosDe([...new Set(lineas.map(l => l.sku).filter(Boolean))], sucursalId)
  return Promise.all(lineas.map(async l => {
    if (cs[l.sku] > 0) return { costo: cs[l.sku] }
    if (cs[l.sku] === 0) return { enCatalogo: true }
    const { data } = await supabase.from('v_inv_costo_sku').select('sku,producto').ilike('producto', patron(l.producto)).limit(20)
    const iguales = (data || []).filter(x => norm(x.producto) === norm(l.producto))
    const ci = await costosDe(iguales.map(x => x.sku), sucursalId)
    const unicos = [...new Set(iguales.map(x => ci[x.sku]).filter(v => v > 0))]
    return unicos.length === 1 ? { costo: unicos[0], porNombre: true } : {}
  }))
}
// Productos del catálogo parecidos a un texto: comparten palabras y, sobre todo, la medida o el código del modelo
const conMedida = t => norm(t).replace(/(\d)\s*x\s*(?=\d)/g, '$1x')   // "50 X 100" → "50x100"
async function parecidos(texto, sucursalId, buscando) {
  const t = conMedida(texto), partes = t.split(/[^a-z0-9.,]+/).filter(Boolean)
  const medidas = (t.match(/\d+(?:[.,]\d+)?(?:x\d+(?:[.,]\d+)?)+/g) || []).flatMap(m => { const v = m.split('x'); return v.slice(1).map((x, i) => `${v[i]}x${x}`) })
  const palabras = partes.filter(w => /^[a-z]{3,}$/.test(w)), codigos = partes.filter(w => w.length > 3 && /^[a-z]+\d+[a-z]*$/.test(w)), numeros = partes.filter(w => /^\d{2,}$/.test(w))
  const largas = palabras.filter(w => w.length > 3), claves = largas.length ? largas : palabras
  const traer = async ws => {   // vocales y n como comodín: así calzan con o sin tilde o ñ
    let q = supabase.from('v_inv_costo_sku').select('sku,producto')
    ws.forEach(w => { q = q.ilike('producto', `%${w.replace(/[aeioun]/g, '_')}%`) })
    return (await q.limit(1000)).data || []
  }
  const calza = (ws, n) => ws.filter(w => n.includes(w)).length
  const puntos = x => { const n = conMedida(x.producto); return calza(palabras, n) + calza(numeros, n) + 3 * (calza(medidas, n) + calza(codigos, n)) }
  const ordenar = xs => [...new Map(xs.map(x => [x.sku, { puntos: puntos(x), ...x }])).values()].sort((x, y) => y.puntos - x.puntos || String(x.producto).localeCompare(String(y.producto)))
  let lista = ordenar((await Promise.all([claves.slice(0, 2), codigos.slice(0, 1)].filter(ws => ws.length).map(traer))).flat())
  if (!(lista[0]?.puntos > 1) && claves.length > 1) lista = ordenar(await traer(claves.slice(0, 1)))
  if (!lista.length && buscando && /^[\w-]{4,}$/.test(texto.trim())) lista = ordenar(((await supabase.from('v_inv_costo_sku').select('sku,producto').ilike('sku', `%${patron(texto)}%`).limit(20)).data || []).map(x => ({ ...x, puntos: 9 })))
  const minimo = buscando ? 1 : Math.max(2, (lista[0]?.puntos || 0) * 0.9)
  const top = lista.filter(x => x.puntos >= minimo).slice(0, 6), cs = await costosDe(top.map(x => x.sku), sucursalId)
  return top.map(x => ({ ...x, costo: cs[x.sku] || 0 }))
}

/* ─── Contador para la pestaña: lo que espera una acción tuya ─── */
export function useDescPendientes({ cu, perfil }) {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!cu?.id) return undefined
    let vivo = true
    const contar = async () => {
      try {
        const cat = await leerCatalogo(false)
        const pd = perfilDescuento(perfil, cat.prm, cu)
        const { data, error } = await supabase.from('com_desc_solicitudes')
          .select('id,estado,sucursal_id,solicitante_id,vence_at').in('estado', ABIERTAS).limit(500)
        if (error || !vivo) return
        let k = 0
        ;(data || []).forEach(s => {
          const mia = s.solicitante_id === cu.id
          if (mia && (s.estado === 'aprobada' || s.estado === 'vencida')) k++
          else if (!mia && pd === 'gerente' && s.estado === 'pendiente_gerente') k++
          else if (!mia && pd === 'jefe' && s.estado === 'pendiente_jefe' && s.sucursal_id === sucDelJefe(perfil)) k++
        })
        setN(k)
      } catch (e) { /* sin módulo aún: sin contador */ }
    }
    contar()
    const t = setInterval(contar, 60000)
    return () => { vivo = false; clearInterval(t) }
  }, [cu?.id, perfil?.rol, sucDelJefe(perfil)])
  return n
}

/* ═══════════════════════════════════════════════════════════════════════════
   PEDIR DESCUENTO (formulario único; la sección de competencia aparece sola)
   ═══════════════════════════════════════════════════════════════════════════ */
export function SheetPedirDescuento({ cot, cu, perfil, onClose, onCreada, onIrDescuentos }) {
  const { cats, tramos, prm, err: errCat } = useCatalogo()
  const perfilD = perfilDescuento(perfil, prm, cu)
  const catsAct = useMemo(() => cats.filter(c => c.activo), [cats])
  const [lineas, setLineas] = useState(null)
  const [errLineas, setErrLineas] = useState('')
  const [manual, setManual] = useState(false)
  const [elegidas, setElegidas] = useState([])   // categorías de la solicitud
  const [asig, setAsig] = useState({})           // producto marcado (detalle_id) → categoría con que entra ('' = falta elegirla)
  const [porCat, setPorCat] = useState({})       // lo escrito a mano en cada categoría: cant, lista (sin Bsale) y pct
  const [pctTxt, setPctTxt] = useState('')       // % para todas; porCat[c].pct lo cambia en una
  const [motivo, setMotivo] = useState('tabla_jefatura')
  const [comp, setComp] = useState({ empresa: '', rut: '', fecha: hoyCL(), archivo: null, productos: '', precio: '', despacho: null, instalacion: null, plazo: '' })
  const setC = (k, v) => setComp(p => ({ ...p, [k]: v }))
  const [comentario, setComentario] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [err, setErr] = useState('')
  const [creada, setCreada] = useState(null)

  // Líneas de la cotización desde Bsale + tipo de producto del maestro del ERP
  useEffect(() => {
    let vivo = true
    ;(async () => {
      try {
        const { data, error } = await supabase.functions.invoke('com-descuentos', { body: { accion: 'cot_detalle', doc_id: cot.id } })
        if (error) {
          let det = error.message
          try { const j = await error.context?.json?.(); if (j?.error) det = j.error } catch (e) { /* sin detalle */ }
          throw new Error(det)
        }
        if (!data?.ok) throw new Error(data?.error || 'Bsale no respondió')
        let ls = data.lineas || []
        const skus = [...new Set(ls.map(l => l.sku).filter(Boolean))]
        if (skus.length) {
          const [tp, sg] = await Promise.all([
            supabase.from('v_inv_costo_sku').select('sku,tipo_producto').in('sku', skus),
            supabase.from('log_sku_segunda').select('sku').in('sku', skus).eq('activo', true),
          ])
          const mt = {}; (tp.data || []).forEach(x => { mt[x.sku] = x.tipo_producto || '' })
          const ms = new Set((sg.data || []).map(x => x.sku))
          ls = ls.map(l => ({ ...l, tipo: mt[l.sku] || '', descontinuado: ms.has(l.sku), aMano: esAMano(l.sku) && !tp.error && mt[l.sku] === undefined }))
        }
        ls = ls.map(l => ({ ...l, sugerida: sugerirCategoria(l.tipo, l.producto), segunda: !!l.descontinuado || /(2DA|SEGUNDA)/i.test(`${l.tipo || ''} ${l.producto || ''}`) }))
        if (vivo) setLineas(ls)
      } catch (e) {
        if (vivo) { setErrLineas(String(e?.message || e)); setLineas([]); setManual(true) }
      }
    })()
    return () => { vivo = false }
  }, [cot.id])

  // Categorías que trae la cotización, la de mayor monto primero
  const apta = l => !l.segunda && Number(l.total_lista) > 0
  const catTabla = l => catsAct.some(c => c.categoria === l.sugerida) ? l.sugerida : ''
  const enCot = useMemo(() => {
    const m = {}
    ;(lineas || []).forEach(l => { const c = apta(l) && catTabla(l); if (c) m[c] = (m[c] || 0) + Number(l.total_lista) })
    return Object.entries(m).map(([c, lista]) => ({ c, lista })).sort((x, y) => y.lista - x.lista)
    // eslint-disable-next-line
  }, [lineas, catsAct])

  const mod = (c, v) => setPorCat(p => ({ ...p, [c]: { ...p[c], ...v } }))
  // Al agregar una categoría se marcan solos sus productos, y los que esperaban categoría
  const agregarCat = cs => {
    const nuevas = [].concat(cs).filter(c => c && !elegidas.includes(c))
    if (!nuevas.length) return
    const n = { ...asig }
    ;(lineas || []).forEach(l => {
      if (n[l.detalle_id] === '') n[l.detalle_id] = catParecida(l, nuevas)
      else if (n[l.detalle_id] === undefined && apta(l) && nuevas.includes(l.sugerida)) n[l.detalle_id] = l.sugerida
    })
    setAsig(n); setElegidas([...elegidas, ...nuevas])
  }
  const quitarCat = c => {
    setElegidas(elegidas.filter(x => x !== c))
    setAsig(Object.fromEntries(Object.entries(asig).filter(([, v]) => v !== c)))
    setPorCat(p => { const r = { ...p }; delete r[c]; return r })
  }
  // Marca un producto con su categoría, la cambia o lo desmarca (c = undefined). Una categoría sin productos sale de la solicitud
  const marcar = (l, c) => {
    const antes = asig[l.detalle_id], n = { ...asig }
    if (c === undefined) delete n[l.detalle_id]; else n[l.detalle_id] = c
    const sale = antes && !Object.values(n).includes(antes)
    setAsig(n)
    setElegidas([...elegidas.filter(x => !(sale && x === antes)), ...(c && !elegidas.includes(c) ? [c] : [])])
    setPorCat(p => {   // cambió lo marcado: la cantidad vuelve a salir de Bsale
      const r = { ...p }
      ;[antes, c].forEach(x => { if (x && r[x]) r[x] = { ...r[x], cantEditada: false } })
      if (sale) delete r[antes]
      return r
    })
  }
  const alternar = l => {
    if (asig[l.detalle_id] !== undefined) { marcar(l); return }
    const espera = elegidas.find(c => !Object.values(asig).includes(c))   // elegida a mano y aún sin productos
    marcar(l, espera || catTabla(l) || catParecida(l, elegidas))
  }
  const pctParaTodas = v => { setPctTxt(v); setPorCat(p => Object.fromEntries(Object.entries(p).map(([c, x]) => [c, { ...x, pct: undefined }]))) }
  // Parte con la categoría de mayor monto; las demás se agregan con un clic
  useEffect(() => {
    if (lineas && catsAct.length && !elegidas.length && enCot[0]) agregarCat(enCot[0].c)
    // eslint-disable-next-line
  }, [lineas, catsAct.length])

  // Una fila por categoría: su cantidad, su tramo de la tabla, su precio de lista y su %
  const filas = elegidas.map(nombre => {
    const cat = catsAct.find(c => c.categoria === nombre) || { unidad: '' }
    const x = porCat[nombre] || {}
    const ls = (lineas || []).filter(l => asig[l.detalle_id] === nombre)
    const suma = k => ls.reduce((t, l) => t + Number(l[k] || 0), 0)
    const factor = cat.factor_bsale !== null && cat.factor_bsale !== undefined ? Number(cat.factor_bsale) : null
    const qtyBsale = suma('cantidad')
    const cantSug = !manual && factor ? Math.round((qtyBsale / factor) * 100) / 100 : null
    const cantidad = (x.cantEditada || cantSug === null) ? numIn(x.cant) : cantSug
    const lista = manual ? montoIn(x.lista) : suma('total_lista')
    const tr = tramoDe(tramos, nombre, cantidad)
    const pctJefe = Number(tr?.pct_jefe || 0)
    const tabla = perfilD === 'jefe' ? pctJefe : Number(tr?.pct_ejecutivo || 0)
    const pctEsc = x.pct ?? pctTxt
    const pct = numIn(pctEsc)
    return { nombre, cat, x, ls, factor, qtyBsale, cantSug, cantidad, lista, tr, pctJefe, tabla, pctEsc, pct, desc: lista * pct / 100, descActual: suma('descuento_total'),
      enTabla: pct > 0 && cantidad > 0 && pct <= tabla, ajenas: ls.filter(l => l.sugerida !== nombre) }
  })
  const varias = filas.length > 1
  const total = k => filas.reduce((t, f) => t + f[k], 0)
  const precioLista = total('lista'), descPedido = total('desc')
  const pct = precioLista > 0 ? Math.round((descPedido / precioLista) * 10000) / 100 : 0
  const pctParejo = filas.every(f => f.pctEsc === filas[0].pctEsc)
  const sinCat = (lineas || []).filter(l => asig[l.detalle_id] === '')
  const topeJ = Number(prm?.tope_comp_jefe ?? 10)
  const topeG = Number(prm?.tope_comp_gerente ?? 20)
  const diasComp = Number(prm?.dias_cot_competencia ?? 15)
  const compPrecio = montoIn(comp.precio)
  const pctComp = motivo === 'competencia' && compPrecio > 0 && precioLista > 0 ? Math.round((1 - compPrecio / precioLista) * 10000) / 100 : null
  const selAMano = (lineas || []).filter(l => l.aMano && asig[l.detalle_id] !== undefined)

  // La resuelve quien pueda autorizar todas las que pasan la tabla de quien pide
  let destino = null, bloqueo = ''
  if (filas.length && filas.every(f => f.pct > 0 && f.cantidad > 0)) {
    const fuera = filas.filter(f => !f.enTabla)
    if (!fuera.length) bloqueo = varias ? 'Todo lo que pides está dentro de tu tabla: aplícalo directo en Bsale, sin solicitud.'
      : `Está dentro de tu tabla (${fPct(filas[0].tabla)} para ${fNum(filas[0].cantidad)} ${filas[0].cat.unidad}): aplícalo directo en Bsale, sin solicitud.`
    else if (motivo === 'competencia' && fuera.some(f => f.pct > topeG)) bloqueo = perfilD === 'jefe' ? `Por precio de la competencia se autoriza hasta ${fPct(topeG)}.` : 'Ese % pasa lo que se autoriza por precio de la competencia: pide uno menor.'   // el ejecutivo no necesita conocer los topes
    else destino = perfilD === 'ejecutivo' && fuera.every(f => f.pct <= (motivo === 'competencia' ? topeJ : f.pctJefe)) ? 'jefe' : 'gerente'
  }
  const slaTxt = m => (Number(m) % 60 === 0 ? `${Number(m) / 60} ${Number(m) === 60 ? 'hora' : 'horas'}` : `${m} minutos`)
  const destinoTxt = destino === 'jefe' ? `Jefe de tienda · plazo de respuesta ${slaTxt(prm?.sla_jefe_min ?? 30)}` : destino === 'gerente' ? `Gerente comercial · plazo de respuesta ${slaTxt(prm?.sla_gerente_min ?? 60)}` : ''

  const validar = () => {
    if (!perfilD) return 'Tu usuario no está vinculado a un vendedor de Bsale. Pide a gerencia comercial que active tu ficha.'
    if (perfilD === 'gerente') return 'El gerente comercial aplica el descuento directo en Bsale: no necesita pedir autorización.'
    if ((lineas || []).some(l => l.segunda && asig[l.detalle_id] !== undefined)) return 'Los productos de segunda selección o descontinuados no tienen descuento: desmárcalos.'
    if (sinCat.length) return `Elige la categoría de ${sinCat.map(l => l.producto).slice(0, 2).join(' y ')}${sinCat.length > 2 ? ` y ${sinCat.length - 2} más` : ''}, en la lista de productos.`
    if (!filas.length) return 'Elige al menos una categoría de la tabla.'
    for (const f of filas) {
      const de = varias ? ` de ${f.nombre}` : ''
      if (!manual && !f.ls.length) return varias ? `Marca los productos de ${f.nombre} o quítala de la solicitud.` : 'Marca los productos de la cotización que entran en la solicitud.'
      if (!(f.cantidad > 0)) return `Ingresa la cantidad${de} en ${f.cat.unidad}.`
      if (!(f.lista > 0)) return `Falta el precio de lista con IVA${de}.`
      if (!(f.pct > 0)) return varias ? `Ingresa el % de descuento en ${f.nombre}.` : 'Ingresa el % de descuento que pides.'
    }
    if (bloqueo) return bloqueo
    if (motivo === 'competencia') {
      if (!limpiaEmpresa(comp.empresa)) return 'Escribe el nombre de la empresa de la competencia.'
      if (!comp.archivo) return 'Adjunta la cotización de la competencia (PDF o imagen).'
      if (!comp.fecha) return 'Indica la fecha de su cotización.'
      const dias = Math.round((new Date(hoyCL() + 'T12:00:00') - new Date(comp.fecha + 'T12:00:00')) / 86400000)
      if (dias < 0) return 'La fecha de su cotización no puede ser futura.'
      if (dias > diasComp) return `Su cotización tiene más de ${diasComp} días: pide una actualizada.`
      if (!(compPrecio > 0)) return 'Ingresa el precio con IVA de la competencia.'
      if (!(pctComp > 0)) return 'La competencia no está más barata que nuestro precio de lista.'
      if (comp.despacho === null || comp.instalacion === null) return 'Indica si su precio incluye despacho e instalación.'
    }
    return ''
  }

  const enviar = async () => {
    setErr('')
    const v = validar()
    if (v) { setErr(v); return }
    setEnviando(true)
    let path = null, creadaOk = false
    try {
      let nombreArch = null
      if (motivo === 'competencia') {
        const f = comp.archivo
        if (f.size > 10 * 1024 * 1024) throw new Error('El archivo pesa más de 10 MB.')
        const ext = ((f.name || '').split('.').pop() || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '') || 'pdf'
        path = `${nuevoId()}/cotizacion_competencia.${ext}`
        nombreArch = f.name || null
        const { error: eUp } = await supabase.storage.from('com-descuentos').upload(path, f, { contentType: f.type || undefined, upsert: false })
        if (eUp) throw new Error('No se pudo subir el archivo: ' + eUp.message)
      }
      const orden = [...filas].sort((x, y) => y.lista - x.lista)
      const p = {
        cot_id: cot.id, precio_fuente: manual ? 'manual' : 'bsale', motivo, comentario: comentario.trim() || null,
        categorias: orden.map(f => ({ categoria: f.nombre, cantidad: f.cantidad, precio_lista: f.lista, pct_pedido: f.pct })),
        lineas: orden.flatMap(f => f.ls.map(l => ({ categoria: f.nombre, sku: l.sku, producto: l.producto, variante: l.variante, tipo: l.tipo, sugerida: l.sugerida || null, cantidad: l.cantidad,
          precio_lista_unit: l.precio_lista_unit, total_lista: l.total_lista, descuento_pct: l.descuento_pct, total: l.total }))),
      }
      if (motivo === 'competencia') Object.assign(p, {
        comp_empresa: limpiaEmpresa(comp.empresa), comp_rut: comp.rut.trim() || null,
        comp_fecha: comp.fecha, comp_archivo_path: path, comp_archivo_nombre: nombreArch, comp_productos: comp.productos.trim() || null,
        comp_precio: compPrecio, comp_incluye_despacho: comp.despacho, comp_incluye_instalacion: comp.instalacion, comp_plazo_entrega: comp.plazo.trim() || null,
      })
      const { data, error } = await supabase.rpc('com_desc_crear', { p })
      if (error) throw new Error(error.message)
      creadaOk = true
      setCreada(data)
      if (onCreada) onCreada(data)
    } catch (e) {
      setErr(String(e?.message || e))
      // La solicitud no se creó: no dejar el archivo de la competencia suelto en el almacenamiento
      if (path && !creadaOk) supabase.storage.from('com-descuentos').remove([path]).then(() => {}, () => {})
    } finally { setEnviando(false) }
  }

  if (creada) return (
    <Modal onClose={onClose} ancho={520}>
      <div style={{ textAlign: 'center', padding: '6px 4px 4px' }}>
        <div style={{ fontSize: 34 }}>📨</div>
        <div style={{ fontSize: 18, fontWeight: 800, marginTop: 4 }}>Solicitud {sd(creada.numero)} enviada</div>
        <div style={{ fontSize: 13, color: '#5a5a6e', marginTop: 6 }}>
          {catsDe(creada).map(c => `${fPct(c.pct_pedido)} en ${c.categoria}`).join(' + ')} · cotización #{creada.cot_numero}
        </div>
        <div style={{ margin: '14px 0', display: 'inline-block' }}><ChipD estado={creada.estado} /></div>
        <Aviso tono="info">
          Le llegó un correo a {creada.estado === 'pendiente_jefe' ? 'tu jefe de tienda' : 'gerencia comercial'}. Cuando la resuelvan te llega un correo y la ves en <b>Descuentos</b>.
          Aprobada, vale {prm?.vigencia_horas ?? 24} horas: aplícala en Bsale y ciérrala con el N° de boleta o factura.
        </Aviso>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
          {onIrDescuentos && <button onClick={onIrDescuentos} style={btn()}>Ver en Descuentos</button>}
          <button onClick={onClose} style={btnSec}>Cerrar</button>
        </div>
      </div>
    </Modal>
  )

  return (
    <Modal onClose={onClose} ancho={860}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 800 }}>🏷️ Pedir descuento · cotización #{cot.number}</div>
          <div style={{ fontSize: 12, color: '#8b88a8', marginTop: 2 }}>{cot.cliente?.name || 'Sin cliente'} · {fmt(cot.total)} · {fechaCorta(cot.date)} · {cot.seller?.name || '—'}</div>
        </div>
        <Cerrar onClose={onClose} />
      </div>
      {errCat && <Aviso tono="err">El módulo de descuentos aún no está instalado en la base ({errCat}).</Aviso>}
      {!perfilD && <Aviso tono="warn">Tu usuario no está vinculado a un vendedor de Bsale: no puedes pedir descuentos. Pide a gerencia comercial que active tu ficha.</Aviso>}
      {perfilD === 'gerente' && <Aviso tono="info">Como gerente comercial aplicas el descuento directo en Bsale: no necesitas pedir autorización.</Aviso>}

      {/* 1 · Productos de la cotización */}
      <div style={{ fontSize: 12, fontWeight: 800, color: '#3a3a3c', margin: '6px 0 6px' }}>1 · Productos de la cotización</div>
      {lineas === null ? <div style={{ fontSize: 12.5, color: '#8b88a8', padding: '10px 0' }}>Trayendo la cotización desde Bsale…</div>
        : manual ? (
          <Aviso tono="warn">
            No se pudo leer la cotización en Bsale{errLineas ? ` (${errLineas})` : ''}. Elige las categorías e ingresa la cantidad y el precio de lista con IVA a mano: la solicitud quedará marcada como "precio ingresado a mano" para quien la apruebe.
          </Aviso>
        ) : (
          <div style={{ border: '1px solid #eceaf6', borderRadius: 10, overflow: 'auto', maxHeight: 230, marginBottom: 10 }}>
            <table className="com" data-orden-propio="1">
              <thead><tr><th style={{ width: 28 }}></th><th>Producto</th><th>Categoría</th><th style={{ textAlign: 'right' }}>Cant.</th><th style={{ textAlign: 'right' }}>Lista c/IVA</th><th style={{ textAlign: 'right' }}>Desc. en Bsale</th></tr></thead>
              <tbody>
                {lineas.map(l => {
                  const sinPrecio = !(Number(l.total_lista) > 0)
                  const con = asig[l.detalle_id], marcado = con !== undefined
                  return (
                    <tr key={l.detalle_id} className={sinPrecio ? undefined : 'click'} onClick={() => !sinPrecio && alternar(l)} style={{ opacity: sinPrecio ? 0.5 : 1, background: marcado ? '#5856D610' : undefined }}>
                      <td><input type="checkbox" checked={marcado} disabled={sinPrecio} onChange={() => alternar(l)} onClick={e => e.stopPropagation()} /></td>
                      <td style={{ maxWidth: 300 }}>
                        <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.producto}{l.variante && !/^\d+$/.test(l.variante) ? ` · ${l.variante}` : ''}</div>
                        <div style={{ fontSize: 10.5, color: l.segunda ? '#B91C1C' : '#8b88a8' }}>{l.aMano ? 'escrito a mano en Bsale, sin código del catálogo' : l.sku}{l.tipo ? ` · ${l.tipo}` : ''}{l.segunda ? ' · 2da selección / descontinuado: sin descuento' : ''}{sinPrecio ? ' · sin precio (promoción)' : ''}</div>
                      </td>
                      <td style={{ fontSize: 11, color: '#5a5a6e' }}>{!marcado ? (l.sugerida || '—') : (
                        <select value={con} onChange={e => marcar(l, e.target.value)} onClick={e => e.stopPropagation()} aria-label={`Categoría de ${l.producto}`} title="Categoría con que entra en la solicitud"
                          style={{ maxWidth: 190, padding: '3px 4px', borderRadius: 6, border: con ? '1px solid #dcd9f2' : '1px solid #B25E09', background: '#fff', color: con ? C2 : '#B25E09', fontSize: 11.5, fontWeight: 700, cursor: 'pointer' }}>
                          {!con && <option value="">Elige la categoría…</option>}
                          {catsAct.map(c => <option key={c.categoria} value={c.categoria}>{c.categoria}</option>)}
                        </select>
                      )}</td>
                      <td style={{ textAlign: 'right' }}>{fNum(l.cantidad)}</td>
                      <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(l.total_lista)}</td>
                      <td style={{ textAlign: 'right', color: Number(l.descuento_pct) > 0 ? '#B25E09' : '#c9c7dd' }}>{Number(l.descuento_pct) > 0 ? fPct(l.descuento_pct) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

      {/* 2 · Categorías: una o varias, cada una con su cantidad y su tramo */}
      <div style={{ fontSize: 12, fontWeight: 800, color: '#3a3a3c', margin: '6px 0 6px' }}>2 · Categorías <span style={{ fontWeight: 500, color: '#8b88a8' }}>· elige una o varias; cada una usa su propio tramo de la tabla</span></div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
        {[...enCot, ...elegidas.filter(c => !enCot.some(x => x.c === c)).map(c => ({ c }))].map(({ c, lista }) => {
          const on = elegidas.includes(c)
          return (
            <button key={c} type="button" role="checkbox" aria-checked={on} onClick={() => on ? quitarCat(c) : agregarCat(c)}
              style={{ padding: '7px 11px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: on ? `2px solid ${C1}` : '1px dashed #c9c7dd', background: on ? '#5856D612' : '#fff', color: on ? C2 : '#5a5a6e' }}>
              {on ? '✓' : '＋'} {c}{lista ? <span style={{ fontWeight: 500 }}> · {fmt(lista)}</span> : null}
            </button>
          )
        })}
        {enCot.length > 1 && enCot.some(x => !elegidas.includes(x.c)) && (
          <button type="button" onClick={() => agregarCat(enCot.map(x => x.c))} style={{ padding: '7px 11px', borderRadius: 8, fontSize: 12.5, fontWeight: 800, cursor: 'pointer', border: 'none', background: '#eceaf6', color: C2 }}>Todas ({enCot.length})</button>
        )}
        <select className="com-inp" aria-label="Agregar otra categoría" value="" onChange={e => agregarCat(e.target.value)} style={{ width: 148, padding: '7px 8px', fontSize: 12.5, color: '#5a5a6e' }}>
          <option value="">{enCot.length || elegidas.length ? 'Otra categoría…' : 'Elige la categoría…'}</option>
          {catsAct.filter(c => !elegidas.includes(c.categoria) && !enCot.some(x => x.c === c.categoria)).map(c => <option key={c.categoria} value={c.categoria}>{c.categoria}</option>)}
        </select>
      </div>
      {selAMano.length > 0 && <Aviso tono="warn">{selAMano.length === 1 ? 'Está escrito a mano en la cotización, sin código del catálogo' : 'Están escritos a mano en la cotización, sin código del catálogo'}: {selAMano.slice(0, 2).map(l => String(l.producto || '').trim()).join(', ')}{selAMano.length > 2 ? '…' : ''}. Elige el producto del catálogo en Bsale: así gerencia puede revisar el costo y responder antes.</Aviso>}
      {filas.length > 0 && (
        <div style={{ border: '1px solid #eceaf6', borderRadius: 10, overflow: 'auto', marginBottom: 10 }}>
          <table className="com" data-orden-propio="1">
            <thead><tr><th>Categoría</th><th>Cantidad</th><th style={{ textAlign: 'right' }}>Lista c/IVA</th><th style={{ textAlign: 'right' }}>Tu tabla</th><th style={{ textAlign: 'right' }}>% pedido</th><th style={{ textAlign: 'right' }}>Descuento</th></tr></thead>
            <tbody>
              {filas.map(f => {
                const chico = { fontSize: 10.5, color: '#8b88a8', fontWeight: 500 }
                const pctCot = f.lista > 0 && !manual ? Math.round((f.descActual / f.lista) * 10000) / 100 : 0
                return (
                  <tr key={f.nombre}>
                    <td style={{ fontWeight: 800 }}>{f.nombre}{f.cat.nota && <div style={chico}>{f.cat.nota}</div>}
                      {!manual && !f.ls.length && <div style={{ ...chico, color: '#B25E09', fontWeight: 700 }}>Marca sus productos en la lista</div>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <input className="com-inp" inputMode="decimal" aria-label={`Cantidad de ${f.nombre}`} value={(f.x.cantEditada || f.cantSug === null) ? (f.x.cant ?? '') : String(f.cantSug)}
                        onChange={e => mod(f.nombre, { cant: e.target.value, cantEditada: true })} style={{ width: 78, padding: '6px 8px' }} /> {f.cat.unidad}
                      {!manual && f.factor && f.factor !== 1 && <div style={chico}>{fNum(f.qtyBsale)} en Bsale ÷ {fNum(f.factor)} = {fNum(f.cantSug)}</div>}
                      {!manual && f.factor === null && <div style={chico}>Bsale vende por unidad: ingrésala en {f.cat.unidad}</div>}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                      {manual ? <input className="com-inp" inputMode="numeric" aria-label={`Precio de lista de ${f.nombre}`} value={f.x.lista ?? ''} onChange={e => mod(f.nombre, { lista: e.target.value })} placeholder="$" style={{ width: 120, padding: '6px 8px', textAlign: 'right' }} /> : fmt(f.lista)}
                      {pctCot > 0 && <div style={chico}>ya trae {fPct(pctCot)} de descuento</div>}
                    </td>
                    <td style={{ textAlign: 'right' }}>{f.cantidad > 0 ? <><b>{fPct(f.tabla)}</b><div style={{ ...chico, whiteSpace: 'nowrap' }}>{f.tr ? tramoTxt(f.tr) : 'bajo el primer tramo'}</div></> : '—'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 800 }}>
                      {varias ? <input className="com-inp" inputMode="decimal" aria-label={`% pedido en ${f.nombre}`} value={f.pctEsc} onChange={e => mod(f.nombre, { pct: e.target.value })} placeholder="%" style={{ width: 66, padding: '6px 8px', textAlign: 'right', fontWeight: 800 }} /> : f.pct > 0 ? fPct(f.pct) : '—'}
                      {varias && f.enTabla && <div style={{ ...chico, color: '#1D7A3E', whiteSpace: 'nowrap' }}>dentro de tu tabla</div>}
                    </td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{f.desc > 0 ? fmt(f.desc) : '—'}</td>
                  </tr>
                )
              })}
              {varias && (
                <tr style={{ background: '#faf9ff', fontWeight: 800 }}>
                  <td colSpan={2}>Total de la solicitud</td><td style={{ textAlign: 'right' }}>{fmt(precioLista)}</td><td></td>
                  <td style={{ textAlign: 'right' }}>{pct > 0 ? fPct(pct) : '—'}</td><td style={{ textAlign: 'right' }}>{descPedido > 0 ? fmt(descPedido) : '—'}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {filas.filter(f => f.ajenas.length > 0).map(f => <Aviso key={f.nombre} tono="warn">{f.ajenas.length === 1 ? 'Un producto marcado no parece' : `${f.ajenas.length} productos marcados no parecen`} de {f.nombre} ({f.ajenas.slice(0, 2).map(l => l.producto).join(', ')}{f.ajenas.length > 2 ? '…' : ''}). Si {f.ajenas.length === 1 ? 'va' : 'van'} en otra categoría, cámbiala en la lista de productos: de eso depende el tramo, y quien aprueba verá esta advertencia.</Aviso>)}
      {filas.filter(f => f.cantSug !== null && f.x.cantEditada && f.cantidad > 0 && Math.abs(f.cantidad - f.cantSug) > 0.01).map(f => <Aviso key={f.nombre} tono="warn">Cambiaste la cantidad{varias ? ` de ${f.nombre}` : ''}: la cotización trae {fNum(f.cantSug)} {f.cat.unidad} y pides con {fNum(f.cantidad)}. Quien aprueba verá las dos.</Aviso>)}

      {/* 3 · Descuento y motivo */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(150px,200px) 1fr', gap: '0 12px', alignItems: 'start' }}>
        <Campo l={varias ? '% de descuento para todas' : '% de descuento pedido'} ayuda={varias ? 'O uno por uno, en la tabla.' : null}>
          <input className="com-inp" inputMode="decimal" value={pctParejo ? (filas[0]?.pctEsc ?? pctTxt) : ''} onChange={e => pctParaTodas(e.target.value)} placeholder={pctParejo ? 'Ej: 8' : 'Distintos'} style={{ fontWeight: 800, fontSize: 15 }} />
        </Campo>
        <Campo l="Motivo">
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {Object.entries(MOTIVO_D).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setMotivo(k)} style={{ padding: '8px 12px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: motivo === k ? `2px solid ${C1}` : '1px solid #e0def0', background: motivo === k ? '#5856D612' : '#fff', color: motivo === k ? C2 : '#5a5a6e' }}>{l}</button>
            ))}
          </div>
        </Campo>
      </div>

      {motivo === 'competencia' && (
        <div style={{ border: '1px solid #FFD9A8', background: '#FFFCF7', borderRadius: 12, padding: '10px 12px 2px', marginBottom: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: '#B25E09', marginBottom: 8 }}>Cotización de la competencia</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: '0 12px' }}>
            <Campo l="Empresa">
              <input className="com-inp" value={comp.empresa} onChange={e => setC('empresa', e.target.value)} maxLength={80} placeholder="Escribe el nombre de la empresa" />
            </Campo>
            <Campo l="RUT de la empresa"><input className="com-inp" value={comp.rut} onChange={e => setC('rut', e.target.value)} placeholder="76.123.456-7" /></Campo>
            <Campo l={`Fecha de su cotización (${diasComp} días o menos)`}><input type="date" className="com-inp" value={comp.fecha} max={hoyCL()} onChange={e => setC('fecha', e.target.value)} /></Campo>
            <Campo l="Archivo de su cotización (PDF o imagen)">
              <input type="file" accept="application/pdf,image/*" onChange={e => setC('archivo', e.target.files?.[0] || null)} style={{ fontSize: 12 }} />
            </Campo>
            <Campo l="Precio con IVA de la competencia"><input className="com-inp" inputMode="numeric" value={comp.precio} onChange={e => setC('precio', e.target.value)} placeholder="$" /></Campo>
            <Campo l="Plazo de entrega"><input className="com-inp" value={comp.plazo} onChange={e => setC('plazo', e.target.value)} placeholder="Ej: 5 días hábiles" /></Campo>
          </div>
          <Campo l="Productos que cotizó"><input className="com-inp" value={comp.productos} onChange={e => setC('productos', e.target.value)} placeholder="Qué productos y cantidades incluye su precio" /></Campo>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginBottom: 10 }}>
            {[['despacho', 'Incluye despacho'], ['instalacion', 'Incluye instalación']].map(([k, l]) => (
              <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
                <span style={{ fontWeight: 700 }}>{l}:</span>
                {[[true, 'Sí'], [false, 'No']].map(([v, t]) => (
                  <button key={t} type="button" onClick={() => setC(k, v)} style={{ padding: '5px 11px', borderRadius: 7, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: comp[k] === v ? `2px solid ${C1}` : '1px solid #e0def0', background: comp[k] === v ? '#5856D612' : '#fff' }}>{t}</button>
                ))}
              </div>
            ))}
          </div>
          {pctComp !== null && (
            <div style={{ fontSize: 12.5, marginBottom: 10, color: pctComp > 0 ? '#16213E' : '#B91C1C' }}>
              La competencia está <b>{fPct(pctComp)}</b> {pctComp > 0 ? 'más barata' : '(no más barata)'} que nuestro precio de lista ({fmt(compPrecio)} contra {fmt(precioLista)}).
              {pctComp > 0 && pct > pctComp ? <span style={{ color: '#B25E09', fontWeight: 700 }}> Pides más de lo necesario para igualarla.</span> : null}
            </div>
          )}
        </div>
      )}

      <Campo l="Comentario (opcional)">
        <textarea className="com-inp" rows={2} value={comentario} onChange={e => setComentario(e.target.value)} placeholder="Contexto para quien aprueba: cliente frecuente, obra, volumen futuro…" style={{ resize: 'vertical' }} />
      </Campo>

      {/* Resumen y destino */}
      {descPedido > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 8, marginBottom: 10 }}>
          <Kpi l="Descuento pedido" v={fmt(descPedido)} sub={varias ? `${fPct(pct)} de ${fmt(precioLista)}` : fPct(pct)} />
          <Kpi l="Precio final c/IVA" v={fmt(precioLista - descPedido)} c="#1D7A3E" />
          <Kpi l="Va a" v={bloqueo ? '—' : destino === 'jefe' ? 'Jefe de tienda' : destino === 'gerente' ? 'Gerente' : '—'} c={destino === 'gerente' ? '#9A3412' : C2} sub={bloqueo ? null : destinoTxt.split('·')[1]} />
        </div>
      )}
      {bloqueo && <Aviso tono="warn">{bloqueo}</Aviso>}
      <div style={{ fontSize: 11, color: '#8b88a8', marginBottom: 10 }}>
        No aplica a segunda selección ni descontinuados, ni se suma a las promociones automáticas (espuma, CLIC, caja de wall panel, caja de cielo PVC). El descuento autorizado reemplaza al de la tabla: no se suman.
      </div>
      {err && <Aviso tono="err">{err}</Aviso>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button onClick={onClose} style={btnSec}>Cancelar</button>
        <button onClick={enviar} disabled={enviando || !!bloqueo || !perfilD || perfilD === 'gerente'}
          style={{ ...btn(enviando || bloqueo || !perfilD || perfilD === 'gerente' ? '#c7c5e0' : undefined), cursor: enviando || bloqueo ? 'default' : 'pointer' }}>
          {enviando ? 'Enviando…' : 'Enviar solicitud'}
        </button>
      </div>
    </Modal>
  )
}

/* Qué productos no traen costo y por qué; los escritos a mano se pueden indicar aquí mismo */
function NotasCosto({ lineas, sucursalId, onElegir, conMarca }) {
  const nom = l => <b style={{ color: '#3a3a3c' }}>{String(l.producto || l.sku || 'Producto').trim()}</b>
  const conCosto = lineas.filter(l => l.costo > 0), aMano = lineas.filter(l => !(l.costo > 0) && !l.enCatalogo), sinDato = lineas.filter(l => !(l.costo > 0) && l.enCatalogo)
  const nota = { fontSize: 11.5, color: '#5a5a6e', marginTop: 6, lineHeight: 1.45 }
  if (!lineas.length) return <div style={nota}>El precio se ingresó a mano, sin los productos de la cotización: no hay costo para calcular el margen.</div>
  return <>
    {conCosto.length > 0 && conCosto.length < lineas.length && <div style={{ ...nota, color: '#B25E09', fontWeight: 700 }}>El margen es solo de los productos con costo ({conCosto.length} de {lineas.length}){conMarca ? '; con * van las categorías donde falta alguno' : ''}.</div>}
    {lineas.filter(l => l.porNombre).map(l => <div key={l.i} style={nota}>{nom(l)} {esAMano(l.sku) ? 'se escribió a mano en la cotización' : 'no está en el catálogo con ese código'}: se usó el costo del producto con el mismo nombre.</div>)}
    {lineas.filter(l => l.usado).map(l => (
      <div key={l.i} style={nota}>{nom(l)}: margen con el costo de {l.usado} ({fmt(l.costo)} neto). <button onClick={() => onElegir(l.i, undefined)} style={{ border: 0, background: 'none', padding: 0, minHeight: 0, lineHeight: 'inherit', color: C1, fontWeight: 700, fontSize: 11.5, cursor: 'pointer' }}>Cambiar</button></div>
    ))}
    {sinDato.length > 0 && <div style={nota}>Sin costo registrado en el ERP: {sinDato.map((l, k) => <Fragment key={l.i}>{k > 0 && ', '}{nom(l)}</Fragment>)}.</div>}
    {aMano.map(l => <ElegirCosto key={l.i} linea={l} nombre={nom(l)} sucursalId={sucursalId} onElegir={x => onElegir(l.i, x)} />)}
  </>
}
function ElegirCosto({ linea, nombre, sucursalId, onElegir }) {
  const [ops, setOps] = useState(null)
  const [txt, setTxt] = useState('')
  useEffect(() => {
    let vivo = true
    const t = setTimeout(() => {
      (txt.trim().length > 2 ? parecidos(txt, sucursalId, true) : parecidos(linea.producto, sucursalId)).then(r => { if (vivo) setOps(r) }, () => { if (vivo) setOps([]) })
    }, txt ? 350 : 0)
    return () => { vivo = false; clearTimeout(t) }
  }, [txt, linea.producto, sucursalId])
  return (
    <div style={{ border: '1px solid #FFD9A8', background: '#FFFCF7', borderRadius: 10, padding: '8px 10px', marginTop: 8 }}>
      <div style={{ fontSize: 12, color: '#7a4a10', lineHeight: 1.45 }}>{nombre} {esAMano(linea.sku) ? 'se escribió a mano en la cotización, sin elegirlo del catálogo: por eso no trae costo.' : 'no está en el catálogo del ERP: por eso no trae costo.'} <b>Elige a cuál corresponde para ver el margen:</b></div>
      <div style={{ display: 'grid', gap: 4, margin: '6px 0' }}>
        {ops === null ? <span style={{ fontSize: 12, color: '#8b88a8' }}>Buscando parecidos…</span>
          : ops.length === 0 ? <span style={{ fontSize: 12, color: '#8b88a8' }}>{txt.trim().length > 2 ? 'Ningún producto calza con esa búsqueda.' : 'No encontré uno parecido: búscalo por nombre o código.'}</span>
            : ops.map(o => (
              <button key={o.sku} disabled={!(o.costo > 0)} onClick={() => onElegir({ costo: o.costo, usado: o.producto })}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, minHeight: 34, textAlign: 'left', border: '1px solid #eceaf6', background: '#fff', borderRadius: 8, padding: '6px 9px', fontSize: 12, cursor: o.costo > 0 ? 'pointer' : 'default', opacity: o.costo > 0 ? 1 : 0.55 }}>
                <span style={{ fontWeight: 600 }}>{o.producto}</span><span style={{ color: '#5a5a6e', whiteSpace: 'nowrap' }}>{o.costo > 0 ? `costo ${fmt(o.costo)} neto` : 'sin costo'}</span>
              </button>
            ))}
      </div>
      <input className="com-inp" value={txt} onChange={e => setTxt(e.target.value)} placeholder="Buscar otro producto por nombre o código" />
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════════════════════
   DETALLE DE UNA SOLICITUD · aprobar / rechazar / derivar / cerrar
   ═══════════════════════════════════════════════════════════════════════════ */
function SheetSolicitud({ sol, cu, perfil, perfilD, prm, nombreSuc, onClose, onCambio }) {
  const s = sol
  const est = estadoEf(s)
  const esGer = perfilD === 'gerente'
  const esJefeSuc = perfilD === 'jefe' && s.sucursal_id === sucDelJefe(perfil)
  const mia = s.solicitante_id === cu?.id
  const puedeDecidir = !mia && ((s.estado === 'pendiente_jefe' && (esGer || esJefeSuc)) || (s.estado === 'pendiente_gerente' && esGer))
  const cats = catsDe(s), varias = cats.length > 1
  // Se resuelve cada categoría que pasa la tabla de quien pide, hasta el tope de quien mira
  const porResolver = varias ? cats.filter(c => !enSuTabla(c)) : cats
  const topeDe = c => esGer ? (s.motivo === 'competencia' ? Number(prm?.tope_comp_gerente ?? 20) : Number(c.pct_pedido))
    : (s.motivo === 'competencia' ? Number(prm?.tope_comp_jefe ?? 10) : Number(c.pct_tabla_jefe))
  const maxDe = c => Math.min(Number(c.pct_pedido), topeDe(c))
  const sirve = c => maxDe(c) > (varias ? Number(c.pct_tabla_solicitante) : 0)
  const puedeAprobar = porResolver.some(sirve)
  const sobreTope = porResolver.filter(c => Number(c.pct_pedido) > topeDe(c))
  const puedeCerrar = (s.estado === 'aprobada' || s.estado === 'vencida') && (mia || esGer || esJefeSuc)
  const [ev, setEv] = useState([])
  const [costos, setCostos] = useState(null)      // un elemento por producto, en el orden de s.lineas
  const [elegidos, setElegidos] = useState({})    // costo que el gerente indicó para un producto escrito a mano
  const [accion, setAccion] = useState(null)
  const [pctAp, setPctAp] = useState(() => Object.fromEntries(porResolver.map(c => [c.categoria, sirve(c) ? String(maxDe(c)) : varias ? '0' : ''])))
  const setAp = (c, v) => setPctAp(p => ({ ...p, [c.categoria]: v }))
  const descAprob = cats.reduce((a, c) => a + descCat(c, porResolver.includes(c) ? numIn(pctAp[c.categoria]) : c.pct_pedido), 0)
  const pctAprob = Number(s.precio_lista) > 0 ? (descAprob / Number(s.precio_lista)) * 100 : 0
  const [coment, setComent] = useState('')
  const [resCierre, setResCierre] = useState('vendida')
  const [docTipo, setDocTipo] = useState('boleta')
  const [docNum, setDocNum] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [err, setErr] = useState('')
  const [copiado, setCopiado] = useState(false)
  const panel = useRef(null)
  useEffect(() => { if (accion) panel.current?.scrollIntoView({ block: 'end' }) }, [accion])   // con varias categorías el botón quedaba bajo el borde

  useEffect(() => {
    supabase.from('com_desc_eventos').select('*').eq('solicitud_id', s.id).order('created_at')
      .then(({ data }) => setEv(data || []), () => {})
  }, [s.id, s.updated_at])
  // Margen (solo gerente comercial): costo de los productos contra su precio de lista neto.
  // Un producto sin costo queda fuera de los dos lados: si se sumara solo su venta, el margen saldría inflado.
  useEffect(() => {
    if (!esGer) return undefined
    let vivo = true
    costosDeLineas(s.lineas || [], s.sucursal_id).then(r => { if (vivo) setCostos(r) }, () => { if (vivo) setCostos('error') })
    return () => { vivo = false }
    // eslint-disable-next-line
  }, [s.id, esGer])
  const lineasM = (s.lineas || []).map((l, i) => ({ ...l, i, ...(costos?.[i] || {}), ...(elegidos[i] || {}) }))
  const lineasDe = c => varias ? lineasM.filter(l => l.categoria === c.categoria) : lineasM
  const conCosto = lineasM.filter(l => l.costo > 0), sinCosto = lineasM.filter(l => !(l.costo > 0))
  const costoDe = ls => ls.reduce((a, l) => a + (l.costo > 0 ? l.costo * Number(l.cantidad || 0) : 0), 0)
  const costoTot = costoDe(lineasM)
  const margenDe = (ls, pctDe) => {   // pctDe(línea): el % que le toca según su categoría
    const neto = ls.reduce((a, l) => a + (l.costo > 0 ? Number(l.total_lista || 0) * (1 - Number(pctDe(l) || 0) / 100) : 0), 0) / 1.19, costo = costoDe(ls)
    return neto > 0 && costo > 0 ? (1 - costo / neto) * 100 : null
  }
  const margen = campo => margenDe(lineasM, l => campo ? (varias ? cats.find(c => c.categoria === l.categoria) : cats[0])?.[campo] : 0)
  const colMargen = m => m === null ? '#8b88a8' : m < 0 ? '#B91C1C' : m < 15 ? '#B25E09' : '#1D7A3E'

  const ejecutar = async () => {
    setErr(''); setGuardando(true)
    try {
      let r
      if (accion === 'aprobar' && varias) {
        const falta = porResolver.find(c => String(pctAp[c.categoria] ?? '').trim() === '')
        if (falta) throw new Error(`Escribe el % a aprobar en ${falta.categoria} (0 si no lo autorizas).`)
        r = await supabase.rpc('com_desc_decidir', { p_id: s.id, p_accion: 'aprobar', p_pct: null, p_comentario: coment.trim() || null, p_categorias: porResolver.map(c => ({ categoria: c.categoria, pct: numIn(pctAp[c.categoria]) })) })
      } else if (accion === 'aprobar') r = await supabase.rpc('com_desc_decidir', { p_id: s.id, p_accion: 'aprobar', p_pct: numIn(pctAp[s.categoria]), p_comentario: coment.trim() || null })
      else if (accion === 'rechazar') r = await supabase.rpc('com_desc_decidir', { p_id: s.id, p_accion: 'rechazar', p_pct: null, p_comentario: coment })
      else if (accion === 'derivar') r = await supabase.rpc('com_desc_decidir', { p_id: s.id, p_accion: 'derivar', p_pct: null, p_comentario: coment.trim() || null })
      else if (accion === 'cerrar') r = await supabase.rpc('com_desc_cerrar', { p_id: s.id, p_resultado: resCierre, p_doc_tipo: resCierre === 'vendida' ? docTipo : null, p_doc_numero: resCierre === 'vendida' ? docNum : null, p_comentario: coment.trim() || null })
      if (!r) return
      if (r.error) throw new Error(r.error.message)
      setAccion(null); setComent('')
      onCambio(r.data)
    } catch (e) { setErr(String(e?.message || e)) } finally { setGuardando(false) }
  }
  const verArchivo = async () => {
    setErr('')
    const { data, error } = await supabase.storage.from('com-descuentos').createSignedUrl(s.comp_archivo_path, 600)
    if (error || !data?.signedUrl) { setErr('No se pudo abrir el archivo: ' + (error?.message || 'sin enlace')); return }
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  const textoCaja = `AUTORIZACIÓN DE DESCUENTO ${sd(s.numero)}\n${cats.map(autorizado).join('\n')}\nCotización #${s.cot_numero} · ${s.cliente_nombre || ''}\nAprobó: ${s.decidido_por_nombre || '—'} · vale hasta ${fechaHora(s.vence_at)}`
  const copiar = async () => { try { await navigator.clipboard.writeText(textoCaja); setCopiado(true); setTimeout(() => setCopiado(false), 1800) } catch (e) { /* sin portapapeles */ } }

  const fila = (l, v) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '5px 0', borderBottom: '1px solid #f4f3fa', fontSize: 12.5 }}>
      <span style={{ color: '#8b88a8' }}>{l}</span><span style={{ fontWeight: 600, textAlign: 'right' }}>{v}</span>
    </div>
  )
  // Lo que puede mover la solicitud a un tramo o a un tope que no le corresponde
  const alertas = []
  cats.forEach(c => {
    if (c.cantidad_bsale !== null && c.cantidad_bsale !== undefined && Math.abs(Number(c.cantidad_bsale) - Number(c.cantidad)) > 0.01)
      alertas.push(`La cantidad${varias ? ` de ${c.categoria}` : ''} se cambió a mano: la cotización trae ${fNum(c.cantidad_bsale)} ${c.unidad || ''} y la solicitud usa ${fNum(c.cantidad)} (de eso depende el tramo de la tabla).`)
    const ajenas = lineasDe(c).filter(l => l.sugerida !== undefined && l.sugerida !== c.categoria)
    if (ajenas.length) alertas.push(`${ajenas.length === 1 ? 'Un producto incluido no parece' : `${ajenas.length} productos incluidos no parecen`} de ${c.categoria}: ${ajenas.slice(0, 3).map(l => l.producto).join(', ')}${ajenas.length > 3 ? '…' : ''}.`)
  })
  if (s.motivo === 'competencia' && Number(s.pct_pedido) > Number(s.pct_competencia))
    alertas.push(`Pide ${fPct(s.pct_pedido)} y la competencia está ${fPct(s.pct_competencia)} más barata: con ${fPct(s.pct_competencia)} ya se iguala su precio.`)
  const verTablaJefe = (perfilD === 'jefe' || esGer) && s.solicitante_perfil === 'ejecutivo'
  const aprobada = conAprob(s)
  const esperaMin = s.estado === 'pendiente_jefe' ? minDesde(s.created_at) : s.estado === 'pendiente_gerente' ? minDesde(s.derivada_at || s.created_at) : null
  const sla = s.estado === 'pendiente_jefe' ? Number(prm?.sla_jefe_min ?? 30) : Number(prm?.sla_gerente_min ?? 60)

  return (
    <Modal onClose={onClose} ancho={820}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 10 }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 800, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>{sd(s.numero)} <ChipD estado={est} /></div>
          <div style={{ fontSize: 12, color: '#8b88a8', marginTop: 3 }}>
            {s.solicitante_nombre} ({s.solicitante_perfil === 'jefe' ? 'jefe de tienda' : 'ejecutivo'}) · {nombreSuc(s.sucursal_id)} · {fechaHora(s.created_at)}
          </div>
          {esperaMin !== null && <div style={{ fontSize: 12, fontWeight: 800, marginTop: 4, color: esperaMin > sla ? '#B91C1C' : '#B25E09' }}>Esperando {durTxt(esperaMin)} · plazo {durTxt(sla)}{esperaMin > sla ? ' · FUERA DE PLAZO' : ''}</div>}
        </div>
        <Cerrar onClose={onClose} />
      </div>

      {(est === 'aprobada') && (
        <div style={{ border: '2px solid #1D7A3E', background: '#F1FBF5', borderRadius: 12, padding: '10px 14px', marginBottom: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#1D7A3E', letterSpacing: '.06em' }}>AUTORIZADO · {sd(s.numero)}</div>
              {varias ? cats.map(c => <div key={c.categoria} style={{ fontSize: 15, fontWeight: 800, color: Number(c.pct_aprobado) > 0 ? '#0F5132' : '#B25E09' }}>{autorizado(c)}</div>)
                : <div style={{ fontSize: 20, fontWeight: 800, color: '#0F5132' }}>{fPct(s.pct_aprobado)} en {s.categoria}</div>}
              <div style={{ fontSize: 12.5, color: '#3a3a3c' }}>{varias ? `${fmt(montoDesc(s))} de descuento` : cantCat(s)} · cotización #{s.cot_numero} · vale hasta <b>{fechaHora(s.vence_at)}</b> (quedan {durTxt(-minDesde(s.vence_at))})</div>
            </div>
            <button onClick={copiar} style={btn('#1D7A3E')}>{copiado ? '✓ Copiado' : '📋 Copiar para la caja'}</button>
          </div>
          <div style={{ fontSize: 11.5, color: '#3a3a3c', marginTop: 6 }}>Aplícalo en Bsale. Fuera de tabla, la caja lo aplica solo con este N°. Después cierra la solicitud con el N° de boleta o factura.</div>
        </div>
      )}
      {est === 'vencida' && <Aviso tono="warn">Pasaron {prm?.vigencia_horas ?? 24} horas desde la aprobación sin boleta ni factura registrada. Ciérrala como vendida (con el N°) o como perdida.</Aviso>}
      {s.precio_fuente === 'manual' && <Aviso tono="warn">El precio de lista y la cantidad se ingresaron a mano (no se pudo leer la cotización en Bsale): revísalos antes de aprobar.</Aviso>}
      {alertas.length > 0 && est.startsWith('pendiente') && <Aviso tono="warn"><b>Revisa antes de resolver:</b>{alertas.map((a, i) => <div key={i}>· {a}</div>)}</Aviso>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: '0 22px' }}>
        <div>
          {fila('Cotización', `#${s.cot_numero} · ${fechaCorta(s.cot_fecha)} · ${fmt(s.cot_total)}`)}
          {fila('Cliente', s.cliente_nombre || '—')}
          {fila('Vendedor de la cotización', s.vendedor_nombre || '—')}
          {!varias && fila('Categoría', s.categoria)}
          {!varias && fila('Cantidad', cantCat(s))}
          {fila(varias ? `Precio de lista con IVA (${cats.length} categorías)` : 'Precio de lista con IVA', fmt(s.precio_lista))}
          {montoDesc(s) > 0 && fila(aprobada ? 'Precio final con IVA' : 'Precio final con IVA si se aprueba', fmt(Number(s.precio_lista) - montoDesc(s)))}
          {Number(s.pct_actual_cot) > 0 && fila('Descuento que ya trae la cotización', fPct(s.pct_actual_cot))}
        </div>
        <div>
          {!varias && fila(s.solicitante_perfil === 'jefe' ? 'Tabla del jefe en ese tramo' : 'Tabla del ejecutivo en ese tramo', fPct(s.pct_tabla_solicitante))}
          {!varias && verTablaJefe && fila('Tabla del jefe en ese tramo', fPct(s.pct_tabla_jefe))}
          {fila('% pedido', <b style={{ color: C2, fontSize: 14 }}>{fPct(s.pct_pedido)} · {fmt(cats.reduce((a, c) => a + descCat(c, c.pct_pedido), 0))}</b>)}
          {aprobada && fila('% aprobado', <b style={{ color: '#1D7A3E', fontSize: 14 }}>{fPct(s.pct_aprobado)} · {fmt(montoDesc(s))}</b>)}
          {fila('Motivo', MOTIVO_D[s.motivo] || s.motivo)}
          {s.comentario && fila('Comentario', s.comentario)}
        </div>
      </div>

      {varias && (
        <div style={{ border: '1px solid #eceaf6', borderRadius: 12, overflow: 'auto', margin: '12px 0' }}>
          <table className="com" data-orden-propio="1">
            <thead><tr>
              <th>Categoría</th><th style={{ textAlign: 'right' }}>Cantidad</th><th style={{ textAlign: 'right' }}>Lista c/IVA</th>
              <th style={{ textAlign: 'right' }}>{s.solicitante_perfil === 'jefe' ? 'Tabla jefe' : 'Tabla ejec.'}</th>{verTablaJefe && <th style={{ textAlign: 'right' }}>Tabla jefe</th>}
              <th style={{ textAlign: 'right' }}>% pedido</th>{aprobada && <th style={{ textAlign: 'right' }}>% aprob.</th>}<th style={{ textAlign: 'right' }}>Descuento</th>
              {esGer && <th style={{ textAlign: 'right' }}>Margen</th>}
            </tr></thead>
            <tbody>{cats.map(c => {
              const desc = descCat(c, aprobada ? c.pct_aprobado : c.pct_pedido)
              const ls = lineasDe(c), m0 = margenDe(ls, () => 0), m1 = margenDe(ls, () => aprobada ? c.pct_aprobado : c.pct_pedido)
              return (
                <tr key={c.categoria}>
                  <td style={{ fontWeight: 800 }}>{c.categoria}{enSuTabla(c) && <div style={{ fontSize: 10.5, color: '#1D7A3E', fontWeight: 600 }}>dentro de su tabla</div>}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{cantCat(c)}</td>
                  <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(c.precio_lista)}</td>
                  <td style={{ textAlign: 'right' }}>{fPct(c.pct_tabla_solicitante)}</td>{verTablaJefe && <td style={{ textAlign: 'right' }}>{fPct(c.pct_tabla_jefe)}</td>}
                  <td style={{ textAlign: 'right', fontWeight: 800, color: C2 }}>{fPct(c.pct_pedido)}</td>
                  {aprobada && <td style={{ textAlign: 'right', fontWeight: 800, color: Number(c.pct_aprobado) > 0 ? '#1D7A3E' : '#B25E09' }}>{Number(c.pct_aprobado) > 0 ? fPct(c.pct_aprobado) : 'no'}</td>}
                  <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(desc)}</td>
                  {esGer && <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} title="Margen bruto a precio de lista → con el descuento">{costos === null ? '…' : costos === 'error' ? '—' : m1 === null ? 'sin costo'
                    : <><span style={{ color: '#8b88a8' }}>{fPct(m0)} → </span><b style={{ color: colMargen(m1) }}>{fPct(m1)}</b>{ls.some(l => !(l.costo > 0)) ? ' *' : ''}</>}</td>}
                </tr>
              )
            })}</tbody>
          </table>
        </div>
      )}

      {s.motivo === 'competencia' && (
        <div style={{ border: '1px solid #FFD9A8', background: '#FFFCF7', borderRadius: 12, padding: '8px 12px', margin: '12px 0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#B25E09' }}>Competencia: {s.comp_empresa}{s.comp_rut ? ` · ${s.comp_rut}` : ''} · cotización del {fechaCorta(s.comp_fecha)}</div>
            {s.comp_archivo_path && <button onClick={verArchivo} style={btn('#B25E09')}>📎 Ver su cotización</button>}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: '0 18px', marginTop: 4 }}>
            {fila('Su precio con IVA', fmt(s.comp_precio))}
            {fila('Diferencia contra nuestra lista', <b>{fPct(s.pct_competencia)} · {fmt(Number(s.precio_lista) - Number(s.comp_precio))}</b>)}
            {fila('Incluye despacho / instalación', `${s.comp_incluye_despacho ? 'Sí' : 'No'} / ${s.comp_incluye_instalacion ? 'Sí' : 'No'}`)}
            {fila('Plazo de entrega', s.comp_plazo_entrega || '—')}
          </div>
          {s.comp_productos && <div style={{ fontSize: 12, color: '#3a3a3c', marginTop: 6 }}>Productos: {s.comp_productos}</div>}
        </div>
      )}

      {esGer && (
        <div style={{ border: '1px solid #dfe4fb', background: '#f7f8ff', borderRadius: 12, padding: '8px 12px', margin: '12px 0' }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: '#16213E', marginBottom: 4 }}>Margen bruto de esta solicitud (solo gerencia)</div>
          {costos === null ? <div style={{ fontSize: 12, color: '#8b88a8' }}>Calculando…</div>
            : costos === 'error' ? <div style={{ fontSize: 12, color: '#B91C1C' }}>No se pudo leer el costo: cierra y vuelve a abrir la solicitud.</div> : <>
            {costoTot > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8 }}>
                <Kpi l="A precio de lista" v={fPct(margen())} c={colMargen(margen())} />
                <Kpi l={`Con ${fPct(s.pct_pedido)} pedido`} v={fPct(margen('pct_pedido'))} c={colMargen(margen('pct_pedido'))} />
                {aprobada && <Kpi l={`Con ${fPct(s.pct_aprobado)} aprobado`} v={fPct(margen('pct_aprobado'))} c={colMargen(margen('pct_aprobado'))} />}
                <Kpi l="Costo ERP" v={fmt(costoTot)} c="#3a3a3c" sub={sinCosto.length ? `de ${conCosto.length} de ${lineasM.length} productos` : 'neto, sin IVA'} />
              </div>
            )}
            <NotasCosto lineas={lineasM} sucursalId={s.sucursal_id} conMarca={varias} onElegir={(i, x) => setElegidos(e => ({ ...e, [i]: x }))} />
          </>}
        </div>
      )}

      {(s.lineas || []).length > 0 && (
        <details style={{ margin: '10px 0' }}>
          <summary style={{ fontSize: 12, fontWeight: 800, color: '#3a3a3c', cursor: 'pointer' }}>Productos incluidos ({s.lineas.length})</summary>
          <table className="com" style={{ marginTop: 6 }}>
            <thead><tr><th>Producto</th>{varias && <th>Categoría</th>}<th>SKU</th><th style={{ textAlign: 'right' }}>Cant. Bsale</th><th style={{ textAlign: 'right' }}>Lista c/IVA</th><th style={{ textAlign: 'right' }}>Desc. en cotización</th></tr></thead>
            <tbody>{s.lineas.map((l, i) => (
              <tr key={i}><td>{l.producto}</td>{varias && <td style={{ fontSize: 11.5 }}>{l.categoria}</td>}<td style={{ fontSize: 11, color: '#8b88a8' }}>{l.sku}</td><td style={{ textAlign: 'right' }}>{fNum(l.cantidad)}</td>
                <td style={{ textAlign: 'right' }}>{fmt(l.total_lista)}</td><td style={{ textAlign: 'right' }}>{Number(l.descuento_pct) > 0 ? fPct(l.descuento_pct) : '—'}</td></tr>
            ))}</tbody>
          </table>
        </details>
      )}

      {/* Bitácora */}
      <div style={{ fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '.03em', color: '#8b88a8', margin: '12px 0 6px' }}>Bitácora</div>
      <div style={{ border: '1px solid #f0eff7', borderRadius: 10, maxHeight: 200, overflowY: 'auto', marginBottom: 12 }}>
        {ev.length === 0 ? <div style={{ padding: 10, fontSize: 12, color: '#8b88a8' }}>Sin registros.</div> : ev.map(e => (
          <div key={e.id} style={{ padding: '7px 11px', borderBottom: '1px solid #f7f7fb', background: e.evento === 'aviso' ? '#faf9ff' : undefined }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, fontWeight: 800, color: e.evento === 'aviso' ? '#8b88a8' : (EST_D[e.estado_hasta]?.c || C2) }}>{e.evento === 'aviso' ? '✉️ Aviso' : (EST_D[e.estado_hasta]?.ic || '•') + ' ' + (e.evento === 'derivada' ? 'Derivada al gerente' : e.evento === 'creada' ? 'Creada' : EST_D[e.estado_hasta]?.l || e.evento)}</span>
              <span style={{ fontSize: 10.5, color: '#a6a3bd', marginLeft: 'auto' }}>{e.actor_nombre || '—'} · {fechaHora(e.created_at)}</span>
            </div>
            {e.detalle && <div style={{ fontSize: 12, color: '#3a3a3c', marginTop: 2 }}>{e.detalle}</div>}
          </div>
        ))}
      </div>

      {/* Acciones */}
      {(puedeDecidir || puedeCerrar) && !accion && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {puedeDecidir && <button onClick={() => setAccion('rechazar')} style={btn('#B91C1C')}>Rechazar</button>}
          {puedeDecidir && !esGer && s.estado === 'pendiente_jefe' && <button onClick={() => setAccion('derivar')} style={btn('#9A3412')}>Derivar al gerente</button>}
          {puedeDecidir && puedeAprobar && <button onClick={() => setAccion('aprobar')} style={btn('#1D7A3E')}>Aprobar</button>}
          {puedeCerrar && <button onClick={() => setAccion('cerrar')} style={btn()}>Cerrar solicitud</button>}
        </div>
      )}
      {puedeDecidir && !esGer && !accion && sobreTope.map(c => (
        <div key={c.categoria} style={{ fontSize: 11.5, color: '#9A3412', marginTop: 8, textAlign: 'right' }}>Pide {fPct(c.pct_pedido)}{varias ? ` en ${c.categoria}` : ''} y tu tope es {fPct(topeDe(c))}: puedes aprobar hasta {fPct(topeDe(c))} o derivarla al gerente comercial.</div>
      ))}
      {accion && (
        <div ref={panel} style={{ border: '1px solid #e0def0', borderRadius: 12, padding: '10px 12px', background: '#fbfbfe' }}>
          {accion === 'aprobar' && (
            <Campo l={varias ? '% a aprobar en cada categoría (0 = no se autoriza y rige su tabla)' : `% a aprobar (más de ${fPct(s.pct_tabla_solicitante)}, que ya es su tabla, y hasta ${fPct(maxDe(cats[0]))})`} ayuda={`Descuento: ${fmt(descAprob)}${varias ? ` (${fPct(pctAprob)} de ${fmt(s.precio_lista)})` : ''} · vale ${prm?.vigencia_horas ?? 24} horas desde ahora`}>
              {!varias ? <input className="com-inp" inputMode="decimal" value={pctAp[s.categoria] ?? ''} onChange={e => setAp(s, e.target.value)} style={{ maxWidth: 140, fontWeight: 800 }} /> : cats.map(c => {
                const abierta = porResolver.includes(c)
                return (
                  <div key={c.categoria} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0', flexWrap: 'wrap' }}>
                    {abierta ? <input className="com-inp" inputMode="decimal" aria-label={`% a aprobar en ${c.categoria}`} value={pctAp[c.categoria] ?? ''} onChange={e => setAp(c, e.target.value)} style={{ width: 76, fontWeight: 800, textAlign: 'right' }} />
                      : <span style={{ width: 76, fontWeight: 800, textAlign: 'right', padding: '0 11px', color: '#8b88a8' }}>{fPct(c.pct_pedido)}</span>}
                    <span style={{ fontSize: 12.5 }}><b>{c.categoria}</b> <span style={{ color: '#8b88a8' }}>· {abierta ? `más de ${fPct(c.pct_tabla_solicitante)}, que ya es su tabla, y hasta ${fPct(maxDe(c))}` : `dentro de su tabla (${fPct(c.pct_tabla_solicitante)})`}</span></span>
                  </div>
                )
              })}
            </Campo>
          )}
          {accion === 'cerrar' && (
            <>
              <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                {[['vendida', '🧾 Vendida'], ['perdida', '✖️ Perdida']].map(([k, l]) => (
                  <button key={k} onClick={() => setResCierre(k)} style={{ padding: '8px 14px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: resCierre === k ? `2px solid ${C1}` : '1px solid #e0def0', background: resCierre === k ? '#5856D612' : '#fff' }}>{l}</button>
                ))}
              </div>
              {resCierre === 'vendida' && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <Campo l="Documento">
                    <select className="com-inp" value={docTipo} onChange={e => setDocTipo(e.target.value)} style={{ width: 130 }}>
                      <option value="boleta">Boleta</option><option value="factura">Factura</option>
                    </select>
                  </Campo>
                  <Campo l="N° en Bsale"><input className="com-inp" inputMode="numeric" value={docNum} onChange={e => setDocNum(e.target.value)} style={{ width: 160 }} /></Campo>
                </div>
              )}
            </>
          )}
          <Campo l={accion === 'rechazar' ? 'Motivo del rechazo (obligatorio)' : 'Comentario (opcional)'}>
            <textarea className="com-inp" rows={2} value={coment} onChange={e => setComent(e.target.value)} style={{ resize: 'vertical' }} />
          </Campo>
          {err && <Aviso tono="err">{err}</Aviso>}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button onClick={() => { setAccion(null); setErr('') }} style={btnSec}>Volver</button>
            <button onClick={ejecutar} disabled={guardando} style={btn(accion === 'rechazar' ? '#B91C1C' : accion === 'aprobar' ? '#1D7A3E' : accion === 'derivar' ? '#9A3412' : undefined)}>
              {guardando ? 'Guardando…' : accion === 'aprobar' ? `Aprobar ${fPct(pctAprob)}` : accion === 'rechazar' ? 'Rechazar' : accion === 'derivar' ? 'Derivar al gerente' : resCierre === 'vendida' ? 'Cerrar como vendida' : 'Cerrar como perdida'}
            </button>
          </div>
        </div>
      )}
      {!accion && err && <Aviso tono="err">{err}</Aviso>}
    </Modal>
  )
}

/* ─── Verificar un N° (para la caja) ─── */
function VerificarSD({ nombreSuc }) {
  const [n, setN] = useState('')
  const [r, setR] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const buscar = async () => {
    const num = parseInt(String(n).replace(/\D/g, ''), 10)
    if (!num) return
    setBusy(true); setErr(''); setR(null)
    const { data, error } = await supabase.rpc('com_desc_verificar', { p_numero: num })
    setBusy(false)
    if (error) { setErr(error.message); return }
    if (!data) { setErr(`No existe la solicitud ${sd(num)}.`); return }
    setR(data)
  }
  const ef = r ? estadoEf(r) : null
  const valida = ef === 'aprobada'
  return (
    <div style={{ position: 'relative' }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <input className="com-inp" style={{ width: 150 }} value={n} onChange={e => setN(e.target.value)} onKeyDown={e => e.key === 'Enter' && buscar()} placeholder="Verificar N° (SD-…)" title="La caja confirma aquí que un descuento fuera de tabla está aprobado y vigente" />
        <button onClick={buscar} disabled={busy} style={btnSec}>{busy ? '…' : '🔎'}</button>
      </div>
      {(r || err) && (
        <div style={{ position: 'absolute', right: 0, top: 42, zIndex: 30, width: 330, background: '#fff', border: `2px solid ${err ? '#f8c9c9' : valida ? '#1D7A3E' : '#FFD9A8'}`, borderRadius: 12, padding: '10px 12px', boxShadow: '0 8px 24px rgba(0,0,0,.12)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: err ? '#B91C1C' : valida ? '#1D7A3E' : '#B25E09' }}>{err ? 'No encontrada' : valida ? `✅ VÁLIDA · ${sd(r.numero)}` : `⚠️ NO VÁLIDA · ${sd(r.numero)}`}</div>
            <button onClick={() => { setR(null); setErr('') }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8b88a8' }}>✕</button>
          </div>
          {err ? <div style={{ fontSize: 12, marginTop: 4 }}>{err}</div> : (
            <div style={{ fontSize: 12.5, marginTop: 4, lineHeight: 1.5 }}>
              {valida && catsDe(r).length > 1 ? <>Aplica en la cotización <b>#{r.cot_numero}</b>{r.cliente_nombre ? ` · ${r.cliente_nombre}` : ''}:{catsDe(r).map(c => <div key={c.categoria} style={{ fontWeight: 700, color: Number(c.pct_aprobado) > 0 ? undefined : '#B25E09' }}>· {autorizado(c)}</div>)}Vale hasta <b>{fechaHora(r.vence_at)}</b>.</>
                : valida ? <>Aplica <b>{fPct(r.pct_aprobado)}</b> en <b>{r.categoria}</b> ({fNum(r.cantidad)} {r.unidad}) de la cotización <b>#{r.cot_numero}</b>{r.cliente_nombre ? ` · ${r.cliente_nombre}` : ''}. Vale hasta <b>{fechaHora(r.vence_at)}</b>.</>
                : <>Estado: <ChipD estado={ef} /> {r.doc_numero ? `· ${r.doc_tipo} N° ${r.doc_numero}` : ''}</>}
              <div style={{ fontSize: 11, color: '#8b88a8', marginTop: 3 }}>{nombreSuc(r.sucursal_id)} · pidió {r.solicitante_nombre || '—'}{r.decidido_por_nombre ? ` · resolvió ${r.decidido_por_nombre}` : ''}</div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ─── Buscar la cotización (para pedir desde la pestaña) ─── */
function BuscarCotizacion({ perfil, perfilD, sucursales, onElegir, onClose }) {
  const [num, setNum] = useState('')
  const [res, setRes] = useState(null)
  const [err, setErr] = useState('')
  const sucDeOffice = useMemo(() => { const m = {}; (sucursales || []).forEach(s => { if (s.bsale_office_id) m[String(s.bsale_office_id)] = s.sucursal_id }); return m }, [sucursales])
  const buscar = async () => {
    const n = parseInt(String(num).replace(/\D/g, ''), 10)
    if (!n) return
    setErr(''); setRes(null)
    const { data, error } = await supabase.from('com_cotizaciones')
      .select('id,numero,fecha,total,cliente_nombre,vendedor_bsale_id,vendedor_nombre,office_id,office_nombre').eq('numero', n).eq('vigente', true).limit(10)
    if (error) { setErr(error.message); return }
    // Cualquier cotización de la propia tienda
    const mias = (data || []).filter(c => sucDeOffice[String(c.office_id)] === sucDelJefe(perfil))
    if (!mias.length) { setErr(data?.length ? `La cotización #${n} es de otra sucursal: pide el descuento en las cotizaciones de tu tienda.` : `No encontré la cotización #${n}. Si es de hoy, sincroniza en Cotizaciones.`); return }
    setRes(mias)
  }
  const aCot = c => ({ id: c.id, number: c.numero, date: c.fecha, total: Number(c.total || 0), cliente: { name: c.cliente_nombre || 'Sin cliente' }, seller: { id: c.vendedor_bsale_id, name: c.vendedor_nombre }, sucursal_id: sucDeOffice[String(c.office_id)] || null })
  return (
    <Modal onClose={onClose} ancho={480}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
        <div style={{ fontSize: 16, fontWeight: 800 }}>🏷️ Pedir descuento</div><Cerrar onClose={onClose} />
      </div>
      {!perfilD || perfilD === 'gerente' ? <Aviso tono="info">{perfilD === 'gerente' ? 'Como gerente comercial aplicas el descuento directo en Bsale.' : 'Tu usuario no está vinculado a un vendedor de Bsale.'}</Aviso> : (
        <>
          <Campo l="N° de cotización en Bsale">
            <div style={{ display: 'flex', gap: 6 }}>
              <input className="com-inp" autoFocus inputMode="numeric" value={num} onChange={e => setNum(e.target.value)} onKeyDown={e => e.key === 'Enter' && buscar()} placeholder="Ej: 9504" />
              <button onClick={buscar} style={btn()}>Buscar</button>
            </div>
          </Campo>
          {err && <Aviso tono="warn">{err}</Aviso>}
          {(res || []).map(c => (
            <div key={c.id} onClick={() => onElegir(aCot(c))} style={{ border: '1px solid #e0def0', borderRadius: 10, padding: '9px 12px', marginBottom: 6, cursor: 'pointer' }}>
              <div style={{ fontWeight: 800 }}>#{c.numero} · {c.cliente_nombre || 'Sin cliente'}</div>
              <div style={{ fontSize: 12, color: '#8b88a8' }}>{fechaCorta(c.fecha)} · {fmt(c.total)} · {c.vendedor_nombre} · {c.office_nombre}</div>
            </div>
          ))}
          <div style={{ fontSize: 11.5, color: '#8b88a8' }}>También puedes pedirlo desde la cotización, en la pestaña Cotizaciones.</div>
        </>
      )}
    </Modal>
  )
}

/* ═══════════════════════════════════════════════════════════════════════════
   PESTAÑA DESCUENTOS
   ═══════════════════════════════════════════════════════════════════════════ */
export function TabDescuentos({ cu, perfil, sucursales, isMobile, abrirNumero, onAbierto }) {
  const catalogo = useCatalogo()
  const { prm, err: errCat } = catalogo
  const perfilD = perfilDescuento(perfil, prm, cu)
  const esApr = perfilD === 'jefe' || perfilD === 'gerente'
  const verReportes = esApr   // especificación: el ejecutivo no ve reportes; jefe su sucursal, gerente todas
  const [vista, setVista] = useState('solicitudes')
  const [rows, setRows] = useState([])
  const [cargando, setCargando] = useState(true)
  const [err, setErr] = useState('')
  const [sel, setSel] = useState(null)
  const [buscar, setBuscar] = useState(false)
  const [pedir, setPedir] = useState(null)
  const [fEstado, setFEstado] = useState('')
  const [fSuc, setFSuc] = useState('')
  const [q, setQ] = useState('')
  const [desde, setDesde] = useState(() => new Date(Date.now() - 30 * 86400000).toLocaleDateString('en-CA', { timeZone: TZ }))
  const [, setTick] = useState(0)
  const nombreSuc = id => (sucursales || []).find(s => s.sucursal_id === id)?.nombre || id || '—'

  const cargar = async silencioso => {
    if (!silencioso) setCargando(true)
    try {
      const desdeIso = new Date(desde + 'T00:00:00').toISOString()
      const { data, error } = await supabase.from('com_desc_solicitudes').select('*')
        .or(`created_at.gte.${desdeIso},estado.in.(${ABIERTAS.join(',')})`)
        .order('created_at', { ascending: false }).limit(2000)
      if (error) { setErr(error.message); return }
      setErr(''); setRows(data || [])
      setSel(x => x ? ((data || []).find(r => r.id === x.id) || x) : x)
    } finally { setCargando(false) }
  }
  useEffect(() => { cargar() /* eslint-disable-next-line */ }, [desde])
  useEffect(() => {
    const ch = supabase.channel('com_desc_' + (cu?.id || 'x') + '_' + Date.now())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'com_desc_solicitudes' }, () => cargar(true))
      .subscribe()
    const t = setInterval(() => cargar(true), 30000)
    const k = setInterval(() => setTick(x => x + 1), 30000)
    return () => { clearInterval(t); clearInterval(k); try { supabase.removeChannel(ch) } catch (e) { /* ya cerrado */ } }
    // eslint-disable-next-line
  }, [desde])

  // Enlace directo desde el correo: #go/comercial/descuentos?sol=N
  useEffect(() => {
    if (!abrirNumero || cargando) return
    const n = parseInt(abrirNumero, 10)
    const r = rows.find(x => Number(x.numero) === n)
    if (r) { setSel(r); onAbierto && onAbierto(); return }
    supabase.from('com_desc_solicitudes').select('*').eq('numero', n).maybeSingle()
      .then(({ data }) => { if (data) setSel(data); else setErr(`La solicitud ${sd(n)} no existe o no está a tu alcance (es de otra sucursal o de otra persona).`); onAbierto && onAbierto() }, () => onAbierto && onAbierto())
    // eslint-disable-next-line
  }, [abrirNumero, cargando])

  // Alcance: gerente todas; jefe todas las sucursales que cubre (una pendiente de otra tienda no puede
  // quedar escondida detrás del selector de sucursal); coordinador su sucursal activa; ejecutivo las suyas (RLS)
  const enAlcance = useMemo(() => rows.filter(r => {
    if (perfilD === 'gerente') return !fSuc || r.sucursal_id === fSuc
    if (perfilD === 'jefe') return r.sucursal_id === sucDelJefe(perfil) || r.solicitante_id === cu?.id
    return r.solicitante_id === cu?.id
    // eslint-disable-next-line
  }), [rows, perfilD, perfil?.sucPropia, perfil?.vendedor?.sucursal_id, fSuc, cu?.id])

  const porAprobar = enAlcance.filter(r => r.solicitante_id !== cu?.id && (
    (perfilD === 'gerente' && r.estado === 'pendiente_gerente') ||
    (perfilD === 'jefe' && r.estado === 'pendiente_jefe' && r.sucursal_id === sucDelJefe(perfil))))
    .sort((a, b) => new Date(a.derivada_at || a.created_at) - new Date(b.derivada_at || b.created_at))
  const pendGerente = perfilD === 'gerente' ? enAlcance.filter(r => r.estado === 'pendiente_jefe') : []
  const porCerrar = enAlcance.filter(r => (r.estado === 'aprobada' || r.estado === 'vencida') && (r.solicitante_id === cu?.id || esApr))
    .sort((a, b) => new Date(a.vence_at) - new Date(b.vence_at))
  const slaDe = r => r.estado === 'pendiente_jefe' ? Number(prm?.sla_jefe_min ?? 30) : Number(prm?.sla_gerente_min ?? 60)
  const esperaDe = r => minDesde(r.estado === 'pendiente_gerente' ? (r.derivada_at || r.created_at) : r.created_at)

  const filtradas = enAlcance.filter(r => {
    if (fEstado && estadoEf(r) !== fEstado) return false
    if (q) {
      const t = norm(q), num = String(q).replace(/\D/g, '')
      if (!(norm(r.cliente_nombre).includes(t) || norm(r.solicitante_nombre).includes(t) || norm(r.categoria).includes(t)
        || (num && (String(r.numero) === num || String(r.cot_numero) === num)))) return false
    }
    return true
  })

  const mesIni = hoyCL().slice(0, 8) + '01'
  const delMes = enAlcance.filter(r => new Date(r.created_at).toLocaleDateString('en-CA', { timeZone: TZ }) >= mesIni)
  const aprobMes = delMes.filter(r => r.pct_aprobado !== null && r.pct_aprobado !== undefined)
  const vendMes = delMes.filter(r => r.estado === 'cerrada_vendida')

  const tabs = [['solicitudes', '📋 Solicitudes'], ['tablas', perfilD === 'gerente' ? '📊 Tablas y márgenes' : '📊 Mi tabla'], ...(verReportes ? [['reportes', '📈 Reportes']] : [])]

  const filaSol = (r, extra) => {
    const ef = estadoEf(r), cs = catsDe(r), varias = cs.length > 1
    return (
      <tr key={r.id} className="click" onClick={() => setSel(r)}>
        <td style={{ fontWeight: 800, color: C2, whiteSpace: 'nowrap' }}>{sd(r.numero)}</td>
        <td style={{ whiteSpace: 'nowrap' }}>{fechaHora(r.created_at)}</td>
        {perfilD === 'gerente' && <td style={{ fontSize: 11.5 }}>{nombreSuc(r.sucursal_id)}</td>}
        <td style={{ whiteSpace: 'nowrap' }}>{r.solicitante_nombre}</td>
        <td style={{ whiteSpace: 'nowrap' }}>#{r.cot_numero}</td>
        <td style={{ maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.cliente_nombre}</td>
        <td style={{ whiteSpace: 'nowrap' }} title={varias ? cs.map(c => `${c.categoria}: ${cantCat(c)} · pide ${fPct(c.pct_pedido)}`).join('\n') : undefined}>{varias ? <>{cs[0].categoria} <b style={{ color: C1 }}>+{cs.length - 1}</b></> : r.categoria}</td>
        <td style={{ textAlign: 'right' }}>{varias && cs.some(c => c.unidad !== cs[0].unidad) ? 'varias' : fNum(r.cantidad)}</td>
        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(r.precio_lista)}</td>
        <td style={{ textAlign: 'right' }}>{fPct(r.pct_tabla_solicitante)}</td>
        <td style={{ textAlign: 'right', fontWeight: 800 }}>{fPct(r.pct_pedido)}</td>
        <td style={{ textAlign: 'right', fontWeight: 800, color: '#1D7A3E' }}>{r.pct_aprobado !== null && r.pct_aprobado !== undefined ? fPct(r.pct_aprobado) : '—'}</td>
        <td style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>{r.motivo === 'competencia' ? `Competencia · ${r.comp_empresa || ''}` : 'Tabla de jefatura'}</td>
        <td><ChipD estado={ef} /></td>
        <td style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>{extra ? extra(r) : (ef === 'aprobada' ? `vence ${fechaHora(r.vence_at)}` : r.doc_numero ? `${r.doc_tipo} ${r.doc_numero}` : '')}</td>
      </tr>
    )
  }
  const encab = (ultima = 'Vigencia / documento') => (
    <thead><tr>
      <th>N°</th><th>Fecha</th>{perfilD === 'gerente' && <th>Sucursal</th>}<th>Solicitante</th><th>Cotiz.</th><th>Cliente</th><th>Categoría</th>
      <th style={{ textAlign: 'right' }}>Cant.</th><th style={{ textAlign: 'right' }}>Lista c/IVA</th><th style={{ textAlign: 'right' }}>% tabla</th><th style={{ textAlign: 'right' }}>% pedido</th><th style={{ textAlign: 'right' }}>% aprob.</th><th>Motivo</th><th>Estado</th><th>{ultima}</th>
    </tr></thead>
  )

  return (
    <div>
      {/* Barra superior */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'inline-flex', background: '#eceaf6', borderRadius: 10, padding: 3 }} data-sin-ayuda="1">
          {tabs.map(([k, l]) => (
            <button key={k} onClick={() => setVista(k)} style={{ background: vista === k ? '#fff' : 'transparent', color: vista === k ? C2 : '#8b88a8', border: 'none', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer' }}>{l}</button>
          ))}
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <VerificarSD nombreSuc={nombreSuc} />
          {(perfilD === 'ejecutivo' || perfilD === 'jefe') && <button onClick={() => setBuscar(true)} style={btn()}>＋ Pedir descuento</button>}
        </div>
      </div>
      {errCat && <Aviso tono="err">El módulo de descuentos aún no está instalado en la base de datos ({errCat}). Hay que aplicar la migración comercial_descuentos.</Aviso>}
      {!perfilD && !errCat && <Aviso tono="warn">Tu usuario no está vinculado a un vendedor de Bsale: puedes verificar autorizaciones, pero no pedir descuentos. Pide a gerencia comercial que active tu ficha.</Aviso>}
      {err && !errCat && <Aviso tono="err">{err}</Aviso>}

      {vista === 'solicitudes' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(5,1fr)', gap: 10, marginBottom: 12 }}>
            {esApr
              ? <Kpi l="Por aprobar" v={fNum(porAprobar.length)} c={porAprobar.some(r => esperaDe(r) > slaDe(r)) ? '#B91C1C' : porAprobar.length ? '#B25E09' : '#1D7A3E'} sub={porAprobar.length ? `más antigua: ${durTxt(esperaDe(porAprobar[0]))}` : 'al día'} />
              : <Kpi l="Mis pendientes" v={fNum(enAlcance.filter(r => r.estado.startsWith('pendiente')).length)} c="#B25E09" />}
            <Kpi l="Aprobadas por cerrar" v={fNum(porCerrar.filter(r => estadoEf(r) === 'aprobada').length)} c="#1D7A3E" />
            <Kpi l="Vencidas sin cerrar" v={fNum(porCerrar.filter(r => estadoEf(r) === 'vencida').length)} c={porCerrar.some(r => estadoEf(r) === 'vencida') ? '#B91C1C' : '#8b88a8'} />
            <Kpi l="Solicitudes del mes" v={fNum(delMes.length)} sub={`${fmt(aprobMes.reduce((a, r) => a + montoDesc(r), 0))} en descuentos aprobados`} />
            <Kpi l="Vendidas del mes" v={fNum(vendMes.length)} c="#0F5132" sub={aprobMes.length ? `${Math.round((vendMes.length / aprobMes.length) * 100)}% de las aprobadas` : null} />
          </div>

          {esApr && (
            <div style={{ ...card, border: porAprobar.length ? '1px solid #FFD9A8' : card.border }}>
              <div style={tit}>⏳ Por aprobar · {porAprobar.length}{perfilD === 'jefe' ? ` · ${nombreSuc(sucDelJefe(perfil))}` : ''} <span style={{ textTransform: 'none', fontWeight: 600 }}>(más antigua arriba · plazo {perfilD === 'jefe' ? `${prm?.sla_jefe_min ?? 30} min` : `${prm?.sla_gerente_min ?? 60} min`})</span></div>
              {porAprobar.length === 0 ? <div style={{ padding: '4px 14px 12px', fontSize: 12.5, color: '#1D7A3E', fontWeight: 700 }}>✓ Nada pendiente.</div> : (
                <div style={{ overflow: 'auto' }}>
                  <table className="com">{encab('Esperando')}
                    <tbody>{porAprobar.map(r => filaSol(r, x => { const m = esperaDe(x); return <span style={{ fontWeight: 800, color: m > slaDe(x) ? '#B91C1C' : '#B25E09' }}>{durTxt(m)}{m > slaDe(x) ? ' · fuera de plazo' : ''}</span> }))}</tbody>
                  </table>
                </div>
              )}
              {pendGerente.length > 0 && <div style={{ padding: '0 14px 10px', fontSize: 11.5, color: '#8b88a8' }}>Además hay {pendGerente.length} esperando al jefe de tienda ({pendGerente.filter(r => esperaDe(r) > slaDe(r)).length} fuera de plazo): también puedes resolverlas.</div>}
            </div>
          )}
          {porCerrar.length > 0 && (
            <div style={card}>
              <div style={tit}>🧾 Aprobadas por cerrar · {porCerrar.length} <span style={{ textTransform: 'none', fontWeight: 600 }}>(cierra con el N° de boleta o factura, o como perdida)</span></div>
              <div style={{ overflow: 'auto' }}>
                <table className="com">{encab('Vigencia')}
                  <tbody>{porCerrar.map(r => filaSol(r, x => estadoEf(x) === 'vencida'
                    ? <span style={{ color: '#B91C1C', fontWeight: 800 }}>venció {fechaHora(x.vence_at)}</span>
                    : <span style={{ color: '#1D7A3E', fontWeight: 700 }}>quedan {durTxt(-minDesde(x.vence_at))}</span>))}</tbody>
                </table>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: '#8b88a8' }}>Desde</span>
            <input type="date" className="com-inp" style={{ width: 145 }} value={desde} onChange={e => setDesde(e.target.value)} />
            {perfilD === 'gerente' && (
              <select className="com-inp" style={{ width: 170 }} value={fSuc} onChange={e => setFSuc(e.target.value)}>
                <option value="">Todas las sucursales</option>
                {(sucursales || []).filter(s => s.bsale_office_id && s.activa).map(s => <option key={s.sucursal_id} value={s.sucursal_id}>{s.nombre}</option>)}
              </select>
            )}
            <select className="com-inp" style={{ width: 190 }} value={fEstado} onChange={e => setFEstado(e.target.value)}>
              <option value="">Todos los estados</option>
              {Object.entries(EST_D).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
            </select>
            <input className="com-inp" style={{ flex: 1, minWidth: 180 }} value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar N°, cotización, cliente, categoría o persona…" />
            <button onClick={() => exportarSolicitudes(filtradas, nombreSuc, `Descuentos_${hoyCL()}`)} disabled={!filtradas.length} style={btnSec}>⬇️ Excel</button>
          </div>
          <div style={{ ...card, overflow: 'auto', maxHeight: '60vh' }}>
            <table className="com">{encab()}
              <tbody>
                {filtradas.length === 0
                  ? <tr><td colSpan={15} style={{ textAlign: 'center', padding: 36, color: '#8b88a8' }}>{cargando ? 'Cargando…' : 'Sin solicitudes para el filtro.'}</td></tr>
                  : filtradas.map(r => filaSol(r))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {vista === 'tablas' && <VistaTablas {...{ catalogo, perfilD, cu, isMobile }} />}
      {vista === 'reportes' && verReportes && <VistaReportes {...{ perfil, perfilD, prm, sucursales, nombreSuc, isMobile }} />}

      {sel && <SheetSolicitud sol={sel} cu={cu} perfil={perfil} perfilD={perfilD} prm={prm} nombreSuc={nombreSuc} onClose={() => setSel(null)}
        onCambio={r => { setRows(p => p.map(x => (x.id === r.id ? r : x))); setSel(r) }} />}
      {buscar && <BuscarCotizacion perfil={perfil} perfilD={perfilD} sucursales={sucursales} onClose={() => setBuscar(false)} onElegir={c => { setBuscar(false); setPedir(c) }} />}
      {pedir && <SheetPedirDescuento cot={pedir} cu={cu} perfil={perfil} onClose={() => setPedir(null)} onCreada={() => cargar(true)} onIrDescuentos={() => setPedir(null)} />}
    </div>
  )
}

function exportarSolicitudes(lista, nombreSuc, archivo) {
  const datos = lista.map(r => ({
    'N°': sd(r.numero), 'Fecha': fechaHora(r.created_at), 'Sucursal': nombreSuc(r.sucursal_id), 'Solicitante': r.solicitante_nombre,
    'Perfil': r.solicitante_perfil, 'Cotización': r.cot_numero, 'Cliente': r.cliente_nombre, 'Categoría': r.categoria,
    'Cantidad': new Set(catsDe(r).map(c => c.unidad)).size > 1 ? '' : Number(r.cantidad), 'Cantidad en Bsale': r.cantidad_bsale === null || r.cantidad_bsale === undefined ? '' : Number(r.cantidad_bsale), 'Unidad': r.unidad, 'Precio lista c/IVA': Number(r.precio_lista), 'Precio a mano': r.precio_fuente === 'manual' ? 'Sí' : 'No',
    '% tabla solicitante': Number(r.pct_tabla_solicitante), '% pedido': Number(r.pct_pedido),
    '% aprobado': r.pct_aprobado === null || r.pct_aprobado === undefined ? '' : Number(r.pct_aprobado), 'Monto descuento': Math.round(montoDesc(r)),
    'Motivo': MOTIVO_D[r.motivo], 'Competencia': r.comp_empresa || '', '% competencia': r.pct_competencia === null || r.pct_competencia === undefined ? '' : Number(r.pct_competencia),
    'Estado': EST_D[estadoEf(r)]?.l || r.estado, 'Resolvió': r.decidido_por_nombre || '', 'Derivó': r.derivada_por_nombre || '',
    'Resuelta': r.decidido_at ? fechaHora(r.decidido_at) : '', 'Vence': r.vence_at ? fechaHora(r.vence_at) : '',
    'Documento': r.doc_numero ? `${r.doc_tipo} ${r.doc_numero}` : '', 'Comentario': r.comentario || '', 'Comentario resolución': r.decision_comentario || '',
  }))
  if (!datos.length) return
  const ws = XLSX.utils.json_to_sheet(datos)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Solicitudes')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lista.flatMap(r => catsDe(r).map(c => ({
    'N°': sd(r.numero), 'Fecha': fechaHora(r.created_at), 'Sucursal': nombreSuc(r.sucursal_id), 'Solicitante': r.solicitante_nombre, 'Cotización': r.cot_numero, 'Cliente': r.cliente_nombre,
    'Categoría': c.categoria, 'Cantidad': Number(c.cantidad), 'Unidad': c.unidad, 'Precio lista c/IVA': Number(c.precio_lista), '% tabla solicitante': Number(c.pct_tabla_solicitante), '% pedido': Number(c.pct_pedido),
    '% aprobado': c.pct_aprobado === null || c.pct_aprobado === undefined ? '' : Number(c.pct_aprobado), 'Monto descuento': Math.round(descCat(c, c.pct_aprobado ?? c.pct_pedido)), 'Estado': EST_D[estadoEf(r)]?.l || r.estado,
  })))), 'Por categoría')
  XLSX.writeFile(wb, `${archivo}.xlsx`)
}

/* ═══════════════════════════════════════════════════════════════════════════
   TABLAS · cada perfil ve la suya; el gerente ve ambas, los márgenes y edita
   ═══════════════════════════════════════════════════════════════════════════ */
function VistaTablas({ catalogo, perfilD, cu, isMobile }) {
  const { cats, tramos, prm, recargar } = catalogo
  const esGer = perfilD === 'gerente'
  const [margenes, setMargenes] = useState(null)
  const [editar, setEditar] = useState(null)
  const [verParam, setVerParam] = useState(false)
  const [log, setLog] = useState([])

  // Margen bruto realizado 12 meses por categoría (venta neta vs costo actual ERP), agrupando SKU con la misma regla de sugerencia
  useEffect(() => {
    if (!esGer) return
    ;(async () => {
      try {
        let todo = [], from = 0
        while (from < 20000) {
          const { data, error } = await supabase.from('v_inv_kpi_sku').select('sku,producto,tipo_producto,costo_unit,venta_364d,neto_364d').gt('venta_364d', 0).range(from, from + 999)
          if (error) throw error
          todo = todo.concat(data || [])
          if (!data || data.length < 1000) break
          from += 1000
        }
        const acc = {}
        todo.forEach(x => {
          const c = sugerirCategoria(x.tipo_producto, x.producto)
          if (!c) return
          const a = acc[c] || (acc[c] = { venta: 0, costo: 0, ventaSinCosto: 0 })
          if (Number(x.costo_unit) > 0) { a.venta += Number(x.neto_364d || 0); a.costo += Number(x.costo_unit) * Number(x.venta_364d || 0) }
          else a.ventaSinCosto += Number(x.neto_364d || 0)
        })
        const m = {}
        Object.entries(acc).forEach(([c, a]) => { m[c] = { margen: a.venta > 0 ? (1 - a.costo / a.venta) * 100 : null, venta: a.venta + a.ventaSinCosto, cobertura: (a.venta + a.ventaSinCosto) > 0 ? a.venta / (a.venta + a.ventaSinCosto) : 0 } })
        setMargenes(m)
      } catch (e) { setMargenes({}) }
    })()
    supabase.from('com_desc_tablas_log').select('*').order('created_at', { ascending: false }).limit(15).then(({ data }) => setLog(data || []), () => {})
  }, [esGer])
  const conDesc = (m, d) => (m === null || m === undefined) ? null : (1 - (1 - m / 100) / (1 - d / 100)) * 100
  const colM = m => m === null || m === undefined ? '#c9c7dd' : m < 0 ? '#B91C1C' : m < 15 ? '#B25E09' : '#1D7A3E'
  const topeJ = Number(prm?.tope_comp_jefe ?? 10), topeG = Number(prm?.tope_comp_gerente ?? 20)

  const catsVis = cats.filter(c => esGer || c.activo)
  return (
    <div>
      <Aviso tono="info">
        {perfilD === 'ejecutivo' && <>Esta es <b>tu tabla</b>: apruebas hasta tu tabla y lo aplicas en Bsale sin pedir autorización, por cantidad de la misma categoría en la cotización. Sobre eso se deriva a tu jefatura directa con <b>Pedir descuento</b>.</>}
        {perfilD === 'jefe' && <>Esta es <b>tu tabla</b>: lo que aplicas sin pedir y hasta donde autorizas a tus ejecutivos. Por precio de la competencia autorizas hasta {fPct(topeJ)}; sobre eso, el gerente comercial hasta {fPct(topeG)}.</>}
        {esGer && <>Tabla del ejecutivo y del jefe de tienda con el margen bruto de los últimos 12 meses. Las columnas de margen aplican el descuento adicional sobre el precio realizado (que ya trae los descuentos dados): {'<'}15% en naranjo, negativo en rojo.</>}
        {!perfilD && 'Tabla de descuentos vigente.'}
      </Aviso>
      {esGer && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
          <button onClick={() => setEditar({ nuevo: true, categoria: '', unidad: 'unidades', factor_bsale: '1', tipo_bsale: '', nota: '', orden: String((cats.length || 0) + 1), activo: true, tramos: [{ desde: '', hasta: '', pct_ejecutivo: '', pct_jefe: '' }] })} style={btn()}>＋ Nueva categoría</button>
          <button onClick={() => setVerParam(v => !v)} style={btnSec}>⚙️ Topes, plazos y avisos</button>
        </div>
      )}
      {esGer && verParam && <EditorParametros prm={prm} onGuardado={() => { recargar(true); setVerParam(false) }} />}
      <div style={{ ...card, overflow: 'auto' }}>
        <table className="com" data-orden-propio="1">
          <thead><tr>
            <th>Categoría</th><th>Unidad</th><th>Tramo</th>
            {(perfilD === 'ejecutivo' || esGer || !perfilD) && <th style={{ textAlign: 'right' }}>{esGer ? '% ejecutivo' : 'Descuento'}</th>}
            {(perfilD === 'jefe' || esGer) && <th style={{ textAlign: 'right' }}>{esGer ? '% jefe' : 'Descuento'}</th>}
            {esGer && <><th style={{ textAlign: 'right' }}>Margen 12m</th><th style={{ textAlign: 'right' }}>Con % jefe</th><th style={{ textAlign: 'right' }}>Con {fPct(topeG)} comp.</th><th></th></>}
          </tr></thead>
          <tbody>
            {catsVis.map(c => {
              const ts = tramos.filter(t => t.categoria === c.categoria)
              const m = margenes?.[c.categoria]
              return (
                <Fragment key={c.categoria}>
                  {ts.map((t, i) => (
                    <tr key={t.id} style={{ opacity: c.activo ? 1 : 0.45, borderTop: i === 0 ? '2px solid #eceaf6' : undefined }}>
                      <td style={{ fontWeight: i === 0 ? 800 : 400, color: i === 0 ? '#1c1c1e' : '#c9c7dd' }}>{i === 0 ? c.categoria : '〃'}{i === 0 && !c.activo ? ' (inactiva)' : ''}{i === 0 && c.nota ? <div style={{ fontSize: 10.5, color: '#8b88a8', fontWeight: 500 }}>{c.nota}</div> : null}</td>
                      <td style={{ color: '#5a5a6e' }}>{c.unidad}</td>
                      <td>{tramoTxt(t)}</td>
                      {(perfilD === 'ejecutivo' || esGer || !perfilD) && <td style={{ textAlign: 'right', fontWeight: 800 }}>{fPct(t.pct_ejecutivo)}</td>}
                      {(perfilD === 'jefe' || esGer) && <td style={{ textAlign: 'right', fontWeight: 800, color: C2 }}>{fPct(t.pct_jefe)}</td>}
                      {esGer && (
                        <>
                          <td style={{ textAlign: 'right', color: colM(m?.margen) }}>{i === 0 ? (margenes === null ? '…' : m?.margen !== null && m?.margen !== undefined ? fPct(Math.round(m.margen * 10) / 10) : '—') : ''}</td>
                          <td style={{ textAlign: 'right', color: colM(conDesc(m?.margen, Number(t.pct_jefe))) }}>{m?.margen !== null && m?.margen !== undefined ? fPct(Math.round(conDesc(m.margen, Number(t.pct_jefe)) * 10) / 10) : '—'}</td>
                          <td style={{ textAlign: 'right', color: colM(conDesc(m?.margen, topeG)) }}>{i === 0 && m?.margen !== null && m?.margen !== undefined ? fPct(Math.round(conDesc(m.margen, topeG) * 10) / 10) : ''}</td>
                          <td>{i === 0 && <button onClick={() => setEditar({ ...c, categoria_original: c.categoria, factor_bsale: c.factor_bsale === null ? '' : String(c.factor_bsale), orden: String(c.orden ?? ''), tramos: ts.map(x => ({ desde: String(x.desde), hasta: x.hasta === null ? '' : String(x.hasta), pct_ejecutivo: String(x.pct_ejecutivo), pct_jefe: String(x.pct_jefe) })) })} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13 }} title="Editar categoría y tramos">✏️</button>}</td>
                        </>
                      )}
                    </tr>
                  ))}
                  {ts.length === 0 && <tr><td style={{ fontWeight: 800 }}>{c.categoria}</td><td colSpan={esGer ? 8 : 3} style={{ color: '#8b88a8' }}>Sin tramos</td></tr>}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 11.5, color: '#8b88a8', marginBottom: 12 }}>
        Descuento sobre el precio de lista, por cantidad de la misma categoría en la cotización. No aplica a segunda selección ni descontinuados, ni se suma a las promociones automáticas (espuma, CLIC, caja de wall panel, caja de cielo PVC). Pisos flotantes: solo productos desde $7.500/m².
      </div>
      {esGer && log.length > 0 && (
        <div style={card}>
          <div style={tit}>Últimos cambios a tablas y topes</div>
          <div style={{ padding: '0 14px 10px' }}>
            {log.map(l => <div key={l.id} style={{ fontSize: 12, padding: '3px 0', color: '#3a3a3c' }}>{fechaHora(l.created_at)} · <b>{l.usuario || '—'}</b> · {l.objeto === 'parametros' ? 'topes, plazos y avisos' : l.objeto.replace('categoria:', 'categoría ')}</div>)}
          </div>
        </div>
      )}
      {editar && <EditorCategoria inicial={editar} onClose={() => setEditar(null)} onGuardado={() => { setEditar(null); recargar(true) }} />}
    </div>
  )
}

function EditorCategoria({ inicial, onClose, onGuardado }) {
  const [f, setF] = useState(inicial)
  const [err, setErr] = useState('')
  const [guardando, setGuardando] = useState(false)
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  const setT = (i, k, v) => setF(p => ({ ...p, tramos: p.tramos.map((t, j) => (j === i ? { ...t, [k]: v } : t)) }))
  const guardar = async () => {
    setErr('')
    const tramos = (f.tramos || []).filter(t => String(t.desde).trim() !== '' || String(t.pct_ejecutivo).trim() !== '' || String(t.pct_jefe).trim() !== '')
      .map(t => ({ desde: numIn(t.desde), hasta: String(t.hasta).trim() === '' ? null : numIn(t.hasta), pct_ejecutivo: numIn(t.pct_ejecutivo), pct_jefe: numIn(t.pct_jefe) }))
    if (!String(f.categoria || '').trim()) { setErr('Escribe el nombre de la categoría.'); return }
    if (!tramos.length) { setErr('Agrega al menos un tramo.'); return }
    setGuardando(true)
    try {
      const { error } = await supabase.rpc('com_desc_guardar_categoria', { p: {
        categoria_original: f.nuevo ? null : f.categoria_original, categoria: f.categoria.trim(), unidad: f.unidad, factor_bsale: String(f.factor_bsale ?? '').trim() === '' ? null : numIn(f.factor_bsale),
        tipo_bsale: f.tipo_bsale || null, nota: f.nota || null, orden: numIn(f.orden), activo: !!f.activo, tramos } })
      if (error) throw new Error(error.message)
      onGuardado()
    } catch (e) { setErr(String(e?.message || e)) } finally { setGuardando(false) }
  }
  return (
    <Modal onClose={onClose} ancho={640}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
        <div style={{ fontSize: 16, fontWeight: 800 }}>{f.nuevo ? 'Nueva categoría' : `Editar · ${inicial.categoria_original}`}</div><Cerrar onClose={onClose} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: '0 12px' }}>
        <Campo l="Categoría"><input className="com-inp" value={f.categoria} onChange={e => set('categoria', e.target.value)} /></Campo>
        <Campo l="Unidad de la tabla"><input className="com-inp" value={f.unidad} onChange={e => set('unidad', e.target.value)} placeholder="unidades, cajas…" /></Campo>
        <Campo l="Unidades Bsale por unidad de tabla" ayuda="1 si Bsale vende en la misma unidad. Vacío = la cantidad se ingresa a mano."><input className="com-inp" inputMode="decimal" value={f.factor_bsale} onChange={e => set('factor_bsale', e.target.value)} /></Campo>
        <Campo l="Tipo de producto Bsale (margen)"><input className="com-inp" value={f.tipo_bsale || ''} onChange={e => set('tipo_bsale', e.target.value)} /></Campo>
        <Campo l="Orden"><input className="com-inp" inputMode="numeric" value={f.orden} onChange={e => set('orden', e.target.value)} /></Campo>
        <Campo l="Activa"><label style={{ fontSize: 13 }}><input type="checkbox" checked={!!f.activo} onChange={e => set('activo', e.target.checked)} /> Se usa en solicitudes</label></Campo>
      </div>
      <Campo l="Nota (se muestra a quien pide)"><input className="com-inp" value={f.nota || ''} onChange={e => set('nota', e.target.value)} /></Campo>
      <table className="com" data-orden-propio="1" style={{ marginBottom: 8 }}>
        <thead><tr><th>Desde</th><th>Hasta (vacío = o más)</th><th>% ejecutivo</th><th>% jefe</th><th></th></tr></thead>
        <tbody>
          {f.tramos.map((t, i) => (
            <tr key={i}>
              {['desde', 'hasta', 'pct_ejecutivo', 'pct_jefe'].map(k => <td key={k}><input className="com-inp" inputMode="decimal" value={t[k]} onChange={e => setT(i, k, e.target.value)} style={{ padding: '6px 8px' }} /></td>)}
              <td><button onClick={() => setF(p => ({ ...p, tramos: p.tramos.filter((x, j) => j !== i) }))} style={{ background: 'none', border: 'none', cursor: 'pointer' }} title="Quitar tramo">🗑️</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button onClick={() => setF(p => ({ ...p, tramos: [...p.tramos, { desde: '', hasta: '', pct_ejecutivo: '', pct_jefe: '' }] }))} style={{ ...btnSec, marginBottom: 10 }}>＋ Tramo</button>
      <div style={{ fontSize: 11.5, color: '#8b88a8', marginBottom: 10 }}>Los tramos no pueden cruzarse y el % del jefe no puede ser menor que el del ejecutivo. Las solicitudes ya creadas conservan la tabla con que se pidieron. Cada cambio queda registrado.</div>
      {err && <Aviso tono="err">{err}</Aviso>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button onClick={onClose} style={btnSec}>Cancelar</button>
        <button onClick={guardar} disabled={guardando} style={btn()}>{guardando ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </Modal>
  )
}

function EditorParametros({ prm, onGuardado }) {
  const [f, setF] = useState(() => ({
    tope_comp_jefe: String(prm?.tope_comp_jefe ?? 10), tope_comp_gerente: String(prm?.tope_comp_gerente ?? 20), vigencia_horas: String(prm?.vigencia_horas ?? 24),
    sla_jefe_min: String(prm?.sla_jefe_min ?? 30), sla_gerente_min: String(prm?.sla_gerente_min ?? 60), dias_cot_competencia: String(prm?.dias_cot_competencia ?? 15),
    gerentes: new Set(prm?.notificar_gerente_ids || []),
    coordinador_como: prm?.coordinador_como || 'ejecutivo', avisos_email: prm?.avisos_email !== false,
  }))
  const [gerentes, setGerentes] = useState([])
  const [err, setErr] = useState('')
  const [guardando, setGuardando] = useState(false)
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  useEffect(() => {
    (async () => {
      const { data: acc } = await supabase.from('usuario_acceso').select('usuario_id').eq('app_codigo', 'comercial').eq('rol_id', 'comercial.gerente').eq('activo', true)
      const ids = (acc || []).map(a => a.usuario_id)
      if (!ids.length) return
      const { data: us } = await supabase.from('usuarios').select('id,nombre,correo').in('id', ids).eq('activo', true)
      setGerentes(us || [])
    })().catch(() => {})
  }, [])
  const guardar = async () => {
    setErr(''); setGuardando(true)
    try {
      const { error } = await supabase.rpc('com_desc_guardar_parametros', { p: {
        tope_comp_jefe: numIn(f.tope_comp_jefe), tope_comp_gerente: numIn(f.tope_comp_gerente), vigencia_horas: Math.round(numIn(f.vigencia_horas)),
        sla_jefe_min: Math.round(numIn(f.sla_jefe_min)), sla_gerente_min: Math.round(numIn(f.sla_gerente_min)), dias_cot_competencia: Math.round(numIn(f.dias_cot_competencia)),
        notificar_gerente_ids: [...f.gerentes],
        coordinador_como: f.coordinador_como, avisos_email: f.avisos_email } })
      if (error) throw new Error(error.message)
      onGuardado()
    } catch (e) { setErr(String(e?.message || e)) } finally { setGuardando(false) }
  }
  const num = (k, l, ay) => <Campo l={l} ayuda={ay}><input className="com-inp" inputMode="decimal" value={f[k]} onChange={e => set(k, e.target.value)} /></Campo>
  return (
    <div style={{ ...card, padding: '12px 14px' }}>
      <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 8 }}>Topes, plazos y avisos</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: '0 12px' }}>
        {num('tope_comp_jefe', 'Competencia: tope jefe (%)')}
        {num('tope_comp_gerente', 'Competencia: tope gerente (%)')}
        {num('vigencia_horas', 'Vigencia de la aprobación (horas)')}
        {num('sla_jefe_min', 'Plazo de respuesta jefe (min)')}
        {num('sla_gerente_min', 'Plazo de respuesta gerente (min)')}
        {num('dias_cot_competencia', 'Antigüedad máx. cotización competencia (días)')}
      </div>
      <Campo l="El coordinador pide descuentos como" ayuda="Ejecutivo: usa la tabla del ejecutivo y pide al jefe. Jefe: usa la tabla del jefe, aprueba a los ejecutivos de su tienda y pide al gerente.">
        <select className="com-inp" value={f.coordinador_como} onChange={e => set('coordinador_como', e.target.value)} style={{ maxWidth: 220 }}>
          <option value="ejecutivo">Ejecutivo</option><option value="jefe">Jefe de tienda</option>
        </select>
      </Campo>
      <Campo l="Correo de solicitudes que van a gerencia">
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          {gerentes.map(g => (
            <label key={g.id} style={{ fontSize: 12.5 }}>
              <input type="checkbox" checked={f.gerentes.has(g.id)} onChange={e => setF(p => { const s = new Set(p.gerentes); if (e.target.checked) s.add(g.id); else s.delete(g.id); return { ...p, gerentes: s } })} /> {g.nombre}
            </label>
          ))}
          {!gerentes.length && <span style={{ fontSize: 12, color: '#8b88a8' }}>Cargando…</span>}
        </div>
      </Campo>
      <label style={{ fontSize: 12.5, display: 'block', marginBottom: 10 }}><input type="checkbox" checked={f.avisos_email} onChange={e => set('avisos_email', e.target.checked)} /> Enviar avisos por correo</label>
      {err && <Aviso tono="err">{err}</Aviso>}
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button onClick={guardar} disabled={guardando} style={btn()}>{guardando ? 'Guardando…' : 'Guardar'}</button></div>
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════════════════════
   REPORTES · solicitudes del mes, resultado, competencia y tiempos
   ═══════════════════════════════════════════════════════════════════════════ */
function VistaReportes({ perfil, perfilD, prm, sucursales, nombreSuc, isMobile }) {
  const [mes, setMes] = useState(() => hoyCL().slice(0, 7))
  const [fSuc, setFSuc] = useState('')
  const [rows, setRows] = useState([])
  const [cargando, setCargando] = useState(true)
  const esGer = perfilD === 'gerente'
  useEffect(() => {
    let vivo = true
    ;(async () => {
      setCargando(true)
      const [y, m] = mes.split('-').map(Number)
      const ini = new Date(y, m - 1, 1).toISOString(), fin = new Date(y, m, 1).toISOString()
      const { data } = await supabase.from('com_desc_solicitudes').select('*').gte('created_at', ini).lt('created_at', fin).order('created_at').limit(5000)
      if (vivo) { setRows(data || []); setCargando(false) }
    })()
    return () => { vivo = false }
  }, [mes])
  const base = rows.filter(r => esGer ? (!fSuc || r.sucursal_id === fSuc) : r.sucursal_id === sucDelJefe(perfil))
  const aprobadas = base.filter(r => r.pct_aprobado !== null && r.pct_aprobado !== undefined)
  const vendidas = base.filter(r => r.estado === 'cerrada_vendida')
  const agrupar = (lista, clave) => {
    const m = {}
    lista.forEach(r => { const k = clave(r) || '—'; const a = m[k] || (m[k] = { k, n: 0, lista: 0, desc: 0, aprob: 0, vend: 0 }); a.n++; a.lista += Number(r.precio_lista || 0); a.desc += montoDesc(r); if (r.pct_aprobado !== null && r.pct_aprobado !== undefined) a.aprob++; if (r.estado === 'cerrada_vendida') a.vend++ })
    return Object.values(m).sort((a, b) => b.n - a.n)
  }
  // Una fila por categoría de cada solicitud: si esa categoría no se autorizó, no cuenta como aprobada ni vendida
  const porCat = base.flatMap(r => { const cs = catsDe(r); return cs.length === 1 ? [r] : cs.map(c => { const no = conAprob(r) && !(Number(c.pct_aprobado) > 0); return { ...r, ...c, categorias: [c], pct_aprobado: no ? null : c.pct_aprobado, estado: no ? 'no_autorizada' : r.estado } }) })
  const tabla = (titulo, lista, col, nota) => (
    <div style={card}>
      <div style={tit}>{titulo}</div>
      {nota && <div style={{ padding: '0 14px 6px', fontSize: 11.5, color: '#8b88a8' }}>{nota}</div>}
      <div style={{ overflow: 'auto' }}>
        <table className="com">
          <thead><tr><th>{col}</th><th style={{ textAlign: 'right' }}>Solicitudes</th><th style={{ textAlign: 'right' }}>Monto lista</th><th style={{ textAlign: 'right' }}>Monto descuento</th><th style={{ textAlign: 'right' }}>Aprobadas</th><th style={{ textAlign: 'right' }}>Vendidas</th></tr></thead>
          <tbody>
            {lista.length === 0 ? <tr><td colSpan={6} style={{ color: '#8b88a8', textAlign: 'center' }}>Sin datos</td></tr> : lista.map(a => (
              <tr key={a.k}><td style={{ fontWeight: 700 }}>{a.k}</td><td style={{ textAlign: 'right' }}>{fNum(a.n)}</td><td style={{ textAlign: 'right' }}>{fmt(a.lista)}</td><td style={{ textAlign: 'right' }}>{fmt(a.desc)}</td><td style={{ textAlign: 'right' }}>{fNum(a.aprob)}</td><td style={{ textAlign: 'right' }}>{fNum(a.vend)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
  // Tiempos de respuesta por etapa
  const slaJ = Number(prm?.sla_jefe_min ?? 30), slaG = Number(prm?.sla_gerente_min ?? 60)
  const etapaJefe = base.filter(r => r.nivel_inicial === 'jefe' && (r.derivada_at || r.decidido_at)).map(r => ({ r, min: minDesde(r.created_at, r.derivada_at || r.decidido_at), quien: r.derivada_at ? r.derivada_por_nombre : r.decidido_por_nombre }))
  const etapaGer = base.filter(r => r.decidido_at && (r.derivada_at || r.nivel_inicial === 'gerente')).map(r => ({ r, min: minDesde(r.derivada_at || r.created_at, r.decidido_at), quien: r.decidido_por_nombre }))
  const prom = l => l.length ? l.reduce((a, x) => a + x.min, 0) / l.length : null
  const pendFuera = base.filter(r => (r.estado === 'pendiente_jefe' && minDesde(r.created_at) > slaJ) || (r.estado === 'pendiente_gerente' && minDesde(r.derivada_at || r.created_at) > slaG))
  const porAprobador = {}
  ;[...etapaJefe.map(x => ({ ...x, sla: slaJ })), ...etapaGer.map(x => ({ ...x, sla: slaG }))].forEach(x => {
    const k = x.quien || '—'; const a = porAprobador[k] || (porAprobador[k] = { n: 0, suma: 0, fuera: 0 }); a.n++; a.suma += x.min; if (x.min > x.sla) a.fuera++
  })
  // Competencia por empresa y categoría
  const comp = {}
  base.filter(r => r.motivo === 'competencia').forEach(r => {
    const emp = limpiaEmpresa(r.comp_empresa) || '—'
    const k = `${emp.toLocaleLowerCase('es-CL')}|${r.categoria}`   // "MK" y "mk " son la misma empresa
    const a = comp[k] || (comp[k] = { empresa: emp, categoria: r.categoria, n: 0, pct: 0, dif: 0, ganadas: 0, cerradas: 0 })
    a.n++; a.pct += Number(r.pct_competencia || 0); a.dif += Number(r.precio_lista || 0) - Number(r.comp_precio || 0)
    if (r.estado === 'cerrada_vendida') a.ganadas++
    if (r.estado === 'cerrada_vendida' || r.estado === 'cerrada_perdida' || r.estado === 'rechazada') a.cerradas++
  })
  const compL = Object.values(comp).sort((a, b) => b.n - a.n)
  const exportar = () => exportarSolicitudes(base, nombreSuc, `Descuentos_${mes}${fSuc ? '_' + fSuc : ''}`)
  const cuenta = e => base.filter(r => estadoEf(r) === e).length

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <input type="month" className="com-inp" style={{ width: 160 }} value={mes} onChange={e => setMes(e.target.value)} />
        {esGer ? (
          <select className="com-inp" style={{ width: 180 }} value={fSuc} onChange={e => setFSuc(e.target.value)}>
            <option value="">Todas las sucursales</option>
            {(sucursales || []).filter(s => s.bsale_office_id && s.activa).map(s => <option key={s.sucursal_id} value={s.sucursal_id}>{s.nombre}</option>)}
          </select>
        ) : <span style={{ fontSize: 12.5, fontWeight: 700, color: '#5a5a6e' }}>{nombreSuc(sucDelJefe(perfil))}</span>}
        <button onClick={exportar} disabled={!base.length} style={{ ...btnSec, marginLeft: 'auto' }}>⬇️ Excel del mes</button>
      </div>
      {cargando ? <div style={{ color: '#8b88a8', padding: 20 }}>Cargando…</div> : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(6,1fr)', gap: 10, marginBottom: 12 }}>
            <Kpi l="Solicitudes" v={fNum(base.length)} sub={fmt(base.reduce((a, r) => a + Number(r.precio_lista || 0), 0)) + ' en lista'} />
            <Kpi l="Aprobadas" v={fNum(aprobadas.length)} c="#1D7A3E" sub={fmt(aprobadas.reduce((a, r) => a + montoDesc(r), 0)) + ' en descuento'} />
            <Kpi l="Rechazadas" v={fNum(cuenta('rechazada'))} c="#B91C1C" />
            <Kpi l="Vendidas" v={fNum(vendidas.length)} c="#0F5132" sub={aprobadas.length ? `${Math.round((vendidas.length / aprobadas.length) * 100)}% de las aprobadas` : null} />
            <Kpi l="Perdidas" v={fNum(cuenta('cerrada_perdida'))} c="#6B7280" sub={cuenta('vencida') ? `${cuenta('vencida')} vencidas sin cerrar` : null} />
            <Kpi l="Fuera de plazo" v={fNum([...etapaJefe.filter(x => x.min > slaJ), ...etapaGer.filter(x => x.min > slaG)].length + pendFuera.length)} c="#B25E09" sub={pendFuera.length ? `${pendFuera.length} aún pendientes` : null} />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
            {esGer && !fSuc && tabla('Por sucursal', agrupar(base, r => nombreSuc(r.sucursal_id)), 'Sucursal')}
            {tabla('Por ejecutivo', agrupar(base, r => r.solicitante_nombre), 'Solicitante')}
            {tabla('Por motivo', agrupar(base, r => MOTIVO_D[r.motivo]), 'Motivo')}
            {tabla('Por aprobador', agrupar(base.filter(r => r.decidido_por_nombre), r => r.decidido_por_nombre), 'Aprobador')}
            {tabla('Por categoría', agrupar(porCat, r => r.categoria), 'Categoría', base.length < porCat.length ? 'Una solicitud con varias categorías cuenta en cada una; los montos son los de esa categoría.' : null)}
          </div>

          <div style={card}>
            <div style={tit}>Competencia · por empresa y producto</div>
            <div style={{ overflow: 'auto' }}>
              <table className="com">
                <thead><tr><th>Empresa</th><th>Categoría</th><th style={{ textAlign: 'right' }}>Solicitudes</th><th style={{ textAlign: 'right' }}>Diferencia prom.</th><th style={{ textAlign: 'right' }}>Diferencia $</th><th style={{ textAlign: 'right' }}>Ganadas</th><th style={{ textAlign: 'right' }}>% ganadas</th></tr></thead>
                <tbody>
                  {compL.length === 0 ? <tr><td colSpan={7} style={{ color: '#8b88a8', textAlign: 'center' }}>Sin solicitudes por competencia</td></tr> : compL.map(a => (
                    <tr key={a.empresa + a.categoria}><td style={{ fontWeight: 700 }}>{a.empresa}</td><td>{a.categoria}</td><td style={{ textAlign: 'right' }}>{fNum(a.n)}</td>
                      <td style={{ textAlign: 'right' }}>{fPct(Math.round((a.pct / a.n) * 10) / 10)}</td><td style={{ textAlign: 'right' }}>{fmt(a.dif)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 800, color: '#0F5132' }}>{fNum(a.ganadas)}</td><td style={{ textAlign: 'right' }}>{a.cerradas ? `${Math.round((a.ganadas / a.cerradas) * 100)}%` : '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '0 14px 10px', fontSize: 11, color: '#8b88a8' }}>% ganadas = vendidas sobre las cerradas (vendidas, perdidas y rechazadas).</div>
          </div>

          <div style={card}>
            <div style={tit}>Tiempos de respuesta</div>
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4,1fr)', gap: 10, padding: '0 14px 10px' }}>
              <Kpi l={`Jefe de tienda (plazo ${slaJ} min)`} v={durTxt(prom(etapaJefe))} sub={`${etapaJefe.length} resueltas · ${etapaJefe.filter(x => x.min > slaJ).length} fuera de plazo`} />
              <Kpi l={`Gerente (plazo ${slaG} min)`} v={durTxt(prom(etapaGer))} sub={`${etapaGer.length} resueltas · ${etapaGer.filter(x => x.min > slaG).length} fuera de plazo`} />
              <Kpi l="Pendientes fuera de plazo" v={fNum(pendFuera.length)} c={pendFuera.length ? '#B91C1C' : '#1D7A3E'} />
              <Kpi l="Cerradas después de vencer" v={fNum(base.filter(r => r.cerrada_fuera_plazo).length)} c="#B25E09" />
            </div>
            <div style={{ overflow: 'auto' }}>
              <table className="com">
                <thead><tr><th>Aprobador</th><th style={{ textAlign: 'right' }}>Resueltas</th><th style={{ textAlign: 'right' }}>Promedio</th><th style={{ textAlign: 'right' }}>Fuera de plazo</th></tr></thead>
                <tbody>
                  {Object.keys(porAprobador).length === 0 ? <tr><td colSpan={4} style={{ color: '#8b88a8', textAlign: 'center' }}>Sin datos</td></tr>
                    : Object.entries(porAprobador).sort((a, b) => b[1].n - a[1].n).map(([k, a]) => (
                      <tr key={k}><td style={{ fontWeight: 700 }}>{k}</td><td style={{ textAlign: 'right' }}>{fNum(a.n)}</td><td style={{ textAlign: 'right' }}>{durTxt(a.suma / a.n)}</td><td style={{ textAlign: 'right', color: a.fuera ? '#B91C1C' : '#1D7A3E', fontWeight: 700 }}>{fNum(a.fuera)}</td></tr>
                    ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '0 14px 10px', fontSize: 11, color: '#8b88a8' }}>El tiempo se mide de reloj corrido, desde que la solicitud llega a cada nivel hasta que se resuelve o se deriva.</div>
          </div>
        </>
      )}
    </div>
  )
}
