-- ============================================================
-- Conteo de inventario: cambiar el nombre de un sector
-- ------------------------------------------------------------
-- Se corre UNA vez, a mano: Supabase → SQL Editor → pegar todo → Run. Es idempotente.
-- Requiere 20261215_inventario_conteo.sql.
--
-- «Cambiar nombre» (vista Conteo, lista «Contado en …») pasa todo lo contado en un sector a
-- otro nombre. Si el sector nuevo ya existe, se juntan: el artículo que está en los dos queda
-- una sola vez, con las cantidades sumadas.
--
-- Mover de sector no cambia el total de ningún artículo, así que NO lo deja pendiente de subir
-- a MTR ni le cambia la fecha de conteo (si ya se subió y se volviera a mandar, pisaría las
-- ventas que hubo en el medio). Para eso la función avisa a los triggers con una marca que
-- dura solo esa transacción (inventario.mover_sector).
-- Al juntar un artículo que estaba en los dos sectores: queda subido solo si las dos partes
-- estaban subidas (si no, falta subir la parte nueva) y con la fecha del conteo más reciente.
--
-- Permisos: security invoker, respeta RLS (cargar/editar/borrar = puede_contar()).
-- ============================================================

-- 1) Reglas de los conteos: igual que antes, salvo cuando las cambia inventario_cambiar_sector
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
    -- Cambio de sector hecho por inventario_cambiar_sector: la función ya dejó fecha y estado
    if coalesce(current_setting('inventario.mover_sector', true), '') = 'si' then
      return new;
    end if;
    if new.cantidad is distinct from old.cantidad or new.sector is distinct from old.sector then
      new.actualizado_en := now();
      new.subido_en := null;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.inv_conteo_borrado()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Al juntar sectores el total del artículo no cambia: no hace falta volver a subirlo
  if coalesce(current_setting('inventario.mover_sector', true), '') = 'si' then
    return old;
  end if;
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

-- 2) Cambiar el nombre de un sector (o juntarlo con otro que ya existe).
--    Devuelve { movidos, sumados }: artículos que cambiaron de sector y los que se sumaron a uno
--    que ya estaba en el sector nuevo.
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
  return jsonb_build_object('movidos', v_movidos, 'sumados', v_sumados);
end;
$$;

revoke all on function public.inventario_cambiar_sector(uuid, text, text) from public, anon;
grant execute on function public.inventario_cambiar_sector(uuid, text, text) to authenticated;
