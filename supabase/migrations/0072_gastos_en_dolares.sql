-- ============================================================
-- 0072 · Gastos en dólares (15/12/2026)
--
-- «Hoy hicimos un pago en dólares y no lo podemos registrar.» Dos cosas distintas:
--
--   1. Un gasto EN DÓLARES (algo que se compró en dólares): moneda = 'USD', monto_usd = los
--      dólares, y monto (siempre en pesos, para los totales del mes) = monto_usd × cotizacion.
--   2. Un gasto PAGADO CON DÓLARES (en pesos o en dólares): pago_en_dolares = true. Los dólares
--      salen de Tesorería (efectivo o banco en US$), nunca de la caja del día ni con un cheque.
--      · Gasto en pesos pagado con dólares: los pesos NO cambian (la factura era de $ 1.000.000);
--        monto_usd = los dólares que se entregaron y cotizacion = la del día o la que resulta
--        (pesos ÷ dólares) si se entregaron otros dólares.
--      · Gasto en dólares: los pesos se recalculan con la cotización del día del pago.
--
--   gastos.cotizacion_tipo  blue_compra · blue_venta · oficial_compra · oficial_venta (DolarHoy)
--                           o manual.
--   Pesos = dólares × cotización «hasta el redondeo al centavo» de los dos números (check
--   gastos_dolares_coherente: |monto − usd × cot| ≤ 0,005 × (usd + cot) + 0,01).
--
--   · flujo_caja resta lo pagado con dólares de los DÓLARES (efectivo o banco) y no de los pesos.
--   · pagar_gasto suma p_moneda (con qué se paga), p_usd, p_cotizacion y p_cotizacion_tipo (con
--     default: el código de antes sigue andando).
--   · revertir_pago_gasto: un gasto en pesos vuelve a pesos sin dólares; uno en dólares los guarda.
--   · Un gasto pagado no cambia moneda, dólares ni cotización: se deshace el pago (como el monto).
--
-- En producción se aplicó en tres tramos el 15/12: 0072a/0072b (primera versión: solo moneda)
-- y 0072c (pago_en_dolares, la tolerancia del redondeo y revertir_pago_gasto). Este archivo deja
-- el estado final desde la 0071.
-- ============================================================

alter table public.gastos
  add column if not exists moneda public.moneda not null default 'ARS',
  add column if not exists monto_usd numeric(14,2),
  add column if not exists cotizacion numeric(14,2),
  add column if not exists cotizacion_tipo text,
  add column if not exists pago_en_dolares boolean not null default false;

comment on column public.gastos.moneda is
  'En qué moneda es el gasto (0072). En USD, monto = monto_usd × cotizacion: los pesos para los totales del mes.';
comment on column public.gastos.monto_usd is
  'Dólares: los del gasto (moneda USD) o los que se entregaron al pagar con dólares un gasto en pesos.';
comment on column public.gastos.cotizacion is 'Pesos por dólar (moneda USD o pagado con dólares).';
comment on column public.gastos.pago_en_dolares is
  'Se pagó con dólares de Tesorería (0072): flujo_caja lo resta de los dólares, no de los pesos. Solo por pagar_gasto.';
comment on column public.gastos.cotizacion_tipo is
  'De dónde salió la cotización: blue_compra, blue_venta, oficial_compra, oficial_venta (DolarHoy) o manual.';

alter table public.gastos drop constraint if exists gastos_dolares_coherente;
-- Con «is not null» explícito: un CHECK que da NULL pasa (un gasto en dólares sin cotización
-- entraba en la primera versión, probada el 15/12).
alter table public.gastos add constraint gastos_dolares_coherente check (
  case when moneda = 'ARS' and not pago_en_dolares
    then monto_usd is null and cotizacion is null and cotizacion_tipo is null
    else monto_usd is not null and cotizacion is not null and cotizacion_tipo is not null
      and monto_usd > 0
      and cotizacion > 0
      and cotizacion_tipo in ('blue_compra','blue_venta','oficial_compra','oficial_venta','manual')
      and abs(monto - monto_usd * cotizacion) <= 0.005 * (monto_usd + cotizacion) + 0.01
  end);

