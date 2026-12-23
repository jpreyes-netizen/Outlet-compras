/* ════════════════════════════════════════════════════════════════════
   EQUIVALENCIAS entre productos (23-12-2026) — reglas de pareo, sin pantalla ni base de datos.
   Son las mismas de la base (fn_cmp_equiv_norm, fn_cmp_equiv_factor y el pareo de fn_cmp_equivalencias en
   supabase/sql/2026-12-23_compras_equivalencias.sql). Si cambia una, cambia la otra.
   Aquí sirven para mostrar qué entra a un grupo mientras se edita y para revisar una línea de OC antes de guardarla.
   ════════════════════════════════════════════════════════════════════ */

const TILDES = { Á: 'A', É: 'E', Í: 'I', Ó: 'O', Ú: 'U', Ü: 'U', Ñ: 'N', '×': 'X', '*': 'X' }

/* Texto comparable: mayúsculas, sin tildes, con las medidas escritas igual (150*9*2400 = 150X9X2400) */
export const eqNorm = t => String(t ?? '').toUpperCase().replace(/[ÁÉÍÓÚÜÑ×*]/g, c => TILDES[c]).replace(/\s+/g, ' ').trim()

export const eqPalabras = s => String(s ?? '').split(',').map(eqNorm).filter(Boolean)
const contiene = (norm, palabras) => palabras.some(p => norm.includes(p))

/* Cuánto aporta una unidad: m² o metros según las medidas del nombre; si no trae, el factor del grupo */
export function eqFactor(nombre, unidad, base) {
  const b = Number(base) || 1
  if (unidad !== 'm²' && unidad !== 'm') return b
  const t = eqNorm(nombre), n = x => Number(String(x).replace(',', '.'))
  let v = null
  const m = t.match(/(\d{1,4}(?:[.,]\d+)?)X(\d{1,4}(?:[.,]\d+)?)X(\d{1,4}(?:[.,]\d+)?)/)
  if (m) {
    const d = [n(m[1]), n(m[2]), n(m[3])].sort((x, y) => x - y)
    v = unidad === 'm' ? d[2] / 1000 : d[1] * d[2] / 1e6
  } else if (unidad === 'm') {
    const l = t.match(/(\d{1,2}[.,]\d{1,2}) ?MT?S?(?![A-Z0-9_])/)
    if (l) v = n(l[1])
  }
  return v != null && v >= 0.1 && v <= 10 ? Math.round(v * 1e4) / 1e4 : b
}

/* Primera línea (color, formato o diseño) cuyas palabras calzan; '' si ninguna */
export const eqLinea = (nombre, lineas) => {
  const t = eqNorm(nombre)
  return (lineas || []).find(l => contiene(t, eqPalabras(l.p)))?.n || ''
}

export const eqCalza = (nombre, grupo) => {
  const t = eqNorm(nombre)
  return contiene(t, eqPalabras(grupo.palabras)) && !contiene(t, eqPalabras(grupo.excluir))
}

/* Grupo de un producto por su nombre: los activos primero, después por orden */
export const eqGrupoDe = (nombre, grupos) => [...(grupos || [])]
  .sort((a, b) => (b.activo ? 1 : 0) - (a.activo ? 1 : 0) || (a.orden ?? 100) - (b.orden ?? 100) || a.id - b.id)
  .find(g => eqCalza(nombre, g)) || null

/* Códigos de diseño del nombre (WT139, A005, 60721, LS2518…): sirven para reconocer el mismo diseño en otra medida.
   Se descartan las medidas (155X8X2400, 2000X700MMX43MM, 2,90, 3MT) y los números sueltos cortos. */
export function eqCodigos(nombre) {
  const t = eqNorm(nombre).replace(/(^|[^A-Z0-9])\d+(?:[.,]\d+)? ?(?:MM|MT|CM|M)?(?: ?X ?\d+(?:[.,]\d+)? ?(?:MM|MT|CM|M)?)+(?![A-Z0-9])/g, '$1 ').replace(/\d+[.,]?\d* ?(?:MM|MTS?|CM|M|KG|GR|ML|M2)(?![A-Z0-9])/g, ' ')
  const out = new Set()
  for (const w of t.split(/[^A-Z0-9]+/)) {
    if (!/\d/.test(w)) continue
    if (/^\d+$/.test(w) ? w.length >= 4 : w.length >= 3) out.add(w)
  }
  return out
}
const comparte = (a, b) => { for (const x of a) if (b.has(x)) return true; return false }

/* Lo que un producto puede ceder a sus equivalentes: lo que tiene y lo que viene, menos lo que necesita para sí (su stock objetivo) */
const viene = (m, contar) => (Number(m.camino) || 0) + (contar ? Number(m.reaprobacion) || 0 : 0)
export const eqCede = (m, contar = true) => Math.max(0, (Number(m.stock) || 0) + viene(m, contar) - (Number(m.nivel_maximo) || 0))

