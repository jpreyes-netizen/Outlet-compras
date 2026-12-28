// ═══════════════════════════════════════════════════════════════════════════
// INTEGRACIÓN OC (ERP Compras) ↔ RECEPCIÓN (Logística)
// Módulo compartido — importado por LogisticaApp. NO modifica App.jsx.
//
// Contrato con Compras (espejo del flujo moderno de OCDetView/guardarRecepcion):
//  · recepciones        {id,oc_id,tipo,numero_doc,fecha,monto,moneda,notas,registrado_por}
//  · recepciones_items  {id,recepcion_id,oc_item_id,sku,producto,cantidad}
//  · firmas             {id,oc_id,usuario_id,nombre_usuario,rol_usuario,accion,firma_digital,fecha,hora}
//  · ordenes_compra     estado → 'Recibida OK' (≥100%) / 'Recibida parcial' (>0%),
//                       fase_actual (Importación=11 / Nacional=6 → paso 'Cierre'), fecha_real_recepcion,
//                       recepcion_cuadrada, recepcion_forzada — misma matemática que Compras:
//                       solo tipos 'guia' y 'guia_factura' acumulan unidades por SKU.
// ═══════════════════════════════════════════════════════════════════════════
import { supabase } from '../supabase'
import { uid, hoy, hora } from './constants'
// 03-nov-2026: el SKU se compara sin espacios ni mayúsculas (una OC con " 7641..." dejaba líneas "fuera de OC" sin espejar)
const ns = (x) => String(x ?? '').trim().toUpperCase()

export const ESTADOS_ARRIBO = ['Despacho nac.', 'Transporte', 'Internación']
export const PUEDE_RECEPCIONAR_OC = ['admin', 'jefe_bodega', 'coordinador', 'jefe_sucursal']
const TIPOS_QUE_SUMAN = ['guia', 'guia_factura']

// Logística usa TIPOS_DOC_REC=['Guia','Factura','Boleta','Otro'] → enum de Compras.
// 'Factura' se mapea a 'guia_factura' para que las unidades cuenten en el acumulado
// (en Compras, tipo 'factura' pura no suma unidades — es solo documento de cobro).
export const mapTipoDocACompras = (t) => {
  const s = (t || '').toLowerCase()
  return s.includes('fact') ? 'guia_factura' : 'guia'
}

// ── Acumulado ya recibido por SKU de una OC (misma lógica que Compras) ──────
async function fetchAcumuladoOC(ocId) {
  const { data: recs, error: e1 } = await supabase.from('recepciones')
    .select('id,tipo').eq('oc_id', ocId).in('tipo', TIPOS_QUE_SUMAN)
  if (e1) throw e1
  const ids = (recs || []).map(r => r.id)
  if (!ids.length) return {}
  const { data: items, error: e2 } = await supabase.from('recepciones_items')
    .select('recepcion_id,sku,cantidad').in('recepcion_id', ids)
  if (e2) throw e2
  const acc = {}
  ;(items || []).forEach(i => { acc[ns(i.sku)] = (acc[ns(i.sku)] || 0) + Number(i.cantidad || 0) })
  return acc
}

// ── Arribos programados: OCs en camino + parciales con saldo pendiente ──────
// Criterio "todo lo activo" (decisión JP, alineado al módulo Tránsito de Compras):
// se excluyen cerradas/rechazadas/pendientes de directorio/Recibida OK, y también
// Dividida/Fusionada (OCs muertas — sus ítems viven en otra OC; recepcionar contra
// ellas corrompería el flujo). 'Recibida parcial' se mantiene solo con saldo > 0.
const ESTADOS_EXCLUIDOS = ['Cerrada','Rechazada','Anulada','Borrador','Pend. Dir. Negocios','Pend. Dir. Finanzas','Recibida OK','Dividida','Fusionada']

