-- ═══════════════════════════════════════════════════════════════════════════
-- Compras · ajustes de la etapa 1 de reposición (24-12-2026), pedidos por Christian Reyes
--   1. La segunda selección no se compra (queda en estado «No comprar», igual que los descontinuados).
--   2. Clase A también por frecuencia: producto vendido en más de la mitad de los días (últimos 90, kits abiertos).
--      Interruptor: cmp_param_algoritmo.abc_frecuencia_min (0,5 encendido · 0 apagado).
-- La clase por monto de venta neta (80/95/99 %) no cambia.
-- Respaldo en la base: fn_cmp_reposicion_v2_respaldo_20261224(). Vuelta atrás: ..._rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════
insert into public.cmp_param_algoritmo (clave, valor, nota, actualizado_por)
values ('abc_frecuencia_min', 0.5, 'Clase A por frecuencia: fracción mínima de días con venta en los últimos 90 días. 0 = apagado. Etapa 1 de reposición, pedido de Christian Reyes (24-12-2026).', 'Juan Pablo Reyes')
on conflict (clave) do nothing;

CREATE OR REPLACE FUNCTION public.fn_cmp_reposicion_v2()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_atip numeric; v_bajo numeric; v_dmin numeric; v_lt_nac int; v_lt_imp int; v_lt_sp int;
  v_hoy date := (now() at time zone 'America/Santiago')::date; -- 01-nov-2026: fecha de negocio Chile (antes fecha UTC)
  v_ini date := (date_trunc('month', v_hoy) - interval '12 months')::date;
  v_fin date := (date_trunc('month', v_hoy) - interval '1 day')::date;
  v_mcur date := date_trunc('month', v_hoy)::date; -- 01-nov-2026: mes en curso
  v_dcur int := v_hoy - date_trunc('month', v_hoy)::date; -- días transcurridos del mes en curso (hasta ayer)
  v_dmcur int; -- días mínimos para que el mes en curso entre al promedio (cmp_param_algoritmo.dias_min_mes_curso)
  v_filas int;
  v_frec numeric; -- 24-dic-2026: un producto vendido en más de esta fracción de los días abiertos es clase A (0 = apagado)
