/* ════════════════════════════════════════════════════════════════════
   InvRentabilidad.jsx — Rentabilidad por producto (app Inventario)
   sub = resumen     margen del período y del año en curso: por mes,
                     segmento y sala, y lo primero que hay que corregir
         categorias  margen de cada categoría contra su mínimo
         alertas     qué corregir y quién lo está gestionando
         base        planilla: margen realizado del período, o precio
                     vigente contra costo actual y de reposición
         reglas      reglas de las alertas, mínimos por categoría y
                     estado de los datos (costo real o estimado)
   RentFicha         bloque de rentabilidad en la ficha del producto,
                     con la gestión de sus alertas
   Decisiones de JP (09-12-2026): vive en Inventario; el margen realizado
   usa el costo histórico de BSALE por SKU (estimado mientras el mes no se
   cargue); alerta bajo 20 %; sólo dirección y analistas.
   ════════════════════════════════════════════════════════════════════ */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { DataGrid } from '../finanzas/conciliacion/DataGrid'
import { Panel, KpiStrip, KpiCelda, Boton, Enlace, Tag, Aviso, Leyenda, Cargando, ErrorBox, Vacio, inputEstilo,
         fmt, fN, fD, fCLP, fPct, NAVY, INK, SLATE, BORDE, PAPER, TINTE, ROJO, VERDE, AMBAR } from './invUI'
import { nombreSuc } from './invData'
import { tablaExcel } from './invReportes'
import { RentComposicion } from './InvRentComposicion'
import {
  SEGMENTOS, ORDEN_SEGMENTOS, TIPOS_ALERTA, ORDEN_ALERTAS, ESTADOS_RENT, ACCIONES_RENT, FUENTES_COSTO, DETALLE_COSTO,
  TRAMOS_MARGEN, rangos, nombrePeriodo, hoyCL, sumar, agrupar, porProducto, derivar, pctMargen, colorMargen, aResumen,
  esAlertaDatos, accionSugerida, fetchRentFechaPmp, fetchRentCostosInconsistentes, selComposicion,
  fetchRentResumen, fetchRentControl, fetchRentVigente, fetchRentAlertas, fetchRentConfig, fetchRentBase, fetchRentProducto,
  gestionarAlertaRent, guardarConfigRent, guardarMargenTipo, puedeConfigurarRent, limpiarCacheRent,
} from './rentData'

const num = v => +v || 0
const ORDEN_SUC = ['suc-lg', 'suc-la', 'suc-maipu', 'suc-mp']
const PENDIENTES = ['abierta', 'en_gestion']
const ROLES_CARGA_DETALLE = ['admin', 'dir_general', 'jefe_admin_finanzas', 'contabilidad']
const IVA = 1.19
const MORADO_SC = '#5B2C6F'

const th = (al = 'left') => ({ padding: '6px 8px', textAlign: al, fontSize: 9.5, fontWeight: 700, color: SLATE, textTransform: 'uppercase',
  letterSpacing: 0.4, background: PAPER, borderBottom: `1px solid ${BORDE}`, whiteSpace: 'nowrap' })
const td = (al = 'left') => ({ padding: '6px 8px', textAlign: al, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' })

/* Margen en % con su color (el mínimo cambia el corte) */
function Margen({ p, min = 20, fuerte }) {
  if (p == null) return <span style={{ color: SLATE }}>—</span>
  return <span style={{ color: colorMargen(p, min), fontWeight: fuerte ? 800 : 700 }}>{fD(p, 1)}%</span>
}
/* Barra simple para tablas */
function Barra({ v, max, color = NAVY }) {
  const w = max > 0 ? Math.max(0, Math.min(100, (100 * v) / max)) : 0
  return <div style={{ height: 8, background: BORDE, borderRadius: 4, overflow: 'hidden', minWidth: 80 }}><div style={{ width: `${w}%`, height: '100%', background: color }} /></div>
}
/* Fila de opciones como pastillas */
function Chips({ opciones, valor, onCambio }) {
  return (
    <span style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap' }}>
      {opciones.map(o => (
        <button key={o.k} onClick={() => onCambio(o.k)} title={o.title} style={{
          padding: '4px 10px', borderRadius: 14, cursor: 'pointer', font: 'inherit', fontSize: 11.5, fontWeight: 600,
          border: `1px solid ${valor === o.k ? NAVY : BORDE}`, background: valor === o.k ? NAVY : '#fff', color: valor === o.k ? '#fff' : INK,
        }}>{o.l}{o.n != null ? <span style={{ opacity: 0.7, marginLeft: 5 }}>{o.n}</span> : null}</button>
      ))}
    </span>
  )
}
function Selector({ etiqueta, valor, opciones, onCambio, nombre = x => x, todas = 'Todas' }) {
  return (
    <label style={{ display: 'inline-flex', flexDirection: 'column', gap: 2, fontSize: 9.5, fontWeight: 700, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.4 }}>
      {etiqueta}
      <select value={valor ?? ''} onChange={e => onCambio(e.target.value || undefined)}
              style={{ ...inputEstilo, fontSize: 12, textTransform: 'none', letterSpacing: 0, fontWeight: 500, minWidth: 130 }}>
        {todas && <option value="">{todas}</option>}
        {opciones.map(o => <option key={o} value={o}>{nombre(o)}</option>)}
      </select>
    </label>
  )
}
const Buscar = ({ valor, onCambio }) => (
  <label style={{ display: 'inline-flex', flexDirection: 'column', gap: 2, fontSize: 9.5, fontWeight: 700, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.4, flex: '1 1 200px' }}>
    Buscar
    <input value={valor || ''} onChange={e => onCambio(e.target.value || undefined)} placeholder="SKU o nombre del producto"
           style={{ ...inputEstilo, fontSize: 12, textTransform: 'none', letterSpacing: 0, fontWeight: 500 }} />
  </label>
)
const Filtros = ({ children }) => (
  <div style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 8, padding: '10px 12px', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>{children}</div>
)
const uniq = (rows, k) => [...new Set((rows || []).map(r => r[k]).filter(v => v != null && v !== ''))].sort()
const coincide = (r, q) => { const t = String(q || '').trim().toLowerCase(); return !t || String(r.sku || '').toLowerCase().includes(t) || String(r.producto || '').toLowerCase().includes(t) }
const minDe = (cfg, porTipo, tipo, canal) => {
  const t = (porTipo || []).find(x => x.tipo_producto === tipo)
  if (t) return 100 * num(t.margen_min)
  if (canal === 'mayorista' && cfg?.margen_min_mayorista != null) return 100 * num(cfg.margen_min_mayorista)
  return 100 * num(cfg?.margen_min ?? 0.2)
}
const irACargaDetalle = () => {
  try { window.location.hash = '#go/finanzas/contabilidad/control'; window.location.reload() } catch { /* sin navegador */ }
}

/* Selector de período compartido por las pantallas */
function Periodo({ rango, setPeriodo, disponibles }) {
  const rs = useMemo(() => rangos(), [])
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 10, fontWeight: 800, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.5 }}>Período</span>
      <Chips opciones={rs.map(r => ({ k: r.k, l: r.l, title: `${nombrePeriodo(r.desde)} a ${nombrePeriodo(r.hasta)}${r.nota ? ' · ' + r.nota : ''}` }))}
             valor={rango.k} onCambio={k => setPeriodo({ k })} />
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: SLATE }}>
        o desde
        <select value={rango.desde} onChange={e => setPeriodo({ k: 'custom', desde: e.target.value, hasta: e.target.value > rango.hasta ? e.target.value : rango.hasta })} style={{ ...inputEstilo, fontSize: 11.5, padding: '3px 6px' }}>
          {disponibles.map(p => <option key={p} value={p}>{nombrePeriodo(p)}</option>)}
        </select>
        hasta
        <select value={rango.hasta} onChange={e => setPeriodo({ k: 'custom', desde: e.target.value < rango.desde ? e.target.value : rango.desde, hasta: e.target.value })} style={{ ...inputEstilo, fontSize: 11.5, padding: '3px 6px' }}>
          {disponibles.map(p => <option key={p} value={p}>{nombrePeriodo(p)}</option>)}
        </select>
      </span>
    </div>
  )
}

/* ════════════ CONTENEDOR ════════════ */
export function InvRentabilidad({ sub = 'resumen', cu, onProducto, ir, version = 0 }) {
  const rs = useMemo(() => rangos(), [])
  const [periodo, setPeriodo] = useState(() => { try { return JSON.parse(localStorage.getItem('rent_periodo') || 'null') || { k: 'anio' } } catch { return { k: 'anio' } } })
  useEffect(() => { try { localStorage.setItem('rent_periodo', JSON.stringify(periodo)) } catch { /* sin storage */ } }, [periodo])
  const rango = useMemo(() => {
    if (periodo.k === 'custom' && periodo.desde && periodo.hasta)
      return { k: 'custom', l: periodo.desde === periodo.hasta ? nombrePeriodo(periodo.desde) : `${nombrePeriodo(periodo.desde)} a ${nombrePeriodo(periodo.hasta)}`, desde: periodo.desde, hasta: periodo.hasta }
    return rs.find(r => r.k === periodo.k) || rs[0]
  }, [periodo, rs])

  const [datos, setDatos] = useState(null)
  const [err, setErr] = useState('')
  const [consultaBase, setConsultaBase] = useState(null)   // { filtros, titulo, modo }
  const [detalle, setDetalle] = useState(null)             // composición del margen abierta
  const cargar = useCallback(async forzar => {
    setErr('')
    try {
      const [resumen, control, alertas, config, fechaPmp] = await Promise.all([fetchRentResumen(forzar), fetchRentControl(forzar), fetchRentAlertas(forzar), fetchRentConfig(forzar), fetchRentFechaPmp(forzar).catch(() => null)])
      setDatos({ resumen, control, alertas, config, fechaPmp })
    } catch (e) { setErr(e.message) }
  }, [])
  useEffect(() => { cargar() }, [cargar])
  useEffect(() => { if (version > 0) cargar(true) }, [version, cargar])

  /* Ir a la planilla ya filtrada. Si se entra desde el menú, entra limpia (como la Base de datos de Inventario) */
  const desdeEnlace = useRef(false)
  const irBase = useCallback((filtros, titulo, modo = 'realizado') => { desdeEnlace.current = true; setConsultaBase({ filtros, titulo, modo }); ir('rent', 'base') }, [ir])
  useEffect(() => { if (sub === 'base' && !desdeEnlace.current) setConsultaBase(null); desdeEnlace.current = false }, [sub])
  const disponibles = useMemo(() => [...new Set((datos?.resumen || []).map(r => r.periodo))].sort().reverse(), [datos])

  if (err) return <ErrorBox>No se pudo cargar la rentabilidad: {err} <Enlace onClick={() => cargar(true)}>Reintentar</Enlace></ErrorBox>
  if (!datos) return <Cargando>Calculando márgenes…</Cargando>
  const cfg = datos.config.cfg, porTipo = datos.config.porTipo
  if (!cfg) return <ErrorBox>Tu usuario no tiene acceso a la rentabilidad por producto.</ErrorBox>
  /* Detalle de una fila: cómo se compone su margen (ctx: modo, rango y si las salas van sumadas) */
  const onDetalle = (r, ctx = {}) => {
    if (!r?.sku) return
    const canal = r.canal || (r.sucursal_id === 'suc-mp' ? 'mayorista' : 'tiendas')
    setDetalle(selComposicion(r, { ...ctx, minimo: minDe(cfg, porTipo, r.tipo_producto, canal) }))
  }
  const comun = { cfg, porTipo, rango, onProducto, onDetalle, irBase, ir, cu }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {['resumen', 'categorias', 'base'].includes(sub) && (sub !== 'base' || (consultaBase?.modo ?? 'realizado') === 'realizado') &&
        <Periodo rango={rango} setPeriodo={setPeriodo} disponibles={disponibles} />}
      {sub === 'resumen' && <Resumen {...comun} datos={datos} setPeriodo={setPeriodo} />}
      {sub === 'categorias' && <Categorias {...comun} alertas={datos.alertas} />}
      {sub === 'alertas' && <Alertas {...comun} alertas={datos.alertas} />}
      {sub === 'base' && <Base {...comun} consulta={consultaBase} setConsulta={setConsultaBase} />}
      {sub === 'reglas' && <Reglas {...comun} control={datos.control} onGuardado={() => { limpiarCacheRent(); cargar(true) }} />}
      <RentComposicion sel={detalle} onCerrar={() => setDetalle(null)} onFicha={s => { setDetalle(null); onProducto(s) }} />
    </div>
  )
}

