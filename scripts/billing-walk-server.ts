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
for (const u of ["deepseek", "openrouter", "anthropic", "openai"] as const) _setUpstreamBaseUrlForTests(u, upstream);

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
  /**
   * 定价透明走查（scripts/pricing-walkthrough.mjs）：把工作空间设成某个套餐的正常订阅，周期从 periodStart 起一个月，
   * 余额按新套餐整月重发（已用清零、提醒清零）。直接改表——相当于测试里种数据，不经付款
   */
  async setSubscription(b) {
    const { CreditBalances } = await import("../server/db/entities.ts");
    const { planDef } = await import("../shared/billing/plans.ts");
    const { addMonths } = await import("../server/billing/credits.ts");
    const def = planDef(b.plan);
    const start = Number(b.periodStart);
    const end = addMonths(start, 1);
    await repo(BillingSubscriptions).update(
      { workspaceId: b.workspaceId },
      {
        plan: b.plan, planVersion: def.version, status: b.status ?? "active", interval: b.interval ?? (b.plan === "free" ? "none" : "month"), currency: "USD",
        seats: b.seats ?? def.entitlements.editorSeatsIncluded ?? 1, price: b.price ? JSON.stringify(b.price) : null, periodStart: start, periodEnd: b.plan === "free" ? null : end,
        trialEndsAt: null, cancelAt: null, scheduled: null, channel: b.channel ?? (b.plan === "free" ? "none" : "stripe"),
        paymentMethod: b.paymentMethod ? JSON.stringify(b.paymentMethod) : null, pastDueSince: null, freeMailTrial: 0, updatedAt: Date.now(),
      },
    );
    invalidateEntitlements(b.workspaceId);
    // 工作空间「建了一阵子」：预测按近 7 天算（新建不满 7 天时按实际天数）
    const { Workspaces } = await import("../server/db/entities.ts");
    if (b.createdAt || b.name) await repo(Workspaces).update({ id: b.workspaceId }, { ...(b.createdAt ? { createdAt: Number(b.createdAt) } : {}), ...(b.name ? { name: String(b.name) } : {}) });
    const monthly = (def.entitlements.monthlyCredits ?? 0) * 1000;
    await repo(CreditBalances).update(
      { workspaceId: b.workspaceId },
      { periodStart: start, periodEnd: end, monthly, included: monthly, purchased: 0, usedThisPeriod: 0, overdraftLimit: Math.max(Math.ceil(monthly * 0.1), 200_000), notified: "{}", updatedAt: Date.now() },
    );
    return balanceView(b.workspaceId);
  },
  /** 种用量：每条 { at, source, credits, userId } 写一条 usage_events 并按同样的积分扣余额（与真实计量一致） */
  async seedUsage(b) {
    const { UsageEvents } = await import("../server/db/entities.ts");
    const { deduct } = await import("../server/billing/credits.ts");
    let i = 0;
    for (const e of b.events as { at: number; source: string; credits: number; userId: string }[]) {
      const id = `ue_walk_${Date.now()}_${i++}`;
      const sandbox = e.source === "sandbox";
      await repo(UsageEvents).insert({
        id, workspaceId: b.workspaceId, at: e.at, userId: e.userId, source: e.source, sourceRef: null, runId: null, agentId: null, kind: sandbox ? "sandbox" : "model",
        providerId: sandbox ? null : "kumi", model: sandbox ? null : "deepseek-flash", managed: 1, inputTokens: sandbox ? 0 : 12_000, cacheReadTokens: 0, cacheWriteTokens: 0,
        outputTokens: sandbox ? 0 : 900, minutes: sandbox ? Math.round(e.credits) : 0, costMicros: 0, credits: Math.round(e.credits * 1000),
      } as never);
      await deduct(b.workspaceId, Math.round(e.credits * 1000), { usageEventId: id, now: e.at });
    }
    return balanceView(b.workspaceId);
  },
  /** B2 走查（scripts/b2-walkthrough.mjs）：让打桩 Stripe 的下一次续费扣款失败（相当于卡被拒），之后 tick 推到期末进入逾期 */
  async failNextRenewal(b) {
    const { _fakeStripe } = await import("../server/billing/channels/stripe-fake.ts");
    const sub = await repo(BillingSubscriptions).findOneBy({ workspaceId: b.workspaceId });
    if (!sub?.subscriptionRef) throw new Error("没有打桩订阅");
    _fakeStripe.failNextRenewal(sub.subscriptionRef);
    return { ref: sub.subscriptionRef, periodEnd: Number(sub.periodEnd) };
  },
  /** B2 走查：只跑打桩 Stripe 的续费（推进到 now 的周期、扣款成功 / 失败），不跑 billingTick 的其他步骤（否则推到一个月后会顺带把逾期 30 天降级） */
  async fakeRenewals(b) {
    const { fakeStripeRenewals } = await import("../server/billing/channels/stripe-fake.ts");
    return { n: await fakeStripeRenewals(Number(b.now)) };
  },
  /** B2 走查：把逾期开始时间挪到 at（相当于时钟推到逾期第 N 天） */
  async setPastDueSince(b) {
    await repo(BillingSubscriptions).update({ workspaceId: b.workspaceId }, { pastDueSince: Number(b.at), updatedAt: Date.now() });
    invalidateEntitlements(b.workspaceId);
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
