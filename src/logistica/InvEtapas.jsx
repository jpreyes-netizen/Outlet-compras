// ═══════════════════════════════════════════════════════════════════
// InvEtapas.jsx — Etapas del inventario: dónde va, qué falta y qué sigue
// Outlet de Puertas · Módulo Logística
//
// Pedido de Christian Reyes (22-12-2026, punto C3): pestañas y botones tenían
// el mismo color y se saltaban el reconteo. Cada etapa tiene su color y su
// número, la actual queda resaltada, los pendientes se ven en cada una y la
// acción que sigue es un botón grande, con lo que falta para poder usarlo.
// ═══════════════════════════════════════════════════════════════════
import React from 'react'
import { C, Boton, fN, useAngosto } from './invUi.jsx'

export const ETAPAS = [
  { k: 'checklist',    n: 1, l: 'Preparación',  corto: 'Preparar',  c: C.azul },
  { k: 'conteo',       n: 2, l: 'Conteo',       corto: 'Contar',    c: C.teal },
  { k: 'reconteo',     n: 3, l: 'Reconteo',     corto: 'Recontar',  c: C.ambar },
  { k: 'conciliacion', n: 4, l: 'Conciliación', corto: 'Conciliar', c: C.morado },
  { k: 'cierre',       n: 5, l: 'Cierre',       corto: 'Cerrar',    c: C.verde },
]
export const colorEtapa = k => ETAPAS.find(e => e.k === k)?.c || C.slate

/** Etapa en que está el documento. Con reconteos por digitar, la etapa es Reconteo aunque el estado sea Conciliación. */
export function etapaDe(inv, reconteos = 0) {
  if (inv?.estado === 'EN_CONTEO') return 'conteo'
  if (inv?.estado === 'CONCILIACION') return reconteos > 0 ? 'reconteo' : 'conciliacion'
  if (inv?.estado === 'EN_AUDITORIA' || inv?.estado === 'CERRADO') return 'cierre'
  return 'checklist'
}

/** Primera etapa a la que se puede entrar según el estado (las siguientes se ven, pero todavía no abren). */
export function etapasAbiertas(inv) {
  const e = inv?.estado
  if (e === 'EN_CONTEO') return ['checklist', 'conteo', 'reconteo']
  if (e === 'CONCILIACION') return ['checklist', 'conteo', 'reconteo', 'conciliacion']
  if (e === 'EN_AUDITORIA' || e === 'CERRADO') return ['checklist', 'conteo', 'reconteo', 'conciliacion', 'cierre']
  if (e === 'ANULADO') return ['conteo']
  return ['checklist']
}

/**
 * actual y sel: claves de ETAPAS. pendientes: {clave: {n, texto}}.
 * accion: {texto, onClick, dis, falta: [textos], etapa, nota} = qué sigue.
 */
export default function InvEtapas({ inv, actual, sel, onSel, pendientes = {}, accion = null }) {
  const chico = useAngosto()
  const abiertas = etapasAbiertas(inv)
  const iActual = ETAPAS.findIndex(e => e.k === actual)
  return (
    <div style={{ marginBottom: 14 }}>
      <div role="tablist" aria-label="Etapas del inventario" style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: chico ? 4 : 8 }}>
        {ETAPAS.map((e, i) => {
          const abierta = abiertas.includes(e.k), esSel = sel === e.k, esActual = e.k === actual && inv.estado !== 'ANULADO'
          const hecha = i < iActual || (inv.estado === 'CERRADO' && !pendientes[e.k]?.n)
          const p = pendientes[e.k]
          return (
            <button key={e.k} type="button" role="tab" aria-selected={esSel} disabled={!abierta} onClick={() => onSel(e.k)}
              style={{ fontFamily: 'inherit', textAlign: 'left', minWidth: 0, padding: chico ? '7px 6px' : '9px 12px', borderRadius: 12, cursor: abierta ? 'pointer' : 'default',
                border: `2px solid ${abierta ? e.c : C.line}`, background: esSel ? e.c : abierta ? e.c + '0D' : C.suave, color: esSel ? '#fff' : abierta ? e.c : C.gris,
                boxShadow: esActual ? `0 0 0 3px ${e.c}38` : 'none' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: chico ? 'center' : 'flex-start' }}>
                <span style={{ width: 22, height: 22, borderRadius: 11, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 800,
                  background: esSel ? '#fff' : abierta ? e.c : C.line, color: esSel ? e.c : abierta ? '#fff' : C.gris }}>{hecha && !esActual ? '✓' : e.n}</span>
                {!chico && <span style={{ fontSize: 13.5, fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.l}</span>}
              </div>
              {chico && <div style={{ fontSize: 10, fontWeight: 700, textAlign: 'center', marginTop: 3, lineHeight: 1.15 }}>{e.corto}</div>}
              <div style={{ fontSize: chico ? 10 : 11.5, fontWeight: 700, marginTop: 3, textAlign: chico ? 'center' : 'left', opacity: p?.n || esActual ? 1 : 0.75 }}>
                {p?.n > 0 ? (chico ? fN(p.n) : p.texto || `${fN(p.n)} ${p.n === 1 ? 'pendiente' : 'pendientes'}`) : esActual ? (chico ? 'Ahora' : 'Etapa actual') : hecha ? (chico ? '' : 'Lista') : ''}
              </div>
            </button>
          )
        })}
      </div>
      {accion && (
        <div style={{ marginTop: 10, borderRadius: 14, padding: chico ? 12 : 14, background: '#fff', border: `2px solid ${colorEtapa(accion.etapa)}`, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 240px', minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: colorEtapa(accion.etapa), textTransform: 'uppercase', letterSpacing: 0.4 }}>Lo que sigue</div>
            {accion.falta?.length > 0
              ? <div style={{ fontSize: 13, color: C.ink, lineHeight: 1.5, marginTop: 2 }}>Antes falta: {accion.falta.join(' · ')}.</div>
              : accion.nota && <div style={{ fontSize: 13, color: C.ink, lineHeight: 1.5, marginTop: 2 }}>{accion.nota}</div>}
          </div>
          {accion.texto && (
            <Boton grande color={colorEtapa(accion.etapa)} dis={accion.dis} onClick={accion.onClick} style={{ flex: chico ? '1 1 100%' : '0 0 auto', minWidth: 240 }}>{accion.texto}</Boton>
          )}
        </div>
      )}
    </div>
  )
}
