-- ════════════════════════════════════════════════════════════════════════════
-- Logística · Anulación de recepciones con justificación (09-12-2026)
--
-- Pedido de JP: las recepciones duplicadas no se borran, se anulan, igual que
-- los inventarios (2026-12-04_logistica_inv_anulacion.sql). Queda estado
-- 'anulada' con motivo (mín. 15), quién y cuándo, el estado que tenía y, si es
-- una copia, la recepción que queda vigente (duplicado_de).
--   · Solo administradores de Logística (fn_log_es_admin).
--   · No se anula una recepción conectada a Compras (compras_recepcion_id o una
--     recepción de Compras que la apunta).
--   · Un trigger impide entrar o salir de 'anulada' por otra vía y conectar a
--     Compras una recepción anulada (incluye fn_log_vincular_recepcion_oc).
--   · No toca stock, BSALE ni Compras.
-- Las vistas que cuentan recepciones excluyen las anuladas (v_log_bit_evidencia
-- ya lo hacía; las que filtran estado = 'completado' no cambian).
-- Rollback: 2026-12-09_logistica_rec_anulacion_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Columnas y regla ───────────────────────────────────────────────────
alter table public.log_recepciones
  add column if not exists anulado_at             timestamptz,
  add column if not exists anulado_por            text,
  add column if not exists anulado_nombre         text,
  add column if not exists motivo_anulacion       text,
  add column if not exists estado_antes_anulacion text,
  add column if not exists duplicado_de           uuid references public.log_recepciones(id);

alter table public.log_recepciones drop constraint if exists ck_logrec_anulada_con_motivo;
alter table public.log_recepciones add constraint ck_logrec_anulada_con_motivo check (
  coalesce(estado, '') <> 'anulada'
  or (anulado_at is not null and length(btrim(coalesce(motivo_anulacion, ''))) >= 15));

create index if not exists idx_logrec_duplicado_de on public.log_recepciones (duplicado_de) where duplicado_de is not null;

-- ─── 2. Guardia ────────────────────────────────────────────────────────────
create or replace function public.tg_logrec_guardia_anulacion()
returns trigger language plpgsql set search_path = public as $fn$
begin
  if coalesce(current_setting('app.log_rec_anulacion', true), '') <> 'on' then
    if tg_op = 'INSERT' and coalesce(new.estado, '') = 'anulada' then
      raise exception 'Una recepción no se crea anulada.';
    end if;
    if tg_op = 'UPDATE' and (coalesce(old.estado, '') = 'anulada') <> (coalesce(new.estado, '') = 'anulada') then
      raise exception 'Una recepción solo se anula o se restaura con las funciones de anulación (administrador de Logística).';
    end if;
  end if;
  if coalesce(new.estado, '') = 'anulada' and new.compras_recepcion_id is not null then
    raise exception 'Una recepción anulada no se puede conectar a Compras.';
  end if;
  return new;
end
$fn$;

drop trigger if exists tg_logrec_guardia_anulacion on public.log_recepciones;
create trigger tg_logrec_guardia_anulacion
  before insert or update on public.log_recepciones
  for each row execute function public.tg_logrec_guardia_anulacion();

