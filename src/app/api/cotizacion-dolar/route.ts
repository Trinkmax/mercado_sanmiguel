import type { NextRequest } from "next/server";
import { getPerfil } from "@/lib/auth";
import { obtenerCotizaciones } from "@/lib/dolar-servidor";

/**
 * GET /api/cotizacion-dolar[?actualizar=1]
 * Dólar blue y oficial (compra y venta) de DolarHoy, para pagar un gasto en dólares (0072).
 * Solo con sesión iniciada (no es un proxy abierto). Respuesta: { ok, datos } o { ok: false, error }.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const perfil = await getPerfil();
  if (!perfil) {
    return Response.json({ ok: false, error: "Tenés que iniciar sesión." }, { status: 401 });
  }
  const forzar = request.nextUrl.searchParams.get("actualizar") === "1";
  try {
    const datos = await obtenerCotizaciones(forzar);
    return Response.json({ ok: true, datos }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("cotizacion-dolar", e instanceof Error ? e.message : e);
    return Response.json(
      { ok: false, error: "No pudimos traer la cotización de DolarHoy. Escribí el valor a mano." },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}
