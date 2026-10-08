/**
 * 国际化静态检查（docs/superpowers/specs/2026-10-07-i18n-design.md §3）：
 *   1. 源码里 t("…") / msg("…") / translate(x, "…") / fail(n, "…") 的每条源文案，英文、日文字典都要有；
 *   2. 字典里不能有源码里已经不用的键；占位符 {x} 译文与原文一一对应；
 *   3. 界面代码（src/）里不能再有没包进 t() / msg() 的中文字面量（注释不算；例外见 SRC_EXEMPT，
 *      或在这一行 / 上一行写 `i18n-ignore：理由`——只用于不是界面文案的中文，例如匹配服务端固定输出的正则）；
 *   4. 服务端 fail() 的文案必须是字面量（动态内容走参数），否则没法翻译。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DICTS, BY_MODULE } from "../shared/i18n/locales/index.ts";
import { interpolate, keepNumberWithUnit, normalizeLocale, parseAcceptLanguage, pickLocale, translate } from "../shared/i18n/index.ts";

import { found } from "./helpers/i18n-scan.ts";

test("语言判定：zh*/ja*/en* 归一，其余回落；Accept-Language 按权重；插值保留没给的占位符", () => {
  assert.equal(normalizeLocale("zh-TW"), "zh");
  assert.equal(normalizeLocale("ja-JP"), "ja");
  assert.equal(normalizeLocale("fr"), null);
  assert.equal(pickLocale(["fr-FR", "ja"]), "ja");
  assert.equal(pickLocale(["fr-FR"]), "en");
  assert.deepEqual(parseAcceptLanguage("en;q=0.5, ja-JP, *"), ["ja-JP", "en"]);
  assert.equal(interpolate("删除「{name}」{x}", { name: "A" }), "删除「A」{x}");
  assert.equal(translate("zh", "随便一句"), "随便一句");
  assert.equal(translate("en", "没有译文的句子"), "没有译文的句子", "缺译回落中文");
});

test("源码里的每条文案，英文、日文都有译文", () => {
  for (const lang of ["en", "ja"] as const) {
    const missing = [...found.keys].filter(([k]) => !(k in DICTS[lang])).map(([k, f]) => `${f}: ${k}`);
    assert.deepEqual(missing.slice(0, 40), [], `${lang} 缺 ${missing.length} 条`);
  }
});

test("字典里没有源码已经不用的键；同一条文案在不同模块里的译文一致", () => {
  for (const lang of ["en", "ja"] as const) {
    const stale = Object.keys(DICTS[lang]).filter((k) => !found.keys.has(k) && !found.optionalKeys.has(k));
    assert.deepEqual(stale.slice(0, 40), [], `${lang} 有 ${stale.length} 条用不到的键`);
    const seen = new Map<string, string>();
    for (const [mod, dict] of Object.entries(BY_MODULE[lang]))
      for (const [k, v] of Object.entries(dict)) {
        if (seen.has(k) && seen.get(k) !== v) assert.fail(`${lang}「${k}」在 ${mod} 与其他模块的译文不一致`);
        seen.set(k, v);
      }
  }
});

test("占位符 {x} 在译文里与原文一致；译文里不残留中文", () => {
  const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const lang of ["en", "ja"] as const)
    for (const [k, v] of Object.entries(DICTS[lang])) {
      assert.equal(ph(v), ph(k), `${lang}「${k}」→「${v}」占位符不一致`);
      if (lang === "en") assert.ok(!/[㐀-鿿]/.test(v), `en「${k}」→「${v}」里还有中文`);
    }
});

test("界面代码里没有未翻译的中文字面量", () => {
  assert.deepEqual(found.untranslated.slice(0, 60), [], `还有 ${found.untranslated.length} 处`);
});

test("服务端 fail() 的文案是字面量（动态部分用参数）", () => {
  assert.deepEqual(found.dynamicFail.slice(0, 60), [], `还有 ${found.dynamicFail.length} 处`);
});

test("日文译文守 docs/copy-style.md 日文节：半角英数与假名・汉字之间有半角空格（第 9 条）；不用主语「あなた」（第 10 条）", () => {
  const JA = "\\u3041-\\u30fa\\u30fc-\\u30ff\\u4e00-\\u9fff"; // 不含中点「・」：全角标点前后不加空格
  // 占位符不参与判断（运行时才知道是什么文字）
  const tight = new RegExp(`[A-Za-z0-9][${JA}]|[${JA}][A-Za-z0-9]`);
  // 第 10 条只保留：「あなたの権限で」（以用户身份调用）、成员列表的「（あなた）」、给模型看的人设提示词（「あなたは…」）
  const anata = /あなた(?!の権限|は)/;
  const bad: string[] = [];
  for (const [k, v] of Object.entries(DICTS.ja)) {
    const s = v.replace(/\{\w+\}/g, " ");
    if (tight.test(s)) bad.push(`第 9 条：「${k}」→「${v}」`);
    if (anata.test(v) && v !== "（あなた）") bad.push(`第 10 条：「${k}」→「${v}」`);
  }
  assert.deepEqual(bad, []);
});

test("日文界面：数字与后面的单位之间用不换行空格（窄处不断成「最新の 20 / 件」），其余空格不动", () => {
  assert.equal(keepNumberWithUnit("最新の 20 件まで保持されます。"), "最新の 20\u00a0件まで保持されます。");
  assert.equal(keepNumberWithUnit("4 つのツール"), "4\u00a0つのツール");
  assert.equal(keepNumberWithUnit("API キー · v3 の内容"), "API キー · v3\u00a0の内容");
  assert.equal(keepNumberWithUnit("Studio が 2 MB"), "Studio が 2 MB");
});
