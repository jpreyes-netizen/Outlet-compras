// ═════════════════════════════════════════════════════════════════════
// invBloqueo.js — ¿Un inventario en conteo impide mover stock?
// Outlet de Puertas · Módulo Logística
//
// Antes vivía dentro de LogisticaApp.jsx y solo se consultaba una bodega:
// el despacho miraba la tienda de destino (el CD podía despachar en pleno
// inventario general) y la recepción nunca detectaba un cíclico, porque sus
// ítems no traen tipo_producto. Desde el 10-12-2026 se revisan la bodega de
// origen y la de destino, y las categorías salen del maestro por SKU cuando
// hay un cíclico en conteo. Lo usan Logística (despachos, picking de
// reposición, traspasos, recepciones, cross-dock, cuarentena) y Picking.
// La regla está en invTomaNativa.js (evaluarBloqueo), que se prueba sin red.
// Si la consulta falla, no se bloquea: mismo criterio que antes.
// ═════════════════════════════════════════════════════════════════════

import { supabase } from '../supabase'
import { evaluarBloqueo } from './invTomaNativa.js'

const LOTE_SKUS = 100   // un SKU tiene una fila por bodega: 100 SKU quedan bajo el tope de 1.000 filas

/** Categorías (tipo de producto) de una lista de SKU, según el maestro de productos. */
export async function categoriasDeSkus(skus = []) {
  const lista = [...new Set((skus || []).map(s => String(s ?? '').trim()).filter(Boolean))]
  const cats = new Set()
  for (let i = 0; i < lista.length; i += LOTE_SKUS) {
    const { data, error } = await supabase.from('log_productos')
      .select('tipo_producto').in('sku', lista.slice(i, i + LOTE_SKUS))
    if (error) throw error
    for (const r of data || []) if (r?.tipo_producto) cats.add(r.tipo_producto)
  }
  return [...cats]
}

/**
 * Bloqueo para un movimiento.
 * bodegas:    códigos involucrados (origen y destino).
 * categorias: tipos de producto conocidos de lo que se mueve.
 * skus:       si vienen, se completan las categorías desde el maestro
 *             (solo cuando hay un cíclico en conteo en esas bodegas).
 * Devuelve {bloqueado:false} o {bloqueado:true, tipo, invId, sucursal,
 * sucursalNombre, categoriaAfectada?, motivo}.
 */
export async function verificarBloqueoMovimiento({ bodegas = [], categorias = [], skus = [] } = {}) {
  try {
    const cods = [...new Set((bodegas || []).filter(Boolean))]
    if (!cods.length) return { bloqueado: false }
    const { data: todos, error } = await supabase.from('log_inv_cabeceras')
      .select('id,sucursal_codigo,sucursal_nombre,tipo_inventario,categorias_asignadas,categoria_asignada,es_prueba')
      .in('sucursal_codigo', cods)
      .eq('estado', 'EN_CONTEO')
    if (error) return { bloqueado: false }
    // Regla del 15-12-2026 (Christian Reyes): solo bloquea un inventario general
    // real, y solo los movimientos que tocan su bodega. Un documento de prueba
    // nunca bloquea y un cíclico tampoco (un cíclico de prueba en Maipú frenó la
    // reposición de Cielo desde el CD).
    const invs = (todos || []).filter(i => i.tipo_inventario === 'GENERAL' && !i.es_prueba)
    if (!invs.length) return { bloqueado: false }
    let cats = [...(categorias || [])]
    if (skus?.length && invs.some(i => i.tipo_inventario === 'CICLICO')) {
      cats = cats.concat(await categoriasDeSkus(skus))
    }
    return evaluarBloqueo(invs, cats)
  } catch {
    return { bloqueado: false }
  }
}

/** Forma anterior (una bodega): se mantiene para los llamados existentes. */
export const verificarBloqueoInventario = (sucursal_codigo, skus = [], categorias = []) =>
  verificarBloqueoMovimiento({ bodegas: [sucursal_codigo], categorias, skus })
