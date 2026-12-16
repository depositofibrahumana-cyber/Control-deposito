// ============================================================
// Edge Function: mtr-stock
// Puente entre la vista «Conteo» de Control de Depósito y la API pública de MTR
// (https://app.mtrpymes.com.ar/docs/api). Ver DEPLOY.md en esta carpeta.
//
// - El token de MTR es un secreto de Supabase (MTR_API_TOKEN): el navegador nunca lo ve.
//   Además MTR solo acepta llamadas del navegador desde sus propias páginas (CORS).
// - Solo atiende a quien puede contar (admin o permiso de stock). Grabar en MTR: solo admin.
//
// POST { accion, ... }:
//   estado       → depósitos de MTR y motivo de ajuste que se va a usar
//   catalogo     → artículos de MTR con sus talles/colores (variante_id)
//   movimientos  → { desde: 'AAAA-MM-DD', deposito_id } movimientos de stock desde esa fecha
//   ajustar      → { deposito_id, dry_run, renglones: [{ ref, variante_id | producto_id,
//                    cantidad_nueva | diferencia, contado }], inventario_id, clave,
//                    observacion, confirmar_subida_tiendas }
//                  dry_run (por defecto true) prueba sin grabar. Lo grabado queda registrado en
//                  la tabla inventario_ajustes_mtr.
// ============================================================

const MTR_API = (Deno.env.get("MTR_API_URL") || "https://app.mtrpymes.com.ar").replace(/\/+$/, "") +
  "/api/public";
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
// La clave pública del proyecto: la vieja (anon, que Supabase marca como deprecated) o, si ya no
// está, la primera de las nuevas (publishable). Con el token del usuario, la base aplica sus permisos.
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY") || primeraClavePublica();

