import { CalendarClock, TriangleAlert } from "lucide-react";
import { decisionBeneficio, perdidaBeneficio, perdidosDeLoVencido } from "@/lib/beneficio";
import { formatARS, formatFecha, saldoCargo } from "@/lib/format";
import { nombreMes } from "@/lib/mes-anterior";
import { cn } from "@/lib/utils";
import { PerdidaBeneficio } from "@/components/clientes/perdida-beneficio";

type CargoBanner = {
  id: string;
  periodo: string;
  estado: string;
  monto: number;
  monto_pagado: number;
  descuento_pronto_pago: number;
  vencimiento: string;
  /** El Líder decidió que no pierda el beneficio aunque lo pague tarde (0070). */
  mantiene_beneficio: boolean;
  /** Reconocimiento de deuda (0055): con plan de pago, no se vence ni hace perder el beneficio. */
  reconocimiento?: boolean;
};

/** Lo que hay que decirle al cliente sobre su deuda activa y el beneficio. */
export function resumenDeudaActiva(cargos: CargoBanner[], hoy: string) {
  const pendientes = cargos.filter(
    (c) => c.estado === "pendiente" || c.estado === "parcial"
  );
  const vencidos = pendientes.filter((c) => c.vencimiento < hoy && !c.reconocimiento);
  // El que no lo pierde aunque pague tarde no tiene que apurarse: no entra en el aviso.
  const enTermino = pendientes.filter((c) => c.vencimiento >= hoy && !c.mantiene_beneficio);

  const deudaVencida = vencidos.reduce((acc, c) => acc + saldoCargo(c), 0);
  // Beneficio que todavía se puede mantener: lo que se ahorra pagando en término.
  const beneficio = enTermino.reduce((acc, c) => {
    const completo = Math.max(Number(c.monto) - Number(c.monto_pagado), 0);
    return acc + Math.max(completo - saldoCargo(c), 0);
  }, 0);
  const proximoVencimiento = enTermino
    .filter((c) => Number(c.descuento_pronto_pago) > 0)
    .map((c) => c.vencimiento)
    .sort()[0];

  // Lo que perdió el beneficio y cuánto es de más. Si nada lo perdió, puede ser que lo mantenga.
  const perdidos = perdidosDeLoVencido(cargos, hoy);

  return {
    deudaVencida: Math.round(deudaVencida * 100) / 100,
    vencidoDesde: vencidos.map((c) => c.vencimiento).sort()[0] ?? null,
    perdidos,
    perdida: Math.round(perdidos.reduce((acc, c) => acc + perdidaBeneficio(c), 0) * 100) / 100,
    mantiene: vencidos.some((c) => c.mantiene_beneficio && perdidaBeneficio(c) > 0.009),
    beneficio: Math.round(beneficio * 100) / 100,
    proximoVencimiento: proximoVencimiento ?? null,
  };
}

/**
 * Aviso de deuda activa con la regla del beneficio por pago en término:
 * en término → cuánto mantiene pagando antes del vencimiento;
 * vencido → si perdió el beneficio, cuánto es, y acá mismo el Líder la puede sacar (0070).
 */
export function BannerDeuda({
  clienteId,
  cargos,
  hoy,
  puedeSacarla = false,
  className,
}: {
  clienteId: string;
  cargos: CargoBanner[];
  hoy: string;
  /** El Líder: decide si pierde el beneficio o no. */
  puedeSacarla?: boolean;
  className?: string;
}) {
  const r = resumenDeudaActiva(cargos, hoy);
  if (r.deudaVencida <= 0 && r.beneficio <= 0) return null;
  const decisiones = puedeSacarla ? r.perdidos.flatMap((c) => decisionBeneficio(c, hoy) ?? []) : [];

  return (
    <div className={cn("space-y-2", className)}>
      {r.deudaVencida > 0 ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-pendiente/30 bg-pendiente-suave px-4 py-3 text-pendiente"
        >
          <TriangleAlert className="mt-0.5 size-5 shrink-0" strokeWidth={2} />
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="text-sm leading-snug">
              <p className="font-semibold">
                {r.perdidos.length > 0
                  ? "Perdió el beneficio por mora: debe el importe completo."
                  : r.mantiene
                    ? "Tiene deuda vencida, pero no pierde el beneficio: lo decidió el Líder."
                    : "Tiene deuda vencida."}
              </p>
              <p className="text-pendiente/90">
                <span className="whitespace-nowrap">{formatARS(r.deudaVencida)}</span> vencidos
                {r.vencidoDesde ? ` desde el ${formatFecha(r.vencidoDesde)}` : ""}.
                {r.perdida > 0.009 ? (
                  <>
                    {" "}
                    La pérdida es de <span className="whitespace-nowrap">{formatARS(r.perdida)}</span>.
                  </>
                ) : null}
              </p>
            </div>
            {decisiones.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {decisiones.map((d) => (
                  <PerdidaBeneficio
                    key={d.cargoId}
                    clienteId={clienteId}
                    decision={d}
                    texto={decisiones.length > 1 ? `Sacar la pérdida de ${nombreMes(d.periodo)}` : undefined}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {r.beneficio > 0 && r.proximoVencimiento ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-parcial/30 bg-parcial-suave px-4 py-3 text-parcial"
        >
          <CalendarClock className="mt-0.5 size-5 shrink-0" strokeWidth={2} />
          <p className="text-sm leading-snug">
            <span className="font-semibold">
              Pagando hasta el {formatFecha(r.proximoVencimiento)} mantiene el beneficio por pago en
              término: <span className="whitespace-nowrap">{formatARS(r.beneficio)}</span> de descuento.
            </span>{" "}
            Ya está descontado en el saldo de cada cargo. Después del vencimiento lo pierde y debe el
            importe completo.
          </p>
        </div>
      ) : null}
    </div>
  );
}