export async function fetchArribosOC() {
  const [{ data: ocs, error: e1 }, { data: provs }] = await Promise.all([
    supabase.from('ordenes_compra')
      .select('id,estado,tipo_oc,fecha_estimada,fecha_creacion,proveedor_id,total_clp,total_usd,fecha_real_recepcion')
      .not('estado', 'in', '("' + ESTADOS_EXCLUIDOS.join('","') + '")')
      .order('fecha_estimada', { ascending: true, nullsFirst: false }),
    supabase.from('proveedores').select('id,nombre'),
  ])
  if (e1) throw e1
  if (!ocs || !ocs.length) return []
  const provMap = {}
  ;(provs || []).forEach(p => { provMap[p.id] = p.nombre })

  const ocIds = ocs.map(o => o.id)
  const [{ data: allItems, error: e2 }, { data: recs }] = await Promise.all([
    supabase.from('oc_items')
      .select('id,oc_id,sku,producto,cantidad_pedida,costo_unitario').in('oc_id', ocIds),
    supabase.from('recepciones').select('id,oc_id,tipo').in('oc_id', ocIds).in('tipo', TIPOS_QUE_SUMAN),
  ])
  if (e2) throw e2
  const recIds = (recs || []).map(r => r.id)
  let recItems = []
  if (recIds.length) {
    const { data } = await supabase.from('recepciones_items')
      .select('recepcion_id,sku,cantidad').in('recepcion_id', recIds)
    recItems = data || []
  }
  const recPorOC = {}
  ;(recs || []).forEach(r => { recPorOC[r.id] = r.oc_id })
  const accPorOC = {} // {oc_id: {sku: cant}}
  recItems.forEach(ri => {
    const ocId = recPorOC[ri.recepcion_id]
    if (!ocId) return
    accPorOC[ocId] = accPorOC[ocId] || {}
    accPorOC[ocId][ns(ri.sku)] = (accPorOC[ocId][ns(ri.sku)] || 0) + Number(ri.cantidad || 0)
  })

  const hoyStr = hoy()
  return ocs.map(oc => {
    const acc = accPorOC[oc.id] || {}
    const items = (allItems || []).filter(i => i.oc_id === oc.id).map(i => {
      const recibido = acc[ns(i.sku)] || 0
      return {
        oc_item_id: i.id, sku: i.sku, producto: i.producto,
        cantidad_pedida: Number(i.cantidad_pedida || 0),
        costo_unitario: Number(i.costo_unitario || 0),
        recibido, pendiente: Math.max(0, Number(i.cantidad_pedida || 0) - recibido),
      }
    })
    const totalPedido = items.reduce((s, i) => s + i.cantidad_pedida, 0)
    const totalRecibido = items.reduce((s, i) => s + i.recibido, 0)
    const totalPendiente = items.reduce((s, i) => s + i.pendiente, 0)
    const diasAtraso = oc.fecha_estimada && oc.fecha_estimada < hoyStr
      ? Math.round((new Date(hoyStr + 'T12:00:00') - new Date(oc.fecha_estimada + 'T12:00:00')) / 86400000)
      : 0
    return {
      oc, proveedorNombre: provMap[oc.proveedor_id] || oc.proveedor_id || '—',
      items, totalPedido, totalRecibido, totalPendiente,
      pct: totalPedido > 0 ? Math.min(totalPendiente > 0 ? 99 : 100, Math.round(totalRecibido / totalPedido * 100)) : 0,
      diasAtraso, esParcial: oc.estado === 'Recibida parcial',
      enCamino: ESTADOS_ARRIBO.includes(oc.estado) || oc.estado === 'Recibida parcial',
    }
  }).filter(a => !a.esParcial || a.totalPendiente > 0) // parciales solo si les queda saldo
}

// ── Validación anti-sobre-recepción (misma regla que Compras) ───────────────
// items: [{sku, cantidad}]
export async function validarRecepcionContraOC(ocId, items) {
  const { data: oc, error: e1 } = await supabase.from('ordenes_compra')
    .select('id,estado').eq('id', ocId).maybeSingle()
  if (e1) return { ok: false, error: e1.message }
  if (!oc) return { ok: false, error: `La OC "${ocId}" no existe en el ERP — revisa el campo Orden de compra` }
  const { data: ocItems, error: e2 } = await supabase.from('oc_items')
    .select('sku,producto,cantidad_pedida').eq('oc_id', ocId)
  if (e2) return { ok: false, error: e2.message }
  const acc = await fetchAcumuladoOC(ocId)
  const porSku = {}
  ;(ocItems || []).forEach(i => { porSku[ns(i.sku)] = i })
  const errores = []
  for (const it of items) {
    const ref = porSku[ns(it.sku)]
    if (!ref) { errores.push(`${it.sku}: no pertenece a la OC ${ocId}`); continue }
    const pend = Number(ref.cantidad_pedida || 0) - (acc[ns(it.sku)] || 0)
    if (Number(it.cantidad || 0) > pend) {
      errores.push(`${ref.producto || it.sku}: recibiendo ${it.cantidad}, pendiente ${pend}`)
    }
  }
  return errores.length ? { ok: false, error: 'Sobre-recepción — ' + errores.join(' · ') } : { ok: true }
}

