/**
 * 日文设计评审 C 组的服务端接口：账号设置（改名、改密码并让其他登录失效）、审计筛选 / 名字 / CSV 导出、
 * 邀请链接重新生成、分享设置里的公开链接计数、公开链接页的上下文与 noindex、注册时默认工作空间名。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("account-audit-sharing");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const { _resetLoginLimitsForTests } = await import("../server/auth.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const repo = await import("../server/assets/repo");
const { addMember } = await import("./helpers/apps.ts");

const ws = "ws_c";
await seedWorkspace({ workspaceId: ws, userId: "u_c_owner", name: "市场部" });
const alice = await addMember(ws, "u_c_alice", "editor");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_c_owner");
const ALICE = await cookieOf("u_c_alice");
const call = async (cookie: string | null, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => {
  const h: Record<string, string> = { "content-type": "application/json", origin: base, "x-workspace-id": ws, ...headers };
  if (cookie) h.cookie = cookie;
  const r = await fetch(base + "/api" + path, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* CSV */
  }
  return { status: r.status, body: json, text, headers: r.headers };
};
const setCookie = (h: Headers) => /^([^;]+)/.exec(h.get("set-cookie") ?? "")?.[1] ?? "";

test("注册：默认工作空间名按语言带上名字（日文「{name}さんのワークスペース」）；改显示名；改密码要核对当前密码，成功后只保留当前登录", async () => {
  process.env.ALLOW_SIGNUP = "true";
  await _resetLoginLimitsForTests();
  const signup = await call(null, "/auth/signup", "POST", { email: "yamada@example.com", name: "山田", password: "first-password-1" }, { "accept-language": "ja" });
  delete process.env.ALLOW_SIGNUP;
  assert.equal(signup.status, 200, signup.text);
  const userId = signup.body.user.id;
  const first = setCookie(signup.headers);
  const boot = await call(first, "/bootstrap", "GET", undefined, { "x-workspace-id": "" });
  assert.equal(boot.body.workspace.name, "山田さんのワークスペース");

  // 改名：去首尾空格；空名字 400
  assert.equal((await call(first, "/auth/profile", "PATCH", { name: "  山田 太郎 " })).body.name, "山田 太郎");
  assert.equal((await findRow("users", { id: userId })).name, "山田 太郎");
  assert.equal((await call(first, "/auth/profile", "PATCH", { name: "   " })).status, 400);
  assert.equal((await call(null, "/auth/profile", "PATCH", { name: "x" })).status, 401);

  // 另一台设备登录
  const login = await call(null, "/auth/login", "POST", { email: "yamada@example.com", password: "first-password-1" });
  const second = setCookie(login.headers);
  assert.ok(second && second !== first);

  // 当前密码不对：400（不是 401，前端不会当成登录过期），两边登录都还在
  const wrong = await call(first, "/auth/password", "POST", { current: "nope-nope-nope", next: "second-password-2" }, { "accept-language": "ja" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, "現在のパスワードが正しくありません");
  assert.equal((await call(first, "/auth/password", "POST", { current: "first-password-1", next: "short" })).status, 400, "新密码长度与注册一致");
  assert.equal((await call(first, "/auth/password", "POST", { current: "first-password-1", next: "first-password-1" })).status, 400, "不能与当前相同");
  assert.equal((await call(second, "/auth/status")).body.user?.id, userId);

  const ok = await call(first, "/auth/password", "POST", { current: "first-password-1", next: "second-password-2" });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.signedOutSessions, 1);
  assert.equal((await call(first, "/auth/status")).body.user?.id, userId, "发起修改的登录保留");
  assert.equal((await call(second, "/auth/status")).body.user, null, "其他设备的登录失效");
  await _resetLoginLimitsForTests();
  assert.equal((await call(null, "/auth/login", "POST", { email: "yamada@example.com", password: "first-password-1" })).status, 401);
  assert.equal((await call(null, "/auth/login", "POST", { email: "yamada@example.com", password: "second-password-2" })).status, 200);
});

