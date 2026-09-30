/**
 * 设置 · 执行服务（沙箱）表单的纯函数：两种模式的校验与提交载荷。
 *   e2b      —— 内置 E2B：API Key（已存密钥可留空保持不变）+ 可选模板
 *   external —— 自建执行服务：URL（http(s)，留空 = 不使用）+ 可选 Token
 */
export type SandboxMode = "e2b" | "external";
export type SandboxForm = { mode: SandboxMode; key: string; url: string; template: string };

export const SANDBOX_MODE_OPTIONS: { value: SandboxMode; label: string; description: string }[] = [
  { value: "e2b", label: "E2B（内置）", description: "填一把 E2B API Key 即可，Studio 直接为每个会话创建云沙箱。推荐。" },
  { value: "external", label: "自建执行服务", description: "自己部署实现 docs/SANDBOX.md 协议的服务，填 URL 与 Token。" },
];

export const URL_ERROR = "URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务";

export function validateSandboxForm(f: SandboxForm, o: { hasKey: boolean }): string | null {
  if (f.mode === "e2b") return f.key.trim() || o.hasKey ? null : "请填写 E2B API Key";
  const url = f.url.trim();
  if (url && !/^https?:\/\//i.test(url)) return URL_ERROR;
  return null;
}

export function sandboxPayload(f: SandboxForm): Record<string, string> {
  if (f.mode === "e2b") return { sandboxMode: "e2b", e2bTemplate: f.template.trim(), ...(f.key ? { sandboxKey: f.key } : {}) };
  return { sandboxMode: "external", sandboxUrl: f.url.trim(), ...(f.key ? { sandboxKey: f.key } : {}) };
}
