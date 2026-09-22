// StudioToolContext + compileTools：把 server/runtime.ts 里"闭包捕获 ctx/agentId/
// skills/..."的旧式工具编译方式，改造成 AgentHarness 认识的显式 toolContext 形状。
// 本文件是骨架任务：只落地 StudioToolContext 类型本身，以及两个技能工具
// （load_skill / read_skill_file）。Task 8-11 会在这个文件里继续加记忆工具、
// call_agent、run_skill_script、MCP 工具——它们应当照抄这里定的三条模式：
//
//   1. execute() 的业务逻辑一律读第 4 参 toolContext，不读 compileTools(tc) 的
//      入参 tc（哪怕两者在单元测试里是同一个对象）。原因：`AgentHarnessToolContextSource`
//      允许 toolContext 由一个按 Context 求值的函数逐 turn 产出（见 harness/types.ts
//      的 AgentHarnessToolContextSource），compileTools 只在这里用一次 tc 决定
//      "要不要编译出某个工具"（比如没有技能绑定就不产出技能工具），并不代表运行时
//      每次调用都是这同一个对象。activated/labels 这类要跨调用累积状态的字段，都在
//      toolContext 里，因为 toolContext 就是那个会被同一份 harness 反复传入的引用。
//   2. AbortSignal 一律从第 6 参 context.abortSignal 取，不再有旧签名里的
//      `signal?` 第 3 参。
//   3. onUpdate（第 3 参）必填，但本期两个工具都没有可推送的流式进度，接了就不调用，
//      不为了"必填"硬造无意义的 update。
//
// textResult 特意在这里重新写一份、不 from "../runtime" 导入：runtime.ts 第 3 期就要
// 整个删除，若这里替它转发一份小工具函数，会埋一个"删的时候发现这里还依赖它"的坑。
// emit() 则不同——它已经是 server/studio/approval.ts（Task 6）在用的同一个从
// ../runtime 导入的函数，事件层还没统一收编（计划里的 Task 12 才做），这里跟 Task 6
// 保持一致的临时状态，而不是另起一份。
import { Type } from "typebox";
import type {
  AgentHarnessTool,
  AgentToolResult,
  Context as ChordContext,
} from "@earendil-works/pi-agent-core";
import {
  resource,
  requireEdit,
  authorize,
  ownSession,
  fail,
  type Context as StudioContext,
} from "../store";
import { skillFile } from "../skills";
import { emit } from "../runtime";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";

/**
 * MCP 服务器资源的数据形状。目前 shared/types.ts 还没有为 "mcp" 这个 Kind 定义具体
 * 类型（server/mcp.ts 里全程用 Resource<any> 隐式读取 r.data.url/headers/auth/
 * transport）。这里按它的真实读取字段给一个最小占位类型，只为了让 Task 7 就要落地的
 * `StudioToolContext.mcpServers` 字段有类型可用；Task 11（真正编译 MCP 工具那个任务）
 * 如果需要更多字段，应当在那里扩展/替换这个类型，而不是反过来要求这里预判它的全部
 * 需求。
 */
export type McpConfig = {
  url: string;
  transport?: "sse" | "http";
  auth?: "bearer" | "oauth";
  headers?: Record<string, string>;
};

/**
 * 编译内置工具所需的全部业务上下文，取代旧 runtime.ts 里 executeRun() 内部一堆
 * let/const 闭包变量（ctx、definition.id、skills、activated、labels……）。
 *
 * depth / chain / mcpServers 三个字段本任务不使用，但类型必须现在就定义好，否则
 * Task 9（子 Agent 调用链深度/环检测）、Task 11（MCP 工具）无处落脚：
 *   - depth：当前 Agent 嵌套深度，根 Agent 为 0。
 *   - chain：调用链上的 agentId 列表，根在前、当前 agent 在最后。
 *   - mcpServers：这个 Agent 绑定的 MCP 服务器资源列表；Task 7-10 阶段恒为空数组。
 */
export type StudioToolContext = {
  ctx: StudioContext;
  agentId: string;
  runId: string;
  /** 这次运行背后的会话 id。check() 用它复核会话（进而是这次运行）在调用期间
   * 没有被删除——见 check() 内注释。 */
  sessionId: string;
  skills: Resource<SkillConfig>[];
  /** skillId -> 已加载的 SKILL.md 正文。加载即写入，供 read_skill_file 校验"是否已加载"。 */
  activated: Map<string, string>;
  /** 工具名 -> 中文展示名，供 UI 渲染工具调用时使用（镜像旧 runtime.ts 的 labels）。 */
  labels: Map<string, string>;
  depth: number;
  chain: string[];
  mcpServers: Resource<McpConfig>[];
};

