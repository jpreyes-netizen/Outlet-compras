import { useState, useEffect, useCallback, useMemo, Fragment, useRef } from 'react'
import { supabase } from '../supabase'
import { VER, razonPago } from '../FacturasOC'
import { toast } from 'sonner'
import * as XLSX from 'xlsx'
import { Comprobantes, PorClasificar, Tributario, Glosario, CuadraturaMotores, Auditoria } from './FinContabilidadOps'
import { LibroBancoDetalle, LibroCompras, LibroVentas } from './FinLibros'
import { CentroControlTab } from './conciliacion/CentroControlTab'
import { FinKpisAuditoria } from './clasificar/FinKpisAuditoria'
import { imprimirComprobante } from './voucher'
import { FuenteDrawer, abrirFuente } from './FuenteDrawer'
import { exportarPDF } from './exportUtils'
import { FinKpisCargo } from './FinKpisCargo'
import { ControlVentasTab } from './ControlVentasTab'
import { ControlesIntegridad } from './ControlesIntegridad'
import { EerrFormal } from './EerrFormal'

/* ══════════════════════════════════════════════════════════════════════
   MÓDULO CONTABILIDAD — Plan de cuentas · Diario · Mayor · Balance · Control
   Estética ejecutiva tipo SAP: máxima densidad, mínimo cromo, sin emojis.
   ══════════════════════════════════════════════════════════════════════ */

const NAVY = '#16213E', INK = '#1C1C1E', SLATE = '#6E6E73'
const ROJO = '#B42318', VERDE = '#1E7A44', AMBAR = '#B25E09'
const BORDE = '#E5E7EB', FONDO = '#F9FAFB'

const fmt = n => (n == null || n === '' ? '' :
  new Intl.NumberFormat('es-CL', { maximumFractionDigits: 0 }).format(Math.round(Number(n))))
const fmtSigno = n => {
  const v = Number(n) || 0
  return <span style={{ color: v < 0 ? ROJO : INK }}>{fmt(v)}</span>
}

const TH = { padding: '6px 8px', textAlign: 'left', fontSize: 10, fontWeight: 700, color: SLATE,
  textTransform: 'uppercase', letterSpacing: 0.4, borderBottom: `1px solid ${BORDE}`, background: FONDO,
  position: 'sticky', top: 0, zIndex: 1, whiteSpace: 'nowrap' }
const TD = { padding: '5px 8px', fontSize: 12, color: INK, borderBottom: '1px solid #F3F4F6' }
const TDNUM = { ...TD, textAlign: 'right', fontFamily: 'ui-monospace, monospace', whiteSpace: 'nowrap' }
const INPUT = { fontSize: 12, padding: '5px 8px', borderRadius: 6, border: `1px solid ${BORDE}`, background: '#fff', color: INK }

function Panel({ titulo, sub, children, acciones }) {
  return (
    <div style={{ background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 8, overflow: 'hidden' }}>
      <div style={{ padding: '10px 12px', borderBottom: `1px solid ${BORDE}`, display: 'flex',
        alignItems: 'center', justifyContent: 'space-between', gap: 12, background: FONDO }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: NAVY }}>{titulo}</div>
          {sub && <div style={{ fontSize: 11, color: SLATE, marginTop: 1 }}>{sub}</div>}
        </div>
        {acciones}
      </div>
      {children}
    </div>
  )
}

function Kpi({ label, valor, detalle, color }) {
  return (
    <div style={{ flex: '1 1 160px', minWidth: 150, background: '#fff', border: `1px solid ${BORDE}`,
      borderRadius: 8, padding: '10px 12px' }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: SLATE, textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</div>
      <div style={{ fontSize: 19, fontWeight: 700, color: color || INK, fontFamily: 'ui-monospace, monospace', marginTop: 3 }}>{valor}</div>
      {detalle && <div style={{ fontSize: 10, color: SLATE, marginTop: 2 }}>{detalle}</div>}
    </div>
  )
}

function Vacio({ texto }) {
  return <div style={{ padding: 28, textAlign: 'center', color: SLATE, fontSize: 12 }}>{texto}</div>
}

function exportar(filas, nombre, hoja) {
  if (!filas?.length) { toast.info('Sin datos para exportar'); return }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filas), hoja.slice(0, 31))
  XLSX.writeFile(wb, `${nombre}.xlsx`)
  toast.success(`${filas.length} filas exportadas`)
}

const BtnExport = ({ onClick, filas, titulo, sub }) => (
  <span style={{ display: 'inline-flex', gap: 6 }}>
    <button onClick={onClick} style={{ ...INPUT, cursor: 'pointer', fontWeight: 600, color: NAVY }}>Excel</button>
    {filas?.length ? <button onClick={() => exportarPDF({ titulo: titulo || 'Informe', sub, filas })}
      style={{ ...INPUT, cursor: 'pointer', fontWeight: 600, color: NAVY }}>PDF</button> : null}
  </span>
)

