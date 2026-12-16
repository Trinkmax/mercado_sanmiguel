import { Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Marca «Mercado Pago» de una transferencia (0073): entró o salió por la cuenta de Mercado Pago,
 * no por el banco. Sirve para tildarla contra el resumen correcto al conciliar.
 */
export function MarcaMercadoPago({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md bg-sky-100 px-1.5 py-0.5 align-middle text-xs font-semibold whitespace-nowrap text-sky-800 dark:bg-sky-950 dark:text-sky-200",
        className
      )}
    >
      <Smartphone className="size-3.5" strokeWidth={2.2} aria-hidden />
      Mercado Pago
    </span>
  );
}
