import{useState,useEffect,useMemo,useCallback,useRef}from'react'
import{supabase}from'./supabase'
import{DataGrid}from'./finanzas/conciliacion/DataGrid'
import{eqAvisos,eqCalza,eqCede,eqFactor,eqGrupoDe,eqIndice,eqLinea,eqPalabras,eqParear,eqParecido,eqSinReaprobacion}from'./lib/equivalencias'

/* ════════════════════════════════════════════════════════════════════
   EQUIVALENCIAS — pareo de productos para la compra (23-12-2026, pedido de JP)
   Reposición calcula cada SKU por separado. Un producto nuevo (otro SKU, otra medida o una línea de OC
   escrita a mano) no descontaba lo que pide el que reemplaza, y el sistema volvía a pedir lo mismo.
   · Cada grupo se calcula como si fuera un solo producto (fn_cmp_equivalencias, dentro del recálculo).
     Lo que le falta al grupo es el tope de lo que piden sus productos: nunca se compra más que antes.
   · Los productos entran por palabras clave, así los SKU nuevos se suman solos; lo demás son excepciones.
   · Un grupo compensa toda la categoría o solo la misma línea (color, formato o diseño).
   SQL: supabase/sql/2026-12-23_compras_equivalencias.sql · Reglas de pareo: src/lib/equivalencias.js
   ════════════════════════════════════════════════════════════════════ */

const fmt=n=>new Intl.NumberFormat("es-CL",{style:"currency",currency:"CLP",maximumFractionDigits:0}).format(n||0)
const fN=n=>new Intl.NumberFormat("es-CL").format(Math.round(n||0))
const f1=n=>Number(n||0).toLocaleString("es-CL",{minimumFractionDigits:1,maximumFractionDigits:1})
const fF=f=>{const t=String(f||"").slice(0,10);return t?`${t.slice(8,10)}-${t.slice(5,7)}-${t.slice(0,4)}`:"—"}
const hoyCL=()=>new Date().toLocaleDateString("en-CA",{timeZone:"America/Santiago"})
const plural=(n,uno,varios)=>`${fN(n)} ${n===1?uno:varios}`
const corta=(a,n=6)=>a.length>n?`${a.slice(0,n).join(", ")} y ${a.length-n} más`:listaY(a)
const listaY=a=>a.length<2?(a[0]||""):`${a.slice(0,-1).join(", ")} ${/^i/i.test(a[a.length-1])?"e":"y"} ${a[a.length-1]}`
const NAVY="#16213E",SLATE="#6E6E73",BORDE="#E5E7EB",ROJO="#B42318",AMBAR="#B25E09",VERDE="#1E7A44",AZUL="#1D4E89",GRIS="#D1D1D6"
const SIT={camino:{l:"En camino",c:AZUL,bg:"#EEF4FB"},reaprobacion:{l:"Volvió a aprobación",c:AMBAR,bg:"#FFFAEB"},por_aprobar:{l:"Por aprobar: no cuenta",c:SLATE,bg:"#F4F5F7"},vencida:{l:"Vencida: no cuenta",c:ROJO,bg:"#FEF3F2"}}
const TIPO={directo:{l:"Mismo diseño",c:VERDE,bg:"#ECFDF3",t:"Viene el mismo diseño, o el mismo color, con otro SKU o en una OC que volvió a aprobación"},categoria:{l:"Otros diseños",c:AMBAR,bg:"#FFFAEB",t:"Su diseño no viene: lo cubre el resto de la categoría"},falta:{l:"Nada lo cubre",c:ROJO,bg:"#FEF3F2",t:"No hay equivalente que alcance: sigue en la compra sugerida"}}

async function traerTodo(armar){const out=[];for(let i=0;i<20;i++){const{data,error}=await armar().range(i*1000,i*1000+999);if(error)throw error;out.push(...(data||[]));if(!data||data.length<1000)break}return out}
const Tag=({c,bg,children,title})=><span title={title} style={{display:"inline-block",padding:"1px 7px",borderRadius:5,fontSize:11,fontWeight:700,color:c,background:bg||c+"14",whiteSpace:"nowrap"}}>{children}</span>
const MOVIL=typeof window!=="undefined"&&window.innerWidth<768
const btn=(act,o={})=>({minHeight:MOVIL?40:32,border:`1px solid ${act?NAVY:"#D1D5DB"}`,background:act?NAVY:"#fff",color:act?"#fff":NAVY,borderRadius:7,padding:"6px 12px",fontSize:12.5,fontWeight:700,cursor:"pointer",...o})
const campo={width:"100%",padding:"8px 10px",border:"1px solid #D1D5DB",borderRadius:7,fontSize:13,background:"#fff",boxSizing:"border-box",fontFamily:"inherit"}
const OCs=({ocs,s})=>[...new Set((ocs||[]).filter(o=>s.includes(o.s)).map(o=>o.oc.replace("OC-","")))].map((o,i)=><span key={o} style={{whiteSpace:"nowrap"}}>{i?", ":""}{o}</span>)
const cubre=r=>r?.repo_equiv!=null&&Number(r.repo_bruta)>Number(r.repo_equiv)?Number(r.repo_bruta)-Number(r.repo_equiv):0

/* ─── Piezas que usa Reposición ─── */

/* Grupos y su resultado, para Reposición, Nueva OC y Plan de compras. on = el pareo está encendido */
export function useEquivGrupos(activo=true,sello,conMiembros=false){
  const[d,setD]=useState({on:false,grupos:[],res:[],miembros:[],nombre:{}})
  useEffect(()=>{if(!activo)return;let vivo=true
    Promise.all([supabase.from('cmp_equiv_grupo').select('*').order('orden'),supabase.from('cmp_equiv_resultado').select('*').eq('aplica',true),
      supabase.from('cmp_param_algoritmo').select('valor').eq('clave','regla_equivalencias').limit(1),conMiembros?traerTodo(()=>supabase.from('cmp_equiv_miembro').select('sku,grupo_id,linea,factor').order('sku')):[]])
      .then(([g,r,p,m])=>{if(vivo&&!g.error)setD({on:Number(p.data?.[0]?.valor)===1,grupos:g.data||[],res:r.data||[],miembros:m,nombre:Object.fromEntries((g.data||[]).map(x=>[x.id,x.nombre]))})}).catch(()=>{})
    return()=>{vivo=false}},[activo,sello,conMiembros])
  return d
}

export const equivCubre=cubre
export function MarcaEquiv({r,nombre}){
  const c=cubre(r);if(!c)return null
  const apl=Number(r.reposicion)<Number(r.repo_bruta),todo=Number(r.repo_equiv)<=0
  return <div style={{marginTop:3,lineHeight:1.2}}><span title={`Pedía ${fN(r.repo_bruta)} u. ${apl?"Se descontaron":"Se descontarían"} ${fN(c)} que cubren sus equivalentes${nombre?` del grupo ${nombre}`:""}: lo que hay o viene con otro SKU. ${apl?"":"El pareo está apagado. "}Detalle en ⓘ y en Planificación › Equivalencias`}
    style={{display:"inline-block",padding:"1px 5px",borderRadius:4,fontSize:10.5,fontWeight:800,color:apl?VERDE:SLATE,background:apl?"#ECFDF3":"#F4F5F7",border:apl?"none":"1px dashed #C7C7CC",whiteSpace:"nowrap"}}>⇆ {apl?(todo?"Lo cubre un equivalente":`Equivalentes cubren ${fN(c)}`):`Un equivalente cubriría ${fN(c)}`}</span></div>
}

