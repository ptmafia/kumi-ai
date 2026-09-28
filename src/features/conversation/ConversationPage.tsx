import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, MessageSquareOff, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { patch, post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { go } from "@/app/useRoute";
import { detectArtifact, type DetectedArtifact } from "@/lib/artifact";
import { ApprovalCard } from "./ApprovalCard";
import { ArtifactCard } from "./ArtifactCard";
import { ArtifactSplit, type OpenArtifact } from "./ArtifactSplit";
import { Composer } from "./Composer";
import { composerMode } from "./composerMode";
import { ConversationHeader } from "./ConversationHeader";
import { AgentByline, AssistantText, Thinking, UserMessage } from "./Messages";
import { buildTurns, stepArtifactIds } from "./model";
import { NoticeLine, RunErrorItem } from "./Notices";
import { takeOutbox } from "./outbox";
import { resyncOutcome } from "./resync";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { sessionTitle } from "./stats";
import { StepGroup } from "./Steps";
import type { PendingApproval, Turn } from "./types";
import { useRunStream, type SessionDetail } from "./useRunStream";
import { useStickToBottom } from "./useStickToBottom";
import { useToolLabeler } from "./useToolLabeler";

const bytesOf = (s: string) => new Blob([s]).size;
const contentOf = (r: Resource) => (r.data as { content: string }).content;

export function ConversationPage({ data, sessionId, refresh }: { data: Bootstrap; sessionId: string; refresh: () => Promise<void> }) {
  const canEdit = data.workspace.role !== "viewer";
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState<OpenArtifact | null>(null);
  const [saving, setSaving] = useState(false);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const label = useToolLabeler(data.resources);
  const actions = useSessionActions({ data, refresh, currentSessionId: sessionId });
  const quietRefresh = useCallback(() => void refresh().catch(() => {}), [refresh]);

  const stream = useRunStream({
    sessionId,
    onFinished: () => {
      void stream.reload().then(setDetail).catch(() => {});
      quietRefresh();
    },
    onArtifactCreated: quietRefresh,
  });
  const { live, send, load } = stream;

  const doSend = useCallback(
    async (input: string) => {
      setSending(true);
      const r = await send(input);
      setSending(false);
      if (r.ok) {
        setDraft("");
        quietRefresh();
        return;
      }
      // 409（会话正在运行）或网络错误：运行可能其实已经在服务端建好了，重新同步一次。
      // 服务端确实有这个在途运行时，load 之后就会订阅它，不再显示"重试"。
      if (r.status === 409 || r.status === undefined) {
        void load()
          .then((d) => {
            setDetail(d);
            quietRefresh();
            // 重新同步会清掉发送失败的提示，所以按服务端的真实状态处理草稿（见 resync.ts）
            const outcome = resyncOutcome(d, input, r.status);
            if (outcome === "clear") {
              // 其实已经发出去了：清空草稿——但用户已经接着改了草稿时不动它
              setDraft((v) => (v.trim() === input.trim() ? "" : v));
            } else if (outcome === "restore") {
              // 确实没发出去：把输入还给输入框（输入框为空时），并再提示一次原因，不让它悄悄丢失
              setDraft((v) => v || input);
              toast.error(r.message);
            }
          })
          .catch(() => {});
      }
    },
    [send, load, quietRefresh],
  );

  useEffect(() => {
    let cancelled = false;
    load()
      .then(async (d) => {
        if (cancelled) return;
        setDetail(d);
        const pending = takeOutbox(sessionId);
        if (pending && !d.session.activeRun && d.messages.length === 0) await doSend(pending);
      })
      .catch((e) => {
        if (cancelled) return;
        if ((e as { status?: number }).status === 404) setNotFound(true);
        else toast.error((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每个会话只加载一次（RouteView 以 sessionId 为 key）
  }, [sessionId]);

  const turns = useMemo(
    () =>
      buildTurns({
        messages: live.messages,
        running: live.running,
        partial: live.partial,
        tools: live.tools,
        approvals: live.approvals,
        notices: live.notices,
        error: live.error,
        errorKind: live.errorKind,
        pendingUser: live.pendingUser,
        label,
      }),
    [live, label],
  );
  const { atBottom, scrollToBottom } = useStickToBottom(scrollEl);
  const approvalInView = useApprovalInView(scrollEl, live.approvals.map((a) => a.actionId).join());
  // 资产卡片的位置（spec §7.5）：create_artifact 产出的挂在步骤下，消息里识别出的挂在消息下，其余（旧数据）放在末尾。
  // 已落库的文本项和步骤里的 artifactId 都只由 messages 决定（流式 partial 不参与检测），所以只在消息或资源变化时
  // 重算，不随每个流式 token 重跑 detectArtifact。
  const artifacts = useMemo(() => {
    const sessionArtifacts = data.resources.filter((r) => r.kind === "artifact" && (r.data as { sessionId?: string })?.sessionId === sessionId);
    const inText = new Map<string, DetectedArtifact>(); // 文本项 id → 从中识别出的资产
    for (const t of turns)
      for (const i of t.items)
        if (i.type === "text" && !i.streaming) {
          const a = detectArtifact(i.markdown);
          if (a) inText.set(i.id, a);
        }
    const inMessages = new Set([...inText.values()].map((a) => a.content));
    const referenced = stepArtifactIds(turns);
    return {
      sessionArtifacts,
      byId: new Map(sessionArtifacts.map((r) => [r.id, r])),
      inText,
      orphans: sessionArtifacts.filter((r) => !referenced.has(r.id) && !inMessages.has(contentOf(r))),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- turns 里参与计算的部分只由 live.messages 决定
  }, [live.messages, data.resources, sessionId]);

  if (notFound)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={MessageSquareOff}
          title="会话不存在"
          description="它可能已被删除。"
          action={<Button onClick={() => go({ name: "home" })}>返回首页</Button>}
        />
      </div>
    );
  if (!detail)
    return (
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-6 py-10">
        <Skeleton className="ml-auto h-9 w-2/5" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-20 w-full" />
      </div>
    );

  const bootSession = data.sessions.find((s) => s.id === sessionId);
  const session: Session = { ...detail.session, ...(bootSession ? { name: bootSession.name, archived: bootSession.archived } : {}) };
  const agent = data.resources.find((r) => r.id === session.agentId) as Resource<AgentConfig> | undefined;
  const agentOf = (id: string) => data.resources.find((r) => r.id === id) as Resource<AgentConfig> | undefined;
  const { sessionArtifacts, byId, inText, orphans } = artifacts;
  const isSaved = (content: string) => sessionArtifacts.some((r) => contentOf(r) === content);

  const last = turns.at(-1);
  const busy =
    !!live.partial ||
    live.approvals.length > 0 ||
    !!last?.items.some((i) => i.type === "steps" && i.steps.some((s) => s.status === "running" || s.status === "awaiting"));
  const mode = composerMode({ draft, running: live.running, sending, archived: !!session.archived, canEdit });
  const retry = canEdit && live.lastInput && !live.running && !sending ? () => void doSend(live.lastInput!) : undefined;

  const decide = (a: PendingApproval) => async (d: { approved: boolean; reason: string; alwaysAllow: boolean }) => {
    try {
      if (d.alwaysAllow && a.tool) await post(`/agents/${a.agentId}/auto-approve`, { tool: a.tool, enabled: true });
      await post(`/actions/${a.actionId}/decision`, { approved: d.approved, reason: d.reason });
      stream.dismissApproval(a.actionId);
    } catch (e) {
      // 409：该审批已经处理或过期（例如等待超时后被自动拒绝，超时不会发 approval_decided）——移除卡片
      if ((e as { status?: number }).status === 409) stream.dismissApproval(a.actionId);
      toast.error((e as Error).message);
    }
  };
  // 重新连接：以接口为准重置（有在途运行就重新订阅）；侧栏的运行状态也可能过期了（例如服务端重启过），一起刷新
  const reconnect = () =>
    void load()
      .then((d) => {
        setDetail(d);
        quietRefresh();
      })
      .catch(() => toast.error("重新连接失败，请稍后再试"));
  const card = (title: string, content: string, key: string) => (
    <ArtifactCard
      key={key}
      title={title}
      bytes={bytesOf(content)}
      saved={isSaved(content)}
      active={open?.content === content}
      onOpen={() => setOpen({ title, content })}
    />
  );

  const renderTurn = (t: Turn) => (
    <section key={t.id} className="flex flex-col gap-3">
      {t.user && <UserMessage text={t.user.text} createdAt={t.user.createdAt} />}
      {t.items.length > 0 && agent && <AgentByline name={agent.name} color={agent.data.color} />}
      {t.items.map((i) => {
        switch (i.type) {
          case "steps":
            return (
              <Fragment key={i.id}>
                <StepGroup steps={i.steps} live={t.running} />
                {i.steps
                  .filter((s) => s.artifactId)
                  .map((s) => {
                    const r = byId.get(s.artifactId!);
                    return r ? (
                      card(r.name, contentOf(r), `${i.id}-${s.id}`)
                    ) : (
                      <p key={`${i.id}-${s.id}`} className="m-0 text-caption text-ink-3">
                        资产已创建，正在载入…
                      </p>
                    );
                  })}
              </Fragment>
            );
          case "text": {
            const art = i.streaming ? null : (inText.get(i.id) ?? null);
            return (
              <Fragment key={i.id}>
                <AssistantText markdown={i.markdown} streaming={i.streaming} tokens={i.tokens} createdAt={i.createdAt} showTokens={canEdit} />
                {art && card(art.title, art.content, `${i.id}-art`)}
              </Fragment>
            );
          }
          case "approvals":
            return i.approvals.map((a) => (
              <ApprovalCard
                key={a.actionId}
                approval={a}
                timeoutSeconds={agentOf(a.agentId)?.data.approvalTimeoutSeconds ?? 300}
                canEdit={canEdit}
                onDecide={decide(a)}
              />
            ));
          case "notice":
            return <NoticeLine key={i.id} tone={i.tone} text={i.text} />;
          case "error":
            return i.kind === "stream" ? (
              <RunErrorItem key={i.id} message={i.message} retryLabel="重新连接" onRetry={reconnect} />
            ) : (
              // 重试重发的是最近一次的输入，只挂在最后一轮的错误上：更早的轮次重发它是错的
              <RunErrorItem key={i.id} message={i.message} onRetry={t === last ? retry : undefined} />
            );
        }
      })}
    </section>
  );

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col">
        <ConversationHeader
          title={sessionTitle(bootSession, detail.session)}
          session={session}
          agent={agent}
          data={data}
          runs={detail.runs}
          canEdit={canEdit}
          onRename={async (name) => {
            try {
              await patch(`/sessions/${sessionId}`, { name });
              quietRefresh();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
          menu={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="会话操作">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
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
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-6 py-6">
            {turns.map(renderTurn)}
            {orphans.map((r) => card(r.name, contentOf(r), r.id))}
            {live.running && !busy && <Thinking />}
            {!turns.length && !live.running && (
              <EmptyState compact title={agent ? `和${agent.name}开始对话` : "开始对话"} description={agent?.data.description || undefined} />
            )}
          </div>
        </div>
        <div className="relative shrink-0 px-6 pb-4">
          {!atBottom && (
            <Button variant="secondary" size="sm" className="absolute -top-10 left-1/2 -translate-x-1/2" onClick={scrollToBottom}>
              <ArrowDown />
              回到最新
            </Button>
          )}
          <div className="mx-auto w-full max-w-[720px]">
            {/* 查看者处理不了审批，不提示"等你确认" */}
            {canEdit && live.approvals.length > 0 && !approvalInView && (
              <button
                type="button"
                onClick={() => scrollEl?.querySelector("[data-approval]")?.scrollIntoView({ behavior: "smooth", block: "center" })}
                className="mb-2 flex w-full items-center gap-2 rounded-md bg-warn-bg px-3 py-1.5 text-left text-caption text-warn-fg"
              >
                <AlertTriangle className="size-3.5" />
                有 {live.approvals.length} 个操作等你确认
                <ArrowDown className="ml-auto size-3.5" />
              </button>
            )}
            <Composer
              value={draft}
              onChange={setDraft}
              mode={mode}
              placeholder={live.running ? "Agent 运行中，可以补充要求…" : `回复${agent?.name ?? "Agent"}…`}
              readonlyText="你是查看者，无法发送消息"
              onSend={() => void doSend(draft.trim())}
              onSteer={async (m) => {
                if (await stream.steer(draft.trim(), m)) setDraft("");
              }}
              onStop={() => void stream.stop()}
              onUnarchive={canEdit ? () => actions.run("unarchive", session) : undefined}
            />
          </div>
        </div>
      </section>
      {open && (
        <div className="w-[56%] max-w-[960px] shrink-0">
          <ArtifactSplit artifact={open} onClose={() => setOpen(null)} onSave={canEdit ? () => setSaving(true) : undefined} />
        </div>
      )}
      {open && (
        <SaveArtifactDialog
          open={saving}
          onClose={() => setSaving(false)}
          artifact={open}
          sessionArtifacts={sessionArtifacts}
          agentId={session.agentId}
          sessionId={sessionId}
          onSaved={refresh}
        />
      )}
      {actions.dialogs}
    </div>
  );
}

/**
 * 审批卡是否有至少一张在可视范围内（spec §7.4：卡片滚出视野时，composer 上方出现提示条）。
 * approvalIds：当前待审批项的 actionId 拼起来——只有待审批的集合变了才重新观察，不随每个流式 token 重建。
 */
function useApprovalInView(root: HTMLElement | null, approvalIds: string) {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (!root || !approvalIds) {
      setInView(true);
      return;
    }
    const els = root.querySelectorAll("[data-approval]");
    if (!els.length) return;
    const seen = new Set<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) seen.add(e.target);
          else seen.delete(e.target);
        }
        setInView(seen.size > 0);
      },
      { root },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [root, approvalIds]);
  return inView;
}
