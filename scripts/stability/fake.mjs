// 稳定性测试用假平台：固定端口的代理，转发到门槛假平台（scripts/gate/fake-platforms.ts）；
// /__ctl/writes?platform=meta、/__ctl/reset、/__ctl/refresh（按当前「今天」重建假数据，跨零点用）、/__ctl/info
import http from "node:http";
const W = process.env.WT;
const { startGateFakePlatforms } = await import(W + "/scripts/gate/fake-platforms.ts");
let fake = await startGateFakePlatforms();
const port = Number(process.env.FAKE_PORT || 0);
const send = (res, s, v) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/__ctl/")) {
    const k = u.pathname.slice(7);
    if (k === "writes") { const p = u.searchParams.get("platform"); return send(res, 200, { count: fake.writes(p), calls: fake.writeCalls(p).map((c) => ({ path: c.path, body: c.body })) }); }
    if (k === "reset") { fake.restore(); return send(res, 200, { ok: true }); }
    if (k === "refresh") { const old = fake; fake = await startGateFakePlatforms(); await old.close?.(); return send(res, 200, { today: fake.today }); }
    if (k === "info") return send(res, 200, { today: fake.today, last30: fake.last30, inner: fake.url });
    return send(res, 404, {});
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const target = new URL(fake.url);
  const p = http.request({ host: target.hostname, port: target.port, method: req.method, path: (target.pathname.replace(/\/$/, "") + req.url), headers: { ...req.headers, host: target.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  p.on("error", (e) => send(res, 502, { error: String(e) }));
  p.end(Buffer.concat(chunks));
});
await new Promise((r) => srv.listen(port, "127.0.0.1", r));
console.log(JSON.stringify({ url: `http://127.0.0.1:${srv.address().port}`, inner: fake.url, today: fake.today }));
