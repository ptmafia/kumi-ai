// 走查脚本启动服务用的环境变量（K-51）：不继承开发者 shell 与 .env 里的真实凭据（Cloudflare、模型 Key、数据库地址、平台管理员…）。
// 只留跑起 Node 与浏览器需要的系统变量，再加脚本自己给的值；KUMI_SKIP_DOTENV=1 让服务不读仓库根目录的 .env。
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TEMP", "TMP", "LANG", "LANGUAGE", "TZ", "TERM", "SystemRoot", "COMSPEC"];

/** @param {Record<string, string>} extra 脚本自己要给服务的变量（端口、数据目录、假平台地址…） */
export function walkthroughEnv(extra = {}, from = process.env) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && (SYSTEM.includes(k) || k.startsWith("LC_"))) env[k] = v;
  // KUMI_ANSWER_FIRST=off：这些走查写的是「先搭后答」的老路径（空公共本体上从零搭）；先答后建自己的走查（answer-first-walkthrough.mjs）传 on
  return { ...env, KUMI_SKIP_DOTENV: "1", KUMI_ANSWER_FIRST: "off", ...extra };
}

/**
 * 每次请求末尾的回复语言提醒（server/engine/language-reminder.ts，只在请求里）：走查的假模型按用户消息里的关键词决定怎么回，
 * 先去掉它——提醒里有「调用工具前的那句说明」这类字样，会被误当成用户说的。与 tests/helpers/scripted-model.ts 的 stripReminder 同一件事。
 */
export const stripReminder = (text) => String(text).replace(/\n\(The user's own latest message — write in its language: «[\s\S]*?»\)/g, "").replace(/\n?\(Note: the user approved this on the confirmation card[^)]*\)/g, "").replace(/\n?(（提醒：[^）]*）|\(Reminder: [^)]*\)|（リマインダー：[^）]*）)/g, "");
