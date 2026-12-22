# Cómo activar el botón "📄 Excel Andreani"

El dashboard ya quedó listo (botón + lógica). Falta **subir la Edge Function una sola vez**
al proyecto Supabase `veexubtrpaplivoyuuli`. Elegí una de las dos formas.

---

## Opción A — Desde el panel web de Supabase (sin instalar nada)

1. Entrá a https://supabase.com/dashboard → proyecto **veexubtrpaplivoyuuli**.
2. Menú izquierdo → **Edge Functions** → **Deploy a new function** / **New function**.
3. Nombre exacto: `andreani-listado`
4. Pegá todo el contenido de `index.ts` (esta misma carpeta).
5. **Deploy**.

> Necesita el secreto `GOOGLE_SERVICE_ACCOUNT` (Edge Functions → Secrets) con el JSON completo de la
> clave de la cuenta de servicio de Google. La clave nunca va en el código: el repo es público.

---

## Opción B — Con Supabase CLI

```bash
# 1. Instalar CLI (si no la tenés): https://supabase.com/docs/guides/cli
# 2. Desde la raíz del repo:
supabase login
supabase link --project-ref veexubtrpaplivoyuuli
supabase functions deploy andreani-listado
```

---

## Probar

1. En el dashboard, elegí la fecha en el selector (arriba a la derecha de "Estado de Envíos").
2. Clic en **📄 Excel Andreani**.
3. Se descarga `ANDREANI DD-MM.xlsx` con las columnas **Nombre | Destino | N. de seguimiento**.

Si la fecha elegida no tiene carpeta en Drive (Andreani/DD-MM), avisa "No hay etiquetas".

---

## Notas

- La función lee la carpeta `Andreani/DD-MM` en el Drive, descarga cada PDF y extrae
  destinatario, dirección y N° de seguimiento (mismo parser validado a mano).
- **Soporta los dos diseños de etiqueta**: el viejo (traía `Destinatario:` y
  `N° de seguimiento:`) y el nuevo de julio 2026 (el nombre va suelto debajo del
  servicio y el tracking es una línea de solo dígitos). Cada fila devuelve
  `formato: "viejo" | "nuevo"` para saber cuál se usó.
- Si Andreani vuelve a cambiar la etiqueta, el Excel sale vacío. Para ver el texto
  crudo de los PDFs y ajustar el parser, llamá a la función con `debug` y la sesión de un usuario con permiso (la
  anon key sola no alcanza):

  ```bash
  curl -s -X POST "https://veexubtrpaplivoyuuli.supabase.co/functions/v1/andreani-listado" -H "Content-Type: application/json" -H "Authorization: Bearer <ACCESS_TOKEN_DEL_USUARIO>" -d '{"date":"24-07","debug":true}'
  ```
- El selector usa formato `YYYY-MM-DD`; la función lo convierte a `DD-MM` (nombre de las
  carpetas en Drive). También acepta `DD-MM` o `DD-MM-YYYY`.
- Permiso requerido para ver el botón: `carga_trabajo` o admin (igual que "Sincronizar pedidos"). Desde el
  22/12/2026 lo exige también la función: antes devolvía los datos con la anon key, que es pública.
