/**
 * 多节点 / 按角色部署（设计 §13，Task 3C；端到端，真实进程 + PostgreSQL + 假 S3）：几个服务进程共享同一个 pg 与对象存储、各自独立的 DATA_DIR。
 * - multi-node startup requires env key and blob store：多节点模式缺主密钥 / 对象存储时拒绝启动，给清楚的原因；
 * - image uploaded on A readable on B：字节在对象存储里，不靠共享磁盘；
 * - unpublish on B stops serving on A immediately：托管页缓存经跨节点失效通道（LISTEN / NOTIFY）立即失效；
 * - anonymous submit limit shared across nodes：两个节点合计受同一个每 IP 每分钟提交上限；
 * - daily stats survive restart：信标后节点被 kill -9，落地页每日数据照样写进本体（可恢复的定时任务，重启后的节点认领）；
 * - roles start only their routes and loops：web+public 节点不认领定时任务、不跑 Agent，运行排进队列由 worker 节点开始；worker 节点不挂界面与公开端；
 * - heavy job runs on worker node and result visible on web node：web 节点发布落地页，编译在 worker 节点做，页面在 web+public 节点上出；
 * - attachment uploaded on web node readable by run on worker：会话附件（表 session_uploads + 对象存储）在 web 节点收、worker 节点的运行里读得到；
 * - skill imported on web node usable by run on worker：技能包文件在对象存储，web 节点导入、worker 节点的运行里 load_skill 读得到。
 * 只在 TEST_DB=pg 时运行。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { defaultAgent } from "../shared/types.ts";

const pg = testDialect() === "pg";
const skip = pg ? false : "需要 TEST_DB=pg";
const T = { timeout: 300_000, skip } as const;

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let C: ReturnType<typeof cluster>;
let shared: Record<string, string>;
let A: ClusterNode;
let B: ClusterNode;
let call: ReturnType<typeof apiClient>;
let ws = "";
let userId = "";
let cookie = "";
/** 走过一次「发布到 Kumi 托管」的页面（角色测试里复用） */
let hostedSlug = "";

/** 回得很快的 OpenAI 兼容模型：记下每次请求的正文；提到「用技能」且有 load_skill 工具、还没有工具结果时先调 load_skill */
const modelBodies: string[] = [];
const model = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (!req.url?.includes("/chat/completions")) return void res.writeHead(404).end();
  const text = Buffer.concat(chunks).toString("utf8");
  modelBodies.push(text);
  const body = JSON.parse(text || "{}");
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = (delta: object, finish: string | null = null) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
  chunk({ role: "assistant", content: "" });
  const wantsSkill = text.includes("用技能 cluster-skill") && (body.tools ?? []).some((t: any) => t.function?.name === "load_skill") && !(body.messages ?? []).some((m: any) => m.role === "tool");
  if (wantsSkill) {
    chunk({ tool_calls: [{ index: 0, id: "call_skill_1", type: "function", function: { name: "load_skill", arguments: JSON.stringify({ name: "cluster-skill" }) } }] });
    chunk({}, "tool_calls");
  } else {
    chunk({ content: "好的" });
    chunk({}, "stop");
  }
  res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }) + "\n\n");
  res.end("data: [DONE]\n\n");
});

