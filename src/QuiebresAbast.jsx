import{useState,useEffect,useMemo,useCallback}from'react'
import{supabase}from'./supabase'
import{DataGrid}from'./finanzas/conciliacion/DataGrid'

/* ════════════════════════════════════════════════════════════════════
   QUIEBRES — insumo de Abastecimiento (21-12-2026)
   Dos fuentes que se complementan, por producto de compra:
   · Medido: la foto diaria de stock dice cuántas veces el producto quedó
     en 0 en TODA la empresa (no sólo en el CD), cuántos días y si sigue así.
   · Reportado: lo que las tiendas registran en Comercial › Stock cuando un
     cliente pide algo que no hay (unidades, venta perdida, y si faltaba en
     la empresa, sólo en la tienda o el sistema mostraba stock).
   La señal cruza ambas con el estado del cálculo de reposición.
   Ventana: 120 días (lo que se conserva de fotos diarias).
   SQL: supabase/sql/2026-12-21_quiebres_stock_comercial.sql
   ════════════════════════════════════════════════════════════════════ */

const fmt=n=>new Intl.NumberFormat("es-CL",{style:"currency",currency:"CLP",maximumFractionDigits:0}).format(n||0)
const fN=n=>new Intl.NumberFormat("es-CL").format(Math.round(n||0))
const NAVY="#16213E",SLATE="#6E6E73",BORDE="#E5E7EB"

async function traerTodo(armar){const out=[];for(let i=0;i<20;i++){const{data,error}=await armar().range(i*1000,i*1000+999);if(error)throw error;out.push(...(data||[]));if(!data||data.length<1000)break}return out}

export const SENAL_COLOR=s=>!s?SLATE:s.startsWith("Reactivar")||s.startsWith("En quiebre sin")||s.startsWith("Revisar: el algoritmo")?"#B42318":s.startsWith("Marcado No comprar")||s.startsWith("Comprar")?"#B25E09":s.startsWith("En quiebre, con")?"#1D4E89":s.startsWith("Revisar inventario")?"#5B2C6F":s.startsWith("Redistribuir")?"#1E7A44":SLATE
const TIPO={empresa:{l:"Empresa",c:"#B42318",bg:"#FEF3F2"},sucursal:{l:"Sólo tienda",c:"#B25E09",bg:"#FFFAEB"},discrepancia:{l:"Revisar inventario",c:"#5B2C6F",bg:"#F6F0FA"}}
const RES={perdida:"Venta perdida",espera:"Cliente espera",sustituto:"Llevó otro producto",derivada:"Derivado a otra tienda"}
const EST={nuevo:{l:"Nuevo",c:"#B45309",bg:"#FFFBEB"},en_gestion:{l:"En gestión",c:"#1D4ED8",bg:"#EFF6FF"},resuelto:{l:"Resuelto",c:"#047857",bg:"#ECFDF5"},descartado:{l:"Descartado",c:"#6E6E73",bg:"#F4F4F5"}}
const Tag=({c,bg,children,title})=><span title={title} style={{display:"inline-block",padding:"1px 7px",borderRadius:5,fontSize:11,fontWeight:700,color:c,background:bg||c+"14",whiteSpace:"nowrap"}}>{children}</span>

/* Reportes nuevos que esperan a Abastecimiento (contador del menú) */
export function useQuiebresPendientes(activo=true){
  const[n,setN]=useState(0)
  useEffect(()=>{if(!activo)return;let vivo=true
    const leer=()=>supabase.from('com_quiebres_reporte').select('id',{count:'exact',head:true}).eq('estado','nuevo').then(({count})=>{if(vivo)setN(count||0)},()=>{})
    leer();const t=setInterval(leer,5*60*1000);return()=>{vivo=false;clearInterval(t)}},[activo])
  return n
}

/* Insumo por SKU para pintar columnas en Reposición */
export function useQuiebresSku(activo=true){
  const[m,setM]=useState({})
  useEffect(()=>{if(!activo)return;let vivo=true
    traerTodo(()=>supabase.from('v_cmp_quiebres_sku').select('sku,reportes,rep_empresa,unid_no_atendidas,unid_perdidas,monto_perdido,veces_quiebre_empresa,dias_sin_stock,en_quiebre,quiebre_desde,senal').order('sku'))
      .then(d=>{if(vivo)setM(Object.fromEntries(d.map(r=>[r.sku,r])))},()=>{})
    return()=>{vivo=false}},[activo])
  return m
}

