// MCP 服务的连接健康（「提醒只在需要时」）：运行开始时在后台预连勾选的 MCP（不挡运行开始），预连失败以前会在会话里
// 无条件发一条「MCP 服务「X」连接失败…」——和问题无关、模型根本没调用它也提醒。现在预连的结果只记在这里：
//   - 连不上：记一行（auth = 凭据无效或已过期、unreachable = 其余），连接页卡片上写「最近一次使用时连不上」+ 处理按钮；
//   - 连上了（运行里连上、连接测试通过、OAuth 授权完成）：删掉这一行。
// 会话里的提醒只在模型真的调用了它的工具、因连不上没做成时才发（server/engine/mcp-notice.ts）。
// - 写库不阻塞运行、不进调用方的事务，失败只记日志；同一个连接同一种状态 60 秒内只写一次库。
// - 按工作空间读写（读只给本空间的行）；删除 MCP 连接时连同这一行删（server/assets/hooks.ts），删除工作空间按 workspaceId 一起删。
import { In } from "typeorm";
import { outsideTx, repo } from "./db/data-source.ts";
import { McpHealth } from "./db/entities.ts";
import { log } from "./log.ts";
import { connectionFailureView } from "../shared/tool-error.ts";
import { msg, translate } from "../shared/i18n/index.ts";
import type { McpHealthInfo, McpProblem } from "../shared/mcp-health.ts";

export type { McpHealthInfo, McpProblem } from "../shared/mcp-health.ts";

const WRITE_EVERY_MS = 60_000;
const MAX_TRACKED = 5000;
/** 内存里最近写过的状态（只用来去重：清了最多多写一次库） */
const written = new Map<string, { state: "ok" | McpProblem; at: number }>();
let pending: Promise<void> = Promise.resolve();

const AUTH_KEY = msg("凭据无效或已过期，请重新授权");

/** 连接失败的原文 → 问题类别与给人看的一句（简体中文原文，前端 serverText 翻译） */
export function mcpFailureOf(raw: string): { problem: McpProblem; reason: string } {
  const v = connectionFailureView(raw);
  // 原因一般是固定的人话；服务自己给的中文短句（connectionFailureView 的 {reason}）也只留一句，再盖一遍密钥样式
  const reason = translate("zh", v.key, v.params).replace(/(?:sk-|Bearer\s+)[a-zA-Z0-9_\-.]{8,}/g, "[redacted]");
  return { problem: v.key === AUTH_KEY ? "auth" : "unreachable", reason };
}

function enqueue(job: () => Promise<unknown>, onFail: () => void, what: string, workspaceId: string, mcpId: string) {
  pending = pending.then(() =>
    outsideTx(job).then(
      () => undefined,
      (e) => {
        onFail();
        log.warn(what, { workspaceId, mcpId, err: e });
      },
    ),
  );
}

function remember(mcpId: string, state: "ok" | McpProblem, at: number): boolean {
  const last = written.get(mcpId);
  if (last && last.state === state && at - last.at < WRITE_EVERY_MS) return false;
  if (written.size >= MAX_TRACKED) for (const [k, v] of written) if (at - v.at >= WRITE_EVERY_MS) written.delete(k);
  if (written.size >= MAX_TRACKED) written.clear();
  written.set(mcpId, { state, at });
  return true;
}

/** 记一次连不上（不等写库完成）。raw：连接失败的原文（已脱敏） */
export function markMcpFailed(workspaceId: string, mcpId: string, raw: string, at = Date.now()): void {
  const { problem, reason } = mcpFailureOf(raw);
  if (!remember(mcpId, problem, at)) return;
  enqueue(
    () => repo(McpHealth).upsert({ mcpId, workspaceId, problem, reason: reason.slice(0, 300), failedAt: at }, ["mcpId"]),
    () => written.delete(mcpId),
    "记 MCP 连接失败失败",
    workspaceId,
    mcpId,
  );
}

/** 记一次连上了：删掉连不上的记录（不等写库完成） */
export function markMcpHealthy(workspaceId: string, mcpId: string, at = Date.now()): void {
  if (!remember(mcpId, "ok", at)) return;
  enqueue(
    () => repo(McpHealth).delete({ workspaceId, mcpId }),
    () => written.delete(mcpId),
    "清 MCP 连接失败记录失败",
    workspaceId,
    mcpId,
  );
}

/** 等已排队的写库做完（测试用；接口读之前也等一下，刚授权完马上刷新时读得到） */
export async function flushMcpHealth(): Promise<void> {
  await pending;
}

/** 本工作空间里连不上的 MCP 连接（ids 不给 = 全部） */
export async function mcpHealthOf(workspaceId: string, ids?: string[]): Promise<Record<string, McpHealthInfo>> {
  const out: Record<string, McpHealthInfo> = {};
  const add = (rows: { mcpId: string; problem: string; reason: string; failedAt: number }[]) => {
    for (const r of rows) out[r.mcpId] = { problem: r.problem === "auth" ? "auth" : "unreachable", reason: r.reason, failedAt: Number(r.failedAt) };
  };
  if (!ids) add(await repo(McpHealth).find({ where: { workspaceId } }));
  else for (let i = 0; i < ids.length; i += 500) add(await repo(McpHealth).find({ where: { workspaceId, mcpId: In(ids.slice(i, i + 500)) } }));
  return out;
}

/** 删除 MCP 连接时一起删 */
export async function forgetMcpHealth(workspaceId: string, mcpId: string): Promise<void> {
  written.delete(mcpId);
  await flushMcpHealth();
  await repo(McpHealth).delete({ workspaceId, mcpId });
}
