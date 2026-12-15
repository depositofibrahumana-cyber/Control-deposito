-- ============================================================
-- Conteo de inventario: registro de lo que la web subió a MTR por su API
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
-- Requiere 20261215_inventario_conteo.sql (tabla inventarios).
--
-- La Edge Function mtr-stock guarda acá cada renglón que manda a MTR («Subir a MTR» en la
-- vista Conteo). Sirve de historial y, sobre todo, para que al calcular «lo que se movió en
-- MTR después de contar» la web no cuente sus propios ajustes como si fueran ventas
-- (se excluyen por movimiento_id).
--
-- Permisos: leer, cualquier usuario logueado; cargar, solo un admin (es el único que puede
-- grabar en MTR). Nadie lo edita ni lo borra: se va solo si se borra el inventario.
-- ============================================================

create table if not exists public.inventario_ajustes_mtr (
  id             bigint generated always as identity primary key,
  inventario_id  uuid not null references public.inventarios(id) on delete cascade,
  mtr_id         text not null,          -- V… / P…, como en la planilla de MTR
  deposito_id    integer not null,       -- depósito de MTR
  movimiento_id  bigint,                 -- el movimiento que quedó en MTR (null si no se grabó)
  estado         text not null,          -- ajustado, sin_cambio, pendiente_aprobacion, error…
  contado        integer,                -- total contado que se subió
  cantidad_antes numeric,                -- lo que tenía MTR
  cantidad_nueva numeric,                -- lo que quedó
  diferencia     numeric,
  mensaje        text,
  creado_en      timestamptz not null default now(),
  creado_por     uuid default auth.uid()
);

create index if not exists inventario_ajustes_mtr_inventario
  on public.inventario_ajustes_mtr (inventario_id);

alter table public.inventario_ajustes_mtr enable row level security;

drop policy if exists "inv_ajustes_mtr_leer" on public.inventario_ajustes_mtr;
create policy "inv_ajustes_mtr_leer" on public.inventario_ajustes_mtr
  for select to authenticated using (true);

drop policy if exists "inv_ajustes_mtr_cargar" on public.inventario_ajustes_mtr;
create policy "inv_ajustes_mtr_cargar" on public.inventario_ajustes_mtr
  for insert to authenticated
  with check (public.es_admin() and creado_por is not distinct from auth.uid());

-- Sin políticas de update ni delete: con RLS prendido, nadie puede editar ni borrar.
