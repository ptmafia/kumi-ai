/** 走查 K-42：连接与能力的五个页签各有一句面向业务用户的说明，帮人分清工具、MCP、技能、记忆、系统集成。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONNECTION_TABS } from "../src/app/routes.ts";
import { TAB_DESCRIPTION } from "../src/features/connections/model.ts";
import { translate } from "../shared/i18n/index.ts";

test("每个页签都有一句说明，中英日都有，不出现实现细节", () => {
  for (const tab of CONNECTION_TABS) {
    const zh = TAB_DESCRIPTION[tab];
    assert.ok(zh && zh.length <= 60, `${tab} 缺说明或太长`);
    assert.doesNotMatch(zh, /HTTP|JSON|SKILL\.md|OAuth|协议/, `${tab} 的说明里有实现细节：${zh}`);
    for (const lang of ["en", "ja"] as const) assert.notEqual(translate(lang, zh), zh, `${tab} 缺 ${lang}`);
  }
  // 干活的写 Kumi（一致性审查附录 A-8），举营销人熟悉的系统
  assert.match(TAB_DESCRIPTION.integrations, /广告平台、店铺/);
  assert.match(TAB_DESCRIPTION.integrations, /让 Kumi 读写/);
});

test("ConnectionsPage 在页签下面显示当前页签的说明", () => {
  assert.match(readFileSync(new URL("../src/features/connections/ConnectionsPage.tsx", import.meta.url), "utf8"), /TAB_DESCRIPTION\[tab\]/);
});