before(async () => {
  if (!pg) return;
  const url = testDbUrl()!;
  // 空库：本进程建表后清空，节点启动时自己迁移
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-cluster-test-"));
  s3 = await startFakeS3();
  shared = { DATABASE_URL: url, KUMI_ENCRYPTION_KEY: testEncryptionKey(), ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", LP_DAILY_SYNC_DELAY_MS: "1500", ...s3.env };
  // 本进程也连同一个库与对象存储（核对库里的状态、准备本体）
  Object.assign(process.env, { KUMI_ENCRYPTION_KEY: shared.KUMI_ENCRYPTION_KEY, ...s3.env });
  const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
  await initDb({ dropSchema: true });
  await getDataSource().dropDatabase();
  await closeDb();
  await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
  C = cluster(shared);
  [A, B] = await Promise.all([C.startNode("a"), C.startNode("b")]);
  // 节点迁移完之后本进程再连（不再建表）
  await initDb();
  const setup = await fetch(`${A.base}/api/auth/setup`, { method: "POST", headers: { "content-type": "application/json", origin: A.base }, body: JSON.stringify({ name: "O", email: "o@example.com", password: "owner-password-1" }) });
  assert.equal(setup.status, 200, await setup.text());
  cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
  const boot = await apiClient(cookie, "")(A.base, "/bootstrap");
  ws = boot.body.workspace.id;
  userId = boot.body.user.id;
  call = apiClient(cookie, ws);
});

after(async () => {
  if (!pg) return;
  await C?.stopAll();
  await s3?.close();
  model.closeAllConnections();
  await new Promise<void>((r) => model.close(() => r()));
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => undefined);
});

