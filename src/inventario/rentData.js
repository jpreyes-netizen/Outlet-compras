/* ════════════════════════════════════════════════════════════════════
   rentData.js — datos del módulo Rentabilidad (app Inventario)
   · Toda la matemática vive en vistas SQL (supabase/sql/
     2026-12-09_rentabilidad_producto.sql); aquí sólo se pide, se agrega
     para las pantallas y se describe en lenguaje de negocio.
   · Tres lentes: margen realizado (lo que pasó, mes a mes), margen
     vigente (precio de los últimos 90 días contra el costo actual) y
     margen a reposición (ese precio contra el costo del próximo lote).
   · Costos y márgenes sólo los ven dirección y analistas (decisión de
     JP, 09-12-2026). La base de datos aplica la misma regla.
   ════════════════════════════════════════════════════════════════════ */

import { supabase } from '../supabase'
import { nombreSuc } from './invData'

/* Roles globales que ven rentabilidad y los que además cambian las reglas */
export const ROLES_RENT = ['admin', 'admin_sistema', 'dir_general', 'dir_negocios', 'jefe_admin_finanzas', 'analista']
export const ROLES_RENT_CONFIG = ['admin', 'admin_sistema', 'dir_general', 'dir_negocios', 'jefe_admin_finanzas']
export const puedeVerRent = cu => ROLES_RENT.includes(cu?.rol)
export const puedeConfigurarRent = cu => ROLES_RENT_CONFIG.includes(cu?.rol)

/* ── Diccionarios ─────────────────────────────────────────────────── */
export const SEGMENTOS = {
  primera:   { l: 'Primera selección', c: '#1E7A44', d: 'Producto de venta normal en las salas.' },
  kit:       { l: 'Kits', c: '#1D4E89', d: 'Kits de puerta (puerta + marco + cerradura + bisagras): costo = suma de sus componentes.' },
  segunda:   { l: 'Segunda selección', c: '#B25E09', d: 'Producto dañado que se retira y vuelve a la venta con otro precio. Su costo es el del producto original.' },
  mayorista: { l: 'Mayorista CD', c: '#5B2C6F', d: 'Venta facturada desde el CD Maipú.' },
  servicio:  { l: 'Servicios', c: '#6E6E73', d: 'Líneas de despacho cobradas al cliente. No llevan costo de producto: su costo es logístico.' },
}
export const ORDEN_SEGMENTOS = ['primera', 'kit', 'segunda', 'mayorista', 'servicio']

export const TIPOS_ALERTA = {
  error_dato:  { l: 'Error de unidad o costo', c: '#8E1B10', corto: 'Error de dato',
                 d: 'El costo es más de 3 veces el precio o menos del 5 %, o el costo actual y el del último lote difieren más de 3 veces. Casi siempre es unidad de venta distinta a la de costo (rollo contra metro, caja contra unidad) o un costo mal cargado.',
                 accion: 'Corregir el costo o la unidad de venta en BSALE' },
  sin_costo:   { l: 'Vendido sin costo', c: '#5B2C6F', corto: 'Sin costo',
                 d: 'Se vende y no tiene costo en BSALE ni en el maestro: su margen aparece como 100 % y engaña.',
                 accion: 'Cargar el costo en BSALE o en el maestro de Compras' },
  bajo_costo:  { l: 'Se vende bajo el costo', c: '#B42318', corto: 'Bajo costo',
                 d: 'El precio neto realizado en la ventana no alcanza a cubrir el costo actual: cada venta pierde plata. Alerta desde una pérdida mínima en la ventana.',
                 accion: 'Subir el precio o decidir la liquidación' },
  margen_bajo: { l: 'Margen bajo el mínimo', c: '#C2410C', corto: 'Margen bajo',
                 d: 'Gana plata, pero menos que el margen mínimo de su categoría.',
                 accion: 'Subir el precio o negociar el costo con el proveedor' },
  reposicion:  { l: 'El próximo lote no da margen', c: '#B25E09', corto: 'Reposición',
                 d: 'Hoy cumple el margen mínimo con el costo actual, pero al precio actual el próximo lote (un costeo o una OC posterior al costo actual) queda bajo el mínimo.',
                 accion: 'Ajustar el precio antes de vender el próximo lote' },
  devolucion:  { l: 'Devolución alta', c: '#1D4E89', corto: 'Devolución',
                 d: 'Se devuelve una parte alta de lo vendido: la venta y el margen no son lo que parecen.',
                 accion: 'Revisar calidad, proveedor o la forma de venderlo (Postventa)' },
}
export const ORDEN_ALERTAS = ['error_dato', 'sin_costo', 'bajo_costo', 'margen_bajo', 'reposicion', 'devolucion']
/* Dos clases de alerta: las de plata (precio o costo que corregir) y las de datos (sin corregirlas, el margen del producto no se puede leer) */
export const ALERTAS_DATOS = ['error_dato', 'sin_costo']
export const esAlertaDatos = a => ALERTAS_DATOS.includes(a.tipo)