-- ─── 3. Anular ─────────────────────────────────────────────────────────────
create or replace function public.fn_log_rec_anular(p_id uuid, p_motivo text, p_duplicado_de uuid default null)
returns public.log_recepciones
language plpgsql security definer set search_path = public as $fn$
declare
  v_mot    text := btrim(coalesce(p_motivo, ''));
  v_ahora  timestamptz := now();
  v_usr_id text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm text := (select nombre from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_rec    public.log_recepciones;
  v_oc     text;
begin
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  if not public.fn_log_es_admin() then
    raise exception 'Solo un administrador de Logística puede anular recepciones.';
  end if;

  perform 1 from public.log_recepciones where id = p_id for update;
  v_rec := (select l from public.log_recepciones l where l.id = p_id);
  if v_rec.id is null then
    raise exception 'No se encontró la recepción.';
  end if;
  if coalesce(v_rec.estado, '') = 'anulada' then
    raise exception 'La recepción ya está anulada.';
  end if;
  if length(v_mot) < 15 then
    raise exception 'Escribe el motivo de la anulación (al menos 15 caracteres).';
  end if;
  v_oc := (select r.oc_id from public.recepciones r
           where r.log_recepcion_id = p_id or r.id = v_rec.compras_recepcion_id
           order by r.created_at limit 1);
  if v_rec.compras_recepcion_id is not null or v_oc is not null then
    raise exception 'La recepción está conectada a Compras (OC %): no se anula. Si es un duplicado, anula la copia que no está conectada.',
      coalesce(v_oc, '—');
  end if;
  if p_duplicado_de is not null then
    if p_duplicado_de = p_id then
      raise exception 'Una recepción no puede ser copia de sí misma.';
    end if;
    if not exists (select 1 from public.log_recepciones where id = p_duplicado_de and coalesce(estado, '') <> 'anulada') then
      raise exception 'La recepción que queda vigente no existe o también está anulada.';
    end if;
  end if;

  perform set_config('app.log_rec_anulacion', 'on', true);
  update public.log_recepciones l set
    estado_antes_anulacion = l.estado,
    estado                 = 'anulada',
    anulado_at             = v_ahora,
    anulado_por            = v_usr_id,
    anulado_nombre         = v_usr_nm,
    motivo_anulacion       = v_mot,
    duplicado_de           = p_duplicado_de
  where l.id = p_id;
  perform set_config('app.log_rec_anulacion', '', true);

  insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre,
                                      detalle, antes, despues, origen)
  values (v_usr_id, v_usr_nm, 'anular', 'log_recepciones', p_id::text,
          format('%s #%s · %s', coalesce(v_rec.tipo_documento, 'Documento'), coalesce(v_rec.numero_documento, 'S/N'),
                 coalesce(v_rec.proveedor, '')),
          jsonb_build_object('motivo', v_mot, 'duplicado_de', p_duplicado_de, 'cantidad_total', v_rec.cantidad_total,
                             'fecha_recepcion', v_rec.fecha_recepcion, 'sucursal', v_rec.sucursal_codigo),
          jsonb_build_object('estado', v_rec.estado), jsonb_build_object('estado', 'anulada'),
          'rpc:fn_log_rec_anular');

  select * into v_rec from public.log_recepciones where id = p_id;
  return v_rec;
end
$fn$;

-- ─── 4. Restaurar ──────────────────────────────────────────────────────────
create or replace function public.fn_log_rec_restaurar(p_id uuid, p_motivo text)
returns public.log_recepciones
language plpgsql security definer set search_path = public as $fn$
declare
  v_mot    text := btrim(coalesce(p_motivo, ''));
  v_ahora  timestamptz := now();
  v_usr_id text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm text := (select nombre from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_rec    public.log_recepciones;
  v_est    text;
begin
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  if not public.fn_log_es_admin() then
    raise exception 'Solo un administrador de Logística puede restaurar recepciones.';
  end if;

  perform 1 from public.log_recepciones where id = p_id for update;
  v_rec := (select l from public.log_recepciones l where l.id = p_id);
  if v_rec.id is null then
    raise exception 'No se encontró la recepción.';
  end if;
  if coalesce(v_rec.estado, '') <> 'anulada' then
    raise exception 'La recepción no está anulada.';
  end if;
  if length(v_mot) < 15 then
    raise exception 'Escribe el motivo de la restauración (al menos 15 caracteres).';
  end if;
  v_est := coalesce(nullif(btrim(coalesce(v_rec.estado_antes_anulacion, '')), ''), 'completado');

  perform set_config('app.log_rec_anulacion', 'on', true);
  update public.log_recepciones l set
    estado                 = v_est,
    estado_antes_anulacion = null,
    anulado_at             = null,
    anulado_por            = null,
    anulado_nombre         = null,
    motivo_anulacion       = null,
    duplicado_de           = null,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(l.notas, '')), ''),
      format('[Restaurada · %s · %s · %s · estuvo anulada desde el %s por %s: %s]', v_usr_nm,
             to_char(v_ahora at time zone 'America/Santiago', 'DD-MM-YYYY HH24:MI'), v_mot,
             to_char(v_rec.anulado_at at time zone 'America/Santiago', 'DD-MM-YYYY'),
             coalesce(v_rec.anulado_nombre, '—'), coalesce(v_rec.motivo_anulacion, '—')))
  where l.id = p_id;
  perform set_config('app.log_rec_anulacion', '', true);

  insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre,
                                      detalle, antes, despues, origen)
  values (v_usr_id, v_usr_nm, 'restaurar', 'log_recepciones', p_id::text,
          format('%s #%s · %s', coalesce(v_rec.tipo_documento, 'Documento'), coalesce(v_rec.numero_documento, 'S/N'),
                 coalesce(v_rec.proveedor, '')),
          jsonb_build_object('motivo', v_mot),
          jsonb_build_object('estado', 'anulada', 'motivo_anulacion', v_rec.motivo_anulacion,
                             'anulado_nombre', v_rec.anulado_nombre, 'anulado_at', v_rec.anulado_at,
                             'duplicado_de', v_rec.duplicado_de),
          jsonb_build_object('estado', v_est),
          'rpc:fn_log_rec_restaurar');

  select * into v_rec from public.log_recepciones where id = p_id;
  return v_rec;
