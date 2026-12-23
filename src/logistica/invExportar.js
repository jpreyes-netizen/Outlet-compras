// ═══════════════════════════════════════════════════════════════════
// invExportar.js — Excel del inventario para ajustar en BSALE
// Outlet de Puertas · Módulo Logística
//
// Pedido de Christian Reyes (22-12-2026, punto D1): cuatro hojas sin repetir,
// solo con la foto guardada y lo digitado. No consulta BSALE. Las hojas 3 y 4
// empiezan con las columnas de la carga masiva de stock de BSALE, en el mismo
// orden, para copiarlas y pegarlas tal cual.
// Función pura: devuelve las hojas como arreglos (pruebas/invExportar.test.js).
// ═══════════════════════════════════════════════════════════════════
import {
  leerToma, ordenarPlanillas, formaPlanilla, categoriaDe, costoDe, ajusteBsale, resumenExcepciones,
  diferenciaDe, esReconteoPendiente, fueraDeTolerancia, FORMA_FINAL,
} from './invPlanillas.js'
import { participantes } from './invParticipantes.js'
import { causaDe, resultadoLinea } from './invInforme.js'
import { fechaCL, fechaHoraCL } from './invFecha.js'

const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
const c4 = v => Math.round((Number(v) || 0) * 1e4) / 1e4
/** Columnas de la carga masiva de stock de BSALE. */
export const COLUMNAS_BSALE = ['SKU', 'Variante', 'Stock', 'Costo Neto', 'Serie', 'Moneda', 'Tipo de Cambio']

/** De dónde salió el costo con que se valoriza la línea. */
export function origenCosto(d, toma) {
  const t = leerToma(toma)
  const manual = t.costosLinea?.[d?.id]
  if (manual) return manual.origen + (manual.por ? ` (${manual.por})` : '')
  if (!(costoDe(d) > 0)) return 'Sin costo'
  const foto = num(t.movimientos?.[d?.id]?.foto) ?? num(d?.stock_sistema) ?? 0
  if (t.costos && foto !== 0 && !(t.costos.maestro || []).includes(d?.id)) return `Reporte de BSALE${t.costos.fecha ? ' del ' + fechaCL(t.costos.fecha) : ''}`
  return 'Maestro del ERP'
}

/** Qué mirar en la línea: un solo texto, de lo más urgente a lo menos. */
export function alertaLinea(d, toma) {
  const t = leerToma(toma)
  if (t.excepciones[d.id]) return 'No inventariado'
  if (esReconteoPendiente(d)) return t.movimientos?.[d.id] ? 'Con movimiento: falta recontar' : 'Falta recontar'
  const dif = diferenciaDe(d)
  if (dif === null) return 'Sin contar'
  if (dif === 0) return t.movimientos?.[d.id] ? 'Con movimiento' : ''
  return fueraDeTolerancia(d, d.stock_fisico) ? 'Crítica' : 'Menor'
}