function primeraClavePublica(): string {
  try {
    const claves = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
    return String(Object.values(claves)[0] ?? "");
  } catch {
    return "";
  }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const TAM_LOTE = 50; // renglones por ajuste: tope de MTR
const POR_PAGINA = 200; // máximo de MTR
const MAX_PAGINAS = 100; // freno: hasta 20.000 filas por consulta
const MAX_RENGLONES = 3000;
const TIMEOUT_MS = 30_000;

// Errores de MTR que van a repetirse en todos los lotes: no tiene sentido seguir mandando
const ERRORES_DE_CUENTA = new Set([
  "missing_token", "invalid", "expired", "inactive", "insufficient_scope", "ip_not_allowed",
  "ajuste_stock_apagado", "sin_token",
]);

class ErrorMTR extends Error {
  codigo: string;
  status: number;
  constructor(codigo: string, message: string, status = 502) {
    super(message);
    this.codigo = codigo;
    this.status = status;
  }
}

// deno-lint-ignore no-explicit-any
type Json = any;

function responder(data: Json, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
const esEntero = (n: unknown) => Number.isInteger(n) && (n as number) > 0;
const esNumero = (n: unknown) => typeof n === "number" && Number.isFinite(n);

// ─────────────────────────────────────────────
// API de MTR
// ─────────────────────────────────────────────

// Si MTR pide esperar (429) y es menos de un minuto, espera y reintenta una vez.
async function mtr(
  ruta: string,
  opciones: { metodo?: string; cuerpo?: Json; clave?: string } = {},
  reintento = true,
): Promise<Json> {
  const token = Deno.env.get("MTR_API_TOKEN");
  if (!token) {
    throw new ErrorMTR(
      "sin_token",
      "Falta cargar el token de MTR en Supabase (Edge Functions → Secrets → MTR_API_TOKEN).",
      503,
    );
  }
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (opciones.cuerpo !== undefined) headers["Content-Type"] = "application/json";
  if (opciones.clave) headers["Idempotency-Key"] = opciones.clave;

  let res: Response;
  try {
    res = await fetch(MTR_API + ruta, {
      method: opciones.metodo || "GET",
      headers,
      body: opciones.cuerpo !== undefined ? JSON.stringify(opciones.cuerpo) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new ErrorMTR("sin_conexion", `No se pudo conectar con MTR (${e instanceof Error ? e.message : e}).`);
  }

  const texto = await res.text();
  let data: Json = null;
  try {
    data = texto ? JSON.parse(texto) : null;
  } catch {
    // no vino JSON
  }

  if (res.status === 429 && reintento) {
    const segundos = Number(res.headers.get("Retry-After") ?? data?.reintentar_en_s ?? 30);
    if (segundos <= 65) {
      await esperar((segundos + 1) * 1000);
      return mtr(ruta, opciones, false);
    }
  }
  if (!res.ok) {
    const codigo = data?.error || data?.codigo || `http_${res.status}`;
    let mensaje = data?.message || data?.detalle || `MTR respondió ${res.status}.`;
    if (res.status === 401) mensaje = `MTR rechazó el token: ${mensaje}`;
    throw new ErrorMTR(codigo, mensaje);
  }
  return data;
}

// Recorre todas las páginas de un listado de MTR
async function todasLasPaginas(ruta: string, params: Record<string, string | number | undefined>) {
  const filas: Json[] = [];
  let primera: Json = null;
  for (let pagina = 1; pagina <= MAX_PAGINAS; pagina++) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
    q.set("pagina", String(pagina));
    q.set("por_pagina", String(POR_PAGINA));
    const data = await mtr(`${ruta}?${q}`);
    if (pagina === 1) primera = data;
    const resultados: Json[] = Array.isArray(data?.results) ? data.results : [];
    filas.push(...resultados);
    const hayMas = data?.hay_mas === true || (data?.hay_mas === undefined && resultados.length === POR_PAGINA);
    if (!hayMas || !resultados.length) return { filas, primera, completo: true };
  }
  return { filas, primera, completo: false };
}

// El motivo «Conteo físico» del catálogo de MTR (o uno que hable de conteo o inventario)
function elegirMotivo(motivos: Json[]) {
  return motivos.find((m) => m.codigo === "conteo_fisico") ||
    motivos.find((m) => /conteo|inventario/i.test(`${m.codigo} ${m.nombre}`)) || null;
}

// ─────────────────────────────────────────────
// Supabase: permisos y registro
// ─────────────────────────────────────────────

// Pregunta a la base, con el usuario que llama, si puede contar / si es admin
async function rpcBooleana(nombre: string, auth: string): Promise<boolean> {
  if (!auth) return false;
  try {
    const res = await fetch(`${SB_URL}/rest/v1/rpc/${nombre}`, {
      method: "POST",
      headers: { apikey: SB_ANON, Authorization: auth, "Content-Type": "application/json" },
      body: "{}",
    });
    return res.ok && (await res.json()) === true;
  } catch {
    return false;
  }
}

// Guarda lo que se mandó a MTR (con el usuario que llama: la base solo deja a un admin)
async function registrarAjustes(auth: string, filas: Json[]): Promise<string | null> {
  if (!filas.length) return null;
  try {
    const res = await fetch(`${SB_URL}/rest/v1/inventario_ajustes_mtr`, {
      method: "POST",
      headers: {
        apikey: SB_ANON,
        Authorization: auth,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify(filas),
    });
    return res.ok ? null : `No se guardó el registro de lo subido (${res.status}): ${await res.text()}`;
  } catch (e) {
    return `No se guardó el registro de lo subido: ${e instanceof Error ? e.message : e}`;
  }
}

// ─────────────────────────────────────────────
// Acciones
// ─────────────────────────────────────────────

async function estado() {
  const stock = await mtr("/stock?por_pagina=1");
  const depositos = (stock?.depositos ?? []).map((d: Json) => ({
    deposito_id: d.deposito_id,
    nombre: d.nombre,
    codigo: d.codigo ?? null,
    tipo: d.tipo ?? null,
    es_default: !!d.es_default,
    activo: d.activo !== false,
  }));
  let motivo = null;
  let motivo_error = null;
  try {
    const m = elegirMotivo((await mtr("/stock/ajustes"))?.results ?? []);
    motivo = m ? { motivo_id: m.motivo_id, codigo: m.codigo, nombre: m.nombre } : null;
  } catch (e) {
    if (!(e instanceof ErrorMTR)) throw e;
    motivo_error = { error: e.codigo, message: e.message };
  }
  return { ok: true, depositos, motivo, motivo_error };
}

async function catalogo() {
  // También los dados de baja: la planilla de MTR los trae (con stock) y se pueden haber contado
  const { filas, completo } = await todasLasPaginas("/productos", { incluir_inactivos: "true" });
  const productos = filas.map((p: Json) => ({
    producto_id: p.producto_id,
    codigo: p.codigo ?? null,
    codigo_ean13: p.codigo_ean13 ?? null,
    nombre: p.nombre,
    maneja_stock: p.maneja_stock !== false,
    activo: p.activo !== false,
    tiene_variantes: !!p.tiene_variantes,
    variantes: (p.variantes ?? []).map((v: Json) => ({
      variante_id: v.variante_id,
      etiqueta: v.etiqueta ?? "",
      sku: v.sku ?? null,
      codigo_barras: v.codigo_barras ?? null,
      activa: v.activa !== false,
    })),
  }));
  return { ok: true, completo, productos };
}

async function movimientos(cuerpo: Json) {
  const desde = String(cuerpo?.desde ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) {
    throw new ErrorMTR("validation", "«desde» tiene que ser una fecha AAAA-MM-DD.", 400);
  }
  if (!esEntero(cuerpo?.deposito_id)) throw new ErrorMTR("validation", "Falta el depósito.", 400);
  const { filas, completo } = await todasLasPaginas("/stock/movimientos", {
    desde,
    deposito_id: cuerpo.deposito_id,
  });
  return {
    ok: true,
    completo,
    movimientos: filas.map((m: Json) => ({
      id: m.movimiento_id,
      fecha: m.fecha,
      tipo: m.tipo,
      tipo_nombre: m.tipo_nombre ?? m.tipo,
      producto_id: m.producto_id,
      variante_id: m.variante_id ?? null,
      cantidad: Number(m.cantidad) || 0,
      quien: m.quien?.tipo ?? null, // token, persona o automatico
      token_id: m.quien?.token_id ?? null,
    })),
  };
}

const claveRenglon = (r: Json) => (r?.variante_id ? `v${r.variante_id}` : `p${r?.producto_id}`);

async function ajustar(cuerpo: Json, auth: string, esAdmin: boolean) {
  const prueba = cuerpo?.dry_run !== false;
  if (!prueba && !esAdmin) {
    throw new ErrorMTR("sin_permiso", "Solo un administrador puede grabar el stock en MTR.", 403);
  }
  const depositoId = cuerpo?.deposito_id;
  if (!esEntero(depositoId)) throw new ErrorMTR("validation", "Falta el depósito.", 400);
  const renglones: Json[] = Array.isArray(cuerpo?.renglones) ? cuerpo.renglones : [];
  if (!renglones.length || renglones.length > MAX_RENGLONES) {
    throw new ErrorMTR("validation", `Mandá entre 1 y ${MAX_RENGLONES} renglones.`, 400);
  }
  const vistos = new Set<string>();
  for (const r of renglones) {
    const tieneId = esEntero(r?.variante_id) !== esEntero(r?.producto_id); // uno de los dos
    const tieneCantidad = (r?.cantidad_nueva !== undefined) !== (r?.diferencia !== undefined);
    const cantidadOk = r?.cantidad_nueva !== undefined
      ? esNumero(r.cantidad_nueva) && r.cantidad_nueva >= 0
      : esNumero(r?.diferencia);
    if (!r?.ref || !tieneId || !tieneCantidad || !cantidadOk) {
      throw new ErrorMTR("validation", `Renglón mal armado: ${JSON.stringify(r)}`, 400);
    }
    if (vistos.has(claveRenglon(r))) throw new ErrorMTR("validation", `Artículo repetido: ${r.ref}`, 400);
    vistos.add(claveRenglon(r));
  }
  const clave = String(cuerpo?.clave ?? "");
  const inventarioId = String(cuerpo?.inventario_id ?? "");
  if (!prueba && (!/^[A-Za-z0-9_.:-]{8,90}$/.test(clave) || !inventarioId)) {
    throw new ErrorMTR("validation", "Para grabar hacen falta «clave» e «inventario_id».", 400);
  }

  const motivo = elegirMotivo((await mtr("/stock/ajustes"))?.results ?? []);
  const observacion = String(cuerpo?.observacion || "Conteo de inventario").slice(0, 200);
  const porRef = new Map(renglones.map((r) => [r.ref, r]));
  const resultados: Json[] = [];

  // Lo grabado se registra lote por lote, apenas MTR responde: si la función se corta a mitad de
  // camino, lo que ya quedó en MTR igual figura como ajuste propio (y no se toma por una venta).
  const avisos: string[] = [];
  const registrar = async (desde: number) => {
    if (prueba) return;
    const aviso = await registrarAjustes(
      auth,
      resultados.slice(desde).map((x) => ({
        inventario_id: inventarioId,
        mtr_id: x.ref,
        deposito_id: depositoId,
        movimiento_id: x.movimiento_id ?? null,
        estado: x.estado,
        contado: Number.isInteger(porRef.get(x.ref)?.contado) ? porRef.get(x.ref).contado : null,
        cantidad_antes: x.cantidad_actual ?? null,
        cantidad_nueva: x.cantidad_nueva ?? null,
        diferencia: x.diferencia ?? null,
        mensaje: x.mensaje ?? null,
      })),
    );
    if (aviso && !avisos.includes(aviso)) avisos.push(aviso);
  };

  let corte: ErrorMTR | null = null;
  for (let i = 0; i < renglones.length; i += TAM_LOTE) {
    const lote = renglones.slice(i, i + TAM_LOTE);
    const inicio = resultados.length;
    if (corte) {
      lote.forEach((r) => resultados.push({ ref: r.ref, estado: "error", error: corte!.codigo, mensaje: corte!.message }));
      continue;
    }
    const pedido = {
      dry_run: prueba,
      confirmar_subida_tiendas: cuerpo?.confirmar_subida_tiendas === true,
      renglones: lote.map((r) => ({
        ...(esEntero(r.variante_id) ? { variante_id: r.variante_id } : { producto_id: r.producto_id }),
        deposito_id: depositoId,
        ...(r.cantidad_nueva !== undefined ? { cantidad_nueva: r.cantidad_nueva } : { diferencia: r.diferencia }),
        ...(motivo ? { motivo_id: motivo.motivo_id } : { motivo: "conteo_fisico" }),
        observacion,
      })),
    };
    try {
      const data = await mtr("/stock/ajustes", {
        metodo: "POST",
        cuerpo: pedido,
        clave: prueba ? undefined : `${clave}-${i / TAM_LOTE + 1}`,
      });
      const devueltos: Json[] = Array.isArray(data?.renglones) ? data.renglones : [];
      const porClave = new Map(devueltos.map((x) => [claveRenglon(x), x]));
      lote.forEach((r, j) => {
        const x = porClave.get(claveRenglon(r)) ?? devueltos[j];
        resultados.push({
          ref: r.ref,
          estado: x?.estado ?? "error",
          cantidad_actual: x?.cantidad_actual ?? null,
          cantidad_nueva: x?.cantidad_nueva ?? null,
          diferencia: x?.diferencia ?? null,
          movimiento_id: x?.movimiento_id ?? null,
          mensaje: x?.mensaje ?? (x ? null : "MTR no devolvió este renglón."),
        });
      });
    } catch (e) {
      if (!(e instanceof ErrorMTR)) throw e;
      // MTR valida el lote entero: si falla, no grabó ninguno de sus renglones
      lote.forEach((r) => resultados.push({ ref: r.ref, estado: "error", error: e.codigo, mensaje: e.message }));
      if (ERRORES_DE_CUENTA.has(e.codigo)) corte = e;
    }
    await registrar(inicio);
  }

  return {
    ok: true,
    dry_run: prueba,
    motivo: motivo?.nombre ?? "conteo_fisico",
    renglones: resultados,
    aviso: avisos.length ? avisos.join(" ") : null,
  };
}

// ─────────────────────────────────────────────
// Entrada
// ─────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return responder({ ok: false, error: "metodo", message: "Usá POST." }, 405);

  let cuerpo: Json;
  try {
    cuerpo = await req.json();
  } catch {
    return responder({ ok: false, error: "validation", message: "El cuerpo tiene que ser JSON." }, 400);
  }

  const auth = req.headers.get("Authorization") ?? "";
  const [puede, esAdmin] = await Promise.all([rpcBooleana("puede_contar", auth), rpcBooleana("es_admin", auth)]);
  if (!puede) {
    return responder({
      ok: false,
      error: "sin_permiso",
      message: "Tu usuario no tiene permiso para el conteo de inventario.",
    }, 403);
  }

  try {
    switch (cuerpo?.accion) {
      case "estado":
        return responder(await estado());
      case "catalogo":
        return responder(await catalogo());
      case "movimientos":
        return responder(await movimientos(cuerpo));
      case "ajustar":
        return responder(await ajustar(cuerpo, auth, esAdmin));
      default:
        return responder({ ok: false, error: "validation", message: "Acción desconocida." }, 400);
    }
  } catch (e) {
    if (e instanceof ErrorMTR) return responder({ ok: false, error: e.codigo, message: e.message }, e.status);
    console.error("[mtr-stock]", e);
    return responder({ ok: false, error: "internal_error", message: String(e) }, 500);
  }
});
