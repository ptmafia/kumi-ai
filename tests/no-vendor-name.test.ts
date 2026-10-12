/**
 * 界面不出现执行服务 / 应用发布的供应商名（2026-10-12 执行服务只保留平台托管的一种）：
 * 后端是 Cloudflare，但用户只看到「由 Kumi 提供」「Kumi 托管」这类中性说法（docs/copy-style.md 第 1 节第 3 条：不写供应商名）。
 *
 * 扫两类：
 *   1. shared/i18n/locales 下所有文件（含 server.ts）的键与译文；
 *   2. src 下 .ts / .tsx 里的字符串字面量、模板字符串与 JSX 文本。
 * 用 TypeScript 的语法树取字面量，注释天然不算（代码注释里写后端是什么是给开发者看的）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = new URL("..", import.meta.url).pathname;
const VENDOR = /cloudflare|workers for platforms|durable object/i;

/**
 * 白名单：只放确实不是给用户看的字面量（文件 → 允许出现的完整字面量）。
 * 目前为空：前端不再判断供应商（发布的应用只看 url，预览主机由服务端下发 settings.platformHosts）。
 */
const ALLOW: Record<string, string[]> = {};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** 一个文件里所有字符串字面量 / 模板片段 / JSX 文本（不含注释） */
function literals(file: string): { text: string; line: number }[] {
  const code = readFileSync(file, "utf8");
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: { text: string; line: number }[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)) {
      out.push({ text: n.text, line: src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1 });
    }
    // JSX 属性里的字符串（title="…"、placeholder="…"）也是 StringLiteral，上面已覆盖
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

function hits(files: string[]): string[] {
  const bad: string[] = [];
  for (const f of files) {
    const rel = relative(ROOT, f);
    for (const { text, line } of literals(f)) {
      if (!VENDOR.test(text)) continue;
      if (ALLOW[rel]?.includes(text)) continue;
      bad.push(`${rel}:${line}  ${JSON.stringify(text.slice(0, 120))}`);
    }
  }
  return bad;
}

test("界面翻译（en / ja 全部模块，含 server.ts）的键与译文都不出现供应商名", () => {
  const files = walk(join(ROOT, "shared/i18n/locales"));
  assert.ok(files.some((f) => f.endsWith("en/server.ts")) && files.some((f) => f.endsWith("ja/server.ts")), "server.ts 也要扫");
  assert.deepEqual(hits(files), []);
});

test("前端代码（src）的字符串字面量与 JSX 文本不出现供应商名（注释不算）", () => {
  const files = walk(join(ROOT, "src"));
  assert.ok(files.length > 100);
  assert.deepEqual(hits(files), []);
});

test("扫描本身：注释里的供应商名不算，字面量与 JSX 文本里的算", () => {
  const dir = mkdtempSync(join(tmpdir(), "kumi-vendor-"));
  const sample = join(dir, "sample.tsx");
  writeFileSync(
    sample,
    ['// 注释里的 Workers for Platforms', "/* 块注释里的 Cloudflare */", 'const a = t("由 Cloudflare 提供");', "export const B = () => <p>Durable Object 文本</p>;"].join("\n"),
  );
  const found = literals(sample).map((x) => x.text);
  rmSync(dir, { recursive: true, force: true });
  assert.ok(found.some((x) => /Cloudflare/.test(x)), "字面量里的要扫到");
  assert.ok(found.some((x) => /Durable Object/.test(x)), "JSX 文本里的要扫到");
  assert.ok(!found.some((x) => /Workers for Platforms|块注释/.test(x)), "注释不算");
});