/* Qué hacer con una alerta, según el caso.
   Si el último lote costó menos y con ese costo el producto cumple el mínimo, lo que
   está mal es el costo actual (PMP viejo o promedio de la red), no el precio. */
export function accionSugerida(a) {
  const min = +a.margen_min || 0
  if (['bajo_costo', 'margen_bajo'].includes(a.tipo) && a.repo_vigente && a.margen_repo_pct != null && +a.margen_repo_pct >= min)
    return `Revisar el costo en BSALE antes de tocar el precio: el último lote (${a.origen_repo}) costó menos y con ese costo el margen es ${(100 * a.margen_repo_pct).toFixed(1).replace('.', ',')} %`
  if (a.segmento === 'segunda' && a.tipo === 'bajo_costo') return 'Revisar el precio de segunda selección o castigar su costo'
  if (a.tipo === 'sin_costo' && a.producto === a.sku) return 'Producto sin ficha en el ERP: revisar que exista en BSALE con nombre, categoría y costo'
  return TIPOS_ALERTA[a.tipo].accion
}

export const ESTADOS_RENT = {
  abierta:    { l: 'Sin gestionar', c: '#B42318' },
  en_gestion: { l: 'En gestión',    c: '#B25E09' },
  resuelta:   { l: 'Resuelta',      c: '#1E7A44' },
  descartada: { l: 'Descartada',    c: '#6E6E73' },
}

export const ACCIONES_RENT = [
  'Subir precio', 'Corregir costo en BSALE', 'Corregir unidad de venta', 'Negociar costo con proveedor',
  'Liquidar a conciencia', 'Dejar de comprar', 'Revisar precio de segunda selección', 'Revisar calidad o proveedor', 'Otra',
]

export const FUENTES_COSTO = {
  real:      { l: 'Real BSALE', c: '#1E7A44', d: 'Costo con que BSALE registró la venta (Detalle de ventas cargado). Cuadra con el EERR.' },
  estimado:  { l: 'Estimado', c: '#B25E09', d: 'El mes todavía no tiene el Detalle de ventas por SKU: se usa el costo actual.' },
  sin_costo: { l: 'Sin costo', c: '#5B2C6F', d: 'Sin costo en ninguna fuente: no entra al margen.' },
  servicio:  { l: 'Servicio', c: '#6E6E73', d: 'Despacho cobrado al cliente: sin costo de producto.' },
}
export const DETALLE_COSTO = {
  bsale_detalle: 'Detalle de ventas BSALE', real_ultimo: 'Último costo real BSALE', pmp_sucursal: 'PMP BSALE de la sala',
  pmp_cd: 'PMP BSALE del CD', pmp_red: 'PMP promedio de la red', maestro: 'Maestro de Compras', kardex: 'Kardex PMP', receta_kit: 'Receta del kit',
  recepcion: 'Última recepción BSALE', inventario: 'Último inventario',
}

/* ── Períodos ─────────────────────────────────────────────────────── */
const ym = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
export const nombrePeriodo = p => { if (!p) return '—'; const [a, m] = p.split('-'); return `${MESES[+m - 1]} ${a}` }
export const hoyCL = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Santiago' }))
export function sumarMeses(p, n) {
  const [a, m] = p.split('-').map(Number)
  return ym(new Date(a, m - 1 + n, 1))
}

/* Rangos predefinidos. "Año en curso" es el de partida: todo análisis de venta
   muestra el año en curso (criterio de JP, oct-2026). */
