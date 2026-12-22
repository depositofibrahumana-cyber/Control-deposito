// ============================================================
//  Edge Function: conteo-envios-drive
//  Cuenta los envíos de una fecha en las carpetas de Google Drive
//  ("Etiquetas Fibra Fitness").
//
//  Regla de conteo por carpeta de fecha (DD-MM):
//   • Si la carpeta CONTIENE fotos → cuenta la CANTIDAD DE ARCHIVOS
//     (cada PDF o foto = 1 pedido).
//   • Si la carpeta SOLO tiene PDFs → suma la CANTIDAD DE PÁGINAS de
//     cada PDF (1 PDF de 4 hojas = 4 pedidos).
//
//  Las carpetas se llaman "DD-MM" (sin año): se toma la carpeta cuyo nombre coincide
//  (también "2-11" = "02-11") y que fue creada cerca de esa fecha (±90 días), para no
//  mezclar el 10-04 de un año con el del año siguiente.
//
//  Además GUARDA el conteo en la tabla envios_diarios (una fila por fecha, se pisa con
//  el último conteo) para el gráfico "Pedidos por día". Escribe con la service role key
//  (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY, que Supabase ya define en toda Edge Function).
//  Las fechas futuras no se guardan. Si falla el guardado, el conteo se devuelve igual.
//
//  Body (POST): { "date": "2026-07-01" }   // acepta también "01-07-2026" o "01-07"
//               (sin año = el último 01-07 que no esté en el futuro; sin fecha = hoy en Argentina)
//  Respuesta:
//   {
//     "fecha": "01-07", "fecha_iso": "2026-07-01", "guardado": true,
//     "logistica_caminos": { "flex": N, "turbo": N, "manuales": N, "total": N },
//     "colecta": N, "transporte": N, "local": N, "andreani": N,
//     "total_general": N
//   }
//
//  Deploy: Supabase Dashboard → Edge Functions → New function → pegar este código.
//  No requiere secrets (la cuenta de servicio va embebida, igual que el resto del repo).
// ============================================================

import { SignJWT, importPKCS8 } from "npm:jose@5";
import { getDocumentProxy } from "npm:unpdf";

// --- Cuenta de servicio de Google (solo lectura de Drive) ---
// El JSON completo de la clave vive solo como secreto de Supabase (Edge Functions → Secrets →
// GOOGLE_SERVICE_ACCOUNT). Nunca en el código: el repo es público.
function cuentaDeServicio(): { client_email: string; private_key: string } {
  const texto = Deno.env.get("GOOGLE_SERVICE_ACCOUNT");
  if (!texto) throw new Error("Falta cargar el secreto GOOGLE_SERVICE_ACCOUNT en Supabase.");
  let cuenta;
  try {
    cuenta = JSON.parse(texto);
  } catch {
    // Sin el detalle: el error de JSON.parse puede incluir parte de la clave
    throw new Error("El secreto GOOGLE_SERVICE_ACCOUNT no es el JSON completo que baja Google.");
  }
  if (!cuenta?.client_email || !cuenta?.private_key) {
    throw new Error("Al secreto GOOGLE_SERVICE_ACCOUNT le falta client_email o private_key.");
  }
  return cuenta;
}

// --- IDs de carpetas dentro de "Etiquetas Fibra Fitness" (14Lga1...) ---
const FOLDERS = {
  flex:       "1m3oiYjqzpAP_8n-zCA5PdtuGblQLv-rJ", // Logisitica Caminos / Flex
  turbo:      "1p7dDsx3vM5lXqPLSls8LhNIQglI4Twv9", // Logisitica Caminos / Turbo
  manuales:   "1wv-VbMvtYsBcL3HfpyI_OweakUwTdjON", // Logisitica Caminos / Manuales
  colecta:    "1aog4_ATm3WCmaDHi8Mb7-gLQBRegY136",
  transporte: "1qwHFMjQpXGNgZ2eeYnj8jv_voy9_9mfq",
  local:      "1t233C8KDBlcEmFT5eChEyo0ydj2W-Yj8",
  andreani:   "1bajEnmVOb6h4PFcG9eIPnodtNRq2mNeq",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// ── Google token (scope drive.readonly) ──
async function getGoogleToken(): Promise<string> {
  const alg = "RS256";
  const cuenta = cuentaDeServicio();
  const privateKey = await importPKCS8(cuenta.private_key, alg);
  const jwt = await new SignJWT({
    iss: cuenta.client_email,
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
    url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType,createdTime)");
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (data.error) throw new Error(JSON.stringify(data.error));
    files = files.concat(data.files || []);
    pageToken = data.nextPageToken ?? null;
  } while (pageToken);
  return files;
}

async function pdfPageCount(token: string, fileId: string): Promise<number> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Descarga ${fileId}: ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const doc = await getDocumentProxy(buf);
  return doc.numPages || 0;
}

const isFolder = (f: any) => (f.mimeType || "").includes("folder");
const isPdf = (f: any) => f.mimeType === "application/pdf";
const isImage = (f: any) => (f.mimeType || "").startsWith("image/");

// Modo de conteo por carpeta:
//   "auto"       → regla general: con fotos = nº de archivos; solo PDF = nº de páginas.
//   "porArchivo" → cada archivo subido cuenta como 1 pedido (cualquier tipo). Ej: Manuales.
type CountMode = "auto" | "porArchivo";

// Fecha pedida: "DD-MM" (nombre de carpeta) + "YYYY-MM-DD" (con año).
type Fecha = { ddmm: string; iso: string };

