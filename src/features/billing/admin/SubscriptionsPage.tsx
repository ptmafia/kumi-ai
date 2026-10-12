import { useCallback, useEffect, useRef, useState } from "react";
import { Receipt } from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { StatusPill } from "@/components/StatusPill";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { PLAN_LABEL } from "../../../../shared/billing/plans";
import { adminApi, type AdminFilter, type AdminWorkspaceRow } from "./api";
import { CatalogBlock } from "./CatalogBlock";
import { STATUS_LABEL, num } from "./parts";
import { WorkspaceDrawer } from "./WorkspaceDrawer";

/**
 * 平台管理 · 订阅 #/subscriptions（计费设计 7.4；只有平台管理员能进）：第一块是工作空间的订阅（搜索 + 四个筛选 + 列表，点一行打开右侧抽屉），
 * 第二块是「价目」（套餐与积分包的版本）。不另开分区。
 */
export function SubscriptionsPage({ isPlatformAdmin, focusWorkspace }: { isPlatformAdmin: boolean; /** 平台管理员收到的计费通知点开：直接打开这个工作空间的抽屉 */ focusWorkspace?: string }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<AdminFilter>("all");
  const [rows, setRows] = useState<AdminWorkspaceRow[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(focusWorkspace ?? null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await adminApi.list(q.trim(), filter);
      if (n === seq.current) setRows(r);
    } catch (e) {
      if (n === seq.current) setRows([]);
      toast.error(t("订阅列表加载失败：{error}", { error: (e as Error).message }));
    }
  }, [q, filter]);
  // 搜索输入停 300ms 再查
  useEffect(() => {
    if (!isPlatformAdmin) return;
    const h = setTimeout(() => void load(), q ? 300 : 0);
    return () => clearTimeout(h);
  }, [isPlatformAdmin, load, q]);

  if (!isPlatformAdmin) return <EmptyState icon={Receipt} title={t("只有平台管理员可以管理订阅")} description={t("工作空间的套餐在「工作空间设置 → 套餐与账单」里查看。")} />;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title={t("订阅")} description={t("查看和更改各工作空间的套餐，发放积分、确认到账。所有操作都要填原因，记在被操作的工作空间的操作审计里。")}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <SearchInput className="sm:w-96" value={q} onChange={setQ} placeholder={t("搜索工作空间名称、ID 或所有者邮箱")} />
          <FilterChips
            aria-label={t("筛选")}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t("全部") },
              { value: "awaiting", label: t("待确认到账") },
              { value: "past_due", label: t("逾期") },
              { value: "paused", label: t("已暂停") },
            ]}
          />
        </div>
      </PageHeader>
      <section data-admin-section="workspaces" className="mx-4 mt-2 mb-8 md:mx-8">
        {!rows ? (
          <Skeleton className="h-40" />
        ) : rows.length === 0 ? (
          <EmptyState className="flex-none" compact icon={Receipt} title={q || filter !== "all" ? t("没有符合条件的工作空间") : t("还没有工作空间")} />
        ) : (
          <ul aria-label={t("工作空间")} className="m-0 list-none divide-y divide-divider overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
            {rows.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  data-workspace-row={r.id}
                  onClick={() => setOpenId(r.id)}
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
                >
                  <span className="flex min-w-0 flex-[1_1_14rem] flex-col">
                    <span className="truncate text-ui font-medium text-ink">{r.name}</span>
                    <span className="truncate text-caption text-ink-3">{r.ownerEmail ?? r.id}</span>
                  </span>
                  <span className="w-36 shrink-0 text-ui text-ink-2">
                    {t(PLAN_LABEL[r.plan])}
                    <span className="block text-caption text-ink-3">{t(STATUS_LABEL[r.status])}</span>
                  </span>
                  <span className="w-40 shrink-0 text-caption tabular-nums text-ink-2">
                    {r.total === null ? t("本周期已用 {used} · 不限", { used: num(r.used) }) : t("本周期已用 {used} / {total}", { used: num(r.used), total: num(r.total) })}
                  </span>
                  <span className="flex shrink-0 flex-wrap gap-1.5">
                    {r.awaiting && <StatusPill tone="warn">{t("待确认到账")}</StatusPill>}
                    {r.pastDue && <StatusPill tone="err">{t("逾期")}</StatusPill>}
                    {r.paused && <StatusPill tone="err">{t("已暂停")}</StatusPill>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {rows && rows.length >= 50 && <p className="mt-2 mb-0 text-caption text-ink-3">{t("只显示最近的 50 个，搜索名称、ID 或邮箱可以找到其他的。")}</p>}
      </section>
      <CatalogBlock />
      <WorkspaceDrawer workspaceId={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} />
    </div>
  );
}
