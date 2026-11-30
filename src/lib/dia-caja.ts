import { fechaLocal, TZ_AR } from "@/lib/format";

/**
 * Día de caja (0068). La jornada del mercado cruza la medianoche: los domingos se cobra de las
 * 21 a las 3, y a las 00:00 la app abría la caja del día siguiente y partía la noche en dos
 * cajas. El día de caja corta a las 06:00: de madrugada, la caja «de hoy» sigue siendo la del día
 * anterior. Rige para todo lo que elige la caja del día (cobros, canon, ingresos, gastos de caja,
 * rendición de portería); el resto del sistema sigue con el día calendario (`hoyISO`).
 */
export const HORA_CORTE_CAJA = 6;

/** El día de caja de ahora como "YYYY-MM-DD" (idéntico a private.dia_caja en SQL). */
export function hoyCaja(ahora: Date = new Date()): string {
  // en-CA formatea YYYY-MM-DD. El huso argentino no tiene horario de verano: restar horas al
  // instante es lo mismo que restarlas a la hora local.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ_AR,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ahora.getTime() - HORA_CORTE_CAJA * 3_600_000));
}

/** Cuándo empieza un día de caja, como timestamptz: "2026-11-29" → "2026-11-29T06:00:00-03:00". */
export function inicioDiaCaja(dia: string): string {
  return `${dia}T${String(HORA_CORTE_CAJA).padStart(2, "0")}:00:00-03:00`;
}

/**
 * Cajas de días anteriores (0048): se puede abrir y cargar la caja de un día que ya pasó,
 * hasta este tope hacia atrás (el mismo que controla abrir_caja en la base).
 */
export const DIAS_ATRAS_CAJA = 62;

function aISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** El día más viejo cuya caja todavía se puede abrir. */
export function primerDiaCaja(hoy: string = hoyCaja()): string {
  const d = fechaLocal(hoy);
  d.setDate(d.getDate() - DIAS_ATRAS_CAJA);
  return aISO(d);
}

/**
 * "2026-10-05" si es un día ANTERIOR a hoy que todavía se puede cargar; si no (hoy, futuro,
 * muy viejo o mal escrito), null: se trabaja en la caja de hoy.
 */
export function diaAnteriorValido(valor: string | null | undefined, hoy: string = hoyCaja()): string | null {
  if (!valor || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  const d = fechaLocal(valor);
  if (Number.isNaN(d.getTime()) || aISO(d) !== valor) return null;
  if (valor >= hoy || valor < primerDiaCaja(hoy)) return null;
  return valor;
}
