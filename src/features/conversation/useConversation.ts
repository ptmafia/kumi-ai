/**
 * 一个会话的编排（从 ConversationPage 搬出）：加载与重试、outbox 首发、发送与重新同步、插话 / 停止、
 * 审批决策（含"以后自动允许"）、重新连接、重试、轮次归并、资产识别、页头改名。
 * 会话页和 M2 编辑器的调试窄栏共用：页面只负责布局（页头、滚动容器、composer、资产分栏），
 * 把 transcript 原样展开给 <Transcript>、composer 原样展开给 <Composer>。
 * 不依赖 React 的部分在 flows.ts / runEvents.ts / model.ts，有单测；这里只做接线。
 */
import type { EditorContext } from "../../../shared/editor-context.ts";
import { downloadFileAsset } from "../assets/FileAssetPreview";
import { onConversationReload } from "./inlineIntegration";
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CardDetails } from "../../../shared/cards/types";
import { toast } from "sonner";
import { api, apiFetch, del, patch, post, workspaceId } from "@/api";
import { learnPrefix } from "@/features/learn/model";
import { buildChip, buildIntentHint, buildOptionsFor } from "@/features/home/kumiBuild";
import { enabledModuleIds } from "@/features/modules/entries";
import { useModules } from "@/features/modules/useModules";
import { useBuildGate } from "@/features/home/useBuildGate";
import { freshBuild, staleBuild } from "./buildBadge";
import type { AttachmentRef } from "../../../shared/attachments";
import { onAppEvent } from "@/lib/appEvents";
import type { AgentConfig, Bootstrap, Resource, Session, SessionBuild, SessionBuildKind } from "../../../shared/types";
import { canEdit as canConfigureRole, canRun, isOwner } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { detectArtifact, type DetectedArtifact } from "@/lib/artifact";
import { approvalOrigin } from "./ApprovalCard";
import { localApprovalLabel } from "./labels";
import { composerMode } from "./composerMode";
import { decideApproval, needsTitleRefresh, openConversation, retryInputFor, retryReferencesFor, sendWithResync, type ApprovalDecision } from "./flows";
import { INTERRUPTED_TEXT, approvalTimeoutOf, buildTurns, lastSettledRun, stabilizeTurns, stepArtifactIds } from "./model";
import { takeOutbox, takeOutboxExtras, takeOutboxReferences, type OutboxExtras } from "./outbox";
import { addReference, rememberRefs, visibleRefsPath, type ReferenceRef } from "./references";
import type { ScopeItem } from "./ReferenceScope";
import { assetRoute } from "@/app/assetRoute";
import { readStorage, writeStorage } from "@/lib/storage";
import { sessionTitle } from "./stats";
import { commandRequest, commandsFor, kumiView, lockedCommandOf, looksLikeCommand, usableCommands, type SlashCommand } from "./slash";
import { enableRouteFor } from "./enableBuiltin";
import { builtinEnvOf } from "../../../shared/builtin-skills.ts";
import { attachmentsBlocker, type ComposerAttachment } from "./Composer";
import { useComposerAttachments } from "./useComposerAttachments";
import { draftKey, saveDraft, usePersistentDraft } from "./drafts";
import { useEntryImages, useUploadPreviews } from "./useEntryImages";
import type { ApprovalView, ConversationArtifacts, TranscriptData, TurnRunInfo } from "./Transcript";
import { limitedSummary } from "../../../shared/run-guard";
import { formatElapsed, runActivity, workingMs } from "./runActivity";
import { lastTurnSteps, usePhaseStart } from "./RunStatus";
import type { PendingApproval, PendingQuestion, Turn } from "./types";
import { useRunStream, type SessionDetail } from "./useRunStream";
import { useToolLabeler } from "./useToolLabeler";
import { forgetFolder, lastFolder } from "@/features/assets/library";
import { summarizeApproval } from "./approvalSummary";
import { t } from "@/lib/i18n";
import { capApprovalMode, effectiveApprovalMode, type ApprovalMode } from "../../../shared/approval-mode";
import { COMPOSER_PLACEHOLDER } from "./composerMode";
import { APPROVAL_MODE_LABEL } from "./Composer";
import type { SessionReview } from "../reviews/types";
import { agentGroup, mentionableAgents, readRecentMentions, recallLast, rememberMention, responderOf } from "./mentionAgents";
import { hiddenAgentIds } from "@/app/hiddenAgents";
import { isKumiConfig } from "../../../shared/assistant.ts";
import { isBillingErrorCode } from "../../../shared/billing/errors.ts";
import { locale } from "@/lib/i18n";
import type { MentionRef } from "../../../shared/mention";
import type { Turn as TurnT } from "./types";
import type { SourceRef } from "../../../shared/sources";
import { withSubagentUsage } from "../../../shared/run-usage.ts";
import { parseAutoTaskTitle } from "../../../shared/auto-task-title";
import type { FastAnswerInfo } from "../../../shared/fast-answer";
import type { ConnectOfferInfo } from "../../../shared/connect-first";
import type { SuggestionLineView } from "../../../shared/suggestions";
import type { TaskTitle } from "../../../shared/final-answer";
import { autoTaskText } from "./autoTask";
import { adoptUploadPrefill } from "../../../shared/onboarding";

const contentOf = (r: Resource) => (r.data as { content: string }).content;

/** M2：自动命名与第一次运行并行，运行先结束时隔几秒再刷新一次 bootstrap 拿新标题 */
const TITLE_REFRESH_DELAY_MS = 4000;

/** loading 骨架屏 · ready 已加载 · notFound 会话不存在（404）· forbidden 没有权限看（403，走查 K-27）· error 其他加载错误（原地报错 + 重试，spec §14.2） */
export type ConversationStatus = "loading" | "ready" | "notFound" | "forbidden" | "error";

/**
 * editorContext：宿主声明的编辑器上下文（落地页编辑器的 AI 面板：人在看原版还是 A/B 测试的版本 B；shared/editor-context.ts），
 * 结构化地随每条消息带上（普通、斜杠命令、编辑重发），正文不加字；服务端拼成只给模型看的块，会话里按它在消息上显示「在版本 B 里」。
 */
