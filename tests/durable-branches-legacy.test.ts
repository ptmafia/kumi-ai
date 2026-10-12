// 收尾批 E1：迁来的老会话的分支（durable/migrate-sessions.ts 把兄弟分支迁成 fork、标签记进 kumi.legacy）。
// 手写一份带兄弟分支与标签的旧格式 JSONL（与旧运行时写的同一格式：entry + pi.branch.tip / pi.entry.label），迁移后：
// 分支切换（n/m）与标签照旧显示、页头轮数口径与旧版一致；切到旧分支接着聊，模型只看到旧分支；切回来新分支还在；
// 迁来的标签能改、能清。TEST_DB 选 sqlite / pg。
process.env.KUMI_RUNTIME = "durable";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("durable-branches-legacy");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const M = await import("../server/engine/durable/migrate-sessions.ts");
const { dataDir, now } = await import("../server/store");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "br-model", contextWindow: 64000, maxRetries: 0 }, "k");
const agent = await created("agent", "分支迁移", { prompt: "p", providerId: provider.id, model: "br-model", memoryEnabled: false, status: "draft" });
const seen: ScriptInput[] = [];
model.setScript("br-model", (i) => {
  seen.push(i);
  return { text: "接着聊：" + i.lastUser.slice(0, 12) };
});
const textOf = (m: any) => (typeof m.content === "string" ? m.content : (m.content ?? []).map((b: any) => b.text ?? "").join(""));

