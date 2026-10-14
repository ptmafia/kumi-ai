/**
 * 技能的显示名（一致性审查附录 A-9：界面上不露技能标识 landing-page-diagnosis）：
 *   1. SKILL.md 正文的第一个一级标题（「# 落地页诊断」）；
 *   2. 没有标题时，把标识里的连字符、下划线换成空格、首字母大写（landing-page-diagnosis → Landing page diagnosis）。
 * 内置技能另有本地化名字（src/features/connections/skills/builtin.ts），不走这里。纯函数，前后端共用。
 */
export const SKILL_TITLE_MAX = 60;

/** 正文里的第一个一级标题；没有时 null（frontmatter 在 body 之外，不会被当成标题） */
export function skillTitleFromBody(body: unknown): string | null {
  if (typeof body !== "string" || !body) return null;
  let fenced = false;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) continue;
    const m = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      const title = m[1].replace(/[*_`]/g, "").trim();
      return title ? Array.from(title).slice(0, SKILL_TITLE_MAX).join("") : null;
    }
  }
  return null;
}

/** 标识 → 可读的名字（没有标题时用） */
export function humanizeSkillName(name: string): string {
  const s = name.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : name;
}

/** 显示名：摘要里的 title（服务端从正文取）优先，否则把标识变得可读 */
export function skillTitle(s: { name: string; title?: unknown }): string {
  return typeof s.title === "string" && s.title.trim() ? s.title.trim() : humanizeSkillName(s.name);
}
