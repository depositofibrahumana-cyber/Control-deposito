/* ============================================================
   SUPABASE CLIENT - Deposito Fibra Fitness
   Proyecto: veexubtrpaplivoyuuli
   ============================================================ */

const SUPABASE_URL  = 'https://veexubtrpaplivoyuuli.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZlZXh1YnRycGFwbGl2b3l1dWxpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY0MzA4NzIsImV4cCI6MjA5MjAwNjg3Mn0.LYld-iKM_Mtn0YfO1omEfnsyRFG1btXQyAt5ctheP78';

// Estado de la sesión local
let currentSession = null;

// ─────────────────────────────────────────────
// Helper: llamada genérica a la REST API o AUTH de Supabase
// ─────────────────────────────────────────────
async function sbFetch(endpoint, options = {}) {
  const isAuth = endpoint.startsWith('auth/');
  const url = isAuth 
    ? `${SUPABASE_URL}/${endpoint}` 
    : `${SUPABASE_URL}/rest/v1/${endpoint}`;
    
  const token = currentSession ? currentSession.access_token : SUPABASE_ANON;
  
  const headers = {
    'Content-Type':  'application/json',
    'apikey':        SUPABASE_ANON,
    'Authorization': `Bearer ${token}`,
    ...(isAuth ? {} : { 'Prefer': 'return=representation' }),
    ...(options.headers || {})
  };

  console.log(`[Supabase Call] ${options.method || 'GET'} ${url}`);

  try {
    const res = await fetch(url, { ...options, headers });
    
    if (res.status === 401 && !isAuth) {
      // Token expirado o inválido: limpiar sesión y forzar relogin
      console.warn('Token expirado (401). Limpiando sesión...');
      await signOut();
      window.location.reload();
      return [];
    }

    if (!res.ok) {
      const text = await res.text();
      let errorMsg = text;
      try { 
        const json = JSON.parse(text);
        errorMsg = json.msg || json.message || json.error_description || text;
      } catch(e) {}
      throw new Error(`Supabase error [${res.status}]: ${errorMsg}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : [];
  } catch (err) {
    console.error('[Supabase Fetch Error]', err);
    if (err.message.includes('Failed to fetch')) {
      throw new Error('Error de conexión: No se pudo conectar con el servidor. Revisa tu conexión a internet.');
    }
    throw err;
  }
}

// ─────────────────────────────────────────────
// AUTHENTICATION
// ─────────────────────────────────────────────
async function signIn(email, password) {
  const data = await sbFetch('auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  currentSession = data;
  localStorage.setItem('sb_session', JSON.stringify(data));
  return data;
}

async function signOut() {
  currentSession = null;
  localStorage.removeItem('sb_session');
  // No necesitamos llamar al endpoint de logout necesariamente para limpiar localmente
}

async function getSession() {
  if (currentSession) return currentSession;
  const stored = localStorage.getItem('sb_session');
  if (stored) {
    currentSession = JSON.parse(stored);
    // TODO: Validar expiración si es necesario
    return currentSession;
  }
  return null;
}

// ─────────────────────────────────────────────
// PROFILES & PERMISSIONS
// ─────────────────────────────────────────────
async function getMyProfile() {
  const session = await getSession();
  if (!session) return null;
  const rows = await sbFetch(`profiles?id=eq.${session.user.id}`, { method: 'GET' });
  return rows[0] || null;
}

async function getAllProfiles() {
  return await sbFetch('profiles?order=email.asc', { method: 'GET' });
}

async function updateProfilePermissions(userId, patch) {
  return await sbFetch(`profiles?id=eq.${userId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  });
}

async function getProfileByEmail(email) {
  const rows = await sbFetch(`profiles?email=eq.${encodeURIComponent(email)}&limit=1`, { method: 'GET' });
  return rows[0] || null;
}

// Nombre de usuario de una cuenta (solo el admin). Vacío = sin definir.
async function updateNombreUsuario(userId, nombre) {
  const valor = (nombre || '').trim() || null;
  try {
    return await updateProfilePermissions(userId, { nombre_usuario: valor });
  } catch (err) {
    if (/profiles_nombre_usuario_unico|duplicate key/i.test(err.message)) {
      throw new Error(`El nombre de usuario "${valor}" ya lo usa otra cuenta`);
    }
    throw err;
  }
}

// { id → nombre visible } de todas las cuentas, para mostrar quién cargó cada
// movimiento. Usa la función nombres_usuarios() (ver supabase/migrations).
async function getNombresUsuarios() {
  const rows = await sbFetch('rpc/nombres_usuarios', { method: 'POST', body: '{}' });
  const mapa = {};
  (rows || []).forEach(r => { mapa[r.id] = r.nombre; });
  return mapa;
}

async function manageUser(action, userData) {
  // action: 'create', 'update', 'delete'
  // userData: { id, email, password, is_admin, ... }
  const session = await getSession();
  const token = session ? session.access_token : SUPABASE_ANON;
  
  const res = await fetch(`${SUPABASE_URL}/functions/v1/manage-users`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ action, ...userData })
  });
  
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Error gestionando usuario');
  return data;
}

