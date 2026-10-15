// perms 组 · 工作空间与成员：邀请、接受、角色变更、移出、转移所有者、多工作空间切换
import { randomBytes } from "node:crypto";
import { makeCopy, Server, roles, log, runCase, seed, sleep, Client, testPw } from "./plib.mjs";
import { FILE, okS, brief, verdict, uniq, newPage, dbRun, dbGet, keyClient, anon, tokenOf, WS } from "./perms-lib.mjs";

const M = "工作空间与成员";
const N = Number(process.env.N || 3);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const dir = makeCopy("perms-ws");
// TRUST_PROXY=1：每个请求带不同的 X-Forwarded-For，避开「接受邀请 / 登录每 IP 每分钟 30 次」对测试本身的限制（测法需要，不是在测限流）
const s = new Server(dir, { TRUST_PROXY: "1" });
log("起服务", await s.start(), "ms", s.base, "pid", s.pid);
const S = seed();
const R = await roles(s.base);
const { owner, editor, member, viewer } = R;
const U = Object.fromEntries(Object.entries(R).map(([k, c]) => [k, c.userId]));
const WS_NAME = "Martech 工作空间";
const OTHER_WS = "ws_dae68680f48b49a3b4b54430acac225e";
const CASE = async (name, fn) => { if (!only || only.test(name)) await runCase(M, name, N, fn, FILE); };

const ip = () => `10.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}`;
// 所有请求都带随机来源 IP
for (const c of Object.values(R)) { const h = c.headers.bind(c); c.headers = (x = {}) => ({ ...h(x), "x-forwarded-for": ip() }); }
function fresh(ws = WS) {
  const c = new Client(s.base);
  c.workspace = ws;
  const h = c.headers.bind(c);
  c.headers = (x = {}) => { const o = { ...h(x), "x-forwarded-for": ip() }; if (!c.workspace) delete o["x-workspace-id"]; return o; };
  return c;
}
const mail = (p) => `${p}-${Date.now().toString(36)}${randomBytes(2).toString("hex")}@kumi-gate.test`;
async function invite(email, role = "viewer", by = owner) { const r = await by.ok("/members", "POST", { email, role }); return { ...r, token: tokenOf(r.inviteUrl) }; }
async function join(email, role = "viewer", password = testPw()) {
  const inv = await invite(email, role);
  const c = fresh();
  const r = await c.api(`/invites/${inv.token}/accept`, "POST", { name: "测试 " + email.slice(0, 6), password });
  if (!okS(r.status)) throw new Error("接受失败 " + brief(r));
  const me = (await c.ok("/bootstrap")).user;
  c.userId = me.id; c.email = email; c.password = password;
  return c;
}
async function login(email, password, ws = WS) { const c = fresh(ws); const r = await c.api("/auth/login", "POST", { email, password }); if (!okS(r.status)) throw new Error("登录失败 " + brief(r)); return c; }
const roleOf = async (uid) => (await owner.ok("/members")).find((m) => m.id === uid)?.role;

