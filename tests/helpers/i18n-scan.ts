// 国际化静态扫描（tests/i18n.test.ts 与 scripts/i18n-report.ts 共用）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

export const ROOT = new URL("../..", import.meta.url).pathname;
const CJK = /[぀-ヿ㐀-鿿＀-￯]/;

/** 界面代码里允许出现未翻译中文的文件（理由写在旁边） */
export const SRC_EXEMPT = new Set<string>([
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
export type Found = { keys: Map<string, string>; optionalKeys: Map<string, string>; untranslated: string[]; dynamicFail: string[] };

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
          // 含中文的是必须翻译的源文案；不含中文的（"Skills"、"Agent"）也收集——字典里可以给出译文，缺了不算错
          if (CJK.test(k)) f.keys.set(k, rel);
          else if (TRANSLATE_CALLS.has(callee) && k.trim()) f.optionalKeys.set(k, rel);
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

export const found: Found = { keys: new Map(), optionalKeys: new Map(), untranslated: [], dynamicFail: [] };
for (const f of walk(join(ROOT, "src"))) scan(f, found, !SRC_EXEMPT.has(relative(ROOT, f)));
for (const f of walk(join(ROOT, "server"))) if (!/builtin-skills\.generated\.ts$/.test(f)) scan(f, found, false);
for (const f of walk(join(ROOT, "shared"))) if (!f.includes("/i18n/locales/")) scan(f, found, false);

