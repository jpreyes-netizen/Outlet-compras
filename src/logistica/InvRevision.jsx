// ═══════════════════════════════════════════════════════════════════
// InvRevision.jsx — Revisión del Director después del cierre (C4)
// Outlet de Puertas · Módulo Logística
//
// El jefe cierra la misma noche. Si el inventario superó los umbrales, un
// administrador que no participó decide dentro de 2 días hábiles: conforme,
// pedir respaldo o auditoría. La auditoría crea un cíclico solo con los
// productos elegidos, enlazado; el original no se reabre. Todo queda en el
// historial. Es una marca del documento (toma.revision), no un estado nuevo.
// ═══════════════════════════════════════════════════════════════════
import React, { useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { guardarToma } from './invDatos.js'
import { crearInventario } from './invCrear.js'
import { avisar } from './invAvisos.js'
import { leerToma, conDiferencia, diferenciaDe, costoDe, resumenExcepciones } from './invPlanillas.js'
import { REVISION, revisionDe, estadoRevision, revisionAbierta, registrarEvento, permisosPersona } from './invReglas.js'
import { entradaHistorial, hoyCL, fechaCL } from './invFecha.js'
import { C, S, Boton, Aviso, fN, fPs, fU, fHora, norm } from './invUi.jsx'

const plur = (n, a, b) => `${fN(n)} ${n === 1 ? a : b}`
export const TEXTO_DECISION = { CONFORME: 'Revisión: conforme', PEDIR_RESPALDO: 'Revisión: pide respaldo', RESPUESTA: 'Respuesta a la revisión', AUDITORIA: 'Revisión: pide auditoría' }

/** Etiqueta del estado de la revisión, para la lista y la cabecera. */
export function ChipRevision({ inv }) {
  const e = estadoRevision(inv, hoyCL())
  return e ? <span style={S.chip(REVISION[e].c, e === 'VENCIDA')}>{REVISION[e].l}</span> : null
}

export default function InvRevisionPanel({ inv, setInv, detalles = [], cu, esAdmin = false, puedeOp = false, sucs = [], correos = [], onAbrir, onRefresh }) {
  const [modo, setModo] = useState(null)          // null | 'CONFORME' | 'PEDIR_RESPALDO' | 'AUDITORIA' | 'RESPUESTA'
  const [texto, setTexto] = useState('')
  const [sel, setSel] = useState(() => new Set())
  const [busca, setBusca] = useState('')
  const [fecha, setFecha] = useState(hoyCL())
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const rev = revisionDe(inv), estado = estadoRevision(inv, hoyCL())
  const toma = leerToma(inv.toma)
  const yo = useMemo(() => permisosPersona(inv, detalles, cu.nombre), [inv, detalles, cu.nombre])
  const difs = useMemo(() => detalles.filter(conDiferencia).sort((a, b) => Math.abs(diferenciaDe(b) * costoDe(b)) - Math.abs(diferenciaDe(a) * costoDe(a))), [detalles])
  if (!rev) return toma.origen?.inventario ? (
    <div style={{ ...S.card, fontSize: 12.5, borderColor: C.morado + '50' }}><strong style={{ color: C.morado }}>Auditoría de {toma.origen.inventario}.</strong> Las diferencias de este conteo se ajustan aquí; el original no cambia. {onAbrir && <Boton chico lleno={false} color={C.morado} onClick={() => onAbrir(toma.origen.inventario)}>Abrir el original</Boton>}</div>
  ) : null
  const abierta = revisionAbierta(inv), color = REVISION[estado].c
  const n = norm(busca.trim())
  const lista = n.length >= 2 ? detalles.filter(d => norm(d.producto).includes(n) || norm(d.sku).includes(n)).slice(0, 30) : difs

  const decidir = async tipo => {
    setOcupado(true); setMsg('')
    try {
      const at = new Date().toISOString()
      let nuevo = null
      if (tipo === 'AUDITORIA') {
        const skus = detalles.filter(d => sel.has(d.id)).map(d => d.sku)
        if (!skus.length) throw new Error('Elige al menos un producto.')
        nuevo = await crearInventario({ cu, sucs, skus, onPaso: setMsg, form: { tipo_inventario: 'CICLICO', sucursal_codigo: inv.sucursal_codigo, fecha_planificada: fecha, forma_registro: 'AB', es_prueba: inv.es_prueba, notas: `Auditoría de ${inv.id}${texto.trim() ? ': ' + texto.trim() : ''}` },
          toma: { alcance: { tipo: 'PARCIAL', modo: 'AUDITORIA', productos: skus.length }, origen: { inventario: inv.id, por: cu.nombre, at } } })
      }
      const skus = tipo === 'AUDITORIA' ? detalles.filter(d => sel.has(d.id)).map(d => d.sku) : null
      const exc = resumenExcepciones(detalles, toma)
      const t = await guardarToma(inv.id, x => {
        x.revision = registrarEvento(x.revision, { tipo, por: cu.nombre, at, texto, inventario: nuevo?.id || null, skus })
        // Dar conforme también valida los productos que no se alcanzaron a inventariar
        if (tipo === 'CONFORME' && exc.productos > 0 && !exc.validada) x.excepcionesVal = { por: cu.nombre, at, comentario: texto.trim() || 'Conforme en la revisión del cierre' }
      })
      const campos = { historial_estados: [...(inv.historial_estados || []), entradaHistorial(inv.estado, cu.nombre, { tipo: 'REVISION', decision: tipo, motivo: [texto.trim(), nuevo ? `${nuevo.id}, ${plur(nuevo.lineas, 'producto', 'productos')}` : ''].filter(Boolean).join(' · ') })],
        ...(['CONFORME', 'AUDITORIA'].includes(tipo) ? { validado_por_director: cu.nombre, fecha_validacion_dir: at } : {}) }
      const { error } = await supabase.from('log_inv_cabeceras').update(campos).eq('id', inv.id)
      if (error) throw new Error(error.message)
      setInv(p => ({ ...p, ...campos, toma: t })); setModo(null); setTexto(''); setSel(new Set())
      setMsg(tipo === 'AUDITORIA' ? `✅ Se creó ${nuevo.id} con ${plur(nuevo.lineas, 'producto', 'productos')}, enlazado a este inventario.` : tipo === 'CONFORME' ? '✅ Revisado y conforme.' : tipo === 'RESPUESTA' ? '✅ Respuesta enviada. Vuelve a revisión.' : '✅ Se pidió el respaldo.')
      if (tipo === 'RESPUESTA') avisar({ correos, inv, titulo: `Respuesta a la revisión · ${inv.id}`, lineas: [`${cu.nombre} respondió:`, texto.trim()] })
      if (onRefresh) onRefresh()
    } catch (e) { setMsg('❌ ' + e.message) } finally { setOcupado(false) }
  }

  return (
    <div style={{ ...S.card, border: `2px solid ${color}70`, padding: 16 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 15, color }}>{REVISION[estado].l}</strong>
        <span style={{ fontSize: 12.5, color: C.slate }}>{abierta ? `Vence el ${fechaCL(rev.vence)}` : `${rev.revisado_por} · ${fHora(rev.revisado_at)}`}</span>
        {rev.auditoria && onAbrir && <Boton chico lleno={false} color={C.morado} onClick={() => onAbrir(rev.auditoria)}>Abrir la auditoría {rev.auditoria}</Boton>}
      </div>
      <div style={{ fontSize: 12.5, color: C.ink, lineHeight: 1.6, marginTop: 4 }}>{rev.razones.join(' · ')}</div>
      {(rev.eventos || []).map((e, i) => (
        <div key={i} style={{ marginTop: 8, padding: '8px 12px', background: C.suave, borderRadius: 10, fontSize: 12.5, lineHeight: 1.5 }}>
          <strong>{TEXTO_DECISION[e.tipo]}</strong> · {e.por} · {fHora(e.at)}{e.texto && <div>{e.texto}</div>}{e.skus && <div style={{ color: C.slate }}>{e.inventario}: {e.skus.join(', ')}</div>}
        </div>
      ))}

      {abierta && !modo && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          {esAdmin && yo.puedeRevisar && (<>
            <Boton color={C.verde} onClick={() => setModo('CONFORME')}>Conforme</Boton>
            <Boton lleno={false} color={C.ambar} onClick={() => setModo('PEDIR_RESPALDO')}>Pedir respaldo</Boton>
            <Boton lleno={false} color={C.morado} onClick={() => { setModo('AUDITORIA'); setSel(new Set(difs.slice(0, 2).map(d => d.id))) }}>Pedir auditoría</Boton>
          </>)}
          {puedeOp && rev.estado === 'RESPALDO' && <Boton color={C.azul} onClick={() => setModo('RESPUESTA')}>Responder</Boton>}
        </div>
      )}
      {abierta && esAdmin && !yo.puedeRevisar && <div style={{ fontSize: 12.5, color: C.ambar, fontWeight: 600, marginTop: 8 }}>{yo.motivoRevisar}</div>}
      {abierta && !esAdmin && rev.estado === 'PENDIENTE' && <div style={{ fontSize: 12.5, color: C.slate, marginTop: 8 }}>El ajuste en BSALE se hace igual hoy. El Director lo revisa después.</div>}
      {abierta && rev.estado === 'RESPALDO' && puedeOp && !modo && <div style={{ fontSize: 12.5, color: C.slate, marginTop: 8 }}>Sube los archivos en Documentos del inventario, más abajo, y responde aquí.</div>}

      {modo && (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${C.line}` }}>
          {modo === 'AUDITORIA' && (<>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Productos que se vuelven a contar ({fN(sel.size)})</div>
            <input style={{ ...S.input, width: '100%', marginBottom: 6 }} placeholder="Buscar otro producto del documento" value={busca} onChange={e => setBusca(e.target.value)} />
            <div style={{ maxHeight: 260, overflow: 'auto', border: `1px solid ${C.line}`, borderRadius: 10, marginBottom: 8 }}>
              {lista.map(d => (
                <label key={d.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '9px 12px', borderBottom: `1px solid ${C.suave}`, cursor: 'pointer', fontSize: 12.5 }}>
                  <input type="checkbox" checked={sel.has(d.id)} onChange={() => setSel(p => { const x = new Set(p); if (x.has(d.id)) x.delete(d.id); else x.add(d.id); return x })} />
                  <span style={{ flex: 1 }}><strong>{d.producto}</strong> <span style={{ color: C.slate }}>{d.sku}</span></span>
                  <span style={{ whiteSpace: 'nowrap', fontWeight: 700, color: diferenciaDe(d) < 0 ? C.rojo : C.azul }}>{fU(diferenciaDe(d))} · {fPs(diferenciaDe(d) * costoDe(d))}</span>
                </label>
              ))}
              {!lista.length && <div style={{ padding: 12, fontSize: 12.5, color: C.slate }}>Sin productos.</div>}
            </div>
            <label style={{ fontSize: 12.5, display: 'inline-flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>Fecha del conteo <input type="date" style={S.input} min={hoyCL()} value={fecha} onChange={e => setFecha(e.target.value)} /></label>
          </>)}
          <textarea style={{ ...S.input, width: '100%', minHeight: 60 }} value={texto} onChange={e => setTexto(e.target.value)}
            placeholder={{ CONFORME: 'Comentario (opcional)', PEDIR_RESPALDO: 'Qué respaldo o explicación falta', AUDITORIA: 'Motivo de la auditoría (opcional)', RESPUESTA: 'Explicación y qué documento subiste' }[modo]} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <Boton color={{ CONFORME: C.verde, PEDIR_RESPALDO: C.ambar, AUDITORIA: C.morado, RESPUESTA: C.azul }[modo]} dis={ocupado || (modo === 'AUDITORIA' && !sel.size)} onClick={() => decidir(modo)}>
              {ocupado ? 'Guardando...' : { CONFORME: 'Dar conforme', PEDIR_RESPALDO: 'Pedir respaldo', AUDITORIA: 'Crear la auditoría', RESPUESTA: 'Enviar respuesta' }[modo]}</Boton>
            <Boton lleno={false} color={C.slate} onClick={() => { setModo(null); setTexto(''); setMsg('') }}>Cancelar</Boton>
          </div>
        </div>
      )}
      <Aviso style={{ marginTop: 10 }}>{msg}</Aviso>
    </div>
  )
}

/** Panel del Director en la lista: revisiones abiertas, las vencidas primero. */
export function InvRevisionesPendientes({ inventarios = [], onAbrir }) {
  const hoy = hoyCL()
  const ls = inventarios.filter(i => i.estado === 'CERRADO' && revisionAbierta(i)).sort((a, b) => String(revisionDe(a).vence).localeCompare(String(revisionDe(b).vence)))
  const autorizar = inventarios.filter(i => i.estado === 'CONCILIACION' && !leerToma(i.toma).autorizacion && (i.tipo_inventario === 'GENERAL' || leerToma(i.toma).pideAutorizacion))
  if (!ls.length && !autorizar.length) return null
  const vencidas = ls.filter(i => estadoRevision(i, hoy) === 'VENCIDA').length
  const fila = (i, texto, chip) => (
    <button key={i.id} type="button" onClick={() => onAbrir(i.id)} style={{ width: '100%', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', border: 'none', borderTop: `1px solid ${C.suave}`, background: '#fff', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
      <strong style={{ fontSize: 13, color: C.navy }}>{i.id}</strong><span style={{ fontSize: 12.5, color: C.slate }}>{i.sucursal_nombre || i.sucursal_codigo}</span>{chip}
      <span style={{ fontSize: 12.5, color: C.ink, flex: '1 1 300px' }}>{texto}</span>
    </button>
  )
  return (
    <div style={{ ...S.card, padding: 0, overflow: 'hidden', border: `2px solid ${vencidas ? C.rojo : C.ambar}60` }}>
      <div style={{ padding: '11px 14px', fontSize: 14, fontWeight: 800, color: vencidas ? C.rojo : C.ambar }}>
        {[ls.length && `${plur(ls.length, 'inventario por revisar', 'inventarios por revisar')}${vencidas ? `, ${plur(vencidas, 'vencido', 'vencidos')}` : ''}`, autorizar.length && `${plur(autorizar.length, 'inventario espera', 'inventarios esperan')} autorización para cerrar`].filter(Boolean).join(' · ')}
      </div>
      {ls.map(i => fila(i, `Vence el ${fechaCL(revisionDe(i).vence)} · ${revisionDe(i).razones[0]}${revisionDe(i).razones.length > 1 ? ` y ${revisionDe(i).razones.length - 1} más` : ''}`, <ChipRevision inv={i} />))}
      {autorizar.map(i => { const p = leerToma(i.toma).pideAutorizacion; return fila(i, p ? `${p.por} la pidió el ${fHora(p.at)}` : 'Es un inventario general: la necesitará al terminar la conciliación', <span style={S.chip(p ? C.rojo : C.slate, !!p)}>{p ? 'Autorizar' : 'En conciliación'}</span>) })}
    </div>
  )
}
