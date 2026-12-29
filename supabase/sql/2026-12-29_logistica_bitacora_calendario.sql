-- ════════════════════════════════════════════════════════════════════════════
-- 2026-12-29 · Logística · Bitácora diaria: días de operación, plazo, justificación
-- y envío sin depender de las validaciones de Personas
--
-- Pedido del Director de Operaciones (29-12-2026), requerimientos 1, 2, 3, 5 y 7 (a y b).
-- Decisiones de la gerencia (29-12-2026): el cierre diario de Comercial conserva su
-- bloqueo; el 31-12 cuenta como día de operación.
--
-- Qué cambia
--   1. Día obligatorio = la bodega opera ese día según la planificación (semana publicada
--      con gente en turno). Feriado irrenunciable y «Día sin operación» no cuentan. Una
--      semana sin publicar usa el horario habitual del centro.
--   2. Un día se puede justificar (excluir o contar fuera de plazo) con motivo y comentario.
--      Solo administración de Logística. Queda quién y cuándo; nada se borra.
--   3. La bitácora se envía aunque haya horas extra sin decidir o alguien sin aprobador.
--      Queda como desvío y se cierra solo cuando se resuelve. Control diario de aprobadores.
--   5. Plazo: 12:00 del día de operación siguiente. Hora y fecha de inicio en una tabla.
--   7. La vista de cumplimiento entrega todo lo que necesita el Excel de respaldo.
--
-- Rige para bitácoras desde bitacora_calendario_desde (01-12-2026). Octubre y noviembre
-- quedan con la regla anterior: no se recalculan.
--
-- No toca datos de bitácoras ni carga justificaciones. Se puede correr dos veces.
-- Vuelta atrás: 2026-12-29_logistica_bitacora_calendario_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

insert into public.config_sistema (clave, valor, descripcion) values
  ('bitacora_calendario_desde', '2026-12-01',
   'Desde esta fecha los días obligatorios de la bitácora salen de la planificación de turnos y no de lunes a sábado fijo')
on conflict (clave) do nothing;

-- ── 1 · Plazo de envío (requerimiento 5) ─────────────────────────────────────
-- Una fila por cambio de regla: cada bitácora se mide con el plazo vigente en su fecha.
create table if not exists public.log_bit_plazos (
  desde         date primary key,
  hora          time not null,
  dia           text not null default 'OPERACION' check (dia in ('OPERACION', 'CALENDARIO')),
  creado_por    text,
  creado_nombre text,
  created_at    timestamptz not null default now()
);
comment on table public.log_bit_plazos is
  'Plazo de envío de la bitácora por vigencia. OPERACION = día de operación siguiente de esa bodega; CALENDARIO = día siguiente.';

insert into public.log_bit_plazos (desde, hora, dia, creado_nombre) values
  (date '2026-10-01', coalesce((select valor from public.config_sistema where clave = 'bitacora_plazo_hora'), '09:00')::time, 'CALENDARIO', 'Regla anterior'),
  (date '2026-12-01', time '12:00', 'OPERACION', 'Requerimiento 5 del 29-12-2026')
on conflict (desde) do nothing;

alter table public.log_bit_plazos enable row level security;
drop policy if exists log_bit_plazos_leer on public.log_bit_plazos;
create policy log_bit_plazos_leer on public.log_bit_plazos for select to authenticated using (true);
revoke all on public.log_bit_plazos from anon, authenticated;
grant select on public.log_bit_plazos to authenticated;
grant all on public.log_bit_plazos to service_role;

-- ── 2 · Justificación de un día (requerimiento 2) ────────────────────────────
alter table public.log_bit_excepciones
  add column if not exists tipo           text not null default 'OTRO',
  add column if not exists resultado      text not null default 'EXCLUIR',
  add column if not exists comentario     text,
  add column if not exists creado_nombre  text,
  add column if not exists activo         boolean not null default true,
  add column if not exists anulado_por    text,
  add column if not exists anulado_nombre text,
  add column if not exists anulado_at     timestamptz,
  add column if not exists anulado_motivo text;

alter table public.log_bit_excepciones drop constraint if exists log_bit_exc_tipo_chk;
alter table public.log_bit_excepciones add constraint log_bit_exc_tipo_chk
  check (tipo in ('BLOQUEO_SISTEMA', 'SIN_OPERACION', 'AUSENCIA_SIN_SUBROGANTE', 'OTRO'));
alter table public.log_bit_excepciones drop constraint if exists log_bit_exc_resultado_chk;
alter table public.log_bit_excepciones add constraint log_bit_exc_resultado_chk
  check (resultado in ('EXCLUIR', 'FUERA_DE_PLAZO')
         and (tipo <> 'SIN_OPERACION' or resultado = 'EXCLUIR')
         and (tipo <> 'AUSENCIA_SIN_SUBROGANTE' or resultado = 'FUERA_DE_PLAZO'));
create unique index if not exists ux_log_bit_exc_activa
  on public.log_bit_excepciones (fecha, coalesce(sucursal_codigo, '*')) where activo;
comment on table public.log_bit_excepciones is
  'Días de bitácora justificados. Se escribe solo con fn_log_bit_justificar y fn_log_bit_justificacion_anular; una anulación conserva la fila.';

-- Antes cualquier usuario podía escribir aquí: ahora se lee, y se escribe por función.
alter table public.log_bit_excepciones enable row level security;
drop policy if exists allow_all on public.log_bit_excepciones;
drop policy if exists log_bit_exc_leer on public.log_bit_excepciones;
create policy log_bit_exc_leer on public.log_bit_excepciones for select to authenticated using (true);
revoke all on public.log_bit_excepciones from anon, authenticated;
grant select on public.log_bit_excepciones to authenticated;

-- ── 3 · Calendario de operación por bodega (requerimientos 1 y 5) ────────────
-- Se guarda calculado para que ninguna pantalla tenga que abrir los documentos de la
-- planificación, y porque no todos los usuarios pueden leerlos.
create table if not exists public.log_bit_calendario (
  sucursal_codigo text not null references public.log_sucursales (codigo),
  fecha           date not null,
  opera           boolean not null,
  codigo          text not null check (codigo in ('TURNOS', 'HABITUAL', 'SIN_OPERACION', 'FERIADO', 'DOMINGO', 'SIN_TURNOS', 'SIN_JORNADA', 'JUSTIFICADO')),
  motivo          text,
  fuente          text not null check (fuente in ('PLANIFICADOR', 'CALENDARIO', 'JUSTIFICACION')),
  personas        integer,
  plazo_local     timestamp not null,
  actualizado_at  timestamptz not null default now(),
  primary key (sucursal_codigo, fecha)
);
comment on table public.log_bit_calendario is
  'Qué días opera cada bodega y hasta cuándo se envía su bitácora. Lo mantiene fn_log_bit_calendario_refrescar desde la planificación.';
alter table public.log_bit_calendario enable row level security;
drop policy if exists log_bit_calendario_leer on public.log_bit_calendario;
create policy log_bit_calendario_leer on public.log_bit_calendario for select to authenticated using (true);
revoke all on public.log_bit_calendario from anon, authenticated;
grant select on public.log_bit_calendario to authenticated;
grant all on public.log_bit_calendario to service_role;

create or replace function public.fn_log_bit_calendario_refrescar(p_desde date default null, p_hasta date default null)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_hoy   date := (now() at time zone 'America/Santiago')::date;
  v_ini   date := coalesce((select valor from config_sistema where clave = 'bitacora_calendario_desde'), '2026-12-01')::date;
  v_desde date := greatest(coalesce(p_desde, v_hoy - 45), v_ini);
  v_hasta date := least(coalesce(p_hasta, v_hoy + 21), v_hoy + 60);
  v_actor text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_actor_nombre text := (select nombre from usuarios where id = v_actor);
  n integer := 0;
