// 沙箱工具接线（spec §4 Phase 9）：按会话打开平台执行服务的沙箱、把绑定的技能包同步进去（技能表按同步进去的
// 资源直接拼，filePath 是沙箱里的真实路径），并把 pi-durable 原生的 bash / read / write / edit
// （@earendil-works/pi-durable/tools）登记成 Kumi 工具（审批策略见 sandboxNeedsApproval）。
// durable 运行里 toDurableTool 直接用原生注册、只把 api.env 换成本会话的沙箱（server/engine/durable/tools.ts）。
//
// 执行服务只有一种：平台托管（sandbox/cloudflare-executor 桥接 Worker，地址与 token 在服务端 env，
// server/engine/cloudflare-platform.ts）。所有工作空间继承，工作空间没有任何执行服务设置。
//
// 安全边界：Kumi 主进程只发 HTTP 请求给执行服务（safeFetch），模型给出的命令从不在宿主机上执行；
// 沙箱 key 是 `workspaceId/sessionId`，租户之间、会话之间互不可见。沙箱里拿不到任何平台或租户凭据（docs/SANDBOX.md）。
import { BACKGROUND_CONTEXT, type ChordContext, type KumiTool, type AgentToolResult, type Skill } from "./agent-types.ts";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { executeNativeTool } from "./durable/tools";
import { ApiError, fail, resource, type Context } from "../store";
import { canStart } from "../billing/credits";
import { sandboxMeter } from "../billing/sandbox-meter";
import { skillFile } from "../skills";
import { SANDBOX_SKILL_HINT, skillMetadata } from "./skills-resources";
import { captureExec, openSandboxEnv } from "./sandbox-env";
import { keepaliveSandbox, type KeepaliveResult } from "./sandbox-keepalive";
import { sessionApprovalMode } from "./approval-mode";
import { buildGrantCovers, systemInstallCommand } from "./build-modes";
import { platformCloudflareSandbox, type PlatformSandbox } from "./cloudflare-platform";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";
import { unmaskInText, unmaskWith } from "../../shared/pii-text";
import type { ToolContext } from "./tools";

/** 沙箱里技能包所在的目录（相对沙箱 cwd）。 */
export const SANDBOX_SKILLS_DIR = "skills";

/** 技能已同步进沙箱时的读取方式（三种语言见 server/engine/skills-resources.ts） */
export { SANDBOX_SKILL_HINT };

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
  exposePort?(port: number, context?: ChordContext): Promise<string | undefined>;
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
  if (!s) fail(400, "平台还没有开通执行服务，暂时不能运行项目预览，请联系平台管理员");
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

/** 续期句柄的计量（keepaliveSessionSandbox）：每个会话一个，alive 时算一次操作（容器因此再醒 10 分钟，与执行器一致） */
const keepaliveMeters = new Map<string, { ping(): void; close(): Promise<void> }>();

/**
 * 续期这个会话的沙箱（预览心跳，server/engine/sandbox-keepalive.ts）：容器在跑 → alive（按醒着的分钟计量，与打开句柄同一规则）；
 * 已回收 → gone（不新建容器）；执行服务是旧版、不支持续期 → unsupported（调用方退回旧探测）。先查积分（不够抛 402）。
 */
export async function keepaliveSessionSandbox(ctx: Context, sessionId: string): Promise<KeepaliveResult> {
  const s = platformSandbox();
  if (!s) throw Object.assign(new Error(SANDBOX_NOT_ENABLED), { status: 400 });
  await sandboxGate(ctx);
  const r = await keepaliveSandbox({ baseUrl: s.url, token: s.token, key: `${ctx.workspaceId}/${sessionId}` });
  const k = `${ctx.workspaceId}\0${sessionId}`;
  if (r === "alive") {
    let m = keepaliveMeters.get(k);
    if (!m) {
      if (keepaliveMeters.size >= 1000) {
        const [oldKey, old] = keepaliveMeters.entries().next().value!;
        keepaliveMeters.delete(oldKey);
        void old.close();
      }
      m = metered(ctx, { ping() {}, async close() {} }, sessionId);
      keepaliveMeters.set(k, m);
    }
    m.ping();
  } else if (r === "gone") {
    const m = keepaliveMeters.get(k);
    keepaliveMeters.delete(k);
    await m?.close();
  }
  return r;
}

