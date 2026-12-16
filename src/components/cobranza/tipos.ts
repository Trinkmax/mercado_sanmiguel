import { uuidV4 } from "@/lib/utils";
/**
 * Tipos y helpers del cobro compartidos por FormCobro, CobroAmbulante y sus piezas.
 * Client-safe (sin datos): los números "de negocio" los calcula la base.
 */
import { Banknote, FileText, Landmark, Smartphone, type LucideIcon } from "lucide-react";
import {
  DIAS_SEMANA,
  fechaLocal,
  formatFecha,
  hoyISO,
  montoATexto,
  parseMonto,
  redondear2,
  sanitizarMonto,
} from "@/lib/format";
import type { MedioPago as MedioBase } from "@/lib/actions/cobranza";
import { TAMANO_MAX_SUBIDA } from "@/lib/storage";

/**
 * Forma de pago en pantalla. «Mercado Pago» (0073) es una transferencia a la cuenta de Mercado
 * Pago de la cooperativa: lleva titular y comprobante como cualquier transferencia, y en la base
 * queda como medio «transferencia» con la marca de Mercado Pago.
 */
export type MedioPago = MedioBase | "mercadopago";

export const MEDIOS: { valor: MedioPago; label: string; Icono: LucideIcon }[] = [
  { valor: "efectivo", label: "Efectivo", Icono: Banknote },
  { valor: "transferencia", label: "Transferencia", Icono: Landmark },
  { valor: "mercadopago", label: "Mercado Pago", Icono: Smartphone },
  { valor: "cheque", label: "Cheque", Icono: FileText },
];

export const LABEL_MEDIO: Record<MedioPago, string> = {
  efectivo: "Efectivo",
  transferencia: "Transferencia",
  mercadopago: "Mercado Pago",
  cheque: "Cheque",
};

export const ICONO_MEDIO: Record<MedioPago, LucideIcon> = {
  efectivo: Banknote,
  transferencia: Landmark,
  mercadopago: Smartphone,
  cheque: FileText,
};

/** Transferencia al banco o a Mercado Pago: las dos llevan titular y comprobante. */
export function esTransferencia(m: MedioPago): m is "transferencia" | "mercadopago" {
  return m === "transferencia" || m === "mercadopago";
}

export const ACCEPT_COMPROBANTE = "image/*,application/pdf";
/**
 * Tope de los comprobantes de UN cobro (todos juntos). En producción (Vercel) un pedido no
 * puede pasar de 4,5 MB: si pasa, el servidor lo corta y la pantalla diría "Se cortó la
 * conexión", y el operador reintentaría creyendo que es el wifi. Las fotos ya se achican a
 * ~400 KB (comprimirImagen); lo que puede pasarse es un PDF o una foto que no se pudo achicar.
 * Es el mismo tope de todo el sistema (TAMANO_MAX_SUBIDA, en @/lib/storage).
 */
export const MAX_COMPROBANTE = TAMANO_MAX_SUBIDA;
export const MENSAJE_COMPROBANTE_PESADO =
  "El archivo pesa más de 4 MB y no se puede subir. Si es un PDF, mandá una captura de pantalla (foto) del comprobante. También podés cobrar sin la foto.";

// Montos tipeados: viven en @/lib/format (los usan también Gastos y Tesorería).
export { parseMonto, sanitizarMonto, montoATexto, redondear2 };

const MILES = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 });

/**
 * Número → texto del campo CON puntos de miles: "2.332.000", "1.234,5". 0 → "".
 * parseMonto lo lee igual (punto seguido de 3 cifras = miles; la coma, decimales). Se usa al
 * completar el monto con un botón ("Cobrar todo", "El resto") y al salir del campo: así nadie
 * tiene que contar los ceros de "2332000".
 */
export function montoConMiles(n: number): string {
  if (!(n > 0)) return "";
  return MILES.format(redondear2(n));
}

