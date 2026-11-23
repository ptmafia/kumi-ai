/**
 * 会话页的运行状态 hook：加载会话、订阅运行事件（SSE）、发送 / 插话 / 停止。
 * SSE 读取与重试策略在 runEvents.ts（readRunEvents，不依赖 React，有单测）：指数退避 + 抖动、页面可见时不限次数、
 * 带 after=<游标> 续传、读超时看门狗、服务端排空时的 reconnect 事件立即续连。重连期间只显示一行安静的
 * "重新连接中…"（live.reconnecting）；只有 401 / 403 / 404 才提示"重新连接"（终态，不再自动重试）；
 * 运行其实已经结束、终态事件缺失（lost: ended）时重新加载会话，按服务端的真实状态继续。
 * 每次订阅都带着当次的 epoch（对应 runState.ts 里 reset/sent 自增的代次），派发事件时原样带上，
 * 交给 reducer 判断是否过期；订阅的依赖数组包含 epoch，所以"重新连接"（重新 load() 触发 reset）
 * 即使 activeRun 没变也会重新以 after=0 订阅一次，回放期间的审批与流式文本才能被重建。
 */
import type { EditorContext } from "../../../shared/editor-context.ts";
import { uiConfigApplied } from "@/features/ui-config/live";
import { emitModuleEdited, markHandoffArrival, takeFollow } from "@/features/modules/moduleEvents";
import { go } from "@/app/useRoute";
import { detailPath } from "./history";
import type { AttachmentRef } from "../../../shared/attachments";
import type { MentionRef } from "../../../shared/mention";
import { runBody, type ReferenceRef } from "./references";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import { api, del, patch, post, workspaceId } from "@/api";
import type { ChatMessage, Run, Session, SubRun } from "../../../shared/types";
import { emitAppEvent } from "@/lib/appEvents";
import { createInflightGuard } from "@/lib/inflight";
import { markBillingHandled } from "@/features/billing/useUpgradePrompt";
import { createDeltaBatcher } from "./eventBatcher";
import { readRunEvents, runEventEffect, type FreshBoundary, type RunEventsLostReason } from "./runEvents";
import { cancelQueuedOutcome, initialLive, liveReducer, type RunEvent } from "./runState";
import { t } from "@/lib/i18n";

export type SessionDetail = {
  session: Session;
  messages: ChatMessage[];
  runs: Run[];
  subRuns?: SubRun[];
  /** 各张卡片的评审状态（卡片下方「评审中 · n/total」） */
  reviews?: import("../reviews/types").SessionReview[];
  /** 当前分支之外的用户提问数（页头「N 轮」按整个会话算） */
  otherBranchUserMessages?: number;
  /** 分段读取时：更早的还有没有、窗口第一条消息的 id（history.ts） */
  history?: { hasMore: boolean; first: string | null; earlier: number };
  /** 自动规则会话里准备好、等你确认的动作（本体 P1 N6：挂起的确认，没有运行在等） */
  prepared?: import("./types").PendingApproval[];
  /** 自动规则建的会话：哪条规则、这次为什么触发（本体 P1 N7，页头下一行） */
  automation?: import("../../../shared/ontology/rules").AutomationInfo | null;
  /** 「等你处理」里点「补上」开的会话的来源（页头下的横幅，FillOriginLine） */
  fillOrigin?: import("../../../shared/suggestions").FillOrigin | null;
};
export type SendResult = { ok: true } | { ok: false; status?: number; message: string; /** 服务端的错误代码（agent_unavailable 等） */ code?: string };
const NETWORK_SEND_FAILED = t("网络连接失败，消息没有发出");
/** 发消息接口的返回：名额满了时 status = "queued"、position = 前面还有几个（server/engine/run-queue.ts） */
type Started = { runId: string; status?: string; position?: number };
const queuedOf = (r: Started): { queued?: number } => (r.status === "queued" ? { queued: Math.max(0, Number(r.position) || 0) } : {});
/** 事件连接的终态（不再自动重试）给用户的提示；ended 不提示，直接重新加载会话 */
export const LOST_MESSAGE: Record<Exclude<RunEventsLostReason, "ended">, string> = {
  unauthorized: t("登录已过期，重新登录后可以重新连接。"),
  forbidden: t("没有权限查看这次运行，可以重新连接再试。"),
  notFound: t("找不到这次运行，可以重新连接查看最新状态。"),
};

/**
 * editorContext：宿主（落地页编辑器的 AI 面板）声明的编辑器上下文，随每条消息（普通、斜杠命令、编辑重发）带上（shared/editor-context.ts）
 */
