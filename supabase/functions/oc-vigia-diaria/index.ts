// supabase/functions/oc-vigia-diaria/index.ts · v4 (PILOTO)
// ═══════════════════════════════════════════════════════════════════════════
// VIGÍA OC · digest diario de compuertas pendientes del flujo de compras
// Outlet de Puertas · Etapa 1: envía SOLO a Gerencia General (piloto).
//
// Fuente: vista v_oc_pendientes_compuerta (pago_hito, doc_sin_validar,
// eta_vencida, por_cerrar, aprobacion_detenida, estado_detenido).
// Principios: P0 (si no hay pendientes, no envía) · P2 (T-2) · P3 (deep-link
// por fila) · P4 (un correo/día). Idempotencia de corrida en oc_alertas_log.
//
// Invocación: POST {} (cron 08:30 Chile) · {"dry_run":true} arma y no envía ·
// {"to":["correo"]} sobreescribe destinatarios (pruebas; exige x-cron-key).
//
// v4 (28-dic-2026): suma lo que encontró el agente de facturas (v_cmp_fact_aviso): facturas por vencer o por
// reclamar con mercadería que no llegó, pagos sin conciliar y precios sobre la OC. Va en el mismo correo (P4).
// Las cuotas de OC que el banco ya pagó dejan de contarse como vencidas: al 28-12 eran 857 de los 1.843 millones.
// Además, cambiar el destinatario exige la llave: antes cualquiera con la URL podía pedir el resumen a su correo.
// Infraestructura Brevo idéntica a asistencia-reporte-diario v12.
// ═══════════════════════════════════════════════════════════════════════════
import { createClient } from 'jsr:@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const BREVO_API_KEY = Deno.env.get('BREVO_API_KEY')!
const EMAIL_REMITENTE = Deno.env.get('EMAIL_REMITENTE') || 'jpreyes@outletdepuertas.cl'
const EMAIL_REMITENTE_NOMBRE = Deno.env.get('EMAIL_REMITENTE_NOMBRE') || 'Outlet de Puertas ERP'
const APP_URL = Deno.env.get('APP_URL') || 'https://outletdepuertas-erp.netlify.app'
const PILOTO_TO = ['jpreyes@outletdepuertas.cl']   // Etapa 2: tabla de destinatarios por rol

const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' }
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } })

const C = { navy:'#16213E', ink:'#1C1C1E', slate:'#6E6E73', line:'#E2E2E6', fog:'#FAFAFB', rojo:'#B42318', verde:'#1E7A44', ambar:'#B25E09' }
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const fmt = (n: number) => '$' + Math.round(n || 0).toLocaleString('es-CL')
const hoyChile = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())
const fFecha = (iso: string) => { const [y,m,d] = iso.split('-'); return `${d}-${m}-${y}` }

type Pend = { tipo_evento:string; oc_id:string|null; dueno_rol:string; detalle:string; monto:number|null; dias:number; severidad:string; deeplink:string }

const NOMBRE_EVENTO: Record<string,string> = {
  pago_hito:'Hito de pago', doc_sin_validar:'Documento sin validar', eta_vencida:'ETA vencida',
  por_cerrar:'Recibida sin cerrar', aprobacion_detenida:'Aprobación detenida', estado_detenido:'Estado sin avance' }
const NOMBRE_ROL: Record<string,string> = { analista:'Analista', dir_finanzas:'Dir. Finanzas', dir_negocios:'Dir. Negocios', dir_operaciones:'Dir. Operaciones' }

function fila(p: Pend, i: number): string {
  const cta = `${APP_URL}/${p.deeplink}`
  const sev = p.severidad === 'vencido' ? C.rojo : C.ambar
  return `<tr style="${i % 2 ? `background:${C.fog};` : ''}">\n    <td style="padding:7px 10px;border-bottom:1px solid ${C.line};font-size:12.5px;color:${C.ink}">\n      <b>${p.oc_id || '—'}</b> · ${p.detalle}\n      <div style="font-size:10.5px;color:${C.slate};margin-top:1px">${NOMBRE_EVENTO[p.tipo_evento] || p.tipo_evento} · dueño: ${NOMBRE_ROL[p.dueno_rol] || p.dueno_rol} · <span style="color:${sev};font-weight:700">${p.dias >= 0 ? p.dias + ' días' : 'en ' + Math.abs(p.dias) + ' días'}</span>${p.monto ? ' · ' + fmt(p.monto) : ''}</div>\n    </td>\n    <td align="right" style="padding:7px 10px;border-bottom:1px solid ${C.line};white-space:nowrap">\n      <a href="${cta}" target="_blank" style="background:${C.navy};color:#fff;text-decoration:none;font-size:11px;font-weight:700;padding:6px 12px;border-radius:7px;display:inline-block">Resolver →</a>\n    </td></tr>`
}

