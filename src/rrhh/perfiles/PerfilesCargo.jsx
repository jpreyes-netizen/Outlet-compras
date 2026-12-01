// ═══════════════════════════════════════════════════════════════════════════
// PERFILES DE CARGO · app Personas · v1 (01-12-2026)
// Catálogo de perfiles tipo (descriptores estandarizados) vinculados a los
// cargos del organigrama. Un perfil sirve a varios cargos (Vendedor → LG, MP y
// LA); los cargos mixtos llevan un perfil principal y complementarios con % de
// dedicación (Vendedor / Caja LA).
//   · Catálogo: grilla con la cobertura de cada perfil (cargos, personas,
//     funciones, % de jornada, procesos, indicadores) y lista de cargos sin perfil.
//   · Ficha: identificación, propósito, funciones (→ procesos P01–P37),
//     atribuciones, indicadores (→ Control de Gestión), requisitos,
//     competencias (→ escala 1-5 de Desempeño), condiciones y cargos vinculados.
//   · Lo que Claude propuso al estandarizar (no venía en el descriptor) se marca
//     en ámbar hasta que Gestión de Personas aprueba el perfil.
// Datos: org_perfiles + org_perfil_funciones/indicadores/requisitos/competencias,
// org_cargo_perfil (vínculo con org_cargos) y org_perfil_fuentes (texto y archivo
// original: solo Gestión de Personas). Edita Gestión de Personas
// (fn_rrhh_es_gestor), igual que el organigrama; la base lo exige por RLS.
// PerfilEnFicha: sección "Perfil del cargo" de la ficha lateral del Organigrama.
// ═══════════════════════════════════════════════════════════════════════════
import { useState, useEffect, useMemo, useCallback } from 'react'
import { supabase } from '../../supabase'
import { DataGrid } from '../../finanzas/conciliacion/DataGrid'

// ─── Catálogos ────────────────────────────────────────────────────────────────
const FAMILIAS = {
  comercial: { l: 'Comercial', c: '#175CD3' }, operaciones: { l: 'Operaciones', c: '#B25E09' },
  administracion: { l: 'Administración', c: '#1E7A44' }, marketing: { l: 'Marketing', c: '#C11574' },
  direccion: { l: 'Dirección', c: '#6941C6' }, externo: { l: 'Externos', c: '#6E6E73' },
}
const ESTADO_P = { borrador: { l: 'Borrador', c: '#B25E09' }, vigente: { l: 'Vigente', c: '#1E7A44' }, obsoleto: { l: 'Obsoleto', c: '#6E6E73' } }
const ESTADO_C = { ocupado: { l: 'Ocupado', c: '#1E7A44' }, vacante: { l: 'Vacante', c: '#B42318' }, propuesto: { l: 'Propuesto', c: '#B25E09' }, por_crear: { l: 'Por crear', c: '#6E6E73' } }
const ORDEN_EST_C = { ocupado: 0, vacante: 1, propuesto: 2, por_crear: 3 }
const TIPO_F = { estrategica: 'Estratégica', tactica: 'Táctica', operativa: 'Operativa', control: 'Control' }
const ROL_P = { ejecuta: 'Ejecuta', responde: 'Responde', apoya: 'Apoya' }
const FREC = { continua: 'Continua', diaria: 'Diaria', semanal: 'Semanal', mensual: 'Mensual', eventual: 'Eventual' }
const CRIT = { A: { l: 'Crítica', c: '#B42318' }, B: { l: 'Importante', c: '#175CD3' }, C: { l: 'Regular', c: '#6E6E73' } }
const JORNADA = { ordinaria: 'Ordinaria', art22: 'Excluida de jornada (art. 22)', parcial: 'Parcial' }
const TIPO_REQ = { formacion: 'Formación', experiencia: 'Experiencia', conocimiento: 'Conocimiento', licencia: 'Licencia o certificación', otro: 'Otro' }
const TIPO_ATR = { decide: { l: 'Decide', c: '#1E7A44' }, propone: { l: 'Propone', c: '#175CD3' }, requiere_aprobacion: { l: 'Requiere aprobación', c: '#B25E09' } }
// Escala de la Evaluación de Desempeño (espejo de DesempenoApp): el nivel exigido se
// compara directo con la nota evaluada.
const ESCALA = { 1: 'Deficiente', 2: 'Bajo lo esperado', 3: 'Cumple', 4: 'Sobre lo esperado', 5: 'Destacado' }
// Ítems del bloque técnico de Desempeño (espejo de COMPETENCIAS en DesempenoApp)
const DES_ITEMS = {
  t1: 'Cumplimiento de las funciones del cargo', t2: 'Calidad del trabajo y control de errores',
  t3: 'Ritmo de trabajo y productividad', t4: 'Aprendizaje y aplicación de nuevas instrucciones',
  t5: 'Cumplimiento de procedimientos y normas internas (SOP)', t6: 'Autonomía en la ejecución',
  t7: 'Responsabilidad sobre sus tareas y compromisos', t8: 'Confiabilidad para la operación diaria',
  t9: 'Disposición para trabajar con compañeros', t10: 'Colaboración en apoyo a otras tareas o áreas',
  t11: 'Respeto hacia compañeros y jefaturas',
}
const TABS = [{ k: 'catalogo', l: 'Catálogo de perfiles' }, { k: 'sin_perfil', l: 'Cargos sin perfil' }]
const BUCKET = 'rrhh-perfiles'
const AMBAR = '#B25E09'

// ─── Utilidades ───────────────────────────────────────────────────────────────
const fFecha = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : '—' }
const n1 = v => v == null ? '—' : Number(v).toLocaleString('es-CL', { maximumFractionDigits: 1 })
const esFaltaTabla = e => /does not exist|schema cache|could not find the table/i.test(String(e?.message || e || ''))
const nombreSeguro = s => String(s || 'archivo').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-120)
const by = (arr, k) => { const m = {}; for (const x of arr) (m[x[k]] = m[x[k]] || []).push(x); return m }

/** Abre la ficha de un perfil desde cualquier módulo de Personas (lo escucha RrhhApp). */
export const abrirPerfilCargo = id => { try { window.dispatchEvent(new CustomEvent('rrhh:perfil-cargo', { detail: { id } })) } catch { /* sin window */ } }

// ─── Estilos (mismos tokens que el Maestro de dotación) ──────────────────────
const NAVY = '#16213E'
const card = { background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 10 }
const inp = { padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 12.5, background: '#fff', color: 'var(--text)', fontFamily: 'inherit' }
const btn = { padding: '7px 13px', borderRadius: 7, border: '1px solid var(--border)', background: '#fff', color: NAVY, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }
const btnP = { ...btn, background: NAVY, color: '#fff', border: `1px solid ${NAVY}` }
const lnk = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--accent)', fontSize: 'inherit', fontWeight: 600, textDecoration: 'underline', fontFamily: 'inherit' }
const th = { textAlign: 'left', padding: '7px 10px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', background: 'var(--bg-card)' }
const td = { padding: '6px 10px', fontSize: 12.5, borderBottom: '1px solid var(--border)', verticalAlign: 'top' }
const chip = c => ({ display: 'inline-block', fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 4, background: c + '18', color: c, whiteSpace: 'nowrap' })
const propuesto = { fontStyle: 'italic', color: AMBAR }

