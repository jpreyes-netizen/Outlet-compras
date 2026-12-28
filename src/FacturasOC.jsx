import{useState,useEffect,useMemo,useCallback,useRef}from'react'
import{supabase}from'./supabase'
import{DataGrid}from'./finanzas/conciliacion/DataGrid'

/* ════════════════════════════════════════════════════════════════════
   FACTURAS POR OC (28-12-2026, pedido de JP)
   Santa Rosa, MDB y otros despachan una OC en varios envíos, cada uno con su guía y su factura.
   · Un agente lee el XML de cada factura (OC, nota de pedido y guía que cita, productos y precios), la asocia
     a su OC o la propone, y la compara con lo recibido en Logística y en BSALE.
   · Aquí se confirma lo que quedó en duda, se busca una factura, se ve cada OC envío por envío y hasta cuánto se
     puede pagar de cada factura. Lo que se reclama o se corrige se vuelve a revisar: si sigue igual, el aviso regresa.
   · La misma pantalla está en Compras y en Finanzas; cada uno parte con los avisos de su área. Un listado de pagos se
     pega desde la planilla y responde factura por factura. Bodega ve en Logística › Recepción lo que falta registrar.
   Las reglas y los números vienen de la base: la pantalla no calcula diferencias por su cuenta.
   SQL: supabase/sql/2026-12-28_compras_facturas_por_oc.sql · Agente: supabase/functions/cmp-agente-facturas
   ════════════════════════════════════════════════════════════════════ */