export function useConversation({ sessionId, data, refresh, editorContext }: { sessionId: string; data: Bootstrap; refresh: () => Promise<void>; editorContext?: EditorContext | null }) {
  // 能在会话里发消息、处理确认、存产出：成员以上（K-23）；「以后自动允许」改的是 Agent 配置，要编辑者以上
  const canEdit = canRun(data.workspace.role);
  const canConfigure = canConfigureRole(data.workspace.role);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [forbidden, setForbidden] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // F5：草稿按工作空间 + 会话持久化，刷新、重新登录后还在
  const [draft, setDraft] = usePersistentDraft(draftKey(data.workspace.id, sessionId));
  const [sending, setSending] = useState(false);
  /** 正在编辑重发的历史用户消息（spec Phase 5）：发送时走 resend，而不是普通 send */
  const [editing, setEditing] = useState<{ entryId: string; text: string } | null>(null);
  /** 输入框里的附件：选好就开始上传（显示进度），全部传好才能发送，随下一条消息发出 */
  const {
    attachments,
    attach,
    remove: removeAttachment,
    retry: retryAttachment,
    seed: seedAttachments,
    handOff: handOffAttachments,
  } = useComposerAttachments(`/sessions/${encodeURIComponent(sessionId)}/uploads`, (prefill) => setDraft((d) => adoptUploadPrefill(d, prefill)));
  /** 输入框里引用的资产（@）：随下一条消息发出；unavailableRefs 是发送失败后查到已经看不到的 */
  const [references, setReferences] = useState<ReferenceRef[]>([]);
  const [unavailableRefs, setUnavailableRefs] = useState<ReadonlySet<string>>(new Set());
  /** 首页带过来的引用、命令与推理深度（outbox）：随第一条输入一起发 */
  const outboxRefs = useRef<ReferenceRef[] | null>(null);
  const outboxExtras = useRef<OutboxExtras | null>(null);
  /** 这一条消息的推理深度（null = 跟随 Agent）；发出去后恢复 */
  const [reasoning, setReasoning] = useState<AgentConfig["reasoningLevel"] | null>(null);
  /**
   * 谁来回答（会话里 @ 点名 Agent，docs/superpowers/specs/2026-10-08-at-agent-design.md §2.2）：null = 会话的主 Agent。
   * 发送后保持选中（连续追问不用再 @）；离开会话或刷新后回到主 Agent——服务端不记，每条消息自己带。
   */
  const [responderId, setResponderId] = useState<string | null>(null);
  /** 页头「本会话引用」 */
  const [scope, setScope] = useState<ScopeItem[]>([]);
  const loadScope = useCallback(() => {
    api<ScopeItem[]>(`/sessions/${encodeURIComponent(sessionId)}/references`).then(setScope, () => {});
  }, [sessionId]);
  useEffect(() => {
    setScope([]);
    loadScope();
  }, [loadScope]);
  /** 已发出的附件：upload id → 本地预览地址。气泡里先用它显示，不等服务端取回 */
  const [localPreviews, setLocalPreviews] = useState<ReadonlyMap<string, string>>(new Map());
  /** M4：页头就地改名成功那一刻 bootstrap 里的旧名；bootstrap 刷新回来（名字变了）后清掉 */
  const [staleBootName, setStaleBootName] = useState<string | null>(null);
  const label = useToolLabeler(data.resources);
  /**
   * 这个会话里已经存进资产库的消息：entryId → assetId（日文评审 #13）。打开会话时取一次（GET /assets/messages），
   * 存成功后加进来；存过的按钮变成「已保存」，点了打开那份资产，不会再生成一份重复的。
   */
  const [savedMessages, setSavedMessages] = useState<ReadonlyMap<string, string>>(new Map());
  const savingMessages = useRef(new Set<string>());
  useEffect(() => {
    setSavedMessages(new Map());
    let alive = true;
    api<{ entryId: string; assetId: string }[]>(`/assets/messages?sessionId=${encodeURIComponent(sessionId)}`).then(
      (list) => alive && setSavedMessages(new Map(list.map((x) => [x.entryId, x.assetId]))),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [sessionId]);
  const saveMessage = useCallback(
    (entryId: string, name?: string) => {
      const existing = savedMessages.get(entryId);
      if (existing) return go({ name: "asset", assetId: existing });
      if (savingMessages.current.has(entryId)) return;
      savingMessages.current.add(entryId);
      // K-33：默认存进上次移入的目录（目录没了 / 没有权限时退回根目录，并忘掉它）
      const folder = lastFolder(workspaceId);
      const save = (parentId: string | null) => post<{ id: string; name: string }>("/assets/messages", { sessionId, entryId, ...(name ? { name } : {}), ...(parentId ? { parentId } : {}) });
      void save(folder?.id ?? null)
        .catch((e) => {
          if (!folder) throw e;
          forgetFolder(workspaceId);
          return save(null).then((a) => ({ ...a, fallback: true }));
        })
        .then((a: { id: string; name: string; fallback?: boolean }) => {
          setSavedMessages((m) => new Map(m).set(entryId, a.id));
          const where = folder && !a.fallback ? folder.name : "";
          // 标题固定、名字放第二行（一行截断）：长名字不把提示撑高（日文评审 #12）
          toast.success(where ? t("已存到资产库的「{folder}」", { folder: where }) : t("已存到资产库"), {
            description: createElement("span", { className: "line-clamp-1 break-all" }, a.name),
            action: { label: t("查看"), onClick: () => go({ name: "asset", assetId: a.id }) },
          });
        })
        .catch((e) => toast.error(t("保存失败：{message}", { message: (e as Error).message })))
        .finally(() => savingMessages.current.delete(entryId));
    },
    [savedMessages, sessionId],
  );
  const quietRefresh = useCallback(() => void refresh().catch(() => {}), [refresh]);

  const titleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleScheduled = useRef(false);
  useEffect(
    () => () => {
      if (titleTimer.current) clearTimeout(titleTimer.current);
    },
    [],
  );

  // 评审单（交互卡片 §6）：卡片下方的状态条。来自会话详情；有运行时随 review_updated 重拉，有进行中的评审时每 30 秒重拉一次；
  // 评审结束、结论写回会话后重新拉取会话
  const [reviewList, setReviewList] = useState<SessionReview[] | null>(null);
  const [reviewing, setReviewing] = useState<{ stepId: string; title: string } | null>(null);
  const reloadReviews = useCallback(() => {
    void api<{ reviews: SessionReview[] }>(`/sessions/${encodeURIComponent(sessionId)}/reviews`).then(
      (r) => setReviewList((prev) => {
        // 有评审刚结束：结论已经写回会话，重新拉取消息
        if (prev?.some((p) => p.status === "open" && r.reviews.some((x) => x.id === p.id && x.status !== "open"))) void stream.reload().then(setDetail).catch(() => {});
        return r.reviews;
      }),
      () => {},
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stream 在下面才定义，调用时总是最新的
  }, [sessionId]);
  const stream = useRunStream({
    sessionId,
    editorContext,
    onReviewUpdated: () => reloadReviews(),
    // 搭建模式变了（start_build / end_build / 步数 / 发布收尾，build_mode 事件）：就地更新页头
    // 会话名跟着搭建对象的名字走（服务端 build-modes nameBuildSession 同一条规则：用户自己改过名就不动）
    onBuild: (build) => setDetail((d) => (d ? { ...d, session: { ...d.session, build, ...(build?.target?.name && !build.keepName ? { name: build.target.name } : {}) } } : d)),
    onFinished: () => {
      loadScope();
      void stream
        .reload()
        .then((d) => {
          setDetail(d);
          // M2：只补一次（重新连接会再回放一次 run_finished）
          if (!titleScheduled.current && needsTitleRefresh(d)) {
            titleScheduled.current = true;
            titleTimer.current = setTimeout(quietRefresh, TITLE_REFRESH_DELAY_MS);
          }
        })
        .catch(() => {});
      quietRefresh();
    },
    onArtifactCreated: quietRefresh,
  });
  const { live, send, sendCommand, sendCardAction, sendAppMessage, resend, navigate, setLabel, load, steer, cancelQueued, stop, dismissApproval, dismissQuestion } = stream;

  /** 点名的 Agent 不能用了（删除、取消分享、改回草稿）：底栏回到主 Agent，按名字说明原因 */
  const mentionFailed = useCallback((r: { code?: string }, m: MentionRef) => {
    if (r.code === "agent_unavailable") toast.error(t("你没有使用「{name}」的权限，或它已被删除", { name: m.name }));
    else if (r.code === "agent_draft") toast.error(t("「{name}」还是草稿，发布后才能请它回答", { name: m.name }));
    else return;
    setResponderId(null);
  }, []);
  /** 「+ → 让 Kumi 搭」选中的搭建（发送时先进入它；发出去就清掉） */
  const [buildChoice, setBuildChoice] = useState<SessionBuildKind | null>(null);
  const [learnOn, setLearnOn] = useState(false);
  /** 选「做应用」先查前置条件（与应用页「新建应用」同一个说明对话框） */
  const buildGate = useBuildGate(buildOptionsFor(data.workspace.role).some((o) => o.id === "app"));
  /** 开着的 Kumi 自带模块：「+ → 创建」里的落地页 / 表单 */
  const modulesOn = enabledModuleIds(useModules(data.workspace.id));
  /** 刚才的发送被 402 credits_exhausted 拒绝（CreditsBar） */
  const [creditsRejected, setCreditsRejected] = useState(false);
  /** 发一条输入：opts.command 是解析好的 / 技能或模板（与引用、附件可以同用），reasoningLevel 是这一条的推理深度 */
  const doSend = useCallback(
    (input: string, sent?: ComposerAttachment[], sentRefs?: ReferenceRef[], opts: OutboxExtras = {}) =>
      sendWithResync(
        {
          send: async (text) => {
            const refs: AttachmentRef[] | undefined = sent?.length
              ? sent.map((a) => ({ id: a.uploadId!, name: a.name, mimeType: a.mimeType, size: a.size }))
              : undefined;
            const r = opts.command
              ? await sendCommand(opts.command, text, { attachments: refs, references: sentRefs, reasoningLevel: opts.reasoningLevel, mention: opts.mention })
              : await send(text, refs, sentRefs, opts.reasoningLevel, opts.mention);
            // 积分用完（计费 B3）：输入框上方显示提示条；发出去了就收起
            setCreditsRejected(!r.ok && r.code === "credits_exhausted");
            if (r.ok && opts.reasoningLevel !== undefined) setReasoning(null);
            if (r.ok && opts.mention) {
              rememberMention(workspaceId, opts.mention.id, { read: readStorage, write: writeStorage });
              // 发送后改回主 Agent（2026-10-09 方案 A 的决定 1）：点名只管这一条；要接着问它，按 ↑ 取回或再 @
              const id = opts.mention.id;
              setResponderId((cur) => (cur === id ? null : cur));
            }
            if (!r.ok && opts.mention) mentionFailed(r, opts.mention);
            if (sentRefs?.length) {
              if (r.ok) {
                // 发出去了：引用进了会话的引用范围，输入框里的标签清掉，记进「最近使用」
                rememberRefs(workspaceId, sentRefs, { read: readStorage, write: writeStorage });
                const ids = new Set(sentRefs.map((x) => x.id));
                setReferences((cur) => cur.filter((x) => !ids.has(x.id)));
                setUnavailableRefs(new Set());
                loadScope();
              } else {
                // 发送被拒绝：查一下哪些引用已经看不到了（删除 / 取消分享），标红
                void api<{ items: { id: string }[] }>(visibleRefsPath(sentRefs.map((x) => x.id)))
                  .then((v) => {
                    const ok = new Set(v.items.map((i) => i.id));
                    setUnavailableRefs(new Set(sentRefs.filter((x) => !ok.has(x.id)).map((x) => x.id)));
                  })
                  .catch(() => {});
              }
            }
            if (r.ok && sent?.length) {
              // 发出去了：本地预览交给气泡继续用，输入框清空
              setLocalPreviews((m) => {
                const next = new Map(m);
                for (const a of sent) if (a.previewUrl && a.uploadId) next.set(a.uploadId, a.previewUrl);
                return next;
              });
              handOffAttachments(new Set(sent.map((a) => a.id)));
            }
            return r;
          },
          load,
          setSending,
          setDraft,
          onResynced: setDetail,
          refreshQuietly: quietRefresh,
          toastError: (m) => toast.error(m),
        },
        input,
      ),
    [send, sendCommand, load, quietRefresh, loadScope, mentionFailed],
  );
  const addRef = useCallback((r: ReferenceRef) => {
    setReferences((cur) => {
      const out = addReference(cur, r);
      if (out.error) toast.error(out.error);
      return out.list;
    });
  }, []);
  const removeRef = useCallback((id: string) => {
    setReferences((cur) => cur.filter((x) => x.id !== id));
    setUnavailableRefs((cur) => {
      if (!cur.has(id)) return cur;
      const next = new Set(cur);
      next.delete(id);
      return next;
    });
  }, []);
  /** 从本会话的引用范围里移除一项：之后的轮次不再能读 */
  const removeFromScope = useCallback(
    (assetId: string) => {
      void del(`/sessions/${encodeURIComponent(sessionId)}/references/${encodeURIComponent(assetId)}`)
        .then(() => {
          setScope((cur) => cur.filter((x) => x.id !== assetId));
          toast.success(t("已从本会话的引用范围移除"));
        })
        .catch((e) => toast.error((e as Error).message));
    },
    [sessionId],
  );
  const openReference = useCallback((r: ReferenceRef) => go(assetRoute(r.kind, r.id)), []);
  // 离开会话：释放已发出附件的本地预览（输入框里的由 useComposerAttachments 释放）
  const localPreviewsRef = useRef(localPreviews);
  localPreviewsRef.current = localPreviews;
  useEffect(
    () => () => {
      for (const u of localPreviewsRef.current.values()) URL.revokeObjectURL(u);
    },
    [],
  );
  /** 下载用户消息里的附件：要带工作空间头，<a href> 带不了，fetch 成 blob 再触发下载 */
  const downloadFile = useCallback(
    (uploadId: string, name: string) => {
      void apiFetch(`/sessions/${sessionId}/uploads/${encodeURIComponent(uploadId)}`)
        .then(async (r) => {
          if (!r.ok) throw new Error(r.status === 404 ? t("附件不存在或已被删除") : t("下载失败（HTTP {status}）", { status: r.status }));
          const url = URL.createObjectURL(await r.blob());
          const a = document.createElement("a");
          a.href = url;
          a.download = name;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
        })
        .catch((e) => toast.error((e as Error).message));
    },
    [sessionId],
  );

  /** 打开会话（首次加载，或加载失败后点「重试」）；openGen 让过期的那次（切走、StrictMode 的第一次 effect）什么都不做 */
  const openGen = useRef(0);
  const openSession = useCallback(() => {
    const gen = ++openGen.current;
    setLoadError(null);
    void openConversation({
      load,
      takeOutbox: () => {
        outboxRefs.current = takeOutboxReferences(sessionId);
        outboxExtras.current = takeOutboxExtras(sessionId);
        return takeOutbox(sessionId);
      },
      send: (input) => {
        // 首页带过来的附件（已认领进这个会话）：先放进输入框——发送失败时留在那里，可以直接重发或移除
        const sentAttachments = outboxExtras.current?.attachments;
        if (sentAttachments?.length) seedAttachments(sentAttachments);
        return doSend(input, sentAttachments?.length ? sentAttachments : undefined, outboxRefs.current ?? undefined, outboxExtras.current ?? {});
      },
      // 首页发来的第一条被排队已满拒绝：这个会话是为它新建的、还是空的——彻底删掉（不进回收站），输入还回首页输入框；
      // 带了附件时附件已经认领进这个会话，不删，留在这里（输入框里文字和附件都在）
      discardEmpty: async (input) => {
        if (outboxExtras.current?.attachments?.length) return;
        try {
          await del(`/sessions/${sessionId}?purge=1`);
        } catch {
          return;
        }
        saveDraft(draftKey(data.workspace.id, "home"), input);
        go({ name: "home" });
        quietRefresh();
      },
      onLoaded: setDetail,
      onNotFound: () => setNotFound(true),
      onForbidden: setForbidden,
      onError: setLoadError,
      isStale: () => openGen.current !== gen,
    });
  }, [load, sessionId, doSend, seedAttachments, data.workspace.id, quietRefresh]);
  useEffect(() => {
    openSession();
    return () => void openGen.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每个会话只打开一次（RouteView 以 sessionId 为 key）
  }, [sessionId]);

  const lastRun = useMemo(() => lastSettledRun(detail?.runs ?? [], live.runId), [detail, live.runId]);
  // 自动规则准备好、等你确认的动作（本体 P1 N6）：没有运行在等，和运行里的确认卡排在一起
  const approvals = useMemo(() => {
    const prepared = (detail?.prepared ?? []).filter((p) => !live.approvals.some((x) => x.actionId === p.actionId));
    return prepared.length ? [...live.approvals, ...prepared] : live.approvals;
  }, [detail?.prepared, live.approvals]);
  // 任务标题的兜底（模型没调 set_task_title 时服务端按用户请求给的）：跑完的从会话详情 runs[].autoTask，正在跑的从 task_title 事件
  const autoTasks = useMemo(() => {
    const m = new Map<string, TaskTitle>();
    for (const r of detail?.runs ?? []) {
      const a = parseAutoTaskTitle((r as { autoTask?: unknown }).autoTask);
      if (a) m.set(r.id, autoTaskText(a));
    }
    for (const [runId, a] of Object.entries(live.liveTasks)) m.set(runId, autoTaskText(a));
    return m;
  }, [detail?.runs, live.liveTasks]);
  // F6：内容没变的轮次 / 条目沿用上一次的对象（stabilizeTurns），流式输出时只有最后一轮重新渲染
  const prevTurns = useRef<Turn[] | undefined>(undefined);
  const turns = useMemo(
    () =>
      (prevTurns.current = stabilizeTurns(prevTurns.current, buildTurns({
        messages: live.messages,
        running: live.running,
        partial: live.partial,
        tools: live.tools,
        approvals,
        questions: live.questions,
        notices: live.notices,
        error: live.error,
        errorKind: live.errorKind,
        pendingUser: live.pendingUser,
        pendingAttachments: live.pendingAttachments,
        pendingReferences: live.pendingReferences,
        pendingMention: live.pendingMention,
        pendingEditorB: live.pendingEditorB,
        interrupted: live.interrupted,
        lastRun,
        label,
        subRuns: detail?.subRuns,
        subtasks: live.subtasks,
        cardDrafts: live.cardDrafts,
        autoTasks,
      }))),
    [live, label, lastRun, detail?.subRuns, approvals, autoTasks],
  );
  // 资产卡片的位置（spec §7.5）：create_artifact 产出的挂在步骤下，消息里识别出的挂在消息下，其余（旧数据）放在末尾。
  // 已落库的文本项和步骤里的 artifactId 都只由 messages 决定（流式 partial 不参与检测），所以只在消息或资源变化时
  // 重算，不随每个流式 token 重跑 detectArtifact。
  // 这个会话产出的资产按会话读（不再随 bootstrap 全量下发）：消息里出现新的产出、或全局刷新后重读
  const { list: ownArtifacts, loaded: artifactsLoaded } = useSessionArtifacts(sessionId, live.messages, data.resources);
  const { list: sessionArtifacts, pending: pendingPages } = useFullPages(ownArtifacts);
  const artifacts = useMemo<ConversationArtifacts>(() => {
    const inText = new Map<string, DetectedArtifact>();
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
      // 正文还没取回的页面先不算孤儿（否则空正文对不上消息里的页面，会在末尾多出一张卡片）
      orphans: sessionArtifacts.filter((r) => !referenced.has(r.id) && !(r.assetKind === "page" && pendingPages.has(r.id)) && !inMessages.has(contentOf(r))),
      // 第一次还没读回来：引用到的资产先显示「正在载入」，不显示「已删除」
      loading: pendingPages.size > 0 || !artifactsLoaded,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- turns 里参与计算的部分只由 live.messages 决定
  }, [live.messages, sessionArtifacts, pendingPages, artifactsLoaded]);
  const liveStepIds = useMemo(() => new Set(Object.keys(live.tools)), [live.tools]);
  const imageSrc = useEntryImages(sessionId, turns);
  // 消息里引用的资产与本会话引用：哪些当前用户还看得到（看不到的显示成灰色、不可打开）
  const referenceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of turns) for (const r of t.user?.references ?? []) ids.add(r.id);
    return [...ids].sort().join(",");
  }, [turns]);
  const visibleRefs = useVisibleRefs(referenceIds, scope);
  const referenceAvailable = useCallback((id: string) => (visibleRefs ? visibleRefs.has(id) : undefined), [visibleRefs]);
  const fileSrc = useUploadPreviews(sessionId, turns, localPreviews);

  // bootstrap 只带「最近」与运行中的会话：不在里面的（更早的、调试会话）以本页加载的那份为准，改名 / 归档经 patchSession 就地更新
  const bootSession = data.activeSessions.find((s) => s.id === sessionId) ?? data.recentSessions.find((s) => s.id === sessionId);
  const bootName = bootSession?.name;
  useEffect(() => {
    if (staleBootName !== null && bootName !== staleBootName) setStaleBootName(null);
  }, [bootName, staleBootName]);
  const title = sessionTitle(bootSession, detail?.session, staleBootName);
  // 搭建标记取会话页与侧栏里较新的一份（演示走查：别处退出了搭建，侧栏已是「搭建」、页头还停在「第 3/5 步」）
  const build = freshBuild(detail?.session.build, bootSession?.build);
  const buildStale = !!detail && !live.running && staleBuild(detail.session.build, bootSession?.build);
  const staleKey = buildStale ? JSON.stringify(bootSession?.build ?? null) : "";
  useEffect(() => {
    // 会话页这份过期了：重新拉一次会话，接上在别处写进来的内容（从本体页发布时的「已发布，现在就可以问」卡）
    if (!staleKey) return;
    void stream.reload().then(setDetail).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在侧栏那份变新时拉一次
  }, [staleKey]);
  // 名字与归档状态以 bootstrap 为准（侧栏改名、归档后会话页跟着变）
  const session: Session | null = detail ? { ...detail.session, ...(bootSession ? { archived: bootSession.archived } : {}), ...(build !== undefined ? { build } : {}), name: title } : null;
  const agentOf = (id: string) => data.resources.find((r) => r.id === id) as Resource<AgentConfig> | undefined;
  const rawAgent = detail ? agentOf(detail.session.agentId) : undefined;
  // Kumi 会话：技能与模型按运行时同一规则补上（kumiView），/ 选择与推理深度才和实际运行一致
  const agent = useMemo(() => kumiView(rawAgent, data.resources, data.settings), [rawAgent, data.resources, data.settings]);
  // 能点名的 Agent：普通会话、能发消息的人；规则与服务端一致（server/engine/mention.ts）
  const builders = useMemo(() => hiddenAgentIds(data.settings ?? {}), [data.settings]);
  const mentionable = useMemo(
    () => (detail && canEdit && (detail.session.kind ?? "conversation") === "conversation" ? mentionableAgents(data.resources, { mainAgentId: detail.session.agentId, builderIds: builders }) : []),
    [detail?.session.agentId, detail?.session.kind, canEdit, data.resources, builders],
  );
  const responderAgent = responderId ? (mentionable.find((a) => a.id === responderId) ?? null) : null;
  /** 这条消息由谁回答：点名的 Agent，或会话的主 Agent */
  const answering = responderAgent ?? agent;
  const recentMentions = useMemo(() => readRecentMentions(workspaceId, { read: readStorage, write: writeStorage }), [responderId]);
  const mentionOf = (a: Resource<AgentConfig> | null | undefined): MentionRef | null => (a ? { id: a.id, name: a.name } : null);

  // 运行刚结束时读屏播的一句（RunAnnouncer）：回答完成 · 没能完成 · 已停止
  const [finishedAnnouncement, setFinishedAnnouncement] = useState<string | null>(null);
  const wasRunning = useRef(live.running);
  useEffect(() => {
    if (wasRunning.current && !live.running) {
      const ms = live.runStartedAt ? workingMs({ startedAt: live.runStartedAt, now: Date.now(), waitedMs: live.waitedMs, waitingSince: live.waitingSince }) : null;
      const time = ms !== null ? formatElapsed(ms) : "";
      setFinishedAnnouncement(
        live.finishedStatus === "failed"
          ? t("没能完成：{error}", { error: live.error ?? "" })
          : live.finishedStatus === "cancelled" || live.finishedStatus === "interrupted"
            ? t("已停止")
            : limitedSummary(live.finishedGuard)
              ? t("已达到上限，已给出总结")
              : time
              ? t("回答完成，用时 {time}", { time })
              : t("回答完成"),
      );
    }
    if (live.running) setFinishedAnnouncement(null);
    wasRunning.current = live.running;
  }, [live.running]);
  // 等确认的写操作只有运行发起人能处理（服务端 decideApproval，安全复审 K）：「等你处理」只数我的；别人的写成「等待 <名字> 确认」
  const mineApproval = (a: PendingApproval) => !a.requestedBy || a.requestedBy.id === data.user.id;
  // 已过期的确认卡（留着一行说明）不算在等确认
  const waitingApprovals = live.approvals.filter((a) => !a.expired);
  const myApprovals = waitingApprovals.filter(mineApproval).length;
  const approvalWaitingFor = myApprovals === 0 ? (waitingApprovals.find((a) => !mineApproval(a))?.requestedBy?.name || (waitingApprovals.length ? t("发起人") : null)) : null;
  // 提问同样只有运行发起人能回答：「等你回答」只数我的；别人的写成「等待 <名字> 回答」
  const mineQuestion = (q: PendingQuestion) => !q.requestedBy || q.requestedBy.id === data.user.id;
  const myQuestions = live.questions.filter(mineQuestion).length;
  const questionWaitingFor = myQuestions === 0 ? (live.questions.find((q) => !mineQuestion(q))?.requestedBy?.name || (live.questions.length ? t("发起人") : null)) : null;
  /** 这张提问卡在等别人回答：他的名字（我自己的为 null） */
  const questionWaitingForOf = (q: { requestedBy?: { id: string; name: string } }): string | null => (q.requestedBy && q.requestedBy.id !== data.user.id ? q.requestedBy.name || t("发起人") : null);
  // 当前在做什么（署名后面的状态行）：发送的瞬间就是「正在思考…」，运行结束后为 null（docs/ui-patterns.md「运行中与等待」）
  const rawActivity = runActivity({
    running: live.running,
    sending: !!live.pendingUser,
    approvals: myApprovals,
    waitingFor: approvalWaitingFor,
    questions: myQuestions,
    questionWaitingFor,
    phase: live.phase,
    reasoning: live.reasoning,
    steps: lastTurnSteps(turns),
    streaming: !!live.partial,
    thinkSince: live.running
      ? Math.max(
          live.runStartedAt ?? 0,
          ...Object.values(live.tools).map((x) => x.finishedAt ?? 0),
          ...live.messages.filter((m) => m.runId && m.runId === live.runId).map((m) => m.createdAt),
        ) || null
      : null,
    toolStartedAt: (id) => live.tools[id]?.startedAt,
    queued: live.queued,
  });
  // 阶段开始时刻只在这里定一次：署名计时与输入框上方的 15 / 60 秒说明读同一个 since（RunStatus.usePhaseStart）
  const phaseStart = usePhaseStart(rawActivity);
  const activity = rawActivity && { ...rawActivity, since: phaseStart };
  const retryInput = retryInputFor(live.lastInput, lastRun, live.messages);
  // 重试时带上原来的引用（不只发文字）
  const retryRefs = retryReferencesFor(live.lastInput, live.lastReferences, lastRun, live.messages);
  // 重试由原来点名的 Agent 回答（重试的是同一条消息）
  const retry = canEdit && retryInput && !live.running && !sending ? () => void doSend(retryInput, undefined, retryRefs, live.lastMention ? { mention: live.lastMention } : {}) : undefined;
  // F8：被服务升级中断的运行，「继续」= 发一句固定的话，走普通发送
  const continueRun = canEdit && !live.running && !sending && !session?.archived ? () => void doSend(INTERRUPTED_TEXT.prompt) : undefined;
  // K-13：连上之后「重试这一步」= 告诉 Agent 已经连接、请重新执行刚才失败的那一步（走普通发送，会话里看得到这句话）
  const retryConnected =
    canEdit && !live.running && !sending && !session?.archived
      ? (name: string) => void doSend(t("我已经连接「{name}」，请重新执行刚才没能完成的那一步。", { name }))
      : undefined;

  // 挂起的确认（自动规则准备好的动作）处理完重新读会话：结果是写回会话的一条说明
  const reloadDetail = () => void stream.reload().then(setDetail).catch(() => {});
  // 「连接 X」之后（抽屉就地打开、不离开会话）：重读一次，那一轮下面换成集成卡片
  useEffect(() => onConversationReload(reloadDetail), [sessionId]);
  const decide = (a: PendingApproval, d: ApprovalDecision) =>
    decideApproval(
      // 挂起的确认点了「不，改成…」：处理完替用户说一句，Kumi 新开一轮重新准备（T 可信与可控）
      { post, dismiss: a.expiresAt ? reloadDetail : dismissApproval, refreshQuietly: quietRefresh, toastError: (m) => toast.error(m), ...(canEdit && !session?.archived ? { ask: (text: string) => void doSend(text) } : {}) },
      a,
      a.expiresAt ? { ...d, alwaysAllow: false } : d,
    );
  /** 撤回一次自动执行（本体 P1 N6）：为反向动作准备一张确认卡；在这个会话就重新读，在别的会话就打开它 */
  const undoRule = async (ruleId: string, runId: string, objectId: string) => {
    try {
      const r = await post<{ sessionId: string; actionId: string }>(`/ontology/rules/${encodeURIComponent(ruleId)}/undo`, { runId, objectId });
      if (r.sessionId === sessionId) reloadDetail();
      else go({ name: "chat", sessionId: r.sessionId });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      reloadDetail();
    }
  };
  // 服务端的工具标签是运行时写的中文：认得的工具确认卡标题按界面语言用步骤名（labels.ts，N9a-2）
  const localLabel = (o: ReturnType<typeof approvalOrigin>, a: PendingApproval) => localApprovalLabel(o, a.tool, (a.args ?? {}) as Record<string, unknown>, label, a.preview);
  const approvalView = (a: PendingApproval): ApprovalView => ({
    ...localLabel(approvalOrigin(a, detail?.session.agentId ?? "", (id) => agentOf(id)?.name), a),
    timeoutSeconds: approvalTimeoutOf(a, agentOf(a.agentId)?.data),
    summary: summarizeApproval(a.tool, a.args, data.resources, a.preview),
    // 只有发起这次运行的人能确认（服务端 decideApproval 同一条）：别人看到「等待 <名字> 确认」
    waitingFor: a.requestedBy && a.requestedBy.id !== data.user.id ? a.requestedBy.name || t("发起人") : null,
  });
  // 重新连接：以接口为准重置（有在途运行就重新订阅）；侧栏的运行状态也可能过期了（例如服务端重启过），一起刷新
  const reconnect = () =>
    void load()
      .then((d) => {
        setDetail(d);
        quietRefresh();
      })
      .catch(() => toast.error(t("重新连接失败，请稍后重试")));
  // 重新登录成功（F2）：事件连接因为 401 停了的话，自动重新连接
  const reconnectRef = useRef(reconnect);
  reconnectRef.current = reconnect;
  const streamLost = live.errorKind === "stream";
  useEffect(() => {
    if (!streamLost) return;
    return onAppEvent("reauthenticated", () => reconnectRef.current());
  }, [streamLost]);
  /** 页头就地改名：成功后立即更新本地的会话名（M4），不等 bootstrap 刷新回来 */
  const rename = async (name: string) => {
    try {
      await patch(`/sessions/${sessionId}`, { name });
      setStaleBootName(bootName ?? null);
      setDetail((d) => (d ? { ...d, session: { ...d.session, name } } : d));
      quietRefresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const reviewSource = reviewList ?? detail?.reviews;
  const reviewMap = useMemo(() => new Map((reviewSource ?? []).map((r) => [r.stepId, r] as const)), [reviewSource]);
  // 有进行中的评审时每 30 秒重拉一次（会话空闲时没有事件流）
  const hasOpenReview = (reviewSource ?? []).some((r) => r.status === "open");
  useEffect(() => {
    if (!hasOpenReview) return;
    const id = setInterval(reloadReviews, 30_000);
    return () => clearInterval(id);
  }, [hasOpenReview, reloadReviews]);
  // 每一轮由谁回答（会话里 @ 点名）：运行行里的 agentId → 正在跑的这次（run_started）→ 消息里的点名块 → 主 Agent
  const runAgents = useMemo(() => new Map((detail?.runs ?? []).map((r) => [r.id, r] as const)), [detail?.runs]);
  const findAgent = useCallback((id: string) => data.resources.find((r) => r.kind === "agent" && r.id === id) as Resource<AgentConfig> | undefined, [data.resources]);
  /** 这一轮是不是事件流里正在跑（或刚跑完、详情还没刷新）的那次运行：是就返回事件里的出处 */
  const liveSourcesFor = (turn: TurnT): SourceRef[] | undefined => {
    const ls = live.liveSources;
    if (!ls?.items.length) return undefined;
    return (turn.runId ? turn.runId === ls.runId : turn === turns.at(-1)) ? ls.items : undefined;
  };
  const liveFastOf = (runId: string) => live.liveFast[runId] ?? null;
  const liveOfferOf = (runId: string) => live.liveOffers[runId] ?? null;
  const runInfo = (turn: TurnT): TurnRunInfo | undefined => {
    const r = turn.runId ? runAgents.get(turn.runId) : undefined;
    // 运行行还没回来（刚发出）：只带出处
    if (!r) {
      const sources = liveSourcesFor(turn);
      return sources ? { status: "running", durationMs: null, reasoningMs: 0, sources } : undefined;
    }
    // 用时不算等你确认 / 回答的时间（runs.waitedMs，server/engine/human-wait.ts）
    // 出处（「用到：」）：正在跑的这次用事件里的，跑完的用会话详情里的 runs[].sources
    const live = liveSourcesFor(turn);
    const sources = live ?? (r as { sources?: SourceRef[] }).sources;
    // 快速通道（shared/fast-answer.ts）：跑完的从会话详情 runs[].fast，正在跑 / 刚跑完的从 fast_answer 事件
    // （服务端已按 parseFastAnswer 整理过；原样用，同一份对象，TurnView 的 memo 不被打破）
    const fast = (r as { fast?: FastAnswerInfo }).fast ?? liveFastOf(r.id);
    // 问到没接的平台：「连接 X」「上传表格」（shared/connect-first.ts，同上：详情 runs[].connectOffer 或 connect_offer 事件）
    const connectOffer = (r as { connectOffer?: ConnectOfferInfo }).connectOffer ?? liveOfferOf(r.id);
    // 缺什么自己提（流 g）：这一轮碰到的「建议补上」的进展（只来自会话详情 runs[].suggestions）
    const suggestions = (r as { suggestions?: SuggestionLineView[] }).suggestions;
    return { ...(fast ? { fast } : {}), ...(connectOffer ? { connectOffer } : {}), ...(suggestions?.length ? { suggestions } : {}), status: r.status, durationMs: r.finishedAt ? Math.max(0, r.finishedAt - r.createdAt - (r.waitedMs ?? 0)) : null, reasoningMs: r.reasoningMs ?? 0, waitedMs: r.waitedMs ?? 0, ...(r.guard ? { guard: r.guard } : {}), ...((c) => (c > 0 ? { credits: c } : {}))(withSubagentUsage(r).credits), ...(sources?.length ? { sources } : {}) };
  };
  const bylineOf = (turn: TurnT) => {
    const run = turn.runId ? runAgents.get(turn.runId) : undefined;
    const liveRun = live.runAgent && (turn.runId ? turn.runId === live.runAgent.runId : turn === turns.at(-1)) ? live.runAgent : null;
    return responderOf({ runAgent: run?.agentId ? run : liveRun, mention: turn.user?.mention, main: agent, find: findAgent });
  };
  const mentionView = (m: MentionRef) => {
    const a = findAgent(m.id);
    return a ? { name: a.name, ...(a.data?.color ? { color: a.data.color } : {}), ...(a.data?.avatar ? { avatar: a.data.avatar } : {}) } : { name: m.name, gone: true };
  };

  const transcript: TranscriptData = {
    turns,
    agent,
    bylineOf,
    mentionView,
    canEdit,
    canConfigure,
    canManageConnections: isOwner(data.workspace.role),
    // Kumi 会话的「以后自动执行」按人生效：能运行的人都能给自己勾（UX 审查 #17）；
    // 所有者关了「允许成员设置自动执行」时个人授权不生效（服务端同样不放行、不让新加），卡上不给这个勾选
    canAutoApprove: isKumiConfig(agent?.data) ? canRun(data.workspace.role) && data.assistant?.memberAutoApprove !== false : canConfigure,
    archived: !!session?.archived,
    running: live.running,
    liveRun: activity ? { activity, reasoningMs: live.reasoningMs, startedAt: live.runStartedAt, waitedMs: live.waitedMs, waitingSince: live.waitingSince } : live.reasoningMs ? { activity: null, reasoningMs: live.reasoningMs } : null,
    runInfo,
    artifacts,
    liveStepIds,
    approvalView,
    questionWaitingFor: questionWaitingForOf,
    onDecide: decide,
    onUndoRule: canEdit && !session?.archived ? undoRule : undefined,
    onRetry: retry,
    onReconnect: reconnect,
    reconnecting: live.reconnecting,
    onContinue: continueRun,
    onRetryConnected: retryConnected,
    onRetryPublish: retryConnected ? () => void doSend(t("刚才发布应用没有成功，请检查原因、修正后重新发布。")) : undefined,
    // 「已发布，现在就可以问」卡上的建议问题：点了直接作为下一条消息发出（效果图 05）；正在运行时等这一轮做完
    onAsk: retryConnected ? (text: string) => void doSend(text) : undefined,
    askBlocked: canEdit && !session?.archived && (live.running || sending) ? t("这一轮做完后就能点") : undefined,
    imageSrc,
    fileSrc,
    onDownloadFile: downloadFile,
    referenceAvailable,
    onOpenReference: openReference,
    onDownloadAsset: (assetId: string, name: string) => downloadFileAsset(assetId, name),
    onSaveMessage: canEdit ? saveMessage : undefined,
    savedMessages,
    sessionId,
    reviews: reviewMap,
    // 发起评审（卡片的 review 按钮与 ⋯ 菜单）：打开对话框，由会话页渲染
    onRequestReview: canEdit && !session?.archived ? (stepId: string, title: string) => setReviewing({ stepId, title }) : undefined,
    // 回答 Agent 的提问（ask_user）：400 带逐字段错误交回提问卡；409（已回答 / 已过期）收起它
    onAnswer: canEdit
      ? async (actionId, body) => {
          // 用原始请求：400 的响应体里有逐字段错误（fields），要交回提问卡标在字段下面
          try {
            const r = await apiFetch(`/actions/${actionId}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), timeoutMs: 30_000 });
            const res = (await r.json().catch(() => null)) as { error?: string; fields?: Record<string, string> } | null;
            if (r.ok) {
              dismissQuestion(actionId);
              return { ok: true };
            }
            // 409：已经回答过或已过期（别人答了、超时了）——收起这张表单
            if (r.status === 409) dismissQuestion(actionId);
            if (r.status !== 400) toast.error(res?.error ?? t("提交失败，请稍后重试"));
            return { ok: false, fields: res?.fields, message: r.status === 400 ? res?.error : undefined };
          } catch (e) {
            toast.error((e as Error).message);
            return { ok: false };
          }
        }
      : undefined,
    onCardAction:
      canEdit && !session?.archived
        ? async (stepId, actionId, state) => {
            const step = turns.flatMap((x) => x.items).find((i) => i.type === "card" && i.step.id === stepId);
            const label = step?.type === "card" ? ((step.step.details as CardDetails | undefined)?.card.actions.find((a) => a.id === actionId)?.label ?? "") : "";
            const r = await sendCardAction({ stepId, actionId, state }, t("点了「{label}」", { label }));
            if (!r.ok && r.message) toast.error(r.message);
            return r.ok;
          }
        : undefined,
    // 分支操作（spec Phase 5）：重新生成 = 原文重发；编辑重发 = 把原文放进输入框、发送时走 resend；
    // 切换分支 = navigate 到兄弟信息给的目标分支后重新拉取；标签用浏览器的 prompt 收一行文本。
    // 重新生成沿用原来的回答者（点名块里的 Agent，服务端判定）；它不能用了 → 409 agent_unavailable，给「改由主 Agent 回答」
    onRegenerate: (turn) => {
      if (!turn.user || sending) return;
      const u = turn.user;
      setSending(true);
      void resend(u.id, undefined, u.text, { mention: u.mention ?? null })
        .then((r) => {
          if (r.ok) return;
          if (r.code === "agent_unavailable" && u.mention && agent) {
            const main = agent;
            toast.error(t("你没有使用「{name}」的权限，或它已被删除", { name: u.mention.name }), {
              action: {
                label: t("改由「{name}」回答", { name: main.name }),
                onClick: () => {
                  setSending(true);
                  void resend(u.id, undefined, u.text, { agentId: null })
                    .then((x) => {
                      if (!x.ok) toast.error(x.message);
                    })
                    .finally(() => setSending(false));
                },
              },
            });
          } else toast.error(r.message);
        })
        .finally(() => setSending(false));
    },
    // 编辑重发：底栏显示原来的回答者，可以换或 × 掉（发送时带 agentId，null = 主 Agent）
    onEditResend: (turn) => {
      if (!turn.user) return;
      setEditing({ entryId: turn.user.id, text: turn.user.text });
      setDraft(turn.user.text);
      setResponderId(turn.user.mention && mentionable.some((a) => a.id === turn.user!.mention!.id) ? turn.user.mention.id : null);
    },
    onSwitchBranch: (targetId) => {
      void navigate(targetId)
        .then(setDetail)
        .catch((e) => toast.error((e as Error).message));
    },
    onLabel: (turn) => {
      if (!turn.user) return;
      const next = window.prompt(t("给这条消息打个标签（留空清除）"), turn.user.label ?? "");
      if (next === null) return;
      void setLabel(turn.user.id, next.trim() || null)
        .then(setDetail)
        .catch((e) => toast.error((e as Error).message));
    },
  };
  // `/` 的列表跟着回答者走：点名后列它的模板、已绑定技能与按开关提供的内置技能（bootstrap 的 Agent 摘要只去掉了提示词，
  // 开关都在；内置技能按 shared/builtin-skills.ts 算，与首页、服务端同一份）
  const builtinEnv = useMemo(() => builtinEnvOf(data.settings), [data.settings]);
  const commands = useMemo(() => commandsFor(answering, data.resources, builtinEnv), [answering, data.resources, builtinEnv]);
  const enableCommand = (c: SlashCommand) => {
    const route = enableRouteFor(c, { agent: answering, role: data.workspace.role, env: builtinEnv });
    return route ? () => go(route) : undefined;
  };
  // 推理深度：按回答者的模型，只在支持推理时显示（演示模型、看不到的连接不显示）
  const reasoningSupported = !!answering && answering.data.providerId !== "demo" && !!(data.resources.find((r) => r.kind === "provider" && r.id === answering.data.providerId)?.data as { supportsReasoning?: boolean } | undefined)?.supportsReasoning;
  // 确认方式：作用于这个会话；能改的是对这个 Agent 有编辑权限的人（工作空间编辑者以上 + Agent 的编辑权限）。
  // 会话没设置时跟随「这次运行的 Agent」：点名了别的 Agent 就显示它的实际值，悬停说明（at-agent 设计 §3.4）
  const sessionMode = detail?.session.effectiveApprovalMode ?? effectiveApprovalMode(detail?.session.approvalMode, agent?.data ?? {});
  // Kumi 会话：确认方式不能比「Kumi 助手 → 权限与执行」里设的更宽松（被点名的 Agent 也一样，服务端 approval-mode.ts 同一条）
  const approvalCap = isKumiConfig(agent?.data) ? (data.assistant?.approval ?? "ask") : undefined;
  const responderMode = responderAgent && !detail?.session.approvalMode ? capApprovalMode(effectiveApprovalMode(null, responderAgent.data), approvalCap) : null;
  const approvalMode = responderMode ?? sessionMode;
  const approvalNote = responderAgent && responderMode && responderMode !== sessionMode ? t("这条按「{name}」的设置：{mode}", { name: responderAgent.name, mode: APPROVAL_MODE_LABEL[responderMode] }) : undefined;
  // Kumi 会话：能编辑这个会话的人就能换确认方式，最宽松到所有者在「权限与执行」里设的那一档（approvalCap）
  const kumiSession = isKumiConfig(agent?.data);
  const canChangeApproval = kumiSession || (canConfigure && !!agent && (agent.permission === undefined || agent.permission === "edit" || agent.permission === "manage"));
  const changeApproval = (mode: ApprovalMode) => {
    const prev = detail?.session;
    setDetail((d) => (d ? { ...d, session: { ...d.session, approvalMode: mode, effectiveApprovalMode: mode } } : d));
    void patch<Session>(`/sessions/${sessionId}`, { approvalMode: mode })
      .then((s) => {
        setDetail((d) => (d ? { ...d, session: { ...d.session, approvalMode: s.approvalMode, effectiveApprovalMode: s.effectiveApprovalMode } } : d));
        toast.success(t("确认方式已改为「{mode}」，下一个操作起生效", { mode: APPROVAL_MODE_LABEL[mode] }));
      })
      .catch((e) => {
        if (prev) setDetail((d) => (d ? { ...d, session: { ...d.session, approvalMode: prev.approvalMode, effectiveApprovalMode: prev.effectiveApprovalMode } } : d));
        toast.error(t("没能修改确认方式：{message}", { message: (e as Error).message }));
      });
  };
  const composer = {
    value: draft,
    onChange: setDraft,
    mode: composerMode({ draft, running: live.running, sending, archived: !!session?.archived, canEdit, attachments: attachments.length }),
    // Kumi 会话一律「问 Kumi…」，与首页同一句（一致性审查附录 A-2；运行中也一样，补充要求照常发；选了「+ → 让 Kumi 搭」时标签已经写明要搭什么）；
    // @ 了别的 Agent 时写给它
    // 有确认卡在等我：要改它走卡上的「不，改成…」（T 可信与可控），不让输入框成第四条路
    placeholder: myApprovals > 0
      ? t("要改确认卡上的内容，点卡上的「不，改成…」")
      : responderAgent && !live.running
        ? t("给 {name} 发消息", { name: responderAgent.name })
        : kumiSession
          ? t("问 Kumi…")
        : live.running ? t("运行中，可以补充要求…")
        : buildChoice
          ? buildIntentHint({ kind: buildChoice })
        : agent && mentionable.length
          ? t("给 {name} 发消息，@ 提及其他 Agent 或引用资产，/ 使用技能或模板", { name: agent.name })
          : agent
            ? t("给 {name} 发消息，@ 引用资产，/ 使用技能或模板", { name: agent.name })
            : COMPOSER_PLACEHOLDER,
    readonlyText: t("你是查看者，无法发送消息"),
    commands,
    enableCommand,
    editing: editing ? { text: editing.text, onCancel: () => { setEditing(null); setDraft(""); } } : null,
    attachments,
    onAttach: canEdit ? attach : undefined,
    onRemoveAttachment: removeAttachment,
    onRetryAttachment: retryAttachment,
    references,
    onAddReference: canEdit ? addRef : undefined,
    onRemoveReference: removeRef,
    unavailableReferences: unavailableRefs,
    // 点名（方案 A）：输入框开头的「↪ Y ×」与上方一行；底栏不显示 Agent
    mention: agent
      ? {
          main: agent,
          current: responderAgent,
          options: mentionable,
          recentIds: recentMentions,
          popularIds: data.popularAgentIds ?? [],
          onChange: (id: string | null) => setResponderId(id),
          locked: live.running ? t("当前运行结束后再请其他 Agent 回答") : null,
        }
      : undefined,
    // 「+」菜单的「让 Kumi 搭」：Kumi 自己回答的会话、能编辑的人（没权限的项不放）；@ 了别的 Agent 时不给
    // 已经在某种搭建里时不再列它（选了也不会变）；选别的就换成那种搭建
    build:
      kumiSession && !responderAgent && canEdit
        ? {
            options: buildOptionsFor(data.workspace.role, modulesOn).filter((o) => !(detail?.session.build?.active && detail.session.build.kind === o.id)),
            value: buildChoice,
            onChange: (id: string | null) => (id ? buildGate.gate(id as SessionBuildKind, () => setBuildChoice(id as SessionBuildKind)) : setBuildChoice(null)),
            ...(buildChoice ? { chip: buildChip({ kind: buildChoice }) } : {}),
          }
        : undefined,
    // 「+」菜单的「学一下」：Kumi 自己回答的会话、能发消息的人；@ 了别的 Agent 时不给
    learn: kumiSession && !responderAgent && canEdit ? { value: learnOn, onChange: setLearnOn } : undefined,
    agentGroup: mentionable.length
      ? {
          forQuery: (q: string, limit?: number) => agentGroup(mentionable, { query: q, recentIds: recentMentions, popularIds: data.popularAgentIds ?? [], locale: locale(), limit }),
          onPick: (a: Resource<AgentConfig>) => setResponderId(a.id),
          currentId: responderId,
        }
      : undefined,
    // ↑ 取回上一条（连同点名）：只在不是编辑重发、输入框为空时（Composer 判断）
    onRecall: () => {
      if (editing || live.running || sending) return false;
      const last = recallLast(turns, mentionable);
      if (!last) return false;
      setDraft(last.text);
      setResponderId(last.mentionId);
      return true;
    },
    reasoning: reasoningSupported && answering ? { value: reasoning, agentLevel: answering.data.reasoningLevel ?? "off", onChange: setReasoning } : undefined,
    approval: detail && agent ? { value: approvalMode, canChange: canChangeApproval && canEdit, onChange: changeApproval, ...(approvalCap ? { cap: approvalCap } : {}), sandbox: builtinEnv.sandbox && ((kumiSession && !responderAgent) || (answering?.data as { sandboxTools?: boolean } | undefined)?.sandboxTools === true), ...(approvalNote ? { note: approvalNote } : {}) } : undefined,
    onSend: () => {
      // 选了「+ → 学一下」：发出去的话前面带上「学一下：」（src/features/learn/model.ts learnPrefix）；编辑重发不带
      const text = learnOn && !editing ? learnPrefix(draft, t) : draft.trim();
      if (editing) {
        setSending(true);
        void resend(editing.entryId, text, text, { agentId: responderAgent?.id ?? null, mention: mentionOf(responderAgent) })
          .then((r) => {
            if (r.ok) {
              setDraft("");
              setEditing(null);
              setResponderId(null);
            } else toast.error(r.message);
          })
          .finally(() => setSending(false));
        return;
      }
      // 没开启的内置技能：输入框里已经写明原因、发送键不可用；键盘等路径再兜一次，不当普通消息发出去
      if (lockedCommandOf(text, commands)) return;
      const cmd = commandRequest(text, commands);
      // 以 / 开头却不是任何命令：按普通消息发出去会让模型看到一串莫名其妙的斜杠文本，先提醒
      if (!cmd && looksLikeCommand(text) && usableCommands(commands).length) {
        toast.error(t("没有这个模板或技能：{name}", { name: text.split(/\s/)[0] }));
        return;
      }
      // 附件还没全部传好时发送按钮不可用；键盘等路径再兜一次
      const blocker = attachmentsBlocker(attachments);
      if (blocker) return void toast.error(blocker);
      // / 技能或模板可以和 @ 引用、附件同用（docs/superpowers/specs/2026-10-08-composer-design.md §2）
      const go = () =>
        void doSend(text, attachments.length ? attachments : undefined, references.length ? references : undefined, {
          ...(cmd ? { command: cmd } : {}),
          reasoningLevel: reasoning,
          mention: mentionOf(responderAgent),
        });
      // 「+ → 让 Kumi 搭」选了一种：先进入搭建（下一条消息起是搭建模式，页头跟着变），再发这条
      const kind = buildChoice;
      if (kind && !(detail?.session.build?.active && detail.session.build.kind === kind)) {
        setSending(true);
        void post<{ build: SessionBuild }>(`/sessions/${sessionId}/build/start`, { kind })
          .then((r) => {
            setDetail((d) => (d ? { ...d, session: { ...d.session, build: r.build } } : d));
            setBuildChoice(null);
            go();
          })
          // 被套餐拦下（402，例如应用数满了）：外壳统一弹升级对话框，不再叠提示
          .catch((e) => {
            const err = e as { status?: number; code?: unknown };
            if (!(err?.status === 402 && isBillingErrorCode(err.code))) toast.error(t("没能进入搭建：{message}", { message: (e as Error).message }));
          })
          .finally(() => setSending(false));
        return;
      }
      setBuildChoice(null);
      setLearnOn(false);
      go();
    },
    onSteer: async (m: "steer" | "followUp" | "nextRun") => {
      // 运行中加的附件随插话一起发出（走查 11 S7：附件留在输入框，Agent 说 attachments 是空的）
      const blocker = attachmentsBlocker(attachments);
      if (blocker) return void toast.error(blocker);
      const sent = attachments.filter((a) => a.uploadId);
      const steered = await steer(draft.trim(), m, sent.map((a) => a.uploadId!));
      // 插话的瞬间这一轮刚结束：照常作为新消息发出（不然这句话被吞掉，草稿留在输入框里）
      if (steered === "ended") return void doSend(draft.trim(), sent.length ? sent : undefined, references.length ? references : undefined, { reasoningLevel: reasoning, mention: mentionOf(responderAgent) });
      if (!steered) return;
      setDraft("");
      if (sent.length) {
        setLocalPreviews((cur) => {
          const next = new Map(cur);
          for (const a of sent) if (a.previewUrl && a.uploadId) next.set(a.uploadId, a.previewUrl);
          return next;
        });
        handOffAttachments(new Set(sent.map((a) => a.id)));
      }
    },
    onStop: () => void stop(),
  };
  const status: ConversationStatus = notFound ? "notFound" : forbidden !== null ? "forbidden" : loadError !== null ? "error" : detail ? "ready" : "loading";

  return {
    status,
    /** status === "forbidden" 时服务端的说明（可以请谁分享） */
    forbidden,
    /** status === "error" 时的错误文案 */
    loadError,
    /** 加载失败后的「重试」：重新加载，并照原规则取用 outbox */
    retryLoad: openSession,
    detail,
    session,
    title,
    agent,
    canEdit,
    live,
    /** 等我处理的确认与提问数（别人发起的运行里的确认不算，安全复审 K） */
    myAwaiting: myApprovals + myQuestions,
    /** 其中等我回答的提问数（状态行全是提问时写「等你回答」） */
    myQuestions,
    /** 等别人确认时那个人的名字（我这边没有要处理的确认时），步骤与状态行写「等待 <名字> 确认」 */
    approvalWaitingFor,
    /** 展开给 <Transcript> */
    transcript,
    finishedAnnouncement,
    /** 展开给 <Composer>（value / onChange / mode / placeholder / readonlyText / onSend / onSteer / onStop） */
    composer,
    /** 「+ → 做应用」前置条件没满足时的说明对话框（页面渲染它） */
    buildGateDialog: buildGate.dialog,
    /** 直接发送一段输入（带失败后的重新同步），例如 M2 的「保存并发送」 */
    send: doSend,
    /** 重新读会话详情（服务端往会话里写了说明，例如对话式上手的下一步） */
    reload: reloadDetail,
    /** 刚才的发送因积分用完被拒绝（计费 B3：输入框上方的提示条） */
    creditsRejected,
    /** 应用工具界面发来的消息（kumi.sendMessage，交互卡片 §5.6）；没有编辑权限或已归档时没有 */
    sendAppMessage:
      canEdit && !session?.archived
        ? async (source: { appRef: string; stepId: string }, text: string) => {
            const r = await sendAppMessage(source, text);
            if (!r.ok) throw Object.assign(new Error(r.message ?? t("发送失败")), { status: r.status ?? 500 });
          }
        : undefined,
    /** 取消一条排队中的插话（QueuePanel） */
    cancelQueued,
    /** 页头「本会话引用」 */
    scope,
    removeFromScope: canEdit ? removeFromScope : undefined,
    openReference,
    setDraft,
    rename,
    /** 长会话：更早的还有没有、正在取、出错（规模化审查 S-11） */
    history: stream.history,
    /** 往上滚到顶时取更早的一段；这一段的子 Agent 运行并进 detail */
    loadOlder: async () => {
      const page = await stream.loadOlder();
      if (page?.subRuns?.length) setDetail((d) => (d ? { ...d, subRuns: [...page.subRuns!, ...(d.subRuns ?? []).filter((x) => !page.subRuns!.some((y) => y.runId === x.runId))] } : d));
      return !!page;
    },
    /** 会话菜单改名 / 归档后就地更新本页的会话（不等重新加载） */
    patchSession: (p: Partial<Pick<Session, "name" | "archived" | "build">>) => setDetail((d) => (d ? { ...d, session: { ...d.session, ...p } } : d)),
    reconnect,
    /** 正在发起评审的卡片（StartReviewDialog）；发起后重拉状态条 */
    reviewing,
    closeReviewing: () => setReviewing(null),
    reloadReviews,
  };
}

export type Conversation = ReturnType<typeof useConversation>;

/**
 * bootstrap 不带页面正文（每份最大 1MB）：本会话的页面资产在这里按需取完整的一份，按 id + updatedAt 缓存——
 * 资产卡片打开、「已保存」判断都要用正文。取失败的保持空正文（卡片照样显示，打开后是空白页）。
 */
/**
 * 会话的产出列表：GET /sessions/:id/artifacts。打开时读一次；之后消息条数变化（新的工具结果可能产出了资产）
 * 或全局数据刷新（保存、发布、删除之后）时再读，300ms 内合并。
 */
function useSessionArtifacts(sessionId: string, messages: unknown[], refreshToken: unknown): { list: Resource[]; loaded: boolean } {
  const [list, setList] = useState<Resource[]>([]);
  const [loaded, setLoaded] = useState(false);
  const first = useRef(true);
  const count = messages.length;
  useEffect(() => {
    let alive = true;
    // 第一次立即读；之后的变化 300ms 内合并成一次
    const t = setTimeout(
      () => {
        first.current = false;
        api<Resource[]>(`/sessions/${encodeURIComponent(sessionId)}/artifacts`)
          .then((r) => alive && setList(r))
          .catch(() => undefined)
          .finally(() => alive && setLoaded(true));
      },
      first.current ? 0 : 300,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [sessionId, count, refreshToken]);
  return { list, loaded };
}

function useFullPages(list: Resource[]): { list: Resource[]; pending: Set<string> } {
  const [bodies, setBodies] = useState<Record<string, { at: number; content: string }>>({});
  // 取失败的不再算「加载中」（否则「已保存」判断一直挂着）
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const pages = list.filter((r) => r.assetKind === "page");
  const key = pages.map((r) => `${r.id}:${r.updatedAt}`).join(",");
  useEffect(() => {
    let alive = true;
    for (const r of pages)
      if (bodies[r.id]?.at !== r.updatedAt)
        api<Resource>(`/resources/${r.id}`)
          .then((full) => alive && setBodies((b) => ({ ...b, [r.id]: { at: r.updatedAt, content: String((full.data as { content?: string }).content ?? "") } })))
          .catch(() => alive && setFailed((f) => new Set(f).add(r.id)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在页面集合或版本变化时重取
  }, [key]);
  return useMemo(() => {
    const pending = new Set(pages.filter((r) => bodies[r.id]?.at !== r.updatedAt && !failed.has(r.id)).map((r) => r.id));
    return { list: list.map((r) => (r.assetKind === "page" && bodies[r.id] ? { ...r, data: { ...(r.data as object), content: bodies[r.id].content } } : r)), pending };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pages 由 list 决定
  }, [list, bodies, failed]);
}

/**
 * 消息里引用的资产（ids，逗号分隔）还看不看得到：GET /assets?ids= 只返回当前用户看得到的。
 * 本会话引用的列表已经带着 available，直接并进来，少问一次。还没问到时返回 null（标签照常显示）。
 */
function useVisibleRefs(idsKey: string, scope: ScopeItem[]): ReadonlySet<string> | null {
  const [visible, setVisible] = useState<ReadonlySet<string> | null>(null);
  const scopeKey = scope.map((s) => `${s.id}:${s.available}`).join(",");
  useEffect(() => {
    const known = new Map(scope.map((s) => [s.id, s.available] as const));
    const ask = idsKey ? idsKey.split(",").filter((id) => !known.has(id)) : [];
    const merge = (ok: Iterable<string>) => setVisible(new Set([...ok, ...scope.filter((s) => s.available).map((s) => s.id)]));
    if (!ask.length) {
      merge([]);
      return;
    }
    let alive = true;
    api<{ items: { id: string }[] }>(visibleRefsPath(ask))
      .then((r) => alive && merge(r.items.map((i) => i.id)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scope 由 scopeKey 代表
  }, [idsKey, scopeKey]);
  return visible;
}
