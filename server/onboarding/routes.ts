// 对话式上手的接口（server/onboarding/service.ts）：只给登录用户（不接受 API Key）。
//   GET  /api/onboarding          自己的上手会话与走到哪一步
//   POST /api/onboarding/start    首页打开时：第一次进来就建「开始使用 Kumi」（created = true 时界面跳过去）
//   POST /api/onboarding/act      点选（只认当前这一步）
//   POST /api/onboarding/resume   输入框上方「接着做」：把当前一步再问一次
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, type Context } from "../store";
import type { Locale } from "../../shared/i18n/index.ts";
import { HATCH_THEN, ONBOARDING_STEPS, WORK_ROLES, type OnboardingAct } from "../../shared/onboarding.ts";
import { actOnboarding, onboardingView, resumeOnboarding, startOnboarding } from "./service.ts";

type Helpers = { send: (res: ServerResponse, body: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<unknown> };

const actSchema = z.union([
  z.object({ step: z.literal("role"), choice: z.literal("pick"), role: z.enum(WORK_ROLES) }).strict(),
  // 一句话说你做什么：长度在服务里按字数核（1–500 字），这里只挡离谱的
  z.object({ step: z.literal("role"), choice: z.literal("describe"), text: z.string().max(1200) }).strict(),
  z.object({ step: z.enum(ONBOARDING_STEPS), choice: z.literal("skip") }).strict(),
  z.object({ step: z.literal("hatch"), choice: z.literal("accept"), name: z.string().max(200), then: z.enum(HATCH_THEN) }).strict(),
  z.object({ step: z.literal("tune"), choice: z.literal("accept") }).strict(),
  z.object({ step: z.literal("connect"), choice: z.literal("platform"), platform: z.enum(["meta", "shopify", "ptengine", "google_ads", "ga4"]) }).strict(),
  z.object({ step: z.literal("connect"), choice: z.enum(["check", "upload", "sample", "resume", "source"]) }).strict(),
  z.object({ step: z.literal("answer"), choice: z.literal("pick"), key: z.string().min(1).max(80), value: z.string().min(1).max(200), label: z.string().max(200).optional() }).strict(),
  z.object({ step: z.literal("answer"), choice: z.literal("retry") }).strict(),
  z.object({ step: z.literal("today"), choice: z.literal("accept"), time: z.string().max(5) }).strict(),
  z.object({ step: z.literal("try"), choice: z.literal("ask"), text: z.string().min(1).max(300) }).strict(),
  z.object({ step: z.literal("invite"), choice: z.literal("done") }).strict(),
]);

export async function handleOnboardingApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, locale: Locale, h: Helpers): Promise<boolean> {
  if (parts[0] !== "onboarding") return false;
  if (ctx.apiKeyId) fail(403, "这个接口只对登录用户开放");
  if (parts.length === 1 && method === "GET") {
    h.send(res, await onboardingView(ctx));
    return true;
  }
  if (parts[1] === "start" && parts.length === 2 && method === "POST") {
    h.send(res, await startOnboarding(ctx, locale));
    return true;
  }
  if (parts[1] === "act" && parts.length === 2 && method === "POST") {
    const r = actSchema.safeParse(await h.json(req, 4 * 1024));
    if (!r.success) fail(400, "没有这个选项");
    h.send(res, await actOnboarding(ctx, r.data as OnboardingAct));
    return true;
  }
  if (parts[1] === "resume" && parts.length === 2 && method === "POST") {
    h.send(res, { state: await resumeOnboarding(ctx) });
    return true;
  }
  return false;
}
