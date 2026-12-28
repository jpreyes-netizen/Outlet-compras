-- ════════════════════════════════════════════════════════════════════
-- COMPRAS · Facturas por OC (28-12-2026) — agente que asocia facturas a su OC y revisa si están bien recibidas
-- Problema: Santa Rosa, MDB y otros despachan una OC en varios envíos, cada uno con su guía y su factura. El libro de
--           compras solo trae folio y monto, así que no se sabía a qué OC iba cada factura ni si esa mercadería llegó.
-- Solución: leer el contenido de cada factura electrónica (OC, nota de pedido y guía que cita, productos y precios) y
--           cruzarlo con la OC, con lo recibido en Logística y en BSALE y con el banco. Todo por reglas: cada resultado dice por qué.
-- Quién lee: edge function cmp-agente-facturas, todos los días después de que entra el libro de compras.
-- Este bloque es aditivo: no cambia tablas, vistas ni funciones existentes.
-- ════════════════════════════════════════════════════════════════════

-- ─── 1. Tablas ───

-- Contenido de la factura electrónica. Una fila por documento del libro de compras que ya se intentó leer.
create table if not exists public.cmp_dte (
  libro_id    uuid        primary key references public.libro_compras(id) on delete cascade,
  estado      text        not null check (estado in ('leida', 'sin_xml', 'error')),
  intentos    smallint    not null default 1,
  error       text,
  leida_at    timestamptz not null default now(),
  vence       date,
  forma_pago  smallint,
  glosa_pago  text,
  neto        numeric     not null default 0,
  refs        jsonb       not null default '[]'::jsonb,
  oc_texto    text,
  oc_citada   text,
  guias       text[]      not null default '{}',
  notas_ped   text[]      not null default '{}',
  corrige     text[]      not null default '{}',
  bsale_at    timestamptz,
  pareada_oc  text,
  pareada_at  timestamptz
);
comment on table  public.cmp_dte           is 'Contenido de las facturas de proveedores con OC, leído del XML (28-12-2026). Lo escribe el agente cmp-agente-facturas.';
comment on column public.cmp_dte.refs      is 'Referencias del documento tal como vienen: 801 OC, 802 nota de pedido, 52 guía, 33 factura.';
comment on column public.cmp_dte.oc_texto  is 'OC como la escribió el proveedor.';
comment on column public.cmp_dte.oc_citada is 'OC citada, llevada a nuestro formato. No garantiza que exista ni que sea la correcta.';
comment on column public.cmp_dte.guias     is 'Guías de despacho que cita, sin ceros a la izquierda.';
comment on column public.cmp_dte.corrige   is 'En notas de crédito y débito: folios que corrige.';
comment on column public.cmp_dte.pareada_oc is 'OC contra la que se parearon sus líneas. Si cambia la OC, se vuelve a parear.';
comment on column public.cmp_dte.bsale_at  is 'Última vez que se buscó su recepción en BSALE.';

create table if not exists public.cmp_dte_linea (
  libro_id    uuid        not null references public.cmp_dte(libro_id) on delete cascade,
  n           smallint    not null,
  codigo      text,
  nombre      text        not null default '',
  descripcion text,
  cantidad    numeric,
  unidad      text,
  precio      numeric,
  monto       numeric     not null default 0,
  neto        numeric     not null default 0,
  uds         numeric     not null default 0,
  precio_neto numeric,
  medidas     integer[],
  palabras    text[]      not null default '{}',
  oc_item_id  text,
  oc_puntos   numeric,
  oc_factor   numeric     not null default 1,
  primary key (libro_id, n)
);
comment on column public.cmp_dte_linea.neto     is 'Monto de la línea con el descuento global de la factura ya repartido: la suma de las líneas es el neto.';
comment on column public.cmp_dte_linea.precio_neto is 'Neto por unidad, después de descuentos. Es el que se compara con el precio de la OC.';
comment on column public.cmp_dte_linea.uds      is 'Unidades físicas. Si la línea dice 1 × «455 puertas…», son las del texto; en ajustes y fletes es 0.';
comment on column public.cmp_dte_linea.oc_item_id is 'Producto de la OC que le corresponde, según fn_cmp_fact_parear.';
comment on column public.cmp_dte_linea.oc_factor is 'Unidades de la OC por cada unidad facturada: 2 si la OC pide bisagras sueltas a $500 y la factura trae sets de 2 a $1.000.';
comment on column public.cmp_dte_linea.medidas  is 'Medidas del nombre en milímetros, para comparar 45X650X2100 con 65X210.';

-- Recepciones de stock que BSALE tiene para la guía o el folio de cada factura
create table if not exists public.cmp_bsale_recepcion (
  id_bsale    bigint      primary key,
  doc         text        not null,
  fecha       date,
  nota        text,
  sucursal    text,
  uds         numeric     not null default 0,
  valor       numeric     not null default 0,
  detalle     jsonb       not null default '[]'::jsonb,
  leida_at    timestamptz not null default now()
);
create index if not exists cmp_bsale_recepcion_doc on public.cmp_bsale_recepcion (doc);
comment on table public.cmp_bsale_recepcion is 'Recepciones de stock de BSALE por número de documento, para comparar con Logística (28-12-2026).';

-- Lo que propone el agente y lo que se decidió. Queda la historia completa.
create table if not exists public.cmp_fact_sugerencia (
  id          bigint      generated by default as identity primary key,
  libro_id    uuid        not null references public.libro_compras(id) on delete cascade,
  oc_id       text        references public.ordenes_compra(id) on delete cascade,
  nivel       text        not null check (nivel in ('alta', 'media', 'baja', 'manual')),
  puntos      numeric     not null default 0,
  evidencia   jsonb       not null default '[]'::jsonb,
  estado      text        not null default 'pendiente' check (estado in ('pendiente', 'automatica', 'aceptada', 'descartada', 'desasociada', 'reemplazada')),
  motivo      text,
  creada_at   timestamptz not null default now(),
  resuelta_at timestamptz,
  resuelta_por text
);
create unique index if not exists cmp_fact_sugerencia_una_pendiente on public.cmp_fact_sugerencia (libro_id) where estado = 'pendiente';
create index if not exists cmp_fact_sugerencia_libro on public.cmp_fact_sugerencia (libro_id, estado);
comment on table  public.cmp_fact_sugerencia        is 'Asociaciones factura–OC que propone el agente y su resultado (28-12-2026). oc_id nulo con estado descartada = la factura no lleva OC.';
comment on column public.cmp_fact_sugerencia.estado is 'pendiente = espera decisión; automatica = la asoció el agente; aceptada / descartada = decidió una persona; desasociada = se quitó; reemplazada = apareció una mejor.';

-- Qué se decidió con cada aviso. Si sigue igual cuando llega la fecha, vuelve a salir; lo aceptado no vuelve, salvo que el monto suba.
create table if not exists public.cmp_fact_gestion (
  clave       text        primary key,
  monto       numeric     not null default 0,
  resultado   text        not null check (resultado in ('espera', 'reclamado', 'corregido', 'aceptado')),
  volver_el   date,
  nota        text,
  por         text,
  at          timestamptz not null default now()
);
comment on table  public.cmp_fact_gestion           is 'Decisión sobre cada aviso de Facturas por OC, con su nota y cuándo revisar si se resolvió (28-12-2026).';
comment on column public.cmp_fact_gestion.resultado is 'espera = se le escribió al proveedor y todavía corre el plazo del SII; reclamado = se reclamó y se espera la mercadería o la nota de crédito; corregido = se arregló en el ERP y el agente lo comprueba; aceptado = queda así (en una falta o un precio, la factura se puede pagar completa).';

-- Facturas que el banco ya pagó y que en Finanzas siguen sin conciliar. Solo avisa: conciliar es de Finanzas.
create table if not exists public.cmp_fact_pago (
  libro_id     uuid        primary key references public.libro_compras(id) on delete cascade,
  fecha        date        not null,
  monto        numeric     not null,
  como         text        not null check (como in ('folio', 'monto')),
  folios       text[]      not null,
  n_transf     integer     not null default 1,
  bruto        numeric,
  detectado_at timestamptz not null default now()
);
comment on table  public.cmp_fact_pago       is 'Pagos del banco sin factura que calzan al peso con una factura impaga (28-12-2026). Los detecta el agente cada día.';
comment on column public.cmp_fact_pago.como  is 'folio = la glosa nombra las facturas y la suma calza; monto = el pago, o la suma de las transferencias del día al proveedor, vale lo mismo que una sola factura.';
comment on column public.cmp_fact_pago.bruto is 'Lo que salió del banco, si es más que monto: una parte ya estaba conciliada con otra factura y el calce es con lo que queda.';

-- Registro de cada lectura del agente
create table if not exists public.cmp_fact_corrida (
  id          bigint      generated by default as identity primary key,
  inicio      timestamptz not null default now(),
  fin         timestamptz,
  origen      text        not null default 'cron',
  leidas      integer     not null default 0,
  sin_leer    integer     not null default 0,
  asociadas   integer     not null default 0,
  sugeridas   integer     not null default 0,
  pagos       integer     not null default 0,
  banco_al    date,
  error       text
);
comment on column public.cmp_fact_corrida.banco_al is 'Hasta qué día estaba cargado el banco: después de esa fecha, «sin pagar» puede ser un pago que aún no se carga.';

-- ─── 2. Cómo se leen los datos ───

-- «000034», «NAC-000030», «OC-NAC 80» → OC-NAC-000080. Los números largos son órdenes anteriores al ERP.
create or replace function public.fn_cmp_oc_citada(p text) returns text
language sql immutable parallel safe set search_path = public as $$
  select 'OC-NAC-' || lpad(coalesce(substring(t from 'NAC[^0-9]{0,3}0*([0-9]{1,6})(?![0-9])'), substring(t from '^[^0-9]{0,6}0*([0-9]{1,4})$')), 6, '0')
    from (select btrim(upper(coalesce(p, ''))) t) x
$$;

-- «52915 - 52920», «Nº 0013247» → {52915,52920}, {13247}
create or replace function public.fn_cmp_docs(p text) returns text[]
language sql immutable parallel safe set search_path = public as $$
  select coalesce(array_agg(distinct ltrim(m[1], '0')) filter (where ltrim(m[1], '0') <> ''), '{}')
    from regexp_matches(coalesce(p, ''), '([0-9]+)', 'g') m
$$;

-- Medidas del nombre, en milímetros: «45X650X2100» → {45,650,2100}; «65X210» → {650,2100}; «12X70X2,44» → {12,70,2440}
create or replace function public.fn_cmp_medidas(p text) returns integer[]
language plpgsql immutable parallel safe set search_path = public as $$
declare t text; m text; v_partes text[]; v numeric[] := '{}'; u text[] := '{}'; x numeric; n int; v_max numeric; r int[] := '{}';
begin
  t := replace(upper(coalesce(p, '')), ',', '.');
  t := regexp_replace(t, '([0-9])\s*(MM|CMS?|MTS?|M)?\s*[X×*]\s*(?=[0-9])', '\1\2X', 'g');
  m := substring(t from '((?:[0-9]+(?:\.[0-9]+)?(?:MM|CMS?|MTS?|M)?X)+[0-9]+(?:\.[0-9]+)?(?:MM|CMS?|MTS?|M)?)');
  if m is null then return null; end if;
  v_partes := string_to_array(m, 'X');
  n := array_length(v_partes, 1);
  if n > 3 then return null; end if;
  for i in 1..n loop
    v := v || substring(v_partes[i] from '^[0-9]+(?:\.[0-9]+)?')::numeric;
    u := u || coalesce(substring(v_partes[i] from '(MM|CM|MT|M)S?$'), '');
  end loop;
  select max(e) into v_max from unnest(v) e;
  -- MDB corta el nombre a 25 letras: «PTA PINO LLANQUIHUE 70X20» es 70X200, no se sabe
  if n = 2 and v[1] between 30 and 130 and v[2] in (2, 20, 21) and t ~ '[0-9]\s*$' then return null; end if;
  for i in 1..n loop
    x := v[i];
    x := case when u[i] = 'MM' then x when u[i] = 'CM' then x * 10 when u[i] in ('M', 'MT') then x * 1000
              when v_max >= 1000 then x                              -- todo en milímetros
              when x < 10 and i = n and x >= 1.5 then x * 1000       -- largo en metros: 2,44
              when n = 2 and v_max >= 150 then x * 10                -- puerta en centímetros: 65X210
              when n = 3 and i = n and x >= 150 then x * 10          -- 15X15X240
              else x end;
    r := r || round(x)::int;
  end loop;
  return (select array_agg(e order by e) from unnest(r) e);
end $$;

-- ¿Son las mismas medidas? Las del más corto tienen que estar en el otro (tolerancia 2,5 %: 2400 y 2440 son lo mismo)
create or replace function public.fn_cmp_medidas_calzan(a integer[], b integer[]) returns boolean
language plpgsql immutable parallel safe as $$
declare c integer[] := a; g integer[] := b; x int; y int; ok boolean;
begin
  if a is null or b is null then return null; end if;
  if array_length(a, 1) > array_length(b, 1) then c := b; g := a; end if;
  foreach x in array c loop
    ok := false;
    foreach y in array g loop if abs(x - y) <= greatest(1, 0.025 * y) then ok := true; exit; end if; end loop;
    if not ok then return false; end if;
  end loop;
  return true;
end $$;

-- Palabras que distinguen un producto (diseño, color, código, contenido); fuera las medidas y lo que se repite en toda puerta
create or replace function public.fn_cmp_palabras(p text) returns text[]
language sql immutable parallel safe set search_path = public as $$
  select coalesce(array_agg(distinct w), '{}')
    from regexp_split_to_table(
           regexp_replace(regexp_replace(translate(upper(coalesce(p, '')), 'ÁÉÍÓÚÜÑ', 'AEIOUUN'),
             '[0-9]+([.,][0-9]+)?\s*(MM|CMS?|MTS?|M)?(\s*[X×*]\s*[0-9]+([.,][0-9]+)?\s*(MM|CMS?|MTS?|M)?)+', ' ', 'g'), -- 45X650X2100
             '([0-9]+)(?:[.,]([0-9]+))?\s*(GR|KG|ML|LT)S?\M', ' \1\2\3 ', 'g'), '[^A-Z0-9]+') w                       -- 370 GR y 370GR; 3.8KG
   where length(w) >= 3 and w !~ '^[0-9]{1,3}$' and w !~ '^X?[0-9]+(MM|CMS?|MTS?|M)$'
     and w not in ('PUERTA','PUERTAS','PTA','PTAS','PIUERTA','INTERIOR','EXTERIOR','INT','EXT','MDF','HDF','PREP','PREPINTADA','PREPINTADO','BASTIDOR','BLANCA','BLANCO','MODELO','MOD','CON','DEL','PARA',
                   'UNID','UNIDAD','VARIAS','VARIOS','MEDIDAS','MODELOS')
$$;

-- Unidades físicas de una línea. MDB factura «1 × 455 PUERTAS ITALIA 220 PUERTAS NAHUELBUTA»: son 675.
create or replace function public.fn_cmp_linea_uds(p_texto text, p_cantidad numeric) returns numeric
language sql immutable parallel safe set search_path = public as $$
  select case
    when t ~ '^\s*(FLETE|TRANSPORTE|DESPACHO|DIFERENCIA|AJUSTE|INTERES)' or t ~ '\mDIFERENCIA\M' then 0
    when coalesce(p_cantidad, 1) = 1 then coalesce((select nullif(sum(replace(m[1], '.', '')::numeric), 0)
           from regexp_matches(t, '([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{2,5})\s*(?:\.-)?\s*(?:PUERTAS?|PTAS?|MAMPARAS?|MARCOS?|CAJAS?|UNIDADES)\M', 'g') m), coalesce(p_cantidad, 0))
    else p_cantidad end
    from (select upper(coalesce(p_texto, '')) t) x
$$;

-- Unidades que bodega anotó como dañadas al recibir: «116 PUERTAS DAÑADAS (ROTAS)» → 116
create or replace function public.fn_cmp_danadas(p text) returns numeric
language sql immutable parallel safe set search_path = public as $$
  select coalesce(sum(replace(m[1], '.', '')::numeric), 0) from regexp_matches(upper(coalesce(p, '')), '([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{1,5})\s+(?:[A-ZÁÉÍÓÚÑ]+\s+){0,3}(?:DA[ÑN]AD|ROT[AO]S?\M|QUEBRAD|TRIZAD)', 'g') m
$$;