// ── Informe de discrepancias vs OC (llegó / faltante / exceso) ───────────────
// items: [{sku, producto, cantidad}] de ESTA recepción, ANTES de insertarla en
// Compras (el acumulado previo no la incluye). Estado por línea según el saldo
// GLOBAL de la OC tras esta entrega: completo (0) / faltante (>0) / exceso (<0).
// Nunca lanza: ante error devuelve null (el informe es mejor-esfuerzo, la
// recepción no se bloquea por él).
export async function generarInformeOC(ocId, items) {
  try {
    const { data: ocItems, error: e1 } = await supabase.from('oc_items')
      .select('sku,producto,cantidad_pedida').eq('oc_id', ocId)
    if (e1 || !ocItems?.length) return null
    const acc = await fetchAcumuladoOC(ocId)
    const ahora = {}
    ;(items || []).forEach(it => { ahora[ns(it.sku)] = (ahora[ns(it.sku)] || 0) + Number(it.cantidad || 0) })

    const lineas = ocItems.map(i => {
      const pedido   = Number(i.cantidad_pedida || 0)
      const previo   = acc[ns(i.sku)] || 0
      const recAhora = ahora[ns(i.sku)] || 0
      const saldo    = pedido - previo - recAhora
      return {
        sku: i.sku, producto: i.producto || i.sku,
        pedido, recibido_previo: previo, recibido_ahora: recAhora, saldo,
        estado: saldo < 0 ? 'exceso' : saldo === 0 ? 'completo' : 'faltante',
      }
    })
    const fueraOC = (items || []).filter(it => !ocItems.some(i => ns(i.sku) === ns(it.sku)))
      .map(it => ({ sku: it.sku, producto: it.producto || it.sku, cantidad: Number(it.cantidad || 0) }))

    const completas = lineas.filter(l => l.estado === 'completo').length
    const faltantes = lineas.filter(l => l.saldo > 0)
    const excesos   = lineas.filter(l => l.saldo < 0)
    const udsFaltan = faltantes.reduce((s, l) => s + l.saldo, 0)
    const udsExceso = excesos.reduce((s, l) => s - l.saldo, 0)

    const partes = [`${completas}/${lineas.length} líneas completas`]
    if (faltantes.length) partes.push(`faltan ${udsFaltan} uds (${faltantes.length} SKU)`)
    if (excesos.length)   partes.push(`exceso ${udsExceso} uds (${excesos.length} SKU)`)
    if (fueraOC.length)   partes.push(`${fueraOC.length} SKU fuera de OC`)

    return {
      oc_id: ocId, generado_at: new Date().toISOString(),
      lineas, fuera_oc: fueraOC,
      resumen: {
        total_lineas: lineas.length, completas,
        faltantes: faltantes.length, excesos: excesos.length,
        uds_faltantes: udsFaltan, uds_exceso: udsExceso,
        texto: partes.join(' · '),
      },
    }
  } catch (e) { console.error('[generarInformeOC]', e); return null }
}

// Vínculo de vuelta Logística → Compras. Mejor esfuerzo: si falla, el vínculo
// principal (recepciones.log_recepcion_id) ya existe y la app lo reconoce igual.
async function marcarVueltaCompras(logRecId, comprasRecId) {
  try {
    await supabase.from('log_recepciones').update({ compras_recepcion_id: comprasRecId })
      .eq('id', logRecId).is('compras_recepcion_id', null)
  } catch (e) { console.error('[vueltaCompras]', e) }
}

