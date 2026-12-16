-- ============================================================
-- 0073 · Mercado Pago, una cuenta más de Tesorería (16/12/2026)
--
-- Audio del 16/12/2026: «necesito que me agregues una forma de pago que se llame Mercado Pago,
-- porque tenemos otra cuenta en Mercado Pago y ahí no la podemos tildar». Ignacio eligió:
-- cobros y gastos, con su saldo, como el banco.
--
-- Un pago por Mercado Pago es una TRANSFERENCIA a (o desde) la cuenta de Mercado Pago: medio
-- 'transferencia' + mercadopago = true. Todo lo que ya trata las transferencias (titular, foto
-- del comprobante, conciliación, el renglón «Transferencias» de la caja, la rendición) sigue
-- igual; lo cargado hasta hoy queda en el banco (default false).
--
--   pagos / canon_camiones / ingresos_varios / gastos .mercadopago   boolean (solo transferencia)
--   saldos_iniciales.mercadopago   el saldo inicial de la cuenta (solo pesos)
--   cuenta_tesoreria + 'mercadopago'   ajustes, comisiones, ingresos y egresos de esa cuenta
--   tipo_mov_tesoreria + 'transferencia'   pasar plata entre el banco y Mercado Pago
--   depósito: efectivo → banco o Mercado Pago · extracción: banco o Mercado Pago → efectivo
--
--   registrar_cobro / cobrar_diario: la línea de transferencia trae transferencia.cuenta =
--     'mercadopago' (misma firma).
--   registrar_canon / registrar_ingreso / pagar_gasto / guardar_saldo_inicial: + p_mercadopago
--     (default false); registrar_movimiento_tesoreria: + p_destino (default null).
--   flujo_caja: pesos.mercadopago aparte del banco, sumado al total.
--
-- Los valores nuevos de los enum se aplicaron en una llamada aparte (tienen que quedar
-- commiteados antes de usarse).
-- ============================================================

alter type public.cuenta_tesoreria add value if not exists 'mercadopago';
alter type public.tipo_mov_tesoreria add value if not exists 'transferencia';

-- ------------------------------------------------------------
-- Columnas
-- ------------------------------------------------------------
alter table public.pagos add column if not exists mercadopago boolean not null default false;
alter table public.pagos drop constraint if exists pagos_mercadopago_transferencia;
alter table public.pagos add constraint pagos_mercadopago_transferencia
  check (not mercadopago or medio = 'transferencia');
comment on column public.pagos.mercadopago is 'Transferencia a la cuenta de Mercado Pago, no al banco (0073).';

alter table public.canon_camiones add column if not exists mercadopago boolean not null default false;
alter table public.canon_camiones drop constraint if exists canon_mercadopago_transferencia;
alter table public.canon_camiones add constraint canon_mercadopago_transferencia
  check (not mercadopago or medio = 'transferencia');
comment on column public.canon_camiones.mercadopago is 'Transferencia a la cuenta de Mercado Pago, no al banco (0073).';

alter table public.ingresos_varios add column if not exists mercadopago boolean not null default false;
alter table public.ingresos_varios drop constraint if exists ingresos_mercadopago_transferencia;
alter table public.ingresos_varios add constraint ingresos_mercadopago_transferencia
  check (not mercadopago or medio = 'transferencia');
comment on column public.ingresos_varios.mercadopago is 'Transferencia a la cuenta de Mercado Pago, no al banco (0073).';

alter table public.gastos add column if not exists mercadopago boolean not null default false;
alter table public.gastos drop constraint if exists gastos_mercadopago;
alter table public.gastos add constraint gastos_mercadopago check (
  not mercadopago
  or (estado = 'pagado' and pagado_desde = 'tesoreria' and medio_pago = 'transferencia' and not pago_en_dolares));
comment on column public.gastos.mercadopago is 'Pagado desde la cuenta de Mercado Pago de Tesorería (0073). Solo por pagar_gasto.';

alter table public.saldos_iniciales add column if not exists mercadopago boolean not null default false;
alter table public.saldos_iniciales drop constraint if exists saldos_iniciales_mercadopago;
alter table public.saldos_iniciales add constraint saldos_iniciales_mercadopago
  check (not mercadopago or (medio = 'transferencia' and moneda = 'ARS'));
