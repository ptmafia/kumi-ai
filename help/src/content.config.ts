import { defineCollection, z } from "astro:content";
import { docsLoader, i18nLoader } from "@astrojs/starlight/loaders";
import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";

// 文章的元数据（PLAN-v2 §4.1；写作规范见 WRITING.md）。capabilities 由覆盖检查（scripts/check-coverage.mjs）
// 对照 help/coverage.yaml 校验；philosophy 在文末渲染「相关理念」；verified 写「日期@提交」。
const PHILOSOPHY = [
  "everything-is-an-asset",
  "say-it",
  "you-decide",
  "shared-understanding",
  "traceable-numbers",
  "one-gate",
  "answer-first",
  "proactive",
  "assets-as-context",
  "your-permissions",
  "same-kumi-everywhere",
] as const;

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({
      extend: z.object({
        type: z.enum(["philosophy", "concept", "how-to", "scenario", "reference", "troubleshooting", "recipe"]).optional(),
        audience: z.enum(["human", "agent", "both"]).optional(),
        assets: z
          .array(z.enum(["conversation", "file", "ontology", "automation", "connection", "app", "skill", "agent", "memory", "layout", "model"]))
          .optional(),
        capabilities: z.array(z.string().regex(/^[A-Z]\d\d$/)).optional(),
        philosophy: z.array(z.enum(PHILOSOPHY)).optional(),
        roles: z.array(z.enum(["owner", "editor", "member", "viewer"])).optional(),
        plans: z.array(z.enum(["free", "starter", "pro", "enterprise"])).optional(),
        verified: z.union([z.string(), z.date().transform((d) => d.toISOString().slice(0, 10))]).optional(),
      }),
    }),
  }),
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
};
