// WP0 文字工具（设计 1.3、3.1；计划 WP0）：fold()（NFKC + 大小写折叠 + 只对拉丁字母去重音 + 空白合并），
// Intl.Segmenter 的断句、分词、字素计数（审计 #40 #74 #106 #132 #139 的地基），和环境里没有 Segmenter 时的退路。
import test from "node:test";
import assert from "node:assert/strict";
import { fold } from "../shared/text/fold.ts";
import { sentences, words, graphemeLength } from "../shared/text/segment.ts";

test("fold：拉丁字母去重音（#88 Promoción / Hà Nội / München），大小写、全角半角、空白合并", () => {
  assert.equal(fold("Promoción"), fold("Promocion"));
  assert.equal(fold("Promoción"), "promocion");
  assert.equal(fold("Hà Nội"), "ha noi");
  assert.equal(fold("Đà Nẵng"), "da nang");
  assert.equal(fold("München"), fold("Munchen"));
  assert.equal(fold("Promoção de Verão"), "promocao de verao");
  assert.equal(fold("Ventes à Paris — Été"), "ventes a paris — ete");
  assert.equal(fold("Straße"), "strasse");
  assert.equal(fold("STRASSE"), fold("Straße"));
  assert.equal(fold("İstanbul"), "istanbul");
  assert.equal(fold("Łódź"), "lodz");
  assert.equal(fold("Ærøskøbing"), "aeroskobing");
  assert.equal(fold("Œuvre"), "oeuvre");
  // 全角 → 半角（NFKC），全角空格也算空白
  assert.equal(fold("ＲＯＡＳ　１２３"), "roas 123");
  assert.equal(fold("  every \n\t Monday  "), "every monday");
  // 分解形式的重音（NFD 输入）同样折叠
  assert.equal(fold("Promoción"), "promocion");
});

test("fold：非拉丁文字的组合符号不去（泰文元音 / 声调、日文浊点、谚文、西里尔 й、希腊重音）", () => {
  const th = "สัปดาห์ที่แล้ว";
  assert.equal(fold(th), th.normalize("NFC"));
  assert.notEqual(fold(th), fold("สปดาหทแลว"));
  assert.equal(fold("ガイド"), "ガイド");
  assert.notEqual(fold("ガイド"), fold("カイト"));
  // 半角片假名（含浊点）→ 全角合成形
  assert.equal(fold("ｷｬﾝﾍﾟｰﾝ"), "キャンペーン");
  assert.equal(fold("ｶﾞ"), "ガ");
  // 谚文：分解的字母（NFD）合成回音节
  assert.equal(fold("서울".normalize("NFD")), "서울");
  assert.equal(fold("Май"), "май");
  assert.notEqual(fold("Май"), fold("Маи"));
  assert.equal(fold("Ἀθῆναι"), "ἀθῆναι");
  // 中文不变（大小写、重音都不适用）
  assert.equal(fold("上周的花费"), "上周的花费");
  // 空值
  assert.equal(fold(""), "");
  assert.equal(fold(undefined as unknown as string), "");
});

test("sentences：英文句点、中日句号、韩文句点；小数点和缩写里的点不断开", () => {
  assert.deepEqual(sentences("Revenue rose 12.5% last week. Spend fell. Want the breakdown?"), ["Revenue rose 12.5% last week.", "Spend fell.", "Want the breakdown?"]);
  assert.deepEqual(sentences("上周花费 1,200 元。ROAS 是 3.2！要看明细吗？"), ["上周花费 1,200 元。", "ROAS 是 3.2！", "要看明细吗？"]);
  assert.deepEqual(sentences("先週の売上は増えました。広告費は減りました。"), ["先週の売上は増えました。", "広告費は減りました。"]);
  assert.deepEqual(sentences("지난주 매출은 늘었습니다. 비용은 줄었습니다."), ["지난주 매출은 늘었습니다.", "비용은 줄었습니다."]);
  assert.deepEqual(sentences("Las ventas subieron 12,5 %. ¿Quieres el detalle?", "es"), ["Las ventas subieron 12,5 %.", "¿Quieres el detalle?"]);
  assert.deepEqual(sentences("一行\n\n第二行"), ["一行", "第二行"]);
  assert.deepEqual(sentences("   "), []);
  assert.deepEqual(sentences(""), []);
});

test("words：只留词（去标点空白）；泰文能切开（没有空格）；campaña 不被切成 campa（#74）", () => {
  assert.deepEqual(words("Hello, world!"), ["Hello", "world"]);
  assert.deepEqual(words("¿Cómo va la campaña?", "es"), ["Cómo", "va", "la", "campaña"]);
  const th = words("ยอดขายสัปดาห์ที่แล้ว", "th");
  assert.ok(th.length >= 3, `泰文应切成多个词：${JSON.stringify(th)}`);
  assert.equal(th.join(""), "ยอดขายสัปดาห์ที่แล้ว");
  assert.ok(th.includes("สัปดาห์"), JSON.stringify(th));
  const zh = words("上周的花费");
  assert.ok(zh.length >= 2, JSON.stringify(zh));
  assert.equal(zh.join(""), "上周的花费");
  assert.deepEqual(words("지난주 Meta ROAS", "ko"), ["지난주", "Meta", "ROAS"]);
  assert.deepEqual(words(""), []);
});

test("graphemeLength：按用户看到的字计数（emoji、旗帜、谚文字母、泰文组合字、分解重音）", () => {
  assert.equal(graphemeLength("abc"), 3);
  assert.equal(graphemeLength("👍🏽"), 1);
  assert.equal(graphemeLength("🇯🇵"), 1);
  assert.equal(graphemeLength("👨‍👩‍👧"), 1);
  assert.equal(graphemeLength("가"), 1);
  assert.equal(graphemeLength("가".normalize("NFD")), 1);
  assert.equal(graphemeLength("é"), 1);
  assert.equal(graphemeLength("สัปดาห์"), 5);
  assert.equal(graphemeLength(""), 0);
});

test("没有 Intl.Segmenter 的环境：断句、分词、计数退回到简单规则，不抛错", () => {
  const I = Intl as unknown as { Segmenter?: unknown };
  const saved = I.Segmenter;
  try {
    delete I.Segmenter;
    assert.deepEqual(sentences("Spend fell. Want more?"), ["Spend fell.", "Want more?"]);
    assert.deepEqual(sentences("上周花费 1,200 元。要看明细吗？"), ["上周花费 1,200 元。", "要看明细吗？"]);
    assert.deepEqual(words("¿Cómo va la campaña?"), ["Cómo", "va", "la", "campaña"]);
    assert.equal(graphemeLength("éb"), 2);
    assert.equal(graphemeLength("abc"), 3);
  } finally {
    I.Segmenter = saved;
  }
});
