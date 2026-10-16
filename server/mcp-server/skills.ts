// Skills over MCP（设计 §6；SEP-2640 Skills 扩展 io.modelcontextprotocol/skills）：
// Kumi 编写的 6 个技能（server/mcp-server/skills/，构建时内嵌进 skills.generated.ts，固定清单、不是 dynamic）。
// 四处同时提供：Skills 扩展（skills/list、skills/get、resources/read）、普通资源（resources/list）、prompts（引用技能 URI）、
// instructions + 工具描述 + kumi_guide 工具（保底）。用户在工作空间里自建的技能不对外（设计 D5）。
import { parse as parseYaml } from "yaml";
import { MCP_SKILL_FILES } from "./skills.generated.ts";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
export const SKILL_NAMES = Object.keys(MCP_SKILL_FILES).sort();

const uriOf = (name: string, file: string) => `skill://${name}/${file}`;

/** SKILL.md 的 YAML frontmatter（原样转成 JSON 对象） */
export function frontmatterOf(text: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const v = parseYaml(m[1]) as unknown;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export type SkillEntry = { uri: string; frontmatter: Record<string, unknown>; resources: { uri: string; digest: string; size: number }[] };

export function skillEntry(name: string): SkillEntry | null {
  const files = MCP_SKILL_FILES[name];
  if (!files?.["SKILL.md"]) return null;
  return {
    uri: uriOf(name, "SKILL.md"),
    frontmatter: frontmatterOf(files["SKILL.md"].text),
    resources: Object.keys(files)
      .sort((a, b) => (a === "SKILL.md" ? -1 : b === "SKILL.md" ? 1 : a.localeCompare(b)))
      .map((f) => ({ uri: uriOf(name, f), digest: `sha256:${files[f].sha256}`, size: files[f].size })),
  };
}

export const skillEntries = (): SkillEntry[] => SKILL_NAMES.map((n) => skillEntry(n)!).filter(Boolean);

/** skill://<name>/SKILL.md → 技能名；不是本服务的技能返回 null */
export function skillOfUri(uri: string): string | null {
  const m = /^skill:\/\/([a-z0-9-]+)\/SKILL\.md$/.exec(uri);
  return m && MCP_SKILL_FILES[m[1]] ? m[1] : null;
}

/** 读一个技能文件（resources/read）：{ text, mimeType }；不认得返回 null */
export function readSkillFile(uri: string): { text: string; mimeType: string } | null {
  const m = /^skill:\/\/([a-z0-9-]+)\/(.+)$/.exec(uri);
  const f = m ? MCP_SKILL_FILES[m[1]]?.[m[2]] : undefined;
  if (!f) return null;
  return { text: f.text, mimeType: m![2].endsWith(".md") ? "text/markdown" : "text/plain" };
}

/** 资源列表里的技能文件 */
export function skillResources(): { uri: string; name: string; title?: string; description?: string; mimeType: string; size: number }[] {
  const out: { uri: string; name: string; title?: string; description?: string; mimeType: string; size: number }[] = [];
  for (const name of SKILL_NAMES) {
    const files = MCP_SKILL_FILES[name];
    for (const [file, f] of Object.entries(files)) {
      const fm = file === "SKILL.md" ? frontmatterOf(f.text) : {};
      out.push({ uri: uriOf(name, file), name: file === "SKILL.md" ? String(fm.name ?? name) : `${name}/${file}`, ...(file === "SKILL.md" && typeof fm.description === "string" ? { description: fm.description } : {}), mimeType: file.endsWith(".md") ? "text/markdown" : "text/plain", size: f.size });
    }
  }
  return out;
}

/** 技能正文（去掉 frontmatter，给 kumi_guide 用；与技能文件同文） */
export function skillMarkdown(name: string): string | null {
  const f = MCP_SKILL_FILES[name]?.["SKILL.md"];
  return f ? f.text : null;
}
