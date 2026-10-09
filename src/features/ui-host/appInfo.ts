import { api } from "@/api";
import type { AppDetail } from "../../../shared/types";

// 会话里的应用工具界面要用的应用信息（地址、名称、图标、授权）：同一个页面里按 appRef 只取一次
const cache = new Map<string, Promise<AppDetail>>();

export function appInfo(appRef: string): Promise<AppDetail> {
  let p = cache.get(appRef);
  if (!p) {
    p = api<AppDetail>(`/apps/${encodeURIComponent(appRef)}`);
    // 失败不缓存：下次进视口再试
    p.catch(() => cache.delete(appRef));
    cache.set(appRef, p);
  }
  return p;
}
