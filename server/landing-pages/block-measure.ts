/**
 * 落地页顶层区块的坐标测量——Kumi 这一侧只做编排（计划 2026-11-22-ptengine-native Task 12 与安全复审）。
 *
 * Ptengine 的区块分析按每块的 yStart / yEnd 算曝光与流失，所以写区块配置前要在真实浏览器里量：PC 1440、手机 375 两个宽度打开线上那一版的成品。
 * 页面里有客户与第三方的脚本（库组件、表单之外的内容），**不可信代码从不在 Kumi 的进程、身份、容器里执行**：
 *   - 浏览器跑在执行服务的**离线沙箱**里（server/engine/sandbox-env.ts openSandboxEnv offline）：Cloudflare 上是桥接 Worker 的 MeasureSandbox 容器
 *     （单独的容器类与镜像、enableInternet: false、不注入任何环境变量、每个实例一台虚机、实例规格限定内存）；本机开发 / 测试是本地执行器的离线会话——
 *     同一个镜像（Dockerfile.measure）在 docker run --network none、只读挂载、内存 / 进程数上限、去掉全部能力的容器里跑（sandbox/local-executor offlineDockerArgs）。
 *   - Kumi 只把「资源包」写进沙箱：成品（index.html、img、fonts、网站图标）与 Kumi 表单资源（embed.js、填写页、表单图片——由本进程的公开端处理函数事先生成），
 *     响应头照线上透传；然后跑沙箱镜像里的测量脚本（sandbox/cloudflare-executor/measure/runner.mjs），读回坐标，销毁沙箱。
 *   - 测量脚本自己再关一遍浏览器层出口（请求拦截、WebSocket 关闭、域名解析全失败、死代理、WebRTC 禁非代理 UDP、关预取 / 预连接），见 runner.mjs。
 * 时间：一次测量一个总预算（MEASURE_TIMEOUT_MS，缺省 45 秒），沙箱里每一步按剩余预算等；命令超时再加 15 秒兜底。
 * 名额：全集群同时最多 MEASURE_CONCURRENCY（缺省 2）个测量——独立租约（publish_locks 一个名额一行：占用插行、释放删行、带到期时间，持有者崩了到期自动失效），
 *   拿不到立即退回（调用方推迟重排，不占调度名额）；先拿名额再准备资源包。
 * 出口自检：离线沙箱的出口每 24 小时至少自检一次（measure-probe.ts），最近一次没通过或过期又补测不过时拒绝测量（MeasureUnavailable，原因写进状态）。
 * 失败分类：MeasureUnavailable（执行服务没开通 / 不支持离线沙箱 / 镜像里没有浏览器——部署问题，不重试）、MeasureFailed（超时 / 崩溃——调用方计入连续失败）。
 * 测试替身：_setBlockMeasurerForTests。
 */
import { randomUUID } from "node:crypto";
import { log } from "../log";

export const MEASURE_WIDTHS = { PC: 1440, MOBILE: 375 } as const;
export type MeasureDevice = keyof typeof MEASURE_WIDTHS;
export type MeasuredBlock = { id: string; yStart: number; yEnd: number };
export type Measurement = { width: number; height: number; stable: boolean; blocks: MeasuredBlock[] };
export type MeasureResult = Record<MeasureDevice, Measurement>;
/** 资源包里的一项：按「源 + 路径」匹配（查询串不参与） */
export type MeasureResource = { url: string; status: number; headers: Record<string, string>; body: Uint8Array };
export type MeasureInput = { pageUrl: string; lang?: string; resources: MeasureResource[] };

/** 量不了：部署 / 配置问题（执行服务没开通、不支持离线沙箱、镜像里没有浏览器），调用方记 measure_unavailable，不重试 */
export class MeasureUnavailable extends Error {
  code = "measure_unavailable";
  constructor(detail: string) {
    super(`量不了区块坐标：${detail.slice(0, 300)}。区块坐标在执行服务的离线沙箱里量（Cloudflare 桥接 Worker 的 MeasureSandbox；本机开发用本地执行器），见 docs/DEPLOY.md「区块坐标测量」。`);
    this.name = "MeasureUnavailable";
  }
}
/** 这次没量成（超时 / 崩溃）：调用方计入连续失败，退避重试，连续多次才落最终结论 */
export class MeasureFailed extends Error {
  code: "measure_timeout" | "measure_crash";
  constructor(code: "measure_timeout" | "measure_crash", detail: string) {
    super(`区块坐标测量${code === "measure_timeout" ? "超时" : "失败"}：${detail.slice(0, 300)}`);
    this.name = "MeasureFailed";
    this.code = code;
  }
}
/** 全集群的测量名额满了：调用方推迟重排 */
export class MeasureBusy extends Error {
  constructor() {
    super("区块坐标测量的名额满了，稍后再量");
    this.name = "MeasureBusy";
  }
}

