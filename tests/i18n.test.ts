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
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { DICTS, BY_MODULE } from "../shared/i18n/locales/index.ts";
import { interpolate, normalizeLocale, parseAcceptLanguage, pickLocale, translate } from "../shared/i18n/index.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const CJK = /[぀-ヿ㐀-鿿＀-￯]/;

/** 界面代码里允许出现未翻译中文的文件（理由写在旁边） */
const SRC_EXEMPT = new Set<string>([
  // 语言名按各自的语言显示（「简体中文」在任何语言下都写成简体中文）
  "shared/i18n/index.ts",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}

const TRANSLATE_CALLS = new Set(["t", "msg", "tr"]);
type Found = { keys: Map<string, string>; untranslated: string[]; dynamicFail: string[] };

function scan(file: string, f: Found, checkLiterals: boolean) {
  const rel = relative(ROOT, file);
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const literalText = (n: ts.Node | undefined): string | null => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
  const covered = new Set<ts.Node>();
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const callee = ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : "";
      let keyArg: ts.Node | undefined;
      if (TRANSLATE_CALLS.has(callee)) keyArg = n.arguments[0];
      else if (callee === "translate" || callee === "fail") keyArg = n.arguments[1];
      if (keyArg) {
        const k = literalText(keyArg);
        if (k !== null) {
          if (CJK.test(k)) f.keys.set(k, rel);
          covered.add(keyArg);
        } else if (callee === "fail" && rel.startsWith("server/") && keyArg && containsCjk(keyArg)) f.dynamicFail.push(`${rel}:${line(n)}`);
      }
    }
    if (checkLiterals && !covered.has(n)) {
      const isLiteral = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n) || ts.isJsxText(n);
      if (isLiteral && CJK.test(n.getText(src)) && !insideCovered(n) && !ignored(n)) {
        f.untranslated.push(`${rel}:${line(n)}  ${n.getText(src).trim().slice(0, 60)}`);
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  const insideCovered = (n: ts.Node) => {
    for (let p: ts.Node | undefined = n; p; p = p.parent) if (covered.has(p)) return true;
    // import 路径、类型位置的字面量不算界面文案
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (ts.isImportDeclaration(p) || ts.isLiteralTypeNode(p)) return true;
    return false;
  };
  // 不是界面文案的中文（正则、发给模型的提示词、协议里的固定字串……）：这一行或上一行写 i18n-ignore 并说明理由
  const lines = src.getFullText().split("\n");
  const ignored = (n: ts.Node) => {
    const l = line(n) - 1;
    return /i18n-ignore/.test(lines[l] ?? "") || /i18n-ignore/.test(lines[l - 1] ?? "");
  };
  const containsCjk = (n: ts.Node) => CJK.test(n.getText(src));
  const line = (n: ts.Node) => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
  visit(src);
}

const found: Found = { keys: new Map(), untranslated: [], dynamicFail: [] };
for (const f of walk(join(ROOT, "src"))) scan(f, found, !SRC_EXEMPT.has(relative(ROOT, f)));
for (const f of walk(join(ROOT, "server"))) if (!/builtin-skills\.generated\.ts$/.test(f)) scan(f, found, false);
for (const f of walk(join(ROOT, "shared"))) if (!f.includes("/i18n/locales/")) scan(f, found, false);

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
    const stale = Object.keys(DICTS[lang]).filter((k) => !found.keys.has(k));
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
