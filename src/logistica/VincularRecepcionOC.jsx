// ═══════════════════════════════════════════════════════════════════════════
// VincularRecepcionOC.jsx — Asociar una recepción ya registrada a una OC
// Outlet de Puertas · Módulo Logística · Recepción
//
// Pedido de JP (07-12-2026): a veces la mercadería llega sin OC; la OC se crea
// después y hay que asociarle el arribo ya registrado, sin recepcionar de nuevo
// ni volver a ingresar stock.
//
// Paso 1: elegir la OC. Primero las del mismo proveedor y las que comparten
//   productos; las que están en aprobación o con re-aprobación pendiente se ven
//   pero no se pueden elegir (como en SAP: no se recibe contra una OC no
//   liberada).
// Paso 2: confirmar el par de cada línea recibida con una línea de la OC
//   (sugerido por SKU, o por cantidad + costo + nombre cuando la OC tiene SKU
//   manual) y, si la línea de la OC tiene SKU manual, corregirlo por el real.
//
// Lo graba fn_log_vincular_recepcion_oc en una transacción (recepción en
// Compras + detalle + bitácora de la OC + estado de la OC + informe vs OC +
// auditoría). No toca stock ni BSALE.
// Pueden asociar: admin, jefe_bodega, coordinador, jefe_sucursal (PUEDE_RECEPCIONAR_OC).
//
// SQL: supabase/sql/2026-12-07_logistica_vincular_recepcion_oc.sql
// ═══════════════════════════════════════════════════════════════════════════

import React, { useState, useEffect, useMemo, useRef } from 'react'
import { css, Bt } from './ui_compartida.jsx'
import { fetchOCsCandidatas, vincularRecepcionAOC, esSkuManual, esSkuProvisional, ESTADOS_OC_APROBACION } from '../lib/recepcionOC'

const fmt = n => new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP',maximumFractionDigits:0}).format(n||0)
const fN  = n => new Intl.NumberFormat('es-CL').format(Math.round(n||0))
export const fechaCL = d => d ? String(d).slice(0,10).split('-').reverse().join('-') : '—'
export const MOTIVO_DEFECTO = 'Mercadería recibida antes de emitir la OC; la OC se emitió después.'
export const MIN_MOTIVO = 10

// Hoja inferior a todo el ancho (mismo aspecto que el Sheet de LogisticaApp)
function Hoja({show, onClose, title, children}) {
  useEffect(()=>{
    if(!show) return
    const h = e => { if(e.key==='Escape') onClose() }
    document.addEventListener('keydown',h)
    return ()=>document.removeEventListener('keydown',h)
  },[show,onClose])
  if(!show) return null
  return <>
    <div onClick={onClose} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:400,backdropFilter:'blur(3px)'}}/>
    <div style={{position:'fixed',bottom:0,left:0,right:0,background:'#fff',borderRadius:'20px 20px 0 0',zIndex:401,
      maxHeight:'92vh',overflowY:'auto',animation:'slideUp 0.25s ease'}} className="sheet-panel">
      <div style={{padding:'14px 24px 10px',borderBottom:'1px solid #F4F5F7',display:'flex',justifyContent:'space-between',
        alignItems:'center',position:'sticky',top:0,background:'#fff',zIndex:10}}>
        <span style={{fontSize:17,fontWeight:700}}>{title}</span>
        <button onClick={onClose} style={{background:'#F4F5F7',border:'none',borderRadius:20,width:32,height:32,cursor:'pointer',fontSize:16}}>✕</button>
      </div>
      <div style={{padding:'18px 24px 36px'}}>{children}</div>
    </div>
  </>
}

