import test from 'node:test'
import assert from 'node:assert/strict'
import { leerReglas, REGLAS_BASE, metricas, evaluarCierreConteo, permisosPersona, mismaPersona, estadoRevision, registrarEvento, nuevaRevision, esCeroCero, autorizacionVigente, fraseFalta } from '../src/logistica/invReglas.js'

// Datos inventados: el repositorio es público.
const L = (id, sis, fin, costo, extra = {}) => ({ id, sku: 'S' + id, producto: 'Producto ' + id, stock_sistema: sis, stock_fisico: fin, costo_unitario: costo, cat_abcd: 'C', ...extra })
const CIC = { tipo_inventario: 'CICLICO' }
const iguales = (n, costo = 10000) => Array.from({ length: n }, (_, i) => L(100 + i, 50, 50, costo))

test('C5 · 2 de 25 productos con diferencia chica ya no van a revisión', () => {
  const ev = evaluarCierreConteo([...iguales(23), L(1, 10, 9, 1000), L(2, 10, 11, 5000)], CIC)
  assert.equal(ev.metricas.pctSku, 8); assert.equal(ev.revision.requiere, false); assert.equal(ev.previa.requiere, false)
})
test('C5 · desde 3 productos sobre el 5 %, sí', () => {
  const ev = evaluarCierreConteo([...iguales(22), L(1, 10, 9, 10), L(2, 10, 11, 10), L(3, 10, 11, 10)], CIC)
  assert.equal(ev.revision.requiere, true); assert.match(ev.revision.razones[0], /3 de 25 productos/)
})
test('C5 · las líneas 0/0 no entran en ningún porcentaje', () => {
  const ceros = Array.from({ length: 60 }, (_, i) => L(200 + i, 0, 0, 10))
  const m = metricas([...ceros, ...iguales(10), L(1, 10, 9, 10), L(2, 10, 9, 10)])
  assert.equal(m.ceroCero, 60); assert.equal(m.medibles, 12); assert.equal(m.conError, 2)
  assert.equal(esCeroCero(L(1, 0, 0, 1)), true); assert.equal(esCeroCero(L(1, 0, 2, 1)), false); assert.equal(esCeroCero(L(1, 0, null, 1)), false)
})
test('C5 · un sobrante no tapa un faltante', () => {
  const ev = evaluarCierreConteo([...iguales(40, 100), L(1, 100, 10, 1000), L(2, 0, 90, 1000)], CIC)
  assert.equal(ev.metricas.neto, 0); assert.equal(ev.metricas.perdida, 90000); assert.equal(ev.revision.requiere, true)
})
test('C5 · un cruce confirmado descuenta solo lo que calza', () => {
  const m = metricas([L(1, 100, 90, 1000, { cruce_confirmado_con: 'S2' }), L(2, 20, 26, 900, { cruce_confirmado_con: 'S1' })])
  assert.equal(m.faltante, 10000); assert.equal(m.enCruce, 6000); assert.equal(m.perdida, 4000)
})
test('C4 · solo los casos graves piden autorización antes de cerrar', () => {
  assert.equal(evaluarCierreConteo(iguales(5), { tipo_inventario: 'GENERAL' }).previa.requiere, true)
  const grande = evaluarCierreConteo([...iguales(500), L(1, 100, 40, 9000)], CIC)            // faltan $540.000
  assert.equal(grande.previa.requiere, true); assert.match(grande.previa.razones[0], /\$540\.000/)
  const chico = evaluarCierreConteo([...iguales(10), L(1, 100, 90, 9000)], CIC)              // faltan $90.000
  assert.equal(chico.previa.requiere, false); assert.equal(chico.revision.requiere, true)
  const claseA = evaluarCierreConteo([...iguales(900), L(1, 10, 14, 200000, { cat_abcd: 'A' })], CIC)
  assert.equal(claseA.previa.requiere, true)
})
test('C5 · los umbrales se editan y un valor inválido vuelve al de base', () => {
  const r = leerReglas(JSON.stringify({ revision: { pctPerdida: 2, minSkuError: 'x' }, tolerancias: { A: { uds: 1 } }, previa: { general: false }, avisos: { correos: ['a@b.cl', 'malo'] } }))
  assert.equal(r.revision.pctPerdida, 2); assert.equal(r.revision.minSkuError, 3); assert.equal(r.tolerancias.A.uds, 1); assert.equal(r.tolerancias.A.monto, 200000)
  assert.equal(r.previa.general, false); assert.deepEqual(r.avisos.correos, ['a@b.cl'])
  assert.deepEqual(leerReglas('no es json').revision, REGLAS_BASE.revision)
})
test('C6 · quien contó o recontó no cierra; quien solo digitó cierra, pero no autoriza', () => {
  const inv = { toma: { planillas: { PISOS: { pareja: 'Ana Soto y Luis Vera', f: { por: 'Pía Rojas' } } } }, cerrado_por: null }
  const ls = [L(1, 1, 1, 1, { reconteo_by: 'Eva Díaz', reconteo_completado: true })]
  assert.equal(permisosPersona(inv, ls, 'ana maría soto').puedeCerrar, false)
  assert.equal(permisosPersona(inv, ls, 'Eva Diaz').puedeCerrar, false)
  const digita = permisosPersona(inv, ls, 'Pía Rojas')
  assert.equal(digita.puedeCerrar, true); assert.equal(digita.puedeAutorizar, false); assert.match(digita.motivoAutorizar, /digitaste/)
  const otro = permisosPersona(inv, ls, 'Juan Otro')
  assert.deepEqual([otro.puedeCerrar, otro.puedeAutorizar, otro.puedeRevisar], [true, true, true])
  assert.equal(permisosPersona({ ...inv, cerrado_por: 'Juan Otro' }, ls, 'Juan Otro').puedeRevisar, false)
})
test('C6 · la pareja escrita con guion se reconoce; confirmar en 0 no impide cerrar', () => {
  const inv = { toma: { planillas: { PISOS: { pareja: 'Ana Soto- Luis Vera', f: { por: 'Pía Rojas' } } } } }
  const cero = [L(1, 4, 0, 1, { reconteo_by: 'Pía Rojas', reconteo_completado: true, reconteo_cantidad: 0 })]
  assert.equal(permisosPersona(inv, cero, 'ANA SOTO').puedeCerrar, false); assert.equal(permisosPersona(inv, cero, 'Luis Vera').puedeCerrar, false)
  const pia = permisosPersona(inv, cero, 'Pía Rojas')
  assert.deepEqual([pia.puedeCerrar, pia.puedeAutorizar], [true, false])
})
test('C6 · un nombre suelto no basta para decir que es la misma persona', () => {
  assert.equal(mismaPersona('Ana', 'Ana Soto'), false); assert.equal(mismaPersona('Ana Soto', 'Ana Díaz'), false)
  assert.equal(mismaPersona('CRISTIAN DIAZ', 'Cristian Díaz'), true); assert.equal(mismaPersona('Ana Soto', 'Ana Soto Díaz'), true)
})
test('C4 · la revisión guarda quién decidió, qué y cuándo, y vence', () => {
  const ev = evaluarCierreConteo([L(1, 100, 90, 9000)], CIC)
  const r0 = nuevaRevision(ev, { vence: '2026-12-26', por: 'Jefe', at: 't0' })
  const inv = r => ({ toma: { revision: r } })
  assert.equal(estadoRevision(inv(r0), '2026-12-26'), 'PENDIENTE'); assert.equal(estadoRevision(inv(r0), '2026-12-27'), 'VENCIDA')
  assert.throws(() => registrarEvento(r0, { tipo: 'PEDIR_RESPALDO', texto: 'corto' }), /respaldo/)
  const r1 = registrarEvento(r0, { tipo: 'PEDIR_RESPALDO', por: 'Dir', at: 't1', texto: 'Falta la guía de la recepción' })
  assert.equal(r1.estado, 'RESPALDO'); assert.equal(r0.eventos.length, 0)
  const r2 = registrarEvento(r1, { tipo: 'RESPUESTA', por: 'Jefe', at: 't2', texto: 'Guía 123 subida' })
  assert.equal(r2.estado, 'PENDIENTE')
  const r3 = registrarEvento(r2, { tipo: 'AUDITORIA', por: 'Dir', at: 't3', inventario: 'INV-X', skus: ['S1'] })
  assert.deepEqual([r3.estado, r3.auditoria, r3.revisado_por, r3.eventos.length], ['AUDITORIA', 'INV-X', 'Dir', 3])
  assert.throws(() => registrarEvento(r3, { tipo: 'CONFORME' }), /cerrada/)
  assert.equal(estadoRevision({ toma: {} }, '2026-12-27'), null)
})

test('la autorización vale por las cifras que vio quien la dio', () => {
  const aut = { por: 'Ana', perdida: 600000, sobrante: 100000 }
  assert.equal(autorizacionVigente(aut, { perdida: 600000, sobrante: 100000 }), true)
  assert.equal(autorizacionVigente(aut, { perdida: 580000, sobrante: 0 }), true)          // bajó: sigue vigente
  assert.equal(autorizacionVigente(aut, { perdida: 640000, sobrante: 100000 }), false)    // subió la pérdida
  assert.equal(autorizacionVigente(aut, { perdida: 600000, sobrante: 180000 }), false)    // subió el sobrante
  assert.equal(autorizacionVigente(null, { perdida: 0, sobrante: 0 }), false)
})

test('lo que falta se dice en una frase', () => {
  assert.equal(fraseFalta([{ n: 'digitar 3 reconteos' }]), 'digitar 3 reconteos')
  assert.equal(fraseFalta([{ n: 'digitar 3 reconteos' }, { n: 'confirmar o descartar 1 cruce' }]), 'digitar 3 reconteos y confirmar o descartar 1 cruce')
  assert.equal(fraseFalta([{ n: 'a' }, { n: 'b' }, { n: 'c' }]), 'a, b y c')
})
