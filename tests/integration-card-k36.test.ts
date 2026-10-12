/** K-36：同一轮里同一个集成只显示一张卡（取最后的状态）；没连接时「去连接」是主按钮 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { integrationCards } from "../src/features/conversation/model.ts";
import { IntegrationCard } from "../src/features/conversation/IntegrationCard.tsx";

const step = (id: string, integration?: any) => ({ id, kind: "tool", kindLabel: "", name: "", toolName: "save_integration", args: {}, argsSummary: "", status: "done", children: [], ...(integration ? { integration } : {}) });

test("integrationCards：每个集成一张，挂在它最后出现的那一步上、用那一步的状态", () => {
  const a1 = { id: "i1", name: "Sheets", status: "draft", connected: false };
  const a2 = { id: "i1", name: "Sheets", status: "draft", connected: true };
  const b = { id: "i2", name: "Slack", status: "draft" };
  const turn = { id: "t", user: null, running: false, items: [{ type: "steps", id: "s1", steps: [step("c1", a1), step("c2")] }, { type: "steps", id: "s2", steps: [step("c3", b), step("c4", a2)] }] } as any;
  assert.deepEqual(integrationCards(turn), [
    { stepId: "c3", integration: b },
    { stepId: "c4", integration: a2 },
  ]);
});

test("没连接时「去连接」是主按钮，「打开集成」是次要按钮", () => {
  const html = renderToStaticMarkup(h(IntegrationCard, { integration: { id: "i1", name: "Sheets", status: "draft", connected: false } }));
  const connect = /<button[^>]*class="([^"]*)"[^>]*>去连接<\/button>/.exec(html);
  const open = /<button[^>]*class="([^"]*)"[^>]*>打开集成<\/button>/.exec(html);
  assert.ok(connect && open, html);
  assert.match(connect![1], /bg-ink|bg-accent|text-ink-inverse/, "去连接是实心主按钮");
  assert.doesNotMatch(open![1], /text-ink-inverse/, "打开集成不是主按钮");
});

test("K-46：卡片文字区占满剩余宽度、按钮另起一组可换行；元信息每一项不在中间断行", () => {
  const html = renderToStaticMarkup(h(IntegrationCard, { integration: { id: "i1", name: "Sheets", status: "draft", connected: false }, canPublish: true }));
  assert.doesNotMatch(html, /max-w-md/);
  assert.match(html, /<span class="whitespace-nowrap">系统集成<\/span>/);
  assert.match(html, /<span class="whitespace-nowrap">草稿<\/span>/);
  assert.match(html, /<span class="whitespace-nowrap">未连接<\/span>/);
  assert.match(html, /data-actions="true"[^>]*class="[^"]*flex-wrap/);
});
