/**
 * 编辑器里 A/B 测试的宿主（计划 2026-11-22-ptengine-native Task 20）：对话里的区块建议卡（BlockSuggestionsCard）经它「做成 A/B 测试」——
 * 版本 B 预填这条建议的改动，建好直接切到版本 B。会话页里没有这个上下文：卡片只给「在编辑器里打开」。
 */
import { createContext, useContext } from "react";

export type AbTestHost = {
  pageId: string;
  /** 这一页现在没结束的测试（同一页同时只有一个）：id 与来源（lpbs:<调用号>:<编号> = 由哪条建议做成的） */
  active: { id: string; origin: string | null } | null;
  /** 正在新建 */
  busy: boolean;
  /** 画布上现在是版本 B（建议是给原版的：卡片只写状态） */
  inB: boolean;
  /** 现在不能做（只能查看、AI 在改……）的原因；能做时 null */
  blocked: string | null;
  makeFromSuggestion(sessionId: string, stepId: string, key: string): void;
  /** 切到版本 B（卡上「打开版本 B」） */
  openB(): void;
};

export const AbTestHostContext = createContext<AbTestHost | null>(null);
export const useAbTestHost = () => useContext(AbTestHostContext);

/**
 * 这页正在 A/B 测试（发布中 / 测试中 / 推全中）时发布页的说明（服务端 409 abtest_page_live / abtest_block_locked）：
 *   note    就地写在发布栏、版本小节上的一句话；
 *   address 换地址、下线为什么不行（地址与下线的确认框就地写出来、确认按钮不可用）；
 *   version 发布新版本、换版本为什么不行；测试中（没在改流量 / 停止）时为 null——可以照常发布，测试中的块两版都锁定，服务端核对没碰到它们（Task 23）。
 * 没有进入发布的测试时整个是 null。
 */
export type AbPageLive = { note: string; address: string; version: string | null };
export const AbPageLiveContext = createContext<AbPageLive | null>(null);
export const useAbPageLive = () => useContext(AbPageLiveContext);
