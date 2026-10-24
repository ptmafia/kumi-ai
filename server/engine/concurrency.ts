// 全局并发上限的合计入口，顶层运行与 call_agent 派生的子运行共享。
//
// 独立成一个文件，是为了避免循环引用：server/engine/wiring.ts 依赖
// server/engine/tools.ts（拿 compileAllTools/toolNeedsApproval），如果这张表定义在
// wiring.ts 里，tools.ts 的 call_agent 想把子运行计入同一个上限时反过来 import
// wiring.ts 就会成环。两边都只依赖这个更底层的小模块。
//
// 为什么 call_agent 的子运行必须计入：如果只在 runWithHarness（顶层入口）里计数，
// call_agent 在 server/engine/tools.ts 里手写的 accept/drive 完全绕开
// runWithHarness，子运行就不会计入这张表——级联委派（call_agent 允许 A→B→C 三层，
// 每层又可以调多个子 Agent）便可以无视 12 并发上限。
//
// 这一条在旧运行时下是天然成立的（它的 call_agent 调的是真正的 createRun，子运行
// 自动进 liveRuns），迁移到 harness 后必须手动维护，否则就是一次静默的行为倒退。
import { releasePendingWaits, waitingOnHuman } from "./human-wait";
import { cascadeParent } from "./run-tree";

/** 每个实例同时在途的运行上限（顶层 + 子运行合计）。按实例规格用 MAX_CONCURRENT_RUNS 调整。 */
export const MAX_CONCURRENT_RUNS = Math.max(1, Math.floor(Number(process.env.MAX_CONCURRENT_RUNS) || 12));

/** 每个工作空间在本实例同时在途的顶层运行上限（默认实例上限的一半）：一个租户不能占满所有槽位 */
export const MAX_RUNS_PER_WORKSPACE = Math.max(1, Math.floor(Number(process.env.MAX_RUNS_PER_WORKSPACE) || Math.ceil(MAX_CONCURRENT_RUNS / 2)));
/** runId -> 工作空间（顶层运行）：按工作空间计数用 */
export const runWorkspaces = new Map<string, string>();
export function workspaceRunCount(workspaceId: string): number {
  let n = 0;
  for (const ws of runWorkspaces.values()) if (ws === workspaceId) n++;
  return n;
}

/** 停机排空第二阶段中止运行时记的原因：driveKumiRun 据此把运行落成 interrupted（而不是用户停止的 cancelled），
 * 前端显示「服务升级中断了这次运行」并提供「继续」。 */
export const SERVER_RESTART_REASON = "服务升级，运行被中断；可以点「继续」接着完成";

/** runId -> 该次运行的后台驱动 Promise，运行落定（成功/失败都算）后自己从这张表里
 * 删除。既是并发计数的来源，也给 wiring.ts 的 whenRunSettles 提供了不用轮询的
 * 精确等待点。顶层运行（runWithHarness）与 call_agent 派生的子运行共用同一张表——
 * 这正是"子运行也计入并发上限"的实现核心：谁在飞行中，谁就必须在这张表里挂一条
 * 记录，不区分顶层/子运行。 */
export const harnessRuns = new Map<string, Promise<void>>();

/** 顶层运行与 call_agent 子运行合计的当前在途运行数。 */
export function totalRunCount(): number {
  return harnessRuns.size;
}

// ============================================================
// 切换前最后一批修复（第四轮）·问题 2：父运行终止时，call_agent 派生的子运行必须
// 被连带中止，不能变成孤儿。
//
// 根因：wiring.ts 的 cancelKumiRun/超时计时器只对它自己登记的顶层 lane 调用
// requestAbort——server/engine/tools.ts 的 call_agent 自建了另一个独立的
// 把手驱动子运行，父运行的中止完全不触达它。子运行早已登记进上面的
// harnessRuns（并发计数表），释放动作在 tools.ts 的 finally 里——只有子运行自己的
// lane.drive() 落定后才会跑，父运行的中止不会让它落定，于是并发槽位泄漏：反复
// 触发（不稳定的子 provider + 用户频繁点停止或命中整体超时）会逐步耗尽 12 个槽
// 位，让全新的合法运行也开始收到 429。
//
// 这两张表独立于上面 wiring.ts 私有的 harnessRunLanes（那张表只登记顶层运行，
// 专供 cancelKumiRun/steerKumiRun 按 runId 做"是否允许单独 cancel/steer"的
// 存在性判定，范围不变——子运行依然不能被单独 cancel/steer，这是本次改动明确
// 不覆盖的已知缺口，见 wiring.ts 与 tools.ts 对应位置的注释）。这里是一份纯粹
// 为级联中止服务的影子登记表，同时登记顶层运行与子运行，让 abortRunCascade 能
// 用同一份逻辑从任意一个 runId 出发，顺着父子关系把还在飞行中的每一层都摁停。
// ============================================================

/** runId -> 该次运行的把手（RunLane），顶层运行与 call_agent 子运行都要登记
 * （分别由 wiring.ts 的 driveKumiRun 与 tools.ts 的 call_agent 负责 set/delete，
 * 生命周期与各自的 lane 完全对应）。 */
