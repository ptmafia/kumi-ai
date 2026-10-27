// 首问 / 重查询提速的前后对比（fix/sp-speed-model）：按 3008 真实问题的 compute_metric 调用序列重放，假平台按 3008 实测的延迟模型回包。
//
// 为什么这组数据代表真实情况：
//   - 问题：docs/product-review/sp-speed/replay-calls.json——3008 只读副本里 10-17 ~ 10-26 两个接了真实 Meta / Shopify 的空间
//     （演示 · Meta 投放盯盘、Martech 开发空间）里模型真正发出的 212 次 compute_metric（84 次运行；带 _oid 筛选的 18 次去掉，假平台的编号对不上），
//     参数原样、先后顺序与间隔照原样（间隔就是模型在想、用户在打字的时间，缓存能不能接上全看它）；
//   - 数据量：Meta 260 个活动 × 61 天（每天约 180 个在投），Shopify 每天约 280 单（3008 真实店一周 1,931–2,064 单）、
//     客户 3 万个（近两个月每天新增约 120 个），和真实账户同一量级；
//   - 延迟：按 3008 events 里 tool_progress 的时间戳拆出来的单次平台调用耗时（scripts 见 docs/product-review/sp-speed/README.md）：
//     Meta insights 不带 actions 中位 1.7 秒、p90 4.5 秒；带 actions 中位 17 秒、p90 约 60 秒；活动列表一页中位 4 秒；
//     Shopify 订单一页（40 单）0.9 秒、客户一页（250 个）0.6 秒；同样的请求第二次按一半（Meta 服务端也有缓存，r15 实测 75 → 34 秒）。
//     每个请求的延迟由请求内容（去掉翻页游标）+ 第几次出现确定性地算出，基线和修后同样的请求同样慢。
//   - 时间压缩 SCALE 倍（默认 10）：平台延迟、调用间隔、60 秒时限、缓存时长一起缩，量出来的毫秒再乘回去，按真实秒数报。
//
// 用法（cwd 任意）：W=<被测代码目录> FAKE_W=<带假平台的代码目录> OUT=<结果.json> node --import tsx scripts/stability/replay-bench.ts
// 每个「段」（同一空间、前后间隔不到 30 分钟的一串运行）开始前清空实时缓存，等于新的一天第一次问。
const W = process.env.W ?? process.cwd();
const FAKE_W = process.env.FAKE_W ?? W;
const SCALE = Number(process.env.SCALE ?? 10);
const sec = (s: number) => String(Math.round((s * 1000) / SCALE));
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.KUMI_SKIP_DOTENV = "1";
process.env.KUMI_PREFETCH = "off";
process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = sec(60);
process.env.ONTOLOGY_LIVE_TIMEOUT_MS = sec(20);
process.env.INTEGRATION_TIMEOUT_MS = sec(30);
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = sec(120);
process.env.ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS = sec(60);
process.env.ONTOLOGY_LIVE_CACHE_CLOSED_TTL_MS = sec(15 * 60);
import { readFileSync, writeFileSync } from "node:fs";

