// 「用到时才提醒」：MCP 服务连不上时，会话里的提醒只在模型这次真的调用了它的工具、因连不上没做成时才发（server/mcp-health.ts 文件头）。
// - 同一次运行（含它委派的子 Agent、子任务：按顶层运行算）同一个服务只提醒一次；多个服务的提醒前端合成一行（runState 的 run_notice）。
// - 事件发给顶层运行（前端只订阅顶层运行的事件流）；data.mcp 带服务 id、名称、要不要重新授权，前端据此给按钮。
// - 给模型的工具错误文字不在这里改（调用方照旧抛原来的错误）。
import type { Context as KumiContext } from "../store";
import { emit } from "../runtime";
import { rootRunOf } from "./run-tree";
import { mcpFailureOf } from "../mcp-health.ts";
import type { McpNoticeServer } from "../../shared/mcp-health.ts";

const MAX_RUNS = 2000;
/** 顶层运行号 → 已经提醒过的 MCP 连接（进程内；按插入顺序淘汰最早的） */
const noticed = new Map<string, Set<string>>();

/** 已提醒过的运行数（测试用） */
export const mcpNoticeTracked = () => noticed.size;

/**
 * 模型调用 MCP 工具时连不上：给这次运行发一行提醒（同一运行同一服务只一次）。runId 为空（只编译不跑的工具集）时不发。
 * raw：连接失败的原文（已脱敏）；oauth：这个连接是不是 OAuth 型。
 */
export function noticeMcpUnavailable(ctx: KumiContext, runId: string | undefined, server: { id: string; name: string; oauth: boolean }, raw: string): boolean {
  if (!runId) return false;
  const root = rootRunOf(runId);
  let seen = noticed.get(root);
  if (!seen) {
    if (noticed.size >= MAX_RUNS) noticed.delete(noticed.keys().next().value!);
    noticed.set(root, (seen = new Set()));
  }
  if (seen.has(server.id)) return false;
  seen.add(server.id);
  const { problem, reason } = mcpFailureOf(raw);
  const mcp: McpNoticeServer = { id: server.id, name: server.name, reauth: server.oauth && problem === "auth", reason };
  // text 是原来的固定句式（前端 serverText 能翻译）：认不出 data.mcp 的地方照样显示得出来
  emit(ctx, root, "run_notice", { text: `MCP 服务「${server.name}」连接失败，本次运行无法使用它的工具：${reason}`, mcp });
  return true;
}

/** 运行结束时清掉这次运行的记录 */
export function forgetMcpNotices(runId: string): void {
  noticed.delete(runId);
}
