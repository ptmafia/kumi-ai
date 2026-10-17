#!/usr/bin/env node
// 按自然语言匹配的正则要写明去向（设计 1.2「代码约束」，计划 WP0）。
//
// 扫 server / shared / src 里的正则字面量和 new RegExp("…")。「按自然语言匹配」指正则里（去掉字符类和转义后）有：
//   - 非 ASCII 的字母（中文、日文、谚文、带重音的拉丁字母……），或
//   - 英文词的「或」（pause|stop），或
//   - 两个英文词连写（last week、last\s+week）。
// 这类正则必须有一条 i18n-ignore 注释（同一行、上一行，或所在语句前面的注释），并写明：
//   - 属于哪类：「快路」（命中即确定、没命中只会变慢）或「结构」（与语言无关的格式规则）；
//   - 没命中的后果：注释里要有「没命中」。
// 例：// i18n-ignore：按用户的话认「上周」（快路：没命中只会变慢，模型照常按声明取数）
//
// 已有的写法按文件计数记在 scripts/lint-i18n-ignore.baseline.json：某个文件的数目超过基线就失败；
// 少于基线只提示（各工作包删掉旧规则后用 `npm run lint -- --update` 收紧）。
//
// 用法：node scripts/lint-i18n-ignore.mjs [--root DIR] [--baseline FILE] [--update]
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const ROOT = resolve(opt("--root") ?? join(HERE, ".."));
const BASELINE = resolve(opt("--baseline") ?? join(HERE, "lint-i18n-ignore.baseline.json"));
const UPDATE = args.includes("--update");
const DIRS = ["server", "shared", "src"];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (p.endsWith(join("i18n", "locales"))) continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) && !/\.generated\.ts$/.test(name)) out.push(p);
  }
  return out;
}

const NON_ASCII_LETTER = /(?![\x00-\x7F])\p{L}/u;
const WORD_ALTERNATION = /[A-Za-z]{3,}\s*\|\s*[A-Za-z]{3,}/;
const TWO_WORDS = /[A-Za-z]{2,} +[A-Za-z]{2,}/;

/** 正则源码是不是按自然语言匹配 */
export function isNaturalLanguagePattern(pattern) {
  const body = pattern
    .replace(/\[(?:[^\]\\]|\\.)*\]/g, " ") // 字符类：文字范围、符号集合属于结构
    .replace(/\(\?(?:<[A-Za-z_][A-Za-z0-9_]*>|<[=!]|[:=!])/g, "(")
    .replace(/\\[pPk]\{[^}]*\}|\\k<[^>]*>|\\u\{[0-9a-fA-F]+\}|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|\\c[A-Za-z]|\\./g, " ");
  return NON_ASCII_LETTER.test(body) || WORD_ALTERNATION.test(body) || TWO_WORDS.test(body);
}

const ANNOTATED = (text) => /i18n-ignore/.test(text) && /快路|结构/.test(text) && /没命中/.test(text);

function scanFile(file) {
  const text = readFileSync(file, "utf8");
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = text.split("\n");
  const found = [];
  const leadingComments = (n) => (ts.getLeadingCommentRanges(text, n.getFullStart()) ?? []).map((r) => text.slice(r.pos, r.end));
  const isStatementLevel = (n) => !n.parent || ts.isSourceFile(n.parent) || ts.isBlock(n.parent) || ts.isModuleBlock(n.parent) || ts.isCaseClause(n.parent) || ts.isDefaultClause(n.parent);
  const covered = (n) => {
    const l = src.getLineAndCharacterOfPosition(n.getStart(src)).line;
    if (ANNOTATED(lines[l] ?? "") || ANNOTATED(lines[l - 1] ?? "")) return true;
    for (let p = n; p && !ts.isSourceFile(p); p = p.parent) {
      if (leadingComments(p).some(ANNOTATED)) return true;
      if (isStatementLevel(p)) break;
    }
    return false;
  };
  const visit = (n) => {
    let pattern = null;
    if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const t = n.getText(src);
      pattern = t.slice(1, t.lastIndexOf("/"));
    } else if ((ts.isNewExpression(n) || ts.isCallExpression(n)) && ts.isIdentifier(n.expression) && n.expression.text === "RegExp") {
      const a = n.arguments?.[0];
      if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) pattern = a.text;
    }
    if (pattern !== null && isNaturalLanguagePattern(pattern) && !covered(n)) found.push(src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1);
    ts.forEachChild(n, visit);
  };
  visit(src);
  return found;
}

const violations = new Map();
for (const d of DIRS)
  for (const f of walk(join(ROOT, d))) {
    const hits = scanFile(f);
    if (hits.length) violations.set(relative(ROOT, f).split("\\").join("/"), hits);
  }

if (UPDATE) {
  const out = Object.fromEntries([...violations.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, h]) => [f, h.length]));
  writeFileSync(BASELINE, JSON.stringify(out, null, 2) + "\n");
  console.log(`已写入基线：${relative(ROOT, BASELINE) || BASELINE}（${Object.keys(out).length} 个文件，${Object.values(out).reduce((a, b) => a + b, 0)} 处）`);
  process.exit(0);
}

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
const over = [];
const under = [];
for (const [f, hits] of violations) if (hits.length > (baseline[f] ?? 0)) over.push([f, hits]);
for (const [f, n] of Object.entries(baseline)) if ((violations.get(f)?.length ?? 0) < n) under.push([f, n, violations.get(f)?.length ?? 0]);

if (under.length) {
  console.log(`这些文件里没写明去向的自然语言正则比基线少了（可以收紧基线：npm run lint -- --update）：`);
  for (const [f, n, now] of under) console.log(`  ${f}：${n} → ${now}`);
}
if (over.length) {
  console.error(`按自然语言匹配的正则要写 i18n-ignore 注释，写明「快路」或「结构」以及「没命中」的后果（设计 1.2）。比基线多出来的文件：`);
  for (const [f, hits] of over) {
    console.error(`  ${f}（基线 ${baseline[f] ?? 0}，现在 ${hits.length}）`);
    for (const l of hits) console.error(`    ${f}:${l}`);
  }
  process.exit(1);
}
console.log(`lint-i18n-ignore：通过（基线内 ${[...violations.values()].reduce((a, h) => a + h.length, 0)} 处待各工作包处理）`);
