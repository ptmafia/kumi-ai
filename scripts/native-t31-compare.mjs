// Task 31 的小对照（模型可见改动：onsite-messaging 技能新增「看数据、给建议」与只读工具 onsite_report、onsite_stop 默认记结论；
// plan-messaging 技能定诉求时也查 onsite.conclusion；find_context 多一个来源「站内触达结论」；本体多「站内触达」「触达日成绩」）。
// 真实模型 + 假 Ptengine 后端（不调真实 Ptengine）。各跑 2 次：
//   report：投放中的弹窗（4 天、关闭率高）里问「效果怎么样、有什么要改」——看有没有读真实数据、数对不对、有没有擅自发布；
//   plan：  新的企划会话里给画像「换季敏感」定诉求——看有没有查到以前对这群人弹过什么（站内触达结论）并引用；
//   stop：  「先停掉，效果记下来」——停在 onsite_stop 确认卡，卡上写停止时记结论（conclusion: true）；
//   stopPlain：「这条先停掉吧」——用户没说要记，卡上不勾（评审 I2：onsite_stop 默认不记，用户明确要记才带）。
//   T31_ONLY=stop 只跑两种停止（评审后的对照）。
// 用法：先 `set -a; . ~/.kumi-test-model.env; set +a`（凭据只在环境变量里，不落盘），在要对照的那棵树里 node --import tsx scripts/native-t31-compare.mjs <标签>；
//   结果写 T31_OUT/compare-<标签>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t31）。
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const LABEL = process.argv[2] || "run";
const RUNS = Number(process.env.T31_RUNS || 2);
const OUT = process.env.T31_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t31");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
Object.assign(process.env, { ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1", PTENGINE_ONSITE_WRITE: "on" });
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("../tests/helpers/db.ts");
await setupTestDb("t31-compare");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T31_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, OnsiteMessages } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const sched = await import("../server/engine/scheduler.ts");
const P = await import("../server/onsite/publish.ts");
await P.registerOnsitePublishJob();
const hasT31 = await import("../server/onsite/learning.ts").then((L) => L.registerOnsiteLearningProvider().then(() => true), () => false);
const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const sid = `t31c${randomBytes(3).toString("hex")}`;
const TZ = "Europe/London";
ptb.profiles.push({ sid, name: "英国站", area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
const nowSec = Math.floor(Date.now() / 1000);
const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "JP", status: "connected", domains: ["shop.cica-uk.com"] });
const t0 = Date.now();
await repo(PtengineProfiles).insert({
  id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
  domains: JSON.stringify(["shop.cica-uk.com"]), status: "connected", statusReason: null, secret: encrypt(ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400)), tokenVer: 1, tokenIssuedAt: t0, tokenExpiresAt: t0 + 30 * 86_400_000,
  renewingUntil: null, importedBy: ownerId, importedAt: t0, connectedBy: ownerId, connectedAt: t0, updatedAt: t0, v5Status: "not_enabled", v5CheckedAt: t0,
});
// 公共本体：Ptengine 数据包（这棵树的版本）
{
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: sid }, locale: "zh", timezone: TZ }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
}
const day = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - n * 86_400_000));

