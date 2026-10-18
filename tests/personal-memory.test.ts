/**
 * 个人记忆「关于你」与参考聊天记录（docs/superpowers/specs/2026-10-12-personal-memory-design.md）：
 *   - 运行结束排整理；不到 30 分钟不处理，推进测试时钟后处理：产出「关于你」与对话摘要，计量记 source = memory，会话里留「已更新记忆」的提示；
 *   - 另一个 Agent 的新对话：系统提示词里有「关于你」一节，第一条消息带上往期对话的摘要（隐藏消息）；
 *   - 规则：不记的内容被拦下；多实例只处理一次（条件更新）；积分用完跳过不报错；失败按调度器退避重试；
 *   - 个性化接口：列表带来源、改、删、开关（关了不再注入）、清空（二次确认）、导出；审计只记开关与条数；只看得到自己的；
 *   - 工作空间所有者整体关闭；删除对话后摘要一起删、记忆保留且来源显示「已删除的对话」；
 *   - remember 默认写个人记忆、forget_memory 删个人记忆；API Key、别人的会话不带个人记忆。
 * 三库都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("personal-memory");
const model = await startScriptedModel();
const app = await startApp();
const { repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const C = await import("../server/memory/consolidate.ts");
const inject = await import("../server/memory/inject.ts");
const { meterIdle } = await import("../server/billing/meter.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
after(async () => {
  sched._setSchedulerClock(undefined);
  C._setMemoryCompleterForTests(undefined);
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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "mem-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agentOf = async (name: string, over: Record<string, unknown> = {}) => {
  const a = await created("agent", name, { prompt: `你是${name}`, providerId: provider.id, model: "mem-model", memoryEnabled: false, status: "draft", ...over });
  // 发布后成员也能用（别人的会话、成员自己的记忆）
  const p = await app.request(`/agents/${a.id}/publish`, "POST", {});
  assert.equal(p.status, 200, p.text);
  return a;
};
const analyst = await agentOf("投放分析");
const writer = await agentOf("周报助手");

/** 整理结果里的结构声明（语言无关设计 3.1）：flags 四个都为否 */
const NO = { secret: false, others_pii: false, business_number: false, one_off: false };
const decl = (kind: string, extra: Record<string, unknown> = {}, flags: Partial<typeof NO> = {}) => ({ kind, ...extra, flags: { ...NO, ...flags } });
/** 整理用的回复（默认：三条关于你 + 摘要） */
let consolidation: (i: ScriptInput) => string = () =>
  JSON.stringify({
    summary: "用户负责小红书和抖音的投放，讨论了投放周报的写法：用表格、先给结论。",
    keywords: ["小红书", "抖音", "投放", "周报"],
    memories: [
      { action: "add", category: "role", content: "用户负责小红书和抖音的投放", confidence: 0.9, ...decl("fact") },
      { action: "add", category: "preference", content: "用户的周报喜欢用表格", confidence: 0.85, ...decl("preference") },
      { action: "add", category: "preference", content: "用户希望回答先给结论", confidence: 0.8, ...decl("preference") },
    ],
  });
let chat: (i: ScriptInput) => any = () => ({ text: "好的，记下了。" });
let consolidations = 0;
model.setScript("mem-model", (i) => {
  if (i.system.startsWith("你在后台默默整理")) {
    consolidations++;
    return { text: consolidation(i), usage: 900, outputTokens: 180 };
  }
  if (i.system.includes("write titles")) return { text: "小红书抖音投放周报" };
  if (i.system.startsWith("You label a user's saved memories")) {
    declares++;
    return { text: declaration(i) };
  }
  return chat(i);
});
/** 补声明的回复（默认：输入里的每条都标成 fact） */
let declares = 0;
let declaration: (i: ScriptInput) => string = (i) =>
  JSON.stringify({ declarations: textOf(i.messages[1].content).split("\n").filter(Boolean).map((l) => ({ ref: l.split(" ")[0], kind: "fact" })) });