begin
  if v_hasta < v_desde then return 0; end if;

  with cfg as (
    select string_to_array(coalesce((select valor from config_sistema where clave = 'bitacora_dias_obligatorios'), '1,2,3,4,5,6'), ',')::int[] as dias,
           string_to_array(coalesce((select valor from config_sistema where clave = 'bitacora_bodegas'), 'cd_mp,lg,mp,la'), ',') as bods
  ), gen as materialized (
    select coalesce((select d.data from planificador_documentos d where d.path = 'centros/general'), '{}'::jsonb) as data
  ), cen as materialized (
    select b.bod as bodega, c.centro,
           coalesce((select array_agg(x::int)
                       from jsonb_array_elements_text(case when jsonb_typeof(d.data -> 'diasExcepcion') = 'array' then d.data -> 'diasExcepcion' else '[]'::jsonb end) x), '{}'::int[]) as sin_jornada
      from cfg
      cross join lateral unnest(cfg.bods) b(bod)
      left join planificador_centros c on c.bodega_log = b.bod
      left join planificador_documentos d on d.path = 'centros/' || c.centro
  ), dia as (
    -- 21 días más que lo pedido: hacen falta para encontrar el siguiente día de operación
    select cen.bodega, cen.centro, cen.sin_jornada, d.d::date as fecha, extract(isodow from d.d)::int as dow
      from cen
      cross join lateral generate_series(v_desde::timestamp, (v_hasta + 21)::timestamp, interval '1 day') d(d)
  ), irr as materialized (
    -- Irrenunciables: los que bloquea la planificación más los de la tabla de feriados del ERP
    select z.fecha, max(z.nombre) as nombre, bool_or(z.plan) as plan
      from (
        select x::date as fecha,
               case to_char(x::date, 'MM-DD') when '01-01' then 'Año Nuevo' when '05-01' then 'Día del Trabajo'
                    when '09-18' then 'Independencia' when '09-19' then 'Glorias del Ejército' when '12-25' then 'Navidad' end as nombre,
               true as plan
          from gen, jsonb_array_elements_text(case when jsonb_typeof(gen.data -> 'irrenunciables') = 'array' then gen.data -> 'irrenunciables' else '[]'::jsonb end) x
         where x ~ '^\d{4}-\d{2}-\d{2}$'
        union all
        select f.fecha, f.nombre, false from feriados f where f.irrenunciable
      ) z
     group by z.fecha
  ), prog as materialized (
    -- «Día sin operación»: paseo, cierre o inventario general con la bodega cerrada
    select p ->> 'id' as id, (p ->> 'desde')::date as desde,
           case when p ->> 'hasta' ~ '^\d{4}-\d{2}-\d{2}$' then (p ->> 'hasta')::date else (p ->> 'desde')::date end as hasta,
           coalesce(nullif(btrim(p ->> 'nombre'), ''), 'Día sin operación') as nombre,
           case when jsonb_typeof(p -> 'centros') = 'array' then p -> 'centros' else '[]'::jsonb end as centros
      from gen, jsonb_array_elements(case when jsonb_typeof(gen.data -> 'programadas') = 'array' then gen.data -> 'programadas' else '[]'::jsonb end) p
     where p ->> 'tipo' = 'Día sin operación'
       and coalesce(p ->> 'estado', '') <> 'Cancelada'
       and p ->> 'desde' ~ '^\d{4}-\d{2}-\d{2}$'
  ), sem as materialized (
    select c.bodega_log as bodega, split_part(s.path, '_', 2)::date as lunes, s.data -> 'dias' as dias
      from planificador_documentos s
      join planificador_centros c on c.centro = s.centro
     where s.tipo = 'semanas'
       and case when s.path ~ '_\d{4}-\d{2}-\d{2}$' then split_part(s.path, '_', 2)::date end between v_desde - 6 and v_hasta + 21
       and s.data ->> 'estado' = 'publicada'
       and jsonb_typeof(s.data -> 'dias') = 'object'
  ), tur as materialized (
    select sem.bodega, case when k.key ~ '^\d{4}-\d{2}-\d{2}$' then k.key::date end as fecha,
           (select count(*)::int
              from jsonb_each(case when jsonb_typeof(k.value -> 'turnos') = 'object' then k.value -> 'turnos' else '{}'::jsonb end) t
             where t.value ->> 'estado' = 'Trabaja') as personas
      from sem
      cross join lateral jsonb_each(sem.dias) k
     where k.key ~ '^\d{4}-\d{2}-\d{2}$'
  ), base as (
    select dia.bodega, dia.fecha,
           case when ju.id is not null then 'JUSTIFICADO'
                when pr.nombre is not null then 'SIN_OPERACION'
                when irr.fecha is not null then 'FERIADO'
                when not (dia.dow = any (cfg.dias)) then 'DOMINGO'
                when sem.bodega is not null then case when coalesce(tur.personas, 0) > 0 then 'TURNOS' else 'SIN_TURNOS' end
                when dia.dow = any (dia.sin_jornada) then 'SIN_JORNADA'
                else 'HABITUAL' end as codigo,
           case when ju.id is not null then 'Día sin operación: ' || left(coalesce(ju.comentario, ju.motivo), 120)
                when pr.nombre is not null then pr.nombre
                when irr.fecha is not null then 'Feriado' || coalesce(' (' || irr.nombre || ')', '')
                when not (dia.dow = any (cfg.dias)) then case when dia.dow = 7 then 'Domingo' else 'Día sin bitácora' end
                when sem.bodega is not null then case when coalesce(tur.personas, 0) > 0 then null else 'Sin turnos en la planificación' end
                when dia.dow = any (dia.sin_jornada) then 'Sin jornada habitual'
                end as motivo,
           case when ju.id is not null then 'JUSTIFICACION'
                when pr.nombre is not null then 'PLANIFICADOR'
                when irr.fecha is not null then case when irr.plan then 'PLANIFICADOR' else 'CALENDARIO' end
                when not (dia.dow = any (cfg.dias)) then 'CALENDARIO'
                when sem.bodega is not null then 'PLANIFICADOR'
                else 'CALENDARIO' end as fuente,
           case when sem.bodega is not null then coalesce(tur.personas, 0) end as personas
      from dia
      cross join cfg
      left join irr on irr.fecha = dia.fecha
      left join lateral (
        select p.nombre from prog p
         where dia.fecha between p.desde and p.hasta and p.centros @> to_jsonb(dia.centro)
         order by p.desde desc, p.id limit 1) pr on true
      left join lateral (
        select x.id, x.motivo, x.comentario from log_bit_excepciones x
         where x.activo and x.tipo = 'SIN_OPERACION' and x.resultado = 'EXCLUIR'
           and x.fecha = dia.fecha and (x.sucursal_codigo is null or x.sucursal_codigo = dia.bodega)
         order by x.sucursal_codigo limit 1) ju on true
      left join sem on sem.bodega = dia.bodega and sem.lunes = date_trunc('week', dia.fecha::timestamp)::date
      left join tur on tur.bodega = dia.bodega and tur.fecha = dia.fecha
  ), cal as (
    select b.*, b.codigo in ('TURNOS', 'HABITUAL') as opera from base b
  ), sig as (
    select c.*, min(c.fecha) filter (where c.opera)
                  over (partition by c.bodega order by c.fecha rows between 1 following and unbounded following) as siguiente
      from cal c
  ), nuevo as (
    select c.bodega, c.fecha, c.opera, c.codigo, c.motivo, c.fuente, c.personas,
           (case when pz.dia = 'OPERACION'
                 then coalesce(c.siguiente, c.fecha + 1)
                 else c.fecha + 1 end)::timestamp + coalesce(pz.hora, time '09:00')::interval as plazo_local
      from sig c
      left join lateral (select p.hora, p.dia from log_bit_plazos p where p.desde <= c.fecha order by p.desde desc limit 1) pz on true
     where c.fecha between v_desde and v_hasta
  ), previo as (
    select c.* from log_bit_calendario c where c.fecha between v_desde and v_hasta
  ), escrito as (
    insert into log_bit_calendario as c (sucursal_codigo, fecha, opera, codigo, motivo, fuente, personas, plazo_local)
    select x.bodega, x.fecha, x.opera, x.codigo, x.motivo, x.fuente, x.personas, x.plazo_local
      from nuevo x order by x.bodega, x.fecha
    on conflict (sucursal_codigo, fecha) do update
       set opera = excluded.opera, codigo = excluded.codigo, motivo = excluded.motivo, fuente = excluded.fuente,
           personas = excluded.personas, plazo_local = excluded.plazo_local, actualizado_at = now()
     where (c.opera, c.codigo, c.motivo, c.fuente, c.personas, c.plazo_local)
           is distinct from (excluded.opera, excluded.codigo, excluded.motivo, excluded.fuente, excluded.personas, excluded.plazo_local)
    returning c.sucursal_codigo, c.fecha, c.opera, c.motivo, c.fuente
  ), rastro as (
    -- Un día ya pasado que deja de contar (o vuelve a contar) queda registrado con quién lo provocó
    insert into admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre, antes, despues, origen)
    select v_actor, coalesce(v_actor_nombre, 'Sistema'), 'calendario_bitacora', 'log_bit_calendario',
           e.sucursal_codigo || ' ' || e.fecha, 'Día de operación de la bitácora',
           jsonb_build_object('opera', p.opera, 'motivo', p.motivo, 'fuente', p.fuente),
           jsonb_build_object('opera', e.opera, 'motivo', e.motivo, 'fuente', e.fuente),
           'fn_log_bit_calendario_refrescar'
      from escrito e
      join previo p on p.sucursal_codigo = e.sucursal_codigo and p.fecha = e.fecha
     where e.fecha < v_hoy and p.opera is distinct from e.opera
    returning 1
  )
  select count(*)::int into n from escrito;
  return n;
end
$function$;
revoke all on function public.fn_log_bit_calendario_refrescar(date, date) from public, anon, authenticated;
grant execute on function public.fn_log_bit_calendario_refrescar(date, date) to service_role;

-- Se recalcula cuando cambia la planificación o una justificación. Si algo falla, el guardado
-- de la planificación sigue igual: el calendario se pone al día en la mantención diaria.
create or replace function public.fn_log_bit_calendario_tg()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_hoy   date := (now() at time zone 'America/Santiago')::date;
  v_path  text;
  v_antes jsonb;
  v_desp  jsonb;
  v_lunes date;
begin
  begin
    if tg_table_name = 'log_bit_excepciones' then
      if tg_op <> 'INSERT' then perform fn_log_bit_calendario_refrescar(old.fecha - 21, old.fecha + 1); end if;
      if tg_op <> 'DELETE' then perform fn_log_bit_calendario_refrescar(new.fecha - 21, new.fecha + 1); end if;
      return null;
    end if;

    v_path  := case when tg_op = 'DELETE' then old.path else new.path end;
    v_antes := case when tg_op = 'INSERT' then '{}'::jsonb else old.data end;
    v_desp  := case when tg_op = 'DELETE' then '{}'::jsonb else new.data end;

    if v_path = 'centros/general' then
      if (v_antes -> 'programadas') is distinct from (v_desp -> 'programadas')
         or (v_antes -> 'irrenunciables') is distinct from (v_desp -> 'irrenunciables') then
        perform fn_log_bit_calendario_refrescar(v_hoy - 92, null);
      end if;
    elsif v_path like 'centros/%' then
      if (v_antes -> 'diasExcepcion') is distinct from (v_desp -> 'diasExcepcion') then
        perform fn_log_bit_calendario_refrescar(v_hoy - 7, null);
      end if;
    elsif v_path ~ '^semanas/.*_\d{4}-\d{2}-\d{2}$' then
      if (v_antes ->> 'estado') is distinct from (v_desp ->> 'estado') or (v_antes -> 'dias') is distinct from (v_desp -> 'dias') then
        v_lunes := split_part(v_path, '_', 2)::date;
        perform fn_log_bit_calendario_refrescar(v_lunes - 21, v_lunes + 6);
      end if;
    end if;
  exception when others then
    raise warning 'Calendario de la bitácora sin actualizar (%): %', coalesce(v_path, tg_table_name), sqlerrm;
  end;
  return null;
end
$function$;
revoke all on function public.fn_log_bit_calendario_tg() from public, anon, authenticated;

drop trigger if exists tg_log_bit_calendario_plan on public.planificador_documentos;
create trigger tg_log_bit_calendario_plan
  after insert or update or delete on public.planificador_documentos
  for each row execute function public.fn_log_bit_calendario_tg();
drop trigger if exists tg_log_bit_calendario_exc on public.log_bit_excepciones;
create trigger tg_log_bit_calendario_exc
  after insert or update or delete on public.log_bit_excepciones
  for each row execute function public.fn_log_bit_calendario_tg();

-- ── 4 · Justificar, anular y cambiar el plazo: solo administración de Logística ──
create or replace function public.fn_log_bit_justificar(
  p_fecha date, p_bodega text, p_tipo text, p_resultado text, p_comentario text)
returns public.log_bit_excepciones
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_usr_id text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm text := (select nombre from usuarios where id = v_usr_id);
  v_hoy    date := (now() at time zone 'America/Santiago')::date;
  v_ini    date := coalesce((select valor from config_sistema where clave = 'bitacora_inicio_obligatorio'), '2026-10-01')::date;
  v_bods   text[] := string_to_array(coalesce((select valor from config_sistema where clave = 'bitacora_bodegas'), 'cd_mp,lg,mp,la'), ',');
  v_com    text := btrim(regexp_replace(coalesce(p_comentario, ''), '\s+', ' ', 'g'));
  v_motivo text := case p_tipo when 'BLOQUEO_SISTEMA' then 'Bloqueo del sistema'
                               when 'SIN_OPERACION' then 'Día sin operación no cargado'
                               when 'AUSENCIA_SIN_SUBROGANTE' then 'Ausencia del responsable sin subrogante'
                               when 'OTRO' then 'Otro' end;
  v_fila   public.log_bit_excepciones;
