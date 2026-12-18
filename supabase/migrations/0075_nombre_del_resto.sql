-- 0075 · El nombre del «Resto de…» no se encadena
--
-- Pedido de Ignacio del 18/12/2026. Un gasto pagado con varios cheques que no alcanzan va dejando
-- un resto por cada uno, y cada nombre se armaba arriba del anterior: «Resto de Resto de Resto de
-- ferlep (cheque N° 68771528) (cheque N° 49458621) (cheque N° 39805237)». Ahora se nombra siempre
-- por el gasto original y el último cheque: «Resto de ferlep (cheque N° 39805237)». La cadena
-- entera sigue en la bitácora (tesoreria_eventos, gasto_dividido).
--
--   · private.nombre_del_resto: cómo se llama el resto. Nueva.
--   · private.pagar_gasto_con_cheque: lo usa. Misma firma y mismos permisos; solo cambia el nombre.
--   · Los nombres encadenados que ya había (dos, de noviembre) se acortan igual.

-- «Resto de <gasto> (cheque N° <número>)», en 200 letras como mucho: si no entra, se corta el
-- nombre del gasto y no el número. Si el gasto ya era un resto de cheque, se usa el original.
create or replace function private.nombre_del_resto(p_etiqueta text, p_numero text)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'Resto de ' || left(n.gasto, greatest(200 - length('Resto de ' || n.cheque), 0)) || n.cheque
  from (
    select ' (cheque N° ' || p_numero || ')' as cheque,
           case
             when p_etiqueta ~ '^Resto de .+ \(cheque N° [^()]*\)$' then
               regexp_replace(regexp_replace(p_etiqueta, '( \(cheque N° [^()]*\))+$', ''), '^(Resto de )+', '')
             else p_etiqueta
           end as gasto
  ) n
$$;
revoke all on function private.nombre_del_resto(text, text) from public, anon, authenticated;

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
            private.nombre_del_resto(v_etiqueta, p_cheque.numero),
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

-- Los que ya estaban encadenados: solo la descripción, y solo de los restos que dejó un cheque.
update public.gastos g
   set descripcion = private.nombre_del_resto(g.descripcion, c.numero)
  from public.tesoreria_eventos ev
  join public.cheques c on c.id = ev.cheque_id
 where ev.tipo = 'gasto_dividido'
   and g.id = (ev.valor_nuevo->>'resto_gasto_id')::uuid and g.org_id = ev.org_id
   and g.descripcion like 'Resto de Resto de %';
