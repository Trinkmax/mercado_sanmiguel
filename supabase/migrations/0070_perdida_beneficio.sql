-- ============================================================
-- 0070 · La pérdida del beneficio, con un botón (03/12/2026)
--
-- Audio de Franco del 03/12/2026: «necesitaría que vos me dejes un botón donde yo pueda aplicar la
-- pérdida o no del beneficio. Cosa que si se me pasa el día, se aplica automáticamente, pero si
-- quiero lo pueda sacar».
--
-- El beneficio por pago en término (15 % en Expensas Cobradas) se pierde solo al pasar el
-- vencimiento, y no había forma de devolverlo: la carpeta 33 pagó noviembre un día tarde, justo el
-- total con el beneficio, y quedó debiendo los $ 345.000 de diferencia. Se sigue perdiendo solo.
-- Lo nuevo es `cargos.mantiene_beneficio`: si el Líder lo decide, ese cargo se paga con el
-- beneficio aunque se pague después del vencimiento.
--
-- 1) La regla, en todos los lugares que la miran: se paga con el beneficio hasta el vencimiento, O
--    si lo mantiene. El vencimiento no cambia: lo que debe sigue vencido, pero sin la pérdida.
-- 2) aplicar_perdida_beneficio: el Líder la saca o la vuelve a aplicar, antes o después del
--    vencimiento y también si ya está pago. Lo que había pagado de más queda a favor y va a sus
--    otras deudas. Con `p_simular` hace la cuenta entera y la deshace (la vista previa).
-- 3) private.pasar_lo_pagado: el paso de la plata de rehacer_cargo (0069), suelto, para que lo usen
--    los dos: contra otro cargo (corregir) o contra el mismo (volver a contarlo).
-- No se mueve plata de ninguna caja: los cobros quedan con su monto, cambia qué pagan.
-- ============================================================

-- ---------- 1) La decisión ----------
alter table public.cargos add column if not exists mantiene_beneficio boolean not null default false;
alter table public.cargos add column if not exists beneficio_por uuid references auth.users (id) on delete set null;
alter table public.cargos add column if not exists beneficio_en timestamptz;
comment on column public.cargos.mantiene_beneficio is
  'El Líder decidió que no pierda el beneficio por pago en término: se paga con el beneficio aunque se pague después del vencimiento (0070).';
comment on column public.cargos.beneficio_por is
  'Quién decidió por última vez si pierde el beneficio o no (0070).';
comment on column public.cargos.beneficio_en is
  'Cuándo se decidió por última vez si pierde el beneficio o no (0070).';

-- ---------- 2) La regla, donde se imputa la plata ----------

