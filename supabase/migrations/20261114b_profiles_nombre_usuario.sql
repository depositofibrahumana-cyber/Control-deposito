-- ============================================================
-- Nombre de usuario de cada cuenta (lo edita el administrador)
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano, DESPUÉS de 20261114_stock_movimientos_autor_y_borrado.sql:
-- Supabase → SQL Editor → pegar todo → Run. Es idempotente.
--
-- Qué hace:
--   1. Agrega profiles.nombre_usuario (el admin lo carga desde Administración).
--   2. No deja repetir un nombre entre dos cuentas (sin importar mayúsculas).
--   3. Función nombres_usuarios(): cualquier usuario logueado puede ver el
--      NOMBRE de los demás (para la columna "Usuario" de la actividad de
--      stock) sin poder leer el resto del perfil ni los emails ajenos.
-- ============================================================

-- 1) Columna
alter table public.profiles
  add column if not exists nombre_usuario text;

-- 2) Único (ignorando mayúsculas); vacío = sin definir
create unique index if not exists profiles_nombre_usuario_unico
  on public.profiles (lower(nombre_usuario))
  where nombre_usuario is not null;

-- 3) Nombre visible de cada cuenta. Si el admin todavía no le puso nombre,
--    se usa la parte del email antes de la @.
create or replace function public.nombres_usuarios()
returns table (id text, nombre text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id::text,
         coalesce(nullif(trim(p.nombre_usuario), ''), split_part(p.email, '@', 1))
    from public.profiles p
   where auth.uid() is not null;
$$;

revoke all on function public.nombres_usuarios() from public, anon;
grant execute on function public.nombres_usuarios() to authenticated;