// Nombre de carpeta → "DD-MM" ("2-11" → "02-11"); null si no es una fecha.
function folderDate(name: string): string | null {
  const m = (name || "").trim().match(/^(\d{1,2})-(\d{1,2})$/);
  return m ? `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null;
}

// Las carpetas no tienen año: solo vale la creada cerca de la fecha pedida.
const VENTANA_DIAS = 90;
function creadaCerca(f: any, iso: string): boolean {
  if (!f.createdTime) return true;
  const diff = Math.abs(Date.parse(f.createdTime) - Date.parse(`${iso}T12:00:00-03:00`));
  return diff <= VENTANA_DIAS * 86_400_000;
}

// Cuenta los envíos de UNA carpeta de categoría para una fecha concreta.
async function countCategory(token: string, parentId: string, fecha: Fecha, mode: CountMode = "auto"): Promise<number> {
  // Puede haber más de una carpeta con el mismo nombre de fecha → sumamos todas.
  const dateFolders = (await listChildren(token, parentId))
    .filter((f) => isFolder(f) && folderDate(f.name) === fecha.ddmm && creadaCerca(f, fecha.iso));
  if (dateFolders.length === 0) return 0;

  let total = 0;
  for (const df of dateFolders) {
    const files = (await listChildren(token, df.id)).filter((f) => !isFolder(f));

    if (mode === "porArchivo") {
      // Cada archivo subido = 1 pedido (pdf, foto o cualquier otro).
      total += files.length;
      continue;
    }

    const photos = files.filter(isImage);
    const pdfs = files.filter(isPdf);

    if (photos.length > 0) {
      // Carpeta con fotos → cada archivo (pdf o foto) cuenta como 1 pedido.
      total += pdfs.length + photos.length;
    } else if (pdfs.length > 0) {
      // Carpeta solo con PDFs → cada página es un pedido.
      const pages = await Promise.all(pdfs.map((p) => pdfPageCount(token, p.id).catch(() => 1)));
      total += pages.reduce((a, b) => a + b, 0);
    }
  }
  return total;
}

// Hoy en Argentina, "YYYY-MM-DD".
function hoyArgentina(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
}

const pad = (n: string | number) => String(n).padStart(2, "0");

// "2026-07-01" | "01-07-2026" | "01-07" | nada (hoy)  →  { ddmm: "01-07", iso: "2026-07-01" }
function normalizeDate(input: string | undefined): Fecha {
  const hoy = hoyArgentina();
  const s = (input || "").trim();
  if (!s) return { ddmm: `${hoy.slice(8, 10)}-${hoy.slice(5, 7)}`, iso: hoy };

  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/); // YYYY-MM-DD
  if (m) return { ddmm: `${m[3]}-${m[2]}`, iso: s };
  m = s.match(/^(\d{2})-(\d{2})-(\d{4})$/); // DD-MM-YYYY
  if (m) return { ddmm: `${m[1]}-${m[2]}`, iso: `${m[3]}-${m[2]}-${m[1]}` };
  m = s.match(/^(\d{1,2})-(\d{1,2})$/); // DD-MM → el último que no esté en el futuro
  if (m) {
    const [dd, mm] = [pad(m[1]), pad(m[2])];
    let anio = Number(hoy.slice(0, 4));
    if (`${anio}-${mm}-${dd}` > hoy) anio -= 1;
    return { ddmm: `${dd}-${mm}`, iso: `${anio}-${mm}-${dd}` };
  }
  throw new Error("Formato de fecha no reconocido: " + input);
}

// Guarda (o pisa) el conteo de la fecha en envios_diarios. Devuelve si se guardó.
async function guardarConteo(iso: string, c: Record<string, number>): Promise<boolean> {
  if (iso > hoyArgentina()) return false; // una fecha futura todavía no tiene envíos
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return false;
  try {
    const res = await fetch(`${url}/rest/v1/envios_diarios?on_conflict=fecha`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({ fecha: iso, ...c, actualizado_en: new Date().toISOString() }),
    });
    if (!res.ok) console.error("envios_diarios:", res.status, await res.text());
    return res.ok;
  } catch (err) {
    console.error("envios_diarios:", err);
    return false;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const fecha = normalizeDate(body.date);

    const token = await getGoogleToken();

    // Contamos las 7 carpetas en paralelo.
    const [flex, turbo, manuales, colecta, transporte, local, andreani] = await Promise.all([
      countCategory(token, FOLDERS.flex, fecha),
      countCategory(token, FOLDERS.turbo, fecha),
      countCategory(token, FOLDERS.manuales, fecha, "porArchivo"),
      countCategory(token, FOLDERS.colecta, fecha),
      countCategory(token, FOLDERS.transporte, fecha),
      countCategory(token, FOLDERS.local, fecha),
      countCategory(token, FOLDERS.andreani, fecha),
    ]);

    const logisticaTotal = flex + turbo + manuales;
    const totalGeneral = logisticaTotal + colecta + transporte + local + andreani;

    const guardado = await guardarConteo(fecha.iso, { flex, turbo, manuales, colecta, transporte, local, andreani });

    return new Response(
      JSON.stringify({
        fecha: fecha.ddmm,
        fecha_iso: fecha.iso,
        guardado,
        logistica_caminos: { flex, turbo, manuales, total: logisticaTotal },
        colecta,
        transporte,
        local,
        andreani,
        total_general: totalGeneral,
      }),
      { status: 200, headers: { ...CORS, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: String((err as any)?.message ?? err) }),
      { status: 400, headers: { ...CORS, "Content-Type": "application/json" } });
  }
});
