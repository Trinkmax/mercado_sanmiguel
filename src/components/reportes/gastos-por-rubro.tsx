import { ChevronDown } from "lucide-react";
import { formatFecha, hoyISO } from "@/lib/format";
import {
  LABEL_TIPO_GASTO,
  type GastosDeRubro,
  type MontosGasto,
  type ResumenGastos,
  type TipoGasto,
} from "@/lib/gastos-rubro";
import { cn } from "@/lib/utils";
import { Codigo } from "@/components/shared/codigo";
import { Money } from "@/components/shared/money";

/** Un gasto suelto del mes: lo que aparece al tocar su rubro. */
export type GastoSuelto = {
  id: string;
  etiqueta: string;
  tipo: TipoGasto;
  monto: number;
  pagado: boolean;
  /** El día que se pagó o, si falta pagar, el día que vence. */
  fecha: string | null;
};

// El encabezado, los rubros, sus gastos y los totales usan la misma grilla: los montos quedan
// en la misma columna, y los gastos de un rubro se leen como la suma que da su total.
// Celular: el nombre, abajo el monto y abajo el detalle, todo contra la izquierda. Desde
// tablet: Pagado y Pendiente en columnas.
const GRILLA =
  "grid grid-cols-[minmax(3.5rem,auto)_minmax(0,1fr)_1.25rem] items-start gap-x-3 px-2 sm:grid-cols-[5rem_minmax(0,1fr)_1.25rem] md:gap-x-4";
const CENTRO = "min-w-0 space-y-0.5 md:grid md:grid-cols-[minmax(0,1fr)_19rem] md:items-baseline md:gap-x-4";
const MONTOS = "flex flex-wrap gap-x-3 md:grid md:grid-cols-[9.25rem_minmax(0,1fr)] md:gap-x-4";

/** Pagado y pendiente. En el celular un cero no dice nada: se muestra solo lo que hay. */
function Montos({ pagado, pendiente, className }: MontosGasto & { className?: string }) {
  // Desde tablet van contra la derecha con flex: un monto muy largo crece hacia la izquierda.
  const celda = "whitespace-nowrap md:flex md:justify-end";
  return (
    <dl className={cn(MONTOS, "md:row-span-2", className)}>
      <div className={cn(celda, pagado === 0 && pendiente > 0 && "max-md:hidden")}>
        <dt className="sr-only">Pagado</dt>
        <dd>
          <Money monto={pagado} className={cn(pagado === 0 && "font-normal text-muted-foreground")} />
        </dd>
      </div>
      <div className={cn(celda, pendiente === 0 && "max-md:hidden")}>
        <dt className="sr-only">Pendiente</dt>
        <dd className={pendiente > 0 ? "text-pendiente" : "font-normal text-muted-foreground"}>
          <Money monto={pendiente} />
          <span aria-hidden className="text-sm font-medium md:hidden">
            {" "}
            pendiente
          </span>
        </dd>
      </div>
    </dl>
  );
}

/** «Variable», o cuánto de cada uno si el rubro tuvo gastos fijos y variables. */
function TiposDelRubro({ rubro }: { rubro: GastosDeRubro }) {
  if (rubro.tipos.length === 1) return <>{LABEL_TIPO_GASTO[rubro.tipos[0]]}</>;
  return (
    <>
      <span className="whitespace-nowrap">
        {LABEL_TIPO_GASTO.fijo} <Money monto={rubro.fijo} />
      </span>
      {" · "}
      <span className="whitespace-nowrap">
        {LABEL_TIPO_GASTO.variable} <Money monto={rubro.variable} />
      </span>
    </>
  );
}

/** «vence el 10/12», «venció el 10/12» o «sin vencimiento», para un gasto sin pagar. */
function textoVencimiento(fecha: string | null): string {
  if (!fecha) return "sin vencimiento";
  return `${fecha < hoyISO() ? "venció" : "vence"} el ${formatFecha(fecha).slice(0, 5)}`;
}

