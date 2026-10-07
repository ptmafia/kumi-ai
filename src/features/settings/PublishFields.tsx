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
        {t("这个 Studio 还没有开通应用发布：需要在服务端配置 Cloudflare（见 .env.example 里的 CF_ 开头的几项）。")}
      </p>
    );
  return (
    <>
    <SwitchRow
      title={t("启用应用发布")}
      description={t("开启后，Agent 可以用 publish_app 把沙箱里构建好的站点发布上线（每次需要你确认），资产库里的 HTML 页面与项目包也能一键发布。")}
    >
      <Switch checked={enabled} disabled={busy} onCheckedChange={onChange} aria-label={t("启用应用发布")} />
    </SwitchRow>
    {pathMode && (
      <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg">
        {/* {name} 是 URL 模板里的字面占位符：不传参数，原样保留 */}
        {t("当前用路径形式发布：所有应用共用一个来源，应用之间能读到彼此的浏览器本地存储，Studio 也无法按来源区分同一部署里的不同应用。生产环境请让运营方配置子域名形式（CF_PUBLISH_URL_TEMPLATE=https://{name}.apps.你的域名/，见 docs/APPS.md）。")}
      </p>
    )}
    </>
  );
}
