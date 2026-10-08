/**
 * 评估页的页签（源文案）。「评估集」作页签时是复数（英文 Eval sets，走查 K-47），用 tab:: 语境键与单数的「评估集」分开；
 * 「评估任务」本来就译成复数 Eval runs。纯数据，node 测试直接加载。
 */
import { msg } from "../../../shared/i18n/index.ts";
import type { EvalTab } from "@/app/routes";

export const EVAL_TAB_SOURCE: Record<EvalTab, string> = { overview: msg("质量概览"), runs: msg("评估任务"), sets: msg("tab::评估集") };
