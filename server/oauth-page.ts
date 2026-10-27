/**
 * OAuth 回调落地页（MCP 与系统集成共用；浏览器直接打开的一整页 HTML，docs/ui-patterns.md「OAuth 授权回调页」）。
 *
 * 四种状态：ok（已连接）、denied（在平台上拒绝 / 取消）、expired（state 过期、用过或换了浏览器）、error（换 token 等出错）。
 * - 自包含：样式与脚本内联（CSP nonce），只引用同源的品牌图（/brand/*.svg）与服务图标的 data: URL，不加载任何外部资源；
 *   色值与 src/styles/tokens.css / tokens-dark.css 同一套（server/page-tokens.ts，tests/oauth-page.test.ts 逐个核对）；
 *   跟着 Kumi 的外观：cookie「kumi-theme」选了浅 / 深就照它，跟随系统时按 prefers-color-scheme（标志换浅色版）。
 * - 所有插值（服务名、账号、平台返回的错误说明、回跳地址）一律转义；页面要的数据放在 data-* 属性里，不拼进脚本。
 * - 成功页经同源的 BroadcastChannel 通知发起授权的 Kumi 页面（频道名同 src/features/connections/integrations/api.ts 的 OAUTH_CHANNEL）；
 *   那个页面回 ack 说明窗口是 Kumi 打开的：显示 3 秒倒计时后自己关掉，「回到 Kumi」也直接关窗口。没人回 ack（直接打开的链接）就不显示倒计时，
 *   「回到 Kumi」跳回发起授权的会话或连接页。失败页同样发一条 failed，有人回 ack 时「回到 Kumi」关窗口。
 * - 「重新连接」是同源表单 POST /api/oauth/restart：服务端用同一个发起入口重新拿授权地址，303 跳过去（在这个窗口里接着授权）。
 */
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { pageThemeAttr, pageThemeCss, pageThemeFromCookie } from "./page-tokens.ts";

export type OAuthPageState = "ok" | "denied" | "expired" | "error";
export type OAuthKind = "mcp" | "integration";

export type OAuthPageInput = {
  lang: Locale;
  state: OAuthPageState;
  kind: OAuthKind;
  /** 授权的是哪个连接；不知道（state 已失效）时省略：方块显示通用图形，不出「重新连接」 */
  service?: { id: string; name: string; workspaceId: string; icon?: string };
  /** 成功页的三行：拿不到的就不传，那一行不显示 */
  facts?: { account?: string; capabilities?: string; audience?: "user" | "workspace" };
  /** expired：cookie = 没有发起时的 Cookie（换了浏览器或超时），state = state 不存在（过期或已用过） */
  expiredBy?: "cookie" | "state";
  /** error / denied：给用户看的原因（已脱敏）；整句，由调用方组织好 */
  reason?: string;
  /** error：授权本身成功了（凭据已存），但这个账号还用不了（托管授权试调用没过，例如 Google 账号没有关联 Google Ads）：标题与说明照实写，不说「没有保存任何凭据」 */
  unusable?: boolean;
  /** 「回到 Kumi」去哪里：站内 hash 地址（safeReturnHash 校验过），没有就回对应的连接页 */
  returnTo?: string;
  /** 外观：Kumi 里明确选了浅 / 深色时（cookie「kumi-theme」）；不传 = 跟随系统。sendOAuthPage 从请求的 cookie 里取 */
  theme?: "light" | "dark";
};

/** state 的有效期（分钟）：与 server/oauth.ts 的 STATE_TTL 一致，文案里照实写 */
export const OAUTH_STATE_TTL_MINUTES = 10;
/** 浏览器之间互通的频道名：与前端 OAUTH_CHANNEL 一致 */
export const OAUTH_CHANNEL = "kumi-integration-oauth";
/** 成功页自动关闭前的倒计时（秒） */
export const OAUTH_CLOSE_SECONDS = 3;

/** 色值在 server/page-tokens.ts（浅色 + 暗色，测试核对与 tokens 一致）；这里转出 PAGE_TOKENS 给老的引用方 */
export { PAGE_TOKENS } from "./page-tokens.ts";

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 回跳地址只认站内 hash 路由（#/…），字符白名单、长度上限；其余一律丢掉（防开放跳转与注入） */
export function safeReturnHash(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 512) return undefined;
  return /^#\/[A-Za-z0-9\-._~%/?=&+:,]*$/.test(v) ? v : undefined;
}

