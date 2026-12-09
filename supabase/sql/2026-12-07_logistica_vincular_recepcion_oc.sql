-- ═══════════════════════════════════════════════════════════════════════════
-- LOGÍSTICA · ASOCIAR UNA RECEPCIÓN YA REGISTRADA A UNA OC · v1 (07-dic-2026)
-- Pedido de JP (07-12-2026): a veces la mercadería llega sin OC; la OC se crea
-- después y hay que asociarle el arribo que ya está registrado en Logística,
-- sin volver a recepcionar ni a ingresar stock.
--
-- Regla
--  · Solo recepciones de proveedor (nacional / internacional) que aún no
--    tienen OC y que no fueron rechazadas.
--  · Solo OC aprobadas y vigentes: no en aprobación (Borrador, Pend. Dir.
--    Negocios, Proyectar costeo, Pend. Dir. Finanzas), sin re-aprobación
--    pendiente y no Cerrada / Anulada / Rechazada / Dividida / Fusionada.
--    Igual que en SAP: no se recibe contra una OC que no está liberada; si no,
--    la OC pasaría a "Recibida" sin la firma de Dirección.
--  · El vínculo es por línea: cada línea recibida se asocia a una línea de la
--    OC o queda "fuera de OC". Si la línea de la OC tiene SKU manual
--    (MANUAL-…, SIN COD) o vacío, se puede corregir al SKU real recibido; queda
--    en la bitácora de la OC y en la auditoría. No cambia cantidad ni costo,
--    así que no exige re-aprobación (regla de JP: cantidad o costo).
--  · Si el mismo documento ya está registrado como guía en la OC, no se
--    asocia: duplicaría las unidades. Si la recepción es una factura y esa
--    factura ya está en la OC como documento de cobro, entra como guía y se
--    enlaza a esa factura (no se duplica lo facturado).
--  · Todo en una transacción: recepción en Compras + detalle + firma en la
--    bitácora de la OC + estado de la OC (misma matemática de Compras) +
--    informe vs OC + trazabilidad en Logística + auditoría. Stock y BSALE no
--    se tocan: la mercadería ya ingresó cuando se registró la recepción.
--  · Asocian: Administrador, Jefe de Bodega, Coordinador CD y Jefe de Sucursal
--    de Logística (los mismos que hoy recepcionan contra una OC).
--
-- Escrito sin "SELECT ... INTO" dentro de funciones: el SQL Editor de
-- Supabase lo confunde con la creación de una tabla.
-- Rollback: 2026-12-07_logistica_vincular_recepcion_oc_rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. Trazabilidad del vínculo posterior ─────────────────────────────────
alter table public.log_recepciones
  add column if not exists oc_vinculada_at   timestamptz,
  add column if not exists oc_vinculada_por  text,
  add column if not exists oc_vinculo_motivo text;

comment on column public.log_recepciones.oc_vinculada_at is
  'Cuándo se asoció la OC a esta recepción después de registrarla. Null: la OC venía desde la recepción o no hay OC.';
comment on column public.log_recepciones.oc_vinculada_por is
  'Quién asoció la OC después de registrar la recepción.';
comment on column public.log_recepciones.oc_vinculo_motivo is
  'Motivo escrito al asociar la OC después de registrar la recepción.';

