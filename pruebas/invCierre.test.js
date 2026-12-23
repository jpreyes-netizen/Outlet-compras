import test from 'node:test'
import assert from 'node:assert/strict'
import { eriLineas, eriResumen, sinCero, muestraAmbas } from '../src/logistica/invEri.js'
import { compararDocumento, sugerirDocumentos } from '../src/logistica/invCalce.js'
import { detectarCruces, detectarDuplicados, parecido, claveCruce } from '../src/logistica/invCruces.js'

// Datos inventados: el repositorio es público.
const L = (id, producto, sis, fin, extra = {}) => ({ id, sku: 'K' + id, producto, tipo_producto: 'PISOS', stock_sistema: sis, stock_fisico: fin, costo_unitario: 100, ...extra })

test('F13 · desde 2027 el ERI no cuenta las líneas 0/0; antes sí', () => {
  const ls = [L(1, 'a', 10, 10), L(2, 'b', 5, 4), L(3, 'c', 0, 0), L(4, 'd', 0, 0), L(5, 'e', 3, null)]
  const v = eriLineas(ls, '2026-12-22'), n = eriLineas(ls, '2027-01-06')
  assert.equal(v.oficial, 75); assert.equal(v.limpio, 50); assert.equal(n.oficial, 50); assert.equal(n.base, 2)
  assert.deepEqual([sinCero('2026-12-31'), sinCero('2027-01-01'), muestraAmbas('2026-12-22'), muestraAmbas('2026-09-30'), muestraAmbas('2027-02-01')], [false, true, true, false, false])
})
test('F13 · sin la columna nueva en la base, el resumen sigue dando el ERI de siempre', () => {
  const r = { lineas_conciliadas: 4, lineas_cuadran: 3 }
  assert.equal(eriResumen(r, '2027-02-01').oficial, 75)
  assert.equal(eriResumen({ ...r, lineas_cero_cero: 2 }, '2027-02-01').oficial, 50)
  assert.equal(eriResumen({ lineas_conciliadas: 0 }).oficial, null)
})
test('D2 · coincidir solo en el total de unidades no es calzar', () => {
  const faltan = [{ sku: 'A', unidades: 4 }, { sku: 'B', unidades: 6 }]
  assert.equal(compararDocumento([{ sku: 'Z', cantidad: 10 }], faltan).calza, false)
  assert.equal(compararDocumento([{ sku: 'a', cantidad: 4 }, { sku: 'B', cantidad: 6 }], faltan).calza, true)
  const casi = compararDocumento([{ sku: 'A', cantidad: 4 }, { sku: 'B', cantidad: 5 }], faltan)
  assert.deepEqual([casi.calza, casi.iguales, casi.distintos], [false, 1, ['B']])
})
test('D2 · reconoce el producto por su variante aunque BSALE mande el código de barras', () => {
  const r = compararDocumento([{ sku: '780000001', bsale_variant_id: 77, cantidad: 4 }], [{ sku: 'A', unidades: 4 }], new Map([['77', 'A']]))
  assert.equal(r.calza, true)
})
test('D2 · no sugiere documentos anteriores al corte y pone primero el que calza', () => {
  const docs = [{ id: 1, fecha: '2026-12-21', items: [{ sku: 'A', cantidad: 4 }] }, { id: 2, fecha: '2026-12-22', items: [{ sku: 'A', cantidad: 3 }] }, { id: 3, fecha: '2026-12-23', items: [{ sku: 'A', cantidad: 4 }] }, { id: 4, fecha: '2026-12-23', items: [{ sku: 'Q', cantidad: 4 }] }]
  assert.deepEqual(sugerirDocumentos(docs, [{ sku: 'A', unidades: 4 }], { corte: '2026-12-22' }).map(d => d.id), [3])
})
test('D2 · un documento cortado en 50 líneas avisa y no se descarta', () => {
  const lineas = Array.from({ length: 67 }, (_, i) => ({ sku: 'P' + i, unidades: 1 }))
  const r = compararDocumento(lineas.slice(0, 50).map(l => ({ sku: l.sku, cantidad: 1 })), lineas)
  assert.equal(r.cortado, true); assert.equal(r.calza, true)
})
test('D8 · detecta el cruce de nombres parecidos y cada producto entra en un solo par', () => {
  const ls = [L(1, 'WPC ROBLE 160x24', 100, 6), L(2, 'WPC ROBLE N 160x24', 10, 104), L(3, 'WPC ROBLE CLARO 160x24', 10, 103), L(4, 'CIELO PVC BLANCO', 50, 40)]
  const c = detectarCruces(ls)
  assert.equal(c.length, 1); assert.deepEqual([c[0].falta.id, c[0].sobra.id, c[0].unidades], [1, 2, 94])
  assert.equal(detectarCruces(ls, { resueltos: new Set(c.map(x => x.clave)) }).every(x => x.clave !== c[0].clave), true)
  assert.equal(claveCruce('B', 'A'), 'A|B')
})
test('D8 · avisa dos códigos con el mismo nombre y cuál está inactivo', () => {
  const d = detectarDuplicados([L(1, 'GUARDAPOLVO CEREZO 70 x 10', 70, 70), L(2, 'Guardapolvo 70x10 cerezo', 60, 60), L(3, 'GUARDAPOLVO CEREZO 90x10', 5, 5)], new Set(['K1']))
  assert.equal(d.length, 1); assert.deepEqual(d[0].lineas.map(x => [x.sku, x.inactivo]), [['K1', true], ['K2', false]])
  assert.ok(parecido('PUERTA HDF 70x200', 'PUERTA HDF 80x200') < 1)
})
