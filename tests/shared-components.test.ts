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

test("PreviewFrame：只嵌平台可信主机的 https 预览地址（object，不用 iframe）；其他地址不嵌入、给出原因", async () => {
  const { PreviewFrame, isPreviewUrl, setPreviewHosts } = await import("../src/components/PreviewFrame.tsx");
  setPreviewHosts(["preview.kumi.example"]);
  assert.equal(isPreviewUrl("https://8000-abc123.preview.kumi.example/"), true);
  assert.equal(isPreviewUrl("https://5173-abc.preview.kumi.example/path?q=1"), true);
  assert.equal(isPreviewUrl("http://8000-abc.preview.kumi.example/"), false);
  assert.equal(isPreviewUrl("https://evil.com/?x=.preview.kumi.example"), false);
  assert.equal(isPreviewUrl("https://preview.kumi.example.evil.com/"), false);
  assert.equal(isPreviewUrl("https://user:pw@8000-abc.preview.kumi.example/"), false);
  assert.equal(isPreviewUrl("javascript:alert(1)"), false);
  // 不再有写死的第三方预览域名：只认服务端下发的主机
  assert.equal(isPreviewUrl("https://8000-abc.e2b.app/"), false);
  const ok = renderToStaticMarkup(h(PreviewFrame, { url: "https://8000-abc.preview.kumi.example/", title: "站点" }));
  assert.match(ok, /<object[^>]*data="https:\/\/8000-abc\.preview\.kumi\.example\/"[^>]*type="text\/html"/);
  assert.doesNotMatch(ok, /<iframe/);
  const bad = renderToStaticMarkup(h(PreviewFrame, { url: "https://evil.com/", title: "x" }));
  assert.doesNotMatch(bad, /<object/);
  assert.match(bad, /不是可信的预览地址/);
  setPreviewHosts([]);
});

test("预览放行名单：用服务端下发的平台可信主机 settings.platformHosts（预览域名、执行服务主机、发布域名）；子域与本域都放行，其他不放行", async () => {
  const { isPreviewUrl, setPreviewHosts, previewHostsFrom } = await import("../src/components/PreviewFrame.tsx");
  const hosts = previewHostsFrom({ platformHosts: ["Preview.acme.com", "kumi-sandbox.acme.workers.dev", "apps.acme.com", "apps.acme.com", ""] });
  assert.deepEqual(hosts.sort(), ["apps.acme.com", "kumi-sandbox.acme.workers.dev", "preview.acme.com"]);
  assert.deepEqual(previewHostsFrom({}), []);
  setPreviewHosts(hosts);
  assert.equal(isPreviewUrl("https://8000-ws1-s1.preview.acme.com/"), true);
  assert.equal(isPreviewUrl("https://a-12345678-shop.apps.acme.com/"), true);
  assert.equal(isPreviewUrl("https://kumi-sandbox.acme.workers.dev/previews/x/8000/"), true);
  assert.equal(isPreviewUrl("https://acme.workers.dev/"), false);
  assert.equal(isPreviewUrl("https://evilpreview.acme.com/"), false);
  assert.equal(isPreviewUrl("http://8000-x.preview.acme.com/"), false);
  assert.equal(isPreviewUrl("https://8000-x.e2b.app/"), false, "没有写死的第三方预览域名");
  setPreviewHosts([]);
  assert.equal(isPreviewUrl("https://a-1-shop.apps.acme.com/"), false);
});
