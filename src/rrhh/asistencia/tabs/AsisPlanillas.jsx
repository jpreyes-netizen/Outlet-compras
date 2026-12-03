// src/rrhh/asistencia/tabs/AsisPlanillas.jsx
// ═══════════════════════════════════════════════════════════════════════════
// PLANILLAS PARA JEFATURAS (01-12-2026) · Asistencia › Por validar › Planillas
// Gestión de Personas emite a cada jefatura lo que tiene por decidir (hasta
// ayer): Excel para llenar o PDF para firmar. La planilla devuelta se carga
// aquí: primero se simula (misma validación que al registrar) y se muestra
// fila por fila qué se aplicará; al confirmar se archiva el archivo devuelto
// (bucket asis-planillas) y se registran las decisiones firmadas por la
// jefatura destinataria, con Gestión de Personas como quien las cargó.
// · Fuente única en la BD: fn_asis_planilla_pendientes / _emitir / _importar /
//   _seguimiento / _anular. Esta pantalla no recalcula reglas.
// · Gestión de Personas (fn_rrhh_es_gestor) ve todas las jefaturas; una
//   jefatura ve, emite y carga solo su propia planilla.
// ═══════════════════════════════════════════════════════════════════════════
import { useState, useEffect, useMemo, useRef } from 'react'
import * as XLSX from 'xlsx'
import { supabase } from '../../../supabase'
import { MIME_XLSX } from '../lib/xlsxEstilo'
import {
  TIPOS, nombreProp, descargarPlanillaXLSX, planillaXLSXBlob, planillaPDF, nombreArchivo, leerPlanilla, sha256Hex,
} from '../lib/planillaJefatura'

