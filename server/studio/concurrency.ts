// 全局并发上限的合计入口，顶层运行与 call_agent 派生的子运行共享。
//
// 独立成一个文件，是为了避免循环引用：server/studio/wiring.ts 依赖
// server/studio/tools.ts（拿 compileAllTools/toolNeedsApproval），如果这张表定义在
// wiring.ts 里，tools.ts 的 call_agent 想把子运行计入同一个上限时反过来 import
// wiring.ts 就会成环。两边都只依赖这个更底层的小模块。
//
// 为什么 call_agent 的子运行必须计入：如果只在 runWithHarness（顶层入口）里计数，
// call_agent 在 server/studio/tools.ts 里手写的 accept/drive 完全绕开
// runWithHarness，子运行就不会计入这张表——级联委派（call_agent 允许 A→B→C 三层，
// 每层又可以调多个子 Agent）便可以无视 12 并发上限。
//
// 这一条在旧运行时下是天然成立的（它的 call_agent 调的是真正的 createRun，子运行
// 自动进 liveRuns），迁移到 harness 后必须手动维护，否则就是一次静默的行为倒退。
import { BACKGROUND_CONTEXT, type AgentLane } from "@earendil-works/pi-agent-core";
import { forceRejectPendingApprovals } from "./approval";
import { cascadeParent } from "./run-tree";

export const MAX_CONCURRENT_RUNS = 12;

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
// 根因：wiring.ts 的 cancelStudioRun/超时计时器只对它自己登记的顶层 lane 调用
// requestAbort——server/studio/tools.ts 的 call_agent 自建了另一个独立的
// AgentLane 驱动子运行，父运行的中止完全不触达它。子运行早已登记进上面的
// harnessRuns（并发计数表），释放动作在 tools.ts 的 finally 里——只有子运行自己的
// lane.drive() 落定后才会跑，父运行的中止不会让它落定，于是并发槽位泄漏：反复
// 触发（不稳定的子 provider + 用户频繁点停止或命中整体超时）会逐步耗尽 12 个槽
// 位，让全新的合法运行也开始收到 429。
//
// 这两张表独立于上面 wiring.ts 私有的 harnessRunLanes（那张表只登记顶层运行，
// 专供 cancelStudioRun/steerStudioRun 按 runId 做"是否允许单独 cancel/steer"的
// 存在性判定，范围不变——子运行依然不能被单独 cancel/steer，这是本次改动明确
// 不覆盖的已知缺口，见 wiring.ts 与 tools.ts 对应位置的注释）。这里是一份纯粹
// 为级联中止服务的影子登记表，同时登记顶层运行与子运行，让 abortRunCascade 能
// 用同一份逻辑从任意一个 runId 出发，顺着父子关系把还在飞行中的每一层都摁停。
// ============================================================

/** runId -> 该次运行正在使用的 AgentLane，顶层运行与 call_agent 子运行都要登记
 * （分别由 wiring.ts 的 driveStudioRun 与 tools.ts 的 call_agent 负责 set/delete，
 * 生命周期与各自的 lane 完全对应）。 */
export const cascadeLanes = new Map<string, AgentLane>();

// cascadeParent（子运行 -> 父运行）定义在 ./run-tree，理由见该文件头部。
export { cascadeParent };

/**
 * 级联中止：对 runId 自身（如果它此刻还挂着一条 lane）依次做 (1)
 * `lane.requestAbort()`——让*下一次*被 gate 挡住的操作真正落定为 aborted
 * outcome；(2) `forceRejectPendingApprovals(runId, "运行已终止")`——解除*当前*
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
/** 记录一次 requestAbort 的触发原因（超时/用户停止/轮数上限），供 driveStudioRun
 * 收尾时决定 runs.error 的文案。原先是 wiring.ts 的私有表，挪到这里是因为
 * server/studio/generation.ts 的轮数守卫（挂在 harness 事件上，不在 wiring 里）也要
 * 写它。 */
export const harnessCancelReasons = new Map<string, string>();

/** 带原因地取消一次运行：先记原因，再级联中止。lane 尚未建好（cascadeLanes 里
 * 没有）也没关系——原因已记下，driveStudioRun 在拿到 lane 后会读到并跳过/中止。 */
export function requestRunCancel(runId: string, reason: string): void {
  if (!harnessCancelReasons.has(runId)) harnessCancelReasons.set(runId, reason);
  abortRunCascade(runId);
}

export function abortRunCascade(runId: string): void {
  const lane = cascadeLanes.get(runId);
  if (lane) void lane.requestAbort(runId, BACKGROUND_CONTEXT).catch(() => {});
  forceRejectPendingApprovals(runId, "运行已终止");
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
 * （docs/harness-switch-known-limitations.md 的限制 A；下次启动会用 abort 落定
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
): Promise<{ total: number; settled: boolean }> {
  const ids = [...harnessRuns.keys()];
  for (const rid of ids) abortRunCascade(rid);
  const pending = [...harnessRuns.values()];
  if (pending.length === 0) return { total: ids.length, settled: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    Promise.allSettled(pending).then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), graceMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  return { total: ids.length, settled };
}
