// 帮助站的外部地址：构建时从环境变量读，部署到哪里就在那里设（见 README.md「配置」）。
const env = (name, fallback) => (process.env[name] || fallback).replace(/\/+$/, "");

/** 帮助站自己的地址（生成 sitemap、llms.txt 里的绝对链接） */
export const HELP_SITE_URL = env("HELP_SITE_URL", "https://help.kumi.example.com");
/** Kumi 产品地址：「问 Kumi」按钮打开这里的首页（输入框就在首页） */
export const KUMI_APP_URL = env("KUMI_APP_URL", "https://kumi.example.com");
/** 「编辑此页」指向的仓库 */
export const HELP_REPO_URL = env("HELP_REPO_URL", "https://github.com/ptmafia/kumi-ai");
/** 「报告问题」的去处；默认是仓库的新建 issue 页，可以换成客服表单 */
export const HELP_ISSUE_URL = env("HELP_ISSUE_URL", `${HELP_REPO_URL}/issues/new`);
