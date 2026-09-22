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
  resources,
  addResource,
  updateResource,
  requireEdit,
  authorize,
  ownSession,
  fail,
  type Context as StudioContext,
} from "../store";
import { skillFile } from "../skills";
import { emit, searchMemories } from "../runtime";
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
 * 记忆资源（kind: "memory"）的数据形状。跟上面的 McpConfig 是同一个理由：
 * shared/types.ts 里没有为 "memory" 这个 Kind 定义具体类型（server/store.ts 的
 * `validateResource` 用 zod 的 memorySchema 校验，但没有导出对应的 TS 类型）。这里
 * 照抄 memorySchema（server/store.ts:367-373）的五个字段，只为了让本文件的记忆工具
 * 有类型可用。
 */
export type MemoryConfig = {
  content: string;
  scope: "workspace" | "agent";
  agentId: string;
  enabled: boolean;
  source: string;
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
  /**
   * 工具名 -> "这个工具是否需要人工审批"的判定函数（Task 8b）。跟 labels 一样由
   * compileTools 边编译边写入，而不是编译完再统一算一遍——理由也一样：这里只是给
   * "要不要产出某个工具"的门控决策附带产出对应的审批判定，两者在同一处代码里天然
   * 就该一起定。
   *
   * 每个工具登记的是一个 thunk（`() => boolean`），而不是一个静态布尔值，是为了
   * 容纳后续任务里"运行时可变"的判定：
   *   - 本文件目前编译出的 load_skill/read_skill_file/四个记忆工具：登记的 thunk
   *     恒定返回 false（不需要审批），因为它们在旧架构里根本不调 perform()。
   *   - 未来的自定义工具 tool_*：登记的 thunk 应当在每次被调用时都重新
   *     `resource(ctx, tid, "tool")` 读最新的 r.data.approval 字段（该字段运行时
   *     可被编辑），而不是在 compileTools 编译的这一刻就把当时的值固化成快照——
   *     这正是 thunk 而不是布尔值的意义所在。
   *   - 未来的 MCP 工具 mcp_*、run_skill_script：登记的 thunk 恒定返回 true（照旧
   *     架构总是需要审批）。
   * 用 `toolNeedsApproval(tc, toolName)` 读取；未登记的工具名一律按"需要审批"处理
   * （安全默认值，见该函数实现）。
   */
  approvalPolicy: Map<string, () => boolean>;
  depth: number;
  chain: string[];
  mcpServers: Resource<McpConfig>[];
};

/**
 * 供 server/studio/harness.ts（不在本任务范围内，由另一份工作树上的任务接线）读取
 * `tc.approvalPolicy` 并转成可以直接传给 `createApprovalHook(ctx, agent, policy)`
 * 第三参的判定函数。未登记的工具名默认需要审批——这既是"没编译过的工具一律从严"
 * 的安全默认值，也精确对应 MCP 工具/run_skill_script 在旧架构里"总是需要审批"的
 * 语义（它们编译时会显式登记一个恒真 thunk，但即便遗漏登记，默认值本身也已经是
 * 正确答案）。
 */
export function toolNeedsApproval(
  tc: StudioToolContext,
  toolName: string,
): boolean {
  return tc.approvalPolicy.get(toolName)?.() ?? true;
}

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

/**
 * 与 runtime.ts 里 search_memory 的权限复核逐行一致：`check()` 之后单独再看一次
 * memoryEnabled 是否被实时撤销（compileTools 编译时机和 execute() 调用时机不保证
 * 是同一次读取，见文件头注释）。
 */
function checkMemoryRead(tc: StudioToolContext, context: ChordContext): AgentConfig {
  check(tc, context);
  const cfg = resource(tc.ctx, tc.agentId, "agent").data as AgentConfig;
  if (!cfg.memoryEnabled) fail(403, "记忆读取权限已撤销");
  return cfg;
}

/** 与 runtime.ts 里 remember/update_memory/forget_memory 的权限复核逐行一致：
 * memoryEnabled 和 memoryWrite 任一被撤销都报同一句"记忆写入权限已撤销"（不拆成
 * 两句话，保持与原实现完全一致的错误文案）。 */
