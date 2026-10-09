// 集成构建助手（docs/superpowers/specs/2026-10-07-integrations-design.md §5「用 AI 新建集成」）：
// 开了「允许创建系统集成」（integrationCreator）的 Agent，每个工作空间一个，第一次用时自动建，id 记在工作空间设置 integrationBuilder.agentId。
// 做法与应用构建助手一致（server/engine/apps/creation.ts ensureBuilderAgent）：锁工作空间行，并发只建一个；
// 模型用工作空间默认模型（server/default-model.ts），没有就是演示模型（之后有了模型连接时自动换上）。
import { repo } from "../db/data-source.ts";
import { Workspaces } from "../db/entities.ts";
import { addResource, agentSchema, parse, requireEdit, resource, transaction, updateResource, type Context } from "../store";
import { lockTree } from "../assets/paths";
import { workspaceDefaultProvider } from "../default-model.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { AgentConfig } from "../../shared/types.ts";

/** 助手的名称、说明、提示词、开场问题（中文是键，按发起人的语言写入） */
export const ASSISTANT_NAME = msg("集成构建助手");
const ASSISTANT_DESCRIPTION = msg("把外部平台接进来做成系统集成，并接着完善已有集成");
const ASSISTANT_PROMPT = msg(
  "你是「集成构建助手」：帮团队把外部平台（Google、Meta、Slack、GitHub、Notion 等）接进 Kumi，做成系统集成，之后也负责加动作、改参数。\n- 按内置技能 integration-creator 做。\n- 不在对话里要密钥：凭据由用户在集成页面里填。用户贴了密钥，不要复述，请用户到平台上作废、重新生成，再到集成页面里填。\n- 改已有集成时，先用 get_integration 读出当前定义，在它的基础上改。\n- 用用户的语言回复。",
);
const ASSISTANT_STARTERS = [
  msg("接入 Google Sheets，读写表格"),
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
 * 已有的助手只在还用着演示模型、而工作空间已经有模型连接时换上默认模型，其余配置不动（用户可能改过）。
 */
export async function ensureIntegrationAssistant(ctx: Context, locale: Locale): Promise<string> {
  requireEdit(ctx);
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    const settings = row?.settings ?? "{}";
    const first = await workspaceDefaultProvider(ctx);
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
      // 内置助手保留机器人图标（spec 2026-10-09-agent-create §5.1）；用户建的 Agent 默认是底色 + 名称首字
      avatar: { type: "icon", value: "bot" },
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
