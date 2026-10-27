/**
 * OAuth 回调页（server/oauth-page.ts）：四种状态 × 三语、转义、CSP 头与 nonce、不引用外部资源、
 * 成功页只显示拿得到的事实行、回跳地址与图标白名单、色值与 tokens.css 一致、有效期文案与 STATE_TTL 一致。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PAGE_TOKENS,
  OAUTH_STATE_TTL_MINUTES,
  accountFromTokenResponse,
  capabilitySummary,
  integrationCapabilities,
  mcpCapabilities,
  platformErrorReason,
  renderOAuthPage,
  safeIconDataUrl,
  safeReturnHash,
  type OAuthPageInput,
} from "../server/oauth-page.ts";
import { STATE_TTL } from "../server/oauth.ts";
import type { Locale } from "../shared/i18n/index.ts";

const LANGS: Locale[] = ["zh", "en", "ja"];
const svc = { id: "res_1", name: "Twenty CRM", workspaceId: "ws_1" };
const render = (p: Partial<OAuthPageInput> & Pick<OAuthPageInput, "state">) => renderOAuthPage({ lang: "zh", kind: "mcp", ...p } as OAuthPageInput);
const nonceOf = (csp: string) => /script-src 'nonce-([^']+)'/.exec(csp)?.[1];

test("四种状态 × 三语：标题、按钮与文案按语言给出，不混入别的语言", () => {
  const expect: Record<Locale, Record<string, RegExp>> = {
    zh: { ok: /已连接 Twenty CRM/, denied: /没有连上 Twenty CRM/, expired: /这个授权链接已经失效/, error: /连接 Twenty CRM 时出错了/ },
    en: { ok: /Connected to Twenty CRM/, denied: /Couldn&#39;t connect Twenty CRM/, expired: /This authorization link has expired/, error: /Something went wrong connecting Twenty CRM/ },
    ja: { ok: /Twenty CRM に接続しました/, denied: /Twenty CRM に接続できませんでした/, expired: /この認証リンクは無効になりました/, error: /Twenty CRM への接続中にエラーが発生しました/ },
  };
  for (const lang of LANGS)
    for (const state of ["ok", "denied", "expired", "error"] as const) {
      const { html } = renderOAuthPage({ lang, state, kind: "integration", service: svc, facts: { audience: "user" }, reason: state === "error" ? "boom" : undefined });
      assert.match(html, expect[lang][state], `${lang}/${state}`);
      assert.match(html, new RegExp(`<html lang="${lang === "zh" ? "zh-CN" : lang}"`));
      // 非中文页面不应残留中文源文案（服务名、平台原因除外，这里都是拉丁字母）
      if (lang === "en") assert.doesNotMatch(html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, ""), /[一-鿿]/, `${state} 英文页里有中文`);
    }
});

test("成功页：三行事实只显示拿得到的；拿不到账号时没有「账号」行；倒计时与页脚按 MCP / 集成", () => {
  const full = render({ state: "ok", kind: "integration", service: svc, facts: { account: "nathan@ptmind.com", capabilities: "读取公司", audience: "user" } }).html;
  assert.match(full, /<dt>账号<\/dt><dd class="acct">nathan@ptmind.com<\/dd>/);
  assert.match(full, /<dt>可以做<\/dt><dd>读取公司<\/dd>/);
  assert.match(full, /<dt>谁能用<\/dt><dd>只有你自己的对话会用这个连接<\/dd>/);
  assert.match(full, /3 秒后自动关闭这个窗口/);
  assert.match(full, /连接与能力 → 系统集成/);

  const noAccount = render({ state: "ok", service: svc, facts: { audience: "workspace" } }).html;
  assert.doesNotMatch(noAccount, /账号/);
  assert.doesNotMatch(noAccount, /可以做/);
  assert.match(noAccount, /工作空间里所有成员共用这个连接/);
  assert.match(noAccount, /连接与能力 → MCP/);

  const none = render({ state: "ok", service: svc }).html;
  assert.doesNotMatch(none, /class="facts"/, "一行都没有时不出灰底块");
});

test("失败页：denied / error 有「重新连接」表单（同源 POST、带连接与工作空间）；不知道连接时只有「回到 Kumi」；expired 没有表单", () => {
  const denied = render({ state: "denied", service: svc, returnTo: "#/c/s_1" }).html;
  assert.match(denied, /<form method="post" action="\/api\/oauth\/restart"/);
  assert.match(denied, /name="id" value="res_1"/);
  assert.match(denied, /name="ws" value="ws_1"/);
  assert.match(denied, /name="returnTo" value="#\/c\/s_1"/);
  assert.match(denied, /href="\/#\/c\/s_1"/, "回到发起授权的会话");
  assert.match(denied, /重新连接/);
  const unknown = render({ state: "error", reason: "x" }).html;
  assert.doesNotMatch(unknown, /<form/);
  assert.match(unknown, /href="\/#\/connections\/mcp"/, "没有回跳地址时回 MCP 连接页");
  const expired = render({ state: "expired", kind: "integration", expiredBy: "cookie" }).html;
  assert.doesNotMatch(expired, /<form/);
  assert.match(expired, /回到 Kumi 重新连接/);
  assert.match(expired, /href="\/#\/connections\/integrations"/);
  assert.match(expired, new RegExp(`超过 ${OAUTH_STATE_TTL_MINUTES} 分钟没用，或者是在另一个浏览器里打开的`));
  assert.match(render({ state: "expired", expiredBy: "state" }).html, /或者已经用过一次了/);
  // 失败页没有页脚的「断开」提示（没有连接可断）
  assert.doesNotMatch(denied, /<footer>/);
});

test("转义：服务名、账号、原因、图标与回跳地址里的标记一律转义或丢弃", () => {
  const evil = "<img src=x onerror=alert(1)>\"'&";
  const { html } = renderOAuthPage({
    lang: "zh",
    state: "ok",
    kind: "integration",
    service: { id: '"><script>x</script>', name: evil, workspaceId: "w\"s", icon: "javascript:alert(1)" },
    facts: { account: evil, capabilities: evil, audience: "user" },
    returnTo: "javascript:alert(1)",
  });
  assert.ok(!html.includes("<img src=x"), "服务名没转义");
  assert.ok(!html.includes("<script>x</script>"));
  assert.ok(html.includes("&#60;img src=x onerror=alert(1)&#62;&#34;&#39;&#38;"));
  assert.ok(!html.includes("javascript:"), "图标 / 回跳地址不是白名单的一律丢弃");
  const err = render({ state: "error", service: svc, reason: "<b>bad</b>" }).html;
  assert.ok(err.includes("&#60;b&#62;bad&#60;/b&#62;") && !err.includes("<b>bad</b>"));
});

test("CSP：nonce 每次不同，样式与脚本都带 nonce；default-src 'none'；不引用外部资源", () => {
  const a = render({ state: "ok", service: svc });
  const b = render({ state: "ok", service: svc });
  const csp = a.headers["Content-Security-Policy"];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /img-src 'self' data:/);
  assert.match(csp, /style-src 'nonce-[^']+'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(a.headers["Cache-Control"], "no-store");
  // no-referrer 会让同源表单 POST 的 Origin 变成 null（CSRF 检查拒绝「重新连接」）；same-origin 只对外站隐去地址
  assert.equal(a.headers["Referrer-Policy"], "same-origin");
  assert.equal(a.headers["Content-Type"], "text/html; charset=utf-8");
  const nonce = nonceOf(csp)!;
  assert.ok(nonce && nonce !== nonceOf(b.headers["Content-Security-Policy"]), "nonce 每次随机");
  assert.ok(a.html.includes(`<style nonce="${nonce}">`) && a.html.includes(`<script nonce="${nonce}">`));
  assert.equal((a.html.match(/<script/g) ?? []).length, 1);
  assert.equal((a.html.match(/<style/g) ?? []).length, 1);
  // 没有内联 style= / 事件属性（CSP 下不生效，也是注入面）
  assert.doesNotMatch(a.html, /\sstyle="/);
  assert.doesNotMatch(a.html, /\son[a-z]+=/);
  // 所有 src / href 都是同源路径、站内 hash 或 data:
  for (const state of ["ok", "denied", "expired", "error"] as const) {
    const { html } = render({ state, service: svc, reason: "r" });
    for (const m of html.matchAll(/\s(?:src|href|action)="([^"]*)"/g)) assert.match(m[1], /^(\/[^/]|data:image\/)/, `${state}: ${m[1]}`);
    assert.doesNotMatch(html, /https?:\/\//);
  }
});

test("服务方块：有图标用图标，没有用首字（按字素），不知道连接时用通用图形", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  assert.match(render({ state: "ok", service: { ...svc, icon: png } }).html, new RegExp(`<div class="tile svc img"><img src="${png.replace(/[+/=]/g, "\\$&")}" alt=""></div>`));
  assert.match(render({ state: "ok", service: { ...svc, name: "twenty" } }).html, /<div class="tile svc">T<\/div>/);
  assert.match(render({ state: "ok", service: { ...svc, name: "飞书" } }).html, /<div class="tile svc">飞<\/div>/);
  assert.match(render({ state: "expired" }).html, /tile svc none/);
});

test("成功脚本：经同源频道通知（done / failed），ack 后才倒计时关窗口", () => {
  const ok = render({ state: "ok", service: svc }).html;
  assert.match(ok, /new BroadcastChannel\("kumi-integration-oauth"\)/);
  assert.match(ok, /type:ok\?"done":"failed"/);
  assert.match(ok, /data-state="ok" data-kind="mcp" data-id="res_1"/);
  // 倒计时条用 transform: scaleX；减少动态时不动
  assert.match(ok, /@keyframes shrink\{to\{transform:scaleX\(0\)\}\}/);
  assert.match(ok, /prefers-reduced-motion:reduce/);
});

test("safeReturnHash / safeIconDataUrl 白名单", () => {
  assert.equal(safeReturnHash("#/c/abc"), "#/c/abc");
  assert.equal(safeReturnHash("#/connections/integrations?id=x&back=%23%2Fc%2F1"), "#/connections/integrations?id=x&back=%23%2Fc%2F1");
  for (const bad of ["//evil.com", "https://x", "#/a\"b", "#/<x>", "javascript:1", "/c/1", "#/" + "a".repeat(600), 1, null])
    assert.equal(safeReturnHash(bad), undefined, String(bad));
  assert.ok(safeIconDataUrl("data:image/svg+xml;base64,PHN2Zz4="));
  for (const bad of ["data:text/html;base64,PGI+", "https://x/i.png", "data:image/png;base64,<x>", "x".repeat(70_000)]) assert.equal(safeIconDataUrl(bad), undefined);
});

test("账号：id_token 的 email / preferred_username，或平台直接给的 email；都没有 undefined", () => {
  const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
  assert.equal(accountFromTokenResponse({ access_token: "a", id_token: jwt({ email: "a@b.com", name: "A" }) }), "a@b.com");
  assert.equal(accountFromTokenResponse({ id_token: jwt({ preferred_username: "nathan" }) }), "nathan");
  assert.equal(accountFromTokenResponse({ owner: { user: { person: { email: "n@notion.so" } } } }), "n@notion.so");
  assert.equal(accountFromTokenResponse({ access_token: "a" }), undefined);
  assert.equal(accountFromTokenResponse({ id_token: "garbage" }), undefined);
  assert.equal(accountFromTokenResponse(null), undefined);
});

test("可以做：集成按动作读写概括，写动作都要确认时说「修改前会先问你」；MCP 只看勾选的工具、没标题时只给数量", () => {
  const actions = [
    { title: "公司", effect: "read" },
    { title: "联系人", effect: "read" },
    { title: "商机", effect: "read" },
    { title: "笔记", effect: "read" },
    { title: "更新商机", effect: "write" },
  ];
  assert.equal(integrationCapabilities("zh", { actions }), "读取：公司、联系人、商机 等共 4 项；修改：更新商机；修改前会先问你");
  assert.equal(integrationCapabilities("zh", { actions: [{ title: "写", effect: "write", approval: false }] }), "修改：写");
  assert.equal(integrationCapabilities("en", { actions: actions.slice(0, 2) }), "Read: 公司, 联系人");
  assert.equal(integrationCapabilities("zh", { actions: [] }), undefined);
  const tools = [
    { name: "list", title: "List companies", annotations: { readOnlyHint: true } },
    { name: "upd", title: "Update deal" },
    { name: "off", title: "Not enabled" },
  ];
  assert.equal(mcpCapabilities("zh", { tools, enabledTools: ["list", "upd"], approval: true }), "读取：List companies；修改：Update deal；每次使用前会先问你");
  assert.equal(mcpCapabilities("zh", { tools: [{ name: "a", annotations: { readOnlyHint: true } }, { name: "b" }], enabledTools: ["a", "b"], approval: false }), "1 个只读工具；1 个会修改数据的工具");
  assert.equal(mcpCapabilities("zh", { tools, enabledTools: [] }), undefined, "一个都没勾选：不显示这一行");
  assert.equal(capabilitySummary("ja", { reads: ["A"], writes: [], ask: null }), "読み取り：A");
});

test("平台错误：常见错误码配人话解释，其余带脱敏截断的说明，错误码只留安全字符", () => {
  const id = (s: string) => s;
  assert.equal(platformErrorReason("zh", "Twenty", "invalid_scope", null, id), "Twenty 返回：invalid_scope（请求的权限范围平台不认）");
  assert.equal(platformErrorReason("zh", "Twenty", "weird<x>", "Bearer abcdefghijkl", (s) => s.replace(/Bearer \S+/, "[redacted]")), "Twenty 返回：weirdx（[redacted]）");
  assert.equal(platformErrorReason("en", "", "custom", null, id), "Authorization server returned: custom");
});

test("色值与 tokens.css 一致；有效期文案与 STATE_TTL 一致", () => {
  const css = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  for (const [k, v] of Object.entries(PAGE_TOKENS)) {
    const m = new RegExp(`\\n\\s*${k}:\\s*([^;]+);`).exec(css);
    assert.ok(m, `tokens.css 里没有 ${k}`);
    let val = m![1].trim();
    // 引用别的变量（--accent-ink: var(--brand-600)）就再解一层
    const ref = /^var\((--[\w-]+)\)$/.exec(val);
    if (ref) val = new RegExp(`\\n\\s*${ref[1]}:\\s*([^;]+);`).exec(css)![1].trim();
    assert.equal(v, val, k);
  }
  assert.equal(OAUTH_STATE_TTL_MINUTES * 60 * 1000, STATE_TTL);
});

// ---------- 暗色主题（docs/superpowers/specs/2026-10-26-dk-design.md §五）：回调页与授权出错页跟着 Kumi 的外观 ----------
test("暗色色值与 tokens-dark.css 一致；两套键相同", async () => {
  const { PAGE_TOKENS_DARK } = await import("../server/page-tokens.ts");
  const light = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  const dark = readFileSync(new URL("../src/styles/tokens-dark.css", import.meta.url), "utf8");
  const val = (k: string): string => {
    const pick = (css: string) => new RegExp(`\\n\\s*${k}:\\s*([^;]+);`).exec(css)?.[1].trim();
    let v = pick(dark) ?? pick(light)!;
    const ref = /^var\((--[\w-]+)\)$/.exec(v);
    if (ref) v = val(ref[1]);
    return v;
  };
  assert.deepEqual(Object.keys(PAGE_TOKENS_DARK).sort(), Object.keys(PAGE_TOKENS).sort());
  for (const [k, v] of Object.entries(PAGE_TOKENS_DARK)) assert.equal(v, val(k), k);
});

test("回调页：cookie 选了深色 → <html data-theme=dark>；没选（跟随系统）→ 按 prefers-color-scheme；标志两种外观各一份", async () => {
  const { pageThemeFromCookie } = await import("../server/page-tokens.ts");
  assert.equal(pageThemeFromCookie("a=1; kumi-theme=dark; b=2"), "dark");
  assert.equal(pageThemeFromCookie("kumi-theme=light"), "light");
  assert.equal(pageThemeFromCookie("kumi-theme=system"), undefined);
  assert.equal(pageThemeFromCookie("kumi-theme=purple"), undefined);
  assert.equal(pageThemeFromCookie(undefined), undefined);

  const dark = render({ state: "ok", service: svc, theme: "dark" }).html;
  assert.match(dark, /<html lang="zh-CN" data-theme="dark">/);
  const auto = render({ state: "ok", service: svc }).html;
  assert.match(auto, /<html lang="zh-CN">/);
  assert.match(auto, /@media \(prefers-color-scheme: ?dark\)\{:root:not\(\[data-theme=light\]\)\{/);
  assert.match(auto, /:root\[data-theme=dark\]\{[^}]*--canvas:#1d1c1a/);
  assert.match(auto, /src="\/brand\/logo\.svg"[^>]*class="on-light"/);
  assert.match(auto, /src="\/brand\/logo-white\.svg"[^>]*class="on-dark"/);
  // 卡片阴影也走变量，不写死暖棕
  assert.doesNotMatch(auto, /rgb\(43 41 38/);
});
