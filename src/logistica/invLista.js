// ═══════════════════════════════════════════════════════════════════
// invLista.js — Pestañas de la lista y avisos por atraso (F8, F9 y F12)
// Outlet de Puertas · Módulo Logística
// Una sola regla para la lista, la portada y la campana. El correo de las 21:00 y
// el del día siguiente usan la misma en la base (fn_inv_avisos_conteo).
// Funciones puras (pruebas/invLista.test.js).
// ═══════════════════════════════════════════════════════════════════
import { hoyCL, horaCL, fechaCL } from './invFecha.js'

export const PESTANAS = [
  { k: 'curso', l: 'En curso' }, { k: 'plan', l: 'Planificados' }, { k: 'cerrados', l: 'Cerrados' },
  { k: 'historicos', l: 'Históricos importados' }, { k: 'anulados', l: 'Anulados' },
]
export function pestanaDe(inv) {
  if (inv?.estado === 'ANULADO') return 'anulados'
  if (inv?.es_historico) return 'historicos'
  if (inv?.estado === 'CERRADO') return 'cerrados'
  return ['BORRADOR', 'PRE_INVENTARIO'].includes(inv?.estado) ? 'plan' : 'curso'
}
/** Cuántos documentos hay en cada pestaña. */
export const contarPestanas = (invs = []) => invs.reduce((m, i) => { const k = pestanaDe(i); m[k] = (m[k] || 0) + 1; return m }, {})

export const HORA_LIMITE = '21:00'
/** Fecha de Chile en que empezó el conteo. */
export const diaConteo = inv => (inv?.fecha_en_conteo ? hoyCL(inv.fecha_en_conteo) : inv?.fecha_inicio_conteo ? String(inv.fecha_inicio_conteo).slice(0, 10) : inv?.created_at ? hoyCL(inv.created_at) : null)

/** ¿El documento requiere atención ahora? null o {k, l}. */
export function atencion(inv, ahora = new Date()) {
  if (!inv || inv.es_historico || ['CERRADO', 'ANULADO'].includes(inv.estado)) return null
  const hoy = hoyCL(ahora)
  if (['EN_CONTEO', 'CONCILIACION', 'EN_AUDITORIA'].includes(inv.estado)) {
    const dia = diaConteo(inv)
    if (dia && dia < hoy) return { k: 'SIN_CERRAR', l: `Se contó el ${fechaCL(dia)} y sigue sin cerrar` }
    if (inv.estado === 'EN_CONTEO' && horaCL(ahora) >= HORA_LIMITE) return { k: 'TARDE', l: `Sigue en conteo después de las ${HORA_LIMITE}` }
    return null
  }
  const plan = String(inv.fecha_planificada || '').slice(0, 10)
  return plan && plan < hoy ? { k: 'NO_CONTADO', l: `Era para el ${fechaCL(plan)} y no se ha contado` } : null
}
