# Instalar la Edge Function `mtr-stock` (conexión con la API de MTR)

Con esta función:

- la vista **Conteo** sube lo contado **directo a MTR** (botón «Subir a MTR», solo admin), sin bajar
  ni subir la planilla de Excel. El Excel sigue funcionando igual, de respaldo;
- los **interdepósitos** entre Gaona 3735 y Concordia 926 pasan solos a MTR como **transferencias
  entre depósitos** (las mismas TR-AAAA-NNNN de «Pasar entre depósitos»), apenas se registran en la
  vista Stock. Ver «Interdepósitos → transferencias» más abajo.

- Documentación de la API: https://app.mtrpymes.com.ar/docs/api
  (especificación: https://app.mtrpymes.com.ar/api/docs/openapi.json).
- El token de MTR queda como **secreto de Supabase**: el navegador nunca lo ve. Además, MTR solo
  acepta llamadas del navegador desde sus propias páginas (CORS), así que la web no podría llamarla
  directo: por eso pasa por esta función.

Hay que hacer los pasos **una sola vez** (y volver a subir `index.ts` cada vez que cambie).

---

## 1. Base de datos

Supabase → **SQL Editor** → pegar todo `supabase/migrations/20261215b_inventario_ajustes_mtr.sql` →
**Run**. Crea `inventario_ajustes_mtr`, donde la función anota cada ajuste que manda a MTR.

Para los interdepósitos, además `supabase/migrations/20261219_interdeposito_transferencias_mtr.sql`
(ver «Orden de instalación» en «Interdepósitos → transferencias»).

## 2. Token en MTR

En MTR → **Configuración → Para tu programador → Claves para otros sistemas**:

1. Crear un token con estos permisos (scopes): `productos:read`, `stock:read`, `pedidos:read`,
   `stock_movimientos:read` y `stock:write`. Para los interdepósitos, además
   `stock_transferencias:read` y `stock_transferencias:write`.
2. **No** limitarlo por IP: Supabase no tiene una IP fija.
3. Prender **«Permitir ajustar stock por API»** (si no, MTR responde `ajuste_stock_apagado`) y, para
   los interdepósitos, **«Permitir transferencias entre depósitos por API»** (si no,
   `transferencias_api_apagado`).
4. Copiar el token (`mtr_…`): MTR lo muestra **una sola vez**. No mandarlo por chat ni por mail.

## 3. Secreto en Supabase

Supabase → proyecto **veexubtrpaplivoyuuli** → **Edge Functions → Secrets** → **Add new secret**:

| Nombre          | Valor                      |
|-----------------|----------------------------|
| `MTR_API_TOKEN` | el token de MTR (`mtr_…`)  |

`SUPABASE_URL` y `SUPABASE_ANON_KEY` ya existen en toda Edge Function: no hay que cargarlos.

## 4. Subir la función

**Opción A — Panel web:** Edge Functions → **Deploy a new function** → nombre exacto `mtr-stock` →
pegar todo `index.ts` → **Deploy**. Dejar prendido **Verify JWT** (viene así).

**Opción B — CLI:**

```bash
supabase login
supabase link --project-ref veexubtrpaplivoyuuli
supabase functions deploy mtr-stock
supabase secrets set MTR_API_TOKEN=mtr_...
```

## 5. Primera prueba

En la web, con un usuario admin: **Conteo → «Subir a MTR»**. La primera pantalla es solo una
**prueba**: MTR simula el ajuste (`dry_run`) y no graba nada hasta tocar «Aplicar en MTR».

Lo que conviene mirar la primera vez:

- El renglón «Planilla y MTR coinciden…»: la web traduce el ID de la planilla al de la API (`V1485`
  → `variante_id` 1485, `P880` → `producto_id` 880) y controla **todo el catálogo**: que el ID
  exista, que sea del mismo código y que el nombre de la variante en MTR («M · Negro») tenga el
  mismo talle y color. Lo que no coincide no se sube; si coincide menos del 80 % del catálogo,
  frena antes de probar nada en MTR.
- Que «MTR ahora» sea el stock que muestra MTR y que el depósito sea el correcto.

**Instalado el 15/12/2026:** migración corrida (permisos probados con rollback), secreto
`MTR_API_TOKEN` cargado y función subida (el código desplegado coincide por SHA-256 con el del
repo; Verify JWT prendido). Probado desde afuera: sin sesión o con token falso → 401; con la clave
pública sin usuario → 403. Falta la primera prueba con un usuario admin y datos reales.

---

## Cómo calcula lo que queda en MTR

Para cada artículo con algo pendiente:

1. **Contado** = suma de todos sus sectores en el inventario abierto.
2. **Movido después** = lo que se movió en MTR (ventas, entregas, compras, transferencias) en ese
   depósito **después del último conteo del artículo**. Sale de `GET /stock/movimientos`. Los
   ajustes que hizo esta misma web no cuentan: se excluyen por `movimiento_id` (los que están en
   `inventario_ajustes_mtr`) y lo que hizo su token, salvo las transferencias (los interdepósitos
   que pasa la web sí mueven stock).
3. **Queda** = Contado + Movido después (si da negativo, 0 y lo avisa). Con la casilla «Descontar…»
   apagada, Queda = Contado, como hacía el Excel hasta el 22/12/2026.
4. MTR prueba el ajuste con `cantidad_nueva = Queda` y devuelve lo que tiene ahora.
5. Al aplicar se manda la **diferencia** contra lo que MTR tenía en la prueba: si se vende algo
   mientras se revisa, esa venta no se pisa.

Avisos de la revisión: artículos que no se encontraron en MTR, rechazados por MTR (motivo en la
tabla), subidas grandes en tiendas conectadas (MTR pide confirmarlas), negativos, y artículos de
varios sectores que se movieron entre un conteo y otro (el total puede estar corrido).

Después de aplicar, los conteos subidos quedan marcados (`inventario_marcar_subidos`). Lo que MTR
deja «para aprobar» también se marca, y la web avisa que hay que aprobarlo en MTR.

## Pedidos que acepta (POST, JSON)

| `accion`      | Qué hace | Quién |
|---------------|----------|-------|
| `estado`      | Depósitos de MTR y motivo de ajuste («Conteo físico») | quien puede contar |
| `catalogo`    | Artículos con sus talles/colores (`variante_id`, SKU, código de barras) | quien puede contar |
| `movimientos` | `{ desde: 'AAAA-MM-DD', deposito_id }` movimientos desde esa fecha | quien puede contar |
| `ajustar`     | `{ deposito_id, renglones, dry_run }`; para grabar (`dry_run: false`) además `inventario_id` y `clave` | prueba: quien puede contar · grabar: **solo admin** |
| `transferir`  | `{ ids }` pasa esos interdepósitos (ids de `stock_movimientos`) a MTR | quien los cargó o un admin (RLS) |
| `transferencias` | Las últimas transferencias de MTR (`{ por_pagina, referencia, por_api }`), para probar el token | quien puede contar |
| `probar_transferencia` | `{ deposito_origen_id, deposito_destino_id, renglones }` MTR dice qué haría (`dry_run`), sin mover nada | quien puede contar |

Cada renglón de `ajustar`: `{ ref, variante_id | producto_id, cantidad_nueva | diferencia, contado }`.

## Límites de MTR (los respeta la función)

- 50 renglones por ajuste (la función parte en lotes; al grabar, la web manda de a 20,
  porque MTR tarda cerca de un segundo por renglón).
- **Si MTR no contesta al grabar** (55 s por intento), la función repite una vez el mismo pedido con la
  misma `Idempotency-Key`, que MTR no aplica dos veces. Si sigue sin saberse, el renglón queda
  `incierto`. Antes de mandar cada lote se anota `enviando` con la diferencia en
  `inventario_ajustes_mtr` (si no se puede anotar, no se manda): con eso la web busca después el ajuste
  entre los movimientos de MTR y no lo toma por una venta. Si todavía no aparece, no deja volver a
  mandarlo por 10 minutos.
- Tope de unidades de diferencia por renglón: 1.000 si no se eligió otro. El administrador de MTR lo
  cambia (de 1 a 10.000) en Configuración → Para tu programador → Claves para otros sistemas.
- 120 lecturas y 30 escrituras por minuto por token. Si MTR pide esperar (429), espera y reintenta
  una vez.
- Cada lote va con `Idempotency-Key` (`clave-1`, `clave-2`…): MTR no aplica dos veces el mismo
  lote.
- Un renglón que pasa el tope o está mal armado no tumba el lote: MTR graba los demás y lo devuelve
  aparte, en `rechazados` (`renglon` desde 1, `error` = `limite_excedido` o `validation`,
  `mensaje`). Responde 201 si entró todo (200 en la prueba), 200 si entraron algunos y 422 si
  ninguno. La función marca cada rechazado como `error`, con el mensaje de MTR, y sigue pendiente.
  Busca la respuesta de cada renglón por su artículo. Por orden la busca solo si MTR no devolvió el
  artículo y hay exactamente una respuesta por renglón aceptado. Hasta el 19/12/2026 la buscaba
  por posición sin descontar los rechazados: el 18/12, el FIT0149 (+7.680 en Gaona) se rechazó por
  el tope, tomó el «sin cambio» de otro artículo y la web lo marcó como subido.

## Errores frecuentes

| Código | Qué hacer |
|--------|-----------|
| `sin_token` | Falta el secreto `MTR_API_TOKEN` (paso 3). |
| `invalid` / `expired` / `inactive` | Token mal copiado, vencido o revocado: generar otro y cargarlo. |
| `insufficient_scope` | Al token le falta un permiso (paso 2.1). |
| `ajuste_stock_apagado` | Prender «Permitir ajustar stock por API» en MTR. |
| `ip_not_allowed` | Sacarle al token la restricción por IP. |
| `sin_permiso` | El usuario no tiene permiso de stock, o quiso grabar un ajuste sin ser admin. |
| `transferencias_api_apagado` | Prender «Permitir transferencias entre depósitos por API» en MTR. |
| `transferencias_apagadas` | Prender las transferencias entre depósitos en MTR (configuración de Abastecimiento y stock). |
| `sin_migracion_transferencias` | Correr `20261219_interdeposito_transferencias_mtr.sql`. |

Para probar contra otra URL (un MTR de prueba), cargar el secreto `MTR_API_URL`
(por defecto `https://app.mtrpymes.com.ar`).

---

## Interdepósitos → transferencias

Un interdepósito entre dos depósitos que están en MTR pasa solo a MTR al registrarlo en la vista
Stock. Qué depósito de MTR es cada uno lo dice la tabla `stock_depositos_mtr`:

| En la web       | En MTR               | `deposito_id` |
|-----------------|----------------------|---------------|
| `Gaona 3735`    | Gaona                | 21            |
| `Concordia 926` | Depósito principal   | 6             |

Para sumar otro, agregar una fila desde el SQL Editor. Un interdepósito con un depósito que no está
en la tabla se guarda igual, pero no pasa a MTR (la web lo avisa debajo de los depósitos).

**En la web:**

- Cada artículo tiene que ser uno del catálogo de MTR (`inventario_articulos`, el de la planilla de la
  vista Conteo). Se busca por el código escrito; si el artículo tiene talles o colores, aparece
  «Talle y color en MTR» (obligatorio). Si el código no está en MTR (o es un kit), no deja registrar
  y, si puede, sugiere el código bien escrito («FIT188» → FIT0188).
- Al registrar se guarda como siempre y enseguida se llama a `transferir` con los ids guardados.
  Todo lo del formulario va en **una** transferencia, con `recibida: true` (sale y entra en un paso;
  si MTR tiene apagado recibir en un paso, queda «en tránsito» y hay que recibirla en MTR). El mismo
  artículo en dos filas va en un solo renglón, sumado.
- «Última Actividad» muestra cómo le fue (En MTR · TR-…, No pasó a MTR y por qué) y «Reintentar».
  Arriba de la tabla, un aviso junta todos los que no pasaron.
- Lo que ya pasó a MTR no se puede borrar ni cambiar en tipo, SKU, artículo, cantidad o depósitos (la
  base lo rechaza; el admin sí puede cambiar las variaciones). Se corrige cargando otro interdepósito
  al revés. Solo un admin lo puede borrar desde la base («Reiniciar stock»).

**En la función (`transferir`):**

1. Toma los movimientos: los pasa a `enviando` solo si están para mandar y el usuario los puede
   modificar (los suyos, o todos si es admin). Dos pedidos a la vez no mandan el mismo movimiento.
2. Lee de la base (no del navegador) tipo, depósitos, artículo y cantidad.
3. Anota la referencia (`CD-<uuid>`) en los movimientos **antes** de llamar a MTR y la manda como
   `referencia` e `Idempotency-Key`. Si la respuesta se pierde (corte, error de MTR), el movimiento
   queda «No se sabe si llegó» con esa referencia: al reintentar, primero le pregunta a MTR por ella
   (`GET /stock/transferencias?referencia=`) y lo que ya llegó no se manda de nuevo.
4. MTR transfiere los renglones buenos y devuelve los malos en `rechazados` (sin stock en el origen,
   talle inexistente, más de 10.000 unidades): esos quedan «No pasó a MTR» con el motivo.

**Quién figura en MTR:** MTR anota los movimientos a nombre de quien **creó el token** (columna
«Quién» del kardex), y la API no deja cambiarlo. Por eso la observación de la transferencia dice
«Interdepósito cargado en Control de Depósito por <usuario>» (el nombre de la web, o el email antes
de la @), más las notas (variaciones) de cada artículo. Para que «Quién» diga otro nombre, hay que
crear el token desde otro usuario de MTR y cargarlo en `MTR_API_TOKEN` (también lo usa el conteo).

**En el kardex de MTR** cada transferencia deja 4 renglones: origen −N → «En tránsito entre
depósitos» +N (despacho) y «En tránsito» −N → destino +N (recepción). Es una sola transferencia; el
«Saldo» (total de todos los depósitos) termina igual que antes.

**Conteo:** «Subir a MTR» descarta lo que hizo su propio token (los ajustes), pero **no** las
transferencias: esas mueven stock de verdad y se cuentan como cualquier otro movimiento.

**Orden de instalación** (para no cortar la carga de interdepósitos):

1. Publicar la web nueva (`app.js`, `supabase.js`, `index.html`, `style.css`). Sin la migración no
   cambia nada: no hay depósitos de MTR y nada pasa a MTR.
2. Subir esta función (`index.ts`).
3. Correr la migración `20261219_interdeposito_transferencias_mtr.sql`. Desde ahí, un interdepósito
   entre Gaona y Concordia exige el artículo de MTR (una página abierta desde antes avisa que hay que
   recargarla).
4. Probar: `transferencias` (lee) y `probar_transferencia` (no mueve nada); después, un interdepósito
   real chico desde la web.

**Instalado el 19/12/2026**, en ese orden: web publicada; función subida (`index.ts` de 477fa02,
SHA-256 `fcd0712f…`); migración corrida. Pruebas:

- Base (como un usuario de stock que no es admin, con rollback): sin artículo de MTR o con uno de
  otro código no entra; uno bien escrito distinto («gaona  3735») queda `pendiente` aunque se mande
  otro estado; un ingreso no va a MTR; mientras se envía no se puede cambiar; ya pasado no se cambia
  ni se borra, pero sí sus variaciones; un pendiente pasado a otro depósito sale de MTR.
- `transferencias`: lee (las TR-2026-0023 a 0025, Fábrica → Depósito principal). Cada renglón trae
  `producto_id` y `variante_id`.
- `probar_transferencia` de Gaona (21) a Depósito principal (6): MTR la aceptó (token con
  `stock_transferencias:write` y la opción prendida). En `dry_run`, `transferencia` viene `null` y
  lo aceptado viene en `renglones` (`renglon`, `producto_id`, `variante_id`, `cantidad`,
  `saldo_origen`); lo rechazado en `rechazados` (p. ej. `sin_stock_origen`: «Renglón 2: en «Gaona»
  hay 1900 de … y pediste transferir 9999.»).
- `transferir` con un id que no existe: responde `omitido` sin tocar nada (los filtros de la base andan).
- Todavía no se hizo ninguna transferencia real.
