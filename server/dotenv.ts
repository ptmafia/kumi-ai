// 启动时读根目录 .env（不覆盖已有的环境变量，与 process.loadEnvFile 一致）。
// KUMI_SKIP_DOTENV=1 时完全不读：走查 / 自动化脚本在仓库根目录起服务，不能把开发者 .env 里的真实凭据带进去（K-51）。
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export function loadDotenv(env: Record<string, string | undefined> = process.env, file = ".env"): boolean {
  if (env.KUMI_SKIP_DOTENV === "1" || !existsSync(file)) return false;
  for (const [k, v] of Object.entries(parseEnv(readFileSync(file, "utf8")))) if (env[k] === undefined) env[k] = v;
  return true;
}
