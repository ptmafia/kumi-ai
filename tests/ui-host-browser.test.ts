/**
 * 真实 Chrome 里的 MCP Apps（交互卡片 §5.1、§13.2）：
 *   1. Kumi 的 SDK v2 ↔ Kumi 的宿主：跨源握手、调用、流式；冒充者与换了源的应用一律被忽略。
 *   2. 一致性：官方 @modelcontextprotocol/ext-apps 的 App（界面端）↔ Kumi 的宿主：握手、tool-input、tool-result、tools/call、
 *      ui/message、update-model-context、open-link、size-changed。
 *   3. 一致性：官方 AppBridge（宿主端）↔ Kumi 的 SDK：握手、tool-input、tool-result、callTool、sendMessage、updateModelContext、
 *      requestDisplayMode、teardown。
 * 三个本地源：Kumi 页面、应用、冒充者；iframe 用 AppFrame 的 sandbox。需要 playwright-core 与系统 Chrome，缺失时跳过。
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { APP_FRAME_SANDBOX } from "../src/components/AppFrame.tsx";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let chromium: any = null;
try {
  // @ts-ignore 可选依赖
  ({ chromium } = await import("playwright-core"));
} catch {
  chromium = null;
}
const skip = chromium && existsSync(CHROME) ? false : "需要 playwright-core 与系统 Chrome";

const SDK = readFileSync(new URL("../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js", import.meta.url), "utf8");
const require = createRequire(import.meta.url);
const OFFICIAL_APP = readFileSync(require.resolve("@modelcontextprotocol/ext-apps/app-with-deps"), "utf8");

const bundle = async (entry: string, o: { format: "iife" | "esm"; globalName?: string }) =>
  (await build({ entryPoints: [entry], bundle: true, write: false, platform: "browser", ...o })).outputFiles[0].text;

async function serve(routes: Record<string, { type: string; body: string }>) {
  const server = http.createServer((req, res) => {
    const r = routes[(req.url ?? "/").split("?")[0]];
    if (!r) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": `${r.type}; charset=utf-8` });
    res.end(r.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as any).port}` };
}
const js = (body: string) => ({ type: "text/javascript", body });
const html = (body: string) => ({ type: "text/html", body: `<!doctype html><body>${body}</body>` });

test("MCP Apps：SDK v2 ↔ 宿主、官方 App ↔ 宿主、SDK v2 ↔ 官方 AppBridge", { skip, timeout: 180_000 }, async () => {
  const hostJs = await bundle(new URL("../src/features/ui-host/host.ts", import.meta.url).pathname, { format: "iife", globalName: "UiHost" });
  const bridgeJs = await bundle(require.resolve("@modelcontextprotocol/ext-apps/app-bridge"), { format: "esm" });

  const app = await serve({
    "/kumi-sdk.js": js(SDK),
    "/ext-app.js": js(OFFICIAL_APP),
    // 1. Kumi 的 SDK：握手后调普通能力、流式能力，挂在 window 上
    "/": html(`<script type="module">
      import { createKumi } from "./kumi-sdk.js";
      const kumi = createKumi();
      window.result = (async () => {
        const info = await kumi.ready();
        const got = await kumi.data.user.get("k");
        let streamed = "";
        const chat = await kumi.agents.chat("writer", "hi", { onDelta: (t) => (streamed += t) });
        return { info, got, streamed, chat, view: kumi.host.view };
      })().catch((e) => ({ error: e.message }));
    </script>`),
    // 2. 官方 App：接收工具输入与结果，再发各种请求
    "/official": html(`<script type="module">
      import { App, PostMessageTransport } from "./ext-app.js";
      const app = new App({ name: "official-app", version: "1.0.0" }, {});
      const got = { input: null, result: null };
      app.ontoolinput = (p) => (got.input = p.arguments);
      app.ontoolresult = (p) => (got.result = p);
      window.result = (async () => {
        await app.connect(new PostMessageTransport(window.parent, window.parent));
        const ctx = app.getHostContext();
        const caps = app.getHostCapabilities();
        for (let i = 0; i < 50 && !got.result; i++) await new Promise((r) => setTimeout(r, 50));
        const call = await app.callServerTool({ name: "plan_budget", arguments: { total: 9 } });
        await app.sendMessage({ role: "user", content: [{ type: "text", text: "用方案 B" }] });
        await app.updateModelContext({ structuredContent: { selected: "B" } });
        await app.openLink({ url: "https://example.com/" });
        const mode = await app.requestDisplayMode({ mode: "fullscreen" });
        await app.sendSizeChanged({ height: 321 });
        return { ctx: { displayMode: ctx.displayMode, locale: ctx.locale, platform: ctx.platform }, caps: { serverTools: !!caps.serverTools, message: !!caps.message }, got, call, mode };
      })().catch((e) => ({ error: String(e && e.message || e) }));
    </script>`),
    // 3. Kumi 的 SDK 对官方 AppBridge
    "/sdk-vs-bridge": html(`<script type="module">
      import { createKumi } from "./kumi-sdk.js";
      const kumi = createKumi();
      window.teardownSaved = false;
      kumi.onTeardown(async () => { await new Promise((r) => setTimeout(r, 20)); window.teardownSaved = true; });
      window.result = (async () => {
        const info = await kumi.ready();
        const input = await kumi.toolInput();
        const result = await new Promise((r) => kumi.onToolResult(r));
        const call = await kumi.callTool("recalc", { total: 7 });
        await kumi.sendMessage("用方案 C");
        await kumi.updateModelContext({ selected: "C" });
        const view = await kumi.requestDisplayMode("side");
        return { info, input, result, call, view, displayMode: kumi.host.displayMode };
      })().catch((e) => ({ error: e.message }));
    </script>`),
    "/away": html("<p>away</p>"),
  });
  // 冒充者：同样的 SDK，但不是宿主挂的那个应用的源
  const evil = await serve({
    "/kumi-sdk.js": js(SDK),
    "/": html(`<script type="module">
      import { createKumi } from "./kumi-sdk.js";
      window.result = createKumi({ timeoutMs: 1500 }).invoke("data.get", { scope: "user", key: "stolen" }).then(() => "answered", (e) => "rejected: " + e.message);
    </script>`),
    // 占了应用 iframe 之后不握手，直接发请求（宿主已经被真应用握过手）
    "/raw": html(`<script>
      for (let i = 0; i < 5; i++) setTimeout(() => parent.postMessage({ jsonrpc: "2.0", id: "x" + i, method: "kumi/invoke", params: { capability: "data.get", args: { scope: "user", key: "stolen" } } }, "*"), i * 200);
    </script>`),
  });
  const hostPage = (appPath: string, extra = "") =>
    html(`<iframe id="app" sandbox="${APP_FRAME_SANDBOX}"></iframe>
      <iframe id="evil" sandbox="${APP_FRAME_SANDBOX}"></iframe>
      <script src="/host.js"></script>
      <script>
        window.calls = [];
        window.host = UiHost.createUiHost({
          win: window,
          frameWindow: () => document.getElementById("app").contentWindow,
          origin: ${JSON.stringify(app.origin)},
          view: "inline",
          context: () => ({ theme: "light", locale: "zh-CN", containerDimensions: { maxHeight: 560 } }),
          app: { appRef: "res:artifact_1", appVersion: 2, scopes: ["data.user"] },
          handlers: {
            invoke: async (capability, args, onChunk) => {
              window.calls.push({ capability, args });
              if (capability === "agents.chat") { onChunk({ kind: "delta", text: "你" }); onChunk({ kind: "delta", text: "好" }); return { status: "completed", text: "你好" }; }
              return { echo: args.key };
            },
            callTool: async (name, args) => (window.calls.push({ tool: name, args }), { content: [{ type: "text", text: "已规划" }], structuredContent: { total: args.total } }),
            message: async (p) => void window.calls.push({ message: p.content[0].text }),
            updateModelContext: async (p) => void window.calls.push({ context: p.structuredContent }),
            openLink: async (url) => void window.calls.push({ link: url }),
            requestDisplayMode: async (mode) => (window.calls.push({ mode }), mode),
            sizeChanged: (d) => {
              window.sizes = (window.sizes || []).concat(d.height);
              if (d.height === 321) window.calls.push({ size: d.height });
            },
          },
        });
        window.host.sendToolInput({ total: 9 });
        window.host.sendToolResult({ content: [{ type: "text", text: "摘要" }], structuredContent: { rows: [1, 2] } });
        ${extra}
        // 先挂宿主再加载界面（与 Kumi 页面同样的顺序）
        document.getElementById("app").src = ${JSON.stringify(app.origin)} + ${JSON.stringify(appPath)};
        document.getElementById("evil").src = ${JSON.stringify(evil.origin + "/")};
      </script>`);
  const host = await serve({
    "/host.js": js(hostJs),
    "/bridge.js": js(bridgeJs),
    "/sdk": hostPage("/"),
    "/official": hostPage("/official"),
    "/bridge": html(`<iframe id="app" sandbox="${APP_FRAME_SANDBOX}"></iframe>
      <script type="module">
        import { AppBridge, PostMessageTransport } from "/bridge.js";
        window.calls = [];
        const frame = document.getElementById("app");
        const bridge = new AppBridge(null, { name: "official-host", version: "1.0.0" }, { serverTools: {}, message: { text: {} }, updateModelContext: { structuredContent: {} }, extensions: { "ai.kumi/app": { version: 2, appRef: "res:x", appVersion: 4, scopes: [], view: "inline" } } }, { hostContext: { theme: "light", displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"] } });
        bridge.oncalltool = async (p) => (window.calls.push({ tool: p.name, args: p.arguments }), { content: [{ type: "text", text: "重算好了" }], structuredContent: { total: p.arguments.total } });
        bridge.onmessage = async (p) => (window.calls.push({ message: p.content[0].text }), {});
        bridge.onupdatemodelcontext = async (p) => (window.calls.push({ context: p.structuredContent }), {});
        bridge.onrequestdisplaymode = async (p) => (window.calls.push({ mode: p.mode }), { mode: p.mode });
        bridge.oninitialized = () => {
          bridge.sendToolInput({ arguments: { total: 7 } });
          bridge.sendToolResult({ content: [{ type: "text", text: "摘要" }], structuredContent: { rows: [3] } });
        };
        window.teardown = () => bridge.teardownResource({});
        // 宿主先监听再加载界面（与 Kumi 页面同样的顺序：React 同一次提交里挂 iframe 和宿主）；iframe 的 WindowProxy 在导航前后是同一个对象
        await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
        frame.src = ${JSON.stringify(app.origin + "/sdk-vs-bridge")};
      </script>`),
  });

  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-first-run", "--disable-gpu"] });
  const frameOf = (page: any, origin: string) => page.frames().find((f: any) => f.url().startsWith(origin));
  const resultOf = async (frame: any) => {
    await frame.waitForFunction(() => (window as any).result !== undefined, null, { timeout: 20_000 });
    return frame.evaluate(() => (window as any).result);
  };
  try {
    // ---- 1. SDK v2 ↔ 宿主
    const page = await browser.newPage();
    await page.goto(host.origin + "/sdk");
    const appFrame = frameOf(page, app.origin)!;
    const result = await resultOf(appFrame);
    assert.deepEqual(result.info, { protocol: "2026-01-26", appRef: "res:artifact_1", version: 2 }, JSON.stringify(result));
    assert.deepEqual(result.got, { echo: "k" });
    assert.equal(result.streamed, "你好");
    assert.equal(result.chat.text, "你好");
    assert.equal(result.view, "inline");
    // SDK 握手后自动报告内容高度（会话里的卡片按它调高度）
    await page.waitForFunction(() => ((window as any).sizes ?? []).some((h: number) => h > 0));
    assert.match(await resultOf(frameOf(page, evil.origin)), /rejected: .*Kumi/, "冒充者拿不到握手应答，也拿不到任何应答");
    const before = (await page.evaluate(() => (window as any).calls.length)) as number;
    await appFrame.evaluate((evilOrigin: string) => (location.href = evilOrigin + "/raw"), evil.origin);
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => (window as any).calls.length), before, "换了源之后的消息不转发");

    // ---- 2. 官方 App ↔ Kumi 宿主
    const p2 = await browser.newPage();
    await p2.goto(host.origin + "/official");
    const official = await resultOf(frameOf(p2, app.origin + "/official"));
    assert.equal(official.error, undefined, official.error);
    assert.deepEqual(official.ctx, { displayMode: "inline", locale: "zh-CN", platform: "web" });
    assert.deepEqual(official.caps, { serverTools: true, message: true });
    assert.deepEqual(official.got.input, { total: 9 });
    assert.deepEqual(official.got.result.structuredContent, { rows: [1, 2] });
    assert.deepEqual(official.call.structuredContent, { total: 9 });
    assert.equal(official.mode.mode, "fullscreen");
    await p2.waitForTimeout(200);
    const calls2 = await p2.evaluate(() => (window as any).calls);
    assert.deepEqual(
      calls2.filter((c: any) => !("capability" in c)),
      [{ tool: "plan_budget", args: { total: 9 } }, { message: "用方案 B" }, { context: { selected: "B" } }, { link: "https://example.com/" }, { mode: "fullscreen" }, { size: 321 }],
    );

    // ---- 3. Kumi SDK ↔ 官方 AppBridge
    const p3 = await browser.newPage();
    await p3.goto(host.origin + "/bridge");
    const sdkFrame = frameOf(p3, app.origin + "/sdk-vs-bridge");
    const viaBridge = await resultOf(sdkFrame);
    assert.equal(viaBridge.error, undefined, viaBridge.error);
    assert.deepEqual(viaBridge.info, { protocol: "2026-01-26", appRef: "res:x", version: 4 });
    assert.deepEqual(viaBridge.input, { total: 7 });
    assert.deepEqual(viaBridge.result.structuredContent, { rows: [3] });
    assert.deepEqual(viaBridge.call.structuredContent, { total: 7 });
    assert.equal(viaBridge.view, "side");
    assert.deepEqual(await p3.evaluate(() => (window as any).calls), [{ tool: "recalc", args: { total: 7 } }, { message: "用方案 C" }, { context: { selected: "C" } }, { mode: "fullscreen" }]);
    await p3.evaluate(() => (window as any).teardown());
    assert.equal(await sdkFrame.evaluate(() => (window as any).teardownSaved), true, "官方宿主的 teardown 等到 SDK 的 onTeardown 存完草稿");
  } finally {
    await browser.close();
    for (const s of [app, evil, host]) s.server.close();
  }
});
