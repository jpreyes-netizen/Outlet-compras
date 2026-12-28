// ════════════════════════════════════════════════════════════════════════════
// AlertasReparto.jsx — Avisos de exceso y de a quién se deja corta en Reposición
// Outlet de Puertas · Módulo Logística
//
// Pedido de JP (28-12-2026). El cálculo está en alertasReparto.js; aquí va la
// lectura de datos (useAlertasReparto) y lo que se ve:
//   · AlertaReparto     aviso de un producto, con el efecto por sucursal
//   · ModalAlertas      revisión antes de enviar: pide el motivo si hay alertas rojas
//   · AlertasSolicitud  tarjeta en el detalle: qué se avisó y por qué se envió igual
//
// El stock sale de la foto diaria de BSALE (log_fn_base_reparto), no del Excel que
// alimenta la tabla de Reposición. Si difieren, la alerta muestra los dos.
// Si los datos no se pueden leer se dice en pantalla: nunca queda en silencio.
// SQL: supabase/sql/2026-12-28_logistica_alertas_reparto.sql
// ════════════════════════════════════════════════════════════════════════════

import React, { useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { Bt } from './ui_compartida.jsx'
import { calcVtaDiaria, calcVtaDiariaHist, PARAMS_CALC_DEFAULT, SUCS_MODO_RECIENTE } from './demandaDiaria.js'
import { evaluarReparto, frasesAlerta, fraseEfecto, fraseStock, resumenAlertas, ordenarAlertas, necesidad, textoDias, textoFoto,
  TOPE_DIAS, DIAS_OBJETIVO, DIAS_MINIMO } from './alertasReparto.js'

const nf  = n => new Intl.NumberFormat('es-CL').format(Math.round(Number(n) || 0))
const nf1 = n => new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 }).format(Number(n) || 0)
const TONO = {
  bloqueo: { c: '#B42318', bg: '#FEF3F2', bd: '#F5B5AE', ic: '⛔' },
  alerta:  { c: '#B42318', bg: '#FEF3F2', bd: '#F5B5AE', ic: '⚠️' },
  aviso:   { c: '#B25E09', bg: '#FFF8EB', bd: '#F2D09B', ic: '●' },
}
export const colorAlerta = r => TONO[r?.nivel]?.c || null

// ── Datos ───────────────────────────────────────────────────────────────────
const LOTE = 150   // productos por lectura

async function leerBase(skus, meses, excluirSol) {
  const lotes = []
  for (let i = 0; i < skus.length; i += LOTE) lotes.push(skus.slice(i, i + LOTE))
  const partes = await Promise.all(lotes.map(async p_skus => {
    const { data, error } = await supabase.rpc('log_fn_base_reparto', { p_skus, p_meses: meses, p_excluir_sol: excluirSol })
    if (error) throw error
    return data || {}
  }))
  return {
    // Un producto sin datos queda en null: así no se vuelve a pedir en cada cambio
    datos: Object.assign(Object.fromEntries(skus.map(s => [s, null])), ...partes.map(x => x.skus || {})),
    origen: { foto: partes.find(x => x.foto)?.foto || null, excel: partes.find(x => x.excel)?.excel || null },
  }
}

const paramsDeConfig = c => ({
  mesesAnalisis:    parseInt(c?.rep_meses_analisis) || PARAMS_CALC_DEFAULT.mesesAnalisis,
  umbralQuiebre:    (parseFloat(c?.rep_umbral_quiebre_pct) || PARAMS_CALC_DEFAULT.umbralQuiebre * 100) / 100,
  excluirMesActual: String(c?.rep_excluir_mes_actual ?? 'true') !== 'false',
  outlierFactor:    parseFloat(c?.rep_outlier_factor) || PARAMS_CALC_DEFAULT.outlierFactor,
})

// Tiendas: ni el CD ni las bodegas auxiliares (su stock se suma al de su sucursal)
const esTienda = s => !s.es_centro_distribucion && !['cd', 'bodega_auxiliar'].includes(s.tipo_ubicacion) && s.activa !== false

