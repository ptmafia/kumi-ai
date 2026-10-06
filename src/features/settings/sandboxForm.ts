/**
 * 设置 · 执行服务（沙箱）表单的纯函数：三种模式的校验与提交载荷。
 *   e2b        —— 内置 E2B：API Key（已存密钥可留空保持不变）+ 可选模板
 *   cloudflare —— 平台内置的 Cloudflare 沙箱：凭据在服务端，工作空间只选模式（平台开通了才出现）
 *   external   —— 自建执行服务：URL（http(s)，留空 = 不使用）+ 可选 Token
 */
export type SandboxMode = "e2b" | "cloudflare" | "external";
export type SandboxForm = { mode: SandboxMode; key: string; url: string; template: string };

export const SANDBOX_MODE_OPTIONS: { value: SandboxMode; label: string; description: string }[] = [
  { value: "e2b", label: "E2B（内置）", description: "填一把 E2B API Key 即可，Studio 直接为每个会话创建云沙箱。" },
  { value: "cloudflare", label: "Cloudflare（内置）", description: "平台已内置 Cloudflare 沙箱，无需配置任何密钥，保存后即可使用。" },
  { value: "external", label: "自建执行服务", description: "自己部署实现 docs/SANDBOX.md 协议的服务，填 URL 与 Token。" },
];

/** 可选的模式：平台没开通 Cloudflare 时不出现该项（当前已经是 cloudflare 的工作空间仍显示，方便看到并切走）。 */
export function sandboxModeOptions(o: { cloudflareAvailable: boolean; current: SandboxMode }) {
  return SANDBOX_MODE_OPTIONS.filter((x) => x.value !== "cloudflare" || o.cloudflareAvailable || o.current === "cloudflare");
}

export const URL_ERROR = "URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务";

export function validateSandboxForm(f: SandboxForm, o: { hasKey: boolean }): string | null {
  if (f.mode === "e2b") return f.key.trim() || o.hasKey ? null : "请填写 E2B API Key";
  if (f.mode === "cloudflare") return null;
  const url = f.url.trim();
  if (url && !/^https?:\/\//i.test(url)) return URL_ERROR;
  return null;
}

export function sandboxPayload(f: SandboxForm): Record<string, string> {
  const key: Record<string, string> = f.key ? { sandboxKey: f.key } : {};
  if (f.mode === "e2b") return { sandboxMode: "e2b", e2bTemplate: f.template.trim(), ...key };
  if (f.mode === "cloudflare") return { sandboxMode: "cloudflare" };
  return { sandboxMode: "external", sandboxUrl: f.url.trim(), ...key };
}
