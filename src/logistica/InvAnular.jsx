// ═══════════════════════════════════════════════════════════════════════════
// InvAnular.jsx — Anular y restaurar inventarios con justificación
// Outlet de Puertas · Módulo Logística
//
// Pedido de Christian Reyes (Dir. Operaciones, 03-12-2026), aprobado por JP
// (04-12-2026). Un inventario no se borra: se anula. Queda en estado ANULADO
// con motivo obligatorio, quién y cuándo, y una entrada en el historial.
// Sale de indicadores, ajustes pendientes, bitácora y análisis, pero se puede
// consultar, y un administrador lo puede restaurar al estado que tenía.
//
// Solo administradores de Logística (rol admin real, no "ver como").
// La regla la impone la base: fn_inv_anular / fn_inv_restaurar (SECURITY
// DEFINER) validan el rol, el motivo y los respaldos BSALE, y un trigger
// impide entrar o salir de ANULADO por otra vía.
// No se anula un inventario con ajuste o consumo BSALE registrado, salvo que
// lo reemplace otra carga del importador de históricos (sus respaldos pasan
// al inventario nuevo).
//
// SQL: supabase/sql/2026-12-04_logistica_inv_anulacion.sql
// ═══════════════════════════════════════════════════════════════════════════

import React, { useState, useEffect } from 'react'
import { supabase } from '../supabase'

export const MIN_MOTIVO = 15

const AN = {
  navy:'#16213E', ink:'#1C1C1E', slate:'#6E6E73', line:'#DADADF',
  rojo:'#B42318', rojoBg:'#FCF3F1', ambar:'#B25E09',
}

const ETQ_ESTADO = {
  BORRADOR:'Borrador', PRE_INVENTARIO:'Pre-inventario', EN_CONTEO:'En conteo',
  CONCILIACION:'Conciliación', EN_AUDITORIA:'En auditoría', CERRADO:'Cerrado', ANULADO:'Anulado',
}
const etqEstado = e => ETQ_ESTADO[e] || e || '—'

/** Administrador de Logística real (no simulado con "ver como"). */
export const esAdminLog = cu => cu?.rol === 'admin' && !cu?._simulado

// ── Inventario cerrado: solo el Director de Operaciones (JP, 15-12-2026) ──
// Anular, restaurar, corregir la fecha o eliminar adjuntos de un inventario
// CERRADO lo hace una sola persona: el usuario guardado en config_sistema
// (clave log_inv_director_id). Sin esa clave, la regla no aplica y decide el
// rol admin, como antes. La base impone lo mismo en fn_inv_anular / fn_inv_restaurar.
// SQL: supabase/sql/2026-12-15_logistica_inv_cerrado_director.sql
export const CLAVE_DIRECTOR_INV = 'log_inv_director_id'
export const MSG_SOLO_DIRECTOR = 'Un inventario cerrado solo lo anula, restaura o corrige el Director de Operaciones.'

/** Id del usuario Director de Operaciones, o null si no está configurado. */
export async function leerDirectorInv(sb = supabase) {
  const { data, error } = await sb.from('config_sistema').select('valor').eq('clave', CLAVE_DIRECTOR_INV).maybeSingle()
  if (error) throw new Error(error.message)
  return String(data?.valor || '').trim() || null
}

/** undefined mientras carga; después el id del Director o null. */
export function useDirectorInv() {
  const [id, setId] = useState(undefined)
  useEffect(() => {
    let vivo = true
    leerDirectorInv().then(v => { if (vivo) setId(v) }).catch(() => { if (vivo) setId(undefined) })
    return () => { vivo = false }
  }, [])
  return id
}

/** ¿Puede actuar sobre un inventario cerrado? dirId undefined (sin cargar) = no. */
export const puedeSobreCerrado = (cu, dirId) =>
  esAdminLog(cu) && dirId !== undefined && (!dirId || cu?.id === dirId)

/** ¿El inventario está cerrado, o anulado desde cerrado? */
export const esCerradoInv = inv => inv?.estado === 'CERRADO' ||
  (inv?.estado === 'ANULADO' && (inv.estado_antes_anulacion || 'CERRADO') === 'CERRADO')