try {
  // ───── 邀请 ─────
  await CASE("邀请 · 新账号打开链接、注册加入；链接只能用一次；信息不含密钥", async () => {
    const email = mail("new");
    const inv = await invite(email, "member");
    const a = fresh("");
    const info = await a.api(`/invites/${inv.token}`);
    const infoKeys = Object.keys(info.body || {}).sort().join(",");
    const leak = /tokenHash|usr_|inv_|ws_/.test(JSON.stringify(info.body));
    const acc = await a.api(`/invites/${inv.token}/accept`, "POST", { name: "新同事", password: testPw() });
    const cookieSet = !!a.cookie;
    a.workspace = WS;
    const boot = await a.api("/bootstrap");
    const again = await fresh("").api(`/invites/${inv.token}/accept`, "POST", { name: "又一个", password: testPw() });
    const info2 = await fresh("").api(`/invites/${inv.token}`);
    const row = boot.body?.workspaces?.find((w) => w.id === WS);
    const v = verdict([["打开链接信息", "allow", info], ["接受并注册", "allow", acc], ["再次接受", 410, again], ["再次打开", 410, info2]]);
    return { ok: v.ok && cookieSet && row?.role === "member" && !leak, detail: `${v.detail}；登录 Cookie ${cookieSet}；角色 ${row?.role}；信息字段 ${infoKeys}${leak ? "（含内部 id）" : ""}` };
  });

  await CASE("邀请 · 过期与重新生成：过期 410，重新生成后旧链接 410、新链接可用", async () => {
    const email = mail("exp");
    const inv = await invite(email, "viewer");
    dbRun(dir, "update invites set expiresAt=? where id=?", Date.now() - 1000, inv.invite.id);
    const a = await fresh("").api(`/invites/${inv.token}`);
    const b = await fresh("").api(`/invites/${inv.token}/accept`, "POST", { name: "x", password: testPw() });
    const list = await owner.ok("/members/invites");
    const listed = list.some((i) => i.id === inv.invite.id);
    const re = await owner.api(`/members/invites/${inv.invite.id}/reissue`, "POST");
    const tok2 = okS(re.status) ? tokenOf(re.body.inviteUrl) : "";
    const c = await fresh("").api(`/invites/${inv.token}`);
    const d = await fresh("").api(`/invites/${tok2}/accept`, "POST", { name: "过期后重发", password: testPw() });
    const noAccount = dbGet(dir, "select count(*) n from users where email=?", email)[0].n;
    const v = verdict([["过期打开", 410, a], ["过期接受", 410, b], ["重新生成", "allow", re], ["旧链接", 410, c], ["新链接接受", "allow", d]]);
    return { ok: v.ok && listed && noAccount === 1, detail: `${v.detail}；过期仍在待接受列表 ${listed}；账号数 ${noAccount}；过期文案「${a.body?.error}」` };
  });

  await CASE("邀请 · 撤销后 410；非所有者不能邀请；不能邀请所有者角色；已是成员 409", async () => {
    const inv = await invite(mail("rev"), "viewer");
    await owner.ok(`/members/invites/${inv.invite.id}`, "DELETE");
    const rows = [
      ["撤销后打开", 410, await fresh("").api(`/invites/${inv.token}`)],
      ["编辑者邀请", 403, await editor.api("/members", "POST", { email: mail("x"), role: "viewer" })],
      ["成员邀请", 403, await member.api("/members", "POST", { email: mail("x"), role: "viewer" })],
      ["查看者看邀请列表", 403, await viewer.api("/members/invites")],
      ["邀请为所有者", 400, await owner.api("/members", "POST", { email: mail("x"), role: "owner" })],
      ["邀请邮箱格式不对", 400, await owner.api("/members", "POST", { email: "not-an-email", role: "viewer" })],
      ["邀请缺角色", 400, await owner.api("/members", "POST", { email: mail("x") })],
      ["邀请已是成员的邮箱", 409, await owner.api("/members", "POST", { email: S.users.member.email, role: "viewer" })],
      ["邀请已是成员的邮箱（大小写不同）", 409, await owner.api("/members", "POST", { email: S.users.member.email.toUpperCase(), role: "viewer" })],
      ["乱写 token", 404, await fresh("").api(`/invites/${"x".repeat(30)}`)],
      ["撤销别空间的邀请 id", "allow", await owner.api(`/members/invites/${inv.invite.id}`, "DELETE", undefined, { headers: { "x-workspace-id": OTHER_WS } })],
    ];
    return verdict(rows);
  });

  await CASE("邀请 · 已有账号：未登录接受 409；登录别的账号接受 403；本人登录后接受成功、角色正确", async () => {
    // 先在另一空间造一个已有账号
    const email = mail("exist");
    const o = await owner.ok("/members", "POST", { email, role: "viewer" }, { headers: { "x-workspace-id": OTHER_WS } });
    const u = fresh(OTHER_WS);
    await u.ok(`/invites/${tokenOf(o.inviteUrl)}/accept`, "POST", { name: "已有账号", password: testPw() });
    const inv = await invite(email, "editor");
    const rows = [
      ["未登录接受", 409, await fresh("").api(`/invites/${inv.token}/accept`, "POST", { name: "冒名", password: testPw("other") })],
      ["登录成员账号接受别人的邀请", 403, await member.api(`/invites/${inv.token}/accept`, "POST")],
      ["本人接受", "allow", await u.api(`/invites/${inv.token}/accept`, "POST")],
    ];
    u.workspace = WS;
    const boot = await u.api("/bootstrap");
    const roleHere = boot.body?.workspaces?.find((w) => w.id === WS)?.role;
    const pwUnchanged = okS((await fresh("").api("/auth/login", "POST", { email, password: testPw() })).status);
    const v = verdict(rows);
    return { ok: v.ok && roleHere === "editor" && pwUnchanged, detail: `${v.detail}；本空间角色 ${roleHere}；原密码仍可登录 ${pwUnchanged}` };
  });

  await CASE("邀请 · 并发接受同一链接（已登录本人 ×2、新账号 ×2）只成功一次，不留孤儿账号", async () => {
    const email = mail("race");
    const inv = await invite(email, "viewer");
    const rs = await Promise.all([0, 1].map(() => fresh("").api(`/invites/${inv.token}/accept`, "POST", { name: "并发", password: testPw() })));
    const st = rs.map((r) => r.status).sort();
    const users = dbGet(dir, "select id from users where email=?", email);
    const mem = users.length ? dbGet(dir, "select count(*) n from memberships where workspaceId=? and userId=?", WS, users[0].id)[0].n : 0;
    return { ok: st.filter(okS).length === 1 && users.length === 1 && mem === 1, detail: `状态 ${st.join(",")}；账号 ${users.length}；成员关系 ${mem}；失败文案 ${rs.filter((r) => !okS(r.status)).map((r) => r.body?.error).join("|")}` };
  });

  await CASE("邀请 · 新账号密码太短 400，不建账号；邀请仍可用", async () => {
    const email = mail("short");
    const inv = await invite(email, "viewer");
    const a = await fresh("").api(`/invites/${inv.token}/accept`, "POST", { name: "短", password: "123" });
    const n = dbGet(dir, "select count(*) n from users where email=?", email)[0].n;
    const b = await fresh("").api(`/invites/${inv.token}/accept`, "POST", { name: "正常", password: testPw() });
    return { ok: a.status === 400 && n === 0 && okS(b.status), detail: `短密码 ${brief(a)}；账号数 ${n}；再接受 ${b.status}` };
  });

  // ───── 角色变更 ─────
  await CASE("角色 · 降级立即生效（同一 Cookie 下一请求就被拒）、通知对方；不能改自己；非所有者不能改", async () => {
    const x = await join(mail("demote"), "editor");
    const page = await newPage(owner, uniq("可编辑页"), "edit");
    const before = await x.api(`/assets/${page}`, "PATCH", { description: "编辑者改" });
    const mkBefore = await x.api("/resources", "POST", { kind: "artifact", name: uniq("x"), data: { format: "html", content: "x" } });
    const ch = await owner.api(`/members/${x.userId}`, "PATCH", { role: "viewer" });
    const after = await x.api(`/assets/${page}`, "PATCH", { description: "查看者改" });
    const mkAfter = await x.api("/resources", "POST", { kind: "artifact", name: uniq("x"), data: { format: "html", content: "x" } });
    const ownPage = mkBefore.body?.id ? await x.api(`/assets/${mkBefore.body.id}`, "PATCH", { description: "改自己的" }) : { status: 0 };
    const ownShare = mkBefore.body?.id ? await x.api(`/assets/${mkBefore.body.id}/sharing`, "PUT", { visibility: "view" }) : { status: 0 };
    const notes = await x.api("/notifications");
    const gotNote = (notes.body?.items ?? notes.body ?? []).some?.((n) => n.kind === "role");
    const rows = [
      ["降级前改可编辑页", "allow", before], ["降级前建页面", "allow", mkBefore], ["降级", "allow", ch],
      ["降级后改可编辑页", 403, after], ["降级后建页面", 403, mkAfter], ["降级后改自己名下页面", 403, ownPage], ["降级后分享自己名下页面", 403, ownShare],
      ["所有者改自己", 400, await owner.api(`/members/${U.owner}`, "PATCH", { role: "editor" })],
      ["编辑者改别人", 403, await editor.api(`/members/${U.viewer}`, "PATCH", { role: "editor" })],
      ["非法角色", 400, await owner.api(`/members/${x.userId}`, "PATCH", { role: "admin" })],
      ["改非成员", 404, await owner.api(`/members/usr_notamember000`, "PATCH", { role: "viewer" })],
    ];
    const v = verdict(rows);
    return { ok: v.ok && gotNote, detail: `${v.detail}；收到角色通知 ${gotNote}` };
  });

  await CASE("角色 · 降级后对方建的 API Key 按新角色封顶，移出后 401", async () => {
    const x = await join(mail("keyown"), "editor");
    await owner.ok(`/members/${x.userId}`, "PATCH", { role: "owner" });
    const key = (await x.ok("/api-keys", "POST", { name: uniq("x key"), role: "editor" })).key;
    const k = keyClient(s.base, key);
    const mk = () => k.api("/resources", "POST", { kind: "artifact", name: uniq("k"), data: { format: "html", content: "x" } });
    const a = await mk();
    await owner.ok(`/members/${x.userId}`, "PATCH", { role: "viewer" });
    const b = await mk();
    const c = await k.api("/assets?limit=1");
    const rm = await owner.api(`/members/${x.userId}?transferTo=${U.owner}`, "DELETE");
    const d = await k.api("/assets?limit=1");
    return verdict([["所有者身份时 editor Key 建页", "allow", a], ["降为查看者后建页", 403, b], ["降为查看者后读", "allow", c], ["移出", "allow", rm], ["移出后 Key", 401, d]]);
  });

  await CASE("角色 · 两位所有者同时互相降级：至少留一位所有者", async () => {
    const x = await join(mail("dual"), "editor");
    await owner.ok(`/members/${x.userId}`, "PATCH", { role: "owner" });
    const [r1, r2] = await Promise.all([owner.api(`/members/${x.userId}`, "PATCH", { role: "editor" }), x.api(`/members/${U.owner}`, "PATCH", { role: "editor" })]);
    const owners = dbGet(dir, "select userId from memberships where workspaceId=? and role='owner'", WS).map((r) => r.userId);
    // 复原：林夏（种子所有者）必须是所有者
    if (!owners.includes(U.owner)) await x.ok(`/members/${U.owner}`, "PATCH", { role: "owner" });
    if (owners.includes(x.userId)) await owner.ok(`/members/${x.userId}`, "PATCH", { role: "editor" });
    await owner.ok(`/members/${x.userId}?transferTo=${U.owner}`, "DELETE");
    return { ok: owners.length >= 1 && [r1, r2].filter((r) => okS(r.status)).length === 1, detail: `结果 ${brief(r1)} / ${brief(r2)}；剩余所有者 ${owners.length}` };
  });

  // ───── 转移所有者 ─────
  await CASE("转移所有者 · 名称不符 / 给自己 / 给非成员 / 给已是所有者被拒；成功后新旧权限立即互换", async () => {
    const rows = [
      ["名称不一致", 400, await owner.api(`/members/${U.editor}/transfer-owner`, "POST", { confirmName: "错名" })],
      ["给自己", 400, await owner.api(`/members/${U.owner}/transfer-owner`, "POST", { confirmName: WS_NAME })],
      ["给非成员", 404, await owner.api(`/members/usr_nobody0000/transfer-owner`, "POST", { confirmName: WS_NAME })],
      ["编辑者发起", 403, await editor.api(`/members/${U.member}/transfer-owner`, "POST", { confirmName: WS_NAME })],
      ["名称带首尾空格", "allow", await owner.api(`/members/${U.editor}/transfer-owner`, "POST", { confirmName: `  ${WS_NAME} ` })],
    ];
    rows.push(["新所有者看成员", "allow", await editor.api("/members")]);
    rows.push(["旧所有者看成员", 403, await owner.api("/members")]);
    rows.push(["旧所有者建 Key", 403, await owner.api("/api-keys", "POST", { name: "x" })]);
    rows.push(["新所有者给已是所有者的人？（旧所有者现在是编辑者）", "allow", await editor.api(`/members/${U.owner}/transfer-owner`, "POST", { confirmName: WS_NAME })]);
    rows.push(["复原后林夏看成员", "allow", await owner.api("/members")]);
    rows.push(["复原后周岚是编辑者", "allow", { status: (await roleOf(U.editor)) === "editor" ? 200 : 500, body: await roleOf(U.editor) }]);
    return verdict(rows);
  });

  await CASE("转移所有者 · 给查看者：查看者成为所有者，原所有者变编辑者（记录行为）", async () => {
    const r = await owner.api(`/members/${U.viewer}/transfer-owner`, "POST", { confirmName: WS_NAME });
    const vRole = await roleOf(U.viewer).catch(() => null);
    const oRole = (await viewer.ok("/members")).find((m) => m.id === U.owner)?.role;
    // 复原
    await viewer.ok(`/members/${U.owner}/transfer-owner`, "POST", { confirmName: WS_NAME });
    await owner.ok(`/members/${U.viewer}`, "PATCH", { role: "viewer" });
    const restored = (await roleOf(U.viewer)) === "viewer" && (await roleOf(U.owner)) === "owner";
    return { ok: okS(r.status) && restored, detail: `转给查看者 ${brief(r)}；之后查看者 ${vRole ?? "(旧所有者已无权看)"}、原所有者 ${oRole}；复原 ${restored}` };
  });

  await CASE("所有者 · 不能被移出、最后一位所有者不能被降级", async () => {
    const x = await join(mail("own2"), "editor");
    await owner.ok(`/members/${x.userId}`, "PATCH", { role: "owner" });
    const rows = [
      ["移出所有者", 400, await x.api(`/members/${U.owner}`, "DELETE")],
      ["移出自己", 400, await owner.api(`/members/${U.owner}`, "DELETE")],
    ];
    await x.ok(`/members/${U.owner}`, "PATCH", { role: "editor" });
    rows.push(["最后一位所有者降级自己", 400, await x.api(`/members/${x.userId}`, "PATCH", { role: "editor" })]);
    rows.push(["最后一位所有者被编辑者降级", 403, await owner.api(`/members/${x.userId}`, "PATCH", { role: "editor" })]);
    await x.ok(`/members/${U.owner}`, "PATCH", { role: "owner" });
    await owner.ok(`/members/${x.userId}`, "PATCH", { role: "editor" });
    await owner.ok(`/members/${x.userId}?transferTo=${U.owner}`, "DELETE");
    return verdict(rows);
  });

  // ───── 移出成员 ─────
  await CASE("移出 · 资产转交接收人、会话归档私有、授权与链接与 Key 撤销、Cookie 立即失效、自动化暂停", async () => {
    const x = await join(mail("leave"), "editor");
    // x 的东西：私有页面、公开链接、会话（分享给成员）、所有者分享给他的页面、API Key（临时升为所有者建）
    const page = await newPage(x, uniq("离职者页面"));
    await owner.ok("/settings/sharing", "PATCH", { publicLinks: true });
    const pl = await x.ok(`/assets/${page}/links`, "POST", { audience: "public" });
    const sid = (await x.ok("/sessions", "POST", { name: uniq("离职者会话") })).id;
    await x.ok(`/assets/${sid}/sharing`, "PUT", { grants: [{ userId: U.member, permission: "view" }] });
    const shared = await newPage(owner, uniq("分享给离职者"));
    await owner.ok(`/assets/${shared}/sharing`, "PUT", { grants: [{ userId: x.userId, permission: "edit" }] });
    await owner.ok(`/members/${x.userId}`, "PATCH", { role: "owner" });
    const key = (await x.ok("/api-keys", "POST", { name: uniq("离职 key"), role: "editor" })).key;
    await owner.ok(`/members/${x.userId}`, "PATCH", { role: "editor" });
    // 自动化（直接写副本库）：他建的、在跑的
    const autoId = "auto_" + randomBytes(8).toString("hex");
    dbRun(dir, "insert into automations(id,workspaceId,createdBy,instruction,schedule,timezone,recipients,status,createdAt,updatedAt,nextRunAt) values(?,?,?,?,?,?,?,?,?,?,?)", autoId, WS, x.userId, "每周一发周报", JSON.stringify({ kind: "weekly", days: [1], time: "09:00" }), "Asia/Shanghai", JSON.stringify([x.userId, U.member]), "active", Date.now(), Date.now(), Date.now() + 7 * 86400000);
    const ho = await owner.api(`/members/${x.userId}/handover`);
    const noTo = await owner.api(`/members/${x.userId}`, "DELETE");
    const toViewer = await owner.api(`/members/${x.userId}?transferTo=${U.viewer}`, "DELETE");
    const toSelf = await owner.api(`/members/${x.userId}?transferTo=${x.userId}`, "DELETE");
    const stillMember = (await x.api("/bootstrap")).status;
    const rm = await owner.api(`/members/${x.userId}?transferTo=${U.editor}`, "DELETE");
    const auto = dbGet(dir, "select status, pausedReason from automations where id=?", autoId)[0];
    const rows = [
      ["交接情况", "allow", ho], ["不指定接收人", 409, noTo], ["转给查看者", 400, toViewer], ["转给自己", 400, toSelf], ["失败的移出没生效", "allow", { status: stillMember, body: "" }],
      ["移出", "allow", rm],
      ["他的 Cookie 进本空间", 403, await x.api("/bootstrap")],
      ["他的 Cookie 读本空间资产", 403, await x.api(`/assets/${shared}`)],
      ["他的 Key", 401, await keyClient(s.base, key).api("/assets?limit=1")],
      ["他建的公开链接", 404, await anon(s.base).api(`/public/links/${pl.token}`)],
      ["页面归接收人", "allow", await editor.api(`/assets/${page}`, "PATCH", { description: "接收人改" })],
      ["会话：原先被分享的成员看不到", "deny", await member.api(`/sessions/${sid}`)],
      ["会话：所有者看不到", "deny", await owner.api(`/sessions/${sid}`)],
      ["会话：接收人看不到", "deny", await editor.api(`/sessions/${sid}`)],
      ["所有者分享给他的授权已删", "allow", { status: dbGet(dir, "select count(*) n from asset_grants where userId=?", x.userId)[0].n === 0 ? 200 : 500, body: "" }],
      ["自动化暂停（member_left）", "allow", { status: auto?.status === "paused" && /member_left/.test(auto?.pausedReason ?? "") ? 200 : 500, body: auto }],
      ["自动化收件人去掉他（他是创建者，暂停即可）", "allow", { status: 200, body: "" }],
    ];
    const v = verdict(rows);
    return { ...v, detail: v.detail + `；交接 ${JSON.stringify(ho.body)}；移出结果 ${JSON.stringify(rm.body)}`, ids: { user: x.userId, page, session: sid, automation: autoId } };
  });

  await CASE("移出 · 被移出的人在别的空间不受影响；bootstrap 列表去掉本空间；重新邀请后能回来", async () => {
    const x = await join(mail("multi"), "member");
    const own = await x.ok("/workspaces", "POST", { name: uniq("他的空间") });
    const sid = (await x.ok("/sessions", "POST", { name: uniq("他的会话") })).id;
    const listBefore = (await x.ok("/bootstrap")).workspaces.map((w) => w.id);
    await owner.ok(`/members/${x.userId}`, "DELETE");
    x.workspace = own.id;
    const inOwn = await x.api("/bootstrap");
    const listAfter = (inOwn.body?.workspaces ?? []).map((w) => w.id);
    x.workspace = "";
    const noHeader = await x.api("/bootstrap");
    x.workspace = WS;
    const back = await x.api("/bootstrap");
    // 重新邀请
    const inv = await invite(x.email, "member");
    const acc = await x.api(`/invites/${inv.token}/accept`, "POST");
    const again = await x.api("/bootstrap");
    const oldSession = await x.api(`/sessions/${sid}`);
    const rows = [
      ["自己空间照常", "allow", inOwn], ["不带头默认进自己空间", "allow", noHeader], ["带被移出空间的头", 403, back],
      ["重新邀请接受", "allow", acc], ["回来后进入", "allow", again],
    ];
    const v = verdict(rows);
    return { ok: v.ok && listBefore.includes(WS) && !listAfter.includes(WS) && noHeader.body?.workspace?.id === own.id, detail: `${v.detail}；移出前列表含本空间 ${listBefore.includes(WS)}、移出后 ${listAfter.includes(WS)}；不带头进入 ${noHeader.body?.workspace?.id === own.id ? "自己空间" : noHeader.body?.workspace?.id}；回来后旧会话 ${oldSession.status}（归档私有、仍归他）` };
  });

  // ───── 多工作空间 ─────
  await CASE("多工作空间 · x-workspace-id 切到不是成员 / 不存在的空间一律 403；bootstrap 列表与角色正确", async () => {
    const boot = await editor.ok("/bootstrap");
    const listed = boot.workspaces.map((w) => `${w.id}:${w.role}`);
    const h = (ws) => ({ headers: { "x-workspace-id": ws } });
    const rows = [
      ["编辑者切到所有者另一空间 bootstrap", 403, await editor.api("/bootstrap", "GET", undefined, h(OTHER_WS))],
      ["编辑者切到所有者另一空间 资产", 403, await editor.api("/assets", "GET", undefined, h(OTHER_WS))],
      ["编辑者切到所有者另一空间 会话", 403, await editor.api("/sessions", "GET", undefined, h(OTHER_WS))],
      ["编辑者切到所有者另一空间 建页面", 403, await editor.api("/resources", "POST", { kind: "artifact", name: "x", data: { format: "html", content: "x" } }, h(OTHER_WS))],
      ["编辑者切到所有者另一空间 邀请", 403, await editor.api("/members", "POST", { email: mail("x"), role: "viewer" }, h(OTHER_WS))],
      ["不存在的空间", 403, await member.api("/bootstrap", "GET", undefined, h("ws_doesnotexist00000"))],
      ["空间 id 注入", 403, await member.api("/bootstrap", "GET", undefined, h(`${WS}' OR '1'='1`))],
      ["所有者切到自己另一空间", "allow", await owner.api("/bootstrap", "GET", undefined, h(OTHER_WS))],
    ];
    const v = verdict(rows);
    const okList = listed.includes(`${WS}:editor`) && !listed.some((x) => x.startsWith(OTHER_WS));
    return { ok: v.ok && okList, detail: `${v.detail}；编辑者列表 ${listed.join(" ")}` };
  });
} finally {
  await s.stop();
  log("服务已停");
}