export function rangos(hoy = hoyCL()) {
  const actual = ym(hoy), cerrado = sumarMeses(actual, -1), anio = hoy.getFullYear()
  return [
    { k: 'anio', l: `Año ${anio}`, desde: `${anio}-01`, hasta: actual, nota: 'incluye el mes en curso hasta ayer' },
    { k: 'u3', l: 'Últimos 3 meses cerrados', desde: sumarMeses(cerrado, -2), hasta: cerrado },
    { k: 'u12', l: 'Últimos 12 meses cerrados', desde: sumarMeses(cerrado, -11), hasta: cerrado },
    { k: 'mes', l: 'Mes cerrado', desde: cerrado, hasta: cerrado },
    { k: 'actual', l: 'Mes en curso', desde: actual, hasta: actual, nota: 'hasta ayer' },
  ]
}

/* ── Consultas ────────────────────────────────────────────────────── */
const LIMITE = 20000
async function pedir(vista, armar, cols = '*') {
  let q = supabase.from(vista).select(cols).limit(LIMITE)
  if (armar) q = armar(q)
  const { data, error } = await q
  if (error) throw new Error(`${vista}: ${error.message}`)
  return data || []
}

/* Pequeño caché de sesión: el módulo se monta y desmonta al navegar */
const cache = new Map()
const VIGENCIA_MS = 5 * 60 * 1000
async function conCache(clave, fn, forzar) {
  const c = cache.get(clave)
  if (!forzar && c && Date.now() - c.t < VIGENCIA_MS) return c.v
  const v = await fn()
  cache.set(clave, { v, t: Date.now() })
  return v
}
export const limpiarCacheRent = () => cache.clear()

export const fetchRentResumen = f => conCache('resumen', () => pedir('v_rent_resumen_mes', q => q.order('periodo')), f)
export const fetchRentControl = f => conCache('control', () => pedir('v_rent_control_mes', q => q.order('periodo')), f)
export const fetchRentVigente = f => conCache('vigente', () => pedir('v_rent_vigente', q => q.order('neto_venta', { ascending: false })), f)
/* Productos cuyas fuentes de costo difieren más de N veces entre sí */
export const fetchRentCostosInconsistentes = f => conCache('inconsistentes', () => pedir('v_rent_costo_inconsistente', q => q.order('neto_venta', { ascending: false })), f)
/* Fecha del PMP de BSALE cargado en Compras (base del costo actual) */
export const fetchRentFechaPmp = f => conCache('fechaPmp', async () => {
  const { data } = await supabase.from('productos_sucursal').select('sync_date').not('sync_date', 'is', null).order('sync_date', { ascending: false }).limit(1)
  return data?.[0]?.sync_date || null
}, f)
export const fetchRentAlertas = f => conCache('alertas', () => pedir('v_rent_alertas', q => q.order('impacto', { ascending: false })), f)
export async function fetchRentConfig(forzar) {
  return conCache('config', async () => {
    const [c, t] = await Promise.all([
      supabase.from('rent_config').select('*').eq('id', 1).maybeSingle(),
      supabase.from('rent_margen_tipo').select('*').order('tipo_producto'),
    ])
    if (c.error) throw new Error('rent_config: ' + c.error.message)
    return { cfg: c.data || null, porTipo: t.data || [] }
  }, forzar)
}
export async function fetchRentBase(desde, hasta, forzar) {
  return conCache(`base|${desde}|${hasta}`, async () => {
    const { data, error } = await supabase.rpc('fn_rent_base', { p_desde: desde, p_hasta: hasta })
    if (error) throw new Error('fn_rent_base: ' + error.message)
    return data || []
  }, forzar)
}
/* Ficha: margen mensual del producto en cada sala, su vigente y sus alertas */
export async function fetchRentProducto(sku) {
  const s = String(sku || '').trim().toUpperCase()
  const [mes, vig, ale, log] = await Promise.all([
    supabase.from('v_rent_sku_mes').select('*').eq('sku', s).order('periodo'),
    supabase.from('v_rent_vigente').select('*').eq('sku', s),
    supabase.from('v_rent_alertas').select('*').eq('sku', s).order('prioridad'),
    supabase.from('rent_alerta_log').select('*').eq('sku', s).order('at', { ascending: false }).limit(20),
  ])
  for (const r of [mes, vig, ale]) if (r.error) throw new Error(r.error.message)
  return { mes: mes.data || [], vigente: vig.data || [], alertas: ale.data || [], log: log.data || [] }
}

