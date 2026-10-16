// 稳定性测试用假平台：固定端口的代理，转发到门槛假平台（scripts/gate/fake-platforms.ts）；/ptengine/… 转给假的 Ptengine MCP
// （tests/helpers/fake-ptengine-mcp.ts，近 30 天每天按来源 / 活动参数 / 落地页的访问，活动参数用门槛 Meta 活动的名字）；
// /__ctl/writes?platform=meta、/__ctl/reset、/__ctl/refresh（按当前「今天」重建假数据，跨零点用）、/__ctl/info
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
const send = (res, s, v) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/__ctl/")) {
    const k = u.pathname.slice(7);
    if (k === "writes") { const p = u.searchParams.get("platform"); return send(res, 200, { count: fake.writes(p), calls: fake.writeCalls(p).map((c) => ({ path: c.path, body: c.body })) }); }
    if (k === "reset") { fake.restore(); return send(res, 200, { ok: true }); }
    if (k === "refresh") { const old = fake; fake = await startGateFakePlatforms(); await old.close?.(); pt.today = fake.today; seedPt(); return send(res, 200, { today: fake.today }); }
    if (k === "info") return send(res, 200, { today: fake.today, last30: fake.last30, inner: fake.url });
    return send(res, 404, {});
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const isPt = u.pathname.startsWith("/ptengine/");
  const target = new URL(isPt ? pt.url : fake.url);
  const path = isPt ? req.url.slice("/ptengine".length) : target.pathname.replace(/\/$/, "") + req.url;
  const p = http.request({ host: target.hostname, port: target.port, method: req.method, path, headers: { ...req.headers, host: target.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  p.on("error", (e) => send(res, 502, { error: String(e) }));
  p.end(Buffer.concat(chunks));
});
await new Promise((r) => srv.listen(port, "127.0.0.1", r));
console.log(JSON.stringify({ url: `http://127.0.0.1:${srv.address().port}`, inner: fake.url, today: fake.today }));
