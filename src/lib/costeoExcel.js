/* ═══════════════════════════════════════════════════════════════════════════
   EXCEL DEL COSTEO DE IMPORTACIÓN (23-12-2026)
   Al anexar un costeo a la OC se guarda su Excel. Queda asociado al costeo (costeos_oc.archivo_url y
   archivo_nombre) y a la firma de la bitácora (firmas.comentario), con la fecha y la hora en que se anexó.
   - El libro se arma con lo que quedó guardado en costeos_oc, no con la pantalla: siempre dice lo mismo que el costeo.
   - El archivo vive en el bucket privado cmp-costeos y no se reemplaza ni se borra (sin políticas de update ni delete).
   - Los costeos anteriores al 12-11-2026 no guardaron sus parámetros: su libro muestra los montos registrados.
   Cálculo: el mismo de CosteoImpView (src/App.jsx), escrito como fórmulas para poder revisarlo en Excel.
   ═══════════════════════════════════════════════════════════════════════════ */
import { xlsxBlob, MIME_XLSX, colLetra } from '../rrhh/asistencia/lib/xlsxEstilo.js'

export const BUCKET_COSTEOS = 'cmp-costeos'
const num = v => Number(v) || 0
const r2 = x => Math.round(x * 100) / 100
const suma = (l, f) => l.reduce((a, x) => a + f(x), 0)

/* Costo por producto de un costeo anexado (los anteriores al 12-11-2026 lo guardaron como texto) */
export const detCosteo = c => { let d = c?.productos_detalle; if (typeof d === 'string') { try { d = JSON.parse(d) } catch { d = null } } return Array.isArray(d) ? d : [] }

/* Fecha y hora de Chile de un registro, como texto y como número de Excel */
export function momentoCL(iso) {
  const d = iso ? new Date(iso) : new Date()
  if (Number.isNaN(d.getTime())) return null
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]))
  return { fecha: `${p.day}-${p.month}-${p.year}`, hora: `${p.hour}:${p.minute}`, serial: (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Date.UTC(1899, 11, 30)) / 86400000 }
}
const tipoTxt = c => c?.tipo_costeo === 'final' ? 'final' : 'proyectado'
export function nombreCosteo(c) {
  if (c?.archivo_nombre) return c.archivo_nombre
  const m = momentoCL(c?.created_at)
  return `Costeo ${tipoTxt(c)} ${c?.oc_id || ''} ${m ? `${m.fecha} ${m.hora.replace(':', '.')}` : ''}.xlsx`
}

/* ── Formato ─────────────────────────────────────────────────────────────── */
const AZUL = '16213E', PLOMO = '6E6E73', SUAVE = 'EEF1F7'
const FMT = { usd: '#,##0.00', usd3: '#,##0.000', clp: '"$"#,##0;-"$"#,##0', u: '#,##0', p: '0.0%', p2: '0.00%', fh: 'dd-mm-yyyy hh:mm' }
const S = {
  // el sangrado (ind) solo se aplica con alineación explícita (h)
  t1: { b: true, sz: 14, color: 'FFFFFF', fill: AZUL, h: 'left', ind: 1 }, t2: { b: true, sz: 11, color: 'FFFFFF', fill: AZUL, h: 'left', ind: 1 }, t3: { color: 'DCE3F0', fill: AZUL, h: 'left', ind: 1 },
  cab: { b: true, color: 'FFFFFF', fill: '223058', borde: 'cab', h: 'center', wrap: true }, cabI: { b: true, color: 'FFFFFF', fill: '223058', borde: 'cab', h: 'left', wrap: true, ind: 1 },
  sub: { b: true, color: AZUL, fill: SUAVE, borde: 'fino', h: 'left', ind: 1 }, tot: { b: true, color: 'FFFFFF', fill: AZUL, borde: 'fino', h: 'left', ind: 1 },
  txt: { borde: 'fino', h: 'left', ind: 1 }, det: { borde: 'fino', h: 'left', ind: 3 }, cen: { borde: 'fino', h: 'center' }, k: { color: PLOMO, borde: 'fino', h: 'left', ind: 1 }, dato: { b: true, borde: 'fino', h: 'left', ind: 1 },
  nota: { i: true, color: PLOMO, wrap: true, v: 'top' },
}
// Número con formato k. t: n normal · s subtotal · T total · d dato de la cabecera
const memo = new Map()
const N = (k, t = 'n') => {
  if (!memo.has(k + t)) memo.set(k + t, { fmt: FMT[k], borde: 'fino', h: t === 'd' ? 'left' : 'right', ...(t === 'd' ? { b: true, ind: 1 } : t === 's' ? { b: true, color: AZUL, fill: SUAVE } : t === 'T' ? { b: true, color: 'FFFFFF', fill: AZUL } : {}) })
  return memo.get(k + t)
}
const banda = (txt, cols, s) => Array.from({ length: cols }, (_, i) => ({ v: i ? '' : txt, s }))
const encab = (l, izq = [0]) => l.map((v, i) => ({ v, s: izq.includes(i) ? S.cabI : S.cab }))
const VT = { v: '', s: S.txt }, VTT = { v: '', s: S.tot }

