import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { api, download } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { go } from "@/app/useRoute";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FilterRow, useStickyBelow } from "@/components/PageHeader";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import {
  AUDIT_ACTION_LABEL,
  appendAuditPage,
  auditActionLabel,
  auditActor,
  auditExportUrl,
  auditRange,
  auditTarget,
  auditTargetRoute,
  auditTime,
  auditUrl,
  firstAuditPage,
  nextCursor,
  withMoreCleared,
  withMoreError,
  type AuditEntry,
  type AuditLoad,
  type AuditLookups,
} from "./audit";

const ALL = "all";

/** 操作人筛选的选项：「全部成员」在最前，成员（第二行邮箱）与 API Key 分组 */
export function auditActorOptions(l: AuditLookups): { options: { value: string; label: string; description?: string; keywords?: string[]; group?: string }[]; groups: { key: string; title: string }[] } {
  return {
    options: [
      { value: ALL, label: t("全部操作人") },
      ...l.members.map((m) => ({ value: m.id, label: m.name, description: m.email, keywords: m.email ? [m.email] : [], group: "members" })),
      ...l.keys.map((k) => ({ value: `api-key:${k.id}`, label: t("API Key · {name}", { name: k.name }), group: "keys" })),
    ],
    groups: [
      { key: "members", title: t("成员") },
      { key: "keys", title: "API Key" },
    ],
  };
}

/**
 * 设置 · 操作审计（spec §12.4，日文评审第 5 条）：操作人与对象显示名字（服务端按批补上，资产可点开），
 * 操作显示可读标签（原始代码放在提示里），时间精确到秒；按期间、操作人、操作筛选；导出 CSV（同样的筛选）。只有所有者进得来。
 */
