import "server-only";
import { createClient } from "@/lib/supabase/server";
import { fechaLocal, hoyISO, periodoActual } from "@/lib/format";
import { hoyCaja } from "@/lib/dia-caja";
import { resumirDeudaAnterior, type DeudaAnterior } from "@/lib/deuda-anterior";
import { todasLasFilasOError } from "@/components/comunicaciones/datos";
import type { Arqueo } from "@/components/caja/arqueo-tipos";
import {
  rangoUltimosDias,
  serieDesdeTotales,
  type PuntoCobranza,
} from "@/components/charts/serie-cobranza";

export type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Fila de `resumen_conceptos(p_periodo)`. */
export type ResumenConcepto = {
  codigo: string;
  nombre: string;
  estimado: number;
  cobrado: number;
  descuentos: number;
  pendiente: number;
  /** Concepto de ingreso sin cliente (venta de vacíos y tarimas…, 0053): sin estimado, va aparte. */
  sinCliente: boolean;
};

/**
 * Las claves del arqueo (§4.5, `arqueo_caja`) que usa el Inicio: un subconjunto del
 * tipo `Arqueo` de Cajas (M2, §6.10). Se leen con Number() porque llegan como JSON.
 */
export type ArqueoInicio = Pick<
  Arqueo,
  | "cobros"
  | "cobros_efectivo"
  | "cobros_transferencia"
  | "quintas"
  | "ambulantes"
  | "cocheras"
  | "canon"
  | "ingresos"
  | "rendido"
  | "rendido_quintas"
  | "rendido_ambulantes"
  | "rendido_canon"
  | "juntado"
  | "gastos_pagados"
  | "ajustes"
  | "efectivo"
  | "transferencia"
  | "cheques"
>;

const CLAVES_ARQUEO: (keyof ArqueoInicio)[] = [
  "cobros",
  "cobros_efectivo",
  "cobros_transferencia",
  "quintas",
  "ambulantes",
  "cocheras",
  "canon",
  "ingresos",
  "rendido",
  "rendido_quintas",
  "rendido_ambulantes",
  "rendido_canon",
  "juntado",
  "gastos_pagados",
  "ajustes",
  "efectivo",
  "transferencia",
  "cheques",
];

export type CajaHoy = {
  id: string;
  estado: "abierta" | "cerrada" | "integrada" | "validada";
  /** null si la RPC no respondió (se muestra el estado sin números). */
  arqueo: ArqueoInicio | null;
};

/** La caja de hoy de ese tipo con su arqueo (en vivo si está abierta, el del cierre si no). */
export async function cajaDeHoy(
  supabase: Supabase,
  org: string,
  tipo: "administracion" | "guardia"
): Promise<CajaHoy | null> {
  const { data: caja } = await supabase
    .from("cajas")
    .select("id, estado")
    .eq("org_id", org)
    .eq("tipo", tipo)
    .eq("fecha", hoyCaja())
    .maybeSingle();
  if (!caja) return null;
  const { data, error } = await supabase.rpc("arqueo_caja", { p_caja: caja.id });
  let arqueo: ArqueoInicio | null = null;
  if (!error && data && typeof data === "object" && !Array.isArray(data)) {
    const crudo = data as Record<string, unknown>;
    arqueo = Object.fromEntries(
      CLAVES_ARQUEO.map((k) => [k, Number(crudo[k] ?? 0) || 0])
    ) as ArqueoInicio;
  }
  return { id: caja.id, estado: caja.estado, arqueo };
}

/** Resumen por concepto del mes (estimado, cobrado, beneficios, pendiente). */
export async function resumenDelMes(supabase: Supabase, periodo: string): Promise<ResumenConcepto[]> {
  const [{ data }, { data: ingresos }] = await Promise.all([
    supabase.rpc("resumen_conceptos", { p_periodo: periodo }),
    supabase.from("conceptos").select("codigo").eq("tipo", "ingreso"),
  ]);
  const sinCliente = new Set((ingresos ?? []).map((c) => c.codigo));
  return (data ?? []).map((f) => ({
    codigo: f.codigo,
    nombre: f.nombre,
    estimado: Number(f.estimado ?? 0),
    cobrado: Number(f.cobrado ?? 0),
    descuentos: Number(f.descuentos ?? 0),
    pendiente: Number(f.pendiente ?? 0),
    sinCliente: sinCliente.has(f.codigo),
  }));
}

