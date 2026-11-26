-- ============================================================
-- Stock: tipo, depósitos y SKU pasan a texto libre (entraron códigos nuevos)
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
-- Correrlo ANTES de publicar la versión de la app con texto libre: si no, un SKU o
-- un tipo nuevo choca contra las reglas viejas de la base y el registro da error.
-- La versión vieja de la app sigue andando igual con esto aplicado.
--
-- Reemplaza las reglas 2 y 3 de 20261116_stock_movimientos_validaciones.sql:
--   1. SKU: cualquier código, pero no vacío y en mayúsculas sin espacios, que es como
--      lo guarda la app (el buscador busca el SKU exacto y cuenta con eso).
--   2. Tipo: cualquier texto no vacío.
-- Siguen igual: depósitos según el tipo (solo para Ingreso / Retiro / Interdeposito;
-- un tipo nuevo no exige depósitos) y cantidad mayor a 0.
-- Las dos reglas van NOT VALID, como antes: se aplican a lo que se cargue o edite.
-- ============================================================

-- 1) SKU
alter table public.stock_movimientos drop constraint if exists stock_mov_sku_formato;
alter table public.stock_movimientos add constraint stock_mov_sku_formato
  check (sku <> '' and sku = upper(regexp_replace(sku, '\s', '', 'g'))) not valid;

-- 2) Tipo
alter table public.stock_movimientos drop constraint if exists stock_mov_tipo_valido;
alter table public.stock_movimientos add constraint stock_mov_tipo_valido
  check (btrim(tipo) <> '') not valid;
