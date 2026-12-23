// Informe del inventario: datos, causas, reconteos y PDF (D3 y D4). Datos inventados.
import test from 'node:test'
import assert from 'node:assert/strict'
import { causaDe, faltaInforme, diferenciasOrdenadas, reconteos, datosInforme, informeEnviado, resultadoLinea } from '../src/logistica/invInforme.js'

const L = (id, sis, fis, costo, extra = {}) => ({ id, sku: 'S' + id, producto: 'PRODUCTO ' + id, tipo_producto: 'PISOS', cat_abcd: 'C', stock_sistema: sis, stock_fisico: fis, costo_unitario: costo, contador1_cantidad: fis, contador1_nombre: 'Pedro Soto y Luisa Vera', ...extra })
const lineas = [
  L('1', 10, 10, 1000), L('2', 10, 7, 2000), L('3', 5, 9, 500), L('4', 0, 0, 0),
  L('5', 8, 2, 3000, { contador1_cantidad: 3, requiere_reconteo: true, reconteo_completado: true, reconteo_cantidad: 2, reconteo_by: 'Marco Díaz', reconteo_solicitado_por: 'Juan Jefe' }),
  L('6', 4, 4, 700, { contador1_cantidad: 24, requiere_reconteo: true, reconteo_completado: true, reconteo_cantidad: 4, reconteo_by: 'Marco Díaz' }),
]
const inv = { id: 'INV-X-001', tipo_inventario: 'CICLICO', categorias_asignadas: ['PISOS'], estado: 'CERRADO', fecha_ejecucion_real: '2026-12-23', cerrado_por: 'Juan Jefe',
  historial_estados: [{ estado: 'EN_CONTEO', at: '2026-12-23T21:00:00Z', usuario: 'Juan Jefe' }, { estado: 'CONCILIACION', at: '2026-12-23T23:00:00Z', usuario: 'Juan Jefe' }, { estado: 'CERRADO', at: '2026-12-24T00:30:00Z', usuario: 'Juan Jefe' }],
  toma: { planillas: { PISOS: { pareja: 'Pedro Soto y Luisa Vera', f: { por: 'Juan Jefe', at: '2026-12-23T22:00:00Z' } } }, control: { cuadra: true } } }

test('las diferencias van de mayor a menor monto', () => {
  assert.deepEqual(diferenciasOrdenadas(lineas).map(d => d.id), ['5', '2', '3'])
})

test('la causa sale del informe; si no hay, del cruce confirmado', () => {
  assert.equal(causaDe({ id: '2' }, { informe: { causas: { 2: { causa: 'Error de conteo', detalle: 'pallet doble' } } } }), 'Error de conteo: pallet doble')
  assert.equal(causaDe({ id: '2', cruce_confirmado_con: 'S3' }, {}), 'Cruce de código o picking: con S3')
  assert.equal(causaDe({ id: '2' }, {}), '')
})

test('no se envía sin causa de cada diferencia ni una acción con responsable y plazo', () => {
  assert.deepEqual(faltaInforme({}, lineas), ['la causa de 3 diferencias', 'al menos una acción correctiva'])
  const causas = { 2: { causa: 'Merma no registrada' }, 3: { causa: 'Error de conteo' }, 5: { causa: 'Sin explicación' } }
  assert.deepEqual(faltaInforme({ causas, acciones: [{ accion: 'Rotular' }] }, lineas), ['responsable y plazo en cada acción'])
  assert.deepEqual(faltaInforme({ causas, acciones: [{ accion: 'Rotular', responsable: 'Pedro', plazo: '2026-12-30' }] }, lineas), [])
  assert.deepEqual(faltaInforme({}, [L('1', 10, 10, 1000)]), [])     // sin diferencias no hay nada que explicar
})

test('cada reconteo dice si corrigió un error de conteo o confirmó la diferencia', () => {
  const r = Object.fromEntries(reconteos(lineas).map(x => [x.id, x]))
  assert.equal(r['5'].resultado, 'Confirmado: se ajusta')
  assert.equal(r['6'].resultado, 'Corregido: cuadra')
  assert.equal(r['5'].por, 'Marco Díaz')
})

test('cada línea termina en cuadra, corregido, confirmado o sin explicación', () => {
  const t = { ...inv.toma, informe: { causas: { 2: { causa: 'Merma no registrada' }, 5: { causa: 'Sin explicación' } } } }
  const r = Object.fromEntries(lineas.map(d => [d.id, resultadoLinea(d, t)]))
  assert.equal(r['1'], 'Cuadra'); assert.equal(r['6'], 'Corregido'); assert.equal(r['2'], 'Confirmado'); assert.equal(r['5'], 'Sin explicación')
  assert.equal(resultadoLinea({ ...lineas[1], requiere_reconteo: true, reconteo_completado: false }, t), 'Pendiente')
})

test('los totales del informe cuadran con las líneas', () => {
  const D = datosInforme({ inv: { ...inv, consumo_fecha: '2026-12-23', consumo_doc_monto: 24000, consumo_folio_bsale: '10' }, lineas, sucNombre: 'Bodega de prueba' })
  const r = Object.fromEntries(D.resultados.map(([k, ...v]) => [k, v]))
  assert.deepEqual(r.Contados, [6, 32, 10000 + 14000 + 4500 + 0 + 6000 + 2800])
  assert.deepEqual(r.Faltantes, [2, -9, -24000])
  assert.deepEqual(r.Sobrantes, [1, 4, 2000])
  assert.deepEqual(r.Neto, [3, -5, -22000])
  assert.equal(D.cuadre.find(c => c.nombre.startsWith('Consumo')).estado, 'Cuadra')
  assert.equal(D.cuadre.find(c => c.nombre.startsWith('Recepción')).estado, 'Falta registrar')
  assert.equal(Math.round(D.eri.oficial), 50)            // 3 de 6 cuadran
  assert.equal(Math.round(D.eri.limpio), 40)             // 2 de 5 sin la línea 0/0
  assert.equal(D.eri.ambas, true)
  assert.equal(informeEnviado(inv), false)
})
