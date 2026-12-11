// ═══════════════════════════════════════════════════════════════════════════
// RecAnular.jsx — Anular y restaurar recepciones con justificación
// Outlet de Puertas · Módulo Logística
//
// Pedido de JP (09-12-2026): las recepciones duplicadas no se borran, se
// anulan con motivo, quién y cuándo, igual que los inventarios. Una recepción
// anulada sale de la lista, de los indicadores, del aviso "sin OC" y de la
// Conciliación OC, pero se puede consultar (filtro de estado "Anulada") y un
// administrador la puede restaurar al estado que tenía.
//
// Solo administradores de Logística (rol admin real, no "ver como").
// La regla la impone la base: fn_log_rec_anular / fn_log_rec_restaurar
// (SECURITY DEFINER) validan el rol y el motivo; no se anula una recepción
// conectada a Compras; un trigger impide entrar o salir de "anulada" por otra
// vía y conectar a Compras una recepción anulada.
//
// SQL: supabase/sql/2026-12-09_logistica_rec_anulacion.sql
// ═══════════════════════════════════════════════════════════════════════════

import React, { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { esAdminLog, fmtFechaHoraCL } from './InvAnular.jsx'

export const MIN_MOTIVO_REC = 15
export const ESTADO_ANULADA = 'anulada'

const AN = {
  navy:'#16213E', ink:'#1C1C1E', slate:'#6E6E73', line:'#DADADF',
  rojo:'#B42318', rojoBg:'#FCF3F1', ambar:'#B25E09',
}

const ETQ_ESTADO = { completado:'completada', en_curso:'en curso', pendiente:'pendiente', rechazado:'rechazada' }
const etqEstado = e => ETQ_ESTADO[e] || e || '—'

/** ¿La recepción está anulada? */
export const esAnulada = r => r?.estado === ESTADO_ANULADA

const SIN_SQL = /Could not find the function|PGRST202|function .* does not exist/i
const msgError = (error, porDefecto) => {
  const m = String(error?.message || '').trim()
  if (SIN_SQL.test(m))
    return 'Falta aplicar en la base la actualización de anulación de recepciones (SQL del 09-12-2026). Avisa a soporte.'
  return m || porDefecto
}

const MSG_CONECTADA = 'Esta recepción está conectada a Compras, así que no se anula. ' +
  'Si es un duplicado, anula la copia que no está conectada.'

/**
 * Anula una recepción. La validación definitiva la hace fn_log_rec_anular en la base.
 * @param conectada    true si está conectada a Compras (compras_recepcion_id o una recepción de Compras que la apunta)
 * @param duplicadoDe  id de la recepción que queda vigente, si es una copia
 * @returns {Promise<object>} la recepción anulada
 */
export async function anularRecepcion({ rec, cu, motivo, conectada = false, duplicadoDe = null, sb = supabase }) {
  if (!rec?.id) throw new Error('No se encontró la recepción.')
  if (!esAdminLog(cu)) throw new Error('Solo un administrador de Logística puede anular recepciones.')
  if (esAnulada(rec)) throw new Error('La recepción ya está anulada.')
  if (conectada || rec.compras_recepcion_id) throw new Error(MSG_CONECTADA)
  const mot = String(motivo || '').trim()
  if (mot.length < MIN_MOTIVO_REC)
    throw new Error(`Escribe el motivo de la anulación (al menos ${MIN_MOTIVO_REC} caracteres).`)
  const { data, error } = await sb.rpc('fn_log_rec_anular',
    { p_id: rec.id, p_motivo: mot, p_duplicado_de: duplicadoDe || null })
  if (error) throw new Error(msgError(error, 'No se pudo anular la recepción.'))
  const fila = Array.isArray(data) ? data[0] : data
  if (!fila || fila.estado !== ESTADO_ANULADA)
    throw new Error('La base no confirmó la anulación. Recarga la página y revisa la recepción.')
  return fila
}

/**
 * Restaura una recepción anulada al estado que tenía. Valida fn_log_rec_restaurar.
 * @returns {Promise<object>} la recepción restaurada
 */
export async function restaurarRecepcion({ rec, cu, motivo, sb = supabase }) {
  if (!rec?.id) throw new Error('No se encontró la recepción.')
  if (!esAdminLog(cu)) throw new Error('Solo un administrador de Logística puede restaurar recepciones.')
  if (!esAnulada(rec)) throw new Error('La recepción no está anulada.')
  const mot = String(motivo || '').trim()
  if (mot.length < MIN_MOTIVO_REC)
    throw new Error(`Escribe el motivo de la restauración (al menos ${MIN_MOTIVO_REC} caracteres).`)
  const { data, error } = await sb.rpc('fn_log_rec_restaurar', { p_id: rec.id, p_motivo: mot })
  if (error) throw new Error(msgError(error, 'No se pudo restaurar la recepción.'))
  const fila = Array.isArray(data) ? data[0] : data
  if (!fila || esAnulada(fila))
    throw new Error('La base no confirmó la restauración. Recarga la página y revisa la recepción.')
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
 * Aviso de recepción anulada (todos lo ven) + acción Anular o Restaurar (solo administradores).
 * No muestra nada a quien no es administrador si la recepción no está anulada.
 * @param rec        recepción (log_recepciones)
 * @param cu         usuario efectivo de Logística
 * @param conectada  true si está conectada a Compras
 * @param onCambio   recibe la recepción actualizada
 */
export default function RecAnular({ rec, cu, conectada = false, onCambio }) {
  const [abierto, setAbierto]     = useState(false)
  const [motivo, setMotivo]       = useState('')
  const [error, setError]         = useState('')
  const [guardando, setGuardando] = useState(false)
  const [original, setOriginal]   = useState(null)

  const anulada = esAnulada(rec)
  useEffect(() => {
    if (!anulada || !rec?.duplicado_de) { setOriginal(null); return }
    let vivo = true
    supabase.from('log_recepciones').select('id,numero_documento,fecha_recepcion,tipo_documento')
      .eq('id', rec.duplicado_de).maybeSingle()
      .then(({ data }) => { if (vivo) setOriginal(data || null) })
    return () => { vivo = false }
  }, [anulada, rec?.duplicado_de])

  if (!rec?.id) return null
  const admin = esAdminLog(cu)
  if (!anulada && !admin) return null

  const bloqueo = !anulada && (conectada || !!rec.compras_recepcion_id)
  const largo   = motivo.trim().length
  const destino = etqEstado(rec.estado_antes_anulacion || 'completado')

  async function confirmar() {
    setGuardando(true); setError('')
    try {
      const fresca = anulada
        ? await restaurarRecepcion({ rec, cu, motivo })
        : await anularRecepcion({ rec, cu, motivo, conectada })
      setAbierto(false); setMotivo('')
      onCambio && onCambio(fresca)
    } catch (e) { setError(e.message || String(e)) }
    setGuardando(false)
  }
  const cerrar = () => { setAbierto(false); setError(''); setMotivo('') }

  const formulario = abierto && (
    <div style={{ marginTop:10, border:`1px solid ${AN.line}`, borderLeft:`3px solid ${anulada ? AN.navy : AN.rojo}`,
      borderRadius:3, background:'#fff', padding:'10px 12px' }}>
      {bloqueo ? (
        <div style={{ fontSize:12, color:AN.ink, lineHeight:1.5 }}>{MSG_CONECTADA}</div>
      ) : (<>
        <div style={{ fontSize:12, color:AN.ink, marginBottom:8, lineHeight:1.5 }}>
          {anulada
            ? <>Vuelve a quedar <strong>{destino}</strong> y cuenta otra vez en la lista e indicadores. Queda en el historial.</>
            : <>La recepción sale de la lista, de los indicadores y del aviso de recepciones sin OC. No se borra ni toca stock ni BSALE: queda en el historial y un administrador la puede restaurar.</>}
        </div>
        <textarea value={motivo} disabled={guardando}
          onChange={e => { setMotivo(e.target.value); setError('') }}
          placeholder={anulada
            ? 'Motivo de la restauración (obligatorio)'
            : 'Motivo de la anulación (obligatorio): por ejemplo, copia de la guía N° … registrada dos veces'}
          style={inp} />
        <div style={{ fontSize:10.5, color: largo >= MIN_MOTIVO_REC ? AN.slate : AN.ambar, marginTop:3 }}>
          {largo >= MIN_MOTIVO_REC ? 'Motivo suficiente.' : `Mínimo ${MIN_MOTIVO_REC} caracteres (van ${largo}).`}
        </div>
      </>)}
      {error && (
        <div role="alert" style={{ marginTop:8, padding:'7px 11px', borderRadius:3, fontSize:11.5,
          fontWeight:600, background:AN.rojoBg, color:AN.rojo }}>{error}</div>
      )}
      <div style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap', marginTop:8 }}>
        {!bloqueo && (
          <button type="button" onClick={confirmar} disabled={guardando || largo < MIN_MOTIVO_REC}
            style={{ ...btn(anulada ? 'solid' : 'peligro'), opacity: guardando || largo < MIN_MOTIVO_REC ? 0.55 : 1 }}>
            {guardando ? 'Guardando…' : anulada ? 'Restaurar recepción' : 'Anular recepción'}
          </button>
        )}
        <button type="button" onClick={cerrar} disabled={guardando} style={btn('ghost')}>
          {bloqueo ? 'Cerrar' : 'Cancelar'}
        </button>
      </div>
    </div>
  )

  if (anulada) return (
    <div role="status" style={{ marginTop:10, marginBottom:10, border:`1px solid ${AN.rojo}40`, borderLeft:`3px solid ${AN.rojo}`,
      borderRadius:3, background:AN.rojoBg, padding:'9px 12px' }}>
      <div style={{ display:'flex', gap:10, alignItems:'baseline', flexWrap:'wrap' }}>
        <span style={{ fontSize:12, fontWeight:700, color:AN.rojo, letterSpacing:0.3 }}>RECEPCIÓN ANULADA</span>
        <span style={{ fontSize:11.5, color:AN.ink }}>
          {fmtFechaHoraCL(rec.anulado_at)} · {rec.anulado_nombre || '—'}
          {rec.estado_antes_anulacion ? ` · estaba ${etqEstado(rec.estado_antes_anulacion)}` : ''}
        </span>
      </div>
      <div style={{ fontSize:12, color:AN.ink, marginTop:4, lineHeight:1.45 }}>
        <strong>Motivo:</strong> {rec.motivo_anulacion || '—'}
      </div>
      {rec.duplicado_de && (
        <div style={{ fontSize:11.5, color:AN.ink, marginTop:2 }}>
          Copia de la recepción vigente{original
            ? <> <strong>{original.tipo_documento || 'Documento'} N° {original.numero_documento || 'S/N'}</strong> del {original.fecha_recepcion || '—'}</>
            : ''}.
        </div>
      )}
      <div style={{ fontSize:10.5, color:AN.slate, marginTop:4 }}>
        No cuenta en la lista, indicadores, Conciliación OC ni en el aviso de recepciones sin OC.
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
    <div style={{ marginTop:6, marginBottom:6 }}>
      {!abierto && (
        <button type="button" style={btn('link')}
          onClick={() => { setMotivo(''); setError(''); setAbierto(true) }}
          title="Solo administradores de Logística. La anulación queda en el historial y se puede revertir.">
          Anular recepción
        </button>
      )}
      {formulario}
    </div>
  )
}
