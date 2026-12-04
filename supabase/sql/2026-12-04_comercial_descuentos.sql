-- ═══════════════════════════════════════════════════════════════════════════
-- COMERCIAL · MÓDULO DE DESCUENTOS · v1 (04-dic-2026)
-- Especificación: "Módulo de descuentos en el ERP — Especificación para construir"
-- (Francisco León, 03-dic-2026). Diciembre 2026 = marcha blanca, registro manual.
--
-- Diseño de control
--  · Las tablas se LEEN con RLS. Nadie escribe directo: crear, aprobar, rechazar,
--    derivar, cerrar, anular y editar tablas pasa por funciones SECURITY DEFINER
--    que validan perfil, sucursal, tope y estado. Así el tope no se puede saltar
--    desde la consola del navegador.
--  · El perfil sale de la ficha comercial (com_vendedores) y del acceso a la app
--    (usuario_acceso comercial.gerente o usuarios.rol admin/dir_general), igual
--    que resolverPerfil() en src/comercial/ComercialApp.jsx.
--  · Los avisos por correo usan la cañería existente: INSERT en notificaciones →
--    trigger_send_email_notification → Edge Function send-notification-email.
--  · Rollback: 2026-12-04_comercial_descuentos_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. Formatos para mensajes ─────────────────────────────────────────────
create or replace function public.fn_com_desc_num(x numeric)
returns text language sql immutable set search_path = public as $fn$
  select case
    when x is null then '—'
    when x = trunc(x) then translate(to_char(x, 'FM999,999,999,990'), ',', '.')
    else translate(to_char(round(x, 2), 'FM999,999,999,990.99'), ',.', '.,')
  end
$fn$;

create or replace function public.fn_com_desc_pct(x numeric)
returns text language sql immutable set search_path = public as $fn$ select public.fn_com_desc_num(x) || '%' $fn$;

create or replace function public.fn_com_desc_clp(x numeric)
returns text language sql immutable set search_path = public as $fn$ select '$' || public.fn_com_desc_num(round(x)) $fn$;

create or replace function public.fn_com_desc_plazo(m int)
returns text language sql immutable set search_path = public as $fn$
  select case when m is null then '—'
              when m % 60 = 0 then (m / 60)::text || case when m = 60 then ' hora' else ' horas' end
              else m::text || ' minutos' end
$fn$;

create or replace function public.fn_com_desc_estado_label(e text)
returns text language sql immutable set search_path = public as $fn$
  select case e
    when 'pendiente_jefe' then 'Pendiente jefe de tienda'
    when 'pendiente_gerente' then 'Pendiente gerente'
    when 'aprobada' then 'Aprobada'
    when 'rechazada' then 'Rechazada'
    when 'cerrada_vendida' then 'Cerrada – vendida'
    when 'cerrada_perdida' then 'Cerrada – perdida'
    when 'vencida' then 'Vencida'
    when 'anulada' then 'Anulada'
    else coalesce(e, '—') end
$fn$;

-- ─── 2. Tablas ─────────────────────────────────────────────────────────────
-- Categorías de la tabla de descuentos. factor_bsale = unidades de venta Bsale
-- que forman 1 unidad de la tabla (siding: 8 unidades = 1 caja). NULL = no se
-- conoce y la cantidad se ingresa a mano (wall panel, pendiente de confirmar).
create table if not exists public.com_desc_categorias (
  categoria    text primary key,
  unidad       text not null default 'unidades',
  factor_bsale numeric check (factor_bsale is null or factor_bsale > 0),
  tipo_bsale   text,
  nota         text,
  orden        int not null default 0,
  activo       boolean not null default true,
  updated_at   timestamptz not null default now(),
  updated_by   text
);

create table if not exists public.com_desc_tramos (
  id            bigint generated always as identity primary key,
  categoria     text not null references public.com_desc_categorias(categoria) on update cascade on delete cascade,
  desde         numeric not null check (desde >= 0),
  hasta         numeric check (hasta is null or hasta >= desde),
  pct_ejecutivo numeric(5,2) not null default 0 check (pct_ejecutivo >= 0 and pct_ejecutivo < 100),
  pct_jefe      numeric(5,2) not null default 0 check (pct_jefe >= 0 and pct_jefe < 100),
  updated_at    timestamptz not null default now(),
  updated_by    text,
  constraint com_desc_tramos_jefe_ge_ejecutivo check (pct_jefe >= pct_ejecutivo)
);
create unique index if not exists com_desc_tramos_uq on public.com_desc_tramos (categoria, desde);

-- Topes, plazos y listas (una sola fila)
create table if not exists public.com_desc_parametros (
  id                    int primary key default 1 check (id = 1),
  tope_comp_jefe        numeric(5,2) not null default 10,
  tope_comp_gerente     numeric(5,2) not null default 20,
  vigencia_horas        int not null default 24 check (vigencia_horas between 1 and 168),
  sla_jefe_min          int not null default 30,
  sla_gerente_min       int not null default 60,
  dias_cot_competencia  int not null default 15,
  empresas_competencia  text[] not null default array['MF Design','Kellinghusen','Home Newen','Decorax','MK','CHC'],
  notificar_gerente_ids text[] not null default array['USR-003'],
  coordinador_como      text not null default 'ejecutivo' check (coordinador_como in ('ejecutivo','jefe')),
  avisos_email          boolean not null default true,
  updated_at            timestamptz not null default now(),
  updated_by            text,
  constraint com_desc_prm_topes check (tope_comp_jefe > 0 and tope_comp_jefe <= tope_comp_gerente and tope_comp_gerente < 100)
);
insert into public.com_desc_parametros (id) values (1) on conflict (id) do nothing;

