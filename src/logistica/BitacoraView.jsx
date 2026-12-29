// ═══════════════════════════════════════════════════════════════════════════
// BitacoraView.jsx — Bitácora diaria de operaciones
// Outlet de Puertas · Módulo Logística
//
// Tres vistas según rol:
//   DÍA          captura del checklist + dotación + tareas, con contraste
//                declarado vs sistema (picking/recepciones/mermas/inventarios)
//   HISTÓRICO    worklist de bitácoras por bodega, con validación (jefe/director)
//   CUMPLIMIENTO grilla semanal tipo tablero + motivos de incumplimiento
//
// Tablas: log_bitacora, log_bitacora_lineas, log_bitacora_linea_trab,
//         log_bitacora_turnos, log_bit_actividades, log_bit_temas,
//         log_bit_motivos, log_bit_actividad_sucursal
// Vistas: v_log_bit_checklist, v_log_bit_evidencia, v_log_bitacora_resumen
// RPC:    fn_log_bit_dotacion(bodega, fecha) — dotación vigente según Personas,
//         turno de Workera, presencia sugerida por la marcación y HH.EE. de Personas
//
// Reglas v2 (desde config_sistema.bitacora_reglas_v2_desde, 04-12-2026):
//   · "No aplica" exige motivo; Charla, Orden y Limpieza no lo admiten
//   · un "No aplica" que contradice al WMS cuenta como no realizado
//   · las HH.EE. no se digitan: se muestran las autorizadas en Personas
//   · la bitácora enviada sin desvíos se valida sola (fn_log_bit_autovalidar)
//
// Días y plazo (desde config_sistema.bitacora_calendario_desde, 01-12-2026):
//   · cuentan los días en que la bodega opera según la planificación de turnos
//   · plazo: 12:00 del día de operación siguiente (log_bit_plazos)
//   · dirección puede justificar un día; un borrador no cuenta en ninguna pantalla
//   · se envía aunque haya horas extra sin decidir en Personas: queda como desvío
//   Lectura única de los días: bitacoraDias.js · pantallas: BitacoraDias.jsx
// ═══════════════════════════════════════════════════════════════════════════

import React, { useState, useEffect, useMemo, useRef } from 'react'
import { supabase } from '../supabase'
import { PanelValidacionCierre } from '../rrhh/asistencia/PanelValidacionCierre'
import { css, subInicial, useNavMenu } from './ui_compartida.jsx'
import PlanDelDiaBitacora from './PlanDelDiaBitacora.jsx'
import { esAdminLog } from './InvAnular.jsx'
import { EstadoDelDia, DetalleMes, PlazoEnvio, AprobadoresHHEE } from './BitacoraDias.jsx'
import { estadoDia, resumenBodega, fPlazo, fueEnviada, tieneReglasNuevas } from './bitacoraDias.js'

// ── Paleta institucional (misma del módulo Inventario) ──────────────────────
const BV = {
  navy:'#16213E', ink:'#1C1C1E', slate:'#6E6E73', line:'#DADADF', lineSoft:'#ECECEF',
  rojo:'#B42318', verde:'#1E7A44', ambar:'#B25E09', azul:'#175CD3',
  bgHead:'#F4F4F6', bgHover:'#F7F7F9',
}

const AVANCES = [
  {k:'REALIZADO',    l:'Realizado',    c:BV.verde},
  {k:'PARCIAL',      l:'Parcial',      c:BV.ambar},
  {k:'NO_REALIZADO', l:'No realizado', c:BV.rojo},
  {k:'NO_APLICA',    l:'No aplica',    c:BV.slate},
]
const TURNOS = [
  {k:'COMPLETO', l:'Completo'}, {k:'MANANA', l:'Mañana'},
  {k:'TARDE',    l:'Tarde'},    {k:'NOCHE',  l:'Noche'}, {k:'PARCIAL', l:'Parcial'},
]
const PRESENCIAS = [
  {k:'PRESENTE',          l:'Presente',        c:BV.verde},
  {k:'AUSENTE',           l:'Ausente',         c:BV.rojo},
  {k:'PERMISO',           l:'Permiso',         c:BV.ambar},
  {k:'VACACIONES',        l:'Vacaciones',      c:BV.azul},
  {k:'LICENCIA',          l:'Licencia',        c:BV.azul},
  {k:'APOYO_OTRA_BODEGA', l:'Apoyo en otra',   c:BV.slate},
]
// Novedades de Workera / Personas que explican un día sin marcas
const NOVEDADES = {
  licencia_medica:'Licencia', vacaciones:'Vacaciones', permiso_con_goce:'Permiso',
  permiso_sin_goce:'Permiso sin goce', otro:'Novedad en Personas',
}
// Evidencia del WMS por actividad (log_bit_actividades.evidencia ↔ columnas de v_log_bit_evidencia)
const EVIDENCIA = {
  entradas:      {uno:'recepción',          varios:'recepciones'},
  despachos:     {uno:'despacho',           varios:'despachos'},
  retiros:       {uno:'retiro entregado',   varios:'retiros entregados'},
  inv_ciclicos:  {uno:'inventario cíclico', varios:'inventarios cíclicos'},
  inv_generales: {uno:'inventario general', varios:'inventarios generales'},
}
const FLUJOS = [
  {k:'ENTRADA',  l:'Entradas',   c:'#1E7A44', d:'Recepciones de proveedor, CD o traslados entrantes'},
  {k:'SALIDA',   l:'Salidas',    c:'#175CD3', d:'Picking, retiros de cliente y despachos'},
  {k:'TRASLADO', l:'Traslados',  c:'#B25E09', d:'Reposiciones y devoluciones entre bodegas'},
  {k:'BAJA',     l:'Bajas',      c:'#B42318', d:'Mermas y consumos que salen de stock'},
  {k:'CONTEO',   l:'Conteos',    c:'#16213E', d:'Inventarios cíclicos y generales'},
]
const CAT_CHECKS = [
  {k:'ordenada',         l:'ORDEN',      d:'Producto apilado y alineado según estándar'},
  {k:'en_ubicacion',     l:'UBICACIÓN',  d:'Lo físico corresponde al layout asignado'},
  {k:'etiquetada',       l:'ETIQUETADO', d:'Etiquetas de SKU y precio visibles y correctas'},
  {k:'sin_danos',        l:'SIN DAÑOS',  d:'Sin embalajes rotos, cajas vacías ni producto dañado a la vista'},
  {k:'acceso_despejado', l:'ACCESO',     d:'Pasillo y frente de la categoría despejados'},
]
// Guía de llenado — ejemplos tomados de la operación real de las bodegas
const GUIA = {
  checklist: {
    t:'Cómo registrar las actividades',
    p:[
      'Una fila por actividad del turno. El tema precisa dónde o sobre qué se trabajó: "Orden" no dice nada, "Orden — Bodega importaciones" sí.',
      'Marca el avance con un clic. Si quedó Parcial o No realizado, el motivo es obligatorio: es el dato que después muestra qué frena la operación mes a mes.',
      'Asigna operarios tocando sus nombres. Sirve para ver carga de trabajo real, no para controlar a nadie.',
      'Usa "No aplica" solo cuando la actividad no correspondía ese día, y elige por qué. Un olvido es "No realizado". Charla, Orden y Limpieza son diarias: no admiten "No aplica".',
      'Si el WMS registró movimiento (recepciones, despachos, retiros, inventarios) y marcas "No aplica", la fila se pone roja y cuenta como no realizada.',
    ],
    ej:[
      ['Bien', 'Cambios de pallets — Paneles acústicos — Parcial — Falta de insumos — Andrés G., Mauricio V.'],
      ['Bien', 'Inventario general — No aplica — No estaba programada para hoy'],
      ['Mal',  'Recepción — No aplica — (el WMS registra 3 recepciones ese día)'],
    ],
  },
  turnos: {
    t:'Cómo registrar la dotación',
    p:[
      'La lista sale de Personas: quien ya egresó no aparece. El turno programado y la marcación vienen de Workera.',
      'La presencia viene sugerida por la marcación. Revísala y corrígela solo si el día fue distinto.',
      'Si alguien no estuvo presente, la observación es obligatoria: quién lo reemplazó o cómo se cubrió el trabajo.',
      'Las horas extra no se digitan: se muestran las autorizadas en Personas. Las pendientes se validan en "Validación de jornada de tu equipo".',
      'Si vino alguien de otra bodega a apoyar, márcalo en su bodega de origen como "Apoyo en otra".',
    ],
    ej:[
      ['Bien', 'Pedro Maraboli — Ausente (sin marcación) — "No vino, lo cubrió Sebastián R. en despacho"'],
      ['Mal',  'Pedro Maraboli — Ausente — (sin observación)'],
    ],
  },
  cierre: {
    t:'Cómo hacer el cierre de bodega',
    p:[
      'Es un recorrido físico al terminar el turno, categoría por categoría. Toma unos minutos y es lo que evita que el desorden se acumule sin que nadie lo note.',
      'Si la categoría está bien en los cinco puntos, usa "Todo OK" y sigue. Solo detente en lo que está mal.',
      'Cada observación exige nota concreta: "3 pallets de Wall Panel en el pasillo" sirve; "desordenado" no.',
      'Lo observado se arrastra día a día hasta que vuelva a quedar todo OK. En Cumplimiento vas a ver cuántos días lleva cada cosa sin resolverse.',
      'Si no alcanzaste a revisar una categoría, márcala N/R y di por qué. Es preferible al OK falso.',
    ],
    ej:[
      ['Bien', 'Wall Panel — Orden OBS, Acceso OBS — "Cajas vacías apiladas frente al rack, sin espacio para contar"'],
      ['Mal',  'Wall Panel — Orden OBS — "está desordenado"'],
    ],
  },
  tareas: {
    t:'Cómo usar las tareas',
    p:[
      'Toda actividad incumplida puede convertirse en tarea con un clic desde la pestaña Actividades: queda con el motivo como título y ligada a la bitácora del día.',
      'Ponle fecha límite. Sin fecha, la tarea no aparece como vencida y nadie la persigue.',
      'Asígnala a una persona. Una tarea de todos es una tarea de nadie.',
      'Las vencidas viajan en el reporte diario al director de operaciones.',
    ],
    ej:[
      ['Bien', 'ALTA — "Reponer zunchos para cambio de pallets" — límite mañana — Pablo Olivares'],
      ['Mal',  'NORMAL — "Ver tema pallets" — sin límite — sin asignar'],
    ],
  },
}

