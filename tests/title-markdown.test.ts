/** 走查 K-41：会话标题去掉 Markdown 符号（服务端生成标题、第一条输入当临时标题、前端显示都处理）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { plainTitle, provisionalTitle } from "../shared/session-title.ts";
import { sanitizeTitle } from "../server/engine/session-title.ts";

test("plainTitle：去掉行首 #、引用、列表符号，成对的 ** __ ` 与链接语法", () => {
  assert.equal(plainTitle("## 结论"), "结论");
  assert.equal(plainTitle("> **周报**汇总"), "周报汇总");
  assert.equal(plainTitle("- `metrics` 分析"), "metrics 分析");
  assert.equal(plainTitle("1. 看 [落地页](https://x.example) 数据"), "看 落地页 数据");
  assert.equal(plainTitle("__重点__ *斜体*"), "重点 斜体");
  assert.equal(plainTitle("C# 入门"), "C# 入门", "行中的 # 不动");
  assert.equal(plainTitle("2 * 3 = 6"), "2 * 3 = 6", "不成对的 * 不动");
});

test("sanitizeTitle：模型返回的 Markdown 标题去掉符号", () => {
  assert.equal(sanitizeTitle("## 结论\n\n转化率下降主要来自移动端"), "结论");
  assert.equal(sanitizeTitle("**落地页转化诊断**"), "落地页转化诊断");
});

test("provisionalTitle：第一条输入当临时标题时也去掉 Markdown", () => {
  assert.equal(provisionalTitle("# 帮我写周报"), "帮我写周报");
});

test("前端显示：已经存下来的带符号的名字也显示成纯文本", async () => {
  const { sessionDisplayName } = await import("../src/app/sessions.ts");
  assert.equal(sessionDisplayName({ name: "## 结论" } as any), "结论");
  assert.equal(sessionDisplayName({ name: "  " } as any), "  ");
});
