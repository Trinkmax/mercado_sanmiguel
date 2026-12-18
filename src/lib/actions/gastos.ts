"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireRol } from "@/lib/auth";
import { ok, fallo, type ActionResult } from "@/lib/actions/result";
import { hoyISO } from "@/lib/format";
import { TIPOS_COTIZACION, pesosDeDolares } from "@/lib/dolar";
import {
  rutaFacturaGasto,
  MIME_PERMITIDOS,
  TAMANO_MAX_BYTES,
} from "@/lib/storage";

/* Gastos (E3, E4, J5): Administración, Tesorería y el Líder (§1.3 D-P2). */

/** Lo que devuelve `pagar_gasto` (contrato §4.9), en camelCase. */
export type ResultadoPagoGasto = {
  cajaId: string | null;
  cajaFecha: string | null;
  cajaEstado: string | null;
  /** Efectivo que tiene que tener la caja después del pago (null si no se pudo calcular). */
  efectivoCaja: number | null;
  fechaPago: string;
  arqueoRecalculado: boolean;
  /** 0072: con qué se pagó y, si tocó dólares, cuántos, a cuánto y los pesos que quedaron. */
  moneda: "ARS" | "USD";
  usd: number | null;
  cotizacion: number | null;
  pesos: number | null;
};

function revalidarGastos() {
  revalidatePath("/gastos");
  revalidatePath("/tesoreria");
  revalidatePath("/caja");
  revalidatePath("/inicio");
}

const periodoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-01$/, "Elegí el mes del gasto.");

const fechaNoFutura = z.iso
  .date("La fecha no es válida.")
  .refine((f) => f <= hoyISO(), "La fecha de pago no puede ser futura.");

/** Dólares o pesos por dólar: positivo, con hasta 2 decimales. */
const positivo2 = (mensaje: string) =>
  z
    .number(mensaje)
    .positive(mensaje)
    .max(999_999_999_999, "Revisá el número: es demasiado grande.")
    .transform((n) => Math.round(n * 100) / 100);

const pagoSchema = z
  .object({
    id: z.uuid("No se reconoce el gasto. Actualizá la página."),
    origen: z.enum(["caja", "tesoreria"], "Elegí de dónde sale la plata."),
    /** null = la caja de administración de hoy (Administración y el Líder la abren al pagar). */
    cajaId: z.uuid("La caja no es válida. Actualizá la página.").nullable().optional(),
    medio: z.enum(["efectivo", "transferencia"], "Elegí efectivo o banco."),
    fecha: fechaNoFutura.nullable().optional(),
    /** 0072: con qué se paga (sin esto, la moneda del gasto). */
    moneda: z.enum(["ARS", "USD"], "Elegí pesos o dólares.").optional(),
    /** Dólares que salen (gasto en pesos pagado con dólares). */
    usd: positivo2("Poné cuántos dólares salieron.").nullable().optional(),
    /** Pesos por dólar (gasto en dólares, o pagado con dólares). */
    cotizacion: positivo2("Poné a cuánto se tomó el dólar.").nullable().optional(),
    cotizacionTipo: z.enum(TIPOS_COTIZACION, "Elegí la cotización.").nullable().optional(),
    /** 0073: transferencia desde la cuenta de Mercado Pago de Tesorería (pesos). */
    mercadopago: z.boolean().optional(),
  })
  .refine((d) => d.origen !== "caja" || d.medio === "efectivo", {
    message: "De la caja del día solo sale efectivo.",
  })
  .refine((d) => d.moneda !== "USD" || d.origen === "tesoreria", {
    message: "Los dólares salen de Tesorería: elegí Tesorería (efectivo o banco en dólares).",
  })
  .refine((d) => !d.mercadopago || (d.origen === "tesoreria" && d.medio === "transferencia" && d.moneda !== "USD"), {
    message: "Mercado Pago es una cuenta de Tesorería, en pesos.",
  });

type EntradaPago = z.infer<typeof pagoSchema>;