function checkMemoryWrite(tc: StudioToolContext, context: ChordContext): AgentConfig {
  check(tc, context);
  const cfg = resource(tc.ctx, tc.agentId, "agent").data as AgentConfig;
  if (!cfg.memoryEnabled || !cfg.memoryWrite) fail(403, "记忆写入权限已撤销");
  return cfg;
}

/** 与 runtime.ts 里 memoryList() 逐行一致：只看启用中的、且属于工作空间共享或绑定在
 * 当前 agent 上的记忆。 */
function memoryList(tc: StudioToolContext): Resource<MemoryConfig>[] {
  return (resources(tc.ctx, "memory") as Resource<MemoryConfig>[]).filter(
    (m) =>
      m.data.enabled &&
      (m.data.scope === "workspace" || m.data.agentId === tc.agentId),
  );
}

/** 与 runtime.ts 里 writableMemory() 逐行一致：写权限复核 + 这条记忆确实存在 +
 * 这条记忆要么是工作空间共享的，要么就属于当前 agent（不能改别的 agent 私有的记忆）。 */
function writableMemory(
  tc: StudioToolContext,
  context: ChordContext,
  id: string,
): Resource<MemoryConfig> {
  checkMemoryWrite(tc, context);
  const m = resource(tc.ctx, id, "memory") as Resource<MemoryConfig>;
  if (m.data.scope !== "workspace" && m.data.agentId !== tc.agentId)
    fail(403, "该记忆不属于此 Agent");
  return m;
}

