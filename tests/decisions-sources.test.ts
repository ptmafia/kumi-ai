/**
 * 「等你处理」的会话来源（server/decisions/sources/）：确认、提问——只给运行发起人；推荐与理由的固定写法；拍板后运行接着跑、清单里没了。
 * 走真实运行（脚本模型），不调真模型。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { decisionText, type DecisionDesk, type DecisionItem } from "../shared/decisions.ts";

await setupTestDb("decisions-sources");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "d-model", contextWindow: 16000, maxRetries: 0 }, "k");
const tool = await created("tool", "要确认的工具", { description: "要确认的工具", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
const agent = await created("agent", "执行助手", { prompt: "你是执行助手", providerId: provider.id, model: "d-model", toolIds: [tool.id], memoryEnabled: false, status: "draft" });
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("d-model", (i) => script(i));

async function start(input: string) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
  return { sessionId: s.body.id as string, runId: r.body.runId as string, actionId: run.actions.at(-1).id as string };
}
const desk = async (as?: { cookie: string }): Promise<DecisionDesk> => {
  const r = await app.request("/decisions", "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
const zh = (x: unknown) => decisionText("zh", x as never);
const decide = (itemId: string, actionId: string, input?: string) => app.request("/decisions/decide", "POST", { itemId, actionId, ...(input !== undefined ? { input } : {}) });

test("确认：发起人看得到（原话做理由），成员看不到；允许后运行接着跑、清单里没了", async () => {
  script = (i) => (i.toolResults.length ? { text: "做完了" } : { calls: [{ id: "c1", name: (t: string[]) => t.find((n) => n.startsWith("tool_")), args: {} }] });
  const { runId, actionId } = await start("帮我看下现在几点");
  const d = await desk();
  const it = d.items.find((x) => x.id === `approval:${actionId}`) as DecisionItem;
  assert.ok(it, JSON.stringify(d.items.map((x) => x.id)));
  assert.equal(it.urgency, "blocking");
  assert.match(zh(it.blocker), /Kumi 做到一半，等你点头/);
  assert.match(zh(it.recommendation?.reason), /你在会话里说：「帮我看下现在几点」/);
  assert.deepEqual(
    it.actions.map((a) => [a.id, a.undo, !!a.primary]),
    [
      ["approve", "delay", true],
      ["revise", "none", false],
      ["reject", "none", false],
    ],
  );
  const member = await app.addMember("member");
  assert.ok(!(await desk(member)).items.some((x) => x.id === it.id), "别人发起的运行，成员看不到");
  assert.equal((await decide(it.id, "approve", undefined)).status, 200);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed");
  assert.ok(!(await desk()).items.some((x) => x.id === it.id));
});

test("确认：「不，改成…」要写一句；写了交回对话", async () => {
  script = (i) => (i.toolResults.length ? { text: "按你说的改" } : { calls: [{ id: "c2", name: (t: string[]) => t.find((n) => n.startsWith("tool_")), args: {} }] });
  const { runId, actionId } = await start("再看一次时间");
  const id = `approval:${actionId}`;
  assert.equal((await decide(id, "revise", "  ")).status, 400);
  const r = await decide(id, "revise", "改成看东京时间");
  assert.equal(r.status, 200, r.text);
  assert.match(zh(r.body.done), /已把你的意见交回对话：改成看东京时间/);
  await app.waitRun(runId);
});

const askForm = (form: unknown, title = "双 11 主推按哪一批商品算？") => (i: ScriptInput) => (i.toolResults.length ? { text: "收到" } : { calls: [{ id: "q1", name: "ask_user", args: { title, form } }] });

test("提问：一题单选带推荐与理由 → 推荐写对、选项是按钮；点了运行接着跑", async () => {
  script = askForm({
    type: "object",
    properties: {
      batch: {
        type: "string",
        title: "按哪一批",
        "x-kumi-reason": "10/20 记下的本月主推就是双 11 预热款",
        default: "monthly",
        oneOf: [
          { const: "monthly", title: "按本月主推的 6 款", "x-kumi-recommended": true },
          { const: "all", title: "按全部商品" },
        ],
      },
      note: { type: "string", title: "备注" },
    },
    required: ["batch"],
  });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "双 11 备货" });
  const run = await app.waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
  const qid = `question:${run.actions.find((a: any) => a.kind === "question").id}`;
  const it = (await desk()).items.find((x) => x.id === qid) as DecisionItem;
  assert.ok(it);
  assert.equal(zh(it.title), "双 11 主推按哪一批商品算？");
  assert.equal(zh(it.recommendation?.text), "按「按本月主推的 6 款」");
  assert.equal(zh(it.recommendation?.reason), "10/20 记下的本月主推就是双 11 预热款");
  assert.deepEqual(
    it.actions.map((a) => [a.id, zh(a.label), !!a.primary]),
    [
      ["option:0", "按本月主推的 6 款", true],
      ["option:1", "按全部商品", false],
    ],
  );
  const d = await decide(qid, "option:1");
  assert.equal(d.status, 200, d.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed");
  assert.match(JSON.stringify(model.bodies.at(-1).messages.filter((m: any) => m.role === "tool").at(-1)), /\\"batch\\":\\"all\\"/);
});

test("提问：没标推荐只列选项；多题必填文本只给「在会话里回答」", async () => {
  script = askForm({ type: "object", properties: { goal: { type: "string", title: "目标", oneOf: [{ const: "a", title: "拉新" }, { const: "b", title: "转化" }] } }, required: ["goal"] }, "这次更看重什么？");
  const s1 = await app.request("/sessions", "POST", { agentId: agent.id });
  const r1 = await app.request(`/sessions/${s1.body.id}/runs`, "POST", { input: "做活动" });
  await app.waitRun(r1.body.runId, (x) => x.status === "awaiting_approval");
  script = askForm({ type: "object", properties: { goal: { type: "string", title: "目标", oneOf: [{ const: "a", title: "拉新" }, { const: "b", title: "转化" }] }, budget: { type: "number", title: "预算" } }, required: ["goal", "budget"] }, "预算和目标？");
  const s2 = await app.request("/sessions", "POST", { agentId: agent.id });
  const r2 = await app.request(`/sessions/${s2.body.id}/runs`, "POST", { input: "做活动 2" });
  await app.waitRun(r2.body.runId, (x) => x.status === "awaiting_approval");
  const items = (await desk()).items.filter((x) => x.kind === "question");
  const a = items.find((x) => zh(x.title) === "这次更看重什么？")!;
  assert.equal(a.recommendation, undefined);
  assert.deepEqual(
    a.actions.map((x) => x.id),
    ["option:0", "option:1"],
  );
  const b = items.find((x) => zh(x.title) === "预算和目标？")!;
  assert.deepEqual(
    b.actions.map((x) => [x.id, x.open]),
    [["open", { name: "chat", sessionId: s2.body.id }]],
  );
});

// ---------------------------------------------------------------- 评审、成员开通、停了的自动化

const { insertRow } = await import("./helpers/db.ts");
const { sha } = await import("../server/store.ts");
const { addMember } = await import("./helpers/apps.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, ReviewReviewers } = await import("../server/db/entities.ts");
const login = async (userId: string, role: "viewer" | "member" | "editor") => {
  await addMember(app.workspace, userId, role);
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return { cookie: `kumi_session=tok_${userId}` };
};
const rv1 = await login("u_dc_rv1", "member");
await login("u_dc_rv2", "viewer");
const ownerId = (await repo(Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" })).userId;

test("评审：评审人看得到（不写推荐）；通过后评审还开着能撤回我的意见；撤回后又出现", async () => {
  const card = { type: "compare", title: "两版标题", data: { items: [{ id: "A", title: "版本 A", body: "首单立减 50" }, { id: "B", title: "版本 B", body: "满 300 减 80" }], select: "single" }, actions: [{ id: "rv", label: "请人评审", kind: "review" }] };
  script = (i) => (i.toolResults.length ? { text: "请选" } : { calls: [{ id: "call_cmp", name: "show_card", args: card }] });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "两版标题" });
  await app.waitRun(r.body.runId);
  const rv = await app.request("/reviews", "POST", { sessionId: s.body.id, stepId: "call_cmp", reviewers: [{ userId: "u_dc_rv1" }, { userId: "u_dc_rv2" }] });
  assert.equal(rv.status, 201, rv.text);
  const it = (await desk(rv1)).items.find((x) => x.kind === "review")!;
  assert.ok(it);
  assert.equal(it.recommendation, undefined);
  assert.ok(it.expiresAt);
  assert.deepEqual(
    it.actions.map((a) => [a.id, a.undo, !!a.open]),
    [
      ["open", "none", true],
      ["approve", "revert", false],
      ["reject", "revert", false],
    ],
  );
  assert.ok(!(await desk()).items.some((x) => x.kind === "review"), "发起人自己不是评审人");
  const d = await app.request("/decisions/decide", "POST", { itemId: it.id, actionId: "approve" }, rv1);
  assert.equal(d.status, 200, d.text);
  assert.equal(zh(d.body.revertLabel), "撤回我的意见");
  assert.ok((await repo(ReviewReviewers).findOneByOrFail({ reviewId: rv.body.id, userId: "u_dc_rv1" })).respondedAt);
  assert.ok(!(await desk(rv1)).items.some((x) => x.id === it.id));
  const back = await app.request(`/decisions/receipts/${d.body.id}/revert`, "POST", {}, rv1);
  assert.equal(back.status, 200, back.text);
  assert.equal((await repo(ReviewReviewers).findOneByOrFail({ reviewId: rv.body.id, userId: "u_dc_rv1" })).respondedAt, null);
  assert.ok((await desk(rv1)).items.some((x) => x.id === it.id));
});

test("成员请你开通：只给所有者，去开通是导航；不开 → 不再列出；撤回 → 回来", async () => {
  const { requestOwnerSetup } = await import("../server/assets/notifications.ts");
  await requestOwnerSetup({ workspaceId: app.workspace, userId: "u_dc_rv1", role: "member" }, { assetId: "int_tiktok", data: { name: "TikTok Ads", assetKind: "integration" } });
  const it = (await desk()).items.find((x) => x.kind === "setup_request")!;
  assert.match(zh(it.title), /想用「TikTok Ads」，要你先开通/);
  assert.deepEqual(it.actions[0].open, { name: "connections", integrationId: "int_tiktok" });
  assert.ok(!(await desk(rv1)).items.some((x) => x.kind === "setup_request"));
  const d = await decide(it.id, "dismiss");
  assert.equal(d.status, 200, d.text);
  assert.ok(!(await desk()).items.some((x) => x.id === it.id));
  assert.equal((await app.request(`/decisions/receipts/${d.body.id}/revert`, "POST", {})).status, 200);
  assert.ok((await desk()).items.some((x) => x.id === it.id));
});

test("停了的自动化：有空再看、推荐恢复（手动停的写明）；恢复 → active；撤回 → 再停；不要了 → 不再提", async () => {
  const A = await import("../server/automations/service.ts");
  const owner = { workspaceId: app.workspace, userId: ownerId, role: "owner" as const };
  const rec = await A.createAutomation(owner, { title: "周一投放复盘", instruction: "算上周花费", schedule: { freq: "weekly", days: [1], time: "10:00" } });
  await A.setAutomationStatus(owner, rec.id, "paused");
  const it = (await desk()).items.find((x) => x.id === `paused:automation:${rec.id}`)!;
  assert.ok(it);
  assert.equal(it.urgency, "later");
  assert.equal(zh(it.title), "「周一投放复盘」停了");
  assert.match(zh(it.recommendation?.reason), /手动停的，之后到点都没跑/);
  const d = await decide(it.id, "resume");
  assert.equal(d.status, 200, d.text);
  const { Automations } = await import("../server/db/entities.ts");
  assert.equal((await repo(Automations).findOneByOrFail({ id: rec.id })).status, "active");
  assert.equal((await app.request(`/decisions/receipts/${d.body.id}/revert`, "POST", {})).status, 200);
  assert.equal((await repo(Automations).findOneByOrFail({ id: rec.id })).status, "paused");
  assert.equal((await decide(it.id, "defer")).status, 200);
  assert.ok(!(await desk()).items.some((x) => x.id === it.id), "不要了：不再提");
});
