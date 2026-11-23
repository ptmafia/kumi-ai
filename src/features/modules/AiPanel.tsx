import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Check, CircleAlert, History, Lock, MessageSquareOff, Plus, Sparkles, type LucideIcon } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import type { ModuleId } from "../../../shared/modules/registry.ts";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { go } from "@/app/useRoute";
import { ArtifactSplit, type OpenArtifact } from "@/features/conversation/ArtifactSplit";
import { Composer } from "@/features/conversation/Composer";
import { JumpToLatest } from "@/features/conversation/JumpToLatest";
import { LiveStripSlot } from "@/features/conversation/LiveStrip";
import { LiveHint, RunAnnouncer, RunStatusBar, lastTurnSteps, runStatusCounts } from "@/features/conversation/RunStatus";
import { Transcript } from "@/features/conversation/Transcript";
import { LiveAnnounceContext, liveWorkStatus } from "@/features/conversation/WorkCard";
import { useConversation } from "@/features/conversation/useConversation";
import { setOutbox } from "@/features/conversation/outbox";
import { useStickToBottom } from "@/features/conversation/useStickToBottom";
import { formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { onModuleEdited, type ModuleEditedEvent } from "./moduleEvents";
import type { EditorContext } from "../../../shared/editor-context.ts";
import type { ComposerContextChip } from "@/features/conversation/Composer";
import { useModuleSession, type ModuleSessionItem } from "./useModuleSession";

export type { ModuleEditedEvent };

type Props = {
  assetId: string;
  /** 资产名：第一次发送时新建的会话叫「改「名称」」 */
  assetName: string;
  module: ModuleId;
  data: Bootstrap;
  refresh: () => Promise<void>;
  /** 发消息前：编辑器先把没存的改动存掉（useModuleDraft 的 flush）；抛出时这条不发 */
  onBeforeSend?: () => Promise<void>;
  /** AI 改好了一笔（module_edited）：落地页应用同一组 op、表单换成新草稿 */
  onEdited?: (e: ModuleEditedEvent) => void;
  /** AI 这一轮开始 / 结束：编辑器据此进入 / 退出 AI 锁定（用户只能看、能停止） */
  onRunStateChange?: (running: boolean) => void;
  /** onBeforeSend 之后没能发出去（建会话失败）：编辑器解除发送时上的锁 */
  onSendFailed?: () => void;
  /** 对话视图卸载了（换对话、关编辑器）：它不会再报这一轮的开始 / 结束，编辑器解开所有 AI 锁（含还在等运行开始的那一段） */
  onDetached?: () => void;
  /** 编辑器交给面板的一条话（id 变了才算新的一条）：send=false 只放进输入框（例如「AI 改文案」），send=true 直接发（例如「AI 命名埋点」） */
  request?: PanelRequest | null;
  /** 栏头下面多一行（落地页的「设计规范」：套用、套用最新），不影响对话 */
  extra?: ReactNode;
  /** 这段对话要人看一眼：AI 在等回答 / 确认（waiting）、这一轮出错（error）；没事时 null。窄屏把面板收在抽屉里的编辑器据此打开抽屉 */
  onAttention?: (reason: "waiting" | "error" | null) => void;
  /** 输入框上方的能力芯片（落地页数据层打开时的「根据区块数据给建议」）：点了把这句话发出（编辑器经 request 发）；AI 在跑时不可点 */
  chips?: PanelChip[];
  /** 输入框上方一行状态说明（落地页「看改动」期间：发消息前会先退出对照） */
  notice?: string | null;
  /** AI 改好的一笔按哪份资产认领（缺省 assetId）：落地页在看 A/B 测试的版本 B 时是测试资产（版本 B 的改动按它发） */
  editedAssetId?: string;
  /**
   * 编辑器上下文（shared/editor-context.ts）：随每条消息结构化地带上（普通、斜杠命令、编辑重发），正文不加字；
   * contextChip 是输入框里不可删的上下文标签（落地页看版本 B 时「版本 B」），copy 换掉还没有会话时的说明与输入框占位
   */
  editorContext?: EditorContext | null;
  contextChip?: ComposerContextChip | null;
  copy?: PanelCopy | null;
  /** 新建会话的名字（不给按模块：「改落地页「…」」）；站内触达的弹窗画布给「改站内触达「…」」 */
  sessionTitle?: string;
};

/** 输入框上方的一个能力芯片：label 是芯片上的字，onPick 由编辑器决定发什么（通常是带上下文的一句话） */
export type PanelChip = { id: string; label: string; icon?: LucideIcon; title?: string; onPick: () => void };

/** 输入框上方一行能力芯片（能力放进输入框，不做开关）：窄时换行，不截断 */
function ChipRow({ chips, disabled, notice }: { chips?: PanelChip[]; disabled: boolean; notice?: string | null }) {
  const n = notice ? (
    <p role="status" className="m-0 pb-2 text-caption text-ink-3" data-ai-notice>
      {notice}
    </p>
  ) : null;
  if (!chips?.length) return n;
  return (
    <>
    {n}
    <div className="flex flex-wrap gap-1.5 pb-2" data-ai-chips role="group" aria-label={t("可以这样用")}>
      {chips.map((c) => {
        const Icon = c.icon ?? Sparkles;
        return (
          <Button key={c.id} variant="secondary" size="sm" className="h-auto max-w-full rounded-full py-1 text-left whitespace-normal" disabled={disabled} title={c.title} onClick={c.onPick} data-ai-chip={c.id}>
            <Icon aria-hidden className="shrink-0 text-accent-ink" />
            <span className="min-w-0 break-words">{c.label}</span>
          </Button>
        );
      })}
    </div>
    </>
  );
}

/** skill：这句话用这个技能发（斜杠命令同一条路：技能说明随消息带上、跟着技能的工具首轮就有），例如数据层芯片用 landing-page-analysis */
export type PanelRequest = { id: number; text: string; send: boolean; skill?: string };

/** 面板上随模块变的几句话（栏头、还没有会话时的说明、输入框占位） */
/** 还没有会话时的说明与输入框占位（宿主可以换：落地页看版本 B 时说版本 B） */
export type PanelCopy = { title: string; description: string; placeholder: string; /** 栏头的一句（不给按模块） */ subtitle?: string };
function panelCopy(module: ModuleId): { subtitle: string; title: string; description: string; placeholder: string } {
  if (module === "form")
    return { subtitle: t("这份表单的会话"), title: t("让 AI 改这份表单"), description: t("加题、改措辞、按答案跳转、补译文……说一句就改，改动当场出现在中间的预览里，⌘Z 能撤回。"), placeholder: t("改什么，或者问它…") };
  if (module === "plan")
    return {
      subtitle: t("这份企划的会话"),
      title: t("和 AI 一起把企划想清楚"),
      description: t("说一句要改什么：AI 先查资料再写，交来的是提案，中间对照后由你采用；采用过的每一步都能撤回。"),
      placeholder: t("改什么，或者问它…"),
    };
  return { subtitle: t("这个落地页的会话"), title: t("让 AI 改这个落地页"), description: t("改文案、换版块、调样式……说一句就改，改动当场出现在画布上，⌘Z 能撤回。"), placeholder: t("改哪里，或者问它…") };
}

/** 编辑器交来的话：放进输入框、聚焦；要直接发的等输入框里真有了这段话再发一次 */
/** 已经接过的请求（按对象认）：面板从「还没有会话」换成会话视图时不重复放 / 重复发 */
const HANDLED = new WeakSet<PanelRequest>();

function usePanelRequest(request: PanelRequest | null | undefined, value: string, setValue: (v: string) => void, send: () => void, sendSkill?: (text: string, skill: string) => void) {
  const pendingSend = useRef<string | null>(null);
  useEffect(() => {
    if (!request || HANDLED.has(request)) return;
    // 用技能直接发的：不经输入框（输入框里用户写了一半的话保留）
    if (request.skill && request.send && sendSkill) {
      HANDLED.add(request);
      sendSkill(request.text, request.skill);
      return;
    }
    HANDLED.add(request);
    // 只放进输入框的：接在用户已经写的话后面，不盖掉
    setValue(!request.send && value.trim() ? `${value.trimEnd()}\n${request.text}` : request.text);
    pendingSend.current = request.send ? request.text : null;
    if (!request.send) requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("[data-ai-panel] [data-composer-root] textarea")?.focus());
  }, [request, setValue]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pendingSend.current === null || value !== pendingSend.current) return;
    pendingSend.current = null;
    send();
  }, [value, send]);
}

