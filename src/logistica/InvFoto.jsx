// ═══════════════════════════════════════════════════════════════════
// InvFoto.jsx — Foto de stock y cuadratura con BSALE, en un solo cuadro
// Outlet de Puertas · Módulo Logística
//
// Pedido de Christian Reyes (22-12-2026, puntos B1, B2 y B3). Un cuadro al
// inicio del documento con tres pasos numerados:
//   1. Tomar la foto del stock (BSALE en vivo, función bsale-inv-sync).
//   2. Subir el reporte Reposición de stock completo, sin editar. El ERP usa
//      solo las categorías del documento.
//   3. Resultado: cuadra, o la lista de lo que no cuadra, con descarga.
// Sin los pasos 1 y 2 en verde no se empieza a contar.
//
// Costos: la API de BSALE entrega las cantidades de toda la bodega, pero el
// costo solo de a un producto. Por eso la foto toma el costo del mismo reporte
// (valor ÷ stock de esa bodega), sin botón, y con decimales para que el valor
// calce con BSALE con margen de $1.
//
// Las reglas están en invPlanillas.js, con pruebas en pruebas/.
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { traerTodas } from '../paginar'
import { enLotes, aplicarFotoEnVivo, metodoConteo } from './invTomaNativa.js'
import { sincronizarStockBsale, leerFotoBsale } from './invFotoBsale.js'
import { subirDocumento } from './InvDocumentos.jsx'
import { guardarToma, leerLineas } from './invDatos.js'
import {
  leerToma, resumenFoto, leerReporteStockBsale, compararFotoConReporte, resultadoCuadratura, cuadraValor,
  categoriasDelDocumento, faltantesDelDocumento, lineasDesdeFoto,
} from './invPlanillas.js'
import { C, S, Boton, Aviso, fN, fP, fPs, fHora, cargarXlsx, descargarExcel } from './invUi.jsx'
import { hoyCL, fechaCL, horaCL, entradaHistorial } from './invFecha.js'

const FONDO = '#EAF1FD'
const plural = (n, uno, varios) => `${fN(n)} ${n === 1 ? uno : varios}`
const kSku = s => String(s ?? '').trim().toUpperCase()
const delDia = f => (f ? `del ${fechaCL(f)}` : 'del día')

/** ¿El documento puede empezar a contarse? La foto cuadra con BSALE o un administrador explicó por qué no. */
export function fotoLista(inv) {
  const ctl = leerToma(inv?.toma).control
  return !!inv?.foto_bsale_at && !!ctl && !!(ctl.cuadra || ctl.excepcion)
}

