-- ============================================================
-- 0069 · Corregir lo de un mes que ya pasó, sin pedirlo (02/12/2026)
--
-- Audio del mercado del 02/12/2026, carpeta 171: «le creamos el concepto de expensas cobradas y
-- es expensas locales; la eliminé pero me sigue figurando como deuda». Y a los cinco minutos:
-- «tendríamos que ver la forma de que lo podamos hacer nosotros». El día anterior había sido una
-- contribución de noviembre que estaba por 2 y era 1, ya cobrada (carpeta 99). Los dos casos se
-- arreglaron a mano en la base: la app solo corregía cargos del mes en curso (0054, 0057), y los
-- errores aparecen los primeros días del mes siguiente, cuando el mes nuevo todavía no se generó.
--
-- 1) «¿Desde cuándo rige?» (el cambio de la carpeta, 0057) acepta un mes que ya pasó:
--    tg_cambio_rige_desde ya no corta en el mes en curso. Lo que se había generado se rehace con
--    lo que dice la carpeta nueva y EL PRECIO DE ESE MES (el del propio cargo); si ese mes no
--    tenía el concepto, se le carga con el precio de ese mes y vence con el mes en curso, como
--    «Cargar un mes anterior» (nadie pudo pagar en término algo que no se le había cargado).
--    Un cambio de la carpeta lo aplica o lo aprueba siempre el Líder.
-- 2) corregir_cargo_pasado: el Líder corrige un cargo suelto de un mes que ya pasó, sin tocar la
--    carpeta: lo anula (no le correspondía), le cambia la cantidad o el porcentaje, o vuelve a
--    cargar uno que se anuló por error. Con `p_simular` hace la cuenta entera y la deshace: la
--    pantalla muestra cómo queda su cuenta antes de confirmar.
-- 3) private.rehacer_cargo: el paso de la plata (lo pagado pasa al corregido, lo que sobra queda
--    a favor y va a sus otras deudas) sale de corregir_cargo (0054) para que lo usen los dos.
-- No se mueve plata de ninguna caja ni cambia ningún recibo.
-- ============================================================

-- Lo que tenía pagado el cargo anulado: antes quedaba «pagado $ 0» y no se sabía. También dice si
-- estaba pago en término, para volver a cargarlo como estaba.
alter table public.cargos add column if not exists anulado_pagado numeric(14,2);
comment on column public.cargos.anulado_pagado is
  'Lo que tenía pagado cuando se corrigió o se anuló: esa plata pasó al corregido o quedó a favor (0069).';

-- ---------- 1) Lo que un cargo dice de sí mismo ----------

-- "Contribución Puestos × 2", "Expensas Galpón × 4 · 96,5 %". La cantidad, siempre con decimales
-- antes de sacar los ceros ("10" no puede quedar en "1").
create or replace function private.descripcion_cargo(p_nombre text, p_cantidad numeric, p_porcentaje numeric)
returns text
language sql immutable set search_path = ''
as $$
  select p_nombre
    || case when p_cantidad <> 1
         then ' × ' || trim(trailing '.' from trim(trailing '0' from round(p_cantidad, 2)::text)) else '' end
    || case when p_porcentaje <> 100 then ' · ' || private.formato_porcentaje(p_porcentaje) else '' end
$$;
revoke all on function private.descripcion_cargo(text, numeric, numeric) from public, anon, authenticated;

-- El porcentaje del concepto que paga un cargo no tiene columna: está en la descripción que arma
-- la generación ("Expensas Cobradas · 120 %" → 120; sin porcentaje → 100).
create or replace function private.porcentaje_de_cargo(p_descripcion text)
returns numeric
language sql immutable set search_path = ''
as $$
  select coalesce(nullif(replace(replace(
    substring(p_descripcion from ' · ([0-9]+(?:\.[0-9]{3})*(?:,[0-9]+)?) %'), '.', ''), ',', '.'), '')::numeric, 100)
$$;
revoke all on function private.porcentaje_de_cargo(text) from public, anon, authenticated;

-- El precio entero (al 100 %) con que se hizo ese cargo: el de SU mes, no el de hoy.
create or replace function private.precio_de_cargo(p_cargo public.cargos)
returns numeric
language sql stable set search_path = ''
as $$
  select case
    when round(co.precio * p.pct / 100, 2) = p_cargo.precio_unitario then co.precio
    else round(p_cargo.precio_unitario * 100 / p.pct, 2) end
  from public.conceptos co
  cross join (select private.porcentaje_de_cargo(p_cargo.descripcion) as pct) p
  where co.id = p_cargo.concepto_id
$$;
revoke all on function private.precio_de_cargo(public.cargos) from public, anon, authenticated;

-- El precio y el beneficio con que se generó un concepto ese mes (los de la mayoría de los cargos:
-- se generan todos juntos). Si ese mes nadie lo pagó, los de hoy.
create or replace function private.precio_del_mes(p_concepto uuid, p_periodo date)
returns table (precio numeric, descuento numeric)
language sql stable set search_path = ''
as $$
  select coalesce(g.precio, co.precio), coalesce(g.descuento, co.descuento_pronto_pago)
  from public.conceptos co
  left join lateral (
    select private.precio_de_cargo(c) as precio, c.descuento_pronto_pago as descuento
    from public.cargos c
    where c.org_id = co.org_id and c.concepto_id = co.id and c.periodo = p_periodo
      and c.origen = 'generacion'
    group by 1, 2
    order by count(*) desc, 1
    limit 1
  ) g on true
  where co.id = p_concepto
