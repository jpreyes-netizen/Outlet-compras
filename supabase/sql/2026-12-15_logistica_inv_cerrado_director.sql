-- ═══════════════════════════════════════════════════════════════════
-- 2026-12-15 · Logística · Inventario cerrado: solo el Director de Operaciones
-- Decisión de JP (15-12-2026), punto 12 del ensayo de Christian Reyes:
-- anular o restaurar un inventario CERRADO lo hace una sola persona.
--   · config_sistema.log_inv_director_id = id del usuario (USR-8336, Christian Reyes)
--   · fn_inv_es_director(): el usuario conectado es admin de Logística y es ese usuario.
--     Sin la clave configurada, vale cualquier admin de Logística (como antes).
--   · fn_inv_anular / fn_inv_restaurar: mismas funciones del 04-12, más esa validación.
--     No cambia: inventarios no cerrados (rol admin) ni el reemplazo de cargas históricas.
-- Rollback: volver a crear fn_inv_anular y fn_inv_restaurar desde
--           2026-12-04_logistica_inv_anulacion.sql y borrar la clave.
-- ═══════════════════════════════════════════════════════════════════

insert into public.config_sistema (clave, valor, descripcion)
values ('log_inv_director_id', 'USR-8336',
        'Usuario (Director de Operaciones) que puede anular, restaurar o corregir un inventario cerrado. Decisión JP 15-12-2026.')
on conflict (clave) do update set valor = excluded.valor, descripcion = excluded.descripcion, updated_at = now();

create or replace function public.fn_inv_es_director()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select public.fn_log_es_admin() and (
    nullif(btrim(coalesce((select valor from config_sistema where clave = 'log_inv_director_id'), '')), '') is null
    or exists (
      select 1 from usuarios u
      where u.auth_uid = auth.uid() and coalesce(u.activo, true)
        and u.id = (select btrim(valor) from config_sistema where clave = 'log_inv_director_id')))
$function$;

grant execute on function public.fn_inv_es_director() to authenticated;

CREATE OR REPLACE FUNCTION public.fn_inv_anular(p_id text, p_motivo text, p_reemplazado_por text DEFAULT NULL::text)
 RETURNS log_inv_cabeceras
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  -- Cerrado: solo el Director de Operaciones (JP, 15-12-2026). El reemplazo de una carga histórica sigue siendo del rol admin.
  if v_inv.estado::text = 'CERRADO' and p_reemplazado_por is null and not public.fn_inv_es_director() then
    raise exception 'Un inventario cerrado solo lo anula el Director de Operaciones.';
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
$function$;

CREATE OR REPLACE FUNCTION public.fn_inv_restaurar(p_id text, p_motivo text)
 RETURNS log_inv_cabeceras
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  -- Volver a Cerrado: solo el Director de Operaciones, salvo deshacer un reemplazo del importador.
  if coalesce(nullif(v_inv.estado_antes_anulacion, ''), 'CERRADO') = 'CERRADO' and v_inv.reemplazado_por is null
     and not public.fn_inv_es_director() then
    raise exception 'Un inventario cerrado solo lo restaura el Director de Operaciones.';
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
$function$;
