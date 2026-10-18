// 抓请求体 + 交替重放测首字：node replay-proxy.mjs <port> <dir>
// 服务端发来的请求照常转发并存请求体；第一次见到的鉴权头只留在内存里（不写盘、不打印），供 /__replay 用。
// GET /__replay?a=<file>&b=<file>&n=<N>：a、b 两份请求体交替各发 N 次（流式），记每次的首个内容块时间与用量
import http from "node:http";
import { appendFileSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
const [port, DIR] = process.argv.slice(2);
const UP = "https://openrouter.ai/api/v1";
mkdirSync(DIR, { recursive: true });
let n = 0;
let auth = null;
const HOP = new Set(["host", "content-length", "connection", "keep-alive", "transfer-encoding", "accept-encoding", "upgrade", "proxy-connection", "te", "trailer"]);
async function once(bodyBuf) {
  const t0 = Date.now();
  const r = await fetch(UP + "/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: auth }, body: bodyBuf });
  let first = null, tail = "";
  for await (const c of r.body) {
    const s = Buffer.from(c).toString("utf8");
    if (first === null && /"(content|reasoning|reasoning_content)":"[^"]/.test(s)) first = Date.now() - t0;
    tail = (tail + s).slice(-4000);
  }
  const cached = /"cached_tokens":\s*(\d+)/.exec(tail)?.[1];
  const prompt = /"prompt_tokens":\s*(\d+)/.exec(tail)?.[1];
  return { status: r.status, ttft: first, total: Date.now() - t0, cached: Number(cached), prompt: Number(prompt) };
}
http.createServer(async (req, res) => {
  if (req.url.startsWith("/__replay")) {
    const u = new URL(req.url, "http://x");
    const a = readFileSync(u.searchParams.get("a")), b = readFileSync(u.searchParams.get("b"));
    const N = Number(u.searchParams.get("n") || 10);
    if (!auth) { res.writeHead(400); return res.end("no auth yet"); }
    const out = [];
    for (let i = 0; i < N; i++) {
      for (const [k, body] of i % 2 ? [["b", b], ["a", a]] : [["a", a], ["b", b]]) {
        try { out.push({ k, i, ...(await once(body)) }); } catch (e) { out.push({ k, i, err: String(e) }); }
      }
    }
    appendFileSync(`${DIR}/replay.jsonl`, out.map((x) => JSON.stringify(x)).join("\n") + "\n");
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(out));
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  if (!auth && req.headers.authorization) auth = req.headers.authorization;
  const id = String(++n).padStart(5, "0");
  if (req.method === "POST" && body.length) writeFileSync(`${DIR}/req-${id}.json`, body);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  let up;
  try {
    up = await fetch(UP + req.url.replace(/^\/api\/v1/, ""), { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body });
  } catch (e) {
    res.writeHead(502);
    return res.end();
  }
  res.writeHead(up.status, Object.fromEntries([...up.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k))));
  if (up.body) for await (const c of up.body) res.write(c);
  res.end();
}).listen(Number(port), "127.0.0.1", () => console.log("replay proxy up", port));
