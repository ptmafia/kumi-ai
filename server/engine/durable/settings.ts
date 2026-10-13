// pi-durable 的 Harness 设置（迁移计划 §5.1 B2）。
//
// HarnessSettings 是 Harness 级的，pi-durable 每次解析都现读、不拷贝（getter 可用）。Kumi 一个会话一个 Harness（host.ts），
// 所以这里的设置就是「这个会话的」：wiring 每次运行前按当前 Agent 写入 compaction / retry / stream，下一次解析立即生效，
// 不用重开 Harness。
//
// Kumi 的缺省值（与 pi-durable 内置缺省不同的两项）：
//   - progress：部分输出 / 工具输出每次提交是一条 session_commits 行，缺省 100ms 对远端库太密（计划 §5.1 风险），合并间隔 250ms；
//     流式文字的第一段立即提交（首字快），之后才按间隔合批（stream-pace.ts）。
//   - contextRetentionMs 2 分钟：空闲会话的上下文读缓存保留多久（缺省 10 分钟）。宿主一个进程开很多会话，留短一点省内存；
//     2 分钟够接住「答完马上追问」。
import type { CompactionPolicy, ConversationRetryPolicy, ConversationStreamOptions, HarnessSettings, ProgressPolicy } from "@earendil-works/pi-durable";

/** 部分输出（流式文字、工具输出）合并提交的间隔：SESSION_PROGRESS_MS，缺省 250ms（每次提交是一条 session_commits 行，不宜太密） */
export const PROGRESS_MS = Math.max(50, Number(process.env.SESSION_PROGRESS_MS) || 250);
/**
 * 流式文字：第一段立即提交（首字不等满一个间隔），之后按 PROGRESS_MS 合批——partialIntervalMs 设 0，节拍由宿主交给 Harness 的
 * Models 上的 pacedModels（stream-pace.ts）控制。工具输出仍由 pi-durable 按 outputIntervalMs 合并。
 */
export const KUMI_PROGRESS_POLICY: ProgressPolicy = { partialIntervalMs: 0, outputIntervalMs: PROGRESS_MS };
export const KUMI_CONTEXT_RETENTION_MS = 120_000;

/** 会话设置里 Kumi 会改的部分；不填的字段用上面的缺省或 pi-durable 内置缺省 */
export type KumiSettingsState = {
  compaction?: Partial<CompactionPolicy>;
  retry?: Partial<ConversationRetryPolicy>;
  stream?: ConversationStreamOptions;
  progress?: Partial<ProgressPolicy>;
  contextRetentionMs?: number;
};

/** 按 source() 现读的 HarnessSettings（全部是 getter，同步） */
export function kumiHarnessSettings(source: () => KumiSettingsState = () => ({})): HarnessSettings {
  return {
    get compaction() {
      return source().compaction;
    },
    get retry() {
      return source().retry;
    },
    get stream() {
      return source().stream;
    },
    get progress() {
      return { ...KUMI_PROGRESS_POLICY, ...source().progress };
    },
    get contextRetentionMs() {
      return source().contextRetentionMs ?? KUMI_CONTEXT_RETENTION_MS;
    },
    // 与旧 harness 一致：一轮里的工具按顺序执行（审批卡一张一张出、写操作不并发）；单个工具可用 executionMode 另说
    toolExecution: "sequential",
  };
}

/** 一个会话的可变设置：settings 交给 Harness.open，之后 set 的改动在下一次解析时生效 */
export class SessionSettings {
  private state: KumiSettingsState;
  readonly settings: HarnessSettings;

  constructor(initial: KumiSettingsState = {}) {
    this.state = { ...initial };
    this.settings = kumiHarnessSettings(() => this.state);
  }

  /** 合并改动：给出的字段整体替换，undefined 的字段清掉（回到缺省） */
  set(patch: KumiSettingsState): void {
    const next: KumiSettingsState = { ...this.state };
    for (const [k, v] of Object.entries(patch) as [keyof KumiSettingsState, unknown][]) {
      if (v === undefined) delete next[k];
      else (next as Record<string, unknown>)[k] = v;
    }
    this.state = next;
  }

  get current(): Readonly<KumiSettingsState> {
    return this.state;
  }
}
