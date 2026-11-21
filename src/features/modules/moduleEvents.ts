/**
 * 编辑层的「改好了一笔」事件（运行事件 module_edited，server/modules/tools.ts）在前端的小总线：
 * 会话的事件流（useRunStream）收到新鲜的 module_edited 就发到这里，打开着的编辑器（AiPanel 的 onEdited）按资产 id 认领，
 * 落地页应用同一组 op、表单直接换成新草稿（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4）。
 * 回放到的旧事件不发（runEventEffect 只放新鲜的）：编辑器打开时本来就读的是最新草稿。
 */
import type { ModuleEditedEvent } from "@/features/conversation/runEvents";

export type { ModuleEditedEvent };

const listeners = new Set<(e: ModuleEditedEvent) => void>();

export function emitModuleEdited(e: ModuleEditedEvent): void {
  for (const fn of [...listeners]) {
    try {
      fn(e);
    } catch (err) {
      console.error(err);
    }
  }
}

/**
 * 同一个浏览器里别的标签页（例如发布页改了 SEO 设置、AI 写、一键优化）告诉打开着的编辑器「这份资产的修订号变了」：
 * 经 BroadcastChannel 发同样形状的 module_edited（只改设置时带 settingsOnly，编辑器只接修订号），收到的一侧照本标签页的事件处理。
 */
const CHANNEL = "kumi-module-edited";
const channel: BroadcastChannel | null = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;
channel?.addEventListener("message", (m: MessageEvent) => {
  const e = m.data as ModuleEditedEvent | null;
  if (e && typeof e.assetId === "string" && typeof e.rev === "number" && typeof e.baseRev === "number") emitModuleEdited(e);
});

/** 发给别的标签页（本标签页不重复发） */
export function broadcastModuleEdited(e: ModuleEditedEvent): void {
  try {
    channel?.postMessage(e);
  } catch {
    /* 浏览器不支持或已关闭：别的标签页保存时由服务端接住（只改了设置不算冲突） */
  }
}

/** 订阅某一份资产的改动；返回取消订阅（可以直接当 useEffect 的清理函数） */
export function onModuleEdited(assetId: string, fn: (e: ModuleEditedEvent) => void): () => void {
  const f = (e: ModuleEditedEvent) => {
    if (e.assetId === assetId) fn(e);
  };
  listeners.add(f);
  return () => void listeners.delete(f);
}

// ── 新建落地页：生成中跳进编辑器 ──
// 从「新建落地页」（一句话 / 照 Figma 还原）或首页「+ → 落地页」开的搭建会话：Agent 确认结构、建好页面后写进第一块时（第一条新鲜的 module_edited），
// 会话页跳进这份落地页的编辑器，用户在画布上看着页面逐块长出来；编辑器右侧的 AI 面板接着同一个会话（module_create 已把会话绑到这份资产）。
// 只跳一次；只在用户还停在这个会话页上时跳（事件流随会话页卸载）。
const following = new Set<string>();

/**
 * 企划「做成页面」刚建出 / 更新了这页（企划外壳的按钮、AI 面板或会话里的 module_handoff）：编辑器打开时据此提示一句「已按企划做成」（只认一次、一分钟内有效）。
 */
export type HandoffArrival = { kind: "created" } | { kind: "updated"; revision: number | null } | { kind: "same" } | { kind: "kickoff" };
const handoffArrivals = new Map<string, { a: HandoffArrival; at: number }>();
export function markHandoffArrival(pageId: string, a: HandoffArrival): void {
  handoffArrivals.set(pageId, { a, at: Date.now() });
}
/** 看一眼（不删）：编辑器挂载期间可能重新挂一次（工作空间数据刷新换 key），第二次也要认得出；用完再 clearHandoffArrival */
export function peekHandoffArrival(pageId: string, now = Date.now()): HandoffArrival | null {
  const x = handoffArrivals.get(pageId);
  if (x && now - x.at >= 60_000) handoffArrivals.delete(pageId);
  return x && now - x.at < 60_000 ? x.a : null;
}
export function clearHandoffArrival(pageId: string): void {
  handoffArrivals.delete(pageId);
}

/** 这个搭建会话写进第一块时跳进编辑器 */
export function followLandingBuild(sessionId: string): void {
  following.add(sessionId);
}

/** 会话页收到新鲜的 module_edited：是要跟的落地页搭建会话就交出要打开的落地页 id（只交一次） */
export function takeFollow(sessionId: string, e: ModuleEditedEvent): string | null {
  if (e.module !== "landing_page" || !following.has(sessionId)) return null;
  following.delete(sessionId);
  return e.assetId;
}
