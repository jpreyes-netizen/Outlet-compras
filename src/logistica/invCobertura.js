// ═══════════════════════════════════════════════════════════════════
// invCobertura.js — Qué parte del valor de cada bodega ya se contó (F13)
// Outlet de Puertas · Módulo Logística
// Cobertura = valor del stock de hoy de los productos contados en el período ÷
// valor del stock de hoy de la bodega. Va por producto, así que un cíclico parcial
// suma solo lo que contó. Función pura (pruebas/invCobertura.test.js).
// ═══════════════════════════════════════════════════════════════════
const clave = s => String(s ?? '').trim().toUpperCase()

/**
 * productos: filas de log_productos; contados: Set de 'bodega|SKU'.
 * Devuelve por bodega {suc, valor, cubierto, pct, faltan:[{cat, valor, pct}]}, de menor a mayor cobertura.
 */
export function coberturaValor(productos = [], contados = new Set()) {
  const m = new Map()
  for (const p of productos || []) {
    const v = (Number(p.stock_actual) || 0) * (Number(p.precio_costo) || 0); if (!(v > 0)) continue
    const x = m.get(p.sucursal_codigo) || { suc: p.sucursal_codigo, valor: 0, cubierto: 0, cats: new Map() }
    x.valor += v
    if (contados.has(`${p.sucursal_codigo}|${clave(p.sku)}`)) x.cubierto += v
    else { const c = String(p.tipo_producto || 'Sin categoría').trim(); x.cats.set(c, (x.cats.get(c) || 0) + v) }
    m.set(p.sucursal_codigo, x)
  }
  return [...m.values()].map(({ cats, ...x }) => ({ ...x, pct: x.cubierto / x.valor * 100, faltan: [...cats].map(([cat, valor]) => ({ cat, valor, pct: valor / x.valor * 100 })).sort((a, b) => b.valor - a.valor) }))
    .sort((a, b) => a.pct - b.pct)
}
/** Productos contados en un conjunto de líneas: Set de 'bodega|SKU'. */
export const skusContados = (lineas = [], bodegaDe) => new Set((lineas || []).filter(d => d.stock_fisico !== null && d.stock_fisico !== undefined && bodegaDe(d)).map(d => `${bodegaDe(d)}|${clave(d.sku)}`))
