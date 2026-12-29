-- ═══════════════════════════════════════════════════════════════════
-- Vuelta atrás de 2026-12-23_logistica_inv_trazabilidad.sql
-- Quita guardias, avisos y la regla de parciales. Deja las tablas y columnas
-- nuevas, que tienen datos y no estorban; al final están las líneas para
-- borrarlas si de verdad se quieren eliminar.
-- ═══════════════════════════════════════════════════════════════════
begin;

select cron.unschedule('inv-avisos-conteo');
drop function if exists public.fn_inv_avisos_conteo(timestamptz, boolean);
drop trigger if exists tg_inv_guardia_reapertura on public.log_inv_cabeceras;
drop function if exists public.fn_inv_guardia_reapertura();
drop trigger if exists tg_inv_cambio_cantidad on public.log_inv_detalles;
drop function if exists public.fn_inv_cambio_cantidad();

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

commit;

-- Solo si se quiere borrar también lo registrado:
-- drop table public.log_inv_cambios_cantidad;
-- drop table public.inv_embalaje;
-- alter table public.log_plan_inventarios drop column tipo, drop column horario;
