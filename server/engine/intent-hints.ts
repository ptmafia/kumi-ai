// Kumi 一条消息开始时的隐藏提示（发布门槛 A / D / J 类的「轻量前置判断」；不用分类器，R9 结论）：
//   - 场景：只有一个场景可能相关时提示它；意图判断判定几个都可能时给现成的提问表单；系统没能确定时把候选交给模型判断（server/ontology/scene-ask.ts）；
//   - 口径：这句话提到了有多个口径的指标、又没指明口径时，把口径字段并进同一张提问表单（server/ontology/basis.ts）；
//   - 搭建 / 自动化 / 子任务 / 今天 / 要接平台：命中明确的说法（中英日快路）或意图判断判出这一类时，提示第一步调哪个工具（WP13，见 intentKindsOf）；
//   - 常驻的「已接 / 未接平台」（server/engine/platform-status.ts）：每条消息都带，问到没接的平台由模型按整句话判断（任何语言）。
// 意图判断（server/engine/decide/kinds/intent.ts）拿不准、超时、出错、关着时不给强提示，只有快路和常驻信息——功能照常（工具都在，说明写在工具上）。
// 都放在一个 <ontology_hint> 块里（语言判断、记录里的隐藏类型都按这个块认，见 language-reminder.ts 的 MODEL_BLOCKS）。
// 提示只是参考；compute_metric / query_objects 另有服务端闸，提示没起作用时也不会不问就算。
import { runOf } from "./run-context.ts";
import type { OntologyRuntime } from "../ontology/runtime.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { ONTOLOGY_HINT_END, ONTOLOGY_HINT_START, ontologyHintText } from "../ontology/kumi-scope.ts";
import { basisField, basisInputs, basisPlacement, measuresAsMetricParts, memoryResolvedFamilies, metricPartsHint, metricsNamedBySynonym, teamResolvedFamilies, unresolvedFamilies } from "../ontology/basis.ts";
import { basisScopeIds, coreOption, needsSceneAsk, sceneNote, sceneQuestionField, submitSceneAsk } from "../ontology/scene-ask.ts";
import { candidateEn } from "../ontology/candidate-en.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { activeBuild, buildIntentHint, explicitBuildKind, type ModulesOn } from "./build-modes.ts";
import { foreignReplyNamesNote, glossaryFor, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import { splitUserContent } from "../../shared/references.ts";
import { assetHints } from "./workspace-assets.ts";
import { automationHintPlan, automationIntent, type AutomationIntent } from "../../shared/automation-intent.ts";
import { SUBTASK_TOOL, subtaskIntent, subtaskIntentHint, type SubtaskIntent } from "../../shared/subtasks.ts";
import { fastHint, fastPlanOf } from "./fast-answer.ts";
import { namedPlatforms, platformOfIntent, type PlatformName } from "../../shared/platform-names.ts";
import { platformStatus, platformStatusLine } from "./platform-status.ts";
import { submitIntent, type IntentNow } from "./decide/submit.ts";
import type { SessionBuildKind } from "../../shared/types.ts";
import { TODAY_TOOL, TODAY_TOOL_LABEL, todayHint, todayPlanOf } from "./today-answer.ts";
import { memoryDefinitionHits, memoryFormatEntries, type MemoryEntry, type MemoryStructure } from "../../shared/personal-memory.ts";

const ASK_TITLE: Record<TermLang, string> = { zh: "先确认一下", en: "A quick check first", ja: "先に確認させてください" };

/** 这次运行的提示正文（不带外层标签）；没有要提示的返回 null */
export async function kumiTurnHintBody(runId: string, text: string): Promise<string | null> {
  const rec = runOf(runId);
  if (!rec || rec.parentRunId) return null;
  const tc = rec.tc;
  // 首页「今天」（server/engine/today-answer.ts）：系统已经先做了 today_brief，只给这一段提示（不再提示先问场景 / 口径）
  const today = todayPlanOf(runId);
  if (today) return todayHint(today);
  const userText = tc.userText ?? text;
  const parts: string[] = [];
  const kumi = !!tc.effectiveCfg && isKumiConfig(tc.effectiveCfg) && rec.mention?.role !== "mentioned";
  // 「等你处理」里点「补上」开的连接会话的第一轮：来源写进提示（第一句不再带「（来自「等你处理」的建议补上）」，会话页顶部是横幅）
  if (kumi) {
    const { fillHintFor } = await import("../suggestions/fill.ts");
    const fill = await fillHintFor(tc.ctx.workspaceId, rec.sessionId).catch(() => null);
    if (fill) parts.push(fill);
  }

  // 用户 @ 了数据表 / 文件：以它为准，不再去本体取同样的数（门槛 I06）
  const refs = splitUserContent(text).refs.filter((r) => r.kind === "table" || r.kind === "file" || r.kind === "page");
  // i18n-ignore：给模型看的提示
  if (refs.length) parts.push(`用户 @ 了${refs.map((r) => `「${r.name}」`).join("、")}：就用它回答（数据表用 query_table，文件、页面用 read_reference），不要再用 compute_metric / query_objects 去本体取同样的数；回答里写明出处是这份资产。`);
  // 没有 @、但说出了数据表 / 文件的完整名字（「10 月投放表里花费前 5 的活动」）：同样按点名处理，不问场景和口径（门槛 I02）
  const named = refs.length ? [] : await namedDataAssets(tc.ctx, userText);
  // i18n-ignore：给模型看的提示
  if (named.length) parts.push(`用户说的是工作空间里的${named.map((r) => `「${r.name}」（${r.kind === "table" ? "数据表" : "文件"}，id: ${r.id}）`).join("、")}：就用它回答（数据表用 query_table 查，排序、汇总都在查询里做；文件用 read_reference），不要问用哪个场景或口径，也不要用 compute_metric / query_objects 去本体取同样的数；回答里写明出处是这份资产。`);
  // 意图判断（提交时发起，server/engine/decide/submit.ts）：系统已经代答头几轮的运行（快速通道、先接后答）不为它多等，只看已经到了的结果
  const { connectPlanOf } = await import("./connect-first.ts");
  const prefilled = !!fastPlanOf(runId) || !!connectPlanOf(runId);
  const intent = await submitIntent(tc, { wait: !prefilled });
  // 常驻的「已接 / 未接平台」（审计 #46）：Kumi 自己的对话、不在搭建里时带；问到没接的平台怎么答写在这一行里，由模型按整句话判断。
  // 意图判断有把握地判成别的事、话里又没点名任何平台时省掉（稳定性对照：「双 11 的花费」这类问法带上它会多查一次本体、首字变慢）；
  // 拿不准 / 超时 / 关着、点名了平台、要接平台 / 接数据 / 模糊的愿望时都带
  const status = kumi && !activeBuild(tc.build) ? await platformStatus(tc) : null;
  if (status && platformLineWanted(userText, intent)) parts.push(platformStatusLine(status));
  // 问到还没接入的平台（按专名认，任何语言写法一样；意图判断判成「不是在要数」时不算）：先说清缺什么、怎么补，不要先问场景或口径（门槛 C02）
  const missing = await missingNamed(tc, userText, intent);
  // 记进这次运行，回答下面由服务端固定写一行「X 的数据还没接入」并给「连接 X / 上传表格」（不检查模型写了什么）
  rec.missingPlatforms = missing.length ? missing.map((p) => p.label) : undefined;
  if (missing.length) {
    const { offerMissing } = await import("./connect-first.ts");
    await offerMissing(rec, missing, userText, intent).catch((e) => console.warn("[intent-hints] 缺平台的按钮没发出：" + (e instanceof Error ? e.message : String(e))));
  }
  // i18n-ignore：给模型看的提示
  if (missing.length)
    parts.push(
      `用户问到的${missing.map((m) => `「${m.label}」`).join("、")}还没有接入（工作空间里没有它的系统集成）：不要问场景或口径，也不要给估算；第一句就直说这部分没有数据、缺的是哪个平台的数据，并给出怎么补——在这个对话里接入数据（start_build，接入数据），或上传它的数据表；能用现有数据回答的部分照常算并写明。回答里说明这部分没有数据（取数之前写的话会收进进度，用户看不到）；回答下面会自动出现「连接 / 上传表格」按钮。`,
    );
  if (tc.ontology && !tc.ontologyEval && !missing.length && !refs.some((r) => r.kind !== "page") && !named.length) {
    const inputs = await basisInputs(tc);
    const lang = inputs.lang;
    // 这句话里出现了记忆里定义过的说法（按写入时声明的 term / aliases 匹配）：按记忆的定义答（门槛 H03-1）
    const memories = await memoryEntriesFor(tc, rec.agent);
    const defs = memoryDefinitions(memories, userText);
    if (defs.length) parts.push(memoryDefinitionHint(defs, tc.ontology));
    // 记下这次提示里给了哪几条记忆原文：回答照抄原文（「（用户已定口径：…）」，真实复测 r15）算外露（server/engine/quality/checks/leak.ts）
    rec.hintedMemories = defs.length ? defs.map((d) => d.memory) : undefined;
    // 记忆里声明为写数要求的（单位、小数位）：回答里的数照它写（门槛 H03-3；与这句话怎么问无关）
    const formats = memoryFormatRules(memories, userText);
    if (formats.length) parts.push(memoryFormatHint(formats));
    const relevant = tc.ontologyCatalog?.relevant ?? [];
    // 单指标问数的快速通道已经按公共本体代答（问法只有相对今天的期间 + 指标，server/engine/fast-answer.ts）：不再提示先问场景
    const fast = fastPlanOf(runId);
    // 意图判断按整句话判定「几个都可能」：先问（compute_metric / query_objects 的服务端闸同样会拦）
    const sceneAsk = fast ? null : submitSceneAsk(tc, inputs.questions);
    // 意图判断拿不准 / 超时 / 出错：把候选交给模型判断，或用现成的场景提问卡反问（不退回关键词，server/ontology/ontology-pick.ts）
    const handoff = tc.ontologyCatalog?.pick?.handoff ?? [];
    // 只有关键词（意图判断关着 / 影子模式）、命中几个：同样交给模型判断——问的是不是当下、是不是改在投广告、是不是资产里的标准，不按原话猜（审计 #19 #77 #78）
    const keywordChoice = fast || sceneAsk || handoff.length || tc.ontologyCatalog?.pick?.applied ? null : needsSceneAsk(tc, inputs.questions);
    // 意图判断说「都不相关」（relevant 已清空）、关键词原本命中几个；或快速通道已代答：提示用公共本体（稳定性：不然「上周 ROAS 最差的 3 个」少了这句）
    const pickedNone = !!tc.ontologyCatalog?.pick?.applied && !relevant.length && (tc.ontologyCatalog.pick.keyword?.length ?? 0) > 1;
    if (fast && (relevant.length > 1 || handoff.length || pickedNone))
      // i18n-ignore：给模型看的提示
      parts.push("这一条问的是当下或最近一段的数：用公共本体（core，实时数据）按用户说的时间段取数，不用问哪个大促场景（取数时间卡片上会写，正文不用复述）。");
    else if (handoff.length || keywordChoice) parts.push(sceneHandoffHint(tc, handoff.length ? handoff : keywordChoice!, lang));
    else if (pickedNone)
      // i18n-ignore：给模型看的提示
      parts.push("按整句话判断，这一条不用场景本体：要取数就用公共本体（core，实时数据）按用户说的时间段算，不用问哪个大促场景（取数时间卡片上会写，正文不用复述）。");
    // 只有一个场景可能相关（或这次对话已经在用其中一个）：照旧提示它
    else if (!sceneAsk && relevant.length) {
      const one = relevant.find((e) => tc.ontologyInUse?.has(e.id)) ?? (relevant.length === 1 ? relevant[0] : null);
      // 意图判断选出的就是它（不是这次对话在用的那个）时，提示写得更确定（server/ontology/ontology-pick.ts）
      const picked = !!tc.ontologyCatalog?.pick?.applied && relevant.length === 1 && one === relevant[0];
      const t = one ? ontologyHintText([one], { picked }) : null;
      if (t) parts.push(t.replace(ONTOLOGY_HINT_START, "").replace(ONTOLOGY_HINT_END, "").replace("（系统附上的提示，不是用户说的话。）", "").trim());
    }
    // 用同义词说出的指标（「618 的 ROI」）：点明就是这个场景（没有场景时是公共本体）里的哪个指标，不用问（门槛 J02）
    const scope = !sceneAsk ? (relevant.find((e) => tc.ontologyInUse?.has(e.id)) ?? (relevant.length === 1 ? relevant[0] : null)) : null;
    const scopeIds = scope ? new Set([scope.id]) : !relevant.length && !handoff.length && tc.ontology.core ? new Set([tc.ontology.core.id]) : null;
    for (const n of scopeIds ? metricsNamedBySynonym(tc.ontology, userText, scopeIds) : [])
      // i18n-ignore：给模型看的提示
      parts.push(`用户说的「${n.term}」就是${n.metric.scenarioTitle ? `「${n.metric.scenarioTitle}」里` : "公共本体里"}的指标「${n.metric.def.title}」（${n.metric.name}，本体里登记的同义词）：直接用它算，不用问指的是哪个指标；回答里写明按「${n.metric.def.title}」算。`);
    // 问的是比率指标的分子 / 分母（「转化价值」）：点明算哪个指标、取 numerator / denominator（门槛重跑 ds H03-2）
    const partsAsked = measuresAsMetricParts(tc.ontology, userText, scopeIds ?? undefined);
    if (partsAsked.length) parts.push(metricPartsHint(partsAsked));
    // 口径看哪几套本体：场景还没定时只看公共本体（不然口径卡上的「ROAS（双 11 投放）」会把模型带到那个场景，多语言基线 ML-rank）
    const ids = basisScopeIds(tc);
    const families = unresolvedFamilies(tc.ontology, userText, inputs, ids);
    // 个人记忆里有口径偏好：点明按它算、不要再问（门槛 A03；只靠系统提示词里的记忆一行时，模型查到两个口径会自己出提问卡）
    const remembered = memoryResolvedFamilies(tc.ontology, userText, inputs, ids);
    for (const r of remembered)
      // i18n-ignore：给模型看的提示
      parts.push(`「${r.family.term}」有 ${r.family.variants.length} 个口径（${r.family.variants.map((v) => v.label).join(" / ")}），用户的个人记忆里有偏好「${r.memory}」：直接按「${r.label}」算，不要再问口径，也不要几个口径都算；${basisPlacement(`按${r.label}，你之前说过默认用它`)}。`);
    // 团队定了口径（纠正后发布的）：点明按团队口径算、不要再问（本体实测 2026-10-27 P0-2）
    for (const r of teamResolvedFamilies(tc.ontology, userText, inputs, ids))
      // i18n-ignore：给模型看的提示
      parts.push(`「${r.family.term}」有 ${r.family.variants.length} 个口径（${r.family.variants.map((v) => v.label).join(" / ")}），团队定的是「${r.label}」：用户没点名别的口径就直接按它算（compute_metric 不用写 basis），不要再问口径；${basisPlacement(`按团队口径「${r.label}」`)}。`);
    if (sceneAsk || families.length) {
      const properties: Record<string, unknown> = {};
      if (sceneAsk) properties.scene = sceneQuestionField(sceneAsk, lang, coreOption(tc));
      families.forEach((f, i) => (properties[families.length === 1 ? "basis" : `basis_${i + 1}`] = basisField(f, lang)));
      const args = { title: ASK_TITLE[lang], form: { type: "object", properties, required: Object.keys(properties) } };
      // i18n-ignore：给模型看的提示
      const why = [
        sceneAsk ? sceneNote(sceneAsk, coreOption(tc).core) : "",
        families.length
          ? `${families.map((f) => `「${f.term}」有 ${f.variants.length} 个口径（${f.variants.map((v) => `${v.label} = ${v.name}`).join(" / ")}）`).join("；")}，用户没选过、记忆里也没有偏好：用户这句话已指明口径时直接算（basis + basisQuote），问的是工作空间资产（报告、复盘、文档）里写的标准时先读那份资产、按它写的口径算（compute_metric 写 basisAsset），否则先问再算，不要几个口径都算，也不要自己挑。用户跳过时按默认口径（${families.map((f) => f.variants.find((v) => v.name === f.fallback)?.label).join("、")}）算，${basisPlacement("按…，你没指定")}。`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      // i18n-ignore：同上
      parts.push(`${why}\n第一步就调用 ask_user，参数原样用（选项已经按用户的界面语言写好）：${JSON.stringify(args)}`);
    }
  }
  // 改在投广告（暂停、改预算）：说明写在本体动作工具上（server/ontology/action-tools.ts LIVE_WRITE_NOTE），任何语言都一样，不按原话认写操作（审计 #77）
  // 本体里的中文名（指标、口径、类型）：回答不是中文时写成回答的语言（门槛 K05）。不猜用户的语言（fix/reply-language）：
  // 说明本身语言无关；界面语言是英文 / 日文时附上词典里的参考译名（中文界面只给一句说明，不加长每条消息）。
  // 在搭建里（新建本体 / 应用……）没有参考译名时不给这一句：用户正在定义这些名字，不是在看回答（与改动前中文界面在搭建里的提示一致）
  if (tc.ontology && !tc.ontologyEval) {
    const { basisLang } = await import("../ontology/basis.ts");
    const lang = await basisLang(tc);
    const rt = tc.ontology;
    const g = glossaryFor([...[...rt.metrics.values()].map((m) => m.def.title), ...[...rt.types.values()].flatMap((t) => [t.title, ...t.properties.map((p) => p.title ?? "")]), ...rt.scenarios.map((x) => x.title)], lang);
    if (g.length || !activeBuild(tc.build)) parts.push(foreignReplyNamesNote(g.slice(0, 30), lang));
  }
  // 搭建 / 自动化 / 子任务 / 今天（WP13，审计 #44 #45 #89 #129 #130）：中英日的明确说法是快路（命中即确定）；没命中时看意图判断
  // （每类按评估集定了阈值，拿不准不给强提示——工具说明照样在，模型自己判断）
  const kinds = intentKindsOf(userText, intent, { missing: status?.missing ?? null, modules: tc.modulesOn });
  // 自动化（shared/automation-intent.ts）：「每周一 10 点把复盘发给我」→ create_automation；「低于 1 就提醒我」→ create_rule。
  // 只在这次运行有自动化工具时（Kumi 自己的顶层对话；自动化自己的会话、评估里没有）；命中时不再给搭建的提示（两者不叠加）
  // 明确说了新建 Agent / 智能体 / 助手时以新建 Agent 为准（搭建的强提示照常给），自动化提示降为一句补充（automationHintPlan）
  // 会话已在搭建里（用户用「+」选了新建本体 / 应用 / Agent）时以已选的搭建为准，话里没有「新建」也一样（演示主线缺陷 1）
  const plan = kumi && tc.labels.has("create_automation") ? automationHintPlan(userText, { kind: kinds.automation, explicitBuild: kinds.build, activeBuild: activeBuild(tc.build)?.kind, hasRuleTools: tc.labels.has("create_rule") }) : { automation: null, build: true };
  let build: string | null = null;
  if (kumi && plan.build) {
    const { basisLang } = await import("../ontology/basis.ts");
    build = buildIntentHint(userText, { role: tc.ctx.role, build: tc.build, lang: await basisLang(tc), kind: kinds.build, name: kinds.buildName, wish: kinds.wish, modules: tc.modulesOn });
  }
  // 几件相互独立、每件都要多步做的事（「分别分析 Meta、Google、Shopify 上周表现再出总复盘」，shared/subtasks.ts）：提示用 run_subtasks 同时做
  // 首轮工具满了时 run_subtasks 撤下过（server/engine/tools.ts）：判出几件相互独立的事就在第一次请求前装上（与下面的 today_brief 同一做法）
  const subDeferred = tc.subtaskDeferred;
  if (kumi && kinds.subtask && !tc.labels.has(SUBTASK_TOOL) && subDeferred && rec.durable?.addTools) {
    await rec.durable.addTools([subDeferred]).then(
      () => tc.labels.set(SUBTASK_TOOL, String(subDeferred.label ?? SUBTASK_TOOL)),
      (e) => console.warn("[intent-hints] run_subtasks 没装上：" + (e instanceof Error ? e.message : String(e))),
    );
  }
  const sub = kumi && tc.labels.has(SUBTASK_TOOL) ? kinds.subtask : null;
  parts.push(...intentHintsByPriority({ build, automation: plan.automation, subtask: sub ? subtaskIntentHint(sub) : null }));
  // 问今天有什么要注意（意图判断判出 today；中英日的固定问法已经由系统先代答了 today_brief，上面直接返回）：先看首页同一份
  if (kumi && kinds.today) {
    // 首轮工具满了时 today_brief 撤下过（server/engine/tools.ts）：判出「问今天」就在第一次请求前装上
    if (!tc.labels.has(TODAY_TOOL) && tc.todayDeferred && rec.durable?.addTools) {
      await rec.durable.addTools([tc.todayDeferred]).then(
        () => tc.labels.set(TODAY_TOOL, TODAY_TOOL_LABEL),
        (e) => console.warn("[intent-hints] today_brief 没装上：" + (e instanceof Error ? e.message : String(e))),
      );
    }
    if (tc.labels.has(TODAY_TOOL)) parts.push(TODAY_INTENT_HINT);
  }
  // 单指标问数的快速通道：头两轮由系统代答（server/engine/fast-answer.ts），说明一下、接着直接写简短说明
  const fastPlan = fastPlanOf(runId);
  if (fastPlan) parts.push(fastHint(fastPlan));
  return parts.length ? parts.join("\n") : null;
}

// i18n-ignore：给模型看的提示
const TODAY_INTENT_HINT = "这一条问的是今天有什么要注意、今天怎么样：先调用 today_brief（首页「今天」上同一份结果），照它的 sentence 和数字回答，不要为这句话从头重算；items 为空就说今天取到的数据里没有需要注意的变化；用户要深入某一条时再调别的工具。";

/** 这条消息带不带常驻的「已接 / 未接平台」一行：点名了平台、意图判断没把握，或判成要接平台 / 接数据 / 模糊的愿望 */
export function platformLineWanted(text: string, intent: IntentNow | null): boolean {
  if (!intent || namedPlatforms(text).length) return true;
  return intent.value.startsWith("connect_platform:") || intent.value === "build:integration" || intent.value === "wish";
}

/** 意图判断的搭建类别 → 搭建种类（build:app 不判，见 kinds/intent.ts） */
const INTENT_BUILD: Record<string, SessionBuildKind> = { "build:agent": "agent", "build:integration": "integration", "build:ontology": "ontology", "build:app": "app" };

export type IntentKinds = {
  /** 要进的搭建（快路 explicitBuildKind，或意图判断；要接一个还没接的平台也算接入数据） */
  build: SessionBuildKind | null;
  /** 搭建对象的名字（要接的平台名） */
  buildName?: string;
  automation: AutomationIntent | null;
  subtask: SubtaskIntent | null;
  /** 模糊的愿望（意图判断 wish）：推荐哪一种搭建（各搭建类的概率里最高的那个） */
  wish: { recommend?: SessionBuildKind } | null;
  today: boolean;
};

/**
 * 这句话要做什么（WP13）：中英日的明确说法（explicitBuildKind / automationIntent / subtaskIntent，命中即确定）优先；
 * 没命中时用意图判断的结论（开关 on、过了这一类的阈值，submitIntent）。拿不准时全是空——不给强提示，交给主模型。
 * missing：常驻的「还没接」平台；意图判断说「要接 X」、X 又没接时当作接入数据（X 接好了就不提示）
 */
export function intentKindsOf(text: string, intent: IntentNow | null, o: { missing?: PlatformName[] | null; modules?: ModulesOn | null } = {}): IntentKinds {
  const v = intent?.value ?? "";
  const explicit = explicitBuildKind(text, o.modules);
  const want = platformOfIntent(v);
  const connect = !explicit && want && o.missing?.some((p) => p.key === want.key) ? want : null;
  const build = explicit ?? INTENT_BUILD[v] ?? (connect ? "integration" : null);
  let wish: IntentKinds["wish"] = null;
  if (!build && v === "wish") {
    const probs = Object.entries(intent?.probs ?? {}).filter(([k]) => INTENT_BUILD[k]).sort((a, b) => b[1] - a[1]);
    wish = probs.length && probs[0][1] > 0 ? { recommend: INTENT_BUILD[probs[0][0]] } : {};
  }
  return {
    build,
    ...(connect ? { buildName: connect.label } : {}),
    automation: automationIntent(text) ?? (v === "automation:schedule" ? "schedule" : v === "automation:condition" ? "condition" : null),
    subtask: subtaskIntent(text) ?? (v === "parallel" ? { parts: [] } : null),
    wish,
    today: v === "today",
  };
}

/** 这句话按专名点名了、工作空间里又没接好的平台；意图判断判成「不是在要数」（问定义、写文案、要接入……）时为空 */
async function missingNamed(tc: { ctx: import("../store").Context }, text: string, intent: IntentNow | null): Promise<PlatformName[]> {
  const named = namedPlatforms(text);
  if (!named.length) return [];
  const { notAskingData } = await import("./connect-first.ts");
  if (notAskingData(intent)) return [];
  const missing = new Set((await platformStatus(tc)).missing.map((p) => p.key));
  return named.filter((p) => missing.has(p.key));
}

/**
 * 系统没能确定用哪个场景时交给模型的提示（设计 §3.4：拿不准交给主模型）：意图判断拿不准 / 超时 / 出错，或只有关键词命中几个时。
 * 列出候选（名称保留原文 + 一句说明，有英文写法时用英文），让模型按整句话自己判断（用户用什么语言都一样）：相对今天的期间、改在投广告用公共本体，
 * 资产里写的标准先读资产，几个都可能时可以原样用现成的场景提问卡。模型在场景上取数时还有服务端场景闸（看调用的期间与声明，不看原话）。
 */
export function sceneHandoffHint(tc: import("./tools.ts").ToolContext, handoff: import("../ontology/kumi-scope.ts").RankedEntry[], lang: TermLang): string {
  const ws = tc.ctx.workspaceId;
  // 用户的话里原样出现的、这套场景自己的叫法（分群、指标、对象、触发词）：是事实，写给模型看，判断交给它
  const said = normalizeText(tc.userText ?? "");
  const saidTerms = (e: import("../ontology/kumi-scope.ts").RankedEntry) =>
    [...new Set((e.terms ?? []).filter(([w, weight]) => weight < 3 && normalizeText(w).length >= 2 && said.includes(normalizeText(w))).map(([w]) => w))].slice(0, 3);
  const lines = handoff.map((e) => {
    const en = candidateEn(ws, e);
    const hit = saidTerms(e);
    return `- 场景·${e.title}（${e.slug}）：${en?.description || e.description}${hit.length ? `（用户说的${hit.map((w) => `「${w}」`).join("")}是这套场景里的叫法）` : ""}`;
  });
  const co = coreOption(tc);
  const args = handoff.length >= 2 ? { title: ASK_TITLE[lang], form: { type: "object", properties: { scene: sceneQuestionField(handoff, lang, co) }, required: ["scene"] } } : null;
  // 不按原话判断「当下」「写操作」「资产」：规则写给模型，任何语言由模型判断
  // i18n-ignore：给模型看的提示
  const live = co.core ? "场景本体是某次活动的固定数据（日期见说明）：用户问的是相对今天的一段时间（今天、昨天、本周、上周、上个月、最近 N 天这类说法，任何语言），或要改在投广告（暂停、改预算），就用公共本体（core，实时数据），不用问场景；" : "";
  // i18n-ignore：同上
  const doc = "问的是工作空间资产（报告、复盘、文档）里写的东西时先读那份资产；";
  // i18n-ignore：同上
  if (handoff.length === 1)
    return [
      `这一条可能要用场景本体，系统没能确定。最可能的是：`,
      ...lines,
      `${live}${doc}否则先 describe_ontology 带 ontology="${handoff[0].slug}" 看摘要（分群、指标、对象）；用户说的东西（分群、指标、对象的叫法）在里面，就用这个场景回答，取数时 ontology 参数写 "${handoff[0].slug}"（分群用 query_objects 的 segment）；不在里面再看目录里别的场景或公共本体；都不相关就照常回答，不用提场景。`,
    ].join("\n");
  // i18n-ignore：同上
  return [
    `这一条可能要用场景本体，系统没能确定是哪一个。候选：`,
    ...lines,
    `按整句话判断：${live}${doc}整句话明确只指向其中一个时，直接 describe_ontology 带它的标识看摘要再取数；用户没点名、几个都可能（泛指大促、哪次活动、我们的促销）时，第一步就调用 ask_user 让用户选（先别 describe_ontology、先别取数），参数可以原样用：${JSON.stringify(args)}；都不相关就照常回答，不用提场景。`,
  ].join("\n");
}

/**
 * 搭建 / 自动化 / 子任务三类提示的先后：明确搭建 > 自动化 > 子任务。
 * 搭建与自动化的取舍在 automationHintPlan 里（搭建时自动化只补一句）；子任务提示只在前两类都没给时才给——
 * 「分别给 Meta、Google 建一个场景」是搭建（start_build 里自己分步），「每周一分别复盘三个平台发给我」是自动化（到点再拆）。
 */
export function intentHintsByPriority(o: { build: string | null; automation: string | null; subtask: string | null }): string[] {
  const out = [o.build, o.automation].filter((x): x is string => !!x);
  if (!out.length && o.subtask) out.push(o.subtask);
  return out;
}

/**
 * 记忆里定义过、这句话里又出现了的说法（门槛 H03-1：「新客指 90 天内首单」已注入，模型照本体口径答）。
 * 只按写入时声明的结构匹配（kind = definition 的 term / aliases，shared/personal-memory.ts memoryDefinitionHits）：
 * 不再从记忆原文里认「X 指 Y」——认不出别的语言（审计 #47），也会把「花费指标只有一个口径」认成定义（r13）。
 */
export function memoryDefinitions(memories: MemoryEntry[], text: string): { term: string; memory: string; names?: string[] }[] {
  return memoryDefinitionHits(memories, text);
}

/**
 * 这次运行看的记忆（带结构）：发起人的个人记忆，加上这次运行看得到的 Agent 记忆（Agent 关了记忆能力时只看个人记忆）。
 * 快速通道、推测取数与隐藏提示共用，保证三处判断一致。
 */
export async function memoryEntriesFor(tc: { ctx: import("../store").Context }, agent: { id?: string; data: { memoryEnabled?: boolean } }): Promise<MemoryEntry[]> {
  const { activeMemoryEntries } = await import("../memory/store.ts");
  const personal = await activeMemoryEntries({ workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId ?? "" });
  return agent.data.memoryEnabled === false ? personal : hintMemories(tc.ctx, agent.id, personal);
}

/**
 * 提示里看的记忆：发起人的个人记忆，加上这次运行看得到的 Agent 记忆（系统提示词「已授权记忆」那一节，server/runtime.ts agentMemories）——
 * 「记住…」时 Kumi 可能记成任一种（门槛重跑 ds H03-1：remember 写进了 Agent 记忆，个人记忆里没有，提示没出）。读失败按没有。
 */
export async function hintMemories(ctx: import("../store").Context, agentId: string | undefined, personal: MemoryEntry[]): Promise<MemoryEntry[]> {
  if (!agentId) return personal;
  try {
    const { agentMemories } = await import("../runtime.ts");
    const agent = (await agentMemories(ctx, agentId))
      .map((m) => {
        const d = m.data as { content?: unknown; structure?: MemoryStructure };
        return { content: String(d.content ?? ""), ...(d.structure ?? {}) };
      })
      .filter((m) => m.content);
    return [...personal, ...agent];
  } catch {
    return personal;
  }
}

/** 给模型的提示：按个人记忆里的定义回答 */
export function memoryDefinitionHint(defs: { term: string; memory: string; names?: string[] }[], rt?: Pick<OntologyRuntime, "metrics"> | null): string {
  // i18n-ignore：给模型看的提示
  return defs
    .map((d) => {
      // 稳定性 S5：本体里叫这个名字的指标口径和记忆里的定义不一样时点名差别（deepseek 直接按本体「期间里第一次出现的客户数」答，没提 90 天）
      // 定义的每个说法都对（真实复测 r14：西语「ventas」不是任何指标的叫法，别名「sales」才是「订单金额」的同义词，冲突提示没出）
      const same = rt ? conflictingMetrics(rt, d.names?.length ? d.names : [d.term]) : [];
      const conflict = same.length
        ? `本体里的${same.map((m) => `「${m.title}」（${m.description || "没有业务说明"}）`).join("、")}和这个定义不一定一样：不要直接拿它当答案。回答第一句写明按记忆里的这个定义（用自己的话写给用户，不照抄记忆原文）；按定义算不出来、只能给本体口径的数时，第一句就说清「这是本体口径（…），不是你说的…」，再说两者差在哪、怎么按你的定义补。只能给本体口径的数时照常用 show_card 出卡，卡片标题写本体口径的名字，不要写成用户定义的说法。`
        : "";
      return `用户的记忆里定义过「${d.term}」：「${d.memory}」。这一条按这个定义回答：能按它算就按它算（例如用 query_objects / compute_metric 按定义里的条件筛）；本体里同名指标的口径不一样、按定义算不了时，照实说明两者的差别，回答里写出记忆里的这个定义，不要只按本体口径答。${conflict}`;
    })
    .join("\n");
}

/** 本体里标题或同义词说的就是这几个叫法之一的指标（「新客」→「新客数」） */
function conflictingMetrics(rt: Pick<OntologyRuntime, "metrics">, terms: string[]): { title: string; description: string }[] {
  const ts = terms.map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!ts.length) return [];
  const out: { title: string; description: string }[] = [];
  for (const m of rt.metrics.values()) {
    const names = [m.def.title, ...(m.def.synonyms ?? [])].map((x) => String(x ?? "").toLowerCase());
    if (names.some((n) => ts.some((t) => n === t || n.startsWith(t) || n.replace(/[（(].*$/, "").trim() === t)) && !out.some((x) => x.title === m.def.title)) out.push({ title: m.def.title, description: String(m.def.description ?? "").split(/[。\n]/)[0] });
  }
  return out.slice(0, 3);
}

/**
 * 记忆里声明为写数要求的（kind = format_rule，门槛重跑 ds H03-3「汇报金额一律用万元，保留一位小数」写成了 29.16 万元）。
 * 回答里的数都照它写，与这句话怎么问无关（「¿Cuánto vendimos?」也一样，审计 #96）——不再按词认「在问数」。text 保留给调用方对称。
 */
export function memoryFormatRules(memories: MemoryEntry[], _text?: string): string[] {
  return memoryFormatEntries(memories);
}

/** 给模型的提示：照个人记忆里写数的要求写 */
export function memoryFormatHint(rules: string[]): string {
  // i18n-ignore：给模型看的提示
  return `用户的记忆里有写数的要求：${rules.map((r) => `「${r}」`).join("、")}。这一条回答里有这类数时（正文和卡片）照这个要求写：单位、小数位照做（例如要求万元、一位小数时，123,456 元写成 12.3 万元），不要沿用工具结果的原始写法；没有这类数就不用管。`;
}

/** 这句话里说出了完整名字的数据表 / 文件（assetHints 判「完全对上」的，用户看得到的）；对话、本体、只是字面像的不算 */
export async function namedDataAssets(ctx: import("../store").Context, text: string): Promise<{ id: string; name: string; kind: "table" | "file" }[]> {
  const hints = await assetHints(ctx, text).catch(() => []);
  return hints.filter((h) => h.strong === "exact" && (h.kind === "table" || h.kind === "file")).map((h) => ({ id: h.id, name: h.name, kind: h.kind as "table" | "file" }));
}

/** 给 submitKumiTurn 的 ontologyHint：整块 <ontology_hint>…</ontology_hint> */
export function kumiTurnHint(runId: string): (text: string) => Promise<string | undefined> {
  return async (text) => {
    try {
      const body = await kumiTurnHintBody(runId, text);
      // i18n-ignore：给模型看的提示
      return body ? `${ONTOLOGY_HINT_START}\n（系统附上的提示，不是用户说的话。）\n${body}\n${ONTOLOGY_HINT_END}` : undefined;
    } catch (e) {
      console.warn("[intent-hints] 隐藏提示生成失败，本轮不带：" + (e instanceof Error ? e.message : String(e)));
      return undefined;
    }
  };
}

/**
 * 这句话按专名点名了、发起人看得到的系统集成里又没接好的平台（显示名）。按发起人本人的权限查（不用运行内部的免检身份：别人的私有集成不算接了）。
 * 推测取数（server/engine/prefetch.ts）用它跳过要不到数的问法
 */
export async function missingPlatforms(tc: { ctx: import("../store").Context }, text: string): Promise<string[]> {
  return (await missingNamed(tc, text, null)).map((p) => p.label);
}
