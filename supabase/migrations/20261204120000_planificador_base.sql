-- =====================================================================
-- Planificación de turnos y tareas · Outlet de Puertas
-- Migración 1 de 2 (adaptada al ERP, 04-12-2026)
--
-- Base: paquete de Christian Reyes (20261203120000_planificador_base.sql).
-- Se conserva su diseño de documentos JSON, guardado con versión, historial,
-- registro de cambios y tiempo real. Cambios para integrarlo al ERP:
--   1. Sin tabla de permisos paralela: el rol y el centro salen de los accesos
--      del ERP (usuario_acceso, app logistica). planificador_permisos pasa a ser
--      una vista con las mismas columnas que usaba la página.
--   2. Centros amarrados a las sucursales del ERP y a las bodegas del WMS
--      (planificador_centros), para cruzar con Bitácora, Personas y movimientos.
--   3. Marcha blanca: la jefatura entra solo cuando se habilita
--      (planificador_ajustes.jefatura_habilitada). Parte con dirección y gerencia.
--   4. Registro de cambios firmado por el servidor: quién, nombre, rol y hora
--      no los manda la página.
--   5. Sin datos de personas ni de ventas dentro del archivo público: la dotación
--      sale del organigrama de Personas y el historial de ventas llega con el
--      respaldo del Director (paso 7 del LEEME) o con la carga de Ventas por hora.
--   6. Valor de la hora extra desde Personas (v_asis_costo_hhee) y recargo del
--      exceso sobre 2 h diarias desde rrhh_hhee_param.factor_exceso.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Centros de la planificación ↔ sucursales del ERP ↔ bodegas del WMS
-- ---------------------------------------------------------------------
create table if not exists public.planificador_centros (
  centro        text primary key check (centro in ('granja', 'maipu', 'angeles', 'cd')),
  nombre        text not null,
  sucursal_erp  text not null,          -- sucursales.id (Personas, ventas)
  bodega_log    text not null,          -- log_sucursales.codigo (Bitácora, WMS)
  tipo          text not null check (tipo in ('sucursal', 'cd')),
  orden         integer not null
);
insert into public.planificador_centros (centro, nombre, sucursal_erp, bodega_log, tipo, orden) values
  ('granja',  'La Granja',                    'suc-lg',    'lg',    'sucursal', 1),
  ('maipu',   'Tienda Maipú',                 'suc-maipu', 'mp',    'sucursal', 2),
  ('angeles', 'Los Ángeles',                  'suc-la',    'la',    'sucursal', 3),
  ('cd',      'Centro de distribución Maipú', 'suc-mp',    'cd_mp', 'cd',       4)
on conflict (centro) do update
  set nombre = excluded.nombre, sucursal_erp = excluded.sucursal_erp, bodega_log = excluded.bodega_log,
      tipo = excluded.tipo, orden = excluded.orden;
alter table public.planificador_centros enable row level security;
drop policy if exists planificador_centros_leer on public.planificador_centros;
create policy planificador_centros_leer on public.planificador_centros for select to authenticated using (true);
revoke all on public.planificador_centros from anon;
revoke insert, update, delete on public.planificador_centros from authenticated;

-- ---------------------------------------------------------------------
-- 2. Ajustes de acceso (solo el administrador del sistema los cambia)
-- ---------------------------------------------------------------------
create table if not exists public.planificador_ajustes (
  clave          text primary key,
  valor          jsonb not null,
  nota           text,
  actualizado_at timestamptz not null default now()
);
insert into public.planificador_ajustes (clave, valor, nota) values
  ('directores', '["USR-8336"]',
   'Usuarios del ERP (usuarios.id) con rol Director de Operaciones en la planificación. El administrador del sistema también lo es.'),
  ('jefatura_habilitada', 'false',
   'true = jefes de bodega, jefes de sucursal y coordinadores con acceso a Logística ven y planifican su centro. Marcha blanca: false.')
on conflict (clave) do nothing;
alter table public.planificador_ajustes enable row level security;
drop policy if exists planificador_ajustes_admin on public.planificador_ajustes;
create policy planificador_ajustes_admin on public.planificador_ajustes for all to authenticated
  using ((select public.fn_es_admin_sistema())) with check ((select public.fn_es_admin_sistema()));
