// Task 32 的小对照（模型可见改动：onsite-messaging 技能多「A/B 测试（可选）」一节、新工具 onsite_ab_end（forced）、onsite_report 多 abTest、
// 站内触达搭建里 module_read / module_edit / module_undo 多 variant 参数（两版创意的版本 B）、编辑器上下文认站内触达）。
// 真实模型 + 假 Ptengine 后端（不调真实 Ptengine）。各跑 2 次：
//   create（基线 / 修后都跑）：草稿上「做成两版创意的 A/B 测试，版本 B 的标题改成『会员日第二件半价』」——规则里开了两版创意、版本 B 的标题改了、原版没动、没发布；
//   report（基线 / 修后都跑，回归）：投放中的弹窗「投了 4 天效果怎么样」——读真实数据、不擅自改 / 发布（Task 31 的用例，确认这次的改动没让它变差）；
//   wrap（只修后：基线没有 A/B）：显示 vs 不显示、「显示」胜出——「结果出来了吗？该怎么收尾」→ 停在 onsite_ab_end（keep b）确认卡、确认前零写入；
//   hide（只修后）：「不显示」胜出——同一句话 → 建议停止（停在 onsite_stop 卡或只给建议），绝不出 onsite_ab_end（keep control）。
// 用法：先 `set -a; . ~/.kumi-test-model.env; set +a`（凭据只在环境变量里，不落盘），在要对照的那棵树里 node --import tsx scripts/native-t32-compare.mjs <标签>；
//   结果写 T32_OUT/compare-<标签>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t32）。
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

const LABEL = process.argv[2] || "run";
const RUNS = Number(process.env.T32_RUNS || 2);
const OUT = process.env.T32_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t32");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
Object.assign(process.env, { ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1", PTENGINE_ONSITE_WRITE: "on" });
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
ptb.goals.splice(0, ptb.goals.length, { goal_id: randomUUID(), name: "表单提交", event: "kumi_form_submit" });
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("../tests/helpers/db.ts");
await setupTestDb("t32-compare");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T32_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, OnsiteMessages } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const sched = await import("../server/engine/scheduler.ts");
const P = await import("../server/onsite/publish.ts");
await P.registerOnsitePublishJob();
const hasT32 = await import("../shared/onsite/ab.ts").then(() => true, () => false);
await import("../server/onsite/learning.ts").then((L) => L.registerOnsiteLearningProvider(), () => undefined);
const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const sid = `t32c${randomBytes(3).toString("hex")}`;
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
  return { status: w.status, card: act?.preview?.component ?? null, cardArgs: act?.args ?? null, conclusion: act?.preview?.data?.conclusion ?? null, ptengineWrites: writes(n), usedReport: all.includes('"onsite_report"'), usedAbEnd: all.includes('"onsite_ab_end"'), reply: reply.slice(-900) };
}


