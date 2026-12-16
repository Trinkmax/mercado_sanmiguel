"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  ArrowLeftRight,
  ArrowRight,
  Banknote,
  CircleMinus,
  CirclePlus,
  Landmark,
  Percent,
  Plus,
  Scale,
  type LucideIcon,
} from "lucide-react";
import { crearMovimiento } from "@/lib/actions/tesoreria";
import { formatMoneda, hoyISO, parseMonto, sanitizarMonto, type Moneda } from "@/lib/format";
import { cn, uuidV4 } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  DESCRIPCION_TIPO,
  LABEL_CUENTA,
  LABEL_TIPO_MOVIMIENTO,
  PIE_DIALOGO_FIJO,
  efectoMovimiento,
  enfocarDialogo,
  type Cuenta,
  type TipoMovimiento,
} from "@/components/tesoreria/tipos";
import { AlertaError } from "@/components/cobranza/alerta-error";
import { llamarAccion } from "@/lib/llamar-accion";

/** Saldos actuales por moneda (para la vista previa "antes → después"). */
export type SaldosCuentas = Record<Moneda, Record<Cuenta, number>>;

type Accion = "deposito" | "extraccion" | "transferencia" | "banco" | "ajuste" | "ingreso" | "egreso";

const ACCIONES: { valor: Accion; titulo: string; ayuda: string; icono: LucideIcon }[] = [
  { valor: "deposito", titulo: "Deposité efectivo en el banco", ayuda: "Sale del efectivo y entra al banco o a Mercado Pago", icono: Landmark },
  { valor: "extraccion", titulo: "Saqué plata del banco", ayuda: "Sale del banco o de Mercado Pago y entra al efectivo", icono: Banknote },
  { valor: "banco", titulo: "Comisión o impuesto", ayuda: "Lo que descuenta el banco", icono: Percent },
  { valor: "ajuste", titulo: "Ajuste", ayuda: "Corregir un saldo que no da", icono: Scale },
  { valor: "ingreso", titulo: "Ingreso", ayuda: "Entró plata que no es un cobro", icono: CirclePlus },
  { valor: "egreso", titulo: "Egreso", ayuda: "Salió plata que no es un gasto", icono: CircleMinus },
  // 0073: Mercado Pago es una cuenta más de Tesorería.
  {
    valor: "transferencia",
    titulo: "Pasé plata entre el banco y Mercado Pago",
    ayuda: "Del banco a Mercado Pago o al revés",
    icono: ArrowLeftRight,
  },
];

/** Cuentas en pantalla: Mercado Pago solo en pesos. */
const CUENTAS_MOV: { valor: Cuenta; label: string }[] = [
  { valor: "efectivo", label: "Efectivo" },
  { valor: "banco", label: "Banco" },
  { valor: "mercadopago", label: "Mercado Pago" },
];

const SUBTIPOS_BANCO: { valor: TipoMovimiento; label: string }[] = [
  { valor: "comision", label: "Comisión" },
  { valor: "impuesto", label: "Impuesto" },
  { valor: "debito_fiscal", label: "IVA (débito fiscal)" },
];

function tipoDeAccion(a: Accion, sub: TipoMovimiento): TipoMovimiento {
  if (a === "banco") return sub;
  return a;
}

function cuentaInicial(a: Accion): Cuenta {
  return a === "ingreso" || a === "egreso" ? "efectivo" : "banco";
}

/** Cuenta destino: depósito (banco o Mercado Pago), extracción (efectivo), transferencia (la otra). */
function destinoDe(tipo: TipoMovimiento | null, cuenta: Cuenta, destinoDeposito: "banco" | "mercadopago"): Cuenta | null {
  if (tipo === "deposito") return destinoDeposito;
  if (tipo === "extraccion") return "efectivo";
  if (tipo === "transferencia") return cuenta === "mercadopago" ? "banco" : "mercadopago";
  return null;
}

