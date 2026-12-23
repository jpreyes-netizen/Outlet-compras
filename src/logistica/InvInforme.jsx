// ═══════════════════════════════════════════════════════════════════
// InvInforme.jsx — Informe del jefe dentro del ERP y descarga del informe (D3, D4)
// Outlet de Puertas · Módulo Logística
// Reemplaza el Word de los jefes y los dos informes anteriores. El borrador se
// guarda solo; al enviarlo queda con fecha y cuenta para el cierre documental.
// ═══════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { LOGO_B64 } from './logo_b64.js'
import { guardarToma } from './invDatos.js'
import { leerToma } from './invPlanillas.js'
import { CAUSAS, SIN_EXPLICACION, faltaInforme, diferenciasOrdenadas, datosInforme, causaDe } from './invInforme.js'
import { armarInformePdf } from './invInformePdf.js'
import { libroAjuste } from './invExportar.js'
import { evaluarCierre, fueRecontada, sumarHabiles, fechaConteo, OBJETIVO_DIAS_HABILES } from './invCierre.js'
import { cargarNoHabiles } from './InvCierre.jsx'
import { diferenciaDe, costoDe } from './invPlanillas.js'
import { fechaCL, hoyCL } from './invFecha.js'
import { C, S, Boton, Aviso, fN, fPs, fU, fHora, descargarExcel, cargarPdf } from './invUi.jsx'

const plur = (n, a, b) => `${fN(n)} ${n === 1 ? a : b}`