function Kpi({ l, v, s, c }) {
  return (
    <div style={{ ...card, padding: '10px 14px', minWidth: 0 }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{l}</div>
      <div style={{ fontSize: 21, fontWeight: 800, color: c || 'var(--text)', lineHeight: 1.25 }}>{v}</div>
      {s && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{s}</div>}
    </div>
  )
}

function Seccion({ titulo, nota, children, extra, prop }) {
  return (
    <div style={{ ...card, marginBottom: 12, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13.5, fontWeight: 700 }}>{titulo}</div>
        {prop && <span style={chip(AMBAR)}>Propuesto</span>}
        {nota && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{nota}</div>}
        <div style={{ marginLeft: 'auto' }}>{extra}</div>
      </div>
      {children}
    </div>
  )
}

function Fila({ l, v, prop }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '170px 1fr', gap: 10, padding: '5px 14px', fontSize: 12.5, borderBottom: '1px solid var(--border)' }}>
      <span style={{ color: 'var(--text-muted)' }}>{l}</span>
      <span style={{ fontWeight: 600, ...(prop ? propuesto : {}) }}>{v ?? '—'}</span>
    </div>
  )
}

const Prop = ({ o }) => o === 'propuesto' ? <span style={{ ...chip(AMBAR), marginLeft: 6 }}>Propuesto</span> : null
const Vacio = ({ t }) => <div style={{ padding: '12px 14px', fontSize: 12.5, color: 'var(--text-muted)' }}>{t}</div>

// ─── Carga e índices ─────────────────────────────────────────────────────────
async function cargarTodo() {
  const [pf, fn, ind, req, comp, lk, cg, dot, ro, su, pr, ci, cd, us] = await Promise.all([
    supabase.from('org_perfiles').select('*').eq('activo', true).order('codigo'),
    supabase.from('org_perfil_funciones').select('*').eq('activo', true).order('orden').limit(20000),
    supabase.from('org_perfil_indicadores').select('*').eq('activo', true).order('orden').limit(5000),
    supabase.from('org_perfil_requisitos').select('*').eq('activo', true).order('orden').limit(5000),
    supabase.from('org_perfil_competencias').select('*').eq('activo', true).order('orden').limit(5000),
    supabase.from('org_cargo_perfil').select('*').eq('activo', true).limit(5000),
    supabase.from('org_cargos').select('id,nombre,sucursal_id,estado,rol_codigo,cuenta_dotacion,orden').eq('activo', true).order('orden').order('nombre'),
    supabase.from('v_org_dotacion').select('cargo_id,n_titulares').limit(5000),
    supabase.from('org_roles').select('codigo,nombre,familia,orden').eq('activo', true).order('orden'),
    supabase.from('sucursales').select('id,nombre,orden').order('orden'),
    supabase.from('prc_procesos').select('id,nombre').eq('activo', true).order('id'),
    supabase.from('cg_indicadores').select('codigo,nombre,dimension,meta,unidad').eq('activo', true).order('codigo'),
    supabase.from('cg_dimensiones').select('codigo,nombre,orden').order('orden'),
    supabase.from('usuarios').select('id,nombre'),
  ])
  if (pf.error) { if (esFaltaTabla(pf.error)) return { falta: true }; throw pf.error }
  for (const r of [fn, ind, req, comp, lk, cg]) if (r.error) throw r.error
  const ok = r => (r.error ? [] : r.data || [])   // catálogos de apoyo: si fallan, la pantalla igual funciona
  return {
    perfiles: pf.data || [], funciones: fn.data || [], indicadores: ind.data || [], requisitos: req.data || [],
    competencias: comp.data || [], links: lk.data || [], cargos: cg.data || [], dot: ok(dot), roles: ok(ro), sucs: ok(su),
    procesos: ok(pr), inds: ok(ci), dims: ok(cd), usuarios: ok(us),
  }
}

function indexar(d) {
  const vivos = new Set(d.perfiles.map(p => p.id))
  const deVivos = arr => arr.filter(x => vivos.has(x.perfil_id))
  const cargoPorId = Object.fromEntries(d.cargos.map(c => [c.id, c]))
  const links = d.links.filter(l => vivos.has(l.perfil_id) && cargoPorId[l.cargo_id])
  return {
    funDe: by(deVivos(d.funciones), 'perfil_id'), indDe: by(deVivos(d.indicadores), 'perfil_id'),
    reqDe: by(deVivos(d.requisitos), 'perfil_id'), compDe: by(deVivos(d.competencias), 'perfil_id'),
    links, linksDe: by(links, 'perfil_id'), linksCargo: by(links, 'cargo_id'), cargoPorId,
    titulares: Object.fromEntries(d.dot.map(x => [x.cargo_id, x.n_titulares || 0])),
    perfilPorId: Object.fromEntries(d.perfiles.map(p => [p.id, p])),
    procPorId: Object.fromEntries(d.procesos.map(p => [p.id, p])),
    indPorCod: Object.fromEntries(d.inds.map(i => [i.codigo, i])),
    dimPorCod: Object.fromEntries(d.dims.map(x => [x.codigo, x.nombre])),
    rolPorCod: Object.fromEntries(d.roles.map(r => [r.codigo, r])),
    sucPorId: Object.fromEntries(d.sucs.map(s => [s.id, s.nombre])),
    usrPorId: Object.fromEntries(d.usuarios.map(u => [u.id, u.nombre])),
    funVivas: deVivos(d.funciones), indVivos: deVivos(d.indicadores),
  }
}

// Resumen de un perfil para el catálogo
function resumir(p, ix) {
  const fun = ix.funDe[p.id] || [], ind = ix.indDe[p.id] || [], req = ix.reqDe[p.id] || [], comp = ix.compDe[p.id] || []
  const cargos = (ix.linksDe[p.id] || []).map(l => ix.cargoPorId[l.cargo_id])
  const conPct = fun.filter(f => f.pct_jornada != null)
  const bloquesProp = Object.values(p.origen_campos || {}).filter(v => v === 'propuesto').length
  const atrProp = (Array.isArray(p.atribuciones) ? p.atribuciones : []).filter(a => a?.origen === 'propuesto').length
  return {
    ...p,
    nCargos: cargos.length,
    nPersonas: cargos.reduce((s, c) => s + (ix.titulares[c.id] || 0), 0),
    sucursales: [...new Set(cargos.map(c => ix.sucPorId[c.sucursal_id] || c.sucursal_id).filter(Boolean))].join(', '),
    nFunciones: fun.length,
    pctTotal: conPct.length ? Math.round(conPct.reduce((s, f) => s + Number(f.pct_jornada), 0) * 10) / 10 : null,
    nConPct: conPct.length,
    nProcesos: new Set(fun.map(f => f.proceso_id).filter(Boolean)).size,
    nIndicadores: ind.length,
    nExcluyentes: req.filter(r => r.exigencia === 'excluyente').length,
    nPropuestos: bloquesProp + atrProp + [...fun, ...ind, ...req, ...comp].filter(x => x.origen === 'propuesto').length,
    nClasifProp: fun.filter(f => f.clasif_origen === 'propuesto').length,
  }
}

const colorPct = v => v == null ? 'var(--text-muted)' : v > 100 ? '#B42318' : v >= 85 ? '#1E7A44' : AMBAR

