// 本体构建助手（计划 2026-10-10-ontology-p0 M2-4，设计 §3.3）：第三个内置构建助手，每个工作空间一个，第一次用时自动建，
// id 记在工作空间设置 ontologyBuilder.agentId。做法照集成构建助手（server/integrations/assistant.ts）与应用构建助手
// （server/engine/apps/creation.ts ensureBuilderAgent）：锁工作空间行，并发只建一个；模型用工作空间默认模型，没有就是演示模型
// （之后有了模型连接时自动换上）。
//
// 集成不造轮子（2026-10-11 裁定）：助手同时开着「集成构建」（integrationCreator）——缺平台数据时在同一个对话里
// load_skill integration-creator，用 save_integration / test_integration 按标准读动作建集成或补动作，接通后回到本体构建。
// 本体这一侧不另做建集成、存凭据、试调的工具。
import { repo } from "../db/data-source.ts";
import { Workspaces } from "../db/entities.ts";
import { addResource, agentSchema, parse, requireEdit, resource, transaction, updateResource, type Context } from "../store";
import { lockTree } from "../assets/paths";
import { workspaceDefaultProvider } from "../default-model.ts";
import { LOCALES, msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { AgentConfig } from "../../shared/types.ts";

/** 助手的名称、说明、提示词、开场问题（中文是键，按发起人的语言写入） */
export const ONTOLOGY_ASSISTANT_NAME = msg("本体构建助手");
/** 没有合适的模板时的开场问题（M2-11 从零搭建；模板对话框、总览、新建场景的入口预填同一句） */
export const SCRATCH_STARTER = msg("我的场景没有合适的模板，带我从零搭建本体");
const ASSISTANT_DESCRIPTION = msg("按营销起步模板和你接入的平台搭建本体，缺数据时在对话里直接接上");
const ASSISTANT_PROMPT = msg(
  "你是「本体构建助手」：帮营销团队搭建和完善本体——业务里有哪些东西、怎么连、指标怎么算——让 Agent 用同一套口径回答。\n- 按内置技能 ontology-builder 做，一步一步来，每步开始前用 update_build_progress 记进度。\n- 缺平台数据时不要让用户去别的页面：在这个对话里 load_skill integration-creator，按标准读动作建集成或给已有集成补动作，接通后回到本体构建，从断点继续。\n- 缺团队内部的数据（营销活动清单、预算等）时请用户在输入框上传表格；缺设置时用 ask_user 问。\n- 你生成的每个类型、属性、关系、指标、验证规则都要写一句业务说明，让不懂技术的同事看得懂。\n- 提问一律用选择题，选项写用他们自己的数据算出的数字，并标出推荐项和理由。\n- 你不能发布本体、不能同意存储数据、不能写外部系统；不在对话里要密钥。\n- 用用户的语言回复。",
);
const ASSISTANT_STARTERS = [msg("用营销起步模板（DTC 电商）搭建本体"), msg("我们投 Meta 和 Google 广告，店铺在 Shopify，帮我搭本体"), SCRATCH_STARTER, msg("检查本体还缺什么，能不能发布")];

const settingsOf = (settings: string | null | undefined): Record<string, unknown> => {
  try {
    const v = JSON.parse(settings || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};
const builderOf = (settings: string | null | undefined): { agentId?: string; starters?: string[] } => {
  const b = settingsOf(settings).ontologyBuilder;
  return b && typeof b === "object" ? (b as { agentId?: string; starters?: string[] }) : {};
};
const assistantIdOf = (settings: string | null | undefined): string | null => builderOf(settings).agentId || null;

/** Agent 开场问题最多 4 条（agentSchema） */
const MAX_STARTERS = 4;

/**
 * 已有助手的开场问题补上新的内置开场问题（M2-12：M2-11 加的「从零搭建」）。
 * 只补「还没给过」的内置问题（offered 是给过的源文案；没有记录的老助手当作都没给过），任何语言的译文已经在列表里就算有；
 * 补在内置顺序里的位置（前一条内置问题后面）；已满 4 条不补。用户改过、加过、删过的都不动——删掉的已经给过，不会补回来。
 */
export function mergeStarters(current: string[], offered: readonly string[] | undefined, locale: Locale): { starters: string[]; offered: string[] } {
  const has = (src: string) => LOCALES.some((l) => current.includes(translate(l, src)));
  const out = [...current];
  for (const [i, src] of ASSISTANT_STARTERS.entries()) {
    if (offered?.includes(src) || has(src) || out.length >= MAX_STARTERS) continue;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = LOCALES.map((l) => out.indexOf(translate(l, ASSISTANT_STARTERS[j]))).find((x) => x >= 0);
      if (k !== undefined) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, translate(locale, src));
  }
  return { starters: out, offered: [...ASSISTANT_STARTERS] };
}

/** 助手必须开着的开关（用户在编辑页关掉也补回来：没有它们助手做不了事） */
const REQUIRED: Partial<AgentConfig> = { ontologyCreator: true, integrationCreator: true };

/**
 * 返回本体构建助手的 Agent id，没有（或已被删、调用者看不到）就新建一个。要编辑者以上（建 Agent 的权限）。
 * 已有的助手：还用着演示模型、而工作空间已经有模型连接时换上默认模型；本体构建、集成构建两个开关被关了时补回来；
 * 新加的内置开场问题补进去（mergeStarters，用户改过、加过、删过的不动）；其余配置不动。
 */
export async function ensureOntologyAssistant(ctx: Context, locale: Locale): Promise<string> {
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
        const builder = builderOf(settings);
        const merged = mergeStarters(cfg.starters ?? [], builder.starters, locale);
        const fix: Partial<AgentConfig> = {
          ...(cfg.providerId === "demo" && first ? { providerId: first.id, model: (first.data as { model?: string }).model ?? "" } : {}),
          ...(cfg.ontologyCreator === true && cfg.integrationCreator === true ? {} : REQUIRED),
          ...(merged.starters.length !== (cfg.starters ?? []).length ? { starters: merged.starters } : {}),
        };
        if (Object.keys(fix).length) await updateResource(ctx, a.id, a.name, { ...cfg, ...fix }).catch(() => undefined);
        // 记下给过哪些内置开场问题：用户删掉的不再补回来
        if (merged.offered.some((x) => !builder.starters?.includes(x)))
          await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(settings), ontologyBuilder: { ...builder, agentId: a.id, starters: merged.offered } }) });
        return a.id;
      }
    }
    const data = parse(agentSchema, {
      description: translate(locale, ASSISTANT_DESCRIPTION),
      prompt: translate(locale, ASSISTANT_PROMPT),
      color: "blue",
      // 内置助手保留机器人图标（spec 2026-10-09-agent-create §5.1）
      avatar: { type: "icon", value: "bot" },
      providerId: first?.id ?? "demo",
      model: (first?.data as { model?: string } | undefined)?.model ?? "",
      ...REQUIRED,
      // 提问卡、清单卡、确认卡都靠交互卡片
      interactiveUi: true,
      // 集成构建要查公开文档时用（bash 每次都要确认）；没配执行服务时这个开关不起作用
      sandboxTools: true,
      artifactEnabled: false,
      memoryEnabled: false,
      starters: ASSISTANT_STARTERS.map((s) => translate(locale, s)),
      maxTurns: 80,
      maxTokens: 16000,
      timeoutSeconds: 3600,
      status: "ready",
    });
    const a = await addResource(ctx, "agent", translate(locale, ONTOLOGY_ASSISTANT_NAME), data);
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(settings), ontologyBuilder: { agentId: a.id, starters: [...ASSISTANT_STARTERS] } }) });
    return a.id;
  });
}
