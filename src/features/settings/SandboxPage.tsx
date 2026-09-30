import { useRef, useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { FormRow } from "@/components/FormRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { SettingsHeader } from "./SettingsHeader";

/**
 * 设置 · 脚本执行（spec §12.5：行为不变）：URL + Token，PATCH /settings；Token 留空表示保持不变（无法清空，行为不变）。只有所有者进得来。
 * 修复第 1 轮 F2/F4：提交门槛（没有改动、正在忙都不能提交）、禁用原因写成可见文字、ref 挡住重入，写法对齐 ProviderDrawer；
 * URL 输入变化时清掉之前的校验错误。
 * 终审 M2：填了 URL 或 Token 还没保存就离开（点设置导航、侧栏、后退、刷新）先确认，写法与各抽屉一致（useDiscardGuard）；
 * 这一页自己不注册别的守卫（裁定 M3-24）。
 */
export function SandboxPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [base, setBase] = useState(data.settings.sandboxUrl || "");
  const [url, setUrl] = useState(base);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Token 只写不读，只要填过就算"有改动"；base 只在成功保存后才前移，所以刚保存完、没再改的状态会正确回到"没有改动"。
  const dirty = url.trim() !== base || key !== "";
  const canSubmit = dirty && !saving;
  // 这一页没有"关闭"，onDiscard 只在 requestClose 时用到（路由离开确认后页面卸载，草稿自然没了）：恢复成已保存的值
  const guard = useDiscardGuard({
    active: dirty,
    onDiscard: () => {
      setUrl(base);
      setKey("");
    },
    description: "这次填写的执行服务 URL 和 Token 不会保存。",
  });
  // 挡住重入：按 Enter 又点「保存执行设置」、连按两次 Enter，都不该发出两次请求（与 ProviderDrawer 同一套写法）
  const submitting = useRef(false);
  const save = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      if (url.trim() && !/^https?:\/\//i.test(url.trim())) {
        setError("URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务");
        document.getElementById("sandbox-url")?.focus();
        return;
      }
      setError(null);
      setSaving(true);
      try {
        const savedUrl = url.trim();
        await patch("/settings", { sandboxUrl: savedUrl, ...(key ? { sandboxKey: key } : {}) });
        setBase(savedUrl);
        setUrl(savedUrl);
        setKey("");
        await refresh().catch(() => {});
        toast.success("执行服务已保存");
      } catch (e) {
        toast.error(`执行服务保存失败：${(e as Error).message}，请检查 URL 格式后重试`);
      } finally {
        setSaving(false);
      }
    } finally {
      submitting.current = false;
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
          // 只读、没有改动、忙碌中时不该发起请求（按 Enter 会走到这里）
          if (!canSubmit) return;
          void save();
        }}
      >
        <FormRow id="sandbox-url" label="执行服务 URL" error={error}>
          {(a) => (
            <Input
              {...a}
              type="url"
              className="font-mono"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setError(null);
              }}
              placeholder="https://sandbox.example.com/execute"
            />
          )}
        </FormRow>
        <FormRow id="sandbox-key" label="认证 Token" help={data.settings.hasSandboxKey ? "密钥已保存，留空保持不变。" : "执行协议与隔离要求见项目 README。"}>
          {(a) => <Input {...a} type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} />}
        </FormRow>
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">每次脚本调用都需要在会话中确认。工作台自身不执行上传的 Shell、Python 或 JavaScript。</p>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!canSubmit}>
            {saving && <Spinner label="保存中" className="size-3.5" />}
            保存执行设置
          </Button>
          {!dirty && <span className="text-caption text-ink-4">没有需要保存的更改</span>}
        </div>
      </form>
      {guard.dialog}
    </>
  );
}