// ── Espejo completo hacia Compras ───────────────────────────────────────────
// items: [{sku, producto, cantidad}] · Devuelve {pct, estado}
export async function registrarRecepcionEnCompras({ ocId, tipoDoc, numeroDoc, fecha, items, cu, rolLabel, notas, archivoUrl = null, archivoNombre = null, logRecId = null, resumenInforme = null, permitirDiferencias = false }) {
  const { data: oc, error: e0 } = await supabase.from('ordenes_compra')
    .select('id,estado,tipo_oc,fecha_real_recepcion').eq('id', ocId).single()
  if (e0) throw new Error(`OC ${ocId}: ${e0.message}`)
  const { data: ocItems, error: e1 } = await supabase.from('oc_items')
    .select('id,sku,producto,cantidad_pedida').eq('oc_id', ocId)
  if (e1) throw e1
  const acc = await fetchAcumuladoOC(ocId)

  // Revalidación defensiva. Con permitirDiferencias (el usuario YA confirmó el
  // excedente/faltante en la UI) no se lanza: los SKU ajenos a la OC quedan
  // fuera del espejo (registrados en la nota) y los excesos pasan tal cual.
  const porSku = {}
  ;(ocItems || []).forEach(i => { porSku[ns(i.sku)] = i })
  const fueraOC = []
  for (const it of items) {
    const ref = porSku[ns(it.sku)]
    if (!ref) {
      if (!permitirDiferencias) throw new Error(`${it.sku} no pertenece a la OC ${ocId}`)
      fueraOC.push(it); continue
    }
    const pend = Number(ref.cantidad_pedida || 0) - (acc[ns(it.sku)] || 0)
    if (Number(it.cantidad || 0) > pend && !permitirDiferencias)
      throw new Error(`${it.sku}: recibiendo ${it.cantidad}, pendiente ${pend}`)
  }
  const itemsOC = items.filter(it => porSku[ns(it.sku)])
  // Nada que espejar: TODOS los SKU son ajenos a esta OC. La recepción queda
  // en Logística; en Compras no se crea una recepción vacía.
  if (!itemsOC.length) return { sinCoincidencias: true, fueraOC: fueraOC.length, estado: 'sin coincidencias con la OC', pct: null }

  const notaFuera = fueraOC.length
    ? ` · [Fuera de OC, no espejado: ${fueraOC.map(f => `${f.sku}×${f.cantidad}`).join(', ')}]`
    : ''
  const tipo = mapTipoDocACompras(tipoDoc)
  const totalCant = itemsOC.reduce((s, i) => s + Number(i.cantidad || 0), 0)

  // ── Anti-duplicado: si la analista ya registró este documento en la OC,
  //    NO se crea una gemela — se vincula la existente y se sale. Evita
  //    duplicar cantidades en el acumulado de la OC.
  const escRx = (t) => String(t||'').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const nd = (numeroDoc||'').trim()
  if (nd) {
    const { data: prevs } = await supabase.from('recepciones')
      .select('id, numero_doc, log_recepcion_id, archivo_url').eq('oc_id', ocId)
    const dup = (prevs||[]).find(p => {
      const pd = (p.numero_doc||'').trim(); if (!pd) return false
      return new RegExp(`(^|[^0-9])${escRx(nd)}([^0-9]|$)`).test(pd)
          || new RegExp(`(^|[^0-9])${escRx(pd)}([^0-9]|$)`).test(nd)
    })
    if (dup) {
      const patch = {}
      if (logRecId && !dup.log_recepcion_id) patch.log_recepcion_id = logRecId
      if (archivoUrl && !dup.archivo_url) { patch.archivo_url = archivoUrl; patch.archivo_nombre = archivoNombre }
      if (Object.keys(patch).length) await supabase.from('recepciones').update(patch).eq('id', dup.id)
      // 07-dic-2026: vínculo también de vuelta (antes solo quedaba Compras → Logística)
      if (patch.log_recepcion_id) await marcarVueltaCompras(logRecId, dup.id)
      return { yaRegistrada: true, numeroExistente: dup.numero_doc, estado: 'ya registrada', pct: null }
    }
  }

  // 1 · Cabecera en recepciones
  const recId = uid()
  const { error: eR } = await supabase.from('recepciones').insert({
    id: recId, oc_id: ocId, tipo, numero_doc: (numeroDoc || 'S/N').trim(),
    fecha: fecha, monto: null, moneda: null,
    archivo_url: archivoUrl, archivo_nombre: archivoNombre, log_recepcion_id: logRecId,
    notas: (notas ? `[Logística] ${notas}` : '[Logística] Recepción registrada desde el módulo Logística') + notaFuera,
    registrado_por: cu?.id || null,
  })
  if (eR) throw eR
  // 07-dic-2026: la recepción de Logística también apunta a la de Compras. Sin
  // esto, 147 recepciones sí vinculadas se veían "sin vínculo" en la lista y en
  // Conciliación OC, y no se distinguían de las que de verdad no tienen OC.
  if (logRecId) await marcarVueltaCompras(logRecId, recId)

  // 2 · Detalle por SKU
  const rows = itemsOC.map(it => ({
    id: uid(), recepcion_id: recId,
    oc_item_id: porSku[ns(it.sku)]?.id || null,
    sku: String(it.sku ?? '').trim(), producto: it.producto || porSku[ns(it.sku)]?.producto || it.sku,
    cantidad: Number(it.cantidad || 0),
  }))
  const { error: eI } = await supabase.from('recepciones_items').insert(rows)
  if (eI) throw eI

  // 3 · Firma en el timeline de la OC
  const labelTipo = tipo === 'guia_factura' ? 'Guía+Factura' : 'Guía'
  const { error: eF } = await supabase.from('firmas').insert({
    id: uid(), oc_id: ocId, usuario_id: cu?.id || null,
    nombre_usuario: cu?.nombre || 'Logística', rol_usuario: rolLabel || 'Logística',
    accion: `${labelTipo} #${(numeroDoc || 'S/N').trim()} registrada desde Logística: ${totalCant} uds · ${itemsOC.length} SKU(s)` + (fueraOC.length ? ` (+${fueraOC.length} SKU fuera de OC, no espejados)` : '') + (resumenInforme ? ` — ${resumenInforme}` : ''),
    firma_digital: cu?.firma_digital || null, fecha: hoy(), hora: hora(),
  })
  if (eF) throw eF

  // 4 · Recalcular acumulado → estado de la OC (misma matemática que Compras)
  const nuevoAcc = { ...acc }
  itemsOC.forEach(it => { nuevoAcc[ns(it.sku)] = (nuevoAcc[ns(it.sku)] || 0) + Number(it.cantidad || 0) })
  const totalPedido = (ocItems || []).reduce((s, i) => s + Number(i.cantidad_pedida || 0), 0)
  const totalRecibido = Object.values(nuevoAcc).reduce((s, v) => s + v, 0)
  const pct = totalPedido > 0 ? totalRecibido / totalPedido * 100 : 0
  const esImp = oc.tipo_oc === 'Importación'
  let up = null
  // fase_actual apunta al paso EN CURSO. Recibida ⇒ queda pendiente 'Cierre':
  // FN[6]='Cierre' (7 fases) · FI[11]='Cierre' (12 fases). El 13 anterior se
  // salía del arreglo y pintaba la barra completa: una OC recibida se veía cerrada.
  if (pct >= 100) up = { estado: 'Recibida OK', fase_actual: esImp ? 11 : 6, fecha_real_recepcion: fecha, recepcion_cuadrada: true, recepcion_forzada: false }
  else if (pct > 0) up = { estado: 'Recibida parcial', fase_actual: esImp ? 11 : 6, fecha_real_recepcion: oc.fecha_real_recepcion || fecha, recepcion_cuadrada: false }
  if (up) {
    const { error: eU } = await supabase.from('ordenes_compra').update(up).eq('id', ocId)
    if (eU) throw eU
  }
  return { pct: Math.round(pct), estado: up ? up.estado : oc.estado }
}

