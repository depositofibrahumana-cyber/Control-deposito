-- ============================================================
-- Conteo de inventario: historial de lo contado
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
-- Requiere 20261215_inventario_conteo.sql y 20261216_inventario_cambiar_sector.sql.
--
-- Lo contado ya quedaba en inventario_conteos dentro de su inventario (terminar un inventario
-- no lo borra), pero ahí está solo lo último: si alguien corrige un casillero, lo vacía o le
-- cambia el nombre al sector, lo anterior se pierde. Desde ahora cada cambio queda anotado en
-- inventario_conteos_historial, más allá de que se haya bajado el Excel o subido a MTR. La vista
-- Conteo («Historial de conteos») lo usa para mostrar, de un artículo, cuánto se contó, en qué
-- sector, quién y cuándo, en el inventario abierto y en los terminados.
--
--   accion     qué pasó                                   sector       cantidad       antes
--   cargado    se contó por primera vez en ese sector     dónde        cuánto         —
--   cambiado   se corrigió la cantidad                    dónde        lo que quedó   cantidad_antes
--   borrado    se vació el casillero                      de dónde     null           cantidad_antes
--   movido     «Cambiar nombre» del sector                nombre nuevo cuánto         sector_antes, cantidad_antes
--   juntado    «Cambiar nombre» a un sector que ya tenía  nombre nuevo lo que se      sector_antes
--              el artículo: se sumó a lo que había                     sumó
--
-- El registro lo escribe solo la base (trigger security definer): nadie lo edita ni lo borra
-- desde la web. Leer, cualquier usuario logueado (como los conteos).
--
-- Además, un inventario terminado ya no se puede cambiar, así lo contado en él queda como
-- estaba. Antes la base lo dejaba aunque la web no lo ofreciera (por ejemplo, alguien con la
-- página abierta desde antes de que se terminara seguía guardando en el inventario viejo).
-- ============================================================

-- 1) Registro de cambios
create table if not exists public.inventario_conteos_historial (
  id             bigint generated always as identity primary key,
  inventario_id  uuid not null,          -- sin FK: el registro queda aunque se borre el inventario
  conteo_id      uuid not null,          -- la fila de inventario_conteos (puede ya no existir)
  mtr_id         text not null,          -- V… / P…, como en la planilla de MTR
  accion         text not null check (accion in ('cargado', 'cambiado', 'borrado', 'movido', 'juntado')),
  sector         text not null,
  cantidad       integer,
  sector_antes   text,
  cantidad_antes integer,
  hecho_por      uuid,                   -- null si se cambió desde el SQL Editor
  hecho_en       timestamptz not null default now()
);

create index if not exists inventario_conteos_historial_articulo
  on public.inventario_conteos_historial (mtr_id, id);
create index if not exists inventario_conteos_historial_inventario
  on public.inventario_conteos_historial (inventario_id);

alter table public.inventario_conteos_historial enable row level security;

drop policy if exists "inv_historial_ver" on public.inventario_conteos_historial;
create policy "inv_historial_ver" on public.inventario_conteos_historial
  for select to authenticated using (true);

-- Sin políticas de insert, update ni delete: con RLS prendido, desde la web nadie puede escribir.
revoke all on table public.inventario_conteos_historial from anon;
revoke insert, update, delete, truncate on table public.inventario_conteos_historial from authenticated;

-- 2) Lo anota la base, después de cada cambio en inventario_conteos.
--    security definer: escribe en el registro sin depender de RLS.
create or replace function public.inv_conteo_historial()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Cambio hecho por inventario_cambiar_sector («Cambiar nombre» del sector)
  v_mover   boolean := coalesce(current_setting('inventario.mover_sector', true), '') = 'si';
  v_destino text := nullif(current_setting('inventario.sector_destino', true), '');
begin
  if tg_op = 'INSERT' then
    insert into public.inventario_conteos_historial
      (inventario_id, conteo_id, mtr_id, accion, sector, cantidad, hecho_por)
    values
      (new.inventario_id, new.id, new.mtr_id, 'cargado', new.sector, new.cantidad,
       coalesce(auth.uid(), new.creado_por));

  elsif tg_op = 'UPDATE' then
    -- Solo cambió el estado de subida a MTR: no es un conteo nuevo
    if new.sector is not distinct from old.sector and new.cantidad is not distinct from old.cantidad then
      return null;
    end if;
    -- Al juntar dos sectores, la suma en el sector que queda ya la anota la fila que se juntó
    if v_mover and new.sector is not distinct from old.sector then
      return null;
    end if;
    insert into public.inventario_conteos_historial
      (inventario_id, conteo_id, mtr_id, accion, sector, cantidad, sector_antes, cantidad_antes, hecho_por)
    values
      (new.inventario_id, new.id, new.mtr_id,
       case when v_mover then 'movido' else 'cambiado' end,
       new.sector, new.cantidad,
       case when new.sector is distinct from old.sector then old.sector end,
       old.cantidad, auth.uid());

  else -- DELETE
    if v_mover then
      -- Se juntó con el mismo artículo en el sector nuevo: lo que tenía se sumó allá
      insert into public.inventario_conteos_historial
        (inventario_id, conteo_id, mtr_id, accion, sector, cantidad, sector_antes, hecho_por)
      values
        (old.inventario_id, old.id, old.mtr_id, 'juntado', coalesce(v_destino, old.sector),
         old.cantidad, old.sector, auth.uid());
    else
      insert into public.inventario_conteos_historial
        (inventario_id, conteo_id, mtr_id, accion, sector, cantidad_antes, hecho_por)
      values
        (old.inventario_id, old.id, old.mtr_id, 'borrado', old.sector, old.cantidad, auth.uid());
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists inv_conteo_historial on public.inventario_conteos;
create trigger inv_conteo_historial
  after insert or update or delete on public.inventario_conteos
  for each row execute function public.inv_conteo_historial();

