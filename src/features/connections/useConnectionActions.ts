import { useState } from "react";
import { connectionFailureView } from "../../../shared/tool-error.ts";
import { toast } from "sonner";
import { post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import type { Resource } from "../../../shared/types";
import { safeExternalUrl } from "@/lib/url";
import { endBusy, startBusy, type BusyMap } from "./model";
import { t } from "@/lib/i18n";
import { expectOAuthWindow, useOAuthDone } from "./integrations/api";

const without = <T>(m: Record<string, T>, id: string) => {
  if (!(id in m)) return m;
  const { [id]: _dropped, ...rest } = m;
  return rest;
};

/**
 * "连接测试完成"提示保留的时长（修复第 1 轮 F1.4）：抽屉开着时 Radix 给 body 设了 pointer-events: none，
 * 提示上的「查看工具」点不到，要等用户保存或关掉抽屉再点，所以给得长一些。
 */
const DEFERRED_TOAST_MS = 60_000;

/**
 * MCP 行上的两个服务端动作（spec §17 第 8 条，行为沿用旧 Resources.tsx）：
 * - 连接测试 POST /mcp/:id/discover：成功提示"已发现 N 个工具"，调用方可以传 showTools 切到「工具」页；失败的原因只有
 *   这次会话知道（服务端只记 status=error，不存原因），记在 lastError 里给行显示；
 * - 授权 POST /mcp/:id/authorize：已授权就提示；否则用 noopener 打开授权页，并记下地址——noopener 的 window.open 永远返回 null，
 *   看不出弹窗有没有被浏览器拦下，所以行里再给一个可点的链接（裁定 M3-3）。前端不轮询授权结果：回调页经同源频道通知授权成功时
 *   清掉「已打开授权页」并刷新列表（server/oauth-page.ts）。
 * busy 按动作记（F7）：同一行两个请求各自结束时只去掉自己那一项。
 */
export function useConnectionActions(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState<BusyMap>({});
  const [lastError, setLastError] = useState<Record<string, string>>({});
  const [authStarted, setAuthStarted] = useState<Record<string, string>>({});

  /**
   * showTools：成功后切到这一条的「工具」页，切过去了就返回 true。返回 false（抽屉里有没保存的内容，F1）时不替换抽屉，
   * 成功提示改成"连接测试完成"并带「查看工具」——只出这一条提示；点的时候再问一次 showTools。
   */
  const discover = async (r: Resource, showTools?: () => boolean): Promise<{ updated: Resource } | { error: string }> => {
    setBusy((m) => startBusy(m, r.id, "discover"));
    try {
      const updated = await post<Resource>(`/mcp/${r.id}/discover`, {}, { timeoutMs: LONG_TIMEOUT_MS });
      setLastError((m) => without(m, r.id));
      setAuthStarted((m) => without(m, r.id));
      await refresh().catch(() => {});
      const count = updated.data?.tools?.length ?? 0;
      // 新发现的工具默认不勾选：只说「发现了 N 个」会让人以为 Agent 已经能用了（设置清晰度走查 C-01）
      const enabledCount = (updated.data?.enabledTools as string[] | undefined)?.length ?? 0;
      const found = count === 1 ? t("已发现 1 个工具") : t("已发现 {n} 个工具", { n: count });
      const noneOn = count > 0 && enabledCount === 0 ? t("还没有勾选：到「工具」里勾选后保存，Agent 才能用。") : undefined;
      if (!showTools || showTools()) toast.success(found, noneOn ? { description: noneOn } : undefined);
      else
        toast.success(t("连接测试完成：{result}", { result: found }), {
          description: t("有未保存的更改。先保存或关闭面板，再点「查看工具」。"),
          duration: DEFERRED_TOAST_MS,
          action: {
            label: t("查看工具"),
            onClick: (e) => {
              if (showTools()) return;
              // 抽屉里仍有没保存的内容：提示留着，不替换抽屉
              e.preventDefault();
              toast(t("有未保存的更改。先保存或关闭面板，再点「查看工具」。"));
            },
          },
        });
      return { updated };
    } catch (e) {
      const message = (e as Error).message;
      setLastError((m) => ({ ...m, [r.id]: message }));
      // 提示里是人话原因（shared/tool-error.ts，稳定性反馈 M7）；原文留在抽屉的说明里（lastError）
      const v = connectionFailureView(message);
      toast.error(t("连接测试失败：{error}", { error: t(v.key, v.params) }));
      await refresh().catch(() => {});
      return { error: message };
    } finally {
      setBusy((m) => endBusy(m, r.id, "discover"));
    }
  };

  useOAuthDone((m) => {
    if (m.kind !== "mcp") return;
    if (m.id) setAuthStarted((s) => without(s, m.id!));
    void refresh().catch(() => {});
  });

  const authorize = async (r: Resource) => {
    setBusy((m) => startBusy(m, r.id, "authorize"));
    try {
      // returnTo：授权完成后回调页的「回到 Kumi」回到这里
      const result = await post<{ authorized: boolean; authorizationUrl: string | null }>(`/mcp/${r.id}/authorize`, { returnTo: location.hash || undefined }, { timeoutMs: LONG_TIMEOUT_MS });
      if (result.authorized) {
        setAuthStarted((m) => without(m, r.id));
        toast.success(t("这个连接已经授权过了"));
        return;
      }
      const url = safeExternalUrl(result.authorizationUrl);
      if (!url) {
        toast.error(t("授权服务器返回的跳转地址无效"));
        return;
      }
      expectOAuthWindow();
      window.open(url, "_blank", "noopener,noreferrer");
      setAuthStarted((m) => ({ ...m, [r.id]: url }));
      toast(t("已打开授权页面，完成后回到这里点「连接测试」"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy((m) => endBusy(m, r.id, "authorize"));
      // 发起授权时服务端已经把 client 信息写进 secret（hasSecret 变真），刷新后行上显示"OAuth 待确认"
      await refresh().catch(() => {});
    }
  };

  return { busy, lastError, authStarted, discover, authorize };
}
