import { fechaLocal, formatARS, formatFecha, formatFechaLarga, type Moneda } from "@/lib/format";
import { formatUSD, type CotizacionElegida } from "@/lib/dolar";

/* Tipos y helpers de Gastos (client-safe). */

/** Una caja de administración donde se puede imputar un gasto (no validada). */
export type CajaElegible = {
  /** null = la caja de hoy todavía no existe: se abre al pagar (Administración y el Líder). */
  id: string | null;
  fecha: string;
  estado: "abierta" | "cerrada" | "nueva";
  /** Efectivo que tiene que tener ahora según el arqueo. null si no se pudo calcular. */
  efectivo: number | null;
};

/** De dónde sale la plata de un gasto (selector de origen). */
export type OrigenPago = {
  origen: "caja" | "tesoreria";
  /** Caja elegida (solo si origen = caja). */
  caja: CajaElegible | null;
  /** «mercadopago» (0073): transferencia desde la cuenta de Mercado Pago de Tesorería (pesos). */
  medio: "efectivo" | "transferencia" | "mercadopago";
  /** Fecha del pago desde Tesorería ("YYYY-MM-DD", no futura). */
  fecha: string;
  /** 0072: con qué se paga. Los dólares salen solo de Tesorería (efectivo o banco en US$). */
  moneda: Moneda;
  /**
   * Dólares que se entregan, tal como se tipearon (solo gasto en pesos pagado con dólares).
   * Vacío = los que valen los pesos del gasto a la cotización elegida.
   */
  usd: string;
  /** Cotización elegida (gasto en dólares, o gasto en pesos pagado con dólares). */
  cotizacion: CotizacionElegida;
};

/** Lo que hace falta de un gasto para pagarlo en dólares o para mostrarlo (0072). */
export type DolaresGasto = {
  /** En qué moneda es el gasto. */
  moneda: Moneda;
  /** Dólares del gasto (moneda USD) o los entregados al pagar con dólares. */
  montoUsd: number | null;
  cotizacion: number | null;
  cotizacionTipo: string | null;
  /** Se pagó con dólares de Tesorería. */
  pagoEnDolares: boolean;
};

export const SIN_DOLARES: DolaresGasto = {
  moneda: "ARS",
  montoUsd: null,
  cotizacion: null,
  cotizacionTipo: null,
  pagoEnDolares: false,
};

/** "US$ 500 ($ 852.500)" para un gasto en dólares; "$ 852.500" para uno en pesos. */
export function textoMontoGasto(monto: number, d: DolaresGasto | null | undefined): string {
  if (d && d.moneda === "USD" && d.montoUsd !== null) return `${formatUSD(d.montoUsd)} (${formatARS(monto)})`;
  return formatARS(monto);
}

/** Un gasto pendiente para elegir (pagar con un cheque, vincular, pagar desde Tesorería). */
export type GastoPendiente = {
  id: string;
  etiqueta: string;
  rubroCodigo: string | null;
  monto: number;
  vencimiento: string | null;
  periodo: string;
};

export type Rubro = {
  id: string;
  codigo: string;
  nombre: string;
  /** Cómo está configurado el rubro (0037): el gasto nuevo arranca con ese tipo. */
  tipo?: "fijo" | "variable";
};

/** Días entre dos fechas "YYYY-MM-DD" (b − a). */
export function diasEntre(a: string, b: string): number {
  return Math.round((fechaLocal(b).getTime() - fechaLocal(a).getTime()) / 86_400_000);
}

/** "Hoy" · "Ayer 27/09" · "Jue 25/09". */
export function diaCorto(fecha: string, hoy: string): string {
  const dif = diasEntre(fecha, hoy);
  const ddmm = formatFecha(fecha).slice(0, 5);
  if (dif === 0) return "Hoy";
  if (dif === 1) return `Ayer ${ddmm}`;
  const dia = formatFechaLarga(fecha).split(" ")[0] ?? "";
  return `${dia.charAt(0).toUpperCase()}${dia.slice(1, 3)} ${ddmm}`;
}

/** "de hoy" · "del 27/09" — para frases ("la caja de hoy", "la caja del 27/09"). */
export function delDia(fecha: string, hoy: string): string {
  return fecha === hoy ? "de hoy" : `del ${formatFecha(fecha).slice(0, 5)}`;
}

/** Chip de una caja: "Hoy · abierta", "Hoy · se abre al pagar", "Ayer 27/09 · cerrada". */
export function etiquetaCaja(c: CajaElegible, hoy: string): string {
  const estado =
    c.estado === "nueva" ? "se abre al pagar" : c.estado === "abierta" ? "abierta" : "cerrada";
  return `${diaCorto(c.fecha, hoy)} · ${estado}`;
}

/** Nombre visible de un gasto: la descripción o, si está vacía, el rubro (E3). */
export function etiquetaGasto(descripcion: string | null | undefined, rubroNombre: string | null | undefined): string {
  const d = descripcion?.trim();
  return d ? d : rubroNombre?.trim() || "Gasto";
}


export const LABEL_MEDIO_GASTO: Record<string, string> = {
  efectivo: "Efectivo",
  transferencia: "Banco",
  mercadopago: "Mercado Pago",
  cheque: "Cheque",
};
