/** 应用 manifest（studio-app.json，spec 2026-10-06 §2.4）的校验。 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseManifest, defaultManifest, agentSlotOf, scopeLabel, KNOWN_SCOPES } from "../server/studio/apps/manifest";

const ok = {
  manifestVersion: 1,
  name: "周报助手",
  description: "一句话简介",
  icon: "icon.svg",
  entry: "/",
  agents: { writer: { description: "负责写周报的 Agent" } },
  permissions: ["agents.chat:writer", "data.user", "data.shared", "assets.read", "assets.write", "user.read"],
  tools: [],
  network: [],
  backend: null,
};

test("合法 manifest 原样通过；权限去重；缺省字段补齐", () => {
  assert.deepEqual(parseManifest(ok), ok);
  const m = parseManifest({ manifestVersion: 1, name: "小工具", permissions: ["data.user", "data.user"] });
  assert.deepEqual(m.permissions, ["data.user"]);
  assert.equal(m.entry, "/");
  assert.equal(m.description, "");
  assert.deepEqual(m.agents, {});
  assert.deepEqual(m.tools, []);
  assert.equal(m.backend, null);
});

test("非法 manifest 给出能看懂的原因", () => {
  const bad = (patch: Record<string, unknown>, re: RegExp) =>
    assert.throws(() => parseManifest({ ...ok, ...patch }), (e: any) => e.status === 400 && re.test(e.message), JSON.stringify(patch));
  bad({ extra: 1 }, /extra/);
  bad({ permissions: ["files.delete"] }, /未知权限.*files\.delete/);
  bad({ permissions: ["agents.chat:reader"] }, /插槽.*reader.*没有在 agents 里声明/);
  bad({ agents: { "Bad Slot": { description: "x" } } }, /插槽名/);
  bad({ backend: { main: "worker.js" } }, /暂不支持应用后端/);
  bad({ entry: "index.html" }, /entry/);
  bad({ entry: "/\\\\evil.example" }, /entry/);
  bad({ entry: "/../a-1-other/" }, /entry/);
  bad({ manifestVersion: 2 }, /manifestVersion/);
  bad({ name: "" }, /name/);
  bad({ tools: [{ name: "x" }] }, /tools/);
  bad({ tools: [{ name: "Bad-Name", description: "x", parameters: { type: "object" }, effect: "read" }] }, /工具名/);
  bad({ tools: [{ name: "dup", description: "x", parameters: { type: "object" }, effect: "read" }, { name: "dup", description: "y", parameters: { type: "object" }, effect: "read" }] }, /重复/);
  bad({ tools: [{ name: "t", description: "x", parameters: { type: "string" }, effect: "read" }] }, /parameters/);
  bad({ tools: [{ name: "t", description: "x", parameters: { type: "object" }, effect: "delete" }] }, /effect/);
  bad({ network: ["https://api.example.com/x"] }, /network/);
  bad({ tools: [{ name: "big", description: "x", parameters: { type: "object", description: "y".repeat(9000) }, effect: "read" }] }, /parameters.*8 KB/);
  assert.throws(() => parseManifest("not json object"), (e: any) => e.status === 400);
});

test("defaultManifest 是没有任何权限的纯展示应用", () => {
  const m = defaultManifest("落地页", "活动页");
  assert.equal(m.name, "落地页");
  assert.equal(m.description, "活动页");
  assert.deepEqual(m.permissions, []);
  assert.deepEqual(m.agents, {});
});

test("agentSlotOf / scopeLabel / KNOWN_SCOPES", () => {
  assert.equal(agentSlotOf("agents.chat:writer"), "writer");
  assert.equal(agentSlotOf("data.user"), undefined);
  assert.ok(KNOWN_SCOPES.includes("assets.write"));
  assert.match(scopeLabel("agents.chat:writer", ok as any), /负责写周报的 Agent/);
  assert.match(scopeLabel("data.shared", ok as any), /共享/);
});

test("tools 与 network：合法声明通过；主机名小写去重", () => {
  const m = parseManifest({
    ...ok,
    tools: [
      { name: "create_report", description: "生成周报", parameters: { type: "object", properties: { week: { type: "string" } }, required: ["week"] }, effect: "write" },
      { name: "list_reports", description: "列出周报", parameters: { type: "object", properties: {} }, effect: "read", approval: true },
    ],
    network: ["API.example.com", "api.example.com", "hooks.slack.com"],
  });
  assert.equal(m.tools.length, 2);
  assert.deepEqual(m.network, ["api.example.com", "hooks.slack.com"]);
});
