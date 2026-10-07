/** 生产模式的静态文件服务：文件在读取前后消失、路径越界、坏的 URL 编码，都不能让进程崩溃。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localizeIndexHtml, serveStatic } from "../server/http-static.ts";

const root = mkdtempSync(join(tmpdir(), "static-"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "index.html"), "<h1>app</h1>");
writeFileSync(join(root, "assets", "a.js"), "console.log(1)");
const server = http.createServer((req, res) => serveStatic(req, res, root));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
after(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

test("静态资源：带哈希的 /assets 长缓存，其他路径回落 index.html 且不缓存", async () => {
  const a = await fetch(`${base}/assets/a.js`);
  assert.equal(a.status, 200);
  assert.match(a.headers.get("cache-control")!, /immutable/);
  const spa = await fetch(`${base}/agents/123`);
  assert.equal(spa.status, 200);
  assert.equal(await spa.text(), "<h1>app</h1>");
  assert.equal(spa.headers.get("cache-control"), "no-cache");
});

test("缺失的 /assets 文件回 404（旧页面请求新版本已删除的分块），不回 index.html", async () => {
  const r = await fetch(`${base}/assets/gone-123.js`);
  assert.equal(r.status, 404);
});

test("index.html 也不存在（构建产物缺失 / 部署中被替换）时回 503，进程不崩溃", async () => {
  rmSync(join(root, "index.html"));
  const r = await fetch(`${base}/whatever`);
  assert.equal(r.status, 503);
  writeFileSync(join(root, "index.html"), "<h1>app</h1>");
  assert.equal((await fetch(`${base}/`)).status, 200, "服务仍然可用");
});

test("路径越界与坏的 URL 编码", async () => {
  assert.equal((await fetch(`${base}/%2e%2e/%2e%2e/etc/passwd`)).status !== 500, true);
  const bad = await fetch(`${base}/%E0%A4%A`);
  assert.equal(bad.status, 400);
});

test("index.html 按 Accept-Language 写好 lang、标题与描述（日文设计评审 #1）", async () => {
  const src = '<!doctype html>\n<html lang="en">\n<head><meta\n  name="description"\n  content="x"\n/><title>Pi Studio</title></head></html>';
  const ja = localizeIndexHtml(src, "ja");
  assert.match(ja, /<html lang="ja-JP">/);
  assert.match(ja, /<title>Pi Studio · エージェントの構築と実行<\/title>/);
  assert.match(ja, /content="エージェントの構築/);
  assert.match(localizeIndexHtml(src, "zh"), /<html lang="zh-CN">[\s\S]*<title>Pi Studio · 构建和运行 Agent<\/title>/);
  writeFileSync(join(root, "index.html"), src);
  try {
    const r = await fetch(`${base}/agents`, { headers: { "Accept-Language": "ja,en-US;q=0.8" } });
    assert.match(await r.text(), /<html lang="ja-JP">/);
    assert.equal(r.headers.get("vary"), "Accept-Language");
    assert.equal(r.headers.get("cache-control"), "no-cache");
    const en = await fetch(`${base}/`, { headers: { "Accept-Language": "fr-FR" } });
    assert.match(await en.text(), /<html lang="en-US">[\s\S]*<title>Pi Studio · Build and run agents<\/title>/);
  } finally {
    writeFileSync(join(root, "index.html"), "<h1>app</h1>");
  }
});
