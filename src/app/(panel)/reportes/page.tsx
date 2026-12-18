import Link from "next/link";
import { ArrowRight, Equal, FileText, Minus, Receipt, TrendingUp, type LucideIcon } from "lucide-react";
import { requireRol } from "@/lib/auth";
import { ROLES_REPORTES } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";
import { formatARS, labelPeriodo, periodoActual } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Money } from "@/components/shared/money";
import { BotonExportar } from "@/components/shared/boton-exportar";
import { SelectorPeriodo } from "@/components/reportes/selector-periodo";
import { MenuExportar } from "@/components/reportes/menu-exportar";
import { FilaIngreso, type ResumenConcepto } from "@/components/reportes/fila-ingreso";
import { GastosPorRubro, type GastoSuelto } from "@/components/reportes/gastos-por-rubro";
import { etiquetaGasto } from "@/components/gastos/tipos";
import { montosEstimado, sumarEstimado } from "@/lib/estimado";
import { gastosPorRubro, pagadoYPendiente } from "@/lib/gastos-rubro";
import { ChartCobranzaDiaria } from "@/components/charts/chart-cobranza-diaria";
import { ChartGastosRubro } from "@/components/charts/chart-gastos-rubro";
import { rangoDelPeriodo, serieDesdeTotales } from "@/components/charts/serie-cobranza";

export const metadata = { title: "Reportes" };

/** Un término del balance con su signo (−, =) pegado adelante: si no entra en el
 * renglón, baja entero y el signo nunca queda colgando. */
function TerminoBalance({
  signo: Signo,
  etiqueta,
  children,
}: {
  signo?: LucideIcon;
  etiqueta: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-end gap-3">
      {Signo ? (
        <Signo className="mb-2 size-5 shrink-0 text-muted-foreground" strokeWidth={2} aria-hidden />
      ) : (
        <span aria-hidden className="size-5 shrink-0 sm:hidden" />
      )}
      <div className="min-w-0">
        <p className="text-sm text-muted-foreground">{etiqueta}</p>
        {children}
      </div>
    </div>
  );
}

