import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileCheck, HandCoins } from "lucide-react";
import { requireRol } from "@/lib/auth";
import { ROLES_COBRAN } from "@/lib/roles";
import { categoriasDeRol, LABEL_CATEGORIA, type CategoriaCliente } from "@/lib/segmentos";
import { createClient } from "@/lib/supabase/server";
import { formatNumero, periodoActual } from "@/lib/format";
import { armarLibresDeuda, leerMes, mesesConLibreDeuda, nombreMesLibre } from "@/lib/libre-deuda";
import { nombreMes } from "@/lib/mes-anterior";
import { marcarLibresDeuda } from "@/lib/actions/libres-deuda";
import { Button } from "@/components/ui/button";
import { Sello } from "@/components/shared/sello";
import { Money } from "@/components/shared/money";
import { BotonImprimir } from "@/components/shared/boton-imprimir";
import { AyudaPdf } from "@/components/libre-deuda/ayuda-pdf";
import { ElegirMes } from "@/components/libre-deuda/elegir-mes";
import { HojaLibreDeuda } from "@/components/libre-deuda/hoja-libre-deuda";

type Props = { params: Promise<{ clienteId: string }>; searchParams: Promise<{ mes?: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Una sola lectura por pedido: la usan el título y la página. */
const leerCliente = cache(async (id: string) => {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase
    .from("clientes")
    .select("id, org_id, codigo, nombre, cuit, categoria")
    .eq("id", id)
    .maybeSingle();
  return data;
});

/** El nombre que toma el PDF al guardarlo: «Libre deuda noviembre de 2026 - 24 Raúl Gabrielli». */
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const cliente = await leerCliente((await params).clienteId);
  const mes = nombreMesLibre(leerMes((await searchParams).mes) ?? periodoActual());
  return { title: cliente ? `Libre deuda ${mes} - ${cliente.codigo} ${cliente.nombre}` : "Libre deuda" };
}

export default async function LibreDeudaPage({ params, searchParams }: Props) {
  // Lo emite quien gestiona al cliente: Administración (puesteros), el Jefe (quinteros y
  // ambulantes) y el Líder (todos). Tesorería no: ve la carpeta, pero no emite (13/12/2026).
  const perfil = await requireRol("admin", "guardia", "lider");
  const { clienteId } = await params;
  const actual = periodoActual();
  // ?mes=2026-11-01: el de un mes que ya pasó (0071). Sin nada, el de hoy.
  const periodo = leerMes((await searchParams).mes) ?? actual;
  const pasado = periodo < actual;

  const cliente = await leerCliente(clienteId);
  if (!cliente || cliente.org_id !== perfil.org_id) notFound();

  const categoria = cliente.categoria as CategoriaCliente;
  if (!categoriasDeRol(perfil.rol).includes(categoria)) {
    const quien = categoria === "puestero" || categoria === "empleado" ? "Administración" : "el Jefe de Portería";
    return (
      <div className="space-y-6 py-10">
        <div className="etiqueta">
          <div className="etiqueta-interior space-y-5 py-10 text-center">
            <h1 className="font-display text-2xl font-semibold">El libre deuda lo emite {quien}</h1>
            <p className="text-lg">
              <strong>{cliente.nombre}</strong> es {LABEL_CATEGORIA[categoria].toLowerCase()}: su cuenta la
              lleva {quien}.
            </p>
            <Button asChild variant="outline" size="lg" className="h-13 px-5 text-base">
              <Link href="/clientes">
                <ArrowLeft className="size-5" />
                Volver
              </Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }
  const puedeCobrar = ROLES_COBRAN.includes(perfil.rol);

  const supabase = await createClient();
  const [{ libres, conDeuda }, configRes, cargosRes] = await Promise.all([
    armarLibresDeuda(supabase, perfil.org_id, [clienteId], periodo),
    supabase.from("configuracion").select("impresion_directa").eq("org_id", perfil.org_id).maybeSingle(),
    supabase.from("cargos").select("periodo, estado, origen").eq("cliente_id", clienteId),
  ]);
  const autoImprimir = Boolean(configRes.data?.impresion_directa);
  const ld = libres[0];
  const deuda = conDeuda[0]?.deuda ?? 0;
  const cargos = cargosRes.data ?? [];
  const meses = mesesConLibreDeuda(cargos, actual);
  // Sin deuda, el de hoy sale siempre, aunque este mes todavía no tenga cargos.
  const debeAlgo = cargos.some((c) => c.estado === "pendiente" || c.estado === "parcial");
  const elegibles = debeAlgo || meses.includes(actual) ? meses : [actual, ...meses];

  // Con deuda no hay libre deuda: lo decimos claro y mandamos a cobrar. Si hasta un mes anterior
  // está al día, ese sí se le puede dar.
  if (!ld) {
    const sinNada = pasado && deuda <= 0;
    return (
      <div className="space-y-6 py-10">
        <div className="etiqueta">
          <div className="etiqueta-interior space-y-6 py-10 text-center">
            {sinNada ? null : <Sello grande estado="debe" texto="Debe" className="mx-auto" />}
            <div className="space-y-2">
              <h1 className="font-display text-2xl font-semibold uppercase tracking-wide">
                No podemos emitir el libre deuda{pasado ? ` de ${nombreMes(periodo)}` : ""}
              </h1>
              {sinNada ? (
                <p className="text-lg">
                  <strong>{cliente.nombre}</strong> (carpeta N° {formatNumero(cliente.codigo)}) no tuvo nada para
                  pagar en {nombreMesLibre(periodo)}.
                </p>
              ) : (
                <p className="text-lg">
                  <strong>{cliente.nombre}</strong> (carpeta N°{" "}
                  {formatNumero(cliente.codigo)}) debe{pasado ? "" : " hoy"}{" "}
                  <Money monto={deuda} className="font-bold text-pendiente" />
                  {pasado ? ` de ${nombreMesLibre(periodo)} o de antes` : ""}.
                </p>
              )}
              {meses.length > 0 ? (
                <p className="text-lg">
                  {sinNada ? "Tiene" : "Pero tiene"} todo pago hasta <strong>{nombreMesLibre(meses[0])}</strong>: ese
                  libre deuda sí se lo podés dar.
                </p>
              ) : sinNada ? null : (
                <p className="text-muted-foreground">
                  Cuando salde todo, el libre deuda sale al toque desde su ficha.
                </p>
              )}
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              {meses.length > 0 ? (
                <Button asChild size="lg" className="h-13 px-6 text-base font-semibold">
                  <Link href={`/libre-deuda/${cliente.id}?mes=${meses[0]}`} replace>
                    <FileCheck className="size-5" />
                    Libre deuda de {nombreMes(meses[0])}
                  </Link>
                </Button>
              ) : null}
              {puedeCobrar && !sinNada ? (
                <Button
                  asChild
                  size="lg"
                  variant={meses.length > 0 ? "outline" : "default"}
                  className="h-13 px-6 text-base font-semibold"
                >
                  <Link href={`/cobranza/${cliente.id}`}>
                    <HandCoins className="size-5" />
                    Cobrar ahora
                  </Link>
                </Button>
              ) : null}
              <Button asChild variant="outline" size="lg" className="h-13 px-5 text-base">
                <Link href={`/clientes/${cliente.id}`}>
                  <ArrowLeft className="size-5" />
                  Volver a la ficha
                </Link>
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* key: cada mes se anota aparte al imprimirlo. */}
      <BotonImprimir
        key={periodo}
        volverA={`/clientes/${cliente.id}`}
        autoImprimir={autoImprimir}
        alImprimir={marcarLibresDeuda.bind(null, [cliente.id], periodo)}
      />
      <div className="no-print mb-6 space-y-3">
        <ElegirMes clienteId={cliente.id} meses={elegibles} activo={periodo} />
        <AyudaPdf />
      </div>
      <HojaLibreDeuda ld={ld} />
    </>
  );
}
