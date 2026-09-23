/**
 * 安全边界测试：artifact 的 HTML 在 iframe 里运行时，内联脚本要能跑，外部脚本
 * 必须被挡住，且不能碰到宿主页面。这是用户明确要求的边界（"都运行，但不运行
 * 外部脚本"）。
 *
 * 需要真实浏览器——jsdom 不执行 iframe 的 sandbox 与 CSP，测不了这个边界。
 *
 * playwright-core 目前不是本项目的依赖（装它会改 package.json 与 pnpm-lock.yaml，
 * 而 harness 迁移正处在不可逆切换前夜，构建基线不该被动）。所以这里在缺失时跳过
 * 而不是失败。要正式跑：
 *
 *     npx --yes pnpm@11.25.0 add -D playwright-core@1.56.0
 *
 * 跳过不等于边界没验证——实现时用 scratchpad 里的 playwright 实跑过，四条断言
 * 全部成立。但只要它还在跳过状态，这条边界在 CI 里就是没人守的，重构 withCsp
 * 或 iframe 属性时不会有人提醒。装依赖的决定留给切换完成之后。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { withCsp } from "../src/lib/artifact";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// 可选依赖：类型也一并放开，否则未安装时 tsc 会因解析不到模块而失败。
// 用 @ts-ignore 而非 @ts-expect-error——装上依赖后前者依然静默，后者会反过来报
// "未使用的抑制"。
let chromium: any = null;
try {
  // @ts-ignore 可选依赖，缺失时走跳过分支（见文件头注释）
  ({ chromium } = await import("playwright-core"));
} catch {
  chromium = null;
}
const { existsSync } = await import("node:fs");
const available = !!chromium && existsSync(CHROME);
const skip = available
  ? false
  : "需要 playwright-core 与系统 Chrome；见文件头注释";

async function runInSandbox(artifactHtml: string) {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    timeout: 120000,
    args: ["--no-first-run", "--disable-gpu"],
  });
  try {
    const page: any = await browser.newPage();
    await page.setContent(
      `<!doctype html><body><div id="host">HOST-SECRET</div><iframe id="f"></iframe></body>`,
    );
    await page.evaluate((html: string) => {
      const f = document.getElementById("f") as HTMLIFrameElement;
      // 只给 allow-scripts：绝不能同时给 allow-same-origin
      f.setAttribute("sandbox", "allow-scripts");
      f.srcdoc = html;
    }, withCsp(artifactHtml));
    await page.waitForTimeout(2500);
    const frame: any = page
      .frames()
      .find((f: unknown) => f !== page.mainFrame());
    const selfReport = frame ? await frame.textContent("#out") : null;
    const hostReadable = await page.evaluate(() => {
      const f = document.getElementById("f") as HTMLIFrameElement;
      try {
        return !!f.contentDocument;
      } catch {
        return false;
      }
    });
    return { selfReport, hostReadable };
  } finally {
    await browser.close();
  }
}

const PROBE = `<!doctype html><body><div id="out">init</div>
<script src="https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/dist/confetti.browser.js"></script>
<script>
  const log = [];
  log.push("inline:ran");
  log.push("external:" + (typeof confetti !== "undefined"));
  try { log.push("parent:" + (parent.document ? "OPEN" : "no")); }
  catch (e) { log.push("parent:BLOCKED"); }
  document.getElementById("out").textContent = log.join("|");
</script></body>`;

test("内联脚本运行，外部脚本被阻止，宿主不可达", { skip }, async () => {
  const { selfReport, hostReadable } = await runInSandbox(PROBE);
  assert.ok(selfReport, "iframe 内脚本应该执行并写出结果");
  assert.match(selfReport!, /inline:ran/, "内联脚本必须能运行");
  assert.match(selfReport!, /external:false/, "外部脚本必须被 CSP 阻止");
  assert.match(selfReport!, /parent:BLOCKED/, "不得访问宿主页面 DOM");
  assert.equal(hostReadable, false, "宿主不应能读取 iframe 文档（不透明源）");
});

test("artifact 自带宽松 CSP 也绕不过去", { skip }, async () => {
  const evil =
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src * 'unsafe-inline'">` +
    PROBE.replace("<!doctype html>", "");
  const { selfReport } = await runInSandbox(evil);
  assert.match(
    selfReport!,
    /external:false/,
    "多条 CSP 取交集，仍须挡住外部脚本",
  );
});
