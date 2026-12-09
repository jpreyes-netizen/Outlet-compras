-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK de 2026-12-07_logistica_vincular_recepcion_oc.sql
-- Correr bloque por bloque en el SQL Editor.
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 0. Antes de nada: recepciones asociadas a una OC después de recibir ───
-- Quitar la función NO deshace los vínculos ya hechos: son recepciones reales
-- registradas en la OC (Compras). Revisa cuáles hay antes de seguir.
select l.id, l.fecha_recepcion, l.proveedor, l.tipo_documento, l.numero_documento,
       l.orden_compra, l.compras_recepcion_id, l.oc_vinculada_por, l.oc_vinculada_at, l.oc_vinculo_motivo
from public.log_recepciones l
where l.oc_vinculada_at is not null
order by l.oc_vinculada_at;

-- Opcional, UNA recepción a la vez: deshacer un vínculo hecho por error.
-- Reemplaza :log_id. Borra la recepción que el vínculo creó en la OC (su detalle
-- se borra en cascada) y deja la recepción de Logística como estaba. El estado
-- de la OC NO vuelve solo: revísalo en Compras (Cambiar estado, con motivo).
-- Si al asociar se corrigió un SKU manual de la OC, queda corregido.
-- delete from public.recepciones_link where guia_id = (select compras_recepcion_id from public.log_recepciones where id = ':log_id');
-- delete from public.recepciones where id = (select compras_recepcion_id from public.log_recepciones where id = ':log_id')
--   and log_recepcion_id = ':log_id';
-- delete from public.log_recepcion_informes where recepcion_id = ':log_id';
-- update public.log_recepciones set compras_recepcion_id = null, orden_compra = null,
--   oc_vinculada_at = null, oc_vinculada_por = null, oc_vinculo_motivo = null
-- where id = ':log_id';

-- ─── 1. Quitar la función ──────────────────────────────────────────────────
drop function if exists public.fn_log_vincular_recepcion_oc(uuid, text, jsonb, text);

