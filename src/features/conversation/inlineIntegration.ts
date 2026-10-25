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

/**
 * 会话详情要重新读（「连接 X」之后服务端把建好的集成记到了那一轮上）：以前打开集成页、回来时整页重读；现在抽屉就地打开，
 * 不重读的话那一轮下面不出集成卡片，接好后没人接着答
 */
const reloads = new Set<() => void>();
export function onConversationReload(fn: () => void): () => void {
  reloads.add(fn);
  return () => void reloads.delete(fn);
}
export function conversationReload(): void {
  for (const fn of reloads) fn();
}

/**
 * 对话里就地打开的集成接好了（已发布 + 已连接）之后做的事：通知卡片、重读会话（页头不再挂「正在接入」）、刷新侧栏的会话列表
 * （服务端在接口返回前已经退出接入模式，侧栏不再写「搭建中」——已知小问题 1）、提示收拢成一条。delay 之后做，等保存那一下自己的提示出完
 */
export function afterConnected(id: string, deps: { toast: (text: string) => void; dismiss: () => void; refreshApp?: () => unknown; schedule?: (fn: () => void, ms: number) => unknown }): void {
  const later = deps.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  integrationChanged(id);
  later(() => {
    deps.dismiss();
    deps.toast(id);
    conversationReload();
    void deps.refreshApp?.();
  }, 500);
}