// ═══════════════════════════════════════════════════════════════════════════
// VÍNCULO POSTERIOR · recepción ya registrada → OC creada después (07-dic-2026)
// La mercadería llega sin OC; la OC se emite después. Aquí se buscan las OC
// candidatas y se sugiere el par de cada línea; el vínculo lo hace la función
// fn_log_vincular_recepcion_oc en una sola transacción (no toca stock ni BSALE).
// ═══════════════════════════════════════════════════════════════════════════
export const ESTADOS_OC_APROBACION = ['Borrador', 'Pend. Dir. Negocios', 'Proyectar costeo', 'Pend. Dir. Finanzas']
// Sin saldo que recibir o sin efecto: no son candidatas
const ESTADOS_OC_NO_CANDIDATAS = ['Cerrada', 'Anulada', 'Rechazada', 'Dividida', 'Fusionada', 'Recibida OK']

export const esRecepcionProveedor = (r) => ['proveedor_nacional', 'proveedor_internacional'].includes(r?.tipo_recepcion)
// vinculadaCompras: true si existe la recepción en Compras que apunta a esta (vínculo en el otro sentido)
export const recepcionSinOC = (r, vinculadaCompras = false) =>
  esRecepcionProveedor(r) && !r?.compras_recepcion_id && !vinculadaCompras &&
  r?.estado !== 'rechazado' && r?.estado !== 'anulada'
