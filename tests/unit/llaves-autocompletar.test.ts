import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Los campos de llaves y tokens de Ajustes no deben dejar que el navegador
 * los rellene con la contraseña guardada de la cuenta: Chrome ignora
 * `autoComplete="off"` en campos de contraseña, y «Probar conexión» mandaría
 * esa contraseña al proveedor. `new-password` sí lo respeta.
 */
const DIR = join(process.cwd(), "src/components/settings");

function camposDeSecreto(): { archivo: string; bloque: string }[] {
  const campos: { archivo: string; bloque: string }[] = [];
  for (const archivo of readdirSync(DIR).filter((f) => f.endsWith(".tsx"))) {
    const texto = readFileSync(join(DIR, archivo), "utf8");
    for (const bloque of texto.match(/<Input\b[\s\S]*?\/>/g) ?? []) {
      if (bloque.includes('"password"')) campos.push({ archivo, bloque });
    }
  }
  return campos;
}

describe("campos de llaves en Ajustes", () => {
  const campos = camposDeSecreto();

  it("encuentra los campos de llaves (IA, WhatsApp, Messenger, conectores)", () => {
    const archivos = new Set(campos.map((c) => c.archivo));
    for (const esperado of [
      "ai-client.tsx",
      "whatsapp-wizard.tsx",
      "messenger-client.tsx",
      "connector-credentials.tsx",
    ]) {
      expect(archivos).toContain(esperado);
    }
  });

  it.each(campos.map((c) => [c.archivo, c.bloque]))(
    "%s: el campo secreto usa autoComplete new-password",
    (_archivo, bloque) => {
      expect(bloque).toContain("new-password");
    }
  );
});
