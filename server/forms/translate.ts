/**
 * 表单的 AI 翻译（设计 §7「语言」、§10）：加语言时把草稿里缺这门语言的文字补上，直接写进草稿（修订号 +1，记一条修订）。
 * 照 survey-form backend/src/translate.ts：不让 AI 重写整份表单，只把要译的文字按段发过去（每批约 40 段、几批并行），
 * AI 只回「编号 → 译文」，程序按 collectTexts 的位置写回；漏译的段再补一次，还缺就如实报数。
 */
import { fail, type Context } from "../store";
import { translate, type Locale as UiLocale } from "../../shared/i18n/index.ts";
import { collectTexts, isLocale, LOCALE_NAMES, type FormDef, type Locale } from "../../shared/forms/form.ts";
import { pipeRefs } from "../../shared/forms/piping.ts";
import type { TranslateResult } from "../../shared/forms/api.ts";
import { staleRev } from "../modules/adapter.ts";
import { recordRevision } from "../modules/revisions.ts";
import { checkDraft, draftOf, loadForm, writeDraft } from "./service.ts";
import { ask, pickJson } from "./llm.ts";

const BATCH = 40;
const PARALLEL = 4;
const MAX_TEXTS = 1500;

// 给模型看的提示词（不进界面）
const rules = (from: string, to: string) => `你是专业的调研问卷译者。把用户给的 JSON 里每一段文字从${from}译成${to}。

- 这些是问卷里给填写者看的文字：标题、说明、题目、选项、量表两端说明、输入框里的提示语、结束页等。译文要自然、礼貌，符合当地问卷的习惯说法；简短的选项和提示语也要译，不能留原文。
- 链接写法 [文字](https://…) 只译方括号里的文字，括号里的地址原样保留。
- 数字、金额、单位、品牌名、产品名、邮箱示例（如 name@example.com）保持原样；数字一律写 0–9（阿拉伯语也不用 ٠١٢٣ 这类写法）。
- {{a:xxx}} 这样的占位符**原样抄过去**：不要翻译、不要改大括号里的内容、不要增删、不要调整它周围的标点使它分家。它在填写时会被换成填写者前面的答案，所以译文里要把它放在读得通的位置。
- 不增不减：输入有多少个编号，输出就有多少个，编号原样保留。
- 只输出一个 JSON 对象：{"编号": "译文", …}，不要输出别的。`;

type Item = { id: string; text: string };

async function translateBatch(ctx: Context, sourceRef: string, items: Item[], from: string, to: string): Promise<Record<string, string>> {
  const text = await ask(ctx, rules(from, to), JSON.stringify(Object.fromEntries(items.map((x) => [x.id, x.text]))), { source: "form_translate", sourceRef, maxTokens: 8000 });
  const out = pickJson(text) as Record<string, unknown> | null;
  const res: Record<string, string> = {};
  if (out && typeof out === "object" && !Array.isArray(out))
    for (const { id } of items) {
      const v = out[id];
      if (typeof v === "string" && v.trim()) res[id] = v.trim().slice(0, 4000);
    }
  return res;
}

/** 分批并行；一批失败（模型出错）只记日志，那一批算漏译；没有模型时整体报错 */
async function runAll(ctx: Context, sourceRef: string, items: Item[], from: string, to: string): Promise<Record<string, string>> {
  const batches: Item[][] = [];
  for (let i = 0; i < items.length; i += BATCH) batches.push(items.slice(i, i + BATCH));
  const result: Record<string, string> = {};
  for (let i = 0; i < batches.length; i += PARALLEL) {
    const done = await Promise.all(
      batches.slice(i, i + PARALLEL).map((b) =>
        translateBatch(ctx, sourceRef, b, from, to).catch((e) => {
          if ((e as { code?: string })?.code === "model_unavailable") throw e;
          console.warn("[forms] 翻译一批失败：" + (e instanceof Error ? e.message : String(e)));
          return {} as Record<string, string>;
        }),
      ),
    );
    for (const r of done) Object.assign(result, r);
  }
  return result;
}

/** 把草稿补译成 locales 里的语言（并把它们加进启用的语言）；都有译文时不调用模型、不改草稿 */
export async function translateForm(ctx: Context, id: string, body: { locales: unknown; baseRev?: unknown }, ui: UiLocale): Promise<TranslateResult> {
  const { row } = await loadForm(ctx, id, "edit");
  if (typeof body.baseRev === "number" && body.baseRev !== row.draftRev) staleRev(row.draftRev);
  const list = Array.isArray(body.locales) ? body.locales : [];
  if (!list.length || list.length > 6 || !list.every(isLocale)) fail(400, "语言设置不对");
  const def = structuredClone(draftOf(row)) as FormDef;
  const source = def.defaultLocale;
  const targets = [...new Set(list as Locale[])].filter((l) => l !== source);
  const sourceRef = `form:${row.id}`;
  let translated = 0;
  let missing = 0;
  for (const to of targets) {
    const all = collectTexts(def);
    const todo = all
      .map((x, i) => ({ id: `t${i}`, ref: x.text, text: (x.text[source] ?? "").slice(0, 4000) }))
      .filter((x) => x.text.trim() && !x.ref[to]?.trim())
      .slice(0, MAX_TEXTS);
    if (todo.length) {
      const items = todo.map(({ id, text }) => ({ id, text }));
      const first = await runAll(ctx, sourceRef, items, LOCALE_NAMES[source], LOCALE_NAMES[to]);
      const left = items.filter((x) => !first[x.id]);
      const got = left.length ? { ...first, ...(await runAll(ctx, sourceRef, left, LOCALE_NAMES[source], LOCALE_NAMES[to])) } : first;
      for (const x of todo)
        // 占位符被 AI 翻掉 / 漏掉的宁可不译（照 survey-form 1.16）：这种错只有切到那个语言的人看得见，算漏译
        if (got[x.id] && pipeRefs(x.text).join("|") === pipeRefs(got[x.id]!).join("|")) {
          x.ref[to] = got[x.id];
          translated++;
        } else missing++;
    }
    if (!def.locales.includes(to)) def.locales = [...def.locales, to];
  }
  const changed = translated > 0 || def.locales.length !== draftOf(row).locales.length;
  if (!changed) return { rev: row.draftRev, translated: 0, missing };
  const next = checkDraft(def);
  const rev = await writeDraft(ctx, row.id, row.draftRev, next);
  const names = targets.map((l) => LOCALE_NAMES[l]).join(" / ");
  await recordRevision(ctx, { assetId: row.id, rev, label: translate(ui, "AI 翻译成 {locales}", { locales: names }), source: "user", snapshot: row.draft });
  return { rev, translated, missing };
}