// ─────────────────────────────────────────────
// DASHBOARD & JORNADAS
// ─────────────────────────────────────────────
async function getOrCreateJornada(targetDate = null) {
  const dateToFetch = targetDate || new Date().toISOString().slice(0, 10);
  const rows = await sbFetch(`jornadas?fecha=eq.${dateToFetch}&limit=1`, { method: 'GET' });
  if (rows.length > 0) return rows[0];

  try {
    const created = await sbFetch('jornadas', {
      method: 'POST',
      body: JSON.stringify({ fecha: dateToFetch })
    });
    return Array.isArray(created) ? created[0] : created;
  } catch (err) {
    // Si hubo una carrera y alguien más lo creó
    const rowsRetry = await sbFetch(`jornadas?fecha=eq.${dateToFetch}&limit=1`, { method: 'GET' });
    if (rowsRetry.length > 0) return rowsRetry[0];
    throw err;
  }
}

async function getDashboardData(targetDate = null) {
  const jornada = await getOrCreateJornada(targetDate);
  const detalles = await sbFetch(`movimientos_detalle?jornada_id=eq.${jornada.id}&order=creado_en.asc`, { method: 'GET' });
  return { jornada, detalles };
}

// ─────────────────────────────────────────────
// ENVÍOS: conteo en Drive + historial por día
// ─────────────────────────────────────────────
// Cuenta los envíos de una fecha ('AAAA-MM-DD'; null = hoy) en Drive. La Edge Function
// además guarda el conteo en envios_diarios (responde guardado: true).
async function contarEnviosDrive(date = null) {
  const token = currentSession ? currentSession.access_token : SUPABASE_ANON;
  const res = await fetch(`${SUPABASE_URL}/functions/v1/conteo-envios-drive`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(date ? { date } : {})
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Error en conteo de Drive');
  return data;
}

// Pedidos sumados por período. agrupar: 'day' | 'month' | 'year'; desde/hasta 'AAAA-MM-DD' o null.
// Cada fila: { periodo, dias (con envíos), flex, turbo, ..., total }.
async function getEnviosResumen(agrupar, desde = null, hasta = null) {
  return sbFetch('rpc/envios_resumen', {
    method: 'POST',
    body: JSON.stringify({ p_agrupar: agrupar, p_desde: desde, p_hasta: hasta })
  });
}

// Día con más pedidos del rango (null si no hay ninguno).
async function getMejorDiaEnvios(desde = null, hasta = null) {
  let q = 'envios_diarios?select=fecha,total&total=gt.0&order=total.desc,fecha.desc&limit=1';
  if (desde) q += `&fecha=gte.${desde}`;
  if (hasta) q += `&fecha=lte.${hasta}`;
  const rows = await sbFetch(q, { method: 'GET' });
  return rows[0] || null;
}

// Primera fecha guardada en el historial (null si está vacío).
async function getPrimeraFechaEnvios() {
  const rows = await sbFetch('envios_diarios?select=fecha&order=fecha.asc&limit=1', { method: 'GET' });
  return rows[0]?.fecha || null;
}

// Fechas guardadas en un rango y cuándo se contaron.
async function getConteosGuardados(desde, hasta) {
  return sbFetch(`envios_diarios?select=fecha,actualizado_en&fecha=gte.${desde}&fecha=lte.${hasta}`, { method: 'GET' });
}

async function updateJornada(jornadaId, patch) {
  const rows = await sbFetch(`jornadas?id=eq.${jornadaId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function insertMovimientosDetalle(jornadaId, detalles) {
  if (!detalles || detalles.length === 0) return [];
  await sbFetch(`movimientos_detalle?jornada_id=eq.${jornadaId}`, { method: 'DELETE', headers: { 'Prefer': '' } });
  const rows = detalles.map(d => ({
    jornada_id: jornadaId,
    item:       d.item,
    tipo:       d.tipo.toLowerCase().includes('interdeposito') ? 'Interdeposito' : 'Retiro',
    cantidad:   d.cantidad,
    deposito:   d.deposito
  }));
  return sbFetch('movimientos_detalle', { method: 'POST', body: JSON.stringify(rows) });
}

async function appendHistorial(tabla, jornadaId, horaLabel, total) {
  return sbFetch(tabla, { method: 'POST', body: JSON.stringify({ jornada_id: jornadaId, hora_label: horaLabel, total }) });
}

async function resetJornada(jornadaId) {
  await sbFetch(`movimientos_detalle?jornada_id=eq.${jornadaId}`, { method: 'DELETE', headers: { 'Prefer': '' } });
  await sbFetch(`historial_envios?jornada_id=eq.${jornadaId}`,    { method: 'DELETE', headers: { 'Prefer': '' } });
  await sbFetch(`historial_errores?jornada_id=eq.${jornadaId}`,   { method: 'DELETE', headers: { 'Prefer': '' } });
  return updateJornada(jornadaId, {
    colecta: 0, flex: 0, turbo: 0, andreani: 0,
    errores: 0, interdeposito: 0, retiros: 0, items_diferentes: 0
  });
}

async function resetMovimientos(jornadaId) {
  await sbFetch(`movimientos_detalle?jornada_id=eq.${jornadaId}`, { method: 'DELETE', headers: { 'Prefer': '' } });
  return updateJornada(jornadaId, { interdeposito: 0, retiros: 0, items_diferentes: 0 });
}

// ─────────────────────────────────────────────
// ADVANCED STOCK MANAGEMENT
// ─────────────────────────────────────────────
async function insertStockMovimiento(mov) {
  // mov: { sku, tipo, cantidad, deposito_origen, deposito_destino, variaciones, mtr_id? }
  // Devuelve [fila guardada]. mtr_id = artículo de MTR de un interdepósito que pasa a MTR
  // (solo se manda si viene: la columna existe desde 20261219_interdeposito_transferencias_mtr.sql).
  return await sbFetch('stock_movimientos', {
    method: 'POST',
    body: JSON.stringify({
      sku: mov.sku,
      tipo: mov.tipo,
      cantidad: parseInt(mov.cantidad),
      deposito_origen: mov.deposito_origen,
      deposito_destino: mov.deposito_destino,
      variaciones: mov.variaciones || [],
      creado_por: currentSession?.user?.id,
      ...(mov.mtr_id ? { mtr_id: mov.mtr_id } : {})
    })
  });
}

// Depósitos de la web que están en MTR (los interdepósitos entre ellos pasan a MTR).
// Sin la migración de transferencias, la tabla no existe: entonces ninguno.
async function getDepositosMTR() {
  try {
    return await sbFetch('stock_depositos_mtr?select=nombre,deposito_id,nombre_mtr', { method: 'GET' });
  } catch (err) {
    console.warn('Sin depósitos de MTR (¿falta la migración de transferencias?):', err.message);
    return [];
  }
}

// Interdepósitos que todavía no pasaron a MTR (falta, se están pasando o fallaron)
async function getInterdepositosSinPasarMTR() {
  return await sbFetch('stock_movimientos?mtr_estado=in.(pendiente,enviando,error)&order=fecha.asc&limit=200', { method: 'GET' });
}

// Pasa esos interdepósitos a MTR como transferencias (Edge Function mtr-stock, acción «transferir»).
// Devuelve { movimientos: [{ id, estado, numero, mensaje }], transferencias, aviso }.
async function transferirInterdepositosMTR(ids) {
  return await llamarMTR('transferir', { ids });
}

async function getMovimientosBySku(sku) {
  // Igualdad exacta: los SKU se guardan siempre en mayúsculas y sin espacios (lo hace
  // la app y lo exige la base). Con ilike, un código nuevo con _ o * se tomaría como comodín.
  return await sbFetch(`stock_movimientos?sku=eq.${encodeURIComponent(sku)}&order=fecha.desc`, { method: 'GET' });
}

// Tipos y depósitos de los últimos movimientos, para sugerirlos en el formulario de stock
async function getValoresUsadosStock(limit = 1000) {
  return await sbFetch(`stock_movimientos?select=tipo,deposito_origen,deposito_destino&order=fecha.desc&limit=${limit}`, { method: 'GET' });
}

async function getRecentStockMovements(limit = 20) {
  return await sbFetch(`stock_movimientos?order=fecha.desc&limit=${limit}`, { method: 'GET' });
}

// Interdepósitos desde una fecha (Date), para las métricas de stock.
// Trae solo las columnas que usan las métricas.
async function getInterdepositosDesde(desde) {
  const params = new URLSearchParams({
    tipo: 'eq.Interdeposito',
    fecha: `gte.${desde.toISOString()}`,
    select: 'sku,cantidad,fecha,deposito_origen,deposito_destino',
    order: 'fecha.desc'
  });
  return await sbFetch(`stock_movimientos?${params}`, { method: 'GET' });
}

// Elimina UN movimiento de stock. La regla (solo el que lo cargó o un admin)
// la hace cumplir la base con RLS; acá solo detectamos si no se borró nada.
async function deleteStockMovimiento(id) {
  // Con 'return=representation' Supabase devuelve las filas borradas.
  // Si RLS no lo permite, no da error: devuelve [] y la fila sigue ahí.
  const borradas = await sbFetch(`stock_movimientos?id=eq.${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
  return Array.isArray(borradas) && borradas.length > 0;
}

// Modifica UN movimiento de stock (lo usa el administrador desde "Última Actividad").
// La regla (solo el que lo cargó o un admin) la hace cumplir la base con RLS: si no
// lo permite, no da error, devuelve [] y la fila queda igual. El autor y la fecha
// no se tocan.
// Si el interdepósito ya pasó a MTR, solo se mandan las variaciones (mov.soloVariaciones):
// la base no deja cambiar lo que mueve stock.
async function updateStockMovimiento(id, mov) {
  const cambios = mov.soloVariaciones
    ? { variaciones: mov.variaciones || [] }
    : {
        sku: mov.sku,
        tipo: mov.tipo,
        cantidad: parseInt(mov.cantidad),
        deposito_origen: mov.deposito_origen,
        deposito_destino: mov.deposito_destino,
        variaciones: mov.variaciones || [],
        ...('mtr_id' in mov ? { mtr_id: mov.mtr_id } : {})
      };
  const editadas = await sbFetch(`stock_movimientos?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(cambios)
  });
  return Array.isArray(editadas) && editadas.length > 0;
}

async function truncateStockMovimientos() {
  // Supabase rechaza un DELETE sin WHERE ("DELETE requires a WHERE clause").
  // Este filtro (fecha nula o no nula) abarca todas las filas y cumple esa regla.
  return await sbFetch('stock_movimientos?or=(fecha.not.is.null,fecha.is.null)', {
    method: 'DELETE',
    headers: { 'Prefer': '' }
  });
}

// ─────────────────────────────────────────────
// CONTEO DE INVENTARIO (vista "Conteo")
// Tablas: inventarios, inventario_articulos (catálogo de MTR), inventario_conteos.
// Ver supabase/migrations/20261215_inventario_conteo.sql
// ─────────────────────────────────────────────

// Trae todas las filas de una consulta, de a páginas: Supabase corta cada respuesta
// en un máximo de filas (1000 por defecto). El endpoint tiene que traer un "order".
async function sbFetchTodo(endpoint, tam = 1000) {
  const sep = endpoint.includes('?') ? '&' : '?';
  const todo = [];
  for (let desde = 0; ; ) {
    const filas = await sbFetch(`${endpoint}${sep}limit=${tam}&offset=${desde}`, { method: 'GET' });
    if (!filas.length) return todo;
    todo.push(...filas);
    desde += filas.length;
  }
}

// El inventario abierto (hay uno solo a la vez) o null
async function getInventarioAbierto() {
  const rows = await sbFetch('inventarios?cerrado_en=is.null&order=creado_en.desc&limit=1', { method: 'GET' });
  return rows[0] || null;
}

async function crearInventario(nombre) {
  const rows = await sbFetch('inventarios', { method: 'POST', body: JSON.stringify({ nombre }) });
  return Array.isArray(rows) ? rows[0] : rows;
}

// Solo el admin (lo exige la base): si RLS no lo deja, no da error y devuelve [].
async function cerrarInventario(id) {
  const rows = await sbFetch(`inventarios?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ cerrado_en: new Date().toISOString() })
  });
  return Array.isArray(rows) && rows.length > 0;
}

