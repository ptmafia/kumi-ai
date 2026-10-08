// 运行之间的父子关系。单独成文件是为了避免循环引用：approval.ts 要按它找顶层
// 运行，而 concurrency.ts 已经 import 了 approval.ts（forceRejectPendingApprovals），
// 这张表若留在 concurrency.ts，approval.ts 反过来 import 就会成环。

/** 子运行 runId -> 它的父运行 runId，只有 call_agent 派生的子运行才会在这张表里
 * 有记录（tools.ts 负责 set/delete）；顶层运行永远不会作为 key 出现。A→B→C 这样
 * 的多层委派下，C 的父是 B、B 的父是 A，abortRunCascade 靠反查这张表递归实现
 * "从任意一层往下摁停全部还在飞行中的后代"。 */
export const cascadeParent = new Map<string, string>();

/** 顺着 cascadeParent 找到这条委派链最顶层的运行——前端只订阅顶层运行的事件流，
 * 子运行里需要人看见的事件（审批、工具调用）要转发到这里。不在表里的 runId 本身
 * 就是顶层。 */
export function rootRunOf(runId: string): string {
  const seen = new Set<string>();
  let current = runId;
  while (cascadeParent.has(current) && !seen.has(current)) {
    seen.add(current);
    current = cascadeParent.get(current)!;
  }
  return current;
}
