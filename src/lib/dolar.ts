/* Dólares (0072): cotización, cuentas y textos. Client-safe: lo usan las pantallas y las acciones. */

import { formatARS, formatMoneda, parseMonto } from "@/lib/format";

/** De dónde salió la cotización de un gasto en dólares (columna gastos.cotizacion_tipo). */
export type TipoCotizacion = "blue_compra" | "blue_venta" | "oficial_compra" | "oficial_venta" | "manual";

export const TIPOS_COTIZACION = [
  "blue_compra",
  "blue_venta",
  "oficial_compra",
  "oficial_venta",
  "manual",
] as const satisfies readonly TipoCotizacion[];

export const LABEL_COTIZACION: Record<TipoCotizacion, string> = {
  blue_compra: "Blue compra",
  blue_venta: "Blue venta",
  oficial_compra: "Oficial compra",
  oficial_venta: "Oficial venta",
  manual: "Valor a mano",
};

export type Punta = { compra: number; venta: number };

/** Lo que devuelve /api/cotizacion-dolar. */
export type Cotizaciones = {
  blue: Punta | null;
  oficial: Punta | null;
  /** Cuándo la actualizó la fuente (ISO), si lo informa. */
  actualizado: string | null;
  /** DolarHoy; si no responde, DolarApi (que toma el blue de DolarHoy). */
  fuente: "DolarHoy" | "DolarApi";
  /** Cuándo la consultó el sistema (ISO). */
  consultado: string;
};

/** Cotización elegida para un pago: el tipo y su valor en pesos (0 = todavía sin elegir). */
export type CotizacionElegida = {
  tipo: TipoCotizacion | null;
  valor: number;
  /** Texto tipeado cuando el tipo es «manual». */
  manual: string;
};

export const SIN_COTIZACION: CotizacionElegida = { tipo: null, valor: 0, manual: "" };

/** Valor de un tipo de cotización en lo que trajo DolarHoy (null si no vino). */
export function valorDe(c: Cotizaciones | null, tipo: TipoCotizacion): number | null {
  if (!c || tipo === "manual") return null;
  const [casa, punta] = tipo.split("_") as ["blue" | "oficial", "compra" | "venta"];
  return c[casa]?.[punta] ?? null;
}

/**
 * La cotización que vale: la que eligió la persona o, si todavía no eligió, `porDefecto`
 * (blue venta, el «dólar de hoy» que se dice en la calle). Sin cotizaciones todavía, valor 0.
 */
export function resolverCotizacion(
  elegida: CotizacionElegida,
  datos: Cotizaciones | null,
  porDefecto: TipoCotizacion = "blue_venta"
): { tipo: TipoCotizacion; valor: number } {
  let tipo: TipoCotizacion = elegida.tipo ?? porDefecto;
  if (!elegida.tipo && datos && valorDe(datos, tipo) === null) {
    tipo = (["blue_venta", "oficial_venta"] as const).find((t) => valorDe(datos, t) !== null) ?? "manual";
  }
  if (tipo === "manual") return { tipo, valor: parseMonto(elegida.manual) };
  return { tipo, valor: valorDe(datos, tipo) ?? 0 };
}

/**
 * Pesos de unos dólares a una cotización, redondeado al centavo EXACTAMENTE como la base
 * (`round(monto_usd * cotizacion, 2)` del check gastos_dolares_coherente): en centavos enteros.
 */
export function pesosDeDolares(usd: number, cotizacion: number): number {
  const usdCent = Math.round(usd * 100);
  const cotCent = Math.round(cotizacion * 100);
  return Math.round((usdCent * cotCent) / 100) / 100;
}

/**
 * ¿Esos pesos son esos dólares a esa cotización, hasta el redondeo al centavo de los dos
 * números? Igual que el check gastos_dolares_coherente y pagar_gasto (0072).
 */
export function coinciden(pesos: number, usd: number, cotizacion: number): boolean {
  return Math.abs(pesos - usd * cotizacion) <= 0.005 * (usd + cotizacion) + 0.01;
}

/** ¿Es un tipo de cotización conocido? */
export function esTipoCotizacion(t: string | null | undefined): t is TipoCotizacion {
  return (TIPOS_COTIZACION as readonly string[]).includes(t ?? "");
}

/** Dólares que valen unos pesos a una cotización (al centavo). */
export function dolaresDePesos(pesos: number, cotizacion: number): number {
  if (!(cotizacion > 0)) return 0;
  return Math.round((pesos / cotizacion) * 100) / 100;
}

/** "US$ 1.500" (con centavos solo si los tiene). */
export function formatUSD(monto: number | string | null | undefined): string {
  return formatMoneda(monto, "USD");
}

/** "Blue venta $ 1.705" · "a $ 1.705 (a mano)". */
export function textoCotizacion(tipo: string | null | undefined, valor: number | null | undefined): string {
  const v = formatARS(valor ?? 0);
  if (!tipo || tipo === "manual") return `${v} por dólar`;
  return `${LABEL_COTIZACION[tipo as TipoCotizacion] ?? tipo} ${v}`;
}
