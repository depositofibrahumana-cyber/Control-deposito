// ============================================================
//  Edge Function: andreani-listado
//  Devuelve la lista de etiquetas Andreani de una fecha dada,
//  leyendo y parseando los PDFs guardados en Google Drive.
//
//  Body (POST): { "date": "29-06" }   // o "2026-06-29"
//               { "date": "29-06", "debug": true }  // agrega el texto crudo del PDF
//  Respuesta:   { "fecha": "29-06", "total": 8,
//                 "rows": [ { "nombre": "...", "destino": "...", "tracking": "...",
//                             "formato": "nuevo" | "viejo" } ] }
//
//  Soporta los dos diseños de etiqueta: el viejo (con "Destinatario:" y
//  "N° de seguimiento:") y el nuevo (julio 2026, sin esas etiquetas).
//
//  Deploy: Supabase Dashboard → Edge Functions → New function → pegar este código.
//  No requiere secrets (la cuenta de servicio va embebida, igual que en el resto del repo).
// ============================================================

import { SignJWT, importPKCS8 } from "npm:jose@5";
import { getDocumentProxy } from "npm:unpdf";

// --- Cuenta de servicio de Google (solo lectura de Drive) ---
const SERVICE_ACCOUNT = {
  client_email: "robot-deposito@deposito-fibra-fitness.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDOk2gftMrsYtBO\n6B2pVIG/kF8Q0WlTMylPkrQ6gFBdgJzK87CIy6O4vuMUsAyd1GsmRDg9YNY3INc8\n+3eUvikPTFGeNthYyIw2DGzEMPHSf6lNPvXd3/FeHv6sUZRoWtocNlC3LtwdgwLP\nWvdYq4LgPryuFehAwxRr6IWF3ysvFQASgLc5vxBY1tDNsxD+7WhHZX++lEYOWmRP\nYYpK8ynSxhSkZphokAXiyVVosPXv5JKzzvDzKlLKGWlxMjKv5LMR3i925eqWPVIv\nM8AO0cne91QU3OjBse4x3wwCLfrJjZX2mw7vOoF3kPh1Ra5f0FrkbXIU5tUKM9E5\n+FRvTQObAgMBAAECggEAWyFlVGNuB9VZvw2gFDTPHmLCxYkUdVtDFLML5ij4Cx+z\nS8cwcFCh090GEXjOwAvXDyUWSGGBbwWCXokzCj/PnkuVT/4y+AvU6v0VOIG9FJcz\n6XtmfLCP6u0yfXNpzJWT1dFST1WRTkWfBjnDl27mSCX1F7lbYcKNrkMAMHwwsU4/\nN+jwWTdlv7of6xHt6XAqk6yOQfH4XoPy8iRcr7g1qV7qiAF3UYnpxfxYgVEkwltV\nUFEUi77shM5DzoZZst1zv+nUyUZqiMfs3L+yrlmVsdObZSP87dy0wqYZl9JWkPc3\n8LmDycfEKnq5XvhsHNCuXn7p1PSFNQqTHoQMvNYf5QKBgQD6rYRBRuPNHN1ID6sU\nhU1lDyjP80bpYJl+OtbqglR/GihRdm4DyNNawHS1M8Z+ybIimbblpsjiCDKlH8bX\nCg191VkYAgUFJ09q1gSIQ3Q4Bu212w2wQLJ8Bj9Yo8Nm7VkPVnqLND59xL3Mv4na\n/KIO0TxzVySX+IetEx1kRzh1ZQKBgQDS9i/j89dzdtdfLVN8Nn0crHUAqu6h9RH0\nRNl52GrWZVMflSCRzJ+VMFirAybTnQrx4M9ae3O1qFOqDX6I/GXFQyEPMbtyhVl7\nQ1gRvcV13lkl8C4UWzWoQE827UXStkB2dR277rMEfSURfn3bJFdt+2xRbByZL/mO\nPhINJuiE/wKBgGZLmMTqoNt7A/H8MtxU6Zhr70OtCysBeKHCcSGRvdmAWyOjKJHy\nyg0mrHmlf0MOG9tyzug4f5F9tu0bYpEuUQMgpRLfAB1yRT5bx82zeSHD8g1cLuHW\nBQAHrKIHch32jXls2OUllLrOJoX/Q8pRffB+AiUvUoeRrAw82KmrRqbhAoGBAI05\nARY4RiKli8fLL/gXAeoQCMNJqjYBOOOss2k910duzRZ3XjY8JRhaJQFWOseueYUy\nWZzYx7zz0g4kunA5hmdnaNojELi5TA2YJ3y47VbaYhNjlXVLGcBoTJ8Yd4V3O/AQ\ntrb4NB7tJ8NuShJJYb3eccSP+xURaJ4wLyVexolBAoGAQEADcuAWd+nIhxKGMaj0\nQjsffwGKyERF8tDnIqxbNxtuk913no8jMjWMrSamZL3GXlNHAx6eT9yj2A7PQaRu\noo8T2/w1/KhqTZ8dRo4jzDQcLqPkYb9Hld2ZlBh5vxuSUmKK+C7t1/Jihj8gB41M\nQO6NxZUtyaLICbydpeQpW0I=\n-----END PRIVATE KEY-----\n",
};

