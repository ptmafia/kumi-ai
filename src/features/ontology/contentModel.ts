/**
 * 按本体实际的内容生成的文案（真实模型走查 8：从零搭建的本体处处是 DTC 文案——「把广告活动归到营销活动」「指标算法、客户识别、
 * 广告活动归类」、新建 Agent 的指令写 ROAS / 双 11、上传的数据标「只实时查询」）。纯函数，node 测试直接加载
 * （tests/ontology-content-copy.test.ts：模板起步、从零搭建、两者混合）。
 * - dataModeOf：数据怎么存——只实时查询 / 导入到 Kumi / 实时查询 + 导入；
 * - groupingPhrase：定义里有「团队维护的类型 ← 别的类型」的手动关联时才有「把广告活动归到营销活动」这类说法；
 * - publishWhy / draftPrefill / reviewWhy：主行动区的说明与交给 Kumi 的预填；
 * - dataOriginLine：没有平台来源时「这套本体的数据来自你上传的文件」（表单、落地页写入的类型写「Kumi 表单 / Kumi 落地页」）；
 * - agentDefaults：新建 Agent 的说明、指令、开场问题，从类型、指标和基准问题生成。
 */
import { joinList, t } from "@/lib/i18n";
import { mustReview, touchesPii } from "../../../shared/ontology/classify.ts";
import { groupableLinks } from "../../../shared/ontology/grouping.ts";
import { isMetricReuse, type ChangeOp, type MetricDef, type ObjectTypeDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { sampleQuestions, typePlatforms } from "./readable";

/** 这套本体用到的类型（场景引用的公共类型也算），去掉停用的 */
export function typesOf(def: OntologyDef, core: OntologyDef | null = null): ObjectTypeDef[] {
  const used = (def.uses ?? []).map((n) => core?.types.find((x) => x.name === n)).filter((x): x is ObjectTypeDef => !!x);
  return [...def.types, ...used].filter((x) => !x.retired);
}

const metricsOf = (def: OntologyDef, core: OntologyDef | null): MetricDef[] => {
  const own = def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[];
  const reused = (def.metrics.filter(isMetricReuse) as { reuse: string }[]).map((r) => core?.metrics.find((m) => !isMetricReuse(m) && m.name === r.reuse) as MetricDef | undefined).filter((m): m is MetricDef => !!m);
  return [...own, ...reused];
};

/** 平台来源的显示名（去重、按出现顺序） */
const platformsOf = (types: ObjectTypeDef[]) => [...new Set(types.filter((x) => x.origin !== "native").flatMap(typePlatforms))];

export type DataModeKey = "live" | "stored" | "mixed";
const MODE: Record<DataModeKey, { label: () => string; hint: () => string }> = {
  live: { label: () => t("只实时查询"), hint: () => t("来自集成的数据每次实时查询；要历史、归因或跨平台对比时，在对话里确认后同步到 Kumi") },
  stored: { label: () => t("导入到 Kumi"), hint: () => t("上传或新建的数据保存在 Kumi 里，团队一起维护") },
  mixed: { label: () => t("实时查询 + 导入"), hint: () => t("来自集成的数据默认实时查询，要历史、归因时可同步到 Kumi；上传或新建的数据保存在 Kumi 里") },
};
/** 有类型已同步到 Kumi 时（S 按需同步） */
const SYNCED: Record<"live" | "mixed", { label: () => string; hint: () => string }> = {
  live: { label: () => t("实时查询 + 同步到 Kumi"), hint: () => t("来自集成的数据默认实时查询；已同步的类型在 Kumi 里存一份并按时更新") },
  mixed: { label: () => t("实时查询 + 同步 + 导入"), hint: () => t("来自集成的数据默认实时查询，已同步的类型在 Kumi 里存一份并按时更新；上传或新建的数据保存在 Kumi 里") },
};

/** 数据怎么存：只有平台来源 → 只实时查询；只有团队维护的 → 导入到 Kumi；都有 → 两种都写。还没有类型时 key 为 null */
export function dataModeOf(def: OntologyDef, core: OntologyDef | null = null, o: { synced?: boolean } = {}): { key: DataModeKey | null; label: string; hint: string } {
  const types = typesOf(def, core);
  const live = types.some((x) => x.origin !== "native");
  const stored = types.some((x) => x.origin === "native");
  const key: DataModeKey | null = live && stored ? "mixed" : live ? "live" : stored ? "stored" : null;
  if (o.synced && (key === "live" || key === "mixed")) return { key, label: SYNCED[key].label(), hint: SYNCED[key].hint() };
  return key ? { key, label: MODE[key].label(), hint: MODE[key].hint() } : { key, label: "", hint: "" };
}

/** 「把广告活动归到营销活动」：只在定义里有能建分组规则的手动关联时才有 */
export function groupingPhrase(def: OntologyDef): string | null {
  const g = groupableLinks(def)[0];
  return g ? t("把{member}归到{target}", { member: g.member.title || g.member.name, target: g.target.title || g.target.name }) : null;
}

/** 还没发布时「检查并发布」下面那一句 */
export function publishWhy(def: OntologyDef): string {
  const g = groupingPhrase(def);
  return g
    ? t("发布后，Kumi 就按这套口径回答。也可以先让 Kumi 完善，接着定口径、{grouping}。", { grouping: g })
    : t("发布后，Kumi 就按这套口径回答。也可以先让 Kumi 完善，接着定口径、补基准问题。");
}

/** 公共本体还是草稿时「让 Kumi 完善」的预填：按模板起步的写模板，从零搭建的不提模板 */
export function draftPrefill(def: OntologyDef): string {
  const g = groupingPhrase(def);
  const fromTemplate = def.types.some((x) => (x.sources ?? []).some((s) => s.pack));
  if (fromTemplate && g) return t("接着搭建本体：公共本体已经按营销起步模板起好草稿。帮我定口径、{grouping}、检查基准问题，然后告诉我能不能发布。", { grouping: g });
  if (fromTemplate) return t("接着搭建本体：公共本体已经按营销起步模板起好草稿。帮我定口径、检查基准问题，然后告诉我能不能发布。");
  return t("接着搭建本体：帮我把公共本体草稿里还没定的口径定下来、检查基准问题，然后告诉我能不能发布。");
}

/** 待处理拦着发布时主按钮下面那一句：这次修改里真有的、要评审的那几类 */
export function reviewWhy(changes: ChangeOp[], def: OntologyDef, pending: { consent: number; blocking: number } = { consent: 0, blocking: 0 }): string {
  const kinds: string[] = [];
  const add = (s: string) => !kinds.includes(s) && kinds.push(s);
  for (const c of changes.filter(mustReview)) {
    if (c.group === "metric") add(t("指标口径"));
    else if (c.group === "identity") add(t("身份识别规则"));
    else if (c.group === "grouping") {
      const g = groupingPhrase(def);
      add(g ? t("{grouping}的规则", { grouping: g }) : t("分组规则"));
    } else if (c.group === "action") add(t("动作"));
    else if (touchesPii(c)) add(t("个人信息字段"));
  }
  // 待处理里要所有者同意保存的条目，按钮是「同意保存」（所有者同意后这条也算通过）：说明照按钮写（走查 11 G1）
  const tail =
    pending.consent > 0 && pending.consent >= pending.blocking
      ? t("要先处理才能发布：在下面「待处理」里点「同意保存」，工作空间所有者同意后就算通过。")
      : pending.consent > 0
        ? t("要先处理才能发布：在下面「待处理」里，个人信息的条目点「同意保存」，其余的「全部通过」，或「发起评审」请同事看。")
        : t("要先评审通过才能发布：在下面「待处理」里「全部通过」，或「发起评审」请同事看。");
  return kinds.length ? t("助手提的{kinds}", { kinds: joinList(kinds) }) + tail : t("助手提的修改") + tail;
}

/** Kumi 表单 / 落地页自己写入的类型（与 server/forms/ontology.ts、server/landing-pages/ontology.ts 的类型名一致）：不是上传的 */
const FORM_TYPES = ["form_response", "lead"];
const LANDING_PAGE_TYPES = ["landing_page", "landing_page_daily_stats"];

/** 没有平台来源、只有团队维护的类型时：数据从哪来（有平台来源时由数据接入清单说明，返回 null）；表单、落地页写入的类型不算上传 */
export function dataOriginLine(def: OntologyDef, core: OntologyDef | null = null): string | null {
  const types = typesOf(def, core);
  if (!types.length || types.some((x) => x.origin !== "native")) return null;
  const forms = types.some((x) => FORM_TYPES.includes(x.name));
  const pages = types.some((x) => LANDING_PAGE_TYPES.includes(x.name));
  const uploads = types.some((x) => !FORM_TYPES.includes(x.name) && !LANDING_PAGE_TYPES.includes(x.name));
  const sources = [forms && t("Kumi 的表单"), pages && t("Kumi 的落地页"), uploads && t("你上传的文件")].filter((x): x is string => !!x);
  return t("这套本体的数据来自{sources}。", { sources: joinList(sources) });
}

/**
 * 新建一个用这套本体回答的 Agent 的说明、指令、开场问题：从类型、指标、数据来源和基准问题生成（不写死 ROAS、双 11）。
 * 开场问题用能回答的基准问题的前 4 道；没有基准问题时按定义举例。
 */
export function agentDefaults(def: OntologyDef, core: OntologyDef | null, questions: string[]): { description: string; prompt: string; starters: string[] } {
  const types = typesOf(def, core);
  const metrics = metricsOf(def, core).filter((m) => !m.attribution);
  // 团队维护的业务对象（达人、营销活动）排在前面
  const ordered = [...types.filter((x) => x.origin === "native"), ...types.filter((x) => x.origin !== "native")];
  const typeTitles = joinList(ordered.slice(0, 4).map((x) => x.title || x.name));
  const examples = metrics.slice(0, 3).map((m) => m.title || m.name);
  const platforms = platformsOf(types);
  const stored = types.some((x) => x.origin === "native");
  const origin =
    platforms.length && stored
      ? t("{platforms} 的实时数据，以及团队上传、维护的数据", { platforms: joinList(platforms) })
      : platforms.length
        ? t("{platforms} 的实时数据", { platforms: joinList(platforms) })
        : t("团队上传、维护的数据");
  const description = examples.length ? t("按本体的口径回答数据问题：{metrics}", { metrics: joinList(examples) }) : t("按本体的口径回答{types}相关的数据问题", { types: typeTitles });
  const first = types.find((x) => x.origin === "native") ?? types[0];
  const prompt = [
    examples.length
      ? t("你帮团队回答和{types}有关的数据问题（例如{metrics}）。", { types: typeTitles, metrics: joinList(examples) })
      : t("你帮团队回答和{types}有关的数据问题。", { types: typeTitles }),
    "- " + (first ? t("数字一律用绑定的本体算：先找到要问的{type}，再用本体里的指标计算，不自己估算或手算。", { type: first.title || first.name }) : t("数字一律用绑定的本体算，不自己估算或手算。")),
    "- " + t("回答写清口径、期间和数据来源（{origin}）；用卡片展示数字。", { origin }),
    "- " + t("提到类型、属性、指标时用标题，不写英文名或字段名。"),
    "- " + t("数据不全、被截断、或答不了时照实说，并告诉用户下一步怎么做。"),
    "- " + t("用用户的语言回答。"),
  ].join("\n");
  const starters = (questions.length ? questions : sampleQuestions(def, { core })).slice(0, 4);
  return { description, prompt, starters };
}
