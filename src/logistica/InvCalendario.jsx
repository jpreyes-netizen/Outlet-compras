// ═══════════════════════════════════════════════════════════════════
// InvCalendario.jsx — Planificación de inventarios por fecha exacta (F12)
// Outlet de Puertas · Módulo Logística
// Calendario del mes y lista, por bodega, categoría y tipo. Cada conteo muestra si
// se hizo, con qué documento y si fue a tiempo. Desde aquí se crea el documento con
// los datos del plan. Edita el plan un administrador.
// ═══════════════════════════════════════════════════════════════════
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { agruparPlan, enlazar, estadoEvento, ESTADO_PLAN, TIPOS_PLAN, cumplimiento, semanasMes, proponerPlan, diasDeConteo, sumarDias } from './invPlan.js'
import { tipoConteo, TIPO_INV } from './invAlcance.js'
import { seInventaria } from './invPlanillas.js'
import { fechaInventario } from './invEri.js'
import { hoyCL, fechaCL } from './invFecha.js'
import InvRebajas from './InvRebajas.jsx'
import { C, S, Boton, Aviso, plur, fN, useAngosto, descargarExcel } from './invUi.jsx'

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']
const DIAS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']
const diaSem = f => ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][new Date(f + 'T12:00:00Z').getUTCDay()]
const faltaSql = e => (/column|schema cache/i.test(e?.message || '') ? 'Falta aplicar la actualización de la base de datos del paquete 3.' : e?.message)
const vacio = { fecha: '', bodegas: [], tipo: 'CICLICO', cats: [], responsable: '', horario: '', nota: '' }

const corto = c => String(c || '').replace('_', ' ').toUpperCase()   // en el celular: LG, MP, CD MP

function Etiqueta({ e, nom, chico, onClick, hoy }) {
  const st = ESTADO_PLAN[estadoEvento(e, hoy)]
  return (
    <button type="button" onClick={onClick} title={`${nom(e.sucursal)} · ${e.categorias.join(', ') || TIPOS_PLAN[e.tipo]} · ${st.l}`} style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', borderLeft: `4px solid ${st.c}`, background: st.c + '12', borderRadius: 6, padding: chico ? '3px 5px' : '5px 7px', marginBottom: 4, cursor: 'pointer', fontFamily: 'inherit', fontSize: chico ? 10 : 11.5, lineHeight: 1.3, color: C.ink, overflow: 'hidden' }}>
      <strong style={{ display: 'block', color: st.c }}>{chico ? corto(e.sucursal) : nom(e.sucursal)}</strong>{!chico && (e.tipo === 'CICLICO' ? e.categorias.join(', ') : TIPOS_PLAN[e.tipo])}
    </button>
  )
}

