/**
 * Self-test E2E del tope de gasto del agente: al mensaje N+1 de la hora el
 * modelo no contesta, el cliente recibe el aviso y la conversación queda con
 * una persona (motivo `limite`). «Reactivar IA» le devuelve el cupo.
 *
 * Uso: la app corriendo con los mocks, un tope chico y una coalescencia corta
 * (AGENT_MAX_TURNS_PER_HOUR=2, AGENT_COALESCE_MS=1500), y las MISMAS variables:
 *   node --env-file=.env scripts/e2e-tope.mjs
 */
const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const TOPE = Number(process.env.AGENT_MAX_TURNS_PER_HOUR);
const PN = "PN-E2E-1";
let cookie = "";
let failures = 0;
let checks = 0;

function ok(name, cond, extra = "") {
  checks++;
  if (!cond) failures++;
  console.log(cond ? `  OK  ${name}` : `  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
}

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
    },
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  return { res, json: await res.json().catch(() => null) };
}

const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });
const put = (path, body) => api(path, { method: "PUT", body: JSON.stringify(body) });

async function hasta(cond, ms = 20000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function main() {
  if (!(TOPE >= 1 && TOPE <= 5)) {
    console.error("Este guion necesita AGENT_MAX_TURNS_PER_HOUR entre 1 y 5.");
    process.exit(1);
  }
  const cuenta = { email: "e2e@vocero.test", password: "password-e2e-123" };
  let sesion = await post("/api/auth/sign-up/email", { ...cuenta, name: "Operador E2E" });
  if (!sesion.res.ok) sesion = await post("/api/auth/sign-in/email", cuenta);
  ok("registro o login del operador", sesion.res.ok, JSON.stringify(sesion.json));
  const conn = await put("/api/settings/whatsapp", {
    wabaId: "WABA-E2E",
    phoneNumberId: PN,
    token: "tok-e2e",
  });
  ok("WhatsApp conectado al simulador", conn.res.ok, JSON.stringify(conn.json));
  await put("/api/agent/profile", { enabled: true });

  const corrida = Date.now().toString().slice(-6);
  const decir = (n) =>
    post("/api/dev/wa-mock/inbound", {
      phoneNumberId: PN,
      from: `5214629${corrida}`,
      name: "Número en bucle",
      text: `hola ${n}`,
      waMessageId: `wamid.e2e.tope.${corrida}.${n}`,
    });
  const conv = async () =>
    ((await api("/api/conversations")).json?.conversations ?? []).find(
      (c) => c.contact.phone === `524629${corrida}`
    );
  const salientes = async () => {
    const c = await conv();
    if (!c) return [];
    const { json } = await api(`/api/conversations/${c.id}/messages`);
    return (json?.messages ?? []).filter((m) => m.direction === "out");
  };

  for (let n = 1; n <= TOPE; n++) {
    await decir(n);
    await hasta(async () => (await salientes()).length >= n);
  }
  ok(
    `los primeros ${TOPE} mensajes los contesta el agente`,
    (await salientes()).length === TOPE && !(await conv())?.handoffAt,
    JSON.stringify((await salientes()).map((m) => m.text))
  );

  await decir(TOPE + 1);
  await hasta(async () => Boolean((await conv())?.handoffAt));
  const cortada = await conv();
  ok(
    "el siguiente la pasa a una persona, con motivo `limite`",
    Boolean(cortada?.handoffAt) && cortada?.handoffReason === "limite",
    JSON.stringify({ at: cortada?.handoffAt, motivo: cortada?.handoffReason })
  );
  const trasElTope = await salientes();
  ok(
    "y el cliente recibe el aviso, no silencio",
    trasElTope.length === TOPE + 1 &&
      trasElTope.some((m) => /persona del equipo/.test(m.text ?? "")),
    JSON.stringify(trasElTope.map((m) => m.text))
  );

  await api(`/api/conversations/${cortada.id}`, {
    method: "PATCH",
    body: JSON.stringify({ reactivate: true }),
  });
  await decir(TOPE + 2);
  await hasta(async () => (await salientes()).length >= TOPE + 2);
  ok(
    "con «Reactivar IA» el agente vuelve a contestar",
    (await salientes()).length === TOPE + 2 && !(await conv())?.handoffAt,
    JSON.stringify((await conv())?.handoffReason)
  );
  await put("/api/agent/profile", { enabled: false });

  console.log(`\n${checks - failures}/${checks} checks`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
