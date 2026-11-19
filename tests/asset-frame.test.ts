import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssetFrame, assetWindowHtml } from "../src/components/AssetFrame.tsx";

const doc = `<!doctype html><html><head><title>t</title></head><body><script>parent.x=1</script>"quoted" & tea</body></html>`;

test("AssetFrame：只给 allow-scripts；srcdoc 是自带 frame-src 'none' 的外壳，资产（含最前面的 CSP）在内层 iframe", () => {
  const html = renderToStaticMarkup(h(AssetFrame, { title: "报告", content: doc }));
  assert.match(html, /sandbox="allow-scripts"/);
  assert.doesNotMatch(html, /allow-same-origin/);
  // 外壳（转义一层）：frame-src 'none' 与内层沙箱 iframe
  assert.match(html, /srcdoc="&lt;!doctype html&gt;.*Content-Security-Policy&quot; content=&quot;frame-src &#x27;none&#x27;&quot;/is);
  // 资产以 doctype 开头时 CSP 紧跟在 doctype 后面（withCsp 不把 doctype 挤到后面变成 quirks 模式），仍在一切内容之前
  assert.match(html, /&lt;iframe sandbox=&quot;allow-scripts&quot; srcdoc=&quot;(&amp;lt;!doctype html&amp;gt;\n)?&amp;lt;meta http-equiv=&amp;quot;Content-Security-Policy/i);
  // 外壳本身没有脚本：资产的 <script> 只以两层转义出现
  assert.doesNotMatch(html, /&lt;script/);
});

test("新窗口打开：外层页面不执行资产脚本，资产放在同样沙箱的 iframe 里", () => {
  const w = assetWindowHtml('报告 "A"', doc);
  assert.match(w, /<iframe sandbox="allow-scripts" srcdoc="/);
  assert.doesNotMatch(w, /allow-same-origin/);
  // 资产里的 <script> 只以转义形式出现在 srcdoc 属性里，外层页面自身没有可执行的 <script>
  assert.doesNotMatch(w, /<script/i);
  assert.match(w, /&lt;script&gt;parent\.x=1&lt;\/script&gt;/);
  assert.match(w, /<title>报告 &quot;A&quot;<\/title>/);
  // 内容里的裸 & 必须转义成 &amp;（一次，不是 &amp;amp;）——srcdoc 属性值本身就是 HTML，
  // 裸 & 会被浏览器当成实体解析的开头，转义错了要么破坏内容，要么被解析成别的实体
  assert.match(w, /&quot;quoted&quot; &amp; tea/);
  assert.doesNotMatch(w, /&amp;amp;/);
  // 外层页面自己也要有 frame-src 'none'：挡住资产 iframe 把自己导航去外部地址
  assert.match(w, /<meta http-equiv="Content-Security-Policy" content="frame-src 'none'">/);
});
