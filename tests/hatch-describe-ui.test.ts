// 孵化：模板对不上时，界面（docs/superpowers/specs/2026-10-25-h-design.md 第三节）：输入框在角色这一步把一句话交给孵化；
// 正在读那一句时有气泡与「Kumi 正在按你说的搭…」；确认卡按来源换主按钮；通用模板；接数据那一步多一块声明的来源；空白画布讲同一句话。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { describeText } = await import("../src/features/onboarding/model.ts");
const { HatchCard } = await import("../src/features/onboarding/HatchCard.tsx");
const { OnboardingNote } = await import("../src/features/onboarding/OnboardingNote.tsx");
const { OnboardingProvider } = await import("../src/features/onboarding/OnboardingContext.tsx");
const { HatchBoard } = await import("../src/features/hatch/HatchBoard.tsx");
const { sectionLine } = await import("../src/features/hatch/model.ts");
const { GENERIC_TEMPLATE, ROLE_TEMPLATES, hatchCells } = await import("../shared/hatch.ts");

const state = (o: any = {}) => ({ track: "owner", current: "role", done: [], skipped: [], role: null, await: null, rev: 1, ...o });
const ob = (o: any = {}) => ({ state: state(), activeId: "n1", busy: null, focusNext: false, consumeFocus: () => {}, act: async () => true, resume: async () => {}, canSend: true, describing: null, describe: async () => true, ...o });

test("输入框在角色这一步：普通的一句话交给孵化；带附件、引用、命令、@ 了别人、在运行、选了搭建、不在这一步时照常发", () => {
  const base = { draft: "  我负责小红书  ", attachments: 0, references: 0, running: false, mentioned: false, build: false };
  assert.equal(describeText(state() as any, base), "我负责小红书");
  assert.equal(describeText(state({ current: "connect" }) as any, base), null);
  assert.equal(describeText(null, base), null);
  for (const k of [{ attachments: 1 }, { references: 1 }, { running: true }, { mentioned: true }, { build: true }, { draft: "/复盘 上周" }, { draft: "   " }]) assert.equal(describeText(state() as any, { ...base, ...k }), null, JSON.stringify(k));
});

test("正在读这一句：用户的话显示成气泡，下面「Kumi 正在按你说的搭…」，角色按钮变灰", () => {
  const data = { v: 1, step: "role", text: "先问一句：你平时主要负责什么？", roles: ["ads", "ecommerce"] };
  const html = renderToStaticMarkup(h(OnboardingProvider as any, { value: ob({ busy: "describe", describing: "我负责一家护肤品牌的小红书" }) }, h(OnboardingNote, { id: "n1", data: data as any })));
  assert.match(html, /data-onboarding-describing/);
  assert.match(html, /我负责一家护肤品牌的小红书/);
  assert.match(html, /Kumi 正在按你说的搭…/);
  assert.match(html, /role="status"/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>[\s\S]*?广告投放/);
  assert.doesNotMatch(html, /都不像？/, "正在读那一句时不再提示");
  const idle = renderToStaticMarkup(h(OnboardingProvider as any, { value: ob() }, h(OnboardingNote, { id: "n1", data: data as any })));
  assert.match(idle, /都不像？在下面输入框用一句话说你做什么/, "四个角色下面一行：用一句话说你做什么");
});

const hatch = (o: any = {}) => ({ role: "content", name: "护肤空间", platform: null, source: "小红书", summary: "护肤品牌的小红书和抖音投放", via: "describe", config: ROLE_TEMPLATES.content, ...o });

test("确认卡：来源不在内置平台 → 「就用这个，在对话里接上小红书」+「上传表格」；概括写在「你的 Kumi · …」", () => {
  const html = renderToStaticMarkup(h(HatchCard, { hatch: hatch() as any, ob: ob({ state: state({ current: "hatch" }) }) as any, active: true }));
  assert.match(html, /就用这个，在对话里接上小红书/);
  assert.match(html, /上传表格/);
  assert.match(html, /换个平台/);
  assert.match(html, /你的 Kumi · 护肤品牌的小红书和抖音投放/);
  assert.match(html, /接上小红书后亮起/);
  assert.match(html, /一步步带你接上/);
});

