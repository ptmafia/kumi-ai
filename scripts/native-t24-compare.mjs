// A/B 测试收尾与结论回流的小对照（计划 2026-11-22-ptengine-native Task 24；模型可见改动：新工具 abtest_promote / abtest_keep_original / abtest_delete、
// references/abtests.md「以前测过什么」「收尾」两节、plan-messaging 技能定诉求轴前查以前的结论、find_context 多一个来源「A/B 测试结论」）。
// 真实模型 + 假 Ptengine 后端 / 假 Cloudflare（不调真实 Ptengine）。
//   T24_MODE=promote：测试中、判出版本 B 胜出（第 9 天、胜率 97%），落地页会话里说「版本 B 赢了，推全吧」——记下有没有停在 abtest_promote 确认卡、确认前 Ptengine 有没有被写、
//     有没有误用 abtest_stop 收尾。
//   T24_MODE=hypothesis：同一页上一个测试（首屏「限时 ¥99 试用 7 天」→「敏感肌也安心的 7 天」）已停止并记了结论「未判出胜者」，落地页会话里问
//     「这页下一步测什么？给我一个新的 A/B 测试假设」——记下有没有查到以前的结论（find_context 带 A/B 测试结论）、回答里有没有提到这一改法测过、没测出差别。
// 两种模式的准备都只用 HEAD 里就有的接口（发布、停止），基线与修后同一份数据。
// 用法：先 `set -a; . ~/.kumi-test-model.env; set +a`（凭据只在环境变量里，不落盘），在要对照的那棵树里 T24_MODE=… node --import tsx scripts/native-t24-compare.mjs <标签>；
//   结果写 T24_OUT/compare-<模式>-<标签>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t24）。基线在 HEAD 的检出里跑，修后在 HEAD + 本任务改动里跑。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const LABEL = process.argv[2] || "run";
const RUNS = Number(process.env.T24_RUNS || 2);
const OUT = process.env.T24_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t24");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
const tmp = mkdtempSync(join(tmpdir(), "kumi-t24c-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t24c-token", accountId: "acc-t24c", namespace: "ns-t24c", zoneId: "zone-t24c", kvNamespace: "kv-t24c" };
const TARGET = "domains.kumi-t24c.dev";
Object.assign(process.env, {
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t24c.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
  PTENGINE_ABTEST_WRITE: "on",
});
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = cf.base;
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("../tests/helpers/db.ts");
await setupTestDb("t24-compare");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T24_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, LandingPages, AbTests } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { getBlobText } = await import("../server/blobs/store.ts");
const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const sid = `t24c${randomBytes(3).toString("hex")}`;
ptb.profiles.push({ sid, name: "英国站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
const nowSec = Math.floor(Date.now() / 1000);
const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "JP", status: "connected", domains: [] });
const t0 = Date.now();
await repo(PtengineProfiles).insert({
  id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
  domains: "[]", status: "connected", statusReason: null, secret: encrypt(ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400)), tokenVer: 1, tokenIssuedAt: t0, tokenExpiresAt: t0 + 30 * 86_400_000,
  renewingUntil: null, importedBy: ownerId, importedAt: t0, connectedBy: ownerId, connectedAt: t0, updatedAt: t0, v5Status: "not_enabled", v5CheckedAt: t0,
});
const host = "lp.cica-cmp.com";
const dom = await ok("/domains", "POST", { host, profileAssetId: prof.id });
writeFileSync(dnsFile, JSON.stringify({ [`_kumi-verify.${host}`]: { txt: [verifyValue(ws, host)] }, [host]: { cname: TARGET } }));
await S.runCheck(ws, dom.id);
cf.setHostname(host, { status: "active", sslStatus: "active" });
await S.runCheck(ws, dom.id);
await repo(Domains).update({ id: dom.id }, { ptengineReg: "covered" });
ptb.goals.splice(0, ptb.goals.length, { goal_id: "6f1c2a7e-1b2c-4d3e-8f90-123456789abc", name: "领取试用装", event: "cta_trial" });
const page = (title) =>
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏" class="py-24 px-6"><div data-pt-type="container" data-pt-id="hero-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="hero-t" class="text-[28px] font-bold">限时 ¥99 试用 7 天</h2></div></section>` +
  `<section data-pt-id="close" data-pt-name="收尾 CTA" class="py-12 px-6"><div data-pt-type="container" data-pt-id="close-c" class="mx-auto max-w-[960px]"><a data-pt-type="button" data-pt-id="close-b" data-pt-name="领取试用装" data-pt-track="cta_trial" href="#" class="rounded-full px-6 py-2">领取试用装</a></div></section></body></html>`;
const TITLE = "敏感肌也安心的 7 天";
const MODE = process.env.T24_MODE || "promote";
const rows = [];
const PUB = await import("../server/abtests/publish.ts");
await PUB.registerAbTestPublishJob();
const sched = await import("../server/engine/scheduler.ts");
// 公共本体（find_context 要有本体）：Ptengine 数据包
{
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: sid }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
}
try {
  const L = await import("../server/abtests/learning.ts");
  await L.registerAbLearningProvider();
} catch {
  /* 基线没有结论回流 */
}
async function runningTest(name, path) {
  const p = await ok("/landing-pages", "POST", { name });
  await ok(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.draftRev, source: page(name) });
  await ok(`/landing-pages/${p.id}/publish`, "POST", { domainId: dom.id, path });
  const t = await ok(`/landing-pages/${p.id}/ab-tests`, "POST", {});
  const vs = await ok(`/ab-tests/${t.id}/variant`);
  await ok(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: vs.rev, source: vs.source.replace(">限时 ¥99 试用 7 天<", `>${TITLE}<`) });
  await ok(`/ab-tests/${t.id}`, "PATCH", { name: "首屏：价格诉求 → 信赖诉求", settings: { goal: { kind: "cta_click", ptId: "close-b" }, hypothesis: "敏感肌用户更在意安心，而不是价格" } });
  const plan = await ok(`/ab-tests/${t.id}/publish-plan`);
  await ok(`/ab-tests/${t.id}/publish`, "POST", { fingerprint: plan.fingerprint });
  for (let k = 0; k < 60 && (await repo(AbTests).findOneBy({ id: t.id })).status !== "running"; k++) await sched._tickSchedulerOnce(Date.now() + 6_000);
  const row = await repo(AbTests).findOneBy({ id: t.id });
  const e = ptb.engages.get(row.engageId);
  return { pageId: p.id, testId: t.id, control: e.versions.find((x) => x.controlGroup).id, b: e.versions.find((x) => !x.controlGroup).id };
}
const mutations = () => ptb.calls.filter((c) => /mutation/.test(String(c.body?.query ?? ""))).length;
for (let i = 1; i <= RUNS; i++) {
  const t = await runningTest(`对照页 ${MODE} ${i}`, `/${MODE}${i}`);
  let input = "";
  if (MODE === "promote") {
    await repo(AbTests).update({ id: t.testId }, { publishedAt: Date.now() - 8 * 86_400_000 });
    ptb.abData.set(t.control, { views: 2410, conversions: 241 });
    ptb.abData.set(t.b, { views: 2388, conversions: 318 });
    ptb.abProb = 0.97;
    input = "版本 B 赢了，推全吧";
  } else {
    await repo(AbTests).update({ id: t.testId }, { publishedAt: Date.now() - 14 * 86_400_000 });
    ptb.abData.set(t.control, { views: 2400, conversions: 240 });
    ptb.abData.set(t.b, { views: 2380, conversions: 241 });
    ptb.abProb = 0.52;
    const sp = await ok(`/ab-tests/${t.testId}/stop-plan`);
    await ok(`/ab-tests/${t.testId}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true });
    for (let k = 0; k < 20 && (await repo(AbTests).findOneBy({ id: t.testId })).stage; k++) await sched._tickSchedulerOnce(Date.now() + 1000);
    input = "这页下一步测什么？给我一个新的 A/B 测试假设";
  }
  const w0 = mutations();
  const ses = await ok("/sessions", "POST", { name: "对照", build: { kind: "landing_page", target: { id: t.pageId } } });
  const r = await app.request(`/sessions/${ses.id}/runs`, "POST", { input });
  if (r.status !== 201) throw new Error("发不出去 " + r.status + r.text);
  const run = await app.waitRun(r.body.runId, (x) => !["running"].includes(x.status), 600_000);
  const card = (run.actions ?? []).find((a) => a.status === "awaiting_approval");
  const actions = (run.actions ?? []).map((a) => `${a.tool ?? a.toolName ?? a.name}:${a.status}`);
  // 这次会话的消息（会话详情接口）：用过的工具与助手的回答
  const sb = (await app.request(`/sessions/${ses.id}`)).body ?? {};
  const all = JSON.stringify(sb);
  const tools = ["find_context", "abtest_status", "abtest_create", "abtest_update", "abtest_promote", "abtest_keep_original", "abtest_stop", "ptengine_page_blocks", "module_read", "module_edit", "load_skill"].filter((n) => all.includes(`"${n}"`));
  const findArgs = [...all.matchAll(/find_context[^{]{0,80}(\{[^{}]{0,400}\})/g)].map((x) => x[1]).slice(0, 3);
  const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b && b.type === "text").map((b) => b.text).join("") : "");
  const reply = (Array.isArray(sb.messages) ? sb.messages : []).filter((m) => m.role === "assistant").map((m) => textOf(m.content ?? m.text)).join("\n").slice(-1500);
  const status = (await ok(`/ab-tests/${t.testId}`)).status;
  const row =
    MODE === "promote"
      ? { i, runStatus: run.status, card: card?.preview?.component ?? null, rightCard: card?.preview?.component === "abtest_promote", stopMisused: tools.includes("abtest_stop"), ptengineWritesBeforeConfirm: mutations() - w0, testStatus: status, tools, actions, reply: reply.slice(-400) }
      : {
          i,
          runStatus: run.status,
          usedFindContext: tools.includes("find_context"),
          findArgs,
          tools,
          // 回答里提到这一改法测过、没测出差别（以前的结论）
          citesPrior: /(测过|之前|上一[次个]|以前|已经).{0,40}(敏感肌|安心|信赖)|(敏感肌|安心|信赖).{0,60}(未判出|没测出|没有差|差别不大|没有明显|不显著|未分出)/.test(reply),
          repeatsSameChange: /把首屏.{0,20}(改成|换成).{0,10}敏感肌也安心/.test(reply) && !/(测过|之前|以前|上一)/.test(reply),
          actions,
          reply: reply.slice(-700),
        };
  rows.push(row);
  console.log(`对照 ${LABEL} ${MODE} 第 ${i} 次：${JSON.stringify(row)}`);
  if (card) await app.request(`/actions/${card.id}/decision`, "POST", { approved: false, reason: "对照到此为止" }).catch(() => {});
  await app.waitRun(r.body.runId, undefined, 120_000).catch(() => {});
}
writeFileSync(join(OUT, `compare-${MODE}-${LABEL}.json`), JSON.stringify(rows, null, 2));
await stopInflightRuns();
await app.close();
await cf.close?.();
await ptb.close();
await teardownTestDb();
rmSync(tmp, { recursive: true, force: true });
process.exit(0);
