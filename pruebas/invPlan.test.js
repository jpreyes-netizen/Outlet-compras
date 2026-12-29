// Plan de inventarios por fecha y su cumplimiento (F12 y F13). Datos inventados.
import test from 'node:test'
import assert from 'node:assert/strict'
import { agruparPlan, enlazar, estadoEvento, cumplimiento, semanasMes, proponerPlan, diasDeConteo } from '../src/logistica/invPlan.js'

const F = (fecha, suc, categoria, x = {}) => ({ id: fecha + suc + categoria, fecha_inicio: fecha, sucursal_codigo: suc, categoria, estado: 'planificado', ...x })
const D = (id, suc, fecha, cats, x = {}) => ({ id, sucursal_codigo: suc, fecha_planificada: fecha, tipo_inventario: 'CICLICO', categorias_asignadas: cats, estado: 'CERRADO', fecha_ejecucion_real: fecha, ...x })
const plan = [F('2026-12-29', 'lg', 'MARCOS DE PUERTAS'), F('2026-12-29', 'lg', 'MAMPARAS'), F('2027-01-06', 'lg', 'PUERTA EXTERIOR 1ERA'), F('2027-01-06', 'cd', 'PISOS'), F('2026-12-16', 'cd', 'TODAS', { tipo: 'GENERAL' })]

test('las filas de un mismo día y bodega son un solo conteo', () => {
  const e = agruparPlan(plan)
  assert.equal(e.length, 4)
  assert.deepEqual(e.find(x => x.fecha === '2026-12-29').categorias, ['MARCOS DE PUERTAS', 'MAMPARAS'])
  assert.equal(agruparPlan([F('2026-12-29', 'lg', 'X', { estado: 'anulado' })]).length, 0)
})
test('cada conteo se enlaza con el documento más cercano de su bodega y categoría', () => {
  const docs = [D('A', 'lg', '2026-12-30', ['marcos de puertas', 'MAMPARAS']), D('B', 'lg', '2027-01-06', ['PUERTA EXTERIOR 1ERA'], { estado: 'EN_CONTEO' }), D('C', 'cd', '2026-12-16', null, { tipo_inventario: 'GENERAL' }), D('X', 'lg', '2027-01-06', ['PUERTA EXTERIOR 1ERA'], { es_prueba: true }), D('Z', 'cd', '2027-01-06', ['SIDING'])]
  const { eventos, fueraDePlan } = enlazar(agruparPlan(plan), docs)
  const de = (f, s) => eventos.find(e => e.fecha === f && e.sucursal === s)
  assert.equal(de('2026-12-29', 'lg').doc.id, 'A'); assert.equal(de('2027-01-06', 'lg').doc.id, 'B'); assert.equal(de('2026-12-16', 'cd').doc.id, 'C')
  assert.equal(de('2027-01-06', 'cd').doc, null)                       // contó otra categoría: no lo cumple
  assert.deepEqual(fueraDePlan.map(i => i.id), ['Z'])
})
test('un parcial no cumple un cíclico completo', () => {
  const par = D('P', 'lg', '2027-01-06', ['PUERTA EXTERIOR 1ERA'], { toma: { alcance: { tipo: 'PARCIAL' } } })
  assert.equal(enlazar(agruparPlan([plan[2]]), [par]).eventos[0].doc, null)
  assert.equal(enlazar(agruparPlan([F('2027-01-06', 'lg', '', { tipo: 'MUESTRA' })]), [par]).eventos[0].doc.id, 'P')
})
test('hecho el día o el siguiente está a tiempo; después, con atraso; sin documento, no se hizo', () => {
  const e = f => ({ fecha: '2027-01-06', doc: { estado: 'CERRADO', fecha_ejecucion_real: f } })
  assert.equal(estadoEvento(e('2027-01-06'), '2027-01-20'), 'HECHO'); assert.equal(estadoEvento(e('2027-01-07'), '2027-01-20'), 'HECHO'); assert.equal(estadoEvento(e('2027-01-09'), '2027-01-20'), 'TARDE')
  assert.equal(estadoEvento({ fecha: '2027-01-06', doc: null }, '2027-01-07'), 'PENDIENTE'); assert.equal(estadoEvento({ fecha: '2027-01-06', doc: null }, '2027-01-08'), 'VENCIDO')
  assert.equal(estadoEvento({ fecha: '2027-01-06', doc: { estado: 'PRE_INVENTARIO' } }, '2027-01-08'), 'VENCIDO'); assert.equal(estadoEvento({ fecha: '2027-01-06', doc: { estado: 'CONCILIACION' } }, '2027-01-08'), 'EN_CURSO')
})
test('el cumplimiento cuenta solo lo exigible', () => {
  const ev = [{ fecha: '2026-12-16', doc: { estado: 'CERRADO', fecha_ejecucion_real: '2026-12-16' } }, { fecha: '2026-12-22', doc: null }, { fecha: '2027-01-20', doc: null }]
  assert.deepEqual(cumplimiento(ev, '2026-12-29'), { total: 3, exigibles: 2, hechos: 1, tarde: 0, vencidos: 1, pct: 50 })
  assert.equal(cumplimiento(ev, '2026-12-29', { desde: '2027-01-01' }).pct, null)
})
test('el mes parte el lunes y no pierde días', () => {
  const s = semanasMes(2027, 0)            // enero de 2027 empieza en viernes
  assert.equal(s[0][0].f, '2026-12-28'); assert.equal(s[0][4].f, '2027-01-01'); assert.equal(s.flat().filter(d => d.mes).length, 31)
})
test('la propuesta reparte primero lo de más valor y avisa lo que no alcanzó', () => {
  const productos = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((c, i) => ({ tipo_producto: c, stock_actual: 10 - i, precio_costo: 100 }))
  const fechas = diasDeConteo('2027-03-01', '2027-03-14')
  assert.deepEqual(fechas, ['2027-03-03', '2027-03-10'])
  const r = proponerPlan({ productos, yaPlanificadas: ['a'], fechas })
  assert.deepEqual(r.filas.map(f => [f.fecha, f.categoria]), [['2027-03-03', 'B'], ['2027-03-03', 'F'], ['2027-03-03', 'G'], ['2027-03-10', 'C']])
  assert.equal(r.sinFecha, 0)
})
