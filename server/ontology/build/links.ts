/**
 * 搭本体收尾时给用户的站内链接（真实模型走查 9 严重 6 与建议）：本体页、待处理、发布。
 * 写成 Markdown 链接给用户点（会话里能点；不要放进反引号）。地址见 src/app/routes.ts 的 ?open=。
 * 单一主助手（设计 §4.4）：发布后 Kumi 在任何会话里都能用这套本体回答，不再有「绑定到 Agent」这一步。
 * 以及「公共本体里已经有别的业务」的判断（走查 9 阻断 2：新业务都写进了公共本体）。
 */
import { interpolate } from "../../../shared/i18n/index.ts";
import type { CaseVerdict } from "../../../shared/ontology/answerability.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";

const zh = (m: string, p?: Record<string, string>) => interpolate(m, p);

export type OntologyLinks = { ontology: string; pending: string; publish: string; markdown: string };

/** 本体页、待处理、发布的站内地址与一行 Markdown 链接 */
export function ontologyLinks(o: { id: string; layer: "core" | "scenario" }): OntologyLinks {
  const base = o.layer === "core" ? "#/ontology/core" : `#/ontology/${o.id}`;
  const l = { ontology: base, pending: `${base}?open=pending`, publish: `${base}?open=publish` };
  // i18n-ignore：给模型看的链接写法（模型按用户语言改写链接文字）
  const markdown = zh("[打开本体]({ontology}) · [去待处理]({pending}) · [去发布]({publish})", l);
  return { ...l, markdown };
}

/** 收尾的建议问题：基准问题里现在能回答的前 n 道（去重、保持顺序） */
export function suggestedQuestions(cases: Pick<CaseVerdict, "input" | "status">[], n = 3): string[] {
  const out: string[] = [];
  for (const c of cases) {
    const q = c.input.trim();
    if (c.status !== "answerable" || !q || out.includes(q)) continue;
    out.push(q);
    if (out.length >= n) break;
  }
  return out;
}

/** 「已发布，现在就可以问」那一句与建议问题（给模型看的话） */
function askNow(questions: string[]): string {
  // i18n-ignore：给模型看的话
  const head = "先用一句话告诉用户「已发布，现在就可以问」（按用户的语言），并说明之后在任何会话里问，Kumi 都按这套本体回答，不需要再做任何设置。";
  if (!questions.length)
    // i18n-ignore：给模型看的话
    return head + "这套本体还没有能回答的基准问题：请用户直接说想问什么，不要自己编示例问题。";
  // i18n-ignore：给模型看的话
  return head + zh("然后调 ask_user 给 3 个建议问题当选项（单选，原话照抄，不改写）：{list}。用户选了哪道，就把它当成用户的下一个问题，用这套本体直接回答。", { list: questions.map((q) => `「${q}」`).join("、") });
}

/**
 * 收尾时给模型的话（单一主助手设计 §4.4、效果图 05）：发布后马上能问——「已发布，现在就可以问」+ 3 个建议问题。
 * upToDate：草稿和已发布的一样（没有要发布的改动），直接说可以问（ask_user 给建议问题）；
 * 否则在会话里调 publish_ontology 请用户确认发布（确认卡就是发布对话框），结果卡上带建议问题；用户不能发布时才给发布链接。
 * 不再引导「绑定到 Agent」：Kumi 不受限制，所有已发布的本体都能用。
 */
export function wrapUpText(o: { id: string; layer: "core" | "scenario" }, s: { upToDate?: boolean; questions?: string[] } = {}): string {
  const l = ontologyLinks(o);
  const questions = (s.questions ?? []).slice(0, 3);
  // 草稿和已发布的一样（只存了基准问题、导入了数据）：不叫用户去发布（走查 10：点发布报「没有要发布的改动」）
  if (s.upToDate)
    // i18n-ignore：给模型看的话
    return zh("草稿和已发布的版本一样，没有要发布的改动：不要叫用户去发布（基准问题、导入的数据保存后就生效）。", {}) + askNow(questions) + zh("需要时附上这一行 Markdown 链接（不要放进反引号）：[打开本体]({ontology})。", l);
  // i18n-ignore：给模型看的话
  const list = questions.length ? zh("（{list}）", { list: questions.map((q) => `「${q}」`).join("、") }) : "";
  // i18n-ignore：给模型看的话
  return zh(
    "接着调 publish_ontology 请用户确认发布（确认卡就是发布对话框的检查与确认，用户点「发布」才发；用户说「发布吧」也这样做）。" +
      "发布成功后结果就是「已发布，现在就可以问」卡，带 3 个能直接点的建议问题{list}：不要再用 ask_user 或 show_card 列建议问题。之后在任何会话里问，Kumi 都按这套本体回答，不需要再做任何设置。" +
      "用户不能发布时 publish_ontology 会说明：把这一行 Markdown 链接原样给用户（不要放进反引号）：{markdown}，请能发布的人来发布。",
    { list, markdown: l.markdown },
  );
}

type BuildRecord = { scratch?: { imports?: { type?: string; sessionId?: string }[]; proposed?: Record<string, unknown> } };

/**
 * 公共本体草稿里「别的业务」：团队维护的类型（团队维护 / 上传导入的），不是这个会话长出来的。
 * 有的话，新业务要先建场景，不写进公共本体（来自集成的类型不算，只能放公共本体）。
 */
export function otherBusinessTypes(draft: OntologyDef, sessionId: string): { name: string; title: string }[] {
  const build = (draft.build ?? {}) as BuildRecord;
  const mine = new Set((build.scratch?.imports ?? []).filter((x) => x?.sessionId === sessionId && typeof x.type === "string").map((x) => x.type!));
  return (draft.types ?? []).filter((t) => !t.retired && t.origin === "native" && !mine.has(t.name)).map((t) => ({ name: t.name, title: t.title || t.name }));
}
