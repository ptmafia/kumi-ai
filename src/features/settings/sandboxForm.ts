/**
 * 设置 · 执行服务（沙箱）表单的纯函数：三种模式的校验与提交载荷。
 *   e2b        —— 内置 E2B：API Key（已存密钥可留空保持不变）+ 可选模板
 *   cloudflare —— Cloudflare Sandbox：部署 sandbox/cloudflare-executor 桥接 Worker 后填它的地址 + Token，可选预览域名
 *   external   —— 自建执行服务：URL（http(s)，留空 = 不使用）+ 可选 Token
 */
export type SandboxMode = "e2b" | "cloudflare" | "external";
export type SandboxForm = { mode: SandboxMode; key: string; url: string; template: string; previewDomain: string };

export const SANDBOX_MODE_OPTIONS: { value: SandboxMode; label: string; description: string }[] = [
  { value: "e2b", label: "E2B（内置）", description: "填一把 E2B API Key 即可，Studio 直接为每个会话创建云沙箱。" },
  {
    value: "cloudflare",
    label: "Cloudflare",
    description: "在你的 Cloudflare 账号里部署仓库附带的桥接 Worker（sandbox/cloudflare-executor，基于 Sandbox SDK 与 Containers），填它的地址与 Token。",
  },
  { value: "external", label: "自建执行服务", description: "自己部署实现 docs/SANDBOX.md 协议的服务，填 URL 与 Token。" },
];

export const URL_ERROR = "URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务";
const HOST = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

export function validateSandboxForm(f: SandboxForm, o: { hasKey: boolean }): string | null {
  if (f.mode === "e2b") return f.key.trim() || o.hasKey ? null : "请填写 E2B API Key";
  const url = f.url.trim();
  if (f.mode === "cloudflare") {
    if (!url) return "请填写桥接 Worker 地址";
    if (!/^https?:\/\//i.test(url)) return "桥接 Worker 地址要以 https:// 开头";
    if (f.previewDomain.trim() && !HOST.test(f.previewDomain.trim())) return "预览域名只填主机名，例如 preview.example.com";
    return null;
  }
  if (url && !/^https?:\/\//i.test(url)) return URL_ERROR;
  return null;
}

export function sandboxPayload(f: SandboxForm): Record<string, string> {
  const key: Record<string, string> = f.key ? { sandboxKey: f.key } : {};
  if (f.mode === "e2b") return { sandboxMode: "e2b", e2bTemplate: f.template.trim(), ...key };
  if (f.mode === "cloudflare")
    return { sandboxMode: "cloudflare", sandboxUrl: f.url.trim(), previewDomain: f.previewDomain.trim().toLowerCase(), ...key };
  return { sandboxMode: "external", sandboxUrl: f.url.trim(), ...key };
}
