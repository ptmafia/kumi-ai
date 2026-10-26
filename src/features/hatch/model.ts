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

export const CELL_LABEL: Record<HatchCell, string> = { ui: msg("hatch::界面"), connection: msg("hatch::连接"), ontology: msg("hatch::本体"), rule: msg("hatch::规则") };

/** 侧栏名字下面那一行：「孵化中 · 2 / 4」；全亮「已孵化 · 10月25日」 */
export function progressText(v: Pick<HatchView, "phase" | "lit" | "hatchedAt">): string {
  if (v.phase === "hatched" && v.hatchedAt) return t("hatch::已孵化 · {date}", { date: new Date(v.hatchedAt).toLocaleDateString(localeTag(), { month: "short", day: "numeric" }) });
  return t("hatch::孵化中 · {n} / 4", { n: v.lit });
}

/** 读屏用：每格什么状态 */
export function cellsAria(cells: HatchCells): string {
  const state = (s: HatchCellState) => (s === "lit" ? t("hatch::已亮") : s === "sample" ? t("hatch::示例") : t("hatch::还没亮"));
  return HATCH_CELLS.map((c) => t("hatch::{cell}：{state}", { cell: t(CELL_LABEL[c]), state: state(cells[c]) })).join(locale() === "en" ? ", " : "、");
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
  if (state === "lit") return { state, text: t("hatch::自动规则在替你盯着"), action: { label: t("hatch::看规则"), route: { name: "automations" } } };
  return { state, text: t("hatch::建好第一条规则后亮起"), action: { label: t("hatch::建一条"), route: chat(v) } };
}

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
