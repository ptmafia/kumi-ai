// K-19：审计里的私有资产——所有者看到名称并标「非公开」（打不开），其他人只看到类型。
import test from "node:test";
import assert from "node:assert/strict";
import { auditTarget, type AuditEntry } from "../src/features/settings/audit/audit.ts";

const l = { members: [], keys: [], resources: [] };
const e = (o: Partial<AuditEntry>): AuditEntry => ({ id: "a", seq: 1, workspaceId: "w", userId: "u", action: "asset.share", target: "asset_1", detail: {}, createdAt: 0, ...o });

test("私有资产：所有者看到「目录「营销周报」（非公开）」；看不到名称时只写类型", () => {
  assert.deepEqual(auditTarget(e({ targetName: "营销周报", targetKind: "folder", targetPrivate: true, targetAvailable: false }), l), { text: "目录「营销周报」（非公开）", mono: false });
  assert.deepEqual(auditTarget(e({ targetKind: "folder", targetHidden: true }), l), { text: "目录（非公开）", mono: false });
  assert.deepEqual(auditTarget(e({ targetName: "营销周报", targetKind: "folder", targetAvailable: true }), l), { text: "目录「营销周报」", mono: false });
});

test("本体的发布、回滚：带上发布后的版本号", () => {
  assert.deepEqual(auditTarget(e({ action: "ontology.publish", targetName: "公共本体", targetKind: "ontology", detail: { v: 3 } }), l), { text: "本体「公共本体」 → v3", mono: false });
  assert.deepEqual(auditTarget(e({ action: "ontology.scenario.create", targetName: "大促", targetKind: "ontology", detail: {} }), l), { text: "本体「大促」", mono: false });
});

test("本体动作的审计：对象写成「动作「对象」」，不露对象编号（P1 营销人员通读：对象一栏是一串 ID）", async () => {
  const { auditTarget } = await import("../src/features/settings/audit/audit.ts");
  const l = { members: [], resources: [], keys: [] } as never;
  const row = { id: "1", seq: 1, at: 1, userId: "u", action: "ontology.action", target: "oo4tl5ayac6mjpqlm7yq3", detail: { action: "pause_campaign", title: "暂停广告活动", object: "双11 Meta m4" } } as never;
  assert.deepEqual(auditTarget(row, l), { text: "暂停广告活动「双11 Meta m4」", mono: false });
  const old = { id: "2", seq: 2, at: 1, userId: "u", action: "ontology.action", target: "oo4", detail: { action: "pause_campaign" } } as never;
  assert.deepEqual(auditTarget(old, l), { text: "oo4", mono: true }, "旧记录没有标题时照旧");
});

test("给 Agent 打开本体动作的审计：对象写 Agent 名字，不露 Agent 编号", async () => {
  const { auditTarget } = await import("../src/features/settings/audit/audit.ts");
  const l = { members: [], keys: [], resources: [{ id: "agent_1", kind: "agent", name: "投放分析" }] } as never;
  const row = { id: "3", seq: 3, at: 1, userId: "u", action: "ontology.agent_action.enable", target: "agent_1", detail: { action: "pause_campaign" } } as never;
  assert.deepEqual(auditTarget(row, l), { text: "Agent「投放分析」", mono: false });
});
