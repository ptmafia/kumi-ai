/**
 * 「Kumi 还没有可用的模型」提示（src/features/settings/providers/copyModel.ts noModelBanner；乔布斯评审 2026-10-17 P0-2）：
 * 只在 Kumi 实际会落到演示模型时出现（bootstrap 的 assistant.demoModel），有真实模型的空间不打扰。
 * 新空间默认沿用创建者别的空间在用的模型（server/provider-inherit.ts），所以这条提示只在真没有模型时出现，而且只给一个下一步：
 * - 所有者、自己管着的别的空间有在用的模型（assistant.inheritFrom）：一键「用「X」在用的模型」（不复制 Key、不要确认）；
 * - 所有者、哪里都没有：「接上模型」打开添加表单；
 * - 其他角色：请所有者接上，没有按钮。
 * 不写「示例话术」「演示模式」这类说法，不出现「从其他工作空间复制」。首页与对话页都放在输入框上方（同一个组件 NoModelBanner）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { noModelBanner } from "../src/features/settings/providers/copyModel.ts";

test("有真实模型（demoModel 为 false / 没有）：不显示", () => {
  for (const role of ["owner", "editor", "member", "viewer"] as const) {
    assert.equal(noModelBanner({ demoModel: false, role, inheritFrom: "演示" }), null);
    assert.equal(noModelBanner({ demoModel: undefined, role }), null);
  }
});

test("所有者、别的空间有在用的模型：只有一个「一键沿用」，写出来自哪个空间", () => {
  const a = noModelBanner({ demoModel: true, role: "owner", inheritFrom: "演示 · Meta 投放盯盘" })!;
  assert.equal(a.text, "Kumi 还没有可用的模型。");
  assert.deepEqual(a.actions, [{ kind: "inherit", label: "用「演示 · Meta 投放盯盘」在用的模型" }]);
});

test("所有者、哪里都没有：只有一个「接上模型」", () => {
  const a = noModelBanner({ demoModel: true, role: "owner" })!;
  assert.equal(a.text, "Kumi 还没有可用的模型，接上一个就能回答你的问题。");
  assert.deepEqual(a.actions, [{ kind: "add", label: "接上模型" }]);
});

test("其他角色：请所有者接上，没有按钮", () => {
  for (const role of ["editor", "member", "viewer"] as const) {
    const b = noModelBanner({ demoModel: true, role, inheritFrom: "演示" })!;
    assert.deepEqual(b.actions, [], role);
    assert.equal(b.text, "Kumi 还没有可用的模型，请工作空间所有者接上。");
  }
});

test("文案里没有「示例话术」「演示模式」，组件里没有「从其他工作空间复制」", () => {
  for (const o of [{ inheritFrom: "X" }, {}]) for (const role of ["owner", "member"] as const) assert.doesNotMatch(noModelBanner({ demoModel: true, role, ...o })!.text, /示例话术|演示模式/);
  const banner = readFileSync(new URL("../src/features/settings/providers/NoModelBanner.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(banner, /CopyProviderDialog|从其他工作空间复制/);
});

test("首页、对话页都把提示放在输入框上方；对话页只在 Kumi 的会话里", () => {
  const home = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
  assert.ok(home.indexOf("<NoModelBanner") > 0 && home.indexOf("<NoModelBanner") < home.indexOf("<Composer"), "首页在输入框上方");
  const conv = readFileSync(new URL("../src/features/conversation/ConversationPage.tsx", import.meta.url), "utf8");
  const at = conv.indexOf("<NoModelBanner");
  assert.ok(at > 0 && at < conv.indexOf("<Composer {...composerProps}"), "对话页在输入框上方");
  assert.match(conv.slice(conv.lastIndexOf("\n", at - 1) - 200, at), /c\.agent\.id === data\.assistant\?\.agentId/);
});