async function llamarPagarGasto(
  supabase: Awaited<ReturnType<typeof createClient>>,
  d: EntradaPago
): Promise<ActionResult<ResultadoPagoGasto>> {
  const { data, error } = await supabase.rpc("pagar_gasto", {
    p_gasto: d.id,
    p_origen: d.origen,
    p_medio: d.medio,
    ...(d.origen === "tesoreria" && d.fecha ? { p_fecha: d.fecha } : {}),
    ...(d.origen === "caja" && d.cajaId ? { p_caja: d.cajaId } : {}),
    ...(d.moneda ? { p_moneda: d.moneda } : {}),
    ...(d.usd ? { p_usd: d.usd } : {}),
    ...(d.cotizacion ? { p_cotizacion: d.cotizacion } : {}),
    ...(d.cotizacion && d.cotizacionTipo ? { p_cotizacion_tipo: d.cotizacionTipo } : {}),
    ...(d.mercadopago ? { p_mercadopago: true } : {}),
  });
  if (error) return fallo(error);
  const r = (data ?? {}) as Record<string, unknown>;
  const num = (v: unknown) =>
    v === null || v === undefined || v === "" ? null : Number(v);
  return ok({
    cajaId: (r.caja_id as string | null) ?? null,
    cajaFecha: (r.caja_fecha as string | null) ?? null,
    cajaEstado: (r.caja_estado as string | null) ?? null,
    efectivoCaja: num(r.efectivo_caja),
    fechaPago: String(r.fecha_pago ?? hoyISO()),
    arqueoRecalculado: Boolean(r.arqueo_recalculado),
    moneda: r.moneda === "USD" ? "USD" : "ARS",
    usd: num(r.usd),
    cotizacion: num(r.cotizacion),
    pesos: num(r.pesos),
  });
}

/* ---------------- Cargar gasto ---------------- */

const gastoSchema = z.object({
  rubro_id: z.uuid("Elegí el rubro del gasto."),
  tipo: z.enum(["fijo", "variable"], "Elegí si se repite todos los meses o no."),
  descripcion: z
    .string()
    .trim()
    .max(200, "La descripción es muy larga (máximo 200 letras).")
    .nullable(),
  // Pesos con hasta 2 decimales ("1234.56" o "1234,56"): comisiones e IVA traen centavos.
  monto: z
    .string()
    .transform((t) => t.replace(",", "."))
    .pipe(z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, "Poné el monto del gasto (con coma para los centavos)."))
    .transform((t) => Math.round(Number(t) * 100) / 100)
    .refine((n) => n > 0, "El monto tiene que ser mayor a cero."),
  vencimiento: z.iso.date("La fecha de vencimiento no es válida.").nullable(),
  notas: z.string().trim().max(500, "La nota es muy larga.").nullable(),
  periodo: periodoSchema,
  /** Clave de idempotencia del formulario: el reintento después de un corte de red no duplica. */
  ref: z.uuid("Actualizá la página y probá de nuevo.").nullable(),
  /** 0072: gasto en dólares (monto = los dólares; los pesos se calculan con la cotización). */
  moneda: z.enum(["ARS", "USD"]).default("ARS"),
  cotizacion: positivo2("Poné a cuánto se toma el dólar.").nullable(),
  cotizacion_tipo: z.enum(TIPOS_COTIZACION, "Elegí la cotización.").nullable(),
}).refine((d) => d.moneda === "ARS" || (d.cotizacion !== null && d.cotizacion_tipo !== null), {
  message: "Elegí a cuánto se toma el dólar.",
});

export type ResultadoCrearGasto = {
  id: string;
  pago: ResultadoPagoGasto | null;
  errorPago: string | null;
  /** Ya estaba cargado (el mismo formulario llegó dos veces por un corte de red). */
  repetido: boolean;
  /** Estado del gasto después de la carga (en un repetido puede venir ya pagado). */
  estado: "pendiente" | "pagado" | "anulado";
};

/**
 * Carga un gasto del mes (descripción y factura opcionales). Si viene
 * `pagar_origen`, además lo paga en el mismo paso ("¿Ya lo pagaste?"). Si el
 * pago falla, el gasto queda cargado como pendiente y se avisa el motivo.
 * Con `ref` (clave del formulario) un reintento devuelve el gasto ya cargado:
 * no lo duplica ni lo paga dos veces.
 */
