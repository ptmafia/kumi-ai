import { useEffect } from "react";
import { workspaceId } from "@/api";
import { saveDraft } from "@/features/conversation/drafts";
import { askKumiCreateLanding } from "@/features/connections/agents/model";
import { replaceRoute } from "./useRoute";

/**
 * #/agents/new（旧书签、旧链接）：没有表单式新建了（单一主助手设计 §4.5），换成「让 Kumi 新建」的落点——
 * 首页选中 Kumi、输入框预填「帮我新建一个 Agent，用来」。用 replaceRoute，返回键不会再回到这个地址。
 */
export function AskKumiCreateRedirect({ kumiAgentId }: { kumiAgentId?: string }) {
  useEffect(() => {
    const landing = askKumiCreateLanding(workspaceId, kumiAgentId);
    saveDraft(landing.draft.key, landing.draft.text);
    replaceRoute(landing.route);
  }, [kumiAgentId]);
  return null;
}
