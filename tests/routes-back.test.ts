// 集成抽屉回到刚才的地方（走查 8：从会话、模板对话框去连接后没有回来的路）：connections 地址带 back（只认站内 #/ 地址，
// 不认 #/connections 自己，防止绕圈）；共享核心地址带 start=1 时打开模板对话框（从集成抽屉回到模板对话框）。
import test from "node:test";
import assert from "node:assert/strict";
import { backLabelKey, parseHash, toHash } from "../src/app/routes.ts";

test("connections 带 back：往返不丢；只认站内地址", () => {
  const r = { name: "connections" as const, tab: "integrations" as const, id: "integration_1", back: "#/c/sess_1" };
  assert.equal(toHash(r), "#/connections/integrations?id=integration_1&back=%23%2Fc%2Fsess_1");
  assert.deepEqual(parseHash(toHash(r)), r);
  assert.deepEqual(parseHash("#/connections/integrations?id=x&back=https%3A%2F%2Fevil.example"), { name: "connections", tab: "integrations", id: "x" });
  assert.deepEqual(parseHash("#/connections/integrations?id=x&back=%23%2Fconnections%2Ftools"), { name: "connections", tab: "integrations", id: "x" });
  assert.deepEqual(parseHash("#/connections/integrations?id=x"), { name: "connections", tab: "integrations", id: "x" });
});

test("共享核心带 start=1 打开模板对话框", () => {
  assert.equal(toHash({ name: "ontologyCore", start: true }), "#/ontology/core?start=1");
  assert.deepEqual(parseHash("#/ontology/core?start=1"), { name: "ontologyCore", start: true });
});

test("回去按钮写回到哪：会话 / 本体 / 其他页面", () => {
  assert.equal(backLabelKey("#/c/sess_1"), "chat");
  assert.equal(backLabelKey("#/"), "chat");
  assert.equal(backLabelKey("#/ontology/core?start=1"), "ontology");
  assert.equal(backLabelKey("#/agents"), "page");
});
