"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BadgePercent, Undo2 } from "lucide-react";
import { decidirPerdidaBeneficio, type PerdidaDecidida } from "@/lib/actions/clientes";
import type { DecisionBeneficio } from "@/lib/beneficio";
import { formatARS, formatFecha } from "@/lib/format";
import { nombreMes } from "@/lib/mes-anterior";
import { cn } from "@/lib/utils";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { AlertaError } from "@/components/cobranza/alerta-error";
import { AntesDespues, Renglon } from "@/components/clientes/deuda-pasada";
import { PIE, PIE_NO, PIE_SI, textoLiberado } from "@/components/clientes/corregir-mes-pasado";
import { llamarAccion } from "@/lib/llamar-accion";

/** La cuenta que hizo la base sin guardar nada: cómo quedaría si se confirma. */
type Vista =
  | { estado: "calculando" }
  | { estado: "lista"; cuenta: PerdidaDecidida }
  | { estado: "error"; error: string };

function capitalizar(t: string): string {
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Qué dice el botón y el diálogo en cada situación. */
function textosDe(d: DecisionBeneficio) {
  const mes = nombreMes(d.periodo);
  const Mes = capitalizar(mes);
  const fecha = formatFecha(d.vencimiento);
  if (d.situacion === "perdido")
    return {
      boton: "Sacar la pérdida del beneficio",
      titulo: "¿Sacarle la pérdida del beneficio?",
      detalle: d.pago
        ? `${Mes} vencía el ${fecha} y lo terminó de pagar después. Si la sacás, le queda al precio con beneficio.`
        : `${Mes} venció el ${fecha}. Si la sacás, paga con el beneficio aunque pague tarde.`,
      si: "Sí, sacarla",
      listo: `Listo: ${mes} queda sin la pérdida del beneficio.`,
    };
  if (d.situacion === "a_tiempo")
    return {
      boton: "Que no pierda el beneficio",
      titulo: `¿Que no pierda el beneficio de ${mes}?`,
      detalle: `${Mes} vence el ${fecha}. Si se pasa del día, la pérdida se aplica sola. Con esto no se le aplica: paga con el beneficio aunque pague tarde.`,
      si: "Sí, que no lo pierda",
      listo: `Listo: no pierde el beneficio de ${mes} aunque pague tarde.`,
    };
  if (d.vencio)
    return {
      boton: "Aplicar la pérdida",
      titulo: "¿Aplicarle la pérdida del beneficio?",
      detalle: `${Mes} venció el ${fecha}. Si la aplicás, vuelve a costar el importe completo.`,
      si: "Sí, aplicarla",
      listo: `Listo: se le aplicó la pérdida del beneficio de ${mes}.`,
    };
  return {
    boton: "Que lo pierda si se pasa del día",
    titulo: "¿Que lo pierda si se pasa del día?",
    detalle: `${Mes} vence el ${fecha}. Hasta ese día lo paga con el beneficio; después, la pérdida se aplica sola.`,
    si: "Sí, como siempre",
    listo: `Listo: si se pasa del ${fecha}, ${mes} pierde el beneficio.`,
  };
}

/**
 * El botón de la pérdida del beneficio (audio de Franco del 03/12/2026: "un botón donde yo pueda
 * aplicar la pérdida o no del beneficio; si se me pasa el día, se aplica automáticamente, pero si
 * quiero lo pueda sacar"). Solo el Líder. Antes de confirmar se ve cómo queda su cuenta: la hace la
 * base y la deshace. Si el mes todavía no venció, hoy no cambia nada y se dice qué pasa después.
 */
export function PerdidaBeneficio({
  clienteId,
  decision,
  texto,
  className,
}: {
  clienteId: string;
  decision: DecisionBeneficio;
  /** Lo que dice el botón, si hay que nombrar el mes («Sacar la pérdida de octubre»). */
  texto?: string;
  className?: string;
}) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [vista, setVista] = useState<Vista>({ estado: "calculando" });
  const [error, setError] = useState<string | null>(null);
  const [pendiente, startTransition] = useTransition();
  const [, calcular] = useTransition();
  const ultimo = useRef(0);

  const t = textosDe(decision);
  const { cargoId, vencio } = decision;
  const Mes = capitalizar(nombreMes(decision.periodo));
  const aplicar = decision.situacion === "mantiene";
  const cuenta = vista.estado === "lista" ? vista.cuenta : null;
  // Lo había terminado de pagar antes del vencimiento: aplicarle la pérdida no le saca nada.
  const nadaQueAplicar = aplicar && cuenta !== null && !cuenta.repetido && cuenta.pagaAntes === cuenta.pagaDespues;
  const puedeConfirmar = !vencio || (cuenta !== null && !nadaQueAplicar);
  const Icono = aplicar ? Undo2 : BadgePercent;

  function pedirCuenta() {
    ultimo.current += 1;
    const este = ultimo.current;
    setVista({ estado: "calculando" });
    calcular(async () => {
      const res = await llamarAccion(() => decidirPerdidaBeneficio({ cargoId, clienteId, aplicar, simular: true }));
      if (este !== ultimo.current) return;
      setVista(res.ok ? { estado: "lista", cuenta: res.data } : { estado: "error", error: res.error });
    });
  }

  function abrir(v: boolean) {
    if (pendiente) return;
    setAbierto(v);
    setError(null);
    if (v && vencio) pedirCuenta();
    else ultimo.current += 1;
  }

  function confirmar() {
    if (!puedeConfirmar) return;
    setError(null);
    startTransition(async () => {
      const res = await llamarAccion(() => decidirPerdidaBeneficio({ cargoId, clienteId, aplicar }));
      if (!res.ok) {
        // Tocar de nuevo no repite nada: la base lo reconoce.
        setError(res.error);
        return;
      }
      if (res.data.repetido) toast.info("Ya estaba así: no se cambió nada.");
      else
        toast.success(t.listo, {
          description: vencio ? (textoLiberado(res.data) ?? `Debe hoy ${formatARS(res.data.debeDespues)}.`) : undefined,
        });
      setAbierto(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={abierto} onOpenChange={abrir}>
      <DialogTrigger asChild>
        <Button
          variant={decision.situacion === "perdido" ? "outline" : "ghost"}
          className={cn(
            "h-auto min-h-11 px-3 py-2 text-left text-sm whitespace-normal",
            decision.situacion === "perdido"
              ? "bg-card font-semibold text-foreground"
              : "text-muted-foreground hover:text-foreground",
            className
          )}
          data-tour="clientes-perdida-beneficio"
        >
          <Icono className="size-4 shrink-0" strokeWidth={2} />
          {texto ?? t.boton}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto p-6 sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-xl">{t.titulo}</DialogTitle>
          <DialogDescription className="text-base">{t.detalle}</DialogDescription>
        </DialogHeader>

        {!vencio ? (
          <div className="space-y-2 rounded-lg border bg-muted/40 px-4 py-3">
            <Renglon etiqueta={`Si paga después del ${formatFecha(decision.vencimiento)}`}>
              <AntesDespues
                antes={aplicar ? decision.conBeneficio : decision.completo}
                despues={aplicar ? decision.completo : decision.conBeneficio}
                claseDespues="text-foreground"
              />
            </Renglon>
            <p className="text-sm text-muted-foreground">Hoy no cambia nada: debe lo mismo.</p>
          </div>
        ) : vista.estado === "error" ? (
          <AlertaError error={vista.error} titulo="No se pudo calcular cómo queda">
            <Button variant="outline" className="h-11 bg-card px-4 text-base text-foreground" onClick={pedirCuenta}>
              Probar de nuevo
            </Button>
          </AlertaError>
        ) : cuenta === null ? (
          <Skeleton className="h-32 w-full rounded-lg" />
        ) : cuenta.repetido ? (
          <p className="rounded-lg border bg-muted/40 px-4 py-3">Ya está así: otra persona lo cambió recién.</p>
        ) : nadaQueAplicar ? (
          <p className="rounded-lg border bg-muted/40 px-4 py-3">
            Lo terminó de pagar antes del vencimiento: no pierde nada.
          </p>
        ) : (
          <div className="space-y-2 rounded-lg border bg-muted/40 px-4 py-3" aria-live="polite">
            <p className="text-sm font-medium text-muted-foreground">Cómo queda su cuenta</p>
            <dl className="space-y-1.5 text-base">
              <Renglon etiqueta={Mes}>
                <AntesDespues antes={cuenta.pagaAntes} despues={cuenta.pagaDespues} claseDespues="text-foreground" />
              </Renglon>
              <div className="space-y-1.5 border-t pt-2">
                <Renglon etiqueta="Debe hoy">
                  <AntesDespues
                    antes={cuenta.debeAntes}
                    despues={cuenta.debeDespues}
                    claseDespues={cuenta.debeDespues > 0.009 ? "text-pendiente" : "text-pagado"}
                  />
                </Renglon>
                {cuenta.favorAntes > 0.009 || cuenta.favorDespues > 0.009 ? (
                  <Renglon etiqueta="Saldo a favor">
                    <AntesDespues
                      antes={cuenta.favorAntes}
                      despues={cuenta.favorDespues}
                      claseDespues={cuenta.favorDespues > 0.009 ? "text-pagado" : "text-muted-foreground"}
                    />
                  </Renglon>
                ) : null}
              </div>
            </dl>
            {textoLiberado(cuenta) ? <p className="text-sm">{textoLiberado(cuenta)}</p> : null}
          </div>
        )}

        {error ? <AlertaError error={error} titulo="No se pudo guardar" /> : null}

        <DialogFooter className={PIE}>
          <Button variant="outline" className={PIE_NO} onClick={() => abrir(false)} disabled={pendiente}>
            No, dejarlo
          </Button>
          <Button className={PIE_SI} onClick={confirmar} disabled={pendiente || !puedeConfirmar}>
            {pendiente ? <Spinner className="size-5" /> : null}
            {t.si}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