-- ─── 2. Asociar una recepción de Logística a una OC ────────────────────────
-- p_lineas: [{"log_item_id": "<uuid línea recibida>",
--             "oc_item_id":  "<id línea de la OC>" | null (fuera de OC),
--             "homologar":   true | false}]
create or replace function public.fn_log_vincular_recepcion_oc(
  p_log_id uuid, p_oc_id text, p_lineas jsonb, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_mot     text := btrim(coalesce(p_motivo, ''));
  v_ahora   timestamptz := now();
  v_hoy     date := (now() at time zone 'America/Santiago')::date;
  v_usr_id  text := (select id from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_nm  text := (select nombre from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_usr_fd  text := (select firma_digital from usuarios where auth_uid = auth.uid() order by activo desc nulls last limit 1);
  v_rol_log text;
  v_log     public.log_recepciones;
  v_oc      public.ordenes_compra;
  v_oi      public.oc_items;
  v_adj     public.log_recepcion_adjuntos;
  v_ln      record;
  v_doc     text;
  v_docnum  text;
  v_tipo    text;
  v_conf    text;
  v_fac_id  text;
  v_rec_id  text := 'idv' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
  v_homol   text[] := '{}';
  v_lineas  jsonb;
  v_fuera   jsonb;
  v_informe jsonb;
  v_resumen text;
  v_n_map   int;
  v_n_tot   int;
  v_n_compl int;
  v_n_falt  int;
  v_n_exc   int;
  v_uds     numeric;
  v_uds_f   numeric;
  v_uds_e   numeric;
  v_ped     numeric;
  v_recib   numeric;
  v_pct     numeric;
  v_fase    int;
  v_est0    text;
  v_est1    text;
begin
  -- ── Usuario y permiso ────────────────────────────────────────────────────
  if auth.uid() is null or v_usr_id is null then
    raise exception 'No se pudo identificar al usuario. Vuelve a iniciar sesión.';
  end if;
  v_rol_log := (select replace(ua.rol_id, 'logistica_', '') from usuario_acceso ua
                where ua.usuario_id = v_usr_id and ua.app_codigo = 'logistica' and ua.activo
                order by ua.rol_id limit 1);
  if coalesce(v_rol_log, '') not in ('admin', 'jefe_bodega', 'coordinador', 'jefe_sucursal') then
    raise exception 'Asociar una recepción a una OC requiere ser Administrador, Jefe de Bodega, Coordinador CD o Jefe de Sucursal en Logística.';
  end if;
  if length(v_mot) < 10 then
    raise exception 'Escribe el motivo del vínculo (al menos 10 caracteres).';
  end if;
  -- audit_log (fn_audit_trigger) registra quién cambió la OC y sus ítems
  perform set_config('app.current_user_id', v_usr_id, true);
  perform set_config('app.current_user_nombre', coalesce(v_usr_nm, ''), true);

  -- ── Recepción de Logística (bloqueada: dos personas no la asocian a la vez) ─
  perform 1 from public.log_recepciones where id = p_log_id for update;
  v_log := (select l from public.log_recepciones l where l.id = p_log_id);
  if v_log.id is null then
    raise exception 'No se encontró la recepción.';
  end if;
  if v_log.tipo_recepcion not in ('proveedor_nacional', 'proveedor_internacional') then
    raise exception 'Solo las recepciones de proveedor se asocian a una OC.';
  end if;
  if v_log.estado = 'rechazado' then
    raise exception 'La recepción está rechazada: no ingresó mercadería que asociar a una OC.';
  end if;
  v_conf := (select r.oc_id from public.recepciones r
             where r.log_recepcion_id = p_log_id or r.id = v_log.compras_recepcion_id
             order by r.created_at limit 1);
  if v_conf is not null or v_log.compras_recepcion_id is not null then
    raise exception 'Esta recepción ya está asociada a la OC %.', coalesce(v_conf, v_log.orden_compra, '(sin folio)');
  end if;

  -- ── OC (bloqueada: el estado se recalcula con todo lo recibido) ──────────
  perform 1 from public.ordenes_compra where id = p_oc_id for update;
  v_oc := (select o from public.ordenes_compra o where o.id = p_oc_id);
  if v_oc.id is null or v_oc.deleted_at is not null then
    raise exception 'No se encontró la OC %.', p_oc_id;
  end if;
  if v_oc.estado in ('Cerrada', 'Anulada', 'Rechazada', 'Dividida', 'Fusionada') then
    raise exception 'La OC % está % y no admite recepciones.', p_oc_id, v_oc.estado;
  end if;
  if v_oc.estado in ('Borrador', 'Pend. Dir. Negocios', 'Proyectar costeo', 'Pend. Dir. Finanzas') then
    raise exception 'La OC % está en aprobación (%). Se puede asociar cuando Dirección la apruebe.', p_oc_id, v_oc.estado;
  end if;
  if coalesce(v_oc.reaprobacion_pendiente, false) then
    raise exception 'La OC % tiene una re-aprobación pendiente. Se puede asociar cuando Dirección la libere.', p_oc_id;
  end if;

  -- ── Líneas ────────────────────────────────────────────────────────────────
  if p_lineas is null or jsonb_typeof(p_lineas) <> 'array' or jsonb_array_length(p_lineas) = 0 then
    raise exception 'No llegaron líneas para asociar.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lineas) e
             where not exists (select 1 from public.log_recepcion_items i
                               where i.id::text = e->>'log_item_id' and i.recepcion_id = p_log_id)) then
    raise exception 'Hay líneas que no pertenecen a esta recepción. Recarga la pantalla e inténtalo de nuevo.';
  end if;
  if (select count(*) from jsonb_array_elements(p_lineas)) <>
     (select count(distinct e->>'log_item_id') from jsonb_array_elements(p_lineas) e) then
    raise exception 'Una línea de la recepción viene repetida.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lineas) e
             where nullif(e->>'oc_item_id', '') is not null
               and not exists (select 1 from public.oc_items oi
                               where oi.id = e->>'oc_item_id' and oi.oc_id = p_oc_id)) then
    raise exception 'Hay líneas asociadas a productos que no son de la OC %.', p_oc_id;
  end if;
  v_n_map := (select count(*) from jsonb_array_elements(p_lineas) e
              join public.log_recepcion_items i on i.id::text = e->>'log_item_id'
              where nullif(e->>'oc_item_id', '') is not null and coalesce(i.cantidad, 0) > 0);
  if v_n_map = 0 then
    raise exception 'Ninguna línea con cantidad quedó asociada a un producto de la OC.';
  end if;
  v_n_tot := (select count(*) from public.log_recepcion_items i where i.recepcion_id = p_log_id);

  -- ── Mismo documento ya registrado en la OC ───────────────────────────────
  v_doc    := coalesce(nullif(btrim(v_log.numero_documento), ''), 'S/N');
  v_docnum := regexp_replace(v_doc, '\D', '', 'g');
  v_tipo   := case when coalesce(v_log.tipo_documento, '') ilike '%fact%' then 'guia_factura' else 'guia' end;
  if v_docnum <> '' then
    v_conf := (select format('%s #%s del %s%s',
                 case r.tipo when 'guia_factura' then 'guía-factura' else 'guía' end, r.numero_doc,
                 to_char(r.fecha, 'DD-MM-YYYY'),
                 case when l.id is null then ''
                      when l.creado_por = 'espejo_compras' then ' (registrada desde Compras)'
                      else format(' (recepción de Logística del %s, %s)', to_char(l.fecha_recepcion, 'DD-MM-YYYY'),
                                  coalesce(l.creado_por, '—')) end)
               from public.recepciones r
               left join public.log_recepciones l on l.id = r.log_recepcion_id
               where r.oc_id = p_oc_id and r.tipo in ('guia', 'guia_factura')
                 and regexp_replace(coalesce(r.numero_doc, ''), '\D', '', 'g') = v_docnum
               order by r.created_at limit 1);
    if v_conf is not null then
      raise exception 'La OC % ya tiene registrada la % con el mismo número de documento. Asociar esta recepción duplicaría las unidades: revisa si es un duplicado.', p_oc_id, v_conf;
    end if;
    if v_tipo = 'guia_factura' then
      v_fac_id := (select r.id from public.recepciones r
                   where r.oc_id = p_oc_id and r.tipo = 'factura'
                     and regexp_replace(coalesce(r.numero_doc, ''), '\D', '', 'g') = v_docnum
                   order by r.created_at limit 1);
      if v_fac_id is not null then v_tipo := 'guia'; end if;
    end if;
  end if;

  -- ── SKU manual o vacío en la OC → SKU real recibido ──────────────────────
  for v_ln in
    select i.id as log_item_id, btrim(coalesce(i.sku, '')) as sku_rec, i.producto as prod_rec,
           nullif(e->>'oc_item_id', '') as oc_item_id,
           coalesce((e->>'homologar')::boolean, false) as homologar
    from jsonb_array_elements(p_lineas) e
    join public.log_recepcion_items i on i.id::text = e->>'log_item_id'
    where nullif(e->>'oc_item_id', '') is not null
    order by i.created_at, i.id
  loop
    v_oi := (select o from public.oc_items o where o.id = v_ln.oc_item_id);
    if v_oi.sku is null and (not v_ln.homologar or v_ln.sku_rec = '' or upper(v_ln.sku_rec) ~ '^(NUEVO|INSUMO|MANUAL)-') then
      raise exception 'La línea «%» de la OC no tiene SKU: para asociarla hay que corregirla con el SKU real recibido.',
        coalesce(v_oi.producto, v_oi.id);
    end if;
    continue when not v_ln.homologar;
    continue when not (v_oi.sku is null or upper(v_oi.sku) like 'MANUAL-%' or upper(v_oi.sku) = 'SIN COD');
    continue when v_ln.sku_rec = '' or upper(v_ln.sku_rec) ~ '^(NUEVO|INSUMO|MANUAL)-';
    continue when upper(coalesce(v_oi.sku, '')) = upper(v_ln.sku_rec);
    if exists (select 1 from public.oc_items o2
               where o2.oc_id = p_oc_id and o2.id <> v_oi.id
                 and upper(btrim(coalesce(o2.sku, ''))) = upper(v_ln.sku_rec)) then
      raise exception 'El SKU % ya está en otra línea de la OC %: asocia «%» a esa línea en vez de corregir el SKU.',
        v_ln.sku_rec, p_oc_id, coalesce(v_ln.prod_rec, v_ln.sku_rec);
    end if;
    -- lo ya recibido contra el SKU manual sigue cuadrando con la línea corregida
    update public.recepciones_items ri set
      sku      = v_ln.sku_rec,
      producto = coalesce(nullif(btrim(v_ln.prod_rec), ''), ri.producto)
    where ri.recepcion_id in (select r.id from public.recepciones r where r.oc_id = p_oc_id)
      and (ri.oc_item_id = v_oi.id
           or (v_oi.sku is not null and upper(btrim(coalesce(ri.sku, ''))) = upper(v_oi.sku)));
    update public.oc_items set
      sku      = v_ln.sku_rec,
      producto = coalesce(nullif(btrim(v_ln.prod_rec), ''), producto)
    where id = v_oi.id;
    v_homol := v_homol || format('%s «%s» → %s «%s»', coalesce(v_oi.sku, 'sin SKU'), coalesce(v_oi.producto, ''),
                                 v_ln.sku_rec, coalesce(v_ln.prod_rec, ''));
  end loop;

  -- ── Informe vs OC (foto antes de sumar esta recepción) ───────────────────
  v_lineas := (
    with m as (
      select nullif(e->>'oc_item_id', '') as oc_item_id, coalesce(i.cantidad, 0) as cant
      from public.log_recepcion_items i
      join jsonb_array_elements(p_lineas) e on e->>'log_item_id' = i.id::text
      where i.recepcion_id = p_log_id
    ), prev as (
      select upper(btrim(coalesce(ri.sku, ''))) as k, sum(ri.cantidad) as q
      from public.recepciones r
      join public.recepciones_items ri on ri.recepcion_id = r.id
      where r.oc_id = p_oc_id and r.tipo in ('guia', 'guia_factura')
      group by 1
    ), lin as (
      select coalesce(oi.sku, '') as sku, coalesce(oi.producto, oi.sku, '') as producto,
             coalesce(oi.cantidad_pedida, 0)::numeric as pedido,
             coalesce((select p.q from prev p where p.k = upper(btrim(coalesce(oi.sku, '')))), 0) as previo,
             coalesce((select sum(m.cant) from m where m.oc_item_id = oi.id), 0) as ahora
      from public.oc_items oi
      where oi.oc_id = p_oc_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'sku', lin.sku, 'producto', lin.producto,
             'pedido', trim_scale(lin.pedido), 'recibido_previo', trim_scale(lin.previo),
             'recibido_ahora', trim_scale(lin.ahora), 'saldo', trim_scale(lin.pedido - lin.previo - lin.ahora),
             'estado', case when lin.pedido - lin.previo - lin.ahora < 0 then 'exceso'
                            when lin.pedido - lin.previo - lin.ahora = 0 then 'completo'
                            else 'faltante' end)
           order by lin.producto), '[]'::jsonb)
    from lin);
  v_fuera := (select coalesce(jsonb_agg(jsonb_build_object(
                'sku', i.sku, 'producto', coalesce(i.producto, i.sku), 'cantidad', trim_scale(coalesce(i.cantidad, 0)))
              order by i.created_at), '[]'::jsonb)
              from public.log_recepcion_items i
              where i.recepcion_id = p_log_id
                and not exists (select 1 from jsonb_array_elements(p_lineas) e
                                where e->>'log_item_id' = i.id::text and nullif(e->>'oc_item_id', '') is not null));
  v_n_compl := (select count(*) from jsonb_array_elements(v_lineas) x where x->>'estado' = 'completo');
  v_n_falt  := (select count(*) from jsonb_array_elements(v_lineas) x where (x->>'saldo')::numeric > 0);
  v_n_exc   := (select count(*) from jsonb_array_elements(v_lineas) x where (x->>'saldo')::numeric < 0);
  v_uds_f   := (select coalesce(sum((x->>'saldo')::numeric), 0) from jsonb_array_elements(v_lineas) x where (x->>'saldo')::numeric > 0);
  v_uds_e   := (select coalesce(sum(-(x->>'saldo')::numeric), 0) from jsonb_array_elements(v_lineas) x where (x->>'saldo')::numeric < 0);
  v_resumen := concat_ws(' · ',
    format('%s/%s líneas completas', v_n_compl, jsonb_array_length(v_lineas)),
    case when v_n_falt > 0 then format('faltan %s uds (%s SKU)', trim_scale(v_uds_f), v_n_falt) end,
    case when v_n_exc > 0 then format('exceso %s uds (%s SKU)', trim_scale(v_uds_e), v_n_exc) end,
    case when jsonb_array_length(v_fuera) > 0 then format('%s SKU fuera de OC', jsonb_array_length(v_fuera)) end);
  v_informe := jsonb_build_object(
    'oc_id', p_oc_id, 'generado_at', v_ahora, 'origen', 'vinculo_posterior',
    'vinculado_por', v_usr_nm, 'motivo', v_mot,
    'lineas', v_lineas, 'fuera_oc', v_fuera,
    'resumen', jsonb_build_object(
      'total_lineas', jsonb_array_length(v_lineas), 'completas', v_n_compl,
      'faltantes', v_n_falt, 'excesos', v_n_exc,
      'uds_faltantes', trim_scale(v_uds_f), 'uds_exceso', trim_scale(v_uds_e),
      'texto', v_resumen));

  -- ── Recepción en Compras + detalle ───────────────────────────────────────
  v_adj := (select a from public.log_recepcion_adjuntos a
            where a.recepcion_id = p_log_id and a.slot = 'doc_proveedor'
            order by a.created_at limit 1);
  v_uds := (select coalesce(sum(i.cantidad), 0) from jsonb_array_elements(p_lineas) e
            join public.log_recepcion_items i on i.id::text = e->>'log_item_id'
            where nullif(e->>'oc_item_id', '') is not null and coalesce(i.cantidad, 0) > 0);

  insert into public.recepciones (id, oc_id, tipo, numero_doc, fecha, monto, moneda,
                                  archivo_url, archivo_nombre, notas, registrado_por, log_recepcion_id)
  values (v_rec_id, p_oc_id, v_tipo, v_doc, v_log.fecha_recepcion, null, null,
          coalesce(v_adj.url, v_adj.link_externo), v_adj.nombre,
          '[Logística · OC asociada después de recibir] ' || v_mot
            || case when jsonb_array_length(v_fuera) > 0
                    then ' · Fuera de OC, no espejado: '
                         || (select string_agg(format('%s×%s', x->>'sku', x->>'cantidad'), ', ') from jsonb_array_elements(v_fuera) x)
                    else '' end,
          v_usr_id, p_log_id);

  insert into public.recepciones_items (id, recepcion_id, oc_item_id, sku, producto, cantidad)
  select 'idv' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20), v_rec_id, oi.id, oi.sku,
         coalesce(oi.producto, i.producto, oi.sku), i.cantidad
  from jsonb_array_elements(p_lineas) e
  join public.log_recepcion_items i on i.id::text = e->>'log_item_id'
  join public.oc_items oi on oi.id = nullif(e->>'oc_item_id', '')
  where coalesce(i.cantidad, 0) > 0;

  if v_fac_id is not null then
    insert into public.recepciones_link (id, guia_id, factura_id)
    values ('idv' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20), v_rec_id, v_fac_id);
  end if;

  -- ── Bitácora de la OC ─────────────────────────────────────────────────────
  insert into public.firmas (id, oc_id, usuario_id, nombre_usuario, rol_usuario, accion, firma_digital, fecha, hora)
  values ('idv' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20), p_oc_id, v_usr_id, v_usr_nm,
          'Logística · ' || v_rol_log,
          format('🔗 %s #%s recibida el %s en %s, asociada a la OC después de recibir: %s uds · %s de %s línea(s)',
                 case v_tipo when 'guia_factura' then 'Guía+Factura' else 'Guía' end, v_doc,
                 to_char(v_log.fecha_recepcion, 'DD-MM-YYYY'),
                 coalesce(nullif(btrim(v_log.sucursal_nombre), ''), v_log.sucursal_codigo, 'CD Maipú'),
                 trim_scale(v_uds), v_n_map, v_n_tot)
            || case when v_fac_id is not null then ' · enlazada a la factura ya registrada en la OC' else '' end
            || case when cardinality(v_homol) > 0 then ' · SKU corregido en la OC: ' || array_to_string(v_homol, '; ') else '' end
            || case when jsonb_array_length(v_fuera) > 0
                    then format(' · %s SKU fuera de OC (quedan solo en Logística)', jsonb_array_length(v_fuera)) else '' end
            || ' — ' || v_resumen || ' · Motivo: ' || v_mot,
          v_usr_fd, v_hoy, (v_ahora at time zone 'America/Santiago')::time);

  -- ── Estado de la OC (misma matemática de Compras) ────────────────────────
  v_ped   := (select coalesce(sum(cantidad_pedida), 0) from public.oc_items where oc_id = p_oc_id);
  v_recib := (select coalesce(sum(ri.cantidad), 0) from public.recepciones r
              join public.recepciones_items ri on ri.recepcion_id = r.id
              where r.oc_id = p_oc_id and r.tipo in ('guia', 'guia_factura'));
  v_pct   := case when v_ped > 0 then v_recib / v_ped * 100 else 0 end;
  v_fase  := case when v_oc.tipo_oc = 'Importación' then 11 else 6 end;
  v_est0  := v_oc.estado;
  if v_pct >= 100 then
    update public.ordenes_compra set
      estado               = 'Recibida OK',
      fase_actual          = v_fase,
      fecha_real_recepcion = (select max(r.fecha) from public.recepciones r
                              where r.oc_id = p_oc_id and r.tipo in ('guia', 'guia_factura')),
      recepcion_cuadrada   = true,
      recepcion_forzada    = false
    where id = p_oc_id;
  elsif v_pct > 0 then
    update public.ordenes_compra set
      estado               = 'Recibida parcial',
      fase_actual          = v_fase,
      fecha_real_recepcion = coalesce(fecha_real_recepcion,
                               (select min(r.fecha) from public.recepciones r
                                where r.oc_id = p_oc_id and r.tipo in ('guia', 'guia_factura'))),
      recepcion_cuadrada   = false
    where id = p_oc_id;
  end if;
  v_est1 := (select estado from public.ordenes_compra where id = p_oc_id);

  -- ── Recepción de Logística: vínculo en ambos sentidos + trazabilidad ─────
  update public.log_recepciones set
    orden_compra         = p_oc_id,
    compras_recepcion_id = v_rec_id,
    oc_vinculada_at      = v_ahora,
    oc_vinculada_por     = v_usr_nm,
    oc_vinculo_motivo    = v_mot,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''),
      format('[OC %s asociada después de recibir · %s · %s%s]', p_oc_id, v_usr_nm,
             to_char(v_ahora at time zone 'America/Santiago', 'DD-MM-YYYY HH24:MI'),
             case when nullif(btrim(coalesce(v_log.orden_compra, '')), '') is not null
                       and btrim(v_log.orden_compra) <> p_oc_id
                  then ' · folio anotado al recibir: ' || btrim(v_log.orden_compra) else '' end))
  where id = p_log_id;

  insert into public.log_recepcion_informes (recepcion_id, informe) values (p_log_id, v_informe)
  on conflict (recepcion_id) do update set informe = excluded.informe;

  insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre,
                                      detalle, antes, despues, origen)
  values (v_usr_id, v_usr_nm, 'vincular_oc', 'log_recepciones', p_log_id::text,
          format('%s #%s · %s', coalesce(v_log.tipo_documento, 'Documento'), v_doc, coalesce(v_log.proveedor, '')),
          jsonb_build_object('oc_id', p_oc_id, 'recepcion_compras_id', v_rec_id, 'tipo', v_tipo, 'motivo', v_mot,
                             'lineas', p_lineas, 'sku_corregidos', to_jsonb(v_homol),
                             'factura_enlazada', v_fac_id, 'resumen', v_resumen),
          jsonb_build_object('orden_compra', v_log.orden_compra, 'estado_oc', v_est0),
          jsonb_build_object('orden_compra', p_oc_id, 'estado_oc', v_est1),
          'rpc:fn_log_vincular_recepcion_oc');

  return jsonb_build_object(
    'ok', true, 'oc_id', p_oc_id, 'recepcion_compras_id', v_rec_id, 'tipo', v_tipo,
    'estado_anterior', v_est0, 'estado', v_est1, 'pct', round(v_pct), 'uds', trim_scale(v_uds),
    'lineas', v_n_map, 'lineas_total', v_n_tot, 'fuera_oc', jsonb_array_length(v_fuera),
    'sku_corregidos', cardinality(v_homol), 'factura_enlazada', v_fac_id is not null,
    'resumen', v_resumen);
