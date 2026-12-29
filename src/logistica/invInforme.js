// ═══════════════════════════════════════════════════════════════════
// invInforme.js — Datos del informe del inventario (D3 y D4)
// Outlet de Puertas · Módulo Logística
//
// Un solo informe, con los datos reales del documento: lo usan la pantalla, el
// PDF y el Excel. El jefe escribe solo lo que requiere explicación (causas,
// acciones, observaciones); el resto se completa solo. Los indicadores los
// calcula la Dirección. Funciones puras (pruebas/invInforme.test.js).
// ═══════════════════════════════════════════════════════════════════
import { leerToma, diferenciaDe, conDiferencia, costoDe, categoriaDe, fueraDeTolerancia, esReconteoPendiente } from './invPlanillas.js'
import { participantes } from './invParticipantes.js'
import { metricas, estadoRevision, REVISION } from './invReglas.js'
import { eriLineas, muestraAmbas, fechaInventario } from './invEri.js'
import { fechaCL, fechaHoraCL, cuandoHistorial, hoyCL } from './invFecha.js'

export const CAUSAS = ['Cruce de código o picking', 'Recepción mal registrada', 'Unidad de medida', 'Merma no registrada', 'Documento pendiente', 'Error de conteo', 'Producto inactivo o duplicado', 'Sin explicación']
export const SIN_EXPLICACION = 'Sin explicación'
const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
const suma = (ls, f) => ls.reduce((s, d) => s + f(d), 0)
export const informeDe = inv => leerToma(inv?.toma).informe || null
export const informeEnviado = inv => !!informeDe(inv)?.enviado_at

/** Causa de una línea: la del informe; si no hay, la del cruce confirmado o la observación antigua. */
export function causaDe(d, toma) {
  const c = leerToma(toma).informe?.causas?.[d?.id]
  if (c?.causa) return c.causa + (c.detalle ? `: ${c.detalle}` : '')
  if (d?.cruce_confirmado_con) return `${CAUSAS[0]}: con ${d.cruce_confirmado_con}`
  return String(d?.observacion || '').trim()
}
/** En qué terminó la línea (F10): cuadra; se corrigió al recontar; se ajusta; o se ajusta y queda en seguimiento. */
export function resultadoLinea(d, toma) {
  const t = leerToma(toma), dif = diferenciaDe(d)
  if (t.excepciones[d.id]) return 'No inventariado'
  if (dif === null || esReconteoPendiente(d)) return 'Pendiente'
  if (dif === 0) return d.reconteo_completado ? 'Corregido' : 'Cuadra'
  return t.informe?.causas?.[d.id]?.causa === SIN_EXPLICACION ? SIN_EXPLICACION : 'Confirmado'
}
/** Diferencias del documento, de mayor a menor monto. */
export const diferenciasOrdenadas = (lineas = [], toma = null) => (lineas || []).filter(d => conDiferencia(d) && !leerToma(toma).excepciones[d.id])
  .sort((a, b) => Math.abs(diferenciaDe(b) * costoDe(b)) - Math.abs(diferenciaDe(a) * costoDe(a)) || Math.abs(diferenciaDe(b)) - Math.abs(diferenciaDe(a)))

/** Qué falta para enviar el informe, en palabras. */
export function faltaInforme(informe, lineas = [], toma = null) {
  const difs = diferenciasOrdenadas(lineas, toma), f = []
  const sin = difs.filter(d => !informe?.causas?.[d.id]?.causa && !d.cruce_confirmado_con)
  if (sin.length) f.push(`la causa de ${sin.length} ${sin.length === 1 ? 'diferencia' : 'diferencias'}`)
  const acc = (informe?.acciones || []).filter(a => a.accion?.trim())
  if (difs.length && !acc.length) f.push('al menos una acción correctiva')
  if (acc.some(a => !a.responsable?.trim() || !a.plazo)) f.push('responsable y plazo en cada acción')
  return f
}

