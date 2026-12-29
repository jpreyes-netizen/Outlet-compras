// ═══════════════════════════════════════════════════════════════════
// invUi.jsx — Piezas de pantalla compartidas del módulo de inventario
// Outlet de Puertas · Módulo Logística
// Colores, formatos, botón, aviso y estilos base. Un solo lugar para que
// todas las pantallas del inventario se vean y se adapten igual.
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useState } from 'react'
import { fechaHoraCL } from './invFecha.js'

export const C = {
  navy: '#16213E', ink: '#1C1C1E', slate: '#6E6E73', gris: '#767A83', line: '#DADADF', suave: '#F4F5F7',
  rojo: '#B42318', verde: '#1E7A44', azul: '#175CD3', ambar: '#B25E09', morado: '#6941C6', teal: '#0E7490',
}
export const fN = n => new Intl.NumberFormat('es-CL').format(Math.round(Number(n) || 0))
export const fP = n => '$' + fN(n)
/** "1 línea" / "3 líneas" */
export const plur = (n, uno, varios) => `${fN(n)} ${Number(n) === 1 ? uno : varios}`
/** Monto con signo: +$1.200 / −$1.200 / $0. */
export const fPs = n => { const v = Math.round(Number(n) || 0); return v > 0 ? '+' + fP(v) : v < 0 ? '−' + fP(-v) : '$0' }
export const fU = n => { const v = Math.round((Number(n) || 0) * 100) / 100; return v > 0 ? '+' + v.toLocaleString('es-CL') : v < 0 ? '−' + (-v).toLocaleString('es-CL') : '0' }
export const fHora = ts => fechaHoraCL(ts)
export const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
export const num = v => (v === null || v === undefined || v === '' ? null : Number(v))

export const S = {
  card: { background: '#fff', border: `1px solid ${C.line}`, borderRadius: 12, padding: 14, marginBottom: 12 },
  input: { padding: '7px 10px', border: `1.5px solid ${C.line}`, borderRadius: 8, fontSize: 13, outline: 'none', fontFamily: 'inherit', background: '#fff', color: C.ink, boxSizing: 'border-box' },
  th: { padding: '7px 10px', fontSize: 11, fontWeight: 700, color: C.slate, background: '#FAFBFC', borderBottom: `2px solid ${C.line}`, textAlign: 'left', whiteSpace: 'nowrap' },
  td: { padding: '7px 10px', fontSize: 12.5, borderBottom: `1px solid ${C.suave}`, color: C.ink },
  chip: (c, lleno) => ({ display: 'inline-block', padding: '2px 8px', borderRadius: 20, fontSize: 10.5, fontWeight: 700,
    color: lleno ? '#fff' : c, background: lleno ? c : c + '18', whiteSpace: 'nowrap' }),
  eti: { fontSize: 10.5, fontWeight: 700, color: C.slate, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 3 },
}

export function Boton({ children, onClick, color = C.azul, lleno = true, chico, grande, dis, title, style }) {
  return (
    <button type="button" onClick={dis ? undefined : onClick} disabled={dis} title={title}
      style={{ padding: chico ? '5px 10px' : grande ? '14px 20px' : '8px 14px', borderRadius: grande ? 12 : 8,
        fontSize: chico ? 11.5 : grande ? 15.5 : 13, fontWeight: grande ? 800 : 700, fontFamily: 'inherit',
        cursor: dis ? 'not-allowed' : 'pointer', opacity: dis ? 0.5 : 1, border: `1.5px solid ${color}`,
        background: lleno ? color : '#fff', color: lleno ? '#fff' : color, ...style }}>
      {children}
    </button>
  )
}

/** Mensaje de resultado: el color sale del símbolo con que empieza (✅, ❌ u otro). */
export function Aviso({ children, style }) {
  if (!children) return null
  const t = String(children)
  const c = t.startsWith('✅') ? C.verde : t.startsWith('❌') ? C.rojo : t.startsWith('⏳') ? C.azul : C.ambar
  return <div style={{ padding: '8px 11px', borderRadius: 8, fontSize: 12.5, fontWeight: 600, lineHeight: 1.5, background: c + '14', color: c, ...style }}>{children}</div>
}

/** ¿Pantalla chica? Se actualiza al girar el teléfono o cambiar el ancho de la ventana. */
export function useAngosto(max = 760) {
  const leer = () => (typeof window !== 'undefined' ? window.innerWidth <= max : false)
  const [a, setA] = useState(leer)
  useEffect(() => {
    const f = () => setA(leer())
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [max])   // eslint-disable-line react-hooks/exhaustive-deps
  return a
}

let _xlsx = null
export async function cargarXlsx() { if (!_xlsx) _xlsx = await import('xlsx'); return _xlsx }

/** Descarga un Excel con una o más hojas: [{nombre, filas, anchos}]. Los números quedan como número. */
export async function descargarExcel(archivo, hojas) {
  const XLSX = await cargarXlsx()
  const wb = XLSX.utils.book_new()
  hojas.filter(Boolean).forEach(({ nombre, filas, anchos = [] }) => {
    const ws = XLSX.utils.aoa_to_sheet(filas)
    if (anchos.length) ws['!cols'] = anchos.map(w => ({ wch: w }))
    XLSX.utils.book_append_sheet(wb, ws, String(nombre).slice(0, 31))
  })
  XLSX.writeFile(wb, archivo)
}

let _pdf = null
/** jsPDF y autotable, solo cuando se genera un PDF. */
export async function cargarPdf() {
  if (!_pdf) {
    const [m1, m2] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
    const jsPDF = typeof m1.jsPDF === 'function' ? m1.jsPDF : typeof m1.default === 'function' ? m1.default : m1.default?.jsPDF
    const fn = typeof m2.default === 'function' ? m2.default : typeof m2.default?.default === 'function' ? m2.default.default
      : typeof m2.autoTable === 'function' ? m2.autoTable : null
    _pdf = { jsPDF, autoTable: (doc, o) => (fn ? fn(doc, o) : doc.autoTable(o)) }
  }
  return _pdf
}
