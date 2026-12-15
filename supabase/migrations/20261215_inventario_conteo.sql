-- ============================================================
-- Conteo de inventario por sector (vista "Conteo")
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
--
-- Para qué: el equipo recorre el depósito sector por sector y carga lo que cuenta de cada
-- artículo. Al cerrar un sector, la web completa la columna «Stock nuevo» de la planilla de
-- MTR (Inventario → «Actualizar stock con Excel») con el total contado de cada artículo.
--
--   inventarios           Una fila por inventario (p. ej. "Inventario diciembre 2026").
--                         Hay uno solo abierto a la vez; los conteos se suman dentro de él.
--   inventario_articulos  Catálogo de MTR, copiado de su planilla. La clave es el ID de MTR
--                         (V… = variante con talle/color, P… = producto simple): el SKU está
--                         vacío en muchas filas y no sirve para identificar.
--   inventario_conteos    Lo contado: una fila por artículo y sector. El total de un artículo
--                         es la suma de sus sectores. subido_en = null → falta subirlo a MTR;
--                         subido_cantidad = lo último que se le subió (null = nunca se subió).
--
-- Permisos: leer, cualquier usuario logueado; cargar y editar, quien tiene permiso de stock
-- o es admin (puede_contar()); terminar un inventario, solo el admin.
-- ============================================================

-- 1) ¿El usuario logueado puede cargar conteos? (admin o permiso_stock)
--    security definer: lee profiles sin depender de sus políticas RLS (como es_admin()).
create or replace function public.puede_contar()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select is_admin or coalesce(permiso_stock, false) from public.profiles where id = auth.uid()),
    false
  );
$$;

revoke all on function public.puede_contar() from public, anon;
grant execute on function public.puede_contar() to authenticated;

-- 2) Inventarios
create table if not exists public.inventarios (
  id         uuid primary key default gen_random_uuid(),
  nombre     text not null check (length(btrim(nombre)) > 0),
  creado_en  timestamptz not null default now(),
  creado_por uuid default auth.uid(),
  cerrado_en timestamptz
);

-- Uno solo abierto a la vez
create unique index if not exists inventarios_uno_abierto
  on public.inventarios ((true)) where cerrado_en is null;

alter table public.inventarios enable row level security;

drop policy if exists "inventarios_ver" on public.inventarios;
create policy "inventarios_ver" on public.inventarios
  for select to authenticated using (true);

drop policy if exists "inventarios_empezar" on public.inventarios;
create policy "inventarios_empezar" on public.inventarios
  for insert to authenticated with check (public.puede_contar() and cerrado_en is null);

drop policy if exists "inventarios_terminar_admin" on public.inventarios;
create policy "inventarios_terminar_admin" on public.inventarios
  for update to authenticated using (public.es_admin()) with check (public.es_admin());

-- 3) Catálogo de MTR
create table if not exists public.inventario_articulos (
  mtr_id         text primary key check (length(btrim(mtr_id)) > 0),
  codigo         text,
  sku            text,
  producto       text not null,
  talle          text,
  color          text,
  tela           text,
  stock_mtr      integer,                       -- «Stock actual» de la última planilla cargada
  lleva_stock    boolean not null default true, -- false: kits y artículos sin stock (filas grises)
  orden          integer not null default 0,    -- fila en la planilla (ordena los talles como MTR)
  actualizado_en timestamptz not null default now()
);

alter table public.inventario_articulos enable row level security;

drop policy if exists "inv_articulos_ver" on public.inventario_articulos;
create policy "inv_articulos_ver" on public.inventario_articulos
  for select to authenticated using (true);

drop policy if exists "inv_articulos_cargar" on public.inventario_articulos;
create policy "inv_articulos_cargar" on public.inventario_articulos
  for insert to authenticated with check (public.puede_contar());

drop policy if exists "inv_articulos_actualizar" on public.inventario_articulos;
create policy "inv_articulos_actualizar" on public.inventario_articulos
  for update to authenticated using (public.puede_contar()) with check (public.puede_contar());

