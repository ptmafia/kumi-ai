/**
 * pi-durable 恢复批 V5：老会话迁入 durable 存储（server/engine/durable/migrate-sessions.ts）。
 * 先在旧运行时（不设 KUMI_RUNTIME）经 HTTP 造几种典型老会话，记下会话详情 / 运行详情；再切到 durable 轨道迁移，逐项比对，
 * 然后每个会话继续发一条消息：模型看得到之前的历史（压缩过的会话看到摘要 + 保留的尾巴），运行正常结束。
 *   纯文本（JSONL / db:// 两种旧存储）、带工具与审批、带卡片、带图片附件、有兄弟分支（编辑重发）、带子 Agent、服务端追加的可见消息、
 *   只在 messages 表的会话、带压缩与标签的 JSONL。另测：幂等、资产库「存下的消息」的 entryId 换新、删除会话连旧数据一起删、
 *   迁移失败时 durable 不从空白存储开始。
 * TEST_DB 选 sqlite / pg。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
delete process.env.KUMI_RUNTIME;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns, insertRow, updateRows, countRows, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("durable-migrate-sessions");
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

const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "mig-model", contextWindow: 64000, maxRetries: 0, supportsImages: true }, "k");
const timeTool = await created("tool", "当前时间", { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
const metrics = await created("tool", "示例营销指标", { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const child = await created("agent", "结论子 Agent", { prompt: "你负责给结论。", providerId: provider.id, model: "mig-model", maxTurns: 3, memoryEnabled: false, status: "draft" });
const agent = await created("agent", "迁移测试", { prompt: "p", providerId: provider.id, model: "mig-model", toolIds: [timeTool.id, metrics.id], subAgentIds: [child.id], memoryEnabled: false, status: "draft" });

const seen: ScriptInput[] = [];
model.setScript("mig-model", (i) => {
  seen.push(i);
  const u = i.lastUser;
  if (u.includes("请给出结论")) return { text: "结论：可以上线" };
  if (u.includes("[continue]")) return { text: "接着聊：" + u.slice(0, 12) };
  if (u.includes("[tool]")) return i.toolResults.length ? { text: "现在是下午" } : { calls: [{ id: "c_time", name: "tool_" + timeTool.id.slice(-12), args: {} }] };
  if (u.includes("[sub]")) return i.toolResults.length ? { text: "子 Agent 说完了" } : { calls: [{ id: "c_sub", name: "call_agent", args: { name: child.name, input: "请给出结论" } }] };
  if (u.includes("[card]")) {
    if (!i.toolResults.length) return { calls: [{ id: "c_m1", name: "tool_" + metrics.id.slice(-12), args: { period: "7d" } }] };
    if (i.toolResults.length === 1)
      return {
        calls: [
          {
            id: "c_card",
            name: "show_card",
            args: { type: "kpi", title: "近 7 天", data: { items: [{ label: "访问", value: { $ref: "c_m1#/current/sessions" } }] }, actions: [{ id: "deep", label: "按设备拆开看", kind: "reply" }] },
          },
        ],
      };
    return { text: "卡片放好了" };
  }
  return { text: "回答：" + u.slice(0, 16) };
});

async function newSession(): Promise<string> {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  return s.body.id;
}
async function ask(sessionId: string, input: string, extra: Record<string, unknown> = {}) {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input, ...extra });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  return done;
}
async function askWithApproval(sessionId: string, input: string) {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const w = await app.waitRun(r.body.runId, (x) => x.status === "awaiting_approval" || !["running"].includes(x.status));
  assert.equal(w.status, "awaiting_approval", JSON.stringify(w));
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true })).status, 200);
  return app.waitRun(r.body.runId);
}

type Snapshot = { detail: any; runs: Record<string, any> };
async function snapshot(sessionId: string): Promise<Snapshot> {
  const d = await app.request(`/sessions/${sessionId}`);
  assert.equal(d.status, 200, d.text);
  const runs: Record<string, any> = {};
  for (const r of d.body.runs) {
    const x = await app.request(`/runs/${r.id}`);
    assert.equal(x.status, 200, x.text);
    runs[r.id] = x.body;
  }
  return { detail: d.body, runs };
}
/**
 * 与存储格式无关的部分：消息去掉条目号与分支标注；子 Agent 消息同样。
 * durable 读法把消息里已有的 durationMs（pi-ai 1.1 的模型 / 工具耗时，旧运行时也写进了消息）提到顶层，旧读法只在 data 里：
 * 只有与 data.durationMs 相同时才去掉，其余照比。
 */