// ═══════════════════════════════════════════════════════════════════════════
// PANTALLA PRINCIPAL
// ═══════════════════════════════════════════════════════════════════════════
export function PerfilesCargo({ cu, sub, onSub, abrirId, onAbierto, gestor }) {
  const [d, setD] = useState(null)
  const [error, setError] = useState(null)
  const [msg, setMsg] = useState(null)
  const [puede, setPuede] = useState(!!gestor)
  const [tab, setTab] = useState(TABS.some(t => t.k === sub) ? sub : 'catalogo')
  const [selId, setSelId] = useState(null)

  useEffect(() => { if (TABS.some(t => t.k === sub) && sub !== tab) { setTab(sub); setSelId(null) } }, [sub]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onSub?.(tab) }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (gestor !== undefined) { setPuede(!!gestor); return }
    supabase.rpc('fn_rrhh_es_gestor').then(r => setPuede(r.data === true), () => setPuede(false))
  }, [gestor])

  const cargar = useCallback(async () => {
    setError(null)
    try { setD(await cargarTodo()) } catch (e) { setError(e.message || String(e)); setD(x => x || { falta: false, perfiles: [] }) }
  }, [])
  useEffect(() => { cargar() }, [cargar])

  // Salto desde el Organigrama u otra ficha: abre el perfil pedido
  useEffect(() => {
    if (abrirId == null || !d || d.falta) return
    if (d.perfiles?.some(p => p.id === Number(abrirId))) setSelId(Number(abrirId))
    onAbierto?.()
  }, [abrirId, d]) // eslint-disable-line react-hooks/exhaustive-deps

  const ix = useMemo(() => (d && !d.falta && d.cargos ? indexar(d) : null), [d])
  const filas = useMemo(() => (ix ? d.perfiles.map(p => resumir(p, ix)) : []), [d, ix])

  const kpi = useMemo(() => {
    if (!ix) return null
    const cargosDot = d.cargos.filter(c => c.cuenta_dotacion !== false)
    const conPerfil = cargosDot.filter(c => (ix.linksCargo[c.id] || []).length)
    const tit = cs => cs.reduce((s, c) => s + (ix.titulares[c.id] || 0), 0)
    return {
      perfiles: d.perfiles.length,
      vigentes: d.perfiles.filter(p => p.estado === 'vigente').length,
      borradores: d.perfiles.filter(p => p.estado === 'borrador').length,
      cargosCon: conPerfil.length, cargosTot: cargosDot.length,
      persCub: tit(conPerfil), persTot: tit(cargosDot),
      procCub: new Set(ix.funVivas.filter(f => f.proceso_id && f.rol_proceso !== 'apoya' && ix.procPorId[f.proceso_id]).map(f => f.proceso_id)).size,
      procTot: d.procesos.length,
      indCub: new Set(ix.indVivos.map(i => i.indicador_codigo).filter(c => c && ix.indPorCod[c])).size,
      indTot: d.inds.length,
    }
  }, [d, ix])

  const sinPerfil = useMemo(() => {
    if (!ix) return []
    return d.cargos.filter(c => c.cuenta_dotacion !== false && !(ix.linksCargo[c.id] || []).length)
      .map(c => ({
        ...c, rol: ix.rolPorCod[c.rol_codigo]?.nombre || '—', suc: ix.sucPorId[c.sucursal_id] || c.sucursal_id || '—',
        tit: ix.titulares[c.id] || 0, sugeridos: d.perfiles.filter(p => p.rol_codigo && p.rol_codigo === c.rol_codigo),
      }))
      .sort((a, b) => (ORDEN_EST_C[a.estado] ?? 9) - (ORDEN_EST_C[b.estado] ?? 9) || a.nombre.localeCompare(b.nombre))
  }, [d, ix])

  async function vincular(cargoId, perfilId, principal = true, pct = null) {
    const { error: e } = await supabase.from('org_cargo_perfil').insert({
      cargo_id: cargoId, perfil_id: perfilId, es_principal: principal, pct_dedicacion: pct, asignado_por: cu?.id || null,
    })
    if (e) throw new Error(/org_cargo_perfil_principal_uq/.test(e.message) ? 'Ese cargo ya tiene perfil principal: agrégalo como complementario.' : /org_cargo_perfil_uq/.test(e.message) ? 'Ese cargo ya tiene este perfil.' : e.message)
  }
  async function desvincular(linkId) {
    const { error: e } = await supabase.from('org_cargo_perfil').update({ activo: false, desactivado_at: new Date().toISOString() }).eq('id', linkId)
    if (e) throw e
  }
  const conAviso = async (fn, ok) => {
    setMsg(null)
    try { await fn(); await cargar(); if (ok) setMsg({ tipo: 'ok', t: ok }) } catch (e) { setMsg({ tipo: 'error', t: e.message || String(e) }) }
  }

  if (!d) return <div style={{ padding: 60, textAlign: 'center', color: 'var(--text-muted)' }}>Cargando perfiles de cargo…</div>
  if (d.falta) return (
    <div style={{ ...card, padding: '18px 20px', background: '#FFFAEB', border: '1px solid #FEDF89', color: '#93370D', fontSize: 13 }}>
      La base aún no tiene las tablas de perfiles de cargo. Falta aplicar el SQL perfiles_cargo_01.
    </div>
  )

  const sel = selId != null && ix ? filas.find(f => f.id === selId) : null

  return (
    <div>
      {/* Encabezado + pestañas */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 700, color: NAVY }}>Perfiles de cargo</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Descriptores estandarizados y su cobertura sobre el organigrama, los procesos y los indicadores</div>
        </div>
        <div style={{ display: 'flex', gap: 2, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 9, padding: 3, marginLeft: 'auto' }}>
          {TABS.map(t => {
            const on = tab === t.k && !sel
            const n = t.k === 'sin_perfil' ? sinPerfil.length : filas.length
            return (
              <button key={t.k} onClick={() => { setTab(t.k); setSelId(null) }} aria-pressed={on}
                style={{ padding: '6px 13px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 600, fontFamily: 'inherit',
                  background: on ? 'var(--bg-app)' : 'transparent', color: on ? 'var(--text)' : 'var(--text-muted)', boxShadow: on ? 'inset 0 0 0 1px var(--border)' : 'none' }}>
                {t.l} <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 700 }}>{n}</span>
              </button>
            )
          })}
        </div>
      </div>

      {error && <div style={{ ...card, padding: '9px 14px', marginBottom: 10, fontSize: 12.5, color: '#B42318', background: '#FEF3F2', border: '1px solid #FECDCA' }}>No se pudo cargar todo: {error}</div>}
      {msg && (
        <div style={{ ...card, padding: '9px 14px', marginBottom: 10, fontSize: 12.5, display: 'flex', justifyContent: 'space-between', gap: 10,
          color: msg.tipo === 'error' ? '#B42318' : '#1E7A44', background: msg.tipo === 'error' ? '#FEF3F2' : '#ECFDF3', border: `1px solid ${msg.tipo === 'error' ? '#FECDCA' : '#ABEFC6'}` }}>
          <span>{msg.t}</span>
          <button onClick={() => setMsg(null)} aria-label="Cerrar aviso" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}>✕</button>
        </div>
      )}

      {/* Cobertura general */}
      {kpi && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 8, marginBottom: 12 }}>
          <Kpi l="Perfiles" v={kpi.perfiles} s={`${kpi.vigentes} vigentes · ${kpi.borradores} en borrador`} />
          <Kpi l="Cargos con perfil" v={`${kpi.cargosCon} de ${kpi.cargosTot}`} s="cargos que cuentan en la dotación" c={kpi.cargosCon < kpi.cargosTot ? AMBAR : '#1E7A44'} />
          <Kpi l="Personas cubiertas" v={`${kpi.persCub} de ${kpi.persTot}`} s="titulares en cargos con perfil" />
          <Kpi l="Procesos con responsable" v={`${kpi.procCub} de ${kpi.procTot}`} s="alguna función que ejecuta o responde" />
          <Kpi l="Indicadores con cargo" v={`${kpi.indCub} de ${kpi.indTot}`} s="de Control de Gestión, en algún perfil" />
        </div>
      )}

      {sel ? (
        <FichaPerfil p={sel} d={d} ix={ix} cu={cu} puede={puede} onVolver={() => setSelId(null)} onAbrir={setSelId}
          vincular={vincular} desvincular={desvincular} conAviso={conAviso} recargar={cargar} />
      ) : tab === 'sin_perfil' ? (
        <SinPerfil filas={sinPerfil} perfiles={d.perfiles} puede={puede} onAbrir={setSelId}
          onVincular={(c, pid) => conAviso(() => vincular(c.id, pid, true, null), `${c.nombre} quedó con perfil.`)} />
      ) : (
        <Catalogo filas={filas} onAbrir={r => setSelId(r.id)} />
      )}
    </div>
  )
}

