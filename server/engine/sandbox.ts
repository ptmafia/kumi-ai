// 沙箱工具接线（spec §4 Phase 9）：读取工作空间的执行服务配置、按会话打开沙箱、把绑定的技能包同步进去、
// 用 harness 的 loadSkills 从沙箱目录加载技能（filePath 是沙箱里的真实路径），并把 harness 内置的
// bash / read / write / edit 包装成 Kumi 工具（审批策略：bash / write / edit 需审批，read 免）。
//
// 安全边界：Kumi 主进程只发 HTTP 请求给执行服务（safeFetch），模型给出的命令从不在宿主机上执行；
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
  type ExecutionEnv,
  type Skill,
} from "@earendil-works/pi-agent-core";
import { repo, tx } from "../db/data-source.ts";
import { SessionSandboxes, Workspaces } from "../db/entities.ts";
import { ApiError, decrypt, resource, sha, type Context } from "../store";
import { canStart } from "../billing/credits";
import { sandboxMeter } from "../billing/sandbox-meter";
import { skillFile } from "../skills";
import { SANDBOX_SKILL_HINTS } from "./skills-resources";
import { openSandboxEnv } from "./sandbox-env";
import { sessionApprovalMode } from "./approval-mode";
import { platformCloudflareSandbox } from "./cloudflare-platform";
import { E2B_DEFAULT_TEMPLATE, E2B_IDLE_MS, E2bSandboxPool, realE2bBackend, type E2bBackend, type E2bSandboxStore } from "./e2b-env";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";
import type { ToolContext } from "./tools";

/** 沙箱里技能包所在的目录（相对沙箱 cwd）。 */
export const SANDBOX_SKILLS_DIR = "skills";

/** 技能已同步进沙箱时的读取方式（三种语言见 server/engine/skills-resources.ts） */
export const SANDBOX_SKILL_HINT = SANDBOX_SKILL_HINTS.zh;

/**
 * 执行服务配置（工作空间设置）：
 *   - external：自建执行服务 URL（+ 可选 Bearer token，存 workspaces.secret），协议见 docs/SANDBOX.md；
 *   - e2b：内置 E2B 模式，只需 E2B API Key（同一个 secret 列）与可选模板名，Kumi 直接用 e2b SDK。
 * 未配置（external 没 URL / e2b 没 key）返回 undefined。
 */
export type SandboxSettings =
  | { mode: "external"; url: string; token?: string; provider?: "cloudflare"; previewDomain?: string }
  | { mode: "e2b"; apiKey: string; template: string };

/**
 * 存在 workspaces.settings 里的执行服务配置。cloudflare = 平台内置的 Cloudflare 沙箱：桥接 Worker
 * （sandbox/cloudflare-executor，用 Sandbox SDK 实现同一套 /env 协议）的地址与 token 来自服务端 env
 * （cloudflare-platform.ts），与自建执行服务走同一条代码路径。
 */
export type StoredSandboxSettings = { sandboxMode?: "external" | "e2b" | "cloudflare"; sandboxUrl?: string; e2bTemplate?: string };

export function parseSandboxSettings(settingsJson: string | null | undefined, secret: string | undefined): SandboxSettings | undefined {
  let raw: StoredSandboxSettings = {};
  try {
    raw = (JSON.parse(settingsJson || "{}") as StoredSandboxSettings) ?? {};
  } catch {
    raw = {};
  }
  if (raw.sandboxMode === "e2b") {
    if (!secret) return undefined;
    return { mode: "e2b", apiKey: secret, template: String(raw.e2bTemplate || "").trim() || E2B_DEFAULT_TEMPLATE };
  }
  if (raw.sandboxMode === "cloudflare") return platformHosted();
  const url = String(raw.sandboxUrl ?? "");
  // 没设置过（或选了自建却没填地址）：平台配置了托管执行服务就用它（K-22，开箱即用），否则视为未配置
  if (!url) return platformHosted();
  return { mode: "external", url, ...(secret ? { token: secret } : {}) };
}