/* ════════════ RESUMEN ════════════ */
function Resumen({ datos, cfg, rango, onDetalle, irBase, ir, cu, setPeriodo }) {
  const minG = 100 * num(cfg.margen_min)
  const anio = hoyCL().getFullYear()
  const enRango = r => r.periodo >= rango.desde && r.periodo <= rango.hasta
  const filas = datos.resumen.filter(enRango)
  const t = sumar(filas)
  const filasAnio = datos.resumen.filter(r => r.periodo.startsWith(`${anio}-`))
  const tAnio = sumar(filasAnio)
  const porMes = agrupar(filasAnio, 'periodo').sort((a, b) => a.k.localeCompare(b.k))
  const maxMes = Math.max(1, ...porMes.map(m => m.venta))
  const porSeg = ORDEN_SEGMENTOS.map(s => ({ s, ...sumar(filas.filter(r => r.segmento === s)) })).filter(x => x.venta !== 0)
  const porSuc = ORDEN_SUC.map(s => ({ s, ...sumar(filas.filter(r => r.sucursal_id === s && r.segmento !== 'servicio')) })).filter(x => x.venta !== 0)
  const pend = datos.alertas.filter(a => PENDIENTES.includes(a.estado))
  const pendPlata = pend.filter(a => !esAlertaDatos(a)), pendDatos = pend.filter(esAlertaDatos)
  const impactoPend = pendPlata.reduce((a, x) => a + num(x.impacto), 0)
  const ventaDatos = pendDatos.reduce((a, x) => a + num(x.neto_venta), 0)
  const top = [...pendPlata].sort((a, b) => num(b.impacto) - num(a.impacto)).slice(0, 10)
  const diasPmp = datos.fechaPmp ? Math.round((hoyCL() - new Date(datos.fechaPmp + 'T12:00:00')) / 86400000) : null
  const ctrl = datos.control.filter(enRango)
  const estimados = ctrl.filter(c => num(c.venta_estimada) > 0.01 * num(c.venta))
  const puedeCargar = ROLES_CARGA_DETALLE.includes(cu?.rol)

  return (
    <>
      {estimados.length > 0 && (
        <Aviso>
          <b>{estimados.length === ctrl.length ? 'Todo el período' : `${estimados.length} de ${ctrl.length} meses`} con costo estimado</b> ({estimados.map(c => nombrePeriodo(c.periodo)).join(', ')}).
          Mientras no se cargue el Detalle de ventas de BSALE de esos meses, el costo de cada producto es el actual y no el del día de la venta;
          en 2026 eso deja el margen entre 2 y 5 puntos bajo el real, porque los costos subieron.{' '}
          {puedeCargar
            ? <Enlace onClick={irACargaDetalle}>Cargar el Detalle de ventas (Finanzas › Contabilidad › Ventas contra BSALE) ›</Enlace>
            : <>Lo carga Finanzas en Contabilidad › Ventas contra BSALE.</>}
        </Aviso>
      )}
      {diasPmp != null && diasPmp > 30 && (
        <Aviso>
          <b>El costo actual es el PMP de BSALE del {datos.fechaPmp}, de hace {diasPmp} días.</b> Las alertas y el precio mínimo se calculan con ese costo: los lotes recibidos después
          todavía no están. Para ponerlo al día, cargar el Excel de stock de BSALE en Compras.
        </Aviso>
      )}
      <KpiStrip>
        <KpiCelda l="Venta neta" v={fmt(t.venta)} sub={rango.l} color={NAVY} />
        <KpiCelda l="Margen" v={fmt(t.margen)} sub="venta con costo − costo" color={VERDE} />
        <KpiCelda l="Margen %" v={fPct(t.margenPct)} sub={`mínimo ${fD(minG, 0)} %`} color={colorMargen(t.margenPct, minG)} destacar />
        {rango.k !== 'anio' && <KpiCelda l={`Año ${anio}`} v={fPct(tAnio.margenPct)} sub={`${fCLP(tAnio.venta)} de venta`} color={NAVY} />}
        <KpiCelda l="Costo real BSALE" v={t.pctReal == null ? '—' : fPct(t.pctReal, 0)} sub="de la venta de productos" color={num(t.pctReal) >= 99 ? VERDE : AMBAR}
                  onClick={() => ir('rent', 'reglas')} title="Ver el estado de los datos por mes" />
        <KpiCelda l="Vendido sin costo" v={fmt(t.ventaSinCosto)} sub="no entra al margen" color={t.ventaSinCosto > 0 ? MORADO_SC : SLATE}
                  onClick={() => irBase({ fuente: ['sin_costo'] }, 'Vendido sin costo')} />
        <KpiCelda l="Despachos cobrados" v={fmt(t.ventaServicio)} sub="servicio, sin costo de producto" color={SLATE} />
        <KpiCelda l="Precio o costo por corregir" v={fN(pendPlata.length)} sub={`${fCLP(impactoPend)} en juego (90 días)`} color={pendPlata.length ? ROJO : VERDE} destacar={pendPlata.length > 0}
                  onClick={() => ir('rent', 'alertas')} title="Bajo costo, margen bajo, próximo lote y devolución alta" />
        <KpiCelda l="Datos por corregir" v={fN(pendDatos.length)} sub={`${fCLP(ventaDatos)} de venta sin margen legible`} color={pendDatos.length ? MORADO_SC : VERDE}
                  onClick={() => ir('rent', 'alertas')} title="Errores de unidad o costo y productos vendidos sin costo" />
      </KpiStrip>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(460px, 1fr))', gap: 12, alignItems: 'start' }}>
        <Panel titulo={`Margen mes a mes · ${anio}`} sub="clic en un mes para analizarlo; la venta del mes en curso es hasta ayer" sinPadding
          acciones={<Ex onExcel={() => tablaExcel(porMes.map(m => ({ ...m, periodo: m.k })), [
            { k: 'periodo', l: 'Mes' }, { k: 'venta', l: 'Venta neta', num: true }, { k: 'ventaConCosto', l: 'Venta con costo', num: true },
            { k: 'costo', l: 'Costo', num: true }, { k: 'margen', l: 'Margen', num: true }, { k: 'margenPct', l: 'Margen %', crudo: r => r.margenPct == null ? '' : +r.margenPct.toFixed(1) },
            { k: 'ventaReal', l: 'Venta con costo real', num: true }, { k: 'ventaEstimada', l: 'Venta con costo estimado', num: true }, { k: 'ventaSinCosto', l: 'Venta sin costo', num: true },
          ], `rentabilidad_mensual_${anio}`)} />}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr>{['Mes', 'Venta neta', '', 'Margen', 'Margen %', 'Costo'].map((h, i) => <th key={i} style={th(i === 0 || i === 2 || i === 5 ? 'left' : 'right')}>{h}</th>)}</tr></thead>
              <tbody>{porMes.map(m => {
                const sel = m.k >= rango.desde && m.k <= rango.hasta
                const real = m.ventaConCosto + m.ventaSinCosto > 0 ? m.ventaReal / (m.ventaConCosto + m.ventaSinCosto) : 0
                return (
                  <tr key={m.k} className="inv-fila" onClick={() => setPeriodo({ k: 'custom', desde: m.k, hasta: m.k })}
                      style={{ borderBottom: `1px solid ${BORDE}`, cursor: 'pointer', background: sel ? TINTE : undefined }}>
                    <td style={{ ...td(), fontWeight: 700, color: NAVY }}>{nombrePeriodo(m.k)}</td>
                    <td style={td('right')}>{fmt(m.venta)}</td>
                    <td style={{ ...td(), width: '22%' }}><Barra v={m.venta} max={maxMes} color={sel ? NAVY : '#9AA5BD'} /></td>
                    <td style={td('right')}>{fmt(m.margen)}</td>
                    <td style={td('right')}><Margen p={m.margenPct} min={minG} /></td>
                    <td style={td()}>{real >= 0.99 ? <Tag texto="Real BSALE" color={VERDE} /> : real > 0 ? <Tag texto={`Real ${fD(100 * real, 0)}%`} color={AMBAR} /> : <Tag texto="Estimado" color={AMBAR} />}</td>
                  </tr>)
              })}
                <tr style={{ background: PAPER }}>
                  <td style={{ ...td(), fontWeight: 800 }}>Año {anio}</td>
                  <td style={{ ...td('right'), fontWeight: 800 }}>{fmt(tAnio.venta)}</td>
                  <td />
                  <td style={{ ...td('right'), fontWeight: 800 }}>{fmt(tAnio.margen)}</td>
                  <td style={td('right')}><Margen p={tAnio.margenPct} min={minG} fuerte /></td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Panel titulo="Por segmento" sub={`${rango.l} · clic para ver los productos`} sinPadding>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr>{['Segmento', 'Venta neta', '% venta', 'Margen', 'Margen %'].map((h, i) => <th key={h} style={th(i ? 'right' : 'left')}>{h}</th>)}</tr></thead>
              <tbody>{porSeg.map(x => (
                <tr key={x.s} className="inv-fila" onClick={() => irBase({ segmento: [x.s] }, SEGMENTOS[x.s].l)} style={{ borderBottom: `1px solid ${BORDE}`, cursor: 'pointer' }}
                    title={SEGMENTOS[x.s].d}>
                  <td style={td()}><Tag texto={SEGMENTOS[x.s].l} color={SEGMENTOS[x.s].c} /></td>
                  <td style={td('right')}>{fmt(x.venta)}</td>
                  <td style={{ ...td('right'), color: SLATE }}>{t.venta ? fD((100 * x.venta) / t.venta, 1) + '%' : '—'}</td>
                  <td style={td('right')}>{x.s === 'servicio' ? <span style={{ color: SLATE }}>—</span> : fmt(x.margen)}</td>
                  <td style={td('right')}>{x.s === 'servicio' ? <span style={{ color: SLATE, fontSize: 11 }}>sin costo de producto</span> : <Margen p={x.margenPct} min={minG} />}</td>
                </tr>))}</tbody>
            </table>
          </Panel>
          <Panel titulo="Por sala" sub="productos, sin despachos · clic para ver los productos de la sala" sinPadding>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr>{['Sala', 'Venta neta', 'Margen', 'Margen %', 'Sin costo'].map((h, i) => <th key={h} style={th(i ? 'right' : 'left')}>{h}</th>)}</tr></thead>
              <tbody>{porSuc.map(x => (
                <tr key={x.s} className="inv-fila" onClick={() => irBase({ sucursal_id: [x.s] }, `Productos de ${nombreSuc(x.s)}`)} style={{ borderBottom: `1px solid ${BORDE}`, cursor: 'pointer' }}>
                  <td style={{ ...td(), fontWeight: 700 }}>{nombreSuc(x.s)}{x.s === 'suc-mp' ? <span style={{ color: SLATE, fontWeight: 500 }}> · mayorista</span> : null}</td>
                  <td style={td('right')}>{fmt(x.venta)}</td>
                  <td style={td('right')}>{fmt(x.margen)}</td>
                  <td style={td('right')}><Margen p={x.margenPct} min={minG} /></td>
                  <td style={{ ...td('right'), color: x.ventaSinCosto > 0 ? MORADO_SC : SLATE }}>{x.ventaSinCosto > 0 ? fmt(x.ventaSinCosto) : '—'}</td>
                </tr>))}</tbody>
            </table>
          </Panel>
        </div>
      </div>

      <Panel titulo="Lo primero que hay que corregir" sub="precio o costo: alertas sin cerrar, por plata en juego en los últimos 90 días · clic para ver cómo se compone el margen" sinPadding
        acciones={<Enlace onClick={() => ir('rent', 'alertas')}>Ver todas ({fN(pend.length)}) ›</Enlace>}>
        {pendDatos.length > 0 && (
          <div style={{ padding: '7px 12px', fontSize: 12, color: INK, borderBottom: `1px solid ${BORDE}`, background: PAPER }}>
            <b style={{ color: MORADO_SC }}>Además, {fN(pendDatos.length)} producto{pendDatos.length > 1 ? 's' : ''} con datos por corregir</b> (error de unidad o costo, o vendidos sin costo; {fCLP(ventaDatos)} de venta):
            mientras no se corrijan en BSALE, su margen no se puede leer. <Enlace onClick={() => ir('rent', 'alertas')}>Verlos ›</Enlace>
          </div>
        )}
        {top.length === 0 ? <Vacio>No hay alertas de precio o costo pendientes.</Vacio> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr>{['Alerta', 'Producto', 'Canal', 'Precio neto', 'Costo', 'Margen', 'Precio mínimo', 'En juego', 'Qué hacer', 'Estado'].map((h, i) =>
                <th key={h} style={th(i >= 3 && i <= 7 ? 'right' : 'left')}>{h}</th>)}</tr></thead>
              <tbody>{top.map(a => (
                <tr key={`${a.sku}|${a.canal}|${a.tipo}`} className="inv-fila" onClick={() => onDetalle(a, { modo: 'vigente' })} style={{ borderBottom: `1px solid ${BORDE}`, cursor: 'pointer' }}>
                  <td style={td()}><Tag texto={TIPOS_ALERTA[a.tipo].corto} color={TIPOS_ALERTA[a.tipo].c} /></td>
                  <td style={{ ...td(), whiteSpace: 'normal', minWidth: 220 }}><b>{a.producto}</b> <span style={{ color: SLATE }}>· {a.sku}</span></td>
                  <td style={td()}>{a.canal === 'mayorista' ? 'Mayorista' : 'Salas'}</td>
                  <td style={td('right')}>{fmt(a.precio)}</td>
                  <td style={td('right')}>{a.costo_unit ? fmt(a.costo_unit) : '—'}</td>
                  <td style={td('right')}><Margen p={a.margen_pct == null ? null : 100 * a.margen_pct} min={100 * num(a.margen_min)} /></td>
                  <td style={{ ...td('right'), fontWeight: 700 }}>{a.precio_min_neto ? fmt(a.precio_min_neto) : '—'}</td>
                  <td style={{ ...td('right'), fontWeight: 700, color: ROJO }}>{fmt(a.impacto)}</td>
                  <td style={{ ...td(), whiteSpace: 'normal', minWidth: 240, fontSize: 11.5 }}>{accionSugerida(a)}</td>
                  <td style={td()}><Tag texto={ESTADOS_RENT[a.estado].l} color={ESTADOS_RENT[a.estado].c} /></td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </Panel>

      <Leyenda items={[
        { t: 'Margen', d: 'venta neta menos costo de lo vendido. Las devoluciones restan venta y costo.' },
        { t: 'Costo real BSALE', d: 'el costo con que BSALE registró cada venta (Detalle de ventas). Cuadra con el costo de ventas del EERR.' },
        { t: 'Costo estimado', d: 'para los meses sin Detalle de ventas: PMP actual de BSALE de cada sala; los kits, con la suma de sus componentes.' },
        { t: 'En juego', d: 'pérdida, brecha al margen mínimo o monto devuelto en los últimos 90 días, según la alerta.' },
        ...ORDEN_SEGMENTOS.map(s => ({ c: SEGMENTOS[s].c, t: SEGMENTOS[s].l, d: SEGMENTOS[s].d })),
      ]} />
    </>
  )
}
function Ex({ onExcel }) {
  return <button onClick={onExcel} style={{ ...inputEstilo, cursor: 'pointer', fontWeight: 600, color: NAVY, padding: '3px 10px' }}>Excel</button>
}

/* ════════════ POR CATEGORÍA ════════════ */
function Categorias({ cfg, porTipo, rango, irBase, alertas }) {
  const [base, setBase] = useState(null), [err, setErr] = useState('')
  const [seg, setSeg] = useState('productos')
  useEffect(() => {
    let vivo = true; setBase(null); setErr('')
    fetchRentBase(rango.desde, rango.hasta).then(b => { if (vivo) setBase(b) }).catch(e => { if (vivo) setErr(e.message) })
    return () => { vivo = false }
  }, [rango.desde, rango.hasta])
  const minG = 100 * num(cfg.margen_min)
  const filas = useMemo(() => {
    if (!base) return []
    const f = base.filter(r => r.segmento !== 'servicio' && (seg === 'productos' ? r.segmento !== 'mayorista' : r.segmento === seg))
    const total = f.reduce((a, r) => a + num(r.venta), 0)
    const nAle = {}
    for (const a of alertas) if (PENDIENTES.includes(a.estado)) nAle[a.tipo_producto] = (nAle[a.tipo_producto] || 0) + 1
    return agrupar(f, 'tipo_producto').map(g => {
      const min = minDe(cfg, porTipo, g.k, seg === 'mayorista' ? 'mayorista' : 'tiendas')
      return {
        tipo_producto: g.k, familia: g.filas[0]?.familia || '', venta: g.venta, part: total ? (100 * g.venta) / total : 0,
        margen: g.margen, margen_pct: g.margenPct, min, brecha: g.margenPct == null ? null : g.margenPct - min,
        skus: new Set(g.filas.map(r => r.sku)).size, alertas: nAle[g.k] || 0, sin_costo: g.ventaSinCosto,
        propio: (porTipo || []).some(x => x.tipo_producto === g.k),
      }
    })
  }, [base, seg, cfg, porTipo, alertas])
  if (err) return <ErrorBox>{err}</ErrorBox>
  if (!base) return <Cargando>Calculando por categoría…</Cargando>
  const bajo = filas.filter(f => f.brecha != null && f.brecha < 0)
  const cols = [
    { key: 'tipo_producto', label: 'Categoría', width: 230 },
    { key: 'familia', label: 'Familia', width: 160 },
    { key: 'venta', label: 'Venta neta', width: 125, align: 'right', render: r => fmt(r.venta) },
    { key: 'part', label: '% venta', width: 75, align: 'right', render: r => fD(r.part, 1) + '%' },
    { key: 'margen', label: 'Margen', width: 120, align: 'right', render: r => fmt(r.margen) },
    { key: 'margen_pct', label: 'Margen %', width: 85, align: 'right', render: r => <Margen p={r.margen_pct} min={r.min} /> },
    { key: 'min', label: 'Mínimo', width: 75, align: 'right', render: r => <span title={r.propio ? 'Mínimo propio de la categoría' : 'Mínimo general'}>{fD(r.min, 0)}%{r.propio ? ' *' : ''}</span> },
    { key: 'brecha', label: 'Sobre el mínimo', width: 105, align: 'right',
      render: r => r.brecha == null ? '—' : <b style={{ color: r.brecha < 0 ? ROJO : VERDE }}>{r.brecha >= 0 ? '+' : ''}{fD(r.brecha, 1)} pts</b> },
    { key: 'skus', label: 'Productos', width: 80, align: 'right', render: r => fN(r.skus) },
    { key: 'alertas', label: 'Alertas', width: 70, align: 'right', render: r => r.alertas ? <b style={{ color: ROJO }}>{r.alertas}</b> : '—' },
    { key: 'sin_costo', label: 'Vendido sin costo', width: 120, align: 'right', render: r => r.sin_costo > 0 ? <span style={{ color: MORADO_SC }}>{fmt(r.sin_costo)}</span> : '—' },
  ]
  return (
    <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10, fontWeight: 800, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.5 }}>Segmento</span>
        <Chips valor={seg} onCambio={setSeg} opciones={[
          { k: 'productos', l: 'Salas (primera, kits y segunda)' }, { k: 'primera', l: 'Primera' }, { k: 'kit', l: 'Kits' },
          { k: 'segunda', l: 'Segunda selección' }, { k: 'mayorista', l: 'Mayorista CD' }]} />
      </div>
      {bajo.length > 0 && <Aviso tono="rojo"><b>{bajo.length} categoría{bajo.length > 1 ? 's' : ''} bajo su margen mínimo</b> en {rango.l}: {bajo.slice(0, 6).map(f => `${f.tipo_producto} (${fD(f.margen_pct, 1)}%)`).join(', ')}{bajo.length > 6 ? '…' : ''}.</Aviso>}
      <div style={{ height: 'calc(100vh - 300px)', minHeight: 420 }}>
        <DataGrid title={`Margen por categoría · ${rango.l} · ${filas.length} categorías`} exportName="rentabilidad_categorias"
          columns={cols} rows={filas} getRowId={r => r.tipo_producto}
          onRowClick={r => irBase({ tipo_producto: [r.tipo_producto], ...(seg === 'productos' ? {} : { segmento: [seg] }) }, `Categoría ${r.tipo_producto}`)}
          emptyText="Sin ventas en el período" />
      </div>
      <div style={{ fontSize: 11, color: SLATE }}>
        Clic en una categoría abre sus productos. * mínimo propio de la categoría; el resto usa el general ({fD(minG, 0)} %). Los mínimos se ajustan en Rentabilidad › Reglas y datos.
      </div>
    </>
  )
}

/* Columnas compartidas por las planillas de alertas y de precio vigente */
const COL_VAR_PRECIO = {
  key: 'var_precio_pct', label: 'Var. precio', width: 90, align: 'right', value: r => r.var_precio_pct == null ? null : +(100 * r.var_precio_pct).toFixed(1),
  render: r => r.var_precio_pct == null ? '—'
    : <span title={`Precio neto de los 90 días anteriores: ${fmt(r.precio_previo)}`} style={{ color: r.var_precio_pct <= -0.1 ? ROJO : r.var_precio_pct >= 0.1 ? VERDE : SLATE, fontWeight: Math.abs(r.var_precio_pct) >= 0.1 ? 700 : 400 }}>
        {r.var_precio_pct > 0 ? '+' : ''}{fD(100 * r.var_precio_pct, 1)}%</span>,
}
const COL_COSTO_LOTE = {
  key: 'costo_repo', label: 'Costo próximo lote', width: 125, align: 'right',
  render: r => !r.costo_repo ? '—' : r.repo_vigente === false
    ? <span style={{ color: SLATE }} title="Lote anterior al costo actual: ya está dentro del PMP, no es un lote próximo">{fmt(r.costo_repo)} *</span>
    : fmt(r.costo_repo),
}

/* ════════════ ALERTAS ════════════ */
function Alertas({ alertas, onProducto }) {
  const [f, setF] = useState({ estado: 'pendientes' })
  const poner = (k, v) => setF(x => ({ ...x, [k]: v }))
  const visibles = useMemo(() => alertas.filter(a =>
    (!f.tipo || a.tipo === f.tipo) && (!f.canal || a.canal === f.canal) && (!f.tipo_producto || a.tipo_producto === f.tipo_producto)
    && (f.estado === 'todas' || (f.estado === 'pendientes' ? PENDIENTES.includes(a.estado) : a.estado === f.estado)) && coincide(a, f.q)
  ), [alertas, f])
  const base = alertas.filter(a => (f.estado === 'todas' || (f.estado === 'pendientes' ? PENDIENTES.includes(a.estado) : a.estado === f.estado)))
  const porTipo = ORDEN_ALERTAS.map(t => ({ t, fs: base.filter(a => a.tipo === t) }))
  const cols = [
    { key: 'tipo', label: 'Alerta', width: 120, value: r => TIPOS_ALERTA[r.tipo].corto, render: r => <Tag texto={TIPOS_ALERTA[r.tipo].corto} color={TIPOS_ALERTA[r.tipo].c} /> },
    { key: 'sku', label: 'SKU', width: 120 },
    { key: 'producto', label: 'Producto', width: 250 },
    { key: 'tipo_producto', label: 'Categoría', width: 160 },
    { key: 'canal', label: 'Canal', width: 85, value: r => r.canal === 'mayorista' ? 'Mayorista' : 'Salas' },
    { key: 'neto_venta', label: 'Venta 90 días', width: 115, align: 'right', render: r => fmt(r.neto_venta) },
    { key: 'precio', label: 'Precio neto', width: 95, align: 'right', render: r => fmt(r.precio) },
    COL_VAR_PRECIO,
    { key: 'costo_unit', label: 'Costo actual', width: 95, align: 'right', render: r => r.costo_unit ? fmt(r.costo_unit) : '—' },
    { key: 'margen_pct', label: 'Margen', width: 80, align: 'right', value: r => r.margen_pct == null ? null : +(100 * r.margen_pct).toFixed(1),
      render: r => <Margen p={r.margen_pct == null ? null : 100 * r.margen_pct} min={100 * num(r.margen_min)} /> },
    COL_COSTO_LOTE,
    { key: 'margen_repo_pct', label: 'Margen próximo lote', width: 125, align: 'right', value: r => r.margen_repo_pct == null ? null : +(100 * r.margen_repo_pct).toFixed(1),
      render: r => <Margen p={r.margen_repo_pct == null ? null : 100 * r.margen_repo_pct} min={100 * num(r.margen_min)} /> },
    { key: 'margen_min', label: 'Mínimo', width: 70, align: 'right', value: r => +(100 * num(r.margen_min)).toFixed(1), render: r => fD(100 * num(r.margen_min), 0) + '%' },
    { key: 'precio_min_neto', label: 'Precio mínimo neto', width: 125, align: 'right', render: r => r.precio_min_neto ? <b>{fmt(r.precio_min_neto)}</b> : '—' },
    { key: 'precio_min_bruto', label: 'Precio mínimo con IVA', width: 135, align: 'right', value: r => r.precio_min_neto ? Math.round(r.precio_min_neto * IVA) : null,
      render: r => r.precio_min_neto ? fmt(Math.round(r.precio_min_neto * IVA)) : '—' },
    { key: 'impacto', label: 'En juego', width: 105, align: 'right', render: r => <b style={{ color: ROJO }}>{fmt(r.impacto)}</b> },
    { key: 'accion_sugerida', label: 'Qué hacer', width: 320, value: accionSugerida },
    { key: 'estado', label: 'Estado', width: 105, value: r => ESTADOS_RENT[r.estado].l, render: r => <Tag texto={ESTADOS_RENT[r.estado].l} color={ESTADOS_RENT[r.estado].c} /> },
    { key: 'responsable', label: 'Responsable', width: 120 },
    { key: 'accion', label: 'Acción decidida', width: 160 },
    { key: 'nota', label: 'Nota', width: 220 },
    { key: 'actualizado_at', label: 'Gestionada', width: 100, fecha: true, value: r => r.actualizado_at ? String(r.actualizado_at).slice(0, 10) : '' },
  ]
  return (
    <>
      <KpiStrip>
        {porTipo.map(({ t, fs }) => (
          <KpiCelda key={t} l={TIPOS_ALERTA[t].corto} v={fN(fs.length)} sub={fCLP(fs.reduce((a, x) => a + num(x.impacto), 0)) + ' en juego'}
                    color={TIPOS_ALERTA[t].c} destacar={f.tipo === t} title={TIPOS_ALERTA[t].d}
                    onClick={() => poner('tipo', f.tipo === t ? undefined : t)} />
        ))}
      </KpiStrip>
      <Filtros>
        <Selector etiqueta="Alerta" valor={f.tipo} opciones={ORDEN_ALERTAS} nombre={k => TIPOS_ALERTA[k].l} onCambio={v => poner('tipo', v)} />
        <Selector etiqueta="Canal" valor={f.canal} opciones={['tiendas', 'mayorista']} nombre={k => k === 'mayorista' ? 'Mayorista CD' : 'Salas'} onCambio={v => poner('canal', v)} />
        <Selector etiqueta="Estado" valor={f.estado} todas={null} opciones={['pendientes', 'todas', ...Object.keys(ESTADOS_RENT)]}
                  nombre={k => k === 'pendientes' ? 'Por gestionar (sin cerrar)' : k === 'todas' ? 'Todas' : ESTADOS_RENT[k].l} onCambio={v => poner('estado', v || 'pendientes')} />
        <Selector etiqueta="Categoría" valor={f.tipo_producto} opciones={uniq(alertas, 'tipo_producto')} onCambio={v => poner('tipo_producto', v)} />
        <Buscar valor={f.q} onCambio={v => poner('q', v)} />
      </Filtros>
      {f.tipo && <Aviso tono="azul"><b>{TIPOS_ALERTA[f.tipo].l}.</b> {TIPOS_ALERTA[f.tipo].d} <b>Qué hacer:</b> {TIPOS_ALERTA[f.tipo].accion.toLowerCase()}.</Aviso>}
      <div style={{ height: 'calc(100vh - 340px)', minHeight: 420 }}>
        <DataGrid title={`Alertas de rentabilidad · ${fN(visibles.length)}`} exportName="rentabilidad_alertas"
          columns={cols} rows={visibles} getRowId={r => `${r.sku}|${r.canal}|${r.tipo}`} onRowClick={r => onProducto(r.sku)}
          emptyText="No hay alertas con estos filtros" />
      </div>
      <Leyenda items={ORDEN_ALERTAS.map(t => ({ c: TIPOS_ALERTA[t].c, t: TIPOS_ALERTA[t].l, d: TIPOS_ALERTA[t].d }))}
        nota={<>Se calculan con la venta de los últimos 90 días contra el costo actual (y el del próximo lote). Una alerta desaparece sola cuando el precio o el costo se corrigen;
          lo que se decidió queda en su historial. Clic en una fila abre la ficha del producto para gestionarla: estado, acción, responsable y nota.
          * Costo de un lote anterior al costo actual: ya está dentro del PMP y no cuenta como próximo lote.</>} />
    </>
  )
}

/* ════════════ BASE DE DATOS ════════════ */
const ETIQ_FILTRO = {
  sucursal_id: { l: 'Sala', v: nombreSuc }, segmento: { l: 'Segmento', v: k => SEGMENTOS[k]?.l || k }, tipo_producto: { l: 'Categoría' },
  familia: { l: 'Familia' }, fuente: { l: 'Costo', v: k => FUENTES_COSTO[k]?.l || (k === 'mixto' ? 'Real y estimado' : k) },
  tramo: { l: 'Margen', v: k => TRAMOS_MARGEN.find(t => t.k === k)?.l || k }, canal: { l: 'Canal', v: k => k === 'mayorista' ? 'Mayorista CD' : 'Salas' },
  alerta: { l: 'Alerta', v: k => TIPOS_ALERTA[k]?.l || k }, q: { l: 'Búsqueda', v: x => `"${x}"` },
}
function Base({ cfg, porTipo, rango, onDetalle, consulta, setConsulta }) {
  const modo = consulta?.modo || 'realizado'
  const filtros = useMemo(() => consulta?.filtros || {}, [consulta])
  const setFiltros = fs => setConsulta(c => ({ ...(c || {}), modo, filtros: fs, titulo: c?.titulo }))
  const setModo = m => setConsulta({ modo: m, filtros: {}, titulo: undefined })
  const [agrupado, setAgrupado] = useState(false)
  /* Las filas se guardan con la consulta que las trajo: al cambiar de modo no se mezclan con las del otro */
  const clave = modo === 'vigente' ? 'vigente' : `realizado|${rango.desde}|${rango.hasta}`
  const [carga, setCarga] = useState({ clave: null, filas: null }), [err, setErr] = useState('')
  const filas = carga.clave === clave ? carga.filas : null
  useEffect(() => {
    let vivo = true; setErr('')
    const p = clave === 'vigente' ? fetchRentVigente() : fetchRentBase(rango.desde, rango.hasta)
    p.then(d => { if (vivo) setCarga({ clave, filas: d }) }).catch(e => { if (vivo) setErr(e.message) })
    return () => { vivo = false }
  }, [clave, rango.desde, rango.hasta])
  const uno = k => Array.isArray(filtros[k]) ? (filtros[k].length === 1 ? filtros[k][0] : undefined) : filtros[k]
  const poner = (k, v) => setFiltros({ ...filtros, [k]: v === undefined ? undefined : [v] })
  const quitar = k => { const x = { ...filtros }; delete x[k]; setFiltros(x) }

  const preparadas = useMemo(() => {
    if (!filas) return []
    if (modo === 'vigente') return filas.map(r => {
      const min = 100 * num(r.margen_min)
      const alertas = ORDEN_ALERTAS.filter(t => r['f_' + t])
      return { ...r, min, margen_p: r.margen_pct == null ? null : 100 * r.margen_pct, repo_p: r.margen_repo_pct == null ? null : 100 * r.margen_repo_pct,
        alertas, fuente: r.segmento === 'servicio' ? 'servicio' : r.costo_unit ? 'estimado' : 'sin_costo',
        dev_pct: num(r.qty_venta) > 0 ? (100 * num(r.qty_dev)) / num(r.qty_venta) : null, sucursal_id: r.canal === 'mayorista' ? 'suc-mp' : 'salas' }
    })
    const b = agrupado ? porProducto(filas) : filas
    return b.map(r => { const d = derivar(r); return { ...d, min: minDe(cfg, porTipo, r.tipo_producto, r.canal), margen_p: d.margen_pct } })
  }, [filas, modo, agrupado, cfg, porTipo])

  const visibles = useMemo(() => preparadas.filter(r => Object.entries(filtros).every(([k, v]) => {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return true
    if (k === 'q') return coincide(r, v)
    if (k === 'tramo') return (Array.isArray(v) ? v : [v]).some(t => { const tr = TRAMOS_MARGEN.find(x => x.k === t); return tr && r.margen_p != null && tr.ok(r.margen_p, r.min) })
    if (k === 'alerta') return (Array.isArray(v) ? v : [v]).some(t => (r.alertas || []).includes(t))
    if (k === 'sucursal_id' && agrupado && modo === 'realizado') return (Array.isArray(v) ? v : [v]).some(s => (r.sucursales || []).includes(s) || r.sucursal_id === s)
    return (Array.isArray(v) ? v : [v]).includes(r[k])
  })), [preparadas, filtros, agrupado, modo])

  const pastillas = Object.entries(filtros).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => { const e = ETIQ_FILTRO[k] || { l: k }; return { k, texto: `${e.l}: ${(Array.isArray(v) ? v : [v]).map(x => e.v ? e.v(x) : x).join(', ')}` } })
  const t = sumar(visibles)
  const minG = 100 * num(cfg.margen_min)

  const colsRealizado = [
    { key: 'sku', label: 'SKU', width: 120 },
    { key: 'producto', label: 'Producto', width: 250 },
    { key: 'tipo_producto', label: 'Categoría', width: 165 },
    { key: 'familia', label: 'Familia', width: 140 },
    { key: 'segmento', label: 'Segmento', width: 120, value: r => SEGMENTOS[r.segmento]?.l || r.segmento, render: r => <Tag texto={SEGMENTOS[r.segmento]?.l || r.segmento} color={SEGMENTOS[r.segmento]?.c} /> },
    { key: 'sucursal_id', label: agrupado ? 'Salas' : 'Sala', width: 120, value: r => agrupado ? (r.sucursal_id === 'suc-mp' ? 'CD (mayorista)' : (r.sucursales || []).map(nombreSuc).join(', ')) : nombreSuc(r.sucursal_id) },
    { key: 'qty_neta', label: 'Unidades', width: 85, align: 'right', render: r => fN(r.qty_neta) },
    { key: 'venta', label: 'Venta neta', width: 120, align: 'right', render: r => fmt(r.venta) },
    { key: 'precio_prom', label: 'Precio prom.', width: 100, align: 'right', render: r => r.precio_prom == null ? '—' : fmt(r.precio_prom) },
    { key: 'costo_unit_prom', label: 'Costo unit.', width: 95, align: 'right', render: r => r.costo_unit_prom == null ? '—' : fmt(r.costo_unit_prom) },
    { key: 'costo', label: 'Costo', width: 115, align: 'right', render: r => r.costo == null ? '—' : fmt(r.costo) },
    { key: 'margen', label: 'Margen', width: 115, align: 'right', render: r => r.margen == null ? '—' : <span style={{ color: num(r.margen) < 0 ? ROJO : INK }}>{fmt(r.margen)}</span> },
    { key: 'margen_p', label: 'Margen %', width: 85, align: 'right', value: r => r.margen_p == null ? null : +r.margen_p.toFixed(1), render: r => <Margen p={r.margen_p} min={r.min} /> },
    { key: 'dev_pct', label: '% devuelto', width: 85, align: 'right', value: r => r.dev_pct == null ? null : +r.dev_pct.toFixed(1), render: r => r.dev_pct ? fD(r.dev_pct, 1) + '%' : '—' },
    { key: 'fuente', label: 'Costo', width: 115, value: r => r.fuente === 'mixto' ? 'Real y estimado' : FUENTES_COSTO[r.fuente]?.l,
      render: r => r.fuente === 'mixto' ? <Tag texto={`Real ${fD(r.pct_real, 0)}%`} color={AMBAR} /> : <Tag texto={FUENTES_COSTO[r.fuente]?.l} color={FUENTES_COSTO[r.fuente]?.c} /> },
    { key: 'meses', label: 'Meses con venta', width: 100, align: 'right' },
  ]
  const colsVigente = [
    { key: 'sku', label: 'SKU', width: 120 },
    { key: 'producto', label: 'Producto', width: 250 },
    { key: 'tipo_producto', label: 'Categoría', width: 165 },
    { key: 'segmento', label: 'Segmento', width: 120, value: r => SEGMENTOS[r.segmento]?.l || r.segmento, render: r => <Tag texto={SEGMENTOS[r.segmento]?.l || r.segmento} color={SEGMENTOS[r.segmento]?.c} /> },
    { key: 'canal', label: 'Canal', width: 85, value: r => r.canal === 'mayorista' ? 'Mayorista' : 'Salas' },
    { key: 'qty_venta', label: 'Unid. vendidas', width: 95, align: 'right', render: r => fN(r.qty_venta) },
    { key: 'neto_venta', label: 'Venta 90 días', width: 115, align: 'right', render: r => fmt(r.neto_venta) },
    { key: 'precio', label: 'Precio neto', width: 95, align: 'right', render: r => fmt(r.precio) },
    { key: 'precio_previo', label: 'Precio 90 días antes', width: 125, align: 'right', render: r => r.precio_previo ? fmt(r.precio_previo) : '—' },
    COL_VAR_PRECIO,
    { key: 'costo_unit', label: 'Costo actual', width: 95, align: 'right', render: r => r.costo_unit ? fmt(r.costo_unit) : '—' },
    { key: 'fuente_costo', label: 'Origen del costo', width: 150, value: r => DETALLE_COSTO[r.fuente_costo] || '' },
    { key: 'fecha_costo', label: 'Costo al', width: 92, fecha: true },
    { key: 'margen_p', label: 'Margen', width: 80, align: 'right', value: r => r.margen_p == null ? null : +r.margen_p.toFixed(1), render: r => <Margen p={r.margen_p} min={r.min} /> },
    COL_COSTO_LOTE,
    { key: 'origen_repo', label: 'Según', width: 130 },
    { key: 'fecha_repo', label: 'Lote del', width: 92, fecha: true },
    { key: 'repo_p', label: 'Margen próximo lote', width: 125, align: 'right', value: r => r.repo_p == null ? null : +r.repo_p.toFixed(1), render: r => <Margen p={r.repo_p} min={r.min} /> },
    { key: 'min', label: 'Mínimo', width: 70, align: 'right', render: r => fD(r.min, 0) + '%' },
    { key: 'precio_min_neto', label: 'Precio mínimo neto', width: 125, align: 'right', render: r => r.precio_min_neto ? fmt(r.precio_min_neto) : '—' },
    { key: 'precio_min_bruto', label: 'Precio mínimo con IVA', width: 135, align: 'right', value: r => r.precio_min_neto ? Math.round(r.precio_min_neto * IVA) : null,
      render: r => r.precio_min_neto ? fmt(Math.round(r.precio_min_neto * IVA)) : '—' },
    { key: 'dev_pct', label: '% devuelto', width: 85, align: 'right', value: r => r.dev_pct == null ? null : +r.dev_pct.toFixed(1), render: r => r.dev_pct ? fD(r.dev_pct, 1) + '%' : '—' },
    { key: 'alertas', label: 'Alertas', width: 190, value: r => (r.alertas || []).map(t => TIPOS_ALERTA[t].corto).join(', '),
      render: r => <span style={{ display: 'inline-flex', gap: 3 }}>{(r.alertas || []).map(t => <Tag key={t} texto={TIPOS_ALERTA[t].corto} color={TIPOS_ALERTA[t].c} />)}</span> },
    { key: 'ultima_venta', label: 'Última venta', width: 95, fecha: true },
  ]
  if (err) return <ErrorBox>{err}</ErrorBox>
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Chips valor={modo} onCambio={setModo} opciones={[
          { k: 'realizado', l: 'Margen realizado del período', title: 'Venta y costo de cada mes: costo real de BSALE o estimado' },
          { k: 'vigente', l: 'Precio vigente contra costo (90 días)', title: 'Precio de los últimos 90 días contra el costo actual y el del próximo lote' }]} />
        {modo === 'realizado' && <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: INK, cursor: 'pointer' }}>
          <input type="checkbox" checked={agrupado} onChange={e => setAgrupado(e.target.checked)} /> Sumar las salas (una fila por producto)
        </label>}
        {consulta?.titulo && <span style={{ fontSize: 13, color: INK, fontWeight: 600 }}>· {consulta.titulo}</span>}
      </div>
      <Filtros>
        {modo === 'realizado' && !agrupado && <Selector etiqueta="Sala" valor={uno('sucursal_id')} opciones={ORDEN_SUC} nombre={nombreSuc} onCambio={v => poner('sucursal_id', v)} />}
        {modo === 'vigente' && <Selector etiqueta="Canal" valor={uno('canal')} opciones={['tiendas', 'mayorista']} nombre={k => k === 'mayorista' ? 'Mayorista CD' : 'Salas'} onCambio={v => poner('canal', v)} />}
        <Selector etiqueta="Segmento" valor={uno('segmento')} opciones={ORDEN_SEGMENTOS} nombre={k => SEGMENTOS[k].l} onCambio={v => poner('segmento', v)} />
        <Selector etiqueta="Categoría" valor={uno('tipo_producto')} opciones={uniq(preparadas, 'tipo_producto')} onCambio={v => poner('tipo_producto', v)} />
        <Selector etiqueta="Familia" valor={uno('familia')} opciones={uniq(preparadas, 'familia')} onCambio={v => poner('familia', v)} />
        <Selector etiqueta="Margen" valor={uno('tramo')} opciones={TRAMOS_MARGEN.map(x => x.k)} nombre={k => TRAMOS_MARGEN.find(x => x.k === k).l} onCambio={v => poner('tramo', v)} />
        {modo === 'realizado'
          ? <Selector etiqueta="Costo" valor={uno('fuente')} opciones={['real', 'mixto', 'estimado', 'sin_costo', 'servicio']} nombre={k => ETIQ_FILTRO.fuente.v(k)} onCambio={v => poner('fuente', v)} />
          : <Selector etiqueta="Alerta" valor={uno('alerta')} opciones={ORDEN_ALERTAS} nombre={k => TIPOS_ALERTA[k].l} onCambio={v => poner('alerta', v)} />}
        <Buscar valor={filtros.q} onCambio={v => setFiltros({ ...filtros, q: v })} />
      </Filtros>
      {pastillas.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: SLATE }}>Filtrando por:</span>
          {pastillas.map(p => (
            <button key={p.k} onClick={() => quitar(p.k)} title="Quitar este filtro" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 12,
              cursor: 'pointer', border: `1px solid ${NAVY}33`, background: TINTE, color: NAVY, fontSize: 11.5, fontWeight: 600, font: 'inherit' }}>
              {p.texto} <span aria-hidden="true" style={{ opacity: 0.6 }}>✕</span></button>))}
          <Enlace onClick={() => setFiltros({})} color={ROJO}>Limpiar todo</Enlace>
        </div>
      )}
      {!filas ? <Cargando>Cargando la planilla…</Cargando> : <>
        <KpiStrip>
          <KpiCelda l="Filas" v={fN(visibles.length)} sub={`${fN(new Set(visibles.map(r => r.sku)).size)} productos`} color={NAVY} />
          {modo === 'realizado' ? <>
            <KpiCelda l="Venta neta" v={fmt(t.venta)} sub={rango.l} />
            <KpiCelda l="Margen" v={fmt(t.margen)} color={VERDE} />
            <KpiCelda l="Margen %" v={fPct(t.margenPct)} color={colorMargen(t.margenPct, minG)} destacar />
            <KpiCelda l="Costo real BSALE" v={t.pctReal == null ? '—' : fPct(t.pctReal, 0)} sub="del período" color={num(t.pctReal) >= 99 ? VERDE : AMBAR} />
            <KpiCelda l="Vendido sin costo" v={fmt(t.ventaSinCosto)} color={t.ventaSinCosto ? MORADO_SC : SLATE} />
          </> : <>
            <KpiCelda l="Venta 90 días" v={fmt(visibles.reduce((a, r) => a + num(r.neto_venta), 0))} />
            <KpiCelda l="Margen" v={fmt(t.margen)} color={VERDE} />
            <KpiCelda l="Margen %" v={fPct(t.margenPct)} color={colorMargen(t.margenPct, minG)} destacar />
            <KpiCelda l="Con alertas" v={fN(visibles.filter(r => r.alertas?.length).length)} color={ROJO} />
          </>}
        </KpiStrip>
        <div style={{ height: 'calc(100vh - 360px)', minHeight: 420 }}>
          <DataGrid key={modo + (agrupado ? 'g' : '')} title={modo === 'vigente' ? `Precio vigente contra costo · últimos ${cfg.dias_ventana} días · ${fN(visibles.length)} filas` : `Margen realizado · ${rango.l} · ${fN(visibles.length)} filas`}
            exportName={modo === 'vigente' ? 'rentabilidad_precio_vigente' : 'rentabilidad_margen_realizado'}
            columns={modo === 'vigente' ? colsVigente : colsRealizado} rows={visibles}
            getRowId={r => `${r.sku}|${r.sucursal_id}|${r.canal}`} onRowClick={r => onDetalle(r, { modo, rango, agrupado })}
            emptyText={pastillas.length ? 'Ninguna fila cumple estos filtros.' : 'Sin datos'} />
        </div>
        <div style={{ fontSize: 11, color: SLATE }}>
          {modo === 'vigente'
            ? <>Precio neto = venta neta ÷ unidades vendidas (con descuentos, sin devoluciones). <b>Precio mínimo</b> = el costo más alto entre el actual y el del próximo lote ÷ (1 − margen mínimo). La lista con IVA debe quedar sobre ese valor más el descuento habitual. * Lote anterior al costo actual: ya está dentro del PMP y no entra al precio mínimo. <b>Var. precio</b> compara con los 90 días anteriores.</>
            : <>Clic en una fila abre la composición de su margen: precio, descuento, costo y cada boleta o factura. La planilla permite ordenar, filtrar por columna y exportar a Excel lo que se está viendo.</>}
        </div>
      </>}
    </>
  )
}