-- El algoritmo de imputación (0055): cambia solo cuándo vale el beneficio.
create or replace function private.imputar_pago_en(p_pago uuid, p_cliente uuid, p_monto numeric, p_cargo_primero uuid, p_segmento text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_hoy date := private.hoy_ar();
  v_dia date;
  v_org uuid;
  v_restante numeric := round(coalesce(p_monto, 0), 2);
  v_cargo record;
  v_objetivo numeric;
  v_saldo numeric;
  v_aplicar numeric;
  v_detalle jsonb := '[]'::jsonb;
begin
  -- 0048: el cobro vale por el día de SU caja (una caja de un día anterior que se carga
  -- después): quien pagó en término ese día conserva el beneficio aunque se registre tarde.
  select p.org_id, least(c.fecha, v_hoy) into v_org, v_dia
  from public.pagos p
  join public.cajas c on c.id = p.caja_id
  where p.id = p_pago;
  if v_org is null then
    raise exception 'Cobro inexistente';
  end if;

  for v_cargo in
    select c.id, c.monto, c.monto_pagado, c.descuento_pronto_pago, c.vencimiento,
           c.mantiene_beneficio, c.codigo, c.descripcion, c.periodo
    from public.cargos c
    join public.conceptos co on co.id = c.concepto_id
    where c.cliente_id = p_cliente
      and c.estado in ('pendiente','parcial')
      -- 0052: con segmento, solo esos cargos (el Jefe le cobra a un puestero o a un empleado
      -- únicamente la cochera).
      and (p_segmento is null or co.segmento = p_segmento)
    order by coalesce(c.id = p_cargo_primero, false) desc, c.reconocimiento asc,
             c.periodo asc, co.orden_imputacion asc, c.creado_en asc
    for update of c
  loop
    exit when v_restante <= 0;
    -- 0070: también con el beneficio si el Líder decidió que no lo pierda.
    v_objetivo := case when v_dia <= v_cargo.vencimiento or v_cargo.mantiene_beneficio
      then private.monto_con_beneficio(v_cargo.monto, v_cargo.descuento_pronto_pago)
      else v_cargo.monto end;
    v_saldo := v_objetivo - v_cargo.monto_pagado;
    continue when v_saldo <= 0;
    v_aplicar := least(v_restante, v_saldo);

    insert into public.imputaciones (org_id, pago_id, cargo_id, monto)
    values (v_org, p_pago, v_cargo.id, v_aplicar);

    update public.cargos set
      monto_pagado = monto_pagado + v_aplicar,
      descuento_aplicado = case
        when v_aplicar = v_saldo and (v_dia <= vencimiento or mantiene_beneficio) then monto - v_objetivo
        else descuento_aplicado end,
      estado = case when v_aplicar = v_saldo
        then 'pagado'::public.estado_cargo else 'parcial'::public.estado_cargo end
    where id = v_cargo.id;

    v_detalle := v_detalle || jsonb_build_object(
      'cargo_id', v_cargo.id,
      'codigo', v_cargo.codigo,
      'descripcion', v_cargo.descripcion,
      'periodo', v_cargo.periodo,
      'monto', v_aplicar,
      'saldado', v_aplicar = v_saldo);
    v_restante := v_restante - v_aplicar;
  end loop;

  return jsonb_build_object('detalle', v_detalle, 'restante', greatest(v_restante, 0));
end $function$;
revoke all on function private.imputar_pago_en(uuid, uuid, numeric, uuid, text) from public, anon;
grant execute on function private.imputar_pago_en(uuid, uuid, numeric, uuid, text) to authenticated;

-- El saldo a favor (0055), con la misma regla.
create or replace function private.aplicar_saldo_favor(p_cliente uuid)
 returns numeric
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_hoy date := private.hoy_ar();
  v_org uuid;
  v_pago record;
  v_cargo record;
  v_restante numeric;
  v_objetivo numeric;
  v_saldo numeric;
  v_aplicar numeric;
  v_total numeric := 0;
begin
  select org_id into v_org from public.clientes where id = p_cliente for update;
  if v_org is null then return 0; end if;

  for v_pago in
    select p.id, p.monto - coalesce((select sum(i.monto) from public.imputaciones i where i.pago_id = p.id), 0) as credito
    from public.pagos p
    where p.cliente_id = p_cliente and not p.anulado
    order by p.fecha asc
  loop
    continue when v_pago.credito <= 0.009;
    v_restante := round(v_pago.credito, 2);

    for v_cargo in
      select c.id, c.monto, c.monto_pagado, c.descuento_pronto_pago, c.vencimiento, c.mantiene_beneficio
      from public.cargos c
      join public.conceptos co on co.id = c.concepto_id
      where c.cliente_id = p_cliente and c.estado in ('pendiente','parcial')
      order by c.reconocimiento asc, c.periodo asc, co.orden_imputacion asc, c.creado_en asc
      for update of c
    loop
      exit when v_restante <= 0;
      -- 0070: también con el beneficio si el Líder decidió que no lo pierda.
      v_objetivo := case when v_hoy <= v_cargo.vencimiento or v_cargo.mantiene_beneficio
        then private.monto_con_beneficio(v_cargo.monto, v_cargo.descuento_pronto_pago)
        else v_cargo.monto end;
      v_saldo := v_objetivo - v_cargo.monto_pagado;
      continue when v_saldo <= 0;
      v_aplicar := least(v_restante, v_saldo);

      -- 0023: queda marcado como "aplicado después" (el recibo viejo no cambia).
      insert into public.imputaciones (org_id, pago_id, cargo_id, monto, origen)
      values (v_org, v_pago.id, v_cargo.id, v_aplicar, 'saldo_favor');

      update public.cargos set
        monto_pagado = monto_pagado + v_aplicar,
        descuento_aplicado = case
          when v_aplicar = v_saldo and (v_hoy <= vencimiento or mantiene_beneficio) then monto - v_objetivo
          else descuento_aplicado end,
        estado = case when v_aplicar = v_saldo then 'pagado'::public.estado_cargo else 'parcial'::public.estado_cargo end
      where id = v_cargo.id;

      v_restante := v_restante - v_aplicar;
      v_total := v_total + v_aplicar;
    end loop;
    exit when v_restante > 0;
  end loop;
  return v_total;
end;
$function$;
revoke all on function private.aplicar_saldo_favor(uuid) from public, anon;
grant execute on function private.aplicar_saldo_favor(uuid) to authenticated;

-- ---------- 3) El paso de la plata, suelto ----------
-- Lo pagado de un cargo (cobros y saldo a favor) pasa a otro, en el orden en que entró y con la
-- regla de imputar_pago_en: para el beneficio vale el día de la caja de cada cobro, o el día en que
-- se aplicó el saldo a favor. Lo que no entra queda libre en su cobro (saldo a favor).
--   · p_a = null: no hay a dónde pasarlo, queda todo libre (se anuló).
--   · p_a = p_de: se vuelve a contar lo suyo (cambió si mantiene el beneficio).
-- Es el cuerpo de rehacer_cargo (0069). Quien llama ya bloqueó cliente → cargo.
create or replace function private.pasar_lo_pagado(p_de uuid, p_a uuid, out movido numeric, out liberado numeric)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hoy date := private.hoy_ar();
  v_a public.cargos;
  v_imp record;
  v_objetivo numeric;
  v_saldo numeric;
  v_aplicar numeric;
