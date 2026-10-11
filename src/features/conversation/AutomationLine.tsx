import { useState } from "react";
import { Zap } from "lucide-react";
import { toast } from "sonner";
import { patch } from "@/api";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { joinList, t } from "@/lib/i18n";
import type { AutomationInfo } from "../../../shared/ontology/rules";

/** 页头下的一行（纯文本部分，可测）：「由自动规则『ROAS 连续走低』建立 · 这次 2 个：春季拉新 A、品牌词 B」 */
export function automationText(a: AutomationInfo): string {
  const head = t("由自动规则「{title}」建立", { title: a.title });
  if (!a.why) return head;
  const list = joinList(a.why.titles) + (a.why.count > a.why.titles.length ? t("等") : "");
  return t("{head} · {why}", { head, why: a.why.count === 1 ? t("这次 1 个：{list}", { list }) : t("这次 {n} 个：{list}", { n: a.why.count, list }) });
}

/**
 * 自动规则建的会话（本体 P1 N7，设计 §4.7）：页头下一行说明是哪条规则、这次为什么触发，旁边「暂停这条规则」——
 * 在会话里就能关掉，不用先找到本体概览里的抽屉。暂停后可以「恢复」，「查看规则」打开本体概览的自动规则抽屉并定位到这一条。
 */
export function AutomationLine({ info }: { info: AutomationInfo }) {
  const [status, setStatus] = useState(info.status);
  const [busy, setBusy] = useState(false);
  const set = async (next: "active" | "paused") => {
    setBusy(true);
    try {
      const r = await patch<{ status: AutomationInfo["status"] }>(`/ontology/rules/${encodeURIComponent(info.ruleId)}`, { status: next });
      setStatus(r.status);
      toast.success(next === "paused" ? t("已暂停：到点不再检查") : t("已恢复"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const live = status === "active" || status === "snoozed";
  return (
    <div data-automation-line className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-divider bg-surface-2 px-4 py-1.5 text-caption text-ink-2 md:px-8">
      <Zap aria-hidden className="size-3.5 shrink-0 text-ink-3" />
      <span data-user-content className="min-w-0 flex-1 break-words">
        {automationText(info)}
        {!live && status && <span className="text-ink-3">{" · "}{status === "expired" ? t("已到期") : t("已暂停")}</span>}
      </span>
      {info.canManage && status !== "expired" && (
        <Button variant="link" size="sm" disabled={busy} data-automation-pause onClick={() => void set(live ? "paused" : "active")}>
          {live ? t("暂停这条规则") : t("恢复这条规则")}
        </Button>
      )}
      <Button variant="link" size="sm" onClick={() => go({ name: "ontologyScene", id: info.ontologyId, rules: info.ruleId })}>
        {t("查看规则")}
      </Button>
    </div>
  );
}
