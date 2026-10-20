// show_card：声明式卡片（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.4）。
// 卡片规格与核对结果放在工具结果的 details（只给界面、随 toolResult 持久化进会话）；模型只拿到一句摘要——
// 展示了什么、数字核对的结果、没核对上时怎么改。纯展示、没有副作用：replay safe、不需要确认。
import { type KumiTool } from "../agent-types.ts";
import { Type } from "typebox";
import { childSpan } from "../telemetry";
import { parseCardSpec, prepareCardArgs } from "../../../shared/cards/schema.ts";
import { emptyColumnKeys, resolveCard } from "../../../shared/cards/resolve.ts";
import { SHOW_CARD_TYPES, type CardDetails, type ResolvedCard } from "../../../shared/cards/types.ts";
import { localizeCardLabels } from "../../../shared/cards/localize-labels.ts";
import { warningText } from "../../../shared/channel-rules.ts";
import { stepMarker } from "../../../shared/step-marker.ts";
import { isReviewableCard } from "../../../shared/reviews.ts";
import { onRunFinished } from "../run-hooks";
import { cardTexts, refuseLeaks } from "../text-guard.ts";
import { plainHumanText } from "../../../shared/human-text.ts";
import { stepSourcesFor, SHOW_CARD } from "./sources";
import { alignNote, alignRefs, alignRefusal } from "../../../shared/cards/ref-align.ts";
import { canonicalRefs } from "../../../shared/cards/step-refs.ts";
import { cardMetricConsistency, platformFieldsOf, platformReportedSteps } from "../../../shared/ontology/metric-consistency.ts";
import { refNearMisses } from "../../../shared/cards/card-text.ts";
import { metricVocab } from "../../ontology/tools.ts";
import type { ToolContext } from "../tools";
import { cardFactsOf, kpiBreakdownProblems, kpiBreakdownRefusal, rowLabelProblems, rowLabelRefusal, rowObjectProblems } from "../../../shared/cards/card-text.ts";
import { cardDeclaredRefusal, compareProblems, inferDeclarations, limitProblems, limitQuoteProblem, periodProblems, rowDateProblems, totalRowProblems } from "../../../shared/cards/declared.ts";
import { noteCardFacts } from "./card-facts.ts";
import { selectValueLabels } from "./select-labels.ts";
import { factsText, pairFactsAll } from "../../../shared/cards/compare-facts.ts";
import { fieldProblems, idNamesOf, inferFields } from "../../../shared/cards/field-semantics.ts";

export const MAX_CARDS_PER_RUN = 8;

/** 每次运行已经展示了几张卡片（运行结束清掉） */
const shown = new Map<string, number>();
/** 这次运行里已经给用户看过本体变更清单卡片（save_ontology / propose_ontology_changes / show_ontology_changes）的运行 */
const changesShown = new Set<string>();
/** 这次运行里上一张没核对上的卡片：哪几列 / 哪几项的数没有出处（下一张把它们删掉、不是改成引用时提醒模型） */
const flagged = new Map<string, { title: string; labels: string[] }>();
onRunFinished((e) => {
  shown.delete(e.runId);
  changesShown.delete(e.runId);
  flagged.delete(e.runId);
});

/** 没有出处的格子（data/rows/3/stock、data/items/0/value）→ 所在的列名 / 项名 */
export function unverifiedLabels(card: { type: string; data: unknown }, unverified: readonly string[]): string[] {
  const d = (card.data ?? {}) as { columns?: { key: string; label: string }[]; items?: { label?: string }[]; series?: { key: string; label: string }[] };
  const out = new Set<string>();
  for (const path of unverified) {
    const row = /^data\/rows\/\d+\/([^/]+)$/.exec(path);
    const item = /^data\/items\/(\d+)\//.exec(path);
    if (row) {
      const col = (d.columns ?? d.series ?? []).find((c) => c.key === row[1]);
      if (col?.label) out.add(col.label);
    } else if (item) {
      const it = d.items?.[Number(item[1])];
      if (it?.label) out.add(it.label);
    }
  }
  return [...out];
}