begin
  movido := 0;
  liberado := 0;
  if p_a = p_de then
    update public.cargos set monto_pagado = 0, descuento_aplicado = 0, estado = 'pendiente' where id = p_a;
  end if;

  for v_imp in
    select i.id, i.monto,
           case when i.origen = 'cobro' then least(cj.fecha, v_hoy)
                else (i.creado_en at time zone 'America/Argentina/Cordoba')::date end as dia
    from public.imputaciones i
    join public.pagos p on p.id = i.pago_id
    join public.cajas cj on cj.id = p.caja_id
    where i.cargo_id = p_de
    order by 3, p.fecha, i.creado_en
    for update of i
  loop
    v_aplicar := 0;
    if p_a is not null then
      select * into v_a from public.cargos where id = p_a;
      -- Si ya quedó saldado (con el beneficio, por lo que pagó en término), lo que pagó después no
      -- le paga el resto: queda libre.
      if v_a.estado <> 'pagado' then
        v_objetivo := case when v_imp.dia <= v_a.vencimiento or v_a.mantiene_beneficio
          then private.monto_con_beneficio(v_a.monto, v_a.descuento_pronto_pago)
          else v_a.monto end;
        v_saldo := v_objetivo - v_a.monto_pagado;
        v_aplicar := greatest(least(v_imp.monto, v_saldo), 0);
      end if;
    end if;
    if v_aplicar > 0 then
      update public.imputaciones set cargo_id = p_a, monto = v_aplicar where id = v_imp.id;
      update public.cargos set
        monto_pagado = monto_pagado + v_aplicar,
        descuento_aplicado = case when v_aplicar = v_saldo and (v_imp.dia <= vencimiento or mantiene_beneficio)
          then monto - v_objetivo else descuento_aplicado end,
        estado = case when v_aplicar = v_saldo
          then 'pagado'::public.estado_cargo else 'parcial'::public.estado_cargo end
      where id = p_a;
      movido := movido + v_aplicar;
    else
      delete from public.imputaciones where id = v_imp.id;
    end if;
    liberado := liberado + (v_imp.monto - v_aplicar);
  end loop;
