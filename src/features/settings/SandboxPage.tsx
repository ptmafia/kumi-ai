import { useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { FormRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { SettingsHeader } from "./SettingsHeader";

/** 设置 · 脚本执行（spec §12.5：行为不变）：URL + Token，PATCH /settings；Token 留空表示保持不变。只有所有者进得来。 */
export function SandboxPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [url, setUrl] = useState(data.settings.sandboxUrl || "");
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (url.trim() && !/^https?:\/\//i.test(url.trim())) {
      setError("URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务");
      document.getElementById("sandbox-url")?.focus();
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await patch("/settings", { sandboxUrl: url.trim(), ...(key ? { sandboxKey: key } : {}) });
      setKey("");
      await refresh().catch(() => {});
      toast.success("执行服务已保存");
    } catch (e) {
      toast.error(`执行服务保存失败：${(e as Error).message}，请检查 URL 格式后重试`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SettingsHeader title="脚本执行" description="Agent Skills 中的脚本通过独立服务执行。留空时仍可使用技能正文和引用文件。" />
      <form
        noValidate
        className="mx-8 mb-8 flex max-w-xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <FormRow id="sandbox-url" label="执行服务 URL" error={error}>
          {(a) => <Input {...a} type="url" className="font-mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://sandbox.example.com/execute" />}
        </FormRow>
        <FormRow id="sandbox-key" label="认证 Token" help={data.settings.hasSandboxKey ? "密钥已保存，留空保持不变。" : "执行协议与隔离要求见项目 README。"}>
          {(a) => <Input {...a} type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} />}
        </FormRow>
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">每次脚本调用都需要在会话中确认。工作台自身不执行上传的 Shell、Python 或 JavaScript。</p>
        <div>
          <Button type="submit" disabled={saving}>
            {saving && <Spinner label="保存中" className="size-3.5" />}
            保存执行设置
          </Button>
        </div>
      </form>
    </>
  );
}