// ─── Catálogo ────────────────────────────────────────────────────────────────
function Catalogo({ filas, onAbrir }) {
  const cols = useMemo(() => [
    { key: 'codigo', label: 'Código', width: 95 },
    { key: 'nombre', label: 'Perfil', width: 230, render: r => <strong>{r.nombre}</strong> },
    { key: 'familia', label: 'Familia', width: 115, value: r => FAMILIAS[r.familia]?.l || r.familia, render: r => <span style={chip(FAMILIAS[r.familia]?.c || '#6E6E73')}>{FAMILIAS[r.familia]?.l || r.familia}</span> },
    { key: 'estado', label: 'Estado', width: 90, value: r => ESTADO_P[r.estado]?.l || r.estado, render: r => <span style={chip(ESTADO_P[r.estado]?.c || '#6E6E73')}>{ESTADO_P[r.estado]?.l || r.estado}</span> },
    { key: 'nCargos', label: 'Cargos', align: 'right', width: 70 },
    { key: 'nPersonas', label: 'Personas', align: 'right', width: 80 },
    { key: 'sucursales', label: 'Sucursales', width: 190 },
    { key: 'nFunciones', label: 'Funciones', align: 'right', width: 80 },
    { key: 'pctTotal', label: '% jornada', align: 'right', width: 90, value: r => r.pctTotal ?? '',
      render: r => r.pctTotal == null ? <span style={{ color: 'var(--text-muted)' }}>—</span> : <strong style={{ color: colorPct(r.pctTotal) }}>{n1(r.pctTotal)}%</strong> },
    { key: 'nProcesos', label: 'Procesos', align: 'right', width: 80 },
    { key: 'nIndicadores', label: 'Indicadores', align: 'right', width: 90 },
    { key: 'nExcluyentes', label: 'Req. excluyentes', align: 'right', width: 115 },
    { key: 'nPropuestos', label: 'Propuestos', align: 'right', width: 90, render: r => r.nPropuestos ? <strong style={{ color: AMBAR }}>{r.nPropuestos}</strong> : 0 },
    { key: 'updated_at', label: 'Actualizado', width: 100, fecha: true, value: r => String(r.updated_at || '').slice(0, 10) },
  ], [])
  if (!filas.length) return (
    <Seccion titulo="Catálogo de perfiles">
      <Vacio t="Aún no hay perfiles cargados. Cada descriptor se estandariza a esta ficha y entra como borrador; Gestión de Personas lo aprueba para dejarlo vigente. Mientras tanto, en Cargos sin perfil está la lista de cargos por cubrir." />
    </Seccion>
  )
  return (
    <DataGrid columns={cols} rows={filas} getRowId={r => r.id} onRowClick={onAbrir}
      title="Catálogo de perfiles" exportName="perfiles_de_cargo" emptyText="Sin perfiles" />
  )
}

// ─── Cargos sin perfil ───────────────────────────────────────────────────────
function SinPerfil({ filas, perfiles, puede, onAbrir, onVincular }) {
  const cols = useMemo(() => [
    { key: 'nombre', label: 'Cargo', width: 260, render: r => <strong>{r.nombre}</strong> },
    { key: 'rol', label: 'Rol', width: 190 },
    { key: 'suc', label: 'Sucursal', width: 140 },
    { key: 'estado', label: 'Estado', width: 95, value: r => ESTADO_C[r.estado]?.l || r.estado, render: r => <span style={chip(ESTADO_C[r.estado]?.c || '#6E6E73')}>{ESTADO_C[r.estado]?.l || r.estado}</span> },
    { key: 'tit', label: 'Titulares', align: 'right', width: 80 },
    { key: 'sug', label: 'Perfil sugerido', width: 220, value: r => r.sugeridos.map(p => p.nombre).join(', '),
      render: r => r.sugeridos.length ? r.sugeridos.map(p => <button key={p.id} onClick={e => { e.stopPropagation(); onAbrir(p.id) }} style={{ ...lnk, marginRight: 8 }}>{p.codigo} · {p.nombre}</button>) : <span style={{ color: 'var(--text-muted)' }}>—</span> },
    ...(puede ? [{ key: 'accion', label: 'Vincular', width: 300, sortable: false, filterable: false, value: () => '',
      render: r => <VincularInline cargo={r} perfiles={perfiles} sugeridos={r.sugeridos} onVincular={onVincular} /> }] : []),
  ], [perfiles, puede, onAbrir, onVincular])
  const ocupados = filas.filter(f => f.estado === 'ocupado').length
  return (
    <div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', margin: '0 0 8px 2px' }}>
        {filas.length} cargos sin perfil, {ocupados} de ellos ocupados: esos van primero, porque hoy hay personas trabajando sin funciones escritas.
      </div>
      <DataGrid columns={cols} rows={filas} getRowId={r => r.id} title="Cargos sin perfil" exportName="cargos_sin_perfil"
        emptyText="Todos los cargos que cuentan en la dotación tienen perfil." />
    </div>
  )
}

