-- ============================================================
-- 0071 · Libres deuda de meses anteriores (pedido del mercado, 13/12/2026)
--
-- «Necesitamos que nos permita descargar los libre deuda de meses anteriores. Solo nos permite
-- del corriente mes.»
--
-- La regla de la 0064 («no debe nada, de ningún mes») solo sirve para el mes en curso: apenas se
-- genera diciembre todos deben algo, y quien pagó todo noviembre se quedaba sin su libre deuda de
-- noviembre. Ahora la regla mira el mes del papel:
--
--  · El mes en curso, igual que siempre: no debe nada, de ningún mes.
--  · Un mes que ya pasó: no debe nada de ese mes ni de los anteriores. Lo que deba de después no
--    cuenta, y el papel lo dice («por noviembre ni por ningún mes anterior»).
--
--  1. private.debe_hasta(p_cliente, p_periodo): la regla, en un solo lugar.
--  2. libres_deuda_del_mes y marcar_libres_deuda (0064) la usan. Mismas firmas y mismos permisos;
--     para el mes en curso dan lo mismo que antes.
--  3. libres_deuda_por_mes(): cuántos hay en cada mes generado y cuántos faltan imprimir.
--
-- En la app, la misma regla: src/lib/libre-deuda.ts (mesesConLibreDeuda y armarLibresDeuda).
-- ============================================================

-- ------------------------------------------------------------
-- ¿Debe algo que le impida el libre deuda de ese mes? Con los permisos de quien consulta.
-- ------------------------------------------------------------
create or replace function private.debe_hasta(p_cliente uuid, p_periodo date)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.cargos g
     where g.cliente_id = p_cliente
       and g.estado in ('pendiente', 'parcial')
       and (g.periodo <= p_periodo
            or p_periodo >= date_trunc('month', private.hoy_ar())::date))
$$;
revoke all on function private.debe_hasta(uuid, date) from public, anon;
grant execute on function private.debe_hasta(uuid, date) to authenticated;

-- ------------------------------------------------------------
-- Los que están al día con un mes.
-- ------------------------------------------------------------
create or replace function public.libres_deuda_del_mes(p_periodo date)
returns table (
  cliente_id uuid,
  codigo integer,
  nombre text,
  categoria public.categoria_cliente,
  completo_en timestamptz,
  impreso_en timestamptz,
  veces integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.id, c.codigo, c.nombre, c.categoria,
    -- Cuándo terminó de pagar el mes: la última imputación a un cargo del mes.
    (select max(i.creado_en)
       from public.imputaciones i
       join public.cargos g on g.id = i.cargo_id
      where g.cliente_id = c.id and g.periodo = p_periodo and g.estado <> 'anulado'),
    ld.impreso_en, ld.veces
  from public.clientes c
  left join public.libres_deuda ld on ld.cliente_id = c.id and ld.periodo = p_periodo
  where c.activo
    -- La deuda de antes del sistema (RD) va en el mes anterior al primero: no es un mes pago.
    and exists (select 1 from public.cargos g
                 where g.cliente_id = c.id and g.periodo = p_periodo
                   and g.estado <> 'anulado' and g.origen <> 'deuda')
    and not private.debe_hasta(c.id, p_periodo)
$$;
revoke all on function public.libres_deuda_del_mes(date) from public, anon;
grant execute on function public.libres_deuda_del_mes(date) to authenticated;

-- ------------------------------------------------------------
-- Cuántos hay en cada mes generado (los últimos 12) y cuántos faltan imprimir, por categoría:
-- cada rol suma las suyas. Un mes sin ninguno no trae filas.
-- ------------------------------------------------------------
create or replace function public.libres_deuda_por_mes()
returns table (
  periodo date,
  categoria public.categoria_cliente,
  listos integer,
  sin_imprimir integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.periodo, l.categoria, count(*)::integer, (count(*) filter (where l.impreso_en is null))::integer
  from (select pe.periodo
          from public.periodos pe
         where pe.generado_en is not null
           and pe.periodo <= date_trunc('month', private.hoy_ar())::date
         order by pe.periodo desc
         limit 12) p
  cross join lateral public.libres_deuda_del_mes(p.periodo) l
  group by p.periodo, l.categoria
$$;
revoke all on function public.libres_deuda_por_mes() from public, anon;
grant execute on function public.libres_deuda_por_mes() to authenticated;

-- ------------------------------------------------------------
-- Anotar los impresos.
-- ------------------------------------------------------------
create or replace function public.marcar_libres_deuda(p_clientes uuid[], p_periodo date default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := private.org_actual();
  v_rol public.rol_usuario := private.rol_actual();
  v_uid uuid := (select auth.uid());
  v_mes date := date_trunc('month', private.hoy_ar())::date;
  v_periodo date := date_trunc('month', coalesce(p_periodo, private.hoy_ar()))::date;
  v_categorias public.categoria_cliente[];
  v_n integer;
begin
  if v_org is null then raise exception 'Sin perfil activo'; end if;
  -- Quien emite el libre deuda: Administración (puesteros y empleados), el Jefe de Portería
  -- (quinteros y ambulantes) y el Líder (todos), como en la pantalla.
  v_categorias := case v_rol
    when 'lider' then array['puestero', 'quintero', 'ambulante', 'empleado']::public.categoria_cliente[]
    when 'admin' then array['puestero', 'empleado']::public.categoria_cliente[]
    when 'guardia' then array['quintero', 'ambulante']::public.categoria_cliente[]
    else null end;
  if v_categorias is null then raise exception 'El libre deuda lo emiten Administración y el Jefe de Portería'; end if;
  if p_clientes is null or cardinality(p_clientes) = 0 then return 0; end if;
  if cardinality(p_clientes) > 500 then raise exception 'Son demasiados clientes de una vez'; end if;

  insert into public.libres_deuda as ld (org_id, cliente_id, periodo, impreso_por)
  select v_org, c.id, v_periodo, v_uid
    from public.clientes c
   where c.id = any (p_clientes)
     and c.org_id = v_org
     and c.categoria = any (v_categorias)
     -- Con deuda no hay libre deuda: no se anota.
     and not private.debe_hasta(c.id, v_periodo)
     -- El de un mes que ya pasó, solo si ese mes tuvo algo para pagar. (El de hoy sale igual para
     -- quien todavía no tiene cargos este mes.)
     and (v_periodo >= v_mes
          or exists (select 1 from public.cargos g
                      where g.cliente_id = c.id and g.periodo = v_periodo
                        and g.estado <> 'anulado' and g.origen <> 'deuda'))
  on conflict (cliente_id, periodo) do update
    set impreso_en = now(), impreso_por = excluded.impreso_por, veces = ld.veces + 1;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.marcar_libres_deuda(uuid[], date) from public, anon;
grant execute on function public.marcar_libres_deuda(uuid[], date) to authenticated;