export const esSkuManual = (s) => { const u = ns(s); return !u || u.startsWith('MANUAL-') || u === 'SIN COD' }
export const esSkuProvisional = (s) => /^(NUEVO|INSUMO|MANUAL)-/i.test(String(s ?? '').trim())

// Recepciones de Compras que apuntan a recepciones de Logística (ids en lotes de 100)
export async function fetchLogVinculadas(logIds) {
  const set = new Set()
  for (let i = 0; i < logIds.length; i += 100) {
    const { data, error } = await supabase.from('recepciones')
      .select('log_recepcion_id').in('log_recepcion_id', logIds.slice(i, i + 100))
    if (error) throw error
    ;(data || []).forEach(r => r.log_recepcion_id && set.add(r.log_recepcion_id))
  }
  return set
}

// ── Comparación de textos ──────────────────────────────────────────────────
const sinTildes = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const tokens = (t, stop) => sinTildes(t).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(/\s+/)
  .filter(w => w && !(stop && stop.has(w)))
const jaccard = (a, b) => {
  const A = new Set(a), B = new Set(b)
  if (!A.size || !B.size) return 0
  let i = 0; A.forEach(x => { if (B.has(x)) i++ })
  return i / (A.size + B.size - i)
}
const STOP_PROV = new Set(['SPA', 'LTDA', 'LIMITADA', 'SA', 'S', 'A', 'EIRL', 'CIA', 'Y', 'E', 'DE', 'LA', 'EL', 'LOS', 'LAS', 'DEL',
  'SOC', 'SOCIEDAD', 'COMERCIAL', 'COMERCIALIZADORA', 'DISTRIBUIDORA', 'IMPORTADORA', 'EXPORTADORA', 'INVERSIONES',
  'CO', 'LTD', 'CHILE', 'EMPRESA', 'EMPRESAS', 'INDUSTRIAL'])
// 0..1 · el nombre libre que escribe bodega contra el maestro de proveedores de Compras
export const simProveedor = (a, b) => {
  const ta = tokens(a, STOP_PROV), tb = tokens(b, STOP_PROV)
  if (!ta.length || !tb.length) return 0
  const A = new Set(ta), B = new Set(tb)
  const contenido = [...A].every(x => B.has(x)) || [...B].every(x => A.has(x))
  return Math.max(jaccard(ta, tb), contenido ? 0.9 : 0)
}
const simProducto = (a, b) => jaccard(tokens(a), tokens(b))
const casi = (a, b, tol) => a > 0 && b > 0 && Math.abs(a - b) / b <= tol

