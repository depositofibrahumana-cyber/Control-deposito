-- ============================================================
-- Historial de pedidos por día (gráfico "Pedidos por día" del dashboard)
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
--
-- Los envíos se cuentan en vivo desde Drive (Edge Function conteo-envios-drive) y no
-- quedaban guardados. Desde ahora la función guarda acá el conteo de cada fecha que
-- cuenta (una fila por fecha, se pisa con el último conteo). La app solo LEE:
-- escribe únicamente la función, con la service role key (sin política de escritura).
-- ============================================================

create table if not exists public.envios_diarios (
  fecha          date primary key,
  flex           integer not null default 0,
  turbo          integer not null default 0,
  manuales       integer not null default 0,
  colecta        integer not null default 0,
  transporte     integer not null default 0,
  local          integer not null default 0,
  andreani       integer not null default 0,
  total          integer generated always as
                   (flex + turbo + manuales + colecta + transporte + local + andreani) stored,
  actualizado_en timestamptz not null default now()
);

alter table public.envios_diarios enable row level security;

drop policy if exists "Leer envios diarios (autenticados)" on public.envios_diarios;
create policy "Leer envios diarios (autenticados)" on public.envios_diarios
  for select to authenticated using (true);

-- Totales por período para el gráfico: p_agrupar = 'day' | 'month' | 'year'.
-- "dias" = días con al menos un envío (para el promedio diario).
create or replace function public.envios_resumen(
  p_agrupar text,
  p_desde   date default null,
  p_hasta   date default null
)
returns table (
  periodo date, dias integer,
  flex bigint, turbo bigint, manuales bigint, colecta bigint,
  transporte bigint, local bigint, andreani bigint, total bigint
)
language sql stable security invoker set search_path = public
as $$
  select date_trunc(p_agrupar, e.fecha::timestamp)::date,
         (count(*) filter (where e.total > 0))::integer,
         sum(e.flex), sum(e.turbo), sum(e.manuales), sum(e.colecta),
         sum(e.transporte), sum(e.local), sum(e.andreani), sum(e.total)
    from public.envios_diarios e
   where (p_desde is null or e.fecha >= p_desde)
     and (p_hasta is null or e.fecha <= p_hasta)
   group by 1
   order by 1;
$$;

revoke all on function public.envios_resumen(text, date, date) from public, anon;
grant execute on function public.envios_resumen(text, date, date) to authenticated;
