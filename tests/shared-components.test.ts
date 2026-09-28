import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Plug } from "lucide-react";
import { StatusPill } from "../src/components/StatusPill.tsx";
import { EmptyState } from "../src/components/EmptyState.tsx";
import { PageHeader } from "../src/components/PageHeader.tsx";
import { formatJson, JsonView } from "../src/components/JsonView.tsx";
import { AgentAvatar } from "../src/components/AgentAvatar.tsx";
import { Empty } from "../src/components/common.tsx";

test("StatusPill 三重编码：同时有图标、文字和状态底色", () => {
  const html = renderToStaticMarkup(h(StatusPill, { tone: "err" }, "连接失败"));
  assert.match(html, /<svg/);
  assert.match(html, /连接失败/);
  assert.match(html, /bg-err-bg/);
});

test("StatusPill icon=null 时不渲染图标（给纯计数类标签用）", () => {
  assert.doesNotMatch(renderToStaticMarkup(h(StatusPill, { tone: "info", icon: null }, "6 / 12")), /<svg/);
});

test("StatusPill 可以指定图标", () => {
  const html = renderToStaticMarkup(h(StatusPill, { tone: "neutral", icon: Plug }, "SSE"));
  assert.match(html, /lucide-plug/);
});

test("EmptyState 用衬线标题，带可选动作", () => {
  const html = renderToStaticMarkup(
    h(EmptyState, { title: "还没有资产", description: "说明", action: h("button", null, "去做") }),
  );
  assert.match(html, /<h3[^>]*font-serif[^>]*>还没有资产<\/h3>/);
  assert.match(html, /去做/);
});

test("PageHeader 标题为 h1 衬线体，描述与动作可选", () => {
  const html = renderToStaticMarkup(h(PageHeader, { title: "资产库", actions: h("button", null, "新建") }));
  assert.match(html, /<h1[^>]*font-serif[^>]*>资产库<\/h1>/);
  assert.match(html, /新建/);
});

test("formatJson：对象缩进；JSON 字符串会重新格式化；非 JSON 字符串原样返回", () => {
  assert.equal(formatJson({ a: 1 }), '{\n  "a": 1\n}');
  assert.equal(formatJson('{"a":1}'), '{\n  "a": 1\n}');
  assert.equal(formatJson("plain text"), "plain text");
  assert.equal(formatJson(undefined), "undefined");
});

test("formatJson 遇到循环引用不抛错", () => {
  const a: any = {};
  a.self = a;
  assert.equal(typeof formatJson(a), "string");
});

test("JsonView 按 UTF-8 字节数折叠：2000 个汉字是 6000 字节，超过 4 KB 就折叠并显示 6 KB", () => {
  const cjk = renderToStaticMarkup(h(JsonView, { value: "中".repeat(2000) }));
  assert.match(cjk, /内容较长（6 KB），点击展开/);
  assert.doesNotMatch(cjk, /<pre/);
  const ascii = renderToStaticMarkup(h(JsonView, { value: "a".repeat(3000) }));
  assert.match(ascii, /<pre/);
});

test("AgentAvatar 未知颜色回落到 blue", () => {
  assert.match(renderToStaticMarkup(h(AgentAvatar, { color: "pink" })), /bg-agent-blue-bg/);
  assert.match(renderToStaticMarkup(h(AgentAvatar, { color: "teal" })), /bg-agent-teal-bg/);
});

test("common.Empty 保持旧签名（title/description/children/compact）", () => {
  const html = renderToStaticMarkup(h(Empty, { title: "没有匹配", compact: true }, h("button", null, "清空")));
  assert.match(html, /没有匹配/);
  assert.match(html, /清空/);
});
