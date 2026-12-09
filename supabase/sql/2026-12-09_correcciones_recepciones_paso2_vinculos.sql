-- ════════════════════════════════════════════════════════════════════════════
-- Correcciones de recepciones (09-12-2026) · PASO 2 · Vínculos y conexiones
--
--  a) Guía 603574 (BASH, La Granja) → OC-NAC-000076 (confirmado por Francisco
--     Tapia; la OC estaba "recepcionada sin cuadratura" 0/18 desde el 12-11).
--  b) Guía 248 (MDB) → OC-NAC-000060 (Cristian Díaz: OC cuadrada al 100 %).
--  c) Artecola 72788: la recepción de bodega se conecta al registro de Compras de
--     la regularización 125660 (mismo despacho, confirmado). No suma unidades.
--  d) Mad. San Andrés 3742: igual, y se corrige el folio "NAC-000039".
--  e) Artecola 125026: Compras la contaba dos veces. La guía de bodega cuenta las
--     60 uds y el registro de la regularización queda como factura (documento de
--     cobro) enlazado a esa guía. OC-NAC-000052 vuelve a 468 recibidas.
-- Las copias de regularización (d0468a67, fd114749, 43f25559) quedan sin vínculo
-- y se anulan en el paso 4. Respaldo: bkp_correcciones_recepciones_20261209.
-- ════════════════════════════════════════════════════════════════════════════
do $do$
declare
  v_l1 jsonb; v_l2 jsonb; v_r1 jsonb; v_r2 jsonb;
  v_n1 int;  v_n2 int;
  v_mot_conex text := 'Corrección administrativa aprobada por JP el 09-12-2026: mismo despacho que la regularización registrada en Compras (confirmado por Cristian Díaz). Ejecutado por Claude (IA) a pedido de Juan Pablo Reyes.';
