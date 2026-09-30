// 沙箱工具接线（spec §4 Phase 9）：读取工作空间的执行服务配置、按会话打开沙箱、把绑定的技能包同步进去、
// 用 harness 的 loadSkills 从沙箱目录加载技能（filePath 是沙箱里的真实路径），并把 harness 内置的
// bash / read / write / edit 包装成 Studio 工具（审批策略：bash / write / edit 需审批，read 免）。
//
// 安全边界：Studio 主进程只发 HTTP 请求给执行服务（safeFetch），模型给出的命令从不在宿主机上执行；
// 沙箱 key 是 `workspaceId/sessionId`，租户之间、会话之间互不可见。
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  loadSkills,
  BACKGROUND_CONTEXT,
  type AgentHarnessTool,
  type AgentToolResult,
  type Skill,
} from "@earendil-works/pi-agent-core";
import { repo } from "../db/data-source.ts";
import { Workspaces } from "../db/entities.ts";
import { decrypt, type Context } from "../store";
import { skillFile } from "../skills";
import { openSandboxEnv, SandboxExecutionEnv } from "./sandbox-env";
import type { Resource, SkillConfig } from "../../shared/types";
import type { StudioToolContext } from "./tools";

/** 沙箱里技能包所在的目录（相对沙箱 cwd）。 */
export const SANDBOX_SKILLS_DIR = "skills";

export const SANDBOX_SKILL_HINT =
  "技能文件已同步到沙箱里上面列出的位置：读取全文或技能包内的引用文件请直接用 read 工具（也可以照旧用 load_skill / read_skill_file）。";

export type SandboxSettings = { url: string; token?: string };

/** 工作空间的执行服务配置；未配置返回 undefined。 */
export async function sandboxSettingsFor(ctx: Context): Promise<SandboxSettings | undefined> {
  const row = (await repo(Workspaces).findOne({
    where: { id: ctx.workspaceId },
    select: { id: true, settings: true, secret: true },
  })) as { settings: string; secret: string | null } | null;
  if (!row) return undefined;
  let url = "";
  try {
    url = String((JSON.parse(row.settings || "{}") as { sandboxUrl?: string }).sandboxUrl ?? "");
  } catch {
    url = "";
  }
  if (!url) return undefined;
  const token = decrypt(row.secret) || undefined;
  return { url, ...(token ? { token } : {}) };
}

export type SandboxSetup = { env: SandboxExecutionEnv; skills: Skill[]; skillsDir: string };

/**
 * 打开这个会话的沙箱、同步技能包、loadSkills。任何一步失败都返回 { error }（运行照常进行，
 * 只是沙箱工具会以 isError 结果告诉模型沙箱不可用）。
 */
export async function prepareSandbox(
  ctx: Context,
  sessionId: string,
  skills: Resource<SkillConfig>[],
  signal?: AbortSignal,
): Promise<SandboxSetup | { error: string }> {
  const settings = await sandboxSettingsFor(ctx);
  if (!settings) return { error: "工作空间没有配置执行服务" };
  let env: SandboxExecutionEnv;
  try {
    env = await openSandboxEnv({ baseUrl: settings.url, token: settings.token, key: `${ctx.workspaceId}/${sessionId}`, signal });
  } catch (e) {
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

type SandboxTool = AgentHarnessTool<StudioToolContext>;

const SANDBOX_TOOL_LABELS: Record<string, string> = { bash: "执行命令", read: "读取文件", write: "写入文件", edit: "编辑文件" };
const NEEDS_APPROVAL = new Set(["bash", "write", "edit"]);

/**
 * harness 内置四件套 → Studio 工具：toolContext.env 缺失（沙箱没开起来）时返回 isError 结果而不是抛错；
 * 内置实现自己抛出的错误（文件不存在等）也转成 isError 结果，让模型能读到原因并改正。
 */
export function createSandboxTools(tc: StudioToolContext): SandboxTool[] {
  const builtins = [createBashTool(), createReadTool(), createWriteTool(), createEditTool()] as unknown as SandboxTool[];
  return builtins.map((t) => {
    tc.labels.set(t.name, SANDBOX_TOOL_LABELS[t.name] ?? t.name);
    tc.approvalPolicy.set(t.name, () => NEEDS_APPROVAL.has(t.name));
    (tc.idempotent ??= new Map()).set(t.name, t.name === "read");
    const wrapped: SandboxTool = {
      ...t,
      async execute(toolCallId, params, onUpdate, toolContext, invocation, context) {
        if (!toolContext.env) return errorResult("沙箱不可用：执行服务没有打开成功，本次运行无法使用 " + t.name + " 工具。");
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
