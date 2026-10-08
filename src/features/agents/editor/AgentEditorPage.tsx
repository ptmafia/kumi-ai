import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { AgentEvalSection } from "../../evals/AgentEvalSection";
import { Section } from "./FormField";
import { Bot, FlaskConical, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { Spinner } from "@/components/ui/spinner";
import { useFullResource } from "@/lib/useFullResource";
import { PermissionNote } from "@/components/PermissionNote";
import { Button } from "@/components/ui/button";
import { canEdit as canEditRole, canRun } from "@/app/permissions";
import { toHash } from "@/app/routes";
import { go, replaceRoute } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useViewport } from "@/lib/useViewport";
import { useAgentActions } from "../agentActions";
import { EMPTY_DEBUG, SAVE_AND_RETRY, handoffDraft, peekEditorHandoff, setEditorHandoff, takeEditorHandoff, unsavedBarState, type DebugStatus } from "../debug";
import { deleteBlockedReason } from "../listModel";
import { FIELD_LABEL, joinList, type DraftKey } from "../model";
import { canStartWith, publishBlockers, unpublishImpact } from "../publish";
import { post } from "@/api";
import { activeSection, fieldBaseKey, fieldDomId, sectionDomId, sectionLabel, type SectionId } from "../sections";
import { BasicSection, PromptSection } from "./BasicSections";
import { ApprovalSection, CapabilitySection, SubAgentSection } from "./CapabilitySections";
import { DebugPanel, type DebugHandle } from "./DebugPanel";
import { useOverwriteConfirm } from "./EditorDialogs";
import { EditorHeader } from "./EditorHeader";
import { HistoryDrawer } from "./HistoryDrawer";
import { MemorySection, RuntimeSection } from "./RuntimeSections";
import { landingAfterCreate } from "./saveFlow";
import { SectionNav } from "./SectionNav";
import { UnsavedBar } from "./UnsavedBar";
import { useAgentForm, type SectionProps } from "./useAgentForm";
import { useLeaveConfirm } from "./useLeaveConfirm";
import { ShareDialog } from "../../assets/ShareDialog";

const NEW_AGENT_HASH = toHash({ name: "agent", agentId: "new" });
type Created = { saved: Resource<AgentConfig>; send: string | null };

/** 新建保存成功、但用户已经离开了这一页：只提示，给一个回去的入口（终审 I1） */
const announceCreated = (saved: Resource<AgentConfig>) =>
  toast.success(t("Agent 已保存"), { action: { label: t("打开"), onClick: () => go({ name: "agent", agentId: saved.id }) } });

/** 定位到的控件短暂高亮（ring 不占布局） */
const SECTION_HIGHLIGHT = ["ring-2", "ring-accent-ink", "ring-offset-2"];

const motion = (): ScrollBehavior => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/**
 * 点「保存」时校验没过：滚动到第一个出错的字段并聚焦（spec §9.5）。
 * F4（Minor）：出错字段找不到对应的 DOM 元素时（目前 7 个分区都常驻挂载，正常情况下不会发生，
 * 留作以后分区可能变成懒加载/可折叠时的兜底），不能悄无声息什么都不做——用 toast 报一句该修哪个字段。
 */
function focusField(field: string) {
  const el = document.getElementById(fieldDomId(field));
  if (!el) {
    toast.error(t("请先修正标出的字段：{field}", { field: FIELD_LABEL[fieldBaseKey(field) as DraftKey] ?? field }));
    return;
  }
  el.scrollIntoView({ block: "center", behavior: motion() });
  el.focus({ preventScroll: true });
}

type EditorProps = { data: Bootstrap; agentId: string; section?: SectionId; refresh: () => Promise<void> };

/**
 * bootstrap 里的 Agent 是摘要（不带系统提示词，规模化审查 S-81）：编辑器要全文，先按需取回再挂表单——
 * 表单的初始值、未保存判断、远端改动比较都以全文为准。取回之后再刷新时，新全文回来前沿用上一份（不卸载表单）。
 */
export function AgentEditorPage(props: EditorProps) {
  const summary = props.data.resources.find((r) => r.id === props.agentId && r.kind === "agent") as Resource<AgentConfig> | undefined;
  const { resource: full, error } = useFullResource(summary);
  if (summary && !full)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {error ? (
          <EmptyState icon={Bot} title={t("没能打开这个 Agent")} description={error} action={<Button onClick={() => go({ name: "agents" })}>{t("返回 Agent 列表")}</Button>} />
        ) : (
          <Spinner label={t("正在加载…")} />
        )}
      </div>
    );
  return <AgentEditorView {...props} found={full} />;
}

