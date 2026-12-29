// ═══════════════════════════════════════════════════════════════════
// InvConciliacion.jsx — Etapa Conciliación: revisar, resolver y cerrar
// Outlet de Puertas · Módulo Logística
//
// Pedido de la Dirección de Operaciones (22-12-2026): lista de lo que falta para cerrar
// (C2), quién puede cerrar (C6), autorización solo en casos graves (C4 y C5),
// costos de lo encontrado (B4), detalle con filtros y orden (D5) y cruces que se
// confirman o descartan antes de cerrar (D8).
// Las reglas están en invReglas, invCostos e invCruces, con pruebas.
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { enLotes } from './invTomaNativa.js'
import { InvResumenCategorias, InvExcepciones } from './InvPlanillas.jsx'
import { guardarToma, completarCostos, guardarCostoManual } from './invDatos.js'
import {
  leerToma, categoriaDe, costoDe, diferenciaDe, conDiferencia, fueraDeTolerancia, reconteosPendientes, diferenciasSinRecontar,
  esReconteoPendiente, lineasSinFinal, leerCantidad, tolerancias, formaPlanilla, FORMA_FINAL,
} from './invPlanillas.js'
import { origenCosto } from './invExportar.js'
import { lineasPorCostear, lineasSinCosto } from './invCostos.js'
import { evaluarCierreConteo, permisosPersona, autorizacionVigente } from './invReglas.js'
import { avisar } from './invAvisos.js'
import { detectarCruces, detectarDuplicados, claveCruce } from './invCruces.js'
import { C, S, Boton, plur, Aviso, fN, fP, fPs, fU, fHora, norm, useAngosto } from './invUi.jsx'

const difPesos = d => (diferenciaDe(d) || 0) * costoDe(d)

