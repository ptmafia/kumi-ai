/**
 * 第三轮真实模型走查（deepseek，2026-10-09，/tmp/kumi-real-model-walk/r3-*）的服务端修正：
 *   3. 第一条回复的开场白仍是英文：第一次请求也带按用户语言写的提醒（含 @ 引用、附件、模板、技能、点名的第一条），
 *      提醒写明「调用工具前的那句说明也用这种语言」；判断不出语言时按发送人的界面语言，不再给英文的通用提醒；
 *   4. show_card 表格里某一列每行都是空的：工具结果告诉模型「列 X 没有任何值」；
 *   5. ask_user 说明：字段标题里不要自己写「可选」；
 *   6. campaign-brief 技能：表单问了币种，预算字段就不带币种单位（二选一）；
 *   9. @ 点名的 Agent 的回答存到资产库：来源 Agent 是实际回答的那个（runs.agentId），不是会话的主 Agent。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";
import { LANGUAGE_REMINDERS, type ReplyLanguage } from "../server/engine/language-reminder.ts";

await setupTestDb("real-model-r3");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
after(async () => {
  for (const rid of [...harnessRuns.keys()]) abortRunCascade(rid);
  await Promise.allSettled([...harnessRuns.values()]);
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
// 自动起会话名的请求不带工具：直接给个名字，不走各个测试的脚本
model.setScript("r3-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
model.setScript("r3-other", (i) => (i.tools.length ? { text: "点名的回答" } : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r3-model", contextWindow: 32000, maxRetries: 0 }, "k");
const TEMPLATES = [
  { name: "weekly-ja", description: "週報", content: "$1 の先週の数字で週報を書いてください" },
  { name: "weekly-en", description: "weekly", content: "Write a weekly report for $1 based on last week's numbers" },
];
// 新建只能是草稿（传 ready 会 400），再发布
const agent = await created("agent", "走查三", { prompt: "p", providerId: provider.id, model: "r3-model", memoryEnabled: false, promptTemplates: TEMPLATES });
const other = await created("agent", "品牌审核助手", { prompt: "q", providerId: provider.id, model: "r3-other", memoryEnabled: false, interactiveUi: false });
for (const a of [agent, other]) assert.equal((await app.request(`/agents/${a.id}/publish`, "POST", {})).status, 200);

async function newSession() {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  return s.body.id as string;
}
/** 在新会话里发第一条，返回这次运行里 Agent 的请求（带工具定义的；自动起会话名的不算）与会话 id */
async function first(body: Record<string, unknown>, opts: { sessionId?: string; headers?: Record<string, string> } = {}) {
  const from = model.bodies.length;
  const sid = opts.sessionId ?? (await newSession());
  const r = await app.request(`/sessions/${sid}/runs`, "POST", body, opts.headers ? { headers: opts.headers } : undefined);
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  return { bodies: model.bodies.slice(from).filter((b) => b.tools?.length), sessionId: sid, runId: r.body.runId as string };
}
const lastText = (b: any) => {
  const c = b.messages.at(-1).content;
  return typeof c === "string" ? c : c.map((x: any) => x.text ?? "").join("\n");
};
function assertReminder(bodies: any[], lang: ReplyLanguage, what: string) {
  assert.ok(bodies.length >= 1, what + "：没有请求");
  // 第一次请求（这条消息之后模型的第一句话，常常是调用工具前的说明）
  const text = lastText(bodies[0]);
  assert.ok(text.endsWith(LANGUAGE_REMINDERS[lang]), `${what}：第一次请求的最后应是 ${lang} 的提醒，实际：…${text.slice(-160)}`);
  for (const other of Object.keys(LANGUAGE_REMINDERS)) if (other !== lang) assert.ok(!JSON.stringify(bodies[0].messages).includes((LANGUAGE_REMINDERS as any)[other]), `${what}：不该有 ${other} 的提醒`);
}

