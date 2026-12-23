// ═══════════════════════════════════════════════════════════════════
// invCruces.js — Cruces de código y productos duplicados (D8)
// Outlet de Puertas · Módulo Logística
//
// Cruce: a un producto le faltan casi las mismas unidades que le sobran a otro
// de la misma categoría con nombre parecido. Duplicado: dos códigos de la misma
// categoría con el mismo nombre. Funciones puras (pruebas/invCruces.test.js).
// ═══════════════════════════════════════════════════════════════════
import { diferenciaDe, categoriaDe } from './invPlanillas.js'

const palabras = t => [...new Set(String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/(\d)\s*[x×]\s*(?=\d)/g, '$1x').replace(/[^a-z0-9.]+/g, ' ').split(' ').filter(w => w.length > 1))]
/** Parecido de dos nombres: palabras en común ÷ palabras distintas (0 a 1). */
export function parecido(a, b) {
  const x = palabras(a), y = palabras(b)
  if (!x.length || !y.length) return 0
  const comunes = x.filter(w => y.includes(w)).length
  return comunes / new Set([...x, ...y]).size
}
export const claveCruce = (a, b) => [String(a), String(b)].sort().join('|')

/** Pares faltante–sobrante que se explican entre sí. `resueltos`: claves confirmadas o descartadas, que no se repiten. */
export function detectarCruces(lineas = [], { resueltos = new Set(), minParecido = 0.5, minCalce = 0.9, max = 20 } = {}) {
  const con = (lineas || []).filter(d => d && !d.cruce_confirmado_con && diferenciaDe(d))
  const falt = con.filter(d => diferenciaDe(d) < 0), sob = con.filter(d => diferenciaDe(d) > 0)
  const pares = []
  for (const f of falt) for (const s of sob) {
    if (categoriaDe(f) !== categoriaDe(s) || resueltos.has(claveCruce(f.sku, s.sku))) continue
    const uf = -diferenciaDe(f), us = diferenciaDe(s)
    if (Math.min(uf, us) / Math.max(uf, us) < minCalce) continue
    const sim = parecido(f.producto, s.producto)
    if (sim < minParecido) continue
    pares.push({ clave: claveCruce(f.sku, s.sku), falta: f, sobra: s, unidades: Math.min(uf, us), sim: Math.round(sim * 100), categoria: categoriaDe(f) })
  }
  // Un producto entra en un solo par: el de nombre más parecido y, si empatan, el de más unidades
  const usados = new Set(), out = []
  pares.sort((a, b) => b.sim - a.sim || b.unidades - a.unidades).forEach(p => {
    if (usados.has(p.falta.id) || usados.has(p.sobra.id)) return
    usados.add(p.falta.id); usados.add(p.sobra.id); out.push(p)
  })
  return out.slice(0, max)
}

/** Códigos distintos de una categoría con el mismo nombre (mismas palabras y medidas, en cualquier orden). */
export function detectarDuplicados(lineas = [], inactivos = null) {
  const g = new Map()
  for (const d of lineas || []) {
    const w = palabras(d?.producto)
    if (w.length < 2) continue
    const k = categoriaDe(d) + '|' + w.sort().join(' ')
    if (!g.has(k)) g.set(k, [])
    g.get(k).push(d)
  }
  return [...g.values()].filter(ds => new Set(ds.map(d => String(d.sku))).size > 1)
    .map(ds => ({ categoria: categoriaDe(ds[0]), producto: ds[0].producto, lineas: ds.map(d => ({ sku: d.sku, producto: d.producto, stock: Number(d.stock_sistema) || 0, inactivo: !!inactivos?.has(String(d.sku || '').trim().toUpperCase()) })) }))
}
