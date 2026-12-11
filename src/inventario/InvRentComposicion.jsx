/* ════════════════════════════════════════════════════════════════════
   InvRentComposicion.jsx — Composición del margen (Inventario › Rentabilidad)
   Se abre al pinchar un producto en Rentabilidad y explica esa fila con las
   líneas reales de BSALE:
     · cómo se forma el margen por unidad: precio habitual, precio en el
       documento, descuento, IVA, neto, costo y margen
     · qué lo explica (diagnóstico automático)
     · cada boleta, factura y nota de crédito, con vendedor y cliente
     · de dónde sale el costo y si sus fuentes coinciden
     · la historia de 13 meses
   Pedido de JP (10-12-2026): "no me muestra el detalle de cómo se compone,
   necesito mayor profundidad"; y saber qué son los códigos "SIN TIPO".
   ════════════════════════════════════════════════════════════════════ */

import { useEffect, useMemo, useState } from 'react'
import { Drawer, Panel, KpiStrip, KpiCelda, Tag, Cargando, ErrorBox, Vacio, Enlace, Boton, Ex,
         fmt, fN, fD, fPct, NAVY, INK, SLATE, BORDE, PAPER, ROJO, VERDE, AMBAR } from './invUI'
import { nombreSuc } from './invData'
import { tablaExcel } from './invReportes'
import { fetchRentComposicion, DETALLE_COSTO, SEGMENTOS, nombrePeriodo, colorMargen } from './rentData'

const num = v => +v || 0
const IVA = 1.19
const MORADO = '#5B2C6F'
const FILAS_INICIALES = 40
const th = (al = 'left') => ({ padding: '6px 8px', textAlign: al, fontSize: 9.5, fontWeight: 700, color: SLATE, textTransform: 'uppercase',
  letterSpacing: 0.4, background: PAPER, borderBottom: `1px solid ${BORDE}`, whiteSpace: 'nowrap', position: 'sticky', top: 0 })
