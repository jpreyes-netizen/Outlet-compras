-- ════════════════════════════════════════════════════════════════════
-- COMPRAS · Cobertura por tienda (21-12-2026) — 1 de 3: tabla de rutas, columnas y función de cálculo
-- Problema: el cálculo sumaba el stock de todas las tiendas; una tienda con stock tapaba el quiebre de otra.
-- Regla: el stock de una tienda cubre solo a esa tienda. El CD y lo que viene al CD se reparten entre todas.
--        El sobrante real de una tienda (lo que no vende en plazo + seguridad + cobertura) descuenta compra
--        solo por las rutas de traslado habilitadas.
-- Este bloque es aditivo: no cambia el cálculo vigente.
-- ════════════════════════════════════════════════════════════════════

-- 1. Rutas de traslado entre tiendas que pueden descontar compra
create table if not exists public.cmp_ruta_traslado (
  origen          text        not null references public.sucursales(id),
  destino         text        not null references public.sucursales(id),
  activo          boolean     not null default false,
  nota            text,
  actualizado_at  timestamptz not null default now(),
  actualizado_por text,
  primary key (origen, destino),
  check (origen <> destino)
);
comment on table public.cmp_ruta_traslado is
  'Rutas entre tiendas cuyo sobrante real descuenta compra (regla por tienda, 21-12-2026). El traslado lo ejecuta Logística; Compras solo lo sugiere.';

insert into public.cmp_ruta_traslado (origen, destino, activo, nota, actualizado_por) values
  ('suc-lg',    'suc-maipu', true,  'Habilitada por JP el 21-12-2026', 'Claude a pedido de Juan Pablo Reyes'),
  ('suc-maipu', 'suc-lg',    true,  'Habilitada por JP el 21-12-2026', 'Claude a pedido de Juan Pablo Reyes'),
  ('suc-lg',    'suc-la',    false, 'Inactiva: Los Ángeles no entra por ahora', 'Claude a pedido de Juan Pablo Reyes'),
  ('suc-la',    'suc-lg',    false, 'Inactiva: Los Ángeles no entra por ahora', 'Claude a pedido de Juan Pablo Reyes'),
  ('suc-maipu', 'suc-la',    false, 'Inactiva: Los Ángeles no entra por ahora', 'Claude a pedido de Juan Pablo Reyes'),
  ('suc-la',    'suc-maipu', false, 'Inactiva: Los Ángeles no entra por ahora', 'Claude a pedido de Juan Pablo Reyes')
on conflict (origen, destino) do nothing;

alter table public.cmp_ruta_traslado enable row level security;
revoke all on public.cmp_ruta_traslado from anon;
grant select, insert, update, delete on public.cmp_ruta_traslado to authenticated;
drop policy if exists cmp_rt_lectura on public.cmp_ruta_traslado;
create policy cmp_rt_lectura on public.cmp_ruta_traslado for select to authenticated using (true);
drop policy if exists cmp_rt_escritura on public.cmp_ruta_traslado;
create policy cmp_rt_escritura on public.cmp_ruta_traslado for all to authenticated
  using      (exists (select 1 from public.usuarios u where u.auth_uid = auth.uid() and u.rol in ('admin', 'dir_general', 'dir_negocios')))
  with check (exists (select 1 from public.usuarios u where u.auth_uid = auth.uid() and u.rol in ('admin', 'dir_general', 'dir_negocios')));
-- Cada cambio queda en el historial y gatilla el recálculo, igual que el resto de la Política de compra
drop trigger if exists trg_log_cmp_ruta_traslado on public.cmp_ruta_traslado;
create trigger trg_log_cmp_ruta_traslado after insert or delete or update on public.cmp_ruta_traslado
  for each row execute function public.fn_cmp_param_log('origen', 'destino');

-- 2. Columnas nuevas del cálculo (livianas; el detalle por tienda va en cmp_reposicion_detalle)
alter table public.cmp_reposicion_v2
  add column if not exists gatillo             text,
  add column if not exists repo_empresa        numeric,
  add column if not exists repo_tiendas        numeric,
  add column if not exists quiebre_local       jsonb,
  add column if not exists necesidad_local     text[],
  add column if not exists traslados           jsonb,
  add column if not exists sobrante_tienda     jsonb,
  add column if not exists cob_tienda          jsonb,
  add column if not exists cobertura_real      numeric,
  add column if not exists fecha_quiebre_local date,
  add column if not exists prox_llegada        date;
