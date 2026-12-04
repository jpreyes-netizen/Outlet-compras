-- ═══════════════════════════════════════════════════════════════════════════
-- LOGÍSTICA · INVENTARIOS · ANULACIÓN CON JUSTIFICACIÓN · v1 (04-dic-2026)
-- Pedido de Christian Reyes (Dir. Operaciones), correo 03-12-2026.
-- Aprobado por JP el 04-12-2026.
--
-- Regla
--  · Un inventario no se borra: se anula. Queda en estado ANULADO con motivo
--    obligatorio (mínimo 15 caracteres), quién y cuándo, y una entrada en
--    historial_estados. Sale de indicadores, ajustes pendientes, bitácora y
--    análisis, pero se sigue pudiendo consultar. Un administrador lo puede
--    restaurar al estado que tenía.
--  · Solo los administradores de Logística (usuario_acceso logistica_admin)
--    anulan o restauran, y solo con fn_inv_anular / fn_inv_restaurar
--    (SECURITY DEFINER). Un trigger impide entrar o salir de ANULADO por otra
--    vía, así que la regla no se salta desde la consola del navegador.
--  · No se anula un inventario con ajuste o consumo BSALE registrado, salvo
--    que lo reemplace otra carga del importador de históricos: sus respaldos
--    pasan al inventario nuevo.
--  · Una carga histórica anulada no impide volver a cargar el mismo folio.
--
-- Escrito sin "SELECT ... INTO" dentro de funciones: el SQL Editor de
-- Supabase lo confunde con la creación de una tabla.
-- Rollback: 2026-12-04_logistica_inv_anulacion_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. Columnas de la anulación ───────────────────────────────────────────
alter table public.log_inv_cabeceras
  add column if not exists anulado_at             timestamptz,
  add column if not exists anulado_por            text,
  add column if not exists anulado_nombre         text,
  add column if not exists motivo_anulacion       text,
  add column if not exists estado_antes_anulacion text,
  add column if not exists reemplazado_por        text;

comment on column public.log_inv_cabeceras.motivo_anulacion is
  'Justificación de la anulación (obligatoria, mínimo 15 caracteres). Solo con estado ANULADO.';
comment on column public.log_inv_cabeceras.estado_antes_anulacion is
  'Estado al que vuelve el inventario si un administrador lo restaura.';
comment on column public.log_inv_cabeceras.reemplazado_por is
  'Inventario que reemplazó a esta carga histórica (importador de históricos).';

alter table public.log_inv_cabeceras
  add constraint ck_inv_anulado_con_motivo check (
    estado::text <> 'ANULADO'
    or (anulado_at is not null and length(btrim(coalesce(motivo_anulacion, ''))) >= 15)
  );

-- ─── 2. Guardia: a ANULADO y desde ANULADO solo por las funciones ──────────
create or replace function public.fn_inv_guardia_anulacion()
returns trigger language plpgsql set search_path = public as $fn$
begin
  if (old.estado::text = 'ANULADO') is distinct from (new.estado::text = 'ANULADO')
     and coalesce(current_setting('app.inv_anulacion', true), '') <> 'on' then
    raise exception 'Un inventario solo se anula o se restaura con la opción Anular / Restaurar (administradores de Logística).';
  end if;
  return new;
end
$fn$;

create or replace trigger tg_inv_guardia_anulacion
  before update of estado on public.log_inv_cabeceras
  for each row execute function public.fn_inv_guardia_anulacion();

-- ─── 3. ¿El usuario conectado es administrador de Logística? ───────────────
create or replace function public.fn_log_es_admin()
returns boolean language sql stable security definer set search_path = public as $fn$
  select exists (
    select 1
    from usuarios u
    join usuario_acceso ua on ua.usuario_id = u.id and ua.app_codigo = 'logistica' and ua.activo
    where u.auth_uid = auth.uid()
      and coalesce(u.activo, true)
      and ua.rol_id = 'logistica_admin')