-- Parecido entre una línea de factura y un producto de la OC, de 0 a 120. Desde 50 se consideran el mismo.
create or replace function public.fn_cmp_parecido(l_cod text, l_med integer[], l_pal text[], l_precio numeric, l_uds numeric, i_sku text, i_med integer[], i_pal text[], i_costo numeric, i_uds numeric)
returns numeric language plpgsql immutable parallel safe set search_path = public, extensions as $$
declare v numeric := 0; v_med boolean; c text[]; g text[]; x text; y text; n int := 0; v_cod boolean := false;
begin
  -- El código del proveedor es nuestro SKU, o viene escrito en el nombre del producto
  if length(l_cod) >= 3 and (upper(l_cod) = upper(btrim(i_sku)) or upper(l_cod) = any(i_pal)) or upper(btrim(i_sku)) = any(l_pal) then return 120; end if;
  v_med := public.fn_cmp_medidas_calzan(l_med, i_med);
  if v_med is false then return 0; end if;
  if v_med then v := v + 45; end if;
  if coalesce(l_precio, 0) > 0 and coalesce(i_costo, 0) > 0 then
    v := v + case when abs(l_precio - i_costo) <= 0.005 * i_costo + 1 then 30 when abs(l_precio - i_costo) <= 0.03 * i_costo then 20 when abs(l_precio - i_costo) <= 0.15 * i_costo then 8 else 0 end;
  end if;
  if l_uds > 1 and l_uds = i_uds then v := v + 10; end if;
  if cardinality(l_pal) > 0 and cardinality(i_pal) > 0 then
    c := l_pal; g := i_pal;
    if cardinality(l_pal) > cardinality(i_pal) then c := i_pal; g := l_pal; end if;
    foreach x in array c loop
      foreach y in array g loop
        if x = y or (length(x) >= 5 and length(y) >= 5 and (left(x, 5) = left(y, 5) or similarity(x, y) >= 0.5)) then
          n := n + 1; if x = y and x ~ '[0-9]' and x ~ '[A-Z]' then v_cod := true; end if; exit;
        end if;
      end loop;
    end loop;
    v := v + round(35.0 * n / cardinality(c), 1) + case when v_cod then 20 else 0 end;
  end if;
  return v;
end $$;

-- ¿La factura cuenta en otra unidad que la OC (set, caja)? Pasa si el precio es un múltiplo exacto y las unidades caben en lo pedido.
create or replace function public.fn_cmp_factor(l_precio numeric, l_uds numeric, i_costo numeric, i_uds numeric) returns numeric
language plpgsql immutable parallel safe as $$
declare r numeric; k numeric;
begin
  if coalesce(l_precio, 0) <= 0 or coalesce(i_costo, 0) <= 0 or coalesce(l_uds, 0) <= 0 or coalesce(i_uds, 0) <= 0 then return 1; end if;
  r := l_precio / i_costo; k := round(r);
  if k >= 2 and abs(r - k) <= 0.01 * k and l_uds * k <= i_uds * 1.001 then return k; end if;
  r := i_costo / l_precio; k := round(r);
  if k >= 2 and abs(r - k) <= 0.01 * k and mod(l_uds, k) = 0 and l_uds / k <= i_uds * 1.001 then return 1 / k; end if;
  return 1;
end $$;

-- ─── 3. Guardar lo leído (lo llama el agente con la factura ya interpretada) ───

