/**
 * 先答后建（server/ontology/default-core.ts，docs/ARCHITECTURE.md「默认本体」）：首页「接上就答」的状态，服务端与界面共用。
 */
import type { MetricProvenance } from "./labels.ts";
import type { StandardPlatform } from "./standard-actions.ts";
import type { DateRange } from "./time.ts";

/** 从平台里选设置的一个候选（同 server/ontology/templates/apply.ts SettingOption） */
export type AnswerFirstOption = { value: string; label: string; also?: Record<string, string> };

export type AnswerFirstChoice = { key: string; platform: StandardPlatform; label: string; title: string; options: AnswerFirstOption[] };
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
 * - default：默认本体已生效、口径还没确认；confirmed：确认过。
 */
export type AnswerFirstStateName = "unavailable" | "custom" | "building" | "no_platform" | "ready" | "choose" | "waiting" | "default" | "confirmed";
export type AnswerFirstState = {
  state: AnswerFirstStateName;
  /** 能发布公共本体（能确认口径、能触发生成） */
  canConfirm: boolean;
  /** 默认本体里的平台（显示名） */
  platforms: { platform: StandardPlatform; label: string }[];
  choices?: AnswerFirstChoice[];
  /** 需要人定的口径（确认提示上列出） */
  decisions?: BasisDecision[];
  answer?: FirstAnswer | null;
  /** 第一个数取不到时的原因（不挡别的） */
  answerError?: string;
  /** 接着问的问题（按接好的平台） */
  questions?: string[];
  /** 这次生成 / 补上了默认本体 */
  published?: { v: number; created: boolean };
  ontologyId?: string;
};

