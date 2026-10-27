import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StepWaitingForContext } from "./Steps";
import { canEdit as canEditRole } from "@/app/permissions";
import { StartReviewDialog } from "../reviews/StartReviewDialog";
import { JumpToLatest } from "./JumpToLatest";
import { Activity, CircleAlert, Lock, MessageSquareOff, MoreHorizontal, Share2 } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { go } from "@/app/useRoute";
import { LiveHint, RunAnnouncer, RunStatusBar, lastTurnSteps, runStatusCounts } from "@/features/conversation/RunStatus";
import { LiveAnnounceContext, liveWorkStatus } from "@/features/conversation/WorkCard";
import { LiveStripSlot } from "./LiveStrip";
import { HistorySkeleton } from "./HistorySkeleton";
import { useMarkRead } from "@/app/unread";
import { ArtifactSplit, type OpenArtifact } from "./ArtifactSplit";
import { Composer } from "./Composer";
import { CreditsBar, useCreditsOut } from "./CreditsBar";
import { NoModelBanner } from "@/features/settings/providers/NoModelBanner";
import { MemoryNotice } from "./MemoryNotice";
import { ReferenceScopeButton } from "./ReferenceScope";
import { QueuePanel } from "./QueuePanel";
import { RunTraceDialog } from "./RunTrace";
import { ConversationHeader } from "./ConversationHeader";
import { AutomationLine } from "./AutomationLine";
import { FillOriginLine } from "./FillOriginLine";
import { sessionStatsText } from "./stats";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { ShareDialog } from "../assets/ShareDialog";
import { useComposerPrefill } from "@/lib/composerBus";
import { AddToSetDialog, StartEvalDialog } from "../evals/parts";
import { Transcript } from "./Transcript";
import { InlineIntegrationDrawer } from "./InlineIntegrationDrawer";
import { emptySessionStarters } from "./starters";
import { useConversation } from "./useConversation";
import { AppViewEnvContext, type AppViewEnv } from "../ui-host/AppViewEnv";
import { useStickToBottom } from "./useStickToBottom";
import { t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";
import { Spinner } from "@/components/ui/spinner";
import { keepScrollAfterPrepend } from "./history";
import { IntegrationReadyContext } from "./IntegrationCard";
import { OnboardingProvider, useOnboardingSession } from "@/features/onboarding/OnboardingContext";
import { OnboardingResume } from "@/features/onboarding/OnboardingResume";
import { activeNoteId, describeText, resumeView } from "@/features/onboarding/model";

/** 会话页（spec §7）：编排在 useConversation，内容区在 Transcript；这里只管页面布局、⋯ 菜单与资产分栏。 */
export function ConversationPage({ data, sessionId, refresh }: { data: Bootstrap; sessionId: string; refresh: () => Promise<void> }) {
  const c = useConversation({ sessionId, data, refresh });
  usePageTitle(c.detail ? c.title : null);
  // 积分用完（计费 B3，设计 3.5）：Agent 用 Kumi 模型时输入框上方一行提示
  const creditsOut = useCreditsOut(data, c.agent, c.creditsRejected, c.live.running);
  useComposerPrefill(c.setDraft);
  // 评估这次回答 / 加入评估集（docs/superpowers/specs/2026-10-07-agent-eval-design.md §6）
  const [evalTarget, setEvalTarget] = useState<{ runId: string; answer: string; mode: "evaluate" | "addToSet" } | null>(null);
  const [open, setOpen] = useState<OpenArtifact | null>(null);
  const [saving, setSaving] = useState(false);
  /** 运行追踪对话框（Phase 7）：看最近一次运行的 span */
  const [traceOpen, setTraceOpen] = useState(false);
  /** 会话也是资产：分享给成员查看或一起继续 */
  const [sharing, setSharing] = useState(false);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  // 底部「正在做」细条在显示：取数进度由它播，工作卡片里不重复播（LiveStrip.tsx）
  const [stripShown, setStripShown] = useState(false);
  const actions = useSessionActions({ data, refresh, currentSessionId: sessionId, onChanged: (id, p) => id === sessionId && c.patchSession(p) });
  // M9：稳定引用，资产分栏的 Esc 监听不随每个流式 token 重新注册
  // 关掉分栏后焦点回到打开它的那个按钮（「打开预览」、资产卡片），不落到 <body>（docs/ui-patterns.md「焦点」）
  const opener = useRef<HTMLElement | null>(null);
  const openArtifact = useCallback((a: OpenArtifact) => {
    opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setOpen(a);
  }, []);
  const closeArtifact = useCallback(() => {
    setOpen(null);
    requestAnimationFrame(() => {
      const el = opener.current;
      if (el?.isConnected) el.focus();
    });
  }, []);
  // 应用工具界面的环境（交互卡片 §5.5、§5.6）：发消息、展开到右侧分栏
  const appEnv = useMemo<AppViewEnv>(
    () => ({
      sessionId,
      canEdit: c.canEdit && !c.session?.archived,
      sendMessage: c.sendAppMessage,
      fillComposer: (text: string) => c.setDraft(text),
      openSide: (v) => setOpen({ title: v.title, content: "", app: v }),
      closeSide: () => setOpen((o) => (o?.app ? null : o)),
      sideStepId: open?.app?.stepId ?? null,
    }),
    [sessionId, c.canEdit, c.session?.archived, c.sendAppMessage, c.setDraft, open?.app?.stepId],
  );
  const { atBottom, scrollToBottom } = useStickToBottom(scrollEl);
  // 对话式上手（只在自己的「开始使用 Kumi」会话里生效）：Kumi 的每一步、点选、输入框上方的「接着做」
  const turns = c.transcript.turns;
  const onboarding = useOnboardingSession({
    workspaceId: data.workspace.id,
    sessionId,
    reload: c.reload,
    refreshApp: () => void refresh().catch(() => {}),
    send: (text) => void c.send(text),
    setDraft: c.setDraft,
    running: c.live.running,
    canSend: c.canEdit && !c.session?.archived,
    activeIdOf: (st) => activeNoteId(turns, st),
  });
  // 上手停在「你负责什么」：输入框里打的一句普通的话交给孵化（模型声明孵化内容；不是在说自己做什么时照常发给 Kumi，h 流第三节）
  const roleStep = !!onboarding.api && onboarding.state?.current === "role" && !onboarding.state.await;
  const composerProps = roleStep
    ? {
        ...c.composer,
        placeholder: onboarding.api!.busy === "describe" ? t("正在按你说的搭…") : t("用一句话说你做什么…"),
        mode: onboarding.api!.busy === "describe" ? ("sending" as const) : c.composer.mode,
        onSend: () => {
          const text = describeText(onboarding.state, { draft: c.composer.value, attachments: c.composer.attachments.length, references: c.composer.references.length, running: c.live.running, mentioned: !!c.composer.mention?.current, build: !!c.composer.build?.value });
          if (text) void onboarding.api!.describe(text);
          else c.composer.onSend();
        },
      }
    : c.composer;
  const [resumeDismissed, setResumeDismissed] = useState(false);
  const resume = resumeView(turns, onboarding.state, { dismissed: resumeDismissed, running: c.live.running });
  // 停在「接上数据」：集成卡片看到接好了，交给上手往下走（不替用户说「接着答」）
  const onIntegrationReady = useMemo(() => (onboarding.state?.current === "connect" && onboarding.api ? () => void onboarding.api!.act({ step: "connect", choice: "check" }, "check") : null), [onboarding.state?.current, onboarding.api]);
  // 打开会话、运行结束、等你处理、页面回到前台时报告已读（侧栏未读点，docs/ui-patterns.md「运行中与等待」）
  useMarkRead(sessionId, !!c.detail, `${c.live.running}:${c.myAwaiting}`);

  if (c.status === "notFound")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={MessageSquareOff}
          title={t("会话不存在")}
          description={t("它可能已被删除。")}
          action={<Button onClick={() => go({ name: "home" })}>{t("返回首页")}</Button>}
        />
      </div>
    );
  // 没有权限（走查 K-27）：不是「不存在」；说明可以请谁分享，给回到会话列表的出路
  if (c.status === "forbidden")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={Lock}
          title={t("没有权限查看这个会话")}
          description={c.forbidden || t("可以请会话的所有者分享给你。")}
          action={
            <Button variant="secondary" onClick={() => go({ name: "sessions" })}>
              {t("回到会话列表")}
            </Button>
          }
        />
      </div>
    );
  // I2：404 以外的加载错误原地显示，带重试（spec §14.2）
  if (c.status === "error")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState icon={CircleAlert} title={t("会话加载失败")} description={c.loadError} action={<Button onClick={c.retryLoad}>{t("重试")}</Button>} />
      </div>
    );
  if (!c.detail || !c.session) return <HistorySkeleton />;

  const { session, live, canEdit } = c;
  const lastTurn = c.transcript.turns.at(-1);
  const responder = lastTurn ? c.transcript.bylineOf?.(lastTurn)?.name : undefined;
  // 输入框底栏的运行状态（查看者处理不了确认，不显示）
  const status = canEdit ? (
    <RunStatusBar running={live.running} counts={runStatusCounts(lastTurnSteps(c.transcript.turns), c.myAwaiting, c.myQuestions)} startedAt={live.runStartedAt} waitedMs={live.waitedMs} waitingSince={live.waitingSince} scrollRoot={scrollEl} task={liveWorkStatus(c.transcript.turns)} queued={!!live.queued} />
  ) : null;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ConversationHeader
          title={c.title}
          session={session}
          agent={c.agent}
          data={data}
          runs={c.detail.runs}
          turns={c.transcript.turns}
          otherBranchTurns={(c.detail.otherBranchUserMessages ?? 0) + c.history.earlier}
          canEdit={canEdit}
          onRename={c.rename}
          onBuildChange={(b) => c.patchSession({ build: b })}
          onShare={canEdit ? () => setSharing(true) : undefined}
          references={<ReferenceScopeButton items={c.scope} onOpen={c.openReference} onRemove={c.removeFromScope} />}
          menu={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t("会话操作")}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              {/* 顺序（日文评审 #17）：分享 / 运行追踪 / 导出 / 归档 / 分隔线 / 删除——破坏性操作在最后 */}
              <DropdownMenuContent align="end" className="min-w-[200px] whitespace-nowrap">
                {/* 统计（N 轮 · N 次工具调用）放在菜单顶上，不占页头（一致性审查附录 A-2 / A-9） */}
                <DropdownMenuLabel className="font-sans text-caption font-normal tabular-nums text-ink-3">
                  {sessionStatsText(c.detail.runs, c.transcript.turns, (c.detail.otherBranchUserMessages ?? 0) + c.history.earlier)}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {canEdit && (
                  <DropdownMenuItem onSelect={() => setSharing(true)}>
                    <Share2 />
                    {t("分享会话…")}
                  </DropdownMenuItem>
                )}
                {c.detail.runs.length > 0 && (
                  <DropdownMenuItem onSelect={() => setTraceOpen(true)}>
                    <Activity />
                    {t("查看运行追踪")}
                  </DropdownMenuItem>
                )}
                <SessionActionItems
                  session={{ ...session, activeRun: live.running ? live.runId : null }}
                  role={data.workspace.role}
                  exclude={["rename"]}
                  onAction={(a) => actions.run(a, session)}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
        {/* 自动规则建的会话：哪条规则、这次为什么触发、暂停这条规则（本体 P1 N7） */}
        {c.detail.automation && <AutomationLine info={c.detail.automation} />}
        {/* 「等你处理」里点「补上」开的会话：来源写在这一条横幅里（第一句不再代发「来自…」） */}
        {c.detail.fillOrigin && <FillOriginLine origin={c.detail.fillOrigin} />}
        {/* overflow-anchor: none —— 往上拼进更早的消息后由 OlderMessages 自己校正滚动位置，不让浏览器的滚动锚定再挪一次 */}
        <div ref={setScrollEl} className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]">
          <OlderMessages root={scrollEl} history={c.history} onLoad={c.loadOlder} firstId={c.live.messages[0]?.id ?? null} />
          <AppViewEnvContext.Provider value={appEnv}>
          <OnboardingProvider value={onboarding.api}>
          <IntegrationReadyContext.Provider value={onIntegrationReady}>
          <StepWaitingForContext.Provider value={c.approvalWaitingFor}>
          <LiveAnnounceContext.Provider value={stripShown}>
          <Transcript
            variant="page"
            {...c.transcript}
            activeArtifact={open?.url ?? open?.content}
            onOpenArtifact={openArtifact}
            onCloseArtifact={closeArtifact}
            // 加入评估集只给编辑者以上（一致性审查附录 A-6：评估是改设置的人用的，成员、查看者不显示）
            onEvalRun={canEdit && canEditRole(data.workspace.role) && session ? (runId, answer, mode) => setEvalTarget({ runId, answer, mode }) : undefined}
            // 「这条回答不对」：看得到回答的人都能说（查看者也能），交给平台管理 · 试点
            answerFeedback
            starters={emptySessionStarters(c.agent, { canEdit, archived: !!session.archived })}
            onStarter={c.setDraft}
          />
          </LiveAnnounceContext.Provider>
          </StepWaitingForContext.Provider>
          </IntegrationReadyContext.Provider>
          </OnboardingProvider>
          </AppViewEnvContext.Provider>
        </div>
        <div className="relative shrink-0 px-6 pb-4">
          <div className="mx-auto w-full max-w-[720px]">
            <RunAnnouncer activity={c.transcript.liveRun?.activity ?? null} agentName={responder ?? c.agent?.name ?? ""} finished={c.finishedAnnouncement} />
            {canEdit && <QueuePanel items={live.queue} onCancel={c.cancelQueued} waitingOnYou={c.myAwaiting > 0} />}
            <LiveHint activity={c.transcript.liveRun?.activity ?? null} />
            {/* 正在跑的那一步滚出视野时：输入框正上方一条「正在做」，点了跳过去（「回到最新」在输入框底栏里，不重叠） */}
            <LiveStripSlot turns={c.transcript.turns} scrollRoot={scrollEl} since={c.transcript.liveRun?.activity?.since ?? null} onShown={setStripShown} />
            {creditsOut && canEdit && !live.running && <CreditsBar owner={data.workspace.role === "owner"} resetsAt={creditsOut.resetsAt} />}
            {/* Kumi 的会话、Kumi 会落到演示模型：输入框上方说清楚（与首页同一条） */}
            {canEdit && !!c.agent && c.agent.id === data.assistant?.agentId && <NoModelBanner data={data} refresh={refresh} className="mb-2" />}
            {/* 个人记忆：后台整理改了关于你的记忆，下次打开这段对话时安静地提示一次 */}
            {canEdit && <MemoryNotice sessionId={sessionId} />}
            {resume && onboarding.api && <OnboardingResume title={resume.title} left={resume.left} busy={!!onboarding.api.busy} onResume={() => void onboarding.api!.resume()} onDismiss={() => setResumeDismissed(true)} />}
            {c.buildGateDialog}
            <Composer {...composerProps} status={live.running || c.myAwaiting ? status : null} trailing={<JumpToLatest show={!atBottom} onClick={scrollToBottom} />} onUnarchive={canEdit ? () => actions.run("unarchive", session) : undefined} />
          </div>
        </div>
      </section>
      {open && (
        // 窄屏（< md）右侧分栏会把会话挤到一百多像素，整个盖住又会挡住待确认的卡（门槛 F03）：改成上下分栏——
        // 预览在上（占 45%，至少 240px），会话在下照常滚动、确认、输入；md 以上仍是右侧分栏
        <div className="order-first h-[45%] min-h-[240px] w-full shrink-0 md:order-none md:h-auto md:min-h-0 md:w-[56%] md:max-w-[960px] motion-safe:animate-in motion-safe:fade-in-0 md:motion-safe:slide-in-from-right-6 motion-safe:duration-panel motion-safe:ease-standard">
          <AppViewEnvContext.Provider value={appEnv}>
            <ArtifactSplit artifact={open} onClose={closeArtifact} onSave={canEdit && !open.url && !open.app ? () => setSaving(true) : undefined} />
          </AppViewEnvContext.Provider>
        </div>
      )}
      {open && !open.app && (
        <SaveArtifactDialog
          open={saving}
          onClose={() => setSaving(false)}
          artifact={open}
          sessionArtifacts={c.transcript.artifacts.sessionArtifacts}
          agentId={session.agentId}
          sessionId={sessionId}
          onSaved={refresh}
        />
      )}
      {actions.dialogs}
      {c.reviewing && (
        <StartReviewDialog sessionId={sessionId} stepId={c.reviewing.stepId} title={c.reviewing.title} me={data.user.id} onClose={c.closeReviewing} onStarted={c.reloadReviews} />
      )}
      {evalTarget?.mode === "evaluate" && session && (
        <StartEvalDialog agents={[{ id: session.agentId, name: c.agent?.name ?? "" }]} sets={[]} initial={{ kind: "records", agentId: session.agentId, runIds: [evalTarget.runId] }} onClose={() => setEvalTarget(null)} />
      )}
      {evalTarget?.mode === "addToSet" && <AddToSetDialog source={{ runId: evalTarget.runId }} answer={evalTarget.answer} passed={null} onClose={() => setEvalTarget(null)} />}
      {sharing && <ShareDialog assetId={sessionId} name={c.title} kind="conversation" onClose={() => setSharing(false)} />}
      {/* 「连接 X」「去连接」「打开集成」：集成详情就地盖在对话上打开（C 成熟连接，设计复核 C1） */}
      <InlineIntegrationDrawer data={data} refresh={refresh} />
      <RunTraceDialog runId={live.runId ?? c.detail.runs.at(-1)?.id ?? null} open={traceOpen} onClose={() => setTraceOpen(false)} />
    </div>
  );
}

