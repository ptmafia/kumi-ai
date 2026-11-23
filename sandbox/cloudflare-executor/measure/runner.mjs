#!/usr/bin/env node
/**
 * Kumi 落地页区块坐标测量（只在执行服务的离线沙箱里跑：Cloudflare 的 MeasureSandbox 容器——enableInternet: false、没有任何 Kumi 凭据与数据卷；
 * 本机开发 / 测试是本地执行器的离线会话——同一个镜像在 docker run --network none、只读挂载、资源上限、去掉全部能力的容器里跑）。
 * 离线沙箱的出口每 24 小时由 Kumi 自检一次（server/landing-pages/measure-probe.ts）。Kumi 的 worker 只把「成品 + 表单资源包」写进沙箱、读回坐标，
 * 不可信的页面脚本从不在 Kumi 的进程、身份、容器里执行（计划 2026-11-22-ptengine-native Task 12 安全复审）。
 *
 *   node --max-old-space-size=256 runner.mjs <bundle.json>   → stdout 最后一行：KUMI_MEASURE_RESULT <JSON>
 *
 * bundle：{ v: 1, pageUrl, lang?, budgetMs, widths: { PC, MOBILE }, resources: [{ url, status, headers, body (base64) }] }
 *   resources 按「源 + 路径」匹配（查询串不参与；页面根路径按 index.html）：页面成品（index.html、img、fonts、网站图标）与 Kumi 表单资源（embed.js、填写页、表单图片）。
 * 结果：{ ok: true, result: { PC: { width, height, stable, blocks: [{ id, yStart, yEnd }] }, MOBILE: … } } 或 { ok: false, code: "timeout" | "crash" | "unavailable" | "bad_bundle", message }。
 *
 * 防线（网络层已经隔离，浏览器层照样全关，两层互不依赖）：
 *   - 所有请求经 Playwright 拦截：只回资源包里的，其余中止；WebSocket 一律关闭（routeWebSocket）；Service Worker 屏蔽；
 *   - 启动参数：域名解析全部 NOTFOUND（host-resolver-rules）、死代理（127.0.0.1:9）、WebRTC 只走代理（禁非代理 UDP）、关 QUIC、
 *     关 WebTransport / Direct Sockets 等能绕开请求拦截的直连特性、关预取 / 预连接 / 后台联网；
 *   - 资源上限：一个渲染进程（renderer-process-limit=1）、V8 堆上限（--js-flags=--max-old-space-size）；Node 自己由调用方加 --max-old-space-size；
 *     执行环境的内存由容器实例规格限定（Cloudflare MeasureSandbox 的 instance_type）；
 *   - 时间：整次一个总截止时间（budgetMs），每一步只用剩余预算；到点关浏览器、报 timeout（调用方计入连续失败）；
 *   - Chromium 自己的沙箱：由容器级隔离代替（Cloudflare Containers 每个实例一台虚机；本机是无网络、去掉全部能力的 Docker 容器），所以 chromiumSandbox 关着。
 * 稳定性：动效 / 过渡强制终态；等网络空闲（表单 iframe 回报高度）、字体；视口拉到整页高度触发懒加载再等；连量一致才算（最多 6 次，间隔 400ms）。
 */
import { readFileSync } from "node:fs";

const out = (o) => process.stdout.write(`\nKUMI_MEASURE_RESULT ${JSON.stringify(o)}\n`);
const fail = (code, message) => {
  out({ ok: false, code, message: String(message).slice(0, 500) });
  process.exit(0);
};

