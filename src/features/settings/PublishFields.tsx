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
      description={t("开启后，Agent 可以把沙箱里构建好的站点发布上线（每次需要你确认），资产库里的 HTML 页面与项目包也可以直接发布。")}
    >
      <Switch checked={enabled} disabled={busy} onCheckedChange={onChange} aria-label={t("启用应用发布")} />
    </SwitchRow>
    {pathMode && (
      <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg">
        {/* {name} 是 URL 模板里的字面占位符：不传参数，原样保留 */}
        {t("当前用路径形式发布，应用之间没有完全隔离（能读到彼此的浏览器存储），会话里也不能显示应用的工具界面。正式使用前，请让平台管理员改成子域名形式。")}
      </p>
    )}
    </>
  );
}
