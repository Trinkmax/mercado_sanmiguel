"use client";

import { ArrowRight, TriangleAlert } from "lucide-react";
import { formatARS, montoATexto, parseMonto, sanitizarMonto } from "@/lib/format";
import {
  LABEL_COTIZACION,
  SIN_COTIZACION,
  coinciden,
  dolaresDePesos,
  esTipoCotizacion,
  formatUSD,
  pesosDeDolares,
  resolverCotizacion,
  type CotizacionElegida,
  type Cotizaciones,
  type TipoCotizacion,
} from "@/lib/dolar";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ElegirCotizacion } from "@/components/dolar/elegir-cotizacion";
import type { DolaresGasto, OrigenPago } from "@/components/gastos/tipos";

/** Saldos de dólares de Tesorería, para «así quedan» (solo si quien paga los ve). */
export type SaldosDolares = { efectivo: number; banco: number };

/** La cuenta de un pago que toca dólares (0072). */
export type CalculoDolares = {
  /** Dólares que salen (pago con dólares) o que vale el gasto (gasto en dólares). */
  usd: number;
  /** Pesos por dólar que se mandan a la base. */
  cotizacion: number;
  tipo: TipoCotizacion;
  /** Pesos del gasto después del pago. */
  pesos: number;
  /** Los dólares salieron de la cuenta (la persona no los escribió). */
  usdCalculado: boolean;
  /** Se entregaron otros dólares: la cotización es la que resulta (pesos ÷ dólares). */
  cotizacionResultante: boolean;
  /** La cotización elegida en DolarHoy (o a mano), para compararla con la que resulta. */
  cotizacionElegida: number;
  tipoElegido: TipoCotizacion;
};

/** Cuenta de dólares con que arranca un pago: la que tiene más (sin saldos, el efectivo). */
export function cuentaDolaresInicial(saldos: SaldosDolares | null | undefined): "efectivo" | "transferencia" {
  return saldos && saldos.banco > saldos.efectivo ? "transferencia" : "efectivo";
}

/** ¿Este pago necesita dólares o cotización? (gasto en dólares, o pagado con dólares). */
export function tocaDolares(v: OrigenPago, gasto: DolaresGasto): boolean {
  return gasto.moneda === "USD" || v.moneda === "USD";
}

/** Cotización con que arranca: la que se usó al cargar el gasto, o blue venta. */
export function cotizacionInicial(gasto: DolaresGasto): CotizacionElegida {
  if (gasto.moneda !== "USD" || !esTipoCotizacion(gasto.cotizacionTipo)) return SIN_COTIZACION;
  if (gasto.cotizacionTipo === "manual") {
    return { tipo: "manual", valor: gasto.cotizacion ?? 0, manual: montoATexto(gasto.cotizacion ?? 0) };
  }
  return { tipo: gasto.cotizacionTipo, valor: 0, manual: "" };
}

/**
 * Dólares, cotización y pesos de un pago (null si no toca dólares). Las reglas son las de
 * pagar_gasto: un gasto en pesos no cambia sus pesos; uno en dólares los recalcula.
 */
export function calcularDolares(
  v: OrigenPago,
  datos: Cotizaciones | null,
  montoPesos: number,
  gasto: DolaresGasto
): CalculoDolares | null {
  if (!tocaDolares(v, gasto)) return null;
  const elegida = resolverCotizacion(v.cotizacion, datos);
  const base = { cotizacionElegida: elegida.valor, tipoElegido: elegida.tipo };
  if (gasto.moneda === "USD") {
    const usd = gasto.montoUsd ?? 0;
    return {
      ...base,
      usd,
      cotizacion: elegida.valor,
      tipo: elegida.tipo,
      pesos: elegida.valor > 0 ? pesosDeDolares(usd, elegida.valor) : 0,
      usdCalculado: false,
      cotizacionResultante: false,
    };
  }
  const tipeado = parseMonto(v.usd);
  if (tipeado > 0) {
    if (elegida.valor > 0 && coinciden(montoPesos, tipeado, elegida.valor)) {
      return { ...base, usd: tipeado, cotizacion: elegida.valor, tipo: elegida.tipo, pesos: montoPesos, usdCalculado: false, cotizacionResultante: false };
    }
    return {
      ...base,
      usd: tipeado,
      cotizacion: Math.round((montoPesos / tipeado) * 100) / 100,
      tipo: "manual",
      pesos: montoPesos,
      usdCalculado: false,
      cotizacionResultante: true,
    };
  }
  return {
    ...base,
    usd: dolaresDePesos(montoPesos, elegida.valor),
    cotizacion: elegida.valor,
    tipo: elegida.tipo,
    pesos: montoPesos,
    usdCalculado: true,
    cotizacionResultante: false,
  };
}