/** Reúne los datos del informe con los documentos subidos y lo registrado en BSALE. */
async function reunir({ inv, detalles, sucNombre }) {
  const con = f => detalles.filter(d => diferenciaDe(d) !== null && f(diferenciaDe(d))).length
  const [{ data: docs }, noHabiles, merma] = await Promise.all([
    supabase.from('log_inv_documentos').select('tipo,contenido,nombre,subido_at').eq('inventario_id', inv.id), cargarNoHabiles().catch(() => new Set()),
    inv.consumo_bsale_id ? supabase.from('log_mermas').select('total_unidades').eq('bsale_consumption_id', inv.consumo_bsale_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const cierre = evaluarCierre(inv, { docs: docs || [], noHabiles, recontadas: detalles.filter(fueRecontada).length, lineasSobrante: con(x => x > 0), lineasFaltante: con(x => x < 0) })
  return datosInforme({ inv, lineas: detalles, sucNombre, cierre, unidadesBsale: { consumo: merma?.data?.total_unidades ?? null } })
}

/** antes: guarda el borrador pendiente y devuelve la toma al día, para que el archivo salga con lo último escrito. */
export function DescargarInforme({ inv: invProp, detalles = [], sucNombre, cu, antes = null }) {
  const [msg, setMsg] = useState('')
  const bajar = async tipo => {
    setMsg('⏳ Armando el informe...')
    try {
      const alDia = antes ? await antes() : null
      const inv = alDia ? { ...invProp, toma: alDia } : invProp
      const D = await reunir({ inv, detalles, sucNombre })
      if (tipo === 'pdf') armarInformePdf(await cargarPdf(), D, { logo: LOGO_B64 }).save(`Informe_${inv.id}.pdf`)
      else {
        const libro = libroAjuste({ inv, lineas: detalles, sucNombre, usuario: cu?.nombre || '' })
        await descargarExcel(`Informe_${inv.id}.xlsx`, [
          { nombre: 'Informe', anchos: [34, 40, 16, 18, 16, 40], filas: [...D.identificacion, [], ['Resultado', 'Productos', 'Unidades', 'Monto $'], ...D.resultados, ['ERI %', D.eri.oficial === null ? '' : Math.round(D.eri.oficial * 10) / 10], ...(D.eri.ambas ? [['ERI % sin productos en 0', D.eri.limpio === null ? '' : Math.round(D.eri.limpio * 10) / 10]] : []),
            [], ['Cuadre', 'Estado', 'Unidades', 'Monto ERP $', 'Monto BSALE $', 'N° de documento'], ...D.cuadre.map(c => [c.nombre, c.estado, c.uds, c.monto, c.montoBsale ?? '', c.folio]), [], ['Acción correctiva', 'Responsable', 'Plazo'], ...(D.informe?.acciones || []).map(a => [a.accion, a.responsable, a.plazo || '']), [], ['Observaciones', D.informe?.observaciones || '']] },
          { nombre: 'Diferencias', anchos: [18, 48, 26, 9, 9, 9, 13, 40], filas: [['SKU', 'Producto', 'Categoría', 'Foto', 'Final', 'Diferencia', 'Monto $', 'Causa'], ...D.diferencias.map(d => [d.sku, d.producto, d.categoria, d.foto, d.final, d.dif, d.monto, d.causa])] },
          { nombre: 'Reconteos', anchos: [18, 48, 28, 14, 10, 24, 26], filas: [['SKU', 'Producto', 'Motivo', 'Conteo', 'Reconteo', 'Resultado', 'Recontó'], ...D.reconteos.map(r => [r.sku, r.producto, r.tipo, r.antes ?? '', r.reconteo, r.resultado, r.por])] },
          ...libro.hojas.slice(1),
        ])
      }
      setMsg('')
    } catch (e) { setMsg('❌ ' + e.message) }
  }
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <Boton onClick={() => bajar('pdf')} dis={!detalles.length}>Informe en PDF</Boton>
      <Boton lleno={false} onClick={() => bajar('xlsx')} dis={!detalles.length}>Informe en Excel</Boton>
      <Aviso>{msg}</Aviso>
    </div>
  )
}

export default function InvInformeJefe({ inv, setInv, detalles = [], cu, puedeOp = false, esAdmin = false, sucNombre }) {
  const toma = leerToma(inv.toma)
  const guardado = toma.informe || {}
  const [f, setF] = useState(() => ({ causas: guardado.causas || {}, acciones: guardado.acciones?.length ? guardado.acciones : [{ accion: '', responsable: '', plazo: '' }], observaciones: guardado.observaciones || '', retro: guardado.retro || '', conRetro: !!guardado.retro }))
  const [msg, setMsg] = useState('')
  const [masiva, setMasiva] = useState('')
  const [vence, setVence] = useState(null)
  const [todas, setTodas] = useState(false)
  const espera = useRef(null), ultimo = useRef(f), pendiente = useRef(false)
  const difs = useMemo(() => diferenciasOrdenadas(detalles, toma), [detalles]) // eslint-disable-line react-hooks/exhaustive-deps
  const enviado = !!guardado.enviado_at, editable = puedeOp && !enviado
  useEffect(() => { let v = true; cargarNoHabiles().then(nh => { if (v) setVence(sumarHabiles(fechaConteo(inv), OBJETIVO_DIAS_HABILES, nh)) }).catch(() => {}); return () => { v = false } }, [inv.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const limpio = x => ({ causas: x.causas, acciones: x.acciones.filter(a => a.accion || a.responsable || a.plazo), observaciones: x.observaciones, retro: x.conRetro ? x.retro : '' })
  const guardar = async (extra = {}) => {
    clearTimeout(espera.current); pendiente.current = false
    const t = await guardarToma(inv.id, y => { y.informe = { ...(y.informe || {}), ...limpio(ultimo.current), por: cu.nombre, at: new Date().toISOString(), ...extra } })
    setInv(p => ({ ...p, toma: t }))
    return t
  }
  const cambiar = cambio => {
    pendiente.current = true
    setF(p => { const n = { ...p, ...cambio(p) }; ultimo.current = n; return n })
    clearTimeout(espera.current)
    espera.current = setTimeout(() => guardar().then(() => setMsg('Borrador guardado.')).catch(e => setMsg('❌ ' + e.message)), 1200)
  }
  const alSalir = useRef(null); alSalir.current = () => { if (pendiente.current) guardar().catch(() => {}); else clearTimeout(espera.current) }
  useEffect(() => () => alSalir.current(), [])   // si se sale antes de guardar el borrador, no se pierde
  const falta = faltaInforme(limpio(f), detalles, toma)
  const enviar = async () => {
    try { await guardar({ enviado_at: new Date().toISOString(), enviado_por: cu.nombre }); setMsg('✅ Informe enviado.') } catch (e) { setMsg('❌ ' + e.message) }
  }
  const reabrir = async () => { try { const t = await guardarToma(inv.id, y => { if (y.informe) { y.informe.reabierto = { por: cu.nombre, at: new Date().toISOString() }; delete y.informe.enviado_at; delete y.informe.enviado_por } }); setInv(p => ({ ...p, toma: t })); setMsg('Informe abierto para corregir.') } catch (e) { setMsg('❌ ' + e.message) } }
  const sinCausa = difs.filter(d => !f.causas[d.id]?.causa && !d.cruce_confirmado_con)
  const visibles = todas ? difs : difs.slice(0, 10)
  const eti = { fontSize: 13.5, fontWeight: 800, color: C.navy, margin: '16px 0 6px' }

  return (
    <div style={{ ...S.card, border: `2px solid ${enviado ? C.verde : C.azul}60`, padding: 16 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 15, color: C.navy }}>Informe de cierre</strong>
        <span style={S.chip(enviado ? C.verde : vence && hoyCL() > vence ? C.rojo : C.ambar)}>{enviado ? `Enviado por ${guardado.enviado_por} el ${fHora(guardado.enviado_at)}` : `Pendiente${vence ? `, para el ${fechaCL(vence)}` : ''}`}</span>
        <span style={{ marginLeft: 'auto' }}><DescargarInforme inv={inv} detalles={detalles} sucNombre={sucNombre} cu={cu} antes={() => (pendiente.current ? guardar() : null)} /></span>
      </div>
      <div style={{ fontSize: 12.5, color: C.slate, lineHeight: 1.55, marginTop: 4 }}>El ERP completa la identificación, los resultados, los reconteos y el cuadre. Aquí va solo lo que necesita explicación.</div>

      <div style={eti}>1. Causa de cada diferencia{difs.length ? ` (${fN(difs.length - sinCausa.length)} de ${fN(difs.length)})` : ''}</div>
      {!difs.length && <div style={{ fontSize: 13, color: C.verde, fontWeight: 600 }}>No hubo diferencias.</div>}
      {editable && sinCausa.length > 1 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8, fontSize: 12.5 }}>
          <span>Las {fN(sinCausa.length)} sin causa:</span>
          <select style={S.input} value={masiva} onChange={e => setMasiva(e.target.value)}><option value="">Elige una causa</option>{CAUSAS.map(c => <option key={c}>{c}</option>)}</select>
          <Boton chico dis={!masiva} onClick={() => { cambiar(p => ({ causas: { ...p.causas, ...Object.fromEntries(sinCausa.map(d => [d.id, { causa: masiva, detalle: '' }])) } })); setMasiva('') }}>Poner a todas</Boton>
        </div>
      )}
      {visibles.map(d => { const c = f.causas[d.id] || (d.cruce_confirmado_con ? { causa: CAUSAS[0], detalle: `con ${d.cruce_confirmado_con}` } : {})
        const poner = x => cambiar(p => ({ causas: { ...p.causas, [d.id]: { causa: '', detalle: '', ...(p.causas[d.id] || c), ...x } } }))
        return (
          <div key={d.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '8px 0', borderTop: `1px solid ${C.suave}`, fontSize: 12.5 }}>
            <span style={{ flex: '1 1 260px', minWidth: 0 }}><strong>{d.producto}</strong><span style={{ display: 'block', color: C.slate, fontSize: 11.5 }}>{d.sku} · <strong style={{ color: diferenciaDe(d) < 0 ? C.rojo : C.azul }}>{fU(diferenciaDe(d))} u · {fPs(diferenciaDe(d) * costoDe(d))}</strong></span></span>
            {editable ? (<>
              <select style={{ ...S.input, borderColor: c.causa ? C.line : C.ambar, flex: '0 1 210px' }} value={c.causa || ''} onChange={e => poner({ causa: e.target.value })}><option value="">Elige la causa</option>{CAUSAS.map(x => <option key={x}>{x}</option>)}</select>
              <input style={{ ...S.input, flex: '1 1 180px' }} placeholder={c.causa === SIN_EXPLICACION ? 'Qué se revisó' : 'Detalle o documento (opcional)'} value={c.detalle || ''} onChange={e => poner({ detalle: e.target.value })} />
            </>) : <span style={{ flex: '1 1 260px' }}>{causaDe(d, toma) || 'Sin informar'}</span>}
          </div>) })}
      {difs.length > 10 && <Boton chico lleno={false} color={C.slate} onClick={() => setTodas(v => !v)}>{todas ? 'Ver solo las 10 más grandes' : `Ver las ${fN(difs.length)}`}</Boton>}

      <div style={eti}>2. Acciones correctivas</div>
      {f.acciones.map((a, i) => { const poner = x => cambiar(p => ({ acciones: p.acciones.map((y, j) => (j === i ? { ...y, ...x } : y)) }))
        return editable ? (
          <div key={i} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
            <input style={{ ...S.input, flex: '2 1 260px' }} placeholder="Qué se va a hacer" value={a.accion} onChange={e => poner({ accion: e.target.value })} />
            <input style={{ ...S.input, flex: '1 1 150px' }} placeholder="Responsable" value={a.responsable} onChange={e => poner({ responsable: e.target.value })} />
            <input type="date" style={S.input} aria-label="Plazo" value={a.plazo || ''} onChange={e => poner({ plazo: e.target.value })} />
          </div>
        ) : a.accion ? <div key={i} style={{ fontSize: 12.5, padding: '4px 0' }}>{a.accion} · <strong>{a.responsable}</strong> · {fechaCL(a.plazo)}</div> : null })}
      {editable && <Boton chico lleno={false} onClick={() => cambiar(p => ({ acciones: [...p.acciones, { accion: '', responsable: '', plazo: '' }] }))}>Agregar otra acción</Boton>}

      <div style={eti}>3. Observaciones</div>
      {editable ? <textarea style={{ ...S.input, width: '100%', minHeight: 60 }} placeholder="Algo que la Dirección deba saber de este conteo (opcional)" value={f.observaciones} onChange={e => cambiar(() => ({ observaciones: e.target.value }))} /> : <div style={{ fontSize: 12.5 }}>{guardado.observaciones || 'Sin observaciones.'}</div>}
      {editable ? (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, marginTop: 10, cursor: 'pointer' }}><input type="checkbox" checked={f.conRetro} onChange={e => cambiar(() => ({ conRetro: e.target.checked }))} />Quiero proponer una mejora al sistema o al proceso</label>
      ) : guardado.retro && <div style={{ fontSize: 12.5, marginTop: 8 }}><strong>Propuesta de mejora:</strong> {guardado.retro}</div>}
      {editable && f.conRetro && <textarea style={{ ...S.input, width: '100%', minHeight: 54, marginTop: 6 }} placeholder="Tu propuesta" value={f.retro} onChange={e => cambiar(() => ({ retro: e.target.value }))} />}

      {editable && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 14 }}>
          <Boton color={C.verde} dis={falta.length > 0} onClick={enviar}>Enviar informe</Boton>
          {falta.length > 0 && <span style={{ fontSize: 12.5, color: C.ambar, fontWeight: 600 }}>Falta {falta.join(' · ')}.</span>}
        </div>
      )}
      {enviado && esAdmin && <Boton chico lleno={false} color={C.slate} style={{ marginTop: 10 }} onClick={reabrir}>Abrir para corregir</Boton>}
      {msg && <div style={{ fontSize: 12, marginTop: 8, color: msg.startsWith('❌') ? C.rojo : C.slate, fontWeight: 600 }}>{msg}</div>}
      <div style={{ fontSize: 12, color: C.slate, marginTop: 10 }}>Las hojas firmadas y los comprobantes se suben más abajo, en Documentos. {plur(difs.length, 'diferencia', 'diferencias')} en total.</div>
    </div>
  )
}