function evaluarLineas({ datos, origen, lineas, destino, sucs, params, cfg, modoDestino, cache = null }) {
  const tiendas = (sucs || []).filter(esTienda)
  const cod = (sucs || []).find(s => s.codigo === destino)?.codigo_padre || destino
  const dest = tiendas.find(s => s.codigo === cod)
  if (!dest) return []
  // Misma regla de la pantalla: con 2 meses o más de historial usa el historial
  const venta = (d, c) => {
    const modo = SUCS_MODO_RECIENTE.includes(c) ? 'reciente' : (c === cod && modoDestino) || cfg?.[`rep_modo_calculo_${c}`] || 'lineal'
    const serie = (d.serie || []).map(([periodo, unidades]) => ({ periodo, unidades }))
    return (serie.length >= 2 ? calcVtaDiariaHist(serie, params, modo) : calcVtaDiaria(d.vm || [], modo)).vtaD
  }
  const armar = (d, s) => ({
    codigo: s.codigo, nombre: s.nombre, vtaD: d ? venta(d, s.codigo) : 0,
    stock: d?.stock, app: d?.app, transito: d?.transito, pendiente: d?.pendiente, folios: d?.folios,
    objetivo: Number(d?.objetivo) || DIAS_OBJETIVO, minimo: Number(d?.minimo) || DIAS_MINIMO,
    tope: Number(cfg?.[`rep_tope_dias_${s.codigo}`]) || TOPE_DIAS[s.codigo] || DIAS_OBJETIVO,
  })
  return lineas.filter(l => l.sku && datos[l.sku] && Number(l.cantidad) > 0).map(l => {
    // Al digitar cambia una línea: las demás no se recalculan
    const k = `${l.sku}|${l.cantidad}|${l.cabe}`
    if (cache?.has(k)) return cache.get(k)
    const b = datos[l.sku]
    const res = {
      sku: l.sku, producto: l.producto,
      r: evaluarReparto({
        cantidad: l.cantidad, cd: b.cd, cdApp: b.cd_app, origen,
        destino: { ...armar(b.sucs?.[cod], dest), cabe: cod === destino ? l.cabe : undefined,
          ventaMes: b.sucs?.[cod]?.mes, meses: params.mesesAnalisis },
        otras: tiendas.filter(s => s.codigo !== cod).map(s => armar(b.sucs?.[s.codigo], s)),
      }),
    }
    cache?.set(k, res)
    return res
  })
}

/**
 * Evalúa en vivo las cantidades de una solicitud CD → sucursal.
 *
 * lineas       [{ sku, producto, cantidad, cabe? }]  cabe: unidades que admite el espacio de la sucursal
 * params/modo  los de la pantalla, si los tiene; si no, los de configuración
 * excluirSol   id de la solicitud que se está modificando (no cuenta como pedido previo)
 *
 * → de(sku)    resultado de un producto o null
 *   revisar()  vuelve a leer stock y pedidos y entrega { lineas, resumen }; null si no se pudo
 */
