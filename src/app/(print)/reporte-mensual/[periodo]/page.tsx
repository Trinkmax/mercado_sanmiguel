import { notFound } from "next/navigation";
import { requireRol } from "@/lib/auth";
import { ROLES_REPORTES } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";
import { formatFecha, hoyISO, labelPeriodo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BotonImprimir } from "@/components/shared/boton-imprimir";
import { Marca } from "@/components/shared/marca";
import { Money } from "@/components/shared/money";
import { montosEstimado, sumarEstimado } from "@/lib/estimado";
import { LABEL_TIPO_GASTO, gastosPorRubro, type GastosDeRubro } from "@/lib/gastos-rubro";

export const metadata = { title: "Reporte mensual" };

const th = "py-1.5 text-[0.7rem] font-semibold uppercase tracking-wider text-muted-foreground";
const td = "py-1.5 align-top";
// Al imprimir, el navegador repite el pie de una tabla en cada hoja: el total del mes salía en la
// primera con rubros todavía por listar. Así sale una sola vez, al final.
const pieDeTabla = "print:table-row-group";

/** El tipo de un rubro o, si tuvo gastos fijos y variables, cuánto de cada uno. */
function TipoDelRubro({ rubro }: { rubro: GastosDeRubro }) {
  if (rubro.tipos.length === 1) return LABEL_TIPO_GASTO[rubro.tipos[0]];
  return (
    <dl className="grid w-fit grid-cols-[auto_auto] gap-x-3 whitespace-nowrap">
      <dt>{LABEL_TIPO_GASTO.fijo}</dt>
      <dd className="text-right text-muted-foreground">
        <Money monto={rubro.fijo} />
      </dd>
      <dt>{LABEL_TIPO_GASTO.variable}</dt>
      <dd className="text-right text-muted-foreground">
        <Money monto={rubro.variable} />
      </dd>
    </dl>
  );
}

