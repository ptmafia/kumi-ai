/** 应用的前端纯逻辑：目录分组、授权判断（spec 2026-10-06 §3 / §6）。宿主协议见 tests/ui-host.test.ts。 */
import test from "node:test";
import assert from "node:assert/strict";
import { appsForTab, needsConsent, APP_TAB_LABEL } from "../src/features/apps/model.ts";

const summary = (o: any) => ({ ref: "res:a", source: "workspace", name: "A", description: "", url: "https://a.example/", ownerId: "u1", ownerName: "u1", version: 1, visibility: "private", installs: 0, installed: false, pinned: false, mine: false, available: true, ...o });

test("目录分组：推荐 = 别人分享的；我的 = 我创建的；已安装", () => {
  const list = [
    summary({ ref: "res:mine", mine: true, visibility: "workspace", installed: true }),
    summary({ ref: "res:shared", visibility: "workspace" }),
    summary({ ref: "res:gone", visibility: "private", installed: true, available: false }),
  ];
  assert.deepEqual(appsForTab(list as any, "discover").map((x) => x.ref), ["res:shared"]);
  assert.deepEqual(appsForTab(list as any, "mine").map((x) => x.ref), ["res:mine"]);
  assert.deepEqual(appsForTab(list as any, "installed").map((x) => x.ref), ["res:mine", "res:gone"]);
  assert.equal(APP_TAB_LABEL.discover, "探索", "页面标题「全部应用」下的第一个页签（UX 审查 #27）");
});

test("needsConsent：没装、有待确认权限、或插槽没绑定时要先过授权页", () => {
  const install = { installed: true, pinned: true, position: 0, grantedScopes: [], pendingScopes: [], agentBindings: {}, unboundSlots: [] };
  assert.equal(needsConsent({ install } as any), false);
  assert.equal(needsConsent({ install: { ...install, installed: false } } as any), true);
  assert.equal(needsConsent({ install: { ...install, pendingScopes: ["data.user"] } } as any), true);
  assert.equal(needsConsent({ install: { ...install, unboundSlots: ["writer"] } } as any), true);
});

test("缺权限的下一步（走查周报助手）：申请了→授予；没申请且能编辑→简单权限一键补上、要另外声明的让 Kumi 修；不能编辑→找作者；与服务端可补的权限一致", async () => {
  const { permissionFixFor, DECLARABLE_SCOPES } = await import("../src/features/apps/model.ts");
  const { KNOWN_SCOPES } = await import("../server/engine/apps/manifest.ts");
  assert.deepEqual([...DECLARABLE_SCOPES].sort(), [...KNOWN_SCOPES].sort());
  const ws = { source: "workspace", canEdit: true } as const;
  const d = (scope: string, declared: boolean) => ({ scope, label: scope, declared });
  assert.equal(permissionFixFor(ws, d("data.user", true), true), "grant");
  assert.equal(permissionFixFor({ source: "store", canEdit: false }, d("data.user", true), false), "grant", "授予是使用者自己的事，谁都能点");
  assert.equal(permissionFixFor(ws, d("data.user", false), true), "declare");
  assert.equal(permissionFixFor(ws, d("agents.chat:writer", false), true), "iterate");
  assert.equal(permissionFixFor({ source: "workspace", canEdit: false }, d("data.user", false), true), "ask_owner");
  assert.equal(permissionFixFor(ws, d("data.user", false), false), "ask_owner", "工作空间查看者不能改应用");
  assert.equal(permissionFixFor({ source: "store", canEdit: false }, d("data.user", false), true), "ask_owner");
});