/** Una línea con el estado de la foto, para las etapas posteriores al conteo. */
function ResumenFoto({ inv, ctl, onAbrir, abierto }) {
  const c = !ctl ? C.ambar : ctl.cuadra ? C.verde : C.ambar
  return (
    <div style={{ ...S.card, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px' }}>
      <strong style={{ fontSize: 12.5, color: C.navy }}>Foto de stock</strong>
      <span style={{ fontSize: 12.5, color: C.ink }}>{inv.fecha_corte_stock ? fHora(inv.fecha_corte_stock) : 'sin foto'}{inv.foto_bsale_sucursal ? ` · ${inv.foto_bsale_sucursal}` : ''}</span>
      <span style={S.chip(c)}>{!ctl ? 'Sin cuadrar con BSALE' : ctl.cuadra ? 'Cuadra con BSALE' : 'Con diferencia explicada'}</span>
      {onAbrir && <Boton chico lleno={false} color={C.slate} style={{ marginLeft: 'auto' }} onClick={onAbrir}>{abierto ? 'Cerrar' : 'Ver detalle'}</Boton>}
    </div>
  )
}

export default function InvFotoPasos({ inv, setInv, cu, sucs = [], detalles = [], setDetalles, puedeOp = false, esAdmin = false, codigoSucursal = () => null }) {
  const toma = leerToma(inv.toma)
  const ctl = toma.control || null
  const antes = ['BORRADOR', 'PRE_INVENTARIO'].includes(inv.estado)
  const enConteo = inv.estado === 'EN_CONTEO'
  const suc = sucs.find(s => s.codigo === inv.sucursal_codigo)
  const cats = categoriasDelDocumento(inv)
  const parcial = toma.alcance?.tipo === 'PARCIAL'
  const [lineas, setLineas] = useState(null)
  const [inactivos, setInactivos] = useState(null)
  const [ocupado, setOcupado] = useState('')        // '' | 'foto' | 'reporte' | 'guardar'
  const [msgFoto, setMsgFoto] = useState('')
  const [msgRep, setMsgRep] = useState('')
  const [rep, setRep] = useState(null)              // reporte subido: {nombre, file, fecha, filas, ...}
  const [falloFoto, setFalloFoto] = useState(false) // BSALE no respondió: se ofrece usar el reporte como foto
  const [confirma, setConfirma] = useState(false)   // retomar la foto con conteos digitados
  const [motivoFoto, setMotivoFoto] = useState('')
  const [encima, setEncima] = useState(false)
  const [just, setJust] = useState({})
  const [general, setGeneral] = useState('')
  const [sinRep, setSinRep] = useState(null)        // motivo para contar sin reporte (administrador)
  const [abierto, setAbierto] = useState(false)
  const archRef = useRef()
  const fotoAt = useRef(inv.foto_bsale_at || null)   // la foto vigente, también dentro de la misma acción

  useEffect(() => {
    let vivo = true
    leerLineas(inv.id).then(d => { if (vivo) setLineas(d) }).catch(e => { if (vivo) setMsgFoto('❌ ' + e.message) })
    return () => { vivo = false }
  }, [inv.id, inv.foto_bsale_at, detalles.length])
  useEffect(() => {
    let vivo = true
    traerTodas(() => supabase.from('inv_sku_meta').select('sku').eq('activo', false), ['sku'])
      .then(d => { if (vivo) setInactivos(new Set(d.map(x => kSku(x.sku)))) }).catch(() => { if (vivo) setInactivos(new Set()) })
    return () => { vivo = false }
  }, [])

  const r = useMemo(() => resumenFoto(lineas || []), [lineas])
  const cmp = useMemo(() => (rep && lineas ? compararFotoConReporte(lineas, rep.filas, { categorias: cats, inactivos, soloDocumento: parcial }) : null),
    [rep, lineas, inactivos, parcial]) // eslint-disable-line react-hooks/exhaustive-deps
  const hayFoto = !!inv.foto_bsale_at
  const resultado = hayFoto && rep && cmp ? resultadoCuadratura(cmp, rep.fecha, hoyCL()) : null
  const inactivosConStock = (lineas || []).filter(d => (Number(d.stock_sistema) || 0) !== 0 && inactivos?.has(kSku(d.sku)))
  const puedeFoto = puedeOp && (antes || (enConteo && esAdmin))
  const guardarControl = async mutar => { const t = await guardarToma(inv.id, mutar); setInv(p => ({ ...p, toma: t })); return t }

  // Cambiar la foto borra la cuadratura anterior; con el conteo iniciado, el motivo queda en el historial.
  const registrarFoto = async (campos, nuevasAgregadas = []) => {
    const extra = enConteo ? { historial_estados: [...(inv.historial_estados || []), entradaHistorial(inv.estado, cu.nombre, { tipo: 'FOTO_RETOMADA', motivo: motivoFoto.trim() })] } : {}
    const { error } = await supabase.from('log_inv_cabeceras').update({ ...campos, ...extra }).eq('id', inv.id)
    if (error) throw error
    fotoAt.current = campos.foto_bsale_at
    const t = await guardarToma(inv.id, x => {
      delete x.control; delete x.costos
      // Con la planilla ya impresa, lo que se agrega va al final de su categoría para no mover los números de las hojas
      if (x.impresa) nuevasAgregadas.forEach(l => x.agregadas.push({ sku: l.sku, motivo: 'foto', por: cu.nombre, at: new Date().toISOString() }))
    })
    setInv(p => ({ ...p, ...campos, ...extra, toma: t }))
    setMotivoFoto('')
  }
  const refrescar = async () => {
    const d = await leerLineas(inv.id)
    setLineas(d)
    if (detalles.length) setDetalles(d)
    return d
  }
  const insertarLineas = async nuevas => {
    const filas = nuevas.map(l => ({ ...l, costo_unitario: l.costo_unitario || 0, precio_costo_ref: Math.round(l.precio_costo_ref || 0), inventario_id: inv.id, ...metodoConteo('D'), stock_fisico: null }))
    for (let i = 0; i < filas.length; i += 100) {
      const { error } = await supabase.from('log_inv_detalles').insert(filas.slice(i, i + 100))
      if (error) throw error
    }
  }

  // ── Paso 1 ──
  const permiteRetomar = () => {
    if (!enConteo) return true
    if (!esAdmin) { setMsgFoto('⚠️ La foto quedó congelada al iniciar el conteo. Solo un administrador puede volver a tomarla, con motivo.'); return false }
    if (motivoFoto.trim().length < 10) { setMsgFoto('⚠️ El conteo ya partió: escribe el motivo para volver a tomar la foto. Queda en el historial.'); return false }
    return true
  }
  const tomarFoto = async (forzar = false) => {
    if (ocupado || !permiteRetomar()) return
    if (!suc?.bsale_office_id) { setMsgFoto(`❌ ${suc?.nombre || inv.sucursal_codigo} no tiene bodega de BSALE asociada.`); return }
    if (!forzar && (lineas || []).some(d => d.contador1_cantidad != null || d.contador2_cantidad != null)) { setConfirma(true); return }
    setConfirma(false); setOcupado('foto')
    const inicio = Date.now()
    try {
      setMsgFoto('⏳ Pidiendo a BSALE el stock de este minuto (cerca de 1 minuto)...')
      await sincronizarStockBsale(cu?.nombre)
      const { filas } = await leerFotoBsale(suc.bsale_office_id)
      const corte = filas.reduce((m, x) => (x.updated_at > m ? x.updated_at : m), '')
      if (!filas.length || !corte || new Date(corte).getTime() < inicio - 60000) throw new Error('BSALE no entregó una foto nueva de esta bodega.')
      const base = await leerLineas(inv.id)
      const { conDato, cambios, sinDato, fueraDelDoc } = aplicarFotoEnVivo(base, filas)
      setMsgFoto(`⏳ Actualizando ${plural(cambios.length, 'línea', 'líneas')} con el stock de BSALE...`)
      const rs = await enLotes(cambios, c => supabase.from('log_inv_detalles').update({ stock_sistema: c.ahora }).eq('id', c.id))
      const fallidas = rs.filter(x => x?.error).length
      if (fallidas) throw new Error(`${plural(fallidas, 'línea no se pudo actualizar', 'líneas no se pudieron actualizar')}. Reintenta: la foto se vuelve a aplicar completa.`)
      // Productos con stock en BSALE que el documento no traía y le corresponden
      let agregadas = []
      if (fueraDelDoc.length) {
        const maestro = await traerTodas(() => supabase.from('log_productos').select('sku,producto,tipo_producto,precio_costo').eq('sucursal_codigo', inv.sucursal_codigo), ['sku'])
        const catalogo = []
        for (let i = 0; i < fueraDelDoc.length; i += 200) {
          const { data } = await supabase.from('inv_sku_meta').select('sku,producto,tipo_producto,costo_unit').in('sku', fueraDelDoc.slice(i, i + 200).map(f => f.sku))
          catalogo.push(...(data || []))
        }
        agregadas = faltantesDelDocumento(lineasDesdeFoto(fueraDelDoc, maestro, catalogo), inv)
        if (agregadas.length) await insertarLineas(agregadas)
      }
      await registrarFoto({ fecha_corte_stock: corte, foto_bsale_por: cu.nombre, foto_bsale_at: new Date().toISOString(), foto_bsale_skus: conDato, foto_bsale_sucursal: `BSALE en vivo · ${suc.nombre}` }, agregadas)
      setFalloFoto(false)
      const nuevas = await refrescar()
      setMsgFoto(['✅ Foto tomada a las ' + horaCL(corte),
        agregadas.length ? `${agregadas.length === 1 ? 'se agregó' : 'se agregaron'} ${plural(agregadas.length, 'producto con stock que no estaba', 'productos con stock que no estaban')} en el documento` : '',
        sinDato.length ? `${plural(sinDato.length, 'producto sin registro en BSALE conserva su stock', 'productos sin registro en BSALE conservan su stock')}: ${sinDato.slice(0, 3).map(x => x.sku).join(', ')}${sinDato.length > 3 ? '…' : ''}` : '',
      ].filter(Boolean).join(' · ') + '.')
      if (rep) await revisarReporte(rep, nuevas)      // el reporte ya subido se compara de nuevo, sin volver a cargarlo
    } catch (e) {
      setFalloFoto(true)
      setMsgFoto(`❌ ${String(e.message || e).replace(/\.?$/, '.')} Reintenta en un minuto. Si BSALE sigue sin responder, sube el reporte en el paso 2 y úsalo como foto.`)
    } finally { setOcupado('') }
  }

  // ── Paso 2 ──
  const subir = async file => {
    if (!file || ocupado) return
    setOcupado('reporte'); setMsgRep('⏳ Leyendo el reporte...'); setJust({}); setGeneral('')
    try {
      const XLSX = await cargarXlsx()
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellStyles: false })
      const hoja = wb.SheetNames.find(n => /reposi[ct]i?on/i.test(n)) || wb.SheetNames[0]
      const nuevo = leerReporteStockBsale(XLSX.utils.sheet_to_json(wb.Sheets[hoja], { header: 1, defval: null }), codigoSucursal, inv.sucursal_codigo)
      if (nuevo.error) throw new Error(nuevo.error)
      if (!nuevo.conValor) throw new Error('El reporte no trae la columna de valor total del stock. Descárgalo completo desde BSALE y súbelo sin editarlo.')
      if (nuevo.fecha && nuevo.fecha !== hoyCL()) throw new Error(`El reporte es del ${fechaCL(nuevo.fecha)}. Tiene que ser de hoy, descargado junto con la foto.`)
      const r2 = { nombre: file.name, file, ...nuevo }
      setRep(r2)
      if (hayFoto) await revisarReporte(r2, await leerLineas(inv.id))
      else setMsgRep('Reporte leído. Falta la foto del paso 1.')
    } catch (e) { setRep(null); setMsgRep('❌ ' + e.message) }
    finally { setOcupado(''); if (archRef.current) archRef.current.value = '' }
  }

  /** Lleva los costos del reporte a la foto, compara y, si cuadra, deja registrada la cuadratura. */
  const revisarReporte = async (rp, base) => {
    const opciones = { categorias: cats, inactivos, soloDocumento: parcial }
    let vigentes = base
    let c = compararFotoConReporte(vigentes, rp.filas, opciones)
    if (antes && c.fueraDelDoc.length) {
      setMsgRep(`⏳ Agregando ${plural(c.fueraDelDoc.length, 'producto', 'productos')} con stock que no estaban en el documento...`)
      const nuevas = c.fueraDelDoc.map(f => { const costo = f.valor > 0 ? f.valor / f.qty : 0
        return { sku: f.sku, producto: f.producto || f.sku, tipo_producto: f.categoria || '', stock_sistema: f.qty, costo_unitario: costo, precio_costo_ref: costo, tiene_precio_real: costo > 0 } })
      await insertarLineas(nuevas)
      if (toma.impresa) await guardarControl(t => { nuevas.forEach(l => t.agregadas.push({ sku: l.sku, motivo: 'foto', por: cu.nombre, at: new Date().toISOString() })) })
      vigentes = await leerLineas(inv.id)
      c = compararFotoConReporte(vigentes, rp.filas, opciones)
    }
    if (c.costos.length) {
      setMsgRep(`⏳ Valorizando ${plural(c.costos.length, 'línea', 'líneas')} con el costo del reporte...`)
      const rs = await enLotes(c.costos, x => supabase.from('log_inv_detalles').update({ costo_unitario: x.ahora, precio_costo_ref: Math.round(x.ahora), tiene_precio_real: true }).eq('id', x.id))
      const fallidas = rs.filter(x => x?.error).length
      if (fallidas) throw new Error(`${plural(fallidas, 'costo no se pudo guardar', 'costos no se pudieron guardar')}. Sube el reporte de nuevo.`)
      const m = new Map(c.costos.map(x => [x.id, x.ahora]))
      vigentes = vigentes.map(d => (m.has(d.id) ? { ...d, costo_unitario: m.get(d.id), precio_costo_ref: Math.round(m.get(d.id)), tiene_precio_real: true } : d))
      c = compararFotoConReporte(vigentes, rp.filas, opciones)
    }
    setLineas(vigentes)
    if (detalles.length) setDetalles(vigentes)
    const res = resultadoCuadratura(c, rp.fecha, hoyCL())
    if (res === 'cuadra' && cuadraValor(c).ok) { await registrar(rp, c, null); return }
    await guardarControl(t => { t.costos = costosDe(rp, c) })
    setMsgRep('')
  }
  // Líneas con stock que siguen con el costo del maestro: inactivas (no salen en el reporte) o sin costo en BSALE
  const costosDe = (rp, c) => ({ archivo: rp.nombre, fecha: rp.fecha, por: cu.nombre, at: new Date().toISOString(), lineas: c.reporte.skuConStock,
    maestro: [...c.sinCosto, ...c.inactivos].map(d => d.id) })
  const registrar = async (rp, c, excepcion) => {
    const v = cuadraValor(c)
    await guardarControl(t => {
      t.costos = costosDe(rp, c)
      t.control = {
        erp: { skuConStock: c.foto.skuConStock, unidades: c.foto.unidades, valor: c.foto.valor, lineas: c.foto.lineas },
        bsale: c.reporte, cuadra: !excepcion, dif: { sku: c.foto.skuConStock - c.reporte.skuConStock, unidades: c.foto.unidades - c.reporte.unidades, valor: v.dif },
        fuente: 'archivo', archivo: { nombre: rp.nombre, fecha: rp.fecha }, categorias: cats, filas: { usadas: c.filasUsadas, reporte: c.filasReporte },
        ...(c.sinCosto.length ? { sinCosto: { lineas: c.sinCosto.length, valor: c.valorSinCosto } } : {}),
        ...(c.inactivos.length ? { inactivos: c.inactivos.map(d => ({ sku: d.sku, producto: d.producto, stock: d.stock_sistema })) } : {}),
        por: cu.nombre, at: new Date().toISOString(), foto_at: fotoAt.current, ...(excepcion ? { excepcion } : {}),
      }
    })
    // El reporte queda como respaldo del inventario: nadie tiene que volver a subirlo
    let guardado = false
    try { await subirDocumento({ inv, cu, file: rp.file, tipo: 'reporte_stock', nota: cats ? `Reporte completo; el ERP comparó ${cats.join(', ')}` : 'Guardado al cuadrar la foto con BSALE' }); guardado = true } catch { /* no frena la cuadratura */ }
    setMsgRep(guardado ? '✅ El reporte quedó guardado en Documentos del inventario.' : '⚠️ La cuadratura quedó registrada, pero el reporte no se pudo guardar en Documentos. Súbelo ahí antes del cierre.')
  }

  // BSALE no responde: el reporte del día pasa a ser la foto
  const usarReporteComoFoto = async () => {
    if (!rep || ocupado || !permiteRetomar()) return
    setOcupado('reporte')
    try {
      const base = await leerLineas(inv.id)
      const stock = new Map(rep.filas.map(f => [kSku(f.sku), Number(f.qty) || 0]))
      const cambios = base.filter(d => stock.has(kSku(d.sku)) && stock.get(kSku(d.sku)) !== (Number(d.stock_sistema) || 0))
      setMsgRep(`⏳ Actualizando ${plural(cambios.length, 'línea', 'líneas')} con el stock del reporte...`)
      const rs = await enLotes(cambios, d => supabase.from('log_inv_detalles').update({ stock_sistema: stock.get(kSku(d.sku)) }).eq('id', d.id))
      if (rs.some(x => x?.error)) throw new Error('Algunas líneas no se pudieron actualizar. Reintenta.')
      const ahora = new Date().toISOString()
      await registrarFoto({ fecha_corte_stock: ahora, foto_bsale_por: cu.nombre, foto_bsale_at: ahora, foto_bsale_skus: base.filter(d => stock.has(kSku(d.sku))).length, foto_bsale_sucursal: `Reporte de BSALE · ${suc?.nombre || inv.sucursal_codigo}` })
      setFalloFoto(false); setMsgFoto('⚠️ La foto se tomó del reporte, porque BSALE no respondió en vivo.')
      await revisarReporte(rep, await leerLineas(inv.id))
    } catch (e) { setMsgRep('❌ ' + e.message) }
    finally { setOcupado('') }
  }

  // ── Paso 3 ──
  const difs = hayFoto && cmp ? [...cmp.difs.map(d => ({ ...d, tipo: 'Cantidad distinta' })),
    ...cmp.fueraDelDoc.map(f => ({ sku: f.sku, producto: f.producto, categoria: f.categoria, foto: 0, bsale: f.qty, tipo: 'No está en el documento' }))] : []
  const explicacion = d => (just[d.sku] || '').trim() || general.trim()
  const difsExplicadas = difs.length > 0 && difs.every(d => explicacion(d).length >= 5)
  const bajarDifs = () => descargarExcel(`Diferencias_foto_${inv.id}.xlsx`, [{ nombre: 'No cuadran', anchos: [18, 46, 24, 10, 10, 12, 24],
    filas: [['SKU', 'Producto', 'Categoría', 'Foto', 'BSALE', 'Diferencia', 'Tipo'], ...difs.map(d => [d.sku, d.producto, d.categoria || '', d.foto, d.bsale, d.foto - d.bsale, d.tipo])] }])
  const registrarConDiferencias = async () => {
    setOcupado('guardar')
    try {
      await registrar(rep, cmp, { por: cu.nombre, motivo: general.trim() || `${plural(difs.length, 'diferencia explicada', 'diferencias explicadas')}`,
        lineas: difs.map(d => ({ sku: d.sku, producto: d.producto, foto: d.foto, bsale: d.bsale, motivo: explicacion(d) })) })
    } catch (e) { setMsgRep('❌ ' + e.message) }
    finally { setOcupado('') }
  }
  const registrarSinReporte = async () => {
    setOcupado('guardar')
    try {
      await guardarControl(t => { t.control = { erp: { skuConStock: r.skuConStock, unidades: r.unidades, valor: r.valor, lineas: r.lineas }, bsale: null, cuadra: false, fuente: 'sin_reporte', categorias: cats,
        por: cu.nombre, at: new Date().toISOString(), foto_at: fotoAt.current, excepcion: { por: cu.nombre, motivo: sinRep.trim() } } })
      setSinRep(null); setMsgRep('⚠️ Queda registrado que se cuenta sin el reporte de BSALE, con tu motivo.')
    } catch (e) { setMsgRep('❌ ' + e.message) }
    finally { setOcupado('') }
  }

  const ok1 = hayFoto, ok2 = !!ctl && ctl.fuente !== 'sin_reporte', ok3 = fotoLista(inv)
  if (!antes && !abierto) return <ResumenFoto inv={inv} ctl={ctl} onAbrir={() => setAbierto(true)} />

  const Paso = ({ n, ok, titulo, activo, children }) => (
    <div style={{ background: '#fff', borderRadius: 12, padding: 14, minWidth: 0, border: `2px solid ${ok ? C.verde : activo ? C.azul : C.line}` }}>
      <div style={{ display: 'flex', gap: 9, alignItems: 'center', marginBottom: 8 }}>
        <span style={{ width: 28, height: 28, borderRadius: 14, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 800,
          background: ok ? C.verde : activo ? C.azul : C.line, color: ok || activo ? '#fff' : C.slate }}>{ok ? '✓' : n}</span>
        <span style={{ fontSize: 14.5, fontWeight: 800, color: C.navy }}>{titulo}</span>
      </div>
      {children}
    </div>
  )
  const texto = { fontSize: 12.5, color: C.slate, lineHeight: 1.55 }

  return (
    <div style={{ background: FONDO, border: `1.5px solid ${C.azul}45`, borderRadius: 16, padding: 14, marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <span style={{ fontSize: 16, fontWeight: 800, color: C.navy }}>Foto de stock y cuadratura con BSALE</span>
        <span style={texto}>{antes ? 'Con los pasos 1 y 2 en verde se puede empezar a contar.' : 'La foto está congelada desde que partió el conteo.'}</span>
        {!antes && <Boton chico lleno={false} color={C.slate} style={{ marginLeft: 'auto' }} onClick={() => setAbierto(false)}>Cerrar</Boton>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: 12, alignItems: 'start' }}>

        {Paso({ n: 1, ok: ok1, titulo: 'Tomar la foto del stock', activo: !ok1, children: (<>
          {hayFoto ? (
            <div style={{ fontSize: 13, color: C.ink, lineHeight: 1.6, marginBottom: 8 }}>
              <strong>{fHora(inv.fecha_corte_stock)}</strong> · {inv.foto_bsale_por}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, margin: '6px 0' }}>
                {[['SKU con stock', fN(r.skuConStock)], ['Unidades', fN(r.unidades)], ['Valor', fP(r.valor)]].map(([l, v]) => (
                  <div key={l} style={{ background: C.suave, borderRadius: 8, padding: '6px 8px', minWidth: 0 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: C.slate }}>{l}</div>
                    <div style={{ fontSize: 14, fontWeight: 800, color: C.ink, overflowWrap: 'anywhere' }}>{lineas ? v : '…'}</div>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 11.5, color: C.slate }}>
                {toma.costos ? `Costos del reporte de BSALE ${delDia(toma.costos.fecha)}.` : 'Valor provisorio, con los costos del maestro. Se reemplazan al subir el reporte.'}
              </div>
            </div>
          ) : <div style={{ ...texto, marginBottom: 10 }}>Trae de BSALE el stock de este minuto. Hazlo justo antes de contar, con la bodega sin movimientos.</div>}
          {enConteo && esAdmin && (
            <input style={{ ...S.input, width: '100%', marginBottom: 8 }} placeholder="Motivo para volver a tomar la foto (obligatorio)" value={motivoFoto} onChange={e => setMotivoFoto(e.target.value)} />
          )}
          {puedeFoto && !confirma && (
            <Boton grande={!hayFoto} lleno={!hayFoto} dis={!!ocupado} style={{ width: '100%' }} onClick={() => tomarFoto(false)}>
              {ocupado === 'foto' ? '⏳ Tomando la foto...' : hayFoto ? 'Volver a tomar la foto' : '📸 Tomar foto ahora'}
            </Boton>
          )}
          {confirma && (
            <div style={{ background: C.ambar + '12', borderRadius: 8, padding: 10, fontSize: 12.5, color: C.ink, lineHeight: 1.5 }}>
              <strong style={{ color: C.ambar }}>Ya hay conteos digitados.</strong> Con una foto nueva, las diferencias se calculan contra el stock de este minuto.
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <Boton chico color={C.ambar} onClick={() => tomarFoto(true)}>Tomar la foto igual</Boton>
                <Boton chico lleno={false} color={C.slate} onClick={() => setConfirma(false)}>Cancelar</Boton>
              </div>
            </div>
          )}
          <Aviso style={{ marginTop: 8 }}>{msgFoto}</Aviso>
          {inactivosConStock.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 12, color: C.ambar, lineHeight: 1.5 }}>
              <strong>{plural(inactivosConStock.length, 'producto inactivo en BSALE con stock', 'productos inactivos en BSALE con stock')}.</strong> {inactivosConStock.length === 1 ? 'Se cuenta igual, pero no se puede vender ni sale en el reporte. Actívalo o revísalo' : 'Se cuentan igual, pero no se pueden vender ni salen en el reporte. Actívalos o revísalos'}: {inactivosConStock.slice(0, 5).map(d => `${d.producto} (${fN(d.stock_sistema)})`).join(' · ')}{inactivosConStock.length > 5 ? ' …' : ''}
            </div>
          )}
        </>) })}

        {Paso({ n: 2, ok: ok2, titulo: 'Subir el reporte de BSALE', activo: ok1 && !ok2, children: (<>
          <div style={{ ...texto, marginBottom: 10 }}>
            En BSALE: Reportes → Reposición de stock. Sucursal: {suc?.nombre || 'la bodega'} · Attr. Producto: Sin filtro · Solo vendido: No. Súbelo completo, sin borrar categorías{parcial ? ': aquí se comparan solo los productos de este documento' : cats ? `: aquí se comparan solo ${cats.join(', ')}` : ''}.
          </div>
          {puedeFoto && (ok1 || falloFoto) ? (
            <div role="button" tabIndex={0}
              onClick={() => !ocupado && archRef.current?.click()} onKeyDown={e => { if (e.key === 'Enter') archRef.current?.click() }}
              onDragOver={e => { e.preventDefault(); setEncima(true) }} onDragLeave={() => setEncima(false)}
              onDrop={e => { e.preventDefault(); setEncima(false); subir(e.dataTransfer?.files?.[0]) }}
              style={{ border: `2px dashed ${encima ? C.verde : C.azul}`, borderRadius: 12, padding: '18px 12px', textAlign: 'center', cursor: ocupado ? 'wait' : 'pointer', background: encima ? C.verde + '10' : '#F7FAFF' }}>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: C.azul }}>{ocupado === 'reporte' ? '⏳ Revisando...' : ok2 || rep ? 'Subir otro reporte' : 'Subir reporte'}</div>
              <div style={{ fontSize: 12, color: C.slate, marginTop: 3 }}>Toca para elegir el archivo o arrástralo aquí</div>
            </div>
          ) : !ok2 && <div style={{ ...texto, fontWeight: 600 }}>{puedeFoto ? 'Primero toma la foto.' : 'Sin reporte.'}</div>}
          <input ref={archRef} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={e => subir(e.target.files?.[0])} />
          {(rep || ctl?.archivo) && (
            <div style={{ fontSize: 12, color: C.ink, marginTop: 8, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
              {rep ? <><strong>{rep.nombre}</strong> · {delDia(rep.fecha)}{cmp ? ` · ${fN(cmp.filasUsadas)} de ${fN(cmp.filasReporte)} productos corresponden a este documento` : ''}</>
                : <><strong>{ctl.archivo.nombre}</strong> · {delDia(ctl.archivo.fecha)}{ctl.filas ? ` · ${fN(ctl.filas.usadas)} de ${fN(ctl.filas.reporte)} productos corresponden a este documento` : ''}</>}
            </div>
          )}
          <Aviso style={{ marginTop: 8 }}>{msgRep}</Aviso>
          {rep && (falloFoto || !hayFoto) && puedeFoto && (
            <div style={{ marginTop: 8 }}>
              <Boton chico color={C.ambar} dis={!!ocupado} onClick={usarReporteComoFoto}>Usar este reporte como foto</Boton>
              <div style={{ fontSize: 11.5, color: C.slate, marginTop: 4 }}>Solo si BSALE no responde y el reporte se descargó recién.</div>
            </div>
          )}
          {antes && esAdmin && ok1 && !ctl && (sinRep === null
            ? <div style={{ marginTop: 8 }}><Boton chico lleno={false} color={C.slate} onClick={() => setSinRep('')}>Contar sin el reporte (administrador)</Boton></div>
            : (
              <div style={{ marginTop: 8 }}>
                <input style={{ ...S.input, width: '100%' }} placeholder="Por qué se cuenta sin el reporte" value={sinRep} onChange={e => setSinRep(e.target.value)} />
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <Boton chico color={C.ambar} dis={!!ocupado || sinRep.trim().length < 10} onClick={registrarSinReporte}>Registrar</Boton>
                  <Boton chico lleno={false} color={C.slate} onClick={() => setSinRep(null)}>Cancelar</Boton>
                </div>
              </div>
            ))}
        </>) })}

        {Paso({ n: 3, ok: ok3, titulo: 'Resultado', activo: !!resultado && !ok3, children: (<>
          {ctl && (
            <div style={{ borderRadius: 10, padding: 12, background: (ctl.cuadra ? C.verde : C.ambar) + '14', color: ctl.cuadra ? C.verde : C.ambar }}>
              <div style={{ fontSize: 17, fontWeight: 800 }}>{ctl.cuadra ? '✓ Cuadra con BSALE' : ctl.fuente === 'sin_reporte' ? 'Se cuenta sin el reporte' : 'Con diferencia explicada'}</div>
              <div style={{ fontSize: 12.5, color: C.ink, marginTop: 4, lineHeight: 1.6 }}>
                {ctl.bsale && <>BSALE: {fN(ctl.bsale.skuConStock)} SKU · {fN(ctl.bsale.unidades)} unidades · {fP(ctl.bsale.valor)}.{' '}</>}
                {ctl.bsale && ctl.dif && Math.abs(ctl.dif.valor || 0) > 1 && <>Diferencia de valor {fPs(ctl.dif.valor)}. </>}
                {ctl.sinCosto && <>{plural(ctl.sinCosto.lineas, 'producto no tiene', 'productos no tienen')} costo en BSALE: van con el costo del maestro ({fP(ctl.sinCosto.valor)}). </>}
                {ctl.excepcion && <>Motivo de {ctl.excepcion.por}: {ctl.excepcion.motivo}. </>}
                <span style={{ color: C.slate }}>Lo registró {ctl.por} el {fHora(ctl.at)}.</span>
              </div>
            </div>
          )}
          {!ctl && !resultado && <div style={texto}>Aquí aparece si la foto cuadra con el reporte o, si no, la lista de lo que hay que revisar.</div>}
          {!ctl && resultado === 'cuadra' && cmp && !cuadraValor(cmp).ok && (
            <div style={{ fontSize: 12.5, color: C.rojo, lineHeight: 1.55 }}>
              <strong>Las cantidades cuadran, pero el valor no:</strong> foto {fP(cmp.foto.valor)}, BSALE {fP(cmp.reporte.valor)} ({fPs(cuadraValor(cmp).dif)}). Sube el reporte otra vez; si sigue, avisa al administrador.
            </div>
          )}
          {!ctl && resultado === 'cantidades' && (
            <>
              <div style={{ fontSize: 14, fontWeight: 800, color: C.rojo }}>No cuadra: {plural(difs.length, 'producto', 'productos')}</div>
              <div style={{ ...texto, margin: '4px 0 8px' }}>Suele ser una venta o un traspaso entre la foto y el reporte. Vuelve a tomar la foto, descarga el reporte de nuevo y súbelo.</div>
              <div style={{ maxHeight: 220, overflow: 'auto', border: `1px solid ${C.line}`, borderRadius: 8 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr><th style={S.th}>Producto</th><th style={{ ...S.th, textAlign: 'right' }}>Foto</th><th style={{ ...S.th, textAlign: 'right' }}>BSALE</th></tr></thead>
                  <tbody>{difs.map(d => (
                    <tr key={d.sku}><td style={S.td}>{d.producto || d.sku}<div style={{ fontSize: 10.5, color: C.slate }}>{d.sku}{d.tipo !== 'Cantidad distinta' ? ` · ${d.tipo}` : ''}</div>
                      {antes && esAdmin && difs.length <= 40 && <input style={{ ...S.input, width: '100%', fontSize: 12, padding: '4px 8px', marginTop: 4 }} placeholder="Explicación de esta línea (opcional)" value={just[d.sku] || ''} onChange={e => setJust(p => ({ ...p, [d.sku]: e.target.value }))} />}</td>
                      <td style={{ ...S.td, textAlign: 'right' }}>{fN(d.foto)}</td><td style={{ ...S.td, textAlign: 'right' }}>{fN(d.bsale)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <Boton chico lleno={false} onClick={bajarDifs}>Descargar la lista</Boton>
              </div>
              {antes && (esAdmin ? (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${C.line}` }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.ambar, marginBottom: 4 }}>Contar con la diferencia (administrador)</div>
                  <input style={{ ...S.input, width: '100%' }} placeholder="Explicación para todas (por ejemplo, guía en curso)" value={general} onChange={e => setGeneral(e.target.value)} />
                  <Boton chico color={C.ambar} style={{ marginTop: 6 }} dis={!!ocupado || !difsExplicadas} onClick={registrarConDiferencias}>Registrar con diferencia explicada</Boton>
                </div>
              ) : <div style={{ ...texto, marginTop: 8 }}>Si la diferencia sigue, un administrador puede registrarla con su explicación.</div>)}
            </>
          )}
        </>) })}
      </div>
    </div>
  )
}