create or replace function public.fn_cmp_dte_guardar(p_libro uuid, p_dte jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare l record; v_refs jsonb := coalesce(p_dte->'refs', '[]'::jsonb); v_oc text; v_suma numeric; v_neto numeric := coalesce((p_dte->>'neto')::numeric, 0); f numeric := 1;
begin
  select id, folio, codigo_sii, rut_proveedor into l from public.libro_compras where id = p_libro;
  if l.id is null then raise exception 'El documento no está en el libro de compras'; end if;
  if ltrim(p_dte->>'folio', '0') is distinct from ltrim(l.folio, '0') or public.fn_rut_norm(p_dte->>'rut') is distinct from public.fn_rut_norm(l.rut_proveedor) or p_dte->>'tipo' is distinct from l.codigo_sii then
    raise exception 'El XML es del documento % % de %, no del folio %', p_dte->>'tipo', p_dte->>'folio', p_dte->>'rut', l.folio;
  end if;
  select r->>'folio' into v_oc from jsonb_array_elements(v_refs) r where r->>'tipo' = '801' order by (public.fn_cmp_oc_citada(r->>'folio') is null), (r->>'n')::int limit 1;
  insert into public.cmp_dte as d (libro_id, estado, intentos, error, leida_at, vence, forma_pago, glosa_pago, neto, refs, oc_texto, oc_citada, guias, notas_ped, corrige)
  values (p_libro, 'leida', 1, null, now(), (p_dte->>'vence')::date, (p_dte->>'forma_pago')::smallint, p_dte->>'glosa_pago', v_neto, v_refs, v_oc, public.fn_cmp_oc_citada(v_oc),
    (select coalesce(array_agg(distinct g), '{}') from jsonb_array_elements(v_refs) r, unnest(public.fn_cmp_docs(r->>'folio')) g where r->>'tipo' in ('52', '50')),
    (select coalesce(array_agg(distinct btrim(r->>'folio')), '{}') from jsonb_array_elements(v_refs) r where r->>'tipo' = '802' and btrim(r->>'folio') <> ''),
    (select coalesce(array_agg(distinct g), '{}') from jsonb_array_elements(v_refs) r, unnest(public.fn_cmp_docs(r->>'folio')) g where r->>'tipo' in ('33', '34', '61') and l.codigo_sii in ('61', '56')))
  on conflict (libro_id) do update set estado = 'leida', intentos = d.intentos + 1, error = null, leida_at = now(), vence = excluded.vence, forma_pago = excluded.forma_pago, glosa_pago = excluded.glosa_pago,
    neto = excluded.neto, refs = excluded.refs, oc_texto = excluded.oc_texto, oc_citada = excluded.oc_citada, guias = excluded.guias, notas_ped = excluded.notas_ped, corrige = excluded.corrige;
  -- El descuento global viene aparte (Codelpa: 19 %): se reparte para comparar precios de verdad
  select sum((x->>'monto')::numeric) into v_suma from jsonb_array_elements(coalesce(p_dte->'lineas', '[]'::jsonb)) x;
  if v_suma > 0 and v_neto > 0 and abs(v_suma - v_neto) > 5 then f := v_neto / v_suma; end if;
  delete from public.cmp_dte_linea where libro_id = p_libro;
  insert into public.cmp_dte_linea (libro_id, n, codigo, nombre, descripcion, cantidad, unidad, precio, monto, neto, uds, precio_neto, medidas, palabras)
  select p_libro, row_number() over (order by (x->>'n')::int, o), nullif(btrim(x->>'codigo'), ''), coalesce(x->>'nombre', ''), x->>'descripcion', (x->>'cantidad')::numeric, x->>'unidad', (x->>'precio')::numeric, m.monto, round(m.monto * f, 2),
         u.uds, case when u.uds > 0 then round(m.monto * f / u.uds, 2) end, public.fn_cmp_medidas(t.txt), public.fn_cmp_palabras(t.txt)
    from jsonb_array_elements(coalesce(p_dte->'lineas', '[]'::jsonb)) with ordinality e(x, o)
    cross join lateral (select btrim(concat_ws(' ', x->>'nombre', x->>'descripcion')) txt) t
    cross join lateral (select coalesce((x->>'monto')::numeric, 0) monto) m
    cross join lateral (select public.fn_cmp_linea_uds(t.txt, (x->>'cantidad')::numeric) uds) u;
end $$;

-- ─── 4. Parear cada línea con su producto de la OC ───

-- Productos de una OC, con sus medidas y palabras ya leídas
create or replace view public.v_cmp_fact_oc_producto with (security_invoker = on) as
select i.id, i.oc_id, nullif(btrim(i.sku), '') sku, i.producto, coalesce(i.cantidad_pedida, 0)::numeric uds, coalesce(i.costo_unitario, 0) costo, public.fn_cmp_medidas(i.producto) medidas, public.fn_cmp_palabras(i.producto) palabras
  from public.oc_items i join public.ordenes_compra o on o.id = i.oc_id and o.tipo_oc = 'Nacional';

-- OC de cada documento: la nota de crédito va a la OC de la factura que corrige
create or replace view public.v_cmp_fact_oc_de with (security_invoker = on) as
select l.id libro_id, coalesce(l.oc_id, c.oc_id) oc_id
  from public.libro_compras l
  left join public.cmp_dte d on d.libro_id = l.id
  left join lateral (select x.oc_id from public.libro_compras x
                      where l.codigo_sii in ('61', '56') and l.oc_id is null and x.oc_id is not null and x.codigo_sii in ('33', '34') and ltrim(x.folio, '0') = any(d.corrige)
                        and public.fn_rut_norm(x.rut_proveedor) = public.fn_rut_norm(l.rut_proveedor) order by x.fecha_emision desc limit 1) c on true
 where coalesce(l.oc_id, c.oc_id) is not null;

-- Códigos de proveedor aprendidos: el mismo código siempre fue a parar al mismo SKU nuestro
create or replace view public.v_cmp_fact_codigo with (security_invoker = on) as
select public.fn_rut_norm(b.rut_proveedor) rut, upper(l.codigo) codigo, min(upper(btrim(i.sku))) sku, count(*)::int veces
  from public.cmp_dte_linea l join public.libro_compras b on b.id = l.libro_id join public.oc_items i on i.id = l.oc_item_id
 where l.oc_puntos >= 60 and length(l.codigo) >= 3 and nullif(btrim(i.sku), '') is not null and i.sku not like 'MANUAL-%'
 group by 1, 2 having count(distinct upper(btrim(i.sku))) = 1;

-- Parea lo que cambió de OC, lo nuevo y las OC editadas. Sin argumento revisa todo; es rápido si no hay nada pendiente.
create or replace function public.fn_cmp_fact_parear(p_libros uuid[] default null) returns integer
language plpgsql security definer set search_path = public, extensions as $$
declare v_ids uuid[]; n int;
begin
  select array_agg(d.libro_id) into v_ids
    from public.cmp_dte d
    left join public.v_cmp_fact_oc_de o on o.libro_id = d.libro_id
    left join public.ordenes_compra oc on oc.id = o.oc_id
   where d.estado = 'leida' and (p_libros is null or d.libro_id = any(p_libros))
     and (d.pareada_oc is distinct from o.oc_id or oc.updated_at > d.pareada_at
          or exists (select 1 from public.cmp_dte_linea l where l.libro_id = d.libro_id and l.oc_item_id is not null and not exists (select 1 from public.oc_items i where i.id = l.oc_item_id)));
  if v_ids is null then return 0; end if;

  -- Si alguien le quitó la OC desde otra pantalla (ficha de la OC, Finanzas), el agente no la vuelve a proponer
  insert into public.cmp_fact_sugerencia (libro_id, oc_id, nivel, estado, motivo, resuelta_at)
  select d.libro_id, d.pareada_oc, 'manual', 'desasociada', 'Se quitó desde otra pantalla', now()
    from public.cmp_dte d join public.libro_compras b on b.id = d.libro_id
   where d.libro_id = any(v_ids) and d.pareada_oc is not null and b.oc_id is null and b.codigo_sii in ('33', '34')
     and exists (select 1 from public.ordenes_compra x where x.id = d.pareada_oc)
     and not exists (select 1 from public.cmp_fact_sugerencia s where s.libro_id = d.libro_id and s.oc_id = d.pareada_oc and s.estado in ('desasociada', 'descartada'));

  with lin as (
    select l.*, o.oc_id, public.fn_rut_norm(b.rut_proveedor) rut from public.cmp_dte_linea l join public.v_cmp_fact_oc_de o on o.libro_id = l.libro_id join public.libro_compras b on b.id = l.libro_id
     where l.libro_id = any(v_ids) and l.uds > 0 and not (l.cantidad = 1 and l.uds > 1 and l.medidas is null) -- «1.580 puertas varios modelos» no es un producto
  ), prod as materialized (
    select * from public.v_cmp_fact_oc_producto where oc_id in (select oc_id from lin)
  ), cod as materialized (
    select * from public.v_cmp_fact_codigo
  ), mejor as materialized (
    select distinct on (l.libro_id, l.n) l.libro_id, l.n, l.oc_id, l.codigo, l.palabras, l.uds, l.precio_neto, p.id item, p.uds item_uds, s.pts
      from lin l join prod p on p.oc_id = l.oc_id
      left join cod c on c.rut = l.rut and c.codigo = upper(l.codigo)
      cross join lateral (select case when c.sku = upper(p.sku) then 120 else public.fn_cmp_parecido(l.codigo, l.medidas, l.palabras, l.precio_neto, l.uds, p.sku, p.medidas, p.palabras, p.costo, p.uds) end pts) s
     order by l.libro_id, l.n, s.pts desc, abs(p.uds - l.uds), p.id
  ), orden as (
    -- Dos líneas de la misma factura en el mismo producto y pasadas de lo pedido: una de las dos es otro producto
    select m.*, m.pts >= 50 and sum(m.uds) over (partition by m.libro_id, m.item) > m.item_uds * 1.02 and row_number() over (partition by m.libro_id, m.item order by m.pts desc, m.n) > 1 repetida from mejor m
  ), otra as (
    select distinct on (o.libro_id, o.n) o.libro_id, o.n, p.id item, s.pts
      from orden o join prod p on p.oc_id = o.oc_id and not exists (select 1 from mejor x where x.libro_id = o.libro_id and x.item = p.id and x.pts >= 50)
      cross join lateral (select public.fn_cmp_parecido(o.codigo, null, o.palabras, o.precio_neto, o.uds, p.sku, null, p.palabras, p.costo, p.uds) pts) s
     where o.repetida and s.pts >= 50 order by o.libro_id, o.n, s.pts desc, p.id
  ), precio as (
    -- Sin parecido suficiente, pero su precio es el de un solo producto de la OC
    select m.libro_id, m.n, min(p.id) item, count(*) c, min(p.id) filter (where abs(p.costo - m.precio_neto) <= 1) exacto, count(*) filter (where abs(p.costo - m.precio_neto) <= 1) c1
      from mejor m join prod p on p.oc_id = m.oc_id and m.precio_neto > 0 and abs(p.costo - m.precio_neto) <= 0.005 * p.costo + 1 where m.pts < 50 group by 1, 2
  ), final as (
    select o.libro_id, o.n, case when t.item is not null then t.item when o.pts >= 50 then o.item when r.c1 = 1 then r.exacto when r.c = 1 then r.item end item,
           case when t.item is not null then t.pts when o.pts >= 50 then o.pts when r.c1 = 1 or r.c = 1 then 50 end pts, o.precio_neto, o.uds
      from orden o left join otra t on t.libro_id = o.libro_id and t.n = o.n left join precio r on r.libro_id = o.libro_id and r.n = o.n
  )
  update public.cmp_dte_linea l set oc_item_id = f.item, oc_puntos = f.pts, oc_factor = coalesce(public.fn_cmp_factor(f.precio_neto, f.uds, p.costo, p.uds), 1)
    from public.cmp_dte_linea b left join final f on f.libro_id = b.libro_id and f.n = b.n left join prod p on p.id = f.item
   where b.libro_id = any(v_ids) and l.libro_id = b.libro_id and l.n = b.n;

  -- La guía manda: si lo pareado no vino en su recepción y ahí hay un solo producto sin factura, con las mismas unidades y el mismo precio, es ese
  -- (MDB facturó «MAMPARA 3 LUCES 30X200» y la OC dice 35X200)
  with rec as materialized (
    select d.libro_id, ri.oc_item_id, sum(ri.cantidad) uds from public.cmp_dte d join public.libro_compras b on b.id = d.libro_id
      join public.recepciones r on r.oc_id = b.oc_id and r.tipo in ('guia', 'guia_factura') and public.fn_cmp_docs(r.numero_doc) && (d.guias || public.fn_cmp_docs(b.folio)) join public.recepciones_items ri on ri.recepcion_id = r.id
     where d.libro_id = any(v_ids) group by 1, 2 having sum(ri.cantidad) > 0
  ), c as (
    select l.libro_id, l.n, min(r.oc_item_id) item, count(*) k from public.cmp_dte_linea l join rec r on r.libro_id = l.libro_id and r.uds = l.uds join public.oc_items i on i.id = r.oc_item_id and abs(i.costo_unitario - l.precio_neto) <= 1
     where not exists (select 1 from rec x where x.libro_id = l.libro_id and x.oc_item_id = l.oc_item_id) and not exists (select 1 from public.cmp_dte_linea x where x.libro_id = l.libro_id and x.oc_item_id = r.oc_item_id) group by 1, 2
  )
  update public.cmp_dte_linea l set oc_item_id = c.item, oc_puntos = 110, oc_factor = 1 from c where c.k = 1 and l.libro_id = c.libro_id and l.n = c.n and not exists (select 1 from c c2 where c2.libro_id = c.libro_id and c2.item = c.item and c2.n <> c.n);

  update public.cmp_dte d set pareada_oc = (select o.oc_id from public.v_cmp_fact_oc_de o where o.libro_id = d.libro_id), pareada_at = now() where d.libro_id = any(v_ids);
  get diagnostics n = row_count;
  return n;
end $$;

-- ─── 5. Factura ↔ guía ↔ OC ───

-- Documentos de los proveedores que tienen OC nacionales, con lo que dice su XML
create or replace view public.v_cmp_fact_doc with (security_invoker = on) as
with prov as (
  select public.fn_rut_norm(p.rut) rut, min(o.fecha_creacion) primera_oc, (array_agg(p.id order by o.fecha_creacion desc, p.id))[1] proveedor_id, (array_agg(p.nombre order by o.fecha_creacion desc, p.id))[1] proveedor
    from public.ordenes_compra o join public.proveedores p on p.id = o.proveedor_id
   where o.tipo_oc = 'Nacional' and o.estado <> 'Borrador' and public.fn_rut_norm(p.rut) is not null group by 1
), base as materialized (
  select l.id libro_id, l.id_bsale, l.folio, l.codigo_sii tipo, l.fecha_emision fecha, public.fn_rut_norm(l.rut_proveedor) rut, l.razon_social, coalesce(l.monto_neto, 0) + coalesce(l.monto_exento, 0) neto,
         coalesce(l.monto_total, 0) total, l.oc_id oc_libro, l.oc_match, l.url_pdf,
         d.estado lectura, d.vence, d.oc_texto, d.oc_citada, (d.oc_citada is null and d.oc_texto ~ '[0-9]{5,}') is true oc_antigua, coalesce(d.guias, '{}') guias, coalesce(d.notas_ped, '{}') notas_ped, coalesce(d.corrige, '{}') corrige, d.bsale_at
    from public.libro_compras l left join public.cmp_dte d on d.libro_id = l.id
   where l.codigo_sii in ('33', '34', '56', '61') and coalesce(l.anulado, false) = false and l.fecha_emision >= date '2026-01-01'
), nota as (
  select b.rut, c folio, sum(b.neto) neto, sum(b.total) total, array_agg(b.folio) folios from base b, unnest(b.corrige) c where b.tipo = '61' group by 1, 2
)
select b.libro_id, b.id_bsale, b.folio, b.tipo, b.fecha, b.vence, b.rut, coalesce(po.nombre, p.proveedor, b.razon_social) proveedor, coalesce(po.id, p.proveedor_id) proveedor_id, p.primera_oc, b.neto, b.total,
       de.oc_id, b.oc_match, b.url_pdf, b.lectura, b.oc_texto, b.oc_citada, b.guias, b.notas_ped, b.corrige, b.bsale_at,
       x.uds, coalesce(x.n, 0)::int n_lineas, coalesce(x.englobada, false) englobada, coalesce(n.neto, 0) nc_neto, coalesce(n.total, 0) nc_total, n.folios nc_folios, (n.neto >= b.neto * 0.99) is true anulada,
       -- Pedida antes de que el ERP tuviera OC: es más antigua que la primera, cita un número antiguo (104368) o comparte nota de pedido con una así
       (de.oc_id is null and (b.fecha < p.primera_oc or b.oc_antigua
         or exists (select 1 from base a where a.rut = b.rut and a.notas_ped && b.notas_ped and (a.fecha < p.primera_oc or a.oc_antigua)))) previa
  from base b
  left join prov p on p.rut = b.rut
  left join public.v_cmp_fact_oc_de de on de.libro_id = b.libro_id
  left join public.ordenes_compra oc on oc.id = de.oc_id
  left join public.proveedores po on po.id = oc.proveedor_id
  left join nota n on n.rut = b.rut and n.folio = ltrim(b.folio, '0') and b.tipo in ('33', '34')
  left join lateral (select sum(l.uds) uds, count(*) n, bool_or(l.cantidad = 1 and l.uds > 1) englobada from public.cmp_dte_linea l where l.libro_id = b.libro_id) x on true
 where (p.rut is not null or de.oc_id is not null) and (oc.id is null or oc.tipo_oc = 'Nacional');
comment on view public.v_cmp_fact_doc is 'Facturas y notas de proveedores con OC nacionales, con lo leído de su XML. englobada = trae las unidades en el texto; previa = pedida antes de que el ERP tuviera OC; anulada = una nota de crédito la deja en cero.';

-- Cuánto se debe de cada factura. La nota de crédito se descuenta de la factura que corrige: v_estado_factura las reparte por fecha entre todas
-- las del proveedor, y a MDB le deja 106 millones «por pagar» de una factura anulada. Diferencias de hasta $100 son redondeo.
create or replace view public.v_cmp_fact_saldo with (security_invoker = on) as
select d.libro_id, d.oc_id, d.rut, d.folio, d.fecha, d.total, d.anulada, x.pagado, d.nc_total, x.saldo,
       case when x.saldo = 0 and x.pagado = 0 then 'compensada_nc' when x.saldo = 0 then 'pagada' when p.libro_id is not null then 'por_conciliar' when x.pagado > 0 then 'parcial' else 'sin_pagar' end pago,
       p.fecha pago_fecha, p.monto pago_monto, p.folios pago_folios, p.como pago_como, p.n_transf pago_transf, p.bruto pago_bruto
  from public.v_cmp_fact_doc d
  left join public.v_estado_factura e on e.factura_id = d.libro_id
  left join public.cmp_fact_pago p on p.libro_id = d.libro_id
  cross join lateral (select coalesce(e.pagado_banco, 0) + coalesce(e.pagado_tc, 0) pagado, case when d.total - d.nc_total - coalesce(e.pagado_banco, 0) - coalesce(e.pagado_tc, 0) <= 100 then 0 else d.total - d.nc_total - coalesce(e.pagado_banco, 0) - coalesce(e.pagado_tc, 0) end saldo) x
 where d.tipo in ('33', '34');
comment on view public.v_cmp_fact_saldo is 'Saldo de cada factura de proveedores con OC (28-12-2026). por_conciliar = el banco ya la pagó y falta asociar el pago en Finanzas.';

-- Lo recibido por número de documento. origen logistica = está en Logística y no llegó a la OC en Compras. danadas = lo que bodega anotó como roto.
create or replace view public.v_cmp_fact_recibido with (security_invoker = on) as
select 'compras'::text origen, r.id rec_id, r.oc_id, public.fn_rut_norm(p.rut) rut, p.nombre proveedor, r.fecha, r.numero_doc, public.fn_cmp_docs(r.numero_doc) docs, coalesce(x.uds, 0) uds, x.valor, public.fn_cmp_danadas(lg.notas) danadas
  from public.recepciones r
  join public.ordenes_compra o on o.id = r.oc_id and o.tipo_oc = 'Nacional'
  left join public.proveedores p on p.id = o.proveedor_id
  left join public.log_recepciones lg on lg.id = r.log_recepcion_id
  left join lateral (select sum(i.cantidad) uds, sum(i.cantidad * oi.costo_unitario) valor from public.recepciones_items i left join public.oc_items oi on oi.id = i.oc_item_id where i.recepcion_id = r.id) x on true
 where r.tipo in ('guia', 'guia_factura')
union all
(select distinct on (g.numero_documento, g.proveedor) 'logistica', g.id::text, nullif(btrim(g.orden_compra), ''), public.fn_rut_norm(p.rut), g.proveedor, g.fecha_recepcion, g.numero_documento, public.fn_cmp_docs(g.numero_documento),
        coalesce((select sum(coalesce(i.cantidad_recibida, i.cantidad)) from public.log_recepcion_items i where i.recepcion_id = g.id), g.cantidad_total, 0), null::numeric, public.fn_cmp_danadas(g.notas)
   from public.log_recepciones g
   left join public.ordenes_compra o on o.id = nullif(btrim(g.orden_compra), '')
   left join public.proveedores p on p.id = o.proveedor_id
  where g.tipo_recepcion = 'proveedor_nacional' and g.estado = 'completado' and g.compras_recepcion_id is null and not exists (select 1 from public.recepciones r where r.log_recepcion_id = g.id)
  order by g.numero_documento, g.proveedor, g.created_at);

-- Cada producto de la OC: pedido, recibido y facturado. Si el proveedor factura por set, lo pedido se lleva a sets.
create or replace view public.v_cmp_fact_oc_item with (security_invoker = on) as
with f as (
  -- La nota de crédito devuelve unidades solo si viene al precio del producto; si no, es una rebaja de precio
  select l.oc_item_id, max(l.oc_factor) factor, sum(case when b.codigo_sii = '61' then case when x.rebaja then 0 else -l.uds end when b.codigo_sii = '56' then 0 else l.uds end) uds,
         sum(case when b.codigo_sii = '61' then -l.neto else l.neto end) neto,
         sum(case when b.codigo_sii in ('33', '34') then l.neto - l.uds * l.oc_factor * it.costo_unitario when b.codigo_sii = '61' and x.rebaja then -l.neto else 0 end) sobre
    from public.cmp_dte_linea l
    join public.cmp_dte d on d.libro_id = l.libro_id and d.pareada_oc is not null
    join public.libro_compras b on b.id = l.libro_id and coalesce(b.anulado, false) = false
    join public.oc_items it on it.id = l.oc_item_id
    cross join lateral (select l.precio_neto < 0.5 * it.costo_unitario rebaja) x
   group by 1
), r as (
  select ri.oc_item_id, sum(ri.cantidad) uds from public.recepciones_items ri join public.recepciones r on r.id = ri.recepcion_id and r.tipo in ('guia', 'guia_factura') group by 1
)
select i.oc_id, i.id oc_item_id, nullif(btrim(i.sku), '') sku, i.producto, coalesce(f.factor, 1) factor, coalesce(i.cantidad_pedida, 0) / coalesce(f.factor, 1) uds_ped, coalesce(i.costo_unitario, 0) * coalesce(f.factor, 1) costo,
       coalesce(r.uds, 0) uds_rec, coalesce(f.uds, 0) uds_fact, coalesce(f.neto, 0) neto_fact, coalesce(f.sobre, 0) sobreprecio
  from public.oc_items i
  join public.ordenes_compra o on o.id = i.oc_id and o.tipo_oc = 'Nacional'
  left join r on r.oc_item_id = i.id
  left join f on f.oc_item_id = i.id;

-- Cada OC: pedido, recibido y facturado, en unidades y en plata
create or replace view public.v_cmp_fact_oc with (security_invoker = on) as
with doc as materialized (
  select d.* from public.v_cmp_fact_doc d where d.oc_id is not null and not d.anulada
), nota_uds as (
  select l.libro_id, sum(case when it.id is null or l.precio_neto >= 0.5 * it.costo_unitario then l.uds else 0 end) uds
    from public.cmp_dte_linea l join doc d on d.libro_id = l.libro_id and d.tipo = '61' left join public.oc_items it on it.id = l.oc_item_id group by 1
), fac as (
  select d.oc_id, count(*) filter (where d.tipo in ('33', '34')) n_facturas, count(*) filter (where d.tipo in ('33', '34') and d.lectura is distinct from 'leida') n_sin_leer,
         sum(case when d.tipo in ('33', '34') then d.uds when d.tipo = '61' then -coalesce(n.uds, 0) else 0 end) uds, sum(case when d.tipo = '61' then -d.neto else d.neto end) neto,
         min(d.fecha) filter (where d.tipo in ('33', '34')) primera, max(d.fecha) filter (where d.tipo in ('33', '34')) ultima, bool_or(d.englobada) englobada,
         count(*) filter (where s.pago in ('pagada', 'compensada_nc', 'por_conciliar')) n_pagadas, sum(s.saldo) filter (where s.pago in ('sin_pagar', 'parcial')) por_pagar
    from doc d left join nota_uds n on n.libro_id = d.libro_id left join public.v_cmp_fact_saldo s on s.libro_id = d.libro_id group by 1
), cu as (
  select oc_id, count(*) n, sum(monto) monto from public.pagos where estado <> 'Pagado' group by 1
), rec as (
  select oc_id, count(*) n_envios, sum(uds) uds, min(fecha) primera, max(fecha) ultima from public.v_cmp_fact_recibido where origen = 'compras' group by 1
), it as (
  select oc_id, sum(uds_ped) uds_ped, sum(uds_ped * costo) neto, sum(uds_fact) uds_pareadas, sum(greatest(uds_fact - uds_rec, 0)) mas_fact, sum(greatest(uds_rec - uds_fact, 0)) mas_rec,
         sum(greatest(uds_fact - uds_rec, 0) * costo) mas_fact_neto, sum(greatest(uds_rec - uds_fact, 0) * costo) mas_rec_neto, sum(uds_rec * costo) neto_rec, sum(greatest(uds_ped - uds_rec, 0) * costo) por_recibir_neto, sum(greatest(uds_ped - uds_rec, 0)) por_recibir, sum(sobreprecio) sobreprecio
    from public.v_cmp_fact_oc_item group by 1
), b as (
  select o.id oc_id, o.estado, o.fecha_creacion fecha, o.fecha_estimada, pv.id proveedor_id, pv.nombre proveedor, public.fn_rut_norm(pv.rut) rut, coalesce(o.total_neto, 0) neto_oc, coalesce(o.total_clp, 0) total_oc,
         coalesce(it.uds_ped, 0) uds_ped, coalesce(rec.uds, 0) uds_rec, coalesce(fac.uds, 0) uds_fact, coalesce(fac.neto, 0) neto_fact, coalesce(rec.n_envios, 0)::int n_envios, coalesce(fac.n_facturas, 0)::int n_facturas,
         coalesce(fac.n_sin_leer, 0)::int n_sin_leer, coalesce(fac.n_pagadas, 0)::int n_pagadas, coalesce(fac.por_pagar, 0) por_pagar, coalesce(cu.n, 0)::int cuotas_pend, coalesce(cu.monto, 0) cuotas_monto, coalesce(fac.englobada, false) englobada, rec.primera primera_rec, rec.ultima ultima_rec, fac.primera primera_fact, fac.ultima ultima_fact,
         o.estado in ('Recibida OK', 'Cerrada') cerrada, coalesce(o.recepcion_cuadrada, true) rec_cuadrada, coalesce(it.sobreprecio, 0) sobreprecio,
         coalesce(it.uds_pareadas, 0) uds_pareadas, coalesce(it.neto_rec, 0) neto_rec, it.mas_fact, it.mas_rec, it.mas_fact_neto, it.mas_rec_neto, it.por_recibir por_recibir_uds, it.por_recibir_neto
    from public.ordenes_compra o left join public.proveedores pv on pv.id = o.proveedor_id left join fac on fac.oc_id = o.id left join rec on rec.oc_id = o.id left join it on it.oc_id = o.id left join cu on cu.oc_id = o.id
   where o.tipo_oc = 'Nacional' and o.deleted_at is null and o.estado not in ('Borrador', 'Anulada', 'Rechazada', 'Dividida', 'Fusionada')
), q as (
select b.oc_id, b.estado, b.fecha, b.fecha_estimada, b.proveedor_id, b.proveedor, b.rut, b.neto_oc, b.total_oc, b.uds_ped, b.uds_rec, b.uds_fact, b.neto_rec, b.neto_fact, b.n_envios, b.n_facturas, b.n_sin_leer, b.englobada, c.por_plata,
       b.primera_rec, b.ultima_rec, b.primera_fact, b.ultima_fact, b.cerrada, case when b.cerrada then 0 else b.por_recibir_uds end por_recibir, case when b.cerrada then 0 else b.por_recibir_neto end por_recibir_neto,
       d.fact_sin_rec, case when d.fact_sin_rec = 0 then 0 when c.por_plata then round(b.neto_fact - b.neto_rec) when c.detalle and b.mas_fact_neto > b.mas_rec_neto then b.mas_fact_neto - b.mas_rec_neto else round(d.fact_sin_rec * b.neto_fact / nullif(b.uds_fact, 0)) end fact_sin_rec_neto,
       d.rec_sin_fact, case when d.rec_sin_fact = 0 then 0 when c.por_plata then round(b.neto_rec - b.neto_fact) when c.detalle and b.mas_rec_neto > b.mas_fact_neto then b.mas_rec_neto - b.mas_fact_neto else round(d.rec_sin_fact * b.neto_rec / nullif(b.uds_rec, 0)) end rec_sin_fact_neto,
       case when c.detalle then least(b.mas_fact, b.mas_rec) else 0 end cruzadas, case when c.detalle and d.fact_sin_rec > 0 then b.mas_fact else d.fact_sin_rec end por_repartir, c.detalle, b.sobreprecio, b.n_pagadas, b.por_pagar, b.cuotas_pend, b.cuotas_monto, b.rec_cuadrada,
       case when b.n_facturas = 0 then 'sin_facturas'
            when d.fact_sin_rec > 0 then 'facturado_de_mas'
            when d.rec_sin_fact > 0 then 'por_facturar'
            when b.uds_rec < b.uds_ped and not b.cerrada then 'en_curso'
            else 'cuadrada' end situacion
  from b
  -- Producto a producto solo si todo lo facturado se pudo parear. Si una factura viene englobada o sin XML, sus unidades no son confiables y manda la plata (1 % de tolerancia).
  cross join lateral (select (b.englobada or b.n_sin_leer > 0) por_plata, (not b.englobada and b.n_sin_leer = 0 and b.uds_fact > 0 and b.uds_pareadas = b.uds_fact) detalle, b.neto_oc / nullif(b.uds_ped, 0) medio) c
  cross join lateral (select case when not c.por_plata then greatest(b.uds_fact - b.uds_rec, 0) when b.neto_fact > b.neto_rec * 1.01 + 1000 then greatest(round((b.neto_fact - b.neto_rec) / nullif(c.medio, 0)), 1) else 0 end fact_sin_rec,
                             case when not c.por_plata or b.n_facturas = 0 then greatest(b.uds_rec - b.uds_fact, 0) when b.neto_fact < b.neto_rec * 0.99 - 1000 then greatest(round((b.neto_rec - b.neto_fact) / nullif(c.medio, 0)), 1) else 0 end rec_sin_fact) d
)
select q.*, (q.n_facturas > 0 and q.n_pagadas = q.n_facturas and (q.neto_fact >= 0.99 * q.neto_oc or (q.cerrada and q.situacion = 'cuadrada'))) pagada, -- no queda nada por facturar y el banco ya pagó todo
       -- Recibida, facturada y pagada, sin diferencias de cantidad ni de precio, y sigue abierta
       (q.estado = 'Recibida OK' and q.rec_cuadrada and q.situacion = 'cuadrada' and q.n_pagadas = q.n_facturas and q.sobreprecio <= 20000) lista_cerrar
  from q;
comment on view public.v_cmp_fact_oc is 'Conciliación de cada OC nacional: pedido, recibido y facturado (28-12-2026). fact_sin_rec = facturado y no recibido; rec_sin_fact = recibido y no facturado; cruzadas = unidades que calzan en total pero no por producto; por_plata = se comparó por monto y las unidades son estimadas.';

-- Cada factura: su OC, su envío y si lo que cobra está recibido
create or replace view public.v_cmp_fact_factura with (security_invoker = on) as
with f as materialized (
  select d.*, d.guias || public.fn_cmp_docs(d.folio) docs from public.v_cmp_fact_doc d
   where d.tipo in ('33', '34') and not d.anulada and (not d.previa or exists (select 1 from public.cmp_fact_sugerencia s where s.libro_id = d.libro_id and s.estado = 'pendiente'))
), rec as materialized (
  select * from public.v_cmp_fact_recibido
), cmp as (
  -- Por su guía o, si no aparece, por el folio de la factura
  select distinct on (f.libro_id) f.libro_id, x.* from f cross join lateral (
    select v.via, sum(r.uds) uds, sum(r.danadas) danadas, min(r.fecha) fecha, array_agg(distinct r.oc_id) ocs, array_agg(distinct r.rec_id) rec_ids, bool_or(cardinality(r.docs) > 1) compartida
      from (values (1, 'guia', f.guias), (2, 'folio', public.fn_cmp_docs(f.folio))) v(o, via, docs)
      join rec r on r.origen = 'compras' and r.rut = f.rut and r.docs && v.docs and r.fecha between f.fecha - 120 and f.fecha + 180
     group by v.o, v.via having sum(r.uds) > 0) x
   order by f.libro_id, x.via desc
), log as (
  select f.libro_id, sum(r.uds) uds, min(r.fecha) fecha, (array_agg(r.oc_id))[1] oc_id from f join rec r on r.origen = 'logistica' and r.docs && f.docs and r.fecha between f.fecha - 60 and f.fecha + 120
     and (r.rut = f.rut or (r.rut is null and extensions.similarity(upper(r.proveedor), upper(f.proveedor)) >= 0.35)) group by 1
), bs as (
  -- Las guías de otros proveedores pueden tener el mismo número: se exige el nombre o productos de la OC
  select f.libro_id, count(*) filter (where not x.ajuste) n, sum(b.uds) filter (where not x.ajuste) uds, min(b.fecha) fecha, (array_agg(b.sucursal order by b.fecha))[1] sucursal
    from f join public.cmp_bsale_recepcion b on b.doc = any(f.docs) and b.fecha between f.fecha - 60 and f.fecha + 120
    cross join lateral (select b.nota ~* '(AJUSTE|ERROR|CORREC)' ajuste) x
   where extensions.similarity(upper(b.nota), upper(f.proveedor)) >= 0.3 or x.ajuste or b.nota !~ '[A-Za-z]{4}'
      or exists (select 1 from jsonb_array_elements(b.detalle) e join public.oc_items i on i.oc_id = f.oc_id and upper(btrim(i.sku)) = upper(btrim(e->>'sku')))
   group by 1
), j as (
  select f.*, o.estado oc_estado, o.por_repartir oc_falta, o.uds_rec oc_uds_rec, o.uds_fact oc_uds_fact, o.uds_ped oc_uds_ped, coalesce(o.por_plata, false) por_plata, case when o.detalle and o.cruzadas = 0 then o.fact_sin_rec end oc_falta_exacta, o.fact_sin_rec_neto oc_falta_neto, o.neto_rec oc_neto_rec,
         case when f.lectura = 'leida' then f.uds else round(f.neto * o.uds_ped / nullif(o.neto_oc, 0)) end uds_e,
         case when cmp.ocs is null or f.oc_id is null or f.oc_id = any(cmp.ocs) then cmp.uds end cmp_uds, cmp.via, cmp.fecha cmp_fecha, cmp.ocs cmp_ocs, cmp.rec_ids, cmp.compartida, cmp.danadas,
         log.uds log_uds, log.fecha log_fecha, log.oc_id log_oc, bs.uds bs_uds, bs.n bs_n, bs.fecha bs_fecha, bs.sucursal bs_sucursal
    from f left join public.v_cmp_fact_oc o on o.oc_id = f.oc_id left join cmp on cmp.libro_id = f.libro_id left join log on log.libro_id = f.libro_id left join bs on bs.libro_id = f.libro_id
), k as (
  -- Lo que falta en la OC se carga a la factura que lo explica: 1) la que está en BSALE o Logística y no en la OC, 2) la que llegó con menos, 3) la que no tiene recepción, de la más nueva a la más antigua
  select j.*, case when j.cmp_uds is null and coalesce(j.log_uds, 0) + coalesce(j.bs_uds, 0) > 0 then 1 when j.cmp_uds is not null and not coalesce(j.compartida, false) then 2 else 3 end orden,
         case when j.cmp_uds is not null and not coalesce(j.compartida, false) then greatest(j.uds_e - j.cmp_uds, 0) else coalesce(j.uds_e, 0) end tope from j
), m as (
  select k.*, coalesce(sum(k.tope) over (partition by k.oc_id order by k.orden, k.fecha desc, k.folio desc rows between unbounded preceding and 1 preceding), 0) antes from k
), n as (
  -- Si la OC se compara por monto, un resto bajo la tolerancia (1 %) no es una falta
  select m.*, case when m.oc_id is not null and m.por_plata and x.resto * m.neto / nullif(m.uds_e, 0) <= 0.01 * m.oc_neto_rec + 1000 then 0 when m.oc_id is not null then x.resto when m.cmp_uds is not null then m.tope end falta
    from m cross join lateral (select least(m.tope, greatest(coalesce(m.oc_falta, 0) - m.antes, 0)) resto) x
), v as (
select n.libro_id, n.id_bsale, n.folio, n.tipo, n.fecha, n.vence, n.rut, n.proveedor, n.proveedor_id, n.neto, n.total, n.oc_id, n.oc_match, n.oc_estado, n.url_pdf, n.lectura, n.oc_texto, n.oc_citada, n.guias, n.notas_ped,
       n.uds, n.n_lineas, n.englobada, n.nc_neto, n.nc_total, n.nc_folios, n.via, least(coalesce(n.danadas, 0), coalesce(n.falta, 0)) danadas, n.cmp_uds, n.cmp_fecha, n.cmp_ocs, n.rec_ids, coalesce(n.compartida, false) compartida, n.log_uds, n.log_fecha, n.log_oc, n.bs_uds, n.bs_n, n.bs_fecha, n.bs_sucursal, n.oc_uds_ped, n.oc_uds_rec, n.oc_uds_fact,
       -- Si esta factura explica sola lo que falta en la OC, vale lo que valen esos productos; si no, el promedio de la factura
       (case when n.oc_id is not null and n.lectura = 'leida' and n.rec_ids is not null and not n.englobada and not coalesce(n.compartida, false) then
         (select count(*) from (select coalesce(l.oc_item_id, '?' || l.n) it, sum(l.uds) u, max(l.oc_factor) k from public.cmp_dte_linea l where l.libro_id = n.libro_id and l.uds > 0 group by 1) a
            full join (select ri.oc_item_id it, sum(ri.cantidad) u from public.recepciones_items ri where ri.recepcion_id = any(n.rec_ids) group by 1 having sum(ri.cantidad) > 0) b on b.it = a.it
           where a.u is distinct from b.u and a.u * a.k is distinct from b.u) end)::int difs,
       n.falta, case when n.falta > 0 and n.falta = n.oc_falta_exacta then least(round(n.oc_falta_neto), n.neto) else round(coalesce(n.falta, 0) * n.neto / nullif(n.uds_e, 0)) end falta_neto, n.por_plata, c.calce_producto, c.calce_precio, coalesce(c.sobreprecio, 0) sobreprecio, n.bsale_at,
       -- Guía mal digitada: en la OC hay un envío que ninguna factura cita y que cambia en un solo dígito
       case when n.cmp_uds is null and n.oc_id is not null then (select r.numero_doc from rec r, unnest(n.guias) g, unnest(r.docs) d
           where r.origen = 'compras' and r.oc_id = n.oc_id and length(g) = length(d) and length(g) >= 4 and (select count(*) from generate_series(1, length(g)) k where substr(g, k, 1) <> substr(d, k, 1)) = 1
             and not exists (select 1 from f x where x.oc_id = n.oc_id and d = any(x.docs)) limit 1) end guia_parecida,
       case when n.oc_id is null then 'sin_oc'
            when n.uds = 0 then 'ajuste'
            when n.falta = 0 then 'recibida'
            when coalesce(n.log_uds, 0) + coalesce(n.bs_uds, 0) > 0 and n.cmp_uds is null then 'por_registrar'
            when n.falta < n.uds_e then 'parcial'
            else 'sin_recepcion' end recepcion,
       e.saldo, e.pagado, e.pago, e.pago_fecha, e.pago_monto, e.pago_folios, e.pago_transf, e.pago_bruto, s.sug_id, s.sug_oc, s.sug_nivel, s.sug_evidencia,
       exists (select 1 from public.cmp_fact_gestion g where g.clave = 'falta|' || n.libro_id and g.resultado = 'aceptado') falta_aceptada, exists (select 1 from public.cmp_fact_gestion g where g.clave = 'precio|' || n.libro_id and g.resultado = 'aceptado') precio_aceptado
  from n
  left join public.v_cmp_fact_saldo e on e.libro_id = n.libro_id
  left join lateral (
    -- Qué parte de la factura está en la OC, y cuánto cobra sobre sus precios
    select sum(l.neto) filter (where l.oc_item_id is not null) / nullif(sum(l.neto), 0) calce_producto, sum(l.neto) filter (where abs(l.neto - l.uds * l.oc_factor * i.costo_unitario) <= 0.005 * l.neto + 1) / nullif(sum(l.neto), 0) calce_precio,
           round(sum(l.neto - l.uds * l.oc_factor * i.costo_unitario) filter (where i.id is not null)) sobreprecio
      from public.cmp_dte_linea l left join public.oc_items i on i.id = l.oc_item_id where l.libro_id = n.libro_id and l.uds > 0 and n.oc_id is not null) c on true
  left join lateral (select g.id sug_id, g.oc_id sug_oc, g.nivel sug_nivel, g.evidencia sug_evidencia from public.cmp_fact_sugerencia g where g.libro_id = n.libro_id and g.estado = 'pendiente' limit 1) s on true
)
-- Hasta cuánto se puede pagar: lo que está recibido en la OC, al precio de la OC. Lo que alguien aceptó (una rotura, un precio) no descuenta.
select v.*, y.pagable, case when v.pago in ('pagada', 'compensada_nc') then 'pagada' when v.pago = 'por_conciliar' then 'por_conciliar' when v.oc_id is null then 'sin_oc'
            when v.oc_estado in ('Pend. Dir. Negocios', 'Proyectar costeo', 'Pend. Dir. Finanzas') then 'sin_aprobar'
            when y.pagable >= v.saldo - greatest(1000, 0.005 * v.saldo) then 'pagar' when v.recepcion = 'por_registrar' then 'registrar' when y.pagable > 1000 then 'parcial' else 'esperar' end veredicto
  from v
  cross join lateral (select case when v.oc_id is null or v.pago not in ('sin_pagar', 'parcial') then 0 else greatest(least(v.saldo, round(v.total - v.nc_total - v.pagado
                - (case when v.falta_aceptada then 0 else coalesce(v.falta_neto, 0) end + case when v.precio_aceptado or v.englobada or v.sobreprecio - v.nc_neto <= greatest(20000, 0.005 * v.neto) then 0 else v.sobreprecio - v.nc_neto end) * v.total / nullif(v.neto, 0))), 0) end pagable) y;