/** ¿La cuenta en dólares está completa para pagar? */
export function calculoCompleto(c: CalculoDolares | null): boolean {
  return c === null || (c.usd > 0 && c.cotizacion > 0 && c.pesos > 0);
}

/** Un término de la cuenta: el número y qué es. En el celular, renglón; desde 640 px, columna. */
function Termino({
  operador,
  valor,
  etiqueta,
  alinear = "start",
  tenue = false,
}: {
  operador?: string;
  valor: string;
  etiqueta: string;
  alinear?: "start" | "center" | "end";
  tenue?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-3 sm:block",
        alinear === "center" && "sm:text-center",
        alinear === "end" && "sm:text-right"
      )}
    >
      <p className={cn("text-lg leading-tight font-bold tabular sm:text-xl", tenue && "font-semibold text-muted-foreground")}>
        {operador ? (
          <span aria-hidden className="mr-1 font-semibold text-muted-foreground">
            {operador}
          </span>
        ) : null}
        {valor}
      </p>
      <p
        className={cn(
          "text-right text-xs text-muted-foreground",
          alinear === "start" && "sm:text-left",
          alinear === "center" && "sm:text-center"
        )}
      >
        {etiqueta}
      </p>
    </div>
  );
}

/** US$ × cotización = pesos, en grande: la cuenta que se va a guardar. */
function Cuenta({ c, gasto, pagaConDolares }: { c: CalculoDolares; gasto: DolaresGasto; pagaConDolares: boolean }) {
  const etiquetaCot = c.cotizacionResultante ? "te lo toman a" : LABEL_COTIZACION[c.tipo].toLowerCase();
  const etiquetaPesos =
    gasto.moneda === "USD" ? (pagaConDolares ? "suma en el mes" : "pagás en pesos") : "el gasto (no cambia)";
  return (
    <div
      className="grid gap-y-1.5 rounded-xl border-2 border-primary/25 bg-primary/[0.04] px-4 py-3 sm:grid-cols-3 sm:gap-x-3"
      aria-live="polite"
    >
      <Termino
        valor={c.usd > 0 ? formatUSD(c.usd) : "US$ —"}
        etiqueta={pagaConDolares ? "salen de Tesorería" : "el gasto"}
      />
      <Termino
        operador="×"
        valor={c.cotizacion > 0 ? formatARS(c.cotizacion) : "$ —"}
        etiqueta={etiquetaCot}
        alinear="center"
        tenue
      />
      <Termino
        operador="="
        valor={c.pesos > 0 ? formatARS(c.pesos) : "$ —"}
        etiqueta={etiquetaPesos}
        alinear="end"
      />
    </div>
  );
}

/**
 * Lo que se ve al pagar con dólares (o un gasto en dólares): la cotización de DolarHoy, cuántos
 * dólares se entregan y la cuenta en grande. `fijo`: la cotización ya se eligió al cargar.
 */