export function useAlertasReparto({ destino, lineas, sucs, params = null, modoDestino = null, excluirSol = null, activo = true }) {
  const [cfg, setCfg] = useState(null)
  const [base, setBase] = useState({ clave: '', datos: {}, origen: {} })
  const [cargando, setCargando] = useState(false)
  const [error, setError] = useState('')
  const [intento, setIntento] = useState(0)

  const p = useMemo(() => params || paramsDeConfig(cfg),
    [cfg, params?.mesesAnalisis, params?.umbralQuiebre, params?.excluirMesActual, params?.outlierFactor]) // eslint-disable-line react-hooks/exhaustive-deps
  const meses = Math.max(1, p.mesesAnalisis | 0)
  const clave = `${excluirSol || ''}|${meses}`
  const datos = base.clave === clave ? base.datos : {}
  const faltan = JSON.stringify([...new Set(lineas.map(l => l.sku).filter(s => s && !(s in datos)))].sort())

  // Configuración (una vez): parámetros de venta, método y tope de días por sucursal
  useEffect(() => {
    if (!activo || cfg || !(sucs || []).length) return
    let vivo = true
    const claves = ['rep_meses_analisis', 'rep_umbral_quiebre_pct', 'rep_excluir_mes_actual', 'rep_outlier_factor',
      ...sucs.flatMap(s => [`rep_modo_calculo_${s.codigo}`, `rep_tope_dias_${s.codigo}`])]
    supabase.from('config_sistema').select('clave,valor').in('clave', claves).then(({ data, error: e }) => {
      if (!vivo) return
      if (e) setError(e.message || String(e))
      else setCfg(Object.fromEntries((data || []).map(r => [r.clave, r.valor])))
    })
    return () => { vivo = false }
  }, [activo, cfg, sucs, intento])

  // Datos de los productos que se van agregando
  useEffect(() => {
    if (!activo || !destino || !cfg || faltan === '[]') return
    let vivo = true
    const t = setTimeout(async () => {
      setCargando(true)
      try {
        const nuevos = await leerBase(JSON.parse(faltan), meses, excluirSol)
        if (vivo) { setBase(b => ({ clave, datos: { ...(b.clave === clave ? b.datos : {}), ...nuevos.datos }, origen: nuevos.origen })); setError('') }
      } catch (e) { if (vivo) setError(e.message || String(e)) }
      finally { if (vivo) setCargando(false) }
    }, 150)
    return () => { vivo = false; clearTimeout(t); setCargando(false) }
  }, [activo, destino, cfg, faltan, clave, meses, excluirSol, intento])

  const cache = useMemo(() => new Map(), [destino, cfg, base, clave, sucs, p, modoDestino]) // eslint-disable-line react-hooks/exhaustive-deps
  const evaluadas = useMemo(
    () => (activo && destino && cfg ? evaluarLineas({ datos, origen: base.origen, lineas, destino, sucs, params: p, cfg, modoDestino, cache }) : []),
    [activo, cache, lineas]) // eslint-disable-line react-hooks/exhaustive-deps
  const porSku = useMemo(() => Object.fromEntries(evaluadas.map(l => [l.sku, l.r])), [evaluadas])
  const resumen = useMemo(() => resumenAlertas(evaluadas), [evaluadas])

  const revisar = async () => {
    setCargando(true)
    try {
      const frescos = await leerBase([...new Set(lineas.map(l => l.sku).filter(Boolean))], meses, excluirSol)
      setBase({ clave, ...frescos }); setError('')
      const ev = evaluarLineas({ ...frescos, lineas, destino, sucs, params: p, cfg, modoDestino })
      return { lineas: ev, resumen: resumenAlertas(ev) }
    } catch (e) { setError(e.message || String(e)); return null }
    finally { setCargando(false) }
  }

  return {
    de: sku => porSku[sku] || null, lineas: evaluadas, resumen, cargando, error, revisar,
    reintentar: () => { setError(''); setIntento(n => n + 1) },
    foto: base.origen.foto || null, excel: base.origen.excel || null, fechaStock: base.origen.foto || base.origen.excel || null,
  }
}

// ── Piezas en pantalla ──────────────────────────────────────────────────────
function BotonMini({ children, onClick, fuerte = false, c = '#16213E' }) {
  return (
    <button type="button" onClick={onClick} style={{
      padding: '5px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap',
      background: fuerte ? c : '#fff', color: fuerte ? '#fff' : c, border: `1.5px solid ${fuerte ? c : c + '40'}`,
    }}>{children}</button>
  )
}