const fmt=n=>new Intl.NumberFormat("es-CL",{style:"currency",currency:"CLP",maximumFractionDigits:0}).format(n||0)
const fN=n=>new Intl.NumberFormat("es-CL",{maximumFractionDigits:1}).format(n||0)
const fF=f=>{const t=String(f||"").slice(0,10);return t?`${t.slice(8,10)}-${t.slice(5,7)}-${t.slice(0,4)}`:"—"}
const fP=v=>v==null?"—":`${Math.round(v*100)} %`
const fHora=t=>{const d=new Date(t),z={timeZone:"America/Santiago"},dia=x=>x.toLocaleDateString("en-CA",z),h=d.toLocaleTimeString("es-CL",{...z,hour:"2-digit",minute:"2-digit",hour12:false});return dia(d)===dia(new Date())?`hoy ${h}`:`${fF(dia(d))} ${h}`}
const plural=(n,uno,varios)=>`${fN(n)} ${Number(n)===1?uno:varios}`
const sinTilde=t=>String(t||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()
const NAVY="#16213E",SLATE="#6E6E73",BORDE="#E5E7EB",ROJO="#B42318",AMBAR="#B25E09",VERDE="#1E7A44",AZUL="#1D4E89",GRIS="#D1D1D6",INK="#1C1C1E"
const FONDO={[ROJO]:"#FEF3F2",[AMBAR]:"#FFFAEB",[VERDE]:"#ECFDF3",[AZUL]:"#EEF4FB",[SLATE]:"#F4F5F7"}

async function traerTodo(armar){const out=[];for(let i=0;i<20;i++){const{data,error}=await armar().range(i*1000,i*1000+999);if(error)throw error;out.push(...(data||[]));if(!data||data.length<1000)break}return out}
const Tag=({c,children,title})=><span title={title} style={{display:"inline-block",alignSelf:"flex-start",padding:"1px 7px",borderRadius:5,fontSize:11.5,fontWeight:700,color:c,background:FONDO[c]||c+"14",whiteSpace:"nowrap"}}>{children}</span>
const MOVIL=typeof window!=="undefined"&&window.innerWidth<768
const btn=(act,o={})=>({minHeight:MOVIL?40:32,border:`1px solid ${act?NAVY:"#D1D5DB"}`,background:act?NAVY:"#fff",color:act?"#fff":NAVY,borderRadius:7,padding:"6px 12px",fontSize:12.5,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",...o})
const enlace={background:"none",border:"none",padding:0,minHeight:0,lineHeight:"inherit",color:AZUL,fontWeight:700,fontSize:"inherit",cursor:"pointer",textAlign:"left"}
const th={padding:"7px 8px",textAlign:"left",fontSize:11.5,fontWeight:700,color:SLATE,whiteSpace:"nowrap",borderBottom:`1px solid ${BORDE}`,background:"#F8FAFC"}
const td={padding:"7px 8px",fontSize:12.5,borderTop:"1px solid #F1F2F4",verticalAlign:"top",whiteSpace:"normal"}
const der={textAlign:"right",fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"}

const NIVEL={alta:{l:"Segura",c:VERDE},media:{l:"Probable",c:AMBAR},baja:{l:"Solo calza el contenido",c:SLATE},manual:{l:"A mano",c:SLATE}}
const REC={recibida:{l:"Recibida",c:VERDE},parcial:{l:"Llegó en parte",c:ROJO},sin_recepcion:{l:"Sin recepción",c:ROJO},por_registrar:{l:"Falta registrar en la OC",c:AMBAR},ajuste:{l:"Ajuste, sin unidades",c:SLATE},repetida:{l:"Repite una guía",c:ROJO},oc_anulada:{l:"OC anulada",c:ROJO},sin_oc:{l:"Sin OC",c:SLATE}}
const SIT={facturado_de_mas:{l:"Facturado sin recibir",c:ROJO},por_facturar:{l:"Falta una factura",c:AMBAR},sin_facturas:{l:"Sin facturas",c:SLATE},en_curso:{l:"En curso",c:AZUL},cuadrada:{l:"Cuadrada",c:VERDE}}
const FILTRO_OC={cerrar:["Listas para cerrar",o=>o.lista_cerrar],facturado_de_mas:["Facturado sin recibir",o=>o.fact_sin_rec>0],rf:["Recibido sin facturar",o=>o.rec_sin_fact>0],en_curso:["En curso",o=>o.situacion==="en_curso"],cuadrada:["Cuadradas",o=>o.situacion==="cuadrada"]}
// Sin OC también se sabe si la mercadería llegó, por el número de la guía o de la factura
const recDe=f=>f.recepcion==="parcial"&&f.danadas>0&&f.danadas>=f.falta?{l:"Llegó con dañadas",c:AMBAR}:f.recepcion!=="sin_oc"?REC[f.recepcion]||REC.recibida:f.cmp_uds>0||f.log_uds>0?{l:"Llegó, falta la OC",c:AMBAR}:/\bmuestras?\b/i.test(f.oc_texto||"")?{l:"Muestras, sin OC",c:SLATE}:REC.sin_oc
const PAGO={pagada:{l:"Pagada",c:VERDE},parcial:{l:"Pago parcial",c:AMBAR},sin_pagar:{l:"Sin pagar",c:SLATE},compensada_nc:{l:"Compensada con NC",c:SLATE},por_conciliar:{l:"Pagada, falta conciliar",c:AZUL},anticipo:{l:"Cubierta por un anticipo",c:AZUL},por_revisar:{l:"Podría estar pagada",c:AMBAR}}
export const VER={pagar:{l:"Sí",c:VERDE},parcial:{l:"Solo una parte",c:AMBAR},registrar:{l:"Falta registrarla",c:AMBAR},esperar:{l:"Todavía no",c:ROJO},sin_aprobar:{l:"OC sin aprobar",c:ROJO},oc_anulada:{l:"OC anulada",c:ROJO},otra_oc:{l:"Parece de otra OC",c:AMBAR},revisar:{l:"Revisar: podría estar pagada",c:AMBAR},anticipo:{l:"No: la cubre un anticipo",c:AZUL},por_conciliar:{l:"No: ya está pagada",c:AZUL},pagada:{l:"Pagada",c:SLATE},sin_oc:{l:"Falta la OC",c:SLATE}}
const AREAS=["Finanzas","Abastecimiento","Bodega","Dirección"],SUC={cd_mp:"CD Maipú",mp:"Maipú",lg:"La Granja",la:"Los Ángeles"}
const YA_PAGADAS=["por_conciliar","anticipo","por_revisar"],POR_PAGAR=["sin_pagar","parcial"],DE_PAGO=["conciliar","anticipo","revisar"] // las tres últimas son tipos de aviso
const enDias=n=>{const d=new Date();d.setDate(d.getDate()+n);return d.toLocaleDateString("en-CA",{timeZone:"America/Santiago"})}
const RESULTADO={espera:"Se espera al proveedor, según",reclamado:"Reclamado por",corregido:"Corregido por",aceptado:"Aceptado por"}
const masDias=(f,n)=>{const d=new Date(f+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
// Con más de 2 días de plazo en el SII se puede esperar al proveedor: el aviso vuelve cuando quedan 2, aunque caiga en fin de semana
const espera=a=>a.tipo==="reclamar"&&a.fecha>enDias(2)
// Lo reclamado se revisa en una semana, o el día en que vence la factura si es antes: así Finanzas lo ve antes de pagar
const decidir=a=>({a,r:espera(a)?"espera":"reclamado",volver:a.vence&&a.vence>enDias(0)&&a.vence<enDias(7)?a.vence:enDias(7),nota:""})

/* Por qué se puede pagar, o no, en una frase. La usan la ficha, la revisión de listados y Cuentas por pagar. */
export function razonPago(f,banco){
  const sinPago=banco&&POR_PAGAR.includes(f.pago)?` En el banco, cargado al ${fF(banco)}, no hay un pago por ese monto.`:"",lista=x=>(x||[]).join(", "),varias=f.pago_folios?.length>1
  const menos=[f.falta_neto>0&&!f.falta_aceptada&&(f.danadas>0&&f.danadas>=f.falta?`${plural(f.danadas,"unidad llegó dañada","unidades llegaron dañadas")}`:f.uds==null?`${fmt(f.falta_neto)} neto no están recibidos`:`faltan ${plural(f.falta,"unidad","unidades")} por recibir`),
    f.cobro_extra>Math.max(20000,.005*f.neto)&&!f.precio_aceptado&&`cobra ${fmt(f.cobro_extra)} neto más que la OC`,f.exceso_neto>0&&`${fmt(f.exceso_neto)} neto pasan lo aprobado en la OC`,f.anticipo>0&&`un anticipo cubre ${fmt(f.anticipo)}`].filter(Boolean).join(" y ")
  return{pagar:`${fmt(f.pagable)}. Lo que cobra está recibido${f.falta_aceptada||f.precio_aceptado||f.exceso_aceptado?", contando lo que se aceptó":" y al precio de la OC"}${f.anticipo>0?`, y ya se descontó el anticipo de ${fmt(f.anticipo)}`:""}.${sinPago}`,
    parcial:`Hasta ${fmt(f.pagable)} de los ${fmt(f.saldo)} que se deben: ${menos}.${sinPago}`,
    esperar:`Lo que cobra no está recibido en la OC.${sinPago}`,registrar:`Llegó, pero la recepción no está en la OC. Al registrarla queda respaldada.${sinPago}`,
    sin_aprobar:f.oc_pend&&f.oc_pend!==f.oc_id?`Cobra también productos de la ${f.oc_pend}, que ${f.pend_falta?`tiene un cambio sin aprobar: falta ${f.pend_falta}`:"no está aprobada"}.`:f.cambio?`La ${f.oc_id} tiene un cambio sin aprobar${f.cambio_falta?`: falta ${f.cambio_falta}`:""}.`:`La ${f.oc_id} está ${f.oc_estado}.`,
    oc_anulada:`La ${f.oc_id} quedó ${f.oc_estado||"eliminada"}: hay que pasarla a la OC que corresponde o reclamarla.`,otra_oc:`Está en la ${f.oc_id} y sus papeles dicen ${f.otra_oc}: hay que cambiarla de OC o confirmar que está bien.`,
    por_conciliar:`El pago del ${fF(f.pago_fecha)} por ${fmt(f.pago_monto)} ${f.pago_parte?"la incluye":varias?`es de las facturas ${lista(f.pago_folios)}`:f.pago_transf>1?`, en ${f.pago_transf} transferencias, es de esta factura`:"es de esta factura"}${f.pago_otras?.length?` y Finanzas lo tiene en la ${f.pago_otras.join(", la ")}`:" y falta conciliarlo en Finanzas"}. No hay que pagarla de nuevo.`.replace(/ ,/g,","),
    anticipo:`El pago del ${fF(f.pago_fecha)} por ${fmt(f.pago_monto)} salió antes que la factura y en Finanzas no tiene ninguna asociada. No hay que pagarla de nuevo.`,
    revisar:f.pago_como==="sin_destino"?`El ${fF(f.pago_fecha)} salió un pago a proveedores por ${fmt(f.pago_monto)}, justo ${Math.abs(f.pago_monto-f.total)<=1?"el total de esta factura":"lo que se debe"}, y el banco no dice a quién fue. Hay que ver el comprobante antes de pagar.`
      :`El ${fF(f.pago_fecha)} se le pagaron ${fmt(f.pago_monto)}${f.pago_parte?", que calzan con esta factura y también con otras":`, que no calzan con sus facturas${f.pago_otras?.length?` (Finanzas los tiene en la ${f.pago_otras.join(", la ")})`:""}`}. Hay que confirmarlo con el proveedor antes de pagar.`,
    pagada:"Finanzas ya la muestra pagada.",sin_oc:"Primero hay que saber de qué OC es."}[f.veredicto]||""
}

/* Mensaje listo para el proveedor, con las cifras del aviso. Se edita antes de copiarlo. */
function mensajeProveedor(a,f){
  const de=f?`la factura ${f.folio} del ${fF(f.fecha)}${f.oc_id?` (${f.oc_id}${f.guias?.length?`, guía ${f.guias.join(", ")}`:""})`:""}`:"",hola="Hola, ¿cómo estás?\n\n",chao="\n\nQuedamos atentos. Muchas gracias,"
  if(a.tipo==="pago_sin_factura")return`${hola}Revisando nuestros pagos, vemos ${fmt(a.monto)} transferidos que todavía no tienen factura: ${String(a.detalle||"").replace(/\.$/,"")}.\n\n¿Nos la pueden enviar, o decirnos a qué corresponde?${chao}`
  if(a.tipo==="repetida")return`${hola}Las facturas ${f?.folio} y ${f?.repite} cobran la misma guía ${f?.guias?.join(", ")||""}, y la mercadería llegó una sola vez.\n\n¿Nos envían la nota de crédito de una de las dos?${chao}`
  if(a.tipo==="precio"){const dif=String(a.detalle||"").replace(/^Se .*? y sigue igual\. /,"").replace(/ (Quedan? \d+ días?|Hoy es el último día).*$/,"").replace(/ Y \d+ productos más\.$/,"").split(" · ").map(x=>`- ${x}`).join("\n");return`${hola}Estamos revisando ${de} y no calza con los precios de la orden de compra:\n${dif}\n\nEn total son ${fmt(a.monto)} netos de más. ¿Nos confirmas el precio acordado? Si es el de la orden, necesitamos la nota de crédito por la diferencia.${chao}`}
  if(a.tipo==="sin_factura")return`${hola}El ${fF(a.fecha)} recibimos la última entrega de la ${a.oc_id} y todavía no nos llega la factura. ¿Nos la puedes enviar para programar el pago?${chao}`
  if(!f)return""
  const recibidas=Math.max(0,(f.uds||0)-(f.falta||0)),pagada=!POR_PAGAR.includes(f.pago),ya=pagada?" La factura ya está pagada.":""
  if(f.danadas>0&&f.danadas>=f.falta)return`${hola}En ${de}, ${plural(f.danadas,"unidad llegó dañada","unidades llegaron dañadas")} de ${fN(f.uds)}. Quedó anotado al recibir la guía.${ya}\n\n¿Las repones o nos envías una nota de crédito por ${fmt(f.falta_neto)} más IVA?${chao}`
  const cobra=f.uds==null?`Cobra ${fmt(f.neto)} netos y ${f.falta_neto<.99*f.neto?`de eso no tenemos recibidos ${fmt(f.falta_neto)}`:"no tenemos registrado que haya llegado"}.`:`Cobra ${plural(f.uds,"unidad","unidades")} y hasta hoy ${recibidas?`hemos recibido ${fN(recibidas)}: faltan ${fN(f.falta)}`:"no hemos recibido ninguna"}.`
  return`${hola}Estamos revisando ${de}. ${cobra}${ya}\n\n¿Nos confirmas la fecha de entrega o nos envías la nota de crédito por ${fmt(f.falta_neto)} más IVA?${pagada?"":f.pagable>0?" Así podemos programar el pago de lo que ya llegó.":" Con eso podemos programar el pago."}${chao}`
}
const SEV={alta:{c:ROJO,o:0},media:{c:AMBAR,o:1},baja:{c:SLATE,o:2}}
const QUIEN={agente:"la asoció el agente",dte_referencia:"por los documentos que cita la factura",documento_oc:"por el documento subido a la OC",manual:"a mano",sugerido_aceptado:"sugerencia aceptada en Finanzas"}

/* Lo que espera a quien está mirando: Abastecimiento ve también las OC por confirmar; el administrador, todo lo urgente */
const AREA_ROL={analista:"Abastecimiento",jefe_admin_finanzas:"Finanzas",dir_finanzas:"Finanzas",contabilidad:"Finanzas",jefe_bodega:"Bodega",operaciones:"Bodega",jefe_operaciones:"Bodega",dir_operaciones:"Bodega",dir_general:"Dirección",dir_negocios:"Dirección"}
export function usePendientesFacturas(activo=true){
  const[p,setP]=useState(null)
  useEffect(()=>{if(!activo)return;let vivo=true
    const leer=()=>supabase.rpc('fn_cmp_fact_pendientes').then(({data})=>{if(vivo)setP(data||null)},()=>{})
    leer();const t=setInterval(leer,10*60*1000);window.addEventListener("facturas-oc",leer)
    return()=>{vivo=false;clearInterval(t);window.removeEventListener("facturas-oc",leer)}},[activo])
  return p
}
export function useFacturasPorConfirmar(cu){
  const p=usePendientesFacturas(!!cu);if(!p||!cu)return 0
  const altas=x=>p.areas?.[x]?.altas||0,area=AREA_ROL[cu.rol]
  return cu.rol==="admin"?AREAS.reduce((n,x)=>n+altas(x),0):altas(area)+(area==="Abastecimiento"?p.sugerencias||0:0)
}

/* ─── Piezas ─── */

function Panel({titulo,sub,onClose,ancho=1080,children}){
  const caja=useRef(null)
  useEffect(()=>{const antes=document.activeElement;caja.current?.focus()
    const k=e=>{if(e.key==="Escape"&&!document.querySelector("[data-dialogo-fact]"))onClose()};window.addEventListener("keydown",k);return()=>{window.removeEventListener("keydown",k);antes?.focus?.()}},[]) // eslint-disable-line react-hooks/exhaustive-deps
  return <div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(15,23,42,.38)",zIndex:70,display:"flex",justifyContent:"flex-end"}}>
    <div ref={caja} tabIndex={-1} role="dialog" aria-modal="true" aria-label={titulo} onClick={e=>e.stopPropagation()} style={{background:"#fff",width:`min(${ancho}px,100%)`,height:"100%",overflowY:"auto",boxShadow:"-12px 0 40px rgba(0,0,0,.18)",outline:"none"}}>
      <div style={{position:"sticky",top:0,zIndex:2,background:NAVY,color:"#fff",padding:"12px 20px",display:"flex",justifyContent:"space-between",alignItems:"center",gap:12}}>
        <div style={{minWidth:0}}><div style={{fontSize:16,fontWeight:800}}>{titulo}</div>{sub&&<div style={{fontSize:12.5,opacity:.8}}>{sub}</div>}</div>
        <button onClick={onClose} style={{...btn(false),background:"transparent",color:"#fff",borderColor:"rgba(255,255,255,.35)"}}>Cerrar</button>
      </div>
      <div style={{padding:MOVIL?"14px 12px 40px":"16px 20px 48px"}}>{children}</div>
    </div>
  </div>
}

function Dialogo({titulo,sub,onClose,ancho=560,children}){
  const caja=useRef(null)
  useEffect(()=>{const antes=document.activeElement;caja.current?.querySelector("input,select,textarea,button")?.focus()
    const k=e=>{if(e.key==="Escape"){e.stopPropagation();onClose()}};window.addEventListener("keydown",k,true);return()=>{window.removeEventListener("keydown",k,true);antes?.focus?.()}},[]) // eslint-disable-line react-hooks/exhaustive-deps
  return <div data-dialogo-fact="" onClick={e=>{e.stopPropagation();onClose()}} style={{position:"fixed",inset:0,background:"rgba(15,23,42,.45)",zIndex:400,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
    <div ref={caja} role="dialog" aria-modal="true" aria-label={titulo} onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:12,width:`min(${ancho}px,100%)`,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 50px rgba(0,0,0,.25)"}}>
      <div style={{padding:"14px 18px",borderBottom:`1px solid ${BORDE}`}}><div style={{fontSize:16,fontWeight:800,color:NAVY}}>{titulo}</div>{sub&&<div style={{fontSize:12.5,color:SLATE,marginTop:2,lineHeight:1.45}}>{sub}</div>}</div>
      <div style={{padding:"14px 18px"}}>{children}</div>
    </div>
  </div>
}

const Evidencia=({e})=><ul style={{listStyle:"none",margin:"6px 0 0",padding:0}}>{(e||[]).map((x,i)=><li key={i} style={{display:"flex",gap:6,fontSize:12.5,lineHeight:1.5,color:x.ok?"#3A3A3C":AMBAR}}><span aria-hidden="true" style={{fontWeight:800,color:x.ok?VERDE:AMBAR,width:10,flexShrink:0}}>{x.ok?"✓":"!"}</span><span>{x.t}</span></li>)}</ul>

function Barra({l,v,tope,c}){
  const p=tope>0?v/tope:0
  return <div style={{display:"grid",gridTemplateColumns:"82px 1fr 150px",alignItems:"center",gap:10,fontSize:12.5}}>
    <span style={{color:SLATE,fontWeight:600}}>{l}</span>
    <div style={{height:12,background:"#EEF0F3",borderRadius:3,overflow:"hidden"}}><div style={{width:`${Math.min(100,p*100)}%`,height:"100%",background:c}}/></div>
    <span style={{...der,textAlign:"left"}}><b>{fN(v)}</b>{l!=="Pedido"&&<span style={{color:SLATE}}> u. · {fP(p)}</span>}{l==="Pedido"&&<span style={{color:SLATE}}> u.</span>}</span>
  </div>
}

/* ─── Una OC, envío por envío: la usan esta pantalla y la ficha de la OC ─── */

export function EnviosOC({ocId,verFactura,sello}){
  const[d,setD]=useState(null);const[err,setErr]=useState("");const[soloDif,setSoloDif]=useState(true)
  useEffect(()=>{let vivo=true;setErr("");setD(null)
    Promise.all([supabase.from('v_cmp_fact_oc').select('*').eq('oc_id',ocId).limit(1),supabase.from('v_cmp_fact_factura').select('*').or(`oc_id.eq.${ocId},sug_oc.eq.${ocId}`).order('fecha').order('folio'),
      supabase.from('v_cmp_fact_recibido').select('rec_id,fecha,numero_doc,uds,valor').eq('oc_id',ocId).eq('origen','compras').order('fecha'),supabase.from('v_cmp_fact_oc_item').select('*').eq('oc_id',ocId),
      supabase.from('v_cmp_fact_doc').select('libro_id,folio,tipo,fecha,neto,corrige').eq('oc_id',ocId).in('tipo',['56','61']).order('fecha'),supabase.from('v_cmp_fact_reparto').select('*').eq('otra_oc',ocId)])
      .then(async r=>{const mal=r.find(x=>x.error);if(mal)throw mal.error
        // Facturas de otra OC que cobran también productos de esta: aquí se muestra solo su parte
        const parte=Object.fromEntries((r[5].data||[]).map(x=>[x.libro_id,x])),ids=Object.keys(parte);let ajenas=[]
        if(ids.length){const y=await supabase.from('v_cmp_fact_factura').select('*').in('libro_id',ids);if(y.error)throw y.error;ajenas=(y.data||[]).map(f=>({...f,deOC:f.oc_id,uds:f.uds==null?null:parte[f.libro_id].uds,neto:parte[f.libro_id].neto,falta:0,danadas:0}))}
        if(vivo)setD({oc:r[0].data?.[0]||null,facturas:[...(r[1].data||[]).filter(f=>f.oc_id===ocId),...ajenas],porConfirmar:(r[1].data||[]).filter(f=>f.oc_id!==ocId),recs:r[2].data||[],items:r[3].data||[],notas:r[4].data||[]})}).catch(e=>{if(vivo)setErr(e.message||String(e))})
    return()=>{vivo=false}},[ocId,sello])
  // Un envío es una guía con su factura. Si la factura no cita guía, va con el envío que vale lo mismo, con todo lo que llegó un mismo día o con toda la OC; si nada calza, queda en su propia línea.
  const filas=useMemo(()=>{if(!d)return[];const porId=Object.fromEntries(d.recs.map(r=>[r.rec_id,r])),f=[],usadas=new Set()
    const citados=new Set(d.facturas.flatMap(x=>x.rec_ids||[])),libres=()=>d.recs.filter(r=>r.valor>0&&!citados.has(r.rec_id)&&!usadas.has(r.rec_id)),suma=l=>l.reduce((a,r)=>a+Number(r.valor),0)
    const porMonto=x=>{const m=x.deOC?Number(x.neto):Number(x.neto)-(x.tambien||[]).reduce((a,t)=>a+Number(t.neto||0),0),igual=v=>m>0&&Math.abs(v-m)<=.0005*m+1,l=libres(),uno=l.filter(r=>igual(Number(r.valor)));if(uno.length)return uno.slice(0,1)
      for(const dia of new Set(l.map(r=>r.fecha))){const g=l.filter(r=>r.fecha===dia);if(g.length>1&&igual(suma(g)))return g}return l.length>1&&igual(suma(l))?l:[]}
    for(const x of d.facturas){let recs=(x.rec_ids||[]).map(i=>porId[i]).filter(Boolean);if(!recs.length&&!x.guias?.length&&x.recepcion!=="ajuste")recs=porMonto(x);const ya=f.find(y=>y.recs.some(r=>recs.includes(r)));recs.forEach(r=>usadas.add(r.rec_id))
      if(ya){ya.facts.push(x);recs.forEach(r=>{if(!ya.recs.includes(r))ya.recs.push(r)})}else f.push({recs,facts:[x]})}
    for(const r of d.recs)if(!usadas.has(r.rec_id))f.push({recs:[r],facts:[]})
    return f.sort((a,b)=>String(a.recs[0]?.fecha||a.facts[0]?.fecha).localeCompare(String(b.recs[0]?.fecha||b.facts[0]?.fecha)))},[d])
  if(err)return <div role="alert" style={{fontSize:12.5,color:ROJO}}>No se pudo cargar el detalle de envíos: {err}</div>
  if(!d)return <div style={{fontSize:12.5,color:SLATE,padding:"8px 0"}}>Cargando envíos…</div>
  const o=d.oc;if(!o)return <div style={{fontSize:12.5,color:SLATE}}>Esta OC todavía no tiene envíos ni facturas que comparar.</div>
  const mensajes=[
    o.fact_sin_rec>0&&[ROJO,`Facturado y no recibido: ${o.por_plata?"cerca de ":""}${plural(o.fact_sin_rec,"unidad","unidades")}, ${fmt(o.fact_sin_rec_neto)} neto.`],
    o.rec_sin_fact>0&&o.n_facturas>0&&[AMBAR,`Recibido y sin facturar: ${o.por_plata?"cerca de ":""}${plural(o.rec_sin_fact,"unidad","unidades")}, ${fmt(o.rec_sin_fact_neto)} neto.`],
    o.por_recibir>0&&[AZUL,`Falta que lleguen ${plural(o.por_recibir,"unidad","unidades")}, ${fmt(o.por_recibir_neto)} neto.`],
    o.cerrada&&o.uds_rec<o.uds_ped&&[AMBAR,`La OC está ${o.estado} con ${plural(o.uds_ped-o.uds_rec,"unidad","unidades")} menos que lo pedido.`],
    o.cambio_sin_aprobar&&[ROJO,"La OC tiene un cambio sin aprobar: sus facturas no se pagan mientras tanto."],
    o.exceso_neto>0&&[AMBAR,`Llegó y se facturó más de lo aprobado: ${o.por_plata?"":`${plural(o.exceso,"unidad","unidades")}, `}${fmt(o.exceso_neto)} neto.`],
    o.sobreprecio>20000&&[AMBAR,`Cobrado sobre el precio de la OC: ${fmt(o.sobreprecio)} neto.`],
    o.cruzadas>0&&[SLATE,`${plural(o.cruzadas,"unidad calza","unidades calzan")} en el total, pero no en el mismo producto.`],
    o.por_plata&&[SLATE,"Hay facturas sin detalle por producto, así que se compara por monto."],
    ...d.facturas.flatMap(f=>f.deOC?[[SLATE,`La factura ${f.folio}, de la ${f.deOC}, cobra también ${fmt(f.neto)} neto de esta OC: llegó todo en el mismo envío.`]]:(f.tambien||[]).map(t=>[SLATE,`La factura ${f.folio} cobra también ${fmt(t.neto)} neto de la ${t.oc}, que llegaron en el mismo envío.`]))].filter(Boolean)
  const suyas=y=>y.uds==null?0:Number(y.uds)-(y.deOC?0:(y.tambien||[]).reduce((a,t)=>a+Number(t.uds||0),0)) // unidades de la factura que son de esta OC
  const sinGuia=filas.some(x=>!x.recs.length&&x.facts.some(f=>f.recepcion!=="ajuste"&&!f.guias?.length)) // una factura por varias guías, sin decir cuáles
  const estado=x=>{const f=x.facts[0],rec=x.recs.reduce((a,r)=>a+Number(r.uds||0),0),fac=x.facts.reduce((a,y)=>a+suyas(y),0),falta=x.facts.reduce((a,y)=>a+Number(y.falta||0),0)
    if(!f)return sinGuia?[SLATE,"En una factura sin guía"]:o.rec_sin_fact>0||!o.n_facturas?[AMBAR,"Sin factura"]:[SLATE,"Dentro de lo facturado"]
    if(f.recepcion==="ajuste")return[SLATE,"Ajuste de precio"]
    if(f.recepcion==="por_registrar")return[AMBAR,f.log_uds>0?f.log_oc===f.oc_id?"Logística la recibió, no pasó a Compras":f.log_oc?`Está en Logística en la ${f.log_oc}`:"Está en Logística sin OC":"Está en BSALE, falta en Logística"]
    const repe=x.facts.find(y=>y.recepcion==="repetida");if(repe)return[ROJO,`La ${repe.folio} repite la guía`]
    if(f.recepcion==="oc_anulada")return[ROJO,"OC anulada"]
    const rotas=x.facts.reduce((a,y)=>a+Number(y.danadas||0),0);if(rotas>0&&rotas>=falta)return[AMBAR,`${fN(rotas)} llegaron dañadas`]
    if(falta>0)return[ROJO,x.recs.length||falta<fac?`Faltan ${fN(falta)}`:"No recibida"]
    if(!x.recs.length)return[SLATE,f.guia_parecida?`En Logística es la ${f.guia_parecida}`:"Cubierta con lo recibido"]
    if(f.uds==null||rec===fac)return[VERDE,"Calza"]
    return rec>fac?[o.rec_sin_fact>0?AMBAR:SLATE,`Llegaron ${fN(rec-fac)} más`]:[SLATE,"Se compensa en la OC"]}
  const difItem=i=>!o.por_plata&&o.n_facturas>0&&i.uds_rec!==i.uds_fact||i.uds_rec>i.uds_ped||(o.cerrada&&i.uds_rec<i.uds_ped),conDif=d.items.filter(difItem),verItems=!soloDif||(!conDif.length&&d.items.length<=12)?d.items:conDif
  return <div>
    <div style={{display:"grid",gap:6,maxWidth:640,marginBottom:10}}><Barra l="Pedido" v={o.uds_ped} tope={o.uds_ped} c="#AEB7C6"/><Barra l="Recibido" v={o.uds_rec} tope={o.uds_ped} c={VERDE}/>{!o.por_plata&&<Barra l="Facturado" v={o.uds_fact} tope={o.uds_ped} c={AZUL}/>}</div>
    <div style={{fontSize:12.5,color:SLATE,marginBottom:mensajes.length?6:12}}>Neto de la OC {fmt(o.neto_oc)} · recibido {fmt(o.neto_rec)} · facturado {fmt(o.neto_fact)}</div>
    {mensajes.length>0&&<div style={{display:"grid",gap:4,marginBottom:14}}>{mensajes.map(([c,t],i)=><div key={i} style={{fontSize:13,fontWeight:c===SLATE?500:700,color:c}}>{t}</div>)}</div>}
    {d.porConfirmar.length>0&&<div style={{fontSize:13,background:FONDO[AMBAR],borderRadius:8,padding:"8px 12px",marginBottom:12}}><b style={{color:AMBAR}}>Por confirmar:</b> {d.porConfirmar.map((f,i)=><span key={f.libro_id}>{i?", ":""}{verFactura?<button style={enlace} onClick={()=>verFactura(f)}>factura {f.folio}</button>:<b>factura {f.folio}</b>} ({fmt(f.neto)} neto)</span>)}. No se cuentan hasta asociarlas.</div>}
    <div style={{fontSize:13.5,fontWeight:800,color:NAVY,marginBottom:6}}>{plural(o.n_envios,"envío","envíos")} y {plural(o.n_facturas,"factura","facturas")}</div>
    <div style={{overflowX:"auto",border:`1px solid ${BORDE}`,borderRadius:8,marginBottom:16}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:820}}>
      <thead><tr><th style={th}>Guía</th><th style={th}>Llegó</th><th style={{...th,...der}}>Recibido</th><th style={th}>Factura</th><th style={th}>Emitida</th><th style={{...th,...der}}>Facturado</th><th style={{...th,...der}}>Neto</th><th style={th}>Vence</th><th style={th}>Pago</th><th style={th}>Resultado</th></tr></thead>
      <tbody>{filas.map((x,i)=>{const[c,t]=estado(x),f=x.facts;return <tr key={i}>
        <td style={{...td,fontWeight:600}}>{x.recs.length?x.recs.map(r=><div key={r.rec_id}>{r.numero_doc}</div>):<span style={{color:SLATE,fontWeight:400}}>{f[0]?.guias?.length?`${f[0].guias.join(", ")} (no está)`:"no cita guía"}</span>}</td>
        <td style={{...td,whiteSpace:"nowrap"}}>{x.recs.length?x.recs.map(r=><div key={r.rec_id}>{fF(r.fecha)}</div>):<span style={{color:GRIS}}>—</span>}</td>
        <td style={{...td,...der}}>{x.recs.length?x.recs.map(r=><div key={r.rec_id}>{fN(r.uds)}</div>):<span style={{color:GRIS}}>—</span>}</td>
        <td style={td}>{f.length?f.map(y=><div key={y.libro_id}>{verFactura?<button style={enlace} onClick={()=>verFactura(y)}>{y.folio}</button>:y.url_pdf?<a href={y.url_pdf} target="_blank" rel="noreferrer" style={{color:AZUL,fontWeight:700}}>{y.folio}</a>:<b>{y.folio}</b>}</div>):<span style={{color:GRIS}}>—</span>}</td>
        <td style={{...td,whiteSpace:"nowrap"}}>{f.map(y=><div key={y.libro_id}>{fF(y.fecha)}</div>)}</td>
        <td style={{...td,...der}}>{f.map(y=><div key={y.libro_id}>{y.uds==null?"s/d":fN(y.uds)}</div>)}</td>
        <td style={{...td,...der}}>{f.map(y=><div key={y.libro_id}>{fmt(y.neto)}{y.deOC&&<div style={{fontSize:11.5,color:SLATE}}>de la {y.deOC}</div>}</div>)}</td>
        <td style={{...td,whiteSpace:"nowrap"}}>{f.map(y=><div key={y.libro_id}>{fF(y.vence)}</div>)}</td>
        <td style={td}>{f.map(y=><div key={y.libro_id} style={{color:PAGO[y.pago]?.c}}>{PAGO[y.pago]?.l||y.pago}</div>)}</td>
        <td style={td}><Tag c={c}>{t}</Tag></td></tr>})}
        {d.notas.map(n=><tr key={n.libro_id}><td style={{...td,color:SLATE}} colSpan={3}>{n.tipo==="61"?"Nota de crédito":"Nota de débito"}{n.corrige?.length?` a la ${n.corrige.join(", ")}`:""}</td><td style={{...td,fontWeight:700}}>{n.folio}</td><td style={td}>{fF(n.fecha)}</td><td style={td}/><td style={{...td,...der}}>{n.tipo==="61"?"−":""}{fmt(n.neto)}</td><td style={td} colSpan={3}/></tr>)}
        {!filas.length&&<tr><td style={{...td,color:SLATE}} colSpan={10}>Sin guías ni facturas todavía.</td></tr>}</tbody>
    </table></div>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginBottom:6,flexWrap:"wrap"}}>
      <span style={{fontSize:13.5,fontWeight:800,color:NAVY}}>{conDif.length?`${plural(conDif.length,"producto con diferencia","productos con diferencia")} de ${fN(d.items.length)}`:`${plural(d.items.length,"producto","productos")}, sin diferencias`}</span>
      {conDif.length<d.items.length&&(conDif.length>0||d.items.length>12)&&<button style={btn(false)} onClick={()=>setSoloDif(!soloDif)}>{soloDif?"Ver todos los productos":conDif.length?"Ver solo diferencias":"Ocultar"}</button>}
    </div>
    {verItems.length>0&&<div style={{overflowX:"auto",border:`1px solid ${BORDE}`,borderRadius:8}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:720}}>
      <thead><tr><th style={th}>Producto</th><th style={{...th,...der}}>Pedido</th><th style={{...th,...der}}>Recibido</th><th style={{...th,...der}}>Facturado</th><th style={{...th,...der}}>Facturado − recibido</th><th style={{...th,...der}}>Precio OC</th></tr></thead>
      <tbody>{verItems.map(i=>{const dif=i.uds_fact-i.uds_rec;return <tr key={i.oc_item_id}>
        <td style={td}><b style={{fontWeight:600}}>{i.producto}</b>{Number(i.factor)!==1&&<div style={{fontSize:11.5,color:AMBAR}}>La OC pide {fN(i.uds_ped*i.factor)} a {fmt(i.costo/i.factor)}; el proveedor factura de a {fN(i.factor)}</div>}</td>
        <td style={{...td,...der}}>{fN(i.uds_ped)}</td><td style={{...td,...der,color:i.uds_rec>i.uds_ped||(o.cerrada&&i.uds_rec<i.uds_ped)?AMBAR:INK}}>{fN(i.uds_rec)}</td><td style={{...td,...der}}>{o.por_plata?<span style={{color:GRIS}}>s/d</span>:fN(i.uds_fact)}</td>
        <td style={{...td,...der,fontWeight:700,color:o.por_plata||!dif||!o.n_facturas?GRIS:dif>0?ROJO:AMBAR}}>{o.por_plata||!dif||!o.n_facturas?"—":`${dif>0?"+":"−"}${fN(Math.abs(dif))}`}</td><td style={{...td,...der}}>{fmt(i.costo)}</td></tr>})}</tbody>
    </table></div>}
  </div>
}

/* ─── Elegir la OC a mano ─── */

function ElegirOC({f,ocs,onClose,onListo,noEsEsa}){
  const[cand,setCand]=useState(null);const[q,setQ]=useState("");const[ocupado,setOcupado]=useState("");const[err,setErr]=useState("")
  useEffect(()=>{let vivo=true;supabase.rpc('fn_cmp_fact_candidatas',{p_libros:[f.libro_id]}).then(({data,error})=>{if(vivo){setCand(data||[]);if(error)setErr(error.message)}});return()=>{vivo=false}},[f.libro_id])
  const lista=useMemo(()=>{const m=Object.fromEntries((cand||[]).map(c=>[c.oc_id,c]));const t=sinTilde(q).trim()
    return ocs.filter(o=>o.rut===f.rut&&(!t||sinTilde(o.oc_id+" "+o.estado).includes(t))).map(o=>({...o,c:m[o.oc_id]})).sort((a,b)=>(b.c?.puntos||0)-(a.c?.puntos||0)||String(b.fecha).localeCompare(String(a.fecha)))},[cand,ocs,q,f.rut])
  const elegir=async o=>{setOcupado(o.oc_id);setErr("");const{error}=await supabase.rpc('fn_cmp_fact_asociar',{p_libro:f.libro_id,p_oc:o.oc_id});setOcupado("");if(error){setErr(error.message);return}onListo(`Factura ${f.folio} asociada a la ${o.oc_id}.`)}
  return <Dialogo titulo={`¿De qué OC es la factura ${f.folio}?`} sub={`${f.proveedor} · ${fF(f.fecha)} · ${fmt(f.neto)} neto${f.oc_texto?` · cita la OC «${f.oc_texto}»`:""}`} onClose={onClose} ancho={720}>
    <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar por número de OC" aria-label="Buscar OC" style={{width:"100%",padding:"8px 10px",border:"1px solid #D1D5DB",borderRadius:7,fontSize:13,marginBottom:10}}/>
    {err&&<div role="alert" style={{color:ROJO,fontSize:12.5,fontWeight:600,marginBottom:8}}>{err}</div>}
    {!cand&&<div style={{fontSize:12.5,color:SLATE}}>Comparando con las OC del proveedor…</div>}
    {cand&&<div style={{display:"grid",gap:8}}>{lista.slice(0,30).map(o=><div key={o.oc_id} style={{border:`1px solid ${BORDE}`,borderRadius:8,padding:"10px 12px",display:"flex",justifyContent:"space-between",gap:12,alignItems:"flex-start"}}>
      <div style={{minWidth:0}}><b style={{color:NAVY}}>{o.oc_id}</b> {o.c&&<Tag c={NIVEL[o.c.nivel].c}>{NIVEL[o.c.nivel].l}</Tag>}{o.oc_id===f.oc_id&&<Tag c={AZUL}>Es la actual</Tag>}
        <div style={{fontSize:12,color:SLATE}}>{fF(o.fecha)} · {o.estado} · {fmt(o.neto_oc)} neto · facturado {fmt(o.neto_fact)}</div>{o.c&&<Evidencia e={o.c.evidencia}/>}</div>
      <button disabled={!!ocupado||o.oc_id===f.oc_id} style={btn(!!o.c,{opacity:o.oc_id===f.oc_id?.4:1})} onClick={()=>elegir(o)}>{ocupado===o.oc_id?"Asociando…":"Es esta"}</button></div>)}
      {!lista.length&&<div style={{fontSize:12.5,color:SLATE}}>Este proveedor no tiene OC que coincidan.</div>}</div>}
    <div style={{display:"flex",justifyContent:"space-between",gap:8,marginTop:14,flexWrap:"wrap"}}><span>{f.sug_oc&&<button disabled={!!ocupado} style={btn(false)} onClick={()=>{onClose();noEsEsa(f)}}>No es la {f.sug_oc} y no sé cuál es</button>}</span><button style={btn(false)} onClick={onClose}>Cancelar</button></div>
  </Dialogo>
}

/* ─── Una factura: qué cobra, de qué OC es y si llegó ─── */

function FichaFactura({f,banco,puede,onClose,abrirOC,elegir,quitar,verEnvios,reabrir}){
  const[d,setD]=useState(null)
  useEffect(()=>{let vivo=true
    Promise.all([supabase.from('cmp_dte_linea').select('*').eq('libro_id',f.libro_id).order('n'),f.oc_id?supabase.from('v_cmp_fact_oc_item').select('oc_item_id,producto,costo,factor').in('oc_id',[f.oc_id,...(f.tambien||[]).map(t=>t.oc)]):{data:[]},
      supabase.from('cmp_fact_sugerencia').select('*').eq('libro_id',f.libro_id).order('id',{ascending:false}).limit(12),f.oc_id&&f.rec_ids?.length&&!f.compartida?supabase.from('recepciones_items').select('oc_item_id,producto,cantidad').in('recepcion_id',f.rec_ids):{data:null}])
      .then(([l,i,h,r])=>{if(!vivo)return;const llego=r.data?{}:null;for(const x of r.data||[]){const y=llego[x.oc_item_id]=llego[x.oc_item_id]||{p:x.producto,u:0};y.u+=Number(x.cantidad)||0}
        setD({lineas:l.data||[],items:Object.fromEntries((i.data||[]).map(x=>[x.oc_item_id,x])),hist:h.data||[],llego})})
    return()=>{vivo=false}},[f.libro_id,f.oc_id,f.rec_ids,f.compartida])
  const r=recDe(f),uso=d?.hist.find(h=>["automatica","aceptada"].includes(h.estado)&&h.oc_id===f.oc_id)
  const cita=[f.oc_texto&&`OC «${f.oc_texto}»`,f.guias?.length&&`guía ${f.guias.join(", ")}`,f.notas_ped?.length&&`nota de pedido ${f.notas_ped.join(", ")}`].filter(Boolean),rotas=f.danadas>0&&f.danadas>=f.falta
  const llego=[]
  if(f.recepcion==="ajuste")llego.push("Es un ajuste de precio: no trae unidades que recibir.")
  else if(f.recepcion==="oc_anulada")llego.push(`La ${f.oc_id} quedó ${f.oc_estado||"eliminada"}, así que no hay contra qué compararla.`)
  else if(f.recepcion==="repetida")llego.push(`Cobra la guía ${f.guias?.join(", ")}, que ya cobró la factura ${f.repite}. La mercadería llegó una sola vez.`)
  else if(!f.oc_id){if(f.cmp_uds)llego.push(`Logística recibió ${fN(f.cmp_uds)} unidades con ese documento, en la ${f.cmp_ocs?.join(", ")}.`);else if(f.log_uds)llego.push(`Logística recibió ${fN(f.log_uds)} unidades con ese documento, sin OC.`);else llego.push("Sin OC no se puede comparar con lo pedido.")}
  else{
    if(f.uds!=null)llego.push(`Cobra ${plural(f.uds,"unidad","unidades")} y ${f.falta>0?rotas?`${fN(f.danadas)} llegaron dañadas (${fmt(f.falta_neto)} neto)`:`faltan ${fN(f.falta)} por recibir en la OC (${fmt(f.falta_neto)} neto)`:"están recibidas en la OC"}.`)
    else llego.push(f.falta>0?`Cobra ${fmt(f.falta_neto)} neto que no están recibidos en la OC.`:"Lo que cobra está recibido en la OC, comparado por monto.")
    if(f.falta>0&&f.uds>f.falta&&f.cmp_uds==null)llego.push(`La OC tiene ${fN(f.uds-f.falta)} recibidas que ninguna otra factura cubre.`)
    if(f.cmp_uds!=null)llego.push(`Con su ${f.via==="guia"?"guía":"folio"} Logística recibió ${fN(f.cmp_uds)} el ${fF(f.cmp_fecha)}${f.danadas>0?` y anotó ${fN(f.danadas)} dañadas`:""}.${f.difs>0&&!rotas?` ${plural(f.difs,"producto llegó con otra cantidad: está marcado","productos llegaron con otra cantidad: están marcados")} en la tabla.`:""}`)
    else if(f.guia_parecida)llego.push(`Su guía ${f.guias[0]} no está en la OC, pero sí la ${f.guia_parecida}, que ninguna factura cita: parece un error al digitarla.`)
    else if(f.guias?.length)llego.push(`Su guía ${f.guias.join(", ")} no está recibida en la OC.`)
  }
  if(f.log_uds&&f.oc_id&&f.cmp_uds==null)llego.push(`En Logística hay una recepción de ${fN(f.log_uds)} con ese documento${f.log_oc?` en la ${f.log_oc}`:" sin OC"}.`)
  if(f.bs_uds!=null)llego.push(`BSALE tiene ${fN(f.bs_uds)}${f.bs_n>1?` en ${f.bs_n} recepciones`:""}, ${f.bs_sucursal||""}.`);else if(f.bsale_at&&f.uds>0)llego.push("BSALE no tiene una recepción con ese documento.")
  if(f.otra_oc)llego.push(f.cmp_ocs?.includes(f.otra_oc)?`Su guía se recibió en la ${f.otra_oc}.`:`Cita la ${f.otra_oc}, y sus productos no están en la ${f.oc_id}.`)
  const ver=VER[f.veredicto]||VER.sin_oc,pagar=razonPago(f,banco)
  // Lo que llegó con su guía, producto por producto. Si dos líneas son el mismo producto, se muestra en la primera.
  const vistos=new Set(),llegoDe=l=>{if(!d?.llego||!l.oc_item_id)return null;if(vistos.has(l.oc_item_id))return"";vistos.add(l.oc_item_id);return d.llego[l.oc_item_id]?.u||0}
  const sobran=d?.llego?Object.entries(d.llego).filter(([k,x])=>x.u>0&&!d.lineas.some(l=>l.oc_item_id===k)).map(([,x])=>x):[]
  const caja={border:`1px solid ${BORDE}`,borderRadius:8,padding:"12px 14px",marginBottom:12},tit={fontSize:13.5,fontWeight:800,color:NAVY,marginBottom:4}
  return <Panel titulo={`Factura ${f.folio} · ${f.proveedor}`} sub={`Emitida el ${fF(f.fecha)}${f.vence?` · vence el ${fF(f.vence)}`:""} · ${fmt(f.total)} con IVA · ${PAGO[f.pago]?.l||f.pago}`} onClose={onClose}>
    <div style={caja}><div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap"}}><div style={{minWidth:260,flex:1}}><div style={tit}>Orden de compra</div>
      {f.oc_id?<><button style={{...enlace,fontSize:15}} onClick={()=>(abrirOC||verEnvios)(f.oc_id)}>{f.oc_id}</button><span style={{fontSize:12.5,color:SLATE}}> · {f.oc_estado} · {uso?uso.estado==="automatica"?`la asoció el agente el ${fF(uso.resuelta_at)}`:`la asoció ${uso.resuelta_por||"una persona"} el ${fF(uso.resuelta_at)}`:QUIEN[f.oc_match]||"asociada"}</span>{uso&&<Evidencia e={uso.evidencia}/>}
        {(f.tambien||[]).map(t=><div key={t.oc} style={{fontSize:13,marginTop:6,lineHeight:1.5}}>También cobra {plural(t.uds,"unidad","unidades")} de la <button style={enlace} onClick={()=>(abrirOC||verEnvios)(t.oc)}>{t.oc}</button> ({fmt(t.neto)} neto), que llegaron en el mismo envío. Cada OC cuenta lo suyo.</div>)}</>
        :f.sug_id?<><span style={{fontSize:13}}>Parece de la <button style={enlace} onClick={()=>(abrirOC||verEnvios)(f.sug_oc)}>{f.sug_oc}</button> <Tag c={NIVEL[f.sug_nivel].c}>{NIVEL[f.sug_nivel].l}</Tag></span><Evidencia e={f.sug_evidencia}/></>:<span style={{fontSize:13,color:SLATE}}>No tiene OC asociada.</span>}</div>
      <div style={{display:"flex",gap:8,alignItems:"flex-start",flexWrap:"wrap"}}>{f.oc_id&&<button style={btn(false)} onClick={()=>verEnvios(f.oc_id)}>Ver todos los envíos</button>}{puede&&<button style={btn(!f.oc_id)} onClick={()=>elegir(f)}>{f.oc_id?"Cambiar la OC":"Elegir la OC"}</button>}{puede&&f.oc_id&&<button style={btn(false,{color:ROJO})} onClick={()=>quitar(f)}>Quitar</button>}{f.url_pdf&&<a href={f.url_pdf} target="_blank" rel="noreferrer" style={{...btn(false),textDecoration:"none",display:"inline-flex",alignItems:"center"}}>Ver la factura</a>}</div></div></div>
    <div style={caja}><div style={{...tit,display:"flex",gap:8,alignItems:"center"}}>¿Está recibida? <Tag c={r.c}>{r.l}</Tag></div>{llego.map((t,i)=><div key={i} style={{fontSize:13,lineHeight:1.55}}>{t}</div>)}
      <div style={{fontSize:12,color:SLATE,marginTop:4}}>{f.lectura!=="leida"?"No se sabe qué OC o guía cita: falta su documento electrónico.":cita.length?`La factura cita ${cita.join(", ")}.`:"La factura no cita OC, guía ni nota de pedido."}</div></div>
    {f.veredicto!=="pagada"&&<div style={caja}><div style={{...tit,display:"flex",gap:8,alignItems:"center"}}>¿Se puede pagar? <Tag c={ver.c}>{ver.l}</Tag></div><div style={{fontSize:13,lineHeight:1.55}}>{pagar}</div>{f.revision&&<div style={{fontSize:12.5,color:SLATE,marginTop:4,lineHeight:1.5}}>{f.revision}{puede&&<> <button style={{...enlace,fontSize:12.5}} onClick={()=>reabrir(f)}>Deshacer esa revisión</button></>}</div>}</div>}
    {f.oc_id&&f.calce_producto!=null&&<div style={{display:"flex",gap:10,marginBottom:12,flexWrap:"wrap"}}>{[["Productos que están en la OC",fP(f.calce_producto),f.calce_producto<.995],["Al precio de la OC",fP(f.calce_precio),f.calce_precio<.995],["Cobra sobre la OC",fmt(f.cobro_extra),f.cobro_extra>20000]].map(([l,v,mal])=><div key={l} style={{...caja,marginBottom:0,flex:1,minWidth:150}}><div style={{fontSize:11.5,color:SLATE,fontWeight:600}}>{l}</div><div style={{fontSize:20,fontWeight:800,color:mal?AMBAR:NAVY}}>{v}</div></div>)}</div>}
    {!d&&<div style={{fontSize:12.5,color:SLATE}}>Cargando el detalle…</div>}
    {d&&(d.lineas.length?<div style={{overflowX:"auto",border:`1px solid ${BORDE}`,borderRadius:8}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}>
      <thead><tr><th style={th}>En la factura</th><th style={th}>En la OC</th><th style={{...th,...der}}>Unidades</th>{d.llego&&<th style={{...th,...der}}>Llegó con su guía</th>}<th style={{...th,...der}}>Precio neto</th><th style={{...th,...der}}>Precio OC</th><th style={{...th,...der}}>Neto</th></tr></thead>
      <tbody>{d.lineas.map(l=>{const lle=llegoDe(l),i=d.items[l.oc_item_id],pOC=i?i.costo/i.factor*l.oc_factor:null,mal=pOC!=null&&Math.abs(l.precio_neto-pOC)>.005*pOC+1;return <tr key={l.n}><td style={td}>{l.nombre}{l.descripcion&&<div style={{fontSize:11.5,color:SLATE}}>{l.descripcion}</div>}</td><td style={td}>{i?i.producto:<span style={{color:f.oc_id?AMBAR:GRIS}}>{!f.oc_id?"—":l.uds>0&&l.cantidad===1&&l.uds>1?"viene englobado":l.uds>0||l.neto>0?"no está en la OC":"—"}</span>}</td>
        <td style={{...td,...der}}>{l.uds>0?fN(l.uds):"—"}</td>{d.llego&&<td style={{...td,...der,fontWeight:lle!==""&&lle!=null&&lle<l.uds?700:400,color:lle!==""&&lle!=null&&lle<l.uds?ROJO:lle>l.uds?AMBAR:INK}}>{lle==null||lle===""?<span style={{color:GRIS}}>—</span>:fN(lle)}</td>}<td style={{...td,...der,color:mal?ROJO:INK,fontWeight:mal?700:400}}>{l.precio_neto!=null?fmt(l.precio_neto):"—"}</td><td style={{...td,...der}}>{pOC!=null?fmt(pOC):<span style={{color:GRIS}}>—</span>}</td><td style={{...td,...der}}>{fmt(l.neto)}</td></tr>})}</tbody></table></div>
      :<div style={{fontSize:12.5,color:SLATE}}>{f.url_pdf?"Todavía no se lee el detalle de esta factura.":"BSALE no tiene el documento electrónico de esta factura, así que solo se conoce el folio y el monto."}</div>)}
    {sobran.length>0&&<div style={{fontSize:12.5,color:AMBAR,marginTop:8,lineHeight:1.5}}>Con esa guía también llegó, y no está en esta factura: {sobran.slice(0,8).map(x=>`${x.p} (${fN(x.u)})`).join(", ")}{sobran.length>8?` y ${sobran.length-8} más`:""}.</div>}
    {d?.hist.length>0&&<details style={{marginTop:12}}><summary style={{fontSize:12.5,color:SLATE,cursor:"pointer"}}>Historial de la asociación</summary>{d.hist.map(h=><div key={h.id} style={{fontSize:12.5,padding:"4px 0"}}>{fF(h.resuelta_at||h.creada_at)} · {h.oc_id||"No lleva OC"} · {{pendiente:"propuesta por el agente",automatica:"asociada por el agente",aceptada:`asociada por ${h.resuelta_por||"una persona"}`,descartada:`descartada por ${h.resuelta_por||"una persona"}`,desasociada:`quitada por ${h.resuelta_por||"una persona"}`,reemplazada:"reemplazada"}[h.estado]}{h.motivo?` · ${h.motivo}`:""}</div>)}</details>}
  </Panel>
}

/* ─── Revisar un listado de pagos antes de autorizarlo ─── */

// Lee las filas pegadas desde la planilla «Autorización de pagos»: RUT, N° de documento y monto en la misma línea. Lo que no es factura se cuenta aparte.
const esRut=x=>/^\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]$/.test(x),esFecha=x=>/^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}/.test(x)
const aNumero=x=>{const t=String(x).replace(/[$\s]/g,"").replace(/[.,]\d{1,2}$/,"");return /^\d{1,3}([.,]\d{3})*$|^\d+$/.test(t)?Number(t.replace(/[.,]/g,"")):NaN}
export function leerListado(texto){
  const filas=[];let otras=0,monto=0
  for(const l of String(texto||"").split(/\r?\n/)){
    const c=l.split(/\t|;|\s{2,}/).map(x=>x.trim()).filter(Boolean),i=c.findIndex(esRut),plata=x=>!esFecha(x)&&aNumero(x)>=100
    const resto=i<0?[]:c.slice(i+1).filter(x=>!esFecha(x)),folio=resto[0]&&aNumero(resto[0]),m=resto.slice(1).map(aNumero).find(x=>x>0)
    if(i>=0&&folio>0&&m&&!/boleta|honorario|liquidaci/i.test(c.slice(0,i).join(" ")))filas.push({rut:c[i],folio:String(folio),monto:m,nombre:c.slice(0,i).find(x=>/[a-z]{3}/i.test(x)&&!/^(factura|n°)/i.test(x))||""})
    else{const p=c.filter(plata).map(aNumero).pop();if(p&&c.some(x=>/[a-z]{3}/i.test(x))&&!/saldo|fecha|total/i.test(c[0])){otras++;monto+=p}}
  }
  return{filas,otras,monto}
}
// Qué hacer con cada fila: cuánto se puede pagar y por qué
export function decidirFila(r){
  const f=r.factura,no=(l,t,c=ROJO)=>({l,t,c,pagar:0})
  if(r.situacion==="no_existe")return no("Ese folio no existe",r.parecida?`Por ese monto está la factura ${r.parecida}: revisar el número.`:"No está en el libro de compras.")
  if(r.situacion==="repetida")return no("Repetida en el listado","La misma factura viene dos veces.")
  if(r.situacion==="pagada")return no("Ya está pagada","Finanzas la muestra pagada.",AZUL)
  if(r.situacion==="sin_control"){const p=Math.min(r.monto,Number(r.saldo));return{l:"No trabaja con OC",t:`Existe y está impaga${r.monto>p+1?`, pero se deben ${fmt(p)}`:""}. No hay recepción que comparar.`,c:SLATE,pagar:p}}
  const v=VER[r.situacion]||VER.sin_oc,tope=Math.min(r.monto,Number(f?.pagable)||0),t=razonPago(f)
  if(["pagar","parcial"].includes(r.situacion)){const completa=tope>=r.monto-Math.max(1000,.005*r.monto);return{l:completa?"Pagar":`Pagar ${fmt(tope)}`,t:completa?"Está recibida y al precio de la OC.":r.situacion==="pagar"?`El listado trae ${fmt(r.monto)} y se deben ${fmt(f.saldo)}.`:t,c:completa?VERDE:AMBAR,pagar:completa?r.monto:tope}}
  return no(r.situacion==="pagada"?"Ya está pagada":v.l.replace(/^No: /,"").replace(/^./,x=>x.toUpperCase()),t,v.c)
}

function RevisarListado({banco,bancoViejo,avisos,onClose,verFactura}){
  const[texto,setTexto]=useState("");const[r,setR]=useState(null);const[err,setErr]=useState("");const[ocupado,setOcupado]=useState(false);const[copiado,setCopiado]=useState(false)
  const leido=useMemo(()=>leerListado(texto),[texto])
  const revisar=async()=>{setErr("");setOcupado(true);const{data,error}=await supabase.rpc('fn_cmp_fact_listado',{p_filas:leido.filas.map(({rut,folio,monto})=>({rut,folio,monto}))});setOcupado(false)
    if(error){setErr(error.message);return}
    setR(data.map(x=>{const y={...x,monto:Number(x.monto),nombre:x.proveedor||leido.filas[x.fila-1]?.nombre};return{...y,d:decidirFila(y)}}))}
  const tot=r?.reduce((a,x)=>a+x.monto,0)||0,pag=r?.reduce((a,x)=>a+x.d.pagar,0)||0,deten=r?.filter(x=>x.d.pagar<x.monto-1000)||[]
  const favor=r?avisos.filter(a=>a.tipo==="a_favor"&&r.some(x=>x.factura?.proveedor===a.proveedor)):[]
  const resumen=()=>[`Revisión del listado: ${plural(r.length,"factura","facturas")} por ${fmt(tot)}.`,`Se pueden pagar ${fmt(pag)}.`,...(deten.length?["","Por revisar antes de pagar:",...deten.map(x=>`- ${x.nombre}, factura ${x.folio}, ${fmt(x.monto)}: ${x.d.l}. ${x.d.t}`)]:[]),...(favor.length?["","A nuestro favor, para descontar:",...favor.map(a=>`- ${a.titulo}`)]:[])].join("\n")
  return <Dialogo titulo="Revisar un listado de pagos" sub="Copia las filas desde la planilla de autorización y pégalas aquí. Se busca cada factura por su RUT, número y monto." onClose={onClose} ancho={r?1040:680}>
    {!r&&<><textarea aria-label="Filas del listado" value={texto} onChange={e=>setTexto(e.target.value)} rows={9} placeholder={"Forestal Santa Rosa\tFactura\t77.218.854-4\t11068\t26-12-2026\t7.318.500"} style={{width:"100%",padding:"10px 12px",border:"1px solid #D1D5DB",borderRadius:7,fontSize:12.5,lineHeight:1.5,fontFamily:"ui-monospace,monospace",resize:"vertical",whiteSpace:"pre",overflowX:"auto"}}/>
      <div style={{fontSize:12.5,color:texto.trim()&&!leido.filas.length?AMBAR:SLATE,marginTop:6,minHeight:18}}>{!texto.trim()?"Sirve con todas las columnas de la planilla o solo con RUT, número y monto.":leido.filas.length?`${plural(leido.filas.length,"factura reconocida","facturas reconocidas")}${leido.otras?`. ${plural(leido.otras,"fila no es factura","filas no son facturas")} (${fmt(leido.monto)}): no se ${leido.otras===1?"revisa":"revisan"}`:""}.`:"No se reconoce ninguna factura: cada fila tiene que traer el RUT, el número y el monto."}</div>
      {err&&<div role="alert" style={{color:ROJO,fontSize:12.5,fontWeight:600,marginTop:6}}>{err}</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:10}}><button style={btn(false)} onClick={onClose}>Cancelar</button><button disabled={ocupado||!leido.filas.length} style={btn(true,{opacity:leido.filas.length?1:.5})} onClick={revisar}>{ocupado?"Revisando…":"Revisar"}</button></div></>}
    {r&&<><div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:10}}>{[["Listado",fmt(tot),plural(r.length,"factura","facturas"),NAVY],["Se puede pagar",fmt(pag),plural(r.filter(x=>x.d.pagar>0).length,"factura","facturas"),VERDE],["Por revisar",fmt(tot-pag),deten.length?plural(deten.length,"factura","facturas"):"nada",tot-pag>1000?ROJO:SLATE]].map(([l,v,t,c])=><div key={l} style={{flex:1,minWidth:160,border:`1px solid ${BORDE}`,borderRadius:8,padding:"9px 14px"}}><div style={{fontSize:11.5,color:SLATE,fontWeight:600}}>{l}</div><div style={{fontSize:21,fontWeight:800,color:c}}>{v}</div><div style={{fontSize:11.5,color:SLATE}}>{t}</div></div>)}</div>
      {bancoViejo&&<div style={{fontSize:12.5,color:AMBAR,fontWeight:600,marginBottom:8}}>El banco está cargado al {fF(banco)}: lo que se haya pagado después todavía no se ve.</div>}
      <div style={{overflowX:"auto",border:`1px solid ${BORDE}`,borderRadius:8}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}>
        <thead><tr><th style={th}>Factura</th><th style={th}>Proveedor</th><th style={{...th,...der}}>Listado</th><th style={{...th,...der}}>Se puede pagar</th><th style={th}>Resultado</th></tr></thead>
        <tbody>{r.map(x=><tr key={x.fila}><td style={{...td,fontWeight:700}}>{x.factura?<button style={enlace} onClick={()=>verFactura(x.factura.libro_id)}>{x.folio}</button>:x.folio}</td><td style={td}>{x.nombre}</td><td style={{...td,...der}}>{fmt(x.monto)}</td><td style={{...td,...der,fontWeight:700,color:x.d.pagar?x.d.c===AMBAR?AMBAR:INK:GRIS}}>{x.d.pagar?fmt(x.d.pagar):"—"}</td><td style={td}><Tag c={x.d.c}>{x.d.l}</Tag>{x.d.c===VERDE?<span style={{fontSize:12.5,color:SLATE,marginLeft:8}}>{x.d.t}</span>:<div style={{fontSize:12.5,lineHeight:1.45,marginTop:2,color:x.d.c===SLATE?SLATE:INK}}>{x.d.t}</div>}</td></tr>)}</tbody></table></div>
      {favor.length>0&&<div style={{fontSize:13,background:FONDO[AZUL],borderRadius:8,padding:"8px 12px",marginTop:10}}><b style={{color:AZUL}}>A nuestro favor, para descontar:</b> {favor.map(a=>a.titulo.replace(" a nuestro favor","")).join(" · ")}</div>}
      {leido.otras>0&&<div style={{fontSize:12.5,color:SLATE,marginTop:8}}>{plural(leido.otras,"fila no es factura y no se revisó","filas no son facturas y no se revisaron")}: {fmt(leido.monto)}.</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12,flexWrap:"wrap"}}><button style={btn(false)} onClick={()=>{setR(null);setTexto("")}}>Revisar otro</button><button style={btn(false)} onClick={async()=>{try{await navigator.clipboard.writeText(resumen());setCopiado(true)}catch(e){setErr("No se pudo copiar")}}}>{copiado?"Copiado":"Copiar el resultado"}</button><button style={btn(true)} onClick={onClose}>Listo</button></div></>}
  </Dialogo>
}

