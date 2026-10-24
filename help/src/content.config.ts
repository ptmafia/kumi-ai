import { defineCollection, z } from "astro:content";
import { docsLoader, i18nLoader } from "@astrojs/starlight/loaders";
import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";

// 文章模板的元数据（写作规范见 WRITING.md）：读者、类型、谁能操作、最后核对日期
export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({
      extend: z.object({
        audience: z.enum(["business", "developer", "both"]).optional(),
        type: z.enum(["concept", "how-to", "reference", "tutorial"]).optional(),
        roles: z.array(z.enum(["owner", "editor", "member", "viewer"])).optional(),
        updated: z.coerce.date().optional(),
      }),
    }),
  }),
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
};
