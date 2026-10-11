// 每小时一次的 billingTick（计划 §0.2 第 3 条；设计 6.6；B5，B10 追加风控步骤）。每一步都是条件更新，多实例安全。
// B0：步骤登记表是真的（B5 / B10 各自 registerBillingStep），定时器与内置步骤由 B5 实现。
const steps = new Map<string, (now: number) => Promise<number>>();

/** 登记一个步骤：返回这一步做了几次状态迁移。同名覆盖（热重载、测试重复登记） */
export function registerBillingStep(name: string, fn: (now: number) => Promise<number>): void {
  steps.set(name, fn);
}

/** 依次跑所有步骤；某一步失败不影响其他步骤（B5 补日志） */
export async function billingTick(now: number = Date.now()): Promise<{ transitions: number }> {
  let transitions = 0;
  for (const fn of steps.values()) {
    try {
      transitions += await fn(now);
    } catch {
      // B5：log.warn
    }
  }
  return { transitions };
}

/** 启动每小时一次的检查，返回停止函数（B5 实现；server/index.ts 与 startRetention() 并列） */
export function startBillingTick(): () => void {
  return () => {};
}
