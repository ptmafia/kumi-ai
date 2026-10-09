import { SwitchRow } from "@/components/FormRow";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";

/**
 * 应用发布的开关（纯展示，可静态渲染测试）。Cloudflare 凭据在服务端（平台内置），工作空间只决定开不开。
 * 平台没开通时不给开关，只说明原因。
 */
export function PublishToggle({
  available,
  enabled,
  busy,
  onChange,
  urlTemplate = "",
}: {
  available: boolean;
  enabled: boolean;
  busy: boolean;
  onChange: (v: boolean) => void;
  urlTemplate?: string;
}) {
  // 路径形式（https://<分发 Worker>/{name}/）：所有应用共用一个来源
  const pathMode = !!urlTemplate && !/^https?:\/\/\{name\}\./.test(urlTemplate);
  if (!available)
    return (
      <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
        {t("还没有开通应用发布，请联系平台管理员。")}
      </p>
    );
  return (
    <>
    <SwitchRow
      title={t("启用应用发布")}
      description={t("开启后，Agent 做好的应用可以发布上线（每次都要你确认），资产库里的页面也能直接发布。发布后，拿到地址的人都能打开。")}
    >
      <Switch checked={enabled} disabled={busy} onCheckedChange={onChange} aria-label={t("启用应用发布")} />
    </SwitchRow>
    {pathMode && (
      <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg">
        {/* {name} 是 URL 模板里的字面占位符：不传参数，原样保留 */}
        {t("现在的发布方式下，应用之间隔离不完整（一个应用能读到另一个应用存在浏览器里的数据），会话里也显示不了应用的界面。正式使用前，请平台管理员改成每个应用一个独立域名。")}
      </p>
    )}
    </>
  );
}