/** 服务图标只认图片的 data: URL（img-src 只放行 'self' 与 data:；<img> 里的 SVG 不会执行脚本） */
export function safeIconDataUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 60_000) return undefined;
  return /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(v) ? v : undefined;
}

const clean = (v: unknown, max = 120): string | undefined => {
  if (typeof v !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return s ? (s.length > max ? `${s.slice(0, max - 1)}…` : s) : undefined;
};

/** id_token 的 payload 里给人看的账号（只用来显示，不做校验，不据此授权） */
function accountFromIdToken(idToken: unknown): string | undefined {
  if (typeof idToken !== "string") return undefined;
  const part = idToken.split(".")[1];
  if (!part) return undefined;
  try {
    const c = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return clean(c?.email) ?? clean(c?.preferred_username) ?? clean(c?.name);
  } catch {
    return undefined;
  }
}

/**
 * 令牌端点的响应里拿得到的账号标识：OpenID 的 id_token（email / preferred_username / name），
 * 或平台直接给的 email（例如 Notion 的 owner.user.person.email）。拿不到就 undefined，页面不显示「账号」那一行。
 */
export function accountFromTokenResponse(j: unknown): string | undefined {
  if (!j || typeof j !== "object") return undefined;
  const o = j as Record<string, any>;
  return accountFromIdToken(o.id_token) ?? clean(o.email) ?? clean(o.user?.email) ?? clean(o.owner?.user?.person?.email) ?? clean(o.account?.email);
}

const LIST_MAX = 3;
function listOf(lang: Locale, items: string[]): string {
  const shown = items.slice(0, LIST_MAX).join(lang === "en" ? ", " : "、");
  return items.length > LIST_MAX ? translate(lang, "{list} 等共 {n} 项", { list: shown, n: items.length }) : shown;
}

/**
 * 「可以做」那一行：按读 / 写概括。labels 为 null 时（工具没有可读的标题）只给数量。
 * ask：writes = 修改前会先问你；all = 每次使用前都会先问你；null = 不说。读写都没有时返回 undefined（这一行不显示）。
 */
export function capabilitySummary(
  lang: Locale,
  o: { reads: string[]; writes: string[]; ask: "writes" | "all" | null; counts?: boolean },
): string | undefined {
  const reads = o.reads.map((x) => clean(x, 60)).filter((x): x is string => !!x);
  const writes = o.writes.map((x) => clean(x, 60)).filter((x): x is string => !!x);
  if (!reads.length && !writes.length) return undefined;
  const parts: string[] = [];
  if (o.counts) {
    if (reads.length) parts.push(translate(lang, "{n} 个只读工具", { n: reads.length }));
    if (writes.length) parts.push(translate(lang, "{n} 个会修改数据的工具", { n: writes.length }));
  } else {
    if (reads.length) parts.push(translate(lang, "读取：{list}", { list: listOf(lang, reads) }));
    if (writes.length) parts.push(translate(lang, "修改：{list}", { list: listOf(lang, writes) }));
  }
  if (o.ask === "all") parts.push(translate(lang, "每次使用前会先问你"));
  else if (o.ask === "writes" && writes.length) parts.push(translate(lang, "修改前会先问你"));
  return parts.join(lang === "en" ? "; " : "；");
}

type McpToolInfo = { name?: unknown; title?: unknown; annotations?: { readOnlyHint?: unknown } };
/** MCP 连接的「可以做」：只看勾选了的工具（没勾选的 Kumi 用不到）；approval 开着时每次调用都先问 */
export function mcpCapabilities(lang: Locale, data: { tools?: unknown; enabledTools?: unknown; approval?: unknown }): string | undefined {
  const tools = (Array.isArray(data.tools) ? data.tools : []) as McpToolInfo[];
  const enabled = new Set(Array.isArray(data.enabledTools) ? data.enabledTools.map(String) : []);
  const used = tools.filter((t) => typeof t?.name === "string" && enabled.has(t.name));
  if (!used.length) return undefined;
  const label = (t: McpToolInfo) => (typeof t.title === "string" && t.title.trim() ? t.title : "");
  const counts = used.some((t) => !label(t));
  const pick = (ro: boolean) => used.filter((t) => (t.annotations?.readOnlyHint === true) === ro).map((t) => label(t) || String(t.name));
  return capabilitySummary(lang, { reads: pick(true), writes: pick(false), ask: data.approval === false ? null : "all", counts });
}

type IntegrationActionInfo = { title?: unknown; effect?: unknown; approval?: unknown };
/** 系统集成的「可以做」：动作按 effect 分读写；写动作默认要确认（approval 缺省 = 写操作要确认），全部要确认时才说「修改前会先问你」 */
export function integrationCapabilities(lang: Locale, data: { actions?: unknown }): string | undefined {
  const actions = (Array.isArray(data.actions) ? data.actions : []) as IntegrationActionInfo[];
  const title = (a: IntegrationActionInfo) => (typeof a.title === "string" ? a.title : "");
  const writes = actions.filter((a) => a.effect === "write");
  const askAll = writes.length > 0 && writes.every((a) => a.approval !== false);
  return capabilitySummary(lang, {
    reads: actions.filter((a) => a.effect === "read").map(title),
    writes: writes.map(title),
    ask: askAll ? "writes" : null,
  });
}

const ICON = {
  ok: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  x: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  warn: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 3v3.4M6 8.6v.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  link: '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>',
};

const HTML_LANG: Record<Locale, string> = { zh: "zh-CN", en: "en", ja: "ja" };

/** 服务名的首字（按字素取，emoji / 中日文也只取一个），拉丁字母大写 */
function initialOf(name: string): string {
  const first = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name.trim()))[0]?.segment ?? "";
  return first.toLocaleUpperCase();
}

