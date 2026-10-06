/**
 * 真实 Chrome：应用 SDK（studio-sdk.js）↔ 宿主桥（src/features/apps/bridge.ts）的跨源通信（spec 2026-10-06 §4.1 / §9）。
 * 三个本地源：Studio 页面、应用、冒充者。宿主页里同时挂着应用 iframe 与冒充者 iframe（都用 AppFrame 的 sandbox）。
 * 需要 playwright-core 与系统 Chrome，缺失时跳过（同 tests/artifact-sandbox.test.ts）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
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

const SDK = readFileSync(new URL("../server/studio/builtin-skills/app-creator/templates/vite-ts/src/studio-sdk.js", import.meta.url), "utf8");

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

test("SDK 与宿主桥在真实浏览器里跨源握手、调用、流式；冒充者与换了源的应用一律被忽略", { skip, timeout: 120_000 }, async () => {
  const bridgeJs = (
    await build({ entryPoints: [new URL("../src/features/apps/bridge.ts", import.meta.url).pathname], bundle: true, write: false, format: "iife", globalName: "Bridge", platform: "browser" })
  ).outputFiles[0].text;

  // 应用：握手后调用一次普通能力、一次流式能力，结果挂在 window 上
  const app = await serve({
    "/studio-sdk.js": { type: "text/javascript", body: SDK },
    "/": {
      type: "text/html",
      body: `<!doctype html><script type="module">
        import { createStudio } from "./studio-sdk.js";
        const studio = createStudio();
        window.result = (async () => {
          const info = await studio.ready();
          const got = await studio.data.user.get("k");
          let streamed = "";
          const chat = await studio.agents.chat("writer", "hi", { onDelta: (t) => (streamed += t) });
          return { info, got, streamed, chat };
        })().catch((e) => ({ error: e.message }));
      </script>`,
    },
    // 换了源之后再发：location 跳到别的源的页面，那里同样 postMessage 给 parent
    "/away": { type: "text/html", body: "<!doctype html><p>away</p>" },
  });
  // 冒充者：同样的 SDK，但不是宿主挂的那个应用的源
  const evil = await serve({
    "/studio-sdk.js": { type: "text/javascript", body: SDK },
    "/": {
      type: "text/html",
      body: `<!doctype html><script type="module">
        import { createStudio } from "./studio-sdk.js";
        window.result = createStudio({ timeoutMs: 1500 }).invoke("data.get", { scope: "user", key: "stolen" }).then(() => "answered", (e) => "rejected: " + e.message);
      </script>`,
    },
    // 占了应用 iframe 之后不握手，直接发请求（宿主桥已经被真应用握过手）
    "/raw": {
      type: "text/html",
      body: `<!doctype html><script>
        for (let i = 0; i < 5; i++) setTimeout(() => parent.postMessage({ type: "studio:request", id: "x" + i, capability: "data.get", args: { scope: "user", key: "stolen" } }, "*"), i * 200);
      </script>`,
    },
  });
  const host = await serve({
    "/bridge.js": { type: "text/javascript", body: bridgeJs },
    "/": {
      type: "text/html",
      body: `<!doctype html><body>
        <iframe id="app" sandbox="${APP_FRAME_SANDBOX}" src="${app.origin}/"></iframe>
        <iframe id="evil" sandbox="${APP_FRAME_SANDBOX}" src="${evil.origin}/"></iframe>
        <script src="/bridge.js"></script>
        <script>
          window.calls = [];
          Bridge.createHostBridge({
            win: window,
            frameWindow: () => document.getElementById("app").contentWindow,
            appOrigin: ${JSON.stringify(app.origin)},
            welcome: { appRef: "res:artifact_1", version: 2 },
            invoke: async (capability, args, onChunk) => {
              window.calls.push({ capability, args });
              if (capability === "agents.chat") { onChunk({ kind: "delta", text: "你" }); onChunk({ kind: "delta", text: "好" }); return { status: "completed", text: "你好" }; }
              return { echo: args.key };
            },
          });
        </script></body>`,
    },
  });

  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-first-run", "--disable-gpu"] });
  try {
    const page = await browser.newPage();
    await page.goto(host.origin + "/");
    const appFrame = page.frames().find((f: any) => f.url().startsWith(app.origin))!;
    const evilFrame = page.frames().find((f: any) => f.url().startsWith(evil.origin))!;
    await appFrame.waitForFunction(() => (window as any).result !== undefined);
    const result = await appFrame.evaluate(() => (window as any).result);
    assert.deepEqual(result.info, { protocol: 1, appRef: "res:artifact_1", version: 2 });
    assert.deepEqual(result.got, { echo: "k" });
    assert.equal(result.streamed, "你好");
    assert.equal(result.chat.text, "你好");

    await evilFrame.waitForFunction(() => (window as any).result !== undefined);
    assert.match(await evilFrame.evaluate(() => (window as any).result), /rejected: .*Studio/, "冒充者拿不到 welcome，也拿不到任何应答");

    // 应用 iframe 跳到别的源后再发请求：宿主按 origin 拒收
    const before = (await page.evaluate(() => (window as any).calls.length)) as number;
    await appFrame.evaluate((evilOrigin: string) => (location.href = evilOrigin + "/raw"), evil.origin);
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => (window as any).calls.length), before, "换了源之后的消息不转发");
    const calls = await page.evaluate(() => (window as any).calls);
    assert.ok(!calls.some((c: any) => c.args?.key === "stolen"));
  } finally {
    await browser.close();
    for (const s of [app, evil, host]) s.server.close();
  }
});
