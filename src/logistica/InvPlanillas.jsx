// ═════════════════════════════════════════════════════════════════════
// InvPlanillas.jsx — Conteo por planilla: digitar, imprimir, cuadrar y conciliar
// por categoría. Outlet de Puertas · Módulo Logística
//
// Requerimientos de Christian Reyes (Dir. de Operaciones) del 14-12-2026 para
// el general del CD del 16-12, que se cuenta con planillas en papel. A cada
// pareja se le asigna una categoría, así que la categoría es la unidad de
// trabajo en todo el flujo:
//   · InvDigitacion        (R1, R2, R3) digitar por planilla: A y B o solo la
//                          cantidad final, con avance, buscador, líneas sin
//                          contar, conteo único y productos encontrados.
//   · InvImprimirPlanillas (R3) inventario completo o por categoría.
//   · InvFotoControl       (R4) totales de control de la foto contra BSALE.
//   · InvResumenCategorias (R3, R6) conciliación por categoría, hoja de
//                          reconteo y ajuste para BSALE.
// Las reglas están en invPlanillas.js; el PDF en invPlanillaPdf.js.
// Estado de las planillas: log_inv_cabeceras.toma (jsonb).
// ═════════════════════════════════════════════════════════════════════

import React, { useState, useEffect, useMemo, useRef } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { LOGO_B64 } from './logo_b64.js'
import { enLotes } from './invTomaNativa.js'
import { sincronizarStockBsale, leerFotoBsale } from './invFotoBsale.js'
import { subirDocumento } from './InvDocumentos.jsx'
import {
  FORMA_AB, FORMA_FINAL, leerToma, armarPlanillas, avancePlanillas, formaSugerida, ordenarPlanillas,
  categoriaDe, resumenFoto, cuadraFoto, resumenCategorias, lineasReconteo, ajusteBsale,
  leerReporteStockBsale, compararFotoConReporte, costoDe, fueraDeTolerancia,
  CAUSAS_EXCEPCION, resumenExcepciones, faltanteAlConfirmar, lineasSinFinal,
} from './invPlanillas.js'
import { armarPlanillaPdf, nombrePlanillaPdf } from './invPlanillaPdf.js'

const C = {
  navy: '#16213E', ink: '#1C1C1E', slate: '#6E6E73', gris: '#767A83', line: '#DADADF', suave: '#F4F5F7',
  rojo: '#B42318', verde: '#1E7A44', azul: '#175CD3', ambar: '#B25E09', morado: '#6941C6',
}
const fN = n => new Intl.NumberFormat('es-CL').format(Math.round(Number(n) || 0))
const fP = n => '$' + fN(n)
const fHora = ts => { try { return new Date(ts).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) } catch { return '' } }
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const num = v => (v === null || v === undefined || v === '' ? null : Number(v))

const S = {
  card: { background: '#fff', border: `1px solid ${C.line}`, borderRadius: 12, padding: 14, marginBottom: 12 },
  input: { padding: '7px 10px', border: `1.5px solid ${C.line}`, borderRadius: 8, fontSize: 13, outline: 'none', fontFamily: 'inherit' },
  th: { padding: '7px 10px', fontSize: 11, fontWeight: 700, color: C.slate, background: '#FAFBFC', borderBottom: `2px solid ${C.line}`, textAlign: 'left', whiteSpace: 'nowrap' },
  td: { padding: '7px 10px', fontSize: 12.5, borderBottom: `1px solid ${C.suave}`, color: C.ink },
  chip: (c, lleno) => ({ display: 'inline-block', padding: '2px 8px', borderRadius: 20, fontSize: 10.5, fontWeight: 700,
    color: lleno ? '#fff' : c, background: lleno ? c : c + '18', whiteSpace: 'nowrap' }),
}
function Boton({ children, onClick, color = C.azul, lleno = true, chico, dis, title, style }) {
  return (
    <button type="button" onClick={dis ? undefined : onClick} disabled={dis} title={title}
      style={{ padding: chico ? '5px 10px' : '8px 14px', borderRadius: 8, fontSize: chico ? 11.5 : 13, fontWeight: 700, fontFamily: 'inherit',
        cursor: dis ? 'not-allowed' : 'pointer', opacity: dis ? 0.5 : 1, border: `1.5px solid ${color}`,
        background: lleno ? color : '#fff', color: lleno ? '#fff' : color, ...style }}>
      {children}
    </button>
  )
}
const ESTADO_PL = {
  PENDIENTE:     { l: 'Pendiente',     c: C.gris },
  EN_DIGITACION: { l: 'En digitación', c: C.ambar },
  DIGITADA:      { l: 'Digitada',      c: C.azul },
  REVISADA:      { l: 'Revisada',      c: C.verde },
}
const nombreForma = f => (f === FORMA_FINAL ? 'Cantidad final' : 'Planilla A y B')

// ── Datos ─────────────────────────────────────────────────────────────
const errorToma = e => (/toma/.test(e?.message || '') && /(column|columna|schema cache)/i.test(e?.message || '')
  ? 'Falta habilitar las planillas en la base de datos (columna "toma"). Avisa al administrador del ERP.'
  : (e?.message || 'No se pudo guardar'))

/** Lee la toma vigente del documento, aplica el cambio y la guarda. Devuelve la toma nueva. */
export async function guardarToma(invId, mutar) {
  const { data, error } = await supabase.from('log_inv_cabeceras').select('toma').eq('id', invId).single()
  if (error) throw new Error(errorToma(error))
  const t = JSON.parse(JSON.stringify(leerToma(data?.toma)))
  const nueva = mutar(t) || t
  const { error: e2 } = await supabase.from('log_inv_cabeceras').update({ toma: nueva }).eq('id', invId)
  if (e2) throw new Error(errorToma(e2))
  return nueva
}

let _pdf = null, _xlsx = null
async function cargarPdf() {
  if (!_pdf) {
    const [m1, m2] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
    const jsPDF = typeof m1.jsPDF === 'function' ? m1.jsPDF : typeof m1.default === 'function' ? m1.default : m1.default?.jsPDF
    const fn = typeof m2.default === 'function' ? m2.default : typeof m2.default?.default === 'function' ? m2.default.default
      : typeof m2.autoTable === 'function' ? m2.autoTable : null
    _pdf = { jsPDF, autoTable: (doc, o) => (fn ? fn(doc, o) : doc.autoTable(o)) }
  }
  return _pdf
}
async function cargarXlsx() { if (!_xlsx) _xlsx = await import('xlsx'); return _xlsx }

/**
 * Último costo conocido para las líneas que aparecieron en el conteo y no
 * tienen costo en la foto (el reporte de BSALE trae costo solo con stock).
 * Busca primero el costo con que ese producto quedó en un inventario
 * anterior y, si no hay, el del maestro de otra bodega.
 */
export async function completarCostos(inv, lineas = []) {
  const faltan = lineas.filter(d => !(costoDe(d) > 0) && num(d.stock_fisico) > 0)
  if (!faltan.length) return { lineas, completadas: 0, sinCosto: 0 }
  const skus = [...new Set(faltan.map(d => String(d.sku || '').trim()).filter(Boolean))]
  const costo = new Map()
  for (let i = 0; i < skus.length; i += 100) {
    const lote = skus.slice(i, i + 100)
    const { data: hist } = await supabase.from('log_inv_detalles').select('sku,costo_unitario,fecha_ultimo_conteo')
      .in('sku', lote).gt('costo_unitario', 0).order('fecha_ultimo_conteo', { ascending: false }).limit(1000)
    for (const h of hist || []) if (!costo.has(h.sku)) costo.set(h.sku, Math.round(Number(h.costo_unitario)))
    const { data: otros } = await supabase.from('log_productos').select('sku,precio_costo').in('sku', lote).gt('precio_costo', 0)
    for (const o of otros || []) if (!costo.has(o.sku)) costo.set(o.sku, Math.round(Number(o.precio_costo)))
  }
  const con = faltan.filter(d => costo.get(String(d.sku || '').trim()) > 0)
  const rs = await enLotes(con, d => { const c = costo.get(String(d.sku).trim())
    return supabase.from('log_inv_detalles').update({ costo_unitario: c, precio_costo_ref: c, tiene_precio_real: false }).eq('id', d.id) })
  const ok = new Map(con.filter((d, i) => !rs[i]?.error).map(d => [d.id, costo.get(String(d.sku).trim())]))
  return {
    lineas: lineas.map(d => (ok.has(d.id) ? { ...d, costo_unitario: ok.get(d.id), precio_costo_ref: ok.get(d.id), tiene_precio_real: false } : d)),
    completadas: ok.size, sinCosto: faltan.length - ok.size,
  }
}

const leerLineas = invId => traerTodas(() => supabase.from('log_inv_detalles').select('*').eq('inventario_id', invId), ['sku', 'id'])

/** Genera y descarga el PDF de las planillas entregadas ([{cat, lineas}] ya numeradas). */
export async function descargarPlanillas(inv, planillas, { sucNombre, modo = 'conteo', completo = false } = {}) {
  const lib = await cargarPdf()
  const { doc, hojas } = armarPlanillaPdf(lib, inv, planillas, { sucNombre, modo, logo: LOGO_B64, fechaInventario: inv.fecha_planificada })
  doc.save(nombrePlanillaPdf(inv, planillas, { modo, completo }))
  return hojas.length
}

