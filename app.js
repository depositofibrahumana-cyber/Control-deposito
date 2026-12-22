/* ============================================================
   APP.JS — Control de Depósito Fibra Fitness
   Backend: Supabase (veexubtrpaplivoyuuli)
   ============================================================ */

// Estado en memoria
// envios: se cuentan EN VIVO desde Google Drive (Edge Function conteo-envios-drive).
//   - logistica: Flex / Turbo / Manuales  (carpeta "Logisitica Caminos")
//   - otros:     Colecta / Transporte / Local / Andreani
let appData = {
  envios:      { flex: 0, turbo: 0, manuales: 0, colecta: 0, transporte: 0, local: 0, andreani: 0 },
  errores:     { informados: 0 },
  movimientos: { interdeposito: 0, retiros: 0, itemsDiferentes: 0, detalles: [] },
  driveError:  null
};

let currentUser = null;
let currentProfile = null;

// Referencia a la jornada activa de Supabase
let jornadaActual = null;

// ─────────────────────────────────────────────
// Sincronizar datos desde Supabase → appData
// ─────────────────────────────────────────────
async function syncFromSupabase(targetDate = null) {
  try {
    const { jornada, detalles } = await getDashboardData(targetDate);
    jornadaActual = jornada;

    // Los envíos ya NO salen de la jornada: se cuentan en vivo desde Drive
    // (ver cargarConteoDrive). Aquí solo traemos errores y movimientos internos.
    appData.errores.informados  = jornada.errores;
    appData.movimientos.interdeposito   = jornada.interdeposito;
    appData.movimientos.retiros         = jornada.retiros;
    appData.movimientos.itemsDiferentes = jornada.items_diferentes;
    appData.movimientos.detalles = detalles.map(d => ({
      item:     d.item,
      tipo:     d.tipo,
      cantidad: d.cantidad,
      deposito: d.deposito
    }));

    return true;
  } catch (err) {
    console.error('Error sincronizando desde Supabase:', err);
    showToast('⚠️ Error de DB: ' + (err.message || 'Desconocido'), 'error');
    return false;
  }
}

// ─────────────────────────────────────────────
// Conteo de envíos EN VIVO desde Google Drive
// (Edge Function: conteo-envios-drive)
//   Regla: carpeta con fotos → nº de archivos;
//          carpeta solo PDF   → nº de páginas.
// ─────────────────────────────────────────────
async function cargarConteoDrive(targetDate = null) {
  const date = targetDate || document.getElementById('dashboard-date')?.value || null;
  try {
    // La Edge Function también guarda el conteo en envios_diarios (gráfico "Pedidos por día")
    const data = await contarEnviosDrive(date);

    const lc = data.logistica_caminos || {};
    appData.envios = {
      flex:       lc.flex     || 0,
      turbo:      lc.turbo    || 0,
      manuales:   lc.manuales || 0,
      colecta:    data.colecta    || 0,
      transporte: data.transporte || 0,
      local:      data.local      || 0,
      andreani:   data.andreani   || 0
    };
    appData.driveError = null;
    return true;
  } catch (err) {
    console.error('Error contando desde Drive:', err);
    appData.driveError = err.message || 'Error desconocido';
    // Dejamos los envíos en 0 pero no rompemos el resto del dashboard.
    appData.envios = { flex: 0, turbo: 0, manuales: 0, colecta: 0, transporte: 0, local: 0, andreani: 0 };
    return false;
  }
}

/* ==================================
  CLIENTE API (Supabase Integration)
===================================== */
class ApiClient {
  static async getDashboard(targetDate = null) {
    await syncFromSupabase(targetDate);   // errores + movimientos internos
    await cargarConteoDrive(targetDate);  // envíos en vivo desde Drive
    return { success: true, data: JSON.parse(JSON.stringify(appData)) };
  }

  static async submitMovimiento(movimiento) {
    if (!currentProfile?.permiso_carga_manual) return { success: false, message: 'No tienes permiso para esta acción.' };
    if (!jornadaActual) await syncFromSupabase();
    try {
      const cant = parseInt(movimiento.cantidad) || 0;
      const patch = {};
      if      (movimiento.tipo === 'colecta')  patch.colecta  = (jornadaActual.colecta  || 0) + cant;
      else if (movimiento.tipo === 'flex')     patch.flex     = (jornadaActual.flex     || 0) + cant;
      else if (movimiento.tipo === 'turbo')    patch.turbo    = (jornadaActual.turbo    || 0) + cant;
      else if (movimiento.tipo === 'andreani') patch.andreani = (jornadaActual.andreani || 0) + cant;
      else if (movimiento.tipo === 'errores')  patch.errores  = (jornadaActual.errores  || 0) + cant;

      jornadaActual = await updateJornada(jornadaActual.id, patch);
      await syncFromSupabase();
      return { success: true, message: `✅ Sincronizado: +${cant} ${movimiento.tipo}.` };
    } catch (err) {
      return { success: false, message: `Error: ${err.message}` };
    }
  }

  static async resetData() {
    if (!currentProfile?.is_admin && !currentProfile?.permiso_reinicio_metricas) return { success: false, message: 'Acceso denegado.' };
    if (!jornadaActual) await syncFromSupabase();
    try {
      await resetJornada(jornadaActual.id);
      await syncFromSupabase();
      return { success: true, message: '🔄 Contadores reiniciados.' };
    } catch (err) {
      return { success: false, message: `Error: ${err.message}` };
    }
  }

  static async uploadData(file, parsedData = null) {
    if (!currentProfile?.permiso_carga_trabajo) return { success: false, message: 'Sin permiso para cargar jornada.' };
    if (!jornadaActual) await syncFromSupabase();
    try {
      if (!parsedData) return { success: true, message: 'Procesamiento alternativo completado.' };

      const patch = {};
      if (parsedData.colecta  !== null) patch.colecta  = parsedData.colecta;
      if (parsedData.flex     !== null) patch.flex     = parsedData.flex;
      if (parsedData.turbo    !== null) patch.turbo    = parsedData.turbo;
      if (parsedData.andreani !== null) patch.andreani = parsedData.andreani;
      if (parsedData.errores  !== null) patch.errores  = parsedData.errores;

      if (parsedData.hasMovimientos && parsedData.movimientos) {
        patch.interdeposito   = parsedData.movimientos.interdeposito || 0;
        patch.retiros         = parsedData.movimientos.retiros       || 0;
        patch.items_diferentes = parsedData.movimientos.items.size   || 0;
        await insertMovimientosDetalle(jornadaActual.id, parsedData.movimientos.detalles);
      }

      const totalEnvios = (parsedData.colecta || 0) + (parsedData.flex || 0) + (parsedData.turbo || 0) + (parsedData.andreani || 0);
      const horaLabel = new Date().getHours() + 'h';
      await appendHistorial('historial_envios',  jornadaActual.id, horaLabel, totalEnvios);
      await appendHistorial('historial_errores', jornadaActual.id, horaLabel, parsedData.errores || 0);

      jornadaActual = await updateJornada(jornadaActual.id, patch);
      await syncFromSupabase();
      return { success: true, message: '📦 Datos guardados en Supabase.' };
    } catch (err) {
      return { success: false, message: `Error: ${err.message}` };
    }
  }
}

async function syncDrive(isAuto = false) {
  if (!currentProfile?.is_admin && !currentProfile?.permiso_carga_trabajo) {
    if (isAuto !== true) showToast('Sin permisos para sincronizar Drive.', 'error');
    return;
  }

  const syncBtn = document.querySelector('button[onclick="syncDrive()"]');
  const original = syncBtn?.innerHTML;
  if (!isAuto) {
    showToast('Contando envíos desde Google Drive...', 'info');
    if (syncBtn) {
      syncBtn.disabled = true;
      syncBtn.classList.add('syncing');
      syncBtn.innerHTML = '⚡ Sincronizando...';
    }
  }

  const activeDate = document.getElementById('dashboard-date')?.value;
  const startTime = Date.now();

  try {
    const res = await ApiClient.getDashboard(activeDate);
    if (res.success) updateDashboardUI(res.data);

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`Sync completed in ${duration}s`);

    if (appData.driveError) {
      if (!isAuto) showToast('⚠️ No se pudo contar Drive: ' + appData.driveError, 'error');
    } else if (!isAuto) {
      showToast(`Envíos actualizados desde Drive (${duration}s)`, 'success');
    }
  } catch (err) {
    console.error('Error Drive Sync:', err);
    if (!isAuto) showToast('⚠️ Error: ' + err.message, 'error');
  } finally {
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.classList.remove('syncing');
      syncBtn.innerHTML = original || '☁️ Sincronizar pedidos';
    }
  }
}

/* ==================================
  AUTH & SESSION MANAGEMENT
==================================== */
async function checkAuth() {
  try {
    const session = await getSession();
    const overlay = document.getElementById('view-login');
    
    if (session) {
      console.log('Sesión activa:', session.user.email);
      currentUser = session.user;
      
      try {
        currentProfile = await getMyProfile();
        console.log('Perfil cargado:', currentProfile);
      } catch (pErr) {
        console.error('Error cargando perfil:', pErr);
        alert('Error fatal cargando permisos del perfil: ' + pErr.message + '\nContacta al soporte.');
      }
      
      if (overlay) overlay.classList.add('hidden');
      applyPermissions();
      initDashboard();
    } else {
      console.log('Sin sesión activa');
      if (overlay) overlay.classList.remove('hidden');
    }
  } catch (err) {
    console.error('Error en checkAuth:', err);
  }
}

function applyPermissions() {
  const adminTools = document.getElementById('admin-tools');
  if (adminTools) {
    if (currentProfile?.is_admin) adminTools.classList.remove('hidden');
    else adminTools.classList.add('hidden');
  }

  document.querySelectorAll('.auth-required').forEach(btn => {
    if (!currentProfile) {
      // Si no hay perfil, ocultamos todo EXCEPTO cerrar sesión
      if (!btn.innerText.includes('Cerrar Sesión') && !btn.innerText.includes('Dashboard')) {
         btn.classList.add('hidden');
      }
      return;
    }
    const perm = btn.getAttribute('data-perm');
    if (!perm || perm === 'any') return;
    
    let hasPerm = true;
    if (perm === 'stock' && !currentProfile.permiso_stock) hasPerm = false;
    else if (perm === 'carga_trabajo' && !currentProfile.permiso_carga_trabajo) hasPerm = false;
    else if (perm === 'carga_manual' && !currentProfile.permiso_carga_manual) hasPerm = false;
    
    if (!hasPerm) btn.classList.add('hidden');
    else btn.classList.remove('hidden');
  });
}

async function handleLogout() {
  await signOut();
  window.location.reload();
}

/* ==================================
  UI CORE & CHARTJS
===================================== */
Chart.defaults.color = '#9C9C9C';
Chart.defaults.font.family = "'DM Sans', sans-serif";

/* ==================================
  PEDIDOS POR DÍA (gráfico temporal)
  Lee la tabla envios_diarios, que llena la Edge Function conteo-envios-drive cada vez
  que cuenta una fecha (el dashboard lo hace al abrir una fecha y en cada refresco).
  Vistas: 'day' = los días de un mes · 'month' = los meses de un año · 'year' = todos los años.
===================================== */

// Canales en el orden en que se apilan (de abajo hacia arriba). Los colores son una paleta
// categórica validada para daltonismo EN ESTE ORDEN: si se reordena, volver a validarla.
const CANALES = [
  { key: 'flex',       label: 'Flex',       color: '#2a78d6' },
  { key: 'turbo',      label: 'Turbo',      color: '#eb6834' },
  { key: 'manuales',   label: 'Manuales',   color: '#1baf7a' },
  { key: 'colecta',    label: 'Colecta',    color: '#eda100' },
  { key: 'transporte', label: 'Transporte', color: '#e87ba4' },
  { key: 'local',      label: 'Local',      color: '#008300' },
  { key: 'andreani',   label: 'Andreani',   color: '#6250d6' }
];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// Días anteriores a hoy que se vuelven a contar si quedaron incompletos (ver completarHistorialReciente)
const HIST_DIAS_A_COMPLETAR = 10;

let myChartHistorial = null;
let histVista = { agrupar: 'day', ref: null }; // ref: 'AAAA-MM-01' (vista día) o 'AAAA-01-01' (vista mes)
let histBuckets = [];        // columnas del gráfico: { clave, label, titulo }
let histPrimeraFecha = null; // primera fecha del historial (no se navega antes)
let histFechaSeguida = null; // fecha del dashboard que el gráfico ya siguió
let histPedido = 0;          // descarta respuestas de un período que ya no se ve

const fmtNum = n => Number(n || 0).toLocaleString('es-AR');
const pad2 = n => String(n).padStart(2, '0');
const capitalizar = t => t.charAt(0).toUpperCase() + t.slice(1);
const fechaDe = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const sumarDias = (iso, n) => { const d = fechaDe(iso); d.setDate(d.getDate() + n); return diaLocal(d); };

// Período que muestra la vista: { desde, hasta } ('AAAA-MM-DD'; null = sin límite)
function rangoHistorial(v) {
  const [y, m] = v.ref.split('-').map(Number);
  if (v.agrupar === 'day') {
    return { desde: `${y}-${pad2(m)}-01`, hasta: `${y}-${pad2(m)}-${pad2(new Date(y, m, 0).getDate())}` };
  }
  if (v.agrupar === 'month') return { desde: `${y}-01-01`, hasta: `${y}-12-31` };
  return { desde: null, hasta: null };
}

// Vista que contiene una fecha, con la agrupación dada
function vistaPara(agrupar, iso) {
  if (agrupar === 'day')   return { agrupar, ref: `${iso.slice(0, 7)}-01` };
  if (agrupar === 'month') return { agrupar, ref: `${iso.slice(0, 4)}-01-01` };
  return { agrupar, ref: iso };
}

function vistaIncluye(v, iso) {
  const { desde, hasta } = rangoHistorial(v);
  return (!desde || iso >= desde) && (!hasta || iso <= hasta);
}

// Vista anterior / siguiente (día → mes a mes; mes → año a año)
function vistaVecina(v, paso) {
  const [y, m] = v.ref.split('-').map(Number);
  if (v.agrupar === 'day') return { ...v, ref: diaLocal(new Date(y, m - 1 + paso, 1)) };
  return { ...v, ref: `${y + paso}-01-01` };
}

// Columna que corresponde a la fecha elegida en el dashboard (se resalta en el eje)
function claveSeleccionada() {
  const f = document.getElementById('dashboard-date')?.value;
  if (!f) return null;
  if (histVista.agrupar === 'day') return f;
  if (histVista.agrupar === 'month') return `${f.slice(0, 7)}-01`;
  return `${f.slice(0, 4)}-01-01`;
}

// Columnas del gráfico: todos los días del mes, los 12 meses o los años con datos
function bucketsHistorial(v, filas) {
  const [y, m] = v.ref.split('-').map(Number);
  if (v.agrupar === 'day') {
    return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => {
      const clave = `${y}-${pad2(m)}-${pad2(i + 1)}`;
      const titulo = fechaDe(clave).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
      return { clave, label: String(i + 1), titulo: capitalizar(titulo) };
    });
  }
  if (v.agrupar === 'month') {
    return MESES.map((mes, i) => ({
      clave: `${y}-${pad2(i + 1)}-01`,
      label: capitalizar(mes.slice(0, 3)),
      titulo: `${capitalizar(mes)} ${y}`
    }));
  }
  const anioActual = new Date().getFullYear();
  const primero = filas.length ? Number(filas[0].periodo.slice(0, 4)) : anioActual;
  return Array.from({ length: anioActual - primero + 1 }, (_, i) => {
    const anio = primero + i;
    return { clave: `${anio}-01-01`, label: String(anio), titulo: String(anio) };
  });
}

// El segmento visible más alto de cada columna lleva las puntas redondeadas
function esTopeDeLaPila(ctx) {
  const { chart, dataIndex, datasetIndex } = ctx;
  for (let j = chart.data.datasets.length - 1; j >= 0; j--) {
    if (!chart.isDatasetVisible(j)) continue;
    if (chart.data.datasets[j].data[dataIndex] > 0) return j === datasetIndex;
  }
  return false;
}

// Columna bajo el puntero (toda la columna es zona de click, no solo la barra)
function bucketEnEvento(evt, chart) {
  const idx = chart.getElementsAtEventForMode(evt, 'index', { intersect: false }, false)[0]?.index;
  return histBuckets[idx] || null;
}

function initHistorial() {
  const sinAnimacion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esSeleccionada = ctx => histBuckets[ctx.index]?.clave === claveSeleccionada();

  myChartHistorial = new Chart(document.getElementById('historialChart').getContext('2d'), {
    type: 'bar',
    data: {
      labels: [],
      datasets: CANALES.map(c => ({
        label: c.label,
        data: [],
        backgroundColor: c.color,
        hoverBackgroundColor: c.color + 'CC',
        // 2px de fondo entre segmentos apilados (separan sin dibujar bordes de color)
        borderColor: '#FFFFFF',
        borderWidth: { top: 2, right: 0, bottom: 0, left: 0 },
        borderRadius: ctx => (esTopeDeLaPila(ctx) ? { topLeft: 4, topRight: 4 } : 0),
        maxBarThickness: 24,
        categoryPercentage: 0.8,
        barPercentage: 0.9
      }))
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: sinAnimacion ? false : { duration: 300 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          align: 'start',
          labels: {
            usePointStyle: true,
            pointStyle: 'rectRounded',
            boxWidth: 10,
            boxHeight: 10,
            padding: 14,
            color: '#6B6B6B',
            font: { size: 12 }
          },
          onHover: e => { e.native.target.style.cursor = 'pointer'; },
          onLeave: e => { e.native.target.style.cursor = 'default'; }
        },
        tooltip: {
          backgroundColor: '#0A0A0A',
          padding: 10,
          boxPadding: 6,
          usePointStyle: true,
          titleFont: { weight: '600' },
          footerFont: { weight: '600' },
          itemSort: (a, b) => b.datasetIndex - a.datasetIndex, // mismo orden que la pila
          filter: item => item.parsed.y > 0,
          callbacks: {
            // Sin envíos en esa columna: sin tooltip (título y pie vacíos no se dibujan)
            title: items => (items.length ? histBuckets[items[0].dataIndex]?.titulo || '' : ''),
            label: item => ` ${fmtNum(item.parsed.y)}  ${item.dataset.label}`,
            labelPointStyle: () => ({ pointStyle: 'line', rotation: 0 }),
            labelColor: item => ({
              borderColor: item.dataset.backgroundColor,
              backgroundColor: item.dataset.backgroundColor,
              borderWidth: 3
            }),
            footer: items => (items.length ? `Total: ${fmtNum(items.reduce((a, i) => a + i.parsed.y, 0))}` : '')
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          border: { color: '#E8E8EC' },
          ticks: {
            maxRotation: 0,
            autoSkipPadding: 6,
            color: ctx => (esSeleccionada(ctx) ? '#0A0A0A' : '#9C9C9C'),
            font: ctx => ({ weight: esSeleccionada(ctx) ? '700' : '400' })
          }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          border: { display: false },
          grid: { color: '#F0F0F2' },
          ticks: {
            precision: 0,
            maxTicksLimit: 6,
            callback: v => (v >= 10000 ? Number(v).toLocaleString('es-AR', { notation: 'compact' }) : fmtNum(v))
          }
        }
      },
      // Tocar una columna: día → abre ese día en el dashboard; mes → sus días; año → sus meses
      onClick: (evt, _els, chart) => {
        const b = bucketEnEvento(evt, chart);
        if (!b) return;
        if (histVista.agrupar === 'day') {
          const input = document.getElementById('dashboard-date');
          if (b.clave > diaLocal(new Date()) || !input || input.value === b.clave) return;
          input.value = b.clave;
          chart.update('none'); // resalta el día ya, sin esperar el conteo de Drive
          input.dispatchEvent(new Event('change'));
        } else {
          histVista = vistaPara(histVista.agrupar === 'year' ? 'month' : 'day', b.clave);
          cargarHistorial();
        }
      },
      onHover: (evt, _els, chart) => {
        const b = bucketEnEvento(evt, chart);
        const clickeable = b && !(histVista.agrupar === 'day' && b.clave > diaLocal(new Date()));
        evt.native.target.style.cursor = clickeable ? 'pointer' : 'default';
      }
    }
  });

  document.querySelectorAll('.segmented-btn[data-agrupar]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.agrupar === histVista.agrupar) return;
      const fecha = document.getElementById('dashboard-date')?.value || diaLocal(new Date());
      histVista = vistaPara(btn.dataset.agrupar, fecha);
      cargarHistorial();
    });
  });
  document.getElementById('hist-anterior').addEventListener('click', () => {
    histVista = vistaVecina(histVista, -1);
    cargarHistorial();
  });
  document.getElementById('hist-siguiente').addEventListener('click', () => {
    histVista = vistaVecina(histVista, 1);
    cargarHistorial();
  });

  getPrimeraFechaEnvios()
    .then(f => { histPrimeraFecha = f; actualizarNavHistorial(); })
    .catch(() => {});
}

// Se llama después de cada carga del dashboard. Si cambió la fecha elegida, el gráfico
// salta al período que la contiene; si no, se refresca sin animación cuando la incluye
// (su conteo se acaba de guardar). Así el refresco periódico no le cambia el período a
// quien está mirando otro mes.
function seguirFechaEnHistorial() {
  if (!myChartHistorial) return;
  const fecha = document.getElementById('dashboard-date')?.value || diaLocal(new Date());
  if (fecha !== histFechaSeguida) {
    histFechaSeguida = fecha;
    const v = vistaPara(histVista.agrupar, fecha);
    if (!histVista.ref || (histVista.agrupar !== 'year' && v.ref !== histVista.ref)) {
      histVista = v;
      cargarHistorial();
      return;
    }
  }
  if (vistaIncluye(histVista, fecha)) cargarHistorial({ silencioso: true });
}

async function cargarHistorial({ silencioso = false } = {}) {
  if (!myChartHistorial || !histVista.ref) return;
  const pedido = ++histPedido;
  const v = { ...histVista };
  const { desde, hasta } = rangoHistorial(v);
  const box = document.getElementById('hist-chart-box');
  actualizarNavHistorial();
  if (!silencioso) box.classList.add('cargando');
  try {
    const [filas, mejor] = await Promise.all([
      getEnviosResumen(v.agrupar, desde, hasta),
      getMejorDiaEnvios(desde, hasta)
    ]);
    if (pedido !== histPedido) return; // ya se pidió otro período
    renderHistorial(v, filas, mejor, silencioso);
  } catch (err) {
    if (pedido !== histPedido) return;
    console.error('Error cargando pedidos por día:', err);
    if (!silencioso) showToast('⚠️ No se pudo cargar el historial de pedidos: ' + err.message, 'error');
  } finally {
    if (pedido === histPedido) box.classList.remove('cargando');
  }
}

function actualizarNavHistorial() {
  const v = histVista;
  if (!v.ref) return;
  const [y, m] = v.ref.split('-').map(Number);
  document.getElementById('hist-periodo').textContent =
    v.agrupar === 'day' ? `${capitalizar(MESES[m - 1])} ${y}`
      : v.agrupar === 'month' ? String(y) : 'Todos los años';

  document.querySelectorAll('.segmented-btn[data-agrupar]').forEach(btn => {
    const activo = btn.dataset.agrupar === v.agrupar;
    btn.classList.toggle('active', activo);
    btn.setAttribute('aria-pressed', String(activo));
  });

  const anterior = document.getElementById('hist-anterior');
  const siguiente = document.getElementById('hist-siguiente');
  const enAnios = v.agrupar === 'year';
  anterior.classList.toggle('hidden', enAnios);
  siguiente.classList.toggle('hidden', enAnios);
  if (enAnios) return;
  anterior.disabled = !!histPrimeraFecha && rangoHistorial(vistaVecina(v, -1)).hasta < histPrimeraFecha;
  siguiente.disabled = rangoHistorial(vistaVecina(v, 1)).desde > diaLocal(new Date());
}

function renderHistorial(v, filas, mejor, silencioso) {
  const porClave = new Map(filas.map(f => [f.periodo, f]));
  histBuckets = bucketsHistorial(v, filas);

  const chart = myChartHistorial;
  chart.data.labels = histBuckets.map(b => b.label);
  CANALES.forEach((c, i) => {
    // Sin fila = ese día/mes no tiene conteo guardado: sin barra (no es lo mismo que 0)
    chart.data.datasets[i].data = histBuckets.map(b => {
      const f = porClave.get(b.clave);
      return f ? Number(f[c.key]) : null;
    });
  });
  chart.update(silencioso ? 'none' : undefined);

  const total = filas.reduce((a, f) => a + Number(f.total), 0);
  const dias = filas.reduce((a, f) => a + Number(f.dias), 0);
  document.getElementById('hist-total').textContent = fmtNum(total);
  document.getElementById('hist-promedio').textContent = dias ? fmtNum(Math.round(total / dias)) : '—';
  document.getElementById('hist-promedio-nota').textContent =
    dias ? `${fmtNum(dias)} ${dias === 1 ? 'día' : 'días'} con envíos` : '';
  document.getElementById('hist-mejor').textContent = mejor ? fmtNum(mejor.total) : '—';
  document.getElementById('hist-mejor-fecha').textContent = mejor
    ? capitalizar(fechaDe(mejor.fecha).toLocaleDateString('es-AR',
      { weekday: 'short', day: 'numeric', month: 'short', ...(v.agrupar === 'day' ? {} : { year: 'numeric' }) }))
    : '';
  document.getElementById('hist-vacio').classList.toggle('hidden', filas.length > 0);

  renderTablaHistorial(v, porClave);
}

// La misma información que el gráfico, en tabla (se lee sin depender del color)
function renderTablaHistorial(v, porClave) {
  const columna = { day: 'Día', month: 'Mes', year: 'Año' }[v.agrupar];
  document.getElementById('hist-tabla-head').innerHTML = `<tr><th>${columna}</th>${
    CANALES.map(c => `<th class="num">${c.label}</th>`).join('')}<th class="num">Total</th></tr>`;

  const filas = histBuckets.filter(b => porClave.has(b.clave)).map(b => {
    const f = porClave.get(b.clave);
    return `<tr><td>${escaparHtml(b.titulo)}</td>${
      CANALES.map(c => `<td class="num">${fmtNum(f[c.key])}</td>`).join('')}<td class="num total">${fmtNum(f.total)}</td></tr>`;
  });
  document.getElementById('hist-tabla-body').innerHTML = filas.length
    ? filas.join('')
    : `<tr><td colspan="${CANALES.length + 2}">No hay pedidos guardados para este período.</td></tr>`;
}

// Vuelve a contar en Drive los últimos días que no tienen conteo guardado o que se
// contaron mientras el día seguía abierto (pudieron subirse etiquetas después).
// Corre una vez al abrir el dashboard, de a un día, en segundo plano.
async function completarHistorialReciente() {
  const hoy = diaLocal(new Date());
  const desde = sumarDias(hoy, -HIST_DIAS_A_COMPLETAR);
  const ayer = sumarDias(hoy, -1);
  let guardadas;
  try {
    guardadas = await getConteosGuardados(desde, ayer);
  } catch (err) {
    console.warn('Historial de pedidos: no se pudo revisar qué días faltan:', err.message);
    return;
  }
  const contadoEn = new Map(guardadas.map(g => [g.fecha, g.actualizado_en]));
  const pendientes = [];
  for (let d = desde; d <= ayer; d = sumarDias(d, 1)) {
    const cuando = contadoEn.get(d);
    if (!cuando || new Date(cuando) < fechaDe(sumarDias(d, 1))) pendientes.push(d);
  }

  let cambios = false;
  for (const d of pendientes) {
    try {
      const r = await contarEnviosDrive(d);
      if (r.guardado !== true) break; // la función no guarda (versión vieja o error): no insistir
      cambios = true;
    } catch (err) {
      console.warn(`Historial de pedidos: no se pudo contar ${d}:`, err.message);
      break;
    }
  }
  if (cambios) {
    if (!histPrimeraFecha || pendientes[0] < histPrimeraFecha) histPrimeraFecha = pendientes[0];
    cargarHistorial({ silencioso: true });
  }
}

function updateDashboardUI(data) {
  const anim = (elId, value) => {
    const el = document.getElementById(elId);
    if(el && el.innerText !== value.toString()) {
      el.innerText = value;
      el.style.opacity = '0.5';
      setTimeout(() => el.style.opacity = '1', 200);
    }
  };

  const e = data.envios;
  // Sección 1: Logística Caminos
  anim('kpi-flex',     e.flex);
  anim('kpi-turbo',    e.turbo);
  anim('kpi-manuales', e.manuales);
  // Sección 2: Otros Envíos
  anim('kpi-colecta',    e.colecta);
  anim('kpi-transporte', e.transporte);
  anim('kpi-local',      e.local);
  anim('kpi-andreani',   e.andreani);
  // Errores (desde la jornada de Supabase)
  anim('kpi-errores',    data.errores.informados);

  const logisticaTotal = e.flex + e.turbo + e.manuales;
  const otrosTotal     = e.colecta + e.transporte + e.local + e.andreani;
  anim('kpi-logistica-total', logisticaTotal);
  anim('kpi-otros-total',     otrosTotal);
  anim('kpi-total-general',   logisticaTotal + otrosTotal);

  // Pedidos por día: sigue la fecha elegida (el conteo de esa fecha se acaba de guardar)
  seguirFechaEnHistorial();

  if (data.driveError) {
    console.warn('Conteo Drive no disponible:', data.driveError);
  }
}

/* ==================================
  STOCK MANAGEMENT LOGIC
===================================== */
async function searchStock() {
  const skuInput = document.getElementById('stock-search-input');
  const sku = normalizarSku(skuInput.value);
  if (!sku) return;
  skuInput.value = sku;

  const emptyState = document.getElementById('stock-empty-state');
  const resultContainer = document.getElementById('stock-result-container');

  try {
    const moves = await getMovimientosBySku(sku);

    document.getElementById('stock-depositos-cards').innerHTML = calcularStockPorDeposito(moves)
      .map(({ deposito, cantidad }, i) => `
        <div class="kpi-card ${i % 2 ? 'info' : 'success'}">
          <h4>${escaparHtml(deposito)}</h4>
          <div class="kpi-value">${cantidad.toLocaleString('es-AR')}</div>
          <p class="kpi-desc">Stock disponible</p>
        </div>`).join('');

    let html = '';
    moves.forEach(m => {
      const date = new Date(m.fecha).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

      let variationsText = '-';
      if (m.variaciones && Array.isArray(m.variaciones) && m.variaciones.length > 0) {
        variationsText = m.variaciones.map(v => `<span class="badge info" style="font-size: 10px; margin-right: 4px;">${escaparHtml(v.nombre)}: ${escaparHtml(v.valor)}</span>`).join('');
      }

      // data-label: título de cada celda cuando la tabla se ve como tarjetas en mobile
      html += `<tr>
        <td data-label="Fecha">${date}</td>
        <td data-label="Tipo"><span class="${claseBadgeTipo(m.tipo)}">${escaparHtml(m.tipo)}</span></td>
        <td data-label="Cant." style="font-weight: 700;">${m.cantidad}</td>
        <td data-label="Origen/Destino" style="font-size: 11px; color: var(--text-secondary);">${escaparHtml(textoDepositos(m))}</td>
        <td data-label="Detalle"><div>${variationsText}</div></td>
      </tr>`;
    });
    
    document.getElementById('stock-movements-table').innerHTML = html || '<tr><td colspan="5" style="text-align:center;">Sin movimientos</td></tr>';
    
    emptyState.classList.add('hidden');
    resultContainer.classList.remove('hidden');
  } catch (err) {
    showToast('Error buscando stock: ' + err.message, 'error');
  }
}

// Stock de un SKU en cada depósito, a partir de sus movimientos.
// Ingreso suma en el destino, Retiro resta en el origen e Interdepósito pasa de uno al otro
// (de los movimientos viejos se usa solo el depósito que corresponde al tipo).
// Un tipo nuevo: el depósito de origen resta y el de destino suma.
// Devuelve [{ deposito, cantidad }]: los dos de siempre primero (aunque estén en 0) y
// después los demás que tengan movimientos, por nombre.
function calcularStockPorDeposito(movs) {
  const stock = new Map(DEPOSITOS_STOCK.map(d => [claveTexto(d), { deposito: d, cantidad: 0 }]));
  const sumar = (deposito, cantidad) => {
    const nombre = canonizarDeposito(deposito);
    if (!nombre) return;
    const clave = claveTexto(nombre);
    if (!stock.has(clave)) stock.set(clave, { deposito: nombre, cantidad: 0 });
    stock.get(clave).cantidad += cantidad;
  };

  movs.forEach(m => {
    const cantidad = Number(m.cantidad) || 0;
    const tipo = claveTexto(m.tipo);
    if (tipo !== 'ingreso') sumar(m.deposito_origen, -cantidad);
    if (tipo !== 'retiro') sumar(m.deposito_destino, cantidad);
  });

  const fijos = DEPOSITOS_STOCK.length;
  const lista = [...stock.values()];
  return [...lista.slice(0, fijos), ...lista.slice(fijos).sort((a, b) => a.deposito.localeCompare(b.deposito))];
}

// "Ingreso → destino", "origen → Retiro", el resto "origen → destino"
function textoDepositos(m) {
  const tipo = claveTexto(m.tipo);
  if (tipo === 'ingreso') return `→ ${m.deposito_destino || ''}`;
  if (tipo === 'retiro') return `${m.deposito_origen || ''} →`;
  return `${m.deposito_origen || '–'} → ${m.deposito_destino || '–'}`;
}

function claseBadgeTipo(tipo) {
  return claveTexto(tipo) === 'retiro' ? 'badge retiro' : 'badge interdeposito';
}

// Lógica de Artículos y Movimientos Múltiples
let articleCounter = 0;

function addArticleRow() {
  const container = document.getElementById('articles-container');
  const articleId = `article-${Date.now()}-${articleCounter++}`;
  
  const row = document.createElement('div');
  row.className = 'article-row';
  row.id = articleId;

  // La primera fila es obligatoria; las que se agregan después se pueden quitar.
  // El número ("Movimiento N") lo pone un contador CSS, así se renumera solo al quitar una.
  const esExtra = container.children.length > 0;

  row.innerHTML = `
    <div class="article-head">
      <span class="article-title"></span>
      ${esExtra ? `
        <button type="button" class="btn-remove" onclick="removeArticleRow(this)" aria-label="Quitar este movimiento">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6M14 11v6" />
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </svg>
          <span>Quitar</span>
        </button>` : ''}
    </div>
    <div class="stock-articulo">
      <div class="form-group">
        <label for="${articleId}-sku">SKU del Producto</label>
        <input type="text" id="${articleId}-sku" class="sm-sku" required maxlength="40" autocomplete="off"
               spellcheck="false" placeholder="Ej: FIT0135" aria-describedby="${articleId}-sku-ayuda">
        <small class="campo-ayuda" id="${articleId}-sku-ayuda">Cualquier código. Se guarda en mayúsculas y sin espacios</small>
      </div>
      <div class="form-group">
        <label for="${articleId}-cant">Cantidad Total</label>
        <input type="number" id="${articleId}-cant" class="sm-cantidad" required min="1" step="1" placeholder="0">
      </div>
      <!-- Artículo de MTR de un interdepósito que pasa a MTR (lo completa actualizarArticulosMTR) -->
      <div class="mtr-articulo" hidden></div>
      <!-- Aviso de artículo rutinario (lo completa actualizarAvisosRutina; vacío no se ve) -->
      <div class="aviso-rutina" role="status" aria-live="polite"></div>
    </div>

    <!-- Variaciones para este artículo -->
    <div style="margin-top: var(--space-4); padding-top: var(--space-3); border-top: 1px dashed var(--border);">
      <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: var(--space-2); margin-bottom: var(--space-2);">
        <label style="font-weight: 600; font-size: 13px; color: var(--text-secondary);">Variaciones (Opcional)</label>
        <button type="button" class="btn-small info" onclick="addVariationRow(this)">+ Agregar Variación</button>
      </div>
      <div class="variations-container" style="display: flex; flex-direction: column; gap: var(--space-2);">
        <!-- Variaciones dinámicas -->
      </div>
    </div>
  `;
  container.appendChild(row);
}

function removeArticleRow(btn) {
  btn.closest('.article-row')?.remove();
  actualizarAvisosRutina(); // la suma de un SKU repetido pudo cambiar
}

// Lógica de Variaciones (Actualizada para soportar múltiples artículos)
function addVariationRow(btn, nombre = '', valor = '') {
  const container = btn.parentElement.nextElementSibling;
  const row = document.createElement('div');
  row.className = 'variation-row';
  row.style = 'display: grid; grid-template-columns: 1fr 1fr auto; gap: var(--space-2); align-items: center;';
  row.innerHTML = `
    <input type="text" placeholder="Nombre" class="var-name" aria-label="Nombre de la variación" required>
    <input type="text" placeholder="Valor" class="var-value" aria-label="Valor de la variación" required>
    <button type="button" class="btn-small danger" onclick="this.parentElement.remove()" aria-label="Quitar variación">✕</button>
  `;
  // Con .value (no dentro del HTML) para que un texto con comillas no rompa nada
  row.querySelector('.var-name').value = nombre;
  row.querySelector('.var-value').value = valor;
  container.appendChild(row);
}

/* ── Validación de movimientos de stock (registrar y editar) ── */

// Tipo, depósitos y SKU son texto libre: estos se sugieren en el formulario,
// pero se puede escribir cualquier otro (entran códigos y depósitos nuevos).
const TIPOS_STOCK = ['Ingreso', 'Interdeposito', 'Retiro'];
const ETIQUETAS_TIPO_STOCK = { Ingreso: 'Carga inicial / compra', Interdeposito: 'Entre depósitos', Retiro: 'Retiro / venta' };
const DEPOSITOS_STOCK = ['Gaona 3735', 'Concordia 926'];