const defaultReturn = (kind: OAuthKind, id?: string) => (kind === "mcp" ? "#/connections/mcp" : `#/connections/integrations${id ? `?id=${encodeURIComponent(id)}` : ""}`);

const CSS = `
${pageThemeCss(":root .on-light{display:none}:root .on-dark{display:block}")}
:root{--sans:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif}
:root:lang(en){--sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,system-ui,"PingFang SC","Hiragino Sans",sans-serif}
:root:lang(ja){--sans:"Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","BIZ UDPGothic","Yu Gothic UI","Yu Gothic",Meiryo,system-ui,sans-serif}
*{box-sizing:border-box}
html,body{margin:0}
body{background:var(--canvas);color:var(--ink);font:14px/1.6 var(--sans);-webkit-font-smoothing:antialiased;display:flex;flex-direction:column;min-height:100vh;min-height:100dvh}
.top{display:flex;align-items:center;padding:20px 24px}
.top img{display:block;height:22px;width:auto}
main{flex:1;display:flex;align-items:center;justify-content:center;padding:16px 24px 24px}
.card{width:100%;max-width:420px;background:var(--surface);border:1px solid var(--border-soft);border-radius:16px;padding:32px 28px 24px;box-shadow:var(--composer-shadow);text-align:center;animation:in .32s cubic-bezier(.2,.8,.2,1) both}
@keyframes in{from{opacity:0;transform:translateY(6px) scale(.985)}}
.pair{display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:20px}
.tile{width:48px;height:48px;border-radius:12px;border:1px solid var(--border-soft);background:var(--surface);display:grid;place-items:center;font-weight:700;color:var(--ink);overflow:hidden;flex:none}
.tile img{width:28px;height:28px;object-fit:contain}
.top .on-dark,.tile .on-dark{display:none}
.tile.svc{background:var(--ink);border-color:var(--ink);color:var(--ink-inverse);font-size:18px}
.tile.svc.img{background:var(--surface);border-color:var(--border-soft)}
.tile.svc.none{background:var(--surface-2);border-color:var(--border-soft);color:var(--ink-3)}
.link{position:relative;width:40px;height:2px;background:var(--border-soft);border-radius:2px;flex:none}
.badge{position:absolute;left:50%;top:50%;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;display:grid;place-items:center;color:var(--ink-inverse)}
.ok .link{background:linear-gradient(90deg,var(--accent-ink),var(--ok-fg))}
.ok .badge{background:var(--ok-fg);animation:pop .36s .12s cubic-bezier(.2,1.4,.4,1) both}
.err .badge{background:var(--err-fg)}
.warn .badge{background:var(--warn-fg)}
@keyframes pop{from{transform:scale(.4);opacity:0}}
h1{margin:0 0 6px;font-size:20px;line-height:1.35;font-weight:650;letter-spacing:-.01em;overflow-wrap:anywhere}
.lead{margin:0 0 20px;color:var(--ink-2);overflow-wrap:anywhere}
.facts{margin:0 0 22px;padding:12px 14px;background:var(--surface-2);border-radius:10px;text-align:left;display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 16px;color:var(--ink-2);font-size:13px}
.facts div{display:contents}
.facts dt{color:var(--ink-3);min-width:48px}
.facts dd{margin:0;min-width:0;overflow-wrap:anywhere}
.facts dd.acct{color:var(--ink);font-weight:600}
.reason{margin:0 0 22px;padding:10px 12px;border-radius:10px;background:var(--err-bg);color:var(--err-fg);font-size:13px;text-align:left;overflow-wrap:anywhere}
.reason span{display:block}.reason span+span{margin-top:4px}
.warn .reason{background:var(--warn-bg);color:var(--warn-fg)}
.actions{display:flex;flex-direction:column;gap:8px}
.actions form{display:contents}
.btn{appearance:none;border:0;border-radius:10px;min-height:40px;padding:8px 16px;font:inherit;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;text-decoration:none;transition:transform .12s,opacity .12s,background-color .12s,color .12s}
.btn:active{transform:scale(.98)}
.btn:focus-visible{outline:3px solid var(--accent-ring);outline-offset:2px}
.btn[aria-disabled=true]{opacity:.6;cursor:progress}
.primary{background:var(--ink);color:var(--ink-inverse)}
.primary:hover{opacity:.92}
.ghost{background:transparent;color:var(--ink-2)}
.ghost:hover{background:var(--hover);color:var(--ink)}
.count{margin-top:14px;height:18px;font-size:12px;line-height:18px;color:var(--ink-3);display:flex;align-items:center;justify-content:center;gap:6px;opacity:0;transition:opacity .2s}
.count.on{opacity:1}
.bar{width:80px;height:3px;border-radius:3px;background:var(--surface-2);overflow:hidden}
.bar i{display:block;height:100%;background:var(--ink-3);transform-origin:left;transform:scaleX(1)}
.count.on .bar i{animation:shrink ${OAUTH_CLOSE_SECONDS}s linear forwards}
@keyframes shrink{to{transform:scaleX(0)}}
footer{padding:16px 24px 20px;text-align:center;font-size:12px;color:var(--ink-3)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (max-width:480px){main{padding:8px 16px 16px}.card{padding:28px 20px 20px}.top{padding:16px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}.bar{display:none}}
`;