/** 平台托管的执行服务（Cloudflare 桥接 Worker）：地址与 token 在服务端 env，工作空间只选模式（存的旧地址 / 密钥不再使用） */
function platformHosted(): SandboxSettings | undefined {
  const cf = platformCloudflareSandbox();
  return cf ? { mode: "external", provider: "cloudflare", url: cf.url, token: cf.token, ...(cf.previewDomain ? { previewDomain: cf.previewDomain } : {}) } : undefined;
}

/** 设置页显示的模式（K-22）：存了 e2b / cloudflare 就是它；自建填了地址是 external；都没有时平台托管可用就是 cloudflare */
export function effectiveSandboxMode(raw: StoredSandboxSettings): "e2b" | "cloudflare" | "external" {
  if (raw.sandboxMode === "e2b" || raw.sandboxMode === "cloudflare") return raw.sandboxMode;
  return !raw.sandboxUrl && platformCloudflareSandbox() ? "cloudflare" : "external";
}

/** 工作空间的执行服务配置；未配置返回 undefined。 */
export async function sandboxSettingsFor(ctx: Context): Promise<SandboxSettings | undefined> {
  const row = (await repo(Workspaces).findOne({
    where: { id: ctx.workspaceId },
    select: { id: true, settings: true, secret: true },
  })) as { settings: string; secret: string | null } | null;
  if (!row) return undefined;
  return parseSandboxSettings(row.settings, decrypt(row.secret) || undefined);
}

// ---- 平台托管沙箱的计费（计划 B6）：打开前查积分，打开后按醒着的分钟计量（server/billing/sandbox-meter.ts） ----

/** 积分用完时执行类工具返回给模型的话（只拦沙箱，不拦对话；设计 3.4） */
export const SANDBOX_CREDITS_OUT = "本月积分已用完，执行服务暂停";

/** 平台托管（Cloudflare 桥接 Worker）的沙箱才计费；自带 E2B / 自建执行服务不扣积分 */
const isPlatformHosted = (s: SandboxSettings): boolean => s.mode === "external" && s.provider === "cloudflare";

/** 打开平台托管沙箱前的积分检查：不允许时抛 402（canStart 的 credits_exhausted / payment_overdue 等） */
let sandboxGate: (ctx: Context) => Promise<void> = (ctx) => canStart(ctx, { managed: false, sandbox: true });
/** 测试用：替换积分检查（undefined 复原） */
export function _setSandboxGateForTests(fn: ((ctx: Context) => Promise<void>) | undefined) {
  sandboxGate = fn ?? ((ctx) => canStart(ctx, { managed: false, sandbox: true }));
}

/** 沙箱分钟记在谁名下：运行的沙箱传运行 id 与发起者（记账时才取）；不传时记 ctx.userId */
export type SandboxMeterMeta = { runId?: string | null; userId?: () => string | undefined };

function meterHosted<E extends object>(ctx: Context, env: E, key: string, meta?: SandboxMeterMeta): E {
  return sandboxMeter.track(env, {
    workspaceId: ctx.workspaceId,
    key,
    sessionId: key,
    runId: meta?.runId ?? null,
    userId: () => meta?.userId?.() || ctx.userId,
  });
}

/** 两种实现共用的沙箱句柄形状：ExecutionEnv + 运行结束时的 close()。 */
export type SandboxEnv = ExecutionEnv & {
  cwd: string;
  close(): Promise<void>;
  /** 沙箱端口的预览地址：E2B 是 <port>-<id>.e2b.app；Cloudflare / 自建执行服务走 /env/expose；不支持时 undefined */
  exposePort?(port: number, context?: import("@earendil-works/pi-agent-core").Context): Promise<string | undefined>;
  keepAlive?(ms: number): Promise<void>;
};

