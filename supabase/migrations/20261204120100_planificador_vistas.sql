-- =====================================================================
-- Planificación de turnos y tareas · Outlet de Puertas
-- Migración 2 de 2 (adaptada al ERP, 04-12-2026): vistas relacionales.
--
-- Base: 20261203120100_planificador_vistas.sql del paquete. Mismas columnas,
-- más sucursal_codigo (bodega del WMS y la Bitácora: lg, mp, la, cd_mp) al final.
-- Todas son SECURITY INVOKER: cada usuario ve solo lo que las políticas le permiten.
-- Cambios: la correspondencia con la Bitácora va por código de actividad y la
-- vista de cumplimiento plan contra Bitácora queda conectada (era una plantilla).
-- =====================================================================

create or replace view public.planificador_v_dotacion with (security_invoker = true) as
select d.centro,
       p->>'id'                         as persona_id,
       p->>'nombre'                     as nombre,
       p->>'cargo'                      as cargo,
       coalesce(p->>'estado', 'Activo') as estado,
       p->>'colacion'                   as colacion_habitual,
       p->>'erpPersonaId'               as erp_persona_id,
       c.bodega_log                     as sucursal_codigo
  from public.planificador_documentos d
  join public.planificador_centros c on c.centro = d.centro
 cross join lateral jsonb_array_elements(coalesce(d.data->'dotacion', '[]'::jsonb)) p
 where d.tipo = 'centros' and d.centro is not null;

-- Turno planificado por persona y día. El turno oficial sigue siendo el de Workera:
-- esta vista sirve para comparar el plan con lo programado y lo marcado.
create or replace view public.planificador_v_turnos with (security_invoker = true) as
select d.centro,
       (d.data->>'lunes')::date              as semana,
       d.data->>'estado'                     as estado_semana,
       dia.key::date                         as fecha,
       t.key                                 as persona_id,
       t.value->>'estado'                    as asistencia_plan,
       t.value->>'entrada'                   as entrada,
       t.value->>'salida'                    as salida,
       coalesce(t.value->>'colacionHora', t.value->>'colacion') as colacion,
       coalesce((t.value->>'extraAntes')::int, 0)   as extra_antes_min,
       coalesce((t.value->>'extraDespues')::int, 0) as extra_despues_min,
       c.bodega_log                          as sucursal_codigo
  from public.planificador_documentos d
  join public.planificador_centros c on c.centro = d.centro
 cross join lateral jsonb_each(d.data->'dias') dia
 cross join lateral jsonb_each(coalesce(dia.value->'turnos', '{}'::jsonb)) t
 where d.tipo = 'semanas';

create or replace view public.planificador_v_horas_tarea with (security_invoker = true) as
select d.centro,
       dia.key::date        as fecha,
       cel.key              as persona_id,
       b.tarea,
       count(*) * 0.5       as horas,
       c.bodega_log         as sucursal_codigo
  from public.planificador_documentos d
  join public.planificador_centros c on c.centro = d.centro
 cross join lateral jsonb_each(d.data->'dias') dia
 cross join lateral jsonb_each(coalesce(dia.value->'celdas', '{}'::jsonb)) cel
 cross join lateral jsonb_array_elements_text(cel.value) with ordinality b(tarea, bloque)
 where d.tipo = 'semanas' and b.tarea <> '' and b.tarea not in ('colacion', 'ausente')
 group by d.centro, dia.key, cel.key, b.tarea, c.bodega_log;

create or replace view public.planificador_v_eventos with (security_invoker = true) as
select d.centro,
       dia.key::date                                     as fecha,
       e->>'id'                                          as evento_id,
       coalesce(e->>'origen', 'manual')                  as origen,
       e->>'nombre'                                      as nombre,
       e->>'tarea'                                       as tarea,
       e->>'hora'                                        as hora,
       (e->>'duracion')::int                             as duracion_min,
       coalesce((e->>'personas')::int, 0)                as personas_requeridas,
       nullif(e->>'cantidad', '')                        as volumen_plan,
       e->>'unidad'                                      as unidad,
       coalesce((e->>'anulado')::boolean, false)         as anulado,
       e->>'detalle'                                     as detalle,
       c.bodega_log                                      as sucursal_codigo
  from public.planificador_documentos d
  join public.planificador_centros c on c.centro = d.centro
 cross join lateral jsonb_each(d.data->'dias') dia
 cross join lateral jsonb_array_elements(coalesce(dia.value->'eventos', '[]'::jsonb)) e
 where d.tipo = 'semanas';

create or replace view public.planificador_v_horas_extra_plan with (security_invoker = true) as
select d.centro, f.key::date as fecha, p.key as persona_id, (p.value)::numeric as horas, c.bodega_log as sucursal_codigo
  from public.planificador_documentos d
  join public.planificador_centros c on c.centro = d.centro
 cross join lateral jsonb_each(coalesce(d.data->'extraPlan', '{}'::jsonb)) f
 cross join lateral jsonb_each(f.value) p
 where d.tipo = 'centros' and d.centro is not null;

