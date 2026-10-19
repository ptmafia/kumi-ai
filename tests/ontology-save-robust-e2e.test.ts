// fix/save-ontology-robust 端到端（脚本化模型，sqlite / pg 都跑）：按 WP11 ML-upbuild@de 的路线——上传德文订单表、propose_type_from_data 带列声明
// （声明照抄 WP11 r1 修后那次运行的 proposeColumns），再按 deepseek 真实写法调 save_ontology：
// ① 类型只交 { op, kind, name, reason }（WP11 r1 崩在 'retired'、或退回「类型还没有业务说明」循环 6 轮）→ 出确认卡、批准后保存，说明按提议补上；
// ② 度量 / 指标把 value 拆成 valueTitle / "value.on"（夹具里的真实写法）→ 拼回 value，出确认卡、保存；
// ③ 指标没有 value（崩在 'reuse' 的写法）→ 退回写清 changes[0].value 与正确写法，不是 Cannot read properties of undefined。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("ontology-save-robust-e2e");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();

after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await getOntology(owner, "core");
await patchOntology(owner, "core", { settings: { timezone: "Europe/Berlin", currency: "EUR" } as never });

const created = await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "robust-model", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(created.status, 201, created.text);
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: created.body.id })).status, 200);
await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });

type Step = (r: Record<string, any>) => any;
let steps: Step[] = [];
const seen: Record<string, any> = {};
const raw: Record<string, string> = {};
const jsonOf = (content: string) => {
  try {
    return JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
  } catch {
    return { raw: content };
  }
};
model.setScript("robust-model", (i) => {
  for (const x of i.toolResults) {
    seen[x.id] = jsonOf(x.content);
    raw[x.id] = x.content;
  }
  const step = steps[i.toolResults.length] ?? (() => ({ text: "Fertig." }));
  return step(seen);
});
const call = (id: string, name: string, args: unknown) => ({ calls: [{ id, name, args }] });

async function upload(sessionId: string, name: string, body: string): Promise<string> {
  const up = await fetch(app.base + `/api/sessions/${sessionId}/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": "text/csv", origin: app.base }, body });
  assert.equal(up.status, 201, await up.clone().text());
  return (await up.json()).id;
}
let cards = 0;
async function drive(runId: string) {
  for (let k = 0; k < 20; k++) {
    const run = await app.waitRun(runId, (x: any) => x.status === "awaiting_approval" || x.status !== "running");
    if (run.status !== "awaiting_approval") return run;
    for (const a of run.actions ?? [])
      if (a.status === "awaiting_approval") {
        cards++;
        assert.equal((await app.request(`/actions/${a.id}/decision`, "POST", { approved: true })).status, 200);
      }
  }
  throw new Error("运行没结束");
}

// WP11 ML-upbuild@de 的表（cases.mjs：bestellungen.csv，Bestellnummer / Bestelldatum / Filiale / Umsatz）
const CSV = "Bestellnummer,Bestelldatum,Filiale,Umsatz\nB-1001,2026-09-01,Berlin,1200\nB-1002,2026-09-02,Köln,980\nB-1003,2026-09-02,Berlin,1530\nB-1004,2026-09-03,Hamburg,760\nB-1005,2026-09-04,Köln,1840\nB-1006,2026-09-05,Hamburg,1210\n";
// WP11 r1 修后 ML-upbuild@de 那次运行模型交的列声明（extra.proposeColumns，原样）
const COLUMNS = [
  { column: "Bestellnummer", name: "order_number", title: "Bestellnummer", role: "identifier", description: "Die Nummer der Bestellung; jede Bestellung kommt genau einmal vor." },
  { column: "Bestelldatum", name: "order_date", title: "Bestelldatum", role: "event_time", description: "Der Tag, an dem die Bestellung aufgegeben wurde; danach werden Zeiträume geschnitten." },
  { column: "Filiale", name: "store_name", title: "Filiale", role: "dimension", description: "Die Filiale, in der die Bestellung angefallen ist (Berlin, Köln, Hamburg); danach wird der Umsatz verglichen." },
  { column: "Umsatz", name: "revenue", title: "Umsatz", role: "measure", currency: "EUR", description: "Der Umsatz dieser Bestellung in Euro." },
];

test("ML-upbuild@de 路线：只交 { op, kind, name } 的类型、拆开的 value、缺 value 的指标——确认卡都能生成（不崩），能存的存上，存不了的退回写清路径", async () => {
  const sessionId = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const file = await upload(sessionId, "bestellungen.csv", CSV);
  let typeName = "";
  steps = [
    () => call("c_prop", "propose_type_from_data", { file, name: "bestellung", title: "Bestellung", columns: COLUMNS, kind: "event" }),
    (r) => {
      typeName = r.c_prop.type?.name ?? r.c_prop.changes.find((c: any) => c.kind === "type").name;
      return call("c_type", "save_ontology", { summary: "Bestellungen", changes: [{ group: "structure", op: "add", kind: "type", name: typeName, reason: "Bestellungen aus der hochgeladenen Datei" }] });
    },
    () =>
      call("c_metric", "save_ontology", {
        summary: "Umsatz je Filiale",
        changes: [
          { group: "口径", op: "add", kind: "measure", name: "umsatz_summe", "value.on": typeName, "value.agg": "sum", "value.property": "revenue", "value.title": "Umsatz", "value.description": "Summe des Umsatzes aller Bestellungen.", "value.time": "order_date" },
          { op: "add", kind: "metric", name: "umsatz_je_filiale", valueTitle: "Umsatz je Filiale", valueDescription: "Umsatz aller Bestellungen, nach Filiale aufgeteilt.", valueType: "simple", valueMeasure: "umsatz_summe", valueDimensions: ["store_name"], valueFormat: "currency", valueCurrency: "EUR", valueString1: null, valueString2: null },
        ],
      }),
    () => call("c_bare", "save_ontology", { summary: "Ø Bestellwert", changes: [{ group: "口径", op: "add", kind: "metric", name: "avg_order_value", reason: "Durchschnittlicher Bestellwert je Filiale" }] }),
    () => ({ text: "Fertig." }),
  ];
  const runId = (await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "Hier sind unsere Filialbestellungen. Bau mir daraus eine Ontologie, damit ich den Umsatz je Filiale sehe.", attachments: [file] })).body.runId;
  const run = await drive(runId);
  assert.equal(run.status, "completed", run.error);

  const all = Object.values(raw).join("\n");
  assert.doesNotMatch(all, /Cannot read properties|is not a function/);
  assert.equal(cards, 2, "类型、指标两批都出了确认卡");

  const d = (await getOntology(owner, "core")).data.draft as any;
  const ty = d.types.find((t: any) => t.name === typeName);
  assert.ok(ty, "类型存上了");
  assert.equal(ty.description, seen.c_prop.type?.description ?? seen.c_prop.changes.find((c: any) => c.kind === "type").value.description, "类型说明按提议补上");
  assert.equal(ty.properties.find((p: any) => p.name === "revenue").description, "Der Umsatz dieser Bestellung in Euro.");
  const m = d.metrics.find((x: any) => x.name === "umsatz_je_filiale");
  assert.ok(m, "拆开写的指标拼回 value 后存上了");
  assert.equal(m.description, "Umsatz aller Bestellungen, nach Filiale aufgeteilt.");
  assert.equal(d.measures.find((x: any) => x.name === "umsatz_summe").on, typeName);

  assert.match(raw.c_bare, /changes\[0\]\.value \(metric "avg_order_value"\): got nothing/);
  assert.ok(!d.metrics.some((x: any) => x.name === "avg_order_value"));
});