export default function InvCalendario({ cu, sucs = [], inventarios = [], puedeCrear = false, esAdmin = false, bodegaFija = null, onNuevo, onAbrir }) {
  const hoy = hoyCL(), chico = useAngosto()
  const [mes, setMes] = useState({ y: Number(hoy.slice(0, 4)), m: Number(hoy.slice(5, 7)) - 1 })
  const [vista, setVista] = useState(chico ? 'lista' : 'mes')
  const [bodega, setBodega] = useState(bodegaFija || '')
  const [filas, setFilas] = useState(null)
  const [sel, setSel] = useState(null)              // clave del conteo abierto
  const [form, setForm] = useState(null)            // alta o edición: {...vacio, clave?}
  const [catsMaestro, setCatsMaestro] = useState(null)
  const [prop, setProp] = useState(null)
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [libres, setLibres] = useState({})          // días en que la empresa no opera: { fecha: nombre }
  const nom = useCallback(c => sucs.find(s => s.codigo === c)?.nombre || c, [sucs])

  const cargar = useCallback(async () => {
    try { setFilas(await traerTodas(() => supabase.from('log_plan_inventarios').select('*').gte('fecha_inicio', `${mes.y - 1}-12-01`).lte('fecha_inicio', `${mes.y + 1}-03-31`), ['id'])) }
    catch (e) { setFilas([]); setMsg('❌ ' + e.message) }
  }, [mes.y])
  useEffect(() => { cargar() }, [cargar])
  useEffect(() => {
    supabase.from('feriados').select('fecha,nombre').eq('opera', false).gte('fecha', `${mes.y - 1}-12-01`).lte('fecha', `${mes.y + 1}-03-31`)
      .then(({ data }) => setLibres(Object.fromEntries((data || []).map(x => [String(x.fecha).slice(0, 10), x.nombre || 'Feriado']))), () => {})
  }, [mes.y])
  useEffect(() => {
    if (!(form || prop) || catsMaestro) return
    traerTodas(() => supabase.from('log_productos').select('sku,tipo_producto,sucursal_codigo,stock_actual,precio_costo').eq('activo', true).in('sucursal_codigo', sucs.map(s => s.codigo)), ['sucursal_codigo', 'sku'])
      .then(setCatsMaestro).catch(() => setCatsMaestro([]))
  }, [form, prop, catsMaestro, sucs])

  const { eventos, fueraDePlan } = useMemo(() => enlazar(agruparPlan(filas || []), inventarios), [filas, inventarios])
  const enBodega = x => !bodega || (x.sucursal || x.sucursal_codigo) === bodega
  const evs = eventos.filter(enBodega)
  const semanas = semanasMes(mes.y, mes.m), ini = `${mes.y}-${String(mes.m + 1).padStart(2, '0')}-01`, fin = semanas.flat().filter(d => d.mes).at(-1).f
  const noOpera = f => libres[f] || (f && diaSem(f) === 'domingo' ? 'Domingo' : '')
  const extras = fueraDePlan.filter(enBodega).map(i => ({ f: fechaInventario(i) || String(i.fecha_planificada || '').slice(0, 10), i }))
  const abierto = eventos.find(e => e.clave === sel)
  const evLista = evs.filter(e => e.fecha >= ini).slice(0, 80)
  const cump = cumplimiento(evs, hoy, { desde: ini, hasta: fin }), cumpAnio = cumplimiento(evs, hoy, { desde: `${mes.y}-01-01`, hasta: `${mes.y}-12-31` })
  const mover = d => setMes(p => { const x = new Date(Date.UTC(p.y, p.m + d, 1)); return { y: x.getUTCFullYear(), m: x.getUTCMonth() } })
  const catsForm = useMemo(() => [...new Set((catsMaestro || []).filter(p => !form?.bodegas?.length || form.bodegas.includes(p.sucursal_codigo)).map(p => String(p.tipo_producto || '').trim()).filter(c => c && seInventaria({ tipo_producto: c })))].sort((a, b) => a.localeCompare(b, 'es')), [catsMaestro, form?.bodegas])
  const poner = x => setForm(p => ({ ...p, ...x }))
  const alt = (l, v) => (l.includes(v) ? l.filter(y => y !== v) : [...l, v])
  const fila = (fecha, suc, categoria, x = {}) => ({ sucursal_codigo: suc, fecha_inicio: fecha, anio: Number(fecha.slice(0, 4)), mes: Number(fecha.slice(5, 7)), quincena: Number(fecha.slice(8)) <= 15 ? 1 : 2, trimestre: Math.ceil(Number(fecha.slice(5, 7)) / 3), categoria, estado: 'planificado', orden_prioridad: 99, creado_por: cu.nombre, ...x })

  const guardar = async () => {
    setOcupado(true); setMsg('')
    try {
      const f = form, cats = f.tipo === 'CICLICO' ? f.cats : [TIPOS_PLAN[f.tipo].toUpperCase()]
      const extra = { tipo: f.tipo, responsable: f.responsable.trim() || null, horario: f.horario.trim() || null, justificacion: f.nota.trim() || null }
      const nuevas = f.bodegas.flatMap(b => cats.map((c, i) => fila(f.fecha, b, c, { ...extra, orden_prioridad: i + 1 })))
      const { error } = await supabase.from('log_plan_inventarios').insert(nuevas)
      if (error) throw error
      // Al editar, se guarda lo nuevo y recién ahí se borra lo anterior
      if (f.ids?.length) { const { error: e2 } = await supabase.from('log_plan_inventarios').delete().in('id', f.ids); if (e2) throw e2 }
      setForm(null); setSel(null); setMsg(`✅ Plan guardado para el ${fechaCL(f.fecha)}.`); await cargar()
    } catch (e) { setMsg('❌ ' + faltaSql(e)) } finally { setOcupado(false) }
  }
  const borrar = async e => {
    setOcupado(true)
    const { error } = await supabase.from('log_plan_inventarios').delete().in('id', e.filas.map(x => x.id))
    setMsg(error ? '❌ ' + error.message : '✅ Se quitó del plan.'); setSel(null); await cargar(); setOcupado(false)
  }
  const proponer = async () => {
    setOcupado(true)
    try {
      const fechas = diasDeConteo(prop.desde, prop.hasta, prop.dia).filter(f => !noOpera(f))
      const ya = eventos.filter(e => e.sucursal === prop.bodega && e.fecha >= prop.desde && e.fecha <= prop.hasta).flatMap(e => e.categorias)
      const r = proponerPlan({ productos: catsMaestro.filter(p => p.sucursal_codigo === prop.bodega && seInventaria(p)), yaPlanificadas: ya, fechas })
      if (!r.filas.length) throw new Error(fechas.length ? 'Todas las categorías con stock ya están planificadas en esas fechas.' : 'No hay días de conteo en ese período.')
      const { error } = await supabase.from('log_plan_inventarios').insert(r.filas.map(x => fila(x.fecha, prop.bodega, x.categoria, { tipo: 'CICLICO', orden_prioridad: x.orden, pct_valor: x.pct, valor_neto: x.valor })))
      if (error) throw error
      setMsg(`✅ ${plur(r.filas.length, 'categoría planificada', 'categorías planificadas')} en ${nom(prop.bodega)}.${r.sinFecha ? ` Quedaron ${r.sinFecha} sin fecha: amplía el período.` : ''}`); setProp(null); await cargar()
    } catch (e) { setMsg('❌ ' + faltaSql(e)) } finally { setOcupado(false) }
  }
  const bajar = () => descargarExcel(`Plan_inventarios_${mes.y}.xlsx`, [{ nombre: 'Plan', anchos: [12, 12, 22, 18, 60, 22, 16, 18, 26], filas: [['Fecha', 'Día', 'Bodega', 'Tipo', 'Categorías', 'Responsable', 'Horario', 'Estado', 'Documento'], ...evs.map(e => [fechaCL(e.fecha), diaSem(e.fecha), nom(e.sucursal), TIPOS_PLAN[e.tipo], e.categorias.join(', '), e.responsable, e.horario, ESTADO_PLAN[estadoEvento(e, hoy)].l, e.doc?.id || ''])] }])
  const Cifra = ({ l, c }) => <span style={{ fontSize: 12.5, color: C.slate }}>{l} <strong style={{ color: c.pct === null ? C.slate : c.pct >= 90 ? C.verde : c.pct >= 70 ? C.ambar : C.rojo, fontSize: 15 }}>{c.pct === null ? '—' : c.pct + ' %'}</strong>{c.exigibles ? ` (${c.hechos} de ${c.exigibles} a tiempo${c.tarde ? `, ${c.tarde} con atraso` : ''}${c.vencidos ? `, ${c.vencidos} sin hacer` : ''})` : ''}</span>

  return (
    <div>
      <div style={{ ...S.card, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Boton chico lleno={false} color={C.navy} onClick={() => mover(-1)} title="Mes anterior">‹</Boton><strong style={{ fontSize: 16, color: C.navy, minWidth: 142, textAlign: 'center' }}>{MESES[mes.m]} {mes.y}</strong><Boton chico lleno={false} color={C.navy} onClick={() => mover(1)} title="Mes siguiente">›</Boton></div>
        {!bodegaFija && <select style={S.input} aria-label="Bodega" value={bodega} onChange={e => setBodega(e.target.value)}><option value="">Todas las bodegas</option>{sucs.map(s => <option key={s.codigo} value={s.codigo}>{s.nombre}</option>)}</select>}
        <div style={{ display: 'flex', gap: 4 }}>{[['mes', 'Calendario'], ['lista', 'Lista']].map(([k, l]) => <Boton key={k} chico lleno={vista === k} color={C.navy} onClick={() => setVista(k)}>{l}</Boton>)}</div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', flex: '1 1 260px' }}><Cifra l="Cumplimiento del mes" c={cump} /><Cifra l={`En ${mes.y}`} c={cumpAnio} /></div>
        <Boton chico lleno={false} color={C.verde} dis={!evs.length} onClick={bajar}>Excel</Boton>
        {esAdmin && <><Boton chico lleno={false} color={C.morado} onClick={() => { setForm(null); setProp(prop ? null : { bodega: bodega || '', desde: ini < hoy ? hoy : ini, hasta: sumarDias(fin, 62), dia: 3 }) }}>Proponer fechas</Boton><Boton chico onClick={() => { setProp(null); setForm({ ...vacio, fecha: hoy > ini && hoy <= fin ? hoy : ini, bodegas: bodega ? [bodega] : [] }) }}>Agregar al plan</Boton></>}
      </div>
      <Aviso style={{ marginBottom: 12 }}>{msg}</Aviso>

      {prop && <div style={{ ...S.card, border: `2px solid ${C.morado}50` }}>
        <strong style={{ fontSize: 14, color: C.morado }}>Proponer fechas para las categorías que faltan</strong>
        <div style={{ fontSize: 12.5, color: C.slate, margin: '3px 0 10px' }}>Las 4 categorías de más valor quedan una por fecha; el resto, de a dos. Después puedes cambiarlas.</div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end', fontSize: 12.5 }}>
          <label>Bodega<br /><select style={S.input} value={prop.bodega} onChange={e => setProp(p => ({ ...p, bodega: e.target.value }))}><option value="">Elegir</option>{sucs.map(s => <option key={s.codigo} value={s.codigo}>{s.nombre}</option>)}</select></label>
          <label>Desde<br /><input type="date" style={S.input} value={prop.desde} onChange={e => setProp(p => ({ ...p, desde: e.target.value }))} /></label><label>Hasta<br /><input type="date" style={S.input} value={prop.hasta} onChange={e => setProp(p => ({ ...p, hasta: e.target.value }))} /></label>
          <label>Día de conteo<br /><select style={S.input} value={prop.dia} onChange={e => setProp(p => ({ ...p, dia: Number(e.target.value) }))}>{['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'].map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select></label>
          <Boton color={C.morado} dis={ocupado || !prop.bodega || !catsMaestro} onClick={proponer}>{!catsMaestro && prop.bodega ? 'Leyendo el stock...' : 'Proponer'}</Boton><Boton lleno={false} color={C.slate} onClick={() => setProp(null)}>Cancelar</Boton>
        </div></div>}

      {form && <div style={{ ...S.card, border: `2px solid ${C.azul}50` }}>
        <strong style={{ fontSize: 14, color: C.azul }}>{form.ids ? 'Cambiar el conteo planificado' : 'Agregar al plan'}</strong>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end', fontSize: 12.5, marginTop: 8 }}>
          <label>Fecha<br /><input type="date" style={S.input} value={form.fecha} onChange={e => poner({ fecha: e.target.value })} /></label>
          <label>Tipo<br /><select style={S.input} value={form.tipo} onChange={e => poner({ tipo: e.target.value })}>{Object.entries(TIPOS_PLAN).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label>Horario<br /><input style={{ ...S.input, width: 130 }} placeholder="18:30 a 20:30" value={form.horario} onChange={e => poner({ horario: e.target.value })} /></label>
          {noOpera(form.fecha) && <span style={{ color: C.ambar, fontWeight: 600, flexBasis: '100%', order: 9 }}>⚠ Ese día la empresa no opera ({noOpera(form.fecha)}).</span>}
          <label style={{ flex: '1 1 160px' }}>Responsable<br /><input style={{ ...S.input, width: '100%' }} value={form.responsable} onChange={e => poner({ responsable: e.target.value })} /></label>
        </div>
        <div style={{ ...S.eti, marginTop: 12 }}>Bodegas</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{sucs.map(s => <Boton key={s.codigo} chico lleno={form.bodegas.includes(s.codigo)} color={C.navy} onClick={() => poner({ bodegas: alt(form.bodegas, s.codigo) })}>{s.nombre}</Boton>)}</div>
        {form.tipo === 'CICLICO' && <><div style={{ ...S.eti, marginTop: 12 }}>Categorías</div>{!catsMaestro ? <span style={{ fontSize: 12.5, color: C.slate }}>⏳ Leyendo...</span> : <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{[...new Set([...form.cats, ...catsForm])].map(c => <Boton key={c} chico lleno={form.cats.includes(c)} color={C.morado} onClick={() => poner({ cats: alt(form.cats, c) })}>{c}</Boton>)}</div>}</>}
        <input style={{ ...S.input, width: '100%', marginTop: 12 }} placeholder="Nota (opcional)" value={form.nota} onChange={e => poner({ nota: e.target.value })} />
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}><Boton dis={ocupado || !form.fecha || !form.bodegas.length || (form.tipo === 'CICLICO' && !form.cats.length)} onClick={guardar}>Guardar</Boton><Boton lleno={false} color={C.slate} onClick={() => setForm(null)}>Cancelar</Boton></div>
      </div>}

      {abierto && !form && (() => { const st = ESTADO_PLAN[estadoEvento(abierto, hoy)]; return (
        <div style={{ ...S.card, border: `2px solid ${st.c}60` }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><strong style={{ fontSize: 15, color: C.navy }}>{nom(abierto.sucursal)} · {diaSem(abierto.fecha)} {fechaCL(abierto.fecha)}</strong><span style={S.chip(st.c, true)}>{st.l}</span><span style={{ fontSize: 12.5, color: C.slate }}>{TIPOS_PLAN[abierto.tipo]}{abierto.horario ? ` · ${abierto.horario}` : ''}{abierto.responsable ? ` · ${abierto.responsable}` : ''}</span></div>
          {abierto.tipo === 'CICLICO' && <div style={{ fontSize: 13, marginTop: 6 }}>{abierto.categorias.join(', ')}</div>}
          {abierto.nota && <div style={{ fontSize: 12.5, color: C.slate, marginTop: 4 }}>{abierto.nota}</div>}
          <InvRebajas key={abierto.clave} abierto sucursal={abierto.sucursal} fecha={abierto.fecha} categorias={abierto.tipo === 'CICLICO' ? abierto.categorias : []} style={{ marginTop: 10 }} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            {abierto.doc ? <Boton color={C.azul} onClick={() => onAbrir(abierto.doc.id)}>Abrir {abierto.doc.id}</Boton>
              : puedeCrear && <Boton color={C.azul} onClick={() => onNuevo({ sucursal_codigo: abierto.sucursal, categorias: abierto.tipo === 'CICLICO' ? abierto.categorias : [], fecha_sugerida: abierto.fecha < hoy ? hoy : abierto.fecha, tipo: abierto.tipo === 'GENERAL' ? 'GENERAL' : 'CICLICO', alcance: abierto.tipo === 'CICLICO' || abierto.tipo === 'GENERAL' ? null : 'PARCIAL', planIds: abierto.filas.map(f => f.id) })}>Crear el inventario</Boton>}
            {esAdmin && <Boton lleno={false} onClick={() => setForm({ fecha: abierto.fecha, bodegas: [abierto.sucursal], tipo: abierto.tipo, cats: abierto.tipo === 'CICLICO' ? abierto.categorias : [], responsable: abierto.responsable, horario: abierto.horario, nota: abierto.nota, ids: abierto.filas.map(f => f.id) })}>Cambiar fecha o categorías</Boton>}
            {esAdmin && <Boton lleno={false} color={C.rojo} dis={ocupado} onClick={() => borrar(abierto)}>Quitar del plan</Boton>}
            <Boton lleno={false} color={C.slate} onClick={() => setSel(null)}>Cerrar</Boton>
          </div>
        </div>) })()}

      {filas === null ? <div style={{ ...S.card, color: C.slate, fontSize: 13 }}>⏳ Leyendo el plan...</div> : vista === 'mes' ? (
        <div style={{ ...S.card, padding: 0, overflowX: 'auto' }}>
          <div style={{ minWidth: chico ? 0 : 860, display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}>
            {DIAS.map(d => <div key={d} style={{ padding: '7px 8px', fontSize: 11, fontWeight: 700, color: C.slate, background: '#FAFBFC', borderBottom: `1px solid ${C.line}` }}>{d}</div>)}
            {semanas.flat().map(({ f, mes: en }) => (
              <div key={f} style={{ minHeight: chico ? 62 : 92, padding: chico ? 3 : 6, borderBottom: `1px solid ${C.suave}`, borderRight: `1px solid ${C.suave}`, background: f === hoy ? C.azul + '0D' : noOpera(f) ? '#F1F2F5' : en ? '#fff' : '#FAFBFC', opacity: en ? 1 : 0.55 }}>
                <div style={{ fontSize: 11.5, fontWeight: f === hoy ? 800 : 600, color: f === hoy ? C.azul : C.slate, marginBottom: 4 }}>{Number(f.slice(8))}{f === hoy && !chico ? ' · hoy' : ''}{libres[f] && !chico ? <span style={{ fontWeight: 500 }}> · {libres[f]}</span> : ''}</div>
                {evs.filter(e => e.fecha === f).map(e => <Etiqueta key={e.clave} e={e} nom={nom} chico={chico} hoy={hoy} onClick={() => { setForm(null); setSel(e.clave) }} />)}
                {extras.filter(x => x.f === f).map(({ i }) => <button key={i.id} type="button" onClick={() => onAbrir(i.id)} title="No estaba en el plan" style={{ display: 'block', width: '100%', textAlign: 'left', border: `1px dashed ${C.gris}`, background: '#fff', borderRadius: 6, padding: '3px 6px', marginBottom: 4, cursor: 'pointer', fontFamily: 'inherit', fontSize: chico ? 10 : 11, color: C.slate }}>{chico ? corto(i.sucursal_codigo) : `${nom(i.sucursal_codigo)} · ${TIPO_INV[tipoConteo(i)]}`}</button>)}
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', padding: '9px 12px', fontSize: 11.5, color: C.slate }}>{Object.values(ESTADO_PLAN).map(s => <span key={s.l}><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: s.c, marginRight: 5 }} />{s.l}</span>)}<span><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, border: `1px dashed ${C.gris}`, marginRight: 5 }} />Fuera del plan</span></div>
        </div>
      ) : (
        <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
          {!evLista.length && <div style={{ padding: 20, fontSize: 13, color: C.slate, textAlign: 'center' }}>No hay conteos planificados desde {MESES[mes.m].toLowerCase()} de {mes.y}.</div>}
          {evLista.map(e => { const st = ESTADO_PLAN[estadoEvento(e, hoy)]; return (
            <button key={e.clave} type="button" onClick={() => { setForm(null); setSel(e.clave); window.scrollTo({ top: 0, behavior: 'smooth' }) }} style={{ width: '100%', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', padding: '10px 14px', border: 'none', borderBottom: `1px solid ${C.suave}`, borderLeft: `4px solid ${st.c}`, background: '#fff', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5 }}>
              <span style={{ width: 150 }}><strong>{fechaCL(e.fecha)}</strong> <span style={{ color: C.slate }}>{diaSem(e.fecha)}</span></span>
              {chico && <span style={{ ...S.chip(st.c), marginLeft: 'auto' }}>{st.l}</span>}<strong style={{ width: chico ? '100%' : 150, color: C.navy }}>{nom(e.sucursal)}</strong>
              <span style={{ flex: '1 1 220px' }}>{e.tipo === 'CICLICO' ? e.categorias.join(', ') : TIPOS_PLAN[e.tipo]}</span>{!chico && <span style={{ width: 130 }}><span style={S.chip(st.c)}>{st.l}</span></span>}{(!chico || e.doc) && <span style={{ color: C.slate, minWidth: chico ? 0 : 150 }}>{e.doc?.id || ''}</span>}
            </button>) })}
        </div>
      )}
      {vista === 'mes' && <div style={{ fontSize: 12, color: C.slate }}>{plur(evs.filter(e => e.fecha >= ini && e.fecha <= fin).length, 'conteo planificado', 'conteos planificados')} en el mes · {fN(extras.filter(x => x.f >= ini && x.f <= fin).length)} fuera del plan. A tiempo es el mismo día o el siguiente.</div>}
    </div>
  )
}