comment on column public.cmp_reposicion_v2.gatillo             is 'Qué gatilla la compra: empresa (posición total bajo el punto de reorden) o local (una tienda se queda sin stock antes de que llegue una compra).';
comment on column public.cmp_reposicion_v2.repo_empresa        is 'Compra según la regla de la empresa (cálculo anterior), antes de múltiplos.';
comment on column public.cmp_reposicion_v2.repo_tiendas        is 'Compra según la regla por tienda, antes de múltiplos. Nunca es menor que repo_empresa.';
comment on column public.cmp_reposicion_v2.quiebre_local       is 'Tiendas que hoy están bajo su mínimo local y el CD no alcanza a reponer, con su solución: compra, traslado, camino.';
comment on column public.cmp_reposicion_v2.necesidad_local     is 'Tiendas que se quedan sin stock antes de que llegue una compra, después de contar CD, tránsito y traslados.';
comment on column public.cmp_reposicion_v2.traslados           is 'Traslados sugeridos entre tiendas: [{de, a, u}].';
comment on column public.cmp_reposicion_v2.sobrante_tienda     is 'Unidades de cada tienda que no alcanza a vender en plazo + seguridad + cobertura.';
comment on column public.cmp_reposicion_v2.cobertura_real      is 'Días hasta que la primera tienda con venta queda sin stock aunque el CD reparta todo lo que tiene.';

-- 3. Cálculo de un producto. Función pura: la usan el cálculo diario y las pruebas hacia atrás.
create or replace function public.fn_cmp_rt_calc(
  p_d      numeric,  -- venta diaria de la empresa (la misma del cálculo)
  p_part   jsonb,    -- participación de cada sucursal en la venta (suma 1, incluye el CD)
  p_st     jsonb,    -- stock disponible por sucursal
  p_tr     jsonb,    -- compra en camino por sucursal de destino
  p_tr_tot numeric,  -- compra en camino total del producto
  p_lt     numeric,  -- plazo del proveedor (días)
  p_ss     numeric,  -- seguridad de la clase (días)
  p_cob    numeric,  -- cobertura de la categoría (días)
  p_mat    numeric,  -- venta mensual mínima para que una tienda gatille
  p_rutas  jsonb,    -- rutas habilitadas: ["suc-lg>suc-maipu", ...]
  p_min    jsonb,    -- días mínimos locales por tienda (traslado + seguridad)
  p_q_emp  numeric   -- compra según la regla de la empresa (0 = no gatilla)
) returns jsonb
language plpgsql immutable
set search_path to 'public'
as $fn$
declare
  c_cd   constant text := 'suc-mp';
  c_eps  constant numeric := 0.000001;
  w      numeric := coalesce(p_lt, 0) + coalesce(p_ss, 0);
  h      numeric := coalesce(p_lt, 0) + coalesce(p_ss, 0) + coalesce(p_cob, 0);
  t      text[]; m int; i int; j int; k int; g int; aux int; n int := 0; lo int := 0; hi int := 365; it int := 0;
  d      numeric[] := '{}'; st numeric[] := '{}'; tr numeric[] := '{}'; rel boolean[] := '{}'; mn numeric[] := '{}';
  pp     numeric[]; r numeric[]; s numeric[]; ord int[]; cv numeric[];
  p0     numeric[]; nec numeric[]; cdw numeric[]; s0 numeric[]; falta numeric[]; ord0 int[]; tw numeric[]; th numeric[]; tf numeric[];
  dcd    numeric; cdst numeric; ptot numeric; pz numeric; rem numeric; a numeric; u numeric; q numeric; v_tot numeric; v_ft numeric := 0;
  v_local boolean := false; n_loc int; pos_ef numeric; q_calc numeric; q_fin numeric := 0; gat text;
  x1 numeric; cd_ numeric; cs numeric; x numeric; cr numeric; rc int[];
  recibe numeric[] := '{}'; entrega numeric[] := '{}'; pedir numeric[] := '{}'; al text[] := '{}'; rep boolean[] := '{}'; sol text[] := '{}';
  v_tiendas jsonb := '[]'; v_tras jsonb := '[]'; v_quiebre jsonb := '{}'; v_nec jsonb := '[]'; v_sobra jsonb := '{}'; v_cob jsonb := '{}';
