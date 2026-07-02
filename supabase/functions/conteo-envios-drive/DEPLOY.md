# Desplegar la Edge Function `conteo-envios-drive`

Esta función es la que alimenta el **nuevo dashboard**: cuenta los envíos de una
fecha directamente desde las carpetas de Google Drive ("Etiquetas Fibra Fitness").

Hay que subirla **una sola vez** al proyecto Supabase `veexubtrpaplivoyuuli`.

---

## Opción A — Panel web de Supabase (sin instalar nada)

1. Entrá a https://supabase.com/dashboard → proyecto **veexubtrpaplivoyuuli**.
2. Menú izquierdo → **Edge Functions** → **New function** / **Deploy a new function**.
3. Nombre exacto: `conteo-envios-drive`
4. Pegá todo el contenido de `index.ts` (esta misma carpeta).
5. **Deploy**.

> No hace falta configurar secrets: la cuenta de servicio de Google va embebida
> en el código (igual que `andreani-listado`).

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

- **Body (POST):** `{ "date": "01-07" }` (también acepta `2026-07-01` o `01-07-2026`).
- **Respuesta:**

```json
{
  "fecha": "01-07",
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

> Nota: en días con muchos PDFs la función descarga cada PDF para contar sus páginas,
> así que puede tardar algunos segundos.