create or replace view public.planificador_v_horas_extra_no_planificadas with (security_invoker = true) as
select d.centro,
       (x->>'fecha')::date      as fecha,
       x->>'pid'                as persona_id,
       x->>'desde'              as desde,
       x->>'hasta'              as hasta,
       x->>'tarea'              as tarea,
       x->>'contingenciaNombre' as contingencia,
       x->>'tipo'               as tipo,
       x->>'validacionFM'       as validacion_fuerza_mayor,
       x->>'origen'             as origen,
       x                        as registro,
       c.bodega_log             as sucursal_codigo
  from public.planificador_documentos d
  join public.planificador_centros c on c.centro = d.centro
 cross join lateral jsonb_array_elements(coalesce(d.data->'real'->'noPlanificadas', '[]'::jsonb)) x
 where d.tipo = 'semanas';

create or replace view public.planificador_v_programadas with (security_invoker = true) as
select a->>'id'                 as programada_id,
       a->>'tipo'               as tipo,
       a->>'nombre'             as nombre,
       (a->>'desde')::date      as desde,
       coalesce(nullif(a->>'hasta', ''), a->>'desde')::date as hasta,
       a->>'estado'             as estado,
       array(select jsonb_array_elements_text(a->'centros')) as centros,
       a->>'motivoCancelacion'  as motivo_cancelacion,
       jsonb_array_length(coalesce(a->'fechasAnteriores', '[]'::jsonb)) as veces_reprogramada
  from public.planificador_documentos d
 cross join lateral jsonb_array_elements(coalesce(d.data->'programadas', '[]'::jsonb)) a
 where d.path = 'centros/general';

-- Actividades planificadas por centro y día, en el vocabulario (código) de la Bitácora.
create or replace view public.planificador_v_actividades_plan with (security_invoker = true) as
select h.centro, h.fecha, m.actividad_codigo,
       a.nombre                     as actividad_bitacora,
       sum(h.horas)                 as horas_planificadas,
       count(distinct h.persona_id) as personas_planificadas,
       h.sucursal_codigo
  from public.planificador_v_horas_tarea h
  join public.planificador_mapeo_bitacora m on h.tarea = any (m.tareas_plan)
  join public.log_bit_actividades a on a.codigo = m.actividad_codigo and a.activo
 group by h.centro, h.fecha, m.actividad_codigo, a.nombre, h.sucursal_codigo;

-- Plan contra Bitácora (antes plantilla comentada): qué se planificó y qué dijo la Bitácora ese día.
-- Usa la evaluación v2 de la Bitácora (No aplica con motivo, contraste con el WMS).
create or replace view public.planificador_v_cumplimiento with (security_invoker = true) as
select p.centro, p.sucursal_codigo, p.fecha, p.actividad_codigo, p.actividad_bitacora,
       p.horas_planificadas, p.personas_planificadas,
       b.bitacora_id, b.avance, b.motivo,
       case
         when b.bitacora_id is null           then 'Sin registro en Bitácora'
         when b.realizada                     then 'Realizada'
         when b.avance = 'PARCIAL'            then 'Parcial'
         when b.avance = 'NO_APLICA'          then 'Planificada y marcada No aplica'
         else 'No realizada'
       end as resultado,
       coalesce(b.contradiccion, false)     as contradiccion_wms
  from public.planificador_v_actividades_plan p
  left join lateral (
    select max(e.bitacora_id) as bitacora_id,
           case when bool_or(e.avance = 'REALIZADO') then 'REALIZADO'
                when bool_or(e.avance = 'PARCIAL') then 'PARCIAL'
                when bool_or(e.avance = 'NO_REALIZADO') then 'NO_REALIZADO'
                else max(e.avance) end as avance,
           string_agg(distinct nullif(e.motivo, ''), ' · ') as motivo,
           bool_or(e.realizada_valida) as realizada,
           bool_or(e.contradiccion) as contradiccion
      from public.v_log_bit_lineas_eval e
     where e.sucursal_codigo = p.sucursal_codigo and e.fecha = p.fecha and e.actividad_codigo = p.actividad_codigo
    having count(*) > 0
  ) b on true;

revoke all on public.planificador_v_dotacion, public.planificador_v_turnos, public.planificador_v_horas_tarea,
  public.planificador_v_eventos, public.planificador_v_horas_extra_plan, public.planificador_v_horas_extra_no_planificadas,
  public.planificador_v_programadas, public.planificador_v_actividades_plan, public.planificador_v_cumplimiento from anon;
grant select on public.planificador_v_dotacion, public.planificador_v_turnos, public.planificador_v_horas_tarea,
  public.planificador_v_eventos, public.planificador_v_horas_extra_plan, public.planificador_v_horas_extra_no_planificadas,
  public.planificador_v_programadas, public.planificador_v_actividades_plan, public.planificador_v_cumplimiento to authenticated;
revoke insert, update, delete, truncate on public.planificador_v_dotacion, public.planificador_v_turnos, public.planificador_v_horas_tarea,
  public.planificador_v_eventos, public.planificador_v_horas_extra_plan, public.planificador_v_horas_extra_no_planificadas,
  public.planificador_v_programadas, public.planificador_v_actividades_plan, public.planificador_v_cumplimiento,
  public.planificador_permisos from authenticated;
