/**
 * 安全的 XML → JSON（server/integrations/xml.ts）与集成动作 responseFormat: "xml"（engine.ts）：
 * RSS / Atom 条目、实体只认预定义的、DTD / ENTITY 拒绝、上限、格式不对时按文字交回。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("signals-xml");
const { parseXml, feedItems, XmlError, decodeEntities } = await import("../server/integrations/xml.ts");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { integrationSchema } = await import("../server/integrations/schema.ts");

const RSS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>"スニーカー" - Google ニュース</title>
<item><title>新作スニーカー発売 - ファッションプレス</title><link>https://news.example.com/a?x=1&amp;y=2</link><guid isPermaLink="false">g1</guid><pubDate>Wed, 14 Oct 2026 02:55:00 GMT</pubDate><description>&lt;a href="https://news.example.com/a"&gt;新作スニーカー発売&lt;/a&gt;&amp;nbsp;&lt;font&gt;ファッションプレス&lt;/font&gt;</description><source url="https://www.fashion-press.net">ファッションプレス</source></item>
<item><title><![CDATA[雨の週末 <セール>]]></title><link>https://news.example.com/b</link><guid>g2</guid><pubDate>Thu, 15 Oct 2026 10:00:00 GMT</pubDate><description>x</description><source url="https://b.example">B</source></item>
</channel></rss>`;

test("RSS：条目、属性、CDATA、实体、同名元素变数组", () => {
  const j = parseXml(RSS) as any;
  assert.equal(j.rss["@version"], "2.0");
  assert.equal(j.rss.channel.item.length, 2);
  const items = feedItems(j);
  assert.equal(items[0].title, "新作スニーカー発売 - ファッションプレス");
  assert.equal(items[0].link, "https://news.example.com/a?x=1&y=2");
  assert.equal(items[0].source, "ファッションプレス");
  assert.equal(items[0].sourceUrl, "https://www.fashion-press.net");
  assert.equal(items[0].published, "Wed, 14 Oct 2026 02:55:00 GMT");
  assert.match(items[0].summary, /新作スニーカー発売/);
  assert.doesNotMatch(items[0].summary, /<a|&lt;|&nbsp;/);
  assert.equal(items[1].title, "雨の週末 <セール>");
  assert.equal(items[1].guid, "g2");
});

test("Atom：entry 的链接与时间；不取作者（个人名字）", () => {
  const j = parseXml(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>T</title><link rel="alternate" href="https://a.example/1"/><updated>2026-10-12T00:00:00Z</updated><author><name>山田太郎</name></author><id>e1</id><summary>S</summary></entry></feed>`);
  const [it] = feedItems(j);
  assert.equal(it.link, "https://a.example/1");
  assert.equal(it.published, "2026-10-12T00:00:00Z");
  assert.equal(it.source, "");
  assert.equal(it.summary, "S");
});

test("拒绝 DTD / ENTITY（防 XXE、实体膨胀），未知实体不展开", () => {
  assert.throws(() => parseXml(`<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "aaaa">]><r>&a;</r>`), XmlError);
  assert.throws(() => parseXml(`<!DOCTYPE r SYSTEM "file:///etc/passwd"><r/>`), XmlError);
  assert.equal(decodeEntities("&a; &lt; &#x41; &#66; &#0;"), "&a; < A B ");
  assert.deepEqual(parseXml("<r>&xxe;</r>"), { r: "&xxe;" });
});

test("格式不对、嵌套太深、元素太多都报错（不交回半个结构）", () => {
  assert.throws(() => parseXml("<a><b></a>"), XmlError);
  assert.throws(() => parseXml("<a>"), XmlError);
  assert.throws(() => parseXml("<a/><b/>"), XmlError);
  assert.throws(() => parseXml("<a x=1/>"), XmlError);
  assert.throws(() => parseXml("<a>".repeat(100) + "</a>".repeat(100)), XmlError);
  assert.throws(() => parseXml("<r>" + "<i/>".repeat(60) + "</r>", { maxNodes: 50 }), XmlError);
  assert.throws(() => parseXml("<r>" + "x".repeat(2000) + "</r>", { maxBytes: 1000 }), XmlError);
});

// ---- 引擎：动作声明 responseFormat: "xml" ----
let accept = "";
const platform: Server = createServer((req, res) => {
  accept = String(req.headers.accept ?? "");
  if (req.url!.startsWith("/rss/bad")) {
    res.writeHead(200, { "content-type": "application/xml" });
    return res.end("<rss><channel>");
  }
  res.writeHead(200, { "content-type": "application/rss+xml" });
  res.end(RSS);
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const BASE = "http://127.0.0.1:" + (platform.address() as any).port;
after(async () => {
  platform.closeAllConnections();
  platform.close();
  await teardownTestDb();
});
await seedWorkspace({ workspaceId: "ws_sx", userId: "u_sx", name: "SX" });
const ctx = { workspaceId: "ws_sx", userId: "u_sx", role: "owner" as const };
const integ = (format?: "xml" | "json") =>
  ({
    id: "integ_sx",
    name: "新闻",
    data: {
      slug: "news",
      description: "",
      baseUrl: BASE + "/rss",
      auth: { type: "none" },
      credentialScope: "workspace",
      status: "ready",
      actions: [
        { name: "search", title: "搜", description: "", method: "GET", path: "/search", input: { type: "object", properties: { q: { type: "string" } } }, effect: "read", ...(format ? { responseFormat: format } : {}) },
        { name: "bad", title: "坏", description: "", method: "GET", path: "/bad", input: { type: "object", properties: {} }, effect: "read", responseFormat: "xml" },
      ],
    },
  }) as any;

test("responseFormat: xml → 转成 JSON，Accept 要 XML；不声明时照旧按文字交回", async () => {
  const r = await callIntegration(ctx, integ("xml"), "search", { q: "スニーカー" });
  assert.equal(r.ok, true);
  assert.equal((r.data as any).rss.channel.item.length, 2);
  assert.match(accept, /rss\+xml/);
  const plain = await callIntegration(ctx, integ(), "search", { q: "x" });
  assert.equal(typeof plain.data, "string");
  assert.equal(accept, "application/json");
  const bad = await callIntegration(ctx, integ("xml"), "bad", {});
  assert.equal(bad.ok, true);
  assert.equal(bad.data, "<rss><channel>");
});

test("集成定义：responseFormat 只认 json / xml", () => {
  const base = { slug: "news", baseUrl: "https://news.example.com/rss", auth: { type: "none" }, actions: [] as any[] };
  const ok = integrationSchema.safeParse({ ...base, actions: [{ name: "s", title: "S", method: "GET", path: "/s", effect: "read", responseFormat: "xml" }] });
  assert.equal(ok.success, true);
  assert.equal((ok as any).data.actions[0].responseFormat, "xml");
  const bad = integrationSchema.safeParse({ ...base, actions: [{ name: "s", title: "S", method: "GET", path: "/s", effect: "read", responseFormat: "html" }] });
  assert.equal(bad.success, false);
});
