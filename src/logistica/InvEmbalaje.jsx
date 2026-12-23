// ═══════════════════════════════════════════════════════════════════
// InvEmbalaje.jsx — Unidades por caja y por pallet de cada producto (F11)
// Outlet de Puertas · Módulo Logística
// Configuración → Reglas de inventario. Se edita uno por uno o con un Excel. Lo
// usan la planilla impresa y la digitación para ver si una cantidad cuadra con
// cajas o pallets cerrados.
// ═══════════════════════════════════════════════════════════════════
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { claveSku, leerEmbalaje, pos } from './invEmbalaje.js'
import { seInventaria } from './invPlanillas.js'
import { hoyCL } from './invFecha.js'
import { C, S, Boton, Aviso, plur, norm, cargarXlsx, descargarExcel, useAngosto } from './invUi.jsx'

let cache = null
/** Map sku → {caja, pallet}. Se lee una vez por sesión; `recargar` después de editar. */
export function useEmbalaje() {
  const [st, setSt] = useState(cache || { mapa: new Map(), hay: null })
  const recargar = useCallback(async () => {
    try {
      const d = await traerTodas(() => supabase.from('inv_embalaje').select('sku,u_caja,u_pallet,actualizado_por,actualizado_at'), ['sku'])
      cache = { mapa: new Map(d.map(x => [claveSku(x.sku), { caja: pos(x.u_caja), pallet: pos(x.u_pallet), por: x.actualizado_por, at: x.actualizado_at }])), hay: true }
    } catch { cache = { mapa: new Map(), hay: false } }
    setSt(cache)
  }, [])
  useEffect(() => { if (!cache) recargar() }, [recargar])
  return { ...st, recargar }
}

const VER = 60

