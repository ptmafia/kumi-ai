// 外露核对前移到工具层（稳定性反馈 2026-10-14「修法分层」第 2 层，I1 / I2 / M4 / M5 / I7）：
// show_card（标题、副标题、列名、文字格）、ask_user（提问卡上看得到的文字，所有场景）、set_task_title、remember / 记忆写入——
// 给人看的文字露了实现细节（工具名、字段名、内部语法 $ref / [step:]、内部 id、路径、端口……，shared/implementation-leak.ts）
// 就当场退回，写明哪几个词、怎么改；模型改好再调。这是工具自己的校验错误，不占运行保护每次运行一次的提醒名额。
// 同一次运行、同一个工具退回两次后放行（宁可放过，不卡死：数据本身就带这种词时不至于反复退回）。
// 用户这次的问题里写了的词不算；搭建应用 / 技能 / 集成时英文标识是在建的东西本身，只拦工具名、内部语法、内部 id、路径、端口。
import { implementationLeaks } from "../../shared/implementation-leak.ts";
import { ontologyNamesOf } from "./quality/checks/leak.ts";
import type { ToolContext } from "./tools";
import { onRunFinished } from "./run-hooks";

/** 每次运行每个工具已经因为外露退回了几次 */
const refused = new Map<string, number>();
const MAX_REFUSALS = 2;

export type GuardText = { text: string | undefined | null; /** 数据的值（表格文字格、选项里的业务名）：只认确定是实现细节的 */ data?: boolean };

export type LeakContext = { question: string; technical: boolean; answer?: boolean; /** 本体里的英文名：英文标识只在是已知名字时才算外露（#32） */ names?: string[] };

/** 这次运行的核对口径 */
export function leakContext(tc: Pick<ToolContext, "userText" | "build"> & { ontology?: unknown }, answer = false): LeakContext {
  const names = ontologyNamesOf(tc.ontology);
  return { question: tc.userText ?? "", technical: !!tc.build?.active && tc.build.kind !== "ontology", ...(answer ? { answer } : {}), ...(names.length ? { names } : {}) };
}

/** 一组给人看的文字里露出的实现细节（去重） */
export function textLeaks(texts: GuardText[], ctx: LeakContext): string[] {
  const out = new Set<string>();
  const plain = texts.filter((x) => !x.data && x.text).map((x) => x.text!).join("\n");
  const data = texts.filter((x) => x.data && x.text).map((x) => x.text!).join("\n");
  for (const w of implementationLeaks(plain, ctx)) out.add(w);
  for (const w of implementationLeaks(data, { ...ctx, data: true })) out.add(w);
  return [...out].slice(0, 8);
}

/**
 * 有外露就抛错退回（给模型看的说明，中文）；同一运行同一工具第 3 次起放行。where：哪里的文字（「卡片」「提问卡」「任务标题」「记忆」）
 */
export function refuseLeaks(tc: Pick<ToolContext, "runId" | "userText" | "build" | "ontology">, tool: string, where: string, texts: GuardText[], /** 这张卡自己的标识（表单的字段键、表格的列键）：原样写进给人看的文字就是外露（#32 只认已知的名字） */ ownNames: Iterable<string> = []): void {
  // 卡片是回答的一部分：照抄进来的模型说明（「用户要看时…」）也认（乔布斯评审 P0-4）
  const ctx = leakContext(tc, tool === "show_card");
  const own = [...ownNames];
  const leaks = textLeaks(texts, own.length ? { ...ctx, names: [...(ctx.names ?? []), ...own] } : ctx);
  if (!leaks.length) return;
  const key = `${tc.runId}\0${tool}`;
  const n = refused.get(key) ?? 0;
  if (n >= MAX_REFUSALS) return;
  refused.set(key, n + 1);
  // i18n-ignore：给模型看的工具错误
  // 第一句是给人看的（步骤行只显示第一句，不重复那些词）；后面是给模型的改法
  throw new Error(
    `${where}里有用户看不懂的说法，已退回改写。要改的词：${leaks.map((w) => `「${w}」`).join("、")}（工具名、字段名、内部语法、内部编号、路径、端口，用户看不懂，也不该看到）。` +
      `改法：换成业务说法（字段写它的中文名 / 显示名，内部编号、$ref、[step:…] 不要写进文字），其余不变，再调用一次 ${tool}。`,
  );
}

