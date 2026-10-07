// tests/concurrent-register.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

process.env.ALLOW_SIGNUP = "true";
await setupTestDb("concur");   // mkdtemp DATA_DIR；TEST_DB=pg|mysql 需 DB_SMOKE=1（Task 12A）

const auth = await import("../server/auth.ts");
const { repo, tx, getDataSource } = await import("../server/db/data-source.ts");
// initDb() 之后才取实体（Global Constraints：模块级 let 导出在 initDb 里才赋值）
const entities = await import("../server/db/entities.ts");
const { Users, Memberships, OAuthStates, Sessions, Assets } = entities;
const { IsNull } = await import("typeorm");
after(async () => { await teardownTestDb(); });

test("同一邮箱并发注册：恰好一个成功，另一个是 409 而非 500", async () => {
  const body = { email: "race@x.com", name: "R", password: "pw12345678" };
  const results = await Promise.allSettled([
    auth.signUp(body, false),
    auth.signUp(body, false),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<any>[];
  const bad = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  assert.equal(ok.length, 1, `应恰好一个成功，实际 ${ok.length}`);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.status, 409, "必须是 409，不能是约束冲突导致的 500：" + String(bad[0].reason));
  assert.equal(bad[0].reason.message, "这个邮箱已注册");
  // 成功一方的行确实落库（2026-09-24 预检修正，Ruling Q）：F2 那种"报成功、实际没写入"
  // 或"报失败、却写进去了"的情形，只看状态码抓不到
  const row = await repo(Users).findOneBy({ email: "race@x.com" });
  assert.equal(row?.id, ok[0].value.id, "成功返回的用户必须真的在 users 表里");
  assert.equal(await repo(Users).countBy({ email: "race@x.com" }), 1);
});

// 邮箱用 .test 顶级域：brief 原文的 a@setup.x 等一位字母 TLD 过不了 accountSchema 的 zod .email()
test("isSetup 并发、不同邮箱：只建出一个初始账户（N17）", async () => {
  // 需要空的 users 表，先清掉上一条的行。不用 clear()：它在 pg 上是 TRUNCATE，
  // 被外键引用的表会直接报错
  await repo(Users).createQueryBuilder().delete().execute();
  const results = await Promise.allSettled([
    auth.signUp({ email: "a@setup.test", name: "A", password: "pw12345678" }, true),
    auth.signUp({ email: "b@setup.test", name: "B", password: "pw12345678" }, true),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1,
    JSON.stringify(results.map((r) => r.status === "rejected" ? String(r.reason) : "ok")));
  const bad = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal(bad.reason.status, 409);
  assert.equal(bad.reason.message, "初始账号已经创建");
  assert.equal(await countRows("users"), 1);
});

test("takePendingAuth 并发重放：只有一方拿到 state（N4）", async () => {
  const oauth = await import("../server/oauth.ts");
  await repo(OAuthStates).insert({ state: "st_race", workspaceId: "w", resourceId: "r",
    userId: "u", expiresAt: Date.now() + 60_000 });
  const got = await Promise.all([oauth.takePendingAuth("st_race"), oauth.takePendingAuth("st_race")]);
  assert.equal(got.filter(Boolean).length, 1, "同一个 state 只能被消费一次");
});

async function startApp() {
  const { handleApi } = await import("../server/api.ts");
  const app: Server = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (app.address() as any).port;
  const call = async (path: string, body: any, cookie?: string, ws?: string, method = "POST") => {
    const r = await fetch(base + "/api" + path, { method,
      headers: { "Content-Type": "application/json",
        ...(cookie ? { cookie } : {}), ...(ws ? { "x-workspace-id": ws } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] };
  };
  const close = () => new Promise((r) => { app.closeAllConnections(); app.close(r); });
  return { base, call, close };
}

// 添加成员：pg 上"捕获唯一冲突后在同一事务里继续查询"必然 25P02（F9）。
// 这是正常业务路径（给第二个工作空间加一个已存在的用户），不是偶发竞态。
// sqlite 上测不出来，所以这条在 TEST_DB=pg / mysql（DB_SMOKE=1）下才有意义，
// 但三方言都跑——sqlite 上它是普通的功能回归。
test("邀请已存在的用户加入第二个工作空间：登录后接受 → 成员；再邀请已是成员的邮箱 409；新邮箱用链接建号并加入", async () => {
  const { base, call, close } = await startApp();
  try {
    const owner = await call("/auth/signup", { email: "own@m.test", name: "O", password: "pw12345678" });
    assert.equal(owner.status, 200, JSON.stringify(owner.body));
    const existing = await call("/auth/signup", { email: "exist@m.test", name: "E", password: "pw12345678" });
    assert.equal(existing.status, 200, JSON.stringify(existing.body));
    const boot = await fetch(base + "/api/bootstrap", { headers: { cookie: owner.cookie! } }).then((r) => r.json());
    const ws = boot.workspace.id;
    const tokenOf = (r: any) => String(r.body.inviteUrl).split("/#/invite/")[1];
    const first = await call("/members", { email: "exist@m.test", role: "viewer" }, owner.cookie, ws);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const anonymous = await call(`/invites/${tokenOf(first)}/accept`, { name: "x", password: "pw12345678" });
    assert.equal(anonymous.status, 409, "已有账号必须先登录");
    const accepted = await call(`/invites/${tokenOf(first)}/accept`, {}, existing.cookie);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    const u = await repo(Users).findOneByOrFail({ email: "exist@m.test" });
    assert.equal(await repo(Memberships).countBy({ workspaceId: ws, userId: u.id }), 1);
    const pendingRes = await fetch(base + "/api/members/invites", { headers: { cookie: owner.cookie!, "x-workspace-id": ws } }).then((r) => r.json());
    assert.deepEqual(pendingRes, [], "接受后没有待接受的邀请（GET /members/invites 不能被 GET /members 抢走）");
    const pendingInvite = await call("/members", { email: "pending@m.test", role: "editor" }, owner.cookie, ws);
    assert.equal(pendingInvite.status, 200);
    const pending2 = await fetch(base + "/api/members/invites", { headers: { cookie: owner.cookie!, "x-workspace-id": ws } }).then((r) => r.json());
    assert.deepEqual(pending2.map((p: any) => [p.email, p.role]), [["pending@m.test", "editor"]]);
    const again = await call("/members", { email: "exist@m.test", role: "viewer" }, owner.cookie, ws);
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.equal(again.body.error ?? again.body.message, "这个用户已经是成员");
    assert.equal(await repo(Users).countBy({ email: "exist@m.test" }), 1, "不能新建重复用户");
    // 新邮箱：受邀人用链接自己设密码，用户与成员关系一并建出，并直接登录
    const freshInvite = await call("/members", { email: "fresh@m.test", role: "editor" }, owner.cookie, ws);
    const fresh = await call(`/invites/${tokenOf(freshInvite)}/accept`, { name: "F", password: "pw12345678" });
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
    assert.ok(fresh.cookie, "建号后直接登录");
    const f = await repo(Users).findOneByOrFail({ email: "fresh@m.test" });
    assert.equal(await repo(Memberships).countBy({ workspaceId: ws, userId: f.id }), 1);
  } finally {
    await close();
  }
});

// Ruling AA / Minor 5：删除 Agent 的"有活跃会话"检查与删除原先是两次独立的 await。
// 会话起跑的唯一互斥语句是 wiring.ts 里那条 `UPDATE sessions SET activeRun=…
// WHERE id=… AND activeRun IS NULL`（与建 runs 行同一事务）。这里用 afterQuery
// 订阅者在删除路径第一次碰 sessions 表（按 agentId）的那一刻，立刻发出同一条
// 起跑语句——这是起跑所能插进来的最早时刻，把竞态窗口变成确定性复现。
// 不变量：不能出现"起跑成功占住了会话，删除却也返回 200、把会话和 Agent 删掉"。
test("删除 Agent 与会话起跑并发：不会留下 Agent 已删、会话却在运行的状态", async () => {
  const { call, close } = await startApp();
  try {
    const owner = await call("/auth/signup", { email: "del@m.test", name: "D", password: "pw12345678" });
    const me = await repo(Users).findOneByOrFail({ email: "del@m.test" });
    const m = await repo(Memberships).findOneByOrFail({ userId: me.id });
    const ws = m.workspaceId;
    const { addResource } = await import("../server/store.ts");
    const ctx = { workspaceId: ws, userId: me.id, role: "owner" as const };
    const agent = await addResource(ctx, "agent", "待删 Agent", { providerId: "demo", prompt: "x", skillIds: [], toolIds: [], mcpIds: [], subAgentIds: [] } as any);
    const sid = "ses_del_race";
    const { insertRow } = await import("./helpers/db.ts");
    await insertRow("sessions", { id: sid, workspaceId: ws, agentId: agent.id, name: "s",
      archived: false, activeRun: null, createdAt: Date.now(), updatedAt: Date.now(), needsResume: false });

    // 与 wiring.ts runWithHarness 的会话互斥语句逐字一致（含所在事务）
    const claim = () => tx(async () => {
      const r = await repo(Sessions).update(
        { id: sid, workspaceId: ws, activeRun: IsNull() },
        { activeRun: "run_del_race", updatedAt: Date.now() },
      );
      return (r.affected ?? 0) > 0;
    });
    let claimed: Promise<boolean> | undefined;
    const ds = getDataSource();
    const sub = {
      afterQuery(e: any) {
        const q = String(e.query);
        if (!claimed && /sessions/.test(q) && /agentId/.test(q) && !/^\s*UPDATE/i.test(q))
          claimed = claim();   // 不 await：sqlite 下此刻可能还持着语句锁
      },
    };
    ds.subscribers.push(sub as any);
    let del;
    try {
      del = await call("/resources/" + agent.id, undefined, owner.cookie, ws, "DELETE");
    } finally {
      ds.subscribers.splice(ds.subscribers.indexOf(sub as any), 1);
    }
    assert.ok(claimed, "前提：删除路径应当碰过 sessions 表：" + JSON.stringify(del));
    const won = await claimed;
    const agentLeft = await repo(Assets).countBy({ id: agent.id });
    const session = await repo(Sessions).findOneBy({ id: sid });
    assert.ok(!(won && del.status === 200),
      `起跑占住了会话，删除却也成功了（del=${del.status} ${JSON.stringify(del.body)}，session=${JSON.stringify(session)}）`);
    if (won) {
      assert.equal(del.status, 409);
      assert.equal(del.body.error ?? del.body.message, "请先停止这个 Agent 的运行");
      assert.equal(agentLeft, 1, "409 时 Agent 必须原样保留");
      assert.equal(session?.activeRun, "run_del_race", "409 时会话必须原样保留");
    } else {
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal(agentLeft, 0);
      assert.equal(session, null);
    }
  } finally {
    await close();
  }
});