-- 3) Lo que ya estaba contado antes de instalar esto entra como «cargado», con la fecha de su
--    último cambio y quien lo cargó primero (las correcciones de antes no quedaron guardadas).
insert into public.inventario_conteos_historial
  (inventario_id, conteo_id, mtr_id, accion, sector, cantidad, hecho_por, hecho_en)
select c.inventario_id, c.id, c.mtr_id, 'cargado', c.sector, c.cantidad, c.creado_por, c.actualizado_en
  from public.inventario_conteos c
 where not exists (select 1 from public.inventario_conteos_historial h where h.conteo_id = c.id)
 order by c.actualizado_en, c.id;

-- 4) Un inventario terminado no se cambia: ni cargar, ni corregir, ni borrar lo contado en él.
--    security definer: mira inventarios sin depender de RLS.
--    (Si alguna vez se borra un inventario entero desde el SQL Editor, sus conteos se borran
--    en cascada sin problema: para ese momento el inventario ya no existe.)
create or replace function public.inv_conteo_inventario_abierto()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inventarios uuid[];
begin
  if tg_op = 'INSERT' then
    v_inventarios := array[new.inventario_id];
  elsif tg_op = 'UPDATE' then
    v_inventarios := array[new.inventario_id, old.inventario_id];
  else
    v_inventarios := array[old.inventario_id];
  end if;
  if exists (select 1 from public.inventarios
              where id = any (v_inventarios) and cerrado_en is not null) then
    raise exception 'El inventario ya está terminado: lo contado en él no se puede cambiar'
      using errcode = '55000', hint = 'Recargá la página para ver el inventario abierto.';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists inv_conteo_inventario_abierto on public.inventario_conteos;
create trigger inv_conteo_inventario_abierto
  before insert or update or delete on public.inventario_conteos
  for each row execute function public.inv_conteo_inventario_abierto();

-- 5) Cambiar el nombre de un sector: igual que en 20261216, pero además avisa al registro a qué
--    sector se pasó (inventario.sector_destino), para anotar bien lo que se juntó.
create or replace function public.inventario_cambiar_sector(
  p_inventario uuid,
  p_de         text,
  p_a          text
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_a       text := btrim(regexp_replace(coalesce(p_a, ''), '\s+', ' ', 'g'));
  v_movidos integer := 0;
  v_sumados integer := 0;
begin
  if not public.puede_contar() then
    raise exception 'No tenés permiso para cambiar los conteos' using errcode = '42501';
  end if;
  if v_a = '' then
    raise exception 'Falta el nombre nuevo del sector' using errcode = '22023';
  end if;
  if length(v_a) > 40 then
    raise exception 'El nombre del sector va hasta 40 letras' using errcode = '22023';
  end if;
  if p_de is null or p_de = v_a then
    return jsonb_build_object('movidos', 0, 'sumados', 0);
  end if;

  perform set_config('inventario.mover_sector', 'si', true);
  perform set_config('inventario.sector_destino', v_a, true);

  -- Artículos que ya estaban en el sector nuevo: se suman ahí y se borran del viejo
  with origen as (
    select o.id, o.mtr_id, o.cantidad, o.actualizado_en, o.subido_en, o.subido_cantidad
      from public.inventario_conteos o
     where o.inventario_id = p_inventario
       and o.sector = p_de
       and exists (select 1 from public.inventario_conteos d
                    where d.inventario_id = p_inventario and d.sector = v_a and d.mtr_id = o.mtr_id)
  ), sumados as (
    update public.inventario_conteos d
       set cantidad        = d.cantidad + origen.cantidad,
           actualizado_en  = greatest(d.actualizado_en, origen.actualizado_en),
           subido_en       = case when d.subido_en is not null and origen.subido_en is not null
                                  then greatest(d.subido_en, origen.subido_en) end,
           subido_cantidad = case when d.subido_cantidad is not null and origen.subido_cantidad is not null
                                  then d.subido_cantidad + origen.subido_cantidad end
      from origen
     where d.inventario_id = p_inventario and d.sector = v_a and d.mtr_id = origen.mtr_id
    returning d.id
  )
  delete from public.inventario_conteos o
   using origen
   where o.id = origen.id;
  get diagnostics v_sumados = row_count;

  -- El resto cambia de nombre (conserva fecha y estado de subida)
  update public.inventario_conteos
     set sector = v_a
   where inventario_id = p_inventario
     and sector = p_de;
  get diagnostics v_movidos = row_count;

  perform set_config('inventario.mover_sector', '', true);
  perform set_config('inventario.sector_destino', '', true);
  return jsonb_build_object('movidos', v_movidos, 'sumados', v_sumados);
end;
$$;

revoke all on function public.inventario_cambiar_sector(uuid, text, text) from public, anon;
grant execute on function public.inventario_cambiar_sector(uuid, text, text) to authenticated;
