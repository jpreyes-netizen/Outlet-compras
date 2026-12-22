-- ═══════════════════════════════════════════════════════════════════════════
-- COMERCIAL · DESCUENTOS · varias categorías en una solicitud (22-dic-2026)
-- Va después de 2026-12-04_comercial_descuentos.sql.
--
-- Por qué: una solicitud llevaba una sola categoría y las compras suelen traer varias.
-- Quedaban productos de una categoría contados en otra (SD-0062: 155 cajas de piso
-- sumadas al tramo de siding) o el descuento completo cargado a una sola.
--
-- Qué cambia
--  · com_desc_solicitudes.categorias: una fila por categoría, con su cantidad, su precio
--    de lista, su tramo de la tabla, su % pedido y su % aprobado. Las columnas sueltas
--    (categoria, cantidad, precio_lista, pct_*) quedan como total de la solicitud.
--  · El tramo se busca por separado en cada categoría: no se suman cantidades distintas.
--  · Basta que una categoría pase la tabla de quien pide. Las que quedan dentro van como
--    referencia: ni cambian quién aprueba ni necesitan autorización.
--  · Resuelve quien puede autorizarlas todas: si una necesita al gerente, va al gerente.
--  · Quien aprueba puede dar un % distinto por categoría; 0 = esa no se autoriza.
--  · Una categoría no puede estar en dos solicitudes abiertas de la misma cotización.
--
-- Compatible con la pantalla anterior: com_desc_crear acepta los dos formatos y
-- com_desc_decidir agrega un parámetro opcional. Se aplica ANTES de publicar la pantalla.
-- No modifica solicitudes existentes.
-- Rollback: 2026-12-22_comercial_descuentos_varias_categorias_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 0. Solo sobre la versión conocida ─────────────────────────────────────
do $chk$
declare r record;
begin
  for r in select * from (values
      ('com_desc_crear',     '2aa7a31ab248d347e1c9a77608c83df4'),
      ('com_desc_decidir',   '2b0ed76e38f8972c52fb2d0849f826b2'),
      ('com_desc_verificar', 'f8ab82d194a5466ce9a825049d585720'),
      ('fn_com_desc_avisos', 'a3308e3d3f58aa39d0c3b2919fe36563')) v(fn, huella) loop
    if not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = r.fn and md5(p.prosrc) = r.huella) then
      raise exception '% cambió desde el 04-12-2026: revisar antes de aplicar', r.fn;
    end if;
  end loop;
end $chk$;

-- ─── 1. Desglose por categoría ─────────────────────────────────────────────
alter table public.com_desc_solicitudes add column if not exists categorias jsonb not null default '[]'::jsonb;
comment on column public.com_desc_solicitudes.categorias is
  'Desglose por categoría: [{categoria, unidad, cantidad, cantidad_bsale, precio_lista, pct_actual_cot, pct_tabla_solicitante, pct_tabla_jefe, pct_pedido, pct_aprobado}]. Las columnas sueltas son el total. Vacío en las anteriores al 22-12-2026: leer con fn_com_desc_cats().';

-- Desglose de una solicitud (to_jsonb de la fila). Las anteriores traen una sola categoría, en sus columnas
create or replace function public.fn_com_desc_cats(s jsonb)
returns jsonb language sql immutable set search_path = public as $fn$
  select case when coalesce(s->'categorias', '[]'::jsonb) <> '[]'::jsonb then s->'categorias'
    else jsonb_build_array(jsonb_build_object(
      'categoria', s->'categoria', 'unidad', s->'unidad', 'cantidad', s->'cantidad', 'cantidad_bsale', s->'cantidad_bsale',
      'precio_lista', s->'precio_lista', 'pct_actual_cot', s->'pct_actual_cot',
      'pct_tabla_solicitante', s->'pct_tabla_solicitante', 'pct_tabla_jefe', s->'pct_tabla_jefe',
      'pct_pedido', s->'pct_pedido', 'pct_aprobado', s->'pct_aprobado')) end
$fn$;

-- "5% en Marcos de puertas (40 unidades) + Cerraduras (12 unidades)"; con % distintos, lo repite en cada una
create or replace function public.fn_com_desc_cats_txt(p_cats jsonb, p_campo text)
returns text language sql immutable set search_path = public as $fn$
  select case when count(distinct (d->>p_campo)::numeric) = 1
    then public.fn_com_desc_pct(min((d->>p_campo)::numeric)) || ' en '
      || string_agg(format('%s (%s %s)', d->>'categoria', public.fn_com_desc_num((d->>'cantidad')::numeric), d->>'unidad'), ' + ' order by n)
    else string_agg(format('%s en %s (%s %s)', public.fn_com_desc_pct((d->>p_campo)::numeric), d->>'categoria',
      public.fn_com_desc_num((d->>'cantidad')::numeric), d->>'unidad'), ' + ' order by n) end
  from jsonb_array_elements(p_cats) with ordinality t(d, n)
$fn$;

