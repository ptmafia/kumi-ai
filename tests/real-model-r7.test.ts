/**
 * 第七轮真实模型走查（deepseek-flash via OpenRouter，2026-10-10，/tmp/kumi-real-model-walk/r7-*）的服务端修正：
 *   1. 首页上传 CSV 后出不了卡片：会话 session_506a998c…（用户 3008 数据，只读）里 deepseek 读完附件后连续 3 次说「下面用 KPI 卡片…」
 *      就结束，没有 show_card。根因（只读核对 runs / 会话文件）：这几条回复各计费 836 / 864 / 847 / 875 个输出 tokens，送回来的却只有
 *      2–40 个字、没有 tool_calls、finish_reason 是 stop；最后一次开了推理，推理原文写到「Let me build card.」就断了。同一份数据里
 *      159 条正常的纯文字回复都是每个字 ≤0.89 个 token，只有这 6 条（另有两次「我用表单问齐」也一样）是 7–418 倍——模型生成了工具调用，
 *      服务商（OpenRouter 后面的上游）没有把它送回来。平台把它当成了正常的最终回答。
 *      修正：运行结束前（before_run_end）认出「输出 tokens 远多于送回的内容、却没有工具调用」这种回复，补一轮隐藏提醒请模型重发那次调用；
 *      同时把「说要提问却没调 ask_user」推广到「说要出卡片 / 调某个工具却没调」。每次运行最多一次，记进 runs.guard 与提示行。
 *   2. 起草：中文 / 日文的指令里混进英文模板句（call 指标计算器 when needed）；开场问题用了过时的日期。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";
import { ASK_REMINDERS, NOTICE_SWALLOWED, NOTICE_TOOL, TOOL_REMINDERS, guardNotices } from "../shared/run-guard.ts";

await setupTestDb("real-model-r7");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { saysWillUseTool, swallowedToolCall } = await import("../server/engine/loop-guard.ts");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("r7-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r7-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agentOf = async (name: string, extra: Record<string, unknown> = {}) => {
  const a = await created("agent", name, { prompt: "你是一名营销分析助手。", providerId: provider.id, model: "r7-model", memoryEnabled: false, ...extra });
  assert.equal((await app.request(`/agents/${a.id}/publish`, "POST", {})).status, 200);
  return a;
};
const analyst = await agentOf("走查 · 交互卡片");

const guardOf = async (runId: string) => {
  const r = await findRow<any>("runs", { id: runId });
  return r.guard ? JSON.parse(r.guard) : null;
};
const notices = async (runId: string) => (await eventsOfRun(runId, "run_notice")).map((e) => JSON.parse(e.data).text as string);
const textOf = (m: any) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join(""));
const allReminders = [...Object.values(TOOL_REMINDERS.intent), ...Object.values(TOOL_REMINDERS.swallowed)];
const nudgedWith = (i: { messages: any[] }) => {
  for (const m of i.messages) for (const r of allReminders) if (textOf(m).includes(r)) return r;
  return null;
};

async function run(agentId: string, input: string, o: { approvalMode?: string; attachments?: string[] } = {}) {
  const s = await app.request("/sessions", "POST", { agentId, ...(o.approvalMode ? { approvalMode: o.approvalMode } : {}), ...(o.attachments ? { attachments: o.attachments } : {}) });
  assert.equal(s.status, 201, s.text);
  const from = model.bodies.length;
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input, ...(o.attachments ? { attachments: o.attachments } : {}) });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  return { done, runId: r.body.runId as string, sessionId: s.body.id as string, bodies: model.bodies.slice(from).filter((b) => b.tools?.length) };
}

// ---------------------------------------------------------------- 1. 判断

// 用户数据里 session_506a998c… 与另外两次「说要用表单问」的原样（usage 来自 runs / 会话文件）
const REAL_SWALLOWED = [
  { text: "\n\n", output: 836, reasoning: 0 },
  { text: "数据已读到，下面用一张 KPI 卡片汇总总花费、总转化和整体 CPA。\n\n", output: 864, reasoning: 0 },
  { text: "好的，现在调用 show_card 输出 KPI 卡片。\n\n", output: 847, reasoning: 0 },
  { text: "现在用附件数据出 KPI 卡片，数字全部用 $ref / $calc 引用。\n\n", output: 1536, reasoning: 661, thinking: "I need to call show_card with KPI card. ".repeat(40) + "Let me build card." },
  { text: "我先确认几个必要信息，再动手取数——缺了这些我没法保证口径一致。\n\n", output: 509, reasoning: 0 },
  { text: "已经知道的信息：预算 5 万元（人民币）、渠道含小红书、时间 11 月上旬、目标是新客首单（拉新+转化）。还缺几项会明显改变方案的信息，我用一张表单问齐。\n\n", output: 585, reasoning: 0 },
];
const msgOf = (r: { text: string; output: number; reasoning: number; thinking?: string }, extra: any[] = []) => ({
  role: "assistant",
  content: [...(r.thinking ? [{ type: "thinking", thinking: r.thinking }] : []), { type: "text", text: r.text }, ...extra],
  usage: { input: 5000, output: r.output, reasoning: r.reasoning },
  stopReason: "stop",
});

test("1. 认出「生成了工具调用却没送回来」：用户数据里的 6 条都算；正常的回复、带工具调用的、没有 usage 的、推理没单独计数的都不算", () => {
  for (const r of REAL_SWALLOWED) assert.equal(swallowedToolCall(msgOf(r)), true, r.text);
  // 正常的纯文字回复（用户数据里最「贵」的几条：每个字 0.7–0.9 个 token）
  const long = "上周总花费 15.5 万，转化 290，整体 CPA 534。".repeat(40);
  for (const r of [
    { text: long, output: Math.round(long.length * 0.89), reasoning: 0 },
    { text: "好", output: 9, reasoning: 0 },
    { text: "两张卡片已经生成。", output: 17, reasoning: 0 },
    // 推理没单独报（reasoning 0），推理原文却很长：按原文算，不误判
    { text: "结论如下。", output: 900, reasoning: 0, thinking: "x".repeat(1200) },
  ])
    assert.equal(swallowedToolCall(msgOf(r)), false, r.text.slice(0, 20));
  assert.equal(swallowedToolCall(msgOf(REAL_SWALLOWED[1], [{ type: "toolCall", id: "c1", name: "show_card", arguments: {} }])), false, "有工具调用");
  assert.equal(swallowedToolCall({ role: "assistant", content: [{ type: "text", text: "\n\n" }], stopReason: "stop" }), false, "没有 usage");
  assert.equal(swallowedToolCall({ ...msgOf(REAL_SWALLOWED[0]), stopReason: "length" }), false, "被截断的是另一回事");
});

test("1. 判断「说了要出卡片 / 调工具」：中 / 英 / 日的常见说法算；工具不可用、已经做完了、只是提议的不算", () => {
  const cards = new Set(["show_card", "ask_user", "tool_ef5ed2f1a98f"]);
  for (const t of [
    "数据已读到，下面用一张 KPI 卡片汇总总花费、总转化和整体 CPA。",
    "好的，现在调用 show_card 输出 KPI 卡片。",
    "现在用附件数据出 KPI 卡片，数字全部用 $ref / $calc 引用。",
    "我来用两张卡片展示：一张 KPI，一张明细表。",
    "接下来生成一张趋势图卡片。",
    "Let me build the KPI card now.",
    "I'll show this as a table card.",
    "Now I'll call show_card with the totals.",
    "I'll call tool_ef5ed2f1a98f to compute the ratios.",
    "KPI カードでまとめます。",
    "show_card を呼び出して表示します。",
  ])
    assert.equal(saysWillUseTool(t, cards), true, t);
  for (const t of [
    "两张卡片已经生成，但有个情况需要说明。",
    "卡片已展示，数字都有出处。",
    "如果需要，我可以再出一张趋势图卡片。",
    "要不要我再用卡片展示一下？",
    "上周总花费 15.5 万，转化 290。",
    "I've shown the KPI card above.",
    "If you want, I can also build a chart card.",
    "Here are the totals: spend 155,000.",
    "KPI カードで表示しました。",
    "必要ならカードでまとめましょうか？",
    "现在调用 publish_app 发布应用。",
    "",
  ])
    assert.equal(saysWillUseTool(t, cards), false, t);
  assert.equal(saysWillUseTool("下面用一张 KPI 卡片汇总。", new Set(["tool_ef5ed2f1a98f"])), false, "没有 show_card 时说卡片不算");
});

// ---------------------------------------------------------------- 1. 重放

const SHOW_CARD = {
  type: "kpi",
  title: "上周投放总览",
  sources: [{ stepId: "call_read_csv" }],
  data: { items: [{ label: "总花费", value: { $calc: { op: "sum", args: [52000, 61000, 18000, 24000] } } }] },
};
const cardCall = { calls: [{ id: "call_card", name: "show_card", args: SHOW_CARD }] };

test("1. 重放首页上传 CSV 的会话：读完附件后只送回「\\n\\n」（836 个输出 tokens）→ 补一轮隐藏提醒，模型重发 show_card，卡片出来了", async () => {
  // 首页上传（还没有会话）→ 建会话认领 → 随第一条消息发出，与走查一样
  const up = await fetch(app.base + "/api/uploads?name=walk-channels.csv", {
    method: "POST",
    headers: { cookie: app.cookie, "x-workspace-id": app.workspace, "content-type": "text/csv", origin: app.base },
    body: "channel,spend,clicks,conversions\nMeta,52000,3100,96\nGoogle,61000,4200,131\nLINE,18000,900,22\nTikTok,24000,2600,41\n",
  });
  assert.equal(up.status, 201, await up.clone().text());
  const fileId = ((await up.json()) as any).id as string;
  script = (i) => {
    if (nudgedWith(i)) return i.toolResults.some((r) => r.id === "call_card") ? { text: "卡片如上。" } : cardCall;
    if (!i.toolResults.length) return { calls: [{ id: "call_read_csv", name: "read_attachment", args: { id: fileId } }] };
    return { text: "\n\n", outputTokens: 836 };
  };
  const { done, runId, sessionId, bodies } = await run(analyst.id, "附件是上周各渠道投放数据（币种没写）。用一张 KPI 卡片给我看总花费、总转化和整体 CPA。", { attachments: [fileId] });
  assert.equal(done.status, "completed", done.error);
  assert.match(textOf(bodies[0].messages.find((m: any) => m.role === "user")), /<attachments>[\s\S]*walk-channels\.csv/, "附件块随第一条消息发出");
  assert.equal(bodies.length, 4, "读附件 → 空回复 → 提醒后重发 show_card → 收尾");
  const lang = "zh";
  assert.ok(textOf(bodies[2].messages.at(-1)).includes(TOOL_REMINDERS.swallowed[lang]), "提醒是最后一条（中文）");
  assert.equal(stripReminder(TOOL_REMINDERS.swallowed[lang]), "", "假模型剥得掉");
  assert.deepEqual(await guardOf(runId), { repeats: 0, reused: 0, reminded: false, toolNudged: "swallowed" });
  assert.deepEqual(await notices(runId), [NOTICE_SWALLOWED]);
  assert.deepEqual(guardNotices({ toolNudged: "swallowed" }), [NOTICE_SWALLOWED], "重新打开会话时按 runs.guard 补上提示");
  const msgs = (await app.request(`/sessions/${sessionId}`)).body.messages as any[];
  const card = msgs.find((m) => m.role === "toolResult" && m.data.toolCallId === "call_card");
  assert.ok(card?.data.details?.card, "卡片出来了");
  assert.ok(!JSON.stringify(msgs).includes(TOOL_REMINDERS.swallowed[lang]), "提醒不进会话显示");
});

test("1. 说要出卡片却没调 show_card（输出 tokens 正常）：补一轮「说要出卡片」的提醒，模型调用后卡片出来", async () => {
  script = (i) => {
    if (nudgedWith(i)) return i.toolResults.some((r) => r.id === "call_card") ? { text: "卡片如上。" } : cardCall;
    return { text: "数据已读到，下面用一张 KPI 卡片汇总总花费、总转化和整体 CPA。" };
  };
  const { done, runId, bodies } = await run(analyst.id, "继续，按刚才读到的数据出 KPI 卡片。");
  assert.equal(done.status, "completed", done.error);
  assert.equal(bodies.length, 3);
  assert.ok(textOf(bodies[1].messages.at(-1)).includes(TOOL_REMINDERS.intent.zh));
  assert.equal(stripReminder(TOOL_REMINDERS.intent.zh), "");
  assert.deepEqual(await guardOf(runId), { repeats: 0, reused: 0, reminded: false, toolNudged: "intent" });
  assert.deepEqual(await notices(runId), [NOTICE_TOOL]);
});

test("1. 英文用户用英文提醒；三种语言的提醒走查的假模型也剥得掉", async () => {
  script = (i) => (nudgedWith(i) ? { text: "Done." } : { text: "Let me build the KPI card now." });
  const { bodies } = await run(analyst.id, "Show me a KPI card of total spend from last week.");
  assert.equal(bodies.length, 2);
  assert.ok(textOf(bodies[1].messages.at(-1)).includes(TOOL_REMINDERS.intent.en));
  // @ts-expect-error 走查脚本是没有类型声明的 .mjs
  const { stripReminder: walkStrip } = (await import("../scripts/walkthrough-env.mjs")) as { stripReminder: (s: string) => string };
  for (const r of allReminders) assert.equal(walkStrip("结果\n" + r), "结果", r);
});

test("1. 每次运行最多提醒一次（与「说要提问」共用这一次）：提醒之后还是只说不做，就照常结束", async () => {
  script = () => ({ text: "下面用一张 KPI 卡片汇总。", outputTokens: 864 });
  const { done, runId, bodies } = await run(analyst.id, "出 KPI 卡片");
  assert.equal(done.status, "completed", done.error);
  assert.equal(bodies.length, 2);
  assert.equal((await guardOf(runId)).toolNudged, "swallowed");
  // 先说要问、被提醒后又说要出卡片：不再补第二次
  let n = 0;
  script = () => (++n === 1 ? { text: "我先问清几个信息。" } : { text: "下面用一张 KPI 卡片汇总。" });
  const twice = await run(analyst.id, "帮我看看上周数据");
  assert.equal(twice.bodies.length, 2);
  const g = await guardOf(twice.runId);
  assert.equal(g.askNudged, true);
  assert.equal(g.toolNudged, undefined);
  assert.ok(twice.bodies[1].messages.some((m: any) => textOf(m).includes(ASK_REMINDERS.zh)));
});

test("1. 不补提醒：真的调了工具、正常的文字回答、没有 show_card 时说卡片、Solo 里正常回答", async () => {
  script = (i) => (i.toolResults.length ? { text: "卡片如上。" } : cardCall);
  assert.equal((await run(analyst.id, "出 KPI 卡片")).bodies.length, 2, "调了工具");
  script = () => ({ text: "上周总花费 15.5 万，转化 290。" });
  const plain = await run(analyst.id, "上周花了多少");
  assert.equal(plain.bodies.length, 1);
  assert.equal(await guardOf(plain.runId), null);
  const noCards = await agentOf("没有卡片", { interactiveUi: false });
  script = () => ({ text: "下面用一张 KPI 卡片汇总。" });
  assert.equal((await run(noCards.id, "出 KPI 卡片")).bodies.length, 1, "没有 show_card");
  // Solo 没人回答，但「调用没送回来」照样补（重发工具调用不需要人）
  script = (i) => (nudgedWith(i) ? { text: "好" } : { text: "\n\n", outputTokens: 836 });
  assert.equal((await run(analyst.id, "出 KPI 卡片", { approvalMode: "solo" })).bodies.length, 2, "Solo 也补");
});

// ---------------------------------------------------------------- 2. 起草

const { systemPrompt: draftSystem, buildCatalog, resetDraftLimits, DRAFT_TOOL, englishTemplatePhrase } = await import("../server/engine/agent-draft.ts");
const calculator = await created("tool", "指标计算器", { description: "算转化率、变化率", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
// 用户数据里那份周报助手的指令原样（第 1 步混进了英文模板句）
const MIXED_ZH =
  "你负责每周一把上周的关键营销指标汇总成一页周报。\n开始前先确认：上周与前一周的准确日期范围、需要覆盖的渠道、指标的来源。\n步骤：\n1. 从已连接的数据源读取上周与前一周的相关指标数据；需要计算环比、转化率或变化率时，call 指标计算器 when needed；拿到结果后直接给出结论。\n2. 如果拿不到某个渠道的数据，明确写出该项数据不可用，不要估算或编造。\n输出格式：标题行、指标总览、亮点与风险。";
const MIXED_JA =
  "あなたは毎週月曜に先週の主要なマーケティング指標を 1 ページの週報にまとめます。\nまず先週と前週の日付範囲、対象チャネル、指標の出どころを確認してください。\n前週比や転換率を計算するときは call 指標計算器 when needed; once you have the result, give the answer directly.\nデータが取れない項目は取れないと書き、推測しないでください。\n出力：タイトル、指標の概要、ハイライトとリスク。";
const draftArgs = (instructions: string, name = "周报助手") => ({
  name,
  description: "每周汇总关键营销指标",
  instructions,
  emoji: "🎯",
  color: "teal",
  capabilities: [{ handle: "T1", reason: "算环比" }],
  starters: ["汇总上周营销指标做周报", "上周投放花费和线索环比对比"],
  interactiveCards: true,
  suggestions: [],
});
const draftCall = (instructions: string, name?: string) => ({ calls: [{ id: `call_${Math.random().toString(36).slice(2, 8)}`, name: DRAFT_TOOL, args: draftArgs(instructions, name) }] });

test("2. 起草提示词：工具调用的措辞模板、各条规则里引号中的示例按起草语言写，中文 / 日文的提示词里没有英文模板句", () => {
  const catalog = buildCatalog([], "zh");
  const zh = draftSystem("zh", catalog);
  const ja = draftSystem("ja", buildCatalog([], "ja"));
  const en = draftSystem("en", buildCatalog([], "en"));
  assert.match(zh, /需要时调用<工具>；拿到结果后直接给出结论/);
  assert.match(ja, /必要なときに<ツール>を呼び出し/);
  assert.match(en, /call <tool> when needed; once you have the result, give the answer directly/);
  for (const s of [zh, ja]) {
    assert.doesNotMatch(s, /"call <tool> when needed/, "中文 / 日文不给英文模板句");
    assert.doesNotMatch(s, /"save the final report to the library"|"ask the user for the Meta Ads spend"/, "示例也按起草语言写");
  }
  assert.equal(englishTemplatePhrase(MIXED_ZH), "call 指标计算器 when needed");
  assert.ok(englishTemplatePhrase(MIXED_JA));
  for (const ok of ["需要时调用指标计算器；拿到结果后直接给出结论。", "用 Google Sheets 存周报，GA4 的 sessions 指标照抄。", "必要なときに指標計算器を呼び出します。"]) assert.equal(englishTemplatePhrase(ok), null, ok);
});

test("2. 中文 / 日文起草混进英文模板句：带原因重试；最后一次仍混进来也替换成起草语言，交回的指令里没有英文模板句", async () => {
  for (const [lang, mixed, desc] of [
    ["zh", MIXED_ZH, "每周一汇总上周的营销指标，和前一周对比，写成一页周报。"],
    ["ja", MIXED_JA, "毎週月曜に先週のマーケティング指標をまとめて、前週と比較した 1 ページの週報を作ってください。"],
  ] as const) {
    resetDraftLimits();
    // 第一次混进英文 → 被拒、带原因重试；第二次干净
    let n = 0;
    const reasons: string[] = [];
    script = (i) => {
      if (++n > 1) reasons.push(i.lastUser);
      return draftCall(n === 1 ? mixed : mixed.replace(/call 指标计算器 when needed；拿到结果后直接给出结论。|call 指標計算器 when needed; once you have the result, give the answer directly\./, lang === "zh" ? "需要时调用指标计算器；拿到结果后直接给出结论。" : "必要なときに指標計算器を呼び出し、結果が出たらそのまま回答します。"), lang === "ja" ? "週報アシスタント" : undefined);
    };
    const r = await app.request("/agents/draft", "POST", { description: desc });
    assert.equal(r.status, 200, r.text);
    assert.equal(n, 2, lang + "：重试了一次");
    assert.match(reasons[0], /English template wording/, "重试原因写明");
    assert.equal(englishTemplatePhrase(r.body.draft.prompt), null, r.body.draft.prompt);
    // 三次都混进来：最后一次照收，但模板句换成起草语言
    resetDraftLimits();
    script = () => draftCall(mixed, lang === "ja" ? "週報アシスタント" : undefined);
    const last = await app.request("/agents/draft", "POST", { description: desc });
    assert.equal(last.status, 200, last.text);
    assert.equal(englishTemplatePhrase(last.body.draft.prompt), null, last.body.draft.prompt);
    assert.doesNotMatch(last.body.draft.prompt, /when needed|give the answer directly/i);
    assert.match(last.body.draft.prompt, lang === "zh" ? /需要时调用指标计算器/ : /必要なときに指標計算器を呼び出し/);
  }
  void calculator;
});

test("2. 起草的系统提示词里有今天的日期与用户的时区（与运行同一个口径）；开场问题、模板、测试用例要用相对时间或离今天近的日期", async () => {
  resetDraftLimits();
  let system = "";
  script = (i) => {
    system = i.system;
    return draftCall("你负责每周汇总营销指标。\n先确认日期范围与渠道。\n需要时调用指标计算器；拿到结果后直接给出结论。\n输出一页周报。\n数据与推测分开写。\n拿不到的数据直说，不要编造。");
  };
  const r = await app.request("/agents/draft", "POST", { description: "每周一汇总上周营销指标做周报" }, { headers: { "x-time-zone": "Asia/Tokyo" } });
  assert.equal(r.status, 200, r.text);
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  assert.ok(system.includes(`(${iso})`), "今天的日期");
  assert.match(system, /Asia\/Tokyo/);
  assert.match(system, /relative (dates|times)/i, "要求用相对时间");
  // 没带时区：按服务器时区
  resetDraftLimits();
  await app.request("/agents/draft", "POST", { description: "每周一汇总上周营销指标做周报" });
  assert.match(system, new RegExp(Intl.DateTimeFormat().resolvedOptions().timeZone.replace("/", "\\/")));
});
