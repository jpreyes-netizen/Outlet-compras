-- ════════════════════════════════════════════════════════════════════════════
-- Correcciones de recepciones (09-12-2026) · PASO 1 · Witop OC-IMP-000020-B-A
--
-- En Logística quedó dos veces la guía 180933 (8.202 uds, líneas idénticas) y la
-- 180932 nunca se registró. BSALE tiene las dos: 180933 = 8.222 uds (recepciones
-- 16672, 16673, 16735 y 16768) y 180932 = 6.786 uds (recepción 16676). Cristian
-- Díaz lo confirmó por correo el 09-12-2026.
--   · 308cba77 queda como 180933: WTCNC1 y WTCNC2 de 57 a 67 (los 10 + 10 de la
--     recepción BSALE 16768 del 13-08) → 8.222 uds.
--   · edc54224 pasa a ser la 180932 con sus 16 productos → 6.786 uds.
--   · Las líneas de Logística quedan con el SKU real de BSALE (calzan 1 a 1 por
--     código de producto) y se asocian a la OC con fn_log_vincular_recepcion_oc,
--     que homologa los SKU MANUAL- de la OC y la deja en Recibida OK (15.008).
-- Se ejecuta con la identidad de JP (aprobó la corrección) para que la función
-- registre usuario, firma y auditoría. Respaldo previo: bkp_correcciones_recepciones_20261209.
-- ════════════════════════════════════════════════════════════════════════════
do $do$
declare
  v_a     uuid := '308cba77-5e39-4d84-9797-f5306ea8666e';
  v_b     uuid := 'edc54224-0f8d-4271-b0ec-afe54542c466';
  v_oc    text := 'OC-IMP-000020-B-A';
  v_lin_a jsonb;
  v_lin_b jsonb;
  v_res_a jsonb;
  v_res_b jsonb;
  v_tot_a numeric;
  v_tot_b numeric;