begin
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  if not public.fn_log_es_admin() then
    raise exception 'Solo el Director de Operaciones o la gerencia pueden justificar un día.';
  end if;
  if p_fecha is null or p_fecha < v_ini or p_fecha > v_hoy then
    raise exception 'La fecha tiene que estar entre el % y hoy.', to_char(v_ini, 'DD-MM-YYYY');
  end if;
  if v_motivo is null then raise exception 'Elige el motivo de la justificación.'; end if;
  if p_bodega is null and p_tipo <> 'SIN_OPERACION' then
    raise exception 'Solo un día sin operación se puede justificar para todas las bodegas a la vez.';
  end if;
  if p_bodega is not null and not (p_bodega = any (v_bods)) then
    raise exception 'La bodega % no lleva bitácora.', p_bodega;
  end if;
  if p_resultado is null or p_resultado not in ('EXCLUIR', 'FUERA_DE_PLAZO') then
    raise exception 'Elige si el día se excluye del indicador o cuenta como enviado fuera de plazo.';
  end if;
  if p_tipo = 'SIN_OPERACION' and p_resultado <> 'EXCLUIR' then
    raise exception 'Un día sin operación se excluye del indicador.';
  end if;
  if p_tipo = 'AUSENCIA_SIN_SUBROGANTE' and p_resultado <> 'FUERA_DE_PLAZO' then
    raise exception 'La ausencia sin subrogante cuenta como enviada fuera de plazo: el día sigue siendo de la sucursal.';
  end if;
  if length(v_com) < 10 then
    raise exception 'Escribe un comentario que explique el motivo (al menos 10 caracteres).';
  end if;
  if exists (select 1 from log_bit_excepciones x
              where x.activo and x.fecha = p_fecha
                and (x.sucursal_codigo is null or p_bodega is null or x.sucursal_codigo = p_bodega)) then
    raise exception 'El % ya tiene una justificación vigente. Anúlala antes de cargar otra.', to_char(p_fecha, 'DD-MM-YYYY');
  end if;
  if exists (select 1 from log_bitacora b
              where b.fecha = p_fecha and (p_bodega is null or b.sucursal_codigo = p_bodega)
                and b.estado in ('ENVIADO', 'VALIDADO', 'OBSERVADO')
                and (b.enviado_at at time zone 'America/Santiago') <= public.fn_log_bit_plazo(b.sucursal_codigo, b.fecha))
     and p_tipo <> 'SIN_OPERACION' then
    raise exception 'La bitácora de ese día se envió a tiempo: no hay nada que justificar.';
  end if;

  insert into log_bit_excepciones (fecha, sucursal_codigo, motivo, tipo, resultado, comentario, creado_por, creado_nombre)
  values (p_fecha, p_bodega, v_motivo, p_tipo, p_resultado, v_com, v_usr_id, v_usr_nm)
  returning * into v_fila;

  insert into admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre, detalle, despues, origen)
  values (v_usr_id, v_usr_nm, 'justificar', 'log_bit_excepciones', v_fila.id::text,
          coalesce(p_bodega, 'todas') || ' ' || p_fecha,
          jsonb_build_object('motivo', v_motivo, 'comentario', v_com, 'resultado', p_resultado),
          to_jsonb(v_fila), 'rpc:fn_log_bit_justificar');
  return v_fila;
end
$function$;

create or replace function public.fn_log_bit_justificacion_anular(p_id bigint, p_motivo text)
returns public.log_bit_excepciones
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_usr_id text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm text := (select nombre from usuarios where id = v_usr_id);
  v_mot    text := btrim(regexp_replace(coalesce(p_motivo, ''), '\s+', ' ', 'g'));
  v_antes  public.log_bit_excepciones;
  v_fila   public.log_bit_excepciones;
begin
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  if not public.fn_log_es_admin() then
    raise exception 'Solo el Director de Operaciones o la gerencia pueden anular una justificación.';
  end if;
  if length(v_mot) < 10 then
    raise exception 'Escribe por qué se anula (al menos 10 caracteres).';
  end if;
  select * into v_antes from log_bit_excepciones where id = p_id for update;
  if v_antes.id is null then raise exception 'No se encontró la justificación.'; end if;
  if not v_antes.activo then raise exception 'La justificación ya estaba anulada.'; end if;

  update log_bit_excepciones
     set activo = false, anulado_por = v_usr_id, anulado_nombre = v_usr_nm, anulado_at = now(), anulado_motivo = v_mot
   where id = p_id
  returning * into v_fila;

  insert into admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre, detalle, antes, despues, origen)
  values (v_usr_id, v_usr_nm, 'anular_justificacion', 'log_bit_excepciones', p_id::text,
          coalesce(v_antes.sucursal_codigo, 'todas') || ' ' || v_antes.fecha,
          jsonb_build_object('motivo', v_mot), to_jsonb(v_antes), to_jsonb(v_fila), 'rpc:fn_log_bit_justificacion_anular');
  return v_fila;
end
$function$;

-- Plazo vigente de una bitácora, en hora local
create or replace function public.fn_log_bit_plazo(p_bodega text, p_fecha date)
returns timestamp
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(
    (select c.plazo_local from log_bit_calendario c
      where c.sucursal_codigo = p_bodega and c.fecha = p_fecha
        and c.fecha >= coalesce((select valor from config_sistema where clave = 'bitacora_calendario_desde'), '2026-12-01')::date),
    (p_fecha + 1)::timestamp + coalesce(
      (select p.hora from log_bit_plazos p where p.desde <= p_fecha order by p.desde desc limit 1), time '09:00')::interval)
$function$;

create or replace function public.fn_log_bit_plazo_guardar(p_hora time, p_desde date default null)
returns public.log_bit_plazos
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_usr_id text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm text := (select nombre from usuarios where id = v_usr_id);
  v_hoy    date := (now() at time zone 'America/Santiago')::date;
  v_desde  date := coalesce(p_desde, v_hoy);
  v_antes  public.log_bit_plazos;
  v_fila   public.log_bit_plazos;
begin
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  if not public.fn_log_es_admin() then
    raise exception 'Solo el Director de Operaciones o la gerencia pueden cambiar el plazo.';
  end if;
  if p_hora is null or p_hora < time '06:00' then
    raise exception 'La hora del plazo tiene que estar entre las 06:00 y las 23:59.';
  end if;
  if v_desde < v_hoy then
    raise exception 'El plazo nuevo rige desde hoy o más adelante: los días anteriores se siguen midiendo con el plazo que tenían.';
  end if;
  select * into v_antes from log_bit_plazos where desde <= v_desde order by desde desc limit 1;

  insert into log_bit_plazos (desde, hora, dia, creado_por, creado_nombre)
  values (v_desde, p_hora, 'OPERACION', v_usr_id, v_usr_nm)
  on conflict (desde) do update
     set hora = excluded.hora, dia = excluded.dia, creado_por = excluded.creado_por,
         creado_nombre = excluded.creado_nombre, created_at = now()
  returning * into v_fila;
  perform fn_log_bit_calendario_refrescar(v_desde, null);

  insert into admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre, antes, despues, origen)
  values (v_usr_id, v_usr_nm, 'cambiar_plazo', 'log_bit_plazos', v_desde::text, 'Plazo de envío de la bitácora',
          to_jsonb(v_antes), to_jsonb(v_fila), 'rpc:fn_log_bit_plazo_guardar');
  return v_fila;
end
$function$;

revoke all on function public.fn_log_bit_justificar(date, text, text, text, text) from public, anon;
revoke all on function public.fn_log_bit_justificacion_anular(bigint, text) from public, anon;
revoke all on function public.fn_log_bit_plazo_guardar(time, date) from public, anon;
revoke all on function public.fn_log_bit_plazo(text, date) from public, anon;
grant execute on function public.fn_log_bit_justificar(date, text, text, text, text) to authenticated, service_role;
grant execute on function public.fn_log_bit_justificacion_anular(bigint, text) to authenticated, service_role;
grant execute on function public.fn_log_bit_plazo_guardar(time, date) to authenticated, service_role;
grant execute on function public.fn_log_bit_plazo(text, date) to authenticated, service_role;

-- ── 5 · Quién autoriza las horas extra de cada persona (requerimiento 3) ─────
-- La jefatura más cercana en el organigrama con permiso para autorizarlas.
create or replace function public.fn_asis_aprobador_organigrama(p_cod integer)
returns text
language sql
stable
security definer
set search_path to 'public'
as $function$
  with recursive propio as (
    select oa.cargo_id
      from org_asignaciones oa
      join org_cargos k on k.id = oa.cargo_id and k.activo
     where oa.activo and oa.cod_contaline = p_cod
     order by oa.es_principal desc, oa.id desc
     limit 1
  ), sube as (
    select c.cargo_padre_id as cargo_id, 1 as nivel
      from propio p join org_cargos c on c.id = p.cargo_id
    union all
    select c.cargo_padre_id, s.nivel + 1
      from sube s join org_cargos c on c.id = s.cargo_id
     where s.cargo_id is not null and s.nivel < 12
  )
  select u.id
    from sube s
    join org_asignaciones oa on oa.cargo_id = s.cargo_id and oa.activo
    join usuarios u on coalesce(u.activo, true)
     and u.cod_contaline is distinct from p_cod
     and (u.cod_contaline = oa.cod_contaline
          -- cargo ocupado por alguien sin ficha: se reconoce por el nombre
          or (oa.cod_contaline is null and lower(btrim(u.nombre)) = lower(btrim(oa.nombre_manual))))
   where exists (select 1 from usuario_acceso ua
                   join rol_capabilities rc on rc.rol_id = ua.rol_id and rc.capability_id = 'rrhh.asistencia.validar_hhee'
                  where ua.usuario_id = u.id and ua.app_codigo = 'rrhh' and ua.activo)
   order by s.nivel, u.id
   limit 1
$function$;
revoke all on function public.fn_asis_aprobador_organigrama(integer) from public, anon;
grant execute on function public.fn_asis_aprobador_organigrama(integer) to authenticated, service_role;

-- El pendiente se le muestra a la jefatura del organigrama, pero solo podía decidirlo la de la
-- ficha del usuario (reporta_a). Si no eran la misma, nadie podía. Ahora decide cualquiera de las dos.
create or replace function public.fn_asis_hhee_validador_check()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  sup_id text; sup_nom text; es_admin boolean; es_propio boolean;
BEGIN
  es_admin  := EXISTS (SELECT 1 FROM usuarios WHERE id = NEW.validado_por AND rol = 'admin');
  IF es_admin THEN RETURN NEW; END IF;
  es_propio := EXISTS (SELECT 1 FROM usuarios WHERE id = NEW.validado_por AND cod_contaline = NEW.cod_contaline);
  IF es_propio THEN
    RAISE EXCEPTION 'No puedes validar tus propias horas: las valida tu superior directo' USING ERRCODE = 'P0001';
  END IF;
  sup_id := (SELECT reporta_a FROM usuarios WHERE cod_contaline = NEW.cod_contaline AND activo LIMIT 1);
  IF sup_id IS NOT NULL AND NEW.validado_por <> sup_id
     AND NEW.validado_por IS DISTINCT FROM public.fn_asis_aprobador_organigrama(NEW.cod_contaline) THEN
    sup_nom := (SELECT nombre FROM usuarios WHERE id = sup_id);
    RAISE EXCEPTION 'Las horas de esta jefatura las valida %', COALESCE(sup_nom, sup_id) USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;

-- Personas con línea de reporte propia cuya jefatura en el organigrama es quien pregunta
create or replace function public.fn_asis_directos_organigrama()
returns integer[]
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(array_agg(u.cod_contaline order by u.cod_contaline), '{}'::integer[])
    from usuarios u
   where coalesce(u.activo, true) and u.cod_contaline is not null and u.reporta_a is not null
     and public.fn_asis_aprobador_organigrama(u.cod_contaline) = public.fn_usuario_sesion()
$function$;
revoke all on function public.fn_asis_directos_organigrama() from public, anon;
grant execute on function public.fn_asis_directos_organigrama() to authenticated, service_role;