function GuiaPanel({seccion, abierto, onToggle}) {
  const g = GUIA[seccion]
  if (!g) return null
  return (
    <div style={{border:`1px solid ${BV.line}`, borderRadius:4, marginBottom:12,
      background:abierto ? '#FBFBFC' : '#fff'}}>
      <div onClick={onToggle} style={{display:'flex', alignItems:'center', gap:8, padding:'7px 12px',
        cursor:'pointer', userSelect:'none'}}>
        <span style={{fontSize:10, fontWeight:800, letterSpacing:0.6, color:BV.navy,
          border:`1px solid ${BV.navy}`, borderRadius:2, padding:'1px 5px'}}>?</span>
        <span style={{fontSize:11.5, fontWeight:700, color:BV.ink}}>{g.t}</span>
        <span style={{marginLeft:'auto', fontSize:10.5, fontWeight:700, color:BV.slate}}>
          {abierto ? 'OCULTAR' : 'VER GUÍA'}
        </span>
      </div>
      {abierto && (
        <div style={{padding:'2px 14px 12px', borderTop:`1px solid ${BV.lineSoft}`}}>
          <ul style={{margin:'10px 0 12px', paddingLeft:18, fontSize:12, color:BV.ink, lineHeight:1.65}}>
            {g.p.map((x,i)=><li key={i} style={{marginBottom:4}}>{x}</li>)}
          </ul>
          {g.ej.map(([tipo, txt], i) => (
            <div key={i} style={{display:'flex', gap:8, alignItems:'flex-start', marginBottom:5}}>
              <span style={{fontSize:9.5, fontWeight:800, letterSpacing:0.5, minWidth:34,
                textAlign:'center', borderRadius:2, padding:'2px 4px', marginTop:1,
                color: tipo==='Bien' ? BV.verde : BV.rojo,
                border:`1px solid ${(tipo==='Bien'?BV.verde:BV.rojo)}55`}}>
                {tipo==='Bien' ? 'SÍ' : 'NO'}
              </span>
              <span style={{fontSize:11.5, color: tipo==='Bien' ? BV.ink : BV.slate,
                fontStyle: tipo==='Bien' ? 'normal' : 'italic'}}>{txt}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const ESTADOS_BIT = {
  SIN_CREAR: {l:'SIN CREAR', c:BV.slate},
  BORRADOR:  {l:'BORRADOR',  c:BV.slate},
  ENVIADO:   {l:'ENVIADO',   c:BV.azul},
  VALIDADO:  {l:'VALIDADO',  c:BV.verde},
  OBSERVADO: {l:'OBSERVADO', c:BV.rojo},
}
const BODEGAS = [
  {k:'cd_mp', l:'CD Maipú'}, {k:'lg', l:'La Granja'},
  {k:'mp',    l:'Tienda Maipú'}, {k:'la', l:'Los Ángeles'},
]

const hoyISO  = () => new Date().toLocaleDateString('en-CA', {timeZone:'America/Santiago'})
const fmtF    = d => d ? new Date(d+'T12:00:00').toLocaleDateString('es-CL',
  {weekday:'long', day:'numeric', month:'long'}) : ''

const bvBtn = v => ({
  fontFamily:'inherit', fontSize:11, fontWeight:700, letterSpacing:0.6, cursor:'pointer',
  padding:'8px 14px', borderRadius:3, transition:'all .12s', whiteSpace:'nowrap',
  ...(v==='solid'   ? {background:BV.navy, color:'#fff', border:`1px solid ${BV.navy}`}
    : v==='danger'  ? {background:'#fff', color:BV.rojo, border:`1px solid ${BV.rojo}70`}
    : v==='outline' ? {background:'#fff', color:BV.navy, border:`1px solid ${BV.line}`}
    :                 {background:'transparent', color:BV.slate, border:'1px solid transparent'}),
})
const bvInput = w => ({
  fontFamily:'inherit', fontSize:12, color:BV.ink, background:'#fff',
  border:`1px solid ${BV.line}`, borderRadius:3, padding:'6px 9px', width:w, outline:'none',
})
const tdS = {padding:'8px 12px', verticalAlign:'top', color:BV.ink, fontSize:12.5}
const thS = num => ({
  padding:'8px 12px', textAlign:num?'right':'left', fontSize:10, fontWeight:700,
  letterSpacing:0.6, color:BV.slate, textTransform:'uppercase', whiteSpace:'nowrap',
  borderBottom:`1px solid ${BV.line}`,
})

// Panel de ayuda plegable: se abre una vez, el jefe lo cierra y no molesta más
function BvGuia({titulo, children, id}) {
  const [abierto, setAbierto] = useState(false)
  return (
    <div style={{marginBottom:10}}>
      <div onClick={()=>setAbierto(v=>!v)}
        style={{display:'inline-flex', alignItems:'center', gap:6, cursor:'pointer',
          fontSize:10.5, fontWeight:700, letterSpacing:0.6, color:BV.azul, userSelect:'none'}}>
        <span style={{display:'inline-flex', alignItems:'center', justifyContent:'center',
          width:14, height:14, borderRadius:'50%', border:`1.5px solid ${BV.azul}`,
          fontSize:9, fontWeight:800}}>?</span>
        {abierto ? 'OCULTAR GUÍA' : (titulo || 'CÓMO SE LLENA')}
      </div>
      {abierto && (
        <div style={{marginTop:8, padding:'12px 14px', background:'#F7F9FC',
          border:`1px solid ${BV.line}`, borderLeft:`3px solid ${BV.azul}`, borderRadius:3,
          fontSize:11.5, lineHeight:1.65, color:BV.ink}}>
          {children}
        </div>
      )}
    </div>
  )
}
const Ej = ({children}) => (
  <div style={{margin:'4px 0 0 0', padding:'5px 9px', background:'#fff',
    border:`1px solid ${BV.line}`, borderRadius:2, fontSize:11, color:BV.slate}}>
    <strong style={{color:BV.ink, fontWeight:700}}>Ejemplo: </strong>{children}
  </div>
)

function BvKpi({label, value, sub, c=BV.ink}) {
  return (
    <div style={{padding:'10px 18px', borderRight:`1px solid ${BV.lineSoft}`, minWidth:118, flex:'1 0 auto'}}>
      <div style={{fontSize:10, fontWeight:700, letterSpacing:0.7, color:BV.slate, textTransform:'uppercase'}}>{label}</div>
      <div style={{fontSize:21, fontWeight:800, color:c, letterSpacing:-0.3, fontVariantNumeric:'tabular-nums', marginTop:2}}>{value}</div>
      {sub ? <div style={{fontSize:10.5, color:BV.slate, marginTop:1}}>{sub}</div> : null}
    </div>
  )
}
function BvPunto({estado}) {
  const e = ESTADOS_BIT[estado] || ESTADOS_BIT.BORRADOR
  return (
    <span style={{display:'inline-flex', alignItems:'center', gap:6, fontSize:10.5,
      fontWeight:700, letterSpacing:0.4, color:e.c, whiteSpace:'nowrap'}}>
      <span style={{width:7, height:7, borderRadius:'50%', background:e.c, flexShrink:0}}/>{e.l}
    </span>
  )
}
// Selector segmentado: reemplaza el <select> de avance para que se marque en un clic
function BvSeg({opciones, valor, onChange, ancho}) {
  return (
    <div style={{display:'inline-flex', border:`1px solid ${BV.line}`, borderRadius:3, overflow:'hidden'}}>
      {opciones.map(o=>(
        <div key={o.k} onClick={()=>onChange(o.k===valor?null:o.k)}
          style={{padding:'5px 10px', fontSize:10.5, fontWeight:700, letterSpacing:0.3,
            cursor:'pointer', whiteSpace:'nowrap', minWidth:ancho, textAlign:'center',
            borderRight:`1px solid ${BV.lineSoft}`,
            background:valor===o.k ? (o.c||BV.navy) : '#fff',
            color:valor===o.k ? '#fff' : BV.slate, transition:'all .1s'}}>
          {o.l}
        </div>
      ))}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// soloSuc: null = ve todas las bodegas · array de códigos = acotado a esa familia.
// Lo calcula LogisticaApp con alcanceMermasFamilia(), el mismo criterio de Mermas:
// cada bodega responde por la suya y el CD es una bodega más. Solo gerencia y
// administración del sistema ven el consolidado.
const BITA_TABS = ['dia','hist','cumpl','riesgo']  // subpantallas navegables desde el menú superior

export default function BitacoraView({cu, sucs = [], soloSuc = undefined, onBack, nav, onSub, embebido = false, planPerm = null, onAbrirPlan}) {
  // Fallback defensivo por si el módulo se monta sin la prop (no debería ocurrir)
  const ROLES_GLOBAL = ['admin','admin_sistema','dir_general','gerente','director']
  const alcance = useMemo(() => {
    if (soloSuc !== undefined) return soloSuc            // lo que decidió el shell
    if (ROLES_GLOBAL.includes(cu?.rol)) return null
    const base = cu?.contexto_activo_sesion || cu?.sucursal_codigo
    if (!base) return ['__sin_sucursal__']
    const padre = sucs.find(s=>s.codigo===base)?.codigo_padre || base
    const hijos = sucs.filter(s=>s.codigo_padre===padre).map(s=>s.codigo)
    return [padre, ...hijos]
  }, [soloSuc, cu?.rol, cu?.contexto_activo_sesion, cu?.sucursal_codigo, sucs])

  const esGlobal = alcance === null
  // Justificar días y cambiar el plazo: administración de Logística real, no «ver como»
  const esDir = esAdminLog(cu)
  // Códigos que este usuario puede consultar; [] cuando ve todo
  const scope = useMemo(() => Array.isArray(alcance) ? alcance : [], [alcance])

  const bodegasVisibles = useMemo(() => {
    if (esGlobal) return BODEGAS
    return BODEGAS.filter(b => scope.includes(b.k))
  }, [esGlobal, scope])

  const [vista,   setVista]   = useState(()=>subInicial(nav, BITA_TABS, 'dia'))
  useNavMenu(nav, s=>{ if(BITA_TABS.includes(s)) setVista(s) }, vista, onSub, BITA_TABS)
  const [bodega,  setBodega]  = useState(bodegasVisibles[0]?.k || null)
  const [fecha,   setFecha]   = useState(hoyISO())
  const [msg,     setMsg]     = useState(null)
  // FIX-BIT-05: cambiar fecha/bodega/pestaña con cambios sin guardar los borraba en silencio
  const sucioRef = useRef(false)
  const salir = (fn) => {
    if (sucioRef.current && !window.confirm('Tienes cambios sin guardar en esta bitácora.\nSi sales ahora se pierden. ¿Salir igual?')) return
    sucioRef.current = false
    fn()
  }

  const flash = (tipo, texto) => { setMsg({tipo, texto}); setTimeout(()=>setMsg(null), 4000) }

  // El usuario no tiene ninguna bodega en su alcance → no se muestra nada
  if (!esGlobal && bodegasVisibles.length === 0) return (
    <div style={css.body}>
      <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff',
        padding:'28px 26px', maxWidth:520, margin:'36px auto 0'}}>
        <div style={{fontSize:10.5, fontWeight:700, letterSpacing:1.2, color:BV.slate,
          textTransform:'uppercase'}}>Logística · Bitácora</div>
        <div style={{fontSize:17, fontWeight:800, color:BV.ink, margin:'4px 0 10px'}}>
          Sin bodega asignada
        </div>
        <div style={{fontSize:13, color:BV.slate, lineHeight:1.55}}>
          Tu cuenta no tiene una bodega asociada en Logística, así que no hay bitácora que mostrar.
          Pídele a un administrador que te asigne la sucursal correspondiente.
        </div>
      </div>
    </div>
  )

  const TABS = [
    {k:'dia',    l:'DÍA'},
    {k:'hist',   l:'HISTÓRICO'},
    {k:'cumpl',  l:'CUMPLIMIENTO'},
    {k:'riesgo', l:'PRIORIDAD DE INVENTARIO'},
  ]

  return (
    <div style={css.body}>
      {/* Header */}
      <div style={{display:'flex', justifyContent:'space-between', alignItems:'flex-end',
        flexWrap:'wrap', gap:10, marginBottom:12}}>
        <div>
          <div style={{fontSize:10.5, fontWeight:700, letterSpacing:1.2, color:BV.slate, textTransform:'uppercase'}}>
            Logística · Operaciones
          </div>
          <div style={{fontSize:21, fontWeight:800, color:BV.ink, letterSpacing:-0.3, marginTop:2}}>
            Bitácora diaria
          </div>
        </div>
        <div style={{display:'flex', gap:8, alignItems:'center'}}>
          {bodegasVisibles.length > 1 && (
            <select style={bvInput(150)} value={bodega} onChange={e=>{ const v=e.target.value; salir(()=>setBodega(v)) }}>
              {bodegasVisibles.map(b=><option key={b.k} value={b.k}>{b.l}</option>)}
            </select>
          )}
          {vista==='dia' && (
            <input type="date" style={bvInput(140)} value={fecha}
              onChange={e=>{ const v=e.target.value; if (v) salir(()=>setFecha(v)) }} max={hoyISO()}/>
          )}
          {onBack && <button onClick={()=>salir(onBack)} style={bvBtn('ghost')}>← VOLVER</button>}
        </div>
      </div>

      {/* Tabs */}
      <div style={{display:embebido?'none':'flex', gap:26, borderBottom:`1px solid ${BV.line}`, marginBottom:14}}>
        {TABS.map(t=>(
          <div key={t.k} onClick={()=>{ if (t.k!==vista) salir(()=>setVista(t.k)) }}
            style={{padding:'8px 2px 9px', cursor:'pointer', fontSize:12, fontWeight:700,
              letterSpacing:0.8, color:vista===t.k?BV.ink:BV.slate,
              borderBottom:vista===t.k?`2px solid ${BV.navy}`:'2px solid transparent',
              marginBottom:-1, userSelect:'none'}}>
            {t.l}
          </div>
        ))}
      </div>

      {msg && (
        <div style={{padding:'8px 14px', marginBottom:12, borderRadius:3, fontSize:12, fontWeight:600,
          background: msg.tipo==='ok' ? '#F0F7F3' : '#FCF3F1',
          border: `1px solid ${msg.tipo==='ok' ? BV.verde : BV.rojo}40`,
          borderLeft: `3px solid ${msg.tipo==='ok' ? BV.verde : BV.rojo}`,
          color: msg.tipo==='ok' ? BV.verde : BV.rojo}}>
          {msg.texto}
        </div>
      )}

      {/* Plan del día desde la planificación de turnos y tareas (solo con acceso a la planificación) */}
      {vista==='dia' && planPerm && <PlanDelDiaBitacora bodega={bodega} fecha={fecha}
                                       onAbrir={onAbrirPlan ? ()=>salir(onAbrirPlan) : undefined}/>}
      {vista==='dia'   && <VistaDia    cu={cu} bodega={bodega} fecha={fecha} flash={flash} esGlobal={esGlobal}
                                       esDir={esDir} sucs={sucs} onSucio={v=>{ sucioRef.current = v }}/>}
      {vista==='hist'  && <VistaHist   cu={cu} bodega={bodega} flash={flash} esGlobal={esGlobal} scope={scope}
                                       onAbrir={(f)=>{setFecha(f); setVista('dia')}}/>}
      {vista==='cumpl'  && <VistaCumpl  bodegas={bodegasVisibles} esGlobal={esGlobal} scope={scope} esDir={esDir} flash={flash}
                                        onAbrir={(b, f)=>{ setBodega(b); setFecha(f); setVista('dia') }}/>}
      {vista==='riesgo' && <VistaRiesgo bodegas={bodegasVisibles} esGlobal={esGlobal} scope={scope} bodega={bodega}/>}
    </div>
  )
}

// ═══════════════════════ VISTA DÍA — captura ═══════════════════════════════
function VistaDia({cu, bodega, fecha, flash, esGlobal, esDir = false, sucs = [], onSucio}) {
  const [loading, setLoading]   = useState(true)
  const [guardando, setGuard]   = useState(false)
  const [bit, setBit]           = useState(null)
  const [checklist, setCheck]   = useState([])
  const [lineas, setLineas]     = useState({})   // actividad_codigo → {tema, avance, motivo, observacion, trabajadores:[]}
  const [operarios, setOper]    = useState([])
  const [turnos, setTurnos]     = useState({})   // trabajador_id → {turno, presencia, hh_extra, observacion}
  const [motivos, setMotivos]   = useState([])   // motivos de incumplimiento (Parcial / No realizado)
  const [motivosNA, setMotNA]   = useState([])   // motivos de "No aplica"
  const [evid, setEvid]         = useState(null) // evidencia del WMS del día (v_log_bit_evidencia)
  const [v2Desde, setV2Desde]   = useState(null) // config_sistema.bitacora_reglas_v2_desde
  const reglasV2 = !!v2Desde && fecha >= v2Desde
  // Las reglas de "No aplica" rigen desde esa fecha: una bitácora anterior se lee con sus reglas
  const aplicaV2 = !v2Desde || fecha >= v2Desde
  // Sucursal + bodega auxiliar = una sola unidad (R6-TOTAL)
  const familia = useMemo(() => [bodega, ...sucs.filter(s => s.codigo_padre === bodega).map(s => s.codigo)],
    [bodega, sucs])
  const [obsGeneral, setObsGen] = useState('')
  const [secc, setSecc]         = useState('checklist')
  const [sist, setSist]         = useState(null)   // resumen del WMS ese día
  const [movs, setMovs]         = useState([])     // libro de movimientos del día
  const [movFiltro, setMovFil]  = useState('TODOS')
  const [soloPend, setSoloPend] = useState(false)
  const [tareas, setTareas]     = useState([])
  const [nuevaTarea, setNT]     = useState(null)   // {titulo, prioridad, fecha_limite, trabajador_id, origen}
  const [guia, setGuia]         = useState(false)
  const [riesgo, setRiesgo]     = useState([])     // inventarios próximos sobre categoría observada
  const [catCats, setCatCats]   = useState([])     // catálogo de categorías de la bodega
  const [catChecks, setCatChk]  = useState({})     // categoria → {5 checks, no_revisada, observacion}

  const bitId = `BIT-${bodega.toUpperCase()}-${fecha.replace(/-/g,'')}`
  const cerrada = bit?.estado === 'VALIDADO' && !esGlobal
  // Validación de jornada del equipo al cerrar (horas extra, ausencias, fuera de turno)
  const [valJor, setValJor] = useState({ puede: false, pendientes: 0, decididas: 0, items: [] })
  const [dia, setDia]       = useState(null)   // fila de v_log_bit_cumplimiento: si cuenta, plazo y justificación
  const [pendP, setPendP]   = useState([])     // horas extra sin decidir y personas sin aprobador de ese día

  // FIX-BIT-05: foto de lo cargado para detectar cambios sin guardar
  const [snap, setSnap] = useState('')
  const sucio = !!snap && JSON.stringify({l:lineas, t:turnos, c:catChecks, o:obsGeneral}) !== snap
  useEffect(() => { onSucio?.(sucio) }, [sucio]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!sucio) return
    const h = e => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [sucio])
  // FIX-BIT-06: si se cambia de fecha rápido, una carga vieja no pisa a la nueva
  const reqRef = useRef(0)

  useEffect(() => { cargar() /* eslint-disable-next-line */ }, [bodega, fecha])

  async function cargar() {
    if (!bodega) { setLoading(false); return }
    const miReq = ++reqRef.current
    setSnap('')
    setLoading(true)
    try {
      const [chk, ops0, mot, cab, ccat, cfgV2] = await Promise.all([
        supabase.from('v_log_bit_checklist').select('*').eq('sucursal_codigo', bodega).order('orden'),
        // Dotación del día de la bitácora (no la de hoy): Logística ∩ Personas, sin egresados
        supabase.rpc('fn_log_bit_dotacion', {p_bodega: bodega, p_fecha: fecha}),
        supabase.from('log_bit_motivos').select('motivo, aplica_a').eq('activo', true).order('orden'),
        supabase.from('log_bitacora').select('*').eq('id', bitId).maybeSingle(),
        supabase.from('log_bit_check_categorias').select('categoria, orden').eq('sucursal_codigo', bodega)
          .eq('activo', true).order('orden'),
        supabase.from('config_sistema').select('valor').eq('clave', 'bitacora_reglas_v2_desde').maybeSingle(),
      ])
      setV2Desde(cfgV2?.data?.valor || null)
      // Respaldo: si la función no responde se usa la vista anterior (sin presencia ni HH.EE. de Personas)
      const ops = ops0.error
        ? await supabase.from('v_log_bit_turno_sugerido').select('*').eq('bodega_codigo', bodega)
        : ops0
      if (miReq !== reqRef.current) return
      setCatCats((ccat.data || []).map(c => c.categoria))
      setCheck(chk.data || [])
      setOper((ops.data || []).sort((a,b)=>a.nombre_completo.localeCompare(b.nombre_completo)))
      setMotivos((mot.data || []).filter(m => (m.aplica_a || 'INCUMPLIMIENTO') === 'INCUMPLIMIENTO').map(m=>m.motivo))
      setMotNA((mot.data || []).filter(m => m.aplica_a === 'NO_APLICA').map(m=>m.motivo))
      setBit(cab.data || null)
      setObsGen(cab.data?.observacion || '')

      const baseL = {}
      ;(chk.data || []).forEach(c => {
        baseL[c.actividad_codigo] = {tema:'', avance:null, motivo:'', observacion:'', trabajadores:[]}
      })
      const baseT = {}
      ;(ops.data || []).forEach(o => {
        baseT[o.trabajador_id] = {
          turno:'COMPLETO',
          presencia: o.presencia_sug || 'PRESENTE',     // sugerida por la marcación de Workera
          hh_extra: Number(o.hhee_aut) || 0,             // HH.EE. autorizadas en Personas (no se digitan)
          observacion: o.obs_sug || '',
          sugerido:o.turno_workera || null,
        }
      })

      const baseC = {}
      ;(ccat.data || []).forEach(c => {
        baseC[c.categoria] = {ordenada:null, en_ubicacion:null, etiquetada:null,
          sin_danos:null, acceso_despejado:null, no_revisada:false, observacion:''}
      })

      if (cab.data) {
        const [lin, tur, cck] = await Promise.all([
          supabase.from('log_bitacora_lineas').select('*, log_bitacora_linea_trab(trabajador_id)').eq('bitacora_id', bitId),
          supabase.from('log_bitacora_turnos').select('*').eq('bitacora_id', bitId),
          supabase.from('log_bitacora_cat_check').select('*').eq('bitacora_id', bitId),
        ])
        if (miReq !== reqRef.current) return
        ;(cck.data || []).forEach(k => {
          if (baseC[k.categoria]) baseC[k.categoria] = {
            ordenada:k.ordenada, en_ubicacion:k.en_ubicacion, etiquetada:k.etiquetada,
            sin_danos:k.sin_danos, acceso_despejado:k.acceso_despejado,
            no_revisada:!!k.no_revisada, observacion:k.observacion || '',
          }
        })
        ;(lin.data || []).forEach(l => {
          baseL[l.actividad_codigo] = {
            tema:l.tema || '', avance:l.avance, motivo:l.motivo || '',
            observacion:l.observacion || '',
            trabajadores:(l.log_bitacora_linea_trab || []).map(t=>t.trabajador_id),
          }
        })
        ;(tur.data || []).forEach(t => {
          if (baseT[t.trabajador_id]) baseT[t.trabajador_id] = {
            ...baseT[t.trabajador_id], turno:t.turno, presencia:t.presencia,
            // Con la dotación de Personas disponible, las HH.EE. son siempre las autorizadas allá
            hh_extra: ops0.error ? (Number(t.hh_extra) || 0) : baseT[t.trabajador_id].hh_extra,
            observacion:t.observacion || '',
          }
        })
      }
      setLineas(baseL)
      setTurnos(baseT)
      setCatChk(baseC)
      setSnap(JSON.stringify({l:baseL, t:baseT, c:baseC, o:cab.data?.observacion || ''}))
      cargarSistema()
      cargarTareas()
      cargarRiesgo()
      cargarDia(miReq)
    } catch (e) {
      flash('error', 'No se pudo cargar la bitácora: ' + e.message)
    }
    setLoading(false)
  }

  // Estado del día frente al plazo y lo que falta resolver en Personas. Es aviso: si algo no
  // responde, la bitácora se llena y se envía igual.
  async function cargarDia(req = reqRef.current) {
    setPendP([])
    try {
      const { data, error } = await supabase.from('v_log_bit_cumplimiento').select('*')
        .eq('sucursal_codigo', bodega).eq('fecha', fecha).maybeSingle()
      if (req !== reqRef.current) return
      const d = error ? null : (data || null)
      setDia(d)
      if (!tieneReglasNuevas(d) || d.estado === 'VALIDADO' || d.estado_registro === 'NO_OPERATIVO') return
      const { data: pp } = await supabase.rpc('fn_log_bit_pendientes_dia', { p_bodega: bodega, p_fecha: fecha })
      if (req === reqRef.current) setPendP(pp || [])
    } catch { if (req === reqRef.current) setDia(null) }
  }

  // ── Libro de movimientos del día (lo que efectivamente registró el WMS) ──
  async function cargarSistema() {
    try {
      const [mv, ev, invAct] = await Promise.all([
        supabase.from('v_log_movimientos_dia')
          .select('*').in('sucursal_codigo', familia).eq('fecha', fecha)
          .order('hora', {ascending:true}).limit(1000),
        // Misma evidencia que usan Cumplimiento y la validación automática
        supabase.from('v_log_bit_evidencia').select('*').eq('sucursal_codigo', bodega).eq('fecha', fecha).maybeSingle(),
        supabase.from('log_inv_cabeceras')
          .select('id, estado, fecha_planificada').in('sucursal_codigo', familia)
          .not('estado', 'in', '(CERRADO,ANULADO)').eq('es_prueba', false).limit(50),
      ])
      if (mv.error) throw mv.error
      const lista = mv.data || []
      setMovs(lista)
      setEvid(ev.error ? null : (ev.data || {}))

      // Resumen por flujo, para el contraste con lo declarado
      const por = k => lista.filter(m => m.flujo === k)
      setSist({
        entradas:     por('ENTRADA').length,
        salidas:      por('SALIDA').length,
        traslados:    por('TRASLADO').length,
        bajas:        por('BAJA').length,
        conteos:      por('CONTEO').length,
        pendientes:   lista.filter(m => m.pendiente).length,
        unidadesOut:  por('SALIDA').reduce((s,m)=>s + (Number(m.unidades)||0), 0),
        montoBajas:   por('BAJA').reduce((s,m)=>s + (Number(m.monto_clp)||0), 0),
        invActivos:   (invAct.data || []).length,
        invDelDia:    (invAct.data || []).filter(i => i.fecha_planificada === fecha).length,
      })
    } catch (e) { setSist(null); setMovs([]); setEvid(null) }
  }

  // Inventarios próximos sobre categorías con observaciones abiertas (aviso preventivo del día).
  // Fix 30-sep: se llamaba en cada carga pero no existía → la bitácora mostraba
  // "No se pudo cargar la bitácora: cargarRiesgo is not defined" y el aviso nunca salía.
  async function cargarRiesgo() {
    try {
      const { data, error } = await supabase.from('v_log_bit_riesgo_inventario').select('*')
        .eq('sucursal_codigo', bodega).order('dias_para_conteo').limit(20)
      setRiesgo(error ? [] : (data || []))
    } catch (e) { setRiesgo([]) }
  }

  async function cargarTareas() {
    const { data } = await supabase.from('log_tareas')
      .select('*, log_tarea_asignaciones(trabajador_id, estado)')
      .eq('sucursal_codigo', bodega).in('estado', ['PENDIENTE','EN_PROGRESO'])
      .order('prioridad').order('created_at', {ascending:false}).limit(100)
    setTareas(data || [])
  }

  async function crearTarea(t) {
    try {
      const id = `TAR-${bodega.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`
      const { error } = await supabase.from('log_tareas').insert({
        id, titulo:t.titulo, descripcion:t.descripcion || null,
        prioridad:t.prioridad || 'NORMAL', estado:'PENDIENTE',
        sucursal_codigo:bodega, origen_bitacora:t.origen || null,
        fecha_limite:t.fecha_limite || null,
        creado_por:cu?.id || null, creado_nombre:cu?.nombre || null,
      })
      if (error) throw error
      if (t.trabajador_id) {
        await supabase.from('log_tarea_asignaciones').insert({tarea_id:id, trabajador_id:t.trabajador_id})
      }
      flash('ok', 'Tarea creada.')
      setNT(null); cargarTareas()
    } catch (e) { flash('error', 'No se pudo crear la tarea: ' + e.message) }
  }

  async function cerrarTarea(id) {
    const { error } = await supabase.from('log_tareas')
      .update({estado:'COMPLETADA', cerrado_at:new Date().toISOString()}).eq('id', id)
    if (error) flash('error', error.message); else { flash('ok', 'Tarea completada.'); cargarTareas() }
  }

  // ── Cierre de bodega ──
  const setCk = (cat, campo, val) => setCatChk(p => ({...p, [cat]:{...p[cat], [campo]:val}}))
  const catCompleta = k => k && (k.no_revisada
    ? !!(k.observacion || '').trim()
    : CAT_CHECKS.every(c => k[c.k]))
  const catObservada = k => k && !k.no_revisada && CAT_CHECKS.some(c => k[c.k] === 'OBSERVADO')
  const cierreRev = catCats.filter(c => catCompleta(catChecks[c])).length
  const cierreObs = catCats.filter(c => catObservada(catChecks[c])).length

  // ── Contraste declarado vs sistema (patrón cuadratura) ──
  // Misma regla que v_log_bit_lineas_eval: si el WMS registró movimiento de la actividad ese día,
  // "No aplica" (o un tema "Sin …") contradice al sistema y cuenta como no realizada.
  const contrasteDe = (c, l) => {
    if (!evid || !l?.avance || !c?.evidencia) return null
    const ev = EVIDENCIA[c.evidencia]
    const n = Number(evid[c.evidencia]) || 0
    const temaEsNo = /^(sin |no aplica$)/.test((l.tema || '').toLowerCase())
    if ((l.avance === 'NO_APLICA' || temaEsNo) && n > 0)
      return {t:`El WMS registra ${n} ${n === 1 ? ev.uno : ev.varios} este día${aplicaV2 ? ': cuenta como no realizada' : ''}`, sev:'alto'}
    if (l.avance === 'REALIZADO' && n === 0)
      return {t:`Sin ${ev.varios} en el WMS este día`, sev:'info'}
    return null
  }
  const contrastesAltos = checklist
    .map(c => contrasteDe(c, lineas[c.actividad_codigo]))
    .filter(x => x && x.sev === 'alto').length

  // ── Informe del día (para WhatsApp / correo a dirección) ──
  function copiarInforme() {
    const bn = BODEGAS.find(b=>b.k===bodega)?.l || bodega
    const inc = checklist.filter(c => ['PARCIAL','NO_REALIZADO'].includes(lineas[c.actividad_codigo]?.avance))
    const nom = tid => (operarios.find(o=>o.trabajador_id===tid)?.nombre_completo || '').split(' ').slice(0,2).join(' ')
    const L = []
    L.push(`BITÁCORA ${bn.toUpperCase()} — ${fmtF(fecha)}`)
    L.push(`Estado: ${bit?.estado || 'BORRADOR'} · Responsable: ${bit?.responsable_nombre || cu?.nombre || '—'}`)
    L.push(`Actividades: ${completadas}/${checklist.length} · Dotación: ${presentes}/${operarios.length} presentes · HH.EE. autorizadas (Personas): ${hhExtra.toFixed(1)}`)
    if (sist) L.push(`Movimientos WMS: ${sist.entradas} entradas · ${sist.salidas} salidas · ${sist.traslados} traslados · ${sist.bajas} bajas · ${sist.conteos} conteos · ${sist.pendientes} pendientes`)
    if (inc.length) {
      L.push('', 'INCUMPLIMIENTOS')
      inc.forEach(c => {
        const l = lineas[c.actividad_codigo]
        L.push(`· ${c.actividad}${l.tema ? ` (${l.tema})` : ''}: ${l.avance === 'PARCIAL' ? 'Parcial' : 'No realizado'} — ${l.motivo || 'sin motivo'}${(l.trabajadores||[]).length ? ` [${l.trabajadores.map(nom).join(', ')}]` : ''}`)
      })
    } else L.push('', 'Sin incumplimientos.')
    const aus = operarios.filter(o => turnos[o.trabajador_id]?.presencia !== 'PRESENTE')
    if (aus.length) {
      L.push('', 'DOTACIÓN — NOVEDADES')
      aus.forEach(o => {
        const t = turnos[o.trabajador_id]
        L.push(`· ${o.nombre_completo}: ${(PRESENCIAS.find(p=>p.k===t.presencia)?.l || t.presencia)}${t.observacion ? ` — ${t.observacion}` : ''}`)
      })
    }
    const obsCats = catCats.filter(c => catObservada(catChecks[c]))
    const nrCats  = catCats.filter(c => catChecks[c]?.no_revisada)
    L.push('', `CIERRE DE BODEGA: ${cierreRev}/${catCats.length} categorías revisadas`)
    obsCats.forEach(c => {
      const k = catChecks[c]
      const pts = CAT_CHECKS.filter(x => k[x.k]==='OBSERVADO').map(x => x.l.toLowerCase()).join(', ')
      L.push(`· ${c}: OBSERVADA (${pts})${k.observacion ? ` — ${k.observacion}` : ''}`)
    })
    if (nrCats.length) L.push(`· No revisadas: ${nrCats.join(', ')}`)
    const abiertas = tareas.filter(t=>t.estado!=='COMPLETADA')
    if (abiertas.length) L.push('', `TAREAS ABIERTAS: ${abiertas.length}`,
      ...abiertas.slice(0,5).map(t=>`· [${t.prioridad}] ${t.titulo}${t.fecha_limite ? ` (límite ${t.fecha_limite})` : ''}`))
    if (obsGeneral) L.push('', `Obs.: ${obsGeneral}`)
    const txt = L.join('\n')
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(txt).then(
        () => flash('ok', 'Informe copiado al portapapeles.'),
        () => flash('error', 'No se pudo copiar.'))
    } else flash('error', 'El navegador no permite copiar automático.')
  }

  const setL = (act, campo, val) => setLineas(p => ({...p, [act]:{...p[act], [campo]:val}}))
  const setT = (tid, campo, val) => setTurnos(p => ({...p, [tid]:{...p[tid], [campo]:val}}))
  const toggleTrab = (act, tid) => setLineas(p => {
    const ya = p[act].trabajadores.includes(tid)
    return {...p, [act]:{...p[act],
      trabajadores: ya ? p[act].trabajadores.filter(x=>x!==tid) : [...p[act].trabajadores, tid]}}
  })

  // ── Validación previa: mismas reglas que los CHECK de la base ──
  const errores = useMemo(() => {
    const e = []
    // FIX-BIT-01: todas las actividades deben quedar respondidas (No aplica también es respuesta).
    // Antes se podía enviar con 5 de 12 marcadas y el % salía 100 sobre lo marcado.
    const sinResp = checklist.filter(c => !lineas[c.actividad_codigo]?.avance).length
    if (sinResp > 0) e.push(`Actividades: ${sinResp} sin responder`)
    checklist.forEach(c => {
      const l = lineas[c.actividad_codigo]
      if (!l || !l.avance) return
      if (['PARCIAL','NO_REALIZADO'].includes(l.avance) && !l.motivo)
        e.push(`${c.actividad} requiere motivo`)
      if (aplicaV2 && l.avance === 'NO_APLICA' && c.admite_no_aplica === false)
        e.push(`${c.actividad} es diaria: no admite "No aplica"`)
      else if (aplicaV2 && l.avance === 'NO_APLICA' && !l.motivo)
        e.push(`${c.actividad}: indica por qué no aplicó`)
      if (l.avance !== 'NO_APLICA' && !l.tema && (c.temas || []).length)
        e.push(`${c.actividad} requiere tema`)
    })
    const sinCierre = catCats.filter(c => !catCompleta(catChecks[c])).length
    if (sinCierre > 0) e.push(`Cierre de bodega: ${sinCierre} categoría(s) sin revisar`)
    catCats.forEach(c => {
      const k = catChecks[c]
      if (catObservada(k) && !(k.observacion || '').trim())
        e.push(`Cierre: ${c} observada requiere nota`)
    })
    Object.entries(turnos).forEach(([tid, t]) => {
      if (t.presencia !== 'PRESENTE' && !t.observacion) {
        const n = operarios.find(o=>o.trabajador_id===tid)?.nombre_completo || 'Operario'
        e.push(`${n}: indicar motivo de la ausencia`)
      }
    })
    // Las validaciones de Personas no están aquí: avisan y quedan como desvío, no impiden enviar
    return e
  }, [checklist, lineas, turnos, operarios, catCats, catChecks, aplicaV2])  // FIX-BIT-02: el cierre no recalculaba y ENVIAR quedaba bloqueado

  const completadas = checklist.filter(c => lineas[c.actividad_codigo]?.avance).length
  const presentes   = Object.values(turnos).filter(t => t.presencia === 'PRESENTE').length
  const hhExtra     = Object.values(turnos).reduce((s,t)=>s + (Number(t.hh_extra)||0), 0)   // autorizadas en Personas
  const hhPend      = operarios.reduce((s,o)=>s + (Number(o.hhee_pend)||0), 0)               // por validar en Personas

  async function guardar(nuevoEstado) {
    if (nuevoEstado !== 'BORRADOR' && errores.length) {
      flash('error', `Faltan datos: ${errores[0]}${errores.length>1?` (y ${errores.length-1} más)`:''}`)
      return
    }
    setGuard(true)
    try {
      const sucNombre = BODEGAS.find(b=>b.k===bodega)?.l || bodega
      // FIX-BIT-03: el responsable es quien creó la bitácora; si la edita el director no se la "roba"
      const cab = {
        id:bitId, fecha, sucursal_codigo:bodega, estado:nuevoEstado,
        responsable_id:bit?.responsable_id || cu?.id || null,
        responsable_nombre:bit?.responsable_nombre || cu?.nombre || null,
        observacion:obsGeneral || null, created_by:bit?.created_by || cu?.nombre || null,
        updated_at:new Date().toISOString(),
      }
      if (nuevoEstado === 'ENVIADO' && !esGlobal && valJor.puede) {
        cab.validacion_jornada = { revisado_hasta: fecha, pendientes: valJor.pendientes, decididas: valJor.decididas, por: cu?.nombre || null, at: new Date().toISOString(),
          detalle: (valJor.items || []).map(i => ({ tipo: i.tipo, cod: i.cod_contaline, nombre: i.empleado, fecha: i.fecha, minutos: i.minutos ?? null })) }
      }
      if (nuevoEstado === 'VALIDADO') {
        cab.validado_por = cu?.id || null
        cab.validado_nombre = cu?.nombre || null
        cab.validado_at = new Date().toISOString()
      }
      const { error:e1 } = await supabase.from('log_bitacora').upsert(cab, {onConflict:'id'})
      if (e1) throw e1

      // Líneas: se reescriben completas para que borrar una asignación funcione
      const { error:d1 } = await supabase.from('log_bitacora_lineas').delete().eq('bitacora_id', bitId)
      if (d1) throw d1
      const filas = checklist
        .filter(c => lineas[c.actividad_codigo]?.avance)
        .map(c => {
          const l = lineas[c.actividad_codigo]
          return {
            bitacora_id:bitId, actividad_codigo:c.actividad_codigo,
            // El tema dice qué se hizo; en "No aplica" el porqué va en el motivo
            tema:l.avance === 'NO_APLICA' ? null : (l.tema || null), avance:l.avance,
            motivo:['PARCIAL','NO_REALIZADO','NO_APLICA'].includes(l.avance) ? (l.motivo || null) : null,
            observacion:l.observacion || null,
          }
        })
      if (filas.length) {
        const { data:ins, error:e2 } = await supabase.from('log_bitacora_lineas').insert(filas).select('id, actividad_codigo')
        if (e2) throw e2
        const asign = []
        ;(ins || []).forEach(row => {
          (lineas[row.actividad_codigo]?.trabajadores || []).forEach(tid =>
            asign.push({linea_id:row.id, trabajador_id:tid}))
        })
        if (asign.length) {
          const { error:e3 } = await supabase.from('log_bitacora_linea_trab').insert(asign)
          if (e3) throw e3
        }
      }

      // Cierre de bodega por categoría
      const { error:d2 } = await supabase.from('log_bitacora_cat_check').delete().eq('bitacora_id', bitId)
      if (d2) throw d2
      const filasC = catCats
        .filter(c => {
          const k = catChecks[c]
          return k && (k.no_revisada || CAT_CHECKS.some(x => k[x.k]))
        })
        .map(c => {
          const k = catChecks[c]
          return {
            bitacora_id:bitId, categoria:c,
            ordenada:k.ordenada, en_ubicacion:k.en_ubicacion, etiquetada:k.etiquetada,
            sin_danos:k.sin_danos, acceso_despejado:k.acceso_despejado,
            no_revisada:!!k.no_revisada,
            observacion:(k.observacion || '').trim() || null,
          }
        })
      if (filasC.length) {
        const { error:e5 } = await supabase.from('log_bitacora_cat_check').insert(filasC)
        if (e5) throw e5
      }

      // Turnos
      const filasT = Object.entries(turnos).map(([tid, t]) => ({
        bitacora_id:bitId, trabajador_id:tid, turno:t.turno, presencia:t.presencia,
        hh_extra:Number(t.hh_extra) || 0,
        observacion:t.presencia !== 'PRESENTE' ? (t.observacion || 'Sin detalle') : (t.observacion || null),
      }))
      if (filasT.length) {
        const { error:e4 } = await supabase.from('log_bitacora_turnos')
          .upsert(filasT, {onConflict:'bitacora_id,trabajador_id'})
        if (e4) throw e4
      }

      // Deja anotado lo que queda por resolver en Personas (desvío «HH.EE. pendientes»). Si no
      // responde, la bitácora ya está enviada y la revisión diaria lo anota.
      if (nuevoEstado === 'ENVIADO') await supabase.rpc('fn_log_bit_pendientes_refrescar', { p_bitacora: bitId }).then(() => {}, () => {})

      flash('ok', nuevoEstado === 'BORRADOR' ? 'Borrador guardado. Todavía no cuenta como enviada.'
          : nuevoEstado === 'ENVIADO' ? `Bitácora de ${sucNombre} enviada para validación.`
          : 'Bitácora validada.')
      cargar()
    } catch (e) {
      flash('error', 'No se pudo guardar: ' + e.message)
    }
    setGuard(false)
  }

  if (loading) return <div style={{padding:'30px 4px', color:BV.slate, fontSize:12.5}}>Cargando bitácora…</div>

  return (
    <>
      <EstadoDelDia dia={dia} esDir={esDir} onCambio={()=>cargarDia()}/>

      {/* Resumen del día */}
      <div style={{display:'flex', flexWrap:'wrap', border:`1px solid ${BV.line}`, borderRadius:4,
        background:'#fff', marginBottom:12, overflow:'hidden'}}>
        <BvKpi label="Fecha" value={fecha.slice(8,10)+'/'+fecha.slice(5,7)} sub={fmtF(fecha)}/>
        <BvKpi label="Estado" value={<BvPunto estado={bit?.estado || 'SIN_CREAR'}/>}
               sub={bit?.responsable_nombre || 'sin registrar'}/>
        <BvKpi label="Actividades" value={`${completadas}/${checklist.length}`}
               c={completadas===checklist.length?BV.verde:BV.ambar} sub="registradas"/>
        <BvKpi label="Dotación presente" value={`${presentes}/${operarios.length}`}
               c={presentes===operarios.length?BV.verde:BV.ambar}/>
        <BvKpi label="HH.EE. (Personas)" value={hhExtra.toFixed(1)} c={hhExtra>0?BV.ambar:BV.slate}
               sub={hhPend>0 ? `${hhPend.toFixed(1)} h por validar` : 'autorizadas'}/>
        <BvKpi label="Cierre de bodega" value={`${cierreRev}/${catCats.length}`}
               c={cierreRev===catCats.length?BV.verde:BV.ambar}
               sub={cierreObs>0?`${cierreObs} observada(s)`:'categorías revisadas'}/>
        <BvKpi label="Contrastes WMS" value={contrastesAltos}
               c={contrastesAltos>0?BV.rojo:BV.verde}
               sub={contrastesAltos>0?'declarado ≠ sistema':'sin diferencias'}/>
      </div>

      {/* Movimientos registrados por el WMS ese día */}
      {sist && (
        <div style={{display:'flex', flexWrap:'wrap', gap:0, border:`1px solid ${BV.line}`,
          borderRadius:4, background:BV.bgHead, marginBottom:12, overflow:'hidden',
          fontSize:11.5, color:BV.slate, cursor:'pointer'}}
          onClick={()=>setSecc('movs')} title="Ver el detalle de los movimientos">
          <div style={{padding:'7px 14px', fontWeight:700, letterSpacing:0.6, textTransform:'uppercase',
            fontSize:10, borderRight:`1px solid ${BV.line}`, color:BV.navy, alignSelf:'center'}}>
            Movimientos del WMS
          </div>
          {FLUJOS.map(f => {
            const n = {ENTRADA:sist.entradas, SALIDA:sist.salidas, TRASLADO:sist.traslados,
                       BAJA:sist.bajas, CONTEO:sist.conteos}[f.k]
            return (
              <div key={f.k} style={{padding:'7px 14px', borderRight:`1px solid ${BV.lineSoft}`}} title={f.d}>
                <span style={{fontWeight:800, color:n>0?f.c:BV.line, fontVariantNumeric:'tabular-nums'}}>{n}</span>
                {' '}{f.l}
              </div>
            )
          })}
          {sist.pendientes > 0 && (
            <div style={{padding:'7px 14px', borderLeft:`1px solid ${BV.line}`, marginLeft:'auto',
              color:BV.rojo, fontWeight:700}}>
              {sist.pendientes} sin cerrar
            </div>
          )}
        </div>
      )}

      {/* Alerta preventiva: vas a contar sobre una categoría observada */}
      {riesgo.length > 0 && (
        <div style={{padding:'10px 14px', marginBottom:12, borderRadius:3,
          background:'#FDF6EC', border:`1px solid ${BV.ambar}45`, borderLeft:`3px solid ${BV.ambar}`}}>
          <div style={{fontSize:12, fontWeight:700, color:BV.ambar, marginBottom:4}}>
            {riesgo.length === 1
              ? 'Hay un inventario próximo sobre una categoría con observaciones abiertas'
              : `Hay ${riesgo.length} inventarios próximos sobre categorías con observaciones abiertas`}
          </div>
          {riesgo.slice(0,4).map((r,i)=>(
            <div key={i} style={{fontSize:11.5, color:BV.ink, lineHeight:1.6}}>
              · <strong>{r.categoria}</strong> se cuenta {r.dias_para_conteo <= 0 ? 'hoy'
                : r.dias_para_conteo === 1 ? 'mañana' : `en ${r.dias_para_conteo} días`}
              {' '}({r.fecha_planificada}) y lleva {r.dias_pendiente} día(s) observada
              en {(r.puntos_observados||[]).join(', ')}
              {r.observacion ? ` — ${r.observacion}` : ''}
            </div>
          ))}
          <div style={{fontSize:11, color:BV.slate, marginTop:5}}>
            Ordenar antes de contar evita el reconteo. Es lo que pasó con Wall Panel en Maipú.
          </div>
        </div>
      )}

      {/* Sub-tabs */}
      <div style={{display:'flex', gap:20, borderBottom:`1px solid ${BV.line}`, marginBottom:12}}>
        {[{k:'checklist', l:`ACTIVIDADES (${checklist.length})`},
          {k:'turnos',    l:`DOTACIÓN Y TURNOS (${operarios.length})`},
          {k:'cierre',    l:`CIERRE DE BODEGA (${cierreRev}/${catCats.length})`},
          {k:'movs',      l:`MOVIMIENTOS DEL DÍA (${movs.length})`},
          {k:'tareas',    l:`TAREAS (${tareas.length})`}].map(t=>(
          <div key={t.k} onClick={()=>setSecc(t.k)}
            style={{padding:'7px 2px 8px', cursor:'pointer', fontSize:11, fontWeight:700, letterSpacing:0.7,
              color:secc===t.k?BV.ink:BV.slate,
              borderBottom:secc===t.k?`2px solid ${BV.navy}`:'2px solid transparent',
              marginBottom:-1, userSelect:'none'}}>{t.l}</div>
        ))}
      </div>

      <GuiaPanel seccion={secc} abierto={guia} onToggle={()=>setGuia(v=>!v)}/>

      {/* ── ACTIVIDADES ── */}
      {secc==='checklist' && (<>
        <BvGuia titulo="CÓMO SE LLENAN LAS ACTIVIDADES">
          <strong>Todas las actividades se responden, aunque el día haya estado tranquilo.</strong> Si algo
          no correspondía hoy, se marca <em>No aplica</em> — eso también es información.
          <div style={{marginTop:8}}>
            <strong>Tema:</strong> el qué o el dónde. Elige la opción que más se acerque a lo que
            realmente se hizo, no la primera de la lista.
            <Ej>En Limpieza, si se barrió solo el patio, el tema es <em>Patio</em>, no <em>Bodega en general</em>.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Avance:</strong> <em>Realizado</em> es que quedó terminado.
            <em> Parcial</em> es que se avanzó pero quedó pendiente.
            <em> No realizado</em> es que no se alcanzó a hacer.
            <Ej>Se cambiaron los pallets de la mitad de los paneles porque se acabaron los pallets nuevos
            → <em>Parcial</em> + motivo <em>Falta de insumos</em>.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Motivo:</strong> obligatorio cuando no quedó completo. Es el dato más importante del
            registro: es lo que se acumula en el reporte mensual y muestra qué está frenando la bodega.
            No pongas <em>Bajo rendimiento</em> si en realidad faltó gente o material.
          </div>
          <div style={{marginTop:8}}>
            <strong>Operarios:</strong> marca a quienes efectivamente hicieron esa tarea. Sirve para ver
            carga de trabajo, no para controlar a nadie. Los que estén marcados como ausentes en Dotación
            aparecen en rojo.
          </div>
          <div style={{marginTop:8}}>
            <strong>No aplica:</strong> solo cuando la actividad no correspondía ese día, y siempre con su
            motivo. <em>Charla, Orden y Limpieza</em> son diarias: no tienen esa opción.
            <Ej>No llegó ningún camión → Recepción, <em>No aplica</em>, motivo <em>No hubo movimiento ese día</em>.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Si la fila se pone roja:</strong> falta el motivo, o lo declarado no calza con lo que
            registra el sistema. Un <em>No aplica</em> en un día en que el WMS registró recepciones,
            despachos, retiros o un inventario cuenta como <em>no realizado</em> y la bitácora pasa a
            revisión del director. Revisa: quizá la actividad sí se hizo y corresponde corregir el avance.
          </div>
        </BvGuia>
        <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', overflowX:'auto'}}>
          <table style={{width:'100%', borderCollapse:'collapse', minWidth:1000}}>
            <thead><tr style={{background:BV.bgHead}}>
              <th style={{...thS(), width:36}}>#</th>
              <th style={thS()}>Actividad</th>
              <th style={thS()}>Tema</th>
              <th style={thS()}>Avance</th>
              <th style={thS()}>Motivo</th>
              <th style={thS()}>Operarios</th>
              <th style={thS()}>Observación</th>
            </tr></thead>
            <tbody>
              {checklist.map((c, i) => {
                const l = lineas[c.actividad_codigo] || {}
                const pideMotivo = ['PARCIAL','NO_REALIZADO'].includes(l.avance)
                const esNA = l.avance === 'NO_APLICA'
                const naNoAdmitido = aplicaV2 && esNA && c.admite_no_aplica === false
                const ctr = contrasteDe(c, l)
                // Charla, Orden y Limpieza son diarias: no muestran "No aplica"
                const opciones = aplicaV2 && c.admite_no_aplica === false ? AVANCES.filter(a => a.k !== 'NO_APLICA') : AVANCES
                return (
                  <tr key={c.actividad_codigo} style={{borderBottom:`1px solid ${BV.lineSoft}`,
                    boxShadow: (pideMotivo && !l.motivo) || (aplicaV2 && esNA && !l.motivo) || naNoAdmitido || ctr?.sev==='alto'
                      ? `inset 3px 0 0 ${BV.rojo}` : 'none'}}>
                    <td style={{...tdS, color:BV.slate, fontVariantNumeric:'tabular-nums'}}>{i+1}</td>
                    <td style={{...tdS, fontWeight:700, minWidth:170}}>
                      {c.actividad}
                      {ctr && (
                        <div style={{fontSize:10, fontWeight:600, marginTop:2,
                          color: ctr.sev==='alto' ? BV.rojo : BV.ambar}}>
                          {ctr.sev==='alto' ? '⨯ ' : ''}{ctr.t}
                        </div>
                      )}
                      {pideMotivo && l.motivo && !cerrada && (
                        <div onClick={()=>setNT({
                            titulo:`${c.actividad}${l.tema?` (${l.tema})`:''}: ${l.motivo}`,
                            prioridad:'ALTA', origen:bitId, trabajador_id:'', fecha_limite:'', descripcion:l.observacion||''})}
                          style={{fontSize:10, fontWeight:700, marginTop:3, color:BV.azul,
                            cursor:'pointer', userSelect:'none'}}>
                          → CONVERTIR EN TAREA
                        </div>
                      )}
                    </td>
                    <td style={tdS}>
                      {esNA ? <span style={{color:BV.slate}}>—</span> : (
                        <select style={bvInput(180)} value={l.tema || ''} disabled={cerrada}
                          onChange={e=>setL(c.actividad_codigo, 'tema', e.target.value)}>
                          <option value="">— seleccionar —</option>
                          {/* un tema histórico que ya no está en el catálogo se sigue mostrando */}
                          {l.tema && !(c.temas || []).includes(l.tema) && <option value={l.tema}>{l.tema}</option>}
                          {(c.temas || []).map(t=><option key={t} value={t}>{t}</option>)}
                        </select>
                      )}
                    </td>
                    <td style={tdS}>
                      <BvSeg opciones={opciones} valor={l.avance} ancho={62}
                        onChange={v=>{
                          if (cerrada) return
                          setL(c.actividad_codigo, 'avance', v)
                          // el motivo cambia de lista al pasar de incumplimiento a "No aplica" y viceversa
                          const grupo = x => x === 'NO_APLICA' ? 'NA' : ['PARCIAL','NO_REALIZADO'].includes(x) ? 'INC' : null
                          if (grupo(v) !== grupo(l.avance)) setL(c.actividad_codigo, 'motivo', '')
                          if (v === 'NO_APLICA') {
                            setL(c.actividad_codigo, 'trabajadores', [])
                            setL(c.actividad_codigo, 'tema', '')
                          }
                        }}/>
                      {naNoAdmitido && (
                        <div style={{fontSize:10, fontWeight:600, marginTop:3, color:BV.rojo}}>
                          Actividad diaria: elige otro avance
                        </div>
                      )}
                    </td>
                    <td style={tdS}>
                      {pideMotivo || (esNA && !naNoAdmitido) ? (
                        <select style={{...bvInput(170), borderColor: l.motivo ? BV.line : BV.rojo}}
                          value={l.motivo || ''} disabled={cerrada}
                          onChange={e=>setL(c.actividad_codigo, 'motivo', e.target.value)}>
                          <option value="">{esNA ? '— ¿por qué no aplicó? —' : '— obligatorio —'}</option>
                          {/* un motivo histórico que ya no está en la lista se sigue mostrando */}
                          {l.motivo && !(esNA ? motivosNA : motivos).includes(l.motivo) &&
                            <option value={l.motivo}>{l.motivo}</option>}
                          {(esNA ? motivosNA : motivos).map(m=><option key={m} value={m}>{m}</option>)}
                        </select>
                      ) : <span style={{color:BV.slate}}>—</span>}
                    </td>
                    <td style={{...tdS, maxWidth:280}}>
                      {l.avance === 'NO_APLICA' ? <span style={{color:BV.slate}}>—</span> : (
                        <div style={{display:'flex', flexWrap:'wrap', gap:4}}>
                          {operarios.map(o => {
                            const on = (l.trabajadores || []).includes(o.trabajador_id)
                            const ausente = turnos[o.trabajador_id]?.presencia !== 'PRESENTE'
                            return (
                              <span key={o.trabajador_id}
                                onClick={()=>!cerrada && toggleTrab(c.actividad_codigo, o.trabajador_id)}
                                title={ausente ? 'Marcado como no presente en Dotación' : o.nombre_completo}
                                style={{fontSize:10, fontWeight:600, padding:'2px 6px', borderRadius:2,
                                  cursor:cerrada?'default':'pointer', userSelect:'none',
                                  border:`1px solid ${on?BV.navy:BV.line}`,
                                  background:on?BV.navy:'#fff', color:on?'#fff':(ausente?BV.rojo:BV.slate),
                                  opacity: ausente && !on ? 0.5 : 1}}>
                                {o.nombre_completo.split(' ')[0]} {o.nombre_completo.split(' ')[1]?.[0] || ''}.
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </td>
                    <td style={tdS}>
                      <input style={bvInput(150)} value={l.observacion || ''} disabled={cerrada}
                        placeholder="opcional"
                        onChange={e=>setL(c.actividad_codigo, 'observacion', e.target.value)}/>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </>)}

      {/* ── DOTACIÓN Y TURNOS ── */}
      {secc==='turnos' && (<>
        <BvGuia titulo="CÓMO SE LLENA LA DOTACIÓN">
          <strong>Esto no reemplaza la marcación de Workera.</strong> El reloj sigue siendo la fuente
          oficial para sueldos y Dirección del Trabajo. Acá se declara la dotación operativa: con quién
          contaste realmente hoy.
          <div style={{marginTop:8}}>
            <strong>Quiénes aparecen:</strong> la dotación de la bodega según Personas. Quien egresó deja
            de aparecer solo. Si falta alguien o sobra alguien, avísale a Gestión de Personas.
          </div>
          <div style={{marginTop:8}}>
            <strong>Turno programado y marcación:</strong> los trae Workera, en hora de Chile. Si dice
            <em> sin programación</em>, esa persona no está mapeada al reloj.
          </div>
          <div style={{marginTop:8}}>
            <strong>Presencia:</strong> viene sugerida por la marcación (y por vacaciones, permisos o
            licencias registrados). Corrígela solo si el día fue distinto. Cualquier cosa distinta de
            <em> Presente</em> exige nota: quién cubrió o cómo se cubrió el trabajo. Usa
            <em> Apoyo en otra</em> cuando la persona fue a reforzar otra bodega.
          </div>
          <div style={{marginTop:8}}>
            <strong>HH.EE.:</strong> no se digitan. Se muestran las autorizadas en Personas; las
            pendientes se validan en <em>Validación de jornada de tu equipo</em>, más abajo.
          </div>
        </BvGuia>
        <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', overflowX:'auto'}}>
          <table style={{width:'100%', borderCollapse:'collapse', minWidth:1020}}>
            <thead><tr style={{background:BV.bgHead}}>
              <th style={thS()}>Operario</th>
              <th style={thS()}>Función</th>
              <th style={thS()}>Turno programado</th>
              <th style={thS()}>Marcación</th>
              <th style={thS()}>Turno</th>
              <th style={thS()}>Presencia</th>
              <th style={{...thS(true), width:110}}>HH.EE. Personas</th>
              <th style={thS()}>Observación</th>
            </tr></thead>
            <tbody>
              {operarios.map(o => {
                const t = turnos[o.trabajador_id] || {}
                const faltaObs = t.presencia !== 'PRESENTE' && !t.observacion
                const egresado = o.fecha_egreso && o.fecha_egreso < fecha
                const pend = Number(o.hhee_pend) || 0
                return (
                  <tr key={o.trabajador_id} style={{borderBottom:`1px solid ${BV.lineSoft}`,
                    boxShadow: faltaObs ? `inset 3px 0 0 ${BV.rojo}` : 'none'}}>
                    <td style={{...tdS, fontWeight:700, whiteSpace:'nowrap'}}>
                      {o.nombre_completo}
                      {o.sucursal_origen && o.sucursal_origen !== o.bodega_codigo && (
                        <span style={{fontSize:9.5, fontWeight:700, color:BV.slate, marginLeft:6,
                          border:`1px solid ${BV.line}`, borderRadius:2, padding:'1px 4px'}}>BODEGA AUX</span>
                      )}
                      {egresado && (
                        <span title={`Egresó el ${o.fecha_egreso} según Personas`}
                          style={{fontSize:9.5, fontWeight:700, color:BV.rojo, marginLeft:6,
                          border:`1px solid ${BV.rojo}55`, borderRadius:2, padding:'1px 4px'}}>EGRESADO</span>
                      )}
                      {o.en_personas === false && (
                        <span title="Sin RUT que calce con una ficha de Personas: no se puede cruzar su marcación ni sus HH.EE."
                          style={{fontSize:9.5, fontWeight:700, color:BV.ambar, marginLeft:6,
                          border:`1px solid ${BV.ambar}55`, borderRadius:2, padding:'1px 4px'}}>SIN FICHA EN PERSONAS</span>
                      )}
                    </td>
                    <td style={{...tdS, color:BV.slate}}>{o.rol_operativo}</td>
                    <td style={{...tdS, color:BV.slate, whiteSpace:'nowrap'}}>
                      {o.turno_workera
                        ? <>{o.turno_workera}{o.hora_inicio_sug ? ` · ${String(o.hora_inicio_sug).slice(0,5)}–${String(o.hora_fin_sug||'').slice(0,5)}` : ''}</>
                        : <span style={{color:BV.ambar}}>sin programación</span>}
                    </td>
                    <td style={{...tdS, color:BV.slate, whiteSpace:'nowrap', fontVariantNumeric:'tabular-nums'}}>
                      {o.entrada_real || o.salida_real
                        ? `${o.entrada_real ? String(o.entrada_real).slice(0,5) : '—'}–${o.salida_real ? String(o.salida_real).slice(0,5) : '—'}`
                        : o.novedad
                          ? <span style={{color:BV.azul}}>{NOVEDADES[o.novedad] || o.novedad}</span>
                          : o.cod_contaline ? <span style={{color:BV.ambar}}>sin marcas</span> : '—'}
                    </td>
                    <td style={tdS}>
                      <select style={bvInput(105)} value={t.turno || 'COMPLETO'} disabled={cerrada}
                        onChange={e=>setT(o.trabajador_id, 'turno', e.target.value)}>
                        {TURNOS.map(x=><option key={x.k} value={x.k}>{x.l}</option>)}
                      </select>
                    </td>
                    <td style={tdS}>
                      <select style={{...bvInput(135),
                          color:(PRESENCIAS.find(p=>p.k===t.presencia)?.c) || BV.ink, fontWeight:600}}
                        value={t.presencia || 'PRESENTE'} disabled={cerrada}
                        onChange={e=>setT(o.trabajador_id, 'presencia', e.target.value)}>
                        {PRESENCIAS.map(p=><option key={p.k} value={p.k}>{p.l}</option>)}
                      </select>
                      {o.presencia_sug && o.presencia_sug !== t.presencia && (
                        <div style={{fontSize:10, color:BV.ambar, marginTop:2}}>
                          Workera sugiere: {PRESENCIAS.find(p=>p.k===o.presencia_sug)?.l || o.presencia_sug}
                        </div>
                      )}
                    </td>
                    <td style={{...tdS, textAlign:'right', whiteSpace:'nowrap', fontVariantNumeric:'tabular-nums'}}
                      title="Horas extra autorizadas en Personas. Las pendientes se validan en Validación de jornada.">
                      <span style={{fontWeight:700, color:(Number(t.hh_extra)||0) > 0 ? BV.ambar : BV.slate}}>
                        {(Number(t.hh_extra) || 0).toFixed(1)}
                      </span>
                      {pend > 0 && (
                        <div style={{fontSize:10, color:BV.azul, marginTop:2}}>+{pend.toFixed(1)} por validar</div>
                      )}
                    </td>
                    <td style={tdS}>
                      <input style={{...bvInput(190), borderColor: faltaObs ? BV.rojo : BV.line}}
                        disabled={cerrada} value={t.observacion || ''}
                        placeholder={t.presencia !== 'PRESENTE' ? 'motivo obligatorio' : 'opcional'}
                        onChange={e=>setT(o.trabajador_id, 'observacion', e.target.value)}/>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <div style={{padding:'8px 12px', fontSize:11, color:BV.slate, borderTop:`1px solid ${BV.lineSoft}`}}>
            Turno, marcación y novedades vienen de Workera; las HH.EE. son las autorizadas en Personas.
            La marcación sigue registrándose en el reloj: acá se declara la dotación operativa del día.
          </div>
        </div>
      </>)}

      {/* ── CIERRE DE BODEGA — revisión por categoría ── */}
      {secc==='cierre' && (<>
        <BvGuia titulo="CÓMO SE HACE EL CIERRE DE BODEGA">
          <strong>Es una caminata por la bodega antes de cerrar el turno.</strong> Categoría por categoría,
          cinco preguntas. Si todo está bien, el botón <em>Todo OK</em> marca la fila completa de una vez;
          lo que toma tiempo es solo lo que está mal, que es justamente lo que importa registrar.
          <div style={{marginTop:8}}>
            <strong>Orden:</strong> apilado y alineado según el estándar de la bodega.
            <Ej>Puertas paradas apoyadas sin separador, o pallets de piso a media altura sin completar
            → <em>Observado</em>.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Ubicación:</strong> lo físico está donde el layout dice que debe estar.
            <Ej>Encontraste tres cajas de Panel UV en el pasillo de molduras → <em>Observado</em> en
            ambas categorías si corresponde.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Etiquetado:</strong> etiqueta de SKU y precio visibles y legibles.
            <Ej>Piedra Flex sin etiqueta de precio en la exhibición → <em>Observado</em>.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Sin daños:</strong> sin embalajes rotos, cajas vacías mezcladas ni producto golpeado.
            <Ej>Este es el que habría detectado el problema del Wall Panel en Maipú en agosto: cajas
            vacías entremedio del producto bueno, que después descuadraron el conteo.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Acceso:</strong> se puede llegar al frente de la categoría sin mover otra cosa.
            <Ej>Pallet de despacho pendiente bloqueando el rack de cerraduras → <em>Observado</em>.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>N/R (no revisada):</strong> úsalo con honestidad cuando no alcanzaste a mirar una
            categoría, con la razón. Es preferible un no-revisado explícito a un OK falso: lo segundo
            hace que confiemos en un dato que no existe.
          </div>
          <div style={{marginTop:8, paddingTop:8, borderTop:`1px solid ${BV.line}`}}>
            <strong>Lo observado no desaparece.</strong> Se arrastra día a día hasta que la categoría
            vuelva a quedar completa en verde, y en Cumplimiento se ve cuántos días lleva así. Esa es la
            medida real de si la bodega se ordena o solo se anota.
          </div>
        </BvGuia>
        <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', overflowX:'auto'}}>
          <table style={{width:'100%', borderCollapse:'collapse', minWidth:960}}>
            <thead><tr style={{background:BV.bgHead}}>
              <th style={thS()}>Categoría</th>
              <th style={{...thS(), width:76}}></th>
              {CAT_CHECKS.map(c=>(
                <th key={c.k} title={c.d} style={{...thS(), textAlign:'center', cursor:'help'}}>{c.l}</th>
              ))}
              <th style={thS()}>Nota</th>
              <th style={{...thS(), width:60, textAlign:'center'}}>N/R</th>
            </tr></thead>
            <tbody>
              {catCats.map(cat => {
                const k = catChecks[cat] || {}
                const obs = catObservada(k)
                const falta = !catCompleta(k)
                return (
                  <tr key={cat} style={{borderBottom:`1px solid ${BV.lineSoft}`,
                    opacity:k.no_revisada?0.55:1,
                    boxShadow: obs ? `inset 3px 0 0 ${BV.rojo}` : 'none'}}>
                    <td style={{...tdS, fontWeight:700, whiteSpace:'nowrap'}}>{cat}</td>
                    <td style={tdS}>
                      {!cerrada && !k.no_revisada && (
                        <span onClick={()=>CAT_CHECKS.forEach(c=>setCk(cat, c.k, 'OK'))}
                          style={{fontSize:10, fontWeight:700, color:BV.verde, cursor:'pointer',
                            userSelect:'none', whiteSpace:'nowrap'}}>✓ TODO OK</span>
                      )}
                    </td>
                    {CAT_CHECKS.map(c => {
                      const v = k[c.k]
                      return (
                        <td key={c.k} onClick={()=>{ if (cerrada || k.no_revisada) return
                            setCk(cat, c.k, v===null||v===undefined ? 'OK' : v==='OK' ? 'OBSERVADO' : null) }}
                          style={{...tdS, textAlign:'center', cursor:cerrada||k.no_revisada?'default':'pointer',
                            userSelect:'none', fontWeight:800, fontSize:11,
                            background: v==='OK' ? '#E8F2EC' : v==='OBSERVADO' ? '#FCE9E6' : 'transparent',
                            color: v==='OK' ? BV.verde : v==='OBSERVADO' ? BV.rojo : BV.line,
                            borderLeft:`1px solid ${BV.lineSoft}`}}>
                          {v==='OK' ? 'OK' : v==='OBSERVADO' ? 'OBS' : '·'}
                        </td>
                      )
                    })}
                    <td style={{...tdS, borderLeft:`1px solid ${BV.lineSoft}`}}>
                      {(obs || k.no_revisada) ? (
                        <input style={{...bvInput(190),
                            borderColor:(k.observacion||'').trim() ? BV.line : BV.rojo}}
                          disabled={cerrada} value={k.observacion || ''}
                          placeholder={k.no_revisada ? 'por qué no se revisó' : 'qué se observó'}
                          onChange={e=>setCk(cat, 'observacion', e.target.value)}/>
                      ) : <span style={{color:BV.slate}}>—</span>}
                    </td>
                    <td onClick={()=>{ if (cerrada) return
                        const nr = !k.no_revisada
                        setCk(cat, 'no_revisada', nr)
                        if (nr) CAT_CHECKS.forEach(c=>setCk(cat, c.k, null)) }}
                      title="Marcar como no revisada hoy (requiere nota)"
                      style={{...tdS, textAlign:'center', cursor:cerrada?'default':'pointer',
                        userSelect:'none', fontWeight:700, fontSize:10.5,
                        color:k.no_revisada ? BV.ambar : BV.line}}>
                      {k.no_revisada ? 'N/R' : '·'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <div style={{padding:'8px 12px', fontSize:11, color:BV.slate, borderTop:`1px solid ${BV.lineSoft}`}}>
            Un clic en la celda: OK → OBS → vacío. Toda categoría observada exige nota, y lo observado
            se sigue arrastrando día a día hasta que vuelva a quedar todo OK (los días acumulados se ven
            en Cumplimiento). N/R = no revisada hoy, con justificación.
          </div>
        </div>
      </>)}

      {/* ── MOVIMIENTOS DEL DÍA — registro de lo que hizo el WMS ── */}
      {secc==='movs' && (<>
        <BvGuia titulo="QUÉ ES ESTE REGISTRO">
          <strong>No se llena: se lee.</strong> Es todo lo que el sistema registró hoy en esta bodega,
          tomado directamente de los módulos de recepción, picking, reposición, mermas e inventario.
          <div style={{marginTop:8}}>
            Sirve para dos cosas. Primero, para declarar el checklist mirando lo que realmente pasó y no
            de memoria. Segundo, para ver qué quedó abierto: las filas marcadas como pendientes son
            documentos que no llegaron a su estado final y que mañana siguen ahí.
          </div>
          <div style={{marginTop:8}}>
            {FLUJOS.map(f => (
              <div key={f.k} style={{marginTop:3}}>
                <strong style={{color:f.c}}>{f.l}:</strong> {f.d}
              </div>
            ))}
          </div>
        </BvGuia>

        <div style={{display:'flex', gap:8, alignItems:'center', marginBottom:10, flexWrap:'wrap'}}>
          <select style={bvInput(160)} value={movFiltro} onChange={e=>setMovFil(e.target.value)}>
            <option value="TODOS">Todos los flujos</option>
            {FLUJOS.map(f=><option key={f.k} value={f.k}>{f.l}</option>)}
          </select>
          <button onClick={()=>setSoloPend(v=>!v)}
            style={{...bvBtn(soloPend?'solid':'outline'),
              ...(soloPend?{background:BV.rojo, borderColor:BV.rojo}:{})}}>
            {soloPend ? 'VIENDO SOLO PENDIENTES' : `SOLO PENDIENTES (${movs.filter(m=>m.pendiente).length})`}
          </button>
          <span style={{marginLeft:'auto', fontSize:11.5, color:BV.slate, fontVariantNumeric:'tabular-nums'}}>
            {movs.filter(m=>(movFiltro==='TODOS'||m.flujo===movFiltro) && (!soloPend||m.pendiente)).length}
            {' '}de {movs.length} movimientos
          </span>
        </div>

        <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', overflowX:'auto'}}>
          <table style={{width:'100%', borderCollapse:'collapse', minWidth:900}}>
            <thead><tr style={{background:BV.bgHead}}>
              <th style={{...thS(), width:60}}>Hora</th>
              <th style={thS()}>Flujo</th>
              <th style={thS()}>Tipo</th>
              <th style={thS()}>Documento</th>
              <th style={thS()}>Referencia</th>
              <th style={thS(true)}>Unidades</th>
              <th style={thS(true)}>Monto</th>
              <th style={thS()}>Estado</th>
              <th style={thS()}>Responsable</th>
            </tr></thead>
            <tbody>
              {movs.length === 0 ? (
                <tr><td colSpan={9} style={{padding:'28px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
                  El WMS no registró movimientos en esta bodega para la fecha seleccionada.
                </td></tr>
              ) : movs
                  .filter(m => (movFiltro==='TODOS' || m.flujo===movFiltro) && (!soloPend || m.pendiente))
                  .map((m, i) => {
                    const f = FLUJOS.find(x=>x.k===m.flujo) || {l:m.flujo, c:BV.slate}
                    const monto = Number(m.monto_clp) || 0
                    return (
                      <tr key={m.flujo+m.documento+i}
                        style={{borderBottom:`1px solid ${BV.lineSoft}`,
                          boxShadow: m.pendiente ? `inset 3px 0 0 ${BV.ambar}` : 'none'}}>
                        <td style={{...tdS, color:BV.slate, fontVariantNumeric:'tabular-nums', whiteSpace:'nowrap'}}>
                          {m.hora ? String(m.hora).slice(0,5) : '—'}</td>
                        <td style={{...tdS, whiteSpace:'nowrap'}}>
                          <span style={{display:'inline-flex', alignItems:'center', gap:6, fontSize:10.5,
                            fontWeight:700, letterSpacing:0.3, color:f.c}}>
                            <span style={{width:7, height:7, borderRadius:'50%', background:f.c, flexShrink:0}}/>
                            {f.l}
                          </span>
                        </td>
                        <td style={{...tdS, whiteSpace:'nowrap'}}>{m.tipo}</td>
                        <td style={{...tdS, fontWeight:700, whiteSpace:'nowrap', maxWidth:150,
                          overflow:'hidden', textOverflow:'ellipsis'}} title={m.documento}>{m.documento}</td>
                        <td style={{...tdS, maxWidth:230, overflow:'hidden', textOverflow:'ellipsis',
                          whiteSpace:'nowrap'}} title={m.nota || m.referencia}>{m.referencia}</td>
                        <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums'}}>
                          {m.unidades !== null && m.unidades !== undefined
                            ? new Intl.NumberFormat('es-CL').format(Math.round(m.unidades)) : '—'}</td>
                        <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums',
                          color: m.flujo==='BAJA' && monto>0 ? BV.rojo
                               : m.flujo==='CONTEO' && monto<0 ? BV.rojo
                               : m.flujo==='CONTEO' && monto>0 ? BV.ambar : BV.ink}}>
                          {monto ? new Intl.NumberFormat('es-CL',
                            {style:'currency', currency:'CLP', maximumFractionDigits:0}).format(monto) : '—'}</td>
                        <td style={{...tdS, whiteSpace:'nowrap'}}>
                          <span style={{fontSize:10.5, fontWeight:600,
                            color: m.pendiente ? BV.ambar : BV.slate}}>
                            {m.estado || '—'}{m.pendiente ? ' · abierto' : ''}
                          </span>
                        </td>
                        <td style={{...tdS, color:BV.slate, fontSize:11.5, maxWidth:150,
                          overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap'}}>
                          {m.responsable || '—'}</td>
                      </tr>
                    )
                  })}
            </tbody>
          </table>
          {movs.length > 0 && (
            <div style={{padding:'8px 12px', fontSize:11, color:BV.slate, borderTop:`1px solid ${BV.lineSoft}`}}>
              Las filas con banda ámbar son documentos que no llegaron a su estado final. Este registro se
              alimenta solo del WMS: no se edita desde acá.
            </div>
          )}
        </div>
      </>)}

      {/* ── TAREAS ── */}
      {secc==='tareas' && (<>
        <BvGuia titulo="CÓMO SE USAN LAS TAREAS">
          Sirven para que lo que quedó pendiente hoy tenga dueño y fecha, en vez de repetirse mañana.
          <div style={{marginTop:8}}>
            <strong>Desde un incumplimiento:</strong> en Actividades, cualquier línea parcial o no
            realizada muestra <em>→ Convertir en tarea</em>. Queda con el título y el motivo ya escritos
            y ligada a la bitácora del día.
            <Ej>«Cambios de pallets (Paneles acústicos): Falta de insumos» → tarea alta, asignada a
            Pedro, límite viernes.</Ej>
          </div>
          <div style={{marginTop:8}}>
            <strong>Prioridad:</strong> <em>Urgente</em> es que frena la operación o hay riesgo de
            seguridad. <em>Alta</em>, que compromete el cumplimiento de la semana. Si todo es urgente,
            nada lo es.
          </div>
          <div style={{marginTop:8}}>
            <strong>Vencidas:</strong> aparecen con banda roja y se cuentan en el reporte diario que le
            llega a la Dirección de Operaciones.
          </div>
        </BvGuia>
        <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff'}}>
          <div style={{display:'flex', alignItems:'center', padding:'8px 12px',
            borderBottom:`1px solid ${BV.line}`, background:BV.bgHead}}>
            <div style={{fontSize:10, fontWeight:700, letterSpacing:0.6, color:BV.slate,
              textTransform:'uppercase'}}>Tareas abiertas de la bodega</div>
            <button onClick={()=>setNT({titulo:'', prioridad:'NORMAL', trabajador_id:'', fecha_limite:'', descripcion:'', origen:null})}
              style={{...bvBtn('solid'), marginLeft:'auto', padding:'5px 12px'}}>+ NUEVA TAREA</button>
          </div>
          {tareas.length === 0 ? (
            <div style={{padding:'26px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
              Sin tareas abiertas.
            </div>
          ) : tareas.map(t => {
            const asig = (t.log_tarea_asignaciones || [])
              .map(a => operarios.find(o=>o.trabajador_id===a.trabajador_id)?.nombre_completo)
              .filter(Boolean)
            const cPrio = t.prioridad==='URGENTE'?BV.rojo:t.prioridad==='ALTA'?BV.ambar:BV.slate
            const vencida = t.fecha_limite && t.fecha_limite < hoyISO()
            return (
              <div key={t.id} style={{display:'flex', alignItems:'flex-start', gap:12,
                padding:'9px 12px', borderBottom:`1px solid ${BV.lineSoft}`,
                boxShadow: vencida ? `inset 3px 0 0 ${BV.rojo}` : 'none'}}>
                <span style={{fontSize:9.5, fontWeight:700, letterSpacing:0.5, color:cPrio,
                  border:`1px solid ${cPrio}55`, borderRadius:2, padding:'2px 6px', marginTop:1,
                  whiteSpace:'nowrap'}}>{t.prioridad}</span>
                <div style={{flex:1, minWidth:0}}>
                  <div style={{fontSize:12.5, fontWeight:700, color:BV.ink}}>{t.titulo}</div>
                  {t.origen_tipo && t.descripcion && (
                    <div style={{fontSize:11.5, color:BV.ink, marginTop:2, lineHeight:1.5}}>{t.descripcion}</div>
                  )}
                  <div style={{fontSize:11, color:BV.slate, marginTop:1}}>
                    {t.fecha_limite && <span style={{color:vencida?BV.rojo:BV.slate,
                      fontWeight:vencida?700:400}}>Límite {t.fecha_limite}{vencida?' — VENCIDA':''} · </span>}
                    {asig.length ? asig.join(', ') : 'sin asignar'}
                    {t.origen_bitacora && ' · desde bitácora'}
                    {t.creado_nombre && ` · creada por ${t.creado_nombre}`}
                  </div>
                </div>
                {t.origen_tipo ? (
                  <span title="La crea y la cierra el sistema según los datos: se cierra sola cuando se regulariza"
                    style={{fontSize:9.5, fontWeight:700, letterSpacing:0.5, color:BV.slate,
                      border:`1px solid ${BV.line}`, borderRadius:2, padding:'3px 7px', whiteSpace:'nowrap'}}>
                    SE CIERRA SOLA
                  </span>
                ) : (
                  <button onClick={()=>cerrarTarea(t.id)}
                    style={{...bvBtn('outline'), padding:'4px 10px', color:BV.verde,
                      borderColor:`${BV.verde}70`}}>COMPLETAR</button>
                )}
              </div>
            )
          })}
        </div>
      </>)}

      {/* Modal de nueva tarea */}
      {nuevaTarea && (
        <div style={{position:'fixed', inset:0, background:'rgba(22,33,62,0.45)', zIndex:400,
          display:'flex', alignItems:'center', justifyContent:'center', padding:16}}
          onClick={()=>setNT(null)}>
          <div onClick={e=>e.stopPropagation()}
            style={{background:'#fff', borderRadius:4, border:`1px solid ${BV.line}`,
              width:460, maxWidth:'100%', padding:'18px 20px'}}>
            <div style={{fontSize:14, fontWeight:800, color:BV.ink, marginBottom:12}}>Nueva tarea</div>
            <input autoFocus style={{...bvInput('100%'), marginBottom:8}} placeholder="Título"
              value={nuevaTarea.titulo} onChange={e=>setNT({...nuevaTarea, titulo:e.target.value})}/>
            <textarea style={{...bvInput('100%'), minHeight:52, resize:'vertical',
              fontFamily:'inherit', marginBottom:8}} placeholder="Descripción (opcional)"
              value={nuevaTarea.descripcion} onChange={e=>setNT({...nuevaTarea, descripcion:e.target.value})}/>
            <div style={{display:'flex', gap:8, marginBottom:12, flexWrap:'wrap'}}>
              <select style={bvInput(110)} value={nuevaTarea.prioridad}
                onChange={e=>setNT({...nuevaTarea, prioridad:e.target.value})}>
                {['BAJA','NORMAL','ALTA','URGENTE'].map(p=><option key={p} value={p}>{p}</option>)}
              </select>
              <input type="date" style={bvInput(135)} value={nuevaTarea.fecha_limite}
                onChange={e=>setNT({...nuevaTarea, fecha_limite:e.target.value})}/>
              <select style={bvInput(160)} value={nuevaTarea.trabajador_id}
                onChange={e=>setNT({...nuevaTarea, trabajador_id:e.target.value})}>
                <option value="">— sin asignar —</option>
                {operarios.map(o=><option key={o.trabajador_id} value={o.trabajador_id}>{o.nombre_completo}</option>)}
              </select>
            </div>
            <div style={{display:'flex', gap:8, justifyContent:'flex-end'}}>
              <button onClick={()=>setNT(null)} style={bvBtn('ghost')}>CANCELAR</button>
              <button onClick={()=>nuevaTarea.titulo.trim() && crearTarea(nuevaTarea)}
                style={{...bvBtn('solid'), opacity:nuevaTarea.titulo.trim()?1:0.45}}>CREAR TAREA</button>
            </div>
          </div>
        </div>
      )}

      {/* Observación general + acciones */}
      <div style={{marginTop:14, display:'flex', gap:10, alignItems:'flex-start', flexWrap:'wrap'}}>
        <textarea style={{...bvInput(420), minHeight:56, resize:'vertical', fontFamily:'inherit'}}
          placeholder="Observación general del día (opcional)" value={obsGeneral} disabled={cerrada}
          onChange={e=>setObsGen(e.target.value)}/>
        <div style={{flex:1, minWidth:220}}>
          {!cerrada && !esGlobal && <PanelValidacionCierre cu={cu} fecha={fecha} onEstado={setValJor} obligatorio={false} compacto />}
          {!cerrada && pendP.length > 0 && (
            <div style={{fontSize:11.5, color:BV.ambar, marginBottom:8, lineHeight:1.5}}>
              <strong>HH.EE. pendientes:</strong>{' '}
              {pendP.map(p => p.motivo === 'SIN_APROBADOR'
                ? `${p.nombre} – sin aprobador asignado`
                : `${p.nombre} (${String(p.horas ?? 0).replace('.', ',')} h) – decide ${p.aprobador || 'nadie asignado'}`).join(' · ')}.
              {' '}La bitácora se puede enviar: queda como desvío hasta que se resuelva en Personas.
            </div>
          )}
          {errores.length > 0 && (
            <div style={{fontSize:11.5, color:BV.rojo, marginBottom:8, lineHeight:1.5}}>
              <strong>{errores.length} {errores.length===1?'dato pendiente':'datos pendientes'}:</strong><br/>
              {errores.slice(0,3).join(' · ')}{errores.length>3 ? ` · y ${errores.length-3} más` : ''}
            </div>
          )}
          {!cerrada && reglasV2 && contrastesAltos > 0 && (
            <div style={{fontSize:11.5, color:BV.rojo, marginBottom:8, lineHeight:1.5}}>
              <strong>{contrastesAltos === 1 ? 'Una actividad contradice' : `${contrastesAltos} actividades contradicen`} al WMS.</strong>{' '}
              Se puede enviar, pero cuenta como no realizada y la bitácora queda para revisión del director.
            </div>
          )}
          {!cerrada && reglasV2 && bit?.estado !== 'VALIDADO' && (
            <div style={{fontSize:11, color:BV.slate, marginBottom:8, lineHeight:1.5}}>
              Enviada a tiempo, completa y sin desvíos (incumplimientos, "No aplica" sin motivo,
              contradicciones con el WMS o horas extra sin decidir), se valida sola después del plazo.
              Con desvíos, la revisa el director.
            </div>
          )}
          {!cerrada && (
            <div style={{display:'flex', gap:8, flexWrap:'wrap'}}>
              <button onClick={copiarInforme} style={bvBtn('ghost')}>COPIAR INFORME</button>
              {/* FIX-BIT-04: una bitácora ya enviada no vuelve a BORRADOR (salía de "reportadas") */}
              {bit?.estado !== 'ENVIADO' && (
                <button onClick={()=>guardar('BORRADOR')} disabled={guardando} style={bvBtn('outline')}>
                  {guardando ? 'GUARDANDO…' : 'GUARDAR BORRADOR'}
                </button>
              )}
              <button onClick={()=>guardar('ENVIADO')} disabled={guardando || errores.length>0} style={{...bvBtn('solid'),
                opacity: errores.length>0 ? 0.45 : 1, cursor: errores.length>0 ? 'not-allowed' : 'pointer'}}>
                {bit?.estado === 'ENVIADO' ? 'GUARDAR CAMBIOS' : 'ENVIAR PARA VALIDACIÓN'}
              </button>
              {esGlobal && (
                <button onClick={()=>guardar('VALIDADO')} disabled={guardando || errores.length>0}
                  style={{...bvBtn('outline'), color:BV.verde, borderColor:`${BV.verde}70`,
                    opacity: errores.length>0 ? 0.45 : 1}}>
                  VALIDAR
                </button>
              )}
            </div>
          )}
          {cerrada && (
            <div style={{display:'flex', gap:10, alignItems:'center', flexWrap:'wrap'}}>
              <div style={{fontSize:11.5, color:BV.verde, fontWeight:600}}>
                {bit?.validado_por === 'SISTEMA'
                  ? 'Bitácora validada automáticamente: sin desvíos. Solo lectura.'
                  : `Bitácora validada${bit?.validado_nombre ? ` por ${bit.validado_nombre}` : ''}. Solo lectura.`}
              </div>
              <button onClick={copiarInforme} style={bvBtn('outline')}>COPIAR INFORME</button>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

// ═══════════════════════ VISTA HISTÓRICO ═══════════════════════════════════
function VistaHist({cu, bodega, flash, esGlobal, scope = [], onAbrir}) {
  const [loading, setLoading] = useState(true)
  const [filas, setFilas]     = useState([])
  const [todas, setTodas]     = useState(false)

  useEffect(() => { cargar() /* eslint-disable-next-line */ }, [bodega, todas])

  async function cargar() {
    setLoading(true)
    let q = supabase.from('v_log_bitacora_resumen').select('*').order('fecha', {ascending:false}).limit(120)
    if (todas && esGlobal)        q = q                                  // consolidado real
    else if (todas && !esGlobal)  q = q.in('sucursal_codigo', scope)     // "todas" = su familia
    else                          q = q.eq('sucursal_codigo', bodega)
    const { data } = await q
    setFilas(data || [])
    setLoading(false)
  }

  async function validar(id) {
    const { error } = await supabase.from('log_bitacora')
      .update({estado:'VALIDADO', validado_por:cu?.id || null, validado_nombre:cu?.nombre || null,
               validado_at:new Date().toISOString()}).eq('id', id)
    if (error) flash('error', 'No se pudo validar: ' + error.message)
    else { flash('ok', 'Bitácora validada.'); cargar() }
  }

  const pendientes = filas.filter(f => f.estado === 'ENVIADO').length
  const conDesvios = filas.filter(f => f.requiere_revision).length
  const [soloDesv, setSoloDesv] = useState(false)
  const visibles = soloDesv ? filas.filter(f => f.requiere_revision) : filas

  return (
    <>
      <div style={{display:'flex', gap:8, alignItems:'center', marginBottom:10, flexWrap:'wrap'}}>
        {esGlobal ? (
          <button onClick={()=>setTodas(v=>!v)} style={bvBtn(todas?'solid':'outline')}>
            {todas ? 'VIENDO LAS 4 BODEGAS' : 'VER TODAS LAS BODEGAS'}
          </button>
        ) : scope.length > 1 ? (
          <button onClick={()=>setTodas(v=>!v)} style={bvBtn(todas?'solid':'outline')}>
            {todas ? 'INCLUYE BODEGA AUXILIAR' : 'INCLUIR BODEGA AUXILIAR'}
          </button>
        ) : null}
        {conDesvios > 0 && (
          <button onClick={()=>setSoloDesv(v=>!v)}
            style={{...bvBtn(soloDesv?'solid':'outline'),
              ...(soloDesv ? {background:BV.rojo, borderColor:BV.rojo} : {color:BV.rojo, borderColor:`${BV.rojo}70`})}}>
            {soloDesv ? 'VIENDO SOLO CON DESVÍOS' : `${conDesvios} CON DESVÍOS POR REVISAR`}
          </button>
        )}
        {pendientes - conDesvios > 0 && (
          <span style={{fontSize:11.5, fontWeight:700, color:BV.azul}}
            title="Las bitácoras enviadas a tiempo, completas y sin desvíos se validan solas después del plazo">
            {pendientes - conDesvios} {pendientes - conDesvios === 1 ? 'enviada espera' : 'enviadas esperan'} validación
          </span>
        )}
        <span style={{marginLeft:'auto', fontSize:11.5, color:BV.slate, fontVariantNumeric:'tabular-nums'}}>
          {visibles.filter(fueEnviada).length} enviadas
          {visibles.some(f => !fueEnviada(f)) ? ` · ${visibles.filter(f => !fueEnviada(f)).length} en borrador (no cuentan)` : ''}
        </span>
      </div>

      <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', overflowX:'auto'}}>
        <table style={{width:'100%', borderCollapse:'collapse', minWidth:960}}>
          <thead><tr style={{background:BV.bgHead}}>
            <th style={thS()}>Fecha</th>
            {todas && <th style={thS()}>Bodega</th>}
            <th style={thS()}>Estado</th>
            <th style={thS()}>Responsable</th>
            <th style={thS(true)}>Actividades</th>
            <th style={thS(true)}>Incumplidas</th>
            <th style={thS(true)}>Cumplimiento</th>
            <th style={thS()}>Desvíos</th>
            <th style={thS()}></th>
          </tr></thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} style={{padding:'28px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
                Cargando…</td></tr>
            ) : visibles.length === 0 ? (
              <tr><td colSpan={9} style={{padding:'28px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
                Sin bitácoras registradas.</td></tr>
            ) : visibles.map(f => {
              const pct = f.pct_cumplimiento === null ? null : Number(f.pct_cumplimiento)
              const inc = (f.parciales || 0) + (f.no_realizadas || 0)
              const desv = f.desvios || []
              return (
                <tr key={f.id}
                  onMouseEnter={e=>e.currentTarget.style.background=BV.bgHover}
                  onMouseLeave={e=>e.currentTarget.style.background='transparent'}
                  style={{borderBottom:`1px solid ${BV.lineSoft}`}}>
                  <td style={{...tdS, fontWeight:700, whiteSpace:'nowrap', cursor:'pointer'}}
                      onClick={()=>onAbrir(f.fecha)}>{f.fecha}</td>
                  {todas && <td style={tdS}>{BODEGAS.find(b=>b.k===f.sucursal_codigo)?.l || f.sucursal_codigo}</td>}
                  <td style={tdS}>
                    <BvPunto estado={f.estado}/>
                    {f.validacion_auto && (
                      <div style={{fontSize:9.5, fontWeight:700, color:BV.slate, marginTop:2, letterSpacing:0.3}}
                        title="Validada por el sistema: enviada a tiempo, completa y sin desvíos">AUTOMÁTICA</div>
                    )}
                    {!fueEnviada(f) && (
                      <div style={{fontSize:10.5, color:BV.slate, marginTop:2}}>No cuenta: falta enviarla</div>
                    )}
                  </td>
                  <td style={{...tdS, color:BV.slate}}>{f.responsable_nombre || '—'}</td>
                  <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums'}}
                    title="Realizadas / actividades que correspondían (descontando los No aplica válidos)">
                    {f.realizadas}/{(f.actividades || 0) - (f.na_validos ?? f.no_aplica ?? 0)}
                  </td>
                  <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums',
                    color:inc>0?BV.rojo:BV.slate, fontWeight:inc>0?700:400}}>{inc || '—'}</td>
                  <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums', fontWeight:700,
                    color: pct===null || !fueEnviada(f) ? BV.slate : pct>=90 ? BV.verde : pct>=70 ? BV.ambar : BV.rojo}}>
                    {pct === null || !fueEnviada(f) ? '—' : pct + '%'}
                  </td>
                  <td style={{...tdS, fontSize:11, maxWidth:240, color: f.requiere_revision ? BV.rojo : BV.slate,
                    fontWeight: f.requiere_revision ? 600 : 400}} title={desv.join(' · ')}>
                    {f.desvios === null || f.desvios === undefined || !fueEnviada(f) ? '—'
                      : desv.length === 0 ? <span style={{color:BV.verde}}>Sin desvíos</span>
                      : desv.slice(0,2).join(' · ') + (desv.length > 2 ? ` · +${desv.length-2}` : '')}
                  </td>
                  <td style={{...tdS, textAlign:'right', whiteSpace:'nowrap'}}>
                    {esGlobal && f.estado === 'ENVIADO' && (
                      <button onClick={()=>validar(f.id)} style={{...bvBtn('outline'), padding:'4px 10px',
                        color:BV.verde, borderColor:`${BV.verde}70`}}>VALIDAR</button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

// ═══════════════════════ VISTA CUMPLIMIENTO ════════════════════════════════
// Los días salen de v_log_bit_cumplimiento, igual que en el Panel de control: mismas cifras.
const finDeMes = ym => { const [a, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(a, m, 0)).getUTCDate()).padStart(2, '0')}` }
const moverMes = (ym, n) => { const [a, m] = ym.split('-').map(Number); return new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 7) }
const nombreMes = ym => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('es-CL', {month:'long', year:'numeric', timeZone:'UTC'})
const PRIMER_MES = '2026-10'   // la bitácora es obligatoria desde octubre de 2026

function VistaCumpl({bodegas, esGlobal, scope = [], esDir = false, flash, onAbrir}) {
  const [loading, setLoading] = useState(true)
  const [mes, setMes]         = useState(()=>hoyISO().slice(0, 7))
  const [dias, setDias]       = useState([])
  const [semana, setSemana]   = useState([])
  const [suc, setSuc]         = useState(bodegas.length === 1 ? bodegas[0].k : null)   // bodega elegida para el detalle
  const [mot,  setMot]        = useState([])
  const [motNA, setMotNA]     = useState([])
  const [pend, setPend]       = useState([])
  const [error, setError]     = useState(null)
  const reqRef = useRef(0)

  useEffect(() => { cargar() /* eslint-disable-next-line */ }, [mes])

  async function cargar() {
    const req = ++reqRef.current
    const d0 = `${mes}-01`, d1 = finDeMes(mes), hoy = hoyISO()
    const d7 = new Date(new Date(`${hoy}T12:00:00Z`).getTime() - 6 * 864e5).toISOString().slice(0, 10)
    setError(null)
    try {
      // Todas las consultas se acotan al alcance del usuario
      const alcance = (q, col) => esGlobal ? q : q.in(col, scope)
      const leerDias = (a, b) => alcance(supabase.from('v_log_bit_cumplimiento').select('*').gte('fecha', a).lte('fecha', b), 'sucursal_codigo')
        .order('fecha').order('sucursal_codigo').limit(500)
      const [res, sem, lin] = await Promise.all([
        leerDias(d0, d1), leerDias(d7, hoy),
        // Los motivos se leen a través de la cabecera para poder filtrar por bodega; un borrador no cuenta.
        // "Frenos" = solo incumplimientos; los motivos de "No aplica" van en su propio ranking.
        alcance(supabase.from('log_bitacora_lineas')
          .select('motivo, avance, actividad_codigo, log_bitacora!inner(sucursal_codigo, fecha, estado)')
          .not('motivo','is',null).gte('log_bitacora.fecha', d0).lte('log_bitacora.fecha', d1)
          .in('log_bitacora.estado', ['ENVIADO','VALIDADO','OBSERVADO']), 'log_bitacora.sucursal_codigo').limit(5000),
      ])
      if (req !== reqRef.current) return
      if (res.error) throw res.error
      setDias(res.data || [])
      setSemana(sem.data || [])

      const cnt = {}, cntNA = {}
      ;(lin.data || []).forEach(l => {
        if (l.avance === 'NO_APLICA') cntNA[l.motivo] = (cntNA[l.motivo] || 0) + 1
        else cnt[l.motivo] = (cnt[l.motivo] || 0) + 1
      })
      setMot(Object.entries(cnt).sort((a,b)=>b[1]-a[1]))
      setMotNA(Object.entries(cntNA).sort((a,b)=>b[1]-a[1]))

      let qp = supabase.from('v_log_bit_cat_estado').select('*').eq('pendiente', true)
        .order('dias_pendiente', {ascending:false}).limit(40)
      if (!esGlobal) qp = qp.in('sucursal_codigo', scope)
      const { data:pn } = await qp
      if (req === reqRef.current) setPend(pn || [])
    } catch (e) { if (req === reqRef.current) setError(e.message || String(e)) }
    if (req === reqRef.current) setLoading(false)
  }

  if (loading) return <div style={{padding:'30px 4px', color:BV.slate, fontSize:12.5}}>Cargando…</div>

  const maxMot = mot.length ? mot[0][1] : 1
  const hoy = hoyISO()
  const comp = bodegas.map(b => ({...b, ...resumenBodega(dias.filter(r => r.sucursal_codigo === b.k))}))
  const nomB = c => BODEGAS.find(b => b.k === c)?.l || c
  const vencidas = semana.filter(r => r.obligatorio && ['FALTANTE','SIN_ENVIAR'].includes(r.estado_registro))
  const deHoy = semana.filter(r => r.fecha === hoy && r.obligatorio && r.estado_registro === 'EN_PLAZO')
  const pctC = v => v >= 90 ? BV.verde : v >= 70 ? BV.ambar : BV.rojo

  return (
    <>
      <BvGuia titulo="CÓMO SE LEE ESTE TABLERO">
        <strong>Días obligatorios:</strong> los días en que la bodega operó según la planificación de turnos y cuyo
        plazo ya venció. No cuentan feriados irrenunciables, días sin operación ni días excluidos por dirección. Un
        borrador no es una bitácora enviada.
        <div style={{marginTop:8}}>
          <strong>Últimos 7 días:</strong> una celda por bodega y día. Verde ≥ 90%, ámbar ≥ 70%, rojo bajo 70%.
          Fondo rojo claro es una bitácora vencida sin enviar — eso pesa más que un mal porcentaje, porque
          significa que nadie miró.
        </div>
        <div style={{marginTop:8}}>
          <strong>Categorías pendientes de regularizar:</strong> lo observado en el cierre de bodega que
          todavía no vuelve a estar OK. La columna de días es la métrica que importa: mide cuánto demora
          la bodega en resolver lo que ella misma detectó. Sobre 7 días se marca en rojo.
        </div>
        <div style={{marginTop:8}}>
          <strong>Qué está frenando la operación:</strong> ranking de motivos del mes. Si
          <em> Falta de insumos</em> encabeza mes a mes, el problema no es del turno: es de compras.
        </div>
      </BvGuia>

      {error && (
        <div role="alert" style={{padding:'8px 14px', marginBottom:12, borderRadius:3, fontSize:12, fontWeight:600,
          background:'#FCF3F1', border:`1px solid ${BV.rojo}40`, borderLeft:`3px solid ${BV.rojo}`, color:BV.rojo}}>
          No se pudo leer el cumplimiento: {error}
        </div>
      )}

      {vencidas.length > 0 && (
        <div style={{display:'flex', alignItems:'baseline', gap:12, padding:'8px 14px', marginBottom:12, flexWrap:'wrap',
          background:'#FCF3F1', border:`1px solid ${BV.rojo}40`, borderLeft:`3px solid ${BV.rojo}`, borderRadius:3}}>
          <div style={{fontSize:12, color:BV.rojo, fontWeight:700}}>
            {vencidas.length === 1 ? 'Una bitácora venció sin enviarse' : `${vencidas.length} bitácoras vencieron sin enviarse`} en los últimos 7 días
          </div>
          <div style={{fontSize:11.5, color:BV.slate}}>
            {vencidas.map(r=>`${nomB(r.sucursal_codigo)} ${r.fecha.slice(8,10)}-${r.fecha.slice(5,7)}${r.estado_registro === 'SIN_ENVIAR' ? ' (borrador)' : ''}`).join(' · ')}
          </div>
        </div>
      )}
      {deHoy.length > 0 && (
        <div style={{fontSize:12, color:BV.slate, marginBottom:12, lineHeight:1.5}}>
          <strong style={{color:BV.ink}}>Hoy falta enviar:</strong> {[...new Set(deHoy.map(r => r.plazo_local))].map(p =>
            `${deHoy.filter(r => r.plazo_local === p).map(r => nomB(r.sucursal_codigo)).join(', ')} (hasta el ${fPlazo(p)})`).join(' · ')}
        </div>
      )}

      {/* Tablero semanal: bodega × día, semáforo */}
      <SemanaGrid bodegas={bodegas} rows={semana} onAbrir={onAbrir}/>

      <div style={{display:'flex', alignItems:'center', gap:10, marginBottom:8, flexWrap:'wrap'}}>
        <div style={{fontSize:10.5, fontWeight:700, letterSpacing:0.8, color:BV.slate,
          textTransform:'uppercase'}}>Cumplimiento por bodega</div>
        <div style={{display:'inline-flex', alignItems:'center', border:`1px solid ${BV.line}`, borderRadius:3, background:'#fff'}}>
          <button onClick={()=>setMes(m=>moverMes(m, -1))} disabled={mes <= PRIMER_MES} aria-label="Mes anterior"
            style={{...bvBtn('ghost'), padding:'5px 10px', opacity: mes <= PRIMER_MES ? 0.35 : 1}}>‹</button>
          <span style={{fontSize:12, fontWeight:700, color:BV.ink, minWidth:120, textAlign:'center'}}>{nombreMes(mes)}</span>
          <button onClick={()=>setMes(m=>moverMes(m, 1))} disabled={mes >= hoy.slice(0, 7)} aria-label="Mes siguiente"
            style={{...bvBtn('ghost'), padding:'5px 10px', opacity: mes >= hoy.slice(0, 7) ? 0.35 : 1}}>›</button>
        </div>
      </div>
      <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', marginBottom:14, overflowX:'auto'}}>
        <table style={{width:'100%', borderCollapse:'collapse', minWidth:860}}>
          <thead><tr style={{background:BV.bgHead}}>
            <th style={thS()}>Bodega</th>
            <th style={thS(true)} title="Días en que la bodega operó y cuyo plazo ya venció">Días obligatorios</th>
            <th style={thS(true)}>A tiempo</th>
            <th style={thS(true)}>Fuera de plazo</th>
            <th style={thS(true)} title="Sin bitácora o en borrador">Sin enviar</th>
            <th style={thS(true)} title="Feriados, días sin operación y días excluidos">No cuentan</th>
            <th style={thS(true)}>% a tiempo</th>
            <th style={thS(true)}>Incumplimientos</th>
            <th style={thS(true)}>Cumplimiento promedio</th>
          </tr></thead>
          <tbody>
            {comp.map(c => {
              const n = {...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums'}
              const sin = c.borrador + c.faltan
              return (
              <tr key={c.k} onClick={()=>setSuc(v => v === c.k && bodegas.length > 1 ? null : c.k)}
                style={{borderBottom:`1px solid ${BV.lineSoft}`, cursor:'pointer', background: suc === c.k ? '#EEF1F7' : 'transparent'}}>
                <td style={{...tdS, fontWeight:700}}>{c.l}</td>
                <td style={n}>{c.dias}</td>
                <td style={{...n, fontWeight:700}}>{c.aTiempo}</td>
                <td style={{...n, color:c.tarde>0?BV.ambar:BV.slate}}>{c.tarde || '—'}</td>
                <td style={{...n, color:sin>0?BV.rojo:BV.slate}} title={c.borrador ? `${c.borrador} en borrador` : ''}>
                  {sin || '—'}{c.borrador > 0 ? <span style={{fontSize:10.5}}> ({c.borrador} borr.)</span> : null}</td>
                <td style={{...n, color:BV.slate}}>{c.noCuentan || '—'}</td>
                <td style={{...n, fontWeight:700, color:c.pctTiempo === null ? BV.slate : pctC(c.pctTiempo)}}>
                  {c.pctTiempo === null ? '—' : `${String(c.pctTiempo).replace('.', ',')}%`}</td>
                <td style={{...n, color:c.inc>0?BV.rojo:BV.slate}}>{c.inc || '—'}</td>
                <td style={{...tdS, textAlign:'right'}}>
                  {c.pct === null ? <span style={{color:BV.slate}}>—</span> : (
                    <div style={{display:'inline-flex', alignItems:'center', gap:8}}>
                      <div style={{width:70, height:5, background:BV.lineSoft, borderRadius:2, overflow:'hidden'}}>
                        <div style={{width:`${Math.min(c.pct,100)}%`, height:'100%', background:pctC(c.pct)}}/>
                      </div>
                      <span style={{fontVariantNumeric:'tabular-nums', fontWeight:700, minWidth:36,
                        textAlign:'right', color:pctC(c.pct)}}>{c.pct}%</span>
                    </div>
                  )}
                </td>
              </tr>
            )})}
          </tbody>
        </table>
      </div>
      <DetalleMes key={`${mes}|${suc}`} rows={dias} bodega={suc} mes={mes} esDir={esDir} onAbrir={onAbrir} onCambio={cargar}/>

      {/* Categorías observadas y hace cuántos días — la métrica de regularización */}
      <div style={{fontSize:10.5, fontWeight:700, letterSpacing:0.8, color:BV.slate,
        textTransform:'uppercase', marginBottom:8}}>Categorías pendientes de regularizar</div>
      <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff',
        marginBottom:20, overflowX:'auto'}}>
        {pend.length === 0 ? (
          <div style={{padding:'22px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
            Ninguna categoría con observaciones abiertas.
          </div>
        ) : (
          <table style={{width:'100%', borderCollapse:'collapse', minWidth:720}}>
            <thead><tr style={{background:BV.bgHead}}>
              <th style={thS()}>Bodega</th>
              <th style={thS()}>Categoría</th>
              <th style={thS()}>Puntos observados</th>
              <th style={thS()}>Última nota</th>
              <th style={thS()}>Desde</th>
              <th style={{...thS(true)}}>Días</th>
            </tr></thead>
            <tbody>
              {pend.map(p => {
                const d = p.dias_pendiente ?? 0
                const cD = d >= 7 ? BV.rojo : d >= 3 ? BV.ambar : BV.ink
                return (
                  <tr key={p.sucursal_codigo + p.categoria}
                    style={{borderBottom:`1px solid ${BV.lineSoft}`,
                      boxShadow: d >= 7 ? `inset 3px 0 0 ${BV.rojo}` : 'none'}}>
                    <td style={tdS}>{BODEGAS.find(b=>b.k===p.sucursal_codigo)?.l || p.sucursal_codigo}</td>
                    <td style={{...tdS, fontWeight:700}}>{p.categoria}</td>
                    <td style={{...tdS, color:BV.rojo, fontWeight:600}}>
                      {(p.puntos_observados || []).join(', ') || '—'}</td>
                    <td style={{...tdS, color:BV.slate, maxWidth:240, overflow:'hidden',
                      textOverflow:'ellipsis', whiteSpace:'nowrap'}} title={p.observacion || ''}>
                      {p.observacion || '—'}</td>
                    <td style={{...tdS, whiteSpace:'nowrap'}}>{p.observada_desde || '—'}</td>
                    <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums',
                      fontWeight:800, color:cD}}>{d}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      <div style={{fontSize:10.5, fontWeight:700, letterSpacing:0.8, color:BV.slate,
        textTransform:'uppercase', marginBottom:8}}>Qué está frenando la operación</div>
      <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', padding:'4px 0'}}>
        {mot.length === 0 ? (
          <div style={{padding:'22px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
            Sin incumplimientos registrados.
          </div>
        ) : mot.map(([m, n]) => (
          <div key={m} style={{display:'flex', alignItems:'center', gap:12, padding:'8px 14px',
            borderBottom:`1px solid ${BV.lineSoft}`}}>
            <div style={{fontSize:12.5, fontWeight:600, minWidth:170, color:BV.ink}}>{m}</div>
            <div style={{flex:1, height:16, background:BV.lineSoft, borderRadius:2, overflow:'hidden', maxWidth:340}}>
              <div style={{width:`${(n/maxMot)*100}%`, height:'100%', background:BV.navy}}/>
            </div>
            <div style={{fontSize:12.5, fontWeight:700, fontVariantNumeric:'tabular-nums',
              minWidth:30, textAlign:'right'}}>{n}</div>
          </div>
        ))}
      </div>

      {motNA.length > 0 && (<>
        <div style={{fontSize:10.5, fontWeight:700, letterSpacing:0.8, color:BV.slate,
          textTransform:'uppercase', margin:'20px 0 8px'}}>Por qué no aplicaron las actividades</div>
        <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', padding:'4px 0'}}>
          {motNA.map(([m, n]) => (
            <div key={m} style={{display:'flex', alignItems:'center', gap:12, padding:'7px 14px',
              borderBottom:`1px solid ${BV.lineSoft}`}}>
              <div style={{fontSize:12, fontWeight:600, minWidth:170, color:BV.ink}}>{m}</div>
              <div style={{flex:1, height:12, background:BV.lineSoft, borderRadius:2, overflow:'hidden', maxWidth:340}}>
                <div style={{width:`${(n/motNA[0][1])*100}%`, height:'100%', background:BV.slate}}/>
              </div>
              <div style={{fontSize:12, fontWeight:700, fontVariantNumeric:'tabular-nums',
                minWidth:30, textAlign:'right'}}>{n}</div>
            </div>
          ))}
        </div>
      </>)}

      <div style={{height:20}}/>
      <PlazoEnvio esDir={esDir} flash={flash} onCambio={cargar}/>
      <AprobadoresHHEE bodegas={bodegas} esDir={esDir}/>
    </>
  )
}


// ═══════════════════════ TABLERO SEMANAL (bodega × día) ════════════════════
function SemanaGrid({bodegas = BODEGAS, rows = [], onAbrir}) {
  const datos = useMemo(() => Object.fromEntries(rows.map(r => [`${r.sucursal_codigo}|${r.fecha}`, r])), [rows])
  const dias = useMemo(() => {
    const base = new Date(`${hoyISO()}T12:00:00Z`).getTime()
    return Array.from({length:7}, (_, i) => {
      const d = new Date(base - (6 - i) * 864e5)
      return {
        iso: d.toISOString().slice(0, 10),
        dow: d.toLocaleDateString('es-CL', {weekday:'short', timeZone:'UTC'}).replace('.',''),
        dm:  d.toLocaleDateString('es-CL', {day:'2-digit', month:'2-digit', timeZone:'UTC'}),
        domingo: d.getUTCDay() === 0,
      }
    })
  }, [])

  // Qué se ve en cada celda. Solo una bitácora enviada muestra porcentaje.
  const celda = (r, domingo) => {
    if (!r) return {t:'', bg:'#FAFAFB', fg:BV.line, tip: domingo ? 'Domingo' : 'No se mide'}
    const e = estadoDia(r), pct = r.cumplimiento_pct == null ? null : Number(r.cumplimiento_pct)
    // Se envió una bitácora de un día que no se mide (paseo, feriado, día excluido): se ve, pero en gris
    if (fueEnviada(r) && !r.obligatorio) return {t: pct === null ? '·' : `${String(pct).replace('.', ',')}%`, sub:'no cuenta', subFg:BV.slate, bg:'#FAFAFB', fg:BV.slate, suave:true, tip:e.texto}
    if (fueEnviada(r)) return {
      t: pct === null ? '·' : `${String(pct).replace('.', ',')}%`, sub: r.estado_registro === 'TARDIO' ? 'tarde' : null, tip: e.texto,
      bg: pct === null ? BV.lineSoft : pct >= 90 ? '#E8F2EC' : pct >= 70 ? '#F7EEE3' : '#FCE9E6',
      fg: pct === null ? BV.slate : pct >= 90 ? BV.verde : pct >= 70 ? BV.ambar : BV.rojo,
    }
    if (e.tono === 'bad')  return {t: r.estado_registro === 'SIN_ENVIAR' ? 'Borrador' : '—', bg:'#FCF3F1', fg:BV.rojo, tip:e.texto}
    if (e.tono === 'warn') return {t:'Tarde', bg:'#F7EEE3', fg:BV.ambar, tip:e.texto}
    return {t:e.corto, bg:'#FAFAFB', fg:BV.slate, suave:true, tip: r.estado_registro === 'EN_PLAZO' ? `${e.texto}: hasta el ${fPlazo(r.plazo_local)}` : e.texto}
  }

  return (
    <>
      <div style={{fontSize:10.5, fontWeight:700, letterSpacing:0.8, color:BV.slate,
        textTransform:'uppercase', marginBottom:8}}>Últimos 7 días</div>
      <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff',
        marginBottom:20, overflowX:'auto'}}>
        <table style={{width:'100%', borderCollapse:'collapse', minWidth:680}}>
          <thead><tr style={{background:BV.bgHead}}>
            <th style={thS()}>Bodega</th>
            {dias.map(d=>(
              <th key={d.iso} style={{...thS(true), textAlign:'center'}}>{d.dow} {d.dm}</th>
            ))}
          </tr></thead>
          <tbody>
            {bodegas.map(b=>(
              <tr key={b.k} style={{borderBottom:`1px solid ${BV.lineSoft}`}}>
                <td style={{...tdS, fontWeight:700, whiteSpace:'nowrap'}}>{b.l}</td>
                {dias.map(d=>{
                  const r = datos[`${b.k}|${d.iso}`], c = celda(r, d.domingo)
                  return (
                    <td key={d.iso} title={c.tip} onClick={r && onAbrir ? ()=>onAbrir(b.k, d.iso) : undefined}
                      style={{...tdS, textAlign:'center', background:c.bg, color:c.fg, cursor: r && onAbrir ? 'pointer' : 'default',
                        fontWeight:c.suave ? 500 : 700, fontVariantNumeric:'tabular-nums', fontSize:c.suave ? 11 : 11.5,
                        borderLeft:`1px solid ${BV.lineSoft}`}}>
                      {c.t}{c.sub && <div style={{fontSize:9.5, fontWeight:600, color:c.subFg || BV.ambar}}>{c.sub}</div>}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{padding:'7px 12px', fontSize:10.5, color:BV.slate, borderTop:`1px solid ${BV.lineSoft}`}}>
          Verde ≥ 90 · Ámbar ≥ 70 · Rojo &lt; 70 · Fondo rojo claro = vencida sin enviar (un borrador no cuenta) · Gris = no se mide
        </div>
      </div>
    </>
  )
}


// ═══════════ PRIORIDAD DE INVENTARIO — cruce bitácora × historial ══════════
function VistaRiesgo({bodegas, esGlobal, scope = [], bodega}) {
  const [loading, setLoading] = useState(true)
  const [filas, setFilas]     = useState([])
  const [soloMia, setSoloMia] = useState(true)

  useEffect(() => { (async () => {
    setLoading(true)
    let q = supabase.from('v_log_cat_riesgo').select('*')
      .order('indice_riesgo', {ascending:false}).limit(200)
    if (soloMia)        q = q.eq('sucursal_codigo', bodega)
    else if (!esGlobal) q = q.in('sucursal_codigo', scope)   // nunca fuera del alcance
    const { data } = await q
    setFilas(data || [])
    setLoading(false)
  })() }, [soloMia, bodega, esGlobal, scope])

  const fmtCLP = n => new Intl.NumberFormat('es-CL',
    {style:'currency', currency:'CLP', maximumFractionDigits:0}).format(n || 0)

  return (
    <>
      <BvGuia titulo="QUÉ ES ESTA PRIORIDAD Y CÓMO SE CALCULA">
        Responde una sola pregunta: <strong>¿qué categoría conviene inventariar primero?</strong> En vez
        de seguir el orden de siempre, cruza tres señales que ya están en el sistema.
        <div style={{marginTop:8}}>
          <strong>1. Desorden actual (hasta 40 puntos).</strong> Lo que el cierre de bodega viene
          observando y cuántos días lleva así. Una categoría desordenada hoy es una categoría que va a
          descuadrar mañana.
        </div>
        <div style={{marginTop:6}}>
          <strong>2. Antigüedad del último conteo (hasta 30).</strong> Mientras más tiempo sin contar,
          más error acumulado sin detectar.
        </div>
        <div style={{marginTop:6}}>
          <strong>3. Historial de descuadre (hasta 30).</strong> El ERI de esa categoría en inventarios
          anteriores. Las que siempre fallan tienden a seguir fallando.
        </div>
        <div style={{marginTop:8, paddingTop:8, borderTop:`1px solid ${BV.line}`}}>
          Es una sugerencia de priorización, no un reemplazo del plan anual. Úsala al armar el
          calendario del mes o cuando aparezca una ventana libre para un cíclico extra.
        </div>
      </BvGuia>

      {(esGlobal || scope.length > 1) && (
        <div style={{marginBottom:10}}>
          <button onClick={()=>setSoloMia(v=>!v)} style={bvBtn(soloMia?'outline':'solid')}>
            {soloMia
              ? (esGlobal ? 'VER TODAS LAS BODEGAS' : 'INCLUIR BODEGA AUXILIAR')
              : (esGlobal ? `VIENDO ${bodegas.length} BODEGAS` : 'VIENDO MI FAMILIA')}
          </button>
        </div>
      )}

      <div style={{border:`1px solid ${BV.line}`, borderRadius:4, background:'#fff', overflowX:'auto'}}>
        <table style={{width:'100%', borderCollapse:'collapse', minWidth:880}}>
          <thead><tr style={{background:BV.bgHead}}>
            <th style={{...thS(true), width:70}}>Riesgo</th>
            <th style={thS()}>Bodega</th>
            <th style={thS()}>Categoría</th>
            <th style={thS(true)}>Días sin contar</th>
            <th style={thS(true)}>ERI histórico</th>
            <th style={thS(true)}>Descuadre acumulado</th>
            <th style={thS()}>Estado en bodega</th>
          </tr></thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} style={{padding:'28px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
                Calculando…</td></tr>
            ) : filas.length === 0 ? (
              <tr><td colSpan={7} style={{padding:'28px 14px', textAlign:'center', color:BV.slate, fontSize:12.5}}>
                Sin datos suficientes.</td></tr>
            ) : filas.map(f => {
              const r = f.indice_riesgo || 0
              const cR = r >= 60 ? BV.rojo : r >= 40 ? BV.ambar : BV.slate
              const eri = f.eri_historico === null ? null : Number(f.eri_historico)
              return (
                <tr key={f.sucursal_codigo + f.categoria}
                  style={{borderBottom:`1px solid ${BV.lineSoft}`,
                    boxShadow: r >= 60 ? `inset 3px 0 0 ${BV.rojo}` : 'none'}}>
                  <td style={{...tdS, textAlign:'right'}}>
                    <div style={{display:'inline-flex', alignItems:'center', gap:7}}>
                      <div style={{width:34, height:5, background:BV.lineSoft, borderRadius:2, overflow:'hidden'}}>
                        <div style={{width:`${r}%`, height:'100%', background:cR}}/>
                      </div>
                      <span style={{fontWeight:800, fontVariantNumeric:'tabular-nums', color:cR,
                        minWidth:22, textAlign:'right'}}>{r}</span>
                    </div>
                  </td>
                  <td style={{...tdS, whiteSpace:'nowrap'}}>
                    {BODEGAS.find(b=>b.k===f.sucursal_codigo)?.l || f.sucursal_codigo}</td>
                  <td style={{...tdS, fontWeight:700}}>{f.categoria}</td>
                  <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums',
                    color: f.dias_sin_inventario === null ? BV.rojo
                         : f.dias_sin_inventario > 120 ? BV.rojo
                         : f.dias_sin_inventario > 60 ? BV.ambar : BV.ink,
                    fontWeight: (f.dias_sin_inventario === null || f.dias_sin_inventario > 120) ? 700 : 400}}>
                    {f.dias_sin_inventario === null ? 'nunca' : f.dias_sin_inventario}</td>
                  <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums', fontWeight:700,
                    color: eri === null ? BV.slate : eri >= 90 ? BV.verde : eri >= 70 ? BV.ambar : BV.rojo}}>
                    {eri === null ? '—' : eri + '%'}</td>
                  <td style={{...tdS, textAlign:'right', fontVariantNumeric:'tabular-nums',
                    color: Number(f.descuadre_hist_clp) > 1000000 ? BV.rojo : BV.ink}}>
                    {Number(f.descuadre_hist_clp) ? fmtCLP(f.descuadre_hist_clp) : '—'}</td>
                  <td style={{...tdS, fontSize:11.5}}>
                    {f.dias_observada > 0
                      ? <span style={{color:BV.rojo, fontWeight:600}}>
                          {(f.puntos_observados || []).join(', ')} · {f.dias_observada}d</span>
                      : <span style={{color:BV.slate}}>sin observaciones</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div style={{padding:'8px 12px', fontSize:11, color:BV.slate, borderTop:`1px solid ${BV.lineSoft}`}}>
          Riesgo ≥ 60 en rojo. «Nunca» en días sin contar significa que esa categoría no aparece en
          ningún inventario cerrado de la bodega. El descuadre acumulado suma las diferencias absolutas
          valorizadas de todos sus conteos históricos.
        </div>
      </div>
    </>
  )
}
