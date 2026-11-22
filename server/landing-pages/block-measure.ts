/**
 * 落地页顶层区块的坐标测量（计划 2026-11-22-ptengine-native Task 12 评审修正 C1/C2；方案 A：heavy 种类 lp_block_measure，只在 worker 角色节点上跑）。
 *
 * Ptengine 的区块分析（composite-query landing-page-blocks.handler.ts loadBlockConfigs → page-analysis getPageAnalysisConfigs）按每块的 yStart / yEnd
 * 算曝光与流失，所以写区块配置前要在真实浏览器里量：PC 1440、手机 375 两个宽度打开线上那一版的成品，量每个 [data-pt-block] 的文档纵坐标。
 *
 * - 浏览器：playwright-core 的 Chromium（worker 镜像带 chromium-headless-shell，见 Dockerfile 的 full 阶段与 docs/DEPLOY.md）；
 *   KUMI_CHROMIUM_PATH 可指向已有的 Chromium。找不到浏览器时抛 BlockMeasureUnavailable（写明怎么装），不静默跳过。
 * - 隔离：页面脚本一律不执行（javaScriptEnabled: false：信标、动效脚本、第三方代码都不跑，也就拖不住 worker）；
 *   网络全部拦截——只回成品自己的文件（index.html、img/*、fonts/*、网站图标，来自对象存储），其余请求一律中止。
 *   每次测量新起一个浏览器、用完关掉；整次测量有超时（MEASURE_TIMEOUT_MS，缺省 45 秒）；每个进程同时最多 MEASURE_CONCURRENCY（缺省 1）次。
 * - 稳定性：
 *   - 动效与过渡一律关掉，有动效属性的元素强制成终态（transform: none、opacity: 1），坐标按布局算、不受进场动画影响；
 *   - 等字体加载完（document.fonts.ready），再把视口拉到整页高度（触发懒加载图片），等图片加载完或超时；
 *   - 连量两次结果一致才算（最多 4 次，间隔 250ms；始终不一致取最后一次并在结果里标 stable: false）；
 *   - 坐标取整（Ptengine 的 yStart / yEnd 是 Int），过矮（< 1px）的块不量。
 * - 测试替身：_setBlockMeasurerForTests（单元测试注入）；真实 Chromium 的用例在本机 / CI 有浏览器时跑。
 */
import { log } from "../log";

export const MEASURE_WIDTHS = { PC: 1440, MOBILE: 375 } as const;
export type MeasureDevice = keyof typeof MEASURE_WIDTHS;
export type MeasuredBlock = { id: string; yStart: number; yEnd: number };
export type Measurement = { width: number; height: number; stable: boolean; blocks: MeasuredBlock[] };
export type MeasureResult = Record<MeasureDevice, Measurement>;
export type MeasureFiles = Record<string, Uint8Array>;

/** 没有可用的 Chromium（部署或本地环境问题，不是页面问题）：调用方记成「测不了」，不重试 */
export class BlockMeasureUnavailable extends Error {
  code = "measure_unavailable";
  constructor(detail: string) {
    super(
      `没有可用的 Chromium，量不了区块坐标（${detail.slice(0, 200)}）。worker 节点用 Dockerfile 的 full 阶段镜像（带 chromium-headless-shell）；` +
        `本地开发运行 npx playwright install chromium-headless-shell，或设 KUMI_CHROMIUM_PATH 指向已有的 Chromium。`,
    );
    this.name = "BlockMeasureUnavailable";
  }
}

const envInt = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
};
const ORIGIN = "http://kumi-measure.invalid";
const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
};

type Measurer = (files: MeasureFiles) => Promise<MeasureResult>;
let override: Measurer | null = null;
/** 测试用：换掉测量（null 恢复真实 Chromium） */
export function _setBlockMeasurerForTests(fn: Measurer | null): void {
  override = fn;
}

// 进程内并发上限（每个 worker 进程同时最多几个浏览器）
let running = 0;
const queue: (() => void)[] = [];
async function slot(): Promise<() => void> {
  if (running >= envInt("MEASURE_CONCURRENCY", 1)) await new Promise<void>((r) => queue.push(r));
  running++;
  return () => {
    running--;
    queue.shift()?.();
  };
}

