# CLAUDE.md — Control de Depósito

> Contexto del proyecto para Claude Code y para quien retome el desarrollo.
> Leé esto antes de tocar código.

## Qué es

**Control de Depósito** (Fibra Fitness) es un **panel logístico web** para un depósito de
e-commerce. Muestra, por fecha, cuántos envíos salieron por cada canal, errores informados,
movimientos internos y un buscador de stock. También genera un Excel con el listado de envíos
de Andreani del día.

El dato central —la cantidad de envíos— **no se carga a mano**: se **cuenta en vivo desde
Google Drive**, leyendo las carpetas de etiquetas que el equipo sube durante la jornada. Cada
conteo queda guardado por fecha, y el gráfico "Pedidos por día" muestra ese historial.

## Stack

- **Frontend:** HTML + CSS + **JavaScript vanilla** (sin framework, sin bundler).
  - No hay `package.json` ni build en la raíz: el sitio se sirve como **estático**.
  - Archivos: `index.html`, `app.js` (lógica/UI), `supabase.js` (cliente backend), `style.css`.
  - Librerías por CDN desde `index.html` (Chart.js para los gráficos, SheetJS/XLSX para los Excel,
    JSZip para completar la planilla de MTR sin perder su formato).
- **Backend:** [Supabase](https://supabase.com) — proyecto `veexubtrpaplivoyuuli`.
  - Auth (email + contraseña), base Postgres vía PostgREST, y 3 **Edge Functions** (Deno).
- **Fuente de los envíos:** Google Drive (API), carpeta `Etiquetas Fibra Fitness`.

## Cómo correrlo en local

El sitio es estático; cualquier server estático sirve. La config del proyecto usa `serve`:

```bash
npx -y serve -l 5599 .
```

Luego abrí http://localhost:5599. (Está definido en `.claude/launch.json` como el target `static`.)

No hace falta instalar nada más para el frontend. El backend (Supabase) ya corre en la nube.

## Estructura

```
Control-deposito/
├─ index.html              # Markup del dashboard + login + modales + <script> CDN
├─ app.js                  # Estado en memoria, UI, gráficos, permisos, flujos
├─ supabase.js             # Cliente: auth + llamadas REST a Supabase + Edge Functions
├─ style.css               # Estilos (ver design-system/ para los tokens)
├─ design-system/
│  └─ control-deposito/MASTER.md   # Paleta, tipografías, specs de componentes
├─ supabase/functions/
│  ├─ conteo-envios-drive/  # Cuenta envíos del día desde Drive  (index.ts + DEPLOY.md)
│  ├─ andreani-listado/     # Genera el Excel de Andreani del día (index.ts + DEPLOY.md)
│  └─ mtr-stock/            # Puente con la API de MTR: conteo e interdepósitos (index.ts + DEPLOY.md)
├─ inspect_db.js / inspect_drive.js   # Scripts sueltos de inspección (dev, no parte de la app)
└─ .claude/launch.json     # Target "static" para levantar el sitio
```

Archivos **ignorados** por git (datos de clientes, no subir): `ANDREANI*.xlsx`,
`andreani_seguimientos.*`, `*.csv`, `node_modules/`.

## Backend Supabase

Proyecto: `veexubtrpaplivoyuuli` · URL `https://veexubtrpaplivoyuuli.supabase.co`.
Todo el acceso va por `sbFetch()` en `supabase.js` (REST de PostgREST) con la `anon key` o,
si hay sesión, el `access_token` del usuario.

### Tablas (PostgREST)

| Tabla | Para qué |
|-------|----------|
| `profiles` | Usuario + flags de permiso (ver abajo). Se crea 1 por cuenta de Auth. |
| `jornadas` | Una fila por fecha. Guarda errores/movimientos de ese día. |
| `movimientos_detalle` | Movimientos internos del día (interdepósito, retiros, etc.). |
| `envios_diarios` | Pedidos por canal de cada fecha (gráfico "Pedidos por día"). Solo la escribe `conteo-envios-drive`. |
| `historial_envios` / `historial_errores` | Puntos horarios de la carga de jornada (ya no se muestran). |
| `stock_movimientos` | Historial de stock por SKU (buscador de stock). Columnas `mtr_*`: cómo le fue a un interdepósito al pasar a MTR. |
| `stock_depositos_mtr` | Qué depósito de MTR es cada depósito de la web (Gaona 3735 = 21, Concordia 926 = 6). |
| `drive_archivos_procesados` | Registro de archivos de Drive ya procesados. |
| `inventarios` | Inventarios por sector (vista Conteo). Uno solo abierto a la vez; lo termina el admin. |
| `inventario_articulos` | Catálogo de MTR copiado de su planilla (clave: ID de MTR, V…/P…). |
| `inventario_conteos` | Lo contado: artículo + sector + cantidad, con estado de subida a MTR. |
| `inventario_ajustes_mtr` | Cada ajuste que la web mandó a MTR por la API (lo escribe `mtr-stock`). |
| `inventario_conteos_historial` | Cada carga, corrección, borrado o cambio de sector de un conteo (lo escribe un trigger). |

> Los **envíos** del día NO salen de una tabla: se cuentan en vivo desde Drive (Edge Function), que
> además guarda cada conteo en `envios_diarios` para el historial. Lo que sí vive en `jornadas`
> son los **errores** y los **movimientos internos**.

**Cambios de base (SQL):** van en `supabase/migrations/*.sql` y se corren **a mano** en
Supabase → SQL Editor (no hay CLI ni deploy automático). En `stock_movimientos`, la base completa
`creado_por` / `creado_por_email` con un trigger, y RLS deja borrar o modificar un movimiento solo a
quien lo cargó o a un admin (`es_admin()`). En la UI, "Última Actividad de Stock" muestra **Editar**
solo al admin (puede corregir el movimiento de cualquier usuario; el autor y la fecha no cambian). El nombre que se muestra es `profiles.nombre_usuario` (lo edita
el admin en Administración); los demás usuarios lo leen por la función `nombres_usuarios()`.
En `profiles`, solo un admin puede crear/modificar/borrar (políticas restrictivas); `manage-users`
escribe con la service role key y `handle_new_user` corre como postgres, así que no les afecta.
Al borrar una cuenta se conserva el historial: `audit_logs.user_id` no tiene FK (guarda el id) y
`stock_movimientos.creado_por` es `ON DELETE SET NULL` (queda `creado_por_email`).

### Edge Functions (Deno)

| Función | Qué hace |
|---------|----------|
| `conteo-envios-drive` | Cuenta los envíos de una fecha leyendo las carpetas de Drive y guarda el conteo en `envios_diarios`. Alimenta el dashboard. |
| `andreani-listado` | Lee los PDF de `Andreani/DD-MM`, parsea destinatario + tracking y arma el Excel. Solo atiende a admin o `permiso_carga_trabajo`. |
| `manage-users` | Alta/baja/edición de usuarios (usada por el panel de admin). |
| `mtr-stock` | Puente con la API pública de MTR: catálogo, movimientos y ajustes de stock («Subir a MTR» del conteo) y transferencias entre depósitos (los interdepósitos). Guarda el token de MTR como secreto (`MTR_API_TOKEN`). |

**Deploy:** las Edge Functions se despliegan **a mano, una sola vez**, desde el panel web de
Supabase (Dashboard → Edge Functions → pegar el `index.ts`). No hay deploy automático desde
el repo. Cada carpeta tiene su `DEPLOY.md` con el paso a paso (y la alternativa por CLI).

## Lógica de conteo desde Drive

Dentro de `Etiquetas Fibra Fitness`, por cada categoría hay una carpeta por fecha `DD-MM`:

| Categoría | Carpeta en Drive |
|-----------|------------------|
| Flex / Turbo / Manuales | `Logisitica Caminos/<Flex\|Turbo\|Manuales>` |
| Colecta / Transporte / Local / Andreani | carpeta homónima |

Regla de conteo (en `conteo-envios-drive/index.ts`):
- Carpeta con **fotos** → cuenta la **cantidad de archivos** (1 archivo = 1 pedido).
- Carpeta **solo con PDFs** → suma las **páginas** de los PDF (1 PDF de 4 hojas = 4 pedidos).
- **Excepción Manuales** (modo `"porArchivo"`): cada archivo = 1 pedido, sin contar páginas.

Las carpetas no tienen año: solo cuenta la creada cerca de la fecha pedida (±90 días según
`createdTime`), así el `10-04` de 2027 no suma el de 2026. Los nombres sin cero (`2-11`) cuentan
como `02-11`.

Los **IDs de carpeta de Drive están hardcodeados** (constante `FOLDERS` en el `index.ts`).
Si se mueven/recrean carpetas en Drive, hay que actualizar esos IDs.

## Permisos / roles

El `profile` del usuario define qué puede hacer. `applyPermissions()` en `app.js` muestra/oculta
secciones según estos flags:

- `is_admin` — todo, incluido el panel de usuarios.
- `permiso_carga_trabajo` — sincronizar Drive, cargar jornada, generar Excel Andreani.
- `permiso_carga_manual` — carga manual de datos.
- `permiso_reinicio_metricas` — resetear contadores.
- `permiso_stock` — buscador / movimientos de stock y conteo de inventario.

## Design system

Definido en `design-system/control-deposito/MASTER.md`. Resumen:
- **Paleta:** gris industrial `#64748B` + naranja seguridad `#F97316` (CTA), fondo `#F8FAFC`, texto `#334155`.
- **Tipografías:** Fira Code (títulos) + Fira Sans (cuerpo), por Google Fonts.
- Anti-patrones a respetar: no usar emojis como íconos, `cursor:pointer` en todo lo clickeable,
  transiciones de 150–300ms, contraste mínimo 4.5:1, foco visible.

## ⚠️ Secretos (leer antes de reutilizar este proyecto)

La **clave de la cuenta de servicio de Google** (`robot-deposito`) vive como secreto de Supabase
(`GOOGLE_SERVICE_ACCOUNT`, el JSON completo); la leen `conteo-envios-drive` y `andreani-listado`.
Hasta el 22/12/2026 estuvo embebida en el código, con el repo público: esa clave (ID `a1dbba3b…`) sigue en
el historial de git y **hay que borrarla en Google Cloud** una vez que las dos funciones anden con la
nueva. `.vercelignore` evita que la web publique `supabase/`, los `inspect_*.js` y este archivo.

Si vas a usar este proyecto como base:
1. Creá tu propia cuenta de servicio de Google y cargá su clave como secreto, nunca en el código.
2. Usá **tu propio** proyecto Supabase y tu propia carpeta de Drive (reemplazá el `project-ref`,
   la URL, la `anon key` y los IDs de `FOLDERS`).

La `anon key` de Supabase sí es pública por diseño (la protege Row Level Security), pero conviene
usar la de tu propio proyecto.

El **token de la API de MTR** se hizo bien desde el principio: vive solo como secreto de Supabase
(`MTR_API_TOKEN`), lo lee `mtr-stock` con `Deno.env.get` y nunca llega al navegador ni al repo.

## Convenciones

- Código y comentarios en **español**; mantené ese estilo.
- JS **vanilla**, sin introducir frameworks ni build salvo que haga falta de verdad.
- Funciones nuevas de UI van en `app.js`; las de acceso a datos, en `supabase.js`.
- Mensajes de commit cortos en español (`feat:`, `fix:`, `chore:`), como el historial actual.

## Estado / pendientes conocidos

- El modal **"Registro Manual"** de envíos quedó **desconectado del display** cuando se pasó al
  conteo en vivo desde Drive. Si se retoma la carga manual, hay que reconectarlo.
- **Formato de stock:** tipo, depósitos y SKU son **texto libre** (desde el 26/11/2026, porque entraron
  códigos nuevos). Son `<input list>` con sugerencias (`<datalist>`): los conocidos (`TIPOS_STOCK`,
  `DEPOSITOS_STOCK` en `app.js`) más los ya usados en movimientos (`cargarSugerenciasStock()`).
  Lo escrito se canoniza (`canonizarTipo` / `canonizarDeposito`): "interdepósito" → `Interdeposito`,
  "gaona 3735" → `Gaona 3735`. El SKU se guarda en mayúsculas y sin espacios (`normalizarSku`) y el
  buscador lo busca exacto (`eq`). El formulario exige tipo y SKU; los depósitos solo para los tipos
  conocidos (Ingreso → destino, Retiro → origen, Interdepósito → los dos y distintos). Un **tipo nuevo**
  muestra los dos depósitos como opcionales y en el stock el origen resta y el destino suma
  (`calcularStockPorDeposito()`); el buscador muestra una tarjeta por cada depósito con movimientos.
  En la base, `20261116_stock_movimientos_validaciones.sql` (aplicada el 16/11) dejó CHECK `NOT VALID`
  de formato; `20261126_stock_texto_libre.sql` (aplicada el 26/11/2026) los afloja: SKU no vacío, en
  mayúsculas y sin espacios; tipo no vacío. Quedaron 3 interdepósitos del 16/11 sin origen ni destino
  (anteriores a la validación): no suman al stock hasta que el admin los corrija con Editar.
- **Métricas de interdepósito** (vista Stock, sección 3): se calculan en el navegador
  (`cargarMetricasStock()` en `app.js`) con los interdepósitos de los últimos 30 días, agrupados
  por SKU + ruta (origen → destino). "Rutinario" = llevado en 3 días distintos o más; "habitual" =
  mediana de lo llevado por día. Al cargar un interdepósito, si el SKU es rutinario en esa ruta y la
  cantidad (sumando filas del mismo SKU) es menor a la habitual, aparece un aviso debajo del artículo
  (no bloquea el registro). Umbrales en `METRICAS_DIAS` / `RUTINA_MIN_DIAS` (los textos de
  `index.html` repiten esos números). Los interdepósitos sin origen o destino no cuentan.
- **Interdepósitos → MTR** (migración `20261219_interdeposito_transferencias_mtr.sql`, acción
  `transferir` de `mtr-stock`, sección «Interdepósitos → transferencias de MTR» de `app.js`). Un
  interdepósito entre dos depósitos de `stock_depositos_mtr` pasa solo a MTR al registrarlo, como una
  transferencia ya recibida (TR-AAAA-NNNN; todo el formulario en una). Cada artículo tiene que ser uno
  del catálogo de MTR (`inventario_articulos`): se busca por el código y, si tiene talles o colores, se
  elige cuál (obligatorio; lo exige el trigger `stock_mov_mtr`). Si MTR rechaza un renglón (sin stock
  en el origen…), el movimiento queda guardado y «No pasó a MTR», con el motivo y «Reintentar». Lo que
  ya pasó no se borra ni se cambia en lo que mueve stock: se corrige con otro interdepósito al revés.
  Cada envío lleva una referencia anotada antes de mandar: si la respuesta se pierde, al reintentar
  se le pregunta a MTR por ella y no se mueve dos veces. Los interdepósitos de antes no se mandan.
  «Subir a MTR» del conteo **no** descarta las transferencias del token propio (sí sus ajustes).
  Detalle en `supabase/functions/mtr-stock/DEPLOY.md`.
  **Instalado el 19/12/2026** (web publicada, función `mtr-stock` de 477fa02 y migración corrida).
  Probado: las reglas de la base con un usuario de stock y rollback; el token lee transferencias y
  MTR acepta la simulación (`dry_run`) de Gaona (21) → Depósito principal (6), así que el token
  tiene `stock_transferencias:write` y la opción de MTR está prendida; la web publicada busca bien
  en el catálogo real. Primera transferencia real: TR-2026-0026 (19/12).
  **Interdepósitos de antes, a mano (21/12/2026):** los del 18/12 (Gaona → Concordia) se mandaron
  como TR-2026-0030 (8 de 9, 1.224 u.). Para eso, en el SQL Editor, dentro de un `do $$` se apagó
  solo el trigger `stock_mov_mtr` (la auditoría siguió), se les puso `mtr_id` y `mtr_estado =
  'pendiente'`, se volvió a prender el trigger y se mandaron con `pasarInterdepositosAMTR(ids)`
  desde la web publicada. Ojo: el inventario de Gaona se cargó esa misma tarde, después de sacarlos,
  así que Gaona quedó en MTR 1.224 u. por debajo de lo contado (el usuario eligió transferir igual).
  El FIT0293 (40) no se mandó: en Gaona había 20.
- `stock_movimientos` conserva la política vieja "Permitir todo a autenticados": en la base, cualquier
  usuario logueado puede **cargar** movimientos aunque no tenga `permiso_stock` (la UI lo oculta).
  Borrar/editar sí está restringido (dueño o admin).
- **Pedidos por día** (dashboard, debajo de los canales; reemplazó "Comparativa del Día" y
  "Control de Calidad", y los errores informados pasaron al lado del total del día): barras
  apiladas por canal desde `envios_diarios`, agrupadas por día (un mes), mes (un año) o año, con
  la función `envios_resumen()` (migración `20261201_envios_diarios.sql`, aplicada el 01/12/2026).
  Lógica en `app.js` (`initHistorial`, `cargarHistorial`). Un día sin fila = nunca se contó (sin
  barra, no es 0). El conteo de cada fecha se guarda cuando alguien la mira en el dashboard; al
  abrirse, el dashboard vuelve a contar los últimos 10 días que falten o que se contaron antes de
  que termine el día (`completarHistorialReciente`). El historial se cargó desde el 09/04/2026
  (inicio de las carpetas en Drive) llamando a la función fecha por fecha. Los colores de canal son
  una paleta validada para daltonismo en ese orden (`CANALES`): si se reordena, revalidar.
- **Conteo de inventario** (vista "Conteo", menú lateral; migración `20261215_inventario_conteo.sql`,
  aplicada el 15/12/2026). Sirve para recorrer el depósito por sector y actualizar el stock de MTR
  con su planilla «Actualizar stock con Excel» (MTR → Inventario). Lógica en `app.js` (sección
  CONTEO DE INVENTARIO), datos en `supabase.js`.
  - **Catálogo:** se sube la planilla de MTR (hoja «Stock»: ID, Código del producto, SKU, Producto,
    Talle, Color, Tela, Stock actual, Stock nuevo) y queda en `inventario_articulos`. La clave es el
    **ID** de MTR: el SKU está vacío en la mitad de las filas. Las columnas se buscan por nombre. Las
    filas grises (kits, "No lleva stock") no se cuentan.
  - **Contar:** sector (texto libre) + buscador (código, nombre, SKU o ID) → grilla color × talle (en
    el orden de MTR). Vacío = no contado, 0 = no hay. Cargar el mismo artículo en el mismo sector
    **reemplaza**; el total de un artículo es la **suma de sus sectores**. Conteo a ciegas: la grilla
    no muestra el stock de MTR.
  - **Excel para MTR:** con una planilla **recién bajada** de MTR, la web pone en «Stock nuevo» el
    total de cada artículo pendiente, más lo que se movió en MTR después de contarlo (igual que «Subir a
    MTR»: `movidosParaExcelMTR`, desde el 22/12/2026), y deja el resto igual. Si no puede leer los
    movimientos, el Excel lleva lo contado tal cual y la revisión lo avisa. Toca solo esas celdas del XML con JSZip
    (`completarPlanillaMTR`): conserva colores, protección y la hoja de instrucciones. Antes de
    ofrecer la descarga relee el archivo generado y lo compara con lo esperado. Después, «Ya lo
    apliqué en MTR» marca esos conteos como subidos (`inventario_marcar_subidos`).
  - **Pendiente / subido** (lo hace la base con triggers): `subido_en` null = falta subir;
    `subido_cantidad` = lo último que se subió. Cambiar una cantidad la deja pendiente. Borrar un
    conteo que alguna vez se subió deja pendientes los otros sectores del artículo (MTR tiene un total
    que lo incluía). Un artículo ya subido **no se vuelve a mandar** si no cambió: re-mandarlo pisaría
    las ventas que hubo en el medio.
  - **Límite conocido:** si un artículo está en dos sectores y se vende entre un conteo y otro, el
    total puede quedar corrido por esas unidades; la revisión del Excel marca esos artículos.
  - **Subir a MTR por la API** (botón «Subir a MTR», solo admin; sección «Subir a MTR por la API» de
    `app.js`, Edge Function `mtr-stock`, migración `20261215b_inventario_ajustes_mtr.sql`). Reemplaza
    al Excel cuando está instalada; el Excel queda de respaldo y es lo que ven los que no son admin.
    El ID de la planilla se traduce al de la API (`V1485` → `variante_id` 1485, `P880` →
    `producto_id` 880) y se confirma con el código del artículo y con el talle y color del nombre de
    la variante en MTR («M · Negro»; `buscarEnMtr`). Se mide sobre todo el catálogo
    (`coincidenciaCatalogoMTR`): si coincide menos del 80 %, frena sin tocar MTR. **Queda** = contado + lo que se
    movió en MTR después del último conteo del artículo (ventas y entregas restan; sin los ajustes
    propios, que se excluyen por `movimiento_id` y por token). MTR prueba el ajuste (`dry_run`) y se
    muestra la revisión; al aplicar se manda la **diferencia** contra lo que MTR tenía en la prueba.
    Esto resuelve las ventas entre el conteo y la subida.
    **Si MTR no contesta al grabar** (corregido el 22/12/2026): el 17/12, tres cortes seguidos bajaron el
    FIT0117 violeta de a 22 tres veces, porque el ajuste cortado no tenía `movimiento_id` y al revisar de
    nuevo se tomaba por una venta. MTR graba cerca de un renglón por segundo y los
    lotes de 50 pasaban los 30 s de espera: ese día no contestó ninguno. Ahora se manda de a 20
    (`MTR_TANDA`), cada renglón se anota `enviando` antes de mandarlo, la función
    repite el pedido con la misma clave, y `separarMovimientosMTR` (`app.js`) busca los que quedaron sin
    respuesta por artículo, cantidad y hora. Si no aparecen, no se pueden volver a mandar por 10 minutos.
    **Instalado el 22/12/2026** (web publicada y `mtr-stock` desplegada, mismo SHA-256 que d321587); falta
    verlo en una subida real. Ver
    `supabase/functions/mtr-stock/DEPLOY.md`. API: https://app.mtrpymes.com.ar/docs/api.
    **Instalado el 15/12/2026:** token en Supabase (`MTR_API_TOKEN`), migración corrida y función
    desplegada (mismo SHA-256 que el repo).
    **Prueba real (16/12/2026, admin, solo lectura):** depósitos OK («Depósito principal» = id 6,
    el default); de los 3.265 artículos de la planilla coinciden 3.156 en ID, código, talle y color.
    Los 109 restantes son 37 artículos dados de baja en MTR: la API los excluye salvo
    `incluir_inactivos`, que la función ahora pide (verificado: con eso coinciden los 3.265). Movimientos OK (fechas UTC, del más nuevo al más
    viejo; los que no traen variante son de artículos sin talles, salvo ajustes manuales cargados al
    artículo entero, que la revisión avisa). MTR no trae códigos de barras de las variantes.
    **Token con `stock:write` desde el 17/12/2026.** Probado ese día en la web publicada (admin, sin
    aplicar): con 299 artículos contados, la revisión llega hasta la prueba de MTR (coinciden 3.262 de
    3.265 artículos de la planilla). Ese día, 11 artículos que pasaban el tope de 1.000 unidades por
    renglón hicieron rechazar 5 tandas enteras (249 artículos, «N de 50 renglones tienen un problema»).
    **Tope por renglón (doc de MTR, 19/12/2026):** es 1.000 si no se eligió otro, y el admin de MTR lo cambia (de 1 a
    10.000) en Configuración → Para tu programador → Claves para otros sistemas. Un renglón que lo
    pasa ya no tumba la tanda: MTR graba los demás y lo devuelve en `rechazados` (con `renglon`,
    `error` y `mensaje`). El 18/12, el FIT0149 (+7.680 en Gaona) se rechazó así, y la función, que
    buscaba las respuestas por posición, le dio el «sin cambio» de otro artículo: la web lo marcó como
    subido y nunca entró (hay que cargarlo a mano en MTR). **Corregido el 19/12** (`resultadosAjuste` en `mtr-stock`):
    cada rechazado queda como error y pendiente, con el mensaje de MTR, y la revisión dice dónde se
    sube el tope. Además, la web no da por igual un «sin cambio» cuyo stock no coincide.
    **Hay que volver a desplegar `mtr-stock`.** La documentación de MTR no dice el formato de `GET /stock`.
  - **Subida frenada (22/12/2026, `SUBIDA_MTR_FRENADA` en `app.js`):** «Subir a MTR» y el Excel solo
    muestran un aviso. Un ajuste «Conteo físico» en MTR da por salidos los pedidos de Mercado Libre en
    reparto del artículo: les saca la reserva y no los descuenta al entregarse. La web resta solo lo
    entregado (`entrega_pedido`), así que lo vendido después de contar y sin entregar queda de más (el
    17/12, unas 240 u.; el 22/12 una corrección soltó 148 reservas). Para destrabarla hay que restar esos
    pedidos con `GET /api/public/pedidos`: el token necesita `pedidos:read` (no lo tiene, y tampoco
    `productos:read` ni `stock:read`; lo cambia el administrador de MTR). Ojo: los de Full no salen del
    depósito principal, y falta ver qué campos trae la respuesta (depósito, canal, talle).
  - **Cargar desde WhatsApp** (botón «Pegar de WhatsApp» en «Contar»; secciones «Cargar desde
    WhatsApp» de `app.js`). Los que cuentan mandan lo contado por WhatsApp, cada uno a su manera; se
    pega el mensaje (o varios juntos) y se lee renglón por renglón **en el navegador** (sin servicios
    externos), contra el catálogo: código («1167», «fit 170», «O1167B», SKU «5005-S-ROSA») o nombre
    («calza zurich», con errores de tipeo), color («negra» = Negro, «gris topo», «bco»), talle («xxl» =
    2XL, «12 oz», «talle 2») y cantidad, en cualquier orden («s 3 m 4», «3s 2m», «S:3 M:4 negro»,
    «x 4», «3+2»). Saca el encabezado que agrega WhatsApp al copiar varios mensajes.
    - **Lo que se cuenta es de fitness:** un número que abre el renglón es un código FIT sin escribir
      «fit» («396», «0396 - 6» = FIT0396); si el renglón dice «outlet»/«oulet», OUTFIT0396 (o el O…
      de ropa outlet). 16 números son también de ropa (226–244 tops, 301 medias, 402 boxer): gana
      fitness, salvo que el renglón (o los de abajo, en columna) traiga un talle o color que solo tiene
      la prenda («226 negro s 3» = Top Miami). Con una palabra antes del número («medias 301») no se
      toma como fitness. Un número solo en un renglón es la cantidad del artículo de arriba si todavía
      no tiene una; si ya la tiene, es otro código.
    - **Cajas:** «6 cajas de 500 unidades» = 3.000 («8 cajas x 100», «500 u x 6 cajas», «6x500»,
      «100 cajas de 12 + 5 sueltas»). La revisión muestra la cuenta. «6 cajas» sin decir cuántas trae
      cada una queda sin cantidad, para escribirla. Un renglón sin
    artículo sigue con el del renglón anterior (formato en columna), pero no entre mensajes de personas
    distintas ni después de un renglón que no se reconoció. «Sector 3», «Pasillo 2:» cambian el sector
    de lo que sigue; si no dice, va al sector del campo. Ignora saludos, «Total…» y avisos de WhatsApp.
    - **Nada se carga sin revisar.** Lo dudoso queda marcado y sin tildar: falta talle o color, dos
      artículos parecidos o dos colores («negro/azul»), un color o talle que el artículo no tiene, un
      código que no existe, un kit, sin cantidad. Se resuelve eligiendo en el desplegable, escribiendo la
      cantidad o corrigiendo el mensaje (lo elegido a mano se conserva al editar). Un artículo repetido
      en el mensaje se suma. Si ya estaba contado en ese sector se elige **Reemplazar** (como a mano) o
      **Sumar** (dos personas por partes). Todo se graba en un solo pedido (`guardarConteosVarios`);
      lo que no cambia no se manda (no vuelve a quedar pendiente de subir).
    - Probado con la planilla real (3.217 artículos × 8 formas de escribirlos más los 630 de fitness sin
      «fit», unos 26.000 renglones): lo que no se puede decidir queda como duda. Además de «301» solo, que
      va a FIT0301 a propósito, solo un renglón fue a otro artículo, con un código
      raro escrito partido («O 819/A02» leído como 819); otros cuatro se leen distinto de lo esperado pero
      quedan sin cantidad, así que no se cargan sin revisar («2xl» = talle 2XL; MTR tiene «OUTMANC10KGPVC» y
      «OUTMANC10KGPVC-1»). Las palabras de color que también son de un nombre («Pollera **Lima**»,
      «Chaleco **Negro** Hombre») desempatan sin decidir solas.
  - **Cambiar el nombre de un sector** (botón «Cambiar nombre» en «Contado en …»; sección «Cambiar
    el nombre de un sector» de `app.js`; migración `20261216_inventario_cambiar_sector.sql`). Pasa todo
    lo contado en el sector a otro nombre, por ejemplo si se cargó en el que no era. Si el sector
    nuevo ya existe, se juntan y el artículo que está en los dos queda una vez, sumado. Lo hace la
    función `inventario_cambiar_sector` de una sola vez. Como el total de cada artículo no cambia,
    **no** lo deja pendiente de subir a MTR ni le cambia la fecha de conteo: la función avisa a los
    triggers con la marca de transacción `inventario.mover_sector`. Al juntar, queda subido solo si
    las dos partes lo estaban, con la fecha más reciente. **Instalada el 16/12/2026**, probada en la
    base con datos que se revirtieron: junta y suma, conserva fecha y estado, normaliza espacios,
    rechaza nombre vacío y usuario sin permiso; un cambio de sector común sigue dejándolo pendiente.
  - **Historial de conteos** (sección «Historial de conteos» al pie de la vista Conteo y de `app.js`;
    migración `20261217_inventario_historial.sql`). Se busca un artículo (código, nombre, SKU o ID) y
    muestra, inventario por inventario (el abierto y los terminados), lo contado **agrupado por sector**
    (cada sector con la suma de sus unidades) y, adentro, cada talle y color con su cantidad, fecha,
    quién y si se subió a MTR; abajo, «Ver cada carga y corrección». Se ve aunque no
    haya inventario abierto. Lo último de cada sector sale de `inventario_conteos` (terminar un
    inventario nunca lo borró); el registro de cambios, de `inventario_conteos_historial`, que llena el
    trigger `inv_conteo_historial` (security definer; nadie lo edita ni lo borra desde la web) con
    `cargado`, `cambiado`, `borrado`, `movido` y `juntado` (estos dos, de «Cambiar nombre»: la función
    avisa el sector nuevo con `inventario.sector_destino`). Lo contado antes de instalarla entra como
    `cargado` con la fecha de su último cambio. La misma migración no deja cambiar nada de un
    inventario terminado (trigger `inv_conteo_inventario_abierto`): si alguien tenía la página abierta
    desde antes, la web avisa y muestra el inventario actual (`avisarSiInventarioTerminado`).
    Sin la migración, el historial muestra lo contado pero no las correcciones.
    **Instalada el 17/12/2026** (mismo SHA-256 que el repo): los 280 conteos que había entraron como
    `cargado`. Probada en la base como admin con datos que se revirtieron: anota cargar, corregir,
    juntar, mover y borrar con el usuario; marcar subido no anota; nadie escribe ni borra el registro;
    en un inventario terminado se rechazan cargar, corregir, borrar, cambiar sector y marcar subido.
  - Permisos (RLS): leer, cualquier logueado; cargar/editar/borrar, `puede_contar()` (admin o
    `permiso_stock`) y solo en un inventario abierto; terminar un inventario, solo `es_admin()`.
- El parser de `andreani-listado` soporta el formato de etiqueta viejo y el nuevo (julio 2026).
  Si Andreani vuelve a cambiar el diseño, el Excel sale vacío: usar el modo `debug` de la función
  para ver el texto crudo y ajustar el parser (ver su `DEPLOY.md`).
