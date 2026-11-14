-- ============================================================
-- Perfiles: solo el administrador los crea, modifica o borra
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano, DESPUÉS de 20261114_stock_movimientos_autor_y_borrado.sql
-- (usa public.es_admin()). Supabase → SQL Editor → pegar todo → Run. Es idempotente.
--
-- Por qué: la política vieja "Permitir todo a autenticados" dejaba que cualquier
-- usuario logueado editara cualquier perfil, incluso ponerse is_admin = true a sí
-- mismo desde la consola del navegador.
--
-- Las políticas RESTRICTIVAS se suman (AND) a las que ya existen, así que no hace
-- falta borrar las viejas. No afecta a:
--   - handle_new_user (crea el perfil al dar de alta la cuenta; corre como postgres),
--   - la Edge Function manage-users (escribe con la service role key),
--   - la lectura de perfiles (no cambia).
-- ============================================================

alter table public.profiles enable row level security;

drop policy if exists "profiles_crear_solo_admin" on public.profiles;
create policy "profiles_crear_solo_admin" on public.profiles
  as restrictive
  for insert
  with check (public.es_admin());

drop policy if exists "profiles_editar_solo_admin" on public.profiles;
create policy "profiles_editar_solo_admin" on public.profiles
  as restrictive
  for update
  using (public.es_admin())
  with check (public.es_admin());

drop policy if exists "profiles_borrar_solo_admin" on public.profiles;
create policy "profiles_borrar_solo_admin" on public.profiles
  as restrictive
  for delete
  using (public.es_admin());