export function QuiebresAbast({cu,irRepo}){
  const[vista,setVista]=useState("producto")
  const[sku,setSku]=useState([])
  const[rep,setRep]=useState([])
  const[cargando,setCargando]=useState(true)
  const[err,setErr]=useState("")
  const[fSenal,setFSenal]=useState("")
  const[fEstado,setFEstado]=useState("abiertos")
  const[sel,setSel]=useState(()=>new Set())
  const[resp,setResp]=useState("")
  const[msg,setMsg]=useState(null)
  const[ocupado,setOcupado]=useState(false)

  const cargar=useCallback(async()=>{setCargando(true);setErr("")
    try{
      const[a,b]=await Promise.all([
        traerTodo(()=>supabase.from('v_cmp_quiebres_sku').select('*').order('sku')),
        traerTodo(()=>supabase.from('com_quiebres_reporte').select('*').order('created_at',{ascending:false}))])
      setSku(a);setRep(b)
    }catch(e){setErr(String(e?.message||e))}finally{setCargando(false)}},[])
  useEffect(()=>{cargar()},[cargar])

  const k=useMemo(()=>({
    enQuiebre:sku.filter(r=>r.en_quiebre).length,
    sinCompra:sku.filter(r=>(r.senal||"").startsWith("En quiebre sin")||(r.senal||"").startsWith("Revisar: el algoritmo")).length,
    reactivar:sku.filter(r=>(r.senal||"").startsWith("Reactivar")||(r.senal||"").startsWith("Marcado No comprar")).length,
    reportes:sku.reduce((a,r)=>a+(+r.reportes||0),0),
    perdRep:sku.reduce((a,r)=>a+(+r.monto_perdido||0),0),
    perdEst:sku.reduce((a,r)=>a+(+r.monto_perdido_estimado||0),0),
    nuevos:rep.filter(r=>r.estado==="nuevo").length,
  }),[sku,rep])
  const senales=useMemo(()=>{const m=new Map();for(const r of sku){m.set(r.senal,(m.get(r.senal)||0)+1)}return[...m.entries()].sort((a,b)=>b[1]-a[1])},[sku])
  const skuFil=useMemo(()=>fSenal?sku.filter(r=>r.senal===fSenal):sku,[sku,fSenal])
  const repFil=useMemo(()=>rep.filter(r=>fEstado==="todos"?true:fEstado==="abiertos"?["nuevo","en_gestion"].includes(r.estado):r.estado===fEstado),[rep,fEstado])

  const num=(key,label,width=96,o={})=>({key,label,width,align:"right",value:r=>Number(r[key])||0,render:r=>Number(r[key])?<span style={{fontWeight:o.b?700:400,color:o.c||"#1C1C1E"}}>{o.plata?fmt(r[key]):fN(r[key])}</span>:<span style={{color:"#D1D1D6"}}>—</span>})
  const colsSku=[
    {key:"producto",label:"Producto",width:250,value:r=>r.producto||"",render:r=><span style={{fontWeight:600}}>{r.producto||"(sin nombre)"}</span>},
    {key:"sku",label:"SKU",width:110,value:r=>r.sku||"",render:r=><span style={{fontSize:12,color:SLATE}}>{r.sku}</span>},
    {key:"senal",label:"Señal para la compra",width:300,value:r=>r.senal||"",render:r=><span style={{fontSize:12,fontWeight:700,color:SENAL_COLOR(r.senal)}}>{r.senal}</span>},
    {key:"clasif_abcd",label:"ABCD",width:70,align:"center",value:r=>r.clasif_abcd||""},
    {key:"estado_algoritmo",label:"Estado en Reposición",width:140,value:r=>r.estado_algoritmo||""},
    {key:"urgencia",label:"Urgencia",width:120,value:r=>r.urgencia||"",render:r=>r.urgencia||"—"},
    num("reposicion","Reponer (cálculo)",110,{b:true}),
    num("stock","Stock empresa",96),
    num("transito","En tránsito",90,{c:"#1D4E89"}),
    {key:"en_quiebre",label:"En quiebre hoy",width:120,value:r=>r.en_quiebre?(r.quiebre_desde||"sí"):"",render:r=>r.en_quiebre?<Tag c="#B42318">desde {String(r.quiebre_desde||"").slice(5).split("-").reverse().join("/")}</Tag>:<span style={{color:"#D1D1D6"}}>—</span>},
    num("veces_quiebre_empresa","Veces en quiebre de empresa",120,{b:true,c:"#B42318"}),
    num("dias_sin_stock","Días sin stock (de "+(sku[0]?.dias_obs||"")+" con foto)",120),
    num("unid_perdidas_estimadas","Venta perdida estimada (u)",120),
    num("monto_perdido_estimado","Venta perdida estimada ($)",130,{plata:true}),
    num("reportes","Reportes de tiendas",100,{b:true}),
    num("rep_empresa","…de empresa",90,{c:"#B42318"}),
    num("rep_sucursal","…sólo tienda",90,{c:"#B25E09"}),
    num("rep_discrepancia","…revisar inventario",110,{c:"#5B2C6F"}),
    num("unid_no_atendidas","Unidades pedidas sin stock",120),
    num("unid_perdidas","Unidades perdidas (reportadas)",120),
    num("monto_perdido","Venta perdida reportada ($)",130,{plata:true,b:true}),
    {key:"sucursales",label:"Tiendas que reportan",width:170,value:r=>r.sucursales||"",render:r=>r.sucursales||"—"},
    {key:"ultimo_reporte",label:"Último reporte",width:104,fecha:true,value:r=>r.ultimo_reporte||""},
    {key:"demanda_dia",label:"Demanda / día (cálculo)",width:110,align:"right",value:r=>Number(r.demanda_dia)||0,render:r=>r.demanda_dia?Math.round(r.demanda_dia*100)/100:"—"},
    {key:"proveedor_nombre",label:"Proveedor",width:170,value:r=>r.proveedor_nombre||"",render:r=>r.proveedor_nombre||"—"},
    {key:"tipo_producto",label:"Tipo",width:140,value:r=>r.tipo_producto||""},
  ]
  const colsRep=[
    {key:"fecha",label:"Fecha",width:96,fecha:true,value:r=>r.fecha||""},
    {key:"sucursal_id",label:"Tienda",width:110,value:r=>(r.sucursal_id||"").replace("suc-","").toUpperCase()},
    {key:"producto",label:"Producto",width:260,value:r=>r.producto||"",render:r=><span style={{fontWeight:600}}>{r.producto}{r.es_kit&&<span style={{fontSize:10.5,color:"#5856D6",fontWeight:800,marginLeft:6}}>KIT</span>}</span>},
    {key:"sku",label:"SKU",width:110,value:r=>r.sku||""},
    num("unidades","Unidades",80,{b:true}),
    {key:"tipo_quiebre",label:"Tipo de quiebre",width:140,value:r=>TIPO[r.tipo_quiebre]?.l||r.tipo_quiebre,render:r=>{const t=TIPO[r.tipo_quiebre]||TIPO.empresa;return<Tag c={t.c} bg={t.bg}>{t.l}</Tag>}},
    {key:"resultado",label:"Qué pasó con el cliente",width:160,value:r=>RES[r.resultado]||r.resultado},
    {key:"monto_ref",label:"Valor neto",width:110,align:"right",value:r=>Number(r.monto_ref)||0,render:r=>r.monto_ref?fmt(r.monto_ref):"—"},
    num("stock_tienda","Stock tienda",90),num("stock_cd","Stock CD",80),num("stock_otras","Otras tiendas",96),num("transito","En tránsito",90,{c:"#1D4E89"}),
    {key:"estado_algoritmo",label:"Estado en Reposición al reportar",width:150,value:r=>r.estado_algoritmo||""},
    {key:"nota",label:"Nota de la tienda",width:220,value:r=>r.nota||""},
    {key:"estado",label:"Gestión",width:110,value:r=>EST[r.estado]?.l||r.estado,render:r=>{const e=EST[r.estado]||EST.nuevo;return<Tag c={e.c} bg={e.bg}>{e.l}</Tag>}},
    {key:"respuesta",label:"Respuesta a la tienda",width:240,value:r=>r.respuesta||""},
    {key:"gestionado_por",label:"Gestionó",width:130,value:r=>r.gestionado_por||""},
    {key:"reportado_nombre",label:"Reportó",width:140,value:r=>r.reportado_nombre||""},
  ]

  const tog=id=>setSel(s=>{const n=new Set(s);n.has(id)?n.delete(id):n.add(id);return n})
  const gestionar=async estado=>{
    if(!sel.size)return
    if(estado==="descartado"&&resp.trim().length<3){setMsg({ok:false,t:"Para descartar escribe el motivo en la respuesta."});return}
    setOcupado(true);setMsg(null)
    const{data,error}=await supabase.rpc('fn_cmp_quiebre_gestionar',{p_ids:[...sel],p_estado:estado,p_respuesta:resp||null})
    setOcupado(false)
    if(error){setMsg({ok:false,t:error.message});return}
    setMsg({ok:true,t:`${data} reporte${data===1?"":"s"} → ${EST[estado].l}. La tienda ve la respuesta en Comercial › Stock.`});setSel(new Set());setResp("");cargar()
  }

  const Kpi=({l,v,sub,c=NAVY,onClick,title})=><div onClick={onClick} title={title} style={{background:"#fff",border:`1px solid ${BORDE}`,borderRadius:8,padding:"9px 14px",flex:1,minWidth:150,cursor:onClick?"pointer":"default"}}>
    <div style={{fontSize:11,color:SLATE,fontWeight:600}}>{l}</div><div style={{fontSize:22,fontWeight:800,color:c,letterSpacing:"-0.02em"}}>{v}</div>{sub&&<div style={{fontSize:11.5,color:SLATE}}>{sub}</div>}</div>
  const btn=(act)=>({border:`1px solid ${act?NAVY:BORDE}`,background:act?NAVY:"#fff",color:act?"#fff":NAVY,borderRadius:7,padding:"6px 12px",fontSize:12.5,fontWeight:700,cursor:"pointer"})

  return<div>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",marginBottom:10,gap:12,flexWrap:"wrap"}}>
      <div><div style={{fontSize:26,fontWeight:800,color:"#1C1C1E",letterSpacing:"-0.02em"}}>Quiebres de stock</div>
        <div style={{fontSize:13.5,color:SLATE}}>Lo que midió la foto diaria de stock en toda la empresa y lo que reportaron las tiendas, junto al cálculo de reposición. Últimos 120 días.</div></div>
      <div style={{display:"flex",gap:6}}>
        <button style={btn(vista==="producto")} onClick={()=>setVista("producto")}>Por producto ({sku.length})</button>
        <button style={btn(vista==="reportes")} onClick={()=>setVista("reportes")}>Reportes de tiendas{k.nuevos?` · ${k.nuevos} nuevos`:""}</button>
        <button style={btn(false)} onClick={cargar}>Actualizar</button>
      </div>
    </div>
    {err&&<div style={{padding:12,background:"#FEF3F2",color:"#B42318",borderRadius:8,fontSize:13,marginBottom:10}}>No se pudo cargar: {err}</div>}
    <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:10}}>
      <Kpi l="Productos en quiebre de empresa hoy" v={fN(k.enQuiebre)} c="#B42318" sub="Con venta en 12 meses y stock 0 en todas las bodegas"/>
      <Kpi l="En quiebre y sin compra en curso" v={fN(k.sinCompra)} c="#B42318" sub="El cálculo no los está pidiendo" onClick={()=>{setVista("producto");setFSenal("En quiebre sin compra en curso")}}/>
      <Kpi l="Para reactivar" v={fN(k.reactivar)} c="#B25E09" sub="Las tiendas los piden; el cálculo no los compra"/>
      <Kpi l="Reportes de tiendas" v={fN(k.reportes)} sub={`${k.nuevos} sin tomar`} onClick={()=>setVista("reportes")}/>
      <Kpi l="Venta perdida reportada" v={fmt(k.perdRep)} c="#B42318" sub="Neto, declarada por las tiendas"/>
      <Kpi l="Venta perdida estimada" v={fmt(k.perdEst)} sub="Días sin stock × demanda diaria × precio" title="Estimación con los días en que la foto mostró 0 en toda la empresa. Es un orden de magnitud, no una venta contable."/>
    </div>

    {vista==="producto"&&<>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8,alignItems:"center"}}>
        <span style={{fontSize:12,color:SLATE}}>Señal:</span>
        <button style={btn(!fSenal)} onClick={()=>setFSenal("")}>Todas</button>
        {senales.map(([s,n])=><button key={s} style={{...btn(fSenal===s),color:fSenal===s?"#fff":SENAL_COLOR(s)}} onClick={()=>setFSenal(fSenal===s?"":s)}>{s} · {n}</button>)}
      </div>
      <DataGrid columns={colsSku} rows={skuFil} getRowId={r=>r.sku} loading={cargando} title="Quiebres por producto de compra. Clic en una fila para verlo en Reposición" exportName="quiebres_por_producto"
        emptyText="Sin quiebres medidos ni reportados en la ventana." onRowClick={irRepo?r=>irRepo(r.sku):undefined}/>
      <div style={{fontSize:12,color:SLATE,marginTop:8,lineHeight:1.5}}>
        <b>Cómo leerlo.</b> “Veces en quiebre de empresa” cuenta cada vez que el stock disponible sumado de todas las bodegas llegó a 0 según la foto diaria. Los reportes de tiendas sobre un kit se reparten en los componentes que faltaban.
        Un reporte “sólo tienda” se resuelve con traslado si el CD tiene stock o si a otra tienda le sobra de verdad (“Redistribuir”). Si la otra tienda lo necesita para su propia venta, la falta cuenta para la compra. “Revisar inventario” indica que el sistema mostraba stock en la tienda.
      </div>
    </>}

    {vista==="reportes"&&<>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8,alignItems:"center"}}>
        {[["abiertos","Abiertos"],["nuevo","Nuevos"],["en_gestion","En gestión"],["resuelto","Resueltos"],["descartado","Descartados"],["todos","Todos"]].map(([kk,l])=><button key={kk} style={btn(fEstado===kk)} onClick={()=>{setFEstado(kk);setSel(new Set())}}>{l}</button>)}
      </div>
      {sel.size>0&&<div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",background:"#EEF1F7",border:`1px solid ${BORDE}`,borderRadius:8,padding:"8px 12px",marginBottom:8}}>
        <b style={{fontSize:13}}>{sel.size} seleccionado{sel.size===1?"":"s"}</b>
        <input value={resp} onChange={e=>setResp(e.target.value)} placeholder="Respuesta para la tienda (ej: llega el 08-01 con la OC-IMP-000123)" style={{flex:1,minWidth:260,padding:"7px 10px",border:`1px solid ${BORDE}`,borderRadius:7,fontSize:13}}/>
        <button disabled={ocupado} style={btn(false)} onClick={()=>gestionar("en_gestion")}>Tomar</button>
        <button disabled={ocupado} style={{...btn(true),background:"#1E7A44",borderColor:"#1E7A44"}} onClick={()=>gestionar("resuelto")}>Resolver</button>
        <button disabled={ocupado} style={{...btn(false),color:"#B42318"}} onClick={()=>gestionar("descartado")}>Descartar</button>
      </div>}
      {msg&&<div onClick={()=>setMsg(null)} style={{padding:"8px 12px",borderRadius:8,marginBottom:8,fontSize:13,cursor:"pointer",background:msg.ok?"#ECFDF3":"#FEF3F2",color:msg.ok?"#1E7A44":"#B42318"}}>{msg.t}</div>}
      <DataGrid columns={colsRep} rows={repFil} getRowId={r=>r.id} loading={cargando} title="Reportes de quiebre registrados por las tiendas" exportName="reportes_quiebre_tiendas" emptyText="Sin reportes en este estado."
        leadingHeader="" leadingCell={r=><input type="checkbox" checked={sel.has(r.id)} onChange={()=>tog(r.id)} onClick={e=>e.stopPropagation()}/>} onRowClick={r=>tog(r.id)}/>
    </>}
  </div>
}