/** "YYYY-MM-DD" + n días (huso de negocio: las fechas son puras, sin hora). */
export function sumarDias(iso: string, dias: number): string {
  const d = fechaLocal(iso);
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Días entre dos fechas "YYYY-MM-DD" (b − a). */
export function diasEntre(a: string, b: string): number {
  return Math.round((fechaLocal(b).getTime() - fechaLocal(a).getTime()) / 86_400_000);
}

/** "Mié" de una fecha "YYYY-MM-DD" (DIAS_SEMANA es ISO: 1 = lunes). */
export function diaSemanaCorto(iso: string): string {
  const js = fechaLocal(iso).getDay(); // 0 = domingo
  const isoDia = js === 0 ? 7 : js;
  return DIAS_SEMANA.find((d) => d.valor === isoDia)?.corto ?? "";
}

/** "30/09" */
export function diaMes(iso: string): string {
  return formatFecha(iso).slice(0, 5);
}

/** "mié 30/09" (en minúscula, para dentro de una frase). */
export function diaCorto(iso: string): string {
  return `${diaSemanaCorto(iso).toLowerCase()} ${diaMes(iso)}`;
}

/** "hoy" · "ayer" · "mañana" · "mié 30/09" */
export function diaRelativo(iso: string): string {
  const d = diasEntre(hoyISO(), iso);
  if (d === 0) return "hoy";
  if (d === -1) return "ayer";
  if (d === 1) return "mañana";
  return diaCorto(iso);
}

const PLURAL_LUGAR: Record<string, string> = {
  Puesto: "Puestos",
  Local: "Locales",
  Contéiner: "Contéiners",
  Bar: "Bares",
};

/**
 * "Puesto 46", "Puesto 48", "Local 3" → "Puestos 46 · 48 · Local 3": el mismo nombre no se
 * repite en cada número (así lo escribe también la lista de Clientes).
 */
export function resumirLugares(lugares: string[]): string {
  const grupos: { nombre: string; numeros: string[] }[] = [];
  for (const lugar of lugares) {
    const m = /^(.+?) (\S+)$/.exec(lugar.trim());
    if (!m) {
      grupos.push({ nombre: lugar.trim(), numeros: [] });
      continue;
    }
    const grupo = grupos.find((g) => g.nombre === m[1] && g.numeros.length > 0);
    if (grupo) grupo.numeros.push(m[2]);
    else grupos.push({ nombre: m[1], numeros: [m[2]] });
  }
  return grupos
    .map((g) =>
      g.numeros.length === 0
        ? g.nombre
        : `${g.numeros.length > 1 ? (PLURAL_LUGAR[g.nombre] ?? g.nombre) : g.nombre} ${g.numeros.join(" · ")}`
    )
    .join(" · ");
}

/** "20123456783" → "20-12345678-3" mientras se tipea. */
export function mascaraCuit(texto: string): string {
  const d = texto.replace(/\D/g, "").slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 10) return `${d.slice(0, 2)}-${d.slice(2)}`;
  return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`;
}

/** UUID v4 para el lote del cobro (idempotencia); ver `uuidV4` en `@/lib/utils`. */
export { uuidV4 };

export function nuevoId(): string {
  return uuidV4().replace(/-/g, "").slice(0, 16);
}

// ---------------------------------------------------------------------------
// Estado de una línea del formulario
// ---------------------------------------------------------------------------

export type EstadoCheque = "en_cartera" | "entregado";

export type ChequeForm = {
  numero: string;
  /** Con máscara "20-12345678-3". */
  cuit: string;
  /** El que tocó "Está bien así, seguir" con un dígito verificador que no coincide. */
  cuitConfirmado: boolean;
  /** "" = lo entrega el cliente. */
  recibidoDe: string;
  otraPersona: boolean;
  fechaRecepcion: string;
  fechaCobro: string;
  estado: EstadoCheque;
  proveedor: string;
};

export type LineaForm = {
  id: string;
  medio: MedioPago;
  monto: string;
  titular: string;
  comprobante: File | null;
  cheque: ChequeForm;
};

/** `dia`: el día del cobro (hoy o, en una carga atrasada, el día de esa caja). */
export function chequeVacio(dia: string = hoyISO()): ChequeForm {
  const hoy = dia;
  return {
    numero: "",
    cuit: "",
    cuitConfirmado: false,
    recibidoDe: "",
    otraPersona: false,
    fechaRecepcion: hoy,
    fechaCobro: hoy,
    estado: "en_cartera",
    proveedor: "",
  };
}

export function nuevaLinea(
  medio: MedioPago,
  monto = 0,
  id: string = nuevoId(),
  dia?: string
): LineaForm {
  return {
    id,
    medio,
    monto: montoConMiles(monto),
    titular: "",
    comprobante: null,
    cheque: chequeVacio(dia),
  };
}

/** Errores por campo de una línea (inline, en rojo, con recuperación). */
export type ErroresLinea = Partial<
  Record<
    | "monto"
    | "titular"
    | "comprobante"
    | "chequeNumero"
    | "chequeCuit"
    | "chequeRecibidoDe"
    | "chequeProveedor"
    | "chequeFechaRecepcion",
    string
  >
>;
