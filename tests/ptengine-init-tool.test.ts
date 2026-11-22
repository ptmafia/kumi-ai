/**
 * Agent 工具 ptengine_init（整改 A17）：对话里读导入 Ptengine 档案后的初始化清单、重试没完成的步骤。
 * - 按需挂载：运行者看得到还有初始化记录的档案才有；没导入过时 Kumi 的工具里没有它；
 * - 读清单免确认；重试与界面的「重试」同一个函数（编辑者 + 档案 edit），不出确认卡；查看者只能看；
 * - 结果里每一项写状态与能做什么（能重试的步骤列在 retry，撤回 / 重新连接写去界面）。
 * 假 Ptengine 后端（登录 / 档案列表 / data-query）+ 脚本化的假模型；没配自定义域名（自动归属这一步关着）。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.PTENGINE_LOGIN_PER_10MIN = "1000";
process.env.PTENGINE_INIT_TOOL_WAIT_MS = "0";
import test, { after } from "node:test";
import assert from "node:assert/strict";

const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp, startScriptedModel } = await import("./helpers/scripted-model.ts");
type ScriptInput = import("./helpers/scripted-model.ts").ScriptInput;
const backend = await startFakeBackend({ today: "2026-11-10" });
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("ptengine-init-tool");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const model = await startScriptedModel();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await backend.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, ScheduledJobs } = await import("../server/db/entities.ts");
const { registerInitJob } = await import("../server/integrations/ptengine/init.ts");
const { runPtengineInit } = await import("../server/integrations/ptengine/init-tool.ts");
const { _setSchedulerClock, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
await registerInitJob();

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ownerCtx = { workspaceId: ws, userId: owner, role: "owner" as const };

const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "pt-init-tool", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("pt-init-tool", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

async function drain(): Promise<void> {
  for (let i = 0; i < 50 && (await _tickSchedulerOnce(T)) > 0; i++);
}
let seq = 500;
function addProfile(name: string, domains: string[]): string {
  const sid = `site${++seq}`;
  backend.profiles.push({ sid, name, area: "EN", domain: domains.join(","), primaryDomain: domains[0] ?? "", timeZone: "Europe/London" });
  backend.accounts[0].profiles.push(sid);
  return sid;
}
async function importSids(sids: string[]) {
  const r = await app.request("/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(r.status, 200, r.text);
  const imp = await app.request("/ptengine/import", "POST", { ticket: r.body.ticket, sids });
  assert.equal(imp.status, 200, imp.text);
  return imp.body as { imported: { assetId: string; sid: string; name: string }[] };
}
/** Kumi 会话里发一句话；每一轮调一个工具（calls 依次，例如先 load_integration 再 ptengine_init；不给只记下工具列表），最后收下结果写一句话 */
async function chat(input: string, ...calls: { name: string; args: unknown }[]) {
  const seen: { tools?: string[]; result?: string } = {};
  script = (i) => {
    const step = i.toolResults.length;
    if (!step) seen.tools = i.tools;
    else seen.result = i.toolResults.at(-1)!.content;
    const c = calls[step];
    return c ? { calls: [{ id: `c_${Math.random().toString(36).slice(2, 8)}`, name: c.name, args: c.args }] } : { text: step ? "好了" : "好" };
  };
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId);
  return { run, ...seen };
}
const LOAD = { name: "load_integration", args: { name: "Ptengine 档案" } };
const parse = (s: string) => JSON.parse(s.slice(s.indexOf("{")));

test("mounted only with init records：没导入过时没有这个工具；导入后（有初始化记录）才有，在 load_integration 的「Ptengine 档案」里按需加载", async () => {
  const before = await chat("你好");
  assert.equal(before.run.status, "completed", before.run.error);
  assert.ok(before.tools && !before.tools.includes("ptengine_init"), before.tools?.join(","));
  const sid = addProfile("英国旗舰店", ["www.brand-uk.com"]);
  await importSids([sid]);
  assert.equal(await repo(ScheduledJobs).countBy({ workspaceId: ws, kind: "ptengine_init" }), 1);
  const afterImport = await chat("你好");
  assert.ok(!afterImport.tools?.includes("ptengine_init"), "首轮不激活");
  assert.ok(afterImport.tools?.includes("load_integration"), afterImport.tools?.join(","));
  // 加载「Ptengine 档案」后这次运行里就能调
  const loaded = await chat("接着完成英国旗舰店的初始化", LOAD);
  const r = parse(loaded.result!);
  assert.equal(r.ok, true, loaded.result);
  assert.deepEqual(r.loaded.map((x: any) => x.name).sort(), ["ptengine_init", "ptengine_query"]);
});