begin
  perform set_config('request.jwt.claims', '{"sub":"84b083c5-50af-4bce-b480-add8843df132","role":"authenticated"}', true);

  create temp table tmp_witop_map (oc_sku text primary key, sku_real text not null, cant_180932 numeric not null) on commit drop;
  insert into tmp_witop_map values
    ('MANUAL-1783016545808',    '78638119104018', 480),  -- WTAP07
    ('MANUAL-1783016465620',    '78638116031101', 480),  -- WTAP08
    ('MANUAL-1783016575048',    '78638121913058', 480),  -- WTAP10
    ('MANUAL-1783016409222',    '78638113074760', 480),  -- WTAP41
    ('MANUAL-1778191923619-22', '78638166573133', 480),  -- WTAP42
    ('MANUAL-1783002850678',    '78638248335171', 480),  -- WTAP43
    ('MANUAL-1778191923619-23', '78638169585903', 480),  -- WTAP44
    ('MANUAL-1778191923619-24', '78638203308663', 480),  -- WTAP45 (480 en cada guía)
    ('MANUAL-1778191923619-27', '78638172414835', 400),  -- WTAP06
    ('MANUAL-1783023610567',    '78638153468961', 400),  -- WTAP13
    ('MANUAL-1783023641628',    '78638157784650', 400),  -- WTAP47
    ('MANUAL-1778191923619-26', '78638214510550',   0),  -- flexible WT031A
    ('MANUAL-1783017051408',    '78638140738736',   0),  -- flexible WT038
    ('MANUAL-1783017091207',    '78638144172745',   0),  -- flexible WT071A
    ('MANUAL-1778191923619-25', '78638126720135', 260),  -- rígido WT031A
    ('MANUAL-1783016922580',    '78638134057508', 260),  -- rígido WT038
    ('MANUAL-1783016959303',    '78638138052845', 260),  -- rígido WT071A
    ('MANUAL-1778191923619-28', '78638273853853',   0),  -- tallado WTCNC1
    ('MANUAL-1783024204250',    '78638265253650',   0),  -- tallado WTCNC2
    ('MANUAL-1783024240782',    '78638270444376',   0),  -- tallado WTCNC3
    ('MANUAL-1783025634066',    '78657355799890',   0),  -- screw → tornillo sin fin
    ('MANUAL-1783025688529',    '78657364168923',   0),  -- screw 5 pieces → tornillos + tuercas
    ('MANUAL-1783025452702',    '78657338480074',   0),  -- steel keel → quilla de acero
    ('MANUAL-1783024484354',    '78648217095453',   0),  -- viga 50x60 WT031A
    ('MANUAL-1783024692059',    '78648225234715',   0),  -- viga 50x90 WT031A
    ('MANUAL-1783024551690',    '78648213139758',   0),  -- viga 50x60 WT038
    ('MANUAL-1783025189060',    '78648222670818',   0),  -- viga 50x90 WT038
    ('MANUAL-1783024620981',    '78648219865344',   0),  -- viga 50x60 WT071A
    ('MANUAL-1783025249664',    '78648227646513',   0),  -- viga 50x90 WT071A
    ('74247652203824',          '74247652203824',   0),  -- wall panel WT031A
    ('74247608855885',          '74247608855885',   0),  -- WT061
    ('1779222547228',           '1779222547228',    0),  -- WT061 N
    ('74247653774891',          '74247653774891',   0),  -- WT130
    ('1779222322574',           '1779222322574',    0),  -- WT130 N
    ('74247607166772',          '74247607166772', 518),  -- WT140
    ('1779222415041',           '1779222415041',  448),  -- WT140 N
    ('74247605417157',          '74247605417157',   0),  -- WT141
    ('1779222483853',           '1779222483853',    0);  -- WT141 N

  if (select count(*) from tmp_witop_map) <> 38 or (select sum(cant_180932) from tmp_witop_map) <> 6786 then
    raise exception 'Mapa Witop inconsistente';
  end if;

  -- Cantidades: 180933 (+10 WTCNC1, +10 WTCNC2) y 180932 completa
  update public.log_recepcion_items set cantidad = 67
  where recepcion_id = v_a and sku in ('MANUAL-1778191923619-28', 'MANUAL-1783024204250');
  update public.log_recepcion_items i set cantidad = m.cant_180932
  from tmp_witop_map m where i.recepcion_id = v_b and i.sku = m.oc_sku;

  -- Pares línea → línea de la OC (con el SKU que tienen hoy, el de la OC)
  select jsonb_agg(jsonb_build_object('log_item_id', i.id, 'oc_item_id', oi.id, 'homologar', true))
    into v_lin_a
  from public.log_recepcion_items i join public.oc_items oi on oi.oc_id = v_oc and oi.sku = i.sku
  where i.recepcion_id = v_a;
  select jsonb_agg(jsonb_build_object('log_item_id', i.id, 'oc_item_id', oi.id, 'homologar', true))
    into v_lin_b
  from public.log_recepcion_items i join public.oc_items oi on oi.oc_id = v_oc and oi.sku = i.sku
  where i.recepcion_id = v_b;
  if jsonb_array_length(v_lin_a) <> 38 or jsonb_array_length(v_lin_b) <> 38 then
    raise exception 'No calzan las 38 líneas con la OC (A %, B %)', jsonb_array_length(v_lin_a), jsonb_array_length(v_lin_b);
  end if;

  -- SKU y nombre reales de BSALE en las líneas de Logística
  update public.log_recepcion_items i set
    sku      = m.sku_real,
    producto = coalesce((select p.producto from public.log_productos p where p.sku = m.sku_real and nullif(btrim(p.producto), '') is not null limit 1), i.producto)
  from tmp_witop_map m
  where i.recepcion_id in (v_a, v_b) and i.sku = m.oc_sku and m.sku_real <> m.oc_sku;

  v_tot_a := (select sum(cantidad) from public.log_recepcion_items where recepcion_id = v_a);
  v_tot_b := (select sum(cantidad) from public.log_recepcion_items where recepcion_id = v_b);
  if v_tot_a <> 8222 or v_tot_b <> 6786 then
    raise exception 'Totales inesperados (180933 %, 180932 %)', v_tot_a, v_tot_b;
  end if;

  update public.log_recepciones set
    cantidad_total = v_tot_a,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''),
      '[Corrección 09-12-2026 · tallados WTCNC1 y WTCNC2 de 57 a 67 según BSALE (recepción 16768 del 13-08) y SKU reales de BSALE · confirmado por Cristian Díaz · aprobado por JP]')
  where id = v_a;
  update public.log_recepciones set
    numero_documento = '180932',
    cantidad_total   = v_tot_b,
    notas = concat_ws(E'\n', nullif(btrim(coalesce(notas, '')), ''),
      '[Corrección 09-12-2026 · era una copia de la guía 180933; corresponde a la guía 180932 (6.786 uds) según BSALE recepción 16676 · confirmado por Cristian Díaz · aprobado por JP]')
  where id = v_b;

  insert into public.admin_auditoria (actor_id, actor_nombre, accion, tabla, objetivo_id, objetivo_nombre, detalle, antes, despues, origen)
  values
    ('USR-005', 'Juan Pablo Reyes', 'corregir_recepcion', 'log_recepciones', v_a::text, 'Guía #180933 · SHANDONG WITOP',
     jsonb_build_object('motivo', 'Tallados WTCNC1/WTCNC2 de 57 a 67 según BSALE; SKU reales', 'ejecutado_por', 'Claude (IA) a pedido de Juan Pablo Reyes'),
     jsonb_build_object('numero_documento', '180933', 'cantidad_total', 8202),
     jsonb_build_object('numero_documento', '180933', 'cantidad_total', v_tot_a), 'sql:correcciones_recepciones_20261209'),
    ('USR-005', 'Juan Pablo Reyes', 'corregir_recepcion', 'log_recepciones', v_b::text, 'Guía #180932 · SHANDONG WITOP',
     jsonb_build_object('motivo', 'Copia de la 180933 convertida en la guía 180932 según BSALE', 'ejecutado_por', 'Claude (IA) a pedido de Juan Pablo Reyes'),
     jsonb_build_object('numero_documento', '180933', 'cantidad_total', 8202),
     jsonb_build_object('numero_documento', '180932', 'cantidad_total', v_tot_b), 'sql:correcciones_recepciones_20261209');

  -- Asociar a la OC (homologa los SKU MANUAL- y recalcula el estado)
  v_res_a := public.fn_log_vincular_recepcion_oc(v_a, v_oc, v_lin_a,
    'Corrección administrativa aprobada por JP el 09-12-2026. Guía 180933 de la OC-IMP-000020-B-A según BSALE (recepciones 16672, 16673, 16735 y 16768) y la confirmación de Cristian Díaz: tallados WTCNC1 y WTCNC2 de 57 a 67 y SKU reales de BSALE. Ejecutado por Claude (IA) a pedido de Juan Pablo Reyes.');
  v_res_b := public.fn_log_vincular_recepcion_oc(v_b, v_oc, v_lin_b,
    'Corrección administrativa aprobada por JP el 09-12-2026. Este registro era una copia de la guía 180933: corresponde a la guía 180932 de la OC-IMP-000020-B-A (6.786 uds, BSALE recepción 16676), confirmado por Cristian Díaz. Ejecutado por Claude (IA) a pedido de Juan Pablo Reyes.');

  insert into public.bkp_correcciones_recepciones_20261209 (tabla, pk, fila)
  values ('resultado', 'witop_180933', v_res_a), ('resultado', 'witop_180932', v_res_b);
end
$do$;

select pk, fila->>'estado' estado, fila->>'pct' pct, fila->>'uds' uds, fila->>'lineas' lineas,
       fila->>'sku_corregidos' sku_corregidos, fila->>'fuera_oc' fuera_oc, fila->>'resumen' resumen
from public.bkp_correcciones_recepciones_20261209 where tabla = 'resultado' and pk like 'witop%' order by pk desc;
