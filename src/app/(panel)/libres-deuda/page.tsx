import { FileCheck2 } from "lucide-react";
import { requireRol } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatFechaTS, periodoActual } from "@/lib/format";
import { categoriasDeRol, LABEL_CATEGORIA } from "@/lib/segmentos";
import { CATEGORIAS_LIBRES_DEUDA, leerMes, nombreMesLibre } from "@/lib/libre-deuda";
import { nombreMes } from "@/lib/mes-anterior";
import { textoEspacios } from "@/components/mapa/geometria";
import type { TipoEspacio } from "@/components/mapa/tipos";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { AlertaError } from "@/components/cobranza/alerta-error";
import { mensajeDeError } from "@/lib/actions/result";
import { ListaLibresDeuda, type FilaLibreDeuda } from "@/components/libre-deuda/lista-libres-deuda";
import { SolapasMeses, type MesLibres } from "@/components/libre-deuda/solapas-meses";

export const metadata = { title: "Libres deuda" };

/** Cuántos meses generados se ofrecen (igual que libres_deuda_por_mes). Más viejos, desde la ficha. */
const MAX_MESES = 12;

/**
 * Pedido de Administración (12/11/2026): «cuando un cliente paga el 100%, que nos marque una
 * alerta para que las chicas impriman los libres de deuda todos juntos… lo firman y se los
 * reparten». Los que pagaron todo el mes (libres_deuda_del_mes, 0064); el número del menú cuenta
 * los del mes en curso que todavía no se imprimieron.
 *
 * Desde el 13/12/2026, también los meses anteriores (0071): una solapa por mes. El mes en curso es
 * para quien no debe nada; uno que ya pasó, para quien no debe nada hasta ese mes, aunque ya deba
 * el que corre.
 */
