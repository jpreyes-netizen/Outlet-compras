// ═════════════════════════════════════════════════════════════════════
// InvPlanillas.jsx — Conteo por planilla: digitar, imprimir, cuadrar y conciliar
// por categoría. Outlet de Puertas · Módulo Logística
//
// Requerimientos de Christian Reyes (Dir. de Operaciones) del 14-12-2026 para
// el general del CD del 16-12, que se cuenta con planillas en papel. A cada
// pareja se le asigna una categoría, así que la categoría es la unidad de
// trabajo en todo el flujo:
//   · InvDigitacion        (R1, R2, R3) digitar por planilla: A y B o solo la
//                          cantidad final, con avance, buscador, líneas sin
//                          contar, conteo único y productos encontrados.
//   · InvImprimirPlanillas (R3) inventario completo o por categoría.
//   · InvFotoControl       (R4) totales de control de la foto contra BSALE.
//   · InvResumenCategorias (R3, R6) conciliación por categoría, hoja de
//                          reconteo y ajuste para BSALE.
// Las reglas están en invPlanillas.js; el PDF en invPlanillaPdf.js.
// Estado de las planillas: log_inv_cabeceras.toma (jsonb).
// ═════════════════════════════════════════════════════════════════════

import React, { useState, useEffect, useMemo, useRef } from 'react'
import { supabase } from '../supabase'
import { LOGO_B64 } from './logo_b64.js'
import { enLotes } from './invTomaNativa.js'
import {
  FORMA_AB, FORMA_FINAL, leerToma, armarPlanillas, avancePlanillas, formaSugerida, ordenarPlanillas,
  resumenCategorias, lineasReconteo, leerCantidad, motivoReconteo,
  CAUSAS_EXCEPCION, resumenExcepciones, faltanteAlConfirmar, lineasSinFinal,
} from './invPlanillas.js'
import { armarPlanillaPdf, nombrePlanillaPdf } from './invPlanillaPdf.js'
import { guardarToma, leerLineas, errorToma } from './invDatos.js'
import SelectorPersonas from './InvPersonas.jsx'
import { conEmbalaje, claveSku, desglose } from './invEmbalaje.js'
import { useEmbalaje } from './InvEmbalaje.jsx'
import { libroAjuste } from './invExportar.js'
import { C, S, Boton, plur, fN, fP, fHora, norm, num, descargarExcel, useAngosto, cargarPdf } from './invUi.jsx'

const ESTADO_PL = {
  PENDIENTE:     { l: 'Pendiente',     c: C.gris },
  EN_DIGITACION: { l: 'En digitación', c: C.ambar },
  DIGITADA:      { l: 'Digitada',      c: C.azul },
  REVISADA:      { l: 'Revisada',      c: C.verde },
}
const nombreForma = f => (f === FORMA_FINAL ? 'Cantidad final' : 'Planilla A y B')

/** Genera y descarga el PDF de las planillas entregadas ([{cat, lineas}] ya numeradas). */
export async function descargarPlanillas(inv, planillas, { sucNombre, modo = 'conteo', completo = false, embalaje = null } = {}) {
  const lib = await cargarPdf()
  const { doc, hojas } = armarPlanillaPdf(lib, inv, conEmbalaje(planillas, embalaje), { sucNombre, modo, logo: LOGO_B64, fechaInventario: inv.fecha_planificada })
  doc.save(nombrePlanillaPdf(inv, planillas, { modo, completo }))
  return hojas.length
}