// Análisis de las líneas con el par elegido: resultado por línea, errores que
// bloquean y lo que quedará en la OC. Puro (sin red) para poder probarlo.
export function analizarMapeo(sel, items, map, homol) {
  if(!sel) return null
  const nsk = s => String(s??'').trim().toUpperCase()
  const ahora = {}
  items.forEach(it=>{ const o=map[it.id]; if(o) ahora[o]=(ahora[o]||0)+Number(it.cantidad||0) })
  const filas = items.map(it=>{
    const ln = sel.lineas.find(l=>l.id===map[it.id])||null
    const mismo = !!ln && !!nsk(ln.sku) && nsk(ln.sku)===nsk(it.sku)
    const ocSinSku = !!ln && !nsk(ln.sku)
    const recReal = !!nsk(it.sku) && !esSkuProvisional(it.sku)
    const puedeHomol = !!ln && esSkuManual(ln.sku) && recReal && !mismo
    const sug = sel.mapeo.find(x=>x.log_item_id===it.id)
    return {it, ln, cant:Number(it.cantidad||0), mismo, ocSinSku, recReal, puedeHomol,
      homologa: puedeHomol && (ocSinSku || !!homol[it.id]),
      saldo: ln ? ln.pendiente-(ahora[ln.id]||0) : null,
      metodo: !ln ? null : (sug && sug.oc_item_id===ln.id ? sug.metodo : 'manual')}
  })
  const errores = []
  filas.forEach(f=>{
    if(f.ocSinSku && !f.recReal) errores.push(`«${f.ln.producto||f.it.producto}» no tiene SKU en la OC y lo recibido tampoco tiene SKU real: déjala fuera de OC o corrige la OC en Abastecimiento.`)
  })
  const destino = {}, porLinea = {}
  filas.filter(f=>f.homologa).forEach(f=>{
    const k = nsk(f.it.sku)
    if(sel.lineas.some(l=>l.id!==f.ln.id && nsk(l.sku)===k)) errores.push(`El SKU ${f.it.sku} ya está en otra línea de la OC: asocia «${f.it.producto||f.it.sku}» a esa línea.`)
    if(destino[k] && destino[k]!==f.ln.id) errores.push(`Dos líneas de la OC quedarían con el mismo SKU ${f.it.sku}.`)
    destino[k] = f.ln.id
    ;(porLinea[f.ln.id] = porLinea[f.ln.id]||new Set()).add(k)
  })
  Object.entries(porLinea).forEach(([lid,set])=>{
    if(set.size>1) errores.push(`La línea «${sel.lineas.find(l=>l.id===lid)?.producto||lid}» de la OC no puede quedar con dos SKU distintos (${[...set].join(', ')}).`)
  })
  const asociadas = filas.filter(f=>f.ln && f.cant>0)
  if(!asociadas.length) errores.push('Asocia al menos una línea con cantidad a un producto de la OC.')
  const fuera = filas.filter(f=>!f.ln)
  const excesos = sel.lineas.filter(l=>(ahora[l.id]||0)>l.pendiente)
  const udsAsoc = asociadas.reduce((s,f)=>s+f.cant,0)
  const pctTras = sel.totalPedido>0 ? (sel.totalRecibido+udsAsoc)/sel.totalPedido*100 : 0
  return {filas, errores:[...new Set(errores)], asociadas, fuera, excesos, udsAsoc, pctTras,
    estadoTras: pctTras>=100?'Recibida OK':pctTras>0?'Recibida parcial':sel.oc.estado,
    hayDif: excesos.length>0||fuera.length>0,
    lineasRpc: filas.map(f=>({log_item_id:f.it.id, oc_item_id:f.ln?f.ln.id:null, homologar:!!f.homologa}))}
}

