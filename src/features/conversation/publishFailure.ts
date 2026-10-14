/**
 * 发布应用最终没做成时，正文末尾那条说明里的原因（2026-10-14 用户反馈：红底大卡上写着「应用代码里用到了 data.」
 * 「沙箱里没有目录 /home/user/projects/…/dist」）：按服务端的报错（server/engine/tools.ts publish_app、server/engine/assets.ts，
 * 落库的是简体中文原文）认出常见原因，写成人话；不露权限标识、沙箱路径、目录名。认不出的写「发布时出了问题」。
 * 原始报错留在工作卡片里那一步的详情。纯函数，测试直接加载。
 */
import { t } from "@/lib/i18n";
import { unwrapHarness } from "../../../shared/harness-result.ts";

// i18n-ignore：按服务端报错原文认
const NO_OUTPUT = /沙箱里没有目录|沙箱里不存在|沙箱路径无效|是空的|no such file|not found|ENOENT|does not exist/i;
// i18n-ignore：按服务端报错原文认
const PERMISSIONS = /permissions\s*没有申请|没有申请|permissions/i;
// i18n-ignore：按服务端报错原文认
const TOO_BIG = /超过\s*\d+\s*(MB|个)|too large|exceeds/i;
// i18n-ignore：按服务端报错原文认
const NOT_ENABLED = /发布配置已被移除/;
// i18n-ignore：按服务端报错原文认
const SERVICE = /HTTP\s*5\d\d|平台出错|timed? ?out|超时|ECONNRESET|ETIMEDOUT|503|502/i;

export function publishFailureReason(result: string | undefined): string {
  const r = unwrapHarness((result ?? "").trim());
  if (NOT_ENABLED.test(r)) return t("工作空间没有开通应用发布");
  if (PERMISSIONS.test(r)) return t("应用用到的权限还没申请");
  if (TOO_BIG.test(r)) return t("应用文件太大");
  if (NO_OUTPUT.test(r)) return t("应用页面还没生成好");
  if (SERVICE.test(r)) return t("发布服务暂时没响应");
  return t("发布时出了问题");
}
