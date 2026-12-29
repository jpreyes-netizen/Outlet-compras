// src/rrhh/asistencia/config/AsisConfigHorarios.jsx
// Horario oficial de cada sucursal por día de la semana (22-12-2026, pedido de la
// Dirección de Operaciones). Es uno solo: con él se calculan atrasos y horas extra
// (v_asis_horario_efectivo) y lo lee la Planificación de turnos y tareas de Logística.
// Se cambia de una vez para varias sucursales y días; lo anterior queda en el historial.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../../../supabase'
import { traerTodasRes } from '../lib/paginar'
import { DIAS, reglaVigente, turnoHabitual, conOtroTurno, problemaHorario, textoDias, sumarDias, diaDe, colacionMin } from '../lib/horarios'

const hoyCL = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' })
const fF = f => (f ? String(f).slice(0, 10).split('-').reverse().join('-') : '—')
const hm = t => String(t || '').slice(0, 5)
const alternar = (l, v) => (l.includes(v) ? l.filter(x => x !== v) : [...l, v])
const lunesSiguiente = f => sumarDias(f, 8 - diaDe(f))

export function AsisConfigHorarios({ cu }) {
  const hoy = hoyCL()
  const [sucs, setSucs] = useState([])
  const [reglas, setReglas] = useState(null)
  const [turnos, setTurnos] = useState([])          // turnos de Workera de las últimas 3 semanas
  const [nombres, setNombres] = useState({})
  const [fecha, setFecha] = useState(hoy)
  const [f, setF] = useState({ sucursales: [], dias: [], entrada: '09:00', salida: '18:30', desde: lunesSiguiente(hoy), nota: '' })
  const [fuera, setFuera] = useState([])            // trabajadores que mantienen su turno
  const [fin, setFin] = useState(null)              // {id, hasta} mientras se termina una regla
  const [msg, setMsg] = useState(null)
  const [ocupado, setOcupado] = useState(false)

  const cargar = useCallback(async () => {
    const [s, r, t, e] = await Promise.all([
      supabase.from('sucursales').select('id,nombre').neq('id', 'suc-web').order('nombre'),
      supabase.from('asis_turno_reglas').select('*').order('vigente_desde', { ascending: false }).order('id', { ascending: false }),
      traerTodasRes(() => supabase.from('asis_horarios_esperados').select('id,cod_contaline,sucursal_id,fecha,entrada_esperada,salida_esperada').gte('fecha', sumarDias(hoyCL(), -21)).lte('fecha', hoyCL()), ['id']),
      supabase.from('rrhh_empleados').select('cod_contaline,nombre'),
    ])
    const error = s.error || r.error || t.error
    if (error) setMsg({ tipo: 'error', txt: error.message })
    setSucs(s.data || []); setReglas(r.data || []); setTurnos(t.data || []); setNombres(Object.fromEntries((e.data || []).map(x => [x.cod_contaline, x.nombre])))
  }, [])
  useEffect(() => { cargar().catch(e => { setReglas([]); setMsg({ tipo: 'error', txt: e.message }) }) }, [cargar])

  const nomSuc = id => sucs.find(s => s.id === id)?.nombre || id
  const nomTrab = c => nombres[c] || `Código ${c}`
  const habitual = useMemo(() => turnoHabitual(turnos), [turnos])
  const otros = useMemo(() => conOtroTurno(turnos, f).sort((a, b) => String(nombres[a.cod]).localeCompare(String(nombres[b.cod]), 'es')), [turnos, f, nombres])
  const problema = problemaHorario(f, hoy)
  const poner = x => { setF(p => ({ ...p, ...x })); setMsg(null) }

  async function guardar() {
    if (problema) return
    setOcupado(true)
    try {
      const { error } = await supabase.from('asis_turno_reglas').insert({
        nombre: `Horario ${f.sucursales.map(nomSuc).join(', ')}`.slice(0, 120), sucursales: f.sucursales, dias: f.dias, entrada: f.entrada, salida: f.salida, vigente_desde: f.desde,
        excepto: fuera.filter(c => otros.some(o => o.cod === c)), activo: true, nota: f.nota.trim() || null, creado_por: cu?.nombre || null,
      })
      if (error) throw error
      setMsg({ tipo: 'ok', txt: `Guardado: ${f.sucursales.map(nomSuc).join(', ')}, ${textoDias(f.dias)} de ${f.entrada} a ${f.salida}, desde el ${fF(f.desde)}.` })
      setF(p => ({ ...p, sucursales: [], dias: [], nota: '' })); setFuera([]); setFecha(f.desde > hoy ? f.desde : hoy)
      await cargar()
    } catch (e) { setMsg({ tipo: 'error', txt: /row-level security/i.test(e.message) ? 'Solo un administrador o Gestión de Personas puede cambiar los horarios.' : e.message }) } finally { setOcupado(false) }
  }
  async function terminar(r) {
    setOcupado(true)
    const futura = String(r.vigente_desde).slice(0, 10) > hoy, quien = `${futura ? 'Anulado' : 'Terminado'} por ${cu?.nombre || 'usuario'} el ${fF(hoy)}`
    const cambios = { nota: [r.nota, quien].filter(Boolean).join(' · '), updated_at: new Date().toISOString(), ...(futura ? { activo: false } : { vigente_hasta: fin.hasta }) }
    const { data, error } = await supabase.from('asis_turno_reglas').update(cambios).eq('id', r.id).select('id')
    setMsg(error ? { tipo: 'error', txt: error.message } : !data?.length ? { tipo: 'error', txt: 'Solo un administrador o Gestión de Personas puede cambiar los horarios.' } : { tipo: 'ok', txt: futura ? 'El horario se anuló antes de empezar.' : `El horario rige hasta el ${fF(fin.hasta)}. Después vuelve el anterior o, si no hay, el de Workera.` })
    setFin(null); await cargar(); setOcupado(false)
  }

  if (reglas === null) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>Cargando...</div>
  const dias = DIAS.slice(0, 6)
  return (
    <div>
      <h2 style={{ fontSize: 22, fontWeight: 700, margin: '0 0 4px 0' }}>Horarios</h2>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: '0 0 16px 0', maxWidth: 760, lineHeight: 1.5 }}>
        Horario oficial de cada sucursal. Con él se calculan atrasos y horas extra, y es el que muestra la planificación de turnos de Logística. Donde no hay horario oficial, rige el turno de cada persona en Workera.
      </p>
      {msg && <div role="status" style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 8, border: '1px solid', fontSize: 13, fontWeight: 600, color: msg.tipo === 'ok' ? '#1E7A44' : '#B42318', background: msg.tipo === 'ok' ? '#1E7A4414' : '#B4231814', borderColor: msg.tipo === 'ok' ? '#1E7A4440' : '#B4231840' }}>{msg.txt}</div>}

      <section style={caja}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
          <strong style={{ fontSize: 14 }}>Horario vigente</strong>
          <label style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>al <input type="date" value={fecha} onChange={e => e.target.value && setFecha(e.target.value)} style={inp} /></label>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 720 }}>
            <thead><tr><th style={th}>Sucursal</th>{dias.map(([k, l]) => <th key={k} style={th}>{l}</th>)}</tr></thead>
            <tbody>{sucs.map(s => (
              <tr key={s.id}><td style={{ ...td, fontWeight: 700 }}>{s.nombre}</td>
                {dias.map(([k]) => { const r = reglaVigente(reglas, s.id, k, fecha), h = !r && habitual.get(`${s.id}|${k}`); return (
                  <td key={k} style={td}>{r || h ? (
                    <button type="button" title="Usar como base para un cambio" onClick={() => { const [a, b] = r ? [hm(r.entrada), hm(r.salida)] : h.t.split('–'); poner({ sucursales: [s.id], dias: [k], entrada: a, salida: b }) }} style={celda}>
                      <strong>{r ? `${hm(r.entrada)} a ${hm(r.salida)}` : h.t.replace('–', ' a ')}</strong><span style={{ display: 'block', fontSize: 11, color: r ? '#175CD3' : 'var(--text-muted)' }}>{r ? 'Oficial' : `Workera · ${h.n === 1 ? '1 persona' : `${h.n} personas`}`}{r?.excepto?.length ? ` · ${r.excepto.length} con otro turno` : ''}</span>
                    </button>) : <span style={{ color: 'var(--text-muted)' }}>—</span>}</td>) })}
              </tr>))}</tbody>
          </table>
        </div>
      </section>

      <section style={{ ...caja, borderColor: '#175CD360' }}>
        <strong style={{ fontSize: 14 }}>Cambiar horario</strong>
        <div style={eti}>Sucursales</div>
        <div style={fila}>{sucs.map(s => <button key={s.id} type="button" aria-pressed={f.sucursales.includes(s.id)} onClick={() => poner({ sucursales: alternar(f.sucursales, s.id) })} style={op(f.sucursales.includes(s.id))}>{s.nombre}</button>)}</div>
        <div style={eti}>Días</div>
        <div style={fila}>{dias.map(([k, l]) => <button key={k} type="button" aria-pressed={f.dias.includes(k)} onClick={() => poner({ dias: alternar(f.dias, k).sort() })} style={op(f.dias.includes(k))}>{l}</button>)}
          <button type="button" onClick={() => poner({ dias: [1, 2, 3, 4] })} style={enlace}>Lun a Jue</button><button type="button" onClick={() => poner({ dias: [1, 2, 3, 4, 5] })} style={enlace}>Lun a Vie</button></div>
        <div style={{ ...fila, alignItems: 'end', marginTop: 12 }}>
          <label style={lab}>Entrada<input type="time" step={900} value={f.entrada} onChange={e => poner({ entrada: e.target.value })} style={inp} /></label>
          <label style={lab}>Salida<input type="time" step={900} value={f.salida} onChange={e => poner({ salida: e.target.value })} style={inp} /></label>
          <label style={lab}>Rige desde<input type="date" value={f.desde} onChange={e => poner({ desde: e.target.value })} style={inp} /></label>
          <label style={{ ...lab, flex: '1 1 220px' }}>Nota (opcional)<input value={f.nota} maxLength={200} onChange={e => poner({ nota: e.target.value })} style={{ ...inp, width: '100%' }} /></label>
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 8 }}>Colación: {colacionMin(f.entrada, f.salida) ? '1 hora, que se descuenta en turnos de más de 6 horas.' : 'no se descuenta en turnos de hasta 6 horas.'}</div>
        {f.desde && f.desde <= hoy && !problema && <div style={aviso}>Se recalculan los atrasos y las horas extra desde el {fF(f.desde)}.</div>}
        {f.sucursales.length > 0 && f.dias.length > 0 && otros.length > 0 && <div style={{ ...aviso, color: 'var(--text)' }}>
          <strong style={{ color: '#B25E09' }}>{otros.length === 1 ? '1 persona tiene' : `${otros.length} personas tienen`} otro turno en Workera.</strong> Marca a quienes lo mantienen; el resto pasa al horario nuevo.
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(250px,1fr))', gap: '4px 14px', marginTop: 8 }}>{otros.map(o => <label key={o.cod} style={{ fontSize: 12.5, display: 'flex', gap: 7, alignItems: 'center' }}><input type="checkbox" checked={fuera.includes(o.cod)} onChange={() => setFuera(l => alternar(l, o.cod))} />{nomTrab(o.cod)} <span style={{ color: 'var(--text-muted)' }}>{o.turno.replace('–', ' a ')}</span></label>)}</div>
        </div>}
        <div style={{ ...fila, marginTop: 14, alignItems: 'center' }}><button type="button" disabled={!!problema || ocupado} onClick={guardar} style={{ ...pri, opacity: problema || ocupado ? 0.5 : 1, cursor: problema || ocupado ? 'not-allowed' : 'pointer' }}>{ocupado ? 'Guardando...' : 'Guardar horario'}</button><span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{problema || `${f.sucursales.map(nomSuc).join(', ')} · ${textoDias(f.dias)} de ${f.entrada} a ${f.salida} desde el ${fF(f.desde)}`}</span></div>
      </section>

      <section style={caja}>
        <strong style={{ fontSize: 14 }}>Historial</strong>
        <div style={{ overflowX: 'auto', marginTop: 8 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
            <thead><tr>{['Sucursales', 'Días', 'Horario', 'Rige', 'Registró', ''].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
            <tbody>{reglas.map(r => { const futura = String(r.vigente_desde).slice(0, 10) > hoy, terminada = !r.activo || (r.vigente_hasta && String(r.vigente_hasta).slice(0, 10) < hoy); return (
              <tr key={r.id} style={{ opacity: terminada ? 0.6 : 1 }}>
                <td style={{ ...td, fontWeight: 600 }}>{(r.sucursales || []).map(nomSuc).join(', ')}{r.nota && <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400, marginTop: 2, maxWidth: 360 }}>{r.nota}</div>}</td>
                <td style={td}>{textoDias(r.dias)}</td><td style={{ ...td, fontWeight: 700, whiteSpace: 'nowrap' }}>{hm(r.entrada)} a {hm(r.salida)}</td>
                <td style={td}>{!r.activo ? 'Anulado' : <>desde {fF(r.vigente_desde)}{r.vigente_hasta ? <><br />hasta {fF(r.vigente_hasta)}</> : ''}</>}{r.excepto?.length ? <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Salvo {r.excepto.map(nomTrab).join(', ')}</div> : null}</td>
                <td style={{ ...td, fontSize: 12, color: 'var(--text-muted)' }}>{r.creado_por || '—'}<br />{r.created_at ? new Date(r.created_at).toLocaleString('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' }) : ''}</td>
                <td style={{ ...td, textAlign: 'right' }}>{!terminada && !r.vigente_hasta && (fin?.id === r.id ? <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>{!futura && <label style={{ fontSize: 12 }}>último día <input type="date" min={sumarDias(hoy, -31) > String(r.vigente_desde).slice(0, 10) ? sumarDias(hoy, -31) : String(r.vigente_desde).slice(0, 10)} value={fin.hasta} onChange={e => setFin({ id: r.id, hasta: e.target.value })} style={inp} /></label>}<button type="button" disabled={ocupado || !fin.hasta} onClick={() => terminar(r)} style={{ ...sec, color: '#B42318', borderColor: '#B42318' }}>Confirmar</button><button type="button" onClick={() => setFin(null)} style={sec}>Cancelar</button></span>
                  : <button type="button" onClick={() => setFin({ id: r.id, hasta: hoy })} style={sec}>{futura ? 'Anular' : 'Terminar'}</button>)}</td>
              </tr>) })}
              {!reglas.length && <tr><td style={{ ...td, color: 'var(--text-muted)' }} colSpan={6}>Todavía no hay horarios oficiales: rige Workera.</td></tr>}</tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

