// ═══════════════════════════════════════════════════════════════════
// InvPersonas.jsx — Elegir quién contó o recontó desde la lista de trabajadores
// Outlet de Puertas · Módulo Logística
// Con nombres escritos a mano no se puede saber si quien cierra también contó
// (C6). El valor se guarda como texto ("Ana Soto y Luis Vera"), igual que antes.
// ═══════════════════════════════════════════════════════════════════
import React, { useState } from 'react'
import { C, S, norm } from './invUi.jsx'
import { separarNombres } from './invParticipantes.js'
import { mismaPersona } from './invReglas.js'

export const unirNombres = ns => (ns.length > 1 ? ns.slice(0, -1).join(', ') + ' y ' + ns.at(-1) : ns[0] || '')

export default function SelectorPersonas({ valor = '', onCambio, trabajadores = [], dis = false, falta = false, texto = 'Agregar persona', max = 6 }) {
  const [q, setQ] = useState(null)      // null: cerrado; texto: buscando
  const elegidos = separarNombres(valor)
  const poner = ns => { onCambio(unirNombres(ns)); setQ(null) }
  const libres = trabajadores.filter(t => !elegidos.some(n => mismaPersona(n, t.nombre)))
  const res = q === null ? [] : libres.filter(t => !q.trim() || norm(t.nombre).includes(norm(q.trim()))).slice(0, 8)
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', position: 'relative' }}>
      {elegidos.map(n => (
        <span key={n} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: C.azul + '12', color: C.azul, borderRadius: 20, padding: '5px 10px', fontSize: 12.5, fontWeight: 700 }}>
          {n}
          {!dis && <button type="button" aria-label={`Quitar a ${n}`} onClick={() => poner(elegidos.filter(x => x !== n))}
            style={{ border: 'none', background: 'none', color: C.azul, cursor: 'pointer', fontSize: 14, fontWeight: 800, padding: 0, lineHeight: 1, fontFamily: 'inherit' }}>×</button>}
        </span>
      ))}
      {!dis && elegidos.length < max && (q === null
        ? <button type="button" onClick={() => setQ('')} style={{ border: `1.5px dashed ${falta && !elegidos.length ? C.rojo : C.azul}`, background: '#fff', color: falta && !elegidos.length ? C.rojo : C.azul, borderRadius: 20, padding: '5px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>+ {texto}</button>
        : (
          <span style={{ position: 'relative' }}>
            <input autoFocus style={{ ...S.input, width: 220 }} placeholder="Busca por nombre" value={q} onChange={e => setQ(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') setQ(null); if (e.key === 'Enter' && res[0]) { e.preventDefault(); poner([...elegidos, res[0].nombre]) } }}
              onBlur={() => setTimeout(() => setQ(null), 180)} />
            <div role="listbox" style={{ position: 'absolute', zIndex: 30, top: '100%', left: 0, minWidth: 260, background: '#fff', border: `1px solid ${C.line}`, borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.14)', marginTop: 4, maxHeight: 280, overflow: 'auto' }}>
              {res.map(t => (
                <div key={t.id || t.nombre} role="option" aria-selected="false" onMouseDown={() => poner([...elegidos, t.nombre])}
                  style={{ padding: '10px 12px', fontSize: 13, cursor: 'pointer', borderBottom: `1px solid ${C.suave}` }}>{t.nombre}</div>
              ))}
              {res.length === 0 && q.trim().length < 5 && <div style={{ padding: '10px 12px', fontSize: 12, color: C.slate }}>No está en la lista. Escribe su nombre y apellido.</div>}
              {res.length === 0 && q.trim().length >= 5 && (
                <div role="option" aria-selected="false" onMouseDown={() => poner([...elegidos, q.trim()])} style={{ padding: '10px 12px', fontSize: 13, cursor: 'pointer', color: C.ambar, fontWeight: 700 }}>
                  Agregar a {q.trim()} (no está en la lista de trabajadores)
                </div>
              )}
            </div>
          </span>
        ))}
    </div>
  )
}
