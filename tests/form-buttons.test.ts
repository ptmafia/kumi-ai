/**
 * 表单按钮（第 1 期不妥协整改 A3）：<Button> 默认 type="button"，提交按钮显式 type="submit"，
 * scripts/lint-form-buttons.mjs 防回退。点击行为在 jsdom 里真实点；回车隐式提交 jsdom 不实现，
 * 由 lint 规则 3（每个表单都有关联的提交按钮，HTML 回车点的就是它）保证，并在浏览器走查里抽查。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "../src/components/ui/button.tsx";
// @ts-expect-error 纯 JS 脚本，没有类型声明
import { analyzeSource, analyzeTree, checkSource } from "../scripts/lint-form-buttons.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("Button renders type=button by default, keeps explicit submit, adds nothing under asChild", () => {
  assert.match(renderToStaticMarkup(h(Button, null, "x")), /^<button[^>]*type="button"/);
  assert.match(renderToStaticMarkup(h(Button, { type: "submit" }, "x")), /type="submit"/);
  const link = renderToStaticMarkup(h(Button, { asChild: true }, h("a", { href: "#a" }, "x")));
  assert.match(link, /^<a /);
  assert.doesNotMatch(link, /type=/);
});

test("clicking a default Button inside a form does not submit; the submit Button does", async () => {
  const dom = new JSDOM("<!doctype html><div id=root></div>", { url: "http://localhost/" });
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT };
  g.window = dom.window;
  g.document = dom.window.document;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    const { createRoot } = await import("react-dom/client");
    let submits = 0;
    let other = 0;
    const root = createRoot(dom.window.document.getElementById("root")!);
    await act(async () => {
      root.render(
        h(
          "form",
          { onSubmit: (e: Event) => (e.preventDefault(), submits++) },
          h("input", { name: "a" }),
          h("input", { name: "b" }),
          h(Button, { onClick: () => other++, id: "other" }, "show"),
          h(Button, { type: "submit", id: "submit" }, "save"),
        ),
      );
    });
    const doc = dom.window.document;
    await act(async () => (doc.querySelector("#other") as HTMLButtonElement).click());
    assert.equal(other, 1);
    assert.equal(submits, 0, "普通按钮不提交");
    await act(async () => (doc.querySelector("#submit") as HTMLButtonElement).click());
    assert.equal(submits, 1, "提交按钮提交一次");
    // 回车隐式提交点的是表单的「默认按钮」（第一个提交按钮）：现在就是显式的那个
    const form = doc.querySelector("form")!;
    const firstSubmit = [...form.elements].find((el) => (el as HTMLButtonElement).type === "submit");
    assert.equal(firstSubmit, doc.querySelector("#submit"));
    await act(async () => root.unmount());
  } finally {
    Object.assign(g, saved);
    dom.window.close();
  }
});

test("lint rule: native button needs type, redundant type=button is flagged, every form has a submit", () => {
  const msgs = (src: string) => (checkSource(src) as { message: string }[]).map((p) => p.message);
  assert.equal(msgs(`const a = <button onClick={f}>x</button>;`).length, 1);
  assert.deepEqual(msgs(`const a = <button type="button" onClick={f}>x</button>;`), []);
  assert.equal(msgs(`const a = <Button type="button">x</Button>;`).length, 1);
  assert.equal(msgs(`const a = <form onSubmit={f}><Input /><Button>save</Button></form>;`).length, 1, "只有默认按钮的表单");
  assert.deepEqual(msgs(`const a = <form onSubmit={f}><Input /><Button type="submit">save</Button></form>;`), []);
  assert.deepEqual(msgs(`const a = <><form id={fid} onSubmit={f}><Input /></form><Button type="submit" form={fid}>save</Button></>;`), []);
  assert.equal(msgs(`const a = <><form id={fid} onSubmit={f}><Input /></form><Button form={fid}>save</Button></>;`).length, 1, "form= 关联但没写 submit");
  assert.equal(msgs(`const a = <><form id="a" onSubmit={f}><Input /></form><Button type="submit" form="b">save</Button></>;`).length, 1, "id 对不上");
  // 提交按钮只认显式 type="submit" 或白名单组件（Chip 传 form）；别的组件光传 form= 不算
  assert.deepEqual(msgs(`const a = <><form id={fid} onSubmit={f}><Input /></form><Chip form={fid} label="go" /></>;`), [], "白名单组件 Chip");
  assert.equal(msgs(`const a = <><form id={fid} onSubmit={f}><Input /></form><SaveBar form={fid} /></>;`).length, 1, "非白名单组件只传 form=");
  assert.deepEqual(msgs(`const a = <><form id={fid} onSubmit={f}><Input /></form><SaveBar type="submit" form={fid} /></>;`), [], "组件显式 type=submit");
});

test("lint rule 3: every branch that renders a form has its submit", () => {
  const msgs = (src: string) => (checkSource(src) as { message: string }[]).map((p) => p.message);
  // 表单里的提交按钮再带条件：有时没有
  assert.equal(msgs(`const a = <form onSubmit={f}><Input />{canEdit && <Button type="submit">s</Button>}</form>;`).length, 1);
  // 三元两个分支都有提交按钮：不算条件
  assert.deepEqual(msgs(`const a = <form onSubmit={f}><Input />{busy ? <Button type="submit">…</Button> : <Button type="submit">s</Button>}</form>;`), []);
  // 外面的提交按钮带着表单没有的条件
  assert.equal(msgs(`const a = <><form id="x" onSubmit={f}><Input /></form>{readOnly ? <Button>关闭</Button> : <Button type="submit" form="x">s</Button>}</>;`).length, 1);
  // 同一个条件（三元 / && / ! 写法不同也认）：表单和提交按钮一起出现
  assert.deepEqual(msgs(`const a = <>{open && <form id="x" onSubmit={f}><Input /></form>}{open ? <Button type="submit" form="x">s</Button> : null}</>;`), []);
  assert.deepEqual(msgs(`const a = <>{!readOnly && <form id="x" onSubmit={f}><Input /></form>}{readOnly ? null : <Button type="submit" form="x">s</Button>}</>;`), []);
  // 别的函数里的提交按钮：静态判定不了
  assert.equal(msgs(`function Bar() { return <Button type="submit" form="x">s</Button>; }\nconst a = <form id="x" onSubmit={f}><Input /></form>;`).length, 1);
  // only-if：有意只在某些条件下有提交按钮
  const only = `const a = <>{/* form-submit: only-if !readOnly — 只读时不能保存 */}\n<form id="x" onSubmit={f}><Input /></form>{readOnly ? <Button>关闭</Button> : <Button type="submit" form="x">s</Button>}</>;`;
  assert.deepEqual(msgs(only), []);
  assert.equal(msgs(only.replace("only-if !readOnly", "only-if !busy")).length, 1, "声明的条件对不上");
  assert.equal((analyzeSource(only) as { exemptions: unknown[] }).exemptions.length, 1, "only-if 记进豁免清单");
  // 豁免必须带理由
  assert.equal(msgs(`const a = (\n  // form-submit:\n  <form onSubmit={f}><Input /></form>\n);`).length, 1);
  assert.equal(msgs(`const a = (\n  // form-submit: only-if open\n  <form onSubmit={f}><Input /></form>\n);`).length, 1, "only-if 缺理由");
  const ex = analyzeSource(`const a = (\n  // form-submit: 单个搜索框回车提交\n  <form onSubmit={f}><Input /></form>\n);`) as { problems: unknown[]; exemptions: { reason: string }[] };
  assert.deepEqual(ex.problems, []);
  assert.deepEqual(ex.exemptions.map((e) => e.reason), ["单个搜索框回车提交"]);
});

