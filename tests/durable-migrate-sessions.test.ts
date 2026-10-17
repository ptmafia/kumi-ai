/**
 * pi-durable 恢复批 V5：老会话迁入 durable 存储（server/engine/durable/migrate-sessions.ts，旧格式由 legacy-read.ts 的最小解析器读）。
 *
 * 旧运行时已经删除，老会话用固定样本 tests/fixtures/legacy-sessions/ 造：样本是删除前用旧运行时（0.99 的 Core 包）经 HTTP 真实跑出来的
 * ——rows.json 是那次的数据库行（会话、运行、事件、审批、messages 表、db:// 旧提交日志 session_meta / session_commits、会话资产），
 * jsonl/ 是 DATA_DIR/sessions 下的 JSONL 会话文件原文，expected.json 是旧读法当时给出的会话详情 / 运行详情。装进新库时把工作空间、
 * 用户、Agent / 工具 / 服务商的编号换成本次新建的。迁移后逐项比对 expected.json，然后每个会话继续发一条消息：模型看得到之前的历史
 * （压缩过的会话看到摘要 + 保留的尾巴），运行正常结束。
 *   样本里的会话：纯文本（JSONL / db:// 两种旧存储）、带工具与审批、带卡片、带图片附件、有兄弟分支（编辑重发）、带子 Agent（lane）、
 *   服务端追加的可见消息（custom display）、只在 messages 表、带压缩与标签的 JSONL（手写）、已迁移（migratedAt，messages 表与 JSONL
 *   同一批，只取一份）、历经运行时切换（messages 表与 JSONL 不同轮次，按时间合并）、只给模型看的说明（custom 不显示）。
 * 另测：幂等、资产库「存下的消息」的 entryId 换新、删除会话连旧数据一起删、迁移失败时 durable 不从空白存储开始、
 * 解析器不依赖旧 Core 包（子进程里禁掉它照样能解析）。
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

// ---------- 迁移 ----------

let savedAsset: { assetId: string; content: string } | undefined;

test("迁移：每个会话读出来与迁移前逐项一致；幂等；旧数据保留", async () => {
  // 迁移前存过的一条消息（资产库里记的是旧条目号）。新版本启动时先迁移、再接请求，所以这里直接按旧条目号建资产
  const reply = before.plain.detail.messages.find((m: any) => m.role === "assistant");
  const owner = await findRow<any>("memberships", { workspaceId: app.workspace });
  const { createAsset } = await import("../server/assets/repo");
  const ownerCtx = { workspaceId: app.workspace, userId: owner.userId, role: "owner" } as any;
  const saved = await createAsset(ownerCtx, "message", "迁移前存的消息", { content: reply.content, sessionId: sessions.plain, entryId: reply.id, agentId: "" });
  savedAsset = { assetId: saved.id, content: reply.content };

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
  // messages 表的另外两种状态（旧 readSessionDetail 的规则）：已迁移的只取一份、原始时间与运行号；运行时切换的两边按时间合并
  const mig = (await snapshot(sessions.migrated)).detail.messages;
  assert.deepEqual(mig.map((m: any) => m.content), ["老会话消息一", "老会话回复一", "老会话消息二", "老会话回复二"], "已迁移：不翻倍");
  assert.ok(mig.every((m: any) => m.runId === "run_mig_1"), "运行号按原始消息时间对回 run_mig_1");
  assert.deepEqual(mig.map((m: any) => m.createdAt), before.migrated.detail.messages.map((m: any) => m.createdAt));
  assert.ok(mig[0].createdAt < now() - 100_000, "createdAt 是原始消息时间");
  const sw = (await snapshot(sessions.switched)).detail.messages;
  assert.deepEqual(sw.map((m: any) => m.content), ["旧运行时消息一", "旧运行时回复一", "切换到新运行时后的消息", "新运行时的回复"], "运行时切换：按时间合并");
  assert.deepEqual((await snapshot(sessions.hidden)).detail.messages.map((m: any) => m.content), ["崩溃前的问题", "崩溃后的问题"], "不显示的 custom 不出现在会话详情");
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
  // 分支（收尾批 E1）：迁来的兄弟分支（分支切换 n/m）与标签照旧显示，页头轮数口径与旧版一致。
  // 界面只在兄弟数 > 1 时显示切换（旧版只在 messages 表的会话没有树，兄弟数 1 的不比）
  const shape = (ms: any[]) => ms.map((m) => [m.role, m.siblings?.total > 1 ? `${m.siblings.index}/${m.siblings.total}` : null, m.label ?? null]);
  for (const [k, id] of Object.entries(sessions)) {
    const d = (await app.request(`/sessions/${id}`)).body;
    assert.deepEqual(shape(d.messages), shape(before[k].detail.messages), `${k}：分支切换与标签`);
    assert.equal(d.otherBranchUserMessages, before[k].detail.otherBranchUserMessages, `${k}：页头轮数口径`);
  }
  assert.ok(before.branch.detail.otherBranchUserMessages > 0);
  const tree = await app.request(`/sessions/${sessions.branch}/tree`);
  assert.equal(tree.status, 200, tree.text);
  assert.ok(tree.body.nodes.some((n: any) => n.lane === "alt" && n.preview === "分支第二问（旧）"), "旧分支在树里是备选分支");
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
  const migrated = await continueDurable(sessions.migrated, "已迁移");
  assert.equal(migrated.split("老会话消息二").length, 2, "已迁移会话的历史只有一份");
  assert.match(await continueDurable(sessions.switched, "切换"), /旧运行时消息一[\s\S]*新运行时的回复/);
  assert.match(await continueDurable(sessions.hidden, "说明"), /崩溃前的问题[\s\S]*上一次运行在执行工具时服务中断[\s\S]*崩溃后的问题/, "不显示的说明照样给模型");
  const compact = await continueDurable(sessions.compact, "压缩");
  assert.match(compact, /用户在问转化率/, "看到摘要");
  assert.match(compact, /保留的问题[\s\S]*保留的回答[\s\S]*压缩后的问题/, "摘要之后是保留的尾巴和之后的对话");
  assert.doesNotMatch(compact, /最早的问题/, "压缩掉的不再发给模型");
  // 给模型的顺序：工具结果紧跟它的调用，插话在后
  const req = seen.filter((i) => i.lastUser.includes("[continue] 压缩") && !i.system.includes("write titles")).at(-1)!;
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

test("迁来的兄弟分支：切到旧分支后接着聊，模型只看到旧分支；再切回来新分支的内容都在（收尾批 E1）", async () => {
  const id = sessions.branch;
  let d = (await app.request(`/sessions/${id}`)).body;
  const cur = d.messages.find((m: any) => m.role === "user" && m.content === "分支第二问（新）");
  assert.deepEqual({ index: cur.siblings.index, total: cur.siblings.total }, { index: 1, total: 2 });
  const nav = await app.request(`/sessions/${id}/navigate`, "POST", { targetId: cur.siblings.targets[0] });
  assert.equal(nav.status, 200, nav.text);
  d = (await app.request(`/sessions/${id}`)).body;
  assert.deepEqual(d.messages.filter((m: any) => m.role === "user").map((m: any) => m.content), ["分支第一问", "分支第二问（旧）"]);
  const old = d.messages.find((m: any) => m.content === "分支第二问（旧）");
  assert.deepEqual({ index: old.siblings.index, total: old.siblings.total }, { index: 0, total: 2 });
  const seenText = await continueDurable(id, "旧分支");
  assert.match(seenText, /分支第一问[\s\S]*分支第二问（旧）/);
  assert.doesNotMatch(seenText, /分支第二问（新）/, "只延续切到的旧分支");
  // 切回新分支：之前在新分支上接着聊的内容还在
  d = (await app.request(`/sessions/${id}`)).body;
  const back = d.messages.find((m: any) => m.content === "分支第二问（旧）").siblings.targets[1];
  assert.equal((await app.request(`/sessions/${id}/navigate`, "POST", { targetId: back })).status, 200);
  d = (await app.request(`/sessions/${id}`)).body;
  assert.deepEqual(d.messages.filter((m: any) => m.role === "user").map((m: any) => m.content), ["分支第一问", "分支第二问（新）", "[continue] 分支"]);
  assert.equal(d.otherBranchUserMessages, 2, "旧分支上现在有两条提问");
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

test("解析器不依赖旧 Core 包：子进程里禁掉它，照样解析样本（JSONL 与 db:// 提交日志同一种写入）", () => {
  const core = "@earendil-works/pi-agent" + "-core";
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  // 被测代码与本测试都不 import 它
  for (const f of ["server/engine/durable/legacy-read.ts", "server/engine/durable/migrate-sessions.ts", "tests/durable-migrate-sessions.test.ts"])
    assert.ok(!readFileSync(join(root, f), "utf8").includes("pi-agent" + "-core"), f);
  const hook = `export async function resolve(s, c, next) { if (s === ${JSON.stringify(core)} || s.startsWith(${JSON.stringify(core + "/")})) throw new Error("blocked: " + s); return next(s, c); }`;
  const register = `import { register } from "node:module"; register(${JSON.stringify("data:text/javascript," + encodeURIComponent(hook))});`;
  const script = `
    const L = await import(${JSON.stringify(join(root, "server/engine/durable/legacy-read.ts"))});
    const { readFileSync } = await import("node:fs");
    const fx = ${JSON.stringify(join(FIXTURE, "jsonl"))};
    const out = {};
    for (const k of ["branch", "sub", "compact"]) {
      const log = L.parseJsonlLog(readFileSync(fx + "/" + k + ".jsonl", "utf8"));
      out[k] = { entries: log.entries.length, tips: [...log.tips.keys()], main: L.branchPath(log, "main").length, labels: [...log.labels.values()], types: [...new Set(log.entries.map((e) => e.type))] };
    }
    let blocked = "";
    try { await import(${JSON.stringify(core)}); } catch (e) { blocked = String(e.message); }
    out.blocked = blocked;
    console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ["--import", "tsx", "--import", "data:text/javascript," + encodeURIComponent(register), "--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, DATA_DIR: join(dataDir, "no-core") },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!);
  assert.match(out.blocked, /blocked/, "子进程里确实禁掉了");
  assert.ok(out.branch.entries > out.branch.main, "兄弟分支：有不在主分支上的条目");
  assert.ok(out.sub.tips.some((t: string) => t.startsWith("sub:")), "子 Agent lane 的 tip");
  assert.ok(out.compact.types.includes("compaction"));
  assert.deepEqual(out.compact.labels, ["重点"]);
});

// ---------- 多实例并发迁移、落库中途失败（代码质量审查 I-6） ----------

/** 复制样本里的 db:// 旧会话（session_meta v1 + 旧提交日志）到一个新会话上 */
async function legacyDbSession(): Promise<{ id: string; workspaceId: string; storagePath: string; migratedAt: null; createdAt: number }> {
  const id = await newSession();
  const { getDataSource } = await import("../server/db/data-source.ts");
  const ds = getDataSource();
  const rows: Record<string, any[]> = JSON.parse(remap(JSON.stringify(fixture.rows)));
  const src = sessions.db;
  const meta = rows.session_meta.filter((r) => r.sessionId === src).map((r) => ({ ...r, sessionId: id }));
  const commits = rows.session_commits.filter((r) => r.sessionId === src).map((r) => ({ ...r, sessionId: id }));
  assert.equal(meta.length, 1);
  assert.ok(commits.length > 3);
  const repoOf = (table: string) => ds.getRepository(ds.entityMetadatas.find((m) => m.tableName === table)!.target);
  await repoOf("session_meta").insert(meta);
  for (let i = 0; i < commits.length; i += 50) await repoOf("session_commits").insert(commits.slice(i, i + 50));
  await updateRows("sessions", { id }, { storagePath: `db://${id}` });
  const s = await findRow<any>("sessions", { id });
  return { id, workspaceId: s.workspaceId, storagePath: s.storagePath, migratedAt: null, createdAt: Number(s.createdAt) };
}

