// ═══════════════════════════════════════════════════════════════════════════
// BitacoraDias.jsx — Días de la bitácora: estado, justificación, plazo y aprobadores
// Outlet de Puertas · Módulo Logística
//
// Pedido del Director de Operaciones (29-12-2026), requerimientos 1, 2, 3, 5 y 7.
//   EstadoDelDia     en Bitácora › Día: si el día cuenta, hasta cuándo se envía y, para
//                    dirección, «Justificar día» o anular la justificación
//   DetalleMes       en Bitácora › Cumplimiento: día por día, con el Excel de respaldo
//   PlazoEnvio       hora del plazo vigente; dirección la cambia desde hoy en adelante
//   AprobadoresHHEE  control de quién autoriza las horas extra de cada persona
//
// Justificar, anular y cambiar el plazo: solo administración de Logística (Director de
// Operaciones y gerencia). La regla la impone la base (fn_log_bit_justificar,
// fn_log_bit_justificacion_anular, fn_log_bit_plazo_guardar); aquí solo no se muestra.
// Cada acción queda en la auditoría con quién y cuándo. Nada se borra.
//
// SQL: supabase/sql/2026-12-29_logistica_bitacora_calendario.sql
// ═══════════════════════════════════════════════════════════════════════════

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { supabase } from '../supabase'
import { DataGrid } from '../finanzas/conciliacion/DataGrid'
import {
  TIPOS_JUSTIFICACION, RESULTADOS, MIN_COMENTARIO, COLS_BITACORA, nomBodega, fDia, fPlazo, fHoraLocal, fInstante,
  estadoDia, filasBitacora, sePuedeJustificar, tieneReglasNuevas, fueEnviada, fuenteDia, errorBase,
} from './bitacoraDias.js'

const D = {
  navy:'#16213E', ink:'#1C1C1E', slate:'#6E6E73', line:'#DADADF', lineSoft:'#ECECEF',
  rojo:'#B42318', verde:'#1E7A44', ambar:'#B25E09', bgHead:'#F4F4F6',
}
const TONO = { ok:D.verde, warn:D.ambar, bad:D.rojo, neutro:D.slate }
const btn = v => ({
  fontFamily:'inherit', fontSize:11, fontWeight:700, letterSpacing:0.6, cursor:'pointer', padding:'7px 13px', borderRadius:3, whiteSpace:'nowrap',
  ...(v === 'solid' ? { background:D.navy, color:'#fff', border:`1px solid ${D.navy}` }
    : v === 'outline' ? { background:'#fff', color:D.navy, border:`1px solid ${D.line}` }
    : { background:'transparent', color:D.slate, border:'1px solid transparent' }),
})
const inp = { fontFamily:'inherit', fontSize:12.5, color:D.ink, background:'#fff', border:`1px solid ${D.line}`, borderRadius:3, padding:'7px 9px', boxSizing:'border-box' }
const rotulo = { fontSize:10.5, fontWeight:700, letterSpacing:0.8, color:D.slate, textTransform:'uppercase', marginBottom:8 }

