// ============================================================
// Edge Function: mtr-stock
// Puente entre Control de Depósito y la API pública de MTR
// (https://app.mtrpymes.com.ar/docs/api): el conteo de inventario («Subir a MTR») y los
// interdepósitos (transferencias entre depósitos). Ver DEPLOY.md en esta carpeta.
//
// - El token de MTR es un secreto de Supabase (MTR_API_TOKEN): el navegador nunca lo ve.
//   Además MTR solo acepta llamadas del navegador desde sus propias páginas (CORS).
// - Solo atiende a quien tiene permiso de stock (admin o permiso_stock). Ajustar el stock en MTR:
//   solo admin. Transferir: quien cargó el interdepósito o un admin (lo decide la base con RLS).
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
//   transferir   → { ids: [id de stock_movimientos] } pasa esos interdepósitos a MTR como
//                  transferencias ya recibidas (una por par de depósitos, hasta 50 renglones).
//                  Lee los movimientos de la base (no del navegador) y anota cómo le fue a cada
//                  uno en sus columnas mtr_* (migración 20261219_interdeposito_transferencias_mtr.sql).
//   transferencias        → las últimas transferencias de MTR (para probar el token)
//   probar_transferencia  → { deposito_origen_id, deposito_destino_id, renglones: [{ variante_id |
//                           producto_id, cantidad }] } MTR dice qué haría, sin mover nada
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
// Al grabar ajustes MTR tarda cerca de 1 s por renglón (17/12/2026): se le da más tiempo
const TIMEOUT_AJUSTE_MS = 55_000;
const ESPERA_REINTENTO_MS = 5_000;
const LIMITE_REINTENTO_MS = 80_000; // Supabase corta la función a los 150 s: después de esto no se reintenta

// Errores de MTR que van a repetirse en todos los lotes: no tiene sentido seguir mandando
const ERRORES_DE_CUENTA = new Set([
  "missing_token", "invalid", "expired", "inactive", "insufficient_scope", "ip_not_allowed",
  "ajuste_stock_apagado", "sin_token",
]);

class ErrorMTR extends Error {
  codigo: string;
  status: number;
  http: number | null = null; // lo que respondió MTR (null = no llegó a responder)
  // deno-lint-ignore no-explicit-any
  datos: any = null; // el cuerpo de la respuesta de MTR (p. ej. «rechazados»)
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
  opciones: { metodo?: string; cuerpo?: Json; clave?: string; timeout?: number } = {},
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
      signal: AbortSignal.timeout(opciones.timeout ?? TIMEOUT_MS),
    });
  } catch (e) {
    throw new ErrorMTR("sin_conexion", `No se pudo conectar con MTR (${e instanceof Error ? e.message : e}).`);
  }

  let texto: string;
  try {
    texto = await res.text();
  } catch (e) {
    throw new ErrorMTR("sin_conexion", `Se cortó la respuesta de MTR (${e instanceof Error ? e.message : e}).`);
  }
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
    const error = new ErrorMTR(codigo, mensaje);
    error.http = res.status;
    error.datos = data;
    throw error;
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
const traeArticulo = (x: Json) => esEntero(x?.variante_id) || esEntero(x?.producto_id);

