/**
 * 「这个工作空间还没有接模型」提示（src/features/settings/providers/copyModel.ts noModelBanner；走查 K-49 的后续）：
 * 只在 Kumi 实际会落到演示模型时出现（bootstrap 的 assistant.demoModel），有真实模型的空间不打扰；
 * 所有者有「添加模型连接」，还管着别的工作空间时多一个「从其他工作空间复制」；其他角色只写请联系所有者，没有按钮。
 * 首页与对话页都放在输入框上方（同一个组件 NoModelBanner）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { noModelBanner } from "../src/features/settings/providers/copyModel.ts";

test("有真实模型（demoModel 为 false / 没有）：不显示", () => {
  for (const role of ["owner", "editor", "member", "viewer"] as const) {
    assert.equal(noModelBanner({ demoModel: false, role, canCopy: true }), null);
    assert.equal(noModelBanner({ demoModel: undefined, role, canCopy: true }), null);
  }
});

test("所有者：写明只能回示例话术；有别的自己管理的工作空间时多「从其他工作空间复制」", () => {
  const a = noModelBanner({ demoModel: true, role: "owner", canCopy: true })!;
  assert.equal(a.text, "这个工作空间还没有接模型，Kumi 只能回示例话术。");
  assert.deepEqual(a.actions, ["add", "copy"]);
  assert.deepEqual(noModelBanner({ demoModel: true, role: "owner", canCopy: false })!.actions, ["add"]);
});

test("其他角色：请联系所有者，没有按钮", () => {
  for (const role of ["editor", "member", "viewer"] as const) {
    const b = noModelBanner({ demoModel: true, role, canCopy: true })!;
    assert.deepEqual(b.actions, [], role);
    assert.match(b.text, /Kumi 只能回示例话术。请联系所有者添加模型连接。/);
  }
});

test("首页、对话页都把提示放在输入框上方；对话页只在 Kumi 的会话里", () => {
  const home = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
  assert.ok(home.indexOf("<NoModelBanner") > 0 && home.indexOf("<NoModelBanner") < home.indexOf("<Composer"), "首页在输入框上方");
  const conv = readFileSync(new URL("../src/features/conversation/ConversationPage.tsx", import.meta.url), "utf8");
  const at = conv.indexOf("<NoModelBanner");
  assert.ok(at > 0 && at < conv.indexOf("<Composer {...c.composer}"), "对话页在输入框上方");
  assert.match(conv.slice(conv.lastIndexOf("\n", at - 1) - 200, at), /c\.agent\.id === data\.assistant\?\.agentId/);
});
