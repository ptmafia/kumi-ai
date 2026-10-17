import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("session-title");
after(teardownTestDb);
const { now, addResource } = await import("../server/store.ts");
const { sanitizeTitle, applyTitle, maybeGenerateTitle } = await import("../server/engine/session-title.ts");
const { defaultAgent } = await import("../shared/types.ts");

const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_session_title", member: false });

const liveAgent = await addResource(ctx, "agent", "真实助手", { ...defaultAgent, providerId: "provider_fake" });
const demoAgent = await addResource(ctx, "agent", "演示助手", { ...defaultAgent, providerId: "demo" });

let seq = 0;
async function newSession(agentId: string, name: string) {
  const id = `session_title_${++seq}`;
  await insertRow("sessions", {
    id, workspaceId, agentId, name, archived: false, activeRun: null,
    createdAt: now(), updatedAt: now(), storagePath: null, activeBranch: null, lastPreview: null, needsResume: false,
  });
  return id;
}
const nameOf = async (id: string) => (await findRow<{ name: string }>("sessions", { id }))!.name;

test("sanitizeTitle：去掉前缀、引号、句末标点，只取第一行，截到 16 字", () => {
  assert.equal(sanitizeTitle("标题：落地页转化诊断。"), "落地页转化诊断");
  assert.equal(sanitizeTitle("「Q3 投放复盘」\n第二行"), "Q3 投放复盘");
  assert.equal(sanitizeTitle('"周报"'), "周报");
  assert.equal(sanitizeTitle("一二三四五六七八九十一二三四五六七八"), "一二三四五六七八九十一二三四五…");
  assert.equal(sanitizeTitle("   "), null);
  assert.equal(sanitizeTitle(""), null);
});

test("applyTitle 只在名字仍是临时名时写入", async () => {
  const id = await newSession(liveAgent.id, "临时名");
  assert.equal(await applyTitle(ctx, id, "临时名", "新标题"), true);
  assert.equal(await nameOf(id), "新标题");
  assert.equal((await findRow<{ name: string }>("assets", { id }))!.name, "新标题", "资产库里的会话名同步");
  assert.equal(await applyTitle(ctx, id, "临时名", "再改"), false);
  assert.equal(await nameOf(id), "新标题");
});

test("maybeGenerateTitle：真实模型 Agent 生成的标题会写回", async () => {
  const id = await newSession(liveAgent.id, "帮我诊断一下这周落地页的转化漏斗");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "帮我诊断一下这周落地页的转化漏斗", "帮我诊断一下这周落地页的转化漏斗", {
    complete: async () => "落地页转化漏斗诊断",
  });
  assert.equal(await nameOf(id), "落地页转化漏斗诊断");
});

test("maybeGenerateTitle：用户已经改过名就不覆盖", async () => {
  const id = await newSession(liveAgent.id, "用户自己起的名字");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "输入", "输入", { complete: async () => "模型标题" });
  assert.equal(await nameOf(id), "用户自己起的名字");
});

test("maybeGenerateTitle：模型失败时保持原名，也不抛错", async () => {
  const id = await newSession(liveAgent.id, "原名");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "输入", "原名", {
    complete: async () => {
      throw new Error("429");
    },
  });
  assert.equal(await nameOf(id), "原名");
});

test("maybeGenerateTitle：演示模式不调用模型", async () => {
  const id = await newSession(demoAgent.id, "原名");
  let called = false;
  await maybeGenerateTitle(ctx, id, demoAgent.id, "输入", "原名", {
    complete: async () => {
      called = true;
      return "不该出现";
    },
  });
  assert.equal(called, false);
  assert.equal(await nameOf(id), "原名");
});

test("标题的语言交给模型（一份语言无关的提示词，不按字符猜，fix/reply-language）；长度按标题自己的文字：没有汉字假名的截到 40 个字符、不在单词中间断开", async () => {
  const { titlePrompt } = await import("../server/engine/session-title.ts");
  assert.equal(sanitizeTitle("Title: Diagnose the landing page conversion funnel drop this week."), "Diagnose the landing page conversion…");
  assert.equal(sanitizeTitle("ランディングページの転換率診断"), "ランディングページの転換率診断");
  assert.equal(sanitizeTitle("Diagnóstico de conversión de la landing"), "Diagnóstico de conversión de la landing");
  assert.match(titlePrompt(), /in the language of the user's message/);
  assert.doesNotMatch(titlePrompt(), /in (Simplified Chinese|English|Japanese)\b/);
});

test("provisionalTitle / clipTitle：短的原样；超长在词组边界截断加「…」，总长不超过上限", async () => {
  const { provisionalTitle, clipTitle } = await import("../shared/session-title.ts");
  assert.equal(provisionalTitle("帮我看看最近转化率"), "帮我看看最近转化率");
  const ja = "今週のランディングページの転換率を診断して、改善案を三つ、優先度順に提案してください。";
  const t = provisionalTitle(ja);
  assert.ok(t.endsWith("…") && Array.from(t).length <= 32, t);
  assert.equal(t, "今週のランディングページの転換率を診断して、改善案を三つ…");
  assert.equal(clipTitle("Summarize the quarterly marketing report for the board", 32), "Summarize the quarterly…");
  assert.equal(clipTitle("一".repeat(40), 10), "一".repeat(9) + "…", "没有断开点时按字截断");
});

test("标题不丢字（走查 8：「从零搭建达人营销本体」变成「零搭建…」）：清洗不删开头的字；起标题不要随机性、提示词要求沿用原文的词", async () => {
  const { titlePrompt, TITLE_STREAM_OPTIONS } = await import("../server/engine/session-title.ts");
  for (const raw of ["从零搭建达人营销本体", "「从零搭建达人营销本体」", "**从零搭建达人营销本体**", "标题：从零搭建达人营销本体。"]) assert.equal(sanitizeTitle(raw), "从零搭建达人营销本体");
  assert.equal(TITLE_STREAM_OPTIONS.temperature, 0);
  assert.equal(TITLE_STREAM_OPTIONS.maxTokens, 32);
  assert.match(titlePrompt(), /original wording/i);
  assert.match(titlePrompt(), /从零搭建」 must not become 「零搭建/);
});

test("真实复测 r13：「昨天 Meta 花了多少」被起成「Meta昨日股价表现」——标题加了原文没有的金融说法时不用它，保留临时标题；提示词写明 Meta 等是广告平台、「花了多少」是广告花费", async () => {
  const { driftsFrom, titlePrompt } = await import("../server/engine/session-title.ts");
  const id = await newSession(liveAgent.id, "昨天 Meta 花了多少");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "昨天 Meta 花了多少", "昨天 Meta 花了多少", { complete: async () => "Meta昨日股价表现" });
  assert.equal(await nameOf(id), "昨天 Meta 花了多少");
  assert.equal(driftsFrom("Meta 股价走势", "Meta 股价最近怎么样"), false, "原文就问股价时照用");
  assert.equal(driftsFrom("Meta 昨日广告花费", "昨天 Meta 花了多少"), false);
  assert.equal(driftsFrom("Meta stock performance", "How much did we spend on Meta yesterday?"), true);
  assert.match(titlePrompt(), /mean ad spend \(not stock price or market value\)/);
});
