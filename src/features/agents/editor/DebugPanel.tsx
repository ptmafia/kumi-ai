import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { Composer } from "@/features/conversation/Composer";
import { composerMode } from "@/features/conversation/composerMode";
import { setOutbox, takeOutbox } from "@/features/conversation/outbox";
import { EMPTY_DEBUG, REMOVED_DEBUG_TEXT, debugSessionName, remainingDraft, type DebugStatus } from "../debug";
import { normalizeAgent } from "../model";
import { DebugConversation } from "./DebugConversation";
import { DebugHeader } from "./DebugHeader";

export type DebugHandle = {
  /** 浮条「保存并重试」保存成功后调用：新开一个调试会话，重发上一条输入（裁定 M2-11） */
  retry: (saved: Resource<AgentConfig>) => Promise<void>;
  /** 编辑器每次保存成功后调用：调试运行中保存的，栏头提示"下一条消息起生效"（裁定 M2-10） */
  noteSaved: () => void;
  /** 空状态输入框这一刻的内容：新建保存后交给新实例（终审 Minor 1） */
  draft: () => string;
};

/**
 * 编辑器右栏的调试对话（spec §9.3）。
 * - 懒创建：进入编辑器时是空的，第一次发送才建调试会话，做法与首页 → 会话页相同（M1 的 HomePage）：
 *   POST /sessions {agentId, name: "调试 · {名}"} → setOutbox(会话 id, 输入) → 挂载以 sessionId 为 key 的
 *   DebugConversation，由 useConversation 打开会话后取出 outbox 发出。之后一直复用这个会话，
 *   直到「重新开始」：清空调试区，下次发送时再新建，旧会话不删（裁定 M2-21）。离开页面再回来又是空的。
 * - 调试用已保存的配置：有未保存的更改（或新建还没保存）时主按钮是"保存并发送"，先保存再发。
 * - savedDuringRun：调试运行中保存过就为真，下一次运行开始或「重新开始」时清零；不做配置指纹（裁定 M2-10）。
 * - "以后自动允许"：useConversation 写白名单后会 refresh()，编辑器的三方合并把新的 autoApprove 并进表单，
 *   不算冲突、不提示（裁定 M2-25），这里不用做任何事。
 * - 新建 Agent 时在调试栏发送的那条输入（裁定 M2-12）：编辑器页取走交接（修复 F6），经 handoff 传进来，这里接着发；
 *   调试框里没发送的内容经 initialDraft 带过来（终审 Minor 1）。
 * - 页头正在保存（saving）：输入框进入"发送中"，和页头的保存状态一致，不会点了发送却没反应（终审 Minor 5）。
 * - Agent 在别处被删了（removed）：输入框只读并写明原因；已经挂着的调试会话照常显示，但不能再发送（修复 F3）。
 */
