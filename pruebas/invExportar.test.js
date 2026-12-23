import test from 'node:test'
import assert from 'node:assert/strict'
import { libroAjuste, COLUMNAS_BSALE, origenCosto } from '../src/logistica/invExportar.js'
import { participantes, separarNombres } from '../src/logistica/invParticipantes.js'

// Datos inventados: el repositorio es público.
const L = (id, sku, sis, fin, costo, extra = {}) => ({ id, sku, producto: `Producto ${sku}`, tipo_producto: 'PISOS', stock_sistema: sis, stock_fisico: fin, costo_unitario: costo, cat_abcd: 'C', ...extra })
const INV = { id: 'INV-PRUEBA-1', tipo_inventario: 'CICLICO', categorias_asignadas: ['PISOS'], fecha_corte_stock: '2026-12-22T21:43:00Z', cerrado_por: 'Jefa Uno', fecha_cierre: '2026-12-22',
  toma: { forma: 'FINAL', costos: { fecha: '2026-12-22' }, control: { cuadra: true }, planillas: { PISOS: { pareja: 'Ana Soto y Luis Vera', f: { por: 'Pía Rojas' } } } } }
const LINEAS = [
  L(1, 'A', 10, 8, 1000.5, { contador1_cantidad: 8, contador1_nombre: 'Ana Soto y Luis Vera' }), L(2, 'B', 5, 5, 200),
  L(3, 'C', 0, 3, 150, { hallazgo_inesperado: true }), L(4, 'D', 7, null, 90), L(5, 'E', 4, 9, 300, { requiere_reconteo: true }),
  L(6, 'F', 100, 101, 50, { reconteo_completado: true, reconteo_cantidad: 101, reconteo_by: 'Luis Vera' }),
]
const hoja = (l, i) => l.hojas[i].filas
const colSuma = (filas, i) => filas.slice(1).reduce((s, f) => s + f[i], 0)

test('D1 · cuatro hojas con los nombres pedidos', () => {
  assert.deepEqual(libroAjuste({ inv: INV, lineas: LINEAS }).hojas.map(h => h.nombre), ['1 Resumen', '2 Inventario', '3 Ajuste positivo', '4 Ajuste negativo'])
})
test('D1 · las hojas 3 y 4 suman lo mismo que los totales del documento', () => {
  const l = libroAjuste({ inv: INV, lineas: LINEAS })
  assert.equal(colSuma(hoja(l, 2), 2), l.totales.sobUds); assert.equal(colSuma(hoja(l, 2), 8), l.totales.sobMonto)
  assert.equal(colSuma(hoja(l, 3), 2), l.totales.falUds); assert.equal(colSuma(hoja(l, 3), 8), l.totales.falMonto)
  assert.deepEqual([l.totales.sobUds, l.totales.sobMonto, l.totales.falUds, l.totales.falMonto], [4, 500, 2, 2001])
})
test('D1 · empiezan con las columnas de la carga masiva de BSALE', () => {
  const l = libroAjuste({ inv: INV, lineas: LINEAS })
  assert.deepEqual(hoja(l, 2)[0].slice(0, 7), COLUMNAS_BSALE); assert.deepEqual(hoja(l, 3)[0].slice(0, 7), COLUMNAS_BSALE)
})
test('D1 · cantidades y montos van como número, no como texto', () => {
  const l = libroAjuste({ inv: INV, lineas: LINEAS })
  for (const i of [2, 3]) hoja(l, i).slice(1).forEach(f => { assert.equal(typeof f[2], 'number'); assert.equal(typeof f[7], 'number'); assert.equal(typeof f[8], 'number') })
})
test('D1 · el inventario trae encontrados (+), sin contar y "No aplica" con cantidad final', () => {
  const filas = hoja(libroAjuste({ inv: INV, lineas: LINEAS }), 1)
  const de = sku => filas.find(f => f[0] === sku)
  assert.equal(filas.length, LINEAS.length + 1)
  assert.match(de('C')[1], /^\(\+\) /)
  assert.equal(de('D')[7], ''); assert.equal(de('D')[12], 'Sin contar')
  assert.deepEqual(de('A').slice(4, 6), ['No aplica', 'No aplica'])
  assert.equal(de('E')[12], 'Falta recontar'); assert.equal(de('F')[6], 101)
})
test('D1 · en A y B se muestran los dos conteos', () => {
  const inv = { ...INV, toma: { ...INV.toma, forma: 'AB' } }
  const f = hoja(libroAjuste({ inv, lineas: [L(1, 'A', 10, 8, 10, { contador1_cantidad: 8, contador2_cantidad: 8 })] }), 1)[1]
  assert.deepEqual(f.slice(4, 6), [8, 8])
})
test('B1 · el costo dice de dónde salió', () => {
  assert.equal(origenCosto(LINEAS[0], INV.toma), 'Reporte de BSALE del 22-12-2026')
  assert.equal(origenCosto(LINEAS[2], INV.toma), 'Maestro del ERP')
  assert.equal(origenCosto(L(9, 'Z', 0, 1, 0), INV.toma), 'Sin costo')
})
test('quién contó, digitó y recontó, sin repetir nombres', () => {
  const p = participantes(INV, LINEAS)
  assert.deepEqual(p.contaron, ['Ana Soto', 'Luis Vera']); assert.deepEqual(p.digitaron, ['Pía Rojas']); assert.deepEqual(p.recontaron, ['Luis Vera'])
  assert.deepEqual(separarNombres('Ana Soto / Luis Vera, Eva Díaz'), ['Ana Soto', 'Luis Vera', 'Eva Díaz'])
  assert.deepEqual(separarNombres('Yasna Yáñez'), ['Yasna Yáñez'])
})
test('un guion separa a la pareja, pero no un apellido compuesto', () => {
  assert.deepEqual(separarNombres('Ana Soto- Luis Vera'), ['Ana Soto', 'Luis Vera']); assert.deepEqual(separarNombres('Ana Soto - Luis Vera'), ['Ana Soto', 'Luis Vera'])
  assert.deepEqual(separarNombres('Ana Soto-Luis Vera-Eva Díaz'), ['Ana Soto', 'Luis Vera', 'Eva Díaz'])
  assert.deepEqual(separarNombres('Ana Pérez-Soto y Luis Vera'), ['Ana Pérez-Soto', 'Luis Vera'])
})
test('confirmar en 0 una línea sin conteo es digitar, no recontar', () => {
  const cero = L(7, 'G', 4, 0, 10, { reconteo_completado: true, reconteo_cantidad: 0, reconteo_by: 'Pía Rojas' })
  assert.deepEqual(participantes(INV, [cero]).recontaron, []); assert.deepEqual(participantes(INV, [cero]).digitaron, ['Pía Rojas'])
  assert.deepEqual(participantes(INV, [{ ...cero, contador1_cantidad: 3 }]).recontaron, ['Pía Rojas'])
})