export async function crearGasto(formData: FormData): Promise<ActionResult<ResultadoCrearGasto>> {
  const perfil = await requireRol("admin", "tesoreria", "lider");
  const texto = (k: string) => String(formData.get(k) ?? "").trim();

  const parsed = gastoSchema.safeParse({
    rubro_id: texto("rubro_id"),
    tipo: texto("tipo"),
    descripcion: texto("descripcion") || null,
    monto: texto("monto"),
    vencimiento: texto("vencimiento") || null,
    notas: texto("notas") || null,
    periodo: texto("periodo"),
    ref: texto("ref") || null,
    moneda: texto("moneda") || "ARS",
    cotizacion: texto("cotizacion") ? Number(texto("cotizacion")) : null,
    cotizacion_tipo: texto("cotizacion_tipo") || null,
  });
  if (!parsed.success) return fallo(parsed.error.issues[0].message);
  const enDolares = parsed.data.moneda === "USD" && parsed.data.cotizacion !== null;
  // En dólares, «monto» llega en US$; los pesos del gasto son US$ × cotización (como la base).
  const montoPesos = enDolares ? pesosDeDolares(parsed.data.monto, parsed.data.cotizacion!) : parsed.data.monto;

  // Pago en el mismo paso (opcional): se valida antes de tocar nada.
  const origenPago = texto("pagar_origen");
  let pago: Omit<EntradaPago, "id"> | null = null;
  if (origenPago) {
    const p = pagoSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000000",
      origen: origenPago,
      cajaId: texto("pagar_caja") || null,
      medio: texto("pagar_medio") || "efectivo",
      fecha: texto("pagar_fecha") || null,
      mercadopago: texto("pagar_mercadopago") === "1",
      // Un gasto en dólares que ya se pagó: con los dólares de Tesorería, a la misma cotización.
      // Uno en pesos se puede pagar con dólares (los pesos no cambian).
      ...(enDolares
        ? { moneda: "USD" }
        : texto("pagar_moneda") === "USD"
          ? {
              moneda: "USD",
              usd: texto("pagar_usd") ? Number(texto("pagar_usd")) : null,
              cotizacion: texto("pagar_cotizacion") ? Number(texto("pagar_cotizacion")) : null,
              cotizacionTipo: texto("pagar_cotizacion_tipo") || null,
            }
          : {}),
    });
    if (!p.success) return fallo(p.error.issues[0].message);
    pago = {
      origen: p.data.origen,
      cajaId: p.data.cajaId,
      medio: p.data.medio,
      fecha: p.data.fecha,
      moneda: p.data.moneda,
      mercadopago: p.data.mercadopago,
      usd: p.data.usd,
      cotizacion: p.data.cotizacion,
      cotizacionTipo: p.data.cotizacionTipo,
    };
  }

  const supabase = await createClient();

  // ¿Este mismo formulario ya llegó antes? (la respuesta se perdió por un corte de red)
  const ref = parsed.data.ref;
  if (ref) {
    const previo = await gastoPorRef(supabase, perfil.org_id, ref);
    if (previo) return reintentoDeGasto(supabase, previo, pago);
  }

  let facturaPath: string | null = null;
  const factura = formData.get("factura");
  if (factura instanceof File && factura.size > 0) {
    if (!MIME_PERMITIDOS.includes(factura.type)) {
      return fallo("La factura tiene que ser un PDF o una foto (JPG, PNG o WEBP).");
    }
    if (factura.size > TAMANO_MAX_BYTES) {
      return fallo("La factura no puede pesar más de 20 MB.");
    }
    const ruta = rutaFacturaGasto(perfil.org_id, factura.name);
    const { error: errorSubida } = await supabase.storage
      .from("documentos")
      .upload(ruta, factura);
    if (errorSubida) return fallo("No se pudo subir la factura. Probá de nuevo.");
    facturaPath = ruta;
  }

  const { data, error } = await supabase
    .from("gastos")
    .insert({
      org_id: perfil.org_id,
      rubro_id: parsed.data.rubro_id,
      tipo: parsed.data.tipo,
      descripcion: parsed.data.descripcion,
      monto: montoPesos,
      ...(enDolares
        ? {
            moneda: "USD" as const,
            monto_usd: parsed.data.monto,
            cotizacion: parsed.data.cotizacion,
            cotizacion_tipo: parsed.data.cotizacion_tipo,
          }
        : {}),
      vencimiento: parsed.data.vencimiento,
      notas: parsed.data.notas,
      periodo: parsed.data.periodo,
      factura_path: facturaPath,
      ref,
    })
    .select("id")
    .single();

  if (error) {
    if (facturaPath) await supabase.storage.from("documentos").remove([facturaPath]);
    // Dos envíos simultáneos del mismo formulario: el otro ya lo cargó.
    if (error.code === "23505" && ref) {
      const previo = await gastoPorRef(supabase, perfil.org_id, ref);
      if (previo) return reintentoDeGasto(supabase, previo, null);
    }
    return fallo(error);
  }

  let resultadoPago: ResultadoPagoGasto | null = null;
  let errorPago: string | null = null;
  if (pago) {
    const res = await llamarPagarGasto(supabase, { id: data.id, ...pago });
    if (res.ok) resultadoPago = res.data;
    else errorPago = res.error;
  }

  revalidarGastos();
  return ok({
    id: data.id,
    pago: resultadoPago,
    errorPago,
    repetido: false,
    estado: resultadoPago ? "pagado" : "pendiente",
  });
}

