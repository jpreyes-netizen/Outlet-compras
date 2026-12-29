// ═══════════════════════════════════════════════════════════════════
// invEmbalaje.js — Unidades por caja y por pallet de cada producto (F11)
// Outlet de Puertas · Módulo Logística
// Sale en la planilla impresa y en la digitación: ayuda a ver una cantidad que
// no calza con cajas cerradas. Es una ayuda, nunca bloquea. Tabla inv_embalaje
// (supabase/sql/2026-12-23_logistica_inv_trazabilidad.sql); sin ella no aparece.
// Funciones puras (pruebas/invEmbalaje.test.js). La lectura está en InvEmbalaje.jsx.
// ═══════════════════════════════════════════════════════════════════

export const claveSku = s => String(s ?? '').trim().toUpperCase()
export const pos = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0 }
const plur = (n, a, b) => `${n.toLocaleString('es-CL')} ${n === 1 ? a : b}`

/** 268 con caja 10 y pallet 250 → "1 pallet, 1 caja y 8 sueltas". null si no hay embalaje o la cantidad no sirve. */
export function desglose(cantidad, e) {
  const caja = pos(e?.caja), pallet = pos(e?.pallet)
  let r = Number(cantidad)
  if ((!caja && !pallet) || !Number.isFinite(r) || r <= 0) return null
  const p = []
  if (pallet) { const n = Math.floor(r / pallet); if (n) p.push(plur(n, 'pallet', 'pallets')); r -= n * pallet }
  if (caja) { const n = Math.floor(r / caja); if (n) p.push(plur(n, 'caja', 'cajas')); r -= n * caja }
  r = Math.round(r * 100) / 100
  if (r) p.push(plur(r, 'suelta', 'sueltas'))
  return { texto: p.length > 1 ? p.slice(0, -1).join(', ') + ' y ' + p.at(-1) : p[0], sueltas: r }
}

const cantidad = v => { const t = String(v ?? '').trim(); if (!t) return null; const n = Number(/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t.replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : NaN }
/**
 * Filas de un Excel (arreglo de arreglos) → {validas:[{sku,u_caja,u_pallet}], errores:[texto], ajenas:[sku]}.
 * Reconoce los encabezados que contengan SKU, caja y pallet, en cualquier orden.
 */
export function leerEmbalaje(filas = [], existe = () => true) {
  const t = x => String(x ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const h = filas.findIndex(f => (f || []).some(c => /\bsku\b/.test(t(c))) && (f || []).some(c => /caja|pallet/.test(t(c))))
  if (h < 0) return { validas: [], errores: ['No se encontraron las columnas SKU, Unidades por caja y Unidades por pallet.'], ajenas: [] }
  const col = r => filas[h].findIndex(c => r.test(t(c))), cs = col(/\bsku\b/), cc = col(/caja/), cp = col(/pallet/)
  const m = new Map(), errores = [], ajenas = []
  filas.slice(h + 1).forEach((f, i) => {
    const sku = claveSku(f?.[cs]); if (!sku) return
    const u_caja = cc < 0 ? null : cantidad(f[cc]), u_pallet = cp < 0 ? null : cantidad(f[cp])
    if (Number.isNaN(u_caja) || Number.isNaN(u_pallet)) return errores.push(`Fila ${h + i + 2}, ${sku}: las unidades deben ser un número mayor que 0.`)
    if (u_caja === null && u_pallet === null) return
    if (u_caja && u_pallet && u_pallet < u_caja) return errores.push(`Fila ${h + i + 2}, ${sku}: el pallet trae menos unidades que la caja.`)
    if (!existe(sku)) return ajenas.push(sku)
    m.set(sku, { sku, u_caja, u_pallet })
  })
  return { validas: [...m.values()], errores, ajenas }
}

/** Agrega el embalaje a las líneas de las planillas, para la impresión. */
export const conEmbalaje = (planillas = [], mapa) => (mapa?.size ? planillas.map(p => ({ ...p, lineas: p.lineas.map(d => ({ ...d, embalaje: mapa.get(claveSku(d.sku)) })) })) : planillas)