const { setupTestDb, teardownTestDb, seedWorkspace } = await import(W + "/tests/helpers/db.ts");
await setupTestDb("replay-bench-" + process.pid);
await import(W + "/server/assets/hooks");
const { startFakePlatforms, FAKE_IDS } = await import(FAKE_W + "/tests/helpers/fake-ad-platforms.ts");
const fake = await startFakePlatforms();
const { addResource } = await import(W + "/server/store.ts");
const { saveDraft, getOntology, patchOntology, ensureCore } = await import(W + "/server/ontology/defs.ts");
const { publish } = await import(W + "/server/ontology/publish.ts");
const { loadRuntime } = await import(W + "/server/ontology/runtime.ts");
const { metricResult } = await import(W + "/server/ontology/tools.ts");
const { applyPackFor } = await import(W + "/server/ontology/packs/sources.ts");
const { mergeDefs } = await import(W + "/shared/ontology/merge.ts");
const { emptyDef } = await import(W + "/shared/ontology/types.ts");
const { clearLiveCache } = await import(W + "/server/ontology/live-cache.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_replay", userId: "u_replay", name: "Replay" });
const defs = fake.integrations();
for (const p of ["meta", "shopify"] as const) await addResource(ctx, "integration", defs[p].name, defs[p].data, defs[p].secret);
await ensureCore(ctx);
let def = emptyDef();
const settings: Record<string, string> = {};
for (const p of ["meta", "shopify"] as const) {
  const r = await applyPackFor(ctx, p, { settings: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "CNY" });
  def = mergeDefs(def, r.fragment);
  Object.assign(settings, r.settings);
}
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await patchOntology(ctx, "core", { settings: { values: settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
const pub = await publish(ctx, "core");
if ((pub as { ok?: boolean })?.ok === false) throw new Error(JSON.stringify(pub).slice(0, 600));
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });

// ---------------------------------------------------------------- 数据（确定性）
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const day = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);
const N = 260;
const cid = (c: number) => `120247${String(c).padStart(8, "0")}009`;
fake.meta.campaigns.splice(0, Infinity);
fake.meta.insights.splice(0, Infinity);
for (let c = 1; c <= N; c++) fake.meta.campaigns.push({ id: cid(c), account_id: FAKE_IDS.metaAccount.slice(4), name: `【zt】【销量-图文】活动 ${c}`, status: c % 4 ? "ACTIVE" : "PAUSED", daily_budget: String(100 + c) } as never);
for (let n = 0; n <= 60; n++)
  for (let c = 1; c <= N; c++) {
    if (rnd() < 0.3) continue;
    const spend = Math.round((20 + rnd() * 300) * 100) / 100;
    const conv = Math.floor(rnd() * 6);
    fake.meta.insights.push({ campaign_id: cid(c), campaign_name: `【zt】【销量-图文】活动 ${c}`, date_start: day(n), spend: spend.toFixed(2), impressions: String(Math.round(spend * 90)), clicks: String(Math.round(spend * 1.3)), account_currency: "CNY", actions: [{ action_type: "omni_purchase", value: String(conv) }], action_values: [{ action_type: "omni_purchase", value: (conv * (60 + rnd() * 120)).toFixed(2) }] } as never);
  }
fake.honorFields.meta = true;
fake.shopify.customers.splice(0, Infinity);
fake.shopify.orders.splice(0, Infinity);
const CUST = 30_000;
for (let i = 0; i < CUST; i++) {
  // 前 2.3 万个是两年前到两个月前注册的，后面每天约 120 个
  const created = i < 23_000 ? new Date(Date.parse(day(61) + "T00:00:00Z") - (23_000 - i) * 2_700_000).toISOString() : `${day(Math.floor((CUST - i) / 116))}T0${i % 10}:00:00+08:00`;
  fake.shopify.customers.push({ id: `gid://shopify/Customer/${700000 + i}`, legacyResourceId: String(700000 + i), createdAt: created, updatedAt: created, state: "ENABLED", numberOfOrders: 1 + (i % 3), amountSpent: { amount: "320.00", currencyCode: "CNY" } } as never);
}
let on = 0;
const price = (n: number) => ({ shopMoney: { amount: n.toFixed(2), currencyCode: "CNY" } });
for (let n = 60; n >= 0; n--) {
  const per = 260 + Math.floor(rnd() * 40);
  for (let k = 0; k < per; k++) {
    const at = `${day(n)}T${String(Math.floor((k / per) * 24)).padStart(2, "0")}:${String(k % 60).padStart(2, "0")}:00+08:00`;
    const sub = 150 + Math.floor(rnd() * 400);
    const cust = rnd() < 0.4 ? CUST - 1 - Math.floor(rnd() * 7000) : Math.floor(rnd() * 23_000);
    on++;
    fake.shopify.orders.push({ id: `gid://shopify/Order/${6000000 + on}`, legacyResourceId: String(6000000 + on), name: `#${100000 + on}`, createdAt: at, processedAt: at, updatedAt: at, test: false, cancelledAt: on % 97 ? null : at, currencyCode: "CNY", presentmentCurrencyCode: "CNY", sourceName: "web", totalPriceSet: price(sub + 10), currentTotalPriceSet: price(sub + 10), subtotalPriceSet: price(sub), totalTaxSet: price(0), totalShippingPriceSet: price(10), totalDiscountsSet: price(0), totalRefundedSet: price(on % 11 ? 0 : sub), customer: { id: `gid://shopify/Customer/${700000 + cust}` }, customerJourneySummary: { ready: true, customerOrderIndex: cust >= 23_000 && rnd() < 0.7 ? 1 : 2, daysToConversion: 1, firstVisit: null, lastVisit: { source: "facebook", landingPage: "/", occurredAt: at, utmParameters: { source: "facebook", medium: "paid_social", campaign: `活动 ${1 + (on % N)}`, content: null, term: null } } } } as never);
  }
}