/* Gastos en puerto con los nombres de la pestaña del costeo. true = se multiplica por los contenedores */
const PUERTO = [['puerto_honorarios', 'Honorarios', false], ['puerto_despacho', 'Gastos de despacho', false], ['puerto_desconsolidacion', 'Desconsolidación', true], ['puerto_getin', 'GET IN', true], ['puerto_seguro', 'Seguro', false],
  ['puerto_seguro_contenedor', 'Seguro contenedor', true], ['puerto_carpeta', 'Carpeta electrónica', false], ['puerto_edi', 'Tramitación EDI', false], ['puerto_descargadores', 'Descargadores', true]]

/* ── Cálculo ─────────────────────────────────────────────────────────────── */
// Rehace el costeo con sus parámetros. Devuelve null si no los guardó o si no llega al total registrado: nunca lo contradice.
export function rehacerCosteo(c) {
  const p = c?.parametros?.par
  if (!p) return null
  const tc = num(p.tc), n = num(p.contenedores), flete = num(p.fleteUSD), seguro = num(p.seguroUSD), agente = num(p.agenteAduana), otros = num(p.otrosGastos), interno = num(p.puerto_flete_interno) * n
  const prod = detCosteo(c).map(d => { const cant = num(d.cantidad), fobU = num(d.costo_origen); return { sku: d.sku, producto: d.producto, cant, fobU, fob: cant * fobU, mg: num(d.margen_pct) / 100 } })
  const fob = suma(prod, x => x.fob), puerto = suma(PUERTO, ([k, , porCont]) => num(p[k]) * (porCont ? n : 1))
  const cif = fob + flete + seguro, arancel = p.tieneTLC ? 0 : r2(cif * num(p.pctArancel) / 100), iva = r2(cif * num(p.pctIVA) / 100)
  const gastos = puerto + interno + arancel + agente + otros, total = cif + gastos
  if (!prod.length || !(tc > 0) || Math.abs(Math.round(total * tc) - num(c.costo_total_clp)) > 1) return null
  for (const x of prod) {
    x.pct = fob > 0 ? x.fob / fob : 0; x.flete = flete * x.pct; x.seguro = seguro * x.pct; x.gastos = gastos * x.pct
    x.total = x.fob + x.flete + x.seguro + x.gastos; x.cu = x.cant > 0 ? x.total / x.cant : 0; x.cuClp = Math.round(x.cu * tc); x.totClp = x.total * tc
    x.venta = x.mg < 1 ? Math.round(x.cu * tc / (1 - x.mg)) : 0; x.gan = x.mg < 1 ? x.totClp * x.mg / (1 - x.mg) : -x.totClp
  }
  return { p, tc, n, flete, seguro, agente, otros, interno, puerto, prod, fob, cif, arancel, iva, gastos, total, uds: suma(prod, x => x.cant), gan: suma(prod, x => x.gan) }
}