// Qué le pasó a cada renglón de un lote. MTR graba los renglones que puede. Los que pasan el tope
// de unidades por renglón (1.000, salvo que el admin de MTR haya elegido otro) o están mal armados
// vienen aparte, en «rechazados», con su número de renglón (desde 1), y no en «renglones».
// Un rechazado es un error: sigue pendiente. Los demás se buscan por artículo, y por orden solo si
// MTR no devolvió el artículo y hay exactamente uno por cada renglón aceptado. Lo que no aparece
// queda como error. Nunca se toma la respuesta de otro renglón: el 18/12/2026 eso hizo que un
// rechazado (FIT0149, +7.680) se marcara como subido.
function resultadosAjuste(lote: Json[], data: Json): Json[] {
  const devueltos: Json[] = Array.isArray(data?.renglones) ? data.renglones : [];
  const rechazados: Json[] = Array.isArray(data?.rechazados) ? data.rechazados : [];
  const rechazoDe = (r: Json, j: number) =>
    rechazados.find((x) => traeArticulo(x) ? claveRenglon(x) === claveRenglon(r) : Number(x?.renglon) === j + 1);
  const conArticulo = devueltos.filter(traeArticulo);
  const porClave = new Map(conArticulo.map((x) => [claveRenglon(x), x]));
  const aceptados = lote.filter((r, j) => !rechazoDe(r, j));
  const porOrden = !conArticulo.length && devueltos.length === aceptados.length;
  return lote.map((r, j) => {
    const rech = rechazoDe(r, j);
    if (rech) {
      return {
        ref: r.ref,
        estado: "error",
        error: rech.error || "rechazado",
        mensaje: rech.mensaje || "MTR rechazó este renglón.",
      };
    }
    const x = porClave.get(claveRenglon(r)) ?? (porOrden ? devueltos[aceptados.indexOf(r)] : undefined);
    if (!x) return { ref: r.ref, estado: "error", mensaje: "MTR no devolvió este renglón." };
    return {
      ref: r.ref,
      estado: x.estado ?? "error",
      cantidad_actual: x.cantidad_actual ?? null,
      cantidad_nueva: x.cantidad_nueva ?? null,
      diferencia: x.diferencia ?? null,
      movimiento_id: x.movimiento_id ?? null,
      mensaje: x.mensaje ?? (x.estado ? null : "MTR no dijo qué pasó con este renglón."),
    };
  });
}
// (fin de resultadosAjuste)

// No se sabe si MTR grabó: no contestó, falló a mitad de camino o todavía está con ese pedido
const esIncierto = (e: ErrorMTR) => e.http === null ? e.codigo === "sin_conexion" : e.http >= 500 || e.http === 409;

// Graba un lote. Si no se sabe si entró, se repite UNA vez el mismo pedido con la misma
// Idempotency-Key: MTR no lo aplica dos veces y contesta cómo quedó.
async function grabarLote(pedido: Json, clave: string, inicio: number): Promise<Json> {
  const enviar = () => mtr("/stock/ajustes", { metodo: "POST", cuerpo: pedido, clave, timeout: TIMEOUT_AJUSTE_MS });
  try {
    return await enviar();
  } catch (e) {
    if (!(e instanceof ErrorMTR) || !esIncierto(e) || Date.now() - inicio > LIMITE_REINTENTO_MS) throw e;
    await esperar(ESPERA_REINTENTO_MS);
    try {
      return await enviar();
    } catch (e2) {
      // El primer pedido puede haber entrado: aunque el segundo traiga otro error, sigue la duda
      if (e2 instanceof ErrorMTR && !esIncierto(e2)) e2.http = null, e2.codigo = "sin_conexion";
      throw e2;
    }
  }
}