/**
 * 页面脚本（固定内容，不插值；数据从 body 的 data-* 读）：
 * 发 done / failed → 收到 ack 说明是 Kumi 打开的窗口；成功页倒计时后关窗口，「回到 Kumi」直接关窗口（关不掉就照常跳转）；
 * 「重新连接」提交后按钮置为进行中，防重复提交。
 */
const SCRIPT = `(function(){
var b=document.body,d=b.dataset,ok=d.state==="ok",opened=false,closing=false;
var back=document.getElementById("back"),count=document.getElementById("count");
function tryClose(fallback){closing=true;window.close();setTimeout(function(){if(!window.closed){closing=false;if(count){count.classList.remove("on");var ct=document.getElementById("count-text");if(ct)ct.textContent=""}if(fallback)fallback()}},250)}
if(back)back.addEventListener("click",function(e){if(opened){e.preventDefault();tryClose(function(){location.href=back.href})}});
document.querySelectorAll("form[data-restart]").forEach(function(f){f.addEventListener("submit",function(e){var btn=f.querySelector("button");if(f.dataset.sent){e.preventDefault();return}f.dataset.sent="1";if(btn){btn.setAttribute("aria-disabled","true");btn.textContent=btn.dataset.pending||btn.textContent}})});
try{var c=new BroadcastChannel(${JSON.stringify(OAUTH_CHANNEL)});
c.onmessage=function(e){if(!e.data||e.data.type!=="ack"||opened)return;opened=true;c.close();
if(ok&&count){count.classList.add("on");var ct=document.getElementById("count-text");if(ct)ct.textContent=count.dataset.text||"";setTimeout(function(){if(!closing)tryClose(null)},${OAUTH_CLOSE_SECONDS * 1000})}};
c.postMessage({type:ok?"done":"failed",kind:d.kind,id:d.id||""});setTimeout(function(){c.close()},5000)}catch(e){}
})();`;