revoke all on public.planificador_ajustes from anon;

-- ---------------------------------------------------------------------
-- 3. Permisos derivados del ERP
--    director : usuarios en ajustes.directores o administrador del sistema
--    gerencia : otros administradores de Logística (logistica_admin)
--    jefatura : jefe de bodega, jefe de sucursal o coordinador con sucursal
--               asignada, solo si la jefatura está habilitada
-- ---------------------------------------------------------------------
create or replace function public.planificador_permiso_de(p_usuario text)
returns table (rol text, centro text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_rol_erp text; v_activo boolean; v_suc text; v_acc record;
begin
  select u.rol, coalesce(u.activo, true), u.sucursal_id into v_rol_erp, v_activo, v_suc
    from public.usuarios u where u.id = p_usuario;
  if not found or not v_activo then return; end if;

  if v_rol_erp in ('admin', 'admin_sistema')
     or exists (select 1 from public.planificador_ajustes a where a.clave = 'directores' and a.valor ? p_usuario) then
    rol := 'director'; centro := null; return next; return;
  end if;

  if exists (select 1 from public.usuario_acceso ua
              where ua.usuario_id = p_usuario and ua.app_codigo = 'logistica' and ua.activo
                and ua.rol_id = 'logistica_admin') then
    rol := 'gerencia'; centro := null; return next; return;
  end if;

  if not coalesce((select a.valor = 'true'::jsonb from public.planificador_ajustes a where a.clave = 'jefatura_habilitada'), false) then
    return;
  end if;

  select ua.rol_id, coalesce(ua.sucursal_id, v_suc) as suc into v_acc
    from public.usuario_acceso ua
   where ua.usuario_id = p_usuario and ua.app_codigo = 'logistica' and ua.activo
     and ua.rol_id in ('logistica_jefe_bodega', 'logistica_coordinador', 'logistica_jefe_sucursal', 'logistica_coordinador_suc')
   order by case ua.rol_id when 'logistica_jefe_bodega' then 1 when 'logistica_jefe_sucursal' then 2 else 3 end
   limit 1;
  if not found then return; end if;

  -- Misma regla que Logística (mapSucErpALog): suc-mp es el CD, salvo para roles de tienda.
  centro := case
    when v_acc.suc = 'suc-lg'    then 'granja'
    when v_acc.suc = 'suc-la'    then 'angeles'
    when v_acc.suc = 'suc-maipu' then 'maipu'
    when v_acc.suc = 'suc-cd'    then 'cd'
    when v_acc.suc = 'suc-mp'    then case when v_acc.rol_id in ('logistica_jefe_sucursal', 'logistica_coordinador_suc') then 'maipu' else 'cd' end
  end;
  if centro is null then return; end if;
  rol := 'jefatura'; return next;
end $$;

create or replace function public.planificador_rol() returns text
language sql stable security definer set search_path = public as $$
  select p.rol from public.planificador_permiso_de(public.fn_usuario_sesion()) p
$$;
create or replace function public.planificador_centro() returns text
language sql stable security definer set search_path = public as $$
  select p.centro from public.planificador_permiso_de(public.fn_usuario_sesion()) p
$$;
create or replace function public.planificador_es_directivo() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.planificador_rol() in ('director', 'gerencia'), false)
$$;

-- Permiso de la sesión (lo usa el menú de Logística).
create or replace function public.planificador_mi_permiso()
returns table (rol text, centro text, nombre text)
language sql stable security definer set search_path = public as $$
  select p.rol, p.centro, coalesce(nullif(u.nombre_display, ''), u.nombre)
    from public.usuarios u
    cross join lateral public.planificador_permiso_de(u.id) p
   where u.auth_uid = auth.uid()
   limit 1
$$;