// ═════════════════════════════════════════════════════════════════════
// Digitación por planilla
// ═════════════════════════════════════════════════════════════════════
export default function InvDigitacion({ inv, detalles, setDetalles, cu, onToma, onRecargar, trabajadores = [] }) {
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const planillas = useMemo(() => armarPlanillas(detalles, toma), [detalles, toma])
  const avance = useMemo(() => avancePlanillas(planillas), [planillas])
  const [catSel, setCatSel] = useState(null)
  const [col, setCol] = useState('A')            // planilla que se está digitando en A/B
  const [borr, setBorr] = useState({})           // id → texto en edición
  const [estadoFila, setEstadoFila] = useState({}) // id → 'ok' | 'error'
  const [busca, setBusca] = useState('')
  const [filtro, setFiltro] = useState('todas')  // todas | pendientes | frenos
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [conto, setConto] = useState('')         // quién contó la planilla en pantalla
  const [verFrenos, setVerFrenos] = useState(false)
  const [confirma, setConfirma] = useState(null) // clave de la acción que espera segundo clic
  const [enc, setEnc] = useState(null)           // formulario de producto encontrado
  const [exc, setExc] = useState(null)           // formulario de excepción: {cat, lineas, causa, detalle, titulo}
  const [verDif, setVerDif] = useState(false)    // diferencias de la planilla terminada (jefe de bodega o director)
  const [activa, setActiva] = useState(null)     // línea que se está digitando: se resalta (D6)
  const chico = useAngosto()
  const { mapa: embalaje } = useEmbalaje()
  const refs = useRef({})
  const foco = useRef(null)

  const pl = planillas.find(p => p.cat === catSel) || null
  const esFinal = pl?.forma === FORMA_FINAL
  const colReal = esFinal ? 'A' : col
  const campo = colReal === 'B' ? 'contador2' : 'contador1'
  const claveMeta = esFinal ? 'f' : colReal === 'B' ? 'b' : 'a'
  const claveConto = esFinal ? 'pareja' : colReal === 'B' ? 'cb' : 'ca'
  const terminada = !!pl?.meta?.[claveMeta]
  const titulo = esFinal ? 'CANTIDAD FINAL' : `PLANILLA ${colReal}`

  useEffect(() => { setConto(pl?.meta?.[claveConto] || ''); setBorr({}); setEstadoFila({}); setEnc(null); setVerDif(false); setActiva(null) }, [catSel, claveConto])
  useEffect(() => {
    if (foco.current && refs.current[foco.current]) { refs.current[foco.current].focus(); refs.current[foco.current].select?.(); foco.current = null }
  })

  const aplicarToma = async mutar => {
    setOcupado(true)
    try { const t = await guardarToma(inv.id, mutar); onToma(t); return t }
    catch (e) { setMsg('❌ ' + e.message); return null }
    finally { setOcupado(false) }
  }

  // ── Cantidades ──
  const guardarValor = async (d, texto) => {
    const v = leerCantidad(texto)
    if (v !== null && (!Number.isFinite(v) || v < 0)) { setEstadoFila(p => ({ ...p, [d.id]: 'error' })); return }
    if (num(d[`${campo}_cantidad`]) === v && !d.reconteo_completado) { setBorr(p => { const n = { ...p }; delete n[d.id]; return n }); return }
    const ts = new Date().toISOString()
    const cambios = {
      [`${campo}_cantidad`]: v,
      [`${campo}_nombre`]: v === null ? null : conto.trim(),
      [`${campo}_at`]: v === null ? null : ts,
      fecha_ultimo_conteo: ts,
      // Si la línea estaba confirmada en 0, digitar una cantidad deja sin efecto esa confirmación
      ...(d.reconteo_completado ? { stock_fisico: null, reconteo_completado: false, reconteo_cantidad: null, reconteo_by: null, reconteo_at: null } : {}),
    }
    const { error } = await supabase.from('log_inv_detalles').update(cambios).eq('id', d.id)
    if (error) { setEstadoFila(p => ({ ...p, [d.id]: 'error' })); setMsg(`❌ Línea ${d.n}: ${error.message}`); return }
    setDetalles(prev => prev.map(x => (x.id === d.id ? { ...x, ...cambios } : x)))
    setBorr(p => { const n = { ...p }; delete n[d.id]; return n })
    setEstadoFila(p => ({ ...p, [d.id]: 'ok' }))
  }
  const alTeclear = (e, i) => {
    if (!pl) return
    const mover = k => { const sig = pl.lineas[i + k]; if (sig && refs.current[sig.id]) { e.preventDefault(); refs.current[sig.id].focus(); refs.current[sig.id].select?.() } }
    if (e.key === 'Enter' || e.key === 'ArrowDown') mover(1)
    else if (e.key === 'ArrowUp') mover(-1)
  }

  // ── Planilla ──
  const tieneDatos = p => p.conA > 0 || p.conB > 0 || p.meta.a || p.meta.b || p.meta.f
  const cambiarForma = async forma => {
    if (!pl || pl.forma === forma) return
    if (tieneDatos(pl)) { setMsg('⚠️ La forma de registro se elige antes de empezar a digitar la planilla.'); return }
    await aplicarToma(t => { t.planillas[pl.cat] = { ...(t.planillas[pl.cat] || {}), forma } })
  }
  const cambiarFormaDocumento = async forma => {
    if (toma.forma === forma) return
    // Las planillas que ya tienen datos conservan la forma con que se empezaron
    const fijas = planillas.filter(tieneDatos).map(p => [p.cat, p.forma])
    await aplicarToma(t => { fijas.forEach(([cat, f]) => { t.planillas[cat] = { ...(t.planillas[cat] || {}), forma: f } }); t.forma = forma })
  }
  const aplicarSugeridas = async () => {
    const libres = planillas.filter(p => !tieneDatos(p)).map(p => [p.cat, formaSugerida(p)])
    const t = await aplicarToma(tt => { libres.forEach(([cat, f]) => { tt.planillas[cat] = { ...(tt.planillas[cat] || {}), forma: f } }) })
    if (t) setMsg(`✅ Forma sugerida aplicada a ${plur(libres.length, 'planilla', 'planillas')} sin digitar: A y B donde hay productos clase A, cantidad final en el resto.`)
  }
  // Quién contó: se elige de la lista de trabajadores. Queda en la planilla y en las líneas
  // ya digitadas: con eso se sabe si quien cierra también contó (C6).
  const elegirConto = async nombres => {
    if (!pl) return
    setConto(nombres)
    await aplicarToma(t => { t.planillas[pl.cat] = { ...(t.planillas[pl.cat] || {}), [claveConto]: nombres } })
    const ids = pl.lineas.filter(d => num(d[`${campo}_cantidad`]) !== null && d[`${campo}_nombre`] !== nombres).map(d => d.id)
    if (!ids.length || !nombres) return
    for (let i = 0; i < ids.length; i += 200) await supabase.from('log_inv_detalles').update({ [`${campo}_nombre`]: nombres }).in('id', ids.slice(i, i + 200))
    const set = new Set(ids)
    setDetalles(prev => prev.map(d => (set.has(d.id) ? { ...d, [`${campo}_nombre`]: nombres } : d)))
  }
  const terminar = async () => {
    if (!pl) return
    // Lo que quedó escrito sin salir de la casilla se guarda antes de terminar
    for (const [id, texto] of Object.entries(borr)) { const d = pl.lineas.find(x => x.id === id); if (d) await guardarValor(d, texto) }
    const ts = new Date().toISOString()
    const t = await aplicarToma(tt => { tt.planillas[pl.cat] = { ...(tt.planillas[pl.cat] || {}), forma: pl.forma, [claveConto]: conto.trim(), [claveMeta]: { por: cu.nombre, at: ts } } })
    if (t) setMsg(`✅ ${titulo} de ${pl.cat} terminada.`)
  }
  const reabrir = async () => {
    if (!pl) return
    await aplicarToma(t => { const m = { ...(t.planillas[pl.cat] || {}) }; delete m[claveMeta]; delete m.rev; t.planillas[pl.cat] = m })
  }

  // ── Frenos para pasar a conciliación ──
  const confirmarEnCero = async lineas => {
    setOcupado(true); setConfirma(null)
    try {
      const ts = new Date().toISOString()
      const cambios = { stock_fisico: 0, reconteo_completado: true, reconteo_cantidad: 0, reconteo_by: cu.nombre, reconteo_at: ts, requiere_reconteo: false, fecha_ultimo_conteo: ts }
      const rs = await enLotes(lineas, d => supabase.from('log_inv_detalles').update(cambios).eq('id', d.id))
      const fallidas = rs.filter(r => r?.error).length
      if (fallidas) throw new Error(`${plur(fallidas, 'línea no se pudo', 'líneas no se pudieron')} confirmar. Reintenta.`)
      const ids = new Set(lineas.map(d => d.id))
      setDetalles(prev => prev.map(x => (ids.has(x.id) ? { ...x, ...cambios } : x)))
      setMsg(`✅ ${plur(lineas.length, 'línea confirmada', 'líneas confirmadas')} en 0 por ${cu.nombre}: ${lineas.length === 1 ? 'queda como faltante' : 'quedan como faltantes'}.`)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const aceptarUnico = async p => {
    setConfirma(null)
    const ts = new Date().toISOString()
    const t = await aplicarToma(tt => { tt.planillas[p.cat] = { ...(tt.planillas[p.cat] || {}), unico: { por: cu.nombre, at: ts, lineas: p.unicos.length } } })
    if (t) setMsg(`✅ ${p.cat}: ${plur(p.unicos.length, 'línea aceptada', 'líneas aceptadas')} con un solo conteo por ${cu.nombre}.`)
  }
  // Excepción: producto o categoría que no se alcanzó a inventariar. No queda en
  // 0 ni se ajusta: se informa aparte y la valida el Director antes de cerrar.
  const registrarExcepcion = async () => {
    if (!exc) return
    if (!exc.causa) { setMsg('⚠️ Elige la causa de la excepción.'); return }
    if (exc.causa === 'Otra' && (exc.detalle || '').trim().length < 5) { setMsg('⚠️ Con la causa "Otra" hay que escribir el detalle.'); return }
    const ts = new Date().toISOString()
    const ids = exc.lineas.map(d => d.id)
    const t = await aplicarToma(tt => {
      ids.forEach(id => { tt.excepciones[id] = { causa: exc.causa, detalle: (exc.detalle || '').trim(), por: cu.nombre, at: ts } })
      delete tt.excepcionesVal   // excepciones nuevas: el Director valida de nuevo
    })
    if (t) { setMsg(`✅ ${plur(ids.length, 'producto', 'productos')} de ${exc.cat} sin inventariar (${exc.causa}), informado por ${cu.nombre}. No se ajusta ni entra en la exactitud.`); setExc(null) }
  }
  const quitarExcepcion = async lineas => {
    const ids = lineas.map(d => d.id)
    await aplicarToma(tt => { ids.forEach(id => { delete tt.excepciones[id] }) })
  }
  // Reconteo de una categoría terminada, sin esperar al resto del inventario
  const mandarAReconteo = async p => {
    const ls = p.resueltas.filter(x => x.r.requiere_reconteo && !x.d.requiere_reconteo && !x.d.reconteo_completado).map(x => x.d)
    if (!ls.length) { setMsg(`${p.cat}: no hay líneas nuevas para mandar a reconteo.`); return }
    setOcupado(true)
    try {
      const cambios = { requiere_reconteo: true, reconteo_solicitado_por: cu.nombre, reconteo_solicitado_at: new Date().toISOString() }
      const rs = await enLotes(ls, d => supabase.from('log_inv_detalles').update(cambios).eq('id', d.id))
      if (rs.some(r => r?.error)) throw new Error('Algunas líneas no se pudieron marcar. Reintenta.')
      const ids = new Set(ls.map(d => d.id))
      setDetalles(prev => prev.map(x => (ids.has(x.id) ? { ...x, ...cambios } : x)))
      setMsg(`✅ ${p.cat}: ${plur(ls.length, 'línea', 'líneas')} en reconteo. Se ingresa en la etapa Reconteo; el documento sigue en Conteo.`)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const imprimirReconteo = async p => {
    const ls = p.resueltas.filter(x => (x.r.requiere_reconteo || x.r.bloquea) && !x.d.reconteo_completado).map(x => x.d)
    if (!ls.length) { setMsg(`${p.cat}: no tiene líneas para recontar.`); return }
    setOcupado(true)
    try { await descargarPlanillas(inv, [{ cat: p.cat, lineas: ls }], { sucNombre: inv.sucursal_nombre || inv.sucursal_codigo, modo: 'reconteo' }); setMsg(`✅ Hoja de reconteo de ${p.cat}: ${plur(ls.length, 'línea', 'líneas')}.`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }

  const irALinea = (cat, id, columna) => { setCatSel(cat); if (columna) setCol(columna); setBusca(''); foco.current = id }

  // ── Producto encontrado ──
  const buscarEncontrado = async q => {
    const txt = q.trim()
    setEnc(p => ({ ...p, q, res: null, sel: null }))
    if (txt.length < 3) return
    const n = norm(txt)
    const enDoc = planillas.flatMap(p => p.lineas.map(d => ({ ...d, cat: p.cat })))
      .filter(d => norm(d.producto).includes(n) || norm(d.sku).includes(n)).slice(0, 8)
    const seguro = txt.replace(/[%,()*]/g, ' ').trim()
    const { data } = await supabase.from('log_productos').select('sku,producto,tipo_producto,stock_actual,precio_costo')
      .eq('sucursal_codigo', inv.sucursal_codigo).eq('activo', true)
      .or(`producto.ilike.%${seguro}%,sku.ilike.%${seguro}%`).limit(25)
    const skusDoc = new Set(detalles.map(d => String(d.sku || '').trim().toUpperCase()))
    const fuera = (data || []).filter(p => !skusDoc.has(String(p.sku || '').trim().toUpperCase())).slice(0, 12)
    setEnc(p => (p && p.q === q ? { ...p, res: { enDoc, fuera } } : p))
  }
  const agregarEncontrado = async () => {
    if (!pl || !enc) return
    const cant = leerCantidad(enc.cant)
    if (!Number.isFinite(cant) || cant <= 0) { setMsg('⚠️ Indica la cantidad encontrada.'); return }
    const prod = enc.sel
    const nombreManual = (enc.manual || '').trim()
    if (!prod && nombreManual.length < 4) { setMsg('⚠️ Elige el producto de la lista o escribe su nombre completo.'); return }
    setOcupado(true)
    try {
      const ts = new Date().toISOString()
      const costo = Math.round(Number(prod?.precio_costo) || 0)
      const fila = {
        inventario_id: inv.id,
        sku: prod?.sku || `ENCONTRADO-${Date.now().toString(36).toUpperCase()}`,
        producto: prod?.producto || nombreManual,
        tipo_producto: prod ? (prod.tipo_producto || '') : (pl.lineas[0]?.tipo_producto || pl.cat),
        cat_abcd: 'D', metodo_conteo: 'UNICO_SIN_VERIF', requiere_verificacion_b: false, hallazgo_inesperado: true,
        stock_sistema: Number(prod?.stock_actual) || 0,
        costo_unitario: costo, precio_costo_ref: costo, tiene_precio_real: costo > 0,
        stock_fisico: null,
        [`${campo}_cantidad`]: cant, [`${campo}_nombre`]: conto.trim(), [`${campo}_at`]: ts,
        obs_contador: 'Producto encontrado: no estaba en la planilla', obs_contador_nombre: cu.nombre, obs_contador_at: ts,
        fecha_ultimo_conteo: ts,
      }
      const { data, error } = await supabase.from('log_inv_detalles').insert(fila).select().single()
      if (error) throw error
      const t = await guardarToma(inv.id, tt => { tt.agregadas.push({ sku: fila.sku, motivo: 'encontrado', por: cu.nombre, at: ts }) })
      onToma(t)
      setDetalles(prev => [...prev, data || fila])
      setEnc(null)
      setMsg(`✅ Producto encontrado agregado: ${fila.producto} (${fN(cant)}). Queda al final de su planilla y entra en la conciliación.`)
    } catch (e) { setMsg('❌ ' + errorToma(e)) }
    finally { setOcupado(false) }
  }

  // ── Listas ──
  const resultados = useMemo(() => {
    const n = norm(busca.trim())
    if (n.length < 2) return null
    return planillas.flatMap(p => p.lineas.filter(d => norm(d.producto).includes(n) || norm(d.sku).includes(n)).map(d => ({ ...d, cat: p.cat }))).slice(0, 40)
  }, [busca, planillas])
  const visibles = planillas.filter(p => filtro === 'todas' ? true
    : filtro === 'pendientes' ? (p.estado === 'PENDIENTE' || p.estado === 'EN_DIGITACION')
    : (p.sinContar.length > 0 || p.unicos.length > 0))
  const hayFrenos = avance.sinContar > 0 || avance.unicos > 0
  const pct = avance.total ? Math.round(avance.digitadas / avance.total * 100) : 0

  return (
    <div>
      {/* Avance general */}
      <div style={{ ...S.card, padding: '12px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: C.navy }}>
            {avance.digitadas} de {avance.total} planillas digitadas
          </div>
          <div style={{ flex: 1, minWidth: 160, height: 8, background: '#E5E7EB', borderRadius: 4, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${pct}%`, background: pct === 100 ? C.verde : C.azul }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: C.slate, flexWrap: 'wrap' }}>
            Registro por defecto:
            {[FORMA_AB, FORMA_FINAL].map(f => (
              <Boton key={f} chico lleno={toma.forma === f} color={C.navy} dis={ocupado} onClick={() => cambiarFormaDocumento(f)}>{nombreForma(f)}</Boton>
            ))}
            <Boton chico lleno={false} color={C.morado} dis={ocupado} onClick={aplicarSugeridas}
              title="A y B en las planillas con productos clase A; cantidad final en el resto. Solo cambia las planillas sin digitar.">Usar sugeridas</Boton>
            {onRecargar && <Boton chico lleno={false} color={C.gris} dis={ocupado} onClick={onRecargar}
              title="Trae lo que digitaron otras personas en este documento">↻ Actualizar</Boton>}
          </div>
        </div>
        {hayFrenos && (
          <div style={{ marginTop: 10, padding: '9px 12px', borderRadius: 8, background: C.ambar + '12', border: `1.5px solid ${C.ambar}40` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: C.ambar, flex: 1 }}>
                Para pasar a conciliación falta resolver:
                {avance.sinContar > 0 && ` ${plur(avance.sinContar, 'línea', 'líneas')} sin contar con stock en la foto`}
                {avance.sinContar > 0 && avance.unicos > 0 && ' ·'}
                {avance.unicos > 0 && ` ${plur(avance.unicos, 'línea', 'líneas')} con un solo conteo en planillas A y B`}
              </div>
              <Boton chico lleno={false} color={C.ambar} onClick={() => setVerFrenos(v => !v)}>{verFrenos ? 'Ocultar' : 'Ver y resolver'}</Boton>
            </div>
            {verFrenos && planillas.filter(p => p.sinContar.length || p.unicos.length).map(p => (
              <div key={p.cat} style={{ marginTop: 10, paddingTop: 8, borderTop: `1px solid ${C.ambar}30` }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: C.ink, marginBottom: 4 }}>{p.cat}</div>
                {p.unicos.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6, fontSize: 12, color: C.ink }}>
                    <span>{plur(p.unicos.length, 'línea', 'líneas')} con un solo conteo (falta la planilla {p.conA >= p.conB ? 'B' : 'A'}).</span>
                    <Boton chico lleno={false} onClick={() => irALinea(p.cat, p.unicos[0].id, p.conA >= p.conB ? 'B' : 'A')}>Digitar la que falta</Boton>
                    <Boton chico color={C.ambar} lleno={confirma === 'u:' + p.cat} dis={ocupado}
                      onClick={() => (confirma === 'u:' + p.cat ? aceptarUnico(p) : setConfirma('u:' + p.cat))}>
                      {confirma === 'u:' + p.cat ? `Confirmar: acepto con mi nombre (${cu.nombre})` : 'Aceptar el conteo único'}
                    </Boton>
                  </div>
                )}
                {p.sinContar.length > 0 && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4, fontSize: 12, color: C.ink }}>
                      <span>{plur(p.sinContar.length, 'línea', 'líneas')} sin contar con stock en la foto:</span>
                      <Boton chico color={C.rojo} lleno={confirma === 'c:' + p.cat} dis={ocupado}
                        onClick={() => (confirma === 'c:' + p.cat ? confirmarEnCero(p.sinContar) : setConfirma('c:' + p.cat))}>
                        {confirma === 'c:' + p.cat
                          ? (() => { const f = faltanteAlConfirmar(p.sinContar); return `Confirmar con mi nombre (${cu.nombre}): ${fN(f.unidades)} unidades y ${fP(f.valor)} quedan como faltante` })()
                          : 'Confirmar todas en 0'}
                      </Boton>
                      <Boton chico lleno={false} color={C.morado} dis={ocupado}
                        onClick={() => setExc({ cat: p.cat, lineas: p.sinContar, causa: '', detalle: '', titulo: `las ${p.sinContar.length} líneas sin contar` })}>
                        No se inventariaron (excepción)
                      </Boton>
                      <Boton chico lleno={false} color={C.morado} dis={ocupado}
                        title="Toda línea de la categoría que no tiene cantidad, también las sin stock en la foto"
                        onClick={() => { const ls = p.lineas.filter(d => d.contador1_cantidad == null && d.contador2_cantidad == null && !d.reconteo_completado && !toma.excepciones[d.id])
                          setExc({ cat: p.cat, lineas: ls, causa: '', detalle: '', titulo: `la categoría completa (${ls.length} líneas sin cantidad)` }) }}>
                        Categoría completa como excepción
                      </Boton>
                    </div>
                    {confirma === 'c:' + p.cat && (() => { const f = faltanteAlConfirmar(p.sinContar); return (
                      <div style={{ fontSize: 12, color: C.rojo, fontWeight: 600, marginBottom: 6 }}>
                        Confirmar en 0 significa que se buscaron y no están: {fN(f.lineas)} productos, {fN(f.unidades)} unidades y {fP(f.valor)} quedan como faltante y se ajustan en BSALE.
                        Si no se alcanzaron a contar, usa "No se inventariaron (excepción)".
                      </div>) })()}
                    {p.sinContar.slice(0, 60).map(d => (
                      <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 12 }}>
                        <span style={{ width: 34, fontWeight: 700, color: C.slate }}>N° {d.n}</span>
                        <span style={{ flex: 1 }}>{d.producto}</span>
                        <Boton chico lleno={false} onClick={() => irALinea(p.cat, d.id)}>Ir a digitar</Boton>
                        <Boton chico lleno={false} color={C.rojo} dis={ocupado} onClick={() => confirmarEnCero([d])}>Confirmar en 0</Boton>
                        <Boton chico lleno={false} color={C.morado} dis={ocupado} onClick={() => setExc({ cat: p.cat, lineas: [d], causa: '', detalle: '', titulo: d.producto })}>Excepción</Boton>
                      </div>
                    ))}
                    {p.sinContar.length > 60 && <div style={{ fontSize: 11, color: C.slate }}>… y {p.sinContar.length - 60} más.</div>}
                  </>
                )}
                {exc && exc.cat === p.cat && (
                  <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: C.morado + '0D', border: `1.5px solid ${C.morado}40` }}>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: C.morado, marginBottom: 6 }}>No inventariado — excepción: {exc.titulo}</div>
                    <div style={{ fontSize: 11.5, color: C.slate, marginBottom: 8, lineHeight: 1.5 }}>
                      No queda en 0 ni se ajusta: el stock del sistema se mantiene y no entra en la exactitud ni en la pérdida. No frena el cierre; el Director la revisa después.
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <select style={{ ...S.input, minWidth: 220 }} value={exc.causa} onChange={e => setExc(x => ({ ...x, causa: e.target.value }))}>
                        <option value="">Causa (obligatoria)...</option>
                        {CAUSAS_EXCEPCION.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                      <input style={{ ...S.input, flex: 1, minWidth: 200 }} placeholder={exc.causa === 'Otra' ? 'Detalle (obligatorio)' : 'Detalle (opcional)'}
                        value={exc.detalle} onChange={e => setExc(x => ({ ...x, detalle: e.target.value }))} />
                      <span style={{ fontSize: 11.5, color: C.slate }}>Informa: {cu.nombre}</span>
                      <Boton chico color={C.morado} dis={ocupado || !exc.lineas.length} onClick={registrarExcepcion}>Registrar excepción ({exc.lineas.length})</Boton>
                      <Boton chico lleno={false} color={C.gris} onClick={() => setExc(null)}>Cancelar</Boton>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {msg && (
          <div style={{ marginTop: 10, padding: '7px 10px', borderRadius: 8, fontSize: 12, fontWeight: 600,
            background: msg.startsWith('✅') ? C.verde + '15' : msg.startsWith('❌') ? C.rojo + '15' : C.ambar + '15',
            color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {/* Planillas. En el celular, al elegir una se oculta la lista */}
        {chico && pl && !busca && <Boton lleno={false} color={C.navy} style={{ width: '100%', padding: 12, textAlign: 'left' }} onClick={() => setCatSel(null)}>← Cambiar de planilla o buscar un producto</Boton>}
        <div style={{ ...S.card, width: chico ? '100%' : 320, boxSizing: 'border-box', flexShrink: 0, padding: 10, display: chico && pl && !busca ? 'none' : 'block' }}>
          <input style={{ ...S.input, width: '100%', boxSizing: 'border-box', marginBottom: 8 }} placeholder="🔍 Buscar producto en todo el documento"
            value={busca} onChange={e => setBusca(e.target.value)} />
          {resultados ? (
            <div>
              <div style={{ fontSize: 11, color: C.slate, marginBottom: 4 }}>{plur(resultados.length, 'resultado', 'resultados')}{resultados.length === 40 ? ' (primeros 40)' : ''}</div>
              {resultados.map(d => (
                <div key={d.id} onClick={() => irALinea(d.cat, d.id)}
                  style={{ padding: '6px 8px', borderRadius: 8, cursor: 'pointer', marginBottom: 3, background: C.suave, fontSize: 12 }}>
                  <div style={{ fontWeight: 600, color: C.ink }}>{d.producto}</div>
                  <div style={{ fontSize: 10.5, color: C.slate }}>{d.cat} · línea {d.n}</div>
                </div>
              ))}
              {resultados.length === 0 && <div style={{ fontSize: 12, color: C.slate, padding: 6 }}>No está en el documento. Si lo encontraron en bodega, agrégalo desde su planilla con "Producto encontrado".</div>}
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                {[['todas', `Todas (${planillas.length})`], ['pendientes', 'Por digitar'], ['frenos', 'Con pendientes']].map(([k, l]) => (
                  <div key={k} onClick={() => setFiltro(k)} style={{ ...S.chip(C.azul, filtro === k), cursor: 'pointer', padding: '4px 9px' }}>{l}</div>
                ))}
              </div>
              <div style={{ maxHeight: 560, overflowY: 'auto' }}>
                {visibles.map(p => {
                  const e = ESTADO_PL[p.estado]
                  return (
                    <div key={p.cat} onClick={() => setCatSel(p.cat)}
                      style={{ padding: '8px 9px', borderRadius: 8, cursor: 'pointer', marginBottom: 4,
                        border: `1.5px solid ${catSel === p.cat ? C.azul : 'transparent'}`, background: catSel === p.cat ? C.azul + '0D' : C.suave }}>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: C.ink }}>{p.cat}</div>
                      <div style={{ display: 'flex', gap: 5, alignItems: 'center', marginTop: 3, flexWrap: 'wrap' }}>
                        <span style={S.chip(e.c)}>{e.l}</span>
                        <span style={S.chip(p.forma === FORMA_FINAL ? C.morado : C.navy)}>{p.forma === FORMA_FINAL ? 'Final' : 'A y B'}</span>
                        <span style={{ fontSize: 10.5, color: C.slate }}>
                          {p.forma === FORMA_FINAL ? `${p.conA}/${p.total}` : `A ${p.conA}/${p.total} · B ${p.conB}/${p.total}`}
                        </span>
                        {(p.sinContar.length > 0 || p.unicos.length > 0) && p.estado !== 'PENDIENTE' && <span style={S.chip(C.ambar)}>⚠ {p.sinContar.length + p.unicos.length}</span>}
                      </div>
                    </div>
                  )
                })}
                {visibles.length === 0 && <div style={{ fontSize: 12, color: C.slate, padding: 8 }}>Sin planillas en este filtro.</div>}
              </div>
            </>
          )}
        </div>

        {/* Planilla en digitación */}
        <div style={{ flex: 1, minWidth: chico ? '100%' : 420, maxWidth: '100%', display: chico && !pl ? 'none' : 'block' }}>
          {!pl ? (
            <div style={{ ...S.card, textAlign: 'center', padding: 40, color: C.slate }}>
              <div style={{ fontSize: 30 }}>📋</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: C.ink, marginTop: 6 }}>Elige la planilla que tienes en la mano</div>
              <div style={{ fontSize: 12, marginTop: 4 }}>Cada planilla es una categoría. Las líneas salen en el mismo orden y con el mismo número que la hoja impresa.</div>
            </div>
          ) : (
            <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
              <div style={{ background: esFinal ? C.morado : colReal === 'B' ? '#7F56D9' : C.azul, color: '#fff', padding: '12px 16px' }}>
                <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.85, letterSpacing: 0.5 }}>ESTÁS DIGITANDO</div>
                <div style={{ fontSize: 24, fontWeight: 800, lineHeight: 1.15 }}>{titulo}</div>
                <div style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>{pl.cat} · {pl.total} líneas</div>
              </div>
              <div style={{ padding: '12px 16px' }}>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 10 }}>
                  <div>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>FORMA DE REGISTRO DE ESTA PLANILLA</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {[FORMA_AB, FORMA_FINAL].map(f => (
                        <Boton key={f} chico lleno={pl.forma === f} color={f === FORMA_FINAL ? C.morado : C.azul} dis={ocupado || (tieneDatos(pl) && pl.forma !== f)}
                          title={tieneDatos(pl) ? 'Se elige antes de empezar a digitar la planilla' : ''} onClick={() => cambiarForma(f)}>{nombreForma(f)}</Boton>
                      ))}
                    </div>
                    <div style={{ fontSize: 10.5, color: C.slate, marginTop: 3 }}>
                      Sugerida: {nombreForma(formaSugerida(pl))}{pl.claseA > 0 ? ` (${plur(pl.claseA, 'producto', 'productos')} clase A)` : ' (sin productos clase A)'}
                    </div>
                  </div>
                  {!esFinal && (
                    <div>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>¿QUÉ PLANILLA TIENES EN LA MANO?</div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {['A', 'B'].map(k => (
                          <Boton key={k} lleno={col === k} color={k === 'B' ? '#7F56D9' : C.azul} onClick={() => setCol(k)}>
                            Planilla {k}{pl.meta[k.toLowerCase()] ? ' ✓' : ''}
                          </Boton>
                        ))}
                      </div>
                    </div>
                  )}
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>{esFinal ? 'PAREJA QUE CONTÓ' : `QUIÉN CONTÓ LA PLANILLA ${colReal}`}</div>
                    <SelectorPersonas valor={conto} onCambio={elegirConto} trabajadores={trabajadores} dis={terminada || ocupado} falta texto={esFinal ? 'Agregar a la pareja' : 'Agregar a quien contó'} />
                    <div style={{ fontSize: 11, color: conto ? C.slate : C.rojo, fontWeight: conto ? 400 : 700, marginTop: 4 }}>{conto ? `Digita: ${cu.nombre}` : 'Primero indica quién contó: aparece en la hoja firmada.'}</div>
                  </div>
                </div>
                <div style={{ fontSize: 11.5, color: C.slate, marginBottom: 8, lineHeight: 1.5 }}>
                  {esFinal
                    ? 'La pareja ya cruzó sus planillas en papel: se digita una sola cantidad por línea. Se compara con la foto y lo que quede fuera de tolerancia va a reconteo.'
                    : 'Se digitan las dos planillas por separado. El sistema compara A contra B por línea y manda a reconteo las que no coinciden.'}
                  {' '}Una línea en blanco es "no se contó"; si no había, escribe 0. Enter baja a la línea siguiente.
                </div>

                <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflow: 'hidden' }}>
                  <table style={{ width: '100%', minWidth: 0, borderCollapse: 'collapse', tableLayout: chico ? 'fixed' : 'auto' }}>
                    <thead><tr>
                      <th style={{ ...S.th, width: chico ? 30 : 44, padding: chico ? '7px 2px' : S.th.padding, textAlign: 'center' }}>N°</th>
                      {!chico && <th style={{ ...S.th, width: 150 }}>SKU</th>}
                      <th style={S.th}>Producto</th>
                      <th style={{ ...S.th, width: chico ? 112 : 150, textAlign: 'center', whiteSpace: 'normal' }}>{titulo}</th>
                    </tr></thead>
                    <tbody>
                      {pl.lineas.map((d, i) => {
                        const enBase = d[`${campo}_cantidad`]
                        const valor = borr[d.id] !== undefined ? borr[d.id] : (enBase ?? '')
                        const est = borr[d.id] !== undefined ? 'edit' : estadoFila[d.id] || (enBase !== null && enBase !== undefined ? 'ok' : '')
                        return (
                          <tr key={d.id} style={{ background: activa === d.id ? '#FFF4D6' : i % 2 ? '#FAFAFA' : '#fff', boxShadow: activa === d.id ? `inset 4px 0 0 ${C.ambar}` : 'none' }}>
                            <td style={{ ...S.td, padding: chico ? '9px 2px' : S.td.padding, textAlign: 'center', fontWeight: 800, color: C.navy }}>{d.n}</td>
                            {!chico && <td style={{ ...S.td, fontWeight: 700, color: activa === d.id ? C.ink : C.slate, fontSize: activa === d.id ? 13.5 : 12 }}>{d.sku}</td>}
                            <td style={{ ...S.td, overflowWrap: 'anywhere' }}>
                              {chico && <div style={{ fontWeight: 800, fontSize: activa === d.id ? 14 : 12, color: activa === d.id ? C.ink : C.slate }}>{d.sku}</div>}
                              <div style={{ fontWeight: activa === d.id ? 700 : 500 }}>{d.producto}</div>
                              {(() => { const e = embalaje.get(claveSku(d.sku)), t = e && desglose(valor === '' ? null : leerCantidad(valor), e)
                                return e ? <div style={{ fontSize: 11, color: t?.sueltas ? C.ambar : C.slate }}>{t ? t.texto : [e.caja && `Caja ${e.caja}`, e.pallet && `Pallet ${e.pallet}`].filter(Boolean).join(' · ')}</div> : null })()}
                              {d.agregada && <span style={{ ...S.chip(C.ambar), marginRight: 6 }}>{d.hallazgo_inesperado ? 'Encontrado' : 'Agregado después'}</span>}
                              {d.reconteo_completado && num(d.stock_fisico) === 0 && <span style={S.chip(C.rojo)}>Confirmada en 0 por {d.reconteo_by || '—'}</span>}
                            </td>
                            <td style={{ ...S.td, padding: chico ? '6px 4px' : S.td.padding, textAlign: 'center', whiteSpace: 'nowrap' }}>
                              <input ref={el => { if (el) refs.current[d.id] = el; else delete refs.current[d.id] }} aria-label={`Cantidad de ${d.producto}, línea ${d.n}`}
                                inputMode="decimal" enterKeyHint="next" value={valor} disabled={terminada || !conto} placeholder="—"
                                onFocus={e => { setActiva(d.id); e.target.select?.() }}
                                onChange={e => setBorr(p => ({ ...p, [d.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                                onBlur={e => { setActiva(a => (a === d.id ? null : a)); if (borr[d.id] !== undefined) guardarValor(d, e.target.value) }}
                                onKeyDown={e => alTeclear(e, i)}
                                style={{ ...S.input, width: 84, height: chico ? 44 : 'auto', textAlign: 'center', fontSize: chico ? 17 : 14, fontWeight: 700,
                                  borderColor: est === 'error' ? C.rojo : est === 'edit' ? C.ambar : est === 'ok' ? C.verde + '90' : C.line,
                                  background: terminada ? C.suave : '#fff' }} />
                              <span style={{ display: 'inline-block', width: 16, fontSize: 12, color: est === 'error' ? C.rojo : C.verde }}>
                                {est === 'ok' ? '✓' : est === 'error' ? '✕' : ''}
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Producto encontrado */}
                {!terminada && (
                  <div style={{ marginTop: 10 }}>
                    {!enc ? (
                      <Boton chico lleno={false} color={C.ambar} onClick={() => setEnc({ q: '', res: null, sel: null, cant: '', manual: '' })}>
                        + Producto encontrado que no está en la planilla
                      </Boton>
                    ) : (
                      <div style={{ padding: 12, borderRadius: 10, background: C.ambar + '0D', border: `1.5px solid ${C.ambar}40` }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: C.ambar, marginBottom: 6 }}>Producto encontrado (anotado en las líneas "+" de la hoja)</div>
                        <input style={{ ...S.input, width: '100%', boxSizing: 'border-box' }} placeholder="Busca por nombre o SKU (mínimo 3 letras)" autoFocus
                          value={enc.q} onChange={e => buscarEncontrado(e.target.value)} />
                        {enc.res && (
                          <div style={{ marginTop: 8 }}>
                            {enc.res.enDoc.map(d => (
                              <div key={d.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', fontSize: 12 }}>
                                <span style={{ flex: 1 }}><strong>{d.producto}</strong> — ya está en {d.cat}, línea {d.n}: anota ahí la cantidad (súmala a lo contado).</span>
                                <Boton chico lleno={false} onClick={() => irALinea(d.cat, d.id)}>Ir</Boton>
                              </div>
                            ))}
                            {enc.res.fuera.map(p => (
                              <div key={p.sku} onClick={() => setEnc(x => ({ ...x, sel: p, manual: '' }))}
                                style={{ padding: '6px 8px', borderRadius: 8, cursor: 'pointer', marginBottom: 3, fontSize: 12,
                                  border: `1.5px solid ${enc.sel?.sku === p.sku ? C.ambar : 'transparent'}`, background: enc.sel?.sku === p.sku ? '#fff' : C.suave }}>
                                <strong>{p.producto}</strong> <span style={{ color: C.slate }}>· {p.tipo_producto || 'sin categoría'} · {p.sku}</span>
                              </div>
                            ))}
                            {enc.res.enDoc.length === 0 && enc.res.fuera.length === 0 && (
                              <div style={{ fontSize: 12, color: C.slate, marginBottom: 6 }}>No está en el maestro de esta bodega. Escribe su nombre completo y quedará como producto sin código:</div>
                            )}
                            {enc.res.fuera.length === 0 && (
                              <input style={{ ...S.input, width: '100%', boxSizing: 'border-box', marginTop: 4 }} placeholder="Nombre completo del producto encontrado"
                                value={enc.manual} onChange={e => setEnc(x => ({ ...x, manual: e.target.value, sel: null }))} />
                            )}
                            {enc.sel && inv.tipo_inventario !== 'GENERAL' && (
                              <div style={{ fontSize: 11.5, color: C.rojo, marginTop: 6, fontWeight: 600 }}>
                                Se agrega al conteo con su stock del sistema: hay que contar todas sus unidades en la bodega, no solo las encontradas aquí.
                              </div>
                            )}
                          </div>
                        )}
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
                          <input style={{ ...S.input, width: 110, textAlign: 'center' }} placeholder="Cantidad" inputMode="decimal"
                            value={enc.cant} onChange={e => setEnc(x => ({ ...x, cant: e.target.value.replace(/[^0-9.,]/g, '') }))} />
                          <Boton chico color={C.ambar} dis={ocupado || (!enc.sel && !(enc.manual || '').trim())} onClick={agregarEncontrado}>Agregar a la {titulo.toLowerCase()}</Boton>
                          <Boton chico lleno={false} color={C.gris} onClick={() => setEnc(null)}>Cancelar</Boton>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Terminar */}
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
                  {terminada ? (
                    <>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: C.verde, flex: 1 }}>
                        ✓ {titulo} terminada por {pl.meta[claveMeta].por} el {fHora(pl.meta[claveMeta].at)}
                      </div>
                      <Boton chico lleno={false} color={C.gris} dis={ocupado} onClick={reabrir}>Reabrir para corregir</Boton>
                    </>
                  ) : (
                    <>
                      <div style={{ fontSize: 12, color: C.slate, flex: 1 }}>
                        {pl.lineas.filter(d => d[`${campo}_cantidad`] !== null && d[`${campo}_cantidad`] !== undefined).length} de {pl.total} líneas con cantidad.
                        Cada cantidad se guarda al salir de la casilla.
                      </div>
                      <Boton color={C.verde} dis={ocupado} onClick={terminar}>Terminar {esFinal ? 'cantidad final' : `planilla ${colReal}`}</Boton>
                    </>
                  )}
                </div>

                {pl.excepciones.length > 0 && (
                  <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 8, background: C.morado + '0D', fontSize: 12, color: C.morado, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>{plur(pl.excepciones.length, 'producto sin inventariar', 'productos sin inventariar')} por excepción</strong>
                    <span style={{ color: C.slate }}>{[...new Set(pl.excepciones.map(d => toma.excepciones[d.id]?.causa))].join(', ')}</span>
                    <Boton chico lleno={false} color={C.gris} dis={ocupado} onClick={() => quitarExcepcion(pl.excepciones)}>Quitar excepción</Boton>
                  </div>
                )}

                {/* Diferencias de la categoría terminada: se concilia y recuenta sin esperar a las demás */}
                {(pl.estado === 'DIGITADA' || pl.estado === 'REVISADA') && (() => {
                  const filas = pl.resueltas
                  const aRec = filas.filter(x => (x.r.requiere_reconteo || x.r.bloquea) && !x.d.reconteo_completado)
                  const nuevas = filas.filter(x => x.r.requiere_reconteo && !x.d.requiere_reconteo && !x.d.reconteo_completado)
                  const conDif = filas.filter(x => x.r.stock_fisico !== null && x.r.stock_fisico !== (Number(x.d.stock_sistema) || 0))
                  const estadoDe = x => x.r.marca === 'excepcion' ? ['Excepción', C.morado]
                    : x.d.reconteo_completado ? [`Recontada: ${fN(x.d.stock_fisico)}${x.d.reconteo_by ? ` · ${x.d.reconteo_by}` : ''}`, C.verde]
                    : x.r.bloquea === 'sin_contar' ? ['Sin contar', C.rojo] : x.r.bloquea === 'unico' ? ['Conteo único', C.ambar]
                    : x.r.marca === 'ab_distinto' ? ['A ≠ B: reconteo', C.ambar] : x.r.marca === 'ab_cero' ? ['0 y 0 con stock: reconteo', C.ambar]
                    : x.r.requiere_reconteo ? ['Fuera de tolerancia: reconteo', C.ambar]
                    : x.r.stock_fisico === (Number(x.d.stock_sistema) || 0) ? ['Cuadra', C.verde] : ['Dentro de tolerancia', C.azul]
                  return (
                    <div style={{ marginTop: 12, borderTop: `1px solid ${C.line}`, paddingTop: 10 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: C.navy, flex: 1 }}>
                          Categoría terminada: {plur(conDif.length, 'línea', 'líneas')} con diferencia contra la foto · {aRec.length} por recontar
                        </div>
                        <Boton chico lleno={verDif} color={C.navy} onClick={() => setVerDif(v => !v)}>{verDif ? 'Ocultar diferencias' : 'Ver diferencias contra la foto'}</Boton>
                        <Boton chico lleno={false} color={C.ambar} dis={ocupado || !aRec.length} onClick={() => imprimirReconteo(pl)}>🖨️ Hoja de reconteo ({aRec.length})</Boton>
                        <Boton chico color={C.ambar} dis={ocupado || !nuevas.length} onClick={() => mandarAReconteo(pl)}
                          title="Las deja en la pestaña Reconteo. El documento sigue En Conteo y con bloqueo.">Mandar a reconteo ({nuevas.length})</Boton>
                      </div>
                      {verDif && (
                        <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflow: 'hidden', marginTop: 8 }}>
                          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead><tr>
                              {['N°', 'Producto', 'Foto', ...(esFinal ? ['Final'] : ['A', 'B']), 'Diferencia', 'Estado'].map((h, i) => (
                                <th key={i} style={{ ...S.th, textAlign: i < 2 || h === 'Estado' ? 'left' : 'right' }}>{h}</th>))}
                            </tr></thead>
                            <tbody>
                              {filas.filter(x => x.r.stock_fisico !== (Number(x.d.stock_sistema) || 0) || x.r.requiere_reconteo || x.r.bloquea || x.r.marca === 'excepcion').map((x, i) => {
                                const [txt, col2] = estadoDe(x)
                                const dif = x.r.stock_fisico === null ? null : x.r.stock_fisico - (Number(x.d.stock_sistema) || 0)
                                return (
                                  <tr key={x.d.id} style={{ background: i % 2 ? '#FAFAFA' : '#fff' }}>
                                    <td style={{ ...S.td, fontWeight: 800, color: C.navy }}>{x.d.n}</td>
                                    <td style={S.td}>{x.d.producto}</td>
                                    <td style={{ ...S.td, textAlign: 'right' }}>{fN(x.d.stock_sistema)}</td>
                                    <td style={{ ...S.td, textAlign: 'right' }}>{x.d.contador1_cantidad ?? '—'}</td>
                                    {!esFinal && <td style={{ ...S.td, textAlign: 'right' }}>{x.d.contador2_cantidad ?? '—'}</td>}
                                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 700, color: dif === null ? C.gris : dif < 0 ? C.rojo : dif > 0 ? C.ambar : C.verde }}>
                                      {dif === null ? '—' : (dif > 0 ? '+' : '') + fN(dif)}</td>
                                    <td style={S.td}><span style={S.chip(col2)}>{txt}</span></td>
                                  </tr>)
                              })}
                            </tbody>
                          </table>
                          <div style={{ padding: '6px 10px', fontSize: 11, color: C.slate }}>Se muestran solo las líneas con diferencia o pendientes; las demás cuadran con la foto.</div>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Imprimir planillas: inventario completo o por categoría
// ═════════════════════════════════════════════════════════════════════
export function InvImprimirPlanillas({ inv, cu, sucs = [], detalles = [], onClose, onToma }) {
  const [lineas, setLineas] = useState(detalles.length ? detalles : null)
  const { mapa: embalaje } = useEmbalaje()
  const [modo, setModo] = useState('completo')     // completo | categorias | agregadas
  const [sel, setSel] = useState(() => new Set())
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  useEffect(() => {
    if (lineas) return
    let vivo = true
    leerLineas(inv.id).then(d => { if (vivo) setLineas(d) }).catch(e => { if (vivo) setMsg('❌ ' + e.message) })
    return () => { vivo = false }
  }, [])
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const planillas = useMemo(() => ordenarPlanillas(lineas || [], toma), [lineas, toma])
  const sucNombre = sucs.find(s => s.codigo === inv.sucursal_codigo)?.nombre || inv.sucursal_codigo
  const despues = useMemo(() => {
    if (!toma.impresa?.at) return []
    const skus = new Set(toma.agregadas.filter(a => a.at > toma.impresa.at).map(a => String(a.sku).trim().toUpperCase()))
    return planillas.map(p => ({ cat: p.cat, lineas: p.lineas.filter(d => skus.has(String(d.sku).trim().toUpperCase())) })).filter(p => p.lineas.length)
  }, [planillas, toma])
  const nDespues = despues.reduce((s, p) => s + p.lineas.length, 0)
  const elegidas = modo === 'completo' ? planillas : modo === 'agregadas' ? despues : planillas.filter(p => sel.has(p.cat))

  const generar = async () => {
    if (!elegidas.length) { setMsg('⚠️ Elige al menos una categoría.'); return }
    setOcupado(true); setMsg('Generando PDF...')
    try {
      const hojas = await descargarPlanillas(inv, elegidas, { sucNombre, completo: modo === 'completo', embalaje })
      if ((modo === 'completo' || (modo === 'categorias' && elegidas.length === planillas.length)) && onToma) {
        try { onToma(await guardarToma(inv.id, t => { t.impresa = { por: cu.nombre, at: new Date().toISOString(), lineas: (lineas || []).length } })) } catch { /* la impresión no depende de este registro */ }
      }
      setMsg(`✅ PDF generado: ${elegidas.length} ${elegidas.length === 1 ? 'categoría' : 'categorías'}, ${hojas} ${hojas === 1 ? 'hoja' : 'hojas'}.`)
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const alternar = cat => setSel(p => { const n = new Set(p); n.has(cat) ? n.delete(cat) : n.add(cat); return n })

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ background: '#fff', borderRadius: 14, width: 'min(640px, 100%)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ background: C.navy, color: '#fff', padding: '14px 18px' }}>
          <div style={{ fontSize: 16, fontWeight: 800 }}>🖨️ Imprimir planillas de conteo</div>
          <div style={{ fontSize: 12, opacity: 0.85 }}>{inv.id} · {sucNombre} · planilla ciega (sin stock del sistema)</div>
        </div>
        <div style={{ padding: 16, overflowY: 'auto' }}>
          {!lineas ? <div style={{ fontSize: 13, color: C.slate }}>⏳ Leyendo las líneas del documento...</div> : (
            <>
              {[['completo', `Inventario completo — ${planillas.length} categorías, ${fN(lineas.length)} líneas`],
                ['categorias', 'Por categoría — una o varias'],
                ...(nDespues ? [['agregadas', `Solo ${nDespues === 1 ? 'la línea agregada' : `las ${nDespues} líneas agregadas`} después de la impresión del ${fHora(toma.impresa.at)}`]] : [])].map(([k, l]) => (
                <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 10px', borderRadius: 8, cursor: 'pointer', marginBottom: 6,
                  border: `1.5px solid ${modo === k ? C.azul : C.line}`, background: modo === k ? C.azul + '0D' : '#fff', fontSize: 13, fontWeight: 600 }}>
                  <input type="radio" checked={modo === k} onChange={() => setModo(k)} /> {l}
                </label>
              ))}
              {modo === 'categorias' && (
                <div style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: 8, marginTop: 4 }}>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
                    <Boton chico lleno={false} onClick={() => setSel(new Set(planillas.map(p => p.cat)))}>Todas</Boton>
                    <Boton chico lleno={false} color={C.gris} onClick={() => setSel(new Set())}>Ninguna</Boton>
                    <span style={{ fontSize: 12, color: C.slate, alignSelf: 'center' }}>{plur(sel.size, 'elegida', 'elegidas')}</span>
                  </div>
                  <div style={{ maxHeight: 260, overflowY: 'auto', columns: 2, columnGap: 12 }}>
                    {planillas.map(p => (
                      <label key={p.cat} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '3px 0', cursor: 'pointer', breakInside: 'avoid' }}>
                        <input type="checkbox" checked={sel.has(p.cat)} onChange={() => alternar(p.cat)} />
                        <span style={{ flex: 1 }}>{p.cat}</span><span style={{ color: C.slate }}>{p.lineas.length}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <div style={{ fontSize: 11.5, color: C.slate, marginTop: 10, lineHeight: 1.5 }}>
                Cada categoría empieza en hoja nueva. Las líneas llevan el mismo orden y número que la pantalla de digitación,
                con casillas para cada pallet o caja, el total y el reconteo. Al final hay 5 líneas "+" para productos encontrados.
                Para planillas A y B, imprime dos copias.
              </div>
            </>
          )}
          {msg && <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600, color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>}
        </div>
        <div style={{ padding: '12px 16px', borderTop: `1px solid ${C.line}`, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Boton lleno={false} color={C.gris} onClick={onClose}>Cerrar</Boton>
          <Boton dis={ocupado || !lineas} onClick={generar}>{ocupado ? 'Generando...' : 'Generar PDF'}</Boton>
        </div>
      </div>
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Conciliación por categoría, hoja de reconteo y ajuste para BSALE (R3, R6)
// ═════════════════════════════════════════════════════════════════════
export function InvResumenCategorias({ inv, detalles = [], cu, sucs = [], puedeOp = false, catSel = null, onCat, onToma }) {
  const [abierto, setAbierto] = useState(true)
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const filas = useMemo(() => resumenCategorias(detalles, toma), [detalles, toma])
  const planillas = useMemo(() => ordenarPlanillas(detalles, toma), [detalles, toma])
  const suc = sucs.find(s => s.codigo === inv.sucursal_codigo)
  const sucNombre = suc?.nombre || inv.sucursal_codigo
  const tot = filas.reduce((a, f) => ({ lineas: a.lineas + f.lineas, contadas: a.contadas + f.contadas, sinContar: a.sinContar + f.sinContar, reconteo: a.reconteo + f.reconteo,
    faltUds: a.faltUds + f.faltUds, faltMonto: a.faltMonto + f.faltMonto, sobUds: a.sobUds + f.sobUds, sobMonto: a.sobMonto + f.sobMonto, neto: a.neto + f.neto }),
    { lineas: 0, contadas: 0, sinContar: 0, reconteo: 0, faltUds: 0, faltMonto: 0, sobUds: 0, sobMonto: 0, neto: 0 })
  const enConciliacion = inv.estado === 'CONCILIACION'

  const hojaReconteo = async cat => {
    const p = planillas.find(x => x.cat === cat)
    const ls = lineasReconteo(p?.lineas || [], toma)
    if (!ls.length) { setMsg(`${cat}: no tiene líneas para recontar.`); return }
    setOcupado(true)
    try { await descargarPlanillas(inv, [{ cat, lineas: ls }], { sucNombre, modo: 'reconteo' }); setMsg(`✅ Hoja de reconteo de ${cat}: ${plur(ls.length, 'línea', 'líneas')}.`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const hojaReconteoTodas = async () => {
    const ps = planillas.map(p => ({ cat: p.cat, lineas: lineasReconteo(p.lineas, toma) })).filter(p => p.lineas.length)
    if (!ps.length) { setMsg('No hay líneas para recontar.'); return }
    setOcupado(true)
    try { await descargarPlanillas(inv, ps, { sucNombre, modo: 'reconteo', completo: true }); setMsg(`✅ Hojas de reconteo: ${plur(ps.length, 'categoría', 'categorías')}.`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const marcarRevisada = async (cat, si) => {
    setOcupado(true)
    try {
      const ts = new Date().toISOString()
      onToma(await guardarToma(inv.id, t => { const m = { ...(t.planillas[cat] || {}) }; if (si) m.rev = { por: cu.nombre, at: ts }; else delete m.rev; t.planillas[cat] = m }))
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const exportar = async () => {
    setOcupado(true)
    try {
      const libro = libroAjuste({ inv, lineas: detalles, sucNombre, usuario: cu?.nombre || '' })
      await descargarExcel(libro.archivo, libro.hojas)
      const t = libro.totales
      setMsg(`✅ Exportado: ${plur(t.sobLineas, 'sobrante', 'sobrantes')} por ${fP(t.sobMonto)} y ${plur(t.falLineas, 'faltante', 'faltantes')} por ${fP(t.falMonto)}`
        + (libro.pendientes ? ` · ${libro.pendientes} con reconteo por digitar quedaron fuera del ajuste` : '')
        + (libro.sinCosto ? ` · ${plur(libro.sinCosto, 'sobrante', 'sobrantes')} sin costo` : ''))
    } catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }

  const num2 = (v, c) => <span style={{ color: v ? c : C.gris, fontWeight: v ? 700 : 400 }}>{v ? fN(v) : '—'}</span>
  return (
    <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: '#FAFBFC', borderBottom: `1px solid ${C.line}`, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: C.navy, cursor: 'pointer', flex: 1 }} onClick={() => setAbierto(v => !v)}>
          {abierto ? '▾' : '▸'} Resumen por categoría · {filas.length} {filas.length === 1 ? 'categoría' : 'categorías'}{enConciliacion ? ` · ${filas.filter(f => f.revisada).length} ${filas.filter(f => f.revisada).length === 1 ? 'revisada' : 'revisadas'}` : ''}
        </div>
        {catSel && <Boton chico lleno={false} color={C.gris} onClick={() => onCat(null)}>✕ Quitar filtro: {catSel}</Boton>}
        {enConciliacion && puedeOp && <Boton chico lleno={false} color={C.ambar} dis={ocupado || tot.reconteo + tot.sinContar === 0} onClick={hojaReconteoTodas}>🖨️ Hojas de reconteo</Boton>}
        {puedeOp && (
          <Boton chico color={C.verde} dis={ocupado || !detalles.length} onClick={exportar}
            title="Excel con el resumen, el inventario completo y las hojas de recepción y consumo para BSALE. Usa la foto guardada y lo digitado.">Exportar ajuste para BSALE</Boton>
        )}
      </div>
      {msg && <div style={{ padding: '7px 14px', fontSize: 12, fontWeight: 600, color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>}
      {abierto && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              {['Categoría', 'Líneas', 'Sin contar', 'Reconteo', 'Faltan (uds)', 'Faltante $', 'Sobran (uds)', 'Sobrante $', 'Neto $', 'Estado', ''].map((h, i) => (
                <th key={i} style={{ ...S.th, textAlign: i === 0 || i >= 9 ? 'left' : 'right' }}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {filas.map((f, i) => (
                <tr key={f.cat} style={{ background: catSel === f.cat ? C.azul + '10' : i % 2 ? '#FAFAFA' : '#fff' }}>
                  <td style={{ ...S.td, fontWeight: 700, cursor: onCat ? 'pointer' : 'default', color: onCat ? C.azul : C.ink }}
                    onClick={onCat ? () => onCat(catSel === f.cat ? null : f.cat) : undefined} title={onCat ? 'Ver el detalle de esta categoría' : ''}>{f.cat}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{fN(f.lineas)}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{num2(f.sinContar, C.gris)}{f.excepcion > 0 && <span style={{ ...S.chip(C.morado), marginLeft: 4 }}>{f.excepcion} exc.</span>}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{num2(f.reconteo, C.ambar)}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{num2(f.faltUds, C.rojo)}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{f.faltMonto ? <span style={{ color: C.rojo, fontWeight: 700 }}>−{fP(f.faltMonto)}</span> : '—'}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{num2(f.sobUds, C.ambar)}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{f.sobMonto ? <span style={{ color: C.ambar, fontWeight: 700 }}>+{fP(f.sobMonto)}</span> : '—'}</td>
                  <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700, color: f.neto < 0 ? C.rojo : f.neto > 0 ? C.ambar : C.gris }}>{f.neto ? (f.neto > 0 ? '+' : '−') + fP(Math.abs(f.neto)) : '—'}</td>
                  <td style={S.td}>
                    {f.revisada ? <span style={S.chip(C.verde)}>Revisada · {toma.planillas[f.cat]?.rev?.por || ''}</span>
                      : f.reconteo + f.sinContar > 0 ? <span style={S.chip(C.ambar)}>Con pendientes</span>
                      : f.conDiferencia > 0 ? <span style={S.chip(C.rojo)}>{f.conDiferencia} con diferencia</span> : <span style={S.chip(C.verde)}>Cuadra</span>}
                  </td>
                  <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                    {enConciliacion && puedeOp && (
                      <>
                        {f.reconteo + f.sinContar > 0 && <Boton chico lleno={false} color={C.ambar} dis={ocupado} onClick={() => hojaReconteo(f.cat)} style={{ marginRight: 4 }}>🖨️ Reconteo</Boton>}
                        <Boton chico lleno={false} color={f.revisada ? C.gris : C.verde} dis={ocupado || (!f.revisada && f.reconteo + f.sinContar > 0)}
                          title={!f.revisada && f.reconteo + f.sinContar > 0 ? 'No se puede marcar revisada con reconteos o líneas pendientes' : ''}
                          onClick={() => marcarRevisada(f.cat, !f.revisada)}>{f.revisada ? 'Quitar revisión' : 'Marcar revisada'}</Boton>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              <tr style={{ background: C.suave }}>
                <td style={{ ...S.td, fontWeight: 800 }}>TOTAL</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 }}>{fN(tot.lineas)}</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 }}>{fN(tot.sinContar)}</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 }}>{fN(tot.reconteo)}</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 }}>{fN(tot.faltUds)}</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800, color: C.rojo }}>−{fP(tot.faltMonto)}</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 }}>{fN(tot.sobUds)}</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800, color: C.ambar }}>+{fP(tot.sobMonto)}</td>
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 }}>{(tot.neto > 0 ? '+' : tot.neto < 0 ? '−' : '') + fP(Math.abs(tot.neto))}</td>
                <td style={S.td} colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Reconteo: un solo lugar y una sola cantidad por línea (ensayo 15-12)
// ═════════════════════════════════════════════════════════════════════
export function InvReconteo({ inv, detalles = [], setDetalles, sucs = [], puedeOp = false, trabajadores = [] }) {
  const toma = useMemo(() => leerToma(inv.toma), [inv.toma])
  const planillas = useMemo(() => ordenarPlanillas(detalles, toma), [detalles, toma])
  const [quien, setQuien] = useState('')         // se elige: el nombre de quien digita no es el de quien recontó
  const [borr, setBorr] = useState({})
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [verHechas, setVerHechas] = useState(false)
  const refs = useRef({})
  // Pendiente: marcada y no recontada. En conciliación, además, toda línea sin cantidad
  // final ni excepción (por ejemplo, una "recontada" que quedó vacía): no puede cerrar.
  const enConciliacion = inv?.estado === 'CONCILIACION' || inv?.estado === 'EN_AUDITORIA'
  const sinFinalIds = new Set(enConciliacion ? lineasSinFinal(planillas.flatMap(p => p.lineas), inv).map(d => d.id) : [])
  const esPend = d => (d.requiere_reconteo && !d.reconteo_completado) || sinFinalIds.has(d.id)
  const pend = planillas.map(p => ({ cat: p.cat, lineas: p.lineas.filter(esPend) })).filter(p => p.lineas.length)
  const hechas = planillas.flatMap(p => p.lineas.filter(d => d.reconteo_completado && !esPend(d)).map(d => ({ ...d, cat: p.cat })))
  const nPend = pend.reduce((s, p) => s + p.lineas.length, 0)
  const orden = pend.flatMap(p => p.lineas)
  const sucNombre = sucs.find(s => s.codigo === inv.sucursal_codigo)?.nombre || inv.sucursal_codigo

  const guardar = async (d, texto) => {
    const v = leerCantidad(texto)
    if (v === null) { setBorr(p => { const n = { ...p }; delete n[d.id]; return n }); return }
    if (!Number.isFinite(v) || v < 0) { setMsg(`⚠️ Línea ${d.n}: cantidad no válida.`); return }
    if (!quien) { setMsg('⚠️ Primero indica quién recontó.'); return }
    const ts = new Date().toISOString()
    const cambios = { stock_fisico: v, reconteo_cantidad: v, reconteo_by: quien.trim(), reconteo_at: ts, requiere_reconteo: false, reconteo_completado: true, fecha_ultimo_conteo: ts }
    const { error } = await supabase.from('log_inv_detalles').update(cambios).eq('id', d.id)
    if (error) { setMsg(`❌ Línea ${d.n}: ${error.message}`); return }
    setDetalles(prev => prev.map(x => (x.id === d.id ? { ...x, ...cambios } : x)))
    setBorr(p => { const n = { ...p }; delete n[d.id]; return n })
    setMsg('')
  }
  const reabrir = async d => {
    const cambios = { requiere_reconteo: true, reconteo_completado: false, reconteo_cantidad: null, reconteo_by: null, reconteo_at: null }
    const { error } = await supabase.from('log_inv_detalles').update(cambios).eq('id', d.id)
    if (error) { setMsg('❌ ' + error.message); return }
    setDetalles(prev => prev.map(x => (x.id === d.id ? { ...x, ...cambios } : x)))
  }
  const imprimir = async () => {
    setOcupado(true)
    try { await descargarPlanillas(inv, pend, { sucNombre, modo: 'reconteo', completo: pend.length > 1 }); setMsg(`✅ Hojas de reconteo: ${plur(pend.length, 'categoría', 'categorías')}, ${plur(nPend, 'línea', 'líneas')}.`) }
    catch (e) { setMsg('❌ ' + e.message) }
    finally { setOcupado(false) }
  }
  const alTeclear = (e, d) => {
    if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const i = orden.findIndex(x => x.id === d.id), sig = orden[i + (e.key === 'ArrowUp' ? -1 : 1)]
    if (sig && refs.current[sig.id]) { e.preventDefault(); refs.current[sig.id].focus() }
  }
  const chico = useAngosto()
  const original = d => (d.contador2_cantidad != null ? `A ${d.contador1_cantidad ?? '—'} · B ${d.contador2_cantidad}` : d.contador1_cantidad != null ? fN(d.contador1_cantidad) : '—')

  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ ...S.card, background: C.ambar + '10', border: `1.5px solid ${C.ambar}40` }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: C.ambar }}>{nPend > 0 ? `${nPend === 1 ? 'Falta 1 reconteo' : `Faltan ${fN(nPend)} reconteos`} por digitar` : 'Reconteo'}{hechas.length > 0 ? ` · ${fN(hechas.length)} ${hechas.length === 1 ? 'recontado' : 'recontados'}` : ''}</div>
            <div style={{ fontSize: 12, color: C.slate, marginTop: 2, lineHeight: 1.5 }}>
              Una sola cantidad por línea, con el nombre de quien recontó. El reconteo es ciego: el conteo original y el stock del sistema se muestran después de guardar.
            </div>
          </div>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: C.slate, marginBottom: 3 }}>QUIÉN RECONTÓ</div>
            <SelectorPersonas valor={quien} onCambio={v => { setQuien(v); setMsg('') }} trabajadores={trabajadores} dis={!puedeOp} falta={nPend > 0} texto="Agregar a quien recontó" />
          </div>
          {puedeOp && <Boton chico lleno={false} color={C.ambar} dis={ocupado || !nPend} onClick={imprimir}>🖨️ Hojas de reconteo</Boton>}
        </div>
        {msg && <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: msg.startsWith('✅') ? C.verde : msg.startsWith('❌') ? C.rojo : C.ambar }}>{msg}</div>}
      </div>

      {nPend === 0 && <div style={{ ...S.card, textAlign: 'center', color: C.verde, fontWeight: 700 }}>{hechas.length ? '✅ Reconteos completos' : inv.estado === 'EN_CONTEO' ? 'Todavía no hay reconteos: se marcan al terminar el conteo o una categoría.' : '✅ Este inventario no tiene reconteos'}</div>}
      {pend.map(p => (
        <div key={p.cat} style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '8px 14px', background: '#FAFBFC', borderBottom: `1px solid ${C.line}`, fontSize: 13, fontWeight: 800, color: C.navy }}>{p.cat} · {plur(p.lineas.length, 'línea', 'líneas')}</div>
          {p.lineas.map((d, i) => (
            <label key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: chico ? '10px 12px' : '8px 14px', background: i % 2 ? '#FAFAFA' : '#fff', borderBottom: `1px solid ${C.suave}`, cursor: puedeOp ? 'text' : 'default' }}>
              <span style={{ width: 30, textAlign: 'center', fontWeight: 800, color: C.navy, flexShrink: 0 }}>{d.n}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: chico ? 14 : 13, fontWeight: 600, lineHeight: 1.35 }}>{d.producto}</span>
                <span style={{ display: 'block', fontSize: 11, color: C.slate }}>{d.sku} · <strong style={{ color: C.ambar }}>{motivoReconteo(d, toma)}</strong></span>
              </span>
              <input ref={el => { if (el) refs.current[d.id] = el; else delete refs.current[d.id] }} inputMode="decimal" disabled={!puedeOp || !quien} placeholder="Cantidad" aria-label={`Reconteo de ${d.producto}`}
                value={borr[d.id] ?? ''} onChange={e => setBorr(x => ({ ...x, [d.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                onBlur={e => guardar(d, e.target.value)} onKeyDown={e => alTeclear(e, d)}
                style={{ ...S.input, width: chico ? 96 : 110, height: chico ? 46 : 36, textAlign: 'center', fontSize: chico ? 18 : 15, fontWeight: 700, flexShrink: 0, borderColor: borr[d.id] ? C.ambar : C.line }} />
            </label>
          ))}
        </div>
      ))}

      {hechas.length > 0 && (
        <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '8px 14px', background: '#FAFBFC', borderBottom: verHechas ? `1px solid ${C.line}` : 'none', fontSize: 13, fontWeight: 800, color: C.verde, cursor: 'pointer' }}
            onClick={() => setVerHechas(v => !v)}>{verHechas ? '▾' : '▸'} Recontadas o confirmadas · {hechas.length}</div>
          {verHechas && (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                {['Categoría', 'N°', 'Producto', 'Conteo original', 'Reconteo', 'Quién recontó', 'Stock sistema', 'Diferencia', ''].map((h, i) => (
                  <th key={i} style={{ ...S.th, textAlign: i >= 3 && i !== 5 && i !== 8 ? 'right' : 'left' }}>{h}</th>))}
              </tr></thead>
              <tbody>
                {hechas.map((d, i) => { const dif = (Number(d.stock_fisico) || 0) - (Number(d.stock_sistema) || 0); return (
                  <tr key={d.id} style={{ background: i % 2 ? '#FAFAFA' : '#fff' }}>
                    <td style={{ ...S.td, fontSize: 11, color: C.slate }}>{d.cat}</td>
                    <td style={{ ...S.td, fontWeight: 800 }}>{d.n}</td>
                    <td style={S.td}>{d.producto}</td>
                    <td style={{ ...S.td, textAlign: 'right' }}>{original(d)}</td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>{fN(d.stock_fisico)}</td>
                    <td style={S.td}>{d.reconteo_by || '—'}</td>
                    <td style={{ ...S.td, textAlign: 'right' }}>{fN(d.stock_sistema)}</td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 700, color: dif < 0 ? C.rojo : dif > 0 ? C.ambar : C.verde }}>{dif === 0 ? 'Cuadra' : (dif > 0 ? '+' : '') + fN(dif)}</td>
                    <td style={S.td}>{puedeOp && <Boton chico lleno={false} color={C.gris} onClick={() => reabrir(d)}>Recontar de nuevo</Boton>}</td>
                  </tr>) })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════
// Excepciones: productos no inventariados, validados por el Director
// ═════════════════════════════════════════════════════════════════════
export function InvExcepciones({ inv, detalles = [], cu, esAdmin = false, onToma }) {
  const e = useMemo(() => resumenExcepciones(detalles, inv.toma), [detalles, inv.toma])
  const [comentario, setComentario] = useState('')
  const [ver, setVer] = useState(false)
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  if (!e.productos) return null
  const validar = async () => {
    setOcupado(true)
    try { onToma(await guardarToma(inv.id, t => { t.excepcionesVal = { por: cu.nombre, at: new Date().toISOString(), comentario: comentario.trim(), productos: e.productos, valor: e.valor } })); setMsg('') }
    catch (err) { setMsg('❌ ' + err.message) }
    finally { setOcupado(false) }
  }
  return (
    <div style={{ ...S.card, border: `1.5px solid ${C.morado}50`, background: C.morado + '08' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13.5, fontWeight: 800, color: C.morado }}>
            {inv.estado === 'CERRADO' ? 'Cerrado con excepciones' : 'Excepciones: productos no inventariados'} · {fN(e.productos)} productos · {fN(e.unidades)} unidades · {fP(e.valor)} ({e.pctValor} % del valor)
          </div>
          <div style={{ fontSize: 12, color: C.slate, marginTop: 2 }}>
            No generan ajuste (el stock del sistema se mantiene) y no entran en el ERI ni en la pérdida. {Object.entries(e.porCausa).map(([c, n]) => `${c}: ${n}`).join(' · ')}
          </div>
        </div>
        <Boton chico lleno={false} color={C.morado} onClick={() => setVer(v => !v)}>{ver ? 'Ocultar' : 'Ver productos'}</Boton>
      </div>
      {ver && (
        <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', background: '#fff', borderRadius: 8, border: `1px solid ${C.line}` }}>
          {e.lineas.map(d => (
            <div key={d.id} style={{ display: 'flex', gap: 8, padding: '5px 10px', fontSize: 12, borderBottom: `1px solid ${C.suave}` }}>
              <span style={{ flex: 1 }}>{d.producto}</span>
              <span style={{ color: C.slate }}>{fN(d.stock_sistema)} uds · {d.excepcion?.causa}{d.excepcion?.detalle ? ` (${d.excepcion.detalle})` : ''} · {d.excepcion?.por}</span>
            </div>
          ))}
        </div>
      )}
      {e.validada ? (
        <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: C.verde }}>✅ Validadas por {e.validada.por} el {fHora(e.validada.at)}: "{e.validada.comentario}"</div>
      ) : inv.estado === 'CERRADO' ? <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: C.ambar }}>Las valida el Director al dar conforme en la revisión.</div> : esAdmin ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input style={{ ...S.input, flex: 1, minWidth: 260 }} placeholder="Comentario de validación del Director (obligatorio, mínimo 15 caracteres)" value={comentario} onChange={ev => setComentario(ev.target.value)} />
          <Boton chico color={C.morado} dis={ocupado || comentario.trim().length < 15} onClick={validar}>Validar excepciones</Boton>
        </div>
      ) : (
        <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: C.ambar }}>No frenan el cierre: quedan en revisión del Director y se cuentan después en un cíclico aparte.</div>
      )}
      {msg && <div style={{ marginTop: 6, fontSize: 12, fontWeight: 600, color: C.rojo }}>{msg}</div>}
    </div>
  )
}