function VincularInline({ cargo, perfiles, sugeridos, onVincular }) {
  const [v, setV] = useState(sugeridos.length === 1 ? String(sugeridos[0].id) : '')
  if (!perfiles.length) return <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Primero hay que cargar perfiles</span>
  const ids = new Set(sugeridos.map(p => p.id))
  const orden = [...sugeridos, ...perfiles.filter(p => !ids.has(p.id))]
  return (
    <div style={{ display: 'flex', gap: 6 }} onClick={e => e.stopPropagation()}>
      <select value={v} onChange={e => setV(e.target.value)} aria-label={`Perfil para ${cargo.nombre}`} style={{ ...inp, padding: '4px 6px', fontSize: 12, maxWidth: 210 }}>
        <option value="">Elegir perfil…</option>
        {orden.map(p => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}{ids.has(p.id) ? ' (sugerido)' : ''}</option>)}
      </select>
      <button disabled={!v} onClick={() => onVincular(cargo, Number(v))} style={{ ...btnP, padding: '4px 10px', fontSize: 12, opacity: v ? 1 : 0.5 }}>Vincular</button>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// FICHA DEL PERFIL
// ═══════════════════════════════════════════════════════════════════════════
function FichaPerfil({ p, d, ix, cu, puede, onVolver, onAbrir, vincular, desvincular, conAviso, recargar }) {
  const fun = ix.funDe[p.id] || [], ind = ix.indDe[p.id] || [], req = ix.reqDe[p.id] || [], comp = ix.compDe[p.id] || []
  const links = (ix.linksDe[p.id] || []).slice().sort((a, b) => (b.es_principal ? 1 : 0) - (a.es_principal ? 1 : 0))
  const oc = p.origen_campos || {}
  const atrib = Array.isArray(p.atribuciones) ? p.atribuciones : []
  const relac = Array.isArray(p.relaciones) ? p.relaciones : []
  const fam = FAMILIAS[p.familia]
  const est = ESTADO_P[p.estado] || ESTADO_P.borrador
  const superior = p.reporta_a_perfil_id ? ix.perfilPorId[p.reporta_a_perfil_id] : null
  const subordinados = d.perfiles.filter(x => x.reporta_a_perfil_id === p.id)
  const sucs = [...new Set(links.map(l => ix.cargoPorId[l.cargo_id]).map(c => ix.sucPorId[c.sucursal_id] || c.sucursal_id).filter(Boolean))]

  async function cambiarEstado(estado) {
    if (estado === 'vigente' && p.nPropuestos > 0 &&
      !window.confirm(`Este perfil tiene ${p.nPropuestos} elemento(s) propuestos por Claude, marcados en ámbar. Al aprobarlo pasan a ser parte del perfil vigente. ¿Aprobar?`)) return
    const patch = estado === 'vigente'
      ? { estado, aprobado_por: cu?.id || null, aprobado_at: new Date().toISOString() }
      : { estado, aprobado_por: null, aprobado_at: null }
    await conAviso(async () => {
      const { error } = await supabase.from('org_perfiles').update(patch).eq('id', p.id)
      if (error) throw error
    }, estado === 'vigente' ? `${p.nombre} quedó vigente.` : `${p.nombre} volvió a borrador.`)
  }

  return (
    <div>
      {/* Cabecera */}
      <div style={{ ...card, padding: '12px 16px', marginBottom: 12, borderLeft: `4px solid ${fam?.c || NAVY}` }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <button onClick={onVolver} style={{ ...btn, padding: '5px 10px' }}>← Catálogo</button>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 18, fontWeight: 800, color: NAVY, lineHeight: 1.25 }}>{p.nombre}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span>{p.codigo}</span>
              <span style={chip(fam?.c || '#6E6E73')}>{fam?.l || p.familia}</span>
              <span style={chip(est.c)}>{est.l}</span>
              <span>Versión {p.version}</span>
              <span>Actualizado {fFecha(p.updated_at)}</span>
            </div>
          </div>
          {puede && (
            <div style={{ display: 'flex', gap: 8 }}>
              {p.estado !== 'vigente' && <button onClick={() => cambiarEstado('vigente')} style={btnP}>Aprobar perfil</button>}
              {p.estado === 'vigente' && <button onClick={() => cambiarEstado('borrador')} style={btn}>Volver a borrador</button>}
            </div>
          )}
        </div>
        {p.estado === 'borrador' && (
          <div style={{ marginTop: 10, fontSize: 12, padding: '7px 10px', borderRadius: 6, background: '#FFFAEB', color: '#93370D' }}>
            Borrador.{p.nPropuestos > 0
              ? ` ${p.nPropuestos} elemento(s) y la clasificación de ${p.nClasifProp} de ${fun.length} funciones los propuso Claude al estandarizar (en ámbar): no venían en el descriptor.`
              : ' Todo su contenido viene del descriptor original.'} Revísalo antes de aprobar.
          </div>
        )}
        {p.notas_estandarizacion && (
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'pre-wrap' }}>
            <strong style={{ color: 'var(--text)' }}>Notas de estandarización: </strong>{p.notas_estandarizacion}
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(380px,1fr))', gap: 12, alignItems: 'start' }}>
        <Seccion titulo="Identificación" prop={oc.identificacion === 'propuesto'}>
          <Fila l="Familia" v={fam?.l || p.familia} />
          <Fila l="Rol en el organigrama" v={ix.rolPorCod[p.rol_codigo]?.nombre || p.rol_codigo || '—'} />
          <Fila l="Reporta a" v={superior ? <button onClick={() => onAbrir(superior.id)} style={lnk}>{superior.nombre}</button> : (p.reporta_a_texto || '—')} />
          <Fila l="Supervisa" v={subordinados.length
            ? subordinados.map((s, i) => <span key={s.id}>{i ? ', ' : ''}<button onClick={() => onAbrir(s.id)} style={lnk}>{s.nombre}</button></span>)
            : (p.supervisa_texto || '—')} />
          <Fila l="Jornada" v={JORNADA[p.jornada] || p.jornada || '—'} prop={oc.jornada === 'propuesto'} />
          <Fila l="Turno" v={p.turno || '—'} />
          <Fila l="Lugar de trabajo" v={p.lugar || '—'} />
          <Fila l="Sucursales" v={sucs.join(', ') || '—'} />
        </Seccion>

        <Seccion titulo="Propósito del cargo" prop={oc.proposito === 'propuesto'}>
          {p.proposito
            ? <div style={{ padding: '10px 14px', fontSize: 13, lineHeight: 1.55, whiteSpace: 'pre-wrap', ...(oc.proposito === 'propuesto' ? propuesto : {}) }}>{p.proposito}</div>
            : <Vacio t="Sin propósito definido." />}
        </Seccion>
      </div>

      <TablaFunciones fun={fun} ix={ix} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(380px,1fr))', gap: 12, alignItems: 'start' }}>
        <Seccion titulo="Atribuciones" nota="qué decide, qué propone y qué requiere aprobación">
          {atrib.length ? atrib.map((a, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '6px 14px', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
              <span style={chip(TIPO_ATR[a.tipo]?.c || '#6E6E73')}>{TIPO_ATR[a.tipo]?.l || a.tipo || '—'}</span>
              <span style={{ flex: 1, ...(a.origen === 'propuesto' ? propuesto : {}) }}>{a.texto}{a.limite ? <span style={{ color: 'var(--text-muted)' }}> · límite: {a.limite}</span> : null}</span>
            </div>
          )) : <Vacio t="Sin atribuciones definidas." />}
        </Seccion>

        <Seccion titulo="Indicadores del cargo" nota="amarrados al catálogo de Control de Gestión">
          {ind.length ? (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Indicador</th><th style={th}>Dimensión</th><th style={{ ...th, textAlign: 'right' }}>Meta</th></tr></thead>
              <tbody>{ind.map(i => {
                const cg = i.indicador_codigo ? ix.indPorCod[i.indicador_codigo] : null
                return (
                  <tr key={i.id}>
                    <td style={td}>
                      {cg ? <><strong>{cg.nombre}</strong> <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{cg.codigo}</span></>
                        : <>{i.nombre} <span style={{ ...chip(AMBAR), marginLeft: 4 }}>Fuera del catálogo</span></>}
                      {cg && i.nombre && i.nombre !== cg.nombre && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>En el descriptor: {i.nombre}</div>}
                      <Prop o={i.origen} />
                    </td>
                    <td style={td}>{cg ? (ix.dimPorCod[cg.dimension] || cg.dimension || '—') : '—'}</td>
                    <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {cg && cg.meta != null ? `${n1(cg.meta)} ${cg.unidad || ''}` : (i.meta || '—')}
                      {cg && i.meta && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>descriptor: {i.meta}</div>}
                    </td>
                  </tr>
                )
              })}</tbody>
            </table>
          ) : <Vacio t="Sin indicadores: el cargo no responde por ningún indicador de Control de Gestión." />}
        </Seccion>

        <Seccion titulo="Requisitos">
          {req.length ? (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Tipo</th><th style={th}>Requisito</th><th style={th}>Exigencia</th></tr></thead>
              <tbody>{req.map(r => (
                <tr key={r.id}>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{TIPO_REQ[r.tipo] || r.tipo}</td>
                  <td style={td}>{r.descripcion}<Prop o={r.origen} /></td>
                  <td style={td}><span style={chip(r.exigencia === 'excluyente' ? '#B42318' : '#6E6E73')}>{r.exigencia === 'excluyente' ? 'Excluyente' : 'Deseable'}</span></td>
                </tr>
              ))}</tbody>
            </table>
          ) : <Vacio t="Sin requisitos definidos." />}
        </Seccion>

        <Seccion titulo="Competencias" nota="nivel exigido en la escala de Desempeño">
          {comp.length ? (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Competencia</th><th style={th}>Nivel exigido</th><th style={th}>Se mide en Desempeño</th></tr></thead>
              <tbody>{comp.map(c => (
                <tr key={c.id}>
                  <td style={td}><strong>{c.competencia}</strong><Prop o={c.origen} />{c.descripcion && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{c.descripcion}</div>}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{c.nivel_exigido ? <><strong>{c.nivel_exigido}</strong> de 5 · <span style={{ color: 'var(--text-muted)' }}>{ESCALA[c.nivel_exigido]}</span></> : '—'}</td>
                  <td style={td}>{c.desempeno_item ? (DES_ITEMS[c.desempeno_item] || c.desempeno_item) : <span style={{ color: 'var(--text-muted)' }}>No se evalúa hoy</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          ) : <Vacio t="Sin competencias definidas." />}
        </Seccion>

        <Seccion titulo="Condiciones y relaciones">
          <Fila l="Riesgos del cargo" v={p.riesgos || '—'} prop={oc.riesgos === 'propuesto'} />
          <Fila l="Elementos de protección" v={p.epp || '—'} prop={oc.epp === 'propuesto'} />
          {relac.length ? relac.map((r, i) => (
            <Fila key={i} l={r.tipo === 'externa' ? 'Relación externa' : 'Relación interna'} v={`${r.con || '—'}${r.motivo ? ` · ${r.motivo}` : ''}`} prop={r.origen === 'propuesto'} />
          )) : <Fila l="Relaciones" v="—" />}
        </Seccion>
      </div>

      <CargosVinculados p={p} d={d} ix={ix} links={links} puede={puede} vincular={vincular} desvincular={desvincular} conAviso={conAviso} />

      {puede && <FuentesPerfil p={p} cu={cu} onCambio={recargar} />}

      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: '4px 2px 0' }}>
        Estandarizado por {p.elaborado_por || '—'} el {fFecha(p.created_at)}
        {p.aprobado_at ? ` · aprobado por ${ix.usrPorId[p.aprobado_por] || p.aprobado_por || '—'} el ${fFecha(p.aprobado_at)}` : ' · sin aprobar'}
      </div>
    </div>
  )
}

