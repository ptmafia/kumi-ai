import { SwitchRow } from "@/components/FormRow";
import { Switch } from "@/components/ui/switch";

/**
 * 应用发布的开关（纯展示，可静态渲染测试）。Cloudflare 凭据在服务端（平台内置），工作空间只决定开不开。
 * 平台没开通时不给开关，只说明原因。
 */
export function PublishToggle({ available, enabled, busy, onChange }: { available: boolean; enabled: boolean; busy: boolean; onChange: (v: boolean) => void }) {
  if (!available)
    return (
      <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
        这个 Studio 还没有开通应用发布：需要在服务端配置 Cloudflare（见 .env.example 里的 CF_ 开头的几项）。
      </p>
    );
  return (
    <SwitchRow
      title="启用应用发布"
      description="开启后，Agent 可以用 publish_app 把沙箱里构建好的站点发布上线（每次需要你确认），资产库里的 HTML 页面与项目包也能一键发布。"
    >
      <Switch checked={enabled} disabled={busy} onCheckedChange={onChange} aria-label="启用应用发布" />
    </SwitchRow>
  );
}
