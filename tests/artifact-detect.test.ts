import test from "node:test";
import assert from "node:assert/strict";
import { detectArtifact, withCsp } from "../src/lib/artifact";

const fence = (lang: string, body: string) =>
  "```" + lang + "\n" + body + "\n```";

test("完整 HTML 文档被识别", () => {
  const md =
    "这是结果：\n\n" +
    fence("html", "<!doctype html><title>报表</title><body>x</body>");
  const got = detectArtifact(md);
  assert.ok(got);
  assert.match(got!.content, /<!doctype html>/);
});

test("含 <html> 或 <body> 的也算", () => {
  assert.ok(detectArtifact(fence("html", "<html><body>x</body></html>")));
  assert.ok(detectArtifact(fence("html", "<body><p>x</p></body>")));
});

test("HTML 片段不被识别——Agent 讲解时贴的代码不该变成 artifact", () => {
  assert.equal(detectArtifact(fence("html", '<div class="card">示例</div>')), null);
  assert.equal(detectArtifact(fence("html", "<p>一段文字</p>")), null);
});

test("非 html 语言标记不被识别", () => {
  assert.equal(detectArtifact(fence("js", "<!doctype html><body>x</body>")), null);
  assert.equal(detectArtifact(fence("", "<!doctype html><body>x</body>")), null);
});

test("一条消息里多个 html 块，只取第一个", () => {
  const md =
    fence("html", "<!doctype html><title>甲</title><body>1</body>") +
    "\n\n" +
    fence("html", "<!doctype html><title>乙</title><body>2</body>");
  assert.match(detectArtifact(md)!.content, /甲/);
});

test("标题取自 <title>，没有则用兜底名", () => {
  assert.equal(
    detectArtifact(
      fence("html", "<!doctype html><title>周报</title><body>x</body>"),
    )!.title,
    "周报",
  );
  assert.equal(
    detectArtifact(fence("html", "<!doctype html><body>x</body>"))!.title,
    "未命名页面",
  );
});

test("没有代码块时返回 null", () => {
  assert.equal(detectArtifact("就是一段普通回复，没有代码。"), null);
});

test("withCsp 把策略注入到最前面", () => {
  const out = withCsp("<!doctype html><body>x</body>");
  assert.match(out, /Content-Security-Policy/);
  assert.ok(
    out.indexOf("Content-Security-Policy") < out.indexOf("<body>"),
    "CSP 必须在文档内容之前，否则前面的脚本不受约束",
  );
});

test("withCsp 的策略禁止外部脚本与外发连接", () => {
  const out = withCsp("<body>x</body>");
  assert.match(out, /default-src 'none'/);
  assert.match(out, /script-src 'unsafe-inline'/);
  assert.ok(!/script-src[^;]*https?:/.test(out), "不得放行任何外部脚本源");
});

test("artifact 自带 CSP 时仍然注入我们的——多条策略取交集，只会更严", () => {
  const out = withCsp(
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src *"><body>x</body>',
  );
  assert.equal(out.match(/Content-Security-Policy/g)!.length, 2);
  assert.ok(out.indexOf("default-src 'none'") < out.indexOf("script-src *"));
});

test("withCsp：以 doctype 开头时策略紧跟 doctype（不进 quirks 模式），仍在一切内容之前", () => {
  const out = withCsp("<!doctype html><html><head></head><body><script>1</script></body></html>");
  assert.ok(out.toLowerCase().startsWith("<!doctype html>"), "doctype 仍在最前");
  assert.ok(out.indexOf("Content-Security-Policy") < out.indexOf("<html>"));
  assert.match(out, /img-src data:;/);
});
