// 进程内的限流 / 失败计数表（稳定性审查 M25）：API Key 每分钟请求数、登录按 IP / 邮箱、改密码按账号、起草按人 / 工作空间、应用调用按应用与用户……
// 以前各自一个 Map，有的从不删、有的只靠一个 5 分钟的定时器，键（IP、邮箱、Key）随来访者无限增长。统一用 ExpiringMap：
//   - 每条记录按 expiresAt(v) 判断过期：取的时候过期就当不存在并删掉；
//   - 所有表登记在一处，一个 unref 的定时器每分钟清扫一次过期项（不阻止进程退出）；
//   - 上限保护：条数超过 max（缺省 RATE_TABLE_MAX_KEYS = 100000）时先清过期项，仍超就按插入顺序丢最老的（最老的窗口最先到期）。
// 多实例时每个实例各算各的（与原来一致）。
export const RATE_TABLE_SWEEP_MS = 60_000;
export const RATE_TABLE_MAX_KEYS = 100_000;

const tables = new Set<ExpiringMap<unknown>>();
let timer: ReturnType<typeof setInterval> | undefined;

export class ExpiringMap<V> {
  private readonly m = new Map<string, V>();
  private readonly max: number;
  constructor(
    private readonly expiresAt: (v: V) => number,
    opts: { max?: number; clock?: () => number } = {},
  ) {
    this.max = Math.max(1, opts.max ?? RATE_TABLE_MAX_KEYS);
    this.clock = opts.clock ?? (() => Date.now());
    tables.add(this as ExpiringMap<unknown>);
    if (!timer) {
      timer = setInterval(sweepRateTables, RATE_TABLE_SWEEP_MS);
      timer.unref();
    }
  }
  private readonly clock: () => number;
  /** 未过期的记录；过期的删掉并返回 undefined */
  get(key: string): V | undefined {
    const v = this.m.get(key);
    if (v === undefined) return undefined;
    if (this.expiresAt(v) <= this.clock()) {
      this.m.delete(key);
      return undefined;
    }
    return v;
  }
  set(key: string, v: V): void {
    this.m.delete(key);
    this.m.set(key, v);
    if (this.m.size > this.max) {
      this.sweep();
      for (const k of this.m.keys()) {
        if (this.m.size <= this.max) break;
        this.m.delete(k);
      }
    }
  }
  delete(key: string): void {
    this.m.delete(key);
  }
  clear(): void {
    this.m.clear();
  }
  /** 删掉键满足条件的记录（跨节点失效按前缀清一部分时用） */
  deleteIf(pred: (key: string) => boolean): void {
    for (const k of [...this.m.keys()]) if (pred(k)) this.m.delete(k);
  }
  get size(): number {
    return this.m.size;
  }
  /** 删掉所有已过期的记录，返回删了几条 */
  sweep(): number {
    const t = this.clock();
    let n = 0;
    for (const [k, v] of this.m)
      if (this.expiresAt(v) <= t) {
        this.m.delete(k);
        n++;
      }
    return n;
  }
}

/** 清扫所有登记的表（定时器每分钟调一次；测试可直接调） */
export function sweepRateTables(): number {
  let n = 0;
  for (const t of tables) n += t.sweep();
  return n;
}