const envInt = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
};
/** 测量脚本在离线沙箱里的位置（MeasureSandbox 镜像 Dockerfile.measure 里固定在这里；本地执行器的离线会话用同一个镜像） */
export const measureRunnerPath = () => process.env.KUMI_MEASURE_RUNNER || "/opt/kumi-measure/runner.mjs";

type Measurer = (input: MeasureInput) => Promise<MeasureResult>;
let override: Measurer | null = null;
/** 测试用：换掉测量（null 恢复真实的离线沙箱） */
export function _setBlockMeasurerForTests(fn: Measurer | null): void {
  override = fn;
}

/**
 * 量成品在 PC 与手机两个宽度下每个 [data-pt-block] 的纵坐标（在执行服务的离线沙箱里）。
 * 顺序：出口自检新鲜且通过 → 拿到名额 → 才准备资源包（prepare：编译产物、生成表单资源，花时间）→ 沙箱里量 → 放名额。
 */
export async function measureBlocks(prepare: () => Promise<MeasureInput>): Promise<MeasureResult> {
  if (override) return override(await prepare());
  const { requireFreshProbe } = await import("./measure-probe.ts");
  await requireFreshProbe();
  const budget = envInt("MEASURE_TIMEOUT_MS", 45_000);
  const release = await acquireMeasureLease(envInt("MEASURE_CONCURRENCY", 2), budget + 60_000);
  if (!release) throw new MeasureBusy();
  try {
    return await inSandbox(await prepare(), budget);
  } finally {
    await release();
  }
}

/**
 * 测量名额：独立租约。名额 i 一行（publish_locks 的 lp-measure:<i>），占用 = 先删掉已到期的那一行再插入（撞主键 = 别人持有），
 * 释放 = 按持有者删掉这一行；持有者崩了，到期（ttl）自动失效。全部名额被占时返回 null。
 */
export async function acquireMeasureLease(slots: number, ttlMs: number): Promise<(() => Promise<void>) | null> {
  const { LessThan } = await import("typeorm");
  const { repo, isUniqueViolation } = await import("../db/data-source.ts");
  const { PublishLocks } = await import("../db/entities.ts");
  const holder = randomUUID();
  for (let i = 0; i < slots; i++) {
    const lockKey = `lp-measure:${i}`;
    const t = Date.now();
    await repo(PublishLocks).delete({ lockKey, expiresAt: LessThan(t) });
    try {
      await repo(PublishLocks).insert({ lockKey, holder, expiresAt: t + ttlMs });
    } catch (e) {
      if (isUniqueViolation(e)) continue;
      throw e;
    }
    return async () => {
      await repo(PublishLocks)
        .delete({ lockKey, holder })
        .then(() => undefined)
        .catch((err) => log.warn("[landing-pages] 释放测量名额失败（到期自动失效）", { err: err instanceof Error ? err.message : String(err) }));
    };
  }
  return null;
}

