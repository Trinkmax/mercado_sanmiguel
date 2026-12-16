"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Cotizaciones } from "@/lib/dolar";

/*
 * Cotización del dólar compartida por todas las ventanas abiertas (0072): se pide una vez a
 * /api/cotizacion-dolar y vale un minuto; «Actualizar» la vuelve a pedir a DolarHoy.
 */

export type EstadoCotizaciones = {
  datos: Cotizaciones | null;
  cargando: boolean;
  error: string | null;
  /** Momento (ms) en que llegó la última. */
  en: number;
};

const VIGENCIA_MS = 60_000;
const INICIAL: EstadoCotizaciones = { datos: null, cargando: false, error: null, en: 0 };

let estado: EstadoCotizaciones = INICIAL;
const oyentes = new Set<() => void>();

function emitir(nuevo: EstadoCotizaciones) {
  estado = nuevo;
  for (const f of oyentes) f();
}

function suscribir(f: () => void) {
  oyentes.add(f);
  return () => {
    oyentes.delete(f);
  };
}

export async function cargarCotizaciones(forzar = false): Promise<void> {
  if (estado.cargando) return;
  if (!forzar && estado.datos && Date.now() - estado.en < VIGENCIA_MS) return;
  emitir({ ...estado, cargando: true, error: null });
  try {
    const res = await fetch(`/api/cotizacion-dolar${forzar ? "?actualizar=1" : ""}`, { cache: "no-store" });
    const json = (await res.json().catch(() => null)) as
      | { ok: true; datos: Cotizaciones }
      | { ok: false; error: string }
      | null;
    if (!json || !json.ok) {
      throw new Error(json && !json.ok ? json.error : "No pudimos traer la cotización. Escribí el valor a mano.");
    }
    emitir({ datos: json.datos, cargando: false, error: null, en: Date.now() });
  } catch (e) {
    const mensaje =
      e instanceof Error && e.message && !/fetch|network/i.test(e.message)
        ? e.message
        : "Sin conexión con DolarHoy. Escribí el valor a mano o probá de nuevo.";
    emitir({ ...estado, cargando: false, error: mensaje });
  }
}

/** Cotizaciones del día. Con `activo`, las pide si no hay o si tienen más de un minuto. */
export function useCotizaciones(activo = true): EstadoCotizaciones {
  const actual = useSyncExternalStore(suscribir, () => estado, () => INICIAL);
  useEffect(() => {
    if (activo) void cargarCotizaciones();
  }, [activo]);
  return actual;
}
