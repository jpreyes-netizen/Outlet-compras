// Días de la bitácora: qué cuenta, cómo se lee y qué lleva el Excel. Datos inventados.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  estadoDia, filasBitacora, resumenBodega, sePuedeJustificar, validacionDia, motivoDia, fuenteDia, reglaBitacora,
  fPlazo, fDia, errorBase, tieneReglasNuevas, COLS_BITACORA, TIPOS_JUSTIFICACION,
} from '../src/logistica/bitacoraDias.js'

// Un día como lo entrega v_log_bit_cumplimiento
const dia = (fecha, x = {}) => ({
  sucursal_codigo: 'lg', fecha, obligatorio: true, es_dia_habil: true, estado_registro: 'A_TIEMPO', estado: 'VALIDADO', validacion_auto: true,
  plazo_local: '2026-12-02T12:00:00', enviado_local: '2026-12-01T18:30:00', enviado_por_nombre: 'Jefatura A', cumplimiento_pct: 90, parciales: 0, no_realizadas: 0,
  fuente_dia: 'Planificador', personas_turno: 8, justificacion_id: null, justificacion_motivo: null, ...x })
const sin = (fecha, x) => dia(fecha, { estado: null, estado_registro: 'FALTANTE', validacion_auto: false, enviado_local: null, enviado_por_nombre: null, cumplimiento_pct: null, ...x })
const borrador = (fecha, x) => dia(fecha, { estado: 'BORRADOR', estado_registro: 'SIN_ENVIAR', validacion_auto: false, enviado_local: null, cumplimiento_pct: 0, parciales: 3, ...x })
const noOpera = (fecha, motivo_dia) => sin(fecha, { obligatorio: false, es_dia_habil: false, estado_registro: 'NO_OPERATIVO', motivo_dia })

test('un feriado se lee «No operativo» con su motivo y no como falta', () => {
  const e = estadoDia(noOpera('2026-12-25', 'Feriado (Navidad)'))
  assert.equal(e.texto, 'No operativo · Feriado (Navidad)'); assert.equal(e.cuenta, 'No'); assert.equal(e.tono, 'neutro')
})

test('un borrador no cuenta como enviado, pero el día sí se mide', () => {
  const e = estadoDia(borrador('2026-12-14'))
  assert.equal(e.texto, 'Borrador (no cuenta)'); assert.equal(e.cuenta, 'Sí')
  const r = resumenBodega([dia('2026-12-01'), borrador('2026-12-14')])
  assert.deepEqual([r.dias, r.enviadas, r.aTiempo, r.borrador, r.inc, r.pct], [2, 1, 1, 1, 0, 90])
})

test('resumen: excluidos y no operativos salen del denominador; lo que está en plazo todavía no entra', () => {
  const rows = [dia('2026-12-01'), dia('2026-12-02', { estado_registro: 'TARDIO', no_realizadas: 2 }), sin('2026-12-03'),
    noOpera('2026-12-25', 'Feriado'), sin('2026-12-15', { obligatorio: false, estado_registro: 'EXCUSADO', justificacion_id: 1, justificacion_motivo: 'Bloqueo del sistema' }),
    sin('2026-12-29', { estado_registro: 'EN_PLAZO' })]
  const r = resumenBodega(rows)
  assert.deepEqual([r.dias, r.aTiempo, r.tarde, r.faltan, r.noCuentan, r.inc, r.pctTiempo], [3, 1, 1, 1, 2, 2, 33.3])
  assert.equal(resumenBodega([]).pctTiempo, null)
})

test('justificado como fuera de plazo: sigue contando aunque no haya bitácora', () => {
  const x = sin('2026-12-05', { estado_registro: 'TARDIO', justificacion_id: 2, justificacion_resultado: 'FUERA_DE_PLAZO', justificacion_motivo: 'Ausencia del responsable sin subrogante' })
  assert.match(estadoDia(x).texto, /^Cuenta como fuera de plazo · Ausencia/); assert.equal(estadoDia(x).cuenta, 'Sí')
  assert.equal(resumenBodega([x]).enviadas, 0); assert.equal(resumenBodega([x]).tarde, 1)
})

test('una atrasada de un día justificado queda «Regularizada»', () => {
  assert.equal(estadoDia(dia('2026-12-15', { obligatorio: false, estado_registro: 'EXCUSADO', justificacion_motivo: 'Bloqueo del sistema', regularizada: true })).texto, 'Excluido · Bloqueo del sistema · Regularizada')
})