/** Cómo queda cada sucursal con esta cantidad. */
function TablaEfecto({ r }) {
  const th = { padding: '5px 10px', fontSize: 11, fontWeight: 700, color: '#6E6E73', textAlign: 'right', whiteSpace: 'nowrap', borderBottom: '1px solid #E5E7EB' }
  const td = { padding: '5px 10px', fontSize: 12, textAlign: 'right', color: '#1C1C1E', borderBottom: '1px solid #F4F5F7', fontVariantNumeric: 'tabular-nums' }
  const izq = { textAlign: 'left' }
  const fila = (k, nombre, nota, v, hay, diasHoy, necesita, recibe, dias, color) => (
    <tr key={k}>
      <td style={{ ...td, ...izq, fontWeight: 600 }}>{nombre}{nota && <span style={{ color: '#767A83', fontWeight: 500 }}> · {nota}</span>}</td>
      <td style={td}>{v > 0 ? nf1(v) : '—'}</td>
      <td style={td}>{nf(hay)}{diasHoy !== null && <span style={{ color: '#767A83' }}> · {textoDias(diasHoy)}</span>}</td>
      <td style={td}>{nf(necesita)}</td>
      <td style={td}>{nf(recibe)}</td>
      <td style={{ ...td, fontWeight: 700, color }}>{textoDias(dias)}</td>
    </tr>
  )
  const rojo = '#B42318', verde = '#1E7A44'
  return (
    <div style={{ marginTop: 8, background: '#fff', borderRadius: 8, border: '1px solid #E5E7EB', overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>
          <th style={{ ...th, ...izq }}>Sucursal</th>
          <th style={th}>Vende al día</th>
          <th style={th} title="Stock + en tránsito + pedido que no ha salido del CD">Tiene</th>
          <th style={th}>Le falta para {r.objetivo} días</th>
          <th style={th} title="La cantidad de esta solicitud y, para las demás, su parte de lo que queda en el CD">Recibiría</th>
          <th style={th}>Quedaría con</th>
        </tr></thead>
        <tbody>
          {fila(r.destino.codigo, r.destino.nombre, 'esta solicitud', r.vtaD, r.hayDestino, r.diasHoy,
            necesidad({ vtaD: r.vtaD, stock: r.hayDestino, objetivo: r.objetivo }), r.cantidad, r.dias,
            r.dias !== null && r.dias > r.limite * 1.1 ? rojo : '#1C1C1E')}
          {r.efecto.map(o => fila(o.codigo, o.nombre, '', o.vtaD, o.hay, o.diasHoy, o.necesita, o.recibiria, o.dias, o.corta ? rojo : verde))}
          <tr style={{ background: '#FAFBFC' }}>
            <td style={{ ...td, ...izq, fontWeight: 600 }}>CD Maipú<span style={{ color: '#767A83', fontWeight: 500 }}> · disponible</span></td>
            <td style={td}>—</td>
            <td style={td}>{nf(r.cdAntes)}</td>
            <td style={td}>—</td>
            <td style={td}>−{nf(r.cantidad)}</td>
            <td style={{ ...td, fontWeight: 700, color: r.cantidad > r.cdAntes ? rojo : '#1C1C1E' }}>{nf(r.cdDespues)} u</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/** Aviso de un producto. `detalle`: parte con la tabla por sucursal abierta si la alerta es roja. */
export function AlertaReparto({ r, onAjustar, onQuitar, detalle = false, producto = null, sku = null }) {
  const [ver, setVer] = useState(null)
  if (!r || r.nivel === 'ok') return null
  const t = TONO[r.nivel]
  const abierto = ver ?? (detalle && r.nivel !== 'aviso')
  const efecto = fraseEfecto(r)
  const stock = fraseStock(r)
  return (
    <div role="status" style={{ padding: '9px 12px', borderRadius: 10, background: t.bg, border: `1px solid ${t.bd}`, textAlign: 'left' }}>
      {producto && <div style={{ fontSize: 13, fontWeight: 700, color: '#1C1C1E', marginBottom: 3, wordBreak: 'break-word' }}>
        {producto}{sku && <span style={{ fontSize: 11, fontWeight: 500, color: '#767A83' }}> · {sku}</span>}
      </div>}
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 280px', minWidth: 0, fontSize: 12.5, lineHeight: 1.5 }}>
          {frasesAlerta(r).map((f, i) => (
            <div key={f.motivo} style={{ color: i === 0 ? t.c : '#3C3C3E', fontWeight: i === 0 ? 700 : 500 }}>{i === 0 && `${t.ic} `}{f.texto}</div>
          ))}
          {efecto && <div style={{ color: '#3C3C3E' }}>{efecto}</div>}
          {stock && <div style={{ color: '#6E6E73', fontSize: 12 }}>{stock}</div>}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {r.ajustar > 0 && onAjustar && <BotonMini fuerte c={t.c} onClick={() => onAjustar(r.ajustar)}>Ajustar a {nf(r.ajustar)}</BotonMini>}
          {r.ajustar === 0 && onQuitar && <BotonMini fuerte c={t.c} onClick={onQuitar}>Quitar</BotonMini>}
          <BotonMini onClick={() => setVer(!abierto)}>{abierto ? 'Ocultar sucursales' : 'Ver por sucursal'}</BotonMini>
        </div>
      </div>
      {abierto && <TablaEfecto r={r} />}
    </div>
  )
}

/** Referencia para quien pide sin ver la tabla de reposición: lo sugerido y lo que ya tiene. */
export function LineaSugerido({ r }) {
  if (!r) return null
  return (
    <div style={{ fontSize: 12, color: '#3C3C3E', marginBottom: r.nivel === 'ok' ? 0 : 6 }}>
      {r.vtaD > 0
        ? <>Sugerido para {r.objetivo} días: <strong>{nf(r.sugerido)}</strong>{r.sugerido > r.cdAntes && ` (el CD tiene ${nf(r.cdAntes)})`} · {r.destino.nombre} tiene {nf(r.hayDestino)} ({textoDias(r.diasHoy)} de venta)</>
        : <>Sin cálculo sugerido: {r.destino.nombre} no vendió este producto en los últimos {r.meses} meses · tiene {nf(r.hayDestino)}</>}
    </div>
  )
}

/** Línea corta con el estado de la revisión (cargando, error o resumen). */
export function EstadoAlertas({ alertas, s = {} }) {
  const { resumen: x, cargando, error, reintentar } = alertas
  if (error) return (
    <div style={{ fontSize: 12, color: '#B42318', fontWeight: 600, ...s }}>
      No se pudo revisar a quién afecta esta reposición. <button type="button" onClick={reintentar} style={{ background: 'none', border: 'none', padding: 0, color: '#175CD3', fontWeight: 700, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>Reintentar</button>
    </div>
  )
  const rojas = x.bloqueos + x.alertas
  if (rojas) return (
    <div style={{ fontSize: 12, color: '#B42318', fontWeight: 700, ...s }}>
      ⚠️ {rojas} {rojas === 1 ? 'producto con alerta' : 'productos con alerta'}{x.cortas.length > 0 && ` · deja corta a ${x.cortas.join(' y ')}`}
    </div>
  )
  if (cargando) return <div style={{ fontSize: 12, color: '#767A83', ...s }}>Revisando a quién afecta…</div>
  if (x.avisos) return <div style={{ fontSize: 12, color: '#B25E09', fontWeight: 600, ...s }}>{x.avisos} {x.avisos === 1 ? 'producto con aviso' : 'productos con avisos'}</div>
  return null
}

/**
 * Revisión antes de enviar. Se abre solo si hay alertas rojas, si se pide más de lo
 * disponible o si la revisión falló. Las alertas siguen vivas: al ajustar, desaparecen.
 */
export function ModalAlertas({ show, alertas, validar, motivoInicial = '', guardando = false, errorEnvio = '', onAjustar, onQuitar, onClose, onEnviar }) {
  const [motivo, setMotivo] = useState('')
  useEffect(() => { if (show) setMotivo(motivoInicial) }, [show]) // eslint-disable-line react-hooks/exhaustive-deps
  // Escape cierra solo esta ventana, no el formulario que está debajo
  useEffect(() => {
    if (!show) return
    const h = e => { if (e.key === 'Escape') { e.stopPropagation(); if (!guardando) onClose() } }
    document.addEventListener('keydown', h, true)
    return () => document.removeEventListener('keydown', h, true)
  }, [show, guardando, onClose])
  if (!show) return null
  const { resumen: x, error, cargando } = alertas
  const rojas = ordenarAlertas(alertas.lineas.filter(l => l.r.nivel === 'bloqueo' || l.r.nivel === 'alerta'))
  const vMot = validar(motivo)
  const pide = x.pideMotivo || !!error
  const puede = !guardando && !cargando && !x.bloqueos && (!pide || vMot.ok)
  const ajustables = rojas.filter(l => l.r.ajustar !== null)
  const ajustarTodo = () => ajustables.forEach(l => (l.r.ajustar > 0 ? onAjustar(l.sku, l.r.ajustar) : onQuitar(l.sku)))
  return <>
    <div onClick={guardando ? undefined : onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 600, backdropFilter: 'blur(3px)' }} />
    <div role="dialog" aria-modal="true" aria-label="Revisa antes de enviar" style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', zIndex: 601,
      background: '#fff', borderRadius: 16, width: 'min(860px,94vw)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(0,0,0,0.25)' }}>
      <div style={{ padding: '16px 20px 12px', borderBottom: '1px solid #E5E7EB' }}>
        <div style={{ fontSize: 17, fontWeight: 700, color: '#1C1C1E' }}>{rojas.length || error ? 'Revisa antes de enviar' : 'Listo para enviar'}</div>
        <EstadoAlertas alertas={alertas} s={{ marginTop: 3 }} />
        {alertas.fechaStock && !error && <div style={{ fontSize: 11.5, color: '#767A83', marginTop: 3 }}>
          Calculado con el stock {alertas.foto ? `BSALE del ${textoFoto(alertas.foto)}` : `del Excel del ${alertas.excel.split('-').reverse().join('-')}`} y las solicitudes que no han salido del CD.
        </div>}
      </div>
      <div style={{ padding: '14px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {rojas.map(l => (
          <AlertaReparto key={l.sku} r={l.r} producto={l.producto} sku={l.sku} detalle={rojas.length === 1}
            onAjustar={n => onAjustar(l.sku, n)} onQuitar={() => onQuitar(l.sku)} />
        ))}
        {!rojas.length && !error && <div style={{ fontSize: 13, color: '#3C3C3E' }}>No quedan productos con alerta.</div>}
        {pide && !x.bloqueos && (
          <div>
            <label htmlFor="motivo-alerta" style={{ fontSize: 13, fontWeight: 600, color: '#1C1C1E', display: 'block', marginBottom: 5 }}>
              {error ? '¿Por qué se envía sin revisar?' : '¿Por qué se envía igual?'} <span style={{ color: '#B42318' }}>*</span>
            </label>
            <textarea id="motivo-alerta" value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Ej: obra confirmada en La Granja que retira esta semana"
              style={{ width: '100%', minHeight: 64, padding: '9px 12px', border: '1.5px solid #E5E7EB', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }} />
            <div style={{ fontSize: 11.5, color: motivo && !vMot.ok ? '#B25E09' : '#767A83', marginTop: 2 }}>
              {motivo && !vMot.ok ? vMot.msg : 'Queda guardado en la solicitud, con tu nombre.'}
            </div>
          </div>
        )}
        {errorEnvio && <div style={{ fontSize: 12.5, color: '#B42318', fontWeight: 600 }}>No se pudo crear la solicitud: {errorEnvio}</div>}
        {x.bloqueos > 0 && <div style={{ fontSize: 12.5, color: '#B42318', fontWeight: 600 }}>No se puede enviar más de lo que el CD tiene disponible. Ajusta esas cantidades para continuar.</div>}
      </div>
      <div style={{ padding: '12px 20px 16px', borderTop: '1px solid #E5E7EB', display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <Bt v="gry" sm onClick={onClose} dis={guardando}>Volver</Bt>
        {ajustables.length > 1 && <Bt v="out" sm onClick={ajustarTodo} dis={guardando}>Ajustar todo</Bt>}
        <Bt v={rojas.length || error ? 'dan' : 'pri'} sm onClick={() => onEnviar(pide ? motivo.trim() : '')} dis={!puede}>
          {guardando ? 'Enviando…' : error ? 'Enviar sin revisar' : rojas.length ? 'Enviar igual' : 'Enviar solicitud'}
        </Bt>
      </div>
    </div>
  </>
}

const fechaHora = iso => {
  const d = new Date(iso)
  return isNaN(d) ? '' : d.toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}
const MOMENTO = { crear: 'Al crear la solicitud', sucursal_modifica: 'Al confirmar la sucursal', cd_modifica: 'Al ajustar cantidades el CD' }
export const registrosAlertas = sol => (Array.isArray(sol?.alertas_reparto) ? sol.alertas_reparto : [])

/** Tarjeta del detalle: lo que pasa hoy con la solicitud en curso y los motivos registrados. */
export function AlertasSolicitud({ sol, alertas = null }) {
  const [todas, setTodas] = useState(false)
  const [verReg, setVerReg] = useState(false)
  const regs = registrosAlertas(sol)
  const rojas = alertas ? ordenarAlertas(alertas.lineas.filter(l => l.r.nivel === 'alerta' || l.r.nivel === 'bloqueo')) : []
  if (!regs.length && !rojas.length && !alertas?.error) return null
  const lista = todas ? rojas : rojas.slice(0, 3)
  return (
    <div style={{ background: '#fff', borderRadius: 14, padding: '14px 16px', marginBottom: 12, border: '1.5px solid #F5B5AE' }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: '#1C1C1E' }}>Alertas de reparto</div>
      {alertas && <EstadoAlertas alertas={alertas} s={{ marginTop: 2 }} />}
      {lista.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
        {lista.map(l => <AlertaReparto key={l.sku} r={l.r} producto={l.producto} sku={l.sku} />)}
        {rojas.length > 3 && <div><BotonMini onClick={() => setTodas(v => !v)}>{todas ? 'Ver menos' : `Ver las ${rojas.length}`}</BotonMini></div>}
      </div>}
      {regs.length > 0 && <div style={{ marginTop: 10, paddingTop: rojas.length ? 10 : 0, borderTop: rojas.length ? '1px solid #F4F5F7' : 'none' }}>
        {regs.map((g, i) => (
          <div key={i} style={{ fontSize: 12.5, color: '#3C3C3E', lineHeight: 1.55, marginBottom: 6 }}>
            <strong>{MOMENTO[g.momento] || 'Registro'}</strong>{g.por && ` · ${g.por}`} · {fechaHora(g.fecha)}
            {g.sin_revision
              ? <div>Se envió sin revisar el reparto: “{g.motivo}”</div>
              : <div>Se envió con {g.total || g.lineas?.length || 0} {(g.total || g.lineas?.length) === 1 ? 'alerta' : 'alertas'}: “{g.motivo || 'sin motivo'}”</div>}
            {verReg && (g.lineas || []).map(l => (
              <div key={l.sku} style={{ marginTop: 4, paddingLeft: 10, borderLeft: '3px solid #F5B5AE' }}>
                <strong>{l.producto}</strong> · {nf(l.cantidad)} u<div>{l.texto}</div>
              </div>
            ))}
          </div>
        ))}
        {regs.some(g => g.lineas?.length) && <BotonMini onClick={() => setVerReg(v => !v)}>{verReg ? 'Ocultar lo que se avisó' : 'Ver lo que se avisó'}</BotonMini>}
      </div>}
    </div>
  )
}