export type SandboxSetup = { env: SandboxEnv; skills: Skill[]; skillsDir: string };

/**
 * 打开这个会话的沙箱、同步技能包，按同步进去的技能拼技能表（filePath = 沙箱里的 SKILL.md）。任何一步失败都返回
 * { error }（运行照常进行，只是沙箱工具会以 isError 结果告诉模型沙箱不可用）。SKILL.md 没写进去的技能不进技能表，
 * 由 mergeSkillLists 退回资源里的虚拟位置。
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
  const loaded: Skill[] = [];
  for (const s of skills) {
    let skillMd = false;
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
      else if (f.path === "SKILL.md") skillMd = true;
    }
    if (skillMd) loaded.push(sandboxSkill(s, skillsDir));
  }
  return { env, skills: loaded, skillsDir };
}

/** 同步进沙箱的技能：元数据与正文取资源（导入时已解析好），位置是沙箱里的 SKILL.md */
function sandboxSkill(s: Resource<SkillConfig>, skillsDir: string): Skill {
  const fm = s.data.frontmatter ?? {};
  return {
    ...skillMetadata(s),
    content: s.data.body ?? "",
    filePath: `${skillsDir}/${s.name}/SKILL.md`,
    ...(fm["disable-model-invocation"] === true ? { disableModelInvocation: true } : {}),
  };
}

/** 两份技能表按名字合并：沙箱里加载到的（真实 filePath）优先，其余沿用资源里的。 */
export function mergeSkillLists(sandbox: Skill[] | undefined, fallback: Skill[]): Skill[] {
  if (!sandbox?.length) return fallback;
  const seen = new Set(sandbox.map((s) => s.name));
  return [...sandbox, ...fallback.filter((s) => !seen.has(s.name))];
}

type SandboxTool = KumiTool<ToolContext>;

const SANDBOX_TOOL_LABELS: Record<string, string> = { bash: "执行命令", read: "读取文件", write: "写入文件", edit: "编辑文件" };
/**
 * bash 说明末尾补一句：执行环境里没有业务数据和别的工具的结果（真实复测 r14：问「有花费但零转化的活动」时模型跑了 `echo check`，
 * 默认确认方式下弹出「执行命令」确认卡；它想拿 bash 拼两次取数的结果，可那些结果根本不在沙箱里）。给模型看的说明用英文
 */
// i18n-ignore：给模型看的工具说明
export const BASH_NOT_DATA = " The environment does not contain the results of other tools (metrics, objects, query results): fetch, filter, rank and combine those with the data tools, not here, and do not run commands just to test the environment.";

/** 打开 Agent 的「沙箱里的操作也要确认」（sandboxConfirm）时才要确认的工具；read 始终免确认 */
const CONFIRMABLE = new Set(["bash", "write", "edit"]);

/**
 * 沙箱工具要不要确认（K-08）：它们只作用于隔离的沙箱，默认免确认；Agent 打开 sandboxConfirm 才逐次确认。
 * 会话的确认方式（server/engine/approval-mode.ts）优先于 Agent 的设置。
 * 每次调用都读 Agent 最新配置（运行中改了设置，下一次调用就生效）；读不到 Agent 时按要确认处理。
 * 中断重试守卫排在这个判定之前（server/engine/approval.ts）：结果未知的同参数重调仍然先问人，Solo 下直接拒绝。
 */