// Catálogo completo de MTR (kits incluidos, marcados con lleva_stock = false)
async function getCatalogoInventario() {
  return sbFetchTodo('inventario_articulos?select=mtr_id,codigo,sku,producto,talle,color,tela,stock_mtr,lleva_stock,orden,actualizado_en&order=orden.asc,mtr_id.asc');
}

// Alta o actualización del catálogo con las filas de la planilla de MTR (por ID)
// (de a lotes, varios a la vez: la planilla tiene más de 3000 filas)
async function guardarCatalogoInventario(articulos, tamLote = 500) {
  const lotes = [];
  for (let i = 0; i < articulos.length; i += tamLote) lotes.push(articulos.slice(i, i + tamLote));
  await Promise.all(lotes.map(lote => sbFetch('inventario_articulos?on_conflict=mtr_id', {
    method: 'POST',
    headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(lote)
  })));
}

async function getConteosInventario(inventarioId) {
  return sbFetchTodo(`inventario_conteos?inventario_id=eq.${encodeURIComponent(inventarioId)}` +
    '&select=id,mtr_id,sector,cantidad,creado_por,actualizado_en,subido_en,subido_cantidad&order=id.asc');
}

// Guarda lo contado de varios artículos en un sector. Si el artículo ya tenía un
// conteo en ese sector, se reemplaza (no se suma). filas: [{ mtr_id, cantidad }]
async function guardarConteos(inventarioId, sector, filas) {
  return guardarConteosVarios(inventarioId, filas.map(f => ({ ...f, sector })));
}