-- Los dólares salen solo de Tesorería.
alter table public.gastos drop constraint if exists gastos_dolares_tesoreria;
alter table public.gastos add constraint gastos_dolares_tesoreria check (
  not pago_en_dolares or (estado = 'pagado' and pagado_desde = 'tesoreria'));

-- Se cargan y se corrigen (sin pagar) como el monto: con permiso de columna. pago_en_dolares,
-- solo por pagar_gasto / revertir_pago_gasto.
grant insert (moneda, monto_usd, cotizacion, cotizacion_tipo) on public.gastos to authenticated;
grant update (moneda, monto_usd, cotizacion, cotizacion_tipo) on public.gastos to authenticated;


-- ------------------------------------------------------------
-- Un gasto pagado no cambia su moneda, sus dólares ni su cotización.
-- ------------------------------------------------------------
create or replace function private.tg_proteger_gasto()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if new.estado is distinct from old.estado
     and not (old.estado = 'pendiente' and new.estado = 'anulado') then
    raise exception 'El estado del gasto se cambia con sus botones: Pagar, Deshacer pago o Anular';
  end if;
  if old.estado = 'pagado' then
    if new.monto is distinct from old.monto then
      raise exception 'Deshacé el pago para cambiar el monto';
    end if;
    if new.rubro_id is distinct from old.rubro_id or new.periodo is distinct from old.periodo then
      raise exception 'Deshacé el pago para cambiar el rubro o el mes';
    end if;
    -- 0072
    if new.moneda is distinct from old.moneda
       or new.monto_usd is distinct from old.monto_usd
       or new.cotizacion is distinct from old.cotizacion
       or new.cotizacion_tipo is distinct from old.cotizacion_tipo then
      raise exception 'Deshacé el pago para cambiar los dólares o la cotización';
    end if;
  end if;
  return new;
end $function$;


-- ------------------------------------------------------------
-- pagar_gasto: + p_moneda (con qué se paga; null = la moneda del gasto), p_usd, p_cotizacion,
-- p_cotizacion_tipo (con default). Con dólares: solo desde Tesorería (efectivo o banco en US$).
--   · Gasto en pesos: los pesos no cambian; p_usd = los dólares entregados (obligatorio);
--     p_cotizacion null = la que resulta (pesos ÷ dólares, «manual»).
--   · Gasto en dólares: pesos = round(usd × cotización del pago, 2); null = los del gasto.
--     Pagado con pesos, igual: los pesos que valían esos dólares ese día.
-- ------------------------------------------------------------
drop function if exists public.pagar_gasto(uuid, text, public.medio_pago, date, uuid);
drop function if exists public.pagar_gasto(uuid, text, public.medio_pago, date, uuid, public.moneda, numeric, numeric, text);

