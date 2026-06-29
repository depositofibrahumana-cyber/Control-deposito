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

> No hace falta configurar secrets: la cuenta de servicio de Google va embebida en el
> código (igual que en el resto del proyecto).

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
- El selector usa formato `YYYY-MM-DD`; la función lo convierte a `DD-MM` (nombre de las
  carpetas en Drive). También acepta `DD-MM` o `DD-MM-YYYY`.
- Permiso requerido para ver el botón: `carga_trabajo` o admin (igual que "Sincronizar pedidos").