end $$;
revoke all on function private.pasar_lo_pagado(uuid, uuid) from public, anon, authenticated;
comment on function private.pasar_lo_pagado(uuid, uuid) is
  'Pasa lo pagado de un cargo a otro (o lo vuelve a contar en el mismo) con la regla del cobro; lo que no entra queda libre. Devuelve cuánto quedó en el cargo y cuánto se liberó (0070).';

-- rehacer_cargo (0069), con el paso de la plata afuera. El corregido conserva la decisión del Líder.
create or replace function private.rehacer_cargo(
  p_cargo uuid,
  p_nuevo jsonb,                        -- como carpeta_concepto; {existe:false} = se anula sin reemplazo
  p_texto text,
  p_vencimiento date default null)      -- null = el que tenía
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_yo uuid := (select auth.uid());
  v_existe boolean := coalesce((p_nuevo ->> 'existe')::boolean, false);
  v_c public.cargos;
  v_nuevo public.cargos;
  v_paso record;
  v_aplicado numeric := 0;
begin
  select * into v_c from public.cargos where id = p_cargo;

  -- El cargo mal hecho queda anulado, con quién, cuándo y por qué (su plata se mueve abajo).
  update public.cargos set
    estado = 'anulado',
    anulado_por = v_yo,
    anulado_en = now(),
    anulado_motivo = left(p_texto, 500),
    anulado_pagado = v_c.monto_pagado
  where id = v_c.id;

  if v_existe then
    insert into public.cargos (
      org_id, periodo, cliente_id, concepto_id, codigo, descripcion, cantidad, precio_unitario,
      monto, descuento_pronto_pago, vencimiento, origen, creado_por, semanas_no_vino,
      mantiene_beneficio, beneficio_por, beneficio_en)
    values (
      v_c.org_id, v_c.periodo, v_c.cliente_id, v_c.concepto_id, v_c.codigo, p_nuevo ->> 'descripcion',
      (p_nuevo ->> 'cantidad')::numeric, (p_nuevo ->> 'precio_unitario')::numeric, (p_nuevo ->> 'monto')::numeric,
      (p_nuevo ->> 'descuento_pronto_pago')::numeric, coalesce(p_vencimiento, v_c.vencimiento), v_c.origen, v_yo,
      coalesce((p_nuevo ->> 'semanas_no_vino')::smallint, 0),
      v_c.mantiene_beneficio, v_c.beneficio_por, v_c.beneficio_en)
    returning * into v_nuevo;
  end if;

  -- Lo que ya estaba pagado pasa al cargo corregido; lo que no entra queda libre.
  select * into v_paso from private.pasar_lo_pagado(v_c.id, v_nuevo.id);
  update public.cargos set monto_pagado = 0, descuento_aplicado = 0 where id = v_c.id;

  -- Lo que quedó libre es saldo a favor del cliente y va a sus otras deudas, como siempre.
  if v_paso.liberado > 0.009 then
    v_aplicado := private.aplicar_saldo_favor(v_c.cliente_id);
  end if;

  return jsonb_build_object(
    'cargo_anulado', v_c.id,
    'cargo_nuevo', case when v_existe then v_nuevo.id end,
    'descripcion_anterior', v_c.descripcion,
    'monto_anterior', v_c.monto,
    'descripcion_nueva', case when v_existe then p_nuevo ->> 'descripcion' end,
    'monto_nuevo', case when v_existe then (p_nuevo ->> 'monto')::numeric end,
    'pagado', round(v_paso.movido, 2),
    'liberado', round(v_paso.liberado, 2),
    'aplicado', round(v_aplicado, 2));
