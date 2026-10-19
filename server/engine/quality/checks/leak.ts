// 质量把关第 5 组：内部标识外露（确定性）。工具名、本体里的英文名、$ref / [step:]、内部 id、路径、端口……（shared/implementation-leak.ts）。
// 核对的是用户看得到的文字（shared/human-text.ts：步骤标记、思考、调用标记界面本来就不显示，不为它们重写整段）。
import { implementationLeaks } from "../../../../shared/implementation-leak.ts";
import { humanText } from "../../../../shared/human-text.ts";
import { leakReminder } from "../../../../shared/run-guard.ts";
import type { RunRecord } from "../../run-context";
import type { QualityCheck } from "../types.ts";
import { NOTE_LANG } from "./lang.ts";

/** 本体里的英文名（类型、属性、指标、度量）：回答里出现就是露了字段名 */
export function ontologyNames(rec: RunRecord): string[] {
  return ontologyNamesOf(rec.tc.ontology);
}

/** 同上，直接给本体运行时（工具层的外露核对也用：server/engine/text-guard.ts） */
export function ontologyNamesOf(ontology: unknown): string[] {
  const rt = ontology as { types?: Map<string, { properties?: { name: string }[] }>; metrics?: Map<string, unknown>; measures?: Map<string, unknown> } | null | undefined;
  if (!rt) return [];
  const local = (n: string) => n.slice(n.lastIndexOf(".") + 1);
  const out: string[] = [];
  for (const [n, t] of rt.types ?? []) {
    out.push(local(n));
    for (const p of t?.properties ?? []) out.push(p.name);
  }
  for (const n of rt.metrics?.keys() ?? []) out.push(local(n));
  for (const n of rt.measures?.keys() ?? []) out.push(local(n));
  return out;
}

/** 接入数据、建应用 / 技能、接 MCP 时，动作名、字段名就是用户在建的东西（「读动作 list_notes」），不算外露 */
export const technicalBuild = (rec: RunRecord): boolean => !!rec.tc.build?.active && rec.tc.build.kind !== "ontology";

export const leakCheck: QualityCheck = {
  id: "leak",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const text = humanText(x.answer);
    const words = implementationLeaks(text, { tools: x.tools, names: ontologyNames(x.rec), question: x.question, technical: technicalBuild(x.rec), answer: true });
    // 隐藏提示里给模型看的记忆原文被整段照抄进回答（真实复测 r15：「（用户已定口径：Meta购买转化按全渠道购买…）」出现两次）：和照抄的说明同一种重写
    const notes = copiedNotes(text, x.rec.hintedMemories ?? []);
    const all = [...new Set([...notes, ...words])];
    return all.length ? { kind: "leak", content: leakReminder(NOTE_LANG, all, notes), detail: { words: all.length } } : null;
  },
};

/** 回答里整段原样出现的系统附注（去掉首尾空白与句末标点后比；太短的不算，免得把一个词当成照抄） */
export function copiedNotes(answer: string, notes: readonly string[]): string[] {
  const squash = (t: string) => t.replace(/\s+/g, "");
  const hay = squash(answer);
  return notes.filter((n) => {
    const core = squash(n).replace(/[。．.!！?？;；]+$/u, "");
    return [...core].length >= 12 && hay.includes(core);
  });
}