create table if not exists public.com_desc_solicitudes (
  id                      uuid primary key default gen_random_uuid(),
  numero                  bigint generated always as identity unique,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  estado                  text not null check (estado in ('pendiente_jefe','pendiente_gerente','aprobada','rechazada','cerrada_vendida','cerrada_perdida','vencida','anulada')),
  nivel                   text not null check (nivel in ('jefe','gerente')),
  nivel_inicial           text not null check (nivel_inicial in ('jefe','gerente')),
  sucursal_id             text not null,
  solicitante_id          text not null,
  solicitante_nombre      text,
  solicitante_perfil      text not null check (solicitante_perfil in ('ejecutivo','jefe')),
  solicitante_bsale_id    int,
  cot_id                  text not null,
  cot_numero              bigint,
  cot_fecha               date,
  cot_total               numeric,
  cliente_nombre          text,
  vendedor_nombre         text,
  categoria               text not null,
  unidad                  text,
  cantidad                numeric not null check (cantidad > 0),
  cantidad_bsale          numeric,   -- la que sale de las líneas de Bsale; si difiere de "cantidad", se ingresó a mano
  precio_lista            numeric not null check (precio_lista > 0),
  precio_fuente           text not null default 'bsale' check (precio_fuente in ('bsale','manual')),
  pct_actual_cot          numeric(5,2),
  lineas                  jsonb not null default '[]'::jsonb,
  pct_tabla_solicitante   numeric(5,2) not null default 0,
  pct_tabla_jefe          numeric(5,2) not null default 0,
  pct_pedido              numeric(5,2) not null check (pct_pedido > 0 and pct_pedido < 100),
  motivo                  text not null check (motivo in ('tabla_jefatura','competencia')),
  comentario              text,
  comp_empresa            text,
  comp_rut                text,
  comp_fecha              date,
  comp_archivo_path       text,
  comp_archivo_nombre     text,
  comp_productos          text,
  comp_precio             numeric,
  comp_incluye_despacho   boolean,
  comp_incluye_instalacion boolean,
  comp_plazo_entrega      text,
  pct_competencia         numeric(6,2),
  derivada_at             timestamptz,
  derivada_por_id         text,
  derivada_por_nombre     text,
  derivada_comentario     text,
  decidido_at             timestamptz,
  decidido_por_id         text,
  decidido_por_nombre     text,
  decidido_perfil         text,
  pct_aprobado            numeric(5,2),
  decision_comentario     text,
  vence_at                timestamptz,
  cerrada_at              timestamptz,
  cerrada_por_id          text,
  cerrada_por_nombre      text,
  doc_tipo                text check (doc_tipo in ('boleta','factura')),
  doc_numero              text,
  cierre_comentario       text,
  cerrada_fuera_plazo     boolean,
  anulada_at              timestamptz,
  anulada_por_nombre      text,
  anulada_motivo          text,
  constraint com_desc_sol_comp check (motivo <> 'competencia' or (comp_empresa is not null and comp_fecha is not null and comp_archivo_path is not null and comp_precio > 0))
);
create index if not exists com_desc_sol_suc_idx   on public.com_desc_solicitudes (sucursal_id, created_at desc);
create index if not exists com_desc_sol_estado_idx on public.com_desc_solicitudes (estado, vence_at);
create index if not exists com_desc_sol_sol_idx   on public.com_desc_solicitudes (solicitante_id, created_at desc);
create index if not exists com_desc_sol_cot_idx   on public.com_desc_solicitudes (cot_numero, sucursal_id);
-- Una sola solicitud abierta por cotización y categoría (cierra la carrera de dos envíos simultáneos)
create unique index if not exists com_desc_sol_abierta_uq on public.com_desc_solicitudes (cot_numero, sucursal_id, categoria)
  where estado in ('pendiente_jefe', 'pendiente_gerente', 'aprobada');

create table if not exists public.com_desc_eventos (
  id           bigint generated always as identity primary key,
  solicitud_id uuid not null references public.com_desc_solicitudes(id) on delete cascade,
  created_at   timestamptz not null default now(),
  evento       text not null,
  estado_desde text,
  estado_hasta text,
  actor_id     text,
  actor_nombre text,
  actor_perfil text,
  detalle      text
);
create index if not exists com_desc_ev_sol_idx on public.com_desc_eventos (solicitud_id, created_at);

-- Auditoría de cambios a tablas y topes (quién cambió qué y cuándo)
create table if not exists public.com_desc_tablas_log (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  usuario    text,
  objeto     text not null,
  antes      jsonb,
  despues    jsonb
);

-- Tramos que se cruzan dentro de una misma categoría: no se permiten
create or replace function public.fn_com_desc_tramos_check()
returns trigger language plpgsql set search_path = public as $fn$
begin
  if exists (
    select 1 from public.com_desc_tramos t
    where t.categoria = new.categoria and t.id <> new.id
      and numrange(t.desde, t.hasta, '[]') && numrange(new.desde, new.hasta, '[]')
  ) then
    raise exception 'El tramo % a % de "%" se cruza con otro tramo de la misma categoría.',
      new.desde, coalesce(new.hasta::text, 'más'), new.categoria;
  end if;
  return new;
end $fn$;
drop trigger if exists trg_com_desc_tramos_check on public.com_desc_tramos;
create trigger trg_com_desc_tramos_check before insert or update on public.com_desc_tramos
  for each row execute function public.fn_com_desc_tramos_check();

-- ─── 3. Perfil del usuario conectado ───────────────────────────────────────
-- perfil: 'ejecutivo' | 'jefe' | 'gerente' | null (sin ficha comercial activa)
create or replace function public.fn_com_desc_actor()
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
declare
  v_uid  uuid := auth.uid();
  v_u    jsonb;
  v_f    jsonb;
  v_ger  boolean;
  v_rol  text;
  v_coord text;
  v_acc  boolean;
begin
  if v_uid is null then return null; end if;
  v_u := (select to_jsonb(x) from (
            select id, nombre, correo, rol from public.usuarios
            where auth_uid = v_uid and coalesce(activo, true) limit 1) x);
  if v_u is null then return null; end if;
  v_ger := (v_u->>'rol') in ('admin', 'dir_general') or exists (
            select 1 from public.usuario_acceso a
            where a.usuario_id = v_u->>'id' and a.app_codigo = 'comercial'
              and a.rol_id = 'comercial.gerente' and coalesce(a.activo, true));
  v_f := (select to_jsonb(x) from (
            select bsale_user_id, sucursal_id, rol, coalesce(sucursales_extra, '{}'::text[]) as sucursales_extra
            from public.com_vendedores
            where usuario_id = v_u->>'id' and coalesce(activo, true)
            order by bsale_user_id limit 1) x);
  -- La ficha comercial cuenta solo con acceso activo a la app Comercial (igual que la pantalla y los avisos)
  v_acc := exists (select 1 from public.usuario_acceso a
                   where a.usuario_id = v_u->>'id' and a.app_codigo = 'comercial' and coalesce(a.activo, true));
  v_rol := case
    when v_ger then 'gerente'
    when v_f is null or not v_acc then null
    when (v_f->>'rol') in ('jefe', 'gerencia') then 'jefe'
    when (v_f->>'rol') = 'coordinador' then 'coordinador'
    else 'vendedor' end;
  v_coord := coalesce((select coordinador_como from public.com_desc_parametros where id = 1), 'ejecutivo');
  return jsonb_build_object(
    'usuario_id', v_u->>'id',
    'nombre', v_u->>'nombre',
    'rol_app', v_rol,
    'perfil', case v_rol when 'gerente' then 'gerente' when 'jefe' then 'jefe'
                         when 'coordinador' then v_coord when 'vendedor' then 'ejecutivo' else null end,
    'bsale_user_id', v_f->>'bsale_user_id',
    'sucursal_id', v_f->>'sucursal_id',
    'sucursales', case when v_f is null then '[]'::jsonb
                       else jsonb_build_array(v_f->>'sucursal_id') || coalesce(v_f->'sucursales_extra', '[]'::jsonb) end
  );
end $fn$;

-- Ayudas para RLS (se evalúan una vez por consulta)
create or replace function public.fn_com_desc_ve_todo()
returns boolean language sql stable security definer set search_path = public as $fn$
  select coalesce((public.fn_com_desc_actor()->>'perfil') = 'gerente', false)
$fn$;
create or replace function public.fn_com_desc_uid()
returns text language sql stable security definer set search_path = public as $fn$
  select public.fn_com_desc_actor()->>'usuario_id'
$fn$;
-- Jefes y coordinadores ven las solicitudes de sus sucursales; el ejecutivo, solo las suyas
create or replace function public.fn_com_desc_sucs_visibles()
returns text[] language sql stable security definer set search_path = public as $fn$
  select case when (a->>'rol_app') in ('jefe', 'coordinador')
              then array(select jsonb_array_elements_text(a->'sucursales'))
              else '{}'::text[] end
  from (select public.fn_com_desc_actor() as a) x