test("邀请链接重新生成：旧链接作废、新链接可用、记审计；过期的邀请也列出来并能重新生成；只有所有者", async () => {
  const inv = await import("../server/invites");
  const ownerCtx = { workspaceId: ws, userId: "u_c_owner", role: "owner" as const };
  const old = await inv.createInvite(ownerCtx, { email: "late@example.com", role: "viewer" }, { ttlMs: -1 });
  const list = await call(OWNER, "/members/invites");
  assert.ok(list.body.some((i: any) => i.id === old.invite.id), "过期的也在列表里");
  assert.equal((await call(ALICE, `/members/invites/${old.invite.id}/reissue`, "POST", {})).status, 403);
  const r = await call(OWNER, `/members/invites/${old.invite.id}/reissue`, "POST", {});
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.inviteUrl, /#\/invite\/[\w-]{16,}$/);
  assert.equal(r.body.invite.email, "late@example.com");
  assert.equal(r.body.invite.role, "viewer");
  assert.ok(r.body.invite.expiresAt > Date.now());
  const token = r.body.inviteUrl.split("/").pop();
  assert.equal((await inv.inviteInfo(token)).email, "late@example.com");
  await assert.rejects(inv.inviteInfo(old.token), (e: any) => e.status === 410);
  assert.equal((await call(OWNER, `/members/invites/${old.invite.id}/reissue`, "POST", {})).status, 404, "已作废的不能再生成");
  const audit = await call(OWNER, "/audit?action=member.invite.reissue");
  assert.equal(audit.body.entries.length, 1);
  assert.equal(audit.body.entries[0].targetName, "late@example.com");
  assert.equal(audit.body.entries[0].detail.previous, old.invite.id);
});

