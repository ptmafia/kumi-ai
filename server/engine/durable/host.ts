// pi-durable 的 Harness 宿主（迁移计划 docs/superpowers/plans/2026-10-13-pi-durable-migration.md §5.1 B2）。
// 本批只提供宿主，不接 wiring、不改现有运行路径；运行批从这里接（交接见文件尾的「给运行批」）。
//
// 一个 Kumi 会话 = 一个 durable Storage = 一个 Harness（计划 §0 第 5 条）。宿主按会话打开 / 复用 / 关闭它们：
//   - 所有权：先 acquireSession（ownership.ts）拿到租约，再以租约为 fence 打开 DurableDbStorage。别人的租约还有效就拿不到
//     （SessionBusyError），保证同一会话同一时刻只有一个实例在跑。
//   - 失去所有权：心跳续租发现被接管（onLost），或任何一次提交被 fencing 拒绝（SessionFencedError，从存储的 commit 上
//     截获，也看 onReport），就关闭这个会话的 Harness——它的内存态已经落后，不能再写。
//   - 复用：同一会话的 open 返回同一个已开着的宿主会话；并发 open 合成一次。超过 maxOpen 时按最近使用顺序关掉空闲的；
//     closeIdle 关掉空闲超过 idleMs 的（有运行、有排队的不关）。重开时 harness.resume() 接着跑没跑完的（恢复）。
//   - 使用计数：use() 打开并持有（运行从 open 到结束、一次性写入从 open 到写完），release 之前 closeIfIdle / closeIdle / 驱逐
//     一律跳过；回收判空闲要 await busy()，期间会话被 open 复用（touches 变了）或被持有也不关——否则复用方随后拿到已关的会话
//     （SessionClosedError）。close() / closeAll() 是强制关闭，不看计数。
//   - 正在关闭的会话被重开：等旧会话关完（Harness 落盘、共享回放状态还回、租约释放）再建新写者，不与旧写者并存。
//   - 按需加载的工具：运行结束（run_end）、等待结束时会话空闲就 configure 回 initialTools（B4 的 initialToolSelection）；工具集没变
//     就不写。运行中途排上的 followUp 会接着用已加载的工具，到它结束再复位。运行批给了 keepLoaded 时，已加载、这次运行仍可用的
//     留着不撤（见 resetTools）。
//   - 事件：每个会话一条 watchEvents 流，经 B5 的映射器转成 Kumi 运行事件交给 onEvents（带运行号）；运行号按 run_start
//     的 inputs 找 submit 时登记的。出处文档 kumi.sources 不在这条流里（B5 D-3），另 watchDoc，变化时发 sources_used。
//     插话正文（B5 D-5）在 submit 时登记；映射一批事件前先等在途的 submit 落定，正文与运行号一定先于事件到位。
import { AgentDoc, Harness, ROOT_CONVERSATION_ID, createRegistry, watchEvents, type Registry } from "@earendil-works/pi-durable";
import type {
  AgentChange,
  AgentEvent,
  AgentEventStream,
  Conversation,
  ConversationId,
  DocumentWatch,
  EntryId,
  Extension,
  ReportInfo,
  SettledSubmissionRecord,
  Submission,
  SubmissionId,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import type { Models } from "@earendil-works/pi-ai";
import type { Context } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { repo } from "../../db/data-source.ts";
import { SessionMeta } from "../../db/entities.ts";
import type { Redactor } from "../../redact.ts";
import type { SourceRef } from "../../../shared/sources.ts";
import { acquireSession, releaseSession, takeoverSession, type LeaseOptions, type SessionLease } from "./ownership.ts";
import { DurableDbStorage, SessionFencedError, type DurableStoreAddress } from "./storage.ts";
import { createDurableEventMapper, sourcesUsedEvent, type DurableEventMapper, type KumiRunEvent } from "./events-map.ts";
import { KumiSourcesDoc, submitKumiTurn, type TurnInput, type TurnPrelude } from "./extensions.ts";
import { PROGRESS_MS, SessionSettings, type KumiSettingsState } from "./settings.ts";
import { idleWatchedModels, pacedModels, streamIdleMs } from "./stream-pace.ts";
import { KumiBranchDoc } from "./branch-doc.ts";

const cc = BACKGROUND_CONTEXT;
const warn = (what: string, e: unknown) => console.warn(`[durable-host] ${what}：` + (e instanceof Error ? e.message : String(e)));

/** 打开一个会话要的东西（运行批由工作空间 Models（B3）与 compileTools → kumiExtensions（B4）组装） */
export type SessionSetup = {
  models: Models;
  /** 装进这个会话注册表的扩展，按安装顺序 */
  extensions: Extension[];
  /** 每次运行开始时可用的工具（initialToolSelection）；不给 = 不限定、也不复位 */
  initialTools?: readonly ToolRegistration[];
  /** 新建会话时的 Agent（model、instructions、thinkingLevel…）；已有会话不改 */
  agent?: Omit<AgentChange, "tools">;
  /** 初始的会话设置（compaction / retry / stream…），之后经 session.settings.set 改 */
  settings?: KumiSettingsState;
};

export type HostCloseReason = "closed" | "idle" | "evicted" | "lost";

/** 运行之间可以留着的按需加载工具：名字 → 这次运行编译出的注册；留下后与 initialTools 合计不超过 limit */
export type KeepLoadedTools = { tools: ReadonlyMap<string, ToolRegistration>; limit: number };

/** 映射出的事件与它所属的运行 */
export type HostRunEvents = { sessionId: string; runId: string; events: KumiRunEvent[] };
export type HostRunBoundary = { sessionId: string; runId: string; type: "run_start" | "run_end"; inputs: readonly SubmissionId[] };

export type DurableHostOptions = {
  setup: (address: DurableStoreAddress) => SessionSetup | Promise<SessionSetup>;
  /** 取所有权的选项（instance / leaseMs / onLost）；缺省 instance.ts 的 sessionLeaseOptions（本进程 INSTANCE_ID） */
  lease?: (onLost: (lease: SessionLease) => void) => LeaseOptions;
  /** 同时开着的会话上限（超出时关最久没用的空闲会话），缺省 200 */
  maxOpen?: number;
  /** 空闲多久由 closeIdle 关掉，缺省 10 分钟 */
  idleMs?: number;
  /** 映射出的运行事件（按到达顺序串行调用；抛错只记日志） */
  onEvents?: (batch: HostRunEvents) => void | Promise<void>;
  /** 运行开始 / 结束（wiring 据此发 run_started / run_finished）；run_end 在本运行的事件都交出之后 */
  onRunBoundary?: (boundary: HostRunBoundary) => void | Promise<void>;
  /** 会话被关闭（含失去所有权） */
  onClosed?: (sessionId: string, reason: HostCloseReason) => void;
  /** 扩展钩子的失败（pi-durable 吞掉的） */
  onReport?: (sessionId: string, error: unknown) => void;
  /** 不是本进程 submit 的输入（重开后 resume 的）的运行号，运行批按 runs 表查；不给则沿用上一个运行号 */
  resolveRunId?: (sessionId: string, submissionId: SubmissionId) => string | undefined | Promise<string | undefined>;
  /** 工具名 → 可读标签；第二个参数是会话号（运行批：按会话当前运行的 tc.labels 取） */
  labelFor?: (toolName: string, sessionId: string) => string;
  redact?: Redactor;
  /** 按会话取脱敏函数（工作空间的密钥）；给了就优先于 redact */
  redactFor?: (address: DurableStoreAddress) => Redactor | Promise<Redactor>;
  now?: () => number;
};

export type OpenOptions = {
  /** 会话不存在时新建（写 session_meta），缺省 true */
  create?: boolean;
  /** 不论现任租约是否到期都强行接管（运维 / 明确的「接管」操作） */
  takeover?: boolean;
  /**
   * 打开后立即 harness.resume()（接着跑上次没跑完的），缺省 true。恢复批 V1：重启 / 接管时先拿到所有权、登记好这次运行
   * （钩子要按它取审批、计量、运行保护），再由调用方 HostedSession.resume()——否则钩子在运行登记之前就跑起来了。
   */
  resume?: boolean;
};

/** use() 的结果：created = 这次调用新建了宿主会话（不是复用已开着的、也不是并进别人正在进行的打开）；release 幂等 */
export type SessionUse = { session: HostedSession; created: boolean; release: () => void };

/** 别的实例持有这个会话、租约仍有效 */
export class SessionBusyError extends Error {
  readonly code = "session_busy";
  constructor(
    readonly sessionId: string,
    readonly heldBy: { ownerInstance: string; epoch: number; leaseUntil: number },
  ) {
    super(`会话 ${sessionId} 正由另一个服务实例处理，请稍后再试`);
    this.name = "SessionBusyError";
  }
}

/** 会话已被关闭（含被接管）后还在用它 */
export class SessionClosedError extends Error {
  readonly code = "session_closed";
  constructor(
    readonly sessionId: string,
    readonly reason: HostCloseReason,
  ) {
    super(reason === "lost" ? `会话 ${sessionId} 已由另一个服务实例接管` : `会话 ${sessionId} 已关闭`);
    this.name = "SessionClosedError";
  }
}

/** 一次提交（一条用户消息）：wait 等它落定，abort 撤回排队中的 / 中止已开始的 */
export interface HostedSubmission {
  readonly id: SubmissionId;
  readonly runId: string;
  /** 等提交落定；会话空闲时顺带把按需加载的工具复位后再返回 */
  wait(context?: Context): Promise<SettledSubmissionRecord>;
  /** 还在排队 → 撤回（"aborted"）；已进入运行 → 中止这次运行（"run_aborted"）；已落定 → "settled" */
  abort(context?: Context): Promise<"aborted" | "run_aborted" | "settled">;
  /** 只撤回排队中的（"aborted"）；已进入运行（"already_placed"）/ 已落定（"settled"）时什么也不做——「取消排队」用，不能顺手停掉整个运行 */
  withdraw(context?: Context): Promise<"aborted" | "already_placed" | "settled">;
}

// pi-durable 1.2 起存储出错会让 Session 失败关闭，之后的调用抛 SessionFailed（cause 是那次存储错误）：一并认出
const isFenced = (e: unknown): boolean =>
  e instanceof SessionFencedError ||
  (!!e && typeof e === "object" && ((e as { code?: unknown }).code === "session_fenced" || ((e as { name?: unknown }).name === "SessionFailed" && isFenced((e as { cause?: unknown }).cause))));

const inputText = (content: TurnInput["content"]) =>
  typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("\n");

const sameNames = (a: readonly { name: string }[], b: readonly { name: string }[]) =>
  a.length === b.length && a.every((t, i) => t.name === b[i].name);

export class HostedSession {
  readonly sessionId: string;
  readonly settings: SessionSettings;
  private closedReason: HostCloseReason | null = null;
  private closing: Promise<void> | null = null;
  lastUsedAt: number;
  /** 正在使用的个数（DurableHost.use 持有到 release）；> 0 时回收 / 驱逐 / closeIfIdle 都跳过 */
  holds = 0;
  /** 每次被 open 复用 / use 加一：回收在 await busy() 期间会话被重新拿去用就不关 */
  touches = 0;

  private stream: AgentEventStream | null = null;
  private sourcesWatch: DocumentWatch<{ items: SourceRef[] }> | null = null;
  private mapper: DurableEventMapper | null = null;
  private currentRunId = "";
  private mappingRunId: string | null = null;
  private readonly runIds = new Map<SubmissionId, string>();
  private readonly texts = new Map<SubmissionId, string>();
  private readonly inflight = new Set<Promise<unknown>>();
  /** 工具复位串行执行；wait 等它 */
  private resetChain: Promise<void> = Promise.resolve();

  /** @internal 由 DurableHost.open 构造 */
  constructor(
    private readonly host: DurableHost,
    readonly address: DurableStoreAddress,
    readonly lease: SessionLease,
    readonly harness: Harness,
    main: Conversation,
    readonly storage: DurableDbStorage,
    private readonly setup: SessionSetup,
    /** 这个会话的扩展注册表：配置变化时 install 同名扩展就地替换（计划 §3「扩展注册表热替换」） */
    readonly registry: Registry,
    settings: SessionSettings,
  ) {
    this.sessionId = address.sessionId;
    this.main = main;
    this.settings = settings;
    this.lastUsedAt = host.now();
    this.initialTools = setup.initialTools;
  }

  get closed(): HostCloseReason | null {
    return this.closedReason;
  }

  private main: Conversation;
  /**
   * 主分支：当前显示、新消息提交到的 conversation（收尾批 E1）。没有分过支时是 pi-durable 的根 conversation；编辑重发 /
   * 重新生成 / 切换分支之后是 kumi.branch 记的那条（branch-doc.ts）。事件流、出处文档、提交、中止都跟着它。
   */
  get root(): Conversation {
    return this.main;
  }

  /**
   * 从主分支的某个条目 fork 出新分支并切过去（编辑重发 / 重新生成 / 切到某条消息处）；at = null 时新建一条空的分支
   * （改的是第一条消息，前面没有可继承的历史）。fork 与 kumi.branch 的登记在同一次提交里。会话有输入在跑 / 排队时拒绝。
   */
  async forkMain(at: EntryId | null, context: Context = cc): Promise<Conversation> {
    this.assertOpen();
    if (await this.busy(false)) throw new Error("会话正在运行，请先停止或等待它结束");
    const from = this.main.id;
    const rec = await this.harness.commit(async (tx) => {
      const conv = at === null ? await tx.createConversation({ ownership: { kind: "ownerless" } }) : await tx.forkConversation(from, at, { ownership: { kind: "ownerless" } });
      const doc = await tx.doc(KumiBranchDoc);
      doc.forks.push(Number(conv.id));
      doc.current = Number(conv.id);
      return conv;
    }, context);
    const conv = await this.harness.conversation(rec.id, context);
    if (!conv) throw new Error("新分支没有建出来");
    await this.setMain(conv);
    return conv;
  }

  /** 切到一条已有的分支（conversation）当主分支，登记进 kumi.branch。会话有输入在跑 / 排队时拒绝。 */
  async switchMain(conversationId: ConversationId, context: Context = cc): Promise<Conversation> {
    this.assertOpen();
    if (String(conversationId) === String(this.main.id)) return this.main;
    if (await this.busy(false)) throw new Error("会话正在运行，请先停止或等待它结束");
    const conv = await this.harness.conversation(conversationId, context);
    if (!conv) throw new Error("分支不存在");
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(KumiBranchDoc);
      doc.current = String(conversationId) === String(ROOT_CONVERSATION_ID) ? 0 : Number(conversationId);
    }, context);
    await this.setMain(conv);
    return conv;
  }

  /** 换主分支：停掉旧主分支的事件流与出处文档的跟随，在新的上面重接 */
  private async setMain(conv: Conversation): Promise<void> {
    try {
      await this.stream?.stop();
      await this.sourcesWatch?.stop();
    } catch (e) {
      warn("停事件流失败", e);
    }
    this.stream = null;
    this.sourcesWatch = null;
    this.main = conv;
    this.currentRunId = "";
    await this.attach();
    void this.resetTools();
  }

  /** @internal 接上事件流与出处文档 */
  async attach(): Promise<void> {
    const o = this.host.options;
    const redact = o.redactFor ? await o.redactFor(this.address) : o.redact;
    this.mapper = createDurableEventMapper({
      runId: () => this.mappingRunId ?? this.currentRunId,
      labelFor: o.labelFor ? (name) => o.labelFor!(name, this.sessionId) : undefined,
      redact,
      queuedText: (id) => this.texts.get(id),
    });
    const stream = await watchEvents(this.harness, this.root.id, cc);
    this.stream = stream;
    this.mapper.attach(stream.snapshot);
    const running = stream.snapshot.run?.inputs;
    if (running?.length) {
      // 重开时有没跑完的运行（resume 会接着跑）：它的运行号
      await this.resolveMissing([{ type: "run_start", inputs: running }]);
      this.currentRunId = this.runIds.get(running[0]) ?? "";
    }
    stream.start((events) => this.onEvents(events));

    // 出处文档：确保存在（不存在时 watchDoc 返回 undefined），以当前值为基线，之后有内容的变化发 sources_used
    await this.root.commit(async (tx) => void (await tx.doc(KumiSourcesDoc, this.root.id)), cc);
    const watch = await this.harness.watchDoc(KumiSourcesDoc, this.root.id, cc);
    if (watch) {
      this.sourcesWatch = watch;
      let last = JSON.stringify(watch.value?.items ?? []);
      watch.start(async (value) => {
        const items = (value?.items ?? []) as SourceRef[];
        const key = JSON.stringify(items);
        if (key === last) return;
        last = key;
        if (items.length) await this.deliver([sourcesUsedEvent(items)]);
      });
    }
  }

  private async deliver(events: KumiRunEvent[], runId = this.currentRunId): Promise<void> {
    if (!events.length || !this.host.options.onEvents) return;
    try {
      await this.host.options.onEvents({ sessionId: this.sessionId, runId, events });
    } catch (e) {
      warn("onEvents 出错", e);
    }
  }

  private async boundary(type: HostRunBoundary["type"], inputs: readonly SubmissionId[]): Promise<void> {
    if (!this.host.options.onRunBoundary) return;
    try {
      await this.host.options.onRunBoundary({ sessionId: this.sessionId, runId: this.currentRunId, type, inputs });
    } catch (e) {
      warn("onRunBoundary 出错", e);
    }
  }

  /** 等在途的 submit 落定（运行号、插话正文登记完） */
  private async settleInflight(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  /** 不是本进程 submit 的输入（重开后 resume 接着跑的）：向 resolveRunId 要运行号 */
  private async resolveMissing(events: readonly AgentEvent[]): Promise<void> {
    const resolve = this.host.options.resolveRunId;
    if (!resolve) return;
    const ids = new Set<SubmissionId>();
    for (const e of events) {
      if (e.type === "run_start") e.inputs.forEach((id) => ids.add(id));
      if (e.type === "submission" && e.record.type === "input") ids.add(e.record.id);
    }
    for (const id of ids) {
      if (this.runIds.has(id)) continue;
      try {
        const runId = await resolve(this.sessionId, id);
        if (runId) this.runIds.set(id, runId);
      } catch (e) {
        warn("查运行号失败", e);
      }
    }
  }

  private needsLookup(e: AgentEvent): boolean {
    if (e.type === "run_start") return e.inputs.some((id) => !this.runIds.has(id));
    if (e.type === "submission") return e.record.type === "input" && !this.runIds.has(e.record.id);
    if (e.type === "inbox_update") return e.items.some((q) => !this.texts.has(q.id));
    if (e.type === "snapshot") return e.inbox.some((q) => !this.texts.has(q.id));
    return false;
  }

  /**
   * 一批事件逐个映射，按发生时的运行号归属（一批里可能跨运行边界）。
   * 用户消息按放置它的提交（同批的 submission placed，record.entry = 条目号）归到那次提交的运行号：开启新运行的输入
   * 条目排在上一次的 run_end / 这一次的 run_start 前面（followUp 甚至排在上一次运行的最后一个 turn_end 前面），
   * 这些事件先压住，等那次运行的 run_start 边界发出之后再交出；同批里没有 run_start（steer 并进当前运行）就在批末交出。
   */
  private async onEvents(events: readonly AgentEvent[]): Promise<void> {
    const mapper = this.mapper!;
    if (events.some((e) => this.needsLookup(e))) {
      await this.settleInflight();
      await this.resolveMissing(events);
    }
    const placedBy = new Map<unknown, SubmissionId>();
    for (const e of events) if (e.type === "submission" && e.record.type === "input" && e.record.entry !== undefined) placedBy.set(e.record.entry, e.record.id);
    const held = new Map<string, KumiRunEvent[]>();
    let pending: KumiRunEvent[] = [];
    const flush = async () => {
      const out = pending;
      pending = [];
      await this.deliver(out);
    };
    for (const e of events) {
      if (e.type === "run_start") {
        await flush();
        this.currentRunId = this.runIds.get(e.inputs[0]) ?? this.currentRunId;
        await this.boundary("run_start", e.inputs);
        const early = held.get(this.currentRunId);
        held.delete(this.currentRunId);
        if (early) pending.push(...early);
      }
      const owner = e.type === "message_end" && e.entry.kind === "pi.user" ? placedBy.get(e.entry.id) : undefined;
      const ownerRun = owner !== undefined ? this.runIds.get(owner) : undefined;
      this.mappingRunId = ownerRun ?? null; // message_saved.runId 也按归属的运行号
      const out = mapper.map([e]);
      this.mappingRunId = null;
      if (ownerRun !== undefined && ownerRun !== this.currentRunId) held.set(ownerRun, [...(held.get(ownerRun) ?? []), ...out]);
      else pending.push(...out);
      if (e.type === "run_end") {
        pending.push(...mapper.flush());
        await flush();
        await this.boundary("run_end", e.inputs);
        void this.resetTools();
      }
      if (e.type === "snapshot" && !e.run) void this.resetTools(); // 溢出时 run_end 可能被快照替换
    }
    await flush();
    for (const [runId, out] of held) await this.deliver(out, runId);
  }

  private initialTools: readonly ToolRegistration[] | undefined;
  private keepLoaded: KeepLoadedTools | undefined;

  /**
   * 换掉「每次运行开始时可用的工具」（运行批：每次运行按这次编译出的工具重算）；下一次复位生效。
   * keep：已按需加载、这次运行仍然可用的工具可以留着（不复位），见 resetTools。
   */
  setInitialTools(tools: readonly ToolRegistration[] | undefined, keep?: KeepLoadedTools): void {
    this.initialTools = tools;
    this.keepLoaded = keep;
  }

  /**
   * 会话没有在跑、没有排队的输入时，把工具集复位到 initialTools；串行、没变就不写。
   * 给了 keepLoaded 时，之前按需加载的工具只要还在这次运行可用的名单里、总数不超过上限，就留着（排在 initialTools 后面、
   * 保持原顺序）：运行结束不再撤掉它们，下次运行开始只撤掉已不可用的——Anthropic inline-tools 下不再每次运行写一批
   * tool_removal、下次又写一批 tool_addition，历史前缀与缓存保住（性能报告 2026-10-13 §2）。
   */
  resetTools(): Promise<void> {
    const initial = this.initialTools;
    if (!initial) return this.resetChain;
    const keep = this.keepLoaded;
    const run = async () => {
      if (this.closedReason) return;
      try {
        if (await this.busy(false)) return;
        const agent = await this.root.agent(cc);
        let target: readonly ToolRegistration[] = initial;
        // 只有已经是明确的工具名单（复位过）时才有「之前加载的」可留；没配置过（不限定 = 全部工具）的照常复位
        if (keep?.tools.size && Array.isArray(((await this.harness.snapshot(AgentDoc, this.root.id, cc)) as { tools?: unknown } | undefined)?.tools)) {
          const base = new Set(initial.map((t) => t.name));
          const kept = agent.tools.flatMap((t) => (!base.has(t.name) && keep.tools.has(t.name) ? [keep.tools.get(t.name)!] : []));
          if (kept.length && initial.length + kept.length <= keep.limit) target = [...initial, ...kept];
        }
        if (sameNames(agent.tools, target)) return;
        await this.root.configure({ tools: [...target] }, cc);
      } catch (e) {
        if (isFenced(e)) void this.host.lost(this, e);
        else if (!this.closedReason) warn("按需工具复位失败", e);
      }
    };
    this.resetChain = this.resetChain.then(run);
    return this.resetChain;
  }

  /** 有没有活：anyTask = false 时只看本会话的输入（排队 / 运行中），否则任何任务、任何未落定的提交都算 */
  async busy(anyTask = true): Promise<boolean> {
    const ins = await this.harness.inspect(cc);
    if (anyTask) return ins.tasks.length > 0 || ins.submissions.length > 0;
    return ins.submissions.some((s) => s.conversationId === this.root.id && s.type === "input");
  }

  private assertOpen(): void {
    if (this.closedReason) throw new SessionClosedError(this.sessionId, this.closedReason);
  }

  /**
   * 提交一条用户消息（B4 submitKumiTurn：隐藏提示 → 输入）。runId 是 wiring 为这条消息建的运行号：
   * 映射出的事件按 run_start.inputs 找到它。空闲时先把工具复位，保证这次运行从初始工具集开始。
   */
  async submit(input: TurnInput & { runId: string }, prelude: TurnPrelude = {}, context: Context = cc): Promise<HostedSubmission> {
    this.assertOpen();
    this.lastUsedAt = this.host.now();
    await this.resetTools();
    const text = inputText(input.content);
    const { runId, ...turn } = input;
    const p = submitKumiTurn(this.root, turn, prelude, context).then((sub) => {
      this.runIds.set(sub.id, runId);
      this.texts.set(sub.id, text);
      return sub;
    });
    this.inflight.add(p);
    try {
      return this.wrap(await p, runId);
    } catch (e) {
      if (isFenced(e)) await this.host.lost(this, e);
      throw e;
    } finally {
      this.inflight.delete(p);
    }
  }

  /** 重新拿到一个提交（例如重开后）；给 runId 时顺带登记，缺省取已登记的 */
  async submission(id: SubmissionId, runId?: string, context: Context = cc): Promise<HostedSubmission | undefined> {
    this.assertOpen();
    if (runId) this.runIds.set(id, runId);
    const sub = await this.harness.submission(id, context);
    return sub && this.wrap(sub, this.runIds.get(id) ?? "");
  }

  private wrap(sub: Submission, runId: string): HostedSubmission {
    return {
      id: sub.id,
      runId,
      wait: async (context = cc) => {
        const rec = await sub.wait(context);
        this.lastUsedAt = this.host.now();
        await this.resetTools();
        return rec;
      },
      abort: async (context = cc) => {
        this.assertOpen();
        const r = await sub.abort(context);
        if (r !== "already_placed") return r;
        await this.root.abort(context);
        return "run_aborted";
      },
      withdraw: async (context = cc) => {
        this.assertOpen();
        return sub.abort(context);
      },
    };
  }

  /** 开始调度：接着跑上次没跑完的任务（open 时 resume: false 的会话由调用方在登记好运行后调用；重复调用无害） */
  resume(): void {
    this.assertOpen();
    this.harness.resume();
  }

  /** 中止这个会话正在跑的运行、撤回排队的输入（子 Agent 一并中止） */
  async abort(context: Context = cc): Promise<void> {
    this.assertOpen();
    await this.root.abort(context);
  }

  /** 子 conversation 的事件流（call_agent 子 Agent，恢复批 V3），会话关闭时一并停 */
  private readonly childStreams = new Set<AgentEventStream>();

  /**
   * 跟随一个子 conversation（call_agent 的子 Agent）的事件：映射成 Kumi 运行事件，按 runId（子运行号）交给 onEvents。
   * 返回停止函数（先把映射器里攒着的交出去）。子 conversation 没有插话 / 排队，运行号固定，不查 resolveRunId。
   */
  async watchConversation(conversationId: Conversation["id"], runId: string): Promise<() => Promise<void>> {
    this.assertOpen();
    const o = this.host.options;
    const redact = o.redactFor ? await o.redactFor(this.address) : o.redact;
    const mapper = createDurableEventMapper({ runId: () => runId, labelFor: o.labelFor ? (name) => o.labelFor!(name, this.sessionId) : undefined, redact });
    const stream = await watchEvents(this.harness, conversationId, cc);
    this.childStreams.add(stream);
    mapper.attach(stream.snapshot);
    let chain: Promise<void> = Promise.resolve();
    stream.start((events) => {
      chain = chain.then(() => this.deliver(mapper.map(events), runId));
      return chain;
    });
    return async () => {
      if (!this.childStreams.delete(stream)) return;
      await stream.stop().catch((e) => warn("停子 Agent 事件流失败", e));
      await chain;
      await this.deliver(mapper.flush(), runId);
    };
  }

  /** @internal 关闭：停事件流、关 Harness（等在途提交）、没丢所有权就释放租约 */
  shutdown(reason: HostCloseReason): Promise<void> {
    if (this.closing) return this.closing;
    this.closedReason = reason;
    this.closing = (async () => {
      try {
        await this.stream?.stop();
        await this.sourcesWatch?.stop();
        for (const child of this.childStreams) await child.stop().catch(() => undefined);
        this.childStreams.clear();
      } catch (e) {
        warn("停事件流失败", e);
      }
      try {
        await this.harness.close(cc);
      } catch (e) {
        if (!isFenced(e)) warn("关闭 Harness 失败", e);
      }
      if (reason !== "lost")
        await releaseSession(this.lease).catch((e) => warn("释放会话所有权失败", e));
    })();
    return this.closing;
  }
}

