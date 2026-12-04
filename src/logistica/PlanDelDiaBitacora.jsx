// ═══════════════════════════════════════════════════════════════════════════
// Planificación del día dentro de la Bitácora (solo lectura) · 04-12-2026
//
// Muestra lo que la planificación de turnos y tareas dejó para la bodega y la
// fecha de la bitácora: estado de la semana, personas en turno, eventos y cada
// actividad planificada con lo que dice la Bitácora (planificador_v_cumplimiento,
// reglas v2). No cambia ninguna regla de la Bitácora.
// Las vistas respetan los permisos de la planificación: sin acceso no hay filas.
// ═══════════════════════════════════════════════════════════════════════════
import { useEffect, useState } from 'react'
import { supabase } from '../supabase'

const C = {
  navy:'#16213E', ink:'#1C1C1E', slate:'#6E6E73', line:'#DADADF', lineSoft:'#ECECEF',
  rojo:'#B42318', verde:'#1E7A44', ambar:'#B25E09', bg:'#F7F7F9',
}
const COLOR_RESULTADO = {
  'Realizada': C.verde,
  'Parcial': C.ambar,
  'Planificada y marcada No aplica': C.rojo,
  'No realizada': C.rojo,
  'Sin registro en Bitácora': C.slate,
}
const ESTADO_SEMANA = { publicada: ['Semana publicada', C.verde], borrador: ['Semana en borrador', C.ambar] }

const lunesDe = f => {
  const d = new Date(f + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}
const fmtHoras = h => { const n = Number(h) || 0; return (Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.', ',')) + ' h' }
const fmtDia = f => new Date(f + 'T12:00:00').toLocaleDateString('es-CL', { day: 'numeric', month: 'long' })
const chip = (txt, color) => (
  <span style={{ display: 'inline-block', fontSize: 10.5, fontWeight: 700, letterSpacing: 0.3, color, border: `1px solid ${color}55`,
    background: `${color}12`, borderRadius: 3, padding: '2px 7px', whiteSpace: 'nowrap' }}>{txt}</span>
)

export default function PlanDelDiaBitacora({ bodega, fecha, onAbrir }) {
  const [d, setD] = useState(null)

  useEffect(() => {
    let vivo = true
    const leer = async () => {
      if (!bodega || !fecha) { setD(null); return }
      const { data: cen } = await supabase.from('planificador_centros').select('centro,nombre').eq('bodega_log', bodega).maybeSingle()
      if (!cen) { if (vivo) setD(null); return }
      const lunes = lunesDe(fecha)
      const [sem, act, ev, tu] = await Promise.all([
        supabase.from('planificador_documentos').select('estado:data->>estado').eq('path', `semanas/${cen.centro}_${lunes}`).maybeSingle(),
        supabase.from('planificador_v_cumplimiento')
          .select('actividad_codigo,actividad_bitacora,horas_planificadas,personas_planificadas,resultado,contradiccion_wms')
          .eq('centro', cen.centro).eq('fecha', fecha).order('actividad_bitacora'),
        supabase.from('planificador_v_eventos').select('evento_id,nombre,hora,personas_requeridas')
          .eq('centro', cen.centro).eq('fecha', fecha).eq('anulado', false).order('hora'),
        supabase.from('planificador_v_turnos').select('persona_id,asistencia_plan').eq('centro', cen.centro).eq('fecha', fecha),
      ])
      if (!vivo) return
      setD({
        cen, lunes,
        estado: sem.data?.estado || null,
        actividades: act.data || [],
        eventos: ev.data || [],
        enTurno: (tu.data || []).filter(t => (t.asistencia_plan || 'Trabaja') === 'Trabaja').length,
      })
    }
    leer().catch(() => { if (vivo) setD(null) })
    return () => { vivo = false }
  }, [bodega, fecha])

  if (!d) return null
  const [estadoTxt, estadoColor] = ESTADO_SEMANA[d.estado] || ['Semana sin planificar', C.slate]
  const sinPlan = !d.estado

  return (
    <div style={{ border: `1px solid ${C.line}`, borderLeft: `3px solid ${C.navy}`, borderRadius: 4, background: '#fff',
      padding: '12px 16px', marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: 1.2, color: C.slate, textTransform: 'uppercase' }}>
            Planificación de turnos y tareas
          </div>
          <div style={{ fontSize: 14, fontWeight: 800, color: C.ink, marginTop: 2 }}>
            Plan del {fmtDia(fecha)} · {d.cen.nombre}
          </div>
        </div>
        {chip(estadoTxt, estadoColor)}
        {onAbrir && (
          <button onClick={onAbrir} style={{ border: 'none', background: C.navy, color: '#fff', borderRadius: 3, padding: '6px 12px',
            fontSize: 11.5, fontWeight: 700, letterSpacing: 0.4, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            ABRIR PLANIFICACIÓN →
          </button>
        )}
      </div>

      {sinPlan ? (
        <div style={{ fontSize: 12.5, color: C.slate, marginTop: 8, lineHeight: 1.5 }}>
          La semana del {fmtDia(d.lunes)} todavía no está planificada para {d.cen.nombre}. Cuando la Dirección de Operaciones la
          cree, aquí se verá lo planificado para el día y cómo quedó cada actividad en la Bitácora.
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12.5, color: C.ink, marginTop: 8 }}>
            <span><b>{d.enTurno}</b> personas en turno</span>
            <span><b>{d.actividades.length}</b> actividades de la Bitácora con horas planificadas</span>
            {d.eventos.length > 0 && <span><b>{d.eventos.length}</b> eventos del día</span>}
          </div>
          {d.eventos.length > 0 && (
            <div style={{ fontSize: 12, color: C.slate, marginTop: 6, lineHeight: 1.6 }}>
              {d.eventos.map(e => (
                <span key={e.evento_id} style={{ marginRight: 14, whiteSpace: 'nowrap' }}>
                  <b style={{ color: C.ink }}>{e.hora || '—'}</b> {e.nombre}{e.personas_requeridas ? ` (${e.personas_requeridas} personas)` : ''}
                </span>
              ))}
            </div>
          )}
          {d.actividades.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10, fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: C.slate, fontSize: 10.5, letterSpacing: 0.8, textTransform: 'uppercase' }}>
                  <th style={{ padding: '4px 6px', fontWeight: 700 }}>Actividad</th>
                  <th style={{ padding: '4px 6px', fontWeight: 700 }}>Planificado</th>
                  <th style={{ padding: '4px 6px', fontWeight: 700 }}>En la Bitácora</th>
                </tr>
              </thead>
              <tbody>
                {d.actividades.map(a => (
                  <tr key={a.actividad_codigo} style={{ borderTop: `1px solid ${C.lineSoft}` }}>
                    <td style={{ padding: '5px 6px', color: C.ink, fontWeight: 600 }}>{a.actividad_bitacora}</td>
                    <td style={{ padding: '5px 6px', color: C.ink }}>
                      {fmtHoras(a.horas_planificadas)} · {a.personas_planificadas} {a.personas_planificadas === 1 ? 'persona' : 'personas'}
                    </td>
                    <td style={{ padding: '5px 6px' }}>
                      {chip(a.resultado, COLOR_RESULTADO[a.resultado] || C.slate)}
                      {a.contradiccion_wms && <span style={{ marginLeft: 6 }}>{chip('El WMS muestra movimiento', C.rojo)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  )
}
