// 沙箱工具接线（spec §4 Phase 9）：按会话打开平台执行服务的沙箱、把绑定的技能包同步进去、
// 用 harness 的 loadSkills 从沙箱目录加载技能（filePath 是沙箱里的真实路径），并把 harness 内置的
// bash / read / write / edit 包装成 Kumi 工具（审批策略见 sandboxNeedsApproval）。
//
// 执行服务只有一种：平台托管（sandbox/cloudflare-executor 桥接 Worker，地址与 token 在服务端 env，
// server/engine/cloudflare-platform.ts）。所有工作空间继承，工作空间没有任何执行服务设置。
//
// 安全边界：Kumi 主进程只发 HTTP 请求给执行服务（safeFetch），模型给出的命令从不在宿主机上执行；
// 沙箱 key 是 `workspaceId/sessionId`，租户之间、会话之间互不可见。沙箱里拿不到任何平台或租户凭据（docs/SANDBOX.md）。
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  loadSkills,
  BACKGROUND_CONTEXT,
  type AgentHarnessTool,
  type AgentToolResult,
  type ExecutionEnv,
  type Skill,
} from "@earendil-works/pi-agent-core";
import { ApiError, fail, resource, type Context } from "../store";
import { canStart } from "../billing/credits";
import { sandboxMeter } from "../billing/sandbox-meter";
import { skillFile } from "../skills";
import { SANDBOX_SKILL_HINTS } from "./skills-resources";
import { openSandboxEnv } from "./sandbox-env";
import { sessionApprovalMode } from "./approval-mode";
import { platformCloudflareSandbox, type PlatformSandbox } from "./cloudflare-platform";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";
import type { ToolContext } from "./tools";

/** 沙箱里技能包所在的目录（相对沙箱 cwd）。 */
export const SANDBOX_SKILLS_DIR = "skills";

/** 技能已同步进沙箱时的读取方式（三种语言见 server/engine/skills-resources.ts） */
export const SANDBOX_SKILL_HINT = SANDBOX_SKILL_HINTS.zh;

/** 平台开通了执行服务没有（服务端 env 配齐）；没开通返回 undefined。每次调用读 env（测试会改）。 */
export function platformSandbox(): PlatformSandbox | undefined {
  return platformCloudflareSandbox();
}

/** 没开通执行服务时给模型与用户的话（不提供应商名） */
export const SANDBOX_NOT_ENABLED = "平台还没有开通执行服务";

// ---- 沙箱计费（计划 B6）：打开前查积分，打开后按醒着的分钟计量（server/billing/sandbox-meter.ts） ----

/** 积分用完时执行类工具返回给模型的话（只拦沙箱，不拦对话；设计 3.4） */
export const SANDBOX_CREDITS_OUT = "本月积分已用完，执行服务暂停";

/** 打开沙箱前的积分检查：不允许时抛 402（canStart 的 credits_exhausted / payment_overdue 等） */
let sandboxGate: (ctx: Context) => Promise<void> = (ctx) => canStart(ctx, { managed: false, sandbox: true });
/** 测试用：替换积分检查（undefined 复原） */
export function _setSandboxGateForTests(fn: ((ctx: Context) => Promise<void>) | undefined) {
  sandboxGate = fn ?? ((ctx) => canStart(ctx, { managed: false, sandbox: true }));
}

/** 沙箱分钟记在谁名下：运行的沙箱传运行 id 与发起者（记账时才取）；不传时记 ctx.userId */
export type SandboxMeterMeta = { runId?: string | null; userId?: () => string | undefined };

function metered<E extends object>(ctx: Context, env: E, key: string, meta?: SandboxMeterMeta): E {
  return sandboxMeter.track(env, {
    workspaceId: ctx.workspaceId,
    key,
    sessionId: key,
    runId: meta?.runId ?? null,
    userId: () => meta?.userId?.() || ctx.userId,
  });
}

/** 沙箱句柄：ExecutionEnv + 运行结束时的 close()。 */
export type SandboxEnv = ExecutionEnv & {
  cwd: string;
  close(): Promise<void>;
  /** 沙箱端口的预览地址（执行服务的 /env/expose）；不支持时 undefined */
  exposePort?(port: number, context?: import("@earendil-works/pi-agent-core").Context): Promise<string | undefined>;
};

/** 停机时（server/index.ts）：沙箱分钟记到当下（同一会话换到别的实例继续时由那边接着记，按自然分钟去重）。沙箱本身由执行服务按空闲回收。 */
export async function closeAllSandboxes(): Promise<void> {
  await sandboxMeter.closeAll().catch(() => undefined);
}

/** 删除会话时：停止计量。沙箱由执行服务按空闲时间回收（容器休眠后不再计费）。 */
export async function destroySessionSandbox(ctx: Context, sessionId: string): Promise<void> {
  await sandboxMeter.closeKey(ctx.workspaceId, sessionId).catch(() => undefined);
}