/** ¿Anular o restaurar este inventario es solo del Director? Las cargas históricas
 *  reemplazadas por el importador (y deshacer ese reemplazo) siguen siendo del rol admin. */
export const requiereDirector = inv => esCerradoInv(inv) && !(inv?.estado === 'ANULADO' && inv.reemplazado_por)

/** ¿Tiene ajuste o consumo BSALE registrado? Esos no se anulan: se reemplazan. */
export const tieneRespaldoBsale = inv => !!(inv && (
  inv.ajuste_doc_url || inv.consumo_doc_url ||
  String(inv.ajuste_folio_bsale || '').trim() || inv.consumo_bsale_id))

/** Fecha y hora en Chile: '04-12-2026 16:40'. */
export const fmtFechaHoraCL = ts => {
  if (!ts) return '—'
  const d = new Date(ts)
  if (isNaN(d)) return '—'
  const p = new Intl.DateTimeFormat('es-CL', { timeZone:'America/Santiago', day:'2-digit', month:'2-digit',
    year:'numeric', hour:'2-digit', minute:'2-digit', hour12:false }).formatToParts(d)
  const v = t => p.find(x => x.type === t)?.value || ''
  return `${v('day')}-${v('month')}-${v('year')} ${v('hour')}:${v('minute')}`
}

const SIN_SQL = /Could not find the function|PGRST202|function .* does not exist/i
const msgError = (error, porDefecto) => {
  const m = String(error?.message || '').trim()
  if (SIN_SQL.test(m))
    return 'Falta aplicar en la base la actualización de anulación de inventarios (SQL del 04-12-2026). Avisa a soporte.'
  return m || porDefecto
}

const MSG_BSALE = 'Este inventario tiene ajuste o consumo BSALE registrado, así que no se anula. ' +
  'Si quedó mal cargado, reemplázalo con IMPORTAR HISTÓRICO: sus respaldos pasan al inventario nuevo.'

/**
 * Anula un inventario. La validación definitiva la hace fn_inv_anular en la base.
 * @param reemplazadoPor  id del inventario nuevo cuando la anulación viene del importador
 * @returns {Promise<object>} la cabecera anulada
 */
export async function anularInventario({ inv, cu, motivo, reemplazadoPor = null, sb = supabase }) {
  if (!inv?.id) throw new Error('No se encontró el inventario.')
  if (!esAdminLog(cu)) throw new Error('Solo un administrador de Logística puede anular inventarios.')
  if (inv.estado === 'ANULADO') throw new Error('El inventario ya está anulado.')
  if (inv.estado === 'CERRADO' && !reemplazadoPor && !puedeSobreCerrado(cu, await leerDirectorInv(sb)))
    throw new Error(MSG_SOLO_DIRECTOR)
  const mot = String(motivo || '').trim()
  if (mot.length < MIN_MOTIVO)
    throw new Error(`Escribe el motivo de la anulación (al menos ${MIN_MOTIVO} caracteres).`)
  if (!reemplazadoPor && tieneRespaldoBsale(inv)) throw new Error(MSG_BSALE)
  const { data, error } = await sb.rpc('fn_inv_anular',
    { p_id: inv.id, p_motivo: mot, p_reemplazado_por: reemplazadoPor || null })
  if (error) throw new Error(msgError(error, 'No se pudo anular el inventario.'))
  const fila = Array.isArray(data) ? data[0] : data
  if (!fila || fila.estado !== 'ANULADO')
    throw new Error('La base no confirmó la anulación. Recarga la página y revisa el inventario.')
  return fila
}

/**
 * Restaura un inventario anulado al estado que tenía. Valida fn_inv_restaurar.
 * @returns {Promise<object>} la cabecera restaurada
 */
