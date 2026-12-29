// Unidades por caja y por pallet (F11). Datos inventados.
import test from 'node:test'
import assert from 'node:assert/strict'
import { desglose, leerEmbalaje } from '../src/logistica/invEmbalaje.js'

test('una cantidad se separa en pallets, cajas y sueltas', () => {
  assert.deepEqual(desglose(268, { caja: 10, pallet: 250 }), { texto: '1 pallet, 1 caja y 8 sueltas', sueltas: 8 })
  assert.deepEqual(desglose(500, { pallet: 250 }), { texto: '2 pallets', sueltas: 0 })
  assert.equal(desglose(10, null), null); assert.equal(desglose(0, { caja: 5 }), null)
})
test('el Excel acepta los encabezados en cualquier orden y avisa lo que no sirve', () => {
  const r = leerEmbalaje([['Embalaje de productos'], ['Producto', 'Unidades por pallet', 'SKU', 'Unidades por caja'], ['Uno', 250, ' pi1 ', 10], ['Dos', '', 'PI2', ''], ['Tres', '1.200', 'PI3', '2,5'], ['Cuatro', 5, 'PI4', 10], ['Cinco', 'x', 'PI5', 1], ['Seis', 10, 'OTRO', '']], s => s !== 'OTRO')
  assert.deepEqual(r.validas, [{ sku: 'PI1', u_caja: 10, u_pallet: 250 }, { sku: 'PI3', u_caja: 2.5, u_pallet: 1200 }])
  assert.deepEqual(r.ajenas, ['OTRO']); assert.equal(r.errores.length, 2); assert.match(r.errores[0], /Fila 6, PI4/); assert.match(r.errores[1], /Fila 7, PI5/)
  assert.equal(leerEmbalaje([['a', 'b']]).errores.length, 1)
})
