import { Client, PROOT } from "./plib.mjs";
import { pgServer, OWNER, pgq } from "./mlib.mjs";
const S = pgServer(`${PROOT}/multi-mi`, "kumi_stabp_mi", "a", "inspect");
await S.start();
try {
  const c = new Client(S.base);
  const r = await c.api("/auth/login", "POST", { email: OWNER.email, password: OWNER.password });
  const boot = await c.ok("/bootstrap"); c.workspace = boot.workspace.id;
  for (const sid of process.argv.slice(2)) {
    const d = await c.ok(`/sessions/${sid}`);
    console.log("==", sid);
    for (const m of d.messages) if (m.role === "assistant") console.log(m.id, JSON.stringify(m.data ?? null).slice(-400), m.durationMs);
    for (const rr of d.runs ?? []) console.log("run", rr.id, rr.status);
  }
} finally { await S.stop(); }
