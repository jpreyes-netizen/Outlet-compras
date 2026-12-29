-- ════════════════════════════════════════════════════════════════════════════
-- Vuelta atrás de 2026-12-29_logistica_bitacora_calendario.sql
-- Deja vistas, funciones, disparadores y horarios como estaban el 29-12-2026.
--
-- Publicar antes la versión anterior de la app: la nueva lee columnas que aquí se quitan
-- (si se corre primero esto, las pantallas siguen, con la regla anterior).
-- Conserva los datos cargados: justificaciones, plazos y lo detectado en Personas quedan en
-- tablas con sufijo _respaldo, para poder volver a cargarlos.
-- ════════════════════════════════════════════════════════════════════════════

-- 1 · Horarios
do $do$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'bitacora-vencimiento-diario') then
      perform cron.unschedule('bitacora-vencimiento-diario');
    end if;
    perform cron.schedule('bitacora-reporte-diario', '0 22 * * 1-6', 'SELECT fn_bitacora_enviar_reporte()');
  end if;
end $do$;

-- 2 · Disparadores
drop trigger if exists tg_log_bit_calendario_plan on public.planificador_documentos;
drop trigger if exists tg_log_bit_calendario_exc on public.log_bit_excepciones;
drop trigger if exists tg_log_bitacora_exige_validacion on public.log_bitacora;
create trigger tg_log_bitacora_exige_validacion before insert or update of estado on public.log_bitacora
  for each row execute function public.fn_cierre_exige_validacion();

-- 3 · Vistas anteriores
drop view if exists public.v_log_bit_cumplimiento;
drop view if exists public.v_log_bitacora_resumen;
drop view if exists public.v_log_bit_eval;