type GastoPrevio = { id: string; estado: "pendiente" | "pagado" | "anulado" };

async function gastoPorRef(
  supabase: Awaited<ReturnType<typeof createClient>>,
  org: string,
  ref: string
): Promise<GastoPrevio | null> {
  const { data } = await supabase
    .from("gastos")
    .select("id, estado")
    .eq("org_id", org)
    .eq("ref", ref)
    .maybeSingle();
  return data ?? null;
}

/**
 * El gasto de este formulario ya estaba cargado: no se carga de nuevo. Si había
 * que pagarlo y sigue pendiente (el pago del primer intento falló), se intenta pagar.
 */
async function reintentoDeGasto(
  supabase: Awaited<ReturnType<typeof createClient>>,
  previo: GastoPrevio,
  pago: Omit<EntradaPago, "id"> | null
): Promise<ActionResult<ResultadoCrearGasto>> {
  let resultadoPago: ResultadoPagoGasto | null = null;
  let errorPago: string | null = null;
  if (pago && previo.estado === "pendiente") {
    const res = await llamarPagarGasto(supabase, { id: previo.id, ...pago });
    if (res.ok) resultadoPago = res.data;
    else errorPago = res.error;
  }
  revalidarGastos();
  return ok({
    id: previo.id,
    pago: resultadoPago,
    errorPago,
    repetido: true,
    estado: resultadoPago ? "pagado" : previo.estado,
  });
}

/* ---------------- Pagar / deshacer el pago ---------------- */

/** Paga un gasto pendiente desde la caja de un día (efectivo) o desde Tesorería. */
export async function pagarGasto(
  input: unknown
): Promise<ActionResult<ResultadoPagoGasto>> {
  await requireRol("admin", "tesoreria", "lider");
  const parsed = pagoSchema.safeParse(input);
  if (!parsed.success) return fallo(parsed.error.issues[0].message);

  const supabase = await createClient();
  const res = await llamarPagarGasto(supabase, parsed.data);
  if (res.ok) revalidarGastos();
  return res;
}

const revertirSchema = z.object({
  id: z.uuid("No se reconoce el gasto. Actualizá la página."),
  motivo: z
    .string()
    .trim()
    .min(3, "Contá por qué deshacés el pago.")
    .max(300, "El motivo es muy largo (máximo 300 letras)."),
});

/** "Deshacer pago": el gasto vuelve a pendiente y queda el rastro (quién, cuándo, por qué). */
export async function revertirPagoGasto(input: unknown): Promise<ActionResult> {
  await requireRol("admin", "tesoreria", "lider");
  const parsed = revertirSchema.safeParse(input);
  if (!parsed.success) return fallo(parsed.error.issues[0].message);

  const supabase = await createClient();
  const { error } = await supabase.rpc("revertir_pago_gasto", {
    p_gasto: parsed.data.id,
    p_motivo: parsed.data.motivo,
  });
  if (error) return fallo(error);

  revalidarGastos();
  return ok(undefined);
}

/* ---------------- Anular / factura ---------------- */

const idSchema = z.object({ id: z.uuid("No se reconoce el gasto. Actualizá la página.") });

/** Anula un gasto pendiente (queda registrado como anulado y no suma en el mes). */
export async function anularGasto(input: unknown): Promise<ActionResult> {
  const perfil = await requireRol("admin", "tesoreria", "lider");
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return fallo(parsed.error.issues[0].message);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("gastos")
    .update({ estado: "anulado" })
    .eq("id", parsed.data.id)
    .eq("org_id", perfil.org_id)
    .eq("estado", "pendiente")
    .select("id");

  if (error) return fallo(error);
  if (!data || data.length === 0)
    return fallo("Ese gasto ya no se puede anular. Actualizá la página.");

  revalidarGastos();
  return ok(undefined);
}