const ANDREANI_FOLDER_ID = "1bajEnmVOb6h4PFcG9eIPnodtNRq2mNeq";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// ── Google token (scope drive.readonly) ──
async function getGoogleToken(): Promise<string> {
  const alg = "RS256";
  const privateKey = await importPKCS8(SERVICE_ACCOUNT.private_key, alg);
  const jwt = await new SignJWT({
    iss: SERVICE_ACCOUNT.client_email,
    scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token",
  })
    .setProtectedHeader({ alg })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("No se pudo obtener token de Google: " + JSON.stringify(data));
  return data.access_token;
}

async function listChildren(token: string, parentId: string) {
  let files: any[] = [];
  let pageToken: string | null = null;
  do {
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("q", `'${parentId}' in parents and trashed=false`);
    url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType)");
    url.searchParams.set("pageSize", "1000");
    url.searchParams.set("orderBy", "name");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (data.error) throw new Error(JSON.stringify(data.error));
    files = files.concat(data.files || []);
    pageToken = data.nextPageToken ?? null;
  } while (pageToken);
  return files;
}

async function downloadFile(token: string, fileId: string): Promise<Uint8Array> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Descarga ${fileId}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

// ── PDF → líneas reconstruidas por coordenada Y ──
async function pdfToLines(buf: Uint8Array): Promise<string[]> {
  const doc = await getDocumentProxy(buf);
  const allLines: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items = content.items
      .filter((i: any) => i.str && i.str.trim() !== "")
      .map((i: any) => ({ str: i.str, x: i.transform[4], y: i.transform[5] }));
    items.sort((a: any, b: any) => (Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x));
    let lastY: number | null = null;
    let line = "";
    for (const it of items) {
      if (lastY === null || Math.abs(it.y - lastY) <= 2) line += (line ? " " : "") + it.str;
      else { allLines.push(line); line = it.str; }
      lastY = it.y;
    }
    if (line) allLines.push(line);
  }
  return allLines.map((l) => l.replace(/\s+/g, " ").trim());
}

const HEADER_TOKENS = ["DOMICILIO", "SUCURSAL", "ESTANDAR", "EXPRESS", "EXPRESO", "PRIORITARIO", "ECONOMICO", "PRIORITY", "NORMAL"];

const SOLO_DIGITOS = /^\d{12,20}$/;
const TOKEN_SERVICIO = /^(\d{1,4}\s+)?(ENCOMIENDA|ECOMMERCE|PAQUETE|SOBRE|CARGA|DOMICILIO|SUCURSAL|ESTANDAR|EST[ÁA]NDAR|EXPRESS|EXPRESO|PRIORITARIO|ECON[ÓO]MICO|NORMAL|PRIORITY|URGENTE)$/i;

