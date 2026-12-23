// ═══════════════════════════════════════════════════════════════════
// invCrear.js — Crear un inventario con sus líneas
// Outlet de Puertas · Módulo Logística
// Una sola forma de crear: la usan el formulario y la auditoría que pide el
// Director desde un inventario cerrado (C4), que cuenta solo los productos elegidos.
// ═══════════════════════════════════════════════════════════════════
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { siguienteFolioInv, clasesABCBodega, metodoConteo } from './invTomaNativa.js'
import { seInventaria, CATEGORIAS_EXCLUIDAS, FORMA_AB } from './invPlanillas.js'

const kSku = s => String(s ?? '').trim().toUpperCase()
const num = v => Number(v) || 0

/**
 * form: {tipo_inventario, sucursal_codigo, fecha_planificada, zona_asignada, notas, es_prueba, forma_registro, incluir_sin_stock}
 * categorias: las del cíclico. skus: solo esos productos (cíclico parcial o auditoría).
 * toma: datos extra del documento (alcance, origen). Devuelve {id, lineas, claseA}.
 */
export async function crearInventario({ form, categorias = [], skus = null, toma = {}, cu, sucs = [], onPaso = () => {} }) {
  const ciclico = form.tipo_inventario === 'CICLICO'
  const prefijo = `INV-${new Date().getFullYear()}-${form.sucursal_codigo.toUpperCase().replace(/_/g, '-')}-`
  onPaso('Leyendo los productos de la bodega...')
  // Maestro completo, por páginas: define la clase ABC por valor de la bodega y qué se cuenta
  const maestro = await traerTodas(() => supabase.from('log_productos').select('sku,producto,tipo_producto,stock_actual,precio_costo').eq('activo', true).eq('sucursal_codigo', form.sucursal_codigo), ['sku'])
  const abc = clasesABCBodega(maestro)
  let prods
  if (skus) {
    const pedir = new Set(skus.map(kSku))
    prods = maestro.filter(p => pedir.has(kSku(p.sku)))
    const estan = new Set(prods.map(p => kSku(p.sku)))
    const faltan = skus.filter(s => !estan.has(kSku(s)))
    if (faltan.length) {
      const { data } = await supabase.from('inv_sku_meta').select('sku,producto,tipo_producto').in('sku', faltan)
      for (const s of faltan) { const m = (data || []).find(x => kSku(x.sku) === kSku(s)); prods.push({ sku: s, producto: m?.producto || s, tipo_producto: m?.tipo_producto || '', stock_actual: 0, precio_costo: 0 }) }
    }
  } else {
    const cats = new Set(categorias)
    prods = ciclico ? maestro.filter(p => cats.has(p.tipo_producto)) : maestro
    // No van los servicios ni los inactivos en BSALE sin stock. Los productos en 0 sí van, por norma del 14-12-2026
    let inactivos = null
    try { inactivos = new Set((await traerTodas(() => supabase.from('inv_sku_meta').select('sku').eq('activo', false), ['sku'])).map(m => kSku(m.sku))) } catch { /* sin catálogo no se filtra por estado */ }
    prods = prods.filter(p => seInventaria(p, { excluidas: CATEGORIAS_EXCLUIDAS, inactivos }) && (!ciclico || form.incluir_sin_stock !== false || num(p.stock_actual) > 0))
  }
  if (!prods.length) throw new Error('No hay productos para contar con esa selección. Revisa la bodega y las categorías.')
  const catsDoc = ciclico ? (categorias.length ? categorias : [...new Set(prods.map(p => p.tipo_producto).filter(Boolean))].sort()) : null

  onPaso('Creando el documento...')
  // Folio: mayor correlativo + 1. Si otra persona toma el mismo al mismo tiempo, se usa el siguiente
  const { data: usados, error: eIds } = await supabase.from('log_inv_cabeceras').select('id').ilike('id', `${prefijo}%`)
  if (eIds) throw eIds
  const ids = (usados || []).map(r => r.id)
  let id = null
  for (let i = 0; i < 5 && !id; i++) {
    const folio = siguienteFolioInv(ids, prefijo)
    const { error } = await supabase.from('log_inv_cabeceras').insert({
      id: folio, sucursal_codigo: form.sucursal_codigo, sucursal_nombre: sucs.find(s => s.codigo === form.sucursal_codigo)?.nombre || form.sucursal_codigo,
      tipo_inventario: form.tipo_inventario, fecha_planificada: form.fecha_planificada, categoria_asignada: catsDoc?.[0] || null, categorias_asignadas: catsDoc,
      zona_asignada: ciclico ? null : form.zona_asignada || null, estado: 'PRE_INVENTARIO', supervisor_id: cu.id, supervisor_nombre: cu.nombre, checklist_pre_completado: false,
      notas: form.notas || null, created_by: cu.nombre, es_prueba: !!form.es_prueba, fecha_corte_stock: new Date().toISOString(),
      toma: { forma: form.forma_registro || FORMA_AB, incluye_sin_stock: !ciclico || form.incluir_sin_stock !== false, ...toma },
    })
    if (!error) id = folio
    else if (error.code === '23505') ids.push(folio)
    else throw error
  }
  if (!id) throw new Error('No se pudo asignar un folio. Intenta de nuevo.')

  onPaso('Cargando las líneas...')
  // El stock y el costo del maestro son provisorios: los reemplaza la foto de BSALE en Preparación
  const filas = prods.map(p => ({ inventario_id: id, sku: p.sku, producto: p.producto || p.sku, tipo_producto: p.tipo_producto || '', stock_sistema: Math.round(num(p.stock_actual)),
    costo_unitario: Math.round(num(p.precio_costo)), precio_costo_ref: Math.round(num(p.precio_costo)), tiene_precio_real: num(p.precio_costo) > 0, ...metodoConteo(abc.get(String(p.sku || '').trim())), stock_fisico: null }))
  for (let i = 0; i < filas.length; i += 100) {
    const { error } = await supabase.from('log_inv_detalles').insert(filas.slice(i, i + 100))
    if (error) throw error
  }
  return { id, lineas: filas.length, claseA: filas.filter(f => f.cat_abcd === 'A').length }
}
