// Kumi 一条消息开始时的隐藏提示（发布门槛 A / D / J 类的「轻量前置判断」；不用分类器，R9 结论）：
//   - 场景：只有一个场景可能相关时提示它；多于一个、用户没点名时给现成的提问表单（server/ontology/scene-ask.ts）；
//   - 口径：这句话提到了有多个口径的指标、又没指明口径时，把口径字段并进同一张提问表单（server/ontology/basis.ts）；
//   - 搭建：命中明确的搭建说法时提示第一步调 start_build（没有权限时提示直接说明，server/engine/build-modes.ts）。
// 都放在一个 <ontology_hint> 块里（语言判断、记录里的隐藏类型都按这个块认，见 language-reminder.ts 的 MODEL_BLOCKS）。
// 提示只是参考；compute_metric / query_objects 另有服务端闸，提示没起作用时也不会不问就算。
import { runOf } from "./run-context.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { ONTOLOGY_HINT_END, ONTOLOGY_HINT_START, ontologyHintText } from "../ontology/kumi-scope.ts";
import { basisField, basisInputs, unresolvedFamilies } from "../ontology/basis.ts";
import { needsSceneAsk, sceneNote, sceneQuestionField } from "../ontology/scene-ask.ts";
import { buildIntentHint } from "./build-modes.ts";
import type { TermLang } from "../../shared/ontology/term-dictionary.ts";

const ASK_TITLE: Record<TermLang, string> = { zh: "先确认一下", en: "A quick check first", ja: "先に確認させてください" };

/** 这次运行的提示正文（不带外层标签）；没有要提示的返回 null */
export async function kumiTurnHintBody(runId: string, text: string): Promise<string | null> {
  const rec = runOf(runId);
  if (!rec || rec.parentRunId) return null;
  const tc = rec.tc;
  const userText = tc.userText ?? text;
  const parts: string[] = [];
  const kumi = !!tc.effectiveCfg && isKumiConfig(tc.effectiveCfg) && rec.mention?.role !== "mentioned";

  if (tc.ontology && !tc.ontologyEval) {
    const inputs = await basisInputs(tc);
    const lang = inputs.lang;
    const relevant = tc.ontologyCatalog?.relevant ?? [];
    const sceneAsk = needsSceneAsk(tc, inputs.questions);
    // 只有一个场景可能相关（或这次对话已经在用其中一个）：照旧提示它
    if (!sceneAsk && relevant.length) {
      const one = relevant.find((e) => tc.ontologyInUse?.has(e.id)) ?? (relevant.length === 1 ? relevant[0] : null);
      const t = one ? ontologyHintText([one]) : null;
      if (t) parts.push(t.replace(ONTOLOGY_HINT_START, "").replace(ONTOLOGY_HINT_END, "").replace("（系统附上的提示，不是用户说的话。）", "").trim());
    }
    const ids = relevant.length ? new Set([...relevant.map((e) => e.id), ...(tc.ontology.core ? [tc.ontology.core.id] : [])]) : undefined;
    const families = unresolvedFamilies(tc.ontology, userText, inputs, ids);
    if (sceneAsk || families.length) {
      const properties: Record<string, unknown> = {};
      if (sceneAsk) properties.scene = sceneQuestionField(sceneAsk, lang);
      families.forEach((f, i) => (properties[families.length === 1 ? "basis" : `basis_${i + 1}`] = basisField(f, lang)));
      const args = { title: ASK_TITLE[lang], form: { type: "object", properties, required: Object.keys(properties) } };
      // i18n-ignore：给模型看的提示
      const why = [
        sceneAsk ? sceneNote(sceneAsk) : "",
        families.length
          ? `${families.map((f) => `「${f.term}」有 ${f.variants.length} 个口径（${f.variants.map((v) => v.label).join(" / ")}）`).join("；")}，用户没指明、会话里没选过、个人记忆里也没有偏好：先问再算，不要几个口径都算，也不要自己挑。用户跳过时按默认口径（${families.map((f) => f.variants.find((v) => v.name === f.fallback)?.label).join("、")}）算，回答第一句写明「按…（你没指定）」。`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      // i18n-ignore：同上
      parts.push(`${why}\n第一步就调用 ask_user，参数原样用（选项已经按用户的语言写好）：${JSON.stringify(args)}`);
    }
  }
  if (kumi) {
    const b = buildIntentHint(userText, { role: tc.ctx.role, build: tc.build });
    if (b) parts.push(b);
  }
  return parts.length ? parts.join("\n") : null;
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
