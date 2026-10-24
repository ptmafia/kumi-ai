import type { Resource, SkillConfig } from "../../../../shared/types";
import type { Pill } from "@/components/ResourceRow";
import { t } from "@/lib/i18n";
import { skillDescription, skillDisplayName } from "./builtin";
import { declaredEnvOf } from "../../../../shared/skill-env";
import { isSkillScriptPath } from "../../../../shared/skill-scripts";

/** 上传前就告诉用户的服务端限制（server/skills.ts，spec §10.3「服务端的限制条件在上传前就提示给用户」）。 */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const UPLOAD_LIMITS = [
  t("SKILL.md 或 ZIP，上传文件最大 4 MB"),
  t("解压后单个文件不超过 1 MB，整个技能包不超过 8 MB，最多 80 个文件"),
  t("必须恰好有一个 SKILL.md（不超过 120 KB、UTF-8 编码），以 YAML frontmatter 开头"),
  t("ZIP 里的目录名要与 frontmatter 的 name 一致；name 为 1–64 位小写字母、数字和连字符，description 为 1–1024 字"),
  t("同名技能不能覆盖：先在使用它的 Agent 里解除绑定，删除旧技能，再重新上传"),
];

/** 前端预检（基线 §4）：只收 .md / .zip，不超过 4 MB。通过时返回 null。 */
export function checkSkillFile(file: { name: string; size: number }): string | null {
  if (!/\.(md|zip)$/i.test(file.name)) return t("只能上传 SKILL.md（.md）或 ZIP 技能包（.zip）");
  if (file.size > MAX_UPLOAD_BYTES) return t("上传文件不能超过 4 MB");
  if (file.size === 0) return t("文件是空的");
  return null;
}

/** 按 8192 字节一块转 base64（与旧 Resources.tsx 相同，避免 String.fromCharCode(...大数组) 爆栈）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export type SkillFile = SkillConfig["files"][number];

/** 文件列表：SKILL.md 排第一，其余按路径排序（目录内的文件跟着目录走）。 */
export function sortedFiles(files: SkillFile[]): SkillFile[] {
  return [...files].sort((a, b) => (a.path === "SKILL.md" ? -1 : b.path === "SKILL.md" ? 1 : a.path.localeCompare(b.path)));
}

/**
 * 预览方式：文本读内容；图片显示"图片文件，下载后查看"（spec §10.3）；其他二进制文件不去读——服务端会把字节按 UTF-8
 * 解出来，得到一堆乱码（server/api.ts 的 /skills/:id/content，裁定 M3-14）。
 */
export function fileKind(file: Pick<SkillFile, "type">): "text" | "image" | "binary" {
  if (file.type.startsWith("image/")) return "image";
  return file.type === "text/plain" ? "text" : "binary";
}

export const baseName = (path: string) => path.split("/").pop() || path;
export const hasScripts = (files: SkillFile[]) => files.some((f) => isSkillScriptPath(f.path));

export function skillPills(skill: Resource<SkillConfig>): Pill[] {
  return [
    { tone: "neutral", icon: null, label: `v${skill.data.version}`, mono: true },
    { tone: "neutral", icon: null, label: skill.data.files.length === 1 ? t("1 个文件") : t("{n} 个文件", { n: skill.data.files.length }) },
    ...(hasScripts(skill.data.files) ? [{ tone: "warn" as const, icon: "alert" as const, label: t("含脚本") }] : []),
    // 脚本要用的环境变量（metadata.env）：在详情的「环境变量」页填
    ...(declaredEnvOf(skill).length ? [{ tone: "neutral" as const, icon: null, label: t("需要环境变量") }] : []),
  ];
}

export function filterSkills(list: Resource[], query: string): Resource[] {
  const q = query.trim().toLowerCase();
  // 标识、显示名、界面上的说明都能搜（内置技能显示的是本地化名字，走查 K-21）
  return q ? list.filter((r) => `${r.name} ${skillDisplayName(r)} ${skillDescription(r)}`.toLowerCase().includes(q)) : list;
}