const loadSkillParams = Type.Object({ name: Type.String() });
const readSkillFileParams = Type.Object({
  name: Type.String(),
  path: Type.String(),
});
const searchMemoryParams = Type.Object({ query: Type.String() });
// title 与 runtime.ts:880 原版一致地保持必填（最长 80 字）：本期是"行为等价迁移"，
// 放宽成 Optional 曾经是一处未经要求的契约漂移（复审已指出并要求改回）——中文场景
// 下用 content.slice(0, 80) 兜底标题极易在词中间硬切出没有语义边界的字符串，且一旦
// 模型发现可以不传，大概率就不会再费心想标题，标题质量会整体下降。
const rememberParams = Type.Object({
  title: Type.String({ maxLength: 80 }),
  content: Type.String({ maxLength: 4000 }),
});
const updateMemoryParams = Type.Object({
  id: Type.String(),
  title: Type.Optional(Type.String({ maxLength: 80 })),
  content: Type.Optional(Type.String({ maxLength: 4000 })),
});
const forgetMemoryParams = Type.Object({ id: Type.String() });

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
    // 旧架构里 load_skill 根本不调 perform()，天然不需要审批（见任务交底表格）。
    tc.approvalPolicy.set("load_skill", () => false);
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
    tc.approvalPolicy.set("read_skill_file", () => false);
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

  // Task 8：记忆工具同样按 AgentConfig 的开关在编译期门控，而不是只在 execute() 里
  // 拒绝——Agent 关闭记忆时，模型的工具列表里根本不该出现 search_memory，跟 runtime.ts
  // 原本 `if (cfg.memoryEnabled) { tool("search_memory", ...) }` 的行为一致。
  // 这里对 tc 的第二次读取（tc.skills.length 是给技能工具用的门控）——两个门控各自
  // 独立判断"要不要编译出某个工具"，仍然符合文件头注释第 1 条：execute() 内部一律
  // 只读运行时传入的 toolContext，不读这里算出的 memoryCfg。
  const memoryCfg = resource(tc.ctx, tc.agentId, "agent").data as AgentConfig;

  if (memoryCfg.memoryEnabled) {
    tc.labels.set("search_memory", "检索记忆");
    // 四个记忆工具同理：旧架构里全部不调 perform()，天然不需要审批。
    tc.approvalPolicy.set("search_memory", () => false);
    const searchMemory: AgentHarnessTool<
      StudioToolContext,
      typeof searchMemoryParams,
      Record<string, never>
    > = {
      name: "search_memory",
      label: "检索记忆",
      description:
        "按关键词检索当前工作空间和 Agent 的有效记忆。可以一次给多个关键词，用空格分隔，命中越多排越前；query 留空则列出全部记忆。",
      parameters: searchMemoryParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        checkMemoryRead(toolContext, context);
        return textResult(
          searchMemories(memoryList(toolContext), params.query).map((m) => ({
            id: m.id,
            name: m.name,
            content: m.data.content,
          })),
        );
      },
    };
    tools.push(searchMemory);
  }

  if (memoryCfg.memoryEnabled && memoryCfg.memoryWrite) {
    tc.labels.set("remember", "保存记忆");
    tc.labels.set("update_memory", "更新记忆");
    tc.labels.set("forget_memory", "停用记忆");
    tc.approvalPolicy.set("remember", () => false);
    tc.approvalPolicy.set("update_memory", () => false);
    tc.approvalPolicy.set("forget_memory", () => false);

    // 幂等性说明（invocation.getMemo/setMemo 没有在这三个写工具里使用，理由写在
    // Task 8 报告里）：remember 按标题去重做 upsert、update_memory/forget_memory
    // 都是按 id 的定向 UPDATE——三者都是"以同样的参数重放，落地状态不变"的操作，
    // 不需要额外一层"是否已经执行过"的备忘录来防重复。
    const remember: AgentHarnessTool<
      StudioToolContext,
      typeof rememberParams,
      Record<string, never>
    > = {
      name: "remember",
      label: "保存记忆",
      description:
        "保存用户明确要求记住的长期业务事实。不得保存密钥或凭证，不能根据推测创建事实。",
      parameters: rememberParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        checkMemoryWrite(toolContext, context);
        const title = params.title;
        const existing = memoryList(toolContext).find((x) => x.name === title);
        if (existing) {
          updateResource(toolContext.ctx, existing.id, title, {
            ...existing.data,
            content: params.content,
            enabled: true,
          });
          emit(toolContext.ctx, toolContext.runId, "memory_saved", {
            id: existing.id,
            name: title,
            updated: true,
          });
          return textResult({ saved: true, updated: true, id: existing.id });
        }
        const m = addResource(toolContext.ctx, "memory", title, {
          content: params.content,
          scope: "agent",
          agentId: toolContext.agentId,
          enabled: true,
          source: "agent",
        });
        emit(toolContext.ctx, toolContext.runId, "memory_saved", {
          id: m.id,
          name: m.name,
        });
        return textResult({ saved: true, id: m.id });
      },
    };
    tools.push(remember);

    const updateMemory: AgentHarnessTool<
      StudioToolContext,
      typeof updateMemoryParams,
      Record<string, never>
    > = {
      name: "update_memory",
      label: "更新记忆",
      description:
        "修正一条已有记忆的标题或内容。事实发生变化时用它改写，不要再写一条新的。",
      parameters: updateMemoryParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        const m = writableMemory(toolContext, context, params.id);
        const name = params.title || m.name;
        updateResource(toolContext.ctx, m.id, name, {
          ...m.data,
          content: params.content ?? m.data.content,
        });
        emit(toolContext.ctx, toolContext.runId, "memory_saved", {
          id: m.id,
          name,
          updated: true,
        });
        return textResult({ updated: true, id: m.id, name });
      },
    };
    tools.push(updateMemory);

    const forgetMemory: AgentHarnessTool<
      StudioToolContext,
      typeof forgetMemoryParams,
      Record<string, never>
    > = {
      name: "forget_memory",
      label: "停用记忆",
      description:
        "把一条不再成立的记忆停用。记录会保留但不再注入提示词，也不会被检索到。",
      parameters: forgetMemoryParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        const m = writableMemory(toolContext, context, params.id);
        updateResource(toolContext.ctx, m.id, m.name, {
          ...m.data,
          enabled: false,
        });
        emit(toolContext.ctx, toolContext.runId, "memory_forgotten", {
          id: m.id,
          name: m.name,
        });
        return textResult({ forgotten: true, id: m.id });
      },
    };
    tools.push(forgetMemory);
  }

  return tools;
}
