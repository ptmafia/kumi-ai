import { useEffect, useRef, useState } from "react";
import { Brain, Plus } from "lucide-react";
import { toast } from "sonner";
import { del, put } from "@/api";
import type { Bootstrap, Resource } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { MemoryCard } from "./MemoryCard";
import { MemoryDrawer } from "./MemoryDrawer";
import { filterMemories, memoryFilterOptions, memoryScopeLabel, memorySourceLabel, type MemoryScopeFilter } from "./memory";

/** 「记忆」Tab（spec §10.6、基线 §4）：卡片网格 + 范围筛选；编辑者及以上可以增删改和启停。 */
export function MemoryTab({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<MemoryScopeFilter>("all");
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const [toggling, setToggling] = useState<Record<string, boolean>>({});
  const shown = useRef<Resource | null>(null);
  const memories = data.resources.filter((r) => r.kind === "memory");
  const agents = data.resources.filter((r) => r.kind === "agent");
  const options = memoryFilterOptions(memories, agents);
  // 选中的 Agent 已经没有记忆了（刚删掉最后一条）：回到"全部"
  useEffect(() => {
    if (!options.some((o) => o.value === scope)) setScope("all");
  }, [options, scope]);
  const list = filterMemories(memories, scope, query);
  const editingMemory = editing?.id ? (memories.find((m) => m.id === editing.id) ?? null) : null;
  const target = deleting ?? shown.current;

  const toggle = async (m: Resource, enabled: boolean) => {
    setToggling((t) => ({ ...t, [m.id]: true }));
    try {
      // 立即生效，成功时不提示（基线 §4）
      await put(`/resources/${m.id}`, { kind: "memory", name: m.name, data: { ...m.data, enabled } });
      await refresh().catch(() => {});
    } catch (e) {
      toast.error(`切换失败：${(e as Error).message}`);
    } finally {
      setToggling(({ [m.id]: _done, ...rest }) => rest);
    }
  };

  const add = canEdit ? (
    <Button onClick={() => setEditing({ id: null })}>
      <Plus />
      添加记忆
    </Button>
  ) : null;

  return (
    <>
      <div className="flex items-center gap-2 px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder="搜索记忆" className="w-60" />
        <span className="ml-auto" />
        {add}
      </div>
      {!canEdit && <PermissionNote className="mx-8 mb-3">你是查看者：可以查看记忆；添加、修改、启停和删除需要编辑者或所有者权限。</PermissionNote>}
      <p className="mx-8 mt-0 mb-3 text-caption text-ink-3">工作空间记忆可被当前工作空间的 Agent 使用；专属记忆仅对指定 Agent 生效。</p>
      {memories.length > 0 && (
        <div className="mx-8 mb-3">
          <FilterChips aria-label="按适用范围筛选" value={scope} onChange={setScope} options={options} />
        </div>
      )}
      {memories.length === 0 ? (
        <EmptyState
          icon={Brain}
          title="还没有长期记忆"
          description="添加品牌背景、指标口径、目标受众或输出偏好。会话历史会单独保存，不会自动变成长期记忆。"
          action={add ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={query.trim() ? `没有匹配"${query.trim()}"的记忆` : "这个范围里还没有记忆"}
          description={query.trim() ? `换个关键词，或者清空搜索查看全部 ${memories.length} 条记忆。` : undefined}
          action={
            query.trim() ? (
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                清空搜索
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div aria-label="记忆" role="list" className="mx-8 mb-6 grid grid-cols-3 gap-3">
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
              onEdit={() => setEditing({ id: m.id })}
              onDelete={() => {
                shown.current = m;
                setDeleting(m);
              }}
            />
          ))}
        </div>
      )}
      {editing && <MemoryDrawer key={editing.id ?? "new"} memory={editingMemory} agents={agents} refresh={refresh} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`删除记忆『${target?.name ?? ""}』？`}
        description="删除后将不再注入新的运行。已经存在的历史会话不会被重写。"
        errorPrefix="删除记忆失败："
        successMessage="记忆已删除"
        onConfirm={async () => {
          await del(`/resources/${deleting!.id}`);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