// ── Sugerencia de pares línea recibida → línea de la OC ────────────────────
// 1º SKU idéntico. 2º para el resto (típico: OC con SKU manual escrito a mano):
// cantidad + costo + nombre, uno a uno, el par más parecido primero.
// recItems: [{id, sku, producto, cantidad, costo_unitario}]
// lineas:   [{id, sku, producto, cantidad_pedida, costo_unitario, pendiente}]
export function sugerirMapeo(recItems, lineas) {
  const out = {}
  const usadasSug = new Set()
  const porSku = {}
  lineas.forEach(l => { const k = ns(l.sku); if (k && !esSkuManual(l.sku) && !porSku[k]) porSku[k] = l })
  ;(recItems || []).forEach(it => {
    const l = porSku[ns(it.sku)]
    if (ns(it.sku) && l) out[it.id] = { oc_item_id: l.id, metodo: 'sku', score: 1 }
  })
  const libres = (recItems || []).filter(it => !out[it.id])
  const pares = []
  libres.forEach(it => {
    const cant = Number(it.cantidad || 0), costo = Number(it.costo_unitario || 0)
    lineas.forEach(l => {
      if (Object.values(out).some(o => o.oc_item_id === l.id && o.metodo === 'sku')) return
      const pend = Number(l.pendiente || 0), ped = Number(l.cantidad_pedida || 0), cl = Number(l.costo_unitario || 0)
      let s = 0
      if (cant > 0 && cant === pend) s += 0.35
      else if (cant > 0 && cant === ped) s += 0.3
      else if (casi(cant, pend || ped, 0.1)) s += 0.15
      if (casi(costo, cl, 0.01)) s += 0.35
      else if (casi(costo, cl, 0.05)) s += 0.2
      s += 0.3 * simProducto(it.producto, l.producto)
      if (esSkuManual(l.sku)) s += 0.05
      else if (ns(l.sku) !== ns(it.sku)) s -= 0.2   // la OC tiene otro SKU real: probablemente es otro producto
      if (s >= 0.45) pares.push({ it, l, s })
    })
  })
  pares.sort((a, b) => b.s - a.s)
  pares.forEach(({ it, l, s }) => {
    if (out[it.id] || usadasSug.has(l.id)) return
    usadasSug.add(l.id)
    out[it.id] = { oc_item_id: l.id, metodo: 'sugerido', score: Math.round(s * 100) / 100 }
  })
  return (recItems || []).map(it => {
    const m = out[it.id]
    const l = m && lineas.find(x => x.id === m.oc_item_id)
    const homologar = !!(l && esSkuManual(l.sku) && ns(it.sku) && !esSkuProvisional(it.sku) && ns(l.sku) !== ns(it.sku)
      && !lineas.some(x => x.id !== l.id && ns(x.sku) === ns(it.sku)))
    return { log_item_id: it.id, oc_item_id: m ? m.oc_item_id : null, metodo: m ? m.metodo : null, score: m ? m.score : 0, homologar }
  })
}