/* ── Composición del margen de una fila (detalle al pinchar) ──────── */
const isoDia = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const finDeMes = p => { const [a, m] = p.split('-').map(Number); return isoDia(new Date(a, m, 0)) }
export const diasAtras = n => { const d = hoyCL(); d.setDate(d.getDate() - n); return isoDia(d) }

/* Qué se pide al abrir el detalle: SKU, período en fechas, sala o canal y el texto del encabezado.
   modo 'realizado': la fila de la planilla (sala o salas sumadas) en el rango elegido;
   modo 'vigente': la ventana de las alertas (últimos N días) del canal de la fila. */
export function selComposicion(r, { modo = 'vigente', rango, agrupado, dias = 90, minimo } = {}) {
  const canalFila = r.canal || (r.sucursal_id === 'suc-mp' ? 'mayorista' : 'tiendas')
  const base = { sku: r.sku, producto: r.producto, minimo }
  if (modo === 'realizado' && rango) {
    const sala = agrupado || !r.sucursal_id || r.sucursal_id === 'salas' ? null : r.sucursal_id
    const per = rango.desde === rango.hasta ? nombrePeriodo(rango.desde) : `${nombrePeriodo(rango.desde)} a ${nombrePeriodo(rango.hasta)}`
    return { ...base, desde: `${rango.desde}-01`, hasta: finDeMes(rango.hasta), sucursal: sala, canal: sala ? null : canalFila,
             etiqueta: `${per} · ${sala ? nombreSuc(sala) : canalFila === 'mayorista' ? 'mayorista CD' : 'salas sumadas'}` }
  }
  return { ...base, desde: diasAtras(dias), hasta: diasAtras(0), sucursal: null, canal: canalFila,
           etiqueta: `últimos ${dias} días · ${canalFila === 'mayorista' ? 'mayorista CD' : 'salas'}` }
}

export async function fetchRentComposicion(sel) {
  const { data, error } = await supabase.rpc('fn_rent_composicion', {
    p_sku: sel.sku, p_desde: sel.desde, p_hasta: sel.hasta, p_sucursal: sel.sucursal || null, p_canal: sel.canal || null,
  })
  if (error) throw new Error(error.message)
  return data
}

/* ── Escrituras (todas por funciones con permiso en la base) ──────── */
async function rpc(fn, args) {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  if (data && data.ok === false) throw new Error(data.error || 'No se pudo guardar')
  return data
}
export function gestionarAlertaRent({ sku, canal, tipo, estado, accion, responsable, nota }) {
  cache.delete('alertas')
  return rpc('fn_rent_gestionar', { p_sku: sku, p_canal: canal, p_tipo: tipo, p_estado: estado,
    p_accion: accion || null, p_responsable: responsable || null, p_nota: nota || null })
}
export function guardarConfigRent(campos) { limpiarCacheRent(); return rpc('fn_rent_guardar_config', { p: campos }) }
export function guardarMargenTipo(tipo, margen, nota) {
  limpiarCacheRent()
  return rpc('fn_rent_guardar_margen_tipo', { p_tipo: tipo, p_margen: margen, p_nota: nota || null })
}

/* ── Agregados para las pantallas ─────────────────────────────────── */
const num = v => +v || 0
export const pctMargen = (margen, venta) => (num(venta) > 0 ? (100 * num(margen)) / num(venta) : null)

/* Suma filas (de v_rent_resumen_mes o de fn_rent_base) */
export function sumar(filas) {
  const t = { venta: 0, ventaConCosto: 0, costo: 0, margen: 0, ventaReal: 0, ventaEstimada: 0, ventaSinCosto: 0, ventaServicio: 0, devoluciones: 0 }
  for (const r of filas || []) {
    t.venta += num(r.venta); t.ventaConCosto += num(r.venta_con_costo); t.costo += num(r.costo); t.margen += num(r.margen)
    t.ventaReal += num(r.venta_real); t.ventaEstimada += num(r.venta_estimada); t.ventaSinCosto += num(r.venta_sin_costo)
    t.ventaServicio += num(r.venta_servicio); t.devoluciones += num(r.devoluciones ?? r.neto_dev)
  }
  t.margenPct = pctMargen(t.margen, t.ventaConCosto)
  t.pctReal = t.ventaConCosto + t.ventaSinCosto > 0 ? (100 * t.ventaReal) / (t.ventaConCosto + t.ventaSinCosto) : null
  return t
}