const td = (al = 'left') => ({ padding: '5px 8px', textAlign: al, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' })
const fFecha = f => { if (!f) return '—'; const [a, m, d] = String(f).slice(0, 10).split('-'); return `${d}-${m}-${a.slice(2)}` }
const pct = (a, b) => (num(b) ? (100 * num(a)) / num(b) : null)
const plural = (n, uno, varios) => `${fN(n)} ${Math.round(num(n)) === 1 ? uno : varios}`
const nombreFuente = f => DETALLE_COSTO[f] || f

/* Nombre de cada fuente de costo (fn_rent_composicion → fuentes) */
const FUENTE = {
  pmp: f => `PMP de BSALE · ${nombreSuc(f.sucursal_id)}`,
  real_bsale: f => `Costo real BSALE · ${nombreSuc(f.sucursal_id)} (Detalle de ventas de ${nombrePeriodo(f.nota)})`,
  maestro: () => 'Maestro de Compras',
  recepcion: f => `Recepción BSALE · ${f.nota || ''}`,
  inventario: f => `Inventario${f.nota ? ' · ' + f.nota : ''}`,
  costeo: f => `Costeo de importación ${f.nota || ''}`,
  oc: f => `OC nacional ${f.nota || ''}`,
  kardex: f => `Kardex PMP${f.nota ? ' de ' + nombrePeriodo(f.nota) : ''}`,
}
/* A qué fila de fuentes corresponde la fuente del costo aplicado */
const FUENTE_USADA = { pmp_sucursal: 'pmp', pmp_cd: 'pmp', pmp_red: 'pmp', real_ultimo: 'real_bsale', bsale_detalle: 'real_bsale',
                       maestro: 'maestro', recepcion: 'recepcion', inventario: 'inventario', kardex: 'kardex' }

/* El costo real de BSALE se lista con su último mes cargado: cuenta como aplicado sólo si ese mes cae en el período */
export function fuenteEnPeriodo(f, periodo) {
  const pd = String(periodo?.desde || '').slice(0, 7), ph = String(periodo?.hasta || '').slice(0, 7)
  return f.fuente !== 'real_bsale' || !pd || !ph || !f.nota || (String(f.nota) >= pd && String(f.nota) <= ph)
}

/* ── Cálculo: todo lo que muestra el detalle sale de aquí ─────────── */
export function analizarComposicion(d, minimo = 20) {
  const p = d.producto || {}, r = d.resumen || {}, t = d.lineas_resumen || {}
  const lineas = d.lineas || [], dias = d.dias || []
  const conLineas = num(t.qty_venta) > 0
  /* Precio por unidad de las ventas del período (sin las devoluciones) */
  let u = null
  if (conLineas) {
    const q = num(t.qty_venta)
    u = { lista: num(t.lista_bruto) / q, desc: num(t.descuento) / q, cobrado: num(t.total_bruto) / q, neto: num(t.neto_venta) / q, q }
  } else {
    const q = dias.reduce((a, x) => a + num(x.qty), 0)
    if (q > 0) {
      const bruto = dias.reduce((a, x) => a + num(x.bruto), 0), neto = dias.reduce((a, x) => a + num(x.neto), 0)
      u = { lista: bruto / q, desc: 0, cobrado: bruto / q, neto: neto / q, q, sinDetalle: true }
    }
  }
  const qn = num(r.qty)
  const costoU = qn > 0 && r.costo != null ? num(r.costo) / qn : null
  const margenU = u && costoU != null ? u.neto - costoU : null
  const margenP = num(r.venta) > 0 && r.margen != null ? pct(r.margen, r.venta) : null
  /* Precio de referencia: el habitual si se repite en al menos 3 ventas; si no, la lista de BSALE de hoy */
  const nHab = num(d.precio?.habitual_lineas)
  const listaHoy = num(d.precio?.lista_bruto) || null
  const habitual = num(d.precio?.habitual) && (nHab >= 3 || !listaHoy) ? num(d.precio.habitual) : null
  const ref = habitual || listaHoy
  const refNombre = habitual ? 'el precio habitual' : 'el precio de lista de BSALE'
  /* Precio en el documento bajo el habitual: rebaja hecha a mano, no registrada como descuento */
  const rebaja = u && !u.sinDetalle && ref && u.lista < ref * 0.97 ? ref - u.lista : 0
  const fuentes = d.fuentes || []
  const costosF = fuentes.filter(f => f.fuente !== 'kardex' && num(f.costo) > 0).map(f => num(f.costo))
  const fMin = costosF.length ? Math.min(...costosF) : null
  const fMax = costosF.length ? Math.max(...costosF) : null
  const fuentesDet = String(r.fuentes || '').split(',').filter(Boolean)
  const precioMin = costoU ? costoU / (1 - minimo / 100) : null
  /* Unidades entregadas sin cobro (cobrado $0, casi siempre con 100 % de descuento): regalos con costo, no errores de unidad.
     Los totales vienen del período completo (lineas_resumen); el detalle por línea trae solo las 400 más recientes. */
  const ventas = lineas.filter(l => l.tipo === 'venta')
  const gratis = ventas.filter(l => num(l.total) === 0 && num(l.qty) > 0)
  const pagadas = ventas.filter(l => num(l.total) > 0)
  const tot = t.qty_sin_cobro != null
  const qRegalo = tot ? num(t.qty_sin_cobro) : gratis.reduce((s, l) => s + num(l.qty), 0)
  const regalo = qRegalo > 0 ? {
    q: qRegalo,
    costo: tot ? num(t.costo_sin_cobro) : gratis.reduce((s, l) => s + num(l.qty) * num(l.costo_unit), 0),
    conDescuento: tot ? num(t.desc_sin_cobro) > 0 : gratis.some(l => num(l.descuento) > 0),
  } : null
  const qPag = tot ? num(t.qty_cobrada) : pagadas.reduce((s, l) => s + num(l.qty), 0)
  const netoPagado = qPag ? (tot ? num(t.neto_cobrado) : pagadas.reduce((s, l) => s + num(l.neto), 0)) / qPag : null
  return { p, r, t, lineas, dias, conLineas, u, qn, costoU, margenU, margenP, habitual, listaHoy, ref, refNombre, rebaja, fuentes, fMin, fMax,
           fuentesDet, minimo, precioMin, regalo, netoPagado, periodo: d.periodo || null, desdeLineas: d.lineas_desde, historia: d.meses || [] }
}

/* Qué explica el margen, en frases cortas y en orden de importancia */
export function diagnosticoComposicion(a) {
  const out = []
  const { p, r, u, ref, rebaja, costoU, margenP, minimo, precioMin } = a
  if (p.venta_libre && p.clase === 'servicio') {
    out.push({ c: SLATE, t: `Cobro de despacho escrito como texto libre en BSALE ("${p.nombre_bsale || p.producto}"): es un servicio y no lleva costo de producto.` })
  } else if (p.venta_libre) {
    const web = a.lineas.length > 0 && a.lineas.every(l => /web/i.test(l.vendedor || ''))
    out.push({ c: MORADO, t: `Se vendió escribiendo "${p.nombre_bsale || p.producto}" como texto libre en BSALE, en vez de elegir un producto del catálogo. Por eso no tiene categoría ni costo. Si es un producto, no descontó su stock: hay que venderlo con su SKU.` })
    if (web) out.push({ c: SLATE, t: 'Viene de la tienda web (vendedor "Página web"): si es un cobro de despacho, es un servicio y no lleva costo.' })
  } else if (p.en_maestro === false) {
    out.push({ c: MORADO, t: `Este código no está en el maestro del ERP${p.nombre_bsale ? `: en BSALE es "${p.nombre_bsale}"` : ''}. Por eso no tiene categoría ni costo. Hay que crearlo en Compras o, si es un producto que ya existe, venderlo con su SKU.` })
  }
  if (rebaja > 0) {
    out.push({ c: ROJO, t: `Se cobró ${fmt(u.lista)} con IVA por unidad: ${fD(pct(rebaja, ref), 0)} % bajo ${a.refNombre} de ${fmt(ref)}. No quedó como descuento en BSALE: el documento ya trae ese precio (BSALE no distingue si se escribió a mano o venía de otra lista).` })
  }
  if (a.regalo) {
    out.push({ c: AMBAR, t: `${plural(a.regalo.q, 'unidad se entregó', 'unidades se entregaron')} sin cobro (${a.regalo.conDescuento ? 'con 100 % de descuento' : 'a precio $0'})${a.regalo.costo ? `, con un costo de ${fmt(a.regalo.costo)}` : ''}: son regalos, por eso el precio promedio queda bajo.${a.netoPagado ? ` Las unidades cobradas salieron a ${fmt(a.netoPagado)} neto.` : ''}` })
  }
  if (u && u.desc >= 1) {
    out.push({ c: AMBAR, t: `Descuento registrado en BSALE: ${fmt(u.desc)} por unidad (${fD(pct(u.desc, u.lista), 1)} % del precio del documento)${a.regalo?.conDescuento ? ', incluidos los regalos' : ''}.` })
  }
  if (u && costoU != null && u.neto < costoU) {
    out.push({ c: ROJO, t: `El precio neto (${fmt(u.neto)}) no cubre el costo (${fmt(costoU)}): se pierden ${fmt(costoU - u.neto)} por unidad.` })
  } else if (margenP != null && margenP < minimo && precioMin) {
    out.push({ c: AMBAR, t: `Margen de ${fD(margenP, 1)} %, bajo el mínimo de ${fD(minimo, 0)} %. Para el mínimo, el precio neto debe ser al menos ${fmt(precioMin)} (${fmt(precioMin * IVA)} con IVA).` })
  }
  if (u && costoU != null && u.neto > 0 && costoU > 3 * u.neto && (a.netoPagado == null || costoU > 3 * a.netoPagado)) {
    out.push({ c: ROJO, t: 'El costo es más de 3 veces el precio: lo más probable es que se venda en otra unidad que la del costo (por ejemplo, por metro con el costo por rollo).' })
  }
  if (num(r.venta_estimada) > 0) {
    const fs = a.fuentesDet.map(nombreFuente).join(', ')
    out.push({ c: AMBAR, t: `El costo de ${fD(pct(r.venta_estimada, Math.max(num(r.venta), 1)), 0)} % de la venta es estimado: esos meses aún no tienen el Detalle de ventas de BSALE cargado y se usa el costo actual${fs ? ` (${fs})` : ''}.` })
  } else if (num(r.venta_real) > 0) {
    out.push({ c: VERDE, t: 'El costo es el real con que BSALE registró la venta (Detalle de ventas cargado).' })
  }
  if (num(r.venta_sin_costo) > 0) out.push({ c: MORADO, t: `${fmt(r.venta_sin_costo)} de venta no tiene costo en ninguna fuente.` })
  if (a.fMin && a.fMax) {
    if (a.fMax >= 3 * a.fMin) out.push({ c: ROJO, t: `Las fuentes de costo no calzan: van de ${fmt(a.fMin)} a ${fmt(a.fMax)}. Revisa "De dónde sale el costo".` })
    else if (a.fuentes.length > 1 && a.fMax <= 1.15 * a.fMin) out.push({ c: VERDE, t: `Las fuentes de costo coinciden (${fmt(a.fMin)}${a.fMax !== a.fMin ? ` a ${fmt(a.fMax)}` : ''}).` })
  }
  if (num(r.qty_dev) > 0) {
    out.push({ c: AMBAR, t: `Se devolvieron ${fN(r.qty_dev)} de ${fN(r.qty_venta)} unidades (${fD(pct(r.qty_dev, Math.max(num(r.qty_venta), 1)), 1)} %), ${fmt(r.neto_dev)} neto.` })
  }
  if (!out.length) out.push({ c: VERDE, t: 'Precio y costo dentro de lo normal para este producto.' })
  return out
}

/* ── Panel lateral ────────────────────────────────────────────────── */
export function RentComposicion({ sel, onCerrar, onFicha }) {
  const [d, setD] = useState(null), [err, setErr] = useState('')
  useEffect(() => {
    if (!sel) return undefined
    let vivo = true
    setD(null); setErr('')
    fetchRentComposicion(sel).then(x => { if (vivo) setD(x) }).catch(e => { if (vivo) setErr(e.message) })
    return () => { vivo = false }
  }, [sel])
  const a = useMemo(() => (d ? analizarComposicion(d, sel?.minimo ?? 20) : null), [d, sel])
  return (
    <Drawer abierto={!!sel} onCerrar={onCerrar} ancho={1120}
            titulo={a?.p?.producto || sel?.producto || sel?.sku || ''} sub={sel ? `Composición del margen · ${sel.etiqueta}` : ''}>
      {err ? <ErrorBox>No se pudo armar la composición: {err}</ErrorBox>
        : !a ? <Cargando>Armando la composición del margen…</Cargando>
        : <Contenido a={a} sel={sel} onFicha={onFicha} />}
    </Drawer>
  )
}

function Contenido({ a, sel, onFicha }) {
  const { p, r } = a
  const seg = SEGMENTOS[p.clase]
  const sinVenta = !a.u && num(r.venta) === 0
  return <>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: SLATE }}>
      <span>SKU <b style={{ color: INK }}>{p.sku || sel.sku}</b></span>
      {p.tipo_producto && <span>· {p.tipo_producto}{p.familia && p.familia !== p.tipo_producto ? ` · ${p.familia}` : ''}</span>}
      {seg && <Tag texto={seg.l} color={seg.c} />}
      {p.es_kit && <Tag texto="Kit" color={NAVY} />}
      {p.venta_libre ? <Tag texto="Venta libre en BSALE" color={MORADO} /> : p.en_maestro === false && <Tag texto="No está en el maestro" color={MORADO} />}
      <span style={{ flex: 1 }} />
      {onFicha && <Enlace onClick={() => onFicha(sel.sku)}>Ficha del producto (stock y alertas) ›</Enlace>}
    </div>

    <KpiStrip>
      <KpiCelda l="Unidades" v={fN(r.qty)} sub={num(r.qty_dev) ? `${fN(r.qty_venta)} vendidas · ${fN(r.qty_dev)} devueltas` : 'netas'} />
      <KpiCelda l="Venta neta" v={fmt(r.venta)} sub="sin IVA, menos devoluciones" />
      <KpiCelda l="Costo" v={r.costo == null ? 'sin costo' : fmt(r.costo)} color={r.costo == null ? MORADO : INK}
                sub={a.costoU != null ? `${fmt(a.costoU)} por unidad` : ''} />
      <KpiCelda l="Margen" v={r.margen == null ? '—' : fmt(r.margen)} color={num(r.margen) < 0 ? ROJO : VERDE} />
      <KpiCelda l="Margen %" v={fPct(a.margenP)} color={colorMargen(a.margenP, a.minimo)} sub={`mínimo ${fD(a.minimo, 0)} %`} destacar />
      <KpiCelda l={a.habitual ? 'Precio habitual' : 'Precio de lista'} v={a.ref ? fmt(a.ref) : '—'}
                sub={a.habitual ? (a.listaHoy ? `lista BSALE hoy ${fmt(a.listaHoy)}` : 'con IVA, el más repetido en 12 meses') : a.listaHoy ? 'BSALE hoy, con IVA' : 'sin referencia'} />
    </KpiStrip>

    {sinVenta ? <Vacio>Este producto no tiene ventas en el período elegido.</Vacio> : <>
      <Cascada a={a} />
      <Panel titulo="Qué explica este margen">
        <div style={{ display: 'grid', gap: 6 }}>
          {diagnosticoComposicion(a).map((x, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, color: INK, lineHeight: 1.45 }}>
              <span style={{ width: 8, height: 8, borderRadius: 4, background: x.c, marginTop: 6, flexShrink: 0 }} />
              <span>{x.t}</span>
            </div>))}
        </div>
      </Panel>
      <Documentos a={a} sel={sel} />
    </>}
    <Fuentes a={a} sel={sel} />
    <Historia a={a} />
  </>
}

