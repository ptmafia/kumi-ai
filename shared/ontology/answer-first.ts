/**
 * 先答后建（server/ontology/default-core.ts，docs/ARCHITECTURE.md「默认本体」）：首页「接上就答」的状态，服务端与界面共用。
 */
import type { MetricProvenance } from "./labels.ts";
import type { StandardPlatform } from "./standard-actions.ts";
import type { DateRange } from "./time.ts";
import type { OntologyDef } from "./types.ts";

/** 从平台里选设置的一个候选（同 server/ontology/templates/apply.ts SettingOption） */
export type AnswerFirstOption = { value: string; label: string; also?: Record<string, string> };

/**
 * 要人定的一项设置：options 有多个时点一个；列不出候选时（manual）直接填，填好后服务端先只读试调用验证再用。
 * manual.reason：empty = 列表是空的（令牌没分配账户），unavailable = 列表取不到（error 是原因），enter = 这一项本来就没有可选的列表、只能填（GA4 媒体资源编号）；
 * manual.normalize：填的值怎么规范（meta_act 补 act_、digits 去掉「-」与空格），界面按它先查格式；manual.error：上次填的没通过（格式 / 试调用）
 */
export type AnswerFirstChoice = {
  key: string;
  platform: StandardPlatform;
  label: string;
  title: string;
  options: AnswerFirstOption[];
  manual?: { reason: "empty" | "unavailable" | "enter"; example: string; pattern: string; help: string; normalize?: "meta_act" | "digits"; detail?: string; error?: string; /** 平台原文（错误信息、错误码，不截断）：界面收进可展开的「技术细节」 */ errorDetail?: string; value?: string;
    /** 上次没通过卡在哪（shared/ontology/platform-errors.ts accountCheckError 的 kind）：setup 时编号没错、问题在平台那边，界面不标红输入框、给「打开集成」 */
    errorKind?: "value" | "setup";
    integrationId?: string };
};
/** 生成不了的原因（不悄悄吞掉）：哪个平台、卡在哪里、下一步（去连接 / 去集成页 / 去填设置） */
export type AnswerFirstBlock = { platform: StandardPlatform; label: string; message: string; next?: { kind: "connect" | "integration" | "settings"; integrationId?: string; setting?: string } };
export type BasisDecision = { id: string; text: string };
export type FirstAnswer = {
  metric: string;
  title: string;
  format: string;
  value: number | null;
  currency?: string;
  previous: number | null;
  change: number | null;
  period: DateRange;
  periodLabel: string;
  provenance: MetricProvenance;
  ontologyId: string;
};

/**
 * - unavailable：没有公共本体、或调用者看不到；
 * - custom：公共本体是人搭的（发布过、不是默认本体）——首页照旧；
 * - building：公共本体草稿里已经有东西但还没发布（人正在搭）——不自动生成，不打断；
 * - no_platform：还没有接好的、有数据包的平台；ready：有接好的平台、还没生成（带 ensure 再调一次就生成）；
 * - choose：要先选一个（多个广告账户 / 站点）；
 * - waiting：能用但调用者不能发布公共本体（等能发布的人来打开一次）；
 * - blocked：有平台接了、但生成不了（没连上、集成还是草稿、缺设置、发布检查没过……），blocked 写明卡在哪里、要做什么；
 * - default：默认本体已生效、口径还没确认；confirmed：确认过。
 */
export type AnswerFirstStateName = "unavailable" | "custom" | "building" | "no_platform" | "ready" | "choose" | "waiting" | "blocked" | "default" | "confirmed";
export type AnswerFirstState = {
  state: AnswerFirstStateName;
  /** 能发布公共本体（能确认口径、能触发生成） */
  canConfirm: boolean;
  /** 默认本体里的平台（显示名） */
  platforms: { platform: StandardPlatform; label: string }[];
  choices?: AnswerFirstChoice[];
  /** 生成不了的平台与原因（choose / blocked / default 时都可能有：别的平台已经生成了，这个还卡着） */
  blocked?: AnswerFirstBlock[];
  /** 需要人定的口径（确认提示上列出） */
  decisions?: BasisDecision[];
  answer?: FirstAnswer | null;
  /** 请求带着刚接好的集成来时，它是哪个平台（对话卡片只管这个平台的选择） */
  forPlatform?: StandardPlatform;
  /** 第一个数取不到时的原因（不挡别的） */
  answerError?: string;
  /** 接着问的问题（按接好的平台） */
  questions?: string[];
  /** 这次生成 / 补上了默认本体 */
  published?: { v: number; created: boolean };
  ontologyId?: string;
};


/**
 * Kumi 官方模块发布时自动加进公共本体的原生类型（server/landing-pages/ontology.ts、server/forms/ontology.ts）。
 * 公共本体里只有它们时仍算「还没人搭过」：可以按默认口径生成，生成时把它们原样带上（先建落地页 / 表单、再接平台的空间）
 */
export const MODULE_TYPE_NAMES: readonly string[] = ["landing_page", "landing_page_daily_stats", "form_response", "lead"];
const moduleType = (t: OntologyDef["types"][number]) => MODULE_TYPE_NAMES.includes(t.name) && t.origin === "native";

/** 定义里只有官方模块的类型（和它们之间的关系），没有别的（空定义也算） */
export function moduleOnlyDef(def: OntologyDef | null | undefined): boolean {
  if (!def) return true;
  if (!def.types.every(moduleType)) return false;
  const names = new Set(def.types.map((t) => t.name));
  if (!def.links.every((l) => names.has(l.from) && names.has(l.to))) return false;
  return !def.constraints.length && !def.guidance.length && !def.measures.length && !def.metrics.length && !def.actions.length && !def.segments?.length && !def.groupingRules?.length && !def.identityRules?.length && !def.uses?.length;
}

/** 定义里官方模块的那部分（类型 + 它们之间的关系）；没有时 null */
export function modulePart(def: OntologyDef | null | undefined): Pick<OntologyDef, "types" | "links"> | null {
  const types = (def?.types ?? []).filter(moduleType);
  if (!types.length) return null;
  const names = new Set(types.map((t) => t.name));
  return { types, links: (def?.links ?? []).filter((l) => names.has(l.from) && names.has(l.to)) };
}