function seccion(titulo: string, color: string, items: Pend[], max = 10): string {
  if (!items.length) return ''
  const filas = items.slice(0, max).map(fila).join('')
  const resto = items.length > max
    ? `<tr><td colspan="2" style="padding:8px 10px;font-size:11px;color:${C.slate}">… y ${items.length - max} pendiente(s) más de esta categoría · <a href="${APP_URL}" style="color:${C.navy};font-weight:700">ver en el ERP →</a></td></tr>` : ''
  return `<div style="border-left:4px solid ${color};background:#fff;padding:14px 16px;margin:0 0 14px">\n    <div style="font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:${color};font-weight:800">${titulo} — ${items.length}</div>\n    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;border-collapse:collapse">${filas}${resto}</table></div>`
}

// ─── Facturas por OC: lo que el agente dejó por revisar ───
type Aviso = { tipo:string; severidad:string; area:string; oc_id:string|null; folio:string|null; proveedor:string; titulo:string; detalle:string|null; accion:string; monto:number|null; base:string }

function seccionFacturas(av: Aviso[], confirmar: number, solas: number): string {
  if (!av.length && !confirmar && !solas) return ''
  const enlace = `${APP_URL}/#go/compras/facturas_oc`
  const filas = av.slice(0, 8).map((a, i) => `<tr style="${i % 2 ? `background:${C.fog};` : ''}">
    <td style="padding:7px 10px;border-bottom:1px solid ${C.line};font-size:12.5px;color:${C.ink}">
      <b>${esc(a.titulo)}</b>
      <div style="font-size:11.5px;color:${C.ink};margin-top:1px">${esc(a.detalle)}</div>
      <div style="font-size:10.5px;color:${C.slate};margin-top:1px">${esc([a.oc_id, a.proveedor].filter(Boolean).join(' · '))} · ${esc(a.area)}: <span style="color:${a.severidad === 'alta' ? C.rojo : C.ambar};font-weight:700">${esc(a.accion)}</span></div>
    </td>
    <td align="right" style="padding:7px 10px;border-bottom:1px solid ${C.line};white-space:nowrap;font-size:12.5px;font-weight:700;color:${C.ink}">${a.monto ? `${fmt(a.monto)}<div style="font-size:10px;font-weight:400;color:${C.slate}">${esc(a.base)}</div>` : ''}</td></tr>`).join('')
  const pie = [av.length > 8 ? `${av.length - 8} avisos más` : '', confirmar ? `${confirmar} ${confirmar === 1 ? 'factura espera' : 'facturas esperan'} que confirmes su OC` : '', solas ? `el agente asoció ${solas} desde ayer` : ''].filter(Boolean).join(' · ')
  return `<div style="border-left:4px solid ${av.some(a => a.severidad === 'alta') ? C.rojo : C.ambar};background:#fff;padding:14px 16px;margin:0 0 14px">
    <div style="font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:${av.some(a => a.severidad === 'alta') ? C.rojo : C.ambar};font-weight:800">Facturas y recepción — ${av.length}</div>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;border-collapse:collapse">${filas}</table>
    <div style="padding:8px 10px 0;font-size:11.5px;color:${C.slate}">${pie ? pie + ' · ' : ''}<a href="${enlace}" style="color:${C.navy};font-weight:700">abrir Facturas por OC →</a></div></div>`
}
const esc = (t: string | null) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function envolver(titulo: string, meta: string, contenido: string): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"></head>\n<body style="margin:0;padding:0;background:#EFEFF1;font-family:${FONT};">\n<table width="100%" cellpadding="0" cellspacing="0" style="background:#EFEFF1;padding:28px 14px;"><tr><td align="center">\n<table width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;background:#EFEFF1;">\n<tr><td style="background:linear-gradient(135deg,#1a1a2e 0%,#16213e 100%);padding:20px 26px 16px;border-radius:10px 10px 0 0">\n  <div style="color:rgba(255,255,255,.5);font-size:10px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;">Outlet de Puertas SpA — Vigía OC</div>\n  <div style="color:#ffffff;font-family:Georgia,'Times New Roman',serif;font-size:22px;margin-top:6px;">${titulo}</div>\n  <div style="color:rgba(255,255,255,.55);font-size:11px;margin-top:7px;">${meta}</div>\n</td></tr>\n<tr><td style="padding:16px 0 0">${contenido}</td></tr>\n<tr><td style="background:#16213E;border-radius:0 0 10px 10px;padding:12px 22px">\n  <div style="color:#8FA0C4;font-size:10.5px;line-height:1.6">Vigía OC · P4: un correo al día por persona · P0: si mañana no hay pendientes, no habrá correo ·\n  <a href="${APP_URL}" style="color:#D7DCE8;font-weight:700;text-decoration:none">Abrir ERP</a> · uso interno</div>\n</td></tr></table></td></tr></table></body></html>`
}