$$;
revoke all on function private.precio_del_mes(uuid, date) from public, anon, authenticated;

-- Cuándo vence un mes: lo que dice el mes generado o, si todavía no se generó, el día de siempre.
create or replace function private.vencimiento_del_mes(p_org uuid, p_periodo date)
returns date
language sql stable set search_path = ''
as $$
  select coalesce(
    (select pe.vencimiento from public.periodos pe where pe.org_id = p_org and pe.periodo = p_periodo),
    private.vencimiento_en_mes(p_periodo,
      coalesce((select cf.dia_vencimiento from public.configuracion cf where cf.org_id = p_org), 30)))
$$;
revoke all on function private.vencimiento_del_mes(uuid, date) from public, anon, authenticated;

-- Con qué vencimiento queda un cargo corregido: el que tenía. Salvo que suba y el cliente lo tenga
-- pago en regla: lo que falta no lo pudo pagar a tiempo, así que vence con el mes en curso (y no
-- pierde el beneficio por un error nuestro). Al que ya lo debía, o lo pagó tarde, no le cambia.
create or replace function private.vencimiento_al_corregir(p_cargo public.cargos, p_monto numeric)
returns date
language sql stable set search_path = ''
as $$
  select case
    when p_monto > p_cargo.monto and p_cargo.estado = 'pagado'
         and (p_cargo.descuento_pronto_pago = 0 or p_cargo.descuento_aplicado > 0)
      then greatest(p_cargo.vencimiento,
                    private.vencimiento_del_mes(p_cargo.org_id, date_trunc('month', private.hoy_ar())::date))
    else p_cargo.vencimiento end
$$;
revoke all on function private.vencimiento_al_corregir(public.cargos, numeric) from public, anon, authenticated;

-- ---------- 2) Lo que dice la carpeta, también para un mes que ya pasó ----------
-- Dos parámetros más, con default: las llamadas de antes (alta de cliente, mes en curso) siguen igual.
drop function if exists private.carpeta_concepto(uuid, uuid);