/** 资产预览用的沙箱：与会话沙箱分开（key 不同），空闲回收由执行服务负责。 */
export async function openPreviewSandbox(ctx: Context, key: string): Promise<SandboxEnv> {
  const s = platformSandbox();
  if (!s) fail(400, "平台还没有开通执行服务，暂时不能运行项目预览");
  const flat = key.replaceAll("/", "-");
  // 积分用完时 402（前端弹升级提示），打开后按分钟计
  await sandboxGate(ctx);
  return metered(ctx, await openSandboxEnv({ baseUrl: s.url, token: s.token, key: `${ctx.workspaceId}/${flat}` }), flat);
}

/**
 * 打开（或复用）这个会话的沙箱；不同步技能。服务层失败抛出。
 * 先查积分（不够时抛 402），打开的句柄按分钟计量，meta 决定记在谁名下。
 */
export async function openSandboxFor(ctx: Context, sessionId: string, signal?: AbortSignal, meta?: SandboxMeterMeta): Promise<SandboxEnv> {
  const s = platformSandbox();
  if (!s) throw Object.assign(new Error(SANDBOX_NOT_ENABLED), { status: 400 });
  await sandboxGate(ctx);
  return metered(ctx, await openSandboxEnv({ baseUrl: s.url, token: s.token, key: `${ctx.workspaceId}/${sessionId}`, signal }), sessionId, meta);
}

export type SandboxSetup = { env: SandboxEnv; skills: Skill[]; skillsDir: string };

/**
 * 打开这个会话的沙箱、同步技能包、loadSkills。任何一步失败都返回 { error }（运行照常进行，
 * 只是沙箱工具会以 isError 结果告诉模型沙箱不可用）。
 */
export async function prepareSandbox(
  ctx: Context,
  sessionId: string,
  skills: Resource<SkillConfig>[],
  signal?: AbortSignal,
  meta?: SandboxMeterMeta,
): Promise<SandboxSetup | { error: string; creditsOut?: true }> {
  if (!platformSandbox()) return { error: SANDBOX_NOT_ENABLED };
  let env: SandboxEnv;
  try {
    env = await openSandboxFor(ctx, sessionId, signal, meta);
  } catch (e) {
    // 积分检查没过（402）：只拦沙箱，运行照常进行
    if (e instanceof ApiError && e.status === 402) return { error: SANDBOX_CREDITS_OUT, creditsOut: true };
    return { error: `执行服务不可达或拒绝打开沙箱：${e instanceof Error ? e.message : String(e)}` };
  }
  const ctxChord = BACKGROUND_CONTEXT;
  const dirR = await env.joinPath([env.cwd, SANDBOX_SKILLS_DIR], ctxChord);
  if (!dirR.ok) {
    await env.close();
    return { error: `沙箱路径解析失败：${dirR.error.message}` };
  }
  const skillsDir = dirR.value;
  for (const s of skills) {
    for (const f of s.data.files ?? []) {
      let bytes: Uint8Array;
      try {
        bytes = (await skillFile(ctx, s.id, f.path)).bytes;
      } catch (e) {
        console.warn(`[sandbox] 技能「${s.name}」的文件 ${f.path} 读取失败，跳过：` + (e instanceof Error ? e.message : String(e)));
        continue;
      }
      const target = `${skillsDir}/${s.name}/${f.path}`;
      const w = await env.writeFile(target, bytes, ctxChord);
      if (!w.ok) console.warn(`[sandbox] 同步技能文件 ${target} 失败：${w.error.message}`);
    }
  }
  let loaded: Skill[] = [];
  if (skills.length) {
    const r = await loadSkills(env, skillsDir, ctxChord);
    for (const d of r.diagnostics) console.warn(`[sandbox] loadSkills ${d.code} @ ${d.path}: ${d.message}`);
    loaded = r.skills;
  }
  return { env, skills: loaded, skillsDir };
}

/** 两份技能表按名字合并：沙箱里加载到的（真实 filePath）优先，其余沿用资源里的。 */
export function mergeSkillLists(sandbox: Skill[] | undefined, fallback: Skill[]): Skill[] {
  if (!sandbox?.length) return fallback;
  const seen = new Set(sandbox.map((s) => s.name));
  return [...sandbox, ...fallback.filter((s) => !seen.has(s.name))];
}

type SandboxTool = AgentHarnessTool<ToolContext>;

const SANDBOX_TOOL_LABELS: Record<string, string> = { bash: "执行命令", read: "读取文件", write: "写入文件", edit: "编辑文件" };
/** 打开 Agent 的「沙箱里的操作也要确认」（sandboxConfirm）时才要确认的工具；read 始终免确认 */
const CONFIRMABLE = new Set(["bash", "write", "edit"]);

/**
 * 沙箱工具要不要确认（K-08）：它们只作用于隔离的沙箱，默认免确认；Agent 打开 sandboxConfirm 才逐次确认。
 * 会话的确认方式（server/engine/approval-mode.ts）优先于 Agent 的设置。
 * 每次调用都读 Agent 最新配置（运行中改了设置，下一次调用就生效）；读不到 Agent 时按要确认处理。
 * 中断重试守卫排在这个判定之前（server/engine/approval.ts）：结果未知的同参数重调仍然先问人，Solo 下直接拒绝。
 */
