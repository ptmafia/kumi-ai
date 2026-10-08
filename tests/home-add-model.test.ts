/** 走查 K-49：首页「去添加模型」入口太弱——所有者、还没有模型连接时，演示提示做成显眼的按钮。 */
import test from "node:test";
import assert from "node:assert/strict";
import { demoNotice } from "../src/features/home/demoNotice.ts";

test("demoNotice：所有者、没有模型连接时是按钮式的主入口；其他情况仍是底部小字", () => {
  const owner = demoNotice({ role: "owner", hasProvider: false, agentId: "a" });
  assert.equal(owner.primary, true);
  assert.equal(owner.link?.label, "添加模型");
  assert.match(owner.text, /演示模式/);
  assert.ok(!demoNotice({ role: "editor", hasProvider: false, agentId: "a" }).primary);
  assert.ok(!demoNotice({ role: "owner", hasProvider: true, agentId: "a" }).primary);
});
