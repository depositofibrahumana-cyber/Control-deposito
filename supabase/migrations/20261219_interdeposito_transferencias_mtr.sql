-- ============================================================
-- Interdepósitos → transferencias entre depósitos de MTR
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
-- Requiere 20261215_inventario_conteo.sql (tabla inventario_articulos) y
-- 20261114_stock_movimientos_autor_y_borrado.sql (función es_admin).
--
-- Un interdepósito entre dos depósitos que están en MTR pasa a MTR como una transferencia
-- (TR-AAAA-NNNN, la misma de «Pasar entre depósitos»). La manda la Edge Function mtr-stock
-- (acción «transferir») apenas se registra. Para eso:
--   1. stock_depositos_mtr: qué depósito de MTR es cada depósito de la web.
--   2. Columnas mtr_* en stock_movimientos: el artículo de MTR (ID de la planilla, V…/P…) y
--      cómo le fue al pasarlo.
--   3. Trigger stock_mov_mtr:
--      - un interdepósito NUEVO entre depósitos de MTR exige el artículo de MTR (de ese código,
--        que lleve stock) y queda «pendiente» de pasar;
--      - uno que ya pasó a MTR no se puede cambiar en lo que mueve stock (tipo, SKU, artículo,
--        cantidad, depósitos): se corrige cargando otro interdepósito al revés;
--      - uno que se está pasando, o que no se sabe si llegó (se cortó la respuesta), tampoco
--        hasta reintentarlo.
--   4. Trigger stock_mov_mtr_borrar: lo que ya pasó a MTR (o se está pasando) solo lo borra un
--      admin (lo necesita «Reiniciar stock»; la web no ofrece borrarlo de a uno).
-- Los movimientos de antes quedan como estaban (mtr_estado null): no se mandan a MTR.
--
-- mtr_estado:
--   null         no va a MTR (otro tipo, un depósito que no está en MTR, o es de antes)
--   pendiente    falta pasarlo
--   enviando     la función lo está mandando
--   error        no pasó (mtr_mensaje dice por qué). Con mtr_referencia = no se sabe si llegó:
--                al reintentar, la función le pregunta a MTR por esa referencia antes de mandar
--   en_transito  pasó y quedó en tránsito (si en MTR está apagado recibir en un paso)
--   recibida     pasó y entró al destino
--   cancelada    la transferencia se canceló en MTR
-- ============================================================

-- 1) Depósitos de la web que están en MTR
create table if not exists public.stock_depositos_mtr (
  nombre       text primary key,          -- como se escribe en la web: 'Gaona 3735'
  deposito_id  integer not null unique,   -- el de MTR
  nombre_mtr   text not null              -- cómo se llama en MTR (solo para leerlo)
);

alter table public.stock_depositos_mtr enable row level security;

drop policy if exists "stock_depositos_mtr_leer" on public.stock_depositos_mtr;
create policy "stock_depositos_mtr_leer" on public.stock_depositos_mtr
  for select to authenticated using (true);
-- Sin políticas de escritura: se cambia desde el SQL Editor.

insert into public.stock_depositos_mtr (nombre, deposito_id, nombre_mtr) values
  ('Gaona 3735', 21, 'Gaona'),
  ('Concordia 926', 6, 'Depósito principal')
on conflict (nombre) do update
  set deposito_id = excluded.deposito_id, nombre_mtr = excluded.nombre_mtr;

-- 2) Columnas en stock_movimientos
alter table public.stock_movimientos
  add column if not exists mtr_id                   text,        -- V… / P…, como en la planilla de MTR
  add column if not exists mtr_estado               text,
  add column if not exists mtr_referencia           text,        -- la que se mandó a MTR (sirve para no mandarlo dos veces)
  add column if not exists mtr_transferencia_id     integer,
  add column if not exists mtr_transferencia_numero text,        -- TR-AAAA-NNNN
  add column if not exists mtr_mensaje              text,
  add column if not exists mtr_actualizado_en       timestamptz;

alter table public.stock_movimientos drop constraint if exists stock_mov_mtr_estado_valido;
alter table public.stock_movimientos add constraint stock_mov_mtr_estado_valido
  check (mtr_estado is null or mtr_estado in
    ('pendiente', 'enviando', 'error', 'en_transito', 'recibida', 'cancelada'));

-- Para el aviso «no pasaron a MTR» de la vista Stock
create index if not exists stock_mov_mtr_sin_pasar
  on public.stock_movimientos (mtr_estado)
  where mtr_estado in ('pendiente', 'enviando', 'error');

-- Para comparar como la web (claveTexto en app.js): sin tildes, mayúsculas ni espacios
create or replace function public.stock_clave_texto(t text)
returns text
language sql
immutable
as $$
  select lower(regexp_replace(translate(coalesce(t, ''),
    'ÁÀÄÂÉÈËÊÍÌÏÎÓÒÖÔÚÙÜÛÑáàäâéèëêíìïîóòöôúùüûñ',
    'AAAAEEEEIIIIOOOOUUUUNaaaaeeeeiiiioooouuuun'), '\s', '', 'g'));
$$;