const T_ORDEN = ['sal', 'ent', 'ft', 'aus']
const fFecha = d => { if (!d) return '—'; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}-${m}-${y}` }
const fCorta = d => fFecha(d).slice(0, 5)
const fMomento = ts => {
  if (!ts) return '—'
  const t = new Date(ts), d2 = n => String(n).padStart(2, '0')
  return `${d2(t.getDate())}-${d2(t.getMonth() + 1)} ${d2(t.getHours())}:${d2(t.getMinutes())}`
}
const sinTilde = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const slug = s => sinTilde(s).replace(/\.xlsx$/i, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'planilla'
const hoyISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())

// Resultado de cada fila al cargar (estado que devuelve fn_asis_planilla_importar)
const ESTADOS = {
  aplicable:              { l: 'Se aplicará', c: '#1E7A44', g: 'ok' },
  aplicada:               { l: 'Registrada', c: '#1E7A44', g: 'ok' },
  ya_decidida:            { l: 'Ya decidida en el ERP', c: '#6E6E73', g: 'omit' },
  ya_no_aplica:           { l: 'Ya no aplica', c: '#6E6E73', g: 'omit' },
  repetida:               { l: 'Fila repetida', c: '#6E6E73', g: 'omit' },
  sin_decision:           { l: 'Sin decisión', c: '#8E8E93', g: 'sin' },
  no_en_planilla:         { l: 'No es de esta planilla', c: '#B42318', g: 'err' },
  decision_invalida:      { l: 'Decisión no reconocida', c: '#B42318', g: 'err' },
  minutos_invalidos:      { l: 'Minutos no válidos', c: '#B42318', g: 'err' },
  minutos_fuera_de_rango: { l: 'Minutos fuera de rango', c: '#B42318', g: 'err' },
  falta_justificacion:    { l: 'Falta justificación', c: '#B42318', g: 'err' },
  sin_autoridad:          { l: 'Sin autoridad', c: '#B42318', g: 'err' },
  propias:                { l: 'Horas propias', c: '#B42318', g: 'err' },
  reservada:              { l: 'La decide su superior', c: '#B42318', g: 'err' },
  periodo_cerrado:        { l: 'Período cerrado', c: '#B42318', g: 'err' },
  mes_cerrado:            { l: 'Mes cerrado', c: '#B42318', g: 'err' },
  error:                  { l: 'Error al registrar', c: '#B42318', g: 'err' },
}
const est = k => ESTADOS[k] || { l: k, c: '#B42318', g: 'err' }

function descargar(blob, nombre) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = nombre
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
// Solo lo que espera la función de la BD (el lector agrega nombre y tipo para la vista previa)
const paraBD = f => ({ fila: f.fila, id: f.id, decision: f.decision, decision_txt: f.decision_txt, minutos: f.minutos, justificacion: f.justificacion })

export function AsisPlanillas({ cu, onCambio }) {
  const [items, setItems] = useState(null)        // pendientes con su jefatura destinataria
  const [seg, setSeg] = useState([])              // planillas emitidas (seguimiento)
  const [gestor, setGestor] = useState(false)
  const [cargando, setCargando] = useState(true)
  const [msg, setMsg] = useState(null)
  const [emisiones, setEmisiones] = useState({})  // destinatario → emisión de esta sesión (folio + ítems)
  const [ocupado, setOcupado] = useState(null)    // id destinatario | 'zip' | 'anular'
  const [progreso, setProgreso] = useState(null)
  const [verSin, setVerSin] = useState(false)
  const [imp, setImp] = useState(null)            // carga en curso: { paso, nombre, buf, lectura, sim, res, error }
  const fileRef = useRef(null)

  async function cargarSeguimiento() {
    const desde = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10)
    const s = await supabase.rpc('fn_asis_planilla_seguimiento', { p_desde: desde })
    if (s.error) setMsg({ tipo: 'error', txt: `Seguimiento: ${s.error.message}` })
    else setSeg(s.data || [])
  }
  async function cargar() {
    setCargando(true)
    try {
      const [p, g] = await Promise.all([
        supabase.rpc('fn_asis_planilla_pendientes'),
        supabase.rpc('fn_rrhh_es_gestor'),
        cargarSeguimiento(),
      ])
      if (p.error) throw p.error
      setItems(p.data || [])
      setGestor(g?.data === true)
    } catch (e) {
      setItems([]); setMsg({ tipo: 'error', txt: e.message || String(e) })
    } finally { setCargando(false) }
  }
  useEffect(() => { cargar() }, [cu?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Pendientes agrupados por jefatura destinataria; lo que no le llega a nadie, aparte
  const grupos = useMemo(() => {
    const m = new Map()
    for (const it of items || []) {
      const k = it.destinatario_id || '__sin__'
      let g = m.get(k)
      if (!g) m.set(k, g = { id: it.destinatario_id, nombre: it.destinatario_nombre, correo: it.destinatario_correo,
        unidades: new Set(), motivos: new Set(), n: 0, por: { sal: 0, ent: 0, ft: 0, aus: 0 }, desde: String(it.fecha), anteriores: 0, items: [] })
      g.n++; g.por[it.t]++
      if (it.unidad) g.unidades.add(it.unidad)
      if (it.motivo) g.motivos.add(it.motivo)
      if (String(it.fecha) < g.desde) g.desde = String(it.fecha)
      if (it.periodo === 'anterior') g.anteriores++
      g.items.push(it)
    }
    const con = [...m.values()].filter(g => g.id).sort((a, b) => b.n - a.n || String(a.nombre).localeCompare(String(b.nombre)))
    return { con, sin: m.get('__sin__') || null }
  }, [items])
  const ultimaPor = useMemo(() => {
    const m = {}
    for (const s of seg) if (s.estado === 'emitida' && !m[s.destinatario_id]) m[s.destinatario_id] = s
    return m
  }, [seg])
  const totPend = (items || []).length

  // ── Emitir ─────────────────────────────────────────────────────────────────
  async function emitir(g) {
    setOcupado(g.id); setMsg(null)
    try {
      const { data, error } = await supabase.rpc('fn_asis_planilla_emitir', { p_destinatario: g.id })
      if (error) throw error
      setEmisiones(e => ({ ...e, [g.id]: data }))
      setMsg({ tipo: 'ok', txt: `Planilla ${data.folio} emitida para ${data.destinatario?.nombre}: ${data.n_items} ítem(s). Descarga el Excel para llenar o el PDF para firmar.` +
        (data.excluidos ? ` ${data.excluidos} ítem(s) quedaron fuera porque esa jefatura no puede decidirlos en el ERP.` : '') })
      await cargarSeguimiento()
    } catch (e) { setMsg({ tipo: 'error', txt: e.message || String(e) }) }
    finally { setOcupado(null) }
  }
  function bajarXLSX(em) {
    try { descargarPlanillaXLSX(em) } catch (e) { setMsg({ tipo: 'error', txt: `No se pudo generar el Excel: ${e.message}` }) }
  }
  function bajarPDF(em) {
    try { planillaPDF(em).save(nombreArchivo(em, 'pdf')) } catch (e) { setMsg({ tipo: 'error', txt: `No se pudo generar el PDF: ${e.message}` }) }
  }
  // Todas las jefaturas: una planilla (folio nuevo) por jefatura, Excel y PDF en un ZIP
  async function emitirTodas() {
    const lista = grupos.con
    if (!lista.length) return
    if (!window.confirm(`Se emitirán ${lista.length} planillas (una por jefatura, cada una con folio nuevo) y se descargará un ZIP con el Excel y el PDF de cada una. ¿Continuar?`)) return
    setOcupado('zip'); setMsg(null)
    const zip = XLSX.CFB.utils.cfb_new(), nuevas = {}, errores = []
    try {
      for (let i = 0; i < lista.length; i++) {
        const g = lista[i]
        setProgreso(`Emitiendo ${i + 1} de ${lista.length}: ${g.nombre}…`)
        const { data, error } = await supabase.rpc('fn_asis_planilla_emitir', { p_destinatario: g.id })
        if (error) { errores.push(`${g.nombre}: ${error.message}`); continue }
        nuevas[g.id] = data
        XLSX.CFB.utils.cfb_add(zip, nombreArchivo(data, 'xlsx'), new Uint8Array(await planillaXLSXBlob(data).arrayBuffer()))
        XLSX.CFB.utils.cfb_add(zip, nombreArchivo(data, 'pdf'), new Uint8Array(planillaPDF(data).output('arraybuffer')))
      }
      const n = Object.keys(nuevas).length
      if (n) descargar(new Blob([XLSX.CFB.write(zip, { fileType: 'zip', type: 'array', compression: true })], { type: 'application/zip' }),
        `planillas_asistencia_${hoyISO()}.zip`)
      setEmisiones(e => ({ ...e, ...nuevas }))
      setMsg(errores.length
        ? { tipo: 'error', txt: `${n} planilla(s) emitidas. Con error: ${errores.join(' · ')}` }
        : { tipo: 'ok', txt: `${n} planillas emitidas y descargadas en el ZIP. Envía a cada jefatura su archivo.` })
      await cargarSeguimiento()
    } catch (e) { setMsg({ tipo: 'error', txt: e.message || String(e) }) }
    finally { setOcupado(null); setProgreso(null) }
  }
  async function anular(s) {
    const motivo = window.prompt(`Anular la planilla ${s.folio} de ${s.destinatario_nombre}.\nLo que ya se cargó desde ella no se revierte (eso se reabre en el ERP).\n\nMotivo (mínimo 10 caracteres):`)
    if (!motivo) return
    setOcupado('anular')
    const { error } = await supabase.rpc('fn_asis_planilla_anular', { p_folio: s.folio, p_motivo: motivo })
    setOcupado(null)
    if (error) setMsg({ tipo: 'error', txt: error.message })
    else { setMsg({ tipo: 'ok', txt: `Planilla ${s.folio} anulada.` }); cargarSeguimiento() }
  }

  // ── Cargar planilla devuelta ───────────────────────────────────────────────
  async function elegirArchivo(file) {
    if (!file) return
    setMsg(null)
    setImp({ paso: 'leyendo', nombre: file.name })
    try {
      if (!/\.xlsx$/i.test(file.name)) throw new Error('El archivo debe ser .xlsx: la planilla tal como la entregó el ERP.')
      const buf = await file.arrayBuffer()
      const lectura = leerPlanilla(buf)
      if (lectura.muestra) throw new Error('Es un archivo de MUESTRA: no se puede cargar.')
      if (!lectura.folio) throw new Error('No se encontró el folio de la planilla (PLA-…). ¿Es una planilla emitida por el ERP?')
      setImp(x => ({ ...x, paso: 'simulando', buf, lectura }))
      const { data, error } = await supabase.rpc('fn_asis_planilla_importar', {
        p_folio: lectura.folio, p_filas: lectura.filas.map(paraBD), p_simular: true, p_general: lectura.general || null })
      if (error) throw error
      setImp(x => ({ ...x, paso: 'revisar', sim: data }))
    } catch (e) { setImp(x => ({ ...(x || {}), paso: 'error', error: e.message || String(e) })) }
  }
  async function aplicar() {
    const { buf, lectura, nombre } = imp
    setImp(x => ({ ...x, paso: 'aplicando', error: null }))
    try {
      // Respaldo: el archivo devuelto queda archivado antes de registrar (la BD lo exige al cargar a nombre de otro)
      const sha = await sha256Hex(buf)
      const t = new Date(), d2 = n => String(n).padStart(2, '0')
      const sello = `${t.getFullYear()}${d2(t.getMonth() + 1)}${d2(t.getDate())}_${d2(t.getHours())}${d2(t.getMinutes())}${d2(t.getSeconds())}`
      const path = `${lectura.folio}/${sello}_${slug(nombre)}.xlsx`
      const up = await supabase.storage.from('asis-planillas').upload(path, new Blob([buf], { type: MIME_XLSX }), { contentType: MIME_XLSX, upsert: false })
      if (up.error) throw new Error(`No se pudo archivar la planilla devuelta: ${up.error.message}`)
      const { data, error } = await supabase.rpc('fn_asis_planilla_importar', {
        p_folio: lectura.folio, p_filas: lectura.filas.map(paraBD), p_simular: false, p_general: lectura.general || null,
        p_archivo: { path, nombre, sha256: sha } })
      if (error) throw error
      setImp(x => ({ ...x, paso: 'listo', res: data }))
      await cargar(); onCambio?.()
    } catch (e) { setImp(x => ({ ...x, paso: 'revisar', error: e.message || String(e) })) }
  }
  // Resultado fila por fila en Excel (para devolver a la jefatura lo que quedó con error)
  function bajarResultado() {
    const r = imp?.res || imp?.sim
    if (!r) return
    const porFila = new Map((imp.lectura?.filas || []).map(f => [f.fila, f]))
    const filas = (r.filas || []).map(x => {
      const f = porFila.get(Number(x.fila)) || {}
      return { Fila: x.fila, ID: x.id, Trabajador: f.nombre || '', Tipo: f.tipo || '', 'Decisión': f.decision_txt || '',
        'Min. a pagar': f.minutos || '', Resultado: est(x.estado).l, Detalle: x.mensaje || '' }
    })
    const ws = XLSX.utils.json_to_sheet(filas)
    ws['!cols'] = [6, 18, 30, 18, 22, 10, 22, 70].map(wch => ({ wch }))
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Resultado')
    XLSX.writeFile(wb, `resultado_carga_${r.folio}.xlsx`)
  }

  // ── Vista ──────────────────────────────────────────────────────────────────
  if (cargando && items === null) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>Cargando planillas…</div>

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ maxWidth: 780 }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>Planillas para jefaturas</div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5, marginTop: 2 }}>
            Emite a cada jefatura lo que tiene por decidir hasta ayer: Excel para llenar o PDF para firmar. La planilla devuelta se carga aquí;
            antes de registrar ves qué se aplicará. Las decisiones quedan firmadas por la jefatura y el archivo queda como respaldo.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={cargar} disabled={!!ocupado || cargando} style={btnSec}>{cargando ? 'Actualizando…' : 'Actualizar'}</button>
          {gestor && grupos.con.length > 1 && (
            <button onClick={emitirTodas} disabled={!!ocupado} style={btnSec}>{ocupado === 'zip' ? 'Emitiendo…' : `Emitir todas (${grupos.con.length}) en ZIP`}</button>
          )}
          <button onClick={() => fileRef.current?.click()} disabled={!!ocupado} style={btnPri}>Cargar planilla devuelta</button>
          <input ref={fileRef} type='file' accept='.xlsx' style={{ display: 'none' }} aria-label='Planilla devuelta (.xlsx)'
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; elegirArchivo(f) }}/>
        </div>
      </div>

      {progreso && <div style={aviso('#16213E')}>{progreso}</div>}
      {msg && (
        <div style={{ ...aviso(msg.tipo === 'error' ? '#B42318' : '#1E7A44'), display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <span>{msg.txt}</span>
          <button onClick={() => setMsg(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}>✕</button>
        </div>
      )}

      {/* Por jefatura */}
      <div style={caja}>
        <div style={cajaTit}>
          <span>Por decidir, por jefatura</span>
          <span style={{ fontWeight: 500, color: 'var(--text-muted)' }}>
            {totPend} ítem{totPend === 1 ? '' : 's'}{grupos.sin ? ` · ${grupos.sin.n} sin jefatura destinataria` : ''}
          </span>
        </div>
        {grupos.con.length === 0 ? (
          <div style={{ padding: 22, textAlign: 'center', color: '#1E7A44', fontWeight: 650, fontSize: 13 }}>
            {gestor ? 'Todas las jefaturas están al día (hasta ayer).' : 'No tienes pendientes hasta ayer.'}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={tabla}>
              <thead><tr>
                <th style={th}>Jefatura</th><th style={th}>Unidad</th>
                {T_ORDEN.map(t => <th key={t} style={thN}>{TIPOS[t].corto}</th>)}
                <th style={thN}>Total</th><th style={th}>Desde</th><th style={th}>Última planilla</th><th style={{ ...th, textAlign: 'right' }}>Planilla</th>
              </tr></thead>
              <tbody>
                {grupos.con.map(g => {
                  const em = emisiones[g.id], u = ultimaPor[g.id]
                  return (
                    <tr key={g.id}>
                      <td style={td}><b>{g.nombre}</b><div style={sub}>{g.correo}</div></td>
                      <td style={td}>{[...g.unidades].join(' + ') || '—'}</td>
                      {T_ORDEN.map(t => <td key={t} style={tdN}>{g.por[t] || '·'}</td>)}
                      <td style={{ ...tdN, fontWeight: 750 }}>{g.n}</td>
                      <td style={td}>
                        {fFecha(g.desde)}
                        {g.anteriores > 0 && <div style={{ fontSize: 11, color: '#B25E09', fontWeight: 650 }}>{g.anteriores} de períodos ya pagados</div>}
                      </td>
                      <td style={td}>
                        {u ? (<>
                          <div style={{ fontVariantNumeric: 'tabular-nums' }}>{u.folio}</div>
                          <div style={sub}>{fMomento(u.emitida_at)} · {u.n_items - u.n_pendientes} de {u.n_items} decididos
                            {u.n_cargas > 0 ? ` · devuelta ${fMomento(u.ultima_carga)}` : ' · sin devolver'}</div>
                        </>) : <span style={sub}>Sin planillas</span>}
                      </td>
                      <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {em ? (<>
                          <span style={{ ...sub, marginRight: 6 }}>{em.folio}</span>
                          <button onClick={() => bajarXLSX(em)} style={btnMini}>Excel</button>
                          <button onClick={() => bajarPDF(em)} style={btnMini}>PDF</button>
                        </>) : (
                          <button onClick={() => emitir(g)} disabled={!!ocupado} style={btnSec}>{ocupado === g.id ? 'Emitiendo…' : 'Emitir planilla'}</button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Lo que no le llega a ninguna jefatura */}
      {grupos.sin && (
        <div style={{ ...caja, borderLeft: '4px solid #B25E09' }}>
          <div style={cajaTit}>
            <span>Sin jefatura destinataria · {grupos.sin.n} ítem{grupos.sin.n === 1 ? '' : 's'}</span>
            <button onClick={() => setVerSin(v => !v)} style={stLink}>{verSin ? 'Ocultar' : 'Ver detalle'}</button>
          </div>
          <div style={{ padding: '0 14px 10px', fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            No calzan con ninguna jefatura que recibe planilla (ni el correo de los lunes): se deciden directo en «Todo por decidir».
            Para que lleguen a su jefatura, asigna a estas personas en el organigrama.
          </div>
          {verSin && (
            <div style={{ overflowX: 'auto' }}>
              <table style={tabla}>
                <thead><tr><th style={th}>Trabajador</th><th style={th}>Sucursal</th><th style={th}>Día</th><th style={th}>Tipo</th><th style={thN}>Detectado</th><th style={th}>Motivo</th></tr></thead>
                <tbody>
                  {grupos.sin.items.map(it => (
                    <tr key={`${it.t}|${it.cod}|${it.fecha}`}>
                      <td style={td}>{nombreProp(it.empleado)}</td><td style={td}>{it.sucursal || '—'}</td>
                      <td style={td}>{fFecha(it.fecha)}{it.periodo === 'anterior' ? <span style={{ color: '#B25E09', fontSize: 11 }}> · ya pagado</span> : null}</td>
                      <td style={td}>{TIPOS[it.t]?.l}</td><td style={tdN}>{it.minutos != null ? `${it.minutos} min` : '—'}</td>
                      <td style={{ ...td, color: 'var(--text-muted)' }}>{it.motivo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Seguimiento */}
      <div style={caja}>
        <div style={cajaTit}><span>Planillas emitidas · últimos 60 días</span><span style={{ fontWeight: 500, color: 'var(--text-muted)' }}>{seg.length}</span></div>
        {seg.length === 0 ? (
          <div style={{ padding: 18, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>Aún no se emiten planillas.</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={tabla}>
              <thead><tr>
                <th style={th}>Folio</th><th style={th}>Jefatura</th><th style={th}>Emitida</th><th style={thN}>Ítems</th>
                <th style={thN}>Por planilla</th><th style={thN}>En el ERP</th><th style={thN}>Pendientes</th><th style={th}>Devuelta</th><th style={th}></th>
              </tr></thead>
              <tbody>
                {seg.map(s => (
                  <tr key={s.folio} style={{ opacity: s.estado === 'anulada' ? 0.55 : 1 }}>
                    <td style={{ ...td, fontVariantNumeric: 'tabular-nums' }}>{s.folio}{s.estado === 'anulada' && <span style={{ ...sub, color: '#B42318' }}> · anulada</span>}</td>
                    <td style={td}>{s.destinatario_nombre}<div style={sub}>{s.unidad}</div></td>
                    <td style={td}>{fMomento(s.emitida_at)}<div style={sub}>{s.emitida_por}</div></td>
                    <td style={tdN}>{s.n_items}</td>
                    <td style={{ ...tdN, color: s.n_por_planilla ? '#1E7A44' : undefined }}>{s.n_por_planilla || '·'}</td>
                    <td style={tdN}>{s.n_en_erp || '·'}</td>
                    <td style={{ ...tdN, color: s.n_pendientes ? '#B25E09' : '#1E7A44', fontWeight: 700 }}>{s.n_pendientes || 'al día'}</td>
                    <td style={td}>{s.n_cargas > 0 ? `${fMomento(s.ultima_carga)}${s.n_cargas > 1 ? ` · ${s.n_cargas} cargas` : ''}` : <span style={sub}>no</span>}</td>
                    <td style={{ ...td, textAlign: 'right' }}>
                      {gestor && s.estado === 'emitida' && <button onClick={() => anular(s)} disabled={!!ocupado} style={{ ...btnMini, color: '#B42318' }}>Anular</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {imp && <ModalCarga imp={imp} onCerrar={() => setImp(null)} onAplicar={aplicar} onResultado={bajarResultado}/>}
    </div>
  )
}

// ── Vista previa y resultado de la carga ─────────────────────────────────────
function ModalCarga({ imp, onCerrar, onAplicar, onResultado }) {
  const [filtro, setFiltro] = useState('todo')
  const r = imp.res || imp.sim
  const porFila = useMemo(() => new Map((imp.lectura?.filas || []).map(f => [f.fila, f])), [imp.lectura])
  const filas = useMemo(() => (r?.filas || []).map(x => ({ ...x, f: porFila.get(Number(x.fila)) || {} })), [r, porFila])
  const cuenta = g => filas.filter(x => est(x.estado).g === g).length
  const vis = filas.filter(x => filtro === 'todo' || est(x.estado).g === filtro)
  const nOk = cuenta('ok'), listo = imp.paso === 'listo', trabajando = ['leyendo', 'simulando', 'aplicando'].includes(imp.paso)
  const chip = (g, l, c) => (
    <button key={g} onClick={() => setFiltro(filtro === g ? 'todo' : g)} style={{ ...chipSt, borderColor: filtro === g ? c : 'var(--border)', color: c }}>
      {l} <b style={{ marginLeft: 4 }}>{g === 'todo' ? filas.length : cuenta(g)}</b>
    </button>
  )
  return (
    <div onClick={() => { if (!trabajando) onCerrar() }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={e => e.stopPropagation()} role='dialog' aria-modal='true' aria-label='Cargar planilla devuelta'
        style={{ background: 'var(--bg-surface)', borderRadius: 14, width: '100%', maxWidth: 1080, maxHeight: '92vh', display: 'flex', flexDirection: 'column', border: '1px solid var(--border)' }}>
        <div style={{ padding: '16px 20px 10px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>{listo ? 'Planilla cargada' : 'Cargar planilla devuelta'}</div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 3 }}>
            {imp.nombre}{imp.lectura?.folio ? ` · folio ${imp.lectura.folio}` : ''}{r?.destinatario?.nombre ? ` · firma ${r.destinatario.nombre}` : ''}
            {imp.lectura?.general ? ` · justificación general: «${imp.lectura.general}»` : ''}
          </div>
        </div>

        <div style={{ padding: '12px 20px', overflowY: 'auto', flex: 1 }}>
          {imp.paso === 'leyendo' && <div style={espera}>Leyendo el archivo…</div>}
          {imp.paso === 'simulando' && <div style={espera}>Revisando la planilla contra el ERP (sin registrar nada)…</div>}
          {imp.paso === 'error' && <div style={aviso('#B42318')}>{imp.error}</div>}
          {imp.error && imp.paso !== 'error' && <div style={aviso('#B42318')}>{imp.error}</div>}
          {(imp.lectura?.avisos || []).map((a, i) => <div key={i} style={aviso('#B25E09')}>{a}</div>)}
          {r && (<>
            <div style={{ fontSize: 12.5, marginBottom: 8, lineHeight: 1.5 }}>
              {listo
                ? <>Se registr{nOk === 1 ? 'ó' : 'aron'} <b>{nOk}</b> {nOk === 1 ? 'decisión' : 'decisiones'} a nombre de <b>{r.destinatario?.nombre}</b>, cargada{nOk === 1 ? '' : 's'} por {r.cargada_por?.nombre}. El archivo quedó archivado como respaldo.</>
                : <>Esto es una revisión: todavía no se registra nada. Las filas «Se aplicará» quedarán firmadas por <b>{r.destinatario?.nombre}</b>; lo que ya se decidió en el ERP se respeta.</>}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              {chip('todo', 'Todas', 'var(--text)')}
              {chip('ok', listo ? 'Registradas' : 'Se aplicarán', '#1E7A44')}
              {chip('omit', 'Ya decididas / no aplican', '#6E6E73')}
              {chip('err', 'Con error', '#B42318')}
              {chip('sin', 'Sin decisión', '#8E8E93')}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={tabla}>
                <thead><tr><th style={thN}>Fila</th><th style={th}>Trabajador</th><th style={th}>Día</th><th style={th}>Tipo</th><th style={th}>Decisión</th><th style={thN}>Min.</th><th style={th}>Resultado</th></tr></thead>
                <tbody>
                  {vis.map(x => {
                    const e = est(x.estado)
                    return (
                      <tr key={`${x.fila}|${x.id}`}>
                        <td style={tdN}>{x.fila}</td>
                        <td style={td}>{x.f.nombre || x.id}<div style={sub}>{x.id}</div></td>
                        <td style={td}>{x.fecha ? fCorta(x.fecha) : '—'}</td>
                        <td style={td}>{x.f.tipo || TIPOS[x.t]?.l || '—'}</td>
                        <td style={td}>{x.f.decision_txt || '—'}</td>
                        <td style={tdN}>{x.f.minutos || '—'}</td>
                        <td style={td}><b style={{ color: e.c }}>{e.l}</b>
                          {x.mensaje && ((e.g !== 'ok' && x.estado !== 'sin_decision') || x.mensaje.includes('(')) && <div style={sub}>{x.mensaje}</div>}</td>
                      </tr>
                    )
                  })}
                  {!vis.length && <tr><td colSpan={7} style={{ ...td, textAlign: 'center', color: 'var(--text-muted)' }}>Sin filas en este filtro.</td></tr>}
                </tbody>
              </table>
            </div>
          </>)}
        </div>

        <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div>{r && <button onClick={onResultado} style={btnSec}>Descargar resultado (Excel)</button>}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={onCerrar} disabled={trabajando} style={btnSec}>{listo ? 'Cerrar' : 'Cancelar'}</button>
            {!listo && imp.sim && (
              <button onClick={onAplicar} disabled={trabajando || nOk === 0} style={{ ...btnPri, opacity: trabajando || nOk === 0 ? 0.5 : 1 }}>
                {imp.paso === 'aplicando' ? 'Registrando…' : nOk ? `Registrar ${nOk} ${nOk === 1 ? 'decisión' : 'decisiones'}` : 'Nada que registrar'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Estilos ──────────────────────────────────────────────────────────────────
const caja = { background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12, marginBottom: 14, overflow: 'hidden' }
const cajaTit = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 14px', fontSize: 12.5, fontWeight: 700, borderBottom: '1px solid var(--border)', background: 'var(--bg-app)' }
const tabla = { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }
const th = { padding: '7px 10px', textAlign: 'left', fontSize: 10.5, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.04em', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)' }
const thN = { ...th, textAlign: 'right' }
const td = { padding: '7px 10px', verticalAlign: 'top', borderTop: '1px solid var(--border)' }
const tdN = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
const sub = { fontSize: 11, color: 'var(--text-muted)' }
const espera = { padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }
const aviso = c => ({ marginBottom: 10, padding: '9px 14px', borderRadius: 8, fontSize: 12.5, background: `${c}12`, border: `1px solid ${c}40`, borderLeft: `4px solid ${c}` })
const btnPri = { padding: '7px 14px', background: 'var(--accent)', color: 'white', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 700 }
const btnSec = { padding: '7px 12px', background: 'var(--bg-card)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 500 }
const btnMini = { padding: '4px 9px', background: 'transparent', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 7, cursor: 'pointer', fontSize: 12, marginLeft: 4 }
const chipSt = { padding: '4px 11px', borderRadius: 100, border: '1px solid var(--border)', background: 'transparent', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }
const stLink = { background: 'none', border: 'none', padding: 0, color: 'var(--accent)', cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'inherit' }