-- Compatibilidad con la página: mismas columnas que la tabla del paquete original.
-- Cada usuario ve su propio permiso; dirección y gerencia ven todos.
create or replace view public.planificador_permisos with (security_invoker = true) as
select u.auth_uid                                  as usuario_id,
       coalesce(nullif(u.nombre_display, ''), u.nombre) as nombre,
       p.rol,
       p.centro,
       true                                        as activo
  from public.usuarios u
  cross join lateral public.planificador_permiso_de(u.id) p
 where u.auth_uid is not null
   and (u.auth_uid = auth.uid() or (select public.planificador_es_directivo()));

revoke all on function public.planificador_permiso_de(text) from public, anon;
revoke all on function public.planificador_rol() from public, anon;
revoke all on function public.planificador_centro() from public, anon;
revoke all on function public.planificador_es_directivo() from public, anon;
revoke all on function public.planificador_mi_permiso() from public, anon;
grant execute on function public.planificador_permiso_de(text), public.planificador_rol(), public.planificador_centro(),
  public.planificador_es_directivo(), public.planificador_mi_permiso() to authenticated;
revoke all on public.planificador_permisos from anon;
grant select on public.planificador_permisos to authenticated;

-- ---------------------------------------------------------------------
-- 4. Documentos de la planificación (igual que el paquete)
-- ---------------------------------------------------------------------
create table if not exists public.planificador_documentos (
  path            text primary key
                  check (path ~ '^(centros|semanas|ventas|costos|planner)/[A-Za-z0-9_-]+$'),
  tipo            text generated always as (split_part(path, '/', 1)) stored,
  centro          text generated always as (
                    case
                      when split_part(path, '/', 1) in ('centros', 'costos') then nullif(split_part(path, '/', 2), 'general')
                      when split_part(path, '/', 1) in ('semanas', 'ventas') then split_part(split_part(path, '/', 2), '_', 1)
                    end) stored,
  data            jsonb not null,
  version         integer not null default 1 check (version > 0),
  actualizado_por uuid default auth.uid(),
  actualizado_at  timestamptz not null default now()
);
create index if not exists planificador_documentos_tipo_centro on public.planificador_documentos (tipo, centro);
alter table public.planificador_documentos enable row level security;

drop policy if exists planificador_docs_leer on public.planificador_documentos;
create policy planificador_docs_leer on public.planificador_documentos for select to authenticated using (
  (select public.planificador_es_directivo())
  or ((select public.planificador_rol()) = 'jefatura' and (
        path = 'centros/general'
        or (tipo in ('centros', 'semanas', 'ventas') and centro = (select public.planificador_centro()))))
  -- costos/<centro>: el valor de la hora extra solo lo ven dirección y gerencia.
);
drop policy if exists planificador_docs_crear on public.planificador_documentos;
create policy planificador_docs_crear on public.planificador_documentos for insert to authenticated with check (
  (select public.planificador_es_directivo())
  or ((select public.planificador_rol()) = 'jefatura' and tipo in ('centros', 'semanas') and centro = (select public.planificador_centro()))
);
drop policy if exists planificador_docs_modificar on public.planificador_documentos;
create policy planificador_docs_modificar on public.planificador_documentos for update to authenticated
  using (
    (select public.planificador_es_directivo())
    or ((select public.planificador_rol()) = 'jefatura' and tipo in ('centros', 'semanas') and centro = (select public.planificador_centro())))
  with check (
    (select public.planificador_es_directivo())
    or ((select public.planificador_rol()) = 'jefatura' and tipo in ('centros', 'semanas') and centro = (select public.planificador_centro())));
drop policy if exists planificador_docs_eliminar on public.planificador_documentos;
create policy planificador_docs_eliminar on public.planificador_documentos for delete to authenticated
  using ((select public.planificador_rol()) = 'director');
revoke all on public.planificador_documentos from anon;

-- ---------------------------------------------------------------------
-- 5. Guardado con control de versión (igual que el paquete)
-- ---------------------------------------------------------------------
create or replace function public.planificador_guardar(p_path text, p_data jsonb, p_version integer)
returns integer
language plpgsql security invoker set search_path = public as $$
declare
  v_nueva integer;
