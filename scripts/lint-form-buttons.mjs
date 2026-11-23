#!/usr/bin/env node
// 表单按钮约束（第 1 期不妥协整改 A3）。<Button> 默认 type="button"（src/components/ui/button.tsx），
// 原生 <button> 默认却是 submit；两者混用时表单里随手放的按钮会被点击或回车误触发提交，
// 而真正的提交按钮漏写 type 又会让回车、点击都不提交。扫 src 下所有 .tsx：
//
//   1. 原生 <button> 必须写 type（同 eslint react/button-has-type）。
//   2. <Button type="button"> 是多余的（默认就是），不写——保持「看到 type 就是 submit / reset」。
//   3. 每个 <form> 在它被渲染的每种情况下都要有关联的提交按钮（HTML 回车隐式提交点的是表单的第一个提交按钮，
//      多个输入框时没有提交按钮回车就不提交）。提交按钮 = 显式 type="submit" 的元素，或白名单组件 SUBMIT_COMPONENTS
//      （组件自己把它渲染成 type="submit"）。关联方式：
//        a. 在表单里面；
//        b. 同一文件里 form={…} 与表单的 id={…} 写法相同；
//      并且静态判定「渲染表单时一定渲染它」：从提交按钮往上到所在函数（在表单里面的到表单为止）经过的条件
//      （a ? b : c、a && b、a || b、if）都必须也是表单自己的条件（同一个条件、同一个分支）——表单里面的提交按钮不能再带条件；
//      三元两个分支里都有提交按钮的，这个条件不算。
//        c. 跨文件：表单的 id 是组件的 prop（id={id}）时，在 <form> 上方写「form-submit: external 理由」，
//           lint 交叉校验——所有用到这个组件的地方都传了 id，且同一文件里有 type="submit" form={同一个值} 的按钮。
//      确实不需要提交按钮的（例如单个搜索框回车提交），在 <form> 上方 3 行内写「form-submit: 理由」（理由必填）；
//      提交按钮有意只在某些条件下渲染的（例如只读时没有保存），写「form-submit: only-if 条件[, 条件] — 理由」，
//      声明的条件当作表单这边也有，其余照常检查。lint 输出列出全部豁免与数量。
//
// 用法：node scripts/lint-form-buttons.mjs [--root DIR]；失败时逐条列出并以 1 退出。
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 自己把某个属性渲染成 type="submit" 的组件（白名单：组件名 → 提交属性，写明出处） */
export const SUBMIT_COMPONENTS = {
  // src/features/onboarding/Chips.tsx：传 form 时渲染 <button type="submit" form={form}>
  Chip: "form",
  // src/features/connections/memory/MemoryDrawer.tsx：底栏「保存」渲染成 <Button type="submit" form={form}>
  MemoryDrawerFooter: "form",
};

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
/** 属性值：字符串字面量取文本；表达式取 {源码}（{formId} → "{formId}"）；没写返回 undefined */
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
const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n);
const fnOf = (n) => {
  for (let p = n.parent; p; p = p.parent) if (isFn(p)) return p;
  return null;
};
const within = (n, anc) => {
  for (let p = n; p; p = p.parent) if (p === anc) return true;
  return false;
};

/** 是不是提交按钮：显式 type="submit"，或白名单组件带了它的提交属性 */
function isSubmit(n) {
  if (valueOf(attrOf(n, "type")) === "submit") return true;
  const prop = SUBMIT_COMPONENTS[n.tagName.getText()];
  return !!prop && valueOf(attrOf(n, prop)) !== undefined;
}
/** 提交按钮关联的表单 id（form= 的值；白名单组件取它的提交属性）；没写为 undefined */
function formRef(n) {
  const prop = SUBMIT_COMPONENTS[n.tagName.getText()];
  return valueOf(attrOf(n, "form")) ?? (prop ? valueOf(attrOf(n, prop)) : undefined);
}

/** 条件规范化成「表达式源码=真假」：去掉括号与外层的 !（!a 为真 = a 为假），三元 / && / || / if 写法一致 */
function canon(expr, val) {
  let e = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(e)) e = e.expression;
    else if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) (e = e.operand), (val = !val);
    else break;
  }
  return `${e.getText().replace(/\s+/g, " ")}=${val}`;
}

/**
 * 从 node 往上到 stop（或所在函数）为止经过的条件（规范化后的「表达式=真假」）。
 * covered(cond, branch) 为真时这个条件不算（三元另一个分支里也有提交按钮）。
 */
