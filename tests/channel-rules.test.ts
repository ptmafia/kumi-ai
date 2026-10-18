/**
 * 渠道规则（spec §3.4.3）：Google 搜索广告按计数宽度（中日韩全角 2、其余 1）、Meta 建议值、邮件主题 / 预览文本与退订链接。
 * 超出是提示（warn），不阻止卡片或预览；条数的硬性规则在卡片结构里（tests/cards-schema.test.ts）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { channelWarnings, googleWidth, hasUnsubscribe } from "../shared/channel-rules.ts";

test("googleWidth：中日韩文字、全角符号按 2 计，英文与半角数字按 1", () => {
  assert.equal(googleWidth("Hello 2026"), 10);
  assert.equal(googleWidth("十月上新"), 8);
  assert.equal(googleWidth("セール開催中"), 12);
  assert.equal(googleWidth("ｾｰﾙ"), 3, "半角片假名按 1");
  assert.equal(googleWidth("！？"), 4, "全角标点按 2");
  assert.equal(googleWidth("한국어"), 6);
});

test("Google：标题 > 30、描述 > 90、路径 > 15 提示；没超不提示", () => {
  const w = channelWarnings("google_ad", {
    headlines: ["a".repeat(30), "十".repeat(16), "ok"],
    descriptions: ["d".repeat(91), "ok"],
    path1: "p".repeat(16),
    path2: "ok",
  });
  assert.deepEqual(w, [
    { path: "headlines/1", rule: "google_headline_length", max: 30, actual: 32 },
    { path: "descriptions/0", rule: "google_description_length", max: 90, actual: 91 },
    { path: "path1", rule: "google_path_length", max: 15, actual: 16 },
  ]);
});

test("Meta：正文建议 ≤ 125、标题 ≤ 40、描述 ≤ 30（按字符数）", () => {
  const w = channelWarnings("meta_ad", { primaryText: "字".repeat(126), headline: "h".repeat(40), description: "d".repeat(31) });
  assert.deepEqual(w, [
    { path: "primaryText", rule: "meta_primary_text_length", max: 125, actual: 126 },
    { path: "description", rule: "meta_description_length", max: 30, actual: 31 },
  ]);
});

test("邮件：主题 ≤ 60、预览文本 ≤ 90；HTML 与纯文本都找不到退订时提示", () => {
  assert.deepEqual(channelWarnings("email", { subject: "s".repeat(61), preheader: "p".repeat(91), html: "<p>hi</p>" }), [
    { path: "subject", rule: "email_subject_length", max: 60, actual: 61 },
    { path: "preheader", rule: "email_preheader_length", max: 90, actual: 91 },
    { path: "html", rule: "email_unsubscribe_missing" },
  ]);
  assert.deepEqual(channelWarnings("email", { subject: "ok", html: '<a href="{{unsubscribe}}">x</a>' }), []);
  // 按结构认（语言无关设计 #109）：平台占位符、链接地址；链接文字是哪种语言都不看
  for (const s of ["{{ unsubscribe_url }}", "*|UNSUB|*", "<%asm_group_unsubscribe_raw_url%>", "[unsubscribe]", '<a href="https://x.example/unsubscribe?id=1">点此退订</a>', "<a href='https://x.example/opt-out'>配信停止はこちら</a>", "Abmelden: https://x.example/unsub/9"])
    assert.equal(hasUnsubscribe(s), true, s);
  // 只有文字、没有链接或占位符：不算（以前按中英日词认，别的语言永远误报）
  for (const s of ["<p>hello</p>", "Unsubscribe here", "点此退订", "Darse de baja"]) assert.equal(hasUnsubscribe(s), false, s);
  assert.deepEqual(channelWarnings("email", { subject: "ok", text: "Abmelden: https://shop.example/unsub?u=1" }), [], "纯文本里的退订地址也算");
  // 邮件声明了退订地址：不提示
  assert.deepEqual(channelWarnings("email", { subject: "ok", html: '<a href="https://shop.example/baja">Darse de baja</a>', unsubscribeUrl: "https://shop.example/baja" }), []);
});

test("其他组件没有渠道规则", () => {
  assert.deepEqual(channelWarnings("kpi", { items: [] }), []);
  assert.deepEqual(channelWarnings("channel_post", { text: "x".repeat(5000) }), []);
});