create function private.carpeta_concepto(
  p_cliente uuid,
  p_concepto uuid,
  p_precio numeric default null,
  p_descuento numeric default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_co public.conceptos;
  v_cl public.clientes;
  v_cc public.cliente_conceptos;
  v_precio numeric;
  v_cant numeric;
  v_pct numeric;
  v_monto numeric;
  v_existe boolean;
  -- Con precio = un mes que ya pasó (0069): vale lo que dice la carpeta aunque hoy el cliente o el
  -- concepto estén dados de baja (ese mes estaban).
  v_pasado boolean := p_precio is not null;
begin
  select * into v_co from public.conceptos where id = p_concepto;
  select * into v_cl from public.clientes where id = p_cliente;
  if v_co.id is null or v_cl.id is null then return null; end if;
  select * into v_cc from public.cliente_conceptos
  where cliente_id = p_cliente and concepto_id = p_concepto;
  v_precio := coalesce(p_precio, v_co.precio);

  if v_co.tipo = 'recurrente' then
    -- Misma regla que generar_periodo (0033, 0047).
    v_cant := v_cc.cantidad;
    v_pct := v_cc.porcentaje;
    v_existe := v_cc.id is not null and v_cc.activo and (v_pasado or (v_co.activo and v_cl.activo))
      and (v_cl.categoria <> 'ambulante' or v_co.segmento in ('cocheras', 'quinteros'));
  elsif v_co.tipo = 'abono_energia' then
    -- Misma regla que generar_abonos_energia (0024, 0040): sin fila = paga 1 entero.
    v_cant := coalesce(v_cc.cantidad, 1);
    v_pct := coalesce(v_cc.porcentaje, 100);
    v_existe := coalesce(v_cc.activo, true)
      and (v_pasado or (v_co.activo and v_cl.activo
        and v_cl.categoria not in ('ambulante', 'empleado')
        and exists (select 1 from public.medidores m
                    where m.cliente_id = v_cl.id and m.org_id = v_cl.org_id and m.activo)));
  else
    return null;   -- energía, diarios, deudas, multas: no se generan con el mes
  end if;

  v_monto := round(coalesce(v_cant, 0) * v_precio * coalesce(v_pct, 100) / 100, 2);
  if not coalesce(v_existe, false) or v_monto <= 0 then
    return jsonb_build_object('existe', false);
  end if;
  return jsonb_build_object(
    'existe', true,
    'cantidad', v_cant,
    'porcentaje', v_pct,
    'precio_unitario', round(v_precio * v_pct / 100, 2),
    'monto', v_monto,
    'descuento_pronto_pago', coalesce(p_descuento, v_co.descuento_pronto_pago),
    'descripcion', private.descripcion_cargo(v_co.nombre, v_cant, v_pct));
end $$;
revoke all on function private.carpeta_concepto(uuid, uuid, numeric, numeric) from public, anon;
grant execute on function private.carpeta_concepto(uuid, uuid, numeric, numeric) to authenticated;
comment on function private.carpeta_concepto(uuid, uuid, numeric, numeric) is
  'Cómo se generaría ese concepto para ese cliente (misma cuenta que generar_periodo / generar_abonos_energia), o {existe:false} si no corresponde; null si no se genera con el mes (0057). Con precio, para un mes que ya pasó (0069).';

create or replace function private.cargo_segun_carpeta(p_cargo uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.cargos;
begin
  select * into v_c from public.cargos where id = p_cargo;
  if not found then return null; end if;
  -- 0069: lo de un mes que ya pasó se rehace con el precio y el beneficio de ese mes.
  if v_c.periodo < date_trunc('month', private.hoy_ar())::date then
    return private.carpeta_concepto(v_c.cliente_id, v_c.concepto_id,
                                    private.precio_de_cargo(v_c), v_c.descuento_pronto_pago);
  end if;
  return private.carpeta_concepto(v_c.cliente_id, v_c.concepto_id);
end $$;
revoke all on function private.cargo_segun_carpeta(uuid) from public, anon;
grant execute on function private.cargo_segun_carpeta(uuid) to authenticated;

-- ---------- 3) El paso de la plata, en un solo lugar ----------
-- El cuerpo de corregir_cargo (0054), para que lo use también corregir_cargo_pasado.
-- Quien llama ya revisó permisos y estado, y bloqueó cliente → cargo (§4.0-1/2).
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
  v_hoy date := private.hoy_ar();
  v_yo uuid := (select auth.uid());
  v_existe boolean := coalesce((p_nuevo ->> 'existe')::boolean, false);
  v_c public.cargos;
  v_nuevo public.cargos;
  v_imp record;
  v_objetivo numeric;
  v_saldo numeric;
  v_aplicar numeric;
  v_movido numeric := 0;
  v_liberado numeric := 0;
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
      monto, descuento_pronto_pago, vencimiento, origen, creado_por, semanas_no_vino)
    values (
      v_c.org_id, v_c.periodo, v_c.cliente_id, v_c.concepto_id, v_c.codigo, p_nuevo ->> 'descripcion',
      (p_nuevo ->> 'cantidad')::numeric, (p_nuevo ->> 'precio_unitario')::numeric, (p_nuevo ->> 'monto')::numeric,
      (p_nuevo ->> 'descuento_pronto_pago')::numeric, coalesce(p_vencimiento, v_c.vencimiento), v_c.origen, v_yo,
      coalesce((p_nuevo ->> 'semanas_no_vino')::smallint, 0))
    returning * into v_nuevo;
  end if;

  -- Lo que ya estaba pagado (cobros y saldo a favor) pasa al cargo corregido, en el orden en
  -- que entró y con la regla de imputar_pago: para el beneficio en término vale el día de la
  -- caja de cada cobro, o el día en que se aplicó el saldo a favor. Lo que no entra queda libre
  -- (saldo a favor).
  for v_imp in
    select i.id, i.monto,
           case when i.origen = 'cobro' then least(cj.fecha, v_hoy)
                else (i.creado_en at time zone 'America/Argentina/Cordoba')::date end as dia
    from public.imputaciones i
    join public.pagos p on p.id = i.pago_id
    join public.cajas cj on cj.id = p.caja_id
    where i.cargo_id = v_c.id
    order by 3, p.fecha, i.creado_en
    for update of i
  loop
    v_aplicar := 0;
    if v_existe then
      select * into v_nuevo from public.cargos where id = v_nuevo.id;
    end if;
    -- Si ya quedó saldado (con el beneficio, por lo que pagó en término), lo que pagó después no le
    -- paga el resto: queda libre. La 0054 no lo miraba; en el mes en curso casi no podía pasar.
    if v_existe and v_nuevo.estado <> 'pagado' then
      v_objetivo := case when v_imp.dia <= v_nuevo.vencimiento
        then private.monto_con_beneficio(v_nuevo.monto, v_nuevo.descuento_pronto_pago)
        else v_nuevo.monto end;
      v_saldo := v_objetivo - v_nuevo.monto_pagado;
      v_aplicar := greatest(least(v_imp.monto, v_saldo), 0);
    end if;
    if v_aplicar > 0 then
      update public.imputaciones set cargo_id = v_nuevo.id, monto = v_aplicar where id = v_imp.id;
      update public.cargos set
        monto_pagado = monto_pagado + v_aplicar,
        descuento_aplicado = case when v_aplicar = v_saldo and v_imp.dia <= vencimiento
          then monto - v_objetivo else descuento_aplicado end,
        estado = case when v_aplicar = v_saldo
          then 'pagado'::public.estado_cargo else 'parcial'::public.estado_cargo end
      where id = v_nuevo.id;
      v_movido := v_movido + v_aplicar;
    else
      delete from public.imputaciones where id = v_imp.id;
    end if;
    v_liberado := v_liberado + (v_imp.monto - v_aplicar);
  end loop;

  update public.cargos set monto_pagado = 0, descuento_aplicado = 0 where id = v_c.id;

  -- Lo que quedó libre es saldo a favor del cliente y va a sus otras deudas, como siempre.
  if v_liberado > 0.009 then
    v_aplicado := private.aplicar_saldo_favor(v_c.cliente_id);
  end if;

  return jsonb_build_object(
    'cargo_anulado', v_c.id,
    'cargo_nuevo', case when v_existe then v_nuevo.id end,
    'descripcion_anterior', v_c.descripcion,
    'monto_anterior', v_c.monto,
    'descripcion_nueva', case when v_existe then p_nuevo ->> 'descripcion' end,
    'monto_nuevo', case when v_existe then (p_nuevo ->> 'monto')::numeric end,
    'pagado', round(v_movido, 2),
    'liberado', round(v_liberado, 2),
    'aplicado', round(v_aplicado, 2));
