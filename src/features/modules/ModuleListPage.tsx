import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { StatusPill, type Tone } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Route } from "@/app/routes";
import { go } from "@/app/useRoute";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { searchItems } from "../../../shared/match.ts";
import { OFFICIAL_MODULES, type ModuleId } from "../../../shared/modules/registry.ts";
import { MODULE_ICON, MODULE_LABEL } from "./entries";

/** 列表的一行（各模块把自己的接口结果映射成它） */
export type ModuleListRow = {
  id: string;
  name: string;
  status: { label: string; tone: Tone };
  /** 名字下面的一行小字（「8 题 · 12 份答卷」） */
  detail?: string;
  updatedAt: number;
  ownerName?: string;
};

/**
 * Kumi 自带模块的列表页骨架（表单、落地页共用，设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §3）：
 * 页头（模块名 + 一句说明 +「新建」）、搜索、表格（名称、状态、更新时间、所有者），点一行进编辑器。
 * 数据由各模块给（load）；空时说清这里会有什么、给「新建」。查看者没有「新建」。
 */
export function ModuleListPage({
  module,
  load,
  canCreate,
  newRoute,
  rowRoute,
  emptyDescription,
  newLabel: newLabelProp,
  emptyTitle,
  statusHeader,
  rowMenu,
  reloadKey,
}: {
  module: ModuleId;
  load: () => Promise<ModuleListRow[]>;
  canCreate: boolean;
  newRoute: Route;
  rowRoute: (id: string) => Route;
  emptyDescription: string;
  /** 新建按钮与空状态标题（不给按表单 / 落地页的说法） */
  newLabel?: string;
  emptyTitle?: string;
  /** 状态列的表头（企划叫「进度」） */
  statusHeader?: string;
  /** 每行最右的「更多」菜单（企划：复制、共享、移到回收站）；reload 重新取列表 */
  rowMenu?: (row: ModuleListRow, reload: () => Promise<void>) => ReactNode;
  /** 变了就重新取列表（行菜单之外的地方改了数据，例如回收站里撤销） */
  reloadKey?: number;
}) {
  const label = MODULE_LABEL[module]();
  const Icon = MODULE_ICON[module];
  const description = t(OFFICIAL_MODULES.find((m) => m.id === module)!.description);
  const newLabel = newLabelProp ?? (module === "form" ? t("新建表单") : t("新建落地页"));
  const [rows, setRows] = useState<ModuleListRow[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const reload = useCallback(async () => {
    setError("");
    try {
      setRows(await load());
    } catch (e) {
      setRows(null);
      setError((e as Error).message);
    }
  }, [load]);
  useEffect(() => void reload(), [reload, reloadKey]);
  const shown = useMemo(() => (rows && query.trim() ? searchItems(rows, query.trim(), (r) => ({ name: r.name, description: r.detail })) : (rows ?? [])), [rows, query]);
  const create = canCreate ? (
    <Button onClick={() => go(newRoute)} data-module-new={module}>
      <Plus />
      {newLabel}
    </Button>
  ) : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-module-list={module}>
      <PageHeader title={label} description={description} actions={create}>
        {rows && rows.length > 0 && <SearchInput value={query} onChange={setQuery} placeholder={t("按名称搜索")} className="w-full max-w-72" />}
      </PageHeader>
      {error ? (
        <div role="alert" className="mx-4 flex flex-wrap items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg md:mx-8">
          <span className="min-w-0 flex-1">{t("列表加载失败：{error}", { error })}</span>
          <Button size="sm" variant="secondary" onClick={() => void reload()}>
            {t("重试")}
          </Button>
        </div>
      ) : !rows ? (
        <div className="mx-4 flex flex-col gap-2 md:mx-8" aria-label={t("加载中…")}>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState icon={Icon} title={emptyTitle ?? (module === "form" ? t("还没有表单") : t("还没有落地页"))} description={emptyDescription} action={create} />
      ) : shown.length === 0 ? (
        <div className="mx-4 mb-4 rounded-lg border border-border-soft bg-surface px-4 py-6 text-center md:mx-8">
          <p className="m-0 text-ui text-ink-2">{t("没有匹配「{q}」的结果", { q: query.trim() })}</p>
          <Button variant="ghost" size="sm" className="mt-1" onClick={() => setQuery("")}>
            {t("清空搜索")}
          </Button>
        </div>
      ) : (
        <div className="mx-4 mb-8 overflow-hidden rounded-lg border border-border-soft bg-surface md:mx-8">
          <Table aria-label={label} className="min-w-[640px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("名称")}</TableHead>
                <TableHead>{statusHeader ?? t("状态")}</TableHead>
                <TableHead>{t("更新时间")}</TableHead>
                <TableHead>{t("所有者")}</TableHead>
                {rowMenu && <TableHead className="w-10"><span className="sr-only">{t("操作")}</span></TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.id} data-module-row={r.id} className="cursor-pointer" onClick={() => go(rowRoute(r.id))}>
                  <TableCell className="max-w-0 w-1/2">
                    {/* 名字是真正的按钮：键盘 Tab 到、回车打开；整行点也能打开 */}
                    <button type="button" className="relative hit-area block max-w-full text-left text-ui font-medium text-ink outline-none focus-visible:shadow-focus" onClick={(e) => (e.stopPropagation(), go(rowRoute(r.id)))}>
                      <span className="block truncate">{r.name || t("未命名")}</span>
                    </button>
                    {r.detail && <span className="block truncate text-caption text-ink-3">{r.detail}</span>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <StatusPill tone={r.status.tone}>{r.status.label}</StatusPill>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-ink-3 tabular-nums" title={formatFullTime(r.updatedAt)}>
                    {formatListTime(r.updatedAt)}
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-ink-2">{r.ownerName || "—"}</TableCell>
                  {rowMenu && (
                    <TableCell className="w-10 pr-2" onClick={(e) => e.stopPropagation()}>
                      {rowMenu(r, reload)}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