async function inSandbox(input: MeasureInput, budget: number): Promise<MeasureResult> {
  const { platformSandbox } = await import("../engine/sandbox.ts");
  const s = platformSandbox();
  if (!s) throw new MeasureUnavailable("平台还没有开通执行服务");
  const { openSandboxEnv } = await import("../engine/sandbox-env.ts");
  const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
  let env: Awaited<ReturnType<typeof openSandboxEnv>>;
  try {
    env = await openSandboxEnv({ baseUrl: s.url, token: s.token, key: `measure/${randomUUID()}`, offline: true });
  } catch (e) {
    const err = e as { status?: number; message?: string };
    if (err.status === 501 || err.status === 401) throw new MeasureUnavailable(err.message ?? String(e));
    throw new MeasureFailed("measure_crash", err.message ?? String(e));
  }
  try {
    const bundle = {
      v: 1,
      pageUrl: input.pageUrl,
      ...(input.lang ? { lang: input.lang } : {}),
      budgetMs: budget,
      rendererHeapMb: envInt("MEASURE_RENDERER_HEAP_MB", 512),
      widths: MEASURE_WIDTHS,
      resources: input.resources.map((r) => ({ url: r.url, status: r.status, headers: r.headers, body: Buffer.from(r.body).toString("base64") })),
    };
    const w = await env.writeFile("bundle.json", JSON.stringify(bundle), BACKGROUND_CONTEXT);
    if (!w.ok) throw new MeasureFailed("measure_crash", `写资源包失败：${w.error.message}`);
    const { captureExec } = await import("../engine/sandbox-env.ts");
    const argv = ["node", `--max-old-space-size=${envInt("MEASURE_NODE_HEAP_MB", 256)}`, measureRunnerPath(), "bundle.json"];
    const r = await captureExec(env, argv, { timeout: Math.ceil(budget / 1000) + 15, maxBytes: 256 * 1024, maxLines: 2000 }, BACKGROUND_CONTEXT);
    if (!r.ok) {
      if (r.error.code === "timeout") throw new MeasureFailed("measure_timeout", r.error.message);
      if (r.error.code === "spawn_error") throw new MeasureUnavailable(`起不来测量脚本：${r.error.message}`);
      throw new MeasureFailed("measure_crash", r.error.message);
    }
    const line = r.value.output.split("\n").reverse().find((l) => l.startsWith("KUMI_MEASURE_RESULT "));
    // 没有结果、退出码 127：沙箱里没有 node 或测量脚本（镜像不对）——部署问题
    if (!line && r.value.exitCode === 127) throw new MeasureUnavailable(`沙箱里起不来测量脚本（退出码 127）：${r.value.output.slice(-200)}`);
    if (!line) throw new MeasureFailed("measure_crash", `测量脚本没有给结果（退出码 ${r.value.exitCode}）：${r.value.output.slice(-300)}`);
    let res: { ok: boolean; code?: string; message?: string; result?: MeasureResult };
    try {
      res = JSON.parse(line.slice("KUMI_MEASURE_RESULT ".length));
    } catch {
      throw new MeasureFailed("measure_crash", "测量结果不是 JSON");
    }
    if (res.ok && res.result) return sanitize(res.result);
    if (res.code === "unavailable") throw new MeasureUnavailable(res.message ?? "沙箱里没有可用的 Chromium");
    if (res.code === "timeout") throw new MeasureFailed("measure_timeout", res.message ?? "");
    throw new MeasureFailed("measure_crash", `${res.code ?? "crash"}：${res.message ?? ""}`);
  } finally {
    await env.close({ destroy: true }).catch((e) => log.warn("[landing-pages] 销毁测量沙箱失败（执行服务按空闲回收兜底）", { err: e instanceof Error ? e.message : String(e) }));
  }
}

/** 沙箱回来的数据当不可信输入：只留合法的块（id 格式、整数坐标、去重保留第一个、截到 ≥ 0） */
function sanitize(r: MeasureResult): MeasureResult {
  const one = (m: Partial<Measurement> | undefined, width: number): Measurement => {
    const seen = new Set<string>();
    const blocks: MeasuredBlock[] = [];
    for (const b of Array.isArray(m?.blocks) ? m!.blocks : []) {
      if (!b || typeof b.id !== "string" || !/^[a-z][a-z0-9_-]{1,31}$/.test(b.id) || seen.has(b.id)) continue;
      const yStart = Math.max(0, Math.round(Number(b.yStart)));
      const yEnd = Math.max(0, Math.round(Number(b.yEnd)));
      if (!Number.isFinite(yStart) || !Number.isFinite(yEnd) || yEnd - yStart < 1 || yEnd > 1_000_000) continue;
      seen.add(b.id);
      blocks.push({ id: b.id, yStart, yEnd });
    }
    return { width, height: Math.min(1_000_000, Math.max(0, Math.round(Number(m?.height) || 0))), stable: m?.stable === true, blocks: blocks.slice(0, 500) };
  };
  return { PC: one(r.PC, MEASURE_WIDTHS.PC), MOBILE: one(r.MOBILE, MEASURE_WIDTHS.MOBILE) };
}
