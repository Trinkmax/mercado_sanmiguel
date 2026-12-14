import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { formatARS, labelPeriodo } from "@/lib/format";
import type { DeudaAnterior, MesDeuda } from "@/lib/deuda-anterior";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Money } from "@/components/shared/money";

function clientes(n: number): string {
  return n === 1 ? "1 cliente" : `${n} clientes`;
}

/**
 * «Deuda vencida» (pedido de Luciano Zavorra, Líder, 10/12/2026): lo que quedó sin pagar de
 * los meses anteriores, mes por mes y aparte del mes en curso, que ya se ve arriba con lo que
 * se generó y lo que falta cobrar (src/lib/deuda-anterior.ts). En el Inicio del Líder y de
 * Tesorería.
 * - `periodo`: el mes en curso, para decir que esta deuda no entra en él.
 * - «Ver quiénes deben» lleva a Clientes → «Vencidos» (Tesorería entra a mirar desde el
 *   13/12/2026).
 * - `conReportes`: el Líder toca un mes y lo ve concepto por concepto. Tesorería no tiene Reportes.
 */
export function DeudaVencida({
  deuda,
  periodo,
  conReportes = false,
}: {
  deuda: DeudaAnterior | null;
  periodo: string;
  conReportes?: boolean;
}) {
  const hay = deuda !== null && deuda.meses.length > 0;
  const notas: React.ReactNode[] = [];
  if (deuda && deuda.bajas.monto > 0.009) {
    notas.push(
      <p key="bajas">
        Incluye <Money monto={deuda.bajas.monto} className="font-semibold text-foreground" /> de{" "}
        {deuda.bajas.clientes === 1 ? "1 cliente dado de baja" : `${deuda.bajas.clientes} clientes dados de baja`}
        : en Clientes está en «Dados de baja», no en «Vencidos».
      </p>
    );
  }
  if (deuda && deuda.enTermino.monto > 0.009) {
    notas.push(
      <p key="en-termino">
        Además, <Money monto={deuda.enTermino.monto} className="font-semibold text-foreground" /> de meses
        anteriores que todavía no venció ({clientes(deuda.enTermino.clientes)}).
      </p>
    );
  }
  if (deuda && deuda.reconocimiento.monto > 0.009) {
    notas.push(
      <p key="reconocimiento">
        Aparte, <Money monto={deuda.reconocimiento.monto} className="font-semibold text-foreground" /> de
        reconocimientos de deuda ({clientes(deuda.reconocimiento.clientes)}): van con su plan de pago y no
        cuentan como vencidos.
      </p>
    );
  }

  return (
    <Card data-tour={hay ? "inicio-deuda-vencida" : "inicio-deuda-vencida-vacia"}>
      <CardHeader>
        <CardTitle className="text-lg">Deuda vencida</CardTitle>
        <CardDescription>
          Lo que quedó sin pagar de los meses anteriores, mes por mes, aparte de{" "}
          {labelPeriodo(periodo).toLowerCase()}.
          {conReportes && hay ? " Tocá un mes para verlo concepto por concepto." : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {deuda === null ? (
          <p className="rounded-lg bg-muted/50 px-4 py-6 text-center text-sm text-muted-foreground">
            No se pudo calcular la deuda vencida. Volvé a cargar la página.
          </p>
        ) : !hay ? (
          <p className="rounded-lg bg-muted/50 px-4 py-6 text-center text-sm text-muted-foreground">
            Nadie debe nada vencido de los meses anteriores.
          </p>
        ) : (
          <>
            <div>
              <Money monto={deuda.vencido} className="font-display text-3xl font-extrabold text-pendiente" />
              <p className="text-sm text-muted-foreground">vencido, de {clientes(deuda.clientes)}</p>
            </div>
            <ul className="divide-y border-t">
              {deuda.meses.map((mes) => (
                <li key={mes.periodo ?? "deuda-pasada"}>
                  <FilaMes mes={mes} conReportes={conReportes} />
                </li>
              ))}
            </ul>
          </>
        )}
        {notas.length > 0 ? (
          <div className="space-y-1 border-t pt-4 text-sm text-muted-foreground">{notas}</div>
        ) : null}
        {/* Al pie y no en el encabezado: en el celular le quitaba el ancho a la descripción. */}
        {hay ? (
          <Button asChild variant="outline" className="min-h-11 w-full text-base sm:w-auto">
            <Link href="/clientes?estado=vencidos">Ver quiénes deben</Link>
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Un mes (o la deuda pasada): cuánto quedó vencido y de cuántos clientes. */
function FilaMes({ mes, conReportes }: { mes: MesDeuda; conReportes: boolean }) {
  const titulo = mes.periodo ? labelPeriodo(mes.periodo) : "Deuda pasada";
  const contenido = (
    <>
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">{titulo}</p>
        <p className="text-sm text-muted-foreground">
          {mes.periodo ? clientes(mes.clientes) : `De antes del sistema · ${clientes(mes.clientes)}`}
        </p>
      </div>
      <Money monto={mes.vencido} className="shrink-0 text-base font-semibold text-pendiente" />
    </>
  );
  if (conReportes && mes.periodo) {
    return (
      <Link
        href={`/reportes?periodo=${mes.periodo}`}
        title={`Ver ${labelPeriodo(mes.periodo)} concepto por concepto en Reportes`}
        aria-label={`${titulo}: ${formatARS(mes.vencido)} vencido, ${clientes(mes.clientes)}. Ver concepto por concepto en Reportes`}
        className="-mx-2 flex min-h-14 items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
      >
        {contenido}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" strokeWidth={2} />
      </Link>
    );
  }
  return (
    <div className="flex min-h-14 items-center gap-3 py-2.5">
      {contenido}
      {/* Con links, la deuda pasada (sin Reportes propio) deja el lugar de la flecha: los montos quedan alineados. */}
      {conReportes ? <span aria-hidden className="size-4 shrink-0" /> : null}
    </div>
  );
}