export default function VincularOCPanel({show, rec, items, onClose, onVinculada}) {
  const [cands,     setCands]     = useState(null)   // null = buscando
  const [err,       setErr]       = useState('')
  const [busq,      setBusq]      = useState('')
  const [verTodas,  setVerTodas]  = useState(false)
  const [sel,       setSel]       = useState(null)   // OC candidata elegida
  const [map,       setMap]       = useState({})     // {log_item_id: oc_item_id | ''}
  const [homol,     setHomol]     = useState({})     // {log_item_id: corregir SKU manual}
  const [motivo,    setMotivo]    = useState(MOTIVO_DEFECTO)
  const [confDif,   setConfDif]   = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [msg,       setMsg]       = useState('')
  const lock = useRef(false)                          // evita doble clic en Asociar

  useEffect(()=>{
    if(!show) return
    lock.current=false
    setSel(null); setBusq(''); setVerTodas(false); setErr(''); setMsg(''); setConfDif(false); setCands(null)
    setMotivo(MOTIVO_DEFECTO)
    let vivo=true
    fetchOCsCandidatas(rec, items)
      .then(c=>{ if(vivo) setCands(c) })
      .catch(e=>{ if(vivo){ setErr(e.message||String(e)); setCands([]) } })
    return ()=>{ vivo=false }
  },[show, rec?.id])  // eslint-disable-line react-hooks/exhaustive-deps

  const elegir = c => {
    if(!c.asociable) return
    const m={}, h={}
    c.mapeo.forEach(x=>{ m[x.log_item_id]=x.oc_item_id||''; h[x.log_item_id]=x.homologar })
    setSel(c); setMap(m); setHomol(h); setConfDif(false); setMsg('')
  }

  const an = useMemo(()=>analizarMapeo(sel, items, map, homol),[sel,map,homol,items])

  const puedeConfirmar = !!an && !an.errores.length && (!an.hayDif||confDif) && motivo.trim().length>=MIN_MOTIVO && !guardando
  const confirmar = async ()=>{
    if(lock.current||!puedeConfirmar) return
    lock.current=true; setGuardando(true); setMsg('Asociando la recepción a la OC…')
    try{
      const res = await vincularRecepcionAOC({logId:rec.id, ocId:sel.oc.id, motivo:motivo.trim(), lineas:an.lineasRpc})
      setMsg('')
      onVinculada(res)   // la recepción queda asociada: el bloqueo se mantiene hasta cerrar
    }catch(e){ setMsg('❌ '+(e.message||String(e))); lock.current=false }
    finally{ setGuardando(false) }
  }

  if(!show) return null
  const th = {padding:'7px 9px',textAlign:'left',color:'#fff',fontSize:10.5,fontWeight:800,letterSpacing:'0.03em',whiteSpace:'nowrap'}
  const td = {padding:'6px 9px',fontSize:12,borderTop:'1px solid #F0F1F4',verticalAlign:'middle'}
  const esImp = sel?.oc?.tipo_oc==='Importación'
  const fCosto = v => esImp ? 'USD '+new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(v||0) : fmt(v)
  const udsRec = items.reduce((s,i)=>s+Number(i.cantidad||0),0)
  const q = busq.trim().toLowerCase()
  const nSug = (cands||[]).filter(c=>c.sugerida).length
  const lista = (cands||[]).filter(c=>q
    ? (c.oc.id.toLowerCase().includes(q)||(c.proveedorNombre||'').toLowerCase().includes(q))
    : (verTodas||c.sugerida))
  const chipEst = e => { const ap=ESTADOS_OC_APROBACION.includes(e)
    return <span style={{fontSize:10.5,fontWeight:800,padding:'2px 8px',borderRadius:10,whiteSpace:'nowrap',
      color:ap?'#B25E09':'#175CD3',background:ap?'#B25E0915':'#175CD315'}}>{e}</span> }
  const esFactura = String(rec.tipo_documento||'').toLowerCase().includes('fact')

  return (
    <Hoja show={show} onClose={guardando?()=>{}:onClose}
      title={sel?`🔗 Asociar la recepción a ${sel.oc.id}`:'🔗 Asociar la recepción a una OC'}>
      <div style={{display:'flex',gap:16,flexWrap:'wrap',alignItems:'center',padding:'9px 14px',background:'#F7F8FA',
        borderRadius:10,marginBottom:12,fontSize:12.5}}>
        <b>{rec.tipo_documento} N° {rec.numero_documento}</b>
        <span>{rec.proveedor}</span>
        <span>Recibida el {fechaCL(rec.fecha_recepcion)} · {rec.sucursal_nombre||rec.sucursal_codigo||'CD Maipú'}</span>
        <span><b>{fN(udsRec)}</b> uds · {items.length} línea(s)</span>
        <span style={{color:'#767A83'}}>No mueve stock ni BSALE: la mercadería ya ingresó con esta recepción.</span>
      </div>

      {!sel&&(<>
        <div style={{display:'flex',gap:8,alignItems:'center',marginBottom:10,flexWrap:'wrap'}}>
          <input style={{...css.input,flex:1,minWidth:220,minHeight:38,padding:'8px 12px',fontSize:13}} autoFocus
            placeholder="Buscar OC por folio o proveedor…" value={busq} onChange={e=>setBusq(e.target.value)}/>
          {!q&&cands&&cands.length>nSug&&(
            <Bt v="gry" sm onClick={()=>setVerTodas(v=>!v)}>{verTodas?'Solo sugeridas':`Ver todas (${cands.length})`}</Bt>)}
        </div>
        {err&&<div style={{color:'#B42318',fontSize:12.5,fontWeight:600,marginBottom:8}}>⚠️ No se pudieron cargar las OC: {err}</div>}
        {cands===null
          ? <div style={{padding:30,textAlign:'center',color:'#767A83',fontSize:13}}>Buscando OCs y cruzando productos…</div>
          : !lista.length ? (
            <div style={{padding:'22px 16px',textAlign:'center',color:'#6E6E73',fontSize:13,lineHeight:1.6,background:'#FAFBFC',borderRadius:10}}>
              {q?`Ninguna OC con saldo coincide con "${busq.trim()}".`:`No hay OCs con saldo de ${rec.proveedor||'este proveedor'}.`}<br/>
              Si la OC aún no existe, créala en Abastecimiento; cuando Dirección la apruebe, vuelve aquí para asociarla.
              {!q&&!verTodas&&cands.length>nSug&&(
                <div style={{marginTop:8}}><Bt v="gry" sm onClick={()=>setVerTodas(true)}>Ver todas las OCs con saldo ({cands.length})</Bt></div>)}
            </div>
          ) : (
            <div style={{border:'1px solid #E5E7EB',borderRadius:10,overflow:'auto'}}>
              <table style={{width:'100%',borderCollapse:'collapse'}}>
                <thead><tr style={{background:'#16213E'}}>
                  {['OC','ESTADO','PROVEEDOR','CREADA','PENDIENTE','COINCIDENCIA CON LO RECIBIDO',''].map(h=><th key={h} style={th}>{h}</th>)}
                </tr></thead>
                <tbody>{lista.map(c=>(
                  <tr key={c.oc.id} style={{background:c.asociable?'#fff':'#FAFBFC'}}>
                    <td style={{...td,fontWeight:800,fontFamily:'ui-monospace,monospace',whiteSpace:'nowrap'}}>{c.oc.id}</td>
                    <td style={td}>{chipEst(c.oc.estado)}
                      {c.oc.reaprobacion_pendiente&&<div style={{fontSize:10,color:'#B42318',fontWeight:700,marginTop:2}}>🔁 re-aprobación</div>}</td>
                    <td style={td}>{c.proveedorNombre}{c.provSim>=0.5&&<span style={{color:'#1E7A44',fontWeight:800}} title="Mismo proveedor de la recepción"> ✓</span>}</td>
                    <td style={{...td,whiteSpace:'nowrap'}}>{fechaCL(c.oc.fecha_creacion)}
                      {c.diasDesdeRec!=null&&<div style={{fontSize:10,color:'#767A83'}}>
                        {c.diasDesdeRec>0?`${c.diasDesdeRec}d después de recibir`:c.diasDesdeRec<0?`${-c.diasDesdeRec}d antes de recibir`:'el mismo día'}</div>}</td>
                    <td style={{...td,whiteSpace:'nowrap'}}><b>{fN(c.totalPendiente)}</b> uds
                      <div style={{fontSize:10,color:'#767A83'}}>{c.lineas.length} línea(s){c.lineas.some(l=>l.skuManual)?' · con SKU manual':''}</div></td>
                    <td style={td}>{c.nSku+c.nSug>0
                      ? <><b style={{color:c.cobertura>=1?'#1E7A44':'#B25E09'}}>{c.nSku+c.nSug}/{items.length} líneas</b>
                          <div style={{fontSize:10.5,color:'#767A83'}}>{[c.nSku?`${c.nSku} por SKU`:'',c.nSug?`${c.nSug} por cantidad, costo y nombre`:''].filter(Boolean).join(' · ')}</div></>
                      : <span style={{color:'#767A83'}}>Sin productos en común</span>}</td>
                    <td style={{...td,textAlign:'right',minWidth:160}}>{c.asociable
                      ? <Bt v="pri" sm onClick={()=>elegir(c)}>Elegir →</Bt>
                      : <span style={{fontSize:11,color:'#B25E09',fontWeight:600}}>{c.motivoNo}</span>}</td>
                  </tr>))}
                </tbody>
              </table>
            </div>
          )}
      </>)}

      {sel&&an&&(<>
        <div style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:10}}>
          <Bt v="gry" sm onClick={()=>{setSel(null);setMsg('')}} dis={guardando}>← Elegir otra OC</Bt>
          <span style={{fontFamily:'ui-monospace,monospace',fontWeight:800,fontSize:14}}>{sel.oc.id}</span>
          {chipEst(sel.oc.estado)}
          <span style={{fontSize:12.5,color:'#6E6E73'}}>{sel.proveedorNombre} · creada {fechaCL(sel.oc.fecha_creacion)} · {fN(sel.totalPendiente)} uds pendientes</span>
        </div>
        <div style={{border:'1px solid #E5E7EB',borderRadius:10,overflow:'auto',marginBottom:10}}>
          <table style={{width:'100%',borderCollapse:'collapse'}}>
            <thead><tr style={{background:'#16213E'}}>
              {['LO RECIBIDO','CANT.','COSTO','LÍNEA DE LA OC','PEND. OC','RESULTADO','SKU EN LA OC'].map(h=><th key={h} style={th}>{h}</th>)}
            </tr></thead>
            <tbody>{an.filas.map(f=>{
              const r = !f.ln ? {t:'Fuera de OC',c:'#B42318'}
                : f.saldo<0 ? {t:`Exceso ${fN(-f.saldo)}`,c:'#B42318'}
                : f.saldo===0 ? {t:'Completa',c:'#1E7A44'} : {t:`Faltan ${fN(f.saldo)}`,c:'#B25E09'}
              return (
                <tr key={f.it.id}>
                  <td style={{...td,minWidth:210}}>
                    <div style={{fontWeight:600}}>{f.it.producto||f.it.sku}</div>
                    <div style={{fontSize:10.5,color:'#767A83',fontFamily:'ui-monospace,monospace'}}>{f.it.sku}</div></td>
                  <td style={{...td,textAlign:'right',fontWeight:700}}>{fN(f.cant)}</td>
                  <td style={{...td,textAlign:'right',color:'#6E6E73',whiteSpace:'nowrap'}}>{f.it.costo_unitario?fmt(f.it.costo_unitario):'—'}</td>
                  <td style={{...td,minWidth:300}}>
                    <select style={{...css.select,minHeight:34,padding:'6px 8px',fontSize:12}} value={map[f.it.id]||''} disabled={guardando}
                      onChange={e=>{const v=e.target.value, l=sel.lineas.find(x=>x.id===v)
                        setMap(m=>({...m,[f.it.id]:v})); setHomol(h=>({...h,[f.it.id]:!!(l&&esSkuManual(l.sku))}))}}>
                      <option value="">— Fuera de OC (queda solo en Logística) —</option>
                      {sel.lineas.map(l=>(
                        <option key={l.id} value={l.id}>
                          {(l.skuManual?'✎ ':'')+(l.sku||'(sin SKU)')} · {String(l.producto||'').slice(0,60)} · pend. {fN(l.pendiente)} · {fCosto(l.costo_unitario)}
                        </option>))}
                    </select>
                    {f.metodo&&<div style={{fontSize:10,color:'#767A83',marginTop:2}}>
                      {f.metodo==='sku'?'Sugerido: mismo SKU':f.metodo==='sugerido'?'Sugerido: cantidad, costo y nombre':'Elegido a mano'}</div>}
                  </td>
                  <td style={{...td,textAlign:'right'}}>{f.ln?fN(f.ln.pendiente):'—'}</td>
                  <td style={{...td,whiteSpace:'nowrap'}}><span style={{fontSize:11,fontWeight:800,color:r.c}}>{r.t}</span></td>
                  <td style={{...td,minWidth:230,fontSize:11.5}}>
                    {!f.ln ? <span style={{color:'#C9CDD4'}}>—</span>
                    : f.mismo ? <span style={{color:'#1E7A44',fontWeight:700}}>✓ Mismo SKU</span>
                    : f.puedeHomol ? (
                      <label style={{display:'flex',gap:6,alignItems:'flex-start',cursor:f.ocSinSku?'default':'pointer'}}>
                        <input type="checkbox" checked={f.homologa} disabled={f.ocSinSku||guardando} style={{marginTop:2}}
                          onChange={e=>setHomol(h=>({...h,[f.it.id]:e.target.checked}))}/>
                        <span>Corregir en la OC: <span style={{fontFamily:'ui-monospace,monospace'}}>{f.ln.sku||'sin SKU'}</span> → <b style={{fontFamily:'ui-monospace,monospace'}}>{f.it.sku}</b>
                          {f.ocSinSku&&<span style={{color:'#767A83'}}> (obligatorio: la línea no tiene SKU)</span>}</span>
                      </label>)
                    : esSkuManual(f.ln.sku) ? <span style={{color:'#B25E09'}}>SKU manual en la OC; lo recibido no tiene SKU real</span>
                    : <span style={{color:'#B25E09',fontWeight:700}}>⚠ La OC tiene otro SKU ({f.ln.sku})</span>}
                  </td>
                </tr>)})}
            </tbody>
          </table>
        </div>

        <div style={{display:'flex',gap:14,flexWrap:'wrap',alignItems:'center',padding:'9px 14px',borderRadius:10,
          background:'#175CD30A',border:'1px solid #175CD325',fontSize:12.5,marginBottom:10}}>
          <span><b>{an.asociadas.length}</b> de {items.length} línea(s) a la OC · <b>{fN(an.udsAsoc)}</b> uds</span>
          {an.fuera.length>0&&<span style={{color:'#B42318',fontWeight:700}}>{an.fuera.length} fuera de OC (quedan solo en Logística)</span>}
          {an.excesos.length>0&&<span style={{color:'#B42318',fontWeight:700}}>Exceso en {an.excesos.length} línea(s) de la OC</span>}
          <span>La OC queda <b>{an.estadoTras}</b> ({Math.round(an.pctTras)}% recibido)</span>
        </div>
        {an.errores.length>0&&(
          <div style={{padding:'8px 12px',borderRadius:8,background:'#B4231810',color:'#B42318',fontSize:12.5,fontWeight:600,marginBottom:10,lineHeight:1.5}}>
            {an.errores.map((e,i)=><div key={i}>⚠️ {e}</div>)}
          </div>)}
        {an.hayDif&&(
          <label style={{display:'flex',gap:8,alignItems:'flex-start',fontSize:12.5,marginBottom:10,cursor:'pointer'}}>
            <input type="checkbox" checked={confDif} onChange={e=>setConfDif(e.target.checked)} disabled={guardando} style={{marginTop:2}}/>
            <span>Confirmo las diferencias con la OC (exceso o productos fuera de OC). Quedan en el informe vs OC y en la bitácora de la OC.</span>
          </label>)}
        <label style={css.label}>Motivo *</label>
        <textarea style={{...css.input,minHeight:60,resize:'vertical',fontSize:13,marginBottom:4}} value={motivo}
          onChange={e=>setMotivo(e.target.value)} disabled={guardando}/>
        {motivo.trim().length<MIN_MOTIVO&&<div style={{fontSize:11,color:'#B25E09',marginBottom:6}}>Mínimo {MIN_MOTIVO} caracteres</div>}
        <div style={{fontSize:11.5,color:'#767A83',margin:'6px 0 12px',lineHeight:1.5}}>
          Queda en la OC como {esFactura?'guía-factura':'guía'} N° {rec.numero_documento} del {fechaCL(rec.fecha_recepcion)}, con firma en la bitácora, informe vs OC y auditoría.
          El SKU corregido cambia en la línea de la OC; la cantidad y el costo no se tocan.
        </div>
        {msg&&<div style={{marginBottom:10,padding:'8px 12px',borderRadius:8,fontSize:13,fontWeight:600,
          background:msg.startsWith('❌')?'#B4231812':'#175CD312',color:msg.startsWith('❌')?'#B42318':'#175CD3'}}>{msg}</div>}
        <div style={{display:'flex',gap:8,justifyContent:'flex-end'}}>
          <Bt v="gry" onClick={onClose} dis={guardando}>Cancelar</Bt>
          <Bt v="pri" onClick={confirmar} dis={!puedeConfirmar}>{guardando?'Asociando…':`🔗 Asociar a ${sel.oc.id}`}</Bt>
        </div>
      </>)}
    </Hoja>
  )
}