export class DurableHost {
  readonly options: DurableHostOptions;
  /** 开着的会话，按最近使用排序（Map 插入序，用一次挪到最后） */
  private readonly sessions = new Map<string, HostedSession>();
  private readonly opening = new Map<string, { promise: Promise<HostedSession>; holds: number }>();
  /** 正在关闭的会话（含 onClosed 回调）：重开同一会话先等它 */
  private readonly closingSessions = new Map<string, Promise<void>>();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(options: DurableHostOptions) {
    this.options = options;
  }

  now(): number {
    return (this.options.now ?? Date.now)();
  }

  get size(): number {
    return this.sessions.size;
  }

  /** 开着的会话号 */
  sessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  /** 已开着的会话（不打开） */
  get(sessionId: string): HostedSession | undefined {
    return this.sessions.get(sessionId);
  }

  /** 打开（或复用已开着的）会话：取所有权 → 带 fence 打开存储 → Harness → resume → 接事件流 */
  async open(address: DurableStoreAddress, options: OpenOptions = {}): Promise<HostedSession> {
    return (await this.openEx(address, options, false)).session;
  }

  /**
   * 打开（或复用）并持有：release 之前回收 / 驱逐 / closeIfIdle 都不关它。运行从打开到结束、一次性写入从打开到写完都用它。
   * created 告诉调用方会话是不是这次调用新建的——只该关自己建的（恢复路径），复用的会话可能正被别人用着。
   */
  async use(address: DurableStoreAddress, options: OpenOptions = {}): Promise<SessionUse> {
    const { session, created } = await this.openEx(address, options, true);
    let released = false;
    return {
      session,
      created,
      release: () => {
        if (released) return;
        released = true;
        session.holds = Math.max(0, session.holds - 1);
      },
    };
  }

