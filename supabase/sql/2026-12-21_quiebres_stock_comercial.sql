-- ════════════════════════════════════════════════════════════════════
-- 21-dic-2026 · Quiebres de stock: reporte desde Comercial → insumo de Abastecimiento
--   · com_quiebres_reporte       : cada vez que una tienda no pudo vender por falta de stock
--   · com_quiebres_reporte_sku   : líneas de compra afectadas (el producto, o los componentes del kit que faltaron)
--   · cmp_quiebre_empresa        : quiebres de EMPRESA medidos con la foto diaria de stock (todas las bodegas en 0)
--   · v_cmp_quiebres_sku         : insumo por producto para Abastecimiento (reportado + medido + estado del algoritmo)
--   · v_com_quiebre_catalogo     : productos y kits que se pueden reportar
--   · v_com_arribos              : compras en camino por producto para Comercial (cantidad y fecha estimada)
-- Todo es aditivo: no modifica fn_cmp_reposicion_v2 ni ninguna tabla existente.
-- Rollback: 2026-12-21_quiebres_stock_comercial_rollback.sql
-- ════════════════════════════════════════════════════════════════════

create table if not exists public.com_quiebres_reporte (
  id              bigint generated always as identity primary key,
  fecha           date        not null,
  sucursal_id     text        not null,
  sku             text        not null,
  producto        text,
  tipo_producto   text,
  es_kit          boolean     not null default false,
  unidades        numeric     not null check (unidades > 0),
  resultado       text        not null check (resultado in ('perdida', 'espera', 'sustituto', 'derivada')),
  nota            text,
  -- foto del stock al momento de reportar (la calcula la base, no la pantalla)
  tipo_quiebre    text        not null check (tipo_quiebre in ('empresa', 'sucursal', 'discrepancia')),
  stock_tienda    numeric,
  stock_cd        numeric,
  stock_otras     numeric,
  transito        numeric,
  stock_foto      date,
  precio_ref      numeric,
  monto_ref       numeric,
  estado_algoritmo text,
  -- gestión de Abastecimiento
  estado          text        not null default 'nuevo' check (estado in ('nuevo', 'en_gestion', 'resuelto', 'descartado')),
  respuesta       text,
  gestionado_por  text,
  gestionado_at   timestamptz,
  reportado_por   text        not null,
  reportado_nombre text,
  created_at      timestamptz not null default now()
);
create index if not exists com_quiebres_reporte_fecha_idx on public.com_quiebres_reporte (fecha desc);
create index if not exists com_quiebres_reporte_suc_idx   on public.com_quiebres_reporte (sucursal_id, fecha desc);
create index if not exists com_quiebres_reporte_sku_idx   on public.com_quiebres_reporte (sku);

create table if not exists public.com_quiebres_reporte_sku (
  reporte_id   bigint  not null references public.com_quiebres_reporte (id) on delete cascade,
  sku          text    not null,
  unidades     numeric not null,
  tipo_quiebre text    not null check (tipo_quiebre in ('empresa', 'sucursal', 'discrepancia')),
  stock_tienda numeric,
  stock_red    numeric,
  monto_ref    numeric,
  primary key (reporte_id, sku)
);
create index if not exists com_quiebres_reporte_sku_sku_idx on public.com_quiebres_reporte_sku (sku);

create table if not exists public.cmp_quiebre_empresa (
  sku            text primary key,
  veces          integer not null default 0,   -- episodios: veces que el stock de toda la empresa llegó a 0
  dias_sin_stock integer not null default 0,   -- días con foto en que la empresa no tenía stock disponible
  dias_obs       integer not null default 0,   -- días con foto en la ventana
  en_quiebre     boolean not null default false,
  desde          date,                         -- inicio del quiebre vigente
  ultimo_inicio  date,
  precio_ref     numeric,
  ventana_desde  date,
  ventana_hasta  date,
  calculado_at   timestamptz not null default now()
);

