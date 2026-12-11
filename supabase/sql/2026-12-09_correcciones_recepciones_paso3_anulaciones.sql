-- ════════════════════════════════════════════════════════════════════════════
-- Correcciones de recepciones · Paso 3: anular las 23 copias (09-12-2026)
-- Requiere 2026-12-09_logistica_rec_anulacion.sql aplicado.
-- Casos confirmados por Omar Márquez, Francisco Tapia y Cristian Díaz (correos
-- del 09-12-2026). Cada copia queda anulada con motivo y apunta a la recepción
-- que sigue vigente (duplicado_de). Ninguna está conectada a Compras: no cambia
-- ninguna OC, ni stock, ni BSALE. Se revierte con fn_log_rec_restaurar.
-- Se ejecuta a nombre de Juan Pablo Reyes (administrador de Logística).
-- ════════════════════════════════════════════════════════════════════════════
do $do$
declare
  r   record;
  v_n int := 0;
begin
  perform set_config('request.jwt.claims', '{"sub":"84b083c5-50af-4bce-b480-add8843df132","role":"authenticated"}', true);
  perform set_config('app.current_user_id', 'USR-005', true);
  perform set_config('app.current_user_nombre', 'Juan Pablo Reyes', true);

  for r in
    with c(copia, vigente, caso) as (values
      -- 1. BASH fact. 712051 (OC-NAC-000077): 11 copias del 11-11-2026
      ('d68e35e1-0193-45f0-8191-7083e911984f'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('b5f3f5e5-f275-45e7-8794-54c56d9644da'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('1f5e720e-2bb4-49af-84e2-bf6e8c3baeba'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('4dc50a29-4c01-4055-bb6d-2f972880ec3b'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('0c4c808f-c9b8-4aab-9bdb-06a9e24f95b8'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('4b4b1b20-6484-4370-85a7-419c9b9e5e9f'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('79a89d69-e528-43d8-a2ce-bd430c8ce50d'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('48d8983d-f4f7-4979-96a7-7c2b87660763'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('df7bad6a-529b-4510-a881-6700bc41978b'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('e19ce311-ac0d-4a02-998d-31018f6fce10'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      ('e3a07bcd-1984-46bf-8397-671e0160fcd1'::uuid, '14fa2fe4-922b-4322-8a93-cc2aaa174791'::uuid, 'bash'),
      -- 2. Odis fact. 24420 (OC-NAC-000058)
      ('ef21b8d6-0cbd-4891-b6d4-749427c0b6ef'::uuid, '4fc4c3d3-51fa-46dd-9a70-009f18287120'::uuid, 'odis'),
      -- 3. Jining guía 180975 (OC-IMP-000024): registro del 13-08
      ('77f0ec5f-9884-4782-92d8-3143c33fa87c'::uuid, '6c8df7f1-0ccb-4df3-92ac-d0146a9bdd31'::uuid, 'jining'),
      -- 5. Artecola 125026 (OC-NAC-000052): copia creada desde Compras
      ('43f25559-d3d6-4166-9510-5fe140448779'::uuid, '59b669c5-55c9-4a4c-ba6e-04a921227b9b'::uuid, 'artecola_125026'),
      -- 6. Artecola regularización 125660 = guía 72788 (OC-NAC-000064)
      ('d0468a67-f5ac-4b5f-a809-fc452dc9abe3'::uuid, 'db49437a-2aac-4322-9afd-cb3c84c3b22b'::uuid, 'artecola_125660'),
      -- 7. Mad. San Andrés 3742 (OC-NAC-000039): copia pendiente
      ('fd114749-46b7-4b27-b81b-84e32ead443a'::uuid, 'af4169f1-f9e4-4d03-8bdd-cc9f0c045441'::uuid, 'san_andres'),
      -- 8. Contenedores de junio: registros migrados del formulario CD (03-08)
      ('f41c96fe-53dd-44c9-91c9-21028006a8a8'::uuid, 'cfc17f6b-b779-4c13-963b-55a1d45cdc79'::uuid, 'jiaxing'),
      ('0ec6a153-5d5f-417d-bf75-6cd9a3a6b44a'::uuid, 'b3b3f9f6-d8f4-4b28-8215-39121e0891d3'::uuid, 'jiaxing'),
      ('42b28498-2b6a-4171-8569-653a92caee61'::uuid, '97813383-0f14-45ce-bf16-06e265427470'::uuid, 'jiaxing'),
      ('b51270c4-68b6-4854-820e-c193b10b4339'::uuid, '1cabee5f-1ae5-4424-9a2d-a37810458cac'::uuid, 'witop'),
      ('6b29dba5-e118-4e89-944d-c4e8b14ce571'::uuid, '2053bfed-cbd7-46a4-a16d-8eb707e8f69f'::uuid, 'witop'),
      ('8fe8d11e-7399-43ee-bf68-c1f24a403442'::uuid, 'b122a69e-5e81-4c22-b8aa-373972cf8b0f'::uuid, 'witop'),
      ('b89a88ab-753f-4c36-ac14-daf71e116741'::uuid, 'b08514a1-7a17-49ac-a809-523894a89e72'::uuid, 'witop')
    ), m(caso, motivo) as (values
      ('bash', 'Copia duplicada de la factura BASH %s (OC-NAC-000077): se registró 12 veces el 11-11-2026 porque el botón Registrar no se bloqueaba. Omar Márquez confirmó una sola entrega de 7 uds.'),
      ('odis', 'Copia duplicada de la factura Odis %s (OC-NAC-000058), registrada dos veces en 36 segundos el 11-09-2026. Francisco Tapia confirmó una sola entrega de 36 uds.'),
      ('jining', 'Primer registro (13-08-2026) de la guía Jining %s (OC-IMP-000024): no pasó a Compras porque superaba lo pendiente de la OC y se registró de nuevo el 17-08. Cristian Díaz confirmó un solo ingreso.'),
      ('artecola_125026', 'Copia de la guía Artecola %s (OC-NAC-000052) creada desde Compras: cuenta la guía de bodega y el documento de Compras quedó como factura enlazada. Cristian Díaz confirmó la misma entrega de 60 uds.'),
      ('artecola_125660', 'Regularización %s de Compras: es el mismo despacho que la guía Artecola 72788 de bodega (OC-NAC-000064, 1.140 uds), que quedó conectada a Compras. Cristian Díaz lo confirmó.'),
      ('san_andres', 'Copia pendiente de la guía Mad. San Andrés %s (OC-NAC-000039) creada desde Compras: la recepción de bodega del 27-07 quedó conectada con el folio corregido. Cristian Díaz confirmó la misma entrega.'),
      ('jiaxing', 'Registro migrado del formulario CD de la guía Jiaxing %s, duplicado de la recepción de la misma guía conectada a Compras. Cristian Díaz confirmó las cantidades contra BSALE.'),
      ('witop', 'Registro migrado del formulario CD de la guía Witop %s, que quedó en OC-IMP-000016: la misma guía está registrada y conectada a su OC real, OC-IMP-F014-015.')
    )
    select c.copia, c.vigente, format(m.motivo, l.numero_documento)
             || ' Ejecutado por Claude (IA) a pedido de Juan Pablo Reyes, 09-12-2026.' as motivo
    from c join m using (caso) join public.log_recepciones l on l.id = c.copia
  loop
    perform public.fn_log_rec_anular(r.copia, r.motivo, r.vigente);
    v_n := v_n + 1;
  end loop;

  if v_n <> 23 then
    raise exception 'Se esperaban 23 anulaciones y hubo %: no se anuló nada.', v_n;
  end if;
end
$do$;

-- Verificación. Esperado: anuladas = 23 · con_vigente = 23 · auditoria = 23 ·
-- estados de las OC sin cambio.
select
  (select count(*) from public.log_recepciones where estado = 'anulada') as anuladas,
  (select count(*) from public.log_recepciones where estado = 'anulada' and duplicado_de is not null) as con_vigente,
  (select count(*) from public.admin_auditoria where tabla = 'log_recepciones' and accion = 'anular'
     and origen = 'rpc:fn_log_rec_anular') as auditoria,
  (select string_agg(id || ' ' || estado, ' · ' order by id) from public.ordenes_compra
     where id in ('OC-NAC-000077', 'OC-NAC-000058', 'OC-IMP-000024', 'OC-NAC-000052', 'OC-NAC-000064',
                  'OC-NAC-000039', 'OC-IMP-000013-A', 'OC-IMP-000013-B', 'OC-IMP-F014-015')) as oc;
