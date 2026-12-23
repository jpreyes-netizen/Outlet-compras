import test from 'node:test'
import assert from 'node:assert/strict'
import {
  leerReporteStockBsale, compararFotoConReporte, cuadraFoto, resumenFoto, resultadoCuadratura, costoExacto,
  ajusteBsale, reconteosPendientes, diferenciasSinRecontar, conDiferencia, diferenciaDe, movimientosDesdeFoto, mapaStock, resolverDocumento,
  cuadraValor, categoriasDelDocumento, faltantesDelDocumento, lineasDesdeFoto, leerCantidad, motivoReconteo, recalcularDiferencias,
} from '../src/logistica/invPlanillas.js'

// Datos inventados: el repositorio es público, aquí no va información real de la empresa.
const CAB = ['Tipo de Producto', 'Producto', 'Variante', 'Sucursal', 'Código Barras', 'SKU', 'Marca', 'Unidades Vendida Septiembre 2026', 'Unidades Vendida Octubre 2026', 'Unidades Vendida Noviembre 2026', 'Unidades Vendida Diciembre 2026', 'Stock Actual', 'Valor Total Stock']
const fila = (cat, prod, sku, stock, valor, suc = 'La Granja') => [cat, prod, '', suc, '', sku, '', 0, 0, 0, 0, stock, valor]
const REPORTE = [
  ['Sucursal', 'La Granja'], ['Fecha', '22-12-2026'], ['Attr. Producto', 'Sin filtro'], ['Solo Vendido', 'No'], [], CAB,
  fila('PISOS', 'PISO 1', 'P1', 100, 1000050), fila('Pisos', 'PISO 2', 'P2', 3, 10000), fila('PISOS', 'PISO 3', 'P3', 0, 0),
  fila('MOLDURAS', 'MOLDURA 1', 'M1', 500, 750000), fila('SIDING', 'SIDING 1', 'S1', 40, 200000), fila('DESPACHO', 'DESPACHO RM', 'D1', 9999, 0),
]
const codigoDe = n => ({ 'La Granja': 'lg', 'CD Maipu': 'cd_mp' })[n] || null
const linea = (id, sku, sis, costo, extra = {}) => ({ id, sku, producto: sku, tipo_producto: 'PISOS', stock_sistema: sis, costo_unitario: costo, stock_fisico: null, requiere_reconteo: false, reconteo_completado: false, ...extra })

