// 应用 manifest（项目根目录的 studio-app.json，spec 2026-10-06 §2.4）：应用的名称、Agent 插槽与申请的权限。
// 发布时校验并存进应用资产；授权页、能力调用的权限检查都以它为准。
import { z } from "zod";
import { fail } from "../../store";

/** 能力清单里不带参数的权限（agents.chat 带插槽参数，单独处理）。 */
export const KNOWN_SCOPES = ["user.read", "data.user", "data.shared", "assets.read", "assets.write"] as const;
const AGENT_SCOPE = /^agents\.chat:([a-z][a-z0-9_-]{0,31})$/;
const SLOT = /^[a-z][a-z0-9_-]{0,31}$/;

export type AppManifest = {
  manifestVersion: 1;
  name: string;
  description: string;
  icon?: string;
  entry: string;
  agents: Record<string, { description: string }>;
  permissions: string[];
  tools: unknown[];
  network: string[];
  backend: null;
};

const schema = z
  .object({
    manifestVersion: z.literal(1, { message: "manifestVersion 只能是 1" }),
    name: z.string().trim().min(1, "name 不能为空").max(60),
    description: z.string().max(300).default(""),
    icon: z
      .string()
      .max(200)
      .regex(/^[^/\\][^\\]*$/, "icon 是发布目录里的相对路径，例如 icon.svg")
      .optional(),
    // 入口是应用自己目录里的路径：不能有反斜杠、// 或 ..（否则 new URL 会解析到别的主机或别的应用）
    entry: z
      .string()
      .max(200)
      .regex(/^\/(?!\/)[^\\]*$/, "entry 要以 / 开头，例如 /")
      .refine((v) => !v.split(/[/?#]/).includes(".."), "entry 不能包含 ..")
      .default("/"),
    agents: z.record(z.string(), z.object({ description: z.string().max(200).default("") }).strict()).default({}),
    permissions: z.array(z.string().max(100)).max(50).default([]),
    tools: z.array(z.unknown()).max(0, "应用工具在后续版本开放，tools 先留空").default([]),
    network: z.array(z.string()).max(0, "network（出网白名单）随应用工具开放，先留空").default([]),
    backend: z.null({ message: "暂不支持应用后端，backend 先填 null" }).default(null),
  })
  .strict();

/** 校验 manifest；不合法抛 400，消息写明原因。 */
export function parseManifest(raw: unknown): AppManifest {
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "backend" in raw && (raw as { backend: unknown }).backend != null)
    fail(400, "studio-app.json 不合法：暂不支持应用后端，backend 先填 null");
  const r = schema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    const where = i.path.length ? `${i.path.join(".")}：` : "";
    const msg = i.code === "unrecognized_keys" ? `不认识的字段 ${(i as { keys: string[] }).keys.join("、")}` : i.message;
    fail(400, `studio-app.json 不合法：${where}${msg}`);
  }
  const m = r.data as AppManifest;
  for (const slot of Object.keys(m.agents)) if (!SLOT.test(slot)) fail(400, `studio-app.json 不合法：插槽名「${slot}」只能用小写字母开头的字母、数字、- 和 _`);
  const permissions = [...new Set(m.permissions)];
  for (const p of permissions) {
    const slot = agentSlotOf(p);
    if (slot !== undefined) {
      if (!m.agents[slot]) fail(400, `studio-app.json 不合法：权限 ${p} 用到的插槽「${slot}」没有在 agents 里声明`);
    } else if (!(KNOWN_SCOPES as readonly string[]).includes(p)) fail(400, `studio-app.json 不合法：未知权限 ${p}`);
  }
  return { ...m, permissions };
}

/** 没有 studio-app.json 的站点：纯展示应用，不申请任何权限。 */
export function defaultManifest(name: string, description = ""): AppManifest {
  return parseManifest({ manifestVersion: 1, name: name.slice(0, 60) || "应用", description: description.slice(0, 300) });
}

/** agents.chat:<插槽> → 插槽名；别的权限 → undefined。 */
export function agentSlotOf(scope: string): string | undefined {
  return AGENT_SCOPE.exec(scope)?.[1];
}

const LABELS: Record<(typeof KNOWN_SCOPES)[number], string> = {
  "user.read": "读取你的名字与所在工作空间",
  "data.user": "保存只属于你的应用数据",
  "data.shared": "保存本空间所有使用者共享的应用数据",
  "assets.read": "读取本空间的资产",
  "assets.write": "把结果保存成新资产",
};

/** 授权页与审计里用的中文说明。 */
export function scopeLabel(scope: string, m: Pick<AppManifest, "agents">): string {
  const slot = agentSlotOf(scope);
  if (slot !== undefined) return `以你的身份调用 Agent（${m.agents[slot]?.description || slot}）`;
  return LABELS[scope as keyof typeof LABELS] ?? scope;
}
