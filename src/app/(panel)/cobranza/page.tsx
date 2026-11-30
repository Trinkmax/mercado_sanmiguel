import Link from "next/link";
import { Footprints, PackageOpen, Truck, Users } from "lucide-react";
import { requireRol } from "@/lib/auth";
import { formatFecha, nivelDeuda, periodoActual } from "@/lib/format";
import { cn } from "@/lib/utils";
import { diaAnteriorValido, hoyCaja, primerDiaCaja } from "@/lib/dia-caja";
import {
  categoriasDeRol,
  type AvanceMes,
  type CategoriaCliente,
} from "@/lib/segmentos";
import { createClient } from "@/lib/supabase/server";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { BotonExportar } from "@/components/shared/boton-exportar";
import { Money } from "@/components/shared/money";
import {
  BuscadorClientes,
  type FilaCliente,
} from "@/components/cobranza/buscador-clientes";
import {
  etiquetasCliente,
  type ConceptoDeCliente,
  type EspacioDeCliente,
} from "@/components/clientes/segmentos-cliente";
import {
  AvisoCajaCerrada,
  AvisoDiaAnterior,
  CajasAnterioresAbiertas,
  type CajaDeHoy,
} from "@/components/cobranza/aviso-caja";

export const metadata = { title: "Cobrar" };

type Sp = Promise<{ cat?: string | string[]; fecha?: string | string[] }>;

