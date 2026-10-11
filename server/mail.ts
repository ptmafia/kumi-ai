// 发信（邀请邮件）的可替换接口。现在默认不发信：邀请照旧生成链接、由所有者自己转发（界面不变）。
// KUMI_MAIL_PROVIDER=ses 预留 Amazon SES 的位置：读区域与发件人，但这次没有接真实服务、没有加依赖——
// 接入时在 sesSender 里用 SES v2 的 SendEmail 发出（模板按 locale 选），其余调用方不用改。
// 发信失败永远不影响邀请本身：调用方只拿到 sent=false。
import { log } from "./log";
import type { Locale } from "../shared/i18n/index.ts";

export type InviteMail = { to: string; workspaceName: string; inviterName: string; inviteUrl: string; role: string; expiresAt: number; locale: Locale };
/** 一般通知邮件（自动规则的每日汇总等，本体 P1 N5）：正文已经按收件人的语言写好 */
export type NoticeMail = { to: string; subject: string; text: string; html?: string; locale: Locale };
export type MailSender = { name: string; sendInvite(m: InviteMail): Promise<{ sent: boolean }>; sendNotice(m: NoticeMail): Promise<{ sent: boolean }> };

type Env = Record<string, string | undefined>;
export const MAIL_PROVIDERS = ["none", "ses"] as const;

const none: MailSender = { name: "none", sendInvite: async () => ({ sent: false }), sendNotice: async () => ({ sent: false }) };

/** Amazon SES（占位）：配置项已经读进来，真正的发送还没实现，先记一条日志、不发 */
function sesSender(cfg: { region: string; from: string }): MailSender {
  let warned = false;
  return {
    name: "ses",
    async sendInvite() {
      if (!warned) log.warn("KUMI_MAIL_PROVIDER=ses 还没有接入真实的 SES 发送，邀请邮件不会发出（邀请链接照常生成）", { region: cfg.region, from: cfg.from });
      warned = true;
      return { sent: false };
    },
    async sendNotice() {
      if (!warned) log.warn("KUMI_MAIL_PROVIDER=ses 还没有接入真实的 SES 发送，通知邮件不会发出（站内通知照常）", { region: cfg.region, from: cfg.from });
      warned = true;
      return { sent: false };
    },
  };
}

export function mailSenderFromEnv(env: Env = process.env): MailSender {
  const provider = String(env.KUMI_MAIL_PROVIDER ?? "").trim() || "none";
  if (provider === "ses") return sesSender({ region: String(env.KUMI_MAIL_SES_REGION ?? "").trim(), from: String(env.KUMI_MAIL_FROM ?? "").trim() });
  return none;
}

/** 启动配置校验（server/config.ts 调用） */
export function mailConfigErrors(env: Env): string[] {
  const provider = String(env.KUMI_MAIL_PROVIDER ?? "").trim();
  if (!provider) return [];
  if (!(MAIL_PROVIDERS as readonly string[]).includes(provider)) return [`KUMI_MAIL_PROVIDER 只能是 ${MAIL_PROVIDERS.join(" / ")}（现在是 "${provider}"）`];
  const out: string[] = [];
  if (provider === "ses") {
    if (!String(env.KUMI_MAIL_SES_REGION ?? "").trim()) out.push("KUMI_MAIL_PROVIDER=ses 需要 KUMI_MAIL_SES_REGION（SES 所在区域，例如 ap-northeast-1）");
    if (!String(env.KUMI_MAIL_FROM ?? "").trim()) out.push("KUMI_MAIL_PROVIDER=ses 需要 KUMI_MAIL_FROM（已在 SES 验证过的发件人地址）");
  }
  return out;
}

let override: MailSender | undefined;
let cached: MailSender | undefined;
export const mailSender = (): MailSender => override ?? (cached ??= mailSenderFromEnv());
/** 测试用：替换发送方式 */
export function _setMailSenderForTests(s: MailSender | undefined): void {
  override = s;
}

/** 发邀请邮件：失败只记日志，返回是否发出 */
export async function sendInviteMail(m: InviteMail): Promise<boolean> {
  try {
    return (await mailSender().sendInvite(m)).sent;
  } catch (e) {
    log.warn("邀请邮件发送失败（邀请链接照常可用）", { err: e });
    return false;
  }
}

/** 部署配了邮件服务（KUMI_MAIL_PROVIDER 不是 none）：自动规则的每日汇总邮件、账户菜单的邮件开关据此出现 */
export const mailConfigured = (): boolean => mailSender().name !== "none";

/** 发通知邮件：失败只记日志，返回是否发出 */
export async function sendNoticeMail(m: NoticeMail): Promise<boolean> {
  try {
    return (await mailSender().sendNotice(m)).sent;
  } catch (e) {
    log.warn("通知邮件发送失败（站内通知照常）", { err: e });
    return false;
  }
}