test("确认卡：通用模板（直接开始 / 没读准）→ 「你的 Kumi · 通用」，主按钮「就用这个，选数据来源」，不重复「换个平台」，格子写「接上数据后亮起」", () => {
  const html = renderToStaticMarkup(h(HatchCard, { hatch: hatch({ role: null, platform: null, source: undefined, summary: undefined, via: "generic", config: GENERIC_TEMPLATE }) as any, ob: ob({ state: state({ current: "hatch" }) }) as any, active: true }));
  assert.match(html, /你的 Kumi · 通用/);
  assert.match(html, /就用这个，选数据来源/);
  assert.doesNotMatch(html, /换个平台/);
  assert.doesNotMatch(html, /上传表格/);
  assert.match(html, /接上数据后亮起/);
  // 按角色、能一键接的照旧
  const meta = renderToStaticMarkup(h(HatchCard, { hatch: hatch({ role: "ads", platform: "meta", source: undefined, summary: undefined, via: "role", config: ROLE_TEMPLATES.ads }) as any, ob: ob({ state: state({ current: "hatch" }) }) as any, active: true }));
  assert.match(meta, /就用这个，接上 Meta/);
  assert.match(meta, /你的 Kumi · 广告投放/);
});

test("接数据那一步：声明的来源多一块「在对话里接上 小红书」；首页格子用来源名", () => {
  const data = { v: 1, step: "connect", text: "你的广告和店铺在哪里？", platforms: ["meta", "shopify", "ptengine"], source: "小红书" };
  const html = renderToStaticMarkup(h(OnboardingProvider as any, { value: ob({ state: state({ current: "connect" }) }) }, h(OnboardingNote, { id: "n1", data: data as any })));
  assert.match(html, /data-onboarding-source/);
  assert.match(html, /小红书/);
  assert.match(html, /在对话里接/);
  const v = { cells: hatchCells({ ui: true, connected: false, ontology: false, rule: false, sample: false }), platform: null, source: "小红书", platforms: [], sessionId: "s", current: "connect" };
  assert.match(sectionLine("connection", v as any)!.text, /接上小红书后亮起/);
  assert.match(sectionLine("anomaly", { ...v, source: undefined } as any)!.text, /接上数据后亮起/);
});

test("空白画布：先讲同一句话，再请他选一个或用一句话说做什么", () => {
  const empty = renderToStaticMarkup(h(HatchBoard, { view: { phase: "empty", name: "x", role: null, platform: null, cells: hatchCells({ ui: false, connected: false, ontology: false, rule: false, sample: false }), lit: 0, platforms: [], hatchedAt: null, sessionId: "s1", current: "role" } as any, sections: ["pending", "connection"], pending: 0, fresh: [], promoted: [] }));
  assert.match(empty, /问一句就有算对的答案/);
  assert.match(empty, /用一句话说你做什么/);
});

test("复核：超过 500 字的话不交给孵化（照常发给 Kumi，不会一直报错）", () => {
  const base = { draft: "长".repeat(501), attachments: 0, references: 0, running: false, mentioned: false, build: false };
  assert.equal(describeText(state() as any, base), null);
  assert.equal(describeText(state() as any, { ...base, draft: "长".repeat(500) }), "长".repeat(500));
});

test("复核：发不了消息的人（查看者）看不到「用一句话说」的提示", () => {
  const data = { v: 1, step: "role", text: "x", roles: ["ads"] };
  const html = renderToStaticMarkup(h(OnboardingProvider as any, { value: ob({ canSend: false }) }, h(OnboardingNote, { id: "n1", data: data as any })));
  assert.doesNotMatch(html, /都不像？/);
});

test("复核：在对话里接的来源，确认卡第一行就是主按钮 +「上传表格」；正在对话里接时不再摆一排平台方块", () => {
  const html = renderToStaticMarkup(h(HatchCard, { hatch: hatch() as any, ob: ob({ state: state({ current: "hatch" }) }) as any, active: true }));
  const first = html.slice(html.indexOf("就用这个"), html.indexOf("换个平台"));
  assert.match(first, /上传表格/);
  const data = { v: 1, step: "connect", text: "x", platforms: ["meta", "shopify", "ptengine"], source: "小红书" };
  const waiting = renderToStaticMarkup(h(OnboardingProvider as any, { value: ob({ state: state({ current: "connect", await: { kind: "connect", at: 1, source: "小红书" } }) }) }, h(OnboardingNote, { id: "n1", data: data as any })));
  assert.doesNotMatch(waiting, /只读 · 填令牌/);
  assert.match(waiting, /我在这个对话里帮你接小红书/);
});