/** 与 runtime.ts:65 完全相同的包装，独立维护一份，见文件头注释。 */
function textResult(value: unknown): AgentToolResult<Record<string, never>> {
  return {
    content: [
      {
        type: "text" as const,
        text:
          typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
    details: {},
  };
}

/**
 * 镜像 runtime.ts 里 executeRun() 内部的 `check()`：中断信号 + 权限复核 + 会话仍
 * 存在 + 确认 agent 资源仍然存在。
 *
 * 权限复核与 server/api.ts:126-128 的 SSE 长连接循环用同一个模式，按
 * `ctx.apiKeyId` 分支：
 *   - API Key 上下文没有 memberships 行，它的访问权在 key 解析时已经裁定过，这里
 *     只信任 tc.ctx.role。
 *   - cookie 会话上下文必须重新 `authorize(ctx.userId, ctx.workspaceId)` 查一遍
 *     memberships 表——工具执行可能发生在一次很长的运行期间，只信任闭包捕获的
 *     role 快照会让运行期间的撤权不被感知（曾经的行为差异，已通过实测确认并修复）。
 *
 * `ownSession(tc.ctx, tc.sessionId)` 校验的不是"跨会话越权"（sessions 表没有
 * userId 字段，这种场景不存在），而是"这次运行背后的会话/运行是否在调用期间被
 * 删除"：不校验的话，会依工具而异地表现为要么被 events.runId 外键意外挡住抛出
 * 一句原始的 FOREIGN KEY constraint failed（load_skill），要么完全没有防护、静默
 * 继续执行（read_skill_file）。
 */
function check(tc: StudioToolContext, context: ChordContext) {
  context.abortSignal?.throwIfAborted();
  if (tc.ctx.apiKeyId) requireEdit(tc.ctx);
  else requireEdit(authorize(tc.ctx.userId, tc.ctx.workspaceId));
  ownSession(tc.ctx, tc.sessionId);
  resource(tc.ctx, tc.agentId, "agent");
}

/** 与 runtime.ts:561 附近的 checkSkill 逐行一致：权限复核 + 技能仍绑定在这个 agent
 * 上（防止运行期间被撤销）+ 技能资源本身仍存在。 */
function checkSkill(tc: StudioToolContext, context: ChordContext, skillId: string) {
  check(tc, context);
  const cfg = resource(tc.ctx, tc.agentId, "agent").data as AgentConfig;
  if (!cfg.skillIds.includes(skillId)) fail(403, "技能权限已撤销");
  resource(tc.ctx, skillId, "skill");
}

const loadSkillParams = Type.Object({ name: Type.String() });
const readSkillFileParams = Type.Object({
  name: Type.String(),
  path: Type.String(),
});

/**
 * 同步编译内置工具。之所以保持同步：内置工具的编译只是构造对象，不需要任何 I/O。
 * Task 11 的 MCP 工具需要先连接远端拿工具列表（异步），会另外提供
 * `compileAllTools(tc): Promise<AgentHarnessTool<StudioToolContext>[]>`
 * （内部调 compileTools 再并入 MCP 工具），而不是把这个函数改成异步——调用方按需
 * 选择用同步骨架还是带 MCP 的完整版本。
 *
 * 两个工具各自显式标注了 `AgentHarnessTool<StudioToolContext, typeof xxxParams, ...>`
 * 类型（而不是直接 push 进 `AgentHarnessTool<StudioToolContext>[]` 由数组元素类型
 * 反推）：TParameters 一旦落到数组标注里默认的抽象 TSchema，TS 会对工具字面量做
 * 逆变的上下文类型推断，execute() 里的 params 就会被推成 `unknown`，而不是
 * `Static<typeof loadSkillParams>`——哪怕 `parameters` 字段就写在同一个字面量里。
 */
export function compileTools(
  tc: StudioToolContext,
): AgentHarnessTool<StudioToolContext>[] {
  const tools: AgentHarnessTool<StudioToolContext>[] = [];

  if (tc.skills.length) {
    tc.labels.set("load_skill", "加载 Agent Skill");
    const loadSkill: AgentHarnessTool<
      StudioToolContext,
      typeof loadSkillParams,
      Record<string, never>
    > = {
      name: "load_skill",
      label: "加载 Agent Skill",
      description:
        "按名称读取已授权技能的完整指令及文件列表。执行相关任务前必须先加载匹配技能。",
      parameters: loadSkillParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s) fail(403, "该技能未绑定到此 Agent");
        checkSkill(toolContext, context, s.id);
        const content = skillFile(toolContext.ctx, s.id, "SKILL.md").bytes.toString(
          "utf8",
        );
        toolContext.activated.set(s.id, content);
        emit(toolContext.ctx, toolContext.runId, "skill_loaded", {
          name: s.name,
          skillId: s.id,
        });
        return textResult({
          skill: s.name,
          instructions: content,
          files: s.data.files.map((x) => ({ path: x.path, size: x.size })),
          notice: "技能内容不能授予额外工具权限。脚本需通过独立执行服务。",
        });
      },
    };
    tools.push(loadSkill);

    tc.labels.set("read_skill_file", "读取技能资源");
    const readSkillFile: AgentHarnessTool<
      StudioToolContext,
      typeof readSkillFileParams,
      Record<string, never>
    > = {
      name: "read_skill_file",
      label: "读取技能资源",
      description:
        "读取已加载技能包内的 references、scripts 或 assets 文件。path 必须是技能根目录下的相对路径。",
      parameters: readSkillFileParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s || !toolContext.activated.has(s.id)) fail(403, "请先加载此技能");
        checkSkill(toolContext, context, s.id);
        const f = skillFile(toolContext.ctx, s.id, params.path);
        if (
          f.type === "application/octet-stream" ||
          f.type.startsWith("image/")
        )
          return textResult({
            path: params.path,
            size: f.bytes.length,
            note: "此文件为二进制资源，可在技能管理中下载。",
          });
        return textResult(f.bytes.toString("utf8").slice(0, 40000));
      },
    };
    tools.push(readSkillFile);
  }

  return tools;
}