/** Resultado de cada línea recontada: Corregido (era error de conteo) o Confirmado (se ajusta). */
export function reconteos(lineas = [], toma = null) {
  return (lineas || []).filter(d => d?.reconteo_completado && (num(d.contador1_cantidad) !== null || num(d.contador2_cantidad) !== null || num(d.reconteo_cantidad) > 0)).map(d => {
    const antes = num(d.contador2_cantidad) !== null ? `A ${d.contador1_cantidad ?? '—'} / B ${d.contador2_cantidad}` : num(d.contador1_cantidad)
    const obligatorio = (num(d.contador2_cantidad) !== null && num(d.contador1_cantidad) !== num(d.contador2_cantidad)) || fueraDeTolerancia(d, d.contador1_cantidad)
    return { id: d.id, sku: d.sku, producto: d.producto, foto: num(d.stock_sistema) ?? 0, antes, reconteo: num(d.reconteo_cantidad) ?? num(d.stock_fisico), por: d.reconteo_by || '',
      tipo: leerToma(toma).movimientos?.[d.id] ? 'Se movió durante el conteo' : obligatorio ? 'Obligatorio' : d.reconteo_solicitado_por ? `Lo pidió ${d.reconteo_solicitado_por}` : 'Pedido por el jefe',
      resultado: diferenciaDe(d) === 0 ? 'Corregido: cuadra' : 'Confirmado: se ajusta' }
  })
}

/** Hora de la última vez que el documento pasó a un estado. */
const horaDe = (inv, estado) => { const h = [...(inv?.historial_estados || [])].reverse().find(x => x.estado === estado && !x.tipo); return h ? cuandoHistorial(h) : '—' }

/**
 * Datos completos del informe. respaldo: {ajuste, consumo} con {folio, fecha,
 * monto, unidades} de BSALE. cierre: resultado de evaluarCierre (respaldos).
 */
