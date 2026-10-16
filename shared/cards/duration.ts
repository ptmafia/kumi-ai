// 时长的显示（UX 北极星 ②：「平均会话时长 102,871 毫秒」→「1 分 43 秒」）：毫秒 / 秒的数换成「时 分 秒」，按界面语言写。纯函数，卡片与提醒共用。

export type DurationUnit = "ms" | "s";

/** 单位写法 → 时长单位：毫秒 / ms / milliseconds、秒 / s / sec / seconds；duration:ms、duration:s 是卡片解析时按字段语义补的 */
export function durationUnitOf(unit: string | undefined | null): DurationUnit | null {
  const u = String(unit ?? "").trim().toLowerCase();
  if (/^(duration:ms|ms|毫秒|ミリ秒|millis|milliseconds?|msec)$/.test(u)) return "ms";
  if (/^(duration:s|s|秒|sec|secs|seconds?)$/.test(u)) return "s";
  return null;
}

// i18n-ignore：三语各一套，界面语言由调用方给
const WORDS = {
  zh: { h: "小时", m: "分", s: "秒", sep: " " },
  en: { h: "h", m: "m", s: "s", sep: "" },
  ja: { h: "時間", m: "分", s: "秒", sep: "" },
} as const;

/** 时长 → 「1 分 43 秒」/「1m 43s」/「1分43秒」；不到 1 分钟写「43 秒」（不到 10 秒留一位小数）；负数、非数返回 null */
export function formatDuration(value: number, unit: DurationUnit, lang: "zh" | "en" | "ja"): string | null {
  if (!Number.isFinite(value) || value < 0) return null;
  const secs = unit === "ms" ? value / 1000 : value;
  const w = WORDS[lang];
  const part = (n: number, u: string) => (lang === "en" ? `${n}${u}` : `${n}${w.sep}${u}`);
  const join = (xs: string[]) => xs.join(lang === "ja" ? "" : " ");
  if (secs < 60) {
    const n = secs < 10 ? Math.round(secs * 10) / 10 : Math.round(secs);
    return part(n, w.s);
  }
  const total = Math.round(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return join([part(h, w.h), ...(m ? [part(m, w.m)] : [])]);
  return join([part(m, w.m), ...(s ? [part(s, w.s)] : [])]);
}
