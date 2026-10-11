// 会话的类型（规模化审查 S-05）：sessions.kind 列，建会话时写入——
// - conversation：真实会话（侧边栏「最近」、全部会话、⌘K 默认只列这一类）；
// - debug：Agent 编辑页的调试面板建的；
// - eval：评估任务为每条用例建的（server/evals/service.ts），跑完就归档，从评估页进入；
// - app：应用经 agents.chat 发起的（带 appRef）；
// - api：外部调用（POST /agents/:id/runs 不带 sessionId）新建的；
// - automation：自动规则请 Agent 分析时建的（本体 P1，server/ontology 的规则响应）。
// 名称前缀不再作为依据：用户把调试会话改了名，它还是调试会话。存量数据由迁移 1758000028500 按旧规则回填。
import { msg } from "./i18n/index.ts";

export const SESSION_KINDS = ["conversation", "debug", "eval", "app", "api", "automation"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];
export const isSessionKind = (v: unknown): v is SessionKind => (SESSION_KINDS as readonly unknown[]).includes(v);

/** 调试会话的默认名称前缀（只是名字，类型看 kind） */
export const DEBUG_SESSION_SOURCE = msg("试用 · ");
/** 评估会话的名称前缀：只给人认，不翻译 */
export const EVAL_SESSION_PREFIX = "[评估] ";

export const sessionKind = (s: { kind?: string | null }): SessionKind => (isSessionKind(s.kind) ? s.kind : "conversation");