/** 运行结束：清掉这次运行的计数 */
onRunFinished((e) => {
  const prefix = `${e.runId}\0`;
  for (const k of refused.keys()) if (k.startsWith(prefix)) refused.delete(k);
});

// ---------------------------------------------------------------- 卡片（show_card）

/** 卡片里当「名字 / 说明」显示的键：按说法核对（字段名、英文标识也算） */
const LABEL_KEYS = new Set(["label", "title", "subtitle", "name", "unit", "caption", "note", "legend", "xLabel", "yLabel", "group", "series"]);
/** 不是给人看的文字（标识、地址、枚举、引用） */
const SKIP_KEYS = new Set(["id", "key", "url", "assetId", "stepId", "image", "href", "linkUrl", "finalUrl", "displayUrl", "$ref", "$calc", "type", "select", "score", "severity", "start", "end", "format", "color", "kind", "style", "requires", "target", "sendAt", "scheduledAt", "fromAddress", "html", "media", "path1", "path2", "placement", "cta"]);
/** 下面是数据的值（表格行、图表数据点） */
const DATA_KEYS = new Set(["rows", "points", "values", "data", "series_data"]);
/** 渠道预览（广告、邮件、帖子）的正文是营销文案本身：只核对卡片标题 */
const PREVIEW_TYPES = new Set(["meta_ad", "google_ad", "email", "channel_post"]);

/** 卡片上给人看的文字：标题、副标题、说明按说法核对；data 里名字类的键按说法，其余文字格按数据的值 */
export function cardTexts(spec: { type: string; title?: string; subtitle?: string; note?: string; data?: unknown }): GuardText[] {
  // 卡片下方的说明（note）也是给人看的（真实复测 r15 pause4：说明里漏出「{{$ref:s2#/topTotal/value}}」；日语：说明里写了内部编号）
  const out: GuardText[] = [{ text: spec.title }, { text: spec.subtitle }, { text: spec.note }];
  if (PREVIEW_TYPES.has(spec.type)) return out;
  // 表格的行（rows）、图表的点（points / values）里是数据的值：键名是列名，「name」列里可能就是用户的活动名，一律按数据的值核对
  const walk = (v: unknown, key: string, depth: number, data: boolean) => {
    if (depth > 6 || SKIP_KEYS.has(key)) return;
    if (typeof v === "string") out.push(!data && LABEL_KEYS.has(key) ? { text: v } : { text: v, data: true });
    else if (Array.isArray(v)) for (const x of v) walk(x, key, depth + 1, data);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, k, depth + 1, data || DATA_KEYS.has(k));
  };
  walk(spec.data, "", 0, false);
  return out;
}

// ---------------------------------------------------------------- 提问卡（ask_user）

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** 提问卡上给人看的文字：标题、说明、字段名与说明、选项说明按说法核对；选项名是业务名，按数据的值核对（没写选项名时界面把值转成可读文字） */
export function questionTexts(q: { title?: string; description?: string; form?: unknown }): GuardText[] {
  const out: GuardText[] = [{ text: q.title }, { text: q.description }];
  const options = (p: Record<string, unknown>) => {
    for (const o of Array.isArray(p.oneOf) ? p.oneOf : []) {
      const x = obj(o);
      if (typeof x.title === "string") out.push({ text: x.title, data: true });
      if (typeof x.description === "string") out.push({ text: x.description });
    }
  };
  for (const raw of Object.values(obj(obj(q.form).properties))) {
    const p = obj(raw);
    if (typeof p.title === "string") out.push({ text: p.title });
    if (typeof p.description === "string") out.push({ text: p.description });
    options(p);
    options(obj(p.items));
  }
  return out;
}
