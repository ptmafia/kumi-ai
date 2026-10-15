import { useCallback, useEffect, useState } from "react";
import { AlarmClock, Radar, Sparkles } from "lucide-react";
import { api } from "@/api";
import { FilterRow, PageHeader } from "@/components/PageHeader";
import { FilterChips } from "@/components/FilterChips";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { askKumi } from "@/features/home/openKumi";
import { go } from "@/app/useRoute";
import { toHash, type AutomationTab } from "@/app/routes";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AutomationList, AutomationListItem } from "../../../shared/automations";
import { EXAMPLES, filterItems, lastText, sortItems, statusOf, triggerText, whenText } from "./model";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; list: AutomationList };

/** 触发方式的小图块：按条件 = 雷达（盯数），按时间 = 闹钟（与资产类型图标一致） */
export function TriggerTile({ trigger, className }: { trigger: AutomationListItem["trigger"]; className?: string }) {
  const Icon = trigger === "condition" ? Radar : AlarmClock;
  return (
    <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-md", trigger === "condition" ? "bg-warn-bg text-warn-fg" : "bg-info-bg text-info-fg", className)}>
      <Icon className="size-4" />
    </span>
  );
}

/**
 * 自动化 #/automations（设计 docs/superpowers/specs/2026-10-15-automations-design.md，效果图「列表」）：
 * 按时间的与按条件的（本体自动规则）放在一起；每行看得到在做什么、什么时候跑、最近一次、状态；出问题时直接写原因和怎么恢复。
 * 新建都在对话里：右上「让 Kumi 新建」与空状态 / 页底的例子都是预填进 Kumi 的一句话。
 */
export function AutomationsPage({ tab = "all" }: { tab?: AutomationTab }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const load = useCallback(async () => {
    try {
      setState({ status: "ready", list: await api<AutomationList>("/automations") });
    } catch (e) {
      setState({ status: "error", message: (e as Error).message });
    }
  }, []);
  useEffect(() => void load(), [load]);
  const list = state.status === "ready" ? state.list : null;
  const items = list ? sortItems(filterItems(list.items, tab)) : [];
  const setTab = (v: AutomationTab) => go(v === "all" ? { name: "automations" } : { name: "automations", tab: v });
  const counts = list?.counts;
  const tabs: { value: AutomationTab; label: string; count?: number }[] = [
    { value: "all", label: t("全部"), count: counts?.all },
    { value: "mine", label: t("automations::我建的"), count: counts?.mine },
    { value: "active", label: t("运行中"), count: counts?.active },
    { value: "paused", label: t("已暂停"), count: counts?.paused },
  ];
  const examples = (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-ui text-ink-3">{t("也可以直接在对话里说：")}</p>
      <ul aria-label={t("例子")} className="m-0 flex list-none flex-wrap gap-2 p-0">
        {EXAMPLES.map((e) => (
          <li key={e}>
            <button type="button" onClick={() => askKumi(t(e))} className="relative hit-area rounded-full border border-border-strong bg-surface px-3 py-1 text-left text-ui text-ink-2 outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus">
              {t(e)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={t("kind::自动化")}
        description={t("让 Kumi 按时间或条件替你做事：盯数、出报告、提醒你处理。")}
        actions={
          <Button onClick={() => askKumi(t("帮我新建一个自动化："))}>
            <Sparkles />
            {t("让 Kumi 新建")}
          </Button>
        }
      >
        <FilterRow>
          <FilterChips aria-label={t("范围")} value={tab} onChange={setTab} options={tabs} />
        </FilterRow>
      </PageHeader>
      <div className="mx-4 mt-1 mb-8 flex max-w-[1040px] flex-col gap-5 md:mx-8">
        {state.status === "loading" ? (
          <div aria-busy className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4">
            <span className="sr-only">{t("正在加载…")}</span>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : state.status === "error" ? (
          <EmptyState
            compact
            title={t("自动化加载失败")}
            description={state.message}
            action={
              <Button variant="secondary" size="sm" onClick={() => void load()}>
                {t("重试")}
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={AlarmClock}
            title={tab === "all" ? t("还没有自动化") : tab === "mine" ? t("你还没建过自动化") : tab === "active" ? t("没有在运行的自动化") : t("没有暂停的自动化")}
            description={tab === "all" || tab === "mine" ? t("在对话里说一句「每周一 10 点把上周投放复盘发给我」，Kumi 起草好、你确认就开始运行。") : undefined}
            action={tab === "all" || tab === "mine" ? examples : undefined}
          />
        ) : (
          <>
            <ul aria-label={t("kind::自动化")} className="m-0 flex list-none flex-col overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
              {items.map((it) => (
                <AutomationRow key={it.id} it={it} />
              ))}
            </ul>
            {tab === "all" && examples}
          </>
        )}
      </div>
    </div>
  );
}

/** 列表的一行（渲染测试也用） */
export function AutomationRow({ it }: { it: AutomationListItem }) {
  const st = statusOf(it);
  const last = lastText(it);
  return (
    <li className="border-b border-divider last:border-b-0" data-automation={it.id}>
      <a
        href={toHash({ name: "automation", id: it.id })}
        className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5 px-4 py-3.5 text-ink no-underline outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus min-[900px]:grid-cols-[28px_minmax(0,1fr)_170px_200px_96px] min-[900px]:items-center"
      >
        <TriggerTile trigger={it.trigger} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-ui font-semibold text-ink" title={it.title} data-user-content>
            {it.title}
          </span>
          <span className="line-clamp-2 text-caption text-ink-3 min-[900px]:truncate" data-user-content>
            {it.description}
          </span>
        </span>
        {/* 窄屏：状态在右上，时间与最近一次在名字下面 */}
        <span className="col-start-3 row-start-1 justify-self-end min-[900px]:col-start-5">
          <StatusPill tone={st.tone} title={st.reason || undefined}>
            {st.label}
          </StatusPill>
        </span>
        {/* 窄屏：时间与触发方式并成一行（「每天 09:00 检查 · 按条件 · 公共本体」）；宽屏两行 */}
        <span className="col-span-2 col-start-2 flex min-w-0 flex-wrap gap-x-2 text-caption text-ink-2 min-[900px]:col-span-1 min-[900px]:col-start-3 min-[900px]:row-start-1 min-[900px]:flex-col min-[900px]:flex-nowrap">
          <span className="truncate">{whenText(it)}</span>
          <span className="truncate text-ink-4">{triggerText(it)}</span>
        </span>
        <span className="col-span-2 col-start-2 flex min-w-0 flex-col text-caption min-[900px]:col-span-1 min-[900px]:col-start-4 min-[900px]:row-start-1">
          <span className={cn("truncate", last.tone === "warn" ? "text-warn-fg" : "text-ink-2")} title={it.last ? formatFullTime(it.last.at) : undefined}>
            {last.line}
          </span>
          {(st.reason || last.sub) && <span className={cn("line-clamp-2 min-[900px]:truncate", st.reason ? "text-warn-fg" : "text-ink-4")}>{st.reason || last.sub}</span>}
        </span>
      </a>
    </li>
  );
}