// Tipos y depósitos que ya se usaron en movimientos (los carga cargarSugerenciasStock):
// se suman a las sugerencias, así uno nuevo aparece en la lista desde la segunda vez.
let tiposUsadosStock = [];
let depositosUsadosStock = [];

// Mayúsculas y sin espacios: "fit 0135" → "FIT0135"
function normalizarSku(valor) {
  return (valor || '').toUpperCase().replace(/\s+/g, '');
}

// Para comparar textos sin importar mayúsculas, tildes ni espacios: "Inter depósito" = "interdeposito"
function claveTexto(valor) {
  return String(valor ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, '');
}

// Junta listas de textos sin repetir (sin importar mayúsculas ni tildes): queda el primero que aparece
function unirSinRepetir(...listas) {
  const vistos = new Map();
  listas.flat().forEach(valor => {
    const limpio = String(valor ?? '').replace(/\s+/g, ' ').trim();
    const clave = claveTexto(limpio);
    if (clave && !vistos.has(clave)) vistos.set(clave, limpio);
  });
  return [...vistos.values()];
}

const tiposSugeridos = () => unirSinRepetir(TIPOS_STOCK, tiposUsadosStock);
const depositosSugeridos = () => unirSinRepetir(DEPOSITOS_STOCK, depositosUsadosStock);

// Deja el texto prolijo y, si es uno ya conocido escrito distinto ("interdepósito",
// "gaona 3735"), lo escribe como ese: así no quedan dos versiones del mismo.
function canonizar(valor, conocidos) {
  const limpio = String(valor ?? '').replace(/\s+/g, ' ').trim();
  const clave = claveTexto(limpio);
  return conocidos.find(c => claveTexto(c) === clave) || limpio;
}
const canonizarTipo = valor => canonizar(valor, tiposSugeridos());
const canonizarDeposito = valor => canonizar(valor, depositosSugeridos());

function renderSugerenciasStock() {
  const opciones = (valores, etiquetas = {}) => valores
    .map(v => `<option value="${escaparHtml(v)}">${escaparHtml(etiquetas[v] || '')}</option>`).join('');
  document.getElementById('lista-tipos-stock').innerHTML = opciones(tiposSugeridos(), ETIQUETAS_TIPO_STOCK);
  document.getElementById('lista-depositos-stock').innerHTML = opciones(depositosSugeridos());
}

async function cargarSugerenciasStock() {
  const [movs, depMtr] = await Promise.all([
    getValoresUsadosStock().catch(err => {
      console.warn('Sin sugerencias de tipos y depósitos usados:', err.message);
      return null;
    }),
    getDepositosMTR()
  ]);
  if (movs) {
    tiposUsadosStock = unirSinRepetir(movs.map(m => m.tipo));
    depositosUsadosStock = unirSinRepetir(movs.flatMap(m => [m.deposito_origen, m.deposito_destino]));
  }
  depositosMTR = Array.isArray(depMtr) ? depMtr : [];
  renderSugerenciasStock();
  actualizarArticulosMTR(document.getElementById('stock-move-form'));
}

// Qué depósito pide cada tipo: Ingreso → solo destino, Retiro → solo origen,
// Interdepósito → los dos. Un tipo nuevo muestra los dos, pero ninguno es
// obligatorio (el origen resta stock y el destino suma). Sin tipo no se pide ninguno.
function depositosPorTipo(tipo) {
  const t = canonizarTipo(tipo);
  if (!t) return { origen: false, destino: false, obligatorio: false, nuevo: false };
  if (!TIPOS_STOCK.includes(t)) return { origen: true, destino: true, obligatorio: false, nuevo: true };
  return { origen: t !== 'Ingreso', destino: t !== 'Retiro', obligatorio: true, nuevo: false };
}

// Muestra solo los depósitos que pide el tipo, marca los obligatorios y
// explica debajo del tipo qué pasa con uno nuevo
function aplicarDepositosPorTipo(tipoInput, origenInput, destinoInput) {
  const pide = depositosPorTipo(tipoInput.value);
  [[origenInput, pide.origen], [destinoInput, pide.destino]].forEach(([campo, visible]) => {
    campo.closest('.form-group').classList.toggle('hidden', !visible);
    campo.required = visible && pide.obligatorio;
    if (!visible) limpiarErrorCampo(campo);
  });
  const ayuda = document.getElementById(tipoInput.getAttribute('aria-describedby'));
  if (ayuda) {
    ayuda.textContent = pide.nuevo
      ? 'Tipo nuevo: el depósito de origen resta stock y el de destino suma. Los dos son opcionales'
      : 'Elegí uno de la lista o escribí uno nuevo';
  }
}

function aplicarDepositosDelForm(form) {
  aplicarDepositosPorTipo(
    form.querySelector('.stock-tipo'),
    form.querySelector('.stock-origen'),
    form.querySelector('.stock-destino')
  );
}

function toggleStockFormFields() {
  aplicarDepositosDelForm(document.getElementById('stock-move-form'));
}

function toggleStockEditFields() {
  aplicarDepositosDelForm(document.getElementById('stock-edit-form'));
}

// Errores de tipo y depósitos. Devuelve [[campo, mensaje], ...]
function validarCabeceraStock(tipoInput, origenInput, destinoInput) {
  tipoInput.value = canonizarTipo(tipoInput.value);
  origenInput.value = canonizarDeposito(origenInput.value);
  destinoInput.value = canonizarDeposito(destinoInput.value);
  if (!tipoInput.value) return [[tipoInput, 'Elegí o escribí el tipo de movimiento']];

  const errores = [];
  const pide = depositosPorTipo(tipoInput.value);
  if (pide.obligatorio && pide.origen && !origenInput.value) {
    errores.push([origenInput, 'Elegí o escribí el depósito de origen']);
  }
  if (pide.obligatorio && pide.destino && !destinoInput.value) {
    errores.push([destinoInput, 'Elegí o escribí el depósito de destino']);
  }
  if (pide.origen && pide.destino && origenInput.value &&
      claveTexto(origenInput.value) === claveTexto(destinoInput.value)) {
    errores.push([destinoInput, 'El destino tiene que ser distinto del origen']);
  }
  return errores;
}

// Errores de SKU, cantidad y variaciones de un artículo
function validarArticuloStock(skuInput, cantidadInput, varRows) {
  const errores = [];

  skuInput.value = normalizarSku(skuInput.value);
  if (!skuInput.value) {
    errores.push([skuInput, 'Ingresá el SKU']);
  }

  const cantidad = Number(cantidadInput.value);
  if (!cantidadInput.value || !Number.isInteger(cantidad) || cantidad < 1) {
    errores.push([cantidadInput, 'Ingresá una cantidad entera mayor a 0']);
  }

  // Variación a medio cargar (nombre sin valor o al revés)
  varRows.forEach(vr => {
    const nombre = vr.querySelector('.var-name');
    const valor = vr.querySelector('.var-value');
    if (nombre.value.trim() && !valor.value.trim()) errores.push([valor, 'Completá el valor de la variación']);
    if (!nombre.value.trim() && valor.value.trim()) errores.push([nombre, 'Completá el nombre de la variación']);
  });

  return errores;
}

function leerVariaciones(varRows) {
  return Array.from(varRows).map(vr => ({
    nombre: vr.querySelector('.var-name').value.trim(),
    valor: vr.querySelector('.var-value').value.trim()
  })).filter(v => v.nombre && v.valor);
}

// Cada tipo guarda solo los depósitos que usa; el otro queda vacío
function depositosAGuardar(tipo, origen, destino) {
  const pide = depositosPorTipo(tipo);
  return {
    deposito_origen:  pide.origen  ? origen  : '',
    deposito_destino: pide.destino ? destino : ''
  };
}

/* ── Interdepósitos → transferencias de MTR ──
   Un interdepósito entre dos depósitos que están en MTR (tabla stock_depositos_mtr: Gaona 3735 y
   Concordia 926) pasa solo a MTR al registrarlo, como una transferencia ya recibida (Edge Function
   mtr-stock, acción «transferir»). Para eso cada artículo tiene que ser uno del catálogo de MTR
   (inventario_articulos, el de la vista Conteo): se busca por el código y, si tiene talles o
   colores, se elige cuál. La base lo exige (trigger stock_mov_mtr, migración
   20261219_interdeposito_transferencias_mtr.sql). Lo que ya pasó a MTR no se cambia ni se borra:
   se corrige cargando otro interdepósito al revés. */

let depositosMTR = []; // [{ nombre, deposito_id, nombre_mtr }] (los carga cargarSugerenciasStock)
let promesaCatalogoStockMTR = null;
const ESPERA_ENVIANDO_MTR_MS = 3 * 60 * 1000; // como en mtr-stock: después se puede reintentar

const depositoMTR = nombre => depositosMTR.find(d => claveTexto(d.nombre) === claveTexto(nombre)) || null;

// ¿Un movimiento con este tipo y estos depósitos pasa a MTR?
function vaAMtr(tipo, origen, destino) {
  if (claveTexto(canonizarTipo(tipo)) !== 'interdeposito') return false;
  const o = depositoMTR(origen);
  const d = depositoMTR(destino);
  return !!o && !!d && o.deposito_id !== d.deposito_id;
}

// Catálogo de MTR por código y por SKU, escritos como el SKU de la web (mayúsculas, sin espacios).
// Los kits («No lleva stock») van aparte: no se pueden transferir.
function asegurarCatalogoStockMTR() {
  if (!promesaCatalogoStockMTR) {
    promesaCatalogoStockMTR = getCatalogoInventario().then(filas => {
      const conStock = new Map();
      const kits = new Map();
      const agregar = (mapa, clave, art) => {
        if (!clave) return;
        if (!mapa.has(clave)) mapa.set(clave, []);
        if (!mapa.get(clave).includes(art)) mapa.get(clave).push(art);
      };
      filas.forEach(a => {
        const mapa = a.lleva_stock ? conStock : kits;
        agregar(mapa, normalizarSku(a.codigo), a);
        agregar(mapa, normalizarSku(a.sku), a);
      });
      return { conStock, kits, total: filas.length };
    }).catch(err => {
      promesaCatalogoStockMTR = null; // se vuelve a intentar la próxima vez
      throw err;
    });
  }
  return promesaCatalogoStockMTR;
}

// Los artículos de MTR de un SKU de la web, en el orden de MTR
function buscarArticulosMTR(catalogo, sku) {
  const arts = [...(catalogo.conStock.get(sku) || [])].sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0));
  return { arts, kit: !arts.length && catalogo.kits.has(sku) };
}

// Un código parecido que sí está en MTR: «FIT188» o «188» → FIT0188
function sugerenciasCodigoMTR(catalogo, sku) {
  const m = /^([A-Z]*)(\d{1,3})$/.exec(sku);
  const candidato = m ? `${m[1] || 'FIT'}${m[2].padStart(4, '0')}` : '';
  return candidato && candidato !== sku && catalogo.conStock.has(candidato) ? [candidato] : [];
}

// «M · Negro» (o el nombre del producto, si no tiene talle ni color)
const etiquetaArticuloMTR = a => [a.talle, a.color].filter(Boolean).join(' · ') || a.producto;

// Las filas de artículo de un formulario de stock: las del alta, o el modal de edición entero
function filasArticuloStock(form) {
  return form.id === 'stock-move-form' ? [...form.querySelectorAll('#articles-container .article-row')] : [form];
}

// ¿Lo que está cargado en el formulario pasa a MTR? En el modal de edición, solo si el movimiento
// ya iba a MTR y todavía no pasó (los de antes de la conexión no van).
function formVaAMtr(form) {
  if (form.id === 'stock-edit-form' && form.dataset.mtrAplica !== '1') return false;
  return vaAMtr(form.querySelector('.stock-tipo').value, form.querySelector('.stock-origen').value,
    form.querySelector('.stock-destino').value);
}

// Debajo de los depósitos: si el interdepósito pasa a MTR o por qué no
function actualizarAyudaMTR(form, va) {
  const ayuda = form.querySelector('.stock-mtr-ayuda');
  if (!ayuda) return;
  const origen = form.querySelector('.stock-origen').value;
  const destino = form.querySelector('.stock-destino').value;
  const esInter = claveTexto(canonizarTipo(form.querySelector('.stock-tipo').value)) === 'interdeposito';
  let texto = '';
  if (va) {
    texto = `Pasa solo a MTR como transferencia: ${depositoMTR(origen).nombre_mtr} → ${depositoMTR(destino).nombre_mtr}. ` +
      'Cada artículo tiene que ser uno de MTR.';
  } else if (esInter && depositosMTR.length && origen.trim() && destino.trim()) {
    const fuera = [origen, destino].filter(d => !depositoMTR(d));
    texto = fuera.length
      ? `No pasa a MTR: ${fuera.map(d => `«${d.trim()}»`).join(' y ')} no ${fuera.length > 1 ? 'son depósitos' : 'es un depósito'} de MTR.`
      : '';
  }
  ayuda.textContent = texto;
  ayuda.hidden = !texto;
}

// Muestra debajo del SKU el artículo de MTR, el desplegable de talle y color, o por qué no está
async function actualizarArticulosMTR(form) {
  if (!form) return;
  const va = formVaAMtr(form);
  actualizarAyudaMTR(form, va);
  const filas = filasArticuloStock(form);
  if (!va) {
    filas.forEach(fila => {
      const cont = fila.querySelector('.mtr-articulo');
      if (!cont) return;
      cont.hidden = true;
      cont.innerHTML = '';
      delete cont.dataset.sku;
      delete cont.dataset.mtrId;
    });
    return;
  }
  let catalogo;
  try {
    const promesa = asegurarCatalogoStockMTR();
    filas.forEach(fila => {
      const cont = fila.querySelector('.mtr-articulo');
      if (cont && !cont.dataset.sku && normalizarSku(fila.querySelector('.sm-sku').value)) {
        cont.hidden = false;
        cont.innerHTML = '<small class="campo-ayuda">Buscando en el catálogo de MTR…</small>';
      }
    });
    catalogo = await promesa;
  } catch (err) {
    filas.forEach(fila => {
      const cont = fila.querySelector('.mtr-articulo');
      if (!cont) return;
      cont.hidden = false;
      delete cont.dataset.sku;
      cont.innerHTML = `<small class="mtr-no-esta">No se pudo leer el catálogo de MTR: ${escaparHtml(err.message)}</small>`;
    });
    return;
  }
  if (!formVaAMtr(form)) return; // cambió mientras se cargaba el catálogo
  filas.forEach(fila => renderArticuloMTR(fila, catalogo));
}

function renderArticuloMTR(fila, catalogo) {
  const cont = fila.querySelector('.mtr-articulo');
  const skuInput = fila.querySelector('.sm-sku');
  if (!cont || !skuInput) return;
  const sku = normalizarSku(skuInput.value);
  if (cont.dataset.sku === sku && !cont.hidden) return; // ya está (y conserva lo elegido)
  cont.dataset.sku = sku;
  delete cont.dataset.mtrId;
  cont.hidden = !sku;
  if (!sku) {
    cont.innerHTML = '';
    return;
  }

  const { arts, kit } = buscarArticulosMTR(catalogo, sku);
  if (arts.length === 1) {
    const a = arts[0];
    const detalle = [a.talle, a.color].filter(Boolean).join(' · ');
    cont.dataset.mtrId = a.mtr_id;
    cont.innerHTML = `<small class="mtr-coincide">En MTR: <strong>${escaparHtml(a.producto)}</strong>` +
      `${detalle ? ` · ${escaparHtml(detalle)}` : ''}</small>`;
    return;
  }
  if (arts.length > 1) {
    const id = `${skuInput.id}-mtr`;
    const variosProductos = new Set(arts.map(a => a.producto)).size > 1;
    cont.innerHTML = `
      <div class="form-group">
        <label for="${id}">Talle y color en MTR</label>
        <select id="${id}" class="sm-mtr" required aria-describedby="${id}-ayuda">
          <option value="">Elegí cuál se llevó…</option>
          ${arts.map(a => `<option value="${escaparHtml(a.mtr_id)}">${escaparHtml(
            variosProductos ? `${a.producto} · ${etiquetaArticuloMTR(a)}` : etiquetaArticuloMTR(a))}</option>`).join('')}
        </select>
        <small class="campo-ayuda" id="${id}-ayuda">${escaparHtml(variosProductos ? `${arts.length} artículos de MTR con este código`
          : arts[0].producto)}</small>
      </div>`;
    const inicial = cont.dataset.inicial;
    if (inicial && arts.some(a => a.mtr_id === inicial)) cont.querySelector('select').value = inicial;
    return;
  }
  const sugeridos = sugerenciasCodigoMTR(catalogo, sku);
  cont.innerHTML = `<small class="mtr-no-esta">${kit
    ? `${escaparHtml(sku)} es un kit en MTR: cargá sus artículos por separado.`
    : `No hay ningún artículo de MTR con el código ${escaparHtml(sku)}. Si es nuevo en MTR, volvé a subir la planilla de MTR en Conteo.`}
    ${sugeridos.map(c => `<button type="button" class="btn-small info" data-usar-codigo="${escaparHtml(c)}">Usar ${escaparHtml(c)}</button>`).join(' ')}</small>`;
}

// El artículo de MTR de una fila para guardar: { mtr_id } o { error: [campo, mensaje] }
function articuloMTRDeFila(fila, catalogo) {
  const skuInput = fila.querySelector('.sm-sku');
  const sku = normalizarSku(skuInput.value);
  if (!sku) return {}; // validarArticuloStock ya pide el SKU
  renderArticuloMTR(fila, catalogo);
  const cont = fila.querySelector('.mtr-articulo');
  const select = cont.querySelector('select.sm-mtr');
  if (select) return select.value ? { mtr_id: select.value } : { error: [select, 'Elegí el talle y color que se llevó'] };
  if (cont.dataset.mtrId) return { mtr_id: cont.dataset.mtrId };
  const { kit } = buscarArticulosMTR(catalogo, sku);
  return {
    error: [skuInput, kit ? 'Es un kit en MTR: cargá sus artículos por separado'
      : 'No está en MTR: escribí el código como figura en MTR']
  };
}

// Escucha los cambios de un formulario de stock para mostrar el artículo de MTR
function prepararArticulosMTR(form) {
  ['input', 'change'].forEach(evento => form.addEventListener(evento, e => {
    if (e.target.classList.contains('sm-mtr')) return; // elegir talle y color no cambia nada más
    actualizarArticulosMTR(form);
  }));
  // «Usar FIT0188»: corrige el código escrito
  form.addEventListener('click', e => {
    const btn = e.target.closest('[data-usar-codigo]');
    if (!btn) return;
    const fila = btn.closest('.article-row') || form;
    const skuInput = fila.querySelector('.sm-sku');
    skuInput.value = btn.dataset.usarCodigo;
    skuInput.dispatchEvent(new Event('input', { bubbles: true }));
    skuInput.focus();
  });
}

// ¿Este movimiento está en MTR o pasándose? Entonces no se cambia lo que mueve stock ni se borra.
function bloqueadoPorMTR(m) {
  return !!m.mtr_transferencia_id || m.mtr_estado === 'enviando' ||
    (m.mtr_estado === 'error' && !!m.mtr_referencia);
}

// ¿Se puede (re)intentar pasarlo a MTR? Lo puede quien lo cargó o un admin.
function puedeReintentarMTR(m) {
  if (!['pendiente', 'error', 'enviando'].includes(m.mtr_estado) || m.mtr_transferencia_id) return false;
  if (m.mtr_estado === 'enviando' && Date.now() - Date.parse(m.mtr_actualizado_en) < ESPERA_ENVIANDO_MTR_MS) return false;
  return puedeEliminarMovimiento(m);
}

// Cómo le fue en MTR, para «Última Actividad»
function estadoMTRHtml(m) {
  if (!m.mtr_estado) return '';
  const numero = escaparHtml(m.mtr_transferencia_numero || '');
  const motivo = m.mtr_mensaje ? escaparHtml(m.mtr_mensaje) : '';
  const textos = {
    recibida: ['ok', `En MTR · ${numero}`],
    en_transito: ['transito', `En MTR · ${numero} · en tránsito`],
    cancelada: ['error', `MTR · ${numero} cancelada`],
    pendiente: ['pendiente', 'Falta pasar a MTR'],
    enviando: ['pendiente', 'Pasando a MTR…'],
    error: ['error', 'No pasó a MTR']
  };
  const [clase, texto] = textos[m.mtr_estado] || ['error', m.mtr_estado];
  const boton = puedeReintentarMTR(m)
    ? ` <button type="button" class="btn-small info" onclick="reintentarMTR(['${m.id}'], this)">${
        m.mtr_estado === 'error' ? 'Reintentar' : 'Pasar a MTR'}</button>` : '';
  const verMotivo = motivo && m.mtr_estado !== 'recibida';
  return `<div class="mtr-estado ${clase}">${texto}${boton}</div>${verMotivo ? `<div class="mtr-motivo">${motivo}</div>` : ''}`;
}

// Manda esos interdepósitos a MTR y avisa cómo le fue. Devuelve el resultado de la función (o null).
async function pasarInterdepositosAMTR(ids) {
  if (!ids.length) return null;
  try {
    const r = await transferirInterdepositosMTR(ids);
    const movs = r.movimientos || [];
    const pasaron = movs.filter(m => m.estado === 'recibida' || m.estado === 'en_transito');
    const fallaron = movs.filter(m => m.estado === 'error' || m.estado === 'cancelada');
    const numeros = [...new Set(pasaron.map(m => m.numero).filter(Boolean))];
    if (fallaron.length) {
      const primero = fallaron[0].mensaje ? `: ${fallaron[0].mensaje}` : '';
      showToast(`${fallaron.length} de ${movs.length} no pasaron a MTR${primero}. Quedaron para reintentar.`, 'error');
    } else if (pasaron.length) {
      const transito = pasaron.some(m => m.estado === 'en_transito') ? ' (queda en tránsito: recibila en MTR)' : '';
      showToast(`Pasó a MTR: ${numeros.join(', ')}${transito}`);
    } else if (movs.length && movs.every(m => m.omitido)) {
      showToast('No había nada para pasar a MTR (ya pasó, o lo está pasando otro usuario)', 'info');
    }
    if (r.aviso) console.warn('[MTR]', r.aviso);
    return r;
  } catch (err) {
    // (la ayuda de «sin_permiso» es la del conteo: acá el mensaje de la función ya alcanza)
    const textoAyuda = err.codigo !== 'sin_permiso' && AYUDA_ERRORES_MTR[err.codigo];
    const ayuda = textoAyuda ? ` ${textoAyuda.replace(/<[^>]+>/g, '')}` : '';
    showToast(`Quedó registrado, pero no pasó a MTR: ${err.message}${ayuda}`, 'error');
    return null;
  } finally {
    renderRecentMovements();
    cargarSinPasarMTR();
  }
}

