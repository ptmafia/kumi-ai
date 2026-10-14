import { useEffect } from "react";
import { workspaceId } from "@/api";
import { saveDraft } from "@/features/conversation/drafts";
import { askKumiCreateLanding } from "@/features/connections/agents/model";
import { postBuildIntent } from "@/features/home/kumiBuild";
import { replaceRoute } from "./useRoute";

/**
 * #/agents/new（旧书签、旧链接）：没有表单式新建了（单一主助手设计 §4.5），换成「让 Kumi 新建」的落点——
 * 首页选中 Kumi、输入框预填「帮我新建一个 Agent，用来」。用 replaceRoute，返回键不会再回到这个地址。
 */
export function AskKumiCreateRedirect({ kumiAgentId }: { kumiAgentId?: string }) {
  useEffect(() => {
    const landing = askKumiCreateLanding(workspaceId, kumiAgentId);
    saveDraft(landing.draft.key, landing.draft.text);
    // 与「让 Kumi 新建」同一个状态：输入框上方选上「新建 Agent」，第一条消息发出时就进新建 Agent 的搭建
    postBuildIntent(workspaceId, { kind: "agent", at: Date.now(), prefill: landing.draft.text });
    replaceRoute(landing.route);
  }, [kumiAgentId]);
  return null;
}
