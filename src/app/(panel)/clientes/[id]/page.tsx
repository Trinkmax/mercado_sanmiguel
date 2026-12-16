import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileCheck, HandCoins, Info, ReceiptText, ShieldQuestion, TriangleAlert, Zap } from "lucide-react";
import { aplicaDirecto, requireRol, type Rol } from "@/lib/auth";
import { ROLES_COBRAN, ROLES_GESTION_CLIENTES, ROLES_VEN_CLIENTES } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";
import {
  formatARS,
  formatFecha,
  formatFechaHora,
  hoyISO,
  labelPeriodo,
  nivelDeuda,
  periodoActual,
  saldoCargo,
  SELLO_NIVEL_DEUDA,
  sumarMeses,
} from "@/lib/format";
import { categoriasQueVe, type CategoriaCliente } from "@/lib/segmentos";
import { primerMesDelSistema, textoPrimerMes } from "@/lib/deuda-pasada";
import { MESES_ATRAS, mesesParaCargar, nombreMes, renglonDeCarpeta, vencimientoEnMes } from "@/lib/mes-anterior";
import { decisionBeneficio } from "@/lib/beneficio";
import { mesesConLibreDeuda } from "@/lib/libre-deuda";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/shared/page-header";
import { Codigo } from "@/components/shared/codigo";
import { Money } from "@/components/shared/money";
import { Sello } from "@/components/shared/sello";
import { EmptyState } from "@/components/shared/empty-state";
import { BotonExportar } from "@/components/shared/boton-exportar";
import { EditarClienteDialog } from "@/components/clientes/editar-cliente-dialog";
import { BajaCliente } from "@/components/clientes/baja-cliente";
import { AplicarSaldoFavor } from "@/components/clientes/aplicar-saldo-favor";
import { BannerDeuda, resumenDeudaActiva } from "@/components/clientes/banner-deuda";
import {
  CambiosPendientesCliente,
  type CambioDeCliente,
} from "@/components/clientes/cambios-pendientes-cliente";
import { DeudaPasada } from "@/components/clientes/deuda-pasada";
import { AnularDeuda } from "@/components/clientes/anular-deuda";
import { CargarMesAnterior } from "@/components/clientes/cargar-mes-anterior";
import { NoVino } from "@/components/cobranza/no-vino";
import { CorregirCargo, type CargoParaCorregir } from "@/components/clientes/corregir-cargo";
import { CorregirMesPasado, VolverACargar, type CargoPasado } from "@/components/clientes/corregir-mes-pasado";
import { PerdidaBeneficio } from "@/components/clientes/perdida-beneficio";
import { ConceptosCliente } from "@/components/clientes/conceptos-cliente";
import type { CargoDelMes, MesGenerado } from "@/components/clientes/rige-desde";
import { DocumentosCliente } from "@/components/clientes/documentos-cliente";
import { PagosRecibidos } from "@/components/clientes/pagos-recibidos";
import { QuePagaLectura } from "@/components/clientes/que-paga-lectura";
import { ChipCategoria } from "@/components/clientes/chip-categoria";
import { RegistrosCliente } from "@/components/clientes/registros-cliente";
import { CircularesCliente } from "@/components/clientes/circulares-cliente";
import {
  MedidoresCliente,
  type AbonoEnergia,
  type MedidorConLectura,
} from "@/components/clientes/medidores-cliente";
import {
  LABEL_TIPO_PERSONA,
  conceptoAsignablePorRol,
  conceptoSigueConCategoria,
  labelCategoria,
} from "@/components/clientes/constantes";
import { DescripcionCargo } from "@/components/cobranza/descripcion-cargo";
import { BotonCedulon } from "@/components/energia/boton-cedulon";
import { EnElPlano } from "@/components/mapa/en-el-plano";
import { conArticulo, etiquetaEspacio, etiquetaEspacios, listaConY } from "@/components/mapa/geometria";
import type { TipoEspacio } from "@/components/mapa/tipos";

export const metadata = { title: "Ficha del cliente" };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Los lugares del plano que se asignan a un cliente. */
const TIPOS_LUGAR: string[] = ["puesto", "bar", "local", "contenedor", "galpon", "invernadero", "cochera", "quinta"];

/**
 * Estado que se muestra en el sello de un cargo: vencido si pasó la fecha. El reconocimiento de
 * deuda no se vence: tiene un plan de pago acordado (0055).
 */
function estadoCargo(cargo: { estado: string; vencimiento: string; reconocimiento: boolean }, hoy: string): string {
  if (
    (cargo.estado === "pendiente" || cargo.estado === "parcial") &&
    cargo.vencimiento < hoy &&
    !cargo.reconocimiento
  ) {
    return "vencido";
  }
  return cargo.estado;
}

/**
 * Beneficio por pago en término de un cargo, para que la fila cierre a la vista
 * (importe − beneficio − pagado = saldo):
 *  - pagado con beneficio: lo que no hizo falta pagar (monto − pagado);
 *  - pendiente o parcial en término: lo que se ahorra si termina de pagar antes del vencimiento.
 * Vencido: ya no hay beneficio (debe el importe completo, lo dice el aviso de arriba), salvo que el
 * Líder haya decidido que no lo pierda (0070).
 */
function beneficioDelCargo(
  c: { estado: string; monto: number; monto_pagado: number; descuento_pronto_pago: number },
  saldo: number
): number {
  if (!(c.descuento_pronto_pago > 0)) return 0;
  const sinPagar = Math.max(c.monto - c.monto_pagado, 0);
  if (c.estado === "pagado") return Math.round(sinPagar * 100) / 100;
  if (c.estado === "pendiente" || c.estado === "parcial") return Math.round(Math.max(sinPagar - saldo, 0) * 100) / 100;
  return 0;
}

/**
 * Cuándo vence un mes de la cuenta: lo que está en pie (lo anulado no manda). Un cargo con otra
 * fecha (lo que se le cargó o se le corrigió después) la dice en su renglón.
 */
function vencimientoDelMes(cargos: { estado: string; vencimiento: string }[]): string {
  return (cargos.find((c) => c.estado !== "anulado") ?? cargos[0]).vencimiento;
}

/** Pantalla simple (no 404) cuando el cliente es de otra categoría (§6 M4-2). */
function FueraDeAlcance({ titulo, descripcion }: { titulo: string; descripcion: string }) {
  return (
    <div className="space-y-8">
      <EmptyState icono={ShieldQuestion} titulo={titulo} descripcion={descripcion} className="py-16">
        <Button asChild size="lg" className="h-12 px-6 text-base font-semibold">
          <Link href="/clientes">
            <ArrowLeft className="size-5" />
            Volver
          </Link>
        </Button>
      </EmptyState>
    </div>
  );
}

/** "Rechazados hace poco" = revisados en los últimos 15 días. */
const DIAS_RECHAZADOS = 15;

/** Claves de los grupos «Deuda pasada» y «Reconocimiento de deuda» en Cuenta (los demás grupos son períodos "YYYY-MM-01"). */
const GRUPO_DEUDA_PASADA = "deuda-pasada";
const GRUPO_RECONOCIMIENTO = "reconocimiento";

