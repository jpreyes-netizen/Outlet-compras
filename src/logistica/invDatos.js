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
import { elegirCosto, lineasSinRevisarCosto, lineasSinCosto } from './invCostos.js'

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

/** Fuentes de costo de cada SKU: Map SKU → {promedio, compra, ultimo}. Una fuente que falla no frena a las otras. */
export async function buscarCostos(skus = [], sucursal = null) {
  const lista = [...new Set((skus || []).map(s => String(s || '').trim()).filter(Boolean))]
  const m = new Map(lista.map(s => [s.toUpperCase(), {}]))
  const poner = (sku, fuente, dato) => { const f = m.get(String(sku || '').trim().toUpperCase()); if (f && !f[fuente] && Number(dato.valor) > 0) f[fuente] = dato }
  for (let i = 0; i < lista.length; i += 100) {
    const lote = lista.slice(i, i + 100)
    const [prom, comp, bod, hist] = await Promise.all([
      supabase.from('productos').select('sku,costo_unitario,updated_at').in('sku', lote).gt('costo_unitario', 0),
      supabase.from('v_rent_costo_reposicion').select('sku,costo_repo,fecha_repo,origen_repo').in('sku', lote.map(x => x.toUpperCase())),
      supabase.from('log_productos').select('sku,precio_costo,sucursal_codigo').in('sku', lote).gt('precio_costo', 0),
      supabase.from('log_inv_detalles').select('sku,costo_unitario,inventario_id,fecha_ultimo_conteo').in('sku', lote).gt('costo_unitario', 0).order('fecha_ultimo_conteo', { ascending: false }).limit(1000),
    ])
    for (const p of prom.data || []) poner(p.sku, 'promedio', { valor: p.costo_unitario, fecha: p.updated_at })
    for (const c of comp.data || []) poner(c.sku, 'compra', { valor: c.costo_repo, fecha: c.fecha_repo, origen: c.origen_repo || '' })
    const deLaBodega = (bod.data || []).sort((x, y) => (y.sucursal_codigo === sucursal ? 1 : 0) - (x.sucursal_codigo === sucursal ? 1 : 0))
    for (const b of deLaBodega) poner(b.sku, 'ultimo', { valor: b.precio_costo, origen: b.sucursal_codigo === sucursal ? 'esta bodega' : 'otra bodega' })
    for (const h of hist.data || []) poner(h.sku, 'ultimo', { valor: h.costo_unitario, origen: h.inventario_id, fecha: h.fecha_ultimo_conteo })
  }
  return m
}

/**
 * Toma el costo de los productos encontrados (0 en la foto) y de los que no
 * tienen costo, en el orden de invCostos.js, y deja anotado de dónde salió.
 * Devuelve las líneas y la toma vigentes y cuántas quedaron sin ningún costo.
 */
export async function completarCostos(inv, lineas = []) {
  const { data } = await supabase.from('log_inv_cabeceras').select('toma').eq('id', inv.id).maybeSingle()
  let toma = data?.toma ?? inv.toma
  const faltan = lineasSinRevisarCosto(lineas, toma)
  if (!faltan.length) return { lineas, toma, completadas: 0, sinCosto: lineasSinCosto(lineas).length }
  const fuentes = await buscarCostos(faltan.map(d => d.sku), inv.sucursal_codigo)
  const con = faltan.map(d => ({ d, c: elegirCosto(fuentes.get(String(d.sku || '').trim().toUpperCase())) })).filter(x => x.c)
  const rs = await enLotes(con, ({ d, c }) => supabase.from('log_inv_detalles')
    .update({ costo_unitario: c.valor, precio_costo_ref: Math.round(c.valor), tiene_precio_real: c.fuente !== 'erp' }).eq('id', d.id))
  const ok = con.filter((x, i) => !rs[i]?.error), at = new Date().toISOString()
  if (ok.length) toma = await guardarToma(inv.id, t => { t.costosLinea = { ...(t.costosLinea || {}), ...Object.fromEntries(ok.map(({ d, c }) => [d.id, { origen: c.origen, valor: c.valor, at }])) } })
  const nuevo = new Map(ok.map(({ d, c }) => [d.id, c.valor]))
  const final = lineas.map(d => (nuevo.has(d.id) ? { ...d, costo_unitario: nuevo.get(d.id), precio_costo_ref: Math.round(nuevo.get(d.id)) } : d))
  return { lineas: final, toma, completadas: ok.length, sinCosto: lineasSinCosto(final).length }
}

/** Costo puesto o corregido a mano, con motivo: queda quién y qué decía antes. */
export async function guardarCostoManual(inv, linea, valor, motivo, quien) {
  const v = Number(valor)
  if (!(v > 0)) throw new Error('El costo tiene que ser mayor que 0.')
  if (String(motivo || '').trim().length < 5) throw new Error('Escribe de dónde sale el costo (al menos 5 caracteres).')
  const { error } = await supabase.from('log_inv_detalles').update({ costo_unitario: v, precio_costo_ref: Math.round(v), tiene_precio_real: false }).eq('id', linea.id)
  if (error) throw new Error(error.message)
  const toma = await guardarToma(inv.id, t => { t.costosLinea = { ...(t.costosLinea || {}), [linea.id]: { origen: `A mano: ${String(motivo).trim()}`, valor: v, antes: costoDe(linea) || null, por: quien, at: new Date().toISOString() } } })
  return { toma, linea: { ...linea, costo_unitario: v, precio_costo_ref: Math.round(v), tiene_precio_real: false } }
}

/** Líneas del documento, por páginas (un general supera las 1.000 que entrega la API). */
export const leerLineas = invId => traerTodas(() => supabase.from('log_inv_detalles').select('*').eq('inventario_id', invId), ['sku', 'id'])
