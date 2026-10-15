/** 安装、授权、Agent 插槽、目录（spec 2026-10-06 §2.2 / §2.5 / §6）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("apps-installs");
const { startAppsPlatform, addMember, addAgent, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const { updateResource } = await import("../server/store");
const apps = await import("../server/engine/apps/installs");

const workspaceId = "ws_apps_inst";
const { ctx: a } = await seedWorkspace({ workspaceId, userId: "u_inst_a", name: "Inst" });
const b = await addMember(workspaceId, "u_inst_b");
const agentA = await addAgent(a, "写作助手");
const agentB = await addAgent(a, "另一个助手");
const manifest = { agents: { writer: { description: "写周报" } }, permissions: ["agents.chat:writer", "data.user"] };

const share = async (ref: string, visibility: "private" | "workspace") => apps.setVisibility(a, apps.parseAppRef(ref), visibility);

test("parseAppRef 只接受 res:<资产 id> 与 store:<上架 id>", () => {
  assert.equal(apps.parseAppRef("res:artifact_x1"), "res:artifact_x1");
  assert.equal(apps.parseAppRef("store:listing_1"), "store:listing_1");
  for (const bad of ["artifact_x", "res:", "shop:x", "res:a/b", "res:../x"]) assert.throws(() => apps.parseAppRef(bad), (e: any) => e.status === 400, bad);
});

test("作者发布后自动安装并固定：全部权限已授权、插槽绑定到创建时的 Agent", async () => {
  const app = await publishTestApp(a, "weekly", manifest);
  const ref = apps.refOf(app.id);
  await apps.autoInstallForCreator(a, ref, { writer: agentA });
  const st = await apps.getInstall(a, ref);
  assert.equal(st.installed, true);
  assert.equal(st.pinned, true);
  assert.deepEqual(st.grantedScopes.sort(), ["agents.chat:writer", "data.user"]);
  assert.deepEqual(st.pendingScopes, []);
  assert.deepEqual(st.agentBindings, { writer: agentA });
  assert.deepEqual(st.unboundSlots, []);
  assert.deepEqual((await apps.pinnedApps(a)).map((p) => p.ref), [ref]);
});

test("别人：分享前装不了（看不到）；分享后能装，插槽要自己绑定，绑定必须是本空间的 Agent", async () => {
  const app = await publishTestApp(a, "shared-weekly", manifest);
  const ref = apps.refOf(app.id);
  await assert.rejects(apps.install(b, ref, {}), (e: any) => e.status === 404);
  await share(ref, "workspace");
  const st = await apps.install(b, ref, {});
  assert.equal(st.installed, true);
  assert.equal(st.pinned, true, "安装即固定到菜单");
  assert.deepEqual(st.unboundSlots, ["writer"]);
  await assert.rejects(apps.install(b, ref, { agentBindings: { writer: "agent_nope" } }), (e: any) => e.status === 404);
  await assert.rejects(apps.install(b, ref, { agentBindings: { reader: agentB } }), (e: any) => e.status === 400 && /reader/.test(e.message));
  const bound = await apps.install(b, ref, { agentBindings: { writer: agentB } });
  assert.deepEqual(bound.agentBindings, { writer: agentB });
  assert.deepEqual(bound.unboundSlots, []);
});

test("新版本多申请的权限在确认前不生效，原有权限照常；再次 install 即确认", async () => {
  const app = await publishTestApp(a, "grow", { permissions: ["data.user"] });
  const ref = apps.refOf(app.id);
  await share(ref, "workspace");
  await apps.install(b, ref, {});
  await publishTestApp(a, "grow", { permissions: ["data.user", "data.shared"] });
  const loaded = await apps.loadApp(b, ref);
  const st = await apps.getInstall(b, ref);
  assert.equal(loaded.version, 2);
  assert.deepEqual(st.pendingScopes, ["data.shared"]);
  assert.deepEqual(apps.effectiveScopes(loaded, st), ["data.user"]);
  const confirmed = await apps.install(b, ref, {});
  assert.deepEqual(confirmed.pendingScopes, []);
  assert.deepEqual(apps.effectiveScopes(loaded, confirmed).sort(), ["data.shared", "data.user"]);
});

test("撤销权限：撤销的不算待确认、确认新版本时不会被重新授予，只能主动恢复；取消固定、调整顺序（审查 I6）", async () => {
  const app = await publishTestApp(a, "tune", { permissions: ["data.user", "user.read"] });
  const ref = apps.refOf(app.id);
  await apps.autoInstallForCreator(a, ref, {});
  const st = await apps.updateInstall(a, ref, { revoke: ["user.read"], pinned: false, position: 7 });
  assert.deepEqual(st.grantedScopes, ["data.user"]);
  assert.deepEqual(st.revokedScopes, ["user.read"]);
  assert.deepEqual(st.pendingScopes, [], "主动撤销的不触发授权页");
  assert.equal(st.pinned, false);
  assert.equal(st.position, 7);
  assert.ok(!(await apps.pinnedApps(a)).some((p) => p.ref === ref));
  await publishTestApp(a, "tune", { permissions: ["data.user", "user.read", "data.shared"] });
  assert.deepEqual((await apps.getInstall(a, ref)).pendingScopes, ["data.shared"]);
  const confirmed = await apps.install(a, ref, {});
  assert.deepEqual(confirmed.grantedScopes.sort(), ["data.shared", "data.user"], "确认新版本不会重新授予撤销过的");
  const restored = await apps.updateInstall(a, ref, { grant: ["user.read"] });
  assert.deepEqual(restored.revokedScopes, []);
  assert.ok(restored.grantedScopes.includes("user.read"));
});

test("取消分享：安装者那边变为不可用（说明原因），数据与安装保留；重新分享恢复", async () => {
  const app = await publishTestApp(a, "toggle-share", { permissions: ["data.user"] });
  const ref = apps.refOf(app.id);
  await share(ref, "workspace");
  await apps.install(b, ref, {});
  await share(ref, "private");
  const off = await apps.loadApp(b, ref);
  assert.equal(off.available, false);
  assert.match(off.unavailableReason!, /不再分享/);
  assert.equal((await apps.getInstall(b, ref)).installed, true);
  await share(ref, "workspace");
  assert.equal((await apps.loadApp(b, ref)).available, true);
  await assert.rejects(apps.setVisibility(b, ref, "private"), (e: any) => e.status === 403, "只有作者能改分享");
});

test("已下线的应用不可用", async () => {
  const app = await publishTestApp(a, "down-app");
  const ref = apps.refOf(app.id);
  await apps.autoInstallForCreator(a, ref, {});
  await updateResource(a, app.id, app.name, { ...app.data, unpublishedAt: Date.now() });
  const l = await apps.loadApp(a, ref);
  assert.equal(l.available, false);
  assert.match(l.unavailableReason!, /停用/);
  // 走查 CSE：侧栏与应用页分得清「作者下线了」（能编辑的人可以重新上线）和「不再分享」
  assert.equal((await apps.pinnedApps(a)).find((p) => p.ref === ref)?.unavailable, "offline");
  assert.equal((await apps.summaryOf(a, l)).unavailable, "offline");
});

test("目录：mine / installed / 安装数 / 作者名；看不到别人的私有应用", async () => {
  const mine = await publishTestApp(a, "catalog-a");
  const privateOfB = await publishTestApp(b, "catalog-b-private");
  const refA = apps.refOf(mine.id);
  await share(refA, "workspace");
  await apps.autoInstallForCreator(a, refA, {});
  await apps.install(b, refA, {});
  const forB = await apps.catalog(b);
  const entry = forB.find((x) => x.ref === refA)!;
  assert.equal(entry.mine, false);
  assert.equal(entry.installed, true);
  assert.equal(entry.installs, 2);
  assert.equal(entry.ownerName, "u_inst_a");
  assert.ok(forB.some((x) => x.ref === apps.refOf(privateOfB.id) && x.mine));
  assert.ok(!(await apps.catalog(a)).some((x) => x.ref === apps.refOf(privateOfB.id)));
});

test("removeAppEverywhere 清掉安装与数据", async () => {
  const app = await publishTestApp(a, "to-delete", { permissions: ["data.user"] });
  const ref = apps.refOf(app.id);
  await apps.autoInstallForCreator(a, ref, {});
  const { dataSet } = await import("../server/engine/apps/app-data");
  await dataSet({ appRef: ref, workspaceId, userId: a.userId, ctx: a, appName: "to-delete" }, "k", 1);
  assert.equal(await countRows("asset_tables", { appRef: ref }), 1, "应用数据是一张数据表资产");
  await apps.removeAppEverywhere(workspaceId, ref);
  assert.equal(await countRows("app_installs", { appRef: ref }), 0);
  assert.equal(await countRows("asset_tables", { appRef: ref }), 0);
  assert.equal(await countRows("assets", { kind: "table", workspaceId }), 0, "数据表资产一并删除");
});

test("图标：发布时把 manifest.icon 内联成 data URL（主应用 CSP 只允许 data: 图片）；太大或格式不对就不带", async () => {
  const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
  const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
  const { parseManifest } = await import("../server/engine/apps/manifest");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  const app = await publishFilesAsApp(a, platformPublishConfig()!, "with-icon", { "/index.html": Buffer.from("<h1/>"), "/icon.svg": Buffer.from(svg) }, {
    manifest: parseManifest({ manifestVersion: 2, name: "带图标", icon: "icon.svg" }),
  });
  assert.equal(app.data.iconData, `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
  const entry = (await apps.catalog(a)).find((x) => x.ref === apps.refOf(app.id))!;
  assert.equal(entry.iconUrl, app.data.iconData);
  const big = await publishFilesAsApp(a, platformPublishConfig()!, "big-icon", { "/index.html": Buffer.from("<h1/>"), "/icon.png": Buffer.alloc(70 * 1024) }, {
    manifest: parseManifest({ manifestVersion: 2, name: "大图标", icon: "icon.png" }),
  });
  assert.equal(big.data.iconData, undefined);
  assert.equal((await apps.catalog(a)).find((x) => x.ref === apps.refOf(big.id))!.iconUrl, undefined);
});

test("图标：模板自带的中性占位图标（data-kumi-placeholder）不内联——没换图标的应用由 Kumi 画首字 + 底色", async () => {
  const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
  const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
  const { parseManifest } = await import("../server/engine/apps/manifest");
  const { readFileSync } = await import("node:fs");
  const placeholder = readFileSync(new URL("../server/engine/builtin-skills/app-creator/templates/vite-ts/public/icon.svg", import.meta.url));
  const app = await publishFilesAsApp(a, platformPublishConfig()!, "placeholder-icon", { "/index.html": Buffer.from("<h1/>"), "/icon.svg": placeholder }, {
    manifest: parseManifest({ manifestVersion: 2, name: "没换图标", icon: "icon.svg" }),
  });
  assert.equal(app.data.iconData, undefined);
  assert.equal((await apps.catalog(a)).find((x) => x.ref === apps.refOf(app.id))!.iconUrl, undefined);
});

test("菜单排序一次提交：按给定顺序重排固定的应用（原子操作）；不是自己固定的应用忽略", async () => {
  const x = await publishTestApp(a, "order-x");
  const y = await publishTestApp(a, "order-y");
  const z = await publishTestApp(a, "order-z");
  for (const app of [x, y, z]) await apps.autoInstallForCreator(a, apps.refOf(app.id), {});
  const want = [apps.refOf(z.id), apps.refOf(x.id), apps.refOf(y.id)];
  await apps.reorderPinned(a, [...want, "res:artifact_not_mine"]);
  const got = (await apps.pinnedApps(a)).map((p) => p.ref).filter((r) => want.includes(r as any));
  assert.deepEqual(got, want);
});

test("审查 M3：排序请求里有重复的 ref 时，位置号仍然连续", async () => {
  const p1 = await publishTestApp(a, "dup-order-1");
  const p2 = await publishTestApp(a, "dup-order-2");
  for (const p of [p1, p2]) await apps.autoInstallForCreator(a, apps.refOf(p.id), {});
  const r1 = apps.refOf(p1.id), r2 = apps.refOf(p2.id);
  await apps.reorderPinned(a, [r2, r2, r1]);
  const pinned = await apps.pinnedApps(a);
  assert.deepEqual(pinned.map((p) => p.position), pinned.map((_, i) => i));
  assert.ok(pinned.findIndex((p) => p.ref === r2) < pinned.findIndex((p) => p.ref === r1));
});

test("侧边栏固定的应用带菜单要的信息：来源、版本、可见范围、能不能编辑、是不是自己的（应用菜单不用再取详情）", async () => {
  const app = await publishTestApp(a, "menu-info", { permissions: ["data.user"] });
  const ref = apps.refOf(app.id);
  await apps.install(a, ref, {});
  const mine = (await apps.pinnedApps(a)).find((p) => p.ref === ref)!;
  assert.deepEqual({ source: mine.source, version: mine.version, visibility: mine.visibility, canEdit: mine.canEdit, mine: mine.mine }, { source: "workspace", version: 1, visibility: "private", canEdit: true, mine: true });
  await share(ref, "workspace");
  await apps.install(b, ref, {});
  const theirs = (await apps.pinnedApps(b)).find((p) => p.ref === ref)!;
  assert.deepEqual({ visibility: theirs.visibility, canEdit: theirs.canEdit, mine: theirs.mine }, { visibility: "workspace", canEdit: false, mine: false }, "成员只能查看：没有编辑权，不是作者");
});

test("应用摘要带当前版本的发布时间（应用页等新版本在线上生效后再换，稳定性走查 P2-4）", async () => {
  const before = Date.now();
  const app = await publishTestApp(a, "published-at", { permissions: ["data.user"] });
  const ref = apps.refOf(app.id);
  await apps.install(a, ref, {});
  // 应用详情（GET /apps/:ref）与目录用同一份摘要
  const s = (await apps.catalog(a)).find((p) => p.ref === ref)!;
  assert.equal(typeof s.publishedAt, "number");
  assert.ok(s.publishedAt! >= before && s.publishedAt! <= Date.now(), String(s.publishedAt));
});