function conditions(node, stop, covered = () => false) {
  const out = [];
  let child = node;
  for (let p = node.parent; p && p !== stop && !isFn(p); child = p, p = p.parent) {
    if (ts.isConditionalExpression(p) && child !== p.condition) {
      const branch = child === p.whenTrue ? "T" : "F";
      if (!covered(p, branch)) out.push(canon(p.condition, branch === "T"));
    } else if (ts.isBinaryExpression(p) && child === p.right) {
      const op = p.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) out.push(canon(p.left, true));
      else if (op === ts.SyntaxKind.BarBarToken) out.push(canon(p.left, false));
    } else if (ts.isIfStatement(p) && child !== p.expression) {
      out.push(canon(p.expression, child === p.thenStatement));
    }
  }
  return out;
}

/** 「only-if a, !b」里声明的条件，规范化成同一形式 */
function declaredConditions(list) {
  return list
    .split(/[,，]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const f = ts.createSourceFile("c.ts", `(${x});`, ts.ScriptTarget.Latest, true);
      const st = f.statements[0];
      return st && ts.isExpressionStatement(st) ? canon(st.expression, true) : `?${x}`;
    });
}

const EXEMPT_RE = /form-submit:\s*(.*)$/;
/**
 * <form> 上方 3 行内的「form-submit:」注释，三种：
 *   form-submit: 理由                      整个表单不要提交按钮（豁免）
 *   form-submit: external 理由             提交按钮在使用这个组件的文件里（交叉校验）
 *   form-submit: only-if 条件[, 条件] — 理由   提交按钮只在这些条件下渲染（例如只读时没有保存），其余情况照常检查
 * 返回 { kind, reason, only? }；没有返回 null
 */
function exemptionOf(lines, line) {
  for (const l of lines.slice(Math.max(0, line - 4), line - 1)) {
    const m = EXEMPT_RE.exec(l);
    if (!m) continue;
    const text = m[1].replace(/\s*\*\/\s*\}?\s*$/, "").trim();
    if (/^external\b/.test(text)) return { kind: "external", reason: text.replace(/^external\b\s*[—:：-]?\s*/, "").trim() };
    const only = /^only-if\s+(.+?)\s+[—–-]{1,2}\s+(.*)$/.exec(text);
    if (only) return { kind: "only-if", only: declaredConditions(only[1]), conds: only[1].trim(), reason: only[2].trim() };
    if (/^only-if\b/.test(text)) return { kind: "only-if", only: [], conds: "", reason: "" };
    return { kind: "exempt", reason: text };
  }
  return null;
}

/**
 * 检查一个文件：{ problems: [{ line, message }], exemptions: [{ line, reason }], externals: [{ line, component, prop, reason }] }。
 * externals 由 analyzeTree 交叉校验（单独调用时只检查格式）。
 */