/* ─────────────────────────── 1 · PLAN DE CUENTAS ─────────────────────── */
function PlanCuentas() {
  const [cuentas, setCuentas] = useState([])
  const [saldos, setSaldos] = useState({})
  const [busca, setBusca] = useState('')
  const [soloConSaldo, setSoloConSaldo] = useState(false)
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    (async () => {
      try {
        const [{ data: pc }, { data: bal }] = await Promise.all([
          supabase.from('plan_cuentas').select('codigo, nombre, nombre_contador, nivel, tipo_eeff, naturaleza, acepta_movimientos, origen, activa, descripcion_uso, eerr_mapeo_plan(eerr_linea_codigo)').order('codigo').limit(1000),
          supabase.from('v_balance_saldos').select('codigo, saldo, debe, haber').limit(1000),
        ])
        setCuentas(pc ?? [])
        const m = {}; (bal ?? []).forEach(b => { m[b.codigo] = b })
        setSaldos(m)
      } catch (e) { toast.error('Error cargando plan: ' + e.message) }
      finally { setCargando(false) }
    })()
  }, [])

  const filtradas = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return cuentas.filter(c => {
      if (t && !(c.codigo.includes(t) || (c.nombre || '').toLowerCase().includes(t))) return false
      if (soloConSaldo && !(saldos[c.codigo]?.saldo)) return false
      return true
    })
  }, [cuentas, busca, soloConSaldo, saldos])

  const imputables = cuentas.filter(c => c.acepta_movimientos).length

  return (
    <Panel titulo="Plan de cuentas" sub={`${cuentas.length} cuentas · ${imputables} imputables · codificación alineada al balance del contador`}
      acciones={
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Código o nombre…" style={{ ...INPUT, width: 180 }} />
          <label style={{ ...INPUT, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, color: soloConSaldo ? NAVY : SLATE }}>
            <input type="checkbox" checked={soloConSaldo} onChange={e => setSoloConSaldo(e.target.checked)} style={{ width: 12, height: 12 }} />
            Con saldo
          </label>
          <BtnExport onClick={() => exportar(filtradas.map(c => ({
            Código: c.codigo, Cuenta: c.nombre, 'Nombre contador': c.nombre_contador ?? '', Nivel: c.nivel,
            Tipo: c.tipo_eeff, Naturaleza: c.naturaleza, Imputable: c.acepta_movimientos ? 'Sí' : 'No',
            Origen: c.origen, Saldo: saldos[c.codigo]?.saldo ?? 0,
          })), 'plan_de_cuentas', 'Plan')} />
        </div>
      }>
      {cargando ? <Vacio texto="Cargando…" /> : (
        <div style={{ maxHeight: '65vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={TH}>Código</th><th style={TH}>Cuenta</th><th style={TH}>Tipo</th>
              <th style={{ ...TH, textAlign: 'right' }}>Debe</th>
              <th style={{ ...TH, textAlign: 'right' }}>Haber</th>
              <th style={{ ...TH, textAlign: 'right' }}>Saldo</th>
              <th style={TH}>Origen</th>
            </tr></thead>
            <tbody>
              {filtradas.map(c => {
                const s = saldos[c.codigo]
                const esGrupo = c.nivel < 5
                return (
                  <tr key={c.codigo} style={{ background: esGrupo ? FONDO : '#fff' }}>
                    <td style={{ ...TD, fontFamily: 'ui-monospace, monospace', fontWeight: esGrupo ? 700 : 400,
                      paddingLeft: 8 + (c.nivel - 1) * 12, color: esGrupo ? NAVY : INK }}>{c.codigo}</td>
                    <td style={{ ...TD, fontWeight: esGrupo ? 700 : 400, color: esGrupo ? NAVY : INK }}>
                      {c.nombre}
                      {c.nombre_contador && c.nombre_contador !== c.nombre &&
                        <span style={{ color: SLATE, fontSize: 10 }}> · contador: {c.nombre_contador}</span>}
                      {!c.activa && <span style={{ color: AMBAR, fontSize: 10 }}> · inactiva</span>}
                      {c.eerr_mapeo_plan?.[0]?.eerr_linea_codigo && <span style={{ fontSize: 9.5, marginLeft: 8, padding: '1px 6px', borderRadius: 999, background: '#EEF2FF', color: NAVY, fontWeight: 600 }}>EERR · {c.eerr_mapeo_plan[0].eerr_linea_codigo}</span>}
                      {c.descripcion_uso && <div style={{ fontSize: 10.5, color: SLATE, marginTop: 1, fontStyle: 'italic' }}>{c.descripcion_uso}</div>}
                    </td>
                    <td style={{ ...TD, fontSize: 11, color: SLATE }}>{c.tipo_eeff}</td>
                    <td style={TDNUM}>{s?.debe ? fmt(s.debe) : ''}</td>
                    <td style={TDNUM}>{s?.haber ? fmt(s.haber) : ''}</td>
                    <td style={{ ...TDNUM, fontWeight: 600 }}>{s?.saldo ? fmtSigno(s.saldo) : ''}</td>
                    <td style={{ ...TD, fontSize: 10, color: c.origen === 'contador_2025' ? VERDE : SLATE }}>
                      {c.origen === 'contador_2025' ? 'contador' : 'ERP'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

/* ───────────────────────────── 2 · LIBRO DIARIO ───────────────────────── */
function LibroDiario() {
  const [asientos, setAsientos] = useState([])
  const [expandido, setExpandido] = useState(null)
  const [lineas, setLineas] = useState({})
  const [filtros, setFiltros] = useState({ origen: 'todos', desde: '', hasta: '', texto: '', tipo: 'todos' })
  const [cargando, setCargando] = useState(true)
  const [cerrados, setCerrados] = useState([])
  const [perOficial, setPerOficial] = useState('')
  const [exportando, setExportando] = useState(false)
  useEffect(() => {
    supabase.from('cont_periodos').select('periodo').eq('estado', 'cerrado').order('periodo', { ascending: false })
      .then(({ data }) => { setCerrados((data ?? []).map(x => x.periodo)); if (data?.length) setPerOficial(data[0].periodo) })
  }, [])
  const folioTxt = a => a.folio_oficial ? `${a.tipo_comprobante}-${a.folio_anio}-${String(a.folio_oficial).padStart(6, '0')}` : null
  const TIPO_NOM = { I: 'Ingreso', E: 'Egreso', T: 'Traspaso' }

  // Libro diario OFICIAL de un mes cerrado: comprobantes con folio correlativo, todas las líneas (paginado)
  async function exportarOficial() {
    if (!perOficial) return
    setExportando(true)
    try {
      const todas = []
      for (let desde = 0; desde < 50000; desde += 1000) {
        const { data, error } = await supabase.from('v_libro_diario_oficial').select('*').eq('periodo', perOficial)
          .order('tipo').order('folio_oficial').order('linea').range(desde, desde + 999)
        if (error) throw error
        todas.push(...(data ?? []))
        if (!data || data.length < 1000) break
      }
      exportar(todas.map(r => ({
        Comprobante: r.comprobante, Tipo: r.tipo, Fecha: r.fecha, 'Glosa comprobante': r.glosa_comprobante,
        Cuenta: r.cuenta, 'Nombre cuenta': r.cuenta_nombre, 'Glosa línea': r.glosa_linea,
        'RUT tercero': r.tercero_rut, Tercero: r.tercero_nombre, Debe: Number(r.debe), Haber: Number(r.haber),
      })), `libro_diario_oficial_${perOficial}`, 'Diario oficial')
      toast.success(`Libro diario oficial ${perOficial}: ${todas.length} líneas`)
    } catch (e) { toast.error('Error: ' + e.message) } finally { setExportando(false) }
  }

  const cargar = useCallback(async () => {
    setCargando(true)
    try {
      let q = supabase.from('cont_asientos')
        .select('id, numero, fecha, periodo, glosa, origen, origen_tabla, origen_id, estado, total_debe, total_haber, created_by, contabilizado_at, anulado_por_asiento_id, tipo_comprobante, folio_anio, folio_oficial')
        .order('fecha', { ascending: false }).order('numero', { ascending: false }).limit(500)
      if (filtros.origen !== 'todos') q = q.eq('origen', filtros.origen)
      if (filtros.tipo === 'provisorio') q = q.is('folio_oficial', null)
      else if (filtros.tipo !== 'todos') q = q.eq('tipo_comprobante', filtros.tipo)
      if (filtros.desde) q = q.gte('fecha', filtros.desde)
      if (filtros.hasta) q = q.lte('fecha', filtros.hasta)
      if (filtros.texto.trim()) q = q.ilike('glosa', `%${filtros.texto.trim()}%`)
      const { data, error } = await q
      if (error) throw error
      setAsientos(data ?? [])
    } catch (e) { toast.error('Error: ' + e.message) }
    finally { setCargando(false) }
  }, [filtros])

  useEffect(() => { cargar() }, [cargar])

  async function abrir(id) {
    if (expandido === id) { setExpandido(null); return }
    setExpandido(id)
    if (lineas[id]) return
    const { data } = await supabase.from('cont_asiento_lineas')
      .select('id, orden, plan_cuenta_codigo, debe, haber, glosa, tercero_nombre')
      .eq('asiento_id', id).order('orden')
    const { data: pc } = await supabase.from('plan_cuentas').select('codigo, nombre').limit(1000)
    const nom = {}; (pc ?? []).forEach(p => { nom[p.codigo] = p.nombre })
    setLineas(prev => ({ ...prev, [id]: (data ?? []).map(l => ({ ...l, cuenta: nom[l.plan_cuenta_codigo] })) }))
  }

  const ORIGENES = ['todos', 'apertura', 'compra', 'banco', 'venta', 'remuneracion', 'compensacion', 'ajuste', 'manual']

  return (
    <Panel titulo="Libro diario" sub={`${asientos.length} asientos (máx. 500 por consulta) · meses cerrados con folio oficial por tipo (Ingreso/Egreso/Traspaso), correlativo y sin saltos · meses abiertos: provisorio`}
      acciones={
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <select value={filtros.tipo} onChange={e => setFiltros({ ...filtros, tipo: e.target.value })} style={INPUT}>
            <option value="todos">Todos los tipos</option><option value="I">Ingreso</option><option value="E">Egreso</option>
            <option value="T">Traspaso</option><option value="provisorio">Provisorios (mes abierto)</option>
          </select>
          <select value={filtros.origen} onChange={e => setFiltros({ ...filtros, origen: e.target.value })} style={INPUT}>
            {ORIGENES.map(o => <option key={o} value={o}>{o === 'todos' ? 'Todos los orígenes' : o}</option>)}
          </select>
          <input type="date" value={filtros.desde} onChange={e => setFiltros({ ...filtros, desde: e.target.value })} style={INPUT} />
          <input type="date" value={filtros.hasta} onChange={e => setFiltros({ ...filtros, hasta: e.target.value })} style={INPUT} />
          <input value={filtros.texto} onChange={e => setFiltros({ ...filtros, texto: e.target.value })} placeholder="Glosa…" style={{ ...INPUT, width: 150 }} />
          <BtnExport onClick={() => exportar(asientos.map(a => ({
            Comprobante: folioTxt(a) ?? `Provisorio #${a.numero}`, Tipo: TIPO_NOM[a.tipo_comprobante] ?? '', Fecha: a.fecha,
            Glosa: a.glosa, Origen: a.origen, Estado: a.estado, Debe: a.total_debe, Haber: a.total_haber,
          })), 'libro_diario', 'Diario')} />
          {cerrados.length > 0 && (
            <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', borderLeft: `1px solid ${BORDE}`, paddingLeft: 6 }}>
              <select value={perOficial} onChange={e => setPerOficial(e.target.value)} style={INPUT}>
                {cerrados.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <button onClick={exportarOficial} disabled={exportando} style={{ ...INPUT, cursor: 'pointer', color: NAVY, fontWeight: 600 }}
                title="Libro diario oficial del mes cerrado: todas las líneas, ordenado por comprobante">
                {exportando ? 'Exportando…' : 'Libro oficial ⬇'}
              </button>
            </span>
          )}
        </div>
      }>
      {cargando ? <Vacio texto="Cargando…" /> : !asientos.length ? <Vacio texto="Sin asientos para el filtro aplicado" /> : (
        <div style={{ maxHeight: '65vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={{ ...TH, width: 120 }}>Comprobante</th><th style={{ ...TH, width: 90 }}>Fecha</th>
              <th style={TH}>Glosa</th><th style={{ ...TH, width: 90 }}>Origen</th>
              <th style={{ ...TH, textAlign: 'right', width: 110 }}>Debe</th>
              <th style={{ ...TH, textAlign: 'right', width: 110 }}>Haber</th>
            </tr></thead>
            <tbody>
              {asientos.map(a => (
                <Fragment key={a.id}>
                  <tr onClick={() => abrir(a.id)} style={{ cursor: 'pointer',
                    background: expandido === a.id ? '#EEF2FF' : '#fff' }}>
                    <td style={{ ...TD, fontFamily: 'ui-monospace, monospace', color: folioTxt(a) ? NAVY : SLATE, fontWeight: folioTxt(a) ? 600 : 400, whiteSpace: 'nowrap' }}
                      title={folioTxt(a) ? `${TIPO_NOM[a.tipo_comprobante]} · Nº interno ${a.numero}` : 'Mes abierto: el folio oficial se asigna al cerrar'}>
                      {folioTxt(a) ?? `#${a.numero}`}</td>
                    <td style={{ ...TD, whiteSpace: 'nowrap' }}>{a.fecha}</td>
                    <td style={{ ...TD, maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.glosa}>{a.glosa}</td>
                    <td style={{ ...TD, fontSize: 11, color: SLATE }}>{a.origen}</td>
                    <td style={TDNUM}>{fmt(a.total_debe)}</td>
                    <td style={TDNUM}>{fmt(a.total_haber)}</td>
                  </tr>
                  {expandido === a.id && (
                    <tr key={a.id + '-d'}>
                      <td colSpan={6} style={{ padding: 0, background: '#FAFBFF' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                          <tbody>
                            {(lineas[a.id] ?? []).map(l => (
                              <tr key={l.id}>
                                <td style={{ ...TD, paddingLeft: 40, width: 100, fontFamily: 'ui-monospace, monospace', color: SLATE }}>{l.plan_cuenta_codigo}</td>
                                <td style={{ ...TD, fontWeight: 500 }}>{l.cuenta}</td>
                                <td style={{ ...TD, color: SLATE, fontSize: 11 }}>{l.glosa ?? ''}</td>
                                <td style={{ ...TDNUM, width: 110 }}>{l.debe > 0 ? fmt(l.debe) : ''}</td>
                                <td style={{ ...TDNUM, width: 110 }}>{l.haber > 0 ? fmt(l.haber) : ''}</td>
                              </tr>
                            ))}
                            {!lineas[a.id] && <tr><td colSpan={5} style={{ ...TD, paddingLeft: 40, color: SLATE }}>Cargando líneas…</td></tr>}
                          </tbody>
                        </table>
                        {lineas[a.id] && (
                          <div style={{ padding: '6px 12px 10px 40px' }}>
                            <button onClick={e => { e.stopPropagation(); imprimirComprobante(a, lineas[a.id]) }}
                              style={{ fontSize: 11.5, fontWeight: 600, color: NAVY, background: '#fff', border: `1px solid ${BORDE}`, borderRadius: 6, padding: '5px 12px', cursor: 'pointer' }}>
                              Imprimir comprobante N° {a.numero}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

/* ───────────────────────────── 3 · LIBRO MAYOR ────────────────────────── */
function LibroMayor() {
  const [cuentas, setCuentas] = useState([])
  const [sel, setSel] = useState('')
  const [movs, setMovs] = useState([])
  const [cargando, setCargando] = useState(false)

  useEffect(() => {
    supabase.from('v_balance_saldos').select('codigo, nombre, saldo, debe, haber')
      .order('codigo').limit(1000)
      .then(({ data }) => {
        const conMov = (data ?? []).filter(c => c.debe || c.haber)
        setCuentas(conMov)
        if (conMov.length && !sel) setSel(conMov[0].codigo)
      })
  }, [])

  useEffect(() => {
    if (!sel) return
    setCargando(true)
    supabase.from('v_libro_mayor')
      .select('asiento, fecha, origen, glosa_asiento, glosa_linea, debe, haber, saldo_acumulado')
      .eq('plan_cuenta_codigo', sel).order('fecha').order('asiento').limit(5000)
      .then(({ data, error }) => {
        if (error) toast.error('Error: ' + error.message)
        setMovs(data ?? [])
      })
      .finally(() => setCargando(false))
  }, [sel])

  const cuenta = cuentas.find(c => c.codigo === sel)

  return (
    <Panel titulo="Libro mayor" sub={cuenta ? `${cuenta.codigo} · ${cuenta.nombre} · saldo ${fmt(cuenta.saldo)}` : 'Seleccione una cuenta'}
      acciones={
        <div style={{ display: 'flex', gap: 6 }}>
          <select value={sel} onChange={e => setSel(e.target.value)} style={{ ...INPUT, maxWidth: 380 }}>
            {cuentas.map(c => <option key={c.codigo} value={c.codigo}>{c.codigo} — {c.nombre} ({fmt(c.saldo)})</option>)}
          </select>
          <BtnExport onClick={() => exportar(movs.map(m => ({
            Asiento: m.asiento, Fecha: m.fecha, Origen: m.origen, Glosa: m.glosa_linea || m.glosa_asiento,
            Debe: m.debe, Haber: m.haber, 'Saldo acumulado': m.saldo_acumulado,
          })), `mayor_${sel}`, 'Mayor')} />
        </div>
      }>
      {cargando ? <Vacio texto="Cargando…" /> : !movs.length ? <Vacio texto="Cuenta sin movimientos" /> : (
        <div style={{ maxHeight: '65vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={{ ...TH, width: 60 }}>Nº</th><th style={{ ...TH, width: 90 }}>Fecha</th>
              <th style={{ ...TH, width: 90 }}>Origen</th><th style={TH}>Glosa</th>
              <th style={{ ...TH, textAlign: 'right', width: 110 }}>Debe</th>
              <th style={{ ...TH, textAlign: 'right', width: 110 }}>Haber</th>
              <th style={{ ...TH, textAlign: 'right', width: 120 }}>Saldo</th>
            </tr></thead>
            <tbody>
              {movs.map((m, i) => (
                <tr key={i}>
                  <td style={{ ...TD, fontFamily: 'ui-monospace, monospace', color: NAVY }}>{m.asiento}</td>
                  <td style={{ ...TD, whiteSpace: 'nowrap' }}>{m.fecha}</td>
                  <td style={{ ...TD, fontSize: 11, color: SLATE }}>{m.origen}</td>
                  <td style={{ ...TD, maxWidth: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    title={m.glosa_linea || m.glosa_asiento}>{m.glosa_linea || m.glosa_asiento}</td>
                  <td style={TDNUM}>{m.debe > 0 ? fmt(m.debe) : ''}</td>
                  <td style={TDNUM}>{m.haber > 0 ? fmt(m.haber) : ''}</td>
                  <td style={{ ...TDNUM, fontWeight: 600 }}>{fmtSigno(m.saldo_acumulado)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

/* ──────────────────── 4 · BALANCE DE COMPROBACIÓN ─────────────────────── */
function BalanceComprobacion() {
  const [filas, setFilas] = useState([])
  const [ocho, setOcho] = useState([])
  const [formato, setFormato] = useState('saldos')
  const [cargando, setCargando] = useState(true)
  const [det, setDet] = useState(null)
  function verCuenta(f) {
    abrirFuente(setDet, {
      titulo: `${f.codigo} · ${f.nombre}`, sub: 'Libro mayor de la cuenta',
      query: supabase.from('v_libro_mayor').select('fecha, asiento, glosa_asiento, glosa_linea, debe, haber, saldo_acumulado').eq('plan_cuenta_codigo', f.codigo).order('fecha'),
    })
  }

  useEffect(() => {
    supabase.from('v_balance_8_columnas').select('*').limit(1000).then(({ data }) => setOcho(data ?? []))
    supabase.from('v_balance_saldos').select('*').order('codigo').limit(1000)
      .then(({ data, error }) => {
        if (error) toast.error('Error: ' + error.message)
        setFilas((data ?? []).filter(f => f.debe || f.haber))
      })
      .finally(() => setCargando(false))
  }, [])

  const tot = useMemo(() => {
    const t = { debe: 0, haber: 0, activo: 0, pasivo: 0, patrimonio: 0, ingreso: 0, costo: 0, gasto: 0, financiero: 0 }
    filas.forEach(f => {
      t.debe += Number(f.debe) || 0; t.haber += Number(f.haber) || 0
      t[f.tipo_eeff] = (t[f.tipo_eeff] || 0) + (Number(f.saldo) || 0)
    })
    return t
  }, [filas])

  const resultado = tot.ingreso - tot.costo - tot.gasto - tot.financiero
  const activo = tot.activo
  const pasivoPatrimonio = tot.pasivo + tot.patrimonio + resultado
  const descuadre = activo - pasivoPatrimonio

  const GRUPOS = [
    { k: 'activo', l: 'ACTIVO' }, { k: 'pasivo', l: 'PASIVO' }, { k: 'patrimonio', l: 'PATRIMONIO' },
    { k: 'ingreso', l: 'INGRESOS' }, { k: 'costo', l: 'COSTOS' }, { k: 'gasto', l: 'GASTOS' },
    { k: 'financiero', l: 'RESULTADO FINANCIERO' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Kpi label="Activo" valor={fmt(activo)} />
        <Kpi label="Pasivo + Patrimonio" valor={fmt(pasivoPatrimonio)} detalle="incluye resultado del ejercicio" />
        <Kpi label="Descuadre" valor={fmt(descuadre)} color={Math.abs(descuadre) < 1 ? VERDE : ROJO}
          detalle={Math.abs(descuadre) < 1 ? 'Balance cuadrado' : 'Revisar'} />
        <Kpi label="Resultado del ejercicio" valor={fmt(resultado)} color={resultado >= 0 ? VERDE : ROJO}
          detalle="ingresos − costos − gastos" />
      </div>

      <div style={{ display: 'flex', gap: 6 }}>
        {[{ k: 'saldos', l: 'Comprobación y saldos' }, { k: 'ocho', l: 'Balance tributario (8 columnas)' }].map(v => (
          <button key={v.k} onClick={() => setFormato(v.k)} style={{ fontSize: 12, fontWeight: 600, padding: '5px 12px', borderRadius: 6, cursor: 'pointer',
            border: `1px solid ${formato === v.k ? NAVY : BORDE}`, background: formato === v.k ? NAVY : '#fff', color: formato === v.k ? '#fff' : INK }}>{v.l}</button>
        ))}
      </div>
      {formato === 'ocho' && (
        <Panel titulo="Balance tributario de 8 columnas" sub="Sumas · Saldos · Inventario · Resultado — formato clásico para el contador"
          acciones={<BtnExport titulo="Balance tributario de 8 columnas" sub={`Ejercicio ${new Date().getFullYear()}`}
            filas={ocho.map(f => ({ Código: f.codigo, Cuenta: f.nombre, 'Débitos': f.debitos, 'Créditos': f.creditos, 'S. Deudor': f.saldo_deudor, 'S. Acreedor': f.saldo_acreedor, Activo: f.activo, Pasivo: f.pasivo, 'Pérdida': f.perdida, Ganancia: f.ganancia }))}
            onClick={() => exportar(ocho.map(f => ({ Código: f.codigo, Cuenta: f.nombre, Débitos: f.debitos, Créditos: f.creditos, 'Saldo Deudor': f.saldo_deudor, 'Saldo Acreedor': f.saldo_acreedor, Activo: f.activo, Pasivo: f.pasivo, Pérdida: f.perdida, Ganancia: f.ganancia })), 'balance_8_columnas', '8 columnas')} />}>
          <div style={{ maxHeight: '62vh', overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={TH}>Cuenta</th>
                <th style={{ ...TH, textAlign: 'right' }}>Débitos</th><th style={{ ...TH, textAlign: 'right' }}>Créditos</th>
                <th style={{ ...TH, textAlign: 'right' }}>S. Deudor</th><th style={{ ...TH, textAlign: 'right' }}>S. Acreedor</th>
                <th style={{ ...TH, textAlign: 'right' }}>Activo</th><th style={{ ...TH, textAlign: 'right' }}>Pasivo</th>
                <th style={{ ...TH, textAlign: 'right' }}>Pérdida</th><th style={{ ...TH, textAlign: 'right' }}>Ganancia</th>
              </tr></thead>
              <tbody>
                {ocho.map(f => (
                  <tr key={f.codigo} onClick={() => verCuenta(f)} style={{ cursor: 'pointer' }} title="Clic: libro mayor de la cuenta">
                    <td style={{ ...TD, whiteSpace: 'normal' }}><span style={{ fontFamily: 'ui-monospace, monospace', color: SLATE }}>{f.codigo}</span> {f.nombre}</td>
                    <td style={TDNUM}>{fmt(f.debitos)}</td><td style={TDNUM}>{fmt(f.creditos)}</td>
                    <td style={TDNUM}>{f.saldo_deudor ? fmt(f.saldo_deudor) : ''}</td><td style={TDNUM}>{f.saldo_acreedor ? fmt(f.saldo_acreedor) : ''}</td>
                    <td style={TDNUM}>{f.activo ? fmt(f.activo) : ''}</td><td style={TDNUM}>{f.pasivo ? fmt(f.pasivo) : ''}</td>
                    <td style={TDNUM}>{f.perdida ? fmt(f.perdida) : ''}</td><td style={TDNUM}>{f.ganancia ? fmt(f.ganancia) : ''}</td>
                  </tr>
                ))}
                <tr style={{ background: '#EEF2FF' }}>
                  <td style={{ ...TD, fontWeight: 700, color: NAVY }}>TOTALES</td>
                  {['debitos', 'creditos', 'saldo_deudor', 'saldo_acreedor', 'activo', 'pasivo', 'perdida', 'ganancia'].map(k => (
                    <td key={k} style={{ ...TDNUM, fontWeight: 700, color: NAVY }}>{fmt(ocho.reduce((a, f) => a + Number(f[k] || 0), 0))}</td>
                  ))}
                </tr>
                <tr>
                  <td colSpan={5} style={{ ...TD, textAlign: 'right', fontWeight: 700, color: NAVY }}>Resultado del ejercicio (Ganancia − Pérdida = Activo − Pasivo)</td>
                  <td colSpan={4} style={{ ...TDNUM, fontWeight: 700, color: VERDE }}>{fmt(ocho.reduce((a, f) => a + Number(f.ganancia || 0) - Number(f.perdida || 0), 0))}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {formato === 'saldos' && <Panel titulo="Balance de comprobación y saldos" sub={`${filas.length} cuentas con movimiento`}
        acciones={<BtnExport filas={filas.map(f => ({ Código: f.codigo, Cuenta: f.nombre, Debe: f.debe, Haber: f.haber, Saldo: f.saldo }))}
          titulo="Balance de comprobación y saldos" sub={`${filas.length} cuentas con movimiento`}
          onClick={() => exportar(filas.map(f => ({
          Código: f.codigo, Cuenta: f.nombre, Tipo: f.tipo_eeff, Debe: f.debe, Haber: f.haber, Saldo: f.saldo,
        })), 'balance_comprobacion', 'Balance')} />}>
        {cargando ? <Vacio texto="Cargando…" /> : (
          <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={TH}>Código</th><th style={TH}>Cuenta</th>
                <th style={{ ...TH, textAlign: 'right' }}>Debe</th>
                <th style={{ ...TH, textAlign: 'right' }}>Haber</th>
                <th style={{ ...TH, textAlign: 'right' }}>Saldo</th>
              </tr></thead>
              <tbody>
                {GRUPOS.map(g => {
                  const dg = filas.filter(f => f.tipo_eeff === g.k)
                  if (!dg.length) return null
                  const sub = dg.reduce((a, f) => a + (Number(f.saldo) || 0), 0)
                  return (
                    <>
                      <tr key={g.k}><td colSpan={5} style={{ ...TD, background: NAVY, color: '#fff',
                        fontWeight: 700, fontSize: 11, letterSpacing: 0.5 }}>{g.l}</td></tr>
                      {dg.map(f => (
                        <tr key={f.codigo} onClick={() => verCuenta(f)} style={{ cursor: 'pointer' }} title="Clic: libro mayor de la cuenta">
                          <td style={{ ...TD, fontFamily: 'ui-monospace, monospace', color: SLATE }}>{f.codigo}</td>
                          <td style={TD}>{f.nombre}</td>
                          <td style={TDNUM}>{fmt(f.debe)}</td>
                          <td style={TDNUM}>{fmt(f.haber)}</td>
                          <td style={{ ...TDNUM, fontWeight: 600 }}>{fmtSigno(f.saldo)}</td>
                        </tr>
                      ))}
                      <tr key={g.k + '-t'} style={{ background: FONDO }}>
                        <td colSpan={4} style={{ ...TD, textAlign: 'right', fontWeight: 700, color: NAVY }}>Subtotal {g.l}</td>
                        <td style={{ ...TDNUM, fontWeight: 700, color: NAVY }}>{fmt(sub)}</td>
                      </tr>
                    </>
                  )
                })}
                <tr style={{ background: '#EEF2FF' }}>
                  <td colSpan={2} style={{ ...TD, fontWeight: 700, color: NAVY }}>TOTALES</td>
                  <td style={{ ...TDNUM, fontWeight: 700 }}>{fmt(tot.debe)}</td>
                  <td style={{ ...TDNUM, fontWeight: 700 }}>{fmt(tot.haber)}</td>
                  <td style={{ ...TDNUM, fontWeight: 700, color: Math.abs(tot.debe - tot.haber) < 1 ? VERDE : ROJO }}>
                    {Math.abs(tot.debe - tot.haber) < 1 ? 'Cuadrado' : fmt(tot.debe - tot.haber)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </Panel>}
      <FuenteDrawer det={det} onClose={() => setDet(null)} />
    </div>
  )
}

/* ───────────────── 5 · CONTROL: completitud e integridad ───────────────── */
function ControlContable() {
  const [cartolas, setCartolas] = useState([])
  const [mensual, setMensual] = useState([])
  const [pendientes, setPendientes] = useState({ pend: 0, sinRegla: 0 })
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    (async () => {
      try {
        const [{ data: ct }, { data: mn }, { data: bal }] = await Promise.all([
          supabase.from('v_ctrl_cartolas').select('*').order('desde').limit(200),
          supabase.from('v_ctrl_banco_mensual').select('*').limit(50),
          supabase.from('v_balance_saldos').select('codigo, saldo').in('codigo', ['1810101']),
        ])
        setCartolas(ct ?? [])
        setMensual(mn ?? [])
        setPendientes({ pend: Number(bal?.[0]?.saldo || 0), sinRegla: 0 })
      } catch (e) { toast.error('Error: ' + e.message) }
      finally { setCargando(false) }
    })()
  }, [])

  const incompletas = cartolas.filter(c => c.estado_cartola === 'incompleta')
  const sinSaldos = cartolas.filter(c => c.estado_cartola === 'sin_saldos_declarados')
  const ultimoMes = mensual[mensual.length - 1]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Kpi label="Cartolas incompletas" valor={incompletas.length} color={incompletas.length ? ROJO : VERDE}
          detalle={incompletas.length ? `descuadre ${fmt(incompletas.reduce((a, c) => a + Number(c.descuadre || 0), 0))}` : 'todas cuadran'} />
        <Kpi label="Cartolas sin saldos" valor={sinSaldos.length} color={sinSaldos.length ? AMBAR : VERDE}
          detalle="importadas sin saldo corrido" />
        <Kpi label="Movimientos faltantes" valor={fmt(ultimoMes?.movimientos_faltantes || 0)} color={ROJO}
          detalle="saldo banco − saldo contable" />
        <Kpi label="Por aclarar (1810101)" valor={fmt(pendientes.pend)} color={pendientes.pend ? AMBAR : VERDE}
          detalle="cargos sin clasificación contable" />
      </div>

      <Panel titulo="Control de completitud por cartola"
        sub="Regla: saldo final − saldo inicial debe ser igual a la suma de movimientos importados">
        {cargando ? <Vacio texto="Cargando…" /> : (
          <div style={{ maxHeight: '38vh', overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={TH}>Archivo</th><th style={TH}>Desde</th><th style={TH}>Hasta</th>
                <th style={{ ...TH, textAlign: 'right' }}>Movs</th>
                <th style={{ ...TH, textAlign: 'right' }}>Variación banco</th>
                <th style={{ ...TH, textAlign: 'right' }}>Suma movs</th>
                <th style={{ ...TH, textAlign: 'right' }}>Descuadre</th>
                <th style={TH}>Estado</th>
              </tr></thead>
              <tbody>
                {cartolas.map(c => (
                  <tr key={c.cartola_id}>
                    <td style={{ ...TD, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={c.archivo_origen}>{c.archivo_origen ?? '(migración SQL)'}</td>
                    <td style={{ ...TD, whiteSpace: 'nowrap' }}>{c.desde ?? ''}</td>
                    <td style={{ ...TD, whiteSpace: 'nowrap' }}>{c.hasta ?? ''}</td>
                    <td style={TDNUM}>{c.n_movimientos}</td>
                    <td style={TDNUM}>{c.variacion_declarada != null ? fmt(c.variacion_declarada) : ''}</td>
                    <td style={TDNUM}>{fmt(c.suma_movimientos)}</td>
                    <td style={{ ...TDNUM, fontWeight: 700, color: c.descuadre ? ROJO : VERDE }}>
                      {c.descuadre != null ? fmt(c.descuadre) : ''}</td>
                    <td style={{ ...TD, fontSize: 11, fontWeight: 600,
                      color: c.estado_cartola === 'cuadrada' ? VERDE : c.estado_cartola === 'incompleta' ? ROJO : AMBAR }}>
                      {c.estado_cartola.replace(/_/g, ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel titulo="Saldo contable vs saldo del banco por mes"
        sub="La diferencia indica movimientos no importados en el período">
        <div style={{ maxHeight: '32vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={TH}>Período</th>
              <th style={{ ...TH, textAlign: 'right' }}>Flujo del mes</th>
              <th style={{ ...TH, textAlign: 'right' }}>Saldo contable</th>
              <th style={{ ...TH, textAlign: 'right' }}>Saldo banco</th>
              <th style={{ ...TH, textAlign: 'right' }}>Faltante</th>
            </tr></thead>
            <tbody>
              {mensual.map(m => (
                <tr key={m.periodo}>
                  <td style={{ ...TD, fontWeight: 600 }}>{m.periodo}</td>
                  <td style={TDNUM}>{fmtSigno(m.flujo_mes)}</td>
                  <td style={TDNUM}>{fmtSigno(m.saldo_contable)}</td>
                  <td style={TDNUM}>{m.saldo_banco != null ? fmt(m.saldo_banco) : '—'}</td>
                  <td style={{ ...TDNUM, fontWeight: 700, color: m.movimientos_faltantes ? ROJO : VERDE }}>
                    {m.movimientos_faltantes != null ? fmt(m.movimientos_faltantes) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

/* ─────────────────── 6 · EERR DEVENGO (paralelo) ──────────────────────── */
function EerrDevengo({ cu, vistaInicial }) {
  const [mensual, setMensual] = useState([])
  const [detalle, setDetalle] = useState([])
  const [porSucursal, setPorSucursal] = useState([])
  const [formal, setFormal] = useState([])
  const [flujo, setFlujo] = useState([])
  const [vista, setVista] = useState(vistaInicial ?? 'formal')
  const [det, setDet] = useState(null)
  function verSucursal(f) {
    abrirFuente(setDet, {
      titulo: `${f.ceco_nombre} · ${f.periodo}`, sub: 'Gastos directos por línea (facturas con centro de costo + pagos banco sin factura)',
      query: supabase.from('v_eerr_sucursal_gastos').select('linea_nombre, fuente, monto').eq('ceco', f.ceco).eq('periodo', f.periodo).order('monto', { ascending: false }),
    })
  }
  const [mesSel, setMesSel] = useState(null)
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    (async () => {
      try {
        const [{ data: m }, { data: d }, { data: s }, { data: f }, { data: fc }] = await Promise.all([
          supabase.from('v_eerr_devengo_mensual').select('*').limit(24),
          supabase.from('v_eerr_devengo').select('*').limit(2000),
          supabase.from('v_eerr_sucursal').select('*').limit(500),
          supabase.from('v_eerr_formal').select('*').limit(500),
          supabase.from('v_flujo_caja_nic7').select('*').limit(24),
        ])
        setMensual(m ?? []); setDetalle(d ?? []); setPorSucursal(s ?? []); setFormal(f ?? []); setFlujo(fc ?? [])
      } catch (e) { toast.error('Error: ' + e.message) }
      finally { setCargando(false) }
    })()
  }, [])

  const detMes = useMemo(() => (detalle ?? []).filter(d => d.periodo === mesSel), [detalle, mesSel])
  const periodosSuc = useMemo(() => [...new Set(porSucursal.map(p => p.periodo))].sort().reverse(), [porSucursal])
  const [perSuc, setPerSuc] = useState(null)
  const filasSuc = useMemo(() => porSucursal.filter(p => p.periodo === (perSuc || periodosSuc[0]))
    .sort((a, b) => Number(b.contribucion) - Number(a.contribucion)), [porSucursal, perSuc, periodosSuc])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: 8, padding: '8px 12px',
        fontSize: 11, color: '#92400E' }}>
        Mismo maestro de líneas que Gestión → EERR Gestión (caja). Devengo desde el libro mayor; caja replicada desde las mismas fuentes.
        Limitaciones vigentes: costo de ventas a costo estándar actual; cartolas y liquidaciones incompletas afectan ambos mundos.
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        {[{ k: 'formal', l: 'EERR · Devengo / Caja / Paralelo' }, { k: 'consolidado', l: 'Resumen mensual' }, { k: 'sucursal', l: 'Por sucursal' }, { k: 'flujo', l: 'Flujo de caja (NIC 7)' }].map(v => (
          <button key={v.k} onClick={() => setVista(v.k)} style={{
            padding: '6px 14px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
            background: vista === v.k ? NAVY : '#fff', color: vista === v.k ? '#fff' : SLATE,
            border: `1px solid ${vista === v.k ? NAVY : BORDE}`,
          }}>{v.l}</button>
        ))}
        {vista === 'sucursal' && (
          <select value={perSuc || periodosSuc[0] || ''} onChange={e => setPerSuc(e.target.value)} style={{ ...INPUT, marginLeft: 'auto' }}>
            {periodosSuc.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
      </div>

      {vista === 'formal' ? (
        <EerrFormal cu={cu} />
      ) : vista === 'flujo' ? (
        <Panel titulo="Flujo de caja — método indirecto (NIC 7)" sub="Del resultado a la caja: partidas no monetarias y variaciones de capital de trabajo · conciliado al peso contra la caja del mayor"
          acciones={<BtnExport onClick={() => exportar(flujo, 'flujo_caja_nic7', 'NIC7')} />}>
          <div style={{ overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={TH}>Período</th>
                <th style={{ ...TH, textAlign: 'right' }}>Resultado</th>
                <th style={{ ...TH, textAlign: 'right' }}>Δ Inventario</th>
                <th style={{ ...TH, textAlign: 'right' }}>Δ CxC</th>
                <th style={{ ...TH, textAlign: 'right' }}>Δ CxP</th>
                <th style={{ ...TH, textAlign: 'right' }}>Flujo operacional</th>
                <th style={{ ...TH, textAlign: 'right' }}>Inversión</th>
                <th style={{ ...TH, textAlign: 'right' }}>Financiamiento</th>
                <th style={{ ...TH, textAlign: 'right' }}>Δ Caja</th>
                <th style={{ ...TH, textAlign: 'right' }}>Conciliación</th>
              </tr></thead>
              <tbody>
                {flujo.map(f => (
                  <tr key={f.periodo}>
                    <td style={{ ...TD, fontWeight: 700 }}>{f.periodo}</td>
                    <td style={TDNUM}>{fmtSigno(f.resultado)}</td>
                    <td style={TDNUM}>{fmtSigno(f.var_inventario)}</td>
                    <td style={TDNUM}>{fmtSigno(f.var_cxc)}</td>
                    <td style={TDNUM}>{fmtSigno(f.var_cxp)}</td>
                    <td style={{ ...TDNUM, fontWeight: 700, color: f.flujo_operacional >= 0 ? VERDE : ROJO }}>{fmtSigno(f.flujo_operacional)}</td>
                    <td style={TDNUM}>{fmtSigno(f.flujo_inversion)}</td>
                    <td style={TDNUM}>{fmtSigno(f.flujo_financiamiento)}</td>
                    <td style={{ ...TDNUM, fontWeight: 600 }}>{fmtSigno(f.variacion_caja_real)}</td>
                    <td style={{ ...TDNUM, fontWeight: 700, color: Math.abs(f.descuadre) < 100 ? VERDE : ROJO }}>
                      {Math.abs(f.descuadre) < 100 ? 'Cuadra' : fmtSigno(f.descuadre)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '8px 12px', fontSize: 10.5, color: SLATE, borderTop: `1px solid ${BORDE}` }}>
            Signos: Δ inventario y CxC negativos consumen caja; Δ CxP positivo la libera. "Cuadra" = el flujo explica exactamente la variación de caja del mayor. Los meses con cartola incompleta heredan esa distorsión en Δ Caja.
          </div>
        </Panel>
      ) : vista === 'sucursal' ? (
        <Panel titulo="Contribución por sucursal" sub="Ingresos, costo, dotación, mermas y gastos directos (facturas con centro de costo) por tienda — asigná el CeCo de arriendos y servicios en Conciliación → Imputar"
          acciones={<BtnExport titulo="Contribución por sucursal" sub={perSuc || periodosSuc[0]}
            filas={filasSuc.map(f => ({ Centro: f.ceco_nombre, Ingresos: f.ingresos, Costo: f.costo_ventas, 'MB %': f.margen_bruto_pct, Dotación: f.remuneraciones, Mermas: f.mermas, 'Gastos dir.': f.gastos_directos, Contribución: f.contribucion }))}
            onClick={() => exportar(filasSuc.map(f => ({
            Período: f.periodo, Sucursal: f.ceco_nombre, Ingresos: f.ingresos, 'Costo ventas': f.costo_ventas,
            'Margen bruto': f.margen_bruto, '% MB': f.margen_bruto_pct, Remuneraciones: f.remuneraciones,
            Mermas: f.mermas, 'Gastos directos': f.gastos_directos, Contribución: f.contribucion, '% Contribución': f.contribucion_pct,
          })), 'eerr_sucursal', 'Sucursales')} />}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={TH}>Centro</th>
              <th style={{ ...TH, textAlign: 'right' }}>Ingresos</th>
              <th style={{ ...TH, textAlign: 'right' }}>Costo</th>
              <th style={{ ...TH, textAlign: 'right' }}>% MB</th>
              <th style={{ ...TH, textAlign: 'right' }}>Dotación</th>
              <th style={{ ...TH, textAlign: 'right' }}>Mermas</th>
              <th style={{ ...TH, textAlign: 'right' }}>Gastos directos</th>
              <th style={{ ...TH, textAlign: 'right' }}>Contribución</th>
              <th style={{ ...TH, textAlign: 'right' }}>% Contr.</th>
            </tr></thead>
            <tbody>
              {filasSuc.map(f => (
                <tr key={f.ceco} onClick={() => verSucursal(f)} style={{ opacity: f.tipo === 'central' ? 0.75 : 1, cursor: 'pointer' }} title="Clic: gastos directos por línea de este centro">
                  <td style={{ ...TD, fontWeight: 600 }}>{f.ceco_nombre}</td>
                  <td style={TDNUM}>{fmt(f.ingresos)}</td>
                  <td style={TDNUM}>{fmt(f.costo_ventas)}</td>
                  <td style={{ ...TDNUM, color: SLATE }}>{f.margen_bruto_pct ?? ''}{f.margen_bruto_pct != null ? '%' : ''}</td>
                  <td style={TDNUM}>{fmt(f.remuneraciones)}</td>
                  <td style={TDNUM}>{fmt(f.mermas)}</td>
                  <td style={TDNUM}>{fmt(f.gastos_directos)}</td>
                  <td style={{ ...TDNUM, fontWeight: 700, color: f.contribucion >= 0 ? VERDE : ROJO }}>{fmt(f.contribucion)}</td>
                  <td style={{ ...TDNUM, color: SLATE }}>{f.contribucion_pct ?? ''}{f.contribucion_pct != null ? '%' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ padding: '8px 12px', fontSize: 10.5, color: SLATE, borderTop: `1px solid ${BORDE}` }}>
            Nota: canal web muestra 100% MB porque sus unidades se despachan desde tiendas (el costo queda atribuido a la sucursal de origen).
            La reconciliación completa contra el EERR devengo está en v_eerr_sucursal_reconciliacion.
          </div>
        </Panel>
      ) : (<>
      <Panel titulo="EERR por devengo — mensual" sub="Ingresos y costos desde libros (ventas, compras, RRHH), no desde caja"
        acciones={<BtnExport onClick={() => exportar(mensual.map(m => ({
          Período: m.periodo, Ingresos: m.ingresos, Costos: m.costos, 'Margen bruto': (m.ingresos||0)-(m.costos||0),
          Gastos: m.gastos, Financiero: m.financiero, Resultado: m.resultado,
        })), 'eerr_devengo', 'EERR')} />}>
        {cargando ? <Vacio texto="Cargando…" /> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={TH}>Período</th>
              <th style={{ ...TH, textAlign: 'right' }}>Ingresos</th>
              <th style={{ ...TH, textAlign: 'right' }}>Costo ventas</th>
              <th style={{ ...TH, textAlign: 'right' }}>Margen bruto</th>
              <th style={{ ...TH, textAlign: 'right' }}>% MB</th>
              <th style={{ ...TH, textAlign: 'right' }}>Gastos</th>
              <th style={{ ...TH, textAlign: 'right' }}>Financiero</th>
              <th style={{ ...TH, textAlign: 'right' }}>Resultado</th>
              <th style={{ ...TH, textAlign: 'right' }}>% RN</th>
            </tr></thead>
            <tbody>
              {mensual.map(m => {
                const mb = (Number(m.ingresos) || 0) - (Number(m.costos) || 0)
                const pctMb = m.ingresos ? (mb / m.ingresos * 100) : 0
                const pctRn = m.ingresos ? (m.resultado / m.ingresos * 100) : 0
                return (
                  <tr key={m.periodo} onClick={() => setMesSel(mesSel === m.periodo ? null : m.periodo)}
                    style={{ cursor: 'pointer', background: mesSel === m.periodo ? '#EEF2FF' : '#fff' }}>
                    <td style={{ ...TD, fontWeight: 600 }}>{m.periodo}</td>
                    <td style={TDNUM}>{fmt(m.ingresos)}</td>
                    <td style={TDNUM}>{fmt(m.costos)}</td>
                    <td style={{ ...TDNUM, fontWeight: 600 }}>{fmt(mb)}</td>
                    <td style={{ ...TDNUM, color: SLATE }}>{pctMb.toFixed(1)}%</td>
                    <td style={TDNUM}>{fmt(m.gastos)}</td>
                    <td style={TDNUM}>{fmt(m.financiero)}</td>
                    <td style={{ ...TDNUM, fontWeight: 700, color: m.resultado >= 0 ? VERDE : ROJO }}>{fmt(m.resultado)}</td>
                    <td style={{ ...TDNUM, color: SLATE }}>{pctRn.toFixed(1)}%</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </Panel>
      {mesSel && (
        <Panel titulo={`Detalle por cuenta — ${mesSel}`} sub="Clic en un mes para cerrar"
          acciones={<BtnExport onClick={() => exportar(detMes.map(d => ({
            Código: d.codigo, Cuenta: d.nombre, Tipo: d.tipo_eeff, Monto: d.monto,
          })), `eerr_devengo_${mesSel}`, 'Detalle')} />}>
          <div style={{ maxHeight: '40vh', overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={TH}>Código</th><th style={TH}>Cuenta</th><th style={TH}>Tipo</th>
                <th style={{ ...TH, textAlign: 'right' }}>Monto</th>
              </tr></thead>
              <tbody>
                {detMes.map(d => (
                  <tr key={d.codigo}>
                    <td style={{ ...TD, fontFamily: 'ui-monospace, monospace', color: SLATE }}>{d.codigo}</td>
                    <td style={TD}>{d.nombre}</td>
                    <td style={{ ...TD, fontSize: 11, color: SLATE }}>{d.tipo_eeff}</td>
                    <td style={{ ...TDNUM, fontWeight: 600 }}>{fmtSigno(d.monto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      </>)}
      <FuenteDrawer det={det} onClose={() => setDet(null)} />
    </div>
  )
}

/* ──────────────── 7 · CUENTAS POR PAGAR (auxiliar + aging) ────────────── */
function CuentasPorPagar() {
  const [aux, setAux] = useState([])
  const [aging, setAging] = useState({})
  const [detalle, setDetalle] = useState([])
  const [verd, setVerd] = useState({}) // 28-12-2026: ¿se puede pagar?, según Facturas por OC
  const [sel, setSel] = useState(null)
  const [filtro, setFiltro] = useState('deuda')
  const [busca, setBusca] = useState('')
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    (async () => {
      try {
        const [{ data: a }, { data: g }] = await Promise.all([
          supabase.from('v_auxiliar_cxp').select('*').order('saldo', { ascending: false }).limit(2000),
          supabase.from('v_aging_cxp').select('*').limit(2000),
        ])
        setAux(a ?? [])
        const m = {}; (g ?? []).forEach(x => { m[x.rut] = x }); setAging(m)
      } catch (e) { toast.error('Error: ' + e.message) }
      finally { setCargando(false) }
    })()
  }, [])

  async function abrir(rut) {
    if (sel === rut) { setSel(null); return }
    setSel(rut)
    const { data } = await supabase.from('v_aging_cxp_detalle').select('*').eq('rut', rut).order('fecha_emision').limit(500)
    setDetalle(data ?? [])
    if (!data?.length) return
    const { data: v } = await supabase.from('v_cmp_fact_factura').select('*').in('libro_id', data.map(f => f.factura_id))
    if (v?.length) setVerd(m => ({ ...m, ...Object.fromEntries(v.map(x => [x.libro_id, x])) }))
  }

  const filas = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return aux.filter(a => (filtro === 'todos' || a.situacion === filtro) &&
      (!t || (a.nombre || '').toLowerCase().includes(t) || (a.rut || '').includes(t)))
  }, [aux, filtro, busca])

  const tot = useMemo(() => ({
    deuda: aux.filter(a => a.situacion === 'deuda').reduce((s, a) => s + Number(a.saldo), 0),
    sobrepago: aux.filter(a => a.situacion === 'pagado_sin_factura').reduce((s, a) => s + Number(a.saldo), 0),
    nDeuda: aux.filter(a => a.situacion === 'deuda').length,
    nSobre: aux.filter(a => a.situacion === 'pagado_sin_factura').length,
    nSaldado: aux.filter(a => a.situacion === 'saldado').length,
    mas90: Object.values(aging).reduce((s, g) => s + Number(g.t_mas_90 || 0), 0),
  }), [aux, aging])

  const SIT = { deuda: { l: 'Deuda', c: ROJO }, pagado_sin_factura: { l: 'Pagado sin factura', c: AMBAR }, saldado: { l: 'Saldado', c: VERDE } }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Kpi label="Deuda con proveedores" valor={fmt(tot.deuda)} color={ROJO} detalle={`${tot.nDeuda} proveedores`} />
        <Kpi label="Vencido > 90 días" valor={fmt(tot.mas90)} color={tot.mas90 > 0 ? ROJO : VERDE} detalle="facturas abiertas antiguas" />
        <Kpi label="Pagado sin factura" valor={fmt(Math.abs(tot.sobrepago))} color={AMBAR}
          detalle={`${tot.nSobre} proveedores · facturas faltantes o de 2025`} />
        <Kpi label="Saldados al peso" valor={tot.nSaldado} color={VERDE} detalle="conciliación completa" />
      </div>

      <Panel titulo="Libro auxiliar de proveedores" sub="Devengado (facturas − NC) menos pagado (conciliado + directo), por RUT"
        acciones={
          <div style={{ display: 'flex', gap: 6 }}>
            <select value={filtro} onChange={e => setFiltro(e.target.value)} style={INPUT}>
              <option value="deuda">Con deuda</option>
              <option value="pagado_sin_factura">Pagado sin factura</option>
              <option value="saldado">Saldados</option>
              <option value="todos">Todos</option>
            </select>
            <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Proveedor o RUT…" style={{ ...INPUT, width: 170 }} />
            <BtnExport onClick={() => exportar(filas.map(a => ({
              RUT: a.rut, Proveedor: a.nombre, Devengado: a.devengado, 'Pagado conciliado': a.pagado_conciliado,
              'Pagado directo': a.pagado_directo, Saldo: a.saldo, Facturas: a.n_facturas, Pagos: a.n_pagos,
              'Última factura': a.ultima_factura, 'Último pago': a.ultimo_pago, Situación: SIT[a.situacion]?.l,
              '0-30': aging[a.rut]?.t_0_30 ?? '', '31-60': aging[a.rut]?.t_31_60 ?? '',
              '61-90': aging[a.rut]?.t_61_90 ?? '', '>90': aging[a.rut]?.t_mas_90 ?? '',
            })), 'auxiliar_proveedores', 'CxP')} />
          </div>
        }>
        {cargando ? <Vacio texto="Cargando…" /> : !filas.length ? <Vacio texto="Sin proveedores para el filtro" /> : (
          <div style={{ maxHeight: '62vh', overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={TH}>Proveedor</th>
                <th style={{ ...TH, textAlign: 'right' }}>Devengado</th>
                <th style={{ ...TH, textAlign: 'right' }}>Pagado</th>
                <th style={{ ...TH, textAlign: 'right' }}>Saldo</th>
                <th style={{ ...TH, textAlign: 'right' }}>0-30</th>
                <th style={{ ...TH, textAlign: 'right' }}>31-60</th>
                <th style={{ ...TH, textAlign: 'right' }}>61-90</th>
                <th style={{ ...TH, textAlign: 'right' }}>&gt;90</th>
                <th style={TH}>Situación</th>
              </tr></thead>
              <tbody>
                {filas.map(a => {
                  const g = aging[a.rut]
                  return (
                    <>
                      <tr key={a.rut} onClick={() => abrir(a.rut)} style={{ cursor: 'pointer', background: sel === a.rut ? '#EEF2FF' : '#fff' }}>
                        <td style={{ ...TD, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.nombre}>
                          <span style={{ fontWeight: 600 }}>{a.nombre}</span>
                          <span style={{ color: SLATE, fontSize: 10, marginLeft: 6 }}>{a.rut}</span>
                        </td>
                        <td style={TDNUM}>{fmt(a.devengado)}</td>
                        <td style={TDNUM}>{fmt(Number(a.pagado_conciliado) + Number(a.pagado_directo))}</td>
                        <td style={{ ...TDNUM, fontWeight: 700 }}>{fmtSigno(a.saldo)}</td>
                        <td style={TDNUM}>{g?.t_0_30 ? fmt(g.t_0_30) : ''}</td>
                        <td style={TDNUM}>{g?.t_31_60 ? fmt(g.t_31_60) : ''}</td>
                        <td style={{ ...TDNUM, color: g?.t_61_90 ? AMBAR : INK }}>{g?.t_61_90 ? fmt(g.t_61_90) : ''}</td>
                        <td style={{ ...TDNUM, color: g?.t_mas_90 ? ROJO : INK, fontWeight: g?.t_mas_90 ? 700 : 400 }}>{g?.t_mas_90 ? fmt(g.t_mas_90) : ''}</td>
                        <td style={{ ...TD, fontSize: 11, fontWeight: 600, color: SIT[a.situacion]?.c }}>{SIT[a.situacion]?.l}</td>
                      </tr>
                      {sel === a.rut && (
                        <tr key={a.rut + '-d'}><td colSpan={9} style={{ padding: 0, background: '#FAFBFF' }}>
                          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <tbody>
                              {detalle.map(f => (
                                <tr key={f.factura_id}>
                                  <td style={{ ...TD, paddingLeft: 40, color: SLATE, width: 110 }}>{f.fecha_emision}</td>
                                  <td style={{ ...TD, width: 110 }}>Doc {f.codigo_sii} · {f.folio}</td>
                                  <td style={{ ...TDNUM }}>{fmt(f.monto_total)}</td>
                                  <td style={{ ...TDNUM, color: SLATE }}>pagado {fmt(f.pagado)}</td>
                                  <td style={{ ...TDNUM, fontWeight: 700 }}>saldo {fmt(f.saldo)}</td>
                                  <td style={{ ...TD, color: f.dias > 90 ? ROJO : f.dias > 60 ? AMBAR : SLATE, fontSize: 11, textAlign: 'right' }}>{f.dias} días</td>
                                  <td style={{ ...TD, fontSize: 11.5, whiteSpace: 'normal', minWidth: 260 }}>{verd[f.factura_id] && <><b style={{ color: VER[verd[f.factura_id].veredicto]?.c }}>¿Se puede pagar? {VER[verd[f.factura_id].veredicto]?.l}.</b> <span style={{ color: SLATE }}>{razonPago(verd[f.factura_id])}</span></>}</td>
                                </tr>
                              ))}
                              {!detalle.length && <tr><td style={{ ...TD, paddingLeft: 40, color: SLATE }}>Sin facturas abiertas (saldo por pagos directos o apertura)</td></tr>}
                            </tbody>
                          </table>
                        </td></tr>
                      )}
                    </>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  )
}

/* ────────────── 8 · INDICADORES + BALANCE GENERAL CLASIFICADO ─────────── */
function Indicadores() {
  const [ind, setInd] = useState(null)
  const [bg, setBg] = useState([])
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    (async () => {
      try {
        const [{ data: i }, { data: b }] = await Promise.all([
          supabase.from('v_indicadores_financieros').select('*').limit(1),
          supabase.from('v_balance_general').select('*').limit(500),
        ])
        setInd(i?.[0] ?? null); setBg(b ?? [])
      } catch (e) { toast.error('Error: ' + e.message) }
      finally { setCargando(false) }
    })()
  }, [])

  if (cargando) return <Vacio texto="Cargando…" />
  if (!ind) return <Vacio texto="Sin datos" />

  const grupos = [...new Set(bg.map(b => b.grupo))]
  const totBloque = bl => bg.filter(b => b.bloque === bl).reduce((s, b) => s + Number(b.saldo), 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: 8, padding: '8px 12px', fontSize: 11, color: '#92400E' }}>
        Saldos al cierre del último mes completo. Las cuentas con saldo contrario a su naturaleza se presentan al otro lado, con su nombre ("Saldo deudor de…", "Saldo acreedor de…").
        Los ratios de liquidez se normalizarán al completar las cartolas. Rentabilidad e inventario ya son representativos.
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Kpi label="EBITDA YTD" valor={fmt(ind.ebitda)} color={ind.ebitda > 0 ? VERDE : ROJO} detalle={`margen EBITDA ${ind.margen_ebitda_pct}% · deuda/EBITDA ${ind.deuda_sobre_ebitda_anualizado}x`} />
        <Kpi label="Margen bruto" valor={`${ind.margen_bruto_pct}%`} color={VERDE} detalle="ingresos − costo ventas, YTD devengo" />
        <Kpi label="Margen neto" valor={`${ind.margen_neto_pct}%`} color={ind.margen_neto_pct > 0 ? VERDE : ROJO} detalle="resultado / ingresos" />
        <Kpi label="ROE" valor={`${ind.roe_pct}%`} detalle="resultado / patrimonio" />
        <Kpi label="ROA" valor={`${ind.roa_pct}%`} detalle="resultado / activo" />
        <Kpi label="Días de inventario" valor={ind.dias_inventario} color={ind.dias_inventario > 120 ? AMBAR : INK} detalle={`${ind.meses_inventario} meses de stock a costo`} />
        <Kpi label="Endeudamiento" valor={ind.endeudamiento} detalle={`pasivo / patrimonio · ${ind.pct_deuda_sobre_activo}% del activo`} />
        <Kpi label="Liquidez corriente" valor={ind.liquidez_corriente} color={SLATE} detalle="activo corriente / pasivo corriente" />
        <Kpi label="Capital de trabajo" valor={fmt(ind.capital_trabajo)} color={SLATE} detalle="activo corr. − pasivo corr." />
      </div>

      <Panel titulo="Balance general clasificado" sub="Formato de presentación · saldos a la fecha desde el libro mayor"
        acciones={<BtnExport onClick={() => exportar(bg.map(b => ({
          Bloque: b.bloque, Grupo: b.grupo, Código: b.codigo, Cuenta: b.nombre, Saldo: b.saldo,
        })), 'balance_general', 'Balance')} />}>
        <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              {grupos.map(g => {
                const filas = bg.filter(b => b.grupo === g)
                const sub = filas.reduce((s, b) => s + Number(b.saldo), 0)
                const bloque = filas[0]?.bloque
                const primeroDelBloque = bg.find(b => b.bloque === bloque)?.grupo === g
                return (
                  <>
                    {primeroDelBloque && (
                      <tr key={bloque}><td colSpan={3} style={{ ...TD, background: NAVY, color: '#fff', fontWeight: 700, fontSize: 11, letterSpacing: 0.5 }}>
                        {bloque} — {fmt(totBloque(bloque))}</td></tr>
                    )}
                    <tr key={g}><td colSpan={3} style={{ ...TD, background: FONDO, fontWeight: 700, color: NAVY, fontSize: 11 }}>{g}</td></tr>
                    {filas.map(b => (
                      <tr key={b.codigo}>
                        <td style={{ ...TD, fontFamily: 'ui-monospace, monospace', color: SLATE, width: 90 }}>{b.codigo}</td>
                        <td style={TD}>{b.nombre}</td>
                        <td style={{ ...TDNUM, width: 140 }}>{fmtSigno(b.saldo)}</td>
                      </tr>
                    ))}
                    <tr key={g + '-t'}><td colSpan={2} style={{ ...TD, textAlign: 'right', fontWeight: 600, color: SLATE, fontSize: 11 }}>Total {g}</td>
                      <td style={{ ...TDNUM, fontWeight: 700 }}>{fmt(sub)}</td></tr>
                  </>
                )
              })}
              <tr style={{ background: '#EEF2FF' }}>
                <td colSpan={2} style={{ ...TD, fontWeight: 700, color: NAVY }}>ACTIVO = PASIVO + PATRIMONIO</td>
                <td style={{ ...TDNUM, fontWeight: 700, color: Math.abs(totBloque('ACTIVO') - totBloque('PASIVO') - totBloque('PATRIMONIO')) < 1 ? VERDE : ROJO }}>
                  {Math.abs(totBloque('ACTIVO') - totBloque('PASIVO') - totBloque('PATRIMONIO')) < 1 ? 'Cuadrado' : fmt(totBloque('ACTIVO') - totBloque('PASIVO') - totBloque('PATRIMONIO'))}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

/* ──────────────────── 9 · CIERRE DE PERÍODO (gobernanza) ──────────────── */
function KardexPmp() {
  const [res, setRes] = useState([])
  const [det, setDet] = useState(null)
  const [proc, setProc] = useState(false)
  const cargar = useCallback(async () => {
    const { data } = await supabase.from('v_inv_pmp_resumen').select('*')
    setRes(data ?? [])
  }, [])
  useEffect(() => { cargar() }, [cargar])
  async function recalcular() {
    if (!window.confirm('Recalcular el kardex PMP de todos los SKUs desde el primer snapshot? Tarda unos segundos.')) return
    setProc(true)
    const { data, error } = await supabase.rpc('fn_calcular_kardex_pmp', { p_sku: null })
    setProc(false)
    if (error) { toast.error(error.message); return }
    toast.success(`Kardex recalculado · ${data.filas} filas SKU×mes`); cargar()
  }
  function verMes(r, modo) {
    const base = supabase.from('v_inv_pmp_detalle').select('sku, producto, entradas_qty, costo_entrada, pmp, estandar, desvio_pct, vendidas, cv_pmp, cv_estandar, impacto, fuente_costo, stock_teorico, stock_bsale, dif_unidades').eq('periodo', r.periodo)
    if (modo === 'impacto') abrirFuente(setDet, { titulo: `Kardex ${r.periodo} — SKUs por impacto PMP vs estándar`, sub: 'Impacto = costo estándar − costo PMP (positivo: el estándar sobreestimaba)', query: base.gt('vendidas', 0).order('impacto', { ascending: false }) })
    else abrirFuente(setDet, { titulo: `Kardex ${r.periodo} — stock BSALE sin recepción en el ERP`, sub: 'Unidades en BSALE que el kardex no explica con recepciones (productos ≥ $500)', query: base.gt('dif_unidades', 0).gte('estandar', 500).order('dif_unidades', { ascending: false }) })
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Panel titulo="Kardex a costo promedio ponderado (PMP) — análisis" sub="Desde el primer snapshot de stock (jun-2026). La contabilidad sigue a costo estándar hasta que la cobertura y el control de recepciones lo justifiquen."
        acciones={<><BtnExport filas={res} titulo="Kardex PMP — resumen mensual" onClick={() => exportar(res, 'kardex_pmp_resumen', 'PMP')} />
          <button onClick={recalcular} disabled={proc} style={{ ...INPUT, cursor: 'pointer', fontWeight: 600, color: NAVY }}>{proc ? 'Calculando…' : 'Recalcular'}</button></>}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={TH}>Mes</th><th style={{ ...TH, textAlign: 'right' }}>Venta neta</th>
            <th style={{ ...TH, textAlign: 'right' }}>Costo estándar</th><th style={{ ...TH, textAlign: 'right' }}>Costo PMP</th><th style={{ ...TH, textAlign: 'right' }}>Diferencia</th>
            <th style={{ ...TH, textAlign: 'right' }}>Margen std</th><th style={{ ...TH, textAlign: 'right' }}>Margen PMP</th>
            <th style={{ ...TH, textAlign: 'right' }}>Cobertura PMP</th><th style={{ ...TH, textAlign: 'right' }}>Sin recepción</th>
          </tr></thead>
          <tbody>
            {res.map(r => (
              <tr key={r.periodo}>
                <td style={{ ...TD, fontWeight: 700 }}>{r.periodo}</td>
                <td style={TDNUM}>{fmt(r.venta_neta)}</td>
                <td style={TDNUM}>{fmt(r.costo_ventas_estandar)}</td>
                <td onClick={() => verMes(r, 'impacto')} style={{ ...TDNUM, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline dotted #C7D2FE' }} title="Clic: SKUs por impacto">{fmt(r.costo_ventas_pmp)}</td>
                <td style={{ ...TDNUM, color: r.diferencia >= 0 ? VERDE : ROJO }}>{fmt(r.diferencia)}</td>
                <td style={TDNUM}>{r.margen_estandar_pct}%</td>
                <td style={{ ...TDNUM, fontWeight: 700, color: NAVY }}>{r.margen_pmp_pct}%</td>
                <td style={{ ...TDNUM, color: r.cobertura_pmp_pct >= 80 ? VERDE : AMBAR }}>{r.cobertura_pmp_pct}% · {r.skus_con_pmp}/{r.skus_vendidos}</td>
                <td onClick={() => verMes(r, 'recepcion')} style={{ ...TDNUM, color: ROJO, cursor: 'pointer', textDecoration: 'underline dotted #C7D2FE' }} title="Clic: SKUs en BSALE sin recepción">
                  {fmt(r.unidades_producto_sin_recepcion)} u · {fmt(r.valor_sin_recepcion)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ fontSize: 11, color: SLATE, marginTop: 8, lineHeight: 1.5 }}>
          <b>Cómo leerlo.</b> PMP = (stock inicial × PMP anterior + entradas × costo landed) / unidades. Entradas: recepciones con costo de OC, importaciones a TC y factor landed del costeo propio.
          <b>Cobertura</b>: % del costo de ventas calculado con PMP real; el resto usa estándar porque el SKU no tiene entradas costeadas ni costo en el snapshot.
          <b>Sin recepción</b>: mercadería que existe en BSALE pero nunca pasó por Recepción en el ERP — hallazgo de control interno.
        </div>
      </Panel>
      <FuenteDrawer det={det} onClose={() => setDet(null)} />
    </div>
  )
}

function CierreEjercicio({ cu }) {
  const [chk, setChk] = useState([])
  const [sim, setSim] = useState(null)
  const [proc, setProc] = useState(false)
  const anio = new Date().getFullYear()
  const cargar = useCallback(async () => {
    const { data } = await supabase.from('v_cierre_ejercicio_checklist').select('*').order('orden')
    setChk(data ?? [])
  }, [])
  useEffect(() => { cargar() }, [cargar])

  async function simular() {
    setProc(true)
    const { data, error } = await supabase.rpc('fn_cierre_ejercicio', { p_anio: anio, p_usuario: cu?.id ?? 'ui', p_simular: true })
    setProc(false)
    if (error) { toast.error(error.message); return }
    setSim(data)
  }
  async function ejecutar() {
    if (!window.confirm(`Cerrar contablemente el ejercicio ${anio}?\n\nSe saldan todas las cuentas de resultado contra Resultado del ejercicio, y éste se traspasa a Resultados acumulados. Queda reversible mientras no se abra ${anio + 1}.`)) return
    setProc(true)
    const { data, error } = await supabase.rpc('fn_cierre_ejercicio', { p_anio: anio, p_usuario: cu?.id ?? 'ui', p_simular: false })
    setProc(false)
    if (error) { toast.error(error.message); return }
    toast.success(`Ejercicio ${anio} cerrado · resultado ${fmt(data.resultado_del_ejercicio)}`)
    cargar(); setSim(null)
  }
  async function abrirSiguiente() {
    if (!window.confirm(`Generar el asiento de apertura del ejercicio ${anio + 1} con los saldos de balance al 31-12-${anio}?`)) return
    setProc(true)
    const { data, error } = await supabase.rpc('fn_apertura_ejercicio', { p_anio: anio + 1, p_usuario: cu?.id ?? 'ui', p_simular: false })
    setProc(false)
    if (error) { toast.error(error.message); return }
    toast.success(`Apertura ${anio + 1} creada con ${data.cuentas} cuentas`)
    cargar()
  }

  const todoOk = chk.length > 0 && chk.every(c => c.ok)
  return (
    <Panel titulo={`Cierre del ejercicio ${anio}`} sub="Salda las cuentas de resultado contra patrimonio y habilita la apertura del año siguiente — el hito contable anual">
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
        <tbody>
          {chk.map(c => (
            <tr key={c.orden}>
              <td style={{ ...TD, width: 26, color: c.ok ? VERDE : ROJO, fontWeight: 700 }}>{c.ok ? '✓' : '·'}</td>
              <td style={{ ...TD, fontWeight: 600 }}>{c.requisito}</td>
              <td style={{ ...TD, color: c.ok ? VERDE : AMBAR, fontWeight: 600 }}>{c.estado}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button onClick={simular} disabled={proc} style={{ ...INPUT, cursor: 'pointer', fontWeight: 600, color: NAVY }}>Simular cierre</button>
        <button onClick={ejecutar} disabled={proc || !todoOk} style={{ ...INPUT, cursor: todoOk ? 'pointer' : 'not-allowed', fontWeight: 600, background: todoOk ? NAVY : '#F3F4F6', color: todoOk ? '#fff' : SLATE, border: 'none' }}>Ejecutar cierre {anio}</button>
        <button onClick={abrirSiguiente} disabled={proc} style={{ ...INPUT, cursor: 'pointer', fontWeight: 600, color: NAVY }}>Apertura {anio + 1}</button>
        {!todoOk && <span style={{ fontSize: 11.5, color: SLATE }}>Completá el checklist para habilitar el cierre. La simulación funciona igual y no escribe nada.</span>}
      </div>
      {sim && (
        <div style={{ marginTop: 12, background: FONDO, border: `1px solid ${BORDE}`, borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: NAVY, marginBottom: 6 }}>
            Simulación · {sim.cuentas_a_saldar} cuentas de resultado · Resultado del ejercicio {fmt(sim.resultado_del_ejercicio)}
          </div>
          <div style={{ maxHeight: 260, overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={TH}>Cuenta</th><th style={TH}>Nombre</th><th style={{ ...TH, textAlign: 'right' }}>Saldo a saldar</th></tr></thead>
              <tbody>
                {(sim.detalle ?? []).map(d => (
                  <tr key={d.cuenta}>
                    <td style={{ ...TD, fontFamily: 'ui-monospace, monospace', color: SLATE }}>{d.cuenta}</td>
                    <td style={TD}>{d.nombre}</td>
                    <td style={TDNUM}>{fmt(d.saldo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize: 11, color: SLATE, marginTop: 6 }}>
            Contrapartida: cuenta 2630102 Resultado del ejercicio, que luego se traspasa a 2630101 Resultados acumulados.
          </div>
        </div>
      )}
    </Panel>
  )
}

function CierrePeriodos({ cu }) {
  /* Cierre formal (Fase 3, 28-sep-2026): 10 controles, decisiones pendientes, foto versionada y reapertura con motivo.
     Las reglas viven en el servidor (v_cierre_checklist, fn_cerrar_periodo, fn_reabrir_periodo); esta pantalla solo las muestra. */
  const [periodos, setPeriodos] = useState([])
  const [bloqueos, setBloqueos] = useState([])
  const [fotos, setFotos] = useState([])
  const [cargando, setCargando] = useState(true)
  const [procesando, setProcesando] = useState(null)
  const [abierto, setAbierto] = useState(null)
  const [integridad, setIntegridad] = useState(null)
  const [generando, setGenerando] = useState(null)
  const veSocios = ROLES_VE_SOCIOS_CONT.includes(cu?.rol)

  // Integridad para el auditor: cadena de auditoría sellada + auxiliar de proveedores = mayor
  useEffect(() => {
    Promise.all([supabase.rpc('fn_auditoria_verificar'), supabase.from('v_ctrl_auxiliares').select('*')])
      .then(([c, a]) => setIntegridad({ cadena: c.data ?? null, aux: a.data ?? [] }))
  }, [])

  // Paquete del auditor: todo sale de la FOTO del cierre (no de datos vivos), salvo el auxiliar (estado actual)
  async function paqueteAuditor(per) {
    setGenerando(per)
    try {
      const traerTodo = async (q) => {
        const out = []
        for (let d = 0; d < 60000; d += 1000) {
          const { data, error } = await q().range(d, d + 999)
          if (error) throw error
          out.push(...(data ?? [])); if (!data || data.length < 1000) break
        }
        return out
      }
      const [y, m] = per.split('-').map(Number)
      const siguiente = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
      const [snap, plan, lineas, banco, partidas, cadena, diario, aud, aux] = await Promise.all([
        supabase.from('cont_cierre_snapshot').select('*').eq('periodo', per).order('version', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('plan_cuentas').select('codigo, nombre, tipo_eeff, naturaleza').limit(2000),
        supabase.from('eerr_lineas').select('codigo, nombre, orden').order('orden'),
        supabase.from('v_ctrl_banco_conciliacion').select('*').eq('periodo', per).maybeSingle(),
        supabase.from('cont_conciliacion_partidas').select('*').eq('periodo', per),
        supabase.rpc('fn_auditoria_verificar'),
        traerTodo(() => supabase.from('v_libro_diario_oficial').select('*').eq('periodo', per).order('tipo').order('folio_oficial').order('linea')),
        // Eventos ocurridos en el mes y eventos referidos al período (cierres, reaperturas, ajustes registrados después)
        traerTodo(() => supabase.from('cont_auditoria').select('seq, fecha, usuario, accion, objeto, objeto_id, nota, hash')
          .or(`objeto_id.ilike.*${per}*,and(fecha.gte.${per}-01,fecha.lt.${siguiente}-01)`).order('seq')),
        traerTodo(() => supabase.from('v_auxiliar_cxp').select('*').order('saldo', { ascending: false })),
      ])
      const f = snap.data
      if (!f) throw new Error('El período no tiene foto de cierre')
      const nomCta = Object.fromEntries((plan.data ?? []).map(c => [c.codigo, c]))
      const nomLin = Object.fromEntries((lineas.data ?? []).map(l => [l.codigo, l]))
      // Confidencialidad: sin rol de socio, la remuneración de socios se muestra dentro de administración
      const eerr = { ...(f.eerr ?? {}) }, saldos = { ...(f.saldos ?? {}) }
      if (!veSocios) {
        if (eerr.REM_SOCIOS) { eerr.REM_ADMIN = Number(eerr.REM_ADMIN ?? 0) + Number(eerr.REM_SOCIOS); delete eerr.REM_SOCIOS }
        if (saldos['5210102']) { saldos['5210101'] = Number(saldos['5210101'] ?? 0) + Number(saldos['5210102']); delete saldos['5210102'] }
      }
      const c = cadena.data ?? {}
      const resumen = [
        { Concepto: 'Período', Valor: per }, { Concepto: 'Versión de la foto', Valor: `v${f.version}` },
        { Concepto: 'Cerrado por', Valor: f.usuario }, { Concepto: 'Fecha de la foto', Valor: String(f.tomado_at).replace('T', ' ').slice(0, 19) },
        { Concepto: 'Cierre forzado', Valor: f.forzado ? `Sí · ${f.nota ?? ''}` : 'No' },
        { Concepto: 'Resultado del período', Valor: Math.round(Number(f.resultado ?? 0)) },
        { Concepto: 'Asientos del período', Valor: f.n_asientos }, { Concepto: 'Total debe del período', Valor: Math.round(Number(f.total_debe ?? 0)) },
        { Concepto: 'Huella de la foto (MD5)', Valor: f.huella },
        { Concepto: 'Cadena de auditoría', Valor: c.ok ? `Íntegra · ${c.registros} registros sellados` : `ALTERADA en el registro ${c.quiebre_en}: ${c.motivo}` },
        { Concepto: 'Huella final de la cadena (SHA-256)', Valor: c.huella_final ?? '' },
        { Concepto: 'Generado por', Valor: `${cu?.nombre ?? ''} · ${new Date().toLocaleString('es-CL')}` },
        {}, { Concepto: 'CHECKLIST DE CIERRE', Valor: '' },
        ...(f.checklist ?? []).map(k => ({ Concepto: k.nombre, Valor: `${k.ok ? 'Cumple' : 'No cumple'} · ${k.detalle}` })),
      ]
      const balance = Object.entries(saldos).map(([cta, sd]) => ({
        Cuenta: cta, Nombre: nomCta[cta]?.nombre ?? '', Tipo: nomCta[cta]?.tipo_eeff ?? '',
        Deudor: Number(sd) > 0 ? Math.round(Number(sd)) : 0, Acreedor: Number(sd) < 0 ? Math.round(-Number(sd)) : 0,
      })).sort((a, b) => a.Cuenta.localeCompare(b.Cuenta))
      balance.push({ Cuenta: 'TOTAL', Nombre: 'Sumas iguales', Tipo: '', Deudor: balance.reduce((s, r) => s + r.Deudor, 0), Acreedor: balance.reduce((s, r) => s + r.Acreedor, 0) })
      const eerrFilas = Object.entries(eerr).map(([cod, v]) => ({ orden: nomLin[cod]?.orden ?? 999, Línea: nomLin[cod]?.nombre ?? cod, Código: cod, Monto: Math.round(Number(v)) }))
        .sort((a, b) => a.orden - b.orden).map(({ orden, ...r }) => r)
      const wb = XLSX.utils.book_new()
      const hoja = (filas, nombre) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filas.length ? filas : [{ Nota: 'Sin registros' }]), nombre)
      hoja(resumen, 'Resumen')
      hoja(balance, 'Balance a fin de mes')
      hoja(eerrFilas, 'Estado de resultados')
      hoja(diario.map(r => ({ Comprobante: r.comprobante, Tipo: r.tipo, Fecha: r.fecha, Glosa: r.glosa_comprobante, Cuenta: r.cuenta, 'Nombre cuenta': r.cuenta_nombre, 'Glosa línea': r.glosa_linea, 'RUT tercero': r.tercero_rut, Tercero: r.tercero_nombre, Debe: Number(r.debe), Haber: Number(r.haber) })), 'Libro diario oficial')
      hoja([
        ...(banco.data ? [{ Concepto: 'Saldo libro Banco Santander', Monto: banco.data.saldo_libro }, { Concepto: 'Partidas conciliatorias', Monto: banco.data.partidas_conciliatorias ?? 0 }, { Concepto: 'Diferencia contra cartola', Monto: banco.data.diferencia_minima ?? '' }, { Concepto: 'Conciliado', Monto: banco.data.conciliado ? 'Sí' : 'No' }, { Concepto: 'Cartola hasta', Monto: banco.data.ultimo_dia }] : []),
        ...(partidas.data ?? []).map(x => ({ Concepto: `Partida: ${x.descripcion}`, Monto: Number(x.monto) })),
      ], 'Conciliación bancaria')
      hoja(aud.map(r => ({ Registro: r.seq, Fecha: String(r.fecha).replace('T', ' ').slice(0, 19), Usuario: r.usuario, Acción: r.accion, Objeto: r.objeto, 'Id objeto': r.objeto_id, Nota: r.nota, 'Huella SHA-256': r.hash })), 'Auditoría del período')
      hoja(aux.map(r => ({ RUT: r.rut, Proveedor: r.nombre, Facturado: Math.round(Number(r.devengado)), 'Pagado conciliado': Math.round(Number(r.pagado_conciliado)), 'Otros pagos y ajustes': Math.round(Number(r.pagado_directo)), 'Apertura 2025': Math.round(Number(r.apertura_2025)), Saldo: Math.round(Number(r.saldo)), Situación: r.situacion })), 'Auxiliar proveedores (hoy)')
      XLSX.writeFile(wb, `paquete_auditoria_${per}.xlsx`)
      toast.success(`Paquete de auditoría ${per} generado`)
    } catch (e) { toast.error('No se pudo generar el paquete: ' + e.message) } finally { setGenerando(null) }
  }

  const cargar = useCallback(async () => {
    const [p, b, f] = await Promise.all([
      supabase.from('v_cierre_checklist').select('*').order('periodo'),
      supabase.from('cont_cierre_bloqueos').select('*').is('resuelto_at', null).order('creado_at'),
      supabase.from('cont_cierre_snapshot').select('periodo, version, tomado_at, usuario, forzado, nota, resultado, huella').order('periodo').order('version'),
    ])
    if (p.error) toast.error('Error: ' + p.error.message)
    setPeriodos(p.data ?? []); setBloqueos(b.data ?? []); setFotos(f.data ?? []); setCargando(false)
  }, [])
  useEffect(() => { cargar() }, [cargar])

  async function cerrar(p, forzar = false) {
    let nota = null
    if (forzar) {
      nota = window.prompt(`Forzar el cierre de ${p.periodo} con ${p.fallas} control(es) pendiente(s).\nEscribe el motivo (mínimo 20 caracteres). Quedará en la foto y en la auditoría:`)
      if (!nota) return
      if (nota.trim().length < 20) { toast.error('El motivo debe tener al menos 20 caracteres'); return }
    } else if (!window.confirm(`Cerrar ${p.periodo}? Se guardará una foto de las cifras y el mes no aceptará asientos nuevos.`)) return
    setProcesando(p.periodo)
    try {
      const { data, error } = await supabase.rpc('fn_cerrar_periodo', { p_periodo: p.periodo, p_usuario: cu?.id ?? 'ui', p_forzar: forzar, p_nota: nota })
      if (error) throw error
      if (data?.cerrado) toast.success(`${p.periodo} cerrado · foto v${data.version}${data.forzado ? ' (forzado)' : ''}`)
      else toast.warning(`No se cerró: ${data?.motivo}`)
      cargar()
    } catch (e) { toast.error(e.message) } finally { setProcesando(null) }
  }

  async function reabrir(p) {
    const nota = window.prompt(`Motivo para reabrir ${p.periodo} (mínimo 20 caracteres). La foto anterior se conserva:`)
    if (!nota) return
    if (nota.trim().length < 20) { toast.error('El motivo debe tener al menos 20 caracteres'); return }
    setProcesando(p.periodo)
    try {
      const { data, error } = await supabase.rpc('fn_reabrir_periodo', { p_periodo: p.periodo, p_usuario: cu?.id ?? 'ui', p_nota: nota })
      if (error) throw error
      if (data?.reabierto) toast.success(`${p.periodo} reabierto`); else toast.warning(data?.motivo ?? 'No se reabrió')
      cargar()
    } catch (e) { toast.error(e.message) } finally { setProcesando(null) }
  }

  const Chk = ({ c }) => (
    <span title={`${c.nombre}: ${c.detalle}`} style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 3,
      background: c.ok ? VERDE : ROJO, cursor: 'help' }} />
  )
  const fotosDe = per => fotos.filter(f => f.periodo === per)

  return (
    <Panel titulo="Cierre de período" sub="11 controles por mes · mes terminado, en orden y sin borradores no se pueden forzar · al cerrar se guarda una foto firmada de EERR y saldos · reabrir exige motivo">
      {integridad && (
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12, padding: '8px 12px', marginBottom: 10, borderRadius: 8,
          border: `1px solid ${integridad.cadena?.ok ? '#B7E1C8' : '#FECDCA'}`, background: integridad.cadena?.ok ? '#F0FDF4' : '#FEF3F2' }}>
          <span style={{ color: integridad.cadena?.ok ? VERDE : ROJO, fontWeight: 700 }}>
            {integridad.cadena?.ok ? `Registro de auditoría íntegro: ${integridad.cadena.registros} registros sellados` : `Registro de auditoría alterado en el registro ${integridad.cadena?.quiebre_en}: ${integridad.cadena?.motivo}`}
          </span>
          {integridad.cadena?.huella_final && <span style={{ color: SLATE }} title="Huella SHA-256 del último registro; se envía por correo cada día como evidencia externa">Huella {integridad.cadena.huella_final.slice(0, 16)}…</span>}
          {integridad.aux.map(a => (
            <span key={a.cuenta} style={{ color: a.saldo_mayor === a.saldo_auxiliar && a.lineas_sin_tercero === 0 ? VERDE : ROJO, fontWeight: 600 }}>
              Auxiliar {a.nombre.toLowerCase()} {a.saldo_mayor === a.saldo_auxiliar && a.lineas_sin_tercero === 0 ? 'cuadra con el mayor' : 'NO cuadra con el mayor'} (${fmt(a.saldo_mayor)})
            </span>
          ))}
        </div>
      )}
      {bloqueos.length > 0 && (
        <div style={{ border: `1px solid ${AMBAR}`, background: '#FFF8EB', borderRadius: 8, padding: '8px 12px', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: AMBAR, textTransform: 'uppercase', letterSpacing: 0.4 }}>Decisiones pendientes que bloquean el cierre</div>
          {bloqueos.map(b => (
            <div key={b.id} style={{ fontSize: 12, color: INK, marginTop: 4 }}>
              <b>{b.titulo}</b> · {b.periodo_desde} a {b.periodo_hasta}{b.monto_riesgo ? ` · riesgo $${fmt(b.monto_riesgo)}` : ''}{b.responsable ? ` · responsable: ${b.responsable}` : ''}
              <div style={{ color: SLATE, fontSize: 11 }}>{b.descripcion}</div>
            </div>
          ))}
        </div>
      )}
      {cargando ? <Vacio texto="Cargando…" /> : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={TH}>Período</th><th style={TH}>Estado</th><th style={TH}>Controles</th>
            <th style={{ ...TH, textAlign: 'right' }}>Resultado</th><th style={TH}>Foto</th><th style={TH}>Acción</th>
          </tr></thead>
          <tbody>
            {periodos.map(p => {
              const checks = Array.isArray(p.checks) ? p.checks : []
              const fallan = checks.filter(c => !c.ok)
              const duras = fallan.some(c => ['mes_terminado', 'anterior', 'borradores'].includes(c.clave))
              const fs = fotosDe(p.periodo)
              return (
                <Fragment key={p.periodo}>
                  <tr onClick={() => setAbierto(abierto === p.periodo ? null : p.periodo)} style={{ cursor: 'pointer' }}>
                    <td style={{ ...TD, fontWeight: 700 }}>{p.periodo}</td>
                    <td style={{ ...TD, fontWeight: 600, color: p.estado === 'cerrado' ? VERDE : AMBAR }}>
                      {p.estado}{p.cerrado_at ? <span style={{ color: SLATE, fontSize: 10, fontWeight: 400 }}> · {String(p.cerrado_at).slice(0, 10)} · {p.cerrado_por}</span> : ''}
                    </td>
                    <td style={TD}>
                      {checks.map(c => <Chk key={c.clave} c={c} />)}
                      <span style={{ fontSize: 10, color: fallan.length ? ROJO : VERDE, marginLeft: 6, fontWeight: 600 }}>
                        {fallan.length ? `${fallan.length} pendiente${fallan.length > 1 ? 's' : ''} ▾` : 'listo'}
                      </span>
                    </td>
                    <td style={TDNUM}>{p.resultado_libro != null ? fmt(p.resultado_libro) : '—'}</td>
                    <td style={{ ...TD, fontSize: 11, color: SLATE }}>{p.version_foto ? `v${p.version_foto}` : '—'}</td>
                    <td style={TD} onClick={e => e.stopPropagation()}>
                      {p.estado === 'cerrado' ? (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button onClick={() => paqueteAuditor(p.periodo)} disabled={generando === p.periodo} title="Excel con balance, resultados, libro diario oficial, conciliación bancaria, auditoría y auxiliar"
                            style={{ ...INPUT, cursor: 'pointer', color: NAVY, fontWeight: 600 }}>{generando === p.periodo ? 'Generando…' : 'Paquete auditor'}</button>
                          <button onClick={() => reabrir(p)} disabled={procesando === p.periodo} style={{ ...INPUT, cursor: 'pointer', color: AMBAR, fontWeight: 600 }}>Reabrir</button>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button onClick={() => cerrar(p, false)} disabled={procesando === p.periodo || !p.listo_para_cerrar}
                            style={{ ...INPUT, cursor: p.listo_para_cerrar ? 'pointer' : 'not-allowed', color: p.listo_para_cerrar ? VERDE : SLATE, fontWeight: 600, opacity: p.listo_para_cerrar ? 1 : 0.5 }}>Cerrar</button>
                          {!p.listo_para_cerrar && !duras && (
                            <button onClick={() => cerrar(p, true)} disabled={procesando === p.periodo}
                              style={{ ...INPUT, cursor: 'pointer', color: ROJO, fontSize: 11 }} title="Cerrar con controles pendientes: exige motivo escrito">Forzar…</button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                  {abierto === p.periodo && (
                    <tr><td colSpan={6} style={{ ...TD, background: FONDO }}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '4px 16px' }}>
                        {checks.map(c => (
                          <div key={c.clave} style={{ fontSize: 11.5 }}>
                            <span style={{ color: c.ok ? VERDE : ROJO, fontWeight: 700 }}>{c.ok ? '✓' : '✗'}</span> {c.nombre}
                            {!c.ok && <span style={{ color: SLATE }}> — {c.detalle}</span>}
                          </div>
                        ))}
                      </div>
                      {fs.length > 0 && (
                        <div style={{ marginTop: 8, fontSize: 11, color: SLATE }}>
                          Fotos: {fs.map(f => `v${f.version} ${String(f.tomado_at).slice(0, 16).replace('T', ' ')} · ${f.usuario} · resultado $${fmt(f.resultado)}${f.forzado ? ' · FORZADO: ' + (f.nota ?? '') : ''} · huella ${String(f.huella).slice(0, 10)}`).join('  |  ')}
                        </div>
                      )}
                    </td></tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      )}
    </Panel>
  )
}

/* ─────────────────────────── PAGOS A SOCIOS ─────────────────────────────
   Registro de transferencias a socios (detectadas desde la cartola). Regla general: remuneración
   (EERR "Remuneraciones socios"). Excepciones: retiro (patrimonio), préstamo (cta. cte. socio),
   otra cuenta (p. ej. reembolso de gasto) o por revisar (no se contabiliza). Visible solo para socios/dirección.
   06-10-2026: el motor marca solo "paga su liquidación" / "paga su boleta de honorarios" cuando la transferencia
   (o la suma del mes) calza al peso con el líquido; esos pagos no son gasto (el gasto ya está en la liquidación o
   boleta). Lo que se guarda desde esta pantalla queda como clasificación manual y el motor no lo vuelve a tocar. */
const ROLES_VE_SOCIOS_CONT = ['admin', 'admin_sistema', 'dir_general', 'dir_negocios']
const CLASIF_SOCIOS = [
  { k: 'remuneracion', l: 'Remuneración', c: VERDE },
  { k: 'retiro', l: 'Retiro de socio', c: NAVY },
  { k: 'prestamo', l: 'Préstamo a socio', c: AMBAR },
  { k: 'otra', l: 'Otra cuenta', c: SLATE },
  { k: 'pago_liquidacion', l: 'Paga su liquidación (no es gasto)', c: SLATE },
  { k: 'pago_honorarios', l: 'Paga su boleta de honorarios (no es gasto)', c: SLATE },
  { k: 'revisar', l: 'Por revisar', c: ROJO },
]
function PagosSocios({ cu }) {
  const [filas, setFilas] = useState([])
  const [socios, setSocios] = useState([])
  const [cerrados, setCerrados] = useState(new Set())
  const [cuentas, setCuentas] = useState([])
  const [cargando, setCargando] = useState(true)
  const [edit, setEdit] = useState({})
  const [guardando, setGuardando] = useState(null)
  const [fSocio, setFSocio] = useState('')

  const cargar = useCallback(async () => {
    const [p, s, c, pc] = await Promise.all([
      supabase.from('cont_pagos_socios').select('*').order('fecha', { ascending: false }).limit(2000),
      supabase.from('cont_socios').select('*').order('nombre'),
      supabase.from('cont_periodos').select('periodo, estado').eq('estado', 'cerrado'),
      supabase.from('plan_cuentas').select('codigo, nombre').eq('acepta_movimientos', true).order('codigo'),
    ])
    if (p.error) toast.error('Error: ' + p.error.message)
    setFilas(p.data ?? []); setSocios(s.data ?? []); setCerrados(new Set((c.data ?? []).map(x => x.periodo)))
    setCuentas(pc.data ?? []); setCargando(false)
  }, [])
  useEffect(() => { cargar() }, [cargar])

  const nombreSocio = rut => socios.find(s => s.rut === rut)?.nombre ?? rut
  const vis = filas.filter(f => !fSocio || f.socio_rut === fSocio)
  const tot = k => vis.filter(f => f.clasificacion === k).reduce((a, f) => a + Number(f.monto), 0)

  async function guardar(f) {
    const e = edit[f.id]; if (!e) return
    if (e.clasificacion === 'otra' && !e.cuenta_destino) { toast.error('Indica la cuenta de destino'); return }
    setGuardando(f.id)
    try {
      const { data, error } = await supabase.from('cont_pagos_socios').update({
        clasificacion: e.clasificacion, cuenta_destino: e.clasificacion === 'otra' ? e.cuenta_destino : null,
        nota: e.nota ?? f.nota, clasificado_at: new Date().toISOString(),
        clasificado_por: cu?.id ?? cu?.email ?? 'usuario',  // marca manual: el motor de pagos a socios no la sobrescribe
      }).eq('id', f.id).select('id')
      if (error) throw error
      if (!data?.length) throw new Error('Sin permiso para modificar pagos a socios')
      const r = await supabase.rpc('fn_contabilizar_pagos_socios', { p_periodo: f.periodo })
      if (r.error) throw r.error
      toast.success(`Guardado y contabilizado ${f.periodo}`)
      setEdit(x => { const y = { ...x }; delete y[f.id]; return y }); cargar()
    } catch (err) { toast.error(err.message) } finally { setGuardando(null) }
  }

  if (!ROLES_VE_SOCIOS_CONT.includes(cu?.rol)) return <Vacio texto="Sección disponible solo para socios y dirección." />
  return (
    <Panel titulo="Pagos a socios" sub="Detectados desde la cartola · por defecto remuneración (EERR Remuneraciones socios) · marca las excepciones · meses cerrados requieren reabrir">
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
        <select value={fSocio} onChange={e => setFSocio(e.target.value)} style={INPUT}>
          <option value="">Todos los socios</option>
          {socios.map(s => <option key={s.rut} value={s.rut}>{s.nombre}</option>)}
        </select>
        {CLASIF_SOCIOS.map(c => (
          <span key={c.k} style={{ fontSize: 12, color: c.c, fontWeight: 600 }}>{c.l}: ${fmt(tot(c.k))}</span>
        ))}
      </div>
      {cargando ? <Vacio texto="Cargando…" /> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={TH}>Fecha</th><th style={TH}>Socio</th><th style={{ ...TH, textAlign: 'right' }}>Monto</th>
              <th style={TH}>Glosa banco</th><th style={TH}>Clasificación</th><th style={TH}>Nota</th><th style={TH}></th>
            </tr></thead>
            <tbody>
              {vis.map(f => {
                const e = edit[f.id] ?? {}
                const clasif = e.clasificacion ?? f.clasificacion
                const bloqueado = cerrados.has(f.periodo)
                const cambiado = !!edit[f.id]
                return (
                  <tr key={f.id} style={{ background: clasif === 'revisar' ? '#FEF3F2' : undefined }}>
                    <td style={TD}>{f.fecha}</td>
                    <td style={TD}>{nombreSocio(f.socio_rut)}</td>
                    <td style={TDNUM}>{fmt(f.monto)}</td>
                    <td style={{ ...TD, fontSize: 11, color: SLATE, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={f.glosa_banco}>{f.glosa_banco}</td>
                    <td style={TD}>
                      <select disabled={bloqueado} value={clasif} style={INPUT}
                        onChange={ev => setEdit(x => ({ ...x, [f.id]: { ...(x[f.id] ?? {}), clasificacion: ev.target.value } }))}>
                        {CLASIF_SOCIOS.map(c => <option key={c.k} value={c.k}>{c.l}</option>)}
                      </select>
                      {clasif === 'otra' && (
                        <select disabled={bloqueado} value={e.cuenta_destino ?? f.cuenta_destino ?? ''} style={{ ...INPUT, marginLeft: 4, maxWidth: 220 }}
                          onChange={ev => setEdit(x => ({ ...x, [f.id]: { ...(x[f.id] ?? {}), clasificacion: 'otra', cuenta_destino: ev.target.value } }))}>
                          <option value="">Cuenta…</option>
                          {cuentas.map(c => <option key={c.codigo} value={c.codigo}>{c.codigo} {c.nombre}</option>)}
                        </select>
                      )}
                    </td>
                    <td style={TD}>
                      <input disabled={bloqueado} defaultValue={f.nota ?? ''} placeholder="Motivo de la excepción" style={{ ...INPUT, width: 180 }}
                        onChange={ev => setEdit(x => ({ ...x, [f.id]: { ...(x[f.id] ?? { clasificacion: f.clasificacion }), nota: ev.target.value } }))} />
                    </td>
                    <td style={TD}>
                      {bloqueado ? <span style={{ fontSize: 10, color: SLATE }}>🔒 mes cerrado</span> : cambiado && (
                        <button onClick={() => guardar(f)} disabled={guardando === f.id} style={{ ...INPUT, cursor: 'pointer', color: VERDE, fontWeight: 600 }}>
                          {guardando === f.id ? 'Guardando…' : 'Guardar'}
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

/* ───────────────────────────── RESULTADO POR SUCURSAL ─────────────────────────────
   Dos vistas: comparar sucursales (un mes o acumulado del año) y mes a mes (una sucursal o la empresa).
   Cómo se compone: margen de la sucursal − sus gastos propios = contribución; luego se reparten el CD Maipú,
   la administración central y los gastos sin centro de costo. La suma de todas las sucursales = resultado del libro.
   Fuente: v_eerr_sucursal_prorrateado (+ v_eerr_sucursal_gastos para el desglose de gastos directos). */
const FILAS_SUC = [
  { k: 'ingresos', l: 'Ingresos (venta neta)', tipo: 'det', signo: 1 },
  { k: 'costo_ventas', l: 'Costo de ventas', tipo: 'det', signo: -1 },
  { k: 'margen_bruto', l: 'Margen bruto', tipo: 'sub' },
  { k: 'margen_pct', l: '% margen bruto', tipo: 'pct', num: 'margen_bruto' },
  { k: 'remuneraciones', l: 'Remuneraciones', tipo: 'det', signo: -1 },
  { k: 'mermas', l: 'Mermas', tipo: 'det', signo: -1 },
  { k: 'ajuste_inventario', l: 'Diferencias de inventario', tipo: 'det', signo: -1 },
  { k: 'gastos_directos', l: 'Gastos directos', tipo: 'det', signo: -1, expandible: true },
  { k: 'contribucion', l: 'Contribución de la sucursal', tipo: 'sub' },
  { k: 'contrib_pct', l: '% contribución sobre ingresos', tipo: 'pct', num: 'contribucion' },
  { k: 'prorrateo_cd', l: 'Prorrateo CD Maipú', tipo: 'det', signo: 1 },
  { k: 'prorrateo_casa_matriz', l: 'Prorrateo administración central', tipo: 'det', signo: 1 },
  { k: 'prorrateo_no_asignado', l: 'Gastos sin centro de costo (prorrateados)', tipo: 'det', signo: 1 },
  { k: 'traspaso', l: 'Traspasado a las tiendas', tipo: 'det', signo: 1 },
  { k: 'resultado_final', l: 'Resultado final', tipo: 'total' },
]
const CLAVES_SUMA = ['ingresos', 'costo_ventas', 'margen_bruto', 'remuneraciones', 'mermas', 'ajuste_inventario', 'gastos_directos', 'contribucion', 'prorrateo_cd', 'prorrateo_casa_matriz', 'prorrateo_no_asignado', 'resultado_final']
const MESES_SUC = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']

function sumarSuc(filas) {
  const o = Object.fromEntries(CLAVES_SUMA.map(k => [k, 0]))
  o.traspaso = 0
  filas.forEach(r => {
    CLAVES_SUMA.forEach(k => { o[k] += Number(r[k] ?? 0) })
    // CD, administración y web no retienen resultado: su contribución se traspasa completa a las tiendas
    if (r.clase !== 'tienda') o.traspaso += Number(r.resultado_final ?? 0) - Number(r.contribucion ?? 0)
  })
  return o
}
function valorSuc(f, o) {
  if (f.tipo === 'pct') { const p = o.ingresos >= 1000000 ? 100 * o[f.num] / o.ingresos : null; return p != null && Math.abs(p) <= 200 ? p : null }
  if (f.k === 'traspaso') return o.traspaso
  const v = Number(o[f.k] ?? 0)
  return f.tipo === 'det' ? v * f.signo : v
}

function ResultadoSucursal({ cu }) {
  const [anio] = useState(2026)
  const [filas, setFilas] = useState([])
  const [gastos, setGastos] = useState([])
  const [libro, setLibro] = useState({})
  const [cargando, setCargando] = useState(true)
  const [vista, setVista] = useState('comparar')        // comparar | mes_a_mes
  const [alcance, setAlcance] = useState('acum')         // mes | acum (vista comparar)
  const [mes, setMes] = useState(null)                   // índice 0-11
  const [ceco, setCeco] = useState('TOTAL')              // vista mes a mes
  const [abiertos, setAbiertos] = useState({})
  const [det, setDet] = useState(null)

  useEffect(() => {
    (async () => {
      const [p, g, q] = await Promise.all([
        supabase.from('v_eerr_sucursal_prorrateado').select('*').gte('periodo', `${anio}-01`).lte('periodo', `${anio}-12`).limit(2000),
        supabase.from('v_eerr_sucursal_gastos').select('periodo, ceco, linea, linea_nombre, monto, fuente').gte('periodo', `${anio}-01`).lte('periodo', `${anio}-12`).limit(5000),
        supabase.from('v_ctrl_eerr_cuadratura').select('periodo, resultado_libro'),
      ])
      if (p.error) toast.error('Error: ' + p.error.message)
      setFilas(p.data ?? []); setGastos(g.data ?? [])
      setLibro(Object.fromEntries((q.data ?? []).map(x => [x.periodo, Number(x.resultado_libro)])))
      const periodos = [...new Set((p.data ?? []).map(x => x.periodo))].sort()
      // Por defecto, el último mes con cierre de ventas completo (mes anterior al actual)
      const incomp = new Set((p.data ?? []).filter(r => r.clase === 'tienda' && Number(r.ingresos) > 0 && (Number(r.costo_ventas) === 0 || Number(r.remuneraciones) === 0)).map(r => r.periodo))
      const ultimo = periodos.filter(x => !incomp.has(x)).pop() ?? periodos.pop()
      setMes(ultimo ? Number(ultimo.slice(5, 7)) - 1 : 0)
      setCargando(false)
    })()
  }, [anio])

  const periodos = useMemo(() => [...new Set(filas.map(x => x.periodo))].sort(), [filas])
  const incompletos = useMemo(() => new Set(filas.filter(r => r.clase === 'tienda' && Number(r.ingresos) > 0 && (Number(r.costo_ventas) === 0 || Number(r.remuneraciones) === 0)).map(r => r.periodo)), [filas])
  // CD Maipú: si en algún mes figura como tienda (tuvo ventas) sus costos no se reparten ese mes
  const cdComoTienda = useMemo(() => [...new Set(filas.filter(r => r.ceco === 'suc-mp' && r.clase === 'tienda').map(r => r.periodo))].sort(), [filas])
  const nombres = useMemo(() => Object.fromEntries(filas.map(x => [x.ceco, x.ceco_nombre ?? x.ceco])), [filas])
  const clases = useMemo(() => Object.fromEntries(filas.map(x => [x.ceco, x.clase])), [filas])
  const per = i => `${anio}-${String(i + 1).padStart(2, '0')}`

  // Columnas según la vista
  const columnas = useMemo(() => {
    if (mes == null) return []
    if (vista === 'comparar') {
      const sel = alcance === 'mes' ? [per(mes)] : periodos.filter(p => p <= per(mes))
      const cecos = [...new Set(filas.filter(r => sel.includes(r.periodo)).map(r => r.ceco))]
      const ing = c => filas.filter(r => r.ceco === c && sel.includes(r.periodo)).reduce((s, r) => s + Number(r.ingresos ?? 0), 0)
      const orden = { tienda: 0, cd: 1, casa_matriz: 2 }
      cecos.sort((a, b) => (orden[clases[a]] ?? 3) - (orden[clases[b]] ?? 3) || ing(b) - ing(a))
      return [...cecos.map(c => ({ key: c, titulo: nombres[c] ?? c, cecos: [c], periodos: sel })), { key: 'TOTAL', titulo: 'Total empresa', cecos: null, periodos: sel, total: true }]
    }
    const cols = periodos.map(p => ({ key: p, titulo: MESES_SUC[Number(p.slice(5, 7)) - 1] + (incompletos.has(p) ? ' *' : ''), cecos: ceco === 'TOTAL' ? null : [ceco], periodos: [p] }))
    const completos = periodos.filter(p => !incompletos.has(p))
    return [...cols, { key: 'ACUM', titulo: `Acumulado ${anio}${completos.length < periodos.length ? ' (meses completos)' : ''}`, cecos: ceco === 'TOTAL' ? null : [ceco], periodos: completos, total: true }]
  }, [vista, alcance, mes, ceco, filas, periodos, nombres, clases, anio, incompletos]) // eslint-disable-line react-hooks/exhaustive-deps

  const datosCol = c => sumarSuc(filas.filter(r => c.periodos.includes(r.periodo) && (!c.cecos || c.cecos.includes(r.ceco))))
  const gastosCol = c => gastos.filter(g => c.periodos.includes(g.periodo) && (!c.cecos || c.cecos.includes(g.ceco)))
  const lineasGasto = useMemo(() => {
    const t = {}
    columnas.forEach(c => gastosCol(c).forEach(g => { t[g.linea_nombre] = (t[g.linea_nombre] ?? 0) + Number(g.monto) }))
    return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([l]) => l)
  }, [columnas, gastos]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cuadratura: suma de sucursales = resultado del libro (por cada período incluido)
  const cuadra = useMemo(() => {
    const sel = vista === 'comparar' ? (columnas[0]?.periodos ?? []) : (columnas.find(c => c.key === 'ACUM')?.periodos ?? periodos)
    const suc = sel.reduce((s, p) => s + filas.filter(r => r.periodo === p).reduce((a, r) => a + Number(r.resultado_final ?? 0), 0), 0)
    const lib = sel.reduce((s, p) => s + Number(libro[p] ?? 0), 0)
    return { suc, lib, ok: Math.abs(suc - lib) <= 5 }
  }, [vista, columnas, periodos, filas, libro])

  function fuente(f, c, lineaNombre) {
    const cecos = c.cecos, pers = c.periodos
    const titulo = `${lineaNombre ?? f.l} · ${c.titulo}${vista === 'comparar' && alcance === 'acum' ? ` · acumulado a ${MESES_SUC[mes].toLowerCase()}` : ''}`
    let q = null
    if (f.k === 'gastos_directos') {
      q = supabase.from('v_eerr_sucursal_gastos').select('periodo, ceco, linea_nombre, fuente, monto').in('periodo', pers)
      if (cecos) q = q.in('ceco', cecos)
      if (lineaNombre) q = q.eq('linea_nombre', lineaNombre)
      q = q.order('monto', { ascending: false })
    } else if (f.k === 'ingresos' || f.k === 'costo_ventas') {
      q = supabase.from('bsale_ventas_control').select('periodo, sucursal_id, venta_neta, costo_real, venta_sin_doc, costo_sin_doc, margen, docs, archivo').in('periodo', pers)
      if (cecos) q = q.in('sucursal_id', cecos)
    } else if (f.k === 'mermas' || f.k === 'ajuste_inventario') {
      const desde = `${pers[0]}-01`, ult = pers[pers.length - 1], [y, m] = ult.split('-').map(Number)
      const hasta = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
      q = supabase.from('v_merma_clasificada').select('id, fecha, sucursal_codigo, tipo_bsale, nota, total_unidades, costo_total, categoria, explicacion')
        .gte('fecha', desde).lt('fecha', hasta).in('categoria', f.k === 'mermas' ? ['merma_real'] : ['ajuste_conteo', 'por_clasificar']).order('costo_total', { ascending: false })  // mismas categorías que la vista por sucursal
      if (cecos) q = q.in('sucursal_codigo', cecos)
    } else {
      q = supabase.from('v_eerr_sucursal_prorrateado').select(`periodo, ceco_nombre, ${f.k === 'traspaso' ? 'contribucion' : f.k}`).in('periodo', pers).order('periodo')
      if (cecos) q = q.in('ceco', cecos)
    }
    abrirFuente(setDet, { titulo, sub: f.k === 'remuneraciones' ? 'Remuneraciones por centro de costo desde las liquidaciones de RRHH' : undefined, query: q })
  }

  function exportarMatriz() {
    const out = []
    FILAS_SUC.forEach(f => {
      const o = { Concepto: f.l }
      columnas.forEach(c => { const v = valorSuc(f, datosCol(c)); o[c.titulo] = v == null ? '' : f.tipo === 'pct' ? Math.round(v * 10) / 10 : Math.round(v) })
      out.push(o)
      if (f.k === 'gastos_directos') lineasGasto.forEach(l => {
        const s = { Concepto: `   ${l}` }
        columnas.forEach(c => { s[c.titulo] = -Math.round(gastosCol(c).filter(g => g.linea_nombre === l).reduce((a, g) => a + Number(g.monto), 0)) })
        out.push(s)
      })
    })
    exportar(out, `resultado_sucursal_${vista}_${anio}`, 'Resultado por sucursal')
  }

  if (cargando) return <Vacio texto="Cargando resultado por sucursal…" />
  const selPer = vista === 'comparar' ? (columnas[0]?.periodos ?? []) : periodos
  const incSel = selPer.filter(p => incompletos.has(p))
  const cdSel = selPer.filter(p => cdComoTienda.includes(p))
  const cecosSel = [...new Set(filas.map(r => r.ceco))]
  return (
    <Panel titulo="Resultado por sucursal"
      sub="Margen de cada sucursal menos sus gastos propios = contribución; después se reparten el CD Maipú, la administración central y los gastos sin centro de costo según la participación en la venta. Clic en una cifra para ver su fuente."
      acciones={
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {[['comparar', 'Comparar sucursales'], ['mes_a_mes', 'Mes a mes']].map(([k, l]) => (
            <button key={k} onClick={() => setVista(k)} style={{ ...INPUT, cursor: 'pointer', fontWeight: vista === k ? 700 : 500, color: vista === k ? '#fff' : NAVY, background: vista === k ? NAVY : '#fff' }}>{l}</button>
          ))}
          {vista === 'comparar' ? (<>
            <select value={alcance} onChange={e => setAlcance(e.target.value)} style={INPUT}>
              <option value="mes">Solo el mes</option><option value="acum">Acumulado del año</option>
            </select>
            <select value={mes ?? 0} onChange={e => setMes(Number(e.target.value))} style={INPUT}>
              {periodos.map(p => <option key={p} value={Number(p.slice(5, 7)) - 1}>{alcance === 'acum' ? `Enero a ${MESES_SUC[Number(p.slice(5, 7)) - 1].toLowerCase()}` : MESES_SUC[Number(p.slice(5, 7)) - 1]} {anio}</option>)}
            </select>
          </>) : (
            <select value={ceco} onChange={e => setCeco(e.target.value)} style={INPUT}>
              <option value="TOTAL">Empresa completa</option>
              {cecosSel.map(c => <option key={c} value={c}>{nombres[c]}</option>)}
            </select>
          )}
          <BtnExport onClick={exportarMatriz} />
        </div>
      }>
      {incSel.length > 0 && (
        <div style={{ fontSize: 12, color: AMBAR, background: '#FFFAEB', border: '1px solid #FEDF89', borderRadius: 8, padding: '6px 10px', marginBottom: 8 }}>
          <b>{incSel.map(p => MESES_SUC[Number(p.slice(5, 7)) - 1]).join(', ')} {incSel.length > 1 ? 'están incompletos' : 'está incompleto'}:</b> aún no tiene costo de ventas o remuneraciones contabilizados, así que su resultado no es comparable. Se completa al generar esos asientos en el cierre del mes.
        </div>
      )}
      {cdSel.length > 0 && (
        <div style={{ fontSize: 12, color: SLATE, background: FONDO, border: `1px solid ${BORDE}`, borderRadius: 8, padding: '6px 10px', marginBottom: 8 }}>
          En {cdSel.map(p => MESES_SUC[Number(p.slice(5, 7)) - 1].toLowerCase()).join(', ')} el CD Maipú tuvo ventas y figura como tienda: sus costos quedan en su propia columna y no se reparten a las tiendas. Desde agosto se trata como centro de distribución y sus costos se reparten. Ten en cuenta este cambio al comparar meses.
        </div>
      )}
      <div style={{ overflowX: 'auto', maxHeight: '70vh' }}>
        <table style={{ borderCollapse: 'collapse', minWidth: '100%' }}>
          <thead><tr>
            <th style={{ ...TH, position: 'sticky', left: 0, zIndex: 3, minWidth: 250 }}>Concepto</th>
            {columnas.map(c => <th key={c.key} style={{ ...TH, textAlign: 'right', background: c.total ? '#EEF1F7' : FONDO, color: c.total ? NAVY : SLATE }}>
              {c.titulo}{vista === 'comparar' && !c.total && clases[c.key] !== 'tienda' ? <div style={{ fontWeight: 400, fontSize: 9, textTransform: 'none' }}>se reparte a tiendas</div> : null}
            </th>)}
          </tr></thead>
          <tbody>
            {FILAS_SUC.map(f => {
              const sub = f.tipo === 'sub' || f.tipo === 'total'
              const pct = f.tipo === 'pct'
              const bg = f.tipo === 'total' ? '#EEF1F7' : sub ? FONDO : '#fff'
              return (
                <Fragment key={f.k}>
                  <tr style={{ background: bg }}>
                    <td style={{ ...TD, position: 'sticky', left: 0, background: bg, fontWeight: sub ? 700 : 400, color: sub ? NAVY : pct ? SLATE : INK, paddingLeft: sub ? 8 : 16, cursor: f.expandible ? 'pointer' : undefined }}
                      onClick={f.expandible ? () => setAbiertos(a => ({ ...a, [f.k]: !a[f.k] })) : undefined}>
                      {f.expandible ? (abiertos[f.k] ? '▾ ' : '▸ ') : ''}{f.l}
                    </td>
                    {columnas.map(c => {
                      const v = valorSuc(f, datosCol(c))
                      const clickable = !pct && v != null && Math.round(v) !== 0 && f.k !== 'resultado_final' && f.k !== 'margen_bruto' && f.k !== 'contribucion'
                      return (
                        <td key={c.key} onClick={clickable ? () => fuente(f, c) : undefined}
                          style={{ ...TDNUM, fontWeight: sub || c.total ? 700 : 400, cursor: clickable ? 'pointer' : undefined, color: pct ? SLATE : v < 0 ? ROJO : sub && v > 0 ? VERDE : INK, background: c.total ? (f.tipo === 'total' ? '#E3E8F3' : '#F4F6FB') : undefined }}>
                          {v == null ? '–' : pct ? `${v.toFixed(1)} %` : Math.round(v) === 0 ? '–' : fmt(v)}
                        </td>
                      )
                    })}
                  </tr>
                  {f.expandible && abiertos[f.k] && lineasGasto.map(l => (
                    <tr key={`${f.k}-${l}`}>
                      <td style={{ ...TD, position: 'sticky', left: 0, background: '#fff', paddingLeft: 32, fontSize: 11.5, color: SLATE }}>{l}</td>
                      {columnas.map(c => {
                        const v = -gastosCol(c).filter(g => g.linea_nombre === l).reduce((a, g) => a + Number(g.monto), 0)
                        return <td key={c.key} onClick={Math.round(v) ? () => fuente(f, c, l) : undefined}
                          style={{ ...TDNUM, fontSize: 11.5, color: Math.round(v) ? ROJO : SLATE, cursor: Math.round(v) ? 'pointer' : undefined, background: c.total ? '#F4F6FB' : undefined }}>{Math.round(v) ? fmt(v) : '–'}</td>
                      })}
                    </tr>
                  ))}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <div style={{ marginTop: 10, fontSize: 12, color: cuadra.ok ? VERDE : ROJO, fontWeight: 600 }}>
        {cuadra.ok ? 'Cuadra con el libro mayor: ' : 'NO cuadra con el libro mayor: '}
        suma de sucursales {fmt(cuadra.suc)} · resultado del libro {fmt(cuadra.lib)}
        <span style={{ color: SLATE, fontWeight: 400 }}> — Ingresos y costo salen del reporte de márgenes de BSALE por sucursal; remuneraciones de las liquidaciones por centro de costo; gastos directos de las facturas y pagos con centro de costo.</span>
      </div>
      <FuenteDrawer det={det} onClose={() => setDet(null)} />
    </Panel>
  )
}


/* ─────────────────────────────── SHELL ────────────────────────────────── */
export function FinContabilidad({ cu, sub, onSub, embebido }) {
  const [tab, setTab] = useState(() => {
    try { const g = localStorage.getItem('fin_cont_goto'); if (g) { localStorage.removeItem('fin_cont_goto'); return g } } catch (e) { }
    return sub || 'indicadores'
  })
  // Menú superior: el shell indica la pestaña (sub) y recibe los cambios internos para la ruta de navegación
  const primeraSub = useRef(true)
  useEffect(() => { if (primeraSub.current) { primeraSub.current = false; return } if (sub && sub !== tab) setTab(sub) }, [sub]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onSub?.(tab) }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps
  const GRUPOS = [
    { g: 'Estados', tabs: [
      { k: 'indicadores', l: 'Indicadores' },
      { k: 'balance', l: 'Balance de comprobación' },
      { k: 'control', l: 'Control vs BSALE' },
      { k: 'eerrdev', l: 'EERR y EBITDA' },
      { k: 'kardex', l: 'Kardex PMP' },
    ]},
    { g: 'Libros', tabs: [
      { k: 'diario', l: 'Diario' },
      { k: 'mayor', l: 'Mayor' },
      { k: 'compras', l: 'Compras' },
      { k: 'ventas', l: 'Ventas' },
    ]},
    { g: 'Operación', tabs: [
      { k: 'comprobantes', l: 'Comprobantes' },
      { k: 'porclasificar', l: 'Por clasificar' },
      ...(ROLES_VE_SOCIOS_CONT.includes(cu?.rol) ? [{ k: 'socios', l: 'Pagos a socios' }] : []),
      { k: 'cxp', l: 'Cuentas por pagar' },
      { k: 'tributario', l: 'Tributario' },
    ]},
    { g: 'Gobierno', tabs: [
      { k: 'cierre', l: 'Control y cierre' },
      { k: 'centro_control', l: 'Centro de control' },
      { k: 'kpis_auditoria', l: 'KPIs y auditoría' },
      { k: 'plan', l: 'Plan de cuentas' },
      { k: 'ejercicio', l: 'Cierre de ejercicio' },
      { k: 'kpis', l: 'KPIs del cargo' },
      { k: 'auditoria', l: 'Auditoría' },
      { k: 'glosario', l: 'Glosario' },
    ]},
  ]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {!embebido && <div style={{ display: 'flex', gap: 0, borderBottom: `1px solid ${BORDE}`, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        {GRUPOS.map((gr, gi) => (
          <div key={gr.g} style={{ display: 'flex', flexDirection: 'column', marginRight: gi < GRUPOS.length - 1 ? 18 : 0 }}>
            <span style={{ fontSize: 9, fontWeight: 700, color: '#9CA3AF', textTransform: 'uppercase', letterSpacing: 0.8, paddingLeft: 14, marginBottom: 2 }}>{gr.g}</span>
            <div style={{ display: 'flex', gap: 2 }}>
              {gr.tabs.map(t => (
                <button key={t.k} onClick={() => setTab(t.k)} style={{
                  padding: '7px 14px', border: 'none', background: 'transparent', cursor: 'pointer',
                  fontSize: 12, fontWeight: tab === t.k ? 700 : 500, color: tab === t.k ? NAVY : SLATE,
                  borderBottom: `2px solid ${tab === t.k ? NAVY : 'transparent'}`, marginBottom: -1, whiteSpace: 'nowrap',
                }}>{t.l}</button>
              ))}
            </div>
          </div>
        ))}
      </div>}
      {tab === 'indicadores' && <Indicadores />}
      {tab === 'balance' && <BalanceComprobacion />}
      {tab === 'eerrdev' && <EerrDevengo cu={cu} key="eerr_formal" />}
      {tab === 'eerr_sucursal' && <ResultadoSucursal cu={cu} />}
      {tab === 'flujo_nic7' && <EerrDevengo cu={cu} vistaInicial="flujo" key="flujo_nic7" />}
      {tab === 'cxp' && <CuentasPorPagar />}
      {tab === 'diario' && <LibroDiario />}
      {tab === 'mayor' && <LibroMayor />}
      {tab === 'banco' && <LibroBancoDetalle />}
      {tab === 'compras' && <LibroCompras />}
      {tab === 'ventas' && <LibroVentas />}
      {tab === 'centro_control' && <CentroControlTab />}
      {tab === 'kpis_auditoria' && <FinKpisAuditoria />}
      {tab === 'plan' && <PlanCuentas />}
      {tab === 'comprobantes' && <Comprobantes cu={cu} />}
      {tab === 'porclasificar' && <PorClasificar cu={cu} />}
      {tab === 'socios' && <PagosSocios cu={cu} />}
      {tab === 'tributario' && <Tributario />}
      {tab === 'cierre' && <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}><ControlesIntegridad /><CuadraturaMotores /><CierrePeriodos cu={cu} /><ControlContable /></div>}
      {tab === 'glosario' && <Glosario />}
      {tab === 'control' && <ControlVentasTab />}
      {tab === 'kardex' && <KardexPmp />}
      {tab === 'ejercicio' && <CierreEjercicio cu={cu} />}
      {tab === 'kpis' && <FinKpisCargo cu={cu} />}
      {tab === 'auditoria' && <Auditoria />}
    </div>
  )
}

export default FinContabilidad
