// ═══════════════════════════════════════════════════════════════════
// InvCierre.jsx — Cierre documental: panel por inventario e indicador
// Outlet de Puertas · Módulo Logística
//
//   InvCierrePanel     en "Documentos del inventario" de un inventario cerrado:
//                      qué se exige, qué está, plazo y estado
//   useCierreDocumental lee lo necesario para todos los cerrados de la lista
//   InvCierreResumen   en Inventarios › Operación: indicador, documentos y
//                      cumplimiento por jefe de bodega
// Reglas: invCierre.js. Instrucción: Christian Reyes, 17-12-2026.
// ═══════════════════════════════════════════════════════════════════

import React, { useState, useEffect, useMemo } from 'react'
import { supabase } from '../supabase'
import { evaluarCierre, resumenCierre, aplicaCierre, fueRecontada, fechaCL, hoyCL, ESTADOS_CIERRE,
  CIERRE_VIGENTE_DESDE, CONTENIDOS, PLAZO_DIAS_HABILES } from './invCierre.js'

const K = {
  navy:'#16213E', ink:'#1C1C1E', slate:'#6E6E73', line:'#DADADF', lineSoft:'#ECECEF', bgHead:'#F4F4F6',
  verde:'#1E7A44', ambar:'#B25E09', rojo:'#B42318', azul:'#175CD3',
}
const colorEstado = e => K[ESTADOS_CIERRE[e]?.c] || K.slate
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
export const fmtDia = f => {
  const s = String(f || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '—'
  const d = new Date(s + 'T12:00:00Z')
  return `${DIAS[d.getUTCDay()]} ${s.slice(8, 10)}-${s.slice(5, 7)}`
}
const fmtFH = ts => { try { return new Date(ts).toLocaleString('es-CL', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', timeZone:'America/Santiago' }) } catch { return '—' } }
const sumarDias = (f, n) => { const d = new Date(String(f).slice(0, 10) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/** Días no hábiles (feriados con opera = false) entre dos fechas. */
export async function cargarNoHabiles(desde = CIERRE_VIGENTE_DESDE, hasta = sumarDias(hoyCL(), 90), sb = supabase) {
  const { data, error } = await sb.from('feriados').select('fecha').eq('opera', false).gte('fecha', desde).lte('fecha', hasta)
  if (error) return new Set()
  return new Set((data || []).map(r => String(r.fecha).slice(0, 10)))
}
export function useNoHabiles() {
  const [nh, setNh] = useState(null)
  useEffect(() => { let vivo = true; cargarNoHabiles().then(s => { if (vivo) setNh(s) }); return () => { vivo = false } }, [])
  return nh
}

const Chip = ({ c, children }) => (
  <span style={{ display:'inline-block', padding:'2px 8px', borderRadius:3, fontSize:10.5, fontWeight:700, letterSpacing:0.3,
    color:c, background:c + '14', border:`1px solid ${c}40`, whiteSpace:'nowrap' }}>{children}</span>
)

/** Panel del cierre documental de un inventario (va dentro de Documentos del inventario). */
export function InvCierrePanel({ inv, detalles = [], docs = [] }) {
  const nh = useNoHabiles()
  const e = useMemo(() => {
    if (!nh || !aplicaCierre(inv)) return null
    const conFinal = (detalles || []).filter(d => d.stock_fisico !== null && d.stock_fisico !== undefined)
    const dif = d => Number(d.stock_fisico) - Number(d.stock_sistema || 0)
    return evaluarCierre(inv, {
      docs, noHabiles: nh,
      recontadas: (detalles || []).filter(fueRecontada).length,
      lineasSobrante: conFinal.filter(d => dif(d) > 0).length,
      lineasFaltante: conFinal.filter(d => dif(d) < 0).length,
    })
  }, [inv, detalles, docs, nh])
  if (!aplicaCierre(inv)) return null
  if (!e) return <div style={{ fontSize:11.5, color:K.slate, marginBottom:10 }}>Calculando el cierre documental…</div>
  const c = colorEstado(e.estado)
  return (
    <div style={{ border:`1px solid ${K.line}`, borderLeft:`3px solid ${c}`, borderRadius:3, padding:'10px 12px', marginBottom:12, background:'#FCFCFD' }}>
      <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', marginBottom:6 }}>
        <span style={{ fontSize:12.5, fontWeight:800, color:K.ink }}>Cierre documental</span>
        <Chip c={c}>{ESTADOS_CIERRE[e.estado].l}</Chip>
        <span style={{ fontSize:11.5, color:K.slate }}>
          {e.cumplidos} de {e.aplicables} · conteo {fmtDia(e.fecha)} · objetivo {fmtDia(e.objetivo)} · vence {fmtDia(e.vence)} ({PLAZO_DIAS_HABILES} días hábiles)
        </span>
      </div>
      <div style={{ fontSize:11, color:K.slate, marginBottom:8, lineHeight:1.5 }}>
        Respaldos e informe que pide el Director de Operaciones para cada inventario cerrado. Cada archivo se sube abajo eligiendo qué contiene;
        un mismo PDF puede respaldar varias cosas (botón «Contiene»).
      </div>
      <table style={{ width:'100%', borderCollapse:'collapse' }}>
        <tbody>
          {e.items.map(it => (
            <tr key={it.k}>
              <td style={{ width:22, padding:'4px 0', verticalAlign:'top', fontWeight:800, fontSize:13,
                color:!it.aplica ? K.slate : it.ok ? K.verde : K.rojo }}>{!it.aplica ? '–' : it.ok ? '✓' : '✗'}</td>
              <td style={{ padding:'4px 8px 4px 0', fontSize:12, color:it.aplica ? K.ink : K.slate, verticalAlign:'top', width:'42%' }}>{it.l}</td>
              <td style={{ padding:'4px 0', fontSize:11.5, color:K.slate, verticalAlign:'top' }}>
                {!it.aplica ? `No aplica: ${it.motivo}`
                  : it.k === 'comprobantes'
                    ? (it.ok ? `Registrados en "Respaldo del ajuste"${it.at ? ` · ${fmtFH(it.at)}` : ''}` : `Falta registrar en "Respaldo del ajuste": ${it.falta.join(' y ')}`)
                    : it.ok
                      ? `${it.archivos[0].nombre || 'archivo'}${it.archivos.length > 1 ? ` (+${it.archivos.length - 1})` : ''} · ${fmtFH(it.at)}`
                      : `Falta. Súbelo abajo eligiendo «${CONTENIDOS[it.doc]}».`}
                {(it.avisos || []).map(a => <div key={a} style={{ color:K.ambar, fontWeight:600 }}>⚠ {a}</div>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!e.validadoDirector && (
        <div style={{ marginTop:6, fontSize:11, color:K.ambar, fontWeight:600 }}>⚠ Este inventario se cerró sin validación del Director de Operaciones.</div>
      )}
    </div>
  )
}

/** Trae todas las páginas de una consulta (PostgREST corta en 1.000 filas). */
async function todas(q) {
  const out = []
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await q().range(desde, desde + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}

/** Lee documentos, reconteos y diferencias de los cerrados de la lista y los evalúa. */
export function useCierreDocumental(inventarios = []) {
  const [st, setSt] = useState({ cargando: true, evals: [], error: null })
  const aplican = useMemo(() => (inventarios || []).filter(aplicaCierre), [inventarios])
  const clave = aplican.map(i => i.id).join(',')
  useEffect(() => {
    let vivo = true
    ;(async () => {
      if (!aplican.length) { setSt({ cargando: false, evals: [], error: null }); return }
      try {
        const ids = aplican.map(i => i.id)
        const [nh, docs, rec, dif] = await Promise.all([
          cargarNoHabiles(),
          todas(() => supabase.from('log_inv_documentos').select('inventario_id,tipo,contenido,nombre,subido_at').in('inventario_id', ids))
            .catch(() => todas(() => supabase.from('log_inv_documentos').select('inventario_id,tipo,nombre,subido_at').in('inventario_id', ids))),
          todas(() => supabase.from('log_inv_detalles').select('inventario_id,contador1_cantidad,contador2_cantidad,reconteo_cantidad,reconteo_completado')
            .in('inventario_id', ids).eq('reconteo_completado', true)),
          supabase.from('v_inv_ajuste_pendiente').select('id,lineas_sobrante,lineas_faltante').in('id', ids).then(r => r.data || []),
        ])
        const hoy = hoyCL()
        const evals = aplican.map(inv => {
          const d = dif.find(x => x.id === inv.id) || {}
          return evaluarCierre(inv, {
            docs: docs.filter(x => x.inventario_id === inv.id), noHabiles: nh, hoy,
            recontadas: rec.filter(x => x.inventario_id === inv.id && fueRecontada(x)).length,
            lineasSobrante: Number(d.lineas_sobrante) || 0, lineasFaltante: Number(d.lineas_faltante) || 0,
          })
        }).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)) || String(a.id).localeCompare(String(b.id)))
        if (vivo) setSt({ cargando: false, evals, error: null })
      } catch (e) { if (vivo) setSt({ cargando: false, evals: [], error: e.message || String(e) }) }
    })()
    return () => { vivo = false }
  }, [clave])
  const resumen = useMemo(() => resumenCierre(st.evals), [st.evals])
  return { ...st, resumen }
}

const th = { textAlign:'left', fontSize:10.5, fontWeight:700, color:K.slate, padding:'6px 9px', background:K.bgHead,
  borderBottom:`1px solid ${K.line}`, whiteSpace:'nowrap' }
const td = { fontSize:12, color:K.ink, padding:'6px 9px', borderBottom:`1px solid ${K.lineSoft}`, verticalAlign:'top' }
const pctColor = p => p === null || p === undefined ? K.slate : p >= 100 ? K.verde : p >= 80 ? K.ambar : K.rojo

/** Indicador y detalle del cierre documental (Inventarios › Operación). */
export function InvCierreResumen({ datos, onAbrir }) {
  const [abierto, setAbierto] = useState(false)
  const { cargando, evals, resumen, error } = datos || {}
  if (cargando) return null
  if (error) return <div style={{ fontSize:11.5, color:K.rojo, marginBottom:12 }}>Cierre documental: {error}</div>
  if (!evals?.length) return null
  const t = resumen.total
  return (
    <div style={{ border:`1px solid ${K.line}`, borderRadius:4, background:'#fff', marginBottom:12 }}>
      <div style={{ display:'flex', alignItems:'center', gap:14, flexWrap:'wrap', padding:'10px 14px', cursor:'pointer' }}
        onClick={() => setAbierto(v => !v)}>
        <span style={{ fontSize:12.5, fontWeight:800, color:K.ink }}>Cierre documental</span>
        <span style={{ fontSize:20, fontWeight:800, color:pctColor(t.pctCumplimiento), fontVariantNumeric:'tabular-nums' }}>
          {t.pctCumplimiento === null ? '—' : `${t.pctCumplimiento}%`}
        </span>
        <span style={{ fontSize:11.5, color:K.slate, lineHeight:1.5 }}>
          {t.exigibles ? `${t.A_TIEMPO} de ${t.exigibles} completos a tiempo` : 'ninguno exigible aún'}
          {t.EN_PLAZO ? ` · ${t.EN_PLAZO} en plazo` : ''}{t.VENCIDO ? ` · ${t.VENCIDO} vencido(s)` : ''}{t.ATRASADO ? ` · ${t.ATRASADO} con atraso` : ''}
          {` · respaldos ${t.cumplidos} de ${t.aplicables} · informes ${t.informes} de ${t.n}`}
        </span>
        <span style={{ marginLeft:'auto', fontSize:10.5, fontWeight:700, color:K.navy, letterSpacing:0.5 }}>{abierto ? 'OCULTAR' : 'VER DETALLE'}</span>
      </div>
      {abierto && (
        <div style={{ padding:'0 14px 12px' }}>
          <div style={{ fontSize:11, color:K.slate, marginBottom:8, lineHeight:1.5 }}>
            Inventarios reales cerrados desde el {CIERRE_VIGENTE_DESDE.split('-').reverse().join('-')}. A tiempo = respaldos e informe completos
            a más tardar {PLAZO_DIAS_HABILES} días hábiles después del conteo (no se cuentan domingos ni los días que Outlet no trabaja).
            El porcentaje se calcula sobre los exigibles: completos o vencidos.
          </div>
          <div style={{ overflowX:'auto', marginBottom:12 }}>
            <table style={{ width:'100%', borderCollapse:'collapse' }}>
              <thead><tr>
                <th style={th}>Documento</th><th style={th}>Bodega</th><th style={th}>Jefe de bodega</th><th style={th}>Conteo</th>
                <th style={th}>Vence</th><th style={th}>Respaldos</th><th style={th}>Informe</th><th style={th}>Estado</th><th style={th}>Falta</th>
              </tr></thead>
              <tbody>
                {evals.map(e => (
                  <tr key={e.id} onClick={() => onAbrir && onAbrir(e.id)} style={{ cursor:onAbrir ? 'pointer' : 'default' }}>
                    <td style={{ ...td, fontWeight:700, whiteSpace:'nowrap' }}>{e.id}</td>
                    <td style={{ ...td, whiteSpace:'nowrap' }}>{e.bodega}</td>
                    <td style={{ ...td, whiteSpace:'nowrap' }}>{e.responsable}</td>
                    <td style={{ ...td, whiteSpace:'nowrap' }}>{fmtDia(e.fecha)}</td>
                    <td style={{ ...td, whiteSpace:'nowrap' }}>{fmtDia(e.vence)}</td>
                    <td style={{ ...td, whiteSpace:'nowrap', fontVariantNumeric:'tabular-nums', color:pctColor(e.pct) }}>{e.cumplidos} de {e.aplicables}</td>
                    <td style={{ ...td, whiteSpace:'nowrap', color:e.informe.ok ? K.verde : K.rojo }}>{e.informe.ok ? fechaCL(e.informe.at)?.split('-').reverse().slice(0, 2).join('-') : 'Falta'}</td>
                    <td style={td}><Chip c={colorEstado(e.estado)}>{ESTADOS_CIERRE[e.estado].l}</Chip></td>
                    <td style={{ ...td, color:K.slate, fontSize:11.5 }}>{e.faltan.join(' · ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize:10.5, fontWeight:700, letterSpacing:0.6, color:K.slate, textTransform:'uppercase', marginBottom:6 }}>Por jefe de bodega</div>
          <div style={{ overflowX:'auto' }}>
            <table style={{ width:'100%', borderCollapse:'collapse' }}>
              <thead><tr>
                <th style={th}>Jefe de bodega</th><th style={th}>Documentos</th><th style={th}>A tiempo</th><th style={th}>Con atraso</th>
                <th style={th}>Vencidos</th><th style={th}>En plazo</th><th style={th}>Cumplimiento</th><th style={th}>Respaldos</th>
              </tr></thead>
              <tbody>
                {resumen.porResponsable.map(r => (
                  <tr key={r.k}>
                    <td style={{ ...td, fontWeight:700 }}>{r.k}</td>
                    <td style={td}>{r.n}</td><td style={td}>{r.A_TIEMPO}</td><td style={td}>{r.ATRASADO}</td>
                    <td style={{ ...td, color:r.VENCIDO ? K.rojo : K.ink }}>{r.VENCIDO}</td><td style={td}>{r.EN_PLAZO}</td>
                    <td style={{ ...td, fontWeight:800, color:pctColor(r.pctCumplimiento) }}>{r.pctCumplimiento === null ? '—' : `${r.pctCumplimiento}%`}</td>
                    <td style={{ ...td, color:K.slate }}>{r.cumplidos} de {r.aplicables}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