/** 卡片上现有的列名 / 项名 */
function labelsOf(card: { data: unknown }): Set<string> {
  const d = (card.data ?? {}) as { columns?: { label?: string }[]; items?: { label?: string }[]; series?: { label?: string }[] };
  return new Set([...(d.columns ?? []), ...(d.items ?? []), ...(d.series ?? [])].map((x) => x?.label ?? "").filter(Boolean));
}
/** 本体变更清单卡片展示过了：之后同一次运行里不再接受 checklist 卡片（模型常把同一批变更再做成「采纳 / 忽略」清单，真实模型走查 8） */
export const markChangesCardShown = (runId: string) => {
  if (runId) changesShown.add(runId);
};
/**
 * 只拦「把变更再做成采纳 / 忽略清单」的卡片：带要勾选 / 回复的按钮，或标题、条目在说变更。
 * 检查结果（run_ontology_checks 的 card）这类只读的清单照常放行（真实模型走查 10：检查结果被误拦）。
 */
export function looksLikeChangeList(spec: { title?: string; actions?: { kind?: string; requires?: string }[]; data?: unknown }): boolean {
  if ((spec.actions ?? []).some((a) => a.requires === "selection" || a.kind === "reply" || a.kind === "save")) return true;
  const items = ((spec.data as { items?: { text?: string }[] } | undefined)?.items ?? []).map((i) => i.text ?? "");
  // i18n-ignore：按模型写的标题认卡片用途
  const CHANGE = /变更|改动|采纳|忽略|要不要改|change|adopt|ignore|変更|採用/i;
  return CHANGE.test(spec.title ?? "") || (items.length > 0 && items.filter((x) => CHANGE.test(x)).length * 2 >= items.length);
}
/**
 * 卡片按钮不能代替写操作的确认卡（门槛 E01）：「确认暂停 / 执行 / Confirm」这类按钮只会发回一句话，真正的写操作仍要调写工具、过确认卡。
 * 模型拿卡片按钮问「确认吗」时退回，让它直接调写工具（系统弹确认卡）。
 */
// i18n-ignore：按模型写的按钮文字认用途
const CONFIRM_BUTTON = /确认|确定|执行|同意|批准|就这么办|^好的?$|confirm|approve|execute|go ahead|proceed|実行|承認|確定/i;
// i18n-ignore：同上
const WRITE_WORDS = /暂停|停掉|停止|启用|恢复|开启|关闭|删除|改预算|调预算|预算|出价|发布|发送|上线|下线|pause|resume|enable|disable|delete|budget|bid|publish|send|launch|一時停止|停止|再開|削除|予算|入札|公開|送信/i;
export function confirmsWrite(spec: { title?: string; subtitle?: string; actions?: { kind?: string; label?: string }[] }): boolean {
  const btns = (spec.actions ?? []).filter((a) => a.kind === "reply" && CONFIRM_BUTTON.test(a.label ?? ""));
  if (!btns.length) return false;
  return WRITE_WORDS.test([spec.title, spec.subtitle, ...btns.map((b) => b.label)].join(" "));
}
export const WRITE_BUTTON_REFUSAL =
  "卡片按钮不能用来确认写操作（暂停、改预算、发布、发送……）：按钮只会发回一句话，不会执行。直接调用对应的写工具（例如本体动作 onto_pause_campaign），系统会弹出确认卡，用户在卡上确认后才执行；要展示改动前后，可以先出一张没有确认按钮的 diff 卡片。";

export const DUPLICATE_CHANGES_CARD = "本体变更清单卡片已经给用户看过了（可以逐条看、发起评审）：不要再用 show_card 把这些变更做成「采纳 / 忽略」清单，用一两句话说明就行。";