// ---- 内置 E2B：每个（apiKey, template）一个沙箱池，key 仍是 workspaceId/sessionId ----
let e2bBackendFactory: (apiKey: string) => E2bBackend = realE2bBackend;
const e2bPools = new Map<string, E2bSandboxPool>();
export function _setE2bBackendForTests(f: ((apiKey: string) => E2bBackend) | undefined) {
  e2bBackendFactory = f ?? realE2bBackend;
}
/** 测试用：彻底重置（kill 本进程开着的全部沙箱，含会话沙箱） */
export async function _resetE2bPoolsForTests() {
  for (const pool of e2bPools.values()) await pool.closeAll();
  e2bPools.clear();
  for (const pool of previewPools.values()) await pool.closeAll();
  previewPools.clear();
}
/** pool key（workspaceId/sessionId）→ 会话沙箱记录的主键 */
const splitKey = (key: string) => {
  const i = key.indexOf("/");
  return { workspaceId: key.slice(0, i), sessionId: key.slice(i + 1) };
};
/** 会话沙箱 id 落 session_sandboxes：任意实例都能按会话重连同一个沙箱；模板变了就不再沿用 */
function sessionSandboxStore(template: string): E2bSandboxStore {
  return {
    async load(key) {
      const { workspaceId, sessionId } = splitKey(key);
      const row = await repo(SessionSandboxes).findOne({ where: { sessionId, workspaceId } });
      return row && row.provider === "e2b" && row.template === template ? row.sandboxId : undefined;
    },
    async save(key, sandboxId) {
      const { workspaceId, sessionId } = splitKey(key);
      await tx(async () => {
        await repo(SessionSandboxes).delete({ sessionId });
        await repo(SessionSandboxes).insert({ sessionId, workspaceId, provider: "e2b", sandboxId, template, updatedAt: Date.now() });
      });
    },
    async remove(key) {
      const { workspaceId, sessionId } = splitKey(key);
      await repo(SessionSandboxes).delete({ sessionId, workspaceId });
    },
  };
}
function e2bPoolFor(s: { apiKey: string; template: string }): E2bSandboxPool {
  const key = `${sha(s.apiKey)}\0${s.template}`;
  let pool = e2bPools.get(key);
  if (!pool) {
    pool = new E2bSandboxPool(e2bBackendFactory(s.apiKey), { template: s.template, idleMs: E2B_IDLE_MS, store: sessionSandboxStore(s.template) });
    e2bPools.set(key, pool);
  }
  return pool;
}
/**
 * 停机时（server/index.ts）：会话沙箱已落库，只释放本地句柄、不 kill——部署 / 重启后同一会话由任意实例重连，
 * 沙箱里的文件与开发服务器都还在；没人再用的由 E2B 的空闲超时（E2B_IDLE_MS）回收。
 * 没落库的会话沙箱与预览沙箱（无法跨实例重连）照旧 kill。
 */
export async function closeAllE2bSandboxes(): Promise<void> {
  // 平台托管沙箱的分钟记到当下（同一会话换到别的实例继续时由那边接着记，按自然分钟去重）
  await sandboxMeter.closeAll().catch(() => undefined);
  for (const pool of e2bPools.values()) await pool.releaseAll();
  e2bPools.clear();
  for (const pool of previewPools.values()) await pool.closeAll();
  previewPools.clear();
}

/** 删除会话时：kill 它的沙箱（本实例有句柄就直接 kill，否则按落库的 id kill）并删掉记录。失败只记日志。 */
export async function destroySessionSandbox(ctx: Context, sessionId: string): Promise<void> {
  const key = `${ctx.workspaceId}/${sessionId}`;
  await sandboxMeter.closeKey(ctx.workspaceId, sessionId).catch(() => undefined);
  try {
    for (const pool of e2bPools.values()) await pool.destroy(key);
    const row = await repo(SessionSandboxes).findOne({ where: { sessionId, workspaceId: ctx.workspaceId } });
    if (!row) return;
    const s = await sandboxSettingsFor(ctx);
    if (s?.mode === "e2b")
      await Promise.resolve(e2bBackendFactory(s.apiKey).kill?.(row.sandboxId)).catch((e) => {
        // 已经不存在也算成功；其它失败只记日志（E2B 空闲超时兜底回收）
        console.warn(`[e2b] 删除会话时销毁沙箱 ${row.sandboxId} 失败：` + (e instanceof Error ? e.message : String(e)));
      });
    await repo(SessionSandboxes).delete({ sessionId, workspaceId: ctx.workspaceId });
  } catch (e) {
    console.warn(`[e2b] 删除会话 ${sessionId} 的沙箱失败：` + (e instanceof Error ? e.message : String(e)));
  }
}

