/**
 * 搭建页头的小标签（单一主助手设计 §4.2、效果图 04 / 05）：会话标记 session.build → 标签文案、色调、要不要「结束搭建」。
 *   - 进行中：「正在搭建本体 · 第 2/5 步」「正在新建应用」「正在接入 Shopify」（没有名字时「正在接入数据」），右侧「结束搭建」；
 *   - 发布收尾退出：「本体已发布 · 5/5」「应用已发布」（绿色），不再有「结束搭建」；
 *   - 其他已退出的（用户结束、空闲退出；接入不显示步数）：页头回到只有会话名（日常问答）。
 * 按搭建种类表驱动（KINDS），未知种类按通用说法，不报错。
 * 以及会话列表的「搭建 · X」。纯函数，node 测试直接加载。
 */
import type { SessionBuild } from "../../../shared/types";
import { t } from "@/lib/i18n";

export type BuildBadge = { text: string; tone: "info" | "ok"; canEnd: boolean };

type Build = { kind: string; active: boolean; step?: number; total?: number; outcome?: string; target?: { name?: string } };
type KindView = {
  /** 进行中的标签（name = 搭建对象的名字，可能为空） */
  active: (b: Build, name: string) => string;
  /** 发布收尾退出后的标签；没有 = 退出后页头回到只有会话名 */
  published?: (b: Build) => string;
  /** 列表「搭建 · X」没有名字时的 X */
  word: () => string;
};

const totalOf = (b: Build) => (b.total && b.total > 0 ? b.total : 5);
/** 按搭建种类的标签（表驱动；新种类加一行即可，未知种类按通用说法） */
const KINDS: Record<string, KindView> = {
  ontology: {
    active: (b) => t("正在搭建本体 · 第 {step}/{total} 步", { step: Math.max(1, Math.min(totalOf(b), b.step ?? 1)), total: totalOf(b) }),
    published: (b) => t("本体已发布 · {step}/{total}", { step: totalOf(b), total: totalOf(b) }),
    word: () => t("build-kind::本体"),
  },
  app: { active: () => t("正在新建应用"), published: () => t("应用已发布"), word: () => t("build-kind::应用") },
  integration: { active: (_b, name) => (name ? t("正在接入 {name}", { name }) : t("正在接入数据")), word: () => t("build-kind::数据接入") },
  mcp: { active: (_b, name) => (name ? t("正在接入 {name}", { name }) : t("正在接入 MCP")), word: () => t("build-kind::MCP 接入") },
  skill: { active: () => t("正在新建技能"), word: () => t("build-kind::技能") },
};
const GENERIC: KindView = { active: () => t("正在搭建"), word: () => t("build-kind::搭建") };
const viewOf = (kind: string): KindView => KINDS[kind] ?? GENERIC;

export function buildBadge(b: SessionBuild | Build | null | undefined): BuildBadge | null {
  if (!b) return null;
  const v = viewOf(b.kind);
  if (b.active) return { text: v.active(b, b.target?.name?.trim() ?? ""), tone: "info", canEnd: true };
  if (b.outcome === "published" && v.published) return { text: v.published(b), tone: "ok", canEnd: false };
  return null;
}

/** 会话列表的「搭建 · X」：X = 搭建对象的名字，没有时用 fallback（侧栏传会话名），再没有就是「本体 / 应用 / 数据接入」；没搭建过的会话 null */
export function buildListLabel(b: SessionBuild | Build | null | undefined, fallback?: string): string | null {
  if (!b) return null;
  const name = b.target?.name?.trim() || fallback?.trim() || viewOf(b.kind).word();
  return t("搭建 · {name}", { name });
}

/** 「搭建 · 」这一段（侧栏行首用浅色显示，名字照常） */
export const buildListPrefix = (): string => t("搭建 · {name}", { name: "" }).trimEnd();