const norm = (ms: any[]) =>
  ms.map(({ id: _id, siblings: _s, label: _l, ...m }) => {
    if (m.durationMs !== undefined && m.durationMs === m.data?.durationMs) delete m.durationMs;
    return m;
  });
function assertSame(before: Snapshot, afterSnap: Snapshot, what: string) {
  assert.deepEqual(norm(afterSnap.detail.messages), norm(before.detail.messages), `${what}：消息`);
  assert.deepEqual(afterSnap.detail.runs, before.detail.runs, `${what}：运行`);
  assert.deepEqual(
    afterSnap.detail.subRuns.map((s: any) => ({ ...s, messages: norm(s.messages) })),
    before.detail.subRuns.map((s: any) => ({ ...s, messages: norm(s.messages) })),
    `${what}：子 Agent`,
  );
  assert.deepEqual(afterSnap.detail.reviews, before.detail.reviews, `${what}：评审`);
  assert.deepEqual(afterSnap.detail.session, before.detail.session, `${what}：会话`);
  assert.deepEqual(afterSnap.runs, before.runs, `${what}：运行详情`);
}

const textOfMsg = (m: any) => (typeof m.content === "string" ? m.content : (m.content ?? []).map((b: any) => b.text ?? "").join(""));
/** 继续发一条：运行正常结束，返回模型这次请求看到的全部消息文字 */
async function continueDurable(sessionId: string, tag: string): Promise<string> {
  const from = seen.length;
  const done = await ask(sessionId, `[continue] ${tag}`);
  assert.equal(done.status, "completed", done.error);
  const req = seen.slice(from).find((i) => i.lastUser.includes("[continue]") && !i.system.includes("起标题"));
  assert.ok(req, "模型收到了这次请求");
  return req!.messages.map(textOfMsg).join("\n");
}

// ---------- 造老会话（旧运行时） ----------

const sessions: Record<string, string> = {};
const before: Record<string, Snapshot> = {};

