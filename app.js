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
  try {
    const movs = await getValoresUsadosStock();
    tiposUsadosStock = unirSinRepetir(movs.map(m => m.tipo));
    depositosUsadosStock = unirSinRepetir(movs.flatMap(m => [m.deposito_origen, m.deposito_destino]));
  } catch (err) {
    console.warn('Sin sugerencias de tipos y depósitos usados:', err.message);
  }
  renderSugerenciasStock();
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

  articleRows.forEach((row, i) => {
    const skuInput = row.querySelector('.sm-sku');
    const cantidadInput = row.querySelector('.sm-cantidad');
    const varRows = row.querySelectorAll('.variation-row');

    // Un artículo extra que quedó totalmente vacío se ignora (no hace falta quitarlo)
    const vacio = !skuInput.value.trim() && !cantidadInput.value &&
      [...varRows].every(vr => !vr.querySelector('.var-name').value.trim() && !vr.querySelector('.var-value').value.trim());
    if (vacio && i > 0) return;

    errores.push(...validarArticuloStock(skuInput, cantidadInput, varRows));
    movimientos.push({
      sku: skuInput.value,
      tipo: tipoSel.value,
      cantidad: cantidadInput.value,
      ...depositos,
      variaciones: leerVariaciones(varRows)
    });
  });

  if (errores.length) return mostrarErroresForm(form, errores);
  limpiarErroresForm(form);

  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    showToast(`Registrando ${movimientos.length} movimiento(s)...`, 'info');

    // Procesar todos los movimientos
    for (const mov of movimientos) {
      await insertStockMovimiento(mov);
    }

    showToast(`✅ ${movimientos.length} movimiento(s) registrado(s) correctamente`);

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
  if (viewId === 'view-stock') {
    renderRecentMovements();
    cargarMetricasStock();
    cargarSugerenciasStock();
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

  const autor = autorDeMovimiento(m);
  const fecha = new Date(m.fecha).toLocaleString('es-ES', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  document.getElementById('stockEditSub').textContent =
    `Cargado por ${autor ? autor.corto : 'un usuario desconocido'} el ${fecha}. El autor y la fecha no cambian.`;

  openModal('stockEditModal');
  document.getElementById('se-tipo').focus();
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

  const errores = [
    ...validarCabeceraStock(tipoSel, origenSel, destinoSel),
    ...validarArticuloStock(skuInput, cantidadInput, varRows)
  ];
  toggleStockEditFields(); // por si se mandó con Enter sin salir del tipo
  if (errores.length) return mostrarErroresForm(form, errores);
  limpiarErroresForm(form);

  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    const ok = await updateStockMovimiento(document.getElementById('se-id').value, {
      sku: skuInput.value,
      tipo: tipoSel.value,
      cantidad: cantidadInput.value,
      ...depositosAGuardar(tipoSel.value, origenSel.value, destinoSel.value),
      variaciones: leerVariaciones(varRows)
    });
    if (!ok) {
      showToast('No se pudo guardar: solo un administrador puede modificar movimientos de otros usuarios', 'error');
      return;
    }
    showToast('Movimiento actualizado');
    closeModal('stockEditModal');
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

      const botonEliminar = puedeEliminarMovimiento(m) ? `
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
          <td data-label="Depósitos" style="font-size: 12px; color: var(--text-secondary);">${depos}</td>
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

