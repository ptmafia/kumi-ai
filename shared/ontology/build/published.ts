/**
 * 「已发布，现在就可以问」卡（效果图 05；单一主助手设计 §4.4）：本体发布成功后会话里出现的那张卡。
 * - 在会话里发布（publish_ontology）：是这个工具结果的 details（kind = ONTOLOGY_PUBLISHED_TYPE）；
 * - 从本体页发布：服务端往在搭这套本体的会话里写一条可见说明（custom 消息，customType = ONTOLOGY_PUBLISHED_TYPE，details 同一份）。
 * 名字、类型名、平台名、问题都是用户内容；界面文案在前端翻译。
 */
export const ONTOLOGY_PUBLISHED_TYPE = "kumi.ontology_published";

export type OntologyPublishedData = {
  kind: typeof ONTOLOGY_PUBLISHED_TYPE;
  ontologyId: string;
  layer: "core" | "scenario";
  /** 显示名：搭建对象的业务名（「DTC 投放」），没有时用本体名 */
  name: string;
  v: number;
  /** 对象类型数、指标数（场景：自己的 + 用到的公共类型） */
  types: number;
  metrics: number;
  /** 数据来自哪些系统集成（名字） */
  sources: string[];
  /** 建议问题：基准问题里能回答的前 3 道（点了直接作为下一条消息发出） */
  questions: string[];
};

/** 给模型看的那句（写进会话的说明正文；按用户的语言由模型转述） */
export function publishedNoteText(d: Pick<OntologyPublishedData, "name" | "v" | "questions">): string {
  // i18n-ignore：给模型看的话
  const qs = d.questions.length ? `建议问题（卡片上能直接点）：${d.questions.map((q) => `「${q}」`).join("、")}。` : "";
  // i18n-ignore：给模型看的话
  return `用户在本体页发布了「${d.name}」v${d.v}：已发布，现在就可以问。${qs}之后在任何会话里问，Kumi 都按这套本体回答。`;
}

export const isOntologyPublishedData = (v: unknown): v is OntologyPublishedData =>
  !!v && typeof v === "object" && (v as { kind?: unknown }).kind === ONTOLOGY_PUBLISHED_TYPE && typeof (v as { ontologyId?: unknown }).ontologyId === "string";