/** 量成品（files 至少有 /index.html）在 PC 与手机两个宽度下每个 [data-pt-block] 的纵坐标 */
export async function measureBlocks(files: MeasureFiles): Promise<MeasureResult> {
  if (override) return override(files);
  if (!files["/index.html"]) throw new Error("measureBlocks: 缺 /index.html");
  const release = await slot();
  // 超时时把浏览器关掉（不让卡住的页面占着 worker）
  const run: { browser?: { close(): Promise<void> } } = {};
  try {
    return await withTimeout(realMeasure(files, run), envInt("MEASURE_TIMEOUT_MS", 45_000));
  } catch (e) {
    await run.browser?.close().catch(() => undefined);
    throw e;
  } finally {
    release();
  }
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => (t = setTimeout(() => reject(new Error(`区块坐标测量超时（${ms}ms）`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

async function realMeasure(files: MeasureFiles, run: { browser?: { close(): Promise<void> } }): Promise<MeasureResult> {
  let chromium: typeof import("playwright-core").chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch (e) {
    throw new BlockMeasureUnavailable(`playwright-core 不在：${e instanceof Error ? e.message : String(e)}`);
  }
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.KUMI_CHROMIUM_PATH ? { executablePath: process.env.KUMI_CHROMIUM_PATH } : {}), args: ["--disable-dev-shm-usage", "--disable-gpu"] });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    // 浏览器没装 / 路径不对 / 缺系统库：部署问题
    // i18n-ignore：结构 · Playwright 启动失败的固定英文报错（快路：没命中按普通错误抛出、由定时任务退避重试，不会误判成页面问题）
    if (/Executable doesn't exist|ENOENT|executable|error while loading shared libraries|Failed to launch/i.test(m)) throw new BlockMeasureUnavailable(m.split("\n")[0] ?? m);
    throw e;
  }
  run.browser = browser;
  try {
    const out = {} as MeasureResult;
    for (const device of Object.keys(MEASURE_WIDTHS) as MeasureDevice[]) out[device] = await measureAt(browser, files, MEASURE_WIDTHS[device], device === "MOBILE");
    return out;
  } finally {
    await browser.close().catch((e) => log.warn("[landing-pages] 关闭测量用的浏览器失败", { err: e instanceof Error ? e.message : String(e) }));
  }
}

type Browser = Awaited<ReturnType<typeof import("playwright-core").chromium.launch>>;

async function measureAt(browser: Browser, files: MeasureFiles, width: number, mobile: boolean): Promise<Measurement> {
  const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: mobile ? 812 : 900 }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", acceptDownloads: false });
  try {
    await ctx.route("**/*", async (route) => {
      let u: URL;
      try {
        u = new URL(route.request().url());
      } catch {
        return route.abort("blockedbyclient");
      }
      if (u.origin !== ORIGIN) return route.abort("blockedbyclient");
      const path = decodeURIComponent(u.pathname === "/" ? "/index.html" : u.pathname);
      const body = files[path];
      if (!body) return route.fulfill({ status: 404, body: "" });
      const ext = path.split(".").pop()?.toLowerCase() ?? "";
      return route.fulfill({ status: 200, contentType: MIME[ext] ?? "application/octet-stream", body: Buffer.from(body) });
    });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/index.html`, { waitUntil: "load", timeout: 20_000 });
    // 动效 / 过渡关掉，有动效属性的元素直接是终态（坐标按布局）。页面脚本关着，addStyleTag / waitForFunction 这类要在页面里跑脚本的会一直等，一律用 evaluate
    await page.evaluate((css) => {
      const st = document.createElement("style");
      st.textContent = css;
      (document.head ?? document.documentElement).appendChild(st);
    }, "*,*::before,*::after{animation:none!important;transition:none!important}[data-pt-anim],[data-pt-emph],[data-pt-loop]{transform:none!important;opacity:1!important}");
    await page.evaluate(async () => {
      await Promise.race([(document as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready.then(() => undefined), new Promise((r) => setTimeout(r, 5_000))]);
    });
    // 视口拉到整页高度：懒加载的图片也加载，等它们加载完（或超时）
    const full = await page.evaluate(() => Math.min(Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0), 30_000));
    await page.setViewportSize({ width, height: Math.max(full, 600) });
    for (let t = 0; t < 32 && !(await page.evaluate(() => Array.from(document.images).every((i) => i.complete))); t++) await new Promise((r) => setTimeout(r, 250));
    const read = () =>
      page.evaluate(() => ({
        height: Math.round(Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)),
        blocks: Array.from(document.querySelectorAll("[data-pt-block]"))
          .map((el) => {
            const r = el.getBoundingClientRect();
            return { id: el.getAttribute("data-pt-block") ?? "", yStart: Math.round(r.top + window.scrollY), yEnd: Math.round(r.bottom + window.scrollY) };
          })
          .filter((b) => b.id && b.yEnd - b.yStart >= 1),
      }));
    let last = await read();
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const next = await read();
      if (JSON.stringify(next) === JSON.stringify(last)) return { width, height: next.height, stable: true, blocks: next.blocks };
      last = next;
    }
    log.warn("[landing-pages] 区块坐标连量几次都不一致，取最后一次", { width });
    return { width, height: last.height, stable: false, blocks: last.blocks };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
