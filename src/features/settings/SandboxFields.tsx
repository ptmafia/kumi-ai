import { FormRow } from "@/components/FormRow";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { SANDBOX_MODE_OPTIONS, type SandboxForm, type SandboxMode } from "./sandboxForm";

/** 执行服务表单的纯展示部分（不碰 @/api，可静态渲染测试）：模式切换 + 对应模式的字段。 */
export function SandboxFields({
  form,
  hasKey,
  error,
  onChange,
}: {
  form: SandboxForm;
  hasKey: boolean;
  error: string | null;
  onChange: <K extends keyof SandboxForm>(k: K, v: SandboxForm[K]) => void;
}) {
  const modeOption = SANDBOX_MODE_OPTIONS.find((o) => o.value === form.mode)!;
  return (
    <>
      <div className="flex flex-col gap-2">
        <Segmented<SandboxMode> value={form.mode} onChange={(v) => onChange("mode", v)} options={SANDBOX_MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
        <p className="m-0 text-caption text-ink-3">{modeOption.description}</p>
      </div>
      {form.mode === "e2b" ? (
        <>
          <FormRow id="sandbox-key" label="E2B API Key" error={error} help={hasKey ? "密钥已保存，留空保持不变。" : "在 e2b.dev 控制台创建；只存在服务端并加密。"}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.key} onChange={(e) => onChange("key", e.target.value)} placeholder="e2b_…" />}
          </FormRow>
          <FormRow id="sandbox-template" label="沙箱模板" help="E2B 模板名或 ID，留空用官方 base 模板。需要 Python / Node 等运行时时换成自己的模板。">
            {(a) => <Input {...a} className="font-mono" value={form.template} onChange={(e) => onChange("template", e.target.value)} placeholder="base" />}
          </FormRow>
        </>
      ) : form.mode === "cloudflare" ? (
        <>
          <FormRow
            id="sandbox-url"
            label="桥接 Worker 地址"
            error={error}
            help="部署仓库里的 sandbox/cloudflare-executor（npm install && npx wrangler secret put EXECUTOR_TOKEN && npx wrangler deploy）后填它的地址。"
          >
            {(a) => <Input {...a} type="url" className="font-mono" value={form.url} onChange={(e) => onChange("url", e.target.value)} placeholder="https://pi-studio-sandbox.<子域>.workers.dev/" />}
          </FormRow>
          <FormRow id="sandbox-key" label="Token（EXECUTOR_TOKEN）" help={hasKey ? "密钥已保存，留空保持不变。" : "与桥接 Worker 的 EXECUTOR_TOKEN 一致。"}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.key} onChange={(e) => onChange("key", e.target.value)} />}
          </FormRow>
          <FormRow id="sandbox-preview-domain" label="预览域名（可选）" help="桥接 Worker 的 PREVIEW_HOSTNAME，例如 preview.example.com；留空时预览走 Worker 地址下的 /previews/ 路径。">
            {(a) => <Input {...a} className="font-mono" value={form.previewDomain} onChange={(e) => onChange("previewDomain", e.target.value)} placeholder="preview.example.com" />}
          </FormRow>
        </>
      ) : (
        <>
          <FormRow id="sandbox-url" label="执行服务 URL" error={error}>
            {(a) => <Input {...a} type="url" className="font-mono" value={form.url} onChange={(e) => onChange("url", e.target.value)} placeholder="https://sandbox.example.com/execute" />}
          </FormRow>
          <FormRow id="sandbox-key" label="认证 Token" help={hasKey ? "密钥已保存，留空保持不变。" : "执行协议与隔离要求见 docs/SANDBOX.md。"}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.key} onChange={(e) => onChange("key", e.target.value)} />}
          </FormRow>
        </>
      )}
    </>
  );
}