begin
  select array_agg(z.k order by z.k) into t
    from (select jsonb_object_keys(coalesce(p_part, '{}')) k union select jsonb_object_keys(coalesce(p_st, '{}'))
          union select jsonb_object_keys(coalesce(p_tr, '{}'))) z where z.k <> c_cd;
  m := coalesce(array_length(t, 1), 0);
  if m = 0 or coalesce(p_d, 0) <= 0 then return null; end if;

  a := 0;
  for i in 1..m loop
    d[i]   := p_d * greatest(coalesce((p_part->>t[i])::numeric, 0), 0);
    st[i]  := greatest(coalesce((p_st->>t[i])::numeric, 0), 0);
    tr[i]  := greatest(coalesce((p_tr->>t[i])::numeric, 0), 0);
    rel[i] := d[i] * 30 >= coalesce(p_mat, 1) - 0.000000001;
    mn[i]  := d[i] * coalesce((p_min->>t[i])::numeric, 5);
    a := a + tr[i];
  end loop;
  dcd  := p_d * greatest(coalesce((p_part->>c_cd)::numeric, 0), 0);
  cdst := greatest(coalesce((p_st->>c_cd)::numeric, 0), 0);
  ptot := cdst + greatest(coalesce(p_tr_tot, 0) - a, 0);

  -- La vuelta 0 es el cálculo de hoy. Las siguientes buscan en cuántos días gatilla la regla por tienda (para la fecha de pedido).
  loop
    pz := greatest(0, ptot - dcd * n); rem := greatest(0, pz - dcd * w);
    pp := '{}'; r := '{}'; s := '{}'; cv := '{}'; ord := '{}';
    tw := array_fill(0::numeric, array[m * m]);
    for i in 1..m loop
      pp[i]  := st[i] + tr[i] - d[i] * n;      -- sin tope en 0: lo que le falte a futuro sale del CD o de los traslados
      r[i]   := case when rel[i] then greatest(0, d[i] * w - pp[i]) else 0 end;
      s[i]   := greatest(0, floor(least(greatest(0, st[i] - d[i] * n), pp[i] - d[i] * h) + c_eps));
      cv[i]  := case when d[i] > 0 then pp[i] / d[i] else 1000000000 end;
      ord[i] := i;
    end loop;
    for i in 1..m - 1 loop                       -- menor cobertura primero
      g := i;
      for k in i + 1..m loop if cv[ord[k]] < cv[ord[g]] or (cv[ord[k]] = cv[ord[g]] and ord[k] < ord[g]) then g := k; end if; end loop;
      if g <> i then aux := ord[i]; ord[i] := ord[g]; ord[g] := aux; end if;
    end loop;
    if it = 0 then p0 := pp; nec := r; s0 := s; ord0 := ord; cdw := array_fill(0::numeric, array[m]); end if;
    foreach k in array ord loop                  -- el CD y lo que viene al CD cubren primero
      a := least(r[k], rem); r[k] := r[k] - a; rem := rem - a;
      if it = 0 then cdw[k] := a; end if;
    end loop;
    foreach k in array ord loop                  -- después, el sobrante real de otra tienda por ruta habilitada
      while r[k] > c_eps loop
        g := null;
        for j in 1..m loop
          if j <> k and s[j] > 0 and coalesce(p_rutas ? (t[j] || '>' || t[k]), false) and (g is null or s[j] > s[g]) then g := j; end if;
        end loop;
        exit when g is null;
        u := least(ceil(r[k] - c_eps), s[g]);
        r[k] := greatest(0, r[k] - u); s[g] := s[g] - u;
        tw[(g - 1) * m + k] := tw[(g - 1) * m + k] + u;
      end loop;
    end loop;
    v_tot := 0;
    for i in 1..m loop if r[i] <= c_eps then r[i] := 0; end if; v_tot := v_tot + r[i]; end loop;

    if it = 0 then
      falta := r; th := tw; v_ft := v_tot; v_local := v_tot > c_eps;      -- th guarda los traslados de la ventana
      if v_local or coalesce(p_q_emp, 0) > 0 then n_loc := 0; exit; end if;
      n := 365;
    elsif it = 1 then
      if v_tot <= c_eps then n_loc := null; exit; end if;
      n := (lo + hi) / 2;
    else
      if v_tot > c_eps then hi := n; else lo := n; end if;
      if hi - lo <= 1 then n_loc := hi; exit; end if;
      n := (lo + hi) / 2;
    end if;
    it := it + 1;
  end loop;
  tw := th;

  -- Traslados hasta el horizonte completo: son los que descuentan compra
  s := s0; th := array_fill(0::numeric, array[m * m]); pos_ef := ptot;
  foreach k in array ord0 loop
    continue when not rel[k];
    q := greatest(0, d[k] * h - p0[k]);
    while q > c_eps loop
      g := null;
      for j in 1..m loop
        if j <> k and s[j] > 0 and coalesce(p_rutas ? (t[j] || '>' || t[k]), false) and (g is null or s[j] > s[g]) then g := j; end if;
      end loop;
      exit when g is null;
      u := least(ceil(q - c_eps), s[g]);
      q := greatest(0, q - u); s[g] := s[g] - u; pos_ef := pos_ef + u;
      th[(g - 1) * m + k] := th[(g - 1) * m + k] + u;
    end loop;
  end loop;
  for i in 1..m loop pos_ef := pos_ef + least(p0[i], d[i] * h); end loop;
  q_calc := greatest(0, ceil(p_d * h - pos_ef - c_eps));
  if coalesce(p_q_emp, 0) > 0 then gat := 'empresa'; q_fin := greatest(p_q_emp, q_calc);
  elsif v_local then gat := 'local'; q_fin := q_calc; end if;
  tf := case when q_fin > 0 then th else tw end;

  for i in 1..m loop
    recibe[i] := 0; entrega[i] := 0; pedir[i] := 0; al[i] := null; rep[i] := false; sol[i] := null;
    for j in 1..m loop recibe[i] := recibe[i] + tf[(j - 1) * m + i]; entrega[i] := entrega[i] + tf[(i - 1) * m + j]; end loop;
  end loop;
  if q_fin > 0 then                              -- para qué tiendas es la compra
    rem := greatest(0, ptot - dcd * h);
    foreach k in array ord0 loop
      q := greatest(0, greatest(0, d[k] * h - p0[k]) - recibe[k]);
      a := least(q, rem); rem := rem - a; pedir[k] := q - a;
    end loop;
  end if;

  -- Orden por cobertura con stock físico (sin lo que viene en camino), solo tiendas con venta relevante
  rc := '{}';
  for i in 1..m loop if rel[i] then rc := rc || i; end if; end loop;
  g := coalesce(array_length(rc, 1), 0);
  for i in 1..g - 1 loop
    for k in i + 1..g loop
      if st[rc[k]] / d[rc[k]] < st[rc[i]] / d[rc[i]] or (st[rc[k]] / d[rc[k]] = st[rc[i]] / d[rc[i]] and rc[k] < rc[i]) then aux := rc[i]; rc[i] := rc[k]; rc[k] := aux; end if;
    end loop;
  end loop;
  if g > 0 then
    x1 := st[rc[1]] / d[rc[1]];
    if cdst <= 0 then cr := x1;
    else
      cd_ := dcd; cs := cdst;
      for i in 1..g loop
        cd_ := cd_ + d[rc[i]]; cs := cs + st[rc[i]]; x := cs / cd_;
        if i = g or x <= st[rc[i + 1]] / d[rc[i + 1]] then cr := greatest(x1, x); exit; end if;
      end loop;
    end if;
    cr := least(999, cr);
    rem := cdst;
    foreach k in array rc loop
      continue when st[k] > mn[k];
      a := greatest(1, ceil(mn[k] - st[k] - c_eps));
      if rem >= a then rem := rem - a; rep[k] := true;
      else al[k] := case when st[k] <= 0 then 'cero' else 'bajo' end; end if;
    end loop;
  end if;

  for i in 1..m loop
    if al[i] is not null then
      sol[i] := case when recibe[i] > 0 and (falta[i] > c_eps or (gat = 'empresa' and pedir[i] > c_eps)) then 'traslado+compra'
                     when recibe[i] > 0 then 'traslado'
                     when falta[i] > c_eps then 'compra'
                     when tr[i] > 0 or ptot > cdst then 'camino'
                     when q_fin > 0 then 'compra' else 'revisar' end;
      v_quiebre := v_quiebre || jsonb_build_object(t[i], sol[i]);
    end if;
    if falta[i] > c_eps then v_nec := v_nec || to_jsonb(t[i]); end if;
    if s0[i] > 0 then v_sobra := v_sobra || jsonb_build_object(t[i], s0[i]); end if;
    if d[i] > 0 then v_cob := v_cob || jsonb_build_object(t[i], round(least(9999, st[i] / d[i]), 1));
    elsif st[i] > 0 then v_cob := v_cob || jsonb_build_object(t[i], null); end if;
    for j in 1..m loop
      if tf[(i - 1) * m + j] > 0 then v_tras := v_tras || jsonb_build_object('de', t[i], 'a', t[j], 'u', tf[(i - 1) * m + j]); end if;
    end loop;
    v_tiendas := v_tiendas || jsonb_build_object('id', t[i], 'part', round(d[i] / p_d, 4), 'd', round(d[i], 4), 'st', st[i], 'tr', tr[i],
      'cob', case when d[i] > 0 then round(least(9999, st[i] / d[i]), 1) end, 'rel', rel[i], 'nec', round(nec[i], 1), 'cd', round(cdw[i], 1),
      'sobra', s0[i], 'recibe', recibe[i], 'entrega', entrega[i], 'falta', round(falta[i], 1), 'obj', round(d[i] * h, 1), 'cuenta', round(least(p0[i], d[i] * h), 1),
      'pedir', round(pedir[i], 1), 'min', round(mn[i], 1), 'alerta', al[i], 'rep_cd', rep[i], 'sol', sol[i]);
  end loop;
  v_cob := v_cob || jsonb_build_object(c_cd, round(least(9999, cdst / p_d), 1));

  return jsonb_build_object('gatillo', gat, 'q', q_fin, 'q_emp', coalesce(p_q_emp, 0), 'falta', round(v_ft, 3), 'dias', n_loc, 'cob_real', round(cr, 1),
    'quiebre', v_quiebre, 'necesidad', v_nec, 'traslados', v_tras, 'sobra', v_sobra, 'cob', v_cob, 'pos_ef', round(pos_ef, 1), 'w', w, 'h', h,
    'cd', jsonb_build_object('part', round(dcd / p_d, 4), 'd', round(dcd, 4), 'st', cdst, 'tr', ptot - cdst, 'reserva', round(least(ptot, dcd * w), 1)),
    'tiendas', v_tiendas);
