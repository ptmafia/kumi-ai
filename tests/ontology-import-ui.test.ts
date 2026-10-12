/**
 * 上传导入的界面模型（计划 §F.2，M2-10）：计数句子、能不能提交（映射问题、行数、个人信息同意）、提交按钮文字、
 * 映射下拉的选项、等待同意的说明、同意记录的一句话；确认卡上按 schema 选项出下拉；通知的文案与去处；数据状态「空」给上传导入。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { blockingIssues, canSubmit, needsCheck, consentLine, consentsWaiting, countsLine, pendingLine, propertyOptions, revokeText, submitLabel, waitingNote, type ImportPreview, type ImportRun } from "../src/features/ontology/importModel.ts";
import { choicesAt } from "../src/features/cards/PreviewPanel.tsx";
import { notificationText, notificationTarget } from "../src/app/notifications.ts";
import { typeDataStatus } from "../src/features/ontology/dataStatus.ts";
import { summarizeApproval } from "../src/features/conversation/approvalSummary.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";

const base = (): ImportPreview => ({
  file: { name: "达人.csv", rows: 3, columns: ["账号", "昵称", "邮箱"] },
  type: {
    name: "influencer",
    title: "达人",
    ontologyId: "ontology_x",
    ontologyTitle: "公共本体",
    primaryKey: ["handle"],
    titleProperty: "nickname",
    properties: [
      { name: "handle", title: "账号", type: "identifier", required: false, pii: "none", key: true },
      { name: "nickname", title: "昵称", type: "text", required: true, pii: "none", key: false },
      { name: "email", title: "邮箱", type: "email", required: false, pii: "contact", key: false },
    ],
  },
  columns: [],
  notes: [],
  mapping: { 账号: "handle", 昵称: "nickname", 邮箱: "email" },
  problems: [],
  preview: [],
  counts: { create: 2, update: 1, unchanged: 0, skip: 0, error: 1 },
  errors: [],
  pii: { columns: [{ column: "邮箱", property: "email", propertyTitle: "邮箱", level: "contact" }], needsConsent: true, owner: true, ownerName: "Nathan", text: [] },
  tooMany: false,
  limits: { maxRows: 5000, previewRows: 20 },
});

test("计数句子：是 0 的不写；全是 0 写「没有要导入的行」", () => {
  assert.equal(countsLine({ create: 2, update: 1, unchanged: 0, skip: 0, error: 1 }), "新增 2 · 更新 1 · 有问题 1");
  assert.equal(countsLine({ create: 0, update: 0, unchanged: 0, skip: 0, error: 0 }), "没有要导入的行");
});

test("能不能提交：所有者要勾同意；映射有挡住的问题、超行数、没有要写的行都不能；只影响个别行的问题不挡", () => {
  const p = base();
  assert.equal(canSubmit(p, false), false);
  assert.equal(canSubmit(p, true), true);
  assert.equal(submitLabel(p), "导入 3 行");
  assert.equal(canSubmit({ ...p, pii: { ...p.pii, owner: false } }, false), true, "不是所有者：提交给所有者");
  assert.equal(submitLabel({ ...p, pii: { ...p.pii, owner: false } }), "提交给所有者确认");
  assert.equal(canSubmit({ ...p, tooMany: true }, true), false);
  assert.equal(canSubmit({ ...p, counts: { create: 0, update: 0, unchanged: 3, skip: 0, error: 0 } }, true), false);
  const issues = [
    { code: "required" as const, severity: "error" as const, note: { message: "x" }, blocking: true },
    { code: "unique" as const, severity: "error" as const, note: { message: "y" }, blocking: false },
  ];
  assert.equal(blockingIssues({ problems: issues }).length, 1);
  assert.equal(canSubmit({ ...p, problems: [issues[1]] }, true), true, "只影响个别行的问题不挡");
  assert.equal(canSubmit({ ...p, problems: issues }, true), false);
  assert.equal(submitLabel({ ...p, counts: { create: 1, update: 0, unchanged: 0, skip: 0, error: 0 } }), "导入 1 行");
});

test("映射下拉：不导入 + 属性（主键、必填、个人信息标出来）；等待同意的说明带所有者名字", () => {
  assert.deepEqual(
    propertyOptions(base()).map((o) => o.label),
    ["不导入", "账号 · 主键", "昵称 · 必填", "邮箱 · 个人信息"],
  );
  assert.match(waitingNote("Nathan"), /所有者（Nathan）同意/);
  assert.doesNotMatch(waitingNote(""), /（）/);
});

test("等待同意的导入与同意记录的一句话、撤回说明", () => {
  const run = { id: "oi1", status: "pending_consent", ontologyId: "o", type: "influencer", typeTitle: "达人", file: { name: "达人.csv" }, rows: 3, cursor: 0, counts: { create: 0, update: 0, unchanged: 0, skip: 0, error: 0 }, errors: [], pii: base().pii.columns, requestedBy: "u", requestedByName: "小李", startedAt: 0, finishedAt: null } as ImportRun;
  assert.equal(pendingLine(run), "小李要把「达人.csv」的 3 行导入「达人」，含个人信息：邮箱");
  const c = { id: "oc", version: 1, scope: { kind: "upload_import" as const, ontologyId: "o", type: "influencer", typeTitle: "达人", properties: ["email"], file: "达人.csv", rows: 3 }, text: [], signedBy: "u", signedAt: 0, revokedAt: null };
  const title = (_t: string, p: string) => (p === "email" ? "邮箱" : p);
  assert.equal(consentLine(c, title), "「达人」· 邮箱 · 来自「达人.csv」3 行");
  assert.equal(consentLine({ ...c, scope: { ...c.scope, kind: "type" } }, title), "「达人」· 邮箱");
  assert.match(revokeText(c, title), /所有对象的邮箱会立即清掉/);
});

test("确认卡：schema 里有 oneOf 选项的参数出下拉（可以包在 anyOf 里，键里的 / 按 JSON Pointer 转义）", () => {
  const schema = { type: "object", properties: { mapping: { type: "object", properties: { "a/b": { anyOf: [{ type: "null" }, { type: "string", oneOf: [{ const: "", title: "不导入" }, { const: "x", title: "X" }] }] }, plain: { type: "string" } } } } };
  assert.deepEqual(choicesAt(schema, "/mapping/a~1b"), [{ value: "", title: "不导入" }, { value: "x", title: "X" }]);
  assert.equal(choicesAt(schema, "/mapping/plain"), null);
  assert.equal(choicesAt(schema, "/nope"), null);
});

test("通知：成员要导入含个人信息的文件 / 请所有者同意类型保存个人信息；点开去本体", () => {
  const n = { kind: "setup_request" as const, actorName: "小李", assetId: "ontology_1", assetAvailable: true, data: { topic: "ontology_consent", assetKind: "ontology", name: "达人", file: "达人.csv" } };
  assert.equal(notificationText(n), "小李 想把含个人信息的文件「达人.csv」导入「达人」，等你同意");
  assert.equal(notificationText({ ...n, data: { ...n.data, file: undefined } }), "小李 请你同意「达人」保存个人信息");
  assert.deepEqual(notificationTarget(n), { name: "ontologyScene", id: "ontology_1" });
});

test("数据状态「空」：下一步是上传文件导入；确认卡摘要与步骤名", () => {
  const s = typeDataStatus({ name: "influencer", origin: "native", sources: [] }, { integrations: [], connections: {}, settings: {}, hasData: () => false })!;
  assert.equal(s.key, "empty");
  assert.match(s.detail, /上传文件导入/);
  const sum = summarizeApproval("import_objects", {}, [], { component: "diff", data: { rows: [], ontologyImport: { type: "达人" } }, impact: [], editable: [], schema: {}, fields: {}, warnings: [] });
  assert.equal(sum?.title, "导入数据到「达人」");
  const label = createLabeler([]);
  assert.equal(label("import_objects", {}).name, "导入数据");
  assert.equal(label("preview_import", {}).name, "预览导入");
});

test("建议要不要标「请核对」：用的是建议、且得分 < 0.85", () => {
  assert.equal(needsCheck({ suggested: "name", score: 0.7 }, "name"), true);
  assert.equal(needsCheck({ suggested: "name", score: 0.95 }, "name"), false);
  assert.equal(needsCheck({ suggested: "name", score: 0.7 }, "code"), false, "用户自己改的不标");
});

test("个人信息属性的查询限制（纯函数）与界面筛选只给「等于 / 为空」", async () => {
  const { piiQueryProblem } = await import("../shared/ontology/pii.ts");
  const { whereConditions } = await import("../shared/ontology/where.ts");
  const { piiFilterOps } = await import("../src/features/ontology/objectsModel.ts");
  const props = [{ name: "email", title: "邮箱", pii: "contact" as const }, { name: "n", title: "名称" }];
  const p = (q: object) => piiQueryProblem(props, q, whereConditions)?.code ?? null;
  assert.equal(p({ where: { email: "a@b.c" } }), null);
  assert.equal(p({ where: { email: { in: ["a@b.c"] } } }), null);
  assert.equal(p({ where: { n: { contains: "x" } }, sort: "-n" }), null, "别的属性不受影响");
  assert.equal(p({ where: { email: { contains: "a" } } }), "pii_filter");
  assert.equal(p({ sort: "-email" }), "pii_sort");
  assert.equal(p({ sort: { column: "email", direction: "desc" } }), "pii_sort");
  assert.equal(p({ groupBy: { column: "email" } }), "pii_group");
  assert.equal(p({ metrics: [{ op: "min", column: "email" }] }), "pii_metric");
  assert.equal(p({ metrics: [{ op: "count", column: "email" }] }), null);
  assert.deepEqual(piiFilterOps({ type: "email" }), ["eq", "empty"]);
});

test("「待处理」里同意保存先看同意书：哪些列、存在哪、谁能看、Agent 只看打码值（走查 8：一键就同意了）", async () => {
  const { typeConsentLines } = await import("../src/features/ontology/ConsentsPanel.tsx");
  const def = { types: [{ name: "talent", title: "达人", kind: "entity", origin: "native", storage: "stored", primaryKey: ["id"], titleProperty: "id", properties: [{ name: "id", title: "编号", type: "identifier" }, { name: "wechat", title: "联系人微信", type: "text", pii: "contact" }] }] } as any;
  const lines = typeConsentLines(def, "talent", "公共本体");
  assert.ok(lines.some((l) => l.includes("联系人微信")), JSON.stringify(lines));
  assert.ok(lines.some((l) => l.includes("公共本体")));
  assert.ok(lines.some((l) => l.includes("谁能看")));
  assert.ok(lines.some((l) => l.includes("Agent 只能看到打码后的值")));
});

test("「个人信息与同意」只列当前本体的条目：本体自己的，加上场景引用的公共类型；别的本体的不列（走查 11 S5）", async () => {
  const { consentInScope } = await import("../src/features/ontology/importModel.ts");
  const scope = { ontologyId: "scene_c", core: { id: "core_1", types: ["store"] } };
  assert.equal(consentInScope({ ontologyId: "scene_c", type: "scene_c.member" }, scope), true);
  assert.equal(consentInScope({ ontologyId: "core_1", type: "store" }, scope), true, "场景引用的公共类型");
  assert.equal(consentInScope({ ontologyId: "core_1", type: "influencer" }, scope), false, "公共本体里场景没引用的类型");
  assert.equal(consentInScope({ ontologyId: "scene_a", type: "member_points.member" }, scope), false, "别的场景");
  assert.equal(consentInScope({ ontologyId: "core_1", type: "influencer" }, { ontologyId: "core_1" }), true, "公共本体页看公共本体自己的");
});

test("走查 12 S5：同意记录里属性没标成个人信息的，写明按原样保存；「N 项等所有者同意」和列出来的条数一致", () => {
  const c = { id: "oc", version: 1, scope: { kind: "upload_import" as const, ontologyId: "o", type: "store", typeTitle: "门店", properties: ["manager"], file: "门店.csv", rows: 8 }, text: [], signedBy: "u", signedAt: 0, revokedAt: null };
  const title = (_t: string, p: string) => (p === "manager" ? "店长" : p);
  assert.equal(consentLine(c, title, () => false), "「门店」· 店长 · 来自「门店.csv」8 行 · 没标成个人信息，按原样保存，界面和 Agent 都能看到原值");
  assert.equal(consentLine(c, title, () => true), "「门店」· 店长 · 来自「门店.csv」8 行");
  // 同一个类型两个属性没同意：界面按类型列一行「查看并同意」，计数也按类型
  const issue = (type: string, name: string) => ({ code: "native_pii", severity: "error" as const, path: `types.${type}.properties.${name}`, message: "", params: { type, name } });
  assert.equal(consentsWaiting(0, [issue("member", "name"), issue("member", "phone")]), 1);
  assert.equal(consentsWaiting(2, [issue("member", "name"), issue("order", "phone")]), 4);
});