/** Cobranza por día de los últimos 14 días (cobros + bono camioneros + ventas sin cliente, sin anulados).
 * Sumada en SQL (cobranza_diaria, 0024): traer las filas se cortaba en 1000. La RPC ya
 * filtra por la organización del usuario. */
export async function serieUltimos14(supabase: Supabase): Promise<PuntoCobranza[]> {
  const rango = rangoUltimosDias(14);
  const { data } = await supabase.rpc("cobranza_diaria", { p_desde: rango.desde, p_hasta: rango.hasta });
  return serieDesdeTotales(rango.desde, rango.hasta, data ?? []);
}

/**
 * La deuda de meses anteriores (src/lib/deuda-anterior.ts): los cargos pendientes de antes del
 * mes en curso o ya vencidos, y los clientes dados de baja. La RLS les deja leer `cargos` y
 * `clientes` a Tesorería y al Líder. En tandas: PostgREST corta en 1000 filas. null si algo
 * falló: la tarjeta lo dice en vez de mostrar un número de menos.
 */
export async function deudaMesesAnteriores(supabase: Supabase, org: string): Promise<DeudaAnterior | null> {
  const hoy = hoyISO();
  const periodo = periodoActual();
  const [cargos, bajas] = await Promise.all([
    todasLasFilasOError((desde, hasta) =>
      supabase
        .from("cargos")
        .select(
          "id, periodo, vencimiento, estado, monto, monto_pagado, descuento_pronto_pago, mantiene_beneficio, reconocimiento, origen, cliente_id"
        )
        .eq("org_id", org)
        .in("estado", ["pendiente", "parcial"])
        .or(`periodo.lt.${periodo},vencimiento.lt.${hoy}`)
        .order("id")
        .range(desde, hasta)
    ),
    todasLasFilasOError((desde, hasta) =>
      supabase
        .from("clientes")
        .select("id")
        .eq("org_id", org)
        .eq("activo", false)
        .order("id")
        .range(desde, hasta)
    ),
  ]);
  if (cargos.error || bajas.error) return null;
  return resumirDeudaAnterior(cargos.filas, hoy, periodo, new Set(bajas.filas.map((c) => c.id)));
}

/** Inicio del día argentino de hace `dias` días, como timestamptz ("2026-09-21T00:00:00-03:00"). */
export function desdeHaceDias(dias: number): string {
  const d = fechaLocal(hoyISO());
  d.setDate(d.getDate() - dias);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${iso}T00:00:00-03:00`;
}

/**
 * Cajas que Tesorería puede validar: las de Administración cerradas, de cualquier día
 * (la de portería se valida junto con la de Administración que la recibió; sin
 * recibir, validar_caja la rechaza). Con una sola, el link abre esa caja; con más,
 * la lista de Tesorería → Hoy ("/caja" solo muestra la de hoy).
 */
export async function cajasParaValidar(
  supabase: Supabase,
  org: string
): Promise<{ n: number; href: string }> {
  const { data, count } = await supabase
    .from("cajas")
    .select("fecha", { count: "exact" })
    .eq("org_id", org)
    .eq("tipo", "administracion")
    .eq("estado", "cerrada")
    .order("fecha", { ascending: true })
    .limit(1);
  const n = count ?? 0;
  const unica = n === 1 ? data?.[0]?.fecha : undefined;
  return {
    n,
    href: unica ? `/caja?fecha=${unica}&tipo=administracion` : "/tesoreria#cajas-para-validar",
  };
}

/** count con head: cuántas filas, sin traerlas. */
export async function contar(q: PromiseLike<{ count: number | null }>): Promise<number> {
  return (await q).count ?? 0;
}