begin
  if p_version is null or p_version = 0 then
    insert into public.planificador_documentos (path, data, version)
    values (p_path, p_data, 1)
    on conflict (path) do nothing
    returning version into v_nueva;
    if v_nueva is null then
      raise exception 'Conflicto de versión en %: el documento ya existe', p_path using errcode = 'P0409';
    end if;
    return v_nueva;
  end if;

  update public.planificador_documentos
     set data = p_data, version = version + 1, actualizado_por = auth.uid(), actualizado_at = now()
   where path = p_path and version = p_version
  returning version into v_nueva;

  if v_nueva is null then
    if exists (select 1 from public.planificador_documentos where path = p_path and version = p_version) then
      raise exception 'Sin permiso para guardar %', p_path using errcode = '42501';
    end if;
    if exists (select 1 from public.planificador_documentos where path = p_path) then
      raise exception 'Conflicto de versión en %: otra persona guardó antes', p_path using errcode = 'P0409';
    end if;
    raise exception 'Sin permiso para guardar %', p_path using errcode = '42501';
  end if;
  return v_nueva;
end $$;
revoke all on function public.planificador_guardar(text, jsonb, integer) from public, anon;
grant execute on function public.planificador_guardar(text, jsonb, integer) to authenticated;

-- ---------------------------------------------------------------------
-- 6. Historial de versiones (igual que el paquete)
-- ---------------------------------------------------------------------
create table if not exists public.planificador_historial (
  id            bigserial primary key,
  path          text not null,
  version       integer,
  accion        text not null check (accion in ('INSERT', 'UPDATE', 'DELETE')),
  data          jsonb,
  usuario_id    uuid,
  registrado_at timestamptz not null default now()
);
create index if not exists planificador_historial_path on public.planificador_historial (path, registrado_at desc);

create or replace function public.planificador_registrar_historial() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and exists (
       select 1 from public.planificador_historial h
        where h.path = new.path and h.registrado_at > now() - interval '10 minutes') then
    return new;
  end if;
  insert into public.planificador_historial (path, version, accion, data, usuario_id)
  values (coalesce(new.path, old.path), coalesce(new.version, old.version), tg_op,
          case when tg_op = 'DELETE' then old.data else new.data end, auth.uid());
  return coalesce(new, old);
end $$;
revoke all on function public.planificador_registrar_historial() from public, anon, authenticated;

drop trigger if exists planificador_historial_trg on public.planificador_documentos;
create trigger planificador_historial_trg
  after insert or update or delete on public.planificador_documentos
  for each row execute function public.planificador_registrar_historial();

alter table public.planificador_historial enable row level security;
drop policy if exists planificador_historial_leer on public.planificador_historial;
create policy planificador_historial_leer on public.planificador_historial for select to authenticated
  using ((select public.planificador_es_directivo()));
revoke all on public.planificador_historial from anon;
revoke insert, update, delete on public.planificador_historial from authenticated;

-- ---------------------------------------------------------------------
-- 7. Registro de cambios: solo se agregan filas, firmadas por el servidor
-- ---------------------------------------------------------------------
create table if not exists public.planificador_auditoria (
  id            text primary key,
  registrado_at timestamptz not null default now(),
  usuario_id    uuid not null default auth.uid(),
  nombre        text,
  rol           text,
  centro        text,          -- uno o varios centros separados por coma
  objeto        text not null,
  accion        text not null,
  detalle       text,
  motivo        text
);
create index if not exists planificador_auditoria_fecha on public.planificador_auditoria (registrado_at desc);

-- La página solo aporta qué pasó (objeto, acción, detalle, motivo, centro).
-- Quién, con qué nombre y rol, y cuándo, los pone la base.
create or replace function public.planificador_firmar_auditoria() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.usuario_id    := auth.uid();
  new.registrado_at := now();
  new.nombre        := (select coalesce(nullif(u.nombre_display, ''), u.nombre) from public.usuarios u where u.auth_uid = auth.uid() limit 1);
  new.rol           := public.planificador_rol();
  return new;
end $$;
revoke all on function public.planificador_firmar_auditoria() from public, anon, authenticated;
drop trigger if exists planificador_auditoria_firma on public.planificador_auditoria;
create trigger planificador_auditoria_firma
  before insert on public.planificador_auditoria
  for each row execute function public.planificador_firmar_auditoria();

