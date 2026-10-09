/**
 * 编辑器右栏调试对话（spec §9.3、§15.3）的纯函数。
 * - 调试会话建时带 kind = "debug"（shared/session-kind.ts）；名称前缀 DEBUG_PREFIX 只是默认名，改名不影响类型。
 * - 运行用发起时的配置跑完（m2-facts §5）：调试运行中保存过，就提示"下一条消息起生效"。
 *   这个状态只是 DebugPanel 里的一个布尔 savedDuringRun，不做配置指纹（裁定 M2-10）。
 * - 新建页「创建并试用」后经 EditorHandoff 把保存结果与「落到试用」交给编辑器。
 * 这个文件要在 node 测试里加载，不能直接或间接 import @/api。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { DEBUG_PREFIX } from "@/app/sessions";
import { t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { lastUserText, type LiveState } from "@/features/conversation/runState";
import { readStorage, removeStorage, writeStorage } from "@/lib/storage";

/** 服务端 POST /sessions 的 name 上限是 120 字 */
export const debugSessionName = (agentName: string): string => (DEBUG_PREFIX + agentName).slice(0, 120);

/** 调试区的状态，编辑器据此决定浮条（unsavedBarState）。lastInput：「保存并重试」要重发的那段输入。 */
export type DebugStatus = { hasHistory: boolean; running: boolean; lastInput: string | null };
export const EMPTY_DEBUG: DebugStatus = { hasHistory: false, running: false, lastInput: null };

/**
 * 从一个调试会话的实时状态（useConversation 的 live）得出 DebugStatus。
 * lastInput 先取本页发出的（reducer 在发送成功时记下），没有就取最后一条用户消息。
 */
export function debugStatusOf(live: Pick<LiveState, "messages" | "running" | "lastInput">): DebugStatus {
  const lastInput = live.lastInput ?? lastUserText(live.messages);
  return { hasHistory: live.running || live.messages.length > 0 || lastInput !== null, running: live.running, lastInput };
}

/** primary 是源文案（中文），显示时再 t()；页面用它判断是不是「保存并重试」 */
const SAVE = msg("保存");
export const SAVE_AND_RETRY = msg("保存并重试");
export type BarState = { visible: boolean; note: string | null; primary: typeof SAVE | typeof SAVE_AND_RETRY };
/** 未保存浮条（spec §9.4）：调试区正在用旧配置时追加说明；「保存并重试」要等调试运行结束（裁定 M2-10、M2-11）。 */
export function unsavedBarState(s: { dirty: boolean; debug: DebugStatus }): BarState {
  if (!s.dirty) return { visible: false, note: null, primary: SAVE };
  const old = s.debug.hasHistory;
  return { visible: true, note: old ? t("试用仍在用旧配置") : null, primary: old && !s.debug.running && !!s.debug.lastInput ? SAVE_AND_RETRY : SAVE };
}

/** 发出一段输入后输入框里留下什么（修复 F4）：还是发出的那段就清空；保存 / 建会话期间又改过，就留下新内容。 */
export const remainingDraft = (draft: string, sent: string): string => (draft.trim() === sent.trim() ? "" : draft);

/** Agent 在别处被删了：调试区的输入框只读（修复 F3） */
export const REMOVED_DEBUG_TEXT = t("这个 Agent 已被删除，无法试用");

/**
 * 新建页「创建并试用」交给编辑器的内容（spec 2026-10-09-agent-create §2.2）：
 * - saved：POST 的返回。创建后的 bootstrap 刷新失败时，编辑器在拿到新的 bootstrap 之前先用它（终审 Minor 2）；
 * - focusTrial：落到试用——试用栏的输入框拿到焦点，窄屏直接打开试用覆盖层。
 */
export type EditorHandoff = { saved?: Resource<AgentConfig>; focusTrial?: boolean };

const handoffs = new Map<string, EditorHandoff>();
export const setEditorHandoff = (agentId: string, h: EditorHandoff) => void handoffs.set(agentId, h);
/** 渲染时读（不删）：第一次渲染就要用。StrictMode 下渲染会跑两次，所以不能在这里删 */
export const peekEditorHandoff = (agentId: string): EditorHandoff | null => handoffs.get(agentId) ?? null;
/** effect 里取走：每次挂载都会取（包括"Agent 不存在"），不会残留到之后打开时再用（修复 F6） */
export function takeEditorHandoff(agentId: string): EditorHandoff | null {
  const v = handoffs.get(agentId) ?? null;
  handoffs.delete(agentId);
  return v;
}

/**
 * 当前的试用会话按「工作空间 + 人 + Agent」记在本机（第四轮走查：刷新编辑页后正在等你回答的试用不能变成空白）。
 * 发出第一条时记下，「重新开始」时清掉；打开编辑页时据此接回这个会话（会话已被删除就清掉、回到空状态）。
 */
const trialKey = (o: { workspaceId: string; userId: string; agentId: string }) => `kumi-trial-session:${o.workspaceId}:${o.userId}:${o.agentId}`;
export const readTrialSession = (o: { workspaceId: string; userId: string; agentId: string }): string | null => readStorage(trialKey(o)) || null;
export const rememberTrialSession = (o: { workspaceId: string; userId: string; agentId: string }, sessionId: string): void => writeStorage(trialKey(o), sessionId);
export const forgetTrialSession = (o: { workspaceId: string; userId: string; agentId: string }): void => removeStorage(trialKey(o));