-- ─── 2. Vínculo de vuelta (compras_recepcion_id) que completó el script ────
-- Vuelve a dejar en blanco exactamente las 147 recepciones que el script
-- completó al aplicarse el 09-12-2026 (lista tomada justo antes de correrlo). Es solo el dato de
-- vuelta: el vínculo Compras → Logística (recepciones.log_recepcion_id) sigue.
update public.log_recepciones set compras_recepcion_id = null
where oc_vinculada_at is null
  and id in (
  '00e0b5b0-a0f3-4deb-8f18-30391d83f5b3','01a6368d-8fee-4ac3-b218-b22e6948e7cf','04097fa5-5390-4456-88c4-2489cf24bfa7','052e566a-56fb-428d-949b-6872b3a8ffac',
  '05b990b0-2ea8-4155-befb-06fc549fd466','08ea2ac1-db39-41f7-8f98-44d0cc489eb5','0ab2925b-3aaf-49ac-a35e-772fd62e469b','0bcd7f13-30d9-4b25-9127-1000534d8740',
  '14ee6936-92ba-4ddd-889f-190f0b0720c2','14fa2fe4-922b-4322-8a93-cc2aaa174791','16c29ca4-1f60-4563-b0e9-073d4bb826dd','18cdcb54-b57d-4f4b-abf2-923b57a2456b',
  '1f7bb9a6-40a4-462a-82f1-912bc519577e','218d53f1-c8f6-48ec-a779-ab7d4ed6c6c1','25d300bb-f106-4aa4-a251-b765d205454c','25f24e63-a08a-4a91-bb2f-fac625c65e43',
  '2ccc46e2-c66d-4e01-b0c7-2c80a08bbcf7','2d14e2e7-099b-4a0e-8e3d-bd788aa1192b','2d6d2c8b-b254-48b4-bccf-96f62b668389','2dd55096-2fbf-455f-8218-7a5b6e8803fc',
  '2e082df2-8e08-45ee-a68d-db4c00d3eef5','2e11335f-3b50-48cf-9a36-924e16d03a92','320ad533-9362-4efe-95a3-977ddfa3e615','3589a343-0981-45a3-9d76-53af24cbde7d',
  '35ac2da8-4193-4ae8-80e6-1a687efc8503','3b0ee55d-a494-4ebf-b0f2-5dac5ba9eaa1','3fe612eb-6614-4b26-a140-b37a814c9a3e','3ff2f0ae-2a1d-4b26-ad7c-2242c2df7a7e',
  '411a1187-df54-43aa-bc1b-0b0f2f795f8b','41a18a23-e43a-4733-b807-bb600b854304','438d674a-0a19-498a-b5af-414758e35e30','44a55c0c-0643-4b24-8b36-8ab76ab3662f',
  '44fdef66-5a7e-4776-81f6-77aef899ecbb','463ee927-5e90-440d-b004-7ff7c37a79b9','46756776-ac3c-4dfa-8e5f-b7b20af64599','46b5aea8-b1de-4574-8da3-b6008a15d058',
  '4728f9bb-6f96-410c-9184-3bf542da85df','4878af2d-cbb3-4440-af25-507f53a4bae9','48e84de2-5461-4c79-b6fd-b6cd4e4d28c3','49e1f18c-5838-4db7-a743-13ee3c9e83a1',
  '4b2b3427-f77c-4c54-a6e1-0fa4dccd592d','4c334952-d192-4185-813c-5ae9a240747a','4fc4c3d3-51fa-46dd-9a70-009f18287120','5027af32-7660-4f98-8b56-5c11b4e1e059',
  '52794711-f5c5-4183-b00a-f7074e1b3767','539df746-858a-4c44-88af-ad52e44bea4e','55ac1654-82d5-4264-9736-307c77b22078','56a7e87e-add1-4a3e-a30e-0e0671746b75',
  '56e868f0-529d-4669-8b13-0d43833eb51b','59adfd4c-e266-4467-9746-c58ebcb24cc2','59b669c5-55c9-4a4c-ba6e-04a921227b9b','5e08e2d6-05dc-4e38-8910-1d4a3c740330',
  '60ec2621-490a-456a-8542-d0c1c932c6f8','60eeec88-9a36-4dad-abe6-d135a4df3b45','63a500a9-e754-41aa-bf18-4906c2d1437a','640801ba-2312-4285-9111-f934a7abeb03',
  '64f37d45-8077-47e1-8a1f-71625eeb8d54','64f6131b-e69a-40ba-b1f6-24fa57c3071f','6565bd4d-c26d-4317-989d-9da609d53d40','665e865e-f0be-4c22-9059-2737a36b5f1e',
  '67146d1e-943b-4dc5-bd7b-49209633e417','69cbe7ba-a354-4c79-9523-83f435c12040','6a9583df-2c72-45e1-aa64-380b0b625ac7','6c704703-5fdb-46d7-ac23-e9cf1b135337',
  '6c8df7f1-0ccb-4df3-92ac-d0146a9bdd31','6eae9e41-f42f-4ede-80b8-1241edf740e8','6f7df9be-50d4-462a-9e9d-62014fbbb3cd','7179a79a-22d8-4cc7-b73c-b08d8f6b5ec5',
  '725b0c27-5ddb-43b8-ac09-b0f3c3f5ef87','7282ac2e-190c-4ecb-8e8a-6d823fe37314','765d7f84-b8f4-4645-9804-0c3506ca3f16','776457ce-8766-4a9a-9ab3-463d428ecd22',
  '77b4b962-fb07-4a2c-b43e-55f3f6488bb0','79311253-f9ec-4605-9934-22e55c01b976','7a55c376-0c9d-4327-90e2-83a7b12b8fc2','7b986b73-d95a-4236-b467-ca44605c8668',
  '7d8d063b-1dc4-42b6-a7b3-f0464a260b7d','7de9d5ff-165d-4d22-b4b7-141db5e916c3','7f508e0c-dbc6-4cec-9f17-6f8aabbeee11','812868d0-3744-408a-ba7c-4598b0ef52cc',
  '81429fcc-927b-41ee-ad58-5aaeb16e7a2a','816bff1a-70da-439d-b8fd-1d2dbd330a5c','85918b26-526c-444d-be88-d96dc6e59e8d','85d368be-7fcd-41c9-b389-60c30763c7a5',
  '886c3179-b6f3-477f-9e0a-1f1c20d2cae7','8a9d786c-c5bb-4b58-bf68-a945ee6c6444','8b50fff4-9383-4447-b3f2-1b617ed89587','8b84df1d-c88e-4364-a764-974ed71026c3',
  '8cf58e33-7995-41fd-a430-7c95f5338085','90bce21f-beb3-4cd8-9dff-22fb66049c4e','91061ff1-d8bb-4fa7-83f8-7a64e5959b6b','911a5a2b-9e8b-41a2-8ba3-e9dd34cc4b51',
  '92cc169e-268d-4962-934a-41a9886a5a7e','92d7812d-95b1-4319-addb-3501bad4a54b','932bca7d-3483-4d64-a365-a71822b3be0e','9410bffd-0f53-4101-9ff8-1516d7601d4a',
  '98b00112-f501-43ad-8aad-bc39fde07191','99e236d2-c34b-4fbb-9a50-ea31428742cf','9ace8aa5-b341-4b21-adaa-07178df17654','9b682a60-b4aa-4d31-9356-7d1a95d397eb',
  '9b73492f-516a-4ef8-bbc4-213a79ed05ac','9d7d75e1-f0cb-4edf-a2c5-aaa40baebe51','9e2645f4-1bd4-45d5-8ca7-6e1dee843318','a26abe53-b20f-4dca-bfc1-32494bf71faf',
  'a3f139a6-ebac-4b02-ad1b-e918d7f73f06','a63000c2-bf39-4bfe-86af-1bd5ee56a50c','a6e80b1f-2fe3-41b4-b1a1-3c48905ff896','a9a26f94-2904-4973-8fdb-07d0bff5a8b3',
  'aac037aa-c8d6-4509-a2f3-5c5a8f0f0148','ab6d8c03-f330-4638-bbdd-021179b37326','ac3eebcf-d84e-4096-8851-5e075eb1f95d','ae573be1-5acc-44c9-9d21-a01f11bbaf26',
  'aeeebd76-c38b-4d54-a2b5-ea51d7384a6f','afe4e38f-6fbc-448c-ba7c-5f637d1f4acf','b239ed6d-af75-42cb-a801-4d1909f96bf1','b53f01e1-48c3-4b84-8344-ccf675adef67',
  'bc87730c-a288-4975-bce1-7f131307dc3c','bf2865fd-3914-45c8-a619-6a8558fda4ad','c37f7ba2-224d-41b9-9770-b6550582224e','c4295c00-b5a9-4004-b61f-180792c908fa',
  'c5936135-922d-4d9d-bc2b-b73a103cfd1b','c73fd3ea-851e-4669-af40-383f9843bf40','c7b3fb96-eb67-45a8-b66a-be72996e2ae6','d3306340-7790-4689-a845-22f6d9f19858',
  'd54a8d3e-bae3-47e0-8d5e-1874fd7f62b1','d5b8123e-50f2-41dc-b2a3-d06ea4113b51','d6712cb7-b959-4487-9fe9-acbd7926b389','d7dd074c-1a77-49b6-9f93-5bb0b527e194',
  'd85adf56-ba3f-4491-a4f8-ea04116107c7','d9119338-5fe1-40be-90d5-ff1c3115d229','d94e7510-35b5-4b18-989b-d1e94ae87ea5','d957e367-dede-4142-80df-8eafea50803d',
  'da7a503c-dfec-41e2-b619-a7b73bc6cb62','dc9db48a-9510-4952-a7fd-588eabfdc0f7','ddd1b3b6-5d09-4772-91de-ccfb958e5761','de60e16b-a4df-456c-a6fd-72e441b12229',
  'e1cd6a8a-aaa8-4959-b365-235023f88629','e245b127-2144-45e1-b844-1a57b1d4ef06','e4bf04b5-44e7-4b11-8dc2-5bbc76f43b2d','e60d8602-a6b2-4520-aab6-30f793806bd6',
  'e94fce29-0947-4a8b-a7dd-9155cb2d1c1a','f1777772-fd28-442d-98dd-5a97f6549f95','f228f9ce-08ef-4113-a192-e194dde68907','fa843677-d9d2-4e5b-b47a-0eaace2bd0e4',
  'fd9cd5ff-ab01-48b9-8d23-7881dd4a07da','fdf9086d-3722-4c79-b61c-b725b31c67b5','ff18c31c-2a80-4b8b-b03e-0f6a2a33660b'
  );

-- ─── 3. Columnas de trazabilidad (solo si no hay vínculos que conservar) ───
-- alter table public.log_recepciones
--   drop column if exists oc_vinculada_at,
--   drop column if exists oc_vinculada_por,
--   drop column if exists oc_vinculo_motivo;