// ═════════════════════════════════════════════════════════════════════
// Digitación por planilla
// ═════════════════════════════════════════════════════════════════════
export default function InvDigitacion({ inv, detalles, setDetalles, cu, onToma, onRecargar }) {
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const planillas = useMemo(() => armarPlanillas(detalles, toma), [detalles, toma])
  const avance = useMemo(() => avancePlanillas(planillas), [planillas])
  const [catSel, setCatSel] = useState(null)
  const [col, setCol] = useState('A')            // planilla que se está digitando en A/B
  const [borr, setBorr] = useState({})           // id → texto en edición
  const [estadoFila, setEstadoFila] = useState({}) // id → 'ok' | 'error'
  const [busca, setBusca] = useState('')
  const [filtro, setFiltro] = useState('todas')  // todas | pendientes | frenos
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [conto, setConto] = useState('')         // quién contó la planilla en pantalla
  const [verFrenos, setVerFrenos] = useState(false)
  const [confirma, setConfirma] = useState(null) // clave de la acción que espera segundo clic
  const [enc, setEnc] = useState(null)           // formulario de producto encontrado
  const [exc, setExc] = useState(null)           // formulario de excepción: {cat, lineas, causa, detalle, titulo}
  const [verDif, setVerDif] = useState(false)    // diferencias de la planilla terminada (jefe de bodega o director)
  const refs = useRef({})
  const foco = useRef(null)

  const pl = planillas.find(p => p.cat === catSel) || null
  const esFinal = pl?.forma === FORMA_FINAL
  const colReal = esFinal ? 'A' : col
  const campo = colReal === 'B' ? 'contador2' : 'contador1'
  const claveMeta = esFinal ? 'f' : colReal === 'B' ? 'b' : 'a'
  const claveConto = esFinal ? 'pareja' : colReal === 'B' ? 'cb' : 'ca'
  const terminada = !!pl?.meta?.[claveMeta]
  const titulo = esFinal ? 'CANTIDAD FINAL' : `PLANILLA ${colReal}`

  useEffect(() => { setConto(pl?.meta?.[claveConto] || ''); setBorr({}); setEstadoFila({}); setEnc(null); setVerDif(false) }, [catSel, claveConto])
  useEffect(() => {
    if (foco.current && refs.current[foco.current]) { refs.current[foco.current].focus(); refs.current[foco.current].select?.(); foco.current = null }
  })

  const aplicarToma = async mutar => {
    setOcupado(true)
    try { const t = await guardarToma(inv.id, mutar); onToma(t); return t }
    catch (e) { setMsg('❌ ' + e.message); return null }
    finally { setOcupado(false) }
  }

  // ── Cantidades ──
  const guardarValor = async (d, texto) => {
    const limpio = String(texto ?? '').trim().replace(',', '.')
    const v = limpio === '' ? null : Number(limpio)
    if (v !== null && (!Number.isFinite(v) || v < 0)) { setEstadoFila(p => ({ ...p, [d.id]: 'error' })); return }
    if (num(d[`${campo}_cantidad`]) === v && !d.reconteo_completado) { setBorr(p => { const n = { ...p }; delete n[d.id]; return n }); return }
    const ts = new Date().toISOString()
    const cambios = {
      [`${campo}_cantidad`]: v,
      [`${campo}_nombre`]: v === null ? null : (conto.trim() || cu.nombre),
      [`${campo}_at`]: v === null ? null : ts,
      fecha_ultimo_conteo: ts,
      // Si la línea estaba confirmada en 0, digitar una cantidad deja sin efecto esa confirmación
      ...(d.reconteo_completado ? { stock_fisico: null, reconteo_completado: false, reconteo_cantidad: null, reconteo_by: null, reconteo_at: null } : {}),
    }
    const { error } = await supabase.from('log_inv_detalles').update(cambios).eq('id', d.id)
    if (error) { setEstadoFila(p => ({ ...p, [d.id]: 'error' })); setMsg(`❌ Línea ${d.n}: ${error.message}`); return }
    setDetalles(prev => prev.map(x => (x.id === d.id ? { ...x, ...cambios } : x)))
    setBorr(p => { const n = { ...p }; delete n[d.id]; return n })
    setEstadoFila(p => ({ ...p, [d.id]: 'ok' }))
  }
  const alTeclear = (e, i) => {
    if (!pl) return
    const mover = k => { const sig = pl.lineas[i + k]; if (sig && refs.current[sig.id]) { e.preventDefault(); refs.current[sig.id].focus(); refs.current[sig.id].select?.() } }
    if (e.key === 'Enter' || e.key === 'ArrowDown') mover(1)
    else if (e.key === 'ArrowUp') mover(-1)
  }

  // ── Planilla ──
  const tieneDatos = p => p.conA > 0 || p.conB > 0 || p.meta.a || p.meta.b || p.meta.f
  const cambiarForma = async forma => {
    if (!pl || pl.forma === forma) return
    if (tieneDatos(pl)) { setMsg('⚠️ La forma de registro se elige antes de empezar a digitar la planilla.'); return }
    await aplicarToma(t => { t.planillas[pl.cat] = { ...(t.planillas[pl.cat] || {}), forma } })
  }
  const cambiarFormaDocumento = async forma => {
    if (toma.forma === forma) return
    // Las planillas que ya tienen datos conservan la forma con que se empezaron
    const fijas = planillas.filter(tieneDatos).map(p => [p.cat, p.forma])
    await aplicarToma(t => { fijas.forEach(([cat, f]) => { t.planillas[cat] = { ...(t.planillas[cat] || {}), forma: f } }); t.forma = forma })
  }
  const aplicarSugeridas = async () => {
    const libres = planillas.filter(p => !tieneDatos(p)).map(p => [p.cat, formaSugerida(p)])
    const t = await aplicarToma(tt => { libres.forEach(([cat, f]) => { tt.planillas[cat] = { ...(tt.planillas[cat] || {}), forma: f } }) })
    if (t) setMsg(`✅ Forma sugerida aplicada a ${libres.length} planilla(s) sin digitar: A y B donde hay productos clase A, cantidad final en el resto.`)
  }
  const guardarConto = async () => {
    if (!pl || (pl.meta[claveConto] || '') === conto.trim()) return
    await aplicarToma(t => { t.planillas[pl.cat] = { ...(t.planillas[pl.cat] || {}), [claveConto]: conto.trim() } })
  }
  const terminar = async () => {
    if (!pl) return
    // Lo que quedó escrito sin salir de la casilla se guarda antes de terminar
    for (const [id, texto] of Object.entries(borr)) { const d = pl.lineas.find(x => x.id === id); if (d) await guardarValor(d, texto) }
    const ts = new Date().toISOString()
    const t = await aplicarToma(tt => { tt.planillas[pl.cat] = { ...(tt.planillas[pl.cat] || {}), forma: pl.forma, [claveConto]: conto.trim(), [claveMeta]: { por: cu.nombre, at: ts } } })
    if (t) setMsg(`✅ ${titulo} de ${pl.cat} terminada.`)
  }
  const reabrir = async () => {
    if (!pl) return
    await aplicarToma(t => { const m = { ...(t.planillas[pl.cat] || {}) }; delete m[claveMeta]; delete m.rev; t.planillas[pl.cat] = m })
  }

  // ── Frenos para pasar a conciliación ──
  const confirmarEnCero = async lineas => {
    setOcupado(true); setConfirma(null)
    try {
      const ts = new Date().toISOString()
      const cambios = { stock_fisico: 0, reconteo_completado: true, reconteo_cantidad: 0, reconteo_by: cu.nombre, reconteo_at: ts, requiere_reconteo: false, fecha_ultimo_conteo: ts }
      const rs = await enLotes(lineas, d => supabase.from('log_inv_detalles').update(cambios).eq('id', d.id))
      const fallidas = rs.filter(r => r?.error).length
      if (fallidas) throw new Error(`${fallidas} línea(s) no se pudieron confirmar. Reintenta.`)
      const ids = new Set(lineas.map(d => d.id))
      setDetalles(prev => prev.map(x => (ids.has(x.id) ? { ...x, ...cambios } : x)))
      setMsg(`✅ ${lineas.length} línea(s) confirmada(s) en 0 por ${cu.nombre}: quedan como faltantes.`)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const aceptarUnico = async p => {
    setConfirma(null)
    const ts = new Date().toISOString()
    const t = await aplicarToma(tt => { tt.planillas[p.cat] = { ...(tt.planillas[p.cat] || {}), unico: { por: cu.nombre, at: ts, lineas: p.unicos.length } } })
    if (t) setMsg(`✅ ${p.cat}: ${p.unicos.length} línea(s) con un solo conteo aceptadas por ${cu.nombre}.`)
  }
  // Excepción: producto o categoría que no se alcanzó a inventariar. No queda en
  // 0 ni se ajusta: se informa aparte y la valida el Director antes de cerrar.
  const registrarExcepcion = async () => {
    if (!exc) return
    if (!exc.causa) { setMsg('⚠️ Elige la causa de la excepción.'); return }
    if (exc.causa === 'Otra' && (exc.detalle || '').trim().length < 5) { setMsg('⚠️ Con la causa "Otra" hay que escribir el detalle.'); return }
    const ts = new Date().toISOString()
    const ids = exc.lineas.map(d => d.id)
    const t = await aplicarToma(tt => {
      ids.forEach(id => { tt.excepciones[id] = { causa: exc.causa, detalle: (exc.detalle || '').trim(), por: cu.nombre, at: ts } })
      delete tt.excepcionesVal   // excepciones nuevas: el Director valida de nuevo
    })
    if (t) { setMsg(`✅ ${ids.length} producto(s) de ${exc.cat} quedan como "No inventariado — excepción" (${exc.causa}), informado por ${cu.nombre}. No se ajustan ni entran en el ERI.`); setExc(null) }
  }
  const quitarExcepcion = async lineas => {
    const ids = lineas.map(d => d.id)
    await aplicarToma(tt => { ids.forEach(id => { delete tt.excepciones[id] }) })
  }
  // Reconteo de una categoría terminada, sin esperar al resto del inventario
  const mandarAReconteo = async p => {
    const ls = p.resueltas.filter(x => x.r.requiere_reconteo && !x.d.requiere_reconteo && !x.d.reconteo_completado).map(x => x.d)
    if (!ls.length) { setMsg(`${p.cat}: no hay líneas nuevas para mandar a reconteo.`); return }
    setOcupado(true)
    try {
      const cambios = { requiere_reconteo: true, reconteo_solicitado_por: cu.nombre, reconteo_solicitado_at: new Date().toISOString() }
      const rs = await enLotes(ls, d => supabase.from('log_inv_detalles').update(cambios).eq('id', d.id))
      if (rs.some(r => r?.error)) throw new Error('Algunas líneas no se pudieron marcar. Reintenta.')
      const ids = new Set(ls.map(d => d.id))
      setDetalles(prev => prev.map(x => (ids.has(x.id) ? { ...x, ...cambios } : x)))
      setMsg(`✅ ${p.cat}: ${ls.length} línea(s) en reconteo. Se ingresan en la pestaña Reconteo; el documento sigue En Conteo.`)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const imprimirReconteo = async p => {
    const ls = p.resueltas.filter(x => (x.r.requiere_reconteo || x.r.bloquea) && !x.d.reconteo_completado).map(x => x.d)
    if (!ls.length) { setMsg(`${p.cat}: no tiene líneas para recontar.`); return }
    setOcupado(true)
    try { await descargarPlanillas(inv, [{ cat: p.cat, lineas: ls }], { sucNombre: inv.sucursal_nombre || inv.sucursal_codigo, modo: 'reconteo' }); setMsg(`✅ Hoja de reconteo de ${p.cat}: ${ls.length} línea(s).`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }

  const irALinea = (cat, id, columna) => { setCatSel(cat); if (columna) setCol(columna); setBusca(''); foco.current = id }

  // ── Producto encontrado ──
  const buscarEncontrado = async q => {
    const txt = q.trim()
    setEnc(p => ({ ...p, q, res: null, sel: null }))
    if (txt.length < 3) return
    const n = norm(txt)
    const enDoc = planillas.flatMap(p => p.lineas.map(d => ({ ...d, cat: p.cat })))
      .filter(d => norm(d.producto).includes(n) || norm(d.sku).includes(n)).slice(0, 8)
    const seguro = txt.replace(/[%,()*]/g, ' ').trim()
    const { data } = await supabase.from('log_productos').select('sku,producto,tipo_producto,stock_actual,precio_costo')
      .eq('sucursal_codigo', inv.sucursal_codigo).eq('activo', true)
      .or(`producto.ilike.%${seguro}%,sku.ilike.%${seguro}%`).limit(25)
    const skusDoc = new Set(detalles.map(d => String(d.sku || '').trim().toUpperCase()))
    const fuera = (data || []).filter(p => !skusDoc.has(String(p.sku || '').trim().toUpperCase())).slice(0, 12)
    setEnc(p => (p && p.q === q ? { ...p, res: { enDoc, fuera } } : p))
  }
  const agregarEncontrado = async () => {
    if (!pl || !enc) return
    const cant = Number(String(enc.cant ?? '').replace(',', '.'))
    if (!Number.isFinite(cant) || cant <= 0) { setMsg('⚠️ Indica la cantidad encontrada.'); return }
    const prod = enc.sel
    const nombreManual = (enc.manual || '').trim()
    if (!prod && nombreManual.length < 4) { setMsg('⚠️ Elige el producto de la lista o escribe su nombre completo.'); return }
    setOcupado(true)
    try {
      const ts = new Date().toISOString()
      const costo = Math.round(Number(prod?.precio_costo) || 0)
      const fila = {
        inventario_id: inv.id,
        sku: prod?.sku || `ENCONTRADO-${Date.now().toString(36).toUpperCase()}`,
        producto: prod?.producto || nombreManual,
        tipo_producto: prod ? (prod.tipo_producto || '') : (pl.lineas[0]?.tipo_producto || pl.cat),
        cat_abcd: 'D', metodo_conteo: 'UNICO_SIN_VERIF', requiere_verificacion_b: false, hallazgo_inesperado: true,
        stock_sistema: Number(prod?.stock_actual) || 0,
        costo_unitario: costo, precio_costo_ref: costo, tiene_precio_real: costo > 0,
        stock_fisico: null,
        [`${campo}_cantidad`]: cant, [`${campo}_nombre`]: conto.trim() || cu.nombre, [`${campo}_at`]: ts,
        obs_contador: 'Producto encontrado: no estaba en la planilla', obs_contador_nombre: cu.nombre, obs_contador_at: ts,
        fecha_ultimo_conteo: ts,
      }
      const { data, error } = await supabase.from('log_inv_detalles').insert(fila).select().single()
      if (error) throw error
      const t = await guardarToma(inv.id, tt => { tt.agregadas.push({ sku: fila.sku, motivo: 'encontrado', por: cu.nombre, at: ts }) })
      onToma(t)
      setDetalles(prev => [...prev, data || fila])
      setEnc(null)
      setMsg(`✅ Producto encontrado agregado: ${fila.producto} (${fN(cant)}). Queda al final de su planilla y entra en la conciliación.`)
    } catch (e) { setMsg('❌ ' + errorToma(e)) }
    finally { setOcupado(false) }
  }

  // ── Listas ──
  const resultados = useMemo(() => {
    const n = norm(busca.trim())
    if (n.length < 2) return null
    return planillas.flatMap(p => p.lineas.filter(d => norm(d.producto).includes(n) || norm(d.sku).includes(n)).map(d => ({ ...d, cat: p.cat }))).slice(0, 40)
  }, [busca, planillas])
  const visibles = planillas.filter(p => filtro === 'todas' ? true
    : filtro === 'pendientes' ? (p.estado === 'PENDIENTE' || p.estado === 'EN_DIGITACION')
    : (p.sinContar.length > 0 || p.unicos.length > 0))
  const hayFrenos = avance.sinContar > 0 || avance.unicos > 0
  const pct = avance.total ? Math.round(avance.digitadas / avance.total * 100) : 0

  return (
    <div>
      {/* Avance general */}
      <div style={{ ...S.card, padding: '12px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: C.navy }}>
            {avance.digitadas} de {avance.total} planillas digitadas
          </div>
          <div style={{ flex: 1, minWidth: 160, height: 8, background: '#E5E7EB', borderRadius: 4, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${pct}%`, background: pct === 100 ? C.verde : C.azul }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: C.slate }}>
            Registro por defecto:
            {[FORMA_AB, FORMA_FINAL].map(f => (
              <Boton key={f} chico lleno={toma.forma === f} color={C.navy} dis={ocupado} onClick={() => cambiarFormaDocumento(f)}>{nombreForma(f)}</Boton>
            ))}
            <Boton chico lleno={false} color={C.morado} dis={ocupado} onClick={aplicarSugeridas}
              title="A y B en las planillas con productos clase A; cantidad final en el resto. Solo cambia las planillas sin digitar.">Usar sugeridas</Boton>
            {onRecargar && <Boton chico lleno={false} color={C.gris} dis={ocupado} onClick={onRecargar}
              title="Trae lo que digitaron otras personas en este documento">↻ Actualizar</Boton>}
          </div>
        </div>
        {hayFrenos && (
          <div style={{ marginTop: 10, padding: '9px 12px', borderRadius: 8, background: C.ambar + '12', border: `1.5px solid ${C.ambar}40` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: C.ambar, flex: 1 }}>
                Para pasar a conciliación falta resolver:
                {avance.sinContar > 0 && ` ${avance.sinContar} línea(s) sin contar con stock en la foto`}
                {avance.sinContar > 0 && avance.unicos > 0 && ' ·'}
                {avance.unicos > 0 && ` ${avance.unicos} línea(s) con un solo conteo en planillas A y B`}
              </div>
              <Boton chico lleno={false} color={C.ambar} onClick={() => setVerFrenos(v => !v)}>{verFrenos ? 'Ocultar' : 'Ver y resolver'}</Boton>
            </div>
            {verFrenos && planillas.filter(p => p.sinContar.length || p.unicos.length).map(p => (
              <div key={p.cat} style={{ marginTop: 10, paddingTop: 8, borderTop: `1px solid ${C.ambar}30` }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: C.ink, marginBottom: 4 }}>{p.cat}</div>
                {p.unicos.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6, fontSize: 12, color: C.ink }}>
                    <span>{p.unicos.length} línea(s) con un solo conteo (falta la planilla {p.conA >= p.conB ? 'B' : 'A'}).</span>
                    <Boton chico lleno={false} onClick={() => irALinea(p.cat, p.unicos[0].id, p.conA >= p.conB ? 'B' : 'A')}>Digitar la que falta</Boton>
                    <Boton chico color={C.ambar} lleno={confirma === 'u:' + p.cat} dis={ocupado}
                      onClick={() => (confirma === 'u:' + p.cat ? aceptarUnico(p) : setConfirma('u:' + p.cat))}>
                      {confirma === 'u:' + p.cat ? `Confirmar: acepto con mi nombre (${cu.nombre})` : 'Aceptar el conteo único'}
                    </Boton>
                  </div>
                )}
                {p.sinContar.length > 0 && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4, fontSize: 12, color: C.ink }}>
                      <span>{p.sinContar.length} línea(s) sin contar con stock en la foto:</span>
                      <Boton chico color={C.rojo} lleno={confirma === 'c:' + p.cat} dis={ocupado}
                        onClick={() => (confirma === 'c:' + p.cat ? confirmarEnCero(p.sinContar) : setConfirma('c:' + p.cat))}>
                        {confirma === 'c:' + p.cat
                          ? (() => { const f = faltanteAlConfirmar(p.sinContar); return `Confirmar con mi nombre (${cu.nombre}): ${fN(f.unidades)} unidades y ${fP(f.valor)} quedan como faltante` })()
                          : 'Confirmar todas en 0'}
                      </Boton>
                      <Boton chico lleno={false} color={C.morado} dis={ocupado}
                        onClick={() => setExc({ cat: p.cat, lineas: p.sinContar, causa: '', detalle: '', titulo: `las ${p.sinContar.length} líneas sin contar` })}>
                        No se inventariaron (excepción)
                      </Boton>
                      <Boton chico lleno={false} color={C.morado} dis={ocupado}
                        title="Toda línea de la categoría que no tiene cantidad, también las sin stock en la foto"
                        onClick={() => { const ls = p.lineas.filter(d => d.contador1_cantidad == null && d.contador2_cantidad == null && !d.reconteo_completado && !toma.excepciones[d.id])
                          setExc({ cat: p.cat, lineas: ls, causa: '', detalle: '', titulo: `la categoría completa (${ls.length} líneas sin cantidad)` }) }}>
                        Categoría completa como excepción
                      </Boton>
                    </div>
                    {confirma === 'c:' + p.cat && (() => { const f = faltanteAlConfirmar(p.sinContar); return (
                      <div style={{ fontSize: 12, color: C.rojo, fontWeight: 600, marginBottom: 6 }}>
                        Confirmar en 0 significa que se buscaron y no están: {fN(f.lineas)} productos, {fN(f.unidades)} unidades y {fP(f.valor)} quedan como faltante y se ajustan en BSALE.
                        Si no se alcanzaron a contar, usa "No se inventariaron (excepción)".
                      </div>) })()}
                    {p.sinContar.slice(0, 60).map(d => (
                      <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 12 }}>
                        <span style={{ width: 34, fontWeight: 700, color: C.slate }}>N° {d.n}</span>
                        <span style={{ flex: 1 }}>{d.producto}</span>
                        <Boton chico lleno={false} onClick={() => irALinea(p.cat, d.id)}>Ir a digitar</Boton>
                        <Boton chico lleno={false} color={C.rojo} dis={ocupado} onClick={() => confirmarEnCero([d])}>Confirmar en 0</Boton>
                        <Boton chico lleno={false} color={C.morado} dis={ocupado} onClick={() => setExc({ cat: p.cat, lineas: [d], causa: '', detalle: '', titulo: d.producto })}>Excepción</Boton>
                      </div>
                    ))}
                    {p.sinContar.length > 60 && <div style={{ fontSize: 11, color: C.slate }}>… y {p.sinContar.length - 60} más.</div>}
                  </>
                )}
                {exc && exc.cat === p.cat && (
                  <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: C.morado + '0D', border: `1.5px solid ${C.morado}40` }}>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: C.morado, marginBottom: 6 }}>No inventariado — excepción: {exc.titulo}</div>
                    <div style={{ fontSize: 11.5, color: C.slate, marginBottom: 8, lineHeight: 1.5 }}>
                      No queda en 0 ni se ajusta: el stock del sistema se mantiene y no entra en el ERI ni en la pérdida. Se informa aparte y el Director de Operaciones la valida antes de cerrar.
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <select style={{ ...S.input, minWidth: 220 }} value={exc.causa} onChange={e => setExc(x => ({ ...x, causa: e.target.value }))}>
                        <option value="">Causa (obligatoria)...</option>
                        {CAUSAS_EXCEPCION.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                      <input style={{ ...S.input, flex: 1, minWidth: 200 }} placeholder={exc.causa === 'Otra' ? 'Detalle (obligatorio)' : 'Detalle (opcional)'}
                        value={exc.detalle} onChange={e => setExc(x => ({ ...x, detalle: e.target.value }))} />
                      <span style={{ fontSize: 11.5, color: C.slate }}>Informa: {cu.nombre}</span>
                      <Boton chico color={C.morado} dis={ocupado || !exc.lineas.length} onClick={registrarExcepcion}>Registrar excepción ({exc.lineas.length})</Boton>
                      <Boton chico lleno={false} color={C.gris} onClick={() => setExc(null)}>Cancelar</Boton>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {msg && (
          <div style={{ marginTop: 10, padding: '7px 10px', borderRadius: 8, fontSize: 12, fontWeight: 600,
            background: msg.startsWith('✅') ? C.verde + '15' : msg.startsWith('❌') ? C.rojo + '15' : C.ambar + '15',
            color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {/* Planillas */}
        <div style={{ ...S.card, width: 320, flexShrink: 0, padding: 10 }}>
          <input style={{ ...S.input, width: '100%', boxSizing: 'border-box', marginBottom: 8 }} placeholder="🔍 Buscar producto en todo el documento"
            value={busca} onChange={e => setBusca(e.target.value)} />
          {resultados ? (
            <div>
              <div style={{ fontSize: 11, color: C.slate, marginBottom: 4 }}>{resultados.length} resultado(s){resultados.length === 40 ? ' (primeros 40)' : ''}</div>
              {resultados.map(d => (
                <div key={d.id} onClick={() => irALinea(d.cat, d.id)}
                  style={{ padding: '6px 8px', borderRadius: 8, cursor: 'pointer', marginBottom: 3, background: C.suave, fontSize: 12 }}>
                  <div style={{ fontWeight: 600, color: C.ink }}>{d.producto}</div>
                  <div style={{ fontSize: 10.5, color: C.slate }}>{d.cat} · línea {d.n}</div>
                </div>
              ))}
              {resultados.length === 0 && <div style={{ fontSize: 12, color: C.slate, padding: 6 }}>No está en el documento. Si lo encontraron en bodega, agrégalo desde su planilla con "Producto encontrado".</div>}
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                {[['todas', `Todas (${planillas.length})`], ['pendientes', 'Por digitar'], ['frenos', 'Con pendientes']].map(([k, l]) => (
                  <div key={k} onClick={() => setFiltro(k)} style={{ ...S.chip(C.azul, filtro === k), cursor: 'pointer', padding: '4px 9px' }}>{l}</div>
                ))}
              </div>
              <div style={{ maxHeight: 560, overflowY: 'auto' }}>
                {visibles.map(p => {
                  const e = ESTADO_PL[p.estado]
                  return (
                    <div key={p.cat} onClick={() => setCatSel(p.cat)}
                      style={{ padding: '8px 9px', borderRadius: 8, cursor: 'pointer', marginBottom: 4,
                        border: `1.5px solid ${catSel === p.cat ? C.azul : 'transparent'}`, background: catSel === p.cat ? C.azul + '0D' : C.suave }}>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: C.ink }}>{p.cat}</div>
                      <div style={{ display: 'flex', gap: 5, alignItems: 'center', marginTop: 3, flexWrap: 'wrap' }}>
                        <span style={S.chip(e.c)}>{e.l}</span>
                        <span style={S.chip(p.forma === FORMA_FINAL ? C.morado : C.navy)}>{p.forma === FORMA_FINAL ? 'Final' : 'A y B'}</span>
                        <span style={{ fontSize: 10.5, color: C.slate }}>
                          {p.forma === FORMA_FINAL ? `${p.conA}/${p.total}` : `A ${p.conA}/${p.total} · B ${p.conB}/${p.total}`}
                        </span>
                        {(p.sinContar.length > 0 || p.unicos.length > 0) && p.estado !== 'PENDIENTE' && <span style={S.chip(C.ambar)}>⚠ {p.sinContar.length + p.unicos.length}</span>}
                      </div>
                    </div>
                  )
                })}
                {visibles.length === 0 && <div style={{ fontSize: 12, color: C.slate, padding: 8 }}>Sin planillas en este filtro.</div>}
              </div>
            </>
          )}
        </div>

        {/* Planilla en digitación */}
        <div style={{ flex: 1, minWidth: 420 }}>
          {!pl ? (
            <div style={{ ...S.card, textAlign: 'center', padding: 40, color: C.slate }}>
              <div style={{ fontSize: 30 }}>📋</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: C.ink, marginTop: 6 }}>Elige la planilla que tienes en la mano</div>
              <div style={{ fontSize: 12, marginTop: 4 }}>Cada planilla es una categoría. Las líneas salen en el mismo orden y con el mismo número que la hoja impresa.</div>
            </div>
          ) : (
            <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
              <div style={{ background: esFinal ? C.morado : colReal === 'B' ? '#7F56D9' : C.azul, color: '#fff', padding: '12px 16px' }}>
                <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.85, letterSpacing: 0.5 }}>ESTÁS DIGITANDO</div>
                <div style={{ fontSize: 24, fontWeight: 800, lineHeight: 1.15 }}>{titulo}</div>
                <div style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>{pl.cat} · {pl.total} líneas</div>
              </div>
              <div style={{ padding: '12px 16px' }}>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 10 }}>
                  <div>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>FORMA DE REGISTRO DE ESTA PLANILLA</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {[FORMA_AB, FORMA_FINAL].map(f => (
                        <Boton key={f} chico lleno={pl.forma === f} color={f === FORMA_FINAL ? C.morado : C.azul} dis={ocupado || (tieneDatos(pl) && pl.forma !== f)}
                          title={tieneDatos(pl) ? 'Se elige antes de empezar a digitar la planilla' : ''} onClick={() => cambiarForma(f)}>{nombreForma(f)}</Boton>
                      ))}
                    </div>
                    <div style={{ fontSize: 10.5, color: C.slate, marginTop: 3 }}>
                      Sugerida: {nombreForma(formaSugerida(pl))}{pl.claseA > 0 ? ` (${pl.claseA} producto(s) clase A)` : ' (sin productos clase A)'}
                    </div>
                  </div>
                  {!esFinal && (
                    <div>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>¿QUÉ PLANILLA TIENES EN LA MANO?</div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {['A', 'B'].map(k => (
                          <Boton key={k} lleno={col === k} color={k === 'B' ? '#7F56D9' : C.azul} onClick={() => setCol(k)}>
                            Planilla {k}{pl.meta[k.toLowerCase()] ? ' ✓' : ''}
                          </Boton>
                        ))}
                      </div>
                    </div>
                  )}
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>{esFinal ? 'PAREJA QUE CONTÓ' : `QUIÉN CONTÓ LA PLANILLA ${colReal}`}</div>
                    <input style={{ ...S.input, width: '100%', boxSizing: 'border-box' }} placeholder="Nombre(s) de la hoja firmada" value={conto}
                      disabled={terminada} onChange={e => setConto(e.target.value)} onBlur={guardarConto} />
                    <div style={{ fontSize: 10.5, color: C.slate, marginTop: 3 }}>Digita: {cu.nombre}</div>
                  </div>
                </div>
                <div style={{ fontSize: 11.5, color: C.slate, marginBottom: 8, lineHeight: 1.5 }}>
                  {esFinal
                    ? 'La pareja ya cruzó sus planillas en papel: se digita una sola cantidad por línea. Se compara con la foto y lo que quede fuera de tolerancia va a reconteo.'
                    : 'Se digitan las dos planillas por separado. El sistema compara A contra B por línea y manda a reconteo las que no coinciden.'}
                  {' '}Una línea en blanco es "no se contó"; si no había, escribe 0. Enter baja a la línea siguiente.
                </div>

                <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead><tr>
                      <th style={{ ...S.th, width: 44, textAlign: 'center' }}>N°</th>
                      <th style={S.th}>Producto</th>
                      <th style={{ ...S.th, width: 150, textAlign: 'center' }}>{titulo}</th>
                    </tr></thead>
                    <tbody>
                      {pl.lineas.map((d, i) => {
                        const enBase = d[`${campo}_cantidad`]
                        const valor = borr[d.id] !== undefined ? borr[d.id] : (enBase ?? '')
                        const est = borr[d.id] !== undefined ? 'edit' : estadoFila[d.id] || (enBase !== null && enBase !== undefined ? 'ok' : '')
                        return (
                          <tr key={d.id} style={{ background: i % 2 ? '#FAFAFA' : '#fff' }}>
                            <td style={{ ...S.td, textAlign: 'center', fontWeight: 800, color: C.navy }}>{d.n}</td>
                            <td style={S.td}>
                              <div style={{ fontWeight: 500 }}>{d.producto}</div>
                              <div style={{ fontSize: 10, color: C.gris }}>
                                {d.sku}{d.agregada && <span style={{ ...S.chip(C.ambar), marginLeft: 6 }}>{d.hallazgo_inesperado ? 'Encontrado' : 'Agregado después'}</span>}
                                {d.reconteo_completado && num(d.stock_fisico) === 0 && <span style={{ ...S.chip(C.rojo), marginLeft: 6 }}>Confirmada en 0 por {d.reconteo_by || '—'}</span>}
                              </div>
                            </td>
                            <td style={{ ...S.td, textAlign: 'center' }}>
                              <input ref={el => { if (el) refs.current[d.id] = el; else delete refs.current[d.id] }}
                                inputMode="decimal" value={valor} disabled={terminada} placeholder="—"
                                onChange={e => setBorr(p => ({ ...p, [d.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                                onBlur={e => { if (borr[d.id] !== undefined) guardarValor(d, e.target.value) }}
                                onKeyDown={e => alTeclear(e, i)}
                                style={{ ...S.input, width: 84, textAlign: 'center', fontSize: 14, fontWeight: 700,
                                  borderColor: est === 'error' ? C.rojo : est === 'edit' ? C.ambar : est === 'ok' ? C.verde + '90' : C.line,
                                  background: terminada ? C.suave : '#fff' }} />
                              <span style={{ display: 'inline-block', width: 18, fontSize: 12, color: est === 'error' ? C.rojo : C.verde }}>
                                {est === 'ok' ? '✓' : est === 'error' ? '✕' : ''}
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Producto encontrado */}
                {!terminada && (
                  <div style={{ marginTop: 10 }}>
                    {!enc ? (
                      <Boton chico lleno={false} color={C.ambar} onClick={() => setEnc({ q: '', res: null, sel: null, cant: '', manual: '' })}>
                        + Producto encontrado que no está en la planilla
                      </Boton>
                    ) : (
                      <div style={{ padding: 12, borderRadius: 10, background: C.ambar + '0D', border: `1.5px solid ${C.ambar}40` }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: C.ambar, marginBottom: 6 }}>Producto encontrado (anotado en las líneas "+" de la hoja)</div>
                        <input style={{ ...S.input, width: '100%', boxSizing: 'border-box' }} placeholder="Busca por nombre o SKU (mínimo 3 letras)" autoFocus
                          value={enc.q} onChange={e => buscarEncontrado(e.target.value)} />
                        {enc.res && (
                          <div style={{ marginTop: 8 }}>
                            {enc.res.enDoc.map(d => (
                              <div key={d.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', fontSize: 12 }}>
                                <span style={{ flex: 1 }}><strong>{d.producto}</strong> — ya está en {d.cat}, línea {d.n}: anota ahí la cantidad (súmala a lo contado).</span>
                                <Boton chico lleno={false} onClick={() => irALinea(d.cat, d.id)}>Ir</Boton>
                              </div>
                            ))}
                            {enc.res.fuera.map(p => (
                              <div key={p.sku} onClick={() => setEnc(x => ({ ...x, sel: p, manual: '' }))}
                                style={{ padding: '6px 8px', borderRadius: 8, cursor: 'pointer', marginBottom: 3, fontSize: 12,
                                  border: `1.5px solid ${enc.sel?.sku === p.sku ? C.ambar : 'transparent'}`, background: enc.sel?.sku === p.sku ? '#fff' : C.suave }}>
                                <strong>{p.producto}</strong> <span style={{ color: C.slate }}>· {p.tipo_producto || 'sin categoría'} · {p.sku}</span>
                              </div>
                            ))}
                            {enc.res.enDoc.length === 0 && enc.res.fuera.length === 0 && (
                              <div style={{ fontSize: 12, color: C.slate, marginBottom: 6 }}>No está en el maestro de esta bodega. Escribe su nombre completo y quedará como producto sin código:</div>
                            )}
                            {enc.res.fuera.length === 0 && (
                              <input style={{ ...S.input, width: '100%', boxSizing: 'border-box', marginTop: 4 }} placeholder="Nombre completo del producto encontrado"
                                value={enc.manual} onChange={e => setEnc(x => ({ ...x, manual: e.target.value, sel: null }))} />
                            )}
                            {enc.sel && inv.tipo_inventario !== 'GENERAL' && (
                              <div style={{ fontSize: 11.5, color: C.rojo, marginTop: 6, fontWeight: 600 }}>
                                Se agrega al conteo con su stock del sistema: hay que contar todas sus unidades en la bodega, no solo las encontradas aquí.
                              </div>
                            )}
                          </div>
                        )}
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
                          <input style={{ ...S.input, width: 110, textAlign: 'center' }} placeholder="Cantidad" inputMode="decimal"
                            value={enc.cant} onChange={e => setEnc(x => ({ ...x, cant: e.target.value.replace(/[^0-9.,]/g, '') }))} />
                          <Boton chico color={C.ambar} dis={ocupado || (!enc.sel && !(enc.manual || '').trim())} onClick={agregarEncontrado}>Agregar a la {titulo.toLowerCase()}</Boton>
                          <Boton chico lleno={false} color={C.gris} onClick={() => setEnc(null)}>Cancelar</Boton>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Terminar */}
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
                  {terminada ? (
                    <>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: C.verde, flex: 1 }}>
                        ✓ {titulo} terminada por {pl.meta[claveMeta].por} el {fHora(pl.meta[claveMeta].at)}
                      </div>
                      <Boton chico lleno={false} color={C.gris} dis={ocupado} onClick={reabrir}>Reabrir para corregir</Boton>
                    </>
                  ) : (
                    <>
                      <div style={{ fontSize: 12, color: C.slate, flex: 1 }}>
                        {pl.lineas.filter(d => d[`${campo}_cantidad`] !== null && d[`${campo}_cantidad`] !== undefined).length} de {pl.total} líneas con cantidad.
                        Cada cantidad se guarda al salir de la casilla.
                      </div>
                      <Boton color={C.verde} dis={ocupado} onClick={terminar}>Terminar {esFinal ? 'cantidad final' : `planilla ${colReal}`}</Boton>
                    </>
                  )}
                </div>

                {pl.excepciones.length > 0 && (
                  <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 8, background: C.morado + '0D', fontSize: 12, color: C.morado, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>{pl.excepciones.length} producto(s) no inventariado(s) por excepción</strong>
                    <span style={{ color: C.slate }}>{[...new Set(pl.excepciones.map(d => toma.excepciones[d.id]?.causa))].join(', ')}</span>
                    <Boton chico lleno={false} color={C.gris} dis={ocupado} onClick={() => quitarExcepcion(pl.excepciones)}>Quitar excepción</Boton>
                  </div>
                )}

                {/* Diferencias de la categoría terminada: se concilia y recuenta sin esperar a las demás */}
                {(pl.estado === 'DIGITADA' || pl.estado === 'REVISADA') && (() => {
                  const filas = pl.resueltas
                  const aRec = filas.filter(x => (x.r.requiere_reconteo || x.r.bloquea) && !x.d.reconteo_completado)
                  const nuevas = filas.filter(x => x.r.requiere_reconteo && !x.d.requiere_reconteo && !x.d.reconteo_completado)
                  const conDif = filas.filter(x => x.r.stock_fisico !== null && x.r.stock_fisico !== (Number(x.d.stock_sistema) || 0))
                  const estadoDe = x => x.r.marca === 'excepcion' ? ['Excepción', C.morado]
                    : x.d.reconteo_completado ? [`Recontada: ${fN(x.d.stock_fisico)}${x.d.reconteo_by ? ` · ${x.d.reconteo_by}` : ''}`, C.verde]
                    : x.r.bloquea === 'sin_contar' ? ['Sin contar', C.rojo] : x.r.bloquea === 'unico' ? ['Conteo único', C.ambar]
                    : x.r.marca === 'ab_distinto' ? ['A ≠ B: reconteo', C.ambar] : x.r.marca === 'ab_cero' ? ['0 y 0 con stock: reconteo', C.ambar]
                    : x.r.requiere_reconteo ? ['Fuera de tolerancia: reconteo', C.ambar]
                    : x.r.stock_fisico === (Number(x.d.stock_sistema) || 0) ? ['Cuadra', C.verde] : ['Dentro de tolerancia', C.azul]
                  return (
                    <div style={{ marginTop: 12, borderTop: `1px solid ${C.line}`, paddingTop: 10 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: C.navy, flex: 1 }}>
                          Categoría terminada: {conDif.length} línea(s) con diferencia contra la foto · {aRec.length} por recontar
                        </div>
                        <Boton chico lleno={verDif} color={C.navy} onClick={() => setVerDif(v => !v)}>{verDif ? 'Ocultar diferencias' : 'Ver diferencias contra la foto'}</Boton>
                        <Boton chico lleno={false} color={C.ambar} dis={ocupado || !aRec.length} onClick={() => imprimirReconteo(pl)}>🖨️ Hoja de reconteo ({aRec.length})</Boton>
                        <Boton chico color={C.ambar} dis={ocupado || !nuevas.length} onClick={() => mandarAReconteo(pl)}
                          title="Las deja en la pestaña Reconteo. El documento sigue En Conteo y con bloqueo.">Mandar a reconteo ({nuevas.length})</Boton>
                      </div>
                      {verDif && (
                        <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflow: 'hidden', marginTop: 8 }}>
                          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead><tr>
                              {['N°', 'Producto', 'Foto', ...(esFinal ? ['Final'] : ['A', 'B']), 'Diferencia', 'Estado'].map((h, i) => (
                                <th key={i} style={{ ...S.th, textAlign: i < 2 || h === 'Estado' ? 'left' : 'right' }}>{h}</th>))}
                            </tr></thead>
                            <tbody>
                              {filas.filter(x => x.r.stock_fisico !== (Number(x.d.stock_sistema) || 0) || x.r.requiere_reconteo || x.r.bloquea || x.r.marca === 'excepcion').map((x, i) => {
                                const [txt, col2] = estadoDe(x)
                                const dif = x.r.stock_fisico === null ? null : x.r.stock_fisico - (Number(x.d.stock_sistema) || 0)
                                return (
                                  <tr key={x.d.id} style={{ background: i % 2 ? '#FAFAFA' : '#fff' }}>
                                    <td style={{ ...S.td, fontWeight: 800, color: C.navy }}>{x.d.n}</td>
                                    <td style={S.td}>{x.d.producto}</td>
                                    <td style={{ ...S.td, textAlign: 'right' }}>{fN(x.d.stock_sistema)}</td>
                                    <td style={{ ...S.td, textAlign: 'right' }}>{x.d.contador1_cantidad ?? '—'}</td>
                                    {!esFinal && <td style={{ ...S.td, textAlign: 'right' }}>{x.d.contador2_cantidad ?? '—'}</td>}
                                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 700, color: dif === null ? C.gris : dif < 0 ? C.rojo : dif > 0 ? C.ambar : C.verde }}>
                                      {dif === null ? '—' : (dif > 0 ? '+' : '') + fN(dif)}</td>
                                    <td style={S.td}><span style={S.chip(col2)}>{txt}</span></td>
                                  </tr>)
                              })}
                            </tbody>
                          </table>
                          <div style={{ padding: '6px 10px', fontSize: 11, color: C.slate }}>Se muestran solo las líneas con diferencia o pendientes; las demás cuadran con la foto.</div>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Imprimir planillas: inventario completo o por categoría
// ═════════════════════════════════════════════════════════════════════
export function InvImprimirPlanillas({ inv, cu, sucs = [], detalles = [], onClose, onToma }) {
  const [lineas, setLineas] = useState(detalles.length ? detalles : null)
  const [modo, setModo] = useState('completo')     // completo | categorias | agregadas
  const [sel, setSel] = useState(() => new Set())
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  useEffect(() => {
    if (lineas) return
    let vivo = true
    leerLineas(inv.id).then(d => { if (vivo) setLineas(d) }).catch(e => { if (vivo) setMsg('❌ ' + e.message) })
    return () => { vivo = false }
  }, [])
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const planillas = useMemo(() => ordenarPlanillas(lineas || [], toma), [lineas, toma])
  const sucNombre = sucs.find(s => s.codigo === inv.sucursal_codigo)?.nombre || inv.sucursal_codigo
  const despues = useMemo(() => {
    if (!toma.impresa?.at) return []
    const skus = new Set(toma.agregadas.filter(a => a.at > toma.impresa.at).map(a => String(a.sku).trim().toUpperCase()))
    return planillas.map(p => ({ cat: p.cat, lineas: p.lineas.filter(d => skus.has(String(d.sku).trim().toUpperCase())) })).filter(p => p.lineas.length)
  }, [planillas, toma])
  const nDespues = despues.reduce((s, p) => s + p.lineas.length, 0)
  const elegidas = modo === 'completo' ? planillas : modo === 'agregadas' ? despues : planillas.filter(p => sel.has(p.cat))

  const generar = async () => {
    if (!elegidas.length) { setMsg('⚠️ Elige al menos una categoría.'); return }
    setOcupado(true); setMsg('Generando PDF...')
    try {
      const hojas = await descargarPlanillas(inv, elegidas, { sucNombre, completo: modo === 'completo' })
      if ((modo === 'completo' || (modo === 'categorias' && elegidas.length === planillas.length)) && onToma) {
        try { onToma(await guardarToma(inv.id, t => { t.impresa = { por: cu.nombre, at: new Date().toISOString(), lineas: (lineas || []).length } })) } catch { /* la impresión no depende de este registro */ }
      }
      setMsg(`✅ PDF generado: ${elegidas.length} categoría(s), ${hojas} hoja(s). Cada categoría empieza en hoja nueva.`)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const alternar = cat => setSel(p => { const n = new Set(p); n.has(cat) ? n.delete(cat) : n.add(cat); return n })

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ background: '#fff', borderRadius: 14, width: 'min(640px, 100%)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ background: C.navy, color: '#fff', padding: '14px 18px' }}>
          <div style={{ fontSize: 16, fontWeight: 800 }}>🖨️ Imprimir planillas de conteo</div>
          <div style={{ fontSize: 12, opacity: 0.85 }}>{inv.id} · {sucNombre} · planilla ciega (sin stock del sistema)</div>
        </div>
        <div style={{ padding: 16, overflowY: 'auto' }}>
          {!lineas ? <div style={{ fontSize: 13, color: C.slate }}>⏳ Leyendo las líneas del documento...</div> : (
            <>
              {[['completo', `Inventario completo — ${planillas.length} categorías, ${fN(lineas.length)} líneas`],
                ['categorias', 'Por categoría — una o varias'],
                ...(nDespues ? [['agregadas', `Solo las ${nDespues} línea(s) agregadas después de la impresión del ${fHora(toma.impresa.at)}`]] : [])].map(([k, l]) => (
                <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 10px', borderRadius: 8, cursor: 'pointer', marginBottom: 6,
                  border: `1.5px solid ${modo === k ? C.azul : C.line}`, background: modo === k ? C.azul + '0D' : '#fff', fontSize: 13, fontWeight: 600 }}>
                  <input type="radio" checked={modo === k} onChange={() => setModo(k)} /> {l}
                </label>
              ))}
              {modo === 'categorias' && (
                <div style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: 8, marginTop: 4 }}>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
                    <Boton chico lleno={false} onClick={() => setSel(new Set(planillas.map(p => p.cat)))}>Todas</Boton>
                    <Boton chico lleno={false} color={C.gris} onClick={() => setSel(new Set())}>Ninguna</Boton>
                    <span style={{ fontSize: 12, color: C.slate, alignSelf: 'center' }}>{sel.size} elegida(s)</span>
                  </div>
                  <div style={{ maxHeight: 260, overflowY: 'auto', columns: 2, columnGap: 12 }}>
                    {planillas.map(p => (
                      <label key={p.cat} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '3px 0', cursor: 'pointer', breakInside: 'avoid' }}>
                        <input type="checkbox" checked={sel.has(p.cat)} onChange={() => alternar(p.cat)} />
                        <span style={{ flex: 1 }}>{p.cat}</span><span style={{ color: C.slate }}>{p.lineas.length}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <div style={{ fontSize: 11.5, color: C.slate, marginTop: 10, lineHeight: 1.5 }}>
                Cada categoría empieza en hoja nueva y ninguna hoja mezcla dos. Las líneas van por nombre de producto con las medidas en orden,
                con el mismo número que la pantalla de digitación. Al final de cada categoría hay 5 líneas "+" para productos encontrados.
                Para planillas A y B, imprime dos copias.
              </div>
            </>
          )}
          {msg && <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600, color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>}
        </div>
        <div style={{ padding: '12px 16px', borderTop: `1px solid ${C.line}`, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Boton lleno={false} color={C.gris} onClick={onClose}>Cerrar</Boton>
          <Boton dis={ocupado || !lineas} onClick={generar}>{ocupado ? 'Generando...' : 'Generar PDF'}</Boton>
        </div>
      </div>
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Totales de control de la foto (R4)
// ═════════════════════════════════════════════════════════════════════
export function InvFotoControl({ inv, cu, detalles = [], esAdmin = false, onToma, codigoSucursal = () => null }) {
  const [lineas, setLineas] = useState(detalles.length ? detalles : null)
  const [b, setB] = useState({ skuConStock: '', unidades: '', valor: '' })
  const [motivo, setMotivo] = useState('')
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [arch, setArch] = useState(null)        // reporte de BSALE subido: {nombre, fecha, filas}
  const [just, setJust] = useState({})          // justificación por línea con diferencia (sku → texto)
  const [maestroAt, setMaestroAt] = useState(null)   // cuándo se cargó el último archivo de stock (origen de los costos)
  const [inactivos, setInactivos] = useState(null)   // SKU inactivos en BSALE
  useEffect(() => {
    let vivo = true
    supabase.from('config_sistema').select('valor').eq('clave', 'log_ultima_sincronizacion_inv').maybeSingle()
      .then(({ data }) => { if (vivo && data?.valor) setMaestroAt(data.valor) })
    traerTodas(() => supabase.from('inv_sku_meta').select('sku,activo').eq('activo', false), ['sku'])
      .then(d => { if (vivo) setInactivos(new Set(d.map(x => String(x.sku || '').trim().toUpperCase()))) }).catch(() => {})
    return () => { vivo = false }
  }, [])
  const [recarga, setRecarga] = useState(0)
  const archRef = useRef()
  // Se vuelve a leer cuando cambia la foto (otra hora de corte) o llegan las líneas
  useEffect(() => {
    let vivo = true
    leerLineas(inv.id).then(d => { if (vivo) setLineas(d) }).catch(e => { if (vivo) setMsg('❌ ' + e.message) })
    return () => { vivo = false }
  }, [inv.id, inv.foto_bsale_at, inv.fecha_corte_stock, detalles.length, recarga])
  useEffect(() => { setArch(null) }, [inv.foto_bsale_at])   // foto nueva: el reporte se compara de nuevo
  const toma = leerToma(inv.toma)
  const ctl = toma.control || null
  const r = useMemo(() => resumenFoto(lineas || []), [lineas])
  const aNum = s => (String(s).trim() === '' ? null : Number(String(s).replace(/\./g, '').replace(',', '.')))
  const digitado = { skuConStock: aNum(b.skuConStock), unidades: aNum(b.unidades), valor: aNum(b.valor) }
  const completo = Object.values(digitado).every(v => v !== null && Number.isFinite(v))
  const cmp = cuadraFoto(r, digitado)
  const antesDeContar = ['BORRADOR', 'PRE_INVENTARIO'].includes(inv.estado)
  // Reporte de stock de BSALE subido: se compara con la foto línea por línea
  const hoyCL = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' })
  const cA = useMemo(() => (arch && lineas ? compararFotoConReporte(lineas, arch.filas) : null), [arch, lineas])
  const cmpA = cA ? cuadraFoto(r, cA.reporte) : null
  const fechaOk = !arch || !arch.fecha || arch.fecha === hoyCL
  const cuadraArchivo = !!cA && cA.difs.length === 0 && cA.fueraDelDoc.length === 0 && cmpA.okSku && cmpA.okUds && (cmpA.okVal || !arch.conValor) && fechaOk
  const fFecha = f => (f ? f.split('-').reverse().join('-') : 'sin fecha')

  const subirReporte = async file => {
    if (!file) return
    setOcupado(true); setMsg('Leyendo el reporte de BSALE...')
    try {
      const XLSX = await cargarXlsx()
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellStyles: false })
      const hoja = wb.SheetNames.find(n => /reposi[ct]i?on/i.test(n)) || wb.SheetNames[0]
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[hoja], { header: 1, defval: null })
      const rep = leerReporteStockBsale(raw, codigoSucursal, inv.sucursal_codigo)
      if (rep.error) throw new Error(rep.error)
      setArch({ nombre: file.name, file, ...rep }); setMsg('')
    } catch (e) { setArch(null); setMsg('❌ ' + e.message) }
    finally { setOcupado(false); if (archRef.current) archRef.current.value = '' }
  }
  const usarCostosDelReporte = async () => {
    if (!cA?.costos.length) return
    setOcupado(true); setMsg(`Actualizando el costo de ${cA.costos.length} línea(s)...`)
    try {
      const rs = await enLotes(cA.costos, c => supabase.from('log_inv_detalles')
        .update({ costo_unitario: c.ahora, precio_costo_ref: c.ahora, tiene_precio_real: true }).eq('id', c.id))
      const fallidas = rs.filter(x => x?.error).length
      if (fallidas) throw new Error(`${fallidas} línea(s) no se pudieron actualizar. Reintenta.`)
      try { onToma(await guardarToma(inv.id, t => { t.costos = { archivo: arch.nombre, fecha: arch.fecha, por: cu.nombre, at: new Date().toISOString(), lineas: cA.costos.length } })) } catch { /* el costo ya quedó en las líneas */ }
      setMsg(`✅ Costo de ${cA.costos.length} línea(s) actualizado con el reporte de BSALE.`); setRecarga(x => x + 1)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  // Diferencias de la cuadratura: cada una se registra con su justificación
  const difsArchivo = cA ? [...cA.difs.map(d => ({ sku: d.sku, producto: d.producto, foto: d.foto, bsale: d.bsale })),
    ...cA.fueraDelDoc.map(f => ({ sku: f.sku, producto: '(no está en el documento)', foto: 0, bsale: f.qty }))] : []
  const justCompleta = difsArchivo.length > 0 && difsArchivo.every(d => (just[d.sku] || '').trim().length >= 5)
  const registrarArchivo = async conDiferencias => {
    setOcupado(true)
    try {
      const control = {
        erp: { skuConStock: r.skuConStock, unidades: r.unidades, valor: r.valor, lineas: r.lineas },
        bsale: cA.reporte, cuadra: !conDiferencias, dif: { sku: cmpA.dSku, unidades: cmpA.dUds, valor: cmpA.dVal },
        fuente: 'archivo', archivo: { nombre: arch.nombre, fecha: arch.fecha },
        por: cu.nombre, at: new Date().toISOString(), foto_at: inv.foto_bsale_at || inv.fecha_corte_stock || null,
        ...(conDiferencias ? { excepcion: { por: cu.nombre, motivo: `${difsArchivo.length} diferencia(s) explicada(s)`,
          lineas: difsArchivo.map(d => ({ ...d, motivo: just[d.sku].trim() })) } } : {}),
      }
      onToma(await guardarToma(inv.id, t => { t.control = control }))
      // El reporte usado queda como respaldo del inventario (cierre documental): nadie tiene que volver a subirlo
      let guardado = false
      if (arch?.file) { try { await subirDocumento({ inv, cu, file: arch.file, tipo: 'reporte_stock', nota: 'Guardado al validar la foto con BSALE' }); guardado = true } catch { /* no frena la validación */ } }
      setMsg((conDiferencias ? `⚠️ Foto registrada con ${difsArchivo.length} diferencia(s) explicada(s), validada por ${cu.nombre}.` : '✅ Foto validada contra el reporte de BSALE, línea por línea.')
        + (guardado ? ' El reporte quedó en Documentos del inventario.' : ''))
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }

  const registrar = async excepcion => {
    setOcupado(true)
    try {
      const control = {
        erp: { skuConStock: r.skuConStock, unidades: r.unidades, valor: r.valor, lineas: r.lineas },
        bsale: digitado, cuadra: !!cmp.cuadra, dif: { sku: cmp.dSku, unidades: cmp.dUds, valor: cmp.dVal },
        por: cu.nombre, at: new Date().toISOString(), foto_at: inv.foto_bsale_at || inv.fecha_corte_stock || null,
        ...(excepcion ? { excepcion: { por: cu.nombre, motivo: motivo.trim() } } : {}),
      }
      onToma(await guardarToma(inv.id, t => { t.control = control }))
      setMsg(control.cuadra ? '✅ Foto validada: cuadra con BSALE.' : '⚠️ Registrado con diferencia, por excepción del administrador.')
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const Dato = ({ l, v, alerta }) => (
    <div style={{ flex: 1, minWidth: 120, padding: '8px 10px', borderRadius: 8, background: alerta ? C.ambar + '12' : C.suave }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: C.slate, textTransform: 'uppercase' }}>{l}</div>
      <div style={{ fontSize: 16, fontWeight: 800, color: alerta ? C.ambar : C.ink }}>{v}</div>
    </div>
  )
  const lista = arr => arr.slice(0, 4).map(d => `${d.sku}`).join(', ') + (arr.length > 4 ? '…' : '')

  return (
    <div style={{ background: '#fff', border: `1.5px solid ${C.navy}30`, borderRadius: 10, padding: '12px 14px', marginBottom: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 800, color: C.navy, marginBottom: 2 }}>Totales de control de la foto</div>
      <div style={{ fontSize: 11.5, color: C.slate, marginBottom: 8, lineHeight: 1.5 }}>
        Antes de contar, compara estos totales con el reporte de stock de BSALE de la bodega en el mismo momento. Si no cuadran, no se empieza a contar.
      </div>
      {!lineas ? <div style={{ fontSize: 12, color: C.slate }}>⏳ Leyendo la foto...</div> : (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <Dato l="SKU con stock" v={fN(r.skuConStock)} />
            <Dato l="Unidades" v={fN(r.unidades)} />
            <Dato l="Valor" v={fP(r.valor)} />
            <Dato l="Líneas del documento" v={fN(r.lineas)} />
            <Dato l="Con stock y costo 0" v={fN(r.costoCero.length)} alerta={r.costoCero.length > 0} />
            <Dato l="Costo fuera de rango" v={fN(r.costoFueraRango.length)} alerta={r.costoFueraRango.length > 0} />
          </div>
          {(r.costoCero.length > 0 || r.costoFueraRango.length > 0 || r.negativos.length > 0) && (
            <div style={{ fontSize: 11.5, color: C.ambar, marginBottom: 8, lineHeight: 1.5 }}>
              {r.costoCero.length > 0 && <div>Con stock y costo 0 (no suman valor): {lista(r.costoCero)}</div>}
              {r.costoFueraRango.length > 0 && <div>Costo unitario fuera de rango (posible error de formato): {lista(r.costoFueraRango)}</div>}
              {r.negativos.length > 0 && <div>{r.negativos.length} SKU con stock negativo en la foto: {lista(r.negativos)}</div>}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: C.slate, marginBottom: 8, lineHeight: 1.5 }}>
            <strong>Costos con que se valoriza:</strong>{' '}
            {toma.costos ? `reporte ${toma.costos.archivo} (${toma.costos.fecha ? toma.costos.fecha.split('-').reverse().join('-') : 'sin fecha'}), aplicado por ${toma.costos.por} el ${fHora(toma.costos.at)}`
              : `los del maestro al crear el documento (${fHora(inv.created_at)}); último archivo de stock cargado: ${maestroAt ? fHora(maestroAt) : 'sin registro'}. Al cuadrar con el reporte del día puedes dejar sus costos en la foto.`}
          </div>
          {(() => { const ina = inactivos ? (lineas || []).filter(d => (Number(d.stock_sistema) || 0) > 0 && inactivos.has(String(d.sku || '').trim().toUpperCase())) : []
            return ina.length > 0 ? (
              <div style={{ padding: '8px 10px', borderRadius: 8, marginBottom: 8, fontSize: 12, background: C.rojo + '10', color: C.rojo, lineHeight: 1.5 }}>
                <strong>{ina.length} producto(s) inactivo(s) en BSALE con stock: revisar.</strong> No aparecen en el reporte Reposición de stock y no se pueden vender. Actívalos en BSALE y vuelve a tomar la foto: {ina.slice(0, 6).map(d => `${d.producto} (${fN(d.stock_sistema)})`).join(' · ')}{ina.length > 6 ? ' …' : ''}
              </div>) : null })()}
          {ctl && (
            <div style={{ padding: '8px 10px', borderRadius: 8, marginBottom: 8, fontSize: 12, fontWeight: 600,
              background: (ctl.cuadra ? C.verde : C.ambar) + '15', color: ctl.cuadra ? C.verde : C.ambar }}>
              {ctl.cuadra ? '✅ Validada: cuadra con BSALE' : `⚠️ Registrada con diferencia${ctl.excepcion ? ` (valida ${ctl.excepcion.por}: ${ctl.excepcion.motivo}${ctl.excepcion.lineas?.length ? ' — ' + ctl.excepcion.lineas.map(l => `${l.producto || l.sku}: ${l.motivo}`).join('; ') : ''})` : ''}`}
              {' '}· {ctl.por} · {fHora(ctl.at)} · BSALE: {fN(ctl.bsale?.skuConStock)} SKU, {fN(ctl.bsale?.unidades)} unidades, {fP(ctl.bsale?.valor)}
              {ctl.fuente === 'archivo' ? ` · contra el reporte ${ctl.archivo?.nombre || ''}, línea por línea` : ' · totales digitados'}
            </div>
          )}
          {antesDeContar && (
            <div style={{ padding: '10px 12px', borderRadius: 8, border: `1.5px solid ${C.verde}40`, background: C.verde + '08', marginBottom: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: C.verde, marginBottom: 2 }}>Cuadrar con el reporte de stock de BSALE (recomendado)</div>
              <div style={{ fontSize: 11.5, color: C.slate, lineHeight: 1.5, marginBottom: 8 }}>
                En BSALE: Reportes → Reposición de stock (Sucursal = la bodega, Attr. Producto = Sin filtro, Solo vendido = No). Descárgalo en el momento del corte y súbelo sin abrirlo ni modificarlo. El ERP revisa que sea de esta bodega y de hoy, y lo compara con la foto línea por línea.
              </div>
              <input ref={archRef} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={e => subirReporte(e.target.files?.[0])} />
              <Boton chico lleno={!arch} color={C.verde} dis={ocupado} onClick={() => archRef.current?.click()}>{arch ? 'Subir otro reporte' : 'Subir el reporte de stock de BSALE'}</Boton>
              {cA && (
                <div style={{ marginTop: 8, fontSize: 12, lineHeight: 1.6, color: C.ink }}>
                  <div><strong>{arch.nombre}</strong> · fecha del reporte {fFecha(arch.fecha)} · {fN(cA.reporte.skuConStock)} SKU con stock, {fN(cA.reporte.unidades)} unidades{arch.conValor ? `, ${fP(cA.reporte.valor)}` : ''}</div>
                  {!fechaOk && <div style={{ color: C.rojo, fontWeight: 700 }}>✕ El reporte es del {fFecha(arch.fecha)}: debe ser de hoy, descargado en el corte.</div>}
                  {cA.difs.length > 0 && (
                    <div style={{ color: C.rojo }}>
                      <strong>✕ {cA.difs.length} SKU con cantidad distinta</strong> (foto → BSALE): {cA.difs.slice(0, 8).map(d => `${d.producto || d.sku} ${fN(d.foto)}→${fN(d.bsale)}`).join(' · ')}{cA.difs.length > 8 ? ' …' : ''}
                    </div>
                  )}
                  {cA.fueraDelDoc.length > 0 && (
                    <div style={{ color: C.rojo }}><strong>✕ {cA.fueraDelDoc.length} SKU con stock en BSALE que no están en el documento:</strong> {cA.fueraDelDoc.slice(0, 8).map(f => `${f.sku} (${fN(f.qty)})`).join(', ')}. Carga el archivo en el maestro y vuelve a tomar la foto.</div>
                  )}
                  {cA.difs.length === 0 && cA.fueraDelDoc.length === 0 && <div style={{ color: C.verde, fontWeight: 700 }}>✓ Cantidades iguales en las {fN(r.lineas)} líneas · SKU con stock fuera del documento: 0</div>}
                  {arch.conValor && cA.difs.length === 0 && cA.fueraDelDoc.length === 0 && (cmpA.okVal
                    ? <div style={{ color: C.verde, fontWeight: 700 }}>✓ Valor igual al de BSALE (diferencia {fP(Math.abs(cmpA.dVal))}, por redondeo de costos)</div>
                    : (
                      <div style={{ color: C.ambar }}>
                        <strong>Valor distinto: foto {fP(r.valor)} · BSALE {fP(cA.reporte.valor)} (diferencia {cmpA.dVal > 0 ? '+' : '−'}{fP(Math.abs(cmpA.dVal))}).</strong> Las cantidades cuadran; la diferencia viene de {fN(cA.costos.length)} línea(s) cuyo costo no es el del reporte.
                        <div style={{ marginTop: 4 }}><Boton chico color={C.ambar} dis={ocupado || !cA.costos.length} onClick={usarCostosDelReporte}>Usar los costos del reporte en la foto ({fN(cA.costos.length)} líneas)</Boton></div>
                      </div>
                    ))}
                  <div style={{ marginTop: 8 }}>
                    <Boton chico color={C.verde} dis={ocupado || !cuadraArchivo} onClick={() => registrarArchivo(false)}>Registrar validación con este reporte</Boton>
                  </div>
                  {!cuadraArchivo && fechaOk && difsArchivo.length > 0 && difsArchivo.length <= 40 && (
                    <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: C.ambar + '10', border: `1.5px solid ${C.ambar}40` }}>
                      <div style={{ fontSize: 12, fontWeight: 800, color: C.ambar, marginBottom: 4 }}>Registrar con diferencias explicadas</div>
                      <div style={{ fontSize: 11.5, color: C.slate, marginBottom: 6 }}>
                        Solo si cada diferencia tiene explicación (por ejemplo, una guía en curso). Cada línea lleva su justificación y queda con el nombre de quien valida. {esAdmin ? '' : 'Lo registra un administrador.'}
                      </div>
                      {difsArchivo.map(d => (
                        <div key={d.sku} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4, fontSize: 12 }}>
                          <span style={{ flex: 1 }}><strong>{d.producto || d.sku}</strong> <span style={{ color: C.slate }}>· foto {fN(d.foto)} → BSALE {fN(d.bsale)}</span></span>
                          <input style={{ ...S.input, width: 300, fontSize: 12 }} placeholder="Justificación de esta diferencia" disabled={!esAdmin}
                            value={just[d.sku] || ''} onChange={e => setJust(p => ({ ...p, [d.sku]: e.target.value }))} />
                        </div>
                      ))}
                      {esAdmin && <Boton chico color={C.ambar} dis={ocupado || !justCompleta} onClick={() => registrarArchivo(true)}>Registrar con {difsArchivo.length} diferencia(s) explicada(s) — valida {cu.nombre}</Boton>}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {antesDeContar && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: C.slate, marginBottom: 4 }}>O DIGITA LOS TOTALES DEL REPORTE DE STOCK DE BSALE</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {[['skuConStock', 'SKU con stock', cmp.dSku, cmp.okSku], ['unidades', 'Unidades', cmp.dUds, cmp.okUds], ['valor', 'Valor $', cmp.dVal, cmp.okVal]].map(([k, l, d, ok]) => (
                  <div key={k}>
                    <input style={{ ...S.input, width: 140, borderColor: digitado[k] === null ? C.line : ok ? C.verde : C.rojo }} placeholder={l} inputMode="numeric"
                      value={b[k]} onChange={e => setB(p => ({ ...p, [k]: e.target.value.replace(/[^0-9.,-]/g, '') }))} />
                    <div style={{ fontSize: 10.5, height: 14, color: ok ? C.verde : C.rojo, fontWeight: 600 }}>
                      {digitado[k] === null ? '' : ok ? 'Cuadra' : `Diferencia ${d > 0 ? '+' : ''}${fN(d)}`}
                    </div>
                  </div>
                ))}
                <Boton chico color={C.verde} dis={ocupado || !completo || !cmp.cuadra} onClick={() => registrar(false)}
                  title={completo && !cmp.cuadra ? 'No cuadra: revisa documentos pendientes en BSALE y vuelve a tomar la foto' : ''}>Registrar validación</Boton>
              </div>
              {completo && !cmp.cuadra && (
                <div style={{ marginTop: 6, fontSize: 11.5, color: C.rojo, lineHeight: 1.5 }}>
                  No cuadra. Revisa que no queden documentos pendientes de la bodega en BSALE, carga el archivo de stock del día (trae productos y costos nuevos) y vuelve a tomar la foto.
                  {esAdmin && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' }}>
                      <input style={{ ...S.input, flex: 1 }} placeholder="Motivo para contar con la diferencia (solo administrador)" value={motivo} onChange={e => setMotivo(e.target.value)} />
                      <Boton chico color={C.ambar} dis={ocupado || motivo.trim().length < 10} onClick={() => registrar(true)}>Registrar con diferencia</Boton>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
      {msg && <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Conciliación por categoría, hoja de reconteo y ajuste para BSALE (R3, R6)
// ═════════════════════════════════════════════════════════════════════
export function InvResumenCategorias({ inv, detalles = [], setDetalles = null, cu, sucs = [], puedeOp = false, catSel = null, onCat, onToma }) {
  const [abierto, setAbierto] = useState(true)
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const filas = useMemo(() => resumenCategorias(detalles, toma), [detalles, toma])
  const planillas = useMemo(() => ordenarPlanillas(detalles, toma), [detalles, toma])
  const suc = sucs.find(s => s.codigo === inv.sucursal_codigo)
  const sucNombre = suc?.nombre || inv.sucursal_codigo
  const tot = filas.reduce((a, f) => ({ lineas: a.lineas + f.lineas, contadas: a.contadas + f.contadas, sinContar: a.sinContar + f.sinContar, reconteo: a.reconteo + f.reconteo,
    faltUds: a.faltUds + f.faltUds, faltMonto: a.faltMonto + f.faltMonto, sobUds: a.sobUds + f.sobUds, sobMonto: a.sobMonto + f.sobMonto, neto: a.neto + f.neto }),
    { lineas: 0, contadas: 0, sinContar: 0, reconteo: 0, faltUds: 0, faltMonto: 0, sobUds: 0, sobMonto: 0, neto: 0 })
  const enConciliacion = inv.estado === 'CONCILIACION'
  const sinCosto = detalles.filter(d => !(costoDe(d) > 0) && num(d.stock_fisico) > 0)
  const completar = async () => {
    setOcupado(true)
    try {
      const r = await completarCostos(inv, detalles)
      if (setDetalles) setDetalles(r.lineas)
      setMsg(`✅ ${r.completadas} línea(s) valorizadas con su último costo conocido${r.sinCosto ? ` · ${r.sinCosto} sin ningún costo registrado: ingrésalo a mano o corrígelo en BSALE` : ''}.`)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }

  const hojaReconteo = async cat => {
    const p = planillas.find(x => x.cat === cat)
    const ls = lineasReconteo(p?.lineas || [], toma)
    if (!ls.length) { setMsg(`${cat}: no tiene líneas para recontar.`); return }
    setOcupado(true)
    try { await descargarPlanillas(inv, [{ cat, lineas: ls }], { sucNombre, modo: 'reconteo' }); setMsg(`✅ Hoja de reconteo de ${cat}: ${ls.length} línea(s).`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const hojaReconteoTodas = async () => {
    const ps = planillas.map(p => ({ cat: p.cat, lineas: lineasReconteo(p.lineas, toma) })).filter(p => p.lineas.length)
    if (!ps.length) { setMsg('No hay líneas para recontar.'); return }
    setOcupado(true)
    try { await descargarPlanillas(inv, ps, { sucNombre, modo: 'reconteo', completo: true }); setMsg(`✅ Hojas de reconteo: ${ps.length} categoría(s).`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const marcarRevisada = async (cat, si) => {
    setOcupado(true)
    try {
      const ts = new Date().toISOString()
      onToma(await guardarToma(inv.id, t => { const m = { ...(t.planillas[cat] || {}) }; if (si) m.rev = { por: cu.nombre, at: ts }; else delete m.rev; t.planillas[cat] = m }))
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const exportar = async comparar => {
    setOcupado(true)
    try {
      let actual = null, horaBsale = null
      if (comparar) {
        if (!suc?.bsale_office_id) throw new Error(`${sucNombre} no tiene bodega BSALE asociada.`)
        setMsg('⏳ Pidiendo a BSALE el stock de este minuto para compararlo con la foto (≈1 minuto)...')
        const inicio = Date.now()
        await sincronizarStockBsale(cu?.nombre)
        const { filas: snap } = await leerFotoBsale(suc.bsale_office_id)
        const corte = snap.reduce((m, x) => (x.updated_at > m ? x.updated_at : m), '')
        if (!snap.length || !corte || new Date(corte).getTime() < inicio - 60000) throw new Error('BSALE no entregó el stock actual. Reintenta o exporta sin comparar.')
        actual = new Map()
        snap.forEach(x => { const k = String(x.sku || '').trim().toUpperCase(); if (k) actual.set(k, (actual.get(k) || 0) + (Number(x.qty) || 0)) })
        horaBsale = corte
      }
      const { filas: aj, pendientes } = ajusteBsale(detalles, actual)
      if (!aj.length) { setMsg(`No hay diferencias que ajustar${pendientes.length ? ` (${pendientes.length} línea(s) siguen con reconteo pendiente)` : ''}.`); return }
      const XLSX = await cargarXlsx()
      const cambiaron = aj.filter(f => f.cambio)
      const cab = ['SKU', 'Producto', 'Categoría', 'Clase', 'Bodega', 'Foto', 'Conteo', 'Diferencia (conteo − foto)', 'Stock BSALE ahora', '¿Cambió desde la foto?', 'Ajuste a ingresar', 'Tipo de documento BSALE', 'Costo unitario', 'Monto', 'Causa']
      const fila = f => [f.sku, f.producto, f.categoria, f.clase, sucNombre, f.foto, f.conteo, f.diferencia, f.stockBsale ?? '', f.cambio ? 'SÍ — revisar' : (comparar ? 'No' : 'No comparado'), f.ajuste, f.tipo, f.costo, f.monto, f.causa]
      const wb = XLSX.utils.book_new()
      const hoja = (nombre, datos, anchos) => { const ws = XLSX.utils.aoa_to_sheet(datos); ws['!cols'] = anchos.map(w => ({ wch: w })); XLSX.utils.book_append_sheet(wb, ws, nombre) }
      const anchos = [18, 48, 26, 6, 14, 9, 9, 12, 12, 14, 11, 28, 11, 12, 30]
      const sob = aj.filter(f => f.ajuste > 0), fal = aj.filter(f => f.ajuste < 0)
      const exc = resumenExcepciones(detalles, toma)
      const sobSinCosto = sob.filter(f => !(f.costo > 0)).length
      hoja('Resumen', [
        ['Ajuste de inventario para BSALE'], [],
        ['Documento', inv.id + (inv.es_prueba ? ' (PRUEBA: no se ingresa en BSALE)' : '')], ['Bodega', sucNombre], ['Estado del documento', inv.estado],
        ['Foto de stock', inv.fecha_corte_stock ? new Date(inv.fecha_corte_stock).toLocaleString('es-CL') : '—'],
        ['Stock BSALE comparado', horaBsale ? new Date(horaBsale).toLocaleString('es-CL') : 'No comparado'],
        ['Generado por', cu?.nombre || ''], ['Generado el', new Date().toLocaleString('es-CL')], [],
        ['Recepción de stock (sobrantes)', sob.length, 'líneas', sob.reduce((s, f) => s + f.ajuste, 0), 'unidades', sob.reduce((s, f) => s + f.monto, 0)],
        ['Consumo de stock (faltantes)', fal.length, 'líneas', fal.reduce((s, f) => s - f.ajuste, 0), 'unidades', fal.reduce((s, f) => s + f.monto, 0)],
        ['Cambiaron en BSALE desde la foto', cambiaron.length, 'líneas (el ajuste se calculó sobre el stock actual)'],
        ['Con reconteo pendiente (no incluidas)', pendientes.length, 'líneas'],
        ['No inventariado por excepción (sin ajuste)', exc.productos, 'productos', exc.unidades, 'unidades', exc.valor],
        ['Sobrantes sin costo', sobSinCosto, 'líneas (complétalos antes de ingresar la recepción)'], [],
        ['El ajuste se ingresa por diferencia, no por total: Ajuste = conteo − foto.'],
        ['Si el stock de BSALE cambió desde la foto, Ajuste = conteo − stock actual de BSALE, y la línea queda marcada para revisión.'],
        ['Toda línea lleva causa: complétala antes de ingresar el ajuste.'],
      ], [38, 16, 10, 12, 10, 14])
      hoja('Ajuste', [cab, ...aj.map(fila)], anchos)
      hoja('Recepción (sobrantes)', [['SKU', 'Producto', 'Cantidad', 'Costo unitario', 'Causa'], ...sob.map(f => [f.sku, f.producto, f.ajuste, f.costo, f.causa])], [18, 48, 10, 13, 30])
      hoja('Consumo (faltantes)', [['SKU', 'Producto', 'Cantidad', 'Causa'], ...fal.map(f => [f.sku, f.producto, -f.ajuste, f.causa])], [18, 48, 10, 30])
      if (cambiaron.length) hoja('Cambió en BSALE', [cab, ...cambiaron.map(fila)], anchos)
      // Mismas columnas de la plantilla de carga masiva de stock de BSALE (SKU, Variante, Stock, Costo Neto, Serie, Moneda, Tipo de Cambio)
      const cabBsale = ['SKU', 'Variante', 'Stock', 'Costo Neto', 'Serie', 'Moneda', 'Tipo de Cambio']
      hoja('BSALE recepción', [cabBsale, ...sob.map(f => [f.sku, f.producto, f.ajuste, f.costo, ' ', null, null])], [18, 48, 10, 12, 8, 10, 14])
      hoja('BSALE consumo', [cabBsale, ...fal.map(f => [f.sku, f.producto, -f.ajuste, 0, ' ', null, null])], [18, 48, 10, 12, 8, 10, 14])
      if (exc.productos) hoja('No inventariado', [['SKU', 'Producto', 'Categoría', 'Stock del sistema', 'Costo unitario', 'Valor', 'Causa', 'Detalle', 'Informó', 'Fecha'],
        ...exc.lineas.map(d => [d.sku, d.producto, categoriaDe(d), Number(d.stock_sistema) || 0, costoDe(d), Math.round((Number(d.stock_sistema) || 0) * costoDe(d)), d.excepcion?.causa || '', d.excepcion?.detalle || '', d.excepcion?.por || '', d.excepcion?.at ? new Date(d.excepcion.at).toLocaleString('es-CL') : '']),
        [], ['Total', `${exc.productos} productos`, '', exc.unidades, '', exc.valor, `${exc.pctValor} % del valor de la foto`],
        ['Validación', exc.validada ? `${exc.validada.por}: ${exc.validada.comentario}` : 'Pendiente']], [18, 48, 24, 12, 12, 14, 24, 30, 20, 18])
      if (pendientes.length) hoja('Reconteo pendiente', [['SKU', 'Producto', 'Categoría'], ...pendientes.map(d => [d.sku, d.producto, categoriaDe(d)])], [18, 48, 26])
      XLSX.writeFile(wb, `Ajuste_BSALE_${inv.id}${inv.es_prueba ? '_PRUEBA' : ''}.xlsx`)
      setMsg(`✅ Ajuste exportado: ${sob.length} sobrante(s) y ${fal.length} faltante(s)`
        + (comparar ? ` · ${cambiaron.length} SKU cambiaron en BSALE desde la foto` : ' · sin comparar con BSALE')
        + (pendientes.length ? ` · ${pendientes.length} con reconteo pendiente quedaron fuera` : ''))
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }

  const num2 = (v, c) => <span style={{ color: v ? c : C.gris, fontWeight: v ? 700 : 400 }}>{v ? fN(v) : '—'}</span>
  return (
    <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: '#FAFBFC', borderBottom: `1px solid ${C.line}`, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: C.navy, cursor: 'pointer', flex: 1 }} onClick={() => setAbierto(v => !v)}>
          {abierto ? '▾' : '▸'} Resumen por categoría · {filas.length} categorías · {filas.filter(f => f.revisada).length} revisadas
        </div>
        {catSel && <Boton chico lleno={false} color={C.gris} onClick={() => onCat(null)}>✕ Quitar filtro: {catSel}</Boton>}
        {puedeOp && sinCosto.length > 0 && setDetalles && <Boton chico lleno={false} color={C.rojo} dis={ocupado} onClick={completar}
          title="Productos que aparecieron en el conteo y no tienen costo en la foto: usa el último costo conocido">Completar {sinCosto.length} costo(s) faltante(s)</Boton>}
        {enConciliacion && puedeOp && <Boton chico lleno={false} color={C.ambar} dis={ocupado || tot.reconteo + tot.sinContar === 0} onClick={hojaReconteoTodas}>🖨️ Hojas de reconteo</Boton>}
        {puedeOp && (
          <>
            <Boton chico color={C.verde} dis={ocupado} onClick={() => exportar(true)} title="Compara el stock actual de BSALE con la foto y calcula el ajuste (≈1 minuto)">Exportar ajuste BSALE</Boton>
            <Boton chico lleno={false} color={C.verde} dis={ocupado} onClick={() => exportar(false)} title="Usa solo la foto, sin consultar BSALE">Sin comparar</Boton>
          </>
        )}
      </div>
      {msg && <div style={{ padding: '7px 14px', fontSize: 12, fontWeight: 600, color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>}
      {abierto && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              {['Categoría', 'Líneas', 'Sin contar', 'Reconteo', 'Faltan (uds)', 'Faltante $', 'Sobran (uds)', 'Sobrante $', 'Neto $', 'Estado', ''].map((h, i) => (
                <th key={i} style={{ ...S.th, textAlign: i === 0 || i >= 9 ? 'left' : 'right' }}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {filas.map((f, i) => (
                <tr key={f.cat} style={{ background: catSel === f.cat ? C.azul + '10' : i % 2 ? '#FAFAFA' : '#fff' }}>
                  <td style={{ ...S.td, fontWeight: 700, cursor: onCat ? 'pointer' : 'default', color: onCat ? C.azul : C.ink }}
                    onClick={onCat ? () => onCat(catSel === f.cat ? null : f.cat) : undefined} title={onCat ? 'Ver el detalle de esta categoría' : ''}>{f.cat}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}>{fN(f.lineas)}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}>{num2(f.sinContar, C.gris)}{f.excepcion > 0 && <span style={{ ...S.chip(C.morado), marginLeft: 4 }}>{f.excepcion} exc.</span>}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}>{num2(f.reconteo, C.ambar)}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}>{num2(f.faltUds, C.rojo)}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}>{f.faltMonto ? <span style={{ color: C.rojo, fontWeight: 700 }}>−{fP(f.faltMonto)}</span> : '—'}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}>{num2(f.sobUds, C.ambar)}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}>{f.sobMonto ? <span style={{ color: C.ambar, fontWeight: 700 }}>+{fP(f.sobMonto)}</span> : '—'}</td>
                  <td style={{ ...S.td, textAlign: 'right', fontWeight: 700, color: f.neto < 0 ? C.rojo : f.neto > 0 ? C.ambar : C.gris }}>{f.neto ? (f.neto > 0 ? '+' : '−') + fP(Math.abs(f.neto)) : '—'}</td>
                  <td style={S.td}>
                    {f.revisada ? <span style={S.chip(C.verde)}>Revisada · {toma.planillas[f.cat]?.rev?.por || ''}</span>
                      : f.reconteo + f.sinContar > 0 ? <span style={S.chip(C.ambar)}>Con pendientes</span>
                      : f.conDiferencia > 0 ? <span style={S.chip(C.rojo)}>{f.conDiferencia} con diferencia</span> : <span style={S.chip(C.verde)}>Cuadra</span>}
                  </td>
                  <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                    {enConciliacion && puedeOp && (
                      <>
                        {f.reconteo + f.sinContar > 0 && <Boton chico lleno={false} color={C.ambar} dis={ocupado} onClick={() => hojaReconteo(f.cat)} style={{ marginRight: 4 }}>🖨️ Reconteo</Boton>}
                        <Boton chico lleno={false} color={f.revisada ? C.gris : C.verde} dis={ocupado || (!f.revisada && f.reconteo + f.sinContar > 0)}
                          title={!f.revisada && f.reconteo + f.sinContar > 0 ? 'No se puede marcar revisada con reconteos o líneas pendientes' : ''}
                          onClick={() => marcarRevisada(f.cat, !f.revisada)}>{f.revisada ? 'Quitar revisión' : 'Marcar revisada'}</Boton>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              <tr style={{ background: C.suave }}>
                <td style={{ ...S.td, fontWeight: 800 }}>TOTAL</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{fN(tot.lineas)}</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{fN(tot.sinContar)}</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{fN(tot.reconteo)}</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{fN(tot.faltUds)}</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: C.rojo }}>−{fP(tot.faltMonto)}</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{fN(tot.sobUds)}</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: C.ambar }}>+{fP(tot.sobMonto)}</td>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{(tot.neto > 0 ? '+' : tot.neto < 0 ? '−' : '') + fP(Math.abs(tot.neto))}</td>
                <td style={S.td} colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Reconteo: un solo lugar y una sola cantidad por línea (ensayo 15-12)
// ═════════════════════════════════════════════════════════════════════
export function InvReconteo({ inv, detalles = [], setDetalles, cu, sucs = [], puedeOp = false }) {
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const planillas = useMemo(() => ordenarPlanillas(detalles, toma), [detalles, toma])
  const [quien, setQuien] = useState(cu?.nombre || '')
  const [borr, setBorr] = useState({})
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [verHechas, setVerHechas] = useState(false)
  const refs = useRef({})
  // Pendiente: marcada y no recontada. En conciliación, además, toda línea sin cantidad
  // final ni excepción (por ejemplo, una "recontada" que quedó vacía): no puede cerrar.
  const enConciliacion = inv?.estado === 'CONCILIACION' || inv?.estado === 'EN_AUDITORIA'
  const sinFinalIds = new Set(enConciliacion ? lineasSinFinal(planillas.flatMap(p => p.lineas), inv).map(d => d.id) : [])
  const esPend = d => (d.requiere_reconteo && !d.reconteo_completado) || sinFinalIds.has(d.id)
  const pend = planillas.map(p => ({ cat: p.cat, lineas: p.lineas.filter(esPend) })).filter(p => p.lineas.length)
  const hechas = planillas.flatMap(p => p.lineas.filter(d => d.reconteo_completado && !esPend(d)).map(d => ({ ...d, cat: p.cat })))
  const nPend = pend.reduce((s, p) => s + p.lineas.length, 0)
  const orden = pend.flatMap(p => p.lineas)
  const sucNombre = sucs.find(s => s.codigo === inv.sucursal_codigo)?.nombre || inv.sucursal_codigo

  const guardar = async (d, texto) => {
    const limpio = String(texto ?? '').trim().replace(',', '.')
    if (limpio === '') { setBorr(p => { const n = { ...p }; delete n[d.id]; return n }); return }
    const v = Number(limpio)
    if (!Number.isFinite(v) || v < 0) { setMsg(`⚠️ Línea ${d.n}: cantidad no válida.`); return }
    if (quien.trim().length < 3) { setMsg('⚠️ Escribe quién recontó antes de ingresar cantidades.'); return }
    const ts = new Date().toISOString()
    const cambios = { stock_fisico: v, reconteo_cantidad: v, reconteo_by: quien.trim(), reconteo_at: ts, requiere_reconteo: false, reconteo_completado: true, fecha_ultimo_conteo: ts }
    const { error } = await supabase.from('log_inv_detalles').update(cambios).eq('id', d.id)
    if (error) { setMsg(`❌ Línea ${d.n}: ${error.message}`); return }
    setDetalles(prev => prev.map(x => (x.id === d.id ? { ...x, ...cambios } : x)))
    setBorr(p => { const n = { ...p }; delete n[d.id]; return n })
    setMsg('')
  }
  const reabrir = async d => {
    const cambios = { requiere_reconteo: true, reconteo_completado: false, reconteo_cantidad: null, reconteo_by: null, reconteo_at: null }
    const { error } = await supabase.from('log_inv_detalles').update(cambios).eq('id', d.id)
    if (error) { setMsg('❌ ' + error.message); return }
    setDetalles(prev => prev.map(x => (x.id === d.id ? { ...x, ...cambios } : x)))
  }
  const imprimir = async () => {
    setOcupado(true)
    try { await descargarPlanillas(inv, pend, { sucNombre, modo: 'reconteo', completo: pend.length > 1 }); setMsg(`✅ Hojas de reconteo: ${pend.length} categoría(s), ${nPend} línea(s).`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const alTeclear = (e, d) => {
    if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const i = orden.findIndex(x => x.id === d.id), sig = orden[i + (e.key === 'ArrowUp' ? -1 : 1)]
    if (sig && refs.current[sig.id]) { e.preventDefault(); refs.current[sig.id].focus() }
  }
  const original = d => (d.contador2_cantidad != null ? `A ${d.contador1_cantidad ?? '—'} · B ${d.contador2_cantidad}` : d.contador1_cantidad != null ? fN(d.contador1_cantidad) : '—')

  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ ...S.card, background: C.ambar + '10', border: `1.5px solid ${C.ambar}40` }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: C.ambar }}>🔁 Reconteo — {nPend} pendiente(s) · {hechas.length} recontada(s)</div>
            <div style={{ fontSize: 12, color: C.slate, marginTop: 2, lineHeight: 1.5 }}>
              Una sola cantidad por línea, con el nombre de quien recontó. El reconteo es ciego: el conteo original y el stock del sistema se muestran después de guardar.
            </div>
          </div>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>QUIÉN RECONTÓ</div>
            <input style={{ ...S.input, width: 220 }} value={quien} disabled={!puedeOp} onChange={e => setQuien(e.target.value)} placeholder="Nombre(s)" />
          </div>
          {puedeOp && <Boton chico lleno={false} color={C.ambar} dis={ocupado || !nPend} onClick={imprimir}>🖨️ Hojas de reconteo</Boton>}
        </div>
        {msg && <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>}
      </div>

      {nPend === 0 && <div style={{ ...S.card, textAlign: 'center', color: C.verde, fontWeight: 700 }}>✅ Sin reconteos pendientes</div>}
      {pend.map(p => (
        <div key={p.cat} style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '8px 14px', background: '#FAFBFC', borderBottom: `1px solid ${C.line}`, fontSize: 13, fontWeight: 800, color: C.navy }}>{p.cat} · {p.lineas.length} línea(s)</div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={{ ...S.th, width: 44, textAlign: 'center' }}>N°</th><th style={S.th}>Producto</th><th style={{ ...S.th, width: 150, textAlign: 'center' }}>RECONTEO</th>
            </tr></thead>
            <tbody>
              {p.lineas.map((d, i) => (
                <tr key={d.id} style={{ background: i % 2 ? '#FAFAFA' : '#fff' }}>
                  <td style={{ ...S.td, textAlign: 'center', fontWeight: 800, color: C.navy }}>{d.n}</td>
                  <td style={S.td}><div style={{ fontWeight: 500 }}>{d.producto}</div><div style={{ fontSize: 10, color: C.gris }}>{d.sku}</div></td>
                  <td style={{ ...S.td, textAlign: 'center' }}>
                    <input ref={el => { if (el) refs.current[d.id] = el; else delete refs.current[d.id] }} inputMode="decimal" disabled={!puedeOp} placeholder="—"
                      value={borr[d.id] ?? ''} onChange={e => setBorr(x => ({ ...x, [d.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                      onBlur={e => guardar(d, e.target.value)} onKeyDown={e => alTeclear(e, d)}
                      style={{ ...S.input, width: 84, textAlign: 'center', fontSize: 14, fontWeight: 700, borderColor: borr[d.id] ? C.ambar : C.line }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {hechas.length > 0 && (
        <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '8px 14px', background: '#FAFBFC', borderBottom: verHechas ? `1px solid ${C.line}` : 'none', fontSize: 13, fontWeight: 800, color: C.verde, cursor: 'pointer' }}
            onClick={() => setVerHechas(v => !v)}>{verHechas ? '▾' : '▸'} Recontadas o confirmadas · {hechas.length}</div>
          {verHechas && (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                {['Categoría', 'N°', 'Producto', 'Conteo original', 'Reconteo', 'Quién recontó', 'Stock sistema', 'Diferencia', ''].map((h, i) => (
                  <th key={i} style={{ ...S.th, textAlign: i >= 3 && i !== 5 && i !== 8 ? 'right' : 'left' }}>{h}</th>))}
              </tr></thead>
              <tbody>
                {hechas.map((d, i) => { const dif = (Number(d.stock_fisico) || 0) - (Number(d.stock_sistema) || 0); return (
                  <tr key={d.id} style={{ background: i % 2 ? '#FAFAFA' : '#fff' }}>
                    <td style={{ ...S.td, fontSize: 11, color: C.slate }}>{d.cat}</td>
                    <td style={{ ...S.td, fontWeight: 800 }}>{d.n}</td>
                    <td style={S.td}>{d.producto}</td>
                    <td style={{ ...S.td, textAlign: 'right' }}>{original(d)}</td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{fN(d.stock_fisico)}</td>
                    <td style={S.td}>{d.reconteo_by || '—'}</td>
                    <td style={{ ...S.td, textAlign: 'right' }}>{fN(d.stock_sistema)}</td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 700, color: dif < 0 ? C.rojo : dif > 0 ? C.ambar : C.verde }}>{dif === 0 ? 'Cuadra' : (dif > 0 ? '+' : '') + fN(dif)}</td>
                    <td style={S.td}>{puedeOp && <Boton chico lleno={false} color={C.gris} onClick={() => reabrir(d)}>Recontar de nuevo</Boton>}</td>
                  </tr>) })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Excepciones: productos no inventariados, validados por el Director
// ═════════════════════════════════════════════════════════════════════
export function InvExcepciones({ inv, detalles = [], cu, esAdmin = false, onToma }) {
  const e = useMemo(() => resumenExcepciones(detalles, inv.toma), [detalles, inv.toma])
  const [comentario, setComentario] = useState('')
  const [ver, setVer] = useState(false)
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  if (!e.productos) return null
  const validar = async () => {
    setOcupado(true)
    try { onToma(await guardarToma(inv.id, t => { t.excepcionesVal = { por: cu.nombre, at: new Date().toISOString(), comentario: comentario.trim(), productos: e.productos, valor: e.valor } })); setMsg('') }
    catch (err) { setMsg('❌ ' + err.message) }
    finally { setOcupado(false) }
  }
  return (
    <div style={{ ...S.card, border: `1.5px solid ${C.morado}50`, background: C.morado + '08' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13.5, fontWeight: 800, color: C.morado }}>
            {inv.estado === 'CERRADO' ? 'Cerrado con excepciones' : 'Excepciones: productos no inventariados'} · {fN(e.productos)} productos · {fN(e.unidades)} unidades · {fP(e.valor)} ({e.pctValor} % del valor)
          </div>
          <div style={{ fontSize: 12, color: C.slate, marginTop: 2 }}>
            No generan ajuste (el stock del sistema se mantiene) y no entran en el ERI ni en la pérdida. {Object.entries(e.porCausa).map(([c, n]) => `${c}: ${n}`).join(' · ')}
          </div>
        </div>
        <Boton chico lleno={false} color={C.morado} onClick={() => setVer(v => !v)}>{ver ? 'Ocultar' : 'Ver productos'}</Boton>
      </div>
      {ver && (
        <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', background: '#fff', borderRadius: 8, border: `1px solid ${C.line}` }}>
          {e.lineas.map(d => (
            <div key={d.id} style={{ display: 'flex', gap: 8, padding: '5px 10px', fontSize: 12, borderBottom: `1px solid ${C.suave}` }}>
              <span style={{ flex: 1 }}>{d.producto}</span>
              <span style={{ color: C.slate }}>{fN(d.stock_sistema)} uds · {d.excepcion?.causa}{d.excepcion?.detalle ? ` (${d.excepcion.detalle})` : ''} · {d.excepcion?.por}</span>
            </div>
          ))}
        </div>
      )}
      {e.validada ? (
        <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: C.verde }}>✅ Validadas por {e.validada.por} el {fHora(e.validada.at)}: "{e.validada.comentario}"</div>
      ) : inv.estado === 'CERRADO' ? null : esAdmin ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input style={{ ...S.input, flex: 1, minWidth: 260 }} placeholder="Comentario de validación del Director (obligatorio, mínimo 15 caracteres)" value={comentario} onChange={ev => setComentario(ev.target.value)} />
          <Boton chico color={C.morado} dis={ocupado || comentario.trim().length < 15} onClick={validar}>Validar excepciones</Boton>
        </div>
      ) : (
        <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: C.ambar }}>Pendiente: el Director de Operaciones debe validarlas con comentario antes de cerrar. Después se cuentan en un cíclico aparte.</div>
      )}
      {msg && <div style={{ marginTop: 6, fontSize: 12, fontWeight: 600, color: C.rojo }}>{msg}</div>}
    </div>
  )
}