async function upload(sessionId: string, name: string, type: string, body: string) {
  const r = await fetch(app.base + `/api/sessions/${sessionId}/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie: app.cookie, "x-workspace-id": app.workspace, "content-type": type, origin: app.base },
    body,
  });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()).id as string;
}
async function pageAsset(name: string, content: string) {
  const me = (await app.request("/bootstrap")).body.user.id as string;
  const { createAsset } = await import("../server/assets/repo");
  return (await createAsset({ workspaceId: app.workspace, userId: me, role: "owner" }, "page", name, { content }, { parentId: null })).id as string;
}

// ---------------------------------------------------------------- 3

test("3. 提醒写明调用工具前的那句说明也用用户的语言（三种语言各自写，长度有限）", async () => {
  assert.match(LANGUAGE_REMINDERS.zh, /调用工具前/);
  assert.match(LANGUAGE_REMINDERS.en, /before a tool call/);
  assert.match(LANGUAGE_REMINDERS.ja, /ツール/);
  for (const r of Object.values(LANGUAGE_REMINDERS)) assert.ok(r.length <= 100, r);
  // 脚本化的模型都用 stripReminder 去掉它（测试与走查脚本各一份，跟着提醒的写法走）
  for (const r of Object.values(LANGUAGE_REMINDERS)) assert.equal(stripReminder("你好\n" + r), "你好");
  // @ts-expect-error 走查脚本是没有类型声明的 .mjs
  const { stripReminder: walkStrip } = (await import("../scripts/walkthrough-env.mjs")) as { stripReminder: (s: string) => string };
  for (const r of Object.values(LANGUAGE_REMINDERS)) assert.equal(walkStrip("调用工具\n" + r), "调用工具");
});

test("3. 语言判断：点名块、技能正文、引用 / 附件 / 卡片动作块都不算用户的话；判断不出时用发送人的界面语言", async () => {
  const { detectLanguage, replyLanguage } = await import("../server/engine/language-reminder.ts");
  assert.equal(detectLanguage('<mention agent="ag_1" name="品牌审核助手">请「品牌审核助手」回答这一条</mention>\n\nIs this on brand?'), "en");
  assert.equal(detectLanguage('<skill name="campaign-brief" location="skills/campaign-brief/SKILL.md">\nReferences are relative to skills/campaign-brief.\n\n# 活动 brief\n先看已有信息\n</skill>\n\nPlan a Black Friday campaign'), "en");
  assert.equal(detectLanguage('<skill name="x" location="x">\nEnglish skill body that is long enough to win\n</skill>\n\n帮我策划双十一'), "zh");
  assert.equal(detectLanguage("12345"), null);
  assert.equal(replyLanguage("12345", "ja"), "ja");
  assert.equal(replyLanguage("12345", undefined), null, "没有界面语言（应用、API 发起）时不指定语言");
  assert.equal(replyLanguage("Show me the numbers", "zh"), "en", "能判断出来时按用户写的");
});

test("3. 第一次请求就带对的提醒：中 / 英 / 日的纯文字第一条", async () => {
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_r3_lang", name: "show_card", args: { type: "checklist", title: "x", data: { items: [{ id: "a", text: "a" }] } } }] });
  for (const [input, lang] of [["用示例营销指标看一下最近 7 天和前 7 天的会话数和转化数，简短说结论就行，不用卡片。", "zh"], ["Compare sessions and conversions for the last 7 days vs the previous 7 days.", "en"], ["直近 7 日と前の 7 日のセッション数を比べて", "ja"]] as const) {
    const { bodies } = await first({ input });
    assert.equal(bodies.length, 2, "调工具前一次、工具结果后一次");
    assertReminder(bodies, lang, `纯文字 ${lang}`);
    assert.ok(lastText(bodies[1]).endsWith(LANGUAGE_REMINDERS[lang]), "工具结果之后那次也有");
  }
});

test("3. 第一条带 @ 引用：引用块（中文资产名、中文正文）不影响判断", async () => {
  script = () => ({ text: "ok" });
  const ref = await pageAsset("上周投放复盘", "上周 Meta 花费 52000 元，Google 花费 61000 元。");
  assertReminder((await first({ input: "Summarize this page in two sentences", references: [ref] })).bodies, "en", "英文 + 中文引用");
  assertReminder((await first({ input: "用两句话总结", references: [ref] })).bodies, "zh", "中文 + 引用");
});

test("3. 第一条带附件：附件块（文件名、内联的正文）不影响判断；只有附件、没写字时按界面语言", async () => {
  script = () => ({ text: "ok" });
  {
    const sid = await newSession();
    const up = await upload(sid, "渠道数据.csv", "text/csv", "渠道,花费\nMeta,52000\n");
    assertReminder((await first({ input: "What does this file say?", attachments: [up] }, { sessionId: sid })).bodies, "en", "英文 + 中文附件");
  }
  {
    const sid = await newSession();
    const up = await upload(sid, "weekly-report.txt", "text/plain", "Weekly report: spend was flat, conversions dropped by a lot this week across all channels.");
    assertReminder((await first({ input: "看看这个附件", attachments: [up] }, { sessionId: sid })).bodies, "zh", "中文 + 英文附件");
  }
  {
    const sid = await newSession();
    const up = await upload(sid, "data.csv", "text/csv", "channel,spend\nMeta,52000\n");
    assertReminder((await first({ input: "1", attachments: [up] }, { sessionId: sid, headers: { "x-locale": "ja" } })).bodies, "ja", "判断不出 → 界面语言 ja");
  }
});

test("3. 第一条是模板：按展开后的文字判断（不带引用走 harness 的模板操作，带引用在服务端展开）", async () => {
  script = () => ({ text: "ok" });
  assertReminder((await first({ template: "weekly-ja", args: ["Meta"] })).bodies, "ja", "日文模板");
  assertReminder((await first({ template: "weekly-en", args: ["Meta"] })).bodies, "en", "英文模板");
  const ref = await pageAsset("周报素材", "素材：上周花费持平。");
  assertReminder((await first({ template: "weekly-en", args: ["Google"], references: [ref] })).bodies, "en", "英文模板 + 中文引用");
});

test("3. 第一条是技能命令：技能正文（中文）不算，按补充要求判断", async () => {
  script = () => ({ text: "ok" });
  assertReminder((await first({ skill: "campaign-brief", input: "Plan a Black Friday campaign for our shoe store" })).bodies, "en", "中文技能 + 英文要求");
  assertReminder((await first({ skill: "campaign-brief", input: "帮我策划双十一活动" })).bodies, "zh", "中文技能 + 中文要求");
});

test("3. 第一条点名另一个 Agent：点名块（中文 Agent 名）不算", async () => {
  const from = model.bodies.length;
  const sid = await newSession();
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "Is this headline on brand?", agentId: other.id });
  assert.equal(r.status, 201, r.text);
  assert.equal((await app.waitRun(r.body.runId)).status, "completed");
  const bodies = model.bodies.slice(from).filter((b) => b.tools?.length || b.model === "r3-other").filter((b) => b.model === "r3-other" && !/起标题|write titles|タイトル/.test(JSON.stringify(b.messages[0])));
  assertReminder(bodies, "en", "英文 + 点名中文名 Agent");
});

// ---------------------------------------------------------------- 4

test("4. show_card 表格：声明的列每行都是空的，工具结果写明「列 X 没有任何值」；有值的列不提", async () => {
  script = (i) =>
    i.toolResults.length
      ? { text: "好" }
      : {
          calls: [
            {
              id: "call_r3_table",
              name: "show_card",
              args: {
                type: "table",
                title: "各渠道投放明细",
                data: {
                  columns: [
                    { key: "channel", label: "渠道", type: "text" },
                    { key: "note", label: "备注", type: "text" },
                    { key: "cpa", label: "CPA", type: "currency" },
                  ],
                  rows: [
                    { channel: "Meta", note: "主力", cpa: null },
                    { channel: "Google", note: "", cpa: "" },
                    { channel: "LINE" },
                  ],
                },
              },
            },
          ],
        };
  const { bodies } = await first({ input: "列一下渠道" });
  const tool = JSON.stringify(bodies.at(-1).messages.find((m: any) => m.role === "tool" && m.tool_call_id === "call_r3_table")?.content);
  assert.match(tool, /列「CPA」没有任何值/);
  assert.match(tool, /补上|去掉/);
  assert.doesNotMatch(tool, /列「备注」没有任何值/);
  assert.doesNotMatch(tool, /列「渠道」没有任何值/);
});

test("4. 空列判断（界面与工具结果共用）：null / undefined / 空字符串都算空；没有行时不算", async () => {
  const { emptyColumnKeys } = await import("../shared/cards/resolve.ts");
  const cols = [
    { key: "a", label: "A", type: "text" },
    { key: "b", label: "B", type: "number" },
    { key: "c", label: "C", type: "text" },
  ] as any;
  assert.deepEqual(emptyColumnKeys(cols, [{ a: "x", b: null, c: " " }, { a: "y", c: "" }]), ["b", "c"]);
  assert.deepEqual(emptyColumnKeys(cols, [{ a: "x", b: 0, c: "z" }]), [], "0 不是空");
  assert.deepEqual(emptyColumnKeys(cols, []), []);
});

// ---------------------------------------------------------------- 5 / 6

test("5. ask_user 说明：字段标题里不要自己写「可选」（界面会给非必填字段标出来）", async () => {
  const { askUserTool } = await import("../server/engine/cards/ask-user.ts");
  assert.match(askUserTool().description, /title 里不要写「可选」/);
});

test("6. campaign-brief：币种只用一种方式——问了币种，预算字段就不带币种单位；知道币种就写在预算单位上、不再问", async () => {
  const { BUILTIN_SKILL_FILES } = await import("../server/engine/builtin-skills.generated.ts");
  const md = BUILTIN_SKILL_FILES["campaign-brief"]["SKILL.md"];
  assert.match(md, /币种二选一/);
  assert.match(md, /表单里问了币种，总预算就不设 `x-kumi-unit`/);
  assert.match(md, /知道币种.*不要再问币种/);
});

// ---------------------------------------------------------------- 9

test("9. @ 点名的 Agent 的回答存到资产库：来源 Agent 是回答它的那个；主 Agent 的回答仍是主 Agent", async () => {
  script = () => ({ text: "主 Agent 的回答" });
  const sid = await newSession();
  let r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "先说说" });
  await app.waitRun(r.body.runId);
  r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "你怎么看", agentId: other.id });
  const run2 = await app.waitRun(r.body.runId);
  assert.equal(run2.agentId, other.id);
  const detail = (await app.request(`/sessions/${sid}`)).body;
  const replies = detail.messages.filter((m: any) => m.role === "assistant" && m.content);
  const mine = replies.find((m: any) => m.content === "主 Agent 的回答");
  const theirs = replies.find((m: any) => m.content === "点名的回答");
  assert.ok(mine && theirs, JSON.stringify(replies.map((m: any) => m.content)));
  const saved = await app.request("/assets/messages", "POST", { sessionId: sid, entryId: theirs.id });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(saved.body.summary.agentId, other.id, "被点名的 Agent");
  const savedMain = await app.request("/assets/messages", "POST", { sessionId: sid, entryId: mine.id });
  assert.equal(savedMain.body.summary.agentId, agent.id, "主 Agent");
});