function restarDia(fecha: string): string {
  const [y, m, d] = fecha.split("-").map(Number);
  const f = new Date(y, m - 1, d - 1);
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}-${String(f.getDate()).padStart(2, "0")}`;
}

function Opcion({
  activo,
  onClick,
  children,
  className,
}: {
  activo: boolean;
  onClick: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={activo}
      onClick={onClick}
      className={cn(
        "min-h-12 rounded-lg border px-4 text-base font-medium transition-colors",
        activo ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card hover:bg-accent",
        className
      )}
    >
      {children}
    </button>
  );
}

/**
 * Acciones rápidas de Tesorería (J6): cada una abre el formulario corto del
 * movimiento con el tipo ya elegido y una vista previa de cómo quedan las cuentas.
 * `variante="boton"` muestra un solo botón "Registrar movimiento".
 */
export function AccionesRapidas({
  saldos,
  variante = "tiles",
}: {
  saldos: SaldosCuentas;
  variante?: "tiles" | "boton";
}) {
  const [accion, setAccion] = useState<Accion | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [sub, setSub] = useState<TipoMovimiento>("comision");
  const [moneda, setMoneda] = useState<Moneda>("ARS");
  const [cuenta, setCuenta] = useState<Cuenta>("banco");
  /** Depósito: en el banco o en Mercado Pago (0073). */
  const [destinoDeposito, setDestinoDeposito] = useState<"banco" | "mercadopago">("banco");
  const [resta, setResta] = useState(true);
  const [monto, setMonto] = useState("");
  const [conComision, setConComision] = useState(false);
  const [comision, setComision] = useState("");
  const [fecha, setFecha] = useState(hoyISO());
  const [descripcion, setDescripcion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendiente, startTransition] = useTransition();
  // Clave del movimiento: la MISMA hasta que se guarde bien (un corte de red no la
  // renueva, así el reintento no registra dos veces el depósito).
  const refMov = useRef<string | null>(null);

  const hoy = hoyISO();

  function abrir(a: Accion | null) {
    refMov.current = null;
    setAccion(a);
    setSub("comision");
    setMoneda("ARS");
    setCuenta(a ? cuentaInicial(a) : "banco");
    setDestinoDeposito("banco");
    setResta(true);
    setMonto("");
    setConComision(false);
    setComision("");
    setFecha(hoyISO());
    setDescripcion("");
    setError(null);
    setAbierto(true);
  }

  const tipo = accion ? tipoDeAccion(accion, sub) : null;
  const montoNum = parseMonto(monto);
  const comisionNum = conComision ? parseMonto(comision) : 0;
  // La transferencia entre cuentas es solo en pesos (Mercado Pago no tiene dólares).
  const monedaEfectiva: Moneda = tipo === "transferencia" ? "ARS" : moneda;
  const cuentaEfectiva: Cuenta =
    tipo === "deposito"
      ? "efectivo"
      : tipo === "extraccion" || tipo === "transferencia"
        ? cuenta === "mercadopago" ? "mercadopago" : "banco"
        : cuenta === "mercadopago" && monedaEfectiva === "USD"
          ? "banco"
          : cuenta;
  const destino: Cuenta | null = destinoDe(tipo, cuentaEfectiva, monedaEfectiva === "USD" ? "banco" : destinoDeposito);

  // Vista previa: cómo quedan efectivo y banco en la moneda elegida.
  const antes = saldos[monedaEfectiva];
  const despues = { ...antes };
  if (tipo && montoNum > 0) {
    const e = efectoMovimiento({
      tipo,
      monto: tipo === "ajuste" && resta ? -montoNum : montoNum,
      cuenta: cuentaEfectiva,
      cuentaDestino: destino,
    });
    despues.efectivo += e.efectivo;
    despues.banco += e.banco;
    despues.mercadopago += e.mercadopago;
    // La comisión del depósito sale de la cuenta donde se depositó.
    if (tipo === "deposito" && comisionNum > 0 && destino) despues[destino] -= comisionNum;
  }

  const fechaValida = /^\d{4}-\d{2}-\d{2}$/.test(fecha) && fecha <= hoy;
  const listo =
    tipo !== null &&
    montoNum > 0 &&
    fechaValida &&
    (!(tipo === "deposito" && conComision) || (comisionNum > 0 && comisionNum < montoNum));

  function guardar() {
    if (!tipo) return;
    setError(null);
    refMov.current ??= uuidV4();
    const ref = refMov.current;
    startTransition(async () => {
      const res = await llamarAccion(() => crearMovimiento({
        tipo,
        moneda: monedaEfectiva,
        cuenta: cuentaEfectiva,
        destino: destino === "banco" || destino === "mercadopago" ? destino : undefined,
        monto: montoNum,
        resta: tipo === "ajuste" ? resta : undefined,
        fecha,
        descripcion: descripcion.trim() || undefined,
        comision: tipo === "deposito" && conComision ? comisionNum : undefined,
        ref,
      }));
      if (!res.ok) {
        // Todo queda como estaba (y con la misma clave) para tocar de nuevo.
        setError(res.error);
        return;
      }
      refMov.current = null;
      setAbierto(false);
      if (res.data.repetido) {
        toast.info("Ese movimiento ya estaba registrado (del intento anterior): revisalo en la lista.");
        return;
      }
      toast.success(
        `Registraste ${LABEL_TIPO_MOVIMIENTO[tipo].toLowerCase()} de ${formatMoneda(montoNum, monedaEfectiva)}` +
          (res.data.filas > 1 ? ` y la comisión de ${formatMoneda(comisionNum, monedaEfectiva)}.` : ".")
      );
    });
  }

  /**
   * Al corregir el formulario después de un error se borra el cartel, pero la clave NO
   * cambia: si el intento anterior sí llegó a guardarse, el nuevo no lo duplica.
   */
  function tocar() {
    setError(null);
  }

  const textoBoton = !tipo
    ? "Elegí qué pasó"
    : `Registrar ${LABEL_TIPO_MOVIMIENTO[tipo].toLowerCase()}${montoNum > 0 ? ` de ${formatMoneda(montoNum, monedaEfectiva)}` : ""}`;

  return (
    <>
      {variante === "tiles" ? (
        // Grilla pareja (2 o 3 por renglón): ningún botón queda solo en el último renglón.
        <div
          className="grid grid-cols-2 gap-2 lg:grid-cols-3"
          role="group"
          aria-label="Registrar un movimiento"
          data-tour="tesoreria-movimiento-botones"
        >
          {ACCIONES.map((a) => {
            const Icono = a.icono;
            return (
              <Button
                key={a.valor}
                variant="outline"
                onClick={() => abrir(a.valor)}
                // 7 acciones (0073): la última ocupa su renglón entero, así ninguna queda sola y angosta.
                className="h-auto min-h-12 w-full justify-start gap-2 bg-card px-3 py-2 text-left text-base leading-snug font-medium whitespace-normal last:col-span-2 sm:px-4 lg:last:col-span-3"
              >
                <Icono className="size-5 text-primary" strokeWidth={1.9} />
                {a.titulo}
              </Button>
            );
          })}
        </div>
      ) : (
        <Button className="h-11 px-5 text-base font-semibold" onClick={() => abrir(null)}>
          <Plus className="size-5" strokeWidth={2} />
          Registrar movimiento
        </Button>
      )}

      <Dialog open={abierto} onOpenChange={(v) => !pendiente && setAbierto(v)}>
        <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg" onOpenAutoFocus={enfocarDialogo}>
          <DialogHeader>
            <DialogTitle className="text-lg">
              {accion ? ACCIONES.find((a) => a.valor === accion)?.titulo : "¿Qué pasó?"}
            </DialogTitle>
            <DialogDescription className="text-sm">
              {accion ? ACCIONES.find((a) => a.valor === accion)?.ayuda : "Elegí el movimiento y completá el monto."}
            </DialogDescription>
          </DialogHeader>

          {!accion ? (
            <ul className="divide-y overflow-hidden rounded-xl border">
              {ACCIONES.map((a) => {
                const Icono = a.icono;
                return (
                  <li key={a.valor}>
                    <button
                      type="button"
                      onClick={() => {
                        // Otro tipo de movimiento: es otro registro (clave nueva).
                        refMov.current = null;
                        setAccion(a.valor);
                        setCuenta(cuentaInicial(a.valor));
                        setError(null);
                      }}
                      className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    >
                      <Icono className="size-6 shrink-0 text-primary" strokeWidth={1.9} />
                      <span>
                        <span className="block text-base font-semibold">{a.titulo}</span>
                        <span className="block text-sm text-muted-foreground">{a.ayuda}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="space-y-5">
              {accion === "banco" ? (
                <div className="space-y-2">
                  <p className="text-base font-medium">¿Qué descontó el banco?</p>
                  <div className="flex flex-wrap gap-2">
                    {SUBTIPOS_BANCO.map((s) => (
                      <Opcion key={s.valor} activo={sub === s.valor} onClick={() => setSub(s.valor)}>
                        {s.label}
                      </Opcion>
                    ))}
                  </div>
                </div>
              ) : null}

              {accion !== "transferencia" ? (
              <div className="space-y-2">
                <p className="text-base font-medium">¿En qué moneda?</p>
                <div className="grid grid-cols-2 gap-2">
                  <Opcion activo={moneda === "ARS"} onClick={() => setMoneda("ARS")}>
                    Pesos
                  </Opcion>
                  <Opcion activo={moneda === "USD"} onClick={() => setMoneda("USD")}>
                    Dólares
                  </Opcion>
                </div>
              </div>
              ) : null}

              {accion === "transferencia" ? (
                <div className="space-y-2">
                  <p className="text-base font-medium">¿De dónde a dónde?</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Opcion
                      activo={cuentaEfectiva === "banco"}
                      onClick={() => setCuenta("banco")}
                      className="inline-flex items-center justify-center gap-2"
                    >
                      Banco <ArrowRight className="size-4" strokeWidth={2} aria-hidden /> Mercado Pago
                    </Opcion>
                    <Opcion
                      activo={cuentaEfectiva === "mercadopago"}
                      onClick={() => setCuenta("mercadopago")}
                      className="inline-flex items-center justify-center gap-2"
                    >
                      Mercado Pago <ArrowRight className="size-4" strokeWidth={2} aria-hidden /> Banco
                    </Opcion>
                  </div>
                </div>
              ) : accion === "deposito" ? (
                monedaEfectiva === "ARS" ? (
                  <div className="space-y-2">
                    <p className="text-base font-medium">¿Dónde lo depositaste?</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Opcion activo={destinoDeposito === "banco"} onClick={() => setDestinoDeposito("banco")}>
                        Banco
                      </Opcion>
                      <Opcion
                        activo={destinoDeposito === "mercadopago"}
                        onClick={() => setDestinoDeposito("mercadopago")}
                      >
                        Mercado Pago
                      </Opcion>
                    </div>
                  </div>
                ) : null
              ) : accion === "extraccion" ? (
                monedaEfectiva === "ARS" ? (
                  <div className="space-y-2">
                    <p className="text-base font-medium">¿De qué cuenta la sacaste?</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Opcion activo={cuentaEfectiva === "banco"} onClick={() => setCuenta("banco")}>
                        Banco
                      </Opcion>
                      <Opcion activo={cuentaEfectiva === "mercadopago"} onClick={() => setCuenta("mercadopago")}>
                        Mercado Pago
                      </Opcion>
                    </div>
                  </div>
                ) : null
              ) : (
                <div className="space-y-2">
                  <p className="text-base font-medium">¿En qué cuenta?</p>
                  {/* Mercado Pago es solo en pesos (0073). */}
                  <div className={cn("grid gap-2", monedaEfectiva === "ARS" ? "grid-cols-3" : "grid-cols-2")}>
                    {CUENTAS_MOV.filter((c) => monedaEfectiva === "ARS" || c.valor !== "mercadopago").map((c) => (
                      <Opcion
                        key={c.valor}
                        activo={cuentaEfectiva === c.valor}
                        onClick={() => setCuenta(c.valor)}
                        className="px-2"
                      >
                        {c.label}
                      </Opcion>
                    ))}
                  </div>
                </div>
              )}

              {accion === "ajuste" ? (
                <div className="space-y-2">
                  <p className="text-base font-medium">¿Sobra o falta plata?</p>
                  <div className="grid grid-cols-2 gap-2">
                    <Opcion activo={resta} onClick={() => setResta(true)}>
                      Falta (−)
                    </Opcion>
                    <Opcion activo={!resta} onClick={() => setResta(false)}>
                      Sobra (+)
                    </Opcion>
                  </div>
                </div>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor="mov-monto" className="text-base">
                  Monto
                </Label>
                <Input
                  id="mov-monto"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0"
                  value={monto}
                  onChange={(e) => {
                    setMonto(sanitizarMonto(e.target.value).slice(0, 15));
                    tocar();
                  }}
                  className="h-13 text-xl font-semibold tabular"
                />
                <p className="min-h-5 text-base font-semibold tabular text-muted-foreground">
                  {montoNum > 0 ? formatMoneda(montoNum, monedaEfectiva) : "Los centavos van con coma: 1234,50"}
                </p>
              </div>

              {accion === "deposito" ? (
                <div className="space-y-2 rounded-xl border p-3">
                  <p className="text-base font-medium">
                    ¿{destino === "mercadopago" ? "Mercado Pago" : "El banco"} cobró comisión por el depósito?
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <Opcion activo={!conComision} onClick={() => setConComision(false)}>
                      No
                    </Opcion>
                    <Opcion activo={conComision} onClick={() => setConComision(true)}>
                      Sí
                    </Opcion>
                  </div>
                  {conComision ? (
                    <div className="space-y-1 pt-1">
                      <Label htmlFor="mov-comision" className="text-sm">
                        ¿Cuánto cobró?
                      </Label>
                      <Input
                        id="mov-comision"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="0"
                        value={comision}
                        onChange={(e) => {
                          setComision(sanitizarMonto(e.target.value).slice(0, 15));
                          tocar();
                        }}
                        className="h-12 text-lg tabular"
                      />
                      {comisionNum > 0 ? (
                        <p className="text-sm font-medium tabular text-muted-foreground">
                          {formatMoneda(comisionNum, monedaEfectiva)}
                        </p>
                      ) : null}
                      {comisionNum > 0 && montoNum > 0 && comisionNum >= montoNum ? (
                        <p className="text-sm font-medium text-pendiente">
                          La comisión no puede ser mayor que el depósito.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="space-y-2">
                <p className="text-base font-medium">¿Qué día?</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Opcion activo={fecha === hoy} onClick={() => setFecha(hoy)}>
                    Hoy
                  </Opcion>
                  <Opcion activo={fecha === restarDia(hoy)} onClick={() => setFecha(restarDia(hoy))}>
                    Ayer
                  </Opcion>
                  <Label htmlFor="mov-fecha" className="sr-only">
                    Otro día
                  </Label>
                  <Input
                    id="mov-fecha"
                    type="date"
                    max={hoy}
                    value={fecha}
                    onChange={(e) => setFecha(e.target.value)}
                    className="h-12 w-auto text-base"
                  />
                </div>
                {!fechaValida ? (
                  <p className="text-sm font-medium text-pendiente">Elegí un día de hoy para atrás.</p>
                ) : null}
              </div>

              <div className="space-y-2">
                <Label htmlFor="mov-descripcion" className="text-base">
                  Descripción <span className="font-normal text-muted-foreground">(opcional)</span>
                </Label>
                <Input
                  id="mov-descripcion"
                  value={descripcion}
                  onChange={(e) => setDescripcion(e.target.value)}
                  placeholder={
                    tipo === "deposito" && destino === "mercadopago"
                      ? "Depósito de efectivo en Mercado Pago"
                      : tipo === "extraccion" && cuentaEfectiva === "mercadopago"
                        ? "Extracción de Mercado Pago"
                        : tipo
                          ? DESCRIPCION_TIPO[tipo]
                          : ""
                  }
                  className="h-12 text-base"
                  maxLength={200}
                />
              </div>

              {montoNum > 0 ? (
                <div className="rounded-xl bg-muted/60 px-4 py-3" aria-live="polite">
                  <p className="text-sm font-medium text-muted-foreground">Así quedan las cuentas</p>
                  <ul className="mt-1 space-y-1 text-base tabular">
                    {(["efectivo", "banco", "mercadopago"] as const).map((c) =>
                      antes[c] !== despues[c] ? (
                        <li key={c} className="flex flex-wrap items-center gap-x-2">
                          <span className="w-28 font-medium">{LABEL_CUENTA[c]}</span>
                          <span className="text-muted-foreground">{formatMoneda(antes[c], monedaEfectiva)}</span>
                          <ArrowRight className="size-4 text-muted-foreground" strokeWidth={2} />
                          <span className={cn("font-bold", despues[c] < antes[c] ? "text-pendiente" : "text-pagado")}>
                            {formatMoneda(despues[c], monedaEfectiva)}
                          </span>
                        </li>
                      ) : null
                    )}
                  </ul>
                </div>
              ) : null}

              <button
                type="button"
                onClick={() => {
                  refMov.current = null;
                  setAccion(null);
                  setError(null);
                }}
                className="min-h-11 text-sm font-medium text-primary hover:underline pointer-coarse:min-h-[44px]"
              >
                Elegir otro movimiento
              </button>
            </div>
          )}

          {error ? <AlertaError error={error} titulo="No se pudo registrar" /> : null}

          {accion ? (
            <DialogFooter className={PIE_DIALOGO_FIJO}>
              <Button
                size="lg"
                className="h-auto min-h-13 w-full py-2.5 text-base leading-snug font-semibold whitespace-normal"
                disabled={pendiente || !listo}
                onClick={guardar}
              >
                {pendiente ? <Spinner className="size-5" /> : null}
                {textoBoton}
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
