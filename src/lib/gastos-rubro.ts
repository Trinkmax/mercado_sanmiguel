import { redondear2 } from "@/lib/format";

/**
 * Los gastos del mes por rubro, con UNA sola definición para Reportes, la impresión para la
 * contadora y el Excel del balance: un renglón por rubro, con todo lo que se gastó.
 *
 * `resumen_gastos` devuelve una fila por rubro Y por tipo: un rubro con gastos cargados como
 * fijos y otros como variables viene dos veces. Mostrar las dos filas sueltas (los fijos
 * arriba, los variables abajo) hacía leer una sola: en noviembre de 2026 Tratamiento de
 * Residuos parecía haber gastado $ 600.000 y eran $ 800.000. Acá se juntan, sin perder cuánto
 * es de cada tipo.
 */
export type TipoGasto = "fijo" | "variable";

export const LABEL_TIPO_GASTO: Record<TipoGasto, string> = { fijo: "Fijo", variable: "Variable" };

const TIPOS: TipoGasto[] = ["fijo", "variable"];

/** Una fila de `resumen_gastos`. */
export type FilaResumenGastos = {
  codigo: string;
  nombre: string;
  tipo: TipoGasto;
  pagado: number | string | null;
  pendiente: number | string | null;
};

export type MontosGasto = { pagado: number; pendiente: number };

/** Un rubro en el mes. Siempre: pagado + pendiente = fijo + variable. */
export type GastosDeRubro = MontosGasto & {
  codigo: string;
  nombre: string;
  /** De lo pagado y lo pendiente, cuánto se cargó como fijo… */
  fijo: number;
  /** …y cuánto como variable. */
  variable: number;
  /** Los tipos que tuvo en el mes: los dos, si se cargaron gastos de uno y de otro. */
  tipos: TipoGasto[];
};

export type ResumenGastos = {
  /** Por código, como en el padrón de rubros y en la planilla de gastos. */
  rubros: GastosDeRubro[];
  fijos: MontosGasto;
  variables: MontosGasto;
  total: MontosGasto;
};

/** Lo pagado y lo que falta pagar, juntos. */
export function pagadoYPendiente(m: MontosGasto): number {
  return redondear2(m.pagado + m.pendiente);
}

/** Redondeado al centavo: la suma no arrastra el ruido de la coma flotante. */
function sumar(filas: readonly FilaResumenGastos[]): MontosGasto {
  return {
    pagado: redondear2(filas.reduce((acc, f) => acc + Number(f.pagado ?? 0), 0)),
    pendiente: redondear2(filas.reduce((acc, f) => acc + Number(f.pendiente ?? 0), 0)),
  };
}

/** Junta las filas de `resumen_gastos`: un renglón por rubro y los totales del mes. */
export function gastosPorRubro(filas: readonly FilaResumenGastos[]): ResumenGastos {
  const porCodigo = new Map<string, FilaResumenGastos[]>();
  for (const f of filas) {
    const previas = porCodigo.get(f.codigo);
    if (previas) previas.push(f);
    else porCodigo.set(f.codigo, [f]);
  }

  const deTipo = (lista: readonly FilaResumenGastos[], tipo: TipoGasto) =>
    sumar(lista.filter((f) => f.tipo === tipo));

  const rubros = [...porCodigo.values()]
    .map((lista) => ({
      codigo: lista[0].codigo,
      nombre: lista[0].nombre,
      ...sumar(lista),
      fijo: pagadoYPendiente(deTipo(lista, "fijo")),
      variable: pagadoYPendiente(deTipo(lista, "variable")),
      tipos: TIPOS.filter((t) => lista.some((f) => f.tipo === t)),
    }))
    .sort((a, b) => a.codigo.localeCompare(b.codigo));

  return {
    rubros,
    fijos: deTipo(filas, "fijo"),
    variables: deTipo(filas, "variable"),
    total: sumar(filas),
  };
}