end $fn$;
revoke all on function public.fn_cmp_rt_calc(numeric, jsonb, jsonb, jsonb, numeric, numeric, numeric, numeric, numeric, jsonb, jsonb, numeric) from public, anon;
grant execute on function public.fn_cmp_rt_calc(numeric, jsonb, jsonb, jsonb, numeric, numeric, numeric, numeric, numeric, jsonb, jsonb, numeric) to authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- COMPRAS · Cobertura por tienda (21-12-2026) — 2 de 3: aplicar la regla dentro del cálculo diario
-- ════════════════════════════════════════════════════════════════════

-- Aplica la regla por tienda sobre el cálculo recién hecho.
-- regla_tienda = 1 → la compra oficial (estado, cantidad, inversión, urgencia) usa la regla por tienda.
-- regla_tienda = 0 → la compra oficial queda como antes; las columnas por tienda se llenan igual, para comparar.
create or replace function public.fn_cmp_regla_tienda()
returns integer
language plpgsql security definer
set search_path to 'public'
as $fn$
declare
  v_hoy   date    := (now() at time zone 'America/Santiago')::date;
  v_on    boolean := coalesce((select valor from public.cmp_param_algoritmo where clave = 'regla_tienda'), 0) = 1;
  v_mat   numeric := coalesce((select valor from public.cmp_param_algoritmo where clave = 'venta_min_tienda'), 1);
  v_mes   int     := least(11, greatest(1, coalesce((select valor from public.cmp_param_algoritmo where clave = 'meses_reparto_tienda'), 3)::int));
  v_ini   date    := (date_trunc('month', (now() at time zone 'America/Santiago')::date) - make_interval(months => v_mes))::date;
  v_rutas jsonb   := (select coalesce(jsonb_agg(origen || '>' || destino order by origen, destino), '[]') from public.cmp_ruta_traslado where activo);
  v_min   jsonb   := (select coalesce(jsonb_object_agg(sucursal_id, lead_time_traslado + seguridad_dias), '{}') from public.cmp_param_sucursal where activo);
  v_n     int;