-- 4) Conteos
create table if not exists public.inventario_conteos (
  id             uuid primary key default gen_random_uuid(),
  inventario_id  uuid not null references public.inventarios(id) on delete cascade,
  mtr_id         text not null references public.inventario_articulos(mtr_id),
  sector         text not null check (length(btrim(sector)) > 0),
  cantidad       integer not null check (cantidad >= 0),
  creado_por     uuid default auth.uid(),
  creado_en      timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  subido_en      timestamptz,                   -- null = falta subirlo a MTR
  subido_cantidad integer,                      -- cantidad que se subió la última vez (null = nunca)
  unique (inventario_id, mtr_id, sector)
);

-- Para bases donde la tabla ya se había creado sin esta columna
alter table public.inventario_conteos add column if not exists subido_cantidad integer;

create index if not exists inventario_conteos_articulo
  on public.inventario_conteos (inventario_id, mtr_id);

alter table public.inventario_conteos enable row level security;

drop policy if exists "inv_conteos_ver" on public.inventario_conteos;
create policy "inv_conteos_ver" on public.inventario_conteos
  for select to authenticated using (true);

drop policy if exists "inv_conteos_cargar" on public.inventario_conteos;
create policy "inv_conteos_cargar" on public.inventario_conteos
  for insert to authenticated with check (public.puede_contar());

drop policy if exists "inv_conteos_editar" on public.inventario_conteos;
create policy "inv_conteos_editar" on public.inventario_conteos
  for update to authenticated using (public.puede_contar()) with check (public.puede_contar());

drop policy if exists "inv_conteos_borrar" on public.inventario_conteos;
create policy "inv_conteos_borrar" on public.inventario_conteos
  for delete to authenticated using (public.puede_contar());

-- 5) Reglas de los conteos (las pone la base, no el navegador):
--    - al cargar: autor = usuario logueado, queda pendiente de subir;
--    - al cambiar la cantidad o el sector: vuelve a quedar pendiente;
--    - el autor y la fecha de carga no se cambian.
create or replace function public.inv_conteo_reglas()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.creado_por := coalesce(auth.uid(), new.creado_por);
    new.creado_en := now();
    new.actualizado_en := now();
    new.subido_en := null;
    new.subido_cantidad := null;
  else
    new.creado_por := old.creado_por;
    new.creado_en := old.creado_en;
    if new.cantidad is distinct from old.cantidad or new.sector is distinct from old.sector then
      new.actualizado_en := now();
      new.subido_en := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists inv_conteo_reglas on public.inventario_conteos;
create trigger inv_conteo_reglas
  before insert or update on public.inventario_conteos
  for each row execute function public.inv_conteo_reglas();

-- Si se borra un conteo que alguna vez se subió a MTR (aunque después se haya editado), el
-- total que tiene MTR lo incluye: los otros sectores del artículo vuelven a quedar pendientes
-- para mandar el total nuevo.
create or replace function public.inv_conteo_borrado()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.subido_cantidad is not null then
    update public.inventario_conteos
       set subido_en = null
     where inventario_id = old.inventario_id
       and mtr_id = old.mtr_id
       and subido_en is not null;
  end if;
  return old;
end;
$$;

drop trigger if exists inv_conteo_borrado on public.inventario_conteos;
create trigger inv_conteo_borrado
  after delete on public.inventario_conteos
  for each row execute function public.inv_conteo_borrado();

-- 6) Marcar como subidos a MTR los conteos que entraron en un Excel.
--    p_hasta: el último cambio que vio el Excel; lo cargado o editado después sigue pendiente.
--    security invoker: respeta RLS (solo quien puede contar). Devuelve cuántos marcó.
create or replace function public.inventario_marcar_subidos(
  p_inventario uuid,
  p_mtr_ids    text[],
  p_hasta      timestamptz
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  n integer;
begin
  update public.inventario_conteos
     set subido_en = now(), subido_cantidad = cantidad
   where inventario_id = p_inventario
     and mtr_id = any (p_mtr_ids)
     and subido_en is null
     and actualizado_en <= p_hasta;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.inventario_marcar_subidos(uuid, text[], timestamptz) from public, anon;
grant execute on function public.inventario_marcar_subidos(uuid, text[], timestamptz) to authenticated;
