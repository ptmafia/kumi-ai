import { Fragment, useRef, useState, type ReactNode } from "react";
import { Bot, Eye, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { canEdit as canEditRole } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { useAgentActions } from "../agentActions";
import { deleteBlockedReason } from "../listModel";
import { FIELD_LABEL, type DraftKey } from "../model";
import { activeSection, fieldBaseKey, fieldDomId, sectionDomId, sectionLabel, type SectionId } from "../sections";
import { BasicSection, PromptSection } from "./BasicSections";
import { ApprovalSection, CapabilitySection, SubAgentSection } from "./CapabilitySections";
import { useOverwriteConfirm } from "./EditorDialogs";
import { EditorHeader } from "./EditorHeader";
import { MemorySection, RuntimeSection } from "./RuntimeSections";
import { SectionNav } from "./SectionNav";
import { useAgentForm, type SectionProps } from "./useAgentForm";

const motion = (): ScrollBehavior => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/**
 * 点「保存」时校验没过：滚动到第一个出错的字段并聚焦（spec §9.5）。
 * F4（Minor）：出错字段找不到对应的 DOM 元素时（目前 7 个分区都常驻挂载，正常情况下不会发生，
 * 留作以后分区可能变成懒加载/可折叠时的兜底），不能悄无声息什么都不做——用 toast 报一句该修哪个字段。
 */
function focusField(field: string) {
  const el = document.getElementById(fieldDomId(field));
  if (!el) {
    toast.error(`请先修正标出的字段：${FIELD_LABEL[fieldBaseKey(field) as DraftKey] ?? field}`);
    return;
  }
  el.scrollIntoView({ block: "center", behavior: motion() });
  el.focus({ preventScroll: true });
}

/** Agent 编辑器（spec §9）：左边配置。右栏调试对话在 Task 8 接入。 */
export function AgentEditorPage({ data, agentId, refresh }: { data: Bootstrap; agentId: string; refresh: () => Promise<void> }) {
  const isNew = agentId === "new";
  const canEdit = canEditRole(data.workspace.role);
  const original = data.resources.find((r) => r.id === agentId && r.kind === "agent") as Resource<AgentConfig> | undefined;
  // 打开时还在、之后从 bootstrap 里消失：在别处被删了。保留表单内容，但不能再保存
  const everLoaded = useRef(!!original);
  if (original) everLoaded.current = true;
  const removed = !isNew && !original && everLoaded.current;
  const scrollRef = useRef<HTMLDivElement>(null);
  // F5（Minor）：点锚点触发的平滑滚动进行中，onScroll 也会按当前（还没滚到位的）位置反复重算高亮，
  // 把 jump() 刚设的高亮又改掉；越靠底部的分区越容易在滚动过程中提前满足"已到底部"，被错误地改成最后一个分区。
  // 滚动动画结束前锁住，不让 onScroll 覆盖。
  const jumpLock = useRef(false);
  const unlockJump = useRef<() => void>(() => {});
  const [active, setActive] = useState<SectionId>("basic");
  const overwrite = useOverwriteConfirm();
  const form = useAgentForm({ original, isNew, resources: data.resources, refresh, askOverwrite: overwrite.ask, onInvalid: focusField });
  const actions = useAgentActions({ data, refresh, onDeleted: () => go({ name: "agents" }) });

  const saveAgent = async (): Promise<Resource<AgentConfig> | null> => {
    const saved = await form.save();
    if (saved && isNew) {
      replaceRoute({ name: "agent", agentId: saved.id });
      return null;
    }
    return saved;
  };

  const props: SectionProps = { form, readOnly: !canEdit, data, agentId };
  const d = form.draft;
  const sections: { id: SectionId; count?: number; node: ReactNode }[] = [
    { id: "basic", node: <BasicSection {...props} /> },
    { id: "prompt", node: <PromptSection {...props} /> },
    { id: "capabilities", count: d.skillIds.length + d.toolIds.length + d.mcpIds.length, node: <CapabilitySection {...props} /> },
    { id: "subagents", count: d.subAgentIds.length, node: <SubAgentSection {...props} /> },
    { id: "approvals", count: d.autoApprove.length, node: <ApprovalSection {...props} /> },
    { id: "memory", node: <MemorySection {...props} /> },
    { id: "runtime", node: <RuntimeSection {...props} /> },
  ];

  const onScroll = () => {
    if (jumpLock.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const tops = sections.map((s) => ({ id: s.id, top: document.getElementById(sectionDomId(s.id))?.offsetTop ?? 0 }));
    const next = activeSection(tops, el.scrollTop, el.scrollTop + el.clientHeight >= el.scrollHeight - 4);
    if (next) setActive(next);
  };
  const jump = (id: SectionId) => {
    unlockJump.current(); // 上一次 jump 的锁还没解除就点了下一个锚点：先解掉，不留旧的监听器 / 定时器
    const el = scrollRef.current;
    jumpLock.current = true;
    setActive(id);
    document.getElementById(sectionDomId(id))?.scrollIntoView({ behavior: motion(), block: "start" });
    const unlock = () => {
      jumpLock.current = false;
      el?.removeEventListener("scrollend", unlock);
    };
    unlockJump.current = unlock;
    // scrollend 不是所有浏览器都支持（m2-facts 未提及，按现有全局约束不引入新依赖做 polyfill）；
    // 不支持时用固定延时兜底——t5 实测无头 Chrome 里平滑滚动到底部约需 700-750ms 才稳定。
    if (el && "onscrollend" in window) el.addEventListener("scrollend", unlock, { once: true });
    else setTimeout(unlock, 800);
  };

  if (isNew && !canEdit)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={Bot}
          title="查看者无法新建 Agent"
          description="需要新建请联系工作空间的所有者或编辑者。"
          action={
            <Button variant="secondary" onClick={() => go({ name: "agents" })}>
              返回 Agent 列表
            </Button>
          }
        />
      </div>
    );
  if (!isNew && !original && !everLoaded.current)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={Bot}
          title="Agent 不存在"
          description="它可能已被移除。"
          action={<Button onClick={() => go({ name: "agents" })}>返回 Agent 列表</Button>}
        />
      </div>
    );

  const title = d.name.trim() || (isNew ? "新建 Agent" : "未命名 Agent");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorHeader
        name={title}
        color={d.color}
        status={d.status}
        isNew={isNew}
        canEdit={canEdit}
        savedAt={original?.updatedAt ?? null}
        saving={form.saving}
        saveDisabledReason={removed ? "这个 Agent 已被删除，无法保存" : form.canSave ? null : "没有需要保存的更改"}
        onBack={() => go({ name: "agents" })}
        onToggleStatus={() => form.set("status", d.status === "ready" ? "draft" : "ready")}
        onSave={() => void saveAgent()}
        onCopy={original ? () => void actions.copy(original) : undefined}
        copyLabel={form.dirty ? "复制已保存的配置" : "复制"}
        onDelete={original ? () => actions.askDelete(original) : undefined}
        deleteBlockedReason={original ? deleteBlockedReason(original.id, data.sessions) : null}
      />
      {!canEdit && (
        <p role="note" className="mx-5 mt-3 mb-0 flex items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
          <Eye aria-hidden className="size-4 shrink-0 text-ink-3" />
          你是查看者：可以查看全部配置，但不能修改。需要编辑请联系工作空间所有者。
        </p>
      )}
      {removed && (
        <p role="alert" className="mx-5 mt-3 mb-0 flex items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          这个 Agent 已在别处被删除。表单里的内容还在，但已经无法保存。
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <section aria-label="Agent 配置" className="relative flex min-w-0 flex-1 flex-col">
          <SectionNav items={sections.map((s) => ({ id: s.id, label: sectionLabel(s.id), count: s.count }))} active={active} onJump={jump} />
          <div ref={scrollRef} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-24">
            <div className="mx-auto w-full max-w-[680px]">
              {sections.map((s) => (
                <Fragment key={s.id}>{s.node}</Fragment>
              ))}
            </div>
          </div>
        </section>
      </div>
      {overwrite.dialog}
      {actions.dialogs}
    </div>
  );
}
