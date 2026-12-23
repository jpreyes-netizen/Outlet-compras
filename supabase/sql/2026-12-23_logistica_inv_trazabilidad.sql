-- ═══════════════════════════════════════════════════════════════════
-- Inventario · paquete 3: trazabilidad, embalaje, plan por fecha y avisos
-- Outlet de Puertas · 23-12-2026  (F6, F8, F9, F11 y F12)
--
-- Requiere antes 2026-12-15_logistica_inv_cerrado_director.sql
-- (usa fn_inv_es_director). Si falta, este archivo se detiene sin cambiar nada.
--
-- 1. log_inv_cambios_cantidad: todo cambio de la cantidad final hecho después del
--    conteo, con el valor anterior, el nuevo, quién y cuándo. Solo escribe la base.
-- 2. Cerrado, nadie cambia cantidades. Reabrir es del Director de Operaciones y no
--    se puede si el ajuste ya está registrado en BSALE.
-- 3. inv_embalaje: unidades por caja y por pallet de cada SKU.
-- 4. log_plan_inventarios suma tipo y horario (calendario por fecha exacta).
-- 5. v_log_cat_riesgo: un cíclico parcial no marca la categoría como contada.
-- 6. fn_inv_avisos_conteo: correo a las 21:00 si un conteo sigue abierto y a las
--    09:00 si quedó sin cerrar. Va al responsable, al Director y a los correos de
--    Configuración → Reglas de inventario.
--
-- Es aditivo: la versión publicada funciona igual con o sin este archivo.
-- Vuelta atrás: 2026-12-23_logistica_inv_trazabilidad_rollback.sql
-- ═══════════════════════════════════════════════════════════════════
begin;

do $$
begin
  if to_regprocedure('public.fn_inv_es_director()') is null then
    raise exception 'Falta aplicar antes 2026-12-15_logistica_inv_cerrado_director.sql';
  end if;
end
$$;

-- ── 1. Cambios de la cantidad final después del conteo ─────────────
create table if not exists public.log_inv_cambios_cantidad (
  id            bigint generated always as identity primary key,
  inventario_id text        not null,
  detalle_id    uuid        not null,
  sku           text,
  producto      text,
  antes         numeric,
  despues       numeric,
  estado        text,
  usuario_id    text,
  usuario       text,
  at            timestamptz not null default now()
);
create index if not exists log_inv_cambios_cantidad_inv on public.log_inv_cambios_cantidad (inventario_id, at desc);
alter table public.log_inv_cambios_cantidad enable row level security;
revoke all on public.log_inv_cambios_cantidad from anon, authenticated;
grant select on public.log_inv_cambios_cantidad to authenticated;
drop policy if exists inv_cambios_leer on public.log_inv_cambios_cantidad;
create policy inv_cambios_leer on public.log_inv_cambios_cantidad for select to authenticated using (true);

create or replace function public.fn_inv_cambio_cantidad()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_estado text;
  v_hist   boolean;
  v_usr_id text;
  v_usr_nm text;
begin
  if new.stock_fisico is not distinct from old.stock_fisico then
    return new;
  end if;
  select c.estado::text, coalesce(c.es_historico, false) into v_estado, v_hist
    from public.log_inv_cabeceras c where c.id = new.inventario_id;
  if v_hist then
    return new;
  end if;
  if v_estado = 'CERRADO' and auth.uid() is not null then
    raise exception 'El inventario % está cerrado: sus cantidades no se cambian. Para corregirlo, el Director de Operaciones lo reabre.', new.inventario_id
      using errcode = 'check_violation';
  end if;
  -- El paso a Conciliación fija las cantidades mientras el documento sigue En Conteo:
  -- eso no es un cambio. Desde ahí, todo lo que cambie queda registrado.
  if v_estado in ('CONCILIACION', 'EN_AUDITORIA', 'CERRADO') then
    select u.id, u.nombre into v_usr_id, v_usr_nm
      from public.usuarios u where u.auth_uid = auth.uid() order by u.activo desc nulls last limit 1;
    insert into public.log_inv_cambios_cantidad (inventario_id, detalle_id, sku, producto, antes, despues, estado, usuario_id, usuario)
    values (new.inventario_id, new.id, new.sku, new.producto, old.stock_fisico, new.stock_fisico, v_estado, v_usr_id, coalesce(v_usr_nm, 'Sistema'));
  end if;
  return new;
end
$$;
revoke all on function public.fn_inv_cambio_cantidad() from public, anon, authenticated;

drop trigger if exists tg_inv_cambio_cantidad on public.log_inv_detalles;
create trigger tg_inv_cambio_cantidad
  before update of stock_fisico on public.log_inv_detalles
  for each row execute function public.fn_inv_cambio_cantidad();