/** 资产预览用的沙箱：与会话沙箱分开的池，空闲 PREVIEW_IDLE_MS（默认 30 分钟）没人看就销毁。 */
export const PREVIEW_IDLE_MS = Math.max(60_000, Number(process.env.PREVIEW_IDLE_MS) || 30 * 60_000);
const previewPools = new Map<string, E2bSandboxPool>();
export async function openPreviewSandbox(ctx: Context, key: string): Promise<SandboxEnv> {
  const s = await sandboxSettingsFor(ctx);
  if (!s) throw Object.assign(new Error("项目预览需要先在「工作空间设置 → 执行服务」里配置 E2B 或 Cloudflare"), { status: 400 });
  // Cloudflare / 自建执行服务：同 key 复用同一个沙箱，空闲回收由执行服务负责
  if (s.mode === "external") {
    const flat = key.replaceAll("/", "-");
    if (!isPlatformHosted(s)) return openSandboxEnv({ baseUrl: s.url, token: s.token, key: `${ctx.workspaceId}/${flat}` });
    // 平台托管：积分用完时 402（前端弹升级提示），打开后按分钟计
    await sandboxGate(ctx);
    return meterHosted(ctx, await openSandboxEnv({ baseUrl: s.url, token: s.token, key: `${ctx.workspaceId}/${flat}` }), flat);
  }
  const poolKey = `${sha(s.apiKey)}\0${s.template}`;
  let pool = previewPools.get(poolKey);
  if (!pool) {
    pool = new E2bSandboxPool(e2bBackendFactory(s.apiKey), { template: s.template, idleMs: PREVIEW_IDLE_MS });
    previewPools.set(poolKey, pool);
  }
  ensureE2bSweeper();
  return pool.acquire(`${ctx.workspaceId}/${key}`);
}
let e2bSweeper: ReturnType<typeof setInterval> | undefined;
function ensureE2bSweeper() {
  if (e2bSweeper) return;
  e2bSweeper = setInterval(() => {
    for (const pool of [...e2bPools.values(), ...previewPools.values()]) void pool.sweep().catch(() => undefined);
  }, Math.min(E2B_IDLE_MS, 60_000));
  e2bSweeper.unref();
}

/**
 * 按配置打开（或复用）这个会话的沙箱；不同步技能。服务层失败抛出。
 * 平台托管：先查积分（不够时抛 402），打开的句柄按分钟计量，meta 决定记在谁名下。
 */
export async function openSandboxFor(ctx: Context, sessionId: string, settings?: SandboxSettings, signal?: AbortSignal, meta?: SandboxMeterMeta): Promise<SandboxEnv> {
  const s = settings ?? (await sandboxSettingsFor(ctx));
  if (!s) throw Object.assign(new Error("工作空间没有配置执行服务"), { status: 400 });
  const key = `${ctx.workspaceId}/${sessionId}`;
  if (s.mode === "e2b") {
    ensureE2bSweeper();
    return e2bPoolFor(s).acquire(key);
  }
  if (!isPlatformHosted(s)) return openSandboxEnv({ baseUrl: s.url, token: s.token, key, signal });
  await sandboxGate(ctx);
  return meterHosted(ctx, await openSandboxEnv({ baseUrl: s.url, token: s.token, key, signal }), sessionId, meta);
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
  const settings = await sandboxSettingsFor(ctx);
  if (!settings) return { error: "工作空间没有配置执行服务" };
  let env: SandboxEnv;
  try {
    env = await openSandboxFor(ctx, sessionId, settings, signal, meta);
  } catch (e) {
    // 平台托管沙箱的积分检查没过（402）：只拦沙箱，运行照常进行
    if (e instanceof ApiError && e.status === 402) return { error: SANDBOX_CREDITS_OUT, creditsOut: true };
    return { error: `${settings.mode === "e2b" ? "E2B 沙箱创建失败" : "执行服务不可达或拒绝打开沙箱"}：${e instanceof Error ? e.message : String(e)}` };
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