/* Cómo se forma el margen de una unidad, de arriba abajo */
function Cascada({ a }) {
  const { u, costoU, rebaja, ref } = a
  if (!u) return null
  const filas = []
  if (ref && !u.sinDetalle) filas.push({ l: a.habitual ? 'Precio habitual con IVA' : 'Precio de lista BSALE con IVA', v: ref, ref: true,
    d: a.habitual ? 'el precio más repetido en las salas en 12 meses' : 'lista de precios vigente hoy' })
  if (rebaja > 0) filas.push({ l: 'Precio del documento bajo la referencia', v: -rebaja, d: 'sin descuento registrado en BSALE', mal: true })
  filas.push({ l: u.sinDetalle ? 'Precio cobrado con IVA' : 'Precio en el documento con IVA', v: u.lista, d: u.sinDetalle ? 'promedio del día (sin detalle por documento)' : 'antes del descuento registrado' })
  if (!u.sinDetalle) {
    filas.push({ l: 'Descuento registrado', v: -u.desc, d: u.desc ? `${fD(pct(u.desc, u.lista), 1)} %` : 'sin descuento' })
    filas.push({ l: 'Precio cobrado con IVA', v: u.cobrado, sub: true })
  }
  filas.push({ l: 'IVA', v: -(u.cobrado - u.neto), d: '19 %' })
  filas.push({ l: 'Precio neto', v: u.neto, sub: true })
  if (costoU != null) {
    filas.push({ l: 'Costo unitario', v: -costoU, d: a.fuentesDet.map(nombreFuente).join(', ') || 'costo aplicado' })
    const m = u.neto - costoU
    filas.push({ l: 'Margen por unidad', v: m, sub: true, final: true, d: u.neto ? `${fD(pct(m, u.neto), 1)} % del precio neto` : '' })
  } else {
    filas.push({ l: 'Costo unitario', v: null, d: 'sin costo en ninguna fuente', mal: true })
  }
  const escala = Math.max(...filas.map(f => Math.abs(num(f.v))), 1)
  return (
    <Panel titulo="Cómo se forma el margen de una unidad"
           sub={`promedio de ${plural(u.q, 'unidad vendida', 'unidades vendidas')} en el período${a.regalo ? `, incluidas ${plural(a.regalo.q, 'entregada', 'entregadas')} sin cobro` : ''}${u.sinDetalle ? ' · sin el detalle por documento todavía' : ''}`}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <tbody>{filas.map((f, i) => {
          const neg = num(f.v) < 0
          const color = f.final ? (num(f.v) < 0 ? ROJO : VERDE) : f.mal ? ROJO : f.ref ? SLATE : neg ? INK : NAVY
          return (
            <tr key={i} style={{ borderTop: f.sub ? `1px solid ${BORDE}` : 'none' }}>
              <td style={{ ...td(), width: 260, fontWeight: f.sub ? 700 : 500, color: f.ref ? SLATE : INK }}>{f.l}</td>
              <td style={{ ...td('right'), width: 120, fontWeight: f.sub ? 800 : 600, color }}>{f.v == null ? '—' : (neg ? '−' : '') + fmt(Math.abs(f.v))}</td>
              <td style={{ ...td(), width: '40%' }}>
                {f.v != null && <div style={{ height: 10, borderRadius: 3, background: BORDE, overflow: 'hidden' }}>
                  <div style={{ width: `${(100 * Math.abs(num(f.v))) / escala}%`, height: '100%', background: f.ref ? '#C7CBD3' : f.final ? color : neg ? (f.mal ? ROJO : '#9AA3B2') : color, opacity: f.ref ? 0.8 : 1 }} />
                </div>}
              </td>
              <td style={{ ...td(), color: SLATE, fontSize: 11.5, whiteSpace: 'normal' }}>{f.d}</td>
            </tr>)
        })}</tbody>
      </table>
    </Panel>
  )
}

