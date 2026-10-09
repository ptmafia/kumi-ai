import { api } from "@/api";
import { t } from "@/lib/i18n";
import { appInfo } from "./appInfo";
import { inlineSupported, type UiViewDetails } from "./inline";

/**
 * 一个界面从哪里来（交互卡片 §5.5、§5.7）：Kumi 应用（应用发布地址上的页面，带 ai.kumi/app 扩展）或外部 MCP 服务
 * （HTML 存在 Kumi，经沙箱代理的双层 iframe 显示，没有 Kumi 扩展，发消息只填进输入框）。
 */
export type ViewSource = {
  title: string;
  /** 头部第二段：应用工具名，或 MCP 界面资源 */
  subtitle: string;
  iconUrl?: string;
  frameUrl: string;
  origin: string;
  /** 能不能内联（路径形式发布、应用已下线时不能） */
  supported: boolean;
  note?: string;
  /** Kumi 应用：扩展与 kumi/invoke */
  app?: { appRef: string; appVersion: number; scopes: string[] };
  /** 外部 MCP：交给沙箱代理的 HTML 与 CSP */
  sandbox?: { html: string; csp: string };
  /** tools/call、update-model-context 的目标 */
  target: { appRef: string } | { mcpId: string };
  prefersBorder?: boolean;
};

export async function loadViewSource(d: UiViewDetails, sessionId?: string): Promise<ViewSource> {
  if (d.kind === "app_ui") {
    const app = await appInfo(d.appRef);
    const supported = inlineSupported(app.url, location.origin) && app.available;
    let origin = "";
    try {
      origin = new URL(app.url).origin;
    } catch {
      origin = "";
    }
    return {
      title: app.name,
      subtitle: d.tool,
      iconUrl: app.iconUrl,
      frameUrl: new URL(d.entry.replace(/^\//, ""), app.url).toString(),
      origin,
      supported,
      ...(supported ? {} : { note: app.available ? t("会话里显示应用界面需要子域名形式发布，可以在应用页里打开。") : (app.unavailableReason ?? t("应用已不可用")) }),
      app: { appRef: d.appRef, appVersion: d.appVersion, scopes: app.install.grantedScopes },
      target: { appRef: d.appRef },
      ...(d.prefersBorder !== undefined ? { prefersBorder: d.prefersBorder } : {}),
    };
  }
  const r = await api<{ uri: string; html: string; csp: string; prefersBorder: boolean | null; proxyOrigin: string; name: string }>(
    `/ui/mcp-resource?mcpId=${encodeURIComponent(d.mcpId)}&sha=${encodeURIComponent(d.resourceSha)}&sessionId=${encodeURIComponent(sessionId ?? "")}`,
  );
  return {
    title: r.name,
    subtitle: r.uri.replace(/^ui:\/\//, ""),
    frameUrl: `${r.proxyOrigin}/proxy.html`,
    origin: r.proxyOrigin,
    supported: true,
    sandbox: { html: r.html, csp: r.csp },
    target: { mcpId: d.mcpId },
    ...(r.prefersBorder !== null ? { prefersBorder: r.prefersBorder } : {}),
  };
}