function desdeRechazados(): string {
  return new Date(Date.now() - DIAS_RECHAZADOS * 86_400_000).toISOString();
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * Pestaña Medidores (Energía, §4.7: de Administración para todas las categorías): los
 * medidores con su lugar del plano EN VIVO (si se renumera el puesto o se marca propio, la
 * ficha lo muestra igual que Energía), la última lectura y el estado del abono (ABEN).
 */
async function datosEnergia(
  supabase: Supabase,
  clienteId: string
): Promise<{ medidores: MedidorConLectura[]; abono: AbonoEnergia; ultimoPeriodo: string | null }> {
  const [medidoresRes, abenRes, pendientesRes] = await Promise.all([
    supabase
      .from("medidores")
      .select("id, numero, ubicacion, espacio_id, activo, espacio:espacios(tipo, numero, medio, propio)")
      .eq("cliente_id", clienteId)
      .order("numero"),
    supabase
      .from("conceptos")
      .select("id, precio, activo")
      .eq("codigo", "ABEN")
      .maybeSingle(),
    supabase
      .from("cambios_pendientes")
      .select("entidad_id, datos")
      .eq("cliente_id", clienteId)
      .eq("entidad", "cliente_concepto")
      .eq("estado", "pendiente"),
  ]);
  const medidores = medidoresRes.data ?? [];
  const aben = abenRes.data?.activo ? abenRes.data : null;

  const { data: itemAben } = aben
    ? await supabase
        .from("cliente_conceptos")
        .select("id, activo")
        .eq("cliente_id", clienteId)
        .eq("concepto_id", aben.id)
        .maybeSingle()
    : { data: null };
  const abonoPendiente = (pendientesRes.data ?? []).some(
    (c) =>
      (aben && (c.datos as { concepto_id?: string } | null)?.concepto_id === aben.id) ||
      (itemAben && c.entidad_id === itemAben.id)
  );

  // Última lectura conocida de cada medidor (pocos por cliente: sin tope de filas).
  let ultimoPeriodo: string | null = null;
  const ultimaPorMedidor = new Map<string, { lectura_actual: number; periodo: string; fecha_lectura: string }>();
  if (medidores.length > 0) {
    const { data: lecturas } = await supabase
      .from("lecturas")
      .select("medidor_id, lectura_actual, periodo, fecha_lectura")
      .in(
        "medidor_id",
        medidores.map((m) => m.id)
      )
      .order("periodo", { ascending: false });
    for (const l of lecturas ?? []) {
      if (!ultimoPeriodo || l.periodo > ultimoPeriodo) ultimoPeriodo = l.periodo;
      if (!ultimaPorMedidor.has(l.medidor_id)) {
        ultimaPorMedidor.set(l.medidor_id, {
          lectura_actual: Number(l.lectura_actual),
          periodo: l.periodo,
          fecha_lectura: l.fecha_lectura,
        });
      }
    }
  }

  return {
    medidores: medidores.map((m) => ({
      id: m.id,
      numero: m.numero,
      // El lugar del plano se calcula en vivo; el texto guardado queda para "otro lugar".
      ubicacion: m.espacio ? etiquetaEspacio(m.espacio) : m.ubicacion,
      espacioId: m.espacio_id,
      activo: m.activo,
      ultimaLectura: ultimaPorMedidor.get(m.id) ?? null,
    })),
    abono: {
      precio: aben ? Number(aben.precio) : null,
      exento: Boolean(itemAben && !itemAben.activo),
      pendiente: abonoPendiente,
    },
    // El cedulón sale del último mes con alguna lectura cargada (0063: a mes vencido).
    ultimoPeriodo,
  };
}

/**
 * Administración y un quintero (o ambulante): la carpeta es del Jefe de Portería, pero
 * Energía es de Administración para todos (§4.7, I1/C8). Ficha reducida: solo medidores
 * y abono, en vez de "Este cliente es de Portería" sin salida.
 */
async function FichaSoloEnergia({
  supabase,
  cliente,
  categoria,
  rol,
}: {
  supabase: Supabase;
  cliente: { id: string; codigo: number; nombre: string; activo: boolean };
  categoria: CategoriaCliente;
  rol: Rol;
}) {
  const [{ medidores, abono, ultimoPeriodo }, espaciosRes] = await Promise.all([
    datosEnergia(supabase, cliente.id),
    supabase.from("espacios").select("id").eq("cliente_id", cliente.id),
  ]);
  return (
    <div className="space-y-6">
      <div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Codigo codigo={`N° ${cliente.codigo}`} />
          <ChipCategoria categoria={categoria} className="py-1 text-sm" />
          {!cliente.activo ? <Sello estado="inactivo" texto="Dado de baja" /> : null}
        </div>
        <PageHeader
          titulo={cliente.nombre}
          descripcion="Su carpeta y sus cobros los maneja el Jefe de Portería. Desde acá manejás solo su energía: medidores y abono."
          className="pb-2"
        >
          <Button asChild variant="outline" size="lg" className="h-12 px-5 text-base">
            <Link href="/energia">
              <ArrowLeft className="size-5" />
              Volver a Energía
            </Link>
          </Button>
        </PageHeader>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <Zap className="size-5 text-muted-foreground" strokeWidth={1.9} />
          Medidores y abono de energía
        </div>
        {ultimoPeriodo ? <BotonCedulon clienteId={cliente.id} periodo={ultimoPeriodo} /> : null}
      </div>
      <MedidoresCliente
        clienteId={cliente.id}
        medidores={medidores}
        espaciosCliente={(espaciosRes.data ?? []).map((e) => e.id)}
        abono={abono}
        rol={rol}
        ambulante={categoria === "ambulante"}
        empleado={categoria === "empleado"}
      />
    </div>
  );
}

export default async function FichaClientePage({ params, searchParams }: Props) {
  const perfil = await requireRol(...ROLES_VEN_CLIENTES);
  const { id } = await params;
  const { tab } = await searchParams;
  if (!UUID.test(id)) notFound();
  const supabase = await createClient();
  const hoy = hoyISO();
  const esLider = aplicaDirecto(perfil.rol);
  const esJefe = perfil.rol === "guardia";
  const veEnergia = perfil.rol === "admin" || perfil.rol === "lider";
  // Tesorería entra a mirar (13/12/2026): la cuenta, los pagos y qué paga, sin nada para tocar.
  const gestiona = ROLES_GESTION_CLIENTES.includes(perfil.rol);

  const { data: cliente } = await supabase
    .from("clientes")
    .select(
      "id, codigo, nombre, apodo, activo, tipo_persona, cuit, telefono, email, direccion, cuotas_mes, notas, categoria, es_socio"
    )
    .eq("id", id)
    .maybeSingle();

  if (!cliente) {
    // El Jefe no lee puesteros (RLS): no sabemos si existe, pero no es de Portería.
    if (esJefe)
      return (
        <FueraDeAlcance
          titulo="Este cliente lo gestiona Administración"
          descripcion="Desde Portería ves y gestionás solo a quinteros y ambulantes."
        />
      );
    notFound();
  }
  const categoria = cliente.categoria as CategoriaCliente;
  if (!categoriasQueVe(perfil.rol).includes(categoria)) {
    if (perfil.rol === "admin") {
      return (
        <FichaSoloEnergia supabase={supabase} cliente={cliente} categoria={categoria} rol={perfil.rol} />
      );
    }
    return (
      <FueraDeAlcance
        titulo="Este cliente es de Portería: lo gestiona el Jefe de Portería"
        descripcion={`${cliente.nombre} es ${categoria === "quintero" ? "quintero" : "ambulante"}. Su carpeta y sus cobros los maneja el Jefe de Portería.`}
      />
    );
  }

  const [
    cargosRes,
    pagosRes,
    itemsRes,
    conceptosRes,
    documentosRes,
    categoriasUsadasRes,
    perfilesRes,
    saldoFavorRes,
    cambiosRes,
    rechazadosRes,
    espaciosRes,
    energia,
    lugaresJefeRes,
    medidoresJefeRes,
    porCorregirRes,
    pasadosRes,
    primerMes,
    generadosRes,
  ] = await Promise.all([
    supabase
      .from("cargos")
      .select(
        "id, codigo, descripcion, periodo, vencimiento, estado, monto, monto_pagado, descuento_pronto_pago, mantiene_beneficio, beneficio_por, beneficio_en, origen, reconocimiento, semanas_no_vino, creado_por, creado_en, anulado_por, anulado_en, anulado_motivo, anulado_pagado"
      )
      .eq("cliente_id", id)
      .order("periodo", { ascending: false })
      .order("codigo")
      // De un mismo concepto, lo que está en pie y después lo anulado.
      .order("anulado_en", { ascending: false, nullsFirst: true }),
    supabase
      .from("pagos")
      .select(
        "id, numero, lote_id, linea, fecha, medio, mercadopago, monto, recibido_por, anulado, motivo_anulacion, titular_transferencia, imputaciones(monto), caja:cajas(tipo, estado, fecha, reapertura_solicitada_en)"
      )
      .eq("cliente_id", id)
      .order("fecha", { ascending: false })
      .order("linea"),
    supabase
      .from("cliente_conceptos")
      .select(
        "id, cantidad, porcentaje, activo, concepto_id, conceptos(codigo, nombre, tipo, precio, descuento_pronto_pago, segmento)"
      )
      .eq("cliente_id", id),
    supabase
      .from("conceptos")
      .select("id, codigo, nombre, tipo, precio, descuento_pronto_pago, segmento")
      .eq("activo", true)
      .order("orden_imputacion"),
    supabase
      .from("documentos_cliente")
      .select("id, titulo, categoria, creado_en, storage_path, subido_por")
      .eq("cliente_id", id)
      .order("creado_en", { ascending: false }),
    // Categorías que ya usó la cooperativa (las de los clientes que el rol ve).
    supabase.from("documentos_cliente").select("categoria").limit(2000),
    supabase.from("perfiles").select("user_id, nombre"),
    supabase.from("v_saldo_favor").select("saldo_favor").eq("cliente_id", id).maybeSingle(),
    // Lo que espera aprobación (todo) y lo rechazado en los últimos 15 días (los viejos
    // ya no confunden arriba de la ficha).
    supabase
      .from("cambios_pendientes")
      .select(
        "id, entidad, entidad_id, datos, resumen, estado, solicitado_por, solicitado_en, revisado_por, revisado_en, motivo_rechazo"
      )
      .or(`cliente_id.eq.${id},entidad_id.eq.${id}`)
      .eq("estado", "pendiente")
      .order("solicitado_en", { ascending: false }),
    supabase
      .from("cambios_pendientes")
      .select(
        "id, entidad, entidad_id, datos, resumen, estado, solicitado_por, solicitado_en, revisado_por, revisado_en, motivo_rechazo"
      )
      .or(`cliente_id.eq.${id},entidad_id.eq.${id}`)
      .eq("estado", "rechazado")
      .gte("revisado_en", desdeRechazados())
      .order("revisado_en", { ascending: false })
      .limit(5),
    // El Jefe no lee la tabla espacios (0022): lo que necesita sale de lugares_del_cliente.
    esJefe
      ? Promise.resolve({ data: [] as { id: string; tipo: string; numero: string | null; medio: boolean; propio: boolean; x: number; y: number }[] })
      : supabase.from("espacios").select("id, tipo, numero, medio, propio, x, y").eq("cliente_id", id),
    veEnergia ? datosEnergia(supabase, id) : Promise.resolve(null),
    // El Jefe y un quintero: qué lugares del plano y qué medidores tiene, para avisarle
    // ANTES de pasarlo a ambulante qué se libera (todo menos cocheras y quintas) y qué deja de
    // facturarse (el Jefe no lee espacios: lugares_del_cliente; los medidores de sus
    // clientes sí los lee).
    // 0045 y 0047: el ambulante también puede tener cochera y quinta (se liberan si se lo da
    // de baja; la quinta, además, se nombra con su link al mapa).
    esJefe && (categoria === "quintero" || categoria === "ambulante")
      ? supabase.rpc("lugares_del_cliente", { p_cliente: id })
      : Promise.resolve({ data: [] as { id: string; tipo: string; numero: string; medio: boolean; propio: boolean }[] }),
    esJefe && categoria === "quintero"
      ? supabase.from("medidores").select("numero").eq("cliente_id", id).eq("activo", true).order("numero")
      : Promise.resolve({ data: [] as { numero: string }[] }),
    // 0054: cargos del mes generados con otra cosa de lo que dice hoy la carpeta (se corrigen).
    supabase.rpc("cargos_para_corregir", { p_cliente: id }),
    // 0069: lo de los meses que ya pasaron lo corrige el Líder, cargo por cargo.
    perfil.rol === "lider"
      ? supabase.rpc("cargos_pasados", { p_cliente: id })
      : Promise.resolve({ data: [] as { cargo_id: string; cantidad: number; porcentaje: number; precio: number }[] }),
    // La deuda pasada es "de antes de octubre de 2026": el primer mes que facturó el sistema.
    primerMesDelSistema(supabase, perfil.org_id),
    // Los meses ya generados, del más nuevo al más viejo. 0057: con el mes en curso generado,
    // un cambio de la carpeta pregunta desde cuándo rige. Los de antes son los que se le pueden
    // cargar si no se le facturaron («Cargar un mes anterior»).
    supabase
      .from("periodos")
      .select("periodo, vencimiento")
      .not("generado_en", "is", null)
      .gte("periodo", sumarMeses(periodoActual(), -MESES_ATRAS))
      .order("periodo", { ascending: false }),
  ]);

  const porCorregir = new Map<string, CargoParaCorregir>(
    (porCorregirRes.data ?? []).map((c) => [
      c.cargo_id,
      {
        cargoId: c.cargo_id,
        periodo: c.periodo,
        descripcion: c.descripcion,
        monto: Number(c.monto),
        montoPagado: Number(c.monto_pagado),
        existe: c.existe,
        descripcionNueva: c.descripcion_nueva,
        montoNuevo: c.monto_nuevo === null ? null : Number(c.monto_nuevo),
      },
    ])
  );
  const cargos = (cargosRes.data ?? []).map((c) => ({
    ...c,
    monto: Number(c.monto),
    monto_pagado: Number(c.monto_pagado),
    descuento_pronto_pago: Number(c.descuento_pronto_pago),
  }));
  const items = itemsRes.data ?? [];
  const nombrePorUsuario = new Map((perfilesRes.data ?? []).map((p) => [p.user_id, p.nombre]));
  const nombreUsuario = (userId: string | null | undefined) =>
    userId ? (nombrePorUsuario.get(userId) ?? "—") : "—";

  // Deuda exigible hoy y semáforo (B3): verde al día · ámbar en término · rojo vencido.
  const deuda = cargos
    .filter((c) => c.estado === "pendiente" || c.estado === "parcial")
    .reduce((acc, c) => acc + saldoCargo(c), 0);
  const { deudaVencida, vencidoDesde } = resumenDeudaActiva(cargos, hoy);
  const saldoFavor = Number(saldoFavorRes.data?.saldo_favor ?? 0);
  const tieneSaldoFavor = saldoFavor > 0.009;
  const nivel = nivelDeuda({ deuda, deudaVencida, saldoFavor });
  const debe = deuda > 0.009;

  // Cambios de este cliente que esperan aprobación + rechazados en los últimos 15 días.
  const cambiosRaw = cambiosRes.data ?? [];
  const cambios: CambioDeCliente[] = [...cambiosRaw, ...(rechazadosRes.data ?? [])].map((c) => ({
    id: c.id,
    resumen: c.resumen,
    estado: c.estado,
    solicitadoPor: nombreUsuario(c.solicitado_por),
    solicitadoEn: c.solicitado_en,
    revisadoPor: c.revisado_por ? nombreUsuario(c.revisado_por) : null,
    revisadoEn: c.revisado_en,
    motivoRechazo: c.motivo_rechazo,
  }));
  const cambiosPendientes = cambios.filter((c) => c.estado === "pendiente");
  const cambiosRechazados = cambios.filter((c) => c.estado === "rechazado");

  // "Qué paga": lo que ya pidió y espera al Líder no se puede volver a mandar (ni duplicar
  // pedidos en Aprobaciones): altas pendientes por concepto y filas con un cambio pendiente.
  const conceptoPendiente = new Map<string, { cantidad: number; porcentaje: number }>();
  const itemsConCambio = new Set<string>();
  let cuotasPedidas: number | null = null;
  for (const c of cambiosRaw) {
    const datos = (c.datos ?? {}) as {
      concepto_id?: string;
      cantidad?: number | string;
      porcentaje?: number | string;
      cuotas_mes?: number | string;
    };
    if (c.entidad === "cliente_concepto") {
      if (c.entidad_id) itemsConCambio.add(c.entidad_id);
      else if (datos.concepto_id)
        conceptoPendiente.set(datos.concepto_id, {
          cantidad: Number(datos.cantidad ?? 1) || 1,
          porcentaje: Number(datos.porcentaje ?? 100) || 100,
        });
    } else if (c.entidad === "cliente" && datos.cuotas_mes !== undefined && cuotasPedidas === null) {
      cuotasPedidas = Number(datos.cuotas_mes) || null;
    }
  }

  // Qué paga: lo mensual (sin energía, que va en Medidores) y lo que el rol puede sumar. De cada
  // concepto, lo que ya se le generó este mes: un cambio que lo toca pregunta desde cuándo rige.
  // Los primeros días, cuando el mes nuevo todavía no se generó, se pregunta por el que acaba de
  // pasar (0069), con los precios que tenía: ahí es cuando aparecen los errores.
  const generados = generadosRes.data ?? [];
  const mesEnCurso = generados.find((p) => p.periodo === periodoActual()) ?? null;
  const mesPasado = sumarMeses(periodoActual(), -1);
  const recienPasado = !mesEnCurso && generados.some((p) => p.periodo === mesPasado);
  const [preciosPasadosRes, configRes] = recienPasado
    ? await Promise.all([
        supabase.rpc("precios_del_mes", { p_cliente: id, p_periodo: mesPasado }),
        supabase.from("configuracion").select("dia_vencimiento").eq("org_id", perfil.org_id).maybeSingle(),
      ])
    : [null, null];
  const precioDelMes = new Map((preciosPasadosRes?.data ?? []).map((p) => [p.concepto_id, Number(p.precio)]));
  const mesGenerado: MesGenerado | null = mesEnCurso
    ? { periodo: mesEnCurso.periodo, venceNuevo: null }
    : recienPasado
      ? { periodo: mesPasado, venceNuevo: vencimientoEnMes(periodoActual(), configRes?.data?.dia_vencimiento ?? 30) }
      : null;
  const delMesPorCodigo = new Map<string, CargoDelMes>(
    cargos
      .filter(
        (c) =>
          c.periodo === mesGenerado?.periodo &&
          c.estado !== "anulado" &&
          (c.origen === "generacion" || (recienPasado && c.origen === "manual"))
      )
      .map((c) => [
        c.codigo,
        {
          descripcion: c.descripcion,
          monto: c.monto,
          pagado: c.monto_pagado,
          debe: saldoCargo(c, hoy),
          fijo: c.semanas_no_vino > 0,
        },
      ])
  );
  const itemsConceptos = items
    .filter((i) => i.conceptos && i.conceptos.tipo === "recurrente")
    .map((i) => ({
      id: i.id,
      cantidad: Number(i.cantidad),
      porcentaje: Number(i.porcentaje ?? 100),
      activo: i.activo,
      codigo: i.conceptos?.codigo ?? "?",
      nombre: i.conceptos?.nombre ?? "Concepto",
      precio: Number(i.conceptos?.precio ?? 0),
      descuentoPp: Number(i.conceptos?.descuento_pronto_pago ?? 0),
      segmento: i.conceptos?.segmento ?? null,
      pendiente: itemsConCambio.has(i.id),
      delMes: delMesPorCodigo.get(i.conceptos?.codigo ?? "") ?? null,
      precioDelMes: precioDelMes.get(i.concepto_id) ?? null,
    }));
  const asignados = new Set(items.map((i) => i.concepto_id));
  const catalogo = conceptosRes.data ?? [];
  // Altas que esperan aprobación: se ven en la lista con su sello, no como chip para agregar.
  const altasPendientes = catalogo
    .filter((c) => c.tipo === "recurrente" && conceptoPendiente.has(c.id) && !asignados.has(c.id))
    .map((c) => ({
      id: c.id,
      codigo: c.codigo,
      nombre: c.nombre,
      precio: Number(c.precio),
      cantidad: conceptoPendiente.get(c.id)?.cantidad ?? 1,
      porcentaje: conceptoPendiente.get(c.id)?.porcentaje ?? 100,
    }));
  const disponibles = catalogo
    .filter(
      (c) =>
        !asignados.has(c.id) &&
        !conceptoPendiente.has(c.id) &&
        conceptoAsignablePorRol(c, perfil.rol, categoria)
    )
    .filter((c) => conceptoSigueConCategoria(c.segmento, categoria))
    .map((c) => ({
      id: c.id,
      codigo: c.codigo,
      nombre: c.nombre,
      precio: Number(c.precio),
      descuentoPp: Number(c.descuento_pronto_pago),
      segmento: c.segmento,
      precioDelMes: precioDelMes.get(c.id) ?? null,
    }));

  // URLs firmadas (1 h) para ver los documentos.
  const documentos = documentosRes.data ?? [];
  const urlPorRuta = new Map<string, string>();
  if (documentos.length > 0) {
    const { data: firmadas } = await supabase.storage
      .from("documentos")
      .createSignedUrls(
        documentos.map((d) => d.storage_path),
        3600
      );
    for (const f of firmadas ?? []) {
      if (f.path && f.signedUrl) urlPorRuta.set(f.path, f.signedUrl);
    }
  }
  const categoriasUsadas = [
    ...new Set((categoriasUsadasRes.data ?? []).map((d) => labelCategoria(d.categoria)).filter((c) => c !== "Otro")),
  ].sort((a, b) => a.localeCompare(b, "es"));

  // Cargos agrupados por período (más nuevo arriba: ya vienen ordenados). La deuda pasada y el
  // reconocimiento de deuda van en su propio grupo, al final: son de antes del sistema, no de un mes.
  const cargosPorPeriodo = new Map<string, typeof cargos>();
  const cargosDeudaPasada = cargos.filter((c) => c.origen === "deuda" && !c.reconocimiento);
  const cargosReconocimiento = cargos.filter((c) => c.reconocimiento);
  for (const c of cargos) {
    if (c.origen === "deuda") continue;
    const lista = cargosPorPeriodo.get(c.periodo);
    if (lista) lista.push(c);
    else cargosPorPeriodo.set(c.periodo, [c]);
  }
  if (cargosDeudaPasada.length > 0) cargosPorPeriodo.set(GRUPO_DEUDA_PASADA, cargosDeudaPasada);
  if (cargosReconocimiento.length > 0) cargosPorPeriodo.set(GRUPO_RECONOCIMIENTO, cargosReconocimiento);
  // La que ya tiene cargada (sin las anuladas): el diálogo avisa antes de cargar otra.
  const cargadoSinAnular = (lista: typeof cargos) =>
    lista.filter((c) => c.estado !== "anulado").reduce((acc, c) => acc + c.monto, 0);
  const deudaPasadaCargada = cargadoSinAnular(cargosDeudaPasada);
  const reconocimientoCargado = cargadoSinAnular(cargosReconocimiento);
  // Lo que le queda del reconocimiento: está dentro de «Debe hoy», se dice aparte.
  const reconocimientoDebe = cargosReconocimiento.reduce((acc, c) => acc + saldoCargo(c), 0);

  // Meses anteriores que no se le facturaron (pedido del 20/11/2026, ver @/lib/mes-anterior): lo
  // que dice hoy su carpeta y a ese mes le falta. Los carga el Líder y vencen con el mes en
  // curso, que tiene que estar generado.
  const conceptosVigentes = new Set((conceptosRes.data ?? []).map((c) => c.id));
  const mesesAnteriores =
    perfil.rol === "lider" && cliente.activo && mesEnCurso
      ? mesesParaCargar({
          periodoActual: mesEnCurso.periodo,
          generados: generados.map((p) => p.periodo),
          cargos,
          renglones: items.flatMap((i) => {
            const co = i.conceptos;
            if (!co || co.tipo !== "recurrente") return [];
            const renglon = renglonDeCarpeta(
              {
                conceptoId: i.concepto_id,
                codigo: co.codigo,
                nombre: co.nombre,
                segmento: co.segmento,
                precio: Number(co.precio),
                beneficio: Number(co.descuento_pronto_pago),
                cantidad: Number(i.cantidad),
                porcentaje: Number(i.porcentaje ?? 100),
                activo: i.activo && conceptosVigentes.has(i.concepto_id),
              },
              categoria
            );
            return renglon ? [renglon] : [];
          }),
        })
      : [];

  // 0069: los cargos de meses que ya pasaron que el Líder puede corregir, anular o volver a cargar.
  const pasadoPorCargo = new Map((pasadosRes.data ?? []).map((p) => [p.cargo_id, p]));
  const cargoPasado = (c: (typeof cargos)[number]): CargoPasado | null => {
    const p = pasadoPorCargo.get(c.id);
    return p
      ? {
          cargoId: c.id,
          periodo: c.periodo,
          descripcion: c.descripcion,
          monto: c.monto,
          pagado: c.monto_pagado,
          vencimiento: c.vencimiento,
          cantidad: Number(p.cantidad),
          porcentaje: Number(p.porcentaje),
          precio: Number(p.precio),
          semanasNoVino: Number(c.semanas_no_vino ?? 0),
        }
      : null;
  };
  // Si en ese mes pagaba otra cosa: cómo se la carga después de anular lo que está mal.
  const comoCargarOtra = (periodo: string): string | null =>
    !cliente.activo
      ? null
      : recienPasado && periodo === mesPasado
        ? `Agregala en «Qué paga» y elegí «Desde ${nombreMes(periodo)}».`
        : mesEnCurso
          ? "Agregala en «Qué paga» y después tocá «Cargar un mes anterior», arriba de la cuenta."
          : null;

  const contacto = [
    cliente.apodo ? `Le dicen “${cliente.apodo}”` : null,
    categoria === "ambulante" || categoria === "empleado" ? null : LABEL_TIPO_PERSONA[cliente.tipo_persona],
    cliente.cuit ? `${categoria === "ambulante" ? "DNI" : "CUIT/DNI"} ${cliente.cuit}` : null,
    cliente.telefono,
    cliente.email,
    cliente.direccion,
  ]
    .filter(Boolean)
    .join(" · ");

  // Dónde está en el plano y si factura lugares (EXME, EXPP, EXPL, EXPE, EXPG, EXPC, EXPQ).
  const espaciosPlano = (espaciosRes.data ?? [])
    .filter((e): e is typeof e & { tipo: TipoEspacio } => TIPOS_LUGAR.includes(e.tipo))
    .map((e) => ({ ...e, x: Number(e.x), y: Number(e.y) }));
  const facturaPuestos = items.some(
    (i) => i.activo && ["EXME", "EXPP", "EXPL", "EXPE", "EXPG", "EXPC", "EXPQ"].includes(i.conceptos?.codigo ?? "")
  );
  // Cocheras (EXPC) y galpones (EXPG) que todavía no se ubicaron en el plano: la línea
  // "dónde está" los nombra igual (si no, dice menos que su carpeta y que Clientes).
  const facturado = (codigo: string) =>
    items
      .filter((i) => i.activo && i.conceptos?.codigo === codigo)
      .reduce((acc, i) => acc + Number(i.cantidad), 0);
  const sinLugar = { cocheras: facturado("EXPC"), galpones: facturado("EXPG") };
  const quinteroActivo = categoria === "quintero" && cliente.activo;
  // "Puestos 58 · 60" (o "Puesto 58 · Local 3"): se liberan al darlo de baja (y, menos las
  // cocheras, al pasarlo a empleado; menos cocheras y quintas, al pasarlo a ambulante).
  const lugaresJefe = (lugaresJefeRes.data ?? []).filter((e): e is typeof e & { tipo: TipoEspacio } =>
    TIPOS_LUGAR.includes(e.tipo)
  );
  const lugaresAviso: { tipo: TipoEspacio; numero: string | null; medio: boolean; propio: boolean }[] = esJefe
    ? lugaresJefe
    : espaciosPlano;
  // El Jefe no lee el plano, pero en su mapa ve las quintas de sus ambulantes (0047): la ficha
  // las nombra con el link al mapa, como a los quinteros.
  const quintasAmbulanteJefe =
    esJefe && categoria === "ambulante" && cliente.activo
      ? lugaresJefe
          .filter((e) => e.tipo === "quinta")
          .map((e) => ({ id: e.id, tipo: e.tipo, numero: e.numero, medio: e.medio, x: 0, y: 0 }))
          // El número puede quedar vacío si lo borran en el editor del plano.
          .sort((a, b) => (a.numero ?? "").localeCompare(b.numero ?? "", "es", { numeric: true }))
      : [];
  const textoLugares = (lugares: typeof lugaresAviso) =>
    lugares.length === 0
      ? null
      : new Set(lugares.map((e) => e.tipo)).size === 1
        ? etiquetaEspacios(lugares)
        : lugares.map((e) => etiquetaEspacio(e)).join(" · ");
  const lugaresTexto = textoLugares(lugaresAviso);
  // Si pasa a empleado (0040) conserva sus cocheras; si pasa a ambulante, sus cocheras y sus
  // quintas (0045, 0047). Lo demás se libera.
  const lugaresAlPasar = (seQueda: TipoEspacio[]) => {
    const conserva = lugaresAviso.filter((e) => seQueda.includes(e.tipo));
    return {
      libera: textoLugares(lugaresAviso.filter((e) => !seQueda.includes(e.tipo))),
      conserva: conserva.length > 0 ? listaConY(conserva.map((e) => conArticulo(e))) : null,
    };
  };
  const lugaresSiPasaA = {
    empleado: lugaresAlPasar(["cochera"]),
    ambulante: lugaresAlPasar(["cochera", "quinta"]),
  };
  // Medidores activos: al pasar a ambulante se desactivan (0024), y el formulario lo avisa.
  const medidoresActivos = esJefe
    ? (medidoresJefeRes.data ?? []).map((m) => m.numero)
    : (energia?.medidores ?? []).filter((m) => m.activo).map((m) => m.numero);
  // Lo mensual que factura hoy (para avisar qué deja de facturarse si cambia de categoría).
  const conceptosActivos = itemsConceptos
    .filter((i) => i.activo)
    .map((i) => ({ codigo: i.codigo, nombre: i.nombre, segmento: i.segmento }));

  const puedeCobrar = ROLES_COBRAN.includes(perfil.rol);
  const puedeRegistrar = perfil.rol === "admin" || perfil.rol === "lider";
  // Deuda pasada (RD): Administración sobre sus clientes y el Líder (§7.3, pedido del 28/10/2026).
  const puedeDeudaPasada = perfil.rol === "admin" || perfil.rol === "lider";
  // Semanas de la quinta que no vino (0058): quien gestiona al cliente, si la paga por semana.
  const puedeNoVino =
    (perfil.rol === "admin" || perfil.rol === "guardia" || perfil.rol === "lider") && cliente.cuotas_mes > 1;

  // De qué meses se le puede dar el libre deuda (0071). Con el mes en curso sin pagar, arriba va el
  // del mes pasado: es el que vienen a pedir. Los demás, en cada mes de «Cuenta».
  const mesesLibres = gestiona ? mesesConLibreDeuda(cargos) : [];
  const libreDelMesPasado = debe && mesesLibres[0] === mesPasado;

  const solapas = [
    { valor: "cuenta", label: "Cuenta" },
    { valor: "paga", label: "Qué paga" },
    ...(gestiona ? [{ valor: "documentos", label: "Documentos" }] : []),
    ...(puedeRegistrar ? [{ valor: "registros", label: "Registros" }] : []),
    // El empleado solo alquila cochera: sin medidores, salvo que le haya quedado alguno prendido.
    ...(veEnergia && (categoria !== "empleado" || medidoresActivos.length > 0)
      ? [{ valor: "medidores", label: "Medidores" }]
      : []),
  ];
  const solapaInicial = solapas.some((p) => p.valor === tab) ? (tab as string) : "cuenta";

  return (
    <div className="space-y-8">
      <div className="space-y-5">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Codigo codigo={`N° ${cliente.codigo}`} />
            <ChipCategoria categoria={categoria} className="py-1 text-sm" />
            {cliente.es_socio ? <Sello estado="socio" /> : null}
            {!cliente.activo ? <Sello estado="inactivo" texto="Dado de baja" /> : null}
            <Sello estado={SELLO_NIVEL_DEUDA[nivel]} />
            {cambiosPendientes.length > 0 ? <Sello estado="pendiente_aprobacion" /> : null}
          </div>
          <PageHeader titulo={cliente.nombre} descripcion={contacto} className="pb-2">
            {puedeCobrar && cliente.activo ? (
              <Button asChild size="lg" className="h-12 px-6 text-base font-semibold">
                <Link href={`/cobranza/${cliente.id}`}>
                  <HandCoins className="size-5" />
                  Cobrar
                </Link>
              </Button>
            ) : null}
            {gestiona && (!debe || libreDelMesPasado) ? (
              <Button asChild variant="outline" size="lg" className="h-12 px-5 text-base">
                <Link href={`/libre-deuda/${cliente.id}${debe ? `?mes=${mesPasado}` : ""}`}>
                  <FileCheck className="size-5" />
                  {debe ? `Libre deuda de ${nombreMes(mesPasado)}` : "Libre deuda"}
                </Link>
              </Button>
            ) : null}
            {gestiona ? (
              <>
                <EditarClienteDialog
                  cliente={{
                    ...cliente,
                    categoria,
                    tipo_persona: cliente.tipo_persona,
                  }}
                  rol={perfil.rol}
                  conceptosActivos={conceptosActivos}
                  lugaresSiPasaA={lugaresSiPasaA}
                  medidoresActivos={medidoresActivos}
                />
                <BajaCliente
                  clienteId={cliente.id}
                  nombre={cliente.nombre}
                  activo={cliente.activo}
                  rol={perfil.rol}
                  lugaresTexto={lugaresTexto}
                />
              </>
            ) : null}
          </PageHeader>
          {/* El Jefe no lee el plano con puesteros, pero sí ve a sus quinteros en la zona de
              quinteros del mapa de Portería (lo enfoca con ?cliente=) y las quintas de sus
              ambulantes (0047). Dado de baja: el mapa no lo carga y sus conceptos siguen activos
              pero ya no se facturan, así que no se nombran. */}
          {!esJefe || quinteroActivo || quintasAmbulanteJefe.length > 0 ? (
            <EnElPlano
              clienteId={cliente.id}
              espacios={esJefe ? quintasAmbulanteJefe : espaciosPlano}
              facturaPuestos={facturaPuestos && cliente.activo}
              puedeUbicar={perfil.rol === "admin" || perfil.rol === "lider"}
              quintero={quinteroActivo}
              // El Jefe no ve las cocheras en el plano: no se le dice que les falta lugar.
              sinLugar={cliente.activo && !esJefe ? sinLugar : undefined}
              conMapa={gestiona}
            />
          ) : null}
        </div>

        {/* Debe hoy + Saldo a favor: el número que importa, grande. Al lado, cómo se ajusta: el
            saldo a favor a la deuda y la deuda pasada (lo que debía antes del sistema). */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-x-10 gap-y-4" data-tour="clientes-deuda">
            <div>
              <p className="text-sm text-muted-foreground">Debe hoy</p>
              <p
                className={cn(
                  "text-3xl font-bold tabular",
                  nivel === "vencido" ? "text-pendiente" : nivel === "en_termino" ? "text-parcial" : "text-pagado"
                )}
              >
                {formatARS(deuda)}
              </p>
              {deudaVencida > 0.009 && vencidoDesde ? (
                <p className="text-sm font-medium text-pendiente">
                  <Money monto={deudaVencida} /> vencido desde el {formatFecha(vencidoDesde)}
                </p>
              ) : null}
              {reconocimientoDebe > 0.009 ? (
                <p className="text-sm text-muted-foreground">
                  Incluye <Money monto={reconocimientoDebe} className="font-medium text-foreground" /> del
                  reconocimiento de deuda
                </p>
              ) : null}
            </div>
            <div>
              <p className="text-sm text-muted-foreground">Saldo a favor</p>
              <Money
                monto={saldoFavor}
                className={cn(
                  "block text-3xl font-bold",
                  tieneSaldoFavor ? "text-pagado" : "text-muted-foreground/60"
                )}
              />
            </div>
            {(gestiona && tieneSaldoFavor && debe) || puedeDeudaPasada ? (
              <div className="flex flex-wrap items-center gap-2">
                {gestiona && tieneSaldoFavor && debe ? (
                  <AplicarSaldoFavor clienteId={cliente.id} saldoFavor={saldoFavor} deuda={deuda} />
                ) : null}
                {puedeDeudaPasada ? (
                  <DeudaPasada
                    clienteId={cliente.id}
                    nombre={cliente.nombre}
                    deuda={deuda}
                    saldoFavor={saldoFavor}
                    primerMes={textoPrimerMes(primerMes)}
                    cargada={deudaPasadaCargada}
                  />
                ) : null}
                {puedeDeudaPasada ? (
                  <DeudaPasada
                    reconocimiento
                    clienteId={cliente.id}
                    nombre={cliente.nombre}
                    deuda={deuda}
                    saldoFavor={saldoFavor}
                    primerMes={textoPrimerMes(primerMes)}
                    cargada={reconocimientoCargado}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
          {/* Pedido del 28/10/2026: pagos de una deuda de antes del sistema quedaban "a favor".
              Mientras no tenga deuda pasada cargada, se dice cómo se arregla. */}
          {puedeDeudaPasada && tieneSaldoFavor && deudaPasadaCargada + reconocimientoCargado < 0.01 ? (
            <p className="flex max-w-2xl items-start gap-2 text-sm text-muted-foreground">
              <Info className="mt-0.5 size-4 shrink-0" strokeWidth={2} />
              <span>
                ¿Ese saldo a favor era para pagar una deuda de antes del sistema? Cargá esa deuda en «Deuda pasada»
                (o en «Reconocimiento de deuda», si tiene un plan de pago): el saldo a favor se usa solo para pagarla.
              </span>
            </p>
          ) : null}
        </div>

        <BannerDeuda clienteId={cliente.id} cargos={cargos} hoy={hoy} puedeSacarla={perfil.rol === "lider"} />

        <CambiosPendientesCliente
          pendientes={cambiosPendientes}
          rechazados={cambiosRechazados}
          esLider={esLider}
        />
      </div>

      {/* key: si la dirección pide otra solapa (?tab=, la guía), se abre esa. */}
      <Tabs key={solapaInicial} defaultValue={solapaInicial}>
        <TabsList className="h-auto! w-full flex-wrap justify-start gap-1 p-1" data-tour="clientes-solapas">
          {solapas.map((p) => (
            <TabsTrigger
              key={p.valor}
              value={p.valor}
              className="h-11 flex-none px-4 text-sm font-medium"
              data-tour={`clientes-solapa-${p.valor}`}
            >
              {p.label}
            </TabsTrigger>
          ))}
        </TabsList>

        {/* ------------------------------------------------ Cuenta */}
        <TabsContent value="cuenta" className="space-y-6 pt-4 text-base">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <BotonExportar
              dataset="cuenta_corriente"
              extra={{ cliente: cliente.id }}
              label="Cuenta corriente de la carpeta (.xlsx)"
            />
            {mesEnCurso && mesesAnteriores.length > 0 ? (
              <CargarMesAnterior
                clienteId={cliente.id}
                nombre={cliente.nombre}
                meses={mesesAnteriores}
                mesEnCurso={mesEnCurso.periodo}
                vencimiento={mesEnCurso.vencimiento}
                deuda={deuda}
                saldoFavor={saldoFavor}
                hoy={hoy}
              />
            ) : null}
          </div>
          {cargos.length === 0 ? (
            <EmptyState
              icono={ReceiptText}
              titulo="Todavía no tiene cargos"
              descripcion={
                categoria === "ambulante"
                  ? "Se le cobra por día: cada cobro deja su cargo y su recibo acá. Si alquila cochera o quinta, eso se factura por mes."
                  : "Se generan solos con la facturación mensual, según lo que paga."
              }
            />
          ) : (
            Array.from(cargosPorPeriodo.entries()).map(([periodo, lista]) => (
              <Card key={periodo} className="text-base">
                <CardHeader>
                  <CardTitle className="text-lg">
                    {periodo === GRUPO_DEUDA_PASADA
                      ? "Deuda pasada"
                      : periodo === GRUPO_RECONOCIMIENTO
                        ? "Reconocimiento de deuda"
                        : labelPeriodo(periodo)}
                  </CardTitle>
                  <CardAction className="flex flex-col items-end gap-x-5 sm:flex-row sm:items-center">
                    <p className="text-sm text-muted-foreground">
                      {periodo === GRUPO_DEUDA_PASADA
                        ? `De antes de ${textoPrimerMes(primerMes)}`
                        : periodo === GRUPO_RECONOCIMIENTO
                          ? "Con plan de pago: no le hace perder el beneficio"
                          : `Vence el ${formatFecha(vencimientoDelMes(lista))}`}
                    </p>
                    {mesesLibres.includes(periodo) ? (
                      <Link
                        href={`/libre-deuda/${cliente.id}?mes=${periodo}`}
                        data-tour="clientes-libre-deuda-mes"
                        aria-label={`Libre deuda de ${labelPeriodo(periodo).toLowerCase()}`}
                        className="-my-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary hover:underline"
                      >
                        <FileCheck className="size-4" strokeWidth={2} />
                        Libre deuda
                      </Link>
                    ) : null}
                  </CardAction>
                </CardHeader>
                <CardContent className="divide-y">
                  {lista.map((c) => {
                    const saldo = saldoCargo(c);
                    const anulado = c.estado === "anulado";
                    const cargadoAMano = c.origen === "deuda" || c.origen === "manual";
                    const beneficio = beneficioDelCargo(c, saldo);
                    const pasado = cargoPasado(c);
                    const teniaPagado = anulado ? Number(c.anulado_pagado ?? 0) : 0;
                    // 0070: si perdió el beneficio, o si el Líder decidió que no lo pierda. Antes del
                    // vencimiento no hay nada que contar: solo el botón del Líder.
                    const beneficioPorDecidir = decisionBeneficio(c, hoy);
                    const botonBeneficio =
                      beneficioPorDecidir && perfil.rol === "lider" ? (
                        <PerdidaBeneficio clienteId={cliente.id} decision={beneficioPorDecidir} />
                      ) : null;
                    // Lo que se hace con el cargo, al lado del saldo.
                    const alLado = pasado ? (
                      anulado ? (
                        <VolverACargar clienteId={cliente.id} cargo={pasado} />
                      ) : (
                        <CorregirMesPasado
                          clienteId={cliente.id}
                          cargo={pasado}
                          comoCargarOtra={comoCargarOtra(c.periodo)}
                        />
                      )
                    ) : beneficioPorDecidir?.situacion === "a_tiempo" ? (
                      botonBeneficio
                    ) : null;
                    return (
                      // Celular: código + descripción arriba y el saldo con su sello abajo a la
                      // derecha (en TODAS las filas, larga o corta). Desde tablet: saldo a la derecha
                      // y, si hay algo para hacer con el cargo («Corregir o anular»), justo antes.
                      <div
                        key={c.id}
                        className={cn(
                          "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 py-3 sm:items-center sm:gap-x-4",
                          alLado
                            ? "sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]"
                            : "sm:grid-cols-[auto_minmax(0,1fr)_auto]"
                        )}
                      >
                        <Codigo codigo={c.codigo} className="mt-0.5 self-start sm:mt-0 sm:self-center" />
                        <div className="min-w-0">
                          <p className={cn("font-medium break-words", anulado && "text-muted-foreground line-through")}>
                            <DescripcionCargo texto={c.descripcion} />
                          </p>
                          {/* La cuenta de la fila, en pedazos que no se parten: importe − beneficio − pagado = saldo. */}
                          <p className="text-sm text-muted-foreground tabular">
                            <span className="whitespace-nowrap">{formatARS(c.monto)}</span>
                            {beneficio > 0.009 ? (
                              <>
                                {" · "}
                                <span className="whitespace-nowrap">
                                  {c.mantiene_beneficio ? "beneficio" : "beneficio en término"} −{formatARS(beneficio)}
                                </span>
                              </>
                            ) : null}
                            {" · "}
                            <span className="whitespace-nowrap">
                              {teniaPagado > 0.009
                                ? `tenía pagado ${formatARS(teniaPagado)}`
                                : `pagado ${formatARS(c.monto_pagado)}`}
                            </span>
                            {saldo > 0.009 && c.vencimiento !== vencimientoDelMes(lista) ? (
                              <>
                                {" · "}
                                <span className="whitespace-nowrap">vence el {formatFecha(c.vencimiento)}</span>
                              </>
                            ) : null}
                          </p>
                          {cargadoAMano && c.creado_por ? (
                            <p className="text-sm text-muted-foreground">
                              Cargó {nombreUsuario(c.creado_por)} · {formatFechaHora(c.creado_en)}
                            </p>
                          ) : null}
                          {anulado && c.anulado_en ? (
                            <p className="text-sm break-words text-muted-foreground">
                              Anuló {nombreUsuario(c.anulado_por)} · {formatFechaHora(c.anulado_en)}
                              {c.anulado_motivo ? ` · ${c.anulado_motivo}` : ""}
                            </p>
                          ) : null}
                        </div>
                        <div
                          className={cn(
                            "col-start-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 sm:flex-col sm:items-end sm:gap-1",
                            alLado ? "sm:col-start-4 sm:row-start-1" : "sm:col-start-3"
                          )}
                        >
                          <p className="text-right whitespace-nowrap">
                            <span className="text-sm text-muted-foreground">Saldo </span>
                            <Money
                              monto={saldo}
                              className={cn("font-semibold", saldo > 0 ? "text-pendiente" : "text-pagado")}
                            />
                          </p>
                          <Sello estado={estadoCargo(c, hoy)} />
                        </div>
                        {alLado ? (
                          <div className="col-span-full -my-1 flex justify-end sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:my-0">
                            {alLado}
                          </div>
                        ) : null}
                        {beneficioPorDecidir && (beneficioPorDecidir.situacion !== "a_tiempo" || (pasado && botonBeneficio)) ? (
                          <div className="col-start-2 -col-end-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                            {beneficioPorDecidir.situacion === "perdido" ? (
                              <p className="text-sm font-medium text-pendiente">
                                Perdió el beneficio: {beneficioPorDecidir.pago ? "pagó" : "son"}{" "}
                                <Money monto={beneficioPorDecidir.perdida} /> más
                              </p>
                            ) : beneficioPorDecidir.situacion === "mantiene" ? (
                              <p className="text-sm text-muted-foreground">
                                No pierde el beneficio: lo decidió {nombreUsuario(c.beneficio_por)} ·{" "}
                                <span className="whitespace-nowrap">{formatFechaHora(c.beneficio_en)}</span>
                              </p>
                            ) : null}
                            {botonBeneficio ? <div className="ml-auto">{botonBeneficio}</div> : null}
                          </div>
                        ) : null}
                        {puedeDeudaPasada && cargadoAMano && !anulado && !pasado ? (
                          <div className="col-span-full flex justify-end">
                            <AnularDeuda
                              cargoId={c.id}
                              clienteId={cliente.id}
                              descripcion={c.descripcion}
                              monto={c.monto}
                              mes={c.origen === "manual" ? labelPeriodo(c.periodo).toLowerCase() : undefined}
                            />
                          </div>
                        ) : null}
                        {puedeNoVino && c.codigo === "EXPQ" && c.origen === "generacion" && !anulado && saldo > 0 ? (
                          <div className="col-span-full flex justify-end">
                            <NoVino
                              clienteId={cliente.id}
                              quinta={{
                                cargoId: c.id,
                                periodo: c.periodo,
                                monto: Number(c.monto),
                                pagado: Number(c.monto_pagado),
                                cuotasMes: cliente.cuotas_mes,
                                semanasNoVino: Number(c.semanas_no_vino ?? 0),
                              }}
                            />
                          </div>
                        ) : null}
                        {porCorregir.has(c.id) && !anulado ? (
                          <div className="col-span-full">
                            <CorregirCargo clienteId={cliente.id} cargo={porCorregir.get(c.id) as CargoParaCorregir} />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            ))
          )}

          <PagosRecibidos
            pagos={(pagosRes.data ?? []).map((p) => ({
              id: p.id,
              numero: p.numero,
              lote_id: p.lote_id,
              linea: p.linea,
              fecha: p.fecha,
              medio: p.medio,
              monto: Number(p.monto),
              recibido_por: p.recibido_por,
              anulado: p.anulado,
              motivo_anulacion: p.motivo_anulacion,
              titular_transferencia: p.titular_transferencia,
              mercadopago: p.mercadopago,
              imputado: (p.imputaciones ?? []).reduce((acc, i) => acc + Number(i.monto), 0),
              caja: p.caja,
            }))}
            nombreUsuario={nombreUsuario}
            cliente={cliente.nombre}
            rol={perfil.rol}
            hoy={hoy}
            puedeDeudaPasada={puedeDeudaPasada}
            soloMira={!gestiona}
          />
        </TabsContent>

        {/* ------------------------------------------------ Qué paga */}
        <TabsContent value="paga" className="space-y-4 pt-4 text-base">
          {/* Lo de este mes que se generó con otra cosa de lo que dice hoy la carpeta: se corrige
              acá mismo, donde se cambió (antes había que ir a Cuenta y nadie lo encontraba). */}
          {porCorregir.size > 0 ? (
            <Card className="border-parcial text-base">
              <CardHeader>
                <CardTitle className="flex items-start gap-2 text-lg">
                  <TriangleAlert className="mt-1 size-5 shrink-0 text-parcial" strokeWidth={2} />
                  {porCorregir.size === 1
                    ? "Un cargo de este mes no coincide con la carpeta"
                    : `${porCorregir.size} cargos de este mes no coinciden con la carpeta`}
                </CardTitle>
                <CardDescription className="text-sm">
                  Se generaron con lo que decía antes. Si fue un error, corregilo: lo que ya pagó pasa al cargo
                  corregido y sus recibos no cambian.
                </CardDescription>
              </CardHeader>
              <CardContent className="divide-y">
                {[...porCorregir.values()].map((c) => (
                  <div key={c.cargoId} className="space-y-2 py-3 first:pt-0 last:pb-0">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="min-w-0 font-medium break-words">
                        <DescripcionCargo texto={c.descripcion} />
                        <span className="font-normal text-muted-foreground"> · {labelPeriodo(c.periodo)}</span>
                      </span>
                      <Money monto={c.monto} className="font-semibold" />
                    </p>
                    <CorregirCargo clienteId={cliente.id} cargo={c} />
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
          {gestiona ? (
            <ConceptosCliente
              clienteId={cliente.id}
              categoria={categoria}
              cuotasMes={cliente.cuotas_mes}
              items={itemsConceptos}
              disponibles={disponibles}
              altasPendientes={altasPendientes}
              cuotasPedidas={cuotasPedidas}
              rol={perfil.rol}
              mesGenerado={mesGenerado}
            />
          ) : (
            <QuePagaLectura items={itemsConceptos} categoria={categoria} cuotasMes={cliente.cuotas_mes} />
          )}
        </TabsContent>

        {/* ------------------------------------------------ Documentos (la base se los muestra solo a
            quien gestiona al cliente) */}
        {gestiona ? (
          <TabsContent value="documentos" className="pt-4 text-base">
            <DocumentosCliente
              clienteId={cliente.id}
              documentos={documentos.map((d) => ({
                id: d.id,
                titulo: d.titulo,
                categoria: d.categoria,
                creado_en: d.creado_en,
                subidoPor: nombreUsuario(d.subido_por),
                url: urlPorRuta.get(d.storage_path) ?? null,
              }))}
              usadas={categoriasUsadas}
              puedeBorrar
            />
          </TabsContent>
        ) : null}

        {/* ------------------------------------------------ Registros (M5) */}
        {puedeRegistrar ? (
          <TabsContent value="registros" className="space-y-6 pt-4 text-base">
            <RegistrosCliente clienteId={cliente.id} puedeRegistrar={puedeRegistrar} />
            <CircularesCliente clienteId={cliente.id} />
          </TabsContent>
        ) : null}

        {/* ------------------------------------------------ Medidores */}
        {energia ? (
          <TabsContent value="medidores" className="space-y-4 pt-4 text-base">
            {energia.ultimoPeriodo ? (
              <div className="flex justify-end">
                <BotonCedulon clienteId={cliente.id} periodo={energia.ultimoPeriodo} />
              </div>
            ) : null}
            <MedidoresCliente
              clienteId={cliente.id}
              medidores={energia.medidores}
              espaciosCliente={espaciosPlano.map((e) => e.id)}
              abono={energia.abono}
              rol={perfil.rol}
              ambulante={categoria === "ambulante"}
              empleado={categoria === "empleado"}
            />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
