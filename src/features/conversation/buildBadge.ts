/**
 * 搭建页头的小标签（单一主助手设计 §4.2、效果图 04 / 05）：会话标记 session.build → 标签文案、色调、要不要「结束搭建」。
 *   - 进行中：「正在搭建本体 · 第 2/5 步」「正在新建应用」「正在接入 Shopify」（没有名字时「正在接入数据」），右侧「结束搭建」；
 *   - 暂停（运行被停止或失败，搭建还没完）：「本体搭建已暂停 · 第 2/5 步」「搭建已暂停」，悬停「搭建已暂停，发消息接着搭」，照样能「结束搭建」；
 *   - 发布收尾退出：「本体已发布 · 5/5」「应用已发布」（绿色），不再有「结束搭建」；
 *   - 其他已退出的（用户结束、空闲退出；接入不显示步数）：页头回到只有会话名（日常问答）。
 * 按搭建种类表驱动（KINDS），未知种类按通用说法，不报错。
 * 以及会话列表的「搭建 · X」。纯函数，node 测试直接加载。
 */
import type { SessionBuild } from "../../../shared/types";
import { t } from "@/lib/i18n";

/**
 * text：完整标签（悬停、读屏）；action + name：页头分两段显示——动作不截断，名字（用户起的，可能很长）截断并悬停看全文（UX 审查 #9，
 * 日文「Shopify 海外旗舰店… を接続中」整句截断会把动作截没）；endLabel：结束按钮按种类（接入类写「结束接入」）。
 */
export type BuildBadge = { text: string; action: string; name?: string; tone: "info" | "ok" | "neutral"; canEnd: boolean; endLabel?: string; hint?: string };

type Build = { kind: string; active: boolean; paused?: boolean; step?: number; total?: number; outcome?: string; target?: { id?: string; name?: string; layer?: string } };
type KindView = {
  /** 进行中的标签（name = 搭建对象的名字，可能为空） */
  active: (b: Build, name: string) => string;
  /** 暂停时的标签；没有 = 「搭建已暂停」 */
  paused?: (b: Build) => string;
  /** 发布收尾退出后的标签；没有 = 退出后页头回到只有会话名 */
  published?: (b: Build) => string;
  /** 列表「搭建 · X」没有名字时的 X */
  word: () => string;
  /** 有名字时页头分两段的动作（「正在接入」）；没有 = 名字不进标签。split 给了时只在它为真时分两段（例如只有改已有的才带名字） */
  action?: () => string;
  split?: (b: Build) => boolean;
  /** 分两段时名字怎么写（加书名号）；没有 = 原样 */
  nameText?: (name: string) => string;
  /** 结束按钮；没有 = 「结束搭建」 */
  end?: () => string;
};

const totalOf = (b: Build) => (b.total && b.total > 0 ? b.total : 5);
const stepOf = (b: Build) => Math.max(1, Math.min(totalOf(b), b.step ?? 1));
/** 暂停时的悬停说明（页头标签、会话列表标签） */
const pausedHint = () => t("搭建已暂停，发消息接着搭");
/** 按搭建种类的标签（表驱动；新种类加一行即可，未知种类按通用说法） */
const KINDS: Record<string, KindView> = {
  ontology: {
    // 场景本体写明「场景本体」：用户一眼看出这次是新建场景、不是在改公共本体（2026-10-14 走查 P0-3）
    active: (b) => (b.target?.layer === "scenario" ? t("正在搭建场景本体 · 第 {step}/{total} 步", { step: stepOf(b), total: totalOf(b) }) : t("正在搭建本体 · 第 {step}/{total} 步", { step: stepOf(b), total: totalOf(b) })),
    paused: (b) => t("本体搭建已暂停 · 第 {step}/{total} 步", { step: stepOf(b), total: totalOf(b) }),
    published: (b) => t("本体已发布 · {step}/{total}", { step: totalOf(b), total: totalOf(b) }),
    word: () => t("build-kind::本体"),
  },
  app: { active: () => t("正在新建应用"), published: () => t("应用已发布"), word: () => t("build-kind::应用") },
  integration: { active: (_b, name) => (name ? t("正在接入 {name}", { name }) : t("正在接入数据")), word: () => t("build-kind::数据接入"), action: () => t("build-action::正在接入"), end: () => t("结束接入") },
  mcp: { active: (_b, name) => (name ? t("正在接入 {name}", { name }) : t("正在接入 MCP")), word: () => t("build-kind::MCP 接入"), action: () => t("build-action::正在接入"), end: () => t("结束接入") },
  skill: { active: () => t("正在新建技能"), word: () => t("build-kind::技能") },
  // 新建 Agent：新建时「正在新建 Agent」；改已有的（目标带 id）「正在修改「X」」；发布收尾「Agent 已发布」
  agent: {
    active: (b, name) => (b.target?.id && name ? t("正在修改「{name}」", { name }) : t("正在新建 Agent")),
    published: () => t("Agent 已发布"),
    word: () => t("build-kind::Agent"),
    action: () => t("build-action::正在修改"),
    split: (b) => !!b.target?.id,
    nameText: (name) => t("「{name}」", { name }),
  },
};
const GENERIC: KindView = { active: () => t("正在搭建"), word: () => t("build-kind::搭建") };
const viewOf = (kind: string): KindView => KINDS[kind] ?? GENERIC;

