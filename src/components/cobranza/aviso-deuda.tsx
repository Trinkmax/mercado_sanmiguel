import type { ReactNode } from "react";
import { AlertTriangle, BadgePercent } from "lucide-react";
import { cn } from "@/lib/utils";
import { diasHasta, formatARS, formatFecha } from "@/lib/format";

/**
 * Banner de deuda activa: lo primero que ve quien cobra.
 *  - Vencidos: rojo — si perdió el beneficio por mora, cuánto es; o que lo mantiene, si lo decidió
 *    el Líder (0070).
 *  - En término con beneficio: verde (ámbar si vence en ≤ 3 días) — pagando
 *    hasta el vencimiento mantiene el beneficio por pago en término.
 * Los importes ya vienen calculados por la página (misma regla que la RPC).
 */
export function AvisoDeuda({
  hayVencidos,
  recargoPerdido,
  ahorroEnTermino,
  vencimientoBeneficio,
  mantiene = false,
  className,
  children,
}: {
  hayVencidos: boolean;
  /** Beneficio que se perdió por pagar fuera de término (0 si no había). */
  recargoPerdido: number;
  /** Beneficio que se mantiene pagando en término (0 si no aplica). */
  ahorroEnTermino: number;
  vencimientoBeneficio: string | null;
  /** Algo de lo vencido mantiene el beneficio porque lo decidió el Líder. */
  mantiene?: boolean;
  className?: string;
  /** Debajo de lo vencido: los botones del Líder para sacar la pérdida del beneficio. */
  children?: ReactNode;
}) {
  if (!hayVencidos && !(ahorroEnTermino > 0 && vencimientoBeneficio)) return null;

  const dias = vencimientoBeneficio ? diasHasta(vencimientoBeneficio) : null;
  const urgente = dias !== null && dias <= 3;
  const cuando =
    dias === null
      ? ""
      : dias === 0
        ? " (vence hoy)"
        : dias === 1
          ? " (vence mañana)"
          : dias <= 3
            ? ` (vence en ${dias} días)`
            : "";

  return (
    <div className={cn("space-y-3", className)}>
      {hayVencidos ? (
        <div
          role="status"
          data-tour="cobranza-vencida"
          className="flex items-start gap-3 rounded-lg border border-pendiente/50 bg-pendiente-suave px-4 py-3"
        >
          <AlertTriangle
            className="mt-0.5 size-6 shrink-0 text-pendiente"
            strokeWidth={2}
          />
          <div className="min-w-0 space-y-2">
            <p className="text-base">
              {recargoPerdido > 0 ? (
                <>
                  <strong className="text-pendiente">Tiene deuda vencida:</strong> perdió el beneficio por mora y
                  debe el importe completo (
                  <span className="tabular font-semibold">{formatARS(recargoPerdido)}</span> de recargo efectivo).
                </>
              ) : mantiene ? (
                <>
                  <strong className="text-pendiente">Tiene deuda vencida,</strong> pero no pierde el beneficio: lo
                  decidió el Líder.
                </>
              ) : (
                <strong className="text-pendiente">Tiene deuda vencida.</strong>
              )}
            </p>
            {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
          </div>
        </div>
      ) : null}

      {ahorroEnTermino > 0 && vencimientoBeneficio ? (
        <div
          role="status"
          data-tour="cobranza-beneficio"
          className={cn(
            "flex items-start gap-3 rounded-lg border px-4 py-3",
            urgente
              ? "border-parcial bg-parcial-suave"
              : "border-pagado/50 bg-pagado-suave"
          )}
        >
          <BadgePercent
            className={cn(
              "mt-0.5 size-6 shrink-0",
              urgente ? "text-parcial" : "text-pagado"
            )}
            strokeWidth={2}
          />
          <p className="text-base">
            Pagando hasta el{" "}
            <strong className="tabular">{formatFecha(vencimientoBeneficio)}</strong>
            {cuando} mantiene el{" "}
            <strong>beneficio por pago en término</strong> (ahorra{" "}
            <span className="tabular font-semibold">{formatARS(ahorroEnTermino)}</span>
            ).
          </p>
        </div>
      ) : null}
    </div>
  );
}
