import { useEffect, useState } from "react";
import { api, post } from "@/api";
import type { Resource } from "../../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { integrationTags } from "@/features/agents/capabilities";
import { joinList, locale, t } from "@/lib/i18n";

/** GET /integrations/:id/publish-check：problems 不能发布；warnings 只提醒；usage 是限定使用它的 Agent / 用它的应用数（Kumi 不算在内：发布后 Kumi 按发起人的权限就能用） */
export type PublishCheck = { problems: string[]; warnings: string[]; usage: { agents: number; apps: number } };

/** 发布确认的内容：有缺项时列出缺项、不能发布；否则写清影响，并列出提醒 */
export function publishDialogText(c: PublishCheck): { canPublish: boolean; description: string; items: string[] } {
  if (c.problems.length) return { canPublish: false, description: t("还差这些，补齐后才能发布："), items: c.problems };
  return { canPublish: true, description: t("发布后，Kumi、限定使用它的 Agent 和应用可以调用这些动作。"), items: c.warnings };
}

/** 改回草稿的影响：Kumi 不能再用；有几个限定使用它的 Agent / 应用 */
export function unpublishImpact(u: { agents: number; apps: number }): string {
  const parts = [
    u.agents ? (u.agents === 1 ? t("1 个 Agent") : t("{n} 个 Agent", { n: u.agents })) : "",
    u.apps ? (u.apps === 1 ? t("1 个应用") : t("{n} 个应用", { n: u.apps })) : "",
  ].filter(Boolean);
  if (!parts.length) return t("目前没有限定使用它的 Agent 或应用；改回草稿后 Kumi 也不能再调用它。");
  // 中文里拉丁字母（Agent）和汉字之间留空格：列表以 Agent 结尾时补一个
  const joined = joinList(parts);
  const list = locale() === "zh" && /[A-Za-z]$/.test(joined) ? `${joined} ` : joined;
  return u.agents + u.apps === 1 ? t("有 {list}在用它，改回草稿后 Kumi 和它都不能再调用。", { list }) : t("有 {list}在用它，改回草稿后 Kumi 和它们都不能再调用。", { list });
}

/** 详情头部的状态：徽标；能编辑时草稿给「发布」主按钮、已发布给「改回草稿」 */
export function IntegrationStatusBar({
  resource,
  canEdit,
  onPublish,
  onUnpublish,
  autoPublish = false,
  hidePublish = false,
}: {
  resource: Pick<Resource, "data">;
  canEdit: boolean;
  onPublish: () => void;
  onUnpublish: () => void;
  /** 从对话里接入、按标准建的只读集成（server/integrations/auto-publish.ts）：填好凭据、试调用通过会自动发布——写明，不用再找「发布」 */
  autoPublish?: boolean;
  /** 不显示「发布」（还没连上的内置模板：接好会自动发布） */
  hidePublish?: boolean;
}) {
  const tag = integrationTags(resource);
  return (
    <div className="flex items-center gap-2 rounded-md border border-border-soft bg-surface px-3 py-2">
      <StatusPill tone={tag.draft ? "neutral" : "ok"}>
        {tag.statusLabel}
      </StatusPill>
      <span className="min-w-0 flex-1 text-caption text-ink-3">{tag.draft ? (autoPublish ? t("草稿：填好凭据、试调用通过后会自动发布，Kumi 马上就能用。") : t("草稿：Kumi、Agent 和应用还不能调用它的动作。")) : t("已发布：Kumi、限定使用它的 Agent 和应用可以调用。")}</span>
      {canEdit &&
        !(tag.draft && hidePublish) &&
        (tag.draft ? (
          <Button size="sm" onClick={onPublish}>
            {t("发布")}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={onUnpublish}>
            {t("改回草稿")}
          </Button>
        ))}
    </div>
  );
}

/**
 * 发布 / 改回草稿的确认（详情抽屉与会话里的集成卡片共用）：打开时取一次发布前检查（缺项、提醒、绑定数），
 * 发布要过检查（服务端同样校验）；改回草稿写清有几个 Agent / 应用会受影响。
 */
export function IntegrationPublishDialog({
  integration,
  mode,
  onClose,
  onDone,
}: {
  integration: { id: string; name: string };
  mode: "publish" | "unpublish" | null;
  onClose: () => void;
  onDone?: () => void | Promise<void>;
}) {
  const [check, setCheck] = useState<PublishCheck | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!mode) return;
    let live = true;
    setCheck(null);
    setFailed(null);
    api<PublishCheck>(`/integrations/${integration.id}/publish-check`)
      .then((c) => live && setCheck(c))
      .catch((e) => live && setFailed((e as Error).message));
    return () => {
      live = false;
    };
  }, [mode, integration.id]);
  const text = check ? publishDialogText(check) : null;
  const body = failed ? (
    <span className="text-err-fg">{t("没能读取发布前检查：{error}", { error: failed })}</span>
  ) : !check ? (
    <Spinner label={t("加载中…")} />
  ) : mode === "unpublish" ? (
    unpublishImpact(check.usage)
  ) : (
    <span className="flex flex-col gap-1.5">
      <span>{text!.description}</span>
      {text!.items.length > 0 && (
        <span className={text!.canPublish ? "text-warn-fg" : "text-err-fg"}>
          {text!.items.map((x) => (
            <span key={x} className="block">
              · {x}
            </span>
          ))}
        </span>
      )}
    </span>
  );
  return (
    <ConfirmDialog
      open={!!mode}
      onClose={onClose}
      tone={mode === "unpublish" ? "danger" : "primary"}
      title={mode === "unpublish" ? t("把「{name}」改回草稿？", { name: integration.name }) : t("发布「{name}」？", { name: integration.name })}
      description={body}
      confirmLabel={mode === "unpublish" ? t("改回草稿") : t("发布")}
      confirmDisabled={!check || (mode === "publish" && !text?.canPublish)}
      errorPrefix={mode === "unpublish" ? t("没能改回草稿：") : t("没能发布：")}
      successMessage={mode === "unpublish" ? t("已改回草稿") : t("已发布「{name}」", { name: integration.name })}
      onConfirm={async () => {
        await post(`/integrations/${integration.id}/${mode}`, {});
        await onDone?.();
      }}
    />
  );
}