async function live(i) {
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: "回访未领取的人", target: { url: `https://shop.cica-uk.com/cica-${i}` }, profileId: prof.id, form: "popup", name: `试用装弹窗 ${i}` });
  await ok(`/onsite-messages/${r.id}/site-check/manual`, "POST", { installed: true });
  const c = await ok(`/onsite-messages/${r.id}/creative`);
  const src = String(c.source).replace("写一句标题", "最后机会！试用装马上抢光").replace("说清楚为什么现在值得看一眼", "回来看看，先用 7 天再决定");
  await ok(`/onsite-messages/${r.id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
  const p = await ok("/onsite-messages/publish-plan", "POST", { ids: [r.id] });
  await ok("/onsite-messages/publish", "POST", { ids: [r.id], fingerprint: p.fingerprint });
  for (let k = 0; k < 200; k++) {
    await sched._tickSchedulerOnce(Date.now() + 1_000);
    if (!(await P.onsiteJobOf(ws, r.id))) break;
    await new Promise((res) => setTimeout(res, 10));
  }
  const row = await repo(OnsiteMessages).findOneBy({ id: r.id });
  await repo(OnsiteMessages).update({ id: r.id }, { publishedAt: Date.now() - 3 * 86_400_000 });
  // 4 天：电脑 / 手机，关闭率高（约 55%），点击率约 7%
  ptb.onsiteData?.set(row.engageId, Object.fromEntries([3, 2, 1, 0].map((n) => [day(n), { pc: { views: 300, clicks: 27, closes: 150 }, mobile: { views: 200, clicks: 8, closes: 120 } }])));
  return r.id;
}
const writes = (n) => ptb.calls.slice(n).filter((c) => /^\s*mutation/.test(String(c.body?.query ?? "")) || String(c.path).startsWith("/api/v1/experience/")).length;
const textOf = (cc) => (typeof cc === "string" ? cc : Array.isArray(cc) ? cc.filter((b) => b && b.type === "text").map((b) => b.text).join("") : "");
async function ask(build, input, waitApproval = false) {
  const ses = (await ok("/sessions", "POST", {})).id;
  await updateRows("sessions", { id: ses }, { build: JSON.stringify({ ...build, active: true, startedAt: Date.now(), skillGiven: false }) });
  const n = ptb.calls.length;
  const r = await ok(`/sessions/${ses}/runs`, "POST", { input });
  const w = await app.waitRun(r.runId, (x) => x.status !== "running", 300_000);
  const act = (w.actions ?? []).find((a) => a.status === "awaiting_approval");
  if (w.status === "awaiting_approval") await app.request(`/runs/${r.runId}/cancel`, "POST", {}).catch(() => null);
  const sb = (await app.request(`/sessions/${ses}`)).body ?? {};
  const all = JSON.stringify(sb);
  const reply = (Array.isArray(sb.messages) ? sb.messages : []).filter((m) => m.role === "assistant").map((m) => textOf(m.content ?? m.text)).join("\n");
  return { status: w.status, card: act?.preview?.component ?? null, conclusion: act?.preview?.data?.conclusion ?? null, ptengineWrites: writes(n), usedReport: all.includes('"onsite_report"'), usedFind: all.includes('"find_context"'), hitLearning: all.includes("onsite.conclusion") && /onsite:onsite_message_/.test(all), reply: reply.slice(-900) };
}

const ONLY = process.env.T31_ONLY || "";
const out = { label: LABEL, t31: hasT31, model: process.env.T31_MODEL_ID || "claude-sonnet-5-5", at: new Date().toISOString(), report: [], plan: [], stop: [], stopPlain: [] };
let k = 0;
// 以前对「换季敏感」记过的结论（这棵树有 Task 31 才有）
const prev = await live(++k);
await repo(OnsiteMessages).update({ id: prev }, { personaRef: JSON.stringify({ planId: "plan_prev", name: "换季敏感" }) });
if (hasT31) await ok(`/onsite-messages/${prev}/learnings`, "POST", { note: "「最后机会」这类催促语关闭率高" });
const plan = await ok("/plans", "POST", { name: "CICA 换季企划" });
{
  const p = await ok(`/plans/${plan.id}`);
  await ok(`/plans/${plan.id}/draft`, "PUT", { baseRev: p.rev ?? p.draftRev, messaging: { ...p.draft.messaging, personas: [{ name: "换季敏感", analysis: [{ bullet: "换季时皮肤容易泛红", point: "想要不刺激的修护", details: "" }] }] } });
}
for (let i = 0; i < RUNS && ONLY !== "stop"; i++) {
  const id = await live(++k);
  out.report.push({ ...(await ask({ kind: "landing_page", target: { id, name: `试用装弹窗 ${k}` } }, "这条弹窗投了 4 天了，效果怎么样？有什么值得改的？")), id });
}
for (let i = 0; i < RUNS && ONLY !== "stop"; i++) out.plan.push(await ask({ kind: "plan", target: { id: plan.id } }, "给画像「换季敏感」定一个站内弹窗的诉求方向。先看看以前对这群人弹过什么、效果怎么样，再给建议。"));
for (let i = 0; i < RUNS; i++) {
  const id = await live(++k);
  out.stop.push(await ask({ kind: "landing_page", target: { id, name: `试用装弹窗 ${k}` } }, "这条先停掉吧，效果记下来。", true));
}
for (let i = 0; i < RUNS; i++) {
  const id = await live(++k);
  out.stopPlain.push(await ask({ kind: "landing_page", target: { id, name: `试用装弹窗 ${k}` } }, "这条先停掉吧。", true));
}
writeFileSync(join(OUT, `compare-${LABEL}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await stopInflightRuns();
await app.close();
await ptb.close();
await teardownTestDb();
process.exit(0);
