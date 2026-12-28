// ============================================================
// OUTLET LOGÍSTICA — PickingView.jsx
// Módulo Picking & Entrega (retail). Extraído del monolito
// LogisticaApp.jsx (líneas ~23000-24151) en Fase 0 del refactor.
// ============================================================
import React, { useState, useEffect, useRef } from 'react'
import { supabase } from '../supabase'
import { css, Bt, BRAND_ORANGE, subInicial, useNavMenu } from './ui_compartida.jsx'
import { LOGO_B64 } from './logo_b64.js'
import { verificarBloqueoInventario } from './invBloqueo.js'

// ═══════════════════════════════════════════════════════════════════════════
// PICKING & ENTREGA v4 — Estándar WMS profesional
//  · Bandejas: ⚡ Entrega inmediata / 📅 Programada (fecha + retiro/despacho)
//  · Scan-to-pick: validación por escaneo o tipeo de SKU (pistola USB o manual)
//  · Steppers ± por línea para conteos parciales
//  · Comprobante de entrega en DOS COPIAS (interna + cliente) con declaración
//    de conformidad — se firma FISICAMENTE sobre el impreso (sin firma digital)
//  · Tab Respaldos: carga de documentos firmados para conciliación documental
// ═══════════════════════════════════════════════════════════════════════════
const PUEDE_PICKING = ['admin','jefe_bodega','coordinador','jefe_sucursal','coordinador_suc']
const SKU_RETIRO_PROG='78693262654391'
const ES_RETIRO_PROG=(it)=>String(it?.sku||'').trim()===SKU_RETIRO_PROG
  ||/retiro\s*(programad|diferid|posterior)/i.test(it?.producto||'')
// Líneas de SERVICIO (despacho/flete/retiro programado): no se pickean, no cuentan unidades
const ES_FLETE = (it)=>/despacho|flete|env[ií]o/i.test(it.producto||'')||/despacho|flete/i.test(it.sku||'')
  ||ES_RETIRO_PROG(it)
// ── Entrega por zonas (Sucursal Maipú): bodega-primera vs segunda/descontinuados ──
const ES_SEGUNDA_TIPO  = t =>/(^|[^A-ZÁÉÍÓÚ0-9])(2DA|SEGUNDA)([^A-ZÁÉÍÓÚ0-9]|$)/i.test(t||'')
// SKUs marcados a mano en log_sku_segunda (productos que ni por tipo ni por
// nombre se delatan: modelos de 1ª que salieron de línea). Se carga al montar;
// agregar uno nuevo es un INSERT, NO requiere deploy.
const SKUS_SEGUNDA = new Map()   // sku → 'descontinuado' | 'segunda'
const MOTIVO_SKU = it => SKUS_SEGUNDA.get(String(it?.sku||'').trim()) || null
const ES_DESCONTINUADO = it=>/(^|[^A-ZÁÉÍÓÚ0-9])DESCONTINUAD[OA]S?([^A-ZÁÉÍÓÚ0-9]|$)/i.test(it?.producto||'')
  ||MOTIVO_SKU(it)==='descontinuado'
const zonaItem = it => (ES_SEGUNDA_TIPO(it?.tipo_producto)||ES_DESCONTINUADO(it)||MOTIVO_SKU(it)) ? 'segunda' : 'bodega'
const ZONA_L = {bodega:'🏬 ZONA BODEGA · PRIMERA', segunda:'⚠ ZONA SEGUNDA / DESCONTINUADOS'}
const ZONA_C = {bodega:'#175CD3', segunda:'#B25E09'}
// ¿El ítem ya salió en un acto anterior de la entrega por zonas? Lo entregado no se
// vuelve a entregar ni a timbrar aunque el producto cambie de zona entre actos
// (06-dic-2026: las KALA pasaron de segunda a primera con el pedido web #2399 a medio
// entregar). Match por SKU + nombre: la orden agrupa por variante, una línea por SKU.
const enActoPrevio = (it, actos)=>(actos||[]).some(a=>(a?.items||[]).some(x=>
  String(x?.sku??'').trim()===String(it?.sku??'').trim() && String(x?.producto??'')===String(it?.producto??'')))
const EST_PICK = {
  pendiente:  {l:'EN COLA',   c:'#B25E09'},
  asignada:   {l:'ASIGNADA',  c:'#175CD3'},
  en_picking: {l:'PICKING',   c:'#6941C6'},
  lista:      {l:'LISTA',     c:'#1E7A44'},
  despachada: {l:'EN RUTA',   c:'#7F56D9'},
  entregada:  {l:'ENTREGADA', c:'#767A83'},
  anulada:    {l:'ANULADA',   c:'#B42318'},
  desistida:  {l:'DESISTIDA', c:'#E0457B'},
}
// Motivos predefinidos de desistimiento del cliente
const MOTIVOS_DESIST = [
  {k:'cambio_producto', l:'Cliente se arrepintió — cambió de producto', e:'🔄'},
  {k:'anular_compra',   l:'Cliente se arrepintió — desea anular la compra', e:'🚫'},
]


// Nombre del tipo de documento BSALE (boleta | factura | cotizacion)
const DOC_L = (t)=> t==='factura'?'Factura':t==='cotizacion'?'Cotización':'Boleta'
const DOC_S = (t)=> t==='factura'?'FAC':t==='cotizacion'?'COT':'BOL'

