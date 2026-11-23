/**
 * 容器生命周期（与 Workers 运行时无关，tests/cloudflare-executor-keepalive.test.ts 用假的 container 测）。
 *
 * 空闲回收怎么算（Durable Object Container API，developers.cloudflare.com/durable-objects/api/container/）：
 *   - setInactivityTimeout(ms) 决定「Durable Object 不再活动之后，容器还留多久」；没设时平台在 DO 不活动后很快就停掉容器。
 *   - 每个 DO 实例要自己设；DO 重启（重新部署、被驱逐后再唤醒、迁移）后的新实例「不带」之前的设置。
 *   - DO 在回收时限内收到新请求，容器继续跑——所以续期 = 让 DO 收到一次请求 + 确认这个实例设过回收时长。
 *
 * 2026-10-15 稳定性 P1-2（预览开着约 2 分钟就被回收）的根因就在这里：旧代码只在自己 start 容器的那一刻设一次，
 * 并且 `.catch(() => {})` 吞掉失败——刚 start 时容器往往还没就绪，设置被拒也没人知道；DO 重启后容器还在跑，
 * 不会再进 start 分支，也就再也不设。两种情况下实际生效的都是平台默认（DO 不活动后很快回收，实测约 2 分钟），
 * 而不是注释里写的 10 分钟。现在：每次接触容器都检查这个实例设过没有，没设（或上次失败）就设，失败记日志、下次重试。
 */

/** 无操作多久回收（与 server/billing/sandbox-meter.ts 的 SANDBOX_METER_IDLE_MS 一致；改了两边一起改） */
export const INACTIVITY_MS = 10 * 60_000;

export class ContainerControl {
  #get;
  #ms;
  #log;
  #applied = false;

  /**
   * @param {() => any} getContainer 返回 this.ctx.container（可能为 undefined：没配 containers 绑定）
   * @param {{ inactivityMs?: number; log?: { error(...a: unknown[]): void } }} [o]
   */
  #internet;
  /**
   * @param {() => any} getContainer
   * @param {{ inactivityMs?: number; log?: { error(...a: unknown[]): void }; internet?: boolean }} [o] internet：容器能不能出网（缺省能；离线沙箱 MeasureSandbox 传 false）
   */
  constructor(getContainer, o = {}) {
    this.#get = getContainer;
    this.#ms = o.inactivityMs ?? INACTIVITY_MS;
    this.#log = o.log ?? console;
    this.#internet = o.internet ?? true;
  }

  /** 这个 DO 实例是否已经成功设过空闲回收时长 */
  get timeoutApplied() {
    return this.#applied;
  }

  /** 容器在跑、这个实例还没成功设过回收时长时设一次；失败记日志，下次再试（不抛：不影响命令本身） */
  async applyTimeout() {
    const c = this.#get();
    if (!c || !c.running || this.#applied) return this.#applied;
    try {
      await c.setInactivityTimeout(this.#ms);
      this.#applied = true;
    } catch (e) {
      this.#log.error("设置容器空闲回收时长失败，下次接触容器时重试", String(e?.message || e));
    }
    return this.#applied;
  }

  /** 命令、文件、预览要用容器：没在跑就 start，然后确保回收时长已设 */
  async ensureRunning() {
    const c = this.#get();
    if (!c) throw new Error("容器绑定没有配置（wrangler.jsonc 的 containers）");
    if (!c.running) {
      c.start({ enableInternet: this.#internet });
      // 新容器：之前的设置属于旧容器，重新设
      this.#applied = false;
    }
    await this.applyTimeout();
    return c;
  }

  /**
   * 续期：容器在跑 → 这次请求本身让 DO 保持活动，并确保回收时长已设，回 alive；
   * 容器不在（已回收、从没起过）→ gone，**不 start**（回收后拉起的是空容器，只会白白占资源）。
   */
  async keepalive() {
    const c = this.#get();
    if (!c || !c.running) return { status: "gone", timeoutApplied: false };
    const timeoutApplied = await this.applyTimeout();
    return { status: "alive", timeoutApplied };
  }
}
