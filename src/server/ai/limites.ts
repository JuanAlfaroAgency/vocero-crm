import { checkRateLimit, clearRateLimit } from "@/lib/rate-limit";

/**
 * Tope de gasto del agente incluido.
 *
 * Cada turno le cuesta al negocio una consulta al modelo con toda su base de
 * conocimiento. Sin tope, un número en bucle (otro bot que contesta solo, un
 * bromista) vacía el saldo del proveedor. Al pasarse, el turno NO llama al
 * modelo y la conversación queda con una persona, con motivo `limite`.
 *
 * La cuenta vive en memoria, como el resto del trabajo del agente: alcanza
 * para el monolito de una instancia y se pone en cero al reiniciar la app. Se
 * cuentan turnos, no llamadas: si el modelo contesta mal, `chatJson` reintenta
 * hasta tres veces dentro del mismo turno.
 *
 * Un valor mal escrito en el entorno cae al valor por defecto en vez de
 * tumbar la app o dejarla sin tope. `0` quita ese tope a propósito.
 */
const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;

export const LIMITES_POR_DEFECTO = {
  /** Turnos por conversación en una hora (una conversación = un contacto). */
  turnosPorHora: 30,
  /** Turnos de todo el negocio en 24 horas. */
  turnosPorDia: 500,
  /** Caracteres de cada mensaje del cliente que llegan al modelo. */
  caracteresPorMensaje: 2000,
  /** Largo máximo de la respuesta. Holgado: hay modelos que «piensan» aquí. */
  tokensDeRespuesta: 4000,
} as const;

function entero(crudo: string | undefined, porDefecto: number): number {
  const v = crudo?.trim() ?? "";
  return /^\d+$/.test(v) ? Number(v) : porDefecto;
}

export function limitesDelAgente() {
  return {
    turnosPorHora: entero(
      process.env.AGENT_MAX_TURNS_PER_HOUR,
      LIMITES_POR_DEFECTO.turnosPorHora
    ),
    turnosPorDia: entero(
      process.env.AGENT_MAX_TURNS_PER_DAY,
      LIMITES_POR_DEFECTO.turnosPorDia
    ),
    caracteresPorMensaje: entero(
      process.env.AGENT_MAX_INPUT_CHARS,
      LIMITES_POR_DEFECTO.caracteresPorMensaje
    ),
    tokensDeRespuesta: entero(
      process.env.AGENT_MAX_OUTPUT_TOKENS,
      LIMITES_POR_DEFECTO.tokensDeRespuesta
    ),
  };
}

const claveHora = (conversationId: string) => `agente:hora:${conversationId}`;
const claveDia = (organizationId: string) => `agente:dia:${organizationId}`;

export type TopeAlcanzado = "hora" | "dia";

/**
 * Aparta un turno. Devuelve qué tope se alcanzó, o `null` si hay cupo. La
 * hora va primero: un solo número en bucle se frena con la suya y deja de
 * gastar el cupo diario de los demás clientes.
 */
export function apartarTurno(
  organizationId: string,
  conversationId: string,
  now: number = Date.now()
): TopeAlcanzado | null {
  const { turnosPorHora, turnosPorDia } = limitesDelAgente();
  if (
    turnosPorHora > 0 &&
    !checkRateLimit(
      claveHora(conversationId),
      { windowMs: HORA_MS, max: turnosPorHora },
      now
    ).allowed
  ) {
    return "hora";
  }
  if (
    turnosPorDia > 0 &&
    !checkRateLimit(
      claveDia(organizationId),
      { windowMs: DIA_MS, max: turnosPorDia },
      now
    ).allowed
  ) {
    return "dia";
  }
  return null;
}

/**
 * El dueño pulsó «Reactivar IA»: ya vio la conversación y decidió que siga el
 * agente. Su cuenta por hora empieza de cero; sin esto, el siguiente mensaje
 * la regresaría a una persona. El tope del día no se toca.
 */
export function reiniciarTopePorHora(conversationId: string): void {
  clearRateLimit(claveHora(conversationId));
}

/** Recorta un mensaje del cliente antes de mandarlo al modelo. */
export function recortarEntrante(texto: string): string {
  const max = limitesDelAgente().caracteresPorMensaje;
  if (max === 0 || texto.length <= max) return texto;
  return `${texto.slice(0, max)}… [mensaje recortado por largo]`;
}