/** 渲染整页：返回 HTML 与要带的响应头（CSP 用这一页的 nonce） */
export function renderOAuthPage(p: OAuthPageInput): { html: string; headers: Record<string, string> } {
  const L = p.lang;
  const tr = (s: string, params?: Record<string, string | number>) => translate(L, s, params);
  const nonce = randomBytes(16).toString("base64");
  const svc = p.service;
  const name = svc ? clean(svc.name, 80) ?? svc.id : "";
  const returnTo = safeReturnHash(p.returnTo) ?? defaultReturn(p.kind, svc?.id);
  const backHref = `/${returnTo}`;
  const tone = p.state === "ok" ? "ok" : p.state === "expired" ? "warn" : "err";

  let title: string;
  let lead: string;
  let reason: string[] = [];
  if (p.state === "ok") {
    title = tr("已连接 {name}", { name });
    lead = tr("授权已保存，回到 Kumi 就可以接着用了。");
  } else if (p.state === "denied") {
    title = name ? tr("没有连上 {name}", { name }) : tr("授权没有完成");
    lead = name ? tr("授权被取消了，Kumi 暂时还不能使用 {name}。", { name }) : tr("授权被取消了，这次没有保存任何凭据。");
    reason = [p.reason ?? (name ? tr("在 {name} 的授权页上点了「拒绝」或「取消」。", { name }) : tr("在授权页上点了「拒绝」或「取消」。"))];
  } else if (p.state === "expired") {
    title = tr("这个授权链接已经失效");
    lead =
      p.expiredBy === "cookie"
        ? tr("链接超过 {n} 分钟没用，或者是在另一个浏览器里打开的。", { n: OAUTH_STATE_TTL_MINUTES })
        : tr("链接超过 {n} 分钟没用，或者已经用过一次了。", { n: OAUTH_STATE_TTL_MINUTES });
    reason = [tr("回到 Kumi 重新发起授权，在同一个浏览器里完成就好。")];
  } else if (p.unusable) {
    title = tr("这个账号还用不了 {name}", { name });
    lead = tr("授权成功了，但还取不到数。按下面的办法换个账号或改好设置，再点「重新连接」。");
    reason = p.reason ? [p.reason] : [];
  } else {
    title = name ? tr("连接 {name} 时出错了", { name }) : tr("授权没有完成");
    lead = tr("这次授权没有完成，没有保存任何凭据。");
    reason = [...(p.reason ? [p.reason] : []), tr("如果反复出现，请检查这个连接的设置，或联系工作空间所有者。")];
  }

  const tile = svc
    ? (() => {
        const icon = safeIconDataUrl(svc.icon);
        return icon ? `<div class="tile svc img"><img src="${esc(icon)}" alt=""></div>` : `<div class="tile svc">${esc(initialOf(name))}</div>`;
      })()
    : `<div class="tile svc none">${ICON.link}</div>`;
  const badge = p.state === "ok" ? ICON.ok : p.state === "expired" ? ICON.warn : ICON.x;

  const facts: string[] = [];
  if (p.state === "ok" && p.facts) {
    const account = clean(p.facts.account, 120);
    if (account) facts.push(`<div><dt>${esc(tr("oauth::账号"))}</dt><dd class="acct">${esc(account)}</dd></div>`);
    const can = clean(p.facts.capabilities, 300);
    if (can) facts.push(`<div><dt>${esc(tr("可以做"))}</dt><dd>${esc(can)}</dd></div>`);
    if (p.facts.audience)
      facts.push(`<div><dt>${esc(tr("谁能用"))}</dt><dd>${esc(p.facts.audience === "user" ? tr("只有你自己的对话会用这个连接") : tr("工作空间里所有成员共用这个连接"))}</dd></div>`);
  }

  const backBtn = (primary: boolean, label = tr("回到 Kumi")) =>
    `<a id="back" class="btn ${primary ? "primary" : "ghost"}" href="${esc(backHref)}"${primary ? " autofocus" : ""}>${esc(label)}</a>`;
  const canRestart = svc && (p.state === "denied" || p.state === "error");
  const restart = canRestart
    ? `<form method="post" action="/api/oauth/restart" data-restart="1">` +
      `<input type="hidden" name="kind" value="${esc(p.kind)}">` +
      `<input type="hidden" name="id" value="${esc(svc!.id)}">` +
      `<input type="hidden" name="ws" value="${esc(svc!.workspaceId)}">` +
      `<input type="hidden" name="returnTo" value="${esc(returnTo)}">` +
      `<button class="btn primary" type="submit" autofocus data-pending="${esc(tr("正在打开授权页…"))}">${esc(tr("重新连接"))}</button></form>`
    : "";
  const actions =
    p.state === "ok"
      ? backBtn(true)
      : p.state === "expired"
        ? backBtn(true, tr("回到 Kumi 重新连接"))
        : canRestart
          ? restart + backBtn(false)
          : backBtn(true);
  const count =
    p.state === "ok"
      ? `<div id="count" class="count" data-text="${esc(tr("{n} 秒后自动关闭这个窗口", { n: OAUTH_CLOSE_SECONDS }))}"><span class="bar" aria-hidden="true"><i></i></span><span id="count-text" role="status"></span></div>`
      : "";
  const footer =
    p.state === "ok"
      ? `<footer>${esc(p.kind === "mcp" ? tr("可以随时在「连接与能力 → MCP」里管理或删除这个连接。") : tr("可以随时在「连接与能力 → 系统集成」里断开这个连接。"))}</footer>`
      : "";

  const html =
    `<!doctype html><html lang="${HTML_LANG[L]}"${pageThemeAttr(p.theme)}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="referrer" content="same-origin"><title>${esc(tr("{title} · Kumi", { title }))}</title>` +
    `<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml"><style nonce="${nonce}">${CSS}</style></head>` +
    `<body data-state="${p.state}" data-kind="${p.kind}" data-id="${esc(svc?.id ?? "")}">` +
    `<div class="top"><img src="/brand/logo.svg" alt="Kumi" width="78" height="22" class="on-light"><img src="/brand/logo-white.svg" alt="Kumi" width="78" height="22" class="on-dark"></div>` +
    `<main><section class="card ${tone}" aria-labelledby="t">` +
    `<div class="pair" aria-hidden="true"><div class="tile"><img src="/brand/symbol.svg" alt="" class="on-light"><img src="/brand/symbol-white.svg" alt="" class="on-dark"></div><div class="link"><span class="badge">${badge}</span></div>${tile}</div>` +
    `<h1 id="t">${esc(title)}</h1><p class="lead">${esc(lead)}</p>` +
    (facts.length ? `<dl class="facts">${facts.join("")}</dl>` : "") +
    (reason.length ? `<p class="reason">${reason.map((r) => `<span>${esc(r)}</span>`).join("")}</p>` : "") +
    `<div class="actions">${actions}</div>${count}</section></main>${footer}` +
    `<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return {
    html,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; img-src 'self' data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
      "Cache-Control": "no-store",
      // 回调地址里有 code / state：不发给别的站；同源要保留——no-referrer 会让「重新连接」表单的 Origin 变成 null，被 CSRF 检查拒掉
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  };
}

export function sendOAuthPage(res: ServerResponse, status: number, p: OAuthPageInput) {
  const { html, headers } = renderOAuthPage({ theme: pageThemeFromCookie(res.req?.headers.cookie), ...p });
  res.writeHead(status, headers);
  res.end(html);
}

/**
 * 平台在回调里带的 error / error_description（RFC 6749 §4.1.2.1）→ 给人看的一句：错误码白名单字符，常见错误码配人话解释，
 * 其余带上脱敏、截断后的说明。access_denied 不走这里（是 denied 状态）。
 */
export function platformErrorReason(lang: Locale, name: string, code: string, description: string | null, redact: (s: string) => string): string {
  const c = code.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64) || "error";
  const known: Record<string, string> = {
    invalid_request: translate(lang, "授权请求缺少参数或参数不对"),
    unauthorized_client: translate(lang, "这个应用没有被允许用这种方式授权"),
    unsupported_response_type: translate(lang, "这个应用没有被允许用这种方式授权"),
    invalid_scope: translate(lang, "请求的权限范围平台不认"),
    server_error: translate(lang, "平台那边出错了，稍后再试"),
    temporarily_unavailable: translate(lang, "平台暂时不可用，稍后再试"),
  };
  const desc = description ? clean(redact(description), 200) : undefined;
  const detail = known[c] ?? desc;
  const who = name || translate(lang, "授权服务器");
  return detail ? translate(lang, "{name} 返回：{code}（{detail}）", { name: who, code: c, detail }) : translate(lang, "{name} 返回：{code}", { name: who, code: c });
}
