import { t } from "@/lib/i18n";
/**
 * 抽屉打开之后，正在编辑的这条资源在别处（另一个标签页、别的成员、Agent 运行）发生的变化（终审 I1、M1）。
 * 工具 / MCP、模型连接、记忆三类抽屉共用，React 部分在 useRemoteChange.tsx；这里是纯函数，方便脱离 React 测。
 *
 * - known：这个抽屉最近一次见到的这条资源（新建且还没保存过时是 null）；
 * - latest：父组件按最新 bootstrap 找到的这条资源，别处删掉后是 null；
 * - seen：这个抽屉自己处理过的 updatedAt（打开时那一版、自己保存出来的、连接测试或回滚换进来的、没有改动时直接换进来的）。
 *   用集合而不是"大于上次"比较，与 M2 编辑器 useAgentForm 的 accounted 同一个理由：不依赖时钟单调，
 *   也不用猜自己保存之后那次刷新什么时候落地（保存返回后、刷新落地前，最新的还是旧版本，也在集合里）。
 */
export type RemoteChange = "deleted" | "modified" | null;

export function remoteChange(known: { updatedAt: number } | null, latest: { updatedAt: number } | null, seen: ReadonlySet<number>): RemoteChange {
  if (!known) return null;
  if (!latest) return "deleted";
  return seen.has(latest.updatedAt) ? null : "modified";
}

/**
 * 别处改过、但表单里没有未保存的改动：直接把表单换成最新版本，不用提示、也不用确认（与 M2 编辑器"没改过的字段取别处的新值"
 * 同一思路；draftAfterDiscover 的"没有改动就整份换成新结果"也是这样）。有改动时才在顶部提示，保存前确认覆盖。
 * 被删除时不换：表单里的内容要留着。
 */
export const adoptsLatest = (change: RemoteChange, dirty: boolean): boolean => change === "modified" && !dirty;

/** 底栏「保存」禁用时写出来的原因（可见文字）。noun 是"连接""模型连接""记忆"。 */
export function remoteSaveReason(noun: string, { change, hasResource, dirty }: { change: RemoteChange; hasResource: boolean; dirty: boolean }): string | null {
  if (change === "deleted") return t("这条{noun}已被删除，无法保存", { noun });
  return hasResource && !dirty ? t("没有需要保存的更改") : null;
}

/**
 * 这个抽屉正在编辑的已保存资源（复审 N1）：父组件按最新 bootstrap 找到的那一份；找不到时，用这个抽屉自己 POST 出来的那一份。
 * 新建后「保存并测试」、紧接着的刷新失败时，最新的 bootstrap 里还没有这一条——不能因此还当"新建"，再点保存就会 POST 出第二条同名资源。
 * created 记在抽屉实例里（ref），抽屉按打开次数换 key，重新打开就是新实例，自然复位。
 */
export const drawerSubject = <R>(latest: R | null, created: R | null): R | null => latest ?? created;

/** 保存走哪个请求：已经有这一条就 PUT 到它，否则才 POST 新建。 */
export function saveRequest(subject: { id: string } | null): { method: "PUT" | "POST"; path: string } {
  return subject ? { method: "PUT", path: `/resources/${subject.id}` } : { method: "POST", path: "/resources" };
}

/** 抽屉顶部横幅的文字（被删除时的写法照记忆抽屉，预检 M9）。 */
export function remoteChangeText(noun: string, change: RemoteChange): string | null {
  if (change === "deleted") return t("这条{noun}已在别处被删除。表单里的内容还在，但已经无法保存。", { noun });
  if (change === "modified") return t("这条{noun}在你打开之后被修改过。保存会覆盖别处的修改，保存前会再确认一次。", { noun });
  return null;
}