-- El depósito de MTR de un depósito de la web (null si no está en MTR)
create or replace function public.stock_deposito_mtr(p_nombre text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select deposito_id from public.stock_depositos_mtr
   where public.stock_clave_texto(nombre) = public.stock_clave_texto(p_nombre)
   limit 1;
$$;

-- 3) Reglas al cargar y al editar
create or replace function public.stock_mov_mtr()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cambia  boolean := false;
  v_origen  integer;
  v_destino integer;
  v_art     record;
begin
  if tg_op = 'UPDATE' then
    -- ¿Cambió algo de lo que mueve stock?
    v_cambia := new.tipo is distinct from old.tipo
             or new.sku is distinct from old.sku
             or new.cantidad is distinct from old.cantidad
             or new.deposito_origen is distinct from old.deposito_origen
             or new.deposito_destino is distinct from old.deposito_destino
             or new.mtr_id is distinct from old.mtr_id;

    -- Ya pasó a MTR: eso no se toca (ni a qué transferencia fue)
    if old.mtr_transferencia_id is not null then
      if v_cambia or new.mtr_transferencia_id is distinct from old.mtr_transferencia_id then
        raise exception 'Este interdepósito ya pasó a MTR (%). Para corregirlo, cargá otro interdepósito al revés.',
          coalesce(old.mtr_transferencia_numero, 'transferencia ' || old.mtr_transferencia_id);
      end if;
      return new;
    end if;

    -- De antes de la conexión con MTR, o que no iba a MTR: sigue sin ir
    if old.mtr_estado is null then
      new.mtr_id := null;
      new.mtr_estado := null;
      new.mtr_referencia := null;
      new.mtr_transferencia_id := null;
      new.mtr_transferencia_numero := null;
      new.mtr_mensaje := null;
      new.mtr_actualizado_en := null;
      return new;
    end if;

    -- Solo cambia cómo le fue al pasarlo (lo escribe la función mtr-stock)
    if not v_cambia then
      return new;
    end if;

    if old.mtr_estado = 'enviando' or old.mtr_referencia is not null then
      raise exception 'Este interdepósito se está pasando a MTR o no se sabe si llegó: tocá «Reintentar» antes de cambiarlo.';
    end if;
  end if;

  -- Movimiento nuevo, o corregido antes de pasar a MTR: ¿va a MTR?
  v_origen := public.stock_deposito_mtr(new.deposito_origen);
  v_destino := public.stock_deposito_mtr(new.deposito_destino);
  if public.stock_clave_texto(new.tipo) <> 'interdeposito'
     or v_origen is null or v_destino is null or v_origen = v_destino then
    new.mtr_id := null;
    new.mtr_estado := null;
    new.mtr_referencia := null;
    new.mtr_transferencia_id := null;
    new.mtr_transferencia_numero := null;
    new.mtr_mensaje := null;
    new.mtr_actualizado_en := null;
    return new;
  end if;

  -- Va a MTR: el artículo tiene que ser del catálogo de MTR y de ese código
  if coalesce(new.mtr_id, '') = '' then
    raise exception 'Falta elegir el artículo de MTR de %. Si la página estaba abierta desde antes, recargala.', new.sku;
  end if;
  select codigo, sku, lleva_stock into v_art
    from public.inventario_articulos where mtr_id = new.mtr_id;
  if not found then
    raise exception 'El artículo % no está en el catálogo de MTR.', new.mtr_id;
  end if;
  if not v_art.lleva_stock then
    raise exception '% es un kit o no lleva stock en MTR: cargá sus artículos por separado.', new.sku;
  end if;
  -- Como el SKU de la web: en mayúsculas y sin espacios
  if upper(regexp_replace(coalesce(v_art.codigo, ''), '\s', '', 'g')) <> new.sku
     and upper(regexp_replace(coalesce(v_art.sku, ''), '\s', '', 'g')) <> new.sku then
    raise exception 'El artículo de MTR elegido (%) no es del código %.', new.mtr_id, new.sku;
  end if;

  new.mtr_estado := 'pendiente';
  new.mtr_referencia := null;
  new.mtr_transferencia_id := null;
  new.mtr_transferencia_numero := null;
  new.mtr_mensaje := null;
  new.mtr_actualizado_en := now();
  return new;
end;
$$;

drop trigger if exists stock_mov_mtr on public.stock_movimientos;
create trigger stock_mov_mtr
  before insert or update on public.stock_movimientos
  for each row execute function public.stock_mov_mtr();

-- 4) Borrar lo que ya pasó a MTR (o se está pasando): solo un admin
create or replace function public.stock_mov_mtr_borrar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.es_admin() then
    return old;
  end if;
  if old.mtr_transferencia_id is not null then
    raise exception 'Este interdepósito ya pasó a MTR (%): no se puede eliminar. Para deshacerlo, cargá otro interdepósito al revés.',
      coalesce(old.mtr_transferencia_numero, 'transferencia ' || old.mtr_transferencia_id);
  end if;
  if old.mtr_estado = 'enviando' or old.mtr_referencia is not null then
    raise exception 'Este interdepósito se está pasando a MTR o no se sabe si llegó: tocá «Reintentar» antes de eliminarlo.';
  end if;
  return old;
end;
$$;

drop trigger if exists stock_mov_mtr_borrar on public.stock_movimientos;
create trigger stock_mov_mtr_borrar
  before delete on public.stock_movimientos
  for each row execute function public.stock_mov_mtr_borrar();
