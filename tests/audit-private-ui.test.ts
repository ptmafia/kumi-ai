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