async function ajustar(cuerpo: Json, auth: string, esAdmin: boolean) {
  const inicioFuncion = Date.now();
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
    // Se anota ANTES de mandar, con la diferencia: si la respuesta se pierde (o la función se corta),
    // la web busca ese ajuste en MTR en vez de tomarlo por una venta y mandarlo otra vez
    if (!prueba) {
      const problema = await registrarAjustes(
        auth,
        lote.map((r) => ({
          inventario_id: inventarioId,
          mtr_id: r.ref,
          deposito_id: depositoId,
          estado: "enviando",
          contado: Number.isInteger(r.contado) ? r.contado : null,
          diferencia: r.diferencia ?? null,
        })),
      );
      if (problema) {
        lote.forEach((r) => resultados.push({ ref: r.ref, estado: "error", mensaje: `No se mandó a MTR. ${problema}` }));
        continue;
      }
    }
    try {
      const data = prueba
        ? await mtr("/stock/ajustes", { metodo: "POST", cuerpo: pedido })
        : await grabarLote(pedido, `${clave}-${i / TAM_LOTE + 1}`, inicioFuncion);
      resultados.push(...resultadosAjuste(lote, data));
    } catch (e) {
      if (!(e instanceof ErrorMTR)) throw e;
      // Si MTR respondió con error (422: no entró ningún renglón), no grabó nada del lote: cada
      // renglón con su motivo, o el general. Si no se sabe, queda «incierto» con la diferencia que se
      // mandó: al revisar de nuevo, la web lo busca entre los movimientos de MTR.
      const incierto = !prueba && esIncierto(e);
      const rechazados: Json[] = Array.isArray(e.datos?.rechazados) ? e.datos.rechazados : [];
      lote.forEach((r, j) => {
        const rech = rechazados.find((x) =>
          traeArticulo(x) ? claveRenglon(x) === claveRenglon(r) : Number(x?.renglon) === j + 1
        );
        if (incierto) {
          resultados.push({
            ref: r.ref,
            estado: "incierto",
            error: e.codigo,
            diferencia: r.diferencia ?? null,
            mensaje: `No se sabe si entró en MTR: ${e.message} Revisá de nuevo en unos minutos.`,
          });
          return;
        }
        resultados.push({
          ref: r.ref,
          estado: "error",
          error: rech?.error || e.codigo,
          mensaje: rech?.mensaje || e.message,
        });
      });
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
// Interdepósitos → transferencias de MTR
// ─────────────────────────────────────────────

const MAX_IDS_TRANSFERIR = 200;
// Un movimiento que quedó «enviando» más de esto (la función se cortó) se puede volver a tomar
const ESPERA_ENVIANDO_MS = 3 * 60 * 1000;
const COLUMNAS_MOVIMIENTO =
  "id,tipo,sku,cantidad,deposito_origen,deposito_destino,variaciones,mtr_id,mtr_estado,mtr_referencia," +
  "creado_por,creado_por_email";
// Lo que MTR rechaza sin mover nada: el movimiento se puede reintentar tal cual
const HTTP_SIN_MOVER = new Set([400, 401, 403, 404, 422]);

// Como claveTexto de app.js: sin tildes, mayúsculas ni espacios
const claveTexto = (t: unknown) =>
  String(t ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, "");

// ID de la planilla de MTR → ID de la API: V1485 → { variante_id: 1485 } · P880 → { producto_id: 880 }
function idApiMTR(mtrId: unknown): Json {
  const m = /^([VP])(\d+)$/i.exec(String(mtrId ?? "").trim());
  if (!m) return null;
  return m[1].toUpperCase() === "V" ? { variante_id: Number(m[2]) } : { producto_id: Number(m[2]) };
}

const claveApi = (api: Json) => (api?.variante_id ? `v${api.variante_id}` : `p${api?.producto_id}`);

// Llamada a la base con el usuario que llama: la base aplica sus permisos (RLS)
async function sb(ruta: string, auth: string, opciones: { metodo?: string; cuerpo?: Json } = {}): Promise<Json> {
  let res: Response;
  try {
    res = await fetch(`${SB_URL}/rest/v1/${ruta}`, {
      method: opciones.metodo || "GET",
      headers: {
        apikey: SB_ANON,
        Authorization: auth,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: opciones.cuerpo !== undefined ? JSON.stringify(opciones.cuerpo) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new ErrorMTR("base", `No se pudo conectar con la base (${e instanceof Error ? e.message : e}).`);
  }
  const texto = await res.text();
  if (!res.ok) {
    // Columna o tabla que no existe: falta correr la migración
    if (/mtr_estado|mtr_referencia|stock_depositos_mtr|42703|42P01|PGRST204|PGRST205/.test(texto)) {
      throw new ErrorMTR(
        "sin_migracion_transferencias",
        "Falta correr en Supabase la migración 20261219_interdeposito_transferencias_mtr.sql.",
        503,
      );
    }
    let mensaje = texto;
    try {
      mensaje = JSON.parse(texto)?.message || texto;
    } catch {
      // no vino JSON
    }
    throw new ErrorMTR("base", `La base respondió ${res.status}: ${String(mensaje).slice(0, 300)}`);
  }
  return texto ? JSON.parse(texto) : null;
}

const filtroIds = (ids: string[]) => `in.(${ids.join(",")})`;

// Anota en la base cómo le fue a esos movimientos. Devuelve un aviso si no se pudo.
async function anotar(auth: string, ids: string[], cambios: Json): Promise<string | null> {
  if (!ids.length) return null;
  try {
    await sb(`stock_movimientos?id=${filtroIds(ids)}`, auth, {
      metodo: "PATCH",
      cuerpo: { ...cambios, mtr_actualizado_en: new Date().toISOString() },
    });
    return null;
  } catch (e) {
    return `No se pudo anotar el resultado en la base: ${e instanceof Error ? e.message : e}`;
  }
}

// Qué se anota de un movimiento que entró en una transferencia de MTR
const anotacionTransferido = (tr: Json, avisos: string[] = []) => ({
  mtr_estado: tr.estado === "en_transito" || tr.estado === "solicitada" ? "en_transito"
    : tr.estado === "cancelada" ? "cancelada" : "recibida",
  mtr_transferencia_id: tr.id,
  mtr_transferencia_numero: tr.numero ?? null,
  mtr_mensaje: avisos.length ? avisos.join(" ").slice(0, 500) : null,
});

// Los artículos (v…/p…) que tiene una transferencia de MTR
const articulosDe = (tr: Json) =>
  new Set((tr?.renglones ?? []).map((r: Json) => (r.variante_id ? `v${r.variante_id}` : `p${r.producto_id}`)));

// Nombre de cada usuario de la web (el que pone el admin, o el email antes de la @). Si no se
// puede leer, queda vacío y se usa el email del movimiento.
async function nombresUsuarios(auth: string): Promise<Map<string, string>> {
  try {
    const filas: Json[] = await sb("rpc/nombres_usuarios", auth, { metodo: "POST", cuerpo: {} }) ?? [];
    return new Map(filas.filter((f) => f?.id && f?.nombre).map((f) => [String(f.id), String(f.nombre)]));
  } catch {
    return new Map();
  }
}

// Quién cargó el movimiento en la web
const autorDe = (f: Json, nombres: Map<string, string>) =>
  (f.creado_por && nombres.get(String(f.creado_por))) || String(f.creado_por_email ?? "").split("@")[0] || "";

// Texto que queda en la transferencia de MTR: de dónde viene, quién lo cargó en la web (MTR la anota a
// nombre de quien creó el token) y las notas de cada artículo
function observacionTransferencia(filas: Json[], nombres: Map<string, string>): string {
  const autores = [...new Set(filas.map((f) => autorDe(f, nombres)).filter(Boolean))];
  const notas = filas.flatMap((f) =>
    (Array.isArray(f.variaciones) ? f.variaciones : [])
      .filter((v: Json) => v?.nombre || v?.valor)
      .map((v: Json) => `${f.sku}: ${[v.nombre, v.valor].filter(Boolean).join(" ")}`)
  );
  const texto = "Interdepósito cargado en Control de Depósito" +
    (autores.length ? ` por ${autores.join(", ")}` : "") +
    (notas.length ? `. Notas: ${notas.join(" · ")}` : "");
  return texto.slice(0, 500);
}

async function transferir(cuerpo: Json, auth: string) {
  const ids: string[] = Array.isArray(cuerpo?.ids) ? [...new Set<string>(cuerpo.ids.map(String))] : [];
  if (!ids.length || ids.length > MAX_IDS_TRANSFERIR || ids.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) {
    throw new ErrorMTR("validation", `Mandá entre 1 y ${MAX_IDS_TRANSFERIR} movimientos.`, 400);
  }

  // 1. Tomarlos: pasan a «enviando» solo los que están para mandar y que este usuario puede
  //    modificar (los suyos, o todos si es admin). Si otro pedido los tomó recién, acá no vuelven:
  //    así un movimiento no se manda dos veces a la vez.
  const hace = new Date(Date.now() - ESPERA_ENVIANDO_MS).toISOString();
  const q = new URLSearchParams({
    id: filtroIds(ids),
    mtr_transferencia_id: "is.null",
    or: `(mtr_estado.in.(pendiente,error),and(mtr_estado.eq.enviando,mtr_actualizado_en.lt.${hace}))`,
    select: COLUMNAS_MOVIMIENTO,
  });
  const tomados: Json[] = await sb(`stock_movimientos?${q}`, auth, {
    metodo: "PATCH",
    cuerpo: { mtr_estado: "enviando", mtr_actualizado_en: new Date().toISOString() },
  }) ?? [];

  const resultado = new Map<string, Json>(); // id → { estado, numero, mensaje }
  const avisos: string[] = [];
  const transferencias: Json[] = [];
  const anotarYGuardar = async (filas: Json[], cambios: Json) => {
    const aviso = await anotar(auth, filas.map((f) => f.id), cambios);
    if (aviso && !avisos.includes(aviso)) avisos.push(aviso);
    filas.forEach((f) =>
      resultado.set(f.id, {
        estado: cambios.mtr_estado,
        numero: cambios.mtr_transferencia_numero ?? null,
        mensaje: cambios.mtr_mensaje ?? null,
      })
    );
  };
  const fallo = (mensaje: string, incierto = false) => ({
    mtr_estado: "error",
    mtr_mensaje: mensaje.slice(0, 500),
    ...(incierto ? {} : { mtr_referencia: null }),
  });

  // 2. Los que ya se mandaron una vez y no se supo si llegaron: se le pregunta a MTR por su
  //    referencia. Lo que está en esa transferencia ya pasó; lo demás se manda de nuevo.
  const aMandar: Json[] = [];
  const porReferencia = new Map<string, Json[]>();
  tomados.forEach((f) => {
    if (!f.mtr_referencia) return aMandar.push(f);
    if (!porReferencia.has(f.mtr_referencia)) porReferencia.set(f.mtr_referencia, []);
    porReferencia.get(f.mtr_referencia)!.push(f);
  });
  for (const [referencia, filas] of porReferencia) {
    let tr: Json = null;
    try {
      const data = await mtr(`/stock/transferencias?referencia=${encodeURIComponent(referencia)}`);
      tr = (data?.results ?? []).find((t: Json) => t.referencia === referencia) ?? null;
    } catch (e) {
      if (!(e instanceof ErrorMTR)) throw e;
      await anotarYGuardar(filas, fallo(`No se pudo consultar a MTR si llegó (${e.message}). Probá de nuevo.`, true));
      continue;
    }
    if (!tr) {
      aMandar.push(...filas);
      continue;
    }
    if (tr.estado === "cancelada") {
      await anotarYGuardar(filas, fallo(
        `La transferencia ${tr.numero} se canceló en MTR. Si el movimiento es real, reintentalo; si no, eliminalo.`,
      ));
      continue;
    }
    const enTr = articulosDe(tr);
    const llegaron = filas.filter((f) => enTr.has(claveApi(idApiMTR(f.mtr_id))));
    if (llegaron.length) await anotarYGuardar(llegaron, anotacionTransferido(tr));
    aMandar.push(...filas.filter((f) => !llegaron.includes(f)));
  }

  // 3. Revisar y agrupar por par de depósitos
  const depositos: Json[] = await sb("stock_depositos_mtr?select=nombre,deposito_id", auth) ?? [];
  const depositoMtr = (nombre: unknown) =>
    depositos.find((d) => claveTexto(d.nombre) === claveTexto(nombre))?.deposito_id ?? null;
  const grupos = new Map<string, { origen: number; destino: number; filas: Json[] }>();
  for (const f of aMandar) {
    const origen = depositoMtr(f.deposito_origen);
    const destino = depositoMtr(f.deposito_destino);
    const api = idApiMTR(f.mtr_id);
    const cantidad = Number(f.cantidad);
    let problema = null;
    if (claveTexto(f.tipo) !== "interdeposito") problema = "No es un interdepósito.";
    else if (!origen || !destino || origen === destino) problema = "Uno de los depósitos no está en MTR.";
    else if (!api) problema = "Falta el artículo de MTR.";
    else if (!Number.isInteger(cantidad) || cantidad <= 0) problema = "La cantidad no es válida.";
    if (problema) {
      await anotarYGuardar([f], fallo(problema));
      continue;
    }
    const clave = `${origen}>${destino}`;
    if (!grupos.has(clave)) grupos.set(clave, { origen: origen!, destino: destino!, filas: [] });
    grupos.get(clave)!.filas.push(f);
  }

  // 4. Una transferencia por par de depósitos (de a 50 renglones). El mismo artículo en dos
  //    filas va en un solo renglón, con la suma.
  const nombres = grupos.size ? await nombresUsuarios(auth) : new Map<string, string>();
  let corte: ErrorMTR | null = null;
  for (const grupo of grupos.values()) {
    const renglones: { api: Json; cantidad: number; filas: Json[] }[] = [];
    const porArticulo = new Map<string, { api: Json; cantidad: number; filas: Json[] }>();
    grupo.filas.forEach((f) => {
      const api = idApiMTR(f.mtr_id);
      const clave = claveApi(api);
      if (!porArticulo.has(clave)) {
        const r = { api, cantidad: 0, filas: [] as Json[] };
        porArticulo.set(clave, r);
        renglones.push(r);
      }
      const r = porArticulo.get(clave)!;
      r.cantidad += Number(f.cantidad);
      r.filas.push(f);
    });

    for (let i = 0; i < renglones.length; i += TAM_LOTE) {
      const lote = renglones.slice(i, i + TAM_LOTE);
      const filasLote = lote.flatMap((r) => r.filas);
      if (corte) {
        await anotarYGuardar(filasLote, fallo(corte.message));
        continue;
      }
      // La referencia queda anotada ANTES de mandar: si la respuesta se pierde, al reintentar se
      // le pregunta a MTR por ella y no se mueve dos veces
      const referencia = `CD-${crypto.randomUUID()}`;
      const avisoRef = await anotar(auth, filasLote.map((f) => f.id), { mtr_referencia: referencia });
      if (avisoRef) {
        await anotarYGuardar(filasLote, fallo(`No se mandó: ${avisoRef}`));
        continue;
      }
      const pedido = {
        deposito_origen_id: grupo.origen,
        deposito_destino_id: grupo.destino,
        referencia,
        recibida: true,
        observacion: observacionTransferencia(filasLote, nombres),
        renglones: lote.map((r) => ({ ...r.api, cantidad: r.cantidad })),
      };

      let data: Json = null;
      try {
        data = await mtr("/stock/transferencias", { metodo: "POST", cuerpo: pedido, clave: referencia });
      } catch (e) {
        if (!(e instanceof ErrorMTR)) throw e;
        const rechazados: Json[] = Array.isArray(e.datos?.rechazados) ? e.datos.rechazados : [];
        if (e.http !== null && HTTP_SIN_MOVER.has(e.http)) {
          // MTR no movió nada: cada renglón con su motivo (o el general)
          for (const [j, r] of lote.entries()) {
            const rech = rechazados.find((x) => Number(x?.renglon) === j + 1);
            await anotarYGuardar(r.filas, fallo(rech?.mensaje || e.message));
          }
          if (ERRORES_DE_CUENTA.has(e.codigo) || e.codigo.startsWith("transferencias_")) corte = e;
        } else {
          // Se cortó o MTR falló: puede haber llegado. Queda la referencia para averiguarlo.
          await anotarYGuardar(
            filasLote,
            fallo(`No se sabe si llegó a MTR (${e.message}). Tocá «Reintentar»: si llegó, no se manda de nuevo.`, true),
          );
        }
        continue;
      }

      const tr = data?.transferencia ?? null;
      const rechazados: Json[] = Array.isArray(data?.rechazados) ? data.rechazados : [];
      const avisosMtr: string[] = Array.isArray(data?.avisos) ? data.avisos.map(String) : [];
      // Lo que entró: los renglones de la transferencia y, aparte, «renglones» de la respuesta
      // (número de renglón, artículo, cantidad y saldo que queda en el origen)
      const enTr = new Set([...articulosDe(tr), ...articulosDe({ renglones: data?.renglones })]);
      if (tr) {
        transferencias.push({
          id: tr.id,
          numero: tr.numero ?? null,
          estado: tr.estado ?? null,
          unidades: tr.unidades ?? null,
          ya_existia: data?.ya_existia === true,
          avisos: avisosMtr,
        });
      }
      for (const [j, r] of lote.entries()) {
        const rech = rechazados.find((x) => Number(x?.renglon) === j + 1);
        if (rech) await anotarYGuardar(r.filas, fallo(rech.mensaje || rech.error || "MTR rechazó este renglón."));
        else if (tr && enTr.has(claveApi(r.api))) await anotarYGuardar(r.filas, anotacionTransferido(tr, avisosMtr));
        else {
          await anotarYGuardar(
            r.filas,
            fallo("MTR no confirmó este renglón. Tocá «Reintentar»: si llegó, no se manda de nuevo.", true),
          );
        }
      }
    }
  }

  return {
    ok: true,
    movimientos: ids.map((id) => ({ id, ...(resultado.get(id) ?? { estado: null, omitido: true }) })),
    transferencias,
    aviso: avisos.length ? avisos.join(" ") : null,
  };
}

// Las últimas transferencias de MTR (para probar el token y ver cómo vienen)
async function listarTransferencias(cuerpo: Json) {
  const q = new URLSearchParams({ por_pagina: String(Math.min(Math.max(Number(cuerpo?.por_pagina) || 5, 1), 50)) });
  if (cuerpo?.referencia) q.set("referencia", String(cuerpo.referencia));
  if (cuerpo?.por_api === true) q.set("por_api", "true");
  const data = await mtr(`/stock/transferencias?${q}`);
  return { ok: true, transferencias: data?.results ?? [], hay_mas: data?.hay_mas ?? null };
}

// MTR dice qué haría con una transferencia, sin mover nada
async function probarTransferencia(cuerpo: Json) {
  const renglones: Json[] = Array.isArray(cuerpo?.renglones) ? cuerpo.renglones : [];
  const okRenglon = (r: Json) =>
    esEntero(r?.variante_id) !== esEntero(r?.producto_id) && esNumero(r?.cantidad) && r.cantidad > 0;
  if (!esEntero(cuerpo?.deposito_origen_id) || !esEntero(cuerpo?.deposito_destino_id) ||
      !renglones.length || renglones.length > TAM_LOTE || !renglones.every(okRenglon)) {
    throw new ErrorMTR("validation", "Faltan los depósitos o los renglones (hasta 50) están mal armados.", 400);
  }
  try {
    const data = await mtr("/stock/transferencias", {
      metodo: "POST",
      cuerpo: {
        deposito_origen_id: cuerpo.deposito_origen_id,
        deposito_destino_id: cuerpo.deposito_destino_id,
        recibida: true,
        dry_run: true,
        observacion: "Prueba de Control de Depósito (no mueve nada)",
        renglones: renglones.map((r) => ({
          ...(esEntero(r.variante_id) ? { variante_id: r.variante_id } : { producto_id: r.producto_id }),
          cantidad: r.cantidad,
        })),
      },
    });
    return { ok: true, respuesta: data };
  } catch (e) {
    if (!(e instanceof ErrorMTR) || e.http !== 422) throw e;
    return { ok: true, respuesta: e.datos, http: e.http };
  }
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
      message: "Tu usuario no tiene permiso de stock.",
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
      case "transferir":
        return responder(await transferir(cuerpo, auth));
      case "transferencias":
        return responder(await listarTransferencias(cuerpo));
      case "probar_transferencia":
        return responder(await probarTransferencia(cuerpo));
      default:
        return responder({ ok: false, error: "validation", message: "Acción desconocida." }, 400);
    }
  } catch (e) {
    if (e instanceof ErrorMTR) return responder({ ok: false, error: e.codigo, message: e.message }, e.status);
    console.error("[mtr-stock]", e);
    return responder({ ok: false, error: "internal_error", message: String(e) }, 500);
  }
});