// Lo mismo con artículos de distintos sectores, en un solo pedido: se guarda todo o nada
// (lo usa «Cargar desde WhatsApp»). filas: [{ mtr_id, sector, cantidad }], sin repetir artículo y sector.
async function guardarConteosVarios(inventarioId, filas) {
  if (!filas.length) return [];
  return sbFetch('inventario_conteos?on_conflict=inventario_id,mtr_id,sector', {
    method: 'POST',
    headers: { 'Prefer': 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(filas.map(f => ({
      inventario_id: inventarioId, mtr_id: f.mtr_id, sector: f.sector, cantidad: f.cantidad
    })))
  });
}

// Pasa todo lo contado en un sector a otro nombre; si ese sector ya existe se juntan y los
// artículos repetidos se suman. No los deja pendientes de subir (migración 20261216).
// Devuelve { movidos, sumados }.
async function cambiarSectorConteos(inventarioId, de, a) {
  return sbFetch('rpc/inventario_cambiar_sector', {
    method: 'POST',
    body: JSON.stringify({ p_inventario: inventarioId, p_de: de, p_a: a })
  });
}

async function borrarConteos(ids) {
  if (!ids.length) return [];
  return sbFetch(`inventario_conteos?id=in.(${ids.map(encodeURIComponent).join(',')})`, { method: 'DELETE' });
}

// Marca como subidos a MTR los conteos de esos artículos cambiados hasta "hasta"
// (ISO). Lo cargado o editado después sigue pendiente. Devuelve cuántos marcó.
async function marcarConteosSubidos(inventarioId, mtrIds, hasta) {
  return sbFetch('rpc/inventario_marcar_subidos', {
    method: 'POST',
    body: JSON.stringify({ p_inventario: inventarioId, p_mtr_ids: mtrIds, p_hasta: hasta })
  });
}

// ── Historial de conteos (migración 20261217_inventario_historial.sql) ──

// Todos los inventarios (el abierto y los terminados), del más nuevo al más viejo
async function getInventarios() {
  return sbFetchTodo('inventarios?select=id,nombre,creado_en,cerrado_en&order=creado_en.desc,id.asc');
}

// Filtro "in" de PostgREST con cada valor entre comillas (por si alguno trae coma o paréntesis)
const filtroEnLista = valores => `in.(${valores.map(v => encodeURIComponent(`"${String(v).replace(/"/g, '')}"`)).join(',')})`;

