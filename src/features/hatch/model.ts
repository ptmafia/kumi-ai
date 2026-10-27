/**
 * 孵化你的 Kumi 的前端纯逻辑（规则在 shared/hatch.ts；服务端 server/onboarding/hatch.ts）：用时、进度文字、每个格子的一句话与去处、
 * 「刚长出来」（本次浏览器会话里，从等待变亮的格子；sessionStorage 记上次看到的样子）。node 测试直接加载。
 */
import { msg } from "../../../shared/i18n/index.ts";
import { HATCH_CELLS, SECTION_CELL, freshDiff, tightCjk, type HatchCell, type HatchCellState, type HatchCells, type HatchView } from "../../../shared/hatch.ts";
import type { TodayKind } from "../../../shared/today.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";
import type { Route } from "@/app/routes";
import { locale, localeTag, t } from "@/lib/i18n";

/** 「2 分 5 秒」；不到一分钟「42 秒」；跨了小时「3 小时 12 分」；跨了天「1 天 2 小时」（等令牌等到第二天） */
export function formatHatchTime(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d) return t("hatch::{d} 天 {h} 小时", { d, h });
  if (h) return t("hatch::{h} 小时 {m} 分", { h, m });
  return m ? t("hatch::{m} 分 {s} 秒", { m, s }) : t("hatch::{s} 秒", { s });
}

/** 相对 0 的时刻「+1:05」，过了一小时「+1:01:05」（诞生记录每一项） */
export const offsetText = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h ? `+${h}:${two(m)}:${two(total % 60)}` : `+${m}:${two(total % 60)}`;
};

export const CELL_LABEL: Record<HatchCell, string> = { ui: msg("hatch::界面"), connection: msg("hatch::连接"), ontology: msg("hatch::本体"), rule: msg("hatch::自动规则") };

/** 环上一段的样子：lit 实线 / sample 点线（示例，不算进度）/ skipped 虚线细线（先跳过了）/ waiting 灰轨 */
export type RingState = HatchCellState | "skipped";
export const cellState = (v: Pick<HatchView, "cells"> & { skipped?: readonly HatchCell[] }, c: HatchCell): RingState => (v.cells[c] === "waiting" && v.skipped?.includes(c) ? "skipped" : v.cells[c]);

const dateText = (at: number) => new Date(at).toLocaleDateString(localeTag(), { month: "short", day: "numeric" });

/**
 * 侧栏名字下面那一行：全亮「已孵化 · 10月26日」；有示例「还差真实数据 · 1 / 4」；有跳过「还差规则 · 3 / 4」（按格子顺序取第一个）；
 * 其余「孵化中 · 2 / 4」。n 只数真实资产。
 */
export function progressText(v: Pick<HatchView, "phase" | "lit" | "hatchedAt" | "cells"> & { skipped?: readonly HatchCell[] }): string {
  if (v.phase === "hatched" && v.hatchedAt) return t("hatch::已孵化 · {date}", { date: dateText(v.hatchedAt) });
  if (HATCH_CELLS.some((c) => v.cells[c] === "sample")) return t("hatch::还差真实数据 · {n} / 4", { n: v.lit });
  const skipped = HATCH_CELLS.find((c) => v.skipped?.includes(c) && v.cells[c] === "waiting");
  if (skipped) return t("hatch::还差{cell} · {n} / 4", { cell: t(CELL_LABEL[skipped]), n: v.lit });
  return t("hatch::孵化中 · {n} / 4", { n: v.lit });
}

const STATUS: Record<RingState, string> = { lit: msg("hatch::已长出"), sample: msg("hatch::示例数据"), waiting: msg("hatch::还没长出来"), skipped: msg("hatch::先跳过了") };
const sep = () => (locale() === "en" ? ", " : "、");

/** 读屏用：每格什么状态（已长出 / 示例数据 / 还没长出来 / 先跳过了） */
export function cellsAria(cells: HatchCells, skipped: readonly HatchCell[] = []): string {
  return HATCH_CELLS.map((c) => t("hatch::{cell}：{state}", { cell: t(CELL_LABEL[c]), state: t(STATUS[cellState({ cells, skipped }, c)]) })).join(sep());
}

/** 孵化行的读屏名字：孵化中读每一格；已孵化说点了打开诞生记录；都提示方向键看每一格 */
export function rowAria(v: Pick<HatchView, "name" | "phase" | "lit" | "hatchedAt" | "cells"> & { skipped?: readonly HatchCell[] }): string {
  const progress = progressText(v);
  if (v.phase === "hatched") return t("hatch::{name}，{progress}。打开诞生记录。按下方向键看每一格。", { name: v.name, progress });
  return t("hatch::{name}，{progress}。{cells}。按下方向键看每一格。", { name: v.name, progress, cells: cellsAria(v.cells, v.skipped) });
}

