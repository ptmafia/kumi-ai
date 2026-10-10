/**
 * 设置 · 执行服务（沙箱）表单的纯函数：三种模式的校验与提交载荷。
 *   e2b        —— 内置 E2B：API Key（已存密钥可留空保持不变）+ 可选模板
 *   cloudflare —— 平台托管的执行环境（Cloudflare 沙箱）：凭据在服务端，工作空间只选模式；平台开通了时是默认（K-22）
 *   external   —— 自建执行服务：URL（http(s)，留空 = 不使用）+ 可选 Token
 */
import { t } from "@/lib/i18n";

export type SandboxMode = "e2b" | "cloudflare" | "external";
export type SandboxForm = { mode: SandboxMode; key: string; url: string; template: string };

export const SANDBOX_MODE_OPTIONS: { value: SandboxMode; label: string; description: string }[] = [
  { value: "cloudflare", label: t("平台托管"), description: t("Kumi 提供的隔离环境，不用配置。每个会话单独一份，会话空闲一段时间后里面的临时文件会被清掉，要保留的请存到资产库。") },
  { value: "e2b", label: t("E2B（自带 API Key）"), description: t("用你们自己的 E2B 账号：填入 E2B API Key，Kumi 会为每个会话在你们的账号里创建隔离环境。适合要求数据留在自己账号里的团队。") },
  { value: "external", label: t("自建执行服务"), description: t("用你们自己部署的执行服务：填地址与访问令牌，一般由技术同事提供。") },
];

/**
 * 「高级」里可选的模式（K-22）：平台托管单独显示在上面，这里只有自带 E2B 与自建；
 * 平台没开通托管、但工作空间之前选过它时仍列出，方便看到并切走。
 */
export function sandboxModeOptions(o: { cloudflareAvailable: boolean; current: SandboxMode }) {
  return SANDBOX_MODE_OPTIONS.filter((x) => x.value !== "cloudflare" || (!o.cloudflareAvailable && o.current === "cloudflare"));
}

export const URL_ERROR = t("URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务");

export function validateSandboxForm(f: SandboxForm, o: { hasKey: boolean }): string | null {
  if (f.mode === "e2b") return f.key.trim() || o.hasKey ? null : t("请填写 E2B API Key");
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
