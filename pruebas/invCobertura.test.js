// Cobertura por valor y exactitud valorizada (F13). Datos inventados.
import test from 'node:test'
import assert from 'node:assert/strict'
import { coberturaValor, skusContados } from '../src/logistica/invCobertura.js'
import { exactitudValor } from '../src/logistica/invEri.js'

const P = (sucursal_codigo, sku, tipo_producto, stock_actual, precio_costo) => ({ sucursal_codigo, sku, tipo_producto, stock_actual, precio_costo })
test('la cobertura va por producto y valor, y ordena lo que falta', () => {
  const contados = skusContados([{ sku: ' a1 ', stock_fisico: 0, inv: 'X' }, { sku: 'A2', stock_fisico: null, inv: 'X' }, { sku: 'A1', stock_fisico: 3, inv: 'ZZ' }], d => ({ X: 'lg' })[d.inv])
  assert.deepEqual([...contados], ['lg|A1'])
  const r = coberturaValor([P('lg', 'A1', 'PISOS', 10, 100), P('lg', 'A2', 'SIDING', 5, 100), P('lg', 'A3', 'DECK', 25, 100), P('lg', 'A4', 'DECK', 0, 100), P('mp', 'A1', 'PISOS', 1, 100)], contados)
  assert.deepEqual(r.map(x => [x.suc, Math.round(x.pct)]), [['mp', 0], ['lg', 25]])
  assert.deepEqual(r[1].faltan.map(c => c.cat), ['DECK', 'SIDING'])
})
test('la exactitud valorizada no compensa faltantes con sobrantes', () => {
  const l = [{ stock_sistema: 10, stock_fisico: 9, costo_unitario: 100 }, { stock_sistema: 10, stock_fisico: 11, costo_unitario: 100 }, { stock_sistema: 5, stock_fisico: null, costo_unitario: 1000 }]
  assert.equal(exactitudValor(l), 90); assert.equal(exactitudValor([]), null)
  assert.equal(exactitudValor([{ stock_sistema: 1, stock_fisico: 9, costo_unitario: 10 }]), 0)
})