-- Control de aprobadores: equipo de cada bodega en la planificación más la dotación de su
-- bitácora. Con p_todos agrega al resto de los trabajadores activos.
create or replace function public.fn_log_bit_aprobadores_base(
  p_bodega text default null, p_fecha date default null, p_todos boolean default false)
returns table (bodega text, clave text, fichas integer[], nombre text, cargo text, en_turno boolean, es_jefatura boolean,
               aprobador text, aprobador_organigrama text, aprobador_usuario text, jefatura_bodega text, estado text, detalle text)
language sql
stable
security definer
set search_path to 'public'
as $function$
  with par as (
    select coalesce(p_fecha, (now() at time zone 'America/Santiago')::date) as f
  ), bod as (
    select b.cod as bodega, coalesce(c.sucursal_erp, s.erp_sucursal_id) as suc_erp, c.centro
      from unnest(string_to_array(coalesce((select valor from config_sistema where clave = 'bitacora_bodegas'), 'cd_mp,lg,mp,la'), ',')) b(cod)
      join log_sucursales s on s.codigo = b.cod
      left join planificador_centros c on c.bodega_log = b.cod
     where p_bodega is null or b.cod = p_bodega
  ), ficha as (
    select e.cod_contaline as cod, e.nombre, e.cargo, e.sucursal_id, e.exento_asistencia as exento,
           coalesce(nullif(upper(regexp_replace(coalesce(e.rut, ''), '[^0-9kK]', '', 'g')), ''), 'C' || e.cod_contaline) as pk,
           exists (select 1 from org_asignaciones oa join org_cargos k on k.id = oa.cargo_id and k.activo
                    where oa.activo and oa.cod_contaline = e.cod_contaline) as con_cargo
      from rrhh_empleados e
     where e.activo and e.fusionada_en is null
  ), emp as materialized (
    -- Dos fichas activas con el mismo RUT son la misma persona: manda la que tiene cargo
    select f.pk, array_agg(f.cod order by f.con_cargo desc, f.cod) as cods,
           (array_agg(f.nombre order by f.con_cargo desc, f.cod))[1] as nombre,
           (array_agg(f.cargo order by f.con_cargo desc, f.cod))[1] as cargo,
           (array_agg(f.sucursal_id order by f.con_cargo desc, f.cod))[1] as sucursal_id,
           bool_or(f.exento) as exento, bool_or(f.con_cargo) as con_cargo,
           string_to_array(translate(upper(btrim(regexp_replace((array_agg(f.nombre order by f.con_cargo desc, f.cod))[1], '\s+', ' ', 'g'))),
                                     'ÁÉÍÓÚÜÑÌÒ', 'AEIOUUNIO'), ' ') as tok
      from ficha f
     group by f.pk
  ), sem as materialized (
    select b.bodega, d.data -> 'dias' -> to_char(par.f, 'YYYY-MM-DD') -> 'turnos' as turnos
      from bod b cross join par
      join planificador_documentos d
        on d.path = 'semanas/' || b.centro || '_' || to_char(date_trunc('week', par.f::timestamp), 'YYYY-MM-DD')
     where d.data ->> 'estado' = 'publicada'
  ), equipo as materialized (
    select b.bodega, p ->> 'id' as pid, btrim(p ->> 'nombre') as nombre, nullif(p ->> 'cargo', '') as cargo,
           case when p ->> 'erpPersonaId' ~ '^\d+$' then (p ->> 'erpPersonaId')::int end as cod_plan,
           -- sin semana publicada no se sabe quién trabaja: se toma a todo el equipo
           s.bodega is null or coalesce(s.turnos -> (p ->> 'id') ->> 'estado' = 'Trabaja', false) as en_turno
      from bod b
      join planificador_documentos d on d.path = 'centros/' || b.centro
      left join sem s on s.bodega = b.bodega
      cross join lateral jsonb_array_elements(case when jsonb_typeof(d.data -> 'personas') = 'array' then d.data -> 'personas' else '[]'::jsonb end) p
     where coalesce(p ->> 'estado', 'Activo') = 'Activo'
  ), dotacion as materialized (
    select b.bodega, t.id::text as tid, btrim(t.nombre || ' ' || coalesce(t.apellido, '')) as nombre,
           nullif(upper(regexp_replace(coalesce(t.rut, ''), '[^0-9kK]', '', 'g')), '') as rn
      from bod b
      join log_sucursales s on coalesce(s.codigo_padre, s.codigo) = b.bodega
      join log_trabajadores t on t.activo and t.sucursal_codigo = s.codigo
  ), junto as (
    select q.bodega, q.pid as id_origen, q.nombre, q.cargo, q.en_turno, 1 as pri,
           (select e.pk from emp e where q.cod_plan = any (e.cods)) as pk_directo from equipo q
    union all
    -- en la dotación de la bitácora y fuera del equipo del centro: se toma como en turno
    select q.bodega, q.tid, q.nombre, null, true, 2,
           (select e.pk from emp e where e.pk = q.rn) from dotacion q
  ), gente as (
    -- Sin vínculo con la ficha se busca por nombre, siempre que haya una sola persona posible
    select distinct on (j.bodega, coalesce(j.pk, j.id_origen)) j.*
      from (
        select x.*, coalesce(x.pk_directo, (
                 select case when count(*) = 1 then min(e.pk) end from emp e
                  where string_to_array(translate(upper(btrim(regexp_replace(x.nombre, '\s+', ' ', 'g'))), 'ÁÉÍÓÚÜÑÌÒ', 'AEIOUUNIO'), ' ') <@ e.tok
                    and position(' ' in btrim(x.nombre)) > 0)) as pk
          from junto x
      ) j
     order by j.bodega, coalesce(j.pk, j.id_origen), j.pri
  ), todos as (
    select g.bodega, g.id_origen, g.pk, g.nombre, g.cargo, g.en_turno from gente g
    union all
    select null, null, e.pk, e.nombre, null, false from emp e
     where p_todos and p_bodega is null and not exists (select 1 from gente g where g.pk = e.pk)
  ), jefe as (
    -- Jefatura de la bodega: el jefe de bodega; si la sucursal no tiene, el jefe de tienda
    select distinct on (b.bodega) b.bodega,
           (select u.id from usuarios u where u.cod_contaline = oa.cod_contaline and coalesce(u.activo, true) limit 1) as usr
      from bod b
      join org_cargos c on c.activo and c.sucursal_id = b.suc_erp and (c.nombre ilike 'jefe de bodega%' or c.nombre ilike 'jefe de tienda%')
      join org_asignaciones oa on oa.cargo_id = c.id and oa.activo and oa.cod_contaline is not null
     order by b.bodega, (c.nombre ilike 'jefe de bodega%') desc, c.orden, c.id
  ), eval as (
    select t.bodega, coalesce(e.cods[1]::text, t.id_origen) as clave, e.cods, coalesce(e.nombre, t.nombre) as nombre,
           coalesce(t.cargo, e.cargo) as cargo, t.en_turno, coalesce(e.exento, false) as exento, coalesce(e.con_cargo, false) as con_cargo,
           j.usr as usr_jefe,
           exists (select 1 from usuarios u
                     join usuario_acceso ua on ua.usuario_id = u.id and ua.app_codigo = 'rrhh' and ua.activo
                     join rol_capabilities rc on rc.rol_id = ua.rol_id and rc.capability_id = 'rrhh.asistencia.validar_hhee'
                    where u.cod_contaline = any (e.cods) and coalesce(u.activo, true)) as es_jefatura,
           (select public.fn_asis_aprobador_organigrama(c.cod)
              from unnest(e.cods) with ordinality c(cod, n)
             where public.fn_asis_aprobador_organigrama(c.cod) is not null order by c.n limit 1) as usr_org,
           (select u2.id from usuarios u join usuarios u2 on u2.id = u.reporta_a and coalesce(u2.activo, true)
             where u.cod_contaline = any (e.cods) and coalesce(u.activo, true) limit 1) as usr_rep
      from todos t
      left join emp e on e.pk = t.pk
      left join jefe j on j.bodega = t.bodega
  ), fin as (
    select v.*,
           case when v.cods is null then 'SIN_FICHA'
                when v.usr_org is null and v.usr_rep is null then 'SIN_APROBADOR'
                when v.usr_org <> v.usr_rep then 'DOS_APROBADORES'
                when v.bodega is not null and not v.es_jefatura and v.usr_jefe is not null
                     and coalesce(v.usr_rep, v.usr_org) <> v.usr_jefe then 'OTRO_APROBADOR'
                when cardinality(v.cods) > 1 then 'DOS_FICHAS'
                else 'OK' end as est
      from eval v
     where not v.exento
  )
  select f.bodega, f.clave, f.cods, f.nombre, f.cargo, f.en_turno, f.es_jefatura,
         (select u.nombre from usuarios u where u.id = coalesce(f.usr_rep, f.usr_org)),
         (select u.nombre from usuarios u where u.id = f.usr_org),
         (select u.nombre from usuarios u where u.id = f.usr_rep),
         (select u.nombre from usuarios u where u.id = f.usr_jefe),
         f.est,
         case f.est
           when 'SIN_FICHA' then 'Figura en el turno, pero no se encontró su ficha activa en Personas'
           when 'SIN_APROBADOR' then case when f.con_cargo then 'Ninguna jefatura sobre su cargo puede autorizar horas extra'
                                          else 'No tiene cargo en el organigrama ni jefatura en su usuario' end
           when 'DOS_APROBADORES' then 'El organigrama y su usuario tienen jefaturas distintas'
           when 'OTRO_APROBADOR' then 'Su aprobador no es la jefatura de la bodega'
           when 'DOS_FICHAS' then 'Tiene dos fichas activas en Personas: ' || array_to_string(f.cods, ' y ')
         end
    from fin f
   order by (f.est = 'OK'), f.bodega nulls last, f.nombre
$function$;
revoke all on function public.fn_log_bit_aprobadores_base(text, date, boolean) from public, anon, authenticated;
grant execute on function public.fn_log_bit_aprobadores_base(text, date, boolean) to service_role;

-- Lectura desde la app: una bodega, cualquiera de Logística; todas, solo dirección o Personas
create or replace function public.fn_log_bit_aprobadores(
  p_bodega text default null, p_fecha date default null, p_todos boolean default false)
returns table (bodega text, clave text, fichas integer[], nombre text, cargo text, en_turno boolean, es_jefatura boolean,
               aprobador text, aprobador_organigrama text, aprobador_usuario text, jefatura_bodega text, estado text, detalle text)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if not (public.fn_log_es_admin() or public.fn_rrhh_es_gestor() or public.fn_rrhh_es_sistema()) then
    if p_bodega is null or p_todos then
      raise exception 'Elige una bodega.' using errcode = '42501';
    end if;
    if not exists (select 1 from usuarios u join usuario_acceso ua on ua.usuario_id = u.id and ua.app_codigo = 'logistica' and ua.activo
                    where u.auth_uid = auth.uid() and coalesce(u.activo, true)) then
      raise exception 'Tu usuario no tiene acceso a Logística.' using errcode = '42501';
    end if;
  end if;
  return query select * from public.fn_log_bit_aprobadores_base(p_bodega, p_fecha, p_todos);