/** 一格刚长出来（读屏播一次）：「连接长出来了。孵化中 · 2 / 4」 */
export const grownText = (c: HatchCell, v: Parameters<typeof progressText>[0]) => t("hatch::{cell}长出来了。{progress}", { cell: t(CELL_LABEL[c]), progress: progressText(v) });

/** 合上时（读屏播一次）：用了多久 = 最后一格长出的时刻 − 真正的 0 */
export const closingText = (v: Pick<HatchView, "name" | "startedAt" | "hatchedAt">) =>
  t("hatch::{name} 孵化好了：界面、连接、本体、自动规则都长出来了，用了 {time}。诞生记录在「{session}」里。", { name: v.name, time: formatHatchTime((v.hatchedAt ?? Date.now()) - v.startedAt), session: t("开始使用 Kumi") });

/** 标题里数字和后面的字不断行（「用了 5 秒」在手机上不写成「5 / 秒」）：数字后的空格换成不断行空格 */
export const keepNumberTogether = (s: string): string => s.replace(/(\d) (?=\S)/g, "$1\u00a0");

/** 一个字素是不是 emoji（含组合序列、区旗、变体选择符）或空白 */
const decorative = (g: string) => /^\s+$/u.test(g) || /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g);

/**
 * 名字写在环旁边时（诞生记录标题）：环已经是名字的记号，开头 / 结尾的 emoji 与空格不再重复（「🚀 增长小队」→「增长小队」）。
 * 中间的 emoji 不动；全是 emoji 的名字照原样写（环心那时放 Kumi 标志）。
 */
export function nameBesideRing(name: string): string {
  const seg = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  const gs = seg ? [...seg.segment(name)].map((x) => x.segment) : [...name];
  let a = 0;
  let b = gs.length;
  while (a < b && decorative(gs[a])) a++;
  while (b > a && decorative(gs[b - 1])) b--;
  return a < b ? gs.slice(a, b).join("") : name;
}

/**
 * 环心的字（2026-10-26 方案 4.1，与语言无关，只看 Unicode 类别）：NFKC 规整 → 按字素切分 → 第一个文字（跳过 emoji、空格、标点、符号、数字）
 * → 没有文字取第一个数字 → 都没有返回 null（放 Kumi 标志）。有大小写的字母转大写。字号按文字类别校正（环的坐标单位，环宽 32）：
 * 汉字 / 谚文 12.5 · 假名 13.5 · 有大小写的字母 14 · 数字 13.5 · 其他文字 13。
 */