// ── Formato VIEJO: trae "Destinatario:" y "N° de seguimiento:" ──
function parseFormatoViejo(lines: string[]) {
  const joined = lines.join("\n");
  const trk = joined.match(/N[°ºo]?\s*de\s*seguimiento:\s*([0-9]{8,})/i);
  const tracking = trk ? trk[1] : "";

  const destIdx = lines.findIndex((l) => /^Destinatario:/i.test(l));
  const trackIdx = lines.findIndex((l) => /seguimiento:/i.test(l));

  let nombre = "";
  if (destIdx >= 0) nombre = lines[destIdx].replace(/^Destinatario:\s*/i, "").trim();

  const addrLines: string[] = [];
  if (destIdx >= 0) {
    const start = trackIdx >= 0 ? trackIdx + 1 : 0;
    for (let i = start; i < destIdx; i++) {
      const l = lines[i].trim();
      if (!l || HEADER_TOKENS.includes(l.toUpperCase())) continue;
      addrLines.push(l);
    }
  }

  const obsIdx = lines.findIndex((l) => /^Observaciones:/i.test(l));
  const extra: string[] = [];
  if (obsIdx >= 0) {
    let obs = lines[obsIdx];
    if (lines[obsIdx + 1] && !/^N[°ºo]?\s*(Interno|de\s*seguimiento)/i.test(lines[obsIdx + 1])) obs += " " + lines[obsIdx + 1];
    const piso = obs.match(/Piso\/Dpto:\s*([^-\n]+?)(?:\s*-\s*Localidad|$)/i);
    const loc = obs.match(/Localidad:\s*([^\n]+)/i);
    if (piso && piso[1].trim() && !/^-?\s*$/.test(piso[1])) extra.push("Piso/Dpto: " + piso[1].trim());
    if (loc && loc[1].trim()) extra.push("Localidad: " + loc[1].trim());
  }

  let destino = addrLines.join(", ");
  if (extra.length) destino += (destino ? " — " : "") + extra.join(" - ");

  return { nombre, destino, tracking, formato: "viejo" };
}

// ── Formato NUEVO (rediseño de la etiqueta, julio 2026) ──
//   0 | 35 ENCOMIENDA            ← nombre del servicio, partido en 2 líneas
//   1 | ECOMMERCE
//   2 | BELEN BARCOS             ← destinatario (ya no viene "Destinatario:")
//   3 | TENIENTE GIMENEZ 3169    ← calle (la etiqueta la corta en varias líneas)
//   4 | Parana 3107 / Entre Rios ← localidad CP / provincia
//   5 | Observaciones:           ← fin del bloque del destinatario
//   ... el N° de seguimiento aparece suelto, como una línea de solo dígitos.
const norm = (s: string) => (s || "").replace(/\s+/g, "").toUpperCase();

// Cuántas líneas ocupa la cabecera del servicio. La etiqueta repite ese nombre
// más abajo en una sola línea ("35 ENCOMIENDA ECOMMERCE"), así que consumimos
// líneas mientras sigan siendo prefijo de esa repetición: así no dependemos de
// una lista fija de servicios.
function inicioDestinatario(lines: string[], fin: number): number {
  const cabecera = norm(lines[0]);
  const servicio = cabecera
    ? lines.slice(fin).map(norm).find((l) => l.length > cabecera.length && l.startsWith(cabecera))
    : undefined;

  let i = 0;
  if (servicio) {
    let acc = "";
    while (i < fin) {
      const next = acc + norm(lines[i]);
      if (!servicio.startsWith(next)) break;
      acc = next;
      i++;
      if (acc === servicio) break;
    }
  }
  if (i === 0) while (i < fin && TOKEN_SERVICIO.test(lines[i].trim())) i++;
  // Si nos comimos todas las líneas, la heurística falló: mejor no descartar nada.
  return i >= fin ? 0 : i;
}

// Las líneas de calle vienen cortadas por el ancho de la etiqueta: se unen con
// espacio. La última es "Localidad CP / Provincia" y va separada por coma.
function armarDestino(partes: string[]): string {
  const limpias = partes.map((l) => l.trim()).filter(Boolean);
  if (!limpias.length) return "";
  const ultima = limpias.pop()!;
  const calle = limpias
    .join(" ")
    .replace(/\s+,/g, ",")
    .replace(/,(?=\S)/g, ", ")
    .replace(/^,\s*/, "")
    .trim();
  return calle ? `${calle}, ${ultima}` : ultima;
}