/**
 * 长会话往上滚（规模化审查 S-11）：首屏只有最近 100 轮；顶部这一条进入可视区（提前 400px）就取更早的一段，
 * 也可以点「加载更早的消息」。拼到前面后把 scrollTop 加上内容增高的部分，正在看的那一屏不动。
 */
function OlderMessages({
  root,
  history,
  onLoad,
  firstId,
}: {
  root: HTMLDivElement | null;
  history: { hasMore: boolean; loading: boolean; error: string | null };
  onLoad: () => Promise<boolean>;
  firstId: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ top: number; height: number } | null>(null);
  const load = useCallback(() => {
    if (root) anchor.current = { top: root.scrollTop, height: root.scrollHeight };
    void onLoad().then((ok) => {
      if (!ok) anchor.current = null;
    });
  }, [root, onLoad]);
  // 更早的消息拼进来（第一条变了）：在浏览器绘制前校正滚动位置
  useLayoutEffect(() => {
    if (!root || !anchor.current) return;
    root.scrollTop = keepScrollAfterPrepend(anchor.current, root.scrollHeight);
    anchor.current = null;
  }, [firstId, root]);
  useEffect(() => {
    const el = ref.current;
    if (!root || !el || !history.hasMore || history.loading || history.error || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && load(), { root, rootMargin: "400px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root, history.hasMore, history.loading, history.error, load]);
  if (!history.hasMore) return null;
  return (
    <div ref={ref} className="flex items-center justify-center gap-2 pt-4 text-caption text-ink-3">
      {history.loading ? (
        <>
          <Spinner label={t("正在加载更早的消息…")} className="size-3.5" />
          {t("正在加载更早的消息…")}
        </>
      ) : history.error ? (
        <span role="alert" className="flex items-center gap-2 text-err-fg">
          {t("加载更早的消息失败：{error}", { error: history.error })}
          <Button variant="link" size="sm" onClick={load}>
            {t("重试")}
          </Button>
        </span>
      ) : (
        <Button variant="ghost" size="sm" onClick={load}>
          {t("加载更早的消息")}
        </Button>
      )}
    </div>
  );
}
