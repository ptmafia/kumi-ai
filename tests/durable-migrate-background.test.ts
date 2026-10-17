/**
 * 性能修复（报告 2026-10-13 §3.5）：老会话迁移改到后台逐个跑、不阻塞启动与请求（migrate-sessions.ts startLegacyMigration）。
 * 用 durable-migrate-sessions 的同一份旧格式样本：后台迁移开始后立刻并发读每个会话的详情——还没轮到的会话由读路径按需迁，
 * 读出来与迁移前逐项一致；后台迁移跑完 0 失败、不重复迁；旧格式（db://）会话在后台迁到之前直接发消息也能接着聊。
 * TEST_DB 选 sqlite / pg。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupTestDb, teardownTestDb, stopInflightRuns, updateRows, countRows, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("durable-migrate-background");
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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "mig-model", contextWindow: 64000, maxRetries: 0, supportsImages: true }, "k");
const timeTool = await created("tool", "当前时间", { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
const metrics = await created("tool", "示例营销指标", { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const child = await created("agent", "结论子 Agent", { prompt: "你负责给结论。", providerId: provider.id, model: "mig-model", maxTurns: 3, memoryEnabled: false, status: "draft" });
const agent = await created("agent", "迁移测试", { prompt: "p", providerId: provider.id, model: "mig-model", toolIds: [timeTool.id, metrics.id], subAgentIds: [child.id], memoryEnabled: false, status: "draft" });

const seen: ScriptInput[] = [];
model.setScript("mig-model", (i) => {
  seen.push(i);
  const u = i.lastUser;
  if (u.includes("[continue]")) return { text: "接着聊：" + u.slice(0, 12) };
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
  const req = seen.slice(from).find((i) => i.lastUser.includes("[continue]") && !i.system.includes("write titles"));
  assert.ok(req, "模型收到了这次请求");
  return req!.messages.map(textOfMsg).join("\n");
}

// ---------- 装入旧格式样本 ----------

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "legacy-sessions");
const fixture = JSON.parse(readFileSync(join(FIXTURE, "rows.json"), "utf8"));
const me = (await app.request("/bootstrap")).body.user;
/** 样本里的编号 → 本次新建的（工作空间、用户、Agent / 工具 / 服务商；工具在模型那边的名字是 tool_<编号后 12 位>） */
const idMap: [string, string][] = [
  [fixture.workspace, app.workspace],
  [fixture.user.id, me.id],
  [fixture.user.email, me.email],
  [fixture.ids.provider, provider.id],
  [fixture.ids.agent, agent.id],
  [fixture.ids.child, child.id],
  [fixture.ids.timeTool, timeTool.id],
  [fixture.ids.metrics, metrics.id],
  ["tool_" + fixture.ids.timeTool.slice(-12), "tool_" + timeTool.id.slice(-12)],
  ["tool_" + fixture.ids.metrics.slice(-12), "tool_" + metrics.id.slice(-12)],
];
const remap = (text: string) => idMap.reduce((t, [a, b]) => t.split(a).join(b), text);

const sessions: Record<string, string> = fixture.sessions;
const before: Record<string, Snapshot> = JSON.parse(remap(readFileSync(join(FIXTURE, "expected.json"), "utf8")));