const caja = { background: 'var(--bg-surface)', border: '1.5px solid var(--border)', borderRadius: 12, padding: 16, marginBottom: 16 }
const th = { padding: '8px 10px', textAlign: 'left', fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }
const td = { padding: '8px 10px', fontSize: 13, borderBottom: '1px solid var(--border)', verticalAlign: 'top' }
const inp = { padding: '7px 10px', border: '1.5px solid #85858C', borderRadius: 8, fontSize: 13, background: '#fff', color: '#1C1C1E', fontFamily: 'inherit', boxSizing: 'border-box' }
const lab = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }
const eti = { fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', margin: '12px 0 6px' }
const fila = { display: 'flex', gap: 8, flexWrap: 'wrap' }
const op = on => ({ padding: '7px 13px', borderRadius: 8, border: `1.5px solid ${on ? '#175CD3' : '#85858C'}`, background: on ? '#175CD3' : '#fff', color: on ? '#fff' : '#1C1C1E', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' })
const enlace = { border: 'none', background: 'none', color: '#175CD3', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline' }
const celda = { border: 'none', background: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, minHeight: 0, color: 'inherit', whiteSpace: 'nowrap' }
const pri = { padding: '9px 16px', background: '#175CD3', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }
const sec = { padding: '6px 11px', background: '#fff', color: '#1C1C1E', border: '1.5px solid #85858C', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }
const aviso = { marginTop: 10, padding: '10px 12px', borderRadius: 8, background: '#B25E0912', border: '1px solid #B25E0940', color: '#B25E09', fontSize: 12.5, lineHeight: 1.5 }
