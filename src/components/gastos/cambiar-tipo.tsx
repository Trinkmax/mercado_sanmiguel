"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Pencil } from "lucide-react";
import { cambiarTipoGasto } from "@/lib/actions/gastos";
import { LABEL_TIPO_GASTO, type TipoGasto } from "@/lib/gastos-rubro";
import { llamarAccion } from "@/lib/llamar-accion";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { AlertaError } from "@/components/cobranza/alerta-error";

/**
 * «Fijo» o «Variable» en la fila de un gasto: la palabra misma es el botón que la corrige,
 * también en uno ya pagado (con cheque incluido). Cambia en qué subtotal entra en el reporte
 * de su mes; no toca el monto, el pago ni la caja.
 */
export function CambiarTipo({
  gasto,
}: {
  gasto: {
    id: string;
    etiqueta: string;
    tipo: TipoGasto;
    /** "$ 600.000", o con sus dólares. */
    textoMonto: string;
    /** "noviembre de 2026": el mes en el que suma. */
    mes: string;
  };
}) {
  const [abierto, setAbierto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendiente, startTransition] = useTransition();
  const nuevo: TipoGasto = gasto.tipo === "fijo" ? "variable" : "fijo";

  function cambiar() {
    setError(null);
    startTransition(async () => {
      const res = await llamarAccion(() => cambiarTipoGasto({ id: gasto.id, tipo: nuevo }));
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setAbierto(false);
      toast.success(`${gasto.etiqueta}: ahora es ${nuevo}.`);
    });
  }

  return (
    <Dialog
      open={abierto}
      onOpenChange={(o) => {
        if (pendiente) return;
        setError(null);
        setAbierto(o);
      }}
    >
      <DialogTrigger asChild>
        {/* Con el dedo, el área para tocar es de 44 px sin estirar el renglón. */}
        <button
          type="button"
          aria-label={`${LABEL_TIPO_GASTO[gasto.tipo]}: pasar a ${nuevo} ${gasto.etiqueta}`}
          data-tour="gastos-tipo"
          className="inline-flex items-center gap-1 rounded-sm font-medium text-foreground/80 underline decoration-dotted underline-offset-4 hover:text-primary pointer-coarse:-my-3 pointer-coarse:min-h-[44px]"
        >
          {LABEL_TIPO_GASTO[gasto.tipo]}
          <Pencil className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg">
            ¿Pasar {gasto.etiqueta} a {nuevo}?
          </DialogTitle>
          <DialogDescription className="text-base">
            {gasto.textoMonto}. Ahora está como {gasto.tipo}: en el reporte de {gasto.mes} va a sumar en los{" "}
            {nuevo === "fijo" ? "fijos" : "variables"}. El monto y el pago quedan igual.
            {nuevo === "fijo"
              ? " No se va a cargar solo los meses que vienen: eso se configura en el rubro."
              : null}
          </DialogDescription>
        </DialogHeader>
        {error ? <AlertaError error={error} titulo="No se pudo cambiar el tipo" /> : null}
        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            className="h-12 px-5 text-base"
            disabled={pendiente}
            onClick={() => setAbierto(false)}
          >
            No, volver
          </Button>
          <Button className="h-12 px-5 text-base font-semibold" disabled={pendiente} onClick={cambiar}>
            {pendiente ? <Spinner className="size-5" /> : null}
            Pasar a {nuevo}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