end $$;
revoke all on function private.rehacer_cargo(uuid, jsonb, text, date) from public, anon, authenticated;
comment on function private.rehacer_cargo(uuid, jsonb, text, date) is
  'Anula un cargo con su rastro, hace el corregido (o ninguno) y le pasa lo pagado; lo que sobra queda a favor y va a sus otras deudas (0054, 0069, 0070).';

-- ---------- 4) La regla, donde se calcula lo que debe ----------

-- Deuda por cliente (0055): lo vencido que mantiene el beneficio sigue vencido, sin la pérdida.
create or replace view public.v_deuda_clientes with (security_invoker = true) as
 SELECT org_id,
    cliente_id,
    sum(
        CASE
            WHEN private.hoy_ar() <= vencimiento OR mantiene_beneficio THEN private.monto_con_beneficio(monto, descuento_pronto_pago)
            ELSE monto
        END - monto_pagado) AS deuda,
    count(*) AS cargos_pendientes,
    min(periodo) FILTER (WHERE NOT reconocimiento) AS periodo_mas_viejo,
    COALESCE(sum(
        CASE
            WHEN mantiene_beneficio THEN private.monto_con_beneficio(monto, descuento_pronto_pago)
            ELSE monto
        END - monto_pagado) FILTER (WHERE vencimiento < private.hoy_ar() AND NOT reconocimiento), 0::numeric) AS deuda_vencida,
    min(vencimiento) FILTER (WHERE vencimiento < private.hoy_ar() AND NOT reconocimiento) AS vencido_desde,
    min(vencimiento) FILTER (WHERE vencimiento >= private.hoy_ar()) AS proximo_vencimiento
   FROM cargos
  WHERE estado = ANY (ARRAY['pendiente'::estado_cargo, 'parcial'::estado_cargo])
  GROUP BY org_id, cliente_id;

-- El avance del mes (0061): cambia solo cuándo vale el beneficio en `falta`.
create or replace view public.v_avance_mes with (security_invoker = true) as
 WITH base AS (
         SELECT c.org_id,
            c.cliente_id,
            c.periodo,
            sum(c.monto) AS total,
            sum(c.monto_pagado) AS pagado,
            sum(
                CASE
                    WHEN c.estado = ANY (ARRAY['pendiente'::estado_cargo, 'parcial'::estado_cargo]) THEN GREATEST(
                    CASE
                        WHEN private.hoy_ar() <= c.vencimiento OR c.mantiene_beneficio THEN private.monto_con_beneficio(c.monto, c.descuento_pronto_pago)
                        ELSE c.monto
                    END - c.monto_pagado, 0::numeric)
                    ELSE 0::numeric
                END) AS falta,
            sum(c.semanas_no_vino)::integer AS semanas_no_vino
           FROM cargos c
          WHERE c.estado <> 'anulado'::estado_cargo AND (c.origen = ANY (ARRAY['generacion'::text, 'energia'::text]))
          GROUP BY c.org_id, c.cliente_id, c.periodo
        ), sem AS (
         SELECT b.org_id,
            b.cliente_id,
            b.periodo,
            b.total,
            b.pagado,
            b.falta,
            b.semanas_no_vino,
            GREATEST(cl.cuotas_mes - b.semanas_no_vino, 1) AS cuotas
           FROM base b
             JOIN clientes cl ON cl.id = b.cliente_id
        ), cub AS (
         SELECT s.org_id,
            s.cliente_id,
            s.periodo,
            s.total,
            s.pagado,
            s.falta,
            s.semanas_no_vino,
            s.cuotas,
                CASE
                    WHEN s.falta <= 0.009 THEN s.cuotas
                    ELSE LEAST((s.cuotas - 1)::numeric, COALESCE(floor(s.pagado * s.cuotas::numeric / NULLIF(s.pagado + s.falta, 0::numeric)), 0::numeric))::integer
                END AS cuotas_cubiertas
           FROM sem s
        )
 SELECT org_id,
    cliente_id,
    periodo,
    total,
    pagado,
    falta,
    cuotas,
    cuotas_cubiertas,
        CASE
            WHEN falta <= 0.009 THEN 0::numeric
            WHEN (cuotas - cuotas_cubiertas) <= 1 THEN falta
            ELSE LEAST(falta, round(total / cuotas::numeric, 2))
        END AS cuota_sugerida,
    semanas_no_vino
   FROM cub;

