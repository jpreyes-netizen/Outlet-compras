import { useState, useEffect } from 'react'
import { supabase } from '../supabase'

/* ══════════════════════════════════════════════════════════════════════
   FACTURAS QUE ESPERAN A BODEGA (28-12-2026, parte de Compras › Facturas por OC)
   La mercadería llegó, pero la recepción no está en la orden de compra: o se registró
   sin OC, o se ingresó en BSALE y no aquí. Mientras tanto la factura no tiene respaldo.
   Cada sucursal ve las suyas; el CD, todas. No muestra montos.
   Si el módulo de Compras no está instalado, no aparece nada.
   ══════════════════════════════════════════════════════════════════════ */
const AMBAR = '#B25E09', INK = '#1C1C1E', SLATE = '#6E6E73'
const SUC = { cd_mp: 'CD Maipú', mp: 'Maipú', lg: 'La Granja', la: 'Los Ángeles' }
const fN = n => new Intl.NumberFormat('es-CL').format(Math.round(n || 0))
const fF = f => f ? `${f.slice(8, 10)}-${f.slice(5, 7)}` : ''

export default function FacturasPorRecibir({ familia, onAbrir, onNueva }) {
  const [f, setF] = useState([])
  const [todas, setTodas] = useState(false)
  useEffect(() => {
    let vivo = true
    supabase.from('v_cmp_fact_factura').select('libro_id,folio,proveedor,guias,uds,falta,log_uds,log_rec,log_oc,log_fecha,bs_uds,bs_fecha,sucursal,oc_id,cambio,fecha')
      .eq('recepcion', 'por_registrar').eq('falta_aceptada', false).order('fecha', { ascending: false }).limit(100)
      .then(({ data }) => { if (vivo) setF((data || []).filter(x => !familia?.length || familia.includes(x.sucursal))) }, () => { })
    return () => { vivo = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!f.length) return null
  const vis = todas ? f : f.slice(0, 4)
  return (
    <div style={{ background: '#B25E0915', border: '1.5px solid #B25E0940', borderRadius: 12, padding: 12, marginBottom: 12 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: AMBAR }}>
        {f.length === 1 ? 'Una factura espera su recepción en la OC' : `${f.length} facturas esperan su recepción en la OC`}
      </div>
      <div style={{ fontSize: 12, color: SLATE, margin: '2px 0 8px' }}>La mercadería llegó y no figura en la orden de compra. Hasta que se registre, la factura no queda respaldada.</div>
      <div style={{ display: 'grid', gap: 6 }}>
        {vis.map(x => (
          <div key={x.libro_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#fff', borderRadius: 8, padding: '8px 12px' }}>
            <div style={{ fontSize: 12.5, color: INK, lineHeight: 1.45, minWidth: 0 }}>
              <b>{x.proveedor}</b> · factura {x.folio}{x.guias?.length ? ` · guía ${x.guias.join(', ')}` : ''} · {fN(x.falta)} unidades · {x.oc_id}
              <div style={{ color: SLATE }}>
                {x.log_uds > 0 ? x.log_oc === x.oc_id ? `Se recibió el ${fF(x.log_fecha)} en esa OC y no pasó a Compras${x.cambio ? ': la OC tiene un cambio sin aprobar' : ''}.` : `Se recibió el ${fF(x.log_fecha)} ${x.log_oc ? `en la ${x.log_oc}` : 'sin orden de compra'}.` : `BSALE la ingresó el ${fF(x.bs_fecha)} (${fN(x.bs_uds)} unidades) y aquí no hay recepción.`}
                {!familia?.length && SUC[x.sucursal] ? ` ${SUC[x.sucursal]}.` : ''}
              </div>
            </div>
            <button onClick={() => x.log_rec ? onAbrir(x.log_rec) : onNueva()} style={{ minHeight: 34, border: 'none', borderRadius: 8, padding: '7px 14px', fontSize: 12.5, fontWeight: 700, color: '#fff', background: AMBAR, cursor: 'pointer', whiteSpace: 'nowrap' }}>
              {!x.log_rec ? 'Registrar la recepción' : x.log_oc ? 'Ver la recepción' : 'Asociar a la OC'}
            </button>
          </div>
        ))}
      </div>
      {f.length > 4 && <button onClick={() => setTodas(!todas)} style={{ marginTop: 8, background: 'none', border: 'none', color: AMBAR, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: 0 }}>{todas ? 'Ver menos' : `Ver las ${f.length}`}</button>}
    </div>
  )
}