export function analyzeSource(text, fileName = "x.tsx") {
  const src = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split("\n");
  const problems = [], exemptions = [], externals = [];
  const lineOf = (n) => src.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const forms = [], submits = [];
  const visit = (n) => {
    if (isTag(n)) {
      const tag = n.tagName.getText();
      const type = valueOf(attrOf(n, "type"));
      if (tag === "button" && type === undefined) problems.push({ line: lineOf(n), message: "原生 <button> 要写 type（button / submit / reset）" });
      if (tag === "Button" && type === "button" && !attrOf(n, "asChild")) problems.push({ line: lineOf(n), message: '<Button> 默认就是 type="button"，不要再写' });
      if (isSubmit(n)) submits.push(n);
      if (tag === "form") forms.push(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  for (const open of forms) {
    const el = ts.isJsxOpeningElement(open) ? open.parent : open;
    const line = lineOf(open);
    const id = valueOf(attrOf(open, "id"));
    const ex = exemptionOf(lines, line);
    if (ex && (ex.reason.length < 4 || (ex.kind === "only-if" && !ex.only.length))) {
      problems.push({ line, message: ex.kind === "only-if" ? "「form-submit: only-if 条件 — 理由」：条件和理由都要写" : "「form-submit:」豁免要写明理由" });
      continue;
    }
    if (ex && ex.kind !== "only-if") {
      if (ex.kind === "external") {
        const fn = fnOf(open);
        const component = fn && ts.isFunctionDeclaration(fn) && fn.name ? fn.name.getText() : null;
        const prop = id && /^\{[A-Za-z_$][\w$]*\}$/.test(id) ? id.slice(1, -1) : null;
        if (!component || !prop) problems.push({ line, message: "「form-submit: external」只用于组件里 id 来自 prop 的表单（<form id={id}>）" });
        else externals.push({ line, component, prop, reason: ex.reason });
      } else exemptions.push({ line, reason: ex.reason });
      continue;
    }
    // 关联到这个表单的提交按钮：里面的（没写 form= 或 form= 就是它），或 form= 等于这个表单的 id
    const linked = submits.filter((s) => (within(s, el) ? formRef(s) === undefined || formRef(s) === id : id !== undefined && formRef(s) === id));
    if (!linked.length) {
      problems.push({ line, message: '<form> 没有提交按钮：放 type="submit" 的按钮（表单里，或 form={id} 关联）；确实不需要时在上方写「form-submit: 理由」' });
      continue;
    }
    const formConds = new Set(conditions(open, null));
    // only-if：声明的条件当作表单这边也有（提交按钮只在这些条件下渲染是有意的），记进豁免清单
    if (ex) {
      for (const c of ex.only) formConds.add(c);
      exemptions.push({ line, reason: `only-if ${ex.conds}：${ex.reason}` });
    }
    const covered = (cond, branch) => linked.some((o) => within(o, branch === "T" ? cond.whenFalse : cond.whenTrue));
    const guaranteed = linked.some((s) => {
      const inside = within(s, el);
      if (!inside && fnOf(s) !== fnOf(open)) return false;
      const conds = conditions(s, inside ? el : null, covered);
      return conds.every((c) => formConds.has(c));
    });
    if (!guaranteed && process.env.LINT_FORM_DEBUG)
      console.error(fileName, line, "form:", [...formConds], "submits:", linked.map((x) => [lineOf(x), fnOf(x) === fnOf(open), conditions(x, within(x, el) ? el : null, covered)]));
    if (!guaranteed)
      problems.push({ line, message: "<form> 不是每种情况都有提交按钮：提交按钮带着表单没有的条件（或在别的函数里），渲染表单时它可能不在；让两者同条件渲染，或写「form-submit: 理由」" });
  }
  return { problems, exemptions, externals };
}

/** 单文件：只返回问题 */
export const checkSource = (text, fileName) => analyzeSource(text, fileName).problems;

/** 全仓：逐文件检查 + 跨文件 external 交叉校验。返回 { problems, exemptions } */
export function analyzeTree(root) {
  const files = walk(join(root, "src")).map((f) => ({ f, rel: relative(root, f), text: readFileSync(f, "utf8") }));
  const problems = [], exemptions = [], externals = [];
  for (const { rel, text, f } of files) {
    const r = analyzeSource(text, f);
    for (const p of r.problems) problems.push({ file: rel, ...p });
    for (const e of r.exemptions) exemptions.push({ file: rel, ...e });
    for (const e of r.externals) externals.push({ file: rel, ...e });
  }
  for (const ext of externals) {
    let uses = 0;
    for (const { rel, text, f } of files) {
      if (!text.includes(`<${ext.component}`)) continue;
      const src = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const subs = [], here = [];
      const v = (n) => {
        if (isTag(n)) {
          if (n.tagName.getText() === ext.component) here.push(n);
          if (isSubmit(n)) subs.push(n);
        }
        ts.forEachChild(n, v);
      };
      v(src);
      for (const u of here) {
        uses++;
        const val = valueOf(attrOf(u, ext.prop));
        const line = src.getLineAndCharacterOfPosition(u.getStart()).line + 1;
        if (val === undefined) problems.push({ file: rel, line, message: `<${ext.component}> 的表单由使用方提交（${ext.file}:${ext.line}）：要传 ${ext.prop}` });
        else if (!subs.some((s) => formRef(s) === val)) problems.push({ file: rel, line, message: `<${ext.component} ${ext.prop}=${val}> 没有对应的提交按钮：同一文件里放 type="submit" form=${val}` });
      }
    }
    if (!uses) problems.push({ file: ext.file, line: ext.line, message: `「form-submit: external」：没有地方用到 <${ext.component}>，交叉校验落空` });
    exemptions.push({ file: ext.file, line: ext.line, reason: `external（交叉校验 ${uses} 处使用）${ext.reason}` });
  }
  return { problems, exemptions };
}
export const checkTree = (root) => analyzeTree(root).problems;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--root");
  const root = resolve(i >= 0 ? args[i + 1] : join(HERE, ".."));
  const { problems, exemptions } = analyzeTree(root);
  for (const p of problems) console.error(`${p.file}:${p.line}  ${p.message}`);
  console.log(`lint-form-buttons：豁免 ${exemptions.length} 处`);
  for (const e of exemptions) console.log(`  ${e.file}:${e.line}  ${e.reason}`);
  if (problems.length) {
    console.error(`\nlint-form-buttons：${problems.length} 处问题`);
    process.exit(1);
  }
  console.log("lint-form-buttons：通过");
}