  private async openEx(address: DurableStoreAddress, options: OpenOptions, hold: boolean): Promise<{ session: HostedSession; created: boolean }> {
    const sid = address.sessionId;
    const existing = this.sessions.get(sid);
    if (existing && !existing.closed) {
      this.touch(existing);
      if (hold) existing.holds++;
      return { session: existing, created: false };
    }
    const inFlight = this.opening.get(sid);
    if (inFlight) {
      // 并进正在进行的打开：计数记在这次打开上，会话建好时一并带上（同步，回收看不到没计数的窗口）
      if (hold) inFlight.holds++;
      return { session: await inFlight.promise, created: false };
    }
    const entry: { promise: Promise<HostedSession>; holds: number } = { promise: Promise.resolve(null as never), holds: hold ? 1 : 0 };
    entry.promise = this.doOpen(address, options, entry).finally(() => {
      if (this.opening.get(sid) === entry) this.opening.delete(sid);
    });
    this.opening.set(sid, entry);
    return { session: await entry.promise, created: true };
  }

  private touch(s: HostedSession): void {
    s.touches++;
    s.lastUsedAt = this.now();
    this.sessions.delete(s.sessionId);
    this.sessions.set(s.sessionId, s);
  }

  private async leaseOptions(onLost: (lease: SessionLease) => void): Promise<LeaseOptions> {
    if (this.options.lease) return this.options.lease(onLost);
    const { sessionLeaseOptions } = await import("../instance.ts");
    return sessionLeaseOptions(onLost);
  }

