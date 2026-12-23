// ═══════════════════════════════════════════════════════════════════
// invCerrar.js — Cierre de un inventario
// Outlet de Puertas · Módulo Logística
//
// Cierra con lo que está guardado en la base en este momento, no con lo que
// quedó en la pantalla: varias personas digitan a la vez. Corrige el stock del
// ERP donde hubo diferencia (un inventario de prueba no toca stock) y, si se
// superan los umbrales, deja la revisión del Director con su vencimiento (C4).
// ═══════════════════════════════════════════════════════════════════
import { supabase } from '../supabase'
import { enLotes } from './invTomaNativa.js'
import { leerLineas, completarCostos } from './invDatos.js'
import { conDiferencia, diferenciaDe, leerToma } from './invPlanillas.js'
import { requisitosCierre } from './InvConciliacion.jsx'
import { nuevaRevision, leerReglas, fraseFalta } from './invReglas.js'
import { sumarHabiles } from './invCierre.js'
import { cargarNoHabiles } from './InvCierre.jsx'
import { entradaHistorial, fechaEjecucion, hoyCL, fechaCL } from './invFecha.js'
import { avisar } from './invAvisos.js'

/** Lleva la cantidad final al stock del ERP y a la ubicación del plano, si el producto tiene una. */
async function corregirStock(inv, lineas, cu, at) {
  const rs = await enLotes(lineas, d => supabase.from('log_productos').update({
    stock_actual: d.stock_fisico, pendiente_sync_bsale: true, fecha_ultimo_ajuste_inv: at, inventario_origen: inv.id,
  }).eq('sku', d.sku).eq('sucursal_codigo', inv.sucursal_codigo))
  const fallas = rs.filter(r => r?.error).length
  if (fallas) throw new Error(`${fallas} producto(s) no se pudieron corregir en el stock. No se cerró: reintenta.`)
  for (const d of lineas) {
    const { data: slot } = await supabase.from('log_ubicaciones').select('id,capacidad_max_unidades,capacidad_pallets')
      .eq('sucursal_codigo', inv.sucursal_codigo).eq('sku_asignado', d.sku).eq('activa', true).limit(1).maybeSingle()
    if (!slot) continue
    const porPallet = slot.capacidad_pallets > 0 && slot.capacidad_max_unidades > 0 ? Math.ceil(slot.capacidad_max_unidades / slot.capacidad_pallets) : 1
    await supabase.from('log_ubicaciones').update({ stock_pallets_actual: Math.max(0, Math.round(d.stock_fisico / porPallet)), ultimo_movimiento: at }).eq('id', slot.id)
    const dif = diferenciaDe(d)
    await supabase.from('log_ubicacion_movimientos').insert({ sucursal_codigo: inv.sucursal_codigo, slot_codigo: slot.id, sku: d.sku, tipo: 'ajuste_inv', cantidad: d.stock_fisico,
      referencia_id: inv.id, referencia_tipo: 'inventario', usuario: cu?.nombre || 'sistema', notas: `Ajuste inventario: ${dif > 0 ? '+' : ''}${Math.round(dif)} unidades`, created_at: at })
  }
}

/** Devuelve {cabecera, lineas, revision}. Lanza un error con lo que falta si no se puede cerrar. */
export async function cerrarInventario({ inv, cu, reglas, onPaso = () => {} }) {
  onPaso('Revisando lo guardado...')
  const { data: vigente, error: e0 } = await supabase.from('log_inv_cabeceras').select('*').eq('id', inv.id).single()
  if (e0) throw new Error(e0.message)
  if (vigente.estado !== 'CONCILIACION') throw new Error('El inventario ya no está en Conciliación. Vuelve a abrirlo para ver cómo quedó.')
  const costos = await completarCostos(vigente, await leerLineas(inv.id))
  const cab = { ...vigente, toma: costos.toma }, lineas = costos.lineas
  const R = leerReglas(reglas)
  const req = requisitosCierre({ inv: cab, detalles: lineas, reglas: R, nombre: cu.nombre })
  if (!req.listo) { const e = new Error(`Para cerrar falta ${fraseFalta(req.falta)}.`); e.falta = req.falta; e.lineas = lineas; e.toma = costos.toma; throw e }

  const at = new Date().toISOString(), hoy = hoyCL()
  const conDif = lineas.filter(d => conDiferencia(d) && !leerToma(cab.toma).excepciones[d.id])
  if (!cab.es_prueba && conDif.length) { onPaso('Corrigiendo el stock en el ERP...'); await corregirStock(cab, conDif, cu, at) }

  onPaso('Cerrando...')
  const revisar = req.ev.revision.requiere && !cab.es_prueba
  const vence = revisar ? sumarHabiles(hoy, R.revision.plazoHabiles, await cargarNoHabiles().catch(() => new Set())) : null
  const toma = { ...leerToma(cab.toma), cierre: { at, por: cu.nombre, metricas: { ...req.ev.metricas, claseA: req.ev.metricas.claseA.slice(0, 5) }, reglas: { revision: R.revision, previa: R.previa, tolerancias: R.tolerancias } } }
  if (revisar) toma.revision = nuevaRevision(req.ev, { vence, por: cu.nombre, at })
  const historial = [...(cab.historial_estados || []), entradaHistorial('CERRADO', cu.nombre, revisar ? { motivo: `Queda en revisión hasta el ${fechaCL(vence)}: ${req.ev.revision.razones.join(' · ')}` } : {})]
  const { data: cerrada, error } = await supabase.from('log_inv_cabeceras').update({
    estado: 'CERRADO', historial_estados: historial, toma, fecha_cierre: hoy, cerrado_por: cu.nombre, fecha_ejecucion_real: fechaEjecucion(lineas),
    ajustes_aplicados: conDif.length, pendiente_sync_bsale: !cab.es_prueba && conDif.length > 0,
  }).eq('id', inv.id).eq('estado', 'CONCILIACION').select('*')
  if (error) throw new Error(error.message)
  if (!cerrada?.length) throw new Error('Otra persona cambió el estado mientras cerrabas. Vuelve a abrir el inventario.')
  if (revisar) avisar({ correos: R.avisos.correos, inv: cab, titulo: `Inventario por revisar · ${inv.id}`,
    lineas: [`${cab.sucursal_nombre || cab.sucursal_codigo}: lo cerró ${cu.nombre}. Tienes hasta el ${fechaCL(vence)} para revisarlo.`, '', ...req.ev.revision.razones] })
  return { cabecera: cerrada[0], lineas, revision: toma.revision || null }
}
