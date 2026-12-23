// ═══════════════════════════════════════════════════════════════════
// InvCoberturaValor.jsx — Cobertura por valor en el período (F13)
// Outlet de Puertas · Módulo Logística
// Análisis de inventario › Profundizar › Cobertura.
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { coberturaValor, skusContados } from './invCobertura.js'
import { seInventaria } from './invPlanillas.js'
import { C, S, fP } from './invUi.jsx'

const p1 = v => `${v.toLocaleString('es-CL', { maximumFractionDigits: 1 })} %`

export default function InvCoberturaValor({ detalles = [], cabIdx = {}, bodegas = null, nombreSuc = x => x, verMontos = false, periodo = 'el período' }) {
  const [prods, setProds] = useState(null)
  const [err, setErr] = useState('')
  const clave = (bodegas || []).join()
  useEffect(() => {
    let v = true; setProds(null)
    traerTodas(() => { const q = supabase.from('log_productos').select('sku,sucursal_codigo,tipo_producto,stock_actual,precio_costo').eq('activo', true).gt('stock_actual', 0); return clave ? q.in('sucursal_codigo', clave.split(',')) : q }, ['sucursal_codigo', 'sku'])
      .then(d => { if (v) setProds(d.filter(seInventaria)) }, e => { if (v) { setErr(e.message); setProds([]) } })
    return () => { v = false }
  }, [clave])
  const filas = useMemo(() => coberturaValor(prods || [], skusContados(detalles, d => cabIdx[d.inventario_id]?.sucursal_codigo)).filter(f => nombreSuc(f.suc) !== f.suc), [prods, detalles, cabIdx, nombreSuc])
  return (
    <div style={{ ...S.card, padding: 0, overflow: 'hidden', marginBottom: 18 }}>
      <div style={{ padding: '11px 14px', borderBottom: `1px solid ${C.line}` }}><strong style={{ fontSize: 13.5, color: C.navy }}>Cobertura por valor</strong><div style={{ fontSize: 12, color: C.slate }}>Parte del valor del stock de hoy que se contó en: {periodo}. Suma generales, cíclicos completos y parciales.</div></div>
      {err ? <div style={{ padding: 14, fontSize: 12.5, color: C.rojo }}>{err}</div> : prods === null ? <div style={{ padding: 14, fontSize: 12.5, color: C.slate }}>⏳ Leyendo el stock...</div> : filas.map(f => (
        <div key={f.suc} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', padding: '9px 14px', borderBottom: `1px solid ${C.suave}`, fontSize: 12.5 }}>
          <strong style={{ width: 150 }}>{nombreSuc(f.suc)}</strong>
          <span style={{ width: 120, height: 9, borderRadius: 5, background: C.suave, overflow: 'hidden' }}><span style={{ display: 'block', height: '100%', width: `${Math.min(100, f.pct)}%`, background: C.navy }} /></span>
          <strong style={{ width: 58, textAlign: 'right' }}>{p1(f.pct)}</strong>
          {verMontos && <span style={{ color: C.slate, width: 200 }}>{fP(f.cubierto)} de {fP(f.valor)}</span>}
          <span style={{ flex: '1 1 260px', color: C.slate }}>{f.faltan.length ? `Falta: ${f.faltan.slice(0, 4).map(c => `${c.cat} ${p1(c.pct)}`).join(' · ')}${f.faltan.length > 4 ? ` · y ${f.faltan.length - 4} más` : ''}` : 'Todo contado'}</span>
        </div>
      ))}
      {prods && !err && !filas.length && <div style={{ padding: 14, fontSize: 12.5, color: C.slate }}>No hay stock valorizado en estas bodegas.</div>}
    </div>
  )
}