/** 对话用的请求（不含整理、起标题） */
const chatBodies = () => model.bodies.filter((b) => {
  const sys = String(b.messages?.[0]?.content ?? "");
  return !sys.startsWith("你在后台默默整理") && !sys.startsWith("You label a user's saved memories") && !sys.includes("write titles");
});
const systemOf = (b: any) => String(b.messages?.[0]?.content ?? "");
const textOf = (c: any) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => x.text ?? "").join("") : "");

async function talk(agentId: string, input: string, sessionId?: string, as?: { cookie: string }) {
  const sid = sessionId ?? (await app.request("/sessions", "POST", { agentId }, as)).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  for (let n = 0; n < 600; n++) {
    const run = await app.request("/runs/" + r.body.runId, "GET", undefined, as);
    if (!["running", "awaiting_approval"].includes(run.body?.status)) break;
    await new Promise((res) => setTimeout(res, 20));
  }
  await runHooksSettled();
  return sid as string;
}
const memoryJob = (sid: string) => repo(E.ScheduledJobs).findOne({ where: { workspaceId: app.workspace, kind: C.MEMORY_JOB, key: sid } });
/** 推进测试时钟到「最后一条 + 31 分钟」并跑一轮定时任务 */
async function advanceAndTick(extraMs = 31 * 60_000) {
  const t = Date.now() + extraMs;
  sched._setSchedulerClock(() => t);
  const n = await sched._tickSchedulerOnce(t);
  await meterIdle();
  return n;
}
const mine = () => repo(E.UserMemories).find({ where: { workspaceId: app.workspace }, order: { createdAt: "ASC" } });

let session1 = "";
test("对话 1 → 不到 30 分钟不整理 → 推进时钟后整理出「关于你」与摘要；计量 source = memory；会话里有「已更新记忆」", async () => {
  session1 = await talk(analyst.id, "我负责小红书和抖音的投放，周报喜欢用表格，先给结论");
  const job = await memoryJob(session1);
  assert.ok(job, "运行结束后排了整理");
  const s = await repo(E.Sessions).findOneByOrFail({ id: session1 });
  assert.equal(Number(job!.nextRunAt), Number(s.lastFinishedAt) + C.MEMORY_IDLE_MS);
  // 10 分钟后：还没到点，不认领
  assert.equal(await advanceAndTick(10 * 60_000), 0);
  assert.equal(consolidations, 0);
  assert.equal(await advanceAndTick(), 1);
  assert.equal(consolidations, 1);
  const rows = await mine();
  // 同一次整理写入的创建时间相同：按内容排序后比较
  assert.deepEqual(rows.map((r) => [r.category, r.content]).sort((a, b) => a[1].localeCompare(b[1])), [
    ["role", "用户负责小红书和抖音的投放"],
    ["preference", "用户希望回答先给结论"],
    ["preference", "用户的周报喜欢用表格"],
  ].sort((a, b) => a[1].localeCompare(b[1])));
  assert.ok(rows.every((r) => r.sourceSessionId === session1 && r.origin === "auto"));
  assert.equal(rows.find((r) => r.category === "role")!.confidence, 90);
  const d = await repo(E.SessionDigests).findOneByOrFail({ sessionId: session1 });
  assert.match(d.summary, /表格/);
  assert.match(d.keywords, /周报/);
  assert.equal(d.version, 1);
  assert.equal(d.noticeCount, 3);
  assert.equal(await memoryJob(session1), null, "做完删掉任务");
  // 整理请求只带用户与助手的文字
  const req = model.bodies.find((b) => systemOf(b).startsWith("你在后台默默整理"));
  assert.match(textOf(req.messages[1].content), /用户：我负责小红书和抖音的投放/);
  // 计量：source = memory，记在对话主人名下，sourceRef = 会话
  const usage = await repo(E.UsageEvents).find({ where: { workspaceId: app.workspace, source: "memory" } });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].sourceRef, session1);
  assert.equal(usage[0].inputTokens, 900);
  // 会话里的提示：只有主人看得到，看过清零
  const n = await app.request(`/me/memory/notice?sessionId=${session1}`);
  assert.deepEqual(n.body.notice?.count, 3);
  await app.request("/me/memory/notice/dismiss", "POST", { sessionId: session1 });
  assert.equal((await app.request(`/me/memory/notice?sessionId=${session1}`)).body.notice, null);
});