export const cascadeLanes = new Map<string, Pick<RunLane, "requestAbort">>();

/** 插话 / 排队的结果：成功给出排队项的号（撤回用），失败给出原因 */
export type QueueResult = { ok: true; value: { entryId: string } } | { ok: false; error: { _tag: string } };

/**
 * 一次运行的把手（durable 宿主给的：server/engine/durable/kumi-run.ts 的 laneShim；call_agent 子运行只有 requestAbort）。
 * 取消、插话（steer / followUp 进 inbox）、下一轮排队与撤回都经它；cancelKumiRun / steerKumiRun、命令轮询、abortRunCascade 按 runId 找它。
 */
export type RunLane = {
  requestAbort(): Promise<void>;
  steer(input: string): Promise<QueueResult>;
  followUp(input: string): Promise<QueueResult>;
  nextRun(input: string): Promise<QueueResult>;
  cancelQueued(entryId: string): Promise<{ ok: true; value: { kind: "cancelled" | "already_consumed" | "not_found" } } | { ok: false; error: { _tag: string } }>;
};

// cascadeParent（子运行 -> 父运行）定义在 ./run-tree，理由见该文件头部。
export { cascadeParent };

/**
 * 级联中止：对 runId 自身（如果它此刻还挂着一条 lane）依次做 (1)
 * `lane.requestAbort()`——让*下一次*被 gate 挡住的操作真正落定为 aborted
 * outcome；(2) `releasePendingWaits(runId, "运行已终止")`——解除*当前*
 * 可能正卡在审批等待里的这一次调用（问题 1 的修复，效果同时覆盖顶层运行与子
 * 运行，两者用的是同一份 approval.ts 状态机）。随后递归地对 cascadeParent 里
 * 所有以 runId 为父的子运行做同样的事——多层委派下会一路顺着父子链摁到底。
 *
 * 不 await lane.requestAbort() 落定（镜像 wiring.ts/tools.ts 里对这个方法一贯的
 * 调用方式：发信号就返回，真正让对应的 lane.drive() 落定的是各自内部的 await，
 * 不是这里）。找不到 runId 对应的 lane（这一层还没建好 lane、或已经跑完）时不算
 * 错误，直接跳到审批强制拒绝与子运行递归——两者都是幂等操作，对一个不存在/已经
 * 结束的 runId 调用不会有副作用。
 */
/** 记录一次 requestAbort 的触发原因（超时/用户停止/轮数上限），供 driveKumiRun
 * 收尾时决定 runs.error 的文案。原先是 wiring.ts 的私有表，挪到这里是因为
 * server/engine/generation.ts 的轮数守卫（挂在 harness 事件上，不在 wiring 里）也要
 * 写它。 */
export const harnessCancelReasons = new Map<string, string>();

/** runId -> 这次运行的 AbortController：取消 / 超时 / 排空中止时一并 abort，跟随它的操作（MCP 连接等）立即停下。
 * 由 wiring.ts 的 driveKumiRun 登记，运行落定后删除。 */
export const runAbortControllers = new Map<string, AbortController>();

/** 带原因地取消一次运行：先记原因，再级联中止。lane 尚未建好（cascadeLanes 里
 * 没有）也没关系——原因已记下，driveKumiRun 在拿到 lane 后会读到并跳过/中止。 */
export function requestRunCancel(runId: string, reason: string): void {
  if (!harnessCancelReasons.has(runId)) harnessCancelReasons.set(runId, reason);
  abortRunCascade(runId);
}

export function abortRunCascade(runId: string): void {
  runAbortControllers.get(runId)?.abort();
  const lane = cascadeLanes.get(runId);
  if (lane) void lane.requestAbort().catch(() => {});
  releasePendingWaits(runId, "运行已终止");
  for (const [childId, parentId] of cascadeParent) {
    if (parentId === runId) abortRunCascade(childId);
  }
}

/**
 * 停机时排空在途的 harness 运行：先给每个发中止信号，再**等它们真正落定**，
 * 最多等 `graceMs` 毫秒。返回等了几个、以及是全部落定还是等到超时。
 *
 * ## 为什么不能只发信号
 *
 * `abortRunCascade` 是「发信号就返回」（见它自己的注释），而 server/index.ts 的
 * `stop()` 紧接着就 `process.exit`。对一个**正在飞行中的工具调用**（HTTP 请求已
 * 发出、MCP 调用进行中），发个信号然后立刻强杀进程，结果和完全不发信号没有本质
 * 区别：lane 状态照样停在「调用已发出、无结果」，那次调用的外部结果就成了未知
 * （docs/archive/harness-switch-known-limitations.md 的限制 A；下次启动会用 abort 落定
 * 它、不重跑，但生效没有只能靠人核实）。
 *
 * 所以真正减少"结果未知"调用的是**等待**这一步，不是发信号那一步。
 *
 * ## 为什么 await harnessRuns 的值是对的等待点
 *
 * 这张表的值是每次运行的后台驱动 Promise，落定即代表这次运行已经收尾（成功、
 * 失败、被中止都算）。它就是 wiring.ts 的 `whenRunSettles` 用的那个等待点，
 * 不需要轮询。
 *
 * ## 超时之后
 *
 * 等满 `graceMs` 仍未落定的运行（典型情况：工具发出的 HTTP 请求没有接
 * abort signal，中止信号对它无效）只能放弃，调用方照常强杀——那时至少已经给过
 * 落定的机会，而不是像原来那样一次机会都不给。
 */
