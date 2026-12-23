// Alcance del cíclico, medidas, modelos y categorías (F6 y F11). Datos inventados.
import test from 'node:test'
import assert from 'node:assert/strict'
import { medidaDe, modeloDe, agruparPor, sortear, productosDelAlcance, textoAlcance, tipoConteo, esParcial, esSegunda, hermanaDe, resumenCategoriasBodega } from '../src/logistica/invAlcance.js'

const P = (sku, producto, stock_actual = 5, tipo_producto = 'PISOS') => ({ sku, producto, stock_actual, tipo_producto })
const pisos = [P('1', 'PISO SPC GRIS 60x200 MM3'), P('2', 'PISO SPC GRIS 60X200 MM9'), P('3', 'PISO SPC NOGAL 18 x 122 MM5', 0), P('4', 'PISO SPC GRIS 18x122 MM5'), P('5', 'ESQUINERO')]

test('la medida se lee escrita de distintas maneras', () => {
  assert.equal(medidaDe('PUERTA PINO 70X200'), '70x200')
  assert.equal(medidaDe('PUERTA PINO 70 x 200 CM'), '70x200')
  assert.equal(medidaDe('PANEL 2,44x1,22 M'), '2.44x1.22')
  assert.equal(medidaDe('MOLDURA 20x70x2440'), '20x70x2440')
  assert.equal(medidaDe('PUERTA HDF 700MMX2000MMX43MM'), '700x2000x43')
  assert.equal(medidaDe('ESQUINERO'), '')
})
test('el modelo es el nombre sin medidas ni espesor', () => {
  assert.equal(modeloDe('PISO SPC GRIS 60x200 MM3'), 'PISO SPC GRIS')
  assert.equal(modeloDe('Piso SPC Gris 60X200 9mm'), 'PISO SPC GRIS')
  assert.equal(modeloDe('PUERTA PINO - 70x200'), 'PUERTA PINO')
  assert.equal(modeloDe('PUERTA HDF / GRIS/ 700MMX2000MMX43MM'), modeloDe('PUERTA HDF / GRIS / 800MMX2000MMX43MM'))
})
test('los grupos van en orden y los sin medida al final', () => {
  assert.deepEqual(agruparPor(pisos, 'MEDIDA').map(g => [g.l, g.n, g.conStock]), [['18x122', 2, 1], ['60x200', 2, 2], ['Sin medida en el nombre', 1, 1]])
  assert.deepEqual(agruparPor(pisos, 'MODELO').map(g => g.k), ['ESQUINERO', 'PISO SPC GRIS', 'PISO SPC NOGAL'])
})
test('el alcance trae solo lo elegido', () => {
  assert.deepEqual(productosDelAlcance(pisos, { modo: 'MODELO', elegidos: new Set(['PISO SPC GRIS']) }).map(p => p.sku), ['1', '2', '4'])
  assert.deepEqual(productosDelAlcance(pisos, { modo: 'MEDIDA', elegidos: new Set(['18x122']) }).map(p => p.sku), ['3', '4'])
  assert.deepEqual(productosDelAlcance(pisos, { modo: 'PRODUCTOS', elegidos: new Set(['5']) }).map(p => p.sku), ['5'])
})
test('la muestra no repite, respeta el tamaño y puede exigir stock', () => {
  const m = sortear(pisos, 3)
  assert.equal(m.length, 3); assert.equal(new Set(m.map(p => p.sku)).size, 3)
  assert.equal(sortear(pisos, 99).length, 5); assert.equal(sortear(pisos, 0).length, 0)
  for (let i = 0; i < 20; i++) assert.ok(productosDelAlcance(pisos, { modo: 'AZAR', n: 4 }).every(p => p.stock_actual > 0))
})
test('general, completo y parcial se distinguen', () => {
  const par = { tipo_inventario: 'CICLICO', toma: { alcance: { tipo: 'PARCIAL', modo: 'MEDIDA', detalle: ['70x200', '80x200'], productos: 9 } } }
  assert.equal(tipoConteo(par), 'PARCIAL'); assert.equal(esParcial(par), true)
  assert.equal(tipoConteo({ tipo_inventario: 'CICLICO', toma: {} }), 'COMPLETO'); assert.equal(tipoConteo({ tipo_inventario: 'GENERAL' }), 'GENERAL')
  assert.equal(tipoConteo({ tipo_inventario: 'CICLICO', alcance: { tipo: 'PARCIAL' } }), 'PARCIAL')     // cuando la consulta trae solo el alcance
  assert.equal(textoAlcance(par), 'Parcial por medida: 70x200, 80x200')
  assert.equal(textoAlcance({ toma: { alcance: { tipo: 'PARCIAL', modo: 'AUDITORIA' }, origen: { inventario: 'INV-1' } } }), 'Auditoría de INV-1')
  assert.equal(textoAlcance({ toma: {} }), '')
})
test('segunda selección y categorías repetidas', () => {
  assert.equal(esSegunda('PUERTA INTERIOR 2DA'), true); assert.equal(esSegunda('PISOS SEGUNDA SELECCIÓN'), true)
  assert.equal(esSegunda({ tipo_producto: 'PUERTA INTERIOR 1RA', producto: 'PUERTA PINO 70x200' }), false)
  assert.equal(esSegunda({ tipo_producto: 'PUERTAS', producto: 'PUERTA 2DA SELECCIÓN $1' }), true)
  assert.equal(hermanaDe('MARCO DE PUERTA', ['MARCOS DE PUERTAS', 'PISOS']), 'MARCOS DE PUERTAS')
  assert.equal(hermanaDe('PUERTA INTERIOR 2DA', ['Puerta Interior Segunda Selección']), 'Puerta Interior Segunda Selección')
  assert.equal(hermanaDe('PISOS', ['MARCO DE PUERTA']), null)
})
test('las categorías sin stock se marcan, no se eliminan', () => {
  const r = resumenCategoriasBodega([...pisos, P('9', 'SIDING 1', 0, 'SIDING')])
  assert.deepEqual(r.map(x => [x.cat, x.n, x.conStock]), [['PISOS', 5, 4], ['SIDING', 1, 0]])
})
