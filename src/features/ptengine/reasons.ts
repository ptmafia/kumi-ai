import { t } from "@/lib/i18n";

/** 档案连接失效的原因（statusReason）→ 一句话；档案详情与落地页「Ptengine 分析」共用。不认识的原因返回空串 */
export function reconnectReason(reason: string | null): string {
  if (reason === "expired") return t("连接凭证过期了（一段时间没能续上）。");
  if (reason === "renew_failed") return t("续期时 Ptengine 不再接受这份凭证：登录的账号可能改了密码、被停用，或不再能访问这个档案。");
  if (reason === "rejected") return t("Ptengine 不再接受这份凭证：登录的账号可能改了密码、被停用，或不再能访问这个档案。");
  return "";
}