const params = Type.Object({
  type: Type.Union(SHOW_CARD_TYPES.map((t) => Type.Literal(t)), { description: "卡片类型，见工具说明" }),
  title: Type.String({ maxLength: 80, description: "卡片标题" }),
  subtitle: Type.Optional(Type.String({ maxLength: 160, description: "Subtitle, e.g. the date range. Don't write comparisons here: declare compare and the card shows it" })),
  data: Type.Record(Type.String(), Type.Unknown(), { description: "按 type 的结构，见工具说明" }),
  sources: Type.Optional(
    Type.Array(Type.Object({ stepId: Type.String({ description: "工具结果开头 [step:…] 里的 id" }), label: Type.Optional(Type.String()) }), { maxItems: 10 }),
  ),
  actions: Type.Optional(
    Type.Array(
      Type.Object({
        id: Type.String(),
        label: Type.String({ maxLength: 20 }),
        kind: Type.Union([Type.Literal("reply"), Type.Literal("save"), Type.Literal("review"), Type.Literal("open")]),
        style: Type.Optional(Type.Union([Type.Literal("primary"), Type.Literal("default")])),
        requires: Type.Optional(Type.Literal("selection")),
        target: Type.Optional(Type.Unknown()),
      }),
      { maxItems: 4 },
    ),
  ),
  note: Type.Optional(Type.String({ maxLength: 300, description: "卡片下方的一句说明" })),
  compare: Type.Optional(Type.Object({ from: Type.String(), to: Type.String() }, { description: "The period this card compares against (YYYY-MM-DD), copied from that computation's period. The card writes \"vs …\" itself" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "How many items the user asked for (top / worst N): the card must show exactly this many rows (total rows excluded)" })),
  limitQuote: Type.Optional(Type.String({ maxLength: 200, description: "The user's exact words for N, copied in their language" })),
  lang: Type.Optional(Type.String({ maxLength: 20, description: "Language the card's text is in, i.e. your reply's language (BCP 47, e.g. \"es\", \"ko\"). Column names that are the ontology's Chinese names are shown in this language" })),
  highlights: Type.Optional(Type.Array(Type.Unknown(), { maxItems: 8, description: "Optional: { rows: [row indexes], column?, relation: highest|lowest|above|below|equal|increase|decrease|only, against?: { rows?, column?, value? } }" })),
});

