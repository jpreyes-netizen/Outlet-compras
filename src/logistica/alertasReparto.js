// ════════════════════════════════════════════════════════════════════════════
// alertasReparto.js — Qué pasa si envío esta cantidad a esta sucursal
// Outlet de Puertas · Módulo Logística
//
// Pedido de JP (28-12-2026): al subir una cantidad sobre lo sugerido la pantalla
// no avisaba nada. Responde dos preguntas por cada producto:
//   1. ¿Es más de lo que la sucursal necesita?  (exceso sobre lo sugerido)
//   2. ¿A quién deja corta?                     (lo que queda en el CD no alcanza)
//
// Solo cálculo: no lee la base ni depende de React. La venta diaria llega lista,
// con el mismo cálculo de la pantalla de Reposición (demandaDiaria.js).
// El stock es el de BSALE (foto diaria), no el del Excel que muestra la tabla: el
// 28-12 la tabla mostraba 0 u de un adhesivo en La Granja, que tenía 1.983. Cuando
// los dos difieren, la alerta lo dice.
// La lectura de datos y los avisos en pantalla están en AlertasReparto.jsx.
// ════════════════════════════════════════════════════════════════════════════

export const DIAS_OBJETIVO = 30   // días que cubre lo sugerido
export const DIAS_MINIMO   = 15   // bajo esto la sucursal está corta (punto de reorden)

// Tope de días de venta por sucursal que definió Christian Reyes (24-12-2026).
// Se leen de config_sistema (rep_tope_dias_<suc>); esto es el respaldo.
// Mientras lo sugerido cubra 30 días, el máximo efectivo es el mayor de los dos:
// si no, la propia sugerencia de La Granja y Maipú nacería como exceso.
export const TOPE_DIAS = { lg: 21, mp: 21, la: 45 }

const TOLERANCIA    = 1.10  // 10 % sobre el máximo: cajas completas y redondeos
const EXCESO_MINIMO = 3     // 1 o 2 unidades de más se avisan, pero no en rojo

const num = x => { const n = Number(x); return Number.isFinite(n) ? n : 0 }

/** Lo que la sucursal tiene o ya le viene en camino: stock + tránsito + pedido sin despachar. */
export const existencia = s => num(s?.stock) + num(s?.transito) + num(s?.pendiente)

/** Días de venta que cubren esas unidades. null = la sucursal no registra ventas. */
export const diasDeVenta = (unidades, vtaD) => (num(vtaD) > 0 ? Math.max(0, num(unidades)) / num(vtaD) : null)

/** Unidades que le faltan para llegar a los días objetivo. */
export const necesidad = s =>
  num(s?.vtaD) > 0 ? Math.max(0, Math.ceil((s.objetivo || DIAS_OBJETIVO) * num(s.vtaD) - existencia(s))) : 0

/**
 * Reparte `disponible` entre las sucursales igualando los días de venta con que
 * queda cada una, sin pasar lo que necesita. Si alcanza para todas, cada una
 * recibe lo que le falta.
 * → { alcanza, dias, u: { codigo: unidades } }
 */
export function repartoParejo(disponible, sucursales) {
  const total = Math.max(0, Math.floor(num(disponible)))
  const u = {}
  sucursales.forEach(s => { u[s.codigo] = 0 })
  const con = sucursales.map(s => ({ codigo: s.codigo, v: num(s.vtaD), hay: existencia(s), falta: necesidad(s) }))
    .filter(s => s.falta > 0)
  if (con.reduce((a, s) => a + s.falta, 0) <= total) {
    con.forEach(s => { u[s.codigo] = s.falta })
    return { alcanza: true, dias: null, u }
  }
  // Días D iguales para todas: se busca el mayor D que se puede pagar con lo disponible
  const pide = (s, D) => Math.min(s.falta, Math.max(0, D * s.v - s.hay))
  let lo = 0, hi = Math.max(...sucursales.map(s => s.objetivo || DIAS_OBJETIVO)) + 1
  for (let i = 0; i < 50; i++) {
    const D = (lo + hi) / 2
    if (con.reduce((a, s) => a + pide(s, D), 0) > total) hi = D; else lo = D
  }
  con.forEach(s => { u[s.codigo] = Math.floor(pide(s, lo) + 1e-6) })
  // Las unidades sueltas del redondeo van a la que quede con menos días
  let sobra = total - con.reduce((a, s) => a + u[s.codigo], 0)
  while (sobra > 0) {
    const sig = con.filter(s => u[s.codigo] < s.falta)
      .sort((a, b) => (a.hay + u[a.codigo]) / a.v - (b.hay + u[b.codigo]) / b.v || b.v - a.v)[0]
    if (!sig) break
    u[sig.codigo]++; sobra--
  }
  return { alcanza: false, dias: lo, u }
}