/* Pareo de un grupo: para cada producto que el sistema pide, qué lo cubre.
   miembros = filas de cmp_equiv_miembro · contar = true si las OC que volvieron a aprobación cuentan.
   propio  = el mismo SKU viene en una OC que volvió a aprobación (el cálculo no la ve en tránsito)
   directo = equivalentes con el mismo código de diseño, o de la misma línea si el grupo se compensa por línea, que pueden ceder
   comparte = los mismos, cuando ninguno puede ceder pero algo tienen o traen: entre todos alcanza, o no, según el cálculo del grupo
   tipo    = falta (queda algo por comprar) · directo · categoria (lo cubren otros diseños: no viene el suyo) */
export function eqParear(miembros, { modo = 'categoria', contar = true } = {}) {
  const cod = new Map(miembros.map(m => [m.sku, eqCodigos(m.producto)]))
  return miembros.filter(m => Number(m.pide) > 0).map(m => {
    const propio = contar ? Number(m.reaprobacion) || 0 : 0
    const pares = miembros
      .filter(x => x.sku !== m.sku && (comparte(cod.get(m.sku), cod.get(x.sku)) || (modo === 'linea' && m.linea && x.linea === m.linea)))
      .map(x => ({ ...x, viene: viene(x, contar), cede: eqCede(x, contar), equivale: eqCede(x, contar) * Number(x.factor) / Number(m.factor) }))
    const directo = pares.filter(x => x.cede > 0).sort((a, b) => b.equivale - a.equivale)
    const queda = Number(m.queda) || 0
    return {
      ...m, propio, directo, comparte: propio > 0 || directo.length ? [] : pares.filter(x => x.viene > 0).sort((a, b) => b.viene * b.factor - a.viene * a.factor), uDirecto: propio + directo.reduce((a, x) => a + x.equivale, 0),
      cubierto: Number(m.pide) - queda, monto: Number(m.pide) * (Number(m.costo_unitario) || 0), montoQueda: queda * (Number(m.costo_unitario) || 0),
      dias: Number(m.demanda_dia) > 0 ? Number(m.stock) / Number(m.demanda_dia) : null,
      tipo: queda >= Number(m.pide) ? 'falta' : propio > 0 || directo.length || (modo === 'linea' && m.linea) ? 'directo' : 'categoria',
    }
  }).sort((a, b) => b.monto - a.monto || b.pide - a.pide)
}

/* Producto más parecido del maestro para un SKU nuevo: mismo código de diseño y palabras en común */
const VACIAS = new Set(['PARA', 'CON', 'TIPO', 'MODELO', 'DISENO', 'STOCK', 'UNICO', 'NORMAL', 'CALIDAD', 'MEJOR', 'WPC', 'PVC'])
const palabrasDe = t => new Set(eqNorm(t).split(/[^A-Z]+/).filter(w => w.length >= 4 && !VACIAS.has(w)))
export const eqIndice = productos => productos.map(p => ({ p, c: eqCodigos(p.producto), w: palabrasDe(p.producto) }))
export function eqParecido(nombre, indice) {
  const c = eqCodigos(nombre), w = palabrasDe(nombre)
  let mejor = null
  for (const { p, c: pc, w: pw } of indice) {
    const comunes = [...pw].filter(x => w.has(x)).length
    const mismoCodigo = comparte(c, pc)
    const pts = comunes + (mismoCodigo ? 1.5 : 0)
    if (comunes >= 1 && pts >= 2 && (!mejor || pts > mejor.pts)) mejor = { ...p, pts, mismoCodigo }
  }
  return mejor
}

/* Cuánto faltaría en un cálculo de grupo si las OC que volvieron a aprobación no se aprobaran (misma regla: al cruzar el punto de reorden) */
export function eqSinReaprobacion(r) {
  const re = Number(r.reaprobacion) || 0, pide = Number(r.pide) || 0
  if (!re || !(pide > 0) || !(Number(r.demanda_dia) > 0)) return 0
  const pos = Number(r.posicion) - re, falta = pos <= Number(r.punto_reorden) ? Number(r.nivel_maximo) - pos : 0
  return Math.max(0, Number(r.pide_monto) * Math.min(1, falta / pide) - Number(r.falta_monto))
}

