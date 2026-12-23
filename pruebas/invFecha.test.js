import test from 'node:test'
import assert from 'node:assert/strict'
import { hoyCL, horaCL, fechaCL, fechaHoraCL, fechaDeConteo, fechaEjecucion, cuandoHistorial } from '../src/logistica/invFecha.js'

test('después de las 21:00 la fecha sigue siendo la del día en Chile', () => {
  const t = '2026-12-17T00:09:47.043Z'            // 16-12-2026 21:09 en Chile
  assert.equal(hoyCL(t), '2026-12-16')
  assert.equal(horaCL(t), '21:09')
  assert.equal(fechaHoraCL(t), '16-12-2026 21:09')
})
test('en invierno Chile está a 4 horas de UTC', () => {
  assert.equal(fechaHoraCL('2026-07-10T03:30:00Z'), '09-07-2026 23:30')
})
test('un conteo cerrado pasada la medianoche es del día anterior', () => {
  assert.equal(fechaDeConteo('2026-12-23T03:40:00Z'), '2026-12-22')   // 00:40 del 23
  assert.equal(fechaDeConteo('2026-12-23T02:40:00Z'), '2026-12-22')   // 23:40 del 22
  assert.equal(fechaDeConteo('2026-12-23T12:00:00Z'), '2026-12-23')   // 09:00 del 23
})
test('fechas sueltas y vacías', () => {
  assert.equal(fechaCL('2026-01-05'), '05-01-2026')
  assert.equal(fechaCL(null), '—')
  assert.equal(fechaHoraCL('no es fecha'), '—')
})
test('el historial antiguo se muestra con la hora real de Chile', () => {
  assert.equal(cuandoHistorial({ fecha: '2026-12-17', hora: '09:09 p. m.', timestamp: '2026-12-17T00:09:47.043Z' }), '16-12-2026 21:09')
  assert.equal(cuandoHistorial({ fecha: '2026-12-16', hora: '20:51' }), '16-12-2026 20:51')
})
test('la fecha del conteo es la del último conteo digitado, no la del cierre', () => {
  const lineas = [{ contador1_at: '2026-12-22T22:10:00Z' }, { contador1_at: '2026-12-23T01:40:00Z', contador2_at: null }]   // 19:10 y 22:40 en Chile
  assert.equal(fechaEjecucion(lineas, new Date('2026-12-23T13:00:00Z')), '2026-12-22')
  assert.equal(fechaEjecucion([], new Date('2026-12-23T13:00:00Z')), '2026-12-23')
})
