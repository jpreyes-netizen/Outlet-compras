// ═══════════════════════════════════════════════════════════════════
// invParticipantes.js — Quién hizo qué en un inventario
// Outlet de Puertas · Módulo Logística
// Reglas puras (sin red ni React): quién contó, digitó, recontó, autorizó y
// cerró, según lo que quedó guardado en el documento y en sus líneas.
// ═══════════════════════════════════════════════════════════════════
import { leerToma } from './invPlanillas.js'
import { fueRecontada } from './invCierre.js'

/** Nombre para comparar: sin tildes, en minúsculas y sin espacios repetidos. */
export const claveNombre = n => String(n ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Separa "Juan Pérez y Ana Soto", "Juan Pérez / Ana Soto" o "Juan Pérez- Ana Soto" en nombres
 * sueltos. Un guion sin espacios separa solo si a cada lado hay nombre y apellido:
 * "Ana Pérez-Soto" es una persona.
 */
export const separarNombres = txt => String(txt ?? '').split(/\s*[,;/+&\n]\s*|\s+[-–—]\s*|\s*[-–—]\s+|\s+(?:y|e)\s+/i)
  .flatMap(x => { const ps = x.split(/[-–—]/); return ps.length > 1 && ps.every(p => p.trim().includes(' ')) ? ps : [x] })
  .map(x => x.trim()).filter(x => x.length > 1)

const unicos = lista => {
  const m = new Map()
  lista.forEach(n => { const k = claveNombre(n); if (k && !m.has(k)) m.set(k, String(n).trim()) })
  return [...m.values()].sort((a, b) => a.localeCompare(b, 'es'))
}

/**
 * Personas del documento por función. Contó: la pareja de cada planilla y el
 * nombre con que quedó cada conteo. Digitó: quien dio por terminada la planilla o
 * confirmó en 0 una línea sin conteo, que no es un reconteo.
 */
export function participantes(inv = {}, lineas = []) {
  const t = leerToma(inv?.toma)
  const pls = Object.values(t.planillas || {}).filter(Boolean)
  const contaron = [], digitaron = [], recontaron = []
  pls.forEach(p => {
    [p.pareja, p.ca, p.cb].forEach(x => contaron.push(...separarNombres(x)));
    [p.a?.por, p.b?.por, p.f?.por].forEach(x => { if (x) digitaron.push(x) })
  })
  for (const d of lineas || []) {
    if (!d) continue
    if (d.contador1_nombre) contaron.push(...separarNombres(d.contador1_nombre))
    if (d.contador2_nombre) contaron.push(...separarNombres(d.contador2_nombre))
    if (d.reconteo_by) (fueRecontada(d) ? recontaron : digitaron).push(...separarNombres(d.reconteo_by))
  }
  return {
    contaron: unicos(contaron), digitaron: unicos(digitaron), recontaron: unicos(recontaron),
    inicio: inv?.en_conteo_por || null, concilio: inv?.conciliacion_por || null,
    autorizo: t.autorizacion?.por || inv?.autorizado_por || null, cerro: inv?.cerrado_por || null,
  }
}
