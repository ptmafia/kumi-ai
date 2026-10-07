// 集成构建助手（docs/superpowers/specs/2026-10-07-integrations-design.md §5「用 AI 新建集成」）：
// 开了「允许创建系统集成」（integrationCreator）的 Agent，每个工作空间一个，第一次用时自动建，id 记在工作空间设置 integrationBuilder.agentId。
// 做法与应用构建助手一致（server/studio/apps/creation.ts ensureBuilderAgent）：锁工作空间行，并发只建一个；
// 模型用工作空间第一个模型连接，没有就是演示模型（之后有了模型连接时自动换上）。
import { repo } from "../db/data-source.ts";
import { Workspaces } from "../db/entities.ts";
import { addResource, agentSchema, parse, requireEdit, resource, resources, transaction, updateResource, type Context } from "../store";
import { lockTree } from "../assets/paths";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { AgentConfig, Resource } from "../../shared/types.ts";

/** 助手的名称、说明、提示词、开场问题（中文是键，按发起人的语言写入） */
export const ASSISTANT_NAME = msg("集成构建助手");
const ASSISTANT_DESCRIPTION = msg("把外部平台接进来做成系统集成，并接着完善已有集成");
const ASSISTANT_PROMPT = msg(
  "你是「集成构建助手」：帮团队把外部平台（Google、Meta、Slack、GitHub、Notion 等）接进 Studio，做成系统集成，之后也负责加动作、改参数。\n- 按内置技能 integration-creator 的流程做：弄清要做的事 → 查官方文档 → 用 save_integration 起草 → 请用户在界面里连接 → 用 test_integration 逐个试调 → 标记可用 → 说明怎么给 Agent 或应用用。\n- 绝不在对话里要密钥。用户贴了密钥：不要复述，提醒他到平台上作废、重新生成，再到集成页面里填。\n- 接着完善已有集成时，先用 get_integration 读出当前定义，在它的基础上改。\n- 写操作试调前先说清楚会在平台上做什么，用户同意再调。\n- 用用户使用的语言回复。",
);
const ASSISTANT_STARTERS = [
  msg("连接 Google Sheets，读取和写入表格"),
  msg("接入 Meta 广告报表，按天看花费和点击"),
  msg("让 Agent 能往 Slack 频道发消息"),
  msg("给已有的系统集成加一个动作"),
];

const assistantIdOf = (settings: string | null | undefined): string | null => {
  try {
    return JSON.parse(settings || "{}").integrationBuilder?.agentId || null;
  } catch {
    return null;
  }
};

/**
 * 返回集成构建助手的 Agent id，没有（或已被删、调用者看不到）就新建一个。要编辑者以上（建 Agent 的权限）。
 * 已有的助手只在还用着演示模型、而工作空间已经有模型连接时换上第一个模型连接，其余配置不动（用户可能改过）。
 */
export async function ensureIntegrationAssistant(ctx: Context, locale: Locale): Promise<string> {
  requireEdit(ctx);
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    const settings = row?.settings ?? "{}";
    const first = (await resources(ctx, "provider"))[0] as Resource | undefined;
    const existingId = assistantIdOf(settings);
    if (existingId) {
      const a = await resource(ctx, existingId, "agent").catch(() => null);
      if (a) {
        const cfg = a.data as AgentConfig;
        if (cfg.providerId === "demo" && first)
          await updateResource(ctx, a.id, a.name, { ...cfg, providerId: first.id, model: (first.data as { model?: string }).model ?? "" }).catch(() => undefined);
        return a.id;
      }
    }
    const data = parse(agentSchema, {
      description: translate(locale, ASSISTANT_DESCRIPTION),
      prompt: translate(locale, ASSISTANT_PROMPT),
      color: "teal",
      providerId: first?.id ?? "demo",
      model: (first?.data as { model?: string } | undefined)?.model ?? "",
      integrationCreator: true,
      // 有执行服务时可以用 curl 查公开文档（bash 每次都要确认）；没配执行服务时这个开关不起作用
      sandboxTools: true,
      artifactEnabled: false,
      memoryEnabled: false,
      starters: ASSISTANT_STARTERS.map((s) => translate(locale, s)),
      maxTurns: 60,
      maxTokens: 16000,
      timeoutSeconds: 1800,
      status: "ready",
    });
    const a = await addResource(ctx, "agent", translate(locale, ASSISTANT_NAME), data);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(settings || "{}");
    } catch {
      parsed = {};
    }
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...parsed, integrationBuilder: { agentId: a.id } }) });
    return a.id;
  });
}