export function DebugPanel({
  data,
  handoff,
  initialDraft,
  agent,
  removed,
  dirty,
  saving,
  refresh,
  saveFirst,
  onStatus,
  handleRef,
  onClose,
}: {
  data: Bootstrap;
  /** 新建保存后交给这个页面接着发的调试输入（AgentEditorPage 取用）；没有时为 null */
  handoff: string | null;
  /** 输入框的初始内容（新建保存前调试框里的内容） */
  initialDraft?: string;
  /** 已保存的 Agent；新建且还没保存时为空 */
  agent: Resource<AgentConfig> | undefined;
  /** 这个 Agent 已在别处被删除 */
  removed: boolean;
  dirty: boolean;
  /** 页头正在保存 */
  saving: boolean;
  refresh: () => Promise<void>;
  /** 先保存再调试。debugInput 是新建时要交给新页面的那条输入 */
  saveFirst: (debugInput: string | null) => Promise<Resource<AgentConfig> | null>;
  onStatus: (s: DebugStatus) => void;
  handleRef: RefObject<DebugHandle | null>;
  /** 窄屏覆盖层的「关闭」 */
  onClose?: () => void;
}) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState(initialDraft ?? "");
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [starting, setStarting] = useState(false);
  const [conv, setConv] = useState<DebugStatus>(EMPTY_DEBUG);
  const [savedDuringRun, setSavedDuringRun] = useState(false);
  const needsSave = dirty || !agent;
  const status = sessionId ? conv : EMPTY_DEBUG;

  /** 建调试会话，把输入放进 outbox，挂载窄栏后由 useConversation 发出（与首页 → 会话页的做法相同）。 */
  const start = async (input: string, preSaved?: Resource<AgentConfig>) => {
    setStarting(true);
    try {
      const a = preSaved ?? (needsSave ? await saveFirst(input) : agent);
      if (!a) return; // 校验没过或保存失败（已提示）；新建时则已交给重新挂载的编辑器
      const s = await post<Session>("/sessions", { agentId: a.id, name: debugSessionName(a.name), kind: "debug" });
      setOutbox(s.id, input);
      setDraft((v) => remainingDraft(v, input));
      setConv(EMPTY_DEBUG);
      setSavedDuringRun(false);
      setSessionId(s.id);
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(t("开始调试失败：{message}", { message: (e as Error).message }));
    } finally {
      setStarting(false);
    }
  };

  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    handleRef.current = {
      retry: async (s) => {
        const input = statusRef.current.lastInput;
        if (input) await start(input, s);
      },
      noteSaved: () => {
        if (statusRef.current.running) setSavedDuringRun(true);
      },
      draft: () => draftRef.current,
    };
  });
  // 接着发交接过来的输入。输入框里要有它（initialDraft 通常已经带着）：建会话失败时输入还在，用户可以再点一次发送
  useEffect(() => {
    if (!handoff) return;
    setDraft((v) => (v.trim() ? v : handoff));
    void start(handoff);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handoff 在一次挂载里只会从 null 变成非空一次
  }, [handoff]);

  const { hasHistory, running, lastInput } = status;
  useEffect(() => onStatus({ hasHistory, running, lastInput }), [hasHistory, running, lastInput, onStatus]);
  const onNewRun = useCallback(() => setSavedDuringRun(false), []);

  const restart = () => {
    // 修复 F6：会话加载失败时 useConversation 不会取用 outbox，这里丢掉残留，免得之后从会话页打开时被自动发出
    if (sessionId) takeOutbox(sessionId);
    setSessionId(null);
    setConv(EMPTY_DEBUG);
    setSavedDuringRun(false);
  };
  const header = (
    <DebugHeader
      savedDuringRun={savedDuringRun}
      running={running}
      canOpen={!!sessionId && hasHistory && !running}
      canRestart={!!sessionId && !starting}
      onOpen={() => sessionId && go({ name: "chat", sessionId })}
      onRestart={restart}
      onClose={onClose}
    />
  );

  if (sessionId)
    return (
      <>
        {header}
        <DebugConversation
          key={sessionId}
          sessionId={sessionId}
          data={data}
          refresh={refresh}
          needsSave={needsSave}
          removed={removed}
          saving={saving}
          saveFirst={() => saveFirst(null)}
          onStatus={setConv}
          onNewRun={onNewRun}
        />
      </>
    );

  const starters = normalizeAgent(agent?.data).starters;
  return (
    <>
      {header}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-5">
        <EmptyState
          compact
          title={t("试运行这个 Agent")}
          description={t("调试使用已保存的配置。第一次发送时会新建一个调试会话，它会出现在会话列表里，带「调试」标记。")}
        />
        {starters.length > 0 && (
          <div className="flex max-w-md flex-wrap justify-center gap-2">
            {starters.map((s) => (
              <Button key={s} variant="secondary" size="sm" className="h-auto max-w-full py-1 text-left whitespace-normal" onClick={() => setDraft(s)}>
                {s}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="shrink-0 px-4 pb-3">
        <Composer
          value={draft}
          onChange={setDraft}
          mode={composerMode({ draft, running: false, sending: starting || saving, archived: false, canEdit: !removed })}
          placeholder={t("发送测试消息…")}
          readonlyText={REMOVED_DEBUG_TEXT}
          sendLabel={needsSave ? t("保存并发送") : undefined}
          onSend={() => void start(draft.trim())}
          onSteer={() => {}}
          onStop={() => {}}
        />
      </div>
    </>
  );
}
