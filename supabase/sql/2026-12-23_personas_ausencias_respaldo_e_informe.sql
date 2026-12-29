-- ═══════════════════════════════════════════════════════════════════
-- Personas · ausencias: respaldo opcional e informe en el planificador (E3)
-- Outlet de Puertas · 23-12-2026
--
-- 1. asis_ausencias guarda un archivo de respaldo opcional.
-- 2. Archivo privado rrhh-ausencias: lo suben y lo ven solo quienes pueden
--    clasificar a ese trabajador (fn_asis_puede_decidir) y Gestión de Personas.
--    La primera carpeta de la ruta es el código del trabajador.
-- 3. planificador_ausencias: días con turno y sin marcas del equipo de cada centro,
--    con su clasificación. La dirección ve los cuatro centros; la jefatura, el suyo.
--    No entrega el motivo de licencias ni permisos, que puede ser un dato de salud.
--
-- Es aditivo: la versión publicada funciona igual con o sin este archivo.
-- Vuelta atrás al final, comentada.
-- ═══════════════════════════════════════════════════════════════════
begin;

alter table public.asis_ausencias add column if not exists respaldo_path text;
alter table public.asis_ausencias add column if not exists respaldo_nombre text;

insert into storage.buckets (id, name, public, file_size_limit)
values ('rrhh-ausencias', 'rrhh-ausencias', false, 10485760)
on conflict (id) do nothing;

drop policy if exists rrhh_ausencias_obj_ins on storage.objects;
create policy rrhh_ausencias_obj_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'rrhh-ausencias'
              and case when split_part(name, '/', 1) ~ '^[0-9]{1,9}$' then public.fn_asis_puede_decidir(split_part(name, '/', 1)::integer) else false end);
drop policy if exists rrhh_ausencias_obj_sel on storage.objects;
create policy rrhh_ausencias_obj_sel on storage.objects for select to authenticated
  using (bucket_id = 'rrhh-ausencias'
         and case when split_part(name, '/', 1) ~ '^[0-9]{1,9}$' then public.fn_asis_puede_decidir(split_part(name, '/', 1)::integer) else false end);

create or replace function public.planificador_ausencias(p_desde date, p_hasta date)
returns table (centro text, cod_contaline integer, nombre text, fecha date, clasificacion text, motivo text, gestionado_por text, gestionado_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select q.centro, q.cod_contaline, q.nombre, q.fecha, q.clase,
         case when q.clase in ('falta_injustificada', 'otro') then q.justificacion end,
         u.nombre, q.gestionado_at
    from (
      select e.centro, e.cod_contaline, e.nombre, j.fecha,
             coalesce(g.clasificacion, j.novedad_tipo, 'pendiente') as clase, g.justificacion, g.gestionado_por, g.gestionado_at
        -- planificador_dotacion_personas ya limita a los centros que ve el usuario
        from public.planificador_dotacion_personas() e
        join public.v_asis_jornadas j on j.cod_contaline = e.cod_contaline
        left join public.asis_ausencias g on g.cod_contaline = j.cod_contaline and g.fecha = j.fecha and g.activo
       where j.estado_dia = 'sin_marcas'
         and j.fecha between p_desde and least(p_hasta, p_desde + 366, (now() at time zone 'America/Santiago')::date - 1)
         and not coalesce(g.cuenta_trabajado, false)) q
    left join public.usuarios u on u.id = q.gestionado_por
   order by q.centro, q.nombre, q.fecha
$$;
revoke all on function public.planificador_ausencias(date, date) from public, anon;
grant execute on function public.planificador_ausencias(date, date) to authenticated;

commit;

-- Vuelta atrás:
-- drop function if exists public.planificador_ausencias(date, date);
-- drop policy if exists rrhh_ausencias_obj_ins on storage.objects;
-- drop policy if exists rrhh_ausencias_obj_sel on storage.objects;
-- (el archivo rrhh-ausencias y las columnas de respaldo se dejan: pueden tener documentos)