// Funciones agrupadas por bloque, con su vínculo a procesos y la carga declarada
function TablaFunciones({ fun, ix }) {
  const conPct = fun.filter(f => f.pct_jornada != null)
  const total = conPct.length ? Math.round(conPct.reduce((s, f) => s + Number(f.pct_jornada), 0) * 10) / 10 : null
  const sinProc = fun.filter(f => !f.proceso_id).length
  const nProp = fun.filter(f => f.clasif_origen === 'propuesto').length
  const nota = fun.length
    ? `${fun.length} funciones · ${new Set(fun.map(f => f.proceso_id).filter(Boolean)).size} procesos${sinProc ? ` · ${sinProc} sin proceso asociado` : ''}${nProp ? ` · clasificación propuesta en ámbar (${nProp})` : ''}`
    : null
  let bloqueAnt = null
  return (
    <Seccion titulo="Funciones" nota={nota}
      extra={total != null && (
        <span style={{ fontSize: 12, fontWeight: 700, color: colorPct(total) }}>
          {n1(total)}% de la jornada{total > 100 ? ': supera la jornada' : ''}{conPct.length < fun.length ? ` (${conPct.length} de ${fun.length} con %)` : ''}
        </span>
      )}>
      {fun.length ? (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={{ ...th, width: 30 }}>#</th><th style={th}>Función</th><th style={th}>Tipo</th><th style={th}>Proceso</th>
              <th style={th}>En el proceso</th><th style={th}>Frecuencia</th><th style={{ ...th, textAlign: 'right' }}>% jornada</th>
              <th style={th}>Criticidad</th><th style={th}>Evidencia</th>
            </tr></thead>
            <tbody>
              {fun.map((f, i) => {
                const pr = f.proceso_id ? ix.procPorId[f.proceso_id] : null
                const cs = f.clasif_origen === 'propuesto' ? propuesto : {}
                const cab = f.bloque && f.bloque !== bloqueAnt
                bloqueAnt = f.bloque || bloqueAnt
                return [
                  cab && <tr key={`b-${f.id}`}><td colSpan={9} style={{ ...td, background: 'var(--bg-card)', fontWeight: 700, fontSize: 12 }}>{f.bloque}</td></tr>,
                  <tr key={f.id}>
                    <td style={{ ...td, color: 'var(--text-muted)' }}>{i + 1}</td>
                    <td style={{ ...td, minWidth: 260 }}>{f.descripcion}<Prop o={f.origen} /></td>
                    <td style={{ ...td, whiteSpace: 'nowrap', ...cs }}>{TIPO_F[f.tipo] || '—'}</td>
                    <td style={{ ...td, minWidth: 150, ...cs }}>{pr ? <><strong>{pr.id}</strong> {pr.nombre}</> : (f.proceso_id || <span style={{ color: 'var(--text-muted)', fontStyle: 'normal' }}>Sin proceso</span>)}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap', ...cs }}>{ROL_P[f.rol_proceso] || '—'}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap', ...cs }}>{FREC[f.frecuencia] || '—'}</td>
                    <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap', ...cs }}>{f.pct_jornada != null ? `${n1(f.pct_jornada)}%` : '—'}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{f.criticidad ? <span style={{ ...chip(CRIT[f.criticidad]?.c || '#6E6E73'), ...(f.clasif_origen === 'propuesto' ? { fontStyle: 'italic' } : {}) }}>{CRIT[f.criticidad]?.l || f.criticidad}</span> : '—'}</td>
                    <td style={{ ...td, color: 'var(--text-muted)', ...cs }}>{f.evidencia || '—'}</td>
                  </tr>,
                ]
              })}
            </tbody>
          </table>
        </div>
      ) : <Vacio t="Sin funciones cargadas." />}
    </Seccion>
  )
}