/**
 * 编辑器右侧的 AI 面板（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.1、§6.4，静态稿 03 / 06 右栏）：
 * 绑定这份资产的**同一个 Kumi 会话**的紧凑视图——消息流、卡片、输入框、停止都是会话页的同一套部件（useConversation + Transcript + Composer，
 * 与 Agent 编辑器的调试窄栏同一种排法），不是另一套聊天。顶部「历史」切换这个人在这份资产上的其他对话、或新开一段。
 */
export function AiPanel({ assetId, assetName, module, data, refresh, onBeforeSend, onEdited, onRunStateChange, onSendFailed, onDetached, request, extra, onAttention, chips, notice, editedAssetId, editorContext, contextChip, copy, sessionTitle }: Props) {
  const { state, switchTo, startNew, ensure, reload } = useModuleSession(module, assetId);
  // AI 改好的一笔交给编辑器：只认这份资产（moduleEvents 按 id 过滤）
  const edited = useRef(onEdited);
  edited.current = onEdited;
  const claim = editedAssetId ?? assetId;
  useEffect(() => onModuleEdited(claim, (e) => edited.current?.(e)), [claim]);
  const subtitle = copy?.subtitle ?? panelCopy(module).subtitle;
  return (
    <aside aria-label={t("AI 面板")} data-ai-panel={module} className="flex min-h-0 w-full flex-1 flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider pr-2 pl-4">
        <Sparkles aria-hidden className="size-3.5 shrink-0 text-accent-ink" />
        <span className="text-ui font-medium text-ink">AI</span>
        <span className="min-w-0 flex-1 truncate text-caption text-ink-3">{subtitle}</span>
        {state.status === "ready" && <HistoryMenu sessions={state.sessions} current={state.sessionId} onPick={switchTo} onNew={startNew} />}
      </div>
      {extra}
      {state.status === "loading" ? (
        <PanelSkeleton />
      ) : state.status === "forbidden" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-5">
          <EmptyState compact icon={Lock} title={t("让 AI 改要编辑者权限")} description={state.message || t("可以请工作空间所有者把你设为编辑者。")} />
        </div>
      ) : state.status === "error" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-5">
          <EmptyState
            compact
            icon={CircleAlert}
            title={t("AI 会话没打开")}
            description={state.message}
            action={
              <Button variant="secondary" size="sm" onClick={() => void reload()}>
                {t("重试")}
              </Button>
            }
          />
        </div>
      ) : state.sessionId ? (
        <PanelConversation key={state.sessionId} sessionId={state.sessionId} data={data} refresh={refresh} onBeforeSend={onBeforeSend} onRunStateChange={onRunStateChange} onDetached={onDetached} module={module} request={request} onAttention={onAttention} chips={chips} notice={notice} editorContext={editorContext} contextChip={contextChip} copy={copy} />
      ) : (
        <PanelStart module={module} onBeforeSend={onBeforeSend} onSendFailed={onSendFailed} request={request} chips={chips} notice={notice} contextChip={contextChip} copy={copy} start={() => ensure(sessionTitle ?? (module === "landing_page" ? t("改落地页「{name}」", { name: assetName }) : t("改「{name}」", { name: assetName })))} />
      )}
    </aside>
  );
}

