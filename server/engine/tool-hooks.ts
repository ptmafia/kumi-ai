// after_tool 钩子（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §2.1、§3.4.1、§3.7.3）：
//   1. 每个成功的工具结果开头加一个独立的文本块 [step:<toolCallId>]——模型在 show_card 里据此引用出处。
//      不改各工具自己的实现；前端、评估、来源核对读结果时剥掉（shared/step-marker.ts）。show_card 的结果文本里自带。
//   2. 修改后执行：审批钩子登记过这次调用的改动时，在结果前加一句「用户在确认前修改了参数：……」，
//      模型据此以修改后的为准。改动按 (runId, toolCallId) 登记在内存里（崩溃重放时审批钩子从 actions.editedArgs 重建）。
import type { HookHandler } from "@earendil-works/pi-agent-core";
import { EDIT_NOTE_PREFIX, stepMarker } from "../../shared/step-marker.ts";
import { onRunFinished } from "./run-hooks";

const editNotes = new Map<string, string>();
const key = (runId: string, toolCallId: string) => `${runId}\0${toolCallId}`;
onRunFinished((e) => {
  for (const k of editNotes.keys()) if (k.startsWith(e.runId + "\0")) editNotes.delete(k);
});

const short = (v: unknown) => {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return s.length > 120 ? s.slice(0, 119) + "…" : s;
};

/** 修改后执行的说明：path「旧」→「新」，逐条用分号隔开 */
export function editNoteText(changes: { path: string; before: unknown; after: unknown }[]): string {
  const list = changes.map((c) => `${c.path.replace(/^\//, "")}「${short(c.before)}」→「${short(c.after)}」`).join("；");
  // i18n-ignore：给模型看的说明
  return `${EDIT_NOTE_PREFIX}${list}。后续以修改后的为准。`;
}

export function recordEditNote(runId: string, toolCallId: string, changes: { path: string; before: unknown; after: unknown }[]): void {
  if (changes.length) editNotes.set(key(runId, toolCallId), editNoteText(changes));
}

/** 取出（并清掉）这次调用登记的改动说明（durable 轨道的 afterTool 用；[step] 由 kumi-sources 加） */
export function takeEditNote(runId: string, toolCallId: string): string | undefined {
  const k = key(runId, toolCallId);
  const note = editNotes.get(k);
  if (note) editNotes.delete(k);
  return note;
}

export function createAfterToolHook(): HookHandler<"after_tool"> {
  return (event) => {
    const k = key(event.runId, event.toolCallId);
    const note = editNotes.get(k);
    if (note) editNotes.delete(k);
    const marker = !event.isError && event.toolName !== "show_card";
    if (!note && !marker) return undefined;
    return {
      content: [
        ...(marker ? [{ type: "text" as const, text: stepMarker(event.toolCallId) }] : []),
        ...(note ? [{ type: "text" as const, text: note }] : []),
        ...event.content,
      ],
    };
  };
}
