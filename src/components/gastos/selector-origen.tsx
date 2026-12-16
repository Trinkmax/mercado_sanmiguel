"use client";

import { AlertTriangle, DollarSign, Landmark, Wallet } from "lucide-react";
import { formatARS, formatFecha } from "@/lib/format";
import { formatUSD } from "@/lib/dolar";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CajaRegistradora } from "@/components/shared/iconos";
import {
  delDia,
  diasEntre,
  etiquetaCaja,
  type CajaElegible,
  type DolaresGasto,
  type OrigenPago,
} from "@/components/gastos/tipos";
import {
  PagoEnDolares,
  calculoCompleto,
  cotizacionInicial,
  cuentaDolaresInicial,
  type CalculoDolares,
  type SaldosDolares,
} from "@/components/gastos/pago-en-dolares";

/** Chip grande de una opción (≥ 44 px). */
function Chip({
  activo,
  onClick,
  children,
  className,
  disabled,
  ...rest
}: {
  activo: boolean;
  onClick: () => void;
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
} & Omit<React.ComponentProps<"button">, "onClick">) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={activo}
      className={cn(
        "min-h-12 rounded-lg border px-4 py-2 text-left text-base font-medium transition-colors",
        "focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
        activo
          ? "border-primary bg-primary text-primary-foreground"
          : "border-input bg-card hover:bg-accent",
        disabled && "cursor-not-allowed opacity-50 hover:bg-card",
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** "YYYY-MM-DD" del día anterior. */
function restarDia(fecha: string): string {
  const [y, m, d] = fecha.split("-").map(Number);
  const f = new Date(y, m - 1, d - 1);
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}-${String(f.getDate()).padStart(2, "0")}`;
}

/** Origen por defecto al abrir el selector. */
export function origenInicial({
  cajas,
  preferirCaja,
  cajaPreseleccionadaId,
  hoy,
  gasto = null,
}: {
  cajas: CajaElegible[];
  preferirCaja: boolean;
  cajaPreseleccionadaId?: string | null;
  hoy: string;
  /** 0072: un gasto en dólares arranca pagándose con los dólares de Tesorería. */
  gasto?: DolaresGasto | null;
}): OrigenPago {
  const dolares = { usd: "", cotizacion: cotizacionInicial(gasto ?? { moneda: "ARS", montoUsd: null, cotizacion: null, cotizacionTipo: null, pagoEnDolares: false }) };
  if (gasto?.moneda === "USD") {
    return { origen: "tesoreria", caja: null, medio: "efectivo", fecha: hoy, moneda: "USD", ...dolares };
  }
  const preseleccionada = cajaPreseleccionadaId
    ? cajas.find((c) => c.id === cajaPreseleccionadaId) ?? null
    : null;
  if (preseleccionada) {
    return { origen: "caja", caja: preseleccionada, medio: "efectivo", fecha: hoy, moneda: "ARS", ...dolares };
  }
  const deHoy = cajas.find((c) => c.fecha === hoy) ?? null;
  if (preferirCaja && deHoy) {
    return { origen: "caja", caja: deHoy, medio: "efectivo", fecha: hoy, moneda: "ARS", ...dolares };
  }
  return {
    origen: "tesoreria",
    caja: null,
    medio: preferirCaja ? "efectivo" : "transferencia",
    fecha: hoy,
    moneda: "ARS",
    ...dolares,
  };
}

/**
 * Día en que arranca el saldo inicial de cada cuenta de Tesorería en pesos (null = sin cargar).
 * Un pago de antes de ese día se toma como ya descontado en el saldo y no baja la cuenta.
 */
export type InicioCuentas = {
  efectivo: string | null;
  banco: string | null;
  /** Cuenta de Mercado Pago (0073). */
  mercadopago?: string | null;
  /** Lo mismo para las cuentas en dólares (0072). */
  usd?: { efectivo: string | null; banco: string | null };
};

/** ¿El origen elegido está completo para pagar? */
export function origenCompleto(v: OrigenPago, hoy: string, calculo: CalculoDolares | null = null): boolean {
  if (!calculoCompleto(calculo)) return false;
  if (v.moneda === "USD" && v.origen !== "tesoreria") return false;
  if (v.origen === "caja") return v.caja !== null;
  return /^\d{4}-\d{2}-\d{2}$/.test(v.fecha) && v.fecha <= hoy;
}

/** Texto del botón de pago: "Pagar $ 50.000 con la caja del 27/09". */
export function textoBotonPago(
  v: OrigenPago,
  monto: number,
  hoy: string,
  calculo: CalculoDolares | null = null
): string {
  if (v.moneda === "USD" && calculo) {
    const cuanto = calculo.usd > 0 ? formatUSD(calculo.usd) : "con dólares";
    return `Pagar ${cuanto} desde Tesorería (${v.medio === "efectivo" ? "efectivo" : "banco"} en dólares)`;
  }
  // Un gasto en dólares pagado con pesos: los pesos que valen hoy.
  const pesos = calculo ? calculo.pesos : monto;
  if (v.origen === "caja" && v.caja) {
    return `Pagar ${formatARS(pesos)} con la caja ${delDia(v.caja.fecha, hoy)}`;
  }
  return `Pagar ${formatARS(pesos)} desde Tesorería (${
    v.medio === "efectivo" ? "efectivo" : v.medio === "mercadopago" ? "Mercado Pago" : "banco"
  })`;
}

/**
 * "¿De dónde sale la plata?" (E4): Caja del día (eligiendo el día; siempre
 * efectivo) o Tesorería (efectivo o banco, con fecha; lo pagado por banco se ve en la
 * caja de ese día para chequearlo, 0049). Muestra cómo queda la
 * caja y avisa si ya se cerró o si no alcanza.
 */
export function SelectorOrigen({
  valor,
  onCambiar,
  cajas,
  monto,
  hoy,
  idBase,
  inicioCuentas = null,
  dolares = null,
}: {
  valor: OrigenPago;
  onCambiar: (v: OrigenPago) => void;
  cajas: CajaElegible[];
  monto: number;
  hoy: string;
  idBase: string;
  inicioCuentas?: InicioCuentas | null;
  /**
   * 0072: pagar con dólares. `gasto` dice si el gasto es en dólares; `calculo` es la cuenta
   * (null si no toca dólares); `fijo`: la moneda y la cotización ya se eligieron al cargar.
   */
  dolares?: {
    gasto: DolaresGasto;
    calculo: CalculoDolares | null;
    saldos?: SaldosDolares | null;
    fijo?: boolean;
  } | null;
}) {
  const conDolares = valor.moneda === "USD";
  const hayCajas = cajas.length > 0;
  const caja = valor.origen === "caja" ? valor.caja : null;
  const efectivoAntes = caja?.efectivo ?? null;
  const efectivoDespues = efectivoAntes === null ? null : efectivoAntes - monto;
  // Si no alcanza, va solo el aviso rojo (que ya dice si la caja está cerrada), no los dos.
  const noAlcanza =
    caja !== null && caja.estado !== "nueva" && efectivoDespues !== null && efectivoDespues < 0;
  // 06/11/2026: los sueldos se pagaron por banco con fecha 02/11 y el saldo del banco arranca el
  // 03/11: el pago no se descontó. Se avisa antes de pagar.
  const inicios = conDolares ? inicioCuentas?.usd : inicioCuentas;
  const inicioCuenta =
    valor.origen !== "tesoreria"
      ? null
      : valor.medio === "efectivo"
        ? (inicios?.efectivo ?? null)
        : valor.medio === "mercadopago"
          ? (inicioCuentas?.mercadopago ?? null)
          : (inicios?.banco ?? null);
  const nombreCuenta =
    valor.medio === "mercadopago"
      ? "de Mercado Pago"
      : `${valor.medio === "efectivo" ? "del efectivo" : "del banco"}${conDolares ? " en dólares" : ""}`;
  const antesDelSaldo = inicioCuenta !== null && /^\d{4}-\d{2}-\d{2}$/.test(valor.fecha) && valor.fecha < inicioCuenta;

  const bloqueFecha = (
    <div className="space-y-2">
      <p className="text-base font-medium">¿Qué día se pagó?</p>
      <div className="flex flex-wrap items-center gap-2">
        <Chip activo={valor.fecha === hoy} onClick={() => onCambiar({ ...valor, fecha: hoy })}>
          Hoy
        </Chip>
        <Chip
          activo={diasEntre(valor.fecha, hoy) === 1}
          onClick={() => onCambiar({ ...valor, fecha: restarDia(hoy) })}
        >
          Ayer
        </Chip>
        <Label htmlFor={`${idBase}-fecha`} className="sr-only">
          Otro día
        </Label>
        <Input
          id={`${idBase}-fecha`}
          type="date"
          max={hoy}
          value={valor.fecha}
          onChange={(e) => onCambiar({ ...valor, fecha: e.target.value })}
          className="h-12 w-auto text-base"
        />
      </div>
      {valor.fecha > hoy ? (
        <p className="text-sm font-medium text-pendiente">La fecha de pago no puede ser futura.</p>
      ) : antesDelSaldo && inicioCuenta ? (
        <p className="flex items-start gap-2 rounded-lg border border-parcial/50 bg-parcial-suave px-3 py-2 text-sm font-medium">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-parcial" strokeWidth={2} />
          <span>
            Ojo: el saldo inicial {nombreCuenta} es al comenzar el{" "}
            {formatFecha(inicioCuenta)}. Un pago del {formatFecha(valor.fecha)} se toma como ya descontado en
            ese saldo y no baja la cuenta. Si la plata salió
            el {formatFecha(inicioCuenta)} o después, poné ese día.
          </span>
        </p>
      ) : valor.fecha !== hoy && diasEntre(valor.fecha, hoy) !== 1 && valor.fecha ? (
        <p className="text-sm text-muted-foreground">Se registra como pagado el {formatFecha(valor.fecha)}.</p>
      ) : null}
    </div>
  );

  // Un gasto en dólares pagado con pesos también necesita la cotización del día.
  const panelDolares = dolares?.calculo ? (
    <PagoEnDolares
      valor={valor}
      onCambiar={onCambiar}
      gasto={dolares.gasto}
      calculo={dolares.calculo}
      saldos={dolares.saldos}
      idBase={idBase}
      fijo={dolares.fijo}
    />
  ) : null;

  return (
    <div className="space-y-5">
      {dolares && !dolares.fijo ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-base font-medium">¿Con qué pagás?</legend>
          <div className="grid grid-cols-2 gap-2">
            <Chip
              activo={!conDolares}
              onClick={() => onCambiar({ ...valor, moneda: "ARS" })}
              className="text-center"
            >
              Pesos
            </Chip>
            <Chip
              activo={conDolares}
              onClick={() =>
                onCambiar({
                  ...valor,
                  moneda: "USD",
                  origen: "tesoreria",
                  caja: null,
                  // La cuenta con dólares (hoy casi todo está en efectivo).
                  medio: cuentaDolaresInicial(dolares.saldos),
                  fecha: valor.caja?.fecha ?? valor.fecha,
                })
              }
              className="inline-flex items-center justify-center gap-1.5"
            >
              <DollarSign className="size-4" strokeWidth={2.2} aria-hidden />
              Dólares
            </Chip>
          </div>
        </fieldset>
      ) : null}

      {conDolares ? (
        <div className="space-y-5">
          <div className="space-y-2">
            <p className="text-base font-medium">¿De qué dólares salen?</p>
            <div className="grid grid-cols-2 gap-2">
              {(["efectivo", "transferencia"] as const).map((m) => {
                const saldo = dolares?.saldos ? dolares.saldos[m === "efectivo" ? "efectivo" : "banco"] : null;
                const activo = valor.medio === m;
                return (
                  <Chip
                    key={m}
                    activo={activo}
                    onClick={() => onCambiar({ ...valor, medio: m })}
                    className="flex flex-col items-start gap-0"
                  >
                    <span>{m === "efectivo" ? "Efectivo en dólares" : "Banco en dólares"}</span>
                    {saldo !== null ? (
                      <span
                        className={cn(
                          "text-sm font-normal tabular",
                          activo ? "text-primary-foreground/85" : "text-muted-foreground"
                        )}
                      >
                        hay {formatUSD(saldo)}
                      </span>
                    ) : null}
                  </Chip>
                );
              })}
            </div>
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Landmark className="mt-0.5 size-4 shrink-0" strokeWidth={1.9} />
              Los dólares salen de Tesorería, nunca de la caja del día (que es en pesos).
            </p>
          </div>
          {panelDolares}
          {bloqueFecha}
        </div>
      ) : (
        <>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-base font-medium">¿De dónde sale la plata?</legend>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                aria-pressed={valor.origen === "caja"}
                disabled={!hayCajas}
                onClick={() =>
                  onCambiar({
                    ...valor,
                    origen: "caja",
                    medio: "efectivo",
                    caja: valor.caja ?? cajas.find((c) => c.fecha === hoy) ?? cajas[0] ?? null,
                  })
                }
                className={cn(
                  "flex min-h-24 flex-col items-start gap-1.5 rounded-xl border-2 p-4 text-left transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
                  valor.origen === "caja"
                    ? "border-primary bg-accent"
                    : "border-input bg-card hover:bg-accent/60",
                  !hayCajas && "cursor-not-allowed opacity-50 hover:bg-card"
                )}
              >
                <CajaRegistradora className="size-7 text-primary" strokeWidth={1.9} />
                <span className="text-base font-semibold">Caja del día</span>
                <span className="text-sm text-muted-foreground">
                  {hayCajas ? "Efectivo del cajón de Administración" : "No hay cajas sin validar"}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={valor.origen === "tesoreria"}
                onClick={() =>
                  onCambiar({ ...valor, origen: "tesoreria", caja: null, fecha: valor.caja?.fecha ?? valor.fecha })
                }
                className={cn(
                  "flex min-h-24 flex-col items-start gap-1.5 rounded-xl border-2 p-4 text-left transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
                  valor.origen === "tesoreria"
                    ? "border-primary bg-accent"
                    : "border-input bg-card hover:bg-accent/60"
                )}
              >
                <Landmark className="size-7 text-primary" strokeWidth={1.9} />
                <span className="text-base font-semibold">Tesorería</span>
                <span className="text-sm text-muted-foreground">Efectivo, banco o Mercado Pago</span>
              </button>
            </div>
          </fieldset>

          {valor.origen === "caja" ? (
            <div className="space-y-3">
              <p className="text-base font-medium">¿De qué día es la caja?</p>
              <div className="flex flex-wrap gap-2">
                {cajas.map((c) => {
                  const activo = caja?.fecha === c.fecha && caja?.id === c.id;
                  return (
                    <Chip
                      key={c.id ?? "nueva"}
                      activo={activo}
                      onClick={() => onCambiar({ ...valor, caja: c, medio: "efectivo" })}
                      className="flex flex-col items-start gap-0"
                    >
                      <span>{etiquetaCaja(c, hoy)}</span>
                      <span
                        className={cn(
                          "text-sm font-normal tabular",
                          activo ? "text-primary-foreground/85" : "text-muted-foreground"
                        )}
                      >
                        {c.estado === "nueva"
                          ? "todavía sin movimientos"
                          : c.efectivo === null
                            ? "efectivo sin calcular"
                            : `tiene ${formatARS(c.efectivo)}`}
                      </span>
                    </Chip>
                  );
                })}
              </div>

              {caja ? (
                <div className="space-y-2">
                  {efectivoAntes !== null && caja.estado !== "nueva" ? (
                    <p className="rounded-lg bg-muted/60 px-4 py-3 text-base tabular">
                      Tiene {formatARS(efectivoAntes)} − este gasto {formatARS(monto)} ={" "}
                      <strong className={cn(efectivoDespues !== null && efectivoDespues < 0 && "text-pendiente")}>
                        queda {formatARS(efectivoDespues ?? 0)}
                      </strong>
                    </p>
                  ) : caja.estado === "nueva" ? (
                    <p className="rounded-lg bg-muted/60 px-4 py-3 text-base">
                      La caja de hoy se abre con este pago y arranca debiendo {formatARS(monto)} en efectivo
                      hasta que entren cobros.
                    </p>
                  ) : null}
                  {caja.estado === "cerrada" && !noAlcanza ? (
                    <p className="flex gap-2 rounded-lg bg-parcial-suave px-4 py-3 text-sm font-medium text-parcial">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2} />
                      <span>
                        Esa caja ya se cerró
                        {efectivoAntes !== null
                          ? `: su arqueo baja de ${formatARS(efectivoAntes)} a ${formatARS(efectivoDespues ?? 0)}`
                          : ""}{" "}
                        y queda anotado en su historial.
                      </span>
                    </p>
                  ) : null}
                  {noAlcanza ? (
                    <p className="flex gap-2 rounded-lg bg-pendiente-suave px-4 py-3 text-sm font-medium text-pendiente">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2} />
                      <span>
                        {caja.estado === "cerrada" ? "Esa caja ya se cerró y tiene" : "La caja tiene"}{" "}
                        {formatARS(efectivoAntes ?? 0)} en efectivo: no alcanza para este gasto. Elegí
                        otro día o pagalo desde Tesorería.
                      </span>
                    </p>
                  ) : null}
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Wallet className="size-4" strokeWidth={1.9} />
                    De la caja sale siempre efectivo, con la fecha de esa caja.
                  </p>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="space-y-5">
              <div className="space-y-2">
                <p className="text-base font-medium">¿De qué cuenta sale?</p>
                {/* 0073: Mercado Pago es una cuenta más de Tesorería, como el banco (solo pesos). */}
                <div className="grid grid-cols-3 gap-2">
                  <Chip
                    activo={valor.medio === "efectivo"}
                    onClick={() => onCambiar({ ...valor, medio: "efectivo" })}
                    className="text-center"
                  >
                    Efectivo
                  </Chip>
                  <Chip
                    activo={valor.medio === "transferencia"}
                    onClick={() => onCambiar({ ...valor, medio: "transferencia" })}
                    className="text-center"
                  >
                    Banco
                  </Chip>
                  <Chip
                    activo={valor.medio === "mercadopago"}
                    onClick={() => onCambiar({ ...valor, medio: "mercadopago" })}
                    className="text-center"
                  >
                    Mercado Pago
                  </Chip>
                </div>
                {valor.medio !== "efectivo" ? (
                  <p className="flex items-start gap-2 text-sm text-muted-foreground">
                    <Landmark className="mt-0.5 size-4 shrink-0" strokeWidth={1.9} />
                    Aparece en la caja de ese día, en «Transferencias», para que Tesorería lo chequee con{" "}
                    {valor.medio === "mercadopago" ? "el resumen de Mercado Pago" : "el banco"}.
                  </p>
                ) : null}
              </div>
              {bloqueFecha}
            </div>
          )}
          {panelDolares}
        </>
      )}
    </div>
  );
}
