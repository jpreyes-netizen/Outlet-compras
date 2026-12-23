// ═══════════════════════════════════════════════════════════════════
// invMovimientos.js — Movimientos de un producto en una bodega (F10)
// Outlet de Puertas · Módulo Logística
// Reúne lo que el ERP ya guarda: ventas del día, entregas, consumos de BSALE,
// recepciones, reposiciones y conteos anteriores. Sirve para buscar la causa de
// una diferencia. No incluye datos de clientes.
// ═══════════════════════════════════════════════════════════════════
import { supabase } from '../supabase'
import { hoyCL } from './invFecha.js'

const VENTAS = { lg: 'suc-lg', la: 'suc-la', la_bodega: 'suc-la', mp: 'suc-maipu', cd_mp: 'suc-mp' }
const num = v => Number(v) || 0
const dia = ts => (ts ? (String(ts).length > 10 ? hoyCL(ts) : String(ts)) : null)

/** Del más reciente al más antiguo. Sin cantidad no aportan, salvo un conteo: que haya cuadrado también es un dato. */
export const ordenarMovimientos = (ls = []) => ls.filter(m => m.fecha && (num(m.cantidad) !== 0 || m.tipo === 'Conteo')).sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0))

export async function movimientosSku({ sku, sucursal, dias = 60, hasta = hoyCL() }) {
  const desde = new Date(new Date(hasta + 'T12:00:00Z').getTime() - dias * 864e5).toISOString().slice(0, 10)
  const S = String(sku || '').trim().toUpperCase()
  const q = async p => { try { const { data } = await p; return data || [] } catch { return [] } }
  const [ventas, entregas, consumos, recs, repo, conteos] = await Promise.all([
    q(supabase.from('inv_ventas_dia').select('fecha,qty_neta,n_documentos').eq('sku', S).eq('sucursal_id', VENTAS[sucursal] || '—').gte('fecha', desde).order('fecha', { ascending: false }).limit(60)),
    q(supabase.from('log_picking_items').select('cantidad,cantidad_entregada,entregado_at,log_picking_ordenes!inner(folio,sucursal_codigo,estado,entregada_at,despachada_at)').ilike('sku', S).eq('log_picking_ordenes.sucursal_codigo', sucursal).gte('created_at', desde).limit(60)),
    q(supabase.from('log_mermas_items').select('cantidad,log_mermas!inner(bsale_consumption_id,fecha,nota,sucursal_codigo)').ilike('sku', S).eq('log_mermas.sucursal_codigo', sucursal).gte('log_mermas.fecha', desde).limit(60)),
    q(supabase.from('log_recepcion_items').select('cantidad,cantidad_recibida,log_recepciones!inner(id,fecha_recepcion,sucursal_codigo,estado)').ilike('sku', S).eq('log_recepciones.sucursal_codigo', sucursal).gte('log_recepciones.fecha_recepcion', desde).limit(60)),
    q(supabase.from('log_sol_rep_items').select('sol_id,cant_recibida,cantidad_despachada_total,fecha_despacho,fecha_recepcion').ilike('sku', S).gte('created_at', desde).limit(60)),
    q(supabase.from('log_inv_detalles').select('stock_sistema,stock_fisico,diferencia,log_inv_cabeceras!inner(id,estado,sucursal_codigo,fecha_ejecucion_real,fecha_planificada,es_prueba)').ilike('sku', S).eq('log_inv_cabeceras.sucursal_codigo', sucursal).eq('log_inv_cabeceras.estado', 'CERRADO').eq('log_inv_cabeceras.es_prueba', false).limit(20)),
  ])
  // Las reposiciones dicen a qué tienda van y de dónde salen en la cabecera
  const ids = [...new Set(repo.map(r => r.sol_id).filter(Boolean))]
  const cabs = ids.length ? await q(supabase.from('log_solicitudes_reposicion').select('id,folio,sucursal_codigo,sucursal_origen_codigo,etapa').in('id', ids)) : []
  const cab = Object.fromEntries(cabs.map(c => [c.id, c]))
  return ordenarMovimientos([
    ...ventas.map(v => ({ fecha: v.fecha, tipo: 'Venta', cantidad: -num(v.qty_neta), doc: `${v.n_documentos || 0} ${v.n_documentos === 1 ? 'documento' : 'documentos'}` })),
    ...entregas.filter(e => e.log_picking_ordenes?.entregada_at || e.entregado_at).map(e => ({ fecha: dia(e.entregado_at || e.log_picking_ordenes.entregada_at), tipo: 'Entrega al cliente', cantidad: -num(e.cantidad_entregada ?? e.cantidad), doc: e.log_picking_ordenes.folio || '', informativo: true })),
    ...consumos.map(m => ({ fecha: m.log_mermas.fecha, tipo: 'Consumo de stock', cantidad: -num(m.cantidad), doc: `N° ${m.log_mermas.bsale_consumption_id || ''}`, nota: m.log_mermas.nota || '' })),
    ...recs.map(r => ({ fecha: r.log_recepciones.fecha_recepcion, tipo: 'Recepción', cantidad: num(r.cantidad_recibida ?? r.cantidad), doc: String(r.log_recepciones.id || '') })),
    ...repo.flatMap(r => { const c = cab[r.sol_id]; if (!c || c.etapa === 'anulado') return []
      return [c.sucursal_codigo === sucursal && r.fecha_recepcion && { fecha: dia(r.fecha_recepcion), tipo: 'Reposición recibida', cantidad: num(r.cant_recibida), doc: c.folio || '' },
        c.sucursal_origen_codigo === sucursal && r.fecha_despacho && { fecha: dia(r.fecha_despacho), tipo: 'Reposición despachada', cantidad: -num(r.cantidad_despachada_total), doc: c.folio || '' }].filter(Boolean) }),
    ...conteos.map(k => ({ fecha: dia(k.log_inv_cabeceras.fecha_ejecucion_real || k.log_inv_cabeceras.fecha_planificada), tipo: 'Conteo', cantidad: num(k.diferencia), doc: k.log_inv_cabeceras.id, nota: `sistema ${num(k.stock_sistema)}, contado ${num(k.stock_fisico)}` })).filter(k => k.fecha >= desde),
  ])
}
