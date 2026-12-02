"use client";

import { useState } from "react";
import { CalendarArrowUp, CalendarCheck } from "lucide-react";
import { formatARS, formatFecha, sumarMeses } from "@/lib/format";
import { nombreMes } from "@/lib/mes-anterior";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { DescripcionCargo } from "@/components/cobranza/descripcion-cargo";

/** El cargo de un concepto de la carpeta que ya se generó en ese mes. */
export type CargoDelMes = {
  descripcion: string;
  monto: number;
  pagado: number;
  /** Lo que todavía debe de ese cargo. */
  debe: number;
  /** Con semanas que no vino descontadas (0058): un cambio de la carpeta no lo toca. */
  fijo: boolean;
};

/**
 * El mes ya generado por el que pregunta un cambio de la carpeta: el mes en curso o, los primeros
 * días (cuando el mes nuevo todavía no se generó), el que acaba de pasar, que es el último que se
 * le cobró (0069). Ahí es cuando aparecen los errores.
 */
export type MesGenerado = {
  /** "2026-11-01" */
  periodo: string;
  /** Si ya pasó, cuándo vence lo que se le cargue de ese mes (con el mes en curso); si no, null. */
  venceNuevo: string | null;
};

/** Qué cambia en ese mes (ya generado) si el cambio de la carpeta rige desde entonces. */
export type ImpactoDelMes = MesGenerado & {
  /** Lo que ya se le generó ese mes de ese concepto (null = no se le generó: no lo tenía). */
  cargo: CargoDelMes | null;
  /** Lo que le tocaría ese mes con la carpeta nueva y el precio de ese mes (0 = nada). */
  montoNuevo: number;
};

/**
 * Pedido del 29/10/2026 («si cambio un concepto, que me impacte en el mes vigente»): si el mes ya
 * está generado y el cambio cambia lo que le toca, se pregunta desde cuándo rige. Sin mes
 * generado, o si ese mes queda igual, no hay nada que preguntar (null).
 */
export function impactoDelMes(
  mes: MesGenerado | null,
  cargo: CargoDelMes | null,
  montoNuevo: number
): ImpactoDelMes | null {
  if (!mes || cargo?.fijo) return null;
  if (Math.abs((cargo?.monto ?? 0) - montoNuevo) < 0.005) return null;
  return { ...mes, cargo, montoNuevo };
}

/** Lo que pasa con ese mes si rige desde entonces (lo hace la base al aplicarse el cambio, 0057 y 0069). */
function textoDesdeEsteMes(i: ImpactoDelMes): string {
  const mes = nombreMes(i.periodo);
  const pagado = i.cargo?.pagado ?? 0;
  if (i.cargo && i.montoNuevo > 0) {
    const sobra = Math.round((pagado - i.montoNuevo) * 100) / 100;
    return `Corrige el de ${mes}: ${formatARS(i.cargo.monto)} → ${formatARS(i.montoNuevo)}.${
      sobra > 0.009
        ? ` De lo que ya pagó (${formatARS(pagado)}), ${formatARS(sobra)} le quedan a favor.`
        : pagado > 0.009
          ? ` Lo que ya pagó (${formatARS(pagado)}) pasa al corregido.`
          : ""
    }`;
  }
  if (i.cargo) {
    return `Anula el de ${mes} (${formatARS(i.cargo.monto)}): no lo paga.${
      pagado > 0.009 ? ` Lo que ya pagó (${formatARS(pagado)}) le queda a favor.` : ""
    }`;
  }
  return `Se le carga ${mes}: ${formatARS(i.montoNuevo)}.${
    i.venceNuevo ? ` Vence el ${formatFecha(i.venceNuevo)}, con ${nombreMes(sumarMeses(i.periodo, 1))}.` : ""
  }`;
}

/** Lo que pasa con ese mes si rige desde el siguiente: nada. Si lo debe, lo sigue debiendo. */
function textoDesdeElQueViene(i: ImpactoDelMes): string {
  const mes = nombreMes(i.periodo);
  const Mes = mes.charAt(0).toUpperCase() + mes.slice(1);
  if (!i.cargo) return `${Mes} no se le cobra.`;
  if (i.cargo.debe > 0.009) return `${Mes} queda como se generó: sigue debiendo ${formatARS(i.cargo.debe)}.`;
  return `${Mes} queda como se generó (${formatARS(i.cargo.monto)}).`;
}

