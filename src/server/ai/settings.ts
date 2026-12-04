import { z } from "zod";
import {
  AI_PROVIDERS,
  AI_PROVIDER_PRESETS,
  apiRoot,
  last4,
  type AiProviderId,
} from "@/lib/ai/presets";
import {
  envAiProvider,
  estadoIaDe,
  mensajeDeEstado,
  type EstadoIa,
} from "@/lib/ai/provider";
import {
  getAiCredentialPublic,
  getAiCredentialSecret,
  type AiCredentialPublic,
} from "@/server/ai/credentials";
import { isMockEnabled } from "@/lib/env";

/**
 * Ajustes → IA: lo que valida y lo que devuelve `/api/settings/ai`. Fuera del
 * `route.ts` para poder probarlo sin sesión.
 */

const baseUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), {
    message: "La base URL debe empezar por http:// o https://",
  })
  .refine((u) => baseUrlPermitida(u), {
    message:
      "La base URL debe usar https:// y no puede apuntar a la red interna del servidor",
  });

/**
 * El mínimo de la llave es laxo a propósito: el formato lo decide el proveedor
 * y cambia sin avisar. Quien manda sobre si sirve es el proveedor al usarla
 * («Probar conexión»).
 */
const tokenSchema = z.string().trim().min(8).max(4096);

const modelSchema = z.string().trim().min(1).max(200);

const conProveedor = {
  // Sin `.default()`: con él, `parseBody` infiere el tipo de ENTRADA (con
  // `undefined`) y el handler pierde el tipado. La UI siempre lo manda.
  provider: z.enum(AI_PROVIDERS),
  /** Obligatoria con «Otro compatible con OpenAI»; con OpenRouter se ignora. */
  baseUrl: baseUrlSchema.optional(),
};

function exigeBaseUrl(
  data: { provider: AiProviderId; baseUrl?: string },
  ctx: z.RefinementCtx
) {
  if (data.provider === "openai_compatible" && !data.baseUrl) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["baseUrl"],
      message: "Con «Otro compatible con OpenAI» hay que indicar la base URL",
    });
  }
}

/** `PUT /api/settings/ai`: sin `token` solo cambia proveedor/modelo. */
export const aiSettingsPutSchema = z
  .object({
    ...conProveedor,
    model: modelSchema,
    token: tokenSchema.optional(),
  })
  .superRefine(exigeBaseUrl);

/** `POST /api/settings/ai/test`: sin `token` se prueba la llave guardada. */
export const aiProbeSchema = z
  .object({
    ...conProveedor,
    model: modelSchema,
    token: tokenSchema.optional(),
  })
  .superRefine(exigeBaseUrl);

/** `POST /api/settings/ai/models`: sin `token` se usa la llave guardada. */
export const aiModelsSchema = z
  .object({
    ...conProveedor,
    token: tokenSchema.optional(),
  })
  .superRefine(exigeBaseUrl);

/** La base URL que de verdad se usa: la del preset, o la escrita. */
export function baseUrlEfectiva(
  provider: AiProviderId,
  baseUrl: string | undefined
): string {
  const preset = AI_PROVIDER_PRESETS[provider].baseUrl;
  if (preset) return preset;
  // El esquema ya exigió la base URL para este preset; el fallback solo
  // calma al tipado.
  return (baseUrl ?? "").trim().replace(/\/+$/, "");
}

/**
 * La llave con la que probar o listar: la escrita, o la guardada. `null` si
 * no hay ninguna de las dos.
 *
 * La guardada solo viaja al MISMO proveedor donde está guardada: con otra
 * base URL hay que escribir la llave.
 */
export async function llaveParaProbar(
  organizationId: string,
  escrita: string | undefined,
  baseUrl: string
): Promise<{ token: string; guardada: boolean } | null> {
  if (escrita) return { token: escrita, guardada: false };
  const cred = await getAiCredentialSecret(organizationId);
  if (!cred) return null;
  if (apiRoot(cred.baseUrl) !== apiRoot(baseUrl)) return null;
  return { token: cred.token, guardada: true };
}

/**
 * ¿Se puede usar esta base URL en esta instalación?
 *
 * En producción solo `https` y nunca una dirección de la red interna
 * (localhost, 10.x, 172.16–31.x, 192.168.x, 169.254.x, 100.64/10, ::1,
 * fc00::/7, fe80::/10): «Probar conexión» y «Traer modelos» hacen la llamada
 * DESDE el servidor. En desarrollo y con los mocks encendidos se permite todo (el
 * simulador de IA vive en `http://localhost`).
 *
 * Límite conocido: revisa la dirección escrita, no a qué IP resuelve un
 * nombre. Un modelo propio dentro de la misma red (Ollama, vLLM) no se puede
 * usar en producción sin publicarlo con `https`.
 */
export function baseUrlPermitida(url: string): boolean {
  if (process.env.NODE_ENV !== "production" || isMockEnabled()) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  return !hostInterno(parsed.hostname);
}

function hostInterno(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal")) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (h.includes(":")) {
    return (
      h === "::" ||
      h === "::1" ||
      /^f[cd][0-9a-f]{2}:/.test(h) ||
      /^fe[89ab][0-9a-f]:/.test(h) ||
      h.startsWith("::ffff:")
    );
  }
  return false;
}

export type AiSettingsView = {
  credencial: {
    proveedor: AiProviderId;
    baseUrl: string;
    modelo: string;
    tokenLast4: string;
    estado: AiCredentialPublic["status"];
    motivo: string | null;
    desde: string | null;
    actualizado: string;
  } | null;
  /** Lo que resuelve el adaptador ahora mismo (fila, y si no, entorno). */
  activa: boolean;
  origen: "org" | "env" | null;
  mensaje: string | null;
  /** Las variables `OPENROUTER_*`, si están: el respaldo. */
  respaldoEntorno: { baseUrl: string; modelo: string; tokenLast4: string } | null;
};

export function credencialVista(
  cred: AiCredentialPublic | null
): AiSettingsView["credencial"] {
  if (!cred) return null;
  return {
    proveedor: cred.provider,
    baseUrl: cred.baseUrl,
    modelo: cred.model,
    tokenLast4: cred.tokenLast4,
    estado: cred.status,
    motivo: cred.statusReason,
    desde: cred.statusChangedAt?.toISOString() ?? null,
    actualizado: cred.updatedAt.toISOString(),
  };
}

export async function vistaAjustesIa(
  organizationId: string
): Promise<AiSettingsView> {
  const [cred, estado] = await Promise.all([
    getAiCredentialPublic(organizationId),
    estadoIaDe(organizationId),
  ]);
  return armarVista(cred, estado);
}

/** Pura, para las pruebas. */
export function armarVista(
  cred: AiCredentialPublic | null,
  estado: EstadoIa
): AiSettingsView {
  const env = envAiProvider();
  return {
    credencial: credencialVista(cred),
    activa: estado.activa,
    origen: estado.activa ? estado.origen : null,
    mensaje: mensajeDeEstado(estado),
    respaldoEntorno: env
      ? { baseUrl: env.baseUrl, modelo: env.model, tokenLast4: last4(env.token) }
      : null,
  };
}
