// 概览「绑定到 Agent」就地完成（M2-9 验收）：不用再跳到 Agent 编辑页。
// 选择框列出能绑定的 Agent；也能新建一个用这套本体回答的 Agent。都走现有的接口：
// 绑定 = 读最新的 Agent 再 PUT /resources/:id（与集成的「绑定到 Agent」同一做法，src/features/connections/integrations/bind.ts）；
// 新建 = newAgentDraft → draftToPayload → POST /resources（与新建 Agent 页同一套默认值与字段规则）。
import { t } from "@/lib/i18n";
import { draftToPayload, newAgentDraft } from "@/features/agents/model";
import type { AgentConfig, Resource } from "../../../shared/types";

/** 一个 Agent 最多绑定几个本体（shared/types.ts AgentConfig.ontology 的说明） */
export const ONTOLOGY_BIND_MAX = 5;

export type OntologyBindOption = { id: string; name: string; description?: string; bound: boolean; selectable: boolean; reason?: string };

/** 能绑定的 Agent：内置构建助手不列；已绑定的勾着不能改；没有编辑权限、已绑满的写原因 */
export function ontologyBindOptions(resources: Resource[], ontologyId: string, builderIds: string[] = []): OntologyBindOption[] {
  return resources
    .filter((r) => r.kind === "agent" && !builderIds.includes(r.id))
    .map((r) => {
      const cfg = (r.data ?? {}) as Partial<AgentConfig>;
      const ids = cfg.ontology?.ids ?? [];
      const bound = ids.includes(ontologyId);
      const canEdit = r.permission === "edit" || r.permission === "manage";
      const reason = bound ? t("已绑定") : !canEdit ? t("没有编辑权限") : ids.length >= ONTOLOGY_BIND_MAX ? t("已绑定 {n} 个本体，达到上限", { n: ONTOLOGY_BIND_MAX }) : undefined;
      return { id: r.id, name: r.name, ...(cfg.description ? { description: cfg.description } : {}), bound, selectable: !reason, ...(reason ? { reason } : {}) };
    });
}

/** 开场问题最多 4 条（agentSchema） */
const STARTERS_MAX = 4;

/**
 * 推荐规则（P1 N7，shared/ontology/rules.ts ruleStartersFor）补进开场问题：已经有的（任何写法相同）不重复，满 4 条不补。
 * 第一次给 Agent 绑定本体时补（用户之后删掉的不会补回来：只在绑定这一步做）。
 */
export function withRuleStarters(current: string[], ruleStarters: string[] = []): string[] {
  const out = [...current];
  for (const s of ruleStarters) if (out.length < STARTERS_MAX && !out.includes(s)) out.push(s);
  return out;
}

/** 绑定的保存内容：把本体加进 Agent 配置（动作不动），开场问题补上推荐规则（有空位时）；已绑定时 null */
export function ontologyBindPayload(latest: Resource<AgentConfig>, ontologyId: string, ruleStarters: string[] = []): { kind: "agent"; name: string; data: AgentConfig } | null {
  const cur = latest.data?.ontology ?? { ids: [], actions: [] };
  if (cur.ids.includes(ontologyId)) return null;
  const starters = withRuleStarters(latest.data?.starters ?? [], ruleStarters);
  return { kind: "agent", name: latest.name, data: { ...latest.data, ontology: { ...cur, ids: [...cur.ids, ontologyId], actions: cur.actions ?? [] }, ...(starters.length !== (latest.data?.starters ?? []).length ? { starters } : {}) } };
}

/**
 * 新建一个用这套本体回答的 Agent：默认名称（被占用时加序号）、指令、说明、图标头像、开场问题（能回答的前 4 道；有推荐规则时前 3 道 + 第一条推荐规则），
 * 绑定这个本体、开交互卡片（卡片出处写口径）；模型用工作空间的默认模型连接。新建的是草稿：能编辑它的人马上就能用。
 */
export function newOntologyAgentPayload(o: { resources: Resource[]; defaultProviderId?: string | null; ontologyId: string; questions: string[]; taken: string[]; /** 推荐规则（已翻译）：留一个位置给第一条 */ ruleStarters?: string[] }): { name: string; data: AgentConfig } {
  const base = t("营销数据助手");
  let name = base;
  for (let i = 2; o.taken.includes(name); i++) name = `${base} ${i}`;
  const draft = newAgentDraft({ resources: o.resources, defaultProviderId: o.defaultProviderId });
  return draftToPayload({
    ...draft,
    name,
    description: t("按本体的口径回答营销数据问题：花费、ROAS、订单、新客"),
    prompt: t(
      "你帮营销团队回答数据问题（花费、ROAS、订单、新客、复购等）。\n- 数字一律用绑定的本体算：先找对象（例如营销活动「双 11」），再用本体里的指标计算，不自己估算或手算。\n- 回答写清口径、期间和数据来自哪些平台；用卡片展示数字。\n- 数据不全、被截断、或答不了时照实说，并告诉用户下一步怎么做。\n- 用用户的语言回答。",
    ),
    avatar: { type: "icon", value: "chart-column" },
    starters: withRuleStarters(o.questions.slice(0, o.ruleStarters?.length ? 3 : 4), o.ruleStarters?.slice(0, 1)),
    interactiveUi: true,
    ontology: { ids: [o.ontologyId], actions: [] },
  });
}