end
$fn$;

revoke all on function public.fn_log_rec_anular(uuid, text, uuid) from public, anon;
revoke all on function public.fn_log_rec_restaurar(uuid, text) from public, anon;
grant execute on function public.fn_log_rec_anular(uuid, text, uuid) to authenticated;
grant execute on function public.fn_log_rec_restaurar(uuid, text) to authenticated;

-- ─── 5. Vistas que cuentan recepciones: sin anuladas ──────────────────────
do $do$
declare
  v_def text;
  v_old text;
begin
  -- Movimientos del día (bitácora): la entrada de una recepción anulada no cuenta
  v_def := pg_get_viewdef('public.v_log_movimientos_dia'::regclass, true);
  v_old := E'   FROM log_recepciones r\nUNION ALL';
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'v_log_movimientos_dia cambió: revisar el filtro de anuladas a mano';
  end if;
  v_def := replace(v_def, v_old,
    E'   FROM log_recepciones r\n  WHERE lower(COALESCE(r.estado, ''''::text)) <> ''anulada''::text\nUNION ALL');
  execute 'create or replace view public.v_log_movimientos_dia with (security_invoker = on) as ' || rtrim(v_def, E'; \n');

  -- Sugerencias de vínculo OC ↔ factura: recepciones de Logística de la OC sin anuladas
  v_def := pg_get_viewdef('public.v_oc_vinculo_sugerencias'::regclass, true);
  v_old := 'WHERE lr.orden_compra = o.id) AS recepciones_logistica';
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'v_oc_vinculo_sugerencias cambió: revisar el filtro de anuladas a mano';
  end if;
  v_def := replace(v_def, v_old,
    'WHERE lr.orden_compra = o.id AND COALESCE(lr.estado, ''''::text) <> ''anulada''::text) AS recepciones_logistica');
  execute 'create or replace view public.v_oc_vinculo_sugerencias as ' || rtrim(v_def, E'; \n');
end
$do$;

-- ─── 6. Verificación (pega el resultado) ───────────────────────────────────
-- Esperado: columnas = 6 · funciones = 2 · anon_puede = false · trigger = 1 ·
-- vistas_ok = 2 · anuladas = 0 (antes de anular las copias).
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'log_recepciones'
     and column_name in ('anulado_at', 'anulado_por', 'anulado_nombre', 'motivo_anulacion', 'estado_antes_anulacion', 'duplicado_de')) as columnas,
  (select count(*) from pg_proc where proname in ('fn_log_rec_anular', 'fn_log_rec_restaurar')) as funciones,
  has_function_privilege('anon', 'public.fn_log_rec_anular(uuid, text, uuid)', 'execute') as anon_puede,
  (select count(*) from pg_trigger where tgname = 'tg_logrec_guardia_anulacion') as trigger,
  ((select count(*) from pg_views where viewname = 'v_log_movimientos_dia' and definition ilike '%<> ''anulada''%')
   + (select count(*) from pg_views where viewname = 'v_oc_vinculo_sugerencias' and definition ilike '%<> ''anulada''%')) as vistas_ok,
  (select count(*) from public.log_recepciones where estado = 'anulada') as anuladas;
