// ════════════════════════════════════════════════════════════════════════════
// demandaDiaria.js — Venta diaria con la que se calcula la reposición
// Outlet de Puertas · Módulo Logística
//
// Movido sin cambios desde LogisticaApp.jsx (28-12-2026) para que la pantalla de
// Reposición y las alertas de reparto (alertasReparto.js) usen el MISMO cálculo.
// ════════════════════════════════════════════════════════════════════════════

// ─── DEMANDA DIARIA (03-09-2026) ───────────────────────────
// venta_mes_1..4 llegan en orden CRONOLÓGICO ASCENDENTE desde el Excel BSALE
// ("Unidades Vendida Mayo · Junio · Julio · Agosto") → mes_1 = el más antiguo.
//   'lineal'   → promedio simple de los meses con venta (método histórico).
//   'reciente' → (1) descarta la DISPERSIÓN INICIAL: meses al comienzo de la
//                serie que venden muy por debajo del nivel posterior (producto
//                nuevo o post-quiebre); (2) promedio PONDERADO hacia los meses
//                recientes (pesos 1..n). Proyecta la demanda actual, no la media.
//   Ejemplo 10,10,1000,1000 → lineal 16,7/día · reciente 33,3/día.
// Obligatorio en sucursales nuevas (sin historial estable) — ver SUCS_MODO_RECIENTE.
export const UMBRAL_ARRANQUE = 0.25          // mes inicial = arranque si vende < 25% del nivel que le sigue
export const SUCS_MODO_RECIENTE = ['mp']     // Tienda Maipú: método reciente forzado desde la apertura
export function calcVtaDiaria(ventas, modo='lineal'){
  const serie=ventas.map((v,i)=>({v:parseFloat(v)||0,i})).filter(x=>x.v>0)   // sin meses en cero
  if(!serie.length) return {vtaD:0,mesesUsados:0,mesesDescartados:0,metodo:modo}
  if(modo!=='reciente'){
    return {vtaD:serie.reduce((a,x)=>a+x.v,0)/(serie.length*30),mesesUsados:serie.length,mesesDescartados:0,metodo:'lineal'}
  }
  // (1) recorte de arranque — solo por la izquierda, conservando al menos un mes
  let s=[...serie],descartados=0
  while(s.length>=2){
    const resto=s.slice(1).map(x=>x.v).sort((a,b)=>a-b)
    const mediana=resto[Math.floor(resto.length/2)]
    if(s[0].v<UMBRAL_ARRANQUE*mediana){s.shift();descartados++}else break
  }
  // (2) ponderación lineal: el mes más reciente pesa más
  const num=s.reduce((a,x,k)=>a+x.v*(k+1),0)
  const den=s.reduce((a,_,k)=>a+(k+1),0)
  return {vtaD:num/(den*30),mesesUsados:s.length,mesesDescartados:descartados,metodo:'reciente'}
}

// ─── DEMANDA DIARIA SOBRE LA SERIE HISTÓRICA (03-09-2026) ──────────────────
// Usa log_ventas_historicas (meses ilimitados) en vez de la ventana móvil de 4.
// Replica el algoritmo de la app de Compras y le suma dos capas:
//   1. Recorte: excluye el mes en curso (incompleto) y toma los últimos N meses.
//   2. QUIEBRE (Compras): un mes con 0 < venta < umbral·máximo se considera
//      quiebre; si hay quiebres y ≥2 meses normales, el promedio usa solo los
//      normales (compensación). Los meses en 0 nunca cuentan.
//   3. OUTLIER ALTO: un mes > factor × mediana del resto se ACOTA a ese tope
//      (la venta fue real, pero no debe fijar el stock de 30 días).
//   4. Modo 'reciente' (opcional): descarta arranque y pondera hacia lo reciente.
export const PARAMS_CALC_DEFAULT={mesesAnalisis:6,umbralQuiebre:0.30,excluirMesActual:true,outlierFactor:2.0}
export function calcVtaDiariaHist(serie,params=PARAMS_CALC_DEFAULT,modo='lineal'){
  // serie: [{periodo:'YYYY-MM',unidades}] en orden cronológico ascendente
  const P={...PARAMS_CALC_DEFAULT,...(params||{})}
  const mesActual=new Date().toLocaleDateString('sv-SE',{timeZone:'America/Santiago'}).slice(0,7)
  let s=(serie||[]).filter(x=>x&&x.periodo)
  if(P.excluirMesActual) s=s.filter(x=>x.periodo<mesActual)
  s=s.slice(-Math.max(1,P.mesesAnalisis|0))
  const meta={metodo:modo,mesesSerie:s.length,mesesUsados:0,mesesQuiebre:0,outliersAcotados:0,mesesDescartados:0,periodos:s.map(x=>x.periodo)}
  const vals=s.map(x=>parseFloat(x.unidades)||0)
  let base=vals.map((v,i)=>({v,i})).filter(x=>x.v>0)       // los meses en 0 nunca cuentan
  if(!base.length) return {vtaD:0,...meta}
  // 3 · OUTLIER ALTO primero: acotar el pico ANTES de medir quiebres. Si no, un mes
  //     promocional infla el máximo y hace ver a los meses normales como quiebres.
  if(base.length>=3&&P.outlierFactor>0){
    base=base.map((x,k)=>{
      const otros=base.filter((_,j)=>j!==k).map(o=>o.v).sort((a,b)=>a-b)
      const med=otros[Math.floor(otros.length/2)]
      if(med>0&&x.v>P.outlierFactor*med){meta.outliersAcotados++;return{...x,v:P.outlierFactor*med}}
      return x
    })
  }
  // 2 · QUIEBRES (Compras) sobre la base ya acotada
  const maxM=Math.max(...base.map(x=>x.v))
  const umb=maxM*P.umbralQuiebre
  const normal=base.filter(x=>x.v>=umb)
  const quiebre=base.filter(x=>x.v<umb)
  meta.mesesQuiebre=quiebre.length
  if(quiebre.length>0&&normal.length>=2) base=normal   // compensación: solo meses normales
  // 4 · lineal o reciente (arranque + ponderación) sobre la base ya limpia
  if(modo==='reciente'){
    let b=[...base]
    while(b.length>=2){
      const resto=b.slice(1).map(x=>x.v).sort((a,b2)=>a-b2)
      const med=resto[Math.floor(resto.length/2)]
      if(b[0].v<UMBRAL_ARRANQUE*med){b.shift();meta.mesesDescartados++}else break
    }
    const num=b.reduce((a,x,k)=>a+x.v*(k+1),0),den=b.reduce((a,_,k)=>a+(k+1),0)
    meta.mesesUsados=b.length
    return {vtaD:den?num/(den*30):0,...meta}
  }
  meta.mesesUsados=base.length
  return {vtaD:base.length?base.reduce((a,x)=>a+x.v,0)/(base.length*30):0,...meta}
}