let bundle;
try {
  bundle = JSON.parse(readFileSync(process.argv[2] || "bundle.json", "utf8"));
  if (bundle?.v !== 1 || typeof bundle.pageUrl !== "string" || !Array.isArray(bundle.resources)) throw new Error("资源包格式不对");
} catch (e) {
  fail("bad_bundle", e?.message || e);
}
const deadline = Date.now() + Math.max(5_000, Math.min(Number(bundle.budgetMs) || 45_000, 120_000));
const left = () => Math.max(0, deadline - Date.now());
class Timeout extends Error {}
/** 这一步最多等 cap 毫秒，且不超过总剩余预算 */
const within = async (p, cap = Infinity) => {
  const ms = Math.min(cap, left());
  if (ms <= 0) throw new Timeout("总时间用完");
  let t;
  try {
    return await Promise.race([p, new Promise((_, rej) => (t = setTimeout(() => rej(new Timeout(`超过 ${ms}ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
};
const soft = (p, cap) => within(p, cap).catch((e) => (e instanceof Timeout && left() > 0 ? undefined : Promise.reject(e)));

/** 源 + 路径 → 资源（查询串不参与；以 / 结尾的路径按 index.html） */
const keyOf = (u) => `${u.origin}${u.pathname.endsWith("/") ? `${u.pathname}index.html` : u.pathname}`;
const resources = new Map();
for (const r of bundle.resources) {
  try {
    resources.set(keyOf(new URL(r.url)), r);
  } catch {
    /* 坏条目跳过 */
  }
}

let chromium;
try {
  ({ chromium } = await import("playwright-core"));
} catch (e) {
  fail("unavailable", `playwright-core 不在：${e?.message || e}`);
}

const ARGS = [
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--renderer-process-limit=1",
  `--js-flags=--max-old-space-size=${Math.max(64, Number(bundle.rendererHeapMb) || 512)}`,
  // 浏览器层出口全关（网络层另有隔离）：域名解析一律失败、死代理、WebRTC 只走代理、关预取 / 预连接 / 后台联网
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=http://127.0.0.1:9",
  "--proxy-bypass-list=<-loopback>",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--dns-prefetch-disable",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--disable-sync",
  "--no-pings",
  "--disable-quic",
  // 纵深防御：能绕开请求拦截的直连特性（WebTransport、Direct Sockets、投屏发现）一律关
  "--disable-features=WebTransport,DirectSockets,DirectSocketsInWebWorkers,MediaRouter,DialMediaRouteProvider,NetworkPrediction,Prerender2,PreconnectToSearch,SpeculationRulesPrefetchFuture,InterestFeedContentSuggestions,OptimizationHints",
];

let browser;
const close = () => browser?.close().catch(() => undefined);
try {
  try {
    browser = await within(chromium.launch({ headless: true, chromiumSandbox: false, ...(process.env.KUMI_CHROMIUM_PATH ? { executablePath: process.env.KUMI_CHROMIUM_PATH } : {}), args: ARGS }), 30_000);
  } catch (e) {
    if (e instanceof Timeout) throw e;
    fail("unavailable", (e?.message || String(e)).split("\n")[0]);
  }
  // 启动拖到截止时间之后才返回：立刻关掉（M1）
  if (left() <= 0) throw new Timeout("启动浏览器用完了总时间");
  const result = {};
  for (const [device, width] of Object.entries(bundle.widths ?? { PC: 1440, MOBILE: 375 })) result[device] = await measureAt(width, device === "MOBILE");
  out({ ok: true, result });
} catch (e) {
  out(e instanceof Timeout ? { ok: false, code: "timeout", message: e.message } : { ok: false, code: "crash", message: String(e?.message || e).slice(0, 500) });
} finally {
  await close();
}
process.exit(0);

async function measureAt(width, mobile) {
  const page0 = new URL(bundle.pageUrl);
  const ctx = await within(
    browser.newContext({ ...(bundle.lang ? { locale: bundle.lang } : {}), javaScriptEnabled: true, viewport: { width, height: mobile ? 812 : 900 }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", acceptDownloads: false }),
    10_000,
  );
  try {
    await ctx.routeWebSocket(/.*/, (ws) => ws.close({ code: 1008, reason: "blocked" }));
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      let u;
      try {
        u = new URL(req.url());
      } catch {
        return route.abort("blockedbyclient");
      }
      if (req.method() !== "GET") return route.abort("blockedbyclient");
      let key;
      try {
        key = keyOf(new URL(`${u.origin}${decodeURIComponent(u.pathname)}`));
      } catch {
        return route.abort("blockedbyclient"); // M2：坏的百分号编码
      }
      const r = resources.get(key) ?? resources.get(keyOf(u));
      if (!r) return route.abort("blockedbyclient");
      return route.fulfill({ status: r.status || 200, headers: r.headers ?? {}, body: Buffer.from(r.body ?? "", "base64") });
    });
    const page = await within(ctx.newPage(), 10_000);
    page.on("dialog", (d) => void d.dismiss().catch(() => undefined));
    const idle = () => soft(page.waitForLoadState("networkidle"), 10_000);
    await within(page.goto(page0.toString(), { waitUntil: "load" }), 20_000);
    await idle();
    await within(
      page.evaluate((css) => {
        const st = document.createElement("style");
        st.textContent = css;
        (document.head ?? document.documentElement).appendChild(st);
      }, "*,*::before,*::after{animation:none!important;transition:none!important}[data-pt-anim],[data-pt-emph],[data-pt-loop]{transform:none!important;opacity:1!important}"),
      5_000,
    );
    await soft(page.evaluate(() => document.fonts?.ready.then(() => undefined)), 5_000);
    const full = await within(page.evaluate(() => Math.min(Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0), 30_000)), 5_000);
    await within(page.setViewportSize({ width, height: Math.max(full, 600) }), 5_000);
    await idle();
    const imgsDone = Date.now() + Math.min(8_000, left());
    while (Date.now() < imgsDone && !(await within(page.evaluate(() => Array.from(document.images).every((i) => i.complete)), 5_000))) await new Promise((r) => setTimeout(r, 250));
    const read = () =>
      within(
        page.evaluate(() => {
          const seen = new Set();
          const blocks = [];
          for (const el of document.querySelectorAll("[data-pt-block]")) {
            const id = el.getAttribute("data-pt-block") ?? "";
            if (!id || seen.has(id)) continue; // M4：同一个 id 只认第一个
            seen.add(id);
            const r = el.getBoundingClientRect();
            const yStart = Math.max(0, Math.round(r.top + window.scrollY));
            const yEnd = Math.max(0, Math.round(r.bottom + window.scrollY));
            if (yEnd - yStart >= 1) blocks.push({ id, yStart, yEnd });
          }
          return { height: Math.round(Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)), blocks };
        }),
        5_000,
      );
    let last = await read();
    for (let i = 0; i < 5; i++) {
      await within(new Promise((r) => setTimeout(r, 400)));
      const next = await read();
      if (JSON.stringify(next) === JSON.stringify(last)) return { width, height: next.height, stable: true, blocks: next.blocks };
      last = next;
    }
    return { width, height: last.height, stable: false, blocks: last.blocks };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