/* Lo que conviene mirar antes de confiar en que un grupo está cubierto */
export function eqAvisos({ grupo, resultados, miembros, pareo, hoy, contar = true }) {
  const out = [], dias = f => f ? Math.round((new Date(String(f).slice(0, 10) + 'T12:00:00') - new Date(hoy + 'T12:00:00')) / 864e5) : null
  // una línea que sola tendría que pedirse, mientras el resto de la categoría la cubre
  if (grupo.modo === 'categoria' && !resultados.some(r => r.linea === '*' && Number(r.falta) > 0)) for (const r of resultados) {
    if (r.linea === '*' || !r.linea || !(Number(r.demanda_dia) > 0)) continue
    const d = dias(r.fecha_pedido)
    if (Number(r.falta) > 0 || (d != null && d <= 30)) out.push({ k: 'linea', linea: r.linea, meses: Number(r.posicion) / Number(r.demanda_dia) / 30, fecha: Number(r.falta) > 0 ? null : String(r.fecha_pedido).slice(0, 10) })
  }
  const solos = pareo.filter(p => p.tipo === 'categoria' && ['A', 'B'].includes(p.clasif_abcd) && p.dias != null && p.dias <= 30)
  if (solos.length) out.push({ k: 'diseno', agotados: solos.filter(p => p.dias < 1), pronto: solos.filter(p => p.dias >= 1) })
  const ocs = s => { const m = new Map(); miembros.forEach(x => (x.ocs || []).filter(o => o.s === s).forEach(o => { const v = m.get(o.oc) || { oc: o.oc, f: o.f, n: 0, q: 0 }; v.n++; v.q += Number(o.q) || 0; m.set(o.oc, v) })); return [...m.values()].sort((a, b) => a.oc.localeCompare(b.oc)) }
  if (contar) {
    const monto = resultados.filter(r => r.aplica).reduce((a, r) => a + eqSinReaprobacion(r), 0)
    if (monto > 0) out.push({ k: 'reaprobacion', monto, ocs: ocs('reaprobacion') })
  } else if (ocs('reaprobacion').length) out.push({ k: 'reaprobacion_no', cuanto: Number(resultados.find(r => r.linea === '*')?.reaprobacion) || 0, ocs: ocs('reaprobacion') })
  const v = ocs('vencida'), nuevas = new Set(miembros.filter(m => !m.en_calculo).flatMap(m => (m.ocs || []).filter(o => o.s === 'vencida').map(o => o.oc)))
  const noCuentan = v.filter(o => nuevas.has(o.oc))
  if (noCuentan.length) out.push({ k: 'vencida', ocs: noCuentan })
  const pa = ocs('por_aprobar')
  if (pa.length) out.push({ k: 'por_aprobar', ocs: pa })
  return out
}

const fN = n => new Intl.NumberFormat('es-CL').format(Math.round(n || 0))

/* Nueva OC: una línea que no está en el cálculo (escrita a mano o SKU nuevo) se contrasta con su grupo.
   eq = { grupos, res } de los grupos activos y sus resultados que aplican → { n: 'alerta' | 'info', t } o null si no hay con qué comparar */
export function eqControlLinea(nombre, cantidad, { grupos, res }) {
  const g = eqGrupoDe(nombre, (grupos || []).filter(x => x.activo))
  if (!g) return null
  const linea = eqLinea(nombre, g.lineas), r = (res || []).find(x => x.grupo_id === g.id && (x.linea === '*' || x.linea === linea))
  if (!r || !(Number(r.demanda_dia) > 0)) return null
  const de = g.nombre + (r.linea !== '*' && r.linea ? ` ${r.linea}` : ''), falta = Number(r.falta) || 0, u = cantidad * eqFactor(nombre, g.unidad, g.factor_base), un = g.unidad === 'u' ? 'u' : g.unidad
  if (!(falta > 0)) return { n: 'alerta', t: `equivale a ${de}, que con lo que hay y viene alcanza para ${(Number(r.posicion) / Number(r.demanda_dia) / 30).toLocaleString('es-CL', { maximumFractionDigits: 1 })} meses: no hace falta comprar por ahora` }
  if (u > falta * 1.5) return { n: 'alerta', t: `equivale a ${de}: pides ${fN(u)} ${un} y al grupo le faltan ${fN(falta)}` }
  return { n: 'info', t: `equivale a ${de}: al grupo le faltan ${fN(falta)} ${un}` }
}

/* Plan de compras: en su próximo pedido, un grupo compra lo que le falta al grupo y no la suma de sus productos.
   filas = productos que no se piden hoy; cant = unidades que pediría cada uno por separado → función con las unidades ajustadas */
export function eqPlan(filas, cant, { res, miembros }) {
  const m = new Map((miembros || []).map(x => [x.sku, x])), g = new Map((res || []).filter(x => x.aplica).map(x => [`${x.grupo_id}|${x.linea}`, x])), suma = new Map()
  const de = sku => { const x = m.get(sku); return x ? g.get(`${x.grupo_id}|*`) || g.get(`${x.grupo_id}|${x.linea}`) : null }
  const pide = new Set(filas.map(f => f.sku))
  for (const f of filas) { const k = de(f.sku); if (k) suma.set(k, (suma.get(k) || 0) + cant(f) * Number(m.get(f.sku).factor)) }
  return f => {
    const k = pide.has(f.sku) ? de(f.sku) : null, u = cant(f)
    if (!k) return u
    const tope = Number(k.nivel_maximo) - Number(k.punto_reorden)
    return tope > 0 && suma.get(k) > tope ? Math.ceil(u * tope / suma.get(k)) : u
  }
}