/** Un rubro con su total del mes. Al tocarlo se abren los gastos que lo forman. */
function FilaRubro({ rubro, gastos }: { rubro: GastosDeRubro; gastos: GastoSuelto[] }) {
  const deLosDos = rubro.tipos.length > 1;
  const centro = (
    <div className={CENTRO}>
      <p className="min-w-0 text-sm font-medium break-words">{rubro.nombre}</p>
      <Montos pagado={rubro.pagado} pendiente={rubro.pendiente} className="text-base font-semibold" />
      <p className="text-sm text-muted-foreground">
        {gastos.length > 0 ? `${gastos.length} ${gastos.length === 1 ? "gasto" : "gastos"} · ` : null}
        <TiposDelRubro rubro={rubro} />
      </p>
    </div>
  );

  // Sin el detalle (no se pudo leer), el rubro y su total se ven igual.
  if (gastos.length === 0) {
    return (
      <li className={cn(GRILLA, "py-3")}>
        <Codigo codigo={rubro.codigo} className="mt-0.5" />
        {centro}
      </li>
    );
  }

  return (
    <li>
      <details className="group open:bg-muted/50">
        <summary
          className={cn(
            GRILLA,
            "cursor-pointer list-none py-3 transition-colors hover:bg-muted/50 [&::-webkit-details-marker]:hidden"
          )}
        >
          <Codigo codigo={rubro.codigo} className="mt-0.5" />
          {centro}
          <ChevronDown
            className="mt-0.5 size-5 text-muted-foreground transition-transform group-open:rotate-180"
            strokeWidth={2}
            aria-hidden
          />
        </summary>
        <ul className="pb-2">
          {gastos.map((g) => (
            <li key={g.id} className={cn(GRILLA, "py-2 text-sm")}>
              {/* El día que se pagó; si falta pagar, queda vacío y al lado dice cuándo vence. */}
              <span className="text-muted-foreground tabular">
                {g.pagado && g.fecha ? formatFecha(g.fecha).slice(0, 5) : null}
              </span>
              <div className={CENTRO}>
                <p className="min-w-0 break-words">
                  {g.etiqueta}
                  <span className="text-muted-foreground">
                    {deLosDos ? ` · ${LABEL_TIPO_GASTO[g.tipo]}` : null}
                    {g.pagado ? null : ` · ${textoVencimiento(g.fecha)}`}
                  </span>
                </p>
                <MontoSuelto gasto={g} />
              </div>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

/** El monto de un gasto, en la columna que le toca: Pagado o Pendiente. */
function MontoSuelto({ gasto }: { gasto: GastoSuelto }) {
  return (
    <div className={cn(MONTOS, "whitespace-nowrap md:text-right")}>
      {gasto.pagado ? (
        <Money monto={gasto.monto} />
      ) : (
        <span className="text-pendiente md:col-start-2">
          <Money monto={gasto.monto} />
          <span className="font-medium md:sr-only"> pendiente</span>
        </span>
      )}
    </div>
  );
}

function FilaTotal({ etiqueta, montos, fuerte = false }: { etiqueta: string; montos: MontosGasto; fuerte?: boolean }) {
  return (
    <div className={cn(GRILLA, "py-2.5", fuerte ? "border-t text-base font-bold" : "text-sm font-medium")}>
      <div className={cn(CENTRO, "col-span-3 flex flex-wrap items-baseline gap-x-3 md:col-span-2")}>
        <p>{etiqueta}</p>
        <Montos {...montos} className="max-md:ml-auto max-md:flex-col max-md:items-end" />
      </div>
    </div>
  );
}

/**
 * Los gastos del mes: un renglón por rubro, con todo lo que se gastó aunque una parte se haya
 * cargado como fija y otra como variable. Cada rubro se toca y muestra sus gastos: si un número
 * no coincide con lo que alguien tiene anotado, la respuesta está ahí y no en otra planilla.
 * Con `<details>`: anda sin JavaScript y el «buscar en la página» lo abre solo.
 */
export function GastosPorRubro({ resumen, gastos }: { resumen: ResumenGastos; gastos: Map<string, GastoSuelto[]> }) {
  return (
    <div>
      {gastos.size > 0 ? (
        <p className="mb-3 px-2 text-sm text-muted-foreground">Tocá un rubro para ver los gastos que lo forman.</p>
      ) : null}
      <div aria-hidden className={cn(GRILLA, "border-b pb-2 text-sm font-medium max-md:hidden")}>
        <div className={cn(CENTRO, "col-span-2")}>
          <span>Rubro</span>
          <span className={cn(MONTOS, "text-right")}>
            <span>Pagado</span>
            <span>Pendiente</span>
          </span>
        </div>
      </div>
      <ul className="divide-y">
        {resumen.rubros.map((r) => (
          <FilaRubro key={r.codigo} rubro={r} gastos={gastos.get(r.codigo) ?? []} />
        ))}
      </ul>
      <div className="mt-3 rounded-lg bg-muted/50 md:mt-0 md:rounded-none md:border-t">
        <FilaTotal etiqueta="Subtotal fijos" montos={resumen.fijos} />
        <FilaTotal etiqueta="Subtotal variables" montos={resumen.variables} />
        <FilaTotal etiqueta="Total del mes" montos={resumen.total} fuerte />
      </div>
    </div>
  );
}