end
$fn$;

revoke all on function public.fn_log_vincular_recepcion_oc(uuid, text, jsonb, text) from public, anon;
grant execute on function public.fn_log_vincular_recepcion_oc(uuid, text, jsonb, text) to authenticated;

-- ─── 3. Vínculo de vuelta Logística → Compras (dato que faltaba) ──────────
-- registrarRecepcionEnCompras dejaba recepciones.log_recepcion_id pero no
-- log_recepciones.compras_recepcion_id: 147 recepciones sí vinculadas se veían
-- "sin vínculo" en la lista de Recepciones y en Conciliación OC. Relación
-- 1 a 1 verificada el 09-12-2026, antes de aplicarlo (ninguna doble ni huérfana).
-- Desde esta versión la app deja ambos sentidos.
update public.log_recepciones l set compras_recepcion_id = r.id
from public.recepciones r
where r.log_recepcion_id = l.id and l.compras_recepcion_id is null;

-- ─── 4. Verificación (pega el resultado) ───────────────────────────────────
-- Esperado: funcion_ok = true · anon_puede = false · columnas = 3 ·
-- vinculos_sin_vuelta = 0 · recepciones_prov_sin_oc ≈ 182 (antes de usar la opción).
select
  exists (select 1 from pg_proc where proname = 'fn_log_vincular_recepcion_oc') as funcion_ok,
  has_function_privilege('anon', 'public.fn_log_vincular_recepcion_oc(uuid, text, jsonb, text)', 'execute') as anon_puede,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'log_recepciones'
      and column_name in ('oc_vinculada_at', 'oc_vinculada_por', 'oc_vinculo_motivo')) as columnas,
  (select count(*) from public.log_recepciones l join public.recepciones r on r.log_recepcion_id = l.id
    where l.compras_recepcion_id is null) as vinculos_sin_vuelta,
  (select count(*) from public.log_recepciones l
    where l.tipo_recepcion in ('proveedor_nacional', 'proveedor_internacional')
      and l.compras_recepcion_id is null and l.estado <> 'rechazado') as recepciones_prov_sin_oc;