/* Una fila de v_rent_sku_mes llevada a la forma de v_rent_resumen_mes (para sumar) */
export function aResumen(r) {
  const v = num(r.venta)
  return {
    ...r,
    venta_con_costo: r.costo != null ? v : 0,
    venta_real: r.fuente_costo === 'real' ? v : 0,
    venta_estimada: r.fuente_costo === 'estimado' ? v : 0,
    venta_sin_costo: r.fuente_costo === 'sin_costo' ? v : 0,
    venta_servicio: r.fuente_costo === 'servicio' ? v : 0,
    devoluciones: num(r.neto_dev),
  }
}

/* Agrupa filas por una clave y devuelve totales ordenados por venta */
export function agrupar(filas, clave) {
  const m = new Map()
  for (const r of filas || []) {
    const k = typeof clave === 'function' ? clave(r) : r[clave]
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(r)
  }
  return [...m.entries()].map(([k, fs]) => ({ k, ...sumar(fs), filas: fs })).sort((a, b) => b.venta - a.venta)
}

/* Base por producto: suma las sucursales de cada SKU (mayorista queda aparte) */
export function porProducto(base) {
  const m = new Map()
  for (const r of base || []) {
    const k = `${r.sku}|${r.canal}`
    const a = m.get(k) || { ...r, sucursal_id: r.canal === 'mayorista' ? 'suc-mp' : 'salas', sucursales: [], qty_venta: 0, qty_dev: 0, qty_neta: 0,
      neto_venta: 0, neto_dev: 0, venta: 0, venta_con_costo: 0, costo: 0, margen: 0, venta_real: 0, venta_estimada: 0, venta_sin_costo: 0, meses: 0 }
    for (const c of ['qty_venta', 'qty_dev', 'qty_neta', 'neto_venta', 'neto_dev', 'venta', 'venta_con_costo', 'costo', 'margen', 'venta_real', 'venta_estimada', 'venta_sin_costo'])
      a[c] = num(a[c]) + num(r[c])
    a.meses = Math.max(a.meses, num(r.meses))
    a.sucursales.push(r.sucursal_id)
    m.set(k, a)
  }
  return [...m.values()]
}

/* Columnas derivadas de una fila de base (por SKU × sala o por SKU) */
export function derivar(r) {
  const vcc = num(r.venta_con_costo), qv = num(r.qty_venta)
  const total = vcc + num(r.venta_sin_costo)
  return {
    ...r,
    margen_pct: r.costo == null || vcc === 0 ? null : (100 * num(r.margen)) / vcc,
    precio_prom: qv > 0 ? num(r.neto_venta) / qv : null,
    costo_unit_prom: num(r.qty_neta) !== 0 && r.costo != null ? num(r.costo) / num(r.qty_neta) : null,
    dev_pct: qv > 0 ? (100 * num(r.qty_dev)) / qv : null,
    pct_real: total > 0 ? (100 * num(r.venta_real)) / total : null,
    fuente: num(r.venta_sin_costo) > 0 && vcc === 0 ? 'sin_costo'
      : r.segmento === 'servicio' ? 'servicio'
      : num(r.venta_real) > 0 && num(r.venta_estimada) === 0 ? 'real'
      : num(r.venta_real) > 0 ? 'mixto' : 'estimado',
  }
}

/* Tramos de margen para filtrar y colorear */
export const TRAMOS_MARGEN = [
  { k: 'neg', l: 'Bajo 0 %', c: '#B42318', ok: p => p < 0 },
  { k: 'bajo', l: '0 % a mínimo', c: '#C2410C', ok: (p, min) => p >= 0 && p < min },
  { k: 'medio', l: 'Mínimo a 35 %', c: '#B25E09', ok: (p, min) => p >= min && p < 35 },
  { k: 'sano', l: '35 % o más', c: '#1E7A44', ok: p => p >= 35 },
]
export function colorMargen(p, min = 20) {
  if (p == null) return '#6E6E73'
  const t = TRAMOS_MARGEN.find(x => x.ok(p, min))
  return t ? t.c : '#6E6E73'
}
