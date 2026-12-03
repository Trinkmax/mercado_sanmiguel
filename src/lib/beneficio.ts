import { centavosConBeneficio } from "@/lib/format";

/**
 * La pérdida del beneficio por pago en término (audio de Franco del 03/12/2026: "un botón donde yo
 * pueda aplicar la pérdida o no del beneficio; si se me pasa el día, se aplica automáticamente,
 * pero si quiero lo pueda sacar").
 *
 * Se pierde solo al pasar el vencimiento. El Líder lo puede sacar, antes o después y también si ya
 * está pago: ese cargo queda con `mantiene_beneficio` y se paga con el beneficio aunque se pague
 * tarde (0070). Acá, TS puro para las pantallas; la plata la mueve `aplicar_perdida_beneficio`.
 */
export type CargoConBeneficio = {
  estado: string;
  monto: number;
  monto_pagado: number;
  /** El beneficio, en %. */
  descuento_pronto_pago: number;
  vencimiento: string;
  /** El Líder decidió que no lo pierda. */
  mantiene_beneficio: boolean;
};

/**
 * - "a_tiempo": todavía no venció. Si se pasa del día, lo pierde solo.
 * - "perdido": venció sin terminar de pagarse, o se pagó completo.
 * - "mantiene": el Líder decidió que no lo pierda.
 */
export type SituacionBeneficio = "a_tiempo" | "perdido" | "mantiene";

/** Lo que se paga de más si se pierde: importe completo − importe con el beneficio. */
export function perdidaBeneficio(c: Pick<CargoConBeneficio, "monto" | "descuento_pronto_pago">): number {
  const completo = Math.round(c.monto * 100);
  return Math.max(completo - centavosConBeneficio(completo, Number(c.descuento_pronto_pago)), 0) / 100;
}

/** Cómo está el beneficio de un cargo. null = no hay nada que decidir: no tiene beneficio, está
 * anulado o ya se pagó con el beneficio. */
export function situacionBeneficio(c: CargoConBeneficio, hoy: string): SituacionBeneficio | null {
  if (c.estado === "anulado" || perdidaBeneficio(c) < 0.01) return null;
  if (c.mantiene_beneficio) return "mantiene";
  if (c.estado === "pagado") return c.monto - c.monto_pagado < 0.01 ? "perdido" : null;
  return hoy <= c.vencimiento ? "a_tiempo" : "perdido";
}

/**
 * De lo que debe vencido, qué perdió el beneficio: lo que debe y también lo que ya pagó completo en
 * un mes que quedó debiendo. Es el caso de quien paga un día tarde justo el total con el beneficio:
 * la expensa queda paga y la diferencia, sin pagar en otro concepto. Del más viejo al más nuevo.
 */
export function perdidosDeLoVencido<
  T extends CargoConBeneficio & { periodo: string; reconocimiento?: boolean },
>(cargos: T[], hoy: string): T[] {
  const meses = new Set(
    cargos
      .filter(
        (c) =>
          (c.estado === "pendiente" || c.estado === "parcial") && c.vencimiento < hoy && !c.reconocimiento
      )
      .map((c) => c.periodo)
  );
  return cargos
    .filter((c) => meses.has(c.periodo) && situacionBeneficio(c, hoy) === "perdido")
    .sort((a, b) => a.periodo.localeCompare(b.periodo));
}

/** Lo que necesita el botón de un cargo en el que todavía hay algo que decidir. */
export type DecisionBeneficio = {
  cargoId: string;
  /** "2026-11-01" */
  periodo: string;
  vencimiento: string;
  situacion: SituacionBeneficio;
  /** Ya pasó el vencimiento. */
  vencio: boolean;
  /** Ya lo terminó de pagar. */
  pago: boolean;
  completo: number;
  conBeneficio: number;
  /** completo − conBeneficio */
  perdida: number;
};

/** La decisión de un cargo, o null si no hay nada que decidir (también si el Líder ya había dicho
 * que no lo pierda y lo pagó antes del vencimiento: lo tenía igual). */
export function decisionBeneficio(
  c: CargoConBeneficio & { id: string; periodo: string },
  hoy: string
): DecisionBeneficio | null {
  const situacion = situacionBeneficio(c, hoy);
  if (!situacion) return null;
  const vencio = hoy > c.vencimiento;
  const pago = c.estado === "pagado";
  if (situacion === "mantiene" && pago && !vencio) return null;
  const perdida = perdidaBeneficio(c);
  return {
    cargoId: c.id,
    periodo: c.periodo,
    vencimiento: c.vencimiento,
    situacion,
    vencio,
    pago,
    completo: c.monto,
    conBeneficio: Math.round((c.monto - perdida) * 100) / 100,
    perdida,
  };
}