/** ¿El stock de la app se aleja del de BSALE lo suficiente para mencionarlo? */
const difiere = (bsale, app) => app !== undefined && app !== null && Math.abs(num(bsale) - num(app)) >= Math.max(3, num(app) * 0.1)

/**
 * Evalúa una línea de reposición desde el CD.
 *
 * cantidad  unidades que se quieren enviar
 * cd        disponible en el CD según BSALE (sin lo pedido por otras solicitudes)
 * cdApp     disponible que muestra la app; solo se bloquea si se pide más que los dos
 * destino   { codigo, nombre, vtaD, stock, transito, pendiente, folios, objetivo, tope,
 *             app, cabe, ventaMes, meses }
 *           stock: BSALE · app: el que muestra la tabla · cabe: unidades que admite el espacio
 *           vtaD sale de los `meses` cerrados; ventaMes es lo vendido en el mes en curso
 * otras     las demás sucursales, con los mismos datos y su `minimo` de días
 * origen    { foto, excel } fechas del stock BSALE y del Excel, para los textos
 */
export function evaluarReparto({ cantidad, cd, cdApp = null, destino, otras = [], origen = {} }) {
  const q = Math.max(0, num(cantidad))
  const disponible = Math.max(0, num(cd))
  const tope = Math.max(disponible, num(cdApp))
  const objetivo = destino.objetivo || DIAS_OBJETIVO
  const limite = Math.max(num(destino.tope), objetivo)
  const pendiente = Math.max(0, num(destino.pendiente))
  const vtaD = num(destino.vtaD)
  const hayDestino = existencia(destino)
  const ventaMes = Math.max(0, num(destino.ventaMes))

  // Lo sugerido: lo que falta para los días objetivo contando lo ya pedido, sin pasar lo que
  // cabe en la sucursal. Que el CD tenga menos no es un exceso: eso va en su propia alerta.
  const cabe = destino.cabe ?? Infinity
  const sugerido = Math.max(0, Math.floor(Math.min(necesidad({ ...destino, objetivo }), Math.max(0, cabe - pendiente))))
  const exceso = Math.max(0, q - sugerido)
  const dias = diasDeVenta(hayDestino + q, vtaD)

  // ── Efecto en las demás: lo que queda en el CD se reparte parejo entre ellas ──
  const activas = otras.filter(o => num(o.vtaD) > 0)
  const queda = Math.max(0, disponible - q)
  const conEsto = repartoParejo(queda, activas)
  const efecto = activas.map(o => {
    const falta = necesidad(o), recibiria = conEsto.u[o.codigo], hay = existencia(o)
    const diasFinal = diasDeVenta(hay + recibiria, o.vtaD)
    const corta = falta - recibiria >= 1 && diasFinal < (o.minimo || DIAS_MINIMO)
    return {
      codigo: o.codigo, nombre: o.nombre, hay, vtaD: num(o.vtaD),
      diasHoy: diasDeVenta(hay, o.vtaD),
      necesita: falta, recibiria, falta: Math.max(0, falta - recibiria), corta,
      // Si queda corta se trunca: 14,9 no se muestra como "15 días"
      dias: corta && diasFinal >= 1 ? Math.floor(diasFinal) : diasFinal,
    }
  })
  const cortas = efecto.filter(o => o.corta).sort((a, b) => a.dias - b.dias)

  // ── Reparto parejo con el destino incluido: lo que le toca si el CD no alcanza ──
  const parejo = repartoParejo(disponible, [destino, ...activas])
  const cuota = parejo.alcanza ? null : parejo.u[destino.codigo]
  const pasaCuota = parejo.alcanza ? exceso > 0 : q > cuota + Math.max(1, cuota * 0.05)

  // Sin ventas en los meses cerrados ni en el mes en curso: si ya tiene stock no corresponde
  // enviar; si no tiene, a lo más un mes de la sucursal que más vende.
  const mesDeLaMayor = Math.max(0, ...activas.map(o => o.vtaD * (o.objetivo || DIAS_OBJETIVO)))
  const topeSinVenta = vtaD > 0 || ventaMes > 0 ? Infinity : hayDestino >= 1 ? 0 : mesDeLaMayor > 0 ? Math.floor(mesDeLaMayor) : Infinity

  const motivos = []
  if (q > tope) motivos.push('sin_stock')
  else if (q > disponible) motivos.push('sin_stock_bsale')
  if (cortas.length && pasaCuota) motivos.push('deja_corta')
  else if (cortas.length) motivos.push('no_alcanza')
  if (vtaD > 0) {
    if (exceso > 0) motivos.push(dias > limite * TOLERANCIA && exceso >= EXCESO_MINIMO ? 'sobre_maximo' : 'sobre_sugerido')
  } else if (q > 0) {
    // No hay cálculo que respalde la cantidad. Si vendió en el mes en curso (producto nuevo,
    // venta calzada) queda como aviso.
    motivos.push(q > topeSinVenta && q >= EXCESO_MINIMO ? 'sin_venta_mucho' : 'sin_venta')
  }
  if (pendiente > 0) motivos.push('ya_pedido')

  const ROJOS = ['sin_stock_bsale', 'deja_corta', 'sobre_maximo', 'sin_venta_mucho']
  const nivel = motivos.includes('sin_stock') ? 'bloqueo'
    : motivos.some(m => ROJOS.includes(m)) ? 'alerta'
    : motivos.length ? 'aviso' : 'ok'

  // Cantidad que resuelve la alerta (0 = no corresponde enviar)
  let ajustar = vtaD > 0 ? sugerido
    : Math.min(q, topeSinVenta, Math.max(0, Math.floor(disponible) - activas.reduce((a, o) => a + necesidad(o), 0)))
  if (cuota !== null) ajustar = Math.min(ajustar, Math.max(0, cuota))
  ajustar = Math.min(ajustar, Math.floor(disponible))

  // El producto con el que la app muestra otro stock que BSALE
  const distinto = {
    destino: difiere(num(destino.stock), destino.app) ? { bsale: num(destino.stock), app: num(destino.app) } : null,
    cd: cdApp !== null && difiere(disponible, cdApp) ? { bsale: disponible, app: num(cdApp) } : null,
  }

  return {
    nivel, motivos, pideMotivo: nivel === 'alerta',
    cantidad: q, sugerido, exceso, objetivo, limite,
    dias, diasHoy: diasDeVenta(hayDestino, vtaD), hayDestino, vtaD, pendiente, folios: destino.folios || '',
    ventaMes, meses: destino.meses || 6,
    cdAntes: disponible, cdDespues: queda, cdApp: num(cdApp),
    destino: { codigo: destino.codigo, nombre: destino.nombre },
    efecto, cortas, parejo, cuota, distinto, foto: origen.foto || null, excel: origen.excel || null,
    ajustar: ajustar < q ? ajustar : null,
  }
}

