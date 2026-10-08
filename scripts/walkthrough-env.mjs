// 走查脚本启动服务用的环境变量（K-51）：不继承开发者 shell 与 .env 里的真实凭据（Cloudflare、E2B、模型 Key、数据库地址、平台管理员…）。
// 只留跑起 Node 与浏览器需要的系统变量，再加脚本自己给的值；KUMI_SKIP_DOTENV=1 让服务不读仓库根目录的 .env。
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TEMP", "TMP", "LANG", "LANGUAGE", "TZ", "TERM", "SystemRoot", "COMSPEC"];

/** @param {Record<string, string>} extra 脚本自己要给服务的变量（端口、数据目录、假平台地址…） */
export function walkthroughEnv(extra = {}, from = process.env) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && (SYSTEM.includes(k) || k.startsWith("LC_"))) env[k] = v;
  return { ...env, KUMI_SKIP_DOTENV: "1", ...extra };
}