export async function sandboxNeedsApproval(tc: Pick<ToolContext, "ctx" | "agentId" | "sessionId"> & { runId?: string }, name: string, args?: unknown): Promise<boolean> {
  if (!CONFIRMABLE.has(name)) return false;
  // 会话设置了确认方式就以它为准：逐次确认（ask）要问；沙箱内自动、全自动 Solo 不问（Kumi 会话总有值，按「权限与执行」收紧）
  const mode = await sessionApprovalMode(tc.ctx.workspaceId, tc.sessionId, tc.runId);
  // 「这次搭建里不再询问构建命令」（走查 s4b，server/engine/build-modes.ts）：发起人在这次应用搭建里勾过，构建类调用不再问
  if (mode === "ask") return !(await buildGrantCovers(tc.ctx.workspaceId, tc.sessionId, tc.ctx.userId, name, args).catch(() => false));
  if (mode) return false;
  try {
    return ((await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig).sandboxConfirm === true;
  } catch {
    return true;
  }
}

/** 沙箱没开起来时给模型的话（工具结果 isError） */
function sandboxUnavailable(tc: Pick<ToolContext, "sandboxError">, name: string): string {
  // 第一句是固定人话（步骤行显示它）；原始报错不写进来（只在日志里，稳定性反馈 I11）
  return tc.sandboxError ?? "执行环境暂时打不开，这一步没有执行。本次运行无法使用 " + name + " 工具。";
}

/** 这次调用要用的沙箱：后台打开的沙箱先等它就绪（含附件同步）；没开起来返回给模型的错误文字 */
async function sandboxFor(tc: ToolContext, name: string): Promise<ExecutionEnv | { error: string }> {
  if (tc.sandboxReady) await tc.sandboxReady;
  if (tc.env) return tc.env;
  // 模型真的要用沙箱、它没打开：会话里提醒一次（打开失败本身不提醒，server/engine/wiring.ts）
  tc.onSandboxMissing?.();
  return { error: sandboxUnavailable(tc, name) };
}

/**
 * pi-durable 原生四件套 → Kumi 工具：durable 运行里 toDurableTool 用原生注册（durable.registration），只把 api.env
 * 换成 durable.env(tc) 给的沙箱；沙箱缺失时返回 isError 结果而不是抛错。execute 是不经 Harness 的直接执行
 * （单测、非 durable 调用方），结果形状与 Harness 落盘的一致：输出 + <harness> 诊断，工具抛错转成 isError。
 */
export function createSandboxTools(tc: ToolContext): SandboxTool[] {
  const natives = [createBashTool(), createReadTool(), createWriteTool(), maskAwareEditTool()];
  return natives.map((native) => {
    const name = native.name;
    tc.labels.set(name, SANDBOX_TOOL_LABELS[name] ?? name);
    tc.approvalPolicy.set(name, (args) => sandboxNeedsApproval(tc, name, args));
    // 系统级安装 / 提权（apt-get、sudo、npm -g……）：「以后自动执行」、搭建授权、Solo 都不放行（复测 P1-6）
    if (name === "bash")
      (tc.forced ??= new Map()).set(name, async (args: unknown) => (systemInstallCommand(String((args as { command?: unknown } | null)?.command ?? "")) ? "系统级安装每次都要确认" : null));
    (tc.idempotent ??= new Map()).set(name, name === "read");
    const tool: SandboxTool = {
      name,
      label: SANDBOX_TOOL_LABELS[name] ?? name,
      description: name === "bash" ? native.description + BASH_NOT_DATA : native.description,
      parameters: native.parameters,
      ...(native.executionMode ? { executionMode: native.executionMode } : {}),
      durable: { registration: native, env: (toolContext) => sandboxFor(toolContext as ToolContext, name) },
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        const env = await sandboxFor(toolContext, name);
        if ("error" in env) return errorResult(env.error);
        return executeNativeTool(native, params, env, context);
      },
    };
    return tool;
  });
}

type EditArgs = { path: string; edits: { oldText: string; newText: string }[] };