end
$function$;
revoke all on function public.fn_log_bit_aprobadores(text, date, boolean) from public, anon;
grant execute on function public.fn_log_bit_aprobadores(text, date, boolean) to authenticated, service_role;

-- ── 6 · Lo que queda por resolver en Personas para cada bitácora ─────────────
create table if not exists public.log_bitacora_pend_personas (
  bitacora_id   text not null references public.log_bitacora (id) on delete cascade,
  clave         text not null,
  motivo        text not null check (motivo in ('HHEE', 'SIN_APROBADOR')),
  cod_contaline integer,
  nombre        text not null,
  horas         numeric(5, 1),
  aprobador     text,
  detectado_at  timestamptz not null default now(),
  resuelto_at   timestamptz,
  primary key (bitacora_id, clave, motivo)
);
comment on table public.log_bitacora_pend_personas is
  'Horas extra sin decidir y personas sin aprobador detectadas al enviar la bitácora. Se cierran solas (resuelto_at) cuando se resuelven en Personas.';
alter table public.log_bitacora_pend_personas enable row level security;
drop policy if exists log_bit_pend_leer on public.log_bitacora_pend_personas;
create policy log_bit_pend_leer on public.log_bitacora_pend_personas for select to authenticated using (true);
revoke all on public.log_bitacora_pend_personas from anon, authenticated;
grant select on public.log_bitacora_pend_personas to authenticated;
grant all on public.log_bitacora_pend_personas to service_role;

-- Pendientes de una bodega en un día. Las horas de la propia jefatura no se cuentan: las decide
-- su superior, igual que en la validación de jornada. Solo salida y día fuera de turno, que es lo
-- que la jefatura puede decidir desde la bitácora.
create or replace function public.fn_log_bit_pendientes_dia(p_bodega text, p_fecha date)
returns table (clave text, motivo text, cod_contaline integer, nombre text, horas numeric, aprobador text)
language sql
stable
security definer
set search_path to 'public'
as $function$
  with gente as materialized (
    select a.* from public.fn_log_bit_aprobadores_base(p_bodega, p_fecha, false) a
  ), hh as materialized (
    select h.cod_contaline as cod, coalesce(h.min_pend_salida, 0) + coalesce(h.min_pend_ft, 0) as mins
      from v_asis_hhee_dia h
     where h.fecha = p_fecha
       and h.cod_contaline = any (array(select unnest(g.fichas) from gente g where not g.es_jefatura))
  ), hp as (
    select g.clave, g.fichas[1] as cod, g.nombre, g.aprobador, sum(hh.mins) as mins
      from gente g join hh on hh.cod = any (g.fichas)
     where not g.es_jefatura
     group by g.clave, g.fichas[1], g.nombre, g.aprobador
  )
  select hp.clave, 'HHEE', hp.cod, hp.nombre, round(hp.mins / 60.0, 1), hp.aprobador
    from hp where hp.mins > 0
  union all
  select g.clave, 'SIN_APROBADOR', g.fichas[1], g.nombre, null::numeric, null::text
    from gente g
   where g.estado in ('SIN_APROBADOR', 'SIN_FICHA') and g.en_turno
   order by 4, 2
$function$;
revoke all on function public.fn_log_bit_pendientes_dia(text, date) from public, anon;
grant execute on function public.fn_log_bit_pendientes_dia(text, date) to authenticated, service_role;

-- Con una bitácora: esa. Sin parámetro: todas las enviadas que esperan revisión.
create or replace function public.fn_log_bit_pendientes_refrescar(p_bitacora text default null)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_hoy date := (now() at time zone 'America/Santiago')::date;
  v_ini date := coalesce((select valor from config_sistema where clave = 'bitacora_calendario_desde'), '2026-12-01')::date;
  b record;
  n integer := 0;
begin
  for b in
    select x.id, x.sucursal_codigo, x.fecha from log_bitacora x
     where x.fecha >= greatest(v_ini, v_hoy - 40)
       and x.estado in ('ENVIADO', 'OBSERVADO')
       and (p_bitacora is null or x.id = p_bitacora)
     order by x.fecha desc
     limit 60
  loop
    with act as materialized (
      select * from public.fn_log_bit_pendientes_dia(b.sucursal_codigo, b.fecha)
    ), alta as (
      insert into log_bitacora_pend_personas as t (bitacora_id, clave, motivo, cod_contaline, nombre, horas, aprobador)
      select b.id, a.clave, a.motivo, a.cod_contaline, a.nombre, a.horas, a.aprobador from act a
      on conflict (bitacora_id, clave, motivo) do update
         set nombre = excluded.nombre, horas = excluded.horas, aprobador = excluded.aprobador, resuelto_at = null
      returning 1
    )
    update log_bitacora_pend_personas t
       set resuelto_at = now()
     where t.bitacora_id = b.id and t.resuelto_at is null
       and not exists (select 1 from act a where a.clave = t.clave and a.motivo = t.motivo);
    n := n + 1;
  end loop;
  return n;
end
$function$;
revoke all on function public.fn_log_bit_pendientes_refrescar(text) from public, anon;
grant execute on function public.fn_log_bit_pendientes_refrescar(text) to authenticated, service_role;

-- La bitácora ya no se bloquea por validaciones de Personas. El cierre diario de Comercial
-- conserva el suyo (tg_com_cierres_exige_validacion usa la misma función y no se toca).
drop trigger if exists tg_log_bitacora_exige_validacion on public.log_bitacora;

-- Quién la envió. Hasta ahora solo quedaba quién la creó (responsable_nombre).
alter table public.log_bitacora
  add column if not exists enviado_por    text,
  add column if not exists enviado_nombre text;

create or replace function public.fn_log_bitacora_sello_envio()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.enviado_at IS NULL THEN
    NEW.enviado_at := OLD.enviado_at;
  END IF;
  IF NEW.estado = 'ENVIADO' AND NEW.enviado_at IS NULL THEN
    NEW.enviado_at := now();
    NEW.enviado_por := COALESCE(NEW.enviado_por, public.fn_usuario_sesion());
    NEW.enviado_nombre := COALESCE(NEW.enviado_nombre, (SELECT u.nombre FROM usuarios u WHERE u.id = NEW.enviado_por));
  END IF;
  RETURN NEW;
END $function$;