export async function drainHarnessRuns(
  graceMs: number,
  reason?: string,
): Promise<{ total: number; settled: boolean }> {
  const ids = [...harnessRuns.keys()];
  for (const rid of ids) {
    if (reason) requestRunCancel(rid, reason);
    else abortRunCascade(rid);
  }
  if (ids.length === 0) return { total: 0, settled: true };
  return { total: ids.length, settled: await waitUntilEmpty(graceMs) };
}

/**
 * durable 轨道的停机排空第二阶段（恢复批 V1 / V2）：不中止运行，关掉进程内宿主——每个会话的 Harness 落盘、释放所有权，
 * 等审批的钩子随关闭中止（确认卡不落拒绝）。在途运行落成 suspended（不收尾、会话锁保留），下次启动或别的实例接管时 resume
 * 接着跑。最多等 graceMs 让各运行的驱动收完尾（关 MCP 连接、沙箱等）。
 */
export async function suspendHarnessRuns(graceMs: number): Promise<{ total: number; settled: boolean }> {
  const total = harnessRuns.size;
  const { suspendDurableHost } = await import("./durable/kumi-run.ts");
  await suspendDurableHost();
  if (!total) return { total: 0, settled: true };
  return { total, settled: await waitUntilEmpty(graceMs) };
}

/**
 * 停机排空第一阶段（零停机发布）：**不发任何中止信号**，等在途运行自然跑完，最多 `finishMs`。
 * 每一轮重新读 harnessRuns——排空期间才登记的子运行（call_agent）、审批通过后继续的运行都要等到。
 * 这期间实例已不接新运行（server/lifecycle.ts 的 draining），心跳照常续，别的实例不会回收这些运行；
 * 审批可以从任何实例做出（驱动实例轮询 actions 表）。到期仍没跑完的交给第二阶段 drainHarnessRuns 中止。
 *
 * 只在等人处理（确认卡、提问没人点，runs.status = awaiting_approval）的运行不等：人什么时候点没法预期，等满 finishMs
 * （生产默认 10 分钟）只会让停机卡住（走查脚本就是这样卡住的）。剩下的运行全都在等人时第一阶段立即结束，交给第二阶段
 * 以「服务升级」原因中止：等待按 onRelease 解除、运行落成 interrupted，用户可以点「继续」。排空期间有人点了，它就不再是
 * 「在等人」，照常等它跑完。
 */
export async function finishHarnessRuns(finishMs: number): Promise<{ total: number; finished: boolean }> {
  const total = harnessRuns.size;
  return { total, finished: await waitUntilEmpty(finishMs, { skipWaitingOnHuman: true }) };
}

/** 等 harnessRuns 里的运行全部落定（每轮重读，覆盖中途新登记的运行），最多 ms 毫秒。
 * 以驱动 Promise 是否落定为准（落定后表项由各自的 finally 删除，但不依赖删除的时机）。 */
const settledRuns = new WeakSet<Promise<void>>();
const watchedRuns = new WeakSet<Promise<void>>();
/** 有运行落定时唤醒正在等待的排空循环 */
let wake: (() => void) | undefined;
function pendingRuns(): { id: string; p: Promise<void> }[] {
  const out: { id: string; p: Promise<void> }[] = [];
  for (const [id, p] of harnessRuns) {
    if (settledRuns.has(p)) continue;
    out.push({ id, p });
    // 每个 Promise 只挂一次落定标记（排空期间每 500ms 一轮，不能每轮都挂）
    if (!watchedRuns.has(p)) {
      watchedRuns.add(p);
      const mark = () => {
        settledRuns.add(p);
        wake?.();
      };
      void p.then(mark, mark);
    }
  }
  return out;
}
async function waitUntilEmpty(ms: number, o: { skipWaitingOnHuman?: boolean } = {}): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    const pending = pendingRuns();
    if (!pending.length) return true;
    // 剩下的全在等人处理：不再等（见 finishHarnessRuns）
    if (o.skipWaitingOnHuman && pending.every((r) => waitingOnHuman(r.id))) return false;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 等任意一个运行落定（由上面挂的标记唤醒）或 500ms；不在每一轮给每个 Promise 挂新回调
    await new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, Math.min(left, 500));
    });
    wake = undefined;
    if (timer) clearTimeout(timer);
    // 让落定标记（上面的 then）先跑完再判断
    await new Promise((r) => setImmediate(r));
  }
}