// ── OC candidatas para una recepción ya registrada ─────────────────────────
// Trae las OC con saldo (incluidas las en aprobación, que se muestran pero no
// se pueden elegir), con lo pendiente por línea (misma matemática de Compras:
// guías por SKU) y la sugerencia de pares ya calculada.
export async function fetchOCsCandidatas(rec, recItems) {
  const [{ data: ocs, error: e1 }, { data: provs }] = await Promise.all([
    supabase.from('ordenes_compra')
      .select('id,estado,tipo_oc,fecha_creacion,fecha_estimada,proveedor_id,total_clp,total_usd,reaprobacion_pendiente')
      .is('deleted_at', null)
      .not('estado', 'in', '("' + ESTADOS_OC_NO_CANDIDATAS.join('","') + '")')
      .order('fecha_creacion', { ascending: false }).limit(400),
    supabase.from('proveedores').select('id,nombre'),
  ])
  if (e1) throw e1
  if (!ocs?.length) return []
  const provMap = {}
  ;(provs || []).forEach(p => { provMap[p.id] = p.nombre })

  const ocIds = ocs.map(o => o.id)
  let items = [], recs = []
  for (let i = 0; i < ocIds.length; i += 100) {
    const ids = ocIds.slice(i, i + 100)
    const [{ data: it, error: e2 }, { data: rc, error: e3 }] = await Promise.all([
      supabase.from('oc_items').select('id,oc_id,sku,producto,cantidad_pedida,costo_unitario').in('oc_id', ids),
      supabase.from('recepciones').select('id,oc_id').in('oc_id', ids).in('tipo', TIPOS_QUE_SUMAN),
    ])
    if (e2) throw e2
    if (e3) throw e3
    items = items.concat(it || []); recs = recs.concat(rc || [])
  }
  const recOC = {}
  recs.forEach(r => { recOC[r.id] = r.oc_id })
  const acc = {} // {oc_id: {sku: cant}}
  const recIds = recs.map(r => r.id)
  for (let i = 0; i < recIds.length; i += 100) {
    const { data, error } = await supabase.from('recepciones_items')
      .select('recepcion_id,sku,cantidad').in('recepcion_id', recIds.slice(i, i + 100))
    if (error) throw error
    ;(data || []).forEach(ri => {
      const o = recOC[ri.recepcion_id]; if (!o) return
      acc[o] = acc[o] || {}
      acc[o][ns(ri.sku)] = (acc[o][ns(ri.sku)] || 0) + Number(ri.cantidad || 0)
    })
  }

  const recFecha = rec?.fecha_recepcion ? new Date(rec.fecha_recepcion + 'T12:00:00') : null
  return ocs.map(oc => {
    const a = acc[oc.id] || {}
    const lineas = items.filter(i => i.oc_id === oc.id).map(i => {
      const pedido = Number(i.cantidad_pedida || 0), recibido = a[ns(i.sku)] || 0
      return { id: i.id, sku: i.sku, producto: i.producto, cantidad_pedida: pedido,
        costo_unitario: Number(i.costo_unitario || 0), recibido, pendiente: Math.max(0, pedido - recibido),
        skuManual: esSkuManual(i.sku) }
    })
    const totalPedido = lineas.reduce((s, l) => s + l.cantidad_pedida, 0)
    const totalRecibido = lineas.reduce((s, l) => s + l.recibido, 0)
    const totalPendiente = lineas.reduce((s, l) => s + l.pendiente, 0)
    const proveedorNombre = provMap[oc.proveedor_id] || oc.proveedor_id || '—'
    const provSim = simProveedor(rec?.proveedor, proveedorNombre)
    const mapeo = sugerirMapeo(recItems, lineas)
    const nSku = mapeo.filter(m => m.metodo === 'sku').length
    const nSug = mapeo.filter(m => m.metodo === 'sugerido').length
    const nItems = (recItems || []).length || 1
    const cobertura = (nSku + nSug) / nItems
    const creada = oc.fecha_creacion ? new Date(String(oc.fecha_creacion).slice(0, 10) + 'T12:00:00') : null
    const diasDesdeRec = recFecha && creada ? Math.round((creada - recFecha) / 86400000) : null
    const cercana = diasDesdeRec != null && diasDesdeRec >= -30 && diasDesdeRec <= 45
    const enAprob = ESTADOS_OC_APROBACION.includes(oc.estado)
    const reap = !!oc.reaprobacion_pendiente
    const motivoNo = enAprob ? `En aprobación (${oc.estado}): se puede asociar cuando Dirección la apruebe`
      : reap ? 'Re-aprobación pendiente: se puede asociar cuando Dirección la libere'
      : totalPendiente <= 0 ? 'Sin unidades pendientes por recibir' : ''
    const score = 0.45 * provSim + 0.45 * cobertura + (cercana ? 0.1 : 0) - (motivoNo ? 0.05 : 0)
    return {
      oc, proveedorNombre, lineas, totalPedido, totalRecibido, totalPendiente,
      provSim, mapeo, nSku, nSug, cobertura, diasDesdeRec, score,
      asociable: !motivoNo, motivoNo,
      sugerida: provSim >= 0.5 || nSku > 0,
    }
  }).sort((a, b) => Number(b.sugerida) - Number(a.sugerida) || b.score - a.score)
}

// ── Asociar (una transacción en la base) ───────────────────────────────────
// lineas: [{log_item_id, oc_item_id|null, homologar}]
export async function vincularRecepcionAOC({ logId, ocId, lineas, motivo }) {
  const { data, error } = await supabase.rpc('fn_log_vincular_recepcion_oc', {
    p_log_id: logId, p_oc_id: ocId, p_lineas: lineas, p_motivo: motivo,
  })
  if (error) {
    if (error.code === 'PGRST202' || /could not find the function/i.test(error.message || ''))
      throw new Error('La opción todavía no está habilitada en la base de datos (falta correr el SQL del 07-12-2026). Avísale al administrador.')
    throw new Error(error.message || 'No se pudo asociar la recepción a la OC')
  }
  return data
}