// ---------------------------------------------------------------- 延迟模型（3008 实测拆分，按请求内容确定性地取）
const seen = new Map<string, number>();
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1_000_000) / 1_000_000;
};
/** 对数正态：中位 median、p90 = median × e^(1.2816σ) */
const logn = (median: number, sigma: number, u: number) => {
  const z = Math.sqrt(2) * erfinv(2 * Math.min(0.999, Math.max(0.001, u)) - 1);
  return median * Math.exp(sigma * z);
};
function erfinv(x: number) {
  const a = 0.147;
  const ln = Math.log(1 - x * x);
  const t = 2 / (Math.PI * a) + ln / 2;
  return Math.sign(x) * Math.sqrt(Math.sqrt(t * t - ln / a) - t);
}
const delay = (platform: string) => (c: { path: string; query?: Record<string, unknown>; body?: Record<string, unknown> }) => {
  const q = { ...(c.query ?? {}) };
  delete q.after;
  const vars = { ...((c.body?.variables as Record<string, unknown>) ?? {}) };
  const after = vars.after ?? c.query?.after ?? "";
  delete vars.after;
  const key = platform + c.path + JSON.stringify(q) + JSON.stringify(vars) + String(c.body?.query ?? "").slice(0, 40);
  const nth = (seen.get(key + after) ?? 0) + 1;
  seen.set(key + after, nth);
  const u = hash(key + "|" + after);
  let s: number;
  if (platform === "meta") {
    if (c.path.endsWith("/insights")) s = /actions|action_values/.test(String(q.fields ?? "")) ? logn(17, 1.0, u) : logn(1.7, 0.76, u);
    else s = logn(4, 0.6, u);
  } else s = /customers\(/.test(String(c.body?.query ?? "")) ? logn(0.6, 0.3, u) : logn(0.9, 0.3, u);
  if (nth > 1) s /= 2;
  return Math.round((s * 1000) / SCALE);
};
fake.delayFn.meta = delay("meta") as never;
fake.delayFn.shopify = delay("shopify") as never;

// ---------------------------------------------------------------- 重放
type Call = { ws: string; run: string; t: number; day: string; realMs: number; args: Record<string, unknown> };
const calls: Call[] = JSON.parse(readFileSync(new URL("../../docs/product-review/sp-speed/replay-calls.json", import.meta.url), "utf8")).calls;
// 显式日期按「离那天几天」平移到今天
const shift = (args: Record<string, unknown>, from: string) => {
  const dd = Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000);
  const mv = (s: string) => s.replace(/\d{4}-\d{2}-\d{2}/g, (d) => new Date(Date.parse(d) + dd * 86_400_000).toISOString().slice(0, 10));
  const out = JSON.parse(mv(JSON.stringify(args)));
  // 模型常把期间写成 JSON 字符串（compute_metric 工具层会先解析，这里直接调 metricResult，照样解析）
  if (typeof out.period === "string" && out.period.trim().startsWith("{")) out.period = JSON.parse(out.period);
  return out;
};
// 按空间分开（两个真实空间的缓存互不相干），各自按 30 分钟的空档切段，一段一段跑
const segments: Call[][] = [];
for (const ws of [...new Set(calls.map((c) => c.ws))])
  for (const c of calls.filter((x) => x.ws === ws)) {
    const last = segments.at(-1)?.at(-1);
    if (!last || last.ws !== c.ws || c.t - last.t > 30 * 60_000) segments.push([c]);
    else segments.at(-1)!.push(c);
  }
