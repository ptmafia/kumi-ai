/**
 * 回答上方的「用到：」一行与来源面板（单一主助手设计 §3.2「出处」、§4.2；效果图 03a / 03b；计划 S1-2）：
 *   - 折叠：同类不超过 2 个逐个显示，多于 2 个折叠成「本体·3 个」；顺序本体 → 资产 → 记忆；
 *   - 一行：「用到：」+ 标签 +「来源」按钮（收起时）；没有出处时整行不显示；
 *   - 面板：本体写名称、版本、用到的指标 / 对象，右侧「打开」；资产写怎么用到的；记忆写「只对你生效」，右侧「管理」；
 *   - 事件 reducer：sources_used 整体覆盖这次运行的出处，新发送一条时清掉。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { sourceChips, parseSources } = await import("../shared/sources.ts");
const { SourcesLine, SourcesPanel, chipLabel, chipVersion, sourceDetail } = await import("../src/features/conversation/SourcesLine.tsx");
const { liveReducer, initialLive } = await import("../src/features/conversation/runState.ts");
type SourceRef = import("../shared/sources.ts").SourceRef;

const onto = (n: number, extra: Partial<SourceRef> = {}): SourceRef => ({ kind: "ontology", id: `o${n}`, name: `本体${n}`, version: n, layer: "scenario", ...extra });
const asset: SourceRef = { kind: "asset", id: "a1", name: "双11复盘", assetKind: "page", detail: ["read"] };
const mem: SourceRef = { kind: "memory", id: "m1", name: "你偏好先给结论", detail: ["profile"] };

test("折叠：同类不超过 2 个逐个显示，多于 2 个折叠成「本体·N 个」；顺序本体 → 资产 → 记忆", () => {
  const two = sourceChips([mem, asset, onto(1), onto(2)]);
  assert.deepEqual(two.map((c) => [c.kind, c.folded, c.items.length]), [["ontology", false, 1], ["ontology", false, 1], ["asset", false, 1], ["memory", false, 1]]);
  assert.deepEqual(two.map(chipLabel), ["本体·本体1", "本体·本体2", "资产·双11复盘", "记忆·你偏好先给结论"]);
  const three = sourceChips([onto(1), onto(2), onto(3), asset]);
  assert.equal(three.length, 2);
  assert.equal(chipLabel(three[0]), "本体·3 个");
  // 单个本体标签带版本号（UX 审查 #25）；折叠的、资产、记忆不带
  assert.deepEqual(two.map(chipVersion), ["v1", "v2", null, null]);
  assert.equal(chipVersion(three[0]), null);
  assert.equal(three[0].items.length, 3);
});

test("parseSources：事件 { items } 与数组都认，坏数据丢掉", () => {
  assert.equal(parseSources({ items: [onto(1), { kind: "x", id: "1", name: "n" }, null] }).length, 1);
  assert.equal(parseSources([asset, mem]).length, 2);
  assert.deepEqual(parseSources("bad"), []);
});

test("一行：「用到：」+ 标签 +「来源」；没有出处时不显示；展开时「收起来源」与面板", () => {
  assert.equal(renderToStaticMarkup(h(SourcesLine, { sources: [] })), "");
  assert.equal(renderToStaticMarkup(h(SourcesLine, { sources: undefined })), "");
  const closed = renderToStaticMarkup(h(SourcesLine, { sources: [onto(3, { name: "DTC 投放" }), asset, mem] }));
  assert.match(closed, /用到：.*本体·DTC 投放.*资产·双11复盘.*记忆·你偏好先给结论.*来源/s);
  assert.doesNotMatch(closed, /data-sources-panel/, "默认收起");
  assert.match(closed, /本体·DTC 投放<\/span><span[^>]*data-source-version[^>]*>v3</);
  // 「来源」按钮不在会换行的标签区里：和「用到：」同一行
  assert.match(closed, /<\/span><\/button><\/span><button[^>]*aria-expanded="false"/);
  assert.match(closed, /aria-expanded="false"/);
  const open = renderToStaticMarkup(h(SourcesLine, { sources: [onto(3, { name: "DTC 投放" }), asset, mem], defaultOpen: true }));
  assert.match(open, /收起来源/);
  assert.match(open, /data-sources-panel/);
});

test("面板：本体写名称、版本、用到的指标与对象 + 打开；资产写怎么用到 + 打开；记忆写只对你生效 + 管理", () => {
  const html = renderToStaticMarkup(h(SourcesPanel, { sources: [onto(3, { name: "DTC 投放", detail: ["metric:ROAS（平台口径）", "type:广告活动"] }), asset, mem], onOpen: () => {} }));
  assert.match(html, /本体 · DTC 投放.*v3.*指标：ROAS（平台口径）；对象：广告活动.*场景本体.*打开/s);
  assert.match(html, /资产 · 双11复盘.*读取了内容.*页面.*打开/s);
  assert.match(html, /记忆 · 你偏好先给结论.*只对你生效.*管理/s);
  assert.deepEqual(sourceDetail(onto(1, { layer: "core", detail: ["describe"] })), ["查看了定义", "公共本体"]);
  assert.equal(sourceDetail({ ...asset, detail: ["mention"] })[0], "你在消息里引用了它");
  assert.equal(sourceDetail({ ...asset, assetKind: "table", detail: ["query"] }).join("/"), "查询了数据/数据表");
});

test("事件 reducer：sources_used 整体覆盖这次运行的出处；新发送一条时清掉", () => {
  let s = initialLive([], null);
  s = liveReducer(s, { type: "sending", input: "hi" });
  s = liveReducer(s, { type: "sent", runId: "run_1", input: "hi" });
  const ev = (id: number, items: SourceRef[]) => liveReducer(s, { type: "event", epoch: s.epoch, event: { id, type: "sources_used", data: { items }, createdAt: 0 } });
  s = ev(1, [asset]);
  assert.deepEqual(s.liveSources, { runId: "run_1", items: [asset] });
  s = ev(2, [asset, onto(1)]);
  assert.equal(s.liveSources?.items.length, 2);
  s = liveReducer(s, { type: "sending", input: "again" });
  assert.equal(s.liveSources, null);
});

test("帮助中心（read_help）：标签「帮助中心·标题」排在最后；面板写引用了原文 + 打开；地址不是 http(s) 时不给打开", async () => {
  const { helpUrlOf } = await import("../src/features/conversation/SourcesLine.tsx");
  const page: SourceRef = { kind: "help", id: "https://help.example/zh/today/automations", name: "自动化", url: "https://help.example/zh/today/automations", detail: ["read"] };
  assert.equal(parseSources([page]).length, 1);
  const chips = sourceChips([page, asset]);
  assert.deepEqual(chips.map(chipLabel), ["资产·双11复盘", "帮助中心·自动化"]);
  const html = renderToStaticMarkup(h(SourcesPanel, { sources: [page], onOpen: () => {} }));
  assert.match(html, /帮助中心 · 自动化.*引用了帮助中心的原文.*打开/s);
  const bad = { ...page, url: "javascript:alert(1)" };
  assert.equal(helpUrlOf(bad), null);
  assert.doesNotMatch(renderToStaticMarkup(h(SourcesPanel, { sources: [bad], onOpen: () => {} })), /打开/);
});