async function reintentarMTR(ids, btn) {
  if (btn) btn.disabled = true;
  try {
    await pasarInterdepositosAMTR(ids);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Aviso «no pasaron a MTR» de la vista Stock (con todos, no solo los últimos 20)
let sinPasarMTR = [];
async function cargarSinPasarMTR() {
  const caja = document.getElementById('mtr-sin-pasar');
  if (!caja) return;
  try {
    sinPasarMTR = await getInterdepositosSinPasarMTR();
  } catch (err) {
    // Sin la migración de transferencias la columna no existe: no hay nada que avisar
    console.warn('No se pudo ver qué falta pasar a MTR:', err.message);
    sinPasarMTR = [];
  }
  if (!sinPasarMTR.length) {
    caja.hidden = true;
    caja.innerHTML = '';
    return;
  }
  const mios = sinPasarMTR.filter(puedeReintentarMTR);
  const n = sinPasarMTR.length;
  caja.innerHTML = `
    <div class="mtr-sin-pasar-head">
      <strong>${n === 1 ? 'Hay 1 interdepósito que no pasó a MTR' : `Hay ${n} interdepósitos que no pasaron a MTR`}</strong>
      ${mios.length ? `<button type="button" class="btn-small info" id="mtr-reintentar-todos">
        ${mios.length === n ? 'Reintentar' : `Reintentar los míos (${mios.length})`}</button>` : ''}
    </div>
    <ul>${sinPasarMTR.map(m => `
      <li><strong>${escaparHtml(m.sku)}</strong> × ${m.cantidad} · ${escaparHtml(textoDepositos(m))} ·
        ${escaparHtml(new Date(m.fecha).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}
        <span class="mtr-motivo">${escaparHtml(m.mtr_mensaje || (m.mtr_estado === 'enviando' ? 'Se está pasando…' : 'Falta pasarlo'))}</span></li>`).join('')}
    </ul>`;
  caja.hidden = false;
  caja.querySelector('#mtr-reintentar-todos')?.addEventListener('click', e =>
    reintentarMTR(mios.map(m => m.id), e.currentTarget));
}

function limpiarErrorCampo(campo) {
  campo.removeAttribute('aria-invalid');
  const msg = campo.dataset.errorId && document.getElementById(campo.dataset.errorId);
  if (msg) msg.remove();
  delete campo.dataset.errorId;
}

function limpiarErroresForm(form) {
  form.querySelectorAll('[aria-invalid="true"]').forEach(limpiarErrorCampo);
}

// Marca los campos con error, escribe el mensaje debajo y enfoca el primero
let erroresCounter = 0;
function mostrarErroresForm(form, errores) {
  limpiarErroresForm(form);
  errores.forEach(([campo, mensaje]) => {
    if (campo.getAttribute('aria-invalid') === 'true') return; // un mensaje por campo
    campo.setAttribute('aria-invalid', 'true');
    // Las variaciones van en una fila angosta: ahí solo marcamos el borde
    if (!campo.closest('.form-group')) return;
    const msg = document.createElement('small');
    msg.className = 'campo-error';
    msg.id = `campo-error-${++erroresCounter}`;
    msg.textContent = mensaje;
    campo.insertAdjacentElement('afterend', msg);
    campo.dataset.errorId = msg.id;
  });
  errores[0][0].focus();
  showToast(errores.length === 1 ? errores[0][1] : 'Revisá los campos marcados en rojo', 'error');
}

// El error de un campo se borra apenas el usuario lo corrige
function prepararValidacionStock(form) {
  const limpiar = e => {
    if (e.target.getAttribute?.('aria-invalid') === 'true') limpiarErrorCampo(e.target);
  };
  form.addEventListener('input', limpiar);
  form.addEventListener('change', limpiar);
  // El SKU se escribe siempre en mayúsculas
  form.addEventListener('input', e => {
    if (!e.target.classList.contains('sm-sku')) return;
    const normalizado = normalizarSku(e.target.value);
    if (normalizado === e.target.value) return;
    const pos = Math.min(e.target.selectionStart, normalizado.length);
    e.target.value = normalizado;
    e.target.setSelectionRange(pos, pos);
  });
  // Mientras se escribe el tipo, los depósitos se actualizan salvo que lo escrito todavía
  // pueda completarse a uno de la lista ("Inter" → espera a "Interdeposito"): así no aparecen
  // y desaparecen con cada letra, y con un tipo nuevo ya están a la vista al pasar al campo siguiente.
  form.addEventListener('input', e => {
    if (!e.target.classList.contains('stock-tipo')) return;
    const clave = claveTexto(e.target.value);
    const claves = tiposSugeridos().map(claveTexto);
    const aMedioEscribir = clave && !claves.includes(clave) && claves.some(c => c.startsWith(clave));
    if (!aMedioEscribir) aplicarDepositosDelForm(form);
  });
  // Al salir del campo, el tipo o depósito queda escrito prolijo ("ingreso" → "Ingreso")
  form.addEventListener('change', e => {
    const campo = e.target;
    if (campo.classList.contains('stock-tipo')) campo.value = canonizarTipo(campo.value);
    else if (campo.classList.contains('stock-deposito')) campo.value = canonizarDeposito(campo.value);
    else return;
    aplicarDepositosDelForm(form);
  });
}

prepararValidacionStock(document.getElementById('stock-move-form'));
prepararValidacionStock(document.getElementById('stock-edit-form'));
// Va después de prepararValidacionStock: así ve el SKU ya en mayúsculas y el tipo ya prolijo
prepararArticulosMTR(document.getElementById('stock-move-form'));
prepararArticulosMTR(document.getElementById('stock-edit-form'));
renderSugerenciasStock();

// Al cambiar tipo, depósitos, SKU o cantidad se revisa el aviso de artículo rutinario.
// Va después de prepararValidacionStock: así ve el SKU ya pasado a mayúsculas.
['input', 'change'].forEach(evento =>
  document.getElementById('stock-move-form').addEventListener(evento, actualizarAvisosRutina));

document.getElementById('stock-move-form').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;

  const tipoSel = document.getElementById('sm-tipo');
  const origenSel = document.getElementById('sm-origen');
  const destinoSel = document.getElementById('sm-destino');

  const errores = validarCabeceraStock(tipoSel, origenSel, destinoSel);
  // Por si el tipo se escribió y se mandó con Enter sin salir del campo:
  // los depósitos a la vista tienen que ser los que pide ese tipo
  toggleStockFormFields();
  const movimientos = [];
  const depositos = depositosAGuardar(tipoSel.value, origenSel.value, destinoSel.value);
  const articleRows = [...document.querySelectorAll('#articles-container .article-row')];
  const btn = form.querySelector('button[type="submit"]');

  // Un interdepósito entre depósitos de MTR necesita el artículo de MTR de cada fila
  const vaMtr = !errores.length && vaAMtr(tipoSel.value, origenSel.value, destinoSel.value);
  let catalogoMTR = null;
  if (vaMtr) {
    btn.disabled = true;
    try {
      catalogoMTR = await asegurarCatalogoStockMTR();
    } catch (err) {
      return showToast(`No se pudo leer el catálogo de MTR, que hace falta para pasar el interdepósito: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  articleRows.forEach((row, i) => {
    const skuInput = row.querySelector('.sm-sku');
    const cantidadInput = row.querySelector('.sm-cantidad');
    const varRows = row.querySelectorAll('.variation-row');

    // Un artículo extra que quedó totalmente vacío se ignora (no hace falta quitarlo)
    const vacio = !skuInput.value.trim() && !cantidadInput.value &&
      [...varRows].every(vr => !vr.querySelector('.var-name').value.trim() && !vr.querySelector('.var-value').value.trim());
    if (vacio && i > 0) return;

    errores.push(...validarArticuloStock(skuInput, cantidadInput, varRows));
    const mtr = catalogoMTR ? articuloMTRDeFila(row, catalogoMTR) : {};
    if (mtr.error) errores.push(mtr.error);
    movimientos.push({
      sku: skuInput.value,
      tipo: tipoSel.value,
      cantidad: cantidadInput.value,
      ...depositos,
      variaciones: leerVariaciones(varRows),
      ...(mtr.mtr_id ? { mtr_id: mtr.mtr_id } : {})
    });
  });

  if (errores.length) return mostrarErroresForm(form, errores);
  limpiarErroresForm(form);

  btn.disabled = true;
  try {
    showToast(`Registrando ${movimientos.length} movimiento(s)...`, 'info');

    // Procesar todos los movimientos
    const paraMTR = [];
    let guardados = 0;
    let errorAlGuardar = null;
    for (const mov of movimientos) {
      try {
        const guardado = await insertStockMovimiento(mov);
        const fila = Array.isArray(guardado) ? guardado[0] : guardado;
        guardados++;
        if (fila?.mtr_estado === 'pendiente') paraMTR.push(fila.id);
      } catch (err) {
        errorAlGuardar = err;
        break;
      }
    }

    if (errorAlGuardar) {
      showToast(guardados
        ? `Se guardaron ${guardados} de ${movimientos.length}; el resto no: ${errorAlGuardar.message}. Mirá «Última Actividad» antes de volver a registrar.`
        : `Error: ${errorAlGuardar.message}`, 'error');
    } else {
      showToast(`✅ ${movimientos.length} movimiento(s) registrado(s) correctamente`);
    }
    // Lo que va a MTR, de una (si falla queda «sin pasar», para reintentar). Lo ya guardado se
    // pasa aunque otro movimiento no se haya podido guardar.
    if (paraMTR.length) {
      showToast('Pasando a MTR…', 'info');
      await pasarInterdepositosAMTR(paraMTR);
    }
    if (errorAlGuardar) {
      renderRecentMovements();
      return;
    }

    // Limpiar artículos (tipo y depósitos quedan para seguir cargando el lote)
    document.getElementById('articles-container').innerHTML = '';
    addArticleRow(); // Reiniciar con una fila vacía
    toggleStockFormFields();

    // Actualizar actividad reciente, métricas y sugerencias (por si se escribió un tipo o depósito nuevo)
    renderRecentMovements();
    cargarMetricasStock();
    cargarSugerenciasStock();

    // Si el modal de búsqueda está abierto, refrescar resultados
    if (document.getElementById('stockSearchModal').classList.contains('active')) {
      searchStock();
    }
  } catch (err) {
    showToast('Error: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
};

/* ==================================
  ADMIN PANEL LOGIC
===================================== */
async function loadAdminUsers() {
  if (!currentProfile?.is_admin) return;
  const users = await getAllProfiles();
  const tbody = document.getElementById('users-table-body');
  
  let html = '';
  users.forEach(u => {
    html += `
      <tr>
        <td class="cell-title" data-label="Email">${u.email}</td>
        <td class="cell-usuario" data-label="Usuario">${u.nombre_usuario
          ? `<span class="mov-autor">${u.nombre_usuario}</span>`
          : '<span class="sin-definir" title="Se muestra la parte del email antes de la @">Sin definir</span>'}</td>
        <td data-label="Admin"><label class="switch"><input type="checkbox" ${u.is_admin ? 'checked' : ''} onchange="togglePerm('${u.id}', 'is_admin', this.checked)"><span class="slider"></span></label></td>
        <td data-label="Carga"><label class="switch"><input type="checkbox" ${u.permiso_carga_trabajo ? 'checked' : ''} onchange="togglePerm('${u.id}', 'permiso_carga_trabajo', this.checked)"><span class="slider"></span></label></td>
        <td data-label="Manual"><label class="switch"><input type="checkbox" ${u.permiso_carga_manual ? 'checked' : ''} onchange="togglePerm('${u.id}', 'permiso_carga_manual', this.checked)"><span class="slider"></span></label></td>
        <td data-label="Reinicio"><label class="switch"><input type="checkbox" ${u.permiso_reinicio_metricas ? 'checked' : ''} onchange="togglePerm('${u.id}', 'permiso_reinicio_metricas', this.checked)"><span class="slider"></span></label></td>
        <td data-label="Stock"><label class="switch"><input type="checkbox" ${u.permiso_stock ? 'checked' : ''} onchange="togglePerm('${u.id}', 'permiso_stock', this.checked)"><span class="slider"></span></label></td>
        <td data-label="Acción">
          <div style="display: flex; gap: var(--space-2);">
            <button class="btn-small info" onclick="openUserModal('${u.id}')" title="Editar Usuario">✏️</button>
            <button class="btn-small danger" onclick="deleteUser('${u.id}', '${u.email}')" title="Eliminar Usuario">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  });
  tbody.innerHTML = html;
}

let allUserProfiles = []; // Cache para edición rápida

async function openUserModal(userId = null) {
  const modal = document.getElementById('userModal');
  const form = document.getElementById('userForm');
  const title = document.getElementById('userTitle');
  const sub = document.getElementById('userSub');
  
  form.reset();
  document.getElementById('user-id').value = userId || '';
  
  if (userId) {
    title.innerText = 'Editar Usuario';
    sub.innerText = 'Actualiza los datos y permisos del usuario.';
    const profiles = await getAllProfiles(); // Refrescar o usar cache
    const u = profiles.find(p => p.id === userId);
    if (u) {
      document.getElementById('user-email').value = u.email;
      document.getElementById('user-nombre').value = u.nombre_usuario || '';
      document.getElementById('user-is-admin').checked = u.is_admin;
      document.getElementById('user-perm-stock').checked = u.permiso_stock;
      document.getElementById('user-perm-carga').checked = u.permiso_carga_trabajo;
      document.getElementById('user-perm-manual').checked = u.permiso_carga_manual;
      document.getElementById('user-perm-reinicio').checked = u.permiso_reinicio_metricas;
    }
  } else {
    title.innerText = 'Nuevo Usuario';
    sub.innerText = 'Crea un nuevo acceso para el sistema.';
  }
  
  openModal('userModal');
}

async function deleteUser(userId, email) {
  if (userId === currentUser.id) return showToast('No puedes eliminarte a ti mismo', 'error');
  
  if (confirm(`¿Estás seguro de que deseas eliminar permanentemente al usuario ${email}?`)) {
    try {
      showToast('Eliminando usuario...', 'info');
      await manageUser('delete', { id: userId });
      showToast('Usuario eliminado correctamente');
      loadAdminUsers();
    } catch (err) {
      showToast('Error: ' + err.message, 'error');
    }
  }
}

async function togglePerm(userId, field, value) {
  try {
    await updateProfilePermissions(userId, { [field]: value });
    showToast('Permiso actualizado');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ==================================
  UTILIDADES GLOBALES
===================================== */
function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerText = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

function openModal(id) { document.getElementById(id).classList.add('active'); }
function closeModal(id) { document.getElementById(id).classList.remove('active'); }

// Menú desplegable de la barra superior (solo se ve en mobile)
function toggleMenu(forceOpen) {
  const sidebar = document.querySelector('.sidebar');
  const btn = document.getElementById('menu-toggle');
  if (!sidebar) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : !sidebar.classList.contains('menu-open');
  sidebar.classList.toggle('menu-open', open);
  btn?.setAttribute('aria-expanded', String(open));
  btn?.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
}

// Al elegir una opción del menú, se cierra solo
document.getElementById('sidebar-menu')?.addEventListener('click', (e) => {
  if (e.target.closest('.nav-btn')) toggleMenu(false);
});

function switchView(viewId, btnElement, titleText) {
  if (viewId === 'view-admin') loadAdminUsers();
  if (viewId === 'view-conteo') abrirConteo();
  if (viewId === 'view-stock') {
    renderRecentMovements();
    cargarMetricasStock();
    cargarSugerenciasStock();
    cargarSinPasarMTR();
    // Limpiar buscador de stock al entrar
    document.getElementById('stock-search-input').value = '';
    document.getElementById('stock-result-container').classList.add('hidden');
    document.getElementById('stock-empty-state').classList.remove('hidden');
    document.getElementById('articles-container').innerHTML = '';
    addArticleRow();
    toggleStockFormFields();
  }
  
  document.querySelectorAll('.view').forEach(v => {
    v.classList.remove('active');
    v.classList.add('hidden');
  });

  const targetView = document.getElementById(viewId);
  if(targetView) {
    targetView.classList.remove('hidden');
    targetView.classList.add('active');
  }

  document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
  if(btnElement) btnElement.classList.add('active');

  const title = document.getElementById('view-title');
  if(title && titleText) title.innerText = titleText;
}

async function resetCounters() {
  if (!currentProfile?.is_admin && !currentProfile?.permiso_reinicio_metricas) return showToast('No tienes permiso', 'error');
  if (confirm('¿Estás seguro de que deseas reiniciar TODOS los contadores del Dashboard?')) {
    const res = await ApiClient.resetData();
    if(res.success) {
      showToast(res.message);
      const stateRes = await ApiClient.getDashboard();
      updateDashboardUI(stateRes.data);
    } else {
      showToast(res.message, 'error');
    }
  }
}

async function resetStock() {
  if (!currentProfile?.is_admin) return showToast('Solo un administrador puede reiniciar el stock', 'error');
  if (confirm('⚠️ ATENCIÓN: ¿Estás seguro de que deseas borrar permanentemente TODO el historial de stock para comenzar de cero? Esta acción no se puede deshacer.')) {
    try {
      showToast('Borrando historial de stock...', 'info');
      await truncateStockMovimientos();

      // Si los permisos de la tabla (RLS) no dejan borrar, Supabase no da error:
      // simplemente no borra nada. Lo comprobamos antes de avisar que salió bien.
      const quedan = await getRecentStockMovements(1);
      if (quedan.length > 0) {
        showToast('No se borró el historial: revisá los permisos de borrado de stock_movimientos en Supabase', 'error');
        return;
      }
      showToast('📦 Stock reiniciado correctamente');
      
      // Refrescar la vista si estamos en stock
      const stockView = document.getElementById('view-stock');
      if (stockView && stockView.classList.contains('active')) {
        renderRecentMovements();
        cargarMetricasStock();
      }
    } catch (err) {
      showToast('Error al reiniciar stock: ' + err.message, 'error');
    }
  }
}

async function downloadReport() {
  try {
    const wb = XLSX.utils.book_new();
    const reportData = [
      ["Reporte de Control de Depósito - Antigravity"],
      ["Fecha", new Date().toLocaleDateString('es-ES')],
      ["Hora",  new Date().toLocaleTimeString('es-ES')],
      [],
      ["LOGÍSTICA CAMINOS", "Cantidad"],
      ["Flex",     appData.envios.flex],
      ["Turbo",    appData.envios.turbo],
      ["Manuales", appData.envios.manuales],
      ["Subtotal Logística", appData.envios.flex + appData.envios.turbo + appData.envios.manuales],
      [],
      ["OTROS ENVÍOS", "Cantidad"],
      ["Colecta",    appData.envios.colecta],
      ["Transporte", appData.envios.transporte],
      ["Local",      appData.envios.local],
      ["Andreani",   appData.envios.andreani],
      ["Subtotal Otros", appData.envios.colecta + appData.envios.transporte + appData.envios.local + appData.envios.andreani],
      [],
      ["TOTAL ENVÍOS", appData.envios.flex + appData.envios.turbo + appData.envios.manuales + appData.envios.colecta + appData.envios.transporte + appData.envios.local + appData.envios.andreani],
      [],
      ["Control de Calidad", "Cantidad"],
      ["Errores Informados", appData.errores.informados],
      [],
      ["Movimientos Internos", "Cantidad"],
      ["Total Interdepósito", appData.movimientos.interdeposito],
      ["Total Retiros",       appData.movimientos.retiros],
      ["Total General",       appData.movimientos.interdeposito + appData.movimientos.retiros],
      ["Items Únicos",        appData.movimientos.itemsDiferentes]
    ];

    const ws = XLSX.utils.aoa_to_sheet(reportData);
    ws['!cols'] = [{wch: 25}, {wch: 20}];
    XLSX.utils.book_append_sheet(wb, ws, "Reporte_Diario");
    XLSX.writeFile(wb, `Reporte_Antigravity_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast("Reporte descargado correctamente.");
  } catch (err) {
    showToast("Error al generar reporte", "error");
  }
}

/* ==================================
  EXCEL ANDREANI (por fecha)
  Lee las etiquetas Andreani del día elegido (Edge Function
  andreani-listado) y genera un .xlsx: Nombre | Destino | N. de seguimiento
==================================== */
async function generarExcelAndreani() {
  if (!currentProfile?.is_admin && !currentProfile?.permiso_carga_trabajo) {
    showToast('Sin permisos para generar el Excel.', 'error');
    return;
  }

  // Fecha del selector (YYYY-MM-DD) → carpeta Andreani "DD-MM"
  const dateInput = document.getElementById('dashboard-date')?.value;
  const base = dateInput ? new Date(dateInput + 'T00:00:00') : new Date();
  const dd = String(base.getDate()).padStart(2, '0');
  const mm = String(base.getMonth() + 1).padStart(2, '0');
  const folderName = `${dd}-${mm}`;

  const btn = document.querySelector('button[onclick="generarExcelAndreani()"]');
  const original = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '⚡ Generando...'; }
  showToast(`Leyendo etiquetas Andreani del ${folderName}...`, 'info');

  try {
    const token = currentSession ? currentSession.access_token : SUPABASE_ANON;
    const res = await fetch(`${SUPABASE_URL}/functions/v1/andreani-listado`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: folderName })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error en la función');

    const rows = data.rows || [];
    if (rows.length === 0) {
      showToast(`No hay etiquetas Andreani para el ${folderName}.`, 'error');
      return;
    }

    // Si las etiquetas no se pudieron leer, avisamos en vez de bajar un Excel vacío:
    // suele significar que Andreani cambió el diseño y hay que ajustar el parser.
    const ilegibles = rows.filter(r => !r.tracking && !r.nombre).length;
    if (ilegibles === rows.length) {
      showToast(`No se pudo leer ninguna de las ${rows.length} etiquetas del ${folderName}. ¿Cambió el diseño de Andreani?`, 'error');
      return;
    }

    // Armar hoja: Nombre | Destino | N. de seguimiento
    const aoa = [
      ['Nombre', 'Destino', 'N. de seguimiento'],
      ...rows.map(r => [r.nombre || '', r.destino || '', r.tracking || ''])
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 28 }, { wch: 60 }, { wch: 20 }];
    // Encabezados en negrita (si el build de SheetJS lo soporta)
    ['A1', 'B1', 'C1'].forEach(c => { if (ws[c]) ws[c].s = { font: { bold: true } }; });
    // N° de seguimiento como TEXTO (evita notación científica / pérdida de dígitos)
    for (let i = 0; i < rows.length; i++) {
      const cell = 'C' + (i + 2);
      if (ws[cell]) { ws[cell].t = 's'; ws[cell].z = '@'; }
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `ANDREANI ${folderName}`);
    XLSX.writeFile(wb, `ANDREANI ${folderName}.xlsx`);
    showToast(
      `Excel generado: ${rows.length} envíos del ${folderName}.` +
      (ilegibles ? ` ⚠️ ${ilegibles} etiqueta(s) sin leer.` : ''),
      ilegibles ? 'info' : 'success'
    );
  } catch (err) {
    console.error('Error Excel Andreani:', err);
    showToast('⚠️ Error: ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = original; }
  }
}

// Lógica de carga de archivos (Drag & Drop)
const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('fileInput');

if (dropZone) {
  dropZone.onclick = () => fileInput.click();
  dropZone.ondragover = (e) => { e.preventDefault(); dropZone.classList.add('dragover'); };
  dropZone.ondragleave = () => { dropZone.classList.remove('dragover'); };
  dropZone.ondrop = (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if(e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  };
}

if (fileInput) {
  fileInput.onchange = (e) => { if(e.target.files.length) handleFile(e.target.files[0]); };
}

async function handleFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const status = document.getElementById('uploadStatus');
  const text = document.getElementById('uploadStatusText');
  
  if (dropZone) dropZone.classList.add('hidden');
  if (status) status.classList.remove('hidden');

  try {
    if (ext === 'xlsx' || ext === 'xls') {
      if (text) text.innerText = "Procesando Excel...";
      const reader = new FileReader();
      reader.onload = async (e) => {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, {type: 'array'});
        let parsed = {
          colecta: null, turbo: null, flex: null, andreani: null, errores: null,
          movimientos: { interdeposito: 0, retiros: 0, items: new Set(), detalles: [] },
          hasMovimientos: false
        };
        
        const sumSheet = (sheetName) => {
          let total = 0;
          if(workbook.Sheets[sheetName]) {
            XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {header: 1}).forEach((row, i) => {
              if(i > 0 && row[1] && !isNaN(row[1]) && row[0] !== 'Total') total += parseInt(row[1]);
            });
            return total;
          }
          return null;
        };

        parsed.colecta = sumSheet('Colecta');
        parsed.turbo = sumSheet('Turbo');
        parsed.flex = sumSheet('Flex');
        parsed.andreani = sumSheet('Andreani');

        if(workbook.Sheets['Errores informados']) {
          parsed.errores = 0;
          XLSX.utils.sheet_to_json(workbook.Sheets['Errores informados'], {header: 1}).forEach((row, i) => {
            if(i > 0 && (row[0] || row[1] || row[2])) parsed.errores++;
          });
        }

        if(workbook.Sheets['Movimientos']) {
          parsed.hasMovimientos = true;
          XLSX.utils.sheet_to_json(workbook.Sheets['Movimientos'], {header: 1}).forEach((row, i) => {
            if(i > 0 && row[0] && row[2] && !isNaN(row[2])) {
              const tipo = row[0].toString().trim().toLowerCase();
              const cant = parseInt(row[2]);
              const item = row[1] ? row[1].toString().trim() : '';
              let dep = 'No especificado';
              if(tipo.includes('interdeposito')) { parsed.movimientos.interdeposito += cant; dep = 'Gaona 3735'; }
              else if(tipo.includes('retiro')) { parsed.movimientos.retiros += cant; dep = 'Concordia 926'; }
              if(item) {
                parsed.movimientos.items.add(item);
                parsed.movimientos.detalles.push({ item, tipo: row[0], cantidad: cant, deposito: dep });
              }
            }
          });
        }
        
        const res = await ApiClient.uploadData(file, parsed);
        if(res.success) showToast(res.message); else showToast(res.message, 'error');
        closeModal('uploadModal');
        initDashboard();
        if (status) status.classList.add('hidden');
        if (dropZone) dropZone.classList.remove('hidden');
      };
      reader.readAsArrayBuffer(file);
    } else {
      showToast('Formato no soportado', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// Cierre de sesión y modals
window.onclick = (e) => { if (e.target.classList.contains('modal')) e.target.classList.remove('active'); };

// ─────────────────────────────────────────────
// INITIALIZATION & EVENT LISTENERS
// ─────────────────────────────────────────────

function initEventListeners() {
  // Verificar localStorage
  try {
    localStorage.setItem('test', '1');
    localStorage.removeItem('test');
  } catch (e) {
    alert('⚠️ ERROR: Tu navegador tiene bloqueado el almacenamiento local (LocalStorage). Esto impedirá que inicies sesión. Revisa la configuración de privacidad.');
  }

  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.onsubmit = async (e) => {
      e.preventDefault();
      const email = document.getElementById('login-email').value;
      const pass = document.getElementById('login-password').value;
      const submitBtn = loginForm.querySelector('button[type="submit"]');
      
      try {
        if (submitBtn) {
           submitBtn.disabled = true;
           submitBtn.innerText = 'Verificando...';
        }
        
        console.log('Iniciando signIn para:', email);
        const data = await signIn(email, pass);
        console.log('SignIn exitoso:', data);
        
        if (!data.access_token) {
          throw new Error('No se recibió un token de acceso válido.');
        }

        showToast('Sesión iniciada correctamente');
        
        const overlay = document.getElementById('view-login');
        if (overlay) overlay.classList.add('hidden');
        
        await checkAuth();
      } catch (err) {
        console.error('Error fatal en login:', err);
        alert('❌ Error al iniciar sesión: ' + err.message);
        if (submitBtn) {
           submitBtn.disabled = false;
           submitBtn.innerText = 'Iniciar Sesión';
        }
      }
    };
  }

  const movForm = document.getElementById('movForm');
  if (movForm) {
    movForm.onsubmit = async (e) => {
      e.preventDefault();
      const res = await ApiClient.submitMovimiento({
        tipo: document.getElementById('movTipo').value,
        cantidad: document.getElementById('movCant').value
      });
      if(res.success) {
        showToast(res.message);
        closeModal('movModal');
        initDashboard();
      } else showToast(res.message, 'error');
    };
  }

  // Stock form se maneja arriba con document.getElementById('stock-move-form').onsubmit

  const userForm = document.getElementById('userForm');
  if (userForm) {
    userForm.onsubmit = async (e) => {
      e.preventDefault();
      const id = document.getElementById('user-id').value;
      const email = document.getElementById('user-email').value;
      const password = document.getElementById('user-password').value;
      
      const userData = {
        id: id || undefined,
        email,
        password: password || undefined,
        is_admin: document.getElementById('user-is-admin').checked,
        permiso_stock: document.getElementById('user-perm-stock').checked,
        permiso_carga_trabajo: document.getElementById('user-perm-carga').checked,
        permiso_carga_manual: document.getElementById('user-perm-manual').checked,
        permiso_reinicio_metricas: document.getElementById('user-perm-reinicio').checked
      };

      const nombreUsuario = document.getElementById('user-nombre').value;

      try {
        const action = id ? 'update' : 'create';
        showToast(id ? 'Actualizando...' : 'Creando...', 'info');

        // Al editar, guardamos primero el nombre: si está repetido, no se toca nada más
        if (id) await updateNombreUsuario(id, nombreUsuario);

        await manageUser(action, userData);

        // Cuenta nueva: el perfil recién existe ahora, lo buscamos por email
        if (!id && nombreUsuario.trim()) {
          try {
            const nuevo = await getProfileByEmail(email);
            if (!nuevo) throw new Error('no se encontró el perfil nuevo');
            await updateNombreUsuario(nuevo.id, nombreUsuario);
          } catch (errNombre) {
            showToast('Usuario creado, pero no se guardó el nombre de usuario: ' + errNombre.message + '. Editalo desde la lista.', 'error');
            closeModal('userModal');
            loadAdminUsers();
            return;
          }
        }

        showToast(`Usuario ${id ? 'actualizado' : 'creado'} correctamente`);
        closeModal('userModal');
        loadAdminUsers();
      } catch (err) {
        showToast('Error: ' + err.message, 'error');
      }
    };
  }
}

// { id de cuenta → nombre de usuario } (lo define el admin en Administración)
let nombresUsuarios = {};

// Nombre a mostrar del usuario que cargó el movimiento
function autorDeMovimiento(m) {
  // creado_por_email lo completa la base (ver supabase/migrations). Si todavía no
  // está, al menos reconocemos los movimientos propios por el id.
  const email = m.creado_por_email ||
    (m.creado_por && m.creado_por === currentUser?.id ? currentUser.email : '');
  const nombre = (m.creado_por && nombresUsuarios[m.creado_por]) || (email ? email.split('@')[0] : '');
  return nombre ? { corto: nombre, completo: email || nombre } : null;
}

// Solo el que cargó el movimiento o un administrador lo puede eliminar
function puedeEliminarMovimiento(m) {
  if (!m.id) return false;
  if (currentProfile?.is_admin) return true;
  return !!m.creado_por && m.creado_por === currentUser?.id;
}

// Movimientos que se ven en "Última Actividad", por id (para abrir la edición)
let movimientosRecientes = new Map();

// El administrador puede modificar el movimiento de cualquier usuario
function puedeEditarMovimiento(m) {
  return !!m.id && !!currentProfile?.is_admin;
}

function abrirEdicionMovimiento(id) {
  const m = movimientosRecientes.get(id);
  if (!m) return showToast('No se encontró el movimiento: refrescá la lista', 'error');

  const form = document.getElementById('stock-edit-form');
  limpiarErroresForm(form);

  // Tipo y depósitos son texto libre: se muestran tal cual están guardados
  document.getElementById('se-id').value = m.id;
  document.getElementById('se-tipo').value = m.tipo || '';
  document.getElementById('se-origen').value = m.deposito_origen || '';
  document.getElementById('se-destino').value = m.deposito_destino || '';
  document.getElementById('se-sku').value = normalizarSku(m.sku);
  document.getElementById('se-cantidad').value = m.cantidad ?? '';

  const btnVariacion = form.querySelector('.stock-variaciones-head button');
  form.querySelector('.variations-container').innerHTML = '';
  (Array.isArray(m.variaciones) ? m.variaciones : []).forEach(v => {
    addVariationRow(btnVariacion, v.nombre ?? '', v.valor ?? '');
  });

  toggleStockEditFields();

  // MTR: lo que ya pasó (o se está pasando) solo cambia las variaciones. Uno que todavía no pasó
  // pide el artículo de MTR como al cargarlo (los de antes de la conexión no van a MTR).
  const bloqueado = bloqueadoPorMTR(m);
  form.dataset.bloqueadoMtr = bloqueado ? '1' : '0';
  form.dataset.mtrAplica = !bloqueado && ['pendiente', 'error'].includes(m.mtr_estado) ? '1' : '0';
  ['se-tipo', 'se-origen', 'se-destino', 'se-sku', 'se-cantidad'].forEach(id => {
    document.getElementById(id).disabled = bloqueado;
  });
  const contMtr = form.querySelector('.mtr-articulo');
  contMtr.hidden = true;
  contMtr.innerHTML = '';
  delete contMtr.dataset.sku;
  delete contMtr.dataset.mtrId;
  contMtr.dataset.inicial = m.mtr_id || '';
  actualizarArticulosMTR(form);

  const autor = autorDeMovimiento(m);
  const fecha = new Date(m.fecha).toLocaleString('es-ES', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  const enMtr = m.mtr_transferencia_id
    ? `Ya pasó a MTR (${m.mtr_transferencia_numero || 'transferencia ' + m.mtr_transferencia_id}): solo se pueden cambiar las variaciones. Para corregir el resto, cargá otro interdepósito al revés.`
    : bloqueado ? 'Se está pasando a MTR o no se sabe si llegó: reintentalo antes de cambiar el artículo, la cantidad o los depósitos.' : '';
  document.getElementById('stockEditSub').textContent =
    `Cargado por ${autor ? autor.corto : 'un usuario desconocido'} el ${fecha}. El autor y la fecha no cambian.` +
    (enMtr ? ` ${enMtr}` : '');

  openModal('stockEditModal');
  (bloqueado ? form.querySelector('.stock-variaciones-head button') : document.getElementById('se-tipo')).focus();
}

document.getElementById('stock-edit-form').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;

  const tipoSel = document.getElementById('se-tipo');
  const origenSel = document.getElementById('se-origen');
  const destinoSel = document.getElementById('se-destino');
  const skuInput = document.getElementById('se-sku');
  const cantidadInput = document.getElementById('se-cantidad');
  const varRows = form.querySelectorAll('.variation-row');

  const id = document.getElementById('se-id').value;
  const btn = form.querySelector('button[type="submit"]');

  // Ya pasó a MTR (o se está pasando): solo las variaciones
  if (form.dataset.bloqueadoMtr === '1') {
    const errVar = validarArticuloStock(skuInput, cantidadInput, varRows)
      .filter(([campo]) => campo.closest('.variation-row'));
    if (errVar.length) return mostrarErroresForm(form, errVar);
    limpiarErroresForm(form);
    btn.disabled = true;
    try {
      const ok = await updateStockMovimiento(id, { soloVariaciones: true, variaciones: leerVariaciones(varRows) });
      if (!ok) return showToast('No se pudo guardar: solo un administrador puede modificar movimientos de otros usuarios', 'error');
      showToast('Movimiento actualizado');
      closeModal('stockEditModal');
      renderRecentMovements();
    } catch (err) {
      showToast('Error al guardar: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
    }
    return;
  }

  const errores = [
    ...validarCabeceraStock(tipoSel, origenSel, destinoSel),
    ...validarArticuloStock(skuInput, cantidadInput, varRows)
  ];
  toggleStockEditFields(); // por si se mandó con Enter sin salir del tipo

  // Todavía no pasó a MTR y sigue yendo: el artículo de MTR, como al cargarlo
  const vaMtr = !errores.length && formVaAMtr(form);
  let mtr = {};
  if (vaMtr) {
    btn.disabled = true;
    try {
      mtr = articuloMTRDeFila(form, await asegurarCatalogoStockMTR());
    } catch (err) {
      return showToast(`No se pudo leer el catálogo de MTR: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
    if (mtr.error) errores.push(mtr.error);
  }
  if (errores.length) return mostrarErroresForm(form, errores);
  limpiarErroresForm(form);

  btn.disabled = true;
  try {
    const ok = await updateStockMovimiento(id, {
      sku: skuInput.value,
      tipo: tipoSel.value,
      cantidad: cantidadInput.value,
      ...depositosAGuardar(tipoSel.value, origenSel.value, destinoSel.value),
      variaciones: leerVariaciones(varRows),
      ...(vaMtr ? { mtr_id: mtr.mtr_id } : {})
    });
    if (!ok) {
      showToast('No se pudo guardar: solo un administrador puede modificar movimientos de otros usuarios', 'error');
      return;
    }
    showToast('Movimiento actualizado');
    closeModal('stockEditModal');
    // Corregido antes de pasar a MTR: se prueba pasarlo de nuevo
    if (vaMtr) pasarInterdepositosAMTR([id]);
    renderRecentMovements();
    cargarMetricasStock();
    cargarSugerenciasStock();
    if (document.getElementById('stockSearchModal').classList.contains('active')) {
      searchStock();
    }
  } catch (err) {
    showToast('Error al guardar: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
};

async function eliminarMovimientoStock(id, btn) {
  if (!confirm('¿Eliminar este movimiento de stock? El stock del SKU se recalcula sin él. No se puede deshacer.')) return;

  if (btn) btn.disabled = true;
  try {
    const ok = await deleteStockMovimiento(id);
    if (!ok) {
      showToast('No se pudo eliminar: solo quien cargó el movimiento o un administrador puede hacerlo', 'error');
      return;
    }
    showToast('Movimiento eliminado');
    renderRecentMovements();
    cargarMetricasStock();
    if (document.getElementById('stockSearchModal').classList.contains('active')) {
      searchStock();
    }
  } catch (err) {
    showToast('Error al eliminar: ' + err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function renderRecentMovements() {
  const table = document.getElementById('recent-movements-table');
  if (!table) return;

  try {
    // Los nombres son opcionales: si la función todavía no existe en la base,
    // seguimos con el email como respaldo.
    const [movs, nombres] = await Promise.all([
      getRecentStockMovements(20),
      getNombresUsuarios().catch(err => {
        console.warn('Sin nombres de usuario (¿falta correr la migración?):', err.message);
        return null;
      })
    ]);
    if (nombres) nombresUsuarios = nombres;
    movimientosRecientes = new Map(movs.map(m => [m.id, m]));

    if (movs.length === 0) {
      table.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 20px; color: var(--neutral);">No hay actividad reciente registrada</td></tr>';
      return;
    }

    table.innerHTML = movs.map(m => {
      const fecha = new Date(m.fecha).toLocaleString('es-ES', { 
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' 
      });
      // Tipo, depósitos y SKU son texto libre: todo lo que va al HTML pasa por escaparHtml
      const depos = escaparHtml(textoDepositos(m));
      const sku = escaparHtml(m.sku);

      let varHtml = '';
      if (m.variaciones && Array.isArray(m.variaciones) && m.variaciones.length > 0) {
        varHtml = `<div style="font-size: 10px; color: var(--neutral); margin-top: 4px;">
          ${m.variaciones.map(v => `${escaparHtml(v.nombre)}: ${escaparHtml(v.valor)}`).join(' | ')}
        </div>`;
      }

      const autor = autorDeMovimiento(m);
      const autorHtml = autor
        ? `<span class="mov-autor" title="${autor.completo}">${autor.corto}</span>`
        : '<span style="color: var(--neutral);">—</span>';

      const botonEditar = puedeEditarMovimiento(m) ? `
        <button type="button" class="btn-edit" onclick="abrirEdicionMovimiento('${m.id}')"
                aria-label="Editar movimiento de ${sku}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
          <span>Editar</span>
        </button>` : '';

      // Lo que ya pasó a MTR (o se está pasando) no se borra: se corrige con otro al revés
      const botonEliminar = puedeEliminarMovimiento(m) && !bloqueadoPorMTR(m) ? `
        <button type="button" class="btn-remove" onclick="eliminarMovimientoStock('${m.id}', this)"
                aria-label="Eliminar movimiento de ${sku}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6M14 11v6" />
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </svg>
          <span>Eliminar</span>
        </button>` : '';

      // Sin botones la celda queda vacía (en mobile se oculta con :empty)
      const accionHtml = (botonEditar || botonEliminar)
        ? `<div class="mov-acciones-btns">${botonEditar}${botonEliminar}</div>` : '';

      return `
        <tr>
          <td data-label="Usuario">${autorHtml}</td>
          <td data-label="Fecha/Hora">${fecha}</td>
          <td data-label="SKU">
            <div>
              <strong style="color: var(--primary); cursor: pointer;" data-sku="${sku}"
                      onclick="abrirBuscadorSku(this.dataset.sku)">
                ${sku}
              </strong>
              ${varHtml}
            </div>
          </td>
          <td data-label="Tipo"><span class="${claseBadgeTipo(m.tipo)}">${escaparHtml(m.tipo)}</span></td>
          <td data-label="Cant." style="font-weight: 600;">${m.cantidad}</td>
          <td data-label="Depósitos" style="font-size: 12px; color: var(--text-secondary);">${depos}${estadoMTRHtml(m)}</td>
          <td class="mov-acciones">${accionHtml}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    table.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--danger);">Error al cargar actividad: ${err.message}</td></tr>`;
  }
}

/* ==================================
  MÉTRICAS DE INTERDEPÓSITO
  Qué artículos se mueven seguido entre depósitos y cuánto se lleva
  habitualmente. Alimenta la sección de métricas y el aviso del formulario.
===================================== */

// Si cambiás estos números, actualizá también los textos de la sección en index.html.
// Período que miran las métricas y el aviso (en días, contando hoy)
const METRICAS_DIAS = 30;
// Rutinario: se llevó por la misma ruta en al menos esta cantidad de días distintos del período
const RUTINA_MIN_DIAS = 3;
// Filas mínimas del ranking (los rutinarios se muestran siempre, aunque sean más)
const METRICAS_TOP = 10;

// Estadísticas por SKU + ruta. La llena cargarMetricasStock().
let metricasInterdeposito = new Map();

function claveRuta(sku, origen, destino) {
  return `${sku}|${origen}|${destino}`;
}

// "AAAA-MM-DD" en hora local, para agrupar los movimientos por día
function diaLocal(fecha) {
  const d = new Date(fecha);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function mediana(numeros) {
  const orden = [...numeros].sort((a, b) => a - b);
  const medio = Math.floor(orden.length / 2);
  return orden.length % 2 ? orden[medio] : (orden[medio - 1] + orden[medio]) / 2;
}

function escaparHtml(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Agrupa los interdepósitos por SKU + ruta (origen → destino).
// "habitual" = mediana de lo que se llevó por día: si un mismo día se cargó el SKU
// en varias filas o viajes, se suman, y un día raro (muy alto o muy bajo) no la mueve.
function calcularMetricasInterdeposito(movs) {
  const grupos = new Map();
  movs.forEach(m => {
    // Interdepósitos viejos sin origen o destino: no tienen ruta, no cuentan
    if (!m.deposito_origen || !m.deposito_destino) return;
    const sku = normalizarSku(m.sku);
    const clave = claveRuta(sku, m.deposito_origen, m.deposito_destino);
    if (!grupos.has(clave)) {
      grupos.set(clave, {
        sku, origen: m.deposito_origen, destino: m.deposito_destino,
        movimientos: 0, unidades: 0, porDia: new Map(), ultimo: m.fecha
      });
    }
    const g = grupos.get(clave);
    const cantidad = Number(m.cantidad) || 0;
    const dia = diaLocal(m.fecha);
    g.movimientos++;
    g.unidades += cantidad;
    g.porDia.set(dia, (g.porDia.get(dia) || 0) + cantidad);
    if (new Date(m.fecha) > new Date(g.ultimo)) g.ultimo = m.fecha;
  });

  const metricas = new Map();
  grupos.forEach((g, clave) => {
    metricas.set(clave, {
      sku: g.sku, origen: g.origen, destino: g.destino,
      movimientos: g.movimientos,
      unidades: g.unidades,
      dias: g.porDia.size,
      habitual: Math.round(mediana([...g.porDia.values()])),
      ultimo: g.ultimo,
      rutinario: g.porDia.size >= RUTINA_MIN_DIAS
    });
  });
  return metricas;
}

async function cargarMetricasStock() {
  const tabla = document.getElementById('metricas-stock-table');
  if (!tabla) return;

  try {
    const desde = new Date();
    desde.setHours(0, 0, 0, 0);
    desde.setDate(desde.getDate() - (METRICAS_DIAS - 1));
    const movs = await getInterdepositosDesde(desde);
    metricasInterdeposito = calcularMetricasInterdeposito(movs);
    renderMetricasStock();
  } catch (err) {
    metricasInterdeposito = new Map();
    tabla.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--danger);">Error al cargar métricas: ${escaparHtml(err.message)}</td></tr>`;
  }
  actualizarAvisosRutina();
}

function renderMetricasStock() {
  const tabla = document.getElementById('metricas-stock-table');
  const numero = n => n.toLocaleString('es-AR');

  // Más días con movimiento primero; a igual frecuencia, más unidades
  const lista = [...metricasInterdeposito.values()].sort((a, b) =>
    b.dias - a.dias || b.unidades - a.unidades || a.sku.localeCompare(b.sku));
  const rutinarios = lista.filter(m => m.rutinario);

  document.getElementById('met-movimientos').textContent = numero(lista.reduce((s, m) => s + m.movimientos, 0));
  document.getElementById('met-unidades').textContent = numero(lista.reduce((s, m) => s + m.unidades, 0));
  document.getElementById('met-rutinarios').textContent = numero(new Set(rutinarios.map(m => m.sku)).size);

  const visibles = lista.slice(0, Math.max(METRICAS_TOP, rutinarios.length));
  const resto = lista.length - visibles.length;
  document.getElementById('metricas-stock-resto').textContent =
    resto > 0 ? `Se muestran los ${visibles.length} artículos que más se movieron; hay ${resto} más con movimientos ocasionales.` : '';

  if (!lista.length) {
    tabla.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 20px; color: var(--neutral);">No hubo interdepósitos en los últimos ${METRICAS_DIAS} días</td></tr>`;
    return;
  }

  tabla.innerHTML = visibles.map(m => {
    const sku = escaparHtml(m.sku);
    const ultimo = new Date(m.ultimo).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' });
    const frecuencia = m.rutinario
      ? `<span class="badge rutinario" title="Se llevó ${m.dias} días distintos en los últimos ${METRICAS_DIAS}: conviene llevar al menos ${m.habitual} por vez">Rutinario</span>`
      : '<span class="badge ocasional">Ocasional</span>';
    return `
      <tr>
        <td data-label="SKU" class="cell-title">
          <button type="button" class="sku-link" data-sku="${sku}" onclick="abrirBuscadorSku(this.dataset.sku)"
                  aria-label="Ver stock de ${sku}">${sku}</button>
        </td>
        <td data-label="Ruta" class="cell-ruta" style="font-size: 12px; color: var(--text-secondary);"
            title="${escaparHtml(m.origen)} → ${escaparHtml(m.destino)}">${escaparHtml(depositoCorto(m.origen))} → ${escaparHtml(depositoCorto(m.destino))}</td>
        <td data-label="Días">${m.dias}</td>
        <td data-label="Unidades" style="font-weight: 600;">${numero(m.unidades)}</td>
        <td data-label="Habitual/día">${numero(m.habitual)}</td>
        <td data-label="Último">${ultimo}</td>
        <td data-label="Frecuencia">${frecuencia}</td>
      </tr>`;
  }).join('');
}

// "Gaona 3735" → "Gaona": en la tabla de métricas alcanza con el nombre (la dirección va en el title).
// Un depósito sin número al final queda entero ("Depósito Norte").
function depositoCorto(deposito) {
  return String(deposito || '').replace(/\s+\d+$/, '');
}

function abrirBuscadorSku(sku) {
  document.getElementById('stock-search-input').value = sku;
  openModal('stockSearchModal');
  searchStock();
}

// Aviso en el formulario: si el artículo se lleva seguido por esa ruta y la cantidad
// cargada es menor a la habitual, lo dice debajo del artículo. Es solo un consejo:
// no frena el registro. Si el mismo SKU está en varias filas, se compara la suma.
function actualizarAvisosRutina() {
  // Lo escrito pasa a como se guarda ("interdepósito" → "Interdeposito"), igual que al registrar
  const tipo = canonizarTipo(document.getElementById('sm-tipo').value);
  const origen = canonizarDeposito(document.getElementById('sm-origen').value);
  const destino = canonizarDeposito(document.getElementById('sm-destino').value);
  const filas = [...document.querySelectorAll('#articles-container .article-row')];

  const leerFila = fila => ({
    sku: normalizarSku(fila.querySelector('.sm-sku').value),
    cantidad: Number(fila.querySelector('.sm-cantidad').value)
  });

  const totalPorSku = new Map();
  filas.forEach(fila => {
    const { sku, cantidad } = leerFila(fila);
    if (sku && cantidad > 0) totalPorSku.set(sku, (totalPorSku.get(sku) || 0) + cantidad);
  });

  filas.forEach(fila => {
    const aviso = fila.querySelector('.aviso-rutina');
    if (!aviso) return;
    const { sku, cantidad } = leerFila(fila);
    const m = tipo === 'Interdeposito' && origen && destino && cantidad > 0
      ? metricasInterdeposito.get(claveRuta(sku, origen, destino))
      : null;
    const mostrar = m && m.rutinario && totalPorSku.get(sku) < m.habitual;

    // El texto no incluye lo que se está tipeando: así no se reescribe (ni se vuelve
    // a anunciar en lectores de pantalla) con cada tecla, solo al aparecer o cambiar de SKU.
    const clave = mostrar ? claveRuta(sku, origen, destino) : '';
    if (aviso.dataset.clave === clave) return;
    aviso.dataset.clave = clave;
    aviso.innerHTML = mostrar ? `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
        <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
        <line x1="12" y1="22.08" x2="12" y2="12" />
      </svg>
      <div>
        <strong>Este artículo lo movemos con regularidad</strong>
        <span>En los últimos ${METRICAS_DIAS} días se llevó ${m.dias} días de ${escaparHtml(origen)} a ${escaparHtml(destino)},
          unas ${m.habitual.toLocaleString('es-AR')} unidades por día. Deberíamos llevar más cantidad.</span>
      </div>` : '';
  });
}

// Reloj
setInterval(() => {
  const el = document.getElementById('reloj');
  if (el) el.innerText = new Date().toLocaleTimeString('es-ES');
}, 1000);

/* ==================================
  CONTEO DE INVENTARIO (vista "Conteo")
  Se recorre el depósito sector por sector y se carga cuánto hay de cada artículo.
  - Los artículos salen de la planilla de MTR (Inventario → «Actualizar stock con Excel»),
    identificados por su ID (V… / P…): el SKU está vacío en muchas filas.
  - Un conteo = artículo + sector + cantidad. El total de un artículo es la suma de sus
    sectores. Cargar de nuevo el mismo artículo en el mismo sector reemplaza (no suma).
  - Al cerrar un sector: con una planilla recién bajada de MTR, la web completa «Stock nuevo»
    de los artículos que falta subir (con el total de todos sus sectores) y devuelve el mismo
    archivo: solo cambian esos números, así MTR recibe exactamente su formato. Lo que no se
    contó queda como vino. Después se marcan como subidos para no volver a mandarlos (si se
    mandaran de nuevo, pisarían las ventas que hubo en el medio).
  Tablas: inventarios, inventario_articulos, inventario_conteos (migración 20261215).
===================================== */

// Encabezados de la planilla de MTR que usa la web. Se buscan por nombre (sin importar
// tildes ni mayúsculas), así no importa si MTR cambia el orden de las columnas.
const COLUMNAS_MTR = {
  id: 'ID', codigo: 'Código del producto', sku: 'SKU', producto: 'Producto', talle: 'Talle',
  color: 'Color', tela: 'Tela', stockActual: 'Stock actual', stockNuevo: 'Stock nuevo'
};
const CONTEO_MAX_RESULTADOS = 12;     // artículos que muestra el buscador
const CONTEO_MAX_CANTIDAD = 100000;   // tope de un casillero (evita un número tipeado de más)

const conteo = {
  inventario: null,          // inventario abierto (fila de inventarios) o null
  catalogo: [],              // filas de la planilla de MTR (kits incluidos)
  porId: new Map(),          // mtr_id → artículo
  productos: [],             // artículos que llevan stock, agrupados por producto
  productoPorClave: new Map(),
  productoDeId: new Map(),   // mtr_id → producto
  conteos: [],               // conteos del inventario abierto
  sector: localStorage.getItem('conteo_sector') || '',
  abierto: null,             // producto con la grilla abierta
  resultados: [],            // último resultado del buscador
  envio: null,               // Excel para MTR en preparación
  subida: null,              // «Subir a MTR» por la API: lo revisado, listo para aplicar
  mtr: { estado: null, catalogo: null, catalogoEn: 0, turno: 0 }, // datos de la API de MTR
  wsp: { items: [], ignorados: [], ajustes: new Map(), espera: 0 }, // «Cargar desde WhatsApp»
  wspIndice: null,           // lo que usa el lector de mensajes (se arma con el catálogo)
  hist: { resultados: [], abierto: null, turno: 0 }, // «Historial de conteos»
  listo: false,              // ya se cargó una vez el catálogo
  eventos: false             // eventos de la vista ya conectados
};

const $c = id => document.getElementById(id);

// Minúsculas y sin tildes, para buscar: "Calzá" → "calza"
const normalizarBusqueda = t => String(t ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// Sin repetir y en el orden en que aparecen (el texto vacío también cuenta)
const unicosEnOrden = lista => [...new Set(lista)];
const sumaCantidades = filas => filas.reduce((s, c) => s + (Number(c.cantidad) || 0), 0);
const conSigno = n => (n > 0 ? '+' : '') + fmtNum(n);
const plural = (n, uno, varios) => `${fmtNum(n)} ${n === 1 ? uno : varios}`;
// Alguna vez se subió a MTR (aunque después se haya editado): MTR tiene esa cantidad en su total
const seSubio = c => c.subido_cantidad !== null && c.subido_cantidad !== undefined;
const textoVariante = a => [a.talle, a.color, a.tela].filter(Boolean).join(' · ');
const claveProducto = a => `${a.codigo || ''}|${a.producto}`;
const fechaCorta = iso => new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fechaHoraCorta = iso => new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// Enter de verdad (no el que confirma un texto en un teclado con IME)
const esEnter = e => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229;

// La base no deja cambiar un inventario terminado (migración 20261217). Pasa si alguien tenía la
// página abierta desde antes de que el admin lo terminara: se avisa y se trae el inventario actual.
function avisarSiInventarioTerminado(err) {
  if (!/inventario ya está terminado/i.test(err?.message || '')) return false;
  showToast('Ese inventario ya se terminó: no se guardó. Ahora se ve el inventario actual.', 'error');
  cargarConteo({ catalogo: false });
  return true;
}

async function abrirConteo() {
  iniciarEventosConteo();
  await cargarConteo();
}

// Trae el inventario abierto y sus conteos (y el catálogo, la primera vez o si se pide)
async function cargarConteo({ catalogo = !conteo.listo } = {}) {
  const sub = $c('conteo-sub');
  try {
    const [cat, inv] = await Promise.all([
      catalogo ? getCatalogoInventario() : null,
      getInventarioAbierto()
    ]);
    if (cat) usarCatalogo(cat);
    conteo.inventario = inv;
    conteo.conteos = inv ? await getConteosInventario(inv.id) : [];
    conteo.listo = true;
    renderConteo();
    refrescarHistorialConteo();
  } catch (err) {
    console.error('[Conteo]', err);
    const falta = /inventari/i.test(err.message) && /(does not exist|schema cache|404)/i.test(err.message);
    sub.textContent = falta
      ? 'Falta crear las tablas del conteo en Supabase (migración 20261215_inventario_conteo.sql).'
      : 'No se pudo cargar el conteo: ' + err.message;
  }
}

function usarCatalogo(filas) {
  conteo.catalogo = filas;
  conteo.wspIndice = null;
  conteo.porId = new Map(filas.map(a => [a.mtr_id, a]));
  const grupos = new Map();
  filas.forEach(a => {
    if (!a.lleva_stock) return; // kits y artículos sin stock: no se cuentan
    const clave = claveProducto(a);
    if (!grupos.has(clave)) grupos.set(clave, { clave, codigo: a.codigo || '', producto: a.producto, variantes: [] });
    grupos.get(clave).variantes.push(a);
  });
  conteo.productoPorClave = grupos;
  conteo.productos = [...grupos.values()];
  conteo.productoDeId = new Map();
  conteo.productos.forEach(p => {
    p.variantes.sort((x, y) => x.orden - y.orden); // los talles quedan en el orden de MTR (S, M, L…)
    p.variantes.forEach(v => conteo.productoDeId.set(v.mtr_id, p));
    p.codigoNorm = normalizarBusqueda(p.codigo);
    p.busqueda = normalizarBusqueda([p.codigo, p.producto, ...p.variantes.flatMap(v => [v.sku, v.tela])]
      .filter(Boolean).join(' '));
  });
}

/* ---------- Pantalla ---------- */

function renderConteo() {
  const inv = conteo.inventario;
  const hayCatalogo = conteo.productos.length > 0;
  const listo = hayCatalogo && !!inv;
  const vacio = $c('conteo-vacio');

  ['conteo-acciones', 'conteo-panel', 'conteo-contar', 'conteo-lista-sec']
    .forEach(id => $c(id).classList.toggle('hidden', !listo));
  // El historial se puede consultar aunque no haya un inventario abierto
  $c('conteo-historial-sec').classList.toggle('hidden', !hayCatalogo);
  vacio.classList.toggle('hidden', listo);
  $c('conteo-btn-terminar').classList.toggle('hidden', !(inv && currentProfile?.is_admin));
  $c('conteo-titulo').textContent = inv ? inv.nombre : 'Conteo de inventario';

  const variantes = conteo.productos.reduce((s, p) => s + p.variantes.length, 0);
  const ultimaPlanilla = conteo.catalogo.reduce((m, a) => (a.actualizado_en > m ? a.actualizado_en : m), '');
  const textoPlanilla = hayCatalogo
    ? `Planilla de MTR: ${fmtNum(variantes)} artículos, cargada el ${fechaHoraCorta(ultimaPlanilla)}` : '';

  if (!hayCatalogo) {
    $c('conteo-sub').textContent = 'Primero, la planilla de MTR.';
    vacio.innerHTML = `
      <p><strong>Para empezar, cargá la planilla de MTR.</strong> Es la que se baja en Inventario →
        «Actualizar stock con Excel». La web la usa para buscar los artículos mientras contás.</p>
      <button type="button" class="btn-primary" data-accion="planilla">Cargar planilla de MTR</button>`;
  } else if (!inv) {
    $c('conteo-sub').textContent = textoPlanilla;
    const hoy = new Date();
    vacio.innerHTML = `
      <p><strong>No hay un inventario abierto.</strong> Empezá uno: lo que se cuente queda dentro de él y, si un
        artículo aparece en varios sectores, se suma.</p>
      <form class="conteo-vacio-form" id="conteo-form-empezar" novalidate>
        <div class="form-group">
          <label for="conteo-nombre-inv">Nombre del inventario</label>
          <input type="text" id="conteo-nombre-inv" name="nombre" maxlength="60" required autocomplete="off"
            value="${escaparHtml(`Inventario ${MESES[hoy.getMonth()]} ${hoy.getFullYear()}`)}">
        </div>
        <button type="submit" class="btn-primary">Empezar inventario</button>
      </form>`;
  } else {
    $c('conteo-sub').textContent = `Empezado el ${fechaCorta(inv.creado_en)} · ${textoPlanilla}`;
    vacio.innerHTML = '';
  }

  if (listo) {
    $c('conteo-sector').value = conteo.sector;
    renderResumenConteo();
    renderListaSector();
    actualizarBuscadorConteo();
  }
}

// Sectores con algo contado: { sector, unidades, articulos, pendientes }
function resumenPorSector() {
  const grupos = new Map();
  conteo.conteos.forEach(c => {
    if (!grupos.has(c.sector)) grupos.set(c.sector, { sector: c.sector, unidades: 0, articulos: 0, pendientes: 0 });
    const g = grupos.get(c.sector);
    g.unidades += c.cantidad;
    g.articulos += 1;
    if (!c.subido_en) g.pendientes += 1;
  });
  return [...grupos.values()].sort((a, b) => a.sector.localeCompare(b.sector, 'es', { numeric: true }));
}

const idsPendientesConteo = () => new Set(conteo.conteos.filter(c => !c.subido_en).map(c => c.mtr_id));

function renderResumenConteo() {
  const sectores = resumenPorSector();
  const contados = new Set(conteo.conteos.map(c => c.mtr_id)).size;
  const variantes = conteo.productos.reduce((s, p) => s + p.variantes.length, 0);
  const pendientes = idsPendientesConteo().size;

  $c('ck-sectores').textContent = fmtNum(sectores.length);
  $c('ck-articulos').textContent = fmtNum(contados);
  $c('ck-articulos-desc').textContent = `De ${fmtNum(variantes)} con stock en MTR`;
  $c('ck-unidades').textContent = fmtNum(sumaCantidades(conteo.conteos));
  $c('ck-pendientes').textContent = fmtNum(pendientes);
  // El admin sube directo por la API de MTR; el Excel queda de respaldo (y es lo que usan los demás)
  const admin = !!currentProfile?.is_admin;
  const conCantidad = texto => (pendientes ? `${texto} (${fmtNum(pendientes)})` : texto);
  const btnMtr = $c('conteo-btn-mtr');
  btnMtr.classList.toggle('hidden', !admin);
  btnMtr.textContent = conCantidad('Subir a MTR');
  const btnExcel = $c('conteo-btn-excel');
  btnExcel.classList.toggle('btn-primary', !admin);
  btnExcel.classList.toggle('btn-secondary', admin);
  btnExcel.textContent = admin ? 'Excel para MTR' : conCantidad('Generar Excel para MTR');

  $c('conteo-sectores').innerHTML = sectores.map(s => `
    <button type="button" class="conteo-chip" data-sector="${escaparHtml(s.sector)}"
      aria-pressed="${claveTexto(s.sector) === claveTexto(conteo.sector)}">
      ${escaparHtml(s.sector)}
      <span class="conteo-chip-cant">${fmtNum(s.unidades)} u.</span>
      ${s.pendientes ? '<span class="conteo-chip-pend">· falta subir</span>' : ''}
    </button>`).join('');

  $c('lista-sectores-conteo').innerHTML = sectores
    .map(s => `<option value="${escaparHtml(s.sector)}"></option>`).join('');
}

/* ---------- Sector ---------- */

// Fija el sector en el que se está contando. Si es uno ya usado escrito distinto
// ("pasillo 1" / "Pasillo 1"), queda como el que ya estaba. Devuelve false si se canceló.
function aplicarSector(valor, { reabrir = true } = {}) {
  const input = $c('conteo-sector');
  const sector = canonizar(valor, resumenPorSector().map(s => s.sector)).slice(0, 40);
  if (sector === conteo.sector) {
    input.value = sector;
    return true;
  }
  if (conteo.abierto && grillaModificada() &&
      !confirm(`Tenés cantidades sin guardar de «${conteo.abierto.producto}». Si cambiás de sector se descartan. ¿Cambiar igual?`)) {
    input.value = conteo.sector;
    return false;
  }
  conteo.sector = sector;
  localStorage.setItem('conteo_sector', sector);
  input.value = sector;
  input.removeAttribute('aria-invalid');
  if (conteo.abierto) {
    if (reabrir && sector) abrirProductoConteo(conteo.abierto.clave, { foco: false });
    else cerrarProductoConteo({ forzar: true });
  }
  renderResumenConteo();
  renderListaSector();
  renderResultadosConteo();
  actualizarBuscadorConteo();
  return true;
}

function actualizarBuscadorConteo() {
  const haySector = !!$c('conteo-sector').value.trim();
  const buscar = $c('conteo-buscar');
  buscar.disabled = !haySector;
  buscar.placeholder = haySector ? 'Código o nombre: 1167, zurich…' : 'Primero escribí el sector';
}

/* ---------- Buscador ---------- */

function buscarProductosConteo(texto) {
  const q = normalizarBusqueda(texto).trim();
  if (!q) return [];
  const porId = conteo.productoDeId.get(texto.trim().toUpperCase()); // también busca por ID de MTR (V1485)
  const palabras = q.split(/\s+/);
  const encontrados = [];
  conteo.productos.forEach(p => {
    let puntos;
    if (p === porId) puntos = -1;
    else if (!palabras.every(w => p.busqueda.includes(w))) return;
    // Primero el código exacto, después los códigos que empiezan así, después por nombre
    else if (p.codigoNorm === q) puntos = 0;
    else if (p.codigoNorm.startsWith(q)) puntos = 1;
    else if (normalizarBusqueda(p.producto).startsWith(q)) puntos = 2;
    else puntos = 3;
    encontrados.push({ p, puntos });
  });
  encontrados.sort((a, b) => a.puntos - b.puntos || a.p.producto.localeCompare(b.p.producto, 'es', { numeric: true }));
  return encontrados.map(e => e.p);
}

const textoVariantes = p => (p.variantes.length === 1 ? 'Único' : `${p.variantes.length} variantes`);

// Lista de artículos encontrados (la usan «Contar» y el historial). meta(p): lo de la derecha.
function htmlResultadosProductos(texto, lista, meta = textoVariantes) {
  if (!texto.trim()) return '';
  if (!lista.length) {
    return `<p class="conteo-resultados-nota">No hay artículos con «${escaparHtml(texto.trim())}». Probá con el código o parte del nombre.</p>`;
  }
  const resto = lista.length - CONTEO_MAX_RESULTADOS;
  return lista.slice(0, CONTEO_MAX_RESULTADOS).map(p => `
      <button type="button" class="conteo-resultado" data-clave="${escaparHtml(p.clave)}">
        <span class="cr-codigo">${escaparHtml(p.codigo || '—')}</span>
        <span class="cr-nombre">${escaparHtml(p.producto)}</span>
        <span class="cr-meta">${meta(p)}</span>
      </button>`).join('') +
    (resto > 0 ? `<p class="conteo-resultados-nota">Y ${fmtNum(resto)} más: escribí algo más preciso.</p>` : '');
}

function renderResultadosConteo() {
  const texto = $c('conteo-buscar').value;
  conteo.resultados = buscarProductosConteo(texto);
  const contadosAca = new Set(conteo.conteos.filter(c => c.sector === conteo.sector).map(c => c.mtr_id));
  $c('conteo-resultados').innerHTML = htmlResultadosProductos(texto, conteo.resultados, p => {
    const yaAca = p.variantes.filter(v => contadosAca.has(v.mtr_id)).length;
    return yaAca ? `<strong>${yaAca} de ${p.variantes.length} contados acá</strong>` : textoVariantes(p);
  });
}

// Buscador de artículos: escribir filtra, Enter abre el primero y las flechas recorren la lista
function conectarBuscadorProductos(input, cont, { render, resultados, abrir }) {
  input.addEventListener('input', render);
  input.addEventListener('keydown', e => {
    if (esEnter(e)) {
      e.preventDefault();
      const primero = resultados()[0];
      if (primero) abrir(primero.clave);
    } else if (e.key === 'ArrowDown') {
      const btn = cont.querySelector('.conteo-resultado');
      if (btn) { e.preventDefault(); btn.focus(); }
    }
  });
  cont.addEventListener('click', e => {
    const btn = e.target.closest('.conteo-resultado');
    if (btn) abrir(btn.dataset.clave);
  });
  cont.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const botones = [...cont.querySelectorAll('.conteo-resultado')];
    const i = botones.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && i === 0) input.focus();
    else botones[Math.min(botones.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))].focus();
  });
}

/* ---------- Grilla de un artículo ---------- */

function abrirProductoConteo(clave, { foco = true } = {}) {
  const p = conteo.productoPorClave.get(clave);
  if (!p) return;
  const sectorInput = $c('conteo-sector');
  if (!sectorInput.value.trim()) {
    sectorInput.setAttribute('aria-invalid', 'true');
    sectorInput.focus();
    showToast('Primero escribí en qué sector estás contando', 'error');
    return;
  }
  if (!aplicarSector(sectorInput.value, { reabrir: false })) return;
  if (conteo.abierto && conteo.abierto !== p && grillaModificada() &&
      !confirm(`Tenés cantidades sin guardar de «${conteo.abierto.producto}». ¿Descartarlas y abrir otro artículo?`)) return;

  conteo.abierto = p;
  armarGrillaConteo(p);
  $c('conteo-resultados').innerHTML = ''; // la lista vuelve a aparecer si se sigue escribiendo
  const form = $c('conteo-producto');
  form.classList.remove('hidden');
  $c('cp-error').classList.add('hidden');
  if (foco) {
    form.scrollIntoView({ block: 'start', behavior: 'smooth' });
    form.querySelector('.cg-input')?.focus({ preventScroll: true });
  }
}

// Filas = color (y tela, si hace falta para distinguir) · columnas = talles, en el orden de MTR.
// Cada casillero se llena con lo ya contado en este sector.
function armarGrillaConteo(p) {
  const enSector = new Map(conteo.conteos.filter(c => c.sector === conteo.sector).map(c => [c.mtr_id, c]));
  const combos = new Set();
  let repetido = false;
  p.variantes.forEach(v => {
    const k = `${v.talle}\u0000${v.color}`;
    if (combos.has(k)) repetido = true;
    combos.add(k);
  });
  const filaDe = v => (repetido ? [v.color, v.tela || 'sin tela'].filter(Boolean).join(' · ') : (v.color || ''));
  const talles = unicosEnOrden(p.variantes.map(v => v.talle || ''));
  const filas = unicosEnOrden(p.variantes.map(filaDe));
  const hayTalle = talles.some(Boolean);
  const hayFila = filas.some(Boolean);
  const celdas = new Map(p.variantes.map(v => [`${filaDe(v)}\u0000${v.talle || ''}`, v]));

  const cabecera = `<thead><tr>
      ${hayFila ? `<th scope="col">${repetido ? 'Color · tela' : 'Color'}</th>` : ''}
      ${talles.map((t, i) => `<th scope="col" id="cg-t${i}">${hayTalle ? escaparHtml(t || '—') : 'Cantidad'}</th>`).join('')}
    </tr></thead>`;
  const cuerpo = filas.map((f, j) => `<tr>
      ${hayFila ? `<th scope="row" id="cg-f${j}">${escaparHtml(f || '—')}</th>` : ''}
      ${talles.map((t, i) => {
        const v = celdas.get(`${f}\u0000${t}`);
        if (!v) return '<td><span class="cg-nada" title="No existe en MTR">—</span></td>';
        const previo = enSector.get(v.mtr_id);
        const valor = previo ? String(previo.cantidad) : '';
        return `<td><input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off"
          enterkeyhint="next" class="cg-input${valor !== '' ? ' cg-lleno' : ''}" data-id="${escaparHtml(v.mtr_id)}"
          data-inicial="${valor}" value="${valor}" title="${escaparHtml(textoVariante(v) || p.producto)}"
          aria-labelledby="${hayFila ? `cg-f${j} ` : ''}cg-t${i}"></td>`;
      }).join('')}
    </tr>`).join('');
  const tabla = $c('cp-grilla');
  tabla.innerHTML = cabecera + `<tbody>${cuerpo}</tbody>`;
  // El CSS reparte el ancho entre los talles y calcula desde cuántos hay que deslizar de costado
  tabla.classList.toggle('con-fila', hayFila);
  tabla.style.setProperty('--cg-talles', talles.length);
  const inputs = tabla.querySelectorAll('.cg-input');
  inputs[inputs.length - 1]?.setAttribute('enterkeyhint', 'done');

  $c('cp-nombre').textContent = p.producto;
  const telas = unirSinRepetir(p.variantes.map(v => v.tela));
  // Código (y telas) en un renglón y el sector en otro: en el celular no queda un "·" colgando
  const sector = document.createElement('span');
  sector.className = 'cp-sector';
  sector.textContent = `Sector: ${conteo.sector}`;
  $c('cp-detalle').replaceChildren([p.codigo && `Código ${p.codigo}`, telas.join(', ')].filter(Boolean).join(' · '), sector);

  // Lo mismo contado en otros sectores (al subir a MTR se suma todo)
  const ids = new Set(p.variantes.map(v => v.mtr_id));
  const otros = new Map();
  conteo.conteos.forEach(c => {
    if (ids.has(c.mtr_id) && c.sector !== conteo.sector) otros.set(c.sector, (otros.get(c.sector) || 0) + c.cantidad);
  });
  $c('cp-otros').textContent = otros.size
    ? `También contado en: ${[...otros].map(([s, u]) => `${s} (${fmtNum(u)} u.)`).join(', ')}. ` +
      'Al subir a MTR se suman todos los sectores.'
    : '';
  actualizarTotalGrilla();
}

function grillaModificada() {
  return [...$c('cp-grilla').querySelectorAll('.cg-input')].some(i => i.value !== i.dataset.inicial);
}

function actualizarTotalGrilla() {
  const llenos = [...$c('cp-grilla').querySelectorAll('.cg-input')].filter(i => i.value !== '');
  const unidades = llenos.reduce((s, i) => s + (Number(i.value) || 0), 0);
  $c('cp-total').textContent = llenos.length
    ? `En este sector: ${fmtNum(unidades)} u. (${llenos.length} ${llenos.length === 1 ? 'casillero' : 'casilleros'})`
    : 'Nada cargado todavía';
}

function cerrarProductoConteo({ forzar = false } = {}) {
  if (!forzar && conteo.abierto && grillaModificada() &&
      !confirm('Tenés cantidades sin guardar. ¿Descartarlas?')) return false;
  conteo.abierto = null;
  $c('conteo-producto').classList.add('hidden');
  $c('cp-grilla').innerHTML = '';
  return true;
}

function enfocarBuscadorConteo() {
  const buscar = $c('conteo-buscar');
  buscar.value = '';
  renderResultadosConteo();
  buscar.focus({ preventScroll: true });
  buscar.closest('section')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

async function guardarConteoProducto() {
  const p = conteo.abierto;
  const inv = conteo.inventario;
  if (!p || !inv) return;
  const sector = conteo.sector;
  const inputs = [...$c('cp-grilla').querySelectorAll('.cg-input')];
  const error = $c('cp-error');

  inputs.forEach(i => i.removeAttribute('aria-invalid'));
  const malos = inputs.filter(i => i.value !== '' && (!/^\d+$/.test(i.value) || Number(i.value) > CONTEO_MAX_CANTIDAD));
  if (malos.length) {
    malos.forEach(i => i.setAttribute('aria-invalid', 'true'));
    error.textContent = `Revisá ${malos.length === 1 ? 'el casillero marcado' : 'los casilleros marcados'}: ` +
      `va un número entero de 0 a ${fmtNum(CONTEO_MAX_CANTIDAD)}.`;
    error.classList.remove('hidden');
    malos[0].focus();
    return;
  }
  error.classList.add('hidden');

  // Vacío = no contado: si antes tenía cantidad, se borra. Si no cambió, no se manda.
  const enSector = new Map(conteo.conteos.filter(c => c.sector === sector).map(c => [c.mtr_id, c]));
  const guardar = [];
  const borrar = [];
  inputs.forEach(i => {
    const previo = enSector.get(i.dataset.id);
    if (i.value === '') { if (previo) borrar.push(previo); }
    else if (!previo || previo.cantidad !== Number(i.value)) guardar.push({ mtr_id: i.dataset.id, cantidad: Number(i.value) });
  });
  if (!guardar.length && !borrar.length) {
    cerrarProductoConteo({ forzar: true });
    showToast('Sin cambios', 'info');
    enfocarBuscadorConteo();
    return;
  }

  // Borrar algo ya subido a MTR que no está contado en otro sector: MTR se queda con lo subido
  const borrarSubidos = borrar.filter(seSubio);
  const quedanEnMtr = borrarSubidos.filter(c => !conteo.conteos.some(o => o.mtr_id === c.mtr_id && o.sector !== sector));
  if (quedanEnMtr.length && !confirm(
    `Vaciaste ${quedanEnMtr.length === 1 ? 'un casillero que ya se subió' : `${quedanEnMtr.length} casilleros que ya se subieron`} ` +
    'a MTR y no está contado en otro sector. MTR va a seguir con ese stock hasta que lo vuelvas a contar o lo ' +
    'corrijas allá. ¿Borrar igual?')) return;

  const btn = $c('cp-guardar');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    const guardados = await guardarConteos(inv.id, sector, guardar);
    if (borrar.length) await borrarConteos(borrar.map(c => c.id));
    if (borrarSubidos.length) {
      // La base vuelve a dejar pendientes los otros sectores de esos artículos: se trae todo
      conteo.conteos = await getConteosInventario(inv.id);
    } else {
      const borrados = new Set(borrar.map(c => c.id));
      const porId = new Map(conteo.conteos.filter(c => !borrados.has(c.id)).map(c => [c.id, c]));
      (guardados || []).forEach(c => porId.set(c.id, c));
      conteo.conteos = [...porId.values()];
    }
    const unidades = inputs.reduce((s, i) => s + (Number(i.value) || 0), 0);
    showToast(`Guardado: ${p.producto} · ${fmtNum(unidades)} u. en ${sector}`);
    cerrarProductoConteo({ forzar: true });
    renderResumenConteo();
    renderListaSector();
    enfocarBuscadorConteo();
    refrescarHistorialConteo();
  } catch (err) {
    console.error('[Conteo] Error al guardar:', err);
    error.textContent = avisarSiInventarioTerminado(err)
      ? 'Ese inventario ya se terminó: no se guardó.' : 'No se pudo guardar: ' + err.message;
    error.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar conteo';
  }
}

/* ---------- Lo contado en el sector ---------- */

function renderListaSector() {
  const sector = conteo.sector;
  const tbody = $c('conteo-lista');
  $c('conteo-lista-titulo').textContent = sector ? `Contado en ${sector}` : 'Contado en el sector';
  const filas = conteo.conteos.filter(c => c.sector === sector);

  const grupos = new Map();
  filas.forEach(c => {
    const p = conteo.productoDeId.get(c.mtr_id) ||
      { clave: '', codigo: '', producto: conteo.porId.get(c.mtr_id)?.producto || c.mtr_id, variantes: [] };
    if (!grupos.has(p)) grupos.set(p, []);
    grupos.get(p).push(c);
  });
  const lista = [...grupos].map(([p, cs]) => ({
    p, cs,
    unidades: sumaCantidades(cs),
    pendiente: cs.some(c => !c.subido_en),
    ultimo: cs.reduce((m, c) => (c.actualizado_en > m ? c.actualizado_en : m), '')
  })).sort((a, b) => b.ultimo.localeCompare(a.ultimo));

  $c('conteo-btn-sector').classList.toggle('hidden', !filas.length);
  $c('conteo-lista-sub').textContent = filas.length
    ? `${plural(lista.length, 'producto', 'productos')} · ${plural(filas.length, 'artículo', 'artículos')} · ` +
      plural(sumaCantidades(filas), 'unidad', 'unidades')
    : '';

  if (!lista.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 20px; color: var(--neutral);">${
      sector ? 'Todavía no hay nada contado en este sector.' : 'Escribí un sector para empezar.'}</td></tr>`;
    return;
  }
  tbody.innerHTML = lista.map(({ p, cs, unidades, pendiente }) => `
    <tr>
      <td class="cell-title">
        <div><strong>${escaparHtml(p.producto)}</strong>
          ${p.codigo ? `<span class="cl-variantes"> · ${escaparHtml(p.codigo)}</span>` : ''}</div>
      </td>
      <td data-label="Contado" class="cl-variantes">${cs.length} de ${p.variantes.length || cs.length}</td>
      <td data-label="Unidades" style="font-weight: 600;">${fmtNum(unidades)}</td>
      <td data-label="Estado"><span class="badge ${pendiente ? 'pendiente' : 'subido'}">${pendiente ? 'Falta subir' : 'Subido'}</span></td>
      <td>${p.clave ? `<button type="button" class="btn-small info" data-clave="${escaparHtml(p.clave)}"
        aria-label="Editar el conteo de ${escaparHtml(p.producto)}">Editar</button>` : ''}</td>
    </tr>`).join('');
}

/* ---------- Cambiar el nombre de un sector ----------
  Pasa todo lo contado en el sector a otro nombre (por ejemplo, si se cargó en el sector que no
  era). Si el sector nuevo ya existe, se juntan y los artículos repetidos se suman. Lo hace la base
  de una vez (inventario_cambiar_sector), sin dejarlos pendientes de subir: el total no cambia. */

function abrirCambioSector() {
  const sector = conteo.sector;
  if (!sector || !conteo.conteos.some(c => c.sector === sector)) return;
  if (conteo.abierto && grillaModificada()) {
    showToast('Primero guardá o cancelá el artículo que tenés abierto', 'error');
    return;
  }
  $c('cs-intro').textContent = `Todo lo contado en «${sector}» pasa al nombre nuevo. Si ese sector ya existe, se juntan.`;
  const input = $c('cs-nombre');
  input.value = sector;
  input.removeAttribute('aria-invalid');
  $c('cs-error').classList.add('hidden');
  actualizarAvisoSector();
  openModal('conteoSectorModal');
  input.focus();
  input.select();
}

// El nombre nuevo, escrito como un sector que ya existe si es el mismo («pasillo 2» → «Pasillo 2»).
// El sector actual no cuenta: así se puede corregir cómo está escrito («pasillo 1» → «Pasillo 1»).
function destinoCambioSector() {
  const otros = resumenPorSector().map(s => s.sector).filter(s => s !== conteo.sector);
  return canonizar($c('cs-nombre').value, otros).slice(0, 40);
}

function actualizarAvisoSector() {
  const de = conteo.sector;
  const a = destinoCambioSector();
  const aviso = $c('cs-aviso');
  const btn = $c('cs-guardar');
  const delSector = conteo.conteos.filter(c => c.sector === de);
  btn.disabled = !a || a === de;
  if (!a) {
    aviso.textContent = 'Escribí el nombre nuevo.';
    return;
  }
  if (a === de) {
    aviso.textContent = 'Es el mismo nombre.';
    return;
  }
  const enDestino = new Set(conteo.conteos.filter(c => c.sector === a).map(c => c.mtr_id));
  const repetidos = delSector.filter(c => enDestino.has(c.mtr_id)).length;
  aviso.textContent = enDestino.size
    ? `«${a}» ya existe: se juntan.` + (repetidos ? ` ${plural(repetidos, 'artículo está', 'artículos están')} en los dos y se suman.` : '')
    : `Pasan ${plural(delSector.length, 'artículo', 'artículos')} (${fmtNum(sumaCantidades(delSector))} u.) a «${a}».`;
}

async function guardarCambioSector(e) {
  e.preventDefault();
  const inv = conteo.inventario;
  const de = conteo.sector;
  const a = destinoCambioSector();
  if (!inv || !a || a === de) return;
  const btn = $c('cs-guardar');
  const error = $c('cs-error');
  btn.disabled = true;
  btn.textContent = 'Cambiando…';
  error.classList.add('hidden');
  try {
    const r = await cambiarSectorConteos(inv.id, de, a);
    conteo.conteos = await getConteosInventario(inv.id);
    closeModal('conteoSectorModal');
    aplicarSector(a); // queda a la vista el sector con su nombre nuevo
    renderResumenConteo();
    renderListaSector();
    showToast(`Listo: lo de «${de}» ahora está en «${a}»` +
      (r?.sumados ? ` (${plural(r.sumados, 'artículo sumado', 'artículos sumados')})` : ''));
    refrescarHistorialConteo();
  } catch (err) {
    console.error('[Conteo] Error al cambiar el sector:', err);
    error.textContent = avisarSiInventarioTerminado(err) ? 'Ese inventario ya se terminó: no se cambió nada.'
      : /inventario_cambiar_sector|PGRST202|Could not find the function/i.test(err.message)
        ? 'Falta instalar el cambio en Supabase (migración 20261216_inventario_cambiar_sector.sql).'
        : 'No se pudo cambiar el nombre: ' + err.message;
    error.classList.remove('hidden');
  } finally {
    btn.textContent = 'Cambiar nombre';
    actualizarAvisoSector();
  }
}

/* ---------- Historial de conteos ----------
  Se busca un artículo y se ve cuánto se contó de cada talle y color, en qué sector, quién y
  cuándo, en el inventario abierto y en los terminados (más allá de que se haya bajado el Excel o
  subido a MTR). Lo último de cada sector sale de inventario_conteos; cada carga, corrección,
  borrado o cambio de nombre del sector, de inventario_conteos_historial, que completa sola la
  base (migración 20261217). Es solo para consultar: no cambia nada. */

// «16/12/26 10:32»: con año, porque el historial junta inventarios de distintos años
function fechaHoraConAnio(iso) {
  const d = new Date(iso);
  return `${d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' })} ` +
    d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function nombreDeUsuario(id) {
  if (!id) return '';
  return nombresUsuarios[id] || (id === currentUser?.id ? (currentUser.email || '').split('@')[0] : '');
}

function renderResultadosHistorial() {
  const texto = $c('ch-buscar').value;
  conteo.hist.resultados = buscarProductosConteo(texto);
  $c('ch-resultados').innerHTML = htmlResultadosProductos(texto, conteo.hist.resultados);
}

function cabeceraHistorial(p) {
  const telas = unirSinRepetir(p.variantes.map(v => v.tela));
  const detalle = [p.codigo && `Código ${p.codigo}`, telas.join(', ')].filter(Boolean).join(' · ');
  return `
    <div class="conteo-producto-head">
      <div>
        <strong>${escaparHtml(p.producto)}</strong>
        <span class="conteo-producto-meta">${escaparHtml(detalle)}</span>
      </div>
      <button type="button" class="btn-small" data-ch="cerrar">Cerrar</button>
    </div>`;
}

// silencioso: vuelve a traerlo sin mostrar «Buscando…» (después de guardar o refrescar)
async function abrirHistorialProducto(clave, { foco = true, silencioso = false } = {}) {
  const p = conteo.productoPorClave.get(clave);
  if (!p) return;
  const h = conteo.hist;
  const turno = ++h.turno;
  h.abierto = p;
  const panel = $c('ch-detalle');
  if (!silencioso) {
    $c('ch-resultados').innerHTML = ''; // la lista vuelve a aparecer si se sigue escribiendo
    panel.innerHTML = cabeceraHistorial(p) + '<p class="conteo-nota">Buscando lo contado…</p>';
    panel.classList.remove('hidden');
    if (foco) panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  try {
    const ids = p.variantes.map(v => v.mtr_id);
    const [inventarios, conteos, cambios, nombres] = await Promise.all([
      getInventarios(),
      getConteosDeArticulos(ids),
      // Sin la migración 20261217 se ve igual lo contado, pero no las correcciones
      getHistorialDeArticulos(ids).catch(err => {
        if (/inventario_conteos_historial/i.test(err.message)) return null;
        throw err;
      }),
      Object.keys(nombresUsuarios).length ? null : getNombresUsuarios().catch(() => null)
    ]);
    if (turno !== h.turno) return; // mientras tanto se abrió otro
    if (nombres) nombresUsuarios = nombres;
    panel.innerHTML = cabeceraHistorial(p) + htmlHistorialProducto(p, inventarios, conteos, cambios);
  } catch (err) {
    if (turno !== h.turno) return;
    console.error('[Conteo] Error al traer el historial:', err);
    if (silencioso) return; // queda lo que se estaba viendo
    panel.innerHTML = cabeceraHistorial(p) +
      `<p class="campo-error" role="alert">No se pudo traer el historial: ${escaparHtml(err.message)}</p>`;
  }
}

function cerrarHistorialProducto() {
  conteo.hist.abierto = null;
  conteo.hist.turno++;
  const panel = $c('ch-detalle');
  panel.classList.add('hidden');
  panel.innerHTML = '';
  $c('ch-buscar').focus({ preventScroll: true });
}

// Si hay un artículo abierto en el historial, lo vuelve a traer (después de cargar o corregir)
function refrescarHistorialConteo() {
  const p = conteo.hist.abierto;
  if (p) abrirHistorialProducto(p.clave, { foco: false, silencioso: true });
}

// Si lo contado está subido a MTR. En un inventario terminado, lo que no se subió ya no se va a subir.
function estadoMtrHistorial(c, abierto) {
  if (c.subido_en) return '<span class="badge subido">Subido</span>';
  if (abierto) return '<span class="badge pendiente">Falta subir</span>';
  if (seSubio(c)) return `<span class="badge ocasional">Se subió ${fmtNum(c.subido_cantidad)}</span>`;
  return '<span class="badge ocasional">No se subió</span>';
}

// Un renglón del registro de cambios, en palabras
function textoCambioConteo(h) {
  const s = t => `«${escaparHtml(t)}»`;
  const u = n => `${fmtNum(n)} u.`;
  switch (h.accion) {
    case 'cargado':  return `contó ${u(h.cantidad)} en ${s(h.sector)}`;
    case 'cambiado': return h.sector_antes
      ? `lo pasó de ${s(h.sector_antes)} a ${s(h.sector)}: ${fmtNum(h.cantidad_antes)} → ${u(h.cantidad)}`
      : `corrigió ${s(h.sector)}: ${fmtNum(h.cantidad_antes)} → ${u(h.cantidad)}`;
    case 'borrado':  return `borró lo contado en ${s(h.sector)} (había ${u(h.cantidad_antes)})`;
    case 'movido':   return `le cambió el nombre al sector ${s(h.sector_antes)}: ahora es ${s(h.sector)} (${u(h.cantidad)})`;
    case 'juntado':  return `juntó ${s(h.sector_antes)} con ${s(h.sector)}: ${h.cantidad === 1 ? 'se sumó' : 'se sumaron'} ${u(h.cantidad)}`;
    default:         return escaparHtml(h.accion);
  }
}

function htmlHistorialProducto(p, inventarios, conteos, cambios) {
  const porInventario = new Map();
  const grupo = id => {
    if (!porInventario.has(id)) porInventario.set(id, { conteos: [], cambios: [] });
    return porInventario.get(id);
  };
  conteos.forEach(c => grupo(c.inventario_id).conteos.push(c));
  (cambios || []).forEach(c => grupo(c.inventario_id).cambios.push(c));
  if (!porInventario.size) {
    return '<p class="conteo-nota ch-vacio">Este artículo no se contó en ningún inventario.</p>';
  }

  const orden = new Map(p.variantes.map((v, i) => [v.mtr_id, i]));
  const variante = id => {
    const a = conteo.porId.get(id);
    return (a && textoVariante(a)) || (p.variantes.length === 1 ? 'Único' : id);
  };
  // Quién dejó cada cantidad como está: el último cambio anotado de esa fila (si no, quien la cargó)
  const ultimoPor = new Map();
  (cambios || []).forEach(c => ultimoPor.set(c.conteo_id, c.hecho_por));

  // Del más nuevo al más viejo; al final, si hubiera, los de un inventario que ya no existe
  const conocidos = new Map(inventarios.map(i => [i.id, i]));
  const ids = [
    ...inventarios.map(i => i.id).filter(id => porInventario.has(id)),
    ...[...porInventario.keys()].filter(id => !conocidos.has(id))
  ];

  const bloques = ids.map(id => {
    const inv = conocidos.get(id);
    const abierto = !!inv && !inv.cerrado_en;
    const { conteos: cs, cambios: hs } = porInventario.get(id);
    // Agrupado por sector, con la suma de cada uno; adentro, los talles y colores en el orden de MTR
    const porSector = new Map();
    cs.forEach(c => {
      if (!porSector.has(c.sector)) porSector.set(c.sector, []);
      porSector.get(c.sector).push(c);
    });
    const grupos = [...porSector].sort(([a], [b]) => a.localeCompare(b, 'es', { numeric: true }));
    grupos.forEach(([, filas]) => filas.sort((a, b) => (orden.get(a.mtr_id) ?? 1e9) - (orden.get(b.mtr_id) ?? 1e9)));
    const estado = !inv ? 'Inventario borrado'
      : abierto ? `En curso · empezado el ${fechaCorta(inv.creado_en)}` : `Terminado el ${fechaCorta(inv.cerrado_en)}`;
    const resumen = cs.length
      ? `${plural(sumaCantidades(cs), 'unidad', 'unidades')} en ${plural(grupos.length, 'sector', 'sectores')}`
      : 'No quedó nada contado: se borró lo que se había cargado.';

    const tabla = cs.length ? `
      <div class="table-container">
        <table class="data-table table-cards ch-tabla">
          <thead><tr>
            <th>Talle y color</th><th>Cantidad</th><th>Contado</th><th>Por</th><th>MTR</th>
          </tr></thead>${grupos.map(([sector, filas]) => `
          <tbody>
            <tr class="ch-sector">
              <th colspan="5" scope="rowgroup">
                <span class="ch-sector-nombre">${escaparHtml(sector)}</span>
                <span class="ch-sector-total"><span class="ch-cantidad">${fmtNum(sumaCantidades(filas))}</span> u.${
                  filas.length > 1 ? ` · ${plural(filas.length, 'talle y color', 'talles y colores')}` : ''}</span>
              </th>
            </tr>${filas.map(c => `
            <tr>
              <td class="cell-title">${escaparHtml(variante(c.mtr_id))}</td>
              <td data-label="Cantidad"><span class="ch-cantidad">${fmtNum(c.cantidad)}</span></td>
              <td data-label="Contado">${fechaHoraConAnio(c.actualizado_en)}</td>
              <td data-label="Por">${escaparHtml(nombreDeUsuario(ultimoPor.get(c.id) ?? c.creado_por) || '—')}</td>
              <td data-label="MTR">${estadoMtrHistorial(c, abierto)}</td>
            </tr>`).join('')}
          </tbody>`).join('')}
        </table>
      </div>` : '';

    const lineas = hs.map(h => {
      const quien = nombreDeUsuario(h.hecho_por) || 'Alguien';
      const art = p.variantes.length > 1 ? `<span class="ch-art">${escaparHtml(variante(h.mtr_id))}</span>: ` : '';
      return `<li><time datetime="${escaparHtml(h.hecho_en)}">${fechaHoraConAnio(h.hecho_en)}</time>
        <span>${art}<strong>${escaparHtml(quien)}</strong> ${textoCambioConteo(h)}</span></li>`;
    }).join('');
    const detalle = hs.length ? `
      <details class="ch-cambios"${cs.length ? '' : ' open'}>
        <summary>Ver cada carga y corrección (${fmtNum(hs.length)})</summary>
        <ol>${lineas}</ol>
      </details>` : '';

    return `
      <div class="ch-inventario">
        <div class="ch-inventario-head">
          <h4>${escaparHtml(inv ? inv.nombre : 'Inventario')}</h4>
          <span class="ch-inventario-estado">${escaparHtml(estado)}</span>
        </div>
        <p class="ch-inventario-resumen">${escaparHtml(resumen)}</p>
        ${tabla}${detalle}
      </div>`;
  }).join('');

  return bloques + (cambios ? '' : '<p class="conteo-nota">Las correcciones se van a ver cuando se instale en ' +
    'Supabase la migración 20261217_inventario_historial.sql.</p>');
}

/* ---------- Inventario ---------- */

async function empezarInventario(form) {
  const input = form.querySelector('#conteo-nombre-inv');
  const nombre = input.value.replace(/\s+/g, ' ').trim();
  if (!nombre) {
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    conteo.inventario = await crearInventario(nombre);
    conteo.conteos = [];
    renderConteo();
    showToast('Inventario empezado. Escribí el sector y empezá a contar.');
    $c('conteo-sector').focus();
  } catch (err) {
    if (/inventarios_uno_abierto|duplicate key/i.test(err.message)) {
      showToast('Ya hay un inventario abierto: lo abro.', 'info');
      await cargarConteo({ catalogo: false });
    } else {
      showToast('No se pudo empezar el inventario: ' + err.message, 'error');
      btn.disabled = false;
    }
  }
}

async function terminarInventario() {
  const inv = conteo.inventario;
  if (!inv) return;
  const pendientes = idsPendientesConteo().size;
  const aviso = pendientes ? `\n\nOjo: hay ${pendientes} artículos contados que todavía no se subieron a MTR.` : '';
  if (!confirm(`¿Terminar «${inv.nombre}»? Ya no se va a poder cargar en él y el próximo inventario empieza de cero.${aviso}`)) return;
  try {
    if (!await cerrarInventario(inv.id)) throw new Error('solo un administrador puede terminarlo');
    cerrarProductoConteo({ forzar: true });
    showToast('Inventario terminado');
    await cargarConteo({ catalogo: false });
  } catch (err) {
    showToast('No se pudo terminar: ' + err.message, 'error');
  }
}

/* ---------- Planilla de MTR ---------- */

// Lee la planilla de MTR: { nombreHoja, columnaStockNuevo (letra), articulos, deposito }.
// Cada artículo: { fila (n.º de fila en Excel), mtr_id, codigo, sku, producto, talle, color, tela,
// stockActual, stockNuevo, lleva_stock }.
function leerPlanillaMTR(buffer) {
  const wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
  const nombreHoja = wb.SheetNames.find(n => claveTexto(n) === 'stock') || wb.SheetNames[0];
  const ws = wb.Sheets[nombreHoja];
  if (!ws || !ws['!ref']) throw new Error('la planilla está vacía');
  const rango = XLSX.utils.decode_range(ws['!ref']);

  const cols = {};
  for (let c = rango.s.c; c <= rango.e.c; c++) {
    const titulo = claveTexto(ws[XLSX.utils.encode_cell({ r: rango.s.r, c })]?.v);
    Object.entries(COLUMNAS_MTR).forEach(([campo, nombre]) => {
      if (titulo === claveTexto(nombre) && cols[campo] === undefined) cols[campo] = c;
    });
  }
  if (cols.id === undefined || cols.producto === undefined || cols.stockNuevo === undefined) {
    throw new Error('no parece la planilla de MTR: faltan las columnas «ID», «Producto» o «Stock nuevo»');
  }

  const valor = (r, campo) => (cols[campo] === undefined ? null : ws[XLSX.utils.encode_cell({ r, c: cols[campo] })]?.v ?? null);
  const texto = (r, campo) => {
    const v = valor(r, campo);
    return v === null || String(v).trim() === '' ? null : String(v).trim();
  };
  const articulos = [];
  for (let r = rango.s.r + 1; r <= rango.e.r; r++) {
    const id = texto(r, 'id');
    if (!id) continue;
    const actual = valor(r, 'stockActual');
    const nuevo = valor(r, 'stockNuevo');
    articulos.push({
      fila: r + 1,
      mtr_id: id,
      codigo: texto(r, 'codigo'),
      sku: texto(r, 'sku'),
      producto: texto(r, 'producto') || id,
      talle: texto(r, 'talle'),
      color: texto(r, 'color'),
      tela: texto(r, 'tela'),
      stockActual: typeof actual === 'number' ? actual : null,
      stockNuevo: typeof nuevo === 'number' ? nuevo : null,
      // Las filas grises dicen "Se calcula de sus componentes" o "No lleva stock" en vez de un número
      lleva_stock: cols.stockActual === undefined ? true : typeof actual === 'number'
    });
  }
  if (!articulos.length) throw new Error('la planilla no tiene artículos');

  // La hoja de instrucciones dice de qué depósito es: "Planilla del depósito: Depósito principal"
  let deposito = null;
  const hojaInst = wb.SheetNames.find(n => claveTexto(n).startsWith('instrucc'));
  const a1 = hojaInst ? String(wb.Sheets[hojaInst]?.A1?.v ?? '') : '';
  const m = /dep[oó]sito:\s*(.+)$/i.exec(a1);
  if (m) deposito = m[1].trim();

  return { nombreHoja, columnaStockNuevo: XLSX.utils.encode_col(cols.stockNuevo), articulos, deposito };
}

// Fila para el catálogo (tabla inventario_articulos)
function filaCatalogo(a) {
  return {
    mtr_id: a.mtr_id, codigo: a.codigo, sku: a.sku, producto: a.producto,
    talle: a.talle, color: a.color, tela: a.tela,
    stock_mtr: a.stockActual === null ? null : Math.round(a.stockActual),
    lleva_stock: a.lleva_stock,
    orden: a.fila,
    actualizado_en: new Date().toISOString()
  };
}

// Ruta dentro del .xlsx (un zip) del XML de la hoja con ese nombre
async function rutaHojaXlsx(zip, nombreHoja) {
  const leer = async ruta => new DOMParser().parseFromString(await zip.file(ruta).async('string'), 'application/xml');
  const libro = await leer('xl/workbook.xml');
  const hoja = Array.from(libro.getElementsByTagNameNS('*', 'sheet')).find(s => s.getAttribute('name') === nombreHoja);
  const rid = hoja?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
  const rels = await leer('xl/_rels/workbook.xml.rels');
  const rel = Array.from(rels.getElementsByTagNameNS('*', 'Relationship')).find(r => r.getAttribute('Id') === rid);
  const destino = rel?.getAttribute('Target');
  if (!destino) throw new Error(`no se encontró la hoja «${nombreHoja}» dentro del archivo`);
  return destino.startsWith('/') ? destino.slice(1) : 'xl/' + destino.replace(/^\.\//, '');
}

// Devuelve la misma planilla con «Stock nuevo» = valores.get(ID) en esas filas. Se toca solo
// el número de esas celdas en el XML de la hoja (colores, protección e instrucciones quedan
// iguales). valores: Map mtr_id → número.
async function completarPlanillaMTR(buffer, planilla, valores) {
  const zip = await JSZip.loadAsync(buffer);
  const ruta = await rutaHojaXlsx(zip, planilla.nombreHoja);
  let xml = await zip.file(ruta).async('string');

  const col = planilla.columnaStockNuevo;
  const porFila = new Map();
  planilla.articulos.forEach(a => { if (valores.has(a.mtr_id)) porFila.set(a.fila, valores.get(a.mtr_id)); });

  let estilo = '';   // el formato de la columna, para una celda que haya que agregar
  const puestas = new Set();
  const celda = (fila, s) => `<c r="${col}${fila}"${s ? ` s="${s}"` : ''}><v>${porFila.get(fila)}</v></c>`;
  xml = xml.replace(new RegExp(`<c r="${col}(\\d+)"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`, 'g'), (todo, n, attrs) => {
    const s = /\ss="(\d+)"/.exec(attrs)?.[1] || '';
    if (!estilo && Number(n) > 1) estilo = s;
    const fila = Number(n);
    if (!porFila.has(fila)) return todo;
    puestas.add(fila);
    return celda(fila, s);
  });

  // Fila que no tenía celda en esa columna: se agrega en su lugar (las celdas van por columna)
  if (puestas.size < porFila.size) {
    const colNum = XLSX.utils.decode_col(col);
    xml = xml.replace(/<row r="(\d+)"([^>]*?)(\/>|>([\s\S]*?)<\/row>)/g, (todo, n, attrs, cierre, celdas) => {
      const fila = Number(n);
      if (!porFila.has(fila) || puestas.has(fila)) return todo;
      puestas.add(fila);
      const nueva = celda(fila, estilo);
      if (cierre === '/>') return `<row r="${n}"${attrs}>${nueva}</row>`;
      const despues = [...celdas.matchAll(/<c r="([A-Z]+)\d+"/g)].find(m => XLSX.utils.decode_col(m[1]) > colNum);
      const contenido = despues
        ? celdas.slice(0, despues.index) + nueva + celdas.slice(despues.index)
        : celdas + nueva;
      return `<row r="${n}"${attrs}>${contenido}</row>`;
    });
  }

  zip.file(ruta, xml);
  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
}

// Artículos con algo sin subir a MTR, con el total de todos sus sectores
function articulosPendientesConteo() {
  const pendientes = idsPendientesConteo();
  const porArticulo = new Map();
  conteo.conteos.forEach(c => {
    if (!pendientes.has(c.mtr_id)) return;
    if (!porArticulo.has(c.mtr_id)) porArticulo.set(c.mtr_id, []);
    porArticulo.get(c.mtr_id).push(c);
  });
  return [...porArticulo].map(([mtr_id, filas]) => ({
    mtr_id,
    filas,
    total: sumaCantidades(filas),
    sectores: filas.map(f => ({ sector: f.sector, cantidad: f.cantidad }))
      .sort((a, b) => a.sector.localeCompare(b.sector, 'es', { numeric: true })),
    yaSubido: filas.length > 1 && filas.some(seSubio) // otro sector de este artículo ya está en MTR
  }));
}

function prepararZonaPlanilla(zonaId, inputId, alElegir) {
  const zona = $c(zonaId);
  const input = $c(inputId);
  input.addEventListener('change', () => {
    const archivo = input.files[0];
    input.value = ''; // así se puede volver a elegir el mismo archivo
    if (archivo) alElegir(archivo);
  });
  zona.addEventListener('dragover', e => { e.preventDefault(); zona.classList.add('dragover'); });
  zona.addEventListener('dragleave', () => zona.classList.remove('dragover'));
  zona.addEventListener('drop', e => {
    e.preventDefault();
    zona.classList.remove('dragover');
    const archivo = e.dataTransfer.files[0];
    if (archivo) alElegir(archivo);
  });
}

function mostrarEstadoPlanilla(zonaId, estadoId, textoId, texto) {
  $c(zonaId).classList.toggle('hidden', !!texto);
  $c(estadoId).classList.toggle('hidden', !texto);
  if (texto) $c(textoId).textContent = texto;
}

async function cargarPlanillaCatalogo(archivo) {
  const estado = texto => mostrarEstadoPlanilla('conteo-planilla-zona', 'conteo-planilla-estado', 'conteo-planilla-estado-texto', texto);
  estado('Leyendo la planilla…');
  try {
    if (!/\.xlsx$/i.test(archivo.name)) throw new Error('tiene que ser el .xlsx que baja MTR');
    const planilla = leerPlanillaMTR(await archivo.arrayBuffer());
    estado(`Guardando ${fmtNum(planilla.articulos.length)} artículos…`);
    await guardarCatalogoInventario(planilla.articulos.map(filaCatalogo));
    promesaCatalogoStockMTR = null; // el formulario de stock vuelve a leer el catálogo nuevo
    usarCatalogo(await getCatalogoInventario());
    closeModal('conteoPlanillaModal');
    renderConteo();
    if (conteo.abierto) armarGrillaConteo(conteo.productoPorClave.get(conteo.abierto.clave) || conteo.abierto);
    showToast(`Planilla cargada: ${fmtNum(conteo.productos.length)} productos` +
      (planilla.deposito ? ` del ${planilla.deposito}` : ''));
  } catch (err) {
    console.error('[Conteo] Planilla:', err);
    showToast('No se pudo cargar la planilla: ' + err.message, 'error');
  } finally {
    estado('');
  }
}

/* ---------- Excel para MTR ---------- */

async function abrirExcelMTR() {
  if (SUBIDA_MTR_FRENADA) { avisarSubidaFrenada(); return; }
  conteo.envio = null;
  $c('cx-paso-planilla').classList.add('hidden');
  $c('cx-resultado').classList.add('hidden');
  $c('cx-intro').textContent = 'Trayendo lo último que se contó…';
  openModal('conteoExcelModal');
  try {
    conteo.conteos = await getConteosInventario(conteo.inventario.id); // incluye lo que cargaron otros
    renderResumenConteo();
    renderListaSector();
  } catch (err) {
    $c('cx-intro').textContent = 'No se pudieron traer los conteos: ' + err.message;
    return;
  }
  const pendientes = articulosPendientesConteo();
  if (!pendientes.length) {
    $c('cx-intro').textContent = 'No hay nada para subir: todo lo contado ya está en MTR. Cuando cuentes más artículos, volvé acá.';
    return;
  }
  const sectores = unicosEnOrden(pendientes.flatMap(p => p.filas.filter(f => !f.subido_en).map(f => f.sector)));
  $c('cx-intro').textContent = `Hay ${fmtNum(pendientes.length)} ${pendientes.length === 1 ? 'artículo' : 'artículos'} ` +
    `para subir (${fmtNum(pendientes.reduce((s, p) => s + p.total, 0))} u.), de ${sectores.join(', ')}.`;
  $c('cx-paso-planilla').classList.remove('hidden');
}

// Lo que se movió en MTR después de contar cada artículo, para restarlo en el Excel (la planilla fija
// el stock: sin esto, lo entregado después del conteo vuelve a aparecer). Mismas reglas que «Subir a MTR».
// Falla si no se puede saber: el Excel sale igual, con un aviso.
async function movidosParaExcelMTR(pendientes, nombreDeposito) {
  if (!nombreDeposito) throw new Error('la planilla no dice de qué depósito es');
  const [estado, ajustes] = await Promise.all([
    conteo.mtr.estado || llamarMTR('estado'),
    getAjustesMTR(conteo.inventario.id)
  ]);
  conteo.mtr.estado = estado;
  const deposito = (estado.depositos || []).find(d => claveTexto(d.nombre) === claveTexto(nombreDeposito));
  if (!deposito) throw new Error(`MTR no tiene un depósito «${nombreDeposito}»`);
  const movs = await llamarMTR('movimientos', { desde: desdeMovimientosMTR(pendientes), deposito_id: deposito.deposito_id });
  if (movs.completo === false) throw new Error('MTR devolvió demasiados movimientos y puede faltar alguno');
  const { porClave, enDuda } = separarMovimientosMTR(movs.movimientos || [], ajustes, deposito.deposito_id);
  return new Map(pendientes.map(p => {
    const api = idApiMTR(p.mtr_id);
    return [p.mtr_id, {
      ...movidoDesdeConteo(p.filas, (api && porClave.get(claveApiMTR(api))) || []),
      enDuda: enDuda.has(p.mtr_id)
    }];
  }));
}

async function prepararExcelMTR(archivo) {
  const estado = texto => mostrarEstadoPlanilla('conteo-excel-zona', 'conteo-excel-estado', 'conteo-excel-estado-texto', texto);
  estado('Completando la planilla…');
  try {
    if (!/\.xlsx$/i.test(archivo.name)) throw new Error('tiene que ser el .xlsx que baja MTR');
    const buffer = await archivo.arrayBuffer();
    const planilla = leerPlanillaMTR(buffer);
    const enPlanilla = new Map(planilla.articulos.map(a => [a.mtr_id, a]));

    const cambios = [];
    const faltan = [];
    const pendientes = articulosPendientesConteo();
    let movidos = new Map();
    let sinMovidos = null; // por qué no se pudo restar lo movido después de contar
    if (pendientes.some(p => enPlanilla.get(p.mtr_id)?.lleva_stock)) {
      estado('Trayendo lo que se movió en MTR desde que contaste…');
      try {
        movidos = await movidosParaExcelMTR(pendientes, planilla.deposito);
      } catch (err) {
        console.warn('[Conteo] Excel sin lo movido en MTR:', err);
        sinMovidos = err.message;
      }
      estado('Completando la planilla…');
    }
    pendientes.forEach(p => {
      const fila = enPlanilla.get(p.mtr_id);
      if (!fila || !fila.lleva_stock) { faltan.push(p); return; }
      const mtr = fila.stockActual ?? 0;
      const mov = movidos.get(p.mtr_id) || { movido: 0 };
      const bruto = p.total + mov.movido;
      const queda = Math.max(0, bruto);
      cambios.push({
        ...p, ...mov, art: conteo.porId.get(p.mtr_id) || fila, mtr,
        queda, negativo: bruto < 0, diferencia: queda - mtr
      });
    });
    if (!cambios.length) throw new Error('ningún artículo contado está en esta planilla. ¿Es la de MTR del depósito que contaste?');

    const valores = new Map(cambios.map(c => [c.mtr_id, c.queda]));
    const blob = await completarPlanillaMTR(buffer, planilla, valores);

    // Control: se lee el archivo generado y tiene que tener exactamente lo esperado
    const control = leerPlanillaMTR(await blob.arrayBuffer());
    const original = new Map(planilla.articulos.map(a => [a.fila, a]));
    const malos = control.articulos.filter(a => {
      const esperado = valores.has(a.mtr_id) ? valores.get(a.mtr_id) : original.get(a.fila)?.stockNuevo ?? null;
      return a.stockNuevo !== esperado || original.get(a.fila)?.mtr_id !== a.mtr_id;
    });
    if (malos.length || control.articulos.length !== planilla.articulos.length) {
      throw new Error(`el control del archivo generado falló (${malos.length} filas distintas). No lo subas; avisá a sistemas.`);
    }

    // Último cambio que entró en el Excel: lo cargado después sigue pendiente (+1 ms por los microsegundos de la base)
    const ultimo = Math.max(...cambios.flatMap(c => c.filas.map(f => Date.parse(f.actualizado_en))));
    conteo.envio = {
      cambios: cambios.sort((a, b) => Math.abs(b.diferencia) - Math.abs(a.diferencia)),
      faltan,
      sinMovidos,
      blob,
      hasta: new Date(ultimo + 1).toISOString(),
      nombre: archivo.name.replace(/\.xlsx$/i, '') + '-con-conteo.xlsx',
      deposito: planilla.deposito
    };
    renderEnvioMTR();

    // De paso, el catálogo queda al día con esta planilla (stock de hoy y artículos nuevos)
    guardarCatalogoInventario(planilla.articulos.map(filaCatalogo))
      .then(() => getCatalogoInventario())
      .then(usarCatalogo)
      .catch(err => console.warn('[Conteo] No se actualizó el catálogo:', err.message));
  } catch (err) {
    console.error('[Conteo] Excel MTR:', err);
    showToast('No se pudo armar el Excel: ' + err.message, 'error');
  } finally {
    estado('');
  }
}

function renderEnvioMTR() {
  const env = conteo.envio;
  $c('cx-paso-planilla').classList.add('hidden');
  $c('cx-resultado').classList.remove('hidden');
  $c('cx-subir').classList.add('hidden');

  $c('cx-deposito').innerHTML = env.deposito
    ? `Planilla del <strong>${escaparHtml(env.deposito)}</strong>. Fijate que sea el depósito que contaste.`
    : 'La planilla no dice de qué depósito es: fijate que sea la del depósito que contaste.';
  const contado = env.cambios.reduce((s, c) => s + c.total, 0);
  const mtr = env.cambios.reduce((s, c) => s + c.mtr, 0);
  $c('cx-cambian').textContent = fmtNum(env.cambios.length);
  $c('cx-contado').textContent = fmtNum(contado);
  $c('cx-contado-desc').textContent = `MTR tenía ${fmtNum(mtr)}`;
  $c('cx-diferencia').textContent = conSigno(env.cambios.reduce((s, c) => s + c.diferencia, 0));

  const nombre = c => {
    const p = conteo.productoDeId.get(c.mtr_id);
    return escaparHtml(p?.producto || c.art.producto || c.mtr_id);
  };
  const lista = (arr, extra = () => '') => arr.slice(0, 5).map(c => `${nombre(c)}${extra(c)}`).join(', ') + (arr.length > 5 ? '…' : '');
  const avisos = [];
  if (env.sinMovidos) {
    avisos.push(`<div class="cx-aviso"><strong>No se pudo restar lo entregado después de contar</strong>
      Este Excel lleva lo contado tal cual: si desde el conteo se vendió o se movió algo, en MTR va a quedar stock de más.
      Probá con «Usar otra planilla» en unos minutos, o usá este Excel solo si no salió nada desde que contaste.
      <span class="cx-detalle">Motivo: ${escaparHtml(env.sinMovidos)}</span></div>`);
  }
  const enDuda = env.cambios.filter(c => c.enDuda);
  if (enDuda.length) {
    avisos.push(`<div class="cx-aviso"><strong>Se mandaron a MTR hace unos minutos y no contestó</strong>
      Esperá 10 minutos antes de aplicar este Excel, por si ese ajuste entra después: ${lista(enDuda)}.</div>`);
  }
  const negativos = env.cambios.filter(c => c.negativo);
  if (negativos.length) {
    avisos.push(`<div class="cx-aviso"><strong>Se entregó más de lo contado</strong>
      Después de contar salió más de lo que había: quedan en 0. Revisalos: ${lista(negativos)}.</div>`);
  }
  avisos.push(avisoAjustadosAMano(env.cambios.filter(c => c.ajustadoAMano), lista));
  if (env.faltan.length) {
    avisos.push(`<div class="cx-aviso"><strong>${env.faltan.length} ${env.faltan.length === 1 ? 'artículo contado no está' : 'artículos contados no están'} en esta planilla</strong>
      No se suben y siguen pendientes: ${env.faltan.slice(0, 5).map(f => {
        const a = conteo.porId.get(f.mtr_id);
        return `${escaparHtml(a?.producto || f.mtr_id)}${a ? ` (${escaparHtml(textoVariante(a))})` : ''}`;
      }).join(', ')}${env.faltan.length > 5 ? '…' : ''}. Puede ser un artículo dado de baja en MTR o la planilla de otro depósito.</div>`);
  }
  const sumados = env.cambios.filter(c => c.yaSubido);
  if (sumados.length) {
    avisos.push(`<div class="cx-aviso"><strong>${sumados.length} ${sumados.length === 1 ? 'artículo ya se había subido' : 'artículos ya se habían subido'} con otro sector</strong>
      Van con el total de todos sus sectores. Si se vendieron entre un conteo y otro, revisalos:
      ${sumados.slice(0, 5).map(nombre).join(', ')}${sumados.length > 5 ? '…' : ''}.</div>`);
  }
  $c('cx-avisos').innerHTML = avisos.join('');

  $c('cx-cambios').innerHTML = env.cambios.map(c => {
    const variante = textoVariante(c.art);
    const p = conteo.productoDeId.get(c.mtr_id);
    const detalle = [variante, p?.codigo || c.art.codigo].filter(Boolean).join(' · ');
    const sectores = c.sectores.length > 1
      ? `<span class="cx-detalle">${c.sectores.map(s => `${escaparHtml(s.sector)}: ${fmtNum(s.cantidad)}`).join(' + ')}</span>` : '';
    const clase = c.diferencia > 0 ? 'dif-pos' : c.diferencia < 0 ? 'dif-neg' : '';
    const movido = env.sinMovidos ? '?' : !c.movido ? '—'
      : `${conSigno(c.movido)}${c.detalleMovido ? `<span class="cx-detalle">${escaparHtml(c.detalleMovido)}</span>` : ''}`;
    return `
      <tr>
        <td class="cell-title"><div><strong>${nombre(c)}</strong>
          ${detalle ? `<span class="cx-detalle">${escaparHtml(detalle)}</span>` : ''}${sectores}</div></td>
        <td data-label="MTR hoy">${fmtNum(c.mtr)}</td>
        <td data-label="Contado">${fmtNum(c.total)}</td>
        <td data-label="Movido después">${movido}</td>
        <td data-label="Queda"><strong>${fmtNum(c.queda)}</strong>
          <span class="cx-detalle ${clase}">${c.diferencia === 0 ? 'Igual' : conSigno(c.diferencia)}</span></td>
      </tr>`;
  }).join('');
}

function descargarExcelMTR() {
  const env = conteo.envio;
  if (!env) return;
  const url = URL.createObjectURL(env.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = env.nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $c('cx-subir').classList.remove('hidden');
  $c('cx-subir').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  showToast(`Descargado: ${env.nombre}. Ahora subilo en MTR.`);
}

async function marcarSubidoMTR() {
  const env = conteo.envio;
  if (!env) return;
  const btn = $c('cx-marcar');
  btn.disabled = true;
  btn.textContent = 'Marcando…';
  try {
    await marcarConteosSubidos(conteo.inventario.id, env.cambios.map(c => c.mtr_id), env.hasta);
    conteo.conteos = await getConteosInventario(conteo.inventario.id);
    conteo.envio = null;
    closeModal('conteoExcelModal');
    renderResumenConteo();
    renderListaSector();
    showToast(`Listo: ${env.cambios.length === 1 ? '1 artículo quedó' : `${fmtNum(env.cambios.length)} artículos quedaron`} como subidos a MTR`);
  } catch (err) {
    showToast('No se pudo marcar como subido: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ya lo apliqué en MTR';
  }
}

/* ---------- Subir a MTR por la API (Edge Function mtr-stock) ----------
   1. Trae lo pendiente, el catálogo de MTR y los movimientos de stock desde el primer conteo.
      Lo que se mandó y MTR no contestó se busca ahí: si entró, no se manda de nuevo.
   2. Calcula cuánto tiene que quedar: lo contado + lo que se movió en MTR después de contar
      (ventas y entregas restan), sin contar los ajustes que hizo esta misma web.
   3. MTR prueba el ajuste (dry_run) y se muestra la revisión: no se graba nada todavía.
   4. Al aplicar se manda la diferencia contra lo que MTR tenía en la prueba: si se vende algo
      mientras se revisa, esa venta no se pisa. Después se marcan los conteos como subidos. */

const MTR_VIGENCIA_CATALOGO_MS = 10 * 60 * 1000; // pasado este tiempo, el catálogo de MTR se vuelve a pedir
// Renglones por pedido al aplicar. MTR graba cerca de uno por segundo: 50 no entraban en el tiempo de espera
const MTR_TANDA = 20;
const ZONA_EMPRESA = 'America/Argentina/Buenos_Aires';
const fechaEmpresa = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: ZONA_EMPRESA }); // AAAA-MM-DD
const codigoComparable = t => String(t ?? '').trim().toUpperCase();
const errorConCodigo = (codigo, mensaje) => Object.assign(new Error(mensaje), { codigo });

// ID de la planilla de MTR → ID de la API: V1485 → { variante_id: 1485 } · P880 → { producto_id: 880 }
function idApiMTR(mtrId) {
  const m = /^([VP])(\d+)$/i.exec(String(mtrId ?? '').trim());
  if (!m) return null;
  return m[1].toUpperCase() === 'V' ? { variante_id: Number(m[2]) } : { producto_id: Number(m[2]) };
}

function indiceCatalogoMTR(productos) {
  const variantes = new Map();   // variante_id → variante (con su producto)
  const sinVariantes = new Map(); // producto_id → producto sin talles
  productos.forEach(p => {
    (p.variantes || []).forEach(v => variantes.set(v.variante_id, { ...v, producto: p }));
    if (!p.tiene_variantes) sinVariantes.set(p.producto_id, p);
  });
  return { variantes, sinVariantes };
}

// Partes del nombre que MTR le da a una variante ("M · Negro con fucsia" → m, negro con fucsia).
// Se corta por «·» y «|» y, aparte, también por «/», «,» y « - », por si un color los usa.
const textoComparable = t => normalizarBusqueda(t).replace(/\s+/g, ' ').trim();
function partesEtiqueta(etiqueta) {
  const s = String(etiqueta ?? '');
  return new Set([/\s*[·|]\s*/, /\s*[·|/,]\s*|\s+-\s+/].flatMap(re => s.split(re)).map(textoComparable).filter(Boolean));
}

// ¿La variante de MTR es el mismo talle y color que la fila de la planilla? (si MTR no dice nada, no se puede controlar)
function etiquetaCoincide(art, etiqueta) {
  const partes = partesEtiqueta(etiqueta);
  if (!partes.size) return true;
  return [art?.talle, art?.color].map(textoComparable).filter(Boolean).every(t => partes.has(t));
}

// Dónde está en MTR un artículo de la planilla. motivo = por qué no se puede usar (null = está bien):
// el ID tiene que existir y ser del mismo código, talle y color.
function buscarEnMtr(art, indice) {
  const api = idApiMTR(art?.mtr_id);
  const enMtr = api?.variante_id ? indice.variantes.get(api.variante_id)
    : api?.producto_id ? indice.sinVariantes.get(api.producto_id) : null;
  if (!enMtr) return { api, enMtr: null, motivo: 'no está en MTR con ese ID' };
  const codigoMtr = api.variante_id ? enMtr.producto?.codigo : enMtr.codigo;
  if (art?.codigo && codigoMtr && codigoComparable(art.codigo) !== codigoComparable(codigoMtr)) {
    return { api, enMtr, motivo: `en MTR ese ID es del código ${codigoMtr}` };
  }
  if (api.variante_id && !etiquetaCoincide(art, enMtr.etiqueta)) {
    return { api, enMtr, motivo: `en MTR ese ID es «${enMtr.etiqueta}»` };
  }
  return { api, enMtr, motivo: null };
}

// Cuántos artículos de la planilla coinciden con MTR (mismo ID, código, talle y color)
function coincidenciaCatalogoMTR(indice) {
  const articulos = conteo.catalogo.filter(a => a.lleva_stock);
  const fallas = [];
  articulos.forEach(a => {
    const r = buscarEnMtr(a, indice);
    if (r.motivo) fallas.push({ art: a, motivo: r.motivo });
  });
  return { total: articulos.length, ok: articulos.length - fallas.length, fallas };
}

// "Entrega de pedido −2 · Ajuste +1"
const resumenMovidos = movs => {
  const porTipo = new Map();
  movs.forEach(m => porTipo.set(m.tipo_nombre || m.tipo, (porTipo.get(m.tipo_nombre || m.tipo) || 0) + m.cantidad));
  return [...porTipo].filter(([, n]) => n).map(([t, n]) => `${t} ${conSigno(n)}`).join(' · ');
};

const claveApiMTR = x => (x.variante_id ? `v${x.variante_id}` : `p${x.producto_id}`);
const esTransferenciaMTR = m => /transfer/i.test(`${m.tipo} ${m.tipo_nombre}`);

// Un ajuste que se mandó y no se supo si entró: MTR no contestó a tiempo o la función se cortó.
// (Los «error» con ese mensaje son de antes del 22/12/2026, cuando no tenían estado propio.)
const ajusteSinRespuesta = a => !a.movimiento_id && (['enviando', 'incierto'].includes(a.estado) ||
  (a.estado === 'error' && /^No se pudo conectar con MTR/.test(a.mensaje || '')));
const MTR_ANTES_MS = 5 * 60 * 1000;    // la anotación puede ser posterior al movimiento…
const MTR_DESPUES_MS = 15 * 60 * 1000; // …o MTR puede tardar en grabarlo
const MTR_ESPERA_DUDA_MS = 10 * 60 * 1000; // hasta acá, un ajuste sin respuesta todavía puede entrar

// Movimientos de MTR por artículo, sin los ajustes que hizo esta web (no son ventas), y en enDuda
// los artículos (mtr_id) mandados hace un momento que todavía no aparecen en MTR.
// Los propios se reconocen por movimiento_id. Si MTR no contestó no hay movimiento_id: se buscan por
// artículo, cantidad y hora. El 17/12/2026 no se buscaban, cada reintento tomaba el ajuste anterior
// por una venta y lo restaba otra vez (FIT0117 violeta: −22 tres veces).
function separarMovimientosMTR(movimientos, ajustes, depositoId, ahora = Date.now()) {
  const propios = new Set(ajustes.map(a => a.movimiento_id).filter(Boolean));
  const delToken = new Map();
  movimientos.forEach(m => {
    if (!m.token_id || esTransferenciaMTR(m)) return;
    const clave = claveApiMTR(m);
    if (!delToken.has(clave)) delToken.set(clave, []);
    delToken.get(clave).push(m);
  });
  const enDuda = new Set();
  ajustes.forEach(a => { // del más viejo al más nuevo: manda lo último de cada artículo
    if (a.deposito_id !== depositoId) return;
    if (!ajusteSinRespuesta(a)) { enDuda.delete(a.mtr_id); return; }
    const api = idApiMTR(a.mtr_id);
    const t = Date.parse(a.creado_en);
    const hallado = api && (delToken.get(claveApiMTR(api)) || []).find(m => {
      const tm = Date.parse(m.fecha);
      return !propios.has(m.id) && tm >= t - MTR_ANTES_MS && tm <= t + MTR_DESPUES_MS &&
        (a.diferencia === null || a.diferencia === undefined || Number(a.diferencia) === m.cantidad);
    });
    if (hallado) { propios.add(hallado.id); enDuda.delete(a.mtr_id); }
    else if (ahora - t < MTR_ESPERA_DUDA_MS) enDuda.add(a.mtr_id);
  });

  // Fuera los propios y lo demás de su token. Pero los interdepósitos que la web pasa a MTR con el
  // mismo token sí mueven stock de verdad: esos se cuentan.
  const tokensPropios = new Set(movimientos.filter(m => propios.has(m.id) && m.token_id).map(m => m.token_id));
  const porClave = new Map();
  movimientos.forEach(m => {
    if (propios.has(m.id) || (m.token_id && tokensPropios.has(m.token_id) && !esTransferenciaMTR(m))) return;
    const clave = claveApiMTR(m);
    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push({ ...m, t: Date.parse(m.fecha) });
  });
  return { porClave, enDuda };
}

// Lo que se movió de un artículo contado (movs = sus movimientos en MTR).
// movido = después de su último conteo. entreSectores = entre el primer y el último sector contado
// (el total puede estar corrido). ajustadoAMano = lo que alguien ajustó en MTR (a mano o con una
// planilla) después de contar.
function movidoDesdeConteo(filas, movs) {
  const tiempos = filas.map(f => Date.parse(f.actualizado_en));
  const tRef = Math.max(...tiempos);
  const tPrimero = Math.min(...tiempos);
  const suma = arr => arr.reduce((s, m) => s + m.cantidad, 0);
  const despues = movs.filter(m => m.t > tRef);
  return {
    tRef,
    movido: suma(despues),
    detalleMovido: resumenMovidos(despues),
    entreSectores: filas.length > 1 ? suma(movs.filter(m => m.t > tPrimero && m.t <= tRef)) : 0,
    ajustadoAMano: suma(despues.filter(m => m.quien === 'persona' && /ajuste/i.test(m.tipo)))
  };
}

// Desde qué día pedirle los movimientos a MTR. Un día antes, por las dudas con la zona horaria:
// después se filtra por la hora exacta
const desdeMovimientosMTR = pendientes =>
  fechaEmpresa(Math.min(...pendientes.flatMap(p => p.filas.map(f => Date.parse(f.actualizado_en)))) - 24 * 3600 * 1000);

// Aviso compartido por la subida y el Excel
const avisoAjustadosAMano = (arr, lista) => (!arr.length ? '' : `<div class="cx-aviso"><strong>Alguien los ajustó en MTR después de contar</strong>
  A mano o con una planilla. Ese ajuste se suma a lo contado; si ya era para corregir este mismo conteo, quedaría
  dos veces. Revisalos o volvé a contarlos: ${lista(arr, i => ` (${conSigno(i.ajustadoAMano)})`)}.</div>`);

// Para cada artículo pendiente: con qué ID va a MTR y cuánto tiene que quedar (lo movido después de
// contar se descuenta si «descontar»). porClave y enDuda: de separarMovimientosMTR.
function calcularSubidaMTR({ pendientes, indice, porClave, enDuda, descontar }) {
  const items = [];
  const noEncontrados = [];
  pendientes.forEach(p => {
    const art = conteo.porId.get(p.mtr_id);
    const { api, enMtr, motivo } = buscarEnMtr(art || { mtr_id: p.mtr_id }, indice);
    if (motivo) {
      noEncontrados.push({ ...p, art, motivo });
      return;
    }
    const { tRef, ...mov } = movidoDesdeConteo(p.filas, porClave.get(claveApiMTR(api)) || []);
    // Lo cargado en MTR al artículo entero, sin talle ni color: no se puede repartir, solo se avisa
    const sinTalle = api.variante_id
      ? (porClave.get(`p${enMtr.producto?.producto_id}`) || []).filter(m => m.t > tRef).reduce((s, m) => s + m.cantidad, 0) : 0;
    const dadoDeBaja = api.variante_id ? (enMtr.activa === false || enMtr.producto?.activo === false) : enMtr.activo === false;
    const bruto = p.total + (descontar ? mov.movido : 0);
    items.push({
      ...p, art, api, etiqueta: enMtr.etiqueta || '',
      ...mov, sinTalle, dadoDeBaja, enDuda: enDuda.has(p.mtr_id),
      queda: Math.max(0, bruto), negativo: bruto < 0
    });
  });
  return { items, noEncontrados };
}

// Qué pasa con cada artículo al aplicar
function destinoSubidaMTR(i) {
  const estado = i.prueba?.estado;
  if (estado === 'error' || i.diferencia === null || i.diferencia === undefined) return 'error';
  if (estado === 'sin_cambio' || i.diferencia === 0) return 'igual';    // MTR ya tiene eso
  if (estado === 'falta_confirmar_tiendas') return 'tiendas';           // MTR pide confirmar
  return 'cambia';
}

// Un renglón que pasa el tope de unidades por renglón de la API de MTR (1.000 si no se eligió otro)
const AYUDA_TOPE_AJUSTE_MTR = 'Pasa el tope de unidades por ajuste que MTR acepta por API: el administrador ' +
  'lo sube (hasta 10.000) en MTR → Configuración → Para tu programador → Claves para otros sistemas. ' +
  'Si no, cargalo a mano en MTR.';

const AYUDA_ERRORES_MTR = {
  sin_funcion: 'Falta instalar en Supabase la función <code>mtr-stock</code> (pasos en <code>supabase/functions/mtr-stock/DEPLOY.md</code>).',
  sin_token: 'Falta cargar el token de MTR en Supabase: Edge Functions → Secrets → <code>MTR_API_TOKEN</code>.',
  sin_migracion: 'Falta correr en Supabase la migración <code>20261215b_inventario_ajustes_mtr.sql</code>.',
  ajuste_stock_apagado: 'En MTR falta prender «Permitir ajustar stock por API» (Configuración → Para tu programador → Claves para otros sistemas).',
  insufficient_scope: 'Al token de MTR le faltan permisos: tiene que tener productos:read, stock:read, stock_movimientos:read, stock:write y pedidos:read.',
  ip_not_allowed: 'El token de MTR está limitado a algunas IP: sacale esa restricción (Supabase no tiene IP fija).',
  invalid: 'MTR no reconoce el token. Generá uno nuevo en MTR y cargalo en Supabase.',
  expired: 'El token de MTR venció. Generá uno nuevo en MTR y cargalo en Supabase.',
  inactive: 'El token de MTR está revocado. Generá uno nuevo en MTR y cargalo en Supabase.',
  sin_permiso: 'Subir a MTR es solo para administradores.',
  ids_distintos: 'Los IDs de la planilla no se corresponden con los de la API de MTR. Avisá a sistemas.',
  sesion_vencida: 'Volvé a iniciar sesión en la web.',
  rate_limit: 'MTR pidió esperar un momento entre llamadas. Probá de nuevo en un minuto.',
  // Interdepósitos → transferencias
  sin_migracion_transferencias: 'Falta correr en Supabase la migración <code>20261219_interdeposito_transferencias_mtr.sql</code>.',
  transferencias_api_apagado: 'En MTR falta prender «Permitir transferencias entre depósitos por API» (Configuración → Para tu programador → Claves para otros sistemas).',
  transferencias_apagadas: 'En MTR están apagadas las transferencias entre depósitos: hay que prenderlas en la configuración de Abastecimiento y stock.'
};

function mostrarPasoMTR(paso, texto = '') {
  $c('cm-cargando').classList.toggle('hidden', paso !== 'cargando');
  $c('cm-mensaje').classList.toggle('hidden', paso !== 'mensaje');
  $c('cm-revision').classList.toggle('hidden', paso !== 'revision');
  if (paso === 'cargando') $c('cm-cargando-texto').textContent = texto;
}

function mensajeMTR(html) {
  $c('cm-mensaje').innerHTML = html;
  mostrarPasoMTR('mensaje');
}

// excel: ofrecer el Excel como alternativa (no después de aplicar a medias: pisaría lo que ya quedó en MTR)
function mostrarErrorMTR(err, { titulo = 'No se pudo preparar la subida', nota = 'Esta revisión no cambió nada en MTR. Mientras tanto podés usar el Excel.', excel = true } = {}) {
  const ayuda = AYUDA_ERRORES_MTR[err.codigo];
  const repite = ['sin_funcion', 'sin_token', 'sin_permiso'].includes(err.codigo); // la ayuda ya dice lo mismo
  mensajeMTR(`
    <div class="cx-aviso"><strong>${escaparHtml(titulo)}</strong>
      ${ayuda || ''}${ayuda && !repite ? '<br>' : ''}${repite ? '' : `<span class="cx-detalle">${escaparHtml(err.message)}</span>`}</div>
    <p>${escaparHtml(nota)}</p>
    <div class="form-actions">
      <button type="button" class="btn-secondary" data-cm="${excel ? 'excel' : 'cerrar'}">${excel ? 'Usar el Excel' : 'Cerrar'}</button>
      <button type="button" class="btn-primary" data-cm="reintentar">Reintentar</button>
    </div>`);
}

// Frenada desde el 22/12/2026. Al cargar un conteo, MTR da por salidos los pedidos de Mercado Libre en
// reparto: les saca la reserva y no los descuenta al entregarse. La web solo resta lo ya entregado, así
// que lo vendido después de contar y sin entregar quedaba de más (el 17/12, unas 240 u.).
// Se destraba cuando la cuenta reste esos pedidos: el token necesita pedidos:read (ver DEPLOY.md).
const SUBIDA_MTR_FRENADA = true;

function avisarSubidaFrenada() {
  openModal('conteoMtrModal');
  mensajeMTR(`
    <div class="cx-aviso"><strong>La subida a MTR está frenada</strong>
      La web todavía no resta lo que se vendió por Mercado Libre después de contar y no se entregó, y el stock
      quedaría de más. Lo contado está guardado y sigue pendiente.</div>
    <p>Si algo es urgente, cargalo a mano en MTR: poné lo que hay en el estante, sin contar lo que ya está
      vendido por Mercado Libre.</p>
    <div class="form-actions"><button type="button" class="btn-primary" data-cm="cerrar">Cerrar</button></div>`);
}

async function abrirSubidaMTR() {
  if (SUBIDA_MTR_FRENADA) { avisarSubidaFrenada(); return; }
  $c('cm-confirmar-tiendas').checked = false;
  openModal('conteoMtrModal');
  await prepararSubidaMTR();
}

function elegirDepositoMTR(depositos) {
  const sel = $c('cm-deposito');
  const ids = depositos.map(d => d.deposito_id);
  const elegido = [Number(sel.value), Number(localStorage.getItem('conteo_mtr_deposito'))].find(id => ids.includes(id)) ??
    (depositos.find(d => d.es_default) || depositos[0]).deposito_id;
  sel.innerHTML = depositos.map(d =>
    `<option value="${d.deposito_id}">${escaparHtml(d.nombre)}${d.es_default ? ' (principal)' : ''}</option>`).join('');
  sel.value = String(elegido);
  sel.disabled = depositos.length === 1;
  return elegido;
}

async function prepararSubidaMTR() {
  const turno = ++conteo.mtr.turno; // si se vuelve a preparar (otro depósito, etc.), la anterior se descarta
  const vigente = () => turno === conteo.mtr.turno;
  conteo.subida = null;
  try {
    mostrarPasoMTR('cargando', 'Trayendo lo último que se contó…');
    const inv = conteo.inventario;
    const [conteos, ajustes] = await Promise.all([
      getConteosInventario(inv.id), // incluye lo que cargaron otros
      getAjustesMTR(inv.id).catch(err => {
        throw /inventario_ajustes_mtr|PGRST205|schema cache|\[404\]/i.test(err.message)
          ? errorConCodigo('sin_migracion', err.message) : err;
      })
    ]);
    if (!vigente()) return;
    conteo.conteos = conteos;
    renderResumenConteo();
    renderListaSector();
    const pendientes = articulosPendientesConteo();
    if (!pendientes.length) {
      mensajeMTR(`<p>No hay nada para subir: todo lo contado ya está en MTR. Cuando cuentes más artículos, volvé acá.</p>
        <div class="form-actions"><button type="button" class="btn-primary" data-cm="cerrar">Cerrar</button></div>`);
      return;
    }

    mostrarPasoMTR('cargando', 'Conectando con MTR…');
    if (!conteo.mtr.estado) conteo.mtr.estado = await llamarMTR('estado');
    if (!vigente()) return;
    // Los depósitos donde se puede contar: activos y no «en tránsito» (eso no está en ningún estante)
    const depositos = (conteo.mtr.estado.depositos || []).filter(d => d.activo && d.tipo !== 'transito');
    if (!depositos.length) throw errorConCodigo('sin_deposito', 'MTR no devolvió ningún depósito activo.');
    const depositoId = elegirDepositoMTR(depositos);

    if (!conteo.mtr.catalogo || Date.now() - conteo.mtr.catalogoEn > MTR_VIGENCIA_CATALOGO_MS) {
      mostrarPasoMTR('cargando', 'Trayendo los artículos de MTR…');
      const cat = await llamarMTR('catalogo');
      if (!vigente()) return;
      conteo.mtr.catalogo = indiceCatalogoMTR(cat.productos || []);
      conteo.mtr.catalogoEn = Date.now();
    }

    // ¿Los IDs de la planilla son los de MTR? Se mide sobre todo el catálogo: si la mayoría no
    // coincide en código, talle y color, algo está mal en la correspondencia y no se sube nada.
    const coincidencia = coincidenciaCatalogoMTR(conteo.mtr.catalogo);
    if (coincidencia.total >= 20 && coincidencia.ok / coincidencia.total < 0.8) {
      const ejemplos = coincidencia.fallas.slice(0, 3)
        .map(f => `${f.art.mtr_id} ${f.art.producto} ${textoVariante(f.art)} (${f.motivo})`).join('; ');
      throw errorConCodigo('ids_distintos', `Solo ${fmtNum(coincidencia.ok)} de ${fmtNum(coincidencia.total)} artículos ` +
        `de la planilla coinciden con MTR (mismo ID, código, talle y color). Por ejemplo: ${ejemplos}.`);
    }

    mostrarPasoMTR('cargando', 'Trayendo lo que se movió en MTR desde que contaste…');
    const movs = await llamarMTR('movimientos', { desde: desdeMovimientosMTR(pendientes), deposito_id: depositoId });
    if (!vigente()) return;

    const { items, noEncontrados } = calcularSubidaMTR({
      pendientes,
      indice: conteo.mtr.catalogo,
      ...separarMovimientosMTR(movs.movimientos || [], ajustes, depositoId),
      descontar: $c('cm-descontar').checked
    });
    // Si fallan muchos y son la mayoría, los IDs de la planilla no son los de la API: mejor no seguir
    if (noEncontrados.length >= 10 && noEncontrados.length > items.length) {
      throw errorConCodigo('ids_distintos', `${fmtNum(noEncontrados.length)} de ${fmtNum(pendientes.length)} artículos ` +
        'contados no aparecen en MTR con el mismo ID que en la planilla. Hay que revisar cómo se corresponden antes de subir.');
    }
    if (!items.length) {
      mensajeMTR(`
        <div class="cx-aviso"><strong>Lo que falta subir no se encontró en MTR</strong>
          ${noEncontrados.slice(0, 8).map(f => `${escaparHtml(f.art?.producto || f.mtr_id)} (${escaparHtml(f.motivo)})`).join(', ')}${noEncontrados.length > 8 ? '…' : ''}.
          Siguen pendientes: revisalos en MTR, o borrá ese conteo si fue un error.</div>
        <div class="form-actions"><button type="button" class="btn-primary" data-cm="cerrar">Cerrar</button></div>`);
      return;
    }

    mostrarPasoMTR('cargando', `MTR está probando el ajuste de ${plural(items.length, 'artículo', 'artículos')}…`);
    const prueba = await llamarMTR('ajustar', {
      dry_run: true,
      deposito_id: depositoId,
      renglones: items.map(i => ({ ref: i.mtr_id, ...i.api, cantidad_nueva: i.queda }))
    });
    if (!vigente()) return;
    const porRef = new Map((prueba.renglones || []).map(r => [r.ref, r]));
    items.forEach(i => {
      i.prueba = porRef.get(i.mtr_id) || { estado: 'error', mensaje: 'MTR no devolvió este artículo.' };
      i.mtrAhora = i.prueba.cantidad_actual ?? null;
      i.diferencia = i.mtrAhora === null ? null : i.queda - i.mtrAhora;
      // «Sin cambio» con otro stock no cierra: no se marca como subido sin mandarlo
      if (i.prueba.estado === 'sin_cambio' && i.diferencia !== 0) {
        i.prueba = {
          ...i.prueba, estado: 'error',
          mensaje: `MTR dice que no cambia, pero tiene ${i.mtrAhora === null ? 'otro stock' : fmtNum(i.mtrAhora)} y tiene que quedar ${fmtNum(i.queda)}. Probá de nuevo; si sigue, cargalo a mano en MTR.`
        };
      }
      // Se mandó recién y no se sabe si entró: mandarlo ahora podría aplicarlo dos veces
      if (i.enDuda) {
        i.prueba = {
          ...i.prueba, estado: 'error',
          mensaje: 'Se mandó hace unos minutos y MTR todavía no confirmó si lo grabó. Para no aplicarlo dos veces, esperá 10 minutos y volvé a abrir «Subir a MTR».'
        };
      }
    });

    // Último cambio que entró en la revisión: lo cargado después sigue pendiente (+1 ms por los microsegundos de la base)
    const ultimo = Math.max(...items.flatMap(i => i.filas.map(f => Date.parse(f.actualizado_en))));
    conteo.subida = {
      items,
      noEncontrados,
      depositoId,
      deposito: depositos.find(d => d.deposito_id === depositoId)?.nombre || '',
      coincidencia,
      descontar: $c('cm-descontar').checked,
      incompleto: movs.completo === false,
      hasta: new Date(ultimo + 1).toISOString(),
      clave: `conteo-${crypto.randomUUID()}` // Idempotency-Key: MTR no aplica dos veces lo mismo
    };
    renderSubidaMTR();
  } catch (err) {
    if (!vigente()) return;
    console.error('[Conteo] Subir a MTR:', err);
    mostrarErrorMTR(err);
  }
}

function renderSubidaMTR() {
  const sub = conteo.subida;
  mostrarPasoMTR('revision');
  const grupo = d => sub.items.filter(i => destinoSubidaMTR(i) === d);
  const errores = grupo('error');
  const tiendas = grupo('tiendas');
  const iguales = grupo('igual');
  const cambian = [...grupo('cambia'), ...tiendas];
  const validos = sub.items.filter(i => destinoSubidaMTR(i) !== 'error');

  const co = sub.coincidencia;
  $c('cm-catalogo').textContent = co.ok === co.total
    ? `Planilla y MTR coinciden: los ${fmtNum(co.total)} artículos tienen el mismo ID, código, talle y color.`
    : `Planilla y MTR: coinciden ${fmtNum(co.ok)} de ${fmtNum(co.total)} artículos. Los que no coinciden no se suben ` +
      `(por ejemplo ${co.fallas.slice(0, 2).map(f => `${f.art.producto} ${textoVariante(f.art)}: ${f.motivo}`).join('; ')}).`;

  $c('cm-cambian').textContent = fmtNum(cambian.length);
  $c('cm-cambian-desc').textContent = iguales.length
    ? `${plural(iguales.length, 'ya está igual', 'ya están iguales')} en MTR` : `En ${sub.deposito}`;
  $c('cm-contado').textContent = fmtNum(validos.reduce((s, i) => s + i.total, 0));
  $c('cm-contado-desc').textContent = `MTR tiene ${fmtNum(validos.reduce((s, i) => s + i.mtrAhora, 0))}`;
  $c('cm-diferencia').textContent = conSigno(cambian.reduce((s, i) => s + i.diferencia, 0));

  const nombre = i => escaparHtml(conteo.productoDeId.get(i.mtr_id)?.producto || i.art?.producto || i.mtr_id);
  const lista = (arr, extra = () => '') => arr.slice(0, 5).map(i => `${nombre(i)}${extra(i)}`).join(', ') + (arr.length > 5 ? '…' : '');
  const avisos = [];
  if (sub.noEncontrados.length) {
    avisos.push(`<div class="cx-aviso"><strong>${plural(sub.noEncontrados.length, 'artículo contado no se encontró', 'artículos contados no se encontraron')} en MTR</strong>
      No se suben y siguen pendientes: ${lista(sub.noEncontrados, f => ` (${escaparHtml(f.motivo)})`)}.</div>`);
  }
  if (errores.length) {
    avisos.push(`<div class="cx-aviso"><strong>${plural(errores.length, 'artículo no se puede subir', 'artículos no se pueden subir')}</strong>
      Siguen pendientes. El motivo de cada uno está en la tabla.</div>`);
  }
  if (tiendas.length) {
    avisos.push(`<div class="cx-aviso"><strong>MTR pide confirmar ${plural(tiendas.length, 'subida grande', 'subidas grandes')} de stock</strong>
      Son artículos publicados en tiendas conectadas a MTR: ${lista(tiendas)}. Marcá la confirmación de abajo para incluirlos.</div>`);
  }
  const negativos = sub.items.filter(i => i.negativo && sub.descontar);
  if (negativos.length) {
    avisos.push(`<div class="cx-aviso"><strong>Se entregó más de lo contado</strong>
      Después de contar salió más de lo que había: quedan en 0. Revisalos: ${lista(negativos)}.</div>`);
  }
  const corridos = sub.items.filter(i => i.entreSectores);
  if (corridos.length) {
    avisos.push(`<div class="cx-aviso"><strong>Se movieron entre un sector y otro</strong>
      Están en varios sectores y hubo movimientos en MTR entre los conteos: el total puede estar corrido. ${lista(corridos, i => ` (${conSigno(i.entreSectores)})`)}.</div>`);
  }
  avisos.push(avisoAjustadosAMano(sub.descontar ? sub.items.filter(i => i.ajustadoAMano) : [], lista));
  // Uno por artículo (varios talles del mismo artículo cuentan una vez)
  const porProducto = arr => [...new Map(arr.map(i => [conteo.productoDeId.get(i.mtr_id)?.clave || i.mtr_id, i])).values()];
  const sinTalle = porProducto(sub.items.filter(i => i.sinTalle));
  if (sinTalle.length) {
    avisos.push(`<div class="cx-aviso"><strong>Hubo movimientos en MTR sin talle ni color</strong>
      Después de contar se cargó stock al artículo entero, sin decir de qué talle, así que no se descuenta.
      Revisalos: ${lista(sinTalle, i => ` (${conSigno(i.sinTalle)})`)}.</div>`);
  }
  const deBaja = porProducto(sub.items.filter(i => i.dadoDeBaja));
  if (deBaja.length) {
    avisos.push(`<div class="cx-aviso"><strong>${plural(deBaja.length, 'artículo está dado de baja', 'artículos están dados de baja')} en MTR</strong>
      Se suben igual; si MTR no acepta el ajuste, figura en la tabla: ${lista(deBaja)}.</div>`);
  }
  if (sub.incompleto) {
    avisos.push(`<div class="cx-aviso"><strong>MTR devolvió demasiados movimientos</strong>
      Puede faltar alguno en «Movido después». Conviene subir más seguido.</div>`);
  }
  $c('cm-avisos').innerHTML = avisos.join('');

  const orden = { error: 0, tiendas: 1, cambia: 2, igual: 3 };
  const filas = [...sub.items].sort((a, b) =>
    orden[destinoSubidaMTR(a)] - orden[destinoSubidaMTR(b)] || Math.abs(b.diferencia ?? 0) - Math.abs(a.diferencia ?? 0));
  $c('cm-cambios').innerHTML = filas.map(i => {
    const destino = destinoSubidaMTR(i);
    const detalle = [textoVariante(i.art || {}) || i.etiqueta, conteo.productoDeId.get(i.mtr_id)?.codigo].filter(Boolean).join(' · ');
    const sectores = i.sectores.length > 1
      ? `<span class="cx-detalle">${i.sectores.map(s => `${escaparHtml(s.sector)}: ${fmtNum(s.cantidad)}`).join(' + ')}</span>` : '';
    const motivo = destino === 'error'
      ? `<span class="cx-detalle cm-error-texto">${escaparHtml(i.prueba?.mensaje || 'MTR no lo acepta')}${
        i.prueba?.error === 'limite_excedido' ? ` ${AYUDA_TOPE_AJUSTE_MTR}` : ''}</span>` : '';
    const movido = i.movido
      ? `${conSigno(i.movido)}${i.detalleMovido ? `<span class="cx-detalle">${escaparHtml(i.detalleMovido)}</span>` : ''}` +
        (sub.descontar ? '' : '<span class="cx-detalle">No se descuenta</span>')
      : '—';
    const clase = i.diferencia > 0 ? 'dif-pos' : i.diferencia < 0 ? 'dif-neg' : '';
    const queda = destino === 'error' ? '—'
      : destino === 'igual' ? `${fmtNum(i.queda)} <span class="cx-detalle">Igual</span>`
      : `<strong>${fmtNum(i.queda)}</strong> <span class="cx-detalle ${clase}">${conSigno(i.diferencia)}</span>`;
    return `
      <tr class="${destino === 'error' ? 'cm-fila-error' : ''}">
        <td class="cell-title"><div><strong>${nombre(i)}</strong>
          ${detalle ? `<span class="cx-detalle">${escaparHtml(detalle)}</span>` : ''}${sectores}${motivo}</div></td>
        <td data-label="Contado" style="font-weight: 600;">${fmtNum(i.total)}</td>
        <td data-label="Movido después">${movido}</td>
        <td data-label="MTR ahora">${i.mtrAhora === null ? '—' : fmtNum(i.mtrAhora)}</td>
        <td data-label="Queda">${queda}</td>
      </tr>`;
  }).join('');

  $c('cm-tiendas-fila').classList.toggle('hidden', !tiendas.length);
  actualizarBotonAplicarMTR();
}

// Lo que se manda a MTR y lo que ya está igual (se marca como subido sin tocar MTR)
function seleccionSubidaMTR() {
  const sub = conteo.subida;
  if (!sub) return { enviar: [], iguales: [] };
  const confirmarTiendas = $c('cm-confirmar-tiendas').checked;
  return {
    enviar: sub.items.filter(i => {
      const d = destinoSubidaMTR(i);
      return d === 'cambia' || (d === 'tiendas' && confirmarTiendas);
    }),
    iguales: sub.items.filter(i => destinoSubidaMTR(i) === 'igual')
  };
}

function actualizarBotonAplicarMTR() {
  const { enviar, iguales } = seleccionSubidaMTR();
  const btn = $c('cm-aplicar');
  btn.disabled = !enviar.length && !iguales.length;
  btn.textContent = enviar.length ? `Aplicar en MTR (${fmtNum(enviar.length)})`
    : iguales.length ? `Marcar como subidos (${fmtNum(iguales.length)})` : 'Nada para aplicar';
}

async function aplicarSubidaMTR() {
  const sub = conteo.subida;
  if (!sub) return;
  const { enviar, iguales } = seleccionSubidaMTR();
  if (!enviar.length && !iguales.length) return;
  const btn = $c('cm-aplicar');
  btn.disabled = true;
  btn.textContent = 'Aplicando en MTR…';
  $c('cm-cancelar').disabled = true;
  conteo.subida = null; // se aplica una sola vez: para reintentar se vuelve a revisar contra MTR
  const inv = conteo.inventario;

  // De a tandas, cada una en su pedido: MTR tarda cerca de un segundo por renglón y Supabase corta la
  // función a los dos minutos y medio. Si una se corta, no se sigue con las demás.
  const porRef = new Map();
  const avisosSubida = new Set();
  const confirmarTiendas = $c('cm-confirmar-tiendas').checked;
  let corte = null;
  for (let n = 0; n < enviar.length && !corte; n += MTR_TANDA) {
    const tanda = enviar.slice(n, n + MTR_TANDA);
    if (enviar.length > MTR_TANDA) btn.textContent = `Aplicando en MTR… ${fmtNum(n)} de ${fmtNum(enviar.length)}`;
    try {
      const r = await llamarMTR('ajustar', {
        dry_run: false,
        inventario_id: inv.id,
        deposito_id: sub.depositoId,
        clave: `${sub.clave}-${n / MTR_TANDA + 1}`,
        confirmar_subida_tiendas: confirmarTiendas,
        observacion: `Conteo físico · ${inv.nombre}`,
        renglones: tanda.map(i => ({ ref: i.mtr_id, ...i.api, diferencia: i.diferencia, contado: i.total }))
      });
      (r.renglones || []).forEach(x => porRef.set(x.ref, x));
      if (r.aviso) avisosSubida.add(r.aviso);
    } catch (err) {
      console.error('[Conteo] Aplicar en MTR:', err);
      corte = err;
      tanda.forEach(i => porRef.set(i.mtr_id, { estado: 'incierto', mensaje: `no se sabe si entró: ${err.message}` }));
      enviar.slice(n + MTR_TANDA).forEach(i => porRef.set(i.mtr_id, { estado: 'error', mensaje: 'no se llegó a mandar' }));
    }
  }
  $c('cm-cancelar').disabled = false;
  if (corte && enviar.length <= MTR_TANDA && !iguales.length) {
    mostrarErrorMTR(corte, {
      titulo: 'No se pudo terminar de aplicar',
      nota: 'Puede que una parte haya quedado aplicada en MTR. Tocá «Reintentar»: la web vuelve a comparar con MTR y solo manda lo que falte.',
      excel: false
    });
    return;
  }

  const subidos = iguales.map(i => i.mtr_id);
  const aprobar = [];
  const fallidos = [];
  enviar.forEach(i => {
    const r = porRef.get(i.mtr_id);
    if (r && ['ajustado', 'sin_cambio', 'pendiente_aprobacion'].includes(r.estado)) {
      subidos.push(i.mtr_id);
      if (r.estado === 'pendiente_aprobacion') aprobar.push(i);
    } else {
      fallidos.push({ ...i, mensaje: r?.mensaje || 'MTR no lo aplicó' });
    }
  });

  let errorMarcado = null;
  if (subidos.length) {
    try {
      await marcarConteosSubidos(inv.id, subidos, sub.hasta);
    } catch (err) {
      errorMarcado = err;
    }
  }
  try {
    conteo.conteos = await getConteosInventario(inv.id);
  } catch (err) {
    console.warn('[Conteo] No se pudieron releer los conteos:', err.message);
  }
  renderResumenConteo();
  renderListaSector();

  const ajustados = enviar.length - fallidos.length;
  const nombre = i => escaparHtml(conteo.productoDeId.get(i.mtr_id)?.producto || i.mtr_id);
  mensajeMTR(`
    <div class="cm-listo"><strong>${ajustados ? `Listo: ${plural(ajustados, 'artículo ajustado', 'artículos ajustados')} en MTR` : 'Listo'}</strong>
      ${escaparHtml(sub.deposito)}.${iguales.length ? ` ${plural(iguales.length, 'artículo ya estaba igual', 'artículos ya estaban iguales')}.` : ''}
      Lo subido quedó marcado y deja de figurar como pendiente.</div>
    ${aprobar.length ? `<div class="cx-aviso"><strong>${plural(aprobar.length, 'ajuste quedó', 'ajustes quedaron')} para aprobar en MTR</strong>
      Aprobalos en la pantalla de Stock de MTR: ${aprobar.slice(0, 5).map(nombre).join(', ')}${aprobar.length > 5 ? '…' : ''}.</div>` : ''}
    ${fallidos.length ? `<div class="cx-aviso"><strong>${plural(fallidos.length, 'artículo no se pudo subir', 'artículos no se pudieron subir')}</strong>
      Siguen pendientes: ${fallidos.slice(0, 5).map(i => `${nombre(i)} (${escaparHtml(i.mensaje)})`).join(', ')}${fallidos.length > 5 ? '…' : ''}.</div>` : ''}
    ${avisosSubida.size ? `<div class="cx-aviso"><strong>Ojo</strong>${escaparHtml([...avisosSubida].join(' '))}</div>` : ''}
    ${errorMarcado ? `<div class="cx-aviso"><strong>MTR quedó ajustado, pero no se marcaron como subidos</strong>
      ${escaparHtml(errorMarcado.message)}. Tocá «Revisar de nuevo»: lo que ya está igual en MTR se marca solo.</div>` : ''}
    <div class="form-actions">
      ${fallidos.length || errorMarcado ? '<button type="button" class="btn-secondary" data-cm="reintentar">Revisar de nuevo</button>' : ''}
      <button type="button" class="btn-primary" data-cm="cerrar">Cerrar</button>
    </div>`);
  if (ajustados) showToast(`MTR actualizado: ${plural(ajustados, 'artículo', 'artículos')}`);
}

/* ---------- Cargar desde WhatsApp ----------
  Los que cuentan mandan lo contado por WhatsApp, cada uno a su manera: «1167 negro m 3»,
  «Calza Zurich negra: S2 M4», «fit 170 x 4», «3 s 4 m»… Se pega el mensaje (o varios juntos) y la
  web lo lee renglón por renglón contra el catálogo de MTR: código o nombre del artículo, color,
  talle y cantidad, en cualquier orden.
  - Un renglón sin artículo sigue con el del renglón anterior (y con su color): así se entiende el
    formato en columna «1167» / «Negro» / «S 3» / «M 4».
  - «Sector 3», «Pasillo 2»… cambian el sector de lo que sigue.
  - Nada se carga sin revisar: lo dudoso (falta el color, dos artículos parecidos, un código que no
    existe) queda marcado para elegirlo o corregir el mensaje.
---------------------------------------------- */

const WSP_MAX_OPCIONES = 60; // artículos del desplegable cuando hay duda (si son más, mejor el código)
const conjuntoWsp = texto => new Set(texto.split(' '));
const WSP = {
  // Palabras que no dicen nada del artículo
  relleno: conjuntoWsp('de del la el los las lo y e o en con sin para por un una unos unas hay son quedan ' +
    'queda tengo tenemos talle talles color colores cant cantidad cantidades stock conteo contado contados ' +
    'aca ahi mas otro otros otra otras unico unica sueltas sueltos cada'),
  cantidad: conjuntoWsp('x u un uni unid unids unidad unidades ud uds pza pzas pieza piezas par pares'),
  marcaTalle: conjuntoWsp('t tl tal talle'),
  marcaCodigo: conjuntoWsp('cod codigo art articulo ref sku nro numero'),
  outlet: conjuntoWsp('outlet oulet outet outlt out'),
  // «6 cajas de 500»: se multiplica
  envase: conjuntoWsp('caja cajas cj cjs bulto bultos pack packs paquete paquetes bolsa bolsas blister blisters ' +
    'fardo fardos display displays'),
  sector: conjuntoWsp('sector pasillo estanteria estante gondola zona ubicacion modulo perchero mesa isla columna'),
  resumen: conjuntoWsp('total totales subtotal'),
  sistema: conjuntoWsp('omitido omitida omitidos eliminado elimino cifrados editado adjunto'),
  unidadPeso: conjuntoWsp('kg kgs kilo kilos gr grs cm mm lt lts litro litros'),
  unidadTalle: { oz: 'oz', onza: 'oz', onzas: 'oz', cm: 'cm', cms: 'cm' },
  conectorColor: conjuntoWsp('con y e'),
  stopNombre: conjuntoWsp('con de del la el los las y e para sin en a al x'),
  abrevColor: { bco: 'blanco', bca: 'blanco', blco: 'blanco', blc: 'blanco', ngo: 'negro', ngro: 'negro',
    ngr: 'negro', neg: 'negro', fuxia: 'fucsia', fucia: 'fucsia', bordeaux: 'bordo' },
  talleIgual: { xxl: '2xl', xxxl: '3xl', xxxxl: '4xl', xxxxxl: '5xl', adulto: 'adult', adultos: 'adult',
    nina: 'nino', ninos: 'nino', ninas: 'nino' },
  tallesLetra: conjuntoWsp('xs s m l xl 2xl 3xl 4xl 5xl 6xl 7xl xxl xxxl')
};

// «2,5 kg» es un número solo (2.5); sin unidad, «3,4» son dos
const DECIMAL_CON_UNIDAD = /(\d+)[.,](\d+)(?=\s*(?:kg|kgs|kilos?|gr|grs|cm|mm|lts?|litros?|oz)\b)/g;
const unirDecimales = t => normalizarBusqueda(t).replace(DECIMAL_CON_UNIDAD, '$1.$2');
const palabrasWsp = texto => unirDecimales(texto).match(/[a-z]+|\d+(?:\.\d+)?/g) || [];
// Partes de un código para compararlo: «FIT0170», «fit 170» y «Fit-0170» dan lo mismo
const parteCodigo = r => (/^\d+$/.test(r) ? r.replace(/^0+(?=\d)/, '') : r.toUpperCase());
const claveCodigo = codigo => palabrasWsp(codigo).map(parteCodigo).join('·');
// «XXL» = «2XL», «16 oz» = «16OZ», «Niña» = «Niño»
function normTalle(t) {
  const s = normalizarBusqueda(t).replace(/[^a-z0-9]/g, '');
  return WSP.talleIgual[s] || s.replace(/(onzas?|oz)$/, 'oz').replace(/cms$/, 'cm');
}

// Distancia de edición (cuántas letras cambian), cortando apenas pasa el tope
function distanciaEdicion(a, b, tope) {
  if (Math.abs(a.length - b.length) > tope) return tope + 1;
  let previa = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const fila = [i];
    let minimo = i;
    for (let j = 1; j <= b.length; j++) {
      fila[j] = Math.min(previa[j] + 1, fila[j - 1] + 1, previa[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      minimo = Math.min(minimo, fila[j]);
    }
    if (minimo > tope) return tope + 1;
    previa = fila;
  }
  return previa[b.length];
}

// Cuánto se parece una palabra del mensaje (a) a una del catálogo (b): 1 = igual, 0 = nada.
// Acepta plural y femenino («calzas»), el principio de la palabra («musc») y un error de tipeo.
const raizPalabra = w => w.replace(/(es|s)$/, '').replace(/[aoe]$/, '');
function parecidoPalabra(a, b) {
  if (a === b) return 1;
  if (/\d/.test(a) || /\d/.test(b)) return 0;
  if (a.length >= 4 && raizPalabra(a) === raizPalabra(b)) return 0.9;
  if (a.length >= 4 && b.startsWith(a)) return 0.8;
  if (a.length >= 5 && b.length >= 5 && distanciaEdicion(a, b, 1) <= 1) return 0.75;
  if (a.length >= 8 && distanciaEdicion(a, b, 2) <= 2) return 0.6;
  return 0;
}

// Lo que el lector necesita del catálogo (se arma una vez por planilla)
function indiceWsp() {
  if (conteo.wspIndice) return conteo.wspIndice;
  const ix = {
    porCodigo: new Map(),   // clave del código → productos
    kits: new Map(),        // clave del código → nombre (kits: no se cuentan)
    vocabColor: new Set(),  // palabras de todos los colores
    coloresTodos: [],       // todos los colores de MTR, con sus palabras
    tallesTodos: new Set(WSP.tallesLetra),
    porPalabra: new Map(),  // palabra del nombre → productos que la tienen
    porLetra: new Map(),    // primera letra → palabras del nombre (para buscar parecidas)
    idf: new Map(),         // palabra del nombre → cuánto distingue (rara = mucho)
    datos: new Map()        // producto → { colores, talles, nombre, outlet }
  };
  conteo.catalogo.forEach(a => {
    if (!a.lleva_stock && a.codigo) ix.kits.set(claveCodigo(a.codigo), a.producto);
  });
  conteo.productos.forEach(p => {
    if (p.codigo) {
      const clave = claveCodigo(p.codigo);
      if (!ix.porCodigo.has(clave)) ix.porCodigo.set(clave, []);
      ix.porCodigo.get(clave).push(p);
    }
    const colores = unicosEnOrden(p.variantes.map(v => v.color || '')).filter(Boolean)
      .map(nombre => ({ nombre, palabras: palabrasWsp(nombre).filter(w => !WSP.conectorColor.has(w)) }))
      .sort((a, b) => b.palabras.length - a.palabras.length); // primero los de más palabras: «Gris Topo» antes que «Gris»
    colores.forEach(c => c.palabras.forEach(w => ix.vocabColor.add(w)));
    const talles = new Set(p.variantes.map(v => normTalle(v.talle)).filter(Boolean));
    talles.forEach(t => ix.tallesTodos.add(t));
    const nombre = unicosEnOrden(palabrasWsp(p.producto)
      .filter(w => !WSP.stopNombre.has(w) && (w.length >= 3 || /^\d+$/.test(w))));
    ix.datos.set(p, { colores, talles, nombre, outlet: nombre.some(w => /^(outlet|oulet|outet)$/.test(w)) });
    nombre.forEach(w => {
      if (!ix.porPalabra.has(w)) ix.porPalabra.set(w, new Set());
      ix.porPalabra.get(w).add(p);
    });
  });
  const todos = new Map();
  ix.datos.forEach(d => d.colores.forEach(c => todos.set(c.nombre.toLowerCase(), c)));
  ix.coloresTodos = [...todos.values()].sort((a, b) => b.palabras.length - a.palabras.length);
  const total = conteo.productos.length || 1;
  ix.porPalabra.forEach((productos, w) => {
    ix.idf.set(w, Math.log(1 + total / productos.size));
    if (!/^\d+$/.test(w)) {
      if (!ix.porLetra.has(w[0])) ix.porLetra.set(w[0], []);
      ix.porLetra.get(w[0]).push(w);
    }
  });
  conteo.wspIndice = ix;
  return ix;
}

// «negras» → «negro», «grises» → «gris», «bco» → «blanco» (si es una palabra de algún color)
function raizColor(w, ix) {
  if (ix.vocabColor.has(w)) return w;
  if (WSP.abrevColor[w]) return WSP.abrevColor[w];
  const sinPlural = [w.replace(/es$/, ''), w.replace(/s$/, '')];
  const opciones = [...sinPlural, ...[w, ...sinPlural].map(x => x.replace(/a$/, 'o'))];
  return opciones.find(x => x.length >= 3 && ix.vocabColor.has(x)) || w;
}

const esRellenoWsp = w => WSP.relleno.has(w) || WSP.cantidad.has(w) || WSP.marcaCodigo.has(w) ||
  WSP.marcaTalle.has(w) || WSP.unidadPeso.has(w) || WSP.envase.has(w) || w.length < 2;

// Palabra que puede ser parte del nombre de un artículo (no es color, talle ni relleno)
const palabraDeNombreWsp = (w, ix) => w.length >= 3 && !esRellenoWsp(w) && !WSP.sector.has(w) &&
  !WSP.resumen.has(w) && !ix.tallesTodos.has(normTalle(w)) && !ix.vocabColor.has(raizColor(w, ix));

// ¿Se parece a alguna palabra de los nombres del catálogo? («calsa» → «calza»)
function pareceNombreWsp(w, ix) {
  return w.length >= 4 && (ix.porLetra.get(w[0]) || []).some(m => parecidoPalabra(w, m) >= 0.75);
}

/* Encabezado que agrega WhatsApp al copiar varios mensajes:
   «[16/12/26, 10:32] Juan: …», «[10:32 a. m., 16/12/2026] Juan: …», «16/12/26 10:32 - Juan: …» */
const WSP_HORA = String.raw`\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?\s*m\.?)?`;
const WSP_FECHA = String.raw`\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}`;
const WSP_ENCABEZADO = new RegExp(String.raw`^\s*\[?\s*(?:${WSP_FECHA},?\s*${WSP_HORA}|${WSP_HORA},?\s*${WSP_FECHA})` +
  String.raw`\s*\]?\s*(?:[-–]\s*)?`, 'i');

function quitarEncabezadoWsp(linea) {
  const limpia = linea.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ''); // marcas invisibles de WhatsApp
  const resto = limpia.replace(WSP_ENCABEZADO, '');
  if (resto === limpia) return { texto: limpia.trim(), autor: null };
  const m = /^([^:]{1,60}?):\s?(.*)$/.exec(resto);
  // Sin «Nombre:» es un aviso de WhatsApp («Los mensajes están cifrados…»)
  return m ? { texto: m[2].trim(), autor: m[1].trim() } : { texto: '', autor: null };
}

/* Parte un renglón en palabras y números, sin tildes ni mayúsculas. Cada uno sabe cómo se une al
   anterior: «fit0170» → fit + 0170 «pegado»; «5005-s-rosa» → 5005, s, rosa «guion»; con espacio,
   «espacio». Comas, dos puntos, barras… quedan como separadores. */
function tokensWsp(texto) {
  const t = unirDecimales(texto);
  const tokens = [];
  let union = 'espacio';
  const re = /([a-z]+)|(\d+(?:\.\d+)?)|(\s+)|([\s\S])/gu;
  let m;
  while ((m = re.exec(t))) {
    if (m[1] || m[2]) {
      tokens.push({ tipo: m[1] ? 'pal' : 'num', v: m[1] || m[2], union });
      union = 'pegado';
    } else if (m[4] === '-' && union === 'pegado' && /[a-z0-9]/.test(t[re.lastIndex] || '')) {
      union = 'guion';
    } else if (m[4] && ',;|/+=:()-–—'.includes(m[4])) {
      tokens.push({ tipo: 'sep', v: m[4], union: 'espacio' });
      union = 'espacio';
    } else {
      union = 'espacio'; // espacios, emojis, asteriscos de negrita…
    }
  }
  return tokens;
}

// Palabras del renglón: tokens pegados entre sí (sin separador en el medio)
function palabrasDeTokens(tk) {
  const palabras = [];
  tk.forEach((t, i) => {
    const ultima = palabras[palabras.length - 1];
    if (t.tipo === 'sep') palabras.push(null);
    else if (t.union === 'pegado' && ultima) ultima.hasta = i;
    else palabras.push({ desde: i, hasta: i });
  });
  return palabras;
}

// ¿Alguna palabra es un talle o color de la prenda que el artículo de fitness no tiene? («226 negro s 3»)
function encajaWsp(productos, t, ix) {
  return productos.some(p => {
    const d = ix.datos.get(p);
    return d.talles.has(normTalle(t.v)) || d.colores.some(c => c.palabras.includes(raizColor(t.v, ix)));
  });
}
const prefiereRopaWsp = (tokens, ropa, fitness, ix) =>
  tokens.some(t => t.tipo === 'pal' && encajaWsp(ropa, t, ix) && !encajaWsp(fitness, t, ix));

/* Busca códigos de artículo: hasta 4 palabras seguidas («fit 0439 1» = FIT0439-1). Un número solo
   («226») es código si abre el renglón o viene después de «cod»; después de un talle o de una «x»
   es una cantidad («m 226», «x 226»).
   Lo que se cuenta es de fitness: un número que abre el renglón («396», «0396 - 6») es FIT0396 sin
   escribir «fit»; si el renglón dice «outlet», OUTFIT0396. Un número solo en el renglón es la cantidad
   del artículo de arriba si todavía no tiene una (esperaCantidad); si ya la tiene, es otro código. Si el número también es un código de ropa
   (226 = Top Miami), gana fitness salvo que el renglón traiga un talle o color que solo tiene la prenda. */
function buscarCodigosWsp(tk, et, ix, { esperaCantidad = false } = {}) {
  const palabras = palabrasDeTokens(tk);
  const hayNumDespues = i => tk.some((t, j) => j > i && t.tipo === 'num' && !et[j]);
  const outlet = tk.some(t => t.tipo === 'pal' && WSP.outlet.has(t.v));
  const prefijos = outlet ? ['OUTFIT', 'OUFIT', 'O'] : ['FIT'];
  // ¿El número abre el renglón? (antes solo puede haber «outlet», «fit», «cod»…) y no es «6 cajas», «500 u.»
  const abreRenglon = (desde, hasta) => tk.slice(0, desde).every(t => t.tipo === 'sep' ||
      WSP.outlet.has(t.v) || WSP.marcaCodigo.has(t.v) || t.v === 'fit') &&
    !(tk[hasta + 1]?.tipo === 'pal' && tk[hasta + 1].v !== 'x' && (WSP.cantidad.has(tk[hasta + 1].v) ||
      WSP.envase.has(tk[hasta + 1].v) || WSP.unidadPeso.has(tk[hasta + 1].v))) &&
    (hayNumDespues(hasta) || !esperaCantidad); // «300» solo, debajo de un artículo sin cantidad, es su cantidad
  let hayProducto = false;
  for (let k = 0; k < palabras.length; k++) {
    if (!palabras[k]) continue;
    for (const largo of [4, 3, 2, 1]) {
      const ventana = palabras.slice(k, k + largo);
      if (ventana.length < largo || ventana.some(x => !x)) continue;
      const desde = ventana[0].desde;
      const hasta = ventana[largo - 1].hasta;
      const runs = tk.slice(desde, hasta + 1);
      if (!runs.some(t => t.tipo === 'num')) continue; // todos los códigos tienen números
      const clave = runs.map(t => parteCodigo(t.v)).join('·');
      let productos = ix.porCodigo.get(clave);
      if (runs[0].tipo === 'num' && !hayProducto && abreRenglon(desde, hasta)) {
        const deFitness = prefijos.map(pre => ix.porCodigo.get(`${pre}·${clave}`)).find(Boolean);
        if (deFitness && (outlet || !productos || !prefiereRopaWsp(tk.slice(hasta + 1), productos, deFitness, ix))) {
          // Si el número también es de una prenda, queda como alternativa: los renglones de abajo pueden
          // traer su talle o color («226» / «Avellana» / «S: 1»)
          et[desde] = { tipo: 'producto', productos: deFitness, fuente: 'codigo', alternativa: outlet ? null : productos || null };
          for (let i = desde + 1; i <= hasta; i++) et[i] = { tipo: 'parte' };
          hayProducto = true;
          k += largo - 1;
          break;
        }
      }
      const kit = !productos && ix.kits.get(clave);
      if (!productos && !kit) continue;
      if (runs.length === 1) { // un número solo: ¿código o cantidad?
        let p = desde - 1;
        if (tk[p]?.tipo === 'sep' && ':=#'.includes(tk[p].v)) p--;
        const previo = tk[p];
        const tras = previo?.tipo === 'pal' ? normTalle(previo.v) : '';
        const alFinal = !tk.slice(hasta + 1).some(t => t.tipo !== 'sep');
        if (previo?.tipo === 'pal' && WSP.marcaCodigo.has(previo.v)) { /* «cod 226» */ }
        else if (previo?.tipo === 'pal' && (ix.tallesTodos.has(tras) || WSP.cantidad.has(previo.v) ||
          WSP.marcaTalle.has(previo.v))) continue;
        else if (alFinal && previo?.tipo === 'pal' && ix.vocabColor.has(raizColor(previo.v, ix))) continue; // «negro 240»
        else if (esperaCantidad && !previo && alFinal) continue; // «1167» y abajo «226»: es la cantidad
        else if (hayProducto && !(previo && previo.tipo !== 'pal' && tk[hasta + 1]?.tipo === 'pal' && hayNumDespues(hasta))) continue;
      }
      et[desde] = kit ? { tipo: 'kit', nombre: kit } : { tipo: 'producto', productos, fuente: 'codigo' };
      for (let i = desde + 1; i <= hasta; i++) et[i] = { tipo: 'parte' };
      hayProducto = hayProducto || !kit;
      k += largo - 1;
      break;
    }
  }
}

/* Busca el artículo por el nombre («calza zurich», «musculosa gibraltar»). Suma lo que coincide,
   pesando más las palabras raras (el nombre de la ciudad) que las comunes («calza»).
   - palabras: las que solo pueden ser del nombre.
   - opcionales: las que pueden ser del nombre o no («Pollera Lima», «Chaleco Negro Hombre» tienen un
     color en el nombre; «25 kg»): suman si el nombre las tiene, no restan si no.
   - atributos: talles y colores del renglón; desempatan («musculosa ... talle S» no es un artículo sin talles).
   Devuelve los productos empatados en el primer puesto (si son varios, hay que elegir) y qué palabras usó. */
function buscarPorNombreWsp(palabras, opcionales, atributos, ix) {
  const pares = new Map(); // producto → [{ i, m, valor }]
  const anotar = (p, i, m, valor) => {
    if (!pares.has(p)) pares.set(p, []);
    pares.get(p).push({ i, m, valor });
  };
  const buscar = ({ i, w }, minimo) => {
    let lista = (ix.porLetra.get(w[0]) || []).map(m => ({ m, s: parecidoPalabra(w, m) })).filter(x => x.s >= minimo);
    if (lista.some(x => x.s === 1)) lista = lista.filter(x => x.s >= 0.9); // si existe tal cual, nada de parecidas
    lista.forEach(({ m, s }) => ix.porPalabra.get(m).forEach(p => anotar(p, i, m, s * ix.idf.get(m))));
  };
  palabras.forEach(x => buscar(x, 0.6));
  const previos = new Set(pares.keys());
  opcionales.forEach(x => {
    if (/^\d/.test(x.w)) (ix.porPalabra.get(x.w) || []).forEach(p => anotar(p, x.i, x.w, ix.idf.get(x.w)));
    else buscar(x, 0.9);
  });
  // Un color del renglón que otro producto tiene en el nombre («camuflado», «negra») vale lo mismo para
  // el que lo tiene como color: si no, «Calza Ciclista Chennai camuflado» se iría a «Ciclista Chennai Camuflado»
  const valorColor = new Map();
  pares.forEach(cands => cands.forEach(c => {
    const x = opcionales.find(o => o.i === c.i);
    if (x && !/^\d/.test(x.w)) valorColor.set(c.i, Math.max(valorColor.get(c.i) || 0, c.valor));
  }));
  const pideOutlet = palabras.some(({ w }) => /^out|^oul/.test(w));
  const lista = [...pares].filter(([p]) => previos.has(p)).map(([p, cands]) => {
    // Cada palabra del mensaje y del nombre se usa una sola vez (la mejor coincidencia primero)
    const usadas = new Map();
    const tomadas = new Set();
    cands.sort((a, b) => b.valor - a.valor).forEach(c => {
      if (usadas.has(c.i) || tomadas.has(c.m)) return;
      usadas.set(c.i, c);
      tomadas.add(c.m);
    });
    const datos = ix.datos.get(p);
    const faltan = datos.nombre.filter(w => !tomadas.has(w));
    const distintiva = [...tomadas].some(m => ix.porPalabra.get(m).size <= 20) || !faltan.length;
    let puntaje = [...usadas.values()].reduce((s, u) => s + u.valor, 0)
      - 0.15 * faltan.reduce((s, w) => s + ix.idf.get(w), 0)
      - (datos.outlet && !pideOutlet ? 2 : 0);
    valorColor.forEach((valor, i) => {
      const w = raizColor(opcionales.find(o => o.i === i).w, ix);
      if (!usadas.has(i) && datos.colores.some(c => c.palabras.includes(w))) puntaje += valor;
    });
    if (atributos.talles.length) puntaje += atributos.talles.some(t => datos.talles.has(t)) ? 1 : -1.5;
    if (atributos.colores.length && datos.colores.length) {
      puntaje += atributos.colores.some(w => datos.colores.some(c => c.palabras.includes(w))) ? 0.5 : -0.5;
    }
    return { p, usadas, puntaje, distintiva };
  }).filter(e => e.distintiva).sort((a, b) => b.puntaje - a.puntaje);
  if (!lista.length) return null;
  const empatados = lista.filter(e => e.puntaje >= lista[0].puntaje - 0.6);
  return { productos: empatados.map(e => e.p), usadas: [...lista[0].usadas.keys()] };
}

// Datos de varios productos juntos (cuando todavía no se sabe cuál de ellos es)
function datosProductosWsp(productos, ix) {
  if (productos.length === 1) return ix.datos.get(productos[0]);
  const lista = productos.map(p => ix.datos.get(p));
  const colores = new Map();
  lista.forEach(d => d.colores.forEach(c => colores.set(c.nombre, c)));
  return {
    colores: [...colores.values()].sort((a, b) => b.palabras.length - a.palabras.length),
    talles: new Set(lista.flatMap(d => [...d.talles])),
    nombre: unicosEnOrden(lista.flatMap(d => d.nombre))
  };
}

/* Talle en la posición i: «m», «xxl», «2xl», «12 oz», «280cm», «t 2» o «talle 2». Un talle que el
   artículo no tiene («xxl» en uno que llega a XL) se marca para avisar. */
function leerTalleWsp(tk, i, datos, ix) {
  const t = tk[i];
  const sig = tk[i + 1];
  const talles = datos ? datos.talles : ix.tallesTodos;
  const conocido = v => (talles.has(v) ? { t: v } : (datos && datos.talles.size && ix.tallesTodos.has(v) ? { mal: v } : null));
  if (t.tipo === 'num') {
    if (sig?.tipo === 'pal' && WSP.unidadTalle[sig.v]) { // 12 oz, 280 cm
      const r = conocido(t.v + WSP.unidadTalle[sig.v]);
      return r && { ...r, hasta: i + 1 };
    }
    if (sig?.tipo === 'pal' && sig.union === 'pegado' && talles.has(normTalle(t.v + sig.v))) {
      return { t: normTalle(t.v + sig.v), hasta: i + 1 }; // 2xl
    }
    // Talles que son números (1, 2, 3…): «talle 2», «t2» o un número seguido de otro («2 5» = talle 2, 5 u.)
    if (datos && talles.has(t.v)) {
      let p = i - 1;
      if (tk[p]?.tipo === 'sep' && tk[p].v === ':') p--;
      if (tk[p]?.tipo === 'pal' && WSP.marcaTalle.has(tk[p].v)) return { t: t.v, hasta: i };
      let s = i + 1;
      while (tk[s]?.tipo === 'sep' && ':=-'.includes(tk[s].v)) s++;
      if (tk[s]?.tipo === 'num' && !tk.slice(s + 1).some(x => x.tipo === 'num')) return { t: t.v, hasta: i };
    }
    return null;
  }
  if (t.tipo !== 'pal' || WSP.cantidad.has(t.v) || WSP.marcaTalle.has(t.v)) return null;
  const v = normTalle(t.v);
  if (!ix.tallesTodos.has(v) && !WSP.tallesLetra.has(v)) return null;
  if (datos && !datos.talles.size) return { ignorar: true, hasta: i }; // el artículo no tiene talles
  const r = conocido(v);
  return r && { ...r, hasta: i };
}

// ¿Empieza en i el color de varias palabras («gris topo», «negro con blanco», «negra/blanca»)?
// Devuelve dónde termina, o -1.
function frasesColorWsp(tk, i, palabras, ix) {
  let j = i;
  for (const [k, pw] of palabras.entries()) {
    if (k > 0) {
      while ((tk[j]?.tipo === 'sep' && '-/'.includes(tk[j].v)) || (tk[j]?.tipo === 'pal' && WSP.conectorColor.has(tk[j].v))) j++;
    }
    if (tk[j]?.tipo !== 'pal' || raizColor(tk[j].v, ix) !== pw) return -1;
    j++;
  }
  return j - 1;
}

/* Color en la posición i: primero el nombre completo («gris topo», «negro con blanco», «negra/blanca»),
   después una palabra suelta que lo identifica («topo», «neg»). Si hay varios posibles, quedan todos. */
function leerColorWsp(tk, i, datos, ix) {
  const t = tk[i];
  if (t.tipo !== 'pal') return null;
  const w = raizColor(t.v, ix);
  if (!datos) return ix.vocabColor.has(w) ? { colores: null, hasta: i } : null;
  for (const c of datos.colores) {
    const fin = frasesColorWsp(tk, i, c.palabras, ix);
    if (fin >= 0) return { colores: [c.nombre], hasta: fin };
  }
  if (WSP.relleno.has(t.v) || WSP.conectorColor.has(t.v)) return null;
  if (datos.colores.length) { // un color que existe en MTR pero no en este artículo: entero, para el aviso
    for (const c of ix.coloresTodos) {
      const fin = frasesColorWsp(tk, i, c.palabras, ix);
      if (fin >= 0 && c.palabras.length > 1) {
        return { mal: tk.slice(i, fin + 1).map(x => x.v).join(' '), hasta: fin };
      }
    }
  }
  let posibles = datos.colores.filter(c => c.palabras.includes(w));
  if (!posibles.length && t.v.length >= 3 && !esRellenoWsp(t.v)) {
    posibles = datos.colores.filter(c => c.palabras.some(pw => pw.startsWith(t.v)));
  }
  if (posibles.length) return { colores: posibles.map(c => c.nombre), hasta: i };
  if (ix.vocabColor.has(w)) return datos.colores.length ? { mal: t.v, hasta: i } : { ignorar: true, hasta: i };
  return null;
}

/* Cajas: «6 cajas de 500 unidades» = 3.000, «8 cajas x 100», «500 u x 6 cajas», «6x500».
   La cantidad queda con la cuenta, para mostrarla en la revisión. «6 cajas» sin decir cuántas trae
   cada una queda sin cantidad, para que la escriban. */
function leerCajasWsp(tk, et) {
  const libre = i => tk[i]?.tipo === 'num' && !et[i];
  const esPal = (i, conjunto) => tk[i]?.tipo === 'pal' && conjunto.has(tk[i].v);
  const POR = conjuntoWsp('de x por con c');
  const saltear = (i, conjunto) => { // salta palabras de unión y separadores («de», «x», «:», «(»)
    while (tk[i] && ((tk[i].tipo === 'pal' && conjunto.has(tk[i].v)) || (tk[i].tipo === 'sep' && ':(-'.includes(tk[i].v)))) i++;
    return i;
  };
  const marcar = (desde, hasta, cant) => {
    for (let j = desde; j <= hasta; j++) et[j] = { tipo: 'parte' };
    et[desde] = { tipo: 'cant', ...cant };
  };
  const plural = (n, i) => `${fmtNum(n)} ${tk[i].v}`; // «6 cajas», como lo escribieron
  for (let i = 0; i < tk.length; i++) {
    if (!libre(i)) continue;
    const n = Number(tk[i].v);
    if (esPal(i + 1, WSP.envase)) {
      const k = saltear(i + 2, POR);
      if (libre(k)) { // «6 cajas de 500»
        const m = Number(tk[k].v);
        marcar(i, k, { n: n * m, calculo: `${plural(n, i + 1)} × ${fmtNum(m)}` });
        i = k;
      } else { // «6 cajas»: falta cuántas trae cada una
        marcar(i, i + 1, { n: null, aviso: `Dice «${plural(n, i + 1)}»: escribí cuántas unidades son en total` });
        i += 1;
      }
      continue;
    }
    // «500 u x 6 cajas», «500 unidades por 6 cajas»
    let j = i + 1;
    if (esPal(j, WSP.cantidad) && tk[j].v !== 'x') j++;
    if (esPal(j, conjuntoWsp('x por')) && libre(j + 1) && esPal(j + 2, WSP.envase)) {
      const m = Number(tk[j + 1].v);
      marcar(i, j + 2, { n: n * m, calculo: `${plural(m, j + 2)} × ${fmtNum(n)}` });
      i = j + 2;
      continue;
    }
    // «6x500», «6 x 500»: dos números con una «x» en el medio
    if (esPal(i + 1, conjuntoWsp('x')) && libre(i + 2) && !libre(i + 3)) {
      const m = Number(tk[i + 2].v);
      marcar(i, i + 2, { n: n * m, calculo: `${fmtNum(n)} × ${fmtNum(m)}` });
      i += 2;
    }
  }
}

/* Lee un renglón. Devuelve lo que encontró en orden: artículo, color, talle y cantidades, más las
   palabras que no entendió. ctx = artículo (y color) que viene del renglón anterior. */
function analizarRenglonWsp(tk, ctx, ix) {
  const et = tk.map(t => (t.tipo === 'sep' ? { tipo: 'sep' } : null));
  let cambioArticulo = null;
  // «m/c», «m/cta», «m/larga»: manga corta o larga (es parte del nombre, no el talle M)
  tk.forEach((t, i) => {
    if (t.v === 'm' && tk[i + 1]?.v === '/' && /^(c|cta|corta|l|lar|larga)$/.test(tk[i + 2]?.v || '')) {
      et[i] = { tipo: 'parte' };
      if (tk[i + 2].v.length === 1) et[i + 2] = { tipo: 'parte' }; // «cta», «larga» quedan para buscar el nombre
    }
  });
  buscarCodigosWsp(tk, et, ix, { esperaCantidad: !!ctx?.productos && !ctx.usado });
  // ¿Un código que no está en el catálogo? «9999 negro m 3», «fit9999 2»: no es una cantidad
  let codigoDesconocido = '';
  if (!et.some(e => e?.tipo === 'producto' || e?.tipo === 'kit')) {
    const palabras = palabrasDeTokens(tk).filter(Boolean);
    const esCodigo = ({ desde, hasta }) => {
      const runs = tk.slice(desde, hasta + 1);
      if (runs.some((t, k) => et[desde + k])) return false;
      if (runs.length === 1) return false;
      const letras = runs.filter(t => t.tipo === 'pal').map(t => t.v).join('');
      return runs.some(t => t.tipo === 'num') && !ix.tallesTodos.has(normTalle(letras)) && !WSP.cantidad.has(letras) &&
        !WSP.marcaTalle.has(letras) && !WSP.unidadPeso.has(letras) && !WSP.unidadTalle[letras];
    };
    const primera = palabras.find(p => !(tk[p.desde].tipo === 'pal' && p.desde === p.hasta &&
      (WSP.outlet.has(tk[p.desde].v) || WSP.marcaCodigo.has(tk[p.desde].v) || tk[p.desde].v === 'fit')));
    const numeroInicial = primera && primera.desde === primera.hasta && tk[primera.desde].tipo === 'num' &&
      tk[primera.desde].v.length >= 3 && tk.some((t, i) => i > primera.hasta && t.tipo === 'num');
    const raro = numeroInicial ? primera : palabras.find(esCodigo);
    if (raro) {
      codigoDesconocido = tk.slice(raro.desde, raro.hasta + 1).map(t => t.v).join('').toUpperCase();
      for (let i = raro.desde; i <= raro.hasta; i++) et[i] = { tipo: 'parte' };
    }
  }

  if (!codigoDesconocido && !et.some(e => e?.tipo === 'producto' || e?.tipo === 'kit')) {
    const palabras = [];
    tk.forEach((t, i) => { if (!et[i] && t.tipo === 'pal' && palabraDeNombreWsp(t.v, ix)) palabras.push({ i, w: t.v }); });
    if (palabras.length) {
      const opcionales = [];
      const atributos = { talles: [], colores: [] };
      // Números que pueden ser del nombre: con unidad («25 kg») o, si hay más de un número, uno suelto
      // («Kit x 3 bandas … 2»); nunca el marcado como cantidad («x 2», «2 u») ni el pegado a un talle («4xl»)
      const conUnidad = i => tk[i + 1]?.tipo === 'pal' && WSP.unidadPeso.has(tk[i + 1].v);
      const libres = tk.map((t, i) => i).filter(i => tk[i].tipo === 'num' && !et[i]);
      const hayUnidad = libres.some(conUnidad);
      const esPalabra = (t, conjunto) => t?.tipo === 'pal' && conjunto.has(t.v);
      // «Kit x 3 bandas»: la «x 3» está en el medio del nombre (sigue una palabra del nombre), no es cantidad
      const dentroDelNombre = i => tk[i + 1]?.tipo === 'pal' && palabraDeNombreWsp(tk[i + 1].v, ix);
      const puedeSerNombre = i => conUnidad(i) || (libres.length > 1 && !hayUnidad &&
        (!esPalabra(tk[i - 1], WSP.cantidad) || dentroDelNombre(i)) && !esPalabra(tk[i + 1], WSP.cantidad) &&
        !esPalabra(tk[i - 1], WSP.marcaTalle) &&
        !(tk[i + 1]?.tipo === 'pal' && tk[i + 1].union === 'pegado') && !(tk[i - 1]?.tipo === 'pal' && ix.tallesTodos.has(normTalle(tk[i - 1].v))));
      tk.forEach((t, i) => {
        if (et[i]) return;
        if (t.tipo === 'num' && puedeSerNombre(i)) opcionales.push({ i, w: t.v });
        if (t.tipo === 'num' && tk[i + 1]?.tipo === 'pal' && tk[i + 1].union === 'pegado') {
          atributos.talles.push(normTalle(t.v + tk[i + 1].v)); // «3xl», «12oz»
        }
        if (t.tipo !== 'pal') return;
        const color = raizColor(t.v, ix);
        if (ix.vocabColor.has(color)) {
          opcionales.push({ i, w: t.v });
          atributos.colores.push(color);
        }
        const talle = normTalle(t.v);
        if ((ix.tallesTodos.has(talle) || WSP.tallesLetra.has(talle)) && !WSP.cantidad.has(t.v)) atributos.talles.push(talle);
      });
      const r = buscarPorNombreWsp(palabras, opcionales, atributos, ix);
      if (r) {
        const [primera, ...resto] = [...r.usadas].sort((a, b) => a - b);
        et[primera] = { tipo: 'producto', productos: r.productos, fuente: 'nombre' };
        resto.forEach(i => { et[i] = { tipo: 'parte' }; });
        // la unidad del número que se usó como nombre («25 kg»)
        r.usadas.forEach(i => {
          if (tk[i].tipo === 'num' && tk[i + 1]?.tipo === 'pal' && WSP.unidadPeso.has(tk[i + 1].v)) et[i + 1] ||= { tipo: 'parte' };
        });
        // Números que son parte del nombre («Kit x 5 bandas», «2 en 1»), si queda otro para la cantidad
        if (r.productos.length === 1) {
          const nombre = ix.datos.get(r.productos[0]).nombre;
          const libres = () => tk.filter((t, i) => t.tipo === 'num' && !et[i]).length;
          tk.forEach((t, i) => {
            if (t.tipo === 'num' && !et[i] && nombre.includes(t.v) && libres() > 1) et[i] = { tipo: 'parte' };
          });
        }
      }
    }
  }

  // Color y talle, con el artículo que rige en cada punto del renglón (lo escrito antes del
  // artículo, «negro 1167 m 3», va con ese artículo si no viene uno del renglón anterior)
  const primerProducto = et.findIndex(e => e?.tipo === 'producto');
  // «226» se leyó como FIT0226, pero este renglón trae un talle o color que solo tiene la prenda 226
  if (primerProducto < 0 && ctx?.alternativa && prefiereRopaWsp(tk, ctx.alternativa, ctx.productos, ix)) {
    cambioArticulo = ctx.alternativa;
    ctx = { ...ctx, productos: ctx.alternativa, alternativa: null };
  }
  const cantAntes = tk.some((t, i) => i < primerProducto && t.tipo === 'num' && !et[i]);
  let productos = (primerProducto >= 0 && (!ctx || !cantAntes)) ? et[primerProducto].productos : (ctx?.productos || null);
  for (let i = 0; i < tk.length; i++) {
    if (et[i]?.tipo === 'producto') productos = et[i].productos;
    if (et[i]) continue;
    const datos = productos && datosProductosWsp(productos, ix);
    const t = tk[i];
    // Palabras del nombre del artículo («1167 calza zurich negra»): no son color
    if (datos && t.tipo === 'pal' && !datos.colores.some(c => c.palabras.includes(raizColor(t.v, ix))) &&
        datos.nombre.some(n => parecidoPalabra(t.v, n) >= 0.9)) {
      et[i] = { tipo: 'parte' };
      continue;
    }
    const talle = leerTalleWsp(tk, i, datos, ix);
    if (talle) {
      et[i] = talle.ignorar ? { tipo: 'parte' }
        : { tipo: 'talle', t: talle.t || null, mal: talle.mal || null, palabra: tk.slice(i, talle.hasta + 1).map(x => x.v).join(' ') };
      for (let j = i + 1; j <= talle.hasta; j++) et[j] = { tipo: 'parte' };
      i = talle.hasta;
      continue;
    }
    const color = leerColorWsp(tk, i, datos, ix);
    if (color) {
      et[i] = color.ignorar ? { tipo: 'parte' } : { tipo: 'color', colores: color.colores, mal: color.mal || null,
        palabra: tk.slice(i, color.hasta + 1).filter(x => x.tipo === 'pal').map(x => x.v).join(' ') };
      for (let j = i + 1; j <= color.hasta; j++) et[j] = { tipo: 'parte' };
      i = color.hasta;
    }
  }

  leerCajasWsp(tk, et);

  // Cantidades: los números que quedan («3+2» = 5)
  for (let i = 0; i < tk.length; i++) {
    const deCajas = et[i]?.tipo === 'cant';
    if (!deCajas && (et[i] || tk[i].tipo !== 'num')) continue;
    const cant = deCajas ? { ...et[i] } : { tipo: 'cant', n: Number(tk[i].v) };
    let j = i;
    while (j < tk.length && (et[j + 1]?.tipo === 'parte' && j + 1 > i && deCajas)) j++; // fin de «6 cajas de 500»
    while (cant.n !== null && tk[j + 1]?.v === '+' && tk[j + 2]?.tipo === 'num' && !et[j + 2]) {
      cant.n += Number(tk[j + 2].v);
      if (cant.calculo) cant.calculo += ` + ${fmtNum(Number(tk[j + 2].v))}`;
      et[j + 1] = et[j + 2] = { tipo: 'parte' };
      j += 2;
    }
    et[i] = cant;
  }

  const sobran = tk.filter((t, i) => !et[i] && t.tipo === 'pal' && !esRellenoWsp(t.v) && !WSP.sector.has(t.v)).map(t => t.v);
  const secuencia = et.map((e, i) => (e && ['producto', 'kit', 'color', 'talle', 'cant'].includes(e.tipo) ? { ...e, i } : null))
    .filter(Boolean);
  return { secuencia, sobran, codigoDesconocido, cambioArticulo };
}

/* Arma los artículos de un renglón ya leído. Dos formas de escribir:
   «s 3 m 4» (la cantidad después del talle) y «3 s 4 m» (antes). Un color al final del renglón vale
   para todo el renglón («S:3 M:4 negro»). */
function emisionesWsp(secuencia, ctx) {
  // Tramos: lo que va antes del primer artículo del renglón sigue con el del renglón anterior
  const tramos = [{ productos: ctx?.productos || null, desdeCtx: true, items: [] }];
  secuencia.forEach(e => {
    if (e.tipo === 'producto' || e.tipo === 'kit') {
      tramos.push({ productos: e.productos || null, alternativa: e.alternativa || null, kit: e.nombre, desdeCtx: false, items: [] });
    }
    else tramos[tramos.length - 1].items.push(e);
  });
  const [primero, ...resto] = tramos;
  if (resto.length && primero.items.length && (!primero.productos || !primero.items.some(e => e.tipo === 'cant'))) {
    // Sin artículo del renglón anterior: lo escrito antes del código va con él («negro 1167 m 3»)
    const cants = primero.items.filter(e => e.tipo === 'cant');
    const atributos = primero.items.filter(e => e.tipo !== 'cant');
    resto[0].items.unshift(...atributos);
    // «3 1167 negro m»: la cantidad vino antes del artículo
    if (resto.length === 1 && !resto[0].items.some(e => e.tipo === 'cant')) resto[0].items.push(...cants);
    else resto[0].items.unshift(...cants);
    primero.items = [];
  } else if (resto.length === 1 && primero.items.length && primero.items.every(e => e.tipo === 'cant') &&
      !resto[0].items.some(e => e.tipo === 'cant')) {
    resto[0].items.push(...primero.items); // «3 1167 negro m» con un artículo antes
    primero.items = [];
  }
  return tramos.filter(t => !t.desdeCtx || t.items.length).map(tramo => {
    const items = tramo.items;
    const cants = items.filter(e => e.tipo === 'cant');
    const conTalle = items.some(e => e.tipo === 'talle');
    const tipoPar = conTalle ? 'talle' : 'color';
    const ultimoPar = items.map(e => e.tipo).lastIndexOf(tipoPar);
    const ultimaCant = items.map(e => e.tipo).lastIndexOf('cant');
    // ¿«3 s 4 m»? Cada cantidad tiene un talle justo después y el renglón termina en talle
    const antes = cants.length > 0 && ultimoPar > ultimaCant && items.every((e, k) =>
      e.tipo !== 'cant' || items[k + 1]?.tipo === tipoPar);
    let color = tramo.desdeCtx ? (ctx?.color || null) : null;
    let talle = tramo.desdeCtx ? (ctx?.talle || null) : null;
    let colorDelRenglon = false; // ya hubo un color en este renglón desde la última cantidad
    const salida = [];
    items.forEach((e, k) => {
      if (e.tipo === 'color') {
        color = colorDelRenglon && color && !antes ? unirColoresWsp(color, e) : e;
        colorDelRenglon = true;
      }
      else if (e.tipo === 'talle') talle = e;
      else if (e.tipo === 'cant') {
        if (antes) {
          let c = color;
          let t = null;
          let otro = false;
          for (let j = k + 1; j < items.length && items[j].tipo !== 'cant'; j++) {
            if (items[j].tipo === 'color') { c = otro ? unirColoresWsp(c, items[j]) : items[j]; otro = true; }
            if (items[j].tipo === 'talle') t = items[j];
          }
          salida.push({ color: c, talle: t || talle, n: e.n, calculo: e.calculo, aviso: e.aviso });
        } else {
          salida.push({ color, talle, n: e.n, calculo: e.calculo, aviso: e.aviso });
          talle = null;
          colorDelRenglon = false;
        }
      }
    });
    // Color escrito al final, después de todas las cantidades
    const colorFinal = !antes && items.slice(ultimaCant + 1).find(e => e.tipo === 'color');
    if (colorFinal) salida.forEach(s => { if (!s.color) s.color = colorFinal; });
    return { ...tramo, salida, color, talle, hayCant: cants.length > 0 };
  });
}

// Resuelve qué artículo de MTR es: filtra las variantes por talle y color
function itemWsp({ productos, color, talle, n, calculo, aviso }, base) {
  const item = { ...base, productos, cantidad: n ?? null, calculo: calculo || '', avisoCantidad: aviso || '',
    variante: null, candidatos: [], motivo: '' };
  const nombre = productos.length === 1 ? (productos[0].codigo || productos[0].producto) : 'Ese artículo';
  let posibles = productos.flatMap(p => p.variantes);
  const porTalle = v => talle?.t && normTalle(v.talle) === talle.t;
  const porColor = v => color?.colores?.includes(v.color);
  if (talle?.mal) item.motivo = `${nombre} no tiene talle ${(talle.palabra || talle.mal).toUpperCase()}`;
  else if (talle?.t) {
    posibles = posibles.filter(porTalle);
    // MTR a veces tiene «XXXL» y «3XL» como talles distintos: si coincide tal cual con uno, es ese
    const tal = (talle.palabra || '').replace(/\s/g, '');
    const exactos = posibles.filter(v => normalizarBusqueda(v.talle).replace(/[^a-z0-9]/g, '') === tal);
    if (exactos.length && exactos.length < posibles.length) posibles = exactos;
  }
  if (color?.mal) item.motivo ||= `${nombre} no viene en «${color.palabra}»`;
  else if (color?.colores) posibles = posibles.filter(porColor);
  if (color?.doble) item.motivo ||= `Dice dos colores («${color.palabra}»): elegí cuál`;
  if (!posibles.length) {
    item.motivo ||= `${nombre} no tiene ese talle y color juntos en MTR`;
    posibles = productos.flatMap(p => p.variantes);
  }
  if (posibles.length === 1 && !item.motivo) item.variante = posibles[0];
  else if (!item.motivo) {
    const distintos = campo => new Set(posibles.map(v => v[campo] || '')).size > 1;
    const productosDistintos = new Set(posibles.map(v => conteo.productoDeId.get(v.mtr_id))).size > 1;
    if (productosDistintos) item.motivo = 'Hay varios artículos parecidos: elegí cuál es';
    else if (distintos('talle') && distintos('color')) item.motivo = 'Falta el talle y el color';
    else if (distintos('talle')) item.motivo = 'Falta el talle';
    else if (distintos('color')) item.motivo = 'Falta el color';
    else item.motivo = 'Hay más de una tela: elegí cuál';
  }
  if (!item.variante) {
    item.candidatos = posibles.length <= WSP_MAX_OPCIONES ? posibles : [];
    if (!item.candidatos.length) item.motivo = 'Hay demasiados artículos posibles: corregí el mensaje con el código';
  }
  return item;
}

// «negro/azul 3»: no se sabe cuál de los dos; quedan los dos (los que existen) para elegir
const unirColoresWsp = (a, b) => {
  const colores = unicosEnOrden([...(a.colores || []), ...(b.colores || [])]);
  return { tipo: 'color', palabra: `${a.palabra}/${b.palabra}`, doble: true, mal: null, colores: colores.length ? colores : null };
};

const mismoAtributoWsp = (a, b) => JSON.stringify([a.t, a.mal, a.colores]) === JSON.stringify([b.t, b.mal, b.colores]);

// Nombre del sector como quedó escrito: «*Sector 3:*» → «Sector 3»; «Sector: Pasillo 1» → «Pasillo 1»
function nombreSectorWsp(texto, conocidos) {
  let s = texto.replace(/[*_~]/g, '').trim().replace(/^[^\p{L}\p{N}]+/u, '').replace(/^sector\s*:\s*(?=\S)/i, '');
  s = s.replace(/[^\p{L}\p{N}\s\-./#]/gu, ' ').replace(/\s+/g, ' ').trim().replace(/[\s:.\-–]+$/, '');
  return canonizar(capitalizar(s).slice(0, 40), conocidos);
}

/* Lee todo lo pegado. Devuelve los artículos para revisar (en el orden del mensaje) y los renglones
   que no son conteo (saludos, avisos de WhatsApp, totales). */
function leerMensajeWsp(texto, sectorBase) {
  const ix = indiceWsp();
  const sectoresConocidos = resumenPorSector().map(s => s.sector);
  const items = [];
  const ignorados = [];
  const vistos = new Map(); // texto del renglón → cuántas veces apareció (para recordar lo elegido a mano)
  let sector = sectorBase;
  let ctx = null;  // { productos, color, talle, usado, renglon, texto, sector } o { fallido: renglón }
  let autor = null;

  const agregar = (em, base, k) => items.push(itemWsp(em, { ...base, clave: `${base.clave}#${k}` }));
  // Un artículo nombrado que nunca recibió cantidad («1167 negro m» y nada más) se avisa
  const cerrarCtx = () => {
    if (ctx?.productos && !ctx.usado) {
      agregar({ productos: ctx.productos, color: ctx.color, talle: ctx.talle, n: null },
        { renglon: ctx.renglon, texto: ctx.texto, sector: ctx.sector, clave: ctx.clave }, 'h');
    }
  };

  texto.split(/\r?\n/).forEach((crudo, idx) => {
    const renglon = idx + 1;
    const { texto: linea, autor: quien } = quitarEncabezadoWsp(crudo);
    if (quien && quien !== autor) { // otro que manda: no sigue con el artículo del anterior
      cerrarCtx();
      ctx = null;
      autor = quien;
    }
    if (!linea) return;
    let tk = tokensWsp(linea);
    const palabras = tk.filter(t => t.tipo === 'pal').map(t => t.v);
    const ignorar = motivo => ignorados.push({ renglon, texto: linea, motivo });
    if (!tk.some(t => t.tipo !== 'sep')) return;
    if (palabras.some(w => WSP.sistema.has(w)) || /https?:|www\./i.test(linea)) return ignorar('Aviso de WhatsApp o enlace');
    if (/^\s*\d{1,2}[\/.-]\d{1,2}([\/.-]\d{2,4})?\s*$/.test(linea)) return ignorar('Fecha');
    if (palabras.some(w => WSP.resumen.has(w))) return ignorar('Total del mensaje');

    const veces = (vistos.get(linea) || 0) + 1;
    vistos.set(linea, veces);
    const base = { renglon, texto: linea, clave: `${veces}|${linea}` };

    // «Sector 3», «Pasillo 2:», «Sector: Estantería A», «Sector 3: 1167 negro m 3»
    if (tk[0]?.tipo === 'pal' && WSP.sector.has(tk[0].v)) {
      // Lo que sigue a los dos puntos es conteo (en «Sector: Pasillo 1», los primeros dos puntos son del nombre)
      const primeros = linea.indexOf(':');
      const corte = /^\W*sector\s*:/.test(normalizarBusqueda(linea)) ? linea.indexOf(':', primeros + 1) : primeros;
      const nombre = corte > 0 ? linea.slice(0, corte) : linea;
      const resto = corte > 0 ? linea.slice(corte + 1).trim() : '';
      const tkNombre = tokensWsp(nombre);
      const et = tkNombre.map(() => null);
      buscarCodigosWsp(tkNombre, et, ix);
      if (!et.some(e => e?.tipo === 'producto') && tkNombre.filter(t => t.tipo !== 'sep').length <= 5) {
        cerrarCtx();
        ctx = null;
        sector = nombreSectorWsp(nombre, sectoresConocidos);
        if (!sectoresConocidos.some(s => claveTexto(s) === claveTexto(sector))) sectoresConocidos.push(sector);
        if (!resto) return;
        tk = tokensWsp(resto);
      }
    }

    const { secuencia, sobran, codigoDesconocido, cambioArticulo } = analizarRenglonWsp(tk, ctx?.productos ? ctx : null, ix);
    if (cambioArticulo) ctx = { ...ctx, productos: cambioArticulo, alternativa: null };
    const hayProducto = secuencia.some(e => e.tipo === 'producto');
    const hayCant = secuencia.some(e => e.tipo === 'cant');
    const kit = secuencia.find(e => e.tipo === 'kit');
    const conBase = { ...base, sector };

    if (kit && !hayProducto) {
      cerrarCtx();
      ctx = null;
      items.push({ ...conBase, clave: `${base.clave}#k`, productos: [], cantidad: null, variante: null, candidatos: [],
        motivo: `«${kit.nombre}» es un kit: no se cuenta (se cuentan sus partes)` });
      return;
    }
    if (codigoDesconocido && !hayProducto) {
      cerrarCtx();
      ctx = { fallido: renglon };
      items.push({ ...conBase, clave: `${base.clave}#x`, productos: [], cantidad: null, variante: null, candidatos: [],
        motivo: `No hay ningún artículo con el código «${codigoDesconocido}»` +
          (/^\d+$/.test(codigoDesconocido) ? ` (ni «${tk.some(t => WSP.outlet.has(t.v)) ? 'OUTFIT' : 'FIT'}` +
            `${codigoDesconocido.replace(/^0+(?=\d)/, '').padStart(4, '0')}»)` : '') + ' en la planilla de MTR' });
      return;
    }
    // Sin artículo en el renglón y con palabras que parecen el nombre de otro («calsa zurik negra m 3»):
    // no se le asigna al artículo del renglón anterior
    const otroNombre = sobran.some(w => pareceNombreWsp(w, ix));
    if (!hayProducto && sobran.length && ((hayCant && (otroNombre || !ctx?.productos)) || (otroNombre && sobran.length <= 3))) {
      cerrarCtx();
      ctx = { fallido: renglon };
      items.push({ ...conBase, clave: `${base.clave}#x`, productos: [], cantidad: null, variante: null, candidatos: [],
        motivo: `No reconocí el artículo («${sobran.join(' ')}»)` });
      return;
    }
    if (!hayProducto && !secuencia.length) return ignorar(sobran.length ? 'No es un conteo' : 'Sin datos');
    if (!hayProducto && !ctx?.productos) {
      if (!hayCant) return ignorar('No dice de qué artículo es');
      items.push({ ...conBase, clave: `${base.clave}#x`, productos: [], cantidad: null, variante: null, candidatos: [],
        motivo: ctx?.fallido ? `No sé de qué artículo es: no reconocí el del renglón ${ctx.fallido}`
          : 'No dice de qué artículo es' });
      return;
    }

    emisionesWsp(secuencia, ctx?.productos ? ctx : null).forEach((tramo, t) => {
      if (tramo.kit) {
        items.push({ ...conBase, clave: `${base.clave}#k${t}`, productos: [], cantidad: null, variante: null, candidatos: [],
          motivo: `«${tramo.kit}» es un kit: no se cuenta (se cuentan sus partes)` });
        return;
      }
      if (!tramo.desdeCtx) { // artículo nuevo
        cerrarCtx();
        ctx = { productos: tramo.productos, alternativa: tramo.alternativa, color: null, talle: null, usado: false,
          renglon, texto: linea, sector, clave: `${base.clave}#${t}` };
      } else if (!tramo.hayCant) { // «Negro» solo: cambia el color de lo que sigue
        const cambiaColor = tramo.color && ctx.color && !mismoAtributoWsp(tramo.color, ctx.color);
        const cambiaTalle = tramo.talle && ctx.talle && !mismoAtributoWsp(tramo.talle, ctx.talle);
        if ((cambiaColor || cambiaTalle) && !ctx.usado) cerrarCtx();
        if (cambiaColor || cambiaTalle || !ctx.usado) ctx = { ...ctx, renglon, texto: linea, clave: `${base.clave}#${t}` };
        if (cambiaColor || cambiaTalle) ctx.usado = false;
      }
      tramo.salida.forEach((s, k) => agregar({ ...s, productos: tramo.productos }, conBase, `${t}.${k}`));
      if (tramo.salida.length) ctx.usado = true;
      ctx.color = tramo.color || (tramo.desdeCtx ? ctx.color : null);
      ctx.talle = tramo.hayCant ? null : (tramo.talle || ctx.talle);
    });
  });
  cerrarCtx();
  return { items, ignorados };
}

/* ---------- Cargar desde WhatsApp: revisión y carga ---------- */

const claveSectorArticulo = (sector, mtrId) => `${sector}\u0000${mtrId}`;
const modoCargaWsp = () => document.querySelector('input[name="cw-modo"]:checked')?.value || 'reemplazar';
const recortarWsp = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

function abrirCargaWsp() {
  if (!conteo.inventario) return;
  if (conteo.abierto && grillaModificada()) {
    showToast('Primero guardá o cancelá el artículo que tenés abierto', 'error');
    return;
  }
  const sector = $c('cw-sector');
  if (!sector.value.trim()) sector.value = conteo.sector;
  $c('cw-error').classList.add('hidden');
  openModal('conteoWspModal');
  leerCargaWsp();
  $c('cw-texto').focus();
}

function programarLecturaWsp() {
  clearTimeout(conteo.wsp.espera);
  conteo.wsp.espera = setTimeout(leerCargaWsp, 250);
}

// Vuelve a leer el mensaje y repone lo que se eligió o corrigió a mano en cada renglón
function leerCargaWsp() {
  clearTimeout(conteo.wsp.espera);
  const sector = canonizar($c('cw-sector').value, resumenPorSector().map(s => s.sector)).slice(0, 40);
  const { items, ignorados } = leerMensajeWsp($c('cw-texto').value, sector);
  items.forEach(item => {
    item.incluir = true;
    item.cantidadTexto = item.cantidad === null ? '' : String(item.cantidad);
    const ajuste = conteo.wsp.ajustes.get(item.clave);
    if (!ajuste) return;
    if (ajuste.mtrId !== undefined) item.variante = item.candidatos.find(v => v.mtr_id === ajuste.mtrId) || null;
    if (ajuste.cantidad !== undefined) item.cantidadTexto = ajuste.cantidad;
    if (ajuste.incluir !== undefined) item.incluir = ajuste.incluir;
  });
  conteo.wsp.items = items;
  conteo.wsp.ignorados = ignorados;
  renderCargaWsp();
}

function ajustarWsp(item, cambio) {
  conteo.wsp.ajustes.set(item.clave, { ...(conteo.wsp.ajustes.get(item.clave) || {}), ...cambio });
}

// Listo para cargar o qué le falta
function estadoItemWsp(item) {
  if (!item.variante) return { ok: false, problema: item.motivo || 'Elegí el artículo' };
  const t = item.cantidadTexto.trim();
  if (t === '') return { ok: false, problema: item.avisoCantidad || 'Falta la cantidad' };
  if (!/^\d+$/.test(t) || Number(t) > CONTEO_MAX_CANTIDAD) {
    return { ok: false, problema: `La cantidad va entera, de 0 a ${fmtNum(CONTEO_MAX_CANTIDAD)}` };
  }
  if (!item.sector) return { ok: false, problema: 'Falta el sector: escribilo arriba' };
  return { ok: true, problema: '' };
}

// Lo que se va a cargar: por sector y artículo, sumando los renglones repetidos
function totalesCargaWsp() {
  const listos = conteo.wsp.items.filter(it => it.incluir && estadoItemWsp(it).ok);
  const totales = new Map();
  listos.forEach(it => {
    const clave = claveSectorArticulo(it.sector, it.variante.mtr_id);
    const t = totales.get(clave) || { mtr_id: it.variante.mtr_id, sector: it.sector, cantidad: 0, renglones: [] };
    t.cantidad += Number(it.cantidadTexto);
    t.renglones.push(it.renglon);
    totales.set(clave, t);
  });
  return totales;
}

function renderCargaWsp() {
  const { items, ignorados } = conteo.wsp;
  $c('cw-revision').classList.toggle('hidden', !items.length && !ignorados.length);
  const variosSectores = new Set(items.map(it => it.sector)).size > 1;
  $c('cw-filas').innerHTML = items.map((item, i) => filaWsp(item, i, variosSectores)).join('');

  const det = $c('cw-ignorados');
  det.classList.toggle('hidden', !ignorados.length);
  $c('cw-ignorados-titulo').textContent = `${plural(ignorados.length, 'renglón no es', 'renglones no son')} conteo y no se ${ignorados.length === 1 ? 'usa' : 'usan'}`;
  $c('cw-ignorados-lista').innerHTML = ignorados.map(x =>
    `<li>Renglón ${x.renglon}: «${escaparHtml(recortarWsp(x.texto, 80))}» <span>(${escaparHtml(x.motivo)})</span></li>`).join('');
  actualizarRevisionWsp();
}

function filaWsp(item, i, variosSectores) {
  let opciones = '';
  if (item.candidatos.length) {
    const porProducto = new Map();
    item.candidatos.forEach(v => {
      const p = conteo.productoDeId.get(v.mtr_id);
      if (!porProducto.has(p)) porProducto.set(p, []);
      porProducto.get(p).push(v);
    });
    const opcion = v => `<option value="${escaparHtml(v.mtr_id)}"${item.variante?.mtr_id === v.mtr_id ? ' selected' : ''}>` +
      `${escaparHtml(textoVariante(v) || 'Único')}</option>`;
    const lista = porProducto.size > 1
      ? [...porProducto].map(([p, vs]) => `<optgroup label="${escaparHtml(p.producto + (p.codigo ? ` (${p.codigo})` : ''))}">` +
        `${vs.map(opcion).join('')}</optgroup>`).join('')
      : item.candidatos.map(opcion).join('');
    opciones = `<select class="cw-elegir" aria-label="Artículo del renglón ${item.renglon}">` +
      `<option value="">Elegí…</option>${lista}</select>`;
  }
  const editable = !!(item.variante || item.candidatos.length);
  return `
    <tr class="cw-fila" data-i="${i}">
      <td class="cell-title">
        <div class="cw-celda">
          <div class="cw-art"></div>
          ${opciones}
          <p class="cw-problema"></p>
          <small class="cw-antes"></small>
          <p class="cw-origen">Renglón ${item.renglon}: «${escaparHtml(recortarWsp(item.texto, 70))}»` +
          `${variosSectores ? ` · ${escaparHtml(item.sector || 'sin sector')}` : ''}</p>
        </div>
      </td>
      <td data-label="Cantidad">
        <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" class="cw-cant"
          value="${escaparHtml(item.cantidadTexto)}" aria-label="Cantidad del renglón ${item.renglon}"${editable ? '' : ' disabled'}>
      </td>
      <td data-label="Cargar">
        <input type="checkbox" class="cw-incluir" aria-label="Cargar el renglón ${item.renglon}">
      </td>
    </tr>`;
}

// Lo que cambia al elegir, corregir una cantidad o tildar: estado de cada fila, resumen y avisos
function actualizarRevisionWsp() {
  const { items } = conteo.wsp;
  const totales = totalesCargaWsp();
  const previos = new Map(conteo.conteos.map(c => [claveSectorArticulo(c.sector, c.mtr_id), c]));
  const sumar = modoCargaWsp() === 'sumar';

  $c('cw-filas').querySelectorAll('.cw-fila').forEach(tr => {
    const item = items[Number(tr.dataset.i)];
    const est = estadoItemWsp(item);
    const p = item.variante ? conteo.productoDeId.get(item.variante.mtr_id)
      : (item.productos.length === 1 ? item.productos[0] : null);
    const art = tr.querySelector('.cw-art');
    art.replaceChildren();
    const nombre = document.createElement('strong');
    nombre.textContent = p ? p.producto : (item.productos.length > 1 ? 'Varios artículos parecidos' : 'Sin artículo');
    art.append(nombre);
    if (p?.codigo) {
      const codigo = document.createElement('span');
      codigo.className = 'cw-codigo';
      codigo.textContent = p.codigo;
      art.append(' ', codigo);
    }
    if (item.variante && !item.candidatos.length) {
      const variante = document.createElement('span');
      variante.className = 'cw-variante';
      variante.textContent = textoVariante(item.variante) || 'Único';
      art.append(variante);
    }
    tr.classList.toggle('cw-fila-problema', !est.ok);
    const problema = tr.querySelector('.cw-problema');
    problema.textContent = est.problema;
    problema.hidden = est.ok;
    const check = tr.querySelector('.cw-incluir');
    check.disabled = !est.ok;
    check.checked = est.ok && item.incluir;

    // La cuenta de las cajas, mientras la cantidad siga siendo la calculada
    let nota = item.calculo && item.cantidadTexto === String(item.cantidad) ? `${item.calculo} = ${fmtNum(item.cantidad)} u.` : '';
    if (est.ok && item.incluir) {
      const clave = claveSectorArticulo(item.sector, item.variante.mtr_id);
      const total = totales.get(clave);
      const previo = previos.get(clave);
      const repetido = total.renglones.length > 1;
      if (repetido) nota += `${nota ? '. ' : ''}Está ${total.renglones.length} veces: se suman (${fmtNum(total.cantidad)})`;
      if (previo) {
        const queda = sumar ? previo.cantidad + total.cantidad : total.cantidad;
        nota += `${nota ? '. ' : ''}` + (queda === previo.cantidad ? `Ya tenía ${fmtNum(queda)}: no cambia`
          : `Había ${fmtNum(previo.cantidad)}: queda ${fmtNum(queda)}`);
      }
    }
    tr.querySelector('.cw-antes').textContent = nota;
  });

  const listos = [...totales.values()];
  const problemas = items.filter(it => !estadoItemWsp(it).ok).length;
  const unidades = listos.reduce((s, t) => s + t.cantidad, 0);
  const sectores = unicosEnOrden(listos.map(t => t.sector));
  const resumen = $c('cw-resumen');
  resumen.innerHTML = (listos.length
    ? `Para cargar: <strong>${plural(listos.length, 'artículo', 'artículos')} · ${plural(unidades, 'unidad', 'unidades')}</strong>` +
      ` ${sectores.length === 1 ? `en ${escaparHtml(sectores[0])}` : `en ${sectores.length} sectores`}`
    : 'Todavía no hay nada listo para cargar.') +
    (problemas ? ` · <span class="cw-resumen-problemas">${plural(problemas, 'renglón para revisar', 'renglones para revisar')}</span>` : '');

  const yaContados = listos.filter(t => previos.has(claveSectorArticulo(t.sector, t.mtr_id))).length;
  const repetidos = listos.filter(t => t.renglones.length > 1).length;
  const avisos = [];
  if (problemas) {
    avisos.push(`<strong>${plural(problemas, 'renglón necesita', 'renglones necesitan')} que lo mires</strong>` +
      'Elegí el artículo o completá la cantidad. Si un renglón no se entiende, corregilo en el mensaje. ' +
      'Lo que quede sin resolver no se carga.');
  }
  if (repetidos) {
    avisos.push(`<strong>${plural(repetidos, 'artículo aparece', 'artículos aparecen')} más de una vez</strong>` +
      'Se suman las cantidades de todos sus renglones.');
  }
  if (yaContados) {
    avisos.push(`<strong>${plural(yaContados, 'artículo ya estaba contado', 'artículos ya estaban contados')} en ese sector</strong>` +
      'Abajo elegís si lo del mensaje reemplaza lo que había o se suma.');
  }
  $c('cw-avisos').innerHTML = avisos.map(a => `<div class="cx-aviso">${a}</div>`).join('');
  $c('cw-modo').classList.toggle('hidden', !yaContados);

  const btn = $c('cw-cargar');
  btn.disabled = !listos.length;
  btn.textContent = listos.length ? `Cargar ${plural(listos.length, 'artículo', 'artículos')}` : 'Cargar';
}

async function guardarCargaWsp() {
  const inv = conteo.inventario;
  if (!inv) return;
  const { items } = conteo.wsp;
  if (!totalesCargaWsp().size) return;
  const sinResolver = items.filter(it => !estadoItemWsp(it).ok).length;
  if (sinResolver && !confirm(`${plural(sinResolver, 'renglón queda', 'renglones quedan')} sin resolver y no se ` +
    `${sinResolver === 1 ? 'carga' : 'cargan'}. ¿Cargar lo demás?`)) return;

  const btn = $c('cw-cargar');
  const error = $c('cw-error');
  btn.disabled = true;
  btn.textContent = 'Cargando…';
  error.classList.add('hidden');
  try {
    // Con lo último de la base: otro pudo cargar algo en estos sectores mientras tanto
    conteo.conteos = await getConteosInventario(inv.id);
    const previos = new Map(conteo.conteos.map(c => [claveSectorArticulo(c.sector, c.mtr_id), c]));
    const sumar = modoCargaWsp() === 'sumar';
    const totales = [...totalesCargaWsp().entries()];
    const filas = [];
    totales.forEach(([clave, t]) => {
      const previo = previos.get(clave);
      const cantidad = sumar && previo ? previo.cantidad + t.cantidad : t.cantidad;
      if (cantidad > CONTEO_MAX_CANTIDAD) throw new Error(`${conteo.porId.get(t.mtr_id)?.producto || t.mtr_id} pasaría de ${fmtNum(CONTEO_MAX_CANTIDAD)} unidades`);
      if (!previo || previo.cantidad !== cantidad) filas.push({ mtr_id: t.mtr_id, sector: t.sector, cantidad });
    });
    if (filas.length) {
      await guardarConteosVarios(inv.id, filas);
      conteo.conteos = await getConteosInventario(inv.id);
    }
    const sectores = unicosEnOrden(totales.map(([, t]) => t.sector));
    const unidades = totales.reduce((s, [, t]) => s + t.cantidad, 0);
    showToast(filas.length
      ? `Cargado: ${plural(totales.length, 'artículo', 'artículos')} (${fmtNum(unidades)} u.) en ` +
        (sectores.length === 1 ? sectores[0] : `${sectores.length} sectores`)
      : 'Sin cambios: ya estaba cargado así', filas.length ? 'success' : 'info');

    $c('cw-texto').value = '';
    conteo.wsp.ajustes.clear();
    conteo.wsp.items = [];
    conteo.wsp.ignorados = [];
    closeModal('conteoWspModal');
    // Queda a la vista el sector cargado (si fue uno solo)
    if (sectores.length === 1 && sectores[0] !== conteo.sector) aplicarSector(sectores[0]);
    renderResumenConteo();
    renderListaSector();
    if (conteo.abierto) armarGrillaConteo(conteo.abierto);
    refrescarHistorialConteo();
  } catch (err) {
    console.error('[Conteo] Error al cargar desde WhatsApp:', err);
    error.textContent = avisarSiInventarioTerminado(err)
      ? 'Ese inventario ya se terminó: no se cargó nada.' : 'No se pudo cargar: ' + err.message;
    error.classList.remove('hidden');
  } finally {
    btn.textContent = 'Cargar';
    if (conteo.wsp.items.length) actualizarRevisionWsp();
  }
}

function iniciarEventosWsp() {
  $c('conteo-btn-wsp').addEventListener('click', abrirCargaWsp);
  $c('cw-texto').addEventListener('input', programarLecturaWsp);
  $c('cw-sector').addEventListener('input', programarLecturaWsp);
  $c('cw-cancelar').addEventListener('click', () => closeModal('conteoWspModal'));
  $c('cw-cargar').addEventListener('click', guardarCargaWsp);
  $c('cw-modo').addEventListener('change', actualizarRevisionWsp);

  const filas = $c('cw-filas');
  const itemDe = el => conteo.wsp.items[Number(el.closest('.cw-fila')?.dataset.i)];
  filas.addEventListener('change', e => {
    const item = itemDe(e.target);
    if (!item) return;
    if (e.target.classList.contains('cw-elegir')) {
      item.variante = item.candidatos.find(v => v.mtr_id === e.target.value) || null;
      item.incluir = true;
      ajustarWsp(item, { mtrId: e.target.value, incluir: true });
    } else if (e.target.classList.contains('cw-incluir')) {
      item.incluir = e.target.checked;
      ajustarWsp(item, { incluir: item.incluir });
    } else return;
    actualizarRevisionWsp();
  });
  filas.addEventListener('input', e => {
    if (!e.target.classList.contains('cw-cant')) return;
    const item = itemDe(e.target);
    const limpio = e.target.value.replace(/\D/g, ''); // solo números
    if (limpio !== e.target.value) e.target.value = limpio;
    item.cantidadTexto = limpio;
    item.incluir = true;
    ajustarWsp(item, { cantidad: limpio, incluir: true });
    actualizarRevisionWsp();
  });
  filas.addEventListener('focusin', e => {
    if (e.target.classList?.contains('cw-cant')) e.target.select();
  });
}

/* ---------- Eventos (se conectan una sola vez) ---------- */

function iniciarEventosConteo() {
  if (conteo.eventos) return;
  conteo.eventos = true;

  $c('conteo-btn-planilla').addEventListener('click', () => openModal('conteoPlanillaModal'));
  $c('conteo-btn-excel').addEventListener('click', abrirExcelMTR);
  $c('conteo-btn-mtr').addEventListener('click', abrirSubidaMTR);
  $c('conteo-btn-terminar').addEventListener('click', terminarInventario);

  // Subir a MTR por la API
  $c('cm-aplicar').addEventListener('click', aplicarSubidaMTR);
  $c('cm-cancelar').addEventListener('click', () => closeModal('conteoMtrModal'));
  $c('cm-deposito').addEventListener('change', e => {
    localStorage.setItem('conteo_mtr_deposito', e.target.value);
    prepararSubidaMTR();
  });
  $c('cm-descontar').addEventListener('change', prepararSubidaMTR);
  $c('cm-confirmar-tiendas').addEventListener('change', actualizarBotonAplicarMTR);
  $c('cm-mensaje').addEventListener('click', e => {
    const accion = e.target.closest('[data-cm]')?.dataset.cm;
    if (accion === 'reintentar') prepararSubidaMTR();
    else if (accion === 'cerrar') closeModal('conteoMtrModal');
    else if (accion === 'excel') {
      closeModal('conteoMtrModal');
      abrirExcelMTR();
    }
  });
  $c('conteo-btn-refrescar').addEventListener('click', () => cargarConteo({ catalogo: false }));
  $c('conteo-btn-sector').addEventListener('click', abrirCambioSector);
  $c('cs-form').addEventListener('submit', guardarCambioSector);
  $c('cs-nombre').addEventListener('input', () => {
    $c('cs-error').classList.add('hidden');
    actualizarAvisoSector();
  });
  $c('cs-cancelar').addEventListener('click', () => closeModal('conteoSectorModal'));

  const vacio = $c('conteo-vacio');
  vacio.addEventListener('click', e => {
    if (e.target.closest('[data-accion="planilla"]')) openModal('conteoPlanillaModal');
  });
  vacio.addEventListener('submit', e => {
    e.preventDefault();
    empezarInventario(e.target);
  });

  $c('conteo-sectores').addEventListener('click', e => {
    const chip = e.target.closest('.conteo-chip');
    if (chip) aplicarSector(chip.dataset.sector);
  });

  const sector = $c('conteo-sector');
  sector.addEventListener('input', () => {
    sector.removeAttribute('aria-invalid');
    actualizarBuscadorConteo();
  });
  sector.addEventListener('change', () => aplicarSector(sector.value));
  sector.addEventListener('keydown', e => {
    if (!esEnter(e)) return;
    e.preventDefault();
    if (sector.value.trim() && aplicarSector(sector.value)) $c('conteo-buscar').focus();
  });

  conectarBuscadorProductos($c('conteo-buscar'), $c('conteo-resultados'), {
    render: renderResultadosConteo,
    resultados: () => conteo.resultados,
    abrir: clave => abrirProductoConteo(clave)
  });

  // Historial de conteos
  conectarBuscadorProductos($c('ch-buscar'), $c('ch-resultados'), {
    render: renderResultadosHistorial,
    resultados: () => conteo.hist.resultados,
    abrir: clave => abrirHistorialProducto(clave)
  });
  $c('ch-detalle').addEventListener('click', e => {
    if (e.target.closest('[data-ch="cerrar"]')) cerrarHistorialProducto();
  });

  const form = $c('conteo-producto');
  form.addEventListener('submit', e => {
    e.preventDefault();
    guardarConteoProducto();
  });
  form.addEventListener('input', e => {
    const input = e.target.closest('.cg-input');
    if (!input) return;
    const limpio = input.value.replace(/\D/g, ''); // solo números
    if (limpio !== input.value) input.value = limpio;
    input.removeAttribute('aria-invalid');
    input.classList.toggle('cg-lleno', input.value !== '');
    actualizarTotalGrilla();
  });
  form.addEventListener('keydown', e => {
    const input = e.target.closest('.cg-input');
    if (!input || !esEnter(e)) return;
    e.preventDefault();
    const inputs = [...form.querySelectorAll('.cg-input')];
    const siguiente = inputs[inputs.indexOf(input) + 1];
    if (siguiente) siguiente.focus();
    else form.requestSubmit();
  });
  // Al entrar a un casillero se selecciona lo que tiene: lo que se escribe lo reemplaza
  form.addEventListener('focusin', e => {
    if (e.target.classList?.contains('cg-input')) e.target.select();
  });
  $c('cp-cerrar').addEventListener('click', () => cerrarProductoConteo());
  $c('cp-cancelar').addEventListener('click', () => cerrarProductoConteo());

  $c('conteo-lista').addEventListener('click', e => {
    const btn = e.target.closest('[data-clave]');
    if (btn) abrirProductoConteo(btn.dataset.clave);
  });

  iniciarEventosWsp(); // «Cargar desde WhatsApp»

  prepararZonaPlanilla('conteo-planilla-zona', 'conteo-planilla-input', cargarPlanillaCatalogo);
  prepararZonaPlanilla('conteo-excel-zona', 'conteo-excel-input', prepararExcelMTR);
  $c('cx-otra').addEventListener('click', () => {
    conteo.envio = null;
    $c('cx-resultado').classList.add('hidden');
    $c('cx-paso-planilla').classList.remove('hidden');
  });
  $c('cx-descargar').addEventListener('click', descargarExcelMTR);
  $c('cx-marcar').addEventListener('click', marcarSubidoMTR);

  // Avisar antes de cerrar la página con cantidades sin guardar
  window.addEventListener('beforeunload', e => {
    if (conteo.abierto && grillaModificada()) e.preventDefault();
  });
}

async function initDashboard() {
  initHistorial();
  
  const dateInput = document.getElementById('dashboard-date');
  if (dateInput) {
    if (!dateInput.value) {
      dateInput.value = diaLocal(new Date()); // hoy en hora local (toISOString da el día UTC)
    }
    
    dateInput.addEventListener('change', async (e) => {
      console.log('Fecha seleccionada:', e.target.value);
      const res = await ApiClient.getDashboard(e.target.value);
      console.log('Respuesta Dashboard:', res);
      if (res.success) updateDashboardUI(res.data);
    });
    
    // Carga inicial
    const res = await ApiClient.getDashboard(dateInput.value);
    console.log('Carga inicial Dashboard:', res);
    if (res.success) updateDashboardUI(res.data);
  }

  // En segundo plano: guarda el conteo de los últimos días que falten en el historial
  completarHistorialReciente();
  
  // Polling del dashboard: cada 15 segundos si la ventana está activa, 60 si está en segundo plano
  let pollingInterval = setInterval(refreshDashboard, 15000);
  
  async function refreshDashboard() {
    if (document.visibilityState === 'visible') {
      const activeDate = document.getElementById('dashboard-date')?.value;
      const r = await ApiClient.getDashboard(activeDate);
      if(r.success) updateDashboardUI(r.data);
    }
  }

  window.addEventListener('visibilitychange', () => {
    clearInterval(pollingInterval);
    if (document.visibilityState === 'visible') {
      refreshDashboard();
      pollingInterval = setInterval(refreshDashboard, 15000);
    } else {
      pollingInterval = setInterval(refreshDashboard, 60000);
    }
  });

  // Auto-Sincronización con Google Drive
  setInterval(async () => {
    if (currentProfile?.permiso_carga_trabajo && document.visibilityState === 'visible') {
      await syncDrive(true);
    }
  }, 45000); // Cada 45 segundos si está activo
}

// INICIAR TODO
(function() {
  window.addEventListener('DOMContentLoaded', () => {
    initEventListeners();
    checkAuth();
  });
})();