export default async function ReportesPage({
  searchParams,
}: {
  searchParams: Promise<{ periodo?: string | string[] }>;
}) {
  // Reportes: el Líder de Procesos (J7) y Administración (20/11/2026), ver ROLES_REPORTES.
  const perfil = await requireRol(...ROLES_REPORTES);
  const sp = await searchParams;
  const crudo = typeof sp.periodo === "string" ? sp.periodo : "";
  const periodo = /^\d{4}-\d{2}-01$/.test(crudo) ? crudo : periodoActual();

  const supabase = await createClient();
  const rango = rangoDelPeriodo(periodo);
  // Cobros + bono camioneros + ventas sin cliente por día argentino, sumados en SQL
  // (cobranza_diaria, 0024 y 0053): traer las filas se cortaba en 1000 y el gráfico daba menos.
  const [ingresosRes, gastosRes, gastosSueltosRes, cobranzaRes, conceptosIngresoRes] = await Promise.all([
    supabase.rpc("resumen_conceptos", { p_periodo: periodo }),
    supabase.rpc("resumen_gastos", { p_periodo: periodo }),
    // Los gastos de cada rubro, con el mismo criterio de mes que resumen_gastos (gastos.periodo).
    supabase
      .from("gastos")
      .select("id, descripcion, tipo, monto, estado, fecha_pago, vencimiento, rubro:rubros_gasto(codigo, nombre)")
      .eq("org_id", perfil.org_id)
      .eq("periodo", periodo)
      .neq("estado", "anulado")
      .order("creado_en"),
    supabase.rpc("cobranza_diaria", { p_desde: rango.desde, p_hasta: rango.hasta }),
    supabase.from("conceptos").select("codigo").eq("org_id", perfil.org_id).eq("tipo", "ingreso"),
  ]);

  const serieCobranza = serieDesdeTotales(rango.desde, rango.hasta, cobranzaRes.data ?? []);
  const hayCobros = serieCobranza.some((p) => p.monto > 0);

  const ingresos = (ingresosRes.data ?? []) as ResumenConcepto[];

  // Un renglón por rubro, aunque haya tenido gastos fijos y variables (src/lib/gastos-rubro.ts).
  const gastos = gastosPorRubro(gastosRes.data ?? []);
  const gastosGrafico = gastos.rubros.map((r) => ({
    codigo: r.codigo,
    nombre: r.nombre,
    total: pagadoYPendiente(r),
  }));
  const hayGastosConMonto = gastosGrafico.some((g) => g.total > 0);

  // Lo que se abre al tocar un rubro, por fecha. Si no se pudo leer, los totales salen igual.
  if (gastosSueltosRes.error) console.error("reportes: gastos sueltos", gastosSueltosRes.error.message);
  const gastosSueltos = new Map<string, GastoSuelto[]>();
  for (const g of gastosSueltosRes.data ?? []) {
    if (!g.rubro) continue;
    const suelto: GastoSuelto = {
      id: g.id,
      etiqueta: etiquetaGasto(g.descripcion, g.rubro.nombre),
      tipo: g.tipo,
      monto: Number(g.monto),
      pagado: g.estado === "pagado",
      fecha: g.estado === "pagado" ? g.fecha_pago : g.vencimiento,
    };
    const previos = gastosSueltos.get(g.rubro.codigo);
    if (previos) previos.push(suelto);
    else gastosSueltos.set(g.rubro.codigo, [suelto]);
  }
  for (const lista of gastosSueltos.values()) {
    lista.sort((a, b) => (a.fecha ?? "9999-12-31").localeCompare(b.fecha ?? "9999-12-31"));
  }

  // Estimado = cobrado + falta cobrar: lo que se espera cobrar si los que están en término
  // pagan en término (src/lib/estimado.ts, igual en todo el sistema). Aparte, el tope si pagan
  // fuera de término y los "Beneficios otorgados" (los descuentos ya hechos a quienes pagaron
  // en término, como en la impresión y el Excel).
  const totIngresos = sumarEstimado(ingresos);
  const hayEnTermino = totIngresos.enTermino > 0.5;
  const hayOtorgados = totIngresos.otorgados > 0.5;
  const columnasTotales = 3 + (hayEnTermino ? 1 : 0) + (hayOtorgados ? 1 : 0);
  // El bono camioneros entra en el estimado (se cobra en portería, sin estimado propio: suma
  // lo cobrado), igual que en Facturación: se aclara cuánto es.
  const bono = ingresos.find((f) => f.codigo === "BC");
  const bonoCamioneros = bono ? montosEstimado(bono).estimado : 0;
  // 0053: lo que se cobra sin cliente (venta de vacíos y tarimas…), tampoco tiene estimado.
  const codigosIngreso = new Set((conceptosIngresoRes.data ?? []).map((c) => c.codigo));
  const ventasSinCliente = ingresos
    .filter((f) => codigosIngreso.has(f.codigo))
    .reduce((acc, f) => acc + montosEstimado(f).estimado, 0);

  const resultado = totIngresos.cobrado - gastos.total.pagado;

  return (
    <div className="space-y-8">
      <PageHeader
        titulo="Reportes"
        descripcion="Cuánto se estimó, cuánto entró y cuánto se gastó en el mes. Todo se puede bajar a Excel."
      >
        <MenuExportar rol={perfil.rol} periodo={periodo} />
        <BotonExportar
          dataset="balance_mensual"
          periodo={periodo}
          label="Balance del mes (.xlsx)"
        />
        <Button asChild size="lg" className="h-13 px-6 text-base font-semibold" data-tour="reportes-contadora">
          <Link href={`/reporte-mensual/${periodo}`}>
            <FileText className="size-5" strokeWidth={2} />
            Reporte para la contadora
          </Link>
        </Button>
      </PageHeader>

      <SelectorPeriodo periodo={periodo} />

      {/* Cobranza día a día */}
      <Card data-tour="reportes-cobranza">
        <CardHeader>
          <CardTitle className="text-base">Cobranza día a día</CardTitle>
        </CardHeader>
        <CardContent>
          {hayCobros ? (
            <div data-tour="reportes-grafico">
              <ChartCobranzaDiaria data={serieCobranza} />
            </div>
          ) : (
            <p className="py-6 text-sm text-muted-foreground">
              Sin cobros registrados en {labelPeriodo(periodo)}. Cuando entren
              cobros vas a ver acá cuánto se cobró cada día.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Ingresos por concepto */}
      <Card data-tour="reportes-ingresos">
        <CardHeader>
          <CardTitle className="text-lg">Ingresos de {labelPeriodo(periodo)}</CardTitle>
        </CardHeader>
        <CardContent>
          {ingresos.length === 0 ? (
            <EmptyState
              icono={TrendingUp}
              titulo={`Todavía no se generó ${labelPeriodo(periodo)}`}
              descripcion="Cuando se genere el período vas a ver acá lo estimado, lo cobrado y lo que falta, concepto por concepto."
            >
              <Button asChild variant="outline" className="h-11 px-5">
                <Link href="/facturacion">
                  Ir a Facturación
                  <ArrowRight className="size-4" />
                </Link>
              </Button>
            </EmptyState>
          ) : (
            <>
              <div className="divide-y" data-tour="reportes-conceptos">
                {ingresos.map((fila) => (
                  <FilaIngreso key={fila.codigo} fila={fila} />
                ))}
              </div>
              <div
                data-tour="reportes-totales"
                className={cn(
                  "mt-4 grid grid-cols-2 gap-4 border-t pt-4",
                  columnasTotales === 5
                    ? "sm:grid-cols-3 xl:grid-cols-5"
                    : columnasTotales === 4
                      ? "sm:grid-cols-4"
                      : "sm:grid-cols-3"
                )}
              >
                <div className="min-w-0">
                  <p className="text-sm text-muted-foreground">Estimado</p>
                  <Money monto={totIngresos.estimado} className="text-lg font-semibold break-words" />
                  <p className="text-sm text-muted-foreground">pagando en término</p>
                  {bonoCamioneros > 0 ? (
                    <p className="text-sm text-muted-foreground">
                      incluye <span className="whitespace-nowrap">{formatARS(bonoCamioneros)}</span>{" "}
                      de bono camioneros
                    </p>
                  ) : null}
                  {ventasSinCliente > 0 ? (
                    <p className="text-sm text-muted-foreground">
                      incluye <span className="whitespace-nowrap">{formatARS(ventasSinCliente)}</span>{" "}
                      de ventas sin cliente
                    </p>
                  ) : null}
                </div>
                <div className="min-w-0">
                  <p className="text-sm text-muted-foreground">Cobrado</p>
                  <Money
                    monto={totIngresos.cobrado}
                    className="text-lg font-bold break-words text-pagado"
                  />
                </div>
                <div className="min-w-0">
                  <p className="text-sm text-muted-foreground">Falta cobrar</p>
                  <Money
                    monto={totIngresos.falta}
                    className="text-lg font-bold break-words text-pendiente"
                  />
                </div>
                {hayEnTermino ? (
                  <div className="min-w-0">
                    <p className="text-sm text-muted-foreground">Si pagan fuera de término</p>
                    <p className="text-lg font-semibold break-words">
                      <span className="text-base font-normal text-muted-foreground">hasta </span>
                      <Money monto={totIngresos.fueraDeTermino} />
                    </p>
                    <p className="text-sm text-muted-foreground">
                      <span className="whitespace-nowrap">{formatARS(totIngresos.enTermino)}</span> más
                    </p>
                  </div>
                ) : null}
                {hayOtorgados ? (
                  <div className="min-w-0">
                    <p className="text-sm text-muted-foreground">Beneficios otorgados</p>
                    <Money monto={totIngresos.otorgados} className="text-lg font-semibold break-words" />
                    <p className="text-sm text-muted-foreground">ya descontados</p>
                  </div>
                ) : null}
              </div>
              <p className="mt-3 text-sm text-muted-foreground">
                Estimado = cobrado + falta cobrar: lo que se espera cobrar si los que están en
                término pagan en término.
                {hayEnTermino
                  ? " Si pagan después del vencimiento, pierden el beneficio y se cobra más, hasta lo que dice «Si pagan fuera de término»."
                  : ""}
              </p>
            </>
          )}
        </CardContent>
      </Card>

      {/* Gastos por rubro */}
      <Card data-tour="reportes-gastos">
        <CardHeader>
          <CardTitle className="text-lg">Gastos de {labelPeriodo(periodo)}</CardTitle>
        </CardHeader>
        <CardContent>
          {gastos.rubros.length === 0 ? (
            <EmptyState
              icono={Receipt}
              titulo="Sin gastos este mes"
              descripcion={`No hay gastos cargados en ${labelPeriodo(periodo)}.`}
            />
          ) : (
            <>
              {hayGastosConMonto ? (
                <div className="mb-6 border-b pb-6">
                  <ChartGastosRubro data={gastosGrafico} />
                </div>
              ) : null}
              <GastosPorRubro resumen={gastos} gastos={gastosSueltos} />
            </>
          )}
        </CardContent>
      </Card>

      {/* Balance simple del mes */}
      <Card data-tour="reportes-balance">
        <CardHeader>
          <CardTitle className="text-lg">Balance de {labelPeriodo(periodo)}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:flex sm:flex-wrap sm:items-end sm:gap-x-6">
            <TerminoBalance etiqueta="Cobrado">
              <Money
                monto={totIngresos.cobrado}
                className="text-2xl font-bold text-pagado"
              />
            </TerminoBalance>
            <TerminoBalance signo={Minus} etiqueta="Gastado (pagado)">
              <Money monto={gastos.total.pagado} className="text-2xl font-bold" />
            </TerminoBalance>
            <TerminoBalance signo={Equal} etiqueta="Resultado del mes">
              <Money
                monto={resultado}
                className={cn(
                  "text-2xl font-bold",
                  resultado >= 0 ? "text-pagado" : "text-pendiente"
                )}
              />
            </TerminoBalance>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
