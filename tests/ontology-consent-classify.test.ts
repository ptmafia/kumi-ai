// 有所有者同意的个人信息属性（计划 M2-10）：classifyChange 不再归为 owner（仍然必须评审），validateDef 不再报 native_pii；
// 没同意的、或同意里没有这个属性的，照旧拦下。
import test from "node:test";
import assert from "node:assert/strict";
import { classifyChange, mustReview } from "../shared/ontology/classify.ts";
import { normalizeChange } from "../shared/ontology/diff.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import type { ChangeOp } from "../shared/ontology/types.ts";
import { coreDef, mut, prop, initiativeType } from "./helpers/ontology-defs.ts";

const pub = coreDef();
const email = prop("owner_email", "email", { pii: "contact" });
const consented = (type: string, p: string) => type === "marketing_initiative" && p === "owner_email";

test("给团队维护的类型加个人信息属性：没同意 → owner；同意覆盖了 → review（仍必须评审）；同意里没有这个属性 → owner", () => {
  const c = normalizeChange({ op: "add", kind: "property", type: "marketing_initiative", name: "owner_email", value: email } as Omit<ChangeOp, "id" | "group">);
  assert.equal(classifyChange(c, pub, "core"), "owner");
  assert.equal(classifyChange(c, pub, "core", { piiConsented: consented }), "review");
  assert.equal(mustReview(c), true);
  assert.equal(classifyChange(c, pub, "core", { piiConsented: (t, p) => t === "marketing_initiative" && p === "other" }), "owner");
});

test("新加含个人信息属性的团队维护类型：属性都被同意覆盖才不是 owner", () => {
  const ty = { ...initiativeType(), name: "kol", properties: [...initiativeType().properties, email, prop("real_name", "text", { pii: "personal" })] };
  const c = normalizeChange({ op: "add", kind: "type", name: "kol", value: ty } as Omit<ChangeOp, "id" | "group">);
  assert.equal(classifyChange(c, pub, "core", { piiConsented: (t, p) => t === "kol" && p === "owner_email" }), "owner");
  assert.equal(classifyChange(c, pub, "core", { piiConsented: (t) => t === "kol" }), "review");
});

test("validateDef：同意覆盖的个人信息属性不再报 native_pii", () => {
  const def = mut(coreDef(), (d) => d.types.find((t) => t.name === "marketing_initiative")!.properties.push(email));
  const codes = (o: object = {}) => validateDef(def, { layer: "core", slug: "core", ...o }).map((i) => i.code);
  assert.ok(codes().includes("native_pii"));
  assert.ok(!codes({ piiConsented: consented }).includes("native_pii"));
});
