// 工具结果里 pi-durable 加的诊断段（server/engine/durable/tools.ts 同一形状）：
//   <harness>
//   [error] 缺少路径参数「ad_account_id」
//   </harness>
// 工具抛错、参数校验失败、被拦下、调到不可用的工具都写成这样。界面的步骤行、失败卡只要里面的说明，不要外面的包装。

export type HarnessDiagnostic = { severity: string; message: string };

const BLOCK = /<harness>\s*\n?([\s\S]*?)\n?\s*<\/harness>/g;
const LINE = /^\[(error|warning|info)\]\s?/;

/** 结果文本里的诊断（按出现顺序）；多行的说明（参数校验的清单）接在上一条后面 */
export function harnessDiagnostics(text: string | undefined): HarnessDiagnostic[] {
  const out: HarnessDiagnostic[] = [];
  for (const m of (text ?? "").matchAll(BLOCK)) {
    for (const line of m[1].split("\n")) {
      const head = LINE.exec(line);
      if (head) out.push({ severity: head[1], message: line.slice(head[0].length) });
      else if (out.length && line.trim()) out[out.length - 1].message += "\n" + line;
    }
  }
  return out;
}

/** 去掉诊断段的包装：段外的输出原样，诊断只留说明（每条一行）；没有诊断段时原样返回 */
export function unwrapHarness(text: string): string {
  if (!text.includes("<harness>")) return text;
  return text
    .replace(BLOCK, (_all, body: string) =>
      body
        .split("\n")
        .map((l) => l.replace(LINE, "").replace(/^Tool call blocked:\s*/, ""))
        .join("\n")
        .trim(),
    )
    .trim();
}

/** 这条结果是「调到这次对话里没有的工具」：返回工具名 */
export function unavailableToolName(text: string | undefined): string | null {
  const d = harnessDiagnostics(text);
  const m = d.length === 1 ? /^Tool (\S+) is not available$/.exec(d[0].message.trim()) : null;
  return m ? m[1] : null;
}

/** 运行停止时 harness 给没跑完的工具补的结果（「Tool x was aborted」）：不是失败，是没执行完 */
export function isAbortedToolResult(text: string | undefined): boolean {
  const d = harnessDiagnostics(text);
  return d.length === 1 && /^Tool \S+ was aborted$/.test(d[0].message.trim());
}

/** 参数校验失败（「Validation failed for tool "x": - a.b: must have …」） */
export function isInvalidArgumentsResult(text: string | undefined): boolean {
  return harnessDiagnostics(text).some((d) => /^Validation failed for tool\b/.test(d.message));
}
