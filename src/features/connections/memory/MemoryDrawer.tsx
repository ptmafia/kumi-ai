import { useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { canSubmitMemory, memoryDraftFrom, memoryDrawerState, toMemoryPayload, validateMemory } from "./memory";

/**
 * 新建 / 编辑记忆（spec §10.3：记忆的抽屉是一张表单，不分页）。字段与限制同基线 §4：标题 ≤80，内容 1–10000，选 Agent 时要再选一个 Agent。
 *
 * 预检 M9：抽屉打开时记下这一份记忆（`original`，只在挂载时取一次）。如果这条记忆之后在别处被删掉，
 * 父组件传入的 `memory` 会按最新的 `data.resources` 变成 null——不能直接拿它当"新建"：标题、保存按钮都要
 * 认得出"这是一条正在编辑、但已经不存在的记忆"，而不是悄悄变成新建表单（参考 AgentEditorPage 的 removed 处理，
 * 同一个预检在 Agent 编辑器里已经修过一次）。草稿内容照旧保留，只是保存被禁用并写明原因。
 */
export function MemoryDrawer({ memory, agents, refresh, onClose }: { memory: Resource | null; agents: Resource[]; refresh: () => Promise<void>; onClose: () => void }) {
  const [original] = useState(memory);
  const [base] = useState(() => memoryDraftFrom(memory, agents));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  // 这条记忆在打开抽屉之后、保存之前，在别处被删掉了：original 还记得它，最新的 memory 已经找不到了（预检 M9）
  const { deletedElsewhere, title, saveDisabledReason } = memoryDrawerState(original, memory, dirty);
  // 已经没法保存了，"放弃未保存的更改"这个确认没有意义，也没有改动可丢——关闭前不用再拦一次
  const guard = useDiscardGuard({ active: dirty && !deletedElsewhere, onDiscard: onClose });
  const all = validateMemory(draft, agents);
  const errors = tried ? all : {};
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));
  // 能不能提交：按 Enter、点「保存」共用同一个判断（F1，Task 2 的教训）
  const canSubmit = canSubmitMemory({ deletedElsewhere, saving, hasMemory: !!memory, dirty });
  // 挡住重入：按 Enter、点「保存」都可能在保存进行中再触发一次
  const submitting = useRef(false);

  const save = async () => {
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    try {
      setTried(true);
      const first = (["name", "content", "agentId"] as const).find((k) => all[k]);
      if (first) {
        document.getElementById(`memory-${first}`)?.focus();
        return;
      }
      setSaving(true);
      try {
        const body = toMemoryPayload(draft, memory);
        if (memory) await put(`/resources/${memory.id}`, body);
        else await post("/resources", body);
        await refresh().catch(() => {});
        toast.success("记忆已保存");
        onClose();
      } catch (e) {
        toast.error(`保存记忆失败：${(e as Error).message}`);
      } finally {
        setSaving(false);
      }
    } finally {
      submitting.current = false;
    }
  };

  return (
    <>
      <Drawer
        open
        onClose={guard.requestClose}
        busy={saving}
        eyebrow="记忆"
        title={title}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
              取消
            </Button>
            <span title={saveDisabledReason ?? undefined} className="inline-flex">
              <Button type="submit" form="memory-form" disabled={!canSubmit}>
                {saving && <Spinner label="保存中" className="size-3.5" />}
                保存
              </Button>
            </span>
          </div>
        }
      >
        {deletedElsewhere && (
          <p role="alert" className="mt-0 mb-4 flex items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
            <TriangleAlert aria-hidden className="size-4 shrink-0" />
            这条记忆已在别处被删除。表单里的内容还在，但已经无法保存。
          </p>
        )}
        <form
          id="memory-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit) return;
            void save();
          }}
        >
          <FormRow id="memory-name" label="标题" error={errors.name} counter={`${draft.name.length} / 80`}>
            {(a) => <Input {...a} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="例如：品牌与目标受众" />}
          </FormRow>
          <FormRow id="memory-content" label="内容" help="记录确定的业务事实，避免保存密码、Token 或其他凭证。" error={errors.content} counter={`${draft.content.length} / 10000`}>
            {(a) => <Textarea {...a} rows={8} value={draft.content} onChange={(e) => set("content", e.target.value)} />}
          </FormRow>
          <FormRow id="memory-scope" label="适用范围">
            {(a) => (
              <Pick
                {...a}
                label="适用范围"
                value={draft.scope}
                onChange={(v) => set("scope", v as "workspace" | "agent")}
                options={[
                  { value: "workspace", label: "工作空间共享" },
                  { value: "agent", label: "指定 Agent" },
                ]}
              />
            )}
          </FormRow>
          {draft.scope === "agent" && (
            <FormRow id="memory-agentId" label="选择 Agent" error={errors.agentId}>
              {(a) => <Pick {...a} label="选择 Agent" value={draft.agentId} onChange={(v) => set("agentId", v)} options={agents.map((g) => ({ value: g.id, label: g.name }))} />}
            </FormRow>
          )}
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