// Cargos del organigrama que usan este perfil
function CargosVinculados({ p, d, ix, links, puede, vincular, desvincular, conAviso }) {
  const [cargoSel, setCargoSel] = useState('')
  const [pct, setPct] = useState('')
  useEffect(() => { setCargoSel(''); setPct('') }, [p.id])
  const ya = new Set(links.map(l => l.cargo_id))
  const candidatos = d.cargos.filter(c => !ya.has(c.id))
    .sort((a, b) => (a.rol_codigo === p.rol_codigo ? 0 : 1) - (b.rol_codigo === p.rol_codigo ? 0 : 1) || a.nombre.localeCompare(b.nombre))
  const elegido = cargoSel ? ix.cargoPorId[Number(cargoSel)] : null
  const tienePrincipal = elegido ? (ix.linksCargo[elegido.id] || []).some(l => l.es_principal) : false
  const nPct = pct === '' ? null : Number(pct)
  const pctOk = !tienePrincipal || (nPct != null && nPct > 0 && nPct <= 100)

  return (
    <Seccion titulo="Cargos que usan este perfil" nota={links.length ? `${links.length} cargo(s) · ${links.reduce((s, l) => s + (ix.titulares[l.cargo_id] || 0), 0)} titular(es)` : null}>
      {links.length ? (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={th}>Cargo</th><th style={th}>Sucursal</th><th style={th}>Estado</th><th style={{ ...th, textAlign: 'right' }}>Titulares</th>
            <th style={th}>Uso del perfil</th>{puede && <th style={th} />}
          </tr></thead>
          <tbody>{links.map(l => {
            const c = ix.cargoPorId[l.cargo_id]
            const otros = (ix.linksCargo[l.cargo_id] || []).filter(x => x.perfil_id !== p.id).map(x => ix.perfilPorId[x.perfil_id]).filter(Boolean)
            return (
              <tr key={l.id}>
                <td style={td}><strong>{c.nombre}</strong>{otros.length > 0 && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>También usa: {otros.map(o => o.nombre).join(', ')}</div>}</td>
                <td style={td}>{ix.sucPorId[c.sucursal_id] || c.sucursal_id || '—'}</td>
                <td style={td}><span style={chip(ESTADO_C[c.estado]?.c || '#6E6E73')}>{ESTADO_C[c.estado]?.l || c.estado}</span></td>
                <td style={{ ...td, textAlign: 'right' }}>{ix.titulares[c.id] || 0}</td>
                <td style={td}>{l.es_principal ? 'Principal' : 'Complementario'}{l.pct_dedicacion != null ? ` · ${n1(l.pct_dedicacion)}%` : ''}</td>
                {puede && <td style={{ ...td, textAlign: 'right' }}>
                  <button onClick={() => window.confirm(`¿Quitar el perfil ${p.nombre} del cargo ${c.nombre}?`) && conAviso(() => desvincular(l.id), `${c.nombre} quedó sin este perfil.`)}
                    style={{ ...lnk, color: '#B42318', textDecoration: 'none', fontSize: 12 }}>Quitar</button>
                </td>}
              </tr>
            )
          })}</tbody>
        </table>
      ) : <Vacio t="Ningún cargo del organigrama usa este perfil todavía." />}
      {puede && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', borderTop: links.length ? 'none' : '1px solid var(--border)' }}>
          <select value={cargoSel} onChange={e => setCargoSel(e.target.value)} aria-label="Cargo a vincular" style={{ ...inp, minWidth: 280 }}>
            <option value="">Vincular a un cargo del organigrama…</option>
            {candidatos.map(c => <option key={c.id} value={c.id}>{c.nombre} · {ix.sucPorId[c.sucursal_id] || c.sucursal_id || '—'} ({ESTADO_C[c.estado]?.l || c.estado})</option>)}
          </select>
          {tienePrincipal && <>
            <label htmlFor={`pct-${p.id}`} style={{ fontSize: 12, color: 'var(--text-muted)' }}>Ese cargo ya tiene perfil principal. Dedicación a este perfil</label>
            <input id={`pct-${p.id}`} type="number" min={1} max={100} value={pct} onChange={e => setPct(e.target.value)} style={{ ...inp, width: 70 }} />
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>%</span>
          </>}
          <button disabled={!elegido || !pctOk} style={{ ...btnP, opacity: elegido && pctOk ? 1 : 0.5 }}
            onClick={() => conAviso(() => vincular(elegido.id, p.id, !tienePrincipal, tienePrincipal ? nPct : null), `${elegido.nombre} quedó con el perfil ${p.nombre}.`).then(() => { setCargoSel(''); setPct('') })}>
            {tienePrincipal ? 'Agregar como complementario' : 'Vincular'}
          </button>
        </div>
      )}
    </Seccion>
  )
}

