// 平台返回的错误 → 给人看的一句话（真实复测 r12：填错账户编号时提示里夹着「(#200) Ad account owner has NOT grant ads_management…」英文原文、链接被截断）。
// 常见的错误码映射成人话（msg 源文案，按语言翻译）；平台原文完整留着，界面收进可展开的「技术细节」，不截断。
// Meta 错误码：https://developers.facebook.com/docs/marketing-api/error-reference/
import { msg } from "../i18n/index.ts";

export type PlatformErrorView = {
  /** msg 源文案（参数见 params） */
  key: string;
  params?: Record<string, string | number>;
  /** 平台原文（错误信息 + 错误码），技术细节里显示；没有时不给 */
  detail?: string;
};

type MetaError = { message?: unknown; code?: unknown; error_subcode?: unknown; type?: unknown; fbtrace_id?: unknown };

const metaErrorOf = (body: unknown): MetaError | null => {
  const e = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
  return e && typeof e === "object" ? (e as MetaError) : null;
};

/** 平台原文：错误信息 + 码（原样、不截断） */
function detailOf(e: MetaError | null, status: number, body: unknown): string | undefined {
  if (e) {
    const parts = [typeof e.message === "string" ? e.message : "", e.code !== undefined ? `code ${String(e.code)}` : "", e.error_subcode !== undefined ? `subcode ${String(e.error_subcode)}` : "", typeof e.type === "string" ? e.type : ""].filter(Boolean);
    return parts.length ? `HTTP ${status} · ${parts.join(" · ")}` : `HTTP ${status}`;
  }
  if (typeof body === "string" && body.trim()) return `HTTP ${status} · ${body.trim().slice(0, 2000)}`;
  return status ? `HTTP ${status}` : undefined;
}

/**
 * 用一个账户编号试调用没通过时的说法。value：人填的编号（「act_1」）。
 * Meta：200 / 10 / 294（权限）、100（对象不存在 / 参数不对）、190（令牌失效）、4 / 17 / 32 / 613 / 80004（限流）、1 / 2（平台临时出错）；
 * 其余按 HTTP 状态：401 / 403（拒绝）、404（找不到）、429（限流）、5xx（平台出错）。
 */
export function accountCheckError(platform: string, status: number, body: unknown): PlatformErrorView {
  const e = platform === "meta" ? metaErrorOf(body) : null;
  const detail = detailOf(e ?? metaErrorOf(body), status, body);
  const code = e ? Number(e.code) : NaN;
  const text = typeof e?.message === "string" ? e.message : "";
  const v = (key: string): PlatformErrorView => ({ key, ...(detail ? { detail } : {}) });
  if (platform === "meta" && Number.isFinite(code)) {
    if (code === 190) return v(msg("这个令牌已经失效或被撤销：请在集成页面重新填一份令牌"));
    if (code === 200 || code === 10 || code === 294 || /ads_read|ads_management|permission/i.test(text))
      return v(msg("这个令牌没有这个广告账户的读取权限（ads_read）：请在 Business Manager 里把这个广告账户分配给令牌所属的系统用户，并勾选 ads_read，或者换一个能访问它的令牌"));
    if (code === 100) return v(msg("找不到这个广告账户：编号可能写错了，或者这个令牌看不到它。请对照 Ads Manager 里的账户编号再填一次"));
    if ([4, 17, 32, 613, 80004].includes(code)) return v(msg("Meta 暂时限流了：请过几分钟再试"));
    if (code === 1 || code === 2) return v(msg("Meta 暂时出错了：请稍后再试"));
  }
  if (status === 401 || status === 403) return v(msg("平台拒绝了这次调用：这个令牌可能没有这个账户的权限，请确认令牌能访问它"));
  if (status === 404) return v(msg("找不到这个账户：编号可能写错了，或者这个令牌看不到它"));
  if (status === 429) return v(msg("平台暂时限流了：请过几分钟再试"));
  if (status >= 500) return v(msg("平台暂时出错了：请稍后再试"));
  return { key: msg("试调用没通过（平台返回 {status}）：请核对编号，并确认这个令牌能访问这个账户"), params: { status }, ...(detail ? { detail } : {}) };
}
