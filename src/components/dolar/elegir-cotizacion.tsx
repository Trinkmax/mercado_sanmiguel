"use client";

import { Check, RefreshCw, TriangleAlert } from "lucide-react";
import { formatARS, formatFechaHora, sanitizarMonto } from "@/lib/format";
import {
  resolverCotizacion,
  valorDe,
  type CotizacionElegida,
  type TipoCotizacion,
} from "@/lib/dolar";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { cargarCotizaciones, useCotizaciones } from "@/components/dolar/use-cotizaciones";

/** "hace un momento" · "hoy 15:16" · "14/12 18:02" */
function cuando(iso: string | null): string | null {
  if (!iso) return null;
  const f = new Date(iso);
  if (Number.isNaN(f.getTime())) return null;
  const min = Math.round((Date.now() - f.getTime()) / 60_000);
  if (min >= 0 && min < 2) return "hace un momento";
  if (min >= 0 && min < 60) return `hace ${min} min`;
  return formatFechaHora(iso);
}

function Precio({
  etiqueta,
  valor,
  activo,
  onClick,
  disabled,
}: {
  etiqueta: string;
  valor: number | null;
  activo: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={activo}
      disabled={disabled || valor === null}
      onClick={onClick}
      className={cn(
        "relative flex min-h-16 flex-col items-start justify-center rounded-lg border px-3 py-2 text-left transition-colors",
        "focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
        activo
          ? "border-primary bg-primary text-primary-foreground shadow-sm"
          : "border-input bg-card hover:border-primary/50 hover:bg-accent",
        (disabled || valor === null) && "cursor-not-allowed opacity-50 hover:border-input hover:bg-card"
      )}
    >
      <span className={cn("text-xs font-medium", activo ? "text-primary-foreground/85" : "text-muted-foreground")}>
        {etiqueta}
      </span>
      <span className="text-lg leading-tight font-bold tabular">{valor === null ? "—" : formatARS(valor)}</span>
      {activo ? <Check className="absolute top-2 right-2 size-4" strokeWidth={2.5} aria-hidden /> : null}
    </button>
  );
}

/**
 * «¿A cuánto se toma el dólar?» (0072): blue y oficial de DolarHoy, compra y venta, o un valor
 * escrito a mano (lo que se pagó de verdad en la casa de cambio). Sin elegir, vale blue venta.
 */
export function ElegirCotizacion({
  valor,
  onCambiar,
  idBase,
  porDefecto = "blue_venta",
  nota,
}: {
  valor: CotizacionElegida;
  onCambiar: (v: CotizacionElegida) => void;
  idBase: string;
  porDefecto?: TipoCotizacion;
  /** Línea de ayuda debajo (por ejemplo, con qué cotización se cargó el gasto). */
  nota?: React.ReactNode;
}) {
  const { datos, cargando, error } = useCotizaciones(true);
  const efectiva = resolverCotizacion(valor, datos, porDefecto);
  const sinDatos = !datos;
  const elegir = (tipo: TipoCotizacion) => onCambiar({ ...valor, tipo, valor: valorDe(datos, tipo) ?? 0 });
  const actualizado = cuando(datos?.actualizado ?? null);

  const casas = [
    { nombre: "Dólar blue", compra: "blue_compra", venta: "blue_venta", punta: datos?.blue ?? null },
    { nombre: "Dólar oficial", compra: "oficial_compra", venta: "oficial_venta", punta: datos?.oficial ?? null },
  ] as const;

  return (
    <div className="space-y-3" role="group" aria-labelledby={`${idBase}-cot-titulo`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p id={`${idBase}-cot-titulo`} className="text-base font-medium">
          ¿A cuánto se toma el dólar?
        </p>
        <button
          type="button"
          onClick={() => void cargarCotizaciones(true)}
          disabled={cargando}
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary hover:underline disabled:opacity-60 pointer-coarse:min-h-[44px]"
        >
          {cargando ? <Spinner className="size-4" /> : <RefreshCw className="size-4" strokeWidth={2} />}
          {cargando ? "Trayendo de DolarHoy…" : "Actualizar"}
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Cotización del dólar">
        {casas.map((c) => (
          <div key={c.nombre} className="rounded-xl border bg-muted/30 p-2.5">
            <p className="px-0.5 pb-2 text-sm font-semibold">{c.nombre}</p>
            <div className="grid grid-cols-2 gap-2">
              <Precio
                etiqueta="Compra"
                valor={c.punta?.compra ?? null}
                activo={efectiva.tipo === c.compra && !sinDatos}
                onClick={() => elegir(c.compra)}
                disabled={sinDatos}
              />
              <Precio
                etiqueta="Venta"
                valor={c.punta?.venta ?? null}
                activo={efectiva.tipo === c.venta && !sinDatos}
                onClick={() => elegir(c.venta)}
                disabled={sinDatos}
              />
            </div>
          </div>
        ))}
      </div>

      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2.5 transition-colors",
          efectiva.tipo === "manual" ? "border-primary bg-accent" : "bg-card"
        )}
      >
        <Label htmlFor={`${idBase}-cot-manual`} className="text-sm font-medium">
          Otro valor
        </Label>
        <div className="relative min-w-36 flex-1">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-base text-muted-foreground">
            $
          </span>
          <Input
            id={`${idBase}-cot-manual`}
            inputMode="decimal"
            autoComplete="off"
            placeholder="el que acordaste, por ejemplo 1.700"
            value={valor.manual}
            onFocus={() => {
              if (efectiva.tipo !== "manual" && valor.manual) onCambiar({ ...valor, tipo: "manual" });
            }}
            onChange={(e) => {
              const manual = sanitizarMonto(e.target.value).slice(0, 12);
              onCambiar({ tipo: manual ? "manual" : valor.tipo === "manual" ? null : valor.tipo, valor: 0, manual });
            }}
            className="h-11 pl-7 text-base tabular"
          />
        </div>
      </div>

      {error && sinDatos ? (
        <p className="flex items-start gap-2 rounded-lg bg-parcial-suave px-3 py-2 text-sm font-medium text-parcial">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={2} />
          <span>{error}</span>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {sinDatos
            ? "Trayendo la cotización de DolarHoy…"
            : `${datos.fuente === "DolarHoy" ? "DolarHoy" : "DolarApi (DolarHoy no respondió)"}${
                actualizado ? ` · actualizado ${actualizado}` : ""
              }`}
          {error && !sinDatos ? ` · ${error}` : ""}
        </p>
      )}
      {nota ? <div className="text-sm text-muted-foreground">{nota}</div> : null}
    </div>
  );
}