test('qué días se pueden justificar', () => {
  assert.equal(sePuedeJustificar(sin('2026-12-15')), true); assert.equal(sePuedeJustificar(borrador('2026-12-14')), true)
  assert.equal(sePuedeJustificar(dia('2026-12-01')), false)                                   // a tiempo
  assert.equal(sePuedeJustificar(sin('2026-12-29', { estado_registro: 'EN_PLAZO' })), false)  // todavía no vence
  assert.equal(sePuedeJustificar(sin('2026-12-15', { justificacion_id: 9 })), false)          // ya tiene una
  assert.equal(sePuedeJustificar(noOpera('2026-12-25', 'Feriado')), false)
  const vieja = sin('2026-12-15'); delete vieja.fuente_dia
  assert.equal(tieneReglasNuevas(vieja), false); assert.equal(sePuedeJustificar(vieja), false)   // base sin actualizar
})

test('resultados que admite cada motivo', () => {
  const de = k => TIPOS_JUSTIFICACION.find(t => t.k === k).res
  assert.deepEqual(de('AUSENCIA_SIN_SUBROGANTE'), ['FUERA_DE_PLAZO']); assert.deepEqual(de('SIN_OPERACION'), ['EXCLUIR']); assert.equal(de('BLOQUEO_SISTEMA').length, 2)
})

test('Excel de respaldo: todas las columnas pedidas y en palabras', () => {
  const [a, b, c] = filasBitacora([dia('2026-12-01'), noOpera('2026-12-25', 'Feriado (Navidad)'),
    sin('2026-12-15', { obligatorio: false, estado_registro: 'EXCUSADO', justificacion_id: 1, justificacion_motivo: 'Bloqueo del sistema', justificacion_comentario: 'Personas no dejaba enviar', justificado_por: 'Dirección', justificado_at: '2026-12-29T18:30:00Z' })])
  assert.deepEqual([a.envio, a.plazo, a.por, a.val, a.valPor, a.fuente, a.dia], ['01-12 18:30', '02-12 12:00', 'Jefatura A', 'Automática', 'Sistema', 'Planificador · 8 en turno', 'mar'])
  assert.deepEqual([b.est, b.plazo, b.motivo, b.cuenta], ['No operativo · Feriado (Navidad)', '', 'Feriado (Navidad)', 'No'])
  assert.equal(c.motivo, 'Bloqueo del sistema: Personas no dejaba enviar (Dirección, 29-12-2026 15:30)')
  const cols = COLS_BITACORA.map(x => x.label)
  for (const l of ['Hora de envío', 'Plazo', 'Enviado por', 'Validación', 'Validado por', 'Motivo de exclusión o justificación', 'Fuente del día']) assert.ok(cols.includes(l), l)
  for (const x of COLS_BITACORA) assert.ok(x.key in a, x.key)
})

test('tipo de validación y motivos', () => {
  assert.equal(validacionDia(dia('2026-12-01', { validacion_auto: false })), 'Manual'); assert.equal(validacionDia(dia('2026-12-01', { estado: 'ENVIADO' })), 'Pendiente')
  assert.equal(validacionDia(borrador('2026-12-14')), ''); assert.equal(motivoDia(dia('2026-12-01')), '')
  assert.equal(fuenteDia(noOpera('2026-12-26', 'Paseo')), 'Planificador')
})

test('fechas en palabras', () => {
  assert.equal(fPlazo('2026-12-28T12:00:00'), 'lunes 28-12 a las 12:00'); assert.equal(fPlazo('2026-12-28 12:00:00'), 'lunes 28-12 a las 12:00'); assert.equal(fDia('2026-12-26'), 'sáb 26-12')
})

test('no se comparan meses medidos con reglas distintas', () => {
  assert.equal(reglaBitacora([dia('2026-11-10', { fuente_dia: 'Lunes a sábado (regla anterior)' })]), 'anterior'); assert.equal(reglaBitacora([dia('2026-12-01')]), 'actual')
  assert.equal(reglaBitacora([]), null); const v = dia('2026-12-01'); delete v.fuente_dia; assert.equal(reglaBitacora([v]), null)
})

test('sin el SQL aplicado se dice qué falta', () => {
  assert.match(errorBase({ message: 'Could not find the function public.fn_log_bit_justificar' }), /SQL del 29-12-2026/)
  assert.equal(errorBase({ message: 'Escribe un comentario' }), 'Escribe un comentario')
})