test("checklist and retry：清单写每一项的状态与能做什么；没开通新版分析 → 可重试 v5；对话里重试不出确认卡，结果与界面同一个函数", async () => {
  const sid = addProfile("日本旗舰店", ["www.brand-jp.com"]);
  backend.v5Off.add(sid);
  const id = (await importSids([sid])).imported[0].assetId;
  await drain();
  const r = (await runPtengineInit({ ctx: ownerCtx }, { profile: "日本旗舰店" })) as any;
  assert.equal(r.profiles.length, 1);
  const p = r.profiles[0];
  assert.equal(p.profileId, id);
  assert.equal(p.canRetry, true);
  const v5 = p.items.find((x: any) => x.item === "新版分析");
  assert.equal(v5.state, "还没开通");
  assert.match(v5.note, /到 Ptengine 开通/);
  assert.ok(p.retry.includes("v5"));
  // 档案名 / sid / 资产 id 都认
  assert.equal(((await runPtengineInit({ ctx: ownerCtx }, { profile: sid })) as any).profiles[0].profileId, id);
  // 多个档案、重试不写明哪个 → 要写明
  await assert.rejects(runPtengineInit({ ctx: ownerCtx }, { retry: ["v5"] }), /写明哪个/);
  // 用户在 Ptengine 开通后，对话里「接着完成」：调 ptengine_init { retry: ["v5"] }，不出确认卡
  backend.v5Off.delete(sid);
  const c = await chat("接着完成日本旗舰店的初始化", LOAD, { name: "ptengine_init", args: { profile: id, retry: ["v5", "ontology"] } });
  assert.equal(c.run.status, "completed", c.run.error);
  assert.equal(c.run.actions.filter((a: any) => a.status === "awaiting_approval").length, 0);
  const out = parse(c.result!);
  assert.deepEqual(out.retried, ["v5"]);
  assert.deepEqual(out.skipped, ["ontology"], "已完成的步骤不重跑");
  assert.equal(out.profiles[0].busy, true, "等待时间设成 0：带着进行中返回");
  await drain();
  const again = (await runPtengineInit({ ctx: ownerCtx }, { profile: id })) as any;
  assert.equal(again.profiles[0].items.find((x: any) => x.item === "新版分析").state, "已开通");
  assert.ok(!again.profiles[0].retry.includes("v5"));
});

test("viewer can read but not retry：查看者看得到清单、没有可重试的步骤；硬要重试被拒（与界面同一道权限）", async () => {
  const viewer = await app.addMember("viewer");
  const me = await app.request("/bootstrap", "GET", undefined, viewer);
  const vctx = { workspaceId: ws, userId: me.body.user.id as string, role: "viewer" as const };
  const r = (await runPtengineInit({ ctx: vctx }, { profile: "英国旗舰店" })) as any;
  assert.equal(r.profiles[0].canRetry, false);
  assert.deepEqual(r.profiles[0].retry, []);
  assert.match(r.profiles[0].note, /没有编辑权限/);
  await assert.rejects(runPtengineInit({ ctx: vctx }, { profile: "英国旗舰店", retry: ["v5"] }), (e: any) => e.status === 403);
});

test("retry follows user locale（评审 I1）：日语界面的用户在对话里重试本体数据包，补回的数据包是日语", async () => {
  const { Users } = await import("../server/db/entities.ts");
  const { getOntology, saveDraft } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { updateDraft } = await import("../server/ontology/auto-apply.ts");
  const w = await app.request("/workspaces", "POST", { name: "日本語の空間" });
  const wsId = (w.body.id ?? w.body.workspace?.id) as string;
  assert.ok(wsId, w.text);
  const as = { headers: { "x-workspace-id": wsId } };
  const ctx2 = { workspaceId: wsId, userId: owner, role: "owner" as const };
  // 人搭过的公共本体：导入时数据包进草稿（review），之后被人从草稿里删掉 → 本体这一步「没完成」
  await app.request("/ontology/answer-first", "GET", undefined, as);
  const store = {
    name: "store", title: "店舗", description: "店舗。", kind: "entity", origin: "native", storage: "stored", primaryKey: ["store_id"], titleProperty: "name",
    properties: [
      { name: "store_id", title: "店舗 ID", description: "店舗 ID。", type: "identifier", required: true },
      { name: "name", title: "名前", description: "店舗名。", type: "text", required: true },
    ],
  };
  await saveDraft(ctx2, "core", { changes: [{ op: "add", kind: "type", name: "store", value: store }] as never });
  await publish(ctx2, "core");
  const sid = addProfile("JP 本店", ["www.brand-jp2.com"]);
  const r = await app.request("/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" }, as);
  const imp = await app.request("/ptengine/import", "POST", { ticket: r.body.ticket, sids: [sid] }, as);
  assert.equal(imp.status, 200, imp.text);
  const id = imp.body.imported[0].assetId as string;
  await drain();
  const coreId = (await getOntology(ctx2, "core")).id;
  await updateDraft(ctx2, coreId, (_cur, data) => data.published as never);
  await repo(Users).update({ id: owner }, { locale: "ja" });
  try {
    const before = (await runPtengineInit({ ctx: ctx2 }, { profile: id })) as any;
    assert.ok(before.profiles[0].retry.includes("ontology"), JSON.stringify(before.profiles[0]));
    const out = (await runPtengineInit({ ctx: ctx2 }, { profile: id, retry: ["ontology"] })) as any;
    assert.deepEqual(out.retried, ["ontology"]);
    const job = (await repo(ScheduledJobs).findOneBy({ workspaceId: wsId, kind: "ptengine_init", key: id }))!;
    assert.equal(JSON.parse(job.payload).ui, "ja");
    await drain();
    const draft = (await getOntology(ctx2, "core")).data as any;
    const t = draft.draft.types.find((x: any) => x.name === "site_visit_daily");
    assert.ok(t, "数据包补回草稿");
    assert.equal(t.title, "サイトの日別訪問");
  } finally {
    await repo(Users).update({ id: owner }, { locale: null as never });
  }
});
