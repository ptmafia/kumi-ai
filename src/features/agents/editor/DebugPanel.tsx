import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { Composer } from "@/features/conversation/Composer";
import { composerMode } from "@/features/conversation/composerMode";
import { setOutbox } from "@/features/conversation/outbox";
import { EMPTY_DEBUG, debugSessionName, takeDebugHandoff, type DebugStatus } from "../debug";
import { normalizeAgent } from "../model";
import { DebugConversation } from "./DebugConversation";
import { DebugHeader } from "./DebugHeader";

export type DebugHandle = {
  /** 浮条「保存并重试」保存成功后调用：新开一个调试会话，重发上一条输入（裁定 M2-11） */
  retry: (saved: Resource<AgentConfig>) => Promise<void>;
  /** 编辑器每次保存成功后调用：调试运行中保存的，栏头提示"下一条消息起生效"（裁定 M2-10） */
  noteSaved: () => void;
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
 */
export function DebugPanel({
  data,
  agentId,
  agent,
  dirty,
  refresh,
  saveFirst,
  onStatus,
  handleRef,
}: {
  data: Bootstrap;
  /** 路由里的 id（新建时是 "new"），用来接新建保存后的交接 */
  agentId: string;
  /** 已保存的 Agent；新建且还没保存时为空 */
  agent: Resource<AgentConfig> | undefined;
  dirty: boolean;
  refresh: () => Promise<void>;
  /** 先保存再调试。debugInput 是新建时要交给新页面的那条输入 */
  saveFirst: (debugInput: string | null) => Promise<Resource<AgentConfig> | null>;
  onStatus: (s: DebugStatus) => void;
  handleRef: RefObject<DebugHandle | null>;
}) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [starting, setStarting] = useState(false);
  const [conv, setConv] = useState<DebugStatus>(EMPTY_DEBUG);
  const [savedDuringRun, setSavedDuringRun] = useState(false);
  // 最近一次确定已保存的配置。保存刚完成时 props 里的 agent 可能还是旧的（要等下一次渲染），所以单独记一份
  const saved = useRef(agent);
  if (agent && (!saved.current || agent.updatedAt >= saved.current.updatedAt)) saved.current = agent;
  const needsSave = dirty || !agent;
  const status = sessionId ? conv : EMPTY_DEBUG;

  /** 建调试会话，把输入放进 outbox，挂载窄栏后由 useConversation 发出（与首页 → 会话页的做法相同）。 */
  const start = async (input: string, preSaved?: Resource<AgentConfig>) => {
    setStarting(true);
    try {
      const a = preSaved ?? (needsSave ? await saveFirst(input) : saved.current);
      if (!a) return; // 校验没过或保存失败（已提示）；新建时则已交给重新挂载的编辑器
      saved.current = a;
      const s = await post<Session>("/sessions", { agentId: a.id, name: debugSessionName(a.name) });
      setOutbox(s.id, input);
      setDraft("");
      setConv(EMPTY_DEBUG);
      setSavedDuringRun(false);
      setSessionId(s.id);
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(`开始调试失败：${(e as Error).message}`);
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
    };
  });
  // 新建时在调试栏发送的那条输入：编辑器以新 id 重新挂载后在这里接着发。
  // 放在 effect 里 take：StrictMode 下 effect 会跑两次，只有第一次拿得到。
  // 先放回输入框：建会话失败时输入还在，用户可以再点一次发送
  useEffect(() => {
    const input = takeDebugHandoff(agentId);
    if (!input) return;
    setDraft(input);
    void start(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时接一次
  }, []);

  const { hasHistory, running, lastInput } = status;
  useEffect(() => onStatus({ hasHistory, running, lastInput }), [hasHistory, running, lastInput, onStatus]);
  const onNewRun = useCallback(() => setSavedDuringRun(false), []);

  const restart = () => {
    setSessionId(null);
    setConv(EMPTY_DEBUG);
    setSavedDuringRun(false);
  };
  const header = (
    <DebugHeader
      savedDuringRun={savedDuringRun}
      running={running}
      canOpen={!!sessionId && hasHistory && !running}
      canRestart={!!sessionId && !running && !starting}
      onOpen={() => sessionId && go({ name: "chat", sessionId })}
      onRestart={restart}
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
          saveFirst={async () => {
            const s = await saveFirst(null);
            if (s) saved.current = s;
            return s;
          }}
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
          title="试运行这个 Agent"
          description="调试使用已保存的配置。第一次发送时会新建一个调试会话，它会出现在会话列表里，带「调试」标记。"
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
          mode={composerMode({ draft, running: false, sending: starting, archived: false, canEdit: true })}
          placeholder="发送测试消息…"
          sendLabel={needsSave ? "保存并发送" : undefined}
          onSend={() => void start(draft.trim())}
          onSteer={() => {}}
          onStop={() => {}}
        />
      </div>
    </>
  );
}