/** 顶部「历史」：这个人在这份资产上的对话（新的在前，当前的打勾）+「新开对话」 */
function HistoryMenu({ sessions, current, onPick, onNew }: { sessions: ModuleSessionItem[]; current: string | null; onPick: (id: string) => void; onNew: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" data-ai-history>
          <History />
          {t("历史")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuItem data-ai-new onSelect={onNew} disabled={!current}>
          <Plus />
          <span className="flex-1">{t("新开对话")}</span>
        </DropdownMenuItem>
        {sessions.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-micro font-medium text-ink-3">{t("之前的对话")}</DropdownMenuLabel>
            {sessions.map((s) => (
              <DropdownMenuItem key={s.id} data-ai-session={s.id} role="menuitemradio" aria-checked={s.id === current} onSelect={() => onPick(s.id)}>
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className="shrink-0 text-micro text-ink-3 tabular-nums">{formatListTime(s.updatedAt)}</span>
                <Check aria-hidden className={s.id === current ? "size-3.5 text-ink-2" : "invisible size-3.5"} />
              </DropdownMenuItem>
            ))}
            {current && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => go({ name: "chat", sessionId: current })}>
                  <span className="flex-1">{t("在会话页打开")}</span>
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * 还没有会话（第一次用、或点了「新开对话」）：只有输入框。发第一条时先存掉编辑器里没存的改动，再建会话（POST /sessions 带 build），
 * 这条交给会话的 outbox，挂上 PanelConversation 后由它发出——和首页发第一条同一条路。建失败时输入留在框里。
 */
function PanelStart({ module, onBeforeSend, onSendFailed, start, request, chips, notice, contextChip, copy }: { module: ModuleId; onBeforeSend?: () => Promise<void>; onSendFailed?: () => void; start: () => Promise<string>; request?: PanelRequest | null; chips?: PanelChip[]; notice?: string | null; contextChip?: ComposerContextChip | null; copy?: PanelCopy | null }) {
  const pc = { ...panelCopy(module), ...(copy ?? {}) };
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (override?: { text: string; skill: string }) => {
    const text = (override?.text ?? value).trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      if (onBeforeSend) await onBeforeSend();
    } catch (e) {
      setBusy(false);
      const conflict = (e as { status?: number }).status === 409;
      return void toast.error(conflict ? t("内容在别处改过了，重新载入后再发") : t("你的修改还没存好，这条没有发出：{error}", { error: (e as Error).message }));
    }
    try {
      const id = await start();
      // 编辑器上下文不进正文：这条交给会话视图发出时（useConversation 的 editorContext）一起带上
      setOutbox(id, text, [], { reasoningLevel: null, ...(override ? { command: { skill: override.skill, input: text } } : {}) });
    } catch (e) {
      setBusy(false);
      onSendFailed?.();
      toast.error(t("没能开始对话：{error}", { error: (e as Error).message }));
    }
  };
  usePanelRequest(request, value, setValue, () => void send(), (text, skill) => void send({ text, skill }));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center px-5">
        <EmptyState
          compact
          icon={Sparkles}
          title={pc.title}
          description={pc.description}
        />
      </div>
      <div className="shrink-0 px-3 pb-3">
        <ChipRow chips={chips} disabled={busy} notice={notice} />
        <Composer
          value={value}
          onChange={setValue}
          mode={busy ? "sending" : "idle"}
          placeholder={pc.placeholder}
          context={contextChip}
          onSend={() => void send()}
          onSteer={() => {}}
          onStop={() => {}}
          hint={busy ? t("正在开始对话…") : null}
        />
      </div>
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div className="flex flex-col gap-3 px-4 py-6">
      <Skeleton className="ml-auto h-9 w-3/5" />
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

/** 一段对话的紧凑视图：换了对话（历史 / 新开）整个按 sessionId 重新挂载 */
function PanelConversation({
  sessionId,
  data,
  refresh,
  module,
  onBeforeSend,
  onRunStateChange,
  onDetached,
  request,
  onAttention,
  chips,
  notice,
  editorContext,
  contextChip,
  copy,
}: {
  onAttention?: (reason: "waiting" | "error" | null) => void;
  chips?: PanelChip[];
  notice?: string | null;
  editorContext?: EditorContext | null;
  contextChip?: ComposerContextChip | null;
  copy?: PanelCopy | null;
  sessionId: string;
  data: Bootstrap;
  refresh: () => Promise<void>;
  module: ModuleId;
  onBeforeSend?: () => Promise<void>;
  onRunStateChange?: (running: boolean) => void;
  onDetached?: () => void;
  request?: PanelRequest | null;
}) {
  const c = useConversation({ sessionId, data, refresh, editorContext });
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [stripShown, setStripShown] = useState(false);
  const [saving, setSaving] = useState(false);
  // 资产卡片（报告、图）在面板里打开：盖住对话区（栏头仍可见），关掉回到对话（与 Agent 编辑器的调试窄栏一样）
  const [open, setOpen] = useState<OpenArtifact | null>(null);
  const closeArtifact = useCallback(() => setOpen(null), []);
  const { atBottom, scrollToBottom } = useStickToBottom(scrollEl);
  // 这一轮在进行：发送中（这条已经交出去、还没有结果）或运行中。从「在进行」回到「没在跑」= 这一轮真的结束了
  // （完成、停止、出错、发送失败、额度拦下都是这样），编辑器据此解锁，不靠计时
  const running = c.live.running || (!!c.live.pendingUser && !c.live.error);
  const runState = useRef(onRunStateChange);
  runState.current = onRunStateChange;
  useEffect(() => runState.current?.(running), [running]);
  // 要人看一眼：等回答 / 确认、这一轮出错（只有传了 onAttention 的编辑器关心）
  const attention: "waiting" | "error" | null = c.live.approvals.length + c.live.questions.length > 0 ? "waiting" : c.live.error ? "error" : null;
  const attend = useRef(onAttention);
  attend.current = onAttention;
  useEffect(() => attend.current?.(attention), [attention]);
  // 卸载（换对话、关编辑器）时解除 AI 锁定：报「没在跑」，再发专门的「卸载了」（还在等运行开始的那一段也一并解开）
  // （开发环境的 StrictMode 会先卸载再挂一次：等一拍，真的没挂回来才算卸载）
  const detached = useRef(onDetached);
  detached.current = onDetached;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runState.current?.(false);
      setTimeout(() => !mounted.current && detached.current?.(), 0);
    };
  }, []);

  // 发送前先把编辑器里没存的改动存掉；存不了（冲突、网络）就不发，输入留在框里
  const send = useCallback(async () => {
    if (onBeforeSend) {
      setSaving(true);
      try {
        await onBeforeSend();
      } catch (e) {
        const conflict = (e as { status?: number }).status === 409;
        toast.error(conflict ? t("内容在别处改过了，重新载入后再发") : t("你的修改还没存好，这条没有发出：{error}", { error: (e as Error).message }));
        return;
      } finally {
        setSaving(false);
      }
    }
    c.composer.onSend();
  }, [onBeforeSend, c.composer]);
  // 用技能发一句话（数据层芯片、「让 AI 改这块」）：同样先存掉编辑器里没存的改动
  const sendSkill = useCallback(
    async (text: string, skill: string) => {
      if (onBeforeSend) {
        setSaving(true);
        try {
          await onBeforeSend();
        } catch (e) {
          const conflict = (e as { status?: number }).status === 409;
          toast.error(conflict ? t("内容在别处改过了，重新载入后再发") : t("你的修改还没存好，这条没有发出：{error}", { error: (e as Error).message }));
          return;
        } finally {
          setSaving(false);
        }
      }
      void c.send(text, undefined, undefined, { command: { skill, input: text }, reasoningLevel: null });
    },
    [onBeforeSend, c],
  );

  usePanelRequest(request, c.composer.value, c.composer.onChange, () => void send(), (text, skill) => void sendSkill(text, skill));

  if (c.status === "notFound" || c.status === "forbidden")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5">
        <EmptyState compact icon={MessageSquareOff} title={t("这段对话打不开了")} description={t("点「历史 → 新开对话」接着让 AI 改。")} />
      </div>
    );
  if (c.status === "error")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5">
        <EmptyState
          compact
          icon={CircleAlert}
          title={t("AI 会话没打开")}
          description={c.loadError}
          action={
            <Button variant="secondary" size="sm" onClick={c.retryLoad}>
              {t("重试")}
            </Button>
          }
        />
      </div>
    );
  if (!c.detail || !c.session) return <PanelSkeleton />;
  const { live, canEdit } = c;
  const waiting = live.approvals.length + live.questions.length;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* overflow-anchor: none —— 与会话页同一条：内容变高时浏览器的滚动锚定会挪动视口、发出 scroll，贴底跟随（useStickToBottom）
          以为人往上翻了就不再跟，新出的确认卡停在可视区下面 */}
      <div ref={setScrollEl} data-ai-panel-scroll className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]">
        <LiveAnnounceContext.Provider value={stripShown}>
          <Transcript variant="panel" {...c.transcript} onRequestReview={undefined} activeArtifact={open?.url ?? open?.content} onOpenArtifact={setOpen} />
        </LiveAnnounceContext.Provider>
      </div>
      <div className="relative shrink-0 px-3 pb-3">
        <RunAnnouncer activity={c.transcript.liveRun?.activity ?? null} agentName={c.agent?.name ?? ""} finished={c.finishedAnnouncement} />
        <LiveHint activity={c.transcript.liveRun?.activity ?? null} />
        <LiveStripSlot turns={c.transcript.turns} scrollRoot={scrollEl} since={c.transcript.liveRun?.activity?.since ?? null} onShown={setStripShown} />
        {canEdit && <ChipRow chips={chips} disabled={running || saving || waiting > 0} notice={notice} />}
        <Composer
          {...c.composer}
          // 面板里就是改这一份：不切到别的搭建、不「学一下」
          build={undefined}
          learn={undefined}
          status={canEdit && (live.running || waiting > 0) ? <RunStatusBar running={live.running} counts={runStatusCounts(lastTurnSteps(c.transcript.turns), waiting, live.questions.length)} startedAt={live.runStartedAt} waitedMs={live.waitedMs} waitingSince={live.waitingSince} scrollRoot={scrollEl} task={liveWorkStatus(c.transcript.turns)} /> : null}
          trailing={<JumpToLatest show={!atBottom} onClick={scrollToBottom} />}
          mode={saving && c.composer.mode === "idle" ? "sending" : c.composer.mode}
          placeholder={live.running ? c.composer.placeholder : (copy?.placeholder ?? panelCopy(module).placeholder)}
          context={contextChip}
          onSend={() => void send()}
        />
      </div>
      {open && (
        <div className="absolute inset-0 z-10">
          <ArtifactSplit artifact={open} onClose={closeArtifact} />
        </div>
      )}
    </div>
  );
}