/* ════════════ REGLAS Y DATOS ════════════ */
function Reglas({ cfg, porTipo, control, cu, onGuardado, onDetalle }) {
  const editable = puedeConfigurarRent(cu)
  const [form, setForm] = useState(() => ({
    margen_min: 100 * num(cfg.margen_min), margen_min_mayorista: cfg.margen_min_mayorista == null ? '' : 100 * num(cfg.margen_min_mayorista),
    dias_ventana: cfg.dias_ventana, venta_min_alerta: num(cfg.venta_min_alerta), ratio_error_dato: num(cfg.ratio_error_dato),
    pct_costo_minimo: 100 * num(cfg.pct_costo_minimo), dev_alta_pct: 100 * num(cfg.dev_alta_pct), dev_min_unid: cfg.dev_min_unid,
    perdida_min_alerta: num(cfg.perdida_min_alerta ?? 20000),
  }))
  const [guardando, setGuardando] = useState(false)
  const [vig, setVig] = useState(null)
  const [nuevoTipo, setNuevoTipo] = useState({ tipo: '', margen: '' })
  useEffect(() => { let vivo = true; fetchRentVigente().then(v => { if (vivo) setVig(v) }).catch(() => { if (vivo) setVig([]) }); return () => { vivo = false } }, [])
  const [incons, setIncons] = useState(null)
  useEffect(() => { let vivo = true; fetchRentCostosInconsistentes().then(v => { if (vivo) setIncons(v) }).catch(() => { if (vivo) setIncons([]) }); return () => { vivo = false } }, [])
  const guardar = async () => {
    setGuardando(true)
    try {
      await guardarConfigRent({
        margen_min: num(form.margen_min) / 100, margen_min_mayorista: form.margen_min_mayorista === '' ? null : num(form.margen_min_mayorista) / 100,
        dias_ventana: Math.round(num(form.dias_ventana)), venta_min_alerta: num(form.venta_min_alerta), ratio_error_dato: num(form.ratio_error_dato),
        pct_costo_minimo: num(form.pct_costo_minimo) / 100, dev_alta_pct: num(form.dev_alta_pct) / 100, dev_min_unid: Math.round(num(form.dev_min_unid)),
        perdida_min_alerta: num(form.perdida_min_alerta),
      })
      toast.success('Reglas guardadas: las alertas se recalculan con ellas'); onGuardado()
    } catch (e) { toast.error('No se pudo guardar: ' + e.message) }
    setGuardando(false)
  }
  const guardarTipo = async (tipo, margen) => {
    try { await guardarMargenTipo(tipo, margen === '' || margen == null ? null : num(margen) / 100); toast.success(margen === '' || margen == null ? `${tipo} vuelve al mínimo general` : `Mínimo de ${tipo}: ${margen} %`); onGuardado() }
    catch (e) { toast.error('No se pudo guardar: ' + e.message) }
  }
  const campo = (k, l, sufijo, ayuda) => (
    <label key={k} style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 10, alignItems: 'center', padding: '6px 0', borderBottom: `1px solid ${BORDE}` }}>
      <span style={{ fontSize: 12.5, color: INK }}>{l}{ayuda && <span style={{ display: 'block', fontSize: 11, color: SLATE }}>{ayuda}</span>}</span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
        <input type="number" value={form[k]} disabled={!editable} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
               style={{ ...inputEstilo, width: 90, textAlign: 'right' }} /> <span style={{ fontSize: 11.5, color: SLATE }}>{sufijo}</span>
      </span>
    </label>
  )
  const categorias = useMemo(() => {
    const m = new Map()
    for (const r of vig || []) if (r.segmento !== 'servicio' && r.canal === 'tiendas') {
      const a = m.get(r.tipo_producto) || { tipo: r.tipo_producto, venta: 0, vcc: 0, margen: 0 }
      a.venta += num(r.neto_venta); a.vcc += num(r.venta_con_costo); a.margen += num(r.margen); m.set(r.tipo_producto, a)
    }
    for (const t of porTipo) if (!m.has(t.tipo_producto)) m.set(t.tipo_producto, { tipo: t.tipo_producto, venta: 0, vcc: 0, margen: 0 })
    return [...m.values()].sort((a, b) => b.venta - a.venta)
  }, [vig, porTipo])
  const fuentes = useMemo(() => {
    const m = new Map()
    for (const r of vig || []) if (r.segmento !== 'servicio') {
      const k = r.costo_unit ? (r.fuente_costo || 'otro') : 'sin_costo'
      const a = m.get(k) || { k, n: 0, venta: 0, desde: null, hasta: null }
      a.n++; a.venta += num(r.neto_venta)
      if (r.fecha_costo) { a.desde = !a.desde || r.fecha_costo < a.desde ? r.fecha_costo : a.desde; a.hasta = !a.hasta || r.fecha_costo > a.hasta ? r.fecha_costo : a.hasta }
      m.set(k, a)
    }
    return [...m.values()].sort((a, b) => b.venta - a.venta)
  }, [vig])
  const totalFuentes = fuentes.reduce((a, x) => a + x.venta, 0)
  const puedeCargar = ROLES_CARGA_DETALLE.includes(cu?.rol)
  const anioCtrl = control.filter(c => c.periodo >= `${hoyCL().getFullYear()}-01`)

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(640px, 1fr))', gap: 12, alignItems: 'start' }}>
      <Panel titulo="Reglas de las alertas" sub={editable ? `última modificación ${String(cfg.actualizado_at || '').slice(0, 10)}${cfg.actualizado_por ? ' por ' + cfg.actualizado_por : ''}` : 'sólo dirección y la Jefa de Adm. y Finanzas pueden cambiarlas'}
        acciones={editable && <Boton tono="primario" activo onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar reglas'}</Boton>}>
        {campo('margen_min', 'Margen mínimo general', '%', 'Bajo este margen se abre la alerta "Margen bajo". Bajo 0 % siempre alerta (decisión de JP: 20 %).')}
        {campo('margen_min_mayorista', 'Margen mínimo mayorista (CD)', '%', 'Vacío = el general.')}
        {campo('dias_ventana', 'Ventana del precio vigente', 'días', 'Precio realizado de los últimos N días.')}
        {campo('venta_min_alerta', 'Venta mínima para alertar', '$', 'En la ventana. No aplica a "Bajo costo" ni a "Error de dato".')}
        {campo('perdida_min_alerta', 'Bajo costo: pérdida mínima para alertar', '$', 'Pérdida acumulada en la ventana. Evita alertas por una o dos unidades vendidas unos pesos bajo el costo.')}
        {campo('ratio_error_dato', 'Error de dato: costo sobre el precio', 'veces', 'Si el costo supera N veces el precio, o el costo actual y el del último lote difieren N veces, es casi seguro un error de unidad o de costo.')}
        {campo('pct_costo_minimo', 'Error de dato: costo bajo el precio', '%', 'Si el costo es menos de este % del precio, también.')}
        {campo('dev_alta_pct', 'Devolución alta', '%', 'Parte de las unidades vendidas que se devolvió. La empresa promedia 3,3 %.')}
        {campo('dev_min_unid', 'Devolución alta: mínimo de unidades', 'unid.')}
      </Panel>

      <Panel titulo="Margen mínimo por categoría" sub="vacío = el mínimo general; la venta y el margen son de los últimos 90 días en salas" sinPadding>
        <div style={{ maxHeight: 460, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr>{['Categoría', 'Venta 90 días', 'Margen', 'Mínimo propio'].map((h, i) => <th key={h} style={{ ...th(i ? 'right' : 'left'), position: 'sticky', top: 0 }}>{h}</th>)}</tr></thead>
            <tbody>{categorias.map(c => {
              const propio = porTipo.find(x => x.tipo_producto === c.tipo)
              return (
                <tr key={c.tipo} style={{ borderBottom: `1px solid ${BORDE}` }}>
                  <td style={{ ...td(), whiteSpace: 'normal' }}>{c.tipo}</td>
                  <td style={td('right')}>{fmt(c.venta)}</td>
                  <td style={td('right')}><Margen p={pctMargen(c.margen, c.vcc)} min={propio ? 100 * num(propio.margen_min) : 100 * num(cfg.margen_min)} /></td>
                  <td style={td('right')}>
                    {editable
                      ? <input type="number" defaultValue={propio ? 100 * num(propio.margen_min) : ''} placeholder={fD(100 * num(cfg.margen_min), 0)}
                               onBlur={e => { const v = e.target.value; const antes = propio ? String(100 * num(propio.margen_min)) : ''; if (v !== antes) guardarTipo(c.tipo, v) }}
                               style={{ ...inputEstilo, width: 70, textAlign: 'right', padding: '3px 6px' }} />
                      : propio ? fD(100 * num(propio.margen_min), 0) + '%' : '—'}
                  </td>
                </tr>)
            })}</tbody>
          </table>
        </div>
        {editable && (
          <div style={{ display: 'flex', gap: 6, padding: 10, alignItems: 'center', borderTop: `1px solid ${BORDE}` }}>
            <input value={nuevoTipo.tipo} onChange={e => setNuevoTipo(n => ({ ...n, tipo: e.target.value.toUpperCase() }))} placeholder="Otra categoría (nombre exacto)" style={{ ...inputEstilo, flex: 1 }} />
            <input type="number" value={nuevoTipo.margen} onChange={e => setNuevoTipo(n => ({ ...n, margen: e.target.value }))} placeholder="%" style={{ ...inputEstilo, width: 70 }} />
            <Boton onClick={() => { if (nuevoTipo.tipo && nuevoTipo.margen !== '') { guardarTipo(nuevoTipo.tipo, nuevoTipo.margen); setNuevoTipo({ tipo: '', margen: '' }) } }}>Agregar</Boton>
          </div>
        )}
      </Panel>

      <Panel titulo="Estado de los datos: costo real o estimado, mes a mes" sub="el margen realizado es exacto sólo en los meses con el Detalle de ventas de BSALE cargado" sinPadding
        acciones={puedeCargar && <Enlace onClick={irACargaDetalle}>Cargar el Detalle de ventas ›</Enlace>}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr>{['Mes', 'Venta neta', 'Con costo real', 'Estimada', 'Sin costo', 'Costo real aplicado', 'Costo del reporte', 'Costo en el EERR'].map((h, i) =>
              <th key={h} style={th(i ? 'right' : 'left')}>{h}</th>)}</tr></thead>
            <tbody>{anioCtrl.map(c => {
              const pr = num(c.venta) ? (100 * num(c.venta_real)) / num(c.venta) : 0
              const dif = c.costo_detalle != null && c.costo_real_aplicado != null ? num(c.costo_real_aplicado) - num(c.costo_detalle) : null
              return (
                <tr key={c.periodo} style={{ borderBottom: `1px solid ${BORDE}` }}>
                  <td style={{ ...td(), fontWeight: 700 }}>{nombrePeriodo(c.periodo)}</td>
                  <td style={td('right')}>{fmt(c.venta)}</td>
                  <td style={{ ...td('right'), color: pr >= 99 ? VERDE : pr > 0 ? AMBAR : SLATE, fontWeight: 700 }}>{fD(pr, 0)}%</td>
                  <td style={td('right')}>{num(c.venta_estimada) ? fmt(c.venta_estimada) : '—'}</td>
                  <td style={{ ...td('right'), color: num(c.venta_sin_costo) ? MORADO_SC : SLATE }}>{num(c.venta_sin_costo) ? fmt(c.venta_sin_costo) : '—'}</td>
                  <td style={td('right')}>{c.costo_real_aplicado != null ? fmt(c.costo_real_aplicado) : '—'}</td>
                  <td style={td('right')} title={dif != null && Math.abs(dif) > 1000 ? `Diferencia ${fmt(dif)}: SKU del reporte que no calzan con la venta del ERP` : undefined}>
                    {c.costo_detalle != null ? <>{fmt(c.costo_detalle)}{dif != null && Math.abs(dif) > Math.max(1000, 0.001 * num(c.costo_detalle)) ? <span style={{ color: AMBAR }}> ⚠</span> : null}</> : '—'}</td>
                  <td style={{ ...td('right'), color: SLATE }}>{c.costo_control != null ? fmt(c.costo_control) : '—'}</td>
                </tr>)
            })}</tbody>
          </table>
        </div>
        <div style={{ padding: '8px 12px', fontSize: 11.5, color: SLATE, lineHeight: 1.5 }}>
          <b style={{ color: INK }}>Cómo pasar un mes a costo real:</b> en BSALE, Reportes › Detalle de ventas › rango del mes (o varios) › Exportar a Excel, y subirlo sin modificar en
          Finanzas › Contabilidad › Ventas contra BSALE. La misma carga alimenta el costo de ventas del EERR y, desde ahora, el costo por producto de este módulo.
          Los meses ya cargados antes de este módulo hay que subirlos una vez más para que guarden el detalle por SKU. Costo del reporte = suma del Detalle de ventas por SKU;
          costo en el EERR = el que usa la contabilidad. ⚠ = el costo aplicado no calza con el del reporte (SKU del reporte que no aparecen en la venta del ERP).
        </div>
      </Panel>

      <div style={{ gridColumn: '1 / -1' }}>
        <Panel titulo="Costos que no calzan entre fuentes" sinPadding
          sub={incons ? `${incons.length} producto${incons.length === 1 ? '' : 's'} con fuentes de costo a más de ${fD(num(cfg.ratio_error_dato), 0)} veces entre sí · clic para ver la composición del margen` : 'comparando fuentes…'}
          acciones={incons?.length > 0 && <Ex onExcel={() => tablaExcel(incons, [
            { k: 'sku', l: 'SKU' }, { k: 'producto', l: 'Producto' }, { k: 'tipo_producto', l: 'Categoría' }, { k: 'veces', l: 'Veces de diferencia', num: true },
            { k: 'fuente_fuera', l: 'Fuente que se sale' }, { k: 'costo_fuera', l: 'Su costo', num: true }, { k: 'costo_mediana', l: 'Costo de referencia', num: true },
            { k: 'causa_probable', l: 'Causa probable' }, { k: 'costo_usado', l: 'Costo que usa Rentabilidad', num: true }, { k: 'neto_venta', l: 'Venta 90 días', num: true }, { k: 'detalle', l: 'Todas las fuentes' },
          ], 'rentabilidad_costos_inconsistentes')} />}>
          {!incons ? <Cargando /> : incons.length === 0 ? <Vacio>Todas las fuentes de costo calzan.</Vacio> : (
            <div style={{ overflowX: 'auto', maxHeight: 420, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead><tr>{['Producto', 'Venta 90 días', 'Fuente que se sale', 'Su costo', 'Referencia', 'Diferencia', 'Causa probable', 'Todas las fuentes'].map((h, i) =>
                  <th key={h} style={{ ...th(i >= 1 && i <= 5 && i !== 2 ? 'right' : 'left'), position: 'sticky', top: 0 }}>{h}</th>)}</tr></thead>
                <tbody>{incons.map(r => (
                  <tr key={r.sku} className="inv-fila" onClick={() => onDetalle(r, { modo: 'vigente' })} style={{ borderBottom: `1px solid ${BORDE}`, cursor: 'pointer' }}>
                    <td style={{ ...td(), whiteSpace: 'normal', minWidth: 220 }}><b>{r.producto}</b> <span style={{ color: SLATE }}>· {r.sku}</span></td>
                    <td style={td('right')}>{num(r.neto_venta) ? fmt(r.neto_venta) : '—'}</td>
                    <td style={td()}>{r.fuente_fuera}</td>
                    <td style={{ ...td('right'), fontWeight: 700, color: ROJO }}>{fmt(r.costo_fuera)}</td>
                    <td style={td('right')}>{fmt(r.costo_mediana)}</td>
                    <td style={td('right')}>{fD(num(r.veces), 1)} veces</td>
                    <td style={td()}><Tag texto={r.causa_probable} color={/cero|ecimal|rango/.test(r.causa_probable) ? ROJO : AMBAR} /></td>
                    <td style={{ ...td(), whiteSpace: 'normal', minWidth: 380, fontSize: 11, color: SLATE }}>{r.detalle}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
          <div style={{ padding: '8px 12px', fontSize: 11.5, color: SLATE, lineHeight: 1.5 }}>
            Compara el PMP de BSALE de cada sala, el maestro de Compras, la última recepción con documento, el último inventario y el último costeo u OC.
            <b style={{ color: INK }}> Referencia</b> = la mediana de esas fuentes. La causa "decimal" o "cero" aparece cuando multiplicar o dividir por 10, 100 o 1000 deja el costo en la referencia.
            El costo se corrige en su origen: BSALE (PMP), el maestro de Compras o el costeo de la OC.
          </div>
        </Panel>
      </div>

      <Panel titulo="De dónde sale el costo actual" sub={`productos vendidos en los últimos ${cfg.dias_ventana} días`} sinPadding>
        {!vig ? <Cargando /> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr>{['Origen del costo', 'Productos', 'Venta 90 días', '% venta', 'Costo al'].map((h, i) => <th key={h} style={th(i ? 'right' : 'left')}>{h}</th>)}</tr></thead>
            <tbody>{fuentes.map(x => (
              <tr key={x.k} style={{ borderBottom: `1px solid ${BORDE}` }}>
                <td style={{ ...td(), fontWeight: 600, color: x.k === 'sin_costo' ? MORADO_SC : INK }}>{x.k === 'sin_costo' ? 'Sin costo' : DETALLE_COSTO[x.k] || x.k}</td>
                <td style={td('right')}>{fN(x.n)}</td>
                <td style={td('right')}>{fmt(x.venta)}</td>
                <td style={td('right')}>{totalFuentes ? fD((100 * x.venta) / totalFuentes, 1) + '%' : '—'}</td>
                <td style={{ ...td('right'), color: SLATE }}>{x.hasta ? (x.desde === x.hasta ? x.hasta : `${x.desde} a ${x.hasta}`) : '—'}</td>
              </tr>))}</tbody>
          </table>
        )}
        <div style={{ padding: '8px 12px', fontSize: 11.5, color: SLATE, lineHeight: 1.5 }}>
          Orden de preferencia: PMP de BSALE de la sala (Excel de stock que se carga en Compras) o el último costo real de venta, el más reciente; después el PMP del CD,
          el promedio de la red, el maestro de Compras y el kardex. Si ninguno tiene costo (productos descontinuados), la última recepción de BSALE y el último inventario.
          Los kits suman el costo de sus componentes. Para refrescar el PMP, cargar el Excel de stock de BSALE en Compras.
        </div>
      </Panel>
    </div>
  )
}

/* ════════════ FICHA DEL PRODUCTO ════════════ */
export function RentFicha({ sku, cu, onCambio }) {
  const [d, setD] = useState(null), [err, setErr] = useState('')
  const [canal, setCanal] = useState('tiendas')
  const [gestion, setGestion] = useState(null), [guardando, setGuardando] = useState(false)
  const [detalle, setDetalle] = useState(null)
  const cargar = useCallback(() => fetchRentProducto(sku).then(x => {
    setD(x)
    if (!x.vigente.some(v => v.canal === 'tiendas') && x.vigente.some(v => v.canal === 'mayorista')) setCanal('mayorista')
  }).catch(e => setErr(e.message)), [sku])
  useEffect(() => { setD(null); setErr(''); setGestion(null); setCanal('tiendas'); cargar() }, [cargar])

  const vista = useMemo(() => {
    if (!d) return null
    const v = d.vigente.find(x => x.canal === canal) || null
    const meses = agrupar(d.mes.filter(m => m.canal === canal).map(aResumen), 'periodo').sort((a, b) => b.k.localeCompare(a.k)).slice(0, 13)
    const unidades = new Map()
    for (const m of d.mes) if (m.canal === canal) unidades.set(m.periodo, (unidades.get(m.periodo) || 0) + num(m.qty_neta))
    return { v, meses, unidades, alertas: d.alertas.filter(a => a.canal === canal), canales: [...new Set([...d.vigente.map(x => x.canal), ...d.mes.map(x => x.canal)])] }
  }, [d, canal])

  const guardar = async estado => {
    if (['resuelta', 'descartada'].includes(estado) && !String(gestion.nota || '').trim()) { toast.error('Escribe qué se hizo o por qué se descarta'); return }
    setGuardando(true)
    try {
      await gestionarAlertaRent({ sku, canal, tipo: gestion.tipo, estado, accion: gestion.accion, responsable: gestion.responsable, nota: gestion.nota })
      toast.success(estado === 'resuelta' ? 'Alerta resuelta' : estado === 'descartada' ? 'Alerta descartada' : estado === 'abierta' ? 'Alerta reabierta' : 'Alerta en gestión')
      setGestion(null); await cargar(); onCambio?.()
    } catch (e) { toast.error('No se pudo guardar: ' + e.message) }
    setGuardando(false)
  }

  if (err) return <ErrorBox>Rentabilidad: {err}</ErrorBox>
  if (!vista) return <Panel titulo="Rentabilidad"><Cargando>Calculando margen…</Cargando></Panel>
  const v = vista.v
  const min = v ? 100 * num(v.margen_min) : 20
  const sinDatos = !v && vista.meses.length === 0

  return (
    <Panel titulo="Rentabilidad" sub={v ? `últimos 90 días · ${canal === 'mayorista' ? 'mayorista CD' : 'salas'} · costo ${DETALLE_COSTO[v.fuente_costo] ? DETALLE_COSTO[v.fuente_costo].toLowerCase() : 'sin costo'}${v.fecha_costo ? ' al ' + v.fecha_costo : ''}` : 'sin venta en los últimos 90 días'}
      acciones={<span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
        {!sinDatos && <Enlace onClick={() => setDetalle(selComposicion({ sku, canal }, { modo: 'vigente', dias: 365, minimo: min }))}>Cómo se compone el margen ›</Enlace>}
        {vista.canales.length > 1 && vista.canales.map(c => <Boton key={c} tono="primario" activo={canal === c} onClick={() => setCanal(c)}>{c === 'mayorista' ? 'Mayorista CD' : 'Salas'}</Boton>)}</span>}>
      {sinDatos ? <Vacio>Este producto no tiene ventas registradas.</Vacio> : <>
        {v && (
          <KpiStrip>
            <KpiCelda l="Precio neto" v={fmt(v.precio)} color={NAVY}
                      sub={v.var_precio_pct != null && Math.abs(v.var_precio_pct) >= 0.03 ? `${v.var_precio_pct > 0 ? '+' : ''}${fD(100 * v.var_precio_pct, 1)} % contra los 90 días previos (${fmt(v.precio_previo)})` : `${fN(v.qty_venta)} unid. vendidas`} />
            <KpiCelda l="Costo actual" v={v.costo_unit ? fmt(v.costo_unit) : 'sin costo'} sub={DETALLE_COSTO[v.fuente_costo] || ''} color={v.costo_unit ? INK : MORADO_SC} />
            <KpiCelda l="Margen" v={v.margen_pct == null ? '—' : fPct(100 * v.margen_pct)} sub={`mínimo ${fD(min, 0)} %`} color={colorMargen(v.margen_pct == null ? null : 100 * v.margen_pct, min)} destacar />
            <KpiCelda l={v.costo_repo && !v.repo_vigente ? 'Costo último lote' : 'Costo próximo lote'} v={v.costo_repo ? fmt(v.costo_repo) : '—'}
                      sub={v.costo_repo ? `${v.origen_repo} · ${v.fecha_repo}${v.repo_vigente ? '' : ' · ya incluido en el costo actual'}` : 'sin costeo ni OC'} />
            <KpiCelda l="Margen próximo lote" v={v.margen_repo_pct == null ? '—' : fPct(100 * v.margen_repo_pct)} color={colorMargen(v.margen_repo_pct == null ? null : 100 * v.margen_repo_pct, min)} />
            <KpiCelda l="Precio mínimo" v={v.precio_min_neto ? fmt(v.precio_min_neto) : '—'} sub={v.precio_min_neto ? `${fmt(Math.round(v.precio_min_neto * IVA))} con IVA` : ''}
                      color={v.precio_min_neto && v.precio < v.precio_min_neto ? ROJO : VERDE} />
          </KpiStrip>
        )}

        {vista.alertas.length > 0 && (
          <div style={{ marginTop: 10 }}>
            {vista.alertas.map(a => {
              const t = TIPOS_ALERTA[a.tipo], abierta = gestion?.tipo === a.tipo
              return (
                <div key={a.tipo} style={{ border: `1px solid ${t.c}55`, borderLeft: `4px solid ${t.c}`, borderRadius: 8, padding: '8px 10px', marginBottom: 6, background: '#fff' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Tag texto={t.l} color={t.c} />
                    <Tag texto={ESTADOS_RENT[a.estado].l} color={ESTADOS_RENT[a.estado].c} />
                    <span style={{ fontSize: 11.5, color: SLATE }}>{fmt(a.impacto)} en juego en 90 días</span>
                    <span style={{ flex: 1 }} />
                    {!abierta && <Boton tono="primario" onClick={() => setGestion({ tipo: a.tipo, accion: a.accion || '', responsable: a.responsable || '', nota: a.nota || '' })}>Gestionar</Boton>}
                  </div>
                  <div style={{ fontSize: 11.5, color: INK, marginTop: 4, lineHeight: 1.45 }}>
                    {t.d} <b>Sugerido:</b> {accionSugerida(a)}
                    {['bajo_costo', 'margen_bajo', 'reposicion'].includes(a.tipo) && a.precio_min_neto ? <>. Con el costo actual, el precio neto mínimo es <b>{fmt(a.precio_min_neto)}</b> ({fmt(Math.round(a.precio_min_neto * IVA))} con IVA).</> : '.'}
                  </div>
                  {(a.accion || a.responsable || a.nota) && !abierta && (
                    <div style={{ fontSize: 11.5, color: SLATE, marginTop: 3 }}>
                      {a.accion && <>Acción: <b style={{ color: INK }}>{a.accion}</b>. </>}{a.responsable && <>Responsable: {a.responsable}. </>}{a.nota && <>Nota: {a.nota}</>}
                      {a.actualizado_por && <> · {a.actualizado_por}, {String(a.actualizado_at || '').slice(0, 10)}</>}
                    </div>
                  )}
                  {abierta && (
                    <div style={{ marginTop: 6, display: 'grid', gap: 6 }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <select value={gestion.accion} onChange={e => setGestion(g => ({ ...g, accion: e.target.value }))} style={{ ...inputEstilo, minWidth: 220 }}>
                          <option value="">Acción decidida…</option>
                          {ACCIONES_RENT.map(x => <option key={x} value={x}>{x}</option>)}
                        </select>
                        <input value={gestion.responsable} onChange={e => setGestion(g => ({ ...g, responsable: e.target.value }))} placeholder="Responsable" style={{ ...inputEstilo, flex: '1 1 160px' }} />
                      </div>
                      <textarea value={gestion.nota} onChange={e => setGestion(g => ({ ...g, nota: e.target.value }))} rows={2}
                        placeholder="Qué se decidió: nuevo precio, costo corregido en BSALE, liquidación hasta…, fecha" style={{ ...inputEstilo, width: '100%', resize: 'vertical' }} />
                      <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                        <Boton onClick={() => guardar('en_gestion')} tono="primario" activo disabled={guardando}>En gestión</Boton>
                        <Boton onClick={() => guardar('resuelta')} disabled={guardando}>Resuelta</Boton>
                        <Boton onClick={() => guardar('descartada')} disabled={guardando} title="No aplica: por ejemplo, una liquidación decidida">Descartar</Boton>
                        {a.estado !== 'abierta' && <Boton onClick={() => guardar('abierta')} disabled={guardando}>Reabrir</Boton>}
                        <Boton onClick={() => setGestion(null)}>Cancelar</Boton>
                      </span>
                    </div>
                  )}
                </div>)
            })}
          </div>
        )}

        {vista.meses.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 10 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
              <thead><tr>{['Mes', 'Unid.', 'Venta neta', 'Precio prom.', 'Costo', 'Margen', 'Margen %', 'Costo'].map((h, i) => <th key={i} style={th(i && i < 7 ? 'right' : 'left')}>{h}</th>)}</tr></thead>
              <tbody>{vista.meses.map(m => {
                const u = vista.unidades.get(m.k) || 0
                const real = m.ventaReal > 0 && m.ventaEstimada === 0
                return (
                  <tr key={m.k} style={{ borderBottom: `1px solid ${BORDE}` }}>
                    <td style={{ ...td(), fontWeight: 700 }}>{nombrePeriodo(m.k)}</td>
                    <td style={td('right')}>{fN(u)}</td>
                    <td style={td('right')}>{fmt(m.venta)}</td>
                    <td style={td('right')}>{u > 0 ? fmt(m.venta / u) : '—'}</td>
                    <td style={td('right')}>{m.ventaConCosto ? fmt(m.costo) : '—'}</td>
                    <td style={{ ...td('right'), color: m.margen < 0 ? ROJO : INK }}>{m.ventaConCosto ? fmt(m.margen) : '—'}</td>
                    <td style={td('right')}><Margen p={m.margenPct} min={min} /></td>
                    <td style={td()}>{m.ventaServicio ? <Tag texto="Servicio" color={SLATE} /> : m.ventaSinCosto && !m.ventaConCosto ? <Tag texto="Sin costo" color={MORADO_SC} />
                      : <Tag texto={real ? 'Real' : 'Estimado'} color={real ? VERDE : AMBAR} />}</td>
                  </tr>)
              })}</tbody>
            </table>
            <div style={{ fontSize: 11, color: SLATE, marginTop: 6 }}>
              Suma de las salas del canal. <b>Real</b>: costo con que BSALE registró la venta. <b>Estimado</b>: el mes aún no tiene el Detalle de ventas por SKU y se usa el costo actual.
            </div>
          </div>
        )}

        {d.log.length > 0 && (
          <details style={{ marginTop: 8, fontSize: 11.5, color: SLATE }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600, color: NAVY }}>Historial de gestión ({d.log.length})</summary>
            {d.log.map(l => (
              <div key={l.id} style={{ padding: '3px 0', borderBottom: `1px solid ${BORDE}` }}>
                {String(l.at).slice(0, 16).replace('T', ' ')} · <b style={{ color: INK }}>{l.usuario}</b> · {TIPOS_ALERTA[l.tipo]?.corto || l.tipo} ({l.canal === 'mayorista' ? 'mayorista' : 'salas'}):
                {' '}{ESTADOS_RENT[l.estado_desde]?.l || l.estado_desde} → <b style={{ color: ESTADOS_RENT[l.estado_hasta]?.c }}>{ESTADOS_RENT[l.estado_hasta]?.l || l.estado_hasta}</b>
                {l.accion ? ` · ${l.accion}` : ''}{l.nota ? ` · ${l.nota}` : ''}
              </div>))}
          </details>
        )}
      </>}
      <RentComposicion sel={detalle} onCerrar={() => setDetalle(null)} />
    </Panel>
  )
}
