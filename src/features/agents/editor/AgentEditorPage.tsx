import { useEffect, useRef, useState } from "react";
import { AgentEvalSection } from "../../evals/AgentEvalSection";
import { Bot, FlaskConical, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { builtinEnvOf } from "../../../../shared/builtin-skills.ts";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { Spinner } from "@/components/ui/spinner";
import { useFullResource } from "@/lib/useFullResource";
import { PermissionNote } from "@/components/PermissionNote";
import { Button } from "@/components/ui/button";
import { canEdit as canEditRole, canRun } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useViewport } from "@/lib/useViewport";
import { useAgentActions } from "../agentActions";
import { EMPTY_DEBUG, SAVE_AND_RETRY, peekEditorHandoff, takeEditorHandoff, unsavedBarState, type DebugStatus } from "../debug";
import { deleteBlockedReason } from "../listModel";
import { FIELD_LABEL, joinList, type DraftKey } from "../model";
import { canStartWith, publishBlockers, unpublishImpact } from "../publish";
import { post } from "@/api";
import { fieldBaseKey, fieldDomId, placeOf, type AdvancedGroup, type TabId } from "../sections";
import { AdvancedTab } from "./AdvancedTab";
import { BasicTab } from "./BasicSections";
import { CapabilitiesTab, capabilityCount } from "./CapabilitiesTab";
import { DebugPanel, type DebugHandle } from "./DebugPanel";
import { useOverwriteConfirm } from "./EditorDialogs";
import { EditorHeader } from "./EditorHeader";
import { EditorTabs, panelDomId, tabDomId } from "./EditorTabs";
import { HistoryDrawer } from "./HistoryDrawer";
import { UnsavedBar } from "./UnsavedBar";
import { useAgentForm, type SectionProps } from "./useAgentForm";
import { useLeaveConfirm } from "./useLeaveConfirm";
import { ShareDialog } from "../../assets/ShareDialog";

/** 定位到的控件短暂高亮（ring 不占布局） */
const HIGHLIGHT = ["ring-2", "ring-accent-ink", "ring-offset-2"];

const motion = (): ScrollBehavior => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

type EditorProps = { data: Bootstrap; agentId: string; tab?: TabId; focus?: "model"; refresh: () => Promise<void> };

/**
 * bootstrap 里的 Agent 是摘要（不带系统提示词、图片头像只有缩略图，规模化审查 S-81）：编辑器要全文，先按需取回再挂表单——
 * 表单的初始值、未保存判断、远端改动比较都以全文为准。取回之后再刷新时，新全文回来前沿用上一份（不卸载表单）。
 * 没有新建页（#/agents/new 打开 Kumi 新会话并预填，src/app/AskKumiCreateRedirect.tsx），这里只编辑已存在的 Agent。
 */
export function AgentEditorPage(props: EditorProps) {
  const summary = props.data.resources.find((r) => r.id === props.agentId && r.kind === "agent") as Resource<AgentConfig> | undefined;
  const { resource: full, error } = useFullResource(summary);
  if (summary && !full)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {error ? (
          <EmptyState icon={Bot} title={t("没能打开这个 Agent")} description={error} action={<Button onClick={() => go({ name: "connections", tab: "agents" })}>{t("返回 Agent 列表")}</Button>} />
        ) : (
          <Spinner label={t("正在加载…")} />
        )}
      </div>
    );
  return <AgentEditorView {...props} found={full} />;
}