-- Las demás, parcheadas por anclas sobre la definición vigente (como 0060 y 0068): resumen del mes,
-- cocheras del Jefe, semanas que no vino y corregir un mes que ya pasó (el cargo que se rehace o se
-- vuelve a cargar conserva la decisión del Líder).
do $do$
declare
  v_fn text;
  v_def text;
  v_parche record;
begin
  foreach v_fn in array array[
    'public.resumen_conceptos(date)',
    'public.cocheras_para_cobrar(uuid)',
    'public.descontar_semanas(uuid, integer)',
    'public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean)'
  ] loop
    v_def := pg_get_functiondef(v_fn::regprocedure);
    for v_parche in
      select * from (values
        ('public.resumen_conceptos(date)',
          E'      then (case when v_hoy <= c.vencimiento\n',
          E'      then (case when v_hoy <= c.vencimiento or c.mantiene_beneficio  -- 0070\n'),
        -- Lo que el Líder decidió que no pierda ya es un beneficio otorgado, aunque falte pagarlo: si no,
        -- un mes vencido diría «si pagan fuera de término, hasta…».
        ('public.resumen_conceptos(date)',
          E'    sum(c.descuento_aplicado),\n',
          E'    sum(case when c.mantiene_beneficio and c.estado in (''pendiente'',''parcial'')\n'
          || E'      then c.monto - private.monto_con_beneficio(c.monto, c.descuento_pronto_pago)\n'
          || E'      else c.descuento_aplicado end),\n'),

        ('public.cocheras_para_cobrar(uuid)',
          E'c.periodo, c.vencimiento, c.estado,\n',
          E'c.periodo, c.vencimiento, c.estado, c.mantiene_beneficio,\n'),
        ('public.cocheras_para_cobrar(uuid)',
          E'           greatest((case when v_hoy <= c.vencimiento\n',
          E'           greatest((case when v_hoy <= c.vencimiento or c.mantiene_beneficio  -- 0070\n'),
        ('public.cocheras_para_cobrar(uuid)',
          E'(select sum(p.monto - p.monto_pagado) from pendientes p\n',
          E'(select sum(p.saldo) from pendientes p\n'),
        ('public.cocheras_para_cobrar(uuid)',
          E'''estado'', p.estado, ''monto'', p.monto,\n',
          E'''estado'', p.estado, ''monto'', p.monto, ''mantiene_beneficio'', p.mantiene_beneficio,\n'),

        ('public.descontar_semanas(uuid, integer)',
          E'    monto, descuento_pronto_pago, vencimiento, origen, creado_por, semanas_no_vino)\n',
          E'    monto, descuento_pronto_pago, vencimiento, origen, creado_por, semanas_no_vino,\n'
          || E'    mantiene_beneficio, beneficio_por, beneficio_en)\n'),
        ('public.descontar_semanas(uuid, integer)',
          E'    v_c.vencimiento, ''generacion'', v_yo, v_semanas)\n',
          E'    v_c.vencimiento, ''generacion'', v_yo, v_semanas,\n'
          || E'    v_c.mantiene_beneficio, v_c.beneficio_por, v_c.beneficio_en)\n'),
        ('public.descontar_semanas(uuid, integer)',
          E'    v_objetivo := case when v_imp.dia <= v_nuevo.vencimiento\n',
          E'    v_objetivo := case when v_imp.dia <= v_nuevo.vencimiento or v_nuevo.mantiene_beneficio  -- 0070\n'),
        ('public.descontar_semanas(uuid, integer)',
          E'case when v_aplicar = v_saldo and v_imp.dia <= vencimiento\n',
          E'case when v_aplicar = v_saldo and (v_imp.dia <= vencimiento or mantiene_beneficio)\n'),

        ('public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean)',
          E'      when v_c.anulado_pagado = private.monto_con_beneficio(v_c.monto, v_c.descuento_pronto_pago)\n',
          E'      when not v_c.mantiene_beneficio  -- 0070: si lo mantiene, no hace falta correrle el vencimiento\n'
          || E'           and v_c.anulado_pagado = private.monto_con_beneficio(v_c.monto, v_c.descuento_pronto_pago)\n'),
        ('public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean)',
          E'        monto, descuento_pronto_pago, vencimiento, origen, creado_por, semanas_no_vino)\n',
          E'        monto, descuento_pronto_pago, vencimiento, origen, creado_por, semanas_no_vino,\n'
          || E'        mantiene_beneficio, beneficio_por, beneficio_en)\n'),
        ('public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean)',
          E'        v_c.semanas_no_vino)\n',
          E'        v_c.semanas_no_vino, v_c.mantiene_beneficio, v_c.beneficio_por, v_c.beneficio_en)\n'),
        ('public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean)',
          E'then (case when private.hoy_ar() <= c.vencimiento\n',
          E'then (case when private.hoy_ar() <= c.vencimiento or c.mantiene_beneficio  -- 0070\n')
      ) as t(fn, ancla, nueva)
      where t.fn = v_fn
    loop
      if (length(v_def) - length(replace(v_def, v_parche.ancla, ''))) / length(v_parche.ancla) <> 1 then
        raise exception '%: el ancla no aparece una sola vez: %', v_fn, v_parche.ancla;
      end if;
      v_def := replace(v_def, v_parche.ancla, v_parche.nueva);
    end loop;
    execute v_def;
  end loop;
end $do$;

-- ---------- 5) El botón ----------
create or replace function public.aplicar_perdida_beneficio(
  p_cargo uuid,
  p_aplicar boolean,                    -- false = sacarla (mantiene el beneficio) · true = volver a aplicarla
  p_simular boolean default false)      -- hace la cuenta y la deshace: no guarda nada
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := private.org_actual();
  v_hoy date := private.hoy_ar();
  v_simular boolean := coalesce(p_simular, false);
  v_cliente uuid;
  v_c public.cargos;
  v_con_beneficio numeric;
  v_paso record;
  v_aplicado numeric := 0;
  v_debe_antes numeric;
  v_favor_antes numeric;
  v_paga_antes numeric;
  v_r jsonb;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if private.rol_actual() is distinct from 'lider' then
    raise exception 'La pérdida del beneficio la decide el Líder de Procesos';
  end if;
  if p_aplicar is null then raise exception 'Elegí si pierde el beneficio o no'; end if;

  select c.cliente_id into v_cliente from public.cargos c where c.id = p_cargo and c.org_id = v_org;
  if v_cliente is null then raise exception 'Ese cargo no existe. Recargá la página'; end if;
  if not private.puede_gestionar_cliente(v_cliente) then
    raise exception 'No tenés permiso sobre la cuenta de este cliente';
  end if;

  -- (c) Cliente → (d) cargo (§4.0-1/2): un cobro en paralelo espera o ya terminó.
  perform 1 from public.clientes where id = v_cliente for update;
  select * into v_c from public.cargos where id = p_cargo for update;
  if v_c.estado = 'anulado' then
    raise exception 'Ese cargo ya se corrigió o se anuló. Recargá la página';
  end if;
  v_con_beneficio := private.monto_con_beneficio(v_c.monto, v_c.descuento_pronto_pago);
  if v_con_beneficio >= v_c.monto then
    raise exception 'Eso no tiene beneficio por pago en término: no hay nada que perder';
  end if;
  -- Doble toque, o un reintento después de un corte: ya está como se pidió.
  if v_c.mantiene_beneficio = (not p_aplicar) then
    return jsonb_build_object('aplicar', p_aplicar, 'repetido', true);
  end if;
  if not p_aplicar and v_c.estado = 'pagado' and v_c.descuento_aplicado > 0 then
    raise exception 'Ese mes ya lo pagó con el beneficio: no hay pérdida que sacar';
  end if;

  select coalesce(max(d.deuda), 0) into v_debe_antes from public.v_deuda_clientes d where d.cliente_id = v_cliente;
  select coalesce(max(s.saldo_favor), 0) into v_favor_antes from public.v_saldo_favor s where s.cliente_id = v_cliente;
  -- Lo que sale ese cargo hoy (o lo que salió, si ya está pago).
  v_paga_antes := case
    when v_c.estado = 'pagado' then v_c.monto - v_c.descuento_aplicado
    when v_hoy <= v_c.vencimiento or v_c.mantiene_beneficio then v_con_beneficio
    else v_c.monto end;

  -- Todo lo que toca va en su propio bloque: al simular se deshace y solo queda la cuenta.
  begin
    update public.cargos set
      mantiene_beneficio = not p_aplicar,
      beneficio_por = (select auth.uid()),
      beneficio_en = now()
    where id = v_c.id;
    -- Lo suyo se vuelve a contar con la regla nueva: si pagó de más, sobra; si vuelve a perderlo y
    -- lo había pagado tarde, debe la diferencia.
    select * into v_paso from private.pasar_lo_pagado(v_c.id, v_c.id);
    if v_paso.liberado > 0.009 or p_aplicar then
      v_aplicado := private.aplicar_saldo_favor(v_cliente);
    end if;

    select * into v_c from public.cargos where id = v_c.id;
    v_r := jsonb_build_object(
      'aplicar', p_aplicar,
      'repetido', false,
      'paga_antes', v_paga_antes,
      'paga_despues', case
        when v_c.estado = 'pagado' then v_c.monto - v_c.descuento_aplicado
        when v_hoy <= v_c.vencimiento or v_c.mantiene_beneficio then v_con_beneficio
        else v_c.monto end,
      'pagado', v_c.monto_pagado,
      'saldado', v_c.estado = 'pagado',
      'liberado', round(v_paso.liberado, 2),
      'aplicado', round(v_aplicado, 2),
      'debe_antes', v_debe_antes,
      'debe_despues', (select coalesce(max(d.deuda), 0) from public.v_deuda_clientes d where d.cliente_id = v_cliente),
      'favor_antes', v_favor_antes,
      'favor_despues', (select coalesce(max(s.saldo_favor), 0) from public.v_saldo_favor s where s.cliente_id = v_cliente));

    if v_simular then
      raise exception using errcode = 'MS070', message = v_r::text;
    end if;
  exception when sqlstate 'MS070' then
    v_r := sqlerrm::jsonb || jsonb_build_object('simulado', true);
  end;
  return v_r;
end $$;
revoke all on function public.aplicar_perdida_beneficio(uuid, boolean, boolean) from public, anon;
grant execute on function public.aplicar_perdida_beneficio(uuid, boolean, boolean) to authenticated;
comment on function public.aplicar_perdida_beneficio(uuid, boolean, boolean) is
  'El Líder saca la pérdida del beneficio por pago en término de un cargo (lo paga con el beneficio aunque se pase del vencimiento) o la vuelve a aplicar. Lo pagado de más queda a favor y va a sus otras deudas. Con p_simular devuelve cómo queda la cuenta y no guarda nada (0070).';
