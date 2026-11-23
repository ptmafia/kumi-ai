import { useRef, useState } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { FormRow } from "@/components/FormRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { useRemoteChange } from "@/components/useRemoteChange";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { canSubmitMemory, memoryDraftFrom, memoryDrawerState, toMemoryPayload, validateMemory } from "./memory";
import { t } from "@/lib/i18n";

/**
 * 抽屉底栏：取消 + 保存。禁用原因用可见文字写出来，不止靠 title（修复第 1 轮 F1，违反 M3 全局约束
 * "有权限但条件不满足：控件 disabled，原因用可见文字写出来（不用 title）"）；title 保留作兜底，
 * 悬停时也能看到同一句话，但不是唯一的传达渠道。单独导出是因为 MemoryDrawer 套了 Drawer → Sheet →
 * Radix Portal，renderToStaticMarkup 测不出真实 DOM（ConfirmDialog.tsx 顶部注释同样的问题）；
 * 这段本身不含 Portal，可以单独用 renderToStaticMarkup 测。
 */
export function MemoryDrawerFooter({
  form,
  saving,
  canSubmit,
  saveDisabledReason,
  onCancel,
}: {
  /** 「保存」提交的表单 id（scripts/lint-form-buttons.mjs 的 SUBMIT_COMPONENTS 按它认关联） */
  form: string;
  saving: boolean;
  canSubmit: boolean;
  saveDisabledReason: string | null;
  onCancel: () => void;
}) {
  return (
    <>
      {saveDisabledReason && <span className="text-caption text-ink-3">{saveDisabledReason}</span>}
      <Button variant="secondary" disabled={saving} onClick={onCancel}>
        {t("取消")}
      </Button>
      <Button type="submit" form={form} disabled={!canSubmit} title={saveDisabledReason ?? undefined}>
        {saving && <Spinner aria-hidden className="size-3.5" />}
        {saving ? t("保存中…") : t("保存")}
      </Button>
    </>
  );
}

/**
 * 新建 / 编辑记忆（spec §10.3：记忆的抽屉是一张表单，不分页）。字段与限制同基线 §4：标题 ≤80，内容 1–10000；范围不在抽屉里选，由打开它的地方定（fixed）。
 *
 * 预检 M9：抽屉记着最近一次见到的这一份记忆（useRemoteChange 的 `known`）。如果这条记忆之后在别处被删掉，
 * 父组件传入的 `memory` 会按最新的 `data.resources` 变成 null——不能直接拿它当"新建"：标题、保存按钮都要
 * 认得出"这是一条正在编辑、但已经不存在的记忆"，而不是悄悄变成新建表单（参考 AgentEditorPage 的 removed 处理，
 * 同一个预检在 Agent 编辑器里已经修过一次）。草稿内容照旧保留，只是保存被禁用并写明原因。
 * 终审 M1：别处改过（比如 Agent 运行时更新了这条记忆）而表单没有改动时直接换成最新版本；有改动时顶部提示、保存前确认覆盖。
 *
 * 修复第 1 轮 F3：`open` 由 MemoryPanel 传入——关闭后 MemoryPanel 会把这个组件继续挂载 180ms 播 Sheet 的退场
 * 动画（对齐 ConnectionDrawer 的 F5、spec §4.4），这期间 `open` 是 false：不再算"脏"、不能再提交。
 */
/** 新建时的范围（一致性审查附录 A-7）：从哪儿打开就记到哪儿，抽屉里不再选范围 */
export type MemoryFixedScope = { scope: "workspace" } | { scope: "agent"; agentId: string };

export function MemoryDrawer({
  memory,
  agents,
  fixed,
  open,
  refresh,
  onClose,
}: {
  memory: Resource | null;
  agents: Resource[];
  fixed: MemoryFixedScope;
  /** 是否处于打开状态（F3）：抽屉关闭后调用方会继续渲染这个组件播完退场动画，这时 open 已经是 false。 */
  open: boolean;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const [base, setBase] = useState(() => memoryDraftFrom(memory, agents, fixed));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  // open 参与判断：关闭后（哪怕还在播退场动画）不再算"脏"，关闭确认等都该立刻失效（F3，对齐 ConnectionDrawer 的 F5）
  const dirty = open && JSON.stringify(draft) !== JSON.stringify(base);
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const remote = useRemoteChange({
    resource: memory,
    dirty,
    noun: t("noun::记忆"),
    adopt: (r) => {
      const next = memoryDraftFrom(r, agents, fixed);
      setBase(next);
      setDraft(next);
      setTried(false);
      return JSON.stringify(next) !== JSON.stringify(latestDraft.current);
    },
  });
  // 这条记忆在打开抽屉之后、保存之前，在别处被删掉了：known 还记得它，最新的 memory 已经找不到了（预检 M9）
  const { deletedElsewhere, title, saveDisabledReason } = memoryDrawerState(remote.known, memory, dirty);
  // 已经没法保存了，"放弃未保存的更改"这个确认没有意义，也没有改动可丢——关闭前不用再拦一次
  const guard = useDiscardGuard({ active: dirty && !deletedElsewhere, onDiscard: onClose });
  const all = validateMemory(draft, agents);
  const errors = tried ? all : {};
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));
  // 能不能提交：按 Enter、点「保存」共用同一个判断（F1，Task 2 的教训；F3 把 open 也算了进去）
  const canSubmit = canSubmitMemory({ open, deletedElsewhere, saving, hasMemory: !!memory, dirty });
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
      // 别处改过（M1）：先问要不要覆盖，取消就不保存，草稿留着
      if (!(await remote.confirmOverwrite())) return;
      setSaving(true);
      try {
        const body = toMemoryPayload(draft, memory);
        if (memory) remote.seen(await put<Resource>(`/resources/${memory.id}`, body));
        else await post("/resources", body);
        await refresh().catch(() => {});
        toast.success(t("记忆已保存"));
        onClose();
      } catch (e) {
        toast.error(t("保存记忆失败：{error}", { error: (e as Error).message }));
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
        open={open}
        onClose={guard.requestClose}
        busy={saving}
        eyebrow={t("记忆")}
        title={title}
        footer={<MemoryDrawerFooter form="memory-form" saving={saving} canSubmit={canSubmit} saveDisabledReason={saveDisabledReason} onCancel={guard.requestClose} />}
      >
        {remote.banner}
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
          <FormRow id="memory-name" label={t("标题")} error={errors.name} counter={`${draft.name.length} / 80`}>
            {(a) => <Input {...a} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder={t("例如：品牌与目标受众")} />}
          </FormRow>
          <FormRow id="memory-content" label={t("内容")} help={t("记录已确定的业务事实，不要写入密码、令牌等凭据。")} error={errors.content} counter={`${draft.content.length} / 10000`}>
            {(a) => <Textarea {...a} rows={8} value={draft.content} onChange={(e) => set("content", e.target.value)} />}
          </FormRow>
          {/* 范围不在这里选（附录 A-7）：从「Kumi 助手」打开的是团队记忆，从 Agent 编辑页打开的只给这个 Agent；这里只写明谁会用到 */}
          <p id="memory-agentId" tabIndex={-1} className="m-0 text-caption text-ink-3 outline-none">
            {draft.scope === "workspace" ? t("团队记忆：Kumi 和打开了「记忆」的 Agent 每次对话都会用到。") : t("只有这个 Agent 会用到。")}
            {errors.agentId && <span className="block text-err-fg">{errors.agentId}</span>}
          </p>
        </form>
      </Drawer>
      {guard.dialog}
      {remote.dialog}
    </>
  );
}