/** 新建一页并加上内容（标题 + 埋点按钮），返回 id 与地址 */
async function newPage(base: string, name: string) {
  const { core } = await import("../server/landing-pages/core.ts");
  const { applyOps } = await import("../server/landing-pages/ops.ts");
  const r = await call(base, "/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const doc = core.parse(r.body.draft);
  const container = doc.querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const ops = applyOps(r.body.draft, [
    { op: "insert", parentId: container, index: 0, html: `<h1 data-pt-type="text" class="text-2xl font-bold">${name}</h1>` },
    { op: "insert", parentId: container, index: 1, html: '<a data-pt-type="button" data-pt-track="cta_hero" href="#order" class="rounded px-4 py-2">立即购买</a>' },
  ]);
  assert.ok(ops.ok, JSON.stringify(ops));
  const s = await call(base, `/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (ops as { source: string }).source });
  assert.equal(s.status, 200, s.text);
  return { id: r.body.id as string, slug: r.body.slug as string };
}

test("multi-node startup requires env key and blob store", T, async () => {
  // 只给数据库：缺主密钥、缺对象存储 → 拒绝启动，日志说清楚缺什么
  const p = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH, DATABASE_URL: testDbUrl()!, KUMI_ROLES: "web", DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-cluster-bad-")), PORT: "0", LOG_FORMAT: "json" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  p.stdout!.on("data", (d) => (out += d));
  p.stderr!.on("data", (d) => (out += d));
  const code = await new Promise<number | null>((r) => p.on("exit", (c) => r(c)));
  assert.equal(code, 1, out);
  assert.match(out, /KUMI_ENCRYPTION_KEY/);
  assert.match(out, /BLOB_STORE=s3/);
  assert.match(out, /INSTANCE_ID/);
});

test("image uploaded on A readable on B", T, async () => {
  const r = await fetch(`${A.base}/api/images?name=dot.png`, { method: "POST", headers: { "content-type": "image/png", origin: A.base, cookie, "x-workspace-id": ws }, body: new Uint8Array(PNG) });
  assert.equal(r.status, 201, await r.clone().text());
  const img = (await r.json()) as { url: string; sha: string };
  assert.ok(s3.objects.has(`${ws}/${img.sha}`), "字节进了共享的对象存储");
  const onB = await fetch(B.base + img.url, { headers: { cookie, "x-workspace-id": ws } });
  assert.equal(onB.status, 200);
  assert.deepEqual(Buffer.from(await onB.arrayBuffer()), PNG);
});

test("unpublish on B stops serving on A immediately", T, async () => {
  const p = await newPage(A.base, "跨节点下线");
  const pub = await call(A.base, `/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  assert.equal(pub.body.host, "kumi");
  // 两个节点都出过这一页（进了各自的托管缓存）
  for (const n of [A, B]) {
    const page = await fetch(`${n.base}/s/${p.slug}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /跨节点下线/);
  }
  const off = await call(B.base, `/landing-pages/${p.id}/unpublish`, "POST", {});
  assert.equal(off.status, 200, off.text);
  // 不等：B 的下线请求返回时广播已经发出，A 立即不再提供
  assert.equal((await fetch(`${A.base}/s/${p.slug}/`)).status, 404);
  assert.equal((await fetch(`${B.base}/s/${p.slug}/`)).status, 404);
  // 再发布、在 A 上改地址：B 上旧地址立即 404，新地址能出
  assert.equal((await call(A.base, `/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  assert.equal((await fetch(`${B.base}/s/${p.slug}/`)).status, 200);
  const moved = await call(A.base, `/landing-pages/${p.id}/address`, "POST", { slug: `${p.slug}-new` });
  assert.equal(moved.status, 200, moved.text);
  assert.equal((await fetch(`${B.base}/s/${p.slug}/`)).status, 404);
  assert.equal((await fetch(`${B.base}/s/${p.slug}-new/`)).status, 200);
  hostedSlug = `${p.slug}-new`;
});

test("anonymous submit limit shared across nodes", T, async () => {
  const { createBlankForm, createEnding, createQuestion, createStep } = await import("../shared/forms/form.ts");
  const def = createBlankForm("zh-CN", "限流");
  const s1 = createStep(1);
  s1.items.push(createQuestion("text", "name"));
  def.steps = [s1];
  def.endings = [createEnding()];
  const c = await call(A.base, "/forms", "POST", { name: "限流", def });
  assert.equal(c.status, 200, c.text);
  assert.equal((await call(A.base, `/forms/${c.body.id}/publish`, "POST", {})).status, 200);
  const code = (await call(A.base, `/forms/${c.body.id}`)).body.code as string;
  const submit = (n: ClusterNode) =>
    fetch(`${n.base}/api/public/forms/${code}/responses`, { method: "POST", headers: { "content-type": "application/json", origin: "https://shop.example.jp" }, body: JSON.stringify({ answers: { name: "x" }, complete: true }) }).then((r) => r.status);
  // 每 IP 每分钟 60 份：A、B 轮流交 60 份全部成功（每个节点各 30 份，各自都没到上限）
  const statuses: number[] = [];
  for (let i = 0; i < 60; i += 10) statuses.push(...(await Promise.all(Array.from({ length: 10 }, (_, j) => submit((i + j) % 2 ? B : A)))));
  assert.deepEqual([...new Set(statuses)], [200]);
  // 第 61 份：不管落在哪个节点都被挡（合计受同一个上限约束）
  assert.equal(await submit(A), 429);
  assert.equal(await submit(B), 429);
});

test("daily stats survive restart", T, async () => {
  // 公共本体先发布（落地页发布时能直接发布「落地页」「落地页每日数据」类型）
  const owner = { workspaceId: ws, userId, role: "owner" as const };
  const { saveDraft, getOntology, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  await ensureCore(owner);
  const def0 = { types: [{ name: "store_note", title: "门店备注", description: "备注", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "编号", type: "identifier", required: true, description: "编号" }] }], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] };
  await saveDraft(owner, "core", { definition: def0 as never, expectedDraftHash: (await getOntology(owner, "core")).data.draftHash });
  await publish(owner, "core", { kind: "auto_apply" } as never);
  const p = await newPage(A.base, "每日数据");
  assert.equal((await call(A.base, `/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  const { repo } = await import("../server/db/data-source.ts");
  const { OntoObjects, ScheduledJobs } = await import("../server/db/entities.ts");
  const daily = async () => (await repo(OntoObjects).find({ where: { workspaceId: ws, type: "landing_page_daily_stats" } })).map((o) => JSON.parse(o.value)).find((v) => v.page_id === p.id);
  assert.equal(await daily(), undefined);
  // 信标打在 A 上，随即 kill -9（原来进程内 30 秒的定时器会跟着丢）
  const beacon = await fetch(`${A.base}/api/public/landing-pages/${p.id}/events`, { method: "POST", headers: { "content-type": "text/plain" }, body: '{"kind":"view"}' });
  assert.equal(beacon.status, 204);
  await A.kill();
  assert.ok(await repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: "lp_daily" } }), "写本体的任务记在库里");
  // 重启 A：到点由重启后的节点（或 B）认领，每日数据照样写进本体
  A = await C.startNode("a2");
  const v = await until(async () => (await daily())?.views === 1 ? await daily() : undefined, 90_000, "每日数据写进本体");
  assert.equal(v.views, 1);
  assert.equal(await repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: "lp_daily" } }), null);
});

let W: ClusterNode;
let P: ClusterNode;

test("roles start only their routes and loops", T, async () => {
  await Promise.all([A.stop(), B.stop()]);
  [W, P] = await Promise.all([C.startNode("worker", { roles: "worker" }), C.startNode("web", { roles: "web,public" })]);
  assert.match(W.logs(), /"roles":"worker"/);
  assert.match(P.logs(), /"roles":"public,web"/);
  // 路由：worker 节点不挂界面接口与公开端；web+public 节点两样都挂
  const onW = await call(W.base, "/bootstrap");
  assert.equal(onW.status, 404);
  assert.equal(onW.body.code, "not_on_this_node");
  assert.equal((await fetch(`${W.base}/s/${hostedSlug}/`)).status, 404);
  assert.equal((await call(P.base, "/bootstrap")).status, 200);
  assert.equal((await fetch(`${P.base}/s/${hostedSlug}/`)).status, 200);
  // 单独的 public 节点：只有公开端
  const pub = await C.startNode("public", { roles: "public" });
  assert.equal((await fetch(`${pub.base}/s/${hostedSlug}/`)).status, 200);
  const onPub = await call(pub.base, "/bootstrap");
  assert.equal(onPub.status, 404);
  assert.equal(onPub.body.code, "not_on_this_node");
  await pub.stop();
  // 后台循环：Agent 运行只在 worker 上跑——在 web 节点发起，排进队列，由 worker 节点认领开始并跑完
  const provider = await call(P.base, "/resources", "POST", { kind: "provider", name: "快模型", data: { protocol: "openai", baseUrl: `http://127.0.0.1:${(model.address() as any).port}/v1`, model: "m", contextWindow: 16000 }, secret: "fixture-key" });
  assert.equal(provider.status, 201, provider.text);
  const agent = await call(P.base, "/resources", "POST", { kind: "agent", name: "助手", data: { ...defaultAgent, providerId: provider.body.id, model: "m", timeoutSeconds: 60 } });
  assert.equal(agent.status, 201, agent.text);
  const run = await call(P.base, `/agents/${agent.body.id}/runs`, "POST", { input: "你好" });
  assert.equal(run.status, 201, run.text);
  const done = await until(async () => {
    const r = await call(P.base, `/runs/${run.body.runId}`);
    const st = r.body?.status ?? r.body?.run?.status;
    return st && !["queued", "running", "awaiting_approval"].includes(st) ? r.body : undefined;
  }, 90_000, "运行跑完");
  assert.equal(done.status ?? done.run?.status, "completed", JSON.stringify(done).slice(0, 500));
  const { repo } = await import("../server/db/data-source.ts");
  const { Runs } = await import("../server/db/entities.ts");
  assert.equal((await repo(Runs).findOne({ where: { id: run.body.runId }, select: { id: true, instanceId: true } }))!.instanceId, W.instanceId, "运行由 worker 节点驱动");
});

test("heavy job runs on worker node and result visible on web node", T, async () => {
  const p = await newPage(P.base, "交给 worker 编译");
  const before = (W.logs().match(/重计算任务完成/g) ?? []).length;
  const pub = await call(P.base, `/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const after = W.logs().split("\n").filter((l) => /重计算任务完成/.test(l));
  assert.ok(after.length > before, "编译在 worker 节点上做");
  assert.ok(after.some((l) => /lp_compile/.test(l)));
  assert.ok(!/重计算任务完成/.test(P.logs()), "web 节点自己不做重计算");
  // 编译结果在 web+public 节点上出
  const page = await fetch(`${P.base}/s/${p.slug}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /交给 worker 编译/);
  // 页面检查（同样要编译）在 web 节点上照常可用
  const check = await call(P.base, `/landing-pages/${p.id}/check`);
  assert.equal(check.status, 200, check.text);
});

/** 在 web 节点发起一次运行，等它在 worker 上跑完；返回运行详情 */
async function runOnWeb(agentId: string, body: Record<string, unknown>) {
  const run = await call(P.base, `/agents/${agentId}/runs`, "POST", body);
  assert.equal(run.status, 201, run.text);
  const done = await until(async () => {
    const r = await call(P.base, `/runs/${run.body.runId}`);
    const st = r.body?.status ?? r.body?.run?.status;
    return st && !["queued", "running", "awaiting_approval"].includes(st) ? r.body : undefined;
  }, 90_000, "运行跑完");
  assert.equal(done.status ?? done.run?.status, "completed", JSON.stringify(done).slice(0, 500));
  const { repo } = await import("../server/db/data-source.ts");
  const { Runs } = await import("../server/db/entities.ts");
  assert.equal((await repo(Runs).findOne({ where: { id: run.body.runId }, select: { id: true, instanceId: true } }))!.instanceId, W.instanceId, "运行由 worker 节点驱动");
  return run.body as { runId: string; sessionId: string };
}

async function quickAgent(name: string, extra: Record<string, unknown> = {}) {
  const provider = await call(P.base, "/resources", "POST", { kind: "provider", name: `${name}模型`, data: { protocol: "openai", baseUrl: `http://127.0.0.1:${(model.address() as any).port}/v1`, model: "m", contextWindow: 16000 }, secret: "fixture-key" });
  assert.equal(provider.status, 201, provider.text);
  const agent = await call(P.base, "/resources", "POST", { kind: "agent", name, data: { ...defaultAgent, providerId: provider.body.id, model: "m", timeoutSeconds: 60, ...extra } });
  assert.equal(agent.status, 201, agent.text);
  return agent.body.id as string;
}

test("attachment uploaded on web node readable by run on worker", T, async () => {
  const agentId = await quickAgent("附件助手");
  const marker = `附件里的暗号-${Date.now()}`;
  const before = modelBodies.length;
  const r = await runOnWeb(agentId, { input: "看看附件", files: [{ name: "note.txt", mimeType: "text/plain", data: Buffer.from(marker).toString("base64") }] });
  // 附件登记在库、字节在对象存储（不在 web 节点的 DATA_DIR）
  const { repo } = await import("../server/db/data-source.ts");
  const { SessionUploads } = await import("../server/db/entities.ts");
  const up = await repo(SessionUploads).findOneByOrFail({ sessionId: r.sessionId });
  assert.ok(s3.objects.has(`${ws}/${up.sha}`));
  assert.ok(modelBodies.slice(before).some((b) => b.includes(marker)), "worker 上的运行读到了附件内容（内联进了提示）");
});

test("skill imported on web node usable by run on worker", T, async () => {
  const { zipSync, strToU8 } = await import("fflate");
  const marker = `技能正文暗号-${Date.now()}`;
  const zip = zipSync({ "cluster-skill/SKILL.md": strToU8(`---\nname: cluster-skill\ndescription: 多节点测试用的技能\n---\n\n${marker}\n`), "cluster-skill/references/a.md": strToU8("参考") });
  const imp = await call(P.base, "/skills", "POST", { filename: "cluster-skill.zip", base64: Buffer.from(zip).toString("base64") });
  assert.equal(imp.status, 201, imp.text);
  const files = imp.body.data.files as { path: string; sha?: string }[];
  assert.ok(files.length === 2 && files.every((f) => f.sha && s3.objects.has(`${ws}/${f.sha}`)), "技能包文件在对象存储里");
  const agentId = await quickAgent("技能助手", { skillIds: [imp.body.id] });
  const before = modelBodies.length;
  await runOnWeb(agentId, { input: "用技能 cluster-skill 回答" });
  const after = modelBodies.slice(before);
  assert.ok(after.some((b) => JSON.parse(b).messages?.some((m: any) => m.role === "tool" && JSON.stringify(m.content).includes(marker))), "worker 上的 load_skill 读到了技能正文");
});
