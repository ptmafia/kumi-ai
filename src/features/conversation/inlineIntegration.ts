/**
 * 在对话里打开集成详情（C 成熟连接，设计复核 C1）：从对话里点「连接 X」「去连接」「打开集成」时，抽屉直接盖在这条对话上打开，
 * 不切到「连接与能力」页——人还在问数，填完凭据就回到原地。对话页挂着 InlineIntegrationDrawer 时由它接手；
 * 不在对话页（首页、上手卡片之外的地方）照旧跳到集成页（带「回到…」）。
 * integrationChanged：抽屉里接好、发布了，通知对话里的集成卡片重新取状态（同一页面里没有回到前台的事件）。
 */
import { go } from "@/app/useRoute";

type Opener = (id: string) => void;
let host: Opener | null = null;
const changed = new Set<(id: string) => void>();

/** 对话页的抽屉挂上 / 卸下时登记 */
export function registerIntegrationHost(fn: Opener | null): void {
  host = fn;
}

/** 打开集成详情：在对话页里就地打开，否则去集成页（带当前地址，抽屉里能「回到…」） */
export function openIntegration(id: string): void {
  if (host && location.hash.startsWith("#/c/")) return host(id);
  go({
    name: "connections",
    tab: "integrations",
    id,
    ...(location.hash.startsWith("#/") && !location.hash.startsWith("#/connections") ? { back: location.hash } : {}),
  });
}

export function onIntegrationChanged(fn: (id: string) => void): () => void {
  changed.add(fn);
  return () => void changed.delete(fn);
}

export function integrationChanged(id: string): void {
  for (const fn of changed) fn(id);
}
