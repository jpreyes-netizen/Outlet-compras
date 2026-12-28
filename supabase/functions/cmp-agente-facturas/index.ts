// ════════════════════════════════════════════════════════════════════════════
// EDGE FUNCTION: cmp-agente-facturas · v1 (28-dic-2026)
// Outlet de Puertas · Compras · Facturas por OC
// ════════════════════════════════════════════════════════════════════════════
// Santa Rosa, MDB y otros despachan una OC en varios envíos, cada uno con su
// guía y su factura. El libro de compras solo trae folio y monto; lo demás está
// en el XML de la factura: la OC, la nota de pedido y la guía que cita, los
// productos y los precios. Este agente:
//   1. lee el XML de cada factura nueva de proveedores con OC,
//   2. busca en BSALE la recepción de stock de su guía,
//   3. le pide a la base que proponga la OC y, si está encendido, la asocie, y
//      que busque en el banco los pagos que ya cubren una factura impaga.
// Las reglas están en SQL (fn_cmp_fact_candidatas): aquí no se decide nada.
//
// POST { limite?: 1-80, origen?: 'cron' | 'manual' }. Corre a diario después de
// bsale-sync-compras-diario. Si quedan documentos, devuelve quedan > 0.
//
// BSALE responde 502 con muchas consultas a la vez (49 de 125 en la prueba del
// 28-12): se va de a pocas y se reintenta.
//
// Seguridad: x-cron-key (fn_cron_key_ok) o sesión de un perfil que pueda
// asociar facturas. Token BSALE: config_sistema.bsale_token.
// DEPLOY: verify_jwt = false (la función valida por su cuenta).
// ════════════════════════════════════════════════════════════════════════════
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { decodificar, leerDte } from "./dte.ts";

const BSALE = Deno.env.get("BSALE_URL") ?? "https://api.bsale.cl/v1";
const URL_SB = Deno.env.get("SUPABASE_URL") ?? "";
const SRV = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const TOPE_MS = 100_000; // la función vive 150 s; se corta antes para alcanzar a cerrar
const A_LA_VEZ = 5;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sb = createClient(URL_SB, SRV, { auth: { persistSession: false, autoRefreshToken: false } });

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

// Reintenta ante 429, 5xx y cortes de red
async function pedir(url: string, headers: Record<string, string> = {}): Promise<Response> {
  let ultimo = "";
  for (const espera of [0, 1500, 4000]) {
    if (espera) await pausa(espera + Math.random() * 500);
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
      if (r.ok) return r;
      ultimo = `respondió ${r.status}`;
      await r.body?.cancel();
      if (r.status !== 429 && r.status < 500) break;
    } catch (e) {
      ultimo = (e as Error).name === "TimeoutError" ? "no respondió a tiempo" : "no se pudo conectar";
    }
  }
  throw new Error(`BSALE ${ultimo}`);
}

// Procesa de a pocos y deja de tomar trabajo cuando se acaba el tiempo
async function enTandas<T>(lista: T[], fin: number, hacer: (x: T) => Promise<void>) {
  const cola = [...lista];
  await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
    while (cola.length && Date.now() < fin) await hacer(cola.shift() as T);
  }));
  return cola.length;
}

// El libro guarda el enlace del documento (…/get_dte/123?sign=…); con .xml entrega el DTE
const enlaceXml = (u: string) => u.replace(/^http:\/\/dte\.bsale\.cl/, "https://dte.bsale.cl").replace(/(\/get_dte\/\d+)(\.\w+)?\?/, "$1.xml?");

const dia = (v: unknown) => (typeof v === "number" && v > 0 ? new Date(v * 1000).toISOString().slice(0, 10) : null);
const dias = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86_400_000;

type Detalle = { variant?: { id?: string | number }; quantity?: number; cost?: number };
type Recepcion = { id: number; admissionDate?: number; documentNumber?: string; note?: string; office?: { name?: string }; details?: { count?: number; items?: Detalle[] } };

// Los números de guía se repiten entre proveedores y años: solo interesan las recepciones cercanas a la factura
async function recepcionesDe(doc: string, fecha: string, token: string) {
  const h = { access_token: token };
  const r = await (await pedir(`${BSALE}/stocks/receptions.json?documentnumber=${encodeURIComponent(doc)}&expand=[office,details]&limit=25`, h)).json();
  const salida = [];
  for (const x of (r.items ?? []) as Recepcion[]) {
    const f = dia(x.admissionDate);
    if (!f || dias(f, fecha) < -60 || dias(f, fecha) > 120) continue;
    const det = [...(x.details?.items ?? [])];
    while (det.length < Number(x.details?.count ?? 0)) { // más de 25 productos: vienen paginados
      const p = await (await pedir(`${BSALE}/stocks/receptions/${x.id}/details.json?limit=50&offset=${det.length}`, h)).json();
      if (!p.items?.length) break;
      det.push(...p.items);
    }
    salida.push({
      id: x.id, doc: String(x.documentNumber ?? doc), fecha: f, nota: x.note ?? "", sucursal: x.office?.name ?? "",
      detalle: det.map((d) => ({ variante: Number(d.variant?.id) || null, uds: Number(d.quantity) || 0, costo: Number(d.cost) || 0 })),
    });
  }
  return salida;
}