end $$;
revoke all on function private.rehacer_cargo(uuid, jsonb, text, date) from public, anon, authenticated;
comment on function private.rehacer_cargo(uuid, jsonb, text, date) is
  'Anula un cargo con su rastro, hace el corregido (o ninguno) y le pasa lo pagado; lo que sobra queda a favor y va a sus otras deudas (0054, 0069).';

-- ---------- 4) corregir_cargo: con la carpeta, también lo de un mes que ya pasó (el Líder) ----------
create or replace function public.corregir_cargo(p_cargo uuid, p_motivo text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := private.org_actual();
  v_rol public.rol_usuario := private.rol_actual();
  v_actual date := date_trunc('month', private.hoy_ar())::date;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_cliente uuid;
  v_c public.cargos;
  v_n jsonb;
  v_existe boolean;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if v_rol is null or v_rol not in ('admin', 'guardia', 'lider') then
    raise exception 'No tenés permiso para corregir cargos';
  end if;
  if v_motivo is not null and char_length(v_motivo) > 300 then
    raise exception 'El motivo es demasiado largo (hasta 300 letras)';
  end if;

  select c.cliente_id into v_cliente from public.cargos c where c.id = p_cargo and c.org_id = v_org;
  if v_cliente is null then raise exception 'Ese cargo no existe. Recargá la página'; end if;
  if not private.puede_gestionar_cliente(v_cliente) then
    raise exception '%', case when v_rol = 'guardia'
      then 'A este cliente lo gestiona Administración'
      else 'A quinteros y ambulantes los gestiona el Jefe de Portería' end;
  end if;

  -- (c) Cliente → (d) cargo (§4.0-1/2): un cobro en paralelo espera o ya terminó.
  perform 1 from public.clientes where id = v_cliente for update;
  select * into v_c from public.cargos where id = p_cargo for update;
  if v_c.estado = 'anulado' then
    raise exception 'Ese cargo ya se corrigió o se anuló. Recargá la página';
  end if;
  -- Lo cargado a mano es siempre de un mes anterior («Cargar un mes anterior»): se corrige igual.
  if v_c.origen <> 'generacion' and not (v_c.origen = 'manual' and v_c.periodo < v_actual) then
    raise exception 'Desde acá se corrigen los cargos que se generan con el mes';
  end if;
  -- 0069: lo de un mes que ya pasó, el Líder (es quien aplica o aprueba los cambios de la carpeta).
  if v_c.periodo < v_actual and v_rol <> 'lider' then
    raise exception 'Lo de un mes que ya pasó lo corrige el Líder de Procesos';
  end if;
  if v_c.semanas_no_vino > 0 then
    raise exception 'A este cargo se le descontaron semanas que no vino: no se corrige con la carpeta';
  end if;
  v_n := private.cargo_segun_carpeta(p_cargo);
  if v_n is null then raise exception 'Este cargo no se corrige desde acá'; end if;
  v_existe := (v_n ->> 'existe')::boolean;
  if v_existe
     and (v_n ->> 'monto')::numeric = v_c.monto
     and (v_n ->> 'cantidad')::numeric = v_c.cantidad
     and (v_n ->> 'precio_unitario')::numeric = v_c.precio_unitario
     and (v_n ->> 'descuento_pronto_pago')::numeric = v_c.descuento_pronto_pago then
    raise exception 'Este cargo ya coincide con la carpeta: no hay nada que corregir';
  end if;

  return private.rehacer_cargo(
    p_cargo,
    v_n,
    case when v_existe
      then 'Corregido con la carpeta: ' || v_c.descripcion || ' ' || private.cobro_pesos(v_c.monto)
           || ' → ' || (v_n ->> 'descripcion') || ' ' || private.cobro_pesos((v_n ->> 'monto')::numeric)
      else 'Anulado: según la carpeta ya no corresponde' end
      || coalesce(' · ' || v_motivo, ''),
    case when v_existe then private.vencimiento_al_corregir(v_c, (v_n ->> 'monto')::numeric) end);
end $$;
revoke all on function public.corregir_cargo(uuid, text) from public, anon;
grant execute on function public.corregir_cargo(uuid, text) to authenticated;
comment on function public.corregir_cargo(uuid, text) is
  'Rehace un cargo generado mal con lo que dice hoy la carpeta (o lo anula si ya no corresponde). Lo pagado pasa al corregido; lo que sobra vuelve a saldo a favor. Administración, el Jefe y el Líder, sobre sus clientes (0054); lo de un mes que ya pasó, con el precio de ese mes y solo el Líder (0069).';

-- ---------- 5) El cambio de la carpeta que rige desde un mes ya generado ----------
create or replace function private.tg_cambio_rige_desde()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_desde text := new.datos ->> 'corregir_desde';
  v_actual date := date_trunc('month', private.hoy_ar())::date;
  v_mes date;
  v_cc public.cliente_conceptos;
  v_c record;
  v_n jsonb;
  v_p record;
  v_pm record;
  v_venc date;
  v_nuevos int := 0;
  v_id uuid;
  -- El motivo del cargo corregido es lo que se pidió ("Cambiar Alquiler Cocheras de P&P: × 1¼ → × 1").
  v_motivo text := left(nullif(btrim(coalesce(new.resumen, '')), ''), 300);