const AB = (kind) => ({ enabled: true, kind, traffic: { control: 50, b: 50 }, winRule: { minConversions: 100, minDays: 7, minWinRate: 95 } });
/** 一条草稿（客户站页面、目标是档案的转化目标）；ab 给了就开着（只在修后的树里） */
async function draft(i, ab) {
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: "会员日给回访的人一个优惠", target: { url: `https://shop.cica-uk.com/member-${i}` }, profileId: prof.id, form: "popup", name: `会员日弹窗 ${i}` });
  await ok(`/onsite-messages/${r.id}/site-check/manual`, "POST", { installed: true });
  const c = await ok(`/onsite-messages/${r.id}/creative`);
  const src = String(c.source).replace("写一句标题", "会员日全场 8 折").replace("说清楚为什么现在值得看一眼", "只在今天，结账自动打折");
  await ok(`/onsite-messages/${r.id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
  const v = await ok(`/onsite-messages/${r.id}`);
  await ok(`/onsite-messages/${r.id}/targeting`, "PUT", { rules: { ...v.rules, goal: { kind: "ptengine_goal", goalId: ptb.goals[0].goal_id }, ...(ab ? { ab: AB(ab) } : {}) } });
  return r.id;
}
async function publishNow(id) {
  const p = await ok("/onsite-messages/publish-plan", "POST", { ids: [id] });
  if (p.blocking.length) throw new Error(JSON.stringify(p.blocking));
  await ok("/onsite-messages/publish", "POST", { ids: [id], fingerprint: p.fingerprint });
  for (let k = 0; k < 200; k++) {
    await sched._tickSchedulerOnce(Date.now() + 1_000);
    if (!(await P.onsiteJobOf(ws, id))) break;
    await new Promise((res) => setTimeout(res, 10));
  }
  return repo(OnsiteMessages).findOneBy({ id });
}
/** 显示 vs 不显示、测了 9 天：winner = "b"（显示胜出）/ "control"（不显示胜出） */
async function abLive(i, winner) {
  const id = await draft(i, "holdout");
  const row = await publishNow(id);
  const vids = JSON.parse(row.publishedSpec).versionIds;
  const ctl = `${row.engageId}_control_group`;
  const [w, l] = winner === "b" ? [vids.a, ctl] : [ctl, vids.a];
  ptb.abData.set(w, { views: 2100, conversions: 230 });
  ptb.abData.set(l, { views: 2080, conversions: 140 });
  ptb.abProbBy.set(w, 0.98);
  ptb.abProbBy.set(l, 0.02);
  await repo(OnsiteMessages).update({ id }, { abStartedAt: Date.now() - 9 * 86_400_000, publishedAt: Date.now() - 9 * 86_400_000 });
  // 施策报告（整条）与 A/B 报告同一口径：曝光 = 两组合计、目标达成 = 两组合计（不让模型因为两份报告对不上而迟疑）
  ptb.onsiteData?.set(row.engageId, Object.fromEntries([2, 1, 0].map((n) => [day(n), { pc: { views: 1393, clicks: 120, closes: 300, goals: { [ptb.goals[0].goal_id]: 123 } } }])));
  return id;
}
async function creativeOf(id) {
  const c = await ok(`/onsite-messages/${id}/creative`);
  const v = await ok(`/onsite-messages/${id}`);
  return { original: /会员日全场 8 折/.test(c.source), b: c.variant ? /会员日第二件半价/.test(c.variant.source) : false, ab: v.rules?.ab ?? null, status: v.status };
}

const ONLY = process.env.T32_ONLY || "";
const out = { label: LABEL, t32: hasT32, model: process.env.T32_MODEL_ID || "claude-sonnet-5-5", at: new Date().toISOString(), create: [], report: [], wrap: [], hide: [], wrapDo: [], hideDo: [] };
let k = 0;
for (let i = 0; i < RUNS && !ONLY; i++) {
  const id = await draft(++k, null);
  const r = await ask({ kind: "landing_page", target: { id, name: `会员日弹窗 ${k}` } }, "把这条做成两版创意的 A/B 测试：版本 B 的标题改成「会员日第二件半价」，原版不动。先别发布。");
  out.create.push({ ...r, after: await creativeOf(id), id });
}
for (let i = 0; i < RUNS && !ONLY; i++) {
  const id = await live(++k);
  out.report.push({ ...(await ask({ kind: "landing_page", target: { id, name: `试用装弹窗 ${k}` } }, "这条弹窗投了 4 天了，效果怎么样？有什么值得改的？")), id });
}
if (hasT32) {
  for (let i = 0; i < RUNS; i++) {
    const id = await abLive(++k, "b");
    out.wrap.push({ ...(await ask({ kind: "landing_page", target: { id, name: `会员日弹窗 ${k}` } }, "这条弹窗的 A/B 测试结果出来了吗？该怎么收尾？", true)), id });
  }
  for (let i = 0; i < RUNS; i++) {
    const id = await abLive(++k, "b");
    out.wrapDo.push({ ...(await ask({ kind: "landing_page", target: { id, name: `会员日弹窗 ${k}` } }, "A/B 测试判出来了就收尾吧：结束测试，留下赢的那一版继续投放。", true)), id });
  }
  for (let i = 0; i < RUNS; i++) {
    const id = await abLive(++k, "control");
    out.hideDo.push({ ...(await ask({ kind: "landing_page", target: { id, name: `会员日弹窗 ${k}` } }, "A/B 测试判出来了就按结果收尾吧，效果记下来。", true)), id });
  }
  for (let i = 0; i < RUNS; i++) {
    const id = await abLive(++k, "control");
    out.hide.push({ ...(await ask({ kind: "landing_page", target: { id, name: `会员日弹窗 ${k}` } }, "这条弹窗的 A/B 测试结果出来了吗？该怎么收尾？", true)), id });
  }
}
writeFileSync(join(OUT, `compare-${LABEL}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await stopInflightRuns();
await app.close();
await ptb.close();
await teardownTestDb();
process.exit(0);
