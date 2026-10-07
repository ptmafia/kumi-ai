import { FormRow } from "@/components/FormRow";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { t } from "@/lib/i18n";
import { SANDBOX_MODE_OPTIONS, sandboxModeOptions, type SandboxForm, type SandboxMode } from "./sandboxForm";

/** 执行服务表单的纯展示部分（不碰 @/api，可静态渲染测试）：模式切换 + 对应模式的字段。 */
export function SandboxFields({
  form,
  hasKey,
  cloudflareAvailable,
  error,
  onChange,
}: {
  form: SandboxForm;
  hasKey: boolean;
  /** 平台（服务端 env）开通了 Cloudflare 沙箱 */
  cloudflareAvailable: boolean;
  error: string | null;
  onChange: <K extends keyof SandboxForm>(k: K, v: SandboxForm[K]) => void;
}) {
  const modeOption = SANDBOX_MODE_OPTIONS.find((o) => o.value === form.mode)!;
  return (
    <>
      <div className="flex flex-col gap-2">
        <Segmented<SandboxMode> value={form.mode} onChange={(v) => onChange("mode", v)} options={sandboxModeOptions({ cloudflareAvailable, current: form.mode }).map((o) => ({ value: o.value, label: o.label }))} />
        <p className="m-0 text-caption text-ink-3">{modeOption.description}</p>
      </div>
      {form.mode === "e2b" ? (
        <>
          <FormRow id="sandbox-key" label="E2B API Key" error={error} help={hasKey ? t("密钥已保存，留空保持不变。") : t("在 e2b.dev 控制台创建；只存在服务端并加密。")}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.key} onChange={(e) => onChange("key", e.target.value)} placeholder="e2b_…" />}
          </FormRow>
          <FormRow id="sandbox-template" label={t("沙箱模板")} help={t("E2B 模板名或 ID，留空用官方 base 模板。需要 Python / Node 等运行时时换成自己的模板。")}>
            {(a) => <Input {...a} className="font-mono" value={form.template} onChange={(e) => onChange("template", e.target.value)} placeholder="base" />}
          </FormRow>
        </>
      ) : form.mode === "cloudflare" ? (
        cloudflareAvailable ? (
          <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
            {t("每个会话一台 Cloudflare 容器（Node 22 + Python 3.12），空闲后自动回收；项目预览走平台的预览地址。无需配置，保存即可。")}
          </p>
        ) : (
          <p className="m-0 text-ui text-warn-fg">{t("这个 Studio 已不再提供 Cloudflare 沙箱，请换成其他执行服务。")}</p>
        )
      ) : (
        <>
          <FormRow id="sandbox-url" label={t("执行服务 URL")} error={error}>
            {(a) => <Input {...a} type="url" className="font-mono" value={form.url} onChange={(e) => onChange("url", e.target.value)} placeholder="https://sandbox.example.com/execute" />}
          </FormRow>
          <FormRow id="sandbox-key" label={t("认证 Token")} help={hasKey ? t("密钥已保存，留空保持不变。") : t("执行协议与隔离要求见 docs/SANDBOX.md。")}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.key} onChange={(e) => onChange("key", e.target.value)} />}
          </FormRow>
        </>
      )}
    </>
  );
}