/* ─── Pantalla ─── */

const Kpi=({l,v,sub,c=NAVY,onClick})=><button onClick={onClick} style={{textAlign:"left",background:"#fff",border:`1px solid ${BORDE}`,borderRadius:8,padding:"9px 14px",flex:1,minWidth:170,cursor:"pointer",font:"inherit"}}>
  <div style={{fontSize:11.5,color:SLATE,fontWeight:600}}>{l}</div><div style={{fontSize:22,fontWeight:800,color:c,letterSpacing:"-0.02em"}}>{v}</div><div style={{fontSize:11.5,color:SLATE}}>{sub}</div></button>
const Chips=({ops,v,set})=><div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8}}>{ops.filter(o=>o[2]!==0||o[0]===v||!o[0]).map(([k,l,n])=><button key={k} aria-pressed={v===k} style={btn(v===k)} onClick={()=>set(k)}>{l}{n!=null?` · ${n}`:""}</button>)}</div>

export function FacturasOC({abrirOC}){
  const[vista,setVista]=useState("resolver");const[q,setQ]=useState("")
  const[d,setD]=useState(null);const[est,setEst]=useState(null);const[err,setErr]=useState("");const[msg,setMsg]=useState(null)
  const[fSit,setFSit]=useState("");const[fRec,setFRec]=useState("");const[fAreaSel,setFArea]=useState(null);const[verBaja,setVerBaja]=useState(false);const[gestionados,setGestionados]=useState(false)
  const[panel,setPanel]=useState(null);const[elegir,setElegir]=useState(null);const[cierre,setCierre]=useState(null);const[msj,setMsj]=useState(null)
  const[ocupado,setOcupado]=useState("");const[leyendo,setLeyendo]=useState("");const[lineas,setLineas]=useState(null);const[sello,setSello]=useState(0);const[listado,setListado]=useState(false)
  const fArea=fAreaSel??est?.area??"" // parte con los avisos del área de quien entra

  const cargar=useCallback(async()=>{setErr("")
    try{const e=await supabase.rpc('fn_cmp_fact_estado');if(e.error)throw e.error;setEst(e.data)
      const[f,o,a,p]=await Promise.all([traerTodo(()=>supabase.from('v_cmp_fact_factura').select('*').order('fecha',{ascending:false}).order('libro_id')),traerTodo(()=>supabase.from('v_cmp_fact_oc').select('*').order('oc_id',{ascending:false})),
        traerTodo(()=>supabase.from('v_cmp_fact_aviso').select('*').order('monto',{ascending:false}).order('clave')),traerTodo(()=>supabase.from('v_cmp_fact_proveedor').select('*').order('neto_fact',{ascending:false,nullsFirst:false}).order('rut'))])
      setD({f,o,a,p});setSello(s=>s+1);window.dispatchEvent(new Event("facturas-oc"))
    }catch(e){setErr(e.message||String(e))}},[])
  useEffect(()=>{cargar()},[cargar])
  // Los productos de las facturas se traen solo si se busca por palabra
  const texto=sinTilde(q).trim();useEffect(()=>{if(lineas||texto.replace(/[^a-z]/g,"").length<3)return;let vivo=true;traerTodo(()=>supabase.from('cmp_dte_linea').select('libro_id,nombre,descripcion,codigo').order('libro_id').order('n')).then(l=>{if(!vivo)return;const m={};for(const x of l)m[x.libro_id]=(m[x.libro_id]||"")+" "+sinTilde(`${x.nombre} ${x.descripcion||""} ${x.codigo||""}`);setLineas(m)},()=>{});return()=>{vivo=false}},[texto,lineas])

  const idx=useMemo(()=>{const f={},o={};if(!d)return{f,o};for(const x of d.f){f[x.libro_id]=sinTilde([x.folio,...(x.guias||[]),...(x.notas_ped||[]),x.oc_id,...(x.tambien||[]).map(t=>t.oc),x.sug_oc,x.proveedor].join(" "))+(lineas?.[x.libro_id]||"");for(const oc of[x.oc_id,...(x.tambien||[]).map(t=>t.oc)])if(oc)o[oc]=(o[oc]||"")+" "+f[x.libro_id]}
    for(const x of d.o)o[x.oc_id]=sinTilde(`${x.oc_id} ${x.proveedor} `)+(o[x.oc_id]||"");return{f,o}},[d,lineas])
  const pasa=t=>!texto||texto.split(/\s+/).every(w=>(t||"").includes(w))
  const facturas=useMemo(()=>d?d.f.filter(x=>pasa(idx.f[x.libro_id])):[],[d,idx,texto]) // eslint-disable-line react-hooks/exhaustive-deps
  const ocs=useMemo(()=>d?d.o.filter(x=>(x.n_facturas||x.n_envios)&&pasa(idx.o[x.oc_id])):[],[d,idx,texto]) // eslint-disable-line react-hooks/exhaustive-deps
  const porId=useMemo(()=>Object.fromEntries((d?.f||[]).map(x=>[x.libro_id,x])),[d])
  // Una OC con facturas propuestas y sin confirmar no está «sin facturas»
  const porConf=useMemo(()=>{const m={};for(const x of d?.f||[])if(x.sug_oc)m[x.sug_oc]=(m[x.sug_oc]||0)+1;return m},[d])
  const sitDe=o=>o.lista_cerrar?{l:"Lista para cerrar",c:VERDE}:porConf[o.oc_id]&&(o.situacion==="sin_facturas"||o.situacion==="por_facturar")?{l:`${porConf[o.oc_id]} por confirmar`,c:AMBAR}:SIT[o.situacion]
  const sug=facturas.filter(x=>x.sug_id).sort((a,b)=>({alta:0,media:1,baja:2}[a.sug_nivel]-{alta:0,media:1,baja:2}[b.sug_nivel])||String(b.fecha).localeCompare(String(a.fecha))),seguras=sug.filter(x=>x.sug_nivel==="alta")
  const avisosQ=useMemo(()=>d?d.a.filter(a=>pasa(a.libro_id?idx.f[a.libro_id]:a.oc_id?idx.o[a.oc_id]:sinTilde(a.proveedor))):[],[d,idx,texto]) // eslint-disable-line react-hooks/exhaustive-deps
  // Lo de severidad baja es orden de datos: se muestra solo si se pide o si se está buscando algo
  const abiertosTodos=avisosQ.filter(a=>!a.gestionado),nBaja=abiertosTodos.filter(a=>a.severidad==="baja").length,nRut=abiertosTodos.filter(a=>a.tipo==="sin_rut").length,abiertos=abiertosTodos.filter(a=>verBaja||texto||a.severidad!=="baja")
  const avisos=(gestionados?avisosQ.filter(a=>a.gestionado):abiertos).filter(a=>!fArea||a.area===fArea).sort((a,b)=>SEV[a.severidad].o-SEV[b.severidad].o||(a.tipo==="sin_rut")-(b.tipo==="sin_rut")||b.monto-a.monto)
  const k=useMemo(()=>{if(!d)return null;const s=(l,c)=>l.reduce((a,x)=>a+Number(x[c]||0),0),con=d.f.filter(x=>x.oc_id).length,fr=d.o.filter(o=>o.fact_sin_rec>0),rf=d.o.filter(o=>o.rec_sin_fact>0),deuda=d.f.filter(x=>x.oc_id&&POR_PAGAR.includes(x.pago)),ya=d.f.filter(x=>YA_PAGADAS.includes(x.pago)),cer=d.o.filter(o=>o.lista_cerrar)
    return{con,tot:d.f.length,deuda:s(deuda,"saldo")-s(deuda,"anticipo"),resp:s(deuda,"pagable"),ya:s(ya,"saldo"),nya:ya.length,fr:s(fr,"fact_sin_rec_neto"),nfr:fr.length,rf:s(rf,"rec_sin_fact_neto"),nrf:rf.length,cer:cer.length,cuotas:s(cer,"cuotas_monto"),sug:d.f.filter(x=>x.sug_id).length}},[d])
  const puede=!!est?.puede,aprueba=!!est?.aprueba,bancoViejo=est?.banco_dias>=4

  const hacer=async(id,fn,args,ok)=>{setOcupado(id);setMsg(null);const{error}=await supabase.rpc(fn,args);setOcupado("");if(error){setMsg({ok:false,t:error.message});return false}setMsg({ok:true,t:ok});await cargar();return true}
  const asociar=f=>hacer(f.libro_id,'fn_cmp_fact_asociar',{p_libro:f.libro_id,p_oc:f.sug_oc},`Factura ${f.folio} asociada a la ${f.sug_oc}.`)
  const sinOC=f=>hacer(f.libro_id,'fn_cmp_fact_descartar',{p_libro:f.libro_id},`La factura ${f.folio} quedó marcada como compra sin OC.`)
  const noEsEsa=f=>hacer(f.libro_id,'fn_cmp_fact_descartar',{p_libro:f.libro_id,p_oc:f.sug_oc},`La factura ${f.folio} no es de la ${f.sug_oc}: no se vuelve a proponer.`)
  const asociarSeguras=()=>hacer("todas",'fn_cmp_fact_aceptar',{p_ids:seguras.map(x=>x.sug_id)},`${plural(seguras.length,"factura asociada","facturas asociadas")}.`)
  const quitar=async f=>{if(!window.confirm(`¿Quitar la factura ${f.folio} de la ${f.oc_id}?`))return;if(await hacer(f.libro_id,'fn_cmp_fact_desasociar',{p_libro:f.libro_id},`Factura ${f.folio} quitada de la ${f.oc_id}.`))setPanel(null)}
  const usarRut=async a=>{const rut=a.accion.replace("Usar el RUT ","");if(!window.confirm(`¿Guardar el RUT ${rut} en la ficha de ${a.proveedor}?`))return;setOcupado(a.clave)
    const{data,error}=await supabase.from('proveedores').update({rut}).eq('nombre',a.proveedor).is('rut',null).select('id');let mal=error?.message;if(!mal&&!data?.length){const r=await supabase.from('proveedores').update({rut}).eq('nombre',a.proveedor).eq('rut','').select('id');mal=r.error?.message||(!r.data?.length?"la ficha ya tiene RUT":null)}
    setOcupado("");setMsg(mal?{ok:false,t:`No se guardó: ${mal}`}:{ok:true,t:`RUT guardado. Usa «Leer ahora» para que el agente busque las facturas de ${a.proveedor}.`});if(!mal)cargar()}
  const leer=async()=>{setMsg(null);let leidas=0,asoc=0,mal=0
    for(let i=0;i<12;i++){setLeyendo(i?"Sigue leyendo…":"Leyendo facturas…")
      const{data,error}=await supabase.functions.invoke('cmp-agente-facturas',{body:{origen:"manual"}})
      if(error){let t=error.message;try{t=(await error.context.json()).error||t}catch(e){/* sin detalle */}setLeyendo("");setMsg({ok:false,t:`No se pudo leer: ${t}`});await cargar();return}
      leidas+=data.leidas||0;asoc+=data.asociadas||0;mal+=data.sin_leer||0;if(!data.quedan||(!data.leidas&&!data.verificadas))break;setLeyendo(`Leyendo… quedan ${data.quedan}`)}
    setLeyendo("");setMsg({ok:!mal||leidas>0,t:(leidas||asoc?`${plural(leidas,"factura leída","facturas leídas")}${asoc?`, ${plural(asoc,"asociada","asociadas")} por el agente`:""}.`:mal?"":"No había facturas nuevas.")+(mal?` ${plural(mal,"factura no se pudo leer","facturas no se pudieron leer")}: el agente reintenta mañana.`:"")});await cargar()}
  const cambiarAuto=async()=>{if(!window.confirm(est.auto?"El agente dejará de asociar solo: todas las facturas esperarán confirmación. ¿Seguir?":"El agente asociará solo las facturas seguras: las que traen la OC o la guía correcta y calzan en productos y monto. Las demás esperan confirmación. ¿Encenderlo?"))return;hacer("auto",'fn_cmp_fact_auto',{p_on:!est.auto},est.auto?"El agente ya no asocia solo.":"El agente asocia solo las facturas seguras desde la próxima lectura.")}

  const num=(key,label,width=96,o={})=>({key,label,width,align:"right",value:r=>Number(r[key])||0,render:r=>Number(r[key])?<span style={{fontWeight:o.b?700:400,color:o.c||INK}}>{o.plata?fmt(r[key]):fN(r[key])}</span>:<span style={{color:GRIS}}>—</span>})
  const pct=(key,de,label,width=100)=>({key,label,width,align:"right",value:r=>r[de]?r[key]/r[de]:-1,exportValue:r=>r[de]?Math.round(r[key]/r[de]*100)/100:"",render:r=>r[de]?fP(r[key]/r[de]):<span style={{color:GRIS}}>—</span>})
  const colsF=[
    {key:"folio",label:"Factura",width:104,value:r=>r.folio,render:r=><b>{r.folio}</b>},{key:"proveedor",label:"Proveedor",width:220,value:r=>r.proveedor},{key:"fecha",label:"Emitida",width:104,fecha:true,value:r=>r.fecha},
    {key:"oc_id",label:"OC",width:160,value:r=>r.oc_id?[r.oc_id,...(r.tambien||[]).map(t=>t.oc)].join(" y "):r.sug_oc?`por confirmar: ${r.sug_oc}`:"",render:r=>r.oc_id?<b style={{color:AZUL}} title={r.tambien?`También cobra productos de la ${r.tambien.map(t=>t.oc).join(" y la ")}`:undefined}>{r.oc_id}{r.tambien?` +${r.tambien.length}`:""}</b>:r.sug_oc?<span style={{color:AMBAR,fontWeight:600}}>¿{r.sug_oc}?</span>:<span style={{color:GRIS}}>sin OC</span>},
    {key:"recepcion",label:"¿Está recibida?",width:180,value:r=>recDe(r).l,render:r=>{const x=recDe(r);return <Tag c={x.c}>{x.l}</Tag>}},
    {key:"veredicto",label:"¿Se puede pagar?",width:188,value:r=>VER[r.veredicto]?.l||"",render:r=>{const x=VER[r.veredicto]||VER.sin_oc;return <Tag c={x.c}>{x.l}</Tag>}},num("pagable","Se puede pagar ($)",124,{plata:true}),num("saldo","Saldo",116,{plata:true}),
    {key:"guias",label:"Guía",width:88,value:r=>(r.guias||[]).join(", ")},num("uds","Cobra (u.)",108),num("cmp_uds","Llegó con su guía o folio",128),num("falta","Faltan",92,{b:true,c:ROJO}),num("difs","Productos con otra cantidad",128,{c:AMBAR}),num("falta_neto","Faltan ($)",116,{plata:true,c:ROJO}),num("bs_uds","En BSALE",96),
    num("neto","Neto",116,{plata:true}),num("total","Con IVA",116,{plata:true}),{key:"vence",label:"Vence",width:104,fecha:true,value:r=>r.vence||""},{key:"pago",label:"Pago",width:110,value:r=>PAGO[r.pago]?.l||r.pago,render:r=><span style={{color:PAGO[r.pago]?.c}}>{PAGO[r.pago]?.l||r.pago}</span>},
    {key:"calce_producto",label:"Productos en la OC",width:120,align:"right",value:r=>r.calce_producto??-1,exportValue:r=>r.calce_producto??"",render:r=>fP(r.calce_producto)},{key:"calce_precio",label:"Al precio de la OC",width:116,align:"right",value:r=>r.calce_precio??-1,exportValue:r=>r.calce_precio??"",render:r=><span style={{color:r.calce_precio!=null&&r.calce_precio<.995?AMBAR:INK}}>{fP(r.calce_precio)}</span>},
    {key:"oc_texto",label:"OC que escribió el proveedor",width:150,value:r=>r.oc_texto||""}]
  const colsO=[
    {key:"oc_id",label:"OC",width:130,value:r=>r.oc_id,render:r=><b style={{color:AZUL}}>{r.oc_id}</b>},{key:"proveedor",label:"Proveedor",width:220,value:r=>r.proveedor},{key:"fecha",label:"Fecha",width:92,fecha:true,value:r=>r.fecha},{key:"estado",label:"Estado de la OC",width:130,value:r=>r.estado},
    {key:"situacion",label:"Facturas y recepción",width:160,value:r=>sitDe(r).l,render:r=>{const x=sitDe(r);return <Tag c={x.c}>{x.l}</Tag>}},num("n_envios","Envíos",92,{b:true}),num("n_facturas","Facturas",114,{b:true}),
    {key:"avance",label:"Recibido / facturado",width:150,sortable:true,filterable:false,value:r=>r.uds_ped?r.uds_rec/r.uds_ped:0,render:r=><span title={`Recibido ${fP(r.uds_rec/r.uds_ped)}, facturado ${fP(r.neto_fact/r.neto_oc)} del monto`} style={{display:"grid",gap:3,paddingTop:3}}>{[[r.uds_rec/r.uds_ped,VERDE],[r.neto_fact/r.neto_oc,AZUL]].map(([v,c],i)=><span key={i} style={{display:"block",height:6,background:"#EEF0F3",borderRadius:2,overflow:"hidden"}}><span style={{display:"block",height:"100%",width:`${Math.min(100,(v||0)*100)}%`,background:c}}/></span>)}</span>},
    num("uds_ped","Pedido",92),num("uds_rec","Recibido",102),num("uds_fact","Facturado",124),num("por_recibir","Por llegar",96,{c:AZUL}),num("fact_sin_rec","Facturado sin recibir",122,{b:true,c:ROJO}),num("fact_sin_rec_neto","Facturado sin recibir ($)",134,{plata:true,b:true,c:ROJO}),num("rec_sin_fact","Recibido sin facturar",122,{c:AMBAR}),num("rec_sin_fact_neto","Recibido sin facturar ($)",134,{plata:true,c:AMBAR}),
    {key:"sobreprecio",label:"Sobre el precio OC",width:116,align:"right",value:r=>Math.max(0,Number(r.sobreprecio)||0),render:r=>r.sobreprecio>1000?<span style={{color:AMBAR}}>{fmt(r.sobreprecio)}</span>:<span style={{color:GRIS}}>—</span>},num("neto_oc","Neto OC",116,{plata:true}),num("neto_fact","Neto facturado",120,{plata:true}),{key:"n_pagadas",label:"Facturas pagadas",width:112,align:"right",value:r=>r.n_facturas?r.n_pagadas/r.n_facturas:-1,exportValue:r=>r.n_facturas?`${r.n_pagadas} de ${r.n_facturas}`:"",render:r=>r.n_facturas?<span style={{color:r.n_pagadas===r.n_facturas?VERDE:INK}}>{r.n_pagadas} de {r.n_facturas}</span>:<span style={{color:GRIS}}>—</span>},num("por_pagar","Por pagar",116,{plata:true}),num("cuotas_monto","Cuotas pendientes en la OC",130,{plata:true})]
  const colsP=[
    {key:"proveedor",label:"Proveedor",width:250,value:r=>r.proveedor,render:r=><b>{r.proveedor}</b>},num("ocs","OC",68),num("envios","Envíos por OC",104,{b:true}),num("envios_max","Más envíos en una OC",122),num("facturas_oc","Facturas por OC",112),num("nf","Facturas",114),pct("asociadas","nf","Con OC",90),pct("cita_oc","leidas","Escribe la OC",108),pct("cita_bien","cita_asociada","La escribe bien",128),pct("cita_guia","leidas","Escribe la guía",108),{key:"dias_factura",label:"Días hasta la factura",width:124,align:"right",value:r=>r.dias_factura??-999,exportValue:r=>r.dias_factura??"",render:r=>r.dias_factura==null?<span style={{color:GRIS}}>—</span>:fN(r.dias_factura)},
    num("neto_fact","Neto facturado",124,{plata:true}),num("por_pagar","Por pagar",116,{plata:true}),num("fact_sin_rec_neto","Facturado sin recibir",124,{plata:true,b:true,c:ROJO}),num("rec_sin_fact_neto","Recibido sin facturar",124,{plata:true,c:AMBAR}),num("sobreprecio","Sobre el precio OC",116,{plata:true,c:AMBAR})]

  const rec=x=>facturas.filter(f=>f.recepcion===x).length,impagas=facturas.filter(f=>POR_PAGAR.includes(f.pago)),conciliar=facturas.filter(f=>YA_PAGADAS.includes(f.pago))
  const facturasVis=fRec==="impagas"?impagas:fRec==="conciliar"?conciliar:fRec?facturas.filter(f=>f.recepcion===fRec):facturas,ocsVis=fSit?ocs.filter(FILTRO_OC[fSit][1]):ocs
  const ir=(v,fn)=>{setVista(v);fn?.()}
  const c=est?.corrida
  if(err&&!d)return <div role="alert" style={{padding:16,background:"#FEF3F2",color:ROJO,borderRadius:8,fontSize:13}}>No se pudo cargar: {err} <button style={{...btn(false),marginLeft:8}} onClick={cargar}>Reintentar</button></div>
  if(!d)return <div style={{padding:24,color:SLATE}}>Cargando facturas…</div>

  return <div>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",marginBottom:10,gap:12,flexWrap:"wrap"}}>
      <div><h1 style={{fontSize:26,fontWeight:800,color:INK,letterSpacing:"-0.02em",margin:0}}>Facturas por OC</h1>
        <div style={{fontSize:13.5,color:SLATE}}>Cada factura con su OC, su envío y lo que llegó. OC nacionales desde enero de 2026.</div></div>
      <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap",fontSize:12.5,color:SLATE}}>
        <span>{c?`Última lectura ${fHora(c.fin)}`:"El agente todavía no lee"}{est?.por_leer>0?` · ${plural(est.por_leer,"factura","facturas")} por leer`:""} {c?.banco_al?<> · <span style={bancoViejo?{color:AMBAR,fontWeight:600}:undefined} title={bancoViejo?"Los pagos posteriores todavía no se ven":undefined}>Banco cargado al {fF(c.banco_al)}</span></>:""} · Asociación automática {est?.auto?"encendida":"apagada"}{est?.automaticas>0?`: ${fN(est.automaticas)} hechas, ${fN(est.corregidas)} corregidas`:""}{est?.enciende&&<> (<button style={{...enlace,fontWeight:600}} onClick={cambiarAuto}>{est.auto?"apagar":"encender"}</button>)</>}</span>
        {puede&&<button disabled={!!leyendo} style={btn(false)} onClick={leer}>{leyendo||"Leer ahora"}</button>}
        <button style={btn(true)} onClick={()=>setListado(true)}>Revisar un listado de pagos</button>
      </div>
    </div>
    {est?.atrasado&&<div role="alert" style={{padding:"8px 12px",borderRadius:8,marginBottom:10,fontSize:13,background:FONDO[ROJO],color:ROJO,fontWeight:600}}>El agente no lee desde el {fHora(c.fin)}: lo que llegó o se pagó después no está considerado. {puede?"Usa «Leer ahora»; si falla, avisa al administrador.":"Avisa al administrador."}</div>}
    {!est?.auto&&c?.error&&<div role="alert" style={{padding:"8px 12px",borderRadius:8,marginBottom:10,fontSize:13,background:FONDO[AMBAR],color:AMBAR,fontWeight:600}}>{c.error}</div>}
    {msg&&<div role="status" onClick={()=>setMsg(null)} style={{padding:"8px 12px",borderRadius:8,marginBottom:10,fontSize:13,cursor:"pointer",background:msg.ok?"#ECFDF3":"#FEF3F2",color:msg.ok?VERDE:ROJO}}>{msg.t}</div>}
    <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:12}}>
      <Kpi l="Por pagar, con OC" v={fmt(k.deuda)} sub={`${fmt(k.resp)} se pueden pagar hoy`} onClick={()=>ir("facturas",()=>setFRec("impagas"))}/>
      {k.nya>0&&<Kpi l="Figura impago y ya se habría pagado" v={fmt(k.ya)} c={ROJO} sub={`${plural(k.nya,"factura","facturas")}: revisar antes de pagar`} onClick={()=>ir("facturas",()=>setFRec("conciliar"))}/>}
      <Kpi l="Facturado sin recibir" v={fmt(k.fr)} c={k.fr?ROJO:NAVY} sub={`neto, en ${k.nfr} OC`} onClick={()=>ir("ocs",()=>setFSit("facturado_de_mas"))}/>
      <Kpi l="Recibido sin facturar" v={fmt(k.rf)} sub={`neto, en ${k.nrf} OC`} onClick={()=>ir("ocs",()=>setFSit("rf"))}/>
      <Kpi l="OC listas para cerrar" v={fN(k.cer)} c={k.cer?VERDE:NAVY} sub={k.cuotas?`con ${fmt(k.cuotas)} en cuotas ya pagadas`:"recibidas, facturadas y pagadas"} onClick={()=>ir("ocs",()=>setFSit("cerrar"))}/>
      <Kpi l="OC por confirmar" v={fN(k.sug)} c={k.sug?AMBAR:NAVY} sub={`${fP(k.tot?k.con/k.tot:null)} de las facturas tiene OC`} onClick={()=>ir("resolver")}/>
    </div>
    <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:12}}>
      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{[["resolver",`Por resolver · ${abiertos.length+sug.length}`],["ocs",`Por OC · ${ocs.length}`],["facturas",`Facturas · ${facturas.length}`],["proveedores","Proveedores"]].map(([v,l])=><button key={v} aria-pressed={vista===v} style={btn(vista===v)} onClick={()=>setVista(v)}>{l}</button>)}</div>
      <input type="search" value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar folio, guía, OC, proveedor o producto" aria-label="Buscar facturas" style={{flex:"0 1 380px",minWidth:220,padding:"7px 11px",border:"1px solid #D1D5DB",borderRadius:7,fontSize:13,background:"#fff"}}/>
    </div>

    {vista==="resolver"&&<div style={{display:"grid",gridTemplateColumns:MOVIL||!sug.length?"1fr":"minmax(0,1.15fr) minmax(0,1fr)",gap:16,alignItems:"start"}}>
      <section><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}><h2 style={{fontSize:15,fontWeight:800,color:NAVY,margin:0}}>{gestionados?"Avisos con decisión tomada":"Qué revisar"}</h2><button style={{...enlace,fontSize:12.5}} onClick={()=>{setGestionados(!gestionados);setFArea(gestionados?null:"")}}>{gestionados?"Volver a los pendientes":`Ver los que ya tienen decisión (${d.a.filter(a=>a.gestionado).length})`}</button></div>
        {!gestionados&&<Chips v={fArea} set={setFArea} ops={[["","Todos",abiertos.length],...AREAS.map(x=>[x,x,abiertos.filter(a=>a.area===x).length])]}/>}
        <div style={{display:"grid",gap:8}}>{avisos.map(a=>{const f=porId[a.libro_id],rut=a.tipo==="sin_rut"&&a.accion.startsWith("Usar"),texto1=puede&&!a.gestionado&&a.al_proveedor?mensajeProveedor(a,f):"";return <article key={a.clave} style={{background:"#fff",border:`1px solid ${BORDE}`,borderLeft:`4px solid ${SEV[a.severidad].c}`,borderRadius:8,padding:"10px 14px"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:12}}><b style={{fontSize:13.5,lineHeight:1.4}}>{a.titulo}</b>{a.monto>0&&<span style={{fontWeight:800,fontSize:13.5,color:SEV[a.severidad].c,whiteSpace:"nowrap"}}>{fmt(a.monto)} <span style={{fontSize:11.5,fontWeight:500,color:SLATE}}>{a.base}</span></span>}</div>
          <div style={{fontSize:12,color:SLATE,marginTop:1}}>{a.tipo!=="sin_rut"&&a.proveedor}{a.oc_id&&<> · <button style={{...enlace,fontWeight:600}} onClick={()=>setPanel({t:"oc",id:a.oc_id})}>{a.oc_id}</button></>}</div>
          <div style={{fontSize:13,lineHeight:1.5,marginTop:3}}>{a.detalle}</div>
          {a.gestionado&&<div style={{fontSize:12.5,color:VERDE,marginTop:3}}>{RESULTADO[a.resultado]} {a.gestion_por} el {fF(a.gestion_at)}{a.gestion_nota?`: ${a.gestion_nota}`:""}{a.volver_el?`. Si sigue igual, vuelve el ${fF(a.volver_el)}.`:""}</div>}
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:8,flexWrap:"wrap"}}><span style={{fontSize:12.5,color:NAVY}}><span style={{color:SLATE}}>{a.area}{a.area==="Bodega"&&SUC[a.sucursal]?`, ${SUC[a.sucursal]}`:""}: </span><b style={{fontWeight:600}}>{a.accion}</b></span>
            <span style={{display:"flex",gap:6,flexWrap:"wrap"}}>{f&&<button style={btn(false)} onClick={()=>setPanel({t:"f",id:a.libro_id})}>Ver factura</button>}{!a.libro_id&&a.oc_id&&<button style={btn(false)} onClick={()=>setPanel({t:"oc",id:a.oc_id})}>Ver envíos</button>}{a.tipo==="cerrar"&&<button style={btn(false)} onClick={()=>ir("ocs",()=>setFSit("cerrar"))}>Ver las OC</button>}
              {texto1&&<button style={btn(false)} onClick={()=>setMsj({a,t:texto1})}>Mensaje al proveedor</button>}
              {puede&&rut&&<button disabled={ocupado===a.clave} style={btn(false)} onClick={()=>usarRut(a)}>Usar ese RUT</button>}
              {puede&&a.tipo==="sin_oc"&&<button disabled={ocupado===a.libro_id} style={btn(false)} onClick={()=>sinOC(f)}>No lleva OC</button>}
              {puede&&(a.gestionado?<button style={btn(false)} onClick={()=>hacer(a.clave,'fn_cmp_fact_gestionar',{p_clave:a.clave},"Aviso reabierto.")}>Reabrir</button>:!["sin_rut","sin_oc"].includes(a.tipo)&&<button style={btn(true)} onClick={()=>setCierre(decidir(a))}>Resolver</button>)}</span></div>
        </article>})}{!avisos.length&&<div style={{background:"#fff",border:`1px solid ${BORDE}`,borderRadius:8,padding:18,fontSize:13,color:SLATE}}>{texto?"Nada coincide con la búsqueda.":gestionados?"Todavía no hay decisiones tomadas.":"No hay nada que revisar."}</div>}</div>
        {!gestionados&&!texto&&nBaja>0&&<div style={{fontSize:12.5,color:SLATE,marginTop:10,lineHeight:1.6}}>{nRut>0&&!verBaja&&<>{plural(nRut,"proveedor con OC no tiene","proveedores con OC no tienen")} RUT en su ficha y el agente no ve sus facturas. </>}<button style={{...enlace,fontSize:12.5}} onClick={()=>setVerBaja(!verBaja)}>{verBaja?"Ocultar los de orden de datos":`Ver también ${plural(nBaja,"aviso","avisos")} de orden de datos`}</button></div>}</section>
      {sug.length>0&&<section><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8,gap:8,flexWrap:"wrap",minHeight:32}}><h2 style={{fontSize:15,fontWeight:800,color:NAVY,margin:0}}>OC por confirmar</h2>{puede&&seguras.length>1&&<button disabled={!!ocupado} style={btn(true)} onClick={asociarSeguras}>{ocupado==="todas"?"Asociando…":`Asociar las ${seguras.length} seguras`}</button>}</div>
        <div style={{display:"grid",gap:8}}>{sug.map(f=><article key={f.libro_id} style={{background:"#fff",border:`1px solid ${BORDE}`,borderRadius:8,padding:"10px 14px"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:12}}><span style={{fontSize:13.5}}><button style={enlace} onClick={()=>setPanel({t:"f",id:f.libro_id})}>Factura {f.folio}</button> → <button style={enlace} onClick={()=>setPanel({t:"oc",id:f.sug_oc})}>{f.sug_oc}</button></span><Tag c={NIVEL[f.sug_nivel].c}>{NIVEL[f.sug_nivel].l}</Tag></div>
          <div style={{fontSize:12,color:SLATE}}>{f.proveedor} · {fF(f.fecha)} · {fmt(f.neto)} neto</div><Evidencia e={f.sug_evidencia}/>
          {puede&&<div style={{display:"flex",gap:6,marginTop:8,flexWrap:"wrap"}}><button disabled={!!ocupado} style={btn(true)} onClick={()=>asociar(f)}>{ocupado===f.libro_id?"Guardando…":"Asociar"}</button><button disabled={!!ocupado} style={btn(false)} onClick={()=>setElegir(f)}>Es de otra OC</button><button disabled={!!ocupado} style={btn(false)} onClick={()=>sinOC(f)}>No lleva OC</button></div>}
        </article>)}</div></section>}
    </div>}

    {vista==="ocs"&&<><Chips v={fSit} set={setFSit} ops={[["","Todas",ocs.length],...Object.entries(FILTRO_OC).map(([s,[l,fn]])=>[s,l,ocs.filter(fn).length])]}/>
      <DataGrid columns={colsO} rows={ocsVis} getRowId={r=>r.oc_id} title="Clic en una OC para verla envío por envío" exportName="oc_facturas_y_recepcion" emptyText="Ninguna OC coincide." onRowClick={r=>setPanel({t:"oc",id:r.oc_id})}/></>}
    {vista==="facturas"&&<><Chips v={fRec} set={setFRec} ops={[["","Todas",facturas.length],...["por_registrar","parcial","sin_recepcion","repetida","oc_anulada","sin_oc","recibida","ajuste"].map(r=>[r,REC[r].l,rec(r)]),["impagas","Por pagar",impagas.length],["conciliar","Ya pagadas o por revisar",conciliar.length]]}/>
      <DataGrid columns={colsF} rows={facturasVis} getRowId={r=>r.libro_id} title="Clic en una factura para ver qué cobra y si llegó" exportName="facturas_por_oc" emptyText="Ninguna factura coincide." onRowClick={r=>setPanel({t:"f",id:r.libro_id})}/></>}
    {vista==="proveedores"&&<><DataGrid columns={colsP} rows={d.p.filter(p=>p.ocs&&pasa(sinTilde(p.proveedor))).map(p=>({...p,nf:p.facturas-p.previas}))} getRowId={r=>r.rut} title="Cómo despacha y factura cada proveedor, desde enero de 2026" exportName="proveedores_envios_y_facturas" emptyText="Sin datos."/>
      <div style={{fontSize:12,color:SLATE,marginTop:8,lineHeight:1.5}}>No cuenta las facturas pedidas antes de que el ERP tuviera OC. Los plazos de entrega están en Planificación › Rendimiento de proveedores. “La escribe bien” compara la OC que el proveedor puso en la factura con la que correspondía. “Días hasta la factura” se cuenta desde que llega el envío: si es negativo, facturó antes de entregar.</div></>}

    {panel?.t==="oc"&&(()=>{const o=d.o.find(x=>x.oc_id===panel.id);return <Panel titulo={`${panel.id} · ${o?.proveedor||""}`} sub={o?`${o.estado} · del ${fF(o.fecha)} · ${fmt(o.total_oc)} con IVA`:""} onClose={()=>setPanel(null)} ancho={1180}>
      {abrirOC&&<div style={{display:"flex",justifyContent:"flex-end",marginBottom:6}}><button style={btn(false)} onClick={()=>{setPanel(null);abrirOC(panel.id)}}>Abrir la ficha de la OC</button></div>}
      <EnviosOC ocId={panel.id} sello={sello} verFactura={y=>setPanel({t:"f",id:y.libro_id})}/></Panel>})()}
    {panel?.t==="f"&&porId[panel.id]&&<FichaFactura f={porId[panel.id]} banco={c?.banco_al} puede={puede} onClose={()=>setPanel(null)} abrirOC={abrirOC&&(id=>{setPanel(null);abrirOC(id)})} verEnvios={id=>setPanel({t:"oc",id})} elegir={setElegir} quitar={quitar} reabrir={x=>hacer(x.libro_id,'fn_cmp_fact_gestionar',{p_clave:x.revision_clave},"Listo: el pago se vuelve a considerar.")}/>}
    {listado&&<RevisarListado banco={c?.banco_al} bancoViejo={bancoViejo} avisos={d.a.filter(a=>!a.gestionado)} onClose={()=>setListado(false)} verFactura={id=>{setListado(false);setPanel({t:"f",id})}}/>}
    {elegir&&<ElegirOC f={elegir} ocs={d.o} noEsEsa={noEsEsa} onClose={()=>setElegir(null)} onListo={t=>{setElegir(null);setMsg({ok:true,t});cargar()}}/>}
    {msj&&<Dialogo titulo="Mensaje al proveedor" sub="Revísalo y cópialo. No se envía desde aquí." onClose={()=>setMsj(null)} ancho={620}>
      <textarea aria-label="Mensaje al proveedor" value={msj.t} onChange={e=>setMsj({...msj,t:e.target.value,ok:false})} rows={11} style={{width:"100%",padding:"10px 12px",border:"1px solid #D1D5DB",borderRadius:7,fontSize:13.5,lineHeight:1.5,fontFamily:"inherit",resize:"vertical"}}/>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:10}}><button style={btn(false)} onClick={()=>setMsj(null)}>Cerrar</button><button style={btn(false)} onClick={async()=>{try{await navigator.clipboard.writeText(msj.t);setMsj({...msj,ok:true})}catch(e){setMsj({...msj,ok:false,err:true})}}}>{msj.ok?"Copiado":msj.err?"Selecciona y copia el texto":"Copiar"}</button><button style={btn(true)} onClick={()=>{const a=msj.a;setMsj(null);setCierre(decidir(a))}}>Ya lo envié</button></div>
    </Dialogo>}
    {cierre&&(()=>{const{a,r}=cierre,dePago=DE_PAGO.includes(a.tipo),falta=/^(falta|exceso|pago)\|/.test(a.clave)
      // Aceptar algo que no llegó, que cuesta más o que no se aprobó lo vuelve pagable: solo Dirección
      const ops=(a.tipo==="a_favor"?[["aceptado","Ya se descontó o lo devolvieron","No vuelve a salir, salvo que el monto suba."],["corregido","Se corrigió en Finanzas","El agente lo revisa mañana. Si sigue igual, el aviso vuelve."]]:dePago?[["corregido","Se corrigió en Finanzas","El agente lo revisa mañana. Si sigue igual, el aviso vuelve."],["aceptado",a.tipo==="revisar"?"Se revisó y ese pago no es de esta factura":"Se revisó y ese pago es de otra cosa","La factura vuelve a quedar por pagar."]]
        :[espera(a)&&["espera","Se le escribió al proveedor y se espera su respuesta",`El aviso vuelve el ${fF(masDias(a.fecha,-2))}, cuando quedan 2 días para reclamar.`],a.al_proveedor&&["reclamado",a.tipo==="reclamar"?"Se reclamó en el SII":["sin_factura","pago_sin_factura"].includes(a.tipo)?"Se le pidió al proveedor":"Se reclamó al proveedor","Si sigue igual en esa fecha, el aviso vuelve."],["corregido",a.area==="Dirección"?"Ya se resolvió en el ERP":"Se corrigió en el ERP o en BSALE","El agente lo revisa mañana. Si sigue igual, el aviso vuelve."],
          (!a.solo_direccion||aprueba)&&a.tipo!=="sin_aprobar"&&["aceptado",a.tipo==="reclamar"?"No se va a reclamar":a.tipo==="otra_oc"?"Está bien en esa OC":a.tipo==="pago_sin_factura"?"No lleva factura":"Se acepta así",a.solo_direccion?"No vuelve a salir y la factura se puede pagar completa.":"No vuelve a salir, salvo que el monto suba."]]).filter(Boolean),sel=ops.some(o=>o[0]===r)?r:ops[0][0]
      return <Dialogo titulo="¿Qué se hizo?" sub={a.titulo} onClose={()=>setCierre(null)}>
      <div role="radiogroup" style={{display:"grid",gap:8,marginBottom:12}}>{ops.map(([v,l,t])=><label key={v} style={{display:"flex",gap:10,alignItems:"flex-start",border:`1px solid ${sel===v?NAVY:BORDE}`,borderRadius:8,padding:"9px 12px",cursor:"pointer"}}><input type="radio" name="resultado" checked={sel===v} onChange={()=>setCierre({...cierre,r:v})} style={{marginTop:3}}/><span><b style={{fontSize:13.5}}>{l}</b><span style={{display:"block",fontSize:12.5,color:SLATE,lineHeight:1.45}}>{t}</span></span></label>)}</div>
      {a.solo_direccion&&!aprueba&&<div style={{fontSize:12.5,color:SLATE,marginBottom:12}}>Aceptarla así, para pagarla completa, le corresponde a Dirección.</div>}
      {sel==="reclamado"&&<label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,marginBottom:12}}>Revisar de nuevo el <input type="date" value={cierre.volver} min={enDias(1)} onChange={e=>setCierre({...cierre,volver:e.target.value})} style={{padding:"6px 8px",border:"1px solid #D1D5DB",borderRadius:7,fontSize:13}}/></label>}
      <label style={{display:"block",fontSize:12.5,fontWeight:700,marginBottom:4}} htmlFor="fact-nota">Nota{sel==="aceptado"&&falta?"":" (opcional)"}</label>
      <textarea id="fact-nota" value={cierre.nota} onChange={e=>setCierre({...cierre,nota:e.target.value})} rows={2} placeholder={sel==="aceptado"?"Por qué se acepta":"Ej.: entregan el resto el 05-01"} style={{width:"100%",padding:"8px 10px",border:"1px solid #D1D5DB",borderRadius:7,fontSize:13,fontFamily:"inherit",resize:"vertical"}}/>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}><button style={btn(false)} onClick={()=>setCierre(null)}>Cancelar</button><button disabled={!!ocupado||(sel==="aceptado"&&falta&&!cierre.nota.trim())||(sel==="reclamado"&&!cierre.volver)} style={btn(true,{opacity:sel==="aceptado"&&falta&&!cierre.nota.trim()?.5:1})} onClick={async()=>{if(await hacer(a.clave,'fn_cmp_fact_gestionar',{p_clave:a.clave,p_monto:a.monto||0,p_resultado:sel,p_nota:cierre.nota,p_volver:sel==="espera"?masDias(a.fecha,-2):sel==="reclamado"?cierre.volver:null},sel==="aceptado"?"Quedó aceptado.":sel==="corregido"?"Listo. El agente lo revisa mañana.":`Listo. Se revisa de nuevo el ${fF(sel==="espera"?masDias(a.fecha,-2):cierre.volver)}.`))setCierre(null)}}>{ocupado===a.clave?"Guardando…":"Guardar"}</button></div>
    </Dialogo>})()}
  </div>
}