async function autorizado(req: Request): Promise<{ ok: boolean; motivo?: string }> {
  const llave = req.headers.get("x-cron-key");
  if (llave) return (await rpc<boolean>("fn_cron_key_ok", { p_key: llave })) ? { ok: true } : { ok: false, motivo: "Llave inválida" };
  const auth = req.headers.get("Authorization") ?? "";
  const jwt = auth.replace(/^Bearer\s+/i, "");
  if (!jwt) return { ok: false, motivo: "Inicia sesión" };
  const { data, error } = await createClient(URL_SB, ANON, { auth: { persistSession: false } }).auth.getUser(jwt);
  if (error || !data.user) return { ok: false, motivo: "Inicia sesión" };
  const { data: u } = await sb.from("usuarios").select("rol, activo").eq("auth_uid", data.user.id).limit(1);
  const puede = u?.[0] && u[0].activo !== false && ["admin", "dir_general", "dir_negocios", "analista", "jefe_admin_finanzas", "contabilidad"].includes(u[0].rol);
  return puede ? { ok: true } : { ok: false, motivo: "Tu perfil no puede leer facturas" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Solo POST" }, 405);
  const inicio = Date.now();
  let corrida: number | null = null;
  let leidas = 0, sinLeer = 0;
  try {
    const permiso = await autorizado(req);
    if (!permiso.ok) return json({ ok: false, error: permiso.motivo }, 401);
    const cuerpo = await req.json().catch(() => ({}));
    const limite = Math.min(Math.max(Number(cuerpo.limite) || 60, 1), 80);

    // Una lectura a la vez
    const { data: abiertas } = await sb.from("cmp_fact_corrida").select("id").is("fin", null).gte("inicio", new Date(Date.now() - 160_000).toISOString()).limit(1);
    if (abiertas?.length) return json({ ok: false, error: "Ya hay una lectura en curso. Espera un par de minutos." }, 409);
    const { data: nueva, error: eNueva } = await sb.from("cmp_fact_corrida").insert({ origen: cuerpo.origen === "cron" ? "cron" : "manual" }).select("id").single();
    if (eNueva) throw new Error(eNueva.message);
    corrida = nueva.id;

    // 1. Leer facturas
    const porLeer = await rpc<{ libro_id: string; folio: string; url: string }[]>("fn_cmp_fact_por_leer", { p_limite: limite });
    await enTandas(porLeer, inicio + TOPE_MS * 0.6, async (d) => {
      try {
        const r = await pedir(enlaceXml(d.url));
        const dte = leerDte(decodificar(new Uint8Array(await r.arrayBuffer())));
        await rpc("fn_cmp_dte_guardar", { p_libro: d.libro_id, p_dte: dte });
        leidas++;
      } catch (e) {
        sinLeer++;
        console.error(`[cmp-agente-facturas] folio ${d.folio}: ${(e as Error).message}`);
        await rpc("fn_cmp_dte_error", { p_libro: d.libro_id, p_error: (e as Error).message }).catch(() => {});
      }
    });

    // 2. Asociar lo recién leído y después buscar en BSALE las guías
    await rpc("fn_cmp_fact_parear");
    let verificadas = 0;
    const { data: tk } = await sb.from("config_sistema").select("valor").eq("clave", "bsale_token").maybeSingle();
    if (tk?.valor) {
      const porVer = await rpc<{ libro_id: string; folio: string; fecha: string; docs: string[] }[]>("fn_cmp_fact_por_verificar", { p_limite: limite });
      await enTandas(porVer, inicio + TOPE_MS, async (f) => {
        try {
          const rec = (await Promise.all(f.docs.map((doc) => recepcionesDe(doc, f.fecha, tk.valor)))).flat();
          await rpc("fn_cmp_bsale_guardar", { p_libro: f.libro_id, p_recepciones: rec });
          verificadas++;
        } catch (e) {
          console.error(`[cmp-agente-facturas] recepción de ${f.folio}: ${(e as Error).message}`);
        }
      });
    }

    // 3. Proponer y asociar
    const cierre = await rpc<{ asociadas: number; por_confirmar: number; pagos: number }>("fn_cmp_fact_cerrar", { p_corrida: corrida, p_leidas: leidas, p_sin_leer: sinLeer });
    const quedan = (await rpc<unknown[]>("fn_cmp_fact_por_leer", { p_limite: 500 })).length;
    const sinVerificar = tk?.valor ? (await rpc<unknown[]>("fn_cmp_fact_por_verificar", { p_limite: 500 })).length : 0;
    return json({ ok: true, leidas, sin_leer: sinLeer, verificadas, ...cierre, quedan: quedan + sinVerificar, duracion_s: Math.round((Date.now() - inicio) / 1000) });
  } catch (e) {
    const error = (e as Error).message;
    console.error("[cmp-agente-facturas]", error);
    if (corrida) await sb.from("cmp_fact_corrida").update({ fin: new Date().toISOString(), leidas, sin_leer: sinLeer, error: error.slice(0, 500) }).eq("id", corrida);
    return json({ ok: false, error }, 500);
  }
});