begin
  select coalesce(max(valor) filter (where clave='umbral_atipico'), 2.5), coalesce(max(valor) filter (where clave='umbral_quiebre_bajo'), 0.3),
         coalesce(max(valor) filter (where clave='disp_min_compensar'), 0.5), coalesce(max(valor) filter (where clave='lt_defecto_nacional'), 30)::int,
         coalesce(max(valor) filter (where clave='lt_defecto_importacion'), 90)::int, coalesce(max(valor) filter (where clave='lt_sin_proveedor'), 30)::int,
         coalesce(max(valor) filter (where clave='dias_min_mes_curso'), 10)::int
    into v_atip, v_bajo, v_dmin, v_lt_nac, v_lt_imp, v_lt_sp, v_dmcur from public.cmp_param_algoritmo;
  select coalesce(max(valor) filter (where clave='abc_frecuencia_min'), 0) into v_frec from public.cmp_param_algoritmo;
  -- 01-nov-2026: resumen mensual de stock por sucursal al día con la última foto
  if (select max(snap_date) from public.inv_stock_snap) > coalesce((select valor::date from public.config_sistema where clave = 'cmp_disp_mes_hasta'), date '1900-01-01') then
    perform public.fn_cmp_disp_mes_refrescar();
  end if;

  drop table if exists t_univ, t_costo, t_kc, t_vd, t_mes, t_snapm, t_disp, t_sm, t_flag, t_prom, t_det, t_fin;

  create temp table t_univ on commit drop as
    select distinct sku from (select upper(trim(sku)) sku from public.productos
                              union select upper(trim(sku)) from public.inv_sku_meta where activo is not false) u
     where coalesce(sku,'') <> '';

  create temp table t_costo on commit drop as
  with costo_dia as (select upper(trim(sku)) sku, snap_date, sum(valor_total) v, sum(qty) q from public.inv_stock_snap where qty > 0 and valor_total > 0 group by 1, 2),
       cu as (select distinct on (sku) sku, v / nullif(q,0) costo from costo_dia order by sku, snap_date desc),
       ci as (select upper(trim(sku)) sku, max(costo_unit) costo, max(fuente_costo) fuente from public.v_inv_costo_sku where coalesce(costo_unit,0) > 0 group by 1),
       pr as (select distinct on (upper(trim(sku))) upper(trim(sku)) sku, costo_unitario from public.productos order by upper(trim(sku)))
  select u.sku, coalesce(nullif(ci.costo,0), nullif(cu.costo,0), nullif(pr.costo_unitario,0)) costo,
         case when nullif(ci.costo,0) is not null then 'Inventario (' || coalesce(ci.fuente,'costo') || ')'
              when nullif(cu.costo,0) is not null then 'Costo promedio BSALE (última foto con stock)'
              when nullif(pr.costo_unitario,0) is not null then 'Maestro Compras' else 'Sin costo' end fuente
    from t_univ u left join ci on ci.sku = u.sku left join cu on cu.sku = u.sku left join pr on pr.sku = u.sku;

  create temp table t_kc on commit drop as
    select k.kit, k.comp, k.cantidad,
           (coalesce(c.costo,1) * k.cantidad) / nullif(sum(coalesce(c.costo,1) * k.cantidad) over (partition by k.kit), 0) share
      from (select upper(trim(c0.kit_sku)) kit, upper(trim(c0.componente_sku)) comp, c0.cantidad from public.bsale_kit_componentes c0
             where exists (select 1 from public.bsale_kits k0 where k0.kit_sku = c0.kit_sku and k0.es_kit)) k
      left join t_costo c on c.sku = k.comp;

  -- Ventas diarias por tienda con kits repartidos en sus unidades
  create temp table t_vd on commit drop as
  with v as (select upper(trim(sku)) sku, sucursal_id suc, fecha, sum(coalesce(qty_neta,0)) q, sum(coalesce(neto_neto,0)) nn
               from public.inv_ventas_dia where fecha >= v_ini and fecha < v_hoy and sucursal_id is not null group by 1, 2, 3)
  select v.sku, v.suc, v.fecha, v.q, v.nn from v where not exists (select 1 from t_kc k where k.kit = v.sku)
  union all
  select k.comp, v.suc, v.fecha, v.q * k.cantidad, v.nn * coalesce(k.share,0) from v join t_kc k on k.kit = v.sku;

  create temp table t_mes on commit drop as
    select m::date mes, ((m + interval '1 month')::date - m::date) dias from generate_series(v_ini, v_fin, interval '1 month') m;
  create temp table t_snapm on commit drop as
    select mes, max(dias_foto) n from public.cmp_disp_mes where mes between v_ini and v_hoy group by 1;
  -- 01-nov-2026: disponibilidad en los puntos de venta. Cada sucursal cuenta los días con stock propio disponible,
  -- ponderados por lo que vende ese producto (las tiendas venden desde su propio stock; el CD pesa solo por su venta directa).
  -- Sin venta por sucursal en la ventana, se usa la disponibilidad de toda la empresa.
  create temp table t_disp on commit drop as
  with pv as (select sku, suc, sum(q) u from t_vd where fecha <= v_fin group by 1, 2),
       pt as (select sku, sum(u) t from pv where u > 0 group by 1),
       w as (select pv.sku, pv.suc, pv.u / pt.t share from pv join pt using (sku) where pv.u > 0 and pt.t > 0),
       act as (select distinct suc, mes from public.cmp_disp_mes where mes between v_ini and v_hoy),
       ds as (select sku, suc, mes, dias_stock dcs from public.cmp_disp_mes where mes between v_ini and v_hoy),
       emp as (select sku, mes, dias_emp from public.cmp_disp_mes_emp where mes between v_ini and v_hoy),
       pond as (select w.sku, a.mes, sum(w.share * coalesce(ds.dcs, 0)::numeric / sn.n) / nullif(sum(w.share), 0) disp,
                       jsonb_object_agg(w.suc, round(coalesce(ds.dcs, 0)::numeric / sn.n, 2)) disp_tiendas
                  from w join act a on a.suc = w.suc join t_snapm sn on sn.mes = a.mes and sn.n >= 10
                  left join ds on ds.sku = w.sku and ds.suc = w.suc and ds.mes = a.mes
                 group by 1, 2)
  select coalesce(p.sku, e.sku) sku, coalesce(p.mes, e.mes) mes,
         coalesce(p.disp * sn.n, e.dias_emp) dias_stock, p.disp_tiendas, e.dias_emp
    from pond p full join emp e on e.sku = p.sku and e.mes = p.mes
    left join t_snapm sn on sn.mes = coalesce(p.mes, e.mes);

  -- Producto × mes completo, desde el primer mes con venta del producto
  create temp table t_sm on commit drop as
  with vm as (select sku, date_trunc('month', fecha)::date mes, sum(q) u from t_vd where fecha <= v_fin group by 1, 2),
       ini as (select sku, min(mes) primer_mes from vm where u > 0 group by 1),
       vc as (select sku, sum(q) u from t_vd where fecha >= v_mcur group by 1)
  select i.sku, m.mes, m.dias, coalesce(vm.u, 0) u,
         case when coalesce(sn.n, 0) >= 10 then coalesce(d.dias_stock, 0)::numeric / sn.n end disp, false en_curso
    from ini i join t_mes m on m.mes >= i.primer_mes
    left join vm on vm.sku = i.sku and vm.mes = m.mes
    left join t_snapm sn on sn.mes = m.mes
    left join t_disp d on d.sku = i.sku and d.mes = m.mes
  union all
  -- 01-nov-2026: mes en curso hasta ayer; su venta por día se mide sobre los días transcurridos
  select s.sku, v_mcur, v_dcur, coalesce(vc.u, 0),
         case when sn.n > 0 and sn.n >= least(10, v_dcur) then coalesce(d.dias_stock, 0)::numeric / sn.n end, true
    from (select sku from ini union select sku from vc where u > 0) s
    left join vc on vc.sku = s.sku
    left join t_snapm sn on sn.mes = v_mcur
    left join t_disp d on d.sku = s.sku and d.mes = v_mcur
   where v_dcur > 0;

  create temp table t_flag on commit drop as
  with b as (select *, u / dias::numeric tasa_raw from t_sm),
       md as (select sku, (percentile_cont(0.5) within group (order by tasa_raw))::numeric med from b where not en_curso and u > 0 group by 1)
  select b.*, md.med,
    case when b.en_curso and v_dcur < v_dmcur then 'en_curso_pocos_dias'
         when b.disp is not null and b.disp < v_dmin then 'quiebre_excluido'
         when md.med > 0 and b.u >= 5 and b.tasa_raw > v_atip * md.med then 'atipico'
         when b.disp is not null and b.disp < 0.95 then 'quiebre_compensado'
         when b.disp is null and md.med > 0 and b.tasa_raw < v_bajo * md.med then 'quiebre_probable'
         else 'normal' end flag
    from b left join md on md.sku = b.sku;

  create temp table t_prom on commit drop as
  select sku,
         coalesce(avg(case flag when 'normal' then tasa_raw when 'quiebre_compensado' then tasa_raw / disp end), max(med), 0) prom,
         count(*) filter (where flag in ('normal','quiebre_compensado')) validos,
         count(*) filter (where flag = 'quiebre_compensado') comp,
         count(*) filter (where flag in ('quiebre_excluido','quiebre_probable','atipico')) excl
    from t_flag group by 1;

  create temp table t_det on commit drop as
  with pt as (select t.sku, date_trunc('month', t.fecha)::date mes, jsonb_object_agg(coalesce(sc.nombre, t.suc), round(t.u)) por_tienda
                from (select sku, suc, fecha, sum(q) u from t_vd group by 1, 2, 3) t0
                join lateral (select t0.sku, t0.suc, t0.fecha, t0.u) t on true
                left join public.sucursales sc on sc.id = t.suc
               group by 1, 2)
  select f.sku,
         jsonb_agg(jsonb_build_object('m', to_char(f.mes,'YYYY-MM'), 'u', round(f.u, 1), 'dias', f.dias, 'disp', round(f.disp, 2), 'disp_tiendas', x.disp_tiendas, 'disp_emp', case when sn.n >= 10 then round(x.dias_emp::numeric / sn.n, 2) end, 'flag', f.flag,
                   'tasa', round(f.tasa_raw, 4), 'med', round(f.med, 4), 'en_curso', f.en_curso) order by f.mes) meses
    from t_flag f left join t_disp x on x.sku = f.sku and x.mes = f.mes left join t_snapm sn on sn.mes = f.mes group by f.sku;

  create temp table t_fin on commit drop as
  with agg as (
    select sku, sum(q) u12, sum(nn) n12,
           sum(q) filter (where fecha > v_hoy - 183) u6,
           sum(q) filter (where fecha >= date_trunc('year', v_hoy)::date) uytd,
           sum(nn) filter (where fecha >= date_trunc('year', v_hoy)::date) nytd
      from t_vd group by sku),
  mes as (select sku, jsonb_object_agg(per, q) ventas_mes from (select sku, to_char(fecha,'YYYY-MM') per, round(sum(q)) q from t_vd group by 1, 2) z group by sku),
  tiendas_mes as (select sku, jsonb_object_agg(per, por) por_tienda from (
                    select x.sku, x.per, jsonb_object_agg(x.nom, x.u) por from (
                      select t.sku, to_char(t.fecha,'YYYY-MM') per, coalesce(sc.nombre, t.suc) nom, round(sum(t.q)) u
                        from t_vd t left join public.sucursales sc on sc.id = t.suc group by 1, 2, 3) x group by 1, 2) y group by 1),
  ult as (select max(snap_date) d from public.inv_stock_snap),
  stk as (select upper(trim(s.sku)) sku, sum(s.qty) fisico, sum(coalesce(s.qty_reservada,0)) reservado, sum(coalesce(s.qty_disponible, s.qty)) disponible
            from public.inv_stock_snap s join ult on s.snap_date = ult.d group by 1),
  obs as (select count(distinct snap_date) n from public.inv_stock_snap where snap_date > v_hoy - 365),
  dias as (select sku, count(*) filter (where q > 0) con_stock
             from (select upper(trim(sku)) sku, snap_date, sum(qty) q from public.inv_stock_snap where snap_date > v_hoy - 365 group by 1, 2) z group by sku),
  tr as (select upper(trim(sku)) sku, sum(cantidad_transito) t from public.stock_transito group by 1),
  meta as (select distinct on (upper(trim(sku))) upper(trim(sku)) sku, producto, tipo_producto from public.inv_sku_meta order by upper(trim(sku)), updated_at desc nulls last),
  prod as (select distinct on (upper(trim(sku))) upper(trim(sku)) sku, producto, tipo_producto from public.productos order by upper(trim(sku))),
  base as (
    select u.sku, coalesce(m.producto, p.producto) producto,
           upper(trim(coalesce(nullif(m.tipo_producto,''), p.tipo_producto, 'SIN TIPO'))) tipo,
           sp.proveedor_id, pv.nombre proveedor_nombre, pv.tipo origen, pv.lead_time_dias pv_lt,
           coalesce(s.fisico,0) fisico, coalesce(s.reservado,0) reservado, greatest(coalesce(s.disponible,0),0) disponible, coalesce(t.t,0) transito,
           greatest(coalesce(a.u12,0),0) u12, greatest(coalesce(a.n12,0),0) n12, greatest(coalesce(a.u6,0),0) u6, coalesce(a.uytd,0) uytd, coalesce(a.nytd,0) nytd,
           ms.ventas_mes, tm.por_tienda, (select n from obs) dias_obs, coalesce(dd.con_stock,0) con_stock,
           c.costo, c.fuente costo_fuente, greatest(coalesce(pr.prom,0),0) dem_base, coalesce(pr.comp,0) comp, coalesce(pr.excl,0) excl, coalesce(pr.validos,0) validos, dt.meses,
           coalesce(m.producto, p.producto) ilike 'KIT %' and not exists (select 1 from public.bsale_kits nk where upper(trim(nk.kit_sku)) = u.sku and nk.es_kit = false) kit_def
      from t_univ u
      left join meta m on m.sku = u.sku left join prod p on p.sku = u.sku
      left join public.cmp_sku_proveedor sp on sp.sku = u.sku left join public.proveedores pv on pv.id = sp.proveedor_id
      left join stk s on s.sku = u.sku left join tr t on t.sku = u.sku left join agg a on a.sku = u.sku left join mes ms on ms.sku = u.sku
      left join tiendas_mes tm on tm.sku = u.sku left join dias dd on dd.sku = u.sku left join t_costo c on c.sku = u.sku
      left join t_prom pr on pr.sku = u.sku left join t_det dt on dt.sku = u.sku
     where not exists (select 1 from t_kc k where k.kit = u.sku)),
  base2 as (select b.*, (b.tipo in ('DESPACHO','SERVICIO','SERVICIOS','FLETE','INSTALACION','INSTALACIÓN')
           or coalesce(b.producto,'') ~* '^\s*(despacho|flete|instalaci|servicio|arriendo)'
           or upper(trim(coalesce(b.producto,''))) in ('LA GRANJA','MAIPU','MAIPÚ','LOS ANGELES','LOS ÁNGELES','SUCURSAL LA GRANJA','SUCURSAL MAIPU','SUCURSAL MAIPÚ','SUCURSAL LOS ANGELES','SUCURSAL LOS ÁNGELES','WEB','PAGINA WEB','PÁGINA WEB')) servicio from base b),
  abcd as (
    select sku, n12 / nullif(sum(n12) over (), 0) part,
           sum(n12) over (order by n12 desc, sku rows between unbounded preceding and current row) / nullif(sum(n12) over (), 0) acum
      from base2 where not kit_def and not servicio),
  -- 24-dic-2026 (pedido de Christian Reyes): frecuencia de venta. Días con venta del producto, con los kits abiertos,
  -- sobre los días en que la empresa vendió algo, en los últimos 90 días. Sobre el mínimo, el producto es clase A aunque venda poco monto.
  frec as (
    select sku, count(distinct fecha) filter (where q > 0)::numeric
                / nullif((select count(distinct fecha) from t_vd where fecha > v_hoy - 90 and q > 0), 0) f
      from t_vd where fecha > v_hoy - 90 group by sku),
  calc as (
    select b.*, ab.part, ab.acum, round(coalesce(fr.f, 0) * 100, 1) frec_pct,
           case when ab.sku is null or b.n12 <= 0 then 'D' when v_frec > 0 and coalesce(fr.f, 0) > v_frec then 'A'
                when ab.acum <= 0.80 then 'A' when ab.acum <= 0.95 then 'B' when ab.acum <= 0.99 then 'C' else 'D' end clase,
           (ab.sku is not null and b.n12 > 0 and v_frec > 0 and coalesce(fr.f, 0) > v_frec and ab.acum > 0.80) clase_por_frecuencia
      from base2 b left join abcd ab on ab.sku = b.sku left join frec fr on fr.sku = b.sku),
  par as (
    select c.*, coalesce(pt.periodo_cobertura, 90) cob, coalesce(pt.ajuste_demanda_pct, 0) ajuste,
           coalesce(pa.dias_emergencia, case c.clase when 'A' then 30 when 'B' then 20 when 'C' then 10 else 5 end) ss_dias,
           case when c.proveedor_id is null then v_lt_sp when c.pv_lt is not null then c.pv_lt when c.origen ilike 'import%' then v_lt_imp else v_lt_nac end lt,
           case when c.proveedor_id is null then 'Sin proveedor asociado: valor por defecto'
                when c.pv_lt is not null then 'Proveedor ' || c.proveedor_nombre
                when c.origen ilike 'import%' then 'Proveedor ' || c.proveedor_nombre || ' sin lead time: valor por defecto de importación'
                else 'Proveedor ' || c.proveedor_nombre || ' sin lead time: valor por defecto nacional' end lt_fuente
      from calc c
      left join (select distinct on (upper(trim(tipo_producto))) upper(trim(tipo_producto)) tipo, periodo_cobertura, ajuste_demanda_pct from public.parametros_tipo order by upper(trim(tipo_producto))) pt on pt.tipo = c.tipo
      left join public.parametros_abcd pa on pa.clasificacion = c.clase),
  dem as (
    select p.*, p.dem_base * (1 + p.ajuste / 100.0) d, p.disponible + p.transito pos,
           case when p.servicio then 'Servicio' when p.kit_def then 'Kit por definir'
                when p.fisico <= 0 and p.u6 <= 0 then 'Inactivo'
                when p.u6 <= 0 and p.u12 > 0 then 'Sin venta reciente' end excluido
      from par p)
  select d.*, d.d * (d.lt + d.ss_dias) rop, d.d * (d.lt + d.ss_dias + d.cob) maxi,
         case when d.excluido is null and d.d > 0 and d.pos <= d.d * (d.lt + d.ss_dias) then ceil(d.d * (d.lt + d.ss_dias + d.cob) - d.pos) else 0 end repo
    from dem d;

  delete from public.cmp_reposicion_v2 where true;
  delete from public.cmp_reposicion_detalle where true;
  insert into public.cmp_reposicion_v2 (sku, producto, tipo_producto, proveedor_id, proveedor_nombre, origen, posible_kit,
    stock_fisico, reservado, stock, transito, unid_12m, neto_12m, unid_6m, unid_ytd, neto_ytd, ventas_mes,
    dias_obs, dias_con_stock, pct_disponible, demanda_dia, demanda_mes, clasif_abcd, pct_participacion, pct_acumulado,
    lead_time_dias, lead_time_fuente, dias_emergencia, periodo_cubrir, punto_reorden, nivel_maximo, posicion, reposicion,
    dias_cobertura, costo_unitario, costo_fuente, inversion, estado, calculado_at, tasa_larga, tasa_corta, peso_reciente,
    stock_seguridad, fecha_quiebre, fecha_pedido, urgencia, ajuste_pct, demanda_base, meses_compensados, meses_excluidos, sin_proveedor)
  select sku, producto, tipo, proveedor_id, proveedor_nombre, origen, kit_def,
    fisico, reservado, disponible, transito, u12, round(n12), u6, uytd, round(nytd), ventas_mes,
    dias_obs, con_stock, case when dias_obs > 0 then round(con_stock::numeric / dias_obs * 100, 1) end, round(d, 4), round(d * 30, 1), clase, round(part, 6), round(acum, 6),
    lt, lt_fuente, ss_dias, cob, round(rop, 1), round(maxi, 1), pos, repo,
    case when d > 0 then round(disponible / d, 1) end, round(costo), costo_fuente, round(coalesce(costo,0) * repo),
    coalesce(excluido, case when u12 <= 0 then 'Sin ventas' when repo > 0 then 'Reposición' else 'Stock suficiente' end),
    now(), round(dem_base, 4), null, null,
    round(d * ss_dias, 1),
    case when d > 0 then v_hoy + least(730, floor(disponible / d))::int end,
    case when d > 0 then v_hoy + least(730, greatest(0, floor((pos - rop) / d)))::int end,
    case when excluido is not null or d <= 0 then null when pos <= rop then 'Pedir hoy'
         when v_hoy + least(730, greatest(0, floor((pos - rop) / d)))::int <= v_hoy + 7 then 'Pedir esta semana'
         when v_hoy + least(730, greatest(0, floor((pos - rop) / d)))::int <= v_hoy + 30 then 'Pedir este mes' else 'Sin urgencia' end,
    ajuste, round(dem_base, 4), comp, excl, proveedor_id is null
  from t_fin;
  get diagnostics v_filas = row_count;
  update public.cmp_reposicion_v2 c set duplicado_de = x.principal
    from (select sku, n, first_value(sku) over (partition by nom order by (estado in ('Reposición','Stock suficiente')) desc, unid_12m desc nulls last, sku) principal
            from (select sku, estado, unid_12m, upper(regexp_replace(trim(producto), '\s+', ' ', 'g')) nom, count(*) over (partition by upper(regexp_replace(trim(producto), '\s+', ' ', 'g'))) n
                    from public.cmp_reposicion_v2 where producto is not null) z) x
   where x.sku = c.sku and x.n > 1 and x.principal <> c.sku;

  insert into public.cmp_reposicion_detalle (sku, detalle)
  select sku, jsonb_build_object(
    'meses', coalesce(meses, '[]'::jsonb), 'por_tienda', coalesce(por_tienda, '{}'::jsonb), 'validos', validos,
    'base', round(dem_base, 4), 'ajuste_pct', ajuste, 'dem', round(d, 4),
    'tipo', tipo, 'clase', clase, 'frec_pct', frec_pct, 'clase_por_frecuencia', clase_por_frecuencia, 'frec_min_pct', round(v_frec * 100), 'proveedor', proveedor_nombre, 'lt', lt, 'lt_fuente', lt_fuente, 'ss_dias', ss_dias, 'cob_dias', cob,
    'ss_u', round(d * ss_dias, 1), 'rop', round(rop, 1), 'maxi', round(maxi, 1), 'stock', disponible, 'transito', transito, 'pos', pos, 'repo', repo,
    'estado', coalesce(excluido, case when u12 <= 0 then 'Sin ventas' when repo > 0 then 'Reposición' else 'Stock suficiente' end),
    'reglas', jsonb_build_object('atipico', v_atip, 'bajo', v_bajo, 'disp_min', v_dmin), 'desde', v_ini, 'hasta', v_fin, 'mes_en_curso', to_char(v_mcur, 'YYYY-MM'), 'dias_en_curso', v_dcur, 'dias_min_en_curso', v_dmcur)
  from t_fin;
  -- 19-oct-2026: datos por sucursal para el detalle de cada línea y el pedido exclusivo a una tienda
  drop table if exists t_st, t_stp;
  create temp table t_st on commit drop as
  with vm as (select sku, suc, date_trunc('month', fecha)::date mes, sum(q) u from t_vd where fecha <= v_fin group by 1, 2, 3),
       ini as (select sku, suc, min(mes) pm from vm where u > 0 group by 1, 2),
       vc as (select sku, suc, sum(q) u from t_vd where fecha >= v_mcur group by 1, 2)
  select i.sku, i.suc, m.mes, coalesce(vm.u, 0) u, coalesce(vm.u, 0) / m.dias::numeric tasa, false en_curso
    from ini i join t_mes m on m.mes >= i.pm left join vm on vm.sku = i.sku and vm.suc = i.suc and vm.mes = m.mes
  union all
  select s.sku, s.suc, v_mcur, coalesce(vc.u, 0), coalesce(vc.u, 0) / v_dcur::numeric, true
    from (select sku, suc from ini union select sku, suc from vc where u > 0) s
    left join vc on vc.sku = s.sku and vc.suc = s.suc
   where v_dcur > 0 and v_dcur >= v_dmcur;
  create temp table t_stp on commit drop as
  with md as (select sku, suc, (percentile_cont(0.5) within group (order by tasa))::numeric med from t_st where not en_curso group by 1, 2),
       f as (select s.sku, s.suc, s.tasa,
                    not coalesce((md.med > 0 and s.u >= 5 and s.tasa > v_atip * md.med) or (md.med > 0 and s.tasa < v_bajo * md.med), false) ok
               from t_st s left join md on md.sku = s.sku and md.suc = s.suc)
  select sku, suc, greatest(coalesce(avg(tasa) filter (where ok), avg(tasa)), 0) prom from f group by 1, 2;
  update public.cmp_reposicion_v2 c set dem_tienda = x.j
    from (select sku, jsonb_object_agg(suc, round(prom, 4)) j from t_stp group by sku) x where x.sku = c.sku;
  update public.cmp_reposicion_v2 c set stock_tienda = x.j, stock_tienda_fisico = x.jf, reservado_tienda = x.jr, stock_foto = x.foto
    from (select sku, jsonb_object_agg(suc, disp) j, jsonb_object_agg(suc, fis) jf, jsonb_object_agg(suc, res) jr, max(foto) foto
            from (select upper(trim(s.sku)) sku, s.sucursal_id suc, sum(coalesce(s.qty_disponible, s.qty)) disp, sum(coalesce(s.qty, 0)) fis, sum(coalesce(s.qty_reservada, 0)) res, max(s.snap_date) foto
                    from public.inv_stock_snap s where s.snap_date = (select max(snap_date) from public.inv_stock_snap) and s.sucursal_id is not null group by 1, 2) z
           group by sku) x where x.sku = c.sku;
  update public.cmp_reposicion_v2 c set transito_tienda = x.j
    from (select sku, jsonb_object_agg(dest, p) j
            from (select upper(trim(sku)) sku, destino_sucursal_id dest, sum(pendiente) p from public.v_cmp_transito_detalle
                   where destino_sucursal_id is not null and pendiente > 0 group by 1, 2) z group by sku) x where x.sku = c.sku;
  update public.cmp_reposicion_v2 c set ventas_tienda = x.j
    from (select sku, jsonb_object_agg(suc, meses) j
            from (select sku, suc, jsonb_object_agg(per, u) meses
                    from (select sku, suc, to_char(fecha, 'YYYY-MM') per, round(sum(q)) u from t_vd group by 1, 2, 3) a group by 1, 2) b
           group by sku) x where x.sku = c.sku;
  -- 21-dic-2026: necesidad por tienda. El stock de una tienda ya no tapa el quiebre de otra (interruptor regla_tienda en cmp_param_algoritmo).
  -- Si este paso fallara, el cálculo de la empresa se guarda igual y la pantalla avisa que la regla no se aplicó.
  begin
    perform public.fn_cmp_regla_tienda();
  exception when others then
    raise warning 'fn_cmp_regla_tienda no se aplicó: % (%)', sqlerrm, sqlstate;
  end;
  -- 01-nov-2026: productos que no se compran (descontinuados por nombre o marcados en Política de compra)
  update public.cmp_reposicion_v2 c set estado = 'No comprar', reposicion = 0, inversion = 0, urgencia = null, fecha_pedido = null, gatillo = null, necesidad_local = null
   where c.estado in ('Reposición', 'Stock suficiente')
     and (c.producto ilike '%DESCONTINUAD%' or exists (select 1 from public.cmp_no_comprar nc where nc.sku = c.sku)
          -- 24-dic-2026 (pedido de Christian Reyes): la segunda selección no se compra; nace de producto de primera con detalle
          or c.producto ~* '\m2DA\M|SEGUNDA\s+SELEC' or c.tipo_producto ~* '\m2DA\M|SEGUNDA\s+SELEC');
  update public.cmp_reposicion_detalle dd set detalle = dd.detalle || jsonb_build_object('estado', 'No comprar', 'repo', 0)
    from public.cmp_reposicion_v2 c where c.sku = dd.sku and c.estado = 'No comprar';
  -- 23-dic-2026: equivalencias. Lo que viene o sobra de un producto equivalente descuenta la compra de los otros (interruptor regla_equivalencias).
  -- Si este paso fallara, el cálculo por producto se guarda igual y la pantalla avisa que el pareo no se aplicó.
  begin
    perform public.fn_cmp_equivalencias();
  exception when others then
    raise warning 'fn_cmp_equivalencias no se aplicó: % (%)', sqlerrm, sqlstate;
  end;
  -- 01-nov-2026: cambio de método; los productos cuya venta diaria cambió fuerte quedan marcados para revisar
  update public.cmp_reposicion_v2 c set demanda_anterior = b.demanda_anterior,
         revisar = (not b.revisado) and greatest(coalesce(c.demanda_dia, 0), b.demanda_anterior) >= 0.1
                   and (coalesce(c.demanda_dia, 0) > 1.5 * b.demanda_anterior or coalesce(c.demanda_dia, 0) < 0.5 * b.demanda_anterior)
    from public.cmp_cambio_metodo b where b.sku = c.sku;
  return v_filas;
end $function$;