export function ringGlyph(name: string): { text: string; size: number } | null {
  const s = name.normalize("NFKC");
  const seg = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  const gs = seg ? [...seg.segment(s)].map((x) => x.segment) : [...s];
  const letter = gs.find((g) => /^\p{L}/u.test(g));
  if (letter) {
    if (/^[\p{Script=Han}\p{Script=Hangul}]/u.test(letter)) return { text: letter, size: 12.5 };
    if (/^[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(letter)) return { text: letter, size: 13.5 };
    const up = letter.toUpperCase();
    if (up !== letter.toLowerCase()) return { text: [...up].length === [...letter].length ? up : letter, size: 14 };
    return { text: letter, size: 13 };
  }
  const digit = gs.find((g) => /^\p{Nd}/u.test(g));
  return digit ? { text: [...digit][0]!, size: 13.5 } : null;
}

const chat = (v: Pick<HatchView, "sessionId">): Route => ({ name: "chat", sessionId: v.sessionId });

/**
 * 首页「今天」一个板块在孵化里的样子（确认卡的预览、首页格子共用）：状态、一句话、能点的那个（等接通的「接上」「建一条」回到上手那段对话）。
 * 不对应格子的板块（主推库存、目标）返回 null，不画。
 */
/** 「接上 X 后亮起」的 X：不在标准平台里的来源名 / 标准平台名；都没有 null（写「接上数据后亮起」） */
export const sourceText = (v: Pick<HatchView, "platform" | "source">): string | null => v.source ?? (v.platform ? platformLabel(v.platform, v.platform) : null);

export function sectionLine(kind: TodayKind, v: Pick<HatchView, "cells" | "platform" | "source" | "platforms" | "sessionId" | "current">, pending = 0): { state: HatchCellState; text: string; action?: { label: string; route: Route } } | null {
  const line = sectionLineRaw(kind, v, pending);
  return line ? { ...line, text: tightCjk(line.text) } : null;
}

function sectionLineRaw(kind: TodayKind, v: Pick<HatchView, "cells" | "platform" | "source" | "platforms" | "sessionId" | "current">, pending: number): { state: HatchCellState; text: string; action?: { label: string; route: Route } } | null {
  const platform = sourceText(v);
  const sampleText = () => (platform ? t("hatch::示例数据 · 接上 {platform} 后换成真的", { platform }) : t("hatch::示例数据 · 接上真实数据后换成真的"));
  // 点了进「等你处理」（与侧栏同一页、同一个数）
  if (kind === "pending") return { state: "lit", text: pending ? t("hatch::{n} 项等你拍板", { n: pending }) : t("hatch::现在没有要你拍板的事"), ...(pending ? { action: { label: t("decisions::去处理"), route: { name: "decisions" } } } : {}) };
  const cell = SECTION_CELL[kind];
  if (!cell) return null;
  const state = v.cells[cell];
  const named = v.platforms.length ? v.platforms.join(" · ") : (platform ?? "");
  if (kind === "connection") {
    if (state === "lit") return { state, text: t("hatch::{platforms} · 授权正常", { platforms: named }), action: { label: t("hatch::看连接"), route: { name: "connections", tab: "integrations" } } };
    if (state === "sample") return { state, text: sampleText(), action: { label: t("hatch::接上"), route: chat(v) } };
    return { state, text: platform ? t("hatch::接上 {platform} 后亮起：授权掉了第一时间告诉你", { platform }) : t("hatch::接上数据后亮起：授权掉了第一时间告诉你"), action: { label: t("hatch::接上"), route: chat(v) } };
  }
  if (kind === "anomaly") {
    if (state === "lit") return { state, text: t("hatch::按你的口径，每天对比昨天和前 7 天"), action: { label: t("hatch::看口径"), route: { name: "ontologyCore" } } };
    if (state === "sample") return { state, text: sampleText(), action: { label: t("hatch::接上"), route: chat(v) } };
    return { state, text: platform ? t("hatch::接上 {platform} 后亮起：你的第一个答案会出在这", { platform }) : t("hatch::接上数据后亮起：你的第一个答案会出在这"), action: { label: t("hatch::接上"), route: chat(v) } };
  }
  if (state === "lit") return { state, text: t("hatch::自动规则在替你盯着"), action: { label: t("hatch::看自动规则"), route: { name: "automations" } } };
  return { state, text: t("hatch::建好第一条自动规则后亮起"), action: { label: t("hatch::建一条"), route: chat(v) } };
}

/** 悬停卡里一格对应首页的哪个板块（去处复用 sectionLine 的路由） */
const CELL_SECTION: Record<Exclude<HatchCell, "ui">, TodayKind> = { connection: "connection", ontology: "anomaly", rule: "rule" };

/**
 * 侧栏悬停卡的一行：现在怎样（已长出 / 示例数据 / 还没长出来 / 先跳过了）· 一句话 · 去做。亮的去资产或对应页面，没亮的回到「开始使用 Kumi」接着做。
 */
export function cardLine(c: HatchCell, v: Pick<HatchView, "cells" | "platform" | "source" | "platforms" | "sessionId" | "current" | "detail"> & { skipped?: readonly HatchCell[] }): { state: RingState; status: string; text: string; action?: { label: string; route: Route } } {
  const state = cellState(v, c);
  const status = t(STATUS[state]);
  const platform = sourceText(v);
  const connect = { label: platform ? tightCjk(t("hatch::接上 {platform}", { platform })) : t("hatch::接上数据"), route: chat(v) };
  if (c === "ui") {
    if (state === "lit") return { state, status, text: t("hatch::团队默认 v{n}", { n: v.detail?.uiVersion ?? 1 }), action: { label: t("hatch::看界面"), route: v.detail?.uiAssetId ? { name: "asset", assetId: v.detail.uiAssetId } : chat(v) } };
    return { state, status, text: t("hatch::在对话里选一个"), action: { label: t("hatch::回到对话"), route: chat(v) } };
  }
  const route = sectionLine(CELL_SECTION[c], v)?.action?.route ?? chat(v);
  if (state === "sample") return { state, status, text: platform ? tightCjk(t("hatch::接上 {platform} 换成真的", { platform })) : t("hatch::接上真实数据换成真的"), action: connect };
  if (c === "connection") {
    if (state === "lit") return { state, status, text: v.platforms.length ? v.platforms.join(" · ") : (platform ?? t("hatch::数据连接")), action: { label: t("hatch::看连接"), route } };
    return { state, status, text: platform ? tightCjk(t("hatch::接上 {platform} 后亮起", { platform })) : t("hatch::接上数据后亮起"), action: connect };
  }
  if (c === "ontology") {
    if (state === "lit") return { state, status, text: t("hatch::公共本体"), action: { label: t("hatch::看本体"), route } };
    return { state, status, text: t("hatch::接上数据后自己长出来"), action: connect };
  }
  if (state === "lit") return { state, status, text: v.detail?.rule || t("hatch::自动规则在替你盯着"), action: { label: t("hatch::看自动规则"), route } };
  return { state, status, text: t("hatch::建第一条自动规则"), action: { label: t("hatch::建一条"), route: chat(v) } };
}

/** 悬停卡底部一句：有示例时说怎么把点线变实线；其余说四样都长出来环就合上 */
export const cardFooter = (v: Pick<HatchView, "cells">) => (HATCH_CELLS.some((c) => v.cells[c] === "sample") ? t("hatch::接上真实数据，点线就变实线") : t("hatch::四样都长出来，环就合上"));

// ---------------------------------------------------------------- 合环只播一次（浏览器本地）

type LocalStore = { getItem(k: string): string | null; setItem(k: string, v: string): void } | null;
const read = (store: LocalStore, k: string) => {
  try {
    return store?.getItem(k) ?? null;
  } catch {
    return null;
  }
};
const write = (store: LocalStore, k: string) => {
  try {
    store?.setItem(k, String(Date.now()));
  } catch {
    /* 存不下就不记 */
  }
};
/** 该不该播合环：这次看到「已孵化」、这个工作空间在本地没播过；记不下来（没有本地存储）就不播，免得每次都播 */
export const shouldPlay = (store: LocalStore, ws: string, v: Pick<HatchView, "phase">) => !!store && v.phase === "hatched" && read(store, `kumi-hatch-closed:${ws}`) === null;
export const markPlayed = (store: LocalStore, ws: string) => write(store, `kumi-hatch-closed:${ws}`);
/** 「看看它是怎么长出来的 →」点过一次就收起 */
export const birthSeen = (store: LocalStore, ws: string) => read(store, `kumi-hatch-birth-seen:${ws}`) !== null;
export const markBirthSeen = (store: LocalStore, ws: string) => write(store, `kumi-hatch-birth-seen:${ws}`);

// ---------------------------------------------------------------- 刚长出来（本次浏览器会话）

type Seen = { cells: HatchCells; fresh: HatchCell[] };
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };

