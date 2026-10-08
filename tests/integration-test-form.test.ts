/**
 * K-11：系统集成的试调用按动作参数的 JSON Schema 生成表单（src/features/connections/integrations/testForm.ts）：
 * string / number / integer / boolean / enum / 简单数组成为表单控件，复杂类型保留 JSON 输入；
 * 标签用 description，必填标星；表单与 JSON 可互切；结果先说「成功 / 失败」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formFields, formFromInput, inputFromForm, initialForm, resultHeadline } from "../src/features/connections/integrations/testForm.ts";
import { IntegrationTestPanel } from "../src/features/connections/integrations/IntegrationActions.tsx";

const action = {
  name: "append_row",
  title: "追加行",
  description: "",
  method: "POST",
  path: "/sheets/{sheet}/rows",
  effect: "write",
  input: {
    type: "object",
    required: ["values"],
    properties: {
      sheet: { type: "string", description: "工作表名" },
      count: { type: "integer", description: "行数" },
      ratio: { type: "number" },
      dryRun: { type: "boolean", description: "只预览不写入" },
      mode: { type: "string", enum: ["append", "replace"], description: "写入方式" },
      values: { type: "array", items: { type: "string" }, description: "这一行的值" },
      nums: { type: "array", items: { type: "number" } },
      meta: { type: "object", description: "附加信息" },
      rows: { type: "array", items: { type: "object" } },
    },
  },
} as any;

test("formFields：控件类型按 schema 选，标签用 description，必填含路径参数", () => {
  const f = Object.fromEntries(formFields(action).map((x) => [x.name, x]));
  assert.equal(f.sheet.kind, "string");
  assert.equal(f.sheet.label, "工作表名");
  assert.equal(f.sheet.required, true, "路径参数必填");
  assert.equal(f.count.kind, "integer");
  assert.equal(f.ratio.kind, "number");
  assert.equal(f.ratio.label, "ratio", "没有 description 时用参数名");
  assert.equal(f.dryRun.kind, "boolean");
  assert.equal(f.mode.kind, "enum");
  assert.deepEqual(f.mode.options, ["append", "replace"]);
  assert.equal(f.values.kind, "list");
  assert.equal(f.values.required, true);
  assert.equal(f.nums.kind, "list");
  assert.equal(f.meta.kind, "json", "对象保留 JSON 输入");
  assert.equal(f.rows.kind, "json", "对象数组保留 JSON 输入");
});

test("inputFromForm：按类型转换，空的可选参数不传，必填缺了逐个报错", () => {
  const ok = inputFromForm(action, {
    sheet: "Sheet1",
    count: "3",
    ratio: "",
    dryRun: "true",
    mode: "replace",
    values: "a\nb\n\n",
    nums: "1\n2.5",
    meta: '{"by":"me"}',
    rows: "",
  });
  assert.deepEqual(ok, { ok: true, value: { sheet: "Sheet1", count: 3, dryRun: true, mode: "replace", values: ["a", "b"], nums: [1, 2.5], meta: { by: "me" } } });
  const bad = inputFromForm(action, { sheet: "", count: "1.5", values: "", meta: "{x" });
  assert.equal(bad.ok, false);
  const errors = (bad as any).errors;
  assert.equal(errors.sheet, "请填写这一项");
  assert.equal(errors.values, "请填写这一项");
  assert.equal(errors.count, "请输入整数");
  assert.match(errors.meta, /^不是有效的 JSON/);
});

test("表单与 JSON 互切：JSON → 表单再 → JSON 不丢值；不认识的键保留", () => {
  const input = { sheet: "S", count: 2, dryRun: false, values: ["x"], meta: { a: 1 }, extra: "keep" };
  const form = formFromInput(action, input);
  assert.equal(form.count, "2");
  assert.equal(form.dryRun, "false");
  assert.equal(form.values, "x");
  assert.equal(form.meta, '{\n  "a": 1\n}');
  const back = inputFromForm(action, form, input);
  assert.deepEqual(back, { ok: true, value: input });
});

test("initialForm：有 default 的填 default，必填 enum 取第一个，其余留空", () => {
  const f = initialForm({ ...action, input: { ...action.input, required: ["mode"], properties: { ...action.input.properties, count: { type: "integer", default: 10 } } } });
  assert.equal(f.mode, "append");
  assert.equal(f.count, "10");
  assert.equal(f.sheet, "");
});

test("resultHeadline：先说成功 / 失败，不写 HTTP 状态码给业务用户看", () => {
  assert.deepEqual(resultHeadline({ ok: true, status: 200, data: { values: [[1], [2], [3], [4]] } }), { tone: "ok", text: "成功" });
  assert.deepEqual(resultHeadline({ ok: true, status: 200, data: [1, 2] }), { tone: "ok", text: "成功，返回 2 条数据" });
  assert.deepEqual(resultHeadline({ ok: false, status: 401, data: null }), { tone: "err", text: "失败：凭据无效或已过期（401）" });
  assert.deepEqual(resultHeadline({ ok: false, status: 403, data: null }), { tone: "err", text: "失败：没有权限（403）" });
  assert.deepEqual(resultHeadline({ ok: false, status: 404, data: null }), { tone: "err", text: "失败：找不到（404）" });
  assert.deepEqual(resultHeadline({ ok: false, status: 500, data: null }), { tone: "err", text: "失败（500）" });
});

test("IntegrationTestPanel：默认是表单（必填标星），有「编辑 JSON」切换", () => {
  const resource = { id: "integration_1", kind: "integration", name: "Google Sheets", data: { actions: [action] } } as any;
  const html = renderToStaticMarkup(h(IntegrationTestPanel, { resource, canWrite: true }));
  assert.match(html, /工作表名/);
  assert.match(html, /这一行的值/);
  assert.match(html, /编辑 JSON/);
  assert.doesNotMatch(html, /参数（JSON）/);
});
