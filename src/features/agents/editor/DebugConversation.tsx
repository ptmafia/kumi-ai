import { useCallback, useEffect, useRef, useState } from "react";
import { JumpToLatest } from "@/features/conversation/JumpToLatest";
import { CircleAlert, MessageSquareOff } from "lucide-react";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LiveHint, RunAnnouncer, RunStatusBar, lastTurnSteps, runStatusCounts } from "@/features/conversation/RunStatus";
import { LiveAnnounceContext, liveWorkStatus } from "@/features/conversation/WorkCard";
import { LiveStripSlot } from "@/features/conversation/LiveStrip";
import { ArtifactSplit, type OpenArtifact } from "@/features/conversation/ArtifactSplit";
import { Composer } from "@/features/conversation/Composer";
import { SaveArtifactDialog } from "@/features/conversation/SaveArtifactDialog";
import { Transcript } from "@/features/conversation/Transcript";
import { useConversation } from "@/features/conversation/useConversation";
import { useStickToBottom } from "@/features/conversation/useStickToBottom";
import { t } from "@/lib/i18n";
import { REMOVED_DEBUG_TEXT, debugStatusOf, type DebugStatus } from "../debug";

/**
 * 一个调试会话的窄栏（spec §9.3）。DebugPanel 以 sessionId 为 key 挂载它：换了会话（「重新开始」后再发送、
 * 「保存并重试」）就整个重新挂载，useConversation 重新打开会话，并按 outbox 发出第一条输入。
 * 会话编排全部在 M1 的 useConversation 里：加载与重试、outbox 首发、发送与重新同步、插话 / 停止、
 * 审批与"以后自动允许"、重新连接、资产识别。这里只做布局，与 ConversationPage 是同一套部件的另一种排法。
 * "保存并发送"：先保存，保存成功才用 c.send 发出；校验没过或保存失败时，输入留在输入框里。
 * Agent 在别处被删了（removed）：对话照常显示，输入框只读（修复 F3）。
 * 页头正在保存（saving）：本来能发送的输入框进入"发送中"（终审 Minor 5）；运行中的停止 / 插话不受影响。
 */