/**
 * 记下这次看到的格子，返回「刚长出来」的（本次会话里从等待变亮过的，一直标到关掉标签页）与这一次才变亮的（短暂高亮）。
 * 第一次看到不算刚长出来。
 */
export function rememberCells(store: Store | null, ws: string, cells: HatchCells): { fresh: HatchCell[]; changed: HatchCell[] } {
  const key = `kumi-hatch:${ws}`;
  let prev: Seen | null = null;
  try {
    prev = store ? (JSON.parse(store.getItem(key) ?? "null") as Seen | null) : null;
  } catch {
    prev = null;
  }
  const changed = freshDiff(prev?.cells ?? null, cells);
  const fresh = [...new Set([...(prev?.fresh ?? []), ...changed])].filter((c) => cells[c] !== "waiting");
  try {
    store?.setItem(key, JSON.stringify({ cells, fresh }));
  } catch {
    /* 存不下就不记 */
  }
  return { fresh, changed };
}

/**
 * 会话列表里「开始使用 Kumi」的标签（2026-10-26 孵化闭环）：跟着孵化走——孵化中「孵化中」，合上「已孵化」（带合上的环）；不再显示「搭建」。
 * 别的会话、孵化行收走后（7 天后没有 hatch）返回 null（照旧用搭建标签）。swapPending：侧栏正在播合环、还没到换字的那一刻。
 */
export function hatchListTag(v: Pick<HatchView, "phase" | "sessionId"> | null | undefined, sessionId: string, swapPending = false): { text: string; closed: boolean } | null {
  if (!v || v.sessionId !== sessionId) return null;
  // 合环换字前（960ms 内）还写「孵化中」，和环同一刻换
  return v.phase === "hatched" && !swapPending ? { text: t("hatch-tag::已孵化"), closed: true } : { text: t("hatch-tag::孵化中"), closed: false };
}
