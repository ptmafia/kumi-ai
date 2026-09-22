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
import { liveRuns } from "../runtime";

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