begin
  drop table if exists t_rt_part, t_rt;

  -- Reparto de la venta entre sucursales: venta de los últimos meses cerrados más el mes en curso ÷ días con stock propio.
  -- Con menos de 14 días con stock se usa el promedio de 12 meses de la tienda (dem_tienda). Probado hacia atrás en 4 cortes (sep-nov 2026):
  -- el error del reparto baja entre 4 y 10 puntos respecto del promedio de 12 meses, y deja de asignar venta al CD, que ya no vende en mostrador.
  create temp table t_rt_part on commit drop as
  with base as (select sku, coalesce(dem_tienda, '{}') dem, coalesce(ventas_tienda, '{}') vta
                  from public.cmp_reposicion_v2 where estado in ('Reposición', 'Stock suficiente') and coalesce(demanda_dia, 0) > 0),
       suc as (select b.sku, z.k suc from base b cross join lateral (select jsonb_object_keys(b.vta) k union select jsonb_object_keys(b.dem)) z),
       vm as (select b.sku, s.key suc, sum(x.value::numeric) u from base b cross join lateral jsonb_each(b.vta) s cross join lateral jsonb_each_text(s.value) x
               where x.key >= to_char(v_ini, 'YYYY-MM') group by 1, 2),
       ds as (select sku, suc, sum(dias_stock) dias from public.cmp_disp_mes where mes >= v_ini group by 1, 2),
       r as (select s.sku, s.suc, coalesce(vm.u, 0) u, coalesce(ds.dias, 0) dias, greatest(coalesce((b.dem->>s.suc)::numeric, 0), 0) d12
               from suc s join base b on b.sku = s.sku left join vm on vm.sku = s.sku and vm.suc = s.suc left join ds on ds.sku = s.sku and ds.suc = s.suc),
       q as (select r.*, r.dias >= 14 rec, case when r.dias >= 14 then greatest(r.u, 0) / r.dias else r.d12 end tasa from r),
       t as (select sku, sum(tasa) tt, sum(d12) t12 from q group by 1)
  select q.sku,
         jsonb_object_agg(q.suc, round(case when t.tt > 0 then q.tasa / t.tt else q.d12 / t.t12 end, 6)) part,
         jsonb_object_agg(q.suc, jsonb_build_object('u', round(q.u), 'dias', q.dias, 'rec', t.tt > 0 and q.rec)) origen
    from q join t on t.sku = q.sku where t.tt > 0 or t.t12 > 0 group by q.sku;

  create temp table t_rt on commit drop as
  select c.sku, p.origen, coalesce(c.repo_empresa, c.reposicion_base, 0) q_emp,
         public.fn_cmp_rt_calc(c.demanda_dia, p.part, c.stock_tienda, c.transito_tienda, c.transito, c.lead_time_dias, c.dias_emergencia, c.periodo_cubrir,
                               v_mat, v_rutas, v_min, coalesce(c.repo_empresa, c.reposicion_base, 0)) j
    from public.cmp_reposicion_v2 c join t_rt_part p on p.sku = c.sku;

  update public.cmp_reposicion_v2 c set
         gatillo             = x.j->>'gatillo',
         repo_empresa        = x.q_emp,
         repo_tiendas        = (x.j->>'q')::numeric,
         quiebre_local       = nullif(x.j->'quiebre', '{}'),
         necesidad_local     = case when jsonb_array_length(x.j->'necesidad') > 0 then array(select jsonb_array_elements_text(x.j->'necesidad')) end,
         traslados           = nullif(x.j->'traslados', '[]'),
         sobrante_tienda     = nullif(x.j->'sobra', '{}'),
         cob_tienda          = x.j->'cob',
         cobertura_real      = (x.j->>'cob_real')::numeric,
         fecha_quiebre_local = v_hoy + floor((x.j->>'cob_real')::numeric)::int,
         prox_llegada        = l.f,
         reposicion          = case when v_on then (x.j->>'q')::numeric else c.reposicion end,
         inversion           = case when v_on then round(coalesce(c.costo_unitario, 0) * (x.j->>'q')::numeric) else c.inversion end,
         estado              = case when not v_on then c.estado when (x.j->>'q')::numeric > 0 then 'Reposición' else 'Stock suficiente' end,
         fecha_pedido        = case when not v_on then c.fecha_pedido when (x.j->>'q')::numeric > 0 then v_hoy
                                    else least(c.fecha_pedido, v_hoy + (x.j->>'dias')::int) end,
         urgencia            = case when not v_on then c.urgencia when (x.j->>'q')::numeric > 0 then 'Pedir hoy'
                                    when least(c.fecha_pedido, v_hoy + (x.j->>'dias')::int) <= v_hoy + 7 then 'Pedir esta semana'
                                    when least(c.fecha_pedido, v_hoy + (x.j->>'dias')::int) <= v_hoy + 30 then 'Pedir este mes'
                                    else 'Sin urgencia' end
    from t_rt x
    left join (select upper(trim(sku)) sku, min(fecha_estimada) f from public.v_cmp_transito_detalle where pendiente > 0 and sku is not null group by 1) l on l.sku = x.sku
   where x.sku = c.sku and x.j is not null;
  get diagnostics v_n = row_count;

  update public.cmp_reposicion_detalle dd
     set detalle = dd.detalle
         || jsonb_build_object('repo_empresa', x.q_emp, 'tienda', (x.j - 'cob' - 'sobra')
              || jsonb_build_object('activa', v_on, 'mat', v_mat, 'desde', to_char(v_ini, 'YYYY-MM'), 'origen', x.origen, 'rutas', v_rutas))
         || case when v_on then jsonb_build_object('repo', (x.j->>'q')::numeric, 'estado', case when (x.j->>'q')::numeric > 0 then 'Reposición' else 'Stock suficiente' end)
                 else '{}'::jsonb end
    from t_rt x where x.sku = dd.sku and x.j is not null;
  return v_n;