alter table public.com_quiebres_reporte     enable row level security;
alter table public.com_quiebres_reporte_sku enable row level security;
alter table public.cmp_quiebre_empresa      enable row level security;
-- Lectura para usuarios con sesión; se escribe sólo por las funciones de abajo (sin políticas de escritura)
drop policy if exists com_quiebres_rep_ver on public.com_quiebres_reporte;
create policy com_quiebres_rep_ver on public.com_quiebres_reporte for select to authenticated using (true);
drop policy if exists com_quiebres_rep_sku_ver on public.com_quiebres_reporte_sku;
create policy com_quiebres_rep_sku_ver on public.com_quiebres_reporte_sku for select to authenticated using (true);
drop policy if exists cmp_quiebre_emp_ver on public.cmp_quiebre_empresa;
create policy cmp_quiebre_emp_ver on public.cmp_quiebre_empresa for select to authenticated using (true);
revoke all on public.com_quiebres_reporte, public.com_quiebres_reporte_sku, public.cmp_quiebre_empresa from anon;
revoke insert, update, delete on public.com_quiebres_reporte, public.com_quiebres_reporte_sku, public.cmp_quiebre_empresa from authenticated;
revoke truncate, references, trigger on public.com_quiebres_reporte, public.com_quiebres_reporte_sku, public.cmp_quiebre_empresa from authenticated;
grant select on public.com_quiebres_reporte, public.com_quiebres_reporte_sku, public.cmp_quiebre_empresa to authenticated;

-- ── Precio neto de referencia: lo que realmente se cobró (90 días; si no hay, 12 meses) ──
create or replace function public.fn_com_precio_ref(p_sku text)
returns numeric language sql stable security definer set search_path to 'public' as $fn$
  select coalesce(
    (select sum(neto_venta) / nullif(sum(qty_venta), 0) from public.inv_ventas_dia
      where upper(trim(sku)) = upper(trim(p_sku)) and fecha > (now() at time zone 'America/Santiago')::date - 90 and qty_venta > 0),
    (select sum(neto_venta) / nullif(sum(qty_venta), 0) from public.inv_ventas_dia
      where upper(trim(sku)) = upper(trim(p_sku)) and fecha > (now() at time zone 'America/Santiago')::date - 365 and qty_venta > 0))
$fn$;

-- ── Evaluación: dónde hay stock de lo que el cliente pidió (producto, o cada componente del kit) ──
--   empresa      → no alcanza sumando todas las bodegas
--   sucursal     → no alcanza en la tienda, pero sí en la red (CD u otra tienda)
--   discrepancia → el sistema muestra stock suficiente en la tienda (revisar inventario)
create or replace function public.fn_com_quiebre_eval(p_sku text, p_sucursal text, p_unidades numeric)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $fn$
declare
  v_sku  text := upper(trim(coalesce(p_sku, '')));
  v_u    numeric := greatest(coalesce(p_unidades, 1), 0.01);
  v_foto date := (select max(snap_date) from public.inv_stock_snap);
  v_kit  boolean;
  v_lin  jsonb;
  v_prod text; v_tipo text; v_est text; v_tr numeric; v_tq text; v_precio numeric;
