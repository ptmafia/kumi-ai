import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Field, Pick } from "../src/components/common.tsx";
import { Input } from "../src/components/ui/input.tsx";

// 标签点击聚焦靠的是 <label for> 与控件 id 相等。B4 把 Field 换成库组件后，
// 34 个调用点里只有 5 个手动传了 htmlFor，其余标签点击不再聚焦输入框。
function labelFor(html: string) {
  return /<label[^>]*\bfor="([^"]+)"/.exec(html)?.[1];
}

test("Field 未传 htmlFor 时自动把标签关联到唯一子控件", () => {
  const html = renderToStaticMarkup(
    h(Field, { label: "名称", children: h("input") }),
  );
  const id = labelFor(html);
  assert.ok(id, `label 缺少 for：${html}`);
  assert.match(html, new RegExp(`<input[^>]*\\bid="${id}"`));
});

test("Field 沿用子控件自带的 id，不覆盖", () => {
  const html = renderToStaticMarkup(
    h(Field, { label: "名称", children: h("input", { id: "own" }) }),
  );
  assert.equal(labelFor(html), "own");
});

test("Field 显式 htmlFor 优先，且不改动子控件", () => {
  const html = renderToStaticMarkup(
    h(Field, { label: "名称", htmlFor: "x", children: h("input", { id: "x" }) }),
  );
  assert.equal(labelFor(html), "x");
});

test("Field 的子节点是容器时不注入 id，也不留悬空的 for", () => {
  const html = renderToStaticMarkup(
    h(Field, { label: "颜色", children: h("div", null, h("button"), h("button")) }),
  );
  assert.equal(labelFor(html), undefined);
  assert.doesNotMatch(html, /<div[^>]*\bid=/);
});

// 上面用原生 <input> 只证明了 Field 自身的逻辑；真实调用点的子控件是库
// Input 和 Pick（Radix Select），id 能否透传到可聚焦元素上要单独证。
test("id 透传到库 Input 的原生 input 与 Pick 的 combobox", () => {
  const input = renderToStaticMarkup(
    h(Field, { label: "名称", children: h(Input) }),
  );
  assert.match(input, new RegExp(`<input[^>]*\\bid="${labelFor(input)}"`));

  const pick = renderToStaticMarkup(
    h(Field, {
      label: "状态",
      children: h(Pick, {
        label: "状态",
        value: "a",
        onChange: () => {},
        options: [{ value: "a", label: "A" }],
      }),
    }),
  );
  assert.match(
    pick,
    new RegExp(`<button[^>]*role="combobox"[^>]*\\bid="${labelFor(pick)}"|<button[^>]*\\bid="${labelFor(pick)}"[^>]*role="combobox"`),
  );
});