test("两个实例同时迁同一个会话：一个迁成、一个跳过（不报唯一键冲突），旧提交日志只改挂一次", async () => {
  const row = await legacyDbSession();
  const oldCommits = await countRows("session_commits", { sessionId: row.id });
  const results = await Promise.allSettled([M.migrateLegacySession(row), M.migrateLegacySession(row)]);
  const errors = results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason));
  assert.deepEqual(errors, []);
  const statuses = results.map((r) => (r as PromiseFulfilledResult<{ status: string }>).value.status).sort();
  assert.deepEqual(statuses, ["migrated", "skipped"]);
  assert.equal(Number((await findRow<any>("session_meta", { sessionId: row.id })).storageVersion), 2);
  assert.equal(await countRows("session_commits", { sessionId: M.legacyKey(row.id) }), oldCommits, "旧提交日志原样改挂到 ~legacy");
  assert.equal(Number((await findRow<any>("session_meta", { sessionId: M.legacyKey(row.id) })).storageVersion), 1);
  const d = await app.request(`/sessions/${row.id}`);
  assert.equal(d.status, 200, d.text);
  // 运行行没有复制过来，运行号对不上；其余与样本迁移前读出的一致
  const noRun = (ms: any[]) => norm(ms).map(({ runId: _r, ...m }: any) => m);
  assert.deepEqual(noRun(d.body.messages), noRun(before.db.detail.messages), "与样本迁移前读出的消息一致");
});