/* Paso del cálculo en ⓘ. e = cmp_reposicion_detalle.detalle.equiv */
export function EquivEnCalculo({e}){
  if(!e)return null
  const u=e.unidad,linea=e.alcance&&e.alcance!=="*"&&e.alcance?` · ${e.alcance}`:"",mes=Number(e.d)*30
  const fila=(l,v,sub)=><div style={{display:"flex",justifyContent:"space-between",gap:12,padding:"7px 0",borderTop:"1px solid #F1F2F4"}}><span style={{color:"#3A3A3C"}}>{l}{sub&&<span style={{display:"block",fontSize:11.5,color:SLATE}}>{sub}</span>}</span><b style={{whiteSpace:"nowrap"}}>{v}</b></div>
  const falta=Number(e.falta)>0
  if(Number(e.n)<=1)return <div style={{fontSize:13,color:"#3A3A3C",lineHeight:1.5}}>Es el único producto de <b>{e.grupo}{linea}</b>: no tiene equivalente que lo cubra y pide lo suyo.</div>
  return <>
    <div style={{fontSize:12,color:SLATE,marginBottom:4,lineHeight:1.5}}>Este producto es parte del grupo <b style={{color:"#1C1C1E"}}>{e.grupo}{linea}</b> ({fN(e.n)} productos), que se calcula como si fuera uno solo{u!=="u"?`, en ${u}: cada unidad de este producto aporta ${Number(e.factor).toLocaleString("es-CL",{maximumFractionDigits:2})} ${u}`:""}.</div>
    {fila("Venta del grupo",`${fN(mes)} ${u}/mes`,Number(e.suma)>Number(e.d)*1.02?`Producto por producto suman ${fN(Number(e.suma)*30)}: el que no encontró uno y llevó otro quedaba contado dos veces`:null)}
    {fila("Hay y viene",`${fN(e.pos)} ${u}`,`bodega ${fN(e.bodega)} + en camino ${fN(e.camino)}${Number(e.reaprobacion)?` + OC que volvieron a aprobación ${fN(e.reaprobacion)}`:""}`)}
    {fila("Punto de reorden del grupo",`${fN(e.rop)} ${u}`,`${f1(Number(e.lt)+Number(e.ss))} días de venta (lead time + seguridad)`)}
    {fila("Le falta al grupo",falta?`${fN(e.falta)} ${u}`:"nada por ahora",falta?`para llegar a su stock objetivo de ${fN(e.maxi)} ${u}`:e.fecha?`Próximo pedido estimado: ${fF(e.fecha)}`:null)}
    <div style={{marginTop:8,padding:"8px 12px",borderRadius:8,fontSize:13,lineHeight:1.5,background:!e.activa?"#FFFAEB":Number(e.queda)<Number(e.bruta)?"#ECFDF3":"#F8FAFC",color:!e.activa?AMBAR:Number(e.queda)<Number(e.bruta)?VERDE:"#3A3A3C"}}>
      {!Number(e.bruta)?"Este producto no pide compra. Lo que le sobra ayuda a cubrir a los demás del grupo."
        :Number(e.queda)<Number(e.bruta)?<>{e.activa?`Pide ${fN(e.bruta)} u: sus`:`El pareo está apagado y se piden ${fN(e.bruta)} u. Encendido, sus`} equivalentes {Number(e.queda)>0?<>cubren <b>{fN(Number(e.bruta)-Number(e.queda))}</b> y quedan <b>{fN(e.queda)}</b> por comprar.</>:<><b>las cubren todas</b>.</>}</>
        :"Al grupo le falta todo lo que piden sus productos: los equivalentes no alcanzan a cubrir nada."}</div>
  </>
}

/* ─── Pantalla ─── */

const TOPE=14 // meses que muestra la barra; lo que pasa se corta con una flecha
function BarraMeses({r,contar}){
  const d=Number(r.demanda_dia)*30;if(!(d>0))return <span style={{color:GRIS,fontSize:12}}>sin venta</span>
  const m=v=>Number(v||0)/d,x=v=>`${Math.min(100,v/TOPE*100)}%`,bod=m(r.bodega),cam=m(r.camino),re=contar?m(r.reaprobacion):0,tot=bod+cam+re,rop=m(r.punto_reorden),obj=m(r.nivel_maximo)
  const seg=(ini,largo,fondo,k)=>largo>0&&ini<TOPE?<div key={k} style={{position:"absolute",left:x(ini),width:`calc(${Math.min(TOPE-ini,largo)/TOPE*100}% - 1px)`,top:4,height:14,background:fondo,borderRadius:2}}/>:null
  return <div role="img" aria-label={`Alcanza para ${f1(tot)} meses. Punto de reorden ${f1(rop)}, objetivo ${f1(obj)}`} title={`Bodega ${f1(bod)} + en camino ${f1(cam)}${re?` + volvió a aprobación ${f1(re)}`:""} = ${f1(tot)} meses de venta. Se pide al llegar a ${f1(rop)}; el objetivo es ${f1(obj)}.`} style={{position:"relative",height:22,minWidth:190,background:"#F4F5F7",borderRadius:3}}>
    {seg(0,bod,NAVY,"b")}{seg(bod,cam,"#6B8FC4","c")}{seg(bod+cam,re,"repeating-linear-gradient(45deg,#E0A458 0 5px,#F3D3A4 5px 10px)","r")}
    <div style={{position:"absolute",left:x(rop),top:0,bottom:0,width:2,background:ROJO}}/>
    <div style={{position:"absolute",left:x(obj),top:0,bottom:0,width:0,borderLeft:`2px dotted ${SLATE}`}}/>
    {tot>TOPE&&<span style={{position:"absolute",right:3,top:3,fontSize:11,fontWeight:800,color:"#fff",background:"rgba(22,33,62,.85)",borderRadius:3,padding:"0 4px"}}>{f1(tot)} ▸</span>}
  </div>
}

function Dialogo({titulo,sub,onClose,ancho=560,children}){
  const caja=useRef(null)
  useEffect(()=>{const antes=document.activeElement;caja.current?.querySelector("input,select,textarea,button")?.focus()
    const k=e=>{if(e.key==="Escape")onClose()};window.addEventListener("keydown",k);return()=>{window.removeEventListener("keydown",k);antes?.focus?.()}},[]) // eslint-disable-line react-hooks/exhaustive-deps
  return <div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(15,23,42,.45)",zIndex:400,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
    <div ref={caja} role="dialog" aria-modal="true" aria-label={titulo} onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:12,width:`min(${ancho}px,100%)`,maxHeight:"92vh",overflowY:"auto",boxShadow:"0 20px 50px rgba(0,0,0,.25)"}}>
      <div style={{padding:"14px 18px",borderBottom:`1px solid ${BORDE}`}}><div style={{fontSize:16,fontWeight:800,color:NAVY}}>{titulo}</div>{sub&&<div style={{fontSize:12.5,color:SLATE,marginTop:2,lineHeight:1.45}}>{sub}</div>}</div>
      <div style={{padding:"14px 18px"}}>{children}</div>
    </div>
  </div>
}
const Etq=({l,ayuda,children})=><label style={{display:"block",marginBottom:12}}><span style={{display:"block",fontSize:12.5,fontWeight:700,color:"#3A3A3C",marginBottom:4}}>{l}</span>{children}{ayuda&&<span style={{display:"block",fontSize:11.5,color:SLATE,marginTop:3,lineHeight:1.4}}>{ayuda}</span>}</label>