alter table public.saldos_iniciales drop constraint if exists saldos_iniciales_org_medio_moneda_key;
alter table public.saldos_iniciales add constraint saldos_iniciales_org_medio_moneda_key
  unique (org_id, medio, moneda, mercadopago);
comment on column public.saldos_iniciales.mercadopago is 'Saldo inicial de la cuenta de Mercado Pago (transferencia en pesos, 0073).';

-- Depósito: efectivo → banco o Mercado Pago. Extracción: banco o Mercado Pago → efectivo.
-- Transferencia: entre el banco y Mercado Pago. Mercado Pago, solo en pesos.
alter table public.movimientos_tesoreria drop constraint if exists mov_tes_cuentas;
alter table public.movimientos_tesoreria add constraint mov_tes_cuentas check (
  (tipo in ('deposito','extraccion','transferencia')) = (cuenta_destino is not null)
  and (tipo <> 'deposito' or (cuenta = 'efectivo' and cuenta_destino in ('banco','mercadopago')))
  and (tipo <> 'extraccion' or (cuenta in ('banco','mercadopago') and cuenta_destino = 'efectivo'))
  and (tipo <> 'transferencia'
       or (cuenta in ('banco','mercadopago') and cuenta_destino in ('banco','mercadopago') and cuenta <> cuenta_destino)));
alter table public.movimientos_tesoreria drop constraint if exists mov_tes_mercadopago_pesos;
alter table public.movimientos_tesoreria add constraint mov_tes_mercadopago_pesos check (
  moneda = 'ARS' or (cuenta <> 'mercadopago' and cuenta_destino is distinct from 'mercadopago'));


-- ------------------------------------------------------------
-- Parches por anclas (cada ancla tiene que aparecer las veces esperadas).
-- ------------------------------------------------------------
create or replace function pg_temp.parchar(p_def text, p_anclas text[], p_nuevos text[], p_veces int[])
returns text language plpgsql as $f$
declare
  v_def text := p_def;
  v_veces int;
begin
  for i in 1 .. cardinality(p_anclas) loop
    v_veces := (length(v_def) - length(replace(v_def, p_anclas[i], ''))) / length(p_anclas[i]);
    if v_veces <> p_veces[i] then
      raise exception 'Ancla % aparece % veces (se esperaban %): %', i, v_veces, p_veces[i], left(p_anclas[i], 80);
    end if;
    v_def := replace(v_def, p_anclas[i], p_nuevos[i]);
  end loop;
  return v_def;
end $f$;

-- registrar_cobro y cobrar_diario: la línea de transferencia puede ir a Mercado Pago.
do $p$
declare
  v_fn text;
