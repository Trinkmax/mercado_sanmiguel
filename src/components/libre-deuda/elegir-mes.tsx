import Link from "next/link";
import { labelMes } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Los meses de los que ese cliente tiene libre deuda, para cambiar de uno a otro en la pantalla
 * de imprimir. Con uno solo (el que se está viendo) no hay nada que elegir. No sale en el papel.
 */
export function ElegirMes({
  clienteId,
  meses,
  activo,
}: {
  clienteId: string;
  /** "2026-11-01", del más nuevo al más viejo. */
  meses: string[];
  activo: string;
}) {
  if (meses.every((m) => m === activo)) return null;
  return (
    <nav aria-label="Elegí el mes del libre deuda" className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-sm font-medium text-muted-foreground">¿De qué mes?</span>
      {meses.map((m) => (
        <Link
          key={m}
          href={`/libre-deuda/${clienteId}?mes=${m}`}
          replace
          aria-current={m === activo ? "page" : undefined}
          className={cn(
            "inline-flex h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors pointer-coarse:min-h-[44px]",
            m === activo
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-card text-foreground hover:bg-accent"
          )}
        >
          {labelMes(m)}
        </Link>
      ))}
    </nav>
  );
}
