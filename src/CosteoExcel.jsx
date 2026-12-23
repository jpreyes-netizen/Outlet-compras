/* ═══════════════════════════════════════════════════════════════════════════
   Enlace al Excel de un costeo de importación (23-12-2026)
   Lo usan la bitácora de la OC (Historial), el historial de costeos (Importación), Facturas y documentos y Costeo IMP.
   Baja el archivo guardado. Si el costeo es anterior y no lo tiene, lo arma con lo registrado y lo deja guardado.
   ═══════════════════════════════════════════════════════════════════════════ */
import { useState } from 'react'
import { supabase } from './supabase'
import { canSync } from './core/permisos'
import { bajarCosteoExcel, nombreCosteo } from './lib/costeoExcel'

/* Lo ven quienes tienen el permiso «Ver Costeo IMP». Es la misma regla del bucket cmp-costeos. */
export const veCosteo = cu => !!cu && (cu.rol === 'admin' || canSync(cu, 'compras', 'cmp.costeo') !== false)

/* c = costeo · archivo = ruta guardada en la firma (sirve aunque el costeo ya no esté) · enlace = con el nombre del archivo, para la bitácora */
export function ExcelCosteo({ c, archivo, nombre, enlace }) {
  const [bajando, setBajando] = useState(false)
  const nom = nombre || nombreCosteo(c)
  const bajar = async ev => {
    ev.preventDefault(); ev.stopPropagation()
    if (bajando) return
    setBajando(true)
    try { await bajarCosteoExcel(supabase, { c, ref: archivo, nombre: nom }) }
    catch (e) { console.error('[Excel del costeo]', e); alert('No se pudo bajar el Excel del costeo: ' + (e?.message || e)) }
    finally { setBajando(false) }
  }
  const est = enlace
    ? { border: 'none', background: 'none', padding: 0, minHeight: 0, height: 'auto', fontSize: 12.5, fontWeight: 700, color: '#1D4E89', textAlign: 'left' }
    : { padding: '5px 10px', fontSize: 12, fontWeight: 600, background: '#1E7A4415', color: '#1E7A44', border: '1px solid #1E7A4440', borderRadius: 6, whiteSpace: 'nowrap' }
  return <button type="button" onClick={bajar} disabled={bajando} title={`Bajar ${nom}`} style={{ ...est, cursor: bajando ? 'wait' : 'pointer', opacity: bajando ? 0.7 : 1 }}>{bajando ? 'Bajando…' : enlace ? `📎 ${nom}` : '⬇ Excel'}</button>
}
