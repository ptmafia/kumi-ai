// 中文消息里夹着日文商品名 / 活动名（假名）时不能判成日文（演示空间 2026-10-15：用户用中文录「主推商品：[Regina Pro] スクエアトゥ…」，
// Kumi 整轮改用日文、录进去的背景信息也被翻成日文）。平假名才是日文句子的证据（助词、词尾）；只有片假名时看有没有简体字。
import test from "node:test";
import assert from "node:assert/strict";
import { detectLanguage } from "../server/engine/language-reminder.ts";
import { replyLanguage } from "../server/engine/language-reminder.ts";
import { detectLanguage as detectReplyLanguage } from "../shared/eval-gate.ts";

test("中文消息里夹片假名商品名：判中文", () => {
  assert.equal(detectLanguage("本月主推商品：[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ（黑色）。"), "zh");
  assert.equal(detectLanguage("主推商品「[Regina Pro] スクエアトゥ」现在库存怎么样？"), "zh");
  assert.equal(detectLanguage("帮我看看 ショートブーツ 这个月的花费"), "zh");
});

test("中文消息里夹带平假名的名字：简体字明显更多时仍判中文", () => {
  assert.equal(detectLanguage("帮我看看「ほっとくつした」这个商品现在还有没有货，为什么上周卖得不好"), "zh");
});

test("日文句子照旧判日文（平假名、只有片假名的短语）", () => {
  assert.equal(detectLanguage("先週のデータを見せて"), "ja");
  assert.equal(detectLanguage("在庫はどうですか"), "ja");
  assert.equal(detectLanguage("キャンペーン一覧"), "ja");
  assert.equal(detectLanguage("スクエアトゥの在庫"), "ja");
  assert.equal(detectLanguage("このキャンペーン、なぜ ROAS が下がったの？"), "ja");
});

test("只有片假名 + 汉字、没有简体字也没有平假名：认不准，按界面语言", () => {
  assert.equal(detectLanguage("本月主推 スクエアトゥ 撥水加工"), null);
  assert.equal(replyLanguage("本月主推 スクエアトゥ 撥水加工", "zh"), "zh");
  assert.equal(replyLanguage("本月主推 スクエアトゥ 撥水加工", "ja"), "ja");
});

test("回答语言（评估门槛）：中文回答里列日文商品名不算日文", () => {
  assert.equal(detectReplyLanguage("主推商品「[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ」现在可售 12 双，其中 23.5cm 已经缺货。"), "zh");
  assert.equal(detectReplyLanguage("先週の ROAS は 2.1 でした。"), "ja");
  assert.equal(detectReplyLanguage("「スクエアトゥ」の在庫は 12 足です。"), "ja");
});

test("用户这句话的语言、起草 Agent 的语言：同一判断", async () => {
  const { utteranceLanguage } = await import("../server/engine/durable/read.ts");
  const { draftLanguage } = await import("../shared/agent-draft.ts");
  assert.equal(utteranceLanguage("主推商品「[Regina Pro] スクエアトゥ」现在库存怎么样？"), "zh");
  assert.equal(utteranceLanguage("先週のデータを見せて"), "ja");
  assert.equal(draftLanguage("帮我做一个盯「スクエアトゥ」库存的助手", "zh"), "zh");
  assert.equal(draftLanguage("在庫を見張るアシスタントを作って", "zh"), "ja");
  assert.equal(draftLanguage("广告日报助手", "ja"), "zh");
  assert.equal(draftLanguage("広告日報", "ja"), "ja");
});
