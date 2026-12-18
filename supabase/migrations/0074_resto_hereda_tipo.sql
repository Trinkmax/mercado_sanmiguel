-- 0074 · El «Resto de…» de un gasto pagado en partes con cheques conserva el tipo del gasto
--
-- Pedido de Ignacio del 18/12/2026, después del reporte por rubro (PRODUCT.md 41). Cuando un cheque
-- no alcanza para un gasto, el gasto baja al monto del cheque y lo que falta queda como otro gasto
-- («Resto de…»). Ese resto se anotaba siempre como variable, para que replicar_gastos_fijos no lo
-- llevara al mes siguiente. Desde la 0037 los fijos salen de la configuración del rubro y desde la
-- 0038 esa función no la puede llamar nadie: lo único que quedaba era el subtotal de fijos corto.
--
--   · private.pagar_gasto_con_cheque: el resto hereda el tipo. Misma firma y mismos permisos.
--   · Los restos que ya estaban mal se corrigen con la bitácora (gasto_dividido), que dice de qué
--     gasto salió cada uno. En producción son tres, de noviembre (Contenedores, ferlep). Cambia
--     solo el tipo: ni montos, ni pagos, ni cajas. El total del mes es el mismo.

create or replace function private.pagar_gasto_con_cheque(
  p_cheque public.cheques,
  p_gasto uuid,
  p_fecha date,
  p_proveedor text,
  p_diferencia text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_gasto public.gastos;
  v_etiqueta text;
  v_dif numeric;
  v_resto uuid;
  v_mov uuid;
  v_modo text;
begin
  select * into v_gasto from public.gastos where id = p_gasto and org_id = p_cheque.org_id for update;
  if not found or v_gasto.estado <> 'pendiente' then
    raise exception 'Ese gasto ya no está pendiente';
  end if;
  select coalesce(nullif(trim(v_gasto.descripcion), ''), r.nombre) into v_etiqueta
  from public.rubros_gasto r where r.id = v_gasto.rubro_id;
  v_etiqueta := coalesce(v_etiqueta, 'Gasto');
  v_dif := round(p_cheque.monto - v_gasto.monto, 2);

  if v_dif < 0 then
    if p_diferencia is distinct from 'dividir' then
      raise exception 'El cheque es de % y el gasto de %: dividí el gasto (quedan % por pagar) o elegí otro',
        private.tesoreria_monto(p_cheque.monto), private.tesoreria_monto(v_gasto.monto), private.tesoreria_monto(-v_dif);
    end if;
    -- El gasto baja al monto del cheque y el resto queda como otro gasto pendiente, del mismo
    -- tipo: lo que falta pagar de un fijo sigue siendo fijo (0074).
    update public.gastos set monto = p_cheque.monto where id = v_gasto.id;
    insert into public.gastos (org_id, rubro_id, tipo, descripcion, monto, vencimiento, periodo, creado_por)
    values (v_gasto.org_id, v_gasto.rubro_id, v_gasto.tipo,
            left('Resto de ' || v_etiqueta || ' (cheque N° ' || p_cheque.numero || ')', 200),
            -v_dif, v_gasto.vencimiento, v_gasto.periodo, (select auth.uid()))
    returning id into v_resto;
    v_modo := 'dividido';
    insert into public.tesoreria_eventos (org_id, tipo, detalle, monto, cheque_id, gasto_id, valor_anterior, valor_nuevo)
    values (v_gasto.org_id, 'gasto_dividido',
      v_etiqueta || ': ' || private.tesoreria_monto(p_cheque.monto) || ' con el cheque N° ' || p_cheque.numero
        || ' y quedan ' || private.tesoreria_monto(-v_dif) || ' por pagar',
      v_gasto.monto, p_cheque.id, v_gasto.id,
      jsonb_build_object('monto', v_gasto.monto),
      jsonb_build_object('monto', p_cheque.monto, 'resto', -v_dif, 'resto_gasto_id', v_resto));
  elsif v_dif > 0 then
    if p_diferencia = 'vuelto_efectivo' then
      insert into public.movimientos_tesoreria (org_id, fecha, tipo, descripcion, monto, moneda, cuenta, creado_por)
      values (p_cheque.org_id, p_fecha, 'ingreso',
              left('Vuelto del cheque N° ' || p_cheque.numero || coalesce(' (' || p_proveedor || ')', ''), 200),
              v_dif, 'ARS', 'efectivo', (select auth.uid()))
      returning id into v_mov;
      v_modo := 'vuelto_efectivo';
    elsif p_diferencia = 'a_favor' then
      v_modo := 'a_favor';
    else
      raise exception 'El cheque es de % y el gasto de %: decí qué pasó con los % de diferencia',
        private.tesoreria_monto(p_cheque.monto), private.tesoreria_monto(v_gasto.monto), private.tesoreria_monto(v_dif);
    end if;
  end if;

  update public.gastos set
    estado = 'pagado',
    fecha_pago = p_fecha,
    medio_pago = 'cheque',
    pagado_desde = 'cheque',
    caja_id = null,
    pagado_por = (select auth.uid()),
    pagado_en = now()
  where id = v_gasto.id;

  return jsonb_build_object('diferencia', v_modo, 'vuelto_movimiento_id', v_mov,
    'resto_gasto_id', v_resto, 'resto', case when v_dif < 0 then -v_dif end,
    'sobrante', case when v_dif > 0 then v_dif end, 'etiqueta', v_etiqueta);
end $$;
revoke all on function private.pagar_gasto_con_cheque(public.cheques, uuid, date, text, text) from public, anon, authenticated;

-- En el orden en que se partieron: un resto se pudo haber partido de nuevo (resto del resto).
do $$
declare
  e record;
begin
  for e in
    select ev.org_id, ev.gasto_id, (ev.valor_nuevo->>'resto_gasto_id')::uuid as resto_id
    from public.tesoreria_eventos ev
    where ev.tipo = 'gasto_dividido' and ev.valor_nuevo ? 'resto_gasto_id'
    order by ev.hecho_en
  loop
    update public.gastos resto
       set tipo = 'fijo'
      from public.gastos original
     where original.id = e.gasto_id and original.org_id = e.org_id and original.tipo = 'fijo'
       and resto.id = e.resto_id and resto.org_id = e.org_id and resto.tipo = 'variable';
  end loop;
end $$;