// i18n-ignore：以下是给模型看的工具说明（中文，与其他内置工具一致）
const DESCRIPTION = [
  "在会话里用卡片展示结构化信息：要人查看、比较、选择、确认的数据、多个版本、问题清单。简单结论直接写文字，不要为一两个数字做卡片；关键结论仍写在回复里，结论只写一遍：调用 show_card 之前已经写了结论，卡片之后不要再重复，只补卡片之外的要点（卡片之前没写，就在卡片之后写）。",
  "每个工具结果开头有一行 [step:<id>]（<id> 是短编号，如 s3）。卡片里的数字必须来自工具结果：用 { \"$ref\": \"<id>#/JSON Pointer\" } 引用，派生指标（CTR、ROAS、CPA、环比）用 { \"$calc\": { \"op\": \"ratio\", \"args\": [值, 值] } }（op：sum / avg / min / max / ratio / diff / pct_change / share），不要自己算好再写；直接写的数字要在 sources 引用的结果里找得到。找不到出处的数字会让整张卡片改用文字显示。",
  "sources 的 stepId 只能取工具结果开头 [step:…] 里的 id，不能用 show_card 自己的 id 或附件 id（写了卡片的 id 会被忽略）。用户上传的数据文件（CSV / TSV / XLSX / JSON）本身不算出处：附件先用 read_attachment 读成行（引用的资产用 read_reference），再用 $ref 引用那次结果里的值，例如 { \"$ref\": \"<id>#/rows/3/revenue\" }。",
  "页面、正文这类纯文本结果没法用 $ref 指进去：把原文里的数字直接写进 $calc 的参数，例如 { \"$calc\": { \"op\": \"sum\", \"args\": [52000, 61000] } }，并在 sources 里写上那次结果的 id；每个数字都要在原文里出现过。",
  "data 直接传对象，不要先转成 JSON 字符串。",
  "type 与 data：",
  "kpi：{ items[1..6]: { label, value, unit?, compare?: { value, label, period? }, goodWhen?: up|down, period?, field? } }。unit 写 currency:<币种代码>、percent，或计量单位文字，例如「次」「人」；不要猜币种：不知道单位（例如数据里没写币种）就不设 unit，unit 里也不要写说明文字（如「（币种未标注）」），要说明就写在 subtitle 或 note。compare.value 是对比期的原值（不是变化率，界面会自己算变化）",
  "table：{ columns[1..12]: { key, label, type: text|number|currency|percent|date|link, priority?: 1..3（用户问到的指标列标 1；放不下的列收进每行的「更多」，数字列优先显示）, period?, field? }, rows: 行数组（≤200）或 { $ref: \"<id>#/rows\", map: { 列 key: \"/行内字段\" } }, select?: none|single|multi }",
  "chart：{ kind: line|bar|stacked_bar|donut, x: { key, label, type: category|time }, series[1..8]: { key, label, unit?, period?, field? }, rows（≤366，可整行 $ref + map）, unit? }。系列单位不同（花费是金额、ROAS 是倍数）时各写 series[].unit；量级差 10 倍以上的系列界面会自动画在右轴上",
  "compare：{ items[2..12]: { id, title, body（Markdown ≤2000）, image?, meta?: [{ label, value }], tags? }, select?: single|multi, score?: none|stars }——多版本文案 / 素材选稿。让用户挑版本用 select: single（可多选时用 multi），要打分用 score: stars",
  "checklist：{ items[1..50]: { id, text, detail?, severity?: high|medium|low|ok } }——问题清单，用户逐条采纳 / 忽略；已经通过、不用处理的项写 severity: ok（显示「通过」，不带采纳 / 忽略）",
  "timeline：{ items[1..60]: { id, start, end?, title, channel?, status? } }",
  "diff：{ rows[1..30]: { label, before, after, unit? } }——预算 / 出价 / 配置变更",
  "meta_ad：{ pageName, placement: feed|story, primaryText, headline?, description?, media[1..10]: 图片, cta, linkUrl, displayUrl? }",
  "google_ad：{ type: responsive_search, headlines[3..15], descriptions[2..4], finalUrl, path1?, path2?, sitelinks? }",
  "email：{ fromName, fromAddress, subject, preheader?, html?, text?, recipients?, sendAt?, unsubscribeUrl?（退订链接或发送平台的占位符） }",
  "channel_post：{ platform, account, text, media?, link?, scheduledAt? }",
  "图片写 { assetId } 或 { url }（https，且出现在本会话的工具结果或引用里）。",
  "actions（≤4）：{ id, label（≤20，写动作本身）, kind: reply（把用户在卡片上的选择发回给你）| save（存进资产库）| review（请同事评审这张卡片，只对 compare / checklist / 渠道预览卡片有效，点了由用户选评审人）| open（target: { assetId } 或 { url }）, style?: primary, requires?: selection }。按钮不会直接执行任何操作。requires: selection 的按钮要等用户选了才能点，所以卡片必须设 select（table / compare 的 select: single 或 multi）。",
  "Rows from one result: let the system build them — rows: { \"$ref\": \"s3#/rows\", \"map\": { \"day\": \"/date\", \"spend\": \"/value\" } } (one line for the whole table or chart instead of one $ref per cell). Write rows one by one only when they combine several results.",
  "Card fields checked against the data (the server fills period / field / _date from your $ref; write them only when you want them checked):",
  "- \"_role\": \"total\" in a table row = a total / summary row (only total rows may reference a result's total).",
  "- On the card: compare {from,to} = the period compared against; limit = how many items the user asked for (top / worst N).",
  `一次运行最多 ${MAX_CARDS_PER_RUN} 张卡片；同一份数据不要既出表又出图再复述。卡片里已经有的数字，回复里不要再列成表，只写结论和下一步。`,
].join("\n");

/** 工具的显示名（给模型的说明里用，写不出时用工具名） */
function tc_label(tc: ToolContext, tool: string): string {
  return tc.labels.get(tool) ?? tool;
}

