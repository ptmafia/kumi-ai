/**
 * 核心页 / 场景页的页签（源文案，tab:: 语境）。名字照业界叫法（Palantir Foundry 的 Object types / Link types / Actions，
 * dbt Semantic Layer 的 Metrics），说明行写大白话。纯数据，node 测试直接加载。
 */
import { msg } from "../../../shared/i18n/index.ts";
import type { OntologyTab } from "@/app/routes";

export const ONTOLOGY_TAB_SOURCE: Record<OntologyTab, string> = {
  overview: msg("tab::概览"),
  types: msg("tab::对象类型"),
  links: msg("tab::关系"),
  constraints: msg("tab::约束"),
  metrics: msg("tab::指标"),
  actions: msg("tab::动作"),
  objects: msg("tab::实例"),
};

/** 每个页签第一行的说明：这是什么、下一步做什么 */
export const ONTOLOGY_TAB_HELP: Record<OntologyTab, string> = {
  overview: msg("本体描述业务里有哪些东西、怎么连、怎么算、能做什么，以及它们的实际数据。绑定到 Agent 后，Agent 用同一套口径回答。"),
  types: msg("业务里的东西，例如广告活动、订单、营销活动。来自平台的每次实时查询；团队维护的在 Kumi 里新建和编辑。"),
  links: msg("业务里的东西怎么连在一起、数据从哪来，例如一个营销活动包含多个广告活动。"),
  constraints: msg("约束是保存数据时要满足的规定：有的会拦下保存，有的只提醒。说明是写给 Agent 的口径提示，不做检查。"),
  metrics: msg("每个指标怎么算、数据从哪来、能按什么分组。Agent 回答时用这里的口径，并在卡片里写明出处。"),
  actions: msg("Agent 能对实例做的操作，例如新建营销活动、把广告活动关联进来。"),
  objects: msg("每个对象类型的实际数据：来自集成的按实时查询，人工维护的可以在这里新建和编辑。"),
};