export default async function ReporteMensualPage({
  params,
}: {
  params: Promise<{ periodo: string }>;
}) {
  const { periodo } = await params;
  if (!/^\d{4}-\d{2}-01$/.test(periodo)) notFound();

  // Los mismos que ven Reportes: el Líder de Procesos (J7) y Administración (20/11/2026).
  const perfil = await requireRol(...ROLES_REPORTES);
  const supabase = await createClient();

  const [ingresosRes, gastosRes] = await Promise.all([
    supabase.rpc("resumen_conceptos", { p_periodo: periodo }),
    supabase.rpc("resumen_gastos", { p_periodo: periodo }),
  ]);

  const ingresos = ingresosRes.data ?? [];
  // Un renglón por rubro, aunque haya tenido gastos fijos y variables (src/lib/gastos-rubro.ts).
  const gastos = gastosPorRubro(gastosRes.data ?? []);

  // Estimado = cobrado + pendiente: lo que se espera cobrar si los que están en término pagan
  // en término (src/lib/estimado.ts, igual que en pantalla y en el Excel). El precio completo y
  // el tope si pagan fuera de término se aclaran debajo de la tabla.
  const filasIngresos = ingresos.map((f) => ({ ...f, montos: montosEstimado(f) }));
  const totIngresos = sumarEstimado(ingresos);
  const resultado = totIngresos.cobrado - gastos.total.pagado;

  return (
    <>
      {/* Sin impresión directa: este reporte suele guardarse como PDF para la contadora. */}
      <BotonImprimir volverA="/reportes" />

      <div className="etiqueta">
        <div className="etiqueta-interior space-y-7">
          {/* Cabecera */}
          <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-foreground pb-4">
            <Marca />
            <div className="text-right">
              <h1 className="font-display text-2xl font-semibold uppercase tracking-wide">
                Reporte mensual
              </h1>
              <p className="font-display text-lg uppercase tracking-wide text-muted-foreground">
                {labelPeriodo(periodo)}
              </p>
            </div>
          </header>

          {/* Ingresos por concepto */}
          <section className="space-y-2">
            <h2 className="font-display text-sm font-semibold uppercase tracking-[0.15em]">
              Ingresos por concepto
            </h2>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-foreground/60 text-left">
                  <th className={cn(th, "pr-3")}>Código</th>
                  <th className={cn(th, "pr-3")}>Concepto</th>
                  <th className={cn(th, "pl-3 text-right")}>Estimado pagando en término</th>
                  <th className={cn(th, "pl-3 text-right")}>Cobrado</th>
                  <th className={cn(th, "pl-3 text-right")}>Pendiente</th>
                  <th className={cn(th, "pl-3 text-right")}>Beneficios otorgados</th>
                </tr>
              </thead>
              <tbody>
                {filasIngresos.length === 0 ? (
                  <tr className="border-b border-border">
                    <td className={cn(td, "text-muted-foreground")} colSpan={6}>
                      Sin cargos generados en este período.
                    </td>
                  </tr>
                ) : (
                  filasIngresos.map((f) => (
                    <tr key={f.codigo} className="border-b border-border">
                      <td className={cn(td, "pr-3 font-display tracking-widest")}>
                        {f.codigo}
                      </td>
                      <td className={cn(td, "pr-3")}>{f.nombre}</td>
                      <td className={cn(td, "pl-3 text-right")}>
                        <Money monto={f.montos.estimado} />
                      </td>
                      <td className={cn(td, "pl-3 text-right")}>
                        <Money monto={f.montos.cobrado} />
                      </td>
                      <td className={cn(td, "pl-3 text-right")}>
                        <Money monto={f.montos.falta} />
                      </td>
                      <td className={cn(td, "pl-3 text-right")}>
                        <Money monto={f.montos.otorgados} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot className={pieDeTabla}>
                <tr className="border-t-2 border-foreground font-semibold">
                  <td className="py-2 pr-3" colSpan={2}>
                    Total ingresos
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <Money monto={totIngresos.estimado} />
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <Money monto={totIngresos.cobrado} />
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <Money monto={totIngresos.falta} />
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <Money monto={totIngresos.otorgados} />
                  </td>
                </tr>
              </tfoot>
            </table>
            {filasIngresos.length > 0 ? (
              <p className="text-sm text-muted-foreground">
                Estimado pagando en término = cobrado + pendiente: lo que se espera cobrar si los que están
                en término pagan en término.
                {totIngresos.enTermino > 0.5 ? (
                  <>
                    {" "}
                    Si pagan fuera de término, pierden el beneficio: hasta{" "}
                    <Money monto={totIngresos.fueraDeTermino} className="font-medium text-foreground" /> (
                    <Money monto={totIngresos.enTermino} className="font-medium text-foreground" /> más).
                  </>
                ) : null}
                {totIngresos.completo - totIngresos.estimado > 0.5 ? (
                  <>
                    {" "}
                    A precio completo, sin ningún beneficio, el mes suma{" "}
                    <Money monto={totIngresos.completo} className="font-medium text-foreground" />.
                  </>
                ) : null}
              </p>
            ) : null}
          </section>

          {/* Gastos por rubro */}
          <section className="space-y-2">
            <h2 className="font-display text-sm font-semibold uppercase tracking-[0.15em]">
              Gastos por rubro
            </h2>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-foreground/60 text-left">
                  <th className={cn(th, "pr-3")}>Código</th>
                  <th className={cn(th, "pr-3")}>Rubro</th>
                  <th className={cn(th, "pr-3")}>Tipo</th>
                  <th className={cn(th, "pl-3 text-right")}>Pagado</th>
                  <th className={cn(th, "pl-3 text-right")}>Pendiente</th>
                </tr>
              </thead>
              <tbody>
                {gastos.rubros.length === 0 ? (
                  <tr className="border-b border-border">
                    <td className={cn(td, "text-muted-foreground")} colSpan={5}>
                      Sin gastos cargados en este período.
                    </td>
                  </tr>
                ) : (
                  gastos.rubros.map((g) => (
                    <tr key={g.codigo} className="break-inside-avoid border-b border-border">
                      <td className={cn(td, "pr-3 font-display tracking-widest")}>
                        {g.codigo}
                      </td>
                      <td className={cn(td, "pr-3")}>{g.nombre}</td>
                      <td className={cn(td, "pr-3")}>
                        <TipoDelRubro rubro={g} />
                      </td>
                      <td className={cn(td, "pl-3 text-right")}>
                        <Money monto={g.pagado} />
                      </td>
                      <td className={cn(td, "pl-3 text-right")}>
                        <Money monto={g.pendiente} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot className={pieDeTabla}>
                {/* Ya no hay un bloque de fijos y otro de variables: cuánto suma cada uno, acá. */}
                {gastos.rubros.length > 0
                  ? (
                      [
                        ["Subtotal fijos", gastos.fijos],
                        ["Subtotal variables", gastos.variables],
                      ] as const
                    ).map(([etiqueta, montos], i) => (
                      <tr
                        key={etiqueta}
                        className={cn("break-inside-avoid", i === 0 && "border-t-2 border-foreground")}
                      >
                        <td className={cn(td, "pr-3")} colSpan={3}>
                          {etiqueta}
                        </td>
                        <td className={cn(td, "pl-3 text-right")}>
                          <Money monto={montos.pagado} />
                        </td>
                        <td className={cn(td, "pl-3 text-right")}>
                          <Money monto={montos.pendiente} />
                        </td>
                      </tr>
                    ))
                  : null}
                <tr
                  className={cn(
                    "break-inside-avoid font-semibold",
                    gastos.rubros.length > 0 ? "border-t border-foreground/60" : "border-t-2 border-foreground"
                  )}
                >
                  <td className="py-2 pr-3" colSpan={3}>
                    Total gastos
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <Money monto={gastos.total.pagado} />
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <Money monto={gastos.total.pendiente} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </section>

          {/* Resumen */}
          <section className="space-y-1.5 border-t-2 border-foreground pt-4">
            <h2 className="font-display text-sm font-semibold uppercase tracking-[0.15em]">
              Resumen del mes
            </h2>
            <div className="flex items-baseline justify-between">
              <p>Total percibido</p>
              <Money monto={totIngresos.cobrado} className="font-semibold" />
            </div>
            <div className="flex items-baseline justify-between">
              <p>Total gastado</p>
              <Money monto={gastos.total.pagado} className="font-semibold" />
            </div>
            <div className="flex items-baseline justify-between text-lg font-bold">
              <p>Resultado del mes</p>
              <Money
                monto={resultado}
                className={resultado >= 0 ? "text-pagado" : "text-pendiente"}
              />
            </div>
          </section>

          {/* Pie */}
          <footer className="flex flex-wrap items-baseline justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
            <p>
              Emitido el {formatFecha(hoyISO())} por {perfil.nombre}.
            </p>
            <p>Documento interno — sin validez fiscal.</p>
          </footer>
        </div>
      </div>
    </>
  );
}