/* ── Hoja «Costeo»: piezas comunes ───────────────────────────────────────── */
// Cabecera con los datos de la OC; m guarda la fila de cada dato para citarlo en las fórmulas
function portada(c, ctx, datos) {
  const t = momentoCL(c.created_at), m = {}, comb = ['A1:D1', 'A2:D2', 'A3:D3']
  const f = [banda('OUTLET DE PUERTAS SPA', 4, S.t1), banda(`Costeo de importación ${tipoTxt(c)} · ${c.oc_id}`, 4, S.t2), banda(`Anexado a la OC el ${t.fecha} a las ${t.hora}${c.nombre_usuario ? ` por ${c.nombre_usuario}` : ''}`, 4, S.t3), null]
  const dato = (k, l, cel) => { f.push([{ v: l, s: S.k }, cel, { v: '', s: cel.s }, { v: '', s: cel.s }]); m[k] = f.length; comb.push(`B${f.length}:D${f.length}`) }
  dato('prov', 'Proveedor', { v: ctx.proveedor || '—', s: S.dato })
  dato('fecha', 'Fecha y hora del costeo', { v: t.serial, s: N('fh', 'd') })
  if (ctx.etapa) dato('etapa', 'Etapa de la OC al anexarlo', { v: ctx.etapa, s: S.dato })
  for (const [k, l, cel] of datos) dato(k, l, cel)
  return { f, m, comb }
}
const pieDoc = ctx => { const g = momentoCL(ctx.generado); return `Documento del ERP de Outlet de Puertas (Abastecimiento, SOP P07), generado el ${g.fecha} a las ${g.hora} con los datos guardados del costeo.` }
function cerrarCosteo({ f, comb }, ctx, nota) {
  f.push(null, [{ v: nota, s: S.nota }], [{ v: pieDoc(ctx), s: S.nota }])
  const n = f.length
  return { nombre: 'Costeo', filas: f, anchos: [50, 18, 20, 13], combinar: [...comb, `A${n - 1}:D${n - 1}`, `A${n}:D${n}`], altos: { 0: 26, 1: 20, [n - 2]: 15 * Math.ceil(nota.length / 105) + 3, [n - 1]: 30 }, vertical: true, sinCuadricula: true }
}
function hojaProductos(c, bajada, H, filas, total, anchos) {
  const cols = H.length, T = 5 + filas.length
  return { nombre: 'Costo por producto', filas: [banda(`Costo por producto · ${c.oc_id} · costeo ${tipoTxt(c)}`, cols, S.t2), banda(bajada, cols, S.t3), null, encab(H, [1, 2]), ...filas, total], anchos, altos: { 0: 22, 3: 44 },
    congelar: { filas: 4, cols: 3 }, filtro: filas.length ? `A4:${colLetra(cols - 1)}${T - 1}` : undefined, repetir: [4, 4], sinCuadricula: true }
}
const skuTxt = k => !k || /^(MANUAL-|SIN COD$)/i.test(String(k)) ? '(sin SKU de BSALE)' : String(k)
const nProd = n => `${n} producto${n === 1 ? '' : 's'}`