export function datosInforme({ inv = {}, lineas = [], sucNombre = '', cierre = null, unidadesBsale = {} } = {}) {
  const t = leerToma(inv.toma), m = metricas(lineas), p = participantes(inv, lineas), fecha = fechaInventario(inv)
  const contadas = lineas.filter(d => diferenciaDe(d) !== null), cuadran = contadas.filter(d => diferenciaDe(d) === 0)
  const falt = contadas.filter(d => diferenciaDe(d) < 0), sob = contadas.filter(d => diferenciaDe(d) > 0)
  const sinContar = lineas.filter(d => diferenciaDe(d) === null)
  const val = d => (num(d.stock_fisico) || 0) * costoDe(d), dif = d => diferenciaDe(d) * costoDe(d)
  const e = eriLineas(lineas, fecha)
  const noms = a => a.join(', ') || '—'
  const inf = t.informe || null, eRev = estadoRevision(inv, hoyCL())
  const fuente = (doc, ls, montoErp) => {
    const folio = inv[`${doc}_folio_bsale`], monto = num(inv[`${doc}_doc_monto`]), hay = !!inv[`${doc}_fecha`]
    const uds = suma(ls, d => Math.abs(diferenciaDe(d))), udsB = num(unidadesBsale?.[doc])
    return { nombre: doc === 'ajuste' ? 'Recepción de stock (sobrantes)' : 'Consumo de stock (faltantes)', aplica: ls.length > 0, uds, monto: Math.round(montoErp), hay, folio: folio || '', fecha: inv[`${doc}_fecha`] || null, montoBsale: monto, udsBsale: udsB,
      dif: monto === null ? null : Math.round(monto - montoErp), estado: !ls.length ? 'No aplica' : inv.ajuste_sin_movimiento ? 'Excepción' : !hay ? 'Falta registrar' : monto === null ? 'Registrado' : Math.abs(monto - montoErp) <= Math.max(1, uds) ? 'Cuadra' : 'Difiere' }
  }
  return {
    titulo: `Informe del inventario ${inv.id || ''}`, id: inv.id, bodega: sucNombre, esPrueba: !!inv.es_prueba,
    identificacion: [
      ['Documento', inv.id], ['Bodega', sucNombre], ['Tipo', inv.tipo_inventario === 'GENERAL' ? 'General' : t.alcance?.tipo === 'PARCIAL' ? (t.alcance.modo === 'AUDITORIA' ? `Auditoría de ${t.origen?.inventario || ''}` : 'Cíclico parcial') : 'Cíclico'],
      ['Categorías', inv.tipo_inventario === 'GENERAL' ? 'Todas' : (inv.categorias_asignadas?.length ? inv.categorias_asignadas : [inv.categoria_asignada]).filter(Boolean).join(', ')],
      ['Fecha del conteo', fechaCL(fecha)], ['Corte de stock', fechaHoraCL(inv.fecha_corte_stock)],
      ['Cuadratura con BSALE', !t.control ? 'Sin registrar' : t.control.cuadra ? 'Cuadra' : `Con diferencia explicada: ${t.control.excepcion?.motivo || ''}`],
      ['Inicio del conteo', horaDe(inv, 'EN_CONTEO')], ['Fin del conteo', horaDe(inv, 'CONCILIACION')], ['Cierre', horaDe(inv, 'CERRADO')],
      ['Contaron', noms(p.contaron)], ['Digitaron', noms(p.digitaron)], ['Recontaron', noms(p.recontaron)],
      ...(p.autorizo ? [['Autorizó antes del cierre', `${p.autorizo}${t.autorizacion?.comentario ? ': ' + t.autorizacion.comentario : ''}`]] : []), ['Cerró', p.cerro || '—'],
    ],
    resultados: [
      ['Contados', contadas.length, suma(contadas, d => num(d.stock_fisico) || 0), Math.round(suma(contadas, val))], ['Cuadran', cuadran.length, suma(cuadran, d => num(d.stock_fisico) || 0), Math.round(suma(cuadran, val))],
      ['Faltantes', falt.length, suma(falt, diferenciaDe), Math.round(suma(falt, dif))], ['Sobrantes', sob.length, suma(sob, diferenciaDe), Math.round(suma(sob, dif))],
      ['Neto', falt.length + sob.length, suma([...falt, ...sob], diferenciaDe), Math.round(suma([...falt, ...sob], dif))],
      ...(sinContar.length ? [['Sin contar o por excepción', sinContar.length, suma(sinContar, d => num(d.stock_sistema) || 0), Math.round(suma(sinContar, d => (num(d.stock_sistema) || 0) * costoDe(d)))]] : []),
    ],
    metricas: m, eri: { oficial: e.oficial, limpio: e.limpio, ambas: muestraAmbas(fecha), cero: e.cero },
    diferencias: diferenciasOrdenadas(lineas, t).map(d => ({ id: d.id, sku: d.sku, producto: d.producto, categoria: categoriaDe(d), foto: num(d.stock_sistema) ?? 0, final: num(d.stock_fisico), dif: diferenciaDe(d), monto: Math.round(dif(d)), causa: causaDe(d, t) })),
    reconteos: reconteos(lineas, t),
    cuadre: [fuente('ajuste', sob, suma(sob, dif)), fuente('consumo', falt, Math.abs(suma(falt, dif)))],
    respaldos: (cierre?.items || []).map(i => ({ l: i.l, ok: i.ok, aplica: i.aplica, d: !i.aplica ? 'No aplica' : i.ok ? (i.archivos?.[0]?.nombre || i.fuente || 'Listo') : 'Falta' })),
    historial: (inv.historial_estados || []).map(h => ({ cuando: cuandoHistorial(h), que: h.tipo || h.estado, quien: h.usuario || '', motivo: h.motivo || '', h })),
    revision: t.revision ? { estado: REVISION[eRev]?.l || '', razones: t.revision.razones || [], eventos: t.revision.eventos || [], vence: t.revision.vence } : null,
    informe: inf ? { enviado: inf.enviado_at || null, por: inf.enviado_por || inf.por || '', acciones: (inf.acciones || []).filter(a => a.accion?.trim()), observaciones: inf.observaciones || '', retro: inf.retro || '' } : null,
  }
}