export function showCardTool(): KumiTool<ToolContext, typeof params, CardDetails> {
  return {
    name: SHOW_CARD,
    label: "展示卡片",
    description: DESCRIPTION,
    parameters: params,
    executionMode: "sequential",
    durableReplay: "safe",
    prepareArguments: (raw: unknown) => prepareCardArgs(raw) as any,
    async execute(toolCallId, raw, _onUpdate, toolContext, _invocation, context) {
      context.abortSignal?.throwIfAborted();
      const parsed = parseCardSpec(raw);
      if (!parsed.ok) throw new Error(`卡片参数不对：${parsed.error}`);
      // i18n-ignore：给模型看的工具错误
      if (parsed.spec.type === "checklist" && changesShown.has(toolContext.runId) && looksLikeChangeList(parsed.spec)) throw new Error(DUPLICATE_CHANGES_CARD);
      // i18n-ignore：给模型看的工具错误
      if (confirmsWrite(parsed.spec)) throw new Error(WRITE_BUTTON_REFUSAL);
      const stepSources = await stepSourcesFor(toolContext, context);
      // 短步骤编号（[step:s3]）先换回真实调用号：核对、保存、审计都按真实调用号（feat/card-speed）
      parsed.spec = canonicalRefs(parsed.spec, stepSources.canonical);
      // 引用的编号抄成了相邻的另一次调用（不是取数结果）：这一轮只有一次取数能和列名的期间、指标对上时自动对正，有歧义就退回、
      // 写明每次计算的完整编号（真实复测 r10 q10：上周那一列引用了 set_task_title，退回 7 次没改对）
      const aligned = alignRefs(parsed.spec, stepSources.steps());
      // i18n-ignore：给模型看的工具错误
      if (aligned.ambiguous.length) throw new Error(alignRefusal(aligned.ambiguous));
      if (aligned.realigned.length) parsed.spec = aligned.spec;
      // 一行的对象名和它引用的结果行对不上（数字挂到了别的对象名下）：当场退回，写明该引用哪一行（2026-10-14 走查 P0-2）
      // 一行的几个数引用了不同结果里不同对象的行（真实复测 r14：手工拼两次计算，同一活动在两张卡上一个 1 一个 0）：同样退回
      const labeled = rowLabelProblems(parsed.spec, stepSources.lookup);
      const mislabeled = labeled.length ? labeled : rowObjectProblems(parsed.spec, stepSources.lookup);
      // i18n-ignore：给模型看的工具错误
      if (mislabeled.length) throw new Error(rowLabelRefusal(mislabeled));
      // 指标卡逐个列了分组结果、又放了合计，却没列全（真实复测 r11 q9：7 个配色只列了 5 个，剩下的写进说明）
      const kpiPartial = kpiBreakdownProblems(parsed.spec, stepSources.lookup);
      // i18n-ignore：给模型看的工具错误
      if (kpiPartial.length) throw new Error(kpiBreakdownRefusal(kpiPartial));
      // 结构声明和引用的计算对不上（语言无关设计 WP5，shared/cards/declared.ts），一次退回全部：列声明的 period 和引用的计算期间不同
      // （两列挂反，真实复测 r3 q7）、行的 _date 和引用的结果行日期不同（r5 q8、r10 q8）、对象行引用合计（r7 q4b）、列声明的 field 和
      // 按下标引用的字段不同（10b）、行数不等于 limit、compare 的期间卡片里没有；缺了必要的声明也在这里退回
      const steps = stepSources.steps().filter((x) => x.ok).map((x) => x.stepId);
      const declared = [
        ...periodProblems(parsed.spec, stepSources.lookup, steps),
        ...rowDateProblems(parsed.spec, stepSources.lookup),
        ...totalRowProblems(parsed.spec, stepSources.lookup),
        ...fieldProblems(parsed.spec, stepSources.lookup, idNamesOf(stepSources.values())),
        ...limitProblems(parsed.spec, stepSources.lookup),
        ...compareProblems(parsed.spec, stepSources.lookup),
      ];
      if (declared.length) throw new Error(cardDeclaredRefusal(declared));
      // limitQuote 对不上用户的话：只记在 span 上，不退回（见 limitQuoteProblem）
      const quoteBad = limitQuoteProblem(parsed.spec, stepSources.userTexts());
      // 卡片上给人看的文字（标题、副标题、列名、文字格）露了实现细节：当场退回改写（工具层，不占运行保护的提醒名额；稳定性反馈 I1）
      refuseLeaks(toolContext, SHOW_CARD, "卡片", cardTexts(parsed.spec), columnKeys(parsed.spec.data));
      // 标题、副标题、列名、系列名是纯文字：去掉 Markdown 记号与当文字写出的标记（「**ROAS** 走势」→「ROAS 走势」）
      plainCardLabels(parsed.spec);
      const count = (shown.get(toolContext.runId) ?? 0) + 1;
      if (count > MAX_CARDS_PER_RUN) throw new Error(`这次已经展示了 ${MAX_CARDS_PER_RUN} 张卡片，把内容合并进已有卡片，或用文字说明`);
      shown.set(toolContext.runId, count);
      // 模型没写、能从引用推出的声明由服务端补（期间、字段、行的日期），随卡片保存给后面的核对与界面用
      const spec = inferFields(inferDeclarations(parsed.spec, stepSources.lookup), stepSources.lookup);
      const { card, verification } = await childSpan(
        context,
        { name: "kumi.card.verify", attributes: { toolCallId, type: spec.type } },
        async (span) => {
          const { lookup, knownUrls } = stepSources;
          // sources 里写了卡片自己（或别的 show_card）的 id：静默忽略，不算无效出处（卡片不是数据，模型常顺手写上自己的 id）
          const isCard = (id: string) => id === toolCallId || !!lookup(id)?.card;
          const out = resolveCard(spec.sources?.some((x) => isCard(x.stepId)) ? { ...spec, sources: spec.sources.filter((x) => !isCard(x.stepId)) } : spec, lookup, { knownUrls });
          // 绑了本体：标了指标名的数字有没有引用同一指标的 compute_metric 结果（评估指标 metric_consistency）；
          // 标了自有口径指标名、引用的却是平台自报字段的出处，底部加「平台口径」
          if (toolContext.ontology) {
            const mc = cardMetricConsistency(spec, lookup, metricVocab(toolContext.ontology));
            if (mc.labeled) out.verification.metricConsistency = { labeled: mc.labeled, consistent: mc.consistent };
            // 「平台口径」按出处：数字来自平台自报的属性或集成动作的原始结果才标，不看标签里有没有指标名（M2-9 验收）
            const rt = toolContext.ontology;
            const isPlatform = platformFieldsOf(
              [...rt.metrics.values()].map((m) => ({ ...m.def, name: m.name })),
              [...rt.measures.values()].map((m) => ({ ...m, name: m.fullName })),
            );
            const platformSteps = platformReportedSteps(spec, lookup, isPlatform);
            for (const s of out.card.sources) if (platformSteps.includes(s.stepId) && !s.metric) s.platformReported = true;
          }
          span.setAttributes({ status: out.verification.status, checked: out.verification.checked, unverified: out.verification.unverified.length, invalidSources: out.verification.invalidSources.length, ...(quoteBad ? { limitQuote: quoteBad.code } : {}) });
          return out;
        },
      );
      // 两期逐行对比的事实（哪几天高、低、持平、只有谁、差得最多的；feat/trust-period-facts）：写进结果让模型照着写，运行保护拦写错的高低说法
      // 每个指标各一份（r14：一张表花费、ROAS 各一对，以前只给第一对）
      const allPairs = pairFactsAll(spec, card, stepSources.lookup);
      const facts0 = cardFactsOf(card, verification.unverified);
      const facts = allPairs.length ? { ...(facts0 ?? { title: card.title, rows: [], columnSums: [], numbers: [] }), pairs: allPairs } : facts0;
      if (facts) noteCardFacts(toolContext.runId, facts);
      // review（发起评审）只在能评审的卡片上有意义：compare、checklist、渠道预览；别的卡片上写了也不显示
      if (!isReviewableCard(card.type)) card.actions = card.actions.filter((a) => a.kind !== "review");
      const v = verification;
      // 引用到的单选属性原值（「paused」）显示成本体里的选项名、按界面语言（真实复测 r15）
      if (toolContext.ontology) {
        const { basisLang } = await import("../../ontology/basis.ts");
        selectValueLabels(spec, card, stepSources.lookup, toolContext.ontology, await basisLang(toolContext));
      }
      if (aligned.realigned.length) card.realigned = aligned.realigned;
      const parts = [`已展示卡片「${card.title}」（${card.type}）${stepMarker(toolCallId)}`];
      for (const p of allPairs) parts.push(factsText(p));
      if (aligned.realigned.length) parts.push(alignNote(aligned.realigned));
      if (v.status === "verified") parts.push(`数字核对：${v.checked} 个全部有出处`);
      else if (v.status === "degraded")
        parts.push(
          card.type === "table"
            ? `数字核对：${v.unverified.length} 个格子没有找到出处，卡片上已经标出这几个格子：${v.unverified.slice(0, 12).join("、")}。要修正就用同一个标题重新调用 show_card（用 $ref 引用工具结果里的值），新卡片会替换这张（只重发卡片、不写正文：这一次只调用 show_card，不用跟用户解释改了什么；还没写的回答放在重发之后）；不要换个标题再出一张同样的表`
            : `数字核对：${v.unverified.length} 个数字没有找到出处，已改用文字显示：${v.unverified.slice(0, 12).join("、")}。部分数字未核对，请用同一个标题、用 $ref 重新调用 show_card（引用工具结果里的值，或在 sources 里补上出处），新卡片会替换这张（只重发卡片、不写正文：这一次只调用 show_card，不用跟用户解释改了什么；还没写的回答放在重发之后）`,
        );
      else parts.push("卡片里没有要核对的数字");
      // 卡片上没显示出数（引用写错、整列空）或数字没核对上：正文要把用户要的数写出来，不能靠「有表格时不再逐条列」省掉（乔布斯评审跟进，稳定性对照 Q2-7days）
      const missingNumbers = cardNumbersMissingNote(card.type, v.status);
      if (missingNumbers) parts.push(missingNumbers);
      const mc = v.metricConsistency;
      if (mc && mc.consistent < mc.labeled)
        parts.push(`指标口径：${mc.labeled} 个标了指标名的数字里有 ${mc.labeled - mc.consistent} 个不是 compute_metric 算出来的（直接写的、自己算的或平台自报的）。指标数字请用 $ref 引用 compute_metric 结果里的 value，再调用 show_card（只重发卡片、不写正文：这一次只调用 show_card，不用跟用户解释改了什么；还没写的回答放在重发之后）`);
      // 声明了却每行都空的列（界面会藏起来）：让模型补上或去掉
      if (card.type === "table") {
        const t = card.data as { columns: { key: string; label: string }[]; rows: Record<string, unknown>[] };
        const empty = new Set(emptyColumnKeys(t.columns, t.rows as never));
        for (const c of t.columns.filter((x) => empty.has(x.key))) parts.push(`列「${c.label}」没有任何值，界面不显示这一列：补上数据（派生指标用 $calc）重新调用 show_card，或者去掉这一列`);
      }
      if (v.invalidSources.length) parts.push(`这些出处无效（找不到，或是出错的结果、卡片本身）：${v.invalidSources.join("、")}`);
      // 引用的不是取数结果、编号只差末位的相邻步骤才是（真实复测 r2 q7：…370 是设置任务标题，…371 才是计算结果）
      const near = refNearMisses(spec, stepSources.lookup);
      // i18n-ignore：给模型看的说明
      if (near.length) parts.push(`这些 $ref 引用的不是取数结果：${near.map((x) => `${x.stepId}（${tc_label(toolContext, x.tool)}）——是不是 ${x.suggest}？`).join("；")}。核对编号后用同一个标题重新调用 show_card`);
      // 引用到没取全的日子：界面上写「只取到一部分 / 没取到」，不算没有出处（真实复测 r2 q8）
      const gapCount = Object.keys(card.gaps ?? {}).length;
      // i18n-ignore：给模型看的说明
      if (gapCount) parts.push(`有 ${gapCount} 个格子引用的是没取全的日子（只取到一部分 / 没取到），界面上已照实标出、不显示成 0；回答里也照这样说，不要补数`);
      if (card.warnings.length) parts.push(`渠道提示：${card.warnings.map(warningText).join("；")}`);
      // 上一张卡片有没有出处的数，这一张只是把那几列 / 那几项删掉了：问题没有解决（真实复测 r5 q4b：换个标题重发一张没有数字列的卡）
      const prev = flagged.get(toolContext.runId);
      if (prev) {
        const now = labelsOf(card);
        const dropped = prev.labels.filter((l) => !now.has(l));
        // i18n-ignore：给模型看的说明
        if (dropped.length) parts.push(`上一张卡片「${prev.title}」里没有出处的「${dropped.join("」「")}」这次被删掉了，数字问题没有解决：那些数不能当这一轮的数写进回答；要这些数就用 compute_metric 算（按对象本身分组，例如每件商品一行），再用 $ref 引用重新出卡`);
      }
      if (v.status === "degraded") {
        const labels = unverifiedLabels(card, v.unverified);
        if (labels.length) flagged.set(toolContext.runId, { title: card.title, labels });
      } else if (prev) flagged.delete(toolContext.runId);
      return { content: [{ type: "text", text: parts.join("；") }], details: { kind: "card", v: 1, card: await uiLabels(toolContext, card, parsed.spec.lang), verification } };
    },
  };
}

