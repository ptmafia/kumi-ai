// 单一主助手 S1-4：本体页「去问问题」「让 Kumi 完善」打开 Kumi 新会话并预填（回首页、不点名 Agent、草稿放进首页输入框）。
import test from "node:test";
import assert from "node:assert/strict";
import { kumiLanding } from "../src/features/home/kumiBuild.ts";

test("去问问题：回首页（Kumi），问题放进首页输入框的草稿；不带 agentId", () => {
  const l = kumiLanding("ws_1", "  双 11 各渠道 ROAS（平台口径）  ", null);
  assert.deepEqual(l.route, { name: "home" });
  assert.deepEqual(l.draft, { key: "kumi-draft:ws_1:home", text: "双 11 各渠道 ROAS（平台口径）" });
  assert.equal(l.intent, null, "只是提问：不进搭建模式");
});

test("没有问题：只回首页，不写草稿", () => {
  assert.equal(kumiLanding("ws_1", " ", null).draft, null);
});

test("本体页的 ?open= 没有 bind 了：旧链接 ?open=bind 按普通本体页打开", async () => {
  const { parseHash, ONTOLOGY_OPEN } = await import("../src/app/routes.ts");
  assert.deepEqual([...ONTOLOGY_OPEN], ["publish", "pending", "sync"]);
  assert.equal((parseHash("#/ontology/core?open=bind") as { open?: string }).open, undefined);
  assert.equal((parseHash("#/ontology/core?open=publish") as { open?: string }).open, "publish");
});
