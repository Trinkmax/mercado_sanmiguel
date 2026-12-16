"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, DollarSign, Plus } from "lucide-react";
import { formatARS, formatFecha, labelPeriodo, parseMonto, sanitizarMonto, type Moneda } from "@/lib/format";
import { LABEL_COTIZACION, formatUSD } from "@/lib/dolar";
import { crearGasto } from "@/lib/actions/gastos";
import { comprimirImagen } from "@/lib/imagen";
import { MIME_PERMITIDOS, TAMANO_MAX_SUBIDA } from "@/lib/storage";
import {
  AYUDA_PESO_ADJUNTO,
  errorPesoAdjunto,
  mensajePesoAdjunto,
} from "@/components/comunicaciones/adjuntos";
import { cn, uuidV4 } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SelectorRubro } from "@/components/gastos/selector-rubro";
import {
  SelectorOrigen,
  origenCompleto,
  origenInicial,
  type InicioCuentas,
} from "@/components/gastos/selector-origen";
import { avisarPago } from "@/components/gastos/acciones-gasto";
import { AlertaError } from "@/components/cobranza/alerta-error";
import {
  SIN_DOLARES,
  delDia,
  type CajaElegible,
  type DolaresGasto,
  type OrigenPago,
  type Rubro,
} from "@/components/gastos/tipos";
import {
  calcularDolares,
  cuentaDolaresInicial,
  tocaDolares,
  type SaldosDolares,
} from "@/components/gastos/pago-en-dolares";
import { ElegirCotizacion } from "@/components/dolar/elegir-cotizacion";
import { useCotizaciones } from "@/components/dolar/use-cotizaciones";
import { llamarAccion } from "@/lib/llamar-accion";

/** Qué quiere decir fijo o variable, según el rubro elegido y quién carga. */
function ayudaTipo(tipo: "fijo" | "variable" | null, rubro: Rubro | null, puedeConfigurar: boolean): string {
  if (!tipo) return "Los fijos se cargan solos cada mes; los variables, cada vez que pasan.";
  if (tipo === "variable") return "Se carga cada vez que pasa: una compra, un arreglo, una boleta.";
  if (rubro?.tipo === "fijo") return "Este rubro es fijo: se carga solo el 1° de cada mes.";
  return puedeConfigurar
    ? "Para que se cargue solo cada mes, poné su monto y el día que vence en Configuración → Rubros de gasto."
    : "Para que se cargue solo cada mes, pedíselo a Administración o al Líder de Procesos.";
}