/* Cada línea de boleta, factura o nota de crédito del período */
function Documentos({ a, sel }) {
  const [todas, setTodas] = useState(false)
  if (!a.conLineas) return <Dias a={a} />
  const filas = a.lineas.map(l => {
    const s = l.tipo === 'nc' ? -1 : 1
    const costo = l.costo_unit != null ? s * num(l.qty) * num(l.costo_unit) : null
    const neto = s * num(l.neto)
    return { ...l, doc: `${l.doc_tipo || 'Documento'} ${l.folio ?? ''}`.trim(), sala: nombreSuc(l.sucursal_id), costo, neto_s: neto,
             margen: costo == null ? null : neto - costo, margen_p: costo == null || !neto ? null : pct(neto - costo, neto),
             rebajado: l.tipo === 'venta' && a.ref && num(l.precio_lista_unit) < a.ref * 0.97 }
  })
  const visibles = todas ? filas : filas.slice(0, FILAS_INICIALES)
  const total = num(a.t.lineas)
  const cols = [
    { k: 'fecha', l: 'Fecha' }, { k: 'sala', l: 'Sala' }, { k: 'doc', l: 'Documento' }, { k: 'vendedor', l: 'Vendedor' }, { k: 'cliente', l: 'Cliente' },
    { k: 'qty', l: 'Unidades', num: true }, { k: 'precio_lista_unit', l: 'Precio documento c/IVA', num: true }, { k: 'descuento', l: 'Descuento c/IVA', num: true },
    { k: 'total', l: 'Cobrado c/IVA', num: true }, { k: 'neto_s', l: 'Neto', num: true }, { k: 'costo', l: 'Costo', num: true },
    { k: 'margen', l: 'Margen', num: true }, { k: 'margen_p', l: 'Margen %', num: true },
  ]
  return (
    <Panel titulo="Boletas, facturas y notas de crédito" sinPadding
           sub={`${plural(a.t.documentos, 'documento de venta', 'documentos de venta')} · ${plural(total, 'línea', 'líneas')}${total > filas.length ? ` (se muestran las ${fN(filas.length)} más recientes)` : ''}`}
           acciones={<Ex onExcel={() => tablaExcel(filas, cols, `composicion_${sel.sku}`)} />}>
      <div style={{ overflowX: 'auto', maxHeight: 440, overflowY: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.8 }}>
          <thead><tr>{['Fecha', 'Sala', 'Documento', 'Vendedor', 'Cliente', 'Unid.', 'Precio doc. c/IVA', 'Desc.', 'Cobrado c/IVA', 'Neto', 'Costo', 'Margen', 'Margen %'].map((h, i) =>
            <th key={h} style={th(i >= 5 ? 'right' : 'left')}>{h}</th>)}</tr></thead>
          <tbody>{visibles.map(l => {
            const nc = l.tipo === 'nc'
            return (
              <tr key={l.detalle_id ?? `${l.documento_id}|${l.qty}|${l.total}`} style={{ borderBottom: `1px solid ${BORDE}`, background: nc ? '#FEF6F6' : 'transparent', color: nc ? ROJO : INK }}>
                <td style={td()}>{fFecha(l.fecha)}</td>
                <td style={td()}>{l.sala}</td>
                <td style={{ ...td(), fontWeight: 600 }}>{l.doc}</td>
                <td style={td()}>{l.vendedor || '—'}</td>
                <td style={{ ...td(), maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis' }} title={l.cliente || ''}>{l.cliente || '—'}</td>
                <td style={td('right')}>{nc ? '−' : ''}{fN(l.qty)}</td>
                <td style={{ ...td('right'), color: l.rebajado ? ROJO : undefined, fontWeight: l.rebajado ? 700 : 400 }}
                    title={l.rebajado ? `Bajo ${a.refNombre} de ${fmt(a.ref)}` : ''}>{fmt(l.precio_lista_unit)}</td>
                <td style={td('right')}>{num(l.descuento) ? fmt(l.descuento) : '—'}</td>
                <td style={td('right')}>{nc ? '−' : ''}{fmt(l.total)}</td>
                <td style={td('right')}>{nc ? '−' : ''}{fmt(Math.abs(l.neto_s))}</td>
                <td style={td('right')}>{l.costo == null ? '—' : (nc ? '−' : '') + fmt(Math.abs(l.costo))}</td>
                <td style={{ ...td('right'), fontWeight: 700, color: l.margen == null ? SLATE : l.margen < 0 ? ROJO : VERDE }}>{l.margen == null ? '—' : (l.margen < 0 ? '−' : '') + fmt(Math.abs(l.margen))}</td>
                <td style={{ ...td('right'), color: colorMargen(l.margen_p, a.minimo), fontWeight: 700 }}>{l.margen_p == null ? '—' : fD(l.margen_p, 1) + '%'}</td>
              </tr>)
          })}</tbody>
        </table>
      </div>
      <div style={{ padding: '8px 12px', fontSize: 11.5, color: SLATE, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        {filas.length > FILAS_INICIALES && <Boton onClick={() => setTodas(v => !v)}>{todas ? 'Ver menos' : `Ver las ${fN(filas.length)} líneas`}</Boton>}
        <span><b style={{ color: ROJO }}>Precio en rojo</b>: bajo {a.refNombre} ({a.ref ? fmt(a.ref) : '—'}). El costo de cada línea es el que el módulo aplica a ese mes y sala. Las notas de crédito restan.</span>
      </div>
    </Panel>
  )
}

/* Mientras un período no tenga el detalle por documento: venta por día */
function Dias({ a }) {
  if (!a.dias.length) return null
  return (
    <Panel titulo="Ventas por día" sinPadding
           sub={a.desdeLineas ? `El detalle por documento está cargado desde el ${fFecha(a.desdeLineas)}; para este período se muestra la venta de cada día.` : 'El detalle por documento se está cargando desde BSALE; mientras tanto se muestra la venta de cada día.'}>
      <div style={{ overflowX: 'auto', maxHeight: 360, overflowY: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.8 }}>
          <thead><tr>{['Fecha', 'Sala', 'Unid.', 'Devueltas', 'Precio c/IVA', 'Venta c/IVA', 'Neto', 'Documentos'].map((h, i) => <th key={h} style={th(i >= 2 ? 'right' : 'left')}>{h}</th>)}</tr></thead>
          <tbody>{a.dias.map(x => {
            const rebajado = a.ref && num(x.qty) > 0 && num(x.bruto) / num(x.qty) < a.ref * 0.97
            return (
              <tr key={`${x.fecha}|${x.sucursal_id}`} style={{ borderBottom: `1px solid ${BORDE}` }}>
                <td style={td()}>{fFecha(x.fecha)}</td>
                <td style={td()}>{nombreSuc(x.sucursal_id)}</td>
                <td style={td('right')}>{fN(x.qty)}</td>
                <td style={td('right')}>{num(x.qty_dev) ? fN(x.qty_dev) : '—'}</td>
                <td style={{ ...td('right'), color: rebajado ? ROJO : INK, fontWeight: rebajado ? 700 : 400 }}>{num(x.qty) ? fmt(num(x.bruto) / num(x.qty)) : '—'}</td>
                <td style={td('right')}>{fmt(x.bruto)}</td>
                <td style={td('right')}>{fmt(x.neto)}</td>
                <td style={td('right')}>{fN(x.documentos)}</td>
              </tr>)
          })}</tbody>
        </table>
      </div>
    </Panel>
  )
}

/* De dónde sale el costo: todas las fuentes y cuál se aplicó */
function Fuentes({ a, sel }) {
  const usadas = new Set(a.fuentesDet.map(f => FUENTE_USADA[f]).filter(Boolean))
  const salaUsada = sel.sucursal
  const ref = a.costoU
  return (
    <Panel titulo="De dónde sale el costo" sinPadding
           sub={a.costoU != null ? `Costo aplicado en el período: ${fmt(a.costoU)} por unidad · ${a.fuentesDet.map(nombreFuente).join(', ') || '—'}` : 'Sin costo aplicado en el período'}>
      {!a.fuentes.length ? <Vacio>Este producto no tiene costo en ninguna fuente del ERP.</Vacio> : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead><tr>{['Fuente', 'Costo', 'Fecha', 'Contra el aplicado', ''].map((h, i) => <th key={i} style={th(i === 1 || i === 3 ? 'right' : 'left')}>{h}</th>)}</tr></thead>
          <tbody>{a.fuentes.map((f, i) => {
            const usada = usadas.has(f.fuente) && (f.fuente !== 'pmp' || !salaUsada || f.sucursal_id === salaUsada) && fuenteEnPeriodo(f, a.periodo)
            const veces = ref && num(f.costo) ? num(f.costo) / ref : null
            const fuera = veces != null && (veces >= 3 || veces <= 1 / 3)
            return (
              <tr key={i} style={{ borderBottom: `1px solid ${BORDE}`, background: usada ? '#EEF6F0' : 'transparent' }}>
                <td style={{ ...td(), whiteSpace: 'normal' }}>{(FUENTE[f.fuente] || (x => x.fuente))(f)}</td>
                <td style={{ ...td('right'), fontWeight: 700, color: fuera ? ROJO : INK }}>{fmt(f.costo)}</td>
                <td style={td()}>{fFecha(f.fecha)}</td>
                <td style={{ ...td('right'), color: fuera ? ROJO : SLATE }}>{veces == null ? '—' : Math.abs(veces - 1) < 0.005 ? 'igual' : `${veces > 1 ? '+' : ''}${fD(100 * (veces - 1), 0)} %`}</td>
                <td style={td()}>{usada && <Tag texto="Se aplicó" color={VERDE} />}{fuera && <Tag texto="Fuera de rango" color={ROJO} />}</td>
              </tr>)
          })}</tbody>
        </table>
      )}
      <div style={{ padding: '8px 12px', fontSize: 11.5, color: SLATE, lineHeight: 1.5 }}>
        Orden del costo: el real de BSALE si el mes tiene el Detalle de ventas cargado; si no, el PMP de BSALE de la sala, luego el del CD,
        el promedio de la red, el maestro de Compras, la última recepción, el último inventario y al final el kardex. El costo se corrige
        en su origen: BSALE (PMP), el maestro de Compras o el costeo de la OC.
      </div>
    </Panel>
  )
}

/* Historia de 13 meses del mismo ámbito (sala o canal) */
function Historia({ a }) {
  const meses = a.historia
  if (!meses.length) return null
  return (
    <Panel titulo="Historia de los últimos 13 meses" sinPadding sub="mismo ámbito del detalle · precios con IVA por unidad, desde el detalle por documento">
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.8 }}>
          <thead><tr>{['Mes', 'Unid.', 'Precio doc. c/IVA', 'Desc. %', 'Cobrado c/IVA', 'Venta neta', 'Costo', 'Margen', 'Margen %', 'Costo'].map((h, i) =>
            <th key={i} style={th(i && i < 9 ? 'right' : 'left')}>{h}</th>)}</tr></thead>
          <tbody>{meses.map(m => {
            const q = num(m.qty_lineas)
            const real = num(m.venta_real) > 0 && Math.abs(num(m.venta_real) - num(m.venta)) < 1
            const sinCosto = m.costo == null || (num(m.venta_sin_costo) > 0 && !num(m.costo))
            const mp = num(m.venta) > 0 && m.margen != null ? pct(m.margen, m.venta) : null
            return (
              <tr key={m.periodo} style={{ borderBottom: `1px solid ${BORDE}` }}>
                <td style={{ ...td(), fontWeight: 700 }}>{nombrePeriodo(m.periodo)}</td>
                <td style={td('right')}>{fN(m.qty)}</td>
                <td style={td('right')}>{q ? fmt(num(m.lista_bruto) / q) : '—'}</td>
                <td style={td('right')}>{q && num(m.descuento) ? fD(pct(m.descuento, m.lista_bruto), 1) + '%' : '—'}</td>
                <td style={td('right')}>{q ? fmt(num(m.total_bruto) / q) : '—'}</td>
                <td style={td('right')}>{fmt(m.venta)}</td>
                <td style={td('right')}>{m.costo == null ? '—' : fmt(m.costo)}</td>
                <td style={{ ...td('right'), color: num(m.margen) < 0 ? ROJO : INK }}>{m.margen == null ? '—' : fmt(m.margen)}</td>
                <td style={{ ...td('right'), color: colorMargen(mp, a.minimo), fontWeight: 700 }}>{mp == null ? '—' : fD(mp, 1) + '%'}</td>
                <td style={td()}>{sinCosto ? <Tag texto="Sin costo" color={MORADO} /> : <Tag texto={real ? 'Real' : 'Estimado'} color={real ? VERDE : AMBAR} />}</td>
              </tr>)
          })}</tbody>
        </table>
      </div>
    </Panel>
  )
}
