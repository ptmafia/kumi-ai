import { useCallback, useEffect, useState } from "react";
import { ScrollText } from "lucide-react";
import { api } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { appendAuditPage, auditActionLabel, auditActor, auditTarget, auditUrl, firstAuditPage, nextCursor, withMoreCleared, withMoreError, type AuditEntry, type AuditLoad, type AuditLookups } from "./audit";

/** 设置 · 操作审计（spec §12.4）：操作人映射成名字、action 翻译成中文、「加载更多」。只有所有者进得来。 */
export function AuditPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<AuditLoad>({ status: "loading" });
  const [more, setMore] = useState(false);
  const [lookups, setLookups] = useState<AuditLookups>({ members: [], keys: [], resources: data.resources });

  const first = useCallback(() => {
    setLoad({ status: "loading" });
    api<{ entries: AuditEntry[] }>(auditUrl(null))
      .then((r) => setLoad(firstAuditPage(r.entries)))
      .catch((e) => setLoad({ status: "error", message: (e as Error).message }));
    // 名字映射用的两份列表：失败时不挡审计本身，退回显示 ID
    void Promise.all([api<{ id: string; name: string }[]>("/members").catch(() => []), api<{ id: string; name: string }[]>("/api-keys").catch(() => [])]).then(([members, keys]) =>
      setLookups((l) => ({ ...l, members, keys })),
    );
  }, []);
  useEffect(first, [first]);
  useEffect(() => setLookups((l) => ({ ...l, resources: data.resources })), [data.resources]);

  /**
   * 修复第 1 轮 F1（Important）：以前失败时把 `load` 整个换成 error 态，已经显示的记录会消失。
   * 现在失败只挂局部错误（`withMoreError`），entries/hasMore 保持不动；首次整页加载失败仍走 `first()` 的 error 态，不受影响。
   */
  const loadMore = async (entries: AuditEntry[]) => {
    const before = nextCursor(entries);
    if (before === null) return;
    setMore(true);
    setLoad((l) => withMoreCleared(l));
    try {
      const r = await api<{ entries: AuditEntry[] }>(auditUrl(before));
      setLoad((l) => appendAuditPage(l, r.entries));
    } catch (e) {
      setLoad((l) => withMoreError(l, (e as Error).message));
    } finally {
      setMore(false);
    }
  };

  return (
    <>
      <SettingsHeader title={t("操作审计")} description={t("记录资源增删改、成员变更、API Key 与执行服务配置的每一次操作。")} />
      {load.status === "loading" && (
        <div className="mx-8 flex flex-col gap-2" aria-label={t("正在加载审计日志")}>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {load.status === "error" && <LoadError what={t("审计日志")} message={load.message} onRetry={first} />}
      {load.status === "ready" && load.entries.length === 0 && <EmptyState className="flex-none" icon={ScrollText} title={t("暂无审计记录")} description={t("有人改动资源、成员、API Key 或执行设置后，这里会出现记录。")} />}
      {load.status === "ready" && load.entries.length > 0 && (
        <div className="mx-8 mb-6 overflow-hidden rounded-lg border border-border-soft bg-surface">
          <Table aria-label={t("审计日志")}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("时间")}</TableHead>
                <TableHead>{t("操作人")}</TableHead>
                <TableHead>{t("操作")}</TableHead>
                <TableHead>{t("对象")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {load.entries.map((e) => {
                const actor = auditActor(e.userId, lookups);
                const target = auditTarget(e, lookups);
                return (
                  <TableRow key={e.id}>
                    <TableCell className="whitespace-nowrap text-ink-3 tabular-nums">{formatTime(e.createdAt)}</TableCell>
                    <TableCell className={cn(actor.mono && "font-mono text-caption")}>{actor.text}</TableCell>
                    <TableCell>{auditActionLabel(e.action)}</TableCell>
                    <TableCell className={cn("break-all", target.mono && "font-mono text-caption")}>{target.text}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="flex items-center gap-3 border-t border-divider px-3 py-2">
            <span className="text-caption text-ink-3">{load.entries.length === 1 ? t("显示最近 1 条") : t("显示最近 {n} 条", { n: load.entries.length })}</span>
            <span className="ml-auto" />
            {load.moreError ? (
              <>
                <span className="text-caption text-err-fg">{t("加载更多失败：{message}", { message: load.moreError })}</span>
                <Button size="sm" variant="secondary" disabled={more} onClick={() => void loadMore(load.entries)}>
                  {more && <Spinner label={t("加载中")} className="size-3.5" />}
                  {t("重试")}
                </Button>
              </>
            ) : load.hasMore ? (
              <Button size="sm" variant="secondary" disabled={more} onClick={() => void loadMore(load.entries)}>
                {more && <Spinner label={t("加载中")} className="size-3.5" />}
                {t("加载更多")}
              </Button>
            ) : (
              <span className="text-caption text-ink-3">{t("已经是全部记录")}</span>
            )}
          </div>
        </div>
      )}
    </>
  );
}
