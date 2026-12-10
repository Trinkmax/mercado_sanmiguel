import { saldoCargo } from "@/lib/format";

/**
 * La deuda de los meses anteriores, aparte de la del mes en curso (pedido de Luciano Zavorra,
 * Líder, 10/12/2026: «cuánto se debe de noviembre o de meses anteriores, en un apartado
 * distinto, es decir, saldos por pagar y deuda ya vencida»; «quiero ver la deuda vencida del
 * mes de noviembre únicamente»).
 *
 * Misma regla que `v_deuda_clientes.deuda_vencida` y la lista «Vencidos» de Clientes: vencido
 * es lo que no se pagó de un cargo cuyo vencimiento ya pasó, a precio completo salvo que el
 * Líder le haya sacado la pérdida del beneficio (0070), y sin los reconocimientos de deuda
 * (van con su plan de pago y no vencen, 0055). Cada cargo cuenta en el mes al que pertenece
 * (su `periodo`, el mismo de Reportes); la deuda pasada (lo de antes del sistema) va en su
 * propio renglón.
 */

/** Lo que hace falta de cada cargo pendiente (sale de `cargos`). */
export type CargoPendiente = {
  periodo: string;
  vencimiento: string;
  estado: string;
  monto: number | string;
  monto_pagado: number | string;
  descuento_pronto_pago: number | string;
  mantiene_beneficio: boolean;
  reconocimiento: boolean;
  /** "deuda" = deuda pasada o reconocimiento de deuda (src/lib/deuda-pasada.ts). */
  origen: string;
  cliente_id: string;
};

/** Un renglón: lo vencido de un mes, o la deuda pasada (`periodo` null). */
export type MesDeuda = {
  periodo: string | null;
  vencido: number;
  clientes: number;
};

/** Un monto con cuántos clientes lo deben. */
export type MontoClientes = { monto: number; clientes: number };

export type DeudaAnterior = {
  /** Del mes más nuevo al más viejo; la deuda pasada al final. */
  meses: MesDeuda[];
  /** Todo lo vencido (la suma de `meses`). */
  vencido: number;
  /** Clientes distintos con algo vencido. */
  clientes: number;
  /** De lo vencido, lo de clientes dados de baja (la lista «Vencidos» no los muestra). */
  bajas: MontoClientes;
  /** Reconocimientos de deuda: se deben, pero no cuentan como vencidos. */
  reconocimiento: MontoClientes;
  /** De meses anteriores que todavía no vence (lo cargado después, que vence con el mes en curso). */
  enTermino: MontoClientes;
};

/** Junta montos en centavos enteros y clientes distintos. */
class Acumulador {
  centavos = 0;
  private ids = new Set<string>();
  sumar(centavos: number, cliente: string) {
    this.centavos += centavos;
    this.ids.add(cliente);
  }
  get clientes() {
    return this.ids.size;
  }
  resultado(): MontoClientes {
    return { monto: this.centavos / 100, clientes: this.ids.size };
  }
}

const DEUDA_PASADA = "deuda-pasada";

/**
 * Resume los cargos pendientes de meses anteriores y los vencidos.
 * - `hoy`: el día argentino ("2026-12-10"); vencido = vencimiento anterior a hoy.
 * - `periodoActual`: el mes en curso ("2026-12-01"); lo de antes es "de meses anteriores".
 * - `bajas`: ids de los clientes dados de baja.
 * Los cargos del mes en curso que todavía no vencen no cuentan: son lo del mes.
 */
export function resumirDeudaAnterior(
  cargos: readonly CargoPendiente[],
  hoy: string,
  periodoActual: string,
  bajas: ReadonlySet<string> = new Set()
): DeudaAnterior {
  const porMes = new Map<string, Acumulador>();
  const vencido = new Acumulador();
  const deBajas = new Acumulador();
  const reconocimiento = new Acumulador();
  const enTermino = new Acumulador();

  for (const c of cargos) {
    // El saldo de hoy, en centavos enteros: la misma cuenta que la base (saldoCargo).
    const centavos = Math.round(
      saldoCargo(
        {
          estado: c.estado,
          monto: Number(c.monto),
          monto_pagado: Number(c.monto_pagado),
          descuento_pronto_pago: Number(c.descuento_pronto_pago),
          vencimiento: c.vencimiento,
          mantiene_beneficio: c.mantiene_beneficio,
        },
        hoy
      ) * 100
    );
    if (centavos <= 0) continue;

    if (c.reconocimiento) {
      reconocimiento.sumar(centavos, c.cliente_id);
      continue;
    }
    if (c.vencimiento >= hoy) {
      if (c.periodo < periodoActual) enTermino.sumar(centavos, c.cliente_id);
      continue;
    }

    const clave = c.origen === "deuda" ? DEUDA_PASADA : c.periodo.slice(0, 10);
    let mes = porMes.get(clave);
    if (!mes) {
      mes = new Acumulador();
      porMes.set(clave, mes);
    }
    mes.sumar(centavos, c.cliente_id);
    vencido.sumar(centavos, c.cliente_id);
    if (bajas.has(c.cliente_id)) deBajas.sumar(centavos, c.cliente_id);
  }

  const meses: MesDeuda[] = [...porMes.entries()]
    .sort(([a], [b]) => (a === DEUDA_PASADA ? 1 : b === DEUDA_PASADA ? -1 : b.localeCompare(a)))
    .map(([clave, acc]) => ({
      periodo: clave === DEUDA_PASADA ? null : clave,
      vencido: acc.centavos / 100,
      clientes: acc.clientes,
    }));

  return {
    meses,
    vencido: vencido.centavos / 100,
    clientes: vencido.clientes,
    bajas: deBajas.resultado(),
    reconocimiento: reconocimiento.resultado(),
    enTermino: enTermino.resultado(),
  };
}