const results: { run: string; i: number; metric: unknown; realMs: number; ms: number; truncated: boolean; err?: string; value?: unknown }[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (const seg of segments) {
  clearLiveCache();
  seen.clear();
  const t0 = Date.now();
  const pending: Promise<void>[] = [];
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    // 原来的发起时刻（按比例缩短）；同一轮里一起发出的（相隔不到 1 秒）并行
    const at = (c.t - seg[0].t) / SCALE;
    const wait = at - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
    const p = (async () => {
      const s = Date.now();
      try {
        const out = (await metricResult(ctx, rt, shift(c.args, c.day) as never, { locale: "zh" })) as { truncated?: boolean; total?: { value?: unknown } };
        results.push({ run: c.run, i, metric: c.args.metric, realMs: c.realMs, ms: (Date.now() - s) * SCALE, truncated: !!out.truncated, value: out.total?.value ?? null });
      } catch (e) {
        results.push({ run: c.run, i, metric: c.args.metric, realMs: c.realMs, ms: (Date.now() - s) * SCALE, truncated: false, err: String((e as Error)?.message ?? e).slice(0, 160) });
      }
    })();
    pending.push(p);
    // 下一次调用是不是同一轮（原来相隔不到 1 秒）：不是就等这一次做完（模型拿到结果才发下一个）
    const next = seg[i + 1];
    if (!next || next.run !== c.run || next.t - c.t > 1000) await Promise.all(pending.splice(0));
  }
  await Promise.all(pending);
  console.error(`[replay] 段 ${segments.indexOf(seg) + 1}/${segments.length}（${seg[0].ws} ${seg[0].day}，${seg.length} 次）完成，已 ${results.length} 次`);
}
const q = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null;
};
const byRun = new Map<string, { ms: number; realMs: number }>();
for (const r of results) {
  const x = byRun.get(r.run) ?? { ms: 0, realMs: 0 };
  // 同一轮并行的按最长的算太复杂：按顺序累加（与真实 events 的口径一致，都是各次调用耗时之和）
  x.ms += r.ms;
  x.realMs += r.realMs;
  byRun.set(r.run, x);
}
const runs = [...byRun.values()];
const summary = {
  W,
  calls: results.length,
  errors: results.filter((r) => r.err).length,
  truncated: results.filter((r) => r.truncated).length,
  call: { p50: q(results.map((r) => r.ms), 0.5), p90: q(results.map((r) => r.ms), 0.9), max: q(results.map((r) => r.ms), 1) },
  question: { n: runs.length, p50: q(runs.map((r) => r.ms), 0.5), p90: q(runs.map((r) => r.ms), 0.9) },
  real3008: { callP50: q(results.map((r) => r.realMs), 0.5), callP90: q(results.map((r) => r.realMs), 0.9), questionP50: q(runs.map((r) => r.realMs), 0.5), questionP90: q(runs.map((r) => r.realMs), 0.9) },
  platformCalls: { meta: fake.callsOf("meta").length, shopify: fake.callsOf("shopify").length },
};
console.log(JSON.stringify(summary, null, 1));
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ summary, results }, null, 1));
await fake.close();
await teardownTestDb();
process.exit(0);
