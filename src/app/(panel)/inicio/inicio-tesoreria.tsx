import { Banknote, Landmark, PackageOpen, Receipt, Truck } from "lucide-react";
import type { Perfil } from "@/lib/auth";
import { formatARS, hoyISO, labelPeriodo, periodoActual } from "@/lib/format";
import { CajaRegistradora } from "@/components/shared/iconos";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Money } from "@/components/shared/money";
import { ChartCobranzaDiaria } from "@/components/charts/chart-cobranza-diaria";
import { porcentajeCobrado, sumarEstimado } from "@/lib/estimado";
import {
  cajasParaValidar,
  contar,
  deudaMesesAnteriores,
  resumenDelMes,
  serieUltimos14,
  type Supabase,
} from "./datos";
import { BarraConcepto, BarraEstimado, TarjetaAviso, type Aviso } from "./bloques";
import { DeudaVencida } from "./deuda-vencida";

/**
 * Inicio de Tesorería (J1, J4, J5, J7): no cobra ni tiene caja propia. Lo que
 * importa es cuánto se tendría que cobrar en el mes si pagan en término y cuánto se
 * cobró (estimado vs cobrado), el bono camioneros aparte, y lo que espera su control:
 * cajas para validar, transferencias sin conciliar y cheques para depositar. Debajo del
 * mes, aparte, la deuda vencida de los meses anteriores (10/12/2026).
 */