end $fn$;
revoke all on function public.fn_cmp_regla_tienda() from public, anon, authenticated;
grant execute on function public.fn_cmp_regla_tienda() to service_role;

-- Respaldo y cambio de la función diaria, hechos sobre la versión viva (se detiene si cambió desde el análisis)
do $do$
declare
  v_def   text := pg_get_functiondef('public.fn_cmp_reposicion_v2()'::regprocedure);
  v_nueva text;
  v_antes text := $a$  -- 01-nov-2026: productos que no se compran (descontinuados por nombre o marcados en Política de compra)
  update public.cmp_reposicion_v2 c set estado = 'No comprar', reposicion = 0, inversion = 0, urgencia = null, fecha_pedido = null
$a$;
  v_ahora text := $b$  -- 21-dic-2026: necesidad por tienda. El stock de una tienda ya no tapa el quiebre de otra (interruptor regla_tienda en cmp_param_algoritmo).
  -- Si este paso fallara, el cálculo de la empresa se guarda igual y la pantalla avisa que la regla no se aplicó.
  begin
    perform public.fn_cmp_regla_tienda();
  exception when others then
    raise warning 'fn_cmp_regla_tienda no se aplicó: % (%)', sqlerrm, sqlstate;
  end;
  -- 01-nov-2026: productos que no se compran (descontinuados por nombre o marcados en Política de compra)
  update public.cmp_reposicion_v2 c set estado = 'No comprar', reposicion = 0, inversion = 0, urgencia = null, fecha_pedido = null, gatillo = null, necesidad_local = null