async function enviar(to: string[], subject: string, htmlBody: string, dryRun: boolean) {
  if (dryRun) return { dry: true, to }
  if (!BREVO_API_KEY) throw new Error('Falta BREVO_API_KEY')
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'Accept':'application/json', 'Content-Type':'application/json', 'api-key': BREVO_API_KEY },
    body: JSON.stringify({ sender: { name: EMAIL_REMITENTE_NOMBRE, email: EMAIL_REMITENTE }, to: to.map(email => ({ email })), subject, htmlContent: htmlBody }),
  })
  const out = await r.json()
  if (!r.ok) throw new Error('Brevo: ' + JSON.stringify(out))
  return out
}

async function llaveOk(req: Request): Promise<boolean> {
  const llave = req.headers.get('x-cron-key')
  if (!llave) return false
  const { data } = await sb.rpc('fn_cron_key_ok', { p_key: llave })
  return data === true
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Solo POST' }, 405)
  try {
    const body = await req.json().catch(() => ({}))
    const dryRun = body.dry_run === true
    const pideTo = Array.isArray(body.to) && body.to.length > 0
    if (pideTo && !(await llaveOk(req))) return json({ error: 'Cambiar el destinatario exige la llave' }, 401)
    const to: string[] = pideTo ? body.to : PILOTO_TO
    const hoy = hoyChile()

    const { data: pend, error } = await sb.from('v_oc_pendientes_compuerta')
      .select('*').order('severidad').order('dias', { ascending: false }).limit(20000)
    if (error) throw new Error('vista: ' + error.message)
    const todos = (pend || []) as Pend[]

    // Lo del agente de facturas es un agregado: si falla, el resumen sale igual
    let av: Aviso[] = [], confirmar = 0, solas = 0
    const pagadas = new Set<string>() // OC que el banco ya pagó completas: sus cuotas «pendientes» no son deuda
    try {
      const [a, c, s, o] = await Promise.all([
        sb.from('v_cmp_fact_aviso').select('tipo,severidad,area,oc_id,folio,proveedor,titulo,detalle,accion,monto,base').eq('gestionado', false).in('severidad', ['alta', 'media']).order('severidad').order('monto', { ascending: false }).limit(200),
        sb.from('cmp_fact_sugerencia').select('id', { count: 'exact', head: true }).eq('estado', 'pendiente'),
        sb.from('cmp_fact_sugerencia').select('id', { count: 'exact', head: true }).eq('estado', 'automatica').gte('resuelta_at', new Date(Date.now() - 24 * 3600e3).toISOString()),
        sb.from('v_cmp_fact_oc').select('oc_id').eq('pagada', true).limit(5000),
      ])
      if (a.error || o.error) throw new Error((a.error || o.error)!.message)
      av = (a.data || []) as Aviso[]; confirmar = c.count || 0; solas = s.count || 0
      for (const x of o.data || []) pagadas.add(x.oc_id)
    } catch (e) { console.error('[oc-vigia-diaria] facturas:', (e as Error).message) }

    const yaPagadas = todos.filter(p => p.tipo_evento === 'pago_hito' && !!p.oc_id && pagadas.has(p.oc_id))
    const montoYa = yaPagadas.reduce((s, p) => s + (p.monto || 0), 0)
    const P = todos.filter(p => !yaPagadas.includes(p))

    // P0: sin pendientes → sin correo
    if (!P.length && !av.length && !confirmar) {
      if (!dryRun) await sb.from('oc_alertas_log').insert({ tipo_evento:'digest_diario', destinatario: to.join(','), severidad:'ok', payload:{ pendientes:0 } })
      return json({ ok: true, fecha: hoy, pendientes: 0, enviado: false, motivo: 'P0 — sin pendientes' })
    }

    const g = (t: string) => P.filter(p => p.tipo_evento === t)
    const venc = P.filter(p => p.severidad === 'vencido')
    const pagos = g('pago_hito'), etas = g('eta_vencida'), aprob = g('aprobacion_detenida')
    const cierre = g('por_cerrar'), docs = g('doc_sin_validar'), estados = g('estado_detenido')
    const montoPagosVenc = pagos.filter(p=>p.severidad==='vencido').reduce((s,p)=>s+(p.monto||0),0)

    const resumen = `<div style="background:#fff;border-left:4px solid ${C.navy};padding:12px 16px;margin:0 0 14px">\n      <div style="font-size:13px;color:${C.ink};line-height:1.6"><b>${P.length} pendientes</b> en el flujo de compras · <b style=\"color:${C.rojo}\">${venc.length} vencidos</b> ·\n      hitos de pago vencidos por <b>${fmt(montoPagosVenc)}</b> · ${cierre.length} OC esperando cierre · ${docs.length} documentos sin validar${av.length ? ` · <b>${av.length} avisos de facturas</b>` : ''}</div>${yaPagadas.length ? `<div style="font-size:12px;color:${C.slate};margin-top:4px">No se cuentan ${yaPagadas.length} cuotas por ${fmt(montoYa)}: el banco ya las pagó y falta marcarlas en la OC.</div>` : ''}</div>`

    const contenido = resumen
      + seccionFacturas(av, confirmar, solas)
      + seccion('Dinero — hitos de pago sin registro', C.rojo, pagos, 8)
      + seccion('Aprobaciones detenidas', C.rojo, aprob, 5)
      + seccion('ETA vencida sin actualizar', C.ambar, etas, 8)
      + seccion('Estados sin avance (importación)', C.ambar, estados, 5)
      + seccion('Recibidas esperando cierre (P6)', C.ambar, cierre, 10)
      + seccion('Documentos obligatorios sin validar', C.slate, docs, 8)

    const subject = `[Vigía OC] ${venc.length} vencidos · ${P.length - venc.length} por vencer · pagos ${fmt(montoPagosVenc)}`
    const html = envolver('Digest diario — flujo de compras',
      `${fFecha(hoy)} · 08:30 · PILOTO Etapa 1 (solo Gerencia General) · fuente: v_oc_pendientes_compuerta`, contenido)

    const r = await enviar(to, subject, html, dryRun)
    if (!dryRun) await sb.from('oc_alertas_log').insert({ tipo_evento:'digest_diario', destinatario: to.join(','), severidad: venc.length ? 'vencido' : 'por_vencer',
      payload: { pendientes: P.length, vencidos: venc.length, pagos: pagos.length, monto_pagos_vencidos: montoPagosVenc, cierre: cierre.length, docs: docs.length, etas: etas.length, facturas: av.length, por_confirmar: confirmar, cuotas_ya_pagadas: yaPagadas.length, monto_ya_pagado: montoYa } })

    return json({ ok: true, fecha: hoy, dry_run: dryRun, to, pendientes: P.length, vencidos: venc.length,
      por_tipo: { pagos: pagos.length, docs: docs.length, etas: etas.length, cierre: cierre.length, aprobaciones: aprob.length, estados: estados.length, facturas: av.length, por_confirmar: confirmar, cuotas_ya_pagadas: yaPagadas.length, monto_ya_pagado: montoYa },
      subject, ...(dryRun ? { html_kb: Math.round(html.length/1024), ...(body.html === true && await llaveOk(req) ? { html } : {}) } : { brevo: r }) })
  } catch (e) { return json({ error: (e as Error).message }, 500) }
})
