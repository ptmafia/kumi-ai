// 计费走查（scripts/billing-walkthrough.mjs）用的服务启动器：在同一个进程里先装好走查需要的几样东西，再加载真正的服务（server/index.ts，
// --production 时前端用 dist/client 的生产构建）。不改产品代码、不加只给走查用的环境变量。
//   1. 出站记录：所有 TCP 连接（fetch / http / tls 最终都走 net.Socket#connect）记下目标；不是本机的一律改连 127.0.0.1:9（拒绝），
//      走查结束时断言列表里只有本机地址——Kumi 模型的上游、Stripe（打桩）、邮件都不能出网；
//   2. Kumi 模型的上游换成走查里的假上游（kumi-catalog 的 _setUpstreamBaseUrlForTests）；平台 Key 是走查给的假值；
//   3. 一个只监听 127.0.0.1 的控制端口（WALK_CTL_PORT）：走查用它做「测试里才做的事」——把余额调到只剩 5 积分、推进试用到期、
//      跑一次 billingTick、推进执行服务的计时钟、查库断言、运行中给 PLATFORM_ADMIN_USER_IDS 填上刚注册的平台管理员（相当于配置后重启）。
// 用法：由走查 spawn：node --import tsx scripts/billing-walk-server.ts --production（环境变量由走查给）
import net from "node:net";
import { createServer } from "node:http";

const LOCAL = new Set(["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"]);
const outbound: { host: string; port: number; blocked: boolean }[] = [];
const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: any[]) {
  const a0 = args[0];
  let opts: any = null;
  if (Array.isArray(a0)) opts = a0[0];
  else if (a0 && typeof a0 === "object") opts = a0;
  else if (typeof a0 === "number" || (typeof a0 === "string" && /^\d+$/.test(a0))) opts = { port: Number(a0), host: typeof args[1] === "string" ? args[1] : "localhost" };
  if (opts && !opts.path) {
    const host = String(opts.host ?? "localhost");
    const blocked = !LOCAL.has(host);
    outbound.push({ host, port: Number(opts.port), blocked });
    if (blocked) {
      const swapped = { ...opts, host: "127.0.0.1", port: 9 };
      if (Array.isArray(a0)) args[0] = [swapped, ...a0.slice(1)];
      else if (typeof a0 === "object") args[0] = swapped;
      else args.splice(0, 2, 9, "127.0.0.1");
    }
  }
  return (origConnect as any).apply(this, args);
} as any;

const upstream = process.env.WALK_UPSTREAM_BASE;
if (!upstream) throw new Error("缺 WALK_UPSTREAM_BASE");
const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
for (const u of ["deepseek", "dashscope", "moonshot", "openrouter", "anthropic", "openai"] as const) _setUpstreamBaseUrlForTests(u, upstream);

// 真正的服务（读环境变量、迁移、开端口）
await import("../server/index.ts");

const { repo, getDataSource } = await import("../server/db/data-source.ts");
const { BillingSubscriptions } = await import("../server/db/entities.ts");
const { billingTick } = await import("../server/billing/tick.ts");
const { clawbackCredits, balanceView } = await import("../server/billing/credits.ts");
const { invalidateEntitlements } = await import("../server/billing/subscriptions.ts");
const sm = await import("../server/billing/sandbox-meter.ts");

let sandboxClock: number | null = null;
type Op = Record<string, any>;
const ops: Record<string, (b: Op) => Promise<unknown>> = {
  /** 运行中改环境变量（只用于 PLATFORM_ADMIN_USER_IDS：服务每次请求现读） */
  async env(b) {
    for (const [k, v] of Object.entries(b.vars ?? {})) process.env[k] = String(v);
    return { ok: true };
  },
  /** 把可用积分调到 credits（用平台管理员「扣回积分」同一个函数，账本有记录） */
  async setAvailable(b) {
    const v = await balanceView(b.workspaceId);
    if (v.available > b.credits) await clawbackCredits(b.workspaceId, v.available - b.credits, { reason: "走查：模拟本月快用完", by: "walkthrough" });
    return balanceView(b.workspaceId);
  },
  /** 试用还剩多久结束（毫秒，可为负）：相当于测试时钟推到第 N 天 */
  async trialEndsIn(b) {
    await repo(BillingSubscriptions).update({ workspaceId: b.workspaceId }, { trialEndsAt: Date.now() + Number(b.ms) });
    invalidateEntitlements(b.workspaceId);
    return { ok: true };
  },
  async tick(b) {
    return billingTick(b.now ?? Date.now());
  },
  /** 执行服务计时钟：固定在 at（毫秒，按自然分钟对齐）；null 恢复真实时钟 */
  async sandboxClock(b) {
    sandboxClock = b.at ?? null;
    sm._setSandboxMeterClockForTests(sandboxClock === null ? undefined : () => sandboxClock!);
    return { ok: true };
  },
  /** 结束这个会话的执行服务计时（与删除会话时同一个入口），记最后一段 */
  async sandboxClose(b) {
    await sm.sandboxMeter.closeKey(b.workspaceId, b.key);
    return { ok: true };
  },
  /** 只读查询（断言用） */
  async query(b) {
    if (!/^\s*select\b/i.test(String(b.sql))) throw new Error("只允许 SELECT");
    return getDataSource().query(b.sql, b.params ?? []);
  },
  async outbound() {
    return outbound;
  },
};

const ctl = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", async () => {
    try {
      const b = raw ? JSON.parse(raw) : {};
      const fn = ops[String(req.url).replace(/^\//, "")];
      if (!fn) throw new Error("没有这个操作 " + req.url);
      const out = await fn(b);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out ?? null));
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error).stack ?? e) }));
    }
  });
});
ctl.listen(Number(process.env.WALK_CTL_PORT), "127.0.0.1");
