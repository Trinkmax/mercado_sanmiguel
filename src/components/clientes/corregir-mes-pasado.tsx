"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Ban, CircleAlert, PencilLine, SlidersHorizontal, Undo2 } from "lucide-react";
import { corregirCargoPasado, type MesPasadoCorregido } from "@/lib/actions/clientes";
import { formatARS, formatFecha, PASO_CANTIDAD, redondear2 } from "@/lib/format";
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
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { AlertaError } from "@/components/cobranza/alerta-error";
import { DescripcionCargo } from "@/components/cobranza/descripcion-cargo";
import { CampoPorcentaje } from "@/components/clientes/campo-porcentaje";
import { AntesDespues, Renglon } from "@/components/clientes/deuda-pasada";
import { StepperCantidad } from "@/components/clientes/stepper-cantidad";
import { llamarAccion } from "@/lib/llamar-accion";

/** Un cargo de un mes que ya pasó que el Líder puede corregir (cargos_pasados, 0069). */
export type CargoPasado = {
  cargoId: string;
  /** "2026-11-01" */
  periodo: string;
  descripcion: string;
  monto: number;
  pagado: number;
  vencimiento: string;
  cantidad: number;
  porcentaje: number;
  /** El precio entero de ese concepto ese mes. */
  precio: number;
  /** Semanas de la quinta que ya se le descontaron (0058): siguen descontadas. */
  semanasNoVino: number;
};

type Accion = "anular" | "corregir" | "recuperar";

/** La cuenta que hizo la base sin guardar nada: cómo quedaría si se confirma. */
type Vista =
  | { estado: "nada" }
  | { estado: "calculando"; anterior: MesPasadoCorregido | null }
  | { estado: "lista"; cuenta: MesPasadoCorregido }
  | { estado: "error"; error: string };