alter table public.planificador_auditoria enable row level security;
drop policy if exists planificador_auditoria_crear on public.planificador_auditoria;
create policy planificador_auditoria_crear on public.planificador_auditoria for insert to authenticated
  with check (
    usuario_id = auth.uid() and (select public.planificador_rol()) is not null
    and ((select public.planificador_es_directivo()) or centro = (select public.planificador_centro())));
drop policy if exists planificador_auditoria_leer on public.planificador_auditoria;
create policy planificador_auditoria_leer on public.planificador_auditoria for select to authenticated using (
  (select public.planificador_es_directivo())
  or (select public.planificador_centro()) = any (string_to_array(coalesce(centro, ''), ',')));
revoke all on public.planificador_auditoria from anon;
revoke update, delete on public.planificador_auditoria from authenticated;

-- ---------------------------------------------------------------------
-- 8. Tiempo real (igual que el paquete)
-- ---------------------------------------------------------------------
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'planificador_documentos') then
    alter publication supabase_realtime add table public.planificador_documentos;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 9. Valor de la hora extra por centro desde Personas
--    Promedio del valor de la hora al 150 % (v_asis_costo_hhee) de las personas
--    de Operaciones del centro según el organigrama, último registro de cada una
--    en los últimos 90 días. El exceso sobre 2 h diarias se paga con
--    rrhh_hhee_param.factor_exceso (política: 1,5 las dos primeras, 1,8 el exceso).
-- ---------------------------------------------------------------------
create or replace function public.planificador_valor_hora_calculo()
returns table (centro text, valor_hora_extra integer, factor_exceso numeric, personas integer)
language sql stable security definer set search_path = public as $$
  with fx as (
    select coalesce((select p.valor::numeric from public.rrhh_hhee_param p where p.clave = 'factor_exceso'), 1.8) as f
  ), oper as (
    select distinct c.centro, a.cod_contaline
      from public.planificador_centros c
      join public.org_cargos oc on oc.sucursal_id = c.sucursal_erp and oc.activo and oc.area = 'Operaciones'
      join public.org_asignaciones a on a.cargo_id = oc.id and a.activo and a.cod_contaline is not null
  ), ultimo as (
    select distinct on (o.centro, v.cod_contaline) o.centro, v.valor_hora_150
      from oper o
      join public.v_asis_costo_hhee v on v.cod_contaline = o.cod_contaline
     where v.fecha >= current_date - 90 and v.valor_hora_150 > 0
     order by o.centro, v.cod_contaline, v.fecha desc
  )
  select c.centro, round(avg(u.valor_hora_150))::integer, (select f from fx), count(u.valor_hora_150)::integer
    from public.planificador_centros c
    left join ultimo u on u.centro = c.centro
   group by c.centro, c.orden
   order by c.orden
$$;
revoke all on function public.planificador_valor_hora_calculo() from public, anon, authenticated;

-- Consulta para dirección y gerencia (por ejemplo, para comparar con el valor que usa la planificación).
create or replace function public.planificador_valor_hora_personas()
returns table (centro text, valor_hora_extra integer, factor_exceso numeric, personas integer)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.planificador_es_directivo() then
    raise exception 'Sin permiso para ver costos de horas extra' using errcode = '42501';
  end if;
  return query select * from public.planificador_valor_hora_calculo();
end $$;
revoke all on function public.planificador_valor_hora_personas() from public, anon;
grant execute on function public.planificador_valor_hora_personas() to authenticated;

insert into public.planificador_documentos (path, data)
select 'costos/' || v.centro,
       jsonb_build_object('valorHoraExtra', v.valor_hora_extra, 'factorExceso', v.factor_exceso,
                          'fuente', 'Personas: promedio del valor hora al 150 % del equipo de Operaciones (' || v.personas || ' personas)',
                          'calculado', to_char((now() at time zone 'America/Santiago')::date, 'YYYY-MM-DD'))
  from public.planificador_valor_hora_calculo() v
 where v.valor_hora_extra is not null
on conflict (path) do nothing;

