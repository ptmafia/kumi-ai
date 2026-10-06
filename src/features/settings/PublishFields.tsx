import { FormRow } from "@/components/FormRow";
import { Input } from "@/components/ui/input";
import type { PublishForm } from "./publishForm";

/** 应用发布配置的纯展示部分（可静态渲染测试）。 */
export function PublishFields({
  form,
  hasToken,
  error,
  onChange,
}: {
  form: PublishForm;
  hasToken: boolean;
  error: string | null;
  onChange: <K extends keyof PublishForm>(k: K, v: PublishForm[K]) => void;
}) {
  return (
    <>
      <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
        先在你的 Cloudflare 账号里准备 dispatch namespace 和分发 Worker：运行{" "}
        <code className="font-mono text-caption">CF_ACCOUNT_ID=… CF_API_TOKEN=… node scripts/cloudflare-publish-setup.mjs</code>
        ，它会打印下面要填的值。发布的应用在你的分发 Worker 后面，可以直接用 iframe 嵌入你的应用。
      </p>
      <FormRow id="publish-account" label="Account ID" error={error}>
        {(a) => <Input {...a} className="font-mono" value={form.accountId} onChange={(e) => onChange("accountId", e.target.value)} placeholder="32 位十六进制" />}
      </FormRow>
      <FormRow id="publish-namespace" label="Dispatch namespace" help="Workers for Platforms 的命名空间，每个应用是其中的一个 Worker。">
        {(a) => <Input {...a} className="font-mono" value={form.namespace} onChange={(e) => onChange("namespace", e.target.value)} placeholder="pi-studio-apps" />}
      </FormRow>
      <FormRow
        id="publish-template"
        label="访问地址模板"
        help="{name} 会换成应用的脚本名。子域名形式 https://{name}.apps.example.com/（推荐，嵌入用）或路径形式 https://<分发 Worker>.<子域>.workers.dev/{name}/。"
      >
        {(a) => <Input {...a} className="font-mono" value={form.urlTemplate} onChange={(e) => onChange("urlTemplate", e.target.value)} placeholder="https://{name}.apps.example.com/" />}
      </FormRow>
      <FormRow id="publish-token" label="API 令牌" help={hasToken ? "令牌已保存，留空保持不变。" : "需要 Workers Scripts 编辑与 Workers for Platforms 权限；只存在服务端并加密。"}>
        {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.token} onChange={(e) => onChange("token", e.target.value)} />}
      </FormRow>
    </>
  );
}