test('B2 · el reporte completo se compara solo con las categorías del documento', () => {
  const rep = leerReporteStockBsale(REPORTE, codigoDe, 'lg')
  assert.equal(rep.filas.length, 6)
  assert.equal(rep.fecha, '2026-12-22')
  const lineas = [linea(1, 'P1', 100, 9000), linea(2, 'P2', 3, 3000), linea(3, 'P3', 0, 0)]
  const c = compararFotoConReporte(lineas, rep.filas, { categorias: ['PISOS'] })
  assert.deepEqual(c.difs, [])
  assert.deepEqual(c.fueraDelDoc, [])          // molduras, siding y despacho no cuentan
  assert.deepEqual(c.reporte, { skuConStock: 2, unidades: 103, valor: 1010050 })
  assert.equal(resultadoCuadratura(c, rep.fecha, '2026-12-22'), 'cuadra')
})
test('B2 · avisa si falta un producto de la categoría o cambió una cantidad', () => {
  const rep = leerReporteStockBsale(REPORTE, codigoDe, 'lg')
  const c = compararFotoConReporte([linea(1, 'P1', 98, 9000)], rep.filas, { categorias: ['pisos'] })
  assert.deepEqual(c.difs.map(d => [d.sku, d.foto, d.bsale]), [['P1', 98, 100]])
  assert.deepEqual(c.fueraDelDoc.map(f => f.sku), ['P2'])
  assert.equal(resultadoCuadratura(c, rep.fecha, '2026-12-22'), 'cantidades')
  assert.equal(resultadoCuadratura(c, '2026-12-21', '2026-12-22'), 'fecha')
})
test('B2 · en el general se compara todo, menos los servicios de despacho', () => {
  const rep = leerReporteStockBsale(REPORTE, codigoDe, 'lg')
  const c = compararFotoConReporte([linea(1, 'P1', 100, 1)], rep.filas)
  assert.deepEqual(c.fueraDelDoc.map(f => f.sku), ['P2', 'M1', 'S1'])
})
test('B1 · con el costo del reporte y decimales, el valor calza con margen de $1', () => {
  const rep = leerReporteStockBsale(REPORTE, codigoDe, 'lg')
  let lineas = [linea(1, 'P1', 100, 10000), linea(2, 'P2', 3, 3333), linea(3, 'P3', 0, 0)]
  let c = compararFotoConReporte(lineas, rep.filas, { categorias: ['PISOS'] })
  assert.equal(cuadraFoto(resumenFoto(lineas), c.reporte).okVal, false)
  const nuevo = new Map(c.costos.map(x => [x.id, x.ahora]))
  assert.equal(nuevo.get(1), 10000.5)
  lineas = lineas.map(d => (nuevo.has(d.id) ? { ...d, costo_unitario: nuevo.get(d.id) } : d))
  c = compararFotoConReporte(lineas, rep.filas, { categorias: ['PISOS'] })
  assert.equal(c.costos.length, 0)
  assert.equal(cuadraFoto(resumenFoto(lineas), c.reporte).cuadra, true)
})
test('B1 · el decimal guardado no acumula error en una bodega grande', () => {
  const unidades = 107447, valor = 657560843
  assert.ok(Math.abs(costoExacto(valor, unidades) * unidades - valor) < 1)
})
test('D1 · el ajuste sale de la foto, aunque se venda después del conteo', () => {
  const { filas } = ajusteBsale([linea(1, 'P1', 100, 1000, { stock_fisico: 98 }), linea(2, 'P2', 5, 10, { stock_fisico: 5 }), linea(3, 'P3', 0, 0, { stock_fisico: 2 })])
  assert.deepEqual(filas.map(f => [f.sku, f.ajuste, f.monto]), [['P1', -2, 2000], ['P3', 2, 0]])
})
test('D1 · una línea con reconteo pendiente no se exporta', () => {
  const r = ajusteBsale([linea(1, 'P1', 100, 1, { stock_fisico: 90, requiere_reconteo: true })])
  assert.equal(r.filas.length, 0); assert.equal(r.pendientes.length, 1)
})
test('C1 · recontar todas: solo diferencias sin marcar ni recontar; el 0 cuadra', () => {
  const ls = [linea(1, 'A', 10, 1, { stock_fisico: 11 }), linea(2, 'B', 10, 1, { stock_fisico: 10 }), linea(3, 'C', 10, 1, { stock_fisico: 9, requiere_reconteo: true }),
    linea(4, 'D', 10, 1, { stock_fisico: 8, reconteo_completado: true }), linea(5, 'E', 10, 1), linea(6, 'F', 1, 1, { stock_fisico: 3 })]
  assert.deepEqual(diferenciasSinRecontar(ls, { excepciones: { 6: {} } }).map(d => d.id), [1])
  assert.equal(conDiferencia(ls[1]), false)
  assert.equal(diferenciaDe(ls[4]), null)
  assert.deepEqual(reconteosPendientes(ls).map(d => d.id), [3])
})
test('F8 · detecta movimientos desde la foto y no toca los SKU sin dato', () => {
  const act = mapaStock([{ sku: 'p1', qty: 97 }, { sku: 'P2', qty: 5 }])
  const ls = [linea(1, 'P1', 100, 1), linea(2, 'P2', 5, 1), linea(3, 'P9', 7, 1)]
  assert.deepEqual(movimientosDesdeFoto(ls, act), [{ id: 1, sku: 'P1', producto: 'P1', foto: 100, actual: 97 }])
  assert.deepEqual(movimientosDesdeFoto(ls, null), [])
})
test('una diferencia de 1 unidad no obliga a recontar, pero se puede pedir', () => {
  const ls = [linea(1, 'P1', 10, 100, { contador1_cantidad: 11 })]
  const r = resolverDocumento(ls, { forma: 'FINAL' })
  assert.deepEqual(r.cambios, [{ id: 1, stock_fisico: 11, requiere_reconteo: false }])
  assert.equal(diferenciasSinRecontar([{ ...ls[0], stock_fisico: 11 }]).length, 1)
})
test('B2 · un producto inactivo con stock no sale en el reporte: avisa y no cuenta como diferencia', () => {
  const rep = leerReporteStockBsale(REPORTE, codigoDe, 'lg')
  const ls = [linea(1, 'P1', 100, 10000.5), linea(2, 'P2', 3, 3333.333333), linea(9, 'VIEJO', 7, 500)]
  const sin = compararFotoConReporte(ls, rep.filas, { categorias: ['PISOS'] })
  assert.deepEqual(sin.difs.map(d => d.sku), ['VIEJO'])
  const con = compararFotoConReporte(ls, rep.filas, { categorias: ['PISOS'], inactivos: new Set(['VIEJO']) })
  assert.deepEqual(con.difs, [])
  assert.deepEqual(con.inactivos.map(d => d.sku), ['VIEJO'])
  assert.equal(con.foto.unidades, 103)
  assert.equal(cuadraValor(con).ok, true)
})
test('B1 · un producto sin costo en BSALE se valoriza con el maestro y no descuadra', () => {
  const filas = [{ sku: 'X', qty: 10, valor: 0, categoria: 'PISOS' }, { sku: 'Y', qty: -2, valor: -300, categoria: 'PISOS' }]
  const c = compararFotoConReporte([linea(1, 'X', 10, 50), linea(2, 'Y', -2, 999)], filas, { categorias: ['PISOS'] })
  assert.equal(c.valorSinCosto, 500)
  assert.deepEqual(c.costos.map(x => [x.sku, x.ahora]), [['Y', 150]])   // stock negativo: el costo igual sale del reporte
  const lineas = [linea(1, 'X', 10, 50), linea(2, 'Y', -2, 150)]
  assert.deepEqual(cuadraValor(compararFotoConReporte(lineas, filas, { categorias: ['PISOS'] })), { dif: 0, ok: true })
})
test('la foto agrega al documento solo los productos que le corresponden', () => {
  const maestro = [{ sku: 'P7', producto: 'PISO 7', tipo_producto: 'Pisos', precio_costo: 10 }, { sku: 'M7', producto: 'MOLDURA 7', tipo_producto: 'MOLDURAS', precio_costo: 5 }, { sku: 'D1', producto: 'DESPACHO', tipo_producto: 'DESPACHO', precio_costo: 0 }]
  const nuevas = lineasDesdeFoto([{ sku: 'P7', qty: 4 }, { sku: 'M7', qty: 2 }, { sku: 'D1', qty: 9 }], maestro)
  const cic = { tipo_inventario: 'CICLICO', categorias_asignadas: ['PISOS'] }
  assert.deepEqual(categoriasDelDocumento(cic), ['PISOS'])
  assert.deepEqual(faltantesDelDocumento(nuevas, cic).map(l => l.sku), ['P7'])
  assert.deepEqual(faltantesDelDocumento(nuevas, { tipo_inventario: 'GENERAL' }).map(l => l.sku), ['P7', 'M7'])
  assert.deepEqual(faltantesDelDocumento(nuevas, { ...cic, toma: { alcance: { tipo: 'PARCIAL' } } }), [])
})
test('una cantidad con punto de miles no se guarda como decimal', () => {
  assert.deepEqual(['1.250', '12.345.678', '1,5', '2.5', '30', ' 7 '].map(leerCantidad), [1250, 12345678, 1.5, 2.5, 30, 7])
  assert.equal(leerCantidad(''), null); assert.ok(Number.isNaN(leerCantidad('1.2.3')))
})
test('C1 · el reconteo dice por qué se pide, sin revelar cantidades', () => {
  const b = linea(1, 'P1', 10, 100, { requiere_reconteo: true, cat_abcd: 'C' })
  assert.equal(motivoReconteo({ ...b, stock_fisico: 11, reconteo_solicitado_por: 'Jefe' }), 'Lo pidió Jefe')
  assert.equal(motivoReconteo({ ...b, stock_fisico: 40 }), 'Obligatorio: supera la tolerancia')
  assert.equal(motivoReconteo({ ...b, contador1_cantidad: 9, contador2_cantidad: 10 }), 'A y B no coinciden')
  assert.equal(motivoReconteo({ ...b, stock_fisico: 11 }, { movimientos: { 1: {} } }), 'Se movió durante el conteo')
})
test('la diferencia en pantalla queda igual a la de la base tras un reconteo', () => {
  const ls = [linea(1, 'P1', 10, 1, { stock_fisico: 10, diferencia: 25 }), linea(2, 'P2', 4, 1, { stock_fisico: 3, diferencia: -1 }), linea(3, 'P3', 4, 1, { diferencia: 2 })]
  const r = recalcularDiferencias(ls)
  assert.deepEqual(r.map(d => d.diferencia), [0, -1, null])
  assert.equal(r[1], ls[1])      // la que ya estaba bien no se copia
})