/* Excepción de un producto: a qué grupo va, en qué línea y cuánto aporta. Sin excepción, mandan las palabras del grupo. */
function EditarProducto({p,grupos,exc,cu,onClose,onListo,onNuevo}){
  const porRegla=eqGrupoDe(p.producto,grupos)
  const[gid,setGid]=useState(exc?(exc.grupo_id??"no"):(p.grupo_id??porRegla?.id??""))
  const g=grupos.find(x=>String(x.id)===String(gid))
  const autoL=g?eqLinea(p.producto,g.lineas):"",autoF=g?eqFactor(p.producto,g.unidad,g.factor_base):1
  const[linea,setLinea]=useState(exc?.linea||"");const[factor,setFactor]=useState(exc?.factor?String(exc.factor):"");const[nota,setNota]=useState(exc?.nota||"")
  const[ocupado,setOcupado]=useState(false);const[err,setErr]=useState("")
  const guardar=async borrar=>{
    setErr("");const f=factor.trim()?Number(factor.replace(",",".")):null
    if(!borrar&&gid===""){setErr("Elige un grupo o “No tiene equivalente”.");return}
    if(f!=null&&!(f>0)){setErr("El aporte debe ser un número mayor que cero.");return}
    setOcupado(true)
    const vuelve=borrar||(g&&porRegla?.id===g.id&&!linea&&f==null&&!nota.trim()) // si queda igual a la regla no hace falta excepción
    const q=vuelve?supabase.from('cmp_equiv_sku').delete().eq('sku',p.sku)
      :supabase.from('cmp_equiv_sku').upsert({sku:p.sku,grupo_id:gid==="no"?null:Number(gid),linea:gid==="no"?null:linea||null,factor:gid==="no"?null:f,producto:p.producto,nota:nota.trim()||null,actualizado_por:cu?.nombre||null,actualizado_at:new Date().toISOString()},{onConflict:'sku'})
    const{error}=await q;setOcupado(false)
    if(error){setErr("No se guardó: "+error.message);return}
    onListo(gid==="no"&&!borrar?`${p.producto} quedó sin equivalente: vuelve a pedir lo suyo.`:`${p.producto}: pareo guardado.`)
  }
  return <Dialogo titulo={p.producto||p.sku} sub={`${p.sku}${p.clasif_abcd?` · clase ${p.clasif_abcd}`:""}${porRegla?` · por palabras clave entra a ${porRegla.nombre}`:" · ninguna palabra clave lo incluye"}`} onClose={onClose}>
    <Etq l="Equivale a los productos de"><select value={String(gid)} onChange={e=>{setGid(e.target.value);setLinea("");setFactor("")}} style={campo}><option value="">Elegir grupo…</option>{grupos.map(x=><option key={x.id} value={x.id}>{x.nombre}{x.activo?"":" (propuesto)"}</option>)}<option value="no">No tiene equivalente: calcularlo por separado</option></select></Etq>
    {g&&g.lineas?.length>0&&<Etq l="Línea" ayuda={g.modo==="linea"?"En este grupo solo se compensan entre sí los de la misma línea.":"Aquí la línea es informativa: compensa toda la categoría."}><select value={linea} onChange={e=>setLinea(e.target.value)} style={campo}><option value="">{autoL?`${autoL} (según su nombre)`:"Sin línea (su nombre no calza con ninguna)"}</option>{g.lineas.filter(l=>l.n!==autoL).map(l=><option key={l.n} value={l.n}>{l.n}</option>)}</select></Etq>}
    {g&&<Etq l={`Cuánto aporta una unidad, en ${g.unidad==="u"?"unidades del grupo":g.unidad}`} ayuda={g.unidad==="u"?"Déjalo vacío para 1 a 1.":"Déjalo vacío para usar las medidas del nombre."}><input value={factor} onChange={e=>setFactor(e.target.value)} inputMode="decimal" placeholder={String(autoF).replace(".",",")} style={campo}/></Etq>}
    <Etq l="Motivo (opcional)"><input value={nota} onChange={e=>setNota(e.target.value)} placeholder="Ej.: el cliente no lo cambia por otro diseño" style={campo}/></Etq>
    {err&&<div role="alert" style={{color:ROJO,fontSize:12.5,fontWeight:600,marginBottom:10}}>{err}</div>}
    <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
      <span>{exc?<button disabled={ocupado} style={btn(false)} onClick={()=>guardar(true)}>Quitar la excepción</button>:onNuevo&&<button style={btn(false)} onClick={onNuevo}>Crear un grupo nuevo</button>}</span>
      <span style={{display:"flex",gap:8}}><button style={btn(false)} onClick={onClose}>Cancelar</button><button disabled={ocupado} style={btn(true)} onClick={()=>guardar(false)}>{ocupado?"Guardando…":"Guardar"}</button></span>
    </div>
  </Dialogo>
}

const lineasATexto=l=>(l||[]).map(x=>`${x.n}: ${x.p}`).join("\n")
const textoALineas=t=>String(t||"").split("\n").map(r=>r.trim()).filter(Boolean).map(r=>{const i=r.indexOf(":");return i>0?{n:r.slice(0,i).trim(),p:r.slice(i+1).trim()}:{n:r,p:r}}).filter(x=>x.n&&x.p)
function EditarGrupo({g,grupos,productos,cu,onClose,onListo}){
  const nuevo=!g.id
  const[f,setF]=useState(()=>({nombre:g.nombre||"",palabras:g.palabras||"",excluir:g.excluir||"perfil, 2da, segunda",unidad:g.unidad||"u",factor_base:String(g.factor_base??1).replace(".",","),modo:g.modo||"categoria",lineas:lineasATexto(g.lineas),activo:g.activo??false,nota:g.nota||""}))
  const[ocupado,setOcupado]=useState(false);const[err,setErr]=useState("")
  const set=(k,v)=>setF(x=>({...x,[k]:v}))
  const borrador={palabras:f.palabras,excluir:f.excluir,lineas:textoALineas(f.lineas)}
  const entran=useMemo(()=>eqPalabras(f.palabras).length?productos.filter(p=>eqCalza(p.producto,borrador)):[],[f.palabras,f.excluir,productos]) // eslint-disable-line react-hooks/exhaustive-deps
  const deOtro=entran.filter(p=>{const o=eqGrupoDe(p.producto,grupos.filter(x=>x.id!==g.id));return o&&(o.activo||!f.activo)&&(o.orden??100)<=(g.orden??100)}).length
  const guardar=async()=>{
    setErr("");const base=Number(f.factor_base.replace(",","."))
    if(f.nombre.trim().length<3){setErr("Ponle un nombre al grupo.");return}
    const pal=eqPalabras(f.palabras)
    if(!pal.length){setErr("Escribe al menos una palabra: es lo que suma productos al grupo.");return}
    if(pal.some(w=>w.length<3)){setErr("Cada palabra necesita al menos 3 letras; con menos entra casi todo el maestro.");return}
    if(!(base>0)){setErr("El aporte por defecto debe ser mayor que cero.");return}
    setOcupado(true)
    const fila={nombre:f.nombre.trim(),palabras:f.palabras.trim(),excluir:f.excluir.trim(),unidad:f.unidad,factor_base:base,modo:f.modo,lineas:borrador.lineas,activo:f.activo,nota:f.nota.trim()||null,actualizado_por:cu?.nombre||null,actualizado_at:new Date().toISOString()}
    const{data,error}=await(nuevo?supabase.from('cmp_equiv_grupo').insert({...fila,orden:Math.max(0,...grupos.map(x=>x.orden||0))+10}):supabase.from('cmp_equiv_grupo').update(fila).eq('id',g.id)).select('id')
    setOcupado(false)
    if(error){setErr(/duplicate|unique/i.test(error.message)?"Ya hay un grupo con ese nombre.":"No se guardó: "+error.message);return}
    if(!data?.length){setErr("No se guardó: tu usuario no puede cambiar los grupos.");return}
    onListo(`Grupo ${fila.nombre} guardado.`,data[0].id)
  }
  const eliminar=async()=>{if(!window.confirm(`¿Eliminar el grupo ${g.nombre}?\n\nSus productos vuelven a calcularse por separado.`))return
    setOcupado(true);const{error}=await supabase.from('cmp_equiv_grupo').delete().eq('id',g.id);setOcupado(false);if(error){setErr("No se eliminó: "+error.message);return}onListo(`Grupo ${g.nombre} eliminado.`)}
  return <Dialogo ancho={820} titulo={nuevo?"Nuevo grupo de equivalencia":`Editar ${g.nombre}`} sub="Los productos entran por las palabras de su nombre, también las líneas de OC escritas a mano. Las tildes, las mayúsculas y el signo de las medidas (150x9 o 150*9) dan lo mismo." onClose={onClose}>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(300px,1fr))",gap:"0 18px"}}>
      <div>
        <Etq l="Nombre"><input value={f.nombre} onChange={e=>set("nombre",e.target.value)} style={campo}/></Etq>
        <Etq l="Entran los que digan (separa con coma)"><input value={f.palabras} onChange={e=>set("palabras",e.target.value)} placeholder="Ej.: siding panel, metal siding" style={campo}/></Etq>
        <Etq l="Quedan fuera los que digan"><input value={f.excluir} onChange={e=>set("excluir",e.target.value)} style={campo}/></Etq>
        <Etq l="Se compensan entre sí"><select value={f.modo} onChange={e=>set("modo",e.target.value)} style={campo}><option value="categoria">Todos los productos del grupo</option><option value="linea">Solo los de la misma línea (color, formato o diseño)</option></select></Etq>
      </div>
      <div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
          <Etq l="Se mide en"><select value={f.unidad} onChange={e=>set("unidad",e.target.value)} style={campo}><option value="u">Unidades</option><option value="m²">m²</option><option value="m">Metros</option></select></Etq>
          <Etq l="Aporte por defecto" ayuda="Si el nombre no trae medidas"><input value={f.factor_base} onChange={e=>set("factor_base",e.target.value)} inputMode="decimal" style={campo}/></Etq>
        </div>
        <Etq l="Líneas (una por fila, nombre: palabras)" ayuda="Se revisan en orden: gana la primera que calza."><textarea value={f.lineas} onChange={e=>set("lineas",e.target.value)} rows={5} placeholder={"Negro: negro, black\nBlanco: blanco, white"} style={{...campo,resize:"vertical",lineHeight:1.5}}/></Etq>
        <label style={{display:"flex",gap:8,alignItems:"center",fontSize:13,fontWeight:600,marginBottom:12,cursor:"pointer"}}><input type="checkbox" checked={f.activo} onChange={e=>set("activo",e.target.checked)}/>Descontar de la compra (sin marcar queda como propuesta)</label>
      </div>
    </div>
    <Etq l="Nota (opcional)"><input value={f.nota} onChange={e=>set("nota",e.target.value)} style={campo}/></Etq>
    <div style={{background:"#F8FAFC",border:`1px solid ${BORDE}`,borderRadius:8,padding:"8px 12px",marginBottom:12,fontSize:12.5}}>
      <b>{plural(entran.length,"producto entra","productos entran")}</b>{entran.some(p=>p.nuevo)&&<>, {fN(entran.filter(p=>p.nuevo).length)} en OC sin venta todavía</>}{deOtro>0&&<span style={{color:AMBAR,fontWeight:700}}> · {plural(deOtro,"ya está","ya están")} en otro grupo que se revisa antes</span>}
      {entran.length>0&&<div style={{maxHeight:130,overflowY:"auto",marginTop:6,color:"#3A3A3C",lineHeight:1.6}}>{entran.slice(0,150).map(p=><div key={p.sku} style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.producto}{borrador.lineas.length>0&&<span style={{color:SLATE}}> · {eqLinea(p.producto,borrador.lineas)||"sin línea"}</span>}</div>)}</div>}
    </div>
    {err&&<div role="alert" style={{color:ROJO,fontSize:12.5,fontWeight:600,marginBottom:10}}>{err}</div>}
    <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
      <span>{!nuevo&&<button disabled={ocupado} style={btn(false,{color:ROJO,borderColor:"#F5C2C0"})} onClick={eliminar}>Eliminar grupo</button>}</span>
      <span style={{display:"flex",gap:8}}><button style={btn(false)} onClick={onClose}>Cancelar</button><button disabled={ocupado} style={btn(true)} onClick={guardar}>{ocupado?"Guardando…":"Guardar"}</button></span>
    </div>
  </Dialogo>
}

