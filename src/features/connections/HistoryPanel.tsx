import { useCallback, useEffect, useState } from "react";
import { api, post } from "@/api";
import type { Resource, ResourceVersion } from "../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatTime } from "@/lib/format";
import { changedFieldLabels, joinList, type HistoryKind } from "./model";
import { t } from "@/lib/i18n";

/**
 * 抽屉的「历史」页（spec §10.3，行为与旧"修改历史"弹窗一致）：GET /resources/:id/versions，最多 20 个；
 * 一个版本是那次保存之前的配置，时间是它被替换掉的时间，所以写"存档于"（m2-facts §2.1）。
 * 回滚只给所有者（服务端 requireOwner），回滚本身也生成一个新版本，不恢复密钥（基线 §4）。
 */
export function HistoryPanel({
  kind,
  resource,
  canRollback,
  blockedReason,
  onRolledBack,
}: {
  kind: HistoryKind;
  resource: Resource;
  canRollback: boolean;
  blockedReason: string | null;
  onRolledBack: (updated: Resource) => Promise<void>;
}) {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ready"; versions: ResourceVersion[] }>({ status: "loading" });
  const [target, setTarget] = useState<ResourceVersion | null>(null);
  const [shown, setShown] = useState<ResourceVersion | null>(null);

  const load = useCallback(() => {
    setState({ status: "loading" });
    api<ResourceVersion[]>(`/resources/${resource.id}/versions`)
      .then((versions) => setState({ status: "ready", versions }))
      .catch((e) => setState({ status: "error", message: (e as Error).message }));
  }, [resource.id]);
  useEffect(load, [load, resource.updatedAt]);

  const note =
    kind === "mcp"
      ? t("最多保留 20 个版本；每次保存、连接测试、保存工具选择都会占用一个。回滚不会恢复密钥。")
      : t("最多保留 20 个版本；每次保存都会占用一个。回滚不会恢复密钥。");
  // 「不能回滚」的原因是给下面每一行「回滚到这个版本」按钮的说明；原来是独立的 <p>，读屏读不到（F7）。
  // 给它一个稳定 id，按钮用 aria-describedby 关联上，读屏在焦点落到禁用按钮上时能读出原因。
  const blockedReasonId = `history-blocked-${resource.id}`;

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-caption text-ink-3">{note}</p>
      {canRollback && blockedReason && (
        <p id={blockedReasonId} className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">
          {blockedReason}
        </p>
      )}
      {state.status === "loading" && (
        <div className="flex flex-col gap-2" aria-label={t("正在加载历史版本")}>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      )}
      {state.status === "error" && (
        <div role="alert" className="flex items-center gap-2 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
          <span className="min-w-0 flex-1">{t("历史版本加载失败：{error}", { error: state.message })}</span>
          <Button size="sm" variant="secondary" onClick={load}>
            {t("重试")}
          </Button>
        </div>
      )}
      {state.status === "ready" && state.versions.length === 0 && (
        <EmptyState compact title={t("还没有历史版本")} description={t("这个资源自创建后还没有被修改过。保存一次改动后，这里会出现可以回滚的历史版本。")} />
      )}
      {state.status === "ready" && state.versions.length > 0 && (
        <ul className="m-0 list-none overflow-hidden rounded-lg border border-border-soft p-0">
          {state.versions.map((v) => {
            const changed = changedFieldLabels(kind, v, resource);
            return (
              <li key={v.id} className="flex items-center gap-3 border-b border-divider px-3 py-2.5 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-ui text-ink">
                    <span className="font-mono">v{v.version}</span>
                    <span className="text-ink-3"> · {t("存档于 {time}", { time: formatTime(v.createdAt) })}</span>
                  </p>
                  <p className="m-0 truncate text-caption text-ink-3">{changed.length ? t("与当前相比：{fields}", { fields: joinList(changed) }) : t("与当前配置相同")}</p>
                </div>
                {canRollback && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!!blockedReason}
                    aria-describedby={blockedReason ? blockedReasonId : undefined}
                    onClick={() => {
                      setShown(v);
                      setTarget(v);
                    }}
                  >
                    {t("回滚到这个版本")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={!!target}
        onClose={() => setTarget(null)}
        tone="primary"
        title={t("回滚到 v{version}？", { version: shown?.version ?? "" })}
        description={t("当前配置会先存成一个新版本，再换成 v{version} 的内容。密钥不会回滚。", { version: shown?.version ?? "" })}
        confirmLabel={t("回滚")}
        errorPrefix={t("回滚失败：")}
        successMessage={t("已回滚到 v{version}", { version: shown?.version ?? "" })}
        onConfirm={async () => {
          const updated = await post<Resource>(`/resources/${resource.id}/rollback`, { version: target!.version });
          await onRolledBack(updated);
        }}
      />
    </div>
  );
}