create function public.pagar_gasto(
  p_gasto uuid,
  p_origen text,
  p_medio public.medio_pago default 'efectivo'::public.medio_pago,
  p_fecha date default null::date,
  p_caja uuid default null::uuid,
  p_moneda public.moneda default null,
  p_usd numeric default null,
  p_cotizacion numeric default null,
  p_cotizacion_tipo text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_org uuid := private.org_actual();
  v_rol public.rol_usuario := private.rol_actual();
  v_hoy date := private.hoy_ar();
  v_gasto public.gastos;
  v_caja public.cajas;
  v_caja_id uuid := p_caja;
  v_nueva uuid;
  v_fecha date;
  v_medio public.medio_pago := coalesce(p_medio, 'efectivo');
  v_etiqueta text;
  v_efectivo numeric;
  v_arqueo jsonb;
  v_pago public.moneda;        -- 0072: con qué se paga
  v_usd numeric;
  v_cot numeric;
  v_cot_tipo text;
  v_pesos numeric;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if v_rol is null or v_rol not in ('admin','tesoreria','lider') then
    raise exception 'No tenés permiso para pagar gastos';
  end if;

  -- 0072: los dólares salen solo de Tesorería (antes de abrir una caja para nada).
  if p_moneda = 'USD' and p_origen is distinct from 'tesoreria' then
    raise exception 'Los dólares salen de Tesorería: elegí Tesorería (efectivo o banco en dólares)';
  end if;

  if p_origen = 'caja' then
    if v_medio <> 'efectivo' then
      raise exception 'De la caja del día solo sale efectivo';
    end if;

    if v_caja_id is null then
      select c.id into v_caja_id from public.cajas c
      where c.org_id = v_org and c.tipo = 'administracion' and c.fecha = private.dia_caja();  -- 0068
      if v_caja_id is null then
        if v_rol = 'tesoreria' then
          raise exception 'Todavía no hay caja de Administración hoy: pagalo desde Tesorería o elegí otro día';
        end if;
        -- §4.0-4: nunca "if not exists … insert".
        insert into public.cajas (org_id, tipo, fecha, abierta_por)
        values (v_org, 'administracion', private.dia_caja(), (select auth.uid()))  -- 0068
        on conflict (org_id, tipo, fecha) do nothing
        returning id into v_nueva;
        if v_nueva is not null then
          v_caja_id := v_nueva;
          perform private.registrar_evento_caja(v_caja_id, 'apertura', 'Abierta al pagar un gasto');
        else
          select c.id into v_caja_id from public.cajas c
          where c.org_id = v_org and c.tipo = 'administracion' and c.fecha = private.dia_caja();  -- 0068
        end if;
      end if;
    end if;

    -- (b) caja for update ANTES que el gasto; el estado se valida después del bloqueo.
    select * into v_caja from public.cajas where id = v_caja_id and org_id = v_org for update;
    if not found then raise exception 'Esa caja no existe. Actualizá la página.'; end if;
    if v_caja.tipo <> 'administracion' then
      raise exception 'Elegí una caja de administración';
    end if;
    if v_caja.estado = 'validada' then
      raise exception 'La caja del % ya la validó tesorería: elegí otro día o pagalo desde Tesorería',
        to_char(v_caja.fecha, 'DD/MM');
    end if;
    v_fecha := v_caja.fecha;

  elsif p_origen = 'tesoreria' then
    if v_medio not in ('efectivo','transferencia') then
      raise exception 'Elegí efectivo o banco';
    end if;
    v_fecha := coalesce(p_fecha, v_hoy);
    if v_fecha > v_hoy then
      raise exception 'La fecha de pago no puede ser futura';
    end if;
    v_caja_id := null;
  else
    raise exception 'Elegí de dónde sale la plata';
  end if;

  -- (e) gasto for update
  select * into v_gasto from public.gastos where id = p_gasto and org_id = v_org for update;
  if not found then raise exception 'Ese gasto no existe. Actualizá la página.'; end if;

  -- 0072: con qué se paga (null = la moneda del gasto).
  v_pago := coalesce(p_moneda, v_gasto.moneda);

  -- 0029: reintento del mismo pago (se cortó la red y no llegó la respuesta). Si esta misma
  -- persona lo acaba de pagar igual (mismo origen, medio, caja, fecha y moneda), se devuelve lo
  -- que ya quedó en vez de "ya no está pendiente": la pantalla muestra el pago hecho y no se duplica.
  if v_gasto.estado = 'pagado'
     and v_gasto.pagado_por = (select auth.uid())
     and v_gasto.pagado_desde = p_origen
     and v_gasto.medio_pago = v_medio
     and v_gasto.caja_id is not distinct from v_caja_id
     and v_gasto.fecha_pago = v_fecha
     and v_gasto.pago_en_dolares = (v_pago = 'USD')
     and v_gasto.pagado_en > now() - interval '15 minutes' then
    return jsonb_build_object(
      'caja_id', v_caja_id,
      'caja_fecha', case when v_caja_id is not null then v_caja.fecha end,
      'caja_estado', case when v_caja_id is not null then v_caja.estado::text end,
      'efectivo_caja', null,
      'fecha_pago', v_fecha,
      'arqueo_recalculado', false,
      'repetido', true,
      'moneda', case when v_gasto.pago_en_dolares then 'USD' else 'ARS' end,
      'usd', v_gasto.monto_usd,
      'cotizacion', v_gasto.cotizacion,
      'pesos', v_gasto.monto
    );
  end if;
  if v_gasto.estado <> 'pendiente' then
    raise exception 'El gasto ya no está pendiente. Actualizá la página.';
  end if;

  -- 0072: dólares, cotización y pesos del pago.
  if v_pago = 'USD' and p_origen <> 'tesoreria' then
    raise exception 'Los dólares salen de Tesorería: elegí Tesorería (efectivo o banco en dólares)';
  end if;
  if p_cotizacion is not null and p_cotizacion <= 0 then
    raise exception 'Poné a cuánto se tomó el dólar';
  end if;
  if p_usd is not null and p_usd <= 0 then
    raise exception 'Poné cuántos dólares salieron';
  end if;

  if v_gasto.moneda = 'USD' then
    -- Algo que se compró en dólares: los pesos son los de la cotización del día del pago.
    v_usd := round(coalesce(p_usd, v_gasto.monto_usd), 2);
    v_cot := round(coalesce(p_cotizacion, v_gasto.cotizacion), 2);
    v_cot_tipo := case when p_cotizacion is not null
                       then coalesce(nullif(trim(coalesce(p_cotizacion_tipo, '')), ''), 'manual')
                       else v_gasto.cotizacion_tipo end;
    v_pesos := round(v_usd * v_cot, 2);
  elsif v_pago = 'USD' then
    -- Un gasto en pesos pagado con dólares: los pesos no cambian.
    if p_usd is null then
      raise exception 'Poné cuántos dólares salieron';
    end if;
    v_pesos := v_gasto.monto;
    v_usd := round(p_usd, 2);
    if p_cotizacion is null then
      v_cot := round(v_pesos / v_usd, 2);
      v_cot_tipo := 'manual';
    else
      v_cot := round(p_cotizacion, 2);
      v_cot_tipo := coalesce(nullif(trim(coalesce(p_cotizacion_tipo, '')), ''), 'manual');
    end if;
    if abs(v_pesos - v_usd * v_cot) > 0.005 * (v_usd + v_cot) + 0.01 then
      raise exception 'A % por dólar, % son % y el gasto es de %: revisá los dólares o la cotización',
        private.tesoreria_pesos(v_cot), replace(private.tesoreria_pesos(v_usd), '$', 'US$'),
        private.tesoreria_pesos(round(v_usd * v_cot, 2)), private.tesoreria_pesos(v_pesos);
    end if;
  else
    v_usd := null;
    v_cot := null;
    v_cot_tipo := null;
    v_pesos := v_gasto.monto;
  end if;

  if v_usd is not null then
    if v_usd is null or v_usd <= 0 then
      raise exception 'Poné cuántos dólares salieron';
    end if;
    if v_cot is null or v_cot <= 0 then
      raise exception 'Poné a cuánto se tomó el dólar';
    end if;
    if v_cot_tipo is null or v_cot_tipo not in ('blue_compra','blue_venta','oficial_compra','oficial_venta','manual') then
      raise exception 'Elegí la cotización: blue, oficial u otro valor';
    end if;
    if v_pesos > 999999999999 then
      raise exception 'Revisá los dólares y la cotización: da un monto demasiado grande';
    end if;
  end if;

  select coalesce(nullif(trim(v_gasto.descripcion), ''), r.nombre, 'Gasto') into v_etiqueta
  from public.rubros_gasto r where r.id = v_gasto.rubro_id;
  v_etiqueta := coalesce(v_etiqueta, nullif(trim(v_gasto.descripcion), ''), 'Gasto');

  if v_caja_id is not null then
    perform private.registrar_evento_caja(v_caja_id, 'gasto_imputado',
      v_etiqueta || ' — ' || private.tesoreria_pesos(v_pesos)
      || case when v_caja.estado <> 'abierta' then ' (cargado después del cierre)' else '' end);
  end if;

  update public.gastos set
    estado = 'pagado',
    fecha_pago = v_fecha,
    medio_pago = v_medio,
    pagado_desde = p_origen,
    caja_id = v_caja_id,
    pagado_por = (select auth.uid()),
    pagado_en = now(),
    pago_en_dolares = (v_pago = 'USD'),   -- 0072
    monto_usd = v_usd,
    cotizacion = v_cot,
    cotizacion_tipo = v_cot_tipo,
    monto = v_pesos
  where id = p_gasto;

  if v_caja_id is not null then
    if v_caja.estado <> 'abierta' then
      -- El trigger recalcular_caja de M2 ya lo hizo; red de seguridad idempotente.
      perform private.recalcular_arqueo(v_caja_id);
      select c.total_efectivo into v_efectivo from public.cajas c where c.id = v_caja_id;
    elsif to_regprocedure('private.calcular_arqueo(uuid)') is not null then
      v_arqueo := private.calcular_arqueo(v_caja_id);
      v_efectivo := nullif(v_arqueo ->> 'efectivo', '')::numeric;
    end if;
  end if;

  return jsonb_build_object(
    'caja_id', v_caja_id,
    'caja_fecha', case when v_caja_id is not null then v_caja.fecha end,
    'caja_estado', case when v_caja_id is not null then v_caja.estado::text end,
    'efectivo_caja', v_efectivo,
    'fecha_pago', v_fecha,
    'arqueo_recalculado', v_caja_id is not null and v_caja.estado <> 'abierta',
    'repetido', false,
    'moneda', v_pago,
    'usd', v_usd,
    'cotizacion', v_cot,
    'pesos', v_pesos
  );
end $function$;

revoke all on function public.pagar_gasto(uuid, text, public.medio_pago, date, uuid, public.moneda, numeric, numeric, text) from public, anon;
grant execute on function public.pagar_gasto(uuid, text, public.medio_pago, date, uuid, public.moneda, numeric, numeric, text) to authenticated, service_role;


-- ------------------------------------------------------------
-- revertir_pago_gasto: deshacer un pago con dólares. Un gasto en pesos vuelve a pesos (sin
-- dólares ni cotización); uno en dólares guarda sus dólares y su última cotización.
-- ------------------------------------------------------------
create or replace function public.revertir_pago_gasto(p_gasto uuid, p_motivo text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_org uuid := private.org_actual();
  v_rol public.rol_usuario := private.rol_actual();
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
  v_caja_id uuid;
  v_caja public.cajas;
  v_gasto public.gastos;
  v_etiqueta text;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if v_rol is null or v_rol not in ('admin','tesoreria','lider') then
    raise exception 'No tenés permiso para deshacer pagos de gastos';
  end if;
  if v_motivo is null then
    raise exception 'Contá por qué deshacés el pago';
  end if;
  select g.caja_id into v_caja_id from public.gastos g where g.id = p_gasto and g.org_id = v_org;
  if not found then raise exception 'Ese gasto no existe. Actualizá la página.'; end if;
  if v_caja_id is not null then
    select * into v_caja from public.cajas where id = v_caja_id for update;
  end if;
  select * into v_gasto from public.gastos where id = p_gasto and org_id = v_org for update;
  if v_gasto.estado <> 'pagado' then
    raise exception 'Ese gasto no está pagado';
  end if;
  if v_gasto.caja_id is distinct from v_caja_id then
    raise exception 'El pago de este gasto cambió recién. Actualizá la página y probá de nuevo.';
  end if;
  if v_gasto.pagado_desde = 'cheque' then
    raise exception 'Se pagó con un cheque: resolvelo desde Cheques';
  end if;
  if v_caja_id is not null and v_caja.estado = 'validada' then
    raise exception 'La caja de ese día ya fue validada';
  end if;
  if v_caja_id is not null then
    select coalesce(nullif(trim(v_gasto.descripcion), ''), r.nombre, 'Gasto') into v_etiqueta
    from public.rubros_gasto r where r.id = v_gasto.rubro_id;
    perform private.registrar_evento_caja(v_caja_id, 'gasto_revertido',
      coalesce(v_etiqueta, 'Gasto') || ' — ' || private.tesoreria_pesos(v_gasto.monto) || ': ' || v_motivo);
  end if;
  update public.gastos set
    estado = 'pendiente',
    fecha_pago = null,
    medio_pago = null,
    pagado_desde = null,
    caja_id = null,
    pagado_por = null,
    pagado_en = null,
    comprobante_validado = false,
    validado_por = null,
    validado_en = null,
    pago_revertido_por = (select auth.uid()),
    pago_revertido_en = now(),
    pago_revertido_motivo = v_motivo,
    -- 0072
    pago_en_dolares = false,
    monto_usd = case when moneda = 'USD' then monto_usd end,
    cotizacion = case when moneda = 'USD' then cotizacion end,
    cotizacion_tipo = case when moneda = 'USD' then cotizacion_tipo end
  where id = p_gasto;
  if v_caja_id is not null and v_caja.estado <> 'abierta' then
    perform private.recalcular_arqueo(v_caja_id);
  end if;
end $function$;


-- ------------------------------------------------------------
-- flujo_caja: lo pagado con dólares resta de los DÓLARES (efectivo o banco en US$) desde el
-- saldo inicial de esa cuenta, y no de los pesos. Parche por anclas de una línea sobre la
-- definición vigente (0026 + 0053 + 0060): cada ancla tiene que aparecer exactamente una vez.
-- ------------------------------------------------------------
do $parche$
declare
  v_def text := pg_get_functiondef('public.flujo_caja()'::regprocedure);
  v_veces int;
  r record;
begin
  for r in
    select * from (values
      (1,
       E'        where g.org_id = v_org and g.estado = ''pagado'' and g.medio_pago = ''efectivo''\n',
       E'        where g.org_id = v_org and g.estado = ''pagado'' and g.medio_pago = ''efectivo'' and not g.pago_en_dolares  -- 0072\n'),
      (2,
       E'        where g.org_id = v_org and g.estado = ''pagado'' and g.medio_pago = ''transferencia''\n',
       E'        where g.org_id = v_org and g.estado = ''pagado'' and g.medio_pago = ''transferencia'' and not g.pago_en_dolares  -- 0072\n'),
      (3,
       E'  v_bco_usd := v_ini_bco_usd + m_bco_usd;\n',
       E'  v_bco_usd := v_ini_bco_usd + m_bco_usd;\n'
       || E'  -- 0072: gastos pagados con dólares de Tesorería.\n'
       || E'  v_ef_usd := v_ef_usd - coalesce((select sum(g.monto_usd) from public.gastos g\n'
       || E'      where g.org_id = v_org and g.estado = ''pagado'' and g.pago_en_dolares and g.medio_pago = ''efectivo''\n'
       || E'        and (d_ef_usd is null or g.fecha_pago >= d_ef_usd)), 0);\n'
       || E'  v_bco_usd := v_bco_usd - coalesce((select sum(g.monto_usd) from public.gastos g\n'
       || E'      where g.org_id = v_org and g.estado = ''pagado'' and g.pago_en_dolares and g.medio_pago = ''transferencia''\n'
       || E'        and (d_bco_usd is null or g.fecha_pago >= d_bco_usd)), 0);\n')
    ) as t(n, ancla, nuevo)
  loop
    v_veces := (length(v_def) - length(replace(v_def, r.ancla, ''))) / length(r.ancla);
    if v_veces <> 1 then
      raise exception 'flujo_caja: el ancla % aparece % veces (se esperaba 1)', r.n, v_veces;
    end if;
    v_def := replace(v_def, r.ancla, r.nuevo);
  end loop;
  execute v_def;
end
$parche$;