-- ─── 2. Crear solicitud ────────────────────────────────────────────────────
-- p = { cot_id, motivo, comentario, precio_fuente, comp_*,
--       categorias: [{categoria, cantidad, pct_pedido, precio_lista (solo si precio_fuente = manual)}],
--       lineas:     [{..., categoria}] }
create or replace function public.com_desc_crear(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a           jsonb := public.fn_com_desc_actor();
  prm         jsonb := (select to_jsonb(x) from public.com_desc_parametros x where id = 1);
  v_perfil    text;
  v_cot       jsonb;
  v_suc       text;
  v_motivo    text := p->>'motivo';
  v_manual    boolean := coalesce(p->>'precio_fuente', 'bsale') = 'manual';
  v_lineas    jsonb := coalesce(p->'lineas', '[]'::jsonb);
  v_cats      jsonb := case when jsonb_typeof(p->'categorias') = 'array' then p->'categorias' else '[]'::jsonb end;
  v_varias    boolean;
  -- por categoría
  c           jsonb;
  v_cat       jsonb;
  v_nom       text;
  v_cant      numeric;
  v_pct       numeric;
  v_lista     numeric;
  v_desc_cot  numeric;
  v_cant_bs   numeric;
  v_tr        jsonb;
  v_pct_ej    numeric;
  v_pct_jf    numeric;
  v_pct_sol   numeric;
  -- de la solicitud completa
  v_det       jsonb := '[]'::jsonb;
  v_tot       jsonb;
  v_fuera     int := 0;          -- categorías que pasan la tabla de quien pide: son las que se autorizan
  v_pct_max   numeric := 0;      -- mayor % entre ellas
  v_jefe_ok   boolean := true;   -- el jefe de tienda alcanza a autorizarlas todas
  v_nivel     text;
  v_pct_comp  numeric;
  v_hoy       date := (now() at time zone 'America/Santiago')::date;
  v_cfecha    date := nullif(trim(coalesce(p->>'comp_fecha', '')), '')::date;
  v_cprecio   numeric := nullif(trim(coalesce(p->>'comp_precio', '')), '')::numeric;
  v_dup       jsonb;
  v_seg       text;
  v_id        uuid := gen_random_uuid();
begin
  if a is null then raise exception 'Sesión no válida: vuelve a ingresar al ERP.'; end if;
  v_perfil := a->>'perfil';
  if v_perfil is null then
    raise exception 'Tu usuario no está vinculado a un vendedor de Bsale. Pide a gerencia comercial que active tu ficha.';
  end if;
  if v_perfil = 'gerente' then
    raise exception 'El gerente comercial aplica el descuento directo en Bsale: no necesita pedir autorización.';
  end if;

  v_cot := (select to_jsonb(x) from public.com_cotizaciones x where x.id = p->>'cot_id');
  if v_cot is null then
    raise exception 'La cotización no está en el ERP. Sincroniza las cotizaciones y vuelve a intentarlo.';
  end if;
  if coalesce((v_cot->>'vigente')::boolean, true) = false then
    raise exception 'Esta versión de la cotización #% fue reemplazada en Bsale: abre la versión vigente.', v_cot->>'numero';
  end if;
  v_suc := (select sucursal_id from public.com_bsale_config where bsale_office_id::text = v_cot->>'office_id' limit 1);
  if v_suc is null then
    raise exception 'No se pudo identificar la sucursal de la cotización (oficina Bsale %).', coalesce(v_cot->>'office_id', '—');
  end if;
  -- Cualquier cotización de la propia tienda (pedido de F. León, 04-dic-2026): en tienda la cotización
  -- puede quedar a nombre de quien estaba en el puesto, no de quien atiende al cliente
  if not coalesce((a->'sucursales') ? v_suc, false) then
    raise exception 'La cotización #% es de otra sucursal: pide el descuento en las cotizaciones de tu tienda.', v_cot->>'numero';
  end if;

  if v_motivo is null or v_motivo not in ('tabla_jefatura', 'competencia') then
    raise exception 'Elige el motivo: tabla de jefatura o precio de la competencia.';
  end if;
  if jsonb_typeof(v_lineas) <> 'array' then raise exception 'Formato de líneas no válido.'; end if;
  -- Formato anterior (una categoría en los campos sueltos): se lleva al nuevo
  if jsonb_array_length(v_cats) = 0 then
    v_cats := jsonb_build_array(jsonb_build_object('categoria', p->'categoria', 'cantidad', p->'cantidad',
                                                   'precio_lista', p->'precio_lista', 'pct_pedido', p->'pct_pedido'));
  end if;
  v_varias := jsonb_array_length(v_cats) > 1;
  if not v_varias then   -- con una sola categoría, todo lo marcado entra en ella
    v_lineas := (select coalesce(jsonb_agg(l || jsonb_build_object('categoria', v_cats->0->'categoria') order by n), '[]'::jsonb)
                 from jsonb_array_elements(v_lineas) with ordinality t(l, n));
  end if;

  if v_manual then
    v_lineas := '[]'::jsonb;
  else
    if jsonb_array_length(v_lineas) = 0 then
      raise exception 'Marca los productos de la cotización que entran en la solicitud.';
    end if;
    begin
      perform sum((l->>'total_lista')::numeric + coalesce((l->>'total')::numeric, 0) + (l->>'cantidad')::numeric)
        from jsonb_array_elements(v_lineas) l;
    exception when others then
      raise exception 'Las líneas de la cotización no traen cantidad o precio válidos: vuelve a abrir el formulario.';
    end;
    if exists (select 1 from jsonb_array_elements(v_lineas) l
               where coalesce((l->>'total_lista')::numeric, 0) <= 0 or coalesce((l->>'cantidad')::numeric, 0) <= 0) then
      raise exception 'Hay productos marcados sin precio o sin cantidad (promociones a $0): desmárcalos.';
    end if;
    -- Segunda selección y descontinuados no tienen descuento
    v_seg := (select string_agg(distinct coalesce(nullif(l->>'producto', ''), l->>'sku'), ', ')
              from jsonb_array_elements(v_lineas) l
              where upper(coalesce(l->>'producto', '') || ' ' || coalesce(l->>'tipo', '')) ~ '(2DA|SEGUNDA)'
                 or exists (select 1 from public.log_sku_segunda s where s.sku = l->>'sku' and coalesce(s.activo, true)));
    if v_seg is not null then
      raise exception 'Los productos de segunda selección o descontinuados no tienen descuento: %.', v_seg;
    end if;
    -- Cada producto entra con una de las categorías pedidas: ninguno queda fuera del cálculo
    v_seg := (select string_agg(distinct coalesce(nullif(l->>'producto', ''), l->>'sku'), ', ')
              from jsonb_array_elements(v_lineas) l
              where not exists (select 1 from jsonb_array_elements(v_cats) x where x->>'categoria' = l->>'categoria'));
    if v_seg is not null and v_varias then
      raise exception 'Elige la categoría de estos productos: %.', v_seg;
    end if;
  end if;

  for c in select x from jsonb_array_elements(v_cats) with ordinality t(x, n) order by n loop
    v_cat := (select to_jsonb(x) from public.com_desc_categorias x where x.categoria = c->>'categoria' and x.activo);
    if v_cat is null then raise exception 'Elige una categoría de la tabla de descuentos.'; end if;
    v_nom := v_cat->>'categoria';
    if v_det @> jsonb_build_array(jsonb_build_object('categoria', v_nom)) then
      raise exception '% está repetida en la solicitud.', v_nom;
    end if;
    v_cant := nullif(trim(coalesce(c->>'cantidad', '')), '')::numeric;
    v_pct  := round(nullif(trim(coalesce(c->>'pct_pedido', '')), '')::numeric, 2);
    if v_cant is null or v_cant <= 0 then
      raise exception 'Ingresa la cantidad%, en %.', case when v_varias then ' de ' || v_nom else '' end, v_cat->>'unidad';
    end if;
    if v_pct is null or v_pct <= 0 or v_pct >= 100 then
      raise exception 'Ingresa el %% de descuento pedido%.', case when v_varias then ' en ' || v_nom else '' end;
    end if;
    if v_manual then
      v_lista := nullif(trim(coalesce(c->>'precio_lista', '')), '')::numeric;
      v_desc_cot := null;
      v_cant_bs := null;
    else
      -- El precio de lista, el descuento que ya trae la cotización y la cantidad salen de las
      -- líneas marcadas, no de lo que diga la pantalla: así el monto y los productos siempre cuadran.
      select sum((l->>'total_lista')::numeric),
             sum((l->>'total_lista')::numeric - coalesce((l->>'total')::numeric, (l->>'total_lista')::numeric)),
             sum((l->>'cantidad')::numeric)
        into v_lista, v_desc_cot, v_cant_bs
        from jsonb_array_elements(v_lineas) l
        where l->>'categoria' = v_nom;
      if v_lista is null then
        raise exception 'Marca los productos de % que entran en la solicitud, o quita esa categoría.', v_nom;
      end if;
      v_cant_bs := case when (v_cat->>'factor_bsale') is not null
                        then round(v_cant_bs / (v_cat->>'factor_bsale')::numeric, 2) end;
    end if;
    if v_lista is null or v_lista <= 0 then
      raise exception 'Falta el precio de lista con IVA de los productos de %.', case when v_varias then v_nom else 'la categoría' end;
    end if;

    -- Tabla: tramo según la cantidad de esta categoría (en la unidad de la tabla)
    v_tr := (select to_jsonb(t) from public.com_desc_tramos t
             where t.categoria = v_nom and t.desde <= floor(v_cant)
               and (t.hasta is null or floor(v_cant) <= t.hasta)
             order by t.desde desc limit 1);
    v_pct_ej  := coalesce((v_tr->>'pct_ejecutivo')::numeric, 0);
    v_pct_jf  := coalesce((v_tr->>'pct_jefe')::numeric, 0);
    v_pct_sol := case when v_perfil = 'jefe' then v_pct_jf else v_pct_ej end;
    if v_pct > v_pct_sol then
      v_fuera   := v_fuera + 1;
      v_pct_max := greatest(v_pct_max, v_pct);
      v_jefe_ok := v_jefe_ok and v_pct <= case when v_motivo = 'competencia' then (prm->>'tope_comp_jefe')::numeric else v_pct_jf end;
    end if;

    v_det := v_det || jsonb_build_object(
      'categoria', v_nom, 'unidad', v_cat->>'unidad', 'cantidad', v_cant, 'cantidad_bsale', v_cant_bs,
      'precio_lista', round(v_lista),
      'pct_actual_cot', case when not v_manual then round(greatest(v_desc_cot, 0) / v_lista * 100, 2) end,
      'desc_actual', case when not v_manual then greatest(v_desc_cot, 0) end,
      'pct_tabla_solicitante', v_pct_sol, 'pct_tabla_jefe', v_pct_jf, 'pct_pedido', v_pct, 'pct_aprobado', null);
  end loop;

  if v_fuera = 0 and v_varias then
    raise exception 'Todo lo pedido está dentro de tu tabla: aplícalo directo en Bsale, sin solicitud.';
  elsif v_fuera = 0 then
    raise exception 'Ese descuento está dentro de tu tabla (% para % %): aplícalo directo en Bsale, sin solicitud.',
      public.fn_com_desc_pct(v_pct_sol), public.fn_com_desc_num(v_cant), v_cat->>'unidad';
  end if;

  -- Totales de la solicitud: los % pesan según el precio de lista de cada categoría
  v_tot := (select jsonb_build_object(
      'categoria', string_agg(d->>'categoria', ' + ' order by n),
      'categorias', jsonb_agg(d->>'categoria'),
      'unidad', string_agg(distinct d->>'unidad', ' y '),
      'cantidad', sum((d->>'cantidad')::numeric),
      'cantidad_bsale', case when bool_and(d->>'cantidad_bsale' is not null) then sum((d->>'cantidad_bsale')::numeric) end,
      'precio_lista', sum((d->>'precio_lista')::numeric),
      'pct_actual_cot', round(sum((d->>'desc_actual')::numeric) / sum((d->>'precio_lista')::numeric) * 100, 2),
      'pct_tabla_solicitante', round(sum((d->>'precio_lista')::numeric * (d->>'pct_tabla_solicitante')::numeric) / sum((d->>'precio_lista')::numeric), 2),
      'pct_tabla_jefe', round(sum((d->>'precio_lista')::numeric * (d->>'pct_tabla_jefe')::numeric) / sum((d->>'precio_lista')::numeric), 2),
      'pct_pedido', round(sum((d->>'precio_lista')::numeric * (d->>'pct_pedido')::numeric) / sum((d->>'precio_lista')::numeric), 2))
    from jsonb_array_elements(v_det) with ordinality t(d, n));
  v_det := (select jsonb_agg(d - 'desc_actual' order by n) from jsonb_array_elements(v_det) with ordinality t(d, n));

  if v_motivo = 'competencia' then
    if coalesce(trim(p->>'comp_empresa'), '') = '' then raise exception 'Indica la empresa de la competencia.'; end if;
    if coalesce(trim(p->>'comp_archivo_path'), '') = '' then
      raise exception 'Adjunta la cotización de la competencia (PDF o imagen).';
    end if;
    if v_cfecha is null then raise exception 'Indica la fecha de la cotización de la competencia.'; end if;
    if v_cfecha > v_hoy then raise exception 'La fecha de la cotización de la competencia no puede ser futura.'; end if;
    if v_cfecha < v_hoy - (prm->>'dias_cot_competencia')::int then
      raise exception 'La cotización de la competencia tiene más de % días: pide una actualizada.', prm->>'dias_cot_competencia';
    end if;
    if v_cprecio is null or v_cprecio <= 0 then raise exception 'Ingresa el precio con IVA de la competencia.'; end if;
    -- Su precio se compara con el total de lo que entra en la solicitud
    v_lista := (v_tot->>'precio_lista')::numeric;
    v_pct_comp := round((1 - v_cprecio / v_lista) * 100, 2);
    if v_pct_comp <= 0 then
      raise exception 'La competencia no está más barata que nuestro precio de lista (% contra %).',
        public.fn_com_desc_clp(v_cprecio), public.fn_com_desc_clp(v_lista);
    end if;
    if v_pct_max > (prm->>'tope_comp_gerente')::numeric then
      raise exception 'Por precio de la competencia se autoriza hasta %.', public.fn_com_desc_pct((prm->>'tope_comp_gerente')::numeric);
    end if;
  end if;
  v_nivel := case when v_perfil = 'ejecutivo' and v_jefe_ok then 'jefe' else 'gerente' end;

  -- Una categoría, una sola solicitud abierta por cotización. El candado ordena dos envíos simultáneos
  perform pg_advisory_xact_lock(hashtextextended('com_desc:' || v_suc || ':' || coalesce(v_cot->>'numero', ''), 0));
  v_dup := (select jsonb_build_object('numero', s.numero, 'categoria', x->>'categoria')
            from public.com_desc_solicitudes s, jsonb_array_elements(public.fn_com_desc_cats(to_jsonb(s))) x
            where s.cot_numero = (v_cot->>'numero')::bigint and s.sucursal_id = v_suc
              and s.estado in ('pendiente_jefe', 'pendiente_gerente', 'aprobada')
              and (v_tot->'categorias') ? (x->>'categoria')
            order by s.numero limit 1);
  if v_dup is not null then
    raise exception 'Ya hay una solicitud abierta (SD-%) para esta cotización y categoría%.', lpad(v_dup->>'numero', 4, '0'),
      case when v_varias then ' (' || (v_dup->>'categoria') || ')' else '' end;
  end if;

  begin
  insert into public.com_desc_solicitudes (
    id, estado, nivel, nivel_inicial, sucursal_id, solicitante_id, solicitante_nombre, solicitante_perfil, solicitante_bsale_id,
    cot_id, cot_numero, cot_fecha, cot_total, cliente_nombre, vendedor_nombre,
    categoria, unidad, cantidad, cantidad_bsale, precio_lista, precio_fuente, pct_actual_cot, lineas, categorias,
    pct_tabla_solicitante, pct_tabla_jefe, pct_pedido, motivo, comentario,
    comp_empresa, comp_rut, comp_fecha, comp_archivo_path, comp_archivo_nombre, comp_productos, comp_precio,
    comp_incluye_despacho, comp_incluye_instalacion, comp_plazo_entrega, pct_competencia)
  values (
    v_id, 'pendiente_' || v_nivel, v_nivel, v_nivel, v_suc, a->>'usuario_id', a->>'nombre', v_perfil,
    nullif(a->>'bsale_user_id', '')::int,
    v_cot->>'id', (v_cot->>'numero')::bigint, (v_cot->>'fecha')::date, (v_cot->>'total')::numeric,
    v_cot->>'cliente_nombre', v_cot->>'vendedor_nombre',
    v_tot->>'categoria', v_tot->>'unidad', (v_tot->>'cantidad')::numeric, (v_tot->>'cantidad_bsale')::numeric,
    (v_tot->>'precio_lista')::numeric,
    case when v_manual then 'manual' else 'bsale' end,
    (v_tot->>'pct_actual_cot')::numeric, v_lineas, v_det,
    (v_tot->>'pct_tabla_solicitante')::numeric, (v_tot->>'pct_tabla_jefe')::numeric, (v_tot->>'pct_pedido')::numeric,
    v_motivo, nullif(trim(coalesce(p->>'comentario', '')), ''),
    case when v_motivo = 'competencia' then trim(p->>'comp_empresa') end,
    case when v_motivo = 'competencia' then nullif(trim(coalesce(p->>'comp_rut', '')), '') end,
    case when v_motivo = 'competencia' then v_cfecha end,
    case when v_motivo = 'competencia' then trim(p->>'comp_archivo_path') end,
    case when v_motivo = 'competencia' then nullif(trim(coalesce(p->>'comp_archivo_nombre', '')), '') end,
    case when v_motivo = 'competencia' then nullif(trim(coalesce(p->>'comp_productos', '')), '') end,
    case when v_motivo = 'competencia' then round(v_cprecio) end,
    case when v_motivo = 'competencia' then (p->>'comp_incluye_despacho')::boolean end,
    case when v_motivo = 'competencia' then (p->>'comp_incluye_instalacion')::boolean end,
    case when v_motivo = 'competencia' then nullif(trim(coalesce(p->>'comp_plazo_entrega', '')), '') end,
    v_pct_comp);
  exception when unique_violation then
    raise exception 'Ya hay una solicitud abierta para esta cotización y categoría: recarga Descuentos.';
  end;

  insert into public.com_desc_eventos (solicitud_id, evento, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
  values (v_id, 'creada', 'pendiente_' || v_nivel, a->>'usuario_id', a->>'nombre', v_perfil,
    format('Pide %s · %s · va a %s', public.fn_com_desc_cats_txt(v_det, 'pct_pedido'),
      case v_motivo when 'competencia' then 'competencia: ' || trim(p->>'comp_empresa') else 'tabla de jefatura' end,
      case v_nivel when 'jefe' then 'jefe de tienda' else 'gerente comercial' end));

  return (select to_jsonb(s) from public.com_desc_solicitudes s where s.id = v_id);
end $fn$;

-- ─── 3. Aprobar · rechazar · derivar ───────────────────────────────────────
-- p_categorias = [{categoria, pct}]: % a aprobar en cada categoría que pasa la tabla de quien pide (0 = no se
-- autoriza). Sin ella (una sola categoría, o la pantalla anterior), p_pct vale para todas.
drop function if exists public.com_desc_decidir(uuid, text, numeric, text);
create or replace function public.com_desc_decidir(p_id uuid, p_accion text, p_pct numeric default null, p_comentario text default null,
                                                   p_categorias jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a        jsonb := public.fn_com_desc_actor();
  prm      jsonb := (select to_jsonb(x) from public.com_desc_parametros x where id = 1);
  s        jsonb;
  v_estado text;
  v_ger    boolean;
  v_jefe   boolean;
  v_comp   boolean;
  v_cats   jsonb;
  v_varias boolean;
  v_pcts   jsonb := case when jsonb_typeof(p_categorias) = 'array' then p_categorias end;
  v_det    jsonb := '[]'::jsonb;
  c        jsonb;
  v_en     text;
  v_pct    numeric;
  v_pedido numeric;
  v_tabla  numeric;
  v_cap    numeric;
  v_n      int := 0;
  v_com    text := nullif(trim(coalesce(p_comentario, '')), '');
begin
  if a is null then raise exception 'Sesión no válida: vuelve a ingresar al ERP.'; end if;
  perform 1 from public.com_desc_solicitudes where id = p_id for update;
  s := (select to_jsonb(x) from public.com_desc_solicitudes x where x.id = p_id);
  if s is null then raise exception 'Solicitud no encontrada.'; end if;
  v_estado := s->>'estado';
  if v_estado not in ('pendiente_jefe', 'pendiente_gerente') then
    raise exception 'La solicitud ya no está pendiente (estado: %).', public.fn_com_desc_estado_label(v_estado);
  end if;
  if a->>'usuario_id' = s->>'solicitante_id' then raise exception 'No puedes resolver tu propia solicitud.'; end if;
  -- coalesce: sin perfil comercial el resultado debe ser "no", no NULL (un NULL saltaba los controles)
  v_ger  := coalesce(a->>'perfil', '') = 'gerente';
  v_jefe := coalesce(a->>'perfil', '') = 'jefe' and coalesce((a->'sucursales') ? (s->>'sucursal_id'), false);
  if v_estado = 'pendiente_gerente' and not v_ger then
    raise exception 'Esta solicitud la resuelve el gerente comercial.';
  end if;
  if v_estado = 'pendiente_jefe' and not (v_ger or v_jefe) then
    raise exception 'Solo el jefe de tienda de la sucursal o el gerente comercial pueden resolverla.';
  end if;

  if p_accion = 'aprobar' then
    v_cats   := public.fn_com_desc_cats(s);
    v_varias := jsonb_array_length(v_cats) > 1;
    v_comp   := s->>'motivo' = 'competencia';
    if v_varias and v_pcts is null and round(p_pct, 2) <> (s->>'pct_pedido')::numeric
       and (select count(distinct (x->>'pct_pedido')::numeric) from jsonb_array_elements(v_cats) x) > 1 then
      raise exception 'Esta solicitud pide un %% distinto por categoría: recarga la página (F5) para aprobarla.';
    end if;

    for c in select x from jsonb_array_elements(v_cats) with ordinality t(x, n) order by n loop
      v_en     := case when v_varias then ' en ' || (c->>'categoria') else '' end;
      v_pedido := (c->>'pct_pedido')::numeric;
      v_tabla  := coalesce((c->>'pct_tabla_solicitante')::numeric, 0);
      if v_varias and v_pedido <= v_tabla then
        v_pct := v_pedido;   -- dentro de su tabla: no depende de esta autorización
      else
        v_pct := round(case
          when v_pcts is not null then (select (x->>'pct')::numeric from jsonb_array_elements(v_pcts) x
                                        where x->>'categoria' = c->>'categoria' limit 1)
          when v_varias and (p_pct is null or round(p_pct, 2) = (s->>'pct_pedido')::numeric) then v_pedido
          else coalesce(p_pct, v_pedido) end, 2);
        if v_pct is null then raise exception 'Falta el %% a aprobar%.', v_en; end if;
        if v_pct < 0 or (v_pct = 0 and not v_varias) then raise exception 'El %% aprobado debe ser mayor que 0.'; end if;
        if v_pct > 0 then
          if v_pct > v_pedido then
            raise exception 'No puedes aprobar más de lo pedido% (%).', v_en, public.fn_com_desc_pct(v_pedido);
          end if;
          if v_pct <= v_tabla then
            raise exception 'Aprobar % no cambia nada%: su tabla ya le permite %. Aprueba un %% mayor o %.',
              public.fn_com_desc_pct(v_pct), v_en, public.fn_com_desc_pct(v_tabla), case when v_varias then 'déjala en 0' else 'recházala' end;
          end if;
          if not v_ger then
            v_cap := case when v_comp then (prm->>'tope_comp_jefe')::numeric else (c->>'pct_tabla_jefe')::numeric end;
            if v_pct > v_cap then
              raise exception 'Pasa tu tope% (%): apruébala hasta ese %% o derívala al gerente comercial.', v_en, public.fn_com_desc_pct(v_cap);
            end if;
          elsif v_comp and v_pct > (prm->>'tope_comp_gerente')::numeric then
            raise exception 'Por precio de la competencia el tope es %.', public.fn_com_desc_pct((prm->>'tope_comp_gerente')::numeric);
          end if;
          v_n := v_n + 1;
        end if;
      end if;
      v_det := v_det || (c || jsonb_build_object('pct_aprobado', v_pct));
    end loop;
    if v_n = 0 then raise exception 'Aprueba al menos una categoría sobre su tabla, o rechaza la solicitud.'; end if;

    v_pedido := (s->>'pct_pedido')::numeric;
    v_pct := (select round(sum((d->>'precio_lista')::numeric * (d->>'pct_aprobado')::numeric) / sum((d->>'precio_lista')::numeric), 2)
              from jsonb_array_elements(v_det) d);
    update public.com_desc_solicitudes set
      estado = 'aprobada', pct_aprobado = v_pct, categorias = v_det, decidido_at = now(),
      decidido_por_id = a->>'usuario_id', decidido_por_nombre = a->>'nombre', decidido_perfil = a->>'perfil',
      decision_comentario = v_com,
      vence_at = now() + make_interval(hours => (prm->>'vigencia_horas')::int),
      updated_at = now()
    where id = p_id;
    insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
    values (p_id, 'aprobada', v_estado, 'aprobada', a->>'usuario_id', a->>'nombre', a->>'perfil',
      'Aprueba ' || case
        when not v_varias then public.fn_com_desc_pct(v_pct)
          || case when v_pct < v_pedido then ' (pidió ' || public.fn_com_desc_pct(v_pedido) || ')' else '' end
        when not exists (select 1 from jsonb_array_elements(v_det) d where (d->>'pct_aprobado')::numeric <> (d->>'pct_pedido')::numeric)
          then public.fn_com_desc_cats_txt(v_det, 'pct_aprobado')
        else (select string_agg(
                case when (d->>'pct_aprobado')::numeric = 0 then '0% en ' || (d->>'categoria') || ', rige su tabla'
                     else public.fn_com_desc_pct((d->>'pct_aprobado')::numeric) || ' en ' || (d->>'categoria') end
                || case when (d->>'pct_aprobado')::numeric < (d->>'pct_pedido')::numeric
                        then ' (pidió ' || public.fn_com_desc_pct((d->>'pct_pedido')::numeric) || ')' else '' end, ' + ' order by n)
              from jsonb_array_elements(v_det) with ordinality t(d, n)) end
        || coalesce(' · ' || v_com, ''));

  elsif p_accion = 'rechazar' then
    if v_com is null then raise exception 'Escribe el motivo del rechazo.'; end if;
    update public.com_desc_solicitudes set
      estado = 'rechazada', decidido_at = now(),
      decidido_por_id = a->>'usuario_id', decidido_por_nombre = a->>'nombre', decidido_perfil = a->>'perfil',
      decision_comentario = v_com, updated_at = now()
    where id = p_id;
    insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
    values (p_id, 'rechazada', v_estado, 'rechazada', a->>'usuario_id', a->>'nombre', a->>'perfil', v_com);

  elsif p_accion = 'derivar' then
    if v_estado <> 'pendiente_jefe' or v_ger then
      raise exception 'Solo el jefe de tienda deriva una solicitud al gerente comercial.';
    end if;
    update public.com_desc_solicitudes set
      estado = 'pendiente_gerente', nivel = 'gerente', derivada_at = now(),
      derivada_por_id = a->>'usuario_id', derivada_por_nombre = a->>'nombre', derivada_comentario = v_com,
      updated_at = now()
    where id = p_id;
    insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
    values (p_id, 'derivada', v_estado, 'pendiente_gerente', a->>'usuario_id', a->>'nombre', a->>'perfil',
      coalesce(v_com, 'Derivada al gerente comercial'));
  else
    raise exception 'Acción no válida.';
  end if;

  return (select to_jsonb(x) from public.com_desc_solicitudes x where x.id = p_id);
end $fn$;
revoke execute on function public.com_desc_decidir(uuid, text, numeric, text, jsonb) from public, anon;
grant execute on function public.com_desc_decidir(uuid, text, numeric, text, jsonb) to authenticated;

-- ─── 4. Verificar un N° (caja): qué % va en cada categoría ─────────────────
create or replace function public.com_desc_verificar(p_numero bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
begin
  if auth.uid() is null then raise exception 'Sesión no válida: vuelve a ingresar al ERP.'; end if;
  return (select jsonb_build_object(
      'numero', s.numero, 'estado', s.estado, 'sucursal_id', s.sucursal_id,
      'cot_numero', s.cot_numero, 'cliente_nombre', s.cliente_nombre,
      'categoria', s.categoria, 'cantidad', s.cantidad, 'unidad', s.unidad,
      'categorias', (select jsonb_agg(jsonb_build_object('categoria', d->'categoria', 'cantidad', d->'cantidad', 'unidad', d->'unidad',
                                                         'pct_aprobado', d->'pct_aprobado', 'pct_tabla_solicitante', d->'pct_tabla_solicitante') order by n)
                     from jsonb_array_elements(public.fn_com_desc_cats(to_jsonb(s))) with ordinality t(d, n)),
      'pct_aprobado', s.pct_aprobado, 'vence_at', s.vence_at,
      'solicitante_nombre', s.solicitante_nombre, 'decidido_por_nombre', s.decidido_por_nombre,
      'decidido_at', s.decidido_at, 'doc_tipo', s.doc_tipo, 'doc_numero', s.doc_numero)
    from public.com_desc_solicitudes s where s.numero = p_numero);
end $fn$;

-- ─── 5. Avisos por correo: una línea por categoría ─────────────────────────
create or replace function public.fn_com_desc_avisos()
returns trigger language plpgsql security definer set search_path = public as $fn$
declare
  prm     jsonb;
  v_app   text := 'https://outletdepuertas-erp.netlify.app';
  v_sd    text;
  v_link  text;
  v_suc   text;
  v_asunto text;
  v_msg   text;
  v_det   text;
  v_cats  jsonb;
  v_varias boolean;
  v_dest  jsonb := '[]'::jsonb;
  v_jefes jsonb;
  v_ger   jsonb;
  v_sol   jsonb;
  d       jsonb;
  v_hoy   text := to_char(now() at time zone 'America/Santiago', 'YYYY-MM-DD');
  v_hora  text := to_char(now() at time zone 'America/Santiago', 'HH24:MI');
  v_nombres text;
begin
  if tg_op = 'UPDATE' and new.estado is not distinct from old.estado then return new; end if;
  begin
    prm := (select to_jsonb(x) from public.com_desc_parametros x where id = 1);
    if not coalesce((prm->>'avisos_email')::boolean, true) then return new; end if;
    if coalesce((select valor from public.config_sistema where clave = 'email_activo'), 'true') <> 'true' then return new; end if;

    v_sd   := 'SD-' || lpad(new.numero::text, 4, '0');
    v_link := v_app || '/#go/comercial/descuentos?sol=' || new.numero;
    v_suc  := coalesce((select nombre from public.com_bsale_config where sucursal_id = new.sucursal_id limit 1), new.sucursal_id);
    v_cats := public.fn_com_desc_cats(to_jsonb(new));
    v_varias := jsonb_array_length(v_cats) > 1;
    v_det  := concat_ws(E'\n',
      '· Cotización #' || coalesce(new.cot_numero::text, '—') || coalesce(' · ' || new.cliente_nombre, ''),
      case when v_varias then (
        select string_agg('· ' || (x->>'categoria') || ': ' || public.fn_com_desc_num((x->>'cantidad')::numeric) || ' ' || coalesce(x->>'unidad', '')
             || ' · lista ' || public.fn_com_desc_clp((x->>'precio_lista')::numeric)
             || ' · pide ' || public.fn_com_desc_pct((x->>'pct_pedido')::numeric)
             || ' (' || public.fn_com_desc_clp((x->>'precio_lista')::numeric * (x->>'pct_pedido')::numeric / 100) || ')', E'\n' order by n)
          || E'\n· Total: lista ' || public.fn_com_desc_clp(new.precio_lista) || ' · pide ' || public.fn_com_desc_pct(new.pct_pedido)
             || ' (' || public.fn_com_desc_clp(sum((x->>'precio_lista')::numeric * (x->>'pct_pedido')::numeric / 100)) || ')'
        from jsonb_array_elements(v_cats) with ordinality t(x, n))
      else
        '· ' || new.categoria || ': ' || public.fn_com_desc_num(new.cantidad) || ' ' || coalesce(new.unidad, '')
             || ' · lista ' || public.fn_com_desc_clp(new.precio_lista)
        || E'\n· Pide ' || public.fn_com_desc_pct(new.pct_pedido) || ' (' || public.fn_com_desc_clp(new.precio_lista * new.pct_pedido / 100) || ')' end,
      '· Motivo: ' || case new.motivo when 'competencia'
          then 'precio de la competencia · ' || coalesce(new.comp_empresa, '—') || ' está ' || public.fn_com_desc_pct(new.pct_competencia) || ' más barata'
          else 'tabla de jefatura' end,
      case when new.comentario is not null then '· Comentario: ' || new.comentario end);

    -- Jefes de la sucursal con acceso a Comercial (si no hay, avisa a gerencia)
    v_jefes := (select coalesce(jsonb_agg(distinct jsonb_build_object('correo', lower(u.correo), 'nombre', u.nombre)), '[]'::jsonb)
      from public.com_vendedores v join public.usuarios u on u.id = v.usuario_id
      where coalesce(v.activo, true) and v.sucursal_id = new.sucursal_id
        and (v.rol in ('jefe', 'gerencia') or (v.rol = 'coordinador' and prm->>'coordinador_como' = 'jefe'))
        and coalesce(u.activo, true) and u.correo like '%@%'
        and exists (select 1 from public.usuario_acceso ua where ua.usuario_id = u.id and ua.app_codigo = 'comercial' and coalesce(ua.activo, true)));
    v_ger := (select coalesce(jsonb_agg(jsonb_build_object('correo', lower(u.correo), 'nombre', u.nombre)), '[]'::jsonb)
      from public.usuarios u
      where u.id = any(array(select jsonb_array_elements_text(prm->'notificar_gerente_ids')))
        and coalesce(u.activo, true) and u.correo like '%@%');
    if jsonb_array_length(v_jefes) = 0 then v_jefes := v_ger; end if;
    v_sol := (select coalesce(jsonb_agg(jsonb_build_object('correo', lower(u.correo), 'nombre', u.nombre)), '[]'::jsonb)
      from public.usuarios u where u.id = new.solicitante_id and u.correo like '%@%');

    if new.estado = 'pendiente_jefe' then
      v_dest := v_jefes;
      v_asunto := 'Descuento por autorizar · ' || v_sd || ' · ' || v_suc;
      v_msg := concat_ws(E'\n', coalesce(new.solicitante_nombre, 'Un ejecutivo') || ' pide autorización de descuento y espera tu respuesta.', '',
        v_det, '', 'Plazo de respuesta: ' || public.fn_com_desc_plazo((prm->>'sla_jefe_min')::int) || '.', v_link);
    elsif new.estado = 'pendiente_gerente' then
      v_dest := v_ger;
      v_asunto := 'Descuento por autorizar (gerencia) · ' || v_sd || ' · ' || v_suc;
      v_msg := concat_ws(E'\n',
        case when new.derivada_at is not null
             then coalesce(new.derivada_por_nombre, 'El jefe de tienda') || ' derivó a gerencia la solicitud de ' || coalesce(new.solicitante_nombre, '—') || '.'
             else coalesce(new.solicitante_nombre, '—') || ' (' || case new.solicitante_perfil when 'jefe' then 'jefe de tienda' else 'ejecutivo' end
                  || ') pide autorización de descuento.' end,
        case when new.derivada_comentario is not null then 'Comentario del jefe: ' || new.derivada_comentario end, '',
        v_det, '', 'Plazo de respuesta: ' || public.fn_com_desc_plazo((prm->>'sla_gerente_min')::int) || '.', v_link);
    elsif new.estado = 'aprobada' then
      v_dest := v_sol;
      v_asunto := 'Descuento aprobado · ' || v_sd || ' · ' || public.fn_com_desc_pct(new.pct_aprobado);
      v_msg := concat_ws(E'\n',
        coalesce(new.decidido_por_nombre, 'Jefatura') || ' aprobó ' || public.fn_com_desc_pct(new.pct_aprobado)
          || case when new.pct_aprobado < new.pct_pedido then ' (pediste ' || public.fn_com_desc_pct(new.pct_pedido) || ')' else '' end
          || ' para la cotización #' || coalesce(new.cot_numero::text, '—') || '.',
        case when new.decision_comentario is not null then 'Comentario: ' || new.decision_comentario end, '',
        case when v_varias then (
          select string_agg('· ' || (x->>'categoria') || ': ' || case
              when (x->>'pct_aprobado')::numeric = 0 then 'no se autorizó; rige tu tabla (' || public.fn_com_desc_pct((x->>'pct_tabla_solicitante')::numeric) || ')'
              else public.fn_com_desc_pct((x->>'pct_aprobado')::numeric)
                || case when (x->>'pct_aprobado')::numeric < (x->>'pct_pedido')::numeric then ' (pediste ' || public.fn_com_desc_pct((x->>'pct_pedido')::numeric) || ')'
                        when (x->>'pct_pedido')::numeric <= (x->>'pct_tabla_solicitante')::numeric then ' (dentro de tu tabla)' else '' end end, E'\n' order by n)
          from jsonb_array_elements(v_cats) with ordinality t(x, n)) end,
        '· Vale hasta el ' || to_char(new.vence_at at time zone 'America/Santiago', 'DD/MM "a las" HH24:MI') || '.',
        '· Aplícalo en Bsale. Fuera de tabla, la caja lo aplica solo con el N° ' || v_sd || '.',
        '· Después cierra la solicitud con el N° de boleta o factura.', v_link);
    elsif new.estado = 'rechazada' then
      v_dest := v_sol;
      v_asunto := 'Descuento rechazado · ' || v_sd;
      v_msg := concat_ws(E'\n',
        coalesce(new.decidido_por_nombre, 'Jefatura') || ' rechazó tu solicitud de ' || public.fn_com_desc_pct(new.pct_pedido)
          || ' para la cotización #' || coalesce(new.cot_numero::text, '—') || '.', '',
        '· Motivo: ' || coalesce(new.decision_comentario, '—'), v_link);
    elsif new.estado = 'vencida' then
      v_dest := (select coalesce(jsonb_agg(distinct x), '[]'::jsonb)
                 from jsonb_array_elements(v_sol || case when new.solicitante_perfil = 'jefe' then v_ger else v_jefes end) x);
      v_asunto := 'Descuento aprobado sin boleta · ' || v_sd || ' · ' || v_suc;
      v_msg := concat_ws(E'\n',
        'La solicitud ' || v_sd || ' de ' || coalesce(new.solicitante_nombre, '—') || ' se aprobó hace '
          || (prm->>'vigencia_horas') || ' horas y no tiene boleta ni factura registrada.', '',
        v_det, '', 'Ciérrala como vendida (con el N° de boleta o factura) o como perdida.', v_link);
    else
      return new;
    end if;

    for d in select value from jsonb_array_elements(v_dest) loop
      insert into public.notificaciones (id, tipo, destino_correo, destino_nombre, asunto, mensaje, estado, accion, usuario, fecha, hora)
      values (gen_random_uuid()::text, 'Email', d->>'correo', d->>'nombre', v_asunto, v_msg, 'Pendiente', 'com_desc',
              'Comercial · Descuentos', v_hoy, v_hora);
    end loop;
    v_nombres := (select string_agg(x->>'nombre', ', ') from jsonb_array_elements(v_dest) x);
    if v_nombres is not null then
      insert into public.com_desc_eventos (solicitud_id, evento, estado_hasta, actor_nombre, actor_perfil, detalle)
      values (new.id, 'aviso', new.estado, 'Sistema', 'sistema', 'Correo a ' || v_nombres);
    end if;
  exception when others then
    raise warning 'com_desc avisos: %', sqlerrm;
  end;
  return new;
end $fn$;

notify pgrst, 'reload schema';
