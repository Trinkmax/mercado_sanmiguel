"use client";

import { useEffect, useRef } from "react";
import Link, { useLinkStatus } from "next/link";
import { Check } from "lucide-react";
import { labelMes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";

export type MesLibres = {
  /** "2026-11-01" */
  periodo: string;
  /** Cuántos clientes lo tienen pago (con libre deuda). Null: no se pudo contar. */
  listos: number | null;
  sinImprimir: number;
};

/** El mes más nuevo es la pantalla sin nada en la dirección. */
function hrefMes(periodo: string, meses: { periodo: string }[]): string {
  return periodo === meses[0]?.periodo ? "/libres-deuda" : `/libres-deuda?mes=${periodo}`;
}

/** Mientras carga el mes que se tocó, la cuenta deja su lugar a la ruedita. */
function Cuenta({ mes }: { mes: MesLibres }) {
  const { pending } = useLinkStatus();
  if (pending) return <Spinner className="size-4" />;
  if (mes.listos === null) return null;
  if (mes.listos === 0) return <>Nadie todavía</>;
  if (mes.sinImprimir === 0)
    return (
      <>
        <Check className="size-3.5 shrink-0 text-pagado" strokeWidth={2.6} aria-hidden />
        Todo impreso
      </>
    );
  return (
    <>
      <span className="tabular font-semibold text-foreground">{mes.sinImprimir}</span> sin imprimir
    </>
  );
}

/**
 * Los meses como las solapas de una carpeta (pedido del 13/12/2026: «que nos permita descargar los
 * libre deuda de meses anteriores»): el más nuevo primero, y en cada una cuántos faltan imprimir.
 * La elegida queda pegada a la hoja de abajo. En el celular se deslizan de costado.
 */
export function SolapasMeses({ meses, activo }: { meses: MesLibres[]; activo: string }) {
  const fila = useRef<HTMLUListElement>(null);
  // En el celular, con varios meses, la elegida puede haber quedado fuera de la vista.
  useEffect(() => {
    const ul = fila.current;
    const li = ul?.querySelector<HTMLElement>("[aria-current]")?.parentElement;
    if (!ul || !li) return;
    const a = li.getBoundingClientRect();
    const b = ul.getBoundingClientRect();
    if (a.left < b.left || a.right > b.right) ul.scrollLeft += a.left - b.left - 16;
  }, [activo]);

  return (
    <nav aria-label="Elegí el mes" data-tour="libres-meses" className="relative z-[1] -mb-px">
      <ul ref={fila} className="-mx-4 flex items-end gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
        {meses.map((m) => {
          const elegida = m.periodo === activo;
          return (
            <li key={m.periodo} className="shrink-0">
              <Link
                href={hrefMes(m.periodo, meses)}
                scroll={false}
                aria-current={elegida ? "page" : undefined}
                className={cn(
                  "flex min-w-32 flex-col rounded-t-xl border px-4 pt-2 outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
                  elegida
                    ? "border-b-card bg-card pb-3"
                    : "bg-muted pb-2 text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <span className={cn("font-display text-lg leading-tight font-bold", elegida && "text-primary")}>
                  {labelMes(m.periodo)}
                </span>
                <span className="flex min-h-5 items-center gap-1 text-sm whitespace-nowrap text-muted-foreground">
                  <Cuenta mes={m} />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