// ── Retiro del transportista (hito 1) · 11-12-2026, solicitud de Christian Reyes ──
// En bodega el transportista externo firma la guía con que sale a ruta, o la hoja
// de picking, o el comprobante de retiro que imprime el ERP: cualquiera vale.
const RETIRO_TIPOS = [
  {k:'comprobante_erp',    l:'Comprobante de retiro del ERP firmado'},
  {k:'guia_transportista', l:'Guía de despacho firmada por el transportista'},
  {k:'hoja_picking',       l:'Hoja de picking firmada'},
]
const RETIRO_TIPO_L = (k)=> (RETIRO_TIPOS.find(t=>t.k===k)||{}).l || 'Comprobante de retiro'
const RETIRA_CLI = '__cliente__'          // opción del selector de transporte: retira el cliente con la guía
// Fechas en hora local (Chile) como YYYY-MM-DD
const fechaLocal = (d=new Date())=>{
  const x = d instanceof Date ? d : new Date(d)
  return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`
}
// Fecha real de recepción (según la guía firmada) → timestamp. Hoy = ahora; otro día = 12:00 de ese día.
// Así un despacho entregado en septiembre y cerrado hoy no queda "entregado hoy" (OTIF y tiempos).
const tsRecepcion = (f)=> (!f || f===fechaLocal()) ? new Date().toISOString() : new Date(f+'T12:00:00').toISOString()
const diasDesde = (ts)=> ts ? Math.floor((Date.now()-new Date(ts).getTime())/86400000) : null

// Formato de pesos chilenos (para valores de despacho y recaudación)
const fmtCLP = (n)=> n==null||n===''||isNaN(Number(n)) ? '—'
  : '$'+Number(n).toLocaleString('es-CL',{maximumFractionDigits:0})

// ── Buscador de cola: normaliza para que el texto calce igual escriba como escriba ──
// Quita acentos, mayúsculas, puntos, guiones, espacios y el # del folio. Así
// "12.345.678-9" = "123456789", "#0084" = "84" y "Muñoz" = "munoz".
const normBusq = (s)=> String(s??'')
  .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  .toLowerCase().replace(/[.\-\s#/]/g,'')
const sinCeros = (s)=> s.replace(/^0+(?=\d)/,'')

// ── PDF: resolver autoTable de forma tolerante ────────────────────────────
// jspdf-autotable 3.8.x expone la funcion en .default.default segun el bundler
// (no en .default). Se resuelve en runtime y se cae al metodo del prototipo.
async function cargarPdf() {
  const {jsPDF} = await import('jspdf')
  const mod = await import('jspdf-autotable')
  const fn = typeof mod.default === 'function' ? mod.default
           : typeof mod.default?.default === 'function' ? mod.default.default
           : typeof mod.autoTable === 'function' ? mod.autoTable : null
  const autoTable = (doc, opts)=>{
    if(fn) return fn(doc, opts)
    if(typeof doc.autoTable === 'function') return doc.autoTable(opts)
    throw new Error('jspdf-autotable no disponible')
  }
  return {jsPDF, autoTable}
}

const PICK_TABS = ['cola','respaldos','reporte','rendiciones','pantalla']  // subpantallas navegables desde el menú superior

function PickingView({cu, sucs, nav, onSub, embebido=false}) {
  const esCD = ['admin','jefe_bodega','coordinador'].includes(cu?.rol)
  // ── CANDADO DE SUCURSAL: la ubicación declarada al entrar al WMS
  //    (contexto_activo_sesion, pantalla "¿Desde dónde estás trabajando hoy?")
  //    define QUÉ cola ve el usuario. Solo admin/jefe_bodega/coordinador
  //    conservan el selector completo (monitoreo multi-tienda).
  //    La bodega auxiliar de LA opera la cola de su sucursal madre.
  const CTX_PICK = c => c==='la_bodega' ? 'la' : c
  const sucContexto = CTX_PICK(cu?.contexto_activo_sesion || cu?.sucursal_codigo || '') || null
  const sucPropia = !esCD ? sucContexto : null
  const [tabVista, setTabVista] = useState(()=>subInicial(nav,PICK_TABS,'cola'))      // cola | respaldos | reporte | rendiciones | pantalla
  useNavMenu(nav, s=>{ if(PICK_TABS.includes(s)) setTabVista(s) }, tabVista, onSub, PICK_TABS)
  const [pantallaFull,setPantallaFull]=useState(false)   // pantalla cliente en modo TV
  const [colaFull,setColaFull]=useState(false)           // tablero operativo bodega en modo TV
  const [colaMax,setColaMax]=useState(false)             // espacio de trabajo (lista+detalle) ampliado a toda la pantalla
  useEffect(()=>{                                         // ESC sale de cualquier modo TV
    if(!colaFull&&!pantallaFull&&!colaMax) return
    const h=e=>{ if(e.key==='Escape'){ setColaFull(false); setPantallaFull(false); setColaMax(false) } }
    window.addEventListener('keydown',h)
    return ()=>window.removeEventListener('keydown',h)
  },[colaFull,pantallaFull,colaMax])
  const [pantallaSon,setPantallaSon]=useState(true)      // aviso sonoro al quedar listo
  const [bandeja,  setBandeja]  = useState('inmediata') // inmediata | programada
  const [filSeg,   setFilSeg]   = useState('todos')     // todos | si | no — filtro 2ª selección
  const [colaTxt,  setColaTxt]  = useState('')          // buscador de la cola: folio · cliente · RUT · guía · dirección
  const [sucSel,   setSucSel]   = useState(sucPropia || 'todas')
  useEffect(()=>{ if(sucPropia && sucSel!==sucPropia) setSucSel(sucPropia) },[sucPropia,sucSel])
  const [ordenes,  setOrdenes]  = useState([])
  const [selId,    setSelId]    = useState(null)
  const [items,    setItems]    = useState([])
  const [itemsLoad,setItemsLoad]= useState(false)
  const [loading,  setLoading]  = useState(true)
  const [msg,      setMsg]      = useState('')
  const [reloj,    setReloj]    = useState(Date.now())
  const [choferes, setChoferes] = useState([])           // log_choferes activos
  const [choferSel,setChoferSel]= useState('')           // chofer que entrega el despacho
  const [guiaNum,  setGuiaNum]  = useState('')           // N° guia de despacho BSALE
  const [guiaFile, setGuiaFile] = useState(null)         // archivo guia firmada (cierre)
  const [retiroFile,setRetiroFile]=useState(null)        // comprobante de retiro firmado por el transportista externo
  const [retiroTipo,setRetiroTipo]=useState('comprobante_erp') // qué documento firmó el transportista (RETIRO_TIPOS)
  const [fechaRecep,setFechaRecep]=useState('')          // fecha real de recepción según la guía ('' = hoy)
  const [cliRetira,setCliRetira]=useState(false)         // salida: el cliente retira con la guía (sin chofer)
  const [guiaPrep,setGuiaPrep]=useState('')              // modo guía: quién preparó el pedido (id trabajador)
  const [guiaChk,setGuiaChk]=useState(null)              // modo guía: cuadre guía BSALE vs venta
  const [guiaManual,setGuiaManual]=useState(false)       // modo guía: confirmación manual si no se pudo cuadrar
  const [guiaNormal,setGuiaNormal]=useState(false)       // modo guía: usar el flujo ítem por ítem en esta orden
  const [colaRango,setColaRango]=useState('todo')        // filtro de fecha de las bandejas: todo | hoy | 7d | 30d | rango
  const [colaD1,setColaD1]=useState(''); const [colaD2,setColaD2]=useState('')
  const [respModal,setRespModal]=useState(null)          // Respaldos: {modo:'cierre'|'retiro', orden, file, receptor, rut, fecha, tipo}
  const [rendPend, setRendPend] = useState([])           // despachos por_pagar entregados sin rendir
  const [rendHist, setRendHist] = useState([])           // rendiciones registradas
  const [rendLoad, setRendLoad] = useState(false)
  const [rendModal,setRendModal]= useState(null)         // {choferNombre, ordenes, sel:Set, montoRecibido, obs}
  const [trabs,    setTrabs]    = useState([])
  const [pickerSel, setPickerSel]= useState(null)      // {orden, reasignar} → modal seleccion pickeador
  const [desistirSel, setDesistirSel]= useState(null)   // orden en proceso de desistimiento
  const [desistDetalle, setDesistDetalle]= useState('')
  const [ncParcial, setNcParcial]     = useState('')     // NC obligatoria en entrega parcial
  const [reversarSel, setReversarSel] = useState(null)   // orden entregada en proceso de reversa
  const [reversaNC, setReversaNC]     = useState('')
  const [reversaDetalle, setReversaDetalle]= useState('')
  const [rechazoEdit,setRechazoEdit]=useState(null)     // null=cerrado | ''=escribiendo motivo de rechazo
  const [receptor, setReceptor] = useState('')
  const [receptorRut,setReceptorRut]=useState('')
  const [motivoEdit,setMotivoEdit]=useState(null)
  const [progEdit, setProgEdit] = useState(null)        // {ordenId, fecha, modalidad}
  const [scan,     setScan]     = useState('')
  const [scanFlash,setScanFlash]= useState(null)        // {itemId, ok}
  const scanRef = useRef(null)
  const [genPdf,   setGenPdf]   = useState(false)
  const [busy,     setBusy]     = useState(false)
  const [subiendoResp,setSubiendoResp]=useState(null)
  const [respRango, setRespRango]=useState('7d')         // hoy | 7d | 30d | rango
  const [respD1,setRespD1]=useState(''); const [respD2,setRespD2]=useState('')
  const [respData, setRespData]=useState(null)            // filas del reporte de respaldos
  const [respLoading,setRespLoading]=useState(false)
  const [respTxt,  setRespTxt]  =useState('')             // filtro texto libre
  const [respEstado,setRespEstado]=useState('todos')      // todos | pendientes | con | exentos
  const [respSort, setRespSort]=useState({col:'entregada_at',dir:'desc'})
  const [isMobile, setIsMobile]=useState(()=>typeof window!=='undefined'&&window.innerWidth<=768)
  const [repRango, setRepRango] = useState('hoy')
  const [repD1,setRepD1]=useState(''); const [repD2,setRepD2]=useState('')
  const [repData,  setRepData]  = useState(null)
  const [repLoading,setRepLoading]=useState(false)

  const sucsTienda = (sucs||[]).filter(s=>!s.es_centro_distribucion && s.bsale_office_id)
  const sel = ordenes.find(o=>o.id===selId) || null

  // ── Carga + realtime ──────────────────────────────────────────────────────
  // Filtro ÚNICO de la cola: lo usan la carga completa y el refresco por ids.
  const consultaCola = () => {
    const desde = new Date(Date.now()-72*3600*1000).toISOString()
    let q = supabase.from('log_picking_ordenes').select('*')
      .eq('archivada', false)   // limpieza 03-08-2026: lo histórico no aparece en pantalla
      .or(`estado.in.(pendiente,asignada,en_picking,lista,despachada),and(estado.in.(entregada,anulada,desistida),recibida_at.gte.${desde})`)
    if(sucSel!=='todas') q = q.eq('sucursal_codigo', sucSel)
    return q
  }
  // vigente(): false si la pantalla cambió de sucursal mientras se cargaba → la respuesta se descarta
  const cargar = async (vigente) => {
    const sigue = ()=> typeof vigente!=='function' || vigente()
    try{
      const {data,error} = await consultaCola()
        .order('urgente',{ascending:false}).order('recibida_at',{ascending:true})
      if(error) throw error
      if(!sigue()) return
      setOrdenes(data||[])
    }catch(e){ console.error('[picking]',e); if(sigue()) setMsg('⚠️ '+e.message) }
    if(sigue()) setLoading(false)
  }
  // Mismo orden que la carga completa: urgente DESC (en Postgres los nulos van primero) y recibida_at ASC
  const ordenCola = (a,b)=>{
    const u = o=> o.urgente==null ? 0 : (o.urgente ? 1 : 2)
    const t = o=> o.recibida_at ? new Date(o.recibida_at).getTime() : Infinity
    const ta=t(a), tb=t(b)
    return (u(a)-u(b)) || (ta===tb ? 0 : (ta<tb ? -1 : 1))
  }
  // 05-nov-2026 · Refresco incremental: pide SOLO las órdenes que cambiaron, con el
  // mismo filtro de la cola. Las que vuelven se actualizan; las que ya no cumplen
  // el filtro (entregada hace +72 h, archivada, otra sucursal) salen de la lista.
  const refrescarOrdenes = async (ids, vigente)=>{
    const {data,error} = await consultaCola().in('id', ids)
    if(error) throw error                                // quien llama cae a recarga completa
    if(typeof vigente==='function' && !vigente()) return
    const cambiadas = new Set(ids.map(String))
    setOrdenes(prev=>[...prev.filter(o=>!cambiadas.has(String(o.id))), ...(data||[])].sort(ordenCola))
  }
  // ── Ítems de la orden seleccionada (fix 25-09-2026 · casos 57560 y 57417) ──
  // Con la base lenta, la respuesta de una orden anterior podía llegar DESPUÉS
  // de cambiar de orden y pisar la lista: la cabecera decía 57560 y los
  // productos eran los de la 21633. Cada pedido de ítems se marca con su orden;
  // una respuesta que no corresponde a la orden vigente se descarta.
  const itemsReqRef = useRef(null)
  const cargarItems = async (ordenId)=>{
    itemsReqRef.current = ordenId
    setItemsLoad(true)
    const {data, error} = await supabase.from('log_picking_items').select('*').eq('orden_id',ordenId).order('producto')
    if(itemsReqRef.current !== ordenId) return          // respuesta tardía de otra orden: se descarta
    if(error){ setItemsLoad(false); flash('⚠️ No se pudieron cargar los productos: '+error.message); return }
    setItems(data||[]); setItemsLoad(false)
  }
  // Candado: antes de ESCRIBIR o IMPRIMIR, la lista en pantalla debe ser de la
  // orden seleccionada, ya cargada y sin productos de otra orden.
  const itemsSonDeSel = ()=>{
    if(!sel) return false
    if(itemsLoad){ flash('⏳ Cargando los productos de esta orden — espera un segundo'); return false }
    const ajenos = items.some(i=>i.orden_id!==sel.id)
    const vacia  = items.length===0 && Number(sel.total_items||0)>0
    if(ajenos || vacia){
      flash(ajenos ? '⚠️ Los productos en pantalla no eran de esta orden — recargando'
                   : '⚠️ No se cargaron los productos de esta orden — recargando')
      cargarItems(sel.id)
      return false
    }
    return true
  }
  // Una escritura de ítems fallida NO puede cerrar la orden (en el caso 57560
  // fallaron 7 escrituras con error 520 y la orden se cerró igual).
  const verificarEscrituras = (rs)=>{
    const fallas = (rs||[]).filter(r=>r && r.error)
    if(fallas.length) throw new Error(`No se pudo registrar la entrega de ${fallas.length} producto(s) (${(fallas[0].error&&fallas[0].error.message)||'error de conexión'}). La orden NO se cerró: reintenta en unos segundos`)
  }
  // Catálogo de SKUs marcados como segunda/descontinuado (una vez, al montar)
  const [skusSegVer,setSkusSegVer]=useState(0)
  useEffect(()=>{ (async()=>{
    const {data,error}=await supabase.from('log_sku_segunda').select('sku,motivo').eq('activo',true)
    if(error) return                                   // tabla aún sin crear → reglas por tipo/nombre siguen operando
    SKUS_SEGUNDA.clear()
    ;(data||[]).forEach(r=>SKUS_SEGUNDA.set(String(r.sku||'').trim(), r.motivo||'segunda'))
    setSkusSegVer(v=>v+1)                              // fuerza re-render con el catálogo ya cargado
  })() },[])
  useEffect(()=>{ setLoading(true); setSelId(null) },[sucSel])   // la carga inicial va en la cola del efecto siguiente
  useEffect(()=>{
    // 05-nov-2026 · Saturación de la base (aviso Disk IO de Supabase): antes, CADA
    // fila que cambiaba recargaba la cola completa (~2.600 órdenes) en cada pantalla
    // abierta → 19 mil recargas en 45 h y cientos de timeouts al día.
    // Ahora los ids que cambian se juntan (0,8 s de calma, máx. 3 s desde el primero)
    // y se piden solo esas órdenes. Recarga completa: al entrar, si llega un evento
    // sin id o un lote de +40, si falla la consulta, al reconectar el realtime,
    // cada 5 min con la pantalla visible y al volver a la pestaña tras +2 min.
    // Las consultas van de a una y en orden, para que una respuesta vieja no pise a una nueva.
    let vivo=true, tmr=null, primero=0, ids=new Set(), todo=false, yaSuscrito=false, ultimaCompleta=0
    const vigente=()=>vivo
    let cola=Promise.resolve()
    const encolar=fn=>{ cola=cola.then(()=>vivo?fn():null).catch(e=>{ console.warn('[picking] refresco',e); return vivo?completa():null }) }
    const completa=()=>{ ultimaCompleta=Date.now(); return cargar(vigente) }
    const ejecutar=()=>{
      tmr=null
      const lote=[...ids], full=todo||lote.length>40
      ids=new Set(); todo=false
      encolar(()=> full ? completa() : refrescarOrdenes(lote, vigente))
    }
    const programar=p=>{
      const id=p?.new?.id ?? p?.old?.id
      if(id==null) todo=true; else ids.add(id)
      const ahora=Date.now()
      if(!tmr) primero=ahora
      clearTimeout(tmr)
      tmr=setTimeout(ejecutar, Math.max(0, Math.min(800, 3000-(ahora-primero))))
    }
    encolar(completa)                                      // carga inicial
    const ch = supabase.channel('picking_cola')
      .on('postgres_changes',{event:'*',schema:'public',table:'log_picking_ordenes'},programar)
      .subscribe(st=>{ if(st!=='SUBSCRIBED') return; if(yaSuscrito) encolar(completa); yaSuscrito=true })
    const tRes = setInterval(()=>{ if(!document.hidden) encolar(completa) }, 5*60000)
    const alVolver=()=>{ if(!document.hidden && Date.now()-ultimaCompleta>2*60000) encolar(completa) }
    document.addEventListener('visibilitychange', alVolver)
    const t = setInterval(()=>setReloj(Date.now()), 15000)
    return ()=>{ vivo=false; clearTimeout(tmr); supabase.removeChannel(ch); clearInterval(t); clearInterval(tRes); document.removeEventListener('visibilitychange', alVolver) }
  },[sucSel])
  useEffect(()=>{
    supabase.from('log_trabajadores')
      .select('id,nombre,apellido,sucursal_codigo,sucursales_adicionales,rol_operativo,activo')
      .eq('activo',true).order('nombre').then(({data})=>setTrabs(data||[]))
    supabase.from('log_choferes')
      .select('id,nombre,apellido,patente,empresa_transporte,es_externo,activo,sucursales')
      .eq('activo',true).order('nombre').then(({data})=>setChoferes(data||[]))
  },[])
  useEffect(()=>{
    const f = ()=>setIsMobile(window.innerWidth<=768)
    window.addEventListener('resize', f)
    return ()=>window.removeEventListener('resize', f)
  },[])
  useEffect(()=>{
    setItems([])                                   // nunca mostrar productos de la orden anterior
    if(selId){ cargarItems(selId) }
    else { itemsReqRef.current = null; setItemsLoad(false) }
  },[selId])
  useEffect(()=>{
    const o = ordenes.find(x=>x.id===selId)
    // Precarga lo que pertenece a ESTA orden
    setChoferSel(o?.chofer_id||'')
    setGuiaNum(o?.guia_numero||'')
    setGuiaFile(null)
    // Limpia todo lo escrito a mano: no debe arrastrarse entre órdenes
    // Firma: precarga el nombre/RUT del cliente de la boleta para no escribirlo
    // de nuevo; editable si retira una persona distinta al comprador.
    // En despachos se precarga el receptor que trae la guía de BSALE (shipping)
    setReceptor(o?.receptor_nombre||(o?.modalidad_entrega==='despacho'?o?.despacho_receptor:'')||o?.cliente_nombre||'')
    setReceptorRut(o?.receptor_rut||o?.cliente_rut||'')
    setMotivoEdit(null)
    setRechazoEdit(null)
    // Despacho con transporte externo / modo guía: nada se arrastra entre órdenes
    const enGuia = (sucs||[]).find(s=>s.codigo===o?.sucursal_codigo)?.picking_modo==='guia'
    setRetiroFile(null)
    setRetiroTipo(enGuia?'guia_transportista':'comprobante_erp')
    setFechaRecep('')
    setCliRetira(false)
    setGuiaPrep(o?.pickeador_id||'')
    setGuiaChk(null)
    setGuiaManual(false)
    setGuiaNormal(false)
  },[selId])   // ordenes intencionalmente fuera de deps: solo precarga al cambiar de orden

  // Campanilla al quedar un pedido LISTO (solo en la pantalla de cliente)
  const listasRef = useRef(null)
  useEffect(()=>{
    const idsListas = ordenes.filter(o=>o.estado==='lista'&&o.modalidad_entrega!=='despacho').map(o=>o.id)
    const prev = listasRef.current
    listasRef.current = idsListas
    if(prev===null) return                       // primera carga: no suena
    if(tabVista!=='pantalla'||!pantallaSon) return
    if(!idsListas.some(id=>!prev.includes(id))) return
    try{
      const AC = window.AudioContext||window.webkitAudioContext
      if(!AC) return
      const ac = new AC()
      ;[[880,0],[1174,0.16]].forEach(([f,t])=>{
        const o=ac.createOscillator(), g=ac.createGain()
        o.type='sine'; o.frequency.value=f
        g.gain.setValueAtTime(0.0001, ac.currentTime+t)
        g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime+t+0.03)
        g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime+t+0.42)
        o.connect(g); g.connect(ac.destination)
        o.start(ac.currentTime+t); o.stop(ac.currentTime+t+0.45)
      })
      setTimeout(()=>{try{ac.close()}catch(e){}}, 1200)
    }catch(e){}
  },[ordenes,tabVista,pantallaSon])

  // ── Helpers ───────────────────────────────────────────────────────────────
  const minsDesde = (ts)=> ts ? Math.floor((reloj - new Date(ts).getTime())/60000) : null
  const fmtMin = (m)=> m==null?'—': m<1?'<1m': m<60?`${m}m`: `${Math.floor(m/60)}h${m%60}m`
  const semaforo = (m)=> m==null?'#767A83': m<5?'#1E7A44': m<10?'#B25E09':'#B42318'
  const nomSuc = (c)=> (sucs||[]).find(s=>s.codigo===c)?.nombre || c
  const hoyISO = ()=> new Date().toISOString().slice(0,10)
  const trabsDeSuc = (suc)=> trabs.filter(t=>{
    if(t.sucursal_codigo===suc) return true
    const ad=t.sucursales_adicionales
    if(Array.isArray(ad)) return ad.includes(suc)
    if(typeof ad==='string') return ad.split(',').map(x=>x.trim()).includes(suc)
    return false
  })
  // Modo de picking de despachos de la sucursal (log_sucursales.picking_modo):
  // 'estandar' = ítem por ítem en el ERP · 'guia' = sale en un paso con la guía BSALE
  const modoSuc = (c)=> (sucs||[]).find(s=>s.codigo===c)?.picking_modo || 'estandar'
  // Choferes que operan en la sucursal (log_choferes.sucursales vacío = todas)
  const choferesDe = (suc)=> choferes.filter(c=>!Array.isArray(c.sucursales)||c.sucursales.length===0||c.sucursales.includes(suc))
  const etapaCerrar = async (orden)=>{
    try{
      const {data} = await supabase.from('log_modulo_etapa_trabajadores')
        .select('id').eq('modulo','picking').eq('referencia_id',orden.id).is('hora_fin',null).limit(5)
      for(const e of (data||[])) await supabase.from('log_modulo_etapa_trabajadores')
        .update({hora_fin:new Date().toISOString()}).eq('id',e.id)
    }catch(e){}
  }
  const flash = (t)=>{ setMsg(t); setTimeout(()=>setMsg(m=>m===t?'':m), 4500) }

  // ── Triage de bandeja: programar / volver a inmediata / modalidad ─────────
  const guardarProgramacion = async ()=>{
    if(!progEdit?.fecha){ flash('⚠️ Indica la fecha tentativa de entrega'); return }
    const {error} = await supabase.from('log_picking_ordenes').update({
      tipo_entrega:'programada', fecha_programada:progEdit.fecha,
      modalidad_entrega:progEdit.modalidad||'retiro',
    }).eq('id',progEdit.ordenId)
    if(error){ flash('⚠️ '+error.message); return }
    flash('📅 Orden movida a Programadas'); setProgEdit(null)
  }
  const volverInmediata = async (o)=>{
    await supabase.from('log_picking_ordenes').update({
      tipo_entrega:'inmediata', fecha_programada:null,
    }).eq('id',o.id)
    flash('⚡ Orden movida a Entrega inmediata')
  }
  const setModalidad = async (o, m)=>{
    await supabase.from('log_picking_ordenes').update({modalidad_entrega:m}).eq('id',o.id)
  }

  // ── Acciones de flujo ─────────────────────────────────────────────────────
  // TOMAR ya no exige elegir pickeador: la orden pasa a 'asignada' y se puede
  // imprimir la hoja de inmediato. QUIÉN hizo el picking se registra al CERRAR
  // (marcarLista), que es cuando el dato es cierto y verificable.
  const tomar = async (orden)=>{
    setBusy(true)
    // Con un inventario GENERAL en conteo en la bodega no parte el picking.
    // Un cíclico no lo frena: lo que se entrega ya está vendido y la tienda sigue abierta.
    const bloqueo = await verificarBloqueoInventario(orden.sucursal_codigo)
    if(bloqueo.bloqueado){ setBusy(false); flash(bloqueo.motivo.replace(/\n+/g,' ')); return }
    const {error,data} = await supabase.from('log_picking_ordenes').update({
      estado:'asignada', asignada_por:cu?.nombre||'', asignada_at:new Date().toISOString(),
    }).eq('id',orden.id).eq('estado','pendiente').select('id')
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    if(!data?.length){ flash('⚠️ Otro usuario tomó esta orden primero'); return }
    setOrdenes(prev=>prev.map(o=>o.id===orden.id?{...o,estado:'asignada'}:o))
    setSelId(orden.id)
    flash(`🏃 #${orden.folio} tomada — imprime la hoja y a pickear`)
    setTimeout(()=>scanRef.current?.focus(), 300)
  }
  // Asignar/cambiar pickeador sigue disponible como acción explícita (opcional
  // antes de cerrar, obligatoria al cerrar).
  const asignar   = (orden)=> setPickerSel({orden, reasignar:false, alCerrar:false})
  const reasignar = (orden)=> setPickerSel({orden, reasignar:true,  alCerrar:false})

  const asignarPicker = async (t)=>{
    // ── Fase 2 del cierre MIXTO: responsable de ZONA SEGUNDA (el de bodega ya quedó) ──
    if(pickerSel?.mixtaFase==='segunda'){
      const {orden, p1} = pickerSel
      const nom2 = `${t.nombre} ${t.apellido||''}`.trim()
      const combo = `${p1.nombre} + ${nom2}`
      setBusy(true)
      const {error} = await supabase.from('log_picking_ordenes').update({
        pickeador_id:p1.id, pickeador_nombre:combo,
      }).eq('id',orden.id)
      setBusy(false)
      if(error){ flash('⚠️ '+error.message); return }
      setOrdenes(prev=>prev.map(o=>o.id===orden.id?{...o,pickeador_id:p1.id,pickeador_nombre:combo}:o))
      // Etapa del pickeador de ZONA SEGUNDA (rendimiento acredita a ambos)
      supabase.from('log_modulo_etapa_trabajadores').insert({
        modulo:'picking', referencia_id:orden.id, referencia_folio:orden.folio,
        sucursal_codigo:orden.sucursal_codigo, etapa:'picking',
        trabajador_id:t.id, nombre_trabajador:nom2, rol_etapa:t.rol_operativo||'',
        hora_inicio:orden.inicio_picking_at||orden.asignada_at||new Date().toISOString(),
        asignado_por_nombre:cu?.nombre||'Sistema', asignado_por_rol:cu?.rol||'',
      }).then(()=>{},()=>{})
      setPickerSel(null)
      flash(`👥 Picking mixto — bodega: ${p1.nombre} · segunda: ${nom2}`)
      await cerrarOrden({...orden, pickeador_id:p1.id, pickeador_nombre:combo})
      return
    }
    const {orden, reasignar:esReasig, alCerrar} = pickerSel
    setBusy(true)
    const nom = `${t.nombre} ${t.apellido||''}`.trim()
    const {error,data} = await supabase.from('log_picking_ordenes').update({
      pickeador_id:t.id, pickeador_nombre:nom,
      asignada_por:cu?.nombre||'', asignada_at:new Date().toISOString(),
    }).eq('id',orden.id).select('id')
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    if(!data?.length){ flash('⚠️ No se pudo registrar el pickeador'); return }
    // Optimista: reflejar el pickeador en la UI al instante
    setOrdenes(prev=>prev.map(o=>o.id===orden.id?{...o,
      pickeador_id:t.id, pickeador_nombre:nom}:o))
    if(esReasig) await etapaCerrar(orden)   // cierra la etapa del pickeador anterior
    supabase.from('log_modulo_etapa_trabajadores').insert({
      modulo:'picking', referencia_id:orden.id, referencia_folio:orden.folio,
      sucursal_codigo:orden.sucursal_codigo, etapa:'picking',
      trabajador_id:t.id, nombre_trabajador:nom, rol_etapa:t.rol_operativo||'',
      hora_inicio:new Date().toISOString(),
      asignado_por_nombre:cu?.nombre||'Sistema', asignado_por_rol:cu?.rol||'',
    }).then(()=>{},()=>{})
    setPickerSel(null)
    setSelId(orden.id)
    if(alCerrar){
      if(pickerSel.mixtaFase==='bodega'){
        // Orden MIXTA: registrado ZONA BODEGA → sigue el responsable de ZONA SEGUNDA
        flash(`👤 ZONA BODEGA: ${nom}`)
        setPickerSel({orden:{...orden,pickeador_id:t.id,pickeador_nombre:nom},
          reasignar:false, alCerrar:true, mixtaFase:'segunda', p1:{id:t.id,nombre:nom}})
        return
      }
      // venía del cierre: registrado el pickeador, se cierra la orden
      flash(`👤 Picking de #${orden.folio} registrado a ${nom}`)
      await cerrarOrden({...orden, pickeador_id:t.id, pickeador_nombre:nom})
      return
    }
    flash(esReasig?`🔄 Reasignada a ${nom}`:`👤 Pickeador: ${nom}`)
    setTimeout(()=>scanRef.current?.focus(), 300)
  }

  const validarItem = async (it, cantidad, motivo=null)=>{
    if(sel && it && it.orden_id && it.orden_id!==sel.id){ flash('⚠️ Ese producto no es de esta orden — recargando'); cargarItems(sel.id); return }
    const cant = Math.max(0, Math.min(Number(cantidad), Number(it.cantidad)))
    // Optimista: la UI cambia al instante; la persistencia corre en background
    setItems(prev=>prev.map(x=>x.id===it.id?{...x,
      cantidad_confirmada:cant, motivo_no_entrega:motivo,
      confirmado_at:cant>0?new Date().toISOString():null,
      confirmado_por:cant>0?(cu?.nombre||''):null}:x))
    if(sel && !sel.inicio_picking_at){
      supabase.from('log_picking_ordenes').update({
        estado:'en_picking', inicio_picking_at:new Date().toISOString(),
      }).eq('id',sel.id).is('inicio_picking_at',null).then(()=>{},()=>{})
    }
    const {error} = await supabase.from('log_picking_items').update({
      cantidad_confirmada:cant,
      confirmado_at:cant>0?new Date().toISOString():null,
      confirmado_por:cant>0?(cu?.nombre||''):null,
      motivo_no_entrega:motivo,
    }).eq('id',it.id)
    if(error){ flash('⚠️ '+error.message); cargarItems(sel.id); return }
  }
  const validarTodo = async ()=>{
    if(!sel) return
    if(!itemsSonDeSel()) return
    setBusy(true)
    const ahora = new Date().toISOString()
    const rsV = await Promise.all(items.filter(i=>Number(i.cantidad_confirmada)<Number(i.cantidad)&&!i.motivo_no_entrega)
      .map(i=>supabase.from('log_picking_items').update({
        cantidad_confirmada:i.cantidad, confirmado_at:ahora, confirmado_por:cu?.nombre||'',
      }).eq('id',i.id)))
    const nFallV = rsV.filter(r=>r && r.error).length
    if(nFallV){ setBusy(false); flash(`⚠️ ${nFallV} producto(s) no se pudieron validar — reintenta`); cargarItems(sel.id); return }
    if(!sel.inicio_picking_at) await supabase.from('log_picking_ordenes').update({
      estado:'en_picking', inicio_picking_at:ahora}).eq('id',sel.id)
    setBusy(false); cargarItems(sel.id)
  }
  // Scan-to-pick: pistola USB o tipeo del SKU + Enter → suma 1 a esa línea
  const procesarScan = async ()=>{
    const code = scan.trim()
    if(!code) return
    setScan('')
    if(!itemsSonDeSel()) return
    const cand = items.filter(i=>!i.motivo_no_entrega && Number(i.cantidad_confirmada)<Number(i.cantidad)
      && (String(i.sku||'').toLowerCase()===code.toLowerCase()))
    const it = cand[0] || items.find(i=>String(i.sku||'').toLowerCase()===code.toLowerCase())
    if(!it){ setScanFlash({itemId:null,ok:false}); flash(`⚠️ SKU "${code}" no está en esta orden`); return }
    const nuevo = Math.min(Number(it.cantidad_confirmada)+1, Number(it.cantidad))
    setScanFlash({itemId:it.id, ok:true})
    setTimeout(()=>setScanFlash(null), 900)
    await validarItem(it, nuevo, null)
    scanRef.current?.focus()
  }
  // ── Desistimiento del cliente: la orden sale del flujo con motivo ──
  const desistir = async (motivo, detalle)=>{
    if(!desistirSel) return
    setBusy(true)
    const {error} = await supabase.from('log_picking_ordenes').update({
      estado:'desistida', desistida_motivo:motivo, desistida_detalle:(detalle||'').trim()||null,
      desistida_at:new Date().toISOString(), desistida_por:cu?.nombre||'',
    }).eq('id',desistirSel.id)
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    setOrdenes(prev=>prev.map(o=>o.id===desistirSel.id?{...o,estado:'desistida',
      desistida_motivo:motivo, desistida_por:cu?.nombre||''}:o))
    await etapaCerrar(desistirSel)   // cierra la etapa de trabajo si estaba abierta
    flash(`🚫 #${desistirSel.folio} desistida por el cliente`)
    setDesistirSel(null); setDesistDetalle('')
  }
  // ── Desiste de la ENTREGA INMEDIATA (no del pedido): pasa a POR DESPACHAR ──
  // La orden NO muere: se reclasifica a bandeja programada con modalidad despacho,
  // conservando estado y avance de picking. El despacho se coordina después.
  const desistirADespacho = async ()=>{
    if(!desistirSel) return
    setBusy(true)
    const {error} = await supabase.from('log_picking_ordenes').update({
      tipo_entrega:'programada', modalidad_entrega:'despacho', fecha_programada:null,
    }).eq('id',desistirSel.id)
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    setOrdenes(prev=>prev.map(o=>o.id===desistirSel.id?{...o,
      tipo_entrega:'programada', modalidad_entrega:'despacho', fecha_programada:null}:o))
    flash(`🚚 #${desistirSel.folio} pasó a POR DESPACHAR — coordinar el despacho con el cliente`)
    setDesistirSel(null); setDesistDetalle('')
  }
  // ── REVERSA DE ENTREGA: el cliente ya firmó pero no puede llevarse el pedido ──
  // Opción A: agendar despacho — vuelve a LISTA en bandeja POR DESPACHAR (el
  // picking ya está hecho); se limpian los datos de entrega y queda auditoría.
  const reversarADespacho = async ()=>{
    if(!reversarSel) return
    setBusy(true)
    const {error} = await supabase.from('log_picking_ordenes').update({
      estado:'lista', tipo_entrega:'programada', modalidad_entrega:'despacho', fecha_programada:null,
      entregada_at:null, entregado_por:null, entrega_completa:null,
      receptor_nombre:null, receptor_rut:null,
      reversada_at:new Date().toISOString(), reversada_por:cu?.nombre||'',
      reversa_motivo:'agendar_despacho', reversa_detalle:(reversaDetalle||'').trim()||null,
    }).eq('id',reversarSel.id).eq('estado','entregada')
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    setOrdenes(prev=>prev.map(o=>o.id===reversarSel.id?{...o,
      estado:'lista', tipo_entrega:'programada', modalidad_entrega:'despacho', fecha_programada:null,
      entregada_at:null, entregado_por:null, entrega_completa:null,
      receptor_nombre:null, receptor_rut:null,
      reversada_por:cu?.nombre||'', reversa_motivo:'agendar_despacho'}:o))
    flash(`↩️ #${reversarSel.folio} reversada — LISTA en POR DESPACHAR, coordinar datos de despacho`)
    setReversarSel(null); setReversaNC(''); setReversaDetalle('')
  }
  // Opción B: el cliente anula la compra — exige N° de Nota de Crédito del POS.
  const reversarAnular = async ()=>{
    if(!reversarSel) return
    if(!reversaNC.trim()){ flash('⚠️ Registra el N° de la Nota de Crédito para anular'); return }
    setBusy(true)
    const {error} = await supabase.from('log_picking_ordenes').update({
      estado:'anulada',
      motivo_anulacion:`Reversa post-entrega — cliente anula la compra · NC ${reversaNC.trim()}`,
      nc_reversa_numero:reversaNC.trim(),
      reversada_at:new Date().toISOString(), reversada_por:cu?.nombre||'',
      reversa_motivo:'anular_compra', reversa_detalle:(reversaDetalle||'').trim()||null,
    }).eq('id',reversarSel.id).eq('estado','entregada')
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    setOrdenes(prev=>prev.map(o=>o.id===reversarSel.id?{...o,
      estado:'anulada', motivo_anulacion:`Reversa post-entrega — cliente anula la compra · NC ${reversaNC.trim()}`,
      reversada_por:cu?.nombre||'', reversa_motivo:'anular_compra'}:o))
    flash(`⛔ #${reversarSel.folio} anulada por reversa — NC ${reversaNC.trim()}`)
    setReversarSel(null); setReversaNC(''); setReversaDetalle('')
  }

  // Cierre efectivo de la orden (ya validado que hay pickeador registrado)
  const cerrarOrden = async (orden)=>{
    const {error} = await supabase.from('log_picking_ordenes').update({
      estado:'lista', lista_at:new Date().toISOString(),
    }).eq('id',orden.id)
    if(error){ flash('⚠️ '+error.message); return }
    setOrdenes(prev=>prev.map(o=>o.id===orden.id?{...o,estado:'lista'}:o))
    // Registro de trabajo por etapa: si no se abrió al asignar, se abre aquí
    supabase.from('log_modulo_etapa_trabajadores').insert({
      modulo:'picking', referencia_id:orden.id, referencia_folio:orden.folio,
      sucursal_codigo:orden.sucursal_codigo, etapa:'picking',
      trabajador_id:orden.pickeador_id, nombre_trabajador:orden.pickeador_nombre,
      hora_inicio:orden.inicio_picking_at||orden.asignada_at||new Date().toISOString(),
      asignado_por_nombre:cu?.nombre||'Sistema', asignado_por_rol:cu?.rol||'',
    }).then(()=>{},()=>{})
    await etapaCerrar(orden)
    flash(`✅ #${orden.folio} lista para entrega · picking de ${orden.pickeador_nombre}`)
  }

  // Marcar lista: aquí es OBLIGATORIO saber quién hizo el picking.
  const marcarLista = async ()=>{
    if(!itemsSonDeSel()) return
    const sinTocar = items.filter(i=>Number(i.cantidad_confirmada)===0 && !i.motivo_no_entrega)
    if(sinTocar.length){ flash(`⚠️ ${sinTocar.length} producto(s) sin validar ni motivo`); return }
    const mixCierre = sel.sucursal_codigo==='mp' && sel.modalidad_entrega!=='despacho'
      && new Set(items.filter(i=>!ES_FLETE(i)).map(zonaItem)).size>1
    if(!sel?.pickeador_id){
      // Sin pickeador registrado → se pide ahora y el cierre se encadena solo.
      // En orden MIXTA el flujo pide DOS responsables (uno por zona).
      setPickerSel({orden:sel, reasignar:false, alCerrar:true, ...(mixCierre?{mixtaFase:'bodega'}:{})})
      return
    }
    if(mixCierre){
      // Ya hay responsable de ZONA BODEGA (el registrado) → falta el de ZONA SEGUNDA
      setPickerSel({orden:sel, reasignar:false, alCerrar:true, mixtaFase:'segunda',
        p1:{id:sel.pickeador_id, nombre:sel.pickeador_nombre}})
      return
    }
    await cerrarOrden(sel)
  }
  // ── Rechazo de picking: la preparacion tiene un error → vuelve a picking ──
  const rechazarPicking = async ()=>{
    const motivo = (rechazoEdit||'').trim()
    if(!motivo || !sel) return
    setBusy(true)
    const rechazo = {motivo, por:cu?.nombre||'', at:new Date().toISOString(), pickeador:sel.pickeador_nombre||''}
    const rechazos = [ ...(Array.isArray(sel.picking_rechazos)?sel.picking_rechazos:[]), rechazo ]
    const {error} = await supabase.from('log_picking_ordenes').update({
      estado:'en_picking', picking_rechazos:rechazos,
    }).eq('id',sel.id)
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    setOrdenes(prev=>prev.map(o=>o.id===sel.id?{...o,estado:'en_picking',picking_rechazos:rechazos}:o))
    setRechazoEdit(null)
    flash(`✗ Picking de #${sel.folio} rechazado — vuelve a preparación (${sel.pickeador_nombre||'pickeador'})`)
  }

  // ── RENDICIONES: recaudación de despachos por pagar ───────────────────────
  const cargarRendiciones = async ()=>{
    setRendLoad(true)
    try{
      let q1 = supabase.from('log_picking_ordenes')
        .select('id,folio,sucursal_codigo,chofer_id,chofer_nombre,despacho_valor,entregada_at,cliente_nombre,guia_numero')
        .eq('estado','entregada').eq('modalidad_entrega','despacho')
        .eq('despacho_pago','por_pagar').is('rendicion_id',null)
        .order('entregada_at',{ascending:true})
      if(sucSel!=='todas') q1 = q1.eq('sucursal_codigo', sucSel)
      let q2 = supabase.from('log_picking_rendiciones').select('*')
        .order('creada_at',{ascending:false}).limit(30)
      if(sucSel!=='todas') q2 = q2.eq('sucursal_codigo', sucSel)
      const [r1,r2] = await Promise.all([q1,q2])
      if(r1.error) throw r1.error
      if(r2.error) throw r2.error
      setRendPend(r1.data||[]); setRendHist(r2.data||[])
    }catch(e){ flash('⚠️ '+e.message) }
    setRendLoad(false)
  }
  useEffect(()=>{ if(tabVista==='rendiciones') cargarRendiciones() },[tabVista,sucSel])

  const registrarRendicion = async ()=>{
    const m = rendModal
    const elegidas = m.ordenes.filter(o=>m.sel.has(o.id))
    if(!elegidas.length){ flash('⚠️ Selecciona al menos un despacho'); return }
    const esperado = elegidas.reduce((s,o)=>s+Number(o.despacho_valor||0),0)
    const recibido = Number(m.montoRecibido)
    if(m.montoRecibido===''||isNaN(recibido)||recibido<0){ flash('⚠️ Indica el monto recibido'); return }
    setBusy(true)
    try{
      const {data:rend,error:e1} = await supabase.from('log_picking_rendiciones').insert({
        sucursal_codigo: elegidas[0].sucursal_codigo,
        chofer_id: elegidas[0].chofer_id||null, chofer_nombre: m.choferNombre,
        num_despachos: elegidas.length, monto_esperado: esperado, monto_recibido: recibido,
        recibido_por: cu?.nombre||'', obs: (m.obs||'').trim()||null,
      }).select('id').single()
      if(e1) throw e1
      const {error:e2} = await supabase.from('log_picking_ordenes')
        .update({rendicion_id: rend.id}).in('id', elegidas.map(o=>o.id))
      if(e2) throw e2
      setRendModal(null)
      flash(`💰 Rendición registrada: ${m.choferNombre} · ${fmtCLP(recibido)}${recibido!==esperado?` (esperado ${fmtCLP(esperado)})`:''}`)
      cargarRendiciones()
    }catch(e){ flash('⚠️ '+e.message) }
    setBusy(false)
  }

  // ── DESPACHO · salida a ruta: chofer + N° guia BSALE obligatorios ─────────
  const registrarSalida = async ()=>{
    if(!itemsSonDeSel()) return
    const chofer = choferes.find(c=>c.id===choferSel)
    // Regla de negocio: no se registran despachos parciales
    const falt = items.filter(i=>Number(i.cantidad_confirmada)<Number(i.cantidad))
    if(falt.length){ flash(`🚫 No se despacha parcial — faltan ${falt.length} ítem(es) por completar`); return }
    if(!chofer){ flash('⚠️ Selecciona el chofer que despacha'); return }
    if(!guiaNum.trim()){ flash('⚠️ Registra el N° de la guía de despacho emitida en BSALE'); return }
    setBusy(true)
    const ahora = new Date().toISOString()
    const nom = `${chofer.nombre} ${chofer.apellido||''}`.trim()
    // Transportista externo: se congela en la orden quién se llevó la carga. La
    // entrega al externo y la recepción del cliente son dos hitos distintos.
    const esExt = !!chofer.es_externo
    const empExt = esExt ? (chofer.empresa_transporte||'Transporte externo') : null
    const {error,data} = await supabase.from('log_picking_ordenes').update({
      estado:'despachada', despachada_at:ahora,
      guia_numero:guiaNum.trim(), guia_registrada_at:ahora,
      chofer_id:chofer.id, chofer_nombre:nom, chofer_patente:chofer.patente||null,
      transporte_externo:esExt, externo_empresa:empExt,
    }).eq('id',sel.id).eq('estado','lista').select('id')
    setBusy(false)
    if(error){ flash('⚠️ '+error.message); return }
    if(!data?.length){ flash('⚠️ La orden ya no está en estado LISTA'); return }
    setOrdenes(prev=>prev.map(o=>o.id===sel.id?{...o,estado:'despachada',despachada_at:ahora,
      guia_numero:guiaNum.trim(),chofer_id:chofer.id,chofer_nombre:nom,chofer_patente:chofer.patente||null,
      transporte_externo:esExt,externo_empresa:empExt}:o))
    flash(esExt
      ? `🚛 #${sel.folio} entregada a ${empExt} (${nom}) — imprime el comprobante de retiro para que lo firme`
      : `🚚 #${sel.folio} EN RUTA — guía ${guiaNum.trim()} · ${nom}`)
    // Con externo el comprobante de retiro sale solo: es la evidencia del hito 1
    if(esExt) try{
      await comprobanteRetiroPDF({...sel, chofer_nombre:nom, chofer_patente:chofer.patente||null,
        guia_numero:guiaNum.trim(), externo_empresa:empExt}, items)
    }catch(e){ console.error('[picking comprobante retiro]',e) }
  }

  // ── Comprobante de retiro: evidencia de que el transportista EXTERNO se llevó
  //    la carga. Es el hito 1 (bodega → distribuidor); la recepción del cliente
  //    es el hito 2 y se acredita después con la guía firmada. Dos copias.
  const comprobanteRetiroPDF = async (orden=sel, lineas=items)=>{
    if(!orden) return
    if(lineas===items && sel && orden.id===sel.id && !itemsSonDeSel()) return
    const {jsPDF, autoTable} = await cargarPdf()
    const doc = new jsPDF()
    const W = 210
    const empresa = orden.externo_empresa || 'Transporte externo'
    const totU = lineas.reduce((s,i)=>s+Number(i.cantidad||0),0)
    const emitida = new Date().toLocaleString('es-CL',{dateStyle:'short',timeStyle:'short'})

    // Media hoja por copia: arriba transportista, abajo bodega
    const copia = (yTop, titulo, subtitulo)=>{
      doc.setFillColor(26,26,46); doc.rect(0,yTop,W,22,'F')
      doc.setFillColor(232,102,10); doc.rect(0,yTop+22,W,1.3,'F')
      try{ doc.addImage(LOGO_B64,'PNG',12,yTop+4,28,14) }catch(e){}
      doc.setTextColor(255,255,255)
      doc.setFontSize(13); doc.setFont(undefined,'bold')
      doc.text('COMPROBANTE DE RETIRO', 46, yTop+10)
      doc.setFontSize(7.5); doc.setFont(undefined,'normal'); doc.setTextColor(205,205,222)
      doc.text('Outlet de Puertas SpA · Entrega de carga a transportista', 46, yTop+15.5)
      doc.setFontSize(7); doc.setTextColor(232,102,10)
      doc.text(titulo, 46, yTop+19.5)
      doc.setFontSize(8); doc.setFont(undefined,'normal'); doc.setTextColor(200,200,215)
      doc.text(DOC_L(orden.bsale_doc_type).toUpperCase(), W-12, yTop+8, {align:'right'})
      doc.setFontSize(18); doc.setFont(undefined,'bold'); doc.setTextColor(255,255,255)
      doc.text(`#${orden.folio}`, W-12, yTop+17, {align:'right'})

      let y = yTop + 31
      const campo = (label, valor, x, ancho)=>{
        doc.setFontSize(6.5); doc.setFont(undefined,'bold'); doc.setTextColor(130,130,145)
        doc.text(label.toUpperCase(), x, y)
        doc.setFontSize(9.5); doc.setFont(undefined,'bold'); doc.setTextColor(25,25,35)
        doc.text(doc.splitTextToSize(String(valor??'—'), ancho)[0], x, y+5)
      }
      campo('Transportista', empresa, 12, 90)
      campo('Conductor', orden.chofer_nombre||'—', 108, 50)
      campo('Patente', orden.chofer_patente||'—', 164, 34)
      y += 11
      campo('Guía de despacho BSALE', orden.guia_numero||'—', 12, 90)
      campo('Sucursal de origen', nomSuc(orden.sucursal_codigo), 108, 50)
      campo('Emitido', emitida, 164, 34)
      y += 11
      campo('Cliente destinatario', orden.cliente_nombre||'Sin cliente (boleta)', 12, 90)
      campo('Dirección de entrega',
        `${orden.despacho_direccion||'—'}${orden.despacho_comuna?', '+orden.despacho_comuna:''}`, 108, 90)
      y += 9

      autoTable(doc,{ startY:y, margin:{left:12,right:12},
        styles:{fontSize:8,cellPadding:1.7}, headStyles:{fillColor:[26,26,46],fontSize:7},
        head:[['SKU','PRODUCTO','CANT']],
        body: lineas.map(i=>[i.sku||'—', i.producto, String(i.cantidad)]),
        columnStyles:{0:{cellWidth:28,fontSize:7},2:{cellWidth:14,halign:'right',fontStyle:'bold'}},
        alternateRowStyles:{fillColor:[248,249,252]},
      })
      let y2 = doc.lastAutoTable.finalY + 4
      doc.setFontSize(8); doc.setFont(undefined,'bold'); doc.setTextColor(60,60,75)
      doc.text(`${lineas.length} líneas · ${totU} unidades entregadas al transportista`, 198, y2, {align:'right'})
      y2 += 5

      // Declaración: qué está firmando el transportista
      doc.setFillColor(255,250,242); doc.setDrawColor(230,200,160)
      doc.roundedRect(12, y2, 186, 13, 1.5, 1.5, 'FD')
      doc.setFontSize(6.6); doc.setFont(undefined,'normal'); doc.setTextColor(140,95,30)
      doc.text(doc.splitTextToSize(
        'El transportista declara recibir conforme la carga detallada, en buen estado y en las cantidades indicadas, '+
        'asumiendo su traslado y entrega al cliente destinatario. La entrega al cliente se acredita con esta guía '+
        'firmada por quien recibe, que debe devolverse a Outlet de Puertas.', 180), 15, y2+4)
      y2 += 18

      const fy = y2 + 12
      doc.setDrawColor(120,120,140); doc.setLineWidth(0.3)
      doc.line(18, fy, 92, fy); doc.line(116, fy, 190, fy)
      doc.setFontSize(7); doc.setFont(undefined,'bold'); doc.setTextColor(40,40,55)
      doc.text('FIRMA Y RUT DEL TRANSPORTISTA', 55, fy+4, {align:'center'})
      doc.text('ENTREGA BODEGA', 153, fy+4, {align:'center'})
      doc.setFontSize(7); doc.setFont(undefined,'normal'); doc.setTextColor(100,100,120)
      doc.text(orden.chofer_nombre||'', 55, fy+8, {align:'center'})
      doc.text(cu?.nombre||'', 153, fy+8, {align:'center'})
      doc.setFontSize(6); doc.setTextColor(165,165,180)
      doc.text(subtitulo, 105, fy+14, {align:'center'})
    }

    copia(0,   'COPIA 1 · TRANSPORTISTA', 'Copia para el transportista · Outlet de Puertas SpA')
    doc.setDrawColor(190,190,205); doc.setLineDashPattern([2,2],0)
    doc.line(0,147,W,147); doc.setLineDashPattern([],0)
    copia(150, 'COPIA 2 · BODEGA (queda firmada)', 'Copia que queda firmada en bodega · respaldo del retiro')

    doc.save(`retiro_${orden.folio}.pdf`)
  }

  // ── Retiro del transportista (hito 1): sube el documento firmado y devuelve la URL ──
  const subirArchivoRetiro = async (orden, file)=>{
    const ext = (file.name.split('.').pop()||'jpg').toLowerCase()
    const path = `picking-retiros/${orden.sucursal_codigo}/${orden.folio}_retiro_${orden.id.slice(0,8)}.${ext}`
    const {error:eUp} = await supabase.storage.from('log-documentos-wms')
      .upload(path, file, {upsert:true, contentType:file.type||undefined})
    if(eUp) throw eUp
    return supabase.storage.from('log-documentos-wms').getPublicUrl(path).data.publicUrl
  }
  // ── Subir el retiro firmado por el transportista externo (panel EN RUTA y Respaldos) ──
  const subirComprobanteRetiro = async (file, orden=sel, tipo=retiroTipo)=>{
    if(!file||!orden) return false
    setBusy(true)
    let ok = false
    try{
      const ahora = new Date().toISOString()
      const url = await subirArchivoRetiro(orden, file)
      const campos = {retiro_comprobante_url:url, retiro_comprobante_at:ahora,
        retiro_comprobante_por:cu?.nombre||'', retiro_comprobante_tipo:tipo||null}
      const {error} = await supabase.from('log_picking_ordenes').update(campos).eq('id',orden.id)
      if(error) throw error
      setOrdenes(prev=>prev.map(o=>o.id===orden.id?{...o,...campos}:o))
      setRetiroFile(null)
      flash(`🖋 Retiro de #${orden.folio} archivado — ${RETIRO_TIPO_L(tipo)}`)
      ok = true
    }catch(e){ console.error('[picking retiro]',e); flash('⚠️ '+e.message) }
    setBusy(false)
    return ok
  }

  // ── Acreditar la entrega de un despacho con la guía firmada por el cliente ──
  // La usan el panel EN RUTA, la salida "Retira el cliente", el modo guía y la cola
  // de Respaldos. fecha = recepción real según la guía (YYYY-MM-DD local; '' = hoy).
  // lineas: ítems ya cargados de la orden (si no vienen, se leen de la base).
  const acreditarEntregaDespacho = async (orden, {file, receptor:rec, rut, fecha, lineas})=>{
    if(!orden) throw new Error('Sin orden seleccionada')
    if(!file) throw new Error('Adjunta la guía de despacho firmada por el cliente')
    if(!(rec||'').trim()) throw new Error('Indica quién recibió, según la guía')
    const hoyF = fechaLocal()
    const fSal = orden.despachada_at ? fechaLocal(new Date(orden.despachada_at)) : null
    if(fecha && fecha>hoyF) throw new Error('La fecha de recepción no puede ser futura')
    if(fecha && fSal && fecha<fSal) throw new Error(`La fecha de recepción no puede ser anterior a la salida (${fSal.split('-').reverse().join('-')})`)
    const {data:act, error:eAct} = await supabase.from('log_picking_ordenes').select('estado').eq('id',orden.id).single()
    if(eAct) throw eAct
    if(act?.estado!=='despachada') throw new Error(`#${orden.folio} ya no está en ruta (estado: ${EST_PICK[act?.estado]?.l||act?.estado})`)
    let its = lineas
    if(!its){
      const {data, error} = await supabase.from('log_picking_items')
        .select('id,orden_id,cantidad,cantidad_confirmada').eq('orden_id', orden.id)
      if(error) throw error
      its = data||[]
    }
    if(its.some(i=>i.orden_id && i.orden_id!==orden.id)) throw new Error('Los productos en pantalla no son de esta orden — recarga e intenta de nuevo')
    const ahora = new Date().toISOString()
    const tsEnt = tsRecepcion(fecha)
    // 1 · Subir la guía firmada (es el respaldo documental del despacho)
    const ext = (file.name.split('.').pop()||'jpg').toLowerCase()
    const path = `picking-firmados/${orden.sucursal_codigo}/${orden.folio}_guia_${orden.id.slice(0,8)}.${ext}`
    const {error:eUp} = await supabase.storage.from('log-documentos-wms')
      .upload(path, file, {upsert:true, contentType:file.type||undefined})
    if(eUp) throw eUp
    const url = supabase.storage.from('log-documentos-wms').getPublicUrl(path).data.publicUrl
    // 2 · Registrar entrega de items (lo entregado = lo validado)
    const entregas = its.map(i=>({...i, cantidad_entregada: Math.min(Number(i.cantidad_confirmada),Number(i.cantidad))}))
    const rsE = await Promise.all(entregas.map(i=>supabase.from('log_picking_items').update({
      cantidad_entregada:i.cantidad_entregada, entregado_at:tsEnt, entregado_por:cu?.nombre||'',
    }).eq('id',i.id)))
    verificarEscrituras(rsE)
    const completa = entregas.every(i=>Number(i.cantidad_entregada)>=Number(i.cantidad))
    // 3 · Cerrar la orden acreditada con la guía firmada (fecha de entrega = la real)
    const {data:upd, error} = await supabase.from('log_picking_ordenes').update({
      estado:'entregada', entregada_at:tsEnt, entregado_por:cu?.nombre||'',
      receptor_nombre:rec.trim(), receptor_rut:(rut||'').trim()||null,
      entrega_completa:completa,
      respaldo_firmado_url:url, respaldo_firmado_at:ahora, respaldo_firmado_por:cu?.nombre||'',
    }).eq('id',orden.id).eq('estado','despachada').select('id')
    if(error) throw error
    if(!upd?.length) throw new Error(`#${orden.folio} ya no está en ruta`)
    setOrdenes(prev=>prev.map(o=>o.id===orden.id?{...o,estado:'entregada',entregada_at:tsEnt,
      respaldo_firmado_url:url,receptor_nombre:rec.trim()}:o))
    await etapaCerrar(orden)
    return {completa, url}
  }

  // ── DESPACHO · cierre: guía firmada (recepción conforme) obligatoria ──────
  const cerrarDespacho = async ()=>{
    if(!itemsSonDeSel()) return
    if(!guiaFile){ flash('⚠️ Adjunta la guía de despacho firmada por el cliente'); return }
    if(!receptor.trim()){ flash('⚠️ Indica quién recibió, según la guía'); return }
    setGenPdf(true)
    try{
      const {completa} = await acreditarEntregaDespacho(sel, {file:guiaFile, receptor, rut:receptorRut, fecha:fechaRecep, lineas:items})
      flash(`✅ #${sel.folio} entregada${completa?'':' (parcial)'} — acreditada con guía ${sel.guia_numero||''} firmada`)
      setReceptor(''); setReceptorRut(''); setGuiaFile(null); setFechaRecep(''); setSelId(null)
    }catch(e){ console.error('[picking cierre despacho]',e); flash('⚠️ '+e.message) }
    setGenPdf(false)
  }

  // ── SALIDA · RETIRA EL CLIENTE (11-12-2026) ─────────────────────────────────
  // Despacho con guía que se lleva el propio cliente: no hay chofer ni ruta, se
  // cierra en el acto con la guía firmada por el cliente. Reemplaza el chofer
  // ficticio "RETIRO CLIENTE" que se creó en La Granja.
  const entregarRetiraCliente = async ()=>{
    if(!itemsSonDeSel()) return
    const falt = items.filter(i=>Number(i.cantidad_confirmada)<Number(i.cantidad))
    if(falt.length){ flash(`🚫 No se entrega parcial — faltan ${falt.length} ítem(es) por completar`); return }
    if(!guiaNum.trim()){ flash('⚠️ Registra el N° de la guía de despacho emitida en BSALE'); return }
    if(!guiaFile){ flash('⚠️ Adjunta la guía firmada por el cliente'); return }
    if(!receptor.trim()){ flash('⚠️ Indica quién retira, según la guía'); return }
    if(fechaRecep && fechaRecep>fechaLocal()){ flash('⚠️ La fecha de retiro no puede ser futura'); return }
    setGenPdf(true)
    try{
      const ahora = new Date().toISOString()
      const tsRetiro = tsRecepcion(fechaRecep)        // el cliente se lo llevó ese día: salida = entrega
      const {data, error} = await supabase.from('log_picking_ordenes').update({
        estado:'despachada', despachada_at:tsRetiro, guia_numero:guiaNum.trim(), guia_registrada_at:ahora,
        chofer_id:null, chofer_nombre:'Retira el cliente', chofer_patente:null,
        retira_cliente:true, transporte_externo:false, externo_empresa:null,
      }).eq('id',sel.id).eq('estado','lista').select('id')
      if(error) throw error
      if(!data?.length) throw new Error('La orden ya no está en estado LISTA')
      const o2 = {...sel, estado:'despachada', despachada_at:tsRetiro, guia_numero:guiaNum.trim(), retira_cliente:true}
      setOrdenes(prev=>prev.map(o=>o.id===sel.id?o2:o))
      const {completa} = await acreditarEntregaDespacho(o2, {file:guiaFile, receptor, rut:receptorRut, fecha:fechaRecep, lineas:items})
      flash(`✅ #${sel.folio} entregada al cliente con la guía ${guiaNum.trim()}${completa?'':' (parcial)'}`)
      setReceptor(''); setReceptorRut(''); setGuiaFile(null); setFechaRecep(''); setCliRetira(false); setSelId(null)
    }catch(e){
      console.error('[picking retira cliente]',e)
      flash('⚠️ '+e.message+' — si quedó EN RUTA, ciérrala desde Respaldos con la guía firmada')
    }
    setGenPdf(false)
  }

  // ── MODO GUÍA (La Granja desde 11-12-2026, solicitud de Christian Reyes) ─────
  // La sucursal pickea y valida la carga con la guía de despacho BSALE impresa.
  // El motor ya vincula la guía a la orden (bsale_guia_id). Aquí se cuadra la guía
  // contra la venta por SKU (no hay despacho parcial) y la salida queda en un paso,
  // con quién preparó, el transporte y la guía firmada por el transportista.
  const cuadrarGuia = async ()=>{
    if(!sel?.bsale_guia_id) return null
    const ordenId = sel.id
    setGuiaChk({cargando:true, ordenId})
    let r
    try{
      const {data, error} = await supabase.functions.invoke('bsale-proxy',
        {body:{accion:'detalle_documento', bsale_id:String(sel.bsale_guia_id)}})
      if(error) throw error
      if(!data?.ok) throw new Error(data?.error||'BSALE no respondió')
      const lineas = data.lineas||[]
      const vids = [...new Set(lineas.map(l=>Number(l.variant_id)).filter(Boolean))]
      const sku = {}
      if(vids.length){
        const {data:vc} = await supabase.from('log_variantes_cache').select('vid,sku').in('vid', vids)
        ;(vc||[]).forEach(v=>{ sku[String(v.vid)] = String(v.sku||'').trim() })
      }
      const enGuia = {}; let sinSku = 0
      lineas.forEach(l=>{
        const k = String(l.sku||'').trim() || sku[String(l.variant_id)] || ''
        if(!k){ sinSku++; return }
        enGuia[k] = (enGuia[k]||0) + Number(l.cantidad||0)
      })
      const venta = {}
      items.filter(i=>!ES_FLETE(i)).forEach(i=>{ const k=String(i.sku||'').trim(); venta[k]=(venta[k]||0)+Number(i.cantidad||0) })
      const faltan = Object.entries(venta).filter(([k,n])=>(enGuia[k]||0)<n).map(([k,n])=>({
        sku:k, venta:n, guia:enGuia[k]||0,
        producto:(items.find(i=>String(i.sku||'').trim()===k)||{}).producto||k }))
      r = {ordenId, ok:faltan.length===0, faltan, sinSku, lineasGuia:lineas.length}
    }catch(e){
      r = {ordenId, error:(e&&e.message)||String(e)}
    }
    setGuiaChk(prev=> (prev&&prev.ordenId===ordenId) ? r : prev)
    return r
  }

  const salidaConGuia = async ()=>{
    if(!sel) return
    if(!itemsSonDeSel()) return
    if(!sel.bsale_guia_id){ flash('⚠️ La guía de BSALE aún no está vinculada a esta orden'); return }
    if(items.some(i=>i.motivo_no_entrega)){ flash('🚫 Hay productos marcados con faltante — un despacho no sale incompleto'); return }
    const prep = trabs.find(t=>t.id===guiaPrep)
    if(!prep){ flash('⚠️ Indica quién preparó el pedido'); return }
    const chofer = cliRetira ? null : choferes.find(c=>c.id===choferSel)
    if(!cliRetira && !chofer){ flash('⚠️ Elige el chofer o "Retira el cliente"'); return }
    const esExt = !!chofer?.es_externo
    if(esExt && !retiroFile){ flash('⚠️ Adjunta la guía firmada por el transportista (respaldo del retiro)'); return }
    if(cliRetira && !guiaFile){ flash('⚠️ Adjunta la guía firmada por el cliente'); return }
    if(cliRetira && !receptor.trim()){ flash('⚠️ Indica quién retira, según la guía'); return }
    if(cliRetira && fechaRecep && fechaRecep>fechaLocal()){ flash('⚠️ La fecha de retiro no puede ser futura'); return }
    const chk = (guiaChk && guiaChk.ordenId===sel.id) ? guiaChk : null
    const puedeManual = !!chk && (!!chk.error || (!chk.ok && chk.sinSku>0))
    if(!(chk?.ok || (puedeManual && guiaManual))){ flash('⚠️ Cuadra la guía con la venta antes de registrar la salida'); return }
    setBusy(true)
    // En modo guía el picking ocurre en este paso: misma regla que tomar() — con un
    // inventario GENERAL en conteo en la bodega no parte el picking (lista ya está pickeada).
    if(sel.estado!=='lista'){
      const bloqueo = await verificarBloqueoInventario(sel.sucursal_codigo)
      if(bloqueo.bloqueado){ setBusy(false); flash(bloqueo.motivo.replace(/\n+/g,' ')); return }
    }
    try{
      const ahora = new Date().toISOString()
      const tsSal = cliRetira ? tsRecepcion(fechaRecep) : ahora   // si retira el cliente: salida = el día que se lo llevó
      const nomPrep = `${prep.nombre} ${prep.apellido||''}`.trim()
      const nomCh = chofer ? `${chofer.nombre} ${chofer.apellido||''}`.trim() : 'Retira el cliente'
      const guia = sel.guia_numero||''
      // a · retiro del transportista: la misma guía firmada al llevarse la carga
      let retiro = {}
      if(esExt && retiroFile){
        const url = await subirArchivoRetiro(sel, retiroFile)
        retiro = {retiro_comprobante_url:url, retiro_comprobante_at:ahora,
          retiro_comprobante_por:cu?.nombre||'', retiro_comprobante_tipo:'guia_transportista'}
      }
      // b · ítems validados con la guía
      const rsV = await Promise.all(items.filter(i=>Number(i.cantidad_confirmada)<Number(i.cantidad))
        .map(i=>supabase.from('log_picking_items').update({
          cantidad_confirmada:i.cantidad, confirmado_at:ahora, confirmado_por:`${nomPrep} · guía ${guia}`.trim(),
        }).eq('id',i.id)))
      verificarEscrituras(rsV)
      // c · salida (asignada/picking/lista se fechan ahora si no se hicieron en el ERP)
      const nota = chk?.ok ? `cuadre automático con la guía ${guia} OK`
        : `cuadre manual de la guía ${guia} (${chk?.error?'BSALE no respondió':'líneas sin identificar'}) confirmado por ${cu?.nombre||'—'}`
      const campos = {
        estado:'despachada',
        asignada_at:sel.asignada_at||tsSal, asignada_por:sel.asignada_por||cu?.nombre||'',
        inicio_picking_at:sel.inicio_picking_at||tsSal, lista_at:sel.lista_at||tsSal,
        pickeador_id:prep.id, pickeador_nombre:nomPrep,
        despachada_at:tsSal, guia_registrada_at:ahora, guia_numero:guia||null,
        chofer_id:chofer?.id||null, chofer_nombre:nomCh, chofer_patente:chofer?.patente||null,
        transporte_externo:esExt, externo_empresa:esExt?(chofer.empresa_transporte||'Transporte externo'):null,
        retira_cliente:cliRetira, picking_por_guia:true,
        obs:[sel.obs, `[${fechaLocal()}] ${nota}`].filter(Boolean).join(' · '),
        ...retiro,
      }
      const {data, error} = await supabase.from('log_picking_ordenes').update(campos)
        .eq('id',sel.id).in('estado',['pendiente','asignada','en_picking','lista']).select('id')
      if(error) throw error
      if(!data?.length) throw new Error('La orden cambió de estado — recarga la cola')
      // d · trabajo del que preparó (rendimiento)
      supabase.from('log_modulo_etapa_trabajadores').insert({
        modulo:'picking', referencia_id:sel.id, referencia_folio:sel.folio,
        sucursal_codigo:sel.sucursal_codigo, etapa:'picking',
        trabajador_id:prep.id, nombre_trabajador:nomPrep, rol_etapa:prep.rol_operativo||'',
        hora_inicio:sel.inicio_picking_at||sel.asignada_at||ahora, hora_fin:ahora,
        asignado_por_nombre:cu?.nombre||'Sistema', asignado_por_rol:cu?.rol||'',
      }).then(()=>{},()=>{})
      await etapaCerrar(sel)
      const o2 = {...sel, ...campos}
      setOrdenes(prev=>prev.map(o=>o.id===sel.id?o2:o))
      if(cliRetira){
        const {completa} = await acreditarEntregaDespacho(o2, {file:guiaFile, receptor, rut:receptorRut, fecha:fechaRecep,
          lineas:items.map(i=>({...i, cantidad_confirmada:i.cantidad}))})
        flash(`✅ #${sel.folio} entregada al cliente con la guía ${guia}${completa?'':' (parcial)'}`)
        setReceptor(''); setReceptorRut(''); setGuiaFile(null); setFechaRecep(''); setCliRetira(false); setSelId(null)
      } else {
        flash(`🚚 #${sel.folio} salió con la guía ${guia} — ${esExt?`${chofer.empresa_transporte||'externo'} (${nomCh})`:nomCh}`)
        setRetiroFile(null)
      }
    }catch(e){ console.error('[picking salida con guía]',e); flash('⚠️ '+e.message) }
    setBusy(false)
  }

  // ── Comprobante de entrega: DOS COPIAS con declaración y firmas ───────────
  const confirmarEntrega = async (zona=null)=>{
    if(!itemsSonDeSel()) return
    if(!receptor.trim()){ flash('⚠️ Nombre del receptor es obligatorio'); return }
    // ── Entrega por zonas (Maipú): zona='bodega'|'segunda' entrega SOLO esa zona;
    //    el acto que deja cero zonas pendientes CIERRA la orden ──
    const actosPrev = Array.isArray(sel?.entregas_parciales)?sel.entregas_parciales:[]
    const pendActo = i=>!enActoPrevio(i,actosPrev)        // lo de actos anteriores no se repite
    const itemsActo = (zona ? items.filter(i=>zonaItem(i)===zona) : items).filter(pendActo)
    if(zona && !itemsActo.length){ flash('⚠️ Esa zona no tiene productos'); return }
    const otrasPend = zona ? ['bodega','segunda'].filter(z=>z!==zona
      && items.some(i=>zonaItem(i)===z && pendActo(i) && Math.min(Number(i.cantidad_confirmada),Number(i.cantidad))>0)) : []
    const cierra = !zona || otrasPend.length===0
    // Entrega PARCIAL (faltantes reales): exige NC — pero SOLO en el acto que cierra
    const hayFaltantes = items.some(i=>Number(i.cantidad_confirmada)<Number(i.cantidad))
    if(cierra && hayFaltantes && !ncParcial.trim()){ flash('⚠️ Entrega parcial: registra el N° de la Nota de Crédito'); return }
    setGenPdf(true)
    try{
      const ahora = new Date().toISOString()
      // Check unico: lo entregado ES lo validado (con sus motivos de parcialidad)
      const entregas = itemsActo.map(i=>({...i, cantidad_entregada: Math.min(Number(i.cantidad_confirmada),Number(i.cantidad))}))
      const rsE = await Promise.all(entregas.map(i=>supabase.from('log_picking_items').update({
        cantidad_entregada:i.cantidad_entregada, entregado_at:ahora, entregado_por:cu?.nombre||'',
      }).eq('id',i.id)))
      verificarEscrituras(rsE)                     // antes del PDF: si falla, no sale comprobante ni se cierra
      // completa se evalúa GLOBAL (todos los items de la orden), no solo el acto
      const completa = items.every(i=>Math.min(Number(i.cantidad_confirmada),Number(i.cantidad))>=Number(i.cantidad))
      const {jsPDF, autoTable} = await cargarPdf()
      const doc = new jsPDF()
      const fmtT=(ts)=>ts?new Date(ts).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'medium'}):'—'

      const dibujarCopia = (badge)=>{
        doc.setFillColor(26,26,46); doc.rect(0,0,210,26,'F')
        doc.setTextColor(255,255,255); doc.setFontSize(14); doc.setFont(undefined,'bold')
        doc.text('COMPROBANTE DE ENTREGA', 14, 11)
        doc.setFontSize(9); doc.setFont(undefined,'normal')
        doc.text('Outlet de Puertas SpA · Módulo Picking & Entrega', 14, 18)
        doc.setFontSize(8); doc.setFont(undefined,'bold')
        doc.text(badge, 196, 11, {align:'right'})
        doc.setFont(undefined,'normal')
        doc.text(`${sel.modalidad_entrega==='despacho'?'DESPACHO A DOMICILIO':'RETIRO EN TIENDA'}`, 196, 18, {align:'right'})
        doc.setTextColor(30,30,30); doc.setFontSize(10)
        let y = 35
        const linea=(l,v)=>{ doc.setFont(undefined,'bold'); doc.text(l,14,y); doc.setFont(undefined,'normal'); doc.text(String(v??'—'),64,y); y+=5.5 }
        linea('Documento:', `${DOC_L(sel.bsale_doc_type)} N° ${sel.folio}`)
        linea('Sucursal:', nomSuc(sel.sucursal_codigo))
        linea('Cliente:', sel.cliente_nombre||'Sin cliente (boleta)')
        if(sel.vendedor_nombre) linea('Vendedor:', sel.vendedor_nombre)
        if(sel.emitido_por&&sel.emitido_por!==sel.vendedor_nombre) linea('Emitió (caja):', sel.emitido_por)
        linea('Pickeador:', sel.pickeador_nombre||'—')
        linea('Fecha entrega:', fmtT(ahora))
        if(zona){
          doc.setFillColor(...(zona==='segunda'?[255,236,209]:[220,235,255]))
          doc.roundedRect(14,y-3.5,182,8,1.5,1.5,'F')
          doc.setFont(undefined,'bold'); doc.setFontSize(9)
          doc.setTextColor(...(zona==='segunda'?[178,80,0]:[0,80,200]))
          doc.text(`ENTREGA POR ZONAS — ${zona==='bodega'?'ZONA BODEGA · PRIMERA':'ZONA SEGUNDA / DESCONTINUADOS'} · ACTO ${actosPrev.length+1}${cierra?' (CIERRA LA ORDEN)':''}`, 105, y+1.8, {align:'center'})
          doc.setTextColor(30,30,30); doc.setFont(undefined,'normal'); doc.setFontSize(10)
          y+=9
        }
        y+=1
        autoTable(doc,{ startY:y, styles:{fontSize:8,cellPadding:1.6}, headStyles:{fillColor:[26,26,46]},
          head:[['SKU','Producto','Vendido','Entregado','Observación']],
          body: entregas.map(i=>[ i.sku||'—', i.producto, String(i.cantidad),
            String(i.cantidad_entregada),
            i.motivo_no_entrega||(ES_FLETE(i)?'Servicio/flete':'') ]),
        })
        y = doc.lastAutoTable.finalY + 7
        // Declaración de conformidad
        doc.setFillColor(247,249,252); doc.roundedRect(14,y-4,182,14,2,2,'F')
        doc.setFontSize(9.5); doc.setFont(undefined,'bolditalic'); doc.setTextColor(40,40,50)
        doc.text('Declaro recibir conforme los productos detallados en este comprobante.', 105, y+3.5, {align:'center'})
        doc.setFont(undefined,'normal')
        y += 16
        // Firmas: lineas para firma FISICA sobre el comprobante impreso
        const fy = Math.min(y, 238)
        doc.setDrawColor(120,120,130)
        doc.line(20, fy+24, 96, fy+24); doc.line(116, fy+24, 192, fy+24)
        doc.setFontSize(8); doc.setTextColor(90,90,100)
        doc.text(`FIRMA CLIENTE — ${receptor.trim()}${receptorRut.trim()?' · '+receptorRut.trim():''}`, 58, fy+29, {align:'center'})
        doc.text(`ENTREGÓ (PICKING) — ${cu?.nombre||'—'}`, 154, fy+29, {align:'center'})
        // Pie
        doc.setFontSize(7.5)
        doc.text(`Emitida ${fmtT(sel.emitida_at)} · En cola ${fmtT(sel.recibida_at)} · Lista ${fmtT(sel.lista_at)} · ${!cierra?'ORDEN CON ENTREGA POR ZONAS EN CURSO':completa?'ENTREGA COMPLETA':`ENTREGA PARCIAL — NC ${ncParcial.trim()}`}`, 14, 286)
        doc.text(`Orden ${sel.id} · BSALE ${sel.bsale_doc_id}`, 14, 290)
      }
      dibujarCopia('COPIA INTERNA · OUTLET')
      doc.addPage()
      dibujarCopia('COPIA CLIENTE')

      // El documento SIEMPRE sale primero — la persistencia viene despues
      doc.save(`entrega_${sel.folio}${zona?'_'+zona:''}.pdf`)

      let pdfUrl = null
      try{
        const path = `picking/${sel.sucursal_codigo}/${sel.folio}_${sel.id.slice(0,8)}${zona?'_'+zona:''}.pdf`
        const blob = doc.output('blob')
        const {error:eUp} = await supabase.storage.from('log-documentos-wms')
          .upload(path, blob, {contentType:'application/pdf', upsert:true})
        if(!eUp){ pdfUrl = supabase.storage.from('log-documentos-wms').getPublicUrl(path).data.publicUrl }
      }catch(e){ console.error('[picking pdf]',e) }
      const actoReg = zona ? {zona, receptor:receptor.trim(), receptor_rut:receptorRut.trim()||null,
        entregado_por:cu?.nombre||'', at:ahora, pdf:pdfUrl,
        items:entregas.map(i=>({sku:i.sku, producto:i.producto, cant:i.cantidad_entregada}))} : null
      const nuevosActos = actoReg ? [...actosPrev, actoReg] : actosPrev
      if(cierra){
        const {error} = await supabase.from('log_picking_ordenes').update({
          estado:'entregada', entregada_at:ahora,
          entregado_por:cu?.nombre||'', receptor_nombre:receptor.trim(),
          receptor_rut:receptorRut.trim()||null, entrega_completa:completa, pdf_url:pdfUrl,
          nc_parcial_numero: completa?null:(ncParcial.trim()||null),
          ...(zona?{entregas_parciales:nuevosActos}:{}),
        }).eq('id',sel.id)
        if(error) throw error
        setOrdenes(prev=>prev.map(o=>o.id===sel.id?{...o,estado:'entregada',entregas_parciales:nuevosActos}:o))
        await etapaCerrar(sel)
        flash(`✅ #${sel.folio} entregada${zona?` (${nuevosActos.length} actos por zona)`:''}${completa?'':` (parcial — NC ${ncParcial.trim()})`} — comprobante en 2 copias generado`)
        setReceptor(''); setReceptorRut(''); setNcParcial(''); setSelId(null)
      } else {
        const {error} = await supabase.from('log_picking_ordenes').update({
          entregas_parciales:nuevosActos,
        }).eq('id',sel.id)
        if(error) throw error
        setOrdenes(prev=>prev.map(o=>o.id===sel.id?{...o,entregas_parciales:nuevosActos}:o))
        flash(`✅ #${sel.folio} — ${zona==='bodega'?'ZONA BODEGA':'ZONA SEGUNDA'} entregada a ${receptor.trim()} · pendiente la otra zona`)
        setReceptor(''); setReceptorRut('')
      }
    }catch(e){ console.error('[picking entrega]',e); flash('⚠️ '+e.message) }
    setGenPdf(false)
  }

  const listaPickingPDF = async ()=>{
    if(!itemsSonDeSel()) return
    const {jsPDF, autoTable} = await cargarPdf()
    const doc = new jsPDF()
    const W = 210
    // ── Encabezado corporativo ──────────────────────────────────────────────
    doc.setFillColor(26,26,46); doc.rect(0,0,W,34,'F')
    doc.setFillColor(232,102,10); doc.rect(0,34,W,1.6,'F')   // franja naranja de marca
    try{ doc.addImage(LOGO_B64,'PNG',14,8,38,19) }catch(e){}
    doc.setTextColor(255,255,255)
    doc.setFontSize(19); doc.setFont(undefined,'bold')
    doc.text('LISTA DE PICKING', 60, 17)
    doc.setFontSize(9.5); doc.setFont(undefined,'normal')
    doc.text('Outlet de Puertas SpA · Preparación de pedidos', 60, 24)
    doc.setFontSize(8); doc.setTextColor(210,210,225)
    doc.text('SOP P07 · Módulo Abastecimiento', 60, 29.5)
    // Folio destacado a la derecha
    doc.setFontSize(9); doc.setFont(undefined,'normal'); doc.setTextColor(200,200,215)
    doc.text(DOC_L(sel.bsale_doc_type).toUpperCase(), W-14, 13, {align:'right'})
    doc.setFontSize(24); doc.setFont(undefined,'bold'); doc.setTextColor(255,255,255)
    doc.text(`#${sel.folio}`, W-14, 24, {align:'right'})

    // ── Datos descriptivos (dos columnas, etiquetas grandes) ────────────────
    let y = 46
    doc.setTextColor(25,25,35)
    const campo = (label, valor, x, ancho)=>{
      doc.setFontSize(7.5); doc.setFont(undefined,'bold'); doc.setTextColor(130,130,145)
      doc.text(label.toUpperCase(), x, y)
      doc.setFontSize(12); doc.setFont(undefined,'bold'); doc.setTextColor(25,25,35)
      doc.text(doc.splitTextToSize(String(valor??'—'), ancho)[0], x, y+6.2)
    }
    const modTxt = sel.modalidad_entrega==='despacho'?'DESPACHO A DOMICILIO':'RETIRO EN TIENDA'
    campo('Cliente', sel.cliente_nombre||'Sin cliente (boleta)', 14, 96)
    campo('Modalidad de entrega', modTxt, 116, 80)
    y += 13
    campo('Sucursal', nomSuc(sel.sucursal_codigo), 14, 96)
    campo('Vendedor', sel.vendedor_nombre||'—', 116, 80)
    y += 13
    campo('Pickeador asignado', sel.pickeador_nombre||'— sin asignar —', 14, 96)
    campo('Impresa', new Date().toLocaleString('es-CL',{dateStyle:'short',timeStyle:'short'}), 116, 80)
    y += 11
    if(sel.modalidad_entrega==='despacho'&&(sel.despacho_direccion||sel.despacho_comuna)){
      doc.setFillColor(88,86,214); doc.rect(14,y,182,0.6,'F'); y+=5
      campo('Dirección de despacho', `${sel.despacho_direccion||'—'}${sel.despacho_comuna?', '+sel.despacho_comuna:''}`, 14, 96)
      campo('Fecha programada', sel.fecha_programada||'—', 116, 80)
      y += 12
    }
    doc.setDrawColor(225,225,235); doc.line(14,y,196,y); y += 7

    // ── Tabla de productos ──────────────────────────────────────────────────
    // La casilla de check se DIBUJA (el caracter ☐ no existe en las fuentes
    // base de jsPDF y se imprimia como "&").
    const mixHoja = sel.sucursal_codigo==='mp' && new Set(items.filter(i=>!ES_FLETE(i)).map(zonaItem)).size>1
    const itsHoja = mixHoja ? [...items].sort((a,b)=>zonaItem(a).localeCompare(zonaItem(b))||String(a.producto).localeCompare(String(b.producto))) : items
    autoTable(doc,{ startY:y, styles:{fontSize:10,cellPadding:2.6}, headStyles:{fillColor:[26,26,46],fontSize:8.5},
      head:[['SKU','PRODUCTO','CANT','CHECK','FALTA']],
      body: itsHoja.flatMap((i,ix,arr)=>{
        const filas = []
        if(mixHoja&&(ix===0||zonaItem(arr[ix-1])!==zonaItem(i)))
          filas.push([{content: zonaItem(i)==='bodega'?'▶ ZONA BODEGA · PRIMERA — pickeador: ____________':'▶ ZONA SEGUNDA / DESCONTINUADOS — pickeador: ____________',
            colSpan:5, styles:{fontStyle:'bold', fontSize:9.5, textColor:zonaItem(i)==='segunda'?[178,80,0]:[0,80,200],
              fillColor:zonaItem(i)==='segunda'?[255,236,209]:[220,235,255]}}])
        filas.push([ i.sku||'—', i.producto, String(i.cantidad), '', '' ])
        return filas
      }),
      columnStyles:{0:{cellWidth:33,fontSize:8.5},2:{cellWidth:16,halign:'right',fontStyle:'bold',fontSize:11},
        3:{cellWidth:20,halign:'center'},4:{cellWidth:21,halign:'center',fillColor:[255,250,242]}},
      alternateRowStyles:{fillColor:[248,249,252]},
      didDrawCell: (d)=>{
        if(d.section!=='body') return
        if(d.column.index===3){                       // casilla de check
          const s = 6.4
          doc.setDrawColor(90,90,110); doc.setLineWidth(0.45); doc.setFillColor(255,255,255)
          doc.roundedRect(d.cell.x + d.cell.width/2 - s/2, d.cell.y + d.cell.height/2 - s/2, s, s, 0.8, 0.8, 'FD')
          doc.setLineWidth(0.2)
        }
        if(d.column.index===4){                       // línea para anotar el faltante
          doc.setDrawColor(200,150,90); doc.setLineWidth(0.35)
          const yl = d.cell.y + d.cell.height - 2.6
          doc.line(d.cell.x + 3, yl, d.cell.x + d.cell.width - 3, yl)
          doc.setLineWidth(0.2)
        }
      },
    })
    y = doc.lastAutoTable.finalY + 6
    const totU = items.reduce((s,i)=>s+Number(i.cantidad||0),0)
    doc.setFontSize(10); doc.setFont(undefined,'bold'); doc.setTextColor(60,60,75)
    doc.text(`${items.length} líneas · ${totU} unidades a preparar`, 196, y, {align:'right'})
    y += 9

    // ── Observaciones / faltantes (para escribir a mano) ────────────────────
    if(y > 205){ doc.addPage(); y = 24 }
    doc.setFillColor(255,250,242); doc.setDrawColor(230,200,160)
    doc.roundedRect(14, y-4, 182, 24, 2, 2, 'FD')
    doc.setFontSize(8.5); doc.setFont(undefined,'bold'); doc.setTextColor(150,95,20)
    doc.text('OBSERVACIONES · PRODUCTOS FALTANTES O CON PROBLEMA', 18, y+1.5)
    doc.setFontSize(7); doc.setFont(undefined,'normal'); doc.setTextColor(170,130,80)
    doc.text('Anota aquí el SKU y el motivo. Un despacho no sale si el pedido está incompleto.', 18, y+5.5)
    doc.setDrawColor(215,195,170); doc.setLineWidth(0.3)
    for(let k=0;k<2;k++) doc.line(18, y+11+(k*6), 192, y+11+(k*6))
    doc.setLineWidth(0.2)
    y += 28

    // ── Firma del pickeador que entrega ─────────────────────────────────────
    if(y > 246){ doc.addPage(); y = 24 }
    doc.setFillColor(247,249,252); doc.roundedRect(14,y-4,182,36,2,2,'F')
    doc.setFontSize(8.5); doc.setFont(undefined,'bold'); doc.setTextColor(70,70,90)
    doc.text('CONFORMIDAD DE PREPARACIÓN Y ENTREGA', 105, y+2, {align:'center'})
    doc.setFontSize(7.5); doc.setFont(undefined,'normal'); doc.setTextColor(110,110,130)
    doc.text('El pickeador declara haber preparado y entregado los productos detallados según esta lista.', 105, y+7, {align:'center'})
    const fy = y + 23
    doc.setDrawColor(120,120,140)
    doc.line(60, fy, 150, fy)
    doc.setFontSize(8); doc.setFont(undefined,'bold'); doc.setTextColor(40,40,55)
    doc.text('FIRMA PICKEADOR QUE ENTREGA', 105, fy+4.5, {align:'center'})
    doc.setFontSize(8); doc.setFont(undefined,'normal'); doc.setTextColor(90,90,110)
    doc.text(sel.pickeador_nombre||'Nombre: ______________________', 105, fy+9, {align:'center'})

    doc.setFontSize(7); doc.setTextColor(150,150,165)
    doc.text(`Documento interno de preparación · #${sel.folio} · ${nomSuc(sel.sucursal_codigo)}`, 105, 288, {align:'center'})
    doc.save(`picking_${sel.folio}.pdf`)
  }

  const toggleUrgente = async (o)=>{
    await supabase.from('log_picking_ordenes').update({urgente:!o.urgente}).eq('id',o.id)
  }

  // ── Reporte de respaldos: query propia por rango (no limitada a 72h) ──────
  // 11-12-2026 (Christian Reyes): además de las entregas del período, trae TODOS
  // los despachos en ruta sin acreditar, de cualquier fecha. Un despacho en ruta
  // debe dos respaldos: la guía firmada por el cliente (cierra la entrega) y, si
  // el transporte es externo, el retiro firmado por el transportista.
  const CAMPOS_RESP = 'id,folio,estado,bsale_doc_type,modalidad_entrega,sucursal_codigo,cliente_nombre,cliente_rut,receptor_nombre,'+
    'entregada_at,entregado_por,despachada_at,guia_numero,chofer_nombre,transporte_externo,externo_empresa,retira_cliente,'+
    'retiro_comprobante_url,retiro_comprobante_at,retiro_comprobante_tipo,despacho_receptor,'+
    'pdf_url,respaldo_firmado_url,respaldo_firmado_at,respaldo_firmado_por,archivada,obs'
  const cargarRespaldos = async ()=>{
    setRespLoading(true)
    try{
      const hoy0 = new Date(); hoy0.setHours(0,0,0,0)
      let d1, d2 = new Date()
      if(respRango==='hoy') d1 = hoy0
      else if(respRango==='7d') d1 = new Date(hoy0.getTime()-6*86400000)
      else if(respRango==='30d') d1 = new Date(hoy0.getTime()-29*86400000)
      else { d1 = respD1?new Date(respD1+'T00:00:00'):hoy0; d2 = respD2?new Date(respD2+'T23:59:59'):new Date() }
      let q = supabase.from('log_picking_ordenes').select(CAMPOS_RESP)
        .eq('estado','entregada')
        .gte('entregada_at', d1.toISOString()).lte('entregada_at', d2.toISOString())
        .limit(5000)
      let qr = supabase.from('log_picking_ordenes').select(CAMPOS_RESP)
        .eq('estado','despachada').eq('archivada', false)
        .order('despachada_at',{ascending:true}).limit(5000)
      if(sucSel!=='todas'){ q = q.eq('sucursal_codigo', sucSel); qr = qr.eq('sucursal_codigo', sucSel) }
      const [r1, r2] = await Promise.all([q, qr])
      if(r1.error) throw r1.error
      if(r2.error) throw r2.error
      setRespData([...(r2.data||[]), ...(r1.data||[])])
    }catch(e){ flash('⚠️ '+e.message) }
    setRespLoading(false)
  }
  // Cierre / retiro desde la cola de Respaldos (modal)
  const confirmarRespModal = async ()=>{
    const m = respModal
    if(!m?.orden) return
    if(!m.file){ flash(m.modo==='retiro'?'⚠️ Adjunta el documento firmado por el transportista':'⚠️ Adjunta la guía firmada por el cliente'); return }
    if(m.modo==='retiro'){
      const ok = await subirComprobanteRetiro(m.file, m.orden, m.tipo)
      if(ok){ setRespModal(null); cargarRespaldos() }
      return
    }
    setSubiendoResp(m.orden.id)
    try{
      const {completa} = await acreditarEntregaDespacho(m.orden, {file:m.file, receptor:m.receptor, rut:m.rut, fecha:m.fecha})
      flash(`✅ #${m.orden.folio} entregada${completa?'':' (parcial)'} — acreditada con la guía ${m.orden.guia_numero||''} firmada`)
      setRespModal(null)
    }catch(e){ console.error('[respaldos cierre]',e); flash('⚠️ '+e.message) }
    setSubiendoResp(null)
    cargarRespaldos()
  }
  useEffect(()=>{ if(tabVista==='respaldos') cargarRespaldos() },[tabVista,respRango,sucSel])

  const exportarRespaldos = async (filas)=>{
    const XLSX = await import('xlsx')
    const out = filas.map(o=>{
      const enRuta = o.estado==='despachada'
      return {
      Folio:o.folio, Tipo:DOC_L(o.bsale_doc_type), Modalidad:o.modalidad_entrega,
      Estado:enRuta?'EN RUTA':'ENTREGADA',
      Tienda:nomSuc(o.sucursal_codigo), Cliente:o.cliente_nombre||'', Receptor:o.receptor_nombre||'',
      Salida:o.despachada_at?new Date(o.despachada_at).toLocaleString('es-CL'):'',
      DiasEnRuta:enRuta?(diasDesde(o.despachada_at)??''):'',
      Entregada:o.entregada_at?new Date(o.entregada_at).toLocaleString('es-CL'):'',
      Entrego:o.entregado_por||'', Guia:o.guia_numero||'',
      Transporte:o.retira_cliente?'Retira el cliente':(o.transporte_externo?(o.externo_empresa||'Externo'):'Reparto propio'),
      Chofer:o.chofer_nombre||'',
      Respaldo:o.respaldo_firmado_url?'CARGADO':enRuta?'PENDIENTE (guía firmada del cliente)':(o.archivada?'EXENTO':'PENDIENTE'),
      RespaldoFecha:o.respaldo_firmado_at?new Date(o.respaldo_firmado_at).toLocaleString('es-CL'):'',
      RespaldoPor:o.respaldo_firmado_por||'',
      RetiroTransportista:!o.transporte_externo?'':o.retiro_comprobante_url?'CARGADO':enRuta?'PENDIENTE':'NO EXIGIDO (entregada)',
      RetiroDocumento:o.retiro_comprobante_url?RETIRO_TIPO_L(o.retiro_comprobante_tipo):'',
      MotivoExento:(!enRuta&&!o.respaldo_firmado_url&&o.archivada)?(o.obs||'Orden archivada'):'',
    }})
    const ws = XLSX.utils.json_to_sheet(out)
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Respaldos')
    XLSX.writeFile(wb, `respaldos_picking_${new Date().toISOString().slice(0,10)}.xlsx`)
  }

  // ── Respaldos firmados: subir foto/scan del comprobante firmado ───────────
  const subirRespaldo = async (o, file)=>{
    if(!file) return
    setSubiendoResp(o.id)
    try{
      const ext = (file.name.split('.').pop()||'jpg').toLowerCase()
      const path = `picking-firmados/${o.sucursal_codigo}/${o.folio}_${o.id.slice(0,8)}.${ext}`
      const {error:eUp} = await supabase.storage.from('log-documentos-wms')
        .upload(path, file, {upsert:true, contentType:file.type||undefined})
      if(eUp) throw eUp
      const url = supabase.storage.from('log-documentos-wms').getPublicUrl(path).data.publicUrl
      const {error} = await supabase.from('log_picking_ordenes').update({
        respaldo_firmado_url:url, respaldo_firmado_at:new Date().toISOString(),
        respaldo_firmado_por:cu?.nombre||'',
      }).eq('id',o.id)
      if(error) throw error
      flash(`✅ Respaldo firmado de #${o.folio} cargado`)
    }catch(e){ flash('⚠️ '+e.message) }
    setSubiendoResp(null)
    if(tabVista==='respaldos') cargarRespaldos()
  }

  // ── Reporte (idéntico a v3 + métricas por hora/picker) ────────────────────
  const cargarReporte = async ()=>{
    setRepLoading(true)
    try{
      const hoy = new Date(); hoy.setHours(0,0,0,0)
      let d1, d2 = new Date()
      if(repRango==='hoy') d1 = hoy
      else if(repRango==='ayer'){ d1=new Date(hoy.getTime()-86400000); d2=new Date(hoy.getTime()-1) }
      else if(repRango==='7d') d1 = new Date(hoy.getTime()-6*86400000)
      else if(repRango==='30d') d1 = new Date(hoy.getTime()-29*86400000)
      else { d1 = repD1?new Date(repD1+'T00:00:00'):hoy; d2 = repD2?new Date(repD2+'T23:59:59'):new Date() }
      const {data,error} = await supabase.from('log_picking_ordenes').select('*').eq('archivada', false)
        .gte('recibida_at', d1.toISOString()).lte('recibida_at', d2.toISOString())
        .order('recibida_at',{ascending:false}).limit(5000)
      if(error) throw error
      setRepData({d1,d2,rows:data||[]})
    }catch(e){ flash('⚠️ '+e.message) }
    setRepLoading(false)
  }
  useEffect(()=>{ if(tabVista==='reporte') cargarReporte() },[tabVista,repRango])
  const exportarReporte = async ()=>{
    if(!repData) return
    const XLSX = await import('xlsx')
    const filas = repData.rows.map(o=>({
      Folio:o.folio, Tipo:o.bsale_doc_type, Sucursal:nomSuc(o.sucursal_codigo),
      Bandeja:o.tipo_entrega, Modalidad:o.modalidad_entrega, FechaProgramada:o.fecha_programada||'',
      Cliente:o.cliente_nombre||'', Vendedor:o.vendedor_nombre||'',
      Items:o.total_items, Unidades:Number(o.total_unidades),
      Estado:EST_PICK[o.estado]?.l||o.estado, Completa:o.entrega_completa===false?'PARCIAL':(o.entrega_completa?'SI':''),
      Emitida:o.emitida_at?new Date(o.emitida_at).toLocaleString('es-CL'):'',
      Entregada:o.entregada_at?new Date(o.entregada_at).toLocaleString('es-CL'):'',
      MinTotales:o.entregada_at?Math.round((new Date(o.entregada_at)-new Date(o.recibida_at))/60000):'',
      Pickeador:o.pickeador_nombre||'', Receptor:o.receptor_nombre||'',
      Chofer:o.chofer_nombre||'', ChoferPatente:o.chofer_patente||'', GuiaDespacho:o.guia_numero||'',
      DocFinal:o.doc_final_tipo?`${o.doc_final_tipo} ${o.doc_final_folio||''}`.trim():'',
      FleteEstado:o.despacho_pago==='por_pagar'?'POR PAGAR':(o.despacho_pago==='pagado'?'PAGADO':''),
      FleteValor:o.despacho_valor??'',
      RespaldoFirmado:o.respaldo_firmado_url?'SI':'',
    }))
    const ws = XLSX.utils.json_to_sheet(filas)
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Conciliación')
    XLSX.writeFile(wb, `conciliacion_picking_${new Date().toISOString().slice(0,10)}.xlsx`)
  }

  // ── Estilos ───────────────────────────────────────────────────────────────
  const th = {padding:'6px 8px',fontSize:10,fontWeight:800,color:'#6E6E73',textAlign:'left',letterSpacing:'0.03em',borderBottom:'2px solid #E5E7EB',whiteSpace:'nowrap',background:'#FAFAFC',position:'sticky',top:0,zIndex:1}
  const td = {padding:'5px 8px',fontSize:12,borderBottom:'1px solid #F4F5F7',whiteSpace:'nowrap',verticalAlign:'middle'}
  const btMini = (bg,color)=>({padding:'4px 10px',borderRadius:7,border:'none',background:bg,color,fontSize:11,fontWeight:700,cursor:'pointer',whiteSpace:'nowrap'})
  const checkBtn = (on,color)=>({width:30,height:30,borderRadius:8,border:on?'none':'2px solid #D1D1D6',
    background:on?color:'#fff',color:'#fff',fontSize:15,fontWeight:900,cursor:'pointer',lineHeight:'26px',padding:0})
  const stepBtn = {width:26,height:26,borderRadius:6,border:'1px solid #D1D1D6',background:'#fff',color:'#3A3A3C',
    fontSize:14,fontWeight:900,cursor:'pointer',lineHeight:'22px',padding:0}
  const tdCk = {...td,padding:'5px 8px'}   // celdas del checklist: compactas pero legibles
  const modChip = (o,activo)=>(m,ic,l)=>(
    <button key={m} onClick={()=>activo&&setModalidad(o,m)} disabled={!activo}
      style={{padding:'3px 10px',borderRadius:12,fontSize:10,fontWeight:800,cursor:activo?'pointer':'default',
        border:'none', background:o.modalidad_entrega===m?'#16213E':'#F4F5F7',
        color:o.modalidad_entrega===m?'#fff':'#767A83'}}>{ic} {l}</button>
  )

  // ═══ PANEL DERECHO: detalle de la orden ═══════════════════════════════════
  const PanelOrden = ()=>{
    if(!sel) return (
      <div style={{display:'flex',alignItems:'center',justifyContent:'center',height:'100%',color:'#C9CDD4',fontSize:13,flexDirection:'column',gap:8}}>
        <div style={{fontSize:36}}>👈</div>
        <div>Selecciona una orden de la cola para ver su contenido</div>
      </div>
    )
    const m = minsDesde(sel.recibida_at)
    const e = EST_PICK[sel.estado]||{l:sel.estado,c:'#767A83'}
    const esDesp = sel.modalidad_entrega==='despacho'
    const enPicking = sel.estado==='asignada'||sel.estado==='en_picking'
    const enEntrega = sel.estado==='lista' && !esDesp        // retiro: entrega directa al cliente
    const enSalida  = sel.estado==='lista' && esDesp         // despacho: registrar salida a ruta
    const enRuta    = sel.estado==='despachada'              // despacho: esperando guia firmada
    const activa = !['entregada','anulada','desistida'].includes(sel.estado)
    const terminada = !activa
    const validados = items.filter(i=>Number(i.cantidad_confirmada)>0||i.motivo_no_entrega).length
    const todoValidado = items.length>0 && validados===items.length
    const faltantes = items.filter(i=>Number(i.cantidad_confirmada)<Number(i.cantidad))
    // ── Entrega por zonas: solo Maipú, retiro, orden con ambas zonas ──
    const actosZona = Array.isArray(sel.entregas_parciales)?sel.entregas_parciales:[]
    const esMixta = sel.sucursal_codigo==='mp' && sel.modalidad_entrega!=='despacho'
      && new Set(items.filter(i=>!ES_FLETE(i)).map(zonaItem)).size>1
    const zonasEntregables = esMixta ? ['bodega','segunda'].filter(z=>
      items.some(i=>zonaItem(i)===z && Math.min(Number(i.cantidad_confirmada),Number(i.cantidad))>0)) : []
    const zonasPend = zonasEntregables.filter(z=>items.some(i=>zonaItem(i)===z && !enActoPrevio(i,actosZona)
      && Math.min(Number(i.cantidad_confirmada),Number(i.cantidad))>0))
    // Regla de negocio: NO se despacha parcial. Si falta cantidad, no sale.
    const salidaOK = !!choferSel && !!guiaNum.trim() && faltantes.length===0
    const cierreOK = !!guiaFile && !!receptor.trim()
    const retiraOK = !!guiaNum.trim() && faltantes.length===0 && !!guiaFile && !!receptor.trim()
    const chipM = modChip(sel, activa)
    // ── Modo guía (La Granja): el despacho sale en un paso con la guía BSALE ──
    const modoGuia = modoSuc(sel.sucursal_codigo)==='guia' && esDesp
      && ['pendiente','asignada','en_picking','lista'].includes(sel.estado)
      && !(sel.bsale_doc_type==='cotizacion' && !sel.despacho_registrado_at)
    const usaGuia = modoGuia && !!sel.bsale_guia_id && !guiaNormal
    const chkG = (guiaChk && guiaChk.ordenId===sel.id) ? guiaChk : null
    const manualG = !!chkG && (!!chkG.error || (!chkG.ok && chkG.sinSku>0))
    const cuadreG = !!chkG?.ok || (manualG && guiaManual)
    const choferG = choferes.find(c=>c.id===choferSel)
    const extG = !cliRetira && !!choferG?.es_externo
    const salidaGuiaOK = !!guiaPrep && cuadreG && !items.some(i=>i.motivo_no_entrega)
      && (cliRetira ? (!!guiaFile && !!receptor.trim()) : (!!choferG && (!extG || !!retiroFile)))
    const fMinSal = sel.despachada_at ? fechaLocal(new Date(sel.despachada_at)) : undefined
    // Transporte de la salida: choferes de la sucursal, agrupados, + "Retira el cliente"
    const chofsSuc = choferesDe(sel.sucursal_codigo)
    const selTransporte = (
      <select value={cliRetira?RETIRA_CLI:choferSel}
        onChange={ev=>{ const v=ev.target.value
          if(v===RETIRA_CLI){ setCliRetira(true); setChoferSel('') } else { setCliRetira(false); setChoferSel(v) } }}
        style={{...css.select,flex:1,minWidth:200,padding:'8px 10px'}}>
        <option value="">— transporte * —</option>
        <option value={RETIRA_CLI}>🙋 Retira el cliente con la guía</option>
        {chofsSuc.some(c=>!c.es_externo)&&(
          <optgroup label="🚚 Reparto propio">
            {chofsSuc.filter(c=>!c.es_externo).map(c=>(
              <option key={c.id} value={c.id}>{c.nombre} {c.apellido||''}{c.patente?` · ${c.patente}`:''}</option>
            ))}
          </optgroup>
        )}
        {chofsSuc.some(c=>c.es_externo)&&(
          <optgroup label="🚛 Transportistas externos">
            {chofsSuc.filter(c=>c.es_externo).map(c=>(
              <option key={c.id} value={c.id}>
                {c.nombre} {c.apellido||''}{c.patente?` · ${c.patente}`:''}{c.empresa_transporte?` — ${c.empresa_transporte}`:''}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    )
    // Fecha real de recepción según la guía (por defecto hoy)
    const campoFecha = (
      <label style={{display:'inline-flex',alignItems:'center',gap:6,fontSize:11,fontWeight:700,color:'#3A3A3C'}}
        title="Fecha en que el cliente recibió, según la guía firmada. Si fue otro día, cámbiala: el ERP registra la entrega en esa fecha.">
        Recibió el
        <input type="date" value={fechaRecep||fechaLocal()} min={fMinSal} max={fechaLocal()}
          onChange={ev=>setFechaRecep(ev.target.value)}
          style={{...css.input,width:150,padding:'7px 8px',fontSize:12}}/>
      </label>
    )
    // Datos de quien retira cuando el cliente se lleva el despacho con la guía
    const camposRetiraCli = (
      <div style={{marginTop:6,padding:'8px 10px',borderRadius:8,background:'#1E7A4408',border:'1px solid #1E7A4430'}}>
        <div style={{fontSize:10,fontWeight:800,color:'#248A3D',marginBottom:5,letterSpacing:'0.03em'}}>
          🙋 RETIRA EL CLIENTE — sube la guía firmada por quien retira; la entrega queda cerrada en el acto
        </div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
          <input type="file" accept="image/*,application/pdf" onChange={ev=>setGuiaFile(ev.target.files?.[0]||null)}
            style={{fontSize:11.5,flex:1,minWidth:180}}/>
          <input value={receptor} onChange={ev=>setReceptor(ev.target.value)}
            placeholder="Retira (según guía) *" style={{...css.input,width:170,padding:'8px 10px'}}/>
          <input value={receptorRut} onChange={ev=>setReceptorRut(ev.target.value)}
            placeholder="RUT (opc.)" style={{...css.input,width:110,padding:'8px 10px'}}/>
          {campoFecha}
        </div>
        {guiaFile&&<div style={{fontSize:10.5,color:'#248A3D',fontWeight:700,marginTop:4}}>📎 {guiaFile.name}</div>}
      </div>
    )

    return (
      <div style={{display:'flex',flexDirection:'column',height:'100%'}}>
        <div style={{padding:'11px 14px',borderBottom:'1px solid #E5E7EB',background:'#FAFAFC'}}>
          <div style={{display:'flex',alignItems:'center',gap:9,flexWrap:'wrap'}}>
            {sel.bsale_url_pdf
              ? <a href={sel.bsale_url_pdf} target="_blank" rel="noreferrer" title="Abrir documento en BSALE"
                  style={{fontSize:16,fontWeight:900,fontFamily:'monospace',color:'#175CD3',textDecoration:'underline',textUnderlineOffset:2}}>#{sel.folio} ↗</a>
              : <span style={{fontSize:16,fontWeight:900,fontFamily:'monospace'}}>#{sel.folio}</span>}
            <span style={{fontSize:10,fontWeight:800,color:e.c,background:e.c+'15',padding:'3px 10px',borderRadius:12}}>{e.l}</span>
            <span style={{fontSize:10,fontWeight:800,color:sel.bsale_doc_type==='cotizacion'?'#7F56D9':'#767A83'}}>{DOC_L(sel.bsale_doc_type).toUpperCase()}</span>
            {sel.urgente&&<span style={{fontSize:10,fontWeight:800,color:'#B42318'}}>⚡</span>}
            {sel.tipo_entrega==='programada'&&<span style={{fontSize:10,fontWeight:800,color:'#6941C6',background:'#6941C615',padding:'3px 10px',borderRadius:12}}>📅 {sel.fecha_programada||'sin fecha'}</span>}
            <span style={{marginLeft:'auto',fontSize:12,fontWeight:800,color:semaforo(m)}}>{fmtMin(m)}</span>
          </div>
          {sel.cotizacion_editada&&(
            <div style={{marginTop:6,padding:'7px 11px',borderRadius:9,background:'#B4231812',
              border:'1.5px solid #B4231850',fontSize:11,fontWeight:800,color:'#C41E12'}}>
              ⚠ Cotización EDITADA en BSALE después de iniciado el picking — verificar los ítems
              contra el documento vigente antes de continuar; si difiere, usar Rechazar picking.
            </div>
          )}
          <div style={{fontSize:12,color:'#3A3A3C',marginTop:5,fontWeight:600}}>
            {sel.cliente_nombre||'Cliente sin registrar'}{sel.cliente_rut?` · ${sel.cliente_rut}`:''}
            {actosZona.length>0&&sel.estado==='lista'&&<span style={{marginLeft:8,fontSize:10.5,fontWeight:900,color:'#7F56D9',
              background:'#7F56D912',border:'1px solid #7F56D935',padding:'2px 9px',borderRadius:9}}>
              🔄 ENTREGA POR ZONAS · {actosZona.length}/{zonasEntregables.length||2}</span>}
            {sel.tiene_segunda&&<span style={{marginLeft:8,fontSize:10.5,fontWeight:800,color:'#B25000',
              background:'#B25E0915',border:'1px solid #B25E0940',padding:'2px 9px',borderRadius:9}}>
              ⚠ Incluye productos de segunda selección</span>}
          </div>
          <div style={{fontSize:11,color:'#767A83',marginTop:3,display:'flex',gap:10,flexWrap:'wrap',alignItems:'center'}}>
            <span style={{display:'inline-flex',gap:4}}>{chipM('retiro','🏪','Retiro')}{chipM('despacho','🚚','Despacho')}</span>
            {sel.vendedor_nombre&&<span>Vendió: {sel.vendedor_nombre}</span>}
            {sel.pickeador_nombre&&(activa
              ? <span onClick={()=>reasignar(sel)} title="Clic para reasignar pickeador"
                  style={{color:'#6941C6',fontWeight:700,cursor:'pointer',textDecoration:'underline',textUnderlineOffset:2}}>🏃 {sel.pickeador_nombre} 🔄</span>
              : <span>🏃 {sel.pickeador_nombre}</span>)}
            {sel.bsale_url_pdf&&<a href={sel.bsale_url_pdf} target="_blank" rel="noreferrer" style={{color:'#175CD3',fontWeight:700}}>📄 Boleta</a>}
            {(enPicking||enEntrega||enSalida)&&<span onClick={listaPickingPDF} style={{color:'#175CD3',fontWeight:700,cursor:'pointer'}}>🖨 Lista picking</span>}
            {activa&&sel.tipo_entrega==='inmediata'&&sel.estado==='pendiente'&&
              <span onClick={()=>setProgEdit({ordenId:sel.id,fecha:sel.fecha_programada||hoyISO(),modalidad:sel.modalidad_entrega})}
                style={{color:'#6941C6',fontWeight:700,cursor:'pointer'}}>📅 Programar</span>}
            {activa&&sel.tipo_entrega==='programada'&&
              <span onClick={()=>volverInmediata(sel)} style={{color:'#B25E09',fontWeight:700,cursor:'pointer'}}>⚡ Pasar a inmediata</span>}
            {activa&&!(Array.isArray(sel.entregas_parciales)&&sel.entregas_parciales.length>0)&&
              <span onClick={()=>{setDesistDetalle('');setDesistirSel(sel)}} title="El cliente se arrepintió del pedido"
                style={{color:'#E0457B',fontWeight:700,cursor:'pointer'}}>🚫 Cliente desiste</span>}
            {activa&&Array.isArray(sel.entregas_parciales)&&sel.entregas_parciales.length>0&&
              <span title="Con un acto de entrega firmado, desistir/reversar se gestiona por postventa (NC en el POS)"
                style={{color:'#7F56D9',fontWeight:800}}>🔒 Entrega por zonas en curso</span>}
          </div>
          {Array.isArray(sel.picking_rechazos)&&sel.picking_rechazos.length>0&&(
            <div style={{marginTop:8,padding:'7px 10px',borderRadius:9,background:'#FFF5F5',border:'1px solid #FFD5D0',fontSize:11}}>
              <b style={{color:'#C93400'}}>✗ Picking rechazado {sel.picking_rechazos.length>1?`${sel.picking_rechazos.length} veces`:''}</b>
              <span style={{color:'#8E4A42'}}> — último: "{sel.picking_rechazos[sel.picking_rechazos.length-1].motivo}" ({sel.picking_rechazos[sel.picking_rechazos.length-1].por})</span>
            </div>
          )}
          {sel.modalidad_entrega==='despacho'&&(
            <div style={{marginTop:8,padding:'8px 10px',borderRadius:9,background:'#6941C608',border:'1px solid #6941C620'}}>
              <div style={{fontSize:9,fontWeight:800,color:'#6941C6',letterSpacing:'0.04em',marginBottom:3}}>
                🚚 DATOS DE DESPACHO {sel.despacho_registrado_at
                  ?<span style={{color:'#767A83',fontWeight:600}}>· registró {sel.despacho_registrado_por||'Comercial'}</span>
                  :<span style={{color:'#C93400'}}>· ⏳ pendientes — los asigna el vendedor desde la app Comercial</span>}
              </div>
              {sel.despacho_registrado_at&&(
                <div style={{fontSize:11.5,color:'#3A3A3C',lineHeight:1.55}}>
                  <b>{sel.despacho_direccion||'Sin dirección'}</b>{sel.despacho_comuna?`, ${sel.despacho_comuna}`:''}
                  {(sel.despacho_contacto||sel.despacho_telefono)&&<><br/>Recibe: {sel.despacho_contacto||'—'}{sel.despacho_telefono?` · 📞 ${sel.despacho_telefono}`:''}</>}
                  {sel.despacho_obs&&<><br/><span style={{color:'#767A83'}}>Obs: {sel.despacho_obs}</span></>}
                </div>
              )}
            </div>
          )}
          <div style={{display:'flex',gap:8,marginTop:9}}>
            {[
              {l:'VALIDADO', n:validados, c:'#6941C6'},
            ].map(f=>(
              <div key={f.l} style={{flex:1}}>
                <div style={{fontSize:9,fontWeight:800,color:f.c,letterSpacing:'0.04em'}}>{f.l} · {f.n}/{items.length}</div>
                <div style={{height:5,borderRadius:3,background:'#E5E7EB',marginTop:3,overflow:'hidden'}}>
                  <div style={{height:'100%',width:`${items.length?Math.round(f.n/items.length*100):0}%`,background:f.c,borderRadius:3,transition:'width 0.25s'}}/>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Scan-to-pick */}
        {enPicking&&!usaGuia&&(
          <div style={{padding:'8px 14px',borderBottom:'1px solid #E5E7EB',background:'#6941C608'}}>
            <div style={{display:'flex',gap:8,alignItems:'center'}}>
              <span style={{fontSize:14}}>📷</span>
              <input ref={scanRef} value={scan} onChange={e=>setScan(e.target.value)}
                onKeyDown={e=>{if(e.key==='Enter')procesarScan()}}
                placeholder="Escanea o escribe el SKU y Enter — suma 1 unidad a la línea"
                style={{...css.input,flex:1,padding:'7px 10px',fontFamily:'monospace',fontSize:13,
                  border:`1.5px solid ${scanFlash?(scanFlash.ok?'#1E7A44':'#B42318'):'#D1D1D6'}`}}/>
            </div>
          </div>
        )}

        {/* Checklist */}
        <div style={{flex:1,overflowY:'auto'}}>
          {itemsLoad&&<div style={{padding:24,color:'#767A83',fontSize:12}}>⏳ Cargando productos…</div>}
          <table style={{width:'100%',borderCollapse:'collapse'}}>
            <thead><tr>
              <th style={{...th,width:48,textAlign:'center'}} title="Validado en picking">✔</th>
              <th style={th}>PRODUCTO</th>
              <th style={{...th,textAlign:'center',width:118}}>VALIDADO</th>
              <th style={{...th,textAlign:'right',width:52}}>CANT</th>
              <th style={{...th,textAlign:'right',width:48}}></th>
            </tr></thead>
            <tbody>
              {(esMixta?[...items].sort((a,b)=>zonaItem(a).localeCompare(zonaItem(b))||String(a.producto).localeCompare(String(b.producto))):items).map((it,ix,arr)=>{
                const cant = Number(it.cantidad)
                const val = Number(it.cantidad_confirmada)
                const ent = Number(it.cantidad_entregada)
                const valOK = val>=cant, entOK = ent>=cant
                const flete = ES_FLETE(it)
                const conMotivo = !!it.motivo_no_entrega
                const flashRow = scanFlash?.itemId===it.id
                return (<React.Fragment key={it.id}>
                  {esMixta&&(ix===0||zonaItem(arr[ix-1])!==zonaItem(it))&&(
                    <tr><td colSpan={5} style={{padding:'6px 10px',background:ZONA_C[zonaItem(it)]+'14',
                      fontSize:10,fontWeight:900,color:zonaItem(it)==='segunda'?'#B25000':ZONA_C[zonaItem(it)],letterSpacing:'0.05em',
                      borderTop:`2px solid ${ZONA_C[zonaItem(it)]}40`}}>
                      {ZONA_L[zonaItem(it)]}
                      {actosZona.some(a=>a.zona===zonaItem(it))&&!zonasPend.includes(zonaItem(it))&&<span style={{marginLeft:8,color:'#1E7A44'}}>✔ ENTREGADA</span>}
                    </td></tr>
                  )}
                  <tr style={{background: flashRow?'#1E7A4425': conMotivo?'#B4231806': entOK?'#1E7A4408': valOK?'#6941C608':'transparent',
                    opacity:flete?0.8:1, transition:'background 0.3s'}}>
                    <td style={{...tdCk,textAlign:'center'}}>
                      <button style={checkBtn(val>0,valOK?'#6941C6':'#B25E09')} disabled={terminada||(!enPicking&&!enEntrega&&!enSalida)}
                        title={val>0?`Validado ${val}/${cant}`:'Validar completo'}
                        onClick={()=>validarItem(it, valOK?0:cant, valOK?null:it.motivo_no_entrega)}>
                        {val>0?(valOK?'✓':val):''}
                      </button>
                    </td>
                    <td style={{...tdCk,whiteSpace:'normal'}}>
                      <div style={{fontWeight:700,fontSize:12.5,lineHeight:1.25}}>{flete?'🚚 ':''}{it.producto}
                        {(ES_DESCONTINUADO(it)||MOTIVO_SKU(it))&&<span style={{fontSize:9,fontWeight:900,color:'#B25E09',marginLeft:5}}>
                          {ES_DESCONTINUADO(it)?'DESCONTINUADO':'2ª SELECCIÓN'}</span>}</div>
                      <div style={{fontSize:10,color:'#767A83',fontFamily:'monospace',marginTop:1}}>{it.sku||'—'}</div>
                      {conMotivo&&<div style={{fontSize:10,color:'#B42318',fontWeight:700,marginTop:1}}>✗ {it.motivo_no_entrega} · disp. {val}/{cant}</div>}
                    </td>
                    <td style={{...tdCk,textAlign:'center'}}>
                      {enPicking&&!conMotivo&&cant>1?(
                        <span style={{display:'inline-flex',alignItems:'center',gap:5}}>
                          <button style={stepBtn} onClick={()=>validarItem(it, val-1)}>−</button>
                          <span style={{fontSize:13,fontWeight:900,minWidth:22,color:valOK?'#6941C6':val>0?'#B25E09':'#C9CDD4'}}>{val}</span>
                          <button style={stepBtn} onClick={()=>validarItem(it, val+1)}>+</button>
                        </span>
                      ):(
                        <span style={{fontSize:13,fontWeight:900,color:valOK?'#6941C6':val>0?'#B25E09':'#C9CDD4'}}>{val}</span>
                      )}
                    </td>
                    <td style={{...tdCk,textAlign:'right',fontWeight:900,fontSize:15}}>{cant}</td>
                    <td style={{...tdCk,textAlign:'right'}}>
                      {(enPicking||enEntrega||enSalida)&&!flete&&!conMotivo&&
                        <button style={btMini('#B25E0918','#C93400')} title="Falta / dañado / rechazo"
                          onClick={()=>setMotivoEdit({itemId:it.id,cantidad:val||0,motivo:''})}>⚠</button>}
                      {conMotivo&&(enPicking||enEntrega||enSalida)&&
                        <button style={btMini('#F4F5F7','#6E6E73')} onClick={()=>validarItem(it,0,null)}>↩</button>}
                    </td>
                  </tr>
                  {motivoEdit?.itemId===it.id&&(
                    <tr><td colSpan={5} style={{...td,background:'#FFF8EE',whiteSpace:'normal'}}>
                      <span style={{display:'inline-flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
                        <span style={{fontSize:11,fontWeight:700}}>Cant. disponible:</span>
                        <input type="number" min="0" max={cant} value={motivoEdit.cantidad}
                          onChange={e=>setMotivoEdit({...motivoEdit,cantidad:e.target.value})}
                          style={{...css.input,width:75,padding:'5px 8px'}}/>
                        <select value={motivoEdit.motivo} onChange={e=>setMotivoEdit({...motivoEdit,motivo:e.target.value})}
                          style={{...css.select,width:170,padding:'5px 8px'}}>
                          <option value="">Motivo…</option>
                          <option>Sin stock físico</option><option>Producto dañado</option>
                          <option>Cliente rechaza</option><option>Retiro posterior</option><option>Otro</option>
                        </select>
                        <button style={btMini('#175CD3','#fff')} onClick={()=>{
                          if(!motivoEdit.motivo){flash('⚠️ Indica el motivo');return}
                          validarItem(it, Number(motivoEdit.cantidad)||0, motivoEdit.motivo); setMotivoEdit(null)
                        }}>Guardar</button>
                        <button style={btMini('#F4F5F7','#6E6E73')} onClick={()=>setMotivoEdit(null)}>✕</button>
                      </span>
                    </td></tr>
                  )}
                </React.Fragment>)
              })}
            </tbody>
          </table>
        </div>

        {/* Pie por fase */}
        <div style={{padding:'10px 14px',borderTop:'1px solid #E5E7EB',background:'#FAFAFC'}}>
          {/* MODO GUÍA · la sucursal pickea con la guía BSALE impresa (La Granja) */}
          {modoGuia&&!sel.bsale_guia_id&&(
            <div style={{marginBottom:8,padding:'7px 10px',borderRadius:8,background:'#175CD30D',
              border:'1px solid #175CD330',fontSize:11,color:'#175CD3',fontWeight:700,lineHeight:1.4}}>
              📄 Esta sucursal despacha con la guía de BSALE. Emítela desde la venta en BSALE: el ERP la vincula
              sola en unos minutos y aquí aparece la salida en un paso. Mientras tanto puedes usar el flujo normal.
            </div>
          )}
          {modoGuia&&sel.bsale_guia_id&&guiaNormal&&(
            <div style={{marginBottom:8,fontSize:11,color:'#767A83'}}>
              Usando el flujo ítem por ítem ·{' '}
              <span onClick={()=>setGuiaNormal(false)} style={{color:'#175CD3',fontWeight:800,cursor:'pointer'}}>volver a la salida con guía</span>
            </div>
          )}
          {usaGuia&&(
            <div>
              <div style={{padding:'8px 10px',borderRadius:9,background:'#175CD308',border:'1px solid #175CD330',marginBottom:8}}>
                <div style={{fontSize:10,fontWeight:800,color:'#175CD3',marginBottom:6,letterSpacing:'0.03em'}}>
                  📄 SALIDA CON GUÍA N° <span style={{fontFamily:'monospace',fontSize:11.5}}>{sel.guia_numero||'—'}</span>
                  <span style={{color:'#767A83',fontWeight:600}}> · la guía de BSALE es la hoja de picking y el respaldo de la carga</span>
                </div>
                {/* 1 · cuadre guía vs venta */}
                <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',marginBottom:6}}>
                  <button style={{...btMini(chkG?.ok?'#1E7A4415':'#175CD3', chkG?.ok?'#248A3D':'#fff'),padding:'7px 12px'}}
                    disabled={busy||chkG?.cargando} onClick={cuadrarGuia}>
                    {chkG?.cargando?'⏳ Consultando la guía en BSALE…':chkG?'↻ Volver a cuadrar':'🔎 Cuadrar guía con la venta'}
                  </button>
                  {chkG?.ok&&<span style={{fontSize:11,fontWeight:800,color:'#248A3D'}}>✅ La guía cubre toda la venta ({chkG.lineasGuia} líneas)</span>}
                  {chkG?.error&&<span style={{fontSize:11,fontWeight:700,color:'#B25E09'}}>⚠ No se pudo consultar la guía en BSALE: {chkG.error}</span>}
                </div>
                {chkG&&!chkG.ok&&!chkG.error&&chkG.faltan?.length>0&&(
                  <div style={{fontSize:10.5,color:chkG.sinSku?'#B25E09':'#C93400',fontWeight:700,marginBottom:6,lineHeight:1.4}}>
                    {chkG.sinSku?'⚠ No se pudo identificar parte de la guía. Revisa estos productos a mano: '
                      :'🚫 La guía no cubre la venta — no sale un despacho incompleto: '}
                    {chkG.faltan.map(f=>`${f.producto} (venta ${f.venta} · guía ${f.guia})`).join(' · ')}
                  </div>
                )}
                {manualG&&(
                  <label style={{display:'flex',alignItems:'center',gap:6,fontSize:11,fontWeight:700,color:'#3A3A3C',marginBottom:6,cursor:'pointer'}}>
                    <input type="checkbox" checked={guiaManual} onChange={ev=>setGuiaManual(ev.target.checked)}/>
                    Revisé la carga contra la guía y está completa (queda registrado a mi nombre)
                  </label>
                )}
                {/* 2 · quién preparó + transporte */}
                <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
                  <select value={guiaPrep} onChange={ev=>setGuiaPrep(ev.target.value)}
                    style={{...css.select,flex:1,minWidth:170,padding:'8px 10px'}}>
                    <option value="">— quién preparó * —</option>
                    {(trabsDeSuc(sel.sucursal_codigo).length?trabsDeSuc(sel.sucursal_codigo):trabs).map(t=>(
                      <option key={t.id} value={t.id}>{t.nombre} {t.apellido||''}</option>
                    ))}
                  </select>
                  {selTransporte}
                </div>
                {extG&&(
                  <div style={{marginTop:6,padding:'7px 10px',borderRadius:8,background:'#B25E0912',border:'1px solid #B25E0940'}}>
                    <div style={{fontSize:10,fontWeight:800,color:'#B25000',marginBottom:5}}>
                      🚛 {choferG?.empresa_transporte||'Transporte externo'} — sube la guía firmada por el transportista al llevarse la carga *
                    </div>
                    <input type="file" accept="image/*,application/pdf" onChange={ev=>setRetiroFile(ev.target.files?.[0]||null)}
                      style={{fontSize:11.5,width:'100%'}}/>
                    {retiroFile&&<div style={{fontSize:10.5,color:'#248A3D',fontWeight:700,marginTop:4}}>📎 {retiroFile.name}</div>}
                  </div>
                )}
                {cliRetira&&camposRetiraCli}
              </div>
              <button style={{...btMini(salidaGuiaOK?(cliRetira?'#1E7A44':'#175CD3'):'#E5E7EB', salidaGuiaOK?'#fff':'#767A83'),
                width:'100%',padding:'11px 0',fontSize:13}}
                disabled={!salidaGuiaOK||busy} onClick={salidaConGuia}>
                {busy?'Registrando…'
                  :!cuadreG?'Cuadra la guía con la venta'
                  :items.some(i=>i.motivo_no_entrega)?'🚫 Hay productos con faltante — no sale incompleto'
                  :!guiaPrep?'Indica quién preparó'
                  :!cliRetira&&!choferG?'Elige el transporte'
                  :extG&&!retiroFile?'Adjunta la guía firmada por el transportista'
                  :cliRetira&&(!guiaFile||!receptor.trim())?'Adjunta la guía firmada y quién retira'
                  :cliRetira?`✅ ENTREGAR AL CLIENTE CON LA GUÍA ${sel.guia_numero||''}`
                  :`🚚 REGISTRAR SALIDA CON LA GUÍA ${sel.guia_numero||''}`}
              </button>
              <div style={{marginTop:6,fontSize:10.5,color:'#767A83'}}>
                ¿Necesitas validar producto por producto?{' '}
                <span onClick={()=>setGuiaNormal(true)} style={{color:'#175CD3',fontWeight:800,cursor:'pointer'}}>usar el flujo ítem por ítem</span>
              </div>
            </div>
          )}
          {sel.estado==='pendiente'&&!usaGuia&&(
            <button style={{...btMini('#175CD3','#fff'),width:'100%',padding:'10px 0',fontSize:13}}
              disabled={busy} onClick={()=>tomar(sel)}>🏃 Tomar esta orden e imprimir la hoja</button>
          )}
          {enPicking&&!usaGuia&&(
            <div style={{display:'flex',gap:8}}>
              <button style={{...btMini('#6941C618','#6941C6'),flex:1,padding:'9px 0'}} disabled={busy} onClick={validarTodo}>
                ✓ Validar todo lo restante
              </button>
              <button style={{...btMini('#175CD315','#175CD3'),padding:'9px 14px'}} onClick={listaPickingPDF} title="Imprime la lista de productos para pickear">
                🖨 Imprimir lista
              </button>
              <button onClick={()=>asignar(sel)} title="Registrar o cambiar quién está haciendo el picking"
                style={{...btMini(sel?.pickeador_nombre?'#1E7A4415':'#B25E0915', sel?.pickeador_nombre?'#248A3D':'#B36B00'),padding:'9px 12px',whiteSpace:'nowrap'}}>
                {sel?.pickeador_nombre?`👤 ${sel.pickeador_nombre.split(' ')[0]}`:'👤 Sin registrar'}
              </button>
              <button style={{...btMini(todoValidado?'#1E7A44':'#E5E7EB', todoValidado?'#fff':'#767A83'),flex:1,padding:'9px 0'}}
                disabled={!todoValidado} onClick={marcarLista}>
                {!todoValidado ? 'Valida o justifica todo primero'
                  : sel?.pickeador_nombre ? '📦 Marcar LISTA para entrega'
                  : '📦 Marcar LISTA — registrar quién pickeó'}
              </button>
            </div>
          )}
          {/* RETIRO EN TIENDA: entrega directa al cliente (flujo original) */}
          {enEntrega&&(
            <div>
              {faltantes.length>0&&(!esMixta||zonasPend.length<=1)&&(
                <div style={{marginBottom:6}}>
                  <div style={{fontSize:10.5,color:'#C93400',fontWeight:700,marginBottom:6}}>
                    ◐ Entrega PARCIAL — sin entregar: {faltantes.map(f=>`${f.producto} (${Number(f.cantidad)-Number(f.cantidad_confirmada)})`).join(' · ')}
                  </div>
                  <input value={ncParcial} onChange={e=>setNcParcial(e.target.value)}
                    placeholder="N° Nota de Crédito (obligatorio en entrega parcial) *"
                    style={{...css.input,width:'100%',padding:'8px 10px',border:'1.5px solid #C9340060',background:'#FFF5F5'}}/>
                  <div style={{fontSize:9.5,color:'#767A83',marginTop:3}}>
                    La NC de lo no entregado se emite primero en el POS según el SOP de postventa — aquí se registra su número.
                  </div>
                </div>
              )}
              <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center',marginBottom:8}}>
                <input value={receptor} onChange={e=>setReceptor(e.target.value)}
                  placeholder="Nombre de quien recibe *" style={{...css.input,flex:1,minWidth:170,padding:'8px 10px'}}/>
                <input value={receptorRut} onChange={e=>setReceptorRut(e.target.value)}
                  placeholder="RUT (opc.)" style={{...css.input,width:120,padding:'8px 10px'}}/>
              </div>
              {!esMixta ? (
              <button style={{...btMini((receptor.trim()&&(faltantes.length===0||ncParcial.trim()))?'#16213E':'#E5E7EB', (receptor.trim()&&(faltantes.length===0||ncParcial.trim()))?'#fff':'#767A83'),
                width:'100%',padding:'11px 0',fontSize:13}}
                disabled={!receptor.trim()||(faltantes.length>0&&!ncParcial.trim())||genPdf} onClick={()=>confirmarEntrega(null)}>
                {genPdf?'Generando comprobante…':!receptor.trim()?'Indica quién recibe'
                  :(faltantes.length>0&&!ncParcial.trim())?'Registra la NC de la entrega parcial'
                  :`✅ CONFIRMACIÓN FINAL — comprobante 2 copias #${sel.folio}`}
              </button>
              ) : (<>
                <div style={{fontSize:10.5,fontWeight:900,color:'#6941C6',marginBottom:6,letterSpacing:'0.02em'}}>
                  🏬⚠ ORDEN MIXTA · entrega en {zonasEntregables.length} actos por zona — receptor y firma por cada acto
                </div>
                {actosZona.map((a,ix)=>(
                  <div key={ix} style={{fontSize:10.5,color:'#1E7A44',fontWeight:700,marginBottom:4,
                    padding:'5px 9px',background:'#1E7A4410',borderRadius:8}}>
                    ✔ {a.zona==='bodega'?'ZONA BODEGA':'ZONA SEGUNDA'} entregada · {a.receptor}
                    {' · '}{new Date(a.at).toLocaleTimeString('es-CL',{hour:'2-digit',minute:'2-digit'})} · entregó {a.entregado_por}
                  </div>
                ))}
                {zonasPend.map(z=>{
                  const esCierre = zonasPend.length===1
                  const habil = receptor.trim() && (!esCierre || faltantes.length===0 || ncParcial.trim())
                  return (<button key={z} style={{...btMini(habil?ZONA_C[z]:'#E5E7EB', habil?'#fff':'#767A83'),
                    width:'100%',padding:'11px 0',fontSize:12.5,marginBottom:6}}
                    disabled={!habil||genPdf} onClick={()=>confirmarEntrega(z)}>
                    {genPdf?'Generando comprobante…':!receptor.trim()?'Indica quién recibe este acto'
                      :(esCierre&&faltantes.length>0&&!ncParcial.trim())?'Registra la NC — este acto cierra la orden'
                      :`✅ ENTREGAR ${z==='bodega'?'ZONA BODEGA · PRIMERA':'ZONA SEGUNDA / DESCONT.'}${esCierre?` — CIERRA #${sel.folio}`:` · acto ${actosZona.length+1} de ${zonasEntregables.length}`}`}
                  </button>)
                })}
              </>)}
              {/* FIX 11-08: la guarda de actosZona OCULTA el bloque completo; antes
                  estaba dentro del ternario e inverta el guard → editor con estado
                  null → null.trim() → crash (error boundary "Ocurrió un error"). */}
              {actosZona.length===0&&(rechazoEdit===null
                ? <button style={{...btMini('#B4231812','#C93400'),width:'100%',padding:'8px 0',marginTop:8}}
                    onClick={()=>setRechazoEdit('')}>✗ Rechazar picking — hay un error en lo preparado</button>
                : <div style={{marginTop:8,padding:10,borderRadius:10,background:'#FFF5F5',border:'1px solid #FFD5D0'}}>
                    <div style={{fontSize:11,fontWeight:800,color:'#C93400',marginBottom:6}}>✗ Rechazar picking — ¿cuál fue el error?</div>
                    <input value={rechazoEdit||''} onChange={e=>setRechazoEdit(e.target.value)} autoFocus
                      placeholder="Ej: faltó 1 bisagra / producto equivocado / cantidad mal contada"
                      style={{...css.input,width:'100%',padding:'8px 10px',marginBottom:8}}/>
                    <div style={{display:'flex',gap:8,justifyContent:'flex-end'}}>
                      <Bt v="gry" sm onClick={()=>setRechazoEdit(null)}>Cancelar</Bt>
                      <Bt v="dan" sm dis={!(rechazoEdit||'').trim()||busy} onClick={rechazarPicking}>Confirmar rechazo</Bt>
                    </div>
                  </div>)}
            </div>
          )}

          {/* DESPACHO · PASO SALIDA: chofer + N° guía BSALE obligatorios */}
          {enSalida&&!usaGuia&&(
            <div>
              {faltantes.length>0&&(
                <div style={{padding:'9px 11px',borderRadius:9,background:'#B4231810',border:'1px solid #B4231835',marginBottom:8}}>
                  <div style={{fontSize:11,fontWeight:900,color:'#C93400',marginBottom:3}}>
                    🚫 NO SE PUEDE DESPACHAR — pedido incompleto
                  </div>
                  <div style={{fontSize:10.5,color:'#8E4A42',fontWeight:600,lineHeight:1.35}}>
                    No se registran despachos parciales. Completa el picking o resuelve el faltante antes de la salida:
                    {' '}{faltantes.map(f=>`${f.producto} (${Number(f.cantidad_confirmada)}/${Number(f.cantidad)})`).join(' · ')}
                  </div>
                </div>
              )}
              <div style={{marginBottom:8,padding:'8px 10px',borderRadius:9,background:'#7F56D908',border:'1px solid #7F56D930'}}>
                <div style={{fontSize:10,fontWeight:800,color:'#7F56D9',marginBottom:5,letterSpacing:'0.03em'}}>
                  🚚 SALIDA A DESPACHO — emite la guía en BSALE y registra su folio
                  {sel.despacho_pago==='por_pagar'&&
                    <span style={{marginLeft:8,color:'#C93400'}}>· ⏳ POR COBRAR {sel.despacho_valor?fmtCLP(sel.despacho_valor):''} — recauda el chofer</span>}
                </div>
                <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
                  {selTransporte}
                  <input value={guiaNum} onChange={e=>setGuiaNum(e.target.value)}
                    placeholder="N° guía de despacho *" style={{...css.input,width:180,padding:'8px 10px',fontFamily:'monospace',fontWeight:700}}/>
                </div>
                {cliRetira&&camposRetiraCli}
                {!cliRetira&&(()=>{ const ch = choferes.find(c=>c.id===choferSel)
                  return ch?.es_externo&&(
                    <div style={{marginTop:6,padding:'7px 10px',borderRadius:8,background:'#B25E0912',
                      border:'1px solid #B25E0940',fontSize:11,color:'#B25000',fontWeight:700}}>
                      🚛 Transporte externo · {ch.empresa_transporte||'sin empresa'} — al registrar la salida se
                      imprime el comprobante de retiro para que lo firme. La orden queda EN RUTA hasta que vuelva
                      la guía firmada por el cliente.
                    </div>
                  )})()}
                {!chofsSuc.length&&<div style={{fontSize:10.5,color:'#C93400',fontWeight:700,marginTop:4}}>
                  Sin choferes activos para esta sucursal — cárgalos en Choferes y transportistas</div>}
              </div>
              {cliRetira
              ? <button style={{...btMini(retiraOK?'#1E7A44':'#E5E7EB', retiraOK?'#fff':'#767A83'),
                  width:'100%',padding:'11px 0',fontSize:13}}
                  disabled={!retiraOK||genPdf} onClick={entregarRetiraCliente}>
                  {genPdf?'Cerrando…'
                    :faltantes.length>0?'🚫 Pedido incompleto — no se entrega parcial'
                    :!guiaNum.trim()?'Registra el N° de guía de despacho'
                    :!guiaFile?'Adjunta la guía firmada por el cliente'
                    :!receptor.trim()?'Indica quién retira (según la guía)'
                    :`✅ ENTREGAR AL CLIENTE CON LA GUÍA ${guiaNum.trim()}`}
                </button>
              : <button style={{...btMini(salidaOK?'#7F56D9':'#E5E7EB', salidaOK?'#fff':'#767A83'),
                  width:'100%',padding:'11px 0',fontSize:13}}
                  disabled={!salidaOK||busy} onClick={registrarSalida}>
                  {faltantes.length>0?'🚫 Pedido incompleto — no se despacha parcial'
                    :!choferSel?'Selecciona el transporte'
                    :!guiaNum.trim()?'Registra el N° de guía de despacho'
                    :`🚚 REGISTRAR SALIDA A RUTA — guía ${guiaNum.trim()}`}
                </button>}
              {rechazoEdit===null
                ? <button style={{...btMini('#B4231812','#C93400'),width:'100%',padding:'8px 0',marginTop:8}}
                    onClick={()=>setRechazoEdit('')}>✗ Rechazar picking — hay un error en lo preparado</button>
                : <div style={{marginTop:8,padding:10,borderRadius:10,background:'#FFF5F5',border:'1px solid #FFD5D0'}}>
                    <div style={{fontSize:11,fontWeight:800,color:'#C93400',marginBottom:6}}>✗ Rechazar picking — ¿cuál fue el error?</div>
                    <input value={rechazoEdit} onChange={e=>setRechazoEdit(e.target.value)} autoFocus
                      placeholder="Ej: faltó 1 bisagra / producto equivocado / cantidad mal contada"
                      style={{...css.input,width:'100%',padding:'8px 10px',marginBottom:8}}/>
                    <div style={{display:'flex',gap:8,justifyContent:'flex-end'}}>
                      <Bt v="gry" sm onClick={()=>setRechazoEdit(null)}>Cancelar</Bt>
                      <Bt v="dan" sm dis={!rechazoEdit.trim()||busy} onClick={rechazarPicking}>Confirmar rechazo</Bt>
                    </div>
                  </div>}
            </div>
          )}

          {/* DESPACHO · EN RUTA: cerrar con la guía firmada (recepción conforme) */}
          {enRuta&&(
            <div>
              {(()=>{
                const dias = sel.despachada_at
                  ? Math.floor((Date.now()-new Date(sel.despachada_at))/86400000) : null
                const ext = !!sel.transporte_externo
                const cli = !!sel.retira_cliente
                const c = cli?'#1E7A44':ext?'#B25E09':'#7F56D9'
                return (
                  <div style={{marginBottom:8,padding:'8px 10px',borderRadius:9,
                    background:c+'0D',border:`1px solid ${c}40`,fontSize:11.5}}>
                    <b style={{color:c}}>{cli?'🙋 RETIRA EL CLIENTE':ext?'🚛 CON TRANSPORTE EXTERNO':'🚚 EN RUTA'}</b>
                    {ext&&sel.externo_empresa&&<> · <b>{sel.externo_empresa}</b></>}
                    {' '}— guía <b style={{fontFamily:'monospace'}}>{sel.guia_numero||'—'}</b>
                    {!cli&&sel.chofer_nombre&&<> · {sel.chofer_nombre}{sel.chofer_patente?` (${sel.chofer_patente})`:''}</>}
                    {sel.picking_por_guia&&<> · <span style={{color:'#175CD3',fontWeight:700}}>picking con guía</span></>}
                    {sel.despachada_at&&<> · salió {new Date(sel.despachada_at).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'short'})}</>}
                    {dias!=null&&dias>=3&&
                      <span style={{marginLeft:6,fontWeight:900,color:dias>=8?'#B42318':'#B25000'}}>
                        · {dias} días sin acreditar entrega {dias>=8?'⚠':''}</span>}
                    {sel.despacho_pago==='por_pagar'&&
                      <div style={{color:'#C93400',fontWeight:800,marginTop:3}}>⏳ Recauda {fmtCLP(sel.despacho_valor)} — debe rendirlos al jefe de tienda</div>}
                    {sel.bsale_doc_type==='cotizacion'&&(sel.doc_final_folio
                      ?<div style={{color:'#248A3D',fontWeight:800,marginTop:3}}>🧾 Cobrada: {DOC_L(sel.doc_final_tipo)} N° {sel.doc_final_folio} emitida</div>
                      :<div style={{color:'#7F56D9',fontWeight:700,marginTop:3}}>🧾 Cotización — al cobrar, caja emite {sel.despacho_doc_emitir?DOC_L(sel.despacho_doc_emitir).toLowerCase():'boleta o factura'}</div>)}
                  </div>
                )})()}

              {/* HITO 1 · retiro del transportista externo — evidencia del tramo bodega→distribuidor */}
              {sel.transporte_externo&&(
                <div style={{marginBottom:8,padding:'8px 10px',borderRadius:9,background:'#B25E0908',border:'1px solid #B25E0930'}}>
                  <div style={{fontSize:10,fontWeight:800,color:'#B25000',marginBottom:5,letterSpacing:'0.03em'}}>
                    1️⃣ RETIRO DEL TRANSPORTISTA — documento firmado al llevarse la carga
                  </div>
                  {sel.retiro_comprobante_url
                    ? <div style={{fontSize:11.5,color:'#248A3D',fontWeight:700}}>
                        ✅ {RETIRO_TIPO_L(sel.retiro_comprobante_tipo)} · {sel.retiro_comprobante_at?new Date(sel.retiro_comprobante_at).toLocaleDateString('es-CL'):''}
                        {sel.retiro_comprobante_por?` por ${sel.retiro_comprobante_por}`:''} ·{' '}
                        <a href={sel.retiro_comprobante_url} target="_blank" rel="noreferrer"
                          style={{color:'#175CD3',fontWeight:800}}>🖋 Ver</a>
                      </div>
                    : <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
                        <select value={retiroTipo} onChange={e=>setRetiroTipo(e.target.value)}
                          style={{...css.select,width:250,padding:'6px 8px',fontSize:11.5}}>
                          {RETIRO_TIPOS.map(t=><option key={t.k} value={t.k}>{t.l}</option>)}
                        </select>
                        <input type="file" accept="image/*,application/pdf"
                          onChange={e=>{ const f=e.target.files?.[0]||null; e.target.value=''; setRetiroFile(f); if(f) subirComprobanteRetiro(f, sel, retiroTipo) }}
                          style={{fontSize:11.5,flex:1,minWidth:170}}/>
                        <Bt v="gry" sm onClick={()=>comprobanteRetiroPDF(sel, items)}>🖨 Reimprimir</Bt>
                      </div>}
                  {!sel.retiro_comprobante_url&&
                    <div style={{fontSize:10,color:'#767A83',marginTop:4}}>
                      Vale el comprobante de retiro del ERP, la guía de despacho o la hoja de picking, firmados por el transportista.
                      No bloquea el cierre; mientras falte, el despacho figura pendiente en Respaldos.
                    </div>}
                </div>
              )}

              <div style={{marginBottom:8,padding:'8px 10px',borderRadius:9,background:'#1E7A4408',border:'1px solid #1E7A4430'}}>
                <div style={{fontSize:10,fontWeight:800,color:'#248A3D',marginBottom:5,letterSpacing:'0.03em'}}>
                  {sel.transporte_externo?'2️⃣ RECEPCIÓN DEL CLIENTE':'✅ CIERRE DE DESPACHO'} — sube la guía firmada con recepción conforme del cliente *
                </div>
                <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
                  <input type="file" accept="image/*,application/pdf"
                    onChange={e=>setGuiaFile(e.target.files?.[0]||null)}
                    style={{fontSize:11.5,flex:1,minWidth:180}}/>
                  <input value={receptor} onChange={e=>setReceptor(e.target.value)}
                    placeholder="Recibió (según guía) *" style={{...css.input,width:180,padding:'8px 10px'}}/>
                  {campoFecha}
                </div>
                {guiaFile&&<div style={{fontSize:10.5,color:'#248A3D',fontWeight:700,marginTop:4}}>📎 {guiaFile.name}</div>}
              </div>
              <button style={{...btMini(cierreOK?'#16213E':'#E5E7EB', cierreOK?'#fff':'#767A83'),
                width:'100%',padding:'11px 0',fontSize:13}}
                disabled={!cierreOK||genPdf} onClick={cerrarDespacho}>
                {genPdf?'Cerrando…'
                  :!guiaFile?'Adjunta la guía firmada para acreditar la entrega'
                  :!receptor.trim()?'Indica quién recibió (según la guía)'
                  :`✅ ENTREGA ACREDITADA — cerrar despacho #${sel.folio}`}
              </button>
            </div>
          )}

          {terminada&&(
            <div style={{fontSize:12,color:'#767A83',display:'flex',gap:12,alignItems:'center',flexWrap:'wrap'}}>
              {sel.estado==='entregada'&&<>
                <span>✅ Entregada a <b>{sel.receptor_nombre}</b> por {sel.entregado_por}</span>
                {sel.retira_cliente
                  ? <span>🙋 Retiró el cliente con la guía</span>
                  : sel.chofer_nombre&&<span>🚛 {sel.chofer_nombre}{sel.chofer_patente?` · ${sel.chofer_patente}`:''}{sel.externo_empresa?` · ${sel.externo_empresa}`:''}</span>}
                {sel.retiro_comprobante_url&&<a href={sel.retiro_comprobante_url} target="_blank" rel="noreferrer" style={{color:'#B25000',fontWeight:700}}>🖋 Retiro</a>}
                {sel.guia_numero&&<span style={{fontFamily:'monospace',fontWeight:700}}>📋 Guía {sel.guia_numero}</span>}
                {sel.modalidad_entrega==='despacho'&&sel.despacho_pago==='por_pagar'&&
                  <span style={{color:'#C93400',fontWeight:800}}>💰 Recaudó {fmtCLP(sel.despacho_valor)}</span>}
                {sel.pdf_url&&<a href={sel.pdf_url} target="_blank" rel="noreferrer" style={{color:'#175CD3',fontWeight:700}}>📄 Comprobante</a>}
                {sel.respaldo_firmado_url
                  ?<a href={sel.respaldo_firmado_url} target="_blank" rel="noreferrer" style={{color:'#1E7A44',fontWeight:700}}>🖋 Respaldo firmado</a>
                  :<span style={{color:'#B25E09',fontWeight:700}}>🖋 Sin respaldo firmado</span>}
                {sel.entrega_completa===false&&sel.nc_parcial_numero&&
                  <span style={{color:'#C93400',fontWeight:800}}>◐ Parcial · NC {sel.nc_parcial_numero}</span>}
                {sel.modalidad_entrega==='retiro'&&!(Array.isArray(sel.entregas_parciales)&&sel.entregas_parciales.length>0)&&
                  <span onClick={()=>{setReversaNC('');setReversaDetalle('');setReversarSel(sel)}}
                    title="El cliente firmó pero no puede llevarse el pedido"
                    style={{color:'#7F56D9',fontWeight:700,cursor:'pointer'}}>↩️ Reversar entrega</span>}
              </>}
              {sel.estado==='anulada'&&<span style={{color:'#B42318'}}>✗ {sel.motivo_anulacion||'Anulada'}</span>}
              {sel.estado==='desistida'&&<span style={{color:'#E0457B'}}>🚫 {MOTIVOS_DESIST.find(m=>m.k===sel.desistida_motivo)?.l||sel.desistida_motivo||'Desistida'}{sel.desistida_detalle?` — "${sel.desistida_detalle}"`:''}{sel.desistida_por?` (${sel.desistida_por})`:''}</span>}
            </div>
          )}
        </div>
      </div>
    )
  }

  // ═══ COLA (master con bandejas) + PANEL ═══════════════════════════════════
  const activasAll = ordenes.filter(o=>['pendiente','asignada','en_picking','lista'].includes(o.estado))
  // Filtro de segunda selección (opcional): todos | solo con 2ª | solo sin 2ª
  const pasaSeg = o=>filSeg==='todos'||(filSeg==='si'?!!o.tiene_segunda:!o.tiene_segunda)
  // ── BUSCADOR DE COLA ──────────────────────────────────────────────────────
  // Filtra la bandeja visible por folio, cliente, RUT, receptor, guía, dirección
  // o vendedor. Los contadores de las tres bandejas pasan a mostrar coincidencias,
  // así se ve al tiro si el documento buscado está en otra bandeja.
  const busq = normBusq(colaTxt)
  const busqNum = sinCeros(busq)
  const pasaTxt = o=>{
    if(!busq) return true
    if(sinCeros(normBusq(o.folio)).includes(busqNum)) return true
    return [o.cliente_nombre,o.cliente_rut,o.receptor_nombre,o.receptor_rut,o.guia_numero,
            o.despacho_direccion,o.despacho_comuna,o.despacho_contacto,o.despacho_telefono,
            o.vendedor_nombre,o.pickeador_nombre,o.chofer_nombre,o.externo_empresa]
      .some(v=>v&&normBusq(v).includes(busq))
  }
  // ── FILTRO DE FECHA de las bandejas (11-12-2026, Christian Reyes) ─────────
  // Inmediata y Por despachar: fecha de emisión del documento · En ruta: fecha de salida.
  // "Todo" por defecto; lo que queda fuera del período se cuenta para no esconder atrasos.
  const rangoCola = (()=>{
    if(colaRango==='todo') return null
    const h0 = new Date(); h0.setHours(0,0,0,0)
    if(colaRango==='hoy') return [h0, null]
    if(colaRango==='7d')  return [new Date(h0.getTime()-6*86400000), null]
    if(colaRango==='30d') return [new Date(h0.getTime()-29*86400000), null]
    return [colaD1?new Date(colaD1+'T00:00:00'):null, colaD2?new Date(colaD2+'T23:59:59'):null]
  })()
  const fechaCola = o=> o.estado==='despachada' ? (o.despachada_at||o.emitida_at||o.recibida_at) : (o.emitida_at||o.recibida_at)
  const pasaFecha = o=>{
    if(!rangoCola) return true
    const t = fechaCola(o); if(!t) return false
    const d = new Date(t)
    return (!rangoCola[0]||d>=rangoCola[0]) && (!rangoCola[1]||d<=rangoCola[1])
  }
  const nSegundaTotal = activasAll.filter(o=>o.tiene_segunda).length
  const inmediatasSF = activasAll.filter(o=>o.tipo_entrega!=='programada').filter(pasaSeg).filter(pasaTxt)
  const inmediatas = inmediatasSF.filter(pasaFecha)
  const programadasAllSF = activasAll.filter(o=>o.tipo_entrega==='programada').filter(pasaSeg).filter(pasaTxt)
    .sort((a,b)=>(a.fecha_programada||'9999').localeCompare(b.fecha_programada||'9999'))
  const programadasAll = programadasAllSF.filter(pasaFecha)
  // GATE COMERCIAL: una cotización existe para bodega SOLO cuando el vendedor
  // la registró en el módulo Despachos de la app Comercial (despacho_registrado_at).
  // Las no registradas se OCULTAN de la operación (evita confusión); los roles
  // de jefatura (esCD) conservan un subgrupo plegado como radar del limbo.
  // El trabajo ya iniciado nunca se oculta. Auto-anulación a los 7 días las limpia.
  const esPorConfirmar = o=>o.bsale_doc_type==='cotizacion'&&!o.despacho_registrado_at
    &&o.estado==='pendiente'&&!o.pickeador_id
  const porConfirmar = programadasAll.filter(esPorConfirmar)
  const programadas  = programadasAll.filter(o=>!esPorConfirmar(o))
  const [verPorConf,setVerPorConf]=useState(false)
  // BANDEJA EN RUTA: las despachadas esperando acreditar la entrega del cliente.
  // Antes no se listaban en ninguna parte — se despachaban y desaparecían.
  const enRutaColaSF = ordenes.filter(o=>o.estado==='despachada').filter(pasaSeg).filter(pasaTxt)
    .sort((a,b)=>String(a.despachada_at||'').localeCompare(String(b.despachada_at||'')))
  const enRutaCola = enRutaColaSF.filter(pasaFecha)
  const diasFuera = o=> o.despachada_at
    ? Math.floor((Date.now()-new Date(o.despachada_at))/86400000) : null
  const enRutaAtrasadas = enRutaColaSF.filter(o=>(diasFuera(o)??0)>=8).length   // los atrasos se ven siempre
  const programadasSF = programadasAllSF.filter(o=>!esPorConfirmar(o))
  const fueraPeriodo = {
    inmediata:  inmediatasSF.length - inmediatas.length,
    programada: programadasSF.length - programadas.length,
    enruta:     enRutaColaSF.length - enRutaCola.length,
  }
  const activas = bandeja==='enruta'?enRutaCola:bandeja==='programada'?programadas:inmediatas
  const hoy0 = new Date(); hoy0.setHours(0,0,0,0)
  const entregadasHoy = ordenes.filter(o=>o.estado==='entregada'&&new Date(o.entregada_at)>=hoy0)
  const anuladas = ordenes.filter(o=>o.estado==='anulada')
  const desistidas = ordenes.filter(o=>o.estado==='desistida')
  const promEntrega = entregadasHoy.length
    ? Math.round(entregadasHoy.reduce((s,o)=>s+(new Date(o.entregada_at)-new Date(o.recibida_at)),0)/entregadasHoy.length/60000) : null
  // Vistas filtradas por el buscador (los KPI de arriba se calculan con el total del día)
  const entregadasHoyV = entregadasHoy.filter(pasaTxt)
  const anuladasV      = anuladas.filter(pasaTxt)
  const desistidasV    = desistidas.filter(pasaTxt)
  // Coincidencias en las bandejas que NO se están viendo (para avisar dónde está el doc)
  // (se cuentan sin el filtro de fecha: el buscador encuentra el documento esté donde esté)
  const otrasBandejas = busq ? [
    {k:'inmediata',  l:'⚡ ENTREGA INMEDIATA', c:'#175CD3', n:inmediatasSF.length},
    {k:'programada', l:'🚚 POR DESPACHAR',     c:'#6941C6', n:programadasSF.length},
    {k:'enruta',     l:'🚛 EN RUTA',           c:'#7F56D9', n:enRutaColaSF.length},
  ].filter(b=>b.k!==bandeja&&b.n>0) : []
  const nOtraBandeja = otrasBandejas.reduce((s,b)=>s+b.n,0)
  const progVencidas = programadasSF.filter(o=>o.fecha_programada&&o.fecha_programada<=hoyISO()).length

  // ── Panel sincronizado con la lista (11-12-2026, caso 66129 que mostraba la #24575) ──
  // Al buscar o cambiar de bandeja, período o filtro: con un solo resultado se abre
  // solo; si la orden abierta no está en la lista visible, el panel se limpia (así no
  // se sube un respaldo a la orden equivocada). Los cambios en vivo no tocan la
  // selección: la orden en la que se está trabajando no se pierde.
  const visiblesCola = [...activas,
    ...(bandeja==='programada'&&esCD&&(verPorConf||!!busq)?porConfirmar:[]),
    ...(bandeja==='inmediata'?[...entregadasHoyV.slice(0,15),...anuladasV.slice(0,8),...desistidasV.slice(0,8)]:[])]
  const visiblesRef = useRef(visiblesCola)
  visiblesRef.current = visiblesCola
  const activasRef = useRef(activas)
  activasRef.current = activas
  useEffect(()=>{
    if(tabVista!=='cola') return
    const act = activasRef.current
    if(busq && act.length===1){ setSelId(act[0].id); return }
    setSelId(id=> (id && !visiblesRef.current.some(o=>o.id===id)) ? null : id)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[busq, bandeja, colaRango, colaD1, colaD2, filSeg])

  // Fila de la cola. Se llama como función (no como <Componente/>): definida dentro
  // de PickingView, como componente se desmontaba y volvía a montar en cada refresco.
  const filaCola = (o, terminada=false)=>{
    const m = minsDesde(o.recibida_at)
    const e = EST_PICK[o.estado]||{l:o.estado,c:'#767A83'}
    const activaSel = selId===o.id
    const esProg = bandeja==='programada'&&!terminada
    const esRuta = bandeja==='enruta'&&!terminada
    const dFuera = esRuta?diasFuera(o):null
    const cRuta = dFuera==null?'#7F56D9':dFuera>=8?'#B42318':dFuera>=3?'#B25E09':'#7F56D9'
    const vencida = esProg&&o.fecha_programada&&o.fecha_programada<=hoyISO()
    return (
      <tr key={o.id} onClick={()=>setSelId(o.id)}
        style={{cursor:'pointer', opacity:terminada?0.6:1,
          background: activaSel?'#175CD310': o.urgente&&!terminada?'#B4231806':'transparent'}}>
        <td style={{...td,borderLeft:`3px solid ${activaSel?'#175CD3':terminada?'#E5E7EB':esRuta?cRuta:esProg?(vencida?'#B42318':'#6941C6'):semaforo(m)}`}}>
          {esRuta
            ?<span style={{fontWeight:800,fontSize:11,color:cRuta}}>
               {dFuera==null?'—':dFuera===0?'hoy':`${dFuera}d`}{dFuera>=8?' ⚠':''}</span>
            :esProg
            ?<span style={{fontWeight:800,fontSize:11,color:vencida?'#B42318':'#6941C6'}}>{o.fecha_programada?o.fecha_programada.slice(5):'s/f'}{vencida?' ⚠':''}</span>
            :<span style={{fontWeight:800,color:terminada?'#767A83':semaforo(m),fontSize:11.5}}>{terminada?'—':fmtMin(m)}</span>}
        </td>
        <td style={{...td,fontFamily:'monospace',fontWeight:800,fontSize:12}}>
          <span onClick={(ev)=>{ev.stopPropagation();!terminada&&toggleUrgente(o)}} title="Click: alternar urgente">
            {o.urgente?'⚡':''}#{o.folio}
          </span>
        </td>
        <td style={{...td,fontSize:12}} title={o.modalidad_entrega==='despacho'?'Despacho a domicilio':'Retiro cliente'}>
          {o.modalidad_entrega==='despacho'?'🚚':'🏪'}
        </td>
        {sucSel==='todas'&&<td style={{...td,fontSize:10.5,color:'#767A83'}}>{nomSuc(o.sucursal_codigo).replace('Sucursal ','')}</td>}
        <td style={{...td,maxWidth:140,overflow:'hidden',textOverflow:'ellipsis',fontSize:11.5}}>
          {o.cliente_nombre||<span style={{color:'#C9CDD4'}}>—</span>}
          {o.tipo_entrega==='programada'&&o.modalidad_entrega!=='despacho'&&o.bsale_doc_type!=='cotizacion'&&
            <span style={{fontSize:9,color:'#6941C6',fontWeight:900,display:'inline-block',marginTop:1,
              background:'#6941C612',border:'1px solid #6941C635',borderRadius:5,padding:'1px 6px'}}>
              🛍 RETIRO PROGRAMADO — el cliente viene a buscar</span>}
          {o.bsale_doc_type==='cotizacion'&&o.cotizacion_editada&&
            <span style={{fontSize:9,color:'#fff',fontWeight:900,display:'inline-block',marginTop:1,
              background:'#B42318',borderRadius:5,padding:'1px 6px'}}>⚠ EDITADA EN BSALE</span>}
          {Array.isArray(o.entregas_parciales)&&o.entregas_parciales.length>0&&o.estado==='lista'&&
            <span style={{fontSize:9,color:'#7F56D9',fontWeight:900,display:'block',marginTop:1}}>
              🔄 ENTREGA POR ZONAS · {o.entregas_parciales.length}/2</span>}
          {o.tiene_segunda&&<span style={{fontSize:9,color:'#B25000',fontWeight:800,display:'block',
            background:'#B25E0918',borderRadius:5,padding:'1px 5px',marginTop:1,width:'fit-content'}}>
            ⚠ Incluye productos de segunda selección</span>}
          {o.estado==='despachada'
            ?<span style={{fontSize:9.5,color:o.retira_cliente?'#1E7A44':o.transporte_externo?'#B25000':'#7F56D9',fontWeight:800,display:'block'}}>
               {o.retira_cliente?'🙋':o.transporte_externo?'🚛':'🚚'} guía {o.guia_numero||'—'}
               {o.retira_cliente?' · retira el cliente — falta la guía firmada'
                 :o.transporte_externo&&o.externo_empresa?` · ${o.externo_empresa}`:o.chofer_nombre?` · ${o.chofer_nombre}`:''}
               {o.transporte_externo&&!o.retiro_comprobante_url&&<span style={{color:'#B25E09'}}> · sin retiro firmado</span>}
             </span>
            :esProg&&o.modalidad_entrega==='despacho'&&(o.despacho_registrado_at
            ?<span style={{fontSize:9.5,color:'#767A83',display:'block'}}>{o.despacho_comuna||o.despacho_direccion||''}</span>
            :<span style={{fontSize:9,color:'#B25E09',fontWeight:800,display:'block'}}>⏳ sin datos de despacho</span>)}
        </td>
        <td style={{...td,textAlign:'right',fontWeight:700,fontSize:11.5}}>{o.total_items}<span style={{color:'#C9CDD4'}}>/</span>{Number(o.total_unidades)}</td>
        <td style={td}><span style={{fontSize:9,fontWeight:800,color:e.c,background:e.c+'15',padding:'2px 7px',borderRadius:10}}>{e.l}</span></td>
        <td style={{...td,textAlign:'right'}}>
          {!terminada&&o.estado==='pendiente'&&<span style={{display:'inline-flex',gap:4}}>
            {o.tipo_entrega!=='programada'&&
              <button style={btMini('#6941C615','#6941C6')} title="Programar entrega"
                onClick={(ev)=>{ev.stopPropagation();setProgEdit({ordenId:o.id,fecha:hoyISO(),modalidad:o.modalidad_entrega})}}>📅</button>}
            <button style={btMini('#175CD3','#fff')} disabled={busy}
              onClick={(ev)=>{ev.stopPropagation();tomar(o)}}>🏃</button>
          </span>}
          {terminada&&o.pdf_url&&<a href={o.pdf_url} target="_blank" rel="noreferrer" onClick={ev=>ev.stopPropagation()} style={{fontSize:11,color:'#175CD3',fontWeight:700}}>📄</a>}
        </td>
      </tr>
    )
  }

  return (
    <div>
      {/* Barra superior */}
      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:10,flexWrap:'wrap'}}>
        <div style={css.t1}>🛒 Picking</div>
        <span style={{display:'inline-flex',alignItems:'center',gap:5,fontSize:9,fontWeight:800,color:'#1E7A44',
          background:'#1E7A4412',padding:'3px 9px',borderRadius:20}}>
          <span style={{width:6,height:6,borderRadius:3,background:'#1E7A44'}}/> EN VIVO
        </span>
        <div style={{display:embebido?'none':'inline-flex',background:'#F4F5F7',borderRadius:9,padding:2}}>
          {[['cola','Cola'],['respaldos','Respaldos'],['reporte','Reporte'],['rendiciones','💰 Rendiciones'],['pantalla','📺 Pantalla']].map(([k,l])=>(
            <button key={k} onClick={()=>setTabVista(k)}
              style={{padding:'5px 14px',borderRadius:7,border:'none',fontSize:12,fontWeight:700,cursor:'pointer',
                background:tabVista===k?'#fff':'transparent',color:tabVista===k?'#1C1C1E':'#767A83',
                boxShadow:tabVista===k?'0 1px 3px rgba(0,0,0,0.1)':'none'}}>{l}</button>
          ))}
        </div>
        {(esCD||sucPropia)&&(
          sucPropia
          ? <span title="Tu vista está limitada a la ubicación con la que entraste al WMS — para cambiarla, vuelve al selector de ubicación"
              style={{display:'inline-flex',alignItems:'center',gap:6,padding:'6px 12px',borderRadius:9,
                background:'#EAF3DE',border:'1px solid #B7D89C',fontSize:12,fontWeight:800,color:'#3B6D11'}}>
              📍 {(sucsTienda.find(s=>s.codigo===sucPropia)?.nombre)||sucPropia} <span style={{fontSize:10,opacity:0.7}}>🔒</span>
            </span>
          : <select value={sucSel} onChange={e=>setSucSel(e.target.value)} style={{...css.select,width:150,padding:'6px 10px'}}>
            <option value="todas">Todas las tiendas</option>
            {sucsTienda.map(s=><option key={s.codigo} value={s.codigo}>{s.nombre}</option>)}
          </select>
        )}
        <div style={{marginLeft:'auto',display:'flex',gap:12,fontSize:11,color:'#6E6E73',fontWeight:700}}>
          <span>⏳ {inmediatas.filter(o=>o.estado==='pendiente').length}</span>
          <span>🏃 {activasAll.filter(o=>o.estado==='asignada'||o.estado==='en_picking').length}</span>
          <span>📦 {activasAll.filter(o=>o.estado==='lista').length}</span>
          <span>✅ {entregadasHoy.length}{promEntrega!=null?` · ${fmtMin(promEntrega)}`:''}</span>
        </div>
      </div>
      {msg&&<div style={{padding:'7px 12px',borderRadius:8,background:msg.startsWith('✅')||msg.startsWith('📅')||msg.startsWith('⚡')?'#1E7A4415':'#B25E0915',
        color:msg.startsWith('✅')||msg.startsWith('📅')||msg.startsWith('⚡')?'#248A3D':'#C93400',fontSize:12,fontWeight:600,marginBottom:8}}>{msg}</div>}

      {/* Modal seleccion de pickeador (asignacion por boleta) */}
      {desistirSel&&(
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:9000,display:'flex',alignItems:'center',justifyContent:'center',padding:16}}
          onClick={()=>setDesistirSel(null)}>
          <div style={{background:'#fff',borderRadius:16,padding:20,width:'100%',maxWidth:440}} onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:14,fontWeight:800,marginBottom:2}}>🚫 Desistimiento del cliente</div>
            <div style={{fontSize:11.5,color:'#767A83',marginBottom:12}}>
              #{desistirSel.folio} · {desistirSel.cliente_nombre||'Sin cliente'} — elige qué pasa con la orden
            </div>
            {desistirSel.tipo_entrega==='inmediata'&&
            <button disabled={busy} onClick={desistirADespacho}
              style={{display:'block',width:'100%',textAlign:'left',padding:'12px 14px',marginBottom:8,
                borderRadius:12,border:'1.5px solid #6941C640',background:'#6941C608',cursor:'pointer',
                fontSize:13,fontWeight:700,color:'#1C1C1E'}}>
              🚚 Desiste de esperar la entrega — pasar a POR DESPACHAR
              <span style={{display:'block',fontSize:10.5,fontWeight:600,color:'#767A83',marginTop:2}}>
                La orden sigue viva: se reclasifica como despacho programado</span>
            </button>}
            {MOTIVOS_DESIST.map(m=>(
              <button key={m.k} disabled={busy} onClick={()=>desistir(m.k, desistDetalle)}
                style={{display:'block',width:'100%',textAlign:'left',padding:'12px 14px',marginBottom:8,
                  borderRadius:12,border:'1.5px solid #E0457B40',background:'#E0457B08',cursor:'pointer',
                  fontSize:13,fontWeight:700,color:'#1C1C1E'}}>
                {m.e} {m.l}
              </button>
            ))}
            <input value={desistDetalle} onChange={e=>setDesistDetalle(e.target.value)}
              placeholder="Detalle opcional (ej: cambia a puerta 80x200, vuelve el sábado…)"
              style={{width:'100%',padding:'9px 12px',border:'1px solid #D8D8DE',borderRadius:9,fontSize:12.5,marginTop:2}}/>
            <div style={{fontSize:10.5,color:'#767A83',marginTop:8}}>
              Se registra quién lo marcó y cuándo. La boleta/NC se gestiona en el POS según el SOP de postventa.
            </div>
            <button onClick={()=>setDesistirSel(null)}
              style={{marginTop:10,width:'100%',padding:'9px 0',borderRadius:10,border:'none',
                background:'#F4F5F7',fontSize:12.5,fontWeight:700,cursor:'pointer'}}>Cancelar</button>
          </div>
        </div>
      )}
      {reversarSel&&(
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:9000,display:'flex',alignItems:'center',justifyContent:'center',padding:16}}
          onClick={()=>setReversarSel(null)}>
          <div style={{background:'#fff',borderRadius:16,padding:20,width:'100%',maxWidth:460}} onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:14,fontWeight:800,marginBottom:2}}>↩️ Reversar entrega</div>
            <div style={{fontSize:11.5,color:'#767A83',marginBottom:12}}>
              #{reversarSel.folio} · {reversarSel.receptor_nombre||reversarSel.cliente_nombre||'Sin cliente'} — firmó la recepción pero no puede llevarse el pedido
            </div>
            <button disabled={busy} onClick={reversarADespacho}
              style={{display:'block',width:'100%',textAlign:'left',padding:'12px 14px',marginBottom:8,
                borderRadius:12,border:'1.5px solid #6941C640',background:'#6941C608',cursor:'pointer',
                fontSize:13,fontWeight:700,color:'#1C1C1E'}}>
              🚚 No le da la capacidad — agendar DESPACHO
              <span style={{display:'block',fontSize:10.5,fontWeight:600,color:'#767A83',marginTop:2}}>
                Vuelve LISTA a la bandeja POR DESPACHAR — el picking se conserva</span>
            </button>
            <button disabled={busy||!reversaNC.trim()} onClick={reversarAnular}
              style={{display:'block',width:'100%',textAlign:'left',padding:'12px 14px',marginBottom:8,
                borderRadius:12,border:'1.5px solid #B4231840',background:reversaNC.trim()?'#B4231808':'#F7F7F9',
                cursor:reversaNC.trim()?'pointer':'not-allowed',fontSize:13,fontWeight:700,
                color:reversaNC.trim()?'#1C1C1E':'#AEAEB2'}}>
              ⛔ Cliente anula la compra{reversaNC.trim()?'':' — registra la NC primero'}
              <span style={{display:'block',fontSize:10.5,fontWeight:600,color:'#767A83',marginTop:2}}>
                Requiere la Nota de Crédito emitida en el POS</span>
            </button>
            <input value={reversaNC} onChange={e=>setReversaNC(e.target.value)}
              placeholder="N° Nota de Crédito (obligatorio para anular) *"
              style={{width:'100%',padding:'9px 12px',border:'1.5px solid #B4231840',borderRadius:9,fontSize:12.5,marginTop:2,background:'#FFFBFB'}}/>
            <input value={reversaDetalle} onChange={e=>setReversaDetalle(e.target.value)}
              placeholder="Detalle opcional (ej: vuelve el sábado con camioneta…)"
              style={{width:'100%',padding:'9px 12px',border:'1px solid #D8D8DE',borderRadius:9,fontSize:12.5,marginTop:8}}/>
            <div style={{fontSize:10.5,color:'#767A83',marginTop:8}}>
              Se registra quién reversó y cuándo. El comprobante firmado original queda como respaldo histórico.
            </div>
            <button onClick={()=>setReversarSel(null)}
              style={{marginTop:10,width:'100%',padding:'9px 0',borderRadius:10,border:'none',
                background:'#F4F5F7',fontSize:12.5,fontWeight:700,cursor:'pointer'}}>Cancelar</button>
          </div>
        </div>
      )}
      {pickerSel&&(()=>{
        const cand = trabsDeSuc(pickerSel.orden.sucursal_codigo)
        const lista = cand.length?cand:trabs
        return (
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:9000,display:'flex',alignItems:'center',justifyContent:'center',padding:16}}
          onClick={()=>setPickerSel(null)}>
          <div style={{background:'#fff',borderRadius:16,padding:20,width:'100%',maxWidth:420,maxHeight:'80vh',overflowY:'auto'}} onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:14,fontWeight:800,marginBottom:2}}>
              {pickerSel.mixtaFase?('✍️ ¿Quién pickeó '+(pickerSel.mixtaFase==='bodega'?'ZONA BODEGA · PRIMERA':'ZONA SEGUNDA / DESCONT.')+'?')
                :pickerSel.alCerrar?'✍️ ¿Quién hizo este picking?'
                :pickerSel.reasignar?'🔄 Cambiar pickeador':'👤 Registrar pickeador'}
            </div>
            {pickerSel.alCerrar&&(
              <div style={{fontSize:11,fontWeight:700,color:'#B36B00',background:'#B25E0912',
                border:'1px solid #B25E0930',borderRadius:8,padding:'6px 9px',margin:'6px 0 4px'}}>
                Obligatorio para cerrar: al elegir, la orden queda LISTA para entrega.
              </div>
            )}
            <div style={{fontSize:11.5,color:'#767A83',marginBottom:14}}>
              #{pickerSel.orden.folio} · {pickerSel.orden.cliente_nombre||'Sin cliente'}
              {pickerSel.reasignar&&pickerSel.orden.pickeador_nombre?` · actual: ${pickerSel.orden.pickeador_nombre}`:''}
            </div>
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}>
              {lista.map(t=>{
                const actual = pickerSel.reasignar&&t.id===pickerSel.orden.pickeador_id
                return (
                <button key={t.id} disabled={busy||actual} onClick={()=>asignarPicker(t)}
                  style={{padding:'14px 10px',borderRadius:12,border:actual?'2px solid #6941C6':'1px solid #E5E7EB',
                    background:actual?'#6941C610':'#FAFAFC',cursor:actual?'default':'pointer',textAlign:'center',
                    fontSize:13,fontWeight:700,color:'#1C1C1E',opacity:busy?0.6:1}}>
                  🏃 {t.nombre} {t.apellido||''}
                  {actual&&<div style={{fontSize:9.5,color:'#6941C6',fontWeight:800,marginTop:2}}>ACTUAL</div>}
                </button>)
              })}
              {!lista.length&&<div style={{gridColumn:'1/-1',textAlign:'center',padding:20,color:'#767A83',fontSize:12}}>Sin trabajadores registrados para esta sucursal</div>}
            </div>
            <div style={{display:'flex',justifyContent:'flex-end',marginTop:14}}>
              <Bt v="gry" sm onClick={()=>setPickerSel(null)}>Cancelar</Bt>
            </div>
          </div>
        </div>)
      })()}

      {/* Modal programar entrega */}
      {progEdit&&(
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:9000,display:'flex',alignItems:'center',justifyContent:'center',padding:16}}
          onClick={()=>setProgEdit(null)}>
          <div style={{background:'#fff',borderRadius:16,padding:20,width:'100%',maxWidth:360}} onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:14,fontWeight:800,marginBottom:10}}>📅 Programar entrega</div>
            <div style={{fontSize:11,fontWeight:700,color:'#6E6E73',marginBottom:4}}>Fecha tentativa de entrega</div>
            <input type="date" value={progEdit.fecha} min={hoyISO()}
              onChange={e=>setProgEdit({...progEdit,fecha:e.target.value})}
              style={{...css.input,width:'100%',marginBottom:12}}/>
            <div style={{fontSize:11,fontWeight:700,color:'#6E6E73',marginBottom:4}}>Modalidad</div>
            <div style={{display:'flex',gap:8,marginBottom:16}}>
              {[['retiro','🏪 Retiro cliente'],['despacho','🚚 Despacho a domicilio']].map(([m,l])=>(
                <button key={m} onClick={()=>setProgEdit({...progEdit,modalidad:m})}
                  style={{flex:1,padding:'9px 0',borderRadius:10,border:'none',fontSize:12,fontWeight:700,cursor:'pointer',
                    background:progEdit.modalidad===m?'#16213E':'#F4F5F7',color:progEdit.modalidad===m?'#fff':'#6E6E73'}}>{l}</button>
              ))}
            </div>
            <div style={{display:'flex',gap:8,justifyContent:'flex-end'}}>
              <Bt v="gry" sm onClick={()=>setProgEdit(null)}>Cancelar</Bt>
              <Bt v="pri" sm onClick={guardarProgramacion}>Guardar</Bt>
            </div>
          </div>
        </div>
      )}

      {tabVista==='rendiciones'&&(()=>{
        if(rendLoad) return <div style={css.empty}>⏳ Cargando rendiciones…</div>
        // agrupar pendientes por chofer
        const porChofer = {}
        rendPend.forEach(o=>{
          const k = o.chofer_nombre||'(sin chofer)'
          ;(porChofer[k] = porChofer[k]||[]).push(o)
        })
        const grupos = Object.entries(porChofer).sort((a,b)=>b[1].length-a[1].length)
        const totalPend = rendPend.reduce((s,o)=>s+Number(o.despacho_valor||0),0)
        return (<>
          <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:10,flexWrap:'wrap'}}>
            <span style={{fontSize:13,fontWeight:800}}>💰 Recaudación pendiente de rendir</span>
            <span style={{fontSize:11,fontWeight:800,color:totalPend?'#C93400':'#248A3D',
              background:totalPend?'#B4231810':'#1E7A4412',padding:'3px 10px',borderRadius:12}}>
              {totalPend?`${rendPend.length} despachos · ${fmtCLP(totalPend)}`:'Todo rendido ✓'}
            </span>
          </div>

          {grupos.length>0&&(
            <div style={{display:'flex',flexDirection:'column',gap:10,marginBottom:18}}>
              {grupos.map(([nom,ords])=>{
                const monto = ords.reduce((s,o)=>s+Number(o.despacho_valor||0),0)
                return (
                <div key={nom} style={{border:'1px solid #E5E7EB',borderRadius:10,overflow:'hidden'}}>
                  <div style={{padding:'8px 12px',background:'#FAFAFC',display:'flex',alignItems:'center',
                    justifyContent:'space-between',flexWrap:'wrap',gap:8}}>
                    <span style={{fontSize:12.5,fontWeight:800}}>🚛 {nom}
                      <span style={{marginLeft:8,fontSize:11,color:'#767A83',fontWeight:700}}>{ords.length} despacho{ords.length>1?'s':''}</span>
                    </span>
                    <span style={{display:'inline-flex',alignItems:'center',gap:10}}>
                      <span style={{fontSize:13,fontWeight:900,color:'#C93400'}}>{fmtCLP(monto)}</span>
                      <button style={{...btMini('#16213E','#fff'),padding:'6px 14px'}}
                        onClick={()=>setRendModal({choferNombre:nom,ordenes:ords,sel:new Set(ords.map(o=>o.id)),montoRecibido:String(monto),obs:''})}>
                        Registrar rendición
                      </button>
                    </span>
                  </div>
                  <table style={{width:'100%',borderCollapse:'collapse'}}>
                    <tbody>{ords.map(o=>(
                      <tr key={o.id}>
                        <td style={{...td,fontFamily:'monospace',fontWeight:800,width:90}}>#{o.folio}</td>
                        <td style={{...td,fontSize:11.5}}>{o.cliente_nombre||'—'}</td>
                        <td style={{...td,fontSize:11,color:'#767A83'}}>guía {o.guia_numero||'—'}</td>
                        <td style={{...td,fontSize:11,color:'#767A83'}}>{o.entregada_at?new Date(o.entregada_at).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'short'}):''}</td>
                        <td style={{...td,textAlign:'right',fontWeight:800}}>{fmtCLP(o.despacho_valor)}</td>
                      </tr>))}</tbody>
                  </table>
                </div>)
              })}
            </div>
          )}

          <div style={{fontSize:11,fontWeight:800,color:'#6E6E73',letterSpacing:'0.03em',margin:'0 2px 6px'}}>HISTORIAL DE RENDICIONES</div>
          <div style={{overflowX:'auto',border:'1px solid #E5E7EB',borderRadius:10}}>
            <table style={{width:'100%',borderCollapse:'collapse'}}>
              <thead><tr>
                <th style={th}>FECHA</th><th style={th}>CHOFER</th>
                <th style={{...th,textAlign:'right'}}>DESPACHOS</th>
                <th style={{...th,textAlign:'right'}}>ESPERADO</th>
                <th style={{...th,textAlign:'right'}}>RECIBIDO</th>
                <th style={{...th,textAlign:'right'}}>DIFERENCIA</th>
                <th style={th}>RECIBIÓ</th><th style={th}>OBS</th>
              </tr></thead>
              <tbody>
                {rendHist.length===0
                  ? <tr><td colSpan={8} style={{...td,textAlign:'center',padding:20,color:'#767A83'}}>Sin rendiciones registradas.</td></tr>
                  : rendHist.map(r=>{
                    const dif = Number(r.monto_recibido||0)-Number(r.monto_esperado||0)
                    return (
                    <tr key={r.id}>
                      <td style={{...td,fontSize:11}}>{new Date(r.creada_at).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'short'})}</td>
                      <td style={{...td,fontWeight:700}}>{r.chofer_nombre}</td>
                      <td style={{...td,textAlign:'right'}}>{r.num_despachos}</td>
                      <td style={{...td,textAlign:'right'}}>{fmtCLP(r.monto_esperado)}</td>
                      <td style={{...td,textAlign:'right',fontWeight:800}}>{fmtCLP(r.monto_recibido)}</td>
                      <td style={{...td,textAlign:'right',fontWeight:800,color:dif===0?'#248A3D':'#C93400'}}>
                        {dif===0?'✓':(dif>0?'+':'')+fmtCLP(dif).replace('$','$')}</td>
                      <td style={{...td,fontSize:11.5}}>{r.recibido_por||'—'}</td>
                      <td style={{...td,fontSize:11,color:'#767A83',whiteSpace:'normal',maxWidth:180}}>{r.obs||''}</td>
                    </tr>)})}
              </tbody>
            </table>
          </div>

          {rendModal&&(
            <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:9000,display:'flex',
              alignItems:'center',justifyContent:'center',padding:16}} onClick={()=>setRendModal(null)}>
              <div style={{background:'#fff',borderRadius:16,padding:20,width:'100%',maxWidth:480,maxHeight:'86vh',overflowY:'auto'}}
                onClick={e=>e.stopPropagation()}>
                <div style={{fontSize:14,fontWeight:800,marginBottom:2}}>💰 Rendición — {rendModal.choferNombre}</div>
                <div style={{fontSize:11.5,color:'#767A83',marginBottom:12}}>Marca los despachos cuya recaudación estás recibiendo.</div>
                {rendModal.ordenes.map(o=>{
                  const on = rendModal.sel.has(o.id)
                  return (
                  <label key={o.id} style={{display:'flex',alignItems:'center',gap:10,padding:'7px 10px',borderRadius:9,
                    background:on?'#1E7A4410':'#FAFAFC',border:`1px solid ${on?'#1E7A4440':'#E5E7EB'}`,marginBottom:6,cursor:'pointer'}}>
                    <input type="checkbox" checked={on} onChange={()=>{
                      setRendModal(m=>{
                        const sel = new Set(m.sel); on?sel.delete(o.id):sel.add(o.id)
                        const monto = m.ordenes.filter(x=>sel.has(x.id)).reduce((s,x)=>s+Number(x.despacho_valor||0),0)
                        return {...m, sel, montoRecibido:String(monto)}
                      })
                    }}/>
                    <span style={{fontFamily:'monospace',fontWeight:800,fontSize:12}}>#{o.folio}</span>
                    <span style={{flex:1,fontSize:11.5,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{o.cliente_nombre||'—'}</span>
                    <span style={{fontWeight:800,fontSize:12}}>{fmtCLP(o.despacho_valor)}</span>
                  </label>)
                })}
                <div style={{display:'flex',gap:10,margin:'12px 0 10px',alignItems:'flex-end',flexWrap:'wrap'}}>
                  <div style={{flex:1,minWidth:150}}>
                    <div style={{fontSize:10.5,fontWeight:800,color:'#6E6E73',marginBottom:4}}>MONTO RECIBIDO ($) *</div>
                    <input type="number" min="0" value={rendModal.montoRecibido}
                      onChange={e=>setRendModal(m=>({...m,montoRecibido:e.target.value}))}
                      style={{...css.input,width:'100%',padding:'9px 10px',fontWeight:800,fontSize:14}}/>
                  </div>
                  <div style={{flex:1.4,minWidth:170}}>
                    <div style={{fontSize:10.5,fontWeight:800,color:'#6E6E73',marginBottom:4}}>OBSERVACIONES</div>
                    <input value={rendModal.obs} onChange={e=>setRendModal(m=>({...m,obs:e.target.value}))}
                      placeholder="Ej: faltan $5.000, cliente pagó con transferencia…"
                      style={{...css.input,width:'100%',padding:'9px 10px'}}/>
                  </div>
                </div>
                {(()=>{
                  const esperado = rendModal.ordenes.filter(o=>rendModal.sel.has(o.id)).reduce((s,o)=>s+Number(o.despacho_valor||0),0)
                  const dif = Number(rendModal.montoRecibido||0)-esperado
                  return dif!==0&&rendModal.montoRecibido!==''
                    ? <div style={{fontSize:11,fontWeight:800,color:'#C93400',marginBottom:10}}>
                        ⚠ Diferencia de {fmtCLP(Math.abs(dif))} {dif<0?'MENOS':'MÁS'} que lo esperado ({fmtCLP(esperado)}) — deja la razón en observaciones.
                      </div> : null
                })()}
                <div style={{display:'flex',gap:8,justifyContent:'flex-end'}}>
                  <Bt v="gry" sm onClick={()=>setRendModal(null)}>Cancelar</Bt>
                  <Bt v="pri" sm dis={busy} onClick={registrarRendicion}>
                    {busy?'Registrando…':`Confirmar recepción del dinero (${cu?.nombre||'yo'})`}</Bt>
                </div>
              </div>
            </div>
          )}
        </>)
      })()}

      {colaFull&&(()=>{
        // ── MODO TV BODEGA · tablero operativo: la cola y el picking, a lo grande ──
        // Columnas = estados de trabajo. Fuente y grilla se auto-ajustan a la carga.
        const cols=[
          ['POR TOMAR',   '📥', ordenes.filter(o=>o.estado==='pendiente'
            &&!(o.bsale_doc_type==='cotizacion'&&!o.despacho_registrado_at&&!o.pickeador_id)),  '#767A83'],
          ['ASIGNADAS',   '👤', ordenes.filter(o=>o.estado==='asignada'),   '#175CD3'],
          ['EN PICKING',  '🏃', ordenes.filter(o=>o.estado==='en_picking'), '#B25E09'],
          ['LISTAS',      '✅', ordenes.filter(o=>o.estado==='lista'),      '#1E7A44'],
        ]
        const total=cols.reduce((a,[,,l])=>a+l.length,0)
        // escala global: con poca carga las tarjetas son gigantes; con mucha, compactas
        const g = total>40?0.62 : total>26?0.74 : total>14?0.88 : 1
        const gx=(n)=>Math.round(n*g)
        const minCol=(o)=>Math.max(0,Math.round((reloj-new Date(o.recibida_at).getTime())/60000))
        const semaf=(m)=>m>=30?'#FF453A':m>=15?'#FFD60A':'#1E7A44'
        const nom1=(n)=>{const t=(n||'').trim().split(/\s+/)[0]||'';return t.charAt(0).toUpperCase()+t.slice(1).toLowerCase()}
        return (
          <div style={{position:'fixed',inset:0,zIndex:9600,display:'flex',flexDirection:'column',gap:gx(16),
            background:'radial-gradient(circle at 20% 0%, #223058 0%, #16213E 55%, #08061a 100%)',padding:'22px 26px'}}>
            {/* cabecera */}
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:14,
              paddingBottom:gx(12),borderBottom:'1px solid rgba(255,255,255,0.1)'}}>
              <div style={{display:'flex',alignItems:'center',gap:gx(16)}}>
                <div style={{fontSize:gx(30),fontWeight:900,color:'#fff'}}>🖥 TABLERO DE BODEGA</div>
                <div style={{fontSize:gx(16),fontWeight:700,color:'rgba(255,255,255,0.5)'}}>
                  {sucSel==='todas'?'Todas las tiendas':nomSuc(sucSel)} · {total} órdenes en juego
                </div>
              </div>
              <div style={{display:'flex',alignItems:'center',gap:gx(16)}}>
                <div style={{fontSize:gx(30),fontWeight:900,color:'#fff',fontFamily:'ui-monospace,monospace'}}>
                  {new Date(reloj).toLocaleTimeString('es-CL',{hour:'2-digit',minute:'2-digit'})}
                </div>
                <button onClick={()=>setColaFull(false)}
                  style={{padding:'8px 16px',borderRadius:9,border:'1px solid rgba(255,255,255,0.25)',cursor:'pointer',
                    background:'rgba(255,255,255,0.08)',color:'#fff',fontSize:13,fontWeight:800}}>✕ Salir (ESC)</button>
              </div>
            </div>
            {/* 4 columnas de estados */}
            <div style={{flex:1,display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:gx(16),minHeight:0}}>
              {cols.map(([tit,ic,lista,c])=>(
                <div key={tit} style={{display:'flex',flexDirection:'column',minHeight:0,borderRadius:gx(16),
                  background:'rgba(255,255,255,0.045)',border:`1px solid ${c}44`,overflow:'hidden'}}>
                  <div style={{padding:`${gx(10)}px ${gx(14)}px`,borderBottom:`3px solid ${c}`,
                    background:`linear-gradient(90deg, ${c}30, transparent)`,
                    display:'flex',alignItems:'center',justifyContent:'space-between'}}>
                    <span style={{fontSize:gx(19),fontWeight:900,color:'#fff',letterSpacing:'0.05em'}}>{ic} {tit}</span>
                    <span style={{fontSize:gx(19),fontWeight:900,color:c,background:'rgba(255,255,255,0.12)',
                      padding:`${gx(1)}px ${gx(12)}px`,borderRadius:gx(20)}}>{lista.length}</span>
                  </div>
                  <div style={{flex:1,overflowY:'auto',padding:gx(10),display:'flex',flexDirection:'column',gap:gx(8)}}>
                    {lista.length===0&&<div style={{textAlign:'center',color:'rgba(255,255,255,0.16)',
                      fontSize:gx(18),fontWeight:800,padding:`${gx(24)}px 0`,letterSpacing:'0.08em'}}>VACÍO</div>}
                    {lista.map(o=>{const m=minCol(o);return(
                      <div key={o.id} style={{borderRadius:gx(12),padding:`${gx(9)}px ${gx(12)}px`,
                        background:o.urgente?'rgba(255,69,58,0.14)':'rgba(255,255,255,0.06)',
                        border:o.urgente?'1.5px solid #FF453A':'1px solid rgba(255,255,255,0.1)'}}>
                        <div style={{display:'flex',alignItems:'baseline',justifyContent:'space-between',gap:8}}>
                          <span style={{fontFamily:'ui-monospace,monospace',fontWeight:900,fontSize:gx(30),
                            color:'#fff',lineHeight:1}}>{o.folio}{o.urgente?' ⚡':''}</span>
                          <span style={{fontSize:gx(16),fontWeight:900,color:semaf(m),whiteSpace:'nowrap'}}>{m}′</span>
                        </div>
                        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,marginTop:gx(4)}}>
                          <span style={{fontSize:gx(14),fontWeight:700,color:'rgba(255,255,255,0.55)',
                            overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
                            {o.modalidad_entrega==='despacho'?'🚚':'🏬'} {nom1(o.cliente_nombre)||'—'}
                          </span>
                          {o.tipo_entrega==='programada'&&
                            <span style={{fontSize:gx(11),fontWeight:900,whiteSpace:'nowrap',padding:`${gx(1)}px ${gx(7)}px`,
                              borderRadius:gx(7),color:'#0A0A14',
                              background:(o.bsale_doc_type==='pedido_web'||/p[aá]gina\s*web/i.test(o.vendedor_nombre||''))?'#64D2FF':'#BF5AF2'}}>
                              {(o.bsale_doc_type==='pedido_web'||/p[aá]gina\s*web/i.test(o.vendedor_nombre||''))?'🌐 WEB':'📦 POR DESPACHAR'}
                            </span>}
                          {o.pickeador_nombre&&<span style={{fontSize:gx(13),fontWeight:800,color:'#0A84FF',whiteSpace:'nowrap'}}>
                            👤 {nom1(o.pickeador_nombre)}</span>}
                        </div>
                      </div>
                    )})}
                  </div>
                </div>
              ))}
            </div>
            <div style={{textAlign:'center',fontSize:gx(12),color:'rgba(255,255,255,0.3)',fontWeight:600}}>
              Actualización automática en vivo · semáforo de espera: verde &lt;15′ · amarillo 15–30′ · rojo ≥30′
            </div>
          </div>
        )
      })()}

      {tabVista==='pantalla'&&(()=>{
        // Pantalla publica corporativa para el cliente en sala. Solo RETIRO
        // (un despacho a domicilio no tiene cliente esperando en tienda).
        // Privacidad: folio + primer nombre. Nunca RUT ni nombre completo.
        const deRetiro = ordenes.filter(o=>o.modalidad_entrega!=='despacho')
        const primerNombre = (n)=>{
          const t=(n||'').trim(); if(!t) return ''
          const p=t.split(/\s+/)[0]
          return p.charAt(0).toUpperCase()+p.slice(1).toLowerCase()
        }
        // EN PREPARACIÓN: solo entregas INMEDIATAS (cliente presente en tienda).
        // Los pedidos web con retiro (programada/retiro) NO se muestran mientras se
        // preparan — nadie los espera en el mesón — pero SÍ aparecen en LISTO PARA
        // RETIRAR cuando quedan listos, para el cliente que llega avisado.
        const preparando = deRetiro.filter(o=>o.tipo_entrega!=='programada'
          && ['pendiente','asignada','en_picking'].includes(o.estado))
        const listas = deRetiro.filter(o=>o.estado==='lista')
        const F = pantallaFull
        const esc = F?1:0.62                       // factor de escala fuera de pantalla completa
        const px = (n)=>Math.round(n*esc)

        const columna = (titulo, ic, lista, color, destacada)=>(
          <div style={{flex:destacada?1.15:1,minWidth:px(360),display:'flex',flexDirection:'column',
            background:'rgba(255,255,255,0.04)',borderRadius:px(22),overflow:'hidden',
            border:`1px solid ${destacada?color+'55':'rgba(255,255,255,0.08)'}`,
            boxShadow:destacada?`0 0 ${px(60)}px ${color}22`:'none'}}>
            <div style={{padding:`${px(16)}px ${px(24)}px`,background:`linear-gradient(90deg, ${color}28, transparent)`,
              borderBottom:`2px solid ${color}`,display:'flex',alignItems:'center',justifyContent:'space-between',gap:12}}>
              <span style={{fontSize:px(26),fontWeight:900,color:'#fff',letterSpacing:'0.06em',display:'flex',alignItems:'center',gap:px(12)}}>
                <span style={{fontSize:px(30)}}>{ic}</span>{titulo}
              </span>
              <span style={{fontSize:px(24),fontWeight:900,color,background:'rgba(255,255,255,0.1)',
                minWidth:px(52),textAlign:'center',padding:`${px(3)}px ${px(16)}px`,borderRadius:px(30)}}>{lista.length}</span>
            </div>
            {(()=>{ // escala por densidad: más pedidos → tarjetas y fuente más compactas
              const k=lista.length
              window.__pkCS = k>28?0.58 : k>18?0.72 : k>10?0.86 : 1
              return null })()}
            <div style={{flex:1,padding:px(20),display:'grid',gap:px(12),alignContent:'flex-start',
              gridTemplateColumns:`repeat(auto-fill, minmax(${Math.round(px(170)*(window.__pkCS||1))}px, 1fr))`,
              minHeight:F?'58vh':190,overflowY:'auto'}}>
              {lista.length===0
                ? <div style={{width:'100%',textAlign:'center',color:'rgba(255,255,255,0.18)',
                    fontSize:px(30),fontWeight:800,padding:`${px(44)}px 0`,letterSpacing:'0.1em'}}>
                    {destacada?'SIN PEDIDOS LISTOS':'SIN PEDIDOS EN COLA'}
                  </div>
                : lista.map(o=>(
                  <div key={o.id} className={destacada?'pk-listo':''}
                    style={{background:destacada?`linear-gradient(145deg, ${color}, #1F9B49)`:'rgba(255,255,255,0.07)',
                      border:destacada?'none':'1px solid rgba(255,255,255,0.12)',
                      borderRadius:px(16),padding:`${Math.round(px(14)*(window.__pkCS||1))}px ${Math.round(px(18)*(window.__pkCS||1))}px`,textAlign:'center',
                      boxShadow:destacada?`0 ${px(8)}px ${px(28)}px ${color}44`:'none'}}>
                    <div style={{fontFamily:'ui-monospace,SFMono-Regular,monospace',fontWeight:900,
                      fontSize:Math.round(px(destacada?60:44)*(window.__pkCS||1)),lineHeight:1,
                      color:destacada?'#fff':'rgba(255,255,255,0.82)',
                      textShadow:destacada?'0 2px 12px rgba(0,0,0,0.28)':'none'}}>{o.folio}</div>
                    {primerNombre(o.cliente_nombre)&&
                      <div style={{fontSize:Math.round(px(17)*(window.__pkCS||1)),fontWeight:700,marginTop:px(4),letterSpacing:'0.04em',
                        color:destacada?'rgba(255,255,255,0.92)':'rgba(255,255,255,0.5)'}}>
                        {primerNombre(o.cliente_nombre)}</div>}
                  </div>
                ))}
            </div>
          </div>
        )

        return (
          <div style={F
            ? {position:'fixed',inset:0,zIndex:9500,overflow:'hidden',
               background:'radial-gradient(circle at 20% 0%, #24243e 0%, #0f0c29 55%, #08061a 100%)',
               padding:'26px 32px',display:'flex',flexDirection:'column',gap:20}
            : {borderRadius:20,overflow:'hidden',
               background:'radial-gradient(circle at 20% 0%, #24243e 0%, #0f0c29 55%, #08061a 100%)',
               padding:'18px 20px',display:'flex',flexDirection:'column',gap:14}}>
            <style>{`
              @keyframes pkPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.035)}}
              .pk-listo{animation:pkPulse 2.1s ease-in-out infinite}
              @keyframes pkGlow{0%,100%{opacity:0.45}50%{opacity:1}}
              .pk-dot{animation:pkGlow 1.6s ease-in-out infinite}
            `}</style>

            {/* Cabecera corporativa */}
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:16,flexWrap:'wrap',
              paddingBottom:px(16),borderBottom:'1px solid rgba(255,255,255,0.09)'}}>
              <div style={{display:'flex',alignItems:'center',gap:px(20)}}>
                {LOGO_B64&&<img src={LOGO_B64} alt="Outlet de Puertas"
                  style={{height:px(52),width:'auto',objectFit:'contain'}}/>}
                <div style={{width:2,height:px(46),background:BRAND_ORANGE,borderRadius:2}}/>
                <div>
                  <div style={{fontSize:px(30),fontWeight:900,color:'#fff',letterSpacing:'-0.01em',lineHeight:1.1}}>
                    Estado de tu pedido
                  </div>
                  <div style={{fontSize:px(15),color:'rgba(255,255,255,0.5)',fontWeight:600,marginTop:px(3),
                    display:'flex',alignItems:'center',gap:px(8)}}>
                    <span className="pk-dot" style={{width:px(8),height:px(8),borderRadius:px(4),background:'#34C759',display:'inline-block'}}/>
                    {sucSel==='todas'?'Todas las tiendas':nomSuc(sucSel)} · en vivo
                  </div>
                </div>
              </div>
              <div style={{display:'flex',alignItems:'center',gap:px(18)}}>
                <div style={{textAlign:'right'}}>
                  <div style={{fontSize:px(34),fontWeight:900,color:'#fff',fontFamily:'ui-monospace,monospace',lineHeight:1}}>
                    {new Date(reloj).toLocaleTimeString('es-CL',{hour:'2-digit',minute:'2-digit'})}
                  </div>
                  <div style={{fontSize:px(13),color:'rgba(255,255,255,0.45)',fontWeight:600,textTransform:'capitalize'}}>
                    {new Date(reloj).toLocaleDateString('es-CL',{weekday:'long',day:'numeric',month:'long'})}
                  </div>
                </div>
                <div style={{display:'flex',flexDirection:'column',gap:6}}>
                  <button onClick={()=>setPantallaSon(s=>!s)} title="Aviso sonoro al quedar un pedido listo"
                    style={{padding:'6px 12px',borderRadius:8,border:'1px solid rgba(255,255,255,0.16)',cursor:'pointer',
                      background:'rgba(255,255,255,0.06)',color:pantallaSon?'#34C759':'rgba(255,255,255,0.45)',
                      fontSize:11.5,fontWeight:800}}>{pantallaSon?'🔔 ON':'🔕 OFF'}</button>
                  <button onClick={()=>setPantallaFull(f=>!f)}
                    style={{padding:'6px 12px',borderRadius:8,border:'none',cursor:'pointer',
                      background:BRAND_ORANGE,color:'#fff',fontSize:11.5,fontWeight:800,whiteSpace:'nowrap'}}>
                    {F?'✕ Salir':'⛶ Pantalla completa'}</button>
                </div>
              </div>
            </div>

            {/* Columnas */}
            <div style={{display:'flex',gap:px(20),flexWrap:'wrap',flex:1,alignItems:'stretch'}}>
              {columna('EN PREPARACIÓN','⏳',preparando,'#FF9500',false)}
              {columna('LISTO PARA RETIRAR','✅',listas,'#34C759',true)}
            </div>

            {/* Pie corporativo */}
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,flexWrap:'wrap',
              paddingTop:px(12),borderTop:'1px solid rgba(255,255,255,0.09)'}}>
              <span style={{fontSize:px(16),fontWeight:700,color:'rgba(255,255,255,0.62)'}}>
                Cuando tu número aparezca en <b style={{color:'#34C759'}}>verde</b>, acércate al mostrador
              </span>
              <span style={{fontSize:px(14),fontWeight:800,color:BRAND_ORANGE,letterSpacing:'0.08em'}}>
                OUTLET DE PUERTAS
              </span>
            </div>
          </div>
        )
      })()}

      {tabVista==='cola'&&(
        loading?<div style={css.empty}>⏳ Cargando cola…</div>:(
        <div style={colaMax
          ? {position:'fixed',inset:0,zIndex:9550,background:'#F4F5F7',padding:10,
             display:'flex',gap:10,alignItems:'stretch',flexWrap:'wrap',overflowY:'auto'}
          : {display:'flex',gap:12,alignItems:'stretch',flexWrap:'wrap'}}>
          <div style={{flex:'1 1 470px',minWidth:390,border:'1px solid #E5E7EB',borderRadius:10,background:'#fff',
            maxHeight:colaMax?'calc(100vh - 20px)':'74vh',overflowY:'auto',overflowX:'auto'}}>
            {/* Bandejas — identidad visual fuerte por tipo de entrega */}
            <div style={{padding:'8px',background:'#FAFAFC',position:'sticky',top:0,zIndex:2,
              borderBottom:`3px solid ${bandeja==='enruta'?'#7F56D9':bandeja==='programada'?'#6941C6':'#175CD3'}`}}>
            <div style={{display:'flex',gap:6}}>
              {[['inmediata','⚡','ENTREGA INMEDIATA',inmediatas.length,'#175CD3',''],
                ['programada','🚚','POR DESPACHAR',programadas.length,'#6941C6',progVencidas?`${progVencidas} para hoy ⚠`:''],
                ['enruta','🚛','EN RUTA',enRutaCola.length,'#7F56D9',enRutaAtrasadas?`${enRutaAtrasadas} +8 días ⚠`:'']].map(([k,ic,l,n,c,extra])=>(
                <button key={k} onClick={()=>setBandeja(k)}
                  title={fueraPeriodo[k]?`${fueraPeriodo[k]} más fuera del período elegido`:undefined}
                  style={{flex:1,padding:'10px 6px',border:'none',borderRadius:10,cursor:'pointer',
                    display:'flex',alignItems:'center',justifyContent:'center',gap:8,
                    background:bandeja===k?c:'#EFEFF4',transition:'background 0.15s'}}>
                  <span style={{fontSize:16}}>{ic}</span>
                  <span style={{fontSize:11.5,fontWeight:900,letterSpacing:'0.03em',color:bandeja===k?'#fff':'#6E6E73'}}>{l}</span>
                  <span style={{fontSize:11.5,fontWeight:900,minWidth:22,padding:'1px 7px',borderRadius:10,
                    background:bandeja===k?'rgba(255,255,255,0.25)':'#fff',color:bandeja===k?'#fff':c}}>{n}</span>
                  {fueraPeriodo[k]>0&&<span style={{fontSize:9.5,fontWeight:800,color:bandeja===k?'rgba(255,255,255,0.8)':'#767A83'}}>+{fueraPeriodo[k]} fuera</span>}
                  {extra&&<span style={{fontSize:9.5,fontWeight:800,color:bandeja===k?'#FFD60A':'#B25E09'}}>{extra}</span>}
                </button>
              ))}
              <button onClick={()=>setFilSeg(f=>f==='todos'?'si':f==='si'?'no':'todos')}
                title="Filtro de segunda selección — clic para alternar: todas → solo 2ª → sin 2ª"
                style={{marginLeft:'auto',padding:'0 13px',borderRadius:9,cursor:'pointer',fontSize:11,fontWeight:900,
                  whiteSpace:'nowrap',transition:'background 0.15s',
                  border:filSeg==='todos'?'1.5px solid #E0C9A0':'none',
                  background:filSeg==='si'?'#B25E09':filSeg==='no'?'#1E7A44':'#FFF9EF',
                  color:filSeg==='todos'?'#B25000':'#fff'}}>
                {filSeg==='todos'?`⚠ 2ª SELECCIÓN · ${nSegundaTotal}`
                  :filSeg==='si'?'⚠ SOLO 2ª SELECCIÓN'
                  :'✓ SIN 2ª SELECCIÓN'}
              </button>
              <button onClick={()=>setColaMax(m=>!m)} title="Ampliar el espacio de trabajo a toda la pantalla (ESC para salir)"
                style={{padding:'0 14px',borderRadius:9,border:'none',cursor:'pointer',
                  background:colaMax?'#B25E09':'#175CD3',color:'#fff',fontSize:11.5,fontWeight:900,whiteSpace:'nowrap'}}>
                {colaMax?'✕ REDUCIR':'⛶ AMPLIAR'}
              </button>
              <button onClick={()=>setColaFull(true)} title="Tablero de bodega en pantalla completa (ESC para salir)"
                style={{padding:'0 14px',borderRadius:9,border:'none',cursor:'pointer',
                  background:'#16213E',color:'#fff',fontSize:11.5,fontWeight:900,whiteSpace:'nowrap'}}>
                🖥 MODO TV
              </button>
            </div>
            {/* BUSCADOR DE COLA — filtra la bandeja visible; Enter abre el único resultado */}
            <div style={{display:'flex',gap:6,alignItems:'center',marginTop:6}}>
              <div style={{position:'relative',flex:1,display:'flex',alignItems:'center'}}>
                <span style={{position:'absolute',left:10,fontSize:12,pointerEvents:'none',opacity:0.55}}>🔍</span>
                <input value={colaTxt} onChange={e=>setColaTxt(e.target.value)}
                  onKeyDown={e=>{
                    if(e.key==='Escape'){ e.stopPropagation(); setColaTxt('') }
                    if(e.key==='Enter'&&activas.length===1){ setSelId(activas[0].id) }
                  }}
                  placeholder="Buscar en la bandeja — folio, cliente, RUT, guía, dirección…"
                  style={{...css.input,width:'100%',padding:'7px 30px 7px 28px',fontSize:12,
                    border:`1.5px solid ${busq?(bandeja==='programada'?'#6941C6':'#175CD3'):'#E5E7EB'}`,
                    background:busq?'#fff':'#F7F7FA'}}/>
                {colaTxt&&(
                  <button onClick={()=>setColaTxt('')} title="Limpiar la búsqueda (ESC)"
                    style={{position:'absolute',right:6,border:'none',background:'transparent',cursor:'pointer',
                      fontSize:13,fontWeight:900,color:'#767A83',lineHeight:1,padding:'2px 4px'}}>✕</button>
                )}
              </div>
              {/* Período: emisión en Inmediata y Por despachar · salida en En ruta */}
              <div title={bandeja==='enruta'?'Filtra por fecha de salida a ruta':'Filtra por fecha de emisión del documento'}
                style={{display:'inline-flex',background:'#EFEFF4',borderRadius:8,padding:2,flexShrink:0}}>
                {[['todo','Todo'],['hoy','Hoy'],['7d','7 días'],['30d','30 días'],['rango','Rango']].map(([k,l])=>(
                  <button key={k} onClick={()=>setColaRango(k)}
                    style={{padding:'4px 8px',borderRadius:6,border:'none',fontSize:10.5,fontWeight:800,cursor:'pointer',
                      background:colaRango===k?'#fff':'transparent',color:colaRango===k?'#1C1C1E':'#767A83',whiteSpace:'nowrap'}}>{l}</button>
                ))}
              </div>
              {colaRango==='rango'&&(<span style={{display:'inline-flex',gap:4,alignItems:'center',flexShrink:0}}>
                <input type="date" value={colaD1} onChange={e=>setColaD1(e.target.value)} style={{...css.input,padding:'4px 6px',fontSize:11,width:128}}/>
                <input type="date" value={colaD2} onChange={e=>setColaD2(e.target.value)} style={{...css.input,padding:'4px 6px',fontSize:11,width:128}}/>
              </span>)}
              {busq&&(
                <span style={{fontSize:11,fontWeight:800,whiteSpace:'nowrap',
                  color:activas.length?(bandeja==='programada'?'#6941C6':'#175CD3'):'#B42318'}}>
                  {activas.length} {activas.length===1?'resultado':'resultados'}
                  {activas.length===1&&<span style={{color:'#767A83',fontWeight:700}}> · Enter para abrir</span>}
                  {!activas.length&&nOtraBandeja>0&&<span style={{color:'#B25E09'}}> · {nOtraBandeja} en la otra bandeja</span>}
                </span>
              )}
            </div>
            </div>
            <table style={{width:'100%',borderCollapse:'collapse'}}>
              <thead><tr>
                <th style={th}>{bandeja==='enruta'?'FUERA':bandeja==='programada'?'FECHA':'ESPERA'}</th><th style={th}>FOLIO</th><th style={{...th,width:30}}>MOD</th>
                {sucSel==='todas'&&<th style={th}>TIENDA</th>}
                <th style={th}>CLIENTE</th><th style={{...th,textAlign:'right'}}>ÍT/UDS</th>
                <th style={th}>ESTADO</th><th style={{...th,textAlign:'right'}}></th>
              </tr></thead>
              <tbody>
                {activas.map(o=>filaCola(o))}
                {!activas.length&&(
                  <tr><td colSpan={sucSel==='todas'?8:7} style={{...td,textAlign:'center',padding:'28px 0',color:'#767A83'}}>
                    {fueraPeriodo[bandeja]>0&&<div style={{marginBottom:8,fontSize:11,fontWeight:800,color:'#B25E09'}}>
                      {fueraPeriodo[bandeja]} fuera del período elegido ·{' '}
                      <span onClick={()=>setColaRango('todo')} style={{color:'#175CD3',cursor:'pointer'}}>ver todo</span></div>}
                    {busq
                      ? <>🔍 Sin coincidencias para <b style={{color:'#1C1C1E'}}>«{colaTxt.trim()}»</b> en esta bandeja
                          {otrasBandejas.length>0&&(
                            <div style={{marginTop:8,display:'flex',gap:6,justifyContent:'center',flexWrap:'wrap'}}>
                              {otrasBandejas.map(b=>(
                                <button key={b.k} onClick={()=>{ setBandeja(b.k); setColaRango('todo') }}
                                  style={{padding:'6px 14px',borderRadius:9,border:'none',cursor:'pointer',fontSize:11.5,fontWeight:900,
                                    background:b.c,color:'#fff'}}>
                                  {b.n} en {b.l} → ver
                                </button>
                              ))}
                            </div>)}
                          <div style={{marginTop:8,fontSize:11}}>
                            Buscá por folio, cliente, RUT, guía o dirección
                            {filSeg!=='todos'&&<> · ⚠ tenés activo el filtro de 2ª selección</>}
                            {sucSel!=='todas'&&<> · viendo solo {nomSuc(sucSel)}</>}
                          </div>
                        </>
                      : bandeja==='enruta'?'🚛 Nada en ruta — todos los despachos tienen su entrega acreditada'
                      : bandeja==='programada'?'📅 Sin entregas programadas':'🛒 Bandeja vacía — cada venta aparece aquí en menos de un minuto'}
                  </td></tr>
                )}
                {bandeja==='programada'&&esCD&&porConfirmar.length>0&&(<>
                  <tr onClick={()=>setVerPorConf(v=>!v)} style={{cursor:'pointer'}}>
                    <td colSpan={sucSel==='todas'?8:7}
                      style={{...th,fontSize:9.5,paddingTop:10,paddingBottom:8,color:'#8A6116',background:'#FFF9EF'}}>
                      📋 COTIZACIONES SIN REGISTRO EN COMERCIAL · {porConfirmar.length}
                      <span style={{fontWeight:600,textTransform:'none',letterSpacing:0,marginLeft:8}}>
                        invisibles para la operación hasta que el vendedor las registre en Despachos · 7+ días se anulan solas</span>
                      <span style={{float:'right',fontWeight:900}}>{busq?'🔍 resultados':verPorConf?'▲ plegar':'▼ ver'}</span>
                    </td></tr>
                  {(verPorConf||!!busq)&&porConfirmar.map(o=>filaCola(o))}
                </>)}
                {bandeja==='inmediata'&&(entregadasHoyV.length>0||anuladasV.length>0||desistidasV.length>0)&&(
                  <tr><td colSpan={sucSel==='todas'?8:7} style={{...th,fontSize:9,paddingTop:10}}>
                    TERMINADAS HOY · {entregadasHoyV.length} entregadas{anuladasV.length?` · ${anuladasV.length} anuladas`:''}{desistidasV.length?` · ${desistidasV.length} desistidas`:''}</td></tr>
                )}
                {bandeja==='inmediata'&&entregadasHoyV.slice(0,15).map(o=>filaCola(o,true))}
                {bandeja==='inmediata'&&anuladasV.slice(0,8).map(o=>filaCola(o,true))}
                {bandeja==='inmediata'&&desistidasV.slice(0,8).map(o=>filaCola(o,true))}
              </tbody>
            </table>
          </div>
          <div style={{flex:'1 1 490px',minWidth:410,border:'1px solid #E5E7EB',borderRadius:10,background:'#fff',
            maxHeight:colaMax?'calc(100vh - 20px)':undefined,overflowY:colaMax?'auto':undefined,
            maxHeight:'74vh',overflow:'hidden',background:'#fff'}}>
            {PanelOrden()}
          </div>
        </div>
      ))}

      {/* TAB RESPALDOS — conciliación documental de comprobantes firmados */}
      {/* 11-12-2026 (Christian Reyes): los despachos EN RUTA entran siempre como pendientes,
          de cualquier fecha: deben la guía firmada por el cliente (que cierra la entrega) y,
          si el transporte es externo, el retiro firmado por el transportista. El período
          filtra solo lo ya entregado. */}
      {tabVista==='respaldos'&&(()=>{
        if(respLoading||respData===null) return <div style={css.empty}>⏳ Cargando respaldos…</div>
        // filtros
        const txt = respTxt.trim().toLowerCase()
        const enRutaR = (o)=> o.estado==='despachada'
        // 24-11-2026 · Exento: orden entregada y archivada sin respaldo (cierre administrativo,
        // ej. marcha blanca LA). No se exige comprobante y no cuenta como pendiente.
        const exento = (o)=> !enRutaR(o) && !o.respaldo_firmado_url && !!o.archivada
        const sinFirma = (o)=> enRutaR(o) || (!o.respaldo_firmado_url && !o.archivada)
        // El retiro del transportista se exige mientras el despacho está en ruta; con la
        // guía firmada por el cliente la entrega ya está acreditada.
        const sinRetiro = (o)=> enRutaR(o) && !!o.transporte_externo && !o.retiro_comprobante_url
        const pendiente = (o)=> sinFirma(o) || sinRetiro(o)
        let filas = respData.filter(o=>{
          if(respEstado==='pendientes'&&!pendiente(o)) return false
          if(respEstado==='enruta'&&!enRutaR(o)) return false
          if(respEstado==='retiro'&&!sinRetiro(o)) return false
          if(respEstado==='con'&&!o.respaldo_firmado_url) return false
          if(respEstado==='exentos'&&!exento(o)) return false
          if(txt){
            const blob = `${o.folio} ${o.cliente_nombre||''} ${o.cliente_rut||''} ${o.receptor_nombre||''} ${o.guia_numero||''} ${o.chofer_nombre||''} ${o.externo_empresa||''}`.toLowerCase()
            if(!blob.includes(txt)) return false
          }
          return true
        })
        // orden · FECHA = salida si está en ruta, entrega si ya se entregó
        const fRef = (o)=> enRutaR(o) ? (o.despachada_at||'') : (o.entregada_at||'')
        const {col,dir} = respSort
        const val = (o)=>{
          if(col==='respaldo') return o.respaldo_firmado_url?3:enRutaR(o)?0:(o.archivada?2:1)
          if(col==='retiro') return !o.transporte_externo?3:o.retiro_comprobante_url?2:enRutaR(o)?0:1
          if(col==='folio') return Number(o.folio)||o.folio
          if(col==='entregada_at') return fRef(o)
          return o[col]??''
        }
        filas = [...filas].sort((a,b)=>{
          const va=val(a), vb=val(b)
          const c = va<vb?-1:va>vb?1:0
          return dir==='asc'?c:-c
        })
        const nRuta = respData.filter(enRutaR).length
        const nRetiro = respData.filter(sinRetiro).length
        const pend = respData.filter(pendiente).length
        const nExe = respData.filter(exento).length
        const nCon = respData.filter(o=>!!o.respaldo_firmado_url).length
        const thSort = (label, c, extra={})=>(
          <th style={{...th,cursor:'pointer',userSelect:'none',...extra}}
            onClick={()=>setRespSort(s=>({col:c,dir:s.col===c&&s.dir==='asc'?'desc':'asc'}))}>
            {label}{col===c?(dir==='asc'?' ▲':' ▼'):''}
          </th>
        )
        const chip = (c,bg)=>({fontSize:10,fontWeight:800,color:c,background:bg,padding:'3px 9px',borderRadius:10,whiteSpace:'nowrap',textDecoration:'none'})
        const chipResp = (o)=> o.respaldo_firmado_url
          ? <a href={o.respaldo_firmado_url} target="_blank" rel="noreferrer" style={chip('#248A3D','#1E7A4415')}>
              ✓ {o.respaldo_firmado_at?new Date(o.respaldo_firmado_at).toLocaleDateString('es-CL'):'ver'}</a>
          : enRutaR(o)
          ? (()=>{ const d=diasDesde(o.despachada_at)
              return <span title="Falta la guía firmada por el cliente: con ella se cierra la entrega"
                style={chip(d>=8?'#B42318':d>=3?'#B25000':'#7F56D9', d>=8?'#B4231812':d>=3?'#B25E0912':'#7F56D912')}>
                ⏳ EN RUTA · {d==null?'—':d===0?'hoy':`${d}d`}</span> })()
          : exento(o)
          ? <span title={o.obs||'Orden archivada: respaldo no exigible'} style={{...chip('#6E6E73','#F4F5F7'),cursor:'help'}}>⊘ EXENTO</span>
          : <span style={chip('#C93400','#B4231812')}>⏳ PENDIENTE</span>
        const chipRetiro = (o)=> !o.transporte_externo
          ? <span style={{color:'#C9CDD4',fontSize:11}}>—</span>
          : o.retiro_comprobante_url
          ? <a href={o.retiro_comprobante_url} target="_blank" rel="noreferrer" title={RETIRO_TIPO_L(o.retiro_comprobante_tipo)}
              style={chip('#248A3D','#1E7A4415')}>✓ {o.retiro_comprobante_tipo==='guia_transportista'?'guía':o.retiro_comprobante_tipo==='hoja_picking'?'hoja':'comprobante'}</a>
          : enRutaR(o)
          ? <span style={chip('#B25000','#B25E0912')}>⏳ PENDIENTE</span>
          : <span title="Entregada con la guía firmada por el cliente: el retiro ya no se exige" style={{fontSize:10,color:'#767A83',cursor:'help'}}>no exigido</span>
        const transp = (o)=> o.retira_cliente ? '🙋 Retira el cliente'
          : o.transporte_externo ? `🚛 ${o.externo_empresa||'Externo'}${o.chofer_nombre?` · ${o.chofer_nombre}`:''}`
          : o.chofer_nombre ? `🚚 ${o.chofer_nombre}` : '—'
        const abrirCierre = (o)=> setRespModal({modo:'cierre', orden:o, file:null,
          receptor:o.receptor_nombre||o.despacho_receptor||o.cliente_nombre||'', rut:o.cliente_rut||'', fecha:''})
        const abrirRetiro = (o)=> setRespModal({modo:'retiro', orden:o, file:null,
          tipo:modoSuc(o.sucursal_codigo)==='guia'?'guia_transportista':'comprobante_erp'})
        const botonSubir = (o, grande=false)=>(
          <label style={{...btMini(pendiente(o)?'#16213E':'#F4F5F7', pendiente(o)?'#fff':'#6E6E73'),
            display:'inline-flex',alignItems:'center',justifyContent:'center',gap:6,cursor:'pointer',
            padding:grande?'11px 0':'5px 12px',width:grande?'100%':'auto',fontSize:grande?13:11}}>
            {subiendoResp===o.id?'⏳ Subiendo…':(o.respaldo_firmado_url?'↺ Reemplazar':(exento(o)?'📎 Adjuntar':'📷 Subir respaldo'))}
            <input type="file" accept="image/*,application/pdf" capture="environment" style={{display:'none'}}
              disabled={subiendoResp===o.id}
              onChange={e=>{const f=e.target.files?.[0]; e.target.value=''; if(f) subirRespaldo(o,f)}}/>
          </label>
        )
        const acciones = (o, grande=false)=> enRutaR(o)
          ? <span style={{display:'inline-flex',gap:6,justifyContent:'flex-end',width:grande?'100%':'auto'}}>
              {sinRetiro(o)&&<button onClick={()=>abrirRetiro(o)} title="Subir el documento que firmó el transportista al llevarse la carga"
                style={{...btMini('#B25E0915','#B25000'),padding:grande?'11px 10px':'5px 10px',flex:grande?1:'none'}}>🖋 Retiro</button>}
              <button onClick={()=>abrirCierre(o)} disabled={subiendoResp===o.id} title="Subir la guía firmada por el cliente: cierra la entrega"
                style={{...btMini('#16213E','#fff'),padding:grande?'11px 10px':'5px 10px',flex:grande?2:'none'}}>
                {subiendoResp===o.id?'⏳ Cerrando…':'📷 Guía firmada'}</button>
            </span>
          : botonSubir(o, grande)
        const vacio = txt
          ? <>🔍 Sin coincidencias para <b>«{respTxt.trim()}»</b>{respEstado!=='todos'&&<> con este filtro · <span onClick={()=>setRespEstado('todos')}
              style={{color:'#175CD3',cursor:'pointer',fontWeight:800}}>ver todos</span></>}
              <div style={{fontSize:11,marginTop:6}}>Busca en las entregas del período y en todos los despachos en ruta.</div></>
          : respEstado==='pendientes'?'✅ Todo respaldado — conciliación documental al día'
          : respEstado==='enruta'?'🚚 Nada en ruta — todos los despachos tienen su entrega acreditada'
          : respEstado==='retiro'?'✅ Todos los retiros de transportistas externos en ruta están firmados'
          : respEstado==='exentos'?'Sin exentos en el período'
          : 'Sin entregas en el período'
        const m = respModal
        const mO = m?.orden
        const mFSal = mO?.despachada_at ? fechaLocal(new Date(mO.despachada_at)) : undefined

        return (<>
          {/* Barra de control (responsive) */}
          <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',marginBottom:10}}>
            <div style={{display:'inline-flex',background:'#F4F5F7',borderRadius:9,padding:2}}
              title="El período filtra las entregas. Los despachos en ruta se muestran siempre, de cualquier fecha.">
              {[['hoy','Hoy'],['7d','7 días'],['30d','30 días'],['rango','Rango']].map(([k,l])=>(
                <button key={k} onClick={()=>setRespRango(k)}
                  style={{padding:'5px 11px',borderRadius:7,border:'none',fontSize:11.5,fontWeight:700,cursor:'pointer',
                    background:respRango===k?'#fff':'transparent',color:respRango===k?'#1C1C1E':'#767A83'}}>{l}</button>
              ))}
            </div>
            {respRango==='rango'&&(<span style={{display:'inline-flex',gap:6,alignItems:'center'}}>
              <input type="date" value={respD1} onChange={e=>setRespD1(e.target.value)} style={{...css.input,padding:'5px 8px',fontSize:11.5}}/>
              <input type="date" value={respD2} onChange={e=>setRespD2(e.target.value)} style={{...css.input,padding:'5px 8px',fontSize:11.5}}/>
              <Bt v="gry" sm onClick={cargarRespaldos}>Aplicar</Bt>
            </span>)}
            <div style={{display:'inline-flex',background:'#F4F5F7',borderRadius:9,padding:2,flexWrap:'wrap'}}>
              {[['todos',`Todos · ${respData.length}`],['pendientes',`⏳ Pendientes · ${pend}`],
                ...(nRuta||respEstado==='enruta'?[['enruta',`🚚 En ruta · ${nRuta}`]]:[]),
                ...(nRetiro||respEstado==='retiro'?[['retiro',`🖋 Sin retiro · ${nRetiro}`]]:[]),
                ['con',`✓ Con respaldo · ${nCon}`],
                ...(nExe||respEstado==='exentos'?[['exentos',`⊘ Exentos · ${nExe}`]]:[])].map(([k,l])=>(
                <button key={k} onClick={()=>setRespEstado(k)}
                  style={{padding:'5px 11px',borderRadius:7,border:'none',fontSize:11.5,fontWeight:700,cursor:'pointer',whiteSpace:'nowrap',
                    background:respEstado===k?'#fff':'transparent',
                    color:respEstado===k?(k==='pendientes'?'#C93400':k==='con'?'#248A3D':k==='enruta'?'#7F56D9':k==='retiro'?'#B25000':'#1C1C1E'):'#767A83'}}>{l}</button>
              ))}
            </div>
            <input value={respTxt} onChange={e=>setRespTxt(e.target.value)} placeholder="🔍 Folio, cliente, guía, transportista…"
              style={{...css.input,padding:'6px 10px',fontSize:12,flex:1,minWidth:150,maxWidth:260}}/>
            {!isMobile&&<Bt v="gry" sm onClick={()=>exportarRespaldos(filas)} dis={!filas.length}>⬇ Excel</Bt>}
          </div>
          {nRuta>0&&respEstado!=='enruta'&&(
            <div style={{fontSize:11,color:'#6E6E73',marginBottom:8}}>
              Incluye {nRuta} despacho{nRuta>1?'s':''} en ruta de cualquier fecha (el período no los oculta)
              {nRetiro>0?` · ${nRetiro} con transporte externo sin retiro firmado`:''}.
            </div>
          )}

          {filas.length===0
            ? <div style={css.empty}>{vacio}</div>
            : isMobile
            ? (/* ── MÓVIL: cards con botón de cámara ── */
              <div style={{display:'flex',flexDirection:'column',gap:10}}>
                {filas.map(o=>(
                  <div key={o.id} style={{border:`1px solid ${pendiente(o)?'#B4231840':'#E5E7EB'}`,borderRadius:12,padding:'10px 12px',
                    background:pendiente(o)?'#FFF9F8':'#fff'}}>
                    <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap',marginBottom:4}}>
                      <span style={{fontFamily:'monospace',fontWeight:900,fontSize:16}}>#{o.folio}</span>
                      <span style={{fontSize:9.5,fontWeight:800,color:o.bsale_doc_type==='cotizacion'?'#7F56D9':'#767A83'}}>{DOC_S(o.bsale_doc_type)}</span>
                      <span style={{fontSize:10.5}}>{o.modalidad_entrega==='despacho'?'🚚':'🏪'}</span>
                      <span style={{marginLeft:'auto',display:'inline-flex',gap:6}}>{o.transporte_externo&&chipRetiro(o)}{chipResp(o)}</span>
                    </div>
                    <div style={{fontSize:12,fontWeight:600,marginBottom:2}}>{o.cliente_nombre||'Sin cliente'}</div>
                    <div style={{fontSize:10.5,color:'#767A83',marginBottom:8}}>
                      {nomSuc(o.sucursal_codigo)} · {enRutaR(o)?'salió ':''}{fRef(o)?new Date(fRef(o)).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'short'}):''}
                      {o.receptor_nombre?` · recibió ${o.receptor_nombre}`:''}{o.guia_numero?` · guía ${o.guia_numero}`:''}
                      {o.modalidad_entrega==='despacho'?` · ${transp(o)}`:''}
                    </div>
                    {acciones(o, true)}
                  </div>
                ))}
              </div>)
            : (/* ── DESKTOP: grilla tipo Excel ── */
              <div style={{overflowX:'auto',border:'1px solid #E5E7EB',borderRadius:10}}>
                <table style={{width:'100%',borderCollapse:'collapse'}}>
                  <thead><tr>
                    {thSort('FOLIO','folio')}
                    {thSort('TIPO','bsale_doc_type',{width:44})}
                    {thSort('MOD','modalidad_entrega',{width:40})}
                    {thSort('TIENDA','sucursal_codigo')}
                    {thSort('CLIENTE','cliente_nombre')}
                    {thSort('RECEPTOR','receptor_nombre')}
                    {thSort('FECHA','entregada_at')}
                    <th style={th}>GUÍA</th>
                    {thSort('TRANSPORTE','chofer_nombre')}
                    <th style={th}>COMPROBANTE</th>
                    {thSort('RETIRO','retiro')}
                    {thSort('RESPALDO','respaldo')}
                    <th style={{...th,textAlign:'right'}}></th>
                  </tr></thead>
                  <tbody>
                    {filas.map(o=>(
                      <tr key={o.id} style={{background:pendiente(o)?'#FFF9F8':'transparent'}}>
                        <td style={{...td,fontFamily:'monospace',fontWeight:800}}>#{o.folio}</td>
                        <td style={{...td,fontSize:10,fontWeight:800,color:o.bsale_doc_type==='cotizacion'?'#7F56D9':'#767A83'}}>{DOC_S(o.bsale_doc_type)}</td>
                        <td style={td}>{o.modalidad_entrega==='despacho'?'🚚':'🏪'}</td>
                        <td style={{...td,fontSize:11}}>{nomSuc(o.sucursal_codigo).replace('Sucursal ','')}</td>
                        <td style={{...td,fontSize:11.5,maxWidth:150,overflow:'hidden',textOverflow:'ellipsis'}}>{o.cliente_nombre||'—'}</td>
                        <td style={{...td,fontSize:11.5}}>{o.receptor_nombre||'—'}</td>
                        <td style={{...td,fontSize:11}} title={enRutaR(o)?'Fecha de salida a ruta':'Fecha de entrega'}>
                          {enRutaR(o)&&<span style={{color:'#7F56D9',fontWeight:800}}>salió </span>}
                          {fRef(o)?new Date(fRef(o)).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'short'}):'—'}</td>
                        <td style={{...td,fontFamily:'monospace',fontSize:11}}>{o.guia_numero||'—'}</td>
                        <td style={{...td,fontSize:11,maxWidth:170,overflow:'hidden',textOverflow:'ellipsis'}}>{o.modalidad_entrega==='despacho'?transp(o):<span style={{color:'#C9CDD4'}}>—</span>}</td>
                        <td style={td}>{o.pdf_url?<a href={o.pdf_url} target="_blank" rel="noreferrer" style={{color:'#175CD3',fontWeight:700,fontSize:11}}>📄 PDF</a>:<span style={{color:'#C9CDD4',fontSize:11}}>—</span>}</td>
                        <td style={td}>{chipRetiro(o)}</td>
                        <td style={td}>{chipResp(o)}</td>
                        <td style={{...td,textAlign:'right'}}>{acciones(o)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>)
          }

          {/* Modal: cerrar un despacho en ruta con la guía firmada / subir el retiro del transportista */}
          {m&&mO&&(
            <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:9000,display:'flex',alignItems:'center',justifyContent:'center',padding:16}}
              onClick={()=>{ if(subiendoResp!==mO.id&&!busy) setRespModal(null) }}>
              <div style={{background:'#fff',borderRadius:16,padding:20,width:'100%',maxWidth:480}} onClick={e=>e.stopPropagation()}>
                <div style={{fontSize:14,fontWeight:800,marginBottom:2}}>
                  {m.modo==='retiro'?'🖋 Retiro del transportista':'📷 Acreditar la entrega'} — #{mO.folio}
                </div>
                <div style={{fontSize:11.5,color:'#767A83',marginBottom:12,lineHeight:1.45}}>
                  {mO.cliente_nombre||'Sin cliente'} · {nomSuc(mO.sucursal_codigo)} · guía {mO.guia_numero||'—'}<br/>
                  {transp(mO)}{mO.despachada_at?` · salió ${new Date(mO.despachada_at).toLocaleDateString('es-CL')} (${diasDesde(mO.despachada_at)} días)`:''}
                </div>
                {m.modo==='retiro' ? (<>
                  <div style={{fontSize:11,fontWeight:700,color:'#6E6E73',marginBottom:4}}>Documento que firmó el transportista</div>
                  <select value={m.tipo} onChange={e=>setRespModal(x=>({...x,tipo:e.target.value}))}
                    style={{...css.select,width:'100%',marginBottom:10}}>
                    {RETIRO_TIPOS.map(t=><option key={t.k} value={t.k}>{t.l}</option>)}
                  </select>
                </>) : (<>
                  <div style={{display:'flex',gap:8,marginBottom:10,flexWrap:'wrap'}}>
                    <input value={m.receptor} onChange={e=>setRespModal(x=>({...x,receptor:e.target.value}))}
                      placeholder="Recibió (según la guía) *" style={{...css.input,flex:1,minWidth:170}}/>
                    <input value={m.rut} onChange={e=>setRespModal(x=>({...x,rut:e.target.value}))}
                      placeholder="RUT (opc.)" style={{...css.input,width:120}}/>
                  </div>
                  <label style={{display:'flex',alignItems:'center',gap:8,fontSize:11.5,fontWeight:700,color:'#3A3A3C',marginBottom:4}}>
                    Fecha en que recibió (según la guía)
                    <input type="date" value={m.fecha||fechaLocal()} min={mFSal} max={fechaLocal()}
                      onChange={e=>setRespModal(x=>({...x,fecha:e.target.value}))} style={{...css.input,width:150}}/>
                  </label>
                  <div style={{fontSize:10.5,color:'#767A83',marginBottom:10}}>
                    Si el cliente recibió otro día, pon esa fecha: la entrega se registra en la fecha real, no en la de hoy.
                  </div>
                </>)}
                <label style={{display:'block',padding:'12px',borderRadius:10,border:'1.5px dashed #C9CDD4',textAlign:'center',
                  cursor:'pointer',fontSize:12,fontWeight:700,color:m.file?'#248A3D':'#3A3A3C',marginBottom:12}}>
                  {m.file?`📎 ${m.file.name}`:(m.modo==='retiro'?'📷 Foto o PDF del documento firmado *':'📷 Foto o PDF de la guía firmada por el cliente *')}
                  <input type="file" accept="image/*,application/pdf" capture="environment" style={{display:'none'}}
                    onChange={e=>{const f=e.target.files?.[0]||null; e.target.value=''; setRespModal(x=>({...x,file:f}))}}/>
                </label>
                <div style={{display:'flex',gap:8,justifyContent:'flex-end'}}>
                  <Bt v="gry" sm onClick={()=>setRespModal(null)} dis={subiendoResp===mO.id||busy}>Cancelar</Bt>
                  <Bt v="pri" sm onClick={confirmarRespModal}
                    dis={!m.file||(m.modo==='cierre'&&!(m.receptor||'').trim())||subiendoResp===mO.id||busy}>
                    {subiendoResp===mO.id||busy?'Guardando…':m.modo==='retiro'?'Guardar retiro':'✅ Cerrar la entrega'}</Bt>
                </div>
              </div>
            </div>
          )}
        </>)
      })()}

      {tabVista==='reporte'&&(<>
        <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',marginBottom:10}}>
          <div style={{display:'inline-flex',background:'#F4F5F7',borderRadius:9,padding:2}}>
            {[['hoy','Hoy'],['ayer','Ayer'],['7d','7 días'],['30d','30 días'],['custom','Rango']].map(([k,l])=>(
              <button key={k} onClick={()=>setRepRango(k)}
                style={{padding:'5px 12px',borderRadius:7,border:'none',fontSize:11,fontWeight:700,cursor:'pointer',
                  background:repRango===k?'#fff':'transparent',color:repRango===k?'#1C1C1E':'#767A83'}}>{l}</button>
            ))}
          </div>
          {repRango==='custom'&&<>
            <input type="date" value={repD1} onChange={e=>setRepD1(e.target.value)} style={{...css.input,padding:'5px 8px'}}/>
            <input type="date" value={repD2} onChange={e=>setRepD2(e.target.value)} style={{...css.input,padding:'5px 8px'}}/>
            <Bt v="gry" sm onClick={cargarReporte}>Aplicar</Bt>
          </>}
          <div style={{marginLeft:'auto'}}>
            <Bt v="gry" sm onClick={exportarReporte} dis={!repData||repLoading}>⬇ Excel</Bt>
          </div>
        </div>
        {repLoading&&<div style={css.empty}>⏳ Generando reporte…</div>}
        {!repLoading&&repData&&(()=>{
          const rows = sucSel==='todas'?repData.rows:repData.rows.filter(o=>o.sucursal_codigo===sucSel)
          const porSuc = {}
          rows.forEach(o=>{
            const s = porSuc[o.sucursal_codigo] = porSuc[o.sucursal_codigo]||{emit:0,boletas:0,facturas:0,uds:0,entreg:0,completas:0,parciales:0,proceso:0,anul:0,mins:[]}
            s.emit++; s.uds+=Number(o.total_unidades||0)
            o.bsale_doc_type==='factura'?s.facturas++:s.boletas++
            if(o.estado==='entregada'){ s.entreg++; o.entrega_completa?s.completas++:s.parciales++
              if(o.entregada_at) s.mins.push((new Date(o.entregada_at)-new Date(o.recibida_at))/60000) }
            else if(o.estado==='anulada'||o.estado==='desistida') s.anul++
            else s.proceso++
          })
          const sucKeys = Object.keys(porSuc).sort()
          const tot = {emit:0,entreg:0,completas:0,parciales:0,proceso:0,anul:0,uds:0,mins:[]}
          sucKeys.forEach(k=>{const s=porSuc[k];tot.emit+=s.emit;tot.entreg+=s.entreg;tot.completas+=s.completas;tot.parciales+=s.parciales;tot.proceso+=s.proceso;tot.anul+=s.anul;tot.uds+=s.uds;tot.mins.push(...s.mins)})
          const prom=(a)=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length):null
          const pct=(a,b)=>b?Math.round(a/b*100):0
          const pendientes = rows.filter(o=>!['entregada','anulada','desistida'].includes(o.estado))
          const parcialesLista = rows.filter(o=>o.estado==='entregada'&&o.entrega_completa===false)
          // Entregas por hora del día (hora local de entregada_at)
          const porHora = {}
          rows.filter(o=>o.estado==='entregada'&&o.entregada_at).forEach(o=>{
            const h = new Date(o.entregada_at).getHours()
            porHora[h] = (porHora[h]||0)+1
          })
          const horasConDatos = Object.keys(porHora).map(Number)
          const hMin = horasConDatos.length?Math.min(9,...horasConDatos):9
          const hMax = horasConDatos.length?Math.max(19,...horasConDatos):19
          const horas = []; for(let h=hMin;h<=hMax;h++) horas.push(h)
          const maxHora = Math.max(1,...horas.map(h=>porHora[h]||0))
          // Entregas por pickeador
          const porPicker = {}
          rows.filter(o=>o.estado==='entregada').forEach(o=>{
            const k = o.pickeador_nombre||'(sin pickeador)'
            const p = porPicker[k] = porPicker[k]||{n:0,uds:0,parciales:0,mins:[]}
            p.n++; p.uds+=Number(o.total_unidades||0)
            if(o.entrega_completa===false) p.parciales++
            if(o.entregada_at&&o.asignada_at) p.mins.push((new Date(o.entregada_at)-new Date(o.asignada_at))/60000)
          })
          const pickers = Object.entries(porPicker).sort((a,b)=>b[1].n-a[1].n)
          const maxPicker = Math.max(1,...pickers.map(([,p])=>p.n))
          // ── Despachos entregados por chofer (con estado de cobro del flete) ──
          const despEntregados = rows.filter(o=>o.estado==='entregada'&&o.modalidad_entrega==='despacho')
          const porChofer = {}
          despEntregados.forEach(o=>{
            const k = o.chofer_nombre||'(sin chofer registrado)'
            const c = porChofer[k] = porChofer[k]||{n:0,uds:0,pagados:0,porCobrar:0,montoCobrar:0,montoTotal:0,patente:o.chofer_patente||'',parciales:0}
            c.n++; c.uds+=Number(o.total_unidades||0)
            if(o.chofer_patente) c.patente = o.chofer_patente
            if(o.entrega_completa===false) c.parciales++
            const val = Number(o.despacho_valor||0)
            c.montoTotal += val
            if(o.despacho_pago==='por_pagar'){ c.porCobrar++; c.montoCobrar += val }
            else if(o.despacho_pago==='pagado') c.pagados++
          })
          const chofs = Object.entries(porChofer).sort((a,b)=>b[1].n-a[1].n)
          const totChof = chofs.reduce((a,[,c])=>({n:a.n+c.n,porCobrar:a.porCobrar+c.porCobrar,
            montoCobrar:a.montoCobrar+c.montoCobrar,montoTotal:a.montoTotal+c.montoTotal}),
            {n:0,porCobrar:0,montoCobrar:0,montoTotal:0})
          const sinChofer = despEntregados.filter(o=>!o.chofer_nombre).length
          return (<>
            <div style={{overflowX:'auto',border:'1px solid #E5E7EB',borderRadius:10,marginBottom:14}}>
              <table style={{width:'100%',borderCollapse:'collapse'}}>
                <thead><tr>
                  <th style={th}>SUCURSAL</th>
                  <th style={{...th,textAlign:'right'}}>EMITIDAS</th>
                  <th style={{...th,textAlign:'right'}}>BOL/FAC</th>
                  <th style={{...th,textAlign:'right'}}>UNIDADES</th>
                  <th style={{...th,textAlign:'right'}}>ENTREGADAS</th>
                  <th style={{...th,textAlign:'right'}}>% ENTREGA</th>
                  <th style={{...th,textAlign:'right'}}>COMPLETAS</th>
                  <th style={{...th,textAlign:'right'}}>PARCIALES</th>
                  <th style={{...th,textAlign:'right'}}>EN PROCESO</th>
                  <th style={{...th,textAlign:'right'}}>ANULADAS</th>
                  <th style={{...th,textAlign:'right'}}>PROM MIN</th>
                </tr></thead>
                <tbody>
                  {sucKeys.map(k=>{const s=porSuc[k];const p=pct(s.entreg,s.emit-s.anul);return(
                    <tr key={k}>
                      <td style={{...td,fontWeight:700}}>{nomSuc(k)}</td>
                      <td style={{...td,textAlign:'right',fontWeight:800}}>{s.emit}</td>
                      <td style={{...td,textAlign:'right',color:'#767A83'}}>{s.boletas}/{s.facturas}</td>
                      <td style={{...td,textAlign:'right'}}>{s.uds.toLocaleString('es-CL')}</td>
                      <td style={{...td,textAlign:'right',fontWeight:800,color:'#1E7A44'}}>{s.entreg}</td>
                      <td style={{...td,textAlign:'right',fontWeight:800,color:p>=95?'#1E7A44':p>=80?'#B25E09':'#B42318'}}>{p}%</td>
                      <td style={{...td,textAlign:'right'}}>{s.completas}</td>
                      <td style={{...td,textAlign:'right',color:s.parciales?'#B25E09':'#C9CDD4',fontWeight:s.parciales?800:400}}>{s.parciales}</td>
                      <td style={{...td,textAlign:'right',color:s.proceso?'#175CD3':'#C9CDD4',fontWeight:s.proceso?800:400}}>{s.proceso}</td>
                      <td style={{...td,textAlign:'right',color:s.anul?'#B42318':'#C9CDD4'}}>{s.anul}</td>
                      <td style={{...td,textAlign:'right'}}>{prom(s.mins)??'—'}</td>
                    </tr>)})}
                  <tr style={{background:'#FAFAFC'}}>
                    <td style={{...td,fontWeight:800}}>TOTAL</td>
                    <td style={{...td,textAlign:'right',fontWeight:800}}>{tot.emit}</td>
                    <td style={td}></td>
                    <td style={{...td,textAlign:'right',fontWeight:700}}>{tot.uds.toLocaleString('es-CL')}</td>
                    <td style={{...td,textAlign:'right',fontWeight:800,color:'#1E7A44'}}>{tot.entreg}</td>
                    <td style={{...td,textAlign:'right',fontWeight:800}}>{pct(tot.entreg,tot.emit-tot.anul)}%</td>
                    <td style={{...td,textAlign:'right'}}>{tot.completas}</td>
                    <td style={{...td,textAlign:'right',fontWeight:800,color:tot.parciales?'#B25E09':'#C9CDD4'}}>{tot.parciales}</td>
                    <td style={{...td,textAlign:'right',fontWeight:800,color:tot.proceso?'#175CD3':'#C9CDD4'}}>{tot.proceso}</td>
                    <td style={{...td,textAlign:'right',color:'#B42318'}}>{tot.anul}</td>
                    <td style={{...td,textAlign:'right',fontWeight:700}}>{prom(tot.mins)??'—'}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div style={{display:'flex',gap:14,flexWrap:'wrap',marginBottom:14}}>
              {/* Entregas por hora */}
              <div style={{flex:'1 1 380px',minWidth:320,border:'1px solid #E5E7EB',borderRadius:10,padding:'10px 14px'}}>
                <div style={{fontSize:10,fontWeight:800,color:'#6E6E73',letterSpacing:'0.03em',marginBottom:8}}>
                  ⏰ ENTREGAS POR HORA DEL DÍA
                </div>
                {tot.entreg===0&&<div style={{fontSize:11,color:'#C9CDD4',padding:'8px 0'}}>Sin entregas en el período</div>}
                {tot.entreg>0&&horas.map(h=>{
                  const n = porHora[h]||0
                  return (
                    <div key={h} style={{display:'flex',alignItems:'center',gap:8,marginBottom:3}}>
                      <span style={{fontSize:10,fontFamily:'monospace',color:'#767A83',width:42,textAlign:'right'}}>
                        {String(h).padStart(2,'0')}-{String(h+1).padStart(2,'0')}
                      </span>
                      <div style={{flex:1,height:14,background:'#F4F5F7',borderRadius:4,overflow:'hidden'}}>
                        <div style={{height:'100%',width:`${Math.round(n/maxHora*100)}%`,
                          background:n?'#1E7A44':'transparent',borderRadius:4,transition:'width 0.25s'}}/>
                      </div>
                      <span style={{fontSize:11,fontWeight:800,width:26,color:n?'#1C1C1E':'#C9CDD4'}}>{n||'·'}</span>
                    </div>
                  )
                })}
              </div>
              {/* Entregas por pickeador */}
              <div style={{flex:'1 1 380px',minWidth:320,border:'1px solid #E5E7EB',borderRadius:10,padding:'10px 14px'}}>
                <div style={{fontSize:10,fontWeight:800,color:'#6E6E73',letterSpacing:'0.03em',marginBottom:8}}>
                  🏃 ENTREGAS POR PICKEADOR
                </div>
                {!pickers.length&&<div style={{fontSize:11,color:'#C9CDD4',padding:'8px 0'}}>Sin entregas en el período</div>}
                {pickers.map(([nom,p])=>{
                  const prom = p.mins.length?Math.round(p.mins.reduce((x,y)=>x+y,0)/p.mins.length):null
                  return (
                    <div key={nom} style={{marginBottom:7}}>
                      <div style={{display:'flex',alignItems:'baseline',gap:8}}>
                        <span style={{fontSize:12,fontWeight:700,flex:1}}>{nom}</span>
                        <span style={{fontSize:13,fontWeight:900}}>{p.n}</span>
                        <span style={{fontSize:10,color:'#767A83'}}>
                          {p.uds.toLocaleString('es-CL')} uds{prom!=null?` · ${prom}m prom`:''}{p.parciales?` · ◐${p.parciales}`:''}
                        </span>
                      </div>
                      <div style={{height:6,background:'#F4F5F7',borderRadius:3,marginTop:2,overflow:'hidden'}}>
                        <div style={{height:'100%',width:`${Math.round(p.n/maxPicker*100)}%`,background:'#175CD3',borderRadius:3}}/>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* ── Sub-reporte: entregas por chofer ── */}
            {despEntregados.length>0&&(
              <div style={{border:'1px solid #6941C630',borderRadius:10,marginBottom:14,overflow:'hidden'}}>
                <div style={{padding:'8px 12px',background:'#6941C60A',borderBottom:'1px solid #6941C625',
                  display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:8}}>
                  <span style={{fontSize:11,fontWeight:800,color:'#6941C6',letterSpacing:'0.03em'}}>
                    🚛 DESPACHOS ENTREGADOS POR CHOFER · {despEntregados.length}
                  </span>
                  <span style={{display:'inline-flex',gap:10,flexWrap:'wrap',fontSize:10.5,fontWeight:800}}>
                    <span style={{color:'#248A3D'}}>Flete cobrado en tienda: {totChof.n-totChof.porCobrar}</span>
                    <span style={{color:'#C93400'}}>Por cobrar en ruta: {totChof.porCobrar} · {fmtCLP(totChof.montoCobrar)}</span>
                  </span>
                </div>
                <div style={{overflowX:'auto'}}>
                  <table style={{width:'100%',borderCollapse:'collapse'}}>
                    <thead><tr>
                      <th style={th}>CHOFER</th>
                      <th style={th}>PATENTE</th>
                      <th style={{...th,textAlign:'right'}}>DESPACHOS</th>
                      <th style={{...th,textAlign:'right'}}>UNIDADES</th>
                      <th style={{...th,textAlign:'right'}}>FLETE PAGADO</th>
                      <th style={{...th,textAlign:'right'}}>POR COBRAR</th>
                      <th style={{...th,textAlign:'right'}}>$ A RECAUDAR</th>
                      <th style={{...th,textAlign:'right'}}>PARCIALES</th>
                    </tr></thead>
                    <tbody>
                      {chofs.map(([nom,c])=>(
                        <tr key={nom}>
                          <td style={{...td,fontWeight:700}}>{nom==='(sin chofer registrado)'
                            ? <span style={{color:'#C93400'}}>⚠ {nom}</span> : nom}</td>
                          <td style={{...td,fontFamily:'monospace',fontSize:11,color:'#767A83'}}>{c.patente||'—'}</td>
                          <td style={{...td,textAlign:'right',fontWeight:800}}>{c.n}</td>
                          <td style={{...td,textAlign:'right'}}>{c.uds}</td>
                          <td style={{...td,textAlign:'right',color:'#248A3D',fontWeight:700}}>{c.pagados||'—'}</td>
                          <td style={{...td,textAlign:'right',color:c.porCobrar?'#C93400':'#C9CDD4',fontWeight:800}}>{c.porCobrar||'—'}</td>
                          <td style={{...td,textAlign:'right',fontWeight:800,color:c.montoCobrar?'#C93400':'#C9CDD4'}}>
                            {c.montoCobrar?fmtCLP(c.montoCobrar):'—'}</td>
                          <td style={{...td,textAlign:'right',color:c.parciales?'#B25E09':'#C9CDD4',fontWeight:700}}>{c.parciales||'—'}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr style={{background:'#FAFAFC',borderTop:'2px solid #6941C630'}}>
                      <td style={{...td,fontWeight:900}} colSpan={2}>TOTAL</td>
                      <td style={{...td,textAlign:'right',fontWeight:900}}>{totChof.n}</td>
                      <td style={td}></td>
                      <td style={{...td,textAlign:'right',fontWeight:900,color:'#248A3D'}}>{totChof.n-totChof.porCobrar}</td>
                      <td style={{...td,textAlign:'right',fontWeight:900,color:'#C93400'}}>{totChof.porCobrar}</td>
                      <td style={{...td,textAlign:'right',fontWeight:900,color:'#C93400'}}>{fmtCLP(totChof.montoCobrar)}</td>
                      <td style={td}></td>
                    </tr></tfoot>
                  </table>
                </div>
                {sinChofer>0&&(
                  <div style={{padding:'7px 12px',fontSize:10.5,color:'#C93400',fontWeight:700,background:'#FFF5F5'}}>
                    ⚠ {sinChofer} despacho{sinChofer>1?'s':''} entregado{sinChofer>1?'s':''} antes de habilitar el registro de chofer — sin trazabilidad de quién entregó.
                  </div>
                )}
                {totChof.montoCobrar>0&&(
                  <div style={{padding:'7px 12px',fontSize:10.5,color:'#767A83',fontWeight:600,background:'#FAFAFC',borderTop:'1px solid #E5E7EB'}}>
                    💰 {fmtCLP(totChof.montoCobrar)} recaudados en ruta en el período — cada chofer debe rendirlos al jefe de tienda.
                  </div>
                )}
              </div>
            )}

            {pendientes.length>0&&(<>
              <div style={{fontSize:11,fontWeight:800,color:'#C93400',margin:'0 2px 6px'}}>
                ⚠ SIN REGISTRO DE ENTREGA · {pendientes.length} — la lista a conciliar
              </div>
              <div style={{overflowX:'auto',border:'1px solid #B25E0940',borderRadius:10,marginBottom:14}}>
                <table style={{width:'100%',borderCollapse:'collapse'}}>
                  <thead><tr><th style={th}>FOLIO</th><th style={th}>TIENDA</th><th style={th}>CLIENTE</th>
                    <th style={{...th,textAlign:'right'}}>UDS</th><th style={th}>ESTADO</th><th style={th}>VENDIÓ</th>
                    <th style={{...th,textAlign:'right'}}>ANTIGÜEDAD</th></tr></thead>
                  <tbody>{pendientes.map(o=>{const m=minsDesde(o.recibida_at);const e=EST_PICK[o.estado];return(
                    <tr key={o.id} style={{cursor:'pointer'}} onClick={()=>{
                      setTabVista('cola')
                      setColaTxt(''); setColaRango('todo')     // que la orden quede visible al abrirla
                      setBandeja(o.estado==='despachada'?'enruta':o.tipo_entrega==='programada'?'programada':'inmediata')
                      setSelId(o.id)}}>
                      <td style={{...td,fontFamily:'monospace',fontWeight:800}}>#{o.folio} <span style={{fontSize:9,color:'#767A83'}}>{DOC_S(o.bsale_doc_type)}</span></td>
                      <td style={td}>{nomSuc(o.sucursal_codigo)}</td>
                      <td style={td}>{o.cliente_nombre||'—'}</td>
                      <td style={{...td,textAlign:'right'}}>{Number(o.total_unidades)}</td>
                      <td style={td}><span style={{fontSize:9,fontWeight:800,color:e.c,background:e.c+'15',padding:'2px 8px',borderRadius:10}}>{e.l}</span></td>
                      <td style={{...td,fontSize:11,color:'#767A83'}}>{o.vendedor_nombre||'—'}</td>
                      <td style={{...td,textAlign:'right',fontWeight:800,color:semaforo(Math.min(m,11))}}>{fmtMin(m)}</td>
                    </tr>)})}</tbody>
                </table>
              </div>
            </>)}
            {parcialesLista.length>0&&(
              <div style={{fontSize:11,color:'#767A83',margin:'0 2px'}}>
                ◐ Entregas parciales del período: {parcialesLista.map(o=>`#${o.folio}`).join(', ')} — revisar con Postventa si corresponde NC o retiro posterior.
              </div>
            )}
          </>)
        })()}
      </>)}
    </div>
  )
}


export default PickingView
