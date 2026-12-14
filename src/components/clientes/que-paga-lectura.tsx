import { Footprints, Tags } from "lucide-react";
import { CUOTAS_TODOS_LOS_DIAS, formatFraccion, formatPorcentaje, montoConcepto } from "@/lib/format";
import type { CategoriaCliente } from "@/lib/segmentos";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Codigo } from "@/components/shared/codigo";
import { Money } from "@/components/shared/money";
import { EmptyState } from "@/components/shared/empty-state";
import {
  conceptoSigueConCategoria,
  grupoDeConcepto,
  GRUPOS_CONCEPTO,
  totalMensual,
} from "@/components/clientes/constantes";

type Item = {
  id: string;
  codigo: string;
  nombre: string;
  cantidad: number;
  porcentaje: number;
  precio: number;
  descuentoPp: number;
  segmento: string | null;
  activo: boolean;
};

function comoPaga(cuotas: number): string {
  if (cuotas <= 1) return "Paga todo el mes junto.";
  if (cuotas === CUOTAS_TODOS_LOS_DIAS) return "Paga todos los días.";
  return `Paga el mes en ${cuotas} veces.`;
}

/** "1½ × $ 330.000 al 120 %": de dónde sale el monto. Con uno solo al 100 %, no hace falta. */
function Cuenta({ item: i }: { item: Item }) {
  if (i.cantidad === 1 && i.porcentaje === 100) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {i.cantidad !== 1 ? `${formatFraccion(i.cantidad)} × ` : null}
      <Money monto={i.precio} />
      {i.porcentaje !== 100 ? ` al ${formatPorcentaje(i.porcentaje)}` : null}
    </p>
  );
}

/**
 * «Qué paga» para quien solo mira (Tesorería, 13/12/2026): lo que se le factura por mes y en
 * cuántas veces lo paga, sin controles. Quien gestiona al cliente usa ConceptosCliente.
 */
export function QuePagaLectura({
  items,
  categoria,
  cuotasMes,
}: {
  items: Item[];
  categoria: CategoriaCliente;
  cuotasMes: number;
}) {
  const ambulante = categoria === "ambulante";
  // En el mismo orden que lo ve quien lo gestiona: expensas, espacios, quinta y lo demás.
  const orden = (i: Item) => GRUPOS_CONCEPTO.findIndex((g) => g.valor === grupoDeConcepto(i));
  const seFacturan = items
    .filter((i) => i.activo && conceptoSigueConCategoria(i.segmento, categoria))
    .sort((a, b) => orden(a) - orden(b) || a.codigo.localeCompare(b.codigo));
  const { total, conBeneficio } = totalMensual(seFacturan);

  return (
    <div className="space-y-6">
      {ambulante ? (
        <Card className="text-base">
          <CardContent className="flex items-center gap-4 py-2">
            <Footprints className="size-8 shrink-0 text-muted-foreground" strokeWidth={1.7} />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-lg font-semibold">Se le cobra por día, cuando viene</p>
              <p className="text-muted-foreground">No hay un precio fijo: cuánto paga se pone en cada cobro.</p>
            </div>
          </CardContent>
        </Card>
      ) : null}
      {ambulante && seFacturan.length === 0 ? null : (
        <Card className="text-base" data-tour="clientes-conceptos">
          <CardHeader>
            <CardTitle className="text-lg">{ambulante ? "Además, por mes" : "Qué paga cada mes"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {seFacturan.length === 0 ? (
              <EmptyState icono={Tags} titulo="No paga nada por mes" />
            ) : (
              <>
                <ul className="divide-y rounded-lg border">
                  {seFacturan.map((i) => (
                    <li key={i.id} className="flex items-start gap-3 px-3 py-3">
                      <Codigo codigo={i.codigo} className="mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <p className="font-medium break-words">{i.nombre}</p>
                        <Cuenta item={i} />
                      </div>
                      <Money monto={montoConcepto(i.cantidad, i.precio, i.porcentaje)} className="shrink-0 font-semibold" />
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-lg bg-muted/50 px-4 py-3">
                  <span className="text-sm text-muted-foreground">Por mes, más la energía si tiene medidor</span>
                  <span className="text-right">
                    <Money monto={total} className="text-xl font-bold" />
                    {conBeneficio < total ? (
                      <span className="block text-sm text-muted-foreground">
                        con beneficio en término{" "}
                        <Money monto={conBeneficio} className="font-semibold text-pagado" />
                      </span>
                    ) : null}
                  </span>
                </div>
                {ambulante || categoria === "empleado" ? null : (
                  <p className="text-sm text-muted-foreground">{comoPaga(cuotasMes)}</p>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
