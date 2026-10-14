// 集成详情「⋯ → 复制到其他工作空间」什么时候出现、复制结果的语气（src/features/connections/integrations/model.ts）
import test from "node:test";
import assert from "node:assert/strict";
import { copyResultTone, copyTargets } from "../src/features/connections/integrations/model.ts";

const ws = (id: string, role: string) => ({ id, name: id, role });

test("只在当前空间是所有者、且还有别的自己是所有者的空间时给候选", () => {
  const all = [ws("a", "owner"), ws("b", "owner"), ws("c", "editor"), ws("d", "member"), ws("e", "viewer")];
  assert.deepEqual(copyTargets(all, ws("a", "owner")).map((w) => w.id), ["b"]);
  assert.deepEqual(copyTargets(all, ws("c", "editor")), [], "当前空间不是所有者：不显示");
  assert.deepEqual(copyTargets([ws("a", "owner")], ws("a", "owner")), [], "只有一个空间：不显示");
  assert.deepEqual(copyTargets([ws("a", "owner"), ws("c", "editor")], ws("a", "owner")), [], "别的空间都不是所有者：不显示");
});

test("复制结果：试连通过 / 没通过 / 没测", () => {
  assert.equal(copyResultTone({ test: { ok: true, message: "" } }), "ok");
  assert.equal(copyResultTone({ test: { ok: false, message: "" } }), "warn");
  assert.equal(copyResultTone({ test: { ok: null, message: "" } }), "neutral");
});