const th={padding:"7px 8px",fontSize:11,color:SLATE,fontWeight:700,textAlign:"right",whiteSpace:"normal",lineHeight:1.25,verticalAlign:"bottom",borderBottom:`1px solid ${BORDE}`}
const td={padding:"7px 8px",textAlign:"right",whiteSpace:"nowrap",fontSize:12.5,borderTop:"1px solid #F3F4F6"}
const cero=(v,t)=>Number(v)?t:<span style={{color:GRIS}}>—</span>

export function EquivalenciasAbast({cu,v2App=[],recargar,irRepo}){
  const puede=["admin","dir_general","dir_negocios","analista"].includes(cu?.rol),puedeRegla=["admin","dir_general","dir_negocios"].includes(cu?.rol)
  const[d,setD]=useState(null);const[err,setErr]=useState("")
  const[vista,setVista]=useState("pareo") // pareo | sueltos
  const[sel,setSel]=useState(null)
  const[tabla,setTabla]=useState("pide") // pide | compensa | todos
  const[edProd,setEdProd]=useState(null);const[edGrupo,setEdGrupo]=useState(null)
  const[msg,setMsg]=useState("");const[pend,setPend]=useState(false);const[calc,setCalc]=useState(false)
  const sello=v2App[0]?.calculado_at||null
  const cargar=useCallback(async()=>{
    try{
      const[g,r,m,x,of,res,par]=await Promise.all([supabase.from('cmp_equiv_grupo').select('*').order('orden').order('id'),supabase.from('cmp_equiv_resultado').select('*'),
        traerTodo(()=>supabase.from('cmp_equiv_miembro').select('*').order('sku')),supabase.from('cmp_equiv_sku').select('*'),traerTodo(()=>supabase.from('v_cmp_equiv_oferta').select('*').order('oc_id').order('sku')),
        supabase.from('v_cmp_resumen_calculo').select('inversion,skus_reponer,regla_equivalencias,equiv_calculada,skus_equiv,inversion_equiv').limit(1),supabase.from('cmp_param_algoritmo').select('clave,valor').in('clave',['regla_equivalencias','equiv_reaprobacion','equiv_dias_vencida'])])
      const e=[g,r,x,res,par].find(q=>q.error)?.error;if(e)throw e
      setD({grupos:g.data,res:r.data,miembros:m,exc:x.data,oferta:of,tot:res.data?.[0]||{},par:Object.fromEntries(par.data.map(p=>[p.clave,Number(p.valor)]))});setErr("")
    }catch(e){const t=String(e?.message||e);setErr(/schema cache|does not exist|PGRST205|42P01/i.test(t+(e?.code||""))?"falta instalarlo en la base de datos.":t)}},[])
  useEffect(()=>{cargar();setPend(false)},[cargar,sello])

  const contar=(d?.par?.equiv_reaprobacion??1)===1,on=!!d?.tot?.regla_equivalencias
  const filas=useMemo(()=>(d?.grupos||[]).map(g=>{
    const rs=(d.res||[]).filter(r=>r.grupo_id===g.id),tot=rs.find(r=>r.linea==="*"),ap=rs.filter(r=>r.aplica),ms=d.miembros.filter(m=>m.grupo_id===g.id)
    const falta=ms.reduce((a,m)=>a+Number(m.queda)*Number(m.costo_unitario),0),pide=ms.reduce((a,m)=>a+Number(m.pide)*Number(m.costo_unitario),0),prox=ap.filter(r=>Number(r.demanda_dia)>0).map(r=>String(r.fecha_pedido).slice(0,10)).sort()[0]
    return{g,tot,ap,rs,ms,pide,falta,cubierto:pide-falta,nPide:ms.filter(m=>Number(m.pide)>0).length,faltaEn:ap.filter(r=>Number(r.falta)>0&&r.linea&&r.linea!=="*").map(r=>r.linea),nQueda:ms.filter(m=>Number(m.pide)>0&&Number(m.queda)>0).length,nCubre:ms.filter(m=>Number(m.queda)<Number(m.pide)).length,sinRe:contar?ap.reduce((a,r)=>a+eqSinReaprobacion(r),0):0,prox}
  }),[d,contar])
  const actual=filas.find(f=>f.g.id===sel)||filas.find(f=>f.g.activo)||filas[0]
  const act=filas.filter(f=>f.g.activo),K=k=>act.reduce((a,f)=>a+f[k],0)
  const pareo=useMemo(()=>actual?eqParear(actual.ms,{modo:actual.g.modo,contar}):[],[actual,contar])
  const avisos=useMemo(()=>actual?.tot?eqAvisos({grupo:actual.g,resultados:actual.rs,miembros:actual.ms,pareo,hoy:hoyCL(),contar}):[],[actual,pareo,contar])
  const excDe=useMemo(()=>Object.fromEntries((d?.exc||[]).map(x=>[x.sku,x])),[d])
  const v2de=useMemo(()=>Object.fromEntries(v2App.map(r=>[r.sku,r])),[v2App])

  // SKU nuevos de las OC abiertas que no compensan a nadie: sin grupo, sin venta y sin marcar como «sin equivalente»
  const sueltos=useMemo(()=>{if(!d)return[]
    const en=new Set(d.miembros.map(m=>m.sku)),m=new Map()
    for(const o of d.oferta){if(en.has(o.sku)||o.situacion==="vencida"||Number(v2de[o.sku]?.unid_12m)>0)continue
      const x=m.get(o.sku)||{sku:o.sku,producto:o.producto,q:0,usd:0,ocs:[],sin:excDe[o.sku]&&excDe[o.sku].grupo_id==null};x.q+=Number(o.pendiente);x.ocs.push(o);m.set(o.sku,x)}
    const maestro=eqIndice(v2App.filter(r=>["Reposición","Stock suficiente"].includes(r.estado)&&Number(r.unid_12m)>0))
    return[...m.values()].map(x=>{const pz=eqParecido(x.producto,maestro);return{...x,parecido:pz,llega:x.ocs.map(o=>o.fecha_estimada).filter(Boolean).sort()[0]||""}}).sort((a,b)=>(a.sin?1:0)-(b.sin?1:0)||(Number(b.parecido?.reposicion)>0?1:0)-(Number(a.parecido?.reposicion)>0?1:0)||(b.parecido?.pts||0)-(a.parecido?.pts||0)||String(a.producto).localeCompare(String(b.producto)))
  },[d,v2App,v2de,excDe])
  const nSueltos=sueltos.filter(x=>!x.sin).length
  const productos=useMemo(()=>{const m=new Map(v2App.map(r=>[r.sku,{sku:r.sku,producto:r.producto,nuevo:false}]));(d?.oferta||[]).forEach(o=>{if(!m.has(o.sku))m.set(o.sku,{sku:o.sku,producto:o.producto,nuevo:true})});return[...m.values()].filter(p=>p.producto)},[v2App,d])

  const listo=(t,id)=>{setEdProd(null);setEdGrupo(null);setMsg(t);setPend(true);if(id){setSel(id);setVista("pareo");setTabla("pide")}cargar()}
  const guardarParam=async(clave,valor)=>{const{error}=await supabase.from('cmp_param_algoritmo').update({valor,actualizado_at:new Date().toISOString(),actualizado_por:cu?.nombre||null}).eq('clave',clave);if(error){alert("No se guardó: "+error.message);return false}setPend(true);cargar();return true}
  const encender=async v=>{
    if(!window.confirm(v?`¿Encender el pareo?\n\nLa compra sugerida baja ${fmt(d.tot.inversion_equiv)}: ${fN(d.tot.skus_equiv)} productos dejan de pedir lo que cubren sus equivalentes. Se puede apagar cuando quieras.`:"¿Apagar el pareo?\n\nCada producto vuelve a pedir lo suyo, aunque su equivalente venga en camino."))return
    if(await guardarParam('regla_equivalencias',v?1:0))setMsg(v?"Pareo encendido.":"Pareo apagado.")}
  const cambiarModo=async(g,modo)=>{const{error}=await supabase.from('cmp_equiv_grupo').update({modo,actualizado_por:cu?.nombre||null,actualizado_at:new Date().toISOString()}).eq('id',g.id);if(error){alert("No se guardó: "+error.message);return}listo(`${g.nombre}: ${modo==="linea"?"se compensa solo la misma línea":"se compensa toda la categoría"}.`)}
  const cambiarActivo=async g=>{const{error}=await supabase.from('cmp_equiv_grupo').update({activo:!g.activo,actualizado_por:cu?.nombre||null,actualizado_at:new Date().toISOString()}).eq('id',g.id);if(error){alert("No se guardó: "+error.message);return}listo(`${g.nombre}: ${g.activo?"queda como propuesta":"ahora descuenta la compra"}.`)}
  const aplicar=async()=>{setCalc(true);try{const{error}=await supabase.rpc('fn_cmp_reposicion_v2');if(error)throw error;setPend(false);setMsg("Recalculado.");await cargar();recargar&&recargar("Se aplicó el pareo de equivalencias")}catch(e){if(/timeout|57014/i.test(`${e.message||e} ${e.code||""}`))setMsg("El recálculo está demorando más de lo normal.");else alert("No se pudo recalcular: "+(e.message||e))}finally{setCalc(false)}}

  if(err)return <div role="alert" style={{padding:14,background:"#FEF3F2",color:ROJO,borderRadius:8,fontSize:13}}>No se pudo cargar el pareo: {err} <button style={btn(false,{marginLeft:8})} onClick={cargar}>Reintentar</button></div>
  if(!d)return <div style={{padding:30,textAlign:"center",color:SLATE}}>Cargando el pareo…</div>

  const Kpi=({l,v,sub,c=NAVY,title})=><div title={title} style={{padding:"9px 14px",borderRight:`1px solid ${BORDE}`,borderBottom:`1px solid ${BORDE}`,minWidth:0}}><div style={{fontSize:10.5,fontWeight:700,color:SLATE,textTransform:"uppercase",letterSpacing:.4}}>{l}</div><div style={{fontSize:20,fontWeight:800,color:c,letterSpacing:"-0.01em"}}>{v}</div><div style={{fontSize:11.5,color:SLATE,lineHeight:1.35}}>{sub}</div></div>
  const ocsRe=[...new Set(act.filter(f=>f.sinRe>0).flatMap(f=>f.ms.flatMap(m=>(m.ocs||[]).filter(o=>o.s==="reaprobacion").map(o=>o.oc))))].sort()
  const faltan=act.flatMap(f=>f.ms.filter(m=>Number(m.pide)>0&&Number(m.queda)>0))
  const Aviso=({a})=>{
    if(a.k==="linea")return <><b>{a.linea}:</b> con lo suyo alcanza para {f1(a.meses)} meses. {a.fecha?<>Sola tendría que pedirse el <b>{fF(a.fecha)}</b></>:<b>Sola tendría que pedirse hoy</b>}; hoy la cubren los otros formatos de la categoría.</>
    if(a.k==="diseno")return <><b>Diseños clase A o B que no vienen.</b>{a.agotados.length>0&&<> Agotados: {corta(a.agotados.map(p=>p.producto))}.</>}{a.pronto.length>0&&<> Se agotan antes de 30 días: {corta(a.pronto.map(p=>`${p.producto} (${plural(Math.floor(p.dias),"día","días")})`))}.</>} Si el cliente no cambia uno de estos por otro, sácalo del grupo: haz clic en el producto y elige “No tiene equivalente”.</>
    if(a.k==="reaprobacion")return <><b>Depende de {listaY(a.ocs.map(o=>o.oc))}, que {a.ocs.length>1?"volvieron":"volvió"} a aprobación.</b> Si no se aprueba{a.ocs.length>1?"n":""}, a este grupo le faltarían {fmt(a.monto)}.</>
    if(a.k==="reaprobacion_no")return <><b>{listaY(a.ocs.map(o=>o.oc))} volvi{a.ocs.length>1?"eron":"ó"} a aprobación y no cuenta{a.ocs.length>1?"n":""}:</b> trae{a.ocs.length>1?"n":""} {fN(a.cuanto)} {actual.g.unidad}. Se cambia con la casilla de abajo.</>
    if(a.k==="vencida")return <><b>{listaY(a.ocs.map(o=>`${o.oc} (llegaba el ${fF(o.f)})`))} sigue abierta:</b> sus líneas sin SKU no cuentan porque la fecha venció. Si ya llegó, hay que cerrarla; si no, corregir la fecha.</>
    return <><b>{listaY(a.ocs.map(o=>o.oc))} espera su primera aprobación:</b> no cuenta hasta que se apruebe.</>
  }
  const colProd=(w=290)=>({key:"producto",label:"Producto",width:w,value:r=>r.producto||"",render:r=><div style={{lineHeight:1.3}}><div style={{fontWeight:600,color:"#1C1C1E",overflow:"hidden",textOverflow:"ellipsis"}}>{r.producto}</div><div style={{fontSize:11,color:"#8E8E93"}}>{/^MANUAL-/.test(r.sku)?"escrito a mano en la OC, sin SKU":r.sku}{excDe[r.sku]&&<b style={{color:AZUL}}> · ajustado a mano</b>}</div></div>})
  const num=(key,label,w=88,o={})=>({key,label,width:w,align:"right",ayuda:o.t,value:r=>Number(o.v?o.v(r):r[key])||0,render:r=>{const v=Number(o.v?o.v(r):r[key])||0;return v?<span style={{fontWeight:o.b?700:400,color:o.c||"#1C1C1E"}}>{o.plata?fmt(v):fN(v)}</span>:<span style={{color:o.nada?.(r)?SLATE:GRIS}}>{o.nada?.(r)||"—"}</span>}})
  const U=actual?.g.unidad==="u"?"u":actual?.g.unidad
  const ocTxt=r=>(r.ocs||[]).map(o=>`${o.oc} · ${fN(o.q)} u · ${o.f?fF(o.f):"sin fecha"} · ${SIT[o.s]?.l||o.s}`)
  const colsPide=[colProd(270),{key:"clasif_abcd",label:"Clase",width:72,align:"center",value:r=>r.clasif_abcd||""},
    ...(actual?.g.lineas?.length?[{key:"linea",label:"Línea",width:110,value:r=>r.linea||"—"}]:[]),
    num("vta","Vende al mes",82,{v:r=>Number(r.demanda_dia)*30,t:"Demanda del cálculo de Reposición"}),num("stock","Stock",76),
    {key:"dias",label:"Le queda",width:84,align:"right",value:r=>r.dias==null?99999:Math.floor(r.dias),exportValue:r=>r.dias==null?"":Math.floor(r.dias),render:r=>r.dias==null?"—":<span style={{fontWeight:700,color:r.dias<15?ROJO:r.dias<30?AMBAR:"#1C1C1E"}}>{plural(Math.floor(r.dias),"día","días")}</span>},
    num("pide","Pide",70,{b:true}),num("monto","Pide $",100,{plata:true,nada:r=>Number(r.costo_unitario)?null:"sin costo"}),
    {key:"tipo",label:"Quién lo cubre",width:122,value:r=>TIPO[r.tipo].l,render:r=><Tag c={TIPO[r.tipo].c} bg={TIPO[r.tipo].bg} title={TIPO[r.tipo].t}>{TIPO[r.tipo].l}</Tag>},
    {key:"directo",label:"Equivalente que viene o sobra",width:340,value:r=>[r.propio?`Mismo SKU: ${r.propio} en OC que volvió a aprobación`:"",...r.directo.map(x=>`${x.producto}: ${Math.round(x.cede)}`),...r.comparte.map(x=>`${x.producto}: vienen ${Math.round(x.viene)}`)].filter(Boolean).join(" · "),
      render:r=>r.propio||r.directo.length?<div style={{lineHeight:1.35,whiteSpace:"normal"}}>{r.propio>0&&<div>El mismo SKU: <b>{fN(r.propio)}</b> en <OCs ocs={r.ocs} s={["reaprobacion"]}/></div>}{r.directo.slice(0,2).map(x=><div key={x.sku}>{x.producto}: <b>{fN(x.cede)}</b>{x.viene>0?<span style={{color:SLATE}}> · <OCs ocs={x.ocs} s={["camino","reaprobacion"]}/></span>:<span style={{color:SLATE}}> · en bodega</span>}</div>)}{r.directo.length>2&&<div style={{color:SLATE}}>y {r.directo.length-2} más</div>}</div>:r.comparte.length?<div style={{lineHeight:1.35,whiteSpace:"normal"}}>{r.comparte.slice(0,2).map(x=><div key={x.sku}>{x.producto}: vienen <b>{fN(x.viene)}</b><span style={{color:SLATE}}> · <OCs ocs={x.ocs} s={["camino","reaprobacion"]}/></span></div>)}{r.tipo!=="directo"&&<div style={{color:SLATE}}>{r.tipo==="falta"?"No alcanza":"Solo no alcanza: lo cubre la categoría"}</div>}</div>:<span style={{color:SLATE}}>{r.tipo==="directo"?`Los otros de ${r.linea}`:r.tipo==="categoria"?"Su diseño no viene":"Ninguno"}</span>},
    num("queda","Falta comprar",92,{b:true,c:ROJO}),num("montoQueda","Falta $",100,{plata:true,c:ROJO})]
  const compensa=(actual?.ms||[]).map(m=>({...m,cede:eqCede(m,contar),viene:Number(m.camino)+(contar?Number(m.reaprobacion):0)})).filter(m=>m.cede>0||Number(m.vencida)>0&&!m.en_calculo||Number(m.por_aprobar)>0).sort((a,b)=>b.cede*b.factor-a.cede*a.factor)
  const colsComp=[colProd(310),...(actual?.g.lineas?.length?[{key:"linea",label:"Línea",width:110,value:r=>r.linea||"—"}]:[]),
    num("stock","En bodega",78),num("camino","En camino",78,{c:AZUL}),num("reaprobacion","Volvió a aprobación",90,{c:AMBAR}),
    num("cede","Puede ceder",84,{b:true,t:"Lo que tiene y lo que viene, menos lo que necesita para su propia venta"}),
    num("aporta",`Aporta (${U})`,84,{v:r=>r.cede*Number(r.factor),t:"Lo que puede ceder, en la unidad del grupo"}),
    {key:"ocs",label:"Orden de compra",width:380,value:r=>ocTxt(r).join(" | "),render:r=>r.ocs?.length?<div style={{lineHeight:1.45,whiteSpace:"normal"}}>{r.ocs.slice(0,3).map((o,i)=><div key={i}><b>{o.oc}</b> · {fN(o.q)} u · {o.f?fF(o.f):"sin fecha"} <Tag c={(SIT[o.s]||SIT.camino).c} bg={(SIT[o.s]||SIT.camino).bg}>{SIT[o.s]?.l||o.s}</Tag></div>)}</div>:<span style={{color:SLATE}}>Sobra en bodega</span>}]
  const colsTodos=[colProd(300),...(actual?.g.lineas?.length?[{key:"linea",label:"Línea",width:110,value:r=>r.linea||"—"}]:[]),{key:"clasif_abcd",label:"Clase",width:72,align:"center",value:r=>r.clasif_abcd||""},{key:"estado",label:"Estado en Reposición",width:132,value:r=>r.estado||"No está en el cálculo"},
    num("vta","Vende al mes",80,{v:r=>Number(r.demanda_dia)*30}),num("stock","Stock",76),num("camino","En camino",78,{c:AZUL}),num("reaprobacion","Volvió a aprobación",90,{c:AMBAR}),
    {key:"factor",label:`Aporta c/u (${U})`,width:84,align:"right",value:r=>Number(r.factor),render:r=>Number(r.factor).toLocaleString("es-CL",{maximumFractionDigits:3})},num("pide","Pide",72,{b:true}),num("queda","Queda",72,{b:true,c:ROJO}),{key:"origen",label:"Entró por",width:104,value:r=>r.origen}]
  const fuera=actual?(d.exc||[]).filter(x=>x.grupo_id==null&&eqCalza(x.producto,actual.g)):[]
  const colsSueltos=[colProd(330),{key:"ocs",label:"Orden de compra",width:300,value:r=>r.ocs.map(o=>o.oc_id).join(", "),render:r=><div style={{lineHeight:1.45,whiteSpace:"normal"}}>{r.ocs.slice(0,3).map(o=><div key={o.oc_id}><b>{o.oc_id}</b> · {fN(o.pendiente)} u <Tag c={SIT[o.situacion].c} bg={SIT[o.situacion].bg}>{SIT[o.situacion].l}</Tag></div>)}</div>},
    num("q","Unidades",80,{b:true}),{key:"llega",label:"Llega",width:92,fecha:true,value:r=>r.llega},
    {key:"parecido",label:"Lo más parecido que se vende hoy",width:360,value:r=>r.parecido?.producto||"",render:r=>r.parecido?<div style={{lineHeight:1.35,whiteSpace:"normal"}}>{r.parecido.producto}{r.parecido.mismoCodigo&&<> <Tag c={VERDE} bg="#ECFDF3">mismo diseño</Tag></>}{Number(r.parecido.reposicion)>0&&<div style={{color:AMBAR,fontSize:11.5}}>hoy se piden {fN(r.parecido.reposicion)} u</div>}</div>:<span style={{color:GRIS}}>nada parecido</span>},
    {key:"acc",label:"Pareo",width:150,value:r=>r.sin?"sin equivalente":"",render:r=>r.sin?<Tag c={SLATE}>sin equivalente</Tag>:puede?<button style={btn(false,{padding:"4px 10px",fontSize:12})} onClick={e=>{e.stopPropagation();setEdProd(r)}}>Parear</button>:null}]

  return <div>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:12,flexWrap:"wrap",marginBottom:10}}>
      <div style={{maxWidth:900}}><div style={{fontSize:26,fontWeight:800,color:"#1C1C1E",letterSpacing:"-0.02em"}}>Equivalencias</div>
        <div style={{fontSize:13.5,color:SLATE,lineHeight:1.45}}>Productos que se reemplazan entre sí aunque tengan otro SKU, otra medida o vengan escritos a mano en la OC. Cada grupo se calcula como si fuera un solo producto: lo que viene o sobra de uno descuenta lo que se pide de los otros.</div></div>
      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
        <button aria-pressed={vista==="pareo"} style={btn(vista==="pareo")} onClick={()=>setVista("pareo")}>Pareo por grupo ({filas.length})</button>
        <button aria-pressed={vista==="sueltos"} style={btn(vista==="sueltos")} onClick={()=>setVista("sueltos")}>SKU nuevos sin grupo ({nSueltos})</button>
        {puede&&<button style={btn(false)} onClick={()=>setEdGrupo({})}>Nuevo grupo</button>}
      </div>
    </div>

    {d.tot.equiv_calculada===false&&!pend?<div role="alert" style={{background:"#FEF3F2",border:"1px solid #F5C2C0",borderLeft:`4px solid ${ROJO}`,borderRadius:8,padding:"10px 14px",marginBottom:10,fontSize:13,color:ROJO}}><b>El pareo no se aplicó en la última corrida.</b> Reposición está pidiendo producto por producto. {puede&&<button disabled={calc} style={btn(false,{marginLeft:6})} onClick={aplicar}>{calc?"Recalculando…":"Recalcular"}</button>}</div>
    :<div style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap",background:on?"#ECFDF3":"#FFFAEB",border:`1px solid ${on?"#B7E4C7":"#F5D08A"}`,borderLeft:`4px solid ${on?VERDE:AMBAR}`,borderRadius:8,padding:"8px 14px",marginBottom:10,fontSize:13,color:on?VERDE:"#7A4A06"}}>
      <span style={{flex:1,minWidth:260}}>{on?<><b>Pareo encendido.</b> La compra sugerida, el plan de compras y los controles de Nueva OC ya descuentan los equivalentes.</>:<><b>Pareo apagado.</b> Lo que ves es lo que se descontaría; Reposición sigue pidiendo producto por producto.</>}</span>
      {puedeRegla&&<button style={on?btn(false):btn(true)} onClick={()=>encender(!on)}>{on?"Apagar":"Encender"}</button>}
    </div>}
    {(msg||pend)&&<div role="status" style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:"#EEF4FB",border:"1px solid #C7D3EA",borderRadius:8,padding:"8px 14px",marginBottom:10,fontSize:13,color:AZUL}}><span style={{flex:1,minWidth:240}}><b>{msg}</b>{pend?" Los números se actualizan solos en 1 a 2 minutos.":""}</span>{pend&&<button disabled={calc} style={btn(true)} onClick={aplicar}>{calc?"Recalculando…":"Aplicar ahora"}</button>}{!pend&&<button style={btn(false)} onClick={()=>setMsg("")}>Cerrar</button>}</div>}

    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",background:"#fff",border:`1px solid ${BORDE}`,borderBottom:"none",borderRadius:8,overflow:"hidden",marginBottom:12}}>
      <Kpi l="Piden, producto por producto" v={fmt(K("pide"))} sub={`${plural(K("nPide"),"producto","productos")} de ${plural(act.length,"grupo","grupos")}`}/>
      <Kpi l="Lo cubren equivalentes" v={fmt(K("cubierto"))} c={VERDE} sub={`${plural(K("nCubre"),"producto","productos")}, con lo que hay o viene`}/>
      <Kpi l="Falta comprar" v={fmt(K("falta"))} c={K("falta")>0?ROJO:VERDE} sub={faltan.length===0?"nada por ahora":faltan.length<=2?listaY(faltan.map(m=>m.producto)):plural(faltan.length,"producto","productos")}/>
      <Kpi l="Compra sugerida total" v={fmt(on?d.tot.inversion:Number(d.tot.inversion)-Number(d.tot.inversion_equiv))} sub={on?`sin el pareo serían ${fmt(Number(d.tot.inversion)+Number(d.tot.inversion_equiv))}`:`con el pareo; hoy son ${fmt(d.tot.inversion)}`}/>
      {K("sinRe")>0&&<Kpi l="Sujeto a aprobación" v={fmt(K("sinRe"))} c={AMBAR} title="Faltaría si las OC que volvieron a aprobación no se aprueban" sub={`faltaría sin ${listaY(ocsRe.map(o=>o.replace("OC-","")))}`}/>}
    </div>

    {vista==="pareo"&&<>
      <div style={{background:"#fff",border:`1px solid ${BORDE}`,borderRadius:8,overflowX:"auto",marginBottom:12}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:900}}>
        <thead><tr><th style={{...th,textAlign:"left"}}>Grupo</th><th style={{...th,textAlign:"left"}}>Se compensa</th><th style={th}>Productos que piden</th><th style={th}>Piden</th><th style={th}>Lo cubren equivalentes</th><th style={th}>Falta comprar</th><th style={th}>Venta al mes</th><th style={th}>Hay y viene</th><th style={th}>Alcanza para</th><th style={th}>Próximo pedido</th></tr></thead>
        <tbody>{filas.map(f=>{const s=f===actual,t=f.tot,m=t&&Number(t.demanda_dia)>0?Number(t.posicion)/Number(t.demanda_dia)/30:null
          return <tr key={f.g.id} tabIndex={0} aria-selected={s} onClick={()=>{setSel(f.g.id);setTabla("pide")}} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setSel(f.g.id);setTabla("pide")}}} style={{cursor:"pointer",background:s?"#EEF4FB":"#fff",boxShadow:s?`inset 4px 0 0 ${NAVY}`:"none"}}>
            <td style={{...td,textAlign:"left",fontWeight:700,fontSize:13,paddingLeft:14}}>{f.g.nombre} {!f.g.activo&&<Tag c={SLATE} title="Se calcula y se muestra, pero no descuenta la compra">propuesto</Tag>}</td>
            <td style={{...td,textAlign:"left"}}>{f.g.modo==="linea"?"la misma línea":"toda la categoría"}</td><td style={td}>{cero(f.nPide,fN(f.nPide))}</td><td style={td}>{cero(f.pide,fmt(f.pide))}</td><td style={{...td,fontWeight:700,color:VERDE}}>{cero(f.cubierto,fmt(f.cubierto))}</td><td style={{...td,fontWeight:800,color:ROJO}}>{cero(f.falta,fmt(f.falta))}</td>
            <td style={td}>{t?`${fN(Number(t.demanda_dia)*30)} ${f.g.unidad}`:"—"}</td><td style={td}>{t?`${fN(t.posicion)} ${f.g.unidad}`:"—"}</td><td style={{...td,fontWeight:700}}>{m==null?"—":`${f1(m)} meses`}</td><td style={{...td,color:f.falta>0?ROJO:undefined,fontWeight:f.falta>0?700:400}}>{f.falta>0?`hoy${f.faltaEn.length?`: ${corta(f.faltaEn,3)}`:""}`:fF(f.prox)}</td>
          </tr>})}</tbody></table></div>

      {actual&&<div style={{background:"#fff",border:`1px solid ${BORDE}`,borderRadius:10,padding:"14px 16px",marginBottom:12}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:10}}>
          <div style={{fontSize:17,fontWeight:800,color:NAVY}}>{actual.g.nombre} <span style={{fontSize:12.5,fontWeight:500,color:SLATE}}>· {plural(actual.ms.length,"producto","productos")}{actual.g.unidad!=="u"?`, medidos en ${actual.g.unidad}`:""}</span></div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
            {actual.g.lineas?.length>0&&<><span style={{fontSize:12,color:SLATE}}>Compensa</span>{[["categoria","toda la categoría"],["linea","solo la misma línea"]].map(([k,l])=><button key={k} disabled={!puede} aria-pressed={actual.g.modo===k} style={btn(actual.g.modo===k,{opacity:puede?1:.7})} onClick={()=>{if(actual.g.modo!==k)cambiarModo(actual.g,k)}}>{l}</button>)}</>}
            {puede&&<><button style={btn(false)} onClick={()=>cambiarActivo(actual.g)}>{actual.g.activo?"Dejar como propuesta":"Activar"}</button><button style={btn(false)} onClick={()=>setEdGrupo(actual.g)}>Editar grupo</button></>}
          </div>
        </div>
        {!actual.tot?<div style={{fontSize:13,color:SLATE}}>Todavía no se calcula. Aparece después del próximo recálculo.</div>:<>
        <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:860}}>
          <thead><tr><th style={{...th,textAlign:"left"}}>{actual.g.lineas?.length?"Línea":"Grupo"}</th><th style={th}>Venta al mes</th><th style={{...th,textAlign:"left",width:"30%",minWidth:210}}>Meses de venta que cubre
            <div style={{display:"flex",gap:10,fontWeight:500,marginTop:3,flexWrap:"wrap"}}>{[[NAVY,"bodega"],["#6B8FC4","en camino"],...(contar&&Number(actual.tot.reaprobacion)?[["repeating-linear-gradient(45deg,#E0A458 0 4px,#F3D3A4 4px 8px)","volvió a aprobación"]]:[])].map(([c,l])=><span key={l} style={{display:"inline-flex",alignItems:"center",gap:4}}><span style={{width:10,height:10,borderRadius:2,background:c}}/>{l}</span>)}<span style={{display:"inline-flex",alignItems:"center",gap:4}}><span style={{width:2,height:11,background:ROJO}}/>hay que pedir</span><span style={{display:"inline-flex",alignItems:"center",gap:4}}><span style={{height:11,borderLeft:`2px dotted ${SLATE}`}}/>objetivo</span></div></th>
            <th style={th}>Alcanza para</th><th style={th}>Bodega</th><th style={th}>En camino</th><th style={th}>Volvió a aprobación</th><th style={th}>Piden</th><th style={th}>Le falta</th><th style={th}>Próximo pedido</th></tr></thead>
          <tbody>{[actual.tot,...actual.rs.filter(r=>r.linea!=="*"&&(r.linea||Number(r.demanda_dia)>0)).sort((a,b)=>Number(b.demanda_dia)-Number(a.demanda_dia))].map(r=>{const t=r.linea==="*",m=Number(r.demanda_dia)>0?Number(r.posicion)/Number(r.demanda_dia)/30:null,inf=!r.aplica,f=v=>`${fN(v)}`
            return <tr key={r.linea} style={{background:t?"#F8FAFC":"#fff"}}>
              <td style={{...td,textAlign:"left",fontWeight:t?800:600}}>{t?(actual.g.lineas?.length?"Todo el grupo":actual.g.nombre):r.linea||"Sin línea"}{inf&&<div style={{fontSize:10.5,fontWeight:500,color:SLATE}}>{t?"suma, solo informativa":"si estuviera sola"}</div>}</td>
              <td style={td}>{cero(r.demanda_dia,`${f(Number(r.demanda_dia)*30)} ${U}`)}</td><td style={{...td,textAlign:"left"}}><BarraMeses r={r} contar={contar}/></td><td style={{...td,fontWeight:700}}>{m==null?"—":`${f1(m)} meses`}</td>
              <td style={td}>{cero(r.bodega,f(r.bodega))}</td><td style={{...td,color:AZUL}}>{cero(r.camino,f(r.camino))}</td><td style={{...td,color:AMBAR}}>{cero(r.reaprobacion,f(r.reaprobacion))}</td><td style={td}>{cero(r.pide,f(r.pide))}</td>
              <td style={{...td,fontWeight:800,color:Number(r.falta)?(inf?AMBAR:ROJO):VERDE}}>{Number(r.falta)?f(r.falta):Number(r.demanda_dia)>0?"nada":"—"}</td><td style={td}>{Number(r.demanda_dia)>0?(Number(r.falta)>0?<b style={{color:inf?AMBAR:ROJO}}>hoy</b>:fF(r.fecha_pedido)):"—"}</td>
            </tr>})}</tbody></table></div>
        {Number(actual.tot.demanda_suma)>Number(actual.tot.demanda_dia)*1.05&&<div style={{fontSize:12.5,color:"#3A3A3C",marginTop:8,lineHeight:1.5}}>El grupo vende {fN(Number(actual.tot.demanda_dia)*30)} {U} al mes. Producto por producto el cálculo suma {fN(Number(actual.tot.demanda_suma)*30)}: a cada diseño agotado le estima la venta que perdió, y parte de esa venta ya se hizo con otro diseño del grupo.</div>}
        {avisos.length>0&&<div style={{marginTop:10,display:"grid",gap:6}}>{avisos.map((a,i)=><div key={i} style={{fontSize:12.5,lineHeight:1.5,color:"#5C3B05",background:"#FFFAEB",borderLeft:`3px solid ${AMBAR}`,borderRadius:"0 6px 6px 0",padding:"7px 12px"}}><Aviso a={a}/></div>)}</div>}
        </>}
      </div>}

      {actual?.tot&&<>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8,alignItems:"center"}}>
          {[["pide",`Lo que pide el sistema (${pareo.length})`],["compensa",`Lo que compensa (${compensa.length})`],["todos",`Todos los productos (${actual.ms.length})`]].map(([k,l])=><button key={k} aria-pressed={tabla===k} style={btn(tabla===k)} onClick={()=>setTabla(k)}>{l}</button>)}
          {irRepo&&tabla==="pide"&&<span style={{fontSize:12,color:SLATE}}>Clic en un producto para {puede?"cambiar su pareo":"verlo en Reposición"}.</span>}
        </div>
        <DataGrid key={tabla} columns={tabla==="pide"?colsPide:tabla==="compensa"?colsComp:colsTodos} rows={tabla==="pide"?pareo:tabla==="compensa"?compensa:actual.ms} getRowId={r=>r.sku} exportName={`equivalencias_${actual.g.nombre.toLowerCase().replace(/[^a-z0-9]+/gi,"_")}_${tabla}`}
          title={`${actual.g.nombre}: ${tabla==="pide"?"qué pide el sistema y qué lo cubre":tabla==="compensa"?"qué sobra o viene para cubrir a los demás":"productos del grupo"}`} emptyText={tabla==="pide"?"Ningún producto de este grupo pide compra.":"Sin productos."}
          onRowClick={r=>puede?setEdProd(r):irRepo&&irRepo(r.sku)}/>
        {fuera.length>0&&<div style={{fontSize:12.5,color:"#3A3A3C",marginTop:8,lineHeight:1.7}}><b>Fuera del grupo a mano:</b> {fuera.map((x,i)=><span key={x.sku}>{i?" · ":""}{x.producto}{puede&&<button style={btn(false,{padding:"1px 8px",fontSize:11.5,marginLeft:6})} onClick={()=>setEdProd({sku:x.sku,producto:x.producto})}>Cambiar</button>}</span>)}</div>}
      </>}
      {puedeRegla&&<label style={{display:"flex",gap:8,alignItems:"center",fontSize:12.5,color:"#3A3A3C",marginTop:12,cursor:"pointer"}}><input type="checkbox" checked={contar} onChange={e=>guardarParam('equiv_reaprobacion',e.target.checked?1:0).then(ok=>ok&&setMsg(e.target.checked?"Las OC que volvieron a aprobación cuentan.":"Las OC que volvieron a aprobación no cuentan."))}/>Contar como mercadería que viene las OC que ya se aprobaron una vez y volvieron a aprobación</label>}
      <div style={{fontSize:12,color:SLATE,marginTop:8,lineHeight:1.5}}><b>Cómo se calcula.</b> El grupo usa la misma regla de Reposición, incluida la necesidad por tienda, con la venta real de todos sus productos juntos (la mayor entre los últimos tres meses y los últimos doce). Si lo que hay y viene está sobre el punto de reorden, el grupo no pide nada; si no, lo que falta se reparte entre los productos que piden. Las líneas de OC sin SKU con más de {fN(d.par.equiv_dias_vencida??45)} días de atraso no cuentan.</div>
    </>}

    {vista==="sueltos"&&<>
      <div style={{fontSize:13,color:"#3A3A3C",marginBottom:8,lineHeight:1.5,maxWidth:980}}>Vienen en OC abiertas, todavía no se venden y no están en ningún grupo: si reemplazan a un producto que ya se vende, el sistema va a pedir los dos. Primero van los que se parecen a algo que hoy pide compra. Paréalos con un grupo, o márcalos como “No tiene equivalente”.</div>
      <DataGrid columns={colsSueltos} rows={sueltos} getRowId={r=>r.sku} title="SKU nuevos sin grupo" exportName="sku_nuevos_sin_grupo" emptyText="Todos los SKU nuevos ya tienen grupo." onRowClick={puede?r=>setEdProd(r):undefined} rowStyle={r=>r.sin?{opacity:.6}:{}}/>
    </>}

    {edProd&&<EditarProducto key={edProd.sku} p={edProd} grupos={d.grupos} exc={excDe[edProd.sku]} cu={cu} onClose={()=>setEdProd(null)} onListo={listo} onNuevo={()=>{const w=String(edProd.producto||"").split(/\s+/).filter(x=>/^[A-Za-zÁÉÍÓÚÑáéíóúñ]{3,}$/.test(x)).slice(0,2).join(" ");setEdProd(null);setEdGrupo({palabras:w})}}/>}
    {edGrupo&&<EditarGrupo key={edGrupo.id||"nuevo"} g={edGrupo} grupos={d.grupos} productos={productos} cu={cu} onClose={()=>setEdGrupo(null)} onListo={listo}/>}
  </div>
}
