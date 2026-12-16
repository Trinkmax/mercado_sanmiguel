"use client";

import { formatARS } from "@/lib/format";
import { useCotizaciones } from "@/components/dolar/use-cotizaciones";

/**
 * «≈ $ 67.060.000 al blue venta de hoy»: cuánto valen unos dólares en pesos, solo para tener
 * idea (0072). No se suma a los pesos de la cooperativa.
 */
export function EquivalentePesos({ usd, className }: { usd: number; className?: string }) {
  const { datos } = useCotizaciones(usd !== 0);
  const venta = datos?.blue?.venta ?? null;
  if (usd === 0 || venta === null) return null;
  return (
    <p className={className}>
      ≈ {formatARS(Math.round(usd * venta))} al blue venta de hoy ({formatARS(venta)})
    </p>
  );
}