export async function restaurarInventario({ inv, cu, motivo, sb = supabase }) {
  if (!inv?.id) throw new Error('No se encontró el inventario.')
  if (!esAdminLog(cu)) throw new Error('Solo un administrador de Logística puede restaurar inventarios.')
  if (inv.estado !== 'ANULADO') throw new Error('El inventario no está anulado.')
  if (requiereDirector(inv) && !puedeSobreCerrado(cu, await leerDirectorInv(sb))) throw new Error(MSG_SOLO_DIRECTOR)
  const mot = String(motivo || '').trim()
  if (mot.length < MIN_MOTIVO)
    throw new Error(`Escribe el motivo de la restauración (al menos ${MIN_MOTIVO} caracteres).`)
  const { data, error } = await sb.rpc('fn_inv_restaurar', { p_id: inv.id, p_motivo: mot })
  if (error) throw new Error(msgError(error, 'No se pudo restaurar el inventario.'))
  const fila = Array.isArray(data) ? data[0] : data
  if (!fila || fila.estado === 'ANULADO')
    throw new Error('La base no confirmó la restauración. Recarga la página y revisa el inventario.')
  return fila
}

const btn = v => ({
  fontFamily:'inherit', fontSize:11.5, fontWeight:600, cursor:'pointer', borderRadius:3,
  padding: v === 'link' ? '2px 0' : '7px 14px', whiteSpace:'nowrap',
  ...(v === 'peligro' ? { background:AN.rojo, color:'#fff', border:`1px solid ${AN.rojo}` }
    : v === 'solid'   ? { background:AN.navy, color:'#fff', border:`1px solid ${AN.navy}` }
    : v === 'link'    ? { background:'transparent', color:AN.rojo, border:'none',
                          textDecoration:'underline', textUnderlineOffset:2 }
    :                   { background:'transparent', color:AN.slate, border:'1px solid transparent' }),
})
const inp = {
  fontFamily:'inherit', fontSize:12, color:AN.ink, background:'#fff', boxSizing:'border-box',
  border:`1px solid ${AN.line}`, borderRadius:3, padding:'6px 9px', width:'100%', outline:'none',
  minHeight:44, resize:'vertical', display:'block',
}

/**
 * Aviso de inventario anulado (todos lo ven) + acción Anular o Restaurar (solo administradores).
 * No muestra nada a quien no es administrador si el inventario no está anulado.
 * @param inv       cabecera (log_inv_cabeceras)
 * @param cu        usuario efectivo de Logística
 * @param onCambio  recibe la cabecera actualizada
 */
