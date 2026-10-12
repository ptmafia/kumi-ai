/**
 * 构建助手收尾时给用户的站内链接（真实模型走查 9 严重 6 与建议）：本体页、待处理、发布、绑定到 Agent（就地选择框，可以新建）。
 * 写成 Markdown 链接给用户点（会话里能点；不要放进反引号）。地址见 src/app/routes.ts 的 ?open=。
 * 以及「公共本体里已经有别的业务」的判断（走查 9 阻断 2：新业务都写进了公共本体）。
 */
import { interpolate } from "../../../shared/i18n/index.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";

const zh = (m: string, p?: Record<string, string>) => interpolate(m, p);

export type OntologyLinks = { ontology: string; pending: string; publish: string; bind: string; markdown: string };

/** 本体页、待处理、发布、绑定到 Agent 的站内地址与一行 Markdown 链接 */
export function ontologyLinks(o: { id: string; layer: "core" | "scenario" }): OntologyLinks {
  const base = o.layer === "core" ? "#/ontology/core" : `#/ontology/${o.id}`;
  const l = { ontology: base, pending: `${base}?open=pending`, publish: `${base}?open=publish`, bind: `${base}?open=bind` };
  // i18n-ignore：给模型看的链接写法（模型按用户语言改写链接文字）
  const markdown = zh("[打开本体]({ontology}) · [去待处理]({pending}) · [去发布]({publish}) · [绑定到 Agent]({bind})", l);
  return { ...l, markdown };
}

/**
 * 收尾时给模型的话：把链接原样给用户，引导绑定 Agent（就地选择或新建），不要说「不能替你创建 Agent」。
 * bound：已经绑定了这套本体的 Agent 名字——有就不再叫用户去绑定，写明发布后它们直接用新口径（走查 12：绑定后还提示「发布后去绑定」）。
 */
export function wrapUpText(o: { id: string; layer: "core" | "scenario" }, s: { upToDate?: boolean; bound?: string[] } = {}): string {
  const l = ontologyLinks(o);
  if (s.bound?.length) {
    const agents = s.bound.slice(0, 5).map((n) => `「${n}」`).join("、") + (s.bound.length > 5 ? ` 等 ${s.bound.length} 个` : "");
    // i18n-ignore：给模型看的话
    return s.upToDate
      ? zh("这套本体已经绑定了 Agent{agents}，草稿和已发布的一样，没有要发布的改动：不要叫用户去发布，也不要再叫用户去绑定。收尾时把这一行 Markdown 链接原样给用户（不要放进反引号）：[打开本体]({ontology})；告诉用户可以直接去问{agents}。", { ...l, agents })
      : zh("这套本体已经绑定了 Agent{agents}：不要再叫用户去绑定。收尾时把这一行 Markdown 链接原样给用户（不要放进反引号）：[打开本体]({ontology}) · [去待处理]({pending}) · [去发布]({publish})。发布、通过待处理由用户点；发布后{agents}马上按新的定义回答，告诉用户发布后直接去问它。", { ...l, agents });
  }
  // 草稿和已发布的一样（只存了基准问题、导入了数据）：不叫用户去发布（走查 10：点发布报「没有要发布的改动」）
  if (s.upToDate)
    // i18n-ignore：给模型看的话
    return zh(
      "草稿和已发布的版本一样，没有要发布的改动：不要叫用户去发布（基准问题、导入的数据保存后就生效）。收尾时把这一行 Markdown 链接原样给用户（不要放进反引号）：[打开本体]({ontology}) · [绑定到 Agent]({bind})。请用户点「绑定到 Agent」——会就地弹出选择框，可以选已有的 Agent，也可以直接新建一个用这套本体回答的 Agent。不要说「我不能替你创建 Agent」，也不要只列手动步骤。",
      l,
    );
  // i18n-ignore：给模型看的话
  return zh(
    "收尾时把这一行 Markdown 链接原样给用户（不要放进反引号）：{markdown}。发布、通过待处理由用户点；发布后请用户点「绑定到 Agent」——会就地弹出选择框，可以选已有的 Agent，也可以直接新建一个用这套本体回答的 Agent。不要说「我不能替你创建 Agent」，也不要只列手动步骤。",
    { markdown: l.markdown },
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
