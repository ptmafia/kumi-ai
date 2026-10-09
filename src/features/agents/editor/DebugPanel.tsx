import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../../shared/types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { Composer } from "@/features/conversation/Composer";
import { composerMode } from "@/features/conversation/composerMode";
import { setOutbox, takeOutbox } from "@/features/conversation/outbox";
import { EMPTY_DEBUG, REMOVED_DEBUG_TEXT, debugSessionName, forgetTrialSession, readTrialSession, rememberTrialSession, remainingDraft, type DebugStatus } from "../debug";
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
 * 编辑器右栏的试用对话（spec §9.3；2026-10-09 起栏头叫「试用」，会话类型仍是调试会话）。
 * - 懒创建：进入编辑器时是空的，第一次发送才建调试会话，做法与首页 → 会话页相同（M1 的 HomePage）：
 *   POST /sessions {agentId, name: "调试 · {名}"} → setOutbox(会话 id, 输入) → 挂载以 sessionId 为 key 的
 *   DebugConversation，由 useConversation 打开会话后取出 outbox 发出。之后一直复用这个会话，
 *   直到「重新开始」：清空调试区，下次发送时再新建，旧会话不删（裁定 M2-21）。
 * - 接回：当前的试用会话按「工作空间 + 人 + Agent」记在本机（debug.ts 的 rememberTrialSession），刷新编辑页、离开再回来
 *   都接着显示这个会话（正在等你回答的照样等着）；「重新开始」清掉记录；记着的会话已被删除时清掉记录、回到空状态（第四轮走查）。
 * - 调试用已保存的配置：有未保存的更改（或新建还没保存）时主按钮是"保存并发送"，先保存再发。
 * - savedDuringRun：调试运行中保存过就为真，下一次运行开始或「重新开始」时清零；不做配置指纹（裁定 M2-10）。
 * - "以后自动允许"：useConversation 写白名单后会 refresh()，编辑器的三方合并把新的 autoApprove 并进表单，
 *   不算冲突、不提示（裁定 M2-25），这里不用做任何事。
 * - 新建页「创建并试用」进来时 autoFocus：空状态的输入框直接拿到焦点，开场问题在上面点一下就能填进去。
 * - 页头正在保存（saving）：输入框进入"发送中"，和页头的保存状态一致，不会点了发送却没反应（终审 Minor 5）。
 * - Agent 在别处被删了（removed）：输入框只读并写明原因；已经挂着的调试会话照常显示，但不能再发送（修复 F3）。
 */
export function DebugPanel({
  data,
  autoFocus,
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
  /** 新建页「创建并试用」进来：输入框拿到焦点 */
  autoFocus?: boolean;
  /** 已保存的 Agent（在别处被删后为空） */
  agent: Resource<AgentConfig> | undefined;
  /** 这个 Agent 已在别处被删除 */
  removed: boolean;
  dirty: boolean;
  /** 页头正在保存 */
  saving: boolean;
  refresh: () => Promise<void>;
  /** 有未保存的更改时先保存再试用 */
  saveFirst: () => Promise<Resource<AgentConfig> | null>;
  onStatus: (s: DebugStatus) => void;
  handleRef: RefObject<DebugHandle | null>;
  /** 窄屏覆盖层的「关闭」 */
  onClose?: () => void;
}) {
  const trial = agent ? { workspaceId: data.workspace.id, userId: data.user.id, agentId: agent.id } : null;
  // 接回上次的试用会话（只在挂载时读一次；记着的会话不存在时由 DebugConversation 的 onNotFound 清掉）
  const [restored] = useState(() => (trial ? readTrialSession(trial) : null));
  const [sessionId, setSessionId] = useState<string | null>(restored);
  const [draft, setDraft] = useState("");
  const [starting, setStarting] = useState(false);
  const [conv, setConv] = useState<DebugStatus>(EMPTY_DEBUG);
  const [savedDuringRun, setSavedDuringRun] = useState(false);
  const needsSave = dirty || !agent;
  const status = sessionId ? conv : EMPTY_DEBUG;

  /** 建调试会话，把输入放进 outbox，挂载窄栏后由 useConversation 发出（与首页 → 会话页的做法相同）。 */
  const start = async (input: string, preSaved?: Resource<AgentConfig>) => {
    setStarting(true);
    try {
      const a = preSaved ?? (needsSave ? await saveFirst() : agent);
      if (!a) return; // 校验没过或保存失败（已提示）
      const s = await post<Session>("/sessions", { agentId: a.id, name: debugSessionName(a.name), kind: "debug" });
      setOutbox(s.id, input);
      setDraft((v) => remainingDraft(v, input));
      setConv(EMPTY_DEBUG);
      setSavedDuringRun(false);
      setSessionId(s.id);
      rememberTrialSession({ workspaceId: data.workspace.id, userId: data.user.id, agentId: a.id }, s.id);
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(t("开始试用失败：{message}", { message: (e as Error).message }));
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
  const { hasHistory, running, lastInput } = status;
  useEffect(() => onStatus({ hasHistory, running, lastInput }), [hasHistory, running, lastInput, onStatus]);
  const onNewRun = useCallback(() => setSavedDuringRun(false), []);

  const restart = () => {
    // 修复 F6：会话加载失败时 useConversation 不会取用 outbox，这里丢掉残留，免得之后从会话页打开时被自动发出
    if (sessionId) takeOutbox(sessionId);
    if (trial) forgetTrialSession(trial);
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
          saveFirst={saveFirst}
          onStatus={setConv}
          onNewRun={onNewRun}
          onNotFound={() => {
            if (trial) forgetTrialSession(trial);
            // 接回的会话已经不在了：安静地回到空状态；本页刚建的会话被删了才提示（DebugConversation 的空状态）
            if (sessionId === restored) restart();
          }}
        />
      </>
    );

  const cfg = normalizeAgent(agent?.data);
  return (
    <>
      {header}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-5 py-6 text-center" data-trial-empty>
        <AgentAvatar {...agentAvatarProps(agent)} size="lg" />
        <div className="flex max-w-md flex-col gap-1">
          <p className="m-0 font-serif text-heading font-semibold text-ink">{agent?.name}</p>
          {cfg.description && <p className="m-0 text-caption text-ink-3">{cfg.description}</p>}
        </div>
        {cfg.starters.length > 0 ? (
          <div className="flex max-w-md flex-wrap justify-center gap-2">
            {cfg.starters.map((s) => (
              <Button key={s} variant="secondary" size="sm" className="h-auto max-w-full py-1 text-left whitespace-normal" onClick={() => setDraft(s)}>
                {s}
              </Button>
            ))}
          </div>
        ) : (
          <p className="m-0 max-w-sm text-caption text-ink-3">{t("发一条消息试试。用的是已保存的配置，会话列表里带「试用」标记。")}</p>
        )}
      </div>
      <div className="shrink-0 px-4 pb-3">
        <Composer
          value={draft}
          onChange={setDraft}
          mode={composerMode({ draft, running: false, sending: starting || saving, archived: false, canEdit: !removed })}
          placeholder={t("发一条消息试试…")}
          autoFocus={autoFocus}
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
