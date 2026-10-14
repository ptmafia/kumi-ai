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
  assert.equal(APP_TAB_LABEL.discover, "探索", "与页面标题「探索应用」一致（UX 审查 #27）");
});

test("needsConsent：没装、有待确认权限、或插槽没绑定时要先过授权页", () => {
  const install = { installed: true, pinned: true, position: 0, grantedScopes: [], pendingScopes: [], agentBindings: {}, unboundSlots: [] };
  assert.equal(needsConsent({ install } as any), false);
  assert.equal(needsConsent({ install: { ...install, installed: false } } as any), true);
  assert.equal(needsConsent({ install: { ...install, pendingScopes: ["data.user"] } } as any), true);
  assert.equal(needsConsent({ install: { ...install, unboundSlots: ["writer"] } } as any), true);
});
