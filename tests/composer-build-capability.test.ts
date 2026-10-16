// 输入框「+」菜单的「让 Kumi 搭」（2026-10-13 二：能力放进输入框，显式选或按意图）：
//   - 只放有权限的项（不置灰）：编辑者以上有新建本体 / 接入数据 / 新建应用 / 新建技能，所有者另有接入 MCP；成员、查看者没有；
//   - 选中后输入框上方是可移除的标签（data-build-capability），占位换成这种搭建的说法；
//   - 入口按钮带来的搭建意图与选中是同一个标签。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/features/conversation/Composer.tsx";
import { buildIntentHint, buildLabel, buildOptionsFor } from "../src/features/home/kumiBuild.ts";

const noop = () => {};
const render = (props: any) => renderToStaticMarkup(h(Composer, { value: "", onChange: noop, placeholder: "问 Kumi…", onSend: noop, onSteer: noop, onStop: noop, mode: "idle", ...props }));

test("buildOptionsFor：按角色只放有权限的项，接入 MCP 只给所有者", () => {
  assert.deepEqual(buildOptionsFor("owner").map((o) => o.label), ["新建本体", "接入数据", "新建应用", "新建技能", "新建 Agent", "接入 MCP"]);
  // 新建 Agent 与「连接与能力 → Agent」的「让 Kumi 新建」同一条权限：编辑者以上
  assert.deepEqual(buildOptionsFor("editor").map((o) => o.id), ["ontology", "integration", "app", "skill", "agent"]);
  assert.deepEqual(buildOptionsFor("member"), []);
  assert.deepEqual(buildOptionsFor("viewer"), []);
  assert.equal(buildLabel("mcp"), "接入 MCP");
});

test("选中后：输入框上方是可移除的标签；没选时没有标签", () => {
  const options = buildOptionsFor("owner");
  const none = render({ build: { options, value: null, onChange: noop } });
  assert.doesNotMatch(none, /data-build-capability/);
  const html = render({ build: { options, value: "ontology", onChange: noop } });
  assert.match(html, /data-build-capability="ontology"[\s\S]*?新建本体/);
  assert.match(html, /aria-label="取消「新建本体」"/);
  // 只读（查看者）：没有 ×
  assert.doesNotMatch(render({ mode: "readonly", readonlyText: "只读", build: { options, value: "ontology", onChange: noop } }), /取消「新建本体」/);
});

test("占位：选了搭建时写这种搭建该怎么开口；在已有的上接着做写「要改什么」", () => {
  assert.equal(buildIntentHint({ kind: "ontology" }), "告诉 Kumi 你要分析什么，它会一步步问你");
  assert.equal(buildIntentHint({ kind: "integration", target: { id: "i1", name: "Shopify" } }), "告诉 Kumi 你要改什么，它会一步步问你");
});

// ---- 设计走查（批 2）：标签带入口的对象、取消时撤回没改过的预填、菜单勾选态、每种搭建自己的图标
import { buildChip, draftAfterCancel, kumiLanding, postBuildIntent, takeBuildIntent } from "../src/features/home/kumiBuild.ts";

test("buildChip：名字与「+」里同名，入口带来的对象跟在后面；悬停写清这次做什么", () => {
  assert.deepEqual(buildChip({ kind: "ontology" }), { label: "新建本体", title: "新建本体 · 告诉 Kumi 你要分析什么，它会一步步问你" });
  assert.equal(buildChip({ kind: "ontology", target: { layer: "scenario" } }).label, "新建场景本体");
  const c = buildChip({ kind: "integration", target: { id: "i1", name: "Shopify" } });
  assert.equal(c.label, "接入数据 · Shopify");
  assert.equal(c.title, "完善集成「Shopify」 · 告诉 Kumi 你要改什么，它会一步步问你");
});

test("draftAfterCancel：入口放进来的预填没改过就一起清掉，改过就留下；意图里记着预填并能读回", () => {
  const l = kumiLanding("w1", "", { kind: "ontology" }, 1000);
  assert.equal(l.intent?.prefill, "帮我新建一个本体");
  postBuildIntent("w1", l.intent);
  const back = takeBuildIntent("w1");
  assert.equal(back?.prefill, "帮我新建一个本体");
  assert.equal(draftAfterCancel("帮我新建一个本体 ", back), "");
  assert.equal(draftAfterCancel("帮我新建一个本体，分析投放", back), "帮我新建一个本体，分析投放");
  assert.equal(draftAfterCancel("随便问问", null), "随便问问");
});

test("Composer：标签显示调用方给的名字与说明；× 的名字仍按选项名", () => {
  const options = buildOptionsFor("owner");
  const html = render({ build: { options, value: "integration", onChange: noop, chip: { label: "接入数据 · Shopify", title: "完善集成「Shopify」" } } });
  assert.match(html, /title="完善集成「Shopify」"/);
  assert.match(html, /接入数据 · Shopify/);
  assert.match(html, /aria-label="取消「接入数据」"/);
  // 「+」的名字写上「让 Kumi 搭」
  assert.match(html, /aria-label="添加附件、引用资产、使用技能，或让 Kumi 搭"/);
});

test("首页：成员也能发起会话（只读只给查看者），搭建入口卡只给编辑者以上", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
  assert.match(src, /const canEdit = canRun\(data\.workspace\.role\)/);
  // 先答后建：首页上方在显示「接上就答」（第一个数或选账户）时不再叠新用户卡
  assert.match(src, /const onboarding = !!home && !home.hasPublishedOntology && canBuild && !answerFirstShown;/);
  assert.match(src, /onboarding && <OnboardingCard/);
});
