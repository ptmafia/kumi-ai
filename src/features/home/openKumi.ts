/**
 * 从别的页面打开 Kumi（单一主助手批 2 S2-5）：
 *   - openKumiBuild(kind, { prefill, target })：入口按钮（新建本体 / 新建场景本体 / 新建应用 / 接入数据 / 让 Kumi 完善）——
 *     回首页、输入框预填（光标在末尾）、记下搭建意图；第一条消息发出时会话带 build 建好（HomePage.send）。
 *   - askKumi(text)：只是提问（「去问问题」「可以这样问」「在会话里修改」）——预填，不搭建，并清掉没用掉的搭建意图。
 * 都不先建会话：没发消息就离开，不留空会话。纯函数在 ./kumiBuild.ts。
 */
import { workspaceId } from "@/api";
import { go } from "@/app/useRoute";
import { creatorOffReason } from "@/app/kumiCreators";
import { toast } from "sonner";
import { saveDraft } from "@/features/conversation/drafts";
import { readStorage, removeStorage, writeStorage } from "@/lib/storage";
import type { SessionBuildKind } from "../../../shared/types";
import { buildIntentKey, kumiLanding, KUMI_LANDING_EVENT, parseBuildIntent, type BuildIntent, type BuildRequest, type BuildTarget } from "./kumiBuild";

function land(text: string, build: BuildRequest | null): void {
  const l = kumiLanding(workspaceId, text, build);
  // 只是回首页（没文字也不搭建）：草稿和搭建意图都不动
  if (!l.draft && !l.intent) return go(l.route);
  if (l.draft) saveDraft(l.draft.key, l.draft.text);
  if (l.intent) writeStorage(buildIntentKey(workspaceId), JSON.stringify(l.intent));
  else removeStorage(buildIntentKey(workspaceId));
  // 首页已经开着（新用户卡的按钮）：请它重新读草稿与意图
  window.dispatchEvent(new Event(KUMI_LANDING_EVENT));
  go(l.route);
}

/** 打开 Kumi 的搭建：kind = ontology（本体，target.layer = scenario 时是场景本体）/ app / integration */
export function openKumiBuild(kind: SessionBuildKind, o: { prefill?: string; target?: BuildTarget } = {}): void {
  // 「权限与执行」里关掉的创建能力：只提示，不跳转（入口按钮本该已置灰）
  const off = creatorOffReason(kind);
  if (off) return void toast.info(off);
  land(o.prefill ?? "", { kind, ...(o.target ? { target: o.target } : {}) });
}

/** 打开 Kumi 新会话，输入框里填好 text（不进搭建模式） */
export function askKumi(text: string): void {
  land(text, null);
}

export const readBuildIntent = (ws: string): BuildIntent | null => parseBuildIntent(readStorage(buildIntentKey(ws)));
export const clearBuildIntent = (ws: string) => removeStorage(buildIntentKey(ws));
