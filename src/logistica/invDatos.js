// ═══════════════════════════════════════════════════════════════════
// invDatos.js — Lectura y guardado del documento de inventario
// Outlet de Puertas · Módulo Logística
// Lo que comparten las pantallas del inventario para leer y escribir en la
// base: la columna toma (estado del documento), las líneas y sus costos.
// ═══════════════════════════════════════════════════════════════════
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { enLotes } from './invTomaNativa.js'
import { costoDe, leerToma } from './invPlanillas.js'

const num = v => (v === null || v === undefined || v === '' ? null : Number(v))

// ── Datos ─────────────────────────────────────────────────────────────
/** Mensaje de un error al guardar; si falta la columna toma, dice qué hacer. */
export const errorToma = e => (/toma/.test(e?.message || '') && /(column|columna|schema cache)/i.test(e?.message || '')
  ? 'Falta habilitar las planillas en la base de datos (columna "toma"). Avisa al administrador del ERP.'
  : (e?.message || 'No se pudo guardar'))

/** Lee la toma vigente del documento, aplica el cambio y la guarda. Devuelve la toma nueva. */
export async function guardarToma(invId, mutar) {
  const { data, error } = await supabase.from('log_inv_cabeceras').select('toma').eq('id', invId).single()
  if (error) throw new Error(errorToma(error))
  const t = JSON.parse(JSON.stringify(leerToma(data?.toma)))
  const nueva = mutar(t) || t
  const { error: e2 } = await supabase.from('log_inv_cabeceras').update({ toma: nueva }).eq('id', invId)
  if (e2) throw new Error(errorToma(e2))
  return nueva
}

/**
 * Último costo conocido para las líneas que aparecieron en el conteo y no
 * tienen costo en la foto (el reporte de BSALE trae costo solo con stock).
 * Busca primero el costo con que ese producto quedó en un inventario
 * anterior y, si no hay, el del maestro de otra bodega.
 */
export async function completarCostos(inv, lineas = []) {
  const faltan = lineas.filter(d => !(costoDe(d) > 0) && num(d.stock_fisico) > 0)
  if (!faltan.length) return { lineas, completadas: 0, sinCosto: 0 }
  const skus = [...new Set(faltan.map(d => String(d.sku || '').trim()).filter(Boolean))]
  const costo = new Map()
  for (let i = 0; i < skus.length; i += 100) {
    const lote = skus.slice(i, i + 100)
    const { data: hist } = await supabase.from('log_inv_detalles').select('sku,costo_unitario,fecha_ultimo_conteo')
      .in('sku', lote).gt('costo_unitario', 0).order('fecha_ultimo_conteo', { ascending: false }).limit(1000)
    for (const h of hist || []) if (!costo.has(h.sku)) costo.set(h.sku, Math.round(Number(h.costo_unitario)))
    const { data: otros } = await supabase.from('log_productos').select('sku,precio_costo').in('sku', lote).gt('precio_costo', 0)
    for (const o of otros || []) if (!costo.has(o.sku)) costo.set(o.sku, Math.round(Number(o.precio_costo)))
  }
  const con = faltan.filter(d => costo.get(String(d.sku || '').trim()) > 0)
  const rs = await enLotes(con, d => { const c = costo.get(String(d.sku).trim())
    return supabase.from('log_inv_detalles').update({ costo_unitario: c, precio_costo_ref: c, tiene_precio_real: false }).eq('id', d.id) })
  const ok = new Map(con.filter((d, i) => !rs[i]?.error).map(d => [d.id, costo.get(String(d.sku).trim())]))
  return {
    lineas: lineas.map(d => (ok.has(d.id) ? { ...d, costo_unitario: ok.get(d.id), precio_costo_ref: ok.get(d.id), tiene_precio_real: false } : d)),
    completadas: ok.size, sinCosto: faltan.length - ok.size,
  }
}

/** Líneas del documento, por páginas (un general supera las 1.000 que entrega la API). */
export const leerLineas = invId => traerTodas(() => supabase.from('log_inv_detalles').select('*').eq('inventario_id', invId), ['sku', 'id'])
