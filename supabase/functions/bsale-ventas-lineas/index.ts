// ══════════════════════════════════════════════════════════════════
// Edge Function: bsale-ventas-lineas · v2 (10-dic-2026)
// Outlet de Puertas SpA — detalle por línea de las ventas BSALE → inv_ventas_linea
//
// Para qué: Rentabilidad › composición del margen. Cada línea de boleta,
// factura y nota de crédito queda con su folio, sala, vendedor, precio de
// lista, descuento, neto y total, igual que en BSALE. No toca
// inv_ventas_dia (eso sigue en bsale-inv-ventas): usa el mismo resolutor
// de SKU y la misma fecha para que ambas tablas cuadren.
//
// Parámetros (POST JSON):
//   { dias: 5 }                     → ventana móvil (cron diario)
//   { fecha_desde, fecha_hasta }    → rango exacto (carga histórica por tramos)
//   { periodo: "2026-08" }          → un mes
//   { precios: true }               → además refresca las listas de precio usadas
// Las líneas del rango que ya no vienen de BSALE (documento anulado) se borran.
// v2: las ventas escritas como texto libre (producto genérico sin nombre) guardan
// la descripción que escribió el vendedor como nombre.
// ══════════════════════════════════════════════════════════════════

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const TIPOS: Record<number, string> = { 33: "Factura", 34: "Factura exenta", 39: "Boleta", 41: "Boleta exenta", 61: "Nota de crédito" };
const CODIGOS = [33, 34, 39, 41, 61];
const TIPO_NC = 61;

const sleep   = (ms: number) => new Promise((r) => setTimeout(r, ms));
const normSku = (s: unknown) => String(s ?? "").trim().toUpperCase();
const diaDe   = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);
const nombre  = (p: any) => (p ? [p.firstName || "", p.lastName || ""].filter(Boolean).join(" ").trim() : "");

