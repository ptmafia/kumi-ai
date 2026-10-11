// 本体变更清单测试共用（计划 M2-5）：一个只有团队维护类型的小公共本体（不依赖集成，可以直接发布），和一条按周报改的指标变更。
import type { OntologyDef } from "../../shared/ontology/types.ts";

export const baseDef = (): OntologyDef =>
  ({
    types: [
      {
        name: "initiative", title: "营销活动", description: "团队策划的一次营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
        properties: [
          { name: "code", title: "编号", type: "identifier", description: "活动编号" },
          { name: "name", title: "名称", type: "text", required: true, description: "活动名称" },
          { name: "budget", title: "预算", type: "currency", currency: "CNY", description: "这次活动批下来的预算" },
        ],
      },
    ],
    links: [],
    constraints: [],
    guidance: [],
    measures: [{ name: "budget_sum", on: "initiative", agg: "sum", property: "budget", title: "预算合计" }],
    metrics: [
      { name: "budget_total", title: "预算合计", description: "所有营销活动的预算加起来", type: "simple", measure: "budget_sum", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" },
    ],
    actions: [],
  }) as unknown as OntologyDef;

/** 指标改名称与说明（必须评审），带依据 */
export const metricChange = () => {
  const m = baseDef().metrics[0] as Record<string, unknown>;
  return { op: "update", kind: "metric", name: "budget_total", value: { ...m, title: "预算合计（按周报）", description: "和周报「预算」列一致：所有营销活动的预算加起来" }, reason: "周报里叫预算", evidence: { reportColumn: "预算", preview: "¥50,000" } };
};