export async function InicioTesoreria({ perfil, supabase }: { perfil: Perfil; supabase: Supabase }) {
  const org = perfil.org_id;
  const periodo = periodoActual();
  const hoy = hoyISO();

  const [
    resumen,
    serie,
    cajasValidar,
    transferenciasCobros,
    chequesListos,
    gastosVencidos,
    transferenciasBono,
    transferenciasGastos,
    transferenciasVentas,
    deudaAnterior,
  ] = await Promise.all([
      resumenDelMes(supabase, periodo),
      serieUltimos14(supabase),
      cajasParaValidar(supabase, org),
      contar(
        supabase
          .from("pagos")
          .select("id", { count: "exact", head: true })
          .eq("org_id", org)
          .eq("medio", "transferencia")
          .eq("anulado", false)
          .eq("conciliado", false)
      ),
      contar(
        supabase
          .from("cheques")
          .select("id", { count: "exact", head: true })
          .eq("org_id", org)
          .eq("estado", "en_cartera")
          .lte("fecha_cobro", hoy)
      ),
      contar(
        supabase
          .from("gastos")
          .select("id", { count: "exact", head: true })
          .eq("org_id", org)
          .eq("estado", "pendiente")
          .lt("vencimiento", hoy)
      ),
      // Bono camioneros cobrado por transferencia: también se cruza con el banco (J2).
      contar(
        supabase
          .from("canon_camiones")
          .select("id", { count: "exact", head: true })
          .eq("org_id", org)
          .eq("medio", "transferencia")
          .eq("anulado", false)
          .eq("conciliado", false)
      ),
      // Gastos pagados por banco: Tesorería también los busca en el resumen (0049).
      contar(
        supabase
          .from("gastos")
          .select("id", { count: "exact", head: true })
          .eq("org_id", org)
          .eq("estado", "pagado")
          .eq("medio_pago", "transferencia")
          .eq("conciliado", false)
      ),
      // Ventas sin cliente cobradas por transferencia (0053).
      contar(
        supabase
          .from("ingresos_varios")
          .select("id", { count: "exact", head: true })
          .eq("org_id", org)
          .eq("medio", "transferencia")
          .eq("anulado", false)
          .eq("conciliado", false)
      ),
      deudaMesesAnteriores(supabase, org),
    ]);
  // En Tesorería → Conciliar van en listas separadas (cobros, bono camioneros y gastos por
  // banco): el aviso dice cuántas de cada una, así los números de las dos pantallas cuadran.
  const transferencias = transferenciasCobros + transferenciasBono + transferenciasGastos + transferenciasVentas;
  const partesTransferencias = [
    transferenciasCobros > 0 ? `${transferenciasCobros} de clientes` : null,
    transferenciasBono > 0 ? `${transferenciasBono} del bono camioneros` : null,
    transferenciasVentas > 0 ? `${transferenciasVentas} de ventas sin cliente` : null,
    transferenciasGastos > 0 ? `${transferenciasGastos} de gastos pagados por banco` : null,
  ].filter((t): t is string => t !== null);
  const detalleTransferencias =
    partesTransferencias.length > 1
      ? `${partesTransferencias.slice(0, -1).join(", ")} y ${partesTransferencias.at(-1)}. `
      : transferenciasBono > 0
        ? "Del bono camioneros. "
        : transferenciasVentas > 0
          ? "De ventas sin cliente. "
          : transferenciasGastos > 0
            ? "De gastos pagados por banco. "
            : "";

  // El bono camioneros (BC) no tiene "estimado": se cobra en el momento. Va aparte.
  // Estimado = cobrado + falta cobrar: lo que se espera cobrar si los que están en término
  // pagan en término (src/lib/estimado.ts, la misma cuenta que Reportes y Facturación).
  const conceptos = resumen.filter((f) => f.codigo !== "BC" && !f.sinCliente);
  const bono = resumen.find((f) => f.codigo === "BC");
  // 0053: lo que se cobra sin cliente (venta de vacíos y tarimas…), también aparte.
  const ventas = resumen.filter((f) => f.sinCliente).reduce((acc, f) => acc + f.cobrado, 0);
  const montos = sumarEstimado(conceptos);
  const pct = Math.round(porcentajeCobrado(montos));

  const avisos: Aviso[] = [
    {
      clave: "validar",
      n: cajasValidar.n,
      singular: "caja para contar y validar",
      plural: "cajas para contar y validar",
      descripcion:
        cajasValidar.n === 1
          ? "Contá el efectivo y dale el OK definitivo."
          : "Contá el efectivo de cada una y dales el OK definitivo.",
      href: cajasValidar.href,
      cta: cajasValidar.n === 1 ? "Validar" : "Ver cajas",
      icono: CajaRegistradora,
      tono: "parcial" as const,
    },
    {
      clave: "transferencias",
      n: transferencias,
      singular: "transferencia sin conciliar",
      plural: "transferencias sin conciliar",
      descripcion: `${detalleTransferencias}Cotejalas con el banco y marcalas conciliadas.`,
      href: "/tesoreria?tab=conciliar",
      cta: "Conciliar",
      icono: Landmark,
      tono: "parcial" as const,
    },
    {
      clave: "cheques",
      n: chequesListos,
      singular: "cheque para depositar",
      plural: "cheques para depositar",
      descripcion: "Ya se pueden cobrar: llevalos al banco.",
      href: "/cheques",
      cta: "Ver cheques",
      icono: Banknote,
      tono: "parcial" as const,
    },
    {
      clave: "gastos",
      n: gastosVencidos,
      singular: "gasto vencido sin pagar",
      plural: "gastos vencidos sin pagar",
      descripcion: "Pagalos desde Tesorería o desde la caja de un día.",
      href: "/gastos",
      cta: "Ver gastos",
      icono: Receipt,
      tono: "pendiente" as const,
    },
  ].filter((a) => a.n > 0);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="min-w-0 space-y-6">
        <Card data-tour={conceptos.length === 0 ? "inicio-estimado-vacio" : "inicio-estimado"}>
          <CardHeader>
            <CardTitle className="text-lg">Estimado y cobrado de {labelPeriodo(periodo)}</CardTitle>
            <CardDescription>
              Lo que se tendría que cobrar en el mes si pagan en término y lo que ya entró.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {conceptos.length === 0 ? (
              <p className="rounded-lg bg-muted/50 px-4 py-6 text-center text-sm text-muted-foreground">
                Administración todavía no generó {labelPeriodo(periodo)}. Cuando lo genere, vas a ver
                acá cuánto se tendría que cobrar.
              </p>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <p className="text-sm text-muted-foreground">Se tendría que cobrar</p>
                    <Money monto={montos.estimado} className="font-display text-3xl font-extrabold" />
                    <p className="text-sm text-muted-foreground">pagando en término</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Se cobró</p>
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <Money monto={montos.cobrado} className="font-display text-3xl font-extrabold text-pagado" />
                      <span className="text-lg font-semibold text-muted-foreground tabular">{pct} %</span>
                    </p>
                  </div>
                </div>
                <BarraEstimado
                  montos={montos}
                  etiqueta={`Cobrado ${formatARS(montos.cobrado)} de ${formatARS(montos.estimado)} estimados pagando en término; falta cobrar ${formatARS(montos.falta)}`}
                />
                {montos.enTermino > 0.5 || montos.otorgados > 0.5 ? (
                  <div className="space-y-1 text-sm text-muted-foreground">
                    {montos.enTermino > 0.5 ? (
                      <p>
                        Si pagan fuera de término: hasta{" "}
                        <Money monto={montos.fueraDeTermino} className="font-semibold text-foreground" />. Son{" "}
                        <Money monto={montos.enTermino} className="font-semibold text-foreground" /> más: el
                        beneficio de quienes todavía no pagaron, pero están a tiempo. Si pagan después del
                        vencimiento, lo pierden.
                      </p>
                    ) : null}
                    {montos.otorgados > 0.5 ? (
                      <p>
                        Beneficios ya otorgados a quienes pagaron en término:{" "}
                        <Money monto={montos.otorgados} className="font-semibold text-foreground" />.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {/* Cada concepto contra su estimado, igual que en Reportes: cobrado + faltan = estimado. */}
                <div className="divide-y border-t">
                  {conceptos.map((fila) => (
                    <BarraConcepto key={fila.codigo} fila={fila} />
                  ))}
                </div>
              </>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
              <div className="flex items-center gap-3">
                <span className="flex size-11 items-center justify-center rounded-xl bg-accent text-primary">
                  <Truck className="size-5" strokeWidth={2} />
                </span>
                <div>
                  <p className="text-sm text-muted-foreground">Bono camioneros del mes</p>
                  <Money monto={Number(bono?.cobrado ?? 0)} className="font-display text-2xl font-bold" />
                </div>
              </div>
              {ventas > 0 ? (
                <div className="flex items-center gap-3">
                  <span className="flex size-11 items-center justify-center rounded-xl bg-accent text-primary">
                    <PackageOpen className="size-5" strokeWidth={2} />
                  </span>
                  <div>
                    <p className="text-sm text-muted-foreground">Ventas sin cliente del mes</p>
                    <Money monto={ventas} className="font-display text-2xl font-bold" />
                  </div>
                </div>
              ) : null}
            </div>
          </CardContent>
        </Card>
        <DeudaVencida deuda={deudaAnterior} periodo={periodo} />
      </div>

      <div className="space-y-6 max-lg:order-first">
        {avisos.map((aviso) => (
          <TarjetaAviso key={aviso.clave} aviso={aviso} />
        ))}
        {avisos.length === 0 ? (
          <Card data-tour="inicio-nada-pendiente">
            <CardContent className="text-sm text-muted-foreground">
              Nada espera tu control por ahora: no hay cajas para validar, transferencias sin
              conciliar ni cheques para depositar.
            </CardContent>
          </Card>
        ) : null}
        <Card data-tour="inicio-ultimos-14">
          <CardHeader>
            <CardTitle className="text-base">Últimos 14 días</CardTitle>
            <CardDescription>Lo que entró por día (cobros, bono camioneros y ventas sin cliente)</CardDescription>
          </CardHeader>
          <CardContent>
            <ChartCobranzaDiaria data={serie} mini />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
