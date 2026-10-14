// 运行中读取的调优数字（LEGACY_MIGRATION_DELAY_MS、SESSION_REPLAY_CACHE_COMMITS 等）：没设用默认值；
// 写错（"15s"、负数、小数）时告警一次并回落默认值——不像 Number(x) || 0 那样静默变成 0。
import { log } from "./log.ts";

type Env = Record<string, string | undefined>;
const warnedOnce = new Set<string>();
const defaultWarn = (message: string) => {
  if (warnedOnce.has(message)) return;
  warnedOnce.add(message);
  log.warn(message);
};

/** 非负整数（0 合法）；非法值告警并回落 fallback */
export function envNonNegativeInt(name: string, fallback: number, env: Env = process.env, warn: (message: string) => void = defaultWarn): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = raw.trim();
  if (/^\d+$/.test(v) && Number.isSafeInteger(Number(v))) return Number(v);
  warn(`${name} 要是非负整数（现在是 "${raw}"），已改用默认值 ${fallback}`);
  return fallback;
}