function buscarTracking(lines: string[]): string {
  const suelto = lines.find((l) => SOLO_DIGITOS.test(l.replace(/\s/g, "")));
  if (suelto) return suelto.replace(/\s/g, "");
  const m = lines.join("\n").match(/\b(\d{12,20})\b/);
  return m ? m[1] : "";
}

function parseFormatoNuevo(lines: string[]) {
  const obsIdx = lines.findIndex((l) => /^Observaciones\b/i.test(l));
  const fin = obsIdx >= 0 ? obsIdx : Math.min(lines.length, 6);

  const ini = inicioDestinatario(lines, fin);
  const nombre = (lines[ini] || "").trim();
  let destino = armarDestino(lines.slice(ini + 1, fin));

  // Observaciones suele venir vacío, pero si trae texto es dato útil del pedido.
  if (obsIdx >= 0) {
    let obs = lines[obsIdx].replace(/^Observaciones:?\s*/i, "").trim();
    const sig = lines[obsIdx + 1];
    if (!obs && sig && !/^(Id:|REMITENTE|N[°ºo]?\s*de\s*Bulto)/i.test(sig)) obs = sig.trim();
    if (obs) destino += (destino ? " — " : "") + obs;
  }

  return { nombre, destino, tracking: buscarTracking(lines), formato: "nuevo" };
}

function parseLabel(lines: string[]) {
  const esViejo = lines.some((l) => /^Destinatario:/i.test(l) || /N[°ºo]?\s*de\s*seguimiento:/i.test(l));
  const parsed = esViejo ? parseFormatoViejo(lines) : parseFormatoNuevo(lines);
  // Red de seguridad: si el formato detectado no sacó nada, probamos con el otro.
  if (!parsed.nombre && !parsed.tracking) {
    const alterno = esViejo ? parseFormatoNuevo(lines) : parseFormatoViejo(lines);
    if (alterno.nombre || alterno.tracking) return alterno;
  }
  return parsed;
}

// "2026-06-29" | "29-06-2026" | "29-06"  → "29-06"
function normalizeDate(input: string): string {
  if (!input) throw new Error("Falta la fecha");
  const s = input.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/); // YYYY-MM-DD
  if (m) return `${m[3]}-${m[2]}`;
  m = s.match(/^(\d{2})-(\d{2})-(\d{4})$/); // DD-MM-YYYY
  if (m) return `${m[1]}-${m[2]}`;
  m = s.match(/^(\d{1,2})-(\d{1,2})$/); // DD-MM
  if (m) return `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  throw new Error("Formato de fecha no reconocido: " + input);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const fecha = normalizeDate(body.date);

    const token = await getGoogleToken();

    // Subcarpeta(s) de esa fecha dentro de Andreani (puede haber duplicados de nombre)
    const dateFolders = (await listChildren(token, ANDREANI_FOLDER_ID))
      .filter((f) => f.mimeType.includes("folder") && f.name === fecha);

    if (dateFolders.length === 0) {
      return new Response(JSON.stringify({ fecha, total: 0, rows: [], message: `No existe la carpeta ${fecha} en Andreani.` }),
        { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });
    }

    // Reunir todos los PDFs de esa(s) carpeta(s)
    let pdfs: any[] = [];
    for (const folder of dateFolders) {
      const sub = await listChildren(token, folder.id);
      pdfs = pdfs.concat(sub.filter((x) => x.mimeType === "application/pdf"));
    }
    pdfs.sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));

    const rows: any[] = [];
    for (const pdf of pdfs) {
      try {
        const buf = await downloadFile(token, pdf.id);
        const lines = await pdfToLines(buf);
        const parsed = parseLabel(lines);
        // Con { "debug": true } devuelve el texto crudo del PDF: sirve para
        // ajustar el parser la próxima vez que Andreani cambie la etiqueta.
        rows.push({ ...parsed, archivo: pdf.name, ...(body.debug ? { lines } : {}) });
      } catch (e) {
        rows.push({ nombre: "", destino: "(error al leer)", tracking: "", archivo: pdf.name, error: String(e) });
      }
    }

    return new Response(JSON.stringify({ fecha, total: rows.length, rows }),
      { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err?.message ?? err) }),
      { status: 400, headers: { ...CORS, "Content-Type": "application/json" } });
  }
});