export async function sandboxNeedsApproval(tc: Pick<ToolContext, "ctx" | "agentId" | "sessionId">, name: string): Promise<boolean> {
  if (!CONFIRMABLE.has(name)) return false;
  // 会话设置了确认方式就以它为准：逐次确认（ask）要问；沙箱内自动、全自动 Solo 不问
  const mode = await sessionApprovalMode(tc.ctx.workspaceId, tc.sessionId);
  if (mode) return mode === "ask";
  try {
    return ((await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig).sandboxConfirm === true;
  } catch {
    return true;
  }
}

/**
 * harness 内置四件套 → Kumi 工具：toolContext.env 缺失（沙箱没开起来）时返回 isError 结果而不是抛错；
 * 内置实现自己抛出的错误（文件不存在等）也转成 isError 结果，让模型能读到原因并改正。
 */
export function createSandboxTools(tc: ToolContext): SandboxTool[] {
  const builtins = [createBashTool(), createReadTool(), createWriteTool(), createEditTool()] as unknown as SandboxTool[];
  return builtins.map((t) => {
    tc.labels.set(t.name, SANDBOX_TOOL_LABELS[t.name] ?? t.name);
    tc.approvalPolicy.set(t.name, () => sandboxNeedsApproval(tc, t.name));
    (tc.idempotent ??= new Map()).set(t.name, t.name === "read");
    const wrapped: SandboxTool = {
      ...t,
      async execute(toolCallId, params, onUpdate, toolContext, invocation, context) {
        // 沙箱在后台打开：第一次用到时等它就绪（含附件同步）
        if (toolContext.sandboxReady) await toolContext.sandboxReady;
        if (!toolContext.env) return errorResult(toolContext.sandboxError ?? "沙箱不可用：执行服务没有打开成功，本次运行无法使用 " + t.name + " 工具。");
        try {
          return await t.execute(toolCallId, params, onUpdate, toolContext, invocation, context);
        } catch (e) {
          return errorResult(e instanceof Error ? e.message : String(e));
        }
      },
    };
    return wrapped;
  });
}

function errorResult(message: string): AgentToolResult<any> {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true } as AgentToolResult<any>;
}

/** run_skill_script 的沙箱实现：技能包写进沙箱一次性目录，按扩展名选解释器执行。返回给模型的是 JSON 文本。 */
export async function runSkillScriptInEnv(
  env: SandboxEnv,
  o: { skill: string; files: { path: string; bytes: Uint8Array }[]; scriptPath: string; args: string[]; executionId: string; timeoutSeconds?: number },
  context: import("@earendil-works/pi-agent-core").Context,
): Promise<{ exitCode: number; output: string; truncated: boolean }> {
  const interpreter = interpreterFor(o.scriptPath);
  if (!interpreter) throw Object.assign(new Error(`不支持的脚本类型：${o.scriptPath}（支持 .py .js .mjs .ts .sh）`), { status: 400 });
  const dirR = await env.joinPath([env.cwd, ".skill-runs", o.executionId.replace(/[^A-Za-z0-9_-]/g, "_")], context);
  if (!dirR.ok) throw new Error(`沙箱路径解析失败：${dirR.error.message}`);
  const dir = dirR.value;
  for (const f of o.files) {
    const w = await env.writeFile(`${dir}/${f.path}`, f.bytes, context);
    if (!w.ok) throw new Error(`写入技能文件 ${f.path} 失败：${w.error.message}`);
  }
  const sq = (x: string) => `'${String(x).replaceAll("'", `'\\''`)}'`;
  const cmd = [...interpreter, o.scriptPath, ...o.args].map(sq).join(" ");
  let text = "";
  let truncated = false;
  const r = await env.exec(
    cmd,
    {
      cwd: dir,
      env: { SKILL_NAME: o.skill },
      // 没给就用沙箱 exec 统一的默认超时（env.exec 内部换算并夹到上限）
      ...(o.timeoutSeconds ? { timeout: o.timeoutSeconds } : {}),
      capture: { limits: { maxBytes: 120_000, maxLines: 4000, retain: "tail" } },
      onUpdate: (u) => {
        if (u.kind === "replace") {
          text = u.output.text;
          truncated = u.output.truncation.truncated;
        }
      },
    },
    context,
  );
  if (!r.ok) throw new Error(`脚本执行失败：${r.error.message}`);
  return { exitCode: r.value.exitCode, output: text, truncated };
}

function interpreterFor(path: string): string[] | undefined {
  if (path.endsWith(".py")) return ["python3"];
  if (path.endsWith(".mjs") || path.endsWith(".js")) return ["node"];
  if (path.endsWith(".ts")) return ["npx", "-y", "tsx"];
  if (path.endsWith(".sh")) return ["bash"];
  return undefined;
}