comment on view public.v_cmp_fact_factura is 'Facturas de proveedores con OC y su recepción (28-12-2026). falta = unidades cobradas que no están recibidas en la OC. recepcion: recibida, parcial, sin_recepcion, por_registrar (está en BSALE o Logística y no en la OC), ajuste (sin unidades), sin_oc. uds nulas = el documento no trae XML. pagable = monto con IVA respaldado por lo recibido. difs = productos cuya cantidad en la factura no es la que llegó con su guía. veredicto: pagar, parcial, esperar, registrar (llegó y falta registrarla), sin_aprobar, por_conciliar (el banco ya la pagó), pagada, sin_oc.';

-- ─── 6. El agente: a qué OC va cada factura ───

-- Todas las OC posibles de cada factura, con puntos y con la explicación. No mira la OC que ya tenga asociada.
--   Quién lo dice (identidad): la OC que cita, la guía recibida en la OC, la nota de pedido ya conocida, el folio registrado en la recepción.
--   Qué dice (contenido): productos, precios, unidades y si cabe en lo que queda por facturar.
--   alta  = una fuente de identidad y el contenido calza, o dos fuentes, y nada lo contradice.
--   media = hay identidad pero falta respaldo o algo lo contradice, o vale exactamente lo mismo que un envío recibido.
--   baja  = solo calza el contenido.
create or replace function public.fn_cmp_fact_candidatas(p_libros uuid[])
returns table (libro_id uuid, oc_id text, puntos numeric, nivel text, evidencia jsonb)
language plpgsql stable security invoker set search_path = public, extensions as $$
#variable_conflict use_column
begin
  return query
  with f as materialized (
    select d.* from public.v_cmp_fact_doc d where d.libro_id = any(p_libros) and d.tipo in ('33', '34')
  ), oc as materialized (
    select o.*, o.estado in ('Pend. Dir. Negocios', 'Proyectar costeo', 'Pend. Dir. Finanzas') sin_aprobar from public.v_cmp_fact_oc o where o.rut in (select rut from f)
  ), prod as materialized (
    select * from public.v_cmp_fact_oc_producto p where p.oc_id in (select oc_id from oc)
  ), rec as materialized (
    select r.rut, r.oc_id, unnest(r.docs) doc, r.numero_doc, r.fecha, r.valor from public.v_cmp_fact_recibido r where r.origen = 'compras' and r.rut in (select rut from f)
  ), envs as materialized (
    select distinct rut, oc_id, numero_doc, fecha, valor from rec where valor > 0
  ), env as materialized (
    select 1 o, rut, oc_id, fecha, valor, 'el envío ' || numero_doc txt from envs
    union all -- todo lo que llegó ese día
    select 2, rut, oc_id, fecha, sum(valor), 'los envíos del ' || to_char(fecha, 'DD-MM') || ' (' || string_agg(numero_doc, ' y ' order by numero_doc) || ')' from envs group by rut, oc_id, fecha having count(*) > 1
    union all -- una guía con productos de dos OC: va a la de mayor monto
    select 3, rut, (array_agg(oc_id order by valor desc))[1], min(fecha), sum(valor), 'el envío ' || numero_doc || ', que trae además productos de la ' || (array_agg(oc_id order by valor desc))[2] from envs group by rut, numero_doc having count(distinct oc_id) = 2
  ), np as materialized (
    -- Notas de pedido aprendidas de las facturas ya asociadas
    select d.rut, n nota, d.oc_id, d.libro_id from public.v_cmp_fact_doc d, unnest(d.notas_ped) n where d.oc_id is not null and d.tipo in ('33', '34') and d.rut in (select rut from f)
  ), par as (
    select f.libro_id, f.rut, f.fecha, f.folio, f.neto, f.uds, f.lectura, f.guias, f.oc_citada, f.oc_texto, f.englobada, o.oc_id, o.fecha oc_fecha, o.neto_oc, o.uds_ped, o.uds_rec, o.sin_aprobar, o.cerrada,
           o.neto_oc - (o.neto_fact - case when f.oc_id = o.oc_id then f.neto else 0 end) saldo,
           f.oc_citada = o.oc_id cita, (select g from unnest(f.guias) g where exists (select 1 from rec r where r.rut = f.rut and r.oc_id = o.oc_id and r.doc = g) limit 1) guia,
           exists (select 1 from rec r where r.rut = f.rut and r.oc_id = o.oc_id and r.doc = ltrim(f.folio, '0')) folio_rec,
           (select n from unnest(f.notas_ped) n where exists (select 1 from np where np.rut = f.rut and np.nota = n and np.oc_id = o.oc_id and np.libro_id <> f.libro_id) limit 1) nota,
           -- Un envío que vale lo mismo que la factura, al peso y por esas fechas
           (select e.txt from env e where e.rut = f.rut and e.oc_id = o.oc_id and f.neto > 0 and abs(e.valor - f.neto) <= 0.0005 * f.neto + 1 and e.fecha between f.fecha - 45 and f.fecha + 20 order by e.o, abs(e.fecha - f.fecha) limit 1) envio,
           -- Lo que apunta a otra OC del mismo proveedor
           (f.oc_citada <> o.oc_id and exists (select 1 from oc x where x.oc_id = f.oc_citada and x.rut = f.rut)) is true cita_otra,
           (select r.oc_id from rec r where r.rut = f.rut and r.oc_id <> o.oc_id and r.doc = any(f.guias || ltrim(f.folio, '0')) limit 1) doc_otra
      from f join oc o on o.rut = f.rut and o.fecha <= f.fecha + 15 and f.fecha <= o.fecha + 270
     where not exists (select 1 from public.cmp_fact_sugerencia s where s.libro_id = f.libro_id and s.oc_id = o.oc_id and s.estado in ('descartada', 'desasociada') and f.oc_id is distinct from o.oc_id)
  ), calce as (
    -- Qué parte de la factura está en la OC. Sin parecido suficiente vale el precio, si es el de un solo producto de la OC
    select x.libro_id, x.oc_id, sum(x.neto) filter (where x.pts >= 50 or x.n_precio = 1) / nullif(sum(x.neto), 0) prod, sum(x.neto) filter (where case when x.pts >= 50 then x.igual else x.n_precio = 1 end) / nullif(sum(x.neto), 0) precio,
           count(*) n, count(*) filter (where x.pts >= 50 or x.n_precio = 1) n_ok
      from (select p.libro_id, p.oc_id, l.n, l.neto, max(s.pts) pts, (array_agg(s.igual order by s.pts desc, s.igual desc))[1] igual, count(*) filter (where s.igual) n_precio
              from par p join public.cmp_dte_linea l on l.libro_id = p.libro_id and l.uds > 0 and not (l.cantidad = 1 and l.uds > 1 and l.medidas is null)
              join prod i on i.oc_id = p.oc_id
              cross join lateral (select public.fn_cmp_parecido(l.codigo, l.medidas, l.palabras, l.precio_neto, l.uds, i.sku, i.medidas, i.palabras, i.costo, i.uds) pts, l.precio_neto > 0 and abs(l.precio_neto - i.costo * public.fn_cmp_factor(l.precio_neto, l.uds, i.costo, i.uds)) <= 0.01 * l.precio_neto + 1 igual) s
             group by 1, 2, 3, 4) x group by 1, 2
  ), ev as (
    select p.*, coalesce(c.prod, 0) prod, coalesce(c.precio, 0) precio, c.n, c.n_ok, c.n is not null con_lineas,
           abs(p.neto - p.neto_oc) <= 0.005 * p.neto_oc + 1 total_igual, abs(p.neto - p.saldo) <= 0.005 * greatest(p.saldo, 1) + 1 saldo_igual, p.neto <= p.saldo * 1.03 + 1000 cabe, coalesce(p.uds, 0) > 0 and p.uds = p.uds_ped uds_igual
      from par p left join calce c on c.libro_id = p.libro_id and c.oc_id = p.oc_id
  ), pt as (
    select e.*, (e.cita is true)::int + (e.guia is not null)::int + (e.nota is not null)::int + e.folio_rec::int identidad,
           -- Contenido que respalda: productos casi completos, o el monto o las unidades exactas de la OC
           (e.prod >= 0.8 or e.total_igual or (e.saldo_igual and e.saldo < e.neto_oc) or (e.englobada and e.uds_igual) or e.envio is not null) contenido,
           (e.cita_otra or e.doc_otra is not null) contra
      from ev e
  ), pj as (
    select t.*, 40 * (t.cita is true)::int + 40 * (t.guia is not null)::int + 40 * t.folio_rec::int + 25 * (t.nota is not null)::int + round(20 * t.prod) + round(10 * t.precio) + 15 * (t.total_igual or t.saldo_igual)::int + 30 * (t.envio is not null)::int + 5 * t.cabe::int
              - 15 * t.cita_otra::int - 40 * (t.doc_otra is not null)::int - 10 * (not t.cabe)::int puntos,
           case when t.identidad >= 1 and not t.contra and t.cabe and not t.sin_aprobar and (t.identidad >= 2 or t.contenido) then 'alta'
                when t.identidad >= 1 or (t.envio is not null and t.cabe and not t.contra) then 'media'
                when t.contenido and t.cabe then 'baja' end nivel
      from pt t
  )
  select p.libro_id, p.oc_id, p.puntos::numeric, p.nivel,
         (select jsonb_agg(jsonb_build_object('ok', e.ok, 't', e.t) order by e.o) from (values
            (1, true,  case when p.cita then 'Cita la ' || p.oc_id end),
            (2, true,  case when p.guia is not null then 'La guía ' || p.guia || ' está recibida en esta OC' end),
            (3, true,  case when p.folio_rec then 'La recepción de esta OC registró el folio ' || p.folio end),
            (4, true,  case when p.nota is not null then 'La nota de pedido ' || p.nota || ' es de esta OC' end),
            (5, p.prod >= 0.8, case when p.con_lineas and (p.prod > 0 or p.identidad > 0) then case when p.n_ok = p.n then case when p.n = 1 then 'El producto está' else 'Los ' || p.n || ' productos están' end else p.n_ok || ' de ' || p.n || ' productos están' end || ' en la OC'
                    || case when p.prod > 0 and p.precio >= p.prod - 0.005 then ', al mismo precio' when p.prod > 0 then ', con otro precio' else '' end end),
            (6, true,  case when p.total_igual then 'El monto es el total de la OC' when p.saldo_igual and p.saldo < p.neto_oc then 'El monto es lo que faltaba por facturar' end),
            (7, true,  case when p.envio is not null and p.guia is null then 'Vale lo mismo que ' || p.envio || ', en esta OC' end),
            (7, true,  case when p.englobada and p.uds_igual then 'Trae las mismas unidades que la OC' end),
            (8, false, case when p.cita_otra then 'Cita la ' || p.oc_citada end),
            (9, false, case when p.doc_otra is not null then 'Su guía está recibida en la ' || p.doc_otra end),
            (10, false, case when not p.cabe then 'Supera lo que queda por facturar en la OC' end),
            (11, false, case when p.sin_aprobar then 'La OC todavía no está aprobada' end)) e(o, ok, t) where e.t is not null)
    from pj p where p.nivel is not null
   order by p.libro_id, p.puntos desc, p.oc_id;
