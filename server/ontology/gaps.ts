// 使用缺口（P1 E1，设计 §12.1）。E4 先放 recordGap 的空实现：resolve_entity 的「没有」与消歧失败的「部分」调它；
// E1 换成真正的实现（跳过评估运行、截断叫法、upsert onto_gaps、失败只记日志）。
import type { ToolContext } from "../engine/tools.ts";
import type { GapEvent } from "../../shared/ontology/gaps.ts";

export async function recordGap(_tc: ToolContext, _e: Omit<GapEvent, "userId" | "runId">): Promise<void> {}