begin
  foreach v_fn in array array['public.registrar_cobro(uuid,uuid,jsonb,text,boolean,uuid,numeric)',
                              'public.cobrar_diario(uuid,uuid,integer,jsonb,date,text,uuid,numeric)'] loop
    execute pg_temp.parchar(pg_get_functiondef(v_fn::regprocedure),
      array[E'        titular_transferencia, comprobante_path, lote_id, linea)\n',
            E'        v_lote, v_n)\n      returning id into v_pago_id;'],
      array[E'        titular_transferencia, comprobante_path, lote_id, linea, mercadopago)\n',
            E'        v_lote, v_n,\n        v_medio = ''transferencia'' and coalesce(v_l#>>''{transferencia,cuenta}'', '''') = ''mercadopago'')  -- 0073\n      returning id into v_pago_id;'],
      array[1, 1]);
  end loop;
end $p$;

-- registrar_canon: + p_mercadopago (default false).
do $p$
declare
  v_def text := pg_get_functiondef('public.registrar_canon(uuid,integer,public.medio_pago,text,text,text,text,uuid,date,numeric)'::regprocedure);
begin
  v_def := pg_temp.parchar(v_def,
    array['p_monto numeric DEFAULT NULL::numeric)',
          E'         or v_prev.medio is distinct from p_medio then\n',
          E'    raise exception ''El canon se cobra en efectivo o por transferencia'';\n  end if;\n',
          E'      patente, destino, destino_detalle, espacio_id, ref)\n',
          E'      v_patente, v_destino, v_detalle, v_espacio, p_ref)\n'],
    array['p_monto numeric DEFAULT NULL::numeric, p_mercadopago boolean DEFAULT false)',
          E'         or v_prev.medio is distinct from p_medio\n         or v_prev.mercadopago is distinct from (coalesce(p_mercadopago, false) and p_medio = ''transferencia'') then\n',
          E'    raise exception ''El canon se cobra en efectivo o por transferencia'';\n  end if;\n  if coalesce(p_mercadopago, false) and p_medio <> ''transferencia'' then  -- 0073\n    raise exception ''Mercado Pago es una transferencia a la cuenta de Mercado Pago'';\n  end if;\n',
          E'      patente, destino, destino_detalle, espacio_id, ref, mercadopago)\n',
          E'      v_patente, v_destino, v_detalle, v_espacio, p_ref, coalesce(p_mercadopago, false) and p_medio = ''transferencia'')\n'],
    array[1, 1, 1, 1, 1]);
  execute v_def;
  drop function public.registrar_canon(uuid,integer,public.medio_pago,text,text,text,text,uuid,date,numeric);
end $p$;
revoke all on function public.registrar_canon(uuid,integer,public.medio_pago,text,text,text,text,uuid,date,numeric,boolean) from public, anon;
grant execute on function public.registrar_canon(uuid,integer,public.medio_pago,text,text,text,text,uuid,date,numeric,boolean) to authenticated, service_role;

-- registrar_ingreso: + p_mercadopago (default false).
do $p$
declare
  v_def text := pg_get_functiondef('public.registrar_ingreso(uuid,numeric,public.medio_pago,text,text,text,uuid,date)'::regprocedure);
begin
  v_def := pg_temp.parchar(v_def,
    array['p_ref uuid DEFAULT NULL::uuid, p_fecha date DEFAULT NULL::date)',
          E'         or v_prev.medio is distinct from p_medio then\n',
          E'    raise exception ''Se cobra en efectivo o por transferencia'';\n  end if;\n',
          E'      titular_transferencia, comprobante_path, ref, creado_por)\n',
          E'      v_monto, p_medio, v_titular, v_path, p_ref, v_uid)\n'],
    array['p_ref uuid DEFAULT NULL::uuid, p_fecha date DEFAULT NULL::date, p_mercadopago boolean DEFAULT false)',
          E'         or v_prev.medio is distinct from p_medio\n         or v_prev.mercadopago is distinct from (coalesce(p_mercadopago, false) and p_medio = ''transferencia'') then\n',
          E'    raise exception ''Se cobra en efectivo o por transferencia'';\n  end if;\n  if coalesce(p_mercadopago, false) and p_medio <> ''transferencia'' then  -- 0073\n    raise exception ''Mercado Pago es una transferencia a la cuenta de Mercado Pago'';\n  end if;\n',
          E'      titular_transferencia, comprobante_path, ref, creado_por, mercadopago)\n',
          E'      v_monto, p_medio, v_titular, v_path, p_ref, v_uid, coalesce(p_mercadopago, false) and p_medio = ''transferencia'')\n'],
    array[1, 1, 1, 1, 1]);
  execute v_def;
  drop function public.registrar_ingreso(uuid,numeric,public.medio_pago,text,text,text,uuid,date);
end $p$;
revoke all on function public.registrar_ingreso(uuid,numeric,public.medio_pago,text,text,text,uuid,date,boolean) from public, anon;
grant execute on function public.registrar_ingreso(uuid,numeric,public.medio_pago,text,text,text,uuid,date,boolean) to authenticated, service_role;

-- revertir_pago_gasto: deshacer un pago por Mercado Pago.
do $p$
begin
  execute pg_temp.parchar(pg_get_functiondef('public.revertir_pago_gasto(uuid,text)'::regprocedure),
    array[E'    pago_en_dolares = false,\n'],
    array[E'    pago_en_dolares = false,\n    mercadopago = false,  -- 0073\n'],
    array[1]);
end $p$;

-- anular_movimiento_tesoreria: nombres de las cuentas y de la transferencia entre cuentas.
do $p$
begin
  execute pg_temp.parchar(pg_get_functiondef('public.anular_movimiento_tesoreria(uuid,text)'::regprocedure),
    array['case v_mov.cuenta when ''efectivo'' then ''Efectivo'' else ''Banco'' end',
          'case v_mov.cuenta_destino when ''efectivo'' then ''Efectivo'' else ''Banco'' end',
          E'    when ''ingreso'' then ''Ingreso'' else ''Egreso'' end;'],
    array['case v_mov.cuenta when ''efectivo'' then ''Efectivo'' when ''mercadopago'' then ''Mercado Pago'' else ''Banco'' end',
          'case v_mov.cuenta_destino when ''efectivo'' then ''Efectivo'' when ''mercadopago'' then ''Mercado Pago'' else ''Banco'' end',
          E'    when ''ingreso'' then ''Ingreso'' when ''transferencia'' then ''Transferencia entre cuentas'' else ''Egreso'' end;'],
    array[2, 1, 1]);
end $p$;


-- ------------------------------------------------------------
-- pagar_gasto: + p_mercadopago (default false): una transferencia desde la cuenta de Mercado
-- Pago de Tesorería (solo pesos).
-- ------------------------------------------------------------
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
  p_cotizacion_tipo text default null,
  p_mercadopago boolean default false)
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
  v_mp boolean := coalesce(p_mercadopago, false);   -- 0073
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if v_rol is null or v_rol not in ('admin','tesoreria','lider') then
    raise exception 'No tenés permiso para pagar gastos';
  end if;

  -- 0072: los dólares salen solo de Tesorería (antes de abrir una caja para nada).
  if p_moneda = 'USD' and p_origen is distinct from 'tesoreria' then
    raise exception 'Los dólares salen de Tesorería: elegí Tesorería (efectivo o banco en dólares)';
  end if;
  -- 0073: Mercado Pago es una cuenta de Tesorería, en pesos (una transferencia desde ahí).
  if v_mp and (p_origen is distinct from 'tesoreria' or v_medio <> 'transferencia') then
    raise exception 'Mercado Pago es una cuenta de Tesorería: elegí Tesorería → Mercado Pago';
  end if;
  if v_mp and p_moneda = 'USD' then
    raise exception 'La cuenta de Mercado Pago es en pesos: los dólares salen del efectivo o del banco en dólares';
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
     and v_gasto.mercadopago = v_mp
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
  if v_mp and v_pago = 'USD' then
    raise exception 'La cuenta de Mercado Pago es en pesos: los dólares salen del efectivo o del banco en dólares';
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
    mercadopago = v_mp,                   -- 0073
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
    'pesos', v_pesos,
    'mercadopago', v_mp
  );
end $function$;

revoke all on function public.pagar_gasto(uuid, text, public.medio_pago, date, uuid, public.moneda, numeric, numeric, text, boolean) from public, anon;
grant execute on function public.pagar_gasto(uuid, text, public.medio_pago, date, uuid, public.moneda, numeric, numeric, text, boolean) to authenticated, service_role;


-- ------------------------------------------------------------
-- registrar_movimiento_tesoreria: + p_destino (default null).
--   depósito: efectivo → p_destino (banco o Mercado Pago; sin p_destino, banco)
--   extracción: p_cuenta (banco o Mercado Pago; si no, banco) → efectivo
--   transferencia: p_cuenta → p_destino, entre el banco y Mercado Pago
-- La comisión de un depósito sale de la cuenta donde se depositó.
-- ------------------------------------------------------------
drop function if exists public.registrar_movimiento_tesoreria(public.tipo_mov_tesoreria, public.moneda, public.cuenta_tesoreria, numeric, date, text, numeric, uuid);

create function public.registrar_movimiento_tesoreria(
  p_tipo public.tipo_mov_tesoreria,
  p_moneda public.moneda,
  p_cuenta public.cuenta_tesoreria,
  p_monto numeric,
  p_fecha date,
  p_descripcion text default null::text,
  p_comision numeric default null::numeric,
  p_ref uuid default null::uuid,
  p_destino public.cuenta_tesoreria default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_org uuid := private.org_actual();
  v_rol public.rol_usuario := private.rol_actual();
  v_hoy date := private.hoy_ar();
  v_monto numeric := round(coalesce(p_monto, 0), 2);
  v_comision numeric := round(coalesce(p_comision, 0), 2);
  v_desc text := nullif(trim(coalesce(p_descripcion, '')), '');
  v_cuenta public.cuenta_tesoreria := p_cuenta;
  v_destino public.cuenta_tesoreria;
  v_grupo uuid;
  v_id uuid;
  v_existente public.movimientos_tesoreria;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if v_rol is null or v_rol not in ('tesoreria','lider') then
    raise exception 'Solo Tesorería y el Líder de Procesos registran movimientos';
  end if;

  -- §4.0-5: candado de idempotencia primero; el mismo pedido devuelve lo ya registrado.
  if p_ref is not null then
    perform pg_advisory_xact_lock(hashtextextended('registrar_movimiento_tesoreria:' || p_ref::text, 0));
    select * into v_existente from public.movimientos_tesoreria where org_id = v_org and ref = p_ref;
    if found then
      return jsonb_build_object('id', v_existente.id, 'repetido', true,
        'filas', 1 + (select count(*) from public.movimientos_tesoreria m
                      where m.org_id = v_org and m.grupo_id = v_existente.grupo_id
                        and v_existente.grupo_id is not null and m.id <> v_existente.id));
    end if;
  end if;

  if p_tipo is null then raise exception 'Elegí qué pasó'; end if;
  if p_moneda is null then raise exception 'Elegí pesos o dólares'; end if;
  if p_fecha is null then raise exception 'Elegí la fecha del movimiento'; end if;
  if p_fecha > v_hoy then raise exception 'La fecha no puede ser futura'; end if;
  if p_tipo = 'ajuste' then
    if v_monto = 0 then raise exception 'Poné el monto del ajuste'; end if;
  elsif v_monto <= 0 then
    raise exception 'El monto tiene que ser mayor a cero';
  end if;
  if v_desc is not null and char_length(v_desc) > 200 then
    raise exception 'La descripción es muy larga (máximo 200 letras)';
  end if;
  if v_comision < 0 then raise exception 'La comisión no puede ser negativa'; end if;
  if v_comision > 0 and p_tipo <> 'deposito' then
    raise exception 'Solo los depósitos llevan comisión: cargala aparte como "Comisión o impuesto"';
  end if;
  if v_comision > 0 and v_comision >= v_monto then
    raise exception 'La comisión no puede ser mayor que el depósito';
  end if;

  -- Cuentas (check mov_tes_cuentas). 0073: Mercado Pago es una cuenta más, como el banco.
  if p_tipo = 'deposito' then
    v_cuenta := 'efectivo';
    v_destino := coalesce(p_destino, 'banco');
    if v_destino not in ('banco','mercadopago') then
      raise exception 'Elegí si lo depositaste en el banco o en Mercado Pago';
    end if;
  elsif p_tipo = 'extraccion' then
    v_cuenta := case when p_cuenta in ('banco','mercadopago') then p_cuenta else 'banco' end;
    v_destino := 'efectivo';
  elsif p_tipo = 'transferencia' then
    if p_cuenta is null or p_destino is null or p_cuenta not in ('banco','mercadopago')
       or p_destino not in ('banco','mercadopago') or p_cuenta = p_destino then
      raise exception 'Elegí de qué cuenta a qué cuenta: del banco a Mercado Pago o al revés';
    end if;
    v_destino := p_destino;
  elsif v_cuenta is null then
    raise exception 'Elegí efectivo, banco o Mercado Pago';
  end if;
  if p_moneda <> 'ARS' and (v_cuenta = 'mercadopago' or v_destino = 'mercadopago') then
    raise exception 'La cuenta de Mercado Pago es en pesos';
  end if;
  if v_comision > 0 then v_grupo := gen_random_uuid(); end if;

  begin
    insert into public.movimientos_tesoreria
      (org_id, fecha, tipo, descripcion, monto, moneda, cuenta, cuenta_destino, grupo_id, ref, creado_por)
    values
      (v_org, p_fecha, p_tipo, v_desc, v_monto, p_moneda, v_cuenta, v_destino, v_grupo, p_ref, (select auth.uid()))
    returning id into v_id;
  exception when unique_violation then
    select * into v_existente from public.movimientos_tesoreria where org_id = v_org and ref = p_ref;
    return jsonb_build_object('id', v_existente.id, 'repetido', true, 'filas', 1);
  end;

  if v_comision > 0 then
    insert into public.movimientos_tesoreria
      (org_id, fecha, tipo, descripcion, monto, moneda, cuenta, cuenta_destino, grupo_id, creado_por)
    values
      (v_org, p_fecha, 'comision', 'Comisión por el depósito', v_comision, p_moneda, v_destino, null, v_grupo, (select auth.uid()));
  end if;

  return jsonb_build_object('id', v_id, 'repetido', false, 'filas', case when v_comision > 0 then 2 else 1 end);
end $function$;

revoke all on function public.registrar_movimiento_tesoreria(public.tipo_mov_tesoreria, public.moneda, public.cuenta_tesoreria, numeric, date, text, numeric, uuid, public.cuenta_tesoreria) from public, anon;
grant execute on function public.registrar_movimiento_tesoreria(public.tipo_mov_tesoreria, public.moneda, public.cuenta_tesoreria, numeric, date, text, numeric, uuid, public.cuenta_tesoreria) to authenticated, service_role;


-- ------------------------------------------------------------
-- guardar_saldo_inicial: + p_mercadopago (default false): el saldo de la cuenta de Mercado Pago
-- (medio transferencia, pesos).
-- ------------------------------------------------------------
drop function if exists public.guardar_saldo_inicial(public.medio_pago, public.moneda, numeric, date, text, text);

create function public.guardar_saldo_inicial(
  p_medio public.medio_pago,
  p_moneda public.moneda,
  p_monto numeric,
  p_fecha date,
  p_notas text default null::text,
  p_motivo text default null::text,
  p_mercadopago boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_org uuid := private.org_actual();
  v_rol public.rol_usuario := private.rol_actual();
  v_hoy date := private.hoy_ar();
  v_monto numeric := round(p_monto, 2);
  v_notas text := nullif(trim(coalesce(p_notas, '')), '');
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
  v_mp boolean := coalesce(p_mercadopago, false);
  v_actual public.saldos_iniciales;
  v_id uuid;
  v_cuenta text;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if v_rol is null or v_rol not in ('tesoreria','lider') then
    raise exception 'Solo Tesorería y el Líder de Procesos cargan los saldos iniciales';
  end if;
  if p_medio is null or p_medio not in ('efectivo','transferencia','cheque') then
    raise exception 'Elegí efectivo, banco, Mercado Pago o cheques';
  end if;
  if p_medio = 'cheque' and p_moneda is distinct from 'ARS' then
    raise exception 'Los cheques se cargan en pesos';
  end if;
  if v_mp and (p_medio <> 'transferencia' or p_moneda is distinct from 'ARS') then
    raise exception 'La cuenta de Mercado Pago es en pesos';
  end if;
  if p_moneda is null then raise exception 'Elegí pesos o dólares'; end if;
  if v_monto is null then raise exception 'Poné el monto que había'; end if;
  if v_monto < 0 then raise exception 'El monto no puede ser negativo'; end if;
  if p_fecha is null then raise exception 'Elegí desde qué día'; end if;
  if p_fecha > v_hoy then raise exception 'La fecha no puede ser futura'; end if;
  if v_notas is not null and char_length(v_notas) > 300 then
    raise exception 'La nota es muy larga (máximo 300 letras)';
  end if;
  if v_motivo is not null and char_length(v_motivo) > 300 then
    raise exception 'El motivo es muy largo (máximo 300 letras)';
  end if;

  v_cuenta := case when p_medio = 'cheque' then 'Cheques en cartera'
    when v_mp then 'Pesos en Mercado Pago'
    else case when p_moneda = 'USD' then 'Dólares' else 'Pesos' end
    || case when p_medio = 'efectivo' then ' en efectivo' else ' en el banco' end end;

  select * into v_actual from public.saldos_iniciales
  where org_id = v_org and medio = p_medio and moneda = p_moneda and mercadopago = v_mp
  for update;

  if not found then
    insert into public.saldos_iniciales (org_id, medio, moneda, monto, fecha, notas, mercadopago)
    values (v_org, p_medio, p_moneda, v_monto, p_fecha, v_notas, v_mp)
    on conflict (org_id, medio, moneda, mercadopago) do nothing
    returning id into v_id;
    if v_id is null then
      raise exception 'Alguien acaba de cargar ese saldo. Actualizá la página.';
    end if;
    insert into public.tesoreria_eventos (org_id, tipo, detalle, monto, moneda, valor_nuevo)
    values (v_org, 'saldo_inicial_cargado',
      v_cuenta || ': ' || private.tesoreria_monto(v_monto, p_moneda) || ' al comenzar el ' || to_char(p_fecha, 'DD/MM/YYYY'),
      v_monto, p_moneda, jsonb_build_object('medio', p_medio, 'mercadopago', v_mp, 'monto', v_monto, 'fecha', p_fecha));
    return jsonb_build_object('cargado', true, 'corregido', false);
  end if;

  if v_actual.monto = v_monto and v_actual.fecha = p_fecha then
    -- Solo la nota (o nada): no cambia la plata, no pide motivo.
    update public.saldos_iniciales set notas = v_notas where id = v_actual.id;
    return jsonb_build_object('cargado', false, 'corregido', false);
  end if;

  if v_motivo is null then
    raise exception 'Contá por qué corregís el saldo inicial';
  end if;

  update public.saldos_iniciales set monto = v_monto, fecha = p_fecha, notas = v_notas
  where id = v_actual.id;

  insert into public.tesoreria_eventos (org_id, tipo, detalle, motivo, monto, moneda, valor_anterior, valor_nuevo)
  values (v_org, 'saldo_inicial_corregido',
    v_cuenta || ': de ' || private.tesoreria_monto(v_actual.monto, p_moneda)
      || case when v_actual.fecha <> p_fecha then ' (' || to_char(v_actual.fecha, 'DD/MM') || ')' else '' end
      || ' a ' || private.tesoreria_monto(v_monto, p_moneda)
      || case when v_actual.fecha <> p_fecha then ' (' || to_char(p_fecha, 'DD/MM') || ')' else '' end,
    v_motivo, v_monto, p_moneda,
    jsonb_build_object('medio', p_medio, 'mercadopago', v_mp, 'monto', v_actual.monto, 'fecha', v_actual.fecha),
    jsonb_build_object('medio', p_medio, 'mercadopago', v_mp, 'monto', v_monto, 'fecha', p_fecha));
  return jsonb_build_object('cargado', false, 'corregido', true);
end $function$;

revoke all on function public.guardar_saldo_inicial(public.medio_pago, public.moneda, numeric, date, text, text, boolean) from public, anon;
grant execute on function public.guardar_saldo_inicial(public.medio_pago, public.moneda, numeric, date, text, text, boolean) to authenticated, service_role;


-- ------------------------------------------------------------
-- flujo_caja: pesos.mercadopago (saldo inicial + transferencias a esa cuenta − gastos pagados
-- desde ahí ± movimientos), aparte del banco y sumado al total. Parche por anclas sobre la
-- definición vigente (0026 + 0053 + 0060 + 0072).
-- ------------------------------------------------------------
do $p$
begin
  execute pg_temp.parchar(pg_get_functiondef('public.flujo_caja()'::regprocedure),
    array[
      E'  v_ini_ch numeric;\n',
      E'    coalesce(sum(s.monto) filter (where s.medio = ''transferencia'' and s.moneda = ''ARS''), 0),\n    max(s.fecha)          filter (where s.medio = ''transferencia'' and s.moneda = ''ARS''),\n',
      E'    max(s.fecha)          filter (where s.medio = ''transferencia'' and s.moneda = ''USD'')\n  into v_ini_ef, d_ef, v_ini_bco, d_bco, v_ini_ef_usd, d_ef_usd, v_ini_bco_usd, d_bco_usd\n',
      E'        where p.org_id = v_org and not p.anulado and p.medio = ''transferencia''\n',
      E'        where cc.org_id = v_org and not cc.anulado and cc.medio = ''transferencia''\n',
      E'        where i.org_id = v_org and not i.anulado and i.medio = ''transferencia''\n',
      E'g.medio_pago = ''transferencia'' and not g.pago_en_dolares  -- 0072\n',
      E'  -- Movimientos vigentes (los anulados no cuentan)',
      E'      and m.tipo in (''deposito'',''extraccion'') and m.cuenta_destino is not null\n',
      E'    coalesce(sum(e.efecto) filter (where e.moneda = ''USD'' and e.cuenta = ''banco'' and (d_bco_usd is null or e.fecha >= d_bco_usd)), 0)\n  into m_ef, m_bco, m_ef_usd, m_bco_usd\n',
      E'  v_bco := v_bco + m_bco;\n',
      E'''banco'', v_bco, ''total'', v_ef + v_bco),',
      E'''total_pesos'', v_ef + v_bco + v_cart + v_dep,',
      E'    ''total'', v_ef + v_bco + v_cart + v_dep\n'
    ],
    array[
      E'  v_ini_ch numeric;\n  v_ini_mp numeric; d_mp date; v_mp numeric; m_mp numeric;  -- 0073\n',
      E'    coalesce(sum(s.monto) filter (where s.medio = ''transferencia'' and s.moneda = ''ARS'' and not s.mercadopago), 0),\n    max(s.fecha)          filter (where s.medio = ''transferencia'' and s.moneda = ''ARS'' and not s.mercadopago),\n',
      E'    max(s.fecha)          filter (where s.medio = ''transferencia'' and s.moneda = ''USD''),\n    coalesce(sum(s.monto) filter (where s.mercadopago), 0),\n    max(s.fecha)          filter (where s.mercadopago)\n  into v_ini_ef, d_ef, v_ini_bco, d_bco, v_ini_ef_usd, d_ef_usd, v_ini_bco_usd, d_bco_usd, v_ini_mp, d_mp\n',
      E'        where p.org_id = v_org and not p.anulado and p.medio = ''transferencia'' and not p.mercadopago\n',
      E'        where cc.org_id = v_org and not cc.anulado and cc.medio = ''transferencia'' and not cc.mercadopago\n',
      E'        where i.org_id = v_org and not i.anulado and i.medio = ''transferencia'' and not i.mercadopago\n',
      E'g.medio_pago = ''transferencia'' and not g.pago_en_dolares and not g.mercadopago  -- 0072, 0073\n',
      E'  -- 0073: Pesos · Mercado Pago (las transferencias a esa cuenta y los gastos pagados desde ahí).\n'
      || E'  v_mp := v_ini_mp\n'
      || E'    + coalesce((select sum(p.monto) from public.pagos p\n'
      || E'        where p.org_id = v_org and not p.anulado and p.medio = ''transferencia'' and p.mercadopago\n'
      || E'          and (d_mp is null or (p.fecha at time zone ''America/Argentina/Cordoba'')::date >= d_mp)), 0)\n'
      || E'    + coalesce((select sum(cc.monto) from public.canon_camiones cc\n'
      || E'        where cc.org_id = v_org and not cc.anulado and cc.medio = ''transferencia'' and cc.mercadopago\n'
      || E'          and (d_mp is null or cc.fecha >= d_mp)), 0)\n'
      || E'    + coalesce((select sum(i.monto) from public.ingresos_varios i\n'
      || E'        where i.org_id = v_org and not i.anulado and i.medio = ''transferencia'' and i.mercadopago\n'
      || E'          and (d_mp is null or i.fecha >= d_mp)), 0)\n'
      || E'    - coalesce((select sum(g.monto) from public.gastos g\n'
      || E'        where g.org_id = v_org and g.estado = ''pagado'' and g.mercadopago\n'
      || E'          and (d_mp is null or g.fecha_pago >= d_mp)), 0);\n\n'
      || E'  -- Movimientos vigentes (los anulados no cuentan)',
      E'      and m.tipo in (''deposito'',''extraccion'',''transferencia'') and m.cuenta_destino is not null  -- 0073\n',
      E'    coalesce(sum(e.efecto) filter (where e.moneda = ''USD'' and e.cuenta = ''banco'' and (d_bco_usd is null or e.fecha >= d_bco_usd)), 0),\n'
      || E'    coalesce(sum(e.efecto) filter (where e.moneda = ''ARS'' and e.cuenta = ''mercadopago'' and (d_mp is null or e.fecha >= d_mp)), 0)\n'
      || E'  into m_ef, m_bco, m_ef_usd, m_bco_usd, m_mp\n',
      E'  v_bco := v_bco + m_bco;\n  v_mp := v_mp + m_mp;\n',
      E'''banco'', v_bco, ''mercadopago'', v_mp, ''total'', v_ef + v_bco + v_mp),',
      E'''total_pesos'', v_ef + v_bco + v_mp + v_cart + v_dep,',
      E'    ''total'', v_ef + v_bco + v_mp + v_cart + v_dep\n'
    ],
    array[1,1,1,1,1,1,1,1,1,1,1,1,1,1]);
end $p$;


-- ------------------------------------------------------------
-- datos_recibo: cada línea dice si la transferencia fue a Mercado Pago (el recibo lo muestra).
-- ------------------------------------------------------------
do $p$
begin
  execute pg_temp.parchar(pg_get_functiondef('public.datos_recibo(uuid)'::regprocedure),
    array[E'      ''medio'', p.medio,\n'],
    array[E'      ''medio'', p.medio,\n      ''mercadopago'', p.mercadopago,  -- 0073\n'],
    array[1]);
end $p$;
