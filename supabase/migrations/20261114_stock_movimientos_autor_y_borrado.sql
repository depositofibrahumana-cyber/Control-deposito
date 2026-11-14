-- ============================================================
-- Stock: quién cargó cada movimiento + quién puede eliminarlo
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run.
-- Es idempotente: se puede volver a correr sin romper nada.
--
-- Qué hace:
--   1. Agrega la columna creado_por_email (el usuario que se muestra
--      en "Última Actividad de Stock").
--   2. La base completa el autor sola al insertar (no se puede falsear
--      desde el navegador).
--   3. Completa el email en los movimientos viejos que ya tenían creado_por.
--   4. Regla de borrado: cada usuario elimina SOLO sus movimientos;
--      el administrador puede eliminar cualquiera (y reiniciar el stock).
-- ============================================================

-- 1) Columna con el email de quien cargó el movimiento
alter table public.stock_movimientos
  add column if not exists creado_por_email text;

-- 2) ¿El usuario logueado es administrador?
--    security definer: lee profiles sin depender de sus políticas RLS.
create or replace function public.es_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select is_admin from public.profiles where id = auth.uid()),
    false
  );
$$;

-- 3) Al insertar, el autor lo pone la base con la sesión real del usuario
create or replace function public.stock_mov_set_autor()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    new.creado_por := auth.uid();
    new.creado_por_email := coalesce(
      (select email from public.profiles where id = auth.uid()),
      auth.jwt() ->> 'email'
    );
  end if;
  return new;
end;
$$;

drop trigger if exists stock_mov_set_autor on public.stock_movimientos;
create trigger stock_mov_set_autor
  before insert on public.stock_movimientos
  for each row execute function public.stock_mov_set_autor();

-- 4) Completar el email en los movimientos ya cargados
update public.stock_movimientos s
   set creado_por_email = p.email
  from public.profiles p
 where p.id::text = s.creado_por::text
   and s.creado_por_email is null;

-- 5) Si la tabla tenía RLS apagado, lo prendemos sin cortar ver/cargar
do $$
begin
  if not (select relrowsecurity from pg_class
           where oid = 'public.stock_movimientos'::regclass) then
    create policy "stock_mov_ver" on public.stock_movimientos
      for select to authenticated using (true);
    create policy "stock_mov_cargar" on public.stock_movimientos
      for insert to authenticated with check (true);
    alter table public.stock_movimientos enable row level security;
  end if;
end;
$$;

-- 6) Borrado: el dueño del movimiento o un administrador
drop policy if exists "stock_mov_borrar_propio_o_admin" on public.stock_movimientos;
create policy "stock_mov_borrar_propio_o_admin" on public.stock_movimientos
  for delete to authenticated
  using (creado_por::text = auth.uid()::text or public.es_admin());

-- Política RESTRICTIVA: se suma (AND) a cualquier otra política de borrado que
-- ya exista, así ninguna regla vieja más permisiva deja borrar lo ajeno.
drop policy if exists "stock_mov_borrar_solo_propio_o_admin" on public.stock_movimientos;
create policy "stock_mov_borrar_solo_propio_o_admin" on public.stock_movimientos
  as restrictive
  for delete
  using (creado_por::text = auth.uid()::text or public.es_admin());

-- Mismo criterio para editar: nadie puede "adueñarse" de un movimiento ajeno
-- cambiándole el creado_por para después borrarlo.
drop policy if exists "stock_mov_editar_solo_propio_o_admin" on public.stock_movimientos;
create policy "stock_mov_editar_solo_propio_o_admin" on public.stock_movimientos
  as restrictive
  for update
  using (creado_por::text = auth.uid()::text or public.es_admin())
  with check (creado_por::text = auth.uid()::text or public.es_admin());