export default async function LibresDeudaPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string }>;
}) {
  const perfil = await requireRol("admin", "lider");
  const actual = periodoActual();
  const pedido = leerMes((await searchParams).mes);
  const categorias = categoriasDeRol(perfil.rol).filter((c) => CATEGORIAS_LIBRES_DEUDA.includes(c));

  const supabase = await createClient();
  const delMes = (p: string) => supabase.rpc("libres_deuda_del_mes", { p_periodo: p });
  const [periodosRes, resumenRes, pedidoRes] = await Promise.all([
    supabase
      .from("periodos")
      .select("periodo")
      .eq("org_id", perfil.org_id)
      .not("generado_en", "is", null)
      .lte("periodo", actual)
      .order("periodo", { ascending: false })
      .limit(MAX_MESES),
    supabase.rpc("libres_deuda_por_mes"),
    delMes(pedido ?? actual),
  ]);

  const generados = (periodosRes.data ?? []).map((p) => p.periodo);
  const resumen = (resumenRes.data ?? []).filter((r) => categorias.includes(r.categoria));
  const meses: MesLibres[] = (generados.length > 0 ? generados : [actual]).map((periodo) => {
    const suyos = resumen.filter((r) => r.periodo === periodo);
    return {
      periodo,
      listos: resumenRes.error ? null : suyos.reduce((acc, r) => acc + r.listos, 0),
      sinImprimir: suyos.reduce((acc, r) => acc + r.sin_imprimir, 0),
    };
  });
  // Los primeros días, con el mes nuevo sin generar, se abre el que acaba de pasar.
  const periodo = pedido && meses.some((m) => m.periodo === pedido) ? pedido : meses[0].periodo;
  const { data, error } = periodo === (pedido ?? actual) ? pedidoRes : await delMes(periodo);

  const mes = nombreMesLibre(periodo);
  const pasado = periodo < actual;
  const clientes = (data ?? [])
    .filter((f) => categorias.includes(f.categoria))
    .sort((a, b) => a.codigo - b.codigo);

  const ids = clientes.map((f) => f.cliente_id);
  const [{ data: espacios }, { data: apodos }] =
    ids.length > 0
      ? await Promise.all([
          supabase
            .from("espacios")
            .select("cliente_id, tipo, numero, medio, propio, x, y")
            .eq("org_id", perfil.org_id)
            .in("cliente_id", ids),
          supabase.from("clientes").select("id, apodo").in("id", ids).not("apodo", "is", null),
        ])
      : [{ data: [] }, { data: [] }];
  const apodoDe = new Map((apodos ?? []).map((c) => [c.id, c.apodo]));

  const filas: FilaLibreDeuda[] = clientes.map((f) => {
    const suyos = (espacios ?? []).filter((e) => e.cliente_id === f.cliente_id);
    const lugares = textoEspacios(
      suyos.map((e) => ({
        tipo: e.tipo as TipoEspacio,
        numero: e.numero,
        medio: e.medio,
        propio: e.propio,
        x: Number(e.x),
        y: Number(e.y),
      }))
    );
    return {
      clienteId: f.cliente_id,
      codigo: f.codigo,
      nombre: f.nombre,
      apodo: apodoDe.get(f.cliente_id) ?? null,
      lugares: lugares || (categorias.length > 1 ? LABEL_CATEGORIA[f.categoria] : ""),
      numeros: suyos.flatMap((e) => (e.numero ? [e.numero] : [])),
      completo: f.completo_en ? formatFechaTS(f.completo_en).slice(0, 5) : null,
      impreso: f.impreso_en ? formatFechaTS(f.impreso_en).slice(0, 5) : null,
      veces: f.veces ?? 0,
    };
  });
  const paraImprimir = filas.filter((f) => !f.impreso).length;

  return (
    <div className="space-y-4">
      <PageHeader
        titulo="Libres deuda"
        descripcion="Los que ya pagaron todo el mes: imprimí sus libres deuda juntos, firmalos y entregalos. Cada solapa es un mes."
      />

      <div>
        <SolapasMeses meses={meses} activo={periodo} />
        <div className="rounded-xl rounded-tl-none border bg-card">
          {error ? (
            <div className="p-4">
              <AlertaError error={mensajeDeError(error)} titulo="No se pudo armar la lista" />
            </div>
          ) : filas.length === 0 ? (
            <EmptyState
              icono={FileCheck2}
              titulo={pasado ? `Nadie tiene pago todo ${mes}` : `Todavía nadie pagó todo ${mes}`}
              descripcion={
                pasado
                  ? "Apenas alguien salda ese mes y lo que debía de antes, aparece acá para imprimir su libre deuda."
                  : "Apenas un cliente salda el mes completo y no debe nada de antes, aparece acá para imprimir su libre deuda."
              }
              className="border-0 bg-transparent"
            />
          ) : (
            <>
              <div className="space-y-1 px-4 py-4" data-tour="libres-resumen">
                <p className="text-base font-medium">
                  {paraImprimir === 0
                    ? `Ya imprimiste todos los de ${mes}.${pasado ? "" : " Si alguien más termina de pagar, aparece arriba de todo."}`
                    : paraImprimir === 1
                      ? `1 cliente pagó todo ${mes} y falta imprimir su libre deuda.`
                      : `${paraImprimir} clientes pagaron todo ${mes} y falta imprimir sus libres deuda.`}
                </p>
                <p className="max-w-prose text-sm text-muted-foreground">
                  {pasado
                    ? `El papel dice que no deben nada por ${nombreMes(periodo)} ni por los meses anteriores: se lo podés dar aunque ya deban algo de después.`
                    : "Salen uno por hoja. Al imprimir quedan anotados, y el número del menú se apaga."}
                </p>
              </div>
              <ListaLibresDeuda key={periodo} filas={filas} periodo={periodo} />
            </>
          )}
        </div>
      </div>

      {!error && filas.length > 0 ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          {pasado
            ? `¿Falta alguien? Debe algo de ${mes} o de antes: cuando lo paga, aparece solo. El de un ambulante o un empleado sale desde su ficha.`
            : `Aparece quien pagó todo lo de ${mes} y no debe nada de antes (ni lo que todavía no venció). Si después se le carga algo, sale de la lista hasta que lo pague.`}
        </p>
      ) : null}
    </div>
  );
}