  private async doOpen(address: DurableStoreAddress, options: OpenOptions, entry: { holds: number }): Promise<HostedSession> {
    const { sessionId } = address;
    // 同一会话的旧宿主会话还在关：等它关完（共享回放状态还回、租约释放），新写者不与旧写者并存
    for (let c = this.closingSessions.get(sessionId); c; c = this.closingSessions.get(sessionId)) await c;
    let session: HostedSession | null = null;
    const onLost = (lease: SessionLease) => {
      if (session && session.lease.epoch === lease.epoch) void this.lost(session, null);
    };
    const leaseOpts = await this.leaseOptions(onLost);
    let lease: SessionLease;
    if (options.takeover) lease = (await takeoverSession(sessionId, leaseOpts)).lease;
    else {
      const r = await acquireSession(sessionId, leaseOpts);
      if (!r.ok) throw new SessionBusyError(sessionId, r.heldBy);
      lease = r.lease;
    }
    let harness: Harness | null = null;
    try {
      const setup = await this.options.setup(address);
      const exists = await repo(SessionMeta).exists({ where: { sessionId, workspaceId: address.workspaceId } });
      if (!exists && options.create === false) throw new Error(`会话 ${sessionId} 不存在`);
      const fence = { ownerInstance: lease.ownerInstance, epoch: lease.epoch };
      const storage = exists ? await DurableDbStorage.open(address, { fence }) : await DurableDbStorage.create(address, { fence });
      const registry = createRegistry();
      for (const ext of setup.extensions) registry.install(ext);
      const settings = new SessionSettings(setup.settings);
      harness = await Harness.open(
        this.watchFencing(storage, () => session),
        {
          // 流式文字第一段立即提交、之后按间隔合批（stream-pace.ts；partialIntervalMs 是 0，节拍在这里）；
          // 模型流挂住（一段时间一个事件都没有）时中止并按可重试错误收尾（idleWatchedModels），不让会话一直锁着
          models: pacedModels(idleWatchedModels(setup.models, streamIdleMs()), PROGRESS_MS),
          registry,
          settings: settings.settings,
          onReport: (e: unknown, info?: ReportInfo) => {
            if (isFenced(e)) {
              if (session) void this.lost(session, e);
              return;
            }
            // pi-durable 1.2 起任何存储错误（读也算）都让 Session 失败自关：宿主这边也关掉，下次打开从库重放
            if (info?.type === "session_failed" && session) void this.closeSession(session, "closed");
            try {
              this.options.onReport?.(sessionId, e);
            } catch {
              /* onReport 不许抛 */
            }
          },
        },
        cc,
      );
      const root = await harness.root(cc, {
        agent: { ...(setup.agent ?? {}), ...(setup.initialTools ? { tools: [...setup.initialTools] } : {}) },
      });
      // 主分支（收尾批 E1）：kumi.branch 记着的 conversation，没有记录（没分过支）或已不在时是根
      const current = Number((await harness.snapshot(KumiBranchDoc, cc))?.current) || 0;
      const main = (current && String(current) !== String(root.id) ? await harness.conversation(current as unknown as ConversationId, cc) : undefined) ?? root;
      session = new HostedSession(this, address, lease, harness, main, storage, setup, registry, settings);
      await session.attach();
      if (options.resume !== false) harness.resume();
      session.holds = entry.holds;
      this.sessions.set(sessionId, session);
      void session.resetTools();
      await this.evict(session);
      return session;
    } catch (e) {
      if (session) await session.shutdown("closed");
      else {
        if (harness) await harness.close(cc).catch(() => undefined);
        await releaseSession(lease).catch(() => undefined);
      }
      throw e;
    }
  }