export function DebugConversation({
  sessionId,
  data,
  refresh,
  needsSave,
  removed,
  saving,
  saveFirst,
  onStatus,
  onNewRun,
  onNotFound,
}: {
  sessionId: string;
  data: Bootstrap;
  refresh: () => Promise<void>;
  /** 有未保存的更改：发送前要先保存 */
  needsSave: boolean;
  /** 这个 Agent 已在别处被删除：不能再发送 */
  removed: boolean;
  /** 页头正在保存 */
  saving: boolean;
  saveFirst: () => Promise<Resource<AgentConfig> | null>;
  onStatus: (s: DebugStatus) => void;
  /** 这个会话里开始了一次新的运行（发送、重试）：DebugPanel 据此清掉"下一条消息起生效"的提示 */
  onNewRun: () => void;
  /** 会话不存在（已被删除）：DebugPanel 清掉本机记着的试用会话 */
  onNotFound?: () => void;
}) {
  const c = useConversation({ sessionId, data, refresh });
  const [open, setOpen] = useState<OpenArtifact | null>(null);
  const [savingArtifact, setSavingArtifact] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  // 底部「正在做」细条在显示：取数进度由它播，工作卡片里不重复播（LiveStrip.tsx）
  const [stripShown, setStripShown] = useState(false);
  // 稳定引用：资产浮层的 Esc 监听不随每个流式 token 重新注册（与 ConversationPage 的 M9 相同）
  const closeArtifact = useCallback(() => setOpen(null), []);
  const { atBottom, scrollToBottom } = useStickToBottom(scrollEl);

  const { hasHistory, running, lastInput } = debugStatusOf(c.live);
  useEffect(() => onStatus({ hasHistory, running, lastInput }), [hasHistory, running, lastInput, onStatus]);
  // 发送成功（reducer 的 "sent"）会换上新的 runId：新的这次运行用的是最新保存的配置
  const runId = c.live.runId;
  const seenRun = useRef(runId);
  useEffect(() => {
    if (runId && runId !== seenRun.current) onNewRun();
    seenRun.current = runId;
  }, [runId, onNewRun]);

  const sendWithSave = async () => {
    const input = c.composer.value.trim();
    if (!input) return;
    setSavingConfig(true);
    let saved: Resource<AgentConfig> | null = null;
    try {
      saved = await saveFirst();
    } finally {
      setSavingConfig(false);
    }
    // 走输入框的发送逻辑：带上已上传好的附件、斜杠命令照常识别
    if (saved) c.composer.onSend();
  };

  const notFound = c.status === "notFound";
  const notFoundRef = useRef(onNotFound);
  notFoundRef.current = onNotFound;
  useEffect(() => {
    if (notFound) notFoundRef.current?.();
  }, [notFound]);

  if (c.status === "notFound")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5">
        <EmptyState compact icon={MessageSquareOff} title={t("试用会话已被删除")} description={t("点「重新开始」新建一个试用会话。")} />
      </div>
    );
  if (c.status === "error")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5">
        <EmptyState
          compact
          icon={CircleAlert}
          title={t("试用会话加载失败")}
          description={c.loadError}
          action={
            <Button variant="secondary" size="sm" onClick={c.retryLoad}>
              {t("重试")}
            </Button>
          }
        />
      </div>
    );
  if (!c.detail || !c.session)
    return (
      <div className="flex flex-col gap-3 px-4 py-6">
        <Skeleton className="ml-auto h-9 w-3/5" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-16 w-full" />
      </div>
    );

  const { live, canEdit, session } = c;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={setScrollEl} className="relative min-h-0 flex-1 overflow-y-auto">
        <LiveAnnounceContext.Provider value={stripShown}>
        <Transcript variant="panel" {...c.transcript}
            // 调试窄栏不发起评审（评审单要写回真实会话）
            onRequestReview={undefined} activeArtifact={open?.url ?? open?.content} onOpenArtifact={setOpen} />
        </LiveAnnounceContext.Provider>
      </div>
      <div className="relative shrink-0 px-4 pb-3">
        <RunAnnouncer activity={c.transcript.liveRun?.activity ?? null} agentName={c.agent?.name ?? ""} finished={c.finishedAnnouncement} />
        <LiveHint activity={c.transcript.liveRun?.activity ?? null} />
        <LiveStripSlot turns={c.transcript.turns} scrollRoot={scrollEl} since={c.transcript.liveRun?.activity?.since ?? null} onShown={setStripShown} />
        <Composer
          {...c.composer}
          // 运行状态在输入框底栏（运行中 · 总时长 · N 个失败 · N 项等你处理；查看者处理不了确认，不显示）
          status={canEdit && (live.running || live.approvals.length + live.questions.length > 0) ? <RunStatusBar running={live.running} counts={runStatusCounts(lastTurnSteps(c.transcript.turns), live.approvals.length + live.questions.length, live.questions.length)} startedAt={live.runStartedAt} waitedMs={live.waitedMs} waitingSince={live.waitingSince} scrollRoot={scrollEl} task={liveWorkStatus(c.transcript.turns)} /> : null}
          trailing={<JumpToLatest show={!atBottom} onClick={scrollToBottom} />}
          mode={removed ? "readonly" : savingConfig || (saving && c.composer.mode === "idle") ? "sending" : c.composer.mode}
          placeholder={live.running ? c.composer.placeholder : t("发送测试消息…")}
          readonlyText={removed ? REMOVED_DEBUG_TEXT : c.composer.readonlyText}
          sendLabel={needsSave ? t("保存并发送") : undefined}
          onSend={needsSave ? () => void sendWithSave() : c.composer.onSend}
        />
      </div>
      {open && (
        // 裁定 M2-24：调试栏放不下 56% 的分栏，资产盖住对话区（栏头仍可见），关掉回到对话
        <div className="absolute inset-0 z-10">
          <ArtifactSplit artifact={open} onClose={closeArtifact} onSave={canEdit && !open.url ? () => setSavingArtifact(true) : undefined} />
        </div>
      )}
      {open && (
        <SaveArtifactDialog
          open={savingArtifact}
          onClose={() => setSavingArtifact(false)}
          artifact={open}
          sessionArtifacts={c.transcript.artifacts.sessionArtifacts}
          agentId={session.agentId}
          sessionId={sessionId}
          onSaved={refresh}
        />
      )}
    </div>
  );
}
