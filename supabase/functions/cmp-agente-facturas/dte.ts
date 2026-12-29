// Lectura de una factura electrónica (XML del SII): encabezado, referencias y líneas.
// Sin dependencias: el DTE es plano y siempre usa los mismos nombres de campo.

export type Referencia = { n: number; tipo: string; folio: string; fecha: string | null; razon: string | null };
export type Linea = {
  n: number; codigo: string | null; nombre: string; descripcion: string | null;
  cantidad: number | null; unidad: string | null; precio: number | null; monto: number;
};
export type Dte = {
  tipo: string; folio: string; rut: string; fecha: string | null; vence: string | null;
  forma_pago: number | null; glosa_pago: string | null; neto: number; total: number;
  refs: Referencia[]; lineas: Linea[];
};

// Los DTE vienen casi siempre en ISO-8859-1: leídos como UTF-8 pierden tildes y eñes.
export function decodificar(bytes: Uint8Array): string {
  const cabecera = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const enc = (cabecera.match(/encoding=["']([^"']+)["']/i)?.[1] || "ISO-8859-1").toLowerCase();
  return new TextDecoder(enc === "utf-8" || enc === "utf8" ? "utf-8" : "windows-1252").decode(bytes);
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const texto = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (t, e: string) =>
      e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()] ?? t)
    .replace(/\s+/g, " ").trim();

const bloques = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
const campo = (xml: string, tag: string) => { const b = bloques(xml, tag)[0]; return b == null ? null : texto(b) || null; };
const num = (s: string | null) => { const v = s == null ? NaN : Number(s); return Number.isFinite(v) ? v : null; };
const fecha = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

export function leerDte(xml: string): Dte {
  // El timbre (TED) y la firma repiten etiquetas y no aportan
  const limpio = xml.replace(/<TED[\s\S]*?<\/TED>/g, "").replace(/<Signature[\s\S]*?<\/Signature>/g, "");
  const doc = bloques(limpio, "Documento")[0] ?? bloques(limpio, "Liquidacion")[0] ?? bloques(limpio, "Exportaciones")[0];
  if (!doc) throw new Error("El XML no trae un documento tributario");
  const enc = bloques(doc, "Encabezado")[0] ?? "", id = bloques(enc, "IdDoc")[0] ?? "", tot = bloques(enc, "Totales")[0] ?? "";
  const folio = campo(id, "Folio"), tipo = campo(id, "TipoDTE"), rut = campo(bloques(enc, "Emisor")[0] ?? "", "RUTEmisor");
  if (!folio || !tipo || !rut) throw new Error("El XML viene sin folio, tipo o RUT");
  const pagos = bloques(id, "MntPagos").map((b) => fecha(campo(b, "FchPago"))).filter(Boolean) as string[];
  return {
    tipo, folio, rut, fecha: fecha(campo(id, "FchEmis")),
    vence: fecha(campo(id, "FchVenc")) ?? (pagos.length ? pagos.sort()[pagos.length - 1] : null),
    forma_pago: num(campo(id, "FmaPago")), glosa_pago: campo(id, "TermPagoGlosa"),
    neto: (num(campo(tot, "MntNeto")) ?? 0) + (num(campo(tot, "MntExe")) ?? 0), total: num(campo(tot, "MntTotal")) ?? 0,
    refs: bloques(doc, "Referencia").map((b, i) => ({
      n: num(campo(b, "NroLinRef")) ?? i + 1, tipo: campo(b, "TpoDocRef") ?? "", folio: campo(b, "FolioRef") ?? "",
      fecha: fecha(campo(b, "FchRef")), razon: campo(b, "RazonRef"),
    })).filter((r) => r.tipo && r.folio),
    lineas: bloques(doc, "Detalle").map((b, i) => {
      const nombre = campo(b, "NmbItem") ?? "", desc = campo(b, "DscItem");
      return {
        n: num(campo(b, "NroLinDet")) ?? i + 1, codigo: campo(bloques(b, "CdgItem")[0] ?? "", "VlrCodigo"), nombre,
        descripcion: desc && desc !== "0" && desc !== nombre ? desc : null,
        cantidad: num(campo(b, "QtyItem")), unidad: campo(b, "UnmdItem"), precio: num(campo(b, "PrcItem")), monto: num(campo(b, "MontoItem")) ?? 0,
      };
    }),
  };
}