function capitalizar(t: string): string {
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Qué pasa con lo que ya había pagado y no queda en el cargo corregido. */
export function textoLiberado(c: { liberado: number; aplicado: number }): string | null {
  if (c.liberado < 0.01) return null;
  const aOtras = Math.min(c.aplicado, c.liberado);
  if (aOtras < 0.01) return `De lo que ya pagó, ${formatARS(c.liberado)} le quedan a favor.`;
  if (c.liberado - aOtras < 0.01)
    return `De lo que ya pagó, ${formatARS(c.liberado)} pasan a otras cosas que debía.`;
  return `De lo que ya pagó, ${formatARS(aOtras)} pasan a otras cosas que debía y ${formatARS(redondear2(c.liberado - aOtras))} le quedan a favor.`;
}

/** El pie pegado abajo: en una pantalla baja, confirmar queda a la vista mientras se lee lo de arriba.
 * `-bottom-6` y `-mb-6` tapan el relleno del diálogo (p-6). */
export const PIE = "sticky -bottom-6 -mx-6 -mb-6 flex-row items-stretch justify-end gap-2 border-t bg-popover px-6 pt-3 pb-5";
export const PIE_NO = "h-12 shrink-0 px-4 text-base";
export const PIE_SI = "h-auto min-h-12 flex-1 px-4 py-2 text-base font-semibold whitespace-normal sm:flex-none sm:px-5";

/** Pide la cuenta a la base (sin guardar) y se queda con la última que se pidió. */
function useVistaPrevia(cargoId: string, clienteId: string) {
  const [vista, setVista] = useState<Vista>({ estado: "nada" });
  const [, empezar] = useTransition();
  const ultimo = useRef(0);
  const espera = useRef<ReturnType<typeof setTimeout> | null>(null);

  function olvidar() {
    ultimo.current += 1;
    if (espera.current) clearTimeout(espera.current);
    setVista({ estado: "nada" });
  }

  /** `demora`: mientras se toca la cantidad o se escribe el porcentaje, no se pide en cada toque. */
  function pedir(datos: { accion: Accion; cantidad?: number; porcentaje?: number }, demora = 0) {
    ultimo.current += 1;
    const este = ultimo.current;
    if (espera.current) clearTimeout(espera.current);
    setVista((v) => ({
      estado: "calculando",
      anterior: v.estado === "lista" ? v.cuenta : v.estado === "calculando" ? v.anterior : null,
    }));
    espera.current = setTimeout(() => {
      empezar(async () => {
        const res = await llamarAccion(() => corregirCargoPasado({ cargoId, clienteId, ...datos, simular: true }));
        if (este !== ultimo.current) return;
        setVista(res.ok ? { estado: "lista", cuenta: res.data } : { estado: "error", error: res.error });
      });
    }, demora);
  }

  return { vista, pedir, olvidar };
}

/** «Cómo queda su cuenta», con los números que dio la base. */
function ComoQueda({
  vista,
  mes,
  vencimiento,
  onReintentar,
}: {
  vista: Vista;
  mes: string;
  /** El que tenía el cargo: si el corregido vence después, se dice. */
  vencimiento: string;
  onReintentar: () => void;
}) {
  if (vista.estado === "nada") return null;
  if (vista.estado === "error")
    return (
      <AlertaError error={vista.error} titulo="No se pudo calcular cómo queda">
        <Button variant="outline" className="h-11 bg-card px-4 text-base text-foreground" onClick={onReintentar}>
          Probar de nuevo
        </Button>
      </AlertaError>
    );
  const cuenta = vista.estado === "lista" ? vista.cuenta : vista.anterior;
  if (!cuenta) return <Skeleton className="h-32 w-full rounded-lg" />;
  const liberado = textoLiberado(cuenta);
  // Subió algo que ya tenía pago: lo que falta vence con el mes en curso y no pierde el beneficio.
  const venceDespues = cuenta.falta > 0.009 && cuenta.vencimiento && cuenta.vencimiento > vencimiento;
  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border bg-muted/40 px-4 py-3 transition-opacity",
        vista.estado === "calculando" && "opacity-50"
      )}
      aria-live="polite"
      aria-busy={vista.estado === "calculando"}
    >
      <p className="text-sm font-medium text-muted-foreground">Cómo queda su cuenta</p>
      <dl className="space-y-1.5 text-base">
        <Renglon etiqueta={capitalizar(mes)}>
          <AntesDespues antes={cuenta.montoAnterior} despues={cuenta.montoNuevo ?? 0} claseDespues="text-foreground" />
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
      {liberado ? <p className="text-sm">{liberado} Sus recibos no cambian.</p> : null}
      {venceDespues ? (
        <p className="text-sm">
          Lo que falta ({formatARS(cuenta.falta)}) vence el {formatFecha(cuenta.vencimiento)}: no pierde el
          beneficio por este error.
        </p>
      ) : null}
    </div>
  );
}

/** El cargo tal como está, arriba de todo. `detalle`: qué pasa con él ("Ya pagó $ 170.000"). */
function ElCargo({ cargo, detalle }: { cargo: CargoPasado; detalle?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-lg border px-4 py-3">
      <p className="min-w-0 flex-1 basis-48">
        <span className="block font-medium break-words">
          <DescripcionCargo texto={cargo.descripcion} />
        </span>
        {detalle ? <span className="block text-sm text-muted-foreground tabular">{detalle}</span> : null}
      </p>
      <p className="text-lg font-semibold tabular">{formatARS(cargo.monto)}</p>
    </div>
  );
}

/**
 * «Corregir o anular» un cargo de un mes que ya pasó (audios del mercado del 02/12/2026: «me sigue
 * figurando como deuda», «que lo podamos hacer nosotros»). Solo el Líder. Se elige qué está mal
 * —no le corresponde, o paga otra cantidad o porcentaje—, se ve cómo queda su cuenta y se cuenta
 * por qué. No toca la carpeta: lo que paga de ahora en más se cambia en «Qué paga».
 */