test("另一个 Agent 的新对话：系统提示词里有「关于你」，第一条消息带上对话 1 的摘要（标题与日期）", async () => {
  const before = chatBodies().length;
  await talk(writer.id, "帮我写本周投放周报");
  const req = chatBodies()[before];
  const sys = systemOf(req);
  assert.match(sys, /## 关于用户（个人记忆）/);
  assert.match(sys, /可能过时/);
  assert.match(sys, /偏好：用户的周报喜欢用表格/);
  assert.match(sys, /角色：用户负责小红书和抖音的投放/);
  const all = req.messages.map((m: any) => textOf(m.content)).join("\n");
  assert.match(all, /往期对话参考/);
  assert.match(all, /「小红书抖音投放周报」（\d{4}-\d{2}-\d{2}）：用户负责小红书和抖音的投放/);
  // 与「可能相关的资产」同样摆位：请求里挪到所属用户消息前面，最后一条用户消息仍是用户自己的话
  const users = req.messages.filter((m: any) => m.role === "user").map((m: any) => textOf(m.content));
  const refAt = users.findIndex((t: string) => t.startsWith("<chat_history>"));
  const mineAt = users.findIndex((t: string) => t.startsWith("帮我写本周投放周报"));
  assert.ok(refAt >= 0 && refAt < mineAt, JSON.stringify(users.map((t: string) => t.slice(0, 20))));
  // 隐藏消息不在会话里显示
  const detail = (await app.request(`/sessions/${(await repo(E.Sessions).findOne({ where: { agentId: writer.id }, order: { createdAt: "DESC" } }))!.id}`)).body;
  assert.ok(!JSON.stringify(detail.messages.filter((m: any) => m.role !== "custom")).includes("往期对话参考"));
});

test("往期对话参考（<chat_history>，内容可能是别的语言）不是用户的话：回复语言规则写明系统加的标签块不决定回复语言（fix/reply-language）", async () => {
  const { LANGUAGE_RULE } = await import("../server/engine/language-reminder.ts");
  assert.match(LANGUAGE_RULE, /System-added text \(tagged blocks/);
  assert.match(LANGUAGE_RULE, /do not change the reply language/);
});

test("后续轮次：话题没变不再取；话题明显变了再取一次", async () => {
  const sid = await talk(writer.id, "帮我写本周投放周报");
  const n0 = chatBodies().length;
  await talk(writer.id, "再把抖音的部分展开写", sid);
  const follow = chatBodies().slice(n0);
  const refs = (b: any) => b.messages.filter((m: any) => textOf(m.content).includes("往期对话参考")).length;
  assert.equal(refs(follow[0]), 1, "只有第一轮那一条");
  const n1 = chatBodies().length;
  await talk(writer.id, "另外，小红书那边的达人合作复盘思路是什么？结论放表格里", sid);
  assert.equal(refs(chatBodies()[n1]), 2, "话题变了再取一次");
});

test("search_history（语言无关设计 #74）：模型按需查往期对话；只排序不过滤——换一种语言查、一个词都对不上也给出最近的几段", async () => {
  let step = 0;
  chat = (i) => {
    if (i.toolResults.length) return { text: "找到了。" };
    step++;
    return { calls: [{ id: `c_hist${step}`, name: "search_history", args: { query: step === 1 ? "投放 周报" : "지난번 주간 보고서" } }] };
  };
  const helper = await agentOf("往期助手", { memoryEnabled: true });
  try {
    const before = chatBodies().length;
    await talk(helper.id, "上次那份周报怎么写的？");
    const first = chatBodies()[before];
    assert.ok((first.tools ?? []).some((x: any) => x.function?.name === "search_history"), "参考聊天记录开着：有 search_history");
    const res = (b: any) => {
      const t = textOf(b.messages.filter((m: any) => m.role === "tool").at(-1)?.content);
      return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
    };
    const hit = res(model.bodies.at(-1));
    assert.ok(hit.results.length >= 1);
    assert.equal(hit.results[0].title, "小红书抖音投放周报");
    assert.ok(hit.results[0].matched.includes("投放"), JSON.stringify(hit.results[0]));
    await talk(helper.id, "지난번 주간 보고서 어떻게 썼지?");
    const ko = res(model.bodies.at(-1));
    assert.ok(ko.results.length >= 1, "对不上也给出候选，由模型判断");
    assert.deepEqual(ko.results[0].matched, []);
  } finally {
    chat = () => ({ text: "好的，记下了。" });
  }
});

test("整理只读用户自己说的话：附件、引用、点名这些结构化块去掉", () => {
  const content = '我负责抖音投放\n\n<references>\n<ref id="page_1" kind="page" name="客户名单"/>\n</references>\n\n<attachments>\n<file id="up_0123456789abcdef0123" name="名单.xlsx" type="application/vnd.ms-excel" size="10"/>\n</attachments>';
  assert.equal(C.memoryLineText("user", content), "我负责抖音投放");
  assert.equal(C.memoryLineText("assistant", "好的"), "好的");
});

test("规则：格式像密钥 / 个人信息的、声明标了业务数字 / 一次性请求 / 别人隐私的、没声明的被拦下；相似的合并成一条（新的为准）", async () => {
  consolidation = () =>
    JSON.stringify({
      summary: "用户提到了一些临时信息。",
      keywords: ["临时"],
      memories: [
        { action: "add", category: "other", content: "用户的 API Key 是 sk-abcdefghijklmnopqrstu", ...decl("fact") },
        { action: "add", category: "other", content: "用户的邮箱是 a@example.com", ...decl("fact") },
        { action: "add", category: "other", content: "上周小红书花费 32,000 元", ...decl("fact", {}, { business_number: true }) },
        { action: "add", category: "other", content: "帮我写本周周报", ...decl("fact", {}, { one_off: true }) },
        { action: "add", category: "other", content: "同事小王的手机号要保密", ...decl("fact", {}, { others_pii: true }) },
        { action: "add", category: "other", content: "La contraseña del panel es Verano2024", ...decl("fact", {}, { secret: true }) },
        { action: "add", category: "other", content: "用户没声明结构的一条" },
        { action: "add", category: "preference", content: "用户的周报喜欢用表格展示", ...decl("preference") },
      ],
    });
  // 前面几个测试的对话也排了整理任务：同一轮会一起被认领、共用这段整理脚本，
  // pg 上并发整理的提交先后决定合并那条的来源 → 先清掉，只留这一段
  await repo(E.ScheduledJobs).delete({ workspaceId: app.workspace, kind: C.MEMORY_JOB });
  const sid = await talk(analyst.id, "顺便说下，这些信息你看看");
  assert.equal(await advanceAndTick(), 1, "只整理这一段会话（不能带上前面测试留下的整理任务）");
  const rows = await mine();
  assert.equal(rows.length, 3, JSON.stringify(rows.map((r) => r.content)));
  const merged = rows.find((r) => r.content === "用户的周报喜欢用表格展示");
  assert.ok(merged, "相似的那条被新的说法改写");
  assert.equal(merged!.sourceSessionId, sid, "来源换成这次");
  assert.ok(!rows.some((r) => /sk-|@|32,000|小王|写本周|Verano|没声明/.test(r.content)));
});

test("update / retire：冲突时以新的为准；被否定的淘汰", async () => {
  consolidation = (i) => {
    const text = textOf(i.messages[1].content);
    const ref = (s: string) => text.split("\n").find((l) => l.includes(s))!.split(" ")[0];
    return JSON.stringify({
      summary: "用户说现在只负责抖音，不再要先给结论。",
      keywords: ["抖音"],
      memories: [
        { action: "update", ref: ref("小红书和抖音"), content: "用户现在只负责抖音的投放", ...decl("fact") },
        { action: "retire", ref: ref("先给结论") },
      ],
    });
  };
  await talk(analyst.id, "我现在只管抖音了，结论放最后也行");
  await advanceAndTick();
  const rows = await mine();
  assert.ok(rows.some((r) => r.content === "用户现在只负责抖音的投放" && r.category === "role"));
  assert.ok(!rows.some((r) => r.content.includes("先给结论")));
});

test("没有结构的旧记忆（设置页里自己写的）：整理时另用一次短调用补声明，只补结构、不改内容、不算「已更新记忆」", async () => {
  const { writeMemory } = await import("../server/memory/store.ts");
  const ownerId = (await repo(E.Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" })).userId;
  const w = await writeMemory({ workspaceId: app.workspace, userId: ownerId }, { content: "我们说新客指 90 天内首单", category: "other", origin: "user" }, Date.now());
  assert.ok(w.ok);
  const id = w.ok ? w.id : "";
  assert.equal((await repo(E.UserMemories).findOneByOrFail({ id })).kind ?? null, null, "用户写的没有声明");
  const before = declares;
  let seen = "";
  declaration = (i) => {
    seen = textOf(i.messages[1].content);
    return JSON.stringify({
      declarations: seen.split("\n").filter(Boolean).map((l) => {
        const [ref, ...rest] = l.split(" ");
        return rest.join(" ").includes("新客") ? { ref, kind: "definition", term: "新客", aliases: ["new customer"], rule: "90 天内首单" } : { ref, kind: "fact" };
      }),
    });
  };
  consolidation = () => JSON.stringify({ summary: "闲聊。", keywords: ["闲聊"], memories: [] });
  try {
    await repo(E.ScheduledJobs).delete({ workspaceId: app.workspace, kind: C.MEMORY_JOB });
    const sid = await talk(analyst.id, "今天天气不错");
    await advanceAndTick();
    assert.equal(declares, before + 1, "补声明只调一次");
    assert.match(seen, /我们说新客指 90 天内首单/);
    const row = await repo(E.UserMemories).findOneByOrFail({ id });
    assert.equal(row.content, "我们说新客指 90 天内首单", "内容不动");
    assert.equal(row.kind, "definition");
    assert.deepEqual(JSON.parse(row.structure!), { term: "新客", aliases: ["new customer"], rule: "90 天内首单" });
    assert.equal((await repo(E.SessionDigests).findOneByOrFail({ sessionId: sid })).noticeCount, 0, "补声明不算「已更新记忆」");
    // 补过的不再送去补
    seen = "";
    await talk(analyst.id, "明天也不错");
    await advanceAndTick();
    assert.doesNotMatch(seen, /新客/);
  } finally {
    await repo(E.UserMemories).delete({ id });
    declaration = (i) => JSON.stringify({ declarations: textOf(i.messages[1].content).split("\n").filter(Boolean).map((l) => ({ ref: l.split(" ")[0], kind: "fact" })) });
  }
});

test("多实例只处理一次：两个实例同时整理同一段会话，只有一个提交（条件更新），记忆只写一份", async () => {
  const sid = await talk(analyst.id, "我也在做双十一的活动复盘项目");
  await repo(E.ScheduledJobs).delete({ workspaceId: app.workspace, kind: C.MEMORY_JOB, key: sid });
  let calls = 0;
  C._setMemoryCompleterForTests(async () => async (req) => {
    // 只数整理本身（还有没结构的旧记忆时另有一次补声明的短调用）
    if (req.system !== C.CONSOLIDATE_PROMPT) return { text: "{}" };
    calls++;
    await new Promise((r) => setTimeout(r, 50));
    return { text: JSON.stringify({ summary: "双十一复盘。", keywords: ["双十一"], memories: [{ action: "add", category: "project", content: "用户在做双十一的活动复盘项目", ...decl("fact") }] }) };
  });
  try {
    const ctx = { workspaceId: app.workspace, userId: "system", role: "owner" as const, system: true };
    const t = Date.now() + 31 * 60_000;
    const [a, b] = await Promise.all([C.consolidateSession(ctx, sid, t, new AbortController().signal), C.consolidateSession(ctx, sid, t, new AbortController().signal)]);
    assert.deepEqual([a.status, b.status].sort(), ["conflict", "done"]);
    assert.equal(calls, 2);
    assert.equal((await mine()).filter((r) => r.content.includes("双十一")).length, 1);
    // 再来一次：没有新消息，不调模型
    const again = await C.consolidateSession(ctx, sid, t, new AbortController().signal);
    assert.equal(again.status, "skipped");
    assert.equal(calls, 2);
  } finally {
    C._setMemoryCompleterForTests(undefined);
  }
});

test("积分用完跳过不报错；模型失败按调度器退避重试", async () => {
  const sid = await talk(analyst.id, "我习惯每周一上午看周报");
  C._setMemoryCompleterForTests(async () => {
    throw Object.assign(new Error("积分已用完"), { status: 402 });
  });
  try {
    assert.equal(await advanceAndTick(), 1);
    assert.equal(await memoryJob(sid), null, "跳过：任务删掉，不记错误");
  } finally {
    C._setMemoryCompleterForTests(undefined);
  }
  const sid2 = await talk(analyst.id, "我习惯每周五下午复盘");
  C._setMemoryCompleterForTests(async () => async () => {
    throw new Error("上游超时");
  });
  try {
    const t = Date.now() + 31 * 60_000;
    sched._setSchedulerClock(() => t);
    await sched._tickSchedulerOnce(t);
    const job = await memoryJob(sid2);
    assert.ok(job);
    assert.match(String(job!.lastError), /上游超时/);
    assert.equal(Number(job!.nextRunAt), t + 60_000, "1 分钟后重试");
    assert.equal(job!.status, "idle");
  } finally {
    C._setMemoryCompleterForTests(undefined);
    await repo(E.ScheduledJobs).delete({ workspaceId: app.workspace, kind: C.MEMORY_JOB });
  }
});

test("个性化接口：列表带来源对话；改、删；开关关了不再注入；审计只记开关不记内容", async () => {
  const r = await app.request("/me/memory");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.settings, { workspaceEnabled: true, memory: true, chatHistory: true });
  const role = r.body.items.find((x: any) => x.category === "role");
  assert.ok(role.source?.sessionId && role.source.title, JSON.stringify(role));
  const edit = await app.request(`/me/memory/${role.id}`, "PATCH", { content: "用户负责抖音和视频号的投放" });
  assert.equal(edit.status, 200, edit.text);
  assert.equal((await repo(E.UserMemories).findOneByOrFail({ id: role.id })).origin, "user");
  // 用户自己改的没有模型声明：只查与语言无关的格式规则（像密钥的串、邮箱、电话）
  const bad = await app.request(`/me/memory/${role.id}`, "PATCH", { content: "我的 key 是 sk-abcdefghijklmnop1234" });
  assert.equal(bad.status, 400);
  // 内容改了：旧的结构清掉，等后台整理补声明
  assert.equal((await repo(E.UserMemories).findOneByOrFail({ id: role.id })).kind ?? null, null);
  const victim = r.body.items.find((x: any) => x.category !== "role");
  assert.equal((await app.request(`/me/memory/${victim.id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/me/memory/${victim.id}`, "DELETE")).status, 404);

  // 关掉「记忆」：新对话不再带「关于你」；关掉「参考聊天记录」：不再带往期摘要
  assert.equal((await app.request("/me/memory/settings", "PATCH", { memory: false, chatHistory: false })).status, 200);
  const before = chatBodies().length;
  await talk(writer.id, "帮我写本周投放周报");
  const req = chatBodies()[before];
  assert.doesNotMatch(systemOf(req), /关于用户/);
  assert.ok(!req.messages.some((m: any) => textOf(m.content).includes("往期对话参考")));
  // 关着时不排整理
  const s = await repo(E.Sessions).findOne({ where: { agentId: writer.id }, order: { createdAt: "DESC" } });
  assert.equal(await memoryJob(s!.id), null);
  await app.request("/me/memory/settings", "PATCH", { memory: true, chatHistory: true });
  const audits = await repo(E.Audit).find({ where: { workspaceId: app.workspace, action: "memory.settings" } });
  assert.equal(audits.length, 2);
  assert.ok(audits.every((a) => !/投放|表格/.test(a.detail)), "审计不记内容");
});

test("只看得到自己的：成员的记忆，所有者（管理员）读不到；API Key、别人的会话不带个人记忆", async () => {
  const member = await app.addMember("member");
  const sid = await talk(writer.id, "我是设计师，负责活动海报", undefined, member);
  C._setMemoryCompleterForTests(async () => async () => ({ text: JSON.stringify({ summary: "设计师。", keywords: ["海报"], memories: [{ action: "add", category: "role", content: "用户是设计师，负责活动海报", ...decl("fact") }] }) }));
  try {
    await advanceAndTick();
  } finally {
    C._setMemoryCompleterForTests(undefined);
  }
  const theirs = await app.request("/me/memory", "GET", undefined, member);
  assert.ok(theirs.body.items.some((x: any) => x.content.includes("设计师")));
  const owners = await app.request("/me/memory");
  assert.ok(!owners.body.items.some((x: any) => x.content.includes("设计师")), "所有者看不到成员的记忆");
  // 别人的条目改不了、删不了
  const id = theirs.body.items.find((x: any) => x.content.includes("设计师")).id;
  assert.equal((await app.request(`/me/memory/${id}`, "DELETE")).status, 404);
  // 资格：API Key、会话不是自己发起的 → 不带
  const e1 = await inject.runEligibility({ runId: "r_apikey", ctx: { workspaceId: app.workspace, userId: "u", role: "owner", apiKeyId: "k1" }, sessionId: sid, tc: {} as any });
  assert.deepEqual(e1, { memory: false, chatHistory: false });
  const ownerId = (await repo(E.Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" })).userId;
  const e2 = await inject.runEligibility({ runId: "r_other", ctx: { workspaceId: app.workspace, userId: ownerId, role: "owner" }, sessionId: sid, tc: {} as any });
  assert.deepEqual(e2, { memory: false, chatHistory: false }, "在别人的会话里不带自己的记忆");
});

test("Agent 关了记忆能力：不多出记忆工具（「关于你」照样注入）", async () => {
  const before = chatBodies().length;
  await talk(writer.id, "随便聊聊");
  const req = chatBodies()[before];
  const names = (req.tools ?? []).map((x: any) => x.function?.name);
  assert.ok(!names.includes("remember") && !names.includes("search_memory") && !names.includes("search_history"), names.join(","));
  assert.match(systemOf(req), /关于用户/);
});

test("remember 默认写个人记忆（不需要 Agent 的「保存记忆」）；forget_memory 删个人记忆；被规则拦下的不保存", async () => {
  const helper = await agentOf("记事助手", { memoryEnabled: true, memoryWrite: false });
  let step = 0;
  chat = (i) => {
    if (i.toolResults.length) return { text: "好的。" };
    step++;
    if (step === 1) return { calls: [{ id: "c_rem", name: "remember", args: { content: "用户希望用日语回复客户邮件", category: "preference", ...decl("preference") } }] };
    if (step === 2) return { calls: [{ id: "c_rem2", name: "remember", args: { content: "用户的密码是 hunter2hunter2", ...decl("fact", {}, { secret: true }) } }] };
    if (step === 3) return { calls: [{ id: "c_rem3", name: "remember", args: { content: "用户说新客指 90 天内首单" } }] };
    return { text: "好的。" };
  };
  await talk(helper.id, "记住：给客户的邮件用日语");
  const row = (await mine()).find((r) => r.content.includes("日语"));
  assert.ok(row, "存进了个人记忆：" + textOf(model.bodies.at(-1).messages.filter((m: any) => m.role === "tool").at(-1)?.content));
  assert.equal(row!.origin, "agent");
  assert.equal(row!.category, "preference");
  await talk(helper.id, "记住我的密码");
  assert.ok(!(await mine()).some((r) => r.content.includes("hunter2")));
  // 没声明 kind / flags：工具退回、写清缺什么（没声明 ≠ 没问题）
  await talk(helper.id, "记住：新客指 90 天内首单");
  const refused = model.bodies.at(-1).messages.filter((m: any) => m.role === "tool").at(-1);
  assert.match(textOf(refused?.content), /kind[\s\S]*flags/, textOf(refused?.content));
  assert.ok(!(await mine()).some((r) => r.content === "用户说新客指 90 天内首单"));
  chat = (i) => (i.toolResults.length ? { text: "已经忘掉了。" } : { calls: [{ id: "c_forget", name: "forget_memory", args: { id: row!.id } }] });
  await talk(helper.id, "忘掉我用日语回复邮件那条");
  const res = model.bodies.at(-1).messages.filter((m: any) => m.role === "tool").at(-1);
  assert.match(textOf(res?.content), /forgotten/, textOf(res?.content));
  assert.ok(!(await mine()).some((r) => r.id === row!.id));
  chat = () => ({ text: "好的，记下了。" });
});

test("删除对话：摘要一起删；它产生的记忆保留，来源显示「已删除的对话」", async () => {
  const src = (await mine()).find((r) => r.sourceSessionId)!.sourceSessionId!;
  assert.ok(await repo(E.SessionDigests).findOneBy({ sessionId: src }));
  const r = await app.request(`/sessions/${src}?purge=1`, "DELETE");
  assert.equal(r.status, 200, r.text);
  assert.equal(await repo(E.SessionDigests).findOneBy({ sessionId: src }), null);
  const items = (await app.request("/me/memory")).body.items;
  const fromDeleted = items.filter((x: any) => x.source && "deleted" in x.source);
  assert.ok(fromDeleted.length >= 1, JSON.stringify(items));
});

test("导出、清空（需要确认）：清空后摘要正文也清掉，整理进度保留", async () => {
  const ex = await app.request("/me/memory/export");
  assert.equal(ex.status, 200);
  assert.ok(Array.isArray(ex.body.memories) && ex.body.memories.length > 0);
  assert.equal((await app.request("/me/memory", "DELETE")).status, 400, "没确认不清空");
  const c = await app.request("/me/memory?confirm=1", "DELETE");
  assert.equal(c.status, 200);
  assert.ok(c.body.memories > 0);
  assert.equal((await app.request("/me/memory")).body.items.length, 0);
  const ds = await repo(E.SessionDigests).find({ where: { workspaceId: app.workspace, userId: (await repo(E.Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" })).userId } });
  assert.ok(ds.length && ds.every((d) => d.summary === "") && ds.some((d) => Number(d.upTo) > 0));
  const a = await repo(E.Audit).findOneByOrFail({ workspaceId: app.workspace, action: "memory.clear" });
  assert.deepEqual(Object.keys(JSON.parse(a.detail)).sort(), ["memories", "summaries"]);
});

test("工作空间所有者整体关闭：不注入、不排整理；成员的开关显示工作空间已关；非所有者改不了", async () => {
  const member = await app.addMember("editor");
  assert.equal((await app.request("/settings/personal-memory", "PATCH", { enabled: false }, member)).status, 403);
  assert.equal((await app.request("/settings/personal-memory", "PATCH", { enabled: false })).status, 200);
  assert.equal((await app.request("/me/memory", "GET", undefined, member)).body.settings.workspaceEnabled, false);
  assert.equal((await app.request("/bootstrap")).body.settings.personalMemory?.enabled, false);
  // 先写一条，确认关着时不注入
  const ownerId = (await repo(E.Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" })).userId;
  const { writeMemory } = await import("../server/memory/store.ts");
  await writeMemory({ workspaceId: app.workspace, userId: ownerId }, { content: "用户偏好简洁的回答", category: "preference", origin: "user" }, Date.now());
  const before = chatBodies().length;
  const sid = await talk(writer.id, "随便聊聊");
  assert.doesNotMatch(systemOf(chatBodies()[before]), /关于用户/);
  assert.equal(await memoryJob(sid), null);
  assert.ok(await repo(E.Audit).findOneBy({ workspaceId: app.workspace, action: "settings.personalMemory" }));
  await app.request("/settings/personal-memory", "PATCH", { enabled: true });
  const n = chatBodies().length;
  await talk(writer.id, "随便再聊聊");
  assert.match(systemOf(chatBodies()[n]), /用户偏好简洁的回答/);
});