// Lo contado de esos artículos en todos los inventarios: lo último de cada sector
async function getConteosDeArticulos(mtrIds) {
  if (!mtrIds.length) return [];
  return sbFetchTodo(`inventario_conteos?mtr_id=${filtroEnLista(mtrIds)}` +
    '&select=id,inventario_id,mtr_id,sector,cantidad,creado_por,actualizado_en,subido_en,subido_cantidad&order=id.asc');
}

// Cada carga, corrección, borrado o cambio de sector de esos artículos, en orden
async function getHistorialDeArticulos(mtrIds) {
  if (!mtrIds.length) return [];
  return sbFetchTodo(`inventario_conteos_historial?mtr_id=${filtroEnLista(mtrIds)}` +
    '&select=id,inventario_id,conteo_id,mtr_id,accion,sector,cantidad,sector_antes,cantidad_antes,hecho_por,hecho_en&order=id.asc');
}

// ─────────────────────────────────────────────
// API DE MTR (Edge Function mtr-stock)
// ─────────────────────────────────────────────
// El token de MTR vive en Supabase y nunca llega al navegador. Si algo falla tira un Error con
// .codigo: el de MTR (invalid, insufficient_scope, ajuste_stock_apagado…) o el de la función
// (sin_token, sin_permiso, sin_funcion = la función todavía no está instalada).
async function llamarMTR(accion, datos = {}) {
  const token = currentSession ? currentSession.access_token : SUPABASE_ANON;
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/mtr-stock`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'apikey': SUPABASE_ANON, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accion, ...datos })
    });
  } catch (err) {
    // Si la función no existe, Supabase rechaza la consulta previa del navegador (CORS) y parece un
    // corte de red. Un GET simple (sin consulta previa) dice si es eso: responde 404.
    const sonda = await fetch(`${SUPABASE_URL}/functions/v1/mtr-stock`).catch(() => null);
    if (sonda?.status === 404) {
      throw Object.assign(new Error('La conexión con MTR todavía no está instalada en Supabase (función mtr-stock).'), { codigo: 'sin_funcion' });
    }
    throw Object.assign(new Error('No se pudo conectar con el servidor. Revisá la conexión a internet.'), { codigo: 'sin_conexion' });
  }
  let data = null;
  try { data = await res.json(); } catch (err) { /* respuesta vacía o que no es JSON */ }
  if (res.status === 404 && !data?.ok && (data?.code === 'NOT_FOUND' || !data?.error)) {
    throw Object.assign(new Error('La conexión con MTR todavía no está instalada en Supabase (función mtr-stock).'), { codigo: 'sin_funcion' });
  }
  if (res.status === 401 && data?.ok !== false) {
    // Lo corta Supabase antes de llegar a la función: la sesión venció o no es válida
    throw Object.assign(new Error('Tu sesión venció. Volvé a iniciar sesión y probá de nuevo.'), { codigo: 'sesion_vencida' });
  }
  if (!res.ok || data?.ok === false) {
    throw Object.assign(new Error(data?.message || data?.msg || `Error ${res.status} en la conexión con MTR`),
      { codigo: data?.error || `http_${res.status}` });
  }
  return data;
}

// Lo que la web ya subió a MTR por la API en este inventario (para no contar esos ajustes como ventas)
async function getAjustesMTR(inventarioId) {
  return sbFetchTodo(`inventario_ajustes_mtr?inventario_id=eq.${inventarioId}&select=mtr_id,deposito_id,movimiento_id,estado,diferencia,mensaje,creado_en&order=id.asc`);
}