/* ── Costeo con parámetros: todo con fórmulas ────────────────────────────── */
function libroCompleto(c, x, ctx) {
  const n = x.prod.length, T = 5 + n, HP = "'Costo por producto'!", HM = "'Parámetros'!"

  // Hoja «Parámetros». q guarda la fila de cada uno: las otras hojas los citan
  const fP = [banda('Parámetros del costeo', 5, S.t2), banda(`${c.oc_id} · costeo ${tipoTxt(c)}`, 5, S.t3), null, encab(['Parámetro', 'Valor', 'Unidad', 'Por contenedor', 'Total USD'])], q = {}
  const sec = l => fP.push(banda(l, 5, S.sub))
  const par = (k, l, v, fmt, un, porCont, total) => { const r = fP.length + 1; q[k] = r
    fP.push([{ v: l, s: S.txt }, { v, s: N(fmt) }, { v: un, s: S.txt }, { v: porCont == null ? '' : porCont ? 'Sí' : 'No', s: S.cen }, total == null ? VT : { v: total, f: porCont ? `B${r}*$B$${q.n}` : `B${r}`, s: N('usd') }]) }
  sec('Embarque')
  par('tc', 'Tipo de cambio', x.tc, 'usd', 'CLP por USD'); par('n', 'Contenedores', x.n, 'u', 'contenedores')
  par('flete', 'Flete internacional', x.flete, 'usd', 'USD, total del embarque', false, x.flete); par('seguro', 'Seguro internacional', x.seguro, 'usd', 'USD, total del embarque', false, x.seguro)
  sec('Aduana')
  fP.push([{ v: 'Acogido a TLC', s: S.txt }, { v: x.p.tieneTLC ? 'Sí' : 'No', s: { borde: 'fino', h: 'right' } }, { v: 'con TLC el arancel es 0', s: S.txt }, { v: '', s: S.cen }, VT]); q.tlc = fP.length
  par('ara', 'Arancel (ad valorem)', num(x.p.pctArancel) / 100, 'p2', 'sobre CIF'); par('iva', 'IVA de internación', num(x.p.pctIVA) / 100, 'p2', 'sobre CIF, crédito fiscal')
  sec('Gastos en puerto')
  for (const [k, l, porCont] of PUERTO) par(k, l, num(x.p[k]), 'usd', 'USD', porCont, num(x.p[k]) * (porCont ? x.n : 1))
  par('interno', 'Flete interno a bodega', num(x.p.puerto_flete_interno), 'usd', 'USD', true, x.interno)
  sec('Otros')
  par('agente', 'Agente de aduana', x.agente, 'usd', 'USD', false, x.agente); par('otros', 'Otros gastos', x.otros, 'usd', 'USD', false, x.otros)
  if (c.parametros.margenDefault != null) par('mg', 'Margen por defecto', num(c.parametros.margenDefault) / 100, 'p', 'sobre precio neto; el de cada producto va en su hoja')
  const TC = `${HM}$B$${q.tc}`, usd = k => `${HM}$E$${q[k]}`

  // Hoja «Costeo»
  const P = portada(c, ctx, [['tc', 'Tipo de cambio (CLP por USD)', { v: x.tc, f: TC, s: N('usd', 'd') }], ['n', 'Contenedores', { v: x.n, f: `${HM}$B$${q.n}`, s: N('u', 'd') }],
    ['u', `Unidades (${nProd(n)})`, { v: x.uds, f: `${HP}D${T}`, s: N('u', 'd') }]])
  const { f, m } = P, tc = `$B$${m.tc}`, un = `$B$${m.u}`, L = {}, rTot = f.length + 2 + 12
  f.push(null, encab(['Desglose', 'USD', 'CLP', '% del costo']))
  const lin = (k, l, v, fx, t = 'n') => { const r = f.length + 1; L[k] = r
    f.push([{ v: l, s: t === 'n' ? S.det : t === 's' ? S.sub : S.tot }, { v, f: fx, s: N('usd', t) }, { v: Math.round(v * x.tc), f: `ROUND(B${r}*${tc},0)`, s: N('clp', t) }, { v: x.total > 0 ? v / x.total : 0, f: `IF($B$${rTot}>0,B${r}/$B$${rTot},0)`, s: N('p', t) }]) }
  lin('fob', 'Valor FOB (FCA)', x.fob, `${HP}F${T}`, 's')
  lin('flete', 'Flete internacional', x.flete, usd('flete'))
  lin('cfr', 'Valor CFR (CPT)', x.fob + x.flete, `B${L.fob}+B${L.flete}`, 's')
  lin('seguro', 'Seguro internacional', x.seguro, usd('seguro'))
  lin('cif', 'Valor CIF (CIP)', x.cif, `B${L.cfr}+B${L.seguro}`, 's')
  lin('puerto', 'Gastos en puerto (sin flete interno)', x.puerto, `SUM(${HM}$E$${q[PUERTO[0][0]]}:$E$${q[PUERTO[PUERTO.length - 1][0]]})`)
  lin('ara', 'Arancel (ad valorem)', x.arancel, `IF(${HM}$B$${q.tlc}="Sí",0,ROUND(B${L.cif}*${HM}$B$${q.ara},2))`)
  lin('agente', 'Agente de aduana', x.agente, usd('agente'))
  lin('interno', 'Flete interno a bodega', x.interno, usd('interno'))
  lin('otros', 'Otros gastos', x.otros, usd('otros'))
  lin('gastos', 'Total gastos en Chile, sin IVA', x.gastos, `SUM(B${L.puerto}:B${L.otros})`, 's')
  lin('total', 'COSTO TOTAL', x.total, `B${L.cif}+B${L.gastos}`, 'T')
  if (L.total !== rTot) throw new Error('Costeo en Excel: la fila del total no calza')
  const kv = (l, b, d, p) => { f.push([{ v: l, s: S.txt }, b || VT, d || VT, p || VT]); return f.length }
  const vta = x.total * x.tc + x.gan, totClp = Math.round(x.total * x.tc)
  f.push(null, encab(['Resultado', 'USD', 'CLP', '%']))
  kv('Costo promedio por unidad', { v: x.uds > 0 ? x.total / x.uds : 0, f: `IF(${un}>0,B${rTot}/${un},0)`, s: N('usd3') }, { v: x.uds > 0 ? Math.round(totClp / x.uds) : 0, f: `IF(${un}>0,ROUND(C${rTot}/${un},0),0)`, s: N('clp') })
  kv('Recargo sobre el valor FOB', null, null, { v: x.fob > 0 ? x.total / x.fob - 1 : 0, f: `IF(B${L.fob}>0,B${rTot}/B${L.fob}-1,0)`, s: N('p') })
  const rV = kv('Venta neta a los precios sugeridos', null, { v: vta, f: `${HP}N${T}+${HP}R${T}`, s: N('clp') })
  const rG = kv('Ganancia proyectada', null, { v: x.gan, f: `${HP}R${T}`, s: N('clp') })
  kv('Margen promedio sobre la venta neta', null, null, { v: vta > 0 ? x.gan / vta : 0, f: `IF(C${rV}>0,C${rG}/C${rV},0)`, s: N('p') })
  f.push(null, encab(['Caja de la internación', 'USD', 'CLP', '']))
  const rI = kv('IVA de internación (crédito fiscal, no es costo)', { v: x.iva, f: `ROUND(B${L.cif}*${HM}$B$${q.iva},2)`, s: N('usd') }, { v: Math.round(x.iva * x.tc), f: `ROUND(B${f.length + 1}*${tc},0)`, s: N('clp') })
  kv('Desembolso total con IVA', { v: x.total + x.iva, f: `B${rTot}+B${rI}`, s: N('usd') }, { v: Math.round((x.total + x.iva) * x.tc), f: `ROUND(B${rI + 1}*${tc},0)`, s: N('clp') })
  f.push(null)
  kv('Control: suma por producto menos costo total', { v: 0, f: `ROUND(${HP}K${T}-B${rTot},2)`, s: N('usd') }, { v: 0, f: `ROUND(${HP}N${T}-B${rTot}*${tc},0)`, s: N('clp') })

  // Hoja «Costo por producto»
  const filas = x.prod.map((d, i) => { const r = 5 + i
    return [{ v: i + 1, s: S.cen }, { v: skuTxt(d.sku), s: S.txt }, { v: d.producto || '', s: S.txt }, { v: d.cant, s: N('u') }, { v: d.fobU, s: N('usd3') }, { v: d.fob, f: `D${r}*E${r}`, s: N('usd') },
      { v: d.pct, f: `IF($F$${T}>0,F${r}/$F$${T},0)`, s: N('p2') }, { v: d.flete, f: `G${r}*${usd('flete')}`, s: N('usd') }, { v: d.seguro, f: `G${r}*${usd('seguro')}`, s: N('usd') }, { v: d.gastos, f: `G${r}*Costeo!$B$${L.gastos}`, s: N('usd') },
      { v: d.total, f: `F${r}+H${r}+I${r}+J${r}`, s: N('usd') }, { v: d.cu, f: `IF(D${r}>0,K${r}/D${r},0)`, s: N('usd3') }, { v: d.cuClp, f: `ROUND(L${r}*${TC},0)`, s: N('clp', 's') }, { v: d.totClp, f: `K${r}*${TC}`, s: N('clp') },
      { v: d.fob > 0 ? d.total / d.fob - 1 : 0, f: `IF(F${r}>0,K${r}/F${r}-1,0)`, s: N('p') }, { v: d.mg, s: N('p') }, { v: d.venta, f: `IF(P${r}<1,ROUND(L${r}*${TC}/(1-P${r}),0),0)`, s: N('clp') }, { v: d.gan, f: `IF(P${r}<1,N${r}*P${r}/(1-P${r}),-N${r})`, s: N('clp') }] })
  const sm = (col, k, campo) => ({ v: suma(x.prod, d => d[campo]), f: `SUM(${col}5:${col}${T - 1})`, s: N(k, 'T') })
  const total = [VTT, VTT, { v: `Total · ${nProd(n)}`, s: S.tot }, sm('D', 'u', 'cant'), VTT, sm('F', 'usd', 'fob'), sm('G', 'p2', 'pct'), sm('H', 'usd', 'flete'), sm('I', 'usd', 'seguro'), sm('J', 'usd', 'gastos'), sm('K', 'usd', 'total'), VTT, VTT, sm('N', 'clp', 'totClp'),
    { v: x.fob > 0 ? x.total / x.fob - 1 : 0, f: `IF(F${T}>0,K${T}/F${T}-1,0)`, s: N('p', 'T') }, { v: vta > 0 ? x.gan / vta : 0, f: `IF(N${T}+R${T}>0,R${T}/(N${T}+R${T}),0)`, s: N('p', 'T') }, VTT, sm('R', 'clp', 'gan')]
  return [cerrarCosteo(P, ctx, 'Los gastos se reparten según el valor FOB de cada producto. Los precios sugeridos son netos, sin IVA.'),
    hojaProductos(c, 'Costo de cada producto puesto en bodega, con los gastos repartidos según su valor FOB', ['N°', 'SKU', 'Producto', 'Cantidad', 'FOB unitario USD', 'FOB total USD', '% del FOB', 'Flete USD', 'Seguro USD', 'Gastos en Chile USD', 'Costo total USD',
      'Costo unitario USD', 'Costo unitario en bodega CLP', 'Costo total CLP', 'Recargo sobre FOB', 'Margen', 'Precio neto sugerido CLP', 'Ganancia proyectada CLP'], filas, total, [5, 22, 52, 11, 11, 14, 9, 12, 11, 13, 14, 12, 16, 17, 11, 9, 16, 17]),
    { nombre: 'Parámetros', filas: fP, anchos: [30, 14, 48, 14, 14], combinar: ['A1:E1', 'A2:E2'], altos: { 0: 22 }, vertical: true, sinCuadricula: true }]
}