end $$;

-- Propone la OC de las facturas que no la tienen y, si p_auto, asocia solo las de confianza alta.
create or replace function public.fn_cmp_fact_sugerir(p_auto boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_ids uuid[]; v_ruts text[]; r record; v_auto int := 0; v_n int; v_pend int;
begin
  perform public.fn_cmp_fact_parear();
  for pasada in 1..4 loop -- cada asociación enseña su nota de pedido y cambia el saldo de la OC: se repite con esos proveedores hasta que no haya nuevas
    select array_agg(d.libro_id) into v_ids from public.v_cmp_fact_doc d
     where d.tipo in ('33', '34') and d.oc_id is null and not d.anulada and (not d.previa or d.fecha >= d.primera_oc) and (pasada = 1 or d.rut = any(v_ruts))
       and (d.lectura is not null or d.url_pdf is null) -- primero se lee; después se propone
       and coalesce(d.oc_texto, '') !~* '\mMUESTRAS?\M' -- las muestras no llevan OC
       and not exists (select 1 from public.cmp_fact_sugerencia s where s.libro_id = d.libro_id and s.estado = 'descartada' and s.oc_id is null);
    create temp table if not exists tmp_fact_cand (libro_id uuid, oc_id text, puntos numeric, nivel text, evidencia jsonb, ventaja numeric) on commit drop;
    delete from tmp_fact_cand where true;
    insert into tmp_fact_cand
    select x.libro_id, x.oc_id, x.puntos, x.nivel, x.evidencia, x.puntos - coalesce(x.segunda, 0)
      from (select c.*, lead(c.puntos) over w segunda, row_number() over w o from public.fn_cmp_fact_candidatas(coalesce(v_ids, '{}')) c window w as (partition by c.libro_id order by c.puntos desc, c.oc_id)) x
     where x.o = 1 and not (x.nivel = 'baja' and (x.puntos = x.segunda or x.libro_id in (select d.libro_id from public.v_cmp_fact_doc d where d.previa))); -- dos OC igual de posibles y sin identidad: no se propone ninguna
    update public.cmp_fact_sugerencia s set estado = 'reemplazada', resuelta_at = now()
     where s.estado = 'pendiente' and (pasada = 1 or s.libro_id = any(v_ids)) and not exists (select 1 from tmp_fact_cand c where c.libro_id = s.libro_id and c.oc_id = s.oc_id);
    update public.cmp_fact_sugerencia s set nivel = c.nivel, puntos = c.puntos, evidencia = c.evidencia from tmp_fact_cand c where s.estado = 'pendiente' and c.libro_id = s.libro_id and c.oc_id = s.oc_id;
    insert into public.cmp_fact_sugerencia (libro_id, oc_id, nivel, puntos, evidencia)
    select c.libro_id, c.oc_id, c.nivel, c.puntos, c.evidencia from tmp_fact_cand c where not exists (select 1 from public.cmp_fact_sugerencia s where s.libro_id = c.libro_id and s.estado = 'pendiente');
    exit when not p_auto;
    v_n := 0; v_ruts := '{}';
    for r in select c.*, s.id sug, public.fn_rut_norm(b.rut_proveedor) rut from tmp_fact_cand c join public.cmp_fact_sugerencia s on s.libro_id = c.libro_id and s.estado = 'pendiente' join public.libro_compras b on b.id = c.libro_id
              where c.nivel = 'alta' and c.ventaja >= 15 loop
      update public.libro_compras l set oc_id = r.oc_id, oc_match = 'agente' where l.id = r.libro_id and l.oc_id is null;
      if found then
        update public.cmp_fact_sugerencia set estado = 'automatica', resuelta_at = now(), resuelta_por = 'Agente' where id = r.sug;
        v_n := v_n + 1; v_ruts := v_ruts || r.rut;
      end if;
    end loop;
    v_auto := v_auto + v_n;
    exit when v_n = 0;
    perform public.fn_cmp_fact_parear();
  end loop;
  select count(*) into v_pend from public.cmp_fact_sugerencia where estado = 'pendiente';
  return jsonb_build_object('asociadas', v_auto, 'por_confirmar', v_pend);
end $$;

-- Miles con punto, como se escriben en Chile
create or replace function public.fn_cmp_miles(n numeric) returns text
language sql immutable parallel safe set search_path = public as $$ select replace(to_char(round(n), 'FM999,999,999,990'), ',', '.') $$;

-- Dónde está la mercadería que no llegó a la OC
create or replace function public.fn_cmp_fact_donde(p_log numeric, p_log_oc text, p_bs numeric) returns text
language sql immutable parallel safe set search_path = public as $$
  select case when p_log > 0 and p_bs > 0 then 'Está en Logística (' || public.fn_cmp_miles(p_log) || ' u.)' || case when p_log_oc is null then ' sin OC' else '' end || ' y en BSALE (' || public.fn_cmp_miles(p_bs) || ' u.).'
              when p_log > 0 then 'Está en Logística (' || public.fn_cmp_miles(p_log) || ' u.)' || case when p_log_oc is null then ' sin OC' else '' end || '.' when p_bs > 0 then 'Está en BSALE (' || public.fn_cmp_miles(p_bs) || ' u.) y no en Logística.' end
$$;

-- ─── 7. Métricas por proveedor ───

create or replace view public.v_cmp_fact_proveedor with (security_invoker = on) as
with d as materialized (
  select * from public.v_cmp_fact_doc where tipo in ('33', '34') and not anulada and rut is not null
), o as materialized (
  select * from public.v_cmp_fact_oc where rut is not null
), rf as (
  -- Días entre que llega el envío y la fecha de su factura
  select d.rut, avg(d.fecha - r.fecha) dias from d join public.v_cmp_fact_recibido r on r.origen = 'compras' and r.oc_id = d.oc_id and r.docs && (d.guias || public.fn_cmp_docs(d.folio)) group by 1
)
select x.rut, x.proveedor_id, x.proveedor, x.facturas, x.asociadas, x.previas, x.facturas - x.asociadas - x.previas sin_oc, x.cita_oc, x.cita_asociada, x.cita_bien, x.cita_guia, x.leidas,
       y.ocs, y.envios, y.envios_max, y.facturas_oc, y.neto_oc, y.neto_fact, y.por_pagar,
       y.fact_sin_rec_neto, y.rec_sin_fact_neto, y.sobreprecio, round(rf.dias, 1) dias_factura
  from (select rut, (array_agg(proveedor_id))[1] proveedor_id, (array_agg(proveedor order by fecha desc))[1] proveedor, count(*) facturas, count(oc_id) asociadas, count(*) filter (where previa) previas,
               count(*) filter (where not previa and oc_citada is not null) cita_oc, count(*) filter (where oc_id is not null and oc_citada is not null) cita_asociada, count(*) filter (where oc_id is not null and oc_citada = oc_id) cita_bien, count(*) filter (where not previa and cardinality(guias) > 0) cita_guia,
               count(*) filter (where not previa and lectura = 'leida') leidas
          from d group by 1) x
  left join (select rut, count(*) ocs, round(avg(n_envios) filter (where n_envios > 0), 1) envios, max(n_envios) envios_max, round(avg(n_facturas) filter (where n_facturas > 0), 1) facturas_oc,
               sum(neto_oc) neto_oc, sum(neto_fact) neto_fact, sum(por_pagar) por_pagar,
               sum(fact_sin_rec_neto) fact_sin_rec_neto, sum(rec_sin_fact_neto) filter (where n_facturas > 0) rec_sin_fact_neto, round(sum(greatest(sobreprecio, 0))) sobreprecio
          from o where estado not in ('Pend. Dir. Negocios', 'Proyectar costeo', 'Pend. Dir. Finanzas') group by 1) y on y.rut = x.rut
  left join rf on rf.rut = x.rut;
comment on view public.v_cmp_fact_proveedor is 'Cómo despacha y factura cada proveedor: envíos por OC, si cita bien la OC y diferencias de plata (28-12-2026). Los plazos de entrega se miden en Rendimiento de proveedores.';

-- ─── 8. Avisos ───

-- Lo que hay que revisar: qué pasa, cuánta plata es, quién lo resuelve y qué hacer. monto va neto o con IVA según base.
create or replace view public.v_cmp_fact_aviso with (security_invoker = on) as
with f as materialized (select * from public.v_cmp_fact_factura), o as materialized (select * from public.v_cmp_fact_oc), it as materialized (select * from public.v_cmp_fact_oc_item), hoy as materialized (
  select (now() at time zone 'America/Santiago')::date d, (select c.banco_al from public.cmp_fact_corrida c where c.banco_al is not null order by c.id desc limit 1) banco
), espejo as materialized (
  -- Recepciones que Logística corrigió a menos y en Compras quedaron como estaban
  select distinct on (r.oc_id) r.oc_id, r.numero_doc, c.uds compras, l.uds logistica from public.recepciones r
    cross join lateral (select sum(i.cantidad) uds from public.recepciones_items i where i.recepcion_id = r.id) c
    cross join lateral (select sum(coalesce(i.cantidad_recibida, i.cantidad)) uds from public.log_recepcion_items i where i.recepcion_id = r.log_recepcion_id) l
   where r.log_recepcion_id is not null and r.tipo in ('guia', 'guia_factura') and l.uds > 0 and c.uds > l.uds order by r.oc_id, c.uds - l.uds desc
), plazo as materialized (
  -- Ley 19.983: 8 días corridos para reclamar una factura; después se da por aceptada. El SII los cuenta desde la hora en que la recibió, así que el último
  -- día completo es el séptimo. Se parte de la emisión, que casi siempre es el mismo día. Con acuse de recibo ya no se puede reclamar, y eso el ERP no lo sabe.
  select f.libro_id, f.fecha + 7 hasta, f.fecha + 7 - h.d dias, case when f.fecha + 7 = h.d then ' Hoy es el último día para reclamarla en el SII.' when f.fecha + 7 = h.d + 1 then ' Queda 1 día para reclamarla en el SII.' else ' Quedan ' || (f.fecha + 7 - h.d) || ' días para reclamarla en el SII.' end txt
    from f, hoy h where f.fecha + 7 >= h.d
), faltan as (
  -- El mismo producto recibido sin facturar en otra OC del proveedor: la guía puede estar en la OC equivocada. Si solo falta una parte, tiene que sobrar justo eso.
  select f.*, not exists (select 1 from o o3 where o3.oc_id = f.oc_id and o3.n_envios > 0) oc_sin_rec, coalesce(f.uds, 0) = 0 or f.falta >= f.uds todo, f.danadas > 0 and f.danadas >= f.falta rotas, round(f.falta_neto * f.total / nullif(f.neto, 0)) falta_total,
         (select i2.oc_id from public.cmp_dte_linea l join it i1 on i1.oc_item_id = l.oc_item_id join it i2 on upper(i2.sku) = upper(i1.sku) and i2.oc_id <> f.oc_id and (i2.uds_rec - i2.uds_fact = f.falta or (i2.uds_rec - i2.uds_fact > f.falta and f.falta >= f.uds))
            join o o2 on o2.oc_id = i2.oc_id and o2.rut = f.rut and o2.n_facturas > 0 where l.libro_id = f.libro_id order by i2.uds_rec - i2.uds_fact - f.falta limit 1) otra_oc
    from f where f.falta > 0 and f.falta_neto >= 50000
), a as (
  -- Se está acabando el plazo para reclamar una factura que no llegó completa. Los primeros días no se avisa: hay proveedores que facturan antes de despachar.
  select 'reclamar' tipo, 'alta' severidad, 'Finanzas' area, x.oc_id, x.libro_id, x.folio, x.proveedor, x.falta_total monto, p.hasta fecha, x.vence,
         case when p.dias = 0 then 'Hoy es el último día para reclamar la factura ' when p.dias = 1 then 'Queda 1 día para reclamar la factura ' else 'Quedan ' || p.dias || ' días para reclamar la factura ' end || x.folio || ': '
           || case when x.uds is null then 'cobra más de lo recibido' when x.todo then 'sus ' || public.fn_cmp_miles(x.uds) || ' unidades no han llegado' else 'faltan ' || public.fn_cmp_miles(x.falta) || ' de ' || public.fn_cmp_miles(x.uds) || ' unidades' end titulo,
         'Se emitió el ' || to_char(x.fecha, 'DD-MM') || ' por $' || public.fn_cmp_miles(x.total) || ' con IVA. Se puede reclamar en el SII hasta el ' || to_char(p.hasta, 'DD-MM') || ', si no tiene acuse de recibo; después se da por aceptada.' detalle, 'Confirmar la entrega o reclamarla en el SII' accion
    from faltan x join plazo p on p.libro_id = x.libro_id where p.dias <= 4 and x.recepcion <> 'por_registrar'
  union all
  -- Impaga, vence en 10 días o menos y no todo llegó bien
  select 'pagar', 'alta', case when x.recepcion = 'por_registrar' then 'Bodega' when x.rotas then 'Dirección' else 'Finanzas' end, x.oc_id, x.libro_id, x.folio, x.proveedor, x.falta_total, x.vence, x.vence,
         'La factura ' || x.folio || case when x.vence < h.d then ' venció el ' else ' vence el ' end || to_char(x.vence, 'DD-MM') || ' y '
           || case when x.recepcion = 'por_registrar' then 'falta registrar su recepción' when x.rotas then public.fn_cmp_miles(x.danadas) || ' de sus ' || public.fn_cmp_miles(x.uds) || ' unidades llegaron dañadas' when x.todo then 'no está recibida' else 'faltan ' || public.fn_cmp_miles(x.falta) || ' de ' || public.fn_cmp_miles(x.uds) || ' unidades' end,
         case when x.pagable > 1000 then 'Con lo recibido se pueden pagar $' || public.fn_cmp_miles(x.pagable) || ' de los $' || public.fn_cmp_miles(x.saldo) || ' que se deben.' else 'Cobra $' || public.fn_cmp_miles(x.total) || ' con IVA.' end
           || case when x.recepcion = 'por_registrar' then ' ' || public.fn_cmp_fact_donde(x.log_uds, x.log_oc, x.bs_uds) when x.rotas and x.bs_uds >= x.uds then ' BSALE tiene las ' || public.fn_cmp_miles(x.bs_uds) || ': el stock cuenta las dañadas.'
                   when x.cmp_uds > 0 and x.bs_uds >= x.uds then ' Logística recibió ' || public.fn_cmp_miles(x.cmp_uds) || ' y BSALE tiene ' || public.fn_cmp_miles(x.bs_uds) || '.' when x.otra_oc is not null then ' La ' || x.otra_oc || ' tiene esas unidades del mismo producto recibidas de más.' else '' end
           || case when x.vence < h.d and h.banco is not null then ' Sin pago en el banco al ' || to_char(h.banco, 'DD-MM') || '.' else '' end,
         case when x.recepcion = 'por_registrar' then 'Registrar la recepción en la OC para poder pagarla' when x.rotas then 'Decidir si se reclaman o se aceptan' when x.pagable > 1000 then 'Pagar solo lo recibido o confirmar cuándo llega el resto' else 'Confirmar la entrega antes de pagar' end
    from faltan x, hoy h where x.pago in ('sin_pagar', 'parcial') and x.saldo > 1000 and x.vence <= h.d + 10
  union all
  select 'registrar', 'media', 'Bodega', x.oc_id, x.libro_id, x.folio, x.proveedor, x.falta_neto, x.fecha, x.vence,
         'La factura ' || x.folio || ' tiene ' || public.fn_cmp_miles(x.falta) || ' unidades que no están en la OC', public.fn_cmp_fact_donde(x.log_uds, x.log_oc, x.bs_uds),
         case when x.log_uds > 0 then 'Asociar la recepción a la OC en Logística' else 'Registrar la recepción en Logística' end
    from faltan x, hoy h where x.recepcion = 'por_registrar' and not (x.pago in ('sin_pagar', 'parcial') and x.saldo > 1000 and x.vence is not null and x.vence <= h.d + 10)
  union all
  select 'danado', 'media', 'Dirección', x.oc_id, x.libro_id, x.folio, x.proveedor, x.falta_neto, x.fecha, x.vence,
         public.fn_cmp_miles(x.danadas) || ' de las ' || public.fn_cmp_miles(x.uds) || ' unidades de la factura ' || x.folio || ' llegaron dañadas', 'Bodega lo anotó al recibir la guía ' || coalesce(x.guias[1], x.folio) || case when x.bs_uds >= x.uds then '. BSALE tiene las ' || public.fn_cmp_miles(x.bs_uds) || ': el stock cuenta las dañadas.' else '.' end,
         'Decidir si se reclaman o se aceptan'
    from faltan x, hoy h where x.rotas and x.recepcion <> 'por_registrar' and not (x.pago in ('sin_pagar', 'parcial') and x.saldo > 1000 and x.vence is not null and x.vence <= h.d + 10)
  union all
  select 'sin_recepcion', case when x.pago in ('pagada', 'por_conciliar') and x.otra_oc is null and x.falta_neto >= 300000 then 'alta' else 'media' end, 'Abastecimiento', x.oc_id, x.libro_id, x.folio, x.proveedor, x.falta_neto, x.fecha, x.vence,
         'Factura ' || x.folio || case when x.pago in ('pagada', 'por_conciliar') then ' pagada' else '' end || ': ' || case when x.uds is null then 'cobra $' || public.fn_cmp_miles(x.falta_neto) || ' neto que no figuran como recibidos' when x.todo then 'sus ' || public.fn_cmp_miles(x.uds) || ' unidades no están recibidas' else 'faltan ' || public.fn_cmp_miles(x.falta) || ' de ' || public.fn_cmp_miles(x.uds) || ' unidades' end,
         case when x.oc_sin_rec then 'La OC no tiene ninguna recepción registrada.' when x.otra_oc is not null then 'La ' || x.otra_oc || ' tiene ' || public.fn_cmp_miles(x.falta) || ' unidades del mismo producto recibidas de más: la guía puede estar en la OC equivocada.'
              when x.guia_parecida is not null then 'La factura cita la guía ' || x.guias[1] || ' y en la OC está la ' || x.guia_parecida || '.'
              when cardinality(x.guias) > 0 and x.cmp_uds is null then 'La guía ' || x.guias[1] || ' no aparece en Logística' || case when x.bsale_at is not null then ' ni en BSALE' else '' end || '.'
              when x.cmp_uds > 0 and x.bs_uds >= x.uds then 'Logística recibió ' || public.fn_cmp_miles(x.cmp_uds) || ' y BSALE tiene ' || public.fn_cmp_miles(x.bs_uds) || '.'
              when x.cmp_uds > 0 then 'Logística recibió ' || public.fn_cmp_miles(x.cmp_uds) || ' con ese documento' || case when x.uds - x.cmp_uds > x.falta then ' y ' || public.fn_cmp_miles(x.uds - x.cmp_uds - x.falta) || ' llegaron con otra guía' else '' end || '.' else 'La OC tiene menos recibido que facturado.' end,
         case when x.otra_oc is not null then 'Corregir esa recepción en la ficha de la OC' when x.oc_sin_rec or x.todo then 'Confirmar con Bodega si llegó: registrarla o reclamarla' else 'Reclamar al proveedor o pedir nota de crédito' end
    from faltan x, hoy h where x.recepcion in ('parcial', 'sin_recepcion') and not x.rotas and x.fecha <= h.d - 10 and not (x.pago in ('sin_pagar', 'parcial') and x.saldo > 1000 and x.vence is not null and x.vence <= h.d + 10)
  union all
  -- El banco ya la pagó y Finanzas la muestra impaga: se puede pagar dos veces
  select 'conciliar', 'media', 'Finanzas', min(x.oc_id), (array_agg(x.libro_id order by x.folio))[1], string_agg(x.folio, ', ' order by x.folio), x.proveedor, x.pago_monto, x.pago_fecha, null::date,
         'El pago del ' || to_char(x.pago_fecha, 'DD-MM') || ' por $' || public.fn_cmp_miles(x.pago_monto) || case when count(*) = 1 then ' es de la factura ' else ' es de las facturas ' end || string_agg(x.folio, ', ' order by x.folio),
         'Calza al peso' || case when x.pago_bruto is not null then ' con lo que queda sin conciliar de $' || public.fn_cmp_miles(x.pago_bruto) || ' transferidos ese día' when x.pago_transf > 1 then ', sumando las ' || x.pago_transf || ' transferencias de ese día' else '' end || case when sum(x.nc_total) > 0 then ', con la nota de crédito descontada' else '' end || '. En Finanzas sigue sin pagar, así que se podría pagar dos veces.', 'Conciliar el pago en Finanzas'
    from f x where x.pago = 'por_conciliar' group by x.proveedor, x.pago_fecha, x.pago_monto, x.pago_transf, x.pago_bruto
  union all
  select 'precio', 'media', 'Abastecimiento', f.oc_id, f.libro_id, f.folio, f.proveedor, f.sobreprecio - f.nc_neto, f.fecha, f.vence, 'La factura ' || f.folio || case when f.veredicto in ('pagada', 'por_conciliar') then ', ya pagada,' else '' end || ' cobra $' || public.fn_cmp_miles(f.sobreprecio - f.nc_neto) || ' neto más que la OC',
         (select string_agg(t.txt, ' · ' order by t.n) || case when max(t.de) > 3 then ' Y ' || (max(t.de) - 3) || ' productos más.' else '' end from (
            select left(i.producto, 60) || ': $' || public.fn_cmp_miles(l.precio_neto) || ' en la factura, $' || public.fn_cmp_miles(i.costo_unitario * l.oc_factor) || ' en la OC, ' || public.fn_cmp_miles(l.uds) || ' u.' txt,
                   row_number() over (order by abs(l.neto - l.uds * l.oc_factor * i.costo_unitario) desc) n, count(*) over () de
              from public.cmp_dte_linea l join public.oc_items i on i.id = l.oc_item_id where l.libro_id = f.libro_id and l.uds > 0 and abs(l.neto - l.uds * l.oc_factor * i.costo_unitario) > 500) t where t.n <= 3) || coalesce((select p.txt from plazo p where p.libro_id = f.libro_id), ''), 'Confirmar el precio acordado o pedir nota de crédito'
    from f where f.oc_id is not null and not f.englobada and f.sobreprecio - f.nc_neto > greatest(20000, 0.005 * f.neto)
  union all
  select 'sin_aprobar', 'alta', 'Dirección', o.oc_id, f.libro_id, f.folio, f.proveedor, f.total, f.fecha, f.vence, 'Ya facturaron la ' || o.oc_id || ', que sigue en ' || o.estado, 'Factura ' || f.folio || ' del ' || to_char(f.fecha, 'DD-MM') || ' por $' || public.fn_cmp_miles(f.total) || ' con IVA.' || coalesce((select p.txt from plazo p where p.libro_id = f.libro_id), ''), 'Aprobar la OC o devolver la factura'
    from f join o on o.oc_id = coalesce(f.oc_id, f.sug_oc) where o.estado in ('Pend. Dir. Negocios', 'Proyectar costeo', 'Pend. Dir. Finanzas') and o.uds_rec < o.uds_ped
  union all
  select 'cerrar', 'media', 'Abastecimiento', null, null, null, 'Varios proveedores', sum(o.cuotas_monto), max(o.ultima_fact), null, case when count(*) = 1 then 'Una OC está recibida, facturada y pagada, y sigue abierta' else count(*) || ' OC están recibidas, facturadas y pagadas, y siguen abiertas' end,
         case when sum(o.cuotas_pend) > 0 then 'Muestran ' || sum(o.cuotas_pend) || ' cuotas pendientes por $' || public.fn_cmp_miles(sum(o.cuotas_monto)) || ' que el banco ya pagó. Por eso aparecen como vencidas en el correo diario.' else 'Falta cargar sus documentos.' end, 'Marcar las cuotas pagadas y cerrar las OC'
    from o where o.lista_cerrar having count(*) > 0
  union all
  select 'sin_factura', case when o.n_facturas = 0 then 'media' else 'baja' end, 'Abastecimiento', o.oc_id, null, null, o.proveedor, o.rec_sin_fact_neto, o.ultima_rec, null, 'Llegaron ' || public.fn_cmp_miles(o.rec_sin_fact) || ' unidades que no están facturadas',
         case when o.n_facturas = 0 then 'La OC no tiene facturas asociadas y la última recepción fue el ' || to_char(o.ultima_rec, 'DD-MM') || '.' else 'Recibido ' || public.fn_cmp_miles(o.uds_rec) || ', facturado ' || public.fn_cmp_miles(o.uds_fact) || '.' end, 'Buscar la factura o pedirla al proveedor'
    from o, hoy h where o.rec_sin_fact_neto >= 100000 and o.ultima_rec <= h.d - 15 and o.rut is not null and not exists (select 1 from f where f.sug_oc = o.oc_id) and not exists (select 1 from faltan x where x.otra_oc = o.oc_id)
  union all
  select 'recibido_doble', 'media', 'Abastecimiento', o.oc_id, null, null, o.proveedor, round(sum((i.uds_rec - i.uds_ped) * i.costo)), max(o.ultima_rec), null, 'Se recibieron ' || public.fn_cmp_miles(sum(i.uds_rec - i.uds_ped)) || ' unidades más que las pedidas',
         string_agg(left(i.producto, 45) || ': ' || public.fn_cmp_miles(i.uds_rec) || ' de ' || public.fn_cmp_miles(i.uds_ped), ' · ' order by (i.uds_rec - i.uds_ped) * i.costo desc) || coalesce('. Logística corrigió la guía ' || max(e.numero_doc) || ' a ' || public.fn_cmp_miles(max(e.logistica)) || ' unidades y en Compras sigue con ' || public.fn_cmp_miles(max(e.compras)) || '.', ''),
         case when max(e.numero_doc) is not null then 'Corregir esa recepción en la ficha de la OC' else 'Revisar si una recepción se registró dos veces' end
    from it i join o on o.oc_id = i.oc_id left join espejo e on e.oc_id = o.oc_id where i.uds_ped > 0 and i.uds_rec > i.uds_ped * 1.02 and i.factor = 1 and not exists (select 1 from faltan x where x.otra_oc = o.oc_id) group by o.oc_id, o.proveedor having sum((i.uds_rec - i.uds_ped) * i.costo) >= 100000
  union all
  -- Las muestras no llevan OC: el proveedor lo escribe en el campo de la OC («Muestras S/D Sin C», «MUESTRA S/DEV»)
  select 'sin_oc', 'baja', 'Abastecimiento', null, f.libro_id, f.folio, f.proveedor, f.total, f.fecha, f.vence, 'La factura ' || f.folio || ' no tiene OC', 'Del ' || to_char(f.fecha, 'DD-MM-YYYY') || ' por $' || public.fn_cmp_miles(f.total) || ' con IVA.'
         || coalesce(' Trae ' || (select left(l.nombre, 60) from public.cmp_dte_linea l where l.libro_id = f.libro_id order by l.neto desc limit 1) || '.', '')
         || case when f.oc_texto is not null and f.oc_citada is null then ' Donde va la OC, el proveedor escribió «' || f.oc_texto || '».' else '' end, 'Asociarla a su OC o marcar que no lleva'
    from f, hoy h where f.oc_id is null and f.sug_id is null and f.fecha <= h.d - 3 and coalesce(f.oc_texto, '') !~* '\mMUESTRAS?\M' and not exists (select 1 from public.cmp_fact_sugerencia s where s.libro_id = f.libro_id and s.estado = 'descartada' and s.oc_id is null)
  union all
  select 'bsale', 'baja', 'Bodega', f.oc_id, f.libro_id, f.folio, f.proveedor, round(abs(f.cmp_uds - coalesce(f.bs_uds, 0)) * f.neto / nullif(f.uds, 0)), f.fecha, null,
         case when f.bs_uds is null then 'BSALE no tiene una recepción con el número de la factura ' || f.folio else 'Logística y BSALE no calzan en la factura ' || f.folio end,
         case when f.bs_uds is null then 'Logística recibió ' || public.fn_cmp_miles(f.cmp_uds) || ' unidades el ' || to_char(f.cmp_fecha, 'DD-MM') || '.' else 'Logística ' || public.fn_cmp_miles(f.cmp_uds) || ' unidades, BSALE ' || public.fn_cmp_miles(f.bs_uds) || '.' end,
         case when f.bs_uds is null then 'Buscarla en BSALE con otro número o ingresarla' else 'Revisar el ingreso en BSALE' end
    from f, hoy h where f.oc_id is not null and f.bsale_at is not null and f.cmp_uds > 0 and f.cmp_uds = f.uds and f.bs_uds is distinct from f.cmp_uds and f.cmp_fecha <= h.d - 3
  union all
  select 'unidad', 'baja', 'Abastecimiento', i.oc_id, null, null, o.proveedor, 0, o.fecha, null, 'La OC y la factura cuentan distinto: ' || left(i.producto, 60),
         'La OC pide ' || public.fn_cmp_miles(i.uds_ped * i.factor) || ' a $' || public.fn_cmp_miles(i.costo / i.factor) || ' y la factura trae ' || public.fn_cmp_miles(i.uds_fact) || ' a $' || public.fn_cmp_miles(i.costo) || '.'
           || case when i.uds_rec > 0 and i.uds_rec = i.uds_fact then ' Logística recibió ' || public.fn_cmp_miles(i.uds_rec) || ': en la unidad de la OC son ' || public.fn_cmp_miles(i.uds_rec * i.factor) || '.' else '' end,
         case when i.uds_rec > 0 and i.uds_rec = i.uds_fact then 'Corregir la recepción a la unidad de la OC' else 'Recibir en la unidad de la OC' end
    from it i join o on o.oc_id = i.oc_id where i.factor <> 1
  union all
  select 'sin_rut', 'baja', 'Abastecimiento', null, null, null, p.nombre, sum(oc.total_neto), max(oc.fecha_creacion), null, p.nombre || ' no tiene RUT en la ficha', 'Tiene ' || count(*) || ' OC y sin RUT no se puede saber qué facturas son suyas.'
         || coalesce(' En el libro de compras aparece ' || r.razon || ', RUT ' || r.rut || '.', ''), case when r.rut is null then 'Completar el RUT en Configuración › Proveedores' else 'Usar el RUT ' || r.rut end
    from public.ordenes_compra oc join public.proveedores p on p.id = oc.proveedor_id
    -- El RUT de las facturas que ya tiene asociadas o, si no hay, el del nombre más parecido
    left join lateral (select x.rut, x.razon from (
        select min(l.rut_proveedor) rut, min(l.razon_social) razon, 1 o from public.libro_compras l join public.ordenes_compra o2 on o2.id = l.oc_id where o2.proveedor_id = p.id having count(distinct public.fn_rut_norm(l.rut_proveedor)) = 1
        union all select g.rut_sugerido, g.razon_social, 2 from public.v_cmp_sugerencias_rut_proveedor g where g.proveedor_id = p.id and g.similitud >= 0.6) x order by x.o limit 1) r on true
   where oc.tipo_oc = 'Nacional' and oc.deleted_at is null and oc.estado not in ('Borrador', 'Anulada', 'Rechazada', 'Dividida', 'Fusionada') and public.fn_rut_norm(p.rut) is null group by p.id, p.nombre, r.rut, r.razon
)
-- Una falta es el mismo asunto aunque cambie de aviso (por pagar, por registrar, dañada): la decisión se guarda una vez
select k.clave, a.tipo, case when g.volver_el <= h.d and g.resultado <> 'aceptado' then 'alta' else a.severidad end severidad, a.area, a.oc_id, a.libro_id, a.folio, a.proveedor, a.monto, a.fecha, a.vence, a.titulo,
       case when g.volver_el <= h.d and g.resultado <> 'aceptado' then case g.resultado when 'espera' then 'Se le escribió al proveedor el ' when 'reclamado' then 'Se reclamó el ' else 'Se marcó corregido el ' end || to_char(g.at at time zone 'America/Santiago', 'DD-MM') || ' y sigue igual. ' else '' end || a.detalle detalle, a.accion,
       case when a.tipo in ('reclamar', 'pagar', 'sin_aprobar', 'sin_oc', 'conciliar', 'cerrar') then 'con IVA' else 'neto' end base, g.resultado, g.volver_el, g.nota gestion_nota, g.por gestion_por, g.at gestion_at,
       (g.clave is not null and a.monto <= g.monto * 1.02 + 1 and (g.resultado = 'aceptado' or g.volver_el > h.d)) gestionado,
       -- Se conversa con el proveedor. Lo que falta registrar, o está recibido en otra OC, se arregla adentro.
       (a.tipo in ('precio', 'sin_factura') or (a.tipo in ('reclamar', 'pagar', 'danado', 'sin_recepcion') and a.area <> 'Bodega' and not exists (select 1 from faltan y where y.libro_id = a.libro_id and y.otra_oc is not null))) al_proveedor
  from a cross join hoy h
  cross join lateral (select case when a.tipo in ('pagar', 'registrar', 'danado', 'sin_recepcion') then 'falta' else a.tipo end || '|' || coalesce(a.libro_id::text, a.oc_id, a.proveedor) clave) k
  left join public.cmp_fact_gestion g on g.clave = k.clave;
comment on view public.v_cmp_fact_aviso is 'Avisos del agente de facturas (28-12-2026). area = quién lo resuelve. gestionado = hay una decisión vigente en cmp_fact_gestion; si llega volver_el y sigue igual, el aviso vuelve con severidad alta.';

-- ─── 9. Lo que hacen las personas ───

-- Quién puede asociar, descartar y dar por gestionado: los mismos roles que manejan OC, más Finanzas y Contabilidad
create or replace function public.fn_cmp_fact_quien() returns text
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  select u.nombre into v from public.usuarios u where u.auth_uid = auth.uid() and coalesce(u.activo, true) and u.rol in ('admin', 'dir_general', 'dir_negocios', 'analista', 'jefe_admin_finanzas', 'contabilidad') limit 1;
  if v is null then raise exception 'Tu perfil puede ver las facturas, pero no asociarlas a una OC'; end if;
  return v;
end $$;

-- Asocia una factura a una OC: confirma la sugerencia, corrige la OC o la elige a mano
create or replace function public.fn_cmp_fact_asociar(p_libro uuid, p_oc text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_quien text := public.fn_cmp_fact_quien(); l record; o record; c record; v_sug bigint;
begin
  select id, folio, oc_id, codigo_sii, coalesce(anulado, false) anulado, public.fn_rut_norm(rut_proveedor) rut into l from public.libro_compras where id = p_libro for update;
  if l.id is null then raise exception 'La factura ya no está en el libro de compras'; end if;
  if l.anulado or l.codigo_sii not in ('33', '34') then raise exception 'Solo se asocian facturas vigentes'; end if;
  select oc.id, oc.estado, public.fn_rut_norm(p.rut) rut, p.nombre into o from public.ordenes_compra oc left join public.proveedores p on p.id = oc.proveedor_id where oc.id = p_oc and oc.deleted_at is null;
  if o.id is null then raise exception 'La % no existe', p_oc; end if;
  if o.estado in ('Borrador', 'Anulada', 'Rechazada', 'Dividida', 'Fusionada') then raise exception 'La % está %', p_oc, lower(o.estado); end if;
  if o.rut is not null and o.rut <> l.rut then raise exception 'La % es de %, no del proveedor de esta factura', p_oc, o.nombre; end if;
  if l.oc_id = p_oc then return; end if;
  if l.oc_id is not null then
    insert into public.cmp_fact_sugerencia (libro_id, oc_id, nivel, estado, motivo, resuelta_at, resuelta_por) values (p_libro, l.oc_id, 'manual', 'desasociada', 'Se cambió a la ' || p_oc, now(), v_quien);
  end if;
  update public.libro_compras set oc_id = p_oc, oc_match = 'manual' where id = p_libro;
  update public.cmp_fact_sugerencia set estado = 'aceptada', resuelta_at = now(), resuelta_por = v_quien where libro_id = p_libro and estado = 'pendiente' and oc_id = p_oc returning id into v_sug;
  update public.cmp_fact_sugerencia set estado = 'reemplazada', motivo = 'Se eligió la ' || p_oc, resuelta_at = now(), resuelta_por = v_quien where libro_id = p_libro and estado = 'pendiente';
  -- Si antes se dijo que no era esa OC, o que no llevaba, deja de contar
  update public.cmp_fact_sugerencia set estado = 'reemplazada', resuelta_at = now(), resuelta_por = v_quien where libro_id = p_libro and estado in ('descartada', 'desasociada') and (oc_id = p_oc or oc_id is null);
  if v_sug is null then
    select x.* into c from public.fn_cmp_fact_candidatas(array[p_libro]) x where x.oc_id = p_oc;
    insert into public.cmp_fact_sugerencia (libro_id, oc_id, nivel, puntos, evidencia, estado, resuelta_at, resuelta_por) values (p_libro, p_oc, coalesce(c.nivel, 'manual'), coalesce(c.puntos, 0), coalesce(c.evidencia, '[]'::jsonb), 'aceptada', now(), v_quien);
  end if;
  perform public.fn_cmp_fact_parear(array[p_libro]);
end $$;

-- Acepta varias sugerencias de una vez
create or replace function public.fn_cmp_fact_aceptar(p_ids bigint[]) returns integer
language plpgsql security definer set search_path = public, extensions set statement_timeout = '60s' as $$
declare r record; n int := 0;
begin
  perform public.fn_cmp_fact_quien();
  for r in select libro_id, oc_id from public.cmp_fact_sugerencia where id = any(p_ids) and estado = 'pendiente' and oc_id is not null order by id loop
    perform public.fn_cmp_fact_asociar(r.libro_id, r.oc_id); n := n + 1;
  end loop;
  return n;
end $$;

-- Quita la OC de una factura. El agente no vuelve a proponer la misma.
create or replace function public.fn_cmp_fact_desasociar(p_libro uuid, p_motivo text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_quien text := public.fn_cmp_fact_quien(); v_oc text;
begin
  select oc_id into v_oc from public.libro_compras where id = p_libro for update;
  if v_oc is null then return; end if;
  update public.libro_compras set oc_id = null, oc_match = null where id = p_libro;
  insert into public.cmp_fact_sugerencia (libro_id, oc_id, nivel, estado, motivo, resuelta_at, resuelta_por) values (p_libro, v_oc, 'manual', 'desasociada', nullif(btrim(p_motivo), ''), now(), v_quien);
  perform public.fn_cmp_fact_parear(array[p_libro]);
end $$;

-- p_oc = «no es esta OC»; p_oc nulo = «esta factura no lleva OC»
create or replace function public.fn_cmp_fact_descartar(p_libro uuid, p_oc text default null, p_motivo text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_quien text := public.fn_cmp_fact_quien(); v_id bigint;
begin
  if p_oc is null and exists (select 1 from public.libro_compras where id = p_libro and oc_id is not null) then raise exception 'La factura está asociada a una OC: primero hay que quitarla'; end if;
  update public.cmp_fact_sugerencia set estado = 'descartada', motivo = nullif(btrim(p_motivo), ''), resuelta_at = now(), resuelta_por = v_quien where libro_id = p_libro and estado = 'pendiente' and oc_id = p_oc returning id into v_id;
  if p_oc is null then
    update public.cmp_fact_sugerencia set estado = 'reemplazada', resuelta_at = now(), resuelta_por = v_quien where libro_id = p_libro and estado = 'pendiente';
  end if;
  if v_id is null then
    insert into public.cmp_fact_sugerencia (libro_id, oc_id, nivel, estado, motivo, resuelta_at, resuelta_por) values (p_libro, p_oc, 'manual', 'descartada', nullif(btrim(p_motivo), ''), now(), v_quien);
  end if;
end $$;

-- Decidir qué se hace con un aviso. Sin resultado, se reabre. Lo reclamado y lo corregido vuelven a salir en p_volver si siguen igual.
create or replace function public.fn_cmp_fact_gestionar(p_clave text, p_monto numeric default 0, p_resultado text default null, p_nota text default null, p_volver date default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_quien text := public.fn_cmp_fact_quien(); v_hoy date := (now() at time zone 'America/Santiago')::date;
begin
  if coalesce(btrim(p_clave), '') = '' then raise exception 'Falta el aviso'; end if;
  if p_resultado is null then delete from public.cmp_fact_gestion where clave = p_clave; return; end if;
  if p_resultado not in ('espera', 'reclamado', 'corregido', 'aceptado') then raise exception 'Resultado desconocido: %', p_resultado; end if;
  insert into public.cmp_fact_gestion (clave, monto, resultado, volver_el, nota, por, at)
  values (p_clave, coalesce(p_monto, 0), p_resultado, case p_resultado when 'aceptado' then null when 'corregido' then v_hoy + 1 else greatest(coalesce(p_volver, v_hoy + 7), v_hoy + 1) end, nullif(btrim(p_nota), ''), v_quien, now())
  on conflict (clave) do update set monto = excluded.monto, resultado = excluded.resultado, volver_el = excluded.volver_el, nota = excluded.nota, por = excluded.por, at = now();
end $$;

-- Cuántas asociaciones automáticas deshizo después una persona, desde una fecha
create or replace function public.fn_cmp_fact_corregidas(p_desde timestamptz) returns integer
language sql stable security definer set search_path = public as $$
  select count(distinct a.libro_id)::int from public.cmp_fact_sugerencia a join public.cmp_fact_sugerencia b on b.libro_id = a.libro_id and b.oc_id = a.oc_id and b.estado = 'desasociada' and b.id > a.id
   where a.estado = 'automatica' and (p_desde is null or b.resuelta_at >= p_desde)
$$;

-- Al abrir la pantalla: parea lo que otra pantalla haya asociado y dice cómo está el agente
create or replace function public.fn_cmp_fact_estado() returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión'; end if;
  perform public.fn_cmp_fact_parear();
  return jsonb_build_object(
    'auto', coalesce((select valor from public.config_sistema where clave = 'facturas_oc_auto'), 'no') = 'si',
    'puede', exists (select 1 from public.usuarios u where u.auth_uid = auth.uid() and coalesce(u.activo, true) and u.rol in ('admin', 'dir_general', 'dir_negocios', 'analista', 'jefe_admin_finanzas', 'contabilidad')),
    'gerencia', exists (select 1 from public.usuarios u where u.auth_uid = auth.uid() and coalesce(u.activo, true) and u.rol in ('admin', 'dir_general')),
    'por_leer', (select count(*) from public.fn_cmp_fact_por_leer(500)),
    'corrida', (select to_jsonb(c) from public.cmp_fact_corrida c where c.fin is not null order by c.id desc limit 1),
    'automaticas', (select count(distinct libro_id) from public.cmp_fact_sugerencia where estado = 'automatica'), 'corregidas', public.fn_cmp_fact_corregidas(null));
end $$;

-- Encender o apagar que el agente asocie solo. Lo decide gerencia.
create or replace function public.fn_cmp_fact_auto(p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.usuarios u where u.auth_uid = auth.uid() and coalesce(u.activo, true) and u.rol in ('admin', 'dir_general')) then raise exception 'Solo gerencia puede cambiar esto'; end if;
  update public.config_sistema set valor = case when p_on then 'si' else 'no' end, updated_at = now() where clave = 'facturas_oc_auto';
  if not found then insert into public.config_sistema (clave, valor) values ('facturas_oc_auto', case when p_on then 'si' else 'no' end); end if;
end $$;

-- ─── 10. Lo que hace el agente ───

-- Documentos que falta leer: nuevos, o con error hace más de 6 horas (hasta 5 intentos)
create or replace function public.fn_cmp_fact_por_leer(p_limite integer default 60)
returns table (libro_id uuid, folio text, url text) language sql stable security definer set search_path = public as $$
  select l.id, l.folio, l.url_pdf
    from public.libro_compras l left join public.cmp_dte d on d.libro_id = l.id
   where l.codigo_sii in ('33', '34', '56', '61') and coalesce(l.anulado, false) = false and l.fecha_emision >= date '2026-01-01' and l.url_pdf ~ '/get_dte/[0-9]+'
     and (d.libro_id is null or (d.estado = 'error' and d.intentos < 5 and d.leida_at < now() - interval '6 hours'))
     and public.fn_rut_norm(l.rut_proveedor) in (select public.fn_rut_norm(p.rut) from public.ordenes_compra o join public.proveedores p on p.id = o.proveedor_id where o.tipo_oc = 'Nacional' and o.estado <> 'Borrador')
   order by l.fecha_emision desc, l.folio desc limit greatest(p_limite, 0)
$$;

create or replace function public.fn_cmp_dte_error(p_libro uuid, p_error text, p_sin_xml boolean default false) returns void
language sql security definer set search_path = public as $$
  insert into public.cmp_dte as d (libro_id, estado, error) values (p_libro, case when p_sin_xml then 'sin_xml' else 'error' end, left(p_error, 300))
  on conflict (libro_id) do update set estado = excluded.estado, error = excluded.error, intentos = d.intentos + 1, leida_at = now() where d.estado <> 'leida'
$$;

-- Facturas cuya recepción hay que buscar en BSALE: las nuevas, y cada día las que aún no están completas (hasta 60 días)
create or replace function public.fn_cmp_fact_por_verificar(p_limite integer default 60)
returns table (libro_id uuid, folio text, fecha date, docs text[]) language sql stable security definer set search_path = public, extensions as $$
  select f.libro_id, f.folio, f.fecha, case when cardinality(f.guias) > 0 then f.guias else public.fn_cmp_docs(f.folio) end
    from public.v_cmp_fact_factura f
   where f.lectura = 'leida' and f.uds > 0 and (f.bsale_at is null or (f.bsale_at < now() - interval '18 hours' and f.fecha >= current_date - 60 and f.bs_uds is distinct from f.uds))
   order by f.bsale_at nulls first, f.fecha desc limit greatest(p_limite, 0)
$$;

-- Guarda las recepciones de stock que BSALE tiene para esos documentos y cambia la variante por nuestro SKU
create or replace function public.fn_cmp_bsale_guardar(p_libro uuid, p_recepciones jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.cmp_bsale_recepcion as b (id_bsale, doc, fecha, nota, sucursal, uds, valor, detalle, leida_at)
  select (r->>'id')::bigint, ltrim(r->>'doc', '0'), (r->>'fecha')::date, r->>'nota', r->>'sucursal', coalesce(d.uds, 0), coalesce(d.valor, 0), coalesce(d.detalle, '[]'::jsonb), now()
    from jsonb_array_elements(coalesce(p_recepciones, '[]'::jsonb)) r
    left join lateral (select sum((x->>'uds')::numeric) uds, sum((x->>'uds')::numeric * coalesce((x->>'costo')::numeric, 0)) valor,
                              jsonb_agg(jsonb_build_object('sku', m.sku, 'uds', (x->>'uds')::numeric, 'costo', (x->>'costo')::numeric)) detalle
                         from jsonb_array_elements(coalesce(r->'detalle', '[]'::jsonb)) x
                         left join lateral (select s.sku from public.inv_sku_meta s where s.variant_id = (x->>'variante')::bigint order by s.activo desc nulls last limit 1) m on true) d on true
  on conflict (id_bsale) do update set doc = excluded.doc, fecha = excluded.fecha, nota = excluded.nota, sucursal = excluded.sucursal, uds = excluded.uds, valor = excluded.valor, detalle = excluded.detalle, leida_at = now();
  update public.cmp_dte set bsale_at = now() where libro_id = p_libro;
end $$;

-- Busca en el banco los pagos sin factura que calzan al peso con una factura impaga: así no se avisa «sin pagar» ni se paga dos veces.
-- Criterio de JP: solo calces exactos; y como el banco limita cada transferencia, varias del mismo día al mismo proveedor son un solo pago.
create or replace function public.fn_cmp_fact_pagos() returns integer
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  create temp table if not exists tmp_fact_pago (libro_id uuid, fecha date, monto numeric, como text, folios text[], n_transf int, bruto numeric) on commit drop;
  delete from tmp_fact_pago where true;
  insert into tmp_fact_pago
  with fac as materialized (
    select s.libro_id, ltrim(s.folio, '0') folio, s.rut, s.fecha, s.saldo from public.v_cmp_fact_saldo s where not s.anulada and s.saldo > 100
  ), p as materialized (
    select v.pago_id, v.fecha, v.rut_proveedor rut, v.disponible, v.monto bruto, coalesce(v.glosa, '') || ' ' || coalesce(v.motivo, '') txt from public.v_pagos_disponibles v where v.disponible > 100 and v.es_pago_final and v.fuente <> 'tarjeta'
  ), folio as (
    -- La glosa nombra las facturas («Pago facturas 720 722 723») y la suma de sus saldos es el pago
    select p.pago_id, p.fecha, p.disponible, p.bruto, array_agg(f.libro_id) ids, array_agg(f.folio order by f.folio) folios
      from p cross join lateral (select distinct m[1] num from regexp_matches(p.txt, '\m0*([0-9]{3,8})\M', 'g') m) x join fac f on f.folio = x.num and (p.rut is null or p.rut = f.rut) and f.fecha between p.fecha - 400 and p.fecha + 60
     where p.txt ~* 'fac?t' group by p.pago_id, p.fecha, p.disponible, p.bruto, f.rut having abs(sum(f.saldo) - p.disponible) <= 100
  ), pago as (
    select rut, fecha, disponible monto, 1 n_transf, bruto from p where rut is not null and pago_id not in (select pago_id from folio)
    union all
    select rut, fecha, sum(disponible), count(*)::int, sum(bruto) from p where rut is not null and pago_id not in (select pago_id from folio) group by rut, fecha having count(*) > 1
  ), calce as (
    select g.rut, g.fecha, g.monto, g.n_transf, g.bruto, f.libro_id, f.folio, count(*) over (partition by g.rut, g.fecha, g.monto, g.n_transf) facturas, count(*) over (partition by f.libro_id) pagos
      from pago g join fac f on f.rut = g.rut and abs(f.saldo - g.monto) <= 100 and f.fecha <= g.fecha + 60
  )
  select distinct on (y.libro_id) y.* from (
    select unnest(ids) libro_id, fecha, disponible, 'folio' como, folios, 1 n_transf, nullif(bruto, disponible) bruto from folio
    union all select libro_id, fecha, monto, 'monto', array[folio], n_transf, nullif(bruto, monto) from calce where facturas = 1 and pagos = 1) y order by y.libro_id, y.como, y.fecha desc;
  delete from public.cmp_fact_pago p where not exists (select 1 from tmp_fact_pago t where t.libro_id = p.libro_id);
  insert into public.cmp_fact_pago as p (libro_id, fecha, monto, como, folios, n_transf, bruto) select t.libro_id, t.fecha, t.monto, t.como, t.folios, t.n_transf, t.bruto from tmp_fact_pago t
  on conflict (libro_id) do update set fecha = excluded.fecha, monto = excluded.monto, como = excluded.como, folios = excluded.folios, n_transf = excluded.n_transf, bruto = excluded.bruto where (p.fecha, p.monto, p.folios) is distinct from (excluded.fecha, excluded.monto, excluded.folios);
  select count(*) into n from public.cmp_fact_pago;
  return n;
end $$;

-- Cierra la lectura: busca pagos, parea, propone y, si está encendido, asocia. El tope de 60 s lo toma PostgREST de la función; el normal es 8 s.
-- Freno: si las personas corrigieron 3 asociaciones suyas en 30 días, desde que se encendió, se apaga solo y vuelve a pedir confirmación.
create or replace function public.fn_cmp_fact_cerrar(p_corrida bigint, p_leidas integer, p_sin_leer integer, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions set statement_timeout = '60s' as $$
declare v jsonb; v_auto boolean; v_desde timestamptz; v_pagos int; v_error text := p_error;
begin
  select valor = 'si', greatest(coalesce(updated_at, now() - interval '30 days'), now() - interval '30 days') into v_auto, v_desde from public.config_sistema where clave = 'facturas_oc_auto';
  if v_auto and public.fn_cmp_fact_corregidas(v_desde) >= 3 then
    update public.config_sistema set valor = 'no', updated_at = now() where clave = 'facturas_oc_auto';
    v_auto := false; v_error := 'Dejó de asociar solo: en el último mes se corrigieron 3 de sus asociaciones.';
  end if;
  v := public.fn_cmp_fact_sugerir(coalesce(v_auto, false));
  v_pagos := public.fn_cmp_fact_pagos();
  update public.cmp_fact_corrida set fin = now(), leidas = p_leidas, sin_leer = p_sin_leer, asociadas = (v->>'asociadas')::int, sugeridas = (v->>'por_confirmar')::int, pagos = v_pagos, error = left(v_error, 500),
         banco_al = (select max(m.fecha) from public.movimientos_bancarios m where coalesce(m.origen, 'banco') in ('banco', 'cartola_pdf') and m.fecha <= current_date) where id = p_corrida;
  return v || jsonb_build_object('pagos', v_pagos);
end $$;

-- ─── 11. Permisos ───

do $do$
declare t text; f text;
begin
  -- Todos los que entran a Compras leen; se escribe solo con las funciones de arriba
  foreach t in array array['cmp_dte', 'cmp_dte_linea', 'cmp_bsale_recepcion', 'cmp_fact_sugerencia', 'cmp_fact_gestion', 'cmp_fact_pago', 'cmp_fact_corrida'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_lectura', t);
    execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_lectura', t);
  end loop;
  foreach t in array array['v_cmp_fact_oc_producto', 'v_cmp_fact_oc_de', 'v_cmp_fact_codigo', 'v_cmp_fact_doc', 'v_cmp_fact_saldo', 'v_cmp_fact_recibido', 'v_cmp_fact_oc_item', 'v_cmp_fact_oc', 'v_cmp_fact_factura', 'v_cmp_fact_proveedor', 'v_cmp_fact_aviso'] loop
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated, service_role', t);
  end loop;
  -- Reglas de lectura y consultas: cualquiera con sesión
  foreach f in array array['fn_cmp_oc_citada(text)', 'fn_cmp_docs(text)', 'fn_cmp_medidas(text)', 'fn_cmp_medidas_calzan(integer[], integer[])', 'fn_cmp_palabras(text)', 'fn_cmp_linea_uds(text, numeric)', 'fn_cmp_danadas(text)', 'fn_cmp_factor(numeric, numeric, numeric, numeric)',
      'fn_cmp_parecido(text, integer[], text[], numeric, numeric, text, integer[], text[], numeric, numeric)', 'fn_cmp_miles(numeric)', 'fn_cmp_fact_donde(numeric, text, numeric)', 'fn_cmp_fact_candidatas(uuid[])',
      'fn_cmp_fact_asociar(uuid, text)', 'fn_cmp_fact_aceptar(bigint[])', 'fn_cmp_fact_desasociar(uuid, text)', 'fn_cmp_fact_descartar(uuid, text, text)', 'fn_cmp_fact_gestionar(text, numeric, text, text, date)', 'fn_cmp_fact_estado()', 'fn_cmp_fact_auto(boolean)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
  -- Solo el agente
  foreach f in array array['fn_cmp_dte_guardar(uuid, jsonb)', 'fn_cmp_dte_error(uuid, text, boolean)', 'fn_cmp_fact_parear(uuid[])', 'fn_cmp_fact_sugerir(boolean)', 'fn_cmp_fact_por_leer(integer)', 'fn_cmp_fact_por_verificar(integer)',
      'fn_cmp_bsale_guardar(uuid, jsonb)', 'fn_cmp_fact_pagos()', 'fn_cmp_fact_corregidas(timestamptz)', 'fn_cmp_fact_cerrar(bigint, integer, integer, text)', 'fn_cmp_fact_quien()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $do$;

-- ─── 12. Tarea diaria ───

-- Parte apagada: hasta que gerencia la encienda en la pantalla, el agente solo propone
insert into public.config_sistema (clave, valor, descripcion)
select 'facturas_oc_auto', 'no', 'Compras › Facturas por OC: si = el agente asocia solo las facturas de confianza alta; no = solo propone (28-12-2026)'
 where not exists (select 1 from public.config_sistema where clave = 'facturas_oc_auto');

-- Todos los días 11:12 UTC: después del libro de compras (bsale-sync-compras-diario, 11:00) y antes del correo del Vigía OC (11:30)
do $do$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('cmp-agente-facturas-diario', '12 11 * * *', $job$
  SELECT net.http_post(
    url := 'https://hutrxzxygjkemgcirqid.supabase.co/functions/v1/cmp-agente-facturas',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-key', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'asis_cron_key')),
    body := '{"origen":"cron","limite":80}'::jsonb,
    timeout_milliseconds := 150000);
$job$);
  end if;
end $do$;
