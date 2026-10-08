import { useCallback, useState } from "react";
import { Activity, ArrowDown, CircleAlert, Lock, MessageSquareOff, MoreHorizontal, Share2 } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { go } from "@/app/useRoute";
import { ApprovalBanner } from "./ApprovalBanner";
import { ArtifactSplit, type OpenArtifact } from "./ArtifactSplit";
import { Composer } from "./Composer";
import { ReferenceScopeButton } from "./ReferenceScope";
import { QueuePanel } from "./QueuePanel";
import { RunTraceDialog } from "./RunTrace";
import { ConversationHeader } from "./ConversationHeader";
import { sessionStatsText } from "./stats";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { ShareDialog } from "../assets/ShareDialog";
import { useComposerPrefill } from "@/lib/composerBus";
import { AddToSetDialog, StartEvalDialog } from "../evals/parts";
import { Transcript } from "./Transcript";
import { emptySessionStarters } from "./starters";
import { useApprovalInView } from "./useApprovalInView";
import { useConversation } from "./useConversation";
import { useStickToBottom } from "./useStickToBottom";
import { t } from "@/lib/i18n";

/** 会话页（spec §7）：编排在 useConversation，内容区在 Transcript；这里只管页面布局、⋯ 菜单与资产分栏。 */
export function ConversationPage({ data, sessionId, refresh }: { data: Bootstrap; sessionId: string; refresh: () => Promise<void> }) {
  const c = useConversation({ sessionId, data, refresh });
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
  const actions = useSessionActions({ data, refresh, currentSessionId: sessionId });
  // M9：稳定引用，资产分栏的 Esc 监听不随每个流式 token 重新注册
  const closeArtifact = useCallback(() => setOpen(null), []);
  const { atBottom, scrollToBottom } = useStickToBottom(scrollEl);
  const approvalInView = useApprovalInView(scrollEl, c.live.approvals.map((a) => a.actionId).join());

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
  if (!c.detail || !c.session)
    return (
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-6 py-10">
        <Skeleton className="ml-auto h-9 w-2/5" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-20 w-full" />
      </div>
    );

  const { session, live, canEdit } = c;
  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col">
        <ConversationHeader
          title={c.title}
          session={session}
          agent={c.agent}
          data={data}
          runs={c.detail.runs}
          turns={c.transcript.turns}
          otherBranchTurns={c.detail.otherBranchUserMessages ?? 0}
          canEdit={canEdit}
          onRename={c.rename}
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
                {/* 窄屏页头放不下统计：放在菜单顶上 */}
                <DropdownMenuLabel className="font-sans text-caption font-normal tabular-nums text-ink-3 sm:hidden">
                  {sessionStatsText(c.detail.runs, c.transcript.turns, c.detail.otherBranchUserMessages ?? 0)}
                </DropdownMenuLabel>
                <DropdownMenuSeparator className="sm:hidden" />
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
        <div ref={setScrollEl} className="relative min-h-0 flex-1 overflow-y-auto">
          <Transcript
            variant="page"
            {...c.transcript}
            activeArtifact={open?.url ?? open?.content}
            onOpenArtifact={setOpen}
            onEvalRun={canEdit && session ? (runId, answer, mode) => setEvalTarget({ runId, answer, mode }) : undefined}
            starters={emptySessionStarters(c.agent, { canEdit, archived: !!session.archived })}
            onStarter={c.setDraft}
          />
        </div>
        <div className="relative shrink-0 px-6 pb-4">
          {!atBottom && (
            <Button variant="secondary" size="sm" className="absolute -top-10 left-1/2 -translate-x-1/2" onClick={scrollToBottom}>
              <ArrowDown />
              {t("回到最新")}
            </Button>
          )}
          <div className="mx-auto w-full max-w-[720px]">
            {/* 查看者处理不了审批，不提示"等你确认" */}
            {canEdit && live.approvals.length > 0 && !approvalInView && <ApprovalBanner count={live.approvals.length} scrollRoot={scrollEl} />}
            {canEdit && <QueuePanel items={live.queue} onCancel={c.cancelQueued} />}
            <Composer {...c.composer} onUnarchive={canEdit ? () => actions.run("unarchive", session) : undefined} />
          </div>
        </div>
      </section>
      {open && (
        <div className="w-[56%] max-w-[960px] shrink-0 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-6 motion-safe:duration-panel motion-safe:ease-standard">
          <ArtifactSplit artifact={open} onClose={closeArtifact} onSave={canEdit && !open.url ? () => setSaving(true) : undefined} />
        </div>
      )}
      {open && (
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
      {evalTarget?.mode === "evaluate" && session && (
        <StartEvalDialog agents={[{ id: session.agentId, name: c.agent?.name ?? "" }]} sets={[]} initial={{ kind: "records", agentId: session.agentId, runIds: [evalTarget.runId] }} onClose={() => setEvalTarget(null)} />
      )}
      {evalTarget?.mode === "addToSet" && <AddToSetDialog source={{ runId: evalTarget.runId }} answer={evalTarget.answer} passed={null} onClose={() => setEvalTarget(null)} />}
      {sharing && <ShareDialog assetId={sessionId} name={c.title} kind="conversation" onClose={() => setSharing(false)} />}
      <RunTraceDialog runId={live.runId ?? c.detail.runs.at(-1)?.id ?? null} open={traceOpen} onClose={() => setTraceOpen(false)} />
    </div>
  );
}