begin
  if v_desde is null or v_desde !~ '^[0-9]{4}-[0-9]{2}-01$' then return null; end if;
  -- 0069: desde el mes que se eligió, aunque ya haya pasado (hasta seis meses): un cambio de la
  -- carpeta lo aplica o lo aprueba siempre el Líder. Antes se cortaba en el mes en curso, y un
  -- pedido de noviembre aprobado en diciembre no corregía nada.
  v_mes := greatest(v_desde::date, (v_actual - interval '6 months')::date);

  select * into v_cc from public.cliente_conceptos
  where id = coalesce(new.entidad_id, new.resultado_id) and org_id = new.org_id;
  if not found then return null; end if;

  -- (a) Lo ya generado de ese concepto desde ese mes (o cargado a mano, si es de un mes anterior),
  -- si no coincide con la carpeta nueva: se rehace (o se anula si ya no corresponde) con su rastro,
  -- quién y por qué (corregir_cargo).
  for v_c in
    select c.id, c.monto, c.cantidad, c.precio_unitario, c.descuento_pronto_pago
    from public.cargos c
    where c.cliente_id = v_cc.cliente_id
      and c.concepto_id = v_cc.concepto_id
      and (c.origen = 'generacion' or (c.origen = 'manual' and c.periodo < v_actual))
      and c.estado <> 'anulado'
      and c.periodo >= v_mes
      and c.semanas_no_vino = 0
    order by c.periodo
  loop
    v_n := private.cargo_segun_carpeta(v_c.id);
    continue when v_n is null;
    if not (v_n ->> 'existe')::boolean
       or (v_n ->> 'monto')::numeric <> v_c.monto
       or (v_n ->> 'cantidad')::numeric <> v_c.cantidad
       or (v_n ->> 'precio_unitario')::numeric <> v_c.precio_unitario
       or (v_n ->> 'descuento_pronto_pago')::numeric <> v_c.descuento_pronto_pago then
      perform public.corregir_cargo(v_c.id, v_motivo);
    end if;
  end loop;

  -- (b) Meses ya generados que no tienen ese cargo (lo agregó o lo volvió a facturar): se le
  -- carga como lo hubiera hecho generar_periodo, con el vencimiento de ese mes. Si ese mes ya
  -- pasó (0069), con el precio de ese mes y el vencimiento del mes en curso.
  for v_p in
    select pe.periodo, pe.vencimiento
    from public.periodos pe
    where pe.org_id = new.org_id and pe.periodo >= v_mes and pe.generado_en is not null
    order by pe.periodo
  loop
    continue when exists (
      select 1 from public.cargos c
      where c.cliente_id = v_cc.cliente_id and c.concepto_id = v_cc.concepto_id
        and c.periodo = v_p.periodo and c.estado <> 'anulado'
        and (c.origen = 'generacion' or (c.origen = 'manual' and c.periodo < v_actual)));
    if v_p.periodo < v_actual then
      select pm.precio, pm.descuento into v_pm from private.precio_del_mes(v_cc.concepto_id, v_p.periodo) pm;
      v_n := private.carpeta_concepto(v_cc.cliente_id, v_cc.concepto_id, v_pm.precio, v_pm.descuento);
      v_venc := private.vencimiento_del_mes(new.org_id, v_actual);
    else
      v_n := private.carpeta_concepto(v_cc.cliente_id, v_cc.concepto_id);
      v_venc := v_p.vencimiento;
    end if;
    continue when v_n is null or not (v_n ->> 'existe')::boolean;
    v_id := null;
    insert into public.cargos (
      org_id, periodo, cliente_id, concepto_id, codigo, descripcion, cantidad, precio_unitario,
      monto, descuento_pronto_pago, vencimiento, origen, creado_por)
    select new.org_id, v_p.periodo, v_cc.cliente_id, co.id, co.codigo, v_n ->> 'descripcion',
           (v_n ->> 'cantidad')::numeric, (v_n ->> 'precio_unitario')::numeric,
           (v_n ->> 'monto')::numeric, (v_n ->> 'descuento_pronto_pago')::numeric,
           v_venc, 'generacion', (select auth.uid())
    from public.conceptos co where co.id = v_cc.concepto_id
    on conflict (cliente_id, concepto_id, periodo) where origen = 'generacion' and estado <> 'anulado'
    do nothing
    returning id into v_id;
    if v_id is not null then v_nuevos := v_nuevos + 1; end if;
  end loop;

  -- Lo nuevo se cubre con su saldo a favor, como al generar el mes.
  if v_nuevos > 0 then
    perform private.aplicar_saldo_favor(v_cc.cliente_id);
  end if;
  return null;