  /** 截获存储提交上的 fencing 拒绝（会话已被接管）与存储失效：关掉它 */
  private watchFencing(storage: DurableDbStorage, current: () => HostedSession | null): DurableDbStorage {
    return new Proxy(storage, {
      get: (target, prop) => {
        const v = Reflect.get(target, prop, target);
        if (prop === "commit")
          return (...args: Parameters<DurableDbStorage["commit"]>) =>
            target.commit(...args).catch((e: unknown) => {
              const s = current();
              if (isFenced(e) && s) void this.lost(s, e);
              // 存储已标失效（插入结果不明、追平重试后仍失败，storage.ts）：内存态不可信，关掉，下次打开从库重放
              else if (target.failedError && s) void this.closeSession(s, "closed");
              throw e;
            });
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  }

  /** @internal 失去所有权：关掉 */
  async lost(session: HostedSession, _error: unknown): Promise<void> {
    await this.closeSession(session, "lost");
  }

  private closeSession(session: HostedSession, reason: HostCloseReason): Promise<void> {
    const sid = session.sessionId;
    if (this.sessions.get(sid) === session) this.sessions.delete(sid);
    if (session.closed) return session.shutdown(reason);
    const done = session.shutdown(reason).then(() => {
      try {
        this.options.onClosed?.(sid, reason);
      } catch (e) {
        warn("onClosed 出错", e);
      }
    });
    this.closingSessions.set(sid, done);
    const clear = () => {
      if (this.closingSessions.get(sid) === done) this.closingSessions.delete(sid);
    };
    done.then(clear, clear);
    return done;
  }

  /**
   * 现在能不能回收：没被持有、没有活；判 busy 要 await，回来后再核对一次——期间被 open 复用（touches 变了）、被持有、
   * 已被别人关掉或换成了新的宿主会话，都不关。核对与随后的关闭之间没有 await（closeSession 同步摘掉、标关闭）。
   */
  private async reclaimable(s: HostedSession): Promise<boolean> {
    if (s.holds > 0 || s.closed) return false;
    const touches = s.touches;
    if (await s.busy().catch(() => true)) return false;
    return s.holds === 0 && s.touches === touches && !s.closed && this.sessions.get(s.sessionId) === s;
  }

  /** 关闭一个会话（释放所有权） */
  async close(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (s) await this.closeSession(s, "closed");
  }

  /** 会话开着且空闲（没有运行、没有排队）就关掉、释放所有权；返回关没关 */
  async closeIfIdle(sessionId: string): Promise<boolean> {
    const s = this.sessions.get(sessionId);
    if (!s || !(await this.reclaimable(s))) return false;
    await this.closeSession(s, "idle");
    return true;
  }

  /** 超过 maxOpen 时，从最久没用的开始关空闲会话（刚打开、要交给调用方的 keep 不关） */
  private async evict(keep?: HostedSession): Promise<void> {
    const max = this.options.maxOpen ?? 200;
    if (this.sessions.size <= max) return;
    for (const s of [...this.sessions.values()]) {
      if (this.sessions.size <= max) break;
      if (s === keep || !(await this.reclaimable(s))) continue;
      await this.closeSession(s, "evicted");
    }
  }

  /** 关掉空闲超过 idleMs 的会话（有运行 / 排队的不关）；返回关掉的个数 */
  async closeIdle(): Promise<number> {
    const idleMs = this.options.idleMs ?? 10 * 60_000;
    const cutoff = this.now() - idleMs;
    let n = 0;
    for (const s of [...this.sessions.values()]) {
      if (s.lastUsedAt > cutoff) continue;
      if (!(await this.reclaimable(s))) continue;
      await this.closeSession(s, "idle");
      n++;
    }
    return n;
  }

  /** 定时 closeIdle（不阻止进程退出） */
  startSweeper(intervalMs = 60_000): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => void this.closeIdle().catch((e) => warn("空闲回收失败", e)), intervalMs);
    this.sweeper.unref?.();
  }

  /** 停止定时回收并关闭全部会话（进程退出时） */
  async closeAll(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    await Promise.all([...this.sessions.values()].map((s) => this.closeSession(s, "closed")));
  }
}

// ───────────────────────── 给运行批 ─────────────────────────
// const host = new DurableHost({ setup: (addr) => ({ models: workspaceModels(addr.workspaceId), extensions, initialTools, agent }),
//                                onEvents: ({ runId, events }) => 写 events 表（toEventRows）+ SSE,
//                                onRunBoundary: ({ type, runId }) => run_started / run_finished });
// const s = await host.open({ workspaceId, sessionId });            // SessionBusyError = 别的实例在跑
// s.settings.set({ compaction: compactionForRun(...) });             // 每次运行前按 Agent
// const sub = await s.submit({ content, runId, whenBusy }, prelude);  // steer 并进当前运行：runId 传当前运行号
// 重开后 resume 的运行：resolveRunId(sessionId, submissionId) 按 runs 表给运行号；s.submission(id, runId) 重新拿到提交
// await sub.wait();  await sub.abort();  await s.abort();