const montoGastoSchema = z.object({
  id: z.uuid("No se reconoce el gasto. Actualizá la página."),
  monto: z
    .number("Poné el monto del gasto.")
    .positive("El monto tiene que ser mayor a cero.")
    .max(999_999_999_999, "Revisá el monto: es demasiado grande."),
  /** 0072: en un gasto en dólares, el monto nuevo es en US$ (los pesos salen de su cotización). */
  enDolares: z.boolean().optional(),
});

/**
 * Cambia el monto de un gasto sin pagar (un fijo que este mes vino distinto): cambia solo
 * este gasto; el monto de todos los meses se cambia en Configuración → Rubros de gasto.
 */
export async function corregirMontoGasto(input: unknown): Promise<ActionResult> {
  const perfil = await requireRol("admin", "tesoreria", "lider");
  const parsed = montoGastoSchema.safeParse(input);
  if (!parsed.success) return fallo(parsed.error.issues[0].message);

  const supabase = await createClient();
  const monto = Math.round(parsed.data.monto * 100) / 100;
  let cambio: { monto: number; monto_usd?: number } = { monto };
  let cotizacionActual: number | null = null;
  if (parsed.data.enDolares) {
    const { data: actual } = await supabase
      .from("gastos")
      .select("moneda, cotizacion")
      .eq("id", parsed.data.id)
      .eq("org_id", perfil.org_id)
      .maybeSingle();
    if (!actual || actual.moneda !== "USD" || !actual.cotizacion) {
      return fallo("Ese gasto ya no es en dólares. Actualizá la página.");
    }
    cotizacionActual = Number(actual.cotizacion);
    cambio = { monto_usd: monto, monto: pesosDeDolares(monto, cotizacionActual) };
  }
  let consulta = supabase
    .from("gastos")
    .update(cambio)
    .eq("id", parsed.data.id)
    .eq("org_id", perfil.org_id)
    .eq("estado", "pendiente");
  // Que la cotización no haya cambiado entre la lectura y el cambio (los pesos salen de ella).
  if (cotizacionActual !== null) consulta = consulta.eq("cotizacion", cotizacionActual);
  const { data, error } = await consulta.select("id");

  if (error) return fallo(error);
  if (!data || data.length === 0)
    return fallo("Ese gasto ya no se puede cambiar (¿ya se pagó?). Actualizá la página.");

  revalidarGastos();
  return ok(undefined);
}

const tipoGastoSchema = z.object({
  id: z.uuid("No se reconoce el gasto. Actualizá la página."),
  tipo: z.enum(["fijo", "variable"], "Elegí si es fijo o variable."),
});

/**
 * Pasa un gasto de fijo a variable, o al revés, cuando se cargó con el tipo equivocado.
 * También uno pagado: no toca el monto, el pago ni la caja, solo en qué subtotal entra en el
 * reporte de su mes. Los que se cargaron solos son fijos por su rubro, y eso se cambia en
 * Configuración → Rubros de gasto.
 */
export async function cambiarTipoGasto(input: unknown): Promise<ActionResult> {
  const perfil = await requireRol("admin", "tesoreria", "lider");
  const parsed = tipoGastoSchema.safeParse(input);
  if (!parsed.success) return fallo(parsed.error.issues[0].message);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("gastos")
    .update({ tipo: parsed.data.tipo })
    .eq("id", parsed.data.id)
    .eq("org_id", perfil.org_id)
    .eq("automatico", false)
    .neq("estado", "anulado")
    .select("id");

  if (error) return fallo(error);
  if (!data || data.length === 0)
    return fallo("Ese gasto ya no se puede cambiar. Actualizá la página.");

  revalidarGastos();
  revalidatePath("/reportes");
  return ok(undefined);
}

/**
 * Adjunta (o reemplaza) la factura de un gasto. Si ya estaba pagado vuelve a
 * quedar "sin validar" para que Tesorería controle la factura nueva.
 */