export default function InvAnular({ inv, cu, onCambio }) {
  const [abierto, setAbierto]     = useState(false)
  const [motivo, setMotivo]       = useState('')
  const [error, setError]         = useState('')
  const [guardando, setGuardando] = useState(false)
  const dirId = useDirectorInv()

  if (!inv?.id) return null
  const admin   = requiereDirector(inv) ? puedeSobreCerrado(cu, dirId) : esAdminLog(cu)
  const anulado = inv.estado === 'ANULADO'
  if (!anulado && !admin) return null

  const bloqueoBsale = !anulado && tieneRespaldoBsale(inv)
  const largo  = motivo.trim().length
  const destino = etqEstado(inv.estado_antes_anulacion || 'CERRADO')

  async function confirmar() {
    setGuardando(true); setError('')
    try {
      const fresca = anulado
        ? await restaurarInventario({ inv, cu, motivo })
        : await anularInventario({ inv, cu, motivo })
      setAbierto(false); setMotivo('')
      onCambio && onCambio(fresca)
    } catch (e) { setError(e.message || String(e)) }
    setGuardando(false)
  }
  const cerrar = () => { setAbierto(false); setError(''); setMotivo('') }

  const formulario = abierto && (
    <div style={{ marginTop:10, border:`1px solid ${AN.line}`, borderLeft:`3px solid ${anulado ? AN.navy : AN.rojo}`,
      borderRadius:3, background:'#fff', padding:'10px 12px' }}>
      {bloqueoBsale ? (
        <div style={{ fontSize:12, color:AN.ink, lineHeight:1.5 }}>{MSG_BSALE}</div>
      ) : (<>
        <div style={{ fontSize:12, color:AN.ink, marginBottom:8, lineHeight:1.5 }}>
          {anulado
            ? <>Vuelve a <strong>{destino}</strong> y cuenta otra vez en indicadores y análisis. Queda en el historial.</>
            : <>El inventario sale de indicadores, ajustes pendientes, bitácora y análisis. No se borra: queda en el historial y un administrador lo puede restaurar.</>}
        </div>
        <textarea value={motivo} disabled={guardando}
          onChange={e => { setMotivo(e.target.value); setError('') }}
          placeholder={anulado
            ? 'Motivo de la restauración (obligatorio)'
            : 'Motivo de la anulación (obligatorio): qué estaba mal y quién lo pidió'}
          style={inp} />
        <div style={{ fontSize:10.5, color: largo >= MIN_MOTIVO ? AN.slate : AN.ambar, marginTop:3 }}>
          {largo >= MIN_MOTIVO ? 'Motivo suficiente.' : `Mínimo ${MIN_MOTIVO} caracteres (van ${largo}).`}
        </div>
      </>)}
      {error && (
        <div role="alert" style={{ marginTop:8, padding:'7px 11px', borderRadius:3, fontSize:11.5,
          fontWeight:600, background:AN.rojoBg, color:AN.rojo }}>{error}</div>
      )}
      <div style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap', marginTop:8 }}>
        {!bloqueoBsale && (
          <button type="button" onClick={confirmar} disabled={guardando || largo < MIN_MOTIVO}
            style={{ ...btn(anulado ? 'solid' : 'peligro'), opacity: guardando || largo < MIN_MOTIVO ? 0.55 : 1 }}>
            {guardando ? 'Guardando…' : anulado ? 'Restaurar inventario' : 'Anular inventario'}
          </button>
        )}
        <button type="button" onClick={cerrar} disabled={guardando} style={btn('ghost')}>
          {bloqueoBsale ? 'Cerrar' : 'Cancelar'}
        </button>
      </div>
    </div>
  )

  if (anulado) return (
    <div role="status" style={{ marginTop:10, border:`1px solid ${AN.rojo}40`, borderLeft:`3px solid ${AN.rojo}`,
      borderRadius:3, background:AN.rojoBg, padding:'9px 12px' }}>
      <div style={{ display:'flex', gap:10, alignItems:'baseline', flexWrap:'wrap' }}>
        <span style={{ fontSize:12, fontWeight:700, color:AN.rojo, letterSpacing:0.3 }}>INVENTARIO ANULADO</span>
        <span style={{ fontSize:11.5, color:AN.ink }}>
          {fmtFechaHoraCL(inv.anulado_at)} · {inv.anulado_nombre || '—'}
          {inv.estado_antes_anulacion ? ` · estaba ${etqEstado(inv.estado_antes_anulacion).toLowerCase()}` : ''}
        </span>
      </div>
      <div style={{ fontSize:12, color:AN.ink, marginTop:4, lineHeight:1.45 }}>
        <strong>Motivo:</strong> {inv.motivo_anulacion || '—'}
      </div>
      {inv.reemplazado_por && (
        <div style={{ fontSize:11.5, color:AN.ink, marginTop:2 }}>Reemplazado por <strong>{inv.reemplazado_por}</strong></div>
      )}
      <div style={{ fontSize:10.5, color:AN.slate, marginTop:4 }}>
        No cuenta en indicadores, ajustes pendientes, bitácora ni análisis.
      </div>
      {admin && !abierto && (
        <div style={{ marginTop:6 }}>
          <button type="button" style={{ ...btn('link'), color:AN.navy }}
            onClick={() => { setMotivo(''); setError(''); setAbierto(true) }}
            title="Solo administradores de Logística. La restauración queda en el historial.">
            Restaurar
          </button>
        </div>
      )}
      {formulario}
    </div>
  )

  return (
    <div style={{ marginTop:6 }}>
      {!abierto && (
        <button type="button" style={btn('link')}
          onClick={() => { setMotivo(''); setError(''); setAbierto(true) }}
          title="Solo administradores de Logística. La anulación queda en el historial y se puede revertir.">
          Anular inventario
        </button>
      )}
      {formulario}
    </div>
  )
}
