"use client";

import { useState } from "react";
import Link from "next/link";
import { Printer, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Codigo } from "@/components/shared/codigo";
import { normalizarBusqueda } from "@/components/clientes/segmentos-cliente";

export type FilaLibreDeuda = {
  clienteId: string;
  codigo: number;
  nombre: string;
  apodo: string | null;
  /** "Puesto 58 · Cochera 3" o la categoría (quinteros). */
  lugares: string;
  /** Los números de sus lugares ("58", "3"), para buscar por puesto. */
  numeros: string[];
  /** Cuándo terminó de pagar el mes ("12/11"), si se sabe. */
  completo: string | null;
  /** Cuándo se imprimió ("12/11"), o null si todavía no. */
  impreso: string | null;
  veces: number;
};

/** Desde cuántos conviene buscar en vez de recorrer la lista. */
const MIN_PARA_BUSCAR = 8;

/** Como en Clientes: un número es la carpeta o el puesto; un texto, el nombre o el apodo. */
function coincide(f: FilaLibreDeuda, buscado: string): boolean {
  if (!buscado) return true;
  if (/^\d+$/.test(buscado)) return String(f.codigo) === buscado || f.numeros.includes(buscado);
  return normalizarBusqueda(f.nombre).includes(buscado) || normalizarBusqueda(f.apodo ?? "").includes(buscado);
}

/**
 * Los libres deuda de un mes para elegir e imprimir juntos. Arrancan marcados los que todavía
 * no se imprimieron; los ya impresos se pueden volver a marcar para reimprimir. Buscando a
 * alguien se imprime lo que está a la vista y marcado: con uno solo en pantalla, sale ese.
 *
 * Va con `key` por mes: al cambiar de solapa las marcas arrancan de nuevo.
 */