export function buildBadge(b: SessionBuild | Build | null | undefined): BuildBadge | null {
  if (!b) return null;
  const v = viewOf(b.kind);
  if (b.active && b.paused) {
    const text = v.paused?.(b) ?? t("搭建已暂停");
    return { text, action: text, tone: "neutral", canEnd: true, endLabel: v.end?.() ?? t("结束搭建"), hint: pausedHint() };
  }
  if (b.active) {
    const name = b.target?.name?.trim() ?? "";
    const text = v.active(b, name);
    const split = !!name && !!v.action && (v.split?.(b) ?? true);
    return { text, ...(split ? { action: v.action!(), name: v.nameText?.(name) ?? name } : { action: text }), tone: "info", canEnd: true, endLabel: v.end?.() ?? t("结束搭建") };
  }
  if (b.outcome === "published" && v.published) {
    const text = v.published(b);
    return { text, action: text, tone: "ok", canEnd: false };
  }
  return null;
}

/** 会话列表（侧栏、全部会话）的搭建标签（UX 审查 #10）：行文字是会话名，旁边一个小标签——进行中「搭建中」，暂停「可继续」，其余「搭建」；悬停看「搭建 · X」 */
export function buildListTag(b: SessionBuild | Build | null | undefined): string | null {
  if (!b) return null;
  if (b.active && b.paused) return t("build-tag::可继续");
  if (b.active) return t("build-tag::搭建中");
  // 发布收尾退出的写「已发布」（演示走查：发布后侧栏仍是「搭建」，看着像还没完），与页头「本体已发布 · 5/5」一致
  return b.outcome === "published" && viewOf(b.kind).published ? t("build-tag::已发布") : t("build-tag::搭建");
}

type Stamped = { active: boolean; startedAt?: number };

/**
 * 会话页（会话详情 + 运行事件）与侧栏（bootstrap，轮询 / 聚焦 / 别的窗口广播时刷新）各有一份搭建标记，取较新的一份。
 * 会话页只在自己订阅的运行里收到 build_mode 事件：别的窗口发起的运行、从本体页发布（发布收尾退出时会话没有在跑的运行，不发事件）、
 * 空闲退出，会话页都收不到，页头会停在「第 3/5 步」，侧栏却已经是退出后的样子（演示走查）。
 * 规则：开始时间更晚的是新的一次搭建；同一次搭建里，退出是终态——有一边已经退出就用退出的那份；其余用会话页的（步数按事件更新得更及时）。
 */
export function freshBuild<B extends Stamped>(page: B | null | undefined, list: B | null | undefined): B | null | undefined {
  if (!list) return page;
  if (!page) return list;
  const a = page.startedAt ?? 0;
  const b = list.startedAt ?? 0;
  if (a !== b) return b > a ? list : page;
  return page.active && !list.active ? list : page;
}

/** 会话页这份已经过期（侧栏那份更新）：要重新拉一次会话（接上「已发布」卡等在别处写进会话的内容） */
export const staleBuild = <B extends Stamped>(page: B | null | undefined, list: B | null | undefined): boolean => !!list && freshBuild(page, list) === list && list !== page && JSON.stringify(list) !== JSON.stringify(page);

/** 会话列表标签的悬停补充：暂停时「搭建已暂停，发消息接着搭」；其余 null */
export function buildListHint(b: SessionBuild | Build | null | undefined): string | null {
  return b?.active && b.paused ? pausedHint() : null;
}

/** 会话列表的「搭建 · X」：X = 搭建对象的名字，没有时用 fallback（侧栏传会话名），再没有就是「本体 / 应用 / 数据接入」；没搭建过的会话 null */
export function buildListLabel(b: SessionBuild | Build | null | undefined, fallback?: string): string | null {
  if (!b) return null;
  const name = b.target?.name?.trim() || fallback?.trim() || viewOf(b.kind).word();
  return t("搭建 · {name}", { name });
}