// Descriptor original (texto extraído y archivo): solo Gestión de Personas
function FuentesPerfil({ p, cu, onCambio }) {
  const [fts, setFts] = useState(null)
  const [texto, setTexto] = useState({})
  const [err, setErr] = useState(null)
  const [subiendo, setSubiendo] = useState(false)

  const cargar = useCallback(async () => {
    const { data, error } = await supabase.from('org_perfil_fuentes').select('id,documento,recibido,storage_path,subido_por,created_at').eq('perfil_id', p.id).order('created_at')
    if (error) { setErr(error.message); setFts([]) } else setFts(data || [])
  }, [p.id])
  useEffect(() => { setTexto({}); setErr(null); cargar() }, [cargar])

  async function verTexto(f) {
    if (texto[f.id] !== undefined) { setTexto(t => { const n = { ...t }; delete n[f.id]; return n }); return }
    const { data, error } = await supabase.from('org_perfil_fuentes').select('texto').eq('id', f.id).single()
    if (error) { setErr(error.message); return }
    setTexto(t => ({ ...t, [f.id]: data?.texto || '(sin texto guardado)' }))
  }
  async function verArchivo(f) {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(f.storage_path, 300)
    if (error) { setErr(error.message); return }
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  async function subir(file, fuente) {
    if (!file) return
    setSubiendo(true); setErr(null)
    try {
      const path = `perfiles/${p.id}/${Date.now()}_${nombreSeguro(file.name)}`
      const up = await supabase.storage.from(BUCKET).upload(path, file, { upsert: false, contentType: file.type || undefined })
      if (up.error) throw up.error
      const r = fuente
        ? await supabase.from('org_perfil_fuentes').update({ storage_path: path, subido_por: cu?.id || null }).eq('id', fuente.id)
        : await supabase.from('org_perfil_fuentes').insert({ perfil_id: p.id, documento: file.name, storage_path: path, subido_por: cu?.id || null })
      if (r.error) throw r.error
      await cargar(); onCambio?.()
    } catch (e) { setErr(e.message || String(e)) } finally { setSubiendo(false) }
  }
  // Botón de subida (función, no componente: no se remonta en cada render)
  const subirBtn = (fuente, l) => (
    <label key={`sub-${fuente?.id ?? 'nuevo'}`} style={{ ...lnk, textDecoration: 'none', fontSize: 12, opacity: subiendo ? 0.5 : 1 }}>
      {subiendo ? 'Subiendo…' : l}
      <input type="file" disabled={subiendo} style={{ display: 'none' }} onChange={e => { subir(e.target.files?.[0], fuente); e.target.value = '' }}
        accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.webp,.heic,.txt" />
    </label>
  )

  return (
    <Seccion titulo="Descriptor original" nota="solo lo ve Gestión de Personas" extra={subirBtn(null, 'Agregar documento')}>
      {fts == null ? <Vacio t="Cargando…" /> : !fts.length ? <Vacio t="Sin documento original registrado." /> : fts.map(f => (
        <div key={f.id} style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
          <div style={{ display: 'flex', gap: 14, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <strong>{f.documento}</strong>
            <span style={{ color: 'var(--text-muted)' }}>recibido {fFecha(f.recibido)}</span>
            <button onClick={() => verTexto(f)} style={{ ...lnk, textDecoration: 'none', fontSize: 12 }}>{texto[f.id] !== undefined ? 'Ocultar texto' : 'Ver texto'}</button>
            {f.storage_path ? <button onClick={() => verArchivo(f)} style={{ ...lnk, textDecoration: 'none', fontSize: 12 }}>Abrir archivo</button> : subirBtn(f, 'Adjuntar archivo original')}
          </div>
          {texto[f.id] !== undefined && (
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 12, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, padding: 10, margin: '8px 0 2px', maxHeight: 360, overflowY: 'auto' }}>{texto[f.id]}</pre>
          )}
        </div>
      ))}
      {err && <div style={{ padding: '8px 14px', fontSize: 12, color: '#B42318' }}>{err}</div>}
    </Seccion>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// SECCIÓN EN LA FICHA DEL CARGO (Organigrama)
// ═══════════════════════════════════════════════════════════════════════════
const secTitulo = { fontSize: 10.5, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }
const tagF = c => ({ fontSize: 9, fontWeight: 800, padding: '1px 7px', borderRadius: 100, background: `${c}18`, color: c, whiteSpace: 'nowrap', flexShrink: 0 })

export function PerfilEnFicha({ cargo, cu, puedeEditar, onCambio }) {
  const [st, setSt] = useState({ cargando: true, links: [] })
  const [lista, setLista] = useState(null)
  const [sel, setSel] = useState('')
  const [pct, setPct] = useState('')
  const [trab, setTrab] = useState(false)
  const [err, setErr] = useState(null)

  const cargar = useCallback(async () => {
    setErr(null)
    const l = await supabase.from('org_cargo_perfil').select('id,perfil_id,es_principal,pct_dedicacion').eq('cargo_id', cargo.id).eq('activo', true)
    if (l.error) { setSt({ cargando: false, links: [], falta: esFaltaTabla(l.error) }); if (!esFaltaTabla(l.error)) setErr(l.error.message); return }
    const ids = [...new Set((l.data || []).map(x => x.perfil_id))]
    let perf = [], fun = [], req = [], ind = []
    if (ids.length) {
      const [p, f, r, i] = await Promise.all([
        supabase.from('org_perfiles').select('id,codigo,nombre,estado,proposito').in('id', ids),
        supabase.from('org_perfil_funciones').select('perfil_id,criticidad,pct_jornada').in('perfil_id', ids).eq('activo', true),
        supabase.from('org_perfil_requisitos').select('perfil_id,descripcion').in('perfil_id', ids).eq('activo', true).eq('exigencia', 'excluyente'),
        supabase.from('org_perfil_indicadores').select('perfil_id').in('perfil_id', ids).eq('activo', true),
      ])
      perf = p.data || []; fun = f.data || []; req = r.data || []; ind = i.data || []
    }
    const links = (l.data || []).map(x => {
      const fx = fun.filter(f => f.perfil_id === x.perfil_id)
      return { ...x, perfil: perf.find(p => p.id === x.perfil_id), nFun: fx.length, nCrit: fx.filter(f => f.criticidad === 'A').length,
        excl: req.filter(r => r.perfil_id === x.perfil_id).map(r => r.descripcion), nInd: ind.filter(i => i.perfil_id === x.perfil_id).length }
    }).filter(x => x.perfil).sort((a, b) => (b.es_principal ? 1 : 0) - (a.es_principal ? 1 : 0))
    setSt({ cargando: false, links })
  }, [cargo.id])

  useEffect(() => { setSel(''); setPct(''); setLista(null); setSt({ cargando: true, links: [] }); cargar() }, [cargar])

  // Perfiles disponibles para vincular (solo quien edita), los del mismo rol primero
  useEffect(() => {
    if (!puedeEditar || lista || st.falta || st.cargando) return
    supabase.from('org_perfiles').select('id,codigo,nombre,estado,rol_codigo').eq('activo', true).order('codigo')
      .then(r => setLista((r.data || []).sort((a, b) => (a.rol_codigo === cargo.rol_codigo ? 0 : 1) - (b.rol_codigo === cargo.rol_codigo ? 0 : 1))), () => setLista([]))
  }, [puedeEditar, lista, st.falta, st.cargando, cargo.rol_codigo])

  if (st.falta) return null   // base sin el módulo: la ficha sigue como antes

  const tienePrincipal = st.links.some(l => l.es_principal)
  const ya = new Set(st.links.map(l => l.perfil_id))
  const opciones = (lista || []).filter(p => !ya.has(p.id))
  const nPct = pct === '' ? null : Number(pct)
  const pctOk = !tienePrincipal || (nPct != null && nPct > 0 && nPct <= 100)

  async function vincular() {
    setTrab(true); setErr(null)
    try {
      const { error } = await supabase.from('org_cargo_perfil').insert({ cargo_id: cargo.id, perfil_id: Number(sel), es_principal: !tienePrincipal,
        pct_dedicacion: tienePrincipal ? nPct : null, asignado_por: cu?.id || null })
      if (error) throw error
      setSel(''); setPct('')
      await cargar(); await onCambio?.()
    } catch (e) { setErr(e.message || String(e)) } finally { setTrab(false) }
  }
  async function quitar(l) {
    if (!window.confirm(`¿Quitar el perfil ${l.perfil.nombre} de este cargo?`)) return
    setTrab(true); setErr(null)
    try {
      const { error } = await supabase.from('org_cargo_perfil').update({ activo: false, desactivado_at: new Date().toISOString() }).eq('id', l.id)
      if (error) throw error
      await cargar(); await onCambio?.()
    } catch (e) { setErr(e.message || String(e)) } finally { setTrab(false) }
  }

  return (
    <div style={{ marginBottom: 16 }}>
      <div style={secTitulo}>Perfil del cargo</div>
      {st.cargando ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Cargando…</div>
        : !st.links.length ? (
          <div style={{ fontSize: 12.5, color: '#B25E09', fontStyle: 'italic', marginBottom: 8 }}>Sin perfil asignado: el cargo no tiene funciones escritas.</div>
        ) : st.links.map(l => {
          const est = ESTADO_P[l.perfil.estado] || ESTADO_P.borrador
          return (
            <div key={l.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '9px 11px', marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button onClick={() => abrirPerfilCargo(l.perfil.id)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, fontWeight: 700, color: 'var(--accent)', textAlign: 'left', fontFamily: 'inherit' }}>
                  {l.perfil.nombre}
                </button>
                <span style={tagF(est.c)}>{est.l}</span>
                {!l.es_principal && <span style={tagF('#175CD3')}>Complementario{l.pct_dedicacion != null ? ` · ${n1(l.pct_dedicacion)}%` : ''}</span>}
                <span style={{ fontSize: 10.5, color: 'var(--text-muted)', marginLeft: 'auto' }}>{l.perfil.codigo}</span>
              </div>
              {l.perfil.proposito && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.45, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{l.perfil.proposito}</div>
              )}
              <div style={{ fontSize: 11.5, marginTop: 5 }}>
                {l.nFun} funciones{l.nCrit ? ` (${l.nCrit} críticas)` : ''} · {l.nInd} indicadores
                {l.excl.length > 0 && <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>Excluyente: {l.excl.join(' · ')}</div>}
              </div>
              {puedeEditar && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 14, marginTop: 6 }}>
                  <button onClick={() => abrirPerfilCargo(l.perfil.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent)', fontSize: 11.5, fontWeight: 700, padding: 0 }}>Ver perfil</button>
                  <button onClick={() => quitar(l)} disabled={trab} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#FF3B30', fontSize: 11.5, fontWeight: 700, padding: 0 }}>Quitar del cargo</button>
                </div>
              )}
            </div>
          )
        })}
      {puedeEditar && !st.cargando && (
        lista && !lista.length ? (
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Aún no hay perfiles cargados para vincular.</div>
        ) : (
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <select value={sel} onChange={e => setSel(e.target.value)} aria-label="Perfil a vincular"
              style={{ padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, background: 'var(--bg-surface)', color: 'var(--text)', fontFamily: 'inherit', flex: 1, minWidth: 0 }}>
              <option value="">{tienePrincipal ? 'Agregar perfil complementario…' : 'Vincular un perfil…'}</option>
              {opciones.map(p => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}{p.rol_codigo === cargo.rol_codigo ? ' (mismo rol)' : ''}</option>)}
            </select>
            {tienePrincipal && sel && (
              <input type="number" min={1} max={100} value={pct} onChange={e => setPct(e.target.value)} placeholder="%" aria-label="Porcentaje de dedicación"
                style={{ width: 56, padding: '6px 6px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, fontFamily: 'inherit' }} />
            )}
            <button onClick={vincular} disabled={!sel || !pctOk || trab}
              style={{ padding: '6px 11px', background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 600, opacity: sel && pctOk && !trab ? 1 : 0.5 }}>
              {tienePrincipal ? 'Agregar' : 'Vincular'}
            </button>
          </div>
        )
      )}
      {err && <div style={{ fontSize: 12, color: '#FF3B30', marginTop: 4 }}>⚠️ {err}</div>}
    </div>
  )
}
