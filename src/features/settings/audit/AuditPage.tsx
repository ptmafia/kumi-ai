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
import { cn } from "@/lib/utils";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { AUDIT_MAX, AUDIT_PAGE, auditActionLabel, auditActor, auditTarget, mayHaveMore, nextAuditLimit, type AuditEntry, type AuditLookups } from "./audit";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; entries: AuditEntry[]; limit: number };

/** 设置 · 操作审计（spec §12.4）：操作人映射成名字、action 翻译成中文、「加载更多」。只有所有者进得来。 */
export function AuditPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [more, setMore] = useState(false);
  const [lookups, setLookups] = useState<AuditLookups>({ members: [], keys: [], resources: data.resources });

  const fetchEntries = useCallback(async (limit: number) => {
    const r = await api<{ entries: AuditEntry[] }>(`/audit?limit=${limit}`);
    setLoad({ status: "ready", entries: r.entries, limit });
  }, []);
  const first = useCallback(() => {
    setLoad({ status: "loading" });
    fetchEntries(AUDIT_PAGE).catch((e) => setLoad({ status: "error", message: (e as Error).message }));
    // 名字映射用的两份列表：失败时不挡审计本身，退回显示 ID
    void Promise.all([api<{ id: string; name: string }[]>("/members").catch(() => []), api<{ id: string; name: string }[]>("/api-keys").catch(() => [])]).then(([members, keys]) =>
      setLookups((l) => ({ ...l, members, keys })),
    );
  }, [fetchEntries]);
  useEffect(first, [first]);
  useEffect(() => setLookups((l) => ({ ...l, resources: data.resources })), [data.resources]);

  const loadMore = async (limit: number) => {
    const next = nextAuditLimit(limit);
    if (!next) return;
    setMore(true);
    try {
      await fetchEntries(next);
    } catch (e) {
      setLoad({ status: "error", message: (e as Error).message });
    } finally {
      setMore(false);
    }
  };

  return (
    <>
      <SettingsHeader title="操作审计" description="记录资源增删改、成员变更、API Key 与执行服务配置的每一次操作。" />
      {load.status === "loading" && (
        <div className="mx-8 flex flex-col gap-2" aria-label="正在加载审计日志">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {load.status === "error" && <LoadError what="审计日志" message={load.message} onRetry={first} />}
      {load.status === "ready" && load.entries.length === 0 && <EmptyState icon={ScrollText} title="暂无审计记录" description="有人改动资源、成员、API Key 或执行设置后，这里会出现记录。" />}
      {load.status === "ready" && load.entries.length > 0 && (
        <div className="mx-8 mb-6 overflow-hidden rounded-lg border border-border-soft bg-surface">
          <Table aria-label="审计日志">
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead>
                <TableHead>操作人</TableHead>
                <TableHead>操作</TableHead>
                <TableHead>对象</TableHead>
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
            <span className="text-caption text-ink-3">显示最近 {load.entries.length} 条</span>
            <span className="ml-auto" />
            {mayHaveMore(load.entries.length, load.limit) ? (
              <Button size="sm" variant="secondary" disabled={more} onClick={() => void loadMore(load.limit)}>
                {more && <Spinner label="加载中" className="size-3.5" />}
                加载更多
              </Button>
            ) : load.limit >= AUDIT_MAX && load.entries.length >= AUDIT_MAX ? (
              <span className="text-caption text-ink-3">最多只能显示最近 {AUDIT_MAX} 条（服务端单次上限）</span>
            ) : (
              <span className="text-caption text-ink-3">已经是全部记录</span>
            )}
          </div>
        </div>
      )}
    </>
  );
}