/* ── Costeo sin parámetros guardados: los montos registrados, sin rehacer el cálculo ── */
function libroRegistrado(c, ctx) {
  const tcN = num(c.tc_usd) || 1, det = detCosteo(c), n = det.length, T = 5 + n, uds = num(c.cant_unidades), iva = num(c.gastos_internacion)
  const cif = num(c.cif_clp), fob = num(c.fob_clp), flete = Math.round(num(c.costo_flete_usd) * tcN), adu = num(c.total_aduana), pto = num(c.total_puerto), tra = num(c.transporte_clp), age = num(c.agente_clp), total = num(c.costo_total_clp)
  // Antes de septiembre de 2026 el IVA de internación iba dentro de la aduana y sumaba como costo
  const ivaCosto = c.gastos_internacion == null && adu > 0 && cif > 0 && Math.abs(adu / cif - num(c.pct_iva) / 100) < 0.002
  const resto = total - cif - adu - pto - age
  const P = portada(c, ctx, [['tc', 'Tipo de cambio (CLP por USD)', { v: tcN, s: N('usd', 'd') }], ['u', `Unidades (${nProd(n)})`, { v: uds, s: N('u', 'd') }]])
  const { f, m } = P, tc = `$B$${m.tc}`, un = `$B$${m.u}`, L = {}, conResto = Math.abs(resto) > 5, rTot = f.length + 2 + (conResto ? 11 : 10)
  f.push(null, encab(['Desglose', 'USD', 'CLP', '% del costo']))
  const lin = (k, l, v, fx, t = 'n') => { const r = f.length + 1; L[k] = r
    f.push([{ v: l, s: t === 'n' ? S.det : t === 's' ? S.sub : S.tot }, { v: v / tcN, f: `C${r}/${tc}`, s: N('usd', t) }, { v, f: fx, s: N('clp', t) }, { v: total > 0 ? v / total : 0, f: `IF($C$${rTot}>0,C${r}/$C$${rTot},0)`, s: N('p', t) }]) }
  lin('fob', 'Valor FOB (FCA)', fob, undefined, 's')
  lin('flete', 'Flete internacional', flete)
  lin('seguro', 'Seguro internacional', cif - fob - flete)
  lin('cif', 'Valor CIF (CIP)', cif, `SUM(C${L.fob}:C${L.seguro})`, 's')
  lin('puerto', 'Gastos en puerto (sin flete interno)', pto - tra)
  lin('ara', ivaCosto ? 'IVA de internación (en este costeo sumó como costo)' : 'Arancel (ad valorem)', adu)
  lin('agente', 'Agente de aduana', age)
  lin('interno', 'Flete interno a bodega', tra)
  if (conResto) lin('resto', 'Otros gastos, sin detalle guardado', resto)
  lin('gastos', `Total gastos en Chile, ${ivaCosto ? 'con' : 'sin'} IVA`, total - cif, conResto || resto === 0 ? `SUM(C${L.puerto}:C${f.length})` : undefined, 's') // $1 de redondeo: va el monto registrado
  lin('total', 'COSTO TOTAL', total, `C${L.cif}+C${L.gastos}`, 'T')
  if (L.total !== rTot) throw new Error('Costeo en Excel: la fila del total no calza')
  const kv = (l, b, d, p) => { f.push([{ v: l, s: S.txt }, b || VT, d || VT, p || VT]); return f.length }
  f.push(null, encab(['Resultado', 'USD', 'CLP', '%']))
  kv('Costo promedio por unidad', { v: uds > 0 ? total / tcN / uds : 0, f: `IF(${un}>0,B${rTot}/${un},0)`, s: N('usd3') }, { v: uds > 0 ? Math.round(total / uds) : 0, f: `IF(${un}>0,ROUND(C${rTot}/${un},0),0)`, s: N('clp') })
  kv('Recargo sobre el valor FOB', null, null, { v: fob > 0 ? total / fob - 1 : 0, f: `IF(C${L.fob}>0,C${rTot}/C${L.fob}-1,0)`, s: N('p') })
  kv('Ganancia proyectada', null, { v: num(c.ganancia_total), s: N('clp') })
  kv('Margen promedio sobre la venta neta', null, null, { v: num(c.margen_calculado) / 100, s: N('p') })
  if (iva > 0) {
    f.push(null, encab(['Caja de la internación', 'USD', 'CLP', '']))
    const r = kv('IVA de internación (crédito fiscal, no es costo)', { v: iva / tcN, f: `C${f.length + 1}/${tc}`, s: N('usd') }, { v: iva, s: N('clp') })
    kv('Desembolso total con IVA', { v: (total + iva) / tcN, f: `C${r + 1}/${tc}`, s: N('usd') }, { v: total + iva, f: `C${rTot}+C${r}`, s: N('clp') })
  }
  const D = det.map(d => { const cant = num(d.cantidad), fobU = num(d.costo_origen), cuC = num(d.cu_import_clp), venta = num(d.venta_clp); return { d, cant, fobU, cu: num(d.cu_import_usd), cuC, venta, fob: cant * fobU, tot: cant * cuC, gan: (venta - cuC) * cant } })
  const filas = D.map((x, i) => { const r = 5 + i
    return [{ v: i + 1, s: S.cen }, { v: skuTxt(x.d.sku), s: S.txt }, { v: x.d.producto || '', s: S.txt }, { v: x.cant, s: N('u') }, { v: x.fobU, s: N('usd3') }, { v: x.fob, f: `D${r}*E${r}`, s: N('usd') }, { v: x.cu, s: N('usd3') }, { v: x.cuC, s: N('clp', 's') }, { v: x.tot, f: `D${r}*H${r}`, s: N('clp') },
      { v: x.fobU > 0 ? x.cu / x.fobU - 1 : 0, f: `IF(E${r}>0,G${r}/E${r}-1,0)`, s: N('p') }, { v: num(x.d.margen_pct) / 100, s: N('p') }, { v: x.venta, s: N('clp') }, { v: x.gan, f: `(L${r}-H${r})*D${r}`, s: N('clp') }] })
  const sm = (col, k, campo) => ({ v: suma(D, x => x[campo]), f: n ? `SUM(${col}5:${col}${T - 1})` : undefined, s: N(k, 'T') })
  const totalP = [VTT, VTT, { v: `Total · ${nProd(n)}, con el costo unitario redondeado`, s: S.tot }, sm('D', 'u', 'cant'), VTT, sm('F', 'usd', 'fob'), VTT, VTT, sm('I', 'clp', 'tot'), VTT, VTT, VTT, sm('M', 'clp', 'gan')]
  return [cerrarCosteo(P, ctx, `Este costeo no guardó los contenedores ni el detalle de los gastos en puerto: se muestran los montos registrados.${ivaCosto ? ' Antes de septiembre de 2026 el IVA de internación se sumaba como costo; ahora va aparte, porque es crédito fiscal.' : ''} Los precios sugeridos son netos, sin IVA.`),
    hojaProductos(c, 'Costo de cada producto puesto en bodega, según quedó registrado', ['N°', 'SKU', 'Producto', 'Cantidad', 'FOB unitario USD', 'FOB total USD', 'Costo unitario USD', 'Costo unitario en bodega CLP', 'Costo total CLP', 'Recargo sobre FOB', 'Margen', 'Precio neto sugerido CLP', 'Ganancia proyectada CLP'],
      filas, totalP, [5, 22, 52, 11, 11, 14, 12, 16, 17, 11, 9, 16, 17])]
}