-- ── 2. Reabrir un cerrado: solo el Director y sin ajuste en BSALE ──
create or replace function public.fn_inv_guardia_reapertura()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Anular y restaurar tienen su propia función (fn_inv_anular / fn_inv_restaurar)
  if old.estado::text = 'CERRADO' and new.estado::text not in ('CERRADO', 'ANULADO') and auth.uid() is not null then
    if not public.fn_inv_es_director() then
      raise exception 'Un inventario cerrado solo lo reabre el Director de Operaciones.' using errcode = 'check_violation';
    end if;
    if old.ajuste_doc_url is not null or old.consumo_doc_url is not null or old.consumo_bsale_id is not null
       or nullif(btrim(coalesce(old.ajuste_folio_bsale, '')), '') is not null then
      raise exception 'El ajuste de % ya está registrado en BSALE. Pide una auditoría de los productos: se ajusta solo la diferencia.', old.id
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end
$$;

drop trigger if exists tg_inv_guardia_reapertura on public.log_inv_cabeceras;
create trigger tg_inv_guardia_reapertura
  before update of estado on public.log_inv_cabeceras
  for each row execute function public.fn_inv_guardia_reapertura();

-- ── 3. Unidades por caja y por pallet ──────────────────────────────
create table if not exists public.inv_embalaje (
  sku             text primary key,
  u_caja          numeric check (u_caja > 0),
  u_pallet        numeric check (u_pallet > 0),
  actualizado_por text,
  actualizado_at  timestamptz not null default now(),
  constraint inv_embalaje_sku_mayuscula check (sku = upper(btrim(sku)) and sku <> '')
);
alter table public.inv_embalaje enable row level security;
revoke all on public.inv_embalaje from anon;
drop policy if exists inv_embalaje_leer on public.inv_embalaje;
create policy inv_embalaje_leer on public.inv_embalaje for select to authenticated using (true);
drop policy if exists inv_embalaje_escribir on public.inv_embalaje;
create policy inv_embalaje_escribir on public.inv_embalaje for all to authenticated
  using ((select public.fn_log_es_admin())) with check ((select public.fn_log_es_admin()));

-- ── 4. Plan por fecha exacta ───────────────────────────────────────
alter table public.log_plan_inventarios add column if not exists tipo text;
alter table public.log_plan_inventarios add column if not exists horario text;
comment on column public.log_plan_inventarios.tipo is 'CICLICO (o vacío), GENERAL, MUESTRA o RECONTEO';
comment on column public.log_plan_inventarios.horario is 'Horario del conteo, en texto: 18:30 a 20:30';

-- ── 5. Riesgo por categoría: los parciales no cuentan como inventario ──
create or replace view public.v_log_cat_riesgo with (security_invoker = on) as
with hist as (
  select c.sucursal_codigo,
         d.tipo_producto as categoria,
         max(coalesce(c.fecha_ejecucion_real, c.fecha_planificada)) as ultimo_inv,
         count(*) filter (where d.stock_fisico is not null) as lineas,
         count(*) filter (where d.stock_fisico is not null and d.diferencia = 0::numeric) as cuadran,
         coalesce(sum(abs(d.diferencia * coalesce(d.costo_unitario, 0::numeric))) filter (where d.stock_fisico is not null), 0::numeric) as desc_abs_clp
    from public.log_inv_detalles d
    join public.log_inv_cabeceras c on c.id::text = d.inventario_id::text
   where c.estado::text = 'CERRADO'::text and not c.es_prueba and d.tipo_producto is not null
     and coalesce(c.toma -> 'alcance' ->> 'tipo', '') <> 'PARCIAL'
   group by c.sucursal_codigo, d.tipo_producto
)
select k.sucursal_codigo,
       k.categoria,
       h.ultimo_inv,
       case when h.ultimo_inv is null then null::integer else current_date - h.ultimo_inv end as dias_sin_inventario,
       case when coalesce(h.lineas, 0::bigint) = 0 then null::numeric
            else round(100.0 * h.cuadran::numeric / h.lineas::numeric, 1) end as eri_historico,
       round(coalesce(h.desc_abs_clp, 0::numeric)) as descuadre_hist_clp,
       coalesce(e.dias_pendiente, 0) as dias_observada,
       coalesce(e.puntos_observados, array[]::text[]) as puntos_observados,
       e.ultima_revision,
       least(100::numeric, greatest(0::numeric, (least(40, coalesce(e.dias_pendiente, 0) * 5 +
         case when coalesce(array_length(e.puntos_observados, 1), 0) >= 3 then 10 else 0 end)
         + least(30, coalesce(current_date - h.ultimo_inv, 180) / 6))::numeric
         + least(30::numeric,
             case when coalesce(h.lineas, 0::bigint) = 0 then 15::numeric
                  else (100::numeric - 100.0 * h.cuadran::numeric / h.lineas::numeric) * 0.4 end)))::integer as indice_riesgo
  from public.log_bit_check_categorias k
  left join hist h on h.sucursal_codigo = k.sucursal_codigo and h.categoria = k.categoria
  left join public.v_log_bit_cat_estado e on e.sucursal_codigo = k.sucursal_codigo and e.categoria = k.categoria and e.pendiente
 where k.activo;

