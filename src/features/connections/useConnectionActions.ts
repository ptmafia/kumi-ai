import { useState } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import type { Resource } from "../../../shared/types";
import { safeExternalUrl } from "@/lib/url";

type Busy = "discover" | "authorize";
const without = <T>(m: Record<string, T>, id: string) => {
  if (!(id in m)) return m;
  const { [id]: _dropped, ...rest } = m;
  return rest;
};

/**
 * MCP 行上的两个服务端动作（spec §17 第 8 条，行为沿用旧 Resources.tsx）：
 * - 连接测试 POST /mcp/:id/discover：成功提示"已发现 N 个工具"，由调用方切到「工具」页；失败的原因只有这次会话知道
 *   （服务端只记 status=error，不存原因），记在 lastError 里给行显示；
 * - 授权 POST /mcp/:id/authorize：已授权就提示；否则用 noopener 打开授权页，并记下地址——noopener 的 window.open 永远返回 null，
 *   看不出弹窗有没有被浏览器拦下，所以行里再给一个可点的链接（裁定 M3-3）。前端不轮询授权结果。
 */
export function useConnectionActions(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState<Record<string, Busy>>({});
  const [lastError, setLastError] = useState<Record<string, string>>({});
  const [authStarted, setAuthStarted] = useState<Record<string, string>>({});

  const discover = async (r: Resource): Promise<{ updated: Resource } | { error: string }> => {
    setBusy((m) => ({ ...m, [r.id]: "discover" }));
    try {
      const updated = await post<Resource>(`/mcp/${r.id}/discover`);
      setLastError((m) => without(m, r.id));
      setAuthStarted((m) => without(m, r.id));
      await refresh().catch(() => {});
      toast.success(`已发现 ${updated.data?.tools?.length ?? 0} 个工具`);
      return { updated };
    } catch (e) {
      const message = (e as Error).message;
      setLastError((m) => ({ ...m, [r.id]: message }));
      toast.error(`连接测试失败：${message}`);
      await refresh().catch(() => {});
      return { error: message };
    } finally {
      setBusy((m) => without(m, r.id));
    }
  };

  const authorize = async (r: Resource) => {
    setBusy((m) => ({ ...m, [r.id]: "authorize" }));
    try {
      const result = await post<{ authorized: boolean; authorizationUrl: string | null }>(`/mcp/${r.id}/authorize`);
      if (result.authorized) {
        setAuthStarted((m) => without(m, r.id));
        toast.success("该连接已经完成授权");
        return;
      }
      const url = safeExternalUrl(result.authorizationUrl);
      if (!url) {
        toast.error("授权服务器返回的跳转地址无效");
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
      setAuthStarted((m) => ({ ...m, [r.id]: url }));
      toast("已打开授权页面，完成后回到这里点「连接测试」");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy((m) => without(m, r.id));
      // 发起授权时服务端已经把 client 信息写进 secret（hasSecret 变真），刷新后行上显示"OAuth 待确认"
      await refresh().catch(() => {});
    }
  };

  return { busy, lastError, authStarted, discover, authorize };
}