function primero(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * /cobranza            → se cobra en la caja de hoy.
 * /cobranza?fecha=…    → carga atrasada: se cobra en la caja de ese día anterior (abierta desde Caja).
 */
export default async function CobranzaPage({ searchParams }: { searchParams: Sp }) {
  const perfil = await requireRol("admin", "guardia", "lider");
  const params = await searchParams;
  const cat = primero(params.cat);
  const supabase = await createClient();

  const esJefe = perfil.rol === "guardia";
  const categorias = categoriasDeRol(perfil.rol);
  const cobraPuesteros = categorias.includes("puestero");
  const cobraQuinteros = categorias.includes("quintero");
  const cobraAmbulantes = categorias.includes("ambulante");
  const hoy = hoyCaja();
  const periodo = periodoActual();
  // Carga atrasada: el día anterior en cuya caja entran los cobros (null = la de hoy).
  const diaCaja = diaAnteriorValido(primero(params.fecha), hoy);
  const fechaCaja = diaCaja ?? hoy;
  const tipoCaja = esJefe ? "guardia" : "administracion";

  const [
    clientesRes,
    deudaRes,
    saldoRes,
    espaciosRes,
    itemsRes,
    avanceRes,
    diariosRes,
    cajaRes,
    anterioresRes,
    cocherasRes,
    ingresosRes,
  ] =
    await Promise.all([
      supabase
        .from("clientes")
        .select("id, codigo, nombre, apodo, categoria, cuit")
        .eq("activo", true)
        .in("categoria", categorias)
        .order("codigo"),
      supabase.from("v_deuda_clientes").select("cliente_id, deuda, deuda_vencida"),
      supabase.from("v_saldo_favor").select("cliente_id, saldo_favor"),
      // El Jefe no lee el plano con clientes (0022): los lugares solo sirven para puesteros.
      cobraPuesteros
        ? supabase
            .from("espacios")
            .select("cliente_id, tipo, numero, medio, propio")
            .not("cliente_id", "is", null)
        : Promise.resolve({ data: null }),
      // Lo que factura (galpones, cocheras…): la fila dice lo mismo que en Clientes.
      cobraPuesteros
        ? supabase
            .from("cliente_conceptos")
            .select("cliente_id, cantidad, conceptos(codigo, activo)")
            .eq("activo", true)
        : Promise.resolve({ data: null }),
      // "2 de 4 · Falta $X": la cuenta es SIEMPRE la de v_avance_mes.
      cobraQuinteros
        ? supabase
            .from("v_avance_mes")
            .select("cliente_id, total, pagado, falta, cuotas, cuotas_cubiertas, cuota_sugerida")
            .eq("periodo", periodo)
        : Promise.resolve({ data: null }),
      // Último día pago de cada ambulante: UNA fila por ambulante (0023). Traer los cargos
      // sueltos chocaba con el tope de 1000 filas y "Pagó hoy" salía mal.
      cobraAmbulantes
        ? supabase.from("v_ultimo_pago_ambulante").select("cliente_id, pago_hasta")
        : Promise.resolve({ data: null }),
      supabase
        .from("cajas")
        .select("id, estado, reapertura_solicitada_en")
        .eq("tipo", tipoCaja)
        .eq("fecha", fechaCaja)
        .maybeSingle(),
      // Viendo hoy: cajas de días anteriores que están abiertas (se puede cobrar en ellas).
      diaCaja
        ? Promise.resolve({ data: null })
        : supabase
            .from("cajas")
            .select("fecha")
            .eq("tipo", tipoCaja)
            .eq("estado", "abierta")
            .lt("fecha", hoy)
            .gte("fecha", primerDiaCaja(hoy))
            .order("fecha", { ascending: true })
            .limit(31),
      // 0052: el Jefe cobra la cochera de cualquier cliente que tenga una (lo que debe DE COCHERA).
      esJefe ? supabase.rpc("cocheras_para_cobrar") : Promise.resolve({ data: null }),
      // 0053: lo que se cobra sin cliente (venta de vacíos y tarimas…): Administración y el Líder.
      esJefe
        ? Promise.resolve({ data: null })
        : supabase
            .from("conceptos")
            .select("id, codigo, nombre")
            .eq("org_id", perfil.org_id)
            .eq("tipo", "ingreso")
            .eq("activo", true)
            .order("orden_imputacion")
            .order("nombre"),
    ]);

  // Lo que cobró HOY quien está mirando (su caja del día; en una carga atrasada, la de ese día).
  let hoyTotal = 0;
  const recibosHoy = new Set<string>();
  const quinterosHoy = new Set<string>();
  const ambulantesHoy = new Set<string>();
  // Jefe: cocheras de puesteros y empleados (no los lee: su cliente viene vacío).
  const cocherasHoy = new Set<string>();
  // Caja de portería ya recibida en la caja de Administración: el "Juntaste hoy" de Inicio y de
  // Caja la suma; "Hoy cobraste" no (son tus cobros), y la fila lo aclara para que no parezca
  // que falta plata. Misma cuenta que calcular_arqueo (efectivo + transferencia rendidos).
  let porteriaRecibida = 0;
  if (cajaRes.data) {
    const [{ data: pagosHoy }, { data: rendidas }] = await Promise.all([
      supabase
        .from("pagos")
        .select("lote_id, monto, cliente_id, clientes(categoria)")
        .eq("caja_id", cajaRes.data.id)
        .eq("recibido_por", perfil.user_id)
        .eq("anulado", false),
      esJefe
        ? Promise.resolve({ data: null })
        : supabase
            .from("cajas")
            .select("total_efectivo, total_transferencia")
            .eq("caja_destino_id", cajaRes.data.id)
            .in("estado", ["integrada", "validada"]),
    ]);
    for (const r of rendidas ?? []) {
      porteriaRecibida += Number(r.total_efectivo ?? 0) + Number(r.total_transferencia ?? 0);
    }
    for (const p of pagosHoy ?? []) {
      hoyTotal += Number(p.monto);
      recibosHoy.add(p.lote_id);
      if (p.clientes?.categoria === "quintero") quinterosHoy.add(p.cliente_id);
      else if (p.clientes?.categoria === "ambulante") ambulantesHoy.add(p.cliente_id);
      else if (esJefe) cocherasHoy.add(p.cliente_id);
    }
  }

  const deudaPorCliente = new Map<string, { deuda: number; vencida: number }>();
  for (const f of deudaRes.data ?? []) {
    if (f.cliente_id) {
      deudaPorCliente.set(f.cliente_id, {
        deuda: Number(f.deuda ?? 0),
        vencida: Number(f.deuda_vencida ?? 0),
      });
    }
  }
  const saldoPorCliente = new Map<string, number>();
  for (const f of saldoRes.data ?? []) {
    if (f.cliente_id) saldoPorCliente.set(f.cliente_id, Number(f.saldo_favor ?? 0));
  }

  // Lugares de cada puestero con el MISMO texto y orden que el listado de Clientes
  // ("Puestos 46 · 48 · 50 · 52 · Local 3 · 1 galpón"): de menor a mayor, no por el plano.
  const espaciosPorCliente = new Map<string, EspacioDeCliente[]>();
  for (const e of espaciosRes.data ?? []) {
    if (!e.cliente_id) continue;
    const l = espaciosPorCliente.get(e.cliente_id) ?? [];
    l.push({ tipo: e.tipo, numero: e.numero, medio: e.medio, propio: Boolean(e.propio) });
    espaciosPorCliente.set(e.cliente_id, l);
  }
  const conceptosPorCliente = new Map<string, ConceptoDeCliente[]>();
  for (const i of itemsRes.data ?? []) {
    if (!i.conceptos?.activo) continue;
    const l = conceptosPorCliente.get(i.cliente_id) ?? [];
    l.push({ codigo: i.conceptos.codigo, cantidad: Number(i.cantidad) });
    conceptosPorCliente.set(i.cliente_id, l);
  }

  const avancePorCliente = new Map<string, AvanceMes>();
  for (const a of avanceRes.data ?? []) {
    if (!a.cliente_id) continue;
    avancePorCliente.set(a.cliente_id, {
      total: Number(a.total ?? 0),
      pagado: Number(a.pagado ?? 0),
      falta: Number(a.falta ?? 0),
      cuotas: Number(a.cuotas ?? 1),
      cuotas_cubiertas: Number(a.cuotas_cubiertas ?? 0),
      cuota_sugerida: Number(a.cuota_sugerida ?? 0),
    });
  }

  const pagoHastaPorCliente = new Map<string, string>();
  for (const c of diariosRes.data ?? []) {
    if (c.cliente_id && c.pago_hasta) pagoHastaPorCliente.set(c.cliente_id, c.pago_hasta);
  }

  const cajaHoy: CajaDeHoy = cajaRes.data
    ? { estado: cajaRes.data.estado, reaperturaPedida: Boolean(cajaRes.data.reapertura_solicitada_en) }
    : null;

  const filas: FilaCliente[] = (clientesRes.data ?? []).map((c) => {
    const d = deudaPorCliente.get(c.id) ?? { deuda: 0, vencida: 0 };
    const saldo = saldoPorCliente.get(c.id) ?? 0;
    const espacios = espaciosPorCliente.get(c.id) ?? [];
    return {
      id: c.id,
      codigo: c.codigo,
      nombre: c.nombre,
      apodo: c.apodo,
      categoria: c.categoria as CategoriaCliente,
      cuit: c.cuit,
      deuda: Math.max(Math.round((d.deuda - saldo) * 100) / 100, 0),
      nivel: nivelDeuda({ deuda: d.deuda, deudaVencida: d.vencida, saldoFavor: saldo }),
      numerosPlano: espacios.flatMap((e) => (e.numero ? [e.numero] : [])),
      lugares: etiquetasCliente(espacios, conceptosPorCliente.get(c.id) ?? [], c.categoria),
      avance: avancePorCliente.get(c.id) ?? null,
      pagoHasta: pagoHastaPorCliente.get(c.id) ?? null,
    };
  });

  // Primero lo que hay que cobrar: los que deben (quinteros: lo que falta del mes;
  // ambulantes: los que hoy no pagaron), después por número de carpeta.
  const peso = (f: FilaCliente) =>
    f.categoria === "ambulante"
      ? (f.pagoHasta !== null && f.pagoHasta >= hoy ? 0 : 1)
      : f.categoria === "quintero"
        ? Math.max(f.avance?.falta ?? 0, f.deuda)
        : f.deuda;
  filas.sort((a, b) => peso(b) - peso(a) || a.codigo - b.codigo);

  // Pestaña «Cocheras» del Jefe: cualquier cliente con cochera y lo que debe de cochera.
  const filasCocheras: FilaCliente[] | undefined = esJefe
    ? (cocherasRes.data ?? [])
        .map((c) => {
          const deuda = Number(c.deuda ?? 0);
          const vencida = Number(c.deuda_vencida ?? 0);
          return {
            id: c.cliente_id,
            codigo: c.codigo,
            nombre: c.nombre,
            apodo: c.apodo,
            categoria: c.categoria as CategoriaCliente,
            cuit: c.cuit,
            deuda,
            nivel: nivelDeuda({ deuda, deudaVencida: vencida, saldoFavor: 0 }),
            // "Cochera 12 · 14" → se busca también por el número de la cochera.
            numerosPlano: (c.cocheras ?? "").split(" · ").map((t) => t.replace(/^Cochera /, "")).filter(Boolean),
            lugares: c.cocheras ? [c.cocheras.replace(/ · Cochera /g, " · ")] : ["Cochera sin número"],
            avance: null,
            pagoHasta: null,
          };
        })
        .sort((a, b) => b.deuda - a.deuda || a.codigo - b.codigo)
    : undefined;
  const conceptosIngreso = ingresosRes.data ?? [];

  const categoriaInicial: CategoriaCliente | "cocheras" =
    cat === "cocheras" && filasCocheras
      ? "cocheras"
      : cat && categorias.includes(cat as CategoriaCliente)
        ? (cat as CategoriaCliente)
        : categorias[0];

  const descripcion = esJefe
    ? "Buscá al quintero, al ambulante o la cochera y cobrá en tres toques."
    : perfil.rol === "lider"
      ? "Puesteros, quinteros, ambulantes y empleados. Lo que cobres va a la caja de Administración."
      : "Buscá el puesto y cobrá en tres toques.";

  return (
    <div className="space-y-8">
      <PageHeader titulo="Cobrar" descripcion={descripcion}>
        {esJefe || perfil.rol === "lider" ? (
          <Button asChild size="lg" variant="outline" className="h-12 px-5 text-base font-semibold">
            <Link href="/clientes/nuevo?categoria=ambulante">
              <Footprints className="size-5" strokeWidth={2} />
              Nuevo ambulante
            </Link>
          </Button>
        ) : null}
        {!esJefe ? (
          <BotonExportar dataset="pagos" periodo={periodo} label="Cobros del mes (.xlsx)" />
        ) : null}
      </PageHeader>

      {diaCaja ? (
        <AvisoDiaAnterior
          fecha={diaCaja}
          caja={cajaHoy}
          rol={perfil.rol}
          volverAHoy={cat ? `/cobranza?cat=${encodeURIComponent(cat)}` : "/cobranza"}
          className="-mt-4"
        />
      ) : (
        <>
          <AvisoCajaCerrada caja={cajaHoy} rol={perfil.rol} className="-mt-4" />
          <CajasAnterioresAbiertas
            fechas={(anterioresRes.data ?? []).map((c) => c.fecha)}
            className="-mt-4"
          />
        </>
      )}

      {esJefe || hoyTotal > 0 ? (
        <div data-tour="cobranza-hoy" className="-mt-4 space-y-1 rounded-lg border bg-card px-4 py-3">
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            {hoyTotal > 0 ? (
              <>
                <span className="text-muted-foreground">
                  {diaCaja ? `En la caja del ${formatFecha(diaCaja)} cargaste` : "Hoy cobraste"}
                </span>
                <Money monto={hoyTotal} className="text-xl font-bold" />
                <span className="text-sm text-muted-foreground">
                  {esJefe
                    ? `· ${ambulantesHoy.size} ${ambulantesHoy.size === 1 ? "ambulante" : "ambulantes"} · ${quinterosHoy.size} ${quinterosHoy.size === 1 ? "quintero" : "quinteros"}${
                        cocherasHoy.size > 0
                          ? ` · ${cocherasHoy.size} ${cocherasHoy.size === 1 ? "cochera" : "cocheras"}`
                          : ""
                      }`
                    : `· ${recibosHoy.size} ${recibosHoy.size === 1 ? "recibo" : "recibos"}`}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">
                {diaCaja
                  ? `Todavía no cargaste cobros en la caja del ${formatFecha(diaCaja)}.`
                  : "Hoy todavía no cobraste nada."}
              </span>
            )}
          </p>
          {porteriaRecibida > 0.009 ? (
            <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
              <span>
                No incluye la caja de portería recibida (
                <Money monto={porteriaRecibida} className="font-semibold text-foreground" />
                ).
              </span>
              <Link
                href={diaCaja ? `/caja?fecha=${diaCaja}&tipo=${tipoCaja}` : "/caja"}
                className="inline-flex items-center font-medium text-primary underline-offset-4 hover:underline pointer-coarse:min-h-[44px]"
              >
                Ver la caja del día
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}

      {!esJefe ? (
        <CobrosSinCliente
          bono={perfil.rol === "admin" ? `/cobranza/bono${diaCaja ? `?fecha=${diaCaja}` : ""}` : "/porteria"}
          bonoAclaracion={perfil.rol === "admin" ? "va a tu caja" : "en Portería"}
          conceptos={conceptosIngreso.map((c) => ({
            nombre: c.nombre,
            href: `/cobranza/ingreso?concepto=${encodeURIComponent(c.codigo)}${diaCaja ? `&fecha=${diaCaja}` : ""}`,
          }))}
        />
      ) : null}

      {filas.length === 0 && !filasCocheras?.length ? (
        <EmptyState
          icono={Users}
          titulo={
            esJefe ? "Todavía no hay quinteros ni ambulantes" : "Todavía no hay clientes activos"
          }
          descripcion={
            esJefe
              ? "Cuando se carguen quinteros y ambulantes (Quinteros y ambulantes → Nuevo) van a aparecer acá."
              : "Cargá los clientes desde Clientes para empezar a cobrar."
          }
        >
          {esJefe ? (
            <Button asChild size="lg" className="h-12 px-5 text-base font-semibold">
              <Link href="/clientes/nuevo?categoria=ambulante">
                <Footprints className="size-5" strokeWidth={2} />
                Nuevo ambulante
              </Link>
            </Button>
          ) : null}
        </EmptyState>
      ) : (
        <BuscadorClientes
          clientes={filas}
          categorias={categorias}
          categoriaInicial={categoriaInicial}
          cocheras={filasCocheras}
          hoy={hoy}
          fechaCaja={diaCaja ?? undefined}
          // Corto para que entre entero en un celular de 360 px; el aria-label dice todo.
          placeholder={esJefe ? "Nombre, apodo, N° de carpeta o DNI" : "Nombre, apodo, N° de puesto o DNI"}
          etiqueta={
            esJefe
              ? "Buscá al quintero, ambulante o al de la cochera por nombre, apodo, N° de carpeta, N° de cochera o DNI"
              : "Buscá por nombre, apodo, N° de puesto, N° de carpeta o DNI/CUIT"
          }
          buscaPuestos={cobraPuesteros}
        />
      )}
    </div>
  );
}

/**
 * Lo que Administración (y el Líder) cobra sin cliente: el bono camioneros (0052; el Líder lo
 * cobra en Portería) y los conceptos de ingreso, como la venta de vacíos y tarimas (0053).
 * Botones grandes arriba de la lista: no hace falta buscar a nadie.
 */
function CobrosSinCliente({
  bono,
  bonoAclaracion,
  conceptos,
}: {
  bono: string;
  bonoAclaracion: string;
  conceptos: { nombre: string; href: string }[];
}) {
  const boton =
    "h-auto min-h-14 justify-start gap-3 px-4 py-2 text-left text-base font-semibold whitespace-normal";
  return (
    <section
      aria-labelledby="titulo-sin-cliente"
      className="-mt-4 space-y-2 rounded-lg border bg-card px-4 py-3"
      data-tour="cobranza-sin-cliente"
    >
      <p id="titulo-sin-cliente" className="text-sm font-medium text-muted-foreground">
        Sin cliente (no se le carga a nadie):
      </p>
      <div className={cn("grid gap-2", conceptos.length > 0 ? "sm:grid-cols-2" : "")}>
        <Button asChild variant="outline" className={boton}>
          <Link href={bono}>
            <Truck className="size-6 shrink-0 text-primary" strokeWidth={1.9} />
            <span className="min-w-0">
              <span className="block">Bono camioneros</span>
              <span className="block text-sm font-normal text-muted-foreground">{bonoAclaracion}</span>
            </span>
          </Link>
        </Button>
        {conceptos.map((c) => (
          <Button key={c.href} asChild variant="outline" className={boton}>
            <Link href={c.href}>
              <PackageOpen className="size-6 shrink-0 text-primary" strokeWidth={1.9} />
              <span className="min-w-0">
                <span className="block">{c.nombre}</span>
                <span className="block text-sm font-normal text-muted-foreground">escribís el monto</span>
              </span>
            </Link>
          </Button>
        ))}
      </div>
    </section>
  );
}
