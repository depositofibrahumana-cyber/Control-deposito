# Desplegar la Edge Function `conteo-envios-drive`

Esta función es la que alimenta el **nuevo dashboard**: cuenta los envíos de una
fecha directamente desde las carpetas de Google Drive ("Etiquetas Fibra Fitness").

Hay que subirla **una sola vez** al proyecto Supabase `veexubtrpaplivoyuuli`
(y volver a subirla cada vez que cambia `index.ts`).

> **Antes de subir la versión que guarda el historial** (diciembre 2026), correr
> `supabase/migrations/20261201_envios_diarios.sql` en el SQL Editor: crea la tabla
> `envios_diarios` donde la función guarda cada conteo. Si la tabla no existe, la
> función cuenta igual pero responde `"guardado": false`.

---

## Opción A — Panel web de Supabase (sin instalar nada)

1. Entrá a https://supabase.com/dashboard → proyecto **veexubtrpaplivoyuuli**.
2. Menú izquierdo → **Edge Functions** → **New function** / **Deploy a new function**.
3. Nombre exacto: `conteo-envios-drive`
4. Pegá todo el contenido de `index.ts` (esta misma carpeta).
5. **Deploy**.

> Necesita el secreto `GOOGLE_SERVICE_ACCOUNT` (Edge Functions → Secrets) con el JSON completo de la
> clave de la cuenta de servicio de Google. La clave nunca va en el código: el repo es público.
> Para guardar en `envios_diarios` usa `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`, que Supabase ya
> define en toda Edge Function.

---

## Opción B — Supabase CLI

```bash
supabase login
supabase link --project-ref veexubtrpaplivoyuuli
supabase functions deploy conteo-envios-drive
```

---

## Cómo cuenta (la regla)

Para cada carpeta de fecha `DD-MM` de cada categoría:

- **Si la carpeta tiene fotos** → cuenta la **cantidad de archivos** (cada PDF o foto = 1 pedido).
- **Si la carpeta solo tiene PDFs** → suma las **páginas** de cada PDF (1 PDF de 4 hojas = 4 pedidos).

Las carpetas no tienen año, así que solo cuenta la carpeta creada cerca de la fecha
pedida (±90 días): el `10-04` de 2027 no suma el `10-04` de 2026. Acepta nombres sin
cero adelante (`2-11` cuenta como `02-11`).

**Excepción — Manuales:** cuenta **cada archivo subido como 1 pedido** (cualquier tipo:
PDF, foto, etc.), sin contar páginas. Es el modo `"porArchivo"` en `index.ts`.

Categorías y carpetas de Drive que lee (dentro de `Etiquetas Fibra Fitness`):

| Categoría        | Carpeta en Drive              |
|------------------|-------------------------------|
| Flex             | Logisitica Caminos / Flex     |
| Turbo            | Logisitica Caminos / Turbo    |
| Manuales         | Logisitica Caminos / Manuales |
| Colecta          | Colecta                       |
| Transporte       | Transporte                    |
| Local            | Local                         |
| Andreani         | Andreani                      |

Los IDs de carpeta están hardcodeados en `index.ts` (constante `FOLDERS`). Si en
el futuro movés o recreás una carpeta en Drive, hay que actualizar ese ID.

---

## Probar

- **Body (POST):** `{ "date": "2026-07-01" }` (también acepta `01-07-2026`, o `01-07`
  = el último 01-07 que no esté en el futuro; sin `date` = hoy en Argentina).
- **Respuesta:**

```json
{
  "fecha": "01-07",
  "fecha_iso": "2026-07-01",
  "guardado": true,
  "logistica_caminos": { "flex": 125, "turbo": 1, "manuales": 1, "total": 127 },
  "colecta": 37,
  "transporte": 79,
  "local": 1,
  "andreani": 2,
  "total_general": 246
}
```

En el dashboard: elegí la fecha arriba a la derecha → los números se actualizan solos.
También podés forzar el recuento con el botón **☁️ Sincronizar pedidos**.

## Historial (gráfico "Pedidos por día")

Cada conteo se guarda (o pisa) en `envios_diarios`, una fila por fecha. Las fechas
futuras no se guardan. El dashboard cuenta la fecha que se mira (y la refresca sola), y
al abrirse vuelve a contar los últimos 10 días que falten o que se contaron antes de
terminar el día. Para cargar fechas viejas alcanza con llamar a la función con cada fecha.

> Nota: en días con muchos PDFs la función descarga cada PDF para contar sus páginas,
> así que puede tardar algunos segundos.
