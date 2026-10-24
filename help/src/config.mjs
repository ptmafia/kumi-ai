// 帮助站的外部地址：构建时从环境变量读，部署到哪里就在那里设（见 README.md「配置」）。
const env = (name, fallback) => (process.env[name] || fallback).replace(/\/+$/, "");

/** 帮助站自己的地址（生成 sitemap、llms.txt 里的绝对链接） */
export const HELP_SITE_URL = env("HELP_SITE_URL", "https://help.kumi.example.com");
/** Kumi 产品地址：「问 Kumi」按钮打开这里的首页，带着问题（#/?ask=，产品预填进输入框、不自动发送） */
export const KUMI_APP_URL = env("KUMI_APP_URL", "https://kumi.example.com");
/** 「编辑此页」指向的仓库 */
export const HELP_REPO_URL = env("HELP_REPO_URL", "https://github.com/ptmafia/kumi-ai");
/**
 * 「报告问题」的去处（客服表单、反馈页或 mailto:）。产品里目前没有反馈 / 联系入口，所以默认留空：不设就不显示这个按钮。
 * 不默认指向代码仓库的 issue 页（读者是业务用户，不是开发者）。
 */
export const HELP_FEEDBACK_URL = env("HELP_FEEDBACK_URL", "");
