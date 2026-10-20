// 稳定性测试用假平台：固定端口的代理，转发到门槛假平台（scripts/gate/fake-platforms.ts）；/ptengine/… 转给假的 Ptengine MCP
// （tests/helpers/fake-ptengine-mcp.ts，近 30 天每天按来源 / 活动参数 / 落地页的访问，活动参数用门槛 Meta 活动的名字）；
// /__ctl/writes?platform=meta、/__ctl/reset、/__ctl/refresh（按当前「今天」重建假数据，跨零点用）、/__ctl/info
// /__ctl/scenario?name=dup|zero|zerowide|slow（真实复测 r2 的触发场景，只在单独跑 T-* 用例时打开，跑完 /__ctl/refresh 复原）：
//   dup：加 3 个同名的 Meta 活动「品牌词 · 同名」（状态、日预算单看都分不开，两个合起来才分得开）；
//   zero：再加 6 个花了钱、没有转化的活动（懂你：排名默认不比零转化的，feat/ux-sensible-defaults）；
//   slow：再加 560 个长尾活动（每天一页放不下）、Meta 的 insights 每次慢 4 秒——配合服务的 ONTOLOGY_LIVE_SLOW_TIMEOUT_MS 截断出「只取到一部分」的日子
// FAKE_DELAY_MS（或 /__ctl/delay?ms=N 随时改）：每个平台请求（不含 /__ctl/）先等这么久再转发，模拟真实平台的响应时间（边想边取的时延对照用，feat/ux-prefetch）
import http from "node:http";
const W = process.env.WT;
const { startGateFakePlatforms } = await import(W + "/scripts/gate/fake-platforms.ts");
let fake = await startGateFakePlatforms();
const { startFakePtengine } = await import(W + "/tests/helpers/fake-ptengine-mcp.ts");
const { GATE_META } = await import(W + "/scripts/gate/fake-platforms.ts");
const pt = await startFakePtengine({ today: fake.today });
const seedPt = () => {
  pt.rows.length = 0;
  const from = new Date(fake.last30.from + "T00:00:00Z");
  for (let i = 0; i < 31; i++) {
    const d = new Date(from); d.setUTCDate(d.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    const f = 0.85 + ((i * 7) % 11) / 100;
    GATE_META.filter((c) => c.status === "ACTIVE").forEach((c, k) => {
      const s = Math.round((400 - k * 25) * f);
      pt.rows.push({ date, source_channel: "Campaign $$ facebook", campaign: c.name, landing_page: k % 2 ? "/products/linen-shirt" : "/pages/holiday", sessions: s, users: Math.round(s * 0.8), bounced: Math.round(s * (0.55 + k / 50)), durationMs: 60000 + k * 5000, base: Math.round(s * 0.8), goals: { "goal-buy-1": Math.round(s * 0.02) } });
    });
    pt.rows.push({ date, source_channel: "Search $$ google", campaign: "", landing_page: "/", sessions: Math.round(900 * f), users: Math.round(760 * f), bounced: Math.round(400 * f), durationMs: 120000, base: Math.round(760 * f), goals: { "goal-buy-1": Math.round(20 * f) } });
    pt.rows.push({ date, source_channel: "Direct", campaign: "", landing_page: "/", sessions: Math.round(600 * f), users: Math.round(500 * f), bounced: Math.round(200 * f), durationMs: 90000, base: Math.round(500 * f), goals: { "goal-buy-1": Math.round(15 * f) } });
  }
};
seedPt();
const port = Number(process.env.FAKE_PORT || 0);
let delayMs = Number(process.env.FAKE_DELAY_MS || 0);
const send = (res, s, v) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/__ctl/")) {
    const k = u.pathname.slice(7);
    if (k === "writes") { const p = u.searchParams.get("platform"); return send(res, 200, { count: fake.writes(p), calls: fake.writeCalls(p).map((c) => ({ path: c.path, body: c.body })) }); }
    if (k === "reset") { fake.restore(); return send(res, 200, { ok: true }); }
    if (k === "refresh") { const old = fake; fake = await startGateFakePlatforms(); await old.close?.(); pt.today = fake.today; seedPt(); return send(res, 200, { today: fake.today }); }
    if (k === "delay") { delayMs = Math.max(0, Number(u.searchParams.get("ms")) || 0); return send(res, 200, { delayMs }); }
    if (k === "info") return send(res, 200, { today: fake.today, last30: fake.last30, inner: fake.url });
    if (k === "scenario") return send(res, 200, scenario(u.searchParams.get("name")));
    return send(res, 404, {});
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  const isPt = u.pathname.startsWith("/ptengine/");
  const target = new URL(isPt ? pt.url : fake.url);
  const path = isPt ? req.url.slice("/ptengine".length) : target.pathname.replace(/\/$/, "") + req.url;
  const p = http.request({ host: target.hostname, port: target.port, method: req.method, path, headers: { ...req.headers, host: target.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  p.on("error", (e) => send(res, 502, { error: String(e) }));
  p.end(Buffer.concat(chunks));
});
function scenario(name) {
  const days = [];
  for (let i = 30; i >= 0; i--) days.push(new Date(Date.parse(fake.today + "T00:00:00Z") - i * 86_400_000).toISOString().slice(0, 10));
  const row = (id, name, d, spend, roas) => ({ campaign_id: id, campaign_name: name, date_start: d, date_stop: d, spend: spend.toFixed(2), impressions: "1000", clicks: "40", account_currency: "CNY", actions: [{ action_type: "omni_purchase", value: "1" }], action_values: [{ action_type: "omni_purchase", value: (spend * roas).toFixed(2) }] });
  const add = (list) => {
    for (const c of list) {
      fake.meta.campaigns.push({ id: c.id, name: c.name, status: c.status, account_id: fake.meta.campaigns[0]?.account_id, daily_budget: String(c.budget * 100) });
      for (const d of days) fake.meta.insights.push(row(c.id, c.name, d, c.spend, c.roas));
    }
  };
  if (name === "dup" || name === "slow")
    add([
      { id: "120200000000901", name: "品牌词 · 同名", status: "ACTIVE", budget: 3000, spend: 900, roas: 2.2 },
      { id: "120200000000902", name: "品牌词 · 同名", status: "PAUSED", budget: 3000, spend: 300, roas: 1.1 },
      { id: "120200000000903", name: "品牌词 · 同名", status: "PAUSED", budget: 5000, spend: 600, roas: 1.6 },
    ]);
  // dupworst（fix/pause-readonly 验收）：再加一个在投、和「秋季清仓 F」同名的活动，ROAS 0.55——上周最差的 3 个里有两个同名（确认卡要分得清）
  // reset 只恢复活动列表、不清按天的数：再开时只补活动，不重复加数（可重复调用）
  if (name === "dupworst") {
    const d = { id: "120200000000906", name: "秋季清仓 F", status: "ACTIVE", budget: 2500, spend: 1800, roas: 0.55 };
    if (fake.meta.campaigns.some((c) => c.id === d.id)) {}
    else if (fake.meta.insights.some((r) => r.campaign_id === d.id)) fake.meta.campaigns.push({ id: d.id, name: d.name, status: d.status, account_id: fake.meta.campaigns[0]?.account_id, daily_budget: String(d.budget * 100) });
    else add([d]);
  }
  if (name === "zero")
    add(Array.from({ length: 6 }, (_, i) => ({ id: String(120200000000950 + i), name: `零转化 ${String.fromCharCode(80 + i)}`, status: "ACTIVE", budget: 2000, spend: 600 + i * 90, roas: 0 })));
  // zerowide（真实复测 r15 p7-zero）：再加 110 个有转化的活动和 8 个花了钱、没有转化的——有值的活动超过 100 个，按值从高到低取前 100 时没转化的都排在后面
  if (name === "zerowide") {
    add(Array.from({ length: 110 }, (_, i) => ({ id: String(120200000002000 + i), name: `长尾转化 ${i + 1}`, status: "ACTIVE", budget: 500, spend: 40 + (i % 9) * 5, roas: 1.2 + (i % 13) / 10 })));
    add(Array.from({ length: 8 }, (_, i) => ({ id: String(120200000003000 + i), name: `零转化 ${String.fromCharCode(80 + i)}`, status: "ACTIVE", budget: 2000, spend: 300 + i * 40, roas: 0 })));
  }
  if (name === "slow") {
    add(Array.from({ length: 560 }, (_, i) => ({ id: String(120200000001000 + i), name: `长尾 ${i + 1}`, status: "ACTIVE", budget: 10, spend: 5 + (i % 7), roas: 1.5 })));
    fake.delayFn.meta = (c) => (/insights/.test(String(c.path ?? "")) ? 4000 : 0);
  }
  return { ok: true, campaigns: fake.meta.campaigns.length, insights: fake.meta.insights.length };
}

await new Promise((r) => srv.listen(port, "127.0.0.1", r));
console.log(JSON.stringify({ url: `http://127.0.0.1:${srv.address().port}`, inner: fake.url, today: fake.today }));