begin
  if public.fn_com_desc_actor() is null then raise exception 'Sesión no válida'; end if;
  v_kit := exists (select 1 from public.bsale_kits k where upper(trim(k.kit_sku)) = v_sku and k.es_kit)
       and exists (select 1 from public.bsale_kit_componentes c where upper(trim(c.kit_sku)) = v_sku and c.cantidad > 0);

  with lin as (
    select v_sku sku, 1::numeric cant where not v_kit
    union all
    select upper(trim(c.componente_sku)), sum(c.cantidad) from public.bsale_kit_componentes c
     where v_kit and upper(trim(c.kit_sku)) = v_sku and c.cantidad > 0 group by 1),
  st as (
    select upper(trim(s.sku)) sku,
           coalesce(sum(greatest(coalesce(s.qty_disponible, s.qty), 0)) filter (where s.sucursal_id = p_sucursal), 0) tienda,
           coalesce(sum(greatest(coalesce(s.qty_disponible, s.qty), 0)) filter (where s.sucursal_id = 'suc-mp' and s.sucursal_id <> p_sucursal), 0) cd,
           coalesce(sum(greatest(coalesce(s.qty_disponible, s.qty), 0)) filter (where s.sucursal_id not in ('suc-mp', p_sucursal)), 0) otras
      from public.inv_stock_snap s
     where s.snap_date = v_foto and upper(trim(s.sku)) in (select sku from lin) group by 1),
  ev as (
    select l.sku, l.cant, l.cant * v_u necesita, coalesce(st.tienda, 0) tienda, coalesce(st.cd, 0) cd, coalesce(st.otras, 0) otras,
           coalesce(st.tienda, 0) + coalesce(st.cd, 0) + coalesce(st.otras, 0) red,
           coalesce(r.producto, m.producto) producto, coalesce(r.transito, 0) transito, r.estado
      from lin l left join st on st.sku = l.sku
      left join public.cmp_reposicion_v2 r on r.sku = l.sku
      left join lateral (select producto from public.inv_sku_meta x where upper(trim(x.sku)) = l.sku limit 1) m on true)
  select jsonb_agg(jsonb_build_object('sku', sku, 'producto', producto, 'cantidad', cant, 'necesita', necesita,
           'tienda', tienda, 'cd', cd, 'otras', otras, 'red', red, 'transito', transito, 'estado', estado,
           'tipo', case when red < necesita then 'empresa' when tienda < necesita then 'sucursal' else 'ok' end) order by sku)
    into v_lin from ev;

  if v_lin is null then raise exception 'Producto % no encontrado', v_sku; end if;
  v_tq := case when exists (select 1 from jsonb_array_elements(v_lin) e where e->>'tipo' = 'empresa') then 'empresa'
               when exists (select 1 from jsonb_array_elements(v_lin) e where e->>'tipo' = 'sucursal') then 'sucursal'
               else 'discrepancia' end;
  select coalesce(r.producto, k.nombre, m.producto), coalesce(r.tipo_producto, m.tipo_producto), r.estado
    into v_prod, v_tipo, v_est
    from (select 1) z
    left join public.cmp_reposicion_v2 r on r.sku = v_sku
    left join public.bsale_kits k on upper(trim(k.kit_sku)) = v_sku
    left join lateral (select producto, tipo_producto from public.inv_sku_meta x where upper(trim(x.sku)) = v_sku limit 1) m on true
   limit 1;
  if v_prod is null then raise exception 'Producto % no encontrado', v_sku; end if;
  v_precio := public.fn_com_precio_ref(v_sku);
  select min((e->>'transito')::numeric / nullif((e->>'cantidad')::numeric, 0)) into v_tr from jsonb_array_elements(v_lin) e;

  return jsonb_build_object(
    'sku', v_sku, 'producto', v_prod, 'tipo_producto', v_tipo, 'es_kit', v_kit, 'unidades', v_u, 'tipo_quiebre', v_tq,
    'stock_foto', v_foto, 'estado_algoritmo', case when v_kit then 'Kit' else v_est end,
    -- para un kit: cuántos kits se pueden armar con lo que hay
    'stock_tienda', (select min(floor((e->>'tienda')::numeric / (e->>'cantidad')::numeric)) from jsonb_array_elements(v_lin) e),
    'stock_cd',     (select min(floor((e->>'cd')::numeric     / (e->>'cantidad')::numeric)) from jsonb_array_elements(v_lin) e),
    'stock_otras',  (select min(floor((e->>'otras')::numeric  / (e->>'cantidad')::numeric)) from jsonb_array_elements(v_lin) e),
    'transito', floor(coalesce(v_tr, 0)), 'precio_ref', round(v_precio), 'monto_ref', round(v_precio * v_u), 'lineas', v_lin,
    -- fecha estimada de la compra en camino más próxima (del producto, o de los componentes del kit que faltan)
    'proxima_llegada', (select min(d.fecha_estimada) from public.v_cmp_transito_detalle d
                         where d.pendiente > 0 and d.fecha_estimada >= (now() at time zone 'America/Santiago')::date
                           and upper(trim(d.sku)) in (select e->>'sku' from jsonb_array_elements(v_lin) e where not v_kit or e->>'tipo' <> 'ok')));
end $fn$;

