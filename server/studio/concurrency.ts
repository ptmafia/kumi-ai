// 全局并发上限的合计入口，新旧运行时 + call_agent 派生的子运行三方共享。
//
// 独立成一个文件，是为了避免循环引用：server/studio/wiring.ts 依赖
// server/studio/tools.ts（拿 compileAllTools/toolNeedsApproval），如果这张表定义在
// wiring.ts 里，tools.ts 的 call_agent 想把子运行计入同一个上限时反过来 import
// wiring.ts 就会成环。两边都只依赖这个更底层的小模块。
//
// 为什么 call_agent 的子运行必须计入：旧运行时（server/runtime.ts:993）的
// call_agent 调用的是真正的 createRun，子运行天然写进 liveRuns，受 12 并发上限
// 约束；新运行时如果只在 runWithHarness（顶层入口）里计数，call_agent 在
// server/studio/tools.ts 里手写的 accept/drive 完全绕开 runWithHarness，子运行
// 既不计入 liveRuns 也不计入这张表——级联委派（call_agent 允许 A→B→C 三层，每层
// 又可以调多个子 Agent）可以无视 12 并发上限，是一次真实的新旧行为不对称。
import { BACKGROUND_CONTEXT, type AgentLane } from "@earendil-works/pi-agent-core";
import { liveRuns } from "../runtime";
import { forceRejectPendingApprovals } from "./approval";

export const MAX_CONCURRENT_RUNS = 12;

/** runId -> 该次运行的后台驱动 Promise，运行落定（成功/失败都算）后自己从这张表里
 * 删除。既是并发计数的来源，也给 wiring.ts 的 whenRunSettles 提供了不用轮询的
 * 精确等待点。顶层运行（runWithHarness）与 call_agent 派生的子运行共用同一张表——
 * 这正是"子运行也计入并发上限"的实现核心：谁在飞行中，谁就必须在这张表里挂一条
 * 记录，不区分顶层/子运行。 */
export const harnessRuns = new Map<string, Promise<void>>();

/** 新旧运行时 + 新运行时子运行三者合计的当前在途运行数。 */
export function totalRunCount(): number {
  return liveRuns.size + harnessRuns.size;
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

/** 子运行 runId -> 它的父运行 runId，只有 call_agent 派生的子运行才会在这张表里
 * 有记录（tools.ts 负责 set/delete）；顶层运行永远不会作为 key 出现。A→B→C 这样
 * 的多层委派下，C 的父是 B、B 的父是 A，abortRunCascade 靠反查这张表递归实现
 * "从任意一层往下摁停全部还在飞行中的后代"。 */
export const cascadeParent = new Map<string, string>();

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
export function abortRunCascade(runId: string): void {
  const lane = cascadeLanes.get(runId);
  if (lane) void lane.requestAbort(runId, BACKGROUND_CONTEXT).catch(() => {});
  forceRejectPendingApprovals(runId, "运行已终止");
  for (const [childId, parentId] of cascadeParent) {
    if (parentId === runId) abortRunCascade(childId);
  }
}
