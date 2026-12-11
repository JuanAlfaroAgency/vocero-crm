import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimit } from "@/lib/rate-limit";
import { HANDOFF_BACKUP_ACK } from "@/server/ai/handoff";
import {
  LIMITES_POR_DEFECTO,
  apartarTurno,
  limitesDelAgente,
  recortarEntrante,
  reiniciarTopePorHora,
} from "@/server/ai/limites";

/**
 * Tope de gasto del agente: al mensaje N+1 dentro de la hora NO se llama al
 * modelo y la conversación queda con una persona, con motivo `limite`.
 */

const sendText = vi.fn();
const chatJson = vi.fn();

vi.mock("@/server/inbox/send", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/inbox/send")>();
  return { ...original, sendText };
});
vi.mock("@/lib/ai", () => ({ chatJson }));
vi.mock("@/server/ai/credentials", () => ({
  getAiCredentialPublic: async () => null,
  getAiCredentialSecret: async () => null,
}));

// BD simulada: cola de resultados de select + capturas de update.
const selectQueue: unknown[][] = [];
const updates: Record<string, unknown>[] = [];

function cadena(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "where", "orderBy", "limit", "returning", "values", "set"]) {
    chain[m] = () => chain;
  }
  chain.then = (resolve: (v: unknown) => void) => Promise.resolve(rows).then(resolve);
  return chain;
}

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => cadena(selectQueue.shift() ?? []),
    insert: () => cadena([{ id: "msg_out" }]),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updates.push(values);
        return cadena([{ id: "cv_1" }]);
      },
    }),
  }),
  schema: new Proxy(
    {},
    {
      get: (_t, tabla) =>
        new Proxy({}, { get: (_t2, col) => `${String(tabla)}.${String(col)}` }),
    }
  ),
}));

const HORA = 60 * 60 * 1000;

function encolarTurno(text: string, extra: Record<string, unknown> = {}) {
  selectQueue.length = 0;
  selectQueue.push(
    [
      {
        id: "cv_1",
        organizationId: "org_1",
        contactId: "ct_1",
        channel: "whatsapp",
        isTest: false,
        aiEnabled: true,
        handoffAt: null,
        handoffReason: null,
        lastInboundAt: new Date(),
        ...extra,
      },
    ],
    [{ id: "agp_1", organizationId: "org_1", enabled: true, name: "Asistente" }],
    [{ id: "msg_1", direction: "in", text, createdAt: new Date() }],
    [], // base de conocimiento
    [] // etapas
  );
}

let runAgentTurn: (conversationId: string) => Promise<unknown>;
let updateConversation: typeof import("@/server/inbox/queries").updateConversation;

describe("tope de gasto del agente", () => {
  beforeAll(async () => {
    ({ runAgentTurn } = await import("@/server/ai/pipeline"));
    ({ updateConversation } = await import("@/server/inbox/queries"));
  }, 60_000);

  beforeEach(() => {
    resetRateLimit();
    updates.length = 0;
    sendText.mockReset();
    sendText.mockResolvedValue({ messageId: "msg_out" });
    chatJson.mockReset();
    chatJson.mockResolvedValue({
      ok: true,
      data: { action: "reply", text: "hola" },
      raw: "{}",
    });
    vi.stubEnv("OPENROUTER_API_TOKEN", "token-test");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function turno(text = "hola", extra: Record<string, unknown> = {}) {
    encolarTurno(text, extra);
    await runAgentTurn("cv_1");
  }

  it("al turno N+1 de la hora no llama al modelo: avisa y pasa a una persona", async () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_HOUR", "2");
    await turno();
    await turno();
    expect(chatJson).toHaveBeenCalledTimes(2);
    expect(updates.some((u) => u.handoffReason)).toBe(false);

    await turno();
    expect(chatJson).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: HANDOFF_BACKUP_ACK })
    );
    const traspaso = updates.find((u) => u.handoffReason);
    expect(traspaso?.handoffReason).toBe("limite");
    expect(traspaso?.handoffAt).toBeInstanceOf(Date);
  });

  it("el tope del día del negocio también corta", async () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_DAY", "1");
    await turno();
    await turno();
    expect(chatJson).toHaveBeenCalledTimes(1);
    expect(updates.some((u) => u.handoffReason === "limite")).toBe(true);
  });

  it("el Laboratorio no cuenta ni se frena", async () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_HOUR", "1");
    for (let i = 0; i < 3; i++) await turno("hola", { isTest: true });
    expect(chatJson).toHaveBeenCalledTimes(3);
    expect(updates.some((u) => u.handoffReason)).toBe(false);
  });

  it("«Reactivar IA» devuelve el cupo de la hora a esa conversación", async () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_HOUR", "1");
    await turno();
    await updateConversation("org_1", "cv_1", { reactivate: true });
    await turno();
    expect(chatJson).toHaveBeenCalledTimes(2);
  });

  it("recorta el mensaje larguísimo del cliente y manda el tope de respuesta", async () => {
    vi.stubEnv("AGENT_MAX_INPUT_CHARS", "10");
    await turno("x".repeat(5000));
    const [, mensajes, opciones] = chatJson.mock.calls[0]!;
    const delCliente = mensajes.find((m: { role: string }) => m.role === "user");
    expect(delCliente.content).toBe(`${"x".repeat(10)}… [mensaje recortado por largo]`);
    expect(opciones.maxTokens).toBe(LIMITES_POR_DEFECTO.tokensDeRespuesta);
  });
});

describe("la cuenta de turnos", () => {
  beforeEach(() => resetRateLimit());
  afterEach(() => vi.unstubAllEnvs());

  it("la hora es deslizante y cada conversación lleva la suya", () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_HOUR", "1");
    expect(apartarTurno("org_1", "cv_a", 0)).toBeNull();
    expect(apartarTurno("org_1", "cv_a", 1)).toBe("hora");
    expect(apartarTurno("org_1", "cv_b", 1)).toBeNull();
    expect(apartarTurno("org_1", "cv_a", HORA + 1)).toBeNull();
  });

  it("un número en bucle no se come el cupo diario de los demás", () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_HOUR", "1");
    vi.stubEnv("AGENT_MAX_TURNS_PER_DAY", "2");
    apartarTurno("org_1", "cv_bucle", 0);
    for (let i = 0; i < 50; i++) apartarTurno("org_1", "cv_bucle", i);
    expect(apartarTurno("org_1", "cv_otro", 60)).toBeNull();
    expect(apartarTurno("org_1", "cv_tercero", 61)).toBe("dia");
  });

  it("reactivar no borra el tope del día", () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_DAY", "1");
    apartarTurno("org_1", "cv_a", 0);
    reiniciarTopePorHora("cv_a");
    expect(apartarTurno("org_1", "cv_a", 1)).toBe("dia");
  });

  it("0 quita el tope; un valor mal escrito cae al valor por defecto", () => {
    vi.stubEnv("AGENT_MAX_TURNS_PER_HOUR", "0");
    vi.stubEnv("AGENT_MAX_TURNS_PER_DAY", "quinientos");
    vi.stubEnv("AGENT_MAX_INPUT_CHARS", "-5");
    vi.stubEnv("AGENT_MAX_OUTPUT_TOKENS", "");
    expect(limitesDelAgente()).toEqual({ ...LIMITES_POR_DEFECTO, turnosPorHora: 0 });
    for (let i = 0; i < 100; i++) expect(apartarTurno("org_1", "cv_a", i)).toBeNull();
  });

  it("un mensaje normal llega entero", () => {
    expect(recortarEntrante("¿Cuánto cuesta?")).toBe("¿Cuánto cuesta?");
  });
});