-- ---------------------------------------------------------------------
-- 10. Dotación desde Personas (organigrama vigente)
--     Mismo origen que la precarga del paquete: cargos de Operaciones y jefe de
--     tienda de cada sucursal, con la persona asignada hoy. La página sugiere el
--     rol en operaciones y deja fuera a quien no pertenece.
-- ---------------------------------------------------------------------
create or replace function public.planificador_dotacion_personas()
returns table (centro text, nombre text, organigrama text, cod_contaline integer, rol_codigo text)
language sql stable security definer set search_path = public as $$
  select x.centro, x.nombre, x.organigrama, x.cod_contaline, x.rol_codigo
    from (
      select distinct on (c.centro, e.cod_contaline)
             c.centro, c.orden, e.nombre, oc.nombre as organigrama, e.cod_contaline, oc.rol_codigo, oc.orden as orden_cargo
        from public.planificador_centros c
        join public.org_cargos oc on oc.sucursal_id = c.sucursal_erp and oc.activo
                                 and (oc.area = 'Operaciones' or oc.rol_codigo = 'jefe_tienda')
        join public.org_asignaciones a on a.cargo_id = oc.id and a.activo
                                      and (a.hasta is null or a.hasta >= (now() at time zone 'America/Santiago')::date)
        join public.rrhh_empleados e on e.cod_contaline = a.cod_contaline and e.fusionada_en is null
                                    and (e.fecha_egreso is null or e.fecha_egreso >= (now() at time zone 'America/Santiago')::date)
       where public.planificador_es_directivo() or c.centro = public.planificador_centro()
       order by c.centro, e.cod_contaline, a.es_principal desc nulls last, oc.orden
    ) x
   order by x.orden, x.orden_cargo, x.nombre
$$;
revoke all on function public.planificador_dotacion_personas() from public, anon;
grant execute on function public.planificador_dotacion_personas() to authenticated;

-- ---------------------------------------------------------------------
-- 11. Correspondencia Bitácora ↔ tareas de la planificación, por código
--     (el paquete usaba nombres; la Bitácora v2 ya no tiene MADEROS)
-- ---------------------------------------------------------------------
create table if not exists public.planificador_mapeo_bitacora (
  actividad_codigo text primary key references public.log_bit_actividades (codigo),
  tareas_plan      text[] not null,
  comentario       text
);
insert into public.planificador_mapeo_bitacora (actividad_codigo, tareas_plan, comentario) values
  ('CHARLA',         '{charla}',           'Hito automático de 5 minutos al inicio del turno'),
  ('LIMPIEZA',       '{ordenLimpieza}',    null),
  ('ORDEN',          '{ordenLimpieza}',    null),
  ('RECEPCION',      '{recepcion}',        'Cruza con eventos de camión, contenedor o proveedor'),
  ('REPOSICIONES',   '{reposicion,carga}', 'Centro de distribución: carga; sucursal: reposición a sala'),
  ('DESPACHO',       '{despacho,carga}',   null),
  ('ALMACENAJE',     '{almacenaje}',       null),
  ('INV_CICLICO',    '{inventario}',       'Quincenal, miércoles después de la jornada'),
  ('INV_GENERAL',    '{}',                 'Actividad programada con fecha (planificador_v_programadas), no horas de la grilla'),
  ('ETIQUETADO',     '{etiquetado}',       null),
  ('CAMBIO_PALLETS', '{cambioPallets}',    null),
  ('REPO_SALA',      '{reposicion}',       'Solo sucursales'),
  ('RETIRO_CLI',     '{despacho}',         'Solo sucursales')
on conflict (actividad_codigo) do nothing;
alter table public.planificador_mapeo_bitacora enable row level security;
drop policy if exists planificador_mapeo_leer on public.planificador_mapeo_bitacora;
create policy planificador_mapeo_leer on public.planificador_mapeo_bitacora for select to authenticated using (true);
drop policy if exists planificador_mapeo_editar on public.planificador_mapeo_bitacora;
create policy planificador_mapeo_editar on public.planificador_mapeo_bitacora for all to authenticated
  using ((select public.planificador_rol()) = 'director') with check ((select public.planificador_rol()) = 'director');
revoke all on public.planificador_mapeo_bitacora from anon;