/** Agent 编辑器（spec §9；2026-10-09 起左栏是 4 个页签）：左边约 52% 是配置，右栏是试用对话（DebugPanel，查看者没有）。found = 全文 */
function AgentEditorView({ data, agentId, tab, focus, refresh, found }: EditorProps & { found: Resource<AgentConfig> | undefined }) {
  const canEdit = canEditRole(data.workspace.role);
  // 新建页「创建并试用」交接过来的：保存结果（刷新失败时先用它）与「落到试用」
  const [handoff] = useState(() => peekEditorHandoff(agentId));
  const [mountData] = useState(data);
  const original = found ?? (data === mountData ? handoff?.saved : undefined);
  // 打开时还在、之后从 bootstrap 里消失：在别处被删了。保留表单内容，但不能再保存
  const everLoaded = useRef(!!original);
  if (original) everLoaded.current = true;
  const removed = !original && everLoaded.current;
  // 页头的"上次保存"：在别处被删之后仍显示最后一次已知的时间
  const lastSavedAt = useRef<number | null>(null);
  if (original) lastSavedAt.current = original.updatedAt;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<TabId>(tab ?? "basic");
  const [openGroups, setOpenGroups] = useState<ReadonlySet<AdvancedGroup>>(() => new Set());
  const overwrite = useOverwriteConfirm();

  /**
   * 定位到一个字段（保存校验没过、首页「去选择模型」）：先切到它所在的页签、展开「高级」里的组，渲染后再滚动聚焦（spec §4）。
   * 找不到对应的 DOM 元素时（F4）不能悄无声息：用 toast 报一句该修哪个字段。
   */
  const focusField = (field: string, highlight = false) => {
    const place = placeOf(field);
    setActive(place.tab);
    if (place.group) setOpenGroups((g) => (g.has(place.group!) ? g : new Set([...g, place.group!])));
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = document.getElementById(fieldDomId(field)) ?? document.getElementById(fieldDomId(fieldBaseKey(field)));
        if (!el) return void toast.error(t("请先修正标出的字段：{field}", { field: FIELD_LABEL[fieldBaseKey(field) as DraftKey] ?? field }));
        el.scrollIntoView({ block: "center", behavior: motion() });
        el.focus({ preventScroll: true });
        if (highlight) {
          el.classList.add(...HIGHLIGHT);
          setTimeout(() => el.classList.remove(...HIGHLIGHT), 2000);
        }
      }),
    );
  };

  const form = useAgentForm({
    original,
    resources: data.resources,
    refresh,
    askOverwrite: overwrite.ask,
    onInvalid: (f) => focusField(f),
  });
  const blocking = canEdit && form.dirty && !removed;
  const [discarding, setDiscarding] = useState(false);
  const [sharing, setSharing] = useState(false);
  // 发布 / 改回草稿（统一规范：明确的操作 + 检查 + 写清影响的确认；「保存」只保存内容）
  const [publishing, setPublishing] = useState<"publish" | "unpublish" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // 窄屏（< 768px）：编辑区占满宽度，试用区改成覆盖层（宽屏、中屏仍是左右两栏）
  const narrow = useViewport() === "narrow";
  const [debugOpen, setDebugOpen] = useState(() => !!handoff?.focusTrial && narrow);
  const debugRef = useRef<HTMLElement>(null);
  const debugOpener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!narrow) return setDebugOpen(false);
  }, [narrow]);
  useEffect(() => {
    if (!narrow) return;
    if (debugOpen) {
      // 打开时焦点移到覆盖层里（「关闭」按钮），关上后回到打开它的按钮；从新建页落到试用时焦点留在输入框
      debugOpener.current = document.activeElement as HTMLElement | null;
      if (!handoff?.focusTrial) debugRef.current?.querySelector<HTMLElement>("[data-debug-close]")?.focus();
    } else debugOpener.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只跟着开关
  }, [debugOpen, narrow]);
  const [debugStatus, setDebugStatus] = useState<DebugStatus>(EMPTY_DEBUG);
  const debugHandle = useRef<DebugHandle | null>(null);
  // 交接在 effect 里取走（StrictMode 下 effect 跑两次，只有第一次拿得到）；创建后的刷新失败了就补一次
  useEffect(() => {
    const h = takeEditorHandoff(agentId);
    if (h?.saved && !found) void refresh().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时取一次
  }, []);
  const actions = useAgentActions({
    data,
    refresh,
    onDeleted: () => {
      leaveGuard.release();
      go({ name: "connections", tab: "agents" });
    },
  });

  const title = form.draft.name.trim() || t("未命名 Agent");
  const leaveGuard = useLeaveConfirm({ title, blocking, form, overwrite });
  const saveAgent = async (): Promise<Resource<AgentConfig> | null> => {
    const r = await form.save();
    if (!r.ok) return null;
    // 试用运行中保存的：栏头提示"配置已更新，下一条消息起生效"（裁定 M2-10）
    debugHandle.current?.noteSaved();
    return r.saved;
  };
  const bar = unsavedBarState({ dirty: blocking, debug: debugStatus });
  // 「保存并重试」（裁定 M2-11）：保存成功后新开一个试用会话，重发上一条输入
  const onBarSave = async () => {
    const saved = await saveAgent();
    if (saved && bar.primary === SAVE_AND_RETRY) await debugHandle.current?.retry(saved);
  };

  // 地址里的页签变了（同一个 Agent 不重新挂载，例如从首页点「去选择模型」、走查直接改地址）：跟着切过去
  useEffect(() => {
    setActive(tab ?? "basic");
  }, [tab]);
  /** 点页签：地址跟着换（刷新、复制链接都回到这个页签），不进浏览历史 */
  const selectTab = (id: TabId) => {
    setActive(id);
    replaceRoute({ name: "agent", agentId, ...(id === "basic" ? {} : { tab: id }) });
  };
  // 带 ?focus=model 打开（首页「去选择模型」，走查 K-05）：「基本」页签，聚焦并高亮模型选择器 2 秒
  useEffect(() => {
    if (focus !== "model" || !original) return;
    focusField("providerId", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每次带着 focus 打开时定位一次
  }, [focus, tab]);
  // 切页签回到顶部
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [active]);

  const props: SectionProps = { form, readOnly: !canEdit, data, agentId, refresh };
  const d = form.draft;

  if (!original && !everLoaded.current)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState icon={Bot} title={t("Agent 不存在")} description={t("它可能已被移除。")} action={<Button onClick={() => go({ name: "connections", tab: "agents" })}>{t("返回 Agent 列表")}</Button>} />
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorHeader
        name={title}
        color={d.color}
        avatar={d.avatar}
        status={original?.data?.status === "ready" ? "ready" : "draft"}
        isNew={false}
        canEdit={canEdit}
        savedAt={lastSavedAt.current}
        saving={form.saving}
        saveDisabledReason={removed ? t("这个 Agent 已被删除，无法保存") : form.canSave ? null : t("没有需要保存的更改")}
        onBack={() => go({ name: "connections", tab: "agents" })}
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
        <PermissionNote className="mx-5 mt-3">
          {data.workspace.role === "member"
            ? original && !canStartWith(original)
              ? t("你是成员：这个 Agent 还是草稿，发布后才能用它开始会话；可以查看全部配置，但不能修改。")
              : t("你是成员：可以使用这个 Agent、查看全部配置，但不能修改。需要编辑请联系工作空间的所有者或编辑者。")
            : t("你是查看者：可以查看全部配置，但不能修改。需要编辑请联系工作空间的所有者或编辑者。")}
        </PermissionNote>
      )}
      {removed && (
        <p role="alert" className="mx-5 mt-3 mb-0 flex items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          {t("这个 Agent 已在别处被删除。表单里的内容还在，但已经无法保存。")}
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <section aria-label={t("Agent 配置")} className={cn("relative flex min-w-0 flex-col", canEdit && !narrow ? "w-[52%] shrink-0" : "flex-1")}>
          <EditorTabs
            active={active}
            counts={{ capabilities: capabilityCount(d, builtinEnvOf(data.settings)) }}
            onChange={selectTab}
            trailing={
              canEdit && narrow ? (
                <Button variant="secondary" size="sm" aria-haspopup="dialog" aria-expanded={debugOpen} onClick={() => setDebugOpen(true)}>
                  <FlaskConical />
                  {t("试用")}
                </Button>
              ) : undefined
            }
          />
          <div ref={scrollRef} role="tabpanel" id={panelDomId(active)} aria-labelledby={tabDomId(active)} className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-24 md:px-6">
            <div className="mx-auto w-full max-w-[680px]">
              {active === "basic" && <BasicTab {...props} />}
              {active === "capabilities" && <CapabilitiesTab {...props} />}
              {active === "advanced" && (
                <AdvancedTab {...props} open={openGroups} onToggle={(g) => setOpenGroups((s) => (s.has(g) ? new Set([...s].filter((x) => x !== g)) : new Set([...s, g])))} />
              )}
              {active === "quality" && (
                <div className="flex flex-col gap-3 py-5">
                  <p className="m-0 text-caption text-ink-3">{t("给这个 Agent 的真实运行打分，持续看质量。")}</p>
                  <AgentEvalSection agentId={agentId} agentName={d.name} readOnly={!canEdit} />
                </div>
              )}
            </div>
          </div>
          {bar.visible && <UnsavedBar note={bar.note} primaryLabel={t(bar.primary)} saving={form.saving} onDiscard={() => setDiscarding(true)} onSave={() => void onBarSave()} />}
        </section>
        {canEdit && (
          // 窄屏放不下两栏：试用区收成「试用」按钮打开的全屏覆盖层。一直挂着（只是隐藏），关掉再打开时对话还在
          <aside
            ref={debugRef}
            aria-label={t("试用")}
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
              autoFocus={!!handoff?.focusTrial}
              agent={original}
              removed={removed}
              dirty={form.dirty}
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
            // 回滚也是一次保存：试用运行中回滚的，这次运行仍用旧配置跑完（裁定 M2-10）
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