-- ── 6. Avisos por correo ───────────────────────────────────────────
-- Para ver qué enviaría, sin enviar:
--   select * from public.fn_inv_avisos_conteo('2026-12-29 21:00-03', false);
create or replace function public.fn_inv_avisos_conteo(p_ahora timestamptz default now(), p_enviar boolean default true)
returns table (inventario text, asunto text, correo text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_local  timestamp := p_ahora at time zone 'America/Santiago';
  v_hora   integer   := extract(hour from v_local);
  v_hoy    date      := v_local::date;
  v_dir    text      := (select nullif(btrim(valor), '') from public.config_sistema where clave = 'log_inv_director_id');
  v_reglas jsonb;
  v_asunto text;
  v_texto  text;
  r        record;
  d        record;
begin
  if v_hora not in (9, 21) then
    return;
  end if;
  -- El aviso de la mañana no sale en domingo ni en días en que la empresa no opera
  if v_hora = 9 and (extract(isodow from v_hoy) = 7
     or exists (select 1 from public.feriados f where f.fecha = v_hoy and f.opera = false)) then
    return;
  end if;
  begin
    v_reglas := (select valor from public.config_sistema where clave = 'log_inv_reglas')::jsonb;
  exception when others then
    v_reglas := null;
  end;

  for r in
    select x.* from (
      select c.id::text as id, coalesce(c.sucursal_nombre, c.sucursal_codigo) as bodega, c.estado::text as estado, c.supervisor_id,
             coalesce((c.fecha_en_conteo at time zone 'America/Santiago')::date, c.fecha_inicio_conteo, (c.created_at at time zone 'America/Santiago')::date) as dia
        from public.log_inv_cabeceras c
       where c.estado::text in ('EN_CONTEO', 'CONCILIACION', 'EN_AUDITORIA')
         and not coalesce(c.es_prueba, false) and not coalesce(c.es_historico, false)) x
     where (v_hora = 21 and x.estado = 'EN_CONTEO' and x.dia = v_hoy) or (v_hora = 9 and x.dia < v_hoy)
     order by x.id
  loop
    if v_hora = 21 then
      v_asunto := format('%s sigue en conteo a las 21:00', r.id);
      v_texto  := format('%s: el conteo empezó hoy y todavía no pasa a Conciliación.', r.bodega);
    else
      v_asunto := format('%s sigue sin cerrar', r.id);
      v_texto  := format('%s: se contó el %s y está en %s. Hasta que se cierre, el stock del ERP no se ajusta.', r.bodega, to_char(r.dia, 'DD-MM-YYYY'),
                    case r.estado when 'EN_CONTEO' then 'Conteo' when 'CONCILIACION' then 'Conciliación' else 'Auditoría' end);
    end if;
    for d in
      select distinct on (lower(btrim(t.c))) lower(btrim(t.c)) as c, t.n from (
        select u.correo as c, u.nombre as n from public.usuarios u where coalesce(u.activo, true) and u.id in (r.supervisor_id, v_dir)
        union all
        select e.v, null from jsonb_array_elements_text(case when jsonb_typeof(v_reglas #> '{avisos,correos}') = 'array' then v_reglas #> '{avisos,correos}' else '[]'::jsonb end) as e(v)
      ) t where t.c like '%_@_%' order by lower(btrim(t.c)), t.n nulls last
    loop
      -- Una sola vez por documento, aviso y persona cada 12 horas
      if p_enviar then
        continue when exists (select 1 from public.notificaciones n where n.accion = 'inventario' and n.asunto = v_asunto and n.destino_correo = d.c and n.created_at > p_ahora - interval '12 hours');
        insert into public.notificaciones (tipo, destino_correo, destino_nombre, asunto, mensaje, accion, usuario)
        values ('Email', d.c, d.n, v_asunto, v_texto, 'inventario', 'Sistema');
      end if;
      inventario := r.id; asunto := v_asunto; correo := d.c;
      return next;
    end loop;
  end loop;
end
$$;
revoke all on function public.fn_inv_avisos_conteo(timestamptz, boolean) from public, anon, authenticated;

-- 21:00 y 09:00 de Chile caen en 0 y 12 UTC (verano) o 1 y 13 UTC (invierno): la función decide
select cron.schedule('inv-avisos-conteo', '0 0,1,12,13 * * *', $$select public.fn_inv_avisos_conteo()$$);

commit;
