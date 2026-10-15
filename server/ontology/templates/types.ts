/**
 * 营销起步模板（设计 §3.1、构建调研 §5；计划 M2-8）：Kumi 预置的「营销团队常用的本体」——
 * 平台数据包（广告、店铺、分析工具）+ 团队自己维护的对象（营销活动、公司、交易）+ 关系、验证规则、说明、指标、动作 + 基准问题 + 场景。
 * 模板只拼装定义，不建集成、不碰凭据：缺的平台由接入数据（Kumi）接入（不另做集成流程）。
 */
import type { Locale } from "../../../shared/i18n/index.ts";
import type { StandardPlatform } from "../../../shared/ontology/standard-actions.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";

export type TemplateId = "dtc" | "b2b";

/** 平台在模板里的角色：广告平台（Meta / Google Ads 有一个就行）、店铺、分析工具 */
export type PlatformRole = "ads" | "shop" | "analytics";

export type TemplatePlatform = {
  platform: StandardPlatform;
  role: PlatformRole;
  /** 接通后带来什么（msg 源文案，业务话） */
  brings: string;
};

/** 一道默认基准问题：题目是营销人员的原话（msg 源文案）；types / metrics 是要用的类型与指标 */
/**
 * action：动作题（P1 E2 变更前后回归动作）——期望准备的动作、参数；refused = 期望被前置条件拦下。
 * 对象不写死：pick 说起步时从工作空间里真实的广告活动挑哪一个（在投的第一个 / 在投的第二个 / 已暂停的），题目里的 {object} 换成它的名字；
 * 挑不到就不放这道题（避免永远持平的无效题）。
 */
export type ActionPick = "active" | "another_active" | "paused";
export type TemplateQuestion = { id: string; input: string; types: string[]; metrics: string[]; needsStored?: boolean; action?: { action: string; pick?: ActionPick; params?: Record<string, unknown>; refused?: boolean } };
/** 起步时取到的真实对象（广告活动的名字与状态，状态按平台原样） */
export type TemplateObject = { title: string; status: string | null };

export type TemplateBuild = {
  /** 已就绪、要放进公共本体的平台 → 集成的 slug */
  platforms: Partial<Record<StandardPlatform, string>>;
  /** 集成里没有的可选标准读动作（平台 → 动作名）：片段里不带用到它们的类型 */
  skipActions?: Partial<Record<StandardPlatform, string[]>>;
  /** 本体设置（setting.*） */
  settings: Record<string, string>;
  locale: Locale;
  timezone: string;
  currency: string;
};

export type MarketingTemplate = {
  id: TemplateId;
  /** msg 源文案 */
  title: string;
  /** 一句话：「花费 → 访问 → 订单」 */
  line: string;
  /** 两三句话：给谁用、包括什么 */
  description: string;
  platforms: TemplatePlatform[];
  /** 模板自己的部分（不含数据包）；has = 已就绪的角色 */
  base: (b: TemplateBuild, has: Record<PlatformRole, boolean>) => OntologyDef;
  /** 场景（例如「大促复盘」）：引用公共本体的类型；公共本体里没有要用的类型时返回 null */
  scenario?: { slug: string; name: string; description: string; def: (core: OntologyDef, b: TemplateBuild) => OntologyDef | null };
  questions: TemplateQuestion[];
  /** 构建时要人定的决定项（msg 源文案，起步后交给本体搭建（Kumi）按选择题问） */
  decisions: string[];
};
