// ═══════════════════════════════════════════════════════════════════
// InvSeguimiento.jsx — Diferencias sin explicación (F10)
// Outlet de Puertas · Módulo Logística
// Las líneas que el jefe informó «Sin explicación» quedan aquí hasta que alguien
// encuentra la causa: con responsable, nota y los movimientos del producto para
// buscarla. El estado se guarda en el documento (toma.seguimiento).
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { guardarToma } from './invDatos.js'
import { leerToma, diferenciaDe, costoDe } from './invPlanillas.js'
import { SIN_EXPLICACION, CAUSAS } from './invInforme.js'
import { fechaInventario } from './invEri.js'
import { movimientosSku } from './invMovimientos.js'
import { fechaCL } from './invFecha.js'
import { C, S, Boton, Aviso, plur, fN, fP, fPs, fU, fHora, norm, descargarExcel } from './invUi.jsx'

function Movimientos({ sku, sucursal }) {
  const [ls, setLs] = useState(null)
  useEffect(() => { let v = true; movimientosSku({ sku, sucursal }).then(x => { if (v) setLs(x) }); return () => { v = false } }, [sku, sucursal])
  if (!ls) return <div style={{ fontSize: 12.5, color: C.slate, padding: '8px 0' }}>⏳ Buscando movimientos...</div>
  if (!ls.length) return <div style={{ fontSize: 12.5, color: C.slate, padding: '8px 0' }}>Sin movimientos registrados en los últimos 60 días.</div>
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, background: '#fff', maxHeight: 280, overflowY: 'auto' }}>
      {ls.map((m, i) => (
        <div key={i} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', padding: '7px 12px', borderBottom: `1px solid ${C.suave}`, fontSize: 12.5 }}>
          <span style={{ width: 82, color: C.slate }}>{fechaCL(m.fecha)}</span><span style={{ flex: '1 1 150px', fontWeight: 600 }}>{m.tipo}</span>
          <strong style={{ width: 64, textAlign: 'right', color: m.cantidad < 0 ? C.rojo : m.cantidad > 0 ? C.azul : C.slate }}>{fU(m.cantidad)}</strong>
          <span style={{ flex: '2 1 200px', color: C.slate }}>{[m.doc, m.nota].filter(Boolean).join(' · ')}</span>
        </div>
      ))}
    </div>
  )
}

