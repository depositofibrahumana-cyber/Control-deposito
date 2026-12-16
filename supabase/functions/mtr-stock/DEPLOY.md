# Instalar la Edge Function `mtr-stock` (conexión con la API de MTR)

Con esta función, la vista **Conteo** sube lo contado **directo a MTR** (botón «Subir a MTR», solo
admin), sin bajar ni subir la planilla de Excel. El Excel sigue funcionando igual, de respaldo.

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

## 2. Token en MTR

En MTR → **Configuración → Para tu programador → Claves para otros sistemas**:

1. Crear un token con estos permisos (scopes): `productos:read`, `stock:read`,
   `stock_movimientos:read` y `stock:write`.
2. **No** limitarlo por IP: Supabase no tiene una IP fija.
3. Prender **«Permitir ajustar stock por API»** (si no, MTR responde `ajuste_stock_apagado`).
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
   `inventario_ajustes_mtr`) y todo lo que hizo su token.
3. **Queda** = Contado + Movido después (si da negativo, 0 y lo avisa). Con la casilla «Descontar…»
   apagada, Queda = Contado, igual que el Excel.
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

Cada renglón de `ajustar`: `{ ref, variante_id | producto_id, cantidad_nueva | diferencia, contado }`.

## Límites de MTR (los respeta la función)

- 50 renglones por ajuste (la función parte en lotes), 1000 unidades de diferencia por renglón.
- 120 lecturas y 30 escrituras por minuto por token. Si MTR pide esperar (429), espera y reintenta
  una vez.
- Cada lote va con `Idempotency-Key` (`clave-1`, `clave-2`…): MTR no aplica dos veces el mismo
  lote. Si un renglón de un lote falla, MTR no graba ninguno de ese lote (los demás lotes sí).

## Errores frecuentes

| Código | Qué hacer |
|--------|-----------|
| `sin_token` | Falta el secreto `MTR_API_TOKEN` (paso 3). |
| `invalid` / `expired` / `inactive` | Token mal copiado, vencido o revocado: generar otro y cargarlo. |
| `insufficient_scope` | Al token le falta un permiso (paso 2.1). |
| `ajuste_stock_apagado` | Prender «Permitir ajustar stock por API» en MTR. |
| `ip_not_allowed` | Sacarle al token la restricción por IP. |
| `sin_permiso` | El usuario no puede contar, o quiso grabar sin ser admin. |

Para probar contra otra URL (un MTR de prueba), cargar el secreto `MTR_API_URL`
(por defecto `https://app.mtrpymes.com.ar`).