test("分享设置：GET 返回开关与有效公开链接数（撤销、过期的不算）；开、关都记审计；只有所有者", async () => {
  assert.equal((await call(ALICE, "/settings/sharing")).status, 403);
  assert.deepEqual((await call(OWNER, "/settings/sharing")).body, { publicLinks: false, activePublicLinks: 0 });
  assert.equal((await call(OWNER, "/settings/sharing", "PATCH", { publicLinks: true })).status, 200);
  const p = await repo.createAsset(alice, "page", "公开页", { content: "<p>x</p>" });
  const a = await call(ALICE, `/assets/${p.id}/links`, "POST", { audience: "public" });
  const b = await call(ALICE, `/assets/${p.id}/links`, "POST", { audience: "public", expiresInDays: 7 });
  await call(ALICE, `/assets/${p.id}/links`, "POST", { audience: "workspace" });
  assert.equal((await call(OWNER, "/settings/sharing")).body.activePublicLinks, 2);
  await call(ALICE, `/assets/${p.id}/links/${a.body.id}`, "DELETE");
  assert.deepEqual((await call(OWNER, "/settings/sharing")).body, { publicLinks: true, activePublicLinks: 1 });

  // 公开链接页：noindex、上下文（工作空间、分享者、有效期），不带邮箱与 ID
  const pub = await call(null, `/public/links/${b.body.token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(pub.body.workspaceName, "市场部");
  assert.equal(pub.body.sharedBy, "u_c_alice");
  assert.ok(pub.body.expiresAt > Date.now());
  assert.doesNotMatch(pub.text, /example\.com|u_c_alice@/);
  assert.equal((await call(null, "/public/links/garbage-token-garbage")).headers.get("x-robots-tag"), "noindex, nofollow", "无效链接也不收录");

  assert.equal((await call(OWNER, "/settings/sharing", "PATCH", { publicLinks: false })).status, 200);
  const log = await call(OWNER, "/audit?action=settings.sharing");
  assert.deepEqual(
    log.body.entries.map((e: any) => [e.detail.publicLinks, e.detail.activePublicLinks]),
    [
      [false, 1],
      [true, 0],
    ],
  );
});

test("审计：按操作、操作人、时间筛选；补上操作人与对象名字（资产被删了也有名字）；CSV 导出带 BOM、同样的筛选、只有所有者", async () => {
  // 共享给成员的页面：所有者看得到名字；成员私有的页面：所有者在审计里看得到名称（元数据，合规追溯需要），看不到内容与记下的细节（K-19）
  const pg = await repo.createAsset(alice, "page", "周报", { content: "<p>x</p>" }, { visibility: "view" });
  await call(ALICE, `/assets/${pg.id}`, "PATCH", { name: "周报 v2" });
  const secret = await repo.createAsset(alice, "page", "裁员计划", { content: "<p>x</p>" });
  await call(ALICE, `/assets/${secret.id}`, "PATCH", { name: "裁员计划 v2" });
  const hidden = (await call(OWNER, "/audit")).body.entries.find((e: any) => e.action === "asset.update" && e.target === secret.id);
  assert.equal(hidden.targetName, "裁员计划 v2", "所有者看得到私有资产的名称");
  assert.equal(hidden.targetHidden, undefined);
  assert.equal(hidden.targetPrivate, true);
  assert.equal(hidden.targetAvailable, false, "名称可见，但打不开（看不到内容）");
  assert.deepEqual(hidden.detail, {}, "记下的细节不返回");
  const csvHidden = await fetch(base + "/api/audit/export.csv", { headers: { cookie: OWNER, "x-workspace-id": ws } }).then((r) => r.text());
  assert.ok(csvHidden.includes("裁员计划 v2"), "CSV 里同样有名称");
  const all = await call(OWNER, "/audit");
  assert.equal(all.status, 200);
  const upd = all.body.entries.find((e: any) => e.action === "asset.update" && e.target === pg.id);
  assert.equal(upd.actorName, "u_c_alice");
  assert.equal(upd.targetName, "周报 v2");
  assert.equal(upd.targetKind, "page");
  assert.equal(upd.targetAvailable, true);

  const byAlice = await call(OWNER, "/audit?actor=u_c_alice");
  assert.ok(byAlice.body.entries.length > 0 && byAlice.body.entries.every((e: any) => e.userId === "u_c_alice"));
  const future = await call(OWNER, `/audit?from=${Date.now() + 86400000}`);
  assert.deepEqual(future.body.entries, []);
  const past = await call(OWNER, `/audit?to=1`);
  assert.deepEqual(past.body.entries, []);

  await call(ALICE, `/assets/${pg.id}`, "DELETE");
  const trashed = (await call(OWNER, "/audit?action=asset.update")).body.entries.find((e: any) => e.target === pg.id);
  assert.equal(trashed.targetAvailable, false, "进了回收站：不能点开，名字还在");
  assert.equal(trashed.targetName, "周报 v2");

  assert.equal((await call(ALICE, "/audit/export.csv")).status, 403);
  const csv = await call(OWNER, "/audit/export.csv?actor=u_c_alice&tz=Asia/Tokyo", "GET", undefined, { "accept-language": "ja" });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") ?? "", /^text\/csv; charset=utf-8/);
  assert.match(csv.headers.get("content-disposition") ?? "", /attachment; filename="audit-\d{4}-\d{2}-\d{2}\.csv"/);
  const raw = Buffer.from(await (await fetch(base + "/api/audit/export.csv", { headers: { cookie: OWNER, "x-workspace-id": ws } })).arrayBuffer());
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM");
  const lines = csv.text.replace(/^﻿/, "").trim().split("\r\n");
  assert.equal(lines[0], "日時,操作者,操作者 ID,操作,操作コード,対象,対象 ID,詳細");
  assert.ok(lines.length > 1);
  for (const l of lines.slice(1)) assert.match(l, /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2},u_c_alice,u_c_alice,/);
  assert.ok(lines.some((l) => l.includes(",アセットを変更,asset.update,ページ「") || l.includes(",asset.update,")));
});

test("审计：评估集的对象按资产补名字与类型（不显示 evalset ID），能点开", async () => {
  const set = await call(OWNER, "/evals/sets", "POST", { name: "客服回归" });
  assert.equal(set.status, 201);
  const e = (await call(OWNER, "/audit?action=eval.set.create")).body.entries.find((x: any) => x.target === set.body.id);
  assert.equal(e.targetName, "客服回归");
  assert.equal(e.targetKind, "evalset");
  assert.equal(e.targetAvailable, true);
});

test("审计（K-19）：系统集成、开始做应用的对象是资产（集成、会话），按资产补名字，不露出 integration_ / session_ ID", async () => {
  const { audit } = await import("../server/store");
  const conv = await repo.createAsset(alice, "conversation", "活动报名页", {}, { visibility: "view" });
  const integ = await repo.createAsset({ workspaceId: ws, userId: "u_c_owner", role: "owner" }, "integration", "Google Sheets", {}, { visibility: "view" });
  await audit({ workspaceId: ws, userId: "u_c_alice", role: "editor" }, "app.build.start", conv.id, { mode: "describe" });
  await audit({ workspaceId: ws, userId: "u_c_alice", role: "editor" }, "integration.call", integ.id, { action: "read" });
  const entries = (await call(OWNER, "/audit")).body.entries;
  const build = entries.find((e: any) => e.action === "app.build.start" && e.target === conv.id);
  assert.equal(build.targetName, "活动报名页");
  assert.equal(build.targetKind, "conversation");
  const call_ = entries.find((e: any) => e.action === "integration.call" && e.target === integ.id);
  assert.equal(call_.targetName, "Google Sheets");
  assert.equal(call_.targetKind, "integration");
});
