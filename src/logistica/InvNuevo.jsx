// ═══════════════════════════════════════════════════════════════════
// InvNuevo.jsx — Crear un inventario
// Outlet de Puertas · Módulo Logística
// General o cíclico. El cíclico cuenta la categoría completa o una parte: por
// modelo, por medida, productos elegidos o una muestra al azar (F6). Marca las
// categorías sin stock y avisa las que están escritas de dos maneras (F11).
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { crearInventario } from './invCrear.js'
import { FORMA_AB, FORMA_FINAL, seInventaria, leerCantidad } from './invPlanillas.js'
import { MODOS, agruparPor, productosDelAlcance, resumenCategoriasBodega } from './invAlcance.js'
import { hoyCL } from './invFecha.js'
import { C, S, Boton, plur, Aviso, fN, norm } from './invUi.jsx'

const alternar = (set, k) => { const n = new Set(set); if (n.has(k)) n.delete(k); else n.add(k); return n }

const Titulo = ({ children, extra }) => <div style={{ fontSize: 13.5, fontWeight: 800, color: C.navy, marginBottom: 6 }}>{children}{extra && <span style={{ fontWeight: 400, color: C.slate, fontSize: 12.5 }}> {extra}</span>}</div>
function Opcion({ activa, onClick, titulo, detalle }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={activa} style={{ textAlign: 'left', padding: '11px 13px', borderRadius: 12, cursor: 'pointer', fontFamily: 'inherit', border: `2px solid ${activa ? C.azul : C.line}`, background: activa ? C.azul + '0D' : '#fff' }}>
      <span style={{ display: 'block', fontSize: 13.5, fontWeight: 700, color: activa ? C.azul : C.ink }}>{titulo}</span>
      {detalle && <span style={{ display: 'block', fontSize: 12, color: C.slate, marginTop: 2, lineHeight: 1.45 }}>{detalle}</span>}
    </button>
  )
}
function Ficha({ activa, onClick, children, tenue, titulo }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={activa} title={titulo} style={{ padding: '7px 12px', borderRadius: 20, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 600,
      border: `1.5px ${tenue && !activa ? 'dashed' : 'solid'} ${activa ? C.morado : tenue ? C.line : 'transparent'}`, background: activa ? C.morado : tenue ? '#fff' : C.suave, color: activa ? '#fff' : tenue ? C.gris : C.ink }}>{children}</button>
  )
}
const grid2 = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }

export default function InvNuevo({ cu, sucs = [], onBack, onCreado, planData = null }) {
  const [form, setForm] = useState({ tipo_inventario: planData?.tipo || 'CICLICO', sucursal_codigo: planData?.sucursal_codigo || '', fecha_planificada: planData?.fecha_sugerida || hoyCL(),
    zona_asignada: '', notas: '', es_prueba: false, forma_registro: FORMA_AB, incluir_sin_stock: true })
  const [cats, setCats] = useState(() => new Set(planData?.categorias || []))
  const [prods, setProds] = useState(null)            // maestro de la bodega; null: cargando
  const [zonas, setZonas] = useState([])
  const [parcial, setParcial] = useState(planData?.alcance === 'PARCIAL')
  const [modo, setModo] = useState('MODELO')
  const [elegidos, setElegidos] = useState(() => new Set())
  const [cuantos, setCuantos] = useState('15')
  const [soloConStock, setSoloConStock] = useState(true)
  const [busca, setBusca] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [msg, setMsg] = useState('')
  const set = (k, v) => setForm(p => ({ ...p, [k]: v }))
  const ciclico = form.tipo_inventario === 'CICLICO'

  useEffect(() => {
    if (!form.sucursal_codigo) { setProds(null); return }
    let vivo = true
    setProds(null)
    traerTodas(() => supabase.from('log_productos').select('sku,producto,tipo_producto,stock_actual').eq('activo', true).eq('sucursal_codigo', form.sucursal_codigo), ['sku'])
      .then(d => { if (vivo) setProds(d) }).catch(e => { if (vivo) { setProds([]); setMsg('❌ ' + e.message) } })
    supabase.from('log_zonas').select('id,codigo,nombre').eq('sucursal_codigo', form.sucursal_codigo).order('codigo').then(({ data }) => { if (vivo) setZonas(data || []) })
    return () => { vivo = false }
  }, [form.sucursal_codigo])

  const resumen = useMemo(() => resumenCategoriasBodega(prods || []).filter(c => seInventaria({ tipo_producto: c.cat })), [prods])
  // Categorías del plan que en esta bodega no existen: se avisa, no se pierden en silencio
  const fuera = prods ? [...cats].filter(c => !resumen.some(r => r.cat === c)) : []
  const base = useMemo(() => (prods || []).filter(p => cats.has(p.tipo_producto) && seInventaria(p)), [prods, cats])
  const grupos = useMemo(() => (parcial && ['MODELO', 'MEDIDA'].includes(modo) ? agruparPor(base, modo) : []), [base, parcial, modo])
  const hermanas = resumen.filter(r => cats.has(r.cat) && r.hermana && !cats.has(r.hermana))
  const segundas = resumen.filter(r => r.segunda)
  useEffect(() => { setElegidos(new Set()); setBusca('') }, [modo, form.sucursal_codigo])
  const n = Number(leerCantidad(cuantos)) || 0
  const enAlcance = !parcial ? base.filter(p => form.incluir_sin_stock || Number(p.stock_actual) > 0) : modo === 'AZAR' ? null : productosDelAlcance(base, { modo, elegidos })
  const universo = soloConStock ? base.filter(p => Number(p.stock_actual) > 0).length : base.length
  const total = modo === 'AZAR' && parcial ? Math.min(n, universo) : enAlcance.length
  const nb = norm(busca.trim())
  const lista = parcial && modo === 'PRODUCTOS' ? (nb.length >= 2 ? base.filter(p => norm(p.producto).includes(nb) || norm(p.sku).includes(nb)) : base).slice(0, 60) : []
  const listo = form.sucursal_codigo && form.fecha_planificada && prods && (!ciclico || (cats.size > 0 && total > 0))

  const crear = async () => {
    setOcupado(true)
    try {
      let r
      if (ciclico && parcial) {
        const ps = productosDelAlcance(base, { modo, elegidos, n, soloConStock })
        const detalle = modo === 'MODELO' || modo === 'MEDIDA' ? [...elegidos].map(k => k || 'sin medida en el nombre') : modo === 'AZAR' ? [`${ps.length} de ${universo} productos${soloConStock ? ' con stock' : ''}`] : []
        r = await crearInventario({ form, skus: ps.map(p => p.sku), cu, sucs, onPaso: setMsg, toma: { alcance: { tipo: 'PARCIAL', modo, detalle, productos: ps.length } } })
      } else r = await crearInventario({ form, categorias: ciclico ? [...cats] : [], cu, sucs, onPaso: setMsg })
      setMsg(`✅ ${r.id} creado con ${plur(r.lineas, 'producto', 'productos')}${r.claseA ? `, ${fN(r.claseA)} clase A` : ''}. Sigue la etapa Preparación: foto y checklist.`)
      setTimeout(() => (onCreado || onBack)(r.id), 900)
    } catch (e) { setMsg('❌ ' + e.message); setOcupado(false) }
  }

  return (
    <div style={{ maxWidth: 900, margin: '0 auto', padding: '16px 14px 40px' }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 14 }}><Boton lleno={false} color={C.slate} onClick={() => onBack()}>← Volver</Boton><strong style={{ fontSize: 19, color: C.navy }}>Nuevo inventario</strong></div>

      <div style={{ ...grid2, marginBottom: 12 }}>
        <Opcion activa={ciclico} onClick={() => set('tipo_inventario', 'CICLICO')} titulo="Cíclico" detalle="Una o varias categorías, completas o en parte. No bloquea la bodega." />
        <Opcion activa={!ciclico} onClick={() => set('tipo_inventario', 'GENERAL')} titulo="General" detalle="Toda la bodega. Mientras se cuenta, los movimientos quedan bloqueados." />
      </div>

      <div style={{ ...S.card, ...grid2, gap: 12 }}>
        <label style={{ fontSize: 12.5, fontWeight: 700 }}>Bodega<select style={{ ...S.input, width: '100%', marginTop: 4, fontSize: 14 }} value={form.sucursal_codigo} onChange={e => { set('sucursal_codigo', e.target.value); if (!planData) setCats(new Set()) }}>
          <option value="">Seleccionar sucursal...</option>{sucs.map(s => <option key={s.codigo} value={s.codigo}>{s.nombre}</option>)}</select></label>
        <label style={{ fontSize: 12.5, fontWeight: 700 }}>Fecha del conteo<input type="date" style={{ ...S.input, width: '100%', marginTop: 4, fontSize: 14 }} value={form.fecha_planificada} onChange={e => set('fecha_planificada', e.target.value)} /></label>
        {!ciclico && <label style={{ fontSize: 12.5, fontWeight: 700 }}>Zona <span style={{ fontWeight: 400, color: C.slate }}>(opcional)</span>
          {zonas.length ? <select style={{ ...S.input, width: '100%', marginTop: 4, fontSize: 14 }} value={form.zona_asignada} onChange={e => set('zona_asignada', e.target.value)}><option value="">Toda la bodega</option>{zonas.map(z => <option key={z.id} value={z.codigo}>{z.codigo} · {z.nombre}</option>)}</select>
            : <input style={{ ...S.input, width: '100%', marginTop: 4, fontSize: 14 }} value={form.zona_asignada} placeholder="Toda la bodega" onChange={e => set('zona_asignada', e.target.value)} />}</label>}
      </div>

      {ciclico && (
        <div style={S.card}>
          <Titulo extra={cats.size ? `${plur(cats.size, 'elegida', 'elegidas')}` : ''}>Categorías</Titulo>
          {!form.sucursal_codigo ? <div style={{ fontSize: 13, color: C.slate }}>Primero elige la bodega.</div> : !prods ? <div style={{ fontSize: 13, color: C.slate }}>⏳ Leyendo los productos de la bodega...</div>
            : !resumen.length ? <Aviso>Esta bodega no tiene productos. Carga primero el stock de BSALE.</Aviso> : (<>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {resumen.map(r => <Ficha key={r.cat} activa={cats.has(r.cat)} tenue={!r.conStock} titulo={r.conStock ? `${r.conStock} de ${r.n} productos con stock` : 'Sin stock en la bodega'} onClick={() => setCats(p => alternar(p, r.cat))}>{r.cat}{!r.conStock ? ' · sin stock en la bodega' : ''}</Ficha>)}
              </div>
              {segundas.length > 1 && <div style={{ marginTop: 8 }}><Boton chico lleno={false} color={C.morado} onClick={() => setCats(new Set(segundas.map(s => s.cat)))}>Elegir toda la segunda selección ({segundas.length})</Boton></div>}
              {hermanas.map(h => <Aviso key={h.cat} style={{ marginTop: 8 }}>{h.cat} y {h.hermana} son la misma categoría escrita de dos maneras en BSALE. <button type="button" onClick={() => setCats(p => new Set([...p, h.hermana]))} style={{ border: 'none', background: 'none', color: C.azul, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', fontSize: 'inherit', textDecoration: 'underline', padding: 0 }}>Agregar {h.hermana}</button></Aviso>)}
              {fuera.length > 0 && <Aviso style={{ marginTop: 8 }}>{fuera.join(', ')}: no está entre los productos de esta bodega y no se contará.</Aviso>}
            </>)}
        </div>
      )}

      {ciclico && cats.size > 0 && prods && (
        <div style={S.card}>
          <Titulo>Qué se cuenta</Titulo>
          <div style={grid2}>
            <Opcion activa={!parcial} onClick={() => setParcial(false)} titulo="La categoría completa" detalle="Al cerrar, la categoría queda marcada como contada." />
            <Opcion activa={parcial} onClick={() => setParcial(true)} titulo="Solo una parte" detalle="Su exactitud se informa aparte y no marca la categoría como contada." />
          </div>
          {parcial && (<>
            <div style={{ ...grid2, gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', marginTop: 10 }}>{MODOS.map(m => <Opcion key={m.k} activa={modo === m.k} onClick={() => setModo(m.k)} titulo={m.l} detalle={m.d} />)}</div>
            {grupos.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10, maxHeight: 280, overflowY: 'auto' }}>
              {grupos.map(g => <Ficha key={g.k || '—'} activa={elegidos.has(g.k)} tenue={!g.conStock} titulo={`${g.conStock} con stock`} onClick={() => setElegidos(p => alternar(p, g.k))}>{g.l} · {g.n}</Ficha>)}</div>}
            {modo === 'PRODUCTOS' && <div style={{ marginTop: 10 }}>
              <input style={{ ...S.input, width: '100%', fontSize: 14 }} placeholder="Buscar por nombre o SKU" value={busca} onChange={e => setBusca(e.target.value)} />
              <div style={{ maxHeight: 300, overflowY: 'auto', border: `1px solid ${C.line}`, borderRadius: 10, marginTop: 6 }}>
                {lista.map(p => <label key={p.sku} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '9px 12px', borderBottom: `1px solid ${C.suave}`, cursor: 'pointer', fontSize: 12.5 }}>
                  <input type="checkbox" checked={elegidos.has(p.sku)} onChange={() => setElegidos(x => alternar(x, p.sku))} /><span style={{ flex: 1 }}><strong>{p.producto}</strong> <span style={{ color: C.slate }}>{p.sku}</span></span>{!(Number(p.stock_actual) > 0) && <span style={S.chip(C.gris)}>en 0</span>}</label>)}
                {!lista.length && <div style={{ padding: 12, fontSize: 12.5, color: C.slate }}>Sin resultados.</div>}
              </div></div>}
            {modo === 'AZAR' && <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', marginTop: 10, fontSize: 13 }}>
              <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>Cantidad de productos <input aria-label="Cantidad de productos" style={{ ...S.input, width: 80, textAlign: 'right', fontSize: 14 }} inputMode="numeric" value={cuantos} onChange={e => setCuantos(e.target.value.replace(/\D/g, ''))} /></label>
              <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}><input type="checkbox" checked={soloConStock} onChange={e => setSoloConStock(e.target.checked)} />Solo productos con stock ({fN(base.filter(p => Number(p.stock_actual) > 0).length)} de {fN(base.length)})</label></div>}
          </>)}
          <div style={{ marginTop: 10, fontSize: 13, fontWeight: 700, color: total ? C.verde : C.ambar }}>{total ? `Se contarán ${plur(total, 'producto', 'productos')}.` : parcial ? 'Elige al menos un producto.' : 'No hay productos para contar con esta selección.'}</div>
        </div>
      )}

      <div style={S.card}>
        <Titulo extra="se puede cambiar por planilla antes de digitarla">Cómo se registra</Titulo>
        <div style={grid2}>
          <Opcion activa={form.forma_registro === FORMA_AB} onClick={() => set('forma_registro', FORMA_AB)} titulo="Planilla A y B" detalle="Se digitan las dos planillas de la pareja y el ERP las compara por línea." />
          <Opcion activa={form.forma_registro === FORMA_FINAL} onClick={() => set('forma_registro', FORMA_FINAL)} titulo="Solo cantidad final" detalle="La pareja cruza sus planillas en papel y se digita una cantidad por línea." />
        </div>
        {ciclico && !parcial && <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 12, cursor: 'pointer', fontSize: 12.5, lineHeight: 1.5 }}><input type="checkbox" checked={!form.incluir_sin_stock} onChange={e => set('incluir_sin_stock', !e.target.checked)} style={{ marginTop: 3 }} /><span>Dejar fuera los productos con stock 0. <span style={{ color: C.slate }}>Por norma se incluyen: es frecuente encontrar uno que figuraba en quiebre.</span></span></label>}
        <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, marginTop: 12 }}>Notas <span style={{ fontWeight: 400, color: C.slate }}>(opcional)</span><textarea style={{ ...S.input, width: '100%', minHeight: 60, marginTop: 4, resize: 'vertical' }} value={form.notas} onChange={e => set('notas', e.target.value)} /></label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 10, cursor: 'pointer', fontSize: 12.5, lineHeight: 1.5 }}><input type="checkbox" checked={form.es_prueba} onChange={e => set('es_prueba', e.target.checked)} style={{ marginTop: 3 }} /><span><strong style={{ color: form.es_prueba ? C.ambar : C.ink }}>Es una prueba.</strong> <span style={{ color: C.slate }}>No cuenta en los indicadores ni toca el stock.</span></span></label>
      </div>

      <Aviso style={{ marginBottom: 12 }}>{msg}</Aviso>
      <Boton grande dis={!listo || ocupado} onClick={crear} style={{ width: '100%' }}>{ocupado ? 'Creando...' : 'Crear inventario'}</Boton>
    </div>
  )
}