export async function adjuntarFacturaGasto(formData: FormData): Promise<ActionResult> {
  const perfil = await requireRol("admin", "tesoreria", "lider");
  const parsedId = z
    .uuid("No se reconoce el gasto.")
    .safeParse(String(formData.get("id") ?? ""));
  if (!parsedId.success) return fallo(parsedId.error.issues[0].message);

  const factura = formData.get("factura");
  if (!(factura instanceof File) || factura.size === 0) {
    return fallo("Elegí el archivo de la factura (PDF o foto).");
  }
  if (!MIME_PERMITIDOS.includes(factura.type)) {
    return fallo("La factura tiene que ser un PDF o una foto (JPG, PNG o WEBP).");
  }
  if (factura.size > TAMANO_MAX_BYTES) {
    return fallo("La factura no puede pesar más de 20 MB.");
  }

  const supabase = await createClient();
  const ruta = rutaFacturaGasto(perfil.org_id, factura.name);
  const { error: errorSubida } = await supabase.storage
    .from("documentos")
    .upload(ruta, factura);
  if (errorSubida) return fallo("No se pudo subir la factura. Probá de nuevo.");

  const { data, error } = await supabase
    .from("gastos")
    .update({
      factura_path: ruta,
      comprobante_validado: false,
      validado_por: null,
      validado_en: null,
    })
    .eq("id", parsedId.data)
    .eq("org_id", perfil.org_id)
    .neq("estado", "anulado")
    .select("id");
  if (error || !data || data.length === 0) {
    await supabase.storage.from("documentos").remove([ruta]);
    if (error) return fallo(error);
    return fallo("Ese gasto ya no admite factura (está anulado). Actualizá la página.");
  }

  revalidatePath("/gastos");
  revalidatePath("/tesoreria");
  return ok(undefined);
}

/* ---------------- Rubros (Tesorería ya no tiene Configuración) ---------------- */

const rubroSchema = z.object({
  nombre: z
    .string()
    .trim()
    .min(2, "Poné el nombre del rubro (por ejemplo: Seguridad).")
    .max(60, "El nombre es muy largo (máximo 60 letras)."),
});

/** Código corto a partir del nombre: "Seguridad privada" → "SEGU". */
function codigoDesdeNombre(nombre: string): string {
  const limpio = nombre
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .trim();
  const palabras = limpio.split(/\s+/).filter(Boolean);
  if (palabras.length === 0) return "RUBRO";
  if (palabras.length === 1) return palabras[0].slice(0, 5);
  return (palabras[0].slice(0, 4) + palabras[1].slice(0, 1)).slice(0, 5);
}

/** "Nuevo rubro" desde Gastos: crea el rubro con un código automático. */
export async function crearRubro(
  input: unknown
): Promise<ActionResult<{ id: string; codigo: string; nombre: string }>> {
  const perfil = await requireRol("admin", "tesoreria", "lider");
  const parsed = rubroSchema.safeParse(input);
  if (!parsed.success) return fallo(parsed.error.issues[0].message);
  const nombre =
    parsed.data.nombre.charAt(0).toUpperCase() + parsed.data.nombre.slice(1);

  const supabase = await createClient();
  const { data: existentes, error: errorLeer } = await supabase
    .from("rubros_gasto")
    .select("id, codigo, nombre, activo")
    .eq("org_id", perfil.org_id);
  if (errorLeer) return fallo(errorLeer);

  const mismoNombre = (existentes ?? []).find(
    (r) => r.nombre.trim().toLowerCase() === nombre.toLowerCase()
  );
  if (mismoNombre) {
    if (!mismoNombre.activo) {
      return fallo(`El rubro ${mismoNombre.nombre} existe pero está desactivado: pedile al Líder que lo reactive.`);
    }
    return ok({ id: mismoNombre.id, codigo: mismoNombre.codigo, nombre: mismoNombre.nombre });
  }

  const usados = new Set((existentes ?? []).map((r) => r.codigo));
  const base = codigoDesdeNombre(nombre);
  let codigo = base;
  for (let i = 2; usados.has(codigo) && i < 100; i++) codigo = `${base}${i}`;

  const { data, error } = await supabase
    .from("rubros_gasto")
    .insert({ org_id: perfil.org_id, codigo, nombre })
    .select("id, codigo, nombre")
    .single();
  if (error) return fallo(error);

  revalidatePath("/gastos");
  return ok(data);
}
