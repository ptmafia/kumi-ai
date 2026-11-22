/**
 * 表单按钮（第 1 期不妥协整改 A3）：<Button> 默认 type="button"，提交按钮显式 type="submit"，
 * scripts/lint-form-buttons.mjs 防回退。点击行为在 jsdom 里真实点；回车隐式提交 jsdom 不实现，
 * 由 lint 规则 3（每个表单都有关联的提交按钮，HTML 回车点的就是它）保证，并在浏览器走查里抽查。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "../src/components/ui/button.tsx";
// @ts-expect-error 纯 JS 脚本，没有类型声明
import { checkSource, checkTree } from "../scripts/lint-form-buttons.mjs";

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
  assert.deepEqual(msgs(`const a = <><form id={fid} onSubmit={f}><Input /></form><Chip form={fid} label="go" /></>;`), [], "自己的组件传 form= 即提交按钮");
  assert.deepEqual(msgs(`const a = (\n  // form-submit: 单个搜索框回车提交\n  <form onSubmit={f}><Input /></form>\n);`), []);
});

test("the whole src tree passes the form button lint", () => {
  assert.deepEqual(checkTree(ROOT), []);
});