/** 旧格式 JSONL：第一问 → 回答；第二问编辑重发过（旧的那条是被切走的兄弟分支）；第一问打了标签 */
function writeBranchedJsonl(workspaceId: string, sessionId: string) {
  const dir = join(dataDir, "sessions", workspaceId);
  mkdirSync(dir, { recursive: true });
  const t = now() - 30_000;
  let seq = 0;
  const lines: unknown[] = [{ v: 4, kind: "header", id: sessionId, storageVersion: 1, createdAt: t, cwd: workspaceId }];
  const user = (text: string, at: number) => ({ role: "user", content: [{ type: "text", text }], timestamp: at });
  const assistant = (text: string, at: number) => ({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "p",
    model: "m",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: at,
  });
  const entry = (id: string, parentId: string | null, message: any) =>
    lines.push([
      { kind: "entry", id, parentId, type: "message", message, seq: ++seq, timestamp: message.timestamp },
      { kind: "value", op: "set", seq: ++seq, namespace: "pi.branch.tip", key: "main", value: id },
    ]);
  entry("e_u1", null, user("第一问", t + 1));
  entry("e_a1", "e_u1", assistant("回答一", t + 2));
  entry("e_u2_old", "e_a1", user("第二问（旧）", t + 3));
  entry("e_a2_old", "e_u2_old", assistant("回答二（旧）", t + 4));
  entry("e_u2_new", "e_a1", user("第二问（新）", t + 5));
  entry("e_a2_new", "e_u2_new", assistant("回答二（新）", t + 6));
  lines.push([{ kind: "value", op: "set", seq: ++seq, namespace: "pi.entry.label", key: "e_u1", value: "起点" }]);
  writeFileSync(join(dir, `${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

let sessionId = "";
const detail = async () => {
  const d = await app.request(`/sessions/${sessionId}`);
  assert.equal(d.status, 200, d.text);
  return d.body;
};
const users = (d: any) => d.messages.filter((m: any) => m.role === "user");

test("迁移后：兄弟分支（2/2）与标签照旧显示，页头轮数口径（当前分支之外 1 条提问）与旧版一致", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  sessionId = s.body.id;
  writeBranchedJsonl(app.workspace, sessionId);
  await updateRows("sessions", { id: sessionId }, { storagePath: `${app.workspace}/${sessionId}.jsonl` });
  const report = await M.migrateLegacySessions();
  assert.equal(report.failed, 0, JSON.stringify(report.failures));

  const d = await detail();
  assert.deepEqual(d.messages.map((m: any) => m.content), ["第一问", "回答一", "第二问（新）", "回答二（新）"]);
  const [u1, u2] = users(d);
  assert.equal(u1.label, "起点");
  assert.deepEqual({ index: u1.siblings.index, total: u1.siblings.total }, { index: 0, total: 1 });
  assert.deepEqual({ index: u2.siblings.index, total: u2.siblings.total }, { index: 1, total: 2 }, "旧的第二问在前（按时间），新的是 2/2");
  assert.equal(d.otherBranchUserMessages, 1);
  const tree = await app.request(`/sessions/${sessionId}/tree`);
  assert.ok(tree.body.nodes.some((n: any) => n.lane === "alt" && n.preview === "第二问（旧）"));
});

test("切到迁来的旧分支接着聊：模型只看到旧分支；切回来新分支还在；轮数口径跟着变", async () => {
  let d = await detail();
  const nav = await app.request(`/sessions/${sessionId}/navigate`, "POST", { targetId: users(d)[1].siblings.targets[0] });
  assert.equal(nav.status, 200, nav.text);
  d = await detail();
  assert.deepEqual(d.messages.map((m: any) => m.content), ["第一问", "回答一", "第二问（旧）", "回答二（旧）"]);
  assert.deepEqual({ index: users(d)[1].siblings.index, total: users(d)[1].siblings.total }, { index: 0, total: 2 });

  const from = seen.length;
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "旧分支接着问" });
  assert.equal(r.status, 201, r.text);
  assert.equal((await app.waitRun(r.body.runId)).status, "completed");
  const req = seen.slice(from).find((i) => i.lastUser.includes("旧分支接着问") && !i.system.includes("起标题"))!;
  const ctxText = req.messages.map(textOf).join("\n");
  assert.match(ctxText, /第一问[\s\S]*第二问（旧）[\s\S]*回答二（旧）/);
  assert.doesNotMatch(ctxText, /第二问（新）/, "只延续切到的旧分支");

  d = await detail();
  assert.deepEqual(users(d).map((m: any) => m.content), ["第一问", "第二问（旧）", "旧分支接着问"]);
  assert.equal(d.otherBranchUserMessages, 1);
  const back = await app.request(`/sessions/${sessionId}/navigate`, "POST", { targetId: users(d)[1].siblings.targets[1] });
  assert.equal(back.status, 200, back.text);
  d = await detail();
  assert.deepEqual(d.messages.map((m: any) => m.content), ["第一问", "回答一", "第二问（新）", "回答二（新）"]);
  assert.equal(d.otherBranchUserMessages, 2, "旧分支上现在有两条提问");
});

test("在迁来的会话上编辑重发：新分支与迁来的两条并列（3 个兄弟）；迁来的标签能改、能清", async () => {
  let d = await detail();
  const u2 = users(d)[1];
  const rs = await app.request(`/sessions/${sessionId}/resend`, "POST", { entryId: u2.id, input: "第二问（再改）" });
  assert.equal(rs.status, 201, rs.text);
  assert.equal((await app.waitRun(rs.body.runId)).status, "completed");
  d = await detail();
  assert.deepEqual(users(d).map((m: any) => m.content), ["第一问", "第二问（再改）"]);
  assert.deepEqual({ index: users(d)[1].siblings.index, total: users(d)[1].siblings.total }, { index: 2, total: 3 });

  const u1 = users(d)[0];
  assert.equal((await app.request(`/sessions/${sessionId}/entries/${u1.id}`, "PATCH", { label: "改过的起点" })).status, 200);
  assert.equal(users(await detail())[0].label, "改过的起点");
  assert.equal((await app.request(`/sessions/${sessionId}/entries/${u1.id}`, "PATCH", { label: null })).status, 200);
  assert.equal(users(await detail())[0].label, undefined, "清除后迁来的标签也不再显示");
});
