// 帮助站截图 W4（scripts/help-shots-w4.mjs）的小工具：按语言生成「代言人」这一类背景信息的对象类型定义（内置模板 spokesperson），
// 打一行 JSON。不碰数据库；截图包拿它当草稿改动加进公共本体（发布前的改动对比用）。
// 环境变量：W4_LOCALE（zh / en / ja）、W4_TYPES（公共本体里已有的类型名，JSON 数组：关联到「商品」要先有这个类型）。
const { contextTemplateOf, contextTypeFromTemplate } = await import("../server/ontology/context/templates.ts");
const locale = (process.env.W4_LOCALE ?? "zh") as "zh" | "en" | "ja";
const types = new Set<string>(JSON.parse(process.env.W4_TYPES ?? "[]"));
const type = contextTypeFromTemplate(contextTemplateOf("spokesperson")!, { locale, has: (t) => types.has(t) });
process.stdout.write(JSON.stringify(type) + "\n");
process.exit(0);

export {};
