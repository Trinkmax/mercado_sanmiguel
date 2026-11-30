-- ============================================================
-- 0068 · Día de caja: corta a las 06:00, no a las 00:00 (30/11/2026)
--
-- Los domingos Administración cobra de las 21 a las 3. A las 00:00 el primer cobro abría
-- solo la caja del día siguiente (abrir_caja con private.hoy_ar) y la noche quedaba partida
-- en dos cajas: pasó el 15/11, el 22/11 y el 29/11 («Chicos, la fecha cambió a las 12 hs»).
-- En octubre Miriam anuló y volvió a cargar a mano en la caja del 25/10 lo cobrado después
-- de la medianoche.
--
-- private.dia_caja(): el día de caja corta a las 06:00 (hora argentina). De madrugada la caja
-- «de hoy» sigue siendo la del día anterior. Rige solo para lo que elige o abre la caja del
-- día; el resto del sistema sigue con el día calendario (private.hoy_ar).
--   · abrir_caja, cerrar_caja, estado_caja_porteria, integrar_caja_porteria, registrar_canon,
--     registrar_ingreso y cobrar_diario: su «hoy» pasa a ser el día de caja.
--   · registrar_cobro: el día de caja decide si la caja es de un día anterior (carga atrasada:
--     el cobro lleva la fecha de ESA caja). En la caja de la noche el cobro lleva la hora real.
--     El control de la fecha de recepción de un cheque sigue con el día calendario.
--   · pagar_gasto: la caja de hoy (pago desde la caja) es la del día de caja. La fecha de un
--     pago desde Tesorería sigue con el día calendario.
-- El beneficio ya se calculaba con el día de la caja del cobro (imputar_pago_en): lo pagado
-- en la noche del día del vencimiento queda en término.
-- La app usa la misma regla (hoyCaja en src/lib/dia-caja.ts).
-- Funciones parcheadas por anclas sobre la definición vigente (pg_get_functiondef), como 0060.
-- ============================================================

create or replace function private.dia_caja()
returns date
language sql stable set search_path = ''
as $$
  select ((now() at time zone 'America/Argentina/Cordoba') - interval '6 hours')::date
$$;
revoke all on function private.dia_caja() from public;
grant execute on function private.dia_caja() to authenticated;
comment on function private.dia_caja() is
  '0068 · Día de caja: la fecha argentina corrida 6 horas (el día corta a las 06:00). La jornada de la noche queda en la caja del día en que empezó. Idéntico a hoyCaja() en la app.';

do $do$
declare
  v_fn text;
  v_def text;
  v_ancla constant text := E'  v_hoy date := private.hoy_ar();\n';
  v_nueva constant text := E'  v_hoy date := private.dia_caja();  -- 0068: día de caja (corta a las 06:00)\n';
begin
  -- 1. Funciones cuyo «hoy» es entero el día de caja.
  foreach v_fn in array array[
    'public.abrir_caja(public.tipo_caja, date)',
    'public.cerrar_caja(uuid)',
    'public.estado_caja_porteria()',
    'public.integrar_caja_porteria(uuid, text, numeric, date)',
    'public.registrar_canon(uuid, integer, public.medio_pago, text, text, text, text, uuid, date, numeric)',
    'public.registrar_ingreso(uuid, numeric, public.medio_pago, text, text, text, uuid, date)',
    'public.cobrar_diario(uuid, uuid, integer, jsonb, date, text, uuid, numeric)'
  ] loop
    v_def := pg_get_functiondef(v_fn::regprocedure);
    if (length(v_def) - length(replace(v_def, v_ancla, ''))) / length(v_ancla) <> 1 then
      raise exception '%: el ancla de v_hoy no aparece una sola vez', v_fn;
    end if;
    v_def := replace(v_def, v_ancla, v_nueva);

    -- registrar_ingreso usa hoy_ar() también para la fecha por defecto.
    if v_fn like 'public.registrar_ingreso(%' then
      if (length(v_def) - length(replace(v_def, E'  v_fecha date := coalesce(p_fecha, private.hoy_ar());\n', '')))
         / length(E'  v_fecha date := coalesce(p_fecha, private.hoy_ar());\n') <> 1 then
        raise exception '%: el ancla de v_fecha no aparece una sola vez', v_fn;
      end if;
      v_def := replace(v_def,
        E'  v_fecha date := coalesce(p_fecha, private.hoy_ar());\n',
        E'  v_fecha date := coalesce(p_fecha, private.dia_caja());\n');
    end if;

    if position('private.hoy_ar()' in v_def) > 0 then
      raise exception '%: quedó un private.hoy_ar() sin pasar al día de caja', v_fn;
    end if;
    execute v_def;
  end loop;

  -- 2. registrar_cobro: solo la caja del día (el cheque sigue con el día calendario).
  v_fn := 'public.registrar_cobro(uuid, uuid, jsonb, text, boolean, uuid, numeric)';
  v_def := pg_get_functiondef(v_fn::regprocedure);
  if (length(v_def) - length(replace(v_def,
        E'  v_dia := least(v_caja.fecha, v_hoy);\n  v_fecha_pago := case when v_dia < v_hoy\n', '')))
     / length(E'  v_dia := least(v_caja.fecha, v_hoy);\n  v_fecha_pago := case when v_dia < v_hoy\n') <> 1 then
    raise exception '%: el ancla de v_dia no aparece una sola vez', v_fn;
  end if;
  execute replace(v_def,
    E'  v_dia := least(v_caja.fecha, v_hoy);\n  v_fecha_pago := case when v_dia < v_hoy\n',
    E'  -- 0068: «un día anterior» se mide con el día de caja (corta a las 06:00): en la caja de la\n'
    || E'  -- noche el cobro lleva la hora real.\n'
    || E'  v_dia := least(v_caja.fecha, private.dia_caja());\n'
    || E'  v_fecha_pago := case when v_dia < private.dia_caja()\n');

  -- 3. pagar_gasto: la caja de administración de hoy es la del día de caja (la fecha de un
  --    pago desde Tesorería sigue con el día calendario).
  v_fn := 'public.pagar_gasto(uuid, text, public.medio_pago, date, uuid)';
  v_def := pg_get_functiondef(v_fn::regprocedure);
  if (length(v_def) - length(replace(v_def,
        E'      where c.org_id = v_org and c.tipo = ''administracion'' and c.fecha = v_hoy;\n', '')))
     / length(E'      where c.org_id = v_org and c.tipo = ''administracion'' and c.fecha = v_hoy;\n') <> 2 then
    raise exception '%: el ancla de la caja de hoy no aparece dos veces', v_fn;
  end if;
  if (length(v_def) - length(replace(v_def,
        E'        values (v_org, ''administracion'', v_hoy, (select auth.uid()))\n', '')))
     / length(E'        values (v_org, ''administracion'', v_hoy, (select auth.uid()))\n') <> 1 then
    raise exception '%: el ancla del alta de la caja no aparece una sola vez', v_fn;
  end if;
  v_def := replace(v_def,
    E'      where c.org_id = v_org and c.tipo = ''administracion'' and c.fecha = v_hoy;\n',
    E'      where c.org_id = v_org and c.tipo = ''administracion'' and c.fecha = private.dia_caja();  -- 0068\n');
  v_def := replace(v_def,
    E'        values (v_org, ''administracion'', v_hoy, (select auth.uid()))\n',
    E'        values (v_org, ''administracion'', private.dia_caja(), (select auth.uid()))  -- 0068\n');
  execute v_def;
end $do$;
