/**
 * 公共本体页 / 场景页的页签（源文案，tab:: 语境）。名字照业界叫法（Palantir Foundry 的 Object types / Actions，Fabric、Power BI 的 Relationships，
 * dbt Semantic Layer 的 Metrics，Salesforce 的 Validation Rules 与 Power BI 的 AI instructions），说明行写大白话（docs/research/2026-10-11-ontology-terminology.md）。纯数据，node 测试直接加载。
 */
import { msg } from "../../../shared/i18n/index.ts";
import type { OntologyTab } from "@/app/routes";

export const ONTOLOGY_TAB_SOURCE: Record<OntologyTab, string> = {
  overview: msg("tab::概览"),
  types: msg("tab::对象类型"),
  links: msg("tab::关系"),
  constraints: msg("tab::规则与指令"),
  metrics: msg("tab::指标"),
  actions: msg("tab::动作"),
  objects: msg("tab::对象"),
};

/** 每个页签第一行的说明：这是什么、下一步做什么 */
export const ONTOLOGY_TAB_HELP: Record<OntologyTab, string> = {
  overview: msg("团队业务的统一定义：有哪些对象、怎么关联、指标怎么算、能做哪些动作。Agent 按它取数、回答和操作。"),
  types: msg("业务里的东西，例如广告活动、订单、营销活动。来自平台的每次实时查询；团队维护的在 Kumi 里新建和编辑。"),
  links: msg("两类对象怎么连起来、数据从哪来，例如「一个营销活动包含多个广告活动」。"),
  constraints: msg("验证规则在录入或导入数据时检查是否合规，可以设成拦下或只提醒，不会把数据排除出统计。AI 指令是写给 Kumi 和 Agent 的提醒，用这个本体回答、问到相关的词时才用上。"),
  metrics: msg("每个指标怎么算、数据从哪来、能按什么分组。Agent 回答时用这里的口径，并在卡片里写明出处。"),
  actions: msg("Agent 能对对象做的操作，例如新建营销活动、把广告活动关联进来。"),
  objects: msg("每个对象类型的实际数据：来自集成的按实时查询，团队维护的可以在这里新建和编辑。"),
};
