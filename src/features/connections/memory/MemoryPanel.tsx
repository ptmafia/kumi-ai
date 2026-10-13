import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { api, del, put } from "@/api";
import type { Bootstrap, Resource } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { MemoryCard } from "./MemoryCard";
import { MemoryDrawer, type MemoryFixedScope } from "./MemoryDrawer";
import { filterMemories, memoryScopeLabel, memorySourceLabel, memoryTogglePayload, panelMemories, type MemoryPanelOf } from "./memory";
import { t } from "@/lib/i18n";

/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-base（180ms））：抽屉关闭后先播完动画再卸载 */
const DRAWER_EXIT_MS = 180;
/** 条数多于这个才显示搜索框 */
const SEARCH_FROM = 6;

/**
 * 一组记忆（一致性审查附录 A-7：「连接与能力 → 记忆」页签删掉，记忆放回它属于的地方）：
 *   - team：团队记忆（工作空间共享的 + Kumi 自己记下的），在「工作空间设置 → Kumi 助手 → 团队说明」下面；
 *   - agentId：某个 Agent 专属的记忆，在 Agent 编辑页「能力」里。
 * 个人记忆（关于你）在「个性化」，不在这里。卡片头的开关立即生效；编辑者以上可以增删改，其他人只看。
 */
export function MemoryPanel({ data, refresh, of, readOnly = false }: { data: Bootstrap; refresh: () => Promise<void>; of: MemoryPanelOf; readOnly?: boolean }) {
  const canEdit = canEditRole(data.workspace.role) && !readOnly;
  const kumiId = data.assistant?.agentId ?? "";
  const [query, setQuery] = useState("");
  const opened = useRef(0);
  const [drawer, setDrawer] = useState<{ key: number; id: string | null } | null>(null);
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
  const lastDrawer = useRef<typeof drawer>(null);
  if (drawer) lastDrawer.current = drawer;
  const slot = drawer ?? lastDrawer.current;
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const [toggling, setToggling] = useState<Record<string, boolean>>({});
  const shown = useRef<Resource | null>(null);
  const memories = panelMemories(data.resources, of, kumiId);
  const agents = data.resources.filter((r) => r.kind === "agent");
  const list = filterMemories(memories, "all", query);
  const editingMemory = slot?.id ? (memories.find((m) => m.id === slot.id) ?? null) : null;
  const target = deleting ?? shown.current;
  // 新建时范围固定：团队记忆 = 工作空间共享；Agent 页 = 这个 Agent 专属
  const fixed: MemoryFixedScope = "agentId" in of ? { scope: "agent", agentId: of.agentId } : { scope: "workspace" };

  const toggle = async (m: Resource, enabled: boolean) => {
    setToggling((x) => ({ ...x, [m.id]: true }));
    try {
      // 先取最新一份、只改 enabled（终审 M1）：列表快照可能已经过期
      const latest = await api<Resource>(`/resources/${m.id}`);
      await put(`/resources/${m.id}`, memoryTogglePayload(latest, enabled));
      await refresh().catch(() => {});
    } catch (e) {
      toast.error(t("切换失败：{error}", { error: (e as Error).message }));
    } finally {
      setToggling(({ [m.id]: _done, ...rest }) => rest);
    }
  };

  return (
    <div data-memory-panel={"agentId" in of ? "agent" : "team"} className="flex flex-col gap-3">
      {/* 一行：空的时候是说明，多了是搜索框；右边「添加记忆」 */}
      {(memories.length === 0 || memories.length > SEARCH_FROM || canEdit) && (
        <div className="flex flex-wrap items-center gap-2">
          {memories.length === 0 ? (
            <p className="m-0 min-w-48 flex-1 text-caption text-ink-3">
              {"agentId" in of ? t("还没有。这个 Agent 在对话里记下的、或你添加的，会列在这里。") : t("还没有。Kumi 在对话里记下的团队共识、或你添加的品牌背景与口径，会列在这里。")}
            </p>
          ) : memories.length > SEARCH_FROM ? (
            <SearchInput value={query} onChange={setQuery} placeholder={t("搜索记忆")} className="w-60 max-w-full" />
          ) : null}
          {canEdit && (
            <Button variant="secondary" size="sm" className="ml-auto shrink-0" onClick={() => openDrawer(null)}>
              <Plus />
              {t("添加记忆")}
            </Button>
          )}
        </div>
      )}
      {memories.length === 0 ? null : list.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("没有匹配「{query}」的记忆", { query: query.trim() })}</p>
      ) : (
        <div aria-label={t("记忆")} role="list" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {list.map((m) => (
            <MemoryCard
              key={m.id}
              name={m.name}
              content={m.data?.content ?? ""}
              enabled={m.data?.enabled !== false}
              scopeLabel={memoryScopeLabel(m, data.resources, kumiId)}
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
      {mounted && slot && <MemoryDrawer key={slot.key} open={!!drawer} memory={editingMemory} agents={agents} fixed={fixed} refresh={refresh} onClose={closeDrawer} />}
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
    </div>
  );
}