$fn$;

-- ─── 4. Anular ─────────────────────────────────────────────────────────────
create or replace function public.fn_inv_anular(p_id text, p_motivo text, p_reemplazado_por text default null)
returns public.log_inv_cabeceras language plpgsql security definer set search_path = public as $fn$
declare
  v_mot    text := btrim(coalesce(p_motivo, ''));
  v_ahora  timestamptz := now();
  v_usr_id text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm text := (select nombre from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_inv    public.log_inv_cabeceras;
begin
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  if not public.fn_log_es_admin() then
    raise exception 'Solo un administrador de Logística puede anular inventarios.';
  end if;

  perform 1 from public.log_inv_cabeceras where id = p_id for update;
  v_inv := (select c from public.log_inv_cabeceras c where c.id = p_id);
  if v_inv.id is null then
    raise exception 'No se encontró el inventario %.', p_id;
  end if;
  if v_inv.estado::text = 'ANULADO' then
    raise exception 'El inventario % ya está anulado.', p_id;
  end if;
  if length(v_mot) < 15 then
    raise exception 'Escribe el motivo de la anulación (al menos 15 caracteres).';
  end if;
  if p_reemplazado_por is null and (
       v_inv.ajuste_doc_url is not null or v_inv.consumo_doc_url is not null
       or nullif(btrim(coalesce(v_inv.ajuste_folio_bsale, '')), '') is not null
       or v_inv.consumo_bsale_id is not null) then
    raise exception 'Este inventario tiene ajuste o consumo BSALE registrado, así que no se anula. Si quedó mal cargado, reemplázalo con IMPORTAR HISTÓRICO: sus respaldos pasan al inventario nuevo.';
  end if;
  if p_reemplazado_por is not null and not coalesce(v_inv.es_historico, false) then
    raise exception 'Solo una carga histórica se puede reemplazar por otra.';
  end if;

  perform set_config('app.inv_anulacion', 'on', true);
  update public.log_inv_cabeceras c set
    estado_antes_anulacion = c.estado,
    estado                 = 'ANULADO',
    anulado_at             = v_ahora,
    anulado_por            = v_usr_id,
    anulado_nombre         = v_usr_nm,
    motivo_anulacion       = v_mot,
    reemplazado_por        = p_reemplazado_por,
    historial_estados      = coalesce(c.historial_estados, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'estado', 'ANULADO', 'tipo', 'ANULACION', 'estado_anterior', c.estado,
      'motivo', v_mot, 'reemplazado_por', p_reemplazado_por,
      'usuario', v_usr_nm, 'usuario_id', v_usr_id,
      'fecha', to_char(v_ahora at time zone 'America/Santiago', 'YYYY-MM-DD'),
      'hora', to_char(v_ahora at time zone 'America/Santiago', 'HH24:MI'),
      'timestamp', to_char(v_ahora at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
  where c.id = p_id;
  perform set_config('app.inv_anulacion', '', true);

  -- Los PIN de contadores de un inventario anulado dejan de servir
  update public.log_inv_accesos_temporales set activo = false where inventario_id = p_id and activo;

  insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre,
                                      detalle, antes, despues, origen)
  values (v_usr_id, v_usr_nm, 'anular', 'log_inv_cabeceras', p_id, v_inv.folio_original,
          jsonb_build_object('motivo', v_mot, 'reemplazado_por', p_reemplazado_por,
                             'sucursal', v_inv.sucursal_codigo, 'fecha_inventario', v_inv.fecha_planificada),
          jsonb_build_object('estado', v_inv.estado), jsonb_build_object('estado', 'ANULADO'),
          'rpc:fn_inv_anular');

  return (select c from public.log_inv_cabeceras c where c.id = p_id);
end
$fn$;

-- ─── 5. Restaurar ──────────────────────────────────────────────────────────
create or replace function public.fn_inv_restaurar(p_id text, p_motivo text)
returns public.log_inv_cabeceras language plpgsql security definer set search_path = public as $fn$
declare
  v_mot    text := btrim(coalesce(p_motivo, ''));
  v_ahora  timestamptz := now();
  v_usr_id text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm text := (select nombre from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_inv    public.log_inv_cabeceras;
  v_dest   text;
  v_choque text;
begin
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  if not public.fn_log_es_admin() then
    raise exception 'Solo un administrador de Logística puede restaurar inventarios.';
  end if;

  perform 1 from public.log_inv_cabeceras where id = p_id for update;
  v_inv := (select c from public.log_inv_cabeceras c where c.id = p_id);
  if v_inv.id is null then
    raise exception 'No se encontró el inventario %.', p_id;
  end if;
  if v_inv.estado::text <> 'ANULADO' then
    raise exception 'El inventario % no está anulado.', p_id;
  end if;
  if length(v_mot) < 15 then
    raise exception 'Escribe el motivo de la restauración (al menos 15 caracteres).';
  end if;
  if v_inv.reemplazado_por is not null and exists (
       select 1 from public.log_inv_cabeceras r
       where r.id = v_inv.reemplazado_por and r.estado::text <> 'ANULADO') then
    raise exception 'Este inventario fue reemplazado por %, que sigue vigente. Para restaurarlo, anula primero ese.',
      v_inv.reemplazado_por;
  end if;
  v_choque := (select string_agg(o.id, ', ') from public.log_inv_cabeceras o
               where coalesce(v_inv.es_historico, false) and o.es_historico and o.id <> p_id
                 and o.estado::text <> 'ANULADO'
                 and o.sucursal_codigo = v_inv.sucursal_codigo
                 and o.folio_original = v_inv.folio_original
                 and o.fecha_planificada = v_inv.fecha_planificada);
  if v_choque is not null then
    raise exception 'Ya hay otra carga vigente de esta sucursal con el mismo folio y fecha (%). Anúlala antes de restaurar esta.',
      v_choque;
  end if;

  v_dest := coalesce(nullif(v_inv.estado_antes_anulacion, ''), 'CERRADO');
  perform set_config('app.inv_anulacion', 'on', true);
  update public.log_inv_cabeceras c set
    estado                 = v_dest,
    anulado_at             = null,
    anulado_por            = null,
    anulado_nombre         = null,
    motivo_anulacion       = null,
    estado_antes_anulacion = null,
    reemplazado_por        = null,
    historial_estados      = coalesce(c.historial_estados, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'estado', v_dest, 'tipo', 'RESTAURACION', 'motivo', v_mot,
      'anulacion', jsonb_build_object('motivo', c.motivo_anulacion, 'por', c.anulado_nombre, 'at', c.anulado_at),
      'usuario', v_usr_nm, 'usuario_id', v_usr_id,
      'fecha', to_char(v_ahora at time zone 'America/Santiago', 'YYYY-MM-DD'),
      'hora', to_char(v_ahora at time zone 'America/Santiago', 'HH24:MI'),
      'timestamp', to_char(v_ahora at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
  where c.id = p_id;
  perform set_config('app.inv_anulacion', '', true);

  insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre,
                                      detalle, antes, despues, origen)
  values (v_usr_id, v_usr_nm, 'restaurar', 'log_inv_cabeceras', p_id, v_inv.folio_original,
          jsonb_build_object('motivo', v_mot, 'motivo_anulacion', v_inv.motivo_anulacion,
                             'anulado_por', v_inv.anulado_nombre, 'anulado_at', v_inv.anulado_at),
          jsonb_build_object('estado', 'ANULADO'), jsonb_build_object('estado', v_dest),
          'rpc:fn_inv_restaurar');

  return (select c from public.log_inv_cabeceras c where c.id = p_id);
end
$fn$;

revoke all on function public.fn_log_es_admin()             from public, anon;
revoke all on function public.fn_inv_anular(text, text, text) from public, anon;
revoke all on function public.fn_inv_restaurar(text, text)  from public, anon;
grant execute on function public.fn_log_es_admin()              to authenticated;
grant execute on function public.fn_inv_anular(text, text, text) to authenticated;
grant execute on function public.fn_inv_restaurar(text, text)   to authenticated;

-- ─── 6. Una carga histórica anulada no bloquea recargar el mismo folio ─────
drop index if exists public.uq_inv_hist_suc_folio_fecha;
create unique index uq_inv_hist_suc_folio_fecha
  on public.log_inv_cabeceras (sucursal_codigo, folio_original, fecha_planificada)
  where es_historico and estado::text <> 'ANULADO';

-- ─── 7. Vistas que tomaban todo lo no cerrado o todo lo no de prueba ───────
-- Se modifica la definición vigente (pg_get_viewdef) con un reemplazo exacto,
-- para no reescribir a mano vistas largas. Conservan security_invoker.
do $$
declare
  d text;
  p_old text;
  p_new text;
begin
  -- 7a. Evidencia de la bitácora: conteos del día
  d     := pg_get_viewdef('public.v_log_bit_evidencia'::regclass, true);
  p_old := 'WHERE NOT COALESCE(c.es_prueba, false) AND d.fecha IS NOT NULL';
  p_new := 'WHERE NOT COALESCE(c.es_prueba, false) AND c.estado::text <> ''ANULADO''::text AND d.fecha IS NOT NULL';
  if position(p_old in d) = 0 then raise exception 'v_log_bit_evidencia: no se encontró el filtro esperado'; end if;
  execute 'create or replace view public.v_log_bit_evidencia with (security_invoker = on) as ' || replace(d, p_old, p_new);

  -- 7b. Riesgo de inventario de la bitácora: conteos próximos no cerrados
  d     := pg_get_viewdef('public.v_log_bit_riesgo_inventario'::regclass, true);
  p_old := 'WHERE c.estado::text <> ''CERRADO''::text AND NOT c.es_prueba';
  p_new := 'WHERE (c.estado::text <> ALL (ARRAY[''CERRADO''::text, ''ANULADO''::text])) AND NOT c.es_prueba';
  if position(p_old in d) = 0 then raise exception 'v_log_bit_riesgo_inventario: no se encontró el filtro esperado'; end if;
  execute 'create or replace view public.v_log_bit_riesgo_inventario with (security_invoker = on) as ' || replace(d, p_old, p_new);

  -- 7c. Movimientos del día: el conteo anulado no es movimiento ni pendiente
  d     := pg_get_viewdef('public.v_log_movimientos_dia'::regclass, true);
  p_old := 'FROM log_inv_cabeceras c
  WHERE NOT c.es_prueba;';
  p_new := 'FROM log_inv_cabeceras c
  WHERE NOT c.es_prueba AND c.estado::text <> ''ANULADO''::text;';
  if position(p_old in d) = 0 then raise exception 'v_log_movimientos_dia: no se encontró el filtro esperado'; end if;
  execute 'create or replace view public.v_log_movimientos_dia with (security_invoker = on) as ' || replace(d, p_old, p_new);

  -- 7d. Detección de duplicados del importador: no compara contra anulados
  d     := pg_get_functiondef('public.fn_inv_duplicado_por_contenido(jsonb)'::regprocedure);
  p_old := 'WHERE f.huella = (SELECT en.huella FROM entrada en)';
  p_new := 'WHERE f.huella = (SELECT en.huella FROM entrada en) AND c.estado::text <> ''ANULADO''';
  if position(p_old in d) = 0 then raise exception 'fn_inv_duplicado_por_contenido: no se encontró el filtro esperado'; end if;
  execute replace(d, p_old, p_new);
end
$$;
