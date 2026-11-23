/**
 * 站内触达日成绩的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31）：两个真实服务进程共享同一个 pg、对象存储与假 Ptengine 后端。
 * - daily sync writes ontology once across nodes：投放后，可恢复定时任务 onsite_daily（键 = 站内触达 id）每 2 秒一次、两个节点都在认领——
 *   同一时刻只有一个节点在跑这一条的同步（Ptengine 的施策报告请求不重叠）、本体「触达日成绩」不重复、「24 小时没有曝光」只记一次；
 *   跑到一半认领它的节点被 kill -9，另一个节点回收过期认领接着写，仍然不重复。
 * 只在 TEST_DB=pg 时运行。不调用任何真实 Ptengine 接口。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, sleep, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeBackend, type FakeBackend } from "./helpers/fake-ptengine-backend.ts";

const pg = testDialect() === "pg";
const T = { timeout: 300_000, skip: pg ? false : "需要 TEST_DB=pg" } as const;

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let backend: FakeBackend;
let C: ReturnType<typeof cluster>;
let A: ClusterNode;
let B: ClusterNode;
let call: ReturnType<typeof apiClient>;
let ws = "";
let tmp = "";
let repo: typeof import("../server/db/data-source.ts").repo;
let E: typeof import("../server/db/entities.ts");

before(async () => {
  if (!pg) return;
  const url = testDbUrl()!;
  tmp = mkdtempSync(join(tmpdir(), "kumi-osr-cluster-"));
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = tmp;
  s3 = await startFakeS3();
  backend = await startFakeBackend();
  const key = testEncryptionKey();
  const shared = {
    DATABASE_URL: url,
    KUMI_ENCRYPTION_KEY: key,
    ...s3.env,
    PTENGINE_BACKEND_URL: backend.url,
    PTENGINE_ONSITE_WRITE: "on",
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
    PTENGINE_LOGIN_PER_10MIN: "1000",
    SCHEDULER_STALE_MS: "30000",
    ONSITE_DAILY_INTERVAL_MS: "2000",
    // 空闲时 300 毫秒轮询一次：每 2 秒到点的同步马上被某个节点认领（缺省 30 秒，测试会白等）
    SCHEDULER_IDLE_POLL_MS: "300",
  };
  Object.assign(process.env, { KUMI_ENCRYPTION_KEY: key, ...s3.env });
  const D = await import("../server/db/data-source.ts");
  await D.initDb({ dropSchema: true });
  await D.getDataSource().dropDatabase();
  await D.closeDb();
  C = cluster(shared);
  [A, B] = await Promise.all([C.startNode("a"), C.startNode("b")]);
  await D.initDb();
  repo = D.repo;
  E = await import("../server/db/entities.ts");
  const setup = await fetch(`${A.base}/api/auth/setup`, { method: "POST", headers: { "content-type": "application/json", origin: A.base }, body: JSON.stringify({ name: "O", email: "o@example.com", password: "owner-password-1" }) });
  assert.equal(setup.status, 200, await setup.text());
  const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
  ws = (await apiClient(cookie, "")(A.base, "/bootstrap")).body.workspace.id;
  call = apiClient(cookie, ws);
});

after(async () => {
  if (!pg) return;
  await C?.stopAll();
  await s3?.close();
  await backend?.close();
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => undefined);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});


const metricsCalls = (from = 0) => backend.calls.slice(from).filter((c) => /getEngageV4MetricsReport\s*\(/.test(String(c.body?.query ?? "")));

test("daily sync writes ontology once across nodes", T, async () => {
  backend.profiles.push({ sid: "site0731", name: "日成绩站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts[0].profiles.push("site0731");
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: ["site0731"] });
  assert.equal(imp.status, 200, imp.text);
  const profileId = imp.body.imported[0].assetId as string;
  await repo(E.PtengineProfiles).update({ id: profileId }, { domains: JSON.stringify(["shop.daily-osr.com"]) });
  // 公共本体：Ptengine 数据包 v6（带「站内触达」「触达日成绩」）
  const owner = (await repo(E.Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
  const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack, ONSITE_DAILY_TYPE, ONSITE_TYPE } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: "site0731" }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
  // 两条投放中的站内触达：一条有数（日成绩），一条 25 小时没有曝光（提醒只记一次）
  const live = async (name: string, path: string) => {
    const d = await call(A.base, "/onsite-messages", "POST", { start: "sentence", brief: "回访的人送试用装", target: { url: `https://shop.daily-osr.com${path}` }, profileId, form: "popup", name });
    assert.equal(d.status, 200, d.text);
    const id = d.body.id as string;
    assert.equal((await call(A.base, `/onsite-messages/${id}/site-check/manual`, "POST", { installed: true })).status, 200);
    const c = await call(B.base, `/onsite-messages/${id}/creative`);
    assert.equal((await call(B.base, `/onsite-messages/${id}/creative`, "PUT", { baseRev: c.body.rev, source: String(c.body.source).replace("写一句标题", "试用装只剩 300 份"), envelope: c.body.envelope })).status, 200);
    const plan = await call(B.base, "/onsite-messages/publish-plan", "POST", { ids: [id] });
    assert.deepEqual(plan.body.blocking, []);
    assert.equal((await call(A.base, "/onsite-messages/publish", "POST", { ids: [id], fingerprint: plan.body.fingerprint })).status, 200);
    return until(async () => {
      const v = await call(B.base, `/onsite-messages/${id}`);
      return v.body?.status === "live" ? (v.body as { id: string; engageId: string }) : undefined;
    }, 120_000, `${name} 投放中`);
  };
  const a = await live("日成绩弹窗", "/cica");
  const q = await live("没曝光弹窗", "/quiet");
  const tz = "Asia/Tokyo";
  const dayIn = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const today = dayIn(Date.now());
  const add = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const days = [4, 3, 2, 1, 0].map((n) => add(today, -n));
  backend.onsiteData.set(a.engageId, Object.fromEntries(days.map((d) => [d, { pc: { views: 100, clicks: 10, closes: 5 }, mobile: { views: 50, clicks: 3, closes: 4 } }])));
  // 每次施策报告慢 1.5 秒：两个节点若同时在跑同一条的同步，报告请求就会重叠
  backend.engageDelay = { op: "getEngageV4MetricsReport", ms: 1_500, times: 1_000 };
  const before = backend.calls.length;
  await repo(E.OnsiteMessages).update({ id: a.id }, { publishedAt: Date.now() - 4 * 86_400_000 });
  await repo(E.OnsiteMessages).update({ id: q.id }, { publishedAt: Date.now() - 25 * 3_600_000 });
  const { invalidateLiveScope } = await import("../server/ontology/live-cache.ts");
  await invalidateLiveScope(ws, `onsite:${a.id}`);
  await invalidateLiveScope(ws, `onsite:${q.id}`);
  const dailyOf = async (id: string) => (await repo(E.OntoObjects).find({ where: { workspaceId: ws, type: ONSITE_DAILY_TYPE } })).map((o) => JSON.parse(o.value)).filter((v: any) => v.onsite_id === id);
  await until(async () => ((await dailyOf(a.id)).length === days.length ? true : undefined), 120_000, "日成绩写满 5 天");
  await until(async () => ((await repo(E.OnsiteMessages).findOneBy({ id: q.id }))?.quietAt ? true : undefined), 60_000, "没曝光的那条记下了 quietAt");
  const quietAt = (await repo(E.OnsiteMessages).findOneBy({ id: q.id }))!.quietAt;
  // 再跑几轮，两个节点都在认领。按事件等、不按时间睡：任务每 2 秒到点，节点空闲时 300 毫秒轮询一次（SCHEDULER_IDLE_POLL_MS；缺省 30 秒）才认领；
  // 报告又在每个节点上按「这条 + 这段日期」缓存 10 分钟（线上日成绩每小时一次，每次都是新读）——观察期间不停让这两条的缓存失效（跨节点），
  // 等到每条都又真读了 Ptengine 几次，下面的「不重复」「不重叠」才有东西可看
  const readsOf = (id: string) => metricsCalls(before).filter((c) => c.body?.variables?.where?.engageID === id).length;
  const a0 = readsOf(a.engageId);
  const q0 = readsOf(q.engageId);
  await until(
    async () => {
      await invalidateLiveScope(ws, `onsite:${a.id}`);
      await invalidateLiveScope(ws, `onsite:${q.id}`);
      return readsOf(a.engageId) >= a0 + 2 && readsOf(q.engageId) >= q0 + 2 ? true : undefined;
    },
    180_000,
    "两条都又同步了两轮",
  );
  assert.equal((await dailyOf(a.id)).length, days.length, "触达日成绩不重复");
  assert.equal((await repo(E.OntoObjects).find({ where: { workspaceId: ws, type: ONSITE_TYPE } })).map((o) => JSON.parse(o.value)).filter((v: any) => v.onsite_id === a.id).length, 1);
  assert.equal((await repo(E.OnsiteMessages).findOneBy({ id: q.id }))!.quietAt, quietAt, "没有曝光只记一次");
  const overlapped = (id: string, from: number) => {
    const xs = metricsCalls(from).filter((c) => c.body?.variables?.where?.engageID === id).map((c) => c.at!).sort((x, y) => x - y);
    return xs.some((t, i) => i > 0 && t - xs[i - 1]! < 1_400);
  };
  assert.equal(overlapped(a.engageId, before), false, "同一条的同步同一时刻只有一个节点在跑");
  assert.equal(overlapped(q.engageId, before), false);
  // 跑到一半认领它的节点被杀：另一个节点回收过期认领接着写，对象不重复
  // 这一次读慢 3 秒：够抓到「正在跑」并杀掉认领它的节点（太长的话，被杀节点那条没回的请求会拖住收尾时关假后端）
  backend.engageDelay = { op: "getEngageV4MetricsReport", ms: 3_000, times: 1 };
  await invalidateLiveScope(ws, `onsite:${a.id}`);
  const job = await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "onsite_daily", key: a.id });
    return j?.status === "running" ? j : undefined;
  }, 60_000, "抓到一次正在跑的同步");
  const holder = job.instanceId === A.instanceId ? A : B;
  const survivor = holder === A ? B : A;
  await holder.kill();
  backend.engageDelay = null;
  await repo(E.ScheduledJobs).update({ id: job.id }, { heartbeatAt: Date.now() - 10 * 60_000 });
  const mark = backend.calls.length;
  await invalidateLiveScope(ws, `onsite:${a.id}`);
  await until(async () => (metricsCalls(mark).some((c) => c.body?.variables?.where?.engageID === a.engageId) ? true : undefined), 120_000, `${survivor.name} 接着同步`);
  // 等接手的这一次跑完（上面已看到它读了 Ptengine：之后任务回到 idle 就是这一次做完了），再看对象
  await until(async () => ((await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "onsite_daily", key: a.id }))?.status === "idle" ? true : undefined), 60_000, `${survivor.name} 这一次跑完`);
  assert.equal((await dailyOf(a.id)).length, days.length, "换节点后也不重复");
  assert.equal(await repo(E.ScheduledJobs).countBy({ workspaceId: ws, kind: "onsite_daily", key: a.id }), 1, "只有一条同步任务");
});