export function useRunStream(opts: { sessionId: string; onFinished: () => void; onArtifactCreated: () => void; onReviewUpdated?: () => void; onBuild?: (build: Session["build"]) => void; editorContext?: EditorContext | null }) {
  const { sessionId } = opts;
  const [live, dispatch] = useReducer(liveReducer, initialLive([], null));
  const cbs = useRef(opts);
  cbs.current = opts;

  /**
   * 长会话分段（规模化审查 S-11）：首屏只取最近 HISTORY_TURNS 轮；first = 当前窗口第一条消息，之后的重拉都从它起
   * （已经往上加载过的更早部分不丢）；hasMore = 更早的还有。
   */
  const first = useRef<string | null>(null);
  const [history, setHistory] = useState<{ hasMore: boolean; earlier: number; loading: boolean; error: string | null }>({ hasMore: false, earlier: 0, loading: false, error: null });
  useEffect(() => {
    first.current = null;
    setHistory({ hasMore: false, earlier: 0, loading: false, error: null });
  }, [sessionId]);
  const fetchWindow = useCallback(async (): Promise<SessionDetail> => {
    const r = await api<SessionDetail>(detailPath(sessionId, first.current));
    first.current = r.history?.first ?? r.messages[0]?.id ?? null;
    setHistory((h) => ({ ...h, hasMore: !!r.history?.hasMore, earlier: r.history?.earlier ?? 0 }));
    return r;
  }, [sessionId]);
  /** 首次加载：以接口为准重置实时状态（activeRun 非空时会订阅事件，after=0 回放重建审批与流式文本）。 */
  const load = useCallback(async (): Promise<SessionDetail> => {
    const r = await fetchWindow();
    dispatch({ type: "reset", messages: r.messages, runId: r.session.activeRun || null });
    return r;
  }, [fetchWindow]);
  /** 运行结束或断线后重新拉取：只替换消息，保留错误与提示。 */
  const reload = useCallback(async (): Promise<SessionDetail> => {
    const r = await fetchWindow();
    dispatch({ type: "messages", messages: r.messages });
    return r;
  }, [fetchWindow]);
  /** 往上滚到顶：取窗口之前的 HISTORY_TURNS 轮，拼到前面。返回这一页（子 Agent 运行由调用方合并）；正在取或没有更早的时返回 null */
  const loadingOlder = useRef(false);
  const loadOlder = useCallback(async (): Promise<SessionDetail | null> => {
    if (loadingOlder.current || !first.current) return null;
    loadingOlder.current = true;
    setHistory((h) => ({ ...h, loading: true, error: null }));
    try {
      const r = await api<SessionDetail>(detailPath(sessionId, first.current, "older"));
      first.current = r.history?.first ?? first.current;
      dispatch({ type: "prepend", messages: r.messages });
      setHistory({ hasMore: !!r.history?.hasMore, earlier: r.history?.earlier ?? 0, loading: false, error: null });
      return r;
    } catch (e) {
      setHistory((h) => ({ ...h, loading: false, error: (e as Error).message }));
      return null;
    } finally {
      loadingOlder.current = false;
    }
  }, [sessionId]);

  const runId = live.runId;
  const running = live.running;
  const epoch = live.epoch;
  const replay = live.replay;
  const cursorRef = useRef(live.cursor);
  cursorRef.current = live.cursor;
  useEffect(() => {
    if (!runId || !running) return;
    const controller = new AbortController();
    const myEpoch = epoch;
    /** 回放期间不重复触发一次性副作用：新鲜度按游标与服务端时间判断（runEvents.ts 的 isFresh），与客户端时钟无关 */
    const boundary: FreshBoundary = { afterId: cursorRef.current, replaySince: null };
    let opened = false;
    // F6：text_delta 按动画帧合并后再派发；其他事件到达前先派发攒着的，顺序不变
    const batcher = createDeltaBatcher((e) => dispatch({ type: "event", event: e, epoch: myEpoch }));
    const onEvent = (e: RunEvent) => {
      batcher.push(e);
      const fx = runEventEffect(e, boundary);
      // F5：回调本身抛出的异常不能被当成网络错误去重试连接（readRunEvents 另外也兜了一层）。
      try {
        if (fx?.type === "memorySaved") toast.success(t("已保存记忆：{name}", { name: fx.name }));
        else if (fx?.type === "artifactCreated") cbs.current.onArtifactCreated();
        else if (fx?.type === "skillCreated") {
          // Agent 自建 / 更新了技能：刷新资源（技能页、Agent 绑定），提示一下
          toast.success(fx.replaced ? t("已更新技能「{name}」，并绑定到当前 Agent", { name: fx.name }) : t("已创建技能「{name}」，并绑定到当前 Agent", { name: fx.name }));
          cbs.current.onArtifactCreated();
        }
        else if (fx?.type === "finished") cbs.current.onFinished();
        else if (fx?.type === "reviewUpdated") cbs.current.onReviewUpdated?.();
        else if (fx?.type === "uiConfigUpdated") uiConfigApplied(fx.event, cbs.current.onArtifactCreated);
        // 编辑层改了表单 / 落地页：交给打开着的编辑器（src/features/modules/moduleEvents.ts）
        else if (fx?.type === "moduleEdited") {
          emitModuleEdited(fx.event);
          // 从「新建落地页」来的搭建会话写进第一块：跳进编辑器看页面逐块长出来
          const follow = takeFollow(sessionId, fx.event);
          if (follow) go({ name: "landingPageEdit", id: follow });
          // 企划做成了页面（module_handoff，服务端一次写好）：和其它建页入口一样立即进这页的编辑器（企划留在原处，编辑器上「来自企划」能回去）
          else if (fx.event.handoff && fx.event.module === "landing_page") {
            const h = fx.event.handoff;
            const kind = h.kind ?? (h.created ? "created" : h.changed ? "updated" : "same");
            markHandoffArrival(fx.event.assetId, kind === "updated" ? { kind, revision: h.revision ?? null } : { kind });
            go({ name: "landingPageEdit", id: fx.event.assetId });
          }
        }
        // 搭建模式的标记（页头「正在搭建本体 · 第 N/5 步」）：回放时也按顺序应用，最后一条就是现在的状态
        if (e.type === "build_mode") cbs.current.onBuild?.((e.data as { build?: Session["build"] } | null)?.build ?? null);
      } catch (err) {
        console.error(err);
      }
    };
    void readRunEvents({
      fetch: (url, init) => fetch(url, init),
      runId,
      headers: { "x-workspace-id": workspaceId },
      signal: controller.signal,
      onEvent,
      onOpen: (serverNow) => {
        // 只看第一次连接：之后的重连都带着游标，不会再回放旧事件
        if (opened) return;
        opened = true;
        if (replay) boundary.replaySince = serverNow ?? Date.now();
      },
      onStatus: (st) => dispatch({ type: "streamStatus", reconnecting: st === "reconnecting" }),
    }).then((r) => {
      // 订阅已经过期（effect 清理过）就不再报断线
      if (r.outcome !== "lost" || controller.signal.aborted) return;
      batcher.flush();
      if (r.reason === "ended") {
        // 运行已经结束、终态事件缺失：按服务端的真实状态重新加载（还在跑会重新订阅）
        dispatch({ type: "streamStatus", reconnecting: false });
        void load().catch(() => dispatch({ type: "streamLost", message: LOST_MESSAGE.notFound }));
        return;
      }
      if (r.reason === "unauthorized") emitAppEvent("unauthorized");
      dispatch({ type: "streamLost", message: LOST_MESSAGE[r.reason] });
      void reload().catch(() => {});
    });
    return () => {
      controller.abort();
      batcher.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- replay 随 epoch 一起变
  }, [runId, running, epoch, reload, load]);

  /** 发送失败：网络层失败（没有 status）给固定文案，其余用服务端的原因；带回 status 与错误代码 */
  const failed = (e: unknown, input: string): SendResult => {
    const status = (e as { status?: number }).status;
    const code = (e as { code?: string }).code;
    const message = status === undefined ? NETWORK_SEND_FAILED : (e as Error).message;
    if (status === 402 && code === "credits_exhausted") {
      // 积分用完：会话页输入框上方的提示条（CreditsBar）就是这次的说明与入口，不再弹升级对话框、不出错误卡片
      markBillingHandled(e);
      dispatch({ type: "sendBlocked" });
    } else if (status === 429 && code === "queue_full") {
      // 排队已满（真正的硬上限）：这条没发出——撤掉乐观显示，不出错误卡片；输入还回输入框、提示原因由 sendWithResync 做
      dispatch({ type: "sendBlocked" });
    } else dispatch({ type: "sendFailed", input, message });
    return { ok: false, status, message, ...(code ? { code } : {}) };
  };

  /**
   * 失败时带回 HTTP status（网络错误没有 status）和错误文案：会话页据此决定要不要重新同步——
   * 409（会话正在运行）或网络错误时，运行可能其实已经在服务端建好了。
   */
  const send = useCallback(
    async (input: string, attachments?: AttachmentRef[], references?: ReferenceRef[], reasoningLevel?: string | null, mention?: MentionRef | null): Promise<SendResult> => {
      // 附件（已预先上传好的）、引用、点名随这条消息乐观显示，请求里只带 upload id、资产 id 与 Agent id
      const editorContext = cbs.current.editorContext ?? null;
      dispatch({ type: "sending", input, ...(attachments?.length ? { attachments } : {}), ...(references?.length ? { references } : {}), mention: mention ?? null, editorB: editorContext?.view === "b" });
      try {
        const r = await post<Started>(`/sessions/${sessionId}/runs`, runBody(input, { attachments, references, reasoningLevel, agentId: mention?.id, editorContext }));
        dispatch({ type: "sent", runId: r.runId, input, ...queuedOf(r) });
        return { ok: true };
      } catch (e) {
        return failed(e, input);
      }
    },
    [sessionId],
  );

  /** 斜杠命令：显式调用技能 / 提示词模板（POST /sessions/:id/runs 的 skill / template 形态），可以同时带引用、附件、推理深度。 */
  const sendCommand = useCallback(
    async (
      body: { template: string; args: string[] } | { skill: string; input?: string },
      display: string,
      o: { attachments?: AttachmentRef[]; references?: ReferenceRef[]; reasoningLevel?: string | null; mention?: MentionRef | null } = {},
    ): Promise<SendResult> => {
      const editorContext = cbs.current.editorContext ?? null;
      dispatch({ type: "sending", input: display, ...(o.attachments?.length ? { attachments: o.attachments } : {}), ...(o.references?.length ? { references: o.references } : {}), mention: o.mention ?? null, editorB: editorContext?.view === "b" });
      try {
        const r = await post<Started>(`/sessions/${sessionId}/runs`, runBody(body, { ...o, agentId: o.mention?.id, editorContext }));
        dispatch({ type: "sent", runId: r.runId, input: display, ...queuedOf(r) });
        return { ok: true };
      } catch (e) {
        return failed(e, display);
      }
    },
    [sessionId],
  );

  /**
   * 卡片动作（交互卡片 §3.6）：会话空闲时发起新运行；运行中排进 nextRun（本次运行结束后作为新一轮开始）。
   * 卡片按钮从不直接执行工具：发出去的是一条用户消息，服务端按卡片校验状态后生成。
   */
  const sendCardAction = useCallback(
    async (cardAction: { stepId: string; actionId: string; state: unknown }, display: string): Promise<SendResult> => {
      if (runId && running) {
        try {
          await post(`/runs/${runId}/steer`, { cardAction });
          toast.success(t("已排队，本次运行结束后作为新一轮开始"));
          return { ok: true };
        } catch (e) {
          toast.error((e as Error).message);
          return { ok: false, status: (e as { status?: number }).status, message: (e as Error).message };
        }
      }
      dispatch({ type: "sending", input: display });
      try {
        const r = await post<Started>(`/sessions/${sessionId}/runs`, { cardAction });
        dispatch({ type: "sent", runId: r.runId, input: display, ...queuedOf(r) });
        return { ok: true };
      } catch (e) {
        const status = (e as { status?: number }).status;
        const message = status === undefined ? NETWORK_SEND_FAILED : (e as Error).message;
        dispatch({ type: "sendFailed", input: display, message });
        return { ok: false, status, message };
      }
    },
    [sessionId, runId, running],
  );

  /**
   * 应用工具界面发来的消息（交互卡片 §5.6，kumi.sendMessage）：以当前用户身份发到会话，消息上标来源；
   * 会话空闲时发起新运行，运行中排进 nextRun。
   */
  const sendAppMessage = useCallback(
    async (source: { appRef: string; stepId: string }, text: string): Promise<SendResult> => {
      const body = { input: text, source: { kind: "app_ui" as const, ...source } };
      if (runId && running) {
        try {
          await post(`/runs/${runId}/steer`, body);
          toast.success(t("已排队，本次运行结束后作为新一轮开始"));
          return { ok: true };
        } catch (e) {
          return { ok: false, status: (e as { status?: number }).status, message: (e as Error).message };
        }
      }
      dispatch({ type: "sending", input: text });
      try {
        const r = await post<Started>(`/sessions/${sessionId}/runs`, body);
        dispatch({ type: "sent", runId: r.runId, input: text, ...queuedOf(r) });
        return { ok: true };
      } catch (e) {
        const status = (e as { status?: number }).status;
        const message = status === undefined ? NETWORK_SEND_FAILED : (e as Error).message;
        dispatch({ type: "sendFailed", input: text, message });
        return { ok: false, status, message };
      }
    },
    [sessionId, runId, running],
  );

  /**
   * 从主分支上的一条用户消息重发（input 缺省 = 原文，即重新生成）：形成新的兄弟分支。
   * o.agentId（会话里 @ 点名）：不传 = 沿用原消息的回答者，null = 主 Agent，字符串 = 改由它回答；o.mention 只用于乐观显示。
   */
  const resend = useCallback(
    async (entryId: string, input: string | undefined, display: string, o: { agentId?: string | null; mention?: MentionRef | null } = {}): Promise<SendResult> => {
      const editorContext = cbs.current.editorContext ?? null;
      dispatch({ type: "sending", input: display, mention: o.mention ?? null, editorB: editorContext?.view === "b" });
      try {
        const r = await post<{ runId: string }>(`/sessions/${sessionId}/resend`, { entryId, ...(input === undefined ? {} : { input }), ...(o.agentId !== undefined ? { agentId: o.agentId } : {}), ...(editorContext ? { editorContext } : {}) });
        dispatch({ type: "sent", runId: r.runId, input: display });
        return { ok: true };
      } catch (e) {
        return failed(e, display);
      }
    },
    [sessionId],
  );
  /** 切换到某个分支（目标是兄弟信息里给的 `branch:<n>`，服务端换主分支 conversation），成功后重新拉取消息。 */
  const navigate = useCallback(
    async (targetId: string | null) => {
      await post(`/sessions/${sessionId}/navigate`, { targetId });
      return reload();
    },
    [sessionId, reload],
  );
  const setLabel = useCallback(
    async (entryId: string, label: string | null) => {
      await patch(`/sessions/${sessionId}/entries/${entryId}`, { label });
      return reload();
    },
    [sessionId, reload],
  );

  /** F9：插话 / 停止 / 取消排队在途时再点不重复发请求 */
  const guard = useRef(createInflightGuard()).current;

  const steer = useCallback(
    async (input: string, mode: "steer" | "followUp" | "nextRun", attachments: string[] = []) => {
      if (!runId || !running) return false;
      const r = await guard.run("steer", async () => {
        try {
          // 附件（上传好的 id）随插话发出；只有附件时不带 input
          await post(`/runs/${runId}/steer`, { ...(input ? { input } : {}), mode, ...(attachments.length ? { attachments } : {}) });
          // 成功不弹提示：输入框上方的排队列表当场出现这一条（「插话 / 排队」+ 内容 + 取消，读屏按 aria-live 播报），
          // 被读到后出现在会话里。原来插话成功的提示在窄屏（420）压在输入框上方、盖住正在进行的工作卡片（复测走查）
          return true;
        } catch (e) {
          // 这一轮刚好结束（409：运行已经不在跑了，事件流还没送到）：交给调用方当成新消息发，不报错、不丢这句话
          if ((e as { status?: number }).status === 409) return "ended" as const;
          toast.error((e as Error).message);
          return false;
        }
      });
      return r.skipped ? false : r.value;
    },
    [runId, running, guard],
  );

  /** 取消一条还没被 Agent 读到的排队插话；服务端返回 kind（cancelled / already_consumed / not_found）。 */
  const cancelQueued = useCallback(
    async (entryId: string) => {
      if (!runId || !running) return;
      await guard.run(`cancel:${entryId}`, async () => {
        try {
          const r = await del(`/runs/${runId}/queue/${encodeURIComponent(entryId)}`);
          // 不等 queue_updated：三种结果这条都不会再被处理，当场从列表去掉；失败（网络 / 409）保留，按钮恢复可点
          const out = cancelQueuedOutcome(r?.kind);
          if (out.dismiss) dispatch({ type: "dismissQueued", entryId });
          // 撤回成功也给一句轻提示（复测 P2：点了叉号没有任何反馈）
          if (out.notice) toast.info(out.notice);
          else if (r?.kind === "cancelled") toast(t("已取消这条插话"));
        } catch (e) {
          toast.error((e as Error).message);
        }
      });
    },
    [runId, running, guard],
  );

  const stop = useCallback(async () => {
    if (!runId || !running) return;
    await guard.run("stop", async () => {
      try {
        await post(`/runs/${runId}/cancel`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    });
  }, [runId, running, guard]);

  /** 审批决策提交成功后立即移除卡片（旧版同样本地先移除，approval_decided 事件随后到达，两者幂等）。 */
  const dismissApproval = useCallback((actionId: string) => dispatch({ type: "dismissApproval", actionId }), []);
  const dismissQuestion = useCallback((actionId: string) => dispatch({ type: "dismissQuestion", actionId }), []);

  return { live, load, reload, loadOlder, history, send, sendCommand, sendCardAction, sendAppMessage, resend, navigate, setLabel, steer, cancelQueued, stop, dismissApproval, dismissQuestion };
}
