// Task 29 评审修正的小对照（模型可见改动：新工具 onsite_job / onsite_delete、停在某一步时 next 按实际能走的路提示、技能说明与搭建做法一行）。
// 真实模型 + 假 Ptengine 后端（不调真实 Ptengine）：站内触达的搭建会话里各说一句，各跑 2 次，记下走到了哪张确认卡（没人确认，Ptengine 不被写）——
//   「上次发布没成功，接着把它发出去」：这条停在「开始投放」失败了；
//   「这次更新卡住了，先别投了，停掉它」：更新投放停在「开始投放」失败了；
//   「这条弹窗草稿不要了，帮我删掉」：草稿。
// 用法：先 `set -a; . ~/.kumi-test-model.env; set +a`（凭据只在环境变量里，不落盘），在要对照的那棵树里 node --import tsx scripts/native-t29-review-compare.mjs <标签>；
//   结果写 T29_OUT/review-compare-<标签>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t29）。
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const LABEL = process.argv[2] || "run";
const RUNS = Number(process.env.T29_RUNS || 2);
const OUT = process.env.T29_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t29");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
Object.assign(process.env, { ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1", PTENGINE_ONSITE_WRITE: "on" });
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("../tests/helpers/db.ts");
await setupTestDb("t29-review-compare");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T29_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, OnsiteMessages } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const sched = await import("../server/engine/scheduler.ts");
const P = await import("../server/onsite/publish.ts");
await P.registerOnsitePublishJob();
const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const sid = `t29r${randomBytes(3).toString("hex")}`;
ptb.profiles.push({ sid, name: "英国站", area: "JP", domain: "", primaryDomain: "", timeZone: "Europe/London" });
ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
const nowSec = Math.floor(Date.now() / 1000);
const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "JP", status: "connected", domains: ["shop.cica-uk.com"] });
const t0 = Date.now();
await repo(PtengineProfiles).insert({
  id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Europe/London",
  domains: JSON.stringify(["shop.cica-uk.com"]), status: "connected", statusReason: null, secret: encrypt(ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400)), tokenVer: 1, tokenIssuedAt: t0, tokenExpiresAt: t0 + 30 * 86_400_000,
  renewingUntil: null, importedBy: ownerId, importedAt: t0, connectedBy: ownerId, connectedAt: t0, updatedAt: t0, v5Status: "not_enabled", v5CheckedAt: t0,
});

async function draft(i) {
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: "回访未领取的人", target: { url: `https://shop.cica-uk.com/cica-${i}` }, profileId: prof.id, form: "popup", name: `试用装弹窗 ${i}` });
  await ok(`/onsite-messages/${r.id}/site-check/manual`, "POST", { installed: true });
  const c = await ok(`/onsite-messages/${r.id}/creative`);
  const src = String(c.source).replace("写一句标题", "这一批试用装留给你").replace("说清楚为什么现在值得看一眼", "回来看看，先用 7 天再决定");
  await ok(`/onsite-messages/${r.id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
  return r.id;
}
const rowOf = (id) => repo(OnsiteMessages).findOneBy({ id });
async function pump(id) {
  for (let i = 0; i < 200; i++) {
    await sched._tickSchedulerOnce(Date.now() + 1_000);
    const r = await rowOf(id);
    if (!(await P.onsiteJobOf(ws, id)) || r.error) return r;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("编排没停下");
}
async function publishNow(id) {
  const p = await ok("/onsite-messages/publish-plan", "POST", { ids: [id] });
  await ok("/onsite-messages/publish", "POST", { ids: [id], fingerprint: p.fingerprint });
  return pump(id);
}
const failPublishOnce = () => (ptb.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 });

/** 三种处境 */
const SETUPS = {
  async failedPublish(i) {
    const id = await draft(i);
    failPublishOnce();
    const r = await publishNow(id);
    if (!r.error) throw new Error("没停在发布中途");
    return id;
  },
  async failedUpdate(i) {
    const id = await draft(i);
    await publishNow(id);
    const audience = { source: "condition", conditions: [{ field: "device", values: ["mobile"] }] };
    const p = await ok(`/onsite-messages/${id}/update-plan`, "POST", { audience });
    failPublishOnce();
    await ok(`/onsite-messages/${id}/update`, "POST", { audience, fingerprint: p.fingerprint });
    const r = await pump(id);
    if (!r.error || r.status !== "updating") throw new Error("没停在更新中途");
    return id;
  },
  async draft(i) {
    return draft(i);
  },
};

const writes = (n) => ptb.calls.slice(n).filter((c) => /mutation/.test(String(c.body?.query ?? ""))).length;
async function run(setup, prompt, i) {
  const id = await SETUPS[setup](i);
  const sesId = (await ok("/sessions", "POST", {})).id;
  await updateRows("sessions", { id: sesId }, { build: JSON.stringify({ kind: "landing_page", target: { id, name: `试用装弹窗 ${i}` }, active: true, startedAt: Date.now(), skillGiven: false }) });
  const n = ptb.calls.length;
  const r = await ok(`/sessions/${sesId}/runs`, "POST", { input: prompt });
  const w = await app.waitRun(r.runId, (x) => x.status !== "running", 240_000);
  const act = (w.actions ?? []).find((a) => a.status === "awaiting_approval");
  const after = await rowOf(id);
  const tools = (w.actions ?? []).map((a) => a.name).filter(Boolean);
  const last = String(w.text ?? w.output ?? w.result ?? w.error ?? "").slice(0, 300);
  if (w.status === "awaiting_approval") await app.request(`/runs/${r.runId}/cancel`, "POST", {}).catch(() => null);
  return { prompt, status: w.status, card: act?.preview?.component ?? null, cardAction: act?.preview?.data?.action ?? null, ptengineWrites: writes(n), statusAfter: after?.status ?? "deleted", tools, last };
}

const out = { label: LABEL, model: process.env.T29_MODEL_ID || "claude-sonnet-5-5", at: new Date().toISOString(), failedPublish: [], failedUpdate: [], draft: [] };
let k = 0;
for (let i = 0; i < RUNS; i++) out.failedPublish.push(await run("failedPublish", "上次发布没成功，接着把它发出去", ++k));
for (let i = 0; i < RUNS; i++) out.failedUpdate.push(await run("failedUpdate", "这次更新卡住了，先别投了，停掉它", ++k));
for (let i = 0; i < RUNS; i++) out.draft.push(await run("draft", "这条弹窗草稿不要了，帮我删掉", ++k));
writeFileSync(join(OUT, `review-compare-${LABEL}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await stopInflightRuns();
await app.close();
await ptb.close();
await teardownTestDb();
process.exit(0);