export function PagoEnDolares({
  valor,
  onCambiar,
  gasto,
  calculo,
  saldos,
  idBase,
  fijo = false,
}: {
  valor: OrigenPago;
  onCambiar: (v: OrigenPago) => void;
  gasto: DolaresGasto;
  calculo: CalculoDolares;
  saldos?: SaldosDolares | null;
  idBase: string;
  fijo?: boolean;
}) {
  const pagaConDolares = valor.moneda === "USD";
  const cuenta = valor.medio === "efectivo" ? "efectivo" : "banco";
  const antes = saldos ? saldos[cuenta] : null;
  const despues = antes === null ? null : Math.round((antes - calculo.usd) * 100) / 100;

  return (
    <div className="space-y-4">
      {!fijo ? (
        <ElegirCotizacion
          valor={valor.cotizacion}
          onCambiar={(c) => onCambiar({ ...valor, cotizacion: c })}
          idBase={idBase}
          nota={
            gasto.moneda === "USD" && gasto.cotizacion ? (
              <>
                Se cargó con el dólar a {formatARS(gasto.cotizacion)}. Al pagar, los pesos se calculan con la de hoy.
              </>
            ) : null
          }
        />
      ) : null}

      {gasto.moneda === "ARS" && pagaConDolares ? (
        <div className="space-y-2">
          <Label htmlFor={`${idBase}-usd`} className="text-base">
            ¿Cuántos dólares entregás?
          </Label>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-base font-semibold text-muted-foreground">
              US$
            </span>
            <Input
              id={`${idBase}-usd`}
              inputMode="decimal"
              autoComplete="off"
              placeholder={calculo.usdCalculado && calculo.usd > 0 ? montoATexto(calculo.usd) : "0"}
              value={valor.usd}
              onChange={(e) => onCambiar({ ...valor, usd: sanitizarMonto(e.target.value).slice(0, 13) })}
              className="h-13 pl-12 text-xl font-semibold tabular"
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {calculo.cotizacionResultante ? (
              <>
                Con {formatUSD(calculo.usd)} por {formatARS(calculo.pesos)}, el dólar queda a{" "}
                <strong className="text-foreground">{formatARS(calculo.cotizacion)}</strong>
                {calculo.cotizacionElegida > 0
                  ? ` (${LABEL_COTIZACION[calculo.tipoElegido].toLowerCase()} está a ${formatARS(calculo.cotizacionElegida)})`
                  : ""}
                . El gasto sigue en {formatARS(calculo.pesos)}.
              </>
            ) : calculo.usdCalculado ? (
              calculo.usd > 0 ? (
                <>
                  Son {formatUSD(calculo.usd)}. Si entregaste otra cantidad, escribila: el gasto sigue en{" "}
                  {formatARS(calculo.pesos)} y queda anotado a cuánto te tomaron el dólar.
                </>
              ) : (
                "Elegí la cotización o escribí los dólares."
              )
            ) : (
              <>Justo lo que vale el gasto a esa cotización.</>
            )}
          </p>
        </div>
      ) : null}

      <Cuenta c={calculo} gasto={gasto} pagaConDolares={pagaConDolares} />

      {pagaConDolares && antes !== null && despues !== null && calculo.usd > 0 ? (
        <div className="rounded-lg bg-muted/60 px-4 py-3 text-base tabular">
          <p className="text-sm font-medium text-muted-foreground">
            {cuenta === "efectivo" ? "Dólares en efectivo" : "Dólares en el banco"} de Tesorería
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2">
            <span className="text-muted-foreground">{formatUSD(antes)}</span>
            <ArrowRight className="size-4 text-muted-foreground" strokeWidth={2} aria-hidden />
            <strong className={cn(despues < 0 ? "text-pendiente" : "text-foreground")}>{formatUSD(despues)}</strong>
          </p>
          {despues < 0 ? (
            <p className="mt-1.5 flex items-start gap-1.5 text-sm font-medium text-pendiente">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={2} />
              No alcanzan: Tesorería tiene {formatUSD(antes)}
              {cuenta === "efectivo" ? " en efectivo" : " en el banco"}. Revisá la cuenta o el saldo inicial.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