/**
 * 数据类卡片（表格、图表、指标卡）没有显示出数字，或有数字没核对上：给模型的说明——这时「有表格时正文不再逐条列」不适用，
 * 回答里要把用户要的数照工具结果写出来。别的卡片（文案、清单…）没有数字是正常的，返回 null
 */
export function cardNumbersMissingNote(type: string, status: string): string | null {
  if (!["table", "chart", "kpi", "diff"].includes(type)) return null;
  // i18n-ignore：给模型看的说明
  if (status === "no_numbers") return "这张卡片上没有显示出任何数（引用没写对，用户看到的是空卡片）：用 $ref 逐行引用工具结果重发卡片；回答里照工具结果把用户要的数写出来，不要说「见卡片 / 见表」";
  // i18n-ignore：给模型看的说明
  if (status === "degraded") return "这张卡片有数字没核对上：重发卡片之前，回答里照工具结果把用户要的数写出来，不要只说「见卡片 / 见表」";
  return null;
}

/** 卡片的标题、副标题、列名、系列名、坐标名改成纯文字（就地改） */
function plainCardLabels(spec: { title: string; subtitle?: string; data: Record<string, unknown> }): void {
  const plain = (v: unknown) => (typeof v === "string" ? plainHumanText(v).replace(/\s+/g, " ") || v : v);
  spec.title = plain(spec.title) as string;
  if (spec.subtitle !== undefined) spec.subtitle = plain(spec.subtitle) as string;
  const d = spec.data as { columns?: { label?: unknown }[]; series?: { label?: unknown }[]; x?: { label?: unknown } };
  for (const c of Array.isArray(d.columns) ? d.columns : []) if (c && typeof c === "object") c.label = plain(c.label);
  for (const c of Array.isArray(d.series) ? d.series : []) if (c && typeof c === "object") c.label = plain(c.label);
  if (d.x && typeof d.x === "object") d.x.label = plain(d.x.label);
}