$b$;
begin
  if md5(v_def) <> 'a219fc97c8ea8ad62b7e9fbb93b54cf5' then raise exception 'fn_cmp_reposicion_v2 cambió desde el análisis: revisar antes de aplicar'; end if;
  execute replace(v_def, 'FUNCTION public.fn_cmp_reposicion_v2()', 'FUNCTION public.fn_cmp_reposicion_v2_respaldo_20261221()');
  v_nueva := replace(v_def, v_antes, v_ahora);
  if v_nueva = v_def then raise exception 'No se encontró el bloque a reemplazar'; end if;
  execute v_nueva;
end $do$;
revoke all on function public.fn_cmp_reposicion_v2_respaldo_20261221() from public, anon, authenticated;

-- ════════════════════════════════════════════════════════════════════
-- COMPRAS · Cobertura por tienda (21-12-2026) — 3 de 3: parámetros, resumen y señal de Quiebres de stock
-- ════════════════════════════════════════════════════════════════════

-- 1. Parámetros (Política de compra). El interruptor parte apagado: se enciende con la pantalla publicada.
insert into public.cmp_param_algoritmo (clave, valor, nota, actualizado_por) values
  ('regla_tienda', 0, '1 = la compra considera la necesidad de cada tienda: el stock de una tienda no cubre a otra. 0 = solo el total de la empresa, como antes del 21-12-2026.', 'Claude a pedido de Juan Pablo Reyes'),
  ('venta_min_tienda', 1, 'Unidades al mes que debe vender una tienda de un producto para que su falta gatille la compra.', 'Claude a pedido de Juan Pablo Reyes'),
  ('meses_reparto_tienda', 3, 'Meses cerrados (más el mes en curso) con que se reparte la venta de la empresa entre las tiendas, según lo que vendió cada una por día con stock.', 'Claude a pedido de Juan Pablo Reyes')
on conflict (clave) do nothing;

-- 2. Resumen del cálculo: mismas columnas + efecto de la regla por tienda
create or replace view public.v_cmp_resumen_calculo with (security_invoker = true) as
select count(*) filter (where estado = 'Reposición') skus_reponer,
       round(coalesce(sum(inversion) filter (where estado = 'Reposición'), 0)) inversion,
       round(coalesce(sum(inversion) filter (where estado = 'Reposición' and clasif_abcd = 'A'), 0)) inversion_a,
       count(*) filter (where urgencia = 'Pedir hoy') pedir_hoy,
       count(*) filter (where fecha_quiebre <= current_date + 30 and estado in ('Reposición', 'Stock suficiente')) quiebres_30d,
       round(percentile_cont(0.5) within group (order by (stock_seguridad / nullif(demanda_dia, 0))::double precision)
             filter (where estado in ('Reposición', 'Stock suficiente') and demanda_dia > 0)::numeric, 1) ss_dias_mediana,
       max(calculado_at) calculado_at,
       coalesce((select p.valor from public.cmp_param_algoritmo p where p.clave = 'regla_tienda'), 0) = 1 regla_tienda,
       count(repo_tiendas) > 0 regla_calculada,
       count(*) filter (where gatillo = 'local') skus_local,
       round(coalesce(sum((repo_tiendas - repo_empresa) * costo_unitario) filter (where gatillo is not null), 0)) inversion_local,
       count(*) filter (where quiebre_local is not null and estado in ('Reposición', 'Stock suficiente')) skus_quiebre_local,
       count(*) filter (where traslados is not null and estado in ('Reposición', 'Stock suficiente')) skus_traslado
  from public.cmp_reposicion_v2;

