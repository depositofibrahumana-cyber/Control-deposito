-- ============================================================
-- Poder borrar usuarios sin perder el historial
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
--
-- Problema: Administración → borrar usuario daba "Database error deleting user".
-- Dos tablas apuntaban a auth.users con ON DELETE NO ACTION, así que Postgres
-- rechazaba borrar cualquier cuenta que tuviera filas en ellas:
--   - audit_logs.user_id         (todas las cuentas tienen registros de auditoría)
--   - stock_movimientos.creado_por (quien cargó movimientos)
--
-- Solución:
--   - audit_logs: se quita la FK. El log conserva el id de quien hizo cada acción
--     aunque la cuenta ya no exista (es un registro histórico, no se debe borrar).
--   - stock_movimientos: ON DELETE SET NULL. Los movimientos quedan (el stock no
--     cambia) y siguen mostrando quién los cargó gracias a creado_por_email.
--     Sin dueño, solo un admin puede eliminarlos.
-- ============================================================

alter table public.audit_logs
  drop constraint if exists audit_logs_user_id_fkey;

alter table public.stock_movimientos
  drop constraint if exists stock_movimientos_creado_por_fkey;

alter table public.stock_movimientos
  add constraint stock_movimientos_creado_por_fkey
  foreign key (creado_por) references auth.users (id) on delete set null;