export function CorregirMesPasado({
  clienteId,
  cargo,
  comoCargarOtra,
}: {
  clienteId: string;
  cargo: CargoPasado;
  /** Cómo se carga otra cosa en ese mes ("agregala en «Qué paga»…"); null si no hay cómo. */
  comoCargarOtra: string | null;
}) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [que, setQue] = useState<"anular" | "corregir" | null>(null);
  const [cantidad, setCantidad] = useState(cargo.cantidad);
  const [porcentaje, setPorcentaje] = useState(cargo.porcentaje);
  const [motivo, setMotivo] = useState("");
  const [toco, setToco] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendiente, startTransition] = useTransition();
  const { vista, pedir, olvidar } = useVistaPrevia(cargo.cargoId, clienteId);
  const campoMotivo = useRef<HTMLTextAreaElement>(null);

  const mes = nombreMes(cargo.periodo);
  const Mes = capitalizar(mes);
  const motivoOk = motivo.trim().length >= 3;
  const igual = cantidad === cargo.cantidad && porcentaje === cargo.porcentaje;
  const lista = vista.estado === "lista" ? vista.cuenta : null;
  const puedeConfirmar = que !== null && lista !== null && !(que === "corregir" && igual);

  function limpiar() {
    setQue(null);
    setCantidad(cargo.cantidad);
    setPorcentaje(cargo.porcentaje);
    setMotivo("");
    setToco(false);
    setError(null);
    olvidar();
  }

  function elegir(valor: "anular" | "corregir") {
    setQue(valor);
    setError(null);
    if (valor === "anular") pedir({ accion: "anular" });
    else if (igual) olvidar();
    else pedir({ accion: "corregir", cantidad, porcentaje });
  }

  function cambiar(c: number, p: number) {
    setCantidad(c);
    setPorcentaje(p);
    setError(null);
    if (c === cargo.cantidad && p === cargo.porcentaje) olvidar();
    else pedir({ accion: "corregir", cantidad: c, porcentaje: p }, 350);
  }

  function confirmar() {
    if (!puedeConfirmar || !que) return;
    setToco(true);
    if (!motivoOk) {
      campoMotivo.current?.focus();
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await llamarAccion(() =>
        corregirCargoPasado({
          cargoId: cargo.cargoId,
          clienteId,
          accion: que,
          motivo,
          ...(que === "corregir" ? { cantidad, porcentaje } : {}),
        })
      );
      if (!res.ok) {
        // Lo elegido queda en el diálogo. Tocar de nuevo no repite nada (la base lo reconoce).
        setError(res.error);
        return;
      }
      const r = res.data;
      if (r.repetido) {
        toast.info(`${Mes} ya estaba corregido.`);
      } else {
        toast.success(
          r.montoNuevo === null
            ? `${Mes} corregido: ya no se le cobra ${formatARS(r.montoAnterior)}.`
            : `${Mes} corregido: ${formatARS(r.montoAnterior)} → ${formatARS(r.montoNuevo)}.`,
          { description: textoLiberado(r) ?? `Debe hoy ${formatARS(r.debeDespues)}.` }
        );
      }
      setAbierto(false);
      limpiar();
      router.refresh();
    });
  }

  const opciones = [
    {
      valor: "anular" as const,
      titulo: "No le corresponde",
      detalle:
        cargo.pagado > 0.009 ? "Se anula. Lo que ya pagó no se pierde." : `Se anula y deja de deberlo.`,
      icono: Ban,
    },
    {
      valor: "corregir" as const,
      titulo: "Paga otra cantidad o porcentaje",
      detalle: `Se corrige con el precio de ${mes}: ${formatARS(cargo.precio)}.${
        cargo.semanasNoVino > 0 ? " Las semanas que no vino siguen descontadas." : ""
      }`,
      icono: SlidersHorizontal,
    },
  ];

  return (
    <Dialog
      open={abierto}
      onOpenChange={(v) => {
        if (pendiente) return;
        setAbierto(v);
        if (!v) limpiar();
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          className="h-11 px-3 text-sm text-muted-foreground hover:text-foreground"
          data-tour="clientes-corregir-mes-pasado"
        >
          <PencilLine className="size-4" strokeWidth={2} />
          Corregir o anular
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto p-6 sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-xl">¿Qué está mal en {mes}?</DialogTitle>
          <DialogDescription className="text-base">
            Esto corrige solo {mes}. Lo que paga de ahora en más se cambia en «Qué paga».
          </DialogDescription>
        </DialogHeader>

        <ElCargo
          cargo={cargo}
          detalle={cargo.pagado > 0.009 ? `Ya pagó ${formatARS(cargo.pagado)}` : "No pagó nada"}
        />

        <div className="space-y-2" role="radiogroup" aria-label="Qué está mal">
          {opciones.map((o) => {
            const elegido = que === o.valor;
            const Icono = o.icono;
            return (
              <button
                key={o.valor}
                type="button"
                role="radio"
                aria-checked={elegido}
                disabled={pendiente}
                onClick={() => elegir(o.valor)}
                className={cn(
                  "flex min-h-16 w-full items-start gap-3 rounded-lg border-2 px-4 py-3 text-left transition-colors",
                  elegido
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card hover:bg-accent"
                )}
              >
                <Icono
                  className={cn("mt-0.5 size-5 shrink-0", elegido ? "text-primary-foreground" : "text-primary")}
                  strokeWidth={2}
                />
                <span className="min-w-0">
                  <span className="block text-base font-semibold">{o.titulo}</span>
                  <span
                    className={cn(
                      "block text-sm tabular",
                      elegido ? "text-primary-foreground/85" : "text-muted-foreground"
                    )}
                  >
                    {o.detalle}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {que === "anular" && comoCargarOtra ? (
          <p className="text-sm text-muted-foreground">¿En {mes} pagaba otra cosa? {comoCargarOtra}</p>
        ) : null}

        {que === "corregir" ? (
          <div className="flex flex-wrap items-end gap-3 rounded-lg bg-muted/40 p-3">
            <div className="space-y-1">
              <Label htmlFor={`cantidad-${cargo.cargoId}`} className="text-sm text-muted-foreground">
                ¿Cuántos eran?
              </Label>
              <StepperCantidad
                id={`cantidad-${cargo.cargoId}`}
                valor={cantidad}
                min={PASO_CANTIDAD}
                nombre={cargo.descripcion}
                disabled={pendiente}
                onCambiar={(c) => cambiar(c, porcentaje)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`porcentaje-${cargo.cargoId}`} className="text-sm text-muted-foreground">
                ¿Qué % pagaba?
              </Label>
              <CampoPorcentaje
                id={`porcentaje-${cargo.cargoId}`}
                valor={porcentaje}
                nombre={cargo.descripcion}
                disabled={pendiente}
                onCambiar={(p) => cambiar(cantidad, p)}
              />
            </div>
            {igual ? (
              <p className="basis-full text-sm text-muted-foreground">Así se le cobró. Poné lo que tenía que ser.</p>
            ) : null}
          </div>
        ) : null}

        <ComoQueda
          vista={vista}
          mes={mes}
          vencimiento={cargo.vencimiento}
          onReintentar={() => (que ? elegir(que) : undefined)}
        />

        {que ? (
          <div className="space-y-2">
            <Label htmlFor={`motivo-${cargo.cargoId}`} className="text-base">
              ¿Por qué se corrige?
            </Label>
            <Textarea
              ref={campoMotivo}
              id={`motivo-${cargo.cargoId}`}
              rows={2}
              maxLength={300}
              placeholder={
                que === "anular" ? "Ej.: paga Expensas Locales, se cargó mal" : "Ej.: tiene un solo puesto, no dos"
              }
              className="text-base"
              value={motivo}
              disabled={pendiente}
              onChange={(e) => setMotivo(e.target.value)}
              onBlur={() => setToco(true)}
              aria-invalid={toco && !motivoOk}
            />
            {toco && !motivoOk ? (
              <p className="flex items-center gap-1.5 text-sm font-medium text-pendiente">
                <CircleAlert className="size-4 shrink-0" strokeWidth={2} />
                Contá por qué: queda en su cuenta, con tu nombre.
              </p>
            ) : null}
          </div>
        ) : null}

        {error ? <AlertaError error={error} titulo="No se pudo corregir" /> : null}

        <DialogFooter className={PIE}>
          <Button
            variant="outline"
            className={PIE_NO}
            onClick={() => {
              setAbierto(false);
              limpiar();
            }}
            disabled={pendiente}
          >
            No, dejarlo
          </Button>
          <Button
            variant={que === "anular" ? "destructive" : "default"}
            className={PIE_SI}
            onClick={confirmar}
            disabled={pendiente || !puedeConfirmar}
          >
            {pendiente ? <Spinner className="size-5" /> : null}
            {que === "anular"
              ? "Sí, anularlo"
              : que === "corregir" && lista?.montoNuevo
                ? `Sí, corregir a ${formatARS(lista.montoNuevo)}`
                : "Sí, corregirlo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Volver a cargarlo»: deshace una anulación de un mes que ya pasó (0069). Vuelve como estaba: si lo
 * debía, lo debe otra vez; si lo tenía pago, la plata que se le había liberado lo cubre de nuevo.
 */
export function VolverACargar({ clienteId, cargo }: { clienteId: string; cargo: CargoPasado }) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendiente, startTransition] = useTransition();
  const { vista, pedir, olvidar } = useVistaPrevia(cargo.cargoId, clienteId);
  const mes = nombreMes(cargo.periodo);
  const Mes = capitalizar(mes);

  function abrir(v: boolean) {
    if (pendiente) return;
    setAbierto(v);
    setError(null);
    if (v) pedir({ accion: "recuperar" });
    else olvidar();
  }

  function confirmar() {
    setError(null);
    startTransition(async () => {
      const res = await llamarAccion(() =>
        corregirCargoPasado({ cargoId: cargo.cargoId, clienteId, accion: "recuperar" })
      );
      if (!res.ok) {
        setError(res.error);
        return;
      }
      if (res.data.repetido) toast.info(`${Mes} ya estaba cargado de nuevo.`);
      else
        toast.success(`${Mes}: se volvió a cargar ${formatARS(cargo.monto)}.`, {
          description: `Debe hoy ${formatARS(res.data.debeDespues)}.`,
        });
      setAbierto(false);
      olvidar();
      router.refresh();
    });
  }

  return (
    <Dialog open={abierto} onOpenChange={abrir}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="h-11 px-3 text-sm text-muted-foreground hover:text-foreground">
          <Undo2 className="size-4" strokeWidth={2} />
          Volver a cargarlo
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto p-6 sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-xl">¿Volver a cargarle {mes}?</DialogTitle>
          <DialogDescription className="text-base">
            Se había anulado. Vuelve a su cuenta como estaba: si lo tenía pago, se cubre con la plata que le había
            quedado a favor.
          </DialogDescription>
        </DialogHeader>

        <ElCargo cargo={cargo} />

        <ComoQueda
          vista={vista}
          mes={mes}
          vencimiento={cargo.vencimiento}
          onReintentar={() => pedir({ accion: "recuperar" })}
        />

        {error ? <AlertaError error={error} titulo="No se pudo cargar" /> : null}

        <DialogFooter className={PIE}>
          <Button
            variant="outline"
            className={PIE_NO}
            onClick={() => abrir(false)}
            disabled={pendiente}
          >
            No, dejarlo
          </Button>
          <Button
            className={PIE_SI}
            onClick={confirmar}
            disabled={pendiente || vista.estado !== "lista"}
          >
            {pendiente ? <Spinner className="size-5" /> : null}
            Sí, volver a cargarlo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
