import { useEffect, useRef, useState } from "react";
import { Brain, Plus } from "lucide-react";
import { toast } from "sonner";
import { api, del, put } from "@/api";
import type { Bootstrap, Resource } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { Combobox } from "@/components/Combobox";
import { PermissionNote } from "@/components/PermissionNote";
import { StickyBar } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { MemoryCard } from "./MemoryCard";
import { MemoryDrawer } from "./MemoryDrawer";
import { filterMemories, memoryFilterOptions, splitMemoryFilters, memoryScopeLabel, memoryScopeOptionsKey, memorySourceLabel, memoryTogglePayload, type MemoryScopeFilter } from "./memory";
import { t } from "@/lib/i18n";

/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-base（180ms））。修复第 1 轮 F3：抽屉关闭后先播完动画再卸载，对齐 ConnectionsTab.tsx 的做法。 */
const DRAWER_EXIT_MS = 180;

/** 「记忆」Tab（spec §10.6、基线 §4）：卡片网格 + 范围筛选；编辑者及以上可以增删改和启停。 */
export function MemoryTab({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<MemoryScopeFilter>("all");
  // key 用打开次数，只在 openDrawer 时递增：180ms 退场动画期间重新打开，拿到的是新实例，不会复用旧草稿（F3）
  const opened = useRef(0);
  const [drawer, setDrawer] = useState<{ key: number; id: string | null } | null>(null);
  // 关闭后是否仍然渲染 MemoryDrawer：open={!!drawer} 先触发 Sheet 的退场动画，
  // mounted 延迟 180ms 才变 false，动画播完再真正卸载（F3，spec §4.4，做法对齐 ConnectionsTab.tsx）。
  const [mounted, setMounted] = useState(false);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUnmountTimer = () => {
    if (unmountTimer.current) {
      clearTimeout(unmountTimer.current);
      unmountTimer.current = null;
    }
  };
  useEffect(() => clearUnmountTimer, []);
  const openDrawer = (id: string | null) => {
    clearUnmountTimer();
    setMounted(true);
    setDrawer({ key: ++opened.current, id });
  };
  const closeDrawer = () => {
    setDrawer(null);
    clearUnmountTimer();
    unmountTimer.current = setTimeout(() => setMounted(false), DRAWER_EXIT_MS);
  };
  // 关闭动画期间 drawer 已经是 null，标题和正文要继续显示刚才那一项（与下面删除确认框的 shown 同一个办法）
  const lastDrawer = useRef<typeof drawer>(null);
  if (drawer) lastDrawer.current = drawer;
  const slot = drawer ?? lastDrawer.current;
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const [toggling, setToggling] = useState<Record<string, boolean>>({});
  const shown = useRef<Resource | null>(null);
  const memories = data.resources.filter((r) => r.kind === "memory");
  const agents = data.resources.filter((r) => r.kind === "agent");
  const options = memoryFilterOptions(memories, agents);
  const split = splitMemoryFilters(options);
  // 选中的 Agent 已经没有记忆了（刚删掉最后一条）：回到"全部"。
  // 依赖不能直接放 options：那是每次渲染都重新算出来的新数组，会让这个 effect 每次渲染都重跑（修复第 1 轮 F2）
  const optionsKey = memoryScopeOptionsKey(options);
  useEffect(() => {
    if (!options.some((o) => o.value === scope)) setScope("all");
  }, [optionsKey, scope]);
  const list = filterMemories(memories, scope, query);
  const editingMemory = slot?.id ? (memories.find((m) => m.id === slot.id) ?? null) : null;
  const target = deleting ?? shown.current;

  const toggle = async (m: Resource, enabled: boolean) => {
    setToggling((t) => ({ ...t, [m.id]: true }));
    try {
      // 立即生效，成功时不提示（基线 §4）。先取这条记忆的最新一份、只改 enabled（终审 M1）：列表快照可能已经过期，
      // 整份发回去会把别处改过的正文冲掉
      const latest = await api<Resource>(`/resources/${m.id}`);
      await put(`/resources/${m.id}`, memoryTogglePayload(latest, enabled));
      await refresh().catch(() => {});
    } catch (e) {
      toast.error(t("切换失败：{error}", { error: (e as Error).message }));
    } finally {
      setToggling(({ [m.id]: _done, ...rest }) => rest);
    }
  };

  const add = canEdit ? (
    <Button onClick={() => openDrawer(null)}>
      <Plus />
      {t("添加记忆")}
    </Button>
  ) : null;

  return (
    <>
      {/* 搜索与「添加」贴在页头下面（docs/ui-patterns.md「页头与表头吸顶」） */}
      <StickyBar className="flex items-center gap-2 px-4 md:px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder={t("搜索记忆")} className="w-60" />
        <span className="ml-auto" />
        {add}
      </StickyBar>
      {!canEdit && <PermissionNote className="mx-4 md:mx-8 mb-3">{data.workspace.role === "member" ? t("你是成员：可以查看记忆；添加、修改、启停和删除需要所有者或编辑者权限。") : t("你是查看者：可以查看记忆；添加、修改、启停和删除需要所有者或编辑者权限。")}</PermissionNote>}
      <p className="mx-4 md:mx-8 mt-0 mb-3 text-caption text-ink-3">{t("工作空间共享的记忆，这个工作空间的所有 Agent 都能用；Agent 专属的记忆只对选中的 Agent 生效。")}</p>
      {memories.length > 0 && (
        <div className="mx-4 md:mx-8 mb-3">
          <div className="flex flex-wrap items-center gap-2">
            <FilterChips aria-label={t("按适用范围筛选")} value={scope} onChange={setScope} options={split.chips} />
            {split.agents && (
              <span className="w-64">
                <Combobox
                  label={t("按 Agent 筛选")}
                  placeholder={t("Agent 专属：选择 Agent")}
                  value={scope.startsWith("agent:") ? scope : ""}
                  onChange={(v) => setScope(v as MemoryScopeFilter)}
                  options={split.agents.map((o) => ({ value: o.value, label: o.label, aside: <span className="text-caption tabular-nums text-ink-3">{o.count}</span> }))}
                />
              </span>
            )}
          </div>
        </div>
      )}
      {memories.length === 0 ? (
        <EmptyState
          icon={Brain}
          title={t("还没有长期记忆")}
          description={t("添加品牌背景、指标口径、目标受众或输出偏好。会话历史会单独保存，不会自动变成长期记忆。")}
          action={add ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={query.trim() ? t("没有匹配「{query}」的记忆", { query: query.trim() }) : t("这个范围里还没有记忆")}
          description={query.trim() ? t("换个关键词，或者清空搜索查看全部 {n} 条记忆。", { n: memories.length }) : undefined}
          action={
            query.trim() ? (
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                {t("清空搜索")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div aria-label={t("记忆")} role="list" className="mx-4 md:mx-8 mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((m) => (
            <MemoryCard
              key={m.id}
              name={m.name}
              content={m.data?.content ?? ""}
              enabled={m.data?.enabled !== false}
              scopeLabel={memoryScopeLabel(m, data.resources)}
              sourceLabel={memorySourceLabel(m)}
              updatedAt={m.updatedAt}
              canEdit={canEdit}
              toggling={!!toggling[m.id]}
              onToggle={(v) => void toggle(m, v)}
              onEdit={() => openDrawer(m.id)}
              onDelete={() => {
                shown.current = m;
                setDeleting(m);
              }}
            />
          ))}
        </div>
      )}
      {mounted && slot && <MemoryDrawer key={slot.key} open={!!drawer} memory={editingMemory} agents={agents} refresh={refresh} onClose={closeDrawer} />}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={t("删除记忆「{name}」？", { name: target?.name ?? "" })}
        description={t("删除后无法恢复，之后的会话不会再用到这条记忆；已有会话不受影响。")}
        errorPrefix={t("删除记忆失败：")}
        successMessage={t("记忆已删除")}
        onConfirm={async () => {
          await del(`/resources/${deleting!.id}`);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
