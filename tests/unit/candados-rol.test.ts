import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Candados por rol (B1–B4 del ROADMAP del fork).
 *
 * El menú esconde Ajustes a un `member`, pero esconder no es impedir: las
 * rutas que ESCRIBEN configuración tienen que rechazarlo en el servidor, la
 * llave de IA guardada no puede viajar a una dirección cualquiera, nadie
 * puede crearse una segunda organización y la dirección secreta del webhook
 * solo la ve quien configura.
 */

const { requireSession, UnauthorizedError } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("@/lib/auth/session", () => ({ requireSession, UnauthorizedError }));

const getAiCredentialSecret = vi.hoisted(() => vi.fn());
vi.mock("@/server/ai/credentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/ai/credentials")>()),
  getAiCredentialSecret,
}));

import { withConfigurador } from "@/lib/api";
import { organizationOptions } from "@/lib/auth/organization-options";
import {
  aiProbeSchema,
  baseUrlPermitida,
  llaveParaProbar,
} from "@/server/ai/settings";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

const sesion = (role: string) => ({
  userId: "usr_1",
  organizationId: "org_1",
  role,
});

beforeEach(() => {
  requireSession.mockReset();
  getAiCredentialSecret.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("B1 · withConfigurador", () => {
  const handler = vi.fn(async () => Response.json({ ok: true }));
  const ruta = withConfigurador(handler);

  beforeEach(() => handler.mockClear());

  it("un member recibe 403 y el handler no corre", async () => {
    requireSession.mockResolvedValue(sesion("member"));
    const res = await ruta();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden");
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin"])("un %s pasa", async (role) => {
    requireSession.mockResolvedValue(sesion(role));
    const res = await ruta();
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("sin sesión sigue siendo 401", async () => {
    requireSession.mockRejectedValue(new UnauthorizedError());
    const res = await ruta();
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });
});

/**
 * Guardarraíl: cada método que escribe configuración va envuelto en
 * `withConfigurador`. Si agregas una ruta de ajustes nueva, súmala aquí.
 */
const CONFIGURACION: Record<string, string[]> = {
  "settings/whatsapp": ["PUT", "DELETE"],
  "settings/whatsapp/test": ["POST"],
  "settings/ai": ["PUT", "DELETE"],
  "settings/ai/test": ["POST"],
  "settings/ai/models": ["POST"],
  "settings/capi": ["PUT", "DELETE"],
  "settings/google": ["PUT", "DELETE"],
  "settings/google/test": ["POST"],
  "settings/zoom": ["PUT", "DELETE"],
  "settings/zoom/test": ["POST"],
  "settings/instagram": ["PUT"],
  // B4: la URL secreta y el verify token, solo para quien configura.
  "settings/webhook": ["GET", "POST"],
  "agent/profile": ["PUT"],
  kb: ["POST"],
  "kb/[id]": ["PATCH", "DELETE"],
  "pipeline/stages": ["POST"],
  "pipeline/stages/[id]": ["PATCH", "DELETE"],
  "calendar/settings": ["PUT"],
  templates: ["POST"],
  "templates/sync": ["POST"],
  "seed/demo": ["POST"],
};

/** Lo que un member necesita para atender: NO debe llevar el candado. */
const OPERACION: Record<string, string[]> = {
  conversations: ["GET"],
  "pipeline/board": ["GET"],
  "pipeline/stages": ["GET"],
  "pipeline/leads/[id]": ["PATCH"],
  templates: ["GET"],
};

const leer = (ruta: string) =>
  readFileSync(path.join(ROOT, "src", "app", "api", ruta, "route.ts"), "utf8");

describe("B1/B4 · guardarraíl de rutas", () => {
  for (const [ruta, metodos] of Object.entries(CONFIGURACION)) {
    for (const m of metodos) {
      it(`${m} /api/${ruta} exige poder configurar`, () => {
        expect(leer(ruta)).toMatch(
          new RegExp(`export const ${m} = withConfigurador\\(`)
        );
      });
    }
  }

  for (const [ruta, metodos] of Object.entries(OPERACION)) {
    for (const m of metodos) {
      it(`${m} /api/${ruta} sigue abierto al equipo`, () => {
        const code = leer(ruta);
        expect(code).toMatch(new RegExp(`export const ${m} = withAuth\\(`));
      });
    }
  }
});

describe("B2 · la llave de IA guardada no sale a otra dirección", () => {
  const guardada = {
    token: "sk-or-guardada-0001",
    baseUrl: "https://openrouter.ai/api",
  };

  it("la llave escrita se usa tal cual, sin tocar la guardada", async () => {
    const llave = await llaveParaProbar("org_1", "sk-escrita-1234", "https://x.example");
    expect(llave).toEqual({ token: "sk-escrita-1234", guardada: false });
    expect(getAiCredentialSecret).not.toHaveBeenCalled();
  });

  it("sin llave escrita, la guardada va solo a SU proveedor", async () => {
    getAiCredentialSecret.mockResolvedValue(guardada);
    expect(
      await llaveParaProbar("org_1", undefined, "https://openrouter.ai/api/v1")
    ).toEqual({ token: guardada.token, guardada: true });
  });

  it("sin llave escrita y con OTRA dirección, no hay llave", async () => {
    getAiCredentialSecret.mockResolvedValue(guardada);
    expect(
      await llaveParaProbar("org_1", undefined, "https://atacante.example/api")
    ).toBeNull();
  });

  describe("en producción", () => {
    beforeEach(() => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("WA_MOCK_ENABLED", "");
    });

    it.each([
      "http://api.example.com",
      "https://localhost:11434",
      "https://127.0.0.1",
      "https://10.0.0.5/v1",
      "https://172.20.1.1",
      "https://192.168.1.10",
      "https://169.254.169.254/latest",
      "https://100.64.0.1",
      "https://[::1]:8080",
      "https://[fd00::1]",
    ])("rechaza %s", (url) => {
      expect(baseUrlPermitida(url)).toBe(false);
    });

    it.each(["https://api.groq.com/openai/v1", "https://openrouter.ai/api"])(
      "acepta %s",
      (url) => {
        expect(baseUrlPermitida(url)).toBe(true);
      }
    );

    it("el formulario rechaza una base URL interna con un mensaje claro", () => {
      const r = aiProbeSchema.safeParse({
        provider: "openai_compatible",
        baseUrl: "https://192.168.1.10",
        model: "m",
      });
      expect(r.success).toBe(false);
      expect(JSON.stringify(r.error?.issues)).toMatch(/red interna/);
    });
  });

  it("en desarrollo se permite el simulador en http://localhost", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(baseUrlPermitida("http://localhost:3000/api/dev/ai-mock")).toBe(true);
  });
});

describe("B3 · nadie se crea una organización propia", () => {
  it("el plugin tiene cerrada la creación de organizaciones", async () => {
    expect(organizationOptions.allowUserToCreateOrganization).toBe(false);
    const { organization } = await import("better-auth/plugins");
    const plugin = organization(organizationOptions);
    expect(plugin.options?.allowUserToCreateOrganization).toBe(false);
    expect(plugin.options?.creatorRole).toBe("owner");
  });

  it("auth/index.ts usa esas opciones", () => {
    const code = readFileSync(path.join(ROOT, "src", "lib", "auth", "index.ts"), "utf8");
    expect(code).toMatch(/organization\(organizationOptions\)/);
  });

  it("la membresía activa es la más antigua, no una cualquiera", () => {
    const code = readFileSync(
      path.join(ROOT, "src", "server", "auth", "on-signup.ts"),
      "utf8"
    );
    const resolve = code.slice(code.indexOf("export async function resolveMembership"));
    expect(resolve).toMatch(/\.orderBy\(asc\(schema\.member\.createdAt\)/);
  });
});
