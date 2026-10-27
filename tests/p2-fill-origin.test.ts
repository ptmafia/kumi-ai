/**
 * p2 打磨 2：「等你处理」里点「补上」开的会话，页头下一条系统横幅写来源（替代原来 Kumi 代发的「（来自「等你处理」的建议补上）…」）。
 * 文案：「来自「等你处理」的建议补上：补上 Meta 广告 数据 · Nathan 10/27 同意」+「打开「等你处理」」。三语。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dt } from "../shared/decisions.ts";

const { FillOriginLine, fillOriginText } = await import("../src/features/conversation/FillOriginLine.tsx");
const AT = Date.parse("2026-10-27T03:00:00Z");
const origin = { kind: "connection" as const, title: dt("补上 {platform} 数据", { platform: "Meta 广告" }), by: "Nathan", at: AT };

test("横幅文字：来源 + 补什么 + 谁同意的", () => {
  assert.equal(fillOriginText(origin, AT + 60_000), "来自「等你处理」的建议补上：补上 Meta 广告 数据 · Nathan 10/27 同意");
  assert.equal(fillOriginText({ ...origin, by: "" }, AT + 60_000), "来自「等你处理」的建议补上：补上 Meta 广告 数据");
});

test("横幅：一行说明 + 打开「等你处理」；挂在会话页头下", async () => {
  const html = renderToStaticMarkup(h(FillOriginLine, { origin }));
  assert.match(html, /data-fill-origin/);
  assert.match(html, /来自「等你处理」的建议补上/);
  assert.match(html, /打开「等你处理」/);
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/features/conversation/ConversationPage.tsx", import.meta.url), "utf8"), /<FillOriginLine origin=\{c\.detail\.fillOrigin\}/);
});

test("英日译文", async () => {
  const { translate } = await import("../shared/i18n/index.ts");
  assert.equal(translate("en", "suggestions::来自「等你处理」的建议补上：{title}"), "From a suggestion in Waiting for you: {title}");
  assert.equal(translate("ja", "suggestions::来自「等你处理」的建议补上：{title}"), "「対応待ち」の提案から：{title}");
});