create view public.v_log_bit_eval with (security_invoker = on) as
WITH cfg AS (
         SELECT COALESCE(( SELECT config_sistema.valor
                   FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_plazo_hora'::text), '09:00'::text)::time without time zone AS plazo_h,
            COALESCE(( SELECT config_sistema.valor
                   FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_reglas_v2_desde'::text), '2026-12-04'::text)::date AS v2
        ), esp AS (
         SELECT ck.sucursal_codigo,
            count(*)::integer AS n
           FROM v_log_bit_checklist ck
          GROUP BY ck.sucursal_codigo
        ), cats AS (
         SELECT cc.sucursal_codigo,
            count(*)::integer AS n
           FROM log_bit_check_categorias cc
          WHERE cc.activo
          GROUP BY cc.sucursal_codigo
        ), lin AS (
         SELECT e.bitacora_id,
            count(*)::integer AS lineas,
            count(*) FILTER (WHERE e.avance IS NOT NULL)::integer AS marcadas,
            count(*) FILTER (WHERE e.avance = 'REALIZADO'::text)::integer AS realizadas,
            count(*) FILTER (WHERE e.avance = 'PARCIAL'::text)::integer AS parciales,
            count(*) FILTER (WHERE e.avance = 'NO_REALIZADO'::text)::integer AS no_realizadas,
            count(*) FILTER (WHERE e.avance = 'NO_APLICA'::text)::integer AS no_aplica,
            count(*) FILTER (WHERE e.realizada_valida)::integer AS realizadas_validas,
            count(*) FILTER (WHERE e.na_valido)::integer AS na_validos,
            count(*) FILTER (WHERE e.na_sin_motivo)::integer AS na_sin_motivo,
            count(*) FILTER (WHERE e.na_no_admitido)::integer AS na_no_admitido,
            count(*) FILTER (WHERE e.contradiccion)::integer AS contradicciones,
            count(*) FILTER (WHERE e.incoherente)::integer AS incoherentes,
            count(*) FILTER (WHERE e.avance IS NOT NULL AND NOT e.en_checklist)::integer AS fuera_checklist
           FROM v_log_bit_lineas_eval e
          GROUP BY e.bitacora_id
        ), ck AS (
         SELECT k.bitacora_id,
            count(*) FILTER (WHERE k.no_revisada OR k.ordenada IS NOT NULL AND k.en_ubicacion IS NOT NULL AND k.etiquetada IS NOT NULL AND k.sin_danos IS NOT NULL AND k.acceso_despejado IS NOT NULL)::integer AS revisadas
           FROM log_bitacora_cat_check k
          GROUP BY k.bitacora_id
        ), x AS (
         SELECT b.id AS bitacora_id,
            b.fecha,
            b.sucursal_codigo,
            b.estado,
            b.fecha >= cfg.v2 AS reglas_v2,
            COALESCE((b.enviado_at AT TIME ZONE 'America/Santiago'::text) > ((b.fecha + 1)::timestamp without time zone + cfg.plazo_h::interval), false) AS tardia,
            COALESCE(es.n, 0) + COALESCE(l.fuera_checklist, 0) AS esperadas,
            COALESCE(l.lineas, 0) AS lineas,
            COALESCE(l.marcadas, 0) AS marcadas,
            COALESCE(l.realizadas, 0) AS realizadas,
            COALESCE(l.parciales, 0) AS parciales,
            COALESCE(l.no_realizadas, 0) AS no_realizadas,
            COALESCE(l.no_aplica, 0) AS no_aplica,
            COALESCE(l.realizadas_validas, 0) AS realizadas_validas,
            COALESCE(l.na_validos, 0) AS na_validos,
            COALESCE(l.na_sin_motivo, 0) AS na_sin_motivo,
            COALESCE(l.na_no_admitido, 0) AS na_no_admitido,
            COALESCE(l.contradicciones, 0) AS contradicciones,
            COALESCE(l.incoherentes, 0) AS incoherentes,
            COALESCE(ct.n, 0) AS n_cat,
            COALESCE(k.revisadas, 0) AS cat_revisadas,
            COALESCE(b.validado_por = 'SISTEMA'::text, false) AS validacion_auto
           FROM log_bitacora b
             CROSS JOIN cfg
             LEFT JOIN esp es ON es.sucursal_codigo = b.sucursal_codigo
             LEFT JOIN cats ct ON ct.sucursal_codigo = b.sucursal_codigo
             LEFT JOIN lin l ON l.bitacora_id = b.id
             LEFT JOIN ck k ON k.bitacora_id = b.id
        )
 SELECT bitacora_id,
    fecha,
    sucursal_codigo,
    estado,
    reglas_v2,
    tardia,
    esperadas,
    lineas,
    marcadas,
    realizadas,
    parciales,
    no_realizadas,
    no_aplica,
    realizadas_validas,
    na_validos,
    na_sin_motivo,
    na_no_admitido,
    contradicciones,
    incoherentes,
    n_cat,
    cat_revisadas,
    validacion_auto,
        CASE
            WHEN NOT reglas_v2 THEN NULL::text[]
            ELSE array_remove(ARRAY[
            CASE
                WHEN tardia THEN 'Enviada fuera de plazo'::text
                ELSE NULL::text
            END,
            CASE
                WHEN marcadas < esperadas THEN (esperadas - marcadas) || ' actividad(es) sin responder'::text
                ELSE NULL::text
            END,
            CASE
                WHEN n_cat > 0 AND cat_revisadas < n_cat THEN 'Cierre de bodega incompleto'::text
                ELSE NULL::text
            END,
            CASE
                WHEN (parciales + no_realizadas) > 0 THEN (parciales + no_realizadas) || ' incumplimiento(s)'::text
                ELSE NULL::text
            END,
            CASE
                WHEN na_sin_motivo > 0 THEN na_sin_motivo || ' "No aplica" sin motivo'::text
                ELSE NULL::text
            END,
            CASE
                WHEN na_no_admitido > 0 THEN '"No aplica" en actividad diaria'::text
                ELSE NULL::text
            END,
            CASE
                WHEN contradicciones > 0 THEN contradicciones || ' contradicción(es) con el WMS'::text
                ELSE NULL::text
            END,
            CASE
                WHEN incoherentes > 0 THEN 'Realizado con tema "sin…"'::text
                ELSE NULL::text
            END], NULL::text)
        END AS desvios
   FROM x;

create view public.v_log_bitacora_resumen with (security_invoker = on) as
SELECT b.id,
    b.fecha,
    b.sucursal_codigo,
    b.estado,
    b.responsable_nombre,
    COALESCE(v.lineas, 0)::bigint AS actividades,
    COALESCE(v.realizadas, 0)::bigint AS realizadas,
    COALESCE(v.parciales, 0)::bigint AS parciales,
    COALESCE(v.no_realizadas, 0)::bigint AS no_realizadas,
    COALESCE(v.no_aplica, 0)::bigint AS no_aplica,
        CASE
            WHEN v.reglas_v2 THEN round(100.0 * v.realizadas_validas::numeric / NULLIF(v.marcadas - v.na_validos, 0)::numeric, 1)
            ELSE round(100.0 * v.realizadas::numeric / NULLIF(v.marcadas - v.no_aplica, 0)::numeric, 1)
        END AS pct_cumplimiento,
    COALESCE(v.na_validos, 0) AS na_validos,
    COALESCE(v.no_aplica - v.na_validos, 0) AS na_invalidos,
    COALESCE(v.contradicciones, 0) AS contradicciones,
    COALESCE(v.reglas_v2, false) AS reglas_v2,
    COALESCE(v.validacion_auto, false) AS validacion_auto,
    b.validado_nombre,
    v.desvios,
    COALESCE(b.estado = 'ENVIADO'::text AND v.reglas_v2 AND cardinality(v.desvios) > 0, false) AS requiere_revision
   FROM log_bitacora b
     LEFT JOIN v_log_bit_eval v ON v.bitacora_id = b.id;

create view public.v_log_bit_cumplimiento as
WITH cfg AS (
         SELECT COALESCE(( SELECT config_sistema.valor
                   FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_inicio_obligatorio'::text), '2026-10-01'::text)::date AS inicio,
            string_to_array(COALESCE(( SELECT config_sistema.valor
                   FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_dias_obligatorios'::text), '1,2,3,4,5,6'::text), ','::text)::integer[] AS dias,
            COALESCE(( SELECT config_sistema.valor
                   FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_plazo_hora'::text), '09:00'::text)::time without time zone AS plazo_h,
            string_to_array(COALESCE(( SELECT config_sistema.valor
                   FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_bodegas'::text), 'cd_mp,lg,mp,la'::text), ','::text) AS bods,
            (now() AT TIME ZONE 'America/Santiago'::text) AS ahora,
            COALESCE(( SELECT config_sistema.valor
                   FROM config_sistema
                  WHERE config_sistema.clave = 'bitacora_reglas_v2_desde'::text), '2026-12-04'::text)::date AS v2
        ), grid AS (
         SELECT s.codigo AS sucursal_codigo,
            s.nombre AS bodega,
            d.d::date AS fecha,
            EXTRACT(isodow FROM d.d)::integer = ANY (cfg.dias) AS es_dia_habil
           FROM cfg
             JOIN log_sucursales s ON s.codigo = ANY (cfg.bods)
             CROSS JOIN LATERAL generate_series(LEAST(cfg.inicio, COALESCE(( SELECT min(log_bitacora.fecha) AS min
                   FROM log_bitacora), cfg.inicio))::timestamp with time zone, cfg.ahora::date::timestamp with time zone, '1 day'::interval) d(d)
        ), esp AS (
         SELECT v_log_bit_checklist.sucursal_codigo,
            count(*)::integer AS esperadas
           FROM v_log_bit_checklist
          GROUP BY v_log_bit_checklist.sucursal_codigo
        ), cats AS (
         SELECT log_bit_check_categorias.sucursal_codigo,
            count(*)::integer AS n_cat
           FROM log_bit_check_categorias
          WHERE log_bit_check_categorias.activo
          GROUP BY log_bit_check_categorias.sucursal_codigo
        ), cc AS (
         SELECT log_bitacora_cat_check.bitacora_id,
            count(*) FILTER (WHERE log_bitacora_cat_check.no_revisada OR log_bitacora_cat_check.ordenada IS NOT NULL AND log_bitacora_cat_check.en_ubicacion IS NOT NULL AND log_bitacora_cat_check.etiquetada IS NOT NULL AND log_bitacora_cat_check.sin_danos IS NOT NULL AND log_bitacora_cat_check.acceso_despejado IS NOT NULL)::integer AS revisadas,
            count(*) FILTER (WHERE NOT log_bitacora_cat_check.no_revisada AND ('OBSERVADO'::text = log_bitacora_cat_check.ordenada OR 'OBSERVADO'::text = log_bitacora_cat_check.en_ubicacion OR 'OBSERVADO'::text = log_bitacora_cat_check.etiquetada OR 'OBSERVADO'::text = log_bitacora_cat_check.sin_danos OR 'OBSERVADO'::text = log_bitacora_cat_check.acceso_despejado))::integer AS observadas
           FROM log_bitacora_cat_check
          GROUP BY log_bitacora_cat_check.bitacora_id
        ), tur AS (
         SELECT log_bitacora_turnos.bitacora_id,
            count(*)::integer AS n_tur,
            count(*) FILTER (WHERE log_bitacora_turnos.presencia <> 'PRESENTE'::text)::integer AS ausencias,
            COALESCE(sum(log_bitacora_turnos.hh_extra), 0::numeric) AS hh_extra
           FROM log_bitacora_turnos
          GROUP BY log_bitacora_turnos.bitacora_id
        ), base AS (
         SELECT g.sucursal_codigo,
            g.bodega,
            g.fecha,
            g.es_dia_habil,
            ex.motivo AS excepcion,
            g.fecha >= cfg.inicio AND g.es_dia_habil AND ex.motivo IS NULL AS obligatorio,
            (g.fecha + 1)::timestamp without time zone + cfg.plazo_h::interval AS plazo_local,
            cfg.ahora,
            b.id AS bitacora_id,
            b.estado,
            b.responsable_nombre,
            b.enviado_at,
            (b.enviado_at AT TIME ZONE 'America/Santiago'::text) AS enviado_local,
            b.validado_nombre,
            b.validado_at,
            b.obs_validacion,
            COALESCE(v.esperadas, e.esperadas, 0) AS esperadas,
            COALESCE(v.marcadas, 0) AS marcadas,
            COALESCE(v.realizadas, 0) AS realizadas,
            COALESCE(v.parciales, 0) AS parciales,
            COALESCE(v.no_realizadas, 0) AS no_realizadas,
            COALESCE(v.no_aplica, 0) AS no_aplica,
            COALESCE(c.n_cat, 0) AS n_cat,
            COALESCE(k.revisadas, 0) AS cat_revisadas,
            COALESCE(k.observadas, 0) AS cat_observadas,
            COALESCE(t.n_tur, 0) AS n_turnos,
            COALESCE(t.ausencias, 0) AS ausencias,
            COALESCE(t.hh_extra, 0::numeric) AS hh_extra,
            COALESCE(v.realizadas_validas, 0) AS realizadas_validas,
            COALESCE(v.na_validos, 0) AS na_validos,
            COALESCE(v.na_sin_motivo, 0) AS na_sin_motivo,
            COALESCE(v.na_no_admitido, 0) AS na_no_admitido,
            COALESCE(v.contradicciones, 0) AS contradicciones,
            COALESCE(v.incoherentes, 0) AS incoherentes,
            g.fecha >= cfg.v2 AS reglas_v2,
            COALESCE(v.validacion_auto, false) AS validacion_auto,
            v.desvios
           FROM grid g
             CROSS JOIN cfg
             LEFT JOIN LATERAL ( SELECT x.motivo
                   FROM log_bit_excepciones x
                  WHERE x.fecha = g.fecha AND (x.sucursal_codigo IS NULL OR x.sucursal_codigo = g.sucursal_codigo)
                  ORDER BY x.sucursal_codigo
                 LIMIT 1) ex ON true
             LEFT JOIN log_bitacora b ON b.sucursal_codigo = g.sucursal_codigo AND b.fecha = g.fecha
             LEFT JOIN esp e ON e.sucursal_codigo = g.sucursal_codigo
             LEFT JOIN cats c ON c.sucursal_codigo = g.sucursal_codigo
             LEFT JOIN v_log_bit_eval v ON v.bitacora_id = b.id
             LEFT JOIN cc k ON k.bitacora_id = b.id
             LEFT JOIN tur t ON t.bitacora_id = b.id
          WHERE g.es_dia_habil OR b.id IS NOT NULL
        ), est AS (
         SELECT base.sucursal_codigo,
            base.bodega,
            base.fecha,
            base.es_dia_habil,
            base.excepcion,
            base.obligatorio,
            base.plazo_local,
            base.ahora,
            base.bitacora_id,
            base.estado,
            base.responsable_nombre,
            base.enviado_at,
            base.enviado_local,
            base.validado_nombre,
            base.validado_at,
            base.obs_validacion,
            base.esperadas,
            base.marcadas,
            base.realizadas,
            base.parciales,
            base.no_realizadas,
            base.no_aplica,
            base.n_cat,
            base.cat_revisadas,
            base.cat_observadas,
            base.n_turnos,
            base.ausencias,
            base.hh_extra,
            base.realizadas_validas,
            base.na_validos,
            base.na_sin_motivo,
            base.na_no_admitido,
            base.contradicciones,
            base.incoherentes,
            base.reglas_v2,
            base.validacion_auto,
            base.desvios,
                CASE
                    WHEN base.excepcion IS NOT NULL THEN 'EXCUSADO'::text
                    WHEN (base.estado = ANY (ARRAY['ENVIADO'::text, 'VALIDADO'::text, 'OBSERVADO'::text])) AND base.enviado_local <= base.plazo_local THEN 'A_TIEMPO'::text
                    WHEN base.estado = ANY (ARRAY['ENVIADO'::text, 'VALIDADO'::text, 'OBSERVADO'::text]) THEN 'TARDIO'::text
                    WHEN base.ahora <= base.plazo_local THEN 'EN_PLAZO'::text
                    WHEN base.bitacora_id IS NOT NULL THEN 'SIN_ENVIAR'::text
                    ELSE 'FALTANTE'::text
                END AS estado_registro
           FROM base
        )
 SELECT sucursal_codigo,
    bodega,
    fecha,
    es_dia_habil,
    excepcion,
    obligatorio,
    plazo_local,
    ahora,
    bitacora_id,
    estado,
    responsable_nombre,
    enviado_at,
    enviado_local,
    validado_nombre,
    validado_at,
    obs_validacion,
    esperadas,
    marcadas,
    realizadas,
    parciales,
    no_realizadas,
    no_aplica,
    n_cat,
    cat_revisadas,
    cat_observadas,
    n_turnos,
    ausencias,
    hh_extra,
    estado_registro,
    round(100.0 * marcadas::numeric / NULLIF(esperadas, 0)::numeric, 1) AS completitud_pct,
        CASE
            WHEN bitacora_id IS NULL THEN NULL::numeric
            WHEN reglas_v2 THEN round(100.0 * realizadas_validas::numeric / NULLIF(esperadas - na_validos, 0)::numeric, 1)
            ELSE round(100.0 * realizadas::numeric / NULLIF(esperadas - no_aplica, 0)::numeric, 1)
        END AS cumplimiento_pct,
    round(100.0 * no_aplica::numeric / NULLIF(esperadas, 0)::numeric, 1) AS no_aplica_pct,
        CASE
            WHEN n_cat = 0 THEN NULL::numeric
            ELSE round(100.0 * cat_revisadas::numeric / n_cat::numeric, 1)
        END AS cierre_pct,
    estado_registro = 'A_TIEMPO'::text AND marcadas >= esperadas AND (n_cat = 0 OR cat_revisadas >= n_cat) AND (NOT reglas_v2 OR na_sin_motivo = 0 AND na_no_admitido = 0 AND contradicciones = 0 AND incoherentes = 0) AS conforme,
    realizadas_validas,
    na_validos,
    na_sin_motivo,
    na_no_admitido,
    contradicciones,
    incoherentes,
    reglas_v2,
    validacion_auto,
    desvios,
    COALESCE(estado = 'ENVIADO'::text AND reglas_v2 AND cardinality(desvios) > 0, false) AS requiere_revision
   FROM est;

revoke all on public.v_log_bit_eval, public.v_log_bitacora_resumen, public.v_log_bit_cumplimiento from anon;
grant all on public.v_log_bit_eval, public.v_log_bitacora_resumen, public.v_log_bit_cumplimiento to authenticated, service_role;

-- 4 · Funciones anteriores
CREATE OR REPLACE FUNCTION public.fn_log_bit_autovalidar()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  n integer := 0;
  v_plazo time := COALESCE((SELECT valor FROM config_sistema WHERE clave = 'bitacora_plazo_hora'), '09:00')::time;
BEGIN
  UPDATE log_bitacora b
     SET estado = 'VALIDADO',
         validado_por = 'SISTEMA',
         validado_nombre = 'Validación automática',
         validado_at = now(),
         obs_validacion = 'Validada automáticamente: enviada a tiempo, completa, sin incumplimientos, '
                          || 'sin "No aplica" injustificados y sin contradicciones con el WMS.',
         updated_at = now()
    FROM v_log_bit_eval v
   WHERE v.bitacora_id = b.id
     AND b.estado = 'ENVIADO'
     AND v.reglas_v2
     AND cardinality(v.desvios) = 0
     AND (now() AT TIME ZONE 'America/Santiago') > ((b.fecha + 1)::timestamp + v_plazo::interval);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_log_bit_diario()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  out jsonb := '{}'::jsonb;
  n integer;
BEGIN
  BEGIN n := fn_log_bit_sync_dotacion(); out := out || jsonb_build_object('dotacion_desactivados', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('dotacion_error', SQLERRM); END;
  BEGIN n := fn_log_bit_refrescar_hhee(NULL); out := out || jsonb_build_object('hhee_actualizados', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('hhee_error', SQLERRM); END;
  BEGIN n := fn_log_bit_autovalidar(); out := out || jsonb_build_object('autovalidadas', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('autovalidar_error', SQLERRM); END;
  BEGIN n := fn_log_bit_tarea_mermas(); out := out || jsonb_build_object('tareas_mermas_nuevas', n);
  EXCEPTION WHEN OTHERS THEN out := out || jsonb_build_object('mermas_error', SQLERRM); END;
  RETURN out;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_bitacora_reporte_diario(p_fecha date DEFAULT NULL::date)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  f date := COALESCE(p_fecha, (now() AT TIME ZONE 'America/Santiago')::date);
  txt text := ''; bloque text; sin_reportar text; n_sin int; n_riesgo int;
  n_aj int; monto_aj numeric;
BEGIN
  txt := 'BITÁCORA DE OPERACIONES — ' || to_char(f, 'DD-MM-YYYY') || E'\n\n';
  txt := txt || E'CUMPLIMIENTO POR BODEGA\n';
  FOR bloque IN
    SELECT '· ' || s.nombre || ': ' ||
           CASE WHEN r.id IS NULL THEN 'SIN BITÁCORA'
                ELSE COALESCE(r.pct_cumplimiento::text,'—') || '% (' || r.estado || ')' ||
                     CASE WHEN (r.parciales + r.no_realizadas) > 0
                          THEN ' · ' || (r.parciales + r.no_realizadas) || ' incumplida(s)' ELSE '' END END
    FROM log_sucursales s
    LEFT JOIN v_log_bitacora_resumen r ON r.sucursal_codigo = s.codigo AND r.fecha = f
    WHERE s.codigo IN ('cd_mp','lg','mp','la') ORDER BY s.codigo
  LOOP txt := txt || bloque || E'\n'; END LOOP;

  SELECT count(*), string_agg(s.nombre, ', ' ORDER BY s.codigo) INTO n_sin, sin_reportar
  FROM log_sucursales s WHERE s.codigo IN ('cd_mp','lg','mp','la')
    AND NOT EXISTS (SELECT 1 FROM log_bitacora b WHERE b.sucursal_codigo=s.codigo AND b.fecha=f);
  IF n_sin > 0 THEN txt := txt || E'\n>> SIN REPORTAR: ' || sin_reportar || E'\n'; END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || a.nombre || COALESCE(' (' || l.tema || ')','') || ': ' ||
         CASE l.avance WHEN 'PARCIAL' THEN 'Parcial' ELSE 'No realizado' END ||
         ' — ' || COALESCE(l.motivo,'sin motivo'), E'\n' ORDER BY s.nombre, a.orden) INTO bloque
  FROM log_bitacora_lineas l JOIN log_bitacora b ON b.id=l.bitacora_id
  JOIN log_sucursales s ON s.codigo=b.sucursal_codigo
  JOIN log_bit_actividades a ON a.codigo=l.actividad_codigo
  WHERE b.fecha=f AND l.avance IN ('PARCIAL','NO_REALIZADO');
  IF bloque IS NOT NULL THEN txt := txt || E'\nINCUMPLIMIENTOS\n' || bloque || E'\n'; END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || t.nombre || ' ' || COALESCE(t.apellido,'') || ': ' ||
         tu.presencia || COALESCE(' — ' || tu.observacion,''), E'\n' ORDER BY s.nombre, t.nombre) INTO bloque
  FROM log_bitacora_turnos tu JOIN log_bitacora b ON b.id=tu.bitacora_id
  JOIN log_sucursales s ON s.codigo=b.sucursal_codigo
  JOIN log_trabajadores t ON t.id=tu.trabajador_id
  WHERE b.fecha=f AND tu.presencia <> 'PRESENTE';
  IF bloque IS NOT NULL THEN txt := txt || E'\nDOTACIÓN — NOVEDADES\n' || bloque || E'\n'; END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || e.categoria || ': ' ||
         array_to_string(e.puntos_observados,', ') || ' (' || e.dias_pendiente || ' día(s))' ||
         COALESCE(' — ' || e.observacion,''), E'\n' ORDER BY e.dias_pendiente DESC) INTO bloque
  FROM v_log_bit_cat_estado e JOIN log_sucursales s ON s.codigo=e.sucursal_codigo
  WHERE e.pendiente AND COALESCE(e.dias_pendiente,0) >= 3;
  IF bloque IS NOT NULL THEN txt := txt || E'\nCATEGORÍAS SIN REGULARIZAR (3+ días)\n' || bloque || E'\n'; END IF;

  -- ══ NUEVO: ajustes de inventario sin comprobante ══
  SELECT count(*), COALESCE(sum(dif_abs_clp),0) INTO n_aj, monto_aj
  FROM v_inv_ajuste_pendiente WHERE estado_respaldo = 'SIN_RESPALDO';
  IF n_aj > 0 THEN
    txt := txt || E'\nAJUSTES DE INVENTARIO SIN COMPROBANTE: ' || n_aj ||
           ' (' || to_char(monto_aj,'FM999G999G999') || ' CLP en diferencias)' || E'\n';
    bloque := NULL;
    SELECT string_agg('· ' || s.nombre || ' — ' || p.id || ' del ' || p.fecha ||
           ': ' || to_char(p.dif_abs_clp,'FM999G999G999') || ' CLP · ' ||
           p.dias_desde_cierre || ' días sin respaldar', E'\n' ORDER BY p.dias_desde_cierre DESC) INTO bloque
    FROM (SELECT * FROM v_inv_ajuste_pendiente
          WHERE estado_respaldo='SIN_RESPALDO' ORDER BY dias_desde_cierre DESC LIMIT 5) p
    JOIN log_sucursales s ON s.codigo = p.sucursal_codigo;
    IF bloque IS NOT NULL THEN txt := txt || bloque || E'\n'; END IF;
  END IF;

  bloque := NULL;
  SELECT string_agg('· ' || s.nombre || ' — ' || r.categoria || ': riesgo ' || r.indice_riesgo ||
         COALESCE(' · ' || r.dias_sin_inventario || ' días sin contar','') ||
         COALESCE(' · ERI ' || r.eri_historico || '%',''), E'\n' ORDER BY r.indice_riesgo DESC) INTO bloque
  FROM (SELECT * FROM v_log_cat_riesgo ORDER BY indice_riesgo DESC LIMIT 5) r
  JOIN log_sucursales s ON s.codigo=r.sucursal_codigo;
  IF bloque IS NOT NULL THEN txt := txt || E'\nPRIORIDAD DE INVENTARIO — TOP 5\n' || bloque || E'\n'; END IF;

  SELECT count(*) INTO n_riesgo FROM log_tareas
  WHERE estado IN ('PENDIENTE','EN_PROGRESO') AND fecha_limite IS NOT NULL AND fecha_limite < f;
  IF n_riesgo > 0 THEN txt := txt || E'\nTAREAS VENCIDAS: ' || n_riesgo || E'\n'; END IF;

  txt := txt || E'\nDetalle en el ERP: Logística → Bitácora.';
  RETURN txt;
END; $function$;

CREATE OR REPLACE FUNCTION public.fn_bitacora_enviar_reporte(p_fecha date DEFAULT NULL::date)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  f     date := COALESCE(p_fecha, (now() AT TIME ZONE 'America/Santiago')::date);
  cuerpo text;
  n_sin  int;
  asu    text;
  nid    text := 'NTF-BIT-' || to_char(f, 'YYYYMMDD');
BEGIN
  -- Idempotente: un solo envío por día
  IF EXISTS (SELECT 1 FROM notificaciones WHERE id = nid) THEN
    RETURN 'ya enviado para ' || f;
  END IF;

  cuerpo := fn_bitacora_reporte_diario(f);

  SELECT count(*) INTO n_sin FROM log_sucursales s
  WHERE s.codigo IN ('cd_mp','lg','mp','la')
    AND NOT EXISTS (SELECT 1 FROM log_bitacora b WHERE b.sucursal_codigo = s.codigo AND b.fecha = f);

  asu := 'Bitácora de operaciones ' || to_char(f, 'DD-MM') ||
         CASE WHEN n_sin > 0 THEN ' — ' || n_sin || ' bodega(s) sin reportar' ELSE ' — 4 bodegas al día' END;

  INSERT INTO notificaciones (id, tipo, destino_correo, destino_nombre, asunto, mensaje,
                              fecha_envio, estado, usuario, rol, fecha, hora)
  SELECT nid, 'Email', d.correo, d.nombre, asu, cuerpo,
          f, 'Pendiente', 'Sistema', 'director',
          to_char(f,'YYYY-MM-DD'), to_char(now() AT TIME ZONE 'America/Santiago','HH24:MI')
    FROM log_bit_destinatarios d WHERE d.activo AND d.tipo = 'DIRECTOR' ORDER BY d.id LIMIT 1;

  RETURN 'enviado para ' || f;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_asis_hhee_validador_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  sup_id text; sup_nom text; es_admin boolean; es_propio boolean;
BEGIN
  es_admin  := EXISTS (SELECT 1 FROM usuarios WHERE id = NEW.validado_por AND rol = 'admin');
  IF es_admin THEN RETURN NEW; END IF;
  es_propio := EXISTS (SELECT 1 FROM usuarios WHERE id = NEW.validado_por AND cod_contaline = NEW.cod_contaline);
  IF es_propio THEN
    RAISE EXCEPTION 'No puedes validar tus propias horas: las valida tu superior directo' USING ERRCODE = 'P0001';
  END IF;
  sup_id := (SELECT reporta_a FROM usuarios WHERE cod_contaline = NEW.cod_contaline AND activo LIMIT 1);
  IF sup_id IS NOT NULL AND NEW.validado_por <> sup_id THEN
    sup_nom := (SELECT nombre FROM usuarios WHERE id = sup_id);
    RAISE EXCEPTION 'Las horas de esta jefatura las valida %', COALESCE(sup_nom, sup_id) USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_log_bitacora_sello_envio()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.enviado_at IS NULL THEN
    NEW.enviado_at := OLD.enviado_at;
  END IF;
  IF NEW.estado = 'ENVIADO' AND NEW.enviado_at IS NULL THEN
    NEW.enviado_at := now();
  END IF;
  RETURN NEW;
END $function$;
-- Las columnas enviado_por y enviado_nombre de log_bitacora se conservan: guardan quién envió.

do $do$
declare v text;
begin
  v := pg_get_functiondef('public.fn_bitacora_informe_texto(date, text[], date)'::regprocedure);
  if position('NO_OPERATIVO' in v) > 0 then
    execute replace(v, $a$
        WHEN 'NO_OPERATIVO' THEN 'No operativo — ' || COALESCE(r.motivo_dia,'')$a$, '');
  end if;
end $do$;

-- 5 · Datos: se guardan aparte y la tabla de excepciones vuelve a lo que entiende la vista anterior
create table if not exists public.log_bit_excepciones_respaldo as select *, now() as respaldado_at from public.log_bit_excepciones;
create table if not exists public.log_bit_plazos_respaldo as select *, now() as respaldado_at from public.log_bit_plazos;
create table if not exists public.log_bitacora_pend_personas_respaldo as select *, now() as respaldado_at from public.log_bitacora_pend_personas;
alter table public.log_bit_excepciones_respaldo enable row level security;
alter table public.log_bit_plazos_respaldo enable row level security;
alter table public.log_bitacora_pend_personas_respaldo enable row level security;
revoke all on public.log_bit_excepciones_respaldo, public.log_bit_plazos_respaldo, public.log_bitacora_pend_personas_respaldo from anon, authenticated;
delete from public.log_bit_excepciones where not activo or resultado <> 'EXCLUIR';

-- 6 · Objetos nuevos
drop function if exists public.fn_log_bit_vencimiento();
drop function if exists public.fn_log_bit_pendientes_refrescar(text);
drop function if exists public.fn_log_bit_pendientes_dia(text, date);
drop function if exists public.fn_log_bit_aprobadores(text, date, boolean);
drop function if exists public.fn_log_bit_aprobadores_base(text, date, boolean);
drop function if exists public.fn_asis_directos_organigrama();
drop function if exists public.fn_asis_aprobador_organigrama(integer);
drop function if exists public.fn_log_bit_plazo_guardar(time, date);
drop function if exists public.fn_log_bit_plazo(text, date);
drop function if exists public.fn_log_bit_justificacion_anular(bigint, text);
drop function if exists public.fn_log_bit_justificar(date, text, text, text, text);
drop function if exists public.fn_log_bit_calendario_tg();
drop function if exists public.fn_log_bit_calendario_refrescar(date, date);
drop table if exists public.log_bitacora_pend_personas;
drop table if exists public.log_bit_calendario;
drop table if exists public.log_bit_plazos;

drop index if exists public.ux_log_bit_exc_activa;
alter table public.log_bit_excepciones drop constraint if exists log_bit_exc_resultado_chk;
alter table public.log_bit_excepciones drop constraint if exists log_bit_exc_tipo_chk;
alter table public.log_bit_excepciones
  drop column if exists tipo, drop column if exists resultado, drop column if exists comentario,
  drop column if exists creado_nombre, drop column if exists activo, drop column if exists anulado_por,
  drop column if exists anulado_nombre, drop column if exists anulado_at, drop column if exists anulado_motivo;
drop policy if exists log_bit_exc_leer on public.log_bit_excepciones;
drop policy if exists allow_all on public.log_bit_excepciones;
create policy allow_all on public.log_bit_excepciones for all to anon, authenticated using (true) with check (true);
grant all on public.log_bit_excepciones to authenticated, service_role;

delete from public.config_sistema where clave = 'bitacora_calendario_desde';