-- 3. Quiebres de stock: "Redistribuir" solo si el CD tiene o si a otra tienda le sobra de verdad por una ruta habilitada.
--    Antes bastaba con que la red tuviera stock, aunque la otra tienda lo necesitara para su propia venta.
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
         string_agg(distinct coalesce(s.nombre, r.sucursal_id), ', ') sucursales,
         array_agg(distinct r.sucursal_id) filter (where l.tipo_quiebre = 'sucursal') sucs_falta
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
              and coalesce((v.stock_tienda->>'suc-mp')::numeric, 0) > 0
           then 'Redistribuir: hay stock en el CD'
         when coalesce(rep.rep_empresa, 0) = 0 and coalesce(rep.rep_sucursal, 0) > 0 and not coalesce(q.en_quiebre, false)
              and exists (select 1 from public.cmp_ruta_traslado rt where rt.activo and rt.destino = any (rep.sucs_falta)
                             and coalesce((v.sobrante_tienda->>rt.origen)::numeric, 0) > 0)
           then 'Redistribuir: sobra en otra tienda'
         when (coalesce(q.en_quiebre, false) or coalesce(rep.rep_empresa, 0) > 0 or coalesce(rep.rep_sucursal, 0) > 0) and coalesce(v.transito, 0) > 0
           then 'En quiebre, con compra en tránsito'
         when v.estado = 'Reposición' then 'Comprar: ya está en reposición'
         when v.estado = 'Stock suficiente' and (coalesce(q.en_quiebre, false) or coalesce(rep.rep_empresa, 0) > 0 or coalesce(rep.rep_sucursal, 0) > 0)
           then 'Revisar: el algoritmo ve stock suficiente'
         when coalesce(q.en_quiebre, false) then 'En quiebre sin compra en curso'
         else 'Seguimiento'
       end senal
  from rep
  full join public.cmp_quiebre_empresa q on q.sku = rep.sku
  left join public.cmp_reposicion_v2 v on v.sku = coalesce(rep.sku, q.sku);

-- 4. Evaluación del reporte de quiebre: agrega si el traslado es posible (CD o sobrante real por ruta habilitada)
do $do$
declare
  v_def text := pg_get_functiondef('public.fn_com_quiebre_eval(text,text,numeric)'::regprocedure);
  v_1 text; v_2 text; v_3 text;
begin
  if md5(v_def) <> 'de1535782382960f8c80b9b6c3eed17b' then raise exception 'fn_com_quiebre_eval cambió: revisar antes de aplicar'; end if;
  v_1 := replace(v_def,
    $a$           coalesce(r.producto, m.producto) producto, coalesce(r.transito, 0) transito, r.estado
      from lin l$a$,
    $b$           -- 21-dic-2026: unidades que de verdad se pueden mover a la tienda: CD + sobrante real de otra tienda por ruta habilitada
           coalesce(st.cd, 0) + coalesce((select sum(greatest(coalesce((r.sobrante_tienda->>x.origen)::numeric, 0), 0))
             from public.cmp_ruta_traslado x where x.activo and x.destino = p_sucursal), 0) mov,
           coalesce(r.producto, m.producto) producto, coalesce(r.transito, 0) transito, r.estado
      from lin l$b$);
  v_2 := replace(v_1, $a$'red', red, 'transito', transito,$a$, $b$'red', red, 'mov', mov, 'transito', transito,$b$);
  v_3 := replace(v_2, $a$    'transito', floor(coalesce(v_tr, 0)),$a$,
    $b$    'traslado_posible', not exists (select 1 from jsonb_array_elements(v_lin) e where e->>'tipo' = 'sucursal'
                                      and (e->>'tienda')::numeric + (e->>'mov')::numeric < (e->>'necesita')::numeric),
    'transito', floor(coalesce(v_tr, 0)),$b$);
  if v_1 = v_def or v_2 = v_1 or v_3 = v_2 then raise exception 'No se encontró alguno de los bloques a reemplazar'; end if;
  execute v_3;
end $do$;
