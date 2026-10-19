// WP11 端到端（脚本化模型，sqlite / pg 都跑）：搭建模式里上传一份韩文表格，propose_type_from_data 带列声明——
// 声明和值对不上就退回（原因码 + 英文修正说明）；对得上就按声明长出类型（编号当主键、发生时间、币种、周期、是 / 否），
// 声明的是 / 否写法带进 importArgs.columnRules，周期记进构建记录；保存时改名丢了周期被退回。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("lang-wp11-propose");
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
await patchOntology(owner, "core", { settings: { timezone: "Asia/Seoul", currency: "KRW" } as never });

const created = await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "wp11-model", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(created.status, 201, created.text);
const provider = created.body;
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });

type Step = (r: Record<string, any>, i: ScriptInput) => any;
let steps: Step[] = [];
const seen: Record<string, any> = {};
const jsonOf = (content: string) => {
  try {
    return JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
  } catch {
    return { raw: content };
  }
};
model.setScript("wp11-model", (i) => {
  for (const x of i.toolResults) seen[x.id] = jsonOf(x.content);
  const step = steps[i.toolResults.length] ?? (() => ({ text: "好的。" }));
  return step(seen, i);
});
const call = (id: string, name: string, args: unknown) => ({ calls: [{ id, name, args }] });

async function upload(sessionId: string, name: string, body: string): Promise<string> {
  const up = await fetch(app.base + `/api/sessions/${sessionId}/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": "text/csv", origin: app.base }, body });
  assert.equal(up.status, 201, await up.clone().text());
  return (await up.json()).id;
}
async function drive(runId: string) {
  for (let k = 0; k < 20; k++) {
    const run = await app.waitRun(runId, (x: any) => x.status === "awaiting_approval" || x.status !== "running");
    if (run.status !== "awaiting_approval") return run;
    for (const a of run.actions ?? []) if (a.status === "awaiting_approval") assert.equal((await app.request(`/actions/${a.id}/decision`, "POST", { approved: true })).status, 200);
  }
  throw new Error("运行没结束");
}

const CSV = "주문번호,게시일,매장,광고비,이번 주 신규 팔로워,활성\n10001,2026-09-03,강남점,152000,12,예\n10002,2026-09-05,홍대점,98000,30,아니오\n10003,2026-09-05,강남점,231000,7,예\n10004,2026-09-08,부산점,64000,19,예\n";
const GOOD = [
  { column: "주문번호", role: "identifier", name: "order_no" },
  { column: "게시일", role: "event_time", name: "posted_on" },
  { column: "매장", role: "dimension", name: "store" },
  { column: "광고비", role: "measure", currency: "KRW", name: "ad_spend" },
  { column: "이번 주 신규 팔로워", periodGrain: "week", name: "new_followers" },
  { column: "활성", boolMap: { true: ["예"], false: ["아니오"] }, name: "active" },
];

test("propose_type_from_data 的列声明：对不上的退回（原因码），对得上的按声明长出类型；保存时改名丢了周期被退回", async () => {
  const sessionId = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const file = await upload(sessionId, "주문.csv", CSV);
  steps = [
    // 매장有重复、却声明成编号；광고비的币种写错
    () => call("c_bad", "propose_type_from_data", { file, name: "order_post", title: "주문 게시", columns: [{ column: "매장", role: "identifier" }, { column: "광고비", currency: "WON" }] }),
    () => call("c_good", "propose_type_from_data", { file, name: "order_post", title: "주문 게시", columns: GOOD, kind: "event" }),
    (r) => {
      const changes = JSON.parse(JSON.stringify(r.c_good.changes));
      const ty = changes.find((c: any) => c.kind === "type");
      const p = ty.value.properties.find((x: any) => x.name === "new_followers");
      p.title = "신규 팔로워";
      p.description = "새로 생긴 팔로워 수";
      return call("c_save", "save_ontology", { summary: "주문 게시", changes });
    },
    () => ({ text: "完成。" }),
  ];
  const runId = (await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "이 파일로 본체를 만들어 줘", attachments: [file] })).body.runId;
  const run = await drive(runId);
  assert.equal(run.status, "completed", run.error);

  // 1) 退回：原因码 + 英文修正说明，不按列名猜
  const bad = String(seen.c_bad.raw ?? JSON.stringify(seen.c_bad));
  assert.match(bad, /columns\[0\]\.role \(mismatch\)/);
  assert.match(bad, /repeated value/);
  assert.match(bad, /columns\[1\]\.currency \(enum\)/);

  // 2) 按声明长出来
  const g = seen.c_good;
  assert.equal(g.type.kind, "event");
  assert.equal(g.type.timeProperty, "posted_on");
  assert.deepEqual(g.type.primaryKey, ["order_no"], "编号单独区分每一条，不再带日期");
  const byCol = Object.fromEntries(g.properties.map((p: any) => [p.column, p]));
  assert.equal(byCol["주문번호"].type, "identifier");
  assert.equal(byCol["광고비"].type, "currency");
  assert.equal(byCol["활성"].type, "boolean");
  assert.equal(byCol["매장"].property, "store");
  assert.deepEqual(g.period, { columns: ["이번 주 신규 팔로워"], grain: "week", dated: "게시일" });
  assert.ok(g.columnRoles.some((c: any) => c.column === "주문번호" && c.role === "identifier" && c.by === "declared"));
  assert.deepEqual(g.importArgs.columnRules, { 활성: { boolMap: { true: ["예"], false: ["아니오"] } } });
  assert.equal(g.unnamed, undefined, "都给了名字");
  const ad = g.changes.find((c: any) => c.kind === "type").value.properties.find((p: any) => p.name === "ad_spend");
  assert.equal(ad.currency, "KRW");

  // 3) 构建记录：周期、导入规则；保存时改名丢了周期被退回
  const draft = (await getOntology(owner, "core")).data.draft as any;
  assert.deepEqual(draft.build.scratch.periods.order_post, { new_followers: "week" });
  assert.deepEqual(draft.build.scratch.imports.find((x: any) => x.type === "order_post").columnRules, { 활성: { boolMap: { true: ["예"], false: ["아니오"] } } });
  const save = String(seen.c_save.raw ?? JSON.stringify(seen.c_save));
  assert.match(save, /周期没了/);
  assert.match(save, /「이번 주 신규 팔로워」改成了「신규 팔로워」/);
});
