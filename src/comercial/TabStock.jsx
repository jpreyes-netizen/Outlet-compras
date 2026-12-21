import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { InventarioApp } from '../inventario/InventarioApp'

/* ════════════════════════════════════════════════════════════════════
   STOCK — lado Comercial (21-12-2026)
   1 · Análisis de stock: es la app Inventario mostrada aquí mismo (espejo):
       mismas pantallas, mismos datos, misma ficha de producto. La jefatura
       ve sólo su sucursal; gerencia ve la red y, además, Rentabilidad.
       No hay copia de código ni de datos: lo que se mejore en Inventario
       aparece aquí solo.
   2 · Quiebres de stock: la tienda registra cada vez que no pudo vender
       por falta de producto. La base revisa dónde hay stock (tienda, CD,
       otras tiendas, compra en tránsito) y clasifica el quiebre. El reporte
       llega a Abastecimiento (Decidir › Quiebres reportados) y se muestra
       junto al cálculo de reposición de cada producto.
   3 · Llegadas: qué compras vienen en camino, cuántas unidades y la fecha
       estimada de llegada, para responderle al cliente. Sin costos.
   SQL: supabase/sql/2026-12-21_quiebres_stock_comercial.sql
   ════════════════════════════════════════════════════════════════════ */

const C1 = '#5856D6', NAVY = '#16213E', GRIS = '#8b88a8', BORDE = '#e7e5f2'
const fmt = n => '$' + Math.round(n || 0).toLocaleString('es-CL')
const fN = n => new Intl.NumberFormat('es-CL').format(Math.round(n || 0))
const hoyCL = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' })
const fFecha = d => { if (!d) return '—'; const p = String(d).slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}` : d }
const fFechaA = d => { if (!d) return '—'; const p = String(d).slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d }
const diasHasta = d => Math.round((new Date(String(d).slice(0, 10) + 'T12:00:00') - new Date(hoyCL() + 'T12:00:00')) / 864e5)
const diasAtras = n => { const d = new Date(hoyCL() + 'T12:00:00'); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA') }
const norm = t => (t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

export const TIPO_QUIEBRE = {
  empresa:      { l: 'Quiebre de empresa', corto: 'Empresa', c: '#B42318', bg: '#FEF3F2', d: 'No hay stock suficiente en ninguna bodega de la empresa. Es el que alimenta la compra.' },
  sucursal:     { l: 'Falta en la tienda', corto: 'Tienda', c: '#B25E09', bg: '#FFFAEB', d: 'La tienda no tiene, pero hay en el CD o a otra tienda le sobra. Se resuelve con un traslado, no con una compra.',
                  d2: 'La tienda no tiene y la otra tienda necesita su stock para su propia venta. No se resuelve con traslado: Abastecimiento lo considera en la compra.' },
  discrepancia: { l: 'El sistema muestra stock', corto: 'Revisar inventario', c: '#5B2C6F', bg: '#F6F0FA', d: 'El sistema dice que la tienda tiene stock suficiente. Si no está en sala o bodega, hay una diferencia de inventario que revisar.' },
}
export const RESULTADO = {
  perdida:   { l: 'Venta perdida', d: 'El cliente se fue sin comprar' },
  espera:    { l: 'Cliente espera', d: 'Quedó encargado o volverá cuando llegue' },
  sustituto: { l: 'Llevó otro producto', d: 'Se le vendió un sustituto' },
  derivada:  { l: 'Derivado a otra tienda', d: 'Fue a comprarlo a otra sucursal' },
}
export const ESTADO_REP = {
  nuevo:      { l: 'Enviado a Abastecimiento', c: '#B45309', bg: '#FFFBEB' },
  en_gestion: { l: 'Abastecimiento lo está viendo', c: '#1D4ED8', bg: '#EFF6FF' },
  resuelto:   { l: 'Resuelto', c: '#047857', bg: '#ECFDF5' },
  descartado: { l: 'Descartado', c: '#6E6E73', bg: '#F4F4F5' },
}

const Chip = ({ c, bg, children, title }) => (
  <span title={title} style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: 'nowrap' }}>{children}</span>
)

/* Trae todas las filas de una consulta, de a 1000 (límite de la API) */
async function traerTodo(armar) {
  const out = []
  for (let i = 0; i < 20; i++) {
    const { data, error } = await armar().range(i * 1000, i * 1000 + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}

export function TabStock({ cu, perfil, sucursales = [], esGerente, isMobile }) {
  const [vista, setVista] = useState(() => { try { return localStorage.getItem('com_stock_vista') || 'analisis' } catch (e) { return 'analisis' } })
  useEffect(() => { try { localStorage.setItem('com_stock_vista', vista) } catch (e) {} }, [vista])
  const nombreSuc = sid => sucursales.find(s => s.sucursal_id === sid)?.nombre || (sid || '').replace('suc-', '').toUpperCase()
  const scope = esGerente ? null : (perfil?.sucursal || null)

  if (!esGerente && !scope) {
    return <div style={{ padding: 16, background: '#FFFBEB', color: '#92400E', borderRadius: 10, fontSize: 13 }}>
      Tu usuario no tiene una sucursal asignada en Comercial. Pide a gerencia que la asigne en Configuración › Vendedores para ver el stock de tu tienda.
    </div>
  }

  const tabs = [
    { k: 'analisis', l: 'Análisis de stock', d: esGerente ? 'Toda la red' : nombreSuc(scope) },
    { k: 'quiebres', l: 'Quiebres de stock', d: 'Reportar y seguir' },
    { k: 'llegadas', l: 'Llegadas', d: 'Compras en camino y fecha' },
  ]
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        {tabs.map(t => (
          <button key={t.k} onClick={() => setVista(t.k)}
            style={{ border: `1px solid ${vista === t.k ? NAVY : BORDE}`, background: vista === t.k ? NAVY : '#fff', color: vista === t.k ? '#fff' : NAVY,
                     borderRadius: 9, padding: '8px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'baseline', gap: 8 }}>
            {t.l}<span style={{ fontSize: 11, fontWeight: 500, opacity: 0.7 }}>{t.d}</span>
          </button>
        ))}
        <span style={{ fontSize: 11.5, color: GRIS, marginLeft: 'auto' }}>
          {vista === 'analisis' ? 'Son las mismas pantallas y datos de la app Inventario.' : vista === 'llegadas' ? 'Fechas estimadas que registra Abastecimiento en cada orden de compra.' : 'Cada reporte llega a Abastecimiento junto al cálculo de reposición del producto.'}
        </span>
      </div>
      {vista === 'analisis' && (
        <InventarioApp key={scope || 'red'} cu={cu} embebido scopeFijo={scope} rentabilidad={!!esGerente}
                       marca={esGerente ? 'Stock de la red' : `Stock · ${nombreSuc(scope)}`} />
      )}
      {vista === 'quiebres' && <Quiebres {...{ cu, perfil, sucursales, esGerente, isMobile, scope, nombreSuc }} />}
      {vista === 'llegadas' && <Llegadas {...{ esGerente, isMobile, scope, nombreSuc }} />}
    </div>
  )
}

/* ─────────────────────────── Quiebres: lista + reporte ─────────────────────────── */
function Quiebres({ cu, perfil, sucursales, esGerente, isMobile, scope, nombreSuc }) {
  const [filas, setFilas] = useState([])
  const [cargando, setCargando] = useState(true)
  const [err, setErr] = useState('')
  const [dias, setDias] = useState(30)
  const [sucFil, setSucFil] = useState('')
  const [nuevo, setNuevo] = useState(false)
  const [aviso, setAviso] = useState(null)
  const tiendas = useMemo(() => sucursales.filter(s => s.activa && s.bsale_office_id && s.sucursal_id !== 'suc-mp'), [sucursales])
  const sucVer = esGerente ? sucFil : scope

  const cargar = useCallback(async () => {
    setCargando(true); setErr('')
    try {
      const data = await traerTodo(() => {
        let q = supabase.from('com_quiebres_reporte').select('*').gte('fecha', diasAtras(dias)).order('created_at', { ascending: false })
        if (sucVer) q = q.eq('sucursal_id', sucVer)
        return q
      })
      setFilas(data)
    } catch (e) { setErr(String(e?.message || e)) } finally { setCargando(false) }
  }, [dias, sucVer])
  useEffect(() => { cargar() }, [cargar])

  const vivos = filas.filter(f => f.estado !== 'descartado')
  const k = useMemo(() => {
    const reales = vivos.filter(f => f.tipo_quiebre !== 'discrepancia')
    const perd = reales.filter(f => f.resultado === 'perdida')
    return {
      n: vivos.length,
      empresa: vivos.filter(f => f.tipo_quiebre === 'empresa').length,
      tienda: vivos.filter(f => f.tipo_quiebre === 'sucursal').length,
      disc: vivos.filter(f => f.tipo_quiebre === 'discrepancia').length,
      unid: reales.reduce((a, f) => a + (+f.unidades || 0), 0),
      monto: perd.reduce((a, f) => a + (+f.monto_ref || 0), 0),
      abiertos: vivos.filter(f => ['nuevo', 'en_gestion'].includes(f.estado)).length,
    }
  }, [vivos])
  // Productos que más se repiten: lo que más le duele a la tienda
  const top = useMemo(() => {
    const m = new Map()
    for (const f of vivos) {
      if (f.tipo_quiebre === 'discrepancia') continue
      const o = m.get(f.sku) || { sku: f.sku, producto: f.producto, n: 0, unid: 0, monto: 0, empresa: 0 }
      o.n++; o.unid += +f.unidades || 0; if (f.resultado === 'perdida') o.monto += +f.monto_ref || 0; if (f.tipo_quiebre === 'empresa') o.empresa++
      m.set(f.sku, o)
    }
    return [...m.values()].sort((a, b) => b.n - a.n || b.monto - a.monto).slice(0, 8)
  }, [vivos])

  const anular = async f => {
    const motivo = window.prompt('¿Por qué anulas este reporte? (queda registrado)')
    if (!motivo) return
    const { error } = await supabase.rpc('fn_com_quiebre_anular', { p_id: f.id, p_motivo: motivo })
    if (error) { setAviso({ ok: false, t: error.message }); return }
    setAviso({ ok: true, t: 'Reporte anulado.' }); cargar()
  }

  const Kpi = ({ l, v, sub, c = NAVY, title }) => (
    <div title={title} style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 10, padding: '10px 14px', minWidth: 150, flex: 1 }}>
      <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '.04em', color: GRIS, fontWeight: 700 }}>{l}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: c, letterSpacing: '-0.02em' }}>{v}</div>
      {sub && <div style={{ fontSize: 11.5, color: GRIS }}>{sub}</div>}
    </div>
  )

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <button onClick={() => setNuevo(true)} style={{ background: C1, color: '#fff', border: 'none', borderRadius: 9, padding: '9px 16px', fontSize: 13.5, fontWeight: 800, cursor: 'pointer' }}>+ Reportar quiebre</button>
        <select className="com-inp" style={{ width: 'auto' }} value={dias} onChange={e => setDias(+e.target.value)}>
          <option value={7}>Últimos 7 días</option><option value={30}>Últimos 30 días</option><option value={90}>Últimos 90 días</option><option value={120}>Últimos 120 días</option>
        </select>
        {esGerente && (
          <select className="com-inp" style={{ width: 'auto' }} value={sucFil} onChange={e => setSucFil(e.target.value)}>
            <option value="">Todas las tiendas</option>
            {tiendas.map(s => <option key={s.sucursal_id} value={s.sucursal_id}>{s.nombre}</option>)}
          </select>
        )}
        {!esGerente && <span style={{ fontSize: 12.5, color: GRIS }}>Tienda: <b style={{ color: NAVY }}>{nombreSuc(scope)}</b></span>}
      </div>

      {aviso && <div onClick={() => setAviso(null)} style={{ padding: '9px 12px', borderRadius: 9, marginBottom: 10, fontSize: 13, cursor: 'pointer', background: aviso.ok ? '#ECFDF5' : '#FEF2F2', color: aviso.ok ? '#047857' : '#B91C1C' }}>{aviso.t}</div>}
      {err && <div style={{ padding: 12, background: '#FEF2F2', color: '#B91C1C', borderRadius: 9, fontSize: 13, marginBottom: 10 }}>No se pudo cargar: {err}</div>}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <Kpi l="Reportes" v={fN(k.n)} sub={`${k.abiertos} en manos de Abastecimiento`} />
        <Kpi l="Quiebres de empresa" v={fN(k.empresa)} c="#B42318" sub="Sin stock en ninguna bodega" title={TIPO_QUIEBRE.empresa.d} />
        <Kpi l="Faltó en la tienda" v={fN(k.tienda)} c="#B25E09" sub="Había en CD u otra tienda" title={TIPO_QUIEBRE.sucursal.d} />
        <Kpi l="Unidades no atendidas" v={fN(k.unid)} sub="Lo que los clientes pidieron" />
        <Kpi l="Venta perdida" v={fmt(k.monto)} c="#B42318" sub="Neto, a precio real de venta" title="Unidades de los reportes marcados como venta perdida × precio neto promedio de los últimos 90 días" />
        {k.disc > 0 && <Kpi l="Revisar inventario" v={fN(k.disc)} c="#5B2C6F" sub="El sistema mostraba stock" title={TIPO_QUIEBRE.discrepancia.d} />}
      </div>

      {top.length > 0 && (
        <div style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 10, padding: '10px 14px', marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: NAVY, marginBottom: 6 }}>Lo que más faltó</div>
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: '4px 24px' }}>
            {top.map(t => (
              <div key={t.sku} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5, borderBottom: '1px solid #f3f2f9', padding: '3px 0' }}>
                <b style={{ color: t.empresa ? '#B42318' : '#B25E09', minWidth: 30 }}>{t.n}×</b>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${t.sku} · ${t.producto}`}>{t.producto}</span>
                <span style={{ color: GRIS, whiteSpace: 'nowrap' }}>{fN(t.unid)} u{t.monto ? ` · ${fmt(t.monto)}` : ''}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 10, overflow: 'auto' }}>
        <table className="com">
          <thead><tr>
            <th>Fecha</th>{esGerente && !sucFil && <th>Tienda</th>}<th>Producto</th><th style={{ textAlign: 'right' }}>Unidades</th><th>Tipo de quiebre</th>
            <th>Qué pasó con el cliente</th><th style={{ textAlign: 'right' }}>Venta perdida</th><th>Stock al reportar</th><th>Abastecimiento</th><th>Reportó</th><th></th>
          </tr></thead>
          <tbody>
            {cargando && <tr><td colSpan={11} style={{ textAlign: 'center', padding: 30, color: GRIS }}>Cargando…</td></tr>}
            {!cargando && filas.length === 0 && <tr><td colSpan={11} style={{ textAlign: 'center', padding: 30, color: GRIS }}>
              Sin reportes en el período. Cuando un cliente pida algo que no hay, regístralo con “Reportar quiebre”.</td></tr>}
            {!cargando && filas.map(f => {
              const t = TIPO_QUIEBRE[f.tipo_quiebre] || TIPO_QUIEBRE.empresa, e = ESTADO_REP[f.estado] || ESTADO_REP.nuevo
              const puedeAnular = f.estado === 'nuevo' && (esGerente || f.reportado_por === cu?.id)
              return (
                <tr key={f.id} style={{ opacity: f.estado === 'descartado' ? 0.55 : 1 }}>
                  <td style={{ whiteSpace: 'nowrap' }}>{fFecha(f.fecha)}</td>
                  {esGerente && !sucFil && <td>{nombreSuc(f.sucursal_id)}</td>}
                  <td style={{ maxWidth: 340 }}>
                    <div style={{ fontWeight: 600 }}>{f.producto}{f.es_kit && <span style={{ fontSize: 10.5, color: C1, fontWeight: 800, marginLeft: 6 }}>KIT</span>}</div>
                    <div style={{ fontSize: 11, color: GRIS }}>{f.sku}{f.nota ? ` · ${f.nota}` : ''}</div>
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{fN(f.unidades)}</td>
                  <td><Chip c={t.c} bg={t.bg} title={t.d}>{t.l}</Chip></td>
                  <td>{RESULTADO[f.resultado]?.l || f.resultado}</td>
                  <td style={{ textAlign: 'right' }}>{f.resultado === 'perdida' && f.tipo_quiebre !== 'discrepancia' && f.monto_ref ? fmt(f.monto_ref) : '—'}</td>
                  <td style={{ fontSize: 11.5, color: '#555', whiteSpace: 'nowrap' }} title={`Foto de stock del ${fFecha(f.stock_foto)}`}>
                    Tienda {fN(f.stock_tienda)} · CD {fN(f.stock_cd)} · Otras {fN(f.stock_otras)}{+f.transito > 0 ? ` · En camino ${fN(f.transito)}` : ''}
                  </td>
                  <td style={{ maxWidth: 260 }}>
                    <Chip c={e.c} bg={e.bg}>{e.l}</Chip>
                    {f.respuesta && <div style={{ fontSize: 11.5, color: '#444', marginTop: 3 }}>{f.respuesta}{f.gestionado_por ? ` — ${f.gestionado_por.split(' ')[0]}` : ''}</div>}
                  </td>
                  <td style={{ fontSize: 11.5, color: GRIS }}>{(f.reportado_nombre || '').split(' ')[0]}</td>
                  <td>{puedeAnular && <button onClick={() => anular(f)} style={{ border: 'none', background: 'transparent', color: '#B91C1C', fontSize: 11.5, cursor: 'pointer', fontWeight: 700 }}>Anular</button>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {nuevo && <ReportarQuiebre {...{ esGerente, scope, tiendas, nombreSuc, isMobile, permitidas: perfil?.permitidas || [] }}
        onCerrar={() => setNuevo(false)}
        onListo={r => { setNuevo(false); setAviso({ ok: true, t: mensajeResultado(r) }); cargar() }} />}
    </div>
  )
}

function mensajeResultado(r) {
  if (!r) return 'Reporte registrado.'
  if (r.tipo_quiebre === 'empresa') return `Registrado como quiebre de empresa: no hay stock suficiente en ninguna bodega${+r.transito > 0 ? ` (vienen ${fN(r.transito)} en camino${r.proxima_llegada ? ', llegada estimada ' + fFechaA(r.proxima_llegada) : ''})` : ''}. Abastecimiento ya lo tiene.`
  if (r.tipo_quiebre === 'sucursal' && r.traslado_posible === false) return `Registrado. Otra tienda tiene ${fN(r.stock_otras)}, pero lo necesita para su propia venta: no conviene trasladarlo. Abastecimiento lo considera en la compra${+r.transito > 0 ? ` (vienen ${fN(r.transito)} en camino${r.proxima_llegada ? ', llegada estimada ' + fFechaA(r.proxima_llegada) : ''})` : ''}.`
  if (r.tipo_quiebre === 'sucursal') return `Registrado. Ojo: hay stock para traslado (CD ${fN(r.stock_cd)} · otras tiendas ${fN(r.stock_otras)}). Pide el traslado a Logística.`
  return `Registrado para revisión de inventario: el sistema muestra ${fN(r.stock_tienda)} en tu tienda.`
}

/* ─────────────────────────── Formulario ─────────────────────────── */
function ReportarQuiebre({ esGerente, scope, tiendas, permitidas, nombreSuc, isMobile, onCerrar, onListo }) {
  const opcionesSuc = esGerente ? tiendas.map(t => t.sucursal_id) : (permitidas.length ? permitidas : [scope]).filter(Boolean)
  const [suc, setSuc] = useState(scope || opcionesSuc[0] || '')
  const [cat, setCat] = useState(null)       // catálogo (se carga una vez)
  const [q, setQ] = useState('')
  const [prod, setProd] = useState(null)
  const [unid, setUnid] = useState('1')
  const [res, setRes] = useState('perdida')
  const [nota, setNota] = useState('')
  const [fecha, setFecha] = useState(hoyCL())
  const [ev, setEv] = useState(null)         // evaluación de stock que hace la base
  const [evCarg, setEvCarg] = useState(false)
  const [err, setErr] = useState('')
  const [guardando, setGuardando] = useState(false)
  const inp = useRef(null)

  useEffect(() => { inp.current?.focus() }, [])
  useEffect(() => {
    let vivo = true
    traerTodo(() => supabase.from('v_com_quiebre_catalogo').select('sku,producto,tipo_producto,es_kit').order('producto'))
      .then(d => { if (vivo) setCat(d) }, e => { if (vivo) { setCat([]); setErr('No se pudo cargar el catálogo: ' + (e?.message || e)) } })
    return () => { vivo = false }
  }, [])

  const hallados = useMemo(() => {
    const t = norm(q).trim().split(/\s+/).filter(Boolean)
    if (!cat || t.length === 0 || (t.length === 1 && t[0].length < 2)) return []
    const out = []
    for (const p of cat) {
      const h = norm(p.sku + ' ' + p.producto)
      if (t.every(x => h.includes(x))) { out.push(p); if (out.length >= 30) break }
    }
    return out
  }, [cat, q])

  // La base dice dónde hay stock de lo que el cliente pidió
  const u = Number(String(unid).replace(',', '.'))
  useEffect(() => {
    if (!prod || !suc || !(u > 0)) { setEv(null); return }
    let vivo = true; setEvCarg(true)
    const t = setTimeout(async () => {
      const { data, error } = await supabase.rpc('fn_com_quiebre_eval', { p_sku: prod.sku, p_sucursal: suc, p_unidades: u })
      if (!vivo) return
      setEvCarg(false)
      if (error) { setEv(null); setErr(error.message) } else { setEv(data); setErr('') }
    }, 300)
    return () => { vivo = false; clearTimeout(t) }
  }, [prod, suc, u])

  const guardar = async () => {
    if (!prod) return setErr('Elige el producto que pidió el cliente.')
    if (!(u > 0)) return setErr('Indica cuántas unidades pidió.')
    setGuardando(true); setErr('')
    const { data, error } = await supabase.rpc('fn_com_quiebre_reportar', {
      p_sku: prod.sku, p_sucursal: suc, p_unidades: u, p_resultado: res, p_nota: nota || null, p_fecha: fecha })
    setGuardando(false)
    if (error) return setErr(error.message)
    onListo(data)
  }

  const t = ev ? TIPO_QUIEBRE[ev.tipo_quiebre] : null
  const lbl = { fontSize: 11, fontWeight: 700, color: GRIS, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 4, display: 'block' }
  return (
    <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, background: 'rgba(15,24,48,.45)', zIndex: 100, display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center' }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', width: 'min(640px, 100vw)', maxHeight: '94vh', overflowY: 'auto', borderRadius: isMobile ? '14px 14px 0 0' : 14, boxShadow: '0 24px 60px rgba(0,0,0,.25)' }}>
        <div style={{ background: 'linear-gradient(135deg,#1a1a2e,#16213e)', color: '#fff', padding: '14px 18px', borderRadius: isMobile ? '14px 14px 0 0' : '14px 14px 0 0', display: 'flex', alignItems: 'center' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 800 }}>Reportar quiebre de stock</div>
            <div style={{ fontSize: 11.5, opacity: 0.7 }}>Un reporte por cada cliente que pidió algo que no había</div>
          </div>
          <button onClick={onCerrar} aria-label="Cerrar" style={{ border: 'none', background: 'rgba(255,255,255,.14)', color: '#fff', width: 30, height: 30, borderRadius: 7, cursor: 'pointer' }}>✕</button>
        </div>
        <div style={{ padding: 18, display: 'grid', gap: 14 }}>
          {opcionesSuc.length > 1 && (
            <div><label style={lbl}>Tienda</label>
              <select className="com-inp" value={suc} onChange={e => setSuc(e.target.value)}>
                {opcionesSuc.map(s => <option key={s} value={s}>{nombreSuc(s)}</option>)}
              </select></div>
          )}

          <div>
            <label style={lbl}>Producto que pidió el cliente</label>
            {prod ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, border: `1px solid ${BORDE}`, borderRadius: 9, padding: '8px 12px', background: '#faf9ff' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{prod.producto}{prod.es_kit && <span style={{ fontSize: 10.5, color: C1, fontWeight: 800, marginLeft: 6 }}>KIT</span>}</div>
                  <div style={{ fontSize: 11.5, color: GRIS }}>{prod.sku} · {prod.tipo_producto}</div>
                </div>
                <button onClick={() => { setProd(null); setEv(null); setQ(''); setTimeout(() => inp.current?.focus(), 0) }} style={{ border: 'none', background: 'transparent', color: C1, fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>Cambiar</button>
              </div>
            ) : (<>
              <input ref={inp} className="com-inp" placeholder={cat ? 'Busca por nombre o código (ej: capri 70, bisagra negra)…' : 'Cargando catálogo…'} value={q} onChange={e => setQ(e.target.value)} disabled={!cat} />
              {hallados.length > 0 && (
                <div style={{ border: `1px solid ${BORDE}`, borderRadius: 9, marginTop: 6, maxHeight: 250, overflowY: 'auto' }}>
                  {hallados.map(p => (
                    <button key={p.sku} onClick={() => setProd(p)} style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', borderBottom: '1px solid #f3f2f9', background: '#fff', padding: '7px 12px', cursor: 'pointer', fontSize: 13 }}>
                      <span style={{ fontWeight: 600 }}>{p.producto}</span>{p.es_kit && <span style={{ fontSize: 10.5, color: C1, fontWeight: 800, marginLeft: 6 }}>KIT</span>}
                      <span style={{ color: GRIS, fontSize: 11.5, marginLeft: 8 }}>{p.sku}</span>
                    </button>
                  ))}
                </div>
              )}
              {cat && q.trim().length >= 2 && hallados.length === 0 && <div style={{ fontSize: 12, color: GRIS, marginTop: 6 }}>Sin coincidencias. Prueba con menos palabras o con el código.</div>}
            </>)}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div><label style={lbl}>Unidades que pidió</label>
              <input className="com-inp" type="number" min="1" step="1" inputMode="decimal" value={unid} onChange={e => setUnid(e.target.value)} /></div>
            <div><label style={lbl}>Fecha</label>
              <input className="com-inp" type="date" value={fecha} min={diasAtras(7)} max={hoyCL()} onChange={e => setFecha(e.target.value)} /></div>
          </div>

          {prod && (
            <div style={{ border: `1px solid ${t ? t.c + '55' : BORDE}`, background: t ? t.bg : '#fafafa', borderRadius: 10, padding: '10px 14px', minHeight: 74 }}>
              {evCarg && !ev && <div style={{ fontSize: 12.5, color: GRIS }}>Revisando el stock de la empresa…</div>}
              {ev && (<>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Chip c="#fff" bg={t.c}>{t.l}</Chip>
                  <span style={{ fontSize: 11.5, color: '#555' }}>Foto de stock del {fFecha(ev.stock_foto)}</span>
                </div>
                <div style={{ fontSize: 12.5, color: '#333', margin: '6px 0' }}>{ev.tipo_quiebre === 'sucursal' && ev.traslado_posible === false ? t.d2 : t.d}</div>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12.5 }}>
                  <span>{nombreSuc(suc)}: <b>{fN(ev.stock_tienda)}</b></span>
                  <span>CD Maipú: <b>{fN(ev.stock_cd)}</b></span>
                  <span>Otras tiendas: <b>{fN(ev.stock_otras)}</b></span>
                  <span>Compra en camino: <b>{fN(ev.transito)}</b>{ev.proxima_llegada ? <> · llega aprox. <b>{fFechaA(ev.proxima_llegada)}</b></> : +ev.transito > 0 ? ' · fecha por confirmar' : ''}</span>
                  {ev.precio_ref ? <span>Valor: <b>{fmt(ev.monto_ref)}</b> neto</span> : null}
                </div>
                {ev.es_kit && (
                  <div style={{ marginTop: 8, fontSize: 12 }}>
                    <div style={{ fontWeight: 700, marginBottom: 2 }}>Componentes del kit (para {fN(ev.unidades)} kit{ev.unidades > 1 ? 's' : ''}):</div>
                    {(ev.lineas || []).map(l => (
                      <div key={l.sku} style={{ display: 'flex', gap: 8, color: l.tipo === 'ok' ? '#047857' : l.tipo === 'empresa' ? '#B42318' : '#B25E09' }}>
                        <span style={{ width: 14 }}>{l.tipo === 'ok' ? '✓' : '✕'}</span>
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.producto || l.sku}</span>
                        <span style={{ whiteSpace: 'nowrap' }}>necesita {fN(l.necesita)} · tienda {fN(l.tienda)} · red {fN(l.red)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>)}
            </div>
          )}

          <div>
            <label style={lbl}>Qué pasó con el cliente</label>
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 8 }}>
              {Object.entries(RESULTADO).map(([k, r]) => (
                <button key={k} onClick={() => setRes(k)} style={{ textAlign: 'left', border: `1.5px solid ${res === k ? C1 : BORDE}`, background: res === k ? '#f3f2ff' : '#fff', borderRadius: 9, padding: '8px 12px', cursor: 'pointer' }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: res === k ? C1 : '#1c1c1e' }}>{r.l}</div>
                  <div style={{ fontSize: 11.5, color: GRIS }}>{r.d}</div>
                </button>
              ))}
            </div>
          </div>

          <div><label style={lbl}>Nota (opcional)</label>
            <input className="com-inp" placeholder="Ej: constructora, pide 40 para la próxima semana" value={nota} onChange={e => setNota(e.target.value)} maxLength={300} /></div>

          {err && <div style={{ padding: '8px 12px', background: '#FEF2F2', color: '#B91C1C', borderRadius: 8, fontSize: 12.5 }}>{err}</div>}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button onClick={onCerrar} style={{ border: `1px solid ${BORDE}`, background: '#fff', borderRadius: 9, padding: '9px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>Cancelar</button>
            <button onClick={guardar} disabled={guardando || !prod} style={{ border: 'none', background: !prod || guardando ? '#c7c6e8' : C1, color: '#fff', borderRadius: 9, padding: '9px 18px', fontSize: 13.5, fontWeight: 800, cursor: !prod || guardando ? 'default' : 'pointer' }}>
              {guardando ? 'Registrando…' : 'Registrar quiebre'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ─────────────────────────── Llegadas: compras en camino ─────────────────────────── */
const TIENDAS_STOCK = [['suc-lg', 'La Granja'], ['suc-la', 'Los Ángeles'], ['suc-maipu', 'Maipú']]
const FILTROS_LLEG = [
  { k: 'camino', l: 'Con compra en camino' },
  { k: 'quiebre_con', l: 'En quiebre · ya viene' },
  { k: 'quiebre_sin', l: 'En quiebre · sin compra' },
  { k: 'todos', l: 'Todos los productos' },
]

export function Llegadas({ esGerente, isMobile, scope, nombreSuc }) {
  const [filas, setFilas] = useState([])
  const [cargando, setCargando] = useState(true)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [fil, setFil] = useState('camino')
  const [soloFalta, setSoloFalta] = useState(false)
  const [abierta, setAbierta] = useState(null)

  useEffect(() => {
    let vivo = true
    traerTodo(() => supabase.from('v_com_arribos').select('*').order('sku'))
      .then(d => { if (vivo) { setFilas(d); setCargando(false) } }, e => { if (vivo) { setErr(String(e?.message || e)); setCargando(false) } })
    return () => { vivo = false }
  }, [])

  const st = (r, sid) => Math.max(0, Number(r.stock_tienda?.[sid]) || 0)
  const k = useMemo(() => {
    const camino = filas.filter(r => +r.en_camino > 0)
    return {
      camino: camino.length,
      pronto: camino.filter(r => r.proxima_llegada && diasHasta(r.proxima_llegada) <= 15).length,
      vencida: camino.filter(r => !r.proxima_llegada).length,
      qCon: filas.filter(r => r.en_quiebre && +r.en_camino > 0).length,
      qSin: filas.filter(r => r.en_quiebre && !(+r.en_camino > 0)).length,
    }
  }, [filas])

  const vis = useMemo(() => {
    const t = norm(q).trim().split(/\s+/).filter(Boolean)
    let out = filas.filter(r => fil === 'camino' ? +r.en_camino > 0 : fil === 'quiebre_con' ? r.en_quiebre && +r.en_camino > 0
      : fil === 'quiebre_sin' ? r.en_quiebre && !(+r.en_camino > 0) : true)
    if (t.length) { out = filas.filter(r => { const h = norm(r.sku + ' ' + r.producto); return t.every(x => h.includes(x)) }) }   // la búsqueda mira todo el catálogo
    if (soloFalta && scope) out = out.filter(r => st(r, scope) <= 0)
    const orden = r => r.proxima_llegada ? diasHasta(r.proxima_llegada) : +r.en_camino > 0 ? 5000 : 9000
    return [...out].sort((a, b) => (b.en_quiebre - a.en_quiebre) || (orden(a) - orden(b)) || String(a.producto).localeCompare(String(b.producto)))
  }, [filas, q, fil, soloFalta, scope])
  const lista = vis.slice(0, 300)

  const Llega = ({ r }) => {
    if (!(+r.en_camino > 0)) return <span style={{ color: r.en_quiebre ? '#B42318' : GRIS, fontWeight: r.en_quiebre ? 700 : 400 }}>Sin compra en camino</span>
    if (r.proxima_llegada) {
      const d = diasHasta(r.proxima_llegada)
      return <span><b style={{ color: NAVY }}>{fFechaA(r.proxima_llegada)}</b> <span style={{ color: d <= 15 ? '#047857' : GRIS, fontSize: 11.5 }}>{d === 0 ? 'hoy' : d === 1 ? 'mañana' : `en ${d} días`}</span></span>
    }
    return <Chip c="#B25E09" bg="#FFFAEB" title="La fecha estimada de la orden ya pasó y la mercadería no se ha recibido completa. Abastecimiento debe actualizarla.">Fecha vencida ({fFecha(r.primera_fecha)}) · por confirmar</Chip>
  }
  const Kpi = ({ l, v, sub, c = NAVY, onClick }) => (
    <div onClick={onClick} style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 10, padding: '10px 14px', minWidth: 150, flex: 1, cursor: onClick ? 'pointer' : 'default' }}>
      <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '.04em', color: GRIS, fontWeight: 700 }}>{l}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: c, letterSpacing: '-0.02em' }}>{v}</div>
      {sub && <div style={{ fontSize: 11.5, color: GRIS }}>{sub}</div>}
    </div>
  )
  const cols = 6 + (scope ? 1 : TIENDAS_STOCK.length)

  return (
    <div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <Kpi l="Productos con compra en camino" v={fN(k.camino)} onClick={() => { setFil('camino'); setQ('') }} />
        <Kpi l="Llegan en 15 días o menos" v={fN(k.pronto)} c="#047857" sub="Según la fecha de la orden" />
        <Kpi l="En quiebre · ya viene compra" v={fN(k.qCon)} c="#1D4E89" sub="Sin stock en la empresa, con orden en curso" onClick={() => { setFil('quiebre_con'); setQ('') }} />
        <Kpi l="En quiebre · sin compra" v={fN(k.qSin)} c="#B42318" sub="No hay orden en camino" onClick={() => { setFil('quiebre_sin'); setQ('') }} />
        <Kpi l="Fecha vencida" v={fN(k.vencida)} c="#B25E09" sub="Orden atrasada: fecha por confirmar" />
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <input className="com-inp" style={{ width: isMobile ? '100%' : 320 }} placeholder="Buscar producto o código en todo el catálogo…" value={q} onChange={e => setQ(e.target.value)} />
        {FILTROS_LLEG.map(f => (
          <button key={f.k} onClick={() => { setFil(f.k); setQ('') }} style={{ border: `1px solid ${fil === f.k && !q ? NAVY : BORDE}`, background: fil === f.k && !q ? NAVY : '#fff', color: fil === f.k && !q ? '#fff' : NAVY, borderRadius: 8, padding: '7px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>{f.l}</button>
        ))}
        {scope && <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
          <input type="checkbox" checked={soloFalta} onChange={e => setSoloFalta(e.target.checked)} /> Sólo lo que no tengo en {nombreSuc(scope)}
        </label>}
      </div>
      {err && <div style={{ padding: 12, background: '#FEF2F2', color: '#B91C1C', borderRadius: 9, fontSize: 13, marginBottom: 10 }}>No se pudo cargar: {err}</div>}

      <div style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 10, overflow: 'auto' }}>
        <table className="com" data-orden-propio="1">
          <thead><tr>
            <th>Producto</th>
            {scope ? <th style={{ textAlign: 'right' }}>Stock {nombreSuc(scope)}</th> : TIENDAS_STOCK.map(([id, n]) => <th key={id} style={{ textAlign: 'right' }}>{n}</th>)}
            <th style={{ textAlign: 'right' }}>CD Maipú</th><th style={{ textAlign: 'right' }}>Toda la empresa</th>
            <th style={{ textAlign: 'right' }}>En camino</th><th>Llegada estimada</th><th>Órdenes</th>
          </tr></thead>
          <tbody>
            {cargando && <tr><td colSpan={cols} style={{ textAlign: 'center', padding: 30, color: GRIS }}>Cargando…</td></tr>}
            {!cargando && lista.length === 0 && <tr><td colSpan={cols} style={{ textAlign: 'center', padding: 30, color: GRIS }}>Sin productos para este filtro.</td></tr>}
            {!cargando && lista.map(r => {
              const ocs = Array.isArray(r.ocs) ? r.ocs : []
              const ab = abierta === r.sku
              const cel = n => <td style={{ textAlign: 'right', color: n > 0 ? '#1c1c1e' : '#B42318', fontWeight: n > 0 ? 400 : 700 }}>{fN(n)}</td>
              return [
                <tr key={r.sku} className={ocs.length ? 'click' : undefined} onClick={() => ocs.length && setAbierta(ab ? null : r.sku)}>
                  <td style={{ maxWidth: 380 }}>
                    <div style={{ fontWeight: 600 }}>{r.producto}{r.en_quiebre && <span style={{ marginLeft: 8 }}><Chip c="#B42318" bg="#FEF3F2" title={`Sin stock en ninguna bodega desde el ${fFecha(r.quiebre_desde)}`}>En quiebre</Chip></span>}</div>
                    <div style={{ fontSize: 11, color: GRIS }}>{r.sku} · {r.tipo_producto}</div>
                  </td>
                  {scope ? cel(st(r, scope)) : TIENDAS_STOCK.map(([id]) => <td key={id} style={{ textAlign: 'right', color: st(r, id) > 0 ? '#1c1c1e' : '#c7c6d6' }}>{fN(st(r, id))}</td>)}
                  {cel(st(r, 'suc-mp'))}
                  {cel(Math.max(0, +r.stock_empresa || 0))}
                  <td style={{ textAlign: 'right', fontWeight: 700, color: +r.en_camino > 0 ? '#1D4E89' : '#c7c6d6' }}>{+r.en_camino > 0 ? fN(r.en_camino) : '—'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}><Llega r={r} /></td>
                  <td style={{ fontSize: 11.5, color: C1, fontWeight: 700, whiteSpace: 'nowrap' }}>{ocs.length ? `${r.n_oc} orden${r.n_oc === 1 ? '' : 'es'} ${ab ? '▴' : '▾'}` : ''}</td>
                </tr>,
                ab && <tr key={r.sku + '_d'}><td colSpan={cols} style={{ background: '#faf9ff', padding: '8px 14px' }}>
                  {ocs.map((o, i) => {
                    const d = o.fecha ? diasHasta(o.fecha) : null
                    return <div key={i} style={{ display: 'flex', gap: 14, fontSize: 12.5, padding: '3px 0', flexWrap: 'wrap' }}>
                      <b style={{ minWidth: 130 }}>{o.oc}</b>
                      <span style={{ minWidth: 90 }}>{o.tipo}</span>
                      <span style={{ minWidth: 150 }}>Etapa: {o.estado}</span>
                      <span style={{ minWidth: 110 }}><b>{fN(o.pendiente)}</b> u por llegar</span>
                      <span style={{ minWidth: 130 }}>Destino: {o.destino || '—'}</span>
                      <span style={{ color: d != null && d < 0 ? '#B25E09' : '#1c1c1e' }}>{o.fecha ? `${fFechaA(o.fecha)}${d < 0 ? ` · venció hace ${-d} días` : ''}` : 'Sin fecha'}</span>
                    </div>
                  })}
                </td></tr>,
              ]
            })}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 12, color: GRIS, marginTop: 8, lineHeight: 1.5 }}>
        {vis.length > lista.length && <>Se muestran 300 de {fN(vis.length)}; usa el buscador para acotar. </>}
        La fecha es la <b>estimada de llegada al destino de la orden</b> (normalmente el CD Maipú); a la tienda llega después, con la reposición de Logística.
        “Fecha vencida” significa que la orden está atrasada y Abastecimiento aún no actualiza la fecha: no la comprometas con el cliente.
      </div>
    </div>
  )
}
