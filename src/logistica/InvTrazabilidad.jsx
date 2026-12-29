// ═══════════════════════════════════════════════════════════════════
// InvTrazabilidad.jsx — Reabrir un cerrado y ver los cambios de cantidad (F9)
// Outlet de Puertas · Módulo Logística
//
// Cerrado, nadie edita cantidades. Solo el Director de Operaciones lo reabre,
// con motivo, y vuelve a Conciliación. Con el ajuste ya registrado en BSALE no se
// reabre: se pide una auditoría de los productos y se ajusta solo la diferencia.
// Todo cambio de la cantidad final después del conteo lo guarda la base, con el
// valor anterior, el nuevo, quién y cuándo (tabla log_inv_cambios_cantidad).
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { enLotes } from './invTomaNativa.js'
import { guardarToma } from './invDatos.js'
import { conDiferencia } from './invPlanillas.js'
import { entradaHistorial } from './invFecha.js'
import { useDirectorInv, puedeSobreCerrado, tieneRespaldoBsale, MIN_MOTIVO } from './InvAnular.jsx'
import { C, S, Boton, Aviso, plur, fN, fHora } from './invUi.jsx'

/** Deja el documento en Conciliación y devuelve el stock del ERP a la foto, donde nadie lo tocó después. */
export async function reabrirInventario({ inv, cu, motivo, detalles = [] }) {
  const m = String(motivo || '').trim()
  if (inv?.estado !== 'CERRADO' || inv.es_historico) throw new Error('Solo se reabre un inventario cerrado que se contó en el ERP.')
  if (tieneRespaldoBsale(inv)) throw new Error('El ajuste ya está registrado en BSALE. Pide una auditoría de los productos: se ajusta solo la diferencia.')
  if (m.length < MIN_MOTIVO) throw new Error(`Escribe el motivo (al menos ${MIN_MOTIVO} caracteres).`)
  const campos = { estado: 'CONCILIACION', fecha_cierre: null, cerrado_por: null, fecha_ejecucion_real: null, ajustes_aplicados: 0, pendiente_sync_bsale: false, validado_por_director: null, fecha_validacion_dir: null,
    historial_estados: [...(inv.historial_estados || []), entradaHistorial('CONCILIACION', cu.nombre, { tipo: 'REAPERTURA', motivo: m })] }
  const { data, error } = await supabase.from('log_inv_cabeceras').update(campos).eq('id', inv.id).eq('estado', 'CERRADO').select('*')
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error('Otra persona cambió el estado. Vuelve a abrir el inventario.')
  if (!inv.es_prueba) await enLotes(detalles.filter(conDiferencia), d => supabase.from('log_productos').update({ stock_actual: d.stock_sistema, pendiente_sync_bsale: false })
    .eq('sku', d.sku).eq('sucursal_codigo', inv.sucursal_codigo).eq('inventario_origen', inv.id).eq('stock_actual', d.stock_fisico))
  // El cierre anterior queda guardado; la revisión y la autorización se piden de nuevo
  const toma = await guardarToma(inv.id, t => {
    t.cierresAnteriores = [...(t.cierresAnteriores || []), { ...(t.cierre || {}), revision: t.revision || null, autorizacion: t.autorizacion || null, reabierto: { por: cu.nombre, at: new Date().toISOString(), motivo: m } }]
    delete t.cierre; delete t.revision; delete t.autorizacion; delete t.pideAutorizacion
    if (t.informe) { delete t.informe.enviado_at; delete t.informe.enviado_por }
  })
  return { ...data[0], toma }
}

export function InvReabrir({ inv, cu, detalles, onReabierto }) {
  const dirId = useDirectorInv()
  const [abierto, setAbierto] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  if (inv.estado !== 'CERRADO' || inv.es_historico || !puedeSobreCerrado(cu, dirId)) return null
  if (tieneRespaldoBsale(inv)) return <div style={{ fontSize: 12, color: C.slate, marginBottom: 12 }}>No se puede reabrir porque el ajuste ya está en BSALE. Si hay que corregir algo, pide una auditoría de esos productos.</div>
  const reabrir = async () => { setOcupado(true); setMsg(''); try { onReabierto(await reabrirInventario({ inv, cu, motivo, detalles })) } catch (e) { setMsg('❌ ' + e.message); setOcupado(false) } }
  return abierto ? (
    <div style={{ ...S.card, border: `2px solid ${C.rojo}60` }}>
      <strong style={{ fontSize: 14, color: C.rojo }}>Reabrir el inventario</strong>
      <div style={{ fontSize: 12.5, lineHeight: 1.55, margin: '4px 0 8px' }}>Vuelve a Conciliación para corregir cantidades. El stock del ERP vuelve a la foto y, al cerrarlo de nuevo, se pide otra vez la autorización o la revisión que corresponda.</div>
      <textarea style={{ ...S.input, width: '100%', minHeight: 60 }} placeholder={`Motivo (al menos ${MIN_MOTIVO} caracteres). Queda en el historial.`} value={motivo} onChange={e => setMotivo(e.target.value)} />
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}><Boton color={C.rojo} dis={ocupado || motivo.trim().length < MIN_MOTIVO} onClick={reabrir}>{ocupado ? 'Reabriendo...' : 'Reabrir'}</Boton><Boton lleno={false} color={C.slate} onClick={() => setAbierto(false)}>Cancelar</Boton></div>
      <Aviso style={{ marginTop: 8 }}>{msg}</Aviso>
    </div>
  ) : <div style={{ marginBottom: 12 }}><Boton chico lleno={false} color={C.rojo} onClick={() => setAbierto(true)}>Reabrir para corregir</Boton></div>
}

const cant = v => (v === null || v === undefined ? 'sin cantidad' : fN(v))
/** Cambios de la cantidad final hechos después del conteo. No aparece si no hay. */
export function InvCambios({ inv, version = 0 }) {
  const [ls, setLs] = useState([])
  const [ver, setVer] = useState(false)
  useEffect(() => {
    let v = true
    supabase.from('log_inv_cambios_cantidad').select('id,sku,producto,antes,despues,estado,usuario,at').eq('inventario_id', inv.id).order('at', { ascending: false }).limit(500)
      .then(({ data }) => { if (v) setLs(data || []) }, () => {})
    return () => { v = false }
  }, [inv.id, inv.estado, version])
  if (!ls.length) return null
  return (
    <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
      <button type="button" onClick={() => setVer(x => !x)} style={{ width: '100%', textAlign: 'left', border: 'none', background: '#fff', padding: '11px 14px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 800, color: C.navy }}>{ver ? '▾' : '▸'} {plur(ls.length, 'cambio', 'cambios')} de cantidad después del conteo</button>
      {ver && ls.map(c => (
        <div key={c.id} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', padding: '8px 14px', borderTop: `1px solid ${C.suave}`, fontSize: 12.5 }}>
          <span style={{ flex: '2 1 240px' }}><strong>{c.producto}</strong> <span style={{ color: C.slate }}>{c.sku}</span></span>
          <span style={{ flex: '0 1 150px', fontWeight: 700 }}>{cant(c.antes)} → {cant(c.despues)}</span>
          <span style={{ flex: '1 1 200px', color: C.slate }}>{c.usuario || 'Sin usuario'} · {fHora(c.at)}</span>
        </div>
      ))}
    </div>
  )
}
