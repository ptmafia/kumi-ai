// 中文消息里夹着日文商品名 / 活动名（假名）时不能当成日文（演示空间 2026-10-15：用户用中文录「主推商品：[Regina Pro] スクエアトゥ…」，
// Kumi 整轮改用日文、录进去的背景信息也被翻成日文）。fix/reply-language 之后服务端不再按字符判断用户的语言：
// 系统提示词最前面的回复语言规则写明「混合时用主要语言，商品 / 品牌 / 平台 / 指标 / 活动名不算」，由模型看用户的话。
// 评估门槛的回答文字系统判断（shared/eval-gate.ts detectScript，只给评估打分）照旧：中文回答里列日文商品名不算日文。
import test from "node:test";
import assert from "node:assert/strict";
import { LANGUAGE_RULE, LANGUAGE_REMINDER } from "../server/engine/language-reminder.ts";
import { detectScript as detectReplyScript } from "../shared/eval-gate.ts";

test("中文消息里夹日文商品名：规则写明混合时用主要语言、商品名不算（交给模型，不再由服务端判断）", () => {
  assert.match(LANGUAGE_RULE, /mixes languages, reply in the language its sentences are built in \(grammar and function words\)/);
  assert.match(LANGUAGE_RULE, /product, brand, platform, metric and campaign names and terms such as ROAS or campaign do not decide it/);
  assert.match(LANGUAGE_REMINDER, /language of the user's latest message/);
});

test("回答语言（评估门槛）：中文回答里列日文商品名不算日文", () => {
  assert.equal(detectReplyScript("主推商品「[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ」现在可售 12 双，其中 23.5cm 已经缺货。"), "han");
  assert.equal(detectReplyScript("先週の ROAS は 2.1 でした。"), "kana");
  assert.equal(detectReplyScript("「スクエアトゥ」の在庫は 12 足です。"), "kana");
});
