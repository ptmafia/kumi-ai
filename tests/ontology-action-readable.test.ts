// 动作的句子（P1 N3）：前置条件、强制确认、集成动作、自动执行；三语。
import test from "node:test";
import assert from "node:assert/strict";
import { approvalSentence, automatableSentence, integrationActionSentence, preconditionSentence, type PropLite } from "../shared/ontology/action-readable.ts";

const props: PropLite[] = [
  { name: "status", title: "状态", type: "text" },
  { name: "daily_budget", title: "日预算", type: "currency" },
];

test("前置条件：比较、或者连起来的取值、没填 / 已填；认不出来是 null", () => {
  // 状态类属性的平台原值写成人话（界面扫描 M8），中文、日文加「」
  assert.equal(preconditionSentence("status != 'paused'", props, "zh"), "只在状态不是「已暂停」时才能执行");
  assert.equal(preconditionSentence("status == 'active' || status == 'enabled'", props, "zh"), "只在状态是「投放中」时才能执行", "active / enabled 是同一个说法：去重");
  assert.equal(preconditionSentence("status == 'paused' || status == 'archived'", props, "zh"), "只在状态是「已暂停」、「已归档」之一时才能执行");
  assert.equal(preconditionSentence("status != 'paused'", props, "en"), "Only when 状态 isn't Paused");
  assert.equal(preconditionSentence("status == 'paused'", props, "ja"), "状态が「停止中」のときだけ実行できます");
  // 不认识的值、不是状态类的属性：原样
  assert.equal(preconditionSentence("status == 'learning'", props, "zh"), "只在状态是 learning 时才能执行");
  assert.equal(preconditionSentence("daily_budget != null", props, "zh"), "只在日预算已填时才能执行");
  assert.equal(preconditionSentence("daily_budget > 1000", props, "en"), "Only when 日预算 is over 1,000");
  assert.equal(preconditionSentence("abs(daily_budget) > 1", props, "zh"), null);
  assert.equal(preconditionSentence("((", props, "zh"), null);
  assert.match(preconditionSentence("status == 'paused'", props, "ja")!, /状態|status|状态/);
});

test("强制确认、集成动作、自动执行：三语", () => {
  assert.equal(approvalSentence("调整超过 20% 时先请你确认", "zh"), "调整超过 20% 时先请你确认（自动运行也不跳过）");
  assert.equal(integrationActionSentence(["meta.update_campaign_status", "google_ads.mutate_campaign_status", "meta.update_campaign_budget"], "zh"), "会改 Meta、Google Ads 里的设置");
  assert.equal(integrationActionSentence(["meta.update_campaign_status"], "en"), "Changes settings in Meta");
  assert.equal(automatableSentence("en"), "Can run automatically in automated rules");
  for (const l of ["en", "ja"] as const) {
    assert.doesNotMatch(approvalSentence("x", l), /自动运行也不跳过/);
    assert.doesNotMatch(automatableSentence(l), /可在自动规则/);
  }
});

test("交给主管评审的卡片（ontology_action）不显示「这次必须由你确认」：评审已经替代了本人确认，评审人看到会以为要自己确认（P1 走查）", async () => {
  const { reviewPreview } = await import("../src/features/cards/bodies/ontologyActionModel.ts");
  const preview = { component: "diff", data: { rows: [], ontologyAction: { name: "adjust_campaign_budget", forcedNote: "调整超过 20% 时先请你确认", preconditions: [] } } } as never;
  const out = reviewPreview(preview) as unknown as { data: { ontologyAction: Record<string, unknown> } };
  assert.equal(out.data.ontologyAction.forcedNote, undefined);
  assert.equal(out.data.ontologyAction.name, "adjust_campaign_budget", "其余照旧");
  assert.equal((preview as unknown as { data: { ontologyAction: Record<string, unknown> } }).data.ontologyAction.forcedNote, "调整超过 20% 时先请你确认", "不改原对象");
  assert.equal(reviewPreview(undefined as never), undefined);
});

test("E10：广告活动的状态是带选项的单选——确认卡的前后值与前置条件写「投放中 / 已暂停」，不写平台原始取值（三语）", async () => {
  const { packOf, packSettingDefaults } = await import("../server/ontology/packs/index.ts");
  const RAW = /\b(?:active|paused|enabled|archived|deleted|removed)\b/; // 平台原始取值（小写）；英文界面的「Active」「Paused」是选项名
  const expect = { zh: ["投放中", "已暂停"], en: ["Active", "Paused"], ja: ["配信中", "停止中"] } as const;
  for (const lang of ["zh", "en", "ja"] as const) {
    for (const p of ["meta", "google_ads"] as const) {
      const def = packOf(p).fragment({ integration: p, settings: packSettingDefaults(p), locale: lang, timezone: "Asia/Shanghai", currency: "CNY" } as never);
      const status = def.types.find((t) => t.name === "campaign")!.properties.find((x) => x.name === "status")!;
      assert.equal(status.type, "single_select", `${p} ${lang}`);
      const label = (v: string) => status.options!.find((o) => o.value === v)?.label;
      assert.equal(label("paused"), expect[lang][1], `${p} ${lang} paused`);
      assert.equal(label(p === "meta" ? "active" : "enabled"), expect[lang][0], `${p} ${lang}`);
      for (const o of status.options!) assert.doesNotMatch(o.label ?? "", RAW, `${p} ${lang} 选项 ${o.value} 有人能读懂的名字`);
      const pause = def.actions!.find((a) => a.name === "pause_campaign")!;
      const s = preconditionSentence(pause.preconditions![0], [status as PropLite], lang)!;
      assert.ok(s.includes(expect[lang][1]), s);
      assert.doesNotMatch(s, RAW, s);
    }
  }
});