end $$;
revoke all on function private.tg_cambio_rige_desde() from public, anon, authenticated;
comment on function private.tg_cambio_rige_desde() is
  'Al aplicarse un cambio de la carpeta con datos.corregir_desde: corrige lo ya generado de ese concepto desde ese mes y carga el mes si faltaba (0057), también si ese mes ya pasó (0069).';

-- ---------- 6) Qué precio tenía cada concepto ese mes (para preguntar «¿desde cuándo rige?») ----------
create or replace function public.precios_del_mes(p_cliente uuid, p_periodo date)
returns table (concepto_id uuid, precio numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid := private.org_actual();
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  -- Quien no gestiona al cliente no le cambia la carpeta: no hay nada que mostrarle.
  if p_periodo is null or not private.puede_gestionar_cliente(p_cliente) then return; end if;
  return query
  select co.id,
         coalesce(
           -- El de su propio cargo de ese mes, si lo tiene.
           (select private.precio_de_cargo(c)
            from public.cargos c
            where c.cliente_id = p_cliente and c.concepto_id = co.id and c.periodo = p_periodo
              and c.origen in ('generacion', 'manual') and c.estado <> 'anulado'
            order by c.creado_en desc
            limit 1),
           (select pm.precio from private.precio_del_mes(co.id, p_periodo) pm))
  from public.conceptos co
  where co.org_id = v_org and co.tipo = 'recurrente';
end $$;
revoke all on function public.precios_del_mes(uuid, date) from public, anon;
grant execute on function public.precios_del_mes(uuid, date) to authenticated;
comment on function public.precios_del_mes(uuid, date) is
  'Precio entero de cada concepto mensual en un mes ya generado, para ese cliente (0069). Para mostrar qué pasa con ese mes al cambiar la carpeta.';

-- ---------- 7) Lo que el Líder puede corregir de los meses que ya pasaron ----------
create or replace function public.cargos_pasados(p_cliente uuid)
returns table (cargo_id uuid, cantidad numeric, porcentaje numeric, precio numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid := private.org_actual();
  v_actual date := date_trunc('month', private.hoy_ar())::date;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if private.rol_actual() is distinct from 'lider' or not private.puede_gestionar_cliente(p_cliente) then
    return;
  end if;
  return query
  select c.id, c.cantidad, private.porcentaje_de_cargo(c.descripcion), private.precio_de_cargo(c)
  from public.cargos c
  join public.conceptos co on co.id = c.concepto_id
  where c.org_id = v_org
    and c.cliente_id = p_cliente
    and c.origen in ('generacion', 'manual')
    and co.tipo in ('recurrente', 'abono_energia')
    and c.periodo < v_actual
    and c.monto > 0
    -- Uno anulado se puede volver a cargar si ese mes quedó sin ese concepto; si se anuló más de
    -- una vez, el último.
    and (c.estado <> 'anulado' or not exists (
      select 1 from public.cargos o
      where o.cliente_id = c.cliente_id and o.concepto_id = c.concepto_id and o.periodo = c.periodo
        and o.origen in ('generacion', 'manual') and o.id <> c.id
        and (o.estado <> 'anulado'
             or (coalesce(o.anulado_en, o.creado_en), o.creado_en, o.id)
                > (coalesce(c.anulado_en, c.creado_en), c.creado_en, c.id))));
end $$;
revoke all on function public.cargos_pasados(uuid) from public, anon;
grant execute on function public.cargos_pasados(uuid) to authenticated;
comment on function public.cargos_pasados(uuid) is
  'Cargos de meses que ya pasaron que el Líder puede corregir o anular, o volver a cargar si están anulados, con la cantidad, el porcentaje y el precio de ese mes (0069).';

-- ---------- 8) corregir_cargo_pasado ----------
create or replace function public.corregir_cargo_pasado(
  p_cargo uuid,
  p_accion text,                        -- 'anular' · 'corregir' · 'recuperar'
  p_motivo text default null,           -- obligatorio para anular y corregir
  p_cantidad numeric default null,      -- para corregir
  p_porcentaje numeric default null,    -- para corregir
  p_simular boolean default false)      -- hace la cuenta y la deshace: no guarda nada
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := private.org_actual();
  v_actual date := date_trunc('month', private.hoy_ar())::date;
  v_simular boolean := coalesce(p_simular, false);
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_cliente uuid;
  v_c public.cargos;
  v_co public.conceptos;
  v_vivo public.cargos;
  v_precio numeric;
  v_monto numeric;
  v_nuevo jsonb;
  v_venc date;
  v_cargo_nuevo uuid;
  v_debe_antes numeric;
  v_favor_antes numeric;
  v_r jsonb;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  if private.rol_actual() is distinct from 'lider' then
    raise exception 'Lo de un mes que ya pasó lo corrige el Líder de Procesos';
  end if;
  if p_accion is null or p_accion not in ('anular', 'corregir', 'recuperar') then
    raise exception 'Elegí qué está mal en ese cargo';
  end if;
  if not v_simular and p_accion <> 'recuperar' and char_length(coalesce(v_motivo, '')) < 3 then
    raise exception 'Contá por qué se corrige: queda en la cuenta del cliente';
  end if;
  if char_length(coalesce(v_motivo, '')) > 300 then
    raise exception 'El motivo es demasiado largo (hasta 300 letras)';
  end if;

  select c.cliente_id into v_cliente from public.cargos c where c.id = p_cargo and c.org_id = v_org;
  if v_cliente is null then raise exception 'Ese cargo no existe. Recargá la página'; end if;
  if not private.puede_gestionar_cliente(v_cliente) then
    raise exception 'No tenés permiso para corregir a este cliente';
  end if;

  -- (c) Cliente → (d) cargo (§4.0-1/2): un cobro en paralelo espera o ya terminó.
  perform 1 from public.clientes where id = v_cliente for update;
  select * into v_c from public.cargos where id = p_cargo for update;
  select * into v_co from public.conceptos where id = v_c.concepto_id;
  if v_c.origen not in ('generacion', 'manual') or v_co.tipo not in ('recurrente', 'abono_energia') then
    raise exception 'Desde acá se corrige lo que se paga por mes: expensas, cocheras, quinta o abono';
  end if;
  if v_c.periodo >= v_actual then
    raise exception 'Lo de este mes se corrige desde «Qué paga»';
  end if;

  -- El que está en pie de ese concepto y ese mes, si el de la pantalla ya está anulado.
  if v_c.estado = 'anulado' then
    select * into v_vivo from public.cargos c
    where c.cliente_id = v_c.cliente_id and c.concepto_id = v_c.concepto_id and c.periodo = v_c.periodo
      and c.origen in ('generacion', 'manual') and c.estado <> 'anulado'
    limit 1;
  end if;

  if p_accion = 'anular' then
    -- Doble toque o reintento sin red: ya quedó anulado, no se hace nada más.
    if v_c.estado = 'anulado' then
      if v_vivo.id is not null then
        raise exception 'Ese cargo ya se corrigió. Recargá la página';
      end if;
      return jsonb_build_object('accion', p_accion, 'repetido', true);
    end if;
    v_nuevo := jsonb_build_object('existe', false);

  elsif p_accion = 'corregir' then
    if p_cantidad is null or p_porcentaje is null then
      raise exception 'Poné la cantidad y el porcentaje que tenía que pagar';
    end if;
    if p_cantidad < 0.25 or p_cantidad > 99 or mod(p_cantidad, 0.25) <> 0 then
      raise exception 'La cantidad va de cuarto en cuarto (¼ · ½ · ¾ · 1…), hasta 99';
    end if;
    if p_porcentaje < 1 or p_porcentaje > 1000 or round(p_porcentaje, 2) <> p_porcentaje then
      raise exception 'El porcentaje va de 1 a 1000 (por ejemplo 70, 125 o 400)';
    end if;
    if v_c.estado = 'anulado' then
      -- Doble toque: ya está como se pidió.
      if v_vivo.id is not null and v_vivo.cantidad = p_cantidad
         and private.porcentaje_de_cargo(v_vivo.descripcion) = p_porcentaje then
        return jsonb_build_object('accion', p_accion, 'repetido', true, 'monto_nuevo', v_vivo.monto);
      end if;
      raise exception 'Ese cargo ya se corrigió o se anuló. Recargá la página';
    end if;
    v_precio := private.precio_de_cargo(v_c);
    v_monto := round(p_cantidad * v_precio * p_porcentaje / 100, 2);
    -- Las semanas que no vino (0058) siguen descontadas, en la misma proporción.
    if v_c.semanas_no_vino > 0 then
      v_monto := round(v_monto * v_c.monto / nullif(v_c.cantidad * v_c.precio_unitario, 0), 2);
    end if;
    if p_cantidad = v_c.cantidad and p_porcentaje = private.porcentaje_de_cargo(v_c.descripcion) then
      raise exception 'Así ya está cargado: cambiá la cantidad o el porcentaje';
    end if;
    if coalesce(v_monto, 0) <= 0 then
      raise exception 'Con esos números no queda nada para cobrar: si no le corresponde, anulalo';
    end if;
    v_nuevo := jsonb_build_object(
      'existe', true,
      'cantidad', p_cantidad,
      'porcentaje', p_porcentaje,
      'precio_unitario', round(v_precio * p_porcentaje / 100, 2),
      'monto', v_monto,
      'descuento_pronto_pago', v_c.descuento_pronto_pago,
      'semanas_no_vino', v_c.semanas_no_vino,
      'descripcion', private.descripcion_cargo(v_co.nombre, p_cantidad, p_porcentaje)
        || case when v_c.semanas_no_vino = 1 then ' · no vino 1 semana'
                when v_c.semanas_no_vino > 1 then ' · no vino ' || v_c.semanas_no_vino || ' semanas'
                else '' end);
    v_venc := private.vencimiento_al_corregir(v_c, v_monto);

  else  -- recuperar
    if v_vivo.id is not null then
      return jsonb_build_object('accion', p_accion, 'repetido', true, 'monto_nuevo', v_vivo.monto);
    end if;
    if v_c.estado <> 'anulado' then
      raise exception 'Ese cargo está en pie: no hay nada que volver a cargar';
    end if;
    -- Vuelve como estaba. Si lo tenía pago en término, con el vencimiento del mes en curso: la plata
    -- que se le había liberado lo cubre otra vez con su beneficio. Si lo debía, o lo pagó tarde (el
    -- importe completo), con el suyo.
    v_venc := case
      when v_c.anulado_pagado = private.monto_con_beneficio(v_c.monto, v_c.descuento_pronto_pago)
        then greatest(v_c.vencimiento, private.vencimiento_del_mes(v_org, v_actual))
      else v_c.vencimiento end;
  end if;

  select coalesce(max(d.deuda), 0) into v_debe_antes from public.v_deuda_clientes d where d.cliente_id = v_cliente;
  select coalesce(max(s.saldo_favor), 0) into v_favor_antes from public.v_saldo_favor s where s.cliente_id = v_cliente;

  -- Todo lo que toca va en su propio bloque: al simular se deshace y solo queda la cuenta.
  begin
    if p_accion = 'recuperar' then
      insert into public.cargos (
        org_id, periodo, cliente_id, concepto_id, codigo, descripcion, cantidad, precio_unitario,
        monto, descuento_pronto_pago, vencimiento, origen, creado_por, semanas_no_vino)
      values (
        v_c.org_id, v_c.periodo, v_c.cliente_id, v_c.concepto_id, v_c.codigo, v_c.descripcion, v_c.cantidad,
        v_c.precio_unitario, v_c.monto, v_c.descuento_pronto_pago, v_venc, 'manual', (select auth.uid()),
        v_c.semanas_no_vino)
      returning id into v_cargo_nuevo;
      v_r := jsonb_build_object(
        'cargo_nuevo', v_cargo_nuevo,
        'descripcion_anterior', v_c.descripcion, 'monto_anterior', 0,
        'descripcion_nueva', v_c.descripcion, 'monto_nuevo', v_c.monto,
        'pagado', 0, 'liberado', 0, 'aplicado', private.aplicar_saldo_favor(v_cliente));
    else
      v_r := private.rehacer_cargo(
        v_c.id,
        v_nuevo,
        case when p_accion = 'anular' then 'Anulado: no le corresponde'
          else 'Corregido: ' || v_c.descripcion || ' ' || private.cobro_pesos(v_c.monto)
               || ' → ' || (v_nuevo ->> 'descripcion') || ' ' || private.cobro_pesos(v_monto) end
          || coalesce(' · ' || v_motivo, ''),
        v_venc);
      -- Si subió, lo que falta se cubre con su saldo a favor, como todo lo que se le carga.
      if p_accion = 'corregir' and v_monto > v_c.monto then
        v_r := v_r || jsonb_build_object('aplicado', private.aplicar_saldo_favor(v_cliente));
      end if;
    end if;

    v_r := v_r || jsonb_build_object(
      'accion', p_accion,
      'repetido', false,
      'vencimiento', coalesce(v_venc, v_c.vencimiento),
      'falta', coalesce((
        select case when c.estado in ('pendiente', 'parcial')
                 then (case when private.hoy_ar() <= c.vencimiento
                         then private.monto_con_beneficio(c.monto, c.descuento_pronto_pago)
                         else c.monto end) - c.monto_pagado
                 else 0 end
        from public.cargos c where c.id = (v_r ->> 'cargo_nuevo')::uuid), 0),
      'debe_antes', v_debe_antes,
      'debe_despues', (select coalesce(max(d.deuda), 0) from public.v_deuda_clientes d where d.cliente_id = v_cliente),
      'favor_antes', v_favor_antes,
      'favor_despues', (select coalesce(max(s.saldo_favor), 0) from public.v_saldo_favor s where s.cliente_id = v_cliente));

    if v_simular then
      raise exception using errcode = 'MS069', message = v_r::text;
    end if;
  exception when sqlstate 'MS069' then
    v_r := sqlerrm::jsonb || jsonb_build_object('simulado', true);
  end;
  return v_r;
end $$;
revoke all on function public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean) from public, anon;
grant execute on function public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean) to authenticated;
comment on function public.corregir_cargo_pasado(uuid, text, text, numeric, numeric, boolean) is
  'El Líder corrige un cargo de un mes que ya pasó: lo anula, le cambia cantidad o porcentaje con el precio de ese mes, o vuelve a cargar uno anulado. Lo pagado pasa al corregido y lo que sobra queda a favor. Con p_simular devuelve cómo queda la cuenta y no guarda nada (0069).';
