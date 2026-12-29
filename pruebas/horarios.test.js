// Horario oficial por sucursal y día. Datos inventados.
import test from 'node:test'
import assert from 'node:assert/strict'
import { reglaVigente, turnoHabitual, conOtroTurno, problemaHorario, textoDias, diaDe, colacionMin } from '../src/rrhh/asistencia/lib/horarios.js'

const R = (id, sucursales, dias, entrada, salida, vigente_desde, vigente_hasta = null) => ({ id, sucursales, dias, entrada, salida, vigente_desde, vigente_hasta, activo: true })
const W = (cod_contaline, sucursal_id, fecha, e, s) => ({ cod_contaline, sucursal_id, fecha, entrada_esperada: `${fecha}T${e}:00+00:00`, salida_esperada: `${fecha}T${s}:00+00:00` })

test('rige la regla más nueva de la sucursal, el día y la fecha', () => {
  const rs = [R(1, ['cd'], [1, 2, 3, 4, 5], '09:00:00', '18:00:00', '2026-12-01'), R(2, ['cd'], [1, 2, 3, 4], '09:00:00', '18:30:00', '2027-01-04'), R(3, ['lg'], [1], '10:00', '18:30', '2026-12-01', '2026-12-15')]
  assert.equal(reglaVigente(rs, 'cd', 1, '2026-12-28').id, 1); assert.equal(reglaVigente(rs, 'cd', 1, '2027-01-04').id, 2)
  assert.equal(reglaVigente(rs, 'cd', 5, '2027-01-08').id, 1)            // el viernes no cambió
  assert.equal(reglaVigente(rs, 'cd', 6, '2027-01-09'), null); assert.equal(reglaVigente(rs, 'lg', 1, '2026-12-21'), null)
  assert.equal(reglaVigente([R(1, ['cd'], [1], '09:00', '18:00', '2026-12-01'), R(5, ['cd'], [1], '08:00', '17:00', '2026-12-01')], 'cd', 1, '2026-12-07').id, 5)
  assert.equal(reglaVigente([{ ...rs[0], activo: false }], 'cd', 1, '2026-12-28'), null)
})
test('sin regla se muestra el turno más repetido de Workera', () => {
  const m = turnoHabitual([W(1, 'cd', '2026-12-07', '09:00', '18:30'), W(2, 'cd', '2026-12-07', '09:00', '18:30'), W(3, 'cd', '2026-12-07', '11:30', '20:00'), { cod_contaline: 4, sucursal_id: 'cd', fecha: '2026-12-07' }])
  assert.equal(diaDe('2026-12-07'), 1); assert.deepEqual(m.get('cd|1'), { t: '09:00–18:30', n: 2 }); assert.equal(m.get('cd|2'), undefined)
})
test('avisa quién tiene un turno distinto al del resto, no a los que van a cambiar', () => {
  const f = [W(1, 'cd', '2026-12-07', '09:00', '18:30'), W(2, 'cd', '2026-12-07', '09:00', '18:30'), W(3, 'cd', '2026-12-07', '11:30', '20:00'), W(3, 'cd', '2026-12-08', '11:30', '20:00'), W(1, 'cd', '2026-12-08', '09:00', '18:30'), W(2, 'cd', '2026-12-08', '09:00', '18:30'), W(5, 'lg', '2026-12-07', '08:00', '16:30'), W(6, 'cd', '2026-12-11', '09:00', '18:00')]
  const sel = { sucursales: ['cd'], dias: [1, 2, 3, 4], entrada: '09:00' }
  assert.deepEqual(conOtroTurno(f, { ...sel, salida: '18:30' }), [{ cod: 3, turno: '11:30–20:00' }])
  assert.deepEqual(conOtroTurno(f, { ...sel, salida: '18:00' }), [{ cod: 3, turno: '11:30–20:00' }])
})
test('el formulario dice lo primero que falta', () => {
  const ok = { sucursales: ['cd'], dias: [1], entrada: '09:00', salida: '18:30', desde: '2027-01-04' }
  assert.equal(problemaHorario(ok, '2026-12-23'), null)
  assert.match(problemaHorario({ ...ok, sucursales: [] }, '2026-12-23'), /sucursal/); assert.match(problemaHorario({ ...ok, salida: '08:00' }, '2026-12-23'), /después/)
  assert.match(problemaHorario({ ...ok, desde: '2026-11-01' }, '2026-12-23'), /un mes/)
})
test('los días se leen como los diría una persona', () => {
  assert.equal(textoDias([1, 2, 3, 4]), 'Lun a Jue'); assert.equal(textoDias([6]), 'Sáb'); assert.equal(textoDias([5, 1, 3]), 'Lun, Mié y Vie'); assert.equal(textoDias([1, 2]), 'Lun y Mar')
  assert.equal(colacionMin('09:00', '18:30'), 60); assert.equal(colacionMin('10:00', '14:30'), 0)
})
