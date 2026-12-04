// ════════════════════════════════════════════════════════════════════════════
// EDGE FUNCTION: com-descuentos · v1 (04-dic-2026)
// Outlet de Puertas · Comercial · módulo de descuentos
// ════════════════════════════════════════════════════════════════════════════
// Acción "cot_detalle" { doc_id }: líneas de una cotización Bsale para armar
// la solicitud de descuento. Solo lectura.
//
// Por qué no sirve el precio que muestra Bsale: en el detalle, totalUnitValue
// y totalAmount vienen CON el descuento de la línea ya aplicado; el descuento
// va aparte en totalDiscount y discountPercentage. Verificado en producción:
// cotización #9291 → 134 cajas SPC, totalUnitValue $25.751, 8% de descuento,
// totalDiscount $300.052 → lista = (3.450.607 + 300.052) / 134 = $27.990.
// Por eso el precio de lista con IVA de cada línea = totalAmount + totalDiscount.
//
// El detalle de Bsale ya trae product.name y variant.code: una sola llamada
// por cada 50 líneas, sin consultas extra por variante (evita el 429).
//
// Seguridad: exige sesión de usuario del ERP (no basta la anon key pública) y
// solo lee documentos que ya están en com_cotizaciones.
// Token Bsale: config_sistema.bsale_token (igual que bsale-proxy).
// DEPLOY: verify_jwt = true.
// ════════════════════════════════════════════════════════════════════════════
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BSALE = "https://api.bsale.io/v1";
const URL_SB = Deno.env.get("SUPABASE_URL") ?? "";
const SRV = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

let _token: string | null = null;
async function tokenBsale(): Promise<string> {
  if (_token) return _token;
  const sb = createClient(URL_SB, SRV);
  const { data } = await sb.from("config_sistema").select("valor").eq("clave", "bsale_token").maybeSingle();
  _token = (data && (data as { valor?: string }).valor) || null;
  if (!_token) throw new Error("Token Bsale no configurado");
  return _token;
}

// Reintenta ante 429 / 5xx: Bsale limita fuerte las ráfagas
async function bsaleGet(path: string): Promise<any> {
  const esperas = [0, 900, 2200];
  let ultimo = "";
  for (const ms of esperas) {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    try {
      const r = await fetch(BSALE + path, { headers: { access_token: await tokenBsale() } });
      if (r.ok) return await r.json();
      ultimo = `Bsale respondió ${r.status}`;
      if (r.status === 401 || r.status === 403) _token = null; // el token pudo rotar: se relee en la próxima llamada
      if (r.status !== 429 && r.status < 500) break;
    } catch (e) {
      ultimo = `Sin conexión con Bsale: ${String(e).slice(0, 120)}`;
    }
  }
  throw new Error(ultimo || "Bsale no respondió");
}

async function esUsuarioDelErp(req: Request): Promise<boolean> {
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return false;
  const sb = createClient(URL_SB, ANON || SRV);
  const { data, error } = await sb.auth.getUser(jwt);
  return !error && !!data?.user;
}

// Una línea del detalle de Bsale → línea para la solicitud
export function mapearLinea(it: any) {
  const cantidad = Number(it?.quantity || 0);
  const total = Math.round(Number(it?.totalAmount || 0));
  const descuento = Math.round(Number(it?.totalDiscount || 0));
  const totalLista = total + descuento;
  return {
    detalle_id: it?.id ?? null,
    variant_id: it?.variant?.id ?? null,
    sku: it?.variant?.code || "",
    producto: it?.product?.name || it?.variant?.description || "Producto",
    variante: it?.variant?.description || "",
    cantidad,
    precio_lista_unit: cantidad > 0 ? Math.round(totalLista / cantidad) : Math.round(Number(it?.totalUnitValue || 0)),
    precio_unit: Math.round(Number(it?.totalUnitValue || 0)),
    descuento_pct: Number(it?.discountPercentage || 0),
    descuento_total: descuento,
    total_lista: totalLista,
    total,
    nota: it?.note || "",
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Método no permitido" }, 405);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "JSON inválido" }, 400);
  }

  try {
    if (!(await esUsuarioDelErp(req))) return json({ ok: false, error: "Sesión no válida: vuelve a ingresar al ERP." }, 401);

    if (body?.accion === "cot_detalle") {
      const id = String(body.doc_id ?? "").replace(/\D/g, "");
      if (!id) return json({ ok: false, error: "Falta el documento" }, 400);
      // Solo cotizaciones que el ERP ya conoce: esta función no es una puerta a cualquier documento de Bsale
      const sb = createClient(URL_SB, SRV);
      const { data: cot } = await sb.from("com_cotizaciones").select("id").eq("id", id).maybeSingle();
      if (!cot) return json({ ok: false, error: "La cotización no está en el ERP: sincroniza las cotizaciones." }, 404);
      const items: any[] = [];
      for (let offset = 0; offset < 500; offset += 50) {
        const d = await bsaleGet(`/documents/${id}/details.json?limit=50&offset=${offset}`);
        const pagina = d?.items || [];
        items.push(...pagina);
        if (pagina.length < 50) break;
      }
      return json({ ok: true, doc_id: id, lineas: items.map(mapearLinea) });
    }

    return json({ ok: false, error: `Acción no reconocida: ${body?.accion ?? "—"}` }, 400);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  }
});