/**
 * 原生 edit 的同名包装（遗留 a）：沙箱 read / bash 给模型的输出把手机号、邮箱、身份证号打了码
 * （server/engine/durable/external.ts），模型照着读到的行写 oldText 会对不上原文。这里在原生 edit 匹配之前，
 * 把原文里对不上的、带打码段的 oldText 换成它在原文里唯一对应的那一段（shared/pii-text.ts unmaskInText），
 * newText 里同样的打码段换回原值；其余照原生 edit 处理。
 * 取舍：原值只在服务端这次替换里用，模型拿到的仍只有打码后的内容（edit 结果的 diff 也在 afterTool 打码）；
 * 不选「只对外部数据附件打码」——沙箱里由附件派生出来的文件（清洗、导出）同样带个人信息，按来源判断会漏。
 * 打码段对上不止一处时不猜，报错让模型多带上下文。
 */
export function maskAwareEditTool(): ReturnType<typeof createEditTool> {
  const native = createEditTool();
  return {
    ...native,
    async execute(args, api, context) {
      const fixed = await unmaskEditArgs(args as EditArgs, api.env as ExecutionEnv | undefined, context);
      if (typeof fixed === "string") throw new Error(fixed);
      return native.execute(fixed as typeof args, api, context);
    },
  };
}

async function unmaskEditArgs(args: EditArgs, env: ExecutionEnv | undefined, context: ChordContext): Promise<EditArgs | string> {
  if (!env || !Array.isArray(args?.edits) || !args.edits.some((e) => typeof e?.oldText === "string" && e.oldText.includes("***"))) return args;
  const abs = await env.absolutePath(String(args.path ?? "").replace(/^@/, ""), context);
  if (!abs.ok) return args;
  const read = await env.readTextFile(abs.value, context);
  if (!read.ok) return args;
  const content = read.value.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  let changed = false;
  const edits: EditArgs["edits"] = [];
  for (const e of args.edits) {
    const oldText = String(e.oldText ?? "").replace(/\r\n/g, "\n");
    if (!oldText.includes("***") || content.includes(oldText)) {
      edits.push(e);
      continue;
    }
    const m = unmaskInText(content, oldText);
    if (m === "ambiguous") return `${args.path} 里有不止一处和 oldText 对得上（其中的 *** 是打码后的内容），无法确定改哪一处：请在 oldText 里多带几行上下文。`;
    if (!m) {
      edits.push(e);
      continue;
    }
    const newText = unmaskWith(String(e.newText ?? ""), m.values);
    if (newText === null) return `newText 里的打码内容（***）在 oldText 对应的原文里对应了不同的值，无法还原：请把这几处分成多个 edit，或不改动打码的部分。`;
    edits.push({ oldText: m.original, newText });
    changed = true;
  }
  return changed ? { ...args, edits } : args;
}

function errorResult(message: string): AgentToolResult<any> {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** run_skill_script 的沙箱实现：技能包写进沙箱一次性目录，按扩展名选解释器执行。返回给模型的是 JSON 文本。 */
export async function runSkillScriptInEnv(
  env: SandboxEnv,
  o: { skill: string; files: { path: string; bytes: Uint8Array }[]; scriptPath: string; args: string[]; executionId: string; timeoutSeconds?: number; env?: Record<string, string> },
  context: ChordContext,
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
  const r = await captureExec(
    env,
    cmd,
    // 没给就用沙箱 exec 统一的默认超时（env.exec 内部换算并夹到上限）
    // env：这个技能声明且已设置的环境变量（server/skill-env.ts），只给这一次执行；SKILL_NAME 由平台定，不被覆盖
    { cwd: dir, env: { ...(o.env ?? {}), SKILL_NAME: o.skill }, ...(o.timeoutSeconds ? { timeout: o.timeoutSeconds } : {}), maxBytes: 120_000, maxLines: 4000 },
    context,
  );
  if (!r.ok) throw new Error(`脚本执行失败：${r.error.message}`);
  return { exitCode: r.value.exitCode, output: r.value.output, truncated: r.value.truncated };
}

function interpreterFor(path: string): string[] | undefined {
  if (path.endsWith(".py")) return ["python3"];
  if (path.endsWith(".mjs") || path.endsWith(".js")) return ["node"];
  if (path.endsWith(".ts")) return ["npx", "-y", "tsx"];
  if (path.endsWith(".sh")) return ["bash"];
  return undefined;
}