export function libroAjuste({ inv = {}, lineas = [], sucNombre = '', usuario = '', ahora = new Date() } = {}) {
  const t = leerToma(inv.toma)
  const { filas, pendientes } = ajusteBsale(lineas)
  const sob = filas.filter(f => f.ajuste > 0), fal = filas.filter(f => f.ajuste < 0)
  const exc = resumenExcepciones(lineas, t)
  const quien = participantes(inv, lineas)
  const suma = (arr, f) => arr.reduce((s, x) => s + f(x), 0)
  const tot = {
    sobLineas: sob.length, sobUds: suma(sob, f => f.ajuste), sobMonto: suma(sob, f => f.monto),
    falLineas: fal.length, falUds: suma(fal, f => -f.ajuste), falMonto: suma(fal, f => f.monto),
  }
  const contadas = lineas.filter(d => num(d.stock_fisico) !== null)
  const cuadran = contadas.filter(d => diferenciaDe(d) === 0)
  const sinContar = lineas.filter(d => num(d.stock_fisico) === null && !t.excepciones[d.id])
  const cats = inv.tipo_inventario === 'CICLICO' ? (inv.categorias_asignadas?.length ? inv.categorias_asignadas : [inv.categoria_asignada].filter(Boolean)) : null
  const nombres = arr => arr.join(', ') || '—'
  const sinCosto = sob.filter(f => !(f.costo > 0)).length

  const resumen = [
    ['Inventario', inv.id + (inv.es_prueba ? ' (PRUEBA: no se ingresa en BSALE)' : '')],
    ['Bodega', sucNombre], ['Tipo', inv.tipo_inventario === 'GENERAL' ? 'General' : t.alcance?.tipo === 'PARCIAL' ? 'Cíclico parcial' : 'Cíclico'],
    ['Categorías', cats ? cats.join(', ') : 'Todas'], ['Corte de stock', fechaHoraCL(inv.fecha_corte_stock)],
    ['Cuadratura con BSALE', t.control ? (t.control.cuadra ? 'Cuadra' : `Con diferencia explicada: ${t.control.excepcion?.motivo || ''}`) : 'Sin registrar'],
    ['Costos', t.costos ? `Reporte de BSALE del ${fechaCL(t.costos.fecha)}` : 'Maestro del ERP'], [],
    ['Contaron', nombres(quien.contaron)], ['Digitaron', nombres(quien.digitaron)], ['Recontaron', nombres(quien.recontaron)],
    ['Cerró', quien.cerro ? `${quien.cerro}${inv.fecha_cierre ? ' · ' + fechaCL(inv.fecha_cierre) : ''}` : 'Todavía no se cierra'], [],
    ['', 'Líneas', 'Unidades', 'Monto $'],
    ['Contadas', contadas.length, suma(contadas, d => num(d.stock_fisico)), Math.round(suma(contadas, d => num(d.stock_fisico) * costoDe(d)))],
    ['Cuadran', cuadran.length, suma(cuadran, d => num(d.stock_fisico)), Math.round(suma(cuadran, d => num(d.stock_fisico) * costoDe(d)))],
    ['Ajuste positivo (recepción de stock)', tot.sobLineas, tot.sobUds, tot.sobMonto],
    ['Ajuste negativo (consumo de stock)', tot.falLineas, tot.falUds, tot.falMonto],
    ['Neto', '', tot.sobUds - tot.falUds, tot.sobMonto - tot.falMonto],
    ['Sin contar', sinContar.length], ['Con reconteo por digitar (no van en el ajuste)', pendientes.length],
    ['No inventariado por excepción', exc.productos, exc.unidades, exc.valor], ['Sobrantes sin costo', sinCosto], [],
    ['Exportado por', usuario], ['Exportado el', fechaHoraCL(ahora)],
    ['El ajuste es conteo menos foto. No consulta BSALE: lo vendido después del corte ya está descontado allá.'],
  ]

  const inventario = [['SKU', 'Producto', 'Categoría', 'Foto', 'Conteo A', 'Conteo B', 'Reconteo', 'Final', 'Diferencia (unidades)', 'Costo unitario', 'Origen del costo', 'Diferencia ($)', 'Alerta', 'Causa', 'Resultado']]
  ordenarPlanillas(lineas, t).forEach(({ cat, lineas: ls }) => {
    const esFinal = formaPlanilla(t, cat) === FORMA_FINAL
    ls.forEach(d => {
      const dif = diferenciaDe(d), costo = costoDe(d)
      const rec = d.reconteo_completado ? num(d.reconteo_cantidad) ?? num(d.stock_fisico) : null
      inventario.push([d.sku, (d.hallazgo_inesperado ? '(+) ' : '') + (d.producto || d.sku), categoriaDe(d), num(d.stock_sistema) ?? 0,
        esFinal ? 'No aplica' : num(d.contador1_cantidad) ?? '', esFinal ? 'No aplica' : num(d.contador2_cantidad) ?? '', rec ?? '',
        num(d.stock_fisico) ?? '', dif ?? '', c4(costo), origenCosto(d, t), dif === null ? '' : Math.round(dif * costo), alertaLinea(d, t), causaDe(d, t), resultadoLinea(d, t)])
    })
  })

  const filaBsale = (f, costo) => [f.sku, f.producto, Math.abs(f.ajuste), costo, ' ', null, null, c4(f.costo), f.monto]
  const cabecera = [...COLUMNAS_BSALE, 'Costo de la foto', 'Total $']
  const anchos = [18, 48, 10, 13, 8, 10, 14, 15, 14]
  return {
    archivo: `Ajuste_BSALE_${inv.id}${inv.es_prueba ? '_PRUEBA' : ''}.xlsx`,
    totales: tot, pendientes: pendientes.length, sinContar: sinContar.length, sinCosto,
    hojas: [
      { nombre: '1 Resumen', filas: resumen, anchos: [46, 40, 14, 16] },
      { nombre: '2 Inventario', filas: inventario, anchos: [18, 50, 26, 9, 10, 10, 10, 9, 12, 13, 28, 14, 20, 30, 16] },
      { nombre: '3 Ajuste positivo', filas: [cabecera, ...sob.map(f => filaBsale(f, c4(f.costo)))], anchos },
      // En el consumo BSALE valoriza con el costo de sus lotes: la columna Costo Neto de la plantilla va en 0, como hasta ahora
      { nombre: '4 Ajuste negativo', filas: [cabecera, ...fal.map(f => filaBsale(f, 0))], anchos },
    ],
  }
}
