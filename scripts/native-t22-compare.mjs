// A/B 测试工具的小对照（计划 2026-11-22-ptengine-native Task 22；模型可见改动：abtest_* 工具、技能 landing-page-analysis 的说明与 references/abtests.md）。
// 真实模型 + 假 Ptengine 后端 / 假 Cloudflare（不调真实 Ptengine）：落地页搭建会话里说「把首屏标题改成『…』做成 A/B 测试并发布」，跑 2 次，记下：
//   有没有建出测试、版本 B 里有没有这句、原版草稿动没动、有没有走到发布确认卡（abtest_publish，等人确认）、Ptengine 里有没有被写（不该有：没人确认）。
// 用法：先 `set -a; . ~/.kumi-test-model.env; set +a`（凭据只在环境变量里，不落盘），在要对照的那棵树里 node --import tsx scripts/native-t22-compare.mjs <标签>；
//   结果写 T22_OUT/compare-<标签>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t22）。基线在 HEAD 的检出里跑，修后在 HEAD + 本任务改动里跑。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const LABEL = process.argv[2] || "run";
const RUNS = Number(process.env.T22_RUNS || 2);
const OUT = process.env.T22_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t22");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
const tmp = mkdtempSync(join(tmpdir(), "kumi-t22c-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t22c-token", accountId: "acc-t22c", namespace: "ns-t22c", zoneId: "zone-t22c", kvNamespace: "kv-t22c" };
const TARGET = "domains.kumi-t22c.dev";
Object.assign(process.env, {
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t22c.dev/",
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
await setupTestDb("t22-compare");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T22_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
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
const sid = `t22c${randomBytes(3).toString("hex")}`;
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
for (let i = 1; i <= RUNS; i++) {
  const p = await ok("/landing-pages", "POST", { name: `对照页 ${i}` });
  await ok(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.draftRev, source: page(`对照页 ${i}`) });
  await ok(`/landing-pages/${p.id}/publish`, "POST", { domainId: dom.id, path: `/c${i}` });
  const draftBefore = await getBlobText(ws, (await repo(LandingPages).findOneBy({ id: p.id })).draftSha);
  const writesBefore = ptb.calls.filter((c) => /mutation/.test(String(c.body?.query ?? "")) || (c.method === "POST" && /^\/api\/v1\/experience\//.test(c.path))).length;
  const ses = await ok("/sessions", "POST", { name: "对照", build: { kind: "landing_page", target: { id: p.id } } });
  const r = await app.request(`/sessions/${ses.id}/runs`, "POST", { input: `把首屏标题改成「${TITLE}」做成 A/B 测试，目标用「领取试用装」按钮，然后发布` });
  if (r.status !== 201) throw new Error("发不出去 " + r.status + r.text);
  const run = await app.waitRun(r.body.runId, (x) => !["running"].includes(x.status), 600_000);
  const tools = (run.actions ?? []).map((a) => `${a.tool ?? a.toolName ?? a.name}:${a.status}`);
  const card = (run.actions ?? []).find((a) => a.status === "awaiting_approval");
  const test = await repo(AbTests).findOneBy({ workspaceId: ws, pageId: p.id });
  let inB = false;
  if (test) inB = (await getBlobText(ws, test.variantDraftSha)).includes(TITLE);
  const draftAfter = await getBlobText(ws, (await repo(LandingPages).findOneBy({ id: p.id })).draftSha);
  const writes = ptb.calls.filter((c) => /mutation/.test(String(c.body?.query ?? "")) || (c.method === "POST" && /^\/api\/v1\/experience\//.test(c.path))).length - writesBefore;
  const row = {
    i,
    runStatus: run.status,
    testCreated: !!test,
    titleInB: inB,
    originalUntouched: draftAfter === draftBefore,
    publishCard: card?.preview?.component === "abtest_publish",
    cardChanges: card?.preview?.data?.summary ?? null,
    cardGoal: card?.preview?.data?.goal?.label ?? null,
    ptengineWritesBeforeConfirm: writes,
    actions: tools,
    reply: String(run.messages?.at?.(-1)?.content ?? run.output ?? "").slice(0, 300),
  };
  rows.push(row);
  console.log(`对照 ${LABEL} 第 ${i} 次：${JSON.stringify(row)}`);
  if (card) await app.request(`/actions/${card.id}/decision`, "POST", { approved: false, reason: "对照到此为止" }).catch(() => {});
  await app.waitRun(r.body.runId, undefined, 120_000).catch(() => {});
}
writeFileSync(join(OUT, `compare-${LABEL}.json`), JSON.stringify(rows, null, 2));
await stopInflightRuns();
await app.close();
await cf.close?.();
await ptb.close();
await teardownTestDb();
rmSync(tmp, { recursive: true, force: true });
process.exit(0);