export function AuditPage({ data }: { data: Bootstrap }) {
  // 表头高度算进滚动容器的 scroll-padding：Tab 到某一行的链接时，那一行停在表头下面
  const stickyHead = useStickyBelow<HTMLTableSectionElement>();
  const [load, setLoad] = useState<AuditLoad>({ status: "loading" });
  const [more, setMore] = useState(false);
  const [lookups, setLookups] = useState<AuditLookups>({ members: [], keys: [], resources: data.resources });
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [actor, setActor] = useState(ALL);
  const [action, setAction] = useState(ALL);
  const filter = useMemo(
    () => ({ ...auditRange(fromDay, toDay), ...(actor !== ALL ? { actor } : {}), ...(action !== ALL ? { action } : {}) }),
    [fromDay, toDay, actor, action],
  );
  const filtered = !!(fromDay || toDay || actor !== ALL || action !== ALL);
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    setExporting(true);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      await download(auditExportUrl(filter, tz), `audit-${auditTime(Date.now()).slice(0, 10).replaceAll("/", "")}.csv`);
    } catch (e) {
      toast.error(t("导出失败：{message}", { message: (e as Error).message }));
    } finally {
      setExporting(false);
    }
  };

  const first = useCallback(() => {
    setLoad({ status: "loading" });
    let live = true;
    api<{ entries: AuditEntry[] }>(auditUrl(null, filter))
      .then((r) => live && setLoad(firstAuditPage(r.entries)))
      .catch((e) => live && setLoad({ status: "error", message: (e as Error).message }));
    return () => {
      live = false;
    };
  }, [filter]);
  useEffect(first, [first]);
  // 名字映射与「操作人」筛选用的两份列表：失败时不挡审计本身，退回服务端给的名字或 ID
  useEffect(() => {
    void Promise.all([api<{ id: string; name: string }[]>("/members").catch(() => []), api<{ id: string; name: string }[]>("/api-keys").catch(() => [])]).then(([members, keys]) =>
      setLookups((l) => ({ ...l, members, keys })),
    );
  }, []);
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
      const r = await api<{ entries: AuditEntry[] }>(auditUrl(before, filter));
      setLoad((l) => appendAuditPage(l, r.entries));
    } catch (e) {
      setLoad((l) => withMoreError(l, (e as Error).message));
    } finally {
      setMore(false);
    }
  };

  return (
    <>
      <SettingsHeader
        title={t("操作审计")}
        description={t("记录工作空间里的每一次操作，谁在什么时候做了什么。操作审计不会自动删除。")}
        action={
          <Button variant="secondary" disabled={exporting} onClick={() => void exportCsv()}>
            {exporting ? <Spinner label={t("正在导出…")} className="size-3.5" /> : <Download />}
            {t("导出 CSV")}
          </Button>
        }
      >
        <FilterRow role="group" aria-label={t("筛选")} layout="grid" className="items-end">
          <label className="flex min-w-0 flex-col gap-1 text-caption text-ink-3">
            {t("开始日期")}
            <Input type="date" className="w-full tabular-nums md:w-40" value={fromDay} max={toDay || undefined} onChange={(e) => setFromDay(e.target.value)} />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-caption text-ink-3">
            {t("结束日期")}
            <Input type="date" className="w-full tabular-nums md:w-40" value={toDay} min={fromDay || undefined} onChange={(e) => setToDay(e.target.value)} />
          </label>
          <div className="flex min-w-0 flex-col gap-1 text-caption text-ink-3 md:w-48">
            {t("操作人")}
            <Pick label={t("操作人")} value={actor} onChange={setActor} {...auditActorOptions(lookups)} />
          </div>
          <div className="flex min-w-0 flex-col gap-1 text-caption text-ink-3 md:w-56">
            {t("操作")}
            <Pick
              label={t("操作")}
              value={action}
              onChange={setAction}
              options={[{ value: ALL, label: t("全部操作") }, ...Object.entries(AUDIT_ACTION_LABEL).map(([value, label]) => ({ value, label }))]}
            />
          </div>
          {filtered && (
            <Button
              variant="ghost"
              className="max-md:col-span-2 max-md:justify-self-start"
              onClick={() => {
                setFromDay("");
                setToDay("");
                setActor(ALL);
                setAction(ALL);
              }}
            >
              {t("清空筛选")}
            </Button>
          )}
        </FilterRow>
      </SettingsHeader>
      {load.status === "loading" && (
        <div className="mx-4 md:mx-8 flex flex-col gap-2" aria-label={t("正在加载审计日志")}>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {load.status === "error" && <LoadError what={t("审计日志")} message={load.message} onRetry={first} />}
      {load.status === "ready" && load.entries.length === 0 &&
        (filtered ? (
          <EmptyState
            className="flex-none"
            icon={ScrollText}
            title={t("没有符合条件的记录")}
            description={t("换个时间范围，或清空筛选。")}
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setFromDay("");
                  setToDay("");
                  setActor(ALL);
                  setAction(ALL);
                }}
              >
                {t("清空筛选")}
              </Button>
            }
          />
        ) : (
          <EmptyState className="flex-none" icon={ScrollText} title={t("暂无审计记录")} description={t("成员改动资产、成员、分享、API Key 或工作空间设置后，这里会出现记录。")} />
        ))}
      {load.status === "ready" && load.entries.length > 0 && (
        // 宽屏不裁切（overflow-visible），表头才能贴在页头下面；窄屏表格整体横向滚动，表头随表格滚走
        <div className="mx-4 md:mx-8 mt-3 mb-6 shrink-0 overflow-hidden rounded-lg border border-border-soft bg-surface md:overflow-visible">
          {/* 表格有最小宽度：窄屏整体横向滚动，而不是把每列挤成一字一行 */}
          <Table aria-label={t("审计日志")} className="min-w-[720px]" containerClassName="md:overflow-visible">
            {/* 宽屏表头贴在页头下面；窄屏表格在横向滚动容器里，表头随表格走 */}
            <TableHeader ref={stickyHead} className="z-10 bg-surface md:sticky md:top-(--page-header-h)">
              <TableRow>
                <TableHead>{t("时间")}</TableHead>
                <TableHead>{t("操作人")}</TableHead>
                <TableHead>{t("操作")}</TableHead>
                <TableHead>{t("对象")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {load.entries.map((e) => {
                const who = auditActor(e.userId, lookups, e.actorName);
                const target = auditTarget(e, lookups);
                const open = auditTargetRoute(e);
                return (
                  <TableRow key={e.id}>
                    <TableCell className="whitespace-nowrap text-ink-3 tabular-nums" title={formatFullTime(e.createdAt)}>
                      {auditTime(e.createdAt)}
                    </TableCell>
                    <TableCell className={cn("whitespace-nowrap", who.mono && "font-mono text-caption")}>{who.text}</TableCell>
                    <TableCell>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span tabIndex={0} className="relative hit-area rounded-md outline-none focus-visible:shadow-focus">
                            {auditActionLabel(e.action, e.detail)}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          <span className="font-mono">{e.action}</span>
                        </TooltipContent>
                      </Tooltip>
                    </TableCell>
                    <TableCell className={cn("min-w-48", target.mono ? "break-all font-mono text-caption" : "break-words")}>
                      {open ? (
                        <button type="button" className="relative hit-area rounded-md text-left text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:shadow-focus" onClick={() => go(open)}>
                          {target.text}
                        </button>
                      ) : (
                        target.text
                      )}
                    </TableCell>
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
                  {more && <Spinner aria-hidden className="size-3.5" />}
                  {more ? t("正在加载…") : t("重试")}
                </Button>
              </>
            ) : load.hasMore ? (
              <Button size="sm" variant="secondary" disabled={more} onClick={() => void loadMore(load.entries)}>
                {more && <Spinner aria-hidden className="size-3.5" />}
                {more ? t("正在加载…") : t("加载更多")}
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