// ═════════════════════════════════════════════════════════════════════
// Detalle por categoría: contraer, filtrar y ordenar (D5)
// ═════════════════════════════════════════════════════════════════════
const FILTROS = [
  ['dif', 'Con diferencia', conDiferencia], ['falta', 'Faltantes', d => (diferenciaDe(d) || 0) < 0], ['sobra', 'Sobrantes', d => (diferenciaDe(d) || 0) > 0],
  ['critica', 'Críticas', d => conDiferencia(d) && fueraDeTolerancia(d, d.stock_fisico)], ['reconteo', 'Falta recontar', esReconteoPendiente],
  ['costo', 'Sin costo', d => Number(d.stock_fisico) > 0 && !(costoDe(d) > 0)], ['sin', 'Sin cantidad', d => diferenciaDe(d) === null], ['todas', 'Todas', () => true],
]
export function InvDiferencias({ inv, detalles = [], puedeRecontar = false, onRecontar, catSel = null }) {
  const [filtro, setFiltro] = useState('dif')
  const [orden, setOrden] = useState('monto')
  const [busca, setBusca] = useState('')
  const [cerradas, setCerradas] = useState(() => new Set())
  const chico = useAngosto()
  const toma = leerToma(inv.toma)
  // Registrada como cantidad final hay un solo conteo: no se muestra como "A" (F1)
  const esFinal = cat => formaPlanilla(toma, cat) === FORMA_FINAL
  const pasa = FILTROS.find(f => f[0] === filtro)[2]
  const grupos = useMemo(() => {
    const n = norm(busca.trim()), g = new Map()
    for (const d of detalles) {
      if (!pasa(d) || (catSel && categoriaDe(d) !== catSel) || (n && !norm(d.producto).includes(n) && !norm(d.sku).includes(n))) continue
      const c = categoriaDe(d); if (!g.has(c)) g.set(c, []); g.get(c).push(d)
    }
    const peso = d => (orden === 'monto' ? Math.abs(difPesos(d)) : Math.abs(diferenciaDe(d) || 0))
    return [...g].map(([cat, ls]) => ({ cat, ls: ls.sort((a, b) => peso(b) - peso(a) || String(a.producto).localeCompare(String(b.producto), 'es', { numeric: true })),
      neto: ls.reduce((s, d) => s + difPesos(d), 0), uds: ls.reduce((s, d) => s + (diferenciaDe(d) || 0), 0), peso: ls.reduce((s, d) => s + peso(d), 0) })).sort((a, b) => b.peso - a.peso)
  }, [detalles, filtro, orden, busca, catSel]) // eslint-disable-line react-hooks/exhaustive-deps
  const total = grupos.reduce((s, g) => s + g.ls.length, 0)
  const alternar = cat => setCerradas(p => { const n = new Set(p); if (n.has(cat)) n.delete(cat); else n.add(cat); return n })
  const chip = d => {
    const dif = diferenciaDe(d)
    const [t, c] = toma.excepciones[d.id] ? ['No inventariado', C.morado] : esReconteoPendiente(d) ? ['Falta recontar', C.ambar] : dif === null ? ['Sin cantidad', C.gris] : dif === 0 ? [d.reconteo_completado ? 'Corregido' : 'Cuadra', C.verde] : dif < 0 ? ['Faltante', C.rojo] : ['Sobrante', C.azul]
    return <span style={S.chip(c)}>{t}</span>
  }
  const Recontar = ({ d }) => (!puedeRecontar || !conDiferencia(d) || toma.excepciones[d.id] ? null
    : d.reconteo_completado ? <span style={S.chip(C.verde)}>Recontada</span>
    : !d.requiere_reconteo ? <Boton chico color={C.ambar} onClick={() => onRecontar([d], true)}>Recontar</Boton>
    : d.reconteo_solicitado_por && !fueraDeTolerancia(d, d.stock_fisico) && !toma.movimientos?.[d.id] ? <Boton chico lleno={false} color={C.slate} onClick={() => onRecontar([d], false)} title={`Lo pidió ${d.reconteo_solicitado_por}`}>Quitar</Boton> : null)
  return (
    <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '12px 14px', borderBottom: `1px solid ${C.line}` }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
          <strong style={{ fontSize: 14, color: C.navy, flex: 1, minWidth: 160 }}>Detalle del conteo · {plur(total, 'producto', 'productos')}</strong>
          <input style={{ ...S.input, width: chico ? '100%' : 220 }} placeholder="Buscar SKU o producto" value={busca} onChange={e => setBusca(e.target.value)} />
          <select style={{ ...S.input, cursor: 'pointer' }} value={orden} onChange={e => setOrden(e.target.value)} aria-label="Ordenar por">
            <option value="monto">Mayor diferencia en $</option><option value="uds">Mayor diferencia en unidades</option>
          </select>
          {grupos.length > 1 && <Boton chico lleno={false} color={C.slate} onClick={() => setCerradas(cerradas.size ? new Set() : new Set(grupos.map(g => g.cat)))}>{cerradas.size ? 'Expandir todo' : 'Contraer todo'}</Boton>}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {FILTROS.map(([k, l, f]) => { const n = detalles.filter(f).length; if (!n && !['dif', 'todas'].includes(k)) return null
            return <button key={k} type="button" onClick={() => setFiltro(k)} style={{ fontFamily: 'inherit', border: `1.5px solid ${filtro === k ? C.navy : C.line}`, background: filtro === k ? C.navy : '#fff', color: filtro === k ? '#fff' : C.ink, borderRadius: 20, padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>{l} ({fN(n)})</button> })}
        </div>
      </div>
      {total === 0 && <div style={{ padding: 18, textAlign: 'center', fontSize: 13, color: filtro === 'dif' ? C.verde : C.slate, fontWeight: 600 }}>{filtro === 'dif' && !busca ? 'Todo lo contado cuadra con la foto.' : 'Sin productos con ese filtro.'}</div>}
      {grupos.map(g => (
        <div key={g.cat}>
          <button type="button" onClick={() => alternar(g.cat)} aria-expanded={!cerradas.has(g.cat)} style={{ width: '100%', display: 'flex', gap: 10, alignItems: 'center', border: 'none', borderBottom: `1px solid ${C.line}`, background: C.suave, padding: '9px 14px', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
            <span style={{ color: C.slate }}>{cerradas.has(g.cat) ? '▸' : '▾'}</span>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: C.navy, flex: 1 }}>{g.cat} · {fN(g.ls.length)}</span>
            <span style={{ fontSize: 12, fontWeight: 700, color: g.neto < 0 ? C.rojo : g.neto > 0 ? C.azul : C.slate }}>{fU(g.uds)} u · {fPs(g.neto)}</span>
          </button>
          {!cerradas.has(g.cat) && (chico ? g.ls.map(d => (
            <div key={d.id} style={{ padding: '10px 14px', borderBottom: `1px solid ${C.suave}` }}>
              <div style={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.35 }}>{d.producto}</div>
              <div style={{ fontSize: 11, color: C.slate, marginBottom: 6 }}>{d.sku}</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5 }}>
                {chip(d)}<span>Foto {fN(d.stock_sistema)} → final <strong>{diferenciaDe(d) === null ? '—' : fN(d.stock_fisico)}</strong></span>
                <strong style={{ color: (diferenciaDe(d) || 0) < 0 ? C.rojo : C.azul }}>{diferenciaDe(d) === null ? '' : `${fU(diferenciaDe(d))} · ${fPs(difPesos(d))}`}</strong><Recontar d={d} />
              </div>
            </div>
          )) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>{['Producto', 'Foto', ...(esFinal(g.cat) ? ['Conteo'] : ['A', 'B']), 'Reconteo', 'Final', 'Dif.', 'Dif. $', 'Estado', ''].map((h, i, t) => <th key={i} style={{ ...S.th, textAlign: i > 0 && i < t.length - 2 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
                <tbody>{g.ls.map(d => { const dif = diferenciaDe(d), critica = dif && fueraDeTolerancia(d, d.stock_fisico), mov = toma.movimientos?.[d.id], c = !dif ? C.ink : dif < 0 ? C.rojo : C.azul
                  const nd = { ...S.td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
                  return (
                    <tr key={d.id} style={{ background: critica ? '#FFF6F5' : '#fff' }}>
                      <td style={S.td}><div style={{ fontWeight: 600, lineHeight: 1.35 }}>{d.hallazgo_inesperado ? '(+) ' : ''}{d.producto}</div>
                        <div style={{ fontSize: 10.5, color: C.slate }}>{d.sku} · clase {d.cat_abcd || 'D'}{critica ? <strong style={{ color: C.rojo }}> · crítica</strong> : ''}{d.cruce_confirmado_con ? <strong style={{ color: C.morado }}> · cruce con {d.cruce_confirmado_con}</strong> : ''}</div>
                        {mov && <div style={{ fontSize: 11, color: C.ambar, fontWeight: 600 }}>Se movió durante el conteo: la foto decía {fN(mov.foto)} y BSALE {fN(mov.actual)}</div>}</td>
                      <td style={nd}>{fN(d.stock_sistema)}</td><td style={nd}>{d.contador1_cantidad ?? '—'}</td>{!esFinal(g.cat) && <td style={nd}>{d.contador2_cantidad ?? '—'}</td>}
                      <td style={nd}>{d.reconteo_completado ? fN(d.reconteo_cantidad ?? d.stock_fisico) : '—'}</td><td style={{ ...nd, fontWeight: 700 }}>{dif === null ? '—' : fN(d.stock_fisico)}</td>
                      <td style={{ ...nd, fontWeight: 800, color: c }}>{dif === null ? '—' : fU(dif)}</td><td style={{ ...nd, fontWeight: 700, color: c }}>{dif === null ? '—' : costoDe(d) > 0 || dif === 0 ? fPs(difPesos(d)) : 'sin costo'}</td>
                      <td style={S.td}>{chip(d)}</td><td style={{ ...S.td, textAlign: 'right' }}><Recontar d={d} /></td>
                    </tr>) })}</tbody>
              </table>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Costo de los productos encontrados (B4)
// ═════════════════════════════════════════════════════════════════════
export function InvCostos({ inv, detalles = [], setDetalles, cu, onToma, puedeOp = false }) {
  const [edita, setEdita] = useState(null)       // {id, costo, motivo}
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const toma = leerToma(inv.toma)
  const ls = lineasPorCostear(detalles, toma)
  const sin = ls.filter(d => !(costoDe(d) > 0))
  const buscar = async () => {
    setOcupado(true); setMsg('⏳ Buscando costos...')
    try { const r = await completarCostos(inv, detalles); onToma(r.toma); setDetalles(r.lineas); setMsg(r.sinCosto ? `⚠️ ${plur(r.sinCosto, 'producto sigue', 'productos siguen')} sin costo: ponlo a mano.` : '✅ Costos completos.') }
    catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }
  useEffect(() => { if (puedeOp && ls.some(d => !toma.costosLinea?.[d.id])) buscar() }, [inv.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!ls.length) return null
  const guardar = async d => {
    setOcupado(true)
    try { const r = await guardarCostoManual(inv, d, leerCantidad(edita.costo), edita.motivo, cu.nombre); onToma(r.toma); setDetalles(p => p.map(x => (x.id === d.id ? r.linea : x))); setEdita(null); setMsg('✅ Costo guardado.') }
    catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }
  return (
    <div style={{ ...S.card, borderColor: sin.length ? C.rojo + '60' : C.line, padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '12px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px' }}>
          <strong style={{ fontSize: 14, color: sin.length ? C.rojo : C.navy }}>{sin.length ? `${plur(sin.length, 'producto sin costo', 'productos sin costo')}` : `Costo de ${plur(ls.length, 'producto encontrado', 'productos encontrados')}`}</strong>
          <div style={{ fontSize: 12, color: C.slate, lineHeight: 1.5, marginTop: 2 }}>Estaban en 0 en la foto, así que el reporte no trae su costo. Se toma el promedio de BSALE en la empresa y, si no hay, la última compra. Puedes corregirlo con motivo.</div>
        </div>
        {puedeOp && sin.length > 0 && <Boton chico lleno={false} color={C.azul} dis={ocupado} onClick={buscar}>Buscar costos otra vez</Boton>}
      </div>
      <Aviso style={{ margin: '0 14px 10px' }}>{msg}</Aviso>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Producto', 'Unidades', 'Costo', 'Total', 'Origen', ''].map((h, i) => <th key={i} style={{ ...S.th, textAlign: i > 0 && i < 4 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
          <tbody>{[...sin, ...ls.filter(d => costoDe(d) > 0)].map(d => (
            <tr key={d.id}>
              <td style={S.td}><div style={{ fontWeight: 600 }}>{d.producto}</div><div style={{ fontSize: 10.5, color: C.slate }}>{d.sku}</div></td>
              <td style={{ ...S.td, textAlign: 'right' }}>{fN(d.stock_fisico)}</td>
              {edita?.id === d.id ? (
                <td style={S.td} colSpan={4}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input autoFocus style={{ ...S.input, width: 120 }} inputMode="decimal" placeholder="Costo neto" value={edita.costo} onChange={e => setEdita({ ...edita, costo: e.target.value.replace(/[^0-9.,]/g, '') })} />
                    <input style={{ ...S.input, flex: '1 1 200px' }} placeholder="De dónde sale (factura, tarjeta de existencia...)" value={edita.motivo} onChange={e => setEdita({ ...edita, motivo: e.target.value })} />
                    <Boton chico color={C.verde} dis={ocupado} onClick={() => guardar(d)}>Guardar</Boton><Boton chico lleno={false} color={C.slate} onClick={() => setEdita(null)}>Cancelar</Boton>
                  </div>
                </td>
              ) : (<>
                <td style={{ ...S.td, textAlign: 'right', fontWeight: 700, color: costoDe(d) > 0 ? C.ink : C.rojo }}>{costoDe(d) > 0 ? fP(costoDe(d)) : 'Falta'}</td>
                <td style={{ ...S.td, textAlign: 'right' }}>{costoDe(d) > 0 ? fP(costoDe(d) * (Number(d.stock_fisico) || 0)) : '—'}</td>
                <td style={{ ...S.td, fontSize: 12, color: C.slate }}>{origenCosto(d, toma)}</td>
                <td style={{ ...S.td, textAlign: 'right' }}>{puedeOp && <Boton chico lleno={!(costoDe(d) > 0)} color={costoDe(d) > 0 ? C.slate : C.rojo} onClick={() => setEdita({ id: d.id, costo: '', motivo: '' })}>{costoDe(d) > 0 ? 'Corregir' : 'Poner costo'}</Boton>}</td>
              </>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Cruces de código y duplicados (D8)
// ═════════════════════════════════════════════════════════════════════
function InvCruces({ inv, detalles, setDetalles, cu, onToma, puedeOp, pares }) {
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [inactivos, setInactivos] = useState(null)
  useEffect(() => { let v = true; traerTodas(() => supabase.from('inv_sku_meta').select('sku').eq('activo', false), ['sku']).then(d => { if (v) setInactivos(new Set(d.map(x => String(x.sku || '').trim().toUpperCase()))) }).catch(() => {}); return () => { v = false } }, [])
  const dups = useMemo(() => detectarDuplicados(detalles.filter(d => (Number(d.stock_sistema) || 0) > 0 || (Number(d.stock_fisico) || 0) > 0), inactivos), [detalles, inactivos])
  const confirmados = detalles.filter(d => d.cruce_confirmado_con && (diferenciaDe(d) || 0) < 0)
  const confirmar = async p => {
    setOcupado(true)
    try {
      const { error } = await supabase.from('log_inv_cruces_confirmados').insert({ inventario_id: inv.id, sku_faltante: p.falta.sku, sku_sobrante: p.sobra.sku, cantidad_cruzada: p.unidades, confirmado_por: cu.nombre })
      if (error) throw new Error(error.message)
      const lados = [[p.falta, p.sobra.sku], [p.sobra, p.falta.sku]]
      const rs = await Promise.all(lados.map(([d, con]) => supabase.from('log_inv_detalles').update({ cruce_confirmado_con: con }).eq('id', d.id)))
      if (rs.some(r => r.error)) throw new Error('El cruce no quedó en las líneas. Reintenta.')
      const m = new Map(lados.map(([d, con]) => [d.id, con]))
      setDetalles(prev => prev.map(d => (m.has(d.id) ? { ...d, cruce_confirmado_con: m.get(d.id) } : d))); setMsg('')
    } catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }
  const descartar = async p => {
    setOcupado(true)
    try { onToma(await guardarToma(inv.id, t => { t.crucesDescartados = { ...(t.crucesDescartados || {}), [p.clave]: { por: cu.nombre, at: new Date().toISOString() } } })); setMsg('') }
    catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }
  if (!pares.length && !confirmados.length && !dups.length) return null
  return (
    <div style={{ ...S.card, borderColor: pares.length ? C.morado + '60' : C.line }}>
      {(pares.length > 0 || confirmados.length > 0) && <strong style={{ fontSize: 14, color: C.morado }}>{pares.length ? `${plur(pares.length, 'posible cruce de código', 'posibles cruces de código')} por revisar` : `${plur(confirmados.length, 'cruce confirmado', 'cruces confirmados')}`}</strong>}
      {pares.length > 0 && <div style={{ fontSize: 12, color: C.slate, margin: '2px 0 8px', lineHeight: 1.5 }}>Falta en un código casi lo mismo que sobra en otro parecido. Si fue un error de código, confírmalo: no cuenta como pérdida, y en BSALE se ajustan los dos. Si no tienen relación, descártalo.</div>}
      {pares.map(p => (
        <div key={p.clave} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '9px 0', borderTop: `1px solid ${C.suave}` }}>
          <div style={{ flex: '1 1 300px', fontSize: 12.5, lineHeight: 1.55 }}>
            <div><strong style={{ color: C.rojo }}>{fU(diferenciaDe(p.falta))}</strong> {p.falta.producto} <span style={{ color: C.slate }}>{p.falta.sku}</span></div>
            <div><strong style={{ color: C.azul }}>{fU(diferenciaDe(p.sobra))}</strong> {p.sobra.producto} <span style={{ color: C.slate }}>{p.sobra.sku}</span></div>
          </div>
          {puedeOp && <div style={{ display: 'flex', gap: 6 }}><Boton chico color={C.morado} dis={ocupado} onClick={() => confirmar(p)}>Confirmar cruce</Boton><Boton chico lleno={false} color={C.slate} dis={ocupado} onClick={() => descartar(p)}>Descartar</Boton></div>}
        </div>
      ))}
      {dups.length > 0 && (
        <div style={{ marginTop: pares.length || confirmados.length ? 10 : 0, fontSize: 12.5, lineHeight: 1.6 }}>
          <strong style={{ color: C.ambar }}>{plur(dups.length, 'producto con más de un código', 'productos con más de un código')}.</strong> <span style={{ color: C.slate }}>Revisa que se haya contado cada uno en el suyo y pide unificarlos en BSALE.</span>
          {dups.slice(0, 8).map(g => <div key={g.lineas[0].sku}>{g.producto}: {g.lineas.map(l => `${l.sku} (${fN(l.stock)} u${l.inactivo ? ', inactivo' : ''})`).join(' · ')}</div>)}
        </div>
      )}
      <Aviso style={{ marginTop: 8 }}>{msg}</Aviso>
    </div>
  )
}

/** Cruces por resolver del documento: los que propone el ERP menos los confirmados y descartados. */
export const crucesPendientes = (detalles, toma) => detectarCruces(detalles, { resueltos: new Set(Object.keys(leerToma(toma).crucesDescartados || {})) })
export { claveCruce }

/**
 * Lo que falta para cerrar, en orden, y si la persona puede hacerlo.
 * Cada punto: {k, ok, l (título), d (detalle), ir (a qué bloque lleva)}.
 */
export function requisitosCierre({ inv, detalles, reglas, nombre }) {
  const toma = leerToma(inv.toma)
  const rec = reconteosPendientes(detalles, toma), sinFin = lineasSinFinal(detalles, inv).filter(d => !rec.some(r => r.id === d.id))
  const sinCosto = lineasSinCosto(detalles).filter(d => !toma.excepciones[d.id]), cruces = crucesPendientes(detalles, toma)
  const ev = evaluarCierreConteo(detalles, inv, reglas), yo = permisosPersona(inv, detalles, nombre)
  const aut = autorizacionVigente(toma.autorizacion, ev.metricas) ? toma.autorizacion : null, vencio = toma.autorizacion && !aut
  // l: título en la lista; n: cómo se dice después de «Para cerrar falta»
  const items = [
    { k: 'reconteo', ok: !rec.length, l: rec.length ? `Falta${rec.length === 1 ? '' : 'n'} ${plur(rec.length, 'reconteo', 'reconteos')} por digitar` : 'Reconteos digitados', n: `digitar ${plur(rec.length, 'reconteo', 'reconteos')}`, d: rec.slice(0, 6).map(d => d.producto).join(' · ') + (rec.length > 6 ? ' …' : ''), ir: 'reconteo' },
    { k: 'final', ok: !sinFin.length, l: sinFin.length ? `${plur(sinFin.length, 'producto sin cantidad final', 'productos sin cantidad final')}` : 'Todos los productos tienen cantidad final', n: `la cantidad final de ${plur(sinFin.length, 'producto', 'productos')}`, d: sinFin.slice(0, 6).map(d => d.producto).join(' · '), ir: 'reconteo' },
    { k: 'costo', ok: !sinCosto.length, l: sinCosto.length ? `${plur(sinCosto.length, 'producto iría', 'productos irían')} al ajuste sin costo` : 'Costos completos', n: `el costo de ${plur(sinCosto.length, 'producto', 'productos')}`, d: sinCosto.slice(0, 6).map(d => d.producto).join(' · '), ir: 'costos' },
    { k: 'cruces', ok: !cruces.length, l: cruces.length ? `${plur(cruces.length, 'cruce', 'cruces')} por confirmar o descartar` : 'Cruces revisados', n: `confirmar o descartar ${plur(cruces.length, 'cruce', 'cruces')}`, d: '', ir: 'cruces' },
    ...(ev.previa.requiere ? [{ k: 'previa', ok: !!aut, l: aut ? `Autorizado por ${aut.por}` : vencio ? 'Hay que autorizarlo de nuevo: las diferencias subieron' : 'Necesita autorización antes de cerrar', n: 'la autorización de un administrador', d: aut ? aut.comentario : ev.previa.razones.join(' · '), ir: 'previa' }] : []),
    { k: 'persona', ok: yo.puedeCerrar, l: yo.puedeCerrar ? 'Puedes cerrar: no contaste ni recontaste' : 'No puedes cerrar este inventario', n: 'que lo cierre alguien que no haya contado', d: yo.motivoCierre, ir: null },
  ]
  return { items, falta: items.filter(i => !i.ok), listo: items.every(i => i.ok), ev, yo, cruces, autorizado: !!aut }
}

// ═════════════════════════════════════════════════════════════════════
// Etapa completa
// ═════════════════════════════════════════════════════════════════════
export default function InvConciliacion({ inv, detalles, setDetalles, cu, sucs, puedeOp, esAdmin, reglas, onToma, onReconteo, onCerrar, cerrando = false }) {
  const [catSel, setCatSel] = useState(null)
  const [comentario, setComentario] = useState('')
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const abierto = inv.estado === 'CONCILIACION'
  const toma = leerToma(inv.toma)
  const req = useMemo(() => requisitosCierre({ inv, detalles, reglas, nombre: cu.nombre }), [inv, detalles, reglas, cu.nombre])
  const m = req.ev.metricas
  const recontables = diferenciasSinRecontar(detalles, toma)
  const tol = tolerancias()

  const marcarReconteo = async (ls, si) => {
    const at = new Date().toISOString()
    const cambios = si ? { requiere_reconteo: true, reconteo_solicitado_por: cu.nombre, reconteo_solicitado_at: at } : { requiere_reconteo: false, reconteo_solicitado_por: null, reconteo_solicitado_at: null }
    const rs = await enLotes(ls, d => supabase.from('log_inv_detalles').update(cambios).eq('id', d.id))
    const ok = new Set(ls.filter((d, i) => !rs[i]?.error).map(d => d.id))
    setDetalles(prev => prev.map(d => (ok.has(d.id) ? { ...d, ...cambios } : d)))
    setMsg(ok.size < ls.length ? `❌ ${plur(ls.length - ok.size, 'línea no se pudo marcar', 'líneas no se pudieron marcar')}. Reintenta.` : '')
  }
  const autorizar = async () => {
    setOcupado(true)
    const at = new Date().toISOString()
    try {
      const { error } = await supabase.from('log_inv_cabeceras').update({ autorizado_por: cu.nombre, autorizado_correo: cu.correo || null, autorizado_at: at }).eq('id', inv.id)
      if (error) throw new Error(error.message)
      onToma(await guardarToma(inv.id, t => { t.autorizacion = { por: cu.nombre, at, comentario: comentario.trim(), razones: req.ev.previa.razones, perdida: m.perdida, sobrante: m.sobrante } })); setComentario(''); setMsg('✅ Autorizado. Ya se puede cerrar.')
    } catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }
  // El jefe avisa que está listo para autorizar: queda en la lista de los administradores y sale el correo
  const pedirAutorizacion = async () => {
    setOcupado(true)
    try {
      onToma(await guardarToma(inv.id, t => { t.pideAutorizacion = { por: cu.nombre, at: new Date().toISOString() } }))
      const r = await avisar({ correos: reglas.avisos.correos, inv, titulo: `Autorizar cierre · ${inv.id}`, lineas: [`${inv.sucursal_nombre || inv.sucursal_codigo}: ${cu.nombre} terminó la conciliación y necesita autorización para cerrar.`, '', ...req.ev.previa.razones] })
      setMsg(r.ok ? '✅ Aviso enviado. También quedó en la lista de los administradores.' : '✅ Quedó en la lista de los administradores. No hay correo configurado: avísale también por teléfono.')
    } catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }
  const ir = k => { if (k === 'reconteo') onReconteo(); else document.getElementById(`inv-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  const Cifra = ({ l, v, c = C.ink, s }) => (
    <div style={{ background: '#fff', border: `1px solid ${C.line}`, borderRadius: 12, padding: '10px 12px', minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: C.slate }}>{l}</div>
      <div style={{ fontSize: 19, fontWeight: 800, color: c, lineHeight: 1.25, overflowWrap: 'anywhere' }}>{v}</div>
      {s && <div style={{ fontSize: 11.5, color: C.slate }}>{s}</div>}
    </div>
  )

  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, marginBottom: 12 }}>
        <Cifra l="Cuadran" v={`${fN(m.contadas - m.conError)} de ${fN(m.contadas)}`} c={C.verde} s={m.ceroCero ? `${fN(m.ceroCero)} en 0 y contados en 0` : ''} />
        <Cifra l="Faltante" v={m.faltante ? '−' + fP(m.faltante) : '$0'} c={m.faltante ? C.rojo : C.ink} s={`${fN(m.faltanteUds)} unidades${m.enCruce ? `, ${fP(m.enCruce)} en cruces` : ''}`} />
        <Cifra l="Sobrante" v={m.sobrante ? '+' + fP(m.sobrante) : '$0'} c={m.sobrante ? C.azul : C.ink} s={`${fN(m.sobranteUds)} unidades`} />
        <Cifra l="Neto" v={fPs(m.neto)} c={m.neto < 0 ? C.rojo : C.ink} s={`sobre ${fP(m.valorContado)} contados`} />
      </div>

      {abierto && puedeOp && (
        <div style={{ ...S.card, border: `2px solid ${req.listo ? C.verde : C.morado}` }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: req.listo ? C.verde : C.navy, marginBottom: 6 }}>{req.listo ? 'Listo para cerrar' : `Para cerrar falta: ${plur(req.falta.length, 'punto', 'puntos')}`}</div>
          {req.items.map(i => (
            <div key={i.k} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '7px 0', borderTop: `1px solid ${C.suave}` }}>
              <span style={{ width: 20, height: 20, borderRadius: 10, flexShrink: 0, background: i.ok ? C.verde : C.rojo, color: '#fff', fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 1 }}>{i.ok ? '✓' : '!'}</span>
              <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 13, fontWeight: 700, color: i.ok ? C.ink : C.rojo }}>{i.l}</div>{i.d && <div style={{ fontSize: 12, color: C.slate, lineHeight: 1.5 }}>{i.d}</div>}</div>
              {!i.ok && i.ir && <Boton chico lleno={false} color={C.rojo} onClick={() => ir(i.ir)}>Resolver</Boton>}
            </div>
          ))}
          {req.ev.revision.requiere && !req.ev.previa.requiere && (
            <div style={{ marginTop: 8, padding: '9px 12px', borderRadius: 10, background: C.ambar + '12', fontSize: 12.5, color: C.ink, lineHeight: 1.55 }}>
              <strong style={{ color: C.ambar }}>Se puede cerrar hoy.</strong> Después queda en revisión del Director: {req.ev.revision.razones.join(' · ')}.
            </div>
          )}
          <Boton grande color={C.verde} dis={!req.listo || cerrando || ocupado} onClick={onCerrar} style={{ width: '100%', marginTop: 12 }}>{cerrando ? 'Cerrando...' : 'Cerrar inventario'}</Boton>
        </div>
      )}

      {abierto && req.ev.previa.requiere && !req.autorizado && (
        <div id="inv-previa" style={{ ...S.card, border: `2px solid ${C.rojo}60`, background: '#FFFBFA' }}>
          <strong style={{ fontSize: 14, color: C.rojo }}>Autorización antes de cerrar</strong>
          <div style={{ fontSize: 12.5, color: C.ink, lineHeight: 1.55, margin: '4px 0 8px' }}>{req.ev.previa.razones.join(' · ')}. La da un administrador que no haya contado, recontado ni digitado. Mientras tanto se pueden pedir reconteos y corregir cantidades.</div>
          {!esAdmin ? (puedeOp && <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <Boton color={C.ambar} dis={ocupado || req.falta.some(f => !['previa', 'persona'].includes(f.k))} onClick={pedirAutorizacion}>{toma.pideAutorizacion ? 'Avisar de nuevo' : 'Pedir la autorización'}</Boton>
            <span style={{ fontSize: 12.5, color: C.slate }}>{toma.pideAutorizacion ? `Pedida por ${toma.pideAutorizacion.por} el ${fHora(toma.pideAutorizacion.at)}.` : 'Se pide cuando no queda nada más pendiente.'}</span></div>)
            : !req.yo.puedeAutorizar ? <div style={{ fontSize: 12.5, fontWeight: 700, color: C.rojo }}>{req.yo.motivoAutorizar} Tiene que hacerlo otro administrador.</div>
            : (<>
              <textarea style={{ ...S.input, width: '100%', minHeight: 60 }} placeholder="Por qué se autoriza (al menos 15 caracteres)" value={comentario} onChange={e => setComentario(e.target.value)} />
              <Boton color={C.rojo} style={{ marginTop: 6 }} dis={ocupado || comentario.trim().length < 15 || req.falta.some(f => ['reconteo', 'final'].includes(f.k))} onClick={autorizar}>Autorizar el cierre</Boton>
              {req.falta.some(f => ['reconteo', 'final'].includes(f.k)) && <span style={{ fontSize: 12, color: C.slate, marginLeft: 10 }}>Primero completa los reconteos: pueden cambiar las diferencias.</span>}
            </>)}
        </div>
      )}
      <Aviso style={{ marginBottom: 12 }}>{msg}</Aviso>

      {abierto && puedeOp && (recontables.length > 0) && (
        <div style={{ ...S.card, border: `2px solid ${C.ambar}50`, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 280px', fontSize: 12.5, lineHeight: 1.55 }}><strong style={{ fontSize: 14, color: C.ambar }}>Reconteo</strong><br />{plur(recontables.length, 'diferencia todavía no se ha recontado', 'diferencias todavía no se han recontado')}. Puedes pedir el reconteo de cualquiera, aunque sea de 1 unidad. Es obligatorio sobre la tolerancia: A {tol.A.uds} u, B {tol.B.uds} u, C y D {tol.D.uds} u.</div>
          <Boton color={C.ambar} onClick={() => marcarReconteo(recontables, true)}>Recontar todas las diferencias ({fN(recontables.length)})</Boton>
        </div>
      )}
      <div id="inv-cruces"><InvCruces inv={inv} detalles={detalles} setDetalles={setDetalles} cu={cu} onToma={onToma} puedeOp={abierto && puedeOp} pares={abierto ? req.cruces : []} /></div>
      <div id="inv-costos"><InvCostos inv={inv} detalles={detalles} setDetalles={setDetalles} cu={cu} onToma={onToma} puedeOp={abierto && puedeOp} /></div>
      <InvExcepciones inv={inv} detalles={detalles} cu={cu} esAdmin={esAdmin && req.yo.puedeAutorizar} onToma={onToma} />
      <InvResumenCategorias inv={inv} detalles={detalles} cu={cu} sucs={sucs} puedeOp={puedeOp} catSel={catSel} onCat={setCatSel} onToma={onToma} />
      <InvDiferencias inv={inv} detalles={detalles} puedeRecontar={abierto && puedeOp} onRecontar={marcarReconteo} catSel={catSel} />
      {toma.autorizacion && <div style={{ fontSize: 12, color: C.slate }}>Cierre autorizado por {toma.autorizacion.por} el {fHora(toma.autorizacion.at)}: {toma.autorizacion.comentario}</div>}
    </div>
  )
}