async function bsale(endpoint: string, token: string, params: Record<string, unknown> = {}) {
  const url = new URL(`https://api.bsale.cl/v1/${endpoint}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url.toString(), { headers: { access_token: token } });
    if (r.ok) return await r.json();
    if (r.status === 429 || r.status >= 500) { await sleep(1200 * (i + 1)); continue; }
    throw new Error(`BSALE ${endpoint} → HTTP ${r.status}`);
  }
  throw new Error(`BSALE ${endpoint} → rate limit persistente`);
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  const { data: cfg } = await supabase.from("config_sistema").select("valor").eq("clave", "bsale_token").maybeSingle();
  const token = cfg?.valor;
  if (!token) return json({ error: "Token BSALE no configurado" }, 400);

  let p: any = {};
  try { p = await req.json(); } catch { p = Object.fromEntries(new URL(req.url).searchParams); }

  // ── Ventana de fechas (misma lógica que bsale-inv-ventas) ───────
  let desde: string, hasta: string;
  if (p.periodo) {
    const [y, m] = String(p.periodo).split("-").map(Number);
    desde = `${p.periodo}-01`;
    hasta = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  } else if (p.fecha_desde) {
    desde = p.fecha_desde;
    hasta = p.fecha_hasta || p.fecha_desde;
  } else {
    const dias = Number(p.dias) || 5;
    const hoy = new Date();
    hasta = hoy.toISOString().slice(0, 10);
    desde = new Date(hoy.getTime() - dias * 86400000).toISOString().slice(0, 10);
  }
  const rangeFrom = Math.floor(new Date(desde + "T00:00:00Z").getTime() / 1000);
  const rangeTo   = Math.floor(new Date(hasta + "T23:59:59Z").getTime() / 1000);
  const inicio = new Date().toISOString();

  const { data: logRow } = await supabase.from("inv_sync_log").insert({
    tipo: "ventas_lineas", periodo_desde: desde, periodo_hasta: hasta, estado: "running", disparado_por: p.user_id || "cron",
  }).select("id").single();
  const logId = logRow?.id;
  const t0 = Date.now();
  const stats = { docs: 0, lineas: 0, sin_sku: 0, borradas: 0, nombres: 0, precios: 0 };

  try {
    const { data: mapRows } = await supabase.from("inv_offices_map").select("office_id, sucursal_id");
    const OFF: Record<number, string | null> = {};
    for (const m of (mapRows || [])) OFF[m.office_id] = m.sucursal_id;

    const { data: metaRows } = await supabase.from("inv_sku_meta").select("sku, variant_id").not("variant_id", "is", null).limit(50000);
    const skuPorVariant: Record<number, string> = {};
    for (const m of (metaRows || [])) skuPorVariant[m.variant_id] = m.sku;
    const resolverSku = (v: any) => {
      if (!v) return "";
      if (v.id && skuPorVariant[v.id]) return skuPorVariant[v.id];
      return normSku(v.code) || normSku(v.barCode) || (v.id ? `V${v.id}` : "");
    };

    // documents.json trae 25 líneas por documento: completar las que faltan
    const detallesDe = async (doc: any) => {
      const d = doc.details || {};
      const items = [...(d.items || [])];
      const count = Number(d.count) || items.length;
      let off = items.length;
      while (off < count) {
        const extra = await bsale(`documents/${doc.id}/details.json`, token, { limit: 50, offset: off });
        const nuevos = extra.items || [];
        if (!nuevos.length) break;
        items.push(...nuevos);
        off += nuevos.length;
        await sleep(120);
      }
      return items;
    };

    const filas: any[] = [];
    const nombres: Record<string, any> = {};
    const listas = new Set<number>();
    const codigos = p.codesii ? [Number(p.codesii)] : CODIGOS;

    for (const codeSii of codigos) {
      const esNC = codeSii === TIPO_NC;
      let offset = 0;
      while (true) {
        const d = await bsale("documents.json", token, {
          codesii: codeSii, emissiondaterange: `[${rangeFrom},${rangeTo}]`, expand: "[details,sellers]", limit: 50, offset,
        });
        const docs = d.items || [];
        for (const doc of docs) {
          if (doc.state === 1) continue;                         // anulado
          const fecha = diaDe(Number(doc.emissionDate));
          if (fecha < desde || fecha > hasta) continue;
          stats.docs++;
          const offId = Number(doc.office?.id) || 0;
          const sels = Array.isArray(doc.sellers?.items) ? doc.sellers.items : (Array.isArray(doc.sellers) ? doc.sellers : []);
          const sel = sels[0] || null;
          const listaId = Number(doc.priceList?.id) || null;
          if (listaId && !esNC) listas.add(listaId);
          for (const det of await detallesDe(doc)) {
            const sku = resolverSku(det.variant);
            if (!sku || !det.id) { stats.sin_sku++; continue; }
            const q = Math.abs(Number(det.quantity) || 0);
            const total = Math.abs(Number(det.totalAmount) || 0);
            const prod = String(det.product?.name || "").trim() || null;
            const vari = String(det.variant?.description || "").trim() || null;
            const desc = Math.abs(Number(det.totalDiscount) || 0);
            filas.push({
              detalle_id: det.id, documento_id: doc.id, codesii: codeSii, tipo: esNC ? "nc" : "venta", doc_tipo: TIPOS[codeSii],
              folio: doc.number ?? null, fecha, office_id: offId, sucursal_id: OFF[offId] ?? null,
              sku, variant_id: det.variant?.id ?? null,
              producto_bsale: prod, variante_bsale: vari,
              qty: q, precio_lista_unit: q > 0 ? Math.round((total + desc) / q) : null,
              descuento_total: desc, descuento_neto: Math.abs(Number(det.netDiscount) || 0),
              neto: Math.abs(Number(det.netAmount) || 0), total,
              price_list_id: listaId, vendedor_id: sel?.id ?? null, vendedor: nombre(sel) || null,
              emisor_id: Number(doc.user?.id) || null, cliente_id: Number(doc.client?.id) || null,
              nota: det.note || null, sincronizado_at: inicio,
            });
            if (prod || vari) {
              nombres[sku] = { sku, producto: prod, variante: vari, variant_id: det.variant?.id ?? null, actualizado_at: inicio };
            }
          }
        }
        offset += 50;
        if (docs.length < 50) break;
        await sleep(150);
      }
    }

    stats.lineas = filas.length;
    for (let i = 0; i < filas.length; i += 500) {
      const { error } = await supabase.from("inv_ventas_linea").upsert(filas.slice(i, i + 500), { onConflict: "detalle_id" });
      if (error) throw new Error(`upsert inv_ventas_linea: ${error.message}`);
    }
    // Lo que no volvió a venir en el rango (documento anulado o línea eliminada) se borra
    const { count: borradas, error: errDel } = await supabase.from("inv_ventas_linea")
      .delete({ count: "exact" }).gte("fecha", desde).lte("fecha", hasta).in("codesii", codigos).lt("sincronizado_at", inicio);
    if (errDel) throw new Error(`limpieza inv_ventas_linea: ${errDel.message}`);
    stats.borradas = borradas || 0;

    const lista = Object.values(nombres);
    stats.nombres = lista.length;
    for (let i = 0; i < lista.length; i += 500) {
      const { error } = await supabase.from("bsale_sku_nombre").upsert(lista.slice(i, i + 500), { onConflict: "sku" });
      if (error) throw new Error(`upsert bsale_sku_nombre: ${error.message}`);
    }

    // Precio de lista vigente en BSALE para las listas usadas (sólo cuando se pide)
    if (p.precios) {
      for (const listaId of listas) {
        let off = 0;
        while (true) {
          const d = await bsale(`price_lists/${listaId}/details.json`, token, { limit: 50, offset: off });
          const items = d.items || [];
          const rows = items.filter((it: any) => it.variant?.id).map((it: any) => ({
            price_list_id: listaId, variant_id: Number(it.variant.id),
            valor_neto: Number(it.variantValue) || 0, valor_bruto: Number(it.variantValueWithTaxes) || 0, actualizado_at: inicio,
          }));
          if (rows.length) {
            const { error } = await supabase.from("bsale_precio_lista").upsert(rows, { onConflict: "price_list_id,variant_id" });
            if (error) throw new Error(`upsert bsale_precio_lista: ${error.message}`);
            stats.precios += rows.length;
          }
          off += 50;
          if (items.length < 50) break;
          await sleep(120);
        }
      }
    }

    await supabase.from("inv_sync_log").update({
      finished_at: new Date().toISOString(), estado: "ok", duracion_seg: (Date.now() - t0) / 1000,
      docs_procesados: stats.docs, filas_ventas: stats.lineas,
    }).eq("id", logId);
    return json({ ok: true, desde, hasta, ...stats, duracion_seg: (Date.now() - t0) / 1000 });

  } catch (err) {
    await supabase.from("inv_sync_log").update({
      finished_at: new Date().toISOString(), estado: "error", error_msg: String((err as Error).message || err).slice(0, 500),
      duracion_seg: (Date.now() - t0) / 1000, docs_procesados: stats.docs, filas_ventas: stats.lineas,
    }).eq("id", logId);
    return json({ ok: false, error: String((err as Error).message || err), ...stats }, 500);
  }
});