/** 声明的卡片语言 → 词表用的语言代码（「es-MX」→「es」；写得不像语言代码的不认） */
function cardLang(v: string | undefined): string | null {
  const base = String(v ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(base) ? base : null;
}

/** 测试用 */
export const cardLabelLangForTests = cardLang;

/** 表格的列键（列名写成列键就是露了字段名；#32 只认已知的名字） */
function columnKeys(data: unknown): string[] {
  const cols = (data as { columns?: { key?: unknown }[] } | null | undefined)?.columns;
  return Array.isArray(cols) ? cols.flatMap((c) => (typeof c?.key === "string" ? [c.key] : [])) : [];
}

/**
 * 给人看的卡片（details）里，列名 / 系列名 / 指标项整个是本体中文叫法的，按界面语言换成本体生成的叫法（真实复测 r14 P1-1，
 * shared/cards/localize-labels.ts）。界面语言按发起人（basisLang），不猜提问的语言；给模型的结果文字不变。出错照原样
 */
async function uiLabels(tc: ToolContext, card: ResolvedCard, declared?: string): Promise<ResolvedCard> {
  if (!tc.ontology || (card.type !== "table" && card.type !== "chart" && card.type !== "kpi")) return card;
  try {
    const { basisLang } = await import("../../ontology/basis.ts");
    // 模型声明了卡片的语言就按它（真实复测 r15：中文界面下西语提问，卡片列名是本体的中文「广告活动 / 转化价值 / 花费」）；没声明按发起人的界面语言
    const lang = cardLang(declared) ?? (await basisLang(tc));
    if (lang === "zh") return card;
    const { termDict } = await import("../../ontology/name-labels.ts");
    return localizeCardLabels(card, lang, termDict(tc.ontology, lang));
  } catch (e) {
    console.warn("[cards] 列名按界面语言换叫法失败：" + (e instanceof Error ? e.message : String(e)));
    return card;
  }
}
