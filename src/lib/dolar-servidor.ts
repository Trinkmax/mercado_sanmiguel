import "server-only";
import type { Cotizaciones, Punta } from "@/lib/dolar";

/*
 * Cotización del dólar en vivo (0072). DolarHoy no tiene una API pública: se lee su portada
 * (los cuadros «Dólar blue» y «Dólar Oficial», compra y venta). Si DolarHoy no responde o
 * cambia su página, se usa DolarApi (que toma el blue de DolarHoy) y la pantalla dice de dónde
 * salió. Se guarda 60 segundos en memoria: abrir varias ventanas de pago no vuelve a pedirla.
 */

const URL_DOLARHOY = "https://dolarhoy.com/";
const URL_DOLARAPI = "https://dolarapi.com/v1/dolares";
const VIGENCIA_MS = 60_000;
const ESPERA_MS = 8_000;

let guardada: { datos: Cotizaciones; en: number } | null = null;
let enCurso: Promise<Cotizaciones> | null = null;

/** "$1.685" · "1.685,50" → 1685 · 1685.5 */
function numeroAR(texto: string): number | null {
  const limpio = texto.replace(/[^\d.,]/g, "");
  if (!limpio) return null;
  const n = Number(limpio.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** Una cotización con sentido (evita tomar un porcentaje u otro número de la página). */
function puntaValida(compra: number | null, venta: number | null): Punta | null {
  if (compra === null || venta === null) return null;
  if (compra < 10 || venta < 10 || compra > 1_000_000 || venta > 1_000_000) return null;
  if (venta < compra * 0.8 || venta > compra * 1.5) return null;
  return { compra, venta };
}

/** Compra y venta del primer cuadro que enlaza a `href` y trae los dos valores. */
function cuadroDolarHoy(html: string, href: string): Punta | null {
  let desde = 0;
  for (let i = 0; i < 6; i++) {
    const pos = html.indexOf(`href="${href}"`, desde);
    if (pos < 0) return null;
    const trozo = html.slice(pos, pos + 2500);
    const compra = /class="compra"[\s\S]*?class="val">\s*([^<]+)</.exec(trozo)?.[1];
    const venta = /class="venta"[\s\S]*?class="val">\s*([^<]+)</.exec(trozo)?.[1];
    const punta = puntaValida(compra ? numeroAR(compra) : null, venta ? numeroAR(venta) : null);
    if (punta) return punta;
    desde = pos + href.length;
  }
  return null;
}

/** "Actualizado por última vez: 15/12/26 03:16 PM" → ISO con huso argentino. */
function actualizadoDolarHoy(html: string): string | null {
  const m = /Actualizado por última vez:\s*(\d{2})\/(\d{2})\/(\d{2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(html);
  if (!m) return null;
  const [, dd, mm, aa, hh, mi, ampm] = m;
  let hora = Number(hh);
  if (ampm) {
    const pm = ampm.toUpperCase() === "PM";
    if (pm && hora < 12) hora += 12;
    if (!pm && hora === 12) hora = 0;
  }
  return `20${aa}-${mm}-${dd}T${String(hora).padStart(2, "0")}:${mi}:00-03:00`;
}

async function pedir(url: string, json: boolean): Promise<string | unknown> {
  const res = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(ESPERA_MS),
    headers: {
      // Un navegador común: la portada de DolarHoy responde igual a todos.
      "User-Agent": "Mozilla/5.0 (compatible; cotizacion-dolar/1.0)",
      Accept: json ? "application/json" : "text/html",
    },
  });
  if (!res.ok) throw new Error(`${url} respondió ${res.status}`);
  return json ? res.json() : res.text();
}

async function desdeDolarHoy(): Promise<Cotizaciones> {
  const html = String(await pedir(URL_DOLARHOY, false));
  const blue = cuadroDolarHoy(html, "/cotizaciondolarblue");
  const oficial = cuadroDolarHoy(html, "/cotizaciondolaroficial");
  if (!blue && !oficial) throw new Error("DolarHoy cambió su página: no se encontraron las cotizaciones");
  return {
    blue,
    oficial,
    actualizado: actualizadoDolarHoy(html),
    fuente: "DolarHoy",
    consultado: new Date().toISOString(),
  };
}

type FilaDolarApi = { casa?: string; compra?: number; venta?: number; fechaActualizacion?: string };

async function desdeDolarApi(): Promise<Cotizaciones> {
  const filas = (await pedir(URL_DOLARAPI, true)) as FilaDolarApi[];
  const de = (casa: string) => filas.find((f) => f.casa === casa);
  const punta = (f: FilaDolarApi | undefined) =>
    f ? puntaValida(Number(f.compra ?? NaN) || null, Number(f.venta ?? NaN) || null) : null;
  const blue = punta(de("blue"));
  const oficial = punta(de("oficial"));
  if (!blue && !oficial) throw new Error("DolarApi no trajo cotizaciones");
  return {
    blue,
    oficial,
    actualizado: de("blue")?.fechaActualizacion ?? de("oficial")?.fechaActualizacion ?? null,
    fuente: "DolarApi",
    consultado: new Date().toISOString(),
  };
}

/**
 * Blue y oficial (compra y venta). Primero DolarHoy; si falla, DolarApi. Si fallan las dos,
 * devuelve la última que se trajo (aunque sea vieja) o tira el error.
 */
export async function obtenerCotizaciones(forzar = false): Promise<Cotizaciones> {
  if (!forzar && guardada && Date.now() - guardada.en < VIGENCIA_MS) return guardada.datos;
  if (enCurso) return enCurso;
  enCurso = (async () => {
    try {
      let datos: Cotizaciones;
      try {
        datos = await desdeDolarHoy();
        // DolarHoy a veces no muestra el oficial en la portada: se completa con DolarApi.
        if (!datos.oficial || !datos.blue) {
          const respaldo = await desdeDolarApi().catch(() => null);
          if (respaldo) datos = { ...datos, blue: datos.blue ?? respaldo.blue, oficial: datos.oficial ?? respaldo.oficial };
        }
      } catch (e) {
        console.error("cotizacion DolarHoy", e instanceof Error ? e.message : e);
        datos = await desdeDolarApi();
      }
      guardada = { datos, en: Date.now() };
      return datos;
    } catch (e) {
      if (guardada) return guardada.datos;
      throw e;
    } finally {
      enCurso = null;
    }
  })();
  return enCurso;
}