test("装入旧格式样本（数据库行、JSONL 文件）", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const ds = getDataSource();
  const rows: Record<string, any[]> = JSON.parse(remap(JSON.stringify(fixture.rows)));
  for (const [table, list] of Object.entries(rows)) {
    const meta = ds.entityMetadatas.find((m) => m.tableName === table);
    assert.ok(meta, `表 ${table}`);
    for (let i = 0; i < list.length; i += 50) await ds.getRepository(meta!.target).insert(list.slice(i, i + 50));
  }
  const dir = join(dataDir, "sessions", app.workspace);
  mkdirSync(dir, { recursive: true });
  const raw: Record<string, string> = {};
  for (const f of readdirSync(join(FIXTURE, "jsonl"))) {
    const key = f.replace(/\.jsonl$/, "");
    raw[key] = remap(readFileSync(join(FIXTURE, "jsonl", f), "utf8"));
    writeFileSync(join(dir, `${sessions[key]}.jsonl`), raw[key]);
  }
  // 样本是旧格式的真实形状（逐行看提交日志，不经被测解析器）
  const writes = (key: string) => raw[key].trim().split("\n").slice(1).flatMap((l) => [JSON.parse(l)].flat());
  const entries = (key: string) => writes(key).filter((w: any) => w.kind === "entry");
  const tips = (key: string) => new Set(writes(key).filter((w: any) => w.namespace === "pi.branch.tip").map((w: any) => w.key));
  assert.deepEqual(JSON.parse(raw.plain.split("\n")[0]).kind, "header");
  const branchParents = entries("branch").map((e: any) => e.parentId);
  assert.ok(branchParents.length > new Set(branchParents).size, "兄弟分支：同一个父条目下有两个子条目");
  assert.ok([...tips("sub")].some((k) => k.startsWith("sub:")), "子 Agent lane");
  assert.ok(entries("compact").some((e: any) => e.type === "compaction"), "压缩");
  assert.ok(writes("compact").some((w: any) => w.namespace === "pi.entry.label"), "标签");
  assert.ok(entries("note").some((e: any) => e.message?.role === "custom" && e.message.display === true), "显示的 custom");
  assert.ok(entries("hidden").some((e: any) => e.message?.role === "custom" && e.message.display === false), "不显示的 custom");
  assert.ok((await countRows("session_commits", { sessionId: sessions.db })) > 0, "db:// 旧提交日志");
  assert.equal(Number((await findRow<any>("session_meta", { sessionId: sessions.db })).storageVersion), 1);
  assert.equal(await countRows("messages", { sessionId: sessions.table }), 2);
  assert.equal(await countRows("messages", { sessionId: sessions.migrated }), 4);
  assert.ok((await findRow<any>("sessions", { id: sessions.migrated })).migratedAt, "已迁移标记");
  // 旧读法当时的结果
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


// ---------- 后台迁移 ----------

let continued = "";
test("还没迁的旧格式（db:// 旧提交日志）会话直接发消息：宿主打开时先迁，模型看得到之前的历史", async () => {
  const beforeDb = before.db.detail.messages.filter((m: any) => m.role === "user").map((m: any) => m.content);
  continued = sessions.db;
  const seenText = await (async () => {
    const from = seen.length;
    const done = await ask(sessions.db, "[continue] 未迁先聊");
    assert.equal(done.status, "completed", done.error);
    const req = seen.slice(from).find((i) => i.lastUser.includes("[continue]") && !i.system.includes("write titles"));
    return req!.messages.map(textOfMsg).join("\n");
  })();
  for (const u of beforeDb) assert.ok(seenText.includes(u), `历史里有：${u}`);
  assert.equal(Number((await findRow<any>("session_meta", { sessionId: sessions.db })).storageVersion), 2);
});

test("后台迁移：不等它，并发读每个会话的详情（按需迁）与迁移前一致；后台跑完 0 失败、幂等", async () => {
  M._resetLegacyMigrationForTests();
  // 启动早期只标记（服务就绪后才开始后台迁移）：这期间读到的旧会话按需迁
  M.markLegacyMigrationPending();
  assert.equal(M.legacyMigrationPending(), true);
  const early = Object.keys(sessions).find((k) => sessions[k] !== continued)!;
  assertSame(before[early], await snapshot(sessions[early]), `${early}（后台迁移开始前按需迁）`);
  const bg = M.startLegacyMigration();
  assert.equal(M.legacyMigrationPending(), true, "后台迁移进行中");
  assert.equal(M.startLegacyMigration(), bg, "重复调用返回同一次");
  // 倒序读：后台从最早的会话开始迁，最后几个一定是读路径先迁的
  const keys = Object.keys(sessions).filter((k) => sessions[k] !== continued).reverse();
  const snaps = await Promise.all(keys.map((k) => snapshot(sessions[k])));
  keys.forEach((k, i) => assertSame(before[k], snaps[i], k));
  const report = await bg;
  assert.equal(report.failed, 0, JSON.stringify(report.failures));
  assert.equal(report.candidates, Object.keys(sessions).length - 2, "已经按需迁过的不再是候选");
  assert.equal(report.migrated + report.skipped, report.candidates, JSON.stringify(report));
  assert.equal(M.legacyMigrationPending(), false);
  for (const [k, id] of Object.entries(sessions)) {
    assert.equal(Number((await findRow<any>("session_meta", { sessionId: id })).storageVersion), 2, k);
    if (id === continued) continue;
    assertSame(before[k], await snapshot(id), `${k}（后台迁完后）`);
  }
  const again = await M.migrateLegacySessions();
  assert.equal(again.candidates, 0);
});