// ── Ventana de diálogo ──────────────────────────────────────────────────────
function Dialogo({ titulo, sub, onCerrar, children, ocupado }) {
  const caja = useRef(null)
  useEffect(() => {
    const antes = document.activeElement
    caja.current?.querySelector('input, textarea, button')?.focus()
    const esc = e => { if (e.key === 'Escape' && !ocupado) onCerrar() }
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('keydown', esc); antes?.focus?.() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div onClick={() => !ocupado && onCerrar()} style={{ position:'fixed', inset:0, zIndex:400, background:'rgba(16,22,40,0.45)', display:'flex',
      alignItems:'center', justifyContent:'center', padding:16 }}>
      <div ref={caja} role="dialog" aria-modal="true" aria-label={titulo} onClick={e => e.stopPropagation()}
        style={{ background:'#fff', borderRadius:4, border:`1px solid ${D.line}`, width:560, maxWidth:'100%', maxHeight:'92vh', overflowY:'auto', padding:'18px 20px' }}>
        <div style={{ fontSize:15, fontWeight:800, color:D.ink }}>{titulo}</div>
        {sub && <div style={{ fontSize:12.5, color:D.slate, margin:'3px 0 14px' }}>{sub}</div>}
        {children}
      </div>
    </div>
  )
}
const Fallo = ({ children }) => children ? (
  <div role="alert" style={{ marginTop:10, padding:'8px 11px', borderRadius:3, fontSize:12, fontWeight:600, background:'#FCF3F1', color:D.rojo, lineHeight:1.45 }}>{children}</div>
) : null

// ── Justificar un día ───────────────────────────────────────────────────────
export function JustificarDia({ dia, onCerrar, onListo }) {
  const [tipo, setTipo] = useState(null)
  const [res, setRes] = useState(null)
  const [todas, setTodas] = useState(false)
  const [com, setCom] = useState('')
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const t = TIPOS_JUSTIFICACION.find(x => x.k === tipo)
  const largo = com.trim().length
  const listo = !!t && !!res && largo >= MIN_COMENTARIO

  const elegir = k => {
    const n = TIPOS_JUSTIFICACION.find(x => x.k === k)
    setTipo(k); setError('')
    setRes(r => (n.res.includes(r) ? r : n.res.length === 1 ? n.res[0] : null))
    if (!n.todas) setTodas(false)
  }
  async function guardar() {
    setOcupado(true); setError('')
    const { error: e } = await supabase.rpc('fn_log_bit_justificar', {
      p_fecha: dia.fecha, p_bodega: todas ? null : dia.sucursal_codigo, p_tipo: tipo, p_resultado: res, p_comentario: com.trim() })
    setOcupado(false)
    if (e) { setError(errorBase(e, 'No se pudo guardar la justificación.')); return }
    onListo()
  }
  const opcion = { display:'flex', gap:9, alignItems:'flex-start', padding:'7px 0', cursor:'pointer', fontSize:13, color:D.ink, lineHeight:1.4 }

  return (
    <Dialogo titulo="Justificar día" onCerrar={onCerrar} ocupado={ocupado}
      sub={`${nomBodega(dia.sucursal_codigo)} · ${fDia(dia.fecha, true)} · ${estadoDia(dia).texto}`}>
      <fieldset style={{ border:'none', padding:0, margin:'0 0 12px' }}>
        <legend style={{ ...rotulo, marginBottom:4 }}>Motivo</legend>
        {TIPOS_JUSTIFICACION.map(x => (
          <label key={x.k} style={opcion}>
            <input type="radio" name="jd-tipo" checked={tipo === x.k} onChange={() => elegir(x.k)} disabled={ocupado} style={{ marginTop:3 }}/>
            <span><strong style={{ fontWeight:700 }}>{x.l}</strong><span style={{ display:'block', fontSize:11.5, color:D.slate }}>{x.ayuda}</span></span>
          </label>
        ))}
      </fieldset>
      {t && (
        <fieldset style={{ border:'none', padding:0, margin:'0 0 12px' }}>
          <legend style={{ ...rotulo, marginBottom:4 }}>Resultado</legend>
          {Object.entries(RESULTADOS).filter(([k]) => t.res.includes(k)).map(([k, r]) => (
            <label key={k} style={opcion}>
              <input type="radio" name="jd-res" checked={res === k} onChange={() => { setRes(k); setError('') }} disabled={ocupado} style={{ marginTop:3 }}/>
              <span><strong style={{ fontWeight:700 }}>{r.l}</strong><span style={{ display:'block', fontSize:11.5, color:D.slate }}>{r.d}</span></span>
            </label>
          ))}
          {t.todas && (
            <label style={{ ...opcion, borderTop:`1px solid ${D.lineSoft}`, marginTop:4 }}>
              <input type="checkbox" checked={todas} onChange={e => setTodas(e.target.checked)} disabled={ocupado} style={{ marginTop:3 }}/>
              <span>Aplicar a las cuatro bodegas</span>
            </label>
          )}
        </fieldset>
      )}
      <label style={{ display:'block' }}>
        <span style={{ ...rotulo, display:'block', marginBottom:4 }}>Comentario</span>
        <textarea value={com} onChange={e => { setCom(e.target.value); setError('') }} disabled={ocupado} maxLength={500}
          placeholder="Qué pasó y cómo se supo" style={{ ...inp, width:'100%', minHeight:64, resize:'vertical', display:'block' }}/>
      </label>
      <div style={{ fontSize:11, color: largo >= MIN_COMENTARIO ? D.slate : D.ambar, marginTop:4, lineHeight:1.5 }}>
        {largo < MIN_COMENTARIO ? `Mínimo ${MIN_COMENTARIO} caracteres (van ${largo}). ` : ''}
        Queda tu nombre, la fecha y el motivo. La bitácora original no se borra y todavía se puede enviar: queda marcada «Regularizada».
      </div>
      <Fallo>{error}</Fallo>
      <div style={{ display:'flex', gap:8, justifyContent:'flex-end', marginTop:14, flexWrap:'wrap' }}>
        <button type="button" onClick={onCerrar} disabled={ocupado} style={btn('ghost')}>CANCELAR</button>
        <button type="button" onClick={guardar} disabled={!listo || ocupado} style={{ ...btn('solid'), opacity: listo && !ocupado ? 1 : 0.45, cursor: listo && !ocupado ? 'pointer' : 'not-allowed' }}>
          {ocupado ? 'GUARDANDO…' : 'GUARDAR JUSTIFICACIÓN'}
        </button>
      </div>
    </Dialogo>
  )
}

export function AnularJustificacion({ dia, onCerrar, onListo }) {
  const [mot, setMot] = useState('')
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const listo = mot.trim().length >= MIN_COMENTARIO
  async function anular() {
    setOcupado(true); setError('')
    const { error: e } = await supabase.rpc('fn_log_bit_justificacion_anular', { p_id: dia.justificacion_id, p_motivo: mot.trim() })
    setOcupado(false)
    if (e) { setError(errorBase(e, 'No se pudo anular la justificación.')); return }
    onListo()
  }
  return (
    <Dialogo titulo="Anular justificación" onCerrar={onCerrar} ocupado={ocupado}
      sub={`${nomBodega(dia.sucursal_codigo)} · ${fDia(dia.fecha, true)} · ${dia.justificacion_motivo}`}>
      <div style={{ fontSize:12.5, color:D.ink, lineHeight:1.5, marginBottom:10 }}>
        El día vuelve a contar como antes. La justificación no se borra: queda anulada con tu nombre y el motivo.
      </div>
      <label style={{ display:'block' }}>
        <span style={{ ...rotulo, display:'block', marginBottom:4 }}>Por qué se anula</span>
        <textarea value={mot} onChange={e => { setMot(e.target.value); setError('') }} disabled={ocupado} maxLength={500}
          style={{ ...inp, width:'100%', minHeight:56, resize:'vertical', display:'block' }}/>
      </label>
      <Fallo>{error}</Fallo>
      <div style={{ display:'flex', gap:8, justifyContent:'flex-end', marginTop:14, flexWrap:'wrap' }}>
        <button type="button" onClick={onCerrar} disabled={ocupado} style={btn('ghost')}>CANCELAR</button>
        <button type="button" onClick={anular} disabled={!listo || ocupado} style={{ ...btn('solid'), opacity: listo && !ocupado ? 1 : 0.45 }}>
          {ocupado ? 'ANULANDO…' : 'ANULAR JUSTIFICACIÓN'}
        </button>
      </div>
    </Dialogo>
  )
}

// ── Estado del día (Bitácora › Día) ─────────────────────────────────────────
export function EstadoDelDia({ dia, esDir, onCambio }) {
  const [dlg, setDlg] = useState(null)
  if (!dia) return null
  const e = estadoDia(dia), nuevas = tieneReglasNuevas(dia)
  const operativo = dia.estado_registro !== 'NO_OPERATIVO'
  const sub = []
  if (fueEnviada(dia)) sub.push(`Enviada el ${fHoraLocal(dia.enviado_local)}${dia.enviado_por_nombre ? ` por ${dia.enviado_por_nombre}` : ''}`)
  if (operativo && dia.estado_registro === 'EN_PLAZO') sub.push(`Se puede enviar a tiempo hasta el ${fPlazo(dia.plazo_local)}`)
  else if (operativo) sub.push(`Plazo: ${fPlazo(dia.plazo_local)}`)
  if (!operativo && fuenteDia(dia)) sub.push(`Según: ${fuenteDia(dia).toLowerCase()}`)
  const cerrar = () => setDlg(null)
  const listo = () => { setDlg(null); onCambio?.() }

  return (
    <div style={{ display:'flex', gap:14, alignItems:'center', flexWrap:'wrap', padding:'9px 14px', marginBottom:12, borderRadius:4,
      background:'#fff', border:`1px solid ${D.line}`, borderLeft:`3px solid ${TONO[e.tono]}` }}>
      <div style={{ flex:'1 1 320px', minWidth:0 }}>
        <div style={{ fontSize:13, fontWeight:700, color: e.tono === 'neutro' ? D.ink : TONO[e.tono] }}>{e.texto}</div>
        {sub.length > 0 && <div style={{ fontSize:11.5, color:D.slate, marginTop:2 }}>{sub.join(' · ')}</div>}
        {dia.justificacion_motivo && (
          <div style={{ fontSize:12, color:D.ink, marginTop:4, lineHeight:1.45 }}>
            <strong>{RESULTADOS[dia.justificacion_resultado]?.hecho || 'Justificado'}:</strong> {dia.justificacion_comentario || dia.justificacion_motivo}
            <span style={{ color:D.slate }}> — {[dia.justificado_por, fInstante(dia.justificado_at)].filter(Boolean).join(', ')}</span>
          </div>
        )}
      </div>
      {esDir && nuevas && sePuedeJustificar(dia) && (
        <button type="button" onClick={() => setDlg('justificar')} style={btn('outline')}
          title="Solo Director de Operaciones y gerencia. Queda registrado quién, cuándo y por qué.">JUSTIFICAR DÍA</button>
      )}
      {esDir && nuevas && dia.justificacion_id && (
        <button type="button" onClick={() => setDlg('anular')} style={btn('ghost')}>ANULAR JUSTIFICACIÓN</button>
      )}
      {dlg === 'justificar' && <JustificarDia dia={dia} onCerrar={cerrar} onListo={listo}/>}
      {dlg === 'anular' && <AnularJustificacion dia={dia} onCerrar={cerrar} onListo={listo}/>}
    </div>
  )
}

// ── Detalle del mes, con el Excel de respaldo (Bitácora › Cumplimiento) ─────
export function DetalleMes({ rows, bodega, mes, esDir, onAbrir, onCambio }) {
  const [sel, setSel] = useState(null)
  const [dlg, setDlg] = useState(null)
  const filas = useMemo(() => filasBitacora((rows || []).filter(r => !bodega || r.sucursal_codigo === bodega)), [rows, bodega])
  const act = filas.find(f => f.id === sel)?.origen || null
  const cols = useMemo(() => COLS_BITACORA.map(c => c.key !== 'est' ? c : {
    ...c, render: f => <span title={f.est} style={{ color:TONO[f.tono], fontWeight: f.tono === 'neutro' ? 500 : 700 }}>{f.est}</span>,
  }), [])
  const cerrar = () => setDlg(null)
  const listo = () => { setDlg(null); onCambio?.() }

  return (
    <div style={{ height: Math.min(560, 130 + filas.length * 31), minHeight:220, marginBottom:20 }}>
      <DataGrid title={`Día por día · ${bodega ? nomBodega(bodega) : 'todas las bodegas'}`} columns={cols} rows={filas} getRowId={f => f.id}
        selectedId={sel} onRowClick={f => setSel(f.id === sel ? null : f.id)} exportName={`bitacora_${bodega || 'todas'}_${mes}`} emptyText="Sin días en el período."
        toolbar={act ? (
          <span style={{ display:'inline-flex', gap:6, alignItems:'center', flexWrap:'wrap' }}>
            <span style={{ fontSize:12, fontWeight:700, color:D.ink }}>{fDia(act.fecha)}</span>
            <button type="button" onClick={() => onAbrir(act.sucursal_codigo, act.fecha)} style={{ ...btn('outline'), padding:'4px 10px' }}>ABRIR DÍA</button>
            {esDir && sePuedeJustificar(act) && <button type="button" onClick={() => setDlg('justificar')} style={{ ...btn('solid'), padding:'4px 10px' }}>JUSTIFICAR DÍA</button>}
            {esDir && act.justificacion_id && <button type="button" onClick={() => setDlg('anular')} style={{ ...btn('ghost'), padding:'4px 10px' }}>ANULAR JUSTIFICACIÓN</button>}
          </span>
        ) : <span style={{ fontSize:11.5, color:D.slate }}>Elige un día para abrirlo{esDir ? ' o justificarlo' : ''}</span>}/>
      {dlg === 'justificar' && act && <JustificarDia dia={act} onCerrar={cerrar} onListo={listo}/>}
      {dlg === 'anular' && act && <AnularJustificacion dia={act} onCerrar={cerrar} onListo={listo}/>}
    </div>
  )
}

// ── Plazo de envío ──────────────────────────────────────────────────────────
const hoyCL = () => new Date().toLocaleDateString('en-CA', { timeZone:'America/Santiago' })
const fDMA = f => f ? `${f.slice(8, 10)}-${f.slice(5, 7)}-${f.slice(0, 4)}` : ''
const reglaTxt = p => `${String(p.hora).slice(0, 5)} del ${p.dia === 'OPERACION' ? 'día de operación siguiente' : 'día siguiente'}`

export function PlazoEnvio({ esDir, flash, onCambio }) {
  const [plazos, setPlazos] = useState(null)
  const [edit, setEdit] = useState(null)          // { hora, desde }
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const cargar = useCallback(async () => {
    const { data, error: e } = await supabase.from('log_bit_plazos').select('desde, hora, dia, creado_nombre').order('desde', { ascending:false })
    setPlazos(e ? null : (data || []))
  }, [])
  useEffect(() => { cargar() }, [cargar])
  if (!plazos?.length) return null
  const hoy = hoyCL()
  const vigente = plazos.find(p => p.desde <= hoy) || plazos[plazos.length - 1]
  const futuro = plazos.filter(p => p.desde > hoy)

  async function guardar() {
    setOcupado(true); setError('')
    const { error: e } = await supabase.rpc('fn_log_bit_plazo_guardar', { p_hora: edit.hora, p_desde: edit.desde })
    setOcupado(false)
    if (e) { setError(errorBase(e, 'No se pudo cambiar el plazo.')); return }
    setEdit(null); flash?.('ok', 'Plazo actualizado.'); cargar(); onCambio?.()
  }
  return (
    <>
      <div style={rotulo}>Plazo de envío</div>
      <div style={{ border:`1px solid ${D.line}`, borderRadius:4, background:'#fff', padding:'12px 14px', marginBottom:20 }}>
        <div style={{ display:'flex', gap:12, alignItems:'center', flexWrap:'wrap' }}>
          <div style={{ flex:'1 1 300px', fontSize:13, color:D.ink }}>
            <strong>{reglaTxt(vigente)}</strong>
            <span style={{ color:D.slate }}>, para bitácoras desde el {fDMA(vigente.desde)}. Se saltan domingos, feriados y días sin operación de cada bodega.</span>
            {futuro.map(p => <div key={p.desde} style={{ fontSize:12, color:D.ambar, marginTop:3 }}>Desde el {fDMA(p.desde)}: {reglaTxt(p)}</div>)}
          </div>
          {esDir && !edit && <button type="button" onClick={() => { setError(''); setEdit({ hora:String(vigente.hora).slice(0, 5), desde:hoy }) }} style={btn('outline')}>CAMBIAR HORA</button>}
        </div>
        {edit && (
          <div style={{ display:'flex', gap:10, alignItems:'flex-end', flexWrap:'wrap', marginTop:12, paddingTop:12, borderTop:`1px solid ${D.lineSoft}` }}>
            <label style={{ fontSize:11.5, color:D.slate }}>Hora<br/>
              <input type="time" value={edit.hora} onChange={e => setEdit({ ...edit, hora:e.target.value })} disabled={ocupado} style={inp}/></label>
            <label style={{ fontSize:11.5, color:D.slate }}>Para bitácoras desde<br/>
              <input type="date" value={edit.desde} min={hoy} onChange={e => setEdit({ ...edit, desde:e.target.value })} disabled={ocupado} style={inp}/></label>
            <button type="button" onClick={guardar} disabled={ocupado || !edit.hora || !edit.desde} style={btn('solid')}>{ocupado ? 'GUARDANDO…' : 'GUARDAR'}</button>
            <button type="button" onClick={() => setEdit(null)} disabled={ocupado} style={btn('ghost')}>CANCELAR</button>
            <div style={{ flexBasis:'100%', fontSize:11.5, color:D.slate }}>Los días anteriores se siguen midiendo con el plazo que tenían.</div>
          </div>
        )}
        <Fallo>{error}</Fallo>
      </div>
    </>
  )
}

// ── Quién autoriza las horas extra de cada persona ──────────────────────────
const ETQ_APROB = {
  OK:['Correcto', 'ok'], SIN_APROBADOR:['Sin aprobador', 'bad'], SIN_FICHA:['Sin ficha en Personas', 'bad'],
  DOS_APROBADORES:['Dos aprobadores', 'warn'], OTRO_APROBADOR:['No es la jefatura de la bodega', 'warn'], DOS_FICHAS:['Dos fichas activas', 'warn'],
}
export function AprobadoresHHEE({ bodegas, esDir }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [empresa, setEmpresa] = useState(false)
  const [todos, setTodos] = useState(false)
  const claves = bodegas.map(b => b.k).join(',')

  useEffect(() => {
    let vivo = true
    ;(async () => {
      setRows(null); setError('')
      const lote = esDir ? [{ p_bodega:null, p_todos:empresa }] : claves.split(',').filter(Boolean).map(k => ({ p_bodega:k, p_todos:false }))
      const res = await Promise.all(lote.map(a => supabase.rpc('fn_log_bit_aprobadores', a)))
      if (!vivo) return
      const falla = res.find(r => r.error)
      if (falla) { setError(errorBase(falla.error, 'No se pudo leer el control de aprobadores.')); setRows([]); return }
      setRows(res.flatMap(r => r.data || []))
    })()
    return () => { vivo = false }
  }, [claves, esDir, empresa])

  const malas = (rows || []).filter(r => r.estado !== 'OK')
  const filas = (todos ? (rows || []) : malas).map((r, i) => ({ ...r, id:`${r.bodega || 'x'}-${r.clave}-${i}`, suc: r.bodega ? nomBodega(r.bodega) : 'Fuera de bodega', etq: ETQ_APROB[r.estado]?.[0] || r.estado }))
  const cols = [
    { key:'suc', label:'Bodega', width:120 }, { key:'nombre', label:'Trabajador', width:230 }, { key:'cargo', label:'Cargo', width:170 },
    { key:'etq', label:'Estado', width:170, render: f => <span style={{ color:TONO[ETQ_APROB[f.estado]?.[1] || 'neutro'], fontWeight:700 }}>{f.etq}</span> },
    { key:'aprobador', label:'Autoriza hoy', width:150 }, { key:'aprobador_organigrama', label:'Según organigrama', width:150 },
    { key:'aprobador_usuario', label:'Según su línea de reporte', width:160 }, { key:'jefatura_bodega', label:'Jefatura de la bodega', width:150 },
    { key:'detalle', label:'Qué corregir', width:330 },
  ]
  // Sin el SQL aplicado no hay nada que mostrar
  if (error && /SQL del 29-12/.test(error)) return null
  return (
    <>
      <div style={rotulo}>Quién autoriza las horas extra</div>
      <div style={{ fontSize:12, color:D.slate, margin:'-4px 0 8px', lineHeight:1.5 }}>
        Cada persona en turno debe tener como aprobador a la jefatura de su bodega. El cargo se corrige en Personas › Organigrama;
        la línea de reporte, en Proyectos › Organigrama.
      </div>
      <Fallo>{error}</Fallo>
      <div style={{ height: filas.length ? Math.min(520, 116 + filas.length * 32) : 176, marginBottom:20 }}>
        <DataGrid title={rows === null ? 'Revisando…' : malas.length ? `${malas.length} por corregir` : 'Todos tienen aprobador'} columns={cols} rows={filas} getRowId={f => f.id}
          loading={rows === null} exportName="aprobadores_horas_extra" emptyText="Ninguna persona por corregir."
          toolbar={<span style={{ display:'inline-flex', gap:14, alignItems:'center', fontSize:12, color:D.ink, flexWrap:'wrap' }}>
            <label style={{ display:'inline-flex', gap:6, alignItems:'center', cursor:'pointer' }}><input type="checkbox" checked={todos} onChange={e => setTodos(e.target.checked)}/>Ver también los correctos</label>
            {esDir && <label style={{ display:'inline-flex', gap:6, alignItems:'center', cursor:'pointer' }}><input type="checkbox" checked={empresa} onChange={e => setEmpresa(e.target.checked)}/>Toda la empresa</label>}
          </span>}/>
      </div>
    </>
  )
}
