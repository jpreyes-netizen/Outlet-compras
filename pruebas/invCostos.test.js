import test from 'node:test'
import assert from 'node:assert/strict'
import { elegirCosto, lineasPorCostear, lineasSinRevisarCosto, lineasSinCosto } from '../src/logistica/invCostos.js'
// Datos inventados: el repositorio es público.
const L = (id, sis, fin, costo) => ({ id, sku: 'K' + id, stock_sistema: sis, stock_fisico: fin, costo_unitario: costo })

test('B4 · el costo se toma en el orden pedido y dice de dónde salió', () => {
  const f = { promedio: { valor: 1650, fecha: '2026-11-04' }, compra: { valor: 1500, fecha: '2026-10-01', origen: 'OC-NAC-000001' }, ultimo: { valor: 1422 } }
  assert.deepEqual(elegirCosto(f), { valor: 1650, origen: 'Promedio de BSALE en la empresa (04-11-2026)', fuente: 'promedio' })
  assert.equal(elegirCosto({ ...f, promedio: { valor: 0 } }).origen, 'Última compra OC-NAC-000001 (01-10-2026)')
  assert.equal(elegirCosto({ ultimo: f.ultimo }).fuente, 'erp'); assert.equal(elegirCosto({}), null)
})
test('B4 · revisa el costo de lo encontrado, no de lo que ya venía valorizado en la foto', () => {
  const ls = [L(1, 10, 9, 500), L(2, 0, 3, 700), L(3, 0, 0, 0), L(4, 5, 8, 0), L(5, 7, 12, 90)]
  assert.deepEqual(lineasPorCostear(ls).map(d => d.id), [2, 4])
  assert.deepEqual(lineasPorCostear(ls, { movimientos: { 5: { foto: 0, actual: 7 } } }).map(d => d.id), [2, 4, 5])
  assert.deepEqual(lineasSinRevisarCosto(ls, { costosLinea: { 2: { origen: 'x' } } }).map(d => d.id), [4])
})
test('B4 · ninguna diferencia va al ajuste en $0', () => {
  assert.deepEqual(lineasSinCosto([L(1, 0, 3, 0), L(2, 4, 4, 0), L(3, 4, 0, 0), L(4, 0, 2, 10)]).map(d => d.id), [1])
})