export default function InvSeguimiento({ inventarios = [], cu, puedeOp = false, onAbrir, onRefresh }) {
  const [lineas, setLineas] = useState(null)
  const [tomas, setTomas] = useState({})                 // inventario → toma guardada en esta pantalla
  const [ver, setVer] = useState('abiertas')
  const [bodega, setBodega] = useState('')
  const [q, setQ] = useState('')
  const [abierta, setAbierta] = useState(null)
  const [f, setF] = useState({ resp: '', nota: '', causa: '' })
  const [msg, setMsg] = useState('')

  const docs = useMemo(() => inventarios.filter(i => i.estado === 'CERRADO' && !i.es_prueba && leerToma(i.toma).informe?.causas), [inventarios])
  const porId = useMemo(() => Object.fromEntries(docs.map(d => [d.id, d])), [docs])
  const pedir = useMemo(() => docs.flatMap(i => Object.entries(leerToma(i.toma).informe.causas).filter(([id, c]) => c?.causa === SIN_EXPLICACION || leerToma(i.toma).seguimiento?.[id]).map(([id]) => id)), [docs])
  const clave = pedir.join(',')
  useEffect(() => {
    let v = true
    ;(async () => {
      const out = []
      for (let i = 0; i < pedir.length; i += 100) {
        const { data } = await supabase.from('log_inv_detalles').select('id,inventario_id,sku,producto,tipo_producto,stock_sistema,stock_fisico,costo_unitario,precio_costo_ref').in('id', pedir.slice(i, i + 100))
        out.push(...(data || []))
      }
      if (v) setLineas(out)
    })()
    return () => { v = false }
  }, [clave]) // eslint-disable-line react-hooks/exhaustive-deps

  const filas = (lineas || []).filter(d => porId[d.inventario_id]).map(d => {
    const inv = porId[d.inventario_id], t = leerToma(tomas[inv.id] || inv.toma), s = t.seguimiento?.[d.id] || {}
    return { d, inv, dif: diferenciaDe(d), monto: Math.round(diferenciaDe(d) * costoDe(d)), revisado: t.informe?.causas?.[d.id]?.detalle || '', resp: s.resp || t.informe?.enviado_por || inv.cerrado_por || '', s, cerrada: s.estado === 'RESUELTA' }
  }).filter(x => (ver === 'todas' || (ver === 'resueltas') === x.cerrada) && (!bodega || x.inv.sucursal_codigo === bodega) && (!q.trim() || norm(`${x.d.producto} ${x.d.sku} ${x.inv.id}`).includes(norm(q.trim()))))
    .sort((a, b) => Math.abs(b.monto) - Math.abs(a.monto))
  const bodegas = [...new Map(docs.map(i => [i.sucursal_codigo, i.sucursal_nombre || i.sucursal_codigo])).entries()]
  const total = filas.reduce((s, x) => s + Math.abs(x.monto), 0)

  const guardar = async (x, estado) => {
    try {
      const at = new Date().toISOString()
      const t = await guardarToma(x.inv.id, y => { y.seguimiento = { ...(y.seguimiento || {}), [x.d.id]: { resp: f.resp.trim(), nota: f.nota.trim(), causa: f.causa, estado, por: cu.nombre, at } } })
      setTomas(p => ({ ...p, [x.inv.id]: t })); setMsg(estado === 'RESUELTA' ? '✅ Quedó resuelta.' : '✅ Guardado.'); if (estado === 'RESUELTA') setAbierta(null); if (onRefresh) onRefresh()
    } catch (e) { setMsg('❌ ' + e.message) }
  }
  const bajar = () => descargarExcel('Seguimiento_diferencias.xlsx', [{ nombre: 'Seguimiento', anchos: [12, 24, 16, 18, 48, 11, 13, 30, 24, 12, 40], filas: [['Fecha', 'Documento', 'Bodega', 'SKU', 'Producto', 'Diferencia', 'Monto $', 'Qué se revisó', 'Responsable', 'Estado', 'Nota'],
    ...filas.map(x => [fechaCL(fechaInventario(x.inv)), x.inv.id, x.inv.sucursal_nombre || '', x.d.sku, x.d.producto, x.dif, x.monto, x.revisado, x.resp, x.cerrada ? `Resuelta${x.s.causa ? ': ' + x.s.causa : ''}` : 'Abierta', x.s.nota || ''])] }])

  return (
    <div>
      <div style={{ ...S.card, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: '1 1 260px' }}><strong style={{ fontSize: 15, color: C.navy }}>Diferencias sin explicación</strong><div style={{ fontSize: 12.5, color: C.slate }}>{lineas === null ? 'Leyendo...' : `${plur(filas.length, 'línea', 'líneas')}, ${fP(total)} en diferencias. Las más grandes primero.`}</div></div>
        <input style={{ ...S.input, flex: '1 1 180px' }} placeholder="Buscar producto o documento" value={q} onChange={e => setQ(e.target.value)} />
        <select style={S.input} aria-label="Bodega" value={bodega} onChange={e => setBodega(e.target.value)}><option value="">Todas las bodegas</option>{bodegas.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select style={S.input} aria-label="Estado" value={ver} onChange={e => setVer(e.target.value)}><option value="abiertas">Abiertas</option><option value="resueltas">Resueltas</option><option value="todas">Todas</option></select>
        <Boton chico lleno={false} color={C.verde} dis={!filas.length} onClick={bajar}>Descargar Excel</Boton>
      </div>
      <Aviso style={{ marginBottom: 12 }}>{msg}</Aviso>
      {lineas !== null && !filas.length && <div style={{ ...S.card, textAlign: 'center', padding: 28, color: C.slate, fontSize: 13.5 }}>{ver === 'abiertas' ? 'No hay diferencias sin explicación pendientes.' : 'Sin resultados.'}</div>}
      {filas.map(x => { const es = abierta === x.d.id
        return (
          <div key={x.d.id} style={{ ...S.card, padding: 0, overflow: 'hidden', borderColor: es ? C.azul : C.line }}>
            <button type="button" onClick={() => { setMsg(''); setAbierta(es ? null : x.d.id); setF({ resp: x.resp, nota: x.s.nota || '', causa: x.s.causa || '' }) }} style={{ width: '100%', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', textAlign: 'left', border: 'none', background: '#fff', padding: '11px 14px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5 }}>
              <span style={{ flex: '2 1 240px' }}><strong style={{ fontSize: 13 }}>{x.d.producto}</strong><span style={{ display: 'block', color: C.slate }}>{x.d.sku}</span></span>
              <span style={{ flex: '1 1 190px', color: C.slate }}>{x.inv.sucursal_nombre} · {fechaCL(fechaInventario(x.inv))}<span style={{ display: 'block' }}>{x.inv.id}</span></span>
              <strong style={{ width: 130, textAlign: 'right', color: x.dif < 0 ? C.rojo : C.azul }}>{fU(x.dif)} u<span style={{ display: 'block' }}>{fPs(x.monto)}</span></strong>
              <span style={S.chip(x.cerrada ? C.verde : C.ambar)}>{x.cerrada ? 'Resuelta' : 'Abierta'}</span>
            </button>
            {es && (
              <div style={{ padding: '12px 14px', borderTop: `1px solid ${C.line}`, background: '#FAFBFC' }}>
                <div style={{ fontSize: 12.5, marginBottom: 8 }}>{x.revisado ? <><strong>Lo que se revisó:</strong> {x.revisado}. </> : null}Sistema {fN(x.d.stock_sistema)}, contado {fN(x.d.stock_fisico)}.{x.s.at && <span style={{ color: C.slate }}> Última nota de {x.s.por}, {fHora(x.s.at)}.</span>} {onAbrir && <Boton chico lleno={false} onClick={() => onAbrir(x.inv.id)}>Abrir el inventario</Boton>}</div>
                {puedeOp && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                  <input style={{ ...S.input, flex: '1 1 170px' }} placeholder="Responsable" value={f.resp} onChange={e => setF(p => ({ ...p, resp: e.target.value }))} />
                  <input style={{ ...S.input, flex: '3 1 260px' }} placeholder="Qué se encontró" value={f.nota} onChange={e => setF(p => ({ ...p, nota: e.target.value }))} />
                  <select style={{ ...S.input, flex: '0 1 220px' }} aria-label="Causa encontrada" value={f.causa} onChange={e => setF(p => ({ ...p, causa: e.target.value }))}><option value="">Causa encontrada</option>{CAUSAS.filter(c => c !== SIN_EXPLICACION).map(c => <option key={c}>{c}</option>)}</select>
                  <Boton chico lleno={false} onClick={() => guardar(x, x.cerrada ? 'RESUELTA' : 'ABIERTA')}>Guardar</Boton>
                  {x.cerrada ? <Boton chico lleno={false} color={C.ambar} onClick={() => guardar(x, 'ABIERTA')}>Volver a abrir</Boton> : <Boton chico color={C.verde} dis={!f.causa || f.nota.trim().length < 5} onClick={() => guardar(x, 'RESUELTA')}>Resuelta</Boton>}
                </div>}
                <div style={{ ...S.eti, textTransform: 'none', fontSize: 12.5 }}>Movimientos del producto en la bodega, últimos 60 días</div>
                <Movimientos sku={x.d.sku} sucursal={x.inv.sucursal_codigo} />
              </div>
            )}
          </div>) })}
    </div>
  )
}
