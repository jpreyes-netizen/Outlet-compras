// ═══════════════════════════════════════════════════════════════════
// InvReglasConfig.jsx — Reglas de inventario editables (C5 y F7)
// Outlet de Puertas · Módulo Logística
// Configuración → Reglas de inventario, solo administradores. Se guardan en
// config_sistema (log_inv_reglas). Un inventario cerrado conserva las suyas.
// ═══════════════════════════════════════════════════════════════════
import React, { useCallback, useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { CLAVE_REGLAS, REGLAS_BASE, leerReglas } from './invReglas.js'
import { leerCantidad } from './invPlanillas.js'
import { C, S, Boton, Aviso, fHora } from './invUi.jsx'
import InvEmbalaje from './InvEmbalaje.jsx'

/** Reglas vigentes. Mientras cargan, o si no hay guardadas, rigen las de base. */
export function useReglasInv() {
  const [st, setSt] = useState({ reglas: leerReglas(null), at: null })
  const recargar = useCallback(async () => {
    const { data } = await supabase.from('config_sistema').select('valor,updated_at').eq('clave', CLAVE_REGLAS).maybeSingle()
    setSt({ reglas: leerReglas(data?.valor), at: data?.valor ? data.updated_at : null })
  }, [])
  useEffect(() => { recargar().catch(() => {}) }, [recargar])
  return { ...st, recargar }
}

const texto = n => (n === '' || n === null || n === undefined ? '' : Number(n).toLocaleString('es-CL', { maximumFractionDigits: 2 }))

export default function InvReglasConfig({ cu, puedeEditar = false }) {
  const { reglas, at, recargar } = useReglasInv()
  const [f, setF] = useState(null)
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  useEffect(() => { setF({ revision: Object.fromEntries(Object.entries(reglas.revision).map(([k, v]) => [k, texto(v)])), previa: { general: reglas.previa.general, faltante: texto(reglas.previa.faltante), claseA: texto(reglas.previa.claseA) },
    tolerancias: Object.fromEntries(Object.entries(reglas.tolerancias).map(([k, v]) => [k, { uds: texto(v.uds), monto: texto(v.monto) }])), correos: reglas.avisos.correos.join(', ') }) }, [reglas])
  if (!f) return null
  const guardar = async (base = null) => {
    setOcupado(true)
    try {
      const n = v => { const x = leerCantidad(v); if (!Number.isFinite(x) || x < 0) throw new Error(`"${v}" no es un número válido.`); return x }
      const valor = base || { revision: Object.fromEntries(Object.entries(f.revision).map(([k, v]) => [k, n(v)])), previa: { general: f.previa.general, faltante: n(f.previa.faltante), claseA: n(f.previa.claseA) },
        tolerancias: Object.fromEntries(Object.entries(f.tolerancias).map(([k, v]) => [k, { uds: n(v.uds), monto: n(v.monto) }])), avisos: { correos: f.correos.split(/[,;\s]+/).filter(Boolean) } }
      const malos = (valor.avisos?.correos || []).filter(c => !/^\S+@\S+\.\S+$/.test(c))
      if (malos.length) throw new Error(`Correo no válido: ${malos.join(', ')}`)
      const { error } = await supabase.from('config_sistema').upsert({ clave: CLAVE_REGLAS, valor: JSON.stringify({ ...leerReglas(valor), por: cu?.nombre }), descripcion: 'Inventario: umbrales de revisión, autorización previa, tolerancias y avisos', updated_at: new Date().toISOString() }, { onConflict: 'clave' })
      if (error) throw new Error(error.message)
      await recargar(); setMsg('✅ Reglas guardadas. Las tolerancias rigen desde el próximo conteo; lo demás, para lo que se cierre desde ahora.')
    } catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }
  const campo = (l, v, set, suf = '', w = 110) => (
    <label style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '7px 0', borderTop: `1px solid ${C.suave}`, fontSize: 13 }}>
      <span style={{ flex: '1 1 280px' }}>{l}</span>
      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><input style={{ ...S.input, width: w, textAlign: 'right' }} inputMode="decimal" disabled={!puedeEditar} value={v} onChange={e => set(e.target.value)} /><span style={{ width: 80, color: C.slate, fontSize: 12.5 }}>{suf}</span></span>
    </label>
  )
  const rev = k => v => setF(p => ({ ...p, revision: { ...p.revision, [k]: v } }))
  const tit = (t, d) => <div style={{ marginBottom: 6 }}><div style={{ fontSize: 14.5, fontWeight: 800, color: C.navy }}>{t}</div><div style={{ fontSize: 12.5, color: C.slate, lineHeight: 1.55 }}>{d}</div></div>
  return (
    <div style={{ maxWidth: 820 }}>
      <div style={{ ...S.card, padding: 16 }}>{tit('Revisión después del cierre', 'El jefe cierra igual la misma noche. Con cualquiera de estas condiciones, el inventario queda en revisión del Director.')}
        {campo('Pérdida sobre lo contado (faltantes sin cruces confirmados)', f.revision.pctPerdida, rev('pctPerdida'), '%')}
        {campo('Productos con diferencia, sin contar los 0/0', f.revision.pctSkuError, rev('pctSkuError'), '%')}
        {campo('… y al menos esta cantidad de productos con diferencia', f.revision.minSkuError, rev('minSkuError'), 'productos')}
        {campo('Diferencia en un producto clase A', f.revision.claseA, rev('claseA'), '$')}
        {campo('Plazo para revisar', f.revision.plazoHabiles, rev('plazoHabiles'), 'días hábiles')}
      </div>
      <div style={{ ...S.card, padding: 16 }}>{tit('Autorización antes de cerrar', 'Solo para casos graves. La da un administrador que no contó, recontó ni digitó.')}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, padding: '7px 0', borderTop: `1px solid ${C.suave}` }}><input type="checkbox" disabled={!puedeEditar} checked={f.previa.general} onChange={e => setF(p => ({ ...p, previa: { ...p.previa, general: e.target.checked } }))} />Todo inventario general</label>
        {campo('Faltante sin cruces sobre', f.previa.faltante, v => setF(p => ({ ...p, previa: { ...p.previa, faltante: v } })), '$')}
        {campo('Diferencia en un producto clase A sobre', f.previa.claseA, v => setF(p => ({ ...p, previa: { ...p.previa, claseA: v } })), '$')}
      </div>
      <div style={{ ...S.card, padding: 16 }}>{tit('Tolerancia para el reconteo obligatorio', 'Se recuenta si la diferencia supera las unidades o el monto de su clase. El jefe puede pedir reconteo aunque no la supere.')}
        {Object.keys(f.tolerancias).map(k => <div key={k} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '7px 0', borderTop: `1px solid ${C.suave}`, fontSize: 13 }}>
          <strong style={{ width: 70 }}>Clase {k}</strong>
          {['uds', 'monto'].map(c => <span key={c} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>{c === 'monto' && '$'}<input aria-label={`Clase ${k}, ${c === 'uds' ? 'unidades' : 'monto'}`} style={{ ...S.input, width: 110, textAlign: 'right' }} inputMode="decimal" disabled={!puedeEditar} value={f.tolerancias[k][c]} onChange={e => setF(p => ({ ...p, tolerancias: { ...p.tolerancias, [k]: { ...p.tolerancias[k], [c]: e.target.value } } }))} />{c === 'uds' && 'unidades o'}</span>)}
        </div>)}
      </div>
      <div style={{ ...S.card, padding: 16 }}>{tit('Correos que reciben los avisos', 'Autorización para cerrar, inventario por revisar y respuesta del jefe. Separados por coma; en blanco, esos avisos quedan solo en el ERP. Un conteo abierto a las 21:00 o sin cerrar al día siguiente se avisa además al responsable y al Director de Operaciones.')}
        <input style={{ ...S.input, width: '100%' }} disabled={!puedeEditar} value={f.correos} placeholder="nombre@empresa.cl" onChange={e => setF(p => ({ ...p, correos: e.target.value }))} />
      </div>
      {puedeEditar ? <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><Boton dis={ocupado} onClick={() => guardar()}>Guardar reglas</Boton><Boton lleno={false} color={C.slate} dis={ocupado} onClick={() => guardar({ ...REGLAS_BASE, avisos: reglas.avisos })}>Volver a los valores iniciales</Boton></div>
        : <div style={{ fontSize: 12.5, color: C.slate }}>Solo un administrador de Logística las cambia.</div>}
      <Aviso style={{ marginTop: 10 }}>{msg}</Aviso>
      <div style={{ fontSize: 12, color: C.slate, margin: '10px 0 16px' }}>{at ? `Último cambio: ${fHora(at)}.` : 'Rigen los valores iniciales.'}</div>
      <InvEmbalaje cu={cu} puedeEditar={puedeEditar} />
    </div>
  )
}