begin
  perform set_config('request.jwt.claims', '{"sub":"84b083c5-50af-4bce-b480-add8843df132","role":"authenticated"}', true);
  perform set_config('app.current_user_id', 'USR-005', true);
  perform set_config('app.current_user_nombre', 'Juan Pablo Reyes', true);

  -- a) 603574 → OC-NAC-000076
  select jsonb_agg(jsonb_build_object('log_item_id', i.id, 'oc_item_id', oi.id, 'homologar', false)), count(*)
    into v_l1, v_n1
  from public.log_recepcion_items i
  join public.oc_items oi on oi.oc_id = 'OC-NAC-000076' and upper(btrim(oi.sku)) = upper(btrim(i.sku))
  where i.recepcion_id = '0385ab67-3eee-477e-bcdf-b58619387c5e';
  if v_n1 <> 3 then raise exception '603574: se esperaban 3 líneas y calzan %', v_n1; end if;
  v_r1 := public.fn_log_vincular_recepcion_oc('0385ab67-3eee-477e-bcdf-b58619387c5e', 'OC-NAC-000076', v_l1,
    'Corrección administrativa aprobada por JP el 09-12-2026. La guía 603574 (La Granja, 23-10) corresponde a la OC-NAC-000076: la guía indica la OC N° 76 y Francisco Tapia lo confirmó. La OC estaba marcada recepcionada sin cuadratura (0 de 18) desde el 12-11. Ejecutado por Claude (IA) a pedido de Juan Pablo Reyes.');

  -- b) 248 → OC-NAC-000060
  select jsonb_agg(jsonb_build_object('log_item_id', i.id, 'oc_item_id', oi.id, 'homologar', false)), count(*)
    into v_l2, v_n2
  from public.log_recepcion_items i
  join public.oc_items oi on oi.oc_id = 'OC-NAC-000060' and upper(btrim(oi.sku)) = upper(btrim(i.sku))
  where i.recepcion_id = '1aec5da5-74fa-4e37-b640-afbf8c3d3d8b';
  if v_n2 <> 6 then raise exception '248: se esperaban 6 líneas y calzan %', v_n2; end if;
  v_r2 := public.fn_log_vincular_recepcion_oc('1aec5da5-74fa-4e37-b640-afbf8c3d3d8b', 'OC-NAC-000060', v_l2,
    'Corrección administrativa aprobada por JP el 09-12-2026. Las 75 puertas Tarragona de la guía 248 (19-10) son de la OC-NAC-000060; Cristian Díaz confirma la OC cuadrada al 100 %. Ejecutado por Claude (IA) a pedido de Juan Pablo Reyes.');

  -- c) Artecola 72788 → registro de Compras de la 125660 (idmtac1rutbf1)
  if not exists (select 1 from public.recepciones where id = 'idmtac1rutbf1' and log_recepcion_id = 'd0468a67-f5ac-4b5f-a809-fc452dc9abe3') then
    raise exception '72788: el registro de Compras idmtac1rutbf1 ya no apunta a la copia d0468a67';
  end if;
  -- primero se suelta la copia (índice único uq_logrec_compras en compras_recepcion_id)
  update public.log_recepciones set
    compras_recepcion_id = null,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''), '[Corrección 09-12-2026 · copia de la regularización; la recepción física es la guía 72788 de bodega]')
  where id = 'd0468a67-f5ac-4b5f-a809-fc452dc9abe3';
  update public.log_recepciones set
    compras_recepcion_id = 'idmtac1rutbf1', oc_vinculada_at = now(), oc_vinculada_por = 'Juan Pablo Reyes', oc_vinculo_motivo = v_mot_conex,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''), '[Corrección 09-12-2026 · conectada al registro de Compras de la guía/factura 125660 (mismo despacho, confirmado por Cristian Díaz) · aprobado por JP]')
  where id = 'db49437a-2aac-4322-9afd-cb3c84c3b22b' and compras_recepcion_id is null;
  update public.recepciones set
    log_recepcion_id = 'db49437a-2aac-4322-9afd-cb3c84c3b22b',
    notas = concat_ws(' · ', nullif(btrim(coalesce(notas, '')), ''), '[09-12-2026: la recepción física de bodega es la guía 72788 del 25-08 (mismo despacho)]')
  where id = 'idmtac1rutbf1';

  -- d) Mad. San Andrés 3742 → registro de Compras idmt7nqnkgy95; folio corregido
  if not exists (select 1 from public.recepciones where id = 'idmt7nqnkgy95' and log_recepcion_id = 'fd114749-46b7-4b27-b81b-84e32ead443a') then
    raise exception '3742: el registro de Compras idmt7nqnkgy95 ya no apunta a la copia fd114749';
  end if;
  -- primero se suelta la copia (índice único uq_logrec_compras en compras_recepcion_id)
  update public.log_recepciones set
    compras_recepcion_id = null,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''), '[Corrección 09-12-2026 · copia de la regularización; la recepción física es la guía 3742 registrada por bodega el 27-07]')
  where id = 'fd114749-46b7-4b27-b81b-84e32ead443a';
  update public.log_recepciones set
    orden_compra = 'OC-NAC-000039',
    compras_recepcion_id = 'idmt7nqnkgy95', oc_vinculada_at = now(), oc_vinculada_por = 'Juan Pablo Reyes', oc_vinculo_motivo = v_mot_conex,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''), '[Corrección 09-12-2026 · folio corregido de "NAC-000039" a OC-NAC-000039 y conectada al registro de Compras de la guía 3742 (misma entrega, confirmado por Cristian Díaz) · aprobado por JP]')
  where id = 'af4169f1-f9e4-4d03-8bdd-cc9f0c045441' and compras_recepcion_id is null;
  update public.recepciones set
    log_recepcion_id = 'af4169f1-f9e4-4d03-8bdd-cc9f0c045441',
    notas = concat_ws(' · ', nullif(btrim(coalesce(notas, '')), ''), '[09-12-2026: la recepción física existe, registrada por bodega el 27-07]')
  where id = 'idmt7nqnkgy95';

  -- e) Artecola 125026: la regularización pasa a factura documental, enlazada a la guía de bodega
  if not exists (select 1 from public.recepciones where id = 'idmsi02mukki5' and tipo = 'guia_factura' and oc_id = 'OC-NAC-000052')
     or not exists (select 1 from public.recepciones where id = 'idmshukv3w302' and tipo = 'guia' and oc_id = 'OC-NAC-000052') then
    raise exception '125026: los registros de Compras no están como se esperaba';
  end if;
  update public.recepciones set
    tipo = 'factura',
    log_recepcion_id = null,
    notas = concat_ws(' · ', nullif(btrim(coalesce(notas, '')), ''), '[09-12-2026: queda como documento de cobro; las 60 uds las cuenta la guía de bodega del 03-08 (Compras la contaba dos veces)]')
  where id = 'idmsi02mukki5';
  insert into public.recepciones_link (id, guia_id, factura_id)
  values ('idv' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20), 'idmshukv3w302', 'idmsi02mukki5')
  on conflict (guia_id, factura_id) do nothing;
  update public.log_recepciones set
    compras_recepcion_id = null,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''), '[Corrección 09-12-2026 · copia de la regularización; la recepción física es la guía 125026 registrada por bodega el 03-08]')
  where id = '43f25559-d3d6-4166-9510-5fe140448779';

  insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre, detalle, antes, despues, origen)
  values
    ('USR-005', 'Juan Pablo Reyes', 'conectar_recepcion', 'log_recepciones', 'db49437a-2aac-4322-9afd-cb3c84c3b22b', 'Guía #72788 · ARTECOLA',
     jsonb_build_object('motivo', v_mot_conex, 'recepcion_compras', 'idmtac1rutbf1', 'copia', 'd0468a67-f5ac-4b5f-a809-fc452dc9abe3'),
     jsonb_build_object('compras_recepcion_id', null), jsonb_build_object('compras_recepcion_id', 'idmtac1rutbf1'), 'sql:correcciones_recepciones_20261209'),
    ('USR-005', 'Juan Pablo Reyes', 'conectar_recepcion', 'log_recepciones', 'af4169f1-f9e4-4d03-8bdd-cc9f0c045441', 'Guía #3742 · MAD. SAN ANDRÉS',
     jsonb_build_object('motivo', v_mot_conex, 'recepcion_compras', 'idmt7nqnkgy95', 'copia', 'fd114749-46b7-4b27-b81b-84e32ead443a'),
     jsonb_build_object('orden_compra', 'NAC-000039', 'compras_recepcion_id', null),
     jsonb_build_object('orden_compra', 'OC-NAC-000039', 'compras_recepcion_id', 'idmt7nqnkgy95'), 'sql:correcciones_recepciones_20261209'),
    ('USR-005', 'Juan Pablo Reyes', 'factura_documental', 'recepciones', 'idmsi02mukki5', 'Guía-factura #125026 · ARTECOLA · OC-NAC-000052',
     jsonb_build_object('motivo', 'Compras contaba dos veces las 60 uds (528 de 468): la guía de bodega cuenta las unidades y este registro queda como factura enlazada', 'guia', 'idmshukv3w302'),
     jsonb_build_object('tipo', 'guia_factura', 'log_recepcion_id', '43f25559-d3d6-4166-9510-5fe140448779'),
     jsonb_build_object('tipo', 'factura', 'log_recepcion_id', null), 'sql:correcciones_recepciones_20261209');

  insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
  values ('resultado', 'bash_603574', v_r1), ('resultado', 'mdb_248', v_r2);
end
$do$;

-- Verificación
select o.id, o.estado, o.recepcion_forzada,
  (select sum(cantidad_pedida) from public.oc_items where oc_id = o.id) pedido,
  (select coalesce(sum(ri.cantidad), 0) from public.recepciones r join public.recepciones_items ri on ri.recepcion_id = r.id
    where r.oc_id = o.id and r.tipo in ('guia', 'guia_factura')) recibido
from public.ordenes_compra o
where o.id in ('OC-IMP-000020-B-A', 'OC-NAC-000076', 'OC-NAC-000060', 'OC-NAC-000052', 'OC-NAC-000064', 'OC-NAC-000039')
order by o.id;
