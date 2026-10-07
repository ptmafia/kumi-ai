import { useEffect, useRef, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { createAnswerGate } from "@/lib/answerGate";
import { ConfirmDialog } from "./ConfirmDialog";
import { adoptsLatest, remoteChange, remoteChangeText, type RemoteChange } from "./remoteChangeState";
import { t } from "@/lib/i18n";

/**
 * 抽屉打开之后，这条资源在别处被删除或被修改（终审 I1、M1）。工具 / MCP、模型连接、记忆三类抽屉共用，判断见 remoteChangeState.ts。
 * - 被删除：抽屉不关，草稿留着；顶部写"这条{noun}已在别处被删除……"（写法照记忆抽屉，预检 M9），调用方据 change 禁用保存、
 *   写明原因，并让 useDiscardGuard 失效（已经没法保存，也就没有"放弃"可问）；
 * - 被修改、表单没有改动：直接把表单换成最新版本（adopt）。表单上看得到的内容变了（adopt 返回 true）就提示
 *   "已载入别处保存的新版本"，与 M2 编辑器同一句；
 * - 被修改、表单有改动：顶部提示；保存前调用 confirmOverwrite()，弹"覆盖别处的修改？"，取消就不保存，草稿留着；
 * - 自己保存、连接测试、回滚得到的新版本，要在刷新之前调用 seen(r) 记下，免得刷新回来被当成别处的修改；
 * - paused：自己的请求（MCP 的连接测试）进行中，这期间刷新带来的新版本是自己造成的，先不换也不提示，结束时由调用方 seen() 记下。
 */
export function useRemoteChange<R extends { updatedAt: number }>({
  resource,
  dirty,
  noun,
  adopt,
  paused = false,
}: {
  /** 父组件按最新 bootstrap 找到的这条资源：新建还没保存过、或者在别处被删掉时是 null */
  resource: R | null;
  dirty: boolean;
  /** "连接""模型连接""记忆" */
  noun: string;
  /** 把表单的基准和草稿都换成这个版本；表单上看得到的内容因此变了就返回 true */
  adopt: (latest: R) => boolean;
  paused?: boolean;
}): {
  change: RemoteChange;
  /** 最近一次见到的这条资源（被删除后还留着，标题、字段说明照旧用它） */
  known: R | null;
  seen: (r: R) => void;
  banner: ReactNode;
  confirmOverwrite: () => Promise<boolean>;
  dialog: ReactNode;
} {
  const known = useRef(resource);
  if (resource) known.current = resource;
  const [seenAt] = useState(() => new Set<number>(resource ? [resource.updatedAt] : []));
  const [, rerender] = useState(0);
  const raw = remoteChange(known.current, resource, seenAt);
  // 没有改动时的新版本马上就会被换进来（下面的 effect），连接测试进行中的新版本是自己造成的：这两种都不算"别处改过"
  const change: RemoteChange = raw === "modified" && (paused || !dirty) ? null : raw;
  const adoptRef = useRef(adopt);
  adoptRef.current = adopt;
  useEffect(() => {
    if (paused || !resource || !adoptsLatest(raw, dirty)) return;
    seenAt.add(resource.updatedAt);
    rerender((n) => n + 1);
    if (adoptRef.current(resource)) toast.info(t("已载入别处保存的新版本"));
  }, [paused, raw, dirty, resource, seenAt]);

  const [asking, setAsking] = useState(false);
  const [gate] = useState(createAnswerGate);
  // 卸载时还在等回答（比如路由离开）：按取消结算，保存流程不会一直挂着
  useEffect(() => () => gate.answer(false), [gate]);
  const changeRef = useRef(change);
  changeRef.current = change;
  const answer = (ok: boolean) => {
    gate.answer(ok);
    setAsking(false);
  };
  const confirmOverwrite = (): Promise<boolean> => {
    if (changeRef.current !== "modified") return Promise.resolve(true);
    setAsking(true);
    return gate.wait();
  };

  const text = remoteChangeText(noun, change);
  const banner = text && (
    <p role="alert" className="mt-0 mb-4 flex items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
      <TriangleAlert aria-hidden className="size-4 shrink-0" />
      {text}
    </p>
  );
  const dialog = (
    <ConfirmDialog
      open={asking}
      onClose={() => answer(false)}
      title={t("覆盖别处的修改？")}
      description={t("这条{noun}在你打开之后被修改过。继续保存会用表单里的内容覆盖别处的修改。", { noun })}
      confirmLabel={t("覆盖")}
      tone="primary"
      onConfirm={async () => answer(true)}
    />
  );
  return { change, known: known.current, seen: (r) => void seenAt.add(r.updatedAt), banner, confirmOverwrite, dialog };
}
