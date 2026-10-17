// 第十三轮真实复测 q3b（session_d08deef1ad9f445e932804c99260192b）：模型按「最近 30 天」算了 9/17–10/16，没取全又补取了 9/25–10/16、10/7–10/16，
// 「我替你做了这些选择」把两段补取也写成了「按『最近 30 天』」——那是模型自己补取用的子区间，不是替用户做的选择（fix/trust-subrange）。
// 子区间完全落在已经列出的那一段里时不再单列，合到那一段下面写「其中 … 重新取过一次」；saidAs 照旧只给日期和用户说法对得上的那次。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assumptionsOf, type TrustCall } from "../shared/ontology/trust.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
const R13 = JSON.parse(readFileSync(new URL("./fixtures/trust/r13-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[] }>;
const calls = (q: string): TrustCall[] => R13[q].steps.map((s) => ({ id: s.id, tool: s.name, args: s.args ?? {}, result: s.text ?? "", details: s.details, ok: !s.isError }));

test("r13 q3b：补取的两段（9/25–10/16、10/7–10/16）落在「最近 30 天」9/17–10/16 里——不单列，合到那一段下面", () => {
  const ps = assumptionsOf(calls("q3b")).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(ps.map((p) => [p.arg, p.from, p.to]), [["last_30_days", "2026-09-17", "2026-10-16"]]);
  assert.deepEqual(ps[0].refetched, [{ from: "2026-09-25", to: "2026-10-16" }, { from: "2026-10-07", to: "2026-10-16" }]);
});

test("r13 q3b：界面写「其中 9/25–10/16、10/7–10/16 重新取过一次」", async () => {
  const { turnAssumptions } = await import("../src/features/conversation/assumptionView.ts");
  const steps = R13.q3b.steps.map((s) => ({ id: s.id, toolName: s.name, args: s.args, result: s.text, details: s.details, status: s.isError ? "error" : "done" }));
  const v = turnAssumptions(steps as never, "zh").find((x) => x.source.kind === "period")!;
  assert.match(v.why, /其中 9\/25–10\/16、10\/7–10\/16 重新取过一次/);
});

test("不是子区间的（另一段时间，和前面那段只是部分重叠或不重叠）照旧单列", () => {
  const base = calls("q3b");
  const main = base.find((c) => c.tool === "compute_metric" && c.args.period === "last_30_days")!;
  // 把一段补取改成延伸到范围外（9/10–9/20）：不是子区间
  const outside = base.map((c) => (c.id === base.find((x) => x.tool === "compute_metric" && (x.args as any).period?.from === "2026-09-25")!.id ? { ...c, result: String(c.result).replace(/"from": "2026-09-25"/, '"from": "2026-09-10"').replace(/"to": "2026-10-16"/, '"to": "2026-09-20"') } : c));
  void main;
  const ps = assumptionsOf(outside).filter((a) => a.kind === "period") as any[];
  assert.ok(ps.length >= 1);
  assert.ok(!ps.some((p) => p.from === "2026-09-25"));
  assert.ok(ps.some((p) => p.from === "2026-09-10" && p.to === "2026-09-20"), JSON.stringify(ps.map((p) => [p.from, p.to])));
});
