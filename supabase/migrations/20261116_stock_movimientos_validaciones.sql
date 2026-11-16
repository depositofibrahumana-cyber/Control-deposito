-- ============================================================
-- Stock: la base también exige el formato correcto de cada movimiento
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
-- Correrlo DESPUÉS de publicar la versión de la app que valida estos campos: si no,
-- quien tenga abierta la versión vieja ve un error de la base al cargar un SKU mal.
--
-- La app ya valida todo esto en el formulario; acá se repite en la base para que
-- tampoco se pueda cargar mal por fuera de la app (API o versión vieja en caché).
--
-- Qué hace:
--   1. Pasa a mayúsculas (y sin espacios) los SKU ya cargados: "Fit0135" → "FIT0135".
--   2. SKU: "FIT" + 4 números.
--   3. Tipo: Ingreso, Interdeposito o Retiro.
--   4. Depósitos según el tipo: Ingreso pide destino, Retiro pide origen,
--      Interdepósito pide los dos y distintos (vacío = no aplica).
--   5. Cantidad mayor a 0.
-- Las reglas 2–5 van NOT VALID: se aplican a todo lo que se cargue o edite de ahora
-- en más, sin frenar la migración por algún movimiento viejo que no las cumpla.
-- ============================================================

-- 1) SKUs ya cargados al formato correcto
update public.stock_movimientos
   set sku = upper(regexp_replace(sku, '\s', '', 'g'))
 where sku is distinct from upper(regexp_replace(sku, '\s', '', 'g'));

-- 2) SKU
alter table public.stock_movimientos drop constraint if exists stock_mov_sku_formato;
alter table public.stock_movimientos add constraint stock_mov_sku_formato
  check (sku ~ '^FIT[0-9]{4}$') not valid;

-- 3) Tipo
alter table public.stock_movimientos drop constraint if exists stock_mov_tipo_valido;
alter table public.stock_movimientos add constraint stock_mov_tipo_valido
  check (tipo in ('Ingreso', 'Interdeposito', 'Retiro')) not valid;

-- 4) Depósitos según el tipo
alter table public.stock_movimientos drop constraint if exists stock_mov_depositos_por_tipo;
alter table public.stock_movimientos add constraint stock_mov_depositos_por_tipo
  check (
    case tipo
      when 'Ingreso'       then coalesce(deposito_destino, '') <> ''
      when 'Retiro'        then coalesce(deposito_origen, '')  <> ''
      when 'Interdeposito' then coalesce(deposito_origen, '')  <> ''
                            and coalesce(deposito_destino, '') <> ''
                            and deposito_origen <> deposito_destino
      else true
    end
  ) not valid;

-- 5) Cantidad
alter table public.stock_movimientos drop constraint if exists stock_mov_cantidad_positiva;
alter table public.stock_movimientos add constraint stock_mov_cantidad_positiva
  check (cantidad > 0) not valid;