-- ── Reportar un quiebre (jefe de tienda en su sucursal; gerencia comercial en cualquiera) ──
create or replace function public.fn_com_quiebre_reportar(
  p_sku text, p_sucursal text, p_unidades numeric, p_resultado text, p_nota text default null, p_fecha date default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $fn$
declare
  v_a    jsonb := public.fn_com_desc_actor();
  v_hoy  date := (now() at time zone 'America/Santiago')::date;
  v_f    date := coalesce(p_fecha, (now() at time zone 'America/Santiago')::date);
  v_ev   jsonb; v_id bigint; v_tq text; v_pesos numeric; v_n int;
begin
  if v_a is null or coalesce(v_a->>'rol_app', '') not in ('gerente', 'jefe') then
    raise exception 'Sólo jefaturas de tienda y gerencia comercial pueden reportar un quiebre';
  end if;
  if not exists (select 1 from public.inv_offices_map o where o.sucursal_id = p_sucursal and o.activa and o.vende) then
    raise exception 'Sucursal no válida para reportar';
  end if;
  if (v_a->>'rol_app') = 'jefe' and not exists (
       select 1 from public.com_vendedores v
        where v.usuario_id = v_a->>'usuario_id' and coalesce(v.activo, true)
          and (v.sucursal_id = p_sucursal or p_sucursal = any (coalesce(v.sucursales_extra, '{}'::text[])))) then
    raise exception 'Sólo puedes reportar quiebres de tu sucursal';
  end if;
  if coalesce(p_unidades, 0) <= 0 or p_unidades > 100000 then raise exception 'Indica las unidades que pidió el cliente'; end if;
  if p_resultado not in ('perdida', 'espera', 'sustituto', 'derivada') then raise exception 'Resultado no válido'; end if;
  if v_f > v_hoy or v_f < v_hoy - 7 then raise exception 'La fecha debe estar dentro de los últimos 7 días'; end if;

  v_ev := public.fn_com_quiebre_eval(p_sku, p_sucursal, p_unidades);
  v_tq := v_ev->>'tipo_quiebre';

  insert into public.com_quiebres_reporte (fecha, sucursal_id, sku, producto, tipo_producto, es_kit, unidades, resultado, nota,
    tipo_quiebre, stock_tienda, stock_cd, stock_otras, transito, stock_foto, precio_ref, monto_ref, estado_algoritmo,
    reportado_por, reportado_nombre)
  values (v_f, p_sucursal, v_ev->>'sku', v_ev->>'producto', v_ev->>'tipo_producto', (v_ev->>'es_kit')::boolean, p_unidades, p_resultado,
    nullif(trim(coalesce(p_nota, '')), ''), v_tq, (v_ev->>'stock_tienda')::numeric, (v_ev->>'stock_cd')::numeric, (v_ev->>'stock_otras')::numeric,
    (v_ev->>'transito')::numeric, (v_ev->>'stock_foto')::date, (v_ev->>'precio_ref')::numeric, (v_ev->>'monto_ref')::numeric,
    v_ev->>'estado_algoritmo', v_a->>'usuario_id', v_a->>'nombre')
  returning id into v_id;

  -- Líneas de compra afectadas: lo que faltó (en un kit, sólo los componentes que no alcanzaban).
  -- El monto del reporte se reparte entre ellas según su precio, para no contarlo dos veces.
  select count(*), sum(coalesce(public.fn_com_precio_ref(e->>'sku'), 0) * (e->>'cantidad')::numeric)
    into v_n, v_pesos
    from jsonb_array_elements(v_ev->'lineas') e where v_tq = 'discrepancia' or e->>'tipo' <> 'ok';
  insert into public.com_quiebres_reporte_sku (reporte_id, sku, unidades, tipo_quiebre, stock_tienda, stock_red, monto_ref)
  select v_id, e->>'sku', (e->>'necesita')::numeric, case when v_tq = 'discrepancia' then 'discrepancia' else e->>'tipo' end,
         (e->>'tienda')::numeric, (e->>'red')::numeric,
         round((v_ev->>'monto_ref')::numeric * case when coalesce(v_pesos, 0) > 0
               then coalesce(public.fn_com_precio_ref(e->>'sku'), 0) * (e->>'cantidad')::numeric / v_pesos else 1.0 / v_n end)
    from jsonb_array_elements(v_ev->'lineas') e where v_tq = 'discrepancia' or e->>'tipo' <> 'ok';

  return v_ev || jsonb_build_object('id', v_id);
end $fn$;

-- ── Anular un reporte propio mientras Abastecimiento no lo ha tomado ──
create or replace function public.fn_com_quiebre_anular(p_id bigint, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $fn$
declare v_a jsonb := public.fn_com_desc_actor(); v_n int;
begin
  if v_a is null then raise exception 'Sesión no válida'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 3 then raise exception 'Indica el motivo'; end if;
  update public.com_quiebres_reporte set estado = 'descartado', respuesta = 'Anulado por quien reportó: ' || trim(p_motivo),
         gestionado_por = v_a->>'nombre', gestionado_at = now()
   where id = p_id and estado = 'nuevo' and (reportado_por = v_a->>'usuario_id' or (v_a->>'rol_app') = 'gerente');
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'El reporte ya fue tomado por Abastecimiento o no es tuyo'; end if;
end $fn$;

-- ── Gestión de Abastecimiento: tomar, resolver o descartar reportes, con respuesta a la tienda ──
create or replace function public.fn_cmp_quiebre_gestionar(p_ids bigint[], p_estado text, p_respuesta text default null)
returns integer language plpgsql security definer set search_path to 'public' as $fn$
declare v_u record; v_n int;
begin
  select id, nombre, rol into v_u from public.usuarios where auth_uid = auth.uid() and coalesce(activo, true) limit 1;
  if v_u.id is null then raise exception 'Sesión no válida'; end if;
  if v_u.rol not in ('admin', 'admin_sistema', 'dir_general', 'dir_negocios') and not exists (
       select 1 from public.usuario_acceso a where a.usuario_id = v_u.id and a.app_codigo = 'compras' and coalesce(a.activo, true)) then
    raise exception 'Sólo Abastecimiento gestiona los reportes de quiebre';
  end if;
  if p_estado not in ('nuevo', 'en_gestion', 'resuelto', 'descartado') then raise exception 'Estado no válido'; end if;
  if p_estado = 'descartado' and length(trim(coalesce(p_respuesta, ''))) < 3 then raise exception 'Para descartar indica el motivo'; end if;
  update public.com_quiebres_reporte
     set estado = p_estado, respuesta = coalesce(nullif(trim(coalesce(p_respuesta, '')), ''), respuesta),
         gestionado_por = v_u.nombre, gestionado_at = now()
   where id = any (p_ids);
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

-- ── Quiebres de empresa medidos con la foto diaria (no dependen de que alguien reporte) ──
create or replace function public.fn_cmp_quiebre_empresa_refrescar()
returns integer language plpgsql security definer set search_path to 'public' as $fn$
declare
  v_hoy date := (now() at time zone 'America/Santiago')::date;
  v_ini date := (now() at time zone 'America/Santiago')::date - 120;
  v_n int;
begin
  delete from public.cmp_quiebre_empresa where true;
  insert into public.cmp_quiebre_empresa (sku, veces, dias_sin_stock, dias_obs, en_quiebre, desde, ultimo_inicio, precio_ref, ventana_desde, ventana_hasta)
  with d as (
    select upper(trim(s.sku)) sku, s.snap_date, sum(greatest(coalesce(s.qty_disponible, s.qty), 0)) q
      from public.inv_stock_snap s where s.snap_date > v_ini group by 1, 2),
  l as (select d.*, lag(d.q) over (partition by d.sku order by d.snap_date) qa,
               row_number() over (partition by d.sku order by d.snap_date desc) rn from d),
  a as (
    select sku,
           count(*) filter (where q <= 0 and (qa > 0 or qa is null)) veces,
           count(*) filter (where q <= 0) dias_sin,
           count(*) dias_obs,
           bool_or(q <= 0) filter (where rn = 1) en_quiebre,
           max(snap_date) filter (where q <= 0 and (qa > 0 or qa is null)) ultimo_inicio,
           min(snap_date) ini, max(snap_date) fin
      from l group by sku),
  pr as (
    select upper(trim(sku)) sku,
           sum(neto_venta) filter (where fecha > v_hoy - 90) / nullif(sum(qty_venta) filter (where fecha > v_hoy - 90), 0) p90,
           sum(neto_venta) / nullif(sum(qty_venta), 0) p365
      from public.inv_ventas_dia where fecha > v_hoy - 365 and qty_venta > 0 group by 1)
  select a.sku, a.veces, a.dias_sin, a.dias_obs, coalesce(a.en_quiebre, false),
         case when a.en_quiebre then a.ultimo_inicio end, a.ultimo_inicio, round(coalesce(pr.p90, pr.p365)), a.ini, a.fin
    from a join public.cmp_reposicion_v2 r on r.sku = a.sku left join pr on pr.sku = a.sku
   where a.dias_sin > 0 and coalesce(r.unid_12m, 0) > 0 and r.estado not in ('Servicio', 'Kit por definir');
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

-- ── Catálogo para reportar: productos de compra + kits que se venden ──
create or replace view public.v_com_quiebre_catalogo with (security_invoker = on) as
  select r.sku, r.producto, r.tipo_producto, false es_kit
    from public.cmp_reposicion_v2 r where r.estado <> 'Servicio' and r.producto is not null
  union all
  select upper(trim(k.kit_sku)), coalesce(k.nombre, m.producto), coalesce(m.tipo_producto, 'KIT'), true
    from public.bsale_kits k
    left join lateral (select producto, tipo_producto from public.inv_sku_meta x where upper(trim(x.sku)) = upper(trim(k.kit_sku)) limit 1) m on true
   where k.es_kit and coalesce(k.nombre, m.producto) is not null
     and not exists (select 1 from public.cmp_reposicion_v2 r where r.sku = upper(trim(k.kit_sku)));

-- ── Insumo por producto para Abastecimiento (ventana: 120 días) ──
create or replace view public.v_cmp_quiebres_sku with (security_invoker = on) as
with rep as (
  select l.sku,
         count(distinct r.id) reportes,
         count(distinct r.id) filter (where l.tipo_quiebre = 'empresa') rep_empresa,
         count(distinct r.id) filter (where l.tipo_quiebre = 'sucursal') rep_sucursal,
         count(distinct r.id) filter (where l.tipo_quiebre = 'discrepancia') rep_discrepancia,
         count(distinct r.id) filter (where r.estado = 'nuevo') pendientes,
         count(distinct r.id) filter (where r.es_kit) via_kit,
         coalesce(sum(l.unidades) filter (where l.tipo_quiebre <> 'discrepancia'), 0) unid_no_atendidas,
         coalesce(sum(l.unidades) filter (where l.tipo_quiebre <> 'discrepancia' and r.resultado = 'perdida'), 0) unid_perdidas,
         coalesce(sum(l.monto_ref) filter (where l.tipo_quiebre <> 'discrepancia' and r.resultado = 'perdida'), 0) monto_perdido,
         min(r.fecha) primer_reporte, max(r.fecha) ultimo_reporte,
         string_agg(distinct coalesce(s.nombre, r.sucursal_id), ', ') sucursales
    from public.com_quiebres_reporte_sku l
    join public.com_quiebres_reporte r on r.id = l.reporte_id
    left join public.sucursales s on s.id = r.sucursal_id
   where r.estado <> 'descartado' and r.fecha > (now() at time zone 'America/Santiago')::date - 120
   group by l.sku)
select coalesce(rep.sku, q.sku) sku, v.producto, v.tipo_producto, v.clasif_abcd, v.proveedor_nombre,
       v.estado estado_algoritmo, v.urgencia, v.reposicion, v.stock, v.transito, v.demanda_dia, v.fecha_quiebre,
       coalesce(rep.reportes, 0) reportes, coalesce(rep.rep_empresa, 0) rep_empresa, coalesce(rep.rep_sucursal, 0) rep_sucursal,
       coalesce(rep.rep_discrepancia, 0) rep_discrepancia, coalesce(rep.pendientes, 0) pendientes, coalesce(rep.via_kit, 0) via_kit,
       coalesce(rep.unid_no_atendidas, 0) unid_no_atendidas, coalesce(rep.unid_perdidas, 0) unid_perdidas,
       coalesce(rep.monto_perdido, 0) monto_perdido, rep.primer_reporte, rep.ultimo_reporte, rep.sucursales,
       coalesce(q.veces, 0) veces_quiebre_empresa, coalesce(q.dias_sin_stock, 0) dias_sin_stock, coalesce(q.dias_obs, 0) dias_obs,
       coalesce(q.en_quiebre, false) en_quiebre, q.desde quiebre_desde,
       round(coalesce(q.dias_sin_stock, 0) * coalesce(v.demanda_dia, 0)) unid_perdidas_estimadas,
       round(coalesce(q.dias_sin_stock, 0) * coalesce(v.demanda_dia, 0) * coalesce(q.precio_ref, 0)) monto_perdido_estimado,
       case
         when coalesce(rep.reportes, 0) > 0 and v.estado in ('Inactivo', 'Sin venta reciente', 'Sin ventas')
           then 'Reactivar: las tiendas lo piden y el algoritmo no lo compra'
         when coalesce(rep.reportes, 0) > 0 and v.estado = 'No comprar'
           then 'Marcado No comprar, pero tiene demanda'
         when coalesce(rep.reportes, 0) > 0 and coalesce(rep.rep_empresa, 0) = 0 and coalesce(rep.rep_sucursal, 0) = 0
           then 'Revisar inventario: la tienda no lo encuentra y el sistema muestra stock'
         when coalesce(rep.rep_empresa, 0) = 0 and coalesce(rep.rep_sucursal, 0) > 0 and not coalesce(q.en_quiebre, false)
           then 'Redistribuir: hay stock en la red'
         when (coalesce(q.en_quiebre, false) or coalesce(rep.rep_empresa, 0) > 0) and coalesce(v.transito, 0) > 0
           then 'En quiebre, con compra en tránsito'
         when v.estado = 'Reposición' then 'Comprar: ya está en reposición'
         when v.estado = 'Stock suficiente' and (coalesce(q.en_quiebre, false) or coalesce(rep.rep_empresa, 0) > 0)
           then 'Revisar: el algoritmo ve stock suficiente'
         when coalesce(q.en_quiebre, false) then 'En quiebre sin compra en curso'
         else 'Seguimiento'
       end senal
  from rep
  full join public.cmp_quiebre_empresa q on q.sku = rep.sku
  left join public.cmp_reposicion_v2 v on v.sku = coalesce(rep.sku, q.sku);

-- ── Arribos para el área comercial: qué viene en camino, cuánto y para cuándo (sin costos ni proveedor) ──
--   La fecha es la estimada de llegada al destino de la OC (normalmente el CD Maipú); a la tienda llega después, con la reposición.
create or replace view public.v_com_arribos with (security_invoker = on) as
with t as (
  select upper(trim(d.sku)) sku, d.oc_id, d.tipo_oc, d.estado, d.destino, d.fecha_estimada, d.pendiente
    from public.v_cmp_transito_detalle d where d.sku is not null and d.pendiente > 0),
a as (
  select sku, sum(pendiente) en_camino, count(distinct oc_id) n_oc,
         min(fecha_estimada) filter (where fecha_estimada >= (now() at time zone 'America/Santiago')::date) proxima_llegada,
         min(fecha_estimada) primera_fecha,
         jsonb_agg(jsonb_build_object('oc', oc_id, 'tipo', tipo_oc, 'estado', estado, 'destino', destino, 'fecha', fecha_estimada, 'pendiente', pendiente)
                   order by fecha_estimada nulls last, oc_id) ocs
    from t group by sku)
select r.sku, r.producto, r.tipo_producto, r.clasif_abcd, r.estado estado_algoritmo, r.stock stock_empresa, r.stock_tienda,
       r.demanda_dia, r.dias_cobertura, coalesce(a.en_camino, 0) en_camino, coalesce(a.n_oc, 0) n_oc,
       a.proxima_llegada, a.primera_fecha, a.ocs, coalesce(q.en_quiebre, false) en_quiebre, q.desde quiebre_desde
  from public.cmp_reposicion_v2 r
  left join a on a.sku = r.sku
  left join public.cmp_quiebre_empresa q on q.sku = r.sku
 where r.estado not in ('Servicio', 'Kit por definir') and r.producto is not null
   and (a.sku is not null or coalesce(r.unid_12m, 0) > 0 or coalesce(r.stock, 0) > 0);

revoke all on function public.fn_com_precio_ref(text), public.fn_com_quiebre_eval(text, text, numeric),
  public.fn_com_quiebre_reportar(text, text, numeric, text, text, date), public.fn_com_quiebre_anular(bigint, text),
  public.fn_cmp_quiebre_gestionar(bigint[], text, text), public.fn_cmp_quiebre_empresa_refrescar() from public, anon;
grant execute on function public.fn_com_precio_ref(text), public.fn_com_quiebre_eval(text, text, numeric),
  public.fn_com_quiebre_reportar(text, text, numeric, text, text, date), public.fn_com_quiebre_anular(bigint, text),
  public.fn_cmp_quiebre_gestionar(bigint[], text, text) to authenticated;
grant select on public.v_com_quiebre_catalogo, public.v_cmp_quiebres_sku, public.v_com_arribos to authenticated;

select public.fn_cmp_quiebre_empresa_refrescar();
-- Refresco diario 02:10 Chile, después de la foto de stock (04:30 UTC) y del resumen de disponibilidad (05:00 UTC)
select cron.schedule('cmp-quiebre-empresa-diario', '10 5 * * *', 'select public.fn_cmp_quiebre_empresa_refrescar()');