export default function InvEmbalaje({ cu, puedeEditar = false }) {
  const { mapa, hay, recargar } = useEmbalaje()
  const chico = useAngosto()
  const [prods, setProds] = useState(null)
  const [abierto, setAbierto] = useState(false)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [faltan, setFaltan] = useState(false)
  const [ed, setEd] = useState({})                  // sku → {caja, pallet} mientras se escribe
  const [carga, setCarga] = useState(null)          // resultado del Excel por confirmar
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)

  useEffect(() => {
    if (!abierto || prods) return
    traerTodas(() => supabase.from('inv_sku_meta').select('sku,producto,tipo_producto').eq('activo', true), ['sku'])
      .then(d => setProds(d.filter(p => p.sku && seInventaria(p)).sort((a, b) => String(a.tipo_producto).localeCompare(String(b.tipo_producto), 'es') || String(a.producto).localeCompare(String(b.producto), 'es', { numeric: true }))))
      .catch(e => { setProds([]); setMsg('❌ ' + e.message) })
  }, [abierto, prods])

  const cats = useMemo(() => [...new Set((prods || []).map(p => p.tipo_producto).filter(Boolean))], [prods])
  const vis = useMemo(() => { const t = norm(q).split(/\s+/).filter(Boolean); return (prods || []).filter(p => (!cat || p.tipo_producto === cat) && (!faltan || !mapa.has(claveSku(p.sku))) && t.every(x => norm(p.producto + ' ' + p.sku).includes(x))) }, [prods, q, cat, faltan, mapa])
  const guardarFilas = async filas => {
    const at = new Date().toISOString(), con = filas.filter(f => f.u_caja || f.u_pallet).map(f => ({ ...f, actualizado_por: cu?.nombre || null, actualizado_at: at })), sin = filas.filter(f => !f.u_caja && !f.u_pallet).map(f => f.sku)
    for (let i = 0; i < con.length; i += 500) { const { error } = await supabase.from('inv_embalaje').upsert(con.slice(i, i + 500), { onConflict: 'sku' }); if (error) throw error }
    if (sin.length) { const { error } = await supabase.from('inv_embalaje').delete().in('sku', sin); if (error) throw error }
    await recargar()
  }
  // Guarda al salir de la fila, solo si cambió
  const guardarUno = async p => {
    const sku = claveSku(p.sku), e = ed[sku]; if (!e) return
    const r = leerEmbalaje([['SKU', 'Caja', 'Pallet'], [sku, e.caja, e.pallet]])
    if (r.errores.length) return setMsg('❌ ' + r.errores[0].replace(/^Fila \d+, /, ''))
    const v = r.validas[0] || { sku, u_caja: null, u_pallet: null }, a = mapa.get(sku)
    if ((a?.caja || null) === v.u_caja && (a?.pallet || null) === v.u_pallet) return setEd(x => { const n = { ...x }; delete n[sku]; return n })
    try { await guardarFilas([v]); setEd(x => { const n = { ...x }; delete n[sku]; return n }); setMsg(`✅ Guardado: ${p.producto}.`) } catch (e2) { setMsg('❌ ' + e2.message) }
  }
  const leerArchivo = async ev => {
    const f = ev.target.files?.[0]; ev.target.value = ''; if (!f) return
    setOcupado(true); setMsg(''); setCarga(null)
    try {
      const XLSX = await cargarXlsx(), wb = XLSX.read(await f.arrayBuffer()), skus = new Set(prods.map(p => claveSku(p.sku)))
      const r = leerEmbalaje(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }), s => skus.has(s))
      setCarga({ ...r, archivo: f.name })
    } catch (e) { setMsg('❌ No se pudo leer el archivo: ' + e.message) } finally { setOcupado(false) }
  }
  const confirmar = async () => { setOcupado(true); try { await guardarFilas(carga.validas); setMsg(`✅ ${plur(carga.validas.length, 'producto guardado', 'productos guardados')}.`); setCarga(null) } catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) } }
  const bajar = () => descargarExcel(`Embalaje_productos_${hoyCL()}.xlsx`, [{ nombre: 'Embalaje', anchos: [18, 60, 28, 18, 18], filas: [['SKU', 'Producto', 'Categoría', 'Unidades por caja', 'Unidades por pallet'], ...vis.map(p => { const e = mapa.get(claveSku(p.sku)); return [p.sku, p.producto, p.tipo_producto, e?.caja || '', e?.pallet || ''] })] }])

  return (
    <div style={{ ...S.card, padding: 16 }}>
      <button type="button" onClick={() => setAbierto(x => !x)} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%' }}>
        <div style={{ fontSize: 14.5, fontWeight: 800, color: C.navy }}>{abierto ? '▾' : '▸'} Unidades por caja y por pallet {mapa.size ? `· ${plur(mapa.size, 'producto', 'productos')} con datos` : ''}</div>
        <div style={{ fontSize: 12.5, color: C.slate, lineHeight: 1.55 }}>Salen en la planilla impresa y al digitar, para notar una cantidad que no cuadra con cajas o pallets cerrados.</div>
      </button>
      {abierto && hay === false && <Aviso style={{ marginTop: 10 }}>Falta aplicar la actualización de la base de datos del paquete 3. Hasta entonces no se puede guardar.</Aviso>}
      {abierto && (prods === null ? <div style={{ fontSize: 13, color: C.slate, marginTop: 10 }}>⏳ Leyendo productos...</div> : <>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '12px 0' }}>
          <input style={{ ...S.input, flex: '1 1 200px' }} placeholder="Buscar por nombre o SKU" value={q} onChange={e => setQ(e.target.value)} />
          <select style={S.input} aria-label="Categoría" value={cat} onChange={e => setCat(e.target.value)}><option value="">Todas las categorías</option>{cats.map(c => <option key={c}>{c}</option>)}</select>
          <label style={{ fontSize: 12.5, display: 'inline-flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={faltan} onChange={e => setFaltan(e.target.checked)} />Solo sin datos</label>
          <Boton chico lleno={false} color={C.verde} dis={!vis.length} onClick={bajar}>Descargar Excel</Boton>
          {puedeEditar && <label style={{ padding: '5px 10px', borderRadius: 8, border: `1.5px solid ${C.azul}`, color: C.azul, fontSize: 11.5, fontWeight: 700, cursor: 'pointer', opacity: hay === false || ocupado ? 0.5 : 1 }}>Subir Excel<input type="file" accept=".xlsx,.xls" disabled={hay === false || ocupado} style={{ display: 'none' }} onChange={leerArchivo} /></label>}
        </div>
        <Aviso style={{ marginBottom: 10 }}>{msg}</Aviso>
        {carga && <div style={{ border: `2px solid ${C.azul}50`, borderRadius: 10, padding: 12, marginBottom: 10, fontSize: 12.5, lineHeight: 1.6 }}>
          <strong>{carga.archivo}</strong>: {plur(carga.validas.length, 'producto listo', 'productos listos')} para guardar.
          {carga.ajenas.length > 0 && <div style={{ color: C.ambar }}>{plur(carga.ajenas.length, 'SKU no está en el maestro y se omite', 'SKU no están en el maestro y se omiten')}: {carga.ajenas.slice(0, 8).join(', ')}{carga.ajenas.length > 8 ? '…' : ''}</div>}
          {carga.errores.slice(0, 6).map(e => <div key={e} style={{ color: C.rojo }}>{e}</div>)}{carga.errores.length > 6 && <div style={{ color: C.rojo }}>… y {carga.errores.length - 6} más.</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}><Boton chico dis={ocupado || !carga.validas.length} onClick={confirmar}>Guardar</Boton><Boton chico lleno={false} color={C.slate} onClick={() => setCarga(null)}>Cancelar</Boton></div>
        </div>}
        {vis.slice(0, VER).map(p => { const sku = claveSku(p.sku), a = mapa.get(sku), e = ed[sku] || { caja: a?.caja || '', pallet: a?.pallet || '' }; const campo = (k, l) => <label style={{ fontSize: 11, color: C.slate, display: 'inline-flex', gap: 5, alignItems: 'center' }}>{l}<input inputMode="decimal" aria-label={`${p.producto}: ${l}`} disabled={!puedeEditar || hay === false} style={{ ...S.input, width: 76, textAlign: 'right', padding: '5px 8px' }} value={e[k]} onChange={x => setEd(v => ({ ...v, [sku]: { ...e, [k]: x.target.value } }))} onBlur={() => guardarUno(p)} onKeyDown={x => { if (x.key === 'Enter') x.currentTarget.blur() }} /></label>
          return <div key={sku} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '6px 0', borderTop: `1px solid ${C.suave}`, fontSize: 12.5 }}><span style={{ flex: chico ? '1 1 100%' : '1 1 280px' }}><strong>{p.producto}</strong> <span style={{ color: C.slate }}>{p.sku}</span></span>{campo('caja', 'Caja')}{campo('pallet', 'Pallet')}</div> })}
        <div style={{ fontSize: 12, color: C.slate, marginTop: 8 }}>{vis.length > VER ? `Se muestran ${VER} de ${plur(vis.length, 'producto', 'productos')}: usa el buscador o la categoría.` : plur(vis.length, 'producto', 'productos')}</div>
      </>)}
    </div>
  )
}
