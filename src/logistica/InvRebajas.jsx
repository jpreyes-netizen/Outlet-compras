// ═══════════════════════════════════════════════════════════════════
// InvRebajas.jsx — Rebajas de stock antes de un conteo (F13)
// Outlet de Puertas · Módulo Logística
// Una baja hecha días antes de contar puede esconder un faltante: el conteo cuadra
// y la pérdida queda en la baja. Muestra las de los 15 días previos en esa bodega y
// esas categorías, con su respaldo. No incluye conversiones, cambios de código ni
// traslados, porque el producto sigue en la empresa. El análisis completo está en
// Análisis de inventario › Rebajas previas.
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { sumarDias } from './invPlan.js'
import { fechaCL } from './invFecha.js'
import { C, S, plur, fN, fP } from './invUi.jsx'

export const DIAS_REBAJA = 15
const SIGUE_EN_LA_EMPRESA = ['segunda_seleccion', 'conversion', 'correccion_sku', 'traslado']
const TIPO = { destruccion: 'Destrucción', perdida: 'Pérdida', ajuste: 'Ajuste', ajuste_inventario: 'Ajuste de inventario', uso_interno: 'Uso interno', sin_clasificar: 'Sin clasificar' }
const may = s => String(s ?? '').trim().toUpperCase()
const lotes = (l, n = 200) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n))

async function leer(sucursal, fecha, categorias) {
  const { data: ms, error } = await supabase.from('log_mermas').select('id,fecha,tipo,estado,nota,bsale_consumption_id').eq('sucursal_codigo', sucursal)
    .gte('fecha', sumarDias(fecha, -DIAS_REBAJA)).lt('fecha', fecha).order('fecha', { ascending: false }).limit(500)
  if (error) throw error
  const vale = (ms || []).filter(m => !SIGUE_EN_LA_EMPRESA.includes(m.tipo)); if (!vale.length) return []
  const items = (await Promise.all(lotes(vale.map(m => m.id)).map(l => traerTodas(() => supabase.from('log_mermas_items').select('id,merma_id,sku,producto,cantidad,costo_unitario').in('merma_id', l), ['id'])))).flat()
  const cats = new Set((categorias || []).map(may)), cat = new Map()
  if (cats.size) for (const l of lotes([...new Set(items.map(i => i.sku).filter(Boolean))])) { const { data } = await supabase.from('inv_sku_meta').select('sku,tipo_producto').in('sku', l); (data || []).forEach(x => cat.set(may(x.sku), may(x.tipo_producto))) }
  return vale.map(m => ({ ...m, items: items.filter(i => i.merma_id === m.id && (!cats.size || cats.has(cat.get(may(i.sku))))) })).filter(m => m.items.length)
}

export default function InvRebajas({ sucursal, fecha, categorias = [], abierto = false, style }) {
  const [ls, setLs] = useState(null)
  const [ver, setVer] = useState(abierto)
  const clave = `${sucursal}|${fecha}|${(categorias || []).join('|')}`
  useEffect(() => { let v = true; setLs(null); if (sucursal && fecha) leer(sucursal, fecha, categorias).then(d => { if (v) setLs(d) }, () => { if (v) setLs([]) }); return () => { v = false } }, [clave])   // eslint-disable-line react-hooks/exhaustive-deps
  if (!ls?.length) return null
  const sin = ls.filter(m => m.estado !== 'respaldado'), suma = f => ls.reduce((s, m) => s + m.items.reduce((x, i) => x + f(i), 0), 0)
  return (
    <div style={{ border: `1.5px solid ${sin.length ? C.rojo : C.ambar}50`, borderRadius: 10, overflow: 'hidden', ...style }}>
      <button type="button" onClick={() => setVer(x => !x)} style={{ width: '100%', textAlign: 'left', border: 'none', background: (sin.length ? C.rojo : C.ambar) + '0D', padding: '9px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: C.ink, lineHeight: 1.5 }}>
        <strong>{ver ? '▾' : '▸'} {plur(ls.length, 'rebaja', 'rebajas')} de stock en los {DIAS_REBAJA} días previos</strong> · {fN(suma(i => Number(i.cantidad) || 0))} unidades por {fP(suma(i => (Number(i.cantidad) || 0) * (Number(i.costo_unitario) || 0)))} · <strong style={{ color: sin.length ? C.rojo : C.verde }}>{sin.length ? `${sin.length} sin respaldo` : 'todas con respaldo'}</strong>
      </button>
      {ver && ls.map(m => (
        <div key={m.id} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', padding: '7px 12px', borderTop: `1px solid ${C.suave}`, fontSize: 12.5 }}>
          <span style={{ width: 165 }}><strong>{fechaCL(m.fecha)}</strong> · Consumo {m.bsale_consumption_id || '—'}</span><span style={{ width: 130, color: C.slate }}>{TIPO[m.tipo] || m.tipo || 'Sin clasificar'}</span>
          <span style={{ flex: '1 1 260px' }}>{m.items.slice(0, 4).map(i => `${fN(i.cantidad)} × ${i.producto || i.sku}`).join(', ')}{m.items.length > 4 ? ` y ${m.items.length - 4} más` : ''}{m.nota ? <span style={{ color: C.slate }}> · {m.nota}</span> : ''}</span>
          <span style={S.chip(m.estado === 'respaldado' ? C.verde : C.rojo)}>{m.estado === 'respaldado' ? 'Con respaldo' : 'Sin respaldo'}</span>
        </div>
      ))}
    </div>
  )
}