$fn$;

-- ─── 4. Crear solicitud ────────────────────────────────────────────────────
create or replace function public.com_desc_crear(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a           jsonb := public.fn_com_desc_actor();
  prm         jsonb := (select to_jsonb(x) from public.com_desc_parametros x where id = 1);
  v_perfil    text;
  v_cot       jsonb;
  v_suc       text;
  v_cat       jsonb;
  v_cant      numeric := nullif(trim(coalesce(p->>'cantidad', '')), '')::numeric;
  v_lista     numeric := nullif(trim(coalesce(p->>'precio_lista', '')), '')::numeric;
  v_pct       numeric := round(nullif(trim(coalesce(p->>'pct_pedido', '')), '')::numeric, 2);
  v_motivo    text := p->>'motivo';
  v_tr        jsonb;
  v_pct_ej    numeric;
  v_pct_jf    numeric;
  v_pct_sol   numeric;
  v_nivel     text;
  v_pct_comp  numeric;
  v_hoy       date := (now() at time zone 'America/Santiago')::date;
  v_cfecha    date := nullif(trim(coalesce(p->>'comp_fecha', '')), '')::date;
  v_cprecio   numeric := nullif(trim(coalesce(p->>'comp_precio', '')), '')::numeric;
  v_dup       bigint;
  v_seg       text;
  v_id        uuid := gen_random_uuid();
  v_lineas    jsonb := coalesce(p->'lineas', '[]'::jsonb);
  v_manual    boolean := coalesce(p->>'precio_fuente', 'bsale') = 'manual';
  v_cant_bs   numeric;
  v_desc_cot  numeric;
  v_pct_cot   numeric := nullif(trim(coalesce(p->>'pct_actual_cot', '')), '')::numeric;
begin
  if a is null then raise exception 'Sesión no válida: vuelve a ingresar al ERP.'; end if;
  v_perfil := a->>'perfil';
  if v_perfil is null then
    raise exception 'Tu usuario no está vinculado a un vendedor de Bsale. Pide a gerencia comercial que active tu ficha.';
  end if;
  if v_perfil = 'gerente' then
    raise exception 'El gerente comercial aplica el descuento directo en Bsale: no necesita pedir autorización.';
  end if;

  v_cot := (select to_jsonb(c) from public.com_cotizaciones c where c.id = p->>'cot_id');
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
  if (a->>'rol_app') = 'vendedor' and coalesce(v_cot->>'vendedor_bsale_id', '') <> coalesce(a->>'bsale_user_id', '-') then
    raise exception 'Solo puedes pedir descuento sobre tus propias cotizaciones.';
  end if;
  if (a->>'rol_app') <> 'vendedor' and not ((a->'sucursales') ? v_suc) then
    raise exception 'La cotización es de otra sucursal.';
  end if;

  v_cat := (select to_jsonb(c) from public.com_desc_categorias c where c.categoria = p->>'categoria' and c.activo);
  if v_cat is null then raise exception 'Elige una categoría de la tabla de descuentos.'; end if;
  if v_cant is null or v_cant <= 0 then raise exception 'Ingresa la cantidad, en %.', v_cat->>'unidad'; end if;
  if v_pct is null or v_pct <= 0 or v_pct >= 100 then raise exception 'Ingresa el %% de descuento pedido.'; end if;
  if v_motivo is null or v_motivo not in ('tabla_jefatura', 'competencia') then
    raise exception 'Elige el motivo: tabla de jefatura o precio de la competencia.';
  end if;
  if jsonb_typeof(v_lineas) <> 'array' then raise exception 'Formato de líneas no válido.'; end if;
  if v_manual then
    v_lineas := '[]'::jsonb;
  else
    if jsonb_array_length(v_lineas) = 0 then
      raise exception 'Marca los productos de la cotización que entran en la solicitud.';
    end if;
    -- El precio de lista, el descuento que ya trae la cotización y la cantidad salen de las
    -- líneas marcadas, no de lo que diga la pantalla: así el monto y los productos siempre cuadran.
    begin
      select sum((l->>'total_lista')::numeric),
             sum((l->>'total_lista')::numeric - coalesce((l->>'total')::numeric, (l->>'total_lista')::numeric)),
             sum((l->>'cantidad')::numeric)
        into v_lista, v_desc_cot, v_cant_bs
        from jsonb_array_elements(v_lineas) l;
    exception when others then
      raise exception 'Las líneas de la cotización no traen cantidad o precio válidos: vuelve a abrir el formulario.';
    end;
    if exists (select 1 from jsonb_array_elements(v_lineas) l
               where coalesce((l->>'total_lista')::numeric, 0) <= 0 or coalesce((l->>'cantidad')::numeric, 0) <= 0) then
      raise exception 'Hay productos marcados sin precio o sin cantidad (promociones a $0): desmárcalos.';
    end if;
    v_pct_cot := case when v_lista > 0 then round(greatest(v_desc_cot, 0) / v_lista * 100, 2) end;
    v_cant_bs := case when (v_cat->>'factor_bsale') is not null
                      then round(v_cant_bs / (v_cat->>'factor_bsale')::numeric, 2) end;
  end if;
  if v_lista is null or v_lista <= 0 then
    raise exception 'Falta el precio de lista con IVA de los productos de la categoría.';
  end if;

  -- Segunda selección y descontinuados no tienen descuento
  v_seg := (select string_agg(distinct coalesce(nullif(l->>'producto', ''), l->>'sku'), ', ')
            from jsonb_array_elements(v_lineas) l
            where upper(coalesce(l->>'producto', '') || ' ' || coalesce(l->>'tipo', '')) ~ '(2DA|SEGUNDA)'
               or exists (select 1 from public.log_sku_segunda s where s.sku = l->>'sku' and coalesce(s.activo, true)));
  if v_seg is not null then
    raise exception 'Los productos de segunda selección o descontinuados no tienen descuento: %.', v_seg;
  end if;

  -- Tabla: tramo según la cantidad (en la unidad de la tabla)
  v_tr := (select to_jsonb(t) from public.com_desc_tramos t
           where t.categoria = v_cat->>'categoria' and t.desde <= floor(v_cant)
             and (t.hasta is null or floor(v_cant) <= t.hasta)
           order by t.desde desc limit 1);
  v_pct_ej  := coalesce((v_tr->>'pct_ejecutivo')::numeric, 0);
  v_pct_jf  := coalesce((v_tr->>'pct_jefe')::numeric, 0);
  v_pct_sol := case when v_perfil = 'jefe' then v_pct_jf else v_pct_ej end;
  if v_pct <= v_pct_sol then
    raise exception 'Ese descuento está dentro de tu tabla (% para % %): aplícalo directo en Bsale, sin solicitud.',
      public.fn_com_desc_pct(v_pct_sol), public.fn_com_desc_num(v_cant), v_cat->>'unidad';
  end if;

  if v_motivo = 'tabla_jefatura' then
    v_nivel := case when v_perfil = 'ejecutivo' and v_pct <= v_pct_jf then 'jefe' else 'gerente' end;
  else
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
    v_pct_comp := round((1 - v_cprecio / v_lista) * 100, 2);
    if v_pct_comp <= 0 then
      raise exception 'La competencia no está más barata que nuestro precio de lista (% contra %).',
        public.fn_com_desc_clp(v_cprecio), public.fn_com_desc_clp(v_lista);
    end if;
    if v_pct > (prm->>'tope_comp_gerente')::numeric then
      raise exception 'Por precio de la competencia se autoriza hasta %.', public.fn_com_desc_pct((prm->>'tope_comp_gerente')::numeric);
    end if;
    v_nivel := case when v_perfil = 'ejecutivo' and v_pct <= (prm->>'tope_comp_jefe')::numeric then 'jefe' else 'gerente' end;
  end if;

  v_dup := (select numero from public.com_desc_solicitudes
            where cot_numero = (v_cot->>'numero')::bigint and sucursal_id = v_suc and categoria = v_cat->>'categoria'
              and estado in ('pendiente_jefe', 'pendiente_gerente', 'aprobada') limit 1);
  if v_dup is not null then
    raise exception 'Ya hay una solicitud abierta (SD-%) para esta cotización y categoría.', lpad(v_dup::text, 4, '0');
  end if;

  begin
  insert into public.com_desc_solicitudes (
    id, estado, nivel, nivel_inicial, sucursal_id, solicitante_id, solicitante_nombre, solicitante_perfil, solicitante_bsale_id,
    cot_id, cot_numero, cot_fecha, cot_total, cliente_nombre, vendedor_nombre,
    categoria, unidad, cantidad, cantidad_bsale, precio_lista, precio_fuente, pct_actual_cot, lineas,
    pct_tabla_solicitante, pct_tabla_jefe, pct_pedido, motivo, comentario,
    comp_empresa, comp_rut, comp_fecha, comp_archivo_path, comp_archivo_nombre, comp_productos, comp_precio,
    comp_incluye_despacho, comp_incluye_instalacion, comp_plazo_entrega, pct_competencia)
  values (
    v_id, 'pendiente_' || v_nivel, v_nivel, v_nivel, v_suc, a->>'usuario_id', a->>'nombre', v_perfil,
    nullif(a->>'bsale_user_id', '')::int,
    v_cot->>'id', (v_cot->>'numero')::bigint, (v_cot->>'fecha')::date, (v_cot->>'total')::numeric,
    v_cot->>'cliente_nombre', v_cot->>'vendedor_nombre',
    v_cat->>'categoria', v_cat->>'unidad', v_cant, v_cant_bs, round(v_lista),
    case when v_manual then 'manual' else 'bsale' end,
    case when v_manual then null else v_pct_cot end, v_lineas,
    v_pct_sol, v_pct_jf, v_pct, v_motivo, nullif(trim(coalesce(p->>'comentario', '')), ''),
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
    format('Pide %s en %s (%s %s) · %s · va a %s',
      public.fn_com_desc_pct(v_pct), v_cat->>'categoria', public.fn_com_desc_num(v_cant), v_cat->>'unidad',
      case v_motivo when 'competencia' then 'competencia: ' || trim(p->>'comp_empresa') else 'tabla de jefatura' end,
      case v_nivel when 'jefe' then 'jefe de tienda' else 'gerente comercial' end));

  return (select to_jsonb(s) from public.com_desc_solicitudes s where s.id = v_id);
end $fn$;

-- ─── 5. Aprobar · rechazar · derivar ───────────────────────────────────────
create or replace function public.com_desc_decidir(p_id uuid, p_accion text, p_pct numeric default null, p_comentario text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a        jsonb := public.fn_com_desc_actor();
  prm      jsonb := (select to_jsonb(x) from public.com_desc_parametros x where id = 1);
  s        jsonb;
  v_estado text;
  v_ger    boolean;
  v_jefe   boolean;
  v_pct    numeric;
  v_pedido numeric;
  v_cap    numeric;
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
  v_pedido := (s->>'pct_pedido')::numeric;

  if p_accion = 'aprobar' then
    v_pct := round(coalesce(p_pct, v_pedido), 2);
    if v_pct <= 0 then raise exception 'El %% aprobado debe ser mayor que 0.'; end if;
    if v_pct > v_pedido then
      raise exception 'No puedes aprobar más de lo pedido (%).', public.fn_com_desc_pct(v_pedido);
    end if;
    if v_pct <= (s->>'pct_tabla_solicitante')::numeric then
      raise exception 'Aprobar % no cambia nada: su tabla ya le permite %. Aprueba un %% mayor o recházala.',
        public.fn_com_desc_pct(v_pct), public.fn_com_desc_pct((s->>'pct_tabla_solicitante')::numeric);
    end if;
    if not v_ger then
      v_cap := case when s->>'motivo' = 'competencia' then (prm->>'tope_comp_jefe')::numeric else (s->>'pct_tabla_jefe')::numeric end;
      if v_pct > v_cap then
        raise exception 'Pasa tu tope (%): apruébala hasta ese %% o derívala al gerente comercial.', public.fn_com_desc_pct(v_cap);
      end if;
    elsif s->>'motivo' = 'competencia' and v_pct > (prm->>'tope_comp_gerente')::numeric then
      raise exception 'Por precio de la competencia el tope es %.', public.fn_com_desc_pct((prm->>'tope_comp_gerente')::numeric);
    end if;
    update public.com_desc_solicitudes set
      estado = 'aprobada', pct_aprobado = v_pct, decidido_at = now(),
      decidido_por_id = a->>'usuario_id', decidido_por_nombre = a->>'nombre', decidido_perfil = a->>'perfil',
      decision_comentario = v_com,
      vence_at = now() + make_interval(hours => (prm->>'vigencia_horas')::int),
      updated_at = now()
    where id = p_id;
    insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
    values (p_id, 'aprobada', v_estado, 'aprobada', a->>'usuario_id', a->>'nombre', a->>'perfil',
      'Aprueba ' || public.fn_com_desc_pct(v_pct)
        || case when v_pct < v_pedido then ' (pidió ' || public.fn_com_desc_pct(v_pedido) || ')' else '' end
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

-- ─── 6. Cerrar (vendida con boleta/factura, o perdida) ─────────────────────
create or replace function public.com_desc_cerrar(p_id uuid, p_resultado text, p_doc_tipo text default null,
                                                  p_doc_numero text default null, p_comentario text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a        jsonb := public.fn_com_desc_actor();
  s        jsonb;
  v_estado text;
  v_tipo   text := lower(trim(coalesce(p_doc_tipo, '')));
  v_num    text := regexp_replace(coalesce(p_doc_numero, ''), '\D', '', 'g');
  v_com    text := nullif(trim(coalesce(p_comentario, '')), '');
  v_fuera  boolean;
begin
  if a is null then raise exception 'Sesión no válida: vuelve a ingresar al ERP.'; end if;
  perform 1 from public.com_desc_solicitudes where id = p_id for update;
  s := (select to_jsonb(x) from public.com_desc_solicitudes x where x.id = p_id);
  if s is null then raise exception 'Solicitud no encontrada.'; end if;
  v_estado := s->>'estado';
  if v_estado not in ('aprobada', 'vencida') then
    raise exception 'Solo se cierran solicitudes aprobadas (estado actual: %).', public.fn_com_desc_estado_label(v_estado);
  end if;
  if not (coalesce(a->>'usuario_id' = s->>'solicitante_id', false)
          or coalesce(a->>'perfil', '') = 'gerente'
          or (coalesce(a->>'perfil', '') = 'jefe' and coalesce((a->'sucursales') ? (s->>'sucursal_id'), false))) then
    raise exception 'Solo quien la pidió, el jefe de tienda de la sucursal o el gerente comercial pueden cerrarla.';
  end if;

  if p_resultado = 'vendida' then
    if v_tipo not in ('boleta', 'factura') then raise exception 'Indica si es boleta o factura.'; end if;
    if v_num = '' then raise exception 'Ingresa el N° de la % de Bsale.', v_tipo; end if;
    v_fuera := now() > (s->>'vence_at')::timestamptz;
    update public.com_desc_solicitudes set
      estado = 'cerrada_vendida', doc_tipo = v_tipo, doc_numero = v_num, cierre_comentario = v_com,
      cerrada_fuera_plazo = v_fuera, cerrada_at = now(),
      cerrada_por_id = a->>'usuario_id', cerrada_por_nombre = a->>'nombre', updated_at = now()
    where id = p_id;
    insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
    values (p_id, 'cerrada_vendida', v_estado, 'cerrada_vendida', a->>'usuario_id', a->>'nombre', a->>'perfil',
      initcap(v_tipo) || ' N° ' || v_num || case when v_fuera then ' · registrada fuera del plazo de vigencia' else '' end
        || coalesce(' · ' || v_com, ''));
  elsif p_resultado = 'perdida' then
    update public.com_desc_solicitudes set
      estado = 'cerrada_perdida', cierre_comentario = v_com, cerrada_at = now(),
      cerrada_por_id = a->>'usuario_id', cerrada_por_nombre = a->>'nombre', updated_at = now()
    where id = p_id;
    insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
    values (p_id, 'cerrada_perdida', v_estado, 'cerrada_perdida', a->>'usuario_id', a->>'nombre', a->>'perfil',
      coalesce(v_com, 'El cliente no compró'));
  else
    raise exception 'Elige si la venta se concretó (vendida) o no (perdida).';
  end if;
  return (select to_jsonb(x) from public.com_desc_solicitudes x where x.id = p_id);
end $fn$;

-- ─── 7. Anular (quien la pidió, mientras está pendiente) ───────────────────
create or replace function public.com_desc_anular(p_id uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a        jsonb := public.fn_com_desc_actor();
  s        jsonb;
  v_estado text;
  v_mot    text := nullif(trim(coalesce(p_motivo, '')), '');
begin
  if a is null then raise exception 'Sesión no válida: vuelve a ingresar al ERP.'; end if;
  perform 1 from public.com_desc_solicitudes where id = p_id for update;
  s := (select to_jsonb(x) from public.com_desc_solicitudes x where x.id = p_id);
  if s is null then raise exception 'Solicitud no encontrada.'; end if;
  v_estado := s->>'estado';
  if a->>'usuario_id' <> s->>'solicitante_id' then raise exception 'Solo quien pidió la solicitud puede anularla.'; end if;
  if v_estado not in ('pendiente_jefe', 'pendiente_gerente') then
    raise exception 'Solo se anula una solicitud pendiente (estado actual: %).', public.fn_com_desc_estado_label(v_estado);
  end if;
  if v_mot is null then raise exception 'Escribe por qué la anulas.'; end if;
  update public.com_desc_solicitudes set
    estado = 'anulada', anulada_at = now(), anulada_por_nombre = a->>'nombre', anulada_motivo = v_mot, updated_at = now()
  where id = p_id;
  insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_id, actor_nombre, actor_perfil, detalle)
  values (p_id, 'anulada', v_estado, 'anulada', a->>'usuario_id', a->>'nombre', a->>'perfil', v_mot);
  return (select to_jsonb(x) from public.com_desc_solicitudes x where x.id = p_id);
end $fn$;

-- ─── 8. Verificar un N° (caja) ─────────────────────────────────────────────
-- Cualquier usuario del ERP puede verificar un N° de solicitud: la caja aplica
-- un descuento fuera de tabla solo con un N° aprobado y vigente.
create or replace function public.com_desc_verificar(p_numero bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
begin
  if auth.uid() is null then raise exception 'Sesión no válida: vuelve a ingresar al ERP.'; end if;
  return (select jsonb_build_object(
      'numero', s.numero, 'estado', s.estado, 'sucursal_id', s.sucursal_id,
      'cot_numero', s.cot_numero, 'cliente_nombre', s.cliente_nombre,
      'categoria', s.categoria, 'cantidad', s.cantidad, 'unidad', s.unidad,
      'pct_aprobado', s.pct_aprobado, 'vence_at', s.vence_at,
      'solicitante_nombre', s.solicitante_nombre, 'decidido_por_nombre', s.decidido_por_nombre,
      'decidido_at', s.decidido_at, 'doc_tipo', s.doc_tipo, 'doc_numero', s.doc_numero)
    from public.com_desc_solicitudes s where s.numero = p_numero);
end $fn$;

-- ─── 9. Editar tablas y topes (solo gerente comercial) ─────────────────────
-- p = { categoria_original?, categoria, unidad, factor_bsale, tipo_bsale, nota, orden, activo,
--       tramos: [{desde, hasta, pct_ejecutivo, pct_jefe}] }
create or replace function public.com_desc_guardar_categoria(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a      jsonb := public.fn_com_desc_actor();
  v_orig text := nullif(trim(coalesce(p->>'categoria_original', '')), '');
  v_cat  text := nullif(trim(coalesce(p->>'categoria', '')), '');
  v_antes jsonb;
  t      jsonb;
begin
  if coalesce(a->>'perfil', '') <> 'gerente' then raise exception 'Solo el gerente comercial edita las tablas.'; end if;
  if v_cat is null then raise exception 'Escribe el nombre de la categoría.'; end if;
  if jsonb_typeof(coalesce(p->'tramos', '[]'::jsonb)) <> 'array' then raise exception 'Formato de tramos no válido.'; end if;

  v_antes := (select jsonb_build_object('categoria', to_jsonb(c),
                'tramos', (select coalesce(jsonb_agg(to_jsonb(t2) order by t2.desde), '[]'::jsonb)
                           from public.com_desc_tramos t2 where t2.categoria = c.categoria))
              from public.com_desc_categorias c where c.categoria = coalesce(v_orig, v_cat));

  if v_orig is not null and v_orig <> v_cat then
    if exists (select 1 from public.com_desc_categorias where categoria = v_cat) then
      raise exception 'Ya existe una categoría llamada "%".', v_cat;
    end if;
    update public.com_desc_categorias set categoria = v_cat where categoria = v_orig;
  end if;

  insert into public.com_desc_categorias (categoria, unidad, factor_bsale, tipo_bsale, nota, orden, activo, updated_at, updated_by)
  values (v_cat,
          coalesce(nullif(trim(coalesce(p->>'unidad', '')), ''), 'unidades'),
          nullif(trim(coalesce(p->>'factor_bsale', '')), '')::numeric,
          nullif(trim(coalesce(p->>'tipo_bsale', '')), ''),
          nullif(trim(coalesce(p->>'nota', '')), ''),
          coalesce(nullif(trim(coalesce(p->>'orden', '')), '')::int, 0),
          coalesce((p->>'activo')::boolean, true),
          now(), a->>'nombre')
  on conflict (categoria) do update set
    unidad = excluded.unidad, factor_bsale = excluded.factor_bsale, tipo_bsale = excluded.tipo_bsale,
    nota = excluded.nota, orden = excluded.orden, activo = excluded.activo,
    updated_at = now(), updated_by = excluded.updated_by;

  delete from public.com_desc_tramos where categoria = v_cat;
  for t in select value from jsonb_array_elements(coalesce(p->'tramos', '[]'::jsonb))
           order by (value->>'desde')::numeric loop
    if nullif(trim(coalesce(t->>'desde', '')), '') is null then
      raise exception 'Cada tramo de "%" necesita un "desde".', v_cat;
    end if;
    if coalesce(nullif(trim(coalesce(t->>'pct_jefe', '')), '')::numeric, 0)
         < coalesce(nullif(trim(coalesce(t->>'pct_ejecutivo', '')), '')::numeric, 0) then
      raise exception 'En "%", tramo desde %: el %% del jefe no puede ser menor que el del ejecutivo.', v_cat, t->>'desde';
    end if;
    insert into public.com_desc_tramos (categoria, desde, hasta, pct_ejecutivo, pct_jefe, updated_at, updated_by)
    values (v_cat, (t->>'desde')::numeric, nullif(trim(coalesce(t->>'hasta', '')), '')::numeric,
            coalesce(nullif(trim(coalesce(t->>'pct_ejecutivo', '')), '')::numeric, 0),
            coalesce(nullif(trim(coalesce(t->>'pct_jefe', '')), '')::numeric, 0),
            now(), a->>'nombre');
  end loop;

  insert into public.com_desc_tablas_log (usuario, objeto, antes, despues)
  values (a->>'nombre', 'categoria:' || v_cat, v_antes,
          (select jsonb_build_object('categoria', to_jsonb(c),
             'tramos', (select coalesce(jsonb_agg(to_jsonb(t2) order by t2.desde), '[]'::jsonb)
                        from public.com_desc_tramos t2 where t2.categoria = c.categoria))
           from public.com_desc_categorias c where c.categoria = v_cat));
  return jsonb_build_object('ok', true, 'categoria', v_cat);
end $fn$;

create or replace function public.com_desc_guardar_parametros(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a       jsonb := public.fn_com_desc_actor();
  v_antes jsonb := (select to_jsonb(x) from public.com_desc_parametros x where id = 1);
begin
  if coalesce(a->>'perfil', '') <> 'gerente' then raise exception 'Solo el gerente comercial edita los topes.'; end if;
  if coalesce(nullif(trim(coalesce(p->>'tope_comp_jefe', '')), '')::numeric, (v_antes->>'tope_comp_jefe')::numeric)
       > coalesce(nullif(trim(coalesce(p->>'tope_comp_gerente', '')), '')::numeric, (v_antes->>'tope_comp_gerente')::numeric) then
    raise exception 'El tope del jefe por competencia no puede ser mayor que el del gerente.';
  end if;
  if coalesce(nullif(trim(coalesce(p->>'tope_comp_gerente', '')), '')::numeric, 0) >= 100
     or coalesce(nullif(trim(coalesce(p->>'tope_comp_jefe', '')), '')::numeric, 1) <= 0 then
    raise exception 'Los topes por competencia deben estar entre 0 y 100%%.';
  end if;
  if coalesce(nullif(trim(coalesce(p->>'vigencia_horas', '')), '')::numeric, 24) not between 1 and 168 then
    raise exception 'La vigencia de la aprobación debe estar entre 1 y 168 horas.';
  end if;
  if coalesce(nullif(trim(coalesce(p->>'sla_jefe_min', '')), '')::numeric, 30) not between 1 and 1440
     or coalesce(nullif(trim(coalesce(p->>'sla_gerente_min', '')), '')::numeric, 60) not between 1 and 1440 then
    raise exception 'Los plazos de respuesta deben estar entre 1 y 1.440 minutos.';
  end if;
  if coalesce(nullif(trim(coalesce(p->>'dias_cot_competencia', '')), '')::numeric, 15) not between 1 and 90 then
    raise exception 'La antigüedad máxima de la cotización de la competencia debe estar entre 1 y 90 días.';
  end if;
  if jsonb_typeof(p->'notificar_gerente_ids') = 'array' and jsonb_array_length(p->'notificar_gerente_ids') = 0 then
    raise exception 'Deja al menos un gerente que reciba los avisos: sin eso, las solicitudes a gerencia no avisan a nadie.';
  end if;
  update public.com_desc_parametros set
    tope_comp_jefe       = coalesce(nullif(trim(coalesce(p->>'tope_comp_jefe', '')), '')::numeric, tope_comp_jefe),
    tope_comp_gerente    = coalesce(nullif(trim(coalesce(p->>'tope_comp_gerente', '')), '')::numeric, tope_comp_gerente),
    vigencia_horas       = coalesce(nullif(trim(coalesce(p->>'vigencia_horas', '')), '')::int, vigencia_horas),
    sla_jefe_min         = coalesce(nullif(trim(coalesce(p->>'sla_jefe_min', '')), '')::int, sla_jefe_min),
    sla_gerente_min      = coalesce(nullif(trim(coalesce(p->>'sla_gerente_min', '')), '')::int, sla_gerente_min),
    dias_cot_competencia = coalesce(nullif(trim(coalesce(p->>'dias_cot_competencia', '')), '')::int, dias_cot_competencia),
    empresas_competencia = case when jsonb_typeof(p->'empresas_competencia') = 'array'
                                then array(select jsonb_array_elements_text(p->'empresas_competencia')) else empresas_competencia end,
    notificar_gerente_ids = case when jsonb_typeof(p->'notificar_gerente_ids') = 'array'
                                then array(select jsonb_array_elements_text(p->'notificar_gerente_ids')) else notificar_gerente_ids end,
    coordinador_como     = coalesce(nullif(trim(coalesce(p->>'coordinador_como', '')), ''), coordinador_como),
    avisos_email         = coalesce((p->>'avisos_email')::boolean, avisos_email),
    updated_at = now(), updated_by = a->>'nombre'
  where id = 1;
  insert into public.com_desc_tablas_log (usuario, objeto, antes, despues)
  values (a->>'nombre', 'parametros', v_antes, (select to_jsonb(x) from public.com_desc_parametros x where id = 1));
  return (select to_jsonb(x) from public.com_desc_parametros x where id = 1);
end $fn$;

-- ─── 10. Vencimiento a las 24 horas (pg_cron cada 10 min) ──────────────────
create or replace function public.fn_com_desc_vencer()
returns int language plpgsql security definer set search_path = public as $fn$
declare
  v_n int := 0;
  r   record;
begin
  for r in select id from public.com_desc_solicitudes
           where estado = 'aprobada' and vence_at < now() for update skip locked loop
    update public.com_desc_solicitudes set estado = 'vencida', updated_at = now() where id = r.id;
    insert into public.com_desc_eventos (solicitud_id, evento, estado_desde, estado_hasta, actor_nombre, actor_perfil, detalle)
    values (r.id, 'vencida', 'aprobada', 'vencida', 'Sistema', 'sistema',
            'Se cumplió el plazo de vigencia sin boleta ni factura registrada: ciérrala como vendida o perdida.');
    v_n := v_n + 1;
  end loop;
  return v_n;
end $fn$;

-- ─── 11. Avisos por correo ─────────────────────────────────────────────────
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
    v_det  := concat_ws(E'\n',
      '· Cotización #' || coalesce(new.cot_numero::text, '—') || coalesce(' · ' || new.cliente_nombre, ''),
      '· ' || new.categoria || ': ' || public.fn_com_desc_num(new.cantidad) || ' ' || coalesce(new.unidad, '')
           || ' · lista ' || public.fn_com_desc_clp(new.precio_lista),
      '· Pide ' || public.fn_com_desc_pct(new.pct_pedido) || ' (' || public.fn_com_desc_clp(new.precio_lista * new.pct_pedido / 100) || ')',
      '· Motivo: ' || case new.motivo when 'competencia'
          then 'precio de la competencia · ' || coalesce(new.comp_empresa, '—') || ' está ' || public.fn_com_desc_pct(new.pct_competencia) || ' más barata'
          else 'tabla de jefatura' end,
      case when new.comentario is not null then '· Comentario: ' || new.comentario end);

    -- Jefes de la sucursal con acceso a Comercial (respaldo: jefes con la sucursal como extra; luego gerencia)
    v_jefes := (select coalesce(jsonb_agg(distinct jsonb_build_object('correo', lower(u.correo), 'nombre', u.nombre)), '[]'::jsonb)
      from public.com_vendedores v join public.usuarios u on u.id = v.usuario_id
      where coalesce(v.activo, true) and v.sucursal_id = new.sucursal_id
        and (v.rol in ('jefe', 'gerencia') or (v.rol = 'coordinador' and prm->>'coordinador_como' = 'jefe'))
        and coalesce(u.activo, true) and u.correo like '%@%'
        and exists (select 1 from public.usuario_acceso ua where ua.usuario_id = u.id and ua.app_codigo = 'comercial' and coalesce(ua.activo, true)));
    if jsonb_array_length(v_jefes) = 0 then
      v_jefes := (select coalesce(jsonb_agg(distinct jsonb_build_object('correo', lower(u.correo), 'nombre', u.nombre)), '[]'::jsonb)
        from public.com_vendedores v join public.usuarios u on u.id = v.usuario_id
        where coalesce(v.activo, true) and new.sucursal_id = any(coalesce(v.sucursales_extra, '{}'::text[]))
          and v.rol in ('jefe', 'gerencia') and coalesce(u.activo, true) and u.correo like '%@%');
    end if;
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
drop trigger if exists trg_com_desc_avisos on public.com_desc_solicitudes;
create trigger trg_com_desc_avisos after insert or update of estado on public.com_desc_solicitudes
  for each row execute function public.fn_com_desc_avisos();

-- ─── 12. Seguridad: RLS de lectura y escritura solo por funciones ──────────
alter table public.com_desc_categorias  enable row level security;
alter table public.com_desc_tramos      enable row level security;
alter table public.com_desc_parametros  enable row level security;
alter table public.com_desc_solicitudes enable row level security;
alter table public.com_desc_eventos     enable row level security;
alter table public.com_desc_tablas_log  enable row level security;

drop policy if exists com_desc_cat_sel on public.com_desc_categorias;
create policy com_desc_cat_sel on public.com_desc_categorias for select to authenticated using (true);
drop policy if exists com_desc_tramos_sel on public.com_desc_tramos;
create policy com_desc_tramos_sel on public.com_desc_tramos for select to authenticated using (true);
drop policy if exists com_desc_prm_sel on public.com_desc_parametros;
create policy com_desc_prm_sel on public.com_desc_parametros for select to authenticated using (true);
drop policy if exists com_desc_sol_sel on public.com_desc_solicitudes;
create policy com_desc_sol_sel on public.com_desc_solicitudes for select to authenticated using (
  (select public.fn_com_desc_ve_todo())
  or solicitante_id = (select public.fn_com_desc_uid())
  or sucursal_id = any (coalesce((select public.fn_com_desc_sucs_visibles()), '{}'::text[]))
);
drop policy if exists com_desc_ev_sel on public.com_desc_eventos;
create policy com_desc_ev_sel on public.com_desc_eventos for select to authenticated using (
  exists (select 1 from public.com_desc_solicitudes s where s.id = solicitud_id)
);
drop policy if exists com_desc_tlog_sel on public.com_desc_tablas_log;
create policy com_desc_tlog_sel on public.com_desc_tablas_log for select to authenticated using ((select public.fn_com_desc_ve_todo()));

revoke insert, update, delete, truncate on public.com_desc_categorias, public.com_desc_tramos, public.com_desc_parametros,
  public.com_desc_solicitudes, public.com_desc_eventos, public.com_desc_tablas_log from anon, authenticated;
revoke all on public.com_desc_categorias, public.com_desc_tramos, public.com_desc_parametros,
  public.com_desc_solicitudes, public.com_desc_eventos, public.com_desc_tablas_log from anon;

revoke execute on function public.fn_com_desc_actor(), public.fn_com_desc_ve_todo(), public.fn_com_desc_uid(),
  public.fn_com_desc_sucs_visibles(), public.com_desc_crear(jsonb), public.com_desc_decidir(uuid, text, numeric, text),
  public.com_desc_cerrar(uuid, text, text, text, text), public.com_desc_anular(uuid, text), public.com_desc_verificar(bigint),
  public.com_desc_guardar_categoria(jsonb), public.com_desc_guardar_parametros(jsonb), public.fn_com_desc_vencer()
  from public, anon;
grant execute on function public.fn_com_desc_actor(), public.fn_com_desc_ve_todo(), public.fn_com_desc_uid(),
  public.fn_com_desc_sucs_visibles(), public.com_desc_crear(jsonb), public.com_desc_decidir(uuid, text, numeric, text),
  public.com_desc_cerrar(uuid, text, text, text, text), public.com_desc_anular(uuid, text), public.com_desc_verificar(bigint),
  public.com_desc_guardar_categoria(jsonb), public.com_desc_guardar_parametros(jsonb)
  to authenticated;
-- El vencimiento lo corre solo la tarea programada (Supabase da EXECUTE a authenticated por defecto)
revoke execute on function public.fn_com_desc_vencer() from authenticated;
-- Funciones de disparo: solo las usa la base, no se llaman desde la API
revoke execute on function public.fn_com_desc_avisos(), public.fn_com_desc_tramos_check() from public, anon, authenticated;

-- Archivos de la cotización de la competencia (privado, 10 MB, PDF o imagen)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('com-descuentos', 'com-descuentos', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do nothing;
drop policy if exists com_desc_obj_ins on storage.objects;
create policy com_desc_obj_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'com-descuentos' and (select public.fn_com_desc_uid()) is not null);
drop policy if exists com_desc_obj_sel on storage.objects;
create policy com_desc_obj_sel on storage.objects for select to authenticated using (
  bucket_id = 'com-descuentos' and (
    owner_id = (auth.uid())::text
    or exists (select 1 from public.com_desc_solicitudes s where s.comp_archivo_path = objects.name)));

-- Si la solicitud no llegó a crearse, quien subió el archivo puede borrarlo (uno ya usado, no)
drop policy if exists com_desc_obj_del on storage.objects;
create policy com_desc_obj_del on storage.objects for delete to authenticated using (
  bucket_id = 'com-descuentos' and owner_id = (auth.uid())::text
  and not exists (select 1 from public.com_desc_solicitudes s where s.comp_archivo_path = objects.name));

-- Tiempo real para la bandeja de aprobación
do $do$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'com_desc_solicitudes') then
    execute 'alter publication supabase_realtime add table public.com_desc_solicitudes';
  end if;
end $do$;

-- Vencimiento cada 10 minutos
select cron.schedule('com-desc-vencer', '*/10 * * * *', $c$select public.fn_com_desc_vencer()$c$);

-- ─── 13. Datos iniciales: tablas de la especificación (03-dic-2026) ────────
insert into public.com_desc_categorias (categoria, unidad, factor_bsale, tipo_bsale, nota, orden) values
  ('Puertas Interior 1era',             'unidades',         1,    'PUERTA INTERIOR 1RA',      null, 1),
  ('Puertas Interior 1era · Sinfonía',  'unidades',         1,    'PUERTA INTERIOR 1RA',      'Línea Sinfonía', 2),
  ('Puertas Exterior 1era',             'unidades',         1,    'PUERTA EXTERIOR 1ERA',     null, 3),
  ('Marcos de puertas',                 'unidades',         1,    'MARCOS DE PUERTAS',        null, 4),
  ('Cerraduras',                        'unidades',         1,    'CERRADURAS',               null, 5),
  ('Mamparas',                          'unidades',         1,    'MAMPARAS',                 null, 6),
  ('Pisos Flotantes',                   'cajas',            1,    'PISOS',                    'Solo productos desde $7.500/m²', 7),
  ('Pisos SPC',                         'cajas',            1,    'PISOS',                    null, 8),
  ('Pisos Flotantes Hidrófugos',        'cajas',            1,    'PISOS',                    null, 9),
  ('Porcelanato',                       'cajas',            1,    'PORCELANATO',              null, 10),
  ('Siding metálico',                   'cajas de 8 unid.', 8,    'SIDING',                   'Bsale vende por unidad: 8 unidades = 1 caja', 11),
  ('Wall Panel',                        'cajas',            null, 'WALL PANEL',               'Pendiente: confirmar cuántas unidades trae una caja (Bsale vende por unidad)', 12),
  ('Planchas UV',                       'unidades',         1,    'REVESTIMIENTOS',           'Panel UV', 13),
  ('Cielo',                             'unidades',         1,    'CIELO',                    null, 14),
  ('Panel acústico',                    'unidades',         1,    'PANEL ACUSTICO',           null, 15),
  ('Separador de ambiente',             'unidades',         1,    'SEPARADOR DE AMBIENTE',    null, 16),
  ('Piedra flex',                       'unidades',         1,    'PIEDRA FLEX',              null, 17),
  ('Deck',                              'unidades',         1,    'DECK',                     null, 18),
  ('Deck tabla',                        'unidades',         1,    'DECK',                     null, 19),
  ('Cortavista',                        'unidades',         1,    'CORTAVISTA',               null, 20),
  ('Molduras',                          'unidades',         1,    'MOLDURAS',                 null, 21),
  ('Molduras y terminaciones',          'unidades',         1,    'MOLDURAS Y TERMINACIONES', null, 22)
on conflict (categoria) do nothing;

insert into public.com_desc_tramos (categoria, desde, hasta, pct_ejecutivo, pct_jefe)
select v.categoria, v.desde, v.hasta, v.pe, v.pj
from (values
  ('Puertas Interior 1era', 10, 20, 1, 2), ('Puertas Interior 1era', 21, 30, 1, 3), ('Puertas Interior 1era', 31, null, 2, 4),
  ('Puertas Interior 1era · Sinfonía', 10, 20, 0, 0), ('Puertas Interior 1era · Sinfonía', 21, null, 1, 2),
  ('Puertas Exterior 1era', 5, 10, 1, 3), ('Puertas Exterior 1era', 11, 20, 2, 4), ('Puertas Exterior 1era', 21, null, 3, 5),
  ('Marcos de puertas', 10, 19, 1, 2), ('Marcos de puertas', 20, 29, 1, 3), ('Marcos de puertas', 30, null, 2, 4),
  ('Cerraduras', 10, 19, 1, 3), ('Cerraduras', 20, 29, 2, 4), ('Cerraduras', 30, null, 3, 5),
  ('Mamparas', 3, 5, 1, 3), ('Mamparas', 6, null, 2, 5),
  ('Pisos Flotantes', 15, 19, 1, 2), ('Pisos Flotantes', 20, 29, 1, 3), ('Pisos Flotantes', 30, 49, 2, 4), ('Pisos Flotantes', 50, null, 3, 5),
  ('Pisos SPC', 15, 19, 2, 4), ('Pisos SPC', 20, 29, 3, 5), ('Pisos SPC', 30, 49, 4, 6), ('Pisos SPC', 50, null, 5, 7),
  ('Pisos Flotantes Hidrófugos', 15, 19, 2, 4), ('Pisos Flotantes Hidrófugos', 20, 29, 3, 5), ('Pisos Flotantes Hidrófugos', 30, 49, 4, 6), ('Pisos Flotantes Hidrófugos', 50, null, 5, 7),
  ('Porcelanato', 15, 29, 1, 3), ('Porcelanato', 30, 49, 2, 4), ('Porcelanato', 50, null, 3, 5),
  ('Siding metálico', 10, 14, 3, 5), ('Siding metálico', 15, 24, 4, 6), ('Siding metálico', 25, null, 5, 7),
  ('Wall Panel', 5, 9, 1, 3), ('Wall Panel', 10, 14, 2, 4), ('Wall Panel', 15, null, 3, 5),
  ('Planchas UV', 10, 20, 2, 4), ('Planchas UV', 21, null, 3, 5),
  ('Cielo', 50, 99, 2, 4), ('Cielo', 100, 199, 3, 6), ('Cielo', 200, null, 5, 8),
  ('Panel acústico', 20, 39, 2, 4), ('Panel acústico', 40, 74, 3, 5), ('Panel acústico', 75, null, 4, 6),
  ('Separador de ambiente', 20, 39, 2, 4), ('Separador de ambiente', 40, 69, 3, 6), ('Separador de ambiente', 70, null, 5, 8),
  ('Piedra flex', 20, 39, 1, 3), ('Piedra flex', 40, 79, 2, 4), ('Piedra flex', 80, null, 3, 6),
  ('Deck', 50, 99, 2, 4), ('Deck', 100, 199, 3, 5), ('Deck', 200, null, 4, 6),
  ('Deck tabla', 50, 99, 1, 3), ('Deck tabla', 100, 199, 2, 4), ('Deck tabla', 200, null, 3, 5),
  ('Cortavista', 30, 49, 1, 3), ('Cortavista', 50, 99, 2, 4), ('Cortavista', 100, null, 3, 5),
  ('Molduras', 50, 99, 1, 3), ('Molduras', 100, 199, 2, 4), ('Molduras', 200, null, 3, 5),
  ('Molduras y terminaciones', 30, 59, 2, 4), ('Molduras y terminaciones', 60, 119, 3, 5), ('Molduras y terminaciones', 120, null, 4, 6)
) as v(categoria, desde, hasta, pe, pj)
where not exists (select 1 from public.com_desc_tramos t where t.categoria = v.categoria and t.desde = v.desde);