/** Para el aviso de que salió bien: "Octubre: corregido a $ 34.000". */
export function textoMesCorregido(i: ImpactoDelMes): string {
  const mes = nombreMes(i.periodo);
  const Mes = mes.charAt(0).toUpperCase() + mes.slice(1);
  if (i.cargo && i.montoNuevo > 0) return `${Mes}: corregido a ${formatARS(i.montoNuevo)}.`;
  if (i.cargo) return `${Mes}: anulado, no lo paga.`;
  return `${Mes}: se le cargó ${formatARS(i.montoNuevo)}.`;
}

/**
 * «¿Desde cuándo rige?»: dos opciones del mismo peso (un arreglo de un error rige desde el mes ya
 * generado; un cambio de verdad, como dejar la cochera el 29, desde el que sigue). Cada una dice
 * qué pasa con el mes ya generado. Con `impacto` null, cerrado.
 */
export function DialogoRigeDesde({
  impacto,
  concepto,
  directo,
  pendiente,
  onElegir,
  onCancelar,
}: {
  impacto: ImpactoDelMes | null;
  /** "Alquiler Cocheras" */
  concepto: string;
  /** El Líder aplica en el acto; los demás mandan a aprobación. */
  directo: boolean;
  pendiente: boolean;
  /** El primer mes en que rige ("2026-10-01" o "2026-11-01"). */
  onElegir: (desde: string) => void;
  onCancelar: () => void;
}) {
  const [elegido, setElegido] = useState<string | null>(null);
  if (!impacto) return null;
  const mes = nombreMes(impacto.periodo);
  const Mes = mes.charAt(0).toUpperCase() + mes.slice(1);
  const queViene = sumarMeses(impacto.periodo, 1);
  const opciones = [
    { desde: impacto.periodo, titulo: `Desde ${mes}`, detalle: textoDesdeEsteMes(impacto), icono: CalendarCheck },
    {
      desde: queViene,
      titulo: `Desde ${nombreMes(queViene)}`,
      detalle: textoDesdeElQueViene(impacto),
      icono: CalendarArrowUp,
    },
  ];

  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !pendiente) onCancelar();
      }}
    >
      <DialogContent className="max-h-[92dvh] gap-5 overflow-y-auto p-6 sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-xl">¿Desde cuándo rige el cambio?</DialogTitle>
          <DialogDescription className="text-base">
            {Mes} ya está generado
            {impacto.cargo ? (
              <>
                : se le generó{" "}
                <span className="font-semibold text-foreground">
                  <DescripcionCargo texto={impacto.cargo.descripcion} />
                </span>{" "}
                por <span className="font-semibold text-foreground tabular">{formatARS(impacto.cargo.monto)}</span>.
              </>
            ) : (
              <> y no tenía {concepto}.</>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3" role="group" aria-label="Desde cuándo rige">
          {opciones.map((o) => {
            const Icono = o.icono;
            return (
              <Button
                key={o.desde}
                type="button"
                variant="outline"
                disabled={pendiente}
                onClick={() => {
                  setElegido(o.desde);
                  onElegir(o.desde);
                }}
                className="h-auto min-h-16 w-full items-start justify-start gap-3 px-4 py-3 text-left whitespace-normal"
              >
                {pendiente && elegido === o.desde ? (
                  <Spinner className="mt-0.5 size-5 shrink-0" />
                ) : (
                  <Icono className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={2} />
                )}
                <span className="min-w-0">
                  <span className="block text-base font-semibold">{o.titulo}</span>
                  <span className="block text-sm font-normal text-muted-foreground">{o.detalle}</span>
                </span>
              </Button>
            );
          })}
        </div>

        {!directo ? (
          <p className="text-sm text-muted-foreground">
            Se aplica cuando lo apruebe el Líder de Procesos: si elegís {mes}, ahí se corrige.
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="ghost" className="h-12 px-5 text-base" onClick={onCancelar} disabled={pendiente}>
            Cancelar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
