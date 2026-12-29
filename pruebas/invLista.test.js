// Pestañas y avisos por atraso (F8, F9 y F12). Las horas van en UTC: en verano Chile es UTC-3.
import test from 'node:test'
import assert from 'node:assert/strict'
import { pestanaDe, contarPestanas, atencion } from '../src/logistica/invLista.js'

test('cada documento cae en una sola pestaña', () => {
  assert.equal(pestanaDe({ estado: 'PRE_INVENTARIO' }), 'plan')
  assert.equal(pestanaDe({ estado: 'EN_CONTEO' }), 'curso'); assert.equal(pestanaDe({ estado: 'CONCILIACION' }), 'curso'); assert.equal(pestanaDe({ estado: 'EN_AUDITORIA' }), 'curso')
  assert.equal(pestanaDe({ estado: 'CERRADO' }), 'cerrados')
  assert.equal(pestanaDe({ estado: 'CERRADO', es_historico: true }), 'historicos')
  assert.equal(pestanaDe({ estado: 'ANULADO', es_historico: true }), 'anulados')
  assert.deepEqual(contarPestanas([{ estado: 'CERRADO' }, { estado: 'CERRADO' }, { estado: 'EN_CONTEO' }]), { cerrados: 2, curso: 1 })
})
test('en conteo después de las 21:00 de Chile avisa', () => {
  const inv = { estado: 'EN_CONTEO', fecha_en_conteo: '2026-12-29T21:30:00Z' }          // 18:30 del 29
  assert.equal(atencion(inv, new Date('2026-12-29T23:59:00Z')), null)                    // 20:59
  assert.equal(atencion(inv, new Date('2026-12-30T00:05:00Z')).k, 'TARDE')               // 21:05 del mismo 29
  assert.equal(atencion({ ...inv, estado: 'CONCILIACION' }, new Date('2026-12-30T00:05:00Z')), null)   // ya terminó de contar
})
test('al día siguiente sin cerrar avisa, esté en conteo o en conciliación', () => {
  const inv = { estado: 'CONCILIACION', fecha_en_conteo: '2026-12-29T21:30:00Z' }
  assert.equal(atencion(inv, new Date('2026-12-30T02:59:00Z')), null)                    // 23:59 del 29
  const a = atencion(inv, new Date('2026-12-30T12:00:00Z'))
  assert.equal(a.k, 'SIN_CERRAR'); assert.match(a.l, /29-12-2026/)
})
test('un planificado que pasó de fecha avisa; los cerrados, anulados e históricos no', () => {
  assert.equal(atencion({ estado: 'PRE_INVENTARIO', fecha_planificada: '2026-12-23' }, new Date('2026-12-24T12:00:00Z')).k, 'NO_CONTADO')
  assert.equal(atencion({ estado: 'PRE_INVENTARIO', fecha_planificada: '2026-12-24' }, new Date('2026-12-24T12:00:00Z')), null)
  assert.equal(atencion({ estado: 'CERRADO', fecha_en_conteo: '2026-12-01T12:00:00Z' }), null)
  assert.equal(atencion({ estado: 'EN_CONTEO', es_historico: true, fecha_en_conteo: '2026-01-01T12:00:00Z' }), null)
})