test("旧运行时造几种典型老会话", async () => {
  // 纯文本（JSONL）
  sessions.plain = await newSession();
  assert.equal((await ask(sessions.plain, "第一个问题")).status, "completed");
  assert.equal((await ask(sessions.plain, "第二个问题")).status, "completed");
  // 纯文本（db:// 旧提交日志）
  process.env.SESSION_STORE = "db";
  try {
    sessions.db = await newSession();
    assert.equal((await ask(sessions.db, "数据库里的问题")).status, "completed");
    assert.equal((await askWithApproval(sessions.db, "[tool] 数据库会话几点了")).status, "completed");
  } finally {
    delete process.env.SESSION_STORE;
  }
  // 带工具与审批
  sessions.tool = await newSession();
  assert.equal((await askWithApproval(sessions.tool, "[tool] 几点了")).status, "completed");
  // 带卡片
  sessions.card = await newSession();
  assert.equal((await ask(sessions.card, "[card] 上周投放怎么样")).status, "completed");
  // 带图片附件
  sessions.image = await newSession();
  assert.equal((await ask(sessions.image, "看看这张图", { images: [{ data: PNG_1PX, mimeType: "image/png" }] })).status, "completed");
  // 有兄弟分支：第二问编辑重发
  sessions.branch = await newSession();
  await ask(sessions.branch, "分支第一问");
  await ask(sessions.branch, "分支第二问（旧）");
  const u = (await app.request(`/sessions/${sessions.branch}`)).body.messages.filter((m: any) => m.role === "user").at(-1);
  const rs = await app.request(`/sessions/${sessions.branch}/resend`, "POST", { entryId: u.id, input: "分支第二问（新）" });
  assert.equal(rs.status, 201, rs.text);
  await app.waitRun(rs.body.runId);
  // 带子 Agent
  sessions.sub = await newSession();
  assert.equal((await ask(sessions.sub, "[sub] 让子 Agent 下结论")).status, "completed");
  // 服务端追加的可见消息（评审结论这类 custom 消息）
  sessions.note = await newSession();
  await ask(sessions.note, "要评审的问题");
  const row = await findRow<any>("sessions", { id: sessions.note });
  const { appendToIdleSession } = await import("../server/engine/branches.ts");
  const ctx = { workspaceId: app.workspace, userId: row.createdBy, role: "owner" } as any;
  await appendToIdleSession(ctx, sessions.note, agent.id, { role: "custom", customType: "kumi.review_result", content: "评审通过", display: true, details: { verdict: "pass" }, timestamp: now() } as any);
  // 只在 messages 表的会话（最早的正文格式）
  sessions.table = await newSession();
  const runId = "run_legacy_table";
  const t0 = now() - 60_000;
  await insertRow("runs", { id: runId, workspaceId: app.workspace, sessionId: sessions.table, agentId: agent.id, status: "completed", mode: "chat", createdAt: t0, finishedAt: t0 + 10, inputTokens: 0, outputTokens: 0, turns: 1, toolCalls: 0, snapshot: JSON.stringify({ id: agent.id, name: agent.name }) });
  const tm = (role: string, content: string, at: number, extra: Record<string, unknown> = {}) => ({ role, content: [{ type: "text", text: content }], timestamp: at + 1, ...extra });
  const rows = [
    { id: "m_old_1", role: "user", content: "老问题：转化率", data: tm("user", "老问题：转化率", t0) },
    { id: "m_old_2", role: "assistant", content: "老回答：下降了", data: tm("assistant", "老回答：下降了", t0 + 5, { api: "openai-completions", provider: "p", model: "m", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" }) },
  ];
  for (const [n, r] of rows.entries())
    await insertRow("messages", { id: r.id, workspaceId: app.workspace, sessionId: sessions.table, runId, role: r.role, content: r.content, data: JSON.stringify(r.data), createdAt: t0 + n * 5 });
  // 带压缩与标签的 JSONL（手写旧格式提交日志：摘要保留最后一问一答）
  sessions.compact = await newSession();
  writeCompactedJsonl(app.workspace, sessions.compact);
  await updateRows("sessions", { id: sessions.compact }, { storagePath: `${app.workspace}/${sessions.compact}.jsonl` });
  const { openSessionStore } = await import("../server/engine/sessions.ts");
  const old = await openSessionStore({ workspaceId: app.workspace } as any, sessions.compact);
  await old.setLabel("e_u2", "重点", (await import("@earendil-works/pi-agent-core")).BACKGROUND_CONTEXT);

  for (const [k, id] of Object.entries(sessions)) before[k] = await snapshot(id);
  // 分支会话旧读法有兄弟信息
  assert.ok(before.branch.detail.messages.some((m: any) => m.siblings?.total === 2), "旧读法有兄弟分支");
  assert.equal(before.sub.detail.subRuns.length, 1);
  assert.ok(before.sub.detail.subRuns[0].messages.length >= 2);
  assert.ok(before.card.detail.messages.some((m: any) => m.data?.details?.kind === "card"), "有卡片");
  assert.ok(before.image.detail.messages.some((m: any) => Array.isArray(m.data?.content) && m.data.content.some((b: any) => b.type === "image")), "有图片");
  assert.equal(before.table.detail.messages.length, 2);
  assert.equal(before.compact.detail.messages.length, 10);
  assert.deepEqual(before.compact.detail.messages.slice(6, 9).map((m: any) => m.role), ["assistant", "user", "toolResult"], "旧读法按时间：插话在工具结果前");
  assert.ok(before.note.detail.messages.some((m: any) => m.role === "custom" && m.content === "评审通过"));
});

function writeCompactedJsonl(workspaceId: string, sessionId: string) {
  const dir = join(dataDir, "sessions", workspaceId);
  mkdirSync(dir, { recursive: true });
  const t = now() - 30_000;
  let seq = 0;
  const lines: unknown[] = [{ v: 4, kind: "header", id: sessionId, storageVersion: 1, createdAt: t, cwd: workspaceId }];
  let parent: string | null = null;
  const msg = (id: string, message: any) => {
    const ts = message.timestamp;
    lines.push([
      { kind: "entry", id, parentId: parent, type: "message", message, seq: ++seq, timestamp: ts },
      { kind: "value", op: "set", seq: ++seq, namespace: "pi.branch.tip", key: "main", value: id },
    ]);
    parent = id;
  };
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
  msg("e_u1", user("最早的问题（压缩掉）", t + 1));
  msg("e_a1", assistant("最早的回答（压缩掉）", t + 2));
  const u2 = user("保留的问题", t + 3);
  const a2 = assistant("保留的回答", t + 4);
  msg("e_u2", u2);
  msg("e_a2", a2);
  lines.push([
    { kind: "entry", id: "e_c1", parentId: parent, type: "compaction", summary: "## Goal\n用户在问转化率", retainedTail: [u2, a2], tokensBefore: 1000, details: { readFiles: [], modifiedFiles: [] }, fromHook: false, seq: ++seq, timestamp: t + 5 },
    { kind: "value", op: "set", seq: ++seq, namespace: "pi.branch.tip", key: "main", value: "e_c1" },
  ]);
  parent = "e_c1";
  msg("e_u3", user("压缩后的问题", t + 6));
  msg("e_a3", assistant("压缩后的回答", t + 7));
  // 工具运行中用户插了一句（时间早于工具结果，路径上排在工具结果后面）：旧读法按时间显示在工具结果前面
  msg("e_a4", { ...assistant("", t + 8), content: [{ type: "toolCall", id: "c_old", name: "lookup", arguments: {} }], stopReason: "toolUse" });
  msg("e_t4", { role: "toolResult", toolCallId: "c_old", toolName: "lookup", content: [{ type: "text", text: "工具结果：42" }], isError: false, timestamp: t + 10 });
  msg("e_u4", user("工具跑着时插的一句", t + 9));
  msg("e_a5", assistant("收到插话", t + 11));
  writeFileSync(join(dir, `${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

// ---------- 迁移 ----------

let savedAsset: { assetId: string; content: string } | undefined;

test("迁移：每个会话读出来与迁移前逐项一致；幂等；旧数据保留", async () => {
  // 迁移前存一条消息到资产库（旧条目号）
  const reply = before.plain.detail.messages.find((m: any) => m.role === "assistant");
  const saved = await app.request("/assets/messages", "POST", { sessionId: sessions.plain, entryId: reply.id });
  assert.equal(saved.status, 201, saved.text);
  savedAsset = { assetId: saved.body.id, content: reply.content };

  process.env.KUMI_RUNTIME = "durable";
  const report = await M.migrateLegacySessions();
  assert.equal(report.failed, 0, JSON.stringify(report.failures));
  assert.equal(report.migrated, Object.keys(sessions).length, JSON.stringify(report));
  assert.ok(report.entries > 0);

  for (const [k, id] of Object.entries(sessions)) {
    const meta = await findRow<any>("session_meta", { sessionId: id });
    assert.equal(Number(meta.storageVersion), 2, k);
    assertSame(before[k], await snapshot(id), k);
  }
  // 幂等
  const again = await M.migrateLegacySessions();
  assert.equal(again.migrated, 0);
  assert.equal(again.candidates, 0);
  // 旧数据保留：JSONL 文件、db:// 旧提交日志改挂到 ~legacy、messages 表
  assert.ok(existsSync(join(dataDir, "sessions", app.workspace, `${sessions.plain}.jsonl`)));
  assert.ok((await countRows("session_commits", { sessionId: M.legacyKey(sessions.db) })) > 0);
  assert.equal(Number((await findRow<any>("session_meta", { sessionId: M.legacyKey(sessions.db) })).storageVersion), 1);
  assert.equal(await countRows("messages", { sessionId: sessions.table }), 2);
  // 兄弟分支映射成 fork、子 Agent lane 映射成独立 conversation、标签按新条目号
  const doc = await M.readLegacyDoc({ workspaceId: app.workspace, sessionId: sessions.branch });
  assert.equal(doc?.forks.length, 1);
  assert.equal(typeof doc?.forks[0].at, "number");
  const R = await import("../server/engine/durable/read.ts");
  const forkTexts = await R.withDurableReader({ workspaceId: app.workspace, sessionId: sessions.branch }, async (s) =>
    (await R.conversationEntries(s!, doc!.forks[0].conversationId as never)).map((e) => textOfMsg(e.model?.[0] ?? {})).join("\n"),
  );
  assert.match(forkTexts, /分支第二问（旧）/);
  assert.match(forkTexts, /分支第一问/, "fork 继承分叉点之前的历史");
  assert.equal(Object.keys((await M.readLegacyDoc({ workspaceId: app.workspace, sessionId: sessions.sub }))!.subLanes).length, 1);
  const compactDoc = await M.readLegacyDoc({ workspaceId: app.workspace, sessionId: sessions.compact });
  const u2 = (await snapshot(sessions.compact)).detail.messages.find((m: any) => m.content === "保留的问题");
  assert.deepEqual(compactDoc?.labels, { [u2.id]: "重点" });
  // 分支树：durable 会话（含迁来的）在收尾批 E1 之前没有树
  const tree = await app.request(`/sessions/${sessions.branch}/tree`);
  assert.deepEqual(tree.body, { tipId: null, nodes: [], siblings: {} });
});

test("迁移后：资产库里存下的消息指向新条目号", async () => {
  const list = await app.request(`/assets/messages?sessionId=${sessions.plain}`);
  const detail = (await app.request(`/sessions/${sessions.plain}`)).body.messages;
  assert.equal(list.body.length, 1);
  const m = detail.find((x: any) => x.id === list.body[0].entryId);
  assert.ok(m, "entryId 是新条目号");
  assert.equal(m.content, savedAsset!.content);
});

test("迁移后继续对话：模型看得到之前的历史，运行正常", async () => {
  const plain = await continueDurable(sessions.plain, "纯文本");
  assert.match(plain, /第一个问题/);
  assert.match(plain, /回答：第二个问题/);
  const db = await continueDurable(sessions.db, "数据库");
  assert.match(db, /数据库里的问题/);
  assert.match(db, /现在是下午/);
  const tool = await continueDurable(sessions.tool, "工具");
  assert.match(tool, /\[tool\] 几点了/);
  assert.match(tool, /现在是下午/);
  assert.match(await continueDurable(sessions.card, "卡片"), /卡片放好了/);
  assert.match(await continueDurable(sessions.image, "图片"), /看看这张图/);
  const branch = await continueDurable(sessions.branch, "分支");
  assert.match(branch, /分支第二问（新）/);
  assert.doesNotMatch(branch, /分支第二问（旧）/, "只延续当前分支");
  assert.match(await continueDurable(sessions.sub, "子 Agent"), /子 Agent 说完了/);
  assert.match(await continueDurable(sessions.note, "评审"), /评审通过/);
  const table = await continueDurable(sessions.table, "老表");
  assert.match(table, /老问题：转化率/);
  assert.match(table, /老回答：下降了/);
  const compact = await continueDurable(sessions.compact, "压缩");
  assert.match(compact, /用户在问转化率/, "看到摘要");
  assert.match(compact, /保留的问题[\s\S]*保留的回答[\s\S]*压缩后的问题/, "摘要之后是保留的尾巴和之后的对话");
  assert.doesNotMatch(compact, /最早的问题/, "压缩掉的不再发给模型");
  // 给模型的顺序：工具结果紧跟它的调用，插话在后
  const req = seen.filter((i) => i.lastUser.includes("[continue] 压缩") && !i.system.includes("起标题")).at(-1)!;
  const roles = req.messages.map((m: any) => `${m.role}:${textOfMsg(m).slice(0, 6)}`);
  const ti = roles.findIndex((r: string) => r.startsWith("tool:"));
  assert.ok(ti > 0 && roles[ti - 1].startsWith("assistant") && roles[ti + 1] === "user:工具跑着时插", roles.join(" | "));
  // 会话详情：迁移前的消息原样在前，新的一问一答接在后面
  for (const k of ["plain", "table", "compact"]) {
    const msgs = (await app.request(`/sessions/${sessions[k]}`)).body.messages;
    assert.deepEqual(norm(msgs.slice(0, before[k].detail.messages.length)), norm(before[k].detail.messages), k);
    assert.equal(msgs.at(-1).role, "assistant");
    assert.match(msgs.at(-1).content, /接着聊/);
  }
});

test("删除迁来的会话：durable 存储与旧正文（JSONL、~legacy 提交日志）一起删", async () => {
  for (const k of ["plain", "db"]) {
    const id = sessions[k];
    // 删除进回收站，再彻底删除（purge 才清会话正文）
    assert.equal((await app.request(`/assets/${id}`, "DELETE")).status, 200);
    const r = await app.request(`/assets/${id}?purge=1`, "DELETE");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.purged, true);
  }
  assert.equal(existsSync(join(dataDir, "sessions", app.workspace, `${sessions.plain}.jsonl`)), false);
  assert.equal(await countRows("session_commits", { sessionId: M.legacyKey(sessions.db) }), 0);
  assert.equal(await countRows("session_meta", { sessionId: M.legacyKey(sessions.db) }), 0);
  assert.equal(await countRows("session_commits", { sessionId: sessions.db }), 0);
});

test("迁移失败的会话：durable 不从空白存储开始（先补迁，再失败就报错）", async () => {
  // 一个旧正文坏掉的 JSONL 会话
  const id = await newSession();
  const dir = join(dataDir, "sessions", app.workspace);
  writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ v: 4, kind: "header", id, storageVersion: 1, createdAt: now(), cwd: app.workspace }) + "\n{坏行\n");
  await updateRows("sessions", { id }, { storagePath: `${app.workspace}/${id}.jsonl` });
  const report = await M.migrateLegacySessions();
  assert.equal(report.failed, 1);
  assert.equal(report.failures[0].sessionId, id);
  const r = await app.request(`/sessions/${id}/runs`, "POST", { input: "还能聊吗" });
  if (r.status === 201) {
    const done = await app.waitRun(r.body.runId);
    assert.equal(done.status, "failed", "运行失败而不是从空白开始");
  } else assert.ok(r.status >= 400);
  assert.equal(await countRows("session_meta", { sessionId: id, storageVersion: 2 }), 0, "没有建出空的 durable 存储");
  // 修好正文后再迁一次就好了（下次启动 / 下一次发消息）
  writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ v: 4, kind: "header", id, storageVersion: 1, createdAt: now(), cwd: app.workspace }) + "\n");
  const done = await ask(id, "[continue] 修好了");
  assert.equal(done.status, "completed", done.error);
  assert.equal(await countRows("session_meta", { sessionId: id, storageVersion: 2 }), 1);
});