/** Agent 编辑器（spec §9）：左边约 52% 是配置，右栏是调试对话（DebugPanel，查看者没有）。found = 全文（不存在时 undefined） */
function AgentEditorView({ data, agentId, section, refresh, found }: EditorProps & { found: Resource<AgentConfig> | undefined }) {
  const isNew = agentId === "new";
  const canEdit = canEditRole(data.workspace.role);
  // 新建保存后交接过来的内容（裁定 M2-12，终审 Minor 1、2）：渲染时先读一份给表单和调试框做初始值，下面的 effect 再取走
  const [handoff] = useState(() => peekEditorHandoff(agentId));
  const [mountData] = useState(data);
  // 保存后的 bootstrap 刷新失败了（终审 Minor 2）：拿到新的 bootstrap 之前先用保存结果，不显示"Agent 不存在"
  const original = found ?? (data === mountData ? handoff?.saved : undefined);
  // 打开时还在、之后从 bootstrap 里消失：在别处被删了。保留表单内容，但不能再保存
  const everLoaded = useRef(!!original);
  if (original) everLoaded.current = true;
  const removed = !isNew && !original && everLoaded.current;
  // 页头的"上次保存"：在别处被删之后仍显示最后一次已知的时间
  const lastSavedAt = useRef<number | null>(null);
  if (original) lastSavedAt.current = original.updatedAt;
  const scrollRef = useRef<HTMLDivElement>(null);
  // F5（Minor）：点锚点触发的平滑滚动进行中，onScroll 也会按当前（还没滚到位的）位置反复重算高亮，
  // 把 jump() 刚设的高亮又改掉；越靠底部的分区越容易在滚动过程中提前满足"已到底部"，被错误地改成最后一个分区。
  // 滚动动画结束前锁住，不让 onScroll 覆盖。
  const jumpLock = useRef(false);
  const unlockJump = useRef<() => void>(() => {});
  const [active, setActive] = useState<SectionId>("basic");
  const overwrite = useOverwriteConfirm();
  const form = useAgentForm({
    original,
    isNew,
    resources: data.resources,
    refresh,
    askOverwrite: overwrite.ask,
    onInvalid: focusField,
    initialDraft: (base) => handoffDraft(base, handoff),
    defaultProviderId: data.settings.defaultProviderId,
  });
  const blocking = canEdit && form.dirty && !removed;
  // 离开确认框开着时新建保存成功了：等用户选完再决定换到新地址还是只提示（终审 I1）
  const deferredCreate = useRef<Created | null>(null);
  const mounted = useRef(false);
  const [discarding, setDiscarding] = useState(false);
  const [sharing, setSharing] = useState(false);
  // 发布 / 改回草稿（统一规范：明确的操作 + 检查 + 写清影响的确认；「保存」只保存内容）
  const [publishing, setPublishing] = useState<"publish" | "unpublish" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // 窄屏（< 768px）：编辑区占满宽度，调试区改成覆盖层（宽屏、中屏仍是左右两栏）
  const narrow = useViewport() === "narrow";
  const [debugOpen, setDebugOpen] = useState(false);
  const debugRef = useRef<HTMLElement>(null);
  const debugOpener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!narrow) return setDebugOpen(false);
  }, [narrow]);
  useEffect(() => {
    if (!narrow) return;
    if (debugOpen) {
      // 打开时焦点移到覆盖层里（「关闭」按钮），关上后回到打开它的按钮
      debugOpener.current = document.activeElement as HTMLElement | null;
      debugRef.current?.querySelector<HTMLElement>("[data-debug-close]")?.focus();
    } else debugOpener.current?.focus();
  }, [debugOpen, narrow]);
  const [debugStatus, setDebugStatus] = useState<DebugStatus>(EMPTY_DEBUG);
  const debugHandle = useRef<DebugHandle | null>(null);
  // 新建 Agent 时在调试栏发送的那条输入（裁定 M2-12）：在编辑器页取用，这个组件每次都会挂载（包括"Agent 不存在"），
  // 交接总会被取走、不会残留到之后打开时再被发出（修复 F6）。页面进了"Agent 不存在"就直接丢弃。
  // 放在 effect 里 take：StrictMode 下 effect 会跑两次，只有第一次拿得到
  const [handoffSend, setHandoffSend] = useState<string | null>(null);
  useEffect(() => {
    const h = takeEditorHandoff(agentId);
    if (h?.send && original) setHandoffSend(h.send);
    // 用的是交接来的保存结果（保存后的刷新失败了）：补一次刷新（终审 Minor 2）
    if (h?.saved && !found) void refresh().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时取一次
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const actions = useAgentActions({
    data,
    refresh,
    onDeleted: () => {
      leaveGuard.release();
      go({ name: "agents" });
    },
  });

  const landing = (leaving: boolean) =>
    landingAfterCreate({ mounted: mounted.current, onNewPage: location.hash === NEW_AGENT_HASH, leavePending: leaving });
  /** 新建保存成功后的收尾（终审 I1、Minor 1）：用户还在这一页才换到新地址，并把没保存 / 没发送的内容交给新实例 */
  const landCreated = (c: Created) => {
    if (landing(false) === "announce") return void announceCreated(c.saved);
    // 调试栏里的"保存并发送"：编辑器会以新 id 重新挂载，这条输入交给新实例接着发（裁定 M2-12）
    setEditorHandoff(c.saved.id, { saved: c.saved, send: c.send ?? undefined, debugDraft: debugHandle.current?.draft(), formDraft: form.current() });
    toast.success(t("Agent 已保存"));
    // replaceRoute 经 hash 守卫的 bypass 放行，不走离开拦截（useRoute.ts）
    replaceRoute({ name: "agent", agentId: c.saved.id });
  };
  const title = form.draft.name.trim() || (isNew ? t("新建 Agent") : t("未命名 Agent"));
  const leaveGuard = useLeaveConfirm({
    title,
    blocking,
    form,
    overwrite,
    // 留下：等着的新建收尾照常换到新地址；离开：改成只提示
    onDecided: (leaving) => {
      const c = deferredCreate.current;
      deferredCreate.current = null;
      if (c) (leaving ? announceCreated(c.saved) : landCreated(c));
    },
  });
  const saveAgent = async (debugInput?: string | null): Promise<Resource<AgentConfig> | null> => {
    const r = await form.save();
    if (!r.ok) return null;
    if (isNew) {
      const created = { saved: r.saved, send: debugInput ?? null };
      if (landing(leaveGuard.isAsking()) === "wait") deferredCreate.current = created;
      else landCreated(created);
      return null;
    }
    // 调试运行中保存的：调试栏头提示"配置已更新，下一条消息起生效"（裁定 M2-10）
    debugHandle.current?.noteSaved();
    return r.saved;
  };
  const bar = unsavedBarState({ dirty: blocking, debug: debugStatus });
  // 「保存并重试」（裁定 M2-11）：保存成功后新开一个调试会话，重发上一条调试输入
  const onBarSave = async () => {
    const saved = await saveAgent();
    if (saved && bar.primary === SAVE_AND_RETRY) await debugHandle.current?.retry(saved);
  };

  const props: SectionProps = { form, readOnly: !canEdit, data, agentId };
  const d = form.draft;
  const sections: { id: SectionId; count?: number; node: ReactNode }[] = [
    { id: "basic", node: <BasicSection {...props} /> },
    { id: "prompt", node: <PromptSection {...props} /> },
    { id: "capabilities", count: d.skillIds.length + d.toolIds.length + d.mcpIds.length + d.integrationIds.length, node: <CapabilitySection {...props} /> },
    { id: "subagents", count: d.subAgentIds.length, node: <SubAgentSection {...props} /> },
    { id: "approvals", count: d.autoApprove.length, node: <ApprovalSection {...props} /> },
    { id: "memory", node: <MemorySection {...props} /> },
    { id: "runtime", node: <RuntimeSection {...props} /> },
    {
      id: "quality",
      node: (
        <Section id="quality" title={sectionLabel("quality")} description={t("给这个 Agent 的真实运行打分，持续看质量。")}>
          <AgentEvalSection agentId={agentId} readOnly={!canEdit} />
        </Section>
      ),
    },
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlock = () => {
      jumpLock.current = false;
      el?.removeEventListener("scrollend", unlock);
      clearTimeout(timer); // 兜底定时器也要取消，否则连续点锚点时旧定时器会提前解开新一次的锁
    };
    unlockJump.current = unlock;
    // scrollend 不是所有浏览器都支持（m2-facts 未提及，按现有全局约束不引入新依赖做 polyfill）；
    // 不支持时用固定延时兜底——t5 实测无头 Chrome 里平滑滚动到底部约需 700-750ms 才稳定。
    if (el && "onscrollend" in window) el.addEventListener("scrollend", unlock, { once: true });
    else timer = setTimeout(unlock, 800);
  };

  // 带 ?section= 打开（首页「去选择模型」，走查 K-05）：滚到那一区；模型与运行区再聚焦「模型连接」下拉并高亮 2 秒
  useEffect(() => {
    if (!section || (!isNew && !original)) return;
    const frame = requestAnimationFrame(() => {
      jump(section);
      if (section !== "runtime") return;
      const el = document.getElementById(fieldDomId("providerId"));
      if (!el) return;
      el.focus({ preventScroll: true });
      el.classList.add(...SECTION_HIGHLIGHT);
      setTimeout(() => el.classList.remove(...SECTION_HIGHLIGHT), 2000);
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开时定位一次
  }, []);

  if (isNew && !canEdit)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={Bot}
          title={t("查看者无法新建 Agent")}
          description={t("需要新建请联系工作空间的所有者或编辑者。")}
          action={
            <Button variant="secondary" onClick={() => go({ name: "agents" })}>
              {t("返回 Agent 列表")}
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
          title={t("Agent 不存在")}
          description={t("它可能已被移除。")}
          action={<Button onClick={() => go({ name: "agents" })}>{t("返回 Agent 列表")}</Button>}
        />
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorHeader
        name={title}
        color={d.color}
        status={original?.data?.status === "ready" ? "ready" : "draft"}
        isNew={isNew}
        canEdit={canEdit}
        savedAt={lastSavedAt.current}
        saving={form.saving}
        saveDisabledReason={removed ? t("这个 Agent 已被删除，无法保存") : form.canSave ? null : t("没有需要保存的更改")}
        onBack={() => go({ name: "agents" })}
        // 成员也能用（K-23），但草稿只有对它有编辑权限的人能用（与首页、列表、服务端一致）
        onStart={original && !removed && canRun(data.workspace.role) && canStartWith(original) ? () => go({ name: "home", agentId: original.id }) : undefined}
        onPublish={original && !removed ? () => setPublishing("publish") : undefined}
        onUnpublish={original && !removed ? () => setPublishing("unpublish") : undefined}
        dirty={form.dirty}
        onSave={() => void saveAgent()}
        onHistory={original ? () => setHistoryOpen(true) : undefined}
        onCopy={original ? () => void actions.copy(original) : undefined}
        copyLabel={form.dirty ? t("复制已保存的配置") : t("复制")}
        onDelete={original ? () => actions.askDelete(original) : undefined}
        onShare={original?.permission === "manage" ? () => setSharing(true) : undefined}
        deleteBlockedReason={original ? deleteBlockedReason(original.id, data.activeSessions) : null}
      />
      {!canEdit && (
        <PermissionNote className="mx-5 mt-3">{data.workspace.role === "member"
            ? original && !canStartWith(original)
              ? t("你是成员：这个 Agent 还是草稿，发布后才能用它开始会话；可以查看全部配置，但不能修改。")
              : t("你是成员：可以使用这个 Agent、查看全部配置，但不能修改。需要编辑请联系工作空间的所有者或编辑者。")
            : t("你是查看者：可以查看全部配置，但不能修改。需要编辑请联系工作空间的所有者或编辑者。")}</PermissionNote>
      )}
      {removed && (
        <p role="alert" className="mx-5 mt-3 mb-0 flex items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          {t("这个 Agent 已在别处被删除。表单里的内容还在，但已经无法保存。")}
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <section aria-label={t("Agent 配置")} className={cn("relative flex min-w-0 flex-col", canEdit && !narrow ? "w-[52%] shrink-0" : "flex-1")}>
          <SectionNav
            items={sections.map((s) => ({ id: s.id, label: sectionLabel(s.id), count: s.count }))}
            active={active}
            onJump={jump}
            trailing={
              canEdit && narrow ? (
                <Button variant="secondary" size="sm" aria-haspopup="dialog" aria-expanded={debugOpen} onClick={() => setDebugOpen(true)}>
                  <FlaskConical />
                  {t("调试")}
                </Button>
              ) : undefined
            }
          />
          <div ref={scrollRef} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-24">
            <div className="mx-auto w-full max-w-[680px]">
              {sections.map((s) => (
                <Fragment key={s.id}>{s.node}</Fragment>
              ))}
            </div>
          </div>
          {bar.visible && (
            <UnsavedBar note={bar.note} primaryLabel={t(bar.primary)} saving={form.saving} onDiscard={() => setDiscarding(true)} onSave={() => void onBarSave()} />
          )}
        </section>
        {canEdit && (
          // 窄屏放不下两栏：调试区收成「调试」按钮打开的全屏覆盖层。一直挂着（只是隐藏），关掉再打开时调试对话还在
          <aside
            ref={debugRef}
            aria-label={t("调试会话")}
            {...(narrow ? { role: "dialog", "aria-modal": debugOpen || undefined } : {})}
            onKeyDown={(e) => {
              if (narrow && e.key === "Escape" && !e.defaultPrevented) {
                e.preventDefault();
                setDebugOpen(false);
              }
            }}
            className={cn(
              "min-w-0 flex-col bg-surface-2",
              narrow ? (debugOpen ? "fixed inset-0 z-40 flex motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-4 motion-safe:duration-base motion-safe:ease-standard" : "hidden") : "flex flex-1 border-l border-border-soft",
            )}
          >
            <DebugPanel
              data={data}
              handoff={handoffSend}
              initialDraft={handoff?.debugDraft}
              agent={original}
              removed={removed}
              dirty={isNew || form.dirty}
              saving={form.saving}
              refresh={refresh}
              saveFirst={saveAgent}
              onStatus={setDebugStatus}
              handleRef={debugHandle}
              onClose={narrow ? () => setDebugOpen(false) : undefined}
            />
          </aside>
        )}
      </div>
      {overwrite.dialog}
      {actions.dialogs}
      {original && (
        <HistoryDrawer
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          agent={original}
          resources={data.resources}
          canEdit={canEdit}
          dirty={blocking}
          onRolledBack={(rolled) => {
            // 确认框已经说明会放弃未保存的更改：以回滚结果为准重置表单
            form.resetTo(rolled);
            // 回滚也是一次保存：调试运行中回滚的，这次运行仍用旧配置跑完（裁定 M2-10）
            debugHandle.current?.noteSaved();
            void refresh().catch(() => {});
          }}
          onLoad={(draft, version) => {
            form.replaceDraft(draft);
            toast.info(t("已载入 v{version}，检查后点「保存」才会生效", { version }));
          }}
        />
      )}
      {leaveGuard.dialog}
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        title={t("放弃未保存的更改？")}
        description={t("表单会恢复成上次保存的内容。")}
        confirmLabel={t("放弃更改")}
        onConfirm={async () => form.discard()}
      />
      {original && (
        <ConfirmDialog
          open={publishing === "publish"}
          onClose={() => setPublishing(null)}
          tone="primary"
          title={t("发布「{name}」？", { name: original.name })}
          description={t("发布后，工作空间里能看到它的成员都能在首页选它开始会话。草稿期间只有能编辑它的人可以用。")}
          blockedReason={(() => {
            const missing = publishBlockers(original, data.resources, { dirty: form.dirty });
            return missing.length ? t("还不能发布：{items}", { items: joinList(missing) }) : null;
          })()}
          confirmLabel={t("发布")}
          errorPrefix={t("发布失败：")}
          successMessage={t("已发布「{name}」", { name: original.name })}
          onConfirm={async () => {
            await post(`/agents/${original.id}/publish`, {});
            await refresh().catch(() => {});
          }}
        />
      )}
      {original && (
        <ConfirmDialog
          open={publishing === "unpublish"}
          onClose={() => setPublishing(null)}
          title={t("把「{name}」改回草稿？", { name: original.name })}
          description={(() => {
            const { parents } = unpublishImpact(original, data.resources);
            const base = t("改回草稿后，只有能编辑它的人可以用它开始新会话，只能查看它的成员首页上不再显示它；已有的会话不受影响。");
            const extra = parents === 1 ? t("另有 1 个 Agent 把它作为子 Agent，这个委派不受影响。") : parents > 1 ? t("另有 {n} 个 Agent 把它作为子 Agent，这些委派不受影响。", { n: parents }) : "";
            return base + extra;
          })()}
          confirmLabel={t("改回草稿")}
          errorPrefix={t("改回草稿失败：")}
          successMessage={t("已把「{name}」改回草稿", { name: original.name })}
          onConfirm={async () => {
            await post(`/agents/${original.id}/unpublish`, {});
            await refresh().catch(() => {});
          }}
        />
      )}
      {sharing && original && <ShareDialog assetId={original.id} name={original.name} kind="agent" onClose={() => setSharing(false)} onSaved={() => void refresh().catch(() => {})} />}
    </div>
  );
}