/* ctx: { proveedor, etapa (de la OC al anexar), generado (fecha del documento) } */
export function hojasCosteo(c, ctx = {}) {
  const x = rehacerCosteo(c)
  return x ? libroCompleto(c, x, ctx) : libroRegistrado(c, ctx)
}
export const blobCosteo = (c, ctx = {}) => xlsxBlob(hojasCosteo(c, ctx), { titulo: `Costeo ${tipoTxt(c)} ${c.oc_id}`, autor: c.nombre_usuario || undefined })

/* ── Archivo guardado ────────────────────────────────────────────────────── */
// En archivo_url y en la firma queda «cmp-costeos/<OC>/<costeo>.xlsx». Otro texto no es un archivo de costeo.
export const rutaCosteo = t => { const s = String(t || ''), pre = BUCKET_COSTEOS + '/'; return s.startsWith(pre) && /\.xlsx$/.test(s) ? s.slice(pre.length) : null }

async function contexto(sb, c, ctx) {
  let proveedor = ctx.proveedor
  if (!proveedor) {
    const { data: oc } = await sb.from('ordenes_compra').select('proveedor_id').eq('id', c.oc_id).maybeSingle()
    if (oc?.proveedor_id) { const { data: p } = await sb.from('proveedores').select('nombre').eq('id', oc.proveedor_id).maybeSingle(); proveedor = p?.nombre }
  }
  return { ...ctx, proveedor }
}
// Arma el Excel de un costeo ya registrado, lo guarda y lo asocia. Devuelve { blob, nombre, ref, error }; sin ref no quedó guardado
export async function guardarCosteoExcel(sb, c, ctx = {}) {
  const blob = blobCosteo(c, await contexto(sb, c, ctx)), nombre = nombreCosteo(c), path = `${c.oc_id}/${c.id}.xlsx`, ref = `${BUCKET_COSTEOS}/${path}`
  const { error } = await sb.storage.from(BUCKET_COSTEOS).upload(path, blob, { contentType: MIME_XLSX, upsert: false })
  if (error && !/exist|duplicate/i.test(`${error.message} ${error.error || ''}`)) return { blob, nombre, error }
  const { error: e2 } = await sb.from('costeos_oc').update({ archivo_url: ref, archivo_nombre: nombre }).eq('id', c.id)
  return { blob, nombre, ref, error: e2 || null }
}
// Baja el Excel guardado. La ruta es fija, así que se entrega el guardado aunque la pantalla todavía no sepa que existe.
// Si el costeo es anterior y no lo tiene, lo arma con lo registrado y lo deja guardado.
export async function bajarCosteoExcel(sb, { c, ref, nombre }) {
  const path = rutaCosteo(ref) || rutaCosteo(c?.archivo_url) || `${c.oc_id}/${c.id}.xlsx`
  const { data, error } = await sb.storage.from(BUCKET_COSTEOS).download(path)
  let blob = data
  if (!blob) {
    if (!c) throw new Error(error?.message || 'no se encontró el archivo')
    let fila = c
    if (fila.productos_detalle === undefined) { const { data: f, error: e } = await sb.from('costeos_oc').select('*').eq('id', c.id).maybeSingle(); if (!f) throw new Error(e?.message || 'el costeo ya no está en el historial'); fila = f }
    blob = (await guardarCosteoExcel(sb, fila)).blob
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a')
  a.href = url; a.download = nombre || nombreCosteo(c)
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
