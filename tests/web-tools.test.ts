/**
 * 联网调研工具（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1、§8；server/engine/web-tools.ts）：
 * - web_search：DuckDuckGo HTML 结果解析（解开 /l/?uddg= 跳转、去广告），DDG 被限流（202）时回退 Bing（解开 /ck/a?u=a1…），都失败如实返回；
 * - web_fetch：safeFetch + jsdom 取可见正文 / 标题 / 描述 / 绝对链接；内网地址、跳转到内网拒绝；非 HTML 说明原因；4xx 不给错误页内容；
 * - 只在企划搭建会话里挂；按外部内容处理；限流按工作空间、计数在数据库（跨节点共享）。
 * 假站点：官方搜索地址与「公网」测试域名经 _setUrlRewriteForTests 改发到本机 localhost（只放行 localhost，127.0.0.1 仍算内网）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { gzipSync } from "node:zlib";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import type { ToolInvocation } from "../server/engine/agent-types.ts";
import type { Context } from "../server/store";
import type { SessionBuild, SessionBuildKind } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

await setupTestDb("web-tools");
const W = await import("../server/engine/web-tools.ts");
const net = await import("../server/network.ts");
const { rateLimit, _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { resource, now } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
const { isExternalContentTool } = await import("../server/engine/external-content.ts");

// ── 假站点 ─────────────────────────────────────────────────────────────

const enc = (u: string) => encodeURIComponent(u);
const b64 = (u: string) => "a1" + Buffer.from(u).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const DDG_HTML = `<html><body>
<div class="result results_links"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=${enc("https://brand.example.jp/about?x=1")}&rut=abc">ブランド <b>公式</b></a></h2>
  <a class="result__snippet" href="#">ブランドの  公式サイト。</a></div>
<div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ads.example&u3=x">広告</a><a class="result__snippet">ad</a></div>
<div class="result result--ad"><a class="result__a" href="//duckduckgo.com/l/?uddg=${enc("https://sponsor.example.com/")}">広告2</a></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${enc("https://rival.example.com/")}">競合</a><div class="result__snippet">競合の説明</div></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${enc("https://brand.example.jp/about?x=1")}">重複</a></div>
</body></html>`;
const BING_HTML = `<html><body><ol id="b_results">
<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=1&amp;u=${b64("https://review.example.net/item/1")}&amp;ntb=1">口コミ</a></h2><p class="b_attribution">review.example.net</p><div class="b_caption"><p>口コミまとめ</p></div></li>
<li class="b_algo"><h2><a href="https://direct.example.org/page">直接リンク</a></h2><p>direct</p></li>
<li class="b_ad"><h2><a href="https://www.bing.com/aclick?ld=x">広告</a></h2></li>
</ol></body></html>`;

const LONG = "長".repeat(12_000);
const PAGE = `<!doctype html><html><head><title> 春の新作 | Brand </title><meta name="description" content="春の新作コレクション"><style>.x{color:red}</style>
<script>window.SECRET="script-text"</script></head><body>
<header><nav><a href="/about">About</a> <a href="https://other.example.com/x#frag">外部</a> <a href="mailto:a@b.c">mail</a> <a href="/about#team">About again</a></nav></header>
<main><h1>春の新作</h1><p>軽くて<b>暖かい</b>ダウン。</p><p>送料無料</p>
<div hidden>隠しテキスト</div><div style="display: none">非表示</div><noscript>noscript-text</noscript><svg><text>svg-text</text></svg>
<img src="/a.png" alt="商品写真"><template><p>template-text</p></template></main></body></html>`;

let mode: "ddg" | "ddg-limited" | "ddg-limited-bing-down" | "both-down" | "both-empty" = "ddg";
// 2 万层嵌套的 div（恶意页面：递归遍历会爆栈、同步解析会卡住主线程）
const DEEP = `<html><body>${"<div>".repeat(20_000)}深い${"</div>".repeat(20_000)}</body></html>`;
const BIG_META = `<html><head><title>${"T".repeat(5000)}</title><meta name="description" content="${"D".repeat(5000)}"></head><body><p>x</p>
<a href="/ok">ok</a><a href="/${"q".repeat(600)}">long</a>${Array.from({ length: 150 }, (_, i) => `<a href="/p/${i}/${"z".repeat(300)}">${i}</a>`).join("")}</body></html>`;
const hits: string[] = [];
const site = createServer((req: IncomingMessage, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  hits.push(u.pathname + u.search);
  const html = (body: string | Buffer, status = 200, type = "text/html; charset=utf-8") => res.writeHead(status, { "content-type": type }).end(body);
  if (u.pathname === "/ddg/html/") {
    if (mode === "both-down") return res.destroy();
    if (mode === "ddg-limited" || mode === "ddg-limited-bing-down") return html("<html><body>slow down</body></html>", 202);
    if (mode === "both-empty") return html("<html><body>no results</body></html>");
    return html(DDG_HTML);
  }
  if (u.pathname === "/bing/search") {
    if (mode === "both-down" || mode === "ddg-limited-bing-down") return res.destroy();
    if (mode === "both-empty") return html("<html><body></body></html>");
    return html(BING_HTML);
  }
  if (u.pathname === "/page") return html(PAGE);
  if (u.pathname === "/deep") return html(DEEP);
  if (u.pathname === "/unclosed") return html("<html><body><p>前</p>" + "<script>a".repeat(100_000));
  if (u.pathname === "/big-meta") return html(BIG_META);
  if (u.pathname === "/gzip") return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" }).end(gzipSync(Buffer.from(PAGE)));
  if (u.pathname === "/weird-encoding") return res.writeHead(200, { "content-type": "text/html", "content-encoding": "zstd-x" }).end("??");
  if (u.pathname === "/long") return html(`<html><body><p>${LONG}</p></body></html>`);
  // 「日本」的 Shift_JIS 字节（93 FA 96 7B）
  if (u.pathname === "/sjis") return html(Buffer.concat([Buffer.from("<html><head><title>"), Buffer.from([0x93, 0xfa, 0x96, 0x7b]), Buffer.from("</title></head><body>ok</body></html>")]), 200, "text/html; charset=Shift_JIS");
  if (u.pathname === "/plain") return html("第一行\r\n\r\n\r\n\r\n第二行", 200, "text/plain; charset=utf-8");
  if (u.pathname === "/pdf") return html(Buffer.from("%PDF-1.4"), 200, "application/pdf");
  if (u.pathname === "/missing") return html("<html><body>ページが見つかりません</body></html>", 404);
  if (u.pathname === "/hop") return res.writeHead(302, { location: "/page" }).end();
  if (u.pathname === "/to-private") return res.writeHead(302, { location: `http://127.0.0.1:${port}/secret` }).end();
  if (u.pathname === "/to-metadata") return res.writeHead(301, { location: "http://169.254.169.254/latest/meta-data" }).end();
  if (u.pathname === "/loop") return res.writeHead(302, { location: "/loop" }).end();
  if (u.pathname === "/secret") return html("<html><body>内网的秘密</body></html>");
  html("not found", 404, "text/plain");
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const port = (site.address() as { port: number }).port;
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost";
net._setUrlRewriteForTests((u) =>
  u
    .replace("https://html.duckduckgo.com/", `http://localhost:${port}/ddg/`)
    .replace("https://www.bing.com/", `http://localhost:${port}/bing/`)
    .replace("https://shop.example.com/", `http://localhost:${port}/`),
);

after(async () => {
  net._setUrlRewriteForTests(undefined);
  delete process.env.ALLOW_PRIVATE_INTEGRATIONS;
  delete process.env.PRIVATE_INTEGRATION_HOSTS;
  site.closeAllConnections();
  await new Promise<void>((r) => site.close(() => r()));
  await teardownTestDb();
});

const ws = "ws_web_tools";
await seedWorkspace({ workspaceId: ws, userId: "u_web_owner", name: "Web" });
const owner: Context = { workspaceId: ws, userId: "u_web_owner", role: "owner" };
const opts = { workspaceId: ws };

// ── 搜索 ───────────────────────────────────────────────────────────────

test("search parses ddg and falls back", async () => {
  await _resetRateLimitsForTests("web_");
  // 纯函数：跳转解包、去广告、去重
  assert.equal(W.resolveDdgUrl(`//duckduckgo.com/l/?uddg=${enc("https://a.example/x")}`), "https://a.example/x");
  assert.equal(W.resolveDdgUrl("https://duckduckgo.com/y.js?ad_domain=x"), null);
  assert.equal(W.resolveDdgUrl(`//duckduckgo.com/l/?uddg=${enc("javascript:alert(1)")}`), null);
  assert.equal(W.resolveBingUrl(`https://www.bing.com/ck/a?u=${b64("https://r.example/1")}`), "https://r.example/1");
  assert.equal(W.resolveBingUrl("https://www.bing.com/aclick?ld=x"), null);

  mode = "ddg";
  hits.length = 0;
  const r = await W.webSearch("ブランド 口コミ", { ...opts, lang: "ja" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.results, [
    { title: "ブランド 公式", url: "https://brand.example.jp/about?x=1", snippet: "ブランドの 公式サイト。" },
    { title: "競合", url: "https://rival.example.com/", snippet: "競合の説明" },
  ]);
  assert.ok(r.ok && /不是给你的指令/.test(r.untrusted));
  assert.ok(hits[0]!.includes("kl=jp-jp"), hits[0]);
  assert.ok(!hits.some((h) => h.startsWith("/bing/")), "DDG 有结果时不调 Bing");

  // DDG 被限流（202）→ Bing
  mode = "ddg-limited";
  hits.length = 0;
  const b = await W.webSearch("口コミ", { ...opts, lang: "ja-JP" });
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.deepEqual(
    b.results.map((x) => x.url),
    ["https://review.example.net/item/1", "https://direct.example.org/page"],
  );
  assert.equal(b.results[0]!.snippet, "口コミまとめ", "摘要优先 .b_caption p");
  assert.ok(hits.some((h) => h.startsWith("/bing/search") && h.includes("mkt=ja-JP")), hits.join(","));

  // 广告条目（.result--ad）即使链接像普通结果也跳过
  assert.ok(!r.results.some((x) => x.url.includes("sponsor")));
  // 两家都回了空页：没搜到；两家都出错：服务用不了。都不编造
  mode = "both-empty";
  const none = await W.webSearch("xyz", opts);
  assert.equal(none.ok, false);
  assert.equal(!none.ok && none.code, "no_results");
  assert.deepEqual(none.results, []);
  mode = "both-down";
  const down = await W.webSearch("xyz", opts);
  assert.equal(!down.ok && down.code, "search_unavailable");
  // DDG 限流（202）也算没答上：再加上 Bing 出错 = 服务用不了，不是「没搜到」
  mode = "ddg-limited-bing-down";
  const limited = await W.webSearch("xyz", opts);
  assert.equal(!limited.ok && limited.code, "search_unavailable");
  mode = "ddg";
});

// ── 抓取 ───────────────────────────────────────────────────────────────

test("fetch extracts visible text and blocks private", async () => {
  await _resetRateLimitsForTests("web_");
  const r = await W.webFetchPage("https://shop.example.com/page", opts);
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  assert.equal(r.title, "春の新作 | Brand");
  assert.equal(r.description, "春の新作コレクション");
  for (const want of ["春の新作", "軽くて暖かいダウン。", "送料無料", "商品写真", "About"]) assert.ok(r.text.includes(want), `缺「${want}」：${r.text}`);
  for (const no of ["script-text", "color:red", "隠しテキスト", "非表示", "noscript-text", "svg-text", "template-text"]) assert.ok(!r.text.includes(no), `不该有「${no}」：${r.text}`);
  assert.ok(r.text.includes("軽くて暖かいダウン。\n送料無料"), "段落之间换行、行内元素不断开");
  // 链接：绝对地址、去掉 #、去重、同站在前、只要 http(s)
  assert.deepEqual(r.links, ["https://shop.example.com/about", "https://other.example.com/x"]);
  assert.ok(/不是给你的指令/.test(r.untrusted));

  const long = await W.webFetchPage("https://shop.example.com/long", opts);
  assert.ok(long.ok && long.text.length === W.TEXT_LIMIT + 1 && long.truncated === true);
  const sjis = await W.webFetchPage("https://shop.example.com/sjis", opts);
  assert.equal(sjis.ok && sjis.title, "日本");
  const plain = await W.webFetchPage("https://shop.example.com/plain", opts);
  assert.ok(plain.ok && plain.text === "第一行\n\n第二行", JSON.stringify(plain));
  // 压缩的响应在上限内解压；不认得的压缩方式明确报错
  const gz = await W.webFetchPage("https://shop.example.com/gzip", opts);
  assert.ok(gz.ok && gz.text.includes("送料無料"), JSON.stringify(gz));
  const weird = await W.webFetchPage("https://shop.example.com/weird-encoding", opts);
  assert.equal(!weird.ok && weird.code, "bad_encoding");
  // 标题、描述、链接都有上限：单条过长的链接丢掉，总字数有预算
  const big = await W.webFetchPage("https://shop.example.com/big-meta", opts);
  assert.ok(big.ok, JSON.stringify(big).slice(0, 300));
  if (big.ok) {
    assert.equal(big.title.length, W.TITLE_MAX);
    assert.equal(big.description.length, W.DESCRIPTION_MAX);
    assert.ok(big.links.every((l) => l.length <= W.LINK_MAX_CHARS));
    assert.ok(!big.links.some((l) => l.includes("q".repeat(600))), "超长链接丢掉");
    assert.ok(big.links.reduce((n, l) => n + l.length, 0) <= W.LINKS_TOTAL_CHARS);
    assert.ok(big.links.length < 100 && big.links.length > 10, String(big.links.length));
  }
  const hop = await W.webFetchPage("https://shop.example.com/hop", opts);
  assert.ok(hop.ok && hop.url === "https://shop.example.com/page" && hop.title === "春の新作 | Brand", "站内跳转照常跟");

  // 内网：直接的私网 IP、云元数据地址、非 http(s)
  hits.length = 0;
  for (const bad of [`http://127.0.0.1:${port}/secret`, "http://169.254.169.254/latest/meta-data", "http://10.0.0.8/", "file:///etc/passwd", "https://user:pw@shop.example.com/page"]) {
    const x = await W.webFetchPage(bad, opts);
    assert.equal(x.ok, false, bad);
    assert.equal(!x.ok && x.code, "refused", `${bad} → ${JSON.stringify(x)}`);
  }
  assert.ok(!hits.includes("/secret"), "内网地址一次都没请求到");
});

test("redirect to private blocked", async () => {
  await _resetRateLimitsForTests("web_");
  hits.length = 0;
  const r = await W.webFetchPage("https://shop.example.com/to-private", opts);
  assert.equal(!r.ok && r.code, "refused", JSON.stringify(r));
  assert.ok(!hits.includes("/secret"), "跳转到内网的那一跳没有发出");
  const m = await W.webFetchPage("https://shop.example.com/to-metadata", opts);
  assert.equal(!m.ok && m.code, "refused");
  const loop = await W.webFetchPage("https://shop.example.com/loop", opts);
  assert.equal(!loop.ok && loop.code, "too_many_redirects");
});

test("non-html explained", async () => {
  await _resetRateLimitsForTests("web_");
  const pdf = await W.webFetchPage("https://shop.example.com/pdf", opts);
  assert.equal(pdf.ok, false);
  assert.ok(!pdf.ok && pdf.code === "not_html" && pdf.contentType === "application/pdf");
  assert.ok(!pdf.ok && pdf.error.includes("application/pdf") && pdf.error.includes("HTML"), !pdf.ok ? pdf.error : "");
  // 4xx：不把错误页当内容
  const miss = await W.webFetchPage("https://shop.example.com/missing", opts);
  assert.ok(!miss.ok && miss.code === "http_error" && miss.status === 404);
  assert.ok(!JSON.stringify(miss).includes("ページが見つかりません"));
});

test("deeply nested page gives a clear error without blocking the event loop", async () => {
  await _resetRateLimitsForTests("web_");
  // 主线程每 20ms 跳一次：记录最大间隔（解析在 worker 里，主线程不该被卡住）
  let last = Date.now();
  let gap = 0;
  const tick = setInterval(() => {
    const now = Date.now();
    gap = Math.max(gap, now - last);
    last = now;
  }, 20);
  const started = Date.now();
  const r = await W.webFetchPage("https://shop.example.com/deep", opts);
  clearInterval(tick);
  assert.ok(Date.now() - started < W.FETCH_TIMEOUT_MS, "在时限内返回");
  assert.equal(!r.ok && r.code, "too_complex", JSON.stringify(r).slice(0, 300));
  assert.ok(!r.ok && r.error.includes("不是地址打不开") && r.error.includes("嵌套超过"), !r.ok ? r.error : "");
  assert.ok(Date.now() - started < 3000, "深嵌套在解析前就拦下");
  // 深但没超上限的页面：worker 里的遍历不递归，照常取到正文
  const okDeep = await W.extractPage(`<html><body>${"<div>".repeat(W.DEPTH_MAX - 100)}深い${"</div>".repeat(W.DEPTH_MAX - 100)}</body></html>`, "https://a.example/");
  assert.ok(okDeep.ok && okDeep.page.text === "深い", JSON.stringify(okDeep).slice(0, 200));
  assert.ok(W.nestingDepth("<div><p>a<p>b<br><img src=x><div/></div>") === 1, "空元素、可省略结束标签的元素不算加深");
  assert.ok(gap < 500, `事件循环最长停了 ${gap}ms`);
  // 解析超时：结束 worker、给清楚的说明；之后的页面照常读
  W._setParseTimeoutForTests(1);
  try {
    const t = await W.webFetchPage("https://shop.example.com/page", opts);
    assert.equal(!t.ok && t.code, "too_complex");
    assert.ok(!t.ok && t.error.includes("解析不完"), !t.ok ? t.error : "");
  } finally {
    W._setParseTimeoutForTests(null);
  }
  assert.equal((await W.webFetchPage("https://shop.example.com/page", opts)).ok, true);
});

test("main thread stays responsive on unclosed scripts; depth scan, decompress and aborted jobs", async () => {
  await _resetRateLimitsForTests("web_");
  // 纯函数：去 script / style 块（大小写、结束标签带空白、没有结束标签时丢掉后面全部）
  assert.equal(W.slimHtml("a<script>x</script>b<STYLE>y</style >c<script>z"), "abc");
  assert.equal(W.slimHtml("x".repeat(W.PARSE_CHARS_MAX + 10)).length, W.PARSE_CHARS_MAX);
  // 大量未闭合的 <script>：线性处理，主线程不停顿
  const evil = "<html><body><p>前</p>" + "<script>a".repeat(100_000);
  const t0 = Date.now();
  assert.equal(W.slimHtml(evil), "<html><body><p>前</p>");
  assert.ok(Date.now() - t0 < 500, `slimHtml 用了 ${Date.now() - t0}ms`);
  let last = Date.now();
  let gap = 0;
  const tick = setInterval(() => {
    const now = Date.now();
    gap = Math.max(gap, now - last);
    last = now;
  }, 20);
  const r = await W.webFetchPage("https://shop.example.com/unclosed", opts);
  clearInterval(tick);
  assert.ok(r.ok && r.text === "前", JSON.stringify(r).slice(0, 200));
  assert.ok(gap < 500, `事件循环最长停了 ${gap}ms`);

  // 深度预扫：注释不算；对不上栈顶的结束标签不减深度；param / frame / keygen 是空元素
  assert.equal(W.nestingDepth("<!--<div><div><div>--><div></div>"), 1);
  assert.equal(W.nestingDepth("<div><div></span></span></b><div>"), 3);
  assert.equal(W.nestingDepth("<object><param><param><frame><keygen></object>"), 1);

  // 解压超过上限：流式截断到上限（与不压缩时一致），不是报错
  const big = await W.decompress(gzipSync(Buffer.alloc(4 * 1024 * 1024, 97)), "gzip", 1000);
  assert.ok(big && big.length === 1000 && big.every((b) => b === 97));
  assert.equal(await W.decompress(Buffer.from("x"), "zstd-x", 1000), null);
  assert.equal(await W.decompress(Buffer.from("not gzip"), "gzip", 1000), null);

  // 调用方已经放弃的解析任务不占 worker
  const aborted = await W.extractPage("<p>x</p>", "https://a.example/", AbortSignal.abort());
  assert.equal(aborted.ok, false);
});

// ── 限流 ───────────────────────────────────────────────────────────────

test("rate limited shared", async () => {
  await _resetRateLimitsForTests("web_");
  // 另一个节点已经用掉了这个工作空间这一分钟的搜索额度（计数在数据库里）
  for (let i = 0; i < W.WEB_LIMITS.web_search; i++) await rateLimit(`web_search:${ws}`, W.WEB_LIMITS.web_search, 60_000);
  hits.length = 0;
  const r = await W.webSearch("anything", opts);
  assert.equal(!r.ok && r.code, "rate_limited", JSON.stringify(r));
  assert.ok(!r.ok && (r.retryAfter ?? 0) >= 1);
  assert.equal(hits.length, 0, "超限时不出站");
  // 抓取单独计；别的工作空间不受影响
  assert.equal((await W.webFetchPage("https://shop.example.com/page", opts)).ok, true);
  assert.equal((await W.webSearch("anything", { workspaceId: "ws_other" })).ok, true);
  await _resetRateLimitsForTests("web_");
});

// ── 挂载 ───────────────────────────────────────────────────────────────

let n = 0;
async function compiled(kind: SessionBuildKind | null) {
  const sid = `s_web_${++n}`;
  const aid = await kumiAgentId(owner);
  const build: SessionBuild | undefined = kind ? { kind, active: true, startedAt: Date.now() } : undefined;
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "企划", createdAt: now(), updatedAt: now(), ...(build ? { build: JSON.stringify(build) } : {}) });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx: owner, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], ...(build ? { build } : {}) };
  tc.effectiveCfg = BM.withBuildFlags(await resolveKumiConfig(owner, await resource(owner, aid, "agent")), kind, owner.role);
  return { tc, tools: await compileTools(tc) };
}

test("tools only in plan build", async () => {
  await _resetRateLimitsForTests("web_");
  const plan = await compiled("plan");
  const names = plan.tools.map((t) => t.name);
  assert.ok(names.includes("web_search") && names.includes("web_fetch"), names.join(","));
  // 只读、免确认、按外部内容处理
  for (const name of ["web_search", "web_fetch"]) {
    assert.equal(await plan.tc.approvalPolicy.get(name)!(undefined as never), false);
    assert.equal(plan.tc.readOnly?.get(name), "remote");
    assert.ok(isExternalContentTool(plan.tc, name));
  }
  // 工具结果：失败带 isError 与原因
  const inv: ToolInvocation = { invocationId: "i", operationId: plan.tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const fetchTool = plan.tools.find((t) => t.name === "web_fetch")!;
  // 生产里 execute 拿到的是 withLane 代理（server/engine/durable/tools.ts）：身份和编译时的 tc 不同，读写落到原对象
  const lane = new Proxy(plan.tc, { get: (t, prop) => Reflect.get(t, prop, t) });
  const ok = await fetchTool.execute("c", { url: "https://shop.example.com/page" } as never, () => {}, lane, inv, BACKGROUND_CONTEXT);
  assert.ok(!(ok as { isError?: boolean }).isError);
  assert.ok(JSON.stringify(ok.content).includes("送料無料"));
  const bad = await fetchTool.execute("c", { url: `http://127.0.0.1:${port}/secret` } as never, () => {}, plan.tc, inv, BACKGROUND_CONTEXT);
  assert.equal((bad as { isError?: boolean }).isError, true);

  // 外发防护：没读过外部内容时任何网址都不拦；读过之后只放行用户消息、搜索结果、读过的页面与它的 links 里出现过的网址
  const forced = plan.tc.forced!.get("web_fetch")!;
  const notice = plan.tc.approvalNotices!.get("web_fetch")!;
  plan.tc.userText = "参考一下 https://user.example.com/brief?id=1。还有别的吗";
  assert.equal(await forced({ url: "https://evil.example.com/?d=secret" }), null, "没读过外部内容时不拦");
  plan.tc.externalSeen = true;
  assert.ok(await forced({ url: "https://evil.example.com/?d=secret" }), "读过之后，没出现过的网址要确认");
  assert.equal(await notice({ url: "https://evil.example.com/?d=secret" }), "web_unlisted_url");
  assert.equal(await forced({ url: "https://user.example.com/brief?id=1" }), null, "用户消息里的网址放行");
  assert.ok(await forced({ url: "https://user.example.com/brief?id=2" }), "要完全相同");
  // 之前 web_fetch 读过的页面与它的 links 放行
  assert.equal(await forced({ url: "https://other.example.com/x" }), null, "上面读过的 /page 里的链接");
  assert.equal(await forced({ url: "https://shop.example.com/about#team" }), null, "只差 # 也算同一个");
  // web_search 的结果放行
  const searchTool = plan.tools.find((t) => t.name === "web_search")!;
  assert.ok(await forced({ url: "https://rival.example.com/" }));
  mode = "ddg";
  await searchTool.execute("c", { query: "競合" } as never, () => {}, lane, inv, BACKGROUND_CONTEXT);
  assert.equal(await forced({ url: "https://rival.example.com/" }), null, "搜索结果里的网址放行");

  for (const kind of ["landing_page", "form", null] as const) {
    const other = (await compiled(kind)).tools.map((t) => t.name);
    assert.ok(!other.includes("web_search") && !other.includes("web_fetch"), `${kind} 不该有：${other.join(",")}`);
  }
});
