// 安全审计 2026-10-16 P-1 复核：本体里标了个人信息的属性统一打码。审计页给本体对象条目补名字时（server/audit-view.ts）
// 以前直接读 onto_objects.value 的标题属性原值、退回原始主键，客户邮箱这类标题 / 主键会明文显示给所有看得到本体的成员。
// 现在与对象接口（server/ontology/target.ts recordOf）同一规则：标题属性是个人信息就打码，主键含个人信息时键也打码。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import { CORE } from "./helpers/ontology-instances.ts";
import type { ObjectTypeDef } from "../shared/ontology/types.ts";

await setupTestDb("audit-pii-names");
after(async () => {
  await teardownTestDb();
});
const { describeAuditEntries } = await import("../server/audit-view.ts");
const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_audit_pii", userId: "u_audit_owner" });

const SUBSCRIBER: ObjectTypeDef = {
  name: "subscriber",
  title: "订阅者",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["email"],
  titleProperty: "email",
  properties: [
    { name: "email", title: "邮箱", type: "email", pii: "contact" },
    { name: "plan", title: "套餐", type: "text" },
  ],
} as ObjectTypeDef;
const NAMED: ObjectTypeDef = {
  name: "member_card",
  title: "会员卡",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["phone"],
  titleProperty: "holder",
  properties: [
    { name: "phone", title: "手机", type: "phone", pii: "contact" },
    { name: "holder", title: "持卡人", type: "text", pii: "personal" },
  ],
} as ObjectTypeDef;

test("审计页的本体对象名：标题属性 / 主键是个人信息时打码，普通标题照常", async () => {
  const ontologyId = "onto_audit_pii";
  const def = { ...CORE, types: [...CORE.types, SUBSCRIBER, NAMED] };
  const t = Date.now();
  // 定义正文在对象存储里（迁移 1758000080900），表里是 sha
  const { putBlob } = await import("../server/blobs/store.ts");
  const ref = await putBlob(workspaceId, JSON.stringify(def));
  await insertRow("asset_ontologies", { id: "aod_audit_pii", workspaceId, layer: "core", slug: "core", coreMarker: 1, draftSha: ref.sha, draftSize: ref.size, publishedSha: ref.sha, publishedSize: ref.size, v: 1, draftHash: "h", publishedHash: "h", settings: "{}", publishedAt: t });
  await insertRow("assets", {
    id: ontologyId, workspaceId, kind: "ontology", locatorId: "aod_audit_pii", parentId: null, name: "公共本体", description: "", ownerId: ctx.userId,
    visibility: "view", summary: JSON.stringify({ layer: "core" }), size: 0, hasSecret: false, version: 0, createdBy: ctx.userId, updatedBy: ctx.userId, createdAt: t, updatedAt: t, deletedAt: null,
  });
  const obj = (id: string, type: string, key: string, value: Record<string, unknown>) =>
    insertRow("onto_objects", { id, workspaceId, ontologyId, type, key, value: JSON.stringify(value), valueHash: "h", origin: "native", sources: "[]", version: 1, createdAt: t, updatedAt: t, createdBy: ctx.userId, updatedBy: ctx.userId });
  await obj("oo_sub", "subscriber", "alice@example.com", { email: "alice@example.com", plan: "金卡" });
  await obj("oo_card_empty", "member_card", "13812345678", { phone: "13812345678", holder: "" });
  await obj("oo_card", "member_card", "13900001111", { phone: "13900001111", holder: "王小明" });
  await obj("oo_init", "marketing_initiative", "INIT-1", { code: "INIT-1", name: "双 11 大促" });
  const entry = (id: string, target: string, type: string) => ({ id, workspaceId, userId: ctx.userId, action: "ontology.object.update", target, detail: { type, ontologyId }, createdAt: t });
  const described = await describeAuditEntries(ctx, [entry("a1", "oo_sub", "subscriber"), entry("a2", "oo_card_empty", "member_card"), entry("a3", "oo_card", "member_card"), entry("a4", "oo_init", "marketing_initiative")] as never);
  const names = Object.fromEntries(described.map((d: any) => [d.id, d.targetName]));
  assert.equal(names.a1, "a***@example.com", "标题属性是联系方式：留首字母与域名");
  assert.equal(names.a2, "***", "标题为空退回主键：主键是个人信息时也打码");
  assert.equal(names.a3, "***", "标题属性是 personal：一律 ***");
  assert.equal(names.a4, "双 11 大促", "普通标题照常");
  assert.ok(!JSON.stringify(described).includes("alice@example.com") && !JSON.stringify(described).includes("13812345678") && !JSON.stringify(described).includes("王小明"));
});

test("maskedTitle（审计页、分组规则共用）：与对象接口同一规则", async () => {
  const { maskedTitle } = await import("../shared/ontology/pii.ts");
  assert.equal(maskedTitle(SUBSCRIBER, { email: "bob@shop.jp" }, "bob@shop.jp"), "b***@shop.jp");
  assert.equal(maskedTitle(SUBSCRIBER, {}, "bob@shop.jp"), "***");
  assert.equal(maskedTitle(NAMED, { holder: "王小明" }, "13900001111"), "***");
  const plain = { properties: [{ name: "name", type: "text" as const }], titleProperty: "name", primaryKey: ["code"] };
  assert.equal(maskedTitle(plain, { name: "双 11" }, "d11"), "双 11");
  assert.equal(maskedTitle(plain, { name: 7 }, "d11"), "7");
  assert.equal(maskedTitle(plain, { name: " " }, "d11"), "d11");
});