// ── Textos ──────────────────────────────────────────────────────────────────
const nf = n => new Intl.NumberFormat('es-CL').format(Math.round(num(n)))
const u = n => `${nf(n)} u`
export const textoDias = d => (d === null || d === undefined ? 'sin ventas' : d > 0 && d < 1 ? 'menos de 1 día' : Math.round(d) === 1 ? '1 día' : `${nf(d)} días`)
const lista = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`)

const ddmm = f => (f ? `${f.slice(8, 10)}-${f.slice(5, 7)}` : '')
/** Fecha y hora de la foto de stock BSALE, en Chile: '28-12 01:31'. */
export const textoFoto = iso => {
  const d = iso ? new Date(iso) : null
  if (!d || isNaN(d)) return ''
  const p = Object.fromEntries(new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map(x => [x.type, x.value]))
  return `${p.day}-${p.month} ${p.hour}:${p.minute}`
}

/** Frases de la alerta, de la más grave a la menos: [{ motivo, texto }] */
export function frasesAlerta(r) {
  const D = r.destino.nombre, out = []
  const sug = `lo sugerido (${nf(r.sugerido)}${r.pendiente > 0 ? ', descontando lo ya pedido' : ` para ${r.objetivo} días`})`
  // Con sugerido 0 porque ya tiene, se dice lo que tiene: se entiende mejor que "exceso sobre 0"
  const yaTiene = r.sugerido === 0 && r.hayDestino >= 1
    ? `${D} ya tiene ${u(r.hayDestino)}${r.pendiente > 0 ? ' entre stock y pedidos' : ''}, ${textoDias(r.diasHoy)} de venta. Lo sugerido es 0`
    : null
  const T = {
    sin_stock: () => `El CD tiene ${u(r.cdAntes)} disponibles y pides ${nf(r.cantidad)}.`,
    sin_stock_bsale: () => `BSALE muestra ${u(r.cdAntes)} disponibles en el CD y pides ${nf(r.cantidad)}.`,
    deja_corta: () => `Deja corta a ${lista(r.cortas.map(x => `${x.nombre} (quedaría con ${textoDias(x.dias)} de venta)`))}.`
      + (r.cuota === null || !(r.vtaD > 0) ? ''
        : ` El CD no alcanza para todas: en un reparto parejo a ${D} ${r.cuota > 0 ? `le ${r.cuota === 1 ? 'toca' : 'tocan'} ${nf(r.cuota)}` : 'no le toca'}.`),
    sobre_maximo: () => (yaTiene
      ? `${yaTiene}. Con ${nf(r.cantidad)} más quedaría con ${textoDias(r.dias)}; el máximo es ${r.limite}.`
      : `Exceso de ${u(r.exceso)} sobre ${sug}. ${D} quedaría con ${textoDias(r.dias)} de venta; el máximo es ${r.limite}.`),
    // Lo pedido sin despachar va en su propia frase ('ya_pedido'): aquí solo lo que tiene o viene en camino
    sin_venta_mucho: () => `${D} no ha vendido este producto en los últimos ${r.meses} meses`
      + (r.hayDestino - r.pendiente >= 1 ? ` y ya tiene ${u(r.hayDestino - r.pendiente)}.`
        : r.pendiente > 0 ? '.' : ' y pides más que un mes de la sucursal que más vende.'),
    no_alcanza: () => `El CD no alcanza para todas: ${lista(r.cortas.map(x => x.nombre))} también ${r.cortas.length > 1 ? 'quedan cortas' : 'queda corta'}. Esta cantidad respeta el reparto parejo.`,
    sobre_sugerido: () => (yaTiene
      ? `${yaTiene}; con ${nf(r.cantidad)} más quedaría con ${textoDias(r.dias)}.`
      : `${u(r.exceso)} sobre ${sug}. ${D} quedaría con ${textoDias(r.dias)} de venta.`),
    sin_venta: () => (r.ventaMes > 0
      ? `${D} no vendió este producto en los últimos ${r.meses} meses cerrados; en el mes en curso lleva ${u(r.ventaMes)}. No hay cálculo que respalde la cantidad.`
      : `${D} no ha vendido este producto en los últimos ${r.meses} meses. Revisa que sea nuevo o de exhibición.`),
    ya_pedido: () => `${D} ya tiene ${u(r.pendiente)} pedidas que no han salido del CD${r.folios ? ` (${r.folios})` : ''}.`,
  }
  for (const m of Object.keys(T)) if (r.motivos.includes(m)) out.push({ motivo: m, texto: T[m]() })
  return out
}

/** Cuando la app muestra otro stock que BSALE: de dónde sale cada número. '' si calzan. */
export function fraseStock(r) {
  const { destino: d, cd } = r.distinto
  if (!r.foto || (!d && !cd)) return ''
  const con = k => lista([d && `${r.destino.nombre} con ${nf(d[k])}`, cd && `el CD con ${nf(cd[k])}`].filter(Boolean))
  return `Stock BSALE del ${textoFoto(r.foto)}: ${con('bsale')}. La app muestra ${con('app')}${r.excel ? `, del Excel del ${ddmm(r.excel)}` : ''}.`
}

/** Cómo quedan las demás, en una frase. */
export function fraseEfecto(r) {
  if (r.nivel === 'bloqueo') return ''
  const cd = `Al CD le quedan ${u(r.cdDespues)}`
  if (r.cortas.length) return `${cd}.`
  const conFalta = r.efecto.filter(o => o.necesita > 0)
  if (!r.efecto.length) return `${cd}. Ninguna otra sucursal vende este producto.`
  if (!conFalta.length) return `${cd}. Nadie más queda corto.`
  const cubiertas = conFalta.every(o => o.falta < 1)
  return cubiertas
    ? `${cd}: cubren lo que ${conFalta.length > 1 ? 'necesitan' : 'necesita'} ${lista(conFalta.map(o => `${o.nombre} (${nf(o.necesita)})`))}. Nadie más queda corto.`
    : `${cd}. Nadie baja de ${DIAS_MINIMO} días, pero no completan el mes ${lista(conFalta.filter(o => o.falta >= 1).map(o => `${o.nombre} (${textoDias(o.dias)})`))}.`
}

const ORDEN = { bloqueo: 0, alerta: 1, aviso: 2, ok: 3 }

/** Resumen de varias líneas: { bloqueos, alertas, avisos, cortas: [nombres], pideMotivo } */
export function resumenAlertas(lineas) {
  const cortas = [...new Set(lineas.filter(l => l.r.motivos.includes('deja_corta')).flatMap(l => l.r.cortas.map(c => c.nombre)))]
  const n = k => lineas.filter(l => l.r.nivel === k).length
  return { bloqueos: n('bloqueo'), alertas: n('alerta'), avisos: n('aviso'), cortas, pideMotivo: n('alerta') > 0 }
}

export const ordenarAlertas = lineas => [...lineas].sort((a, b) =>
  ORDEN[a.r.nivel] - ORDEN[b.r.nivel]
  || Number(b.r.motivos.includes('deja_corta')) - Number(a.r.motivos.includes('deja_corta'))
  || b.r.exceso - a.r.exceso)

/**
 * Lo que queda guardado en la solicitud (columna alertas_reparto, un registro por momento):
 * solo las alertas rojas, con lo que decían y el motivo con que se envió igual. null = nada que registrar.
 */
export function registroAlertas({ momento, por, motivo, fechaStock, lineas = [], sinRevision = false }) {
  const rojas = ordenarAlertas(lineas.filter(l => l.r.nivel === 'alerta'))
  if (!rojas.length && !sinRevision) return null
  return {
    momento, por: por || '', fecha: new Date().toISOString(), motivo: (motivo || '').trim() || null, fecha_stock: fechaStock || null,
    ...(sinRevision ? { sin_revision: true } : {}),
    total: rojas.length,
    lineas: rojas.slice(0, 60).map(({ sku, producto, r }) => ({
      sku, producto, motivos: r.motivos, cantidad: r.cantidad, sugerido: r.sugerido, exceso: r.exceso,
      dias: r.dias === null ? null : Math.round(r.dias), limite: r.limite, cd_antes: r.cdAntes, cd_despues: r.cdDespues,
      cortas: r.motivos.includes('deja_corta') ? r.cortas.map(c => ({ suc: c.codigo, falta: c.falta, dias: Math.round(c.dias) })) : [],
      texto: frasesAlerta(r).map(f => f.texto).join(' '),
    })),
  }
}
