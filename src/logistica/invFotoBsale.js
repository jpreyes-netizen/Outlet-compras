// ═════════════════════════════════════════════════════════════════════
// invFotoBsale.js — Foto de stock en vivo desde BSALE para un inventario
// Outlet de Puertas · Módulo Logística
//
// Pedido de JP (11-12-2026): usar el stock en tiempo real del ERP como foto
// del conteo, en vez del Excel de BSALE que se sube a mano. La función
// bsale-inv-sync (tipo stock_only) pide a la API de BSALE el stock de todas
// las bodegas y lo guarda en inv_stock_snap (≈1 minuto). Validado el 11-12:
// las cantidades calzan 100 % con el Excel de BSALE.
// La regla de aplicación está en invTomaNativa.js (aplicarFotoEnVivo).
// ═════════════════════════════════════════════════════════════════════

import { supabase } from '../supabase'
import { traerTodas } from '../paginar'

/** Pide a BSALE el stock de este minuto para todas las bodegas (≈30–75 s). */
export async function sincronizarStockBsale(quien = '') {
  const { data } = await supabase.auth.getSession()
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY
  const token = data?.session?.access_token || anon
  const r = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/bsale-inv-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: anon },
    body: JSON.stringify({ tipo: 'stock_only', user_id: `logistica-inventario${quien ? ' · ' + quien : ''}` }),
    signal: AbortSignal.timeout(150000),
  })
  let j = null
  try { j = await r.json() } catch { /* respuesta sin JSON */ }
  if (!r.ok || !j?.ok) throw new Error(j?.error || `BSALE no respondió (HTTP ${r.status})`)
  return j
}

/** Última foto guardada de una bodega BSALE: {fecha, filas:[{sku, qty, updated_at}]}. */
export async function leerFotoBsale(officeId) {
  const { data: ult, error } = await supabase.from('inv_stock_snap')
    .select('snap_date').eq('office_id', officeId)
    .order('snap_date', { ascending: false }).limit(1)
  if (error) throw error
  const fecha = ult?.[0]?.snap_date || null
  if (!fecha) return { fecha: null, filas: [] }
  const filas = await traerTodas(() => supabase.from('inv_stock_snap')
    .select('sku,qty,updated_at').eq('office_id', officeId).eq('snap_date', fecha), ['sku'])
  return { fecha, filas }
}
