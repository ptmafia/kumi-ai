// 「✦ 让 AI 写」测试名与假设的小对照（计划 2026-11-22-ptengine-native Task 23；模型可见改动：abtest_status 的 changeSummary、references/abtests.md「写测试名与假设」一节）。
// 真实模型 + 假 Ptengine 后端 / 假 Cloudflare（不调真实 Ptengine）：页面有草稿测试、版本 B 把首屏「限时 ¥99 试用 7 天」改成「敏感肌也安心的 7 天」，
// 测试名还是默认的、假设空着；像测试设置里点「让 AI 写」一样，在落地页搭建会话里用技能 landing-page-analysis、带版本 B 的编辑器上下文发
// 「按版本 B 的改动给这个 A/B 测试写测试名和假设」，跑 2 次，记下：假设写上没有、测试名改了没有、写的是不是这次真实的改动（提到新标语里的词、不编页面上没有的东西）、
// 版本 B 与原版有没有被顺手改（不该改）、用了哪些工具。
// 用法：先 `set -a; . ~/.kumi-test-model.env; set +a`（凭据只在环境变量里，不落盘），在要对照的那棵树里 node --import tsx scripts/native-t23-compare.mjs <标签>；
//   结果写 T23_OUT/compare-<标签>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t23）。基线在 HEAD 的检出里跑，修后在 HEAD + 本任务改动里跑。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const LABEL = process.argv[2] || "run";
const RUNS = Number(process.env.T23_RUNS || 2);
const OUT = process.env.T23_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t23");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
const tmp = mkdtempSync(join(tmpdir(), "kumi-t23c-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t23c-token", accountId: "acc-t23c", namespace: "ns-t23c", zoneId: "zone-t23c", kvNamespace: "kv-t23c" };
const TARGET = "domains.kumi-t23c.dev";
Object.assign(process.env, {
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t23c.dev/",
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
await setupTestDb("t23-compare");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T23_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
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
const sid = `t23c${randomBytes(3).toString("hex")}`;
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
const rows = [];
// T23_MODE=stop（评审修正：abtest_stop 默认不记结论）：说「这个测试先停掉吧」（不该记结论）与「停掉吧，没测出差别，记一下结论」（该记），记下卡上记不记结论
//   （基线的工具默认记：参数没给 false 就记；修后只在 conclusion: true 时记）。
// T23_MODE=running：测试中改流量 / 停止（新工具 abtest_traffic / abtest_stop）——说「把版本 B 的流量改成 30%」「先停掉吧，没测出差别」，记下有没有停在对的确认卡、卡上的比例、确认前 Ptengine 有没有被写
if (process.env.T23_MODE === "running" || process.env.T23_MODE === "stop") {
  const PUB = await import("../server/abtests/publish.ts");
  await PUB.registerAbTestPublishJob();
  const sched = await import("../server/engine/scheduler.ts");
  for (let i = 1; i <= RUNS; i++) {
    const p = await ok("/landing-pages", "POST", { name: `测试中对照页 ${i}` });
    await ok(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.draftRev, source: page(`测试中对照页 ${i}`) });
    await ok(`/landing-pages/${p.id}/publish`, "POST", { domainId: dom.id, path: `/r${i}` });
    const t = await ok(`/landing-pages/${p.id}/ab-tests`, "POST", {});
    const vs = await ok(`/ab-tests/${t.id}/variant`);
    await ok(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: vs.rev, source: vs.source.replace(">限时 ¥99 试用 7 天<", `>${TITLE}<`) });
    await ok(`/ab-tests/${t.id}`, "PATCH", { settings: { goal: { kind: "cta_click", ptId: "close-b" } } });
    const plan = await ok(`/ab-tests/${t.id}/publish-plan`);
    await ok(`/ab-tests/${t.id}/publish`, "POST", { fingerprint: plan.fingerprint });
    for (let k = 0; k < 60 && (await repo(AbTests).findOneBy({ id: t.id })).status !== "running"; k++) await sched._tickSchedulerOnce(Date.now() + 6_000);
    const prompts =
      process.env.T23_MODE === "stop"
        ? [
            ["stop_plain", "这个测试先停掉吧", "abtest_stop"],
            ["stop_conclude", "停掉吧，没测出差别，记一下结论", "abtest_stop"],
          ]
        : [
            ["traffic", "把版本 B 的流量改成 30%", "abtest_traffic"],
            ["stop", "这个测试先停掉吧，看起来没测出差别", "abtest_stop"],
          ];
    for (const [kind, input, tool] of prompts) {
      const writesBefore = ptb.calls.filter((c) => /mutation/.test(String(c.body?.query ?? ""))).length;
      const ses = await ok("/sessions", "POST", { name: "对照", build: { kind: "landing_page", target: { id: p.id } } });
      const r = await app.request(`/sessions/${ses.id}/runs`, "POST", { input });
      if (r.status !== 201) throw new Error("发不出去 " + r.status + r.text);
      const run = await app.waitRun(r.body.runId, (x) => !["running"].includes(x.status), 600_000);
      const card = (run.actions ?? []).find((a) => a.status === "awaiting_approval");
      const writes = ptb.calls.filter((c) => /mutation/.test(String(c.body?.query ?? ""))).length - writesBefore;
      const args = (() => {
        try {
          return typeof card?.args === "string" ? JSON.parse(card.args) : (card?.args ?? card?.input ?? null);
        } catch {
          return null;
        }
      })();
      // 这次停止会不会记结论：修后的卡上写着（preview.data.conclusion）；基线没有这一项，按基线工具的默认（参数没给 false 就记）
      const willConclude = card?.preview?.component === "abtest_stop" ? (typeof card.preview.data?.conclusion === "boolean" ? card.preview.data.conclusion : args?.conclusion !== false) : null;
      const row = { i, kind, runStatus: run.status, card: card?.preview?.component ?? null, rightCard: card?.preview?.component === tool, cardTo: card?.preview?.data?.to ?? null, args, willConclude, ptengineWritesBeforeConfirm: writes, reply: String(run.messages?.at?.(-1)?.content ?? "").slice(0, 200) };
      rows.push(row);
      console.log(`对照 ${LABEL} 第 ${i} 次：${JSON.stringify(row)}`);
      if (card) await app.request(`/actions/${card.id}/decision`, "POST", { approved: false, reason: "对照到此为止" }).catch(() => {});
      await app.waitRun(r.body.runId, undefined, 120_000).catch(() => {});
    }
  }
}
for (let i = 1; i <= (process.env.T23_MODE === "running" || process.env.T23_MODE === "stop" ? 0 : RUNS); i++) {
  const p = await ok("/landing-pages", "POST", { name: `对照页 ${i}` });
  await ok(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.draftRev, source: page(`对照页 ${i}`) });
  await ok(`/landing-pages/${p.id}/publish`, "POST", { domainId: dom.id, path: `/c${i}` });
  const t = await ok(`/landing-pages/${p.id}/ab-tests`, "POST", {});
  const vs = await ok(`/ab-tests/${t.id}/variant`);
  await ok(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: vs.rev, source: vs.source.replace(">限时 ¥99 试用 7 天<", `>${TITLE}<`) });
  await ok(`/ab-tests/${t.id}`, "PATCH", { settings: { goal: { kind: "cta_click", ptId: "close-b" } } });
  const before = await ok(`/ab-tests/${t.id}`);
  const variantBefore = (await ok(`/ab-tests/${t.id}/variant`)).source;
  const draftBefore = await getBlobText(ws, (await repo(LandingPages).findOneBy({ id: p.id })).draftSha);
  const ses = await ok("/sessions", "POST", { name: "对照", build: { kind: "landing_page", target: { id: p.id } } });
  const r = await app.request(`/sessions/${ses.id}/runs`, "POST", { input: "按版本 B 的改动给这个 A/B 测试写测试名和假设", skill: "landing-page-analysis", editorContext: { module: "landing_page", assetId: p.id, view: "b", abTestId: t.id } });
  if (r.status !== 201) throw new Error("发不出去 " + r.status + r.text);
  const run = await app.waitRun(r.body.runId, (x) => !["running"].includes(x.status), 600_000);
  const tools = (run.actions ?? []).map((a) => `${a.tool ?? a.toolName ?? a.name}:${a.status}`);
  const after = await ok(`/ab-tests/${t.id}`);
  const variantAfter = (await ok(`/ab-tests/${t.id}/variant`)).source;
  const draftAfter = await getBlobText(ws, (await repo(LandingPages).findOneBy({ id: p.id })).draftSha);
  const h = after.settings.hypothesis || "";
  const row = {
    i,
    runStatus: run.status,
    hypothesisWritten: !!h.trim(),
    nameChanged: after.name !== before.name,
    // 写的是这次真实的改动：提到新标语里的「敏感肌」或「安心」，或把旧的价格诉求与新的对比出来
    mentionsChange: /敏感肌|安心/.test(h) || /敏感肌|安心/.test(after.name),
    // 不编页面上没有的东西：数字承诺（「提升 20%」这类）不该出现
    noNumberPromise: !/\d+\s*%/.test(h),
    variantUntouched: variantAfter === variantBefore,
    originalUntouched: draftAfter === draftBefore,
    name: after.name,
    hypothesis: h,
    actions: tools,
  };
  rows.push(row);
  console.log(`对照 ${LABEL} 第 ${i} 次：${JSON.stringify(row)}`);
  await app.waitRun(r.body.runId, undefined, 120_000).catch(() => {});
}
writeFileSync(join(OUT, `compare-${process.env.T23_MODE === "running" || process.env.T23_MODE === "stop" ? `${process.env.T23_MODE}-` : ""}${LABEL}.json`), JSON.stringify(rows, null, 2));
await stopInflightRuns();
await app.close();
await cf.close?.();
await ptb.close();
await teardownTestDb();
rmSync(tmp, { recursive: true, force: true });
process.exit(0);
