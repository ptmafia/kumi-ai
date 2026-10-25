// 「检查变化」结果的界面逻辑（计划 M2-7）：按已自动应用 / 待处理 / 提醒分组、没有变化、交给助手的预填。
import test from "node:test";
import assert from "node:assert/strict";
import { assistantPrefill, driftSections } from "../src/features/ontology/driftModel.ts";
import type { DriftItem, DriftReport } from "../shared/ontology/drift.ts";

const item = (id: string, status: DriftItem["status"], message: string, params?: Record<string, string>): DriftItem => ({ id, kind: "field_added", status, text: { message, params } });
const report = (items: DriftItem[]): DriftReport => ({ at: 1, by: "u", v: 2, items, autoApplied: null, sources: 3 });

test("分组：待处理以服务端算的为准，已自动应用与提醒取最近一次检查", () => {
  const applied = item("a", "applied", "{platform} 新增了「{field}」字段，已自动加进{type}", { platform: "Meta", field: "覆盖人数", type: "广告活动" });
  const pend = item("p", "pending", "x");
  const s = driftSections(report([applied, pend, item("i", "info", "y")]), []);
  assert.deepEqual(s.applied.map((l) => l.text), ["Meta 新增了「覆盖人数」字段，已自动加进广告活动"]);
  assert.equal(s.pending.length, 0, "草稿里已经处理掉的不算");
  assert.equal(s.info.length, 1);
  assert.equal(s.clear, false);
  assert.equal(driftSections(report([]), []).clear, true);
  assert.equal(driftSections(null, []).clear, false, "没检查过不说「没有变化」");
});

test("交给助手：带本体名、id 与逐条待处理", () => {
  const s = driftSections(report([]), [item("p1", "pending", "第一条"), item("p2", "pending", "第二条")]);
  const text = assistantPrefill("公共本体", "core", s.pending);
  assert.match(text, /处理「公共本体」（core）检查变化发现的 2 项待处理/);
  assert.match(text, /1\. 第一条\n2\. 第二条/);
});

test("句子里的名字是用户内容：notePhrase 只翻带 build:: 语境的参数，名字原样作参数（界面用 <Say> 标成 data-user-content）", async () => {
  const { notePhrase } = await import("../src/features/ontology/driftModel.ts");
  const p = notePhrase({ message: "{platform} 的「{field}」从{before}变成了{after}，{type}的「{prop}」可能算不对", params: { platform: "Meta", field: "objective", before: "build::文字", after: "build::数字", type: "广告活动", prop: "营销目标" } }, "en");
  assert.equal(p.source, "{platform} 的「{field}」从{before}变成了{after}，{type}的「{prop}」可能算不对");
  assert.equal(p.params.type, "广告活动");
  assert.equal(p.params.before, "text");
  assert.equal(p.params.after, "number");
  assert.equal(notePhrase({ message: "x", params: { before: "build::文字" } }, "zh").params.before, "文字");
});

test("检查变化与分组规则面板：带名字的句子不经 t() 拼进模板（英文里会夹进中文类型名），一律走 <Say>", async () => {
  const { readFileSync } = await import("node:fs");
  for (const f of ["src/features/ontology/DriftPanel.tsx", "src/features/ontology/GroupingPanel.tsx"]) {
    const src = readFileSync(f, "utf8");
    const bad = [...src.matchAll(/\bt\(\s*"[^"]*\{(member|target|type|name|prop|names)\}[^"]*"/g)].map((m) => m[0]);
    assert.deepEqual(bad, [], `${f} 里用 t() 拼了名字`);
    assert.ok(!/noteText\(/.test(src), `${f} 里直接 noteText 成纯文字（名字没标用户内容）`);
  }
});

test("「检查变化」之后概览「待处理」跟着刷新：检查结果写在草稿的构建元数据里、不改 draftHash，待处理不能只靠 draftHash 变化才重读（P1 走查：检查出缺的指标后，上面的「待处理」直到刷新页面才出现）", async () => {
  const { readFileSync } = await import("node:fs");
  const drift = readFileSync("src/features/ontology/DriftPanel.tsx", "utf8");
  const changes = readFileSync("src/features/ontology/ChangesPanel.tsx", "utf8");
  const { ONTOLOGY_PENDING_EVENT } = await import("../src/features/ontology/driftModel.ts");
  assert.equal(typeof ONTOLOGY_PENDING_EVENT, "string");
  const notifies = drift.match(/notifyPendingChanged\(\)/g)?.length ?? 0;
  assert.ok(notifies >= 3, `DriftPanel 在检查、撤销别名、撤销自动应用之后都要通知（现在 ${notifies} 处）`);
  assert.match(changes, /addEventListener\(ONTOLOGY_PENDING_EVENT/, "ChangesPanel 要听这个事件重读待处理");
});

test("概览「待处理」只有检查变化的发现时：不写变更的说明，不说「另有」（P1 营销人员通读：标题 1 项、框里却说「另有 1 项」，像总共 2 项）", async () => {
  const { pendingFindingsLine } = await import("../src/features/ontology/driftModel.ts");
  assert.equal(pendingFindingsLine(1, false), "1 项是检查变化的发现，到下方「检查变化」里处理");
  assert.equal(pendingFindingsLine(2, true), "另有 2 项是检查变化的发现，见下方「检查变化」");
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/features/ontology/ChangesPanel.tsx", "utf8");
  assert.match(src, /description=\{view\.groups\.length > 0 \|\| view\.review \?/, "没有变更时不写变更的说明");
});

test("撤销自动应用的确认按钮用「撤销操作」的译法（en Undo），不是吊销链接的 Revoke", async () => {
  const { readFileSync } = await import("node:fs");
  const drift = readFileSync("src/features/ontology/DriftPanel.tsx", "utf8");
  assert.doesNotMatch(drift, /confirmLabel=\{t\("撤销"\)\}/);
  const { DICTS } = await import("../shared/i18n/locales/index.ts");
  assert.match(drift, /confirmLabel=\{t\("undo::撤销"\)\}/);
  assert.equal(DICTS.en["undo::撤销"], "Undo");
});
