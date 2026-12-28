-- ════════════════════════════════════════════════════════════════════════════
-- Correcciones de recepciones confirmadas por bodega (09-12-2026)
-- PASO 0 · Respaldo de todo lo que se va a tocar
--
-- Aprobado por JP el 09-12-2026 ("EJECUTA LAS CORRECCIONES"), después de las
-- respuestas de Omar Márquez, Francisco Tapia y Cristian Díaz.
-- Guarda una foto (jsonb) de cada fila antes del cambio. El rollback
-- (2026-12-09_correcciones_recepciones_rollback.sql) restaura desde aquí.
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists public.bkp_correcciones_recepciones_20261209 (
  id         bigserial primary key,
  tabla      text not null,
  pk         text not null,
  fila       jsonb,
  created_at timestamptz not null default now()
);
alter table public.bkp_correcciones_recepciones_20261209 enable row level security;
-- sin políticas: solo service_role / SQL de administración la lee

-- Recepciones de Logística involucradas (corregidas, conectadas o por anular)
insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
select 'log_recepciones', l.id::text, to_jsonb(l)
from public.log_recepciones l
where l.id in (
  '308cba77-5e39-4d84-9797-f5306ea8666e', 'edc54224-0f8d-4271-b0ec-afe54542c466',  -- Witop 180933 / 180932
  '0385ab67-3eee-477e-bcdf-b58619387c5e', '1aec5da5-74fa-4e37-b640-afbf8c3d3d8b',  -- BASH 603574 / MDB 248
  'db49437a-2aac-4322-9afd-cb3c84c3b22b', 'd0468a67-f5ac-4b5f-a809-fc452dc9abe3',  -- Artecola 72788 / espejo 125660
  'af4169f1-f9e4-4d03-8bdd-cc9f0c045441', 'fd114749-46b7-4b27-b81b-84e32ead443a',  -- Mad. San Andrés 3742 / espejo
  '59b669c5-55c9-4a4c-ba6e-04a921227b9b', '43f25559-d3d6-4166-9510-5fe140448779',  -- Artecola 125026 / espejo
  '14fa2fe4-922b-4322-8a93-cc2aaa174791',                                          -- BASH 712051 (queda)
  'd68e35e1-0193-45f0-8191-7083e911984f', 'b5f3f5e5-f275-45e7-8794-54c56d9644da',
  '1f5e720e-2bb4-49af-84e2-bf6e8c3baeba', '4dc50a29-4c01-4055-bb6d-2f972880ec3b',
  '0c4c808f-c9b8-4aab-9bdb-06a9e24f95b8', '4b4b1b20-6484-4370-85a7-419c9b9e5e9f',
  '79a89d69-e528-43d8-a2ce-bd430c8ce50d', '48d8983d-f4f7-4979-96a7-7c2b87660763',
  'df7bad6a-529b-4510-a881-6700bc41978b', 'e19ce311-ac0d-4a02-998d-31018f6fce10',
  'e3a07bcd-1984-46bf-8397-671e0160fcd1',                                          -- 11 copias BASH 712051
  '4fc4c3d3-51fa-46dd-9a70-009f18287120', 'ef21b8d6-0cbd-4891-b6d4-749427c0b6ef',  -- Odis 24420
  '6c8df7f1-0ccb-4df3-92ac-d0146a9bdd31', '77f0ec5f-9884-4782-92d8-3143c33fa87c',  -- Jining 180975
  'b51270c4-68b6-4854-820e-c193b10b4339', '6b29dba5-e118-4e89-944d-c4e8b14ce571',
  '8fe8d11e-7399-43ee-bf68-c1f24a403442', 'b89a88ab-753f-4c36-ac14-daf71e116741',
  'f41c96fe-53dd-44c9-91c9-21028006a8a8', '0ec6a153-5d5f-417d-bf75-6cd9a3a6b44a',
  '42b28498-2b6a-4171-8569-653a92caee61'                                           -- 7 del formulario de junio
);

insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
select 'log_recepcion_items', i.id::text, to_jsonb(i)
from public.log_recepcion_items i
where i.recepcion_id in ('308cba77-5e39-4d84-9797-f5306ea8666e', 'edc54224-0f8d-4271-b0ec-afe54542c466',
                         '0385ab67-3eee-477e-bcdf-b58619387c5e', '1aec5da5-74fa-4e37-b640-afbf8c3d3d8b');

-- OC, ítems, recepciones de Compras y enlaces guía-factura de las OC tocadas
insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
select 'ordenes_compra', o.id, to_jsonb(o)
from public.ordenes_compra o
where o.id in ('OC-IMP-000020-B-A', 'OC-NAC-000076', 'OC-NAC-000060', 'OC-NAC-000052', 'OC-NAC-000064', 'OC-NAC-000039');

insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
select 'oc_items', oi.id, to_jsonb(oi)
from public.oc_items oi
where oi.oc_id in ('OC-IMP-000020-B-A', 'OC-NAC-000076', 'OC-NAC-000060', 'OC-NAC-000052', 'OC-NAC-000064', 'OC-NAC-000039');

insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
select 'recepciones', r.id, to_jsonb(r)
from public.recepciones r
where r.oc_id in ('OC-IMP-000020-B-A', 'OC-NAC-000076', 'OC-NAC-000060', 'OC-NAC-000052', 'OC-NAC-000064', 'OC-NAC-000039');

insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
select 'recepciones_link', k.id, to_jsonb(k)
from public.recepciones_link k
where k.guia_id in (select id from public.recepciones where oc_id in ('OC-NAC-000052', 'OC-NAC-000064', 'OC-NAC-000039'))
   or k.factura_id in (select id from public.recepciones where oc_id in ('OC-NAC-000052', 'OC-NAC-000064', 'OC-NAC-000039'));

-- Verificación esperada: log_recepciones 33 · log_recepcion_items 85 (38 + 38 + 3 + 6)
select tabla, count(*) from public.bkp_correcciones_recepciones_20261209 group by 1 order by 1;
