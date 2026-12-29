// ═══════════════════════════════════════════════════════════════════
// invAvisos.js — Avisos por correo de inventario (C4, F8 y F9)
// Outlet de Puertas · Módulo Logística
// Usa la función send-notification-email, la misma de Postventa. Los correos se
// configuran en Configuración → Reglas de inventario; sin correos no se envía
// nada y el aviso queda solo dentro del ERP. Nunca frena la acción que avisa.
// ═══════════════════════════════════════════════════════════════════
import { supabase } from '../supabase'

export async function avisar({ correos = [], titulo, lineas = [], inv = null }) {
  const to = [...new Set((correos || []).map(c => String(c || '').trim().toLowerCase()).filter(c => c.includes('@')))]
  if (!to.length) return { ok: false, error: 'Sin correos configurados' }
  try {
    const { data, error } = await supabase.functions.invoke('send-notification-email', {
      body: { to, titulo, mensaje: lineas.filter(x => x !== null && x !== undefined && x !== false).join('\n'), cta: 'Abrir inventarios', ctaUrl: `${window.location.origin}/#go/logistica/inv`, modulo: 'Logística', ref: inv?.id },
    })
    return error ? { ok: false, error: error.message } : { ok: !!data?.ok, error: data?.error }
  } catch (e) { return { ok: false, error: e.message } }
}
