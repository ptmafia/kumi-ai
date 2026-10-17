// Kumi 一条消息开始时的隐藏提示（发布门槛 A / D / J 类的「轻量前置判断」；不用分类器，R9 结论）：
//   - 场景：只有一个场景可能相关时提示它；多于一个、用户没点名时给现成的提问表单（server/ontology/scene-ask.ts）；
//   - 口径：这句话提到了有多个口径的指标、又没指明口径时，把口径字段并进同一张提问表单（server/ontology/basis.ts）；
//   - 搭建：命中明确的搭建说法时提示第一步调 start_build（没有权限时提示直接说明，server/engine/build-modes.ts）。
// 都放在一个 <ontology_hint> 块里（语言判断、记录里的隐藏类型都按这个块认，见 language-reminder.ts 的 MODEL_BLOCKS）。
// 提示只是参考；compute_metric / query_objects 另有服务端闸，提示没起作用时也不会不问就算。
import { runOf } from "./run-context.ts";
import type { OntologyRuntime } from "../ontology/runtime.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { ONTOLOGY_HINT_END, ONTOLOGY_HINT_START, ontologyHintText } from "../ontology/kumi-scope.ts";
import { basisField, basisInputs, basisPlacement, measuresAsMetricParts, memoryResolvedFamilies, metricPartsHint, metricsNamedBySynonym, unresolvedFamilies } from "../ontology/basis.ts";
import { candidateScenes, coreOption, docIntent, needsSceneAsk, nowIntent, sceneNote, sceneQuestionField, writeIntent } from "../ontology/scene-ask.ts";
import { candidateEn } from "../ontology/candidate-en.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { activeBuild, buildIntentHint, explicitBuildKind } from "./build-modes.ts";
import { foreignReplyNamesNote, glossaryFor, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import { splitUserContent } from "../../shared/references.ts";
import { assetHints } from "./workspace-assets.ts";
import { automationHintPlan } from "../../shared/automation-intent.ts";
import { SUBTASK_TOOL, subtaskIntent, subtaskIntentHint } from "../../shared/subtasks.ts";
import { fastHint, fastPlanOf } from "./fast-answer.ts";
import { MISSING_PLATFORMS } from "../../shared/missing-data.ts";
import { todayHint, todayPlanOf } from "./today-answer.ts";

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

  // 用户 @ 了数据表 / 文件：以它为准，不再去本体取同样的数（门槛 I06）
  const refs = splitUserContent(text).refs.filter((r) => r.kind === "table" || r.kind === "file" || r.kind === "page");
  // i18n-ignore：给模型看的提示
  if (refs.length) parts.push(`用户 @ 了${refs.map((r) => `「${r.name}」`).join("、")}：就用它回答（数据表用 query_table，文件、页面用 read_reference），不要再用 compute_metric / query_objects 去本体取同样的数；回答里写明出处是这份资产。`);
  // 没有 @、但说出了数据表 / 文件的完整名字（「10 月投放表里花费前 5 的活动」）：同样按点名处理，不问场景和口径（门槛 I02）
  const named = refs.length || writeIntent(userText) ? [] : await namedDataAssets(tc.ctx, userText);
  // i18n-ignore：给模型看的提示
  if (named.length) parts.push(`用户说的是工作空间里的${named.map((r) => `「${r.name}」（${r.kind === "table" ? "数据表" : "文件"}，id: ${r.id}）`).join("、")}：就用它回答（数据表用 query_table 查，排序、汇总都在查询里做；文件用 read_reference），不要问用哪个场景或口径，也不要用 compute_metric / query_objects 去本体取同样的数；回答里写明出处是这份资产。`);
  // 问到还没接入的平台（抖音、小红书……）：先说清缺什么、怎么补，不要先问场景或口径（门槛 C02）
  const missing = await missingPlatforms(tc, userText);
  // 记进这次运行，回答下面由服务端固定写一行「X 的数据还没接入」并给「连接 X / 上传表格」（不检查模型写了什么）
  rec.missingPlatforms = missing.length ? missing : undefined;
  if (missing.length) {
    const { offerMissingPlatforms } = await import("./connect-first.ts");
    await offerMissingPlatforms(rec, missing, userText).catch((e) => console.warn("[intent-hints] 缺平台的按钮没发出：" + (e instanceof Error ? e.message : String(e))));
  }
  // i18n-ignore：给模型看的提示
  if (missing.length)
    parts.push(
      `用户问到的${missing.map((m) => `「${m}」`).join("、")}还没有接入（工作空间里没有它的系统集成）：不要问场景或口径，也不要给估算；第一句就直说这部分没有数据、缺的是哪个平台的数据，并给出怎么补——在这个对话里接入数据（start_build，接入数据），或上传它的数据表；能用现有数据回答的部分照常算并写明。回答里说明这部分没有数据（取数之前写的话会收进进度，用户看不到）；回答下面会自动出现「连接 / 上传表格」按钮。`,
    );
  if (tc.ontology && !tc.ontologyEval && !missing.length && !refs.some((r) => r.kind !== "page") && !named.length) {
    const inputs = await basisInputs(tc);
    const lang = inputs.lang;
    // 这句话里出现了个人记忆定义过的叫法：按记忆的定义答（门槛 H03-1）
    const memories = rec.agent.data.memoryEnabled === false ? inputs.memories : await hintMemories(tc.ctx, rec.agent.id, inputs.memories);
    const defs = memoryDefinitions(memories, userText);
    if (defs.length) parts.push(memoryDefinitionHint(defs, tc.ontology));
    // 记忆里写数的要求（单位、小数位）：问数时点明照它写（门槛 H03-3）
    const formats = memoryFormatRules(memories, userText);
    if (formats.length) parts.push(memoryFormatHint(formats));
    const relevant = tc.ontologyCatalog?.relevant ?? [];
    const sceneAsk = needsSceneAsk(tc, inputs.questions);
    // 问的是当下（今天、本周、最近）：用公共本体的实时数据（场景本体是某次大促的复盘）
    // 意图判断说「都不相关」（relevant 已清空）、关键词原本命中几个时同样提示（稳定性：不然「上周 ROAS 最差的 3 个」少了这句）
    const pickedNone = !!tc.ontologyCatalog?.pick?.applied && !relevant.length && (tc.ontologyCatalog.pick.keyword?.length ?? 0) > 1;
    // 意图判断拿不准 / 超时 / 出错 / 没有分类器：把候选交给模型判断，或用现成的场景提问卡反问（不退回关键词，server/ontology/ontology-pick.ts）
    const handoff = tc.ontologyCatalog?.pick?.handoff ?? [];
    if (handoff.length) parts.push(sceneHandoffHint(tc, handoff, lang, nowIntent(userText) && !writeIntent(userText)));
    else if ((relevant.length > 1 || pickedNone) && !sceneAsk && nowIntent(userText) && !writeIntent(userText))
      // i18n-ignore：给模型看的提示
      parts.push("这一条问的是当下或最近一段的数（今天、本周、上周、上个月、最近）：用公共本体（core，实时数据）按用户说的时间段取数，不用问哪个大促场景（取数时间卡片上会写，正文不用复述）。");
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
    const cands = candidateScenes(tc);
    const ids = cands.length ? new Set([...cands.map((e) => e.id), ...(tc.ontology.core ? [tc.ontology.core.id] : [])]) : undefined;
    // 问的是资产里写的东西：先读资产（资产里多半写明了口径），不问口径
    const families = docIntent(userText) ? [] : unresolvedFamilies(tc.ontology, userText, inputs, ids);
    // 个人记忆里有口径偏好：点明按它算、不要再问（门槛 A03；只靠系统提示词里的记忆一行时，模型查到两个口径会自己出提问卡）
    const remembered = docIntent(userText) ? [] : memoryResolvedFamilies(tc.ontology, userText, inputs, ids);
    for (const r of remembered)
      // i18n-ignore：给模型看的提示
      parts.push(`「${r.family.term}」有 ${r.family.variants.length} 个口径（${r.family.variants.map((v) => v.label).join(" / ")}），用户的个人记忆里有偏好「${r.memory}」：直接按「${r.label}」算，不要再问口径，也不要几个口径都算；${basisPlacement(`按${r.label}，你之前说过默认用它`)}。`);
    if (sceneAsk || families.length) {
      const properties: Record<string, unknown> = {};
      if (sceneAsk) properties.scene = sceneQuestionField(sceneAsk, lang, coreOption(tc));
      families.forEach((f, i) => (properties[families.length === 1 ? "basis" : `basis_${i + 1}`] = basisField(f, lang)));
      const args = { title: ASK_TITLE[lang], form: { type: "object", properties, required: Object.keys(properties) } };
      // i18n-ignore：给模型看的提示
      const why = [
        sceneAsk ? sceneNote(sceneAsk, coreOption(tc).core) : "",
        families.length
          ? `${families.map((f) => `「${f.term}」有 ${f.variants.length} 个口径（${f.variants.map((v) => v.label).join(" / ")}）`).join("；")}，用户没指明、会话里没选过、个人记忆里也没有偏好：先问再算，不要几个口径都算，也不要自己挑。用户跳过时按默认口径（${families.map((f) => f.variants.find((v) => v.name === f.fallback)?.label).join("、")}）算，${basisPlacement("按…，你没指定")}。`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      // i18n-ignore：同上
      parts.push(`${why}\n第一步就调用 ask_user，参数原样用（选项已经按用户的界面语言写好）：${JSON.stringify(args)}`);
    }
  }
  // 改在投广告（暂停、改预算）：用公共本体的实时对象与动作，直接调写工具、由系统弹确认卡（门槛 E01 / E07）
  if (tc.ontology && !tc.ontologyEval && writeIntent(userText) && [...tc.ontology.actions.keys()].length)
    // i18n-ignore：给模型看的提示
    parts.push(
      "这一条是改广告平台上当前在投活动的写操作：在公共本体（core，实时数据）上找对象、算条件（要按指标筛就用 compute_metric 按活动分组加 having），不要问用哪个大促场景；找到对象后直接调用对应的本体动作工具（onto_ 开头，每个对象各调一次），系统会弹确认卡，用户确认后才执行。不要用文字或卡片按钮代替确认卡。",
    );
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
  // 自动化（shared/automation-intent.ts）：「每周一 10 点把复盘发给我」→ create_automation；「低于 1 就提醒我」→ create_rule。
  // 只在这次运行有自动化工具时（Kumi 自己的顶层对话；自动化自己的会话、评估里没有）；命中时不再给搭建的提示（两者不叠加）
  // 明确说了新建 Agent / 智能体 / 助手时以新建 Agent 为准（搭建的强提示照常给），自动化提示降为一句补充（automationHintPlan）
  // 会话已在搭建里（用户用「+」选了新建本体 / 应用 / Agent）时以已选的搭建为准，话里没有「新建」也一样（演示主线缺陷 1）
  const plan = kumi && tc.labels.has("create_automation") ? automationHintPlan(userText, { explicitBuild: explicitBuildKind(userText), activeBuild: activeBuild(tc.build)?.kind, hasRuleTools: tc.labels.has("create_rule") }) : { automation: null, build: true };
  let build: string | null = null;
  if (kumi && plan.build) {
    const { basisLang } = await import("../ontology/basis.ts");
    build = buildIntentHint(userText, { role: tc.ctx.role, build: tc.build, lang: await basisLang(tc) });
  }
  // 几件相互独立、每件都要多步做的事（「分别分析 Meta、Google、Shopify 上周表现再出总复盘」，shared/subtasks.ts）：提示用 run_subtasks 同时做
  const sub = kumi && tc.labels.has(SUBTASK_TOOL) ? subtaskIntent(userText) : null;
  parts.push(...intentHintsByPriority({ build, automation: plan.automation, subtask: sub ? subtaskIntentHint(sub) : null }));
  // 单指标问数的快速通道：头两轮由系统代答（server/engine/fast-answer.ts），说明一下、接着直接写简短说明
  const fast = fastPlanOf(runId);
  if (fast) parts.push(fastHint(fast));
  return parts.length ? parts.join("\n") : null;
}

/**
 * 意图判断没能确定用哪个场景时交给模型的提示（设计 §3.4：拿不准交给主模型）：列出候选（名称保留原文 + 一句说明，有英文写法时用英文），
 * 让模型按整句话自己判断；几个都可能时可以原样用现成的场景提问卡。不出服务端场景闸（relevant 已清空），模型选了哪个就用哪个。
 */
function sceneHandoffHint(tc: import("./tools.ts").ToolContext, handoff: import("../ontology/kumi-scope.ts").RankedEntry[], lang: TermLang, now: boolean): string {
  const ws = tc.ctx.workspaceId;
  // 用户的话里原样出现的、这套场景自己的叫法（分群、指标、对象、触发词）：是事实，写给模型看，判断交给它
  const said = normalizeText(tc.userText ?? "");
  const saidTerms = (e: import("../ontology/kumi-scope.ts").RankedEntry) =>
    [...new Set(e.terms.filter(([w, weight]) => weight < 3 && normalizeText(w).length >= 2 && said.includes(normalizeText(w))).map(([w]) => w))].slice(0, 3);
  const lines = handoff.map((e) => {
    const en = candidateEn(ws, e);
    const hit = saidTerms(e);
    return `- 场景·${e.title}（${e.slug}）：${en?.description || e.description}${hit.length ? `（用户说的${hit.map((w) => `「${w}」`).join("")}是这套场景里的叫法）` : ""}`;
  });
  const co = coreOption(tc);
  const args = handoff.length >= 2 ? { title: ASK_TITLE[lang], form: { type: "object", properties: { scene: sceneQuestionField(handoff, lang, co) }, required: ["scene"] } } : null;
  // i18n-ignore：给模型看的提示
  if (handoff.length === 1)
    return [
      `这一条可能要用场景本体，系统没能确定。最可能的是：`,
      ...lines,
      `先 describe_ontology 带 ontology="${handoff[0].slug}" 看摘要（分群、指标、对象）；用户说的东西（分群、指标、对象的叫法）在里面，就用这个场景回答，取数时 ontology 参数写 "${handoff[0].slug}"（分群用 query_objects 的 segment）${now ? "；问的是当下或最近一段的数，就用公共本体（core，实时数据）" : ""}；不在里面再看目录里别的场景或公共本体；都不相关就照常回答，不用提场景。`,
    ].join("\n");
  return [
    `这一条可能要用场景本体，系统没能确定是哪一个。候选：`,
    ...lines,
    `按整句话判断：用户没点名、几个都可能（泛指「大促」「哪次活动」「我们的促销」）时，第一步就调用 ask_user 让用户选（先别 describe_ontology、先别取数），参数可以原样用：${JSON.stringify(args)}；整句话明确只指向其中一个时，才直接 describe_ontology 带它的标识看摘要再取数${now ? "；问的是当下或最近一段的数，就用公共本体（core，实时数据）" : ""}；都不相关就照常回答，不用提场景。`,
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

// i18n-ignore：按个人记忆的原文认定义句。记忆多是 Kumi 改写过的句子（「用户团队的口径偏好：新客指 90 天内首单的客户」「说「转化」指店铺下单」
// 「新客 = 90 天内首单」），定义不一定在开头：引号里的叫法在任何位置都认；不带引号的叫法要在开头、标点或「说」之后
// 「指」后面接着成词的（指标、指数、指出、指定、指导、指示、指向、指南、指令、指针、指望）不是「X 指 Y」的定义（真实复测 r13：
// 演示空间里「用户的花费指标只有「平台自报花费合计」一个口径」被认成在定义「花费」——快速通道因此退回，隐藏提示又让回答开头多写一句口径）
const DEFINITIONS: RegExp[] = [
  /[「“"『]([^「」“”"『』]{1,12})[」”"』]\s*(?:时|的时候)?\s*(?:是指|指的是|指(?![标数出定导示向南令针望])|就是|定义为|等于|=|＝)/u,
  /(?:^|[：:，,。；;\s]|说的?|讲的?)([\p{Script=Han}A-Za-z0-9]{2,8}?)\s*(?:是指|指的是|指(?![标数出定导示向南令针望])|定义为|=|＝)/u,
  /^(?:by|when we say)\s+["“']?([^"”',]{1,40}?)["”']?,?\s+(?:we mean|means|refers to)\b/i,
  /^[「『"]?([^「」『』"、。は]{1,16}?)[」』"]?\s*(?:は|とは)[^。]{1,60}(?:のこと|を指す|を意味する)/u,
];

/** 个人记忆里定义过、这句话里又出现了的叫法（门槛 H03-1：「新客指 90 天内首单」已注入，模型照本体口径答） */
export function memoryDefinitions(memories: string[], text: string): { term: string; memory: string }[] {
  const hay = String(text ?? "").normalize("NFKC").toLowerCase();
  const out: { term: string; memory: string }[] = [];
  for (const memory of memories) {
    // 「我们说新客指…」开头的「我们说」会被带进叫法：取这句话里出现了的最长后缀（至少两个字）
    const cands = DEFINITIONS.map((r) => r.exec(memory.trim())?.[1]?.trim()).filter((x): x is string => !!x);
    let term: string | undefined;
    for (const c of cands) {
      for (let k = 0; k <= c.length - 2 && !term; k++) if (hay.includes(c.slice(k).normalize("NFKC").toLowerCase())) term = c.slice(k);
      if (term) break;
    }
    if (!term || out.some((x) => x.term === term)) continue;
    out.push({ term, memory });
  }
  return out;
}

/**
 * 提示里看的记忆：发起人的个人记忆，加上这次运行看得到的 Agent 记忆（系统提示词「已授权记忆」那一节，server/runtime.ts agentMemories）——
 * 「记住…」时 Kumi 可能记成任一种（门槛重跑 ds H03-1：remember 写进了 Agent 记忆，个人记忆里没有，提示没出）。读失败按没有。
 */
export async function hintMemories(ctx: import("../store").Context, agentId: string | undefined, personal: string[]): Promise<string[]> {
  if (!agentId) return personal;
  try {
    const { agentMemories } = await import("../runtime.ts");
    const agent = (await agentMemories(ctx, agentId)).map((m) => String((m.data as { content?: unknown }).content ?? "")).filter(Boolean);
    return [...personal, ...agent];
  } catch {
    return personal;
  }
}

/** 给模型的提示：按个人记忆里的定义回答 */
export function memoryDefinitionHint(defs: { term: string; memory: string }[], rt?: Pick<OntologyRuntime, "metrics"> | null): string {
  // i18n-ignore：给模型看的提示
  return defs
    .map((d) => {
      // 稳定性 S5：本体里叫这个名字的指标口径和记忆里的定义不一样时点名差别（deepseek 直接按本体「期间里第一次出现的客户数」答，没提 90 天）
      const same = rt ? conflictingMetrics(rt, d.term) : [];
      const conflict = same.length
        ? `本体里的${same.map((m) => `「${m.title}」（${m.description || "没有业务说明"}）`).join("、")}和这个定义不一定一样：不要直接拿它当答案。回答第一句写明按记忆里的定义（${d.memory}）；按定义算不出来、只能给本体口径的数时，第一句就说清「这是本体口径（…），不是你说的…」，再说两者差在哪、怎么按你的定义补。`
        : "";
      return `用户的记忆里定义过「${d.term}」：「${d.memory}」。这一条按这个定义回答：能按它算就按它算（例如用 query_objects / compute_metric 按定义里的条件筛）；本体里同名指标的口径不一样、按定义算不了时，照实说明两者的差别，回答里写出记忆里的这个定义，不要只按本体口径答。${conflict}`;
    })
    .join("\n");
}

/** 本体里标题或同义词说的就是这个叫法的指标（「新客」→「新客数」） */
function conflictingMetrics(rt: Pick<OntologyRuntime, "metrics">, term: string): { title: string; description: string }[] {
  const t = term.trim().toLowerCase();
  if (!t) return [];
  const out: { title: string; description: string }[] = [];
  for (const m of rt.metrics.values()) {
    const names = [m.def.title, ...(m.def.synonyms ?? [])].map((x) => String(x ?? "").toLowerCase());
    if (names.some((n) => n === t || n.startsWith(t) || n.replace(/[（(].*$/, "").trim() === t) && !out.some((x) => x.title === m.def.title)) out.push({ title: m.def.title, description: String(m.def.description ?? "").split(/[。\n]/)[0] });
  }
  return out.slice(0, 3);
}

// i18n-ignore：按个人记忆的原文认「写数的要求」（单位、小数位、千分位）与「问的是数」
const FORMAT_RULE = /(万元|亿元|千元|保留.{0,3}小数|小数点后|千分位|百分比|单位)|\b(decimal|thousands|millions|in (k|m)\b|percent)|(小数点|万円|千円|単位)/i;
const ASKS_NUMBER = /多少|几个|几成|是多少|花了|金额|花费|销售额|收入|成本|预算|ROAS|ROI|转化|占比|how (much|many)|what('s| is| was) the|spend|revenue|cost|いくら|何(人|件|個)|金額|費用|売上/i;

/** 个人记忆里写数的要求（这句话问的是数时）：门槛重跑 ds H03-3「汇报金额一律用万元，保留一位小数」写成了 29.16 万元 */
export function memoryFormatRules(memories: string[], text: string): string[] {
  if (!ASKS_NUMBER.test(String(text ?? ""))) return [];
  return memories.filter((m) => FORMAT_RULE.test(m));
}

/** 给模型的提示：照个人记忆里写数的要求写 */
export function memoryFormatHint(rules: string[]): string {
  // i18n-ignore：给模型看的提示
  return `用户的记忆里有写数的要求：${rules.map((r) => `「${r}」`).join("、")}。这一条回答里的数（正文和卡片）照这个要求写：单位、小数位照做（例如要求万元、一位小数时，123,456 元写成 12.3 万元），不要沿用工具结果的原始写法。`;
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

/** 常见广告 / 电商平台的叫法（三语）：shared/missing-data.ts（运行保护核对最后的回答也用它） */
const PLATFORMS = MISSING_PLATFORMS;

/** 这句话提到、但发起人看得到的系统集成里没有的平台（按发起人本人的权限查，不用运行内部的免检身份：别人的私有集成不算接了） */
export async function missingPlatforms(tc: { ctx: import("../store").Context }, text: string): Promise<string[]> {
  const hits = PLATFORMS.filter(([, re]) => re.test(text));
  if (!hits.length) return [];
  const { resources } = await import("../store.ts");
  const have = (await resources({ ...tc.ctx, trusted: false, system: false }, "integration").catch(() => [])).map((r) => `${r.name} ${(r.data as { slug?: string; description?: string })?.slug ?? ""} ${(r.data as { description?: string })?.description ?? ""}`).join(" ");
  return hits.filter(([, re]) => !re.test(have)).map(([n]) => n);
}
