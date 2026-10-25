// 帮助站参考生成器的子进程：把四份 zod schema（本体定义、应用 manifest、系统集成、卡片）转成 JSON Schema，打印到 stdout（一个 JSON 对象）。
// 由 gen.mjs 用 `node --import ./zod-v4-hook.mjs --import tsx schemas.mjs` 启动：hook 让这些模块里的 `zod` 解析成 `zod/v4`，
// 再用 v4 的 toJSONSchema（io: "input"：写给作者看的是「你要写什么」，default 的字段不必填）。
import { toJSONSchema } from "zod/v4";

const opts = { io: "input", unrepresentable: "any", target: "draft-2020-12" };
const conv = (schema, extra = {}) => ({ ...toJSONSchema(schema, opts), ...extra });

const onto = await import("../../shared/ontology/schema.ts");
const manifest = await import("../../server/engine/apps/manifest.ts");
const integ = await import("../../server/integrations/schema.ts");
const cards = await import("../../shared/cards/schema.ts");

const ontologyDef = conv(onto.ontologyDefSchema);
delete ontologyDef.$schema;
const out = {
  ontology: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://kumi/agent/ontology.schema.json",
    title: "Kumi ontology definition export (kumi.ontology/1)",
    description:
      "The file you get from GET /ontology/:id/export and can import back as a draft. `definition` is the ontology itself (object types, links, metrics, actions …).",
    type: "object",
    required: ["format", "definition"],
    properties: {
      format: { const: "kumi.ontology/1" },
      name: { type: "string", description: "Business name of the ontology" },
      layer: { type: "string", enum: ["core", "scenario"] },
      slug: { type: "string" },
      v: { type: ["integer", "null"], description: "Published version this export came from; null for a draft" },
      definitionHash: { type: "string" },
      definition: ontologyDef,
    },
  },
  appManifest: conv(manifest.manifestSchema, {
    $id: "https://kumi/agent/app-manifest.schema.json",
    title: "Kumi app manifest (kumi-app.json)",
    "x-kumi-scopes": {
      fixed: [...manifest.KNOWN_SCOPES],
      patterns: ["agents.chat:<slot>", "integrations.call:<integration-slug>", "ontology.read:<core|scenario-slug>", "ontology.action:<action-name>"],
    },
  }),
  integration: conv(integ.integrationSchema, { $id: "https://kumi/agent/integration.schema.json", title: "Kumi integration definition" }),
  cards: conv(cards.cardSpecSchema, {
    $id: "https://kumi/agent/cards.schema.json",
    title: "Kumi interactive card (show_card)",
    "x-kumi-card-data": Object.fromEntries(
      Object.entries(cards.CARD_DATA_SCHEMAS).map(([k, s]) => {
        const j = toJSONSchema(s, opts);
        delete j.$schema;
        return [k, j];
      }),
    ),
  }),
};
process.stdout.write(JSON.stringify(out));
process.exit(0);
