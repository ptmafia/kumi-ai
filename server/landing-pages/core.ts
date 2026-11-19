/**
 * 服务端的 lp-editor-core（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.3、§8）：jsdom 注入 DOMParser 的单例。
 * AI 编辑事务（ops.ts）与成品编译（compile.ts）都走这一份，和编辑器里浏览器那一侧逐字节相同。
 *
 * golden 自检：包里随发的 dist/golden/verify.mjs 用这一侧的 jsdom / Node 复算 fixture 的哈希。第一次用到时跑一次（子进程，约 0.5 秒），
 * 结果缓存到进程结束。不一致时落地页的 AI 编辑与编译报错（503 lp_core_mismatch），不悄悄和编辑器分叉。
 * 校验脚本用包自己的那一份（不在这里重写同一个判断）。
 */
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";
import { createCore } from "@ptengine/lp-editor-core";
import { fail } from "../store";

export const core = createCore({ DOMParser: new JSDOM("").window.DOMParser as never });
export type Core = typeof core;

export type GoldenStatus = { ok: boolean; output: string };

let golden: Promise<GoldenStatus> | null = null;
let override: GoldenStatus | null = null;

function runGolden(): Promise<GoldenStatus> {
  return new Promise((resolve) => {
    let script: string;
    try {
      script = join(dirname(createRequire(import.meta.url).resolve("@ptengine/lp-editor-core/golden-manifest.json")), "verify.mjs");
    } catch (e) {
      return resolve({ ok: false, output: e instanceof Error ? e.message : String(e) });
    }
    execFile(process.execPath, [script], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim().slice(-4000);
      resolve({ ok: !err, output });
    });
  });
}

/** golden 自检结果（第一次调用时跑，之后复用） */
export function goldenStatus(): Promise<GoldenStatus> {
  if (override) return Promise.resolve(override);
  golden ??= runGolden().then((r) => {
    if (!r.ok) console.warn("[landing-pages] lp-editor-core golden 自检不一致，落地页 AI 编辑与编译已停用：\n" + r.output);
    return r;
  });
  return golden;
}

/** 落地页 AI 编辑、编译前调用：golden 不一致时 503 */
export async function requireGolden(): Promise<void> {
  const g = await goldenStatus();
  if (!g.ok) fail(503, "落地页引擎自检没通过，暂时不能 AI 编辑或生成成品，请联系平台管理员", undefined, { code: "lp_core_mismatch" });
}

/** 测试用：指定自检结果（null 恢复真实结果） */
export function _setGoldenForTests(s: GoldenStatus | null): void {
  override = s;
}
