/**
 * 平台数据包（设计 §2.5；计划 M2-2）：Kumi 预置并长期维护的确定性规格——平台对象 → 公共本体的对象类型。
 * 数据包只引用标准读动作名（shared/ontology/standard-actions.ts），用 JSON Pointer + map（含 find）把平台原始响应映射到公共属性；
 * 不建集成、不碰凭据（集成一律由接入数据（Kumi）建）。不调用 LLM。
 * 维护：每个包标 apiVersion 与 verifiedAt，至少每季度按官方文档核一次（docs/ARCHITECTURE.md「平台数据包」）。
 */
import type { Locale } from "../../../shared/i18n/index.ts";
import type { StandardPlatform } from "../../../shared/ontology/standard-actions.ts";
import type { MapExpr, OntologyDef } from "../../../shared/ontology/types.ts";
import type { IntegrationConfig } from "../../../shared/types.ts";

export type PackFragmentInput = {
  /** 用户集成的 slug（来源绑定引用它） */
  integration: string;
  /** 本体设置（setting.*）：片段里有的取值规则跟着设置走（例如 Meta 账户币种决定预算换算） */
  settings: Record<string, string>;
  /** 标题、说明用哪种语言写（默认中文） */
  locale?: Locale;
  /** 指标的时区与币种（默认 UTC / USD；一般传本体设置里的） */
  timezone?: string;
  currency?: string;
};

export type PackSetting = {
  /** setting.<key> */
  key: string;
  /** msg 源文案 */
  title: string;
  /** 在哪里找到这个值（msg 源文案） */
  help: string;
  required: boolean;
  default?: string;
  /** 改它会改指标的算法（口径）：确认卡把它放进「口径」组，写清影响 */
  metric?: true;
  /** 改了以后影响什么（msg 源文案，确认卡上写） */
  impact?: string;
  /** 取值的业务话（msg 源文案；确认卡不露平台字段名，原值收进技术细节） */
  words?: Record<string, string>;
  /**
   * 可以从标准读动作的结果里选：items 指向列表，value / label 是每一项上的取值；
   * input 是调这个动作的参数（可以引用别的设置，例如 Ptengine 的目标列表要先有站点 {{setting.ptengine_profile_id}}），不给就用数据包里同一个动作的来源参数
   */
  from?: { action: string; items: string; value: MapExpr; label: MapExpr; input?: Record<string, unknown> };
  /**
   * 列不出候选时（令牌没分配账户、列表接口返回空的或报错）让人直接填：格式（正则，填之前先按 normalize 规范化）、示例与在哪里找（msg 源文案）。
   * 填好后先用一次只读试调用验证（server/ontology/default-core.ts），通过了才用
   */
  manual?: { pattern: string; example: string; help: string; normalize?: "meta_act" | "digits" };
  /**
   * 这个值是网站域名（跟着同一条记录一起带上，不用人填）：列同一条记录的候选时，和广告落地页同域名的那一个标成推荐
   * （server/ontology/landing-hosts.ts；Ptengine 站点）
   */
  siteDomain?: true;
};

/** 样本校验：原始记录里必须有的字段（JSON Pointer，相对每条记录）与类型 */
export type SampleCheck = { source: string; items: string; required: string[]; types: Record<string, "string" | "number" | "boolean"> };

/** 对账：本体路径算出的合计 vs 平台原生合计（M2-3 的 reconcile 用） */
export type ReconcileSpec = { measure: string; action: string; input: Record<string, unknown>; total: string; scale?: number; tolerance: number };

export type PlatformPack = {
  platform: StandardPlatform;
  /** 数据包自己的版本（写进来源绑定的 pack.version） */
  version: string;
  /** 适用的平台 API 版本 */
  apiVersion: string;
  /** 最近一次按官方文档核对的日期 */
  verifiedAt: string;
  /** 0–1 置信度：地址 + 动作指纹 */
  detect: (cfg: IntegrationConfig) => number;
  /** 要用到的标准读动作（来源 + 设置候选 + 对账），由片段推出；不含 optionalActions */
  requiredActions: string[];
  /**
   * 可选的标准读动作：集成里没有时不挡套用，只是不带用到它们的类型（例如 Shopify 的商品与库存：老集成只有订单、客户）。
   * 集成还没建时照样列进要建的动作里
   */
  optionalActions?: string[];
  /** 集成要有的权限（OAuth scope 或平台权限名） */
  scopes?: string[];
  settings: PackSetting[];
  /** 公共本体草稿片段 */
  fragment: (o: PackFragmentInput) => OntologyDef;
  sampleChecks: SampleCheck[];
  reconcile?: ReconcileSpec[];
  /** 回补窗口：最近这么多天的数还会变（msg 源文案说明原因） */
  backfill: { days: number; reason: string };
  /** 已知陷阱（msg 源文案） */
  pitfalls: { id: string; text: string }[];
  /** 构建时要问的决定项 id */
  decisions: string[];
};