test("lint rule 3: cross-file submit is declared on the form and cross-checked at every use", () => {
  const root = mkdtempSync(join(tmpdir(), "lint-form-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/Details.tsx"), `export function DetailsForm({ id }: { id: string }) {\n  // form-submit: external 提交按钮在使用方\n  return <form id={id} onSubmit={f}><Input /></form>;\n}\n`);
    writeFileSync(join(root, "src/Good.tsx"), `const a = <><DetailsForm id="d1" /><Button type="submit" form="d1">保存</Button></>;\n`);
    let r = analyzeTree(root) as { problems: { file: string }[]; exemptions: { reason: string }[] };
    assert.deepEqual(r.problems, []);
    assert.match(r.exemptions[0].reason, /external（交叉校验 1 处使用）/);
    writeFileSync(join(root, "src/Bad.tsx"), `const a = <><DetailsForm id="d2" /><Button type="submit" form="d1">保存</Button></>;\nconst b = <DetailsForm />;\n`);
    r = analyzeTree(root) as { problems: { file: string }[]; exemptions: { reason: string }[] };
    assert.deepEqual(r.problems.map((p) => p.file), ["src/Bad.tsx", "src/Bad.tsx"], "id 对不上的按钮、没传 id 的使用都拦");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the whole src tree passes the form button lint", () => {
  const r = analyzeTree(ROOT) as { problems: unknown[]; exemptions: { reason: string }[] };
  assert.deepEqual(r.problems, []);
  // 豁免都带理由（列表由 npm run lint 输出）
  for (const e of r.exemptions) assert.ok(e.reason.length >= 4, e.reason);
});