test("落库到第 N 批时失败：整体回滚到迁移前（旧元数据与提交日志不改挂、没有新存储），修好后可重试", async () => {
  const row = await legacyDbSession();
  const oldCommits = await countRows("session_commits", { sessionId: row.id });
  let batches = 0;
  M._setPersistHooksForTests({ batchSize: 1, beforeBatch: (n) => { batches = n; if (n === 3) throw new Error("注入：第 3 批插入失败"); } });
  try {
    await assert.rejects(M.migrateLegacySession(row), /第 3 批/);
  } finally {
    M._setPersistHooksForTests(undefined);
  }
  assert.equal(batches, 3, "确实在第 3 批失败（前两批已经插进去过）");
  assert.equal(Number((await findRow<any>("session_meta", { sessionId: row.id })).storageVersion), 1, "元数据还是旧的");
  assert.equal(await countRows("session_meta", { sessionId: M.legacyKey(row.id) }), 0, "没有改挂");
  assert.equal(await countRows("session_commits", { sessionId: row.id }), oldCommits, "旧提交日志原样");
  assert.equal(await countRows("session_commits", { sessionId: M.legacyKey(row.id) }), 0);
  // 重试：成功，读得出来
  assert.equal((await M.migrateLegacySession(row)).status, "migrated");
  assert.equal(Number((await findRow<any>("session_meta", { sessionId: row.id })).storageVersion), 2);
  assert.equal(await countRows("session_commits", { sessionId: M.legacyKey(row.id) }), oldCommits);
  const d = await app.request(`/sessions/${row.id}`);
  assert.equal(d.status, 200, d.text);
  assert.ok(d.body.messages.length > 0);
});
