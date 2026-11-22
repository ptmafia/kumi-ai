#!/usr/bin/env node
// 表单按钮约束（第 1 期不妥协整改 A3）。<Button> 默认 type="button"（src/components/ui/button.tsx），
// 原生 <button> 默认却是 submit；两者混用时表单里随手放的按钮会被点击或回车误触发提交，
// 而真正的提交按钮漏写 type 又会让回车、点击都不提交。扫 src 下所有 .tsx：
//
//   1. 原生 <button> 必须写 type（同 eslint react/button-has-type）。
//   2. <Button type="button"> 是多余的（默认就是），不写——保持「看到 type 就是 submit / reset」。
//   3. 每个 <form> 必须有提交按钮：表单里有 type="submit" 的元素；或同一文件里有
//      type="submit" 且 form={…} 与这个表单的 id={…} 写法相同的元素（自己的组件只看 form=，
//      由组件把它渲染成提交按钮）；或 <form> 前 3 行内有
//      「form-submit:」注释写明提交按钮在哪、为什么没有（例如在别的文件里用 form= 关联、
//      单个搜索框回车提交）。HTML 的回车隐式提交点的是表单的第一个提交按钮，多个输入框时没有提交按钮回车就不提交。
//
// 用法：node scripts/lint-form-buttons.mjs [--root DIR]；失败时逐条列出并以 1 退出。
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const HERE = dirname(fileURLToPath(import.meta.url));

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

const isTag = (n) => ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n);
const attrOf = (n, name) => n.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === name);
/** 属性值：字符串字面量取文本；表达式取源码（{formId} → "formId"）；没写返回 undefined */
function valueOf(a) {
  if (!a) return undefined;
  if (!a.initializer) return "";
  if (ts.isStringLiteral(a.initializer)) return a.initializer.text;
  if (ts.isJsxExpression(a.initializer) && a.initializer.expression) {
    const e = a.initializer.expression;
    return ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ? e.text : `{${e.getText()}}`;
  }
  return a.initializer.getText();
}

/** 检查一个文件的源码，返回问题列表 [{ line, message }] */
export function checkSource(text, fileName = "x.tsx") {
  const src = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split("\n");
  const problems = [];
  const lineOf = (n) => src.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const forms = [];
  const externalSubmits = new Set(); // type="submit" 元素的 form= 值
  const visit = (n) => {
    if (isTag(n)) {
      const tag = n.tagName.getText();
      const type = valueOf(attrOf(n, "type"));
      if (tag === "button" && type === undefined) problems.push({ line: lineOf(n), message: "原生 <button> 要写 type（button / submit / reset）" });
      if (tag === "Button" && type === "button" && !attrOf(n, "asChild")) problems.push({ line: lineOf(n), message: '<Button> 默认就是 type="button"，不要再写' });
      // 原生按钮 / <Button> / <input> 要 type="submit" 才算；自己的组件（如上手的 Chip）传 form= 即表示它是那个表单的提交按钮
      const native = tag === "button" || tag === "Button" || tag === "input";
      if (native ? type === "submit" : true) {
        const f = valueOf(attrOf(n, "form"));
        if (f !== undefined) externalSubmits.add(f);
      }
      if (tag === "form") forms.push(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  for (const open of forms) {
    const el = ts.isJsxOpeningElement(open) ? open.parent : open;
    let inside = false;
    const scan = (m) => {
      if (inside) return;
      if (isTag(m) && m !== open && valueOf(attrOf(m, "type")) === "submit" && valueOf(attrOf(m, "form")) === undefined) inside = true;
      ts.forEachChild(m, scan);
    };
    ts.forEachChild(el, scan);
    if (inside) continue;
    const id = valueOf(attrOf(open, "id"));
    if (id !== undefined && externalSubmits.has(id)) continue;
    const line = lineOf(open);
    if (lines.slice(Math.max(0, line - 4), line - 1).some((l) => l.includes("form-submit:"))) continue;
    problems.push({ line, message: '<form> 没有提交按钮：表单里放 type="submit" 的按钮，或用 form={id} 关联；确实不需要时在上方写「form-submit:」注释说明' });
  }
  return problems;
}

export function checkTree(root) {
  const out = [];
  for (const f of walk(join(root, "src"))) {
    for (const p of checkSource(readFileSync(f, "utf8"), f)) out.push({ file: relative(root, f), ...p });
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--root");
  const root = resolve(i >= 0 ? args[i + 1] : join(HERE, ".."));
  const problems = checkTree(root);
  for (const p of problems) console.error(`${p.file}:${p.line}  ${p.message}`);
  if (problems.length) {
    console.error(`\nlint-form-buttons：${problems.length} 处问题`);
    process.exit(1);
  }
  console.log("lint-form-buttons：通过");
}