/** "Cargar gasto" del mes elegido: descripción opcional y, si ya se pagó, de dónde salió la plata. */
export function DialogNuevoGasto({
  rubros,
  frecuentes,
  periodo,
  cajas,
  hoy,
  preferirCaja,
  cajaPreseleccionadaId = null,
  rubroInicial = null,
  trigger,
  fijosCargados = {},
  puedeConfigurar = false,
  inicioCuentas = null,
  saldosDolares = null,
}: {
  rubros: Rubro[];
  frecuentes: string[];
  /** "YYYY-MM-01": el mes al que corresponde el gasto (el que se está mirando). */
  periodo: string;
  cajas: CajaElegible[];
  hoy: string;
  preferirCaja: boolean;
  /** Viene de la caja (`/gastos?caja=…`): arranca en "¿Ya lo pagaste? Sí" con esa caja elegida. */
  cajaPreseleccionadaId?: string | null;
  /** Se abre con este rubro ya elegido (los botones de «Imputar un variable»). */
  rubroInicial?: Rubro | null;
  /** Botón que abre la ventana (por defecto, «Cargar gasto»). */
  trigger?: React.ReactNode;
  /** Fijos que ya se cargaron solos en el mes (por id de rubro): se avisa para no duplicarlos. */
  fijosCargados?: Record<string, { monto: number; vencimiento: string | null; estado: string }>;
  /** Administración y el Líder configuran los fijos (cambia la ayuda). */
  puedeConfigurar?: boolean;
  /** Para avisar si se paga con fecha de antes del saldo inicial de la cuenta. */
  inicioCuentas?: InicioCuentas | null;
  /** Dólares de Tesorería (para «así quedan» al pagar con dólares), si quien carga los ve. */
  saldosDolares?: SaldosDolares | null;
}) {
  const router = useRouter();
  const cajaElegida = cajaPreseleccionadaId
    ? cajas.find((c) => c.id === cajaPreseleccionadaId) ?? null
    : null;
  const [abierto, setAbierto] = useState(false);
  const [rubro, setRubro] = useState<Rubro | null>(rubroInicial);
  const [tipo, setTipo] = useState<"fijo" | "variable" | null>(rubroInicial?.tipo ?? null);
  const [monto, setMonto] = useState("");
  /** 0072: un gasto en dólares (lo que se compró en dólares): el monto se escribe en US$. */
  const [monedaGasto, setMonedaGasto] = useState<Moneda>("ARS");
  const [yaPagado, setYaPagado] = useState(Boolean(cajaElegida));
  const [origen, setOrigen] = useState<OrigenPago>(() =>
    origenInicial({ cajas, preferirCaja, cajaPreseleccionadaId, hoy })
  );
  const [error, setError] = useState<string | null>(null);
  const [pendiente, startTransition] = useTransition();
  // Clave del formulario: la MISMA hasta que se guarde bien (un corte de red no la
  // renueva, así el reintento no carga el gasto dos veces).
  const refForm = useRef<string | null>(null);

  const montoNumero = parseMonto(monto);
  const gastoEnDolares = monedaGasto === "USD";
  // La cotización vive en `origen` (la misma para el gasto en dólares y para pagar con dólares).
  const { datos: cotizaciones } = useCotizaciones(abierto && (gastoEnDolares || origen.moneda === "USD"));
  const dolaresGasto: DolaresGasto = gastoEnDolares
    ? { moneda: "USD", montoUsd: montoNumero, cotizacion: null, cotizacionTipo: null, pagoEnDolares: false }
    : SIN_DOLARES;
  const calculo = calcularDolares(origen, cotizaciones, montoNumero, dolaresGasto);
  // Pesos del gasto: en dólares, US$ × cotización; en pesos, lo que se escribió.
  const montoPesos = gastoEnDolares ? calculo?.pesos ?? 0 : montoNumero;
  const calculoPago = yaPagado && tocaDolares(origen, dolaresGasto) ? calculo : null;
  const textoMonto =
    montoNumero > 0
      ? gastoEnDolares
        ? `${formatUSD(montoNumero)}${montoPesos > 0 ? ` (${formatARS(montoPesos)})` : ""}`
        : formatARS(montoNumero)
      : "";

  function cambiarMoneda(m: Moneda) {
    setMonedaGasto(m);
    setError(null);
    // Un gasto en dólares que ya se pagó sale de los dólares de Tesorería.
    setOrigen((o) =>
      m === "USD"
        ? {
            ...o,
            moneda: "USD",
            origen: "tesoreria",
            caja: null,
            medio: cuentaDolaresInicial(saldosDolares),
            fecha: o.caja?.fecha ?? o.fecha,
            usd: "",
          }
        : { ...o, moneda: "ARS", usd: "" }
    );
  }

  function reiniciar() {
    setRubro(rubroInicial);
    setTipo(rubroInicial?.tipo ?? null);
    setMonto("");
    setMonedaGasto("ARS");
    setYaPagado(Boolean(cajaElegida));
    setOrigen(origenInicial({ cajas, preferirCaja, cajaPreseleccionadaId, hoy }));
    setError(null);
    refForm.current = null;
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!rubro) {
      setError("Elegí el rubro del gasto.");
      return;
    }
    if (montoNumero <= 0) {
      setError(gastoEnDolares ? "Poné cuántos dólares es el gasto." : "Poné el monto del gasto.");
      return;
    }
    if (gastoEnDolares && !(calculo && calculo.cotizacion > 0)) {
      setError("Elegí a cuánto se toma el dólar.");
      return;
    }
    if (!tipo) {
      setError("Elegí si se repite todos los meses.");
      return;
    }
    const fd = new FormData(e.currentTarget);
    const factura = fd.get("factura");
    if (factura instanceof File && factura.size > 0 && !MIME_PERMITIDOS.includes(factura.type)) {
      setError("La factura tiene que ser un PDF o una foto (JPG, PNG o WEBP). Elegí otro archivo.");
      return;
    }
    refForm.current ??= uuidV4();
    fd.set("ref", refForm.current);
    fd.set("rubro_id", rubro.id);
    fd.set("tipo", tipo);
    fd.set("monto", String(montoNumero));
    fd.set("periodo", periodo);
    if (gastoEnDolares && calculo) {
      fd.set("moneda", "USD");
      fd.set("cotizacion", String(calculo.cotizacion));
      fd.set("cotizacion_tipo", calculo.tipo);
    }
    if (yaPagado) {
      fd.set("pagar_origen", origen.origen);
      fd.set(
        "pagar_medio",
        origen.origen === "caja" ? "efectivo" : origen.medio === "mercadopago" ? "transferencia" : origen.medio
      );
      if (origen.origen === "tesoreria" && origen.medio === "mercadopago" && origen.moneda !== "USD") {
        fd.set("pagar_mercadopago", "1");
      }
      if (origen.origen === "caja" && origen.caja?.id) fd.set("pagar_caja", origen.caja.id);
      if (origen.origen === "tesoreria") fd.set("pagar_fecha", origen.fecha);
      // Un gasto en pesos pagado con dólares: cuántos salieron y a cuánto (los pesos no cambian).
      if (!gastoEnDolares && origen.moneda === "USD" && calculo) {
        fd.set("pagar_moneda", "USD");
        fd.set("pagar_usd", String(calculo.usd));
        fd.set("pagar_cotizacion", String(calculo.cotizacion));
        fd.set("pagar_cotizacion_tipo", calculo.tipo);
      }
    }
    setError(null);
    startTransition(async () => {
      // La foto de la factura se achica antes de mandarla (una foto de tablet pesa 3–8 MB); lo
      // que se manda no puede pasar de 4 MB (tope por pedido en Vercel).
      if (factura instanceof File && factura.size > 0) {
        const chica = await comprimirImagen(factura);
        if (chica.size > TAMANO_MAX_SUBIDA) {
          setError(mensajePesoAdjunto(chica.size));
          return;
        }
        fd.set("factura", chica, chica.name);
      } else {
        fd.delete("factura");
      }
      const res = await llamarAccion(() => crearGasto(fd));
      if (!res.ok) {
        // Se queda todo como estaba (y con la misma clave) para tocar de nuevo.
        setError(res.error);
        return;
      }
      setAbierto(false);
      reiniciar();
      if (res.data.errorPago) {
        toast.warning(`El gasto quedó cargado, pero no se pudo pagar: ${res.data.errorPago}`);
      } else if (res.data.pago) {
        avisarPago(res.data.pago, hoy, (href) => router.push(href));
      } else if (res.data.repetido) {
        toast.info(
          res.data.estado === "pagado"
            ? "Ese gasto ya estaba cargado y pagado (del intento anterior): no se repitió."
            : "Ese gasto ya estaba cargado (del intento anterior): no se cargó dos veces."
        );
      } else {
        toast.success(`Cargaste ${textoMonto} en ${labelPeriodo(periodo)}.`);
      }
    });
  }

  const listo =
    Boolean(rubro) &&
    Boolean(tipo) &&
    montoNumero > 0 &&
    montoPesos > 0 &&
    (!yaPagado || origenCompleto(origen, hoy, calculoPago));

  return (
    <Dialog
      open={abierto}
      onOpenChange={(v) => {
        if (pendiente) return;
        if (v) {
          // La caja elegida sale de la URL (?caja=) y Next conserva este estado al cambiar solo
          // la URL: al abrir se vuelve a tomar la de ahora, para no pagar desde una caja que
          // ya se dejó (la clave del formulario no se toca).
          setYaPagado(Boolean(cajaElegida));
          setOrigen(origenInicial({ cajas, preferirCaja, cajaPreseleccionadaId, hoy }));
          setError(null);
        }
        setAbierto(v);
        if (!v) reiniciar();
      }}
    >
      <DialogTrigger asChild>
        {trigger ?? (
          <Button size="lg" className="h-12 px-6 text-base font-semibold" data-tour="gastos-cargar">
            <Plus className="size-5" strokeWidth={2} />
            Cargar gasto
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg">Cargar gasto de {labelPeriodo(periodo)}</DialogTitle>
          <DialogDescription className="text-sm">
            {cajaElegida
              ? `Si salió del cajón, queda pagado con la caja ${delDia(cajaElegida.fecha, hoy)}.`
              : "Anotalo una sola vez. Si todavía no lo pagaste, lo pagás después desde la lista."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-6">
          <div className="space-y-2">
            <Label className="text-base">Rubro</Label>
            <SelectorRubro
              rubros={rubros}
              frecuentes={frecuentes}
              valor={rubro}
              onCambiar={(r) => {
                setRubro(r);
                // El rubro ya dice si es fijo o variable (Configuración → Rubros de gasto); uno
                // recién creado es variable.
                if (r) setTipo(r.tipo ?? "variable");
                setError(null);
              }}
            />
          </div>

          {rubro && fijosCargados[rubro.id] ? (
            // Ese fijo ya se cargó solo este mes: que no se cargue dos veces por costumbre.
            <p
              role="status"
              className="rounded-lg border border-parcial/40 bg-parcial-suave px-3 py-2.5 text-base leading-snug"
            >
              <strong>El de {labelPeriodo(periodo).toLowerCase()} ya se cargó solo</strong>:{" "}
              {formatARS(fijosCargados[rubro.id].monto)}
              {fijosCargados[rubro.id].vencimiento
                ? `, vence el ${formatFecha(fijosCargados[rubro.id].vencimiento).slice(0, 5)}`
                : ""}
              {fijosCargados[rubro.id].estado === "pagado" ? " (ya está pagado)" : ""}. Si es ese mismo, no lo cargues de
              nuevo: {fijosCargados[rubro.id].estado === "pagado" ? "ya está." : "pagalo desde la lista."} Cargalo solo si es
              otro gasto aparte.
            </p>
          ) : null}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="gasto-monto" className="text-base">
                {gastoEnDolares ? "Monto en dólares" : "Monto"}
              </Label>
              {/* 0072: lo que se compró en dólares se carga en dólares. */}
              <div
                role="radiogroup"
                aria-label="Moneda del gasto"
                className="inline-flex rounded-lg border bg-muted/50 p-0.5"
              >
                {(["ARS", "USD"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={monedaGasto === m}
                    onClick={() => cambiarMoneda(m)}
                    className={cn(
                      "inline-flex min-h-10 items-center gap-1 rounded-md px-3 text-sm font-semibold transition-colors pointer-coarse:min-h-[44px]",
                      monedaGasto === m
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {m === "USD" ? <DollarSign className="size-3.5" strokeWidth={2.4} aria-hidden /> : null}
                    {m === "ARS" ? "Pesos" : "Dólares"}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative">
              {gastoEnDolares ? (
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-base font-semibold text-muted-foreground">
                  US$
                </span>
              ) : null}
              <Input
                id="gasto-monto"
                inputMode="decimal"
                autoComplete="off"
                className={cn("h-13 text-xl font-semibold tabular", gastoEnDolares && "pl-12")}
                placeholder="0"
                value={monto}
                onChange={(e) => {
                  setMonto(sanitizarMonto(e.target.value).slice(0, 15));
                  setError(null);
                }}
              />
            </div>
            <p className="min-h-5 text-base font-semibold tabular text-muted-foreground">
              {montoNumero <= 0
                ? "Los centavos van con coma: 1234,50"
                : gastoEnDolares
                  ? calculo && calculo.cotizacion > 0
                    ? `${formatUSD(montoNumero)} × ${formatARS(calculo.cotizacion)} = ${formatARS(montoPesos)} en pesos`
                    : formatUSD(montoNumero)
                  : formatARS(montoNumero)}
            </p>
            {gastoEnDolares ? (
              <div className="rounded-xl border bg-card p-3">
                <ElegirCotizacion
                  valor={origen.cotizacion}
                  onCambiar={(c) => {
                    setOrigen((o) => ({ ...o, cotizacion: c }));
                    setError(null);
                  }}
                  idBase="nuevo-gasto-cot"
                  nota={
                    calculo && calculo.cotizacion > 0 ? (
                      <>
                        Suma {formatARS(montoPesos)} en los gastos de {labelPeriodo(periodo).toLowerCase()} (
                        {LABEL_COTIZACION[calculo.tipo].toLowerCase()}). Si lo pagás otro día, se recalcula con el dólar
                        de ese día.
                      </>
                    ) : null
                  }
                />
              </div>
            ) : null}
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-2 text-base font-medium">¿Es un gasto fijo?</legend>
            <div className="grid grid-cols-2 gap-2">
              {(["fijo", "variable"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTipo(t)}
                  aria-pressed={tipo === t}
                  className={cn(
                    "min-h-12 rounded-lg border text-base font-medium transition-colors",
                    tipo === t
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input bg-card hover:bg-accent"
                  )}
                >
                  {t === "fijo" ? "Sí, es fijo" : "No, es variable"}
                </button>
              ))}
            </div>
            <p className="text-sm text-muted-foreground">
              {ayudaTipo(tipo, rubro, puedeConfigurar)}
            </p>
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor="gasto-descripcion" className="text-base">
              Descripción <span className="font-normal text-muted-foreground">(opcional)</span>
            </Label>
            <Input
              id="gasto-descripcion"
              name="descripcion"
              className="h-12 text-base"
              maxLength={200}
              placeholder={rubro ? `Si la dejás vacía dice «${rubro.nombre}»` : "Si la dejás vacía usamos el nombre del rubro"}
            />
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="gasto-vencimiento" className="text-base">
                Vence <span className="font-normal text-muted-foreground">(opcional)</span>
              </Label>
              <Input id="gasto-vencimiento" name="vencimiento" type="date" className="h-12 text-base" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="gasto-factura" className="text-base">
                Factura <span className="font-normal text-muted-foreground">(opcional)</span>
              </Label>
              <Input
                id="gasto-factura"
                name="factura"
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                className="h-12 pt-3 text-sm"
                onChange={(e) => {
                  const pesado = errorPesoAdjunto(e.target.files?.[0]);
                  if (pesado) e.target.value = "";
                  setError(pesado);
                }}
              />
              <p className="text-sm text-muted-foreground">PDF o foto. {AYUDA_PESO_ADJUNTO}</p>
            </div>
          </div>

          <Collapsible>
            <CollapsibleTrigger className="group flex min-h-11 items-center gap-1.5 text-base font-medium text-primary">
              <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" strokeWidth={2} />
              Agregar una nota
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <Label htmlFor="gasto-notas" className="sr-only">
                Nota
              </Label>
              <Textarea id="gasto-notas" name="notas" rows={2} maxLength={500} className="text-base" />
            </CollapsibleContent>
          </Collapsible>

          <div className="space-y-4 rounded-xl border p-4">
            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4">
              <span className="text-base font-medium">¿Ya lo pagaste?</span>
              <Switch checked={yaPagado} onCheckedChange={setYaPagado} aria-label="¿Ya lo pagaste?" />
            </label>
            {yaPagado ? (
              <SelectorOrigen
                valor={origen}
                onCambiar={setOrigen}
                cajas={cajas}
                monto={montoPesos}
                hoy={hoy}
                idBase="nuevo-gasto"
                inicioCuentas={inicioCuentas}
                dolares={{
                  gasto: dolaresGasto,
                  calculo: calculoPago,
                  saldos: saldosDolares,
                  // En dólares, la moneda y la cotización ya se eligieron arriba.
                  fijo: gastoEnDolares,
                }}
              />
            ) : null}
          </div>

          {error ? <AlertaError error={error} titulo="No se pudo cargar el gasto" /> : null}

          <Button
            type="submit"
            size="lg"
            className="h-auto min-h-13 w-full py-2.5 text-base leading-snug font-semibold whitespace-normal"
            disabled={pendiente || !listo}
          >
            {pendiente ? <Spinner className="size-5" /> : null}
            {yaPagado
              ? `Cargar y pagar ${
                  origen.moneda === "USD" && calculo && calculo.usd > 0 ? formatUSD(calculo.usd) : textoMonto
                }`.trim()
              : `Cargar gasto${textoMonto ? ` de ${textoMonto}` : ""}`}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
