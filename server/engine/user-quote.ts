// 用户原话引证（语言无关设计 3.1「userQuote 匹配」，WP12）：工具参数里的 userQuote 必须是这个对话里用户说过的话的片段，
// 服务端用 shared/declared/quote.ts 确定性核对（与语言无关）。这里只负责给出「用户说过的话」：
//   - 这次运行开始的那条消息（tc.userText）与运行中的插话；
//   - 这个对话里最近的用户消息（durable 里给人看的那条，不含 Kumi 注入的块）；
//   - 这个对话里提问卡上的回答（选中的值与选项标题）。
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Runs } from "../db/entities.ts";
import { checkQuote } from "../../shared/declared/quote.ts";
import type { DeclaredError } from "../../shared/declared/types.ts";
import type { ToolContext } from "./tools";

type FormProps = Record<string, { oneOf?: { const?: unknown; title?: string }[]; items?: { oneOf?: { const?: unknown; title?: string }[] } }>;

/** 这个对话里用户说过的话（见文件头） */
export async function sessionUserTexts(tc: Pick<ToolContext, "ctx" | "runId" | "sessionId" | "userText">): Promise<string[]> {
  const texts: string[] = [];
  const { userTextsOfRun } = await import("./apps/session-target.ts");
  texts.push(...(await userTextsOfRun(tc).catch(() => (tc.userText ? [tc.userText] : []))));
  const { recentUserTexts } = await import("./durable/read.ts");
  texts.push(...(await recentUserTexts({ workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId }, 40).catch(() => [] as string[])));
  const runs = await repo(Runs).find({ where: { workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId }, select: { id: true } });
  if (runs.length) {
    const rows = await repo(Actions).find({ where: { workspaceId: tc.ctx.workspaceId, runId: In(runs.map((r) => r.id)), kind: "question", status: "answered" }, select: { id: true, args: true, answer: true } });
    for (const r of rows) {
      try {
        const values = (JSON.parse(r.answer || "{}") ?? {}) as Record<string, unknown>;
        const form = ((JSON.parse(r.args || "{}") as { form?: { properties?: FormProps } }).form ?? {}) as { properties?: FormProps };
        for (const [k, v] of Object.entries(values)) {
          const prop = form.properties?.[k];
          const options = prop?.oneOf ?? prop?.items?.oneOf ?? [];
          for (const c of (Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string" || typeof x === "number").map(String)) {
            texts.push(c);
            const title = options.find((o) => String(o.const) === c)?.title;
            if (title) texts.push(title);
          }
        }
      } catch {
        /* 坏数据跳过 */
      }
    }
  }
  return [...new Set(texts.filter((t) => t.trim()))];
}

/** 核对 userQuote：没写 → missing；不在用户说过的话里 → quote_not_found；通过 → null */
export async function checkUserQuote(tc: Pick<ToolContext, "ctx" | "runId" | "sessionId" | "userText">, field: string, quote: unknown): Promise<DeclaredError | null> {
  if (typeof quote !== "string" || !quote.trim()) return checkQuote(field, quote, []);
  return checkQuote(field, quote, await sessionUserTexts(tc));
}