export function ListaLibresDeuda({ filas, periodo }: { filas: FilaLibreDeuda[]; periodo: string }) {
  const [seleccion, setSeleccion] = useState<Set<string>>(
    () => new Set(filas.filter((f) => !f.impreso).map((f) => f.clienteId))
  );
  const [texto, setTexto] = useState("");
  const buscado = normalizarBusqueda(texto);
  const visibles = filas.filter((f) => coincide(f, buscado));
  const pendientes = visibles.filter((f) => !f.impreso);
  const impresos = visibles.filter((f) => f.impreso);

  // En el orden de la lista: así salen impresos.
  const elegidos = visibles.filter((f) => seleccion.has(f.clienteId));
  const href = `/libre-deuda/lote?mes=${periodo}&clientes=${elegidos.map((f) => f.clienteId).join(",")}`;

  const alternar = (ids: string[], marcar: boolean) =>
    setSeleccion((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (marcar) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  return (
    <div>
      {/* Con 80 en la lista, el botón acompaña al bajar. */}
      <div className="sticky top-14 z-10 space-y-3 border-y bg-card px-4 py-3 lg:top-0">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          {/* En el celular el botón ya dice cuántos: la cuenta queda para el lector de pantalla. */}
          <p className={cn("text-base font-medium", elegidos.length > 0 && "max-sm:sr-only")} aria-live="polite">
            {elegidos.length === 0
              ? "Marcá los que querés imprimir"
              : elegidos.length === 1
                ? "1 libre deuda elegido"
                : `${elegidos.length} libres deuda elegidos`}
          </p>
          {elegidos.length > 0 ? (
            <Button asChild size="lg" className="h-auto min-h-12 px-5 py-2 text-base font-semibold whitespace-normal max-sm:w-full">
              {/* Sin precarga: la dirección cambia con cada marca. */}
              <Link href={href} prefetch={false} data-tour="libres-imprimir">
                <Printer className="size-5" />
                {elegidos.length === 1 ? "Imprimir libre deuda" : `Imprimir ${elegidos.length} libres deuda`}
              </Link>
            </Button>
          ) : (
            <Button size="lg" disabled className="min-h-12 px-5 text-base font-semibold" data-tour="libres-imprimir">
              <Printer className="size-5" />
              Imprimir
            </Button>
          )}
        </div>
        {filas.length >= MIN_PARA_BUSCAR ? (
          <div className="relative" data-tour="libres-buscar">
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-muted-foreground"
              strokeWidth={2}
            />
            <Input
              type="search"
              inputMode="search"
              enterKeyHint="search"
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              placeholder="Nombre, apodo o puesto"
              aria-label="Buscá por nombre, apodo, N° de puesto o N° de carpeta"
              className="h-12 pr-12 pl-11 text-base md:text-base [&::-webkit-search-cancel-button]:hidden"
            />
            {texto ? (
              <button
                type="button"
                onClick={() => setTexto("")}
                className="absolute top-1/2 right-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                aria-label="Borrar la búsqueda"
              >
                <X className="size-4" strokeWidth={2.2} />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {pendientes.length > 0 ? (
        <Grupo
          titulo="Para imprimir"
          filas={pendientes}
          seleccion={seleccion}
          alternar={alternar}
          detalle={(f) => (f.completo ? `Pagó todo el ${f.completo}` : "Pagó todo el mes")}
          tour="libres-para-imprimir"
        />
      ) : null}

      {impresos.length > 0 ? (
        <Grupo
          titulo="Ya impresos"
          filas={impresos}
          seleccion={seleccion}
          alternar={alternar}
          detalle={(f) => `Impreso el ${f.impreso}${f.veces > 1 ? ` (${f.veces} veces)` : ""}`}
          tour="libres-impresos"
        />
      ) : null}

      {visibles.length === 0 ? (
        <div className="space-y-3 px-4 py-10 text-center">
          <p className="font-medium">No encontramos a nadie con eso en este mes</p>
          <p className="mx-auto max-w-md text-sm text-muted-foreground">
            Si es puestero o quintero y no está, debe algo de ese mes o de antes. En su carpeta ves qué.
          </p>
          <Button asChild variant="outline" size="lg" className="h-11 px-5 text-base">
            <Link href={`/clientes?q=${encodeURIComponent(texto.trim())}`}>Buscarlo en Clientes</Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Grupo({
  titulo,
  filas,
  seleccion,
  alternar,
  detalle,
  tour,
}: {
  titulo: string;
  filas: FilaLibreDeuda[];
  seleccion: Set<string>;
  alternar: (ids: string[], marcar: boolean) => void;
  detalle: (f: FilaLibreDeuda) => string;
  tour: string;
}) {
  const ids = filas.map((f) => f.clienteId);
  const marcados = ids.filter((id) => seleccion.has(id)).length;
  const todos = marcados === ids.length;
  return (
    <section className="border-b last:border-b-0" data-tour={tour}>
      <label className="flex min-h-11 cursor-pointer items-center gap-4 border-b bg-muted/40 px-4 py-2 pointer-coarse:min-h-[44px]">
        <span className="inline-flex size-11 shrink-0 items-center justify-center pointer-coarse:size-[44px]">
          <Checkbox
            checked={todos ? true : marcados > 0 ? "indeterminate" : false}
            onCheckedChange={(v) => alternar(ids, v === true)}
            aria-label={`Marcar todos: ${titulo.toLowerCase()}`}
            className="size-6 [&_svg]:size-4"
          />
        </span>
        <span className="font-display text-lg font-semibold">
          {titulo} <span className="tabular text-base font-medium text-muted-foreground">{filas.length}</span>
        </span>
      </label>
      <ul className="divide-y">
        {filas.map((f) => {
          const marcada = seleccion.has(f.clienteId);
          return (
            <li key={f.clienteId} className={cn(marcada && "bg-accent/50")}>
              <label className="flex min-h-16 cursor-pointer items-center gap-4 px-4 py-2.5">
                <span className="inline-flex size-11 shrink-0 items-center justify-center pointer-coarse:size-[44px]">
                  <Checkbox
                    checked={marcada}
                    onCheckedChange={(v) => alternar([f.clienteId], v === true)}
                    aria-label={`Imprimir el libre deuda de ${f.nombre}`}
                    className="size-6 [&_svg]:size-4"
                  />
                </span>
                <Codigo codigo={String(f.codigo)} className="shrink-0" />
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block text-base leading-snug font-medium break-words">{f.nombre}</span>
                  <span className="block text-sm leading-snug break-words text-muted-foreground">
                    {[f.apodo ? `“${f.apodo}”` : null, f.lugares, detalle(f)].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