-- ── 7 · Vistas: mismas columnas de antes, con las nuevas al final ────────────
create or replace view public.v_log_bit_eval with (security_invoker = on) as
 WITH cfg AS (
         SELECT COALESCE(( SELECT config_sistema.valor FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_reglas_v2_desde'::text), '2026-12-04'::text)::date AS v2,
            COALESCE(( SELECT config_sistema.valor FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_calendario_desde'::text), '2026-12-01'::text)::date AS cal
        ), esp AS (
         SELECT ck.sucursal_codigo, count(*)::integer AS n
           FROM v_log_bit_checklist ck
          GROUP BY ck.sucursal_codigo
        ), cats AS (
         SELECT cc.sucursal_codigo, count(*)::integer AS n
           FROM log_bit_check_categorias cc
          WHERE cc.activo
          GROUP BY cc.sucursal_codigo
        ), lin AS (
         SELECT e.bitacora_id,
            count(*)::integer AS lineas,
            count(*) FILTER (WHERE e.avance IS NOT NULL)::integer AS marcadas,
            count(*) FILTER (WHERE e.avance = 'REALIZADO'::text)::integer AS realizadas,
            count(*) FILTER (WHERE e.avance = 'PARCIAL'::text)::integer AS parciales,
            count(*) FILTER (WHERE e.avance = 'NO_REALIZADO'::text)::integer AS no_realizadas,
            count(*) FILTER (WHERE e.avance = 'NO_APLICA'::text)::integer AS no_aplica,
            count(*) FILTER (WHERE e.realizada_valida)::integer AS realizadas_validas,
            count(*) FILTER (WHERE e.na_valido)::integer AS na_validos,
            count(*) FILTER (WHERE e.na_sin_motivo)::integer AS na_sin_motivo,
            count(*) FILTER (WHERE e.na_no_admitido)::integer AS na_no_admitido,
            count(*) FILTER (WHERE e.contradiccion)::integer AS contradicciones,
            count(*) FILTER (WHERE e.incoherente)::integer AS incoherentes,
            count(*) FILTER (WHERE e.avance IS NOT NULL AND NOT e.en_checklist)::integer AS fuera_checklist
           FROM v_log_bit_lineas_eval e
          GROUP BY e.bitacora_id
        ), ck AS (
         SELECT k.bitacora_id,
            count(*) FILTER (WHERE k.no_revisada OR k.ordenada IS NOT NULL AND k.en_ubicacion IS NOT NULL AND k.etiquetada IS NOT NULL AND k.sin_danos IS NOT NULL AND k.acceso_despejado IS NOT NULL)::integer AS revisadas
           FROM log_bitacora_cat_check k
          GROUP BY k.bitacora_id
        ), pend AS (
         SELECT p.bitacora_id,
            string_agg(p.txt, ', '::text ORDER BY p.txt) AS txt
           FROM ( SELECT q.bitacora_id,
                    max(q.nombre) || COALESCE(' (' || replace(max(q.horas)::text, '.'::text, ','::text) || ' h)', ''::text) ||
                    CASE WHEN bool_or(q.motivo = 'SIN_APROBADOR'::text) THEN ' – sin aprobador asignado'::text ELSE ''::text END AS txt
                   FROM log_bitacora_pend_personas q
                  WHERE q.resuelto_at IS NULL
                  GROUP BY q.bitacora_id, q.clave) p
          GROUP BY p.bitacora_id
        ), x AS (
         SELECT b.id AS bitacora_id,
            b.fecha,
            b.sucursal_codigo,
            b.estado,
            b.fecha >= cfg.v2 AS reglas_v2,
            COALESCE((b.enviado_at AT TIME ZONE 'America/Santiago'::text) > COALESCE(cal.plazo_local, (b.fecha + 1)::timestamp without time zone + COALESCE(pz.hora, '09:00:00'::time without time zone)::interval), false) AS tardia,
            COALESCE(es.n, 0) + COALESCE(l.fuera_checklist, 0) AS esperadas,
            COALESCE(l.lineas, 0) AS lineas,
            COALESCE(l.marcadas, 0) AS marcadas,
            COALESCE(l.realizadas, 0) AS realizadas,
            COALESCE(l.parciales, 0) AS parciales,
            COALESCE(l.no_realizadas, 0) AS no_realizadas,
            COALESCE(l.no_aplica, 0) AS no_aplica,
            COALESCE(l.realizadas_validas, 0) AS realizadas_validas,
            COALESCE(l.na_validos, 0) AS na_validos,
            COALESCE(l.na_sin_motivo, 0) AS na_sin_motivo,
            COALESCE(l.na_no_admitido, 0) AS na_no_admitido,
            COALESCE(l.contradicciones, 0) AS contradicciones,
            COALESCE(l.incoherentes, 0) AS incoherentes,
            COALESCE(ct.n, 0) AS n_cat,
            COALESCE(k.revisadas, 0) AS cat_revisadas,
            COALESCE(b.validado_por = 'SISTEMA'::text, false) AS validacion_auto,
            CASE WHEN b.estado = ANY (ARRAY['ENVIADO'::text, 'OBSERVADO'::text]) THEN pe.txt END AS pend_personas,
            ex.motivo AS justificacion
           FROM log_bitacora b
             CROSS JOIN cfg
             LEFT JOIN log_bit_calendario cal ON cal.sucursal_codigo = b.sucursal_codigo AND cal.fecha = b.fecha AND b.fecha >= cfg.cal
             LEFT JOIN LATERAL ( SELECT p.hora FROM log_bit_plazos p WHERE p.desde <= b.fecha ORDER BY p.desde DESC LIMIT 1) pz ON true
             LEFT JOIN LATERAL ( SELECT e.motivo FROM log_bit_excepciones e
                  WHERE e.activo AND e.fecha = b.fecha AND (e.sucursal_codigo IS NULL OR e.sucursal_codigo = b.sucursal_codigo)
                  ORDER BY e.sucursal_codigo LIMIT 1) ex ON true
             LEFT JOIN esp es ON es.sucursal_codigo = b.sucursal_codigo
             LEFT JOIN cats ct ON ct.sucursal_codigo = b.sucursal_codigo
             LEFT JOIN lin l ON l.bitacora_id = b.id
             LEFT JOIN ck k ON k.bitacora_id = b.id
             LEFT JOIN pend pe ON pe.bitacora_id = b.id
        )
 SELECT bitacora_id,
    fecha,
    sucursal_codigo,
    estado,
    reglas_v2,
    tardia,
    esperadas,
    lineas,
    marcadas,
    realizadas,
    parciales,
    no_realizadas,
    no_aplica,
    realizadas_validas,
    na_validos,
    na_sin_motivo,
    na_no_admitido,
    contradicciones,
    incoherentes,
    n_cat,
    cat_revisadas,
    validacion_auto,
        CASE
            WHEN NOT reglas_v2 THEN NULL::text[]
            ELSE array_remove(ARRAY[
            CASE WHEN tardia AND justificacion IS NOT NULL THEN 'Regularizada: '::text || justificacion
                 WHEN tardia THEN 'Enviada fuera de plazo'::text END,
            CASE WHEN marcadas < esperadas THEN (esperadas - marcadas) || ' actividad(es) sin responder'::text END,
            CASE WHEN n_cat > 0 AND cat_revisadas < n_cat THEN 'Cierre de bodega incompleto'::text END,
            CASE WHEN (parciales + no_realizadas) > 0 THEN (parciales + no_realizadas) || ' incumplimiento(s)'::text END,
            CASE WHEN na_sin_motivo > 0 THEN na_sin_motivo || ' "No aplica" sin motivo'::text END,
            CASE WHEN na_no_admitido > 0 THEN '"No aplica" en actividad diaria'::text END,
            CASE WHEN contradicciones > 0 THEN contradicciones || ' contradicción(es) con el WMS'::text END,
            CASE WHEN incoherentes > 0 THEN 'Realizado con tema "sin…"'::text END,
            CASE WHEN pend_personas IS NOT NULL THEN 'HH.EE. pendientes: '::text || pend_personas END], NULL::text)
        END AS desvios,
    pend_personas,
    COALESCE(tardia AND justificacion IS NOT NULL, false) AS regularizada
   FROM x;

create or replace view public.v_log_bit_cumplimiento as
 WITH cfg AS (
         SELECT COALESCE(( SELECT config_sistema.valor FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_inicio_obligatorio'::text), '2026-10-01'::text)::date AS inicio,
            string_to_array(COALESCE(( SELECT config_sistema.valor FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_dias_obligatorios'::text), '1,2,3,4,5,6'::text), ','::text)::integer[] AS dias,
            string_to_array(COALESCE(( SELECT config_sistema.valor FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_bodegas'::text), 'cd_mp,lg,mp,la'::text), ','::text) AS bods,
            (now() AT TIME ZONE 'America/Santiago'::text) AS ahora,
            COALESCE(( SELECT config_sistema.valor FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_reglas_v2_desde'::text), '2026-12-04'::text)::date AS v2,
            COALESCE(( SELECT config_sistema.valor FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_calendario_desde'::text), '2026-12-01'::text)::date AS cal
        ), grid AS (
         SELECT s.codigo AS sucursal_codigo,
            s.nombre AS bodega,
            d.d::date AS fecha,
            EXTRACT(isodow FROM d.d)::integer = ANY (cfg.dias) AS en_malla
           FROM cfg
             JOIN log_sucursales s ON s.codigo = ANY (cfg.bods)
             CROSS JOIN LATERAL generate_series(LEAST(cfg.inicio, COALESCE(( SELECT min(log_bitacora.fecha) AS min
                   FROM log_bitacora), cfg.inicio))::timestamp with time zone, cfg.ahora::date::timestamp with time zone, '1 day'::interval) d(d)
        ), esp AS (
         SELECT v_log_bit_checklist.sucursal_codigo, count(*)::integer AS esperadas
           FROM v_log_bit_checklist
          GROUP BY v_log_bit_checklist.sucursal_codigo
        ), cats AS (
         SELECT log_bit_check_categorias.sucursal_codigo, count(*)::integer AS n_cat
           FROM log_bit_check_categorias
          WHERE log_bit_check_categorias.activo
          GROUP BY log_bit_check_categorias.sucursal_codigo
        ), cc AS (
         SELECT log_bitacora_cat_check.bitacora_id,
            count(*) FILTER (WHERE log_bitacora_cat_check.no_revisada OR log_bitacora_cat_check.ordenada IS NOT NULL AND log_bitacora_cat_check.en_ubicacion IS NOT NULL AND log_bitacora_cat_check.etiquetada IS NOT NULL AND log_bitacora_cat_check.sin_danos IS NOT NULL AND log_bitacora_cat_check.acceso_despejado IS NOT NULL)::integer AS revisadas,
            count(*) FILTER (WHERE NOT log_bitacora_cat_check.no_revisada AND ('OBSERVADO'::text = log_bitacora_cat_check.ordenada OR 'OBSERVADO'::text = log_bitacora_cat_check.en_ubicacion OR 'OBSERVADO'::text = log_bitacora_cat_check.etiquetada OR 'OBSERVADO'::text = log_bitacora_cat_check.sin_danos OR 'OBSERVADO'::text = log_bitacora_cat_check.acceso_despejado))::integer AS observadas
           FROM log_bitacora_cat_check
          GROUP BY log_bitacora_cat_check.bitacora_id
        ), tur AS (
         SELECT log_bitacora_turnos.bitacora_id,
            count(*)::integer AS n_tur,
            count(*) FILTER (WHERE log_bitacora_turnos.presencia <> 'PRESENTE'::text)::integer AS ausencias,
            COALESCE(sum(log_bitacora_turnos.hh_extra), 0::numeric) AS hh_extra
           FROM log_bitacora_turnos
          GROUP BY log_bitacora_turnos.bitacora_id
        ), dia AS (
         SELECT g.sucursal_codigo,
            g.bodega,
            g.fecha,
            g.en_malla,
            c.fecha IS NOT NULL AS con_calendario,
            c.codigo,
            c.fuente,
            c.personas,
            -- Sábado sin planificar en una bodega que no abre los sábados: si igual hubo bitácora, operó
            COALESCE(c.codigo = 'SIN_JORNADA'::text AND (b.estado = ANY (ARRAY['ENVIADO'::text, 'VALIDADO'::text, 'OBSERVADO'::text])), false) AS por_bitacora,
            c.opera,
            c.motivo AS motivo_cal,
            COALESCE(c.plazo_local, (g.fecha + 1)::timestamp without time zone + COALESCE(pz.hora, '09:00:00'::time without time zone)::interval) AS plazo_local,
            ex.id AS just_id,
            ex.motivo AS just_motivo,
            ex.resultado AS just_resultado,
            ex.comentario AS just_comentario,
            ex.creado_nombre AS just_por,
            ex.created_at AS just_at,
            b.id AS bitacora_id
           FROM grid g
             CROSS JOIN cfg
             LEFT JOIN log_bitacora b ON b.sucursal_codigo = g.sucursal_codigo AND b.fecha = g.fecha
             LEFT JOIN log_bit_calendario c ON c.sucursal_codigo = g.sucursal_codigo AND c.fecha = g.fecha AND g.fecha >= cfg.cal
             LEFT JOIN LATERAL ( SELECT p.hora FROM log_bit_plazos p WHERE p.desde <= g.fecha ORDER BY p.desde DESC LIMIT 1) pz ON true
             LEFT JOIN LATERAL ( SELECT x.id, x.motivo, x.resultado, x.comentario, x.creado_nombre, x.created_at
                   FROM log_bit_excepciones x
                  WHERE x.activo AND x.fecha = g.fecha AND (x.sucursal_codigo IS NULL OR x.sucursal_codigo = g.sucursal_codigo)
                  ORDER BY x.sucursal_codigo
                 LIMIT 1) ex ON true
          WHERE g.en_malla OR b.id IS NOT NULL
        ), base AS (
         SELECT d.sucursal_codigo,
            d.bodega,
            d.fecha,
                CASE WHEN d.con_calendario THEN d.opera OR d.por_bitacora ELSE d.en_malla END AS es_dia_habil,
                CASE WHEN d.just_resultado = 'EXCLUIR'::text THEN d.just_motivo END AS excepcion,
            d.plazo_local,
            cfg.ahora,
            b.id AS bitacora_id,
            b.estado,
            b.responsable_nombre,
            b.enviado_at,
            (b.enviado_at AT TIME ZONE 'America/Santiago'::text) AS enviado_local,
            b.validado_nombre,
            b.validado_at,
            b.obs_validacion,
            COALESCE(v.esperadas, e.esperadas, 0) AS esperadas,
            COALESCE(v.marcadas, 0) AS marcadas,
            COALESCE(v.realizadas, 0) AS realizadas,
            COALESCE(v.parciales, 0) AS parciales,
            COALESCE(v.no_realizadas, 0) AS no_realizadas,
            COALESCE(v.no_aplica, 0) AS no_aplica,
            COALESCE(c.n_cat, 0) AS n_cat,
            COALESCE(k.revisadas, 0) AS cat_revisadas,
            COALESCE(k.observadas, 0) AS cat_observadas,
            COALESCE(t.n_tur, 0) AS n_turnos,
            COALESCE(t.ausencias, 0) AS ausencias,
            COALESCE(t.hh_extra, 0::numeric) AS hh_extra,
            COALESCE(v.realizadas_validas, 0) AS realizadas_validas,
            COALESCE(v.na_validos, 0) AS na_validos,
            COALESCE(v.na_sin_motivo, 0) AS na_sin_motivo,
            COALESCE(v.na_no_admitido, 0) AS na_no_admitido,
            COALESCE(v.contradicciones, 0) AS contradicciones,
            COALESCE(v.incoherentes, 0) AS incoherentes,
            d.fecha >= cfg.v2 AS reglas_v2,
            COALESCE(v.validacion_auto, false) AS validacion_auto,
            v.desvios,
            d.fecha >= cfg.inicio AS ya_rige,
            d.con_calendario,
                CASE WHEN d.con_calendario AND NOT (d.opera OR d.por_bitacora) THEN d.motivo_cal END AS motivo_dia,
                CASE WHEN NOT d.con_calendario THEN 'Lunes a sábado (regla anterior)'::text
                     WHEN d.por_bitacora THEN 'Bitácora enviada (día sin jornada habitual)'::text
                     WHEN d.fuente = 'PLANIFICADOR'::text THEN 'Planificador'::text
                     WHEN d.fuente = 'JUSTIFICACION'::text THEN 'Justificación'::text
                     ELSE 'Calendario'::text END AS fuente_dia,
            d.personas AS personas_turno,
            d.just_id,
            d.just_motivo,
            d.just_resultado,
            d.just_comentario,
            d.just_por,
            d.just_at,
            COALESCE(v.regularizada, false) AS regularizada,
            v.pend_personas,
            CASE WHEN b.enviado_at IS NOT NULL THEN COALESCE(b.enviado_nombre, b.responsable_nombre) END AS enviado_por_nombre
           FROM dia d
             CROSS JOIN cfg
             LEFT JOIN log_bitacora b ON b.id = d.bitacora_id
             LEFT JOIN esp e ON e.sucursal_codigo = d.sucursal_codigo
             LEFT JOIN cats c ON c.sucursal_codigo = d.sucursal_codigo
             LEFT JOIN v_log_bit_eval v ON v.bitacora_id = b.id
             LEFT JOIN cc k ON k.bitacora_id = b.id
             LEFT JOIN tur t ON t.bitacora_id = b.id
        ), est AS (
         SELECT base.*,
                CASE
                    WHEN base.con_calendario AND NOT base.es_dia_habil THEN 'NO_OPERATIVO'::text
                    WHEN base.excepcion IS NOT NULL THEN 'EXCUSADO'::text
                    WHEN (base.estado = ANY (ARRAY['ENVIADO'::text, 'VALIDADO'::text, 'OBSERVADO'::text])) AND base.enviado_local <= base.plazo_local THEN 'A_TIEMPO'::text
                    WHEN base.estado = ANY (ARRAY['ENVIADO'::text, 'VALIDADO'::text, 'OBSERVADO'::text]) THEN 'TARDIO'::text
                    WHEN base.just_resultado = 'FUERA_DE_PLAZO'::text THEN 'TARDIO'::text
                    WHEN base.ahora <= base.plazo_local THEN 'EN_PLAZO'::text
                    WHEN base.bitacora_id IS NOT NULL THEN 'SIN_ENVIAR'::text
                    ELSE 'FALTANTE'::text
                END AS estado_registro
           FROM base
        )
 SELECT sucursal_codigo,
    bodega,
    fecha,
    es_dia_habil,
    excepcion,
    ya_rige AND es_dia_habil AND excepcion IS NULL AS obligatorio,
    plazo_local,
    ahora,
    bitacora_id,
    estado,
    responsable_nombre,
    enviado_at,
    enviado_local,
    validado_nombre,
    validado_at,
    obs_validacion,
    esperadas,
    marcadas,
    realizadas,
    parciales,
    no_realizadas,
    no_aplica,
    n_cat,
    cat_revisadas,
    cat_observadas,
    n_turnos,
    ausencias,
    hh_extra,
    estado_registro,
    round(100.0 * marcadas::numeric / NULLIF(esperadas, 0)::numeric, 1) AS completitud_pct,
        CASE
            WHEN bitacora_id IS NULL THEN NULL::numeric
            WHEN reglas_v2 THEN round(100.0 * realizadas_validas::numeric / NULLIF(esperadas - na_validos, 0)::numeric, 1)
            ELSE round(100.0 * realizadas::numeric / NULLIF(esperadas - no_aplica, 0)::numeric, 1)
        END AS cumplimiento_pct,
    round(100.0 * no_aplica::numeric / NULLIF(esperadas, 0)::numeric, 1) AS no_aplica_pct,
        CASE
            WHEN n_cat = 0 THEN NULL::numeric
            ELSE round(100.0 * cat_revisadas::numeric / n_cat::numeric, 1)
        END AS cierre_pct,
    estado_registro = 'A_TIEMPO'::text AND marcadas >= esperadas AND (n_cat = 0 OR cat_revisadas >= n_cat) AND (NOT reglas_v2 OR na_sin_motivo = 0 AND na_no_admitido = 0 AND contradicciones = 0 AND incoherentes = 0) AS conforme,
    realizadas_validas,
    na_validos,
    na_sin_motivo,
    na_no_admitido,
    contradicciones,
    incoherentes,
    reglas_v2,
    validacion_auto,
    desvios,
    COALESCE(estado = 'ENVIADO'::text AND reglas_v2 AND cardinality(desvios) > 0, false) AS requiere_revision,
    motivo_dia,
    fuente_dia,
    personas_turno,
    just_id AS justificacion_id,
    just_motivo AS justificacion_motivo,
    just_resultado AS justificacion_resultado,
    just_comentario AS justificacion_comentario,
    just_por AS justificado_por,
    just_at AS justificado_at,
    regularizada,
    pend_personas,
    enviado_por_nombre
   FROM est;

grant select on public.v_log_bit_eval, public.v_log_bit_cumplimiento to authenticated, service_role;

-- ── 8 · Rutinas diarias ──────────────────────────────────────────────────────
create or replace function public.fn_log_bit_autovalidar()
returns integer
language plpgsql
set search_path to 'public'
as $function$
DECLARE
  n integer := 0;
BEGIN
  UPDATE log_bitacora b
     SET estado = 'VALIDADO',
         validado_por = 'SISTEMA',
         validado_nombre = 'Validación automática',
         validado_at = now(),
         obs_validacion = 'Validada automáticamente: enviada a tiempo, completa, sin incumplimientos, '
                          || 'sin "No aplica" injustificados y sin contradicciones con el WMS.',
         updated_at = now()
    FROM v_log_bit_eval v
   WHERE v.bitacora_id = b.id
     AND b.estado = 'ENVIADO'
     AND v.reglas_v2
     AND cardinality(v.desvios) = 0
     AND (now() AT TIME ZONE 'America/Santiago') > public.fn_log_bit_plazo(b.sucursal_codigo, b.fecha);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$function$;

create or replace function public.fn_log_bit_diario()
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
DECLARE
  out jsonb := '{}'::jsonb;
  n integer;
BEGIN
  BEGIN n := fn_log_bit_calendario_refrescar(); out := out || jsonb_build_object('calendario_cambios', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('calendario_error', SQLERRM); END;
  BEGIN n := fn_log_bit_sync_dotacion(); out := out || jsonb_build_object('dotacion_desactivados', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('dotacion_error', SQLERRM); END;
  BEGIN n := fn_log_bit_refrescar_hhee(NULL); out := out || jsonb_build_object('hhee_actualizados', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('hhee_error', SQLERRM); END;
  BEGIN n := fn_log_bit_tarea_mermas(); out := out || jsonb_build_object('tareas_mermas_nuevas', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('mermas_error', SQLERRM); END;
  RETURN out;
END
$function$;

-- Después del plazo: revisa lo pendiente en Personas y recién ahí valida lo que quedó sin desvíos
create or replace function public.fn_log_bit_vencimiento()
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
DECLARE
  out jsonb := '{}'::jsonb;
  n integer;
BEGIN
  BEGIN n := fn_log_bit_calendario_refrescar(); out := out || jsonb_build_object('calendario_cambios', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('calendario_error', SQLERRM); END;
  BEGIN n := fn_log_bit_pendientes_refrescar(); out := out || jsonb_build_object('pendientes_revisadas', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('pendientes_error', SQLERRM); END;
  BEGIN n := fn_log_bit_autovalidar(); out := out || jsonb_build_object('autovalidadas', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('autovalidar_error', SQLERRM); END;
  RETURN out;
END
$function$;
revoke all on function public.fn_log_bit_vencimiento() from public, anon, authenticated;
grant execute on function public.fn_log_bit_vencimiento() to service_role;

-- Correo diario: las bitácoras cuyo plazo venció ese día, no las del día que todavía está abierto
create or replace function public.fn_bitacora_reporte_diario(p_fecha date default null)
returns text
language plpgsql
set search_path to 'public'
as $function$
DECLARE
  f date := COALESCE(p_fecha, (now() AT TIME ZONE 'America/Santiago')::date);
  dias text[] := ARRAY['lunes','martes','miércoles','jueves','viernes','sábado','domingo'];
  v_ids text[];
  txt text := ''; bloque text; sin_reportar text; n_sin int; n_riesgo int;
  n_aj int; monto_aj numeric;
BEGIN
  SELECT array_agg(v.bitacora_id) FILTER (WHERE v.estado IN ('ENVIADO','VALIDADO','OBSERVADO'))
    INTO v_ids
    FROM v_log_bit_cumplimiento v
   WHERE v.fecha BETWEEN f - 21 AND f - 1 AND v.plazo_local::date = f AND v.es_dia_habil;
  v_ids := COALESCE(v_ids, '{}');

  txt := 'BITÁCORA DE OPERACIONES — plazo del ' || to_char(f, 'DD-MM-YYYY') || E'\n\n';
  txt := txt || E'ENVÍO POR BODEGA\n';
  FOR bloque IN
    SELECT '· ' || v.bodega || ', ' || dias[extract(isodow FROM v.fecha)::int] || ' ' || to_char(v.fecha, 'DD-MM') || ': ' ||
           CASE v.estado_registro
             WHEN 'A_TIEMPO' THEN 'enviada a tiempo'
             WHEN 'TARDIO' THEN CASE WHEN v.bitacora_id IS NULL OR v.estado = 'BORRADOR'
                                     THEN 'sin enviar, cuenta como fuera de plazo (' || v.justificacion_motivo || ')'
                                     ELSE 'enviada FUERA DE PLAZO' END
             WHEN 'EXCUSADO' THEN 'excluida (' || v.justificacion_motivo || ')'
             WHEN 'SIN_ENVIAR' THEN 'QUEDÓ EN BORRADOR (no cuenta)'
             WHEN 'EN_PLAZO' THEN 'en plazo hasta las ' || to_char(v.plazo_local, 'HH24:MI')
             ELSE 'SIN BITÁCORA' END ||
           CASE WHEN v.estado IN ('ENVIADO','VALIDADO','OBSERVADO')
                THEN ' · ' || COALESCE(replace(rtrim(rtrim(v.cumplimiento_pct::text, '0'), '.'), '.', ','), '—') || '% (' || v.estado || ')' ||
                     CASE WHEN (v.parciales + v.no_realizadas) > 0 THEN ' · ' || (v.parciales + v.no_realizadas) || ' incumplida(s)' ELSE '' END
                ELSE '' END
      FROM v_log_bit_cumplimiento v
     WHERE v.fecha BETWEEN f - 21 AND f - 1 AND v.plazo_local::date = f AND v.es_dia_habil
     ORDER BY v.bodega, v.fecha
  LOOP txt := txt || bloque || E'\n'; END LOOP;

  -- Días que no se midieron entre la última operación y hoy
  bloque := NULL;
  SELECT string_agg('· ' || q.fecha_txt || ' — ' || q.motivo || ': ' || q.bodegas, E'\n' ORDER BY q.fecha) INTO bloque
    FROM (SELECT v.fecha, to_char(v.fecha, 'DD-MM') AS fecha_txt, v.motivo_dia AS motivo, string_agg(v.bodega, ', ' ORDER BY v.bodega) AS bodegas
            FROM v_log_bit_cumplimiento v
           WHERE v.estado_registro = 'NO_OPERATIVO' AND v.fecha < f
             AND v.fecha > (SELECT min(w.fecha) FROM v_log_bit_cumplimiento w
                             WHERE w.fecha BETWEEN f - 21 AND f - 1 AND w.plazo_local::date = f AND w.es_dia_habil)
           GROUP BY v.fecha, v.motivo_dia) q;
  IF bloque IS NOT NULL THEN txt := txt || E'\nDÍAS SIN OPERACIÓN\n' || bloque || E'\n'; END IF;

  SELECT count(*), string_agg(v.bodega || ' ' || to_char(v.fecha, 'DD-MM'), ', ' ORDER BY v.bodega, v.fecha) INTO n_sin, sin_reportar
    FROM v_log_bit_cumplimiento v
   WHERE v.fecha BETWEEN f - 21 AND f - 1 AND v.plazo_local::date = f AND v.obligatorio
     AND v.estado_registro IN ('FALTANTE', 'SIN_ENVIAR');
  IF n_sin > 0 THEN txt := txt || E'\n>> SIN REPORTAR: ' || sin_reportar || E'\n'; END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || a.nombre || COALESCE(' (' || l.tema || ')','') || ': ' ||
         CASE l.avance WHEN 'PARCIAL' THEN 'Parcial' ELSE 'No realizado' END ||
         ' — ' || COALESCE(l.motivo,'sin motivo'), E'\n' ORDER BY s.nombre, a.orden) INTO bloque
  FROM log_bitacora_lineas l JOIN log_bitacora b ON b.id=l.bitacora_id
  JOIN log_sucursales s ON s.codigo=b.sucursal_codigo
  JOIN log_bit_actividades a ON a.codigo=l.actividad_codigo
  WHERE b.id = ANY (v_ids) AND l.avance IN ('PARCIAL','NO_REALIZADO');
  IF bloque IS NOT NULL THEN txt := txt || E'\nINCUMPLIMIENTOS\n' || bloque || E'\n'; END IF;

  -- Horas extra sin decidir de esas bitácoras y de las anteriores que siguen abiertas
  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' ' || to_char(b.fecha, 'DD-MM') || ' — ' || p.nombre || ': ' ||
         replace(COALESCE(p.horas, 0)::text, '.', ',') || ' h, decide ' || COALESCE(p.aprobador, 'nadie asignado'), E'\n' ORDER BY b.fecha, s.nombre, p.nombre) INTO bloque
  FROM log_bitacora_pend_personas p JOIN log_bitacora b ON b.id=p.bitacora_id
  JOIN log_sucursales s ON s.codigo=b.sucursal_codigo
  WHERE p.motivo = 'HHEE' AND p.resuelto_at IS NULL AND b.estado IN ('ENVIADO','OBSERVADO');
  IF bloque IS NOT NULL THEN txt := txt || E'\nHORAS EXTRA SIN DECIDIR\n' || bloque || E'\n'; END IF;

  -- Control diario de aprobadores
  bloque := NULL;
  SELECT string_agg('· ' || COALESCE(s.nombre || ' — ', '') || q.nombre || ': ' || q.detalle ||
         CASE WHEN q.estado = 'DOS_APROBADORES' THEN ' (' || q.aprobador_organigrama || ' y ' || q.aprobador_usuario || ')'
              WHEN q.estado = 'OTRO_APROBADOR' THEN ' (' || q.aprobador || '; la jefatura es ' || q.jefatura_bodega || ')' ELSE '' END,
         E'\n' ORDER BY s.nombre, q.nombre) INTO bloque
  FROM fn_log_bit_aprobadores_base(NULL, f, false) q LEFT JOIN log_sucursales s ON s.codigo = q.bodega
  WHERE q.estado <> 'OK';
  IF bloque IS NOT NULL THEN txt := txt || E'\nAPROBADORES DE HORAS EXTRA POR CORREGIR\n' || bloque || E'\n'; END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || t.nombre || ' ' || COALESCE(t.apellido,'') || ': ' ||
         tu.presencia || COALESCE(' — ' || tu.observacion,''), E'\n' ORDER BY s.nombre, t.nombre) INTO bloque
  FROM log_bitacora_turnos tu JOIN log_bitacora b ON b.id=tu.bitacora_id
  JOIN log_sucursales s ON s.codigo=b.sucursal_codigo
  JOIN log_trabajadores t ON t.id=tu.trabajador_id
  WHERE b.id = ANY (v_ids) AND tu.presencia <> 'PRESENTE';
  IF bloque IS NOT NULL THEN txt := txt || E'\nDOTACIÓN — NOVEDADES\n' || bloque || E'\n'; END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || e.categoria || ': ' ||
         array_to_string(e.puntos_observados,', ') || ' (' || e.dias_pendiente || ' día(s))' ||
         COALESCE(' — ' || e.observacion,''), E'\n' ORDER BY e.dias_pendiente DESC) INTO bloque
  FROM v_log_bit_cat_estado e JOIN log_sucursales s ON s.codigo=e.sucursal_codigo
  WHERE e.pendiente AND COALESCE(e.dias_pendiente,0) >= 3;
  IF bloque IS NOT NULL THEN txt := txt || E'\nCATEGORÍAS SIN REGULARIZAR (3+ días)\n' || bloque || E'\n'; END IF;

  SELECT count(*), COALESCE(sum(dif_abs_clp),0) INTO n_aj, monto_aj
  FROM v_inv_ajuste_pendiente WHERE estado_respaldo = 'SIN_RESPALDO';
  IF n_aj > 0 THEN
    txt := txt || E'\nAJUSTES DE INVENTARIO SIN COMPROBANTE: ' || n_aj ||
           ' (' || to_char(monto_aj,'FM999G999G999') || ' CLP en diferencias)' || E'\n';
    bloque := NULL;
    SELECT string_agg('· ' || s.nombre || ' — ' || p.id || ' del ' || p.fecha ||
           ': ' || to_char(p.dif_abs_clp,'FM999G999G999') || ' CLP · ' ||
           p.dias_desde_cierre || ' días sin respaldar', E'\n' ORDER BY p.dias_desde_cierre DESC) INTO bloque
    FROM (SELECT * FROM v_inv_ajuste_pendiente
          WHERE estado_respaldo='SIN_RESPALDO' ORDER BY dias_desde_cierre DESC LIMIT 5) p
    JOIN log_sucursales s ON s.codigo = p.sucursal_codigo;
    IF bloque IS NOT NULL THEN txt := txt || bloque || E'\n'; END IF;
  END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || r.categoria || ': riesgo ' || r.indice_riesgo ||
         COALESCE(' · ' || r.dias_sin_inventario || ' días sin contar','') ||
         COALESCE(' · ERI ' || r.eri_historico || '%',''), E'\n' ORDER BY r.indice_riesgo DESC) INTO bloque
  FROM (SELECT * FROM v_log_cat_riesgo ORDER BY indice_riesgo DESC LIMIT 5) r
  JOIN log_sucursales s ON s.codigo=r.sucursal_codigo;
  IF bloque IS NOT NULL THEN txt := txt || E'\nPRIORIDAD DE INVENTARIO — TOP 5\n' || bloque || E'\n'; END IF;

  SELECT count(*) INTO n_riesgo FROM log_tareas
  WHERE estado IN ('PENDIENTE','EN_PROGRESO') AND fecha_limite IS NOT NULL AND fecha_limite < f;
  IF n_riesgo > 0 THEN txt := txt || E'\nTAREAS VENCIDAS: ' || n_riesgo || E'\n'; END IF;

  txt := txt || E'\nDetalle en el ERP: Logística → Bitácora.';
  RETURN txt;
END; $function$;

create or replace function public.fn_bitacora_enviar_reporte(p_fecha date default null)
returns text
language plpgsql
set search_path to 'public'
as $function$
DECLARE
  f      date := COALESCE(p_fecha, (now() AT TIME ZONE 'America/Santiago')::date);
  cuerpo text;
  n_tot  int;
  n_sin  int;
  asu    text;
  d      record;
  nid    text;
  n      int := 0;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE v.obligatorio AND v.estado_registro IN ('FALTANTE', 'SIN_ENVIAR'))
    INTO n_tot, n_sin
    FROM v_log_bit_cumplimiento v
   WHERE v.fecha BETWEEN f - 21 AND f - 1 AND v.plazo_local::date = f AND v.es_dia_habil;
  IF n_tot = 0 THEN RETURN 'ninguna bitácora vencía el ' || f; END IF;

  cuerpo := fn_bitacora_reporte_diario(f);
  asu := 'Bitácora de operaciones, plazo del ' || to_char(f, 'DD-MM') ||
         CASE WHEN n_sin > 0 THEN ' — ' || n_sin || ' sin enviar' ELSE ' — todas enviadas' END;

  FOR d IN SELECT x.id, x.correo, x.nombre FROM log_bit_destinatarios x WHERE x.activo AND x.tipo = 'DIRECTOR' ORDER BY x.id LOOP
    -- Idempotente: un solo envío por día y destinatario
    nid := 'NTF-BIT-' || to_char(f, 'YYYYMMDD') || '-' || d.id;
    CONTINUE WHEN EXISTS (SELECT 1 FROM notificaciones WHERE id = nid);
    INSERT INTO notificaciones (id, tipo, destino_correo, destino_nombre, asunto, mensaje,
                                fecha_envio, estado, usuario, rol, fecha, hora)
    VALUES (nid, 'Email', d.correo, d.nombre, asu, cuerpo, f, 'Pendiente', 'Sistema', 'director',
            to_char(f,'YYYY-MM-DD'), to_char(now() AT TIME ZONE 'America/Santiago','HH24:MI'));
    n := n + 1;
  END LOOP;
  RETURN n || ' correo(s) para el plazo del ' || f;
END;
$function$;

-- ── 9 · Informe por bodega (hoy sin programar): reconoce los estados nuevos ──
do $do$
declare v text;
begin
  v := pg_get_functiondef('public.fn_bitacora_informe_texto(date, text[], date)'::regprocedure);
  if position('NO_OPERATIVO' in v) = 0 then
    v := replace(v, $a$WHEN 'EXCUSADO'   THEN 'Excusado — ' || COALESCE(r.excepcion,'')$a$,
                    $b$WHEN 'EXCUSADO'   THEN 'Excusado — ' || COALESCE(r.excepcion,'')
        WHEN 'NO_OPERATIVO' THEN 'No operativo — ' || COALESCE(r.motivo_dia,'')$b$);
    if position('NO_OPERATIVO' in v) = 0 then
      raise warning 'fn_bitacora_informe_texto cambió desde que se escribió este archivo: revisar a mano';
    else
      execute v;
    end if;
  end if;
end $do$;

-- ── 10 · Primer cálculo y horarios ───────────────────────────────────────────
select public.fn_log_bit_calendario_refrescar(date '2026-12-01', null);

-- El plazo pasa a las 12:00: validar y avisar antes de esa hora no sirve. Los horarios son UTC y
-- quedan después de las 12:00 tanto en verano (13:10 y 13:20) como en invierno (12:10 y 12:20).
do $do$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('bitacora-vencimiento-diario', '10 16 * * *', 'SELECT public.fn_log_bit_vencimiento()');
    perform cron.schedule('bitacora-reporte-diario', '20 16 * * 1-6', 'SELECT fn_bitacora_enviar_reporte()');
  end if;
end $do$;
