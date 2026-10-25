// 帮助站截图 w1（scripts/help-shots-w1.mjs）的造数：在截图服务运行时、同一个数据目录上，给演示工作空间的公共本体加上
// 「目标与 KPI」「本月主推」两类背景信息（照 scripts/today-walk-setup.ts），写一条本月 ROAS 目标、一条主推记录（银灰跑鞋），
// 再清掉所有者的首页「今天」缓存，让下一次打开首页时重新做一次全量检测。
// 公共本体此时是先答后建的默认本体（Meta + Shopify），按默认本体的方式再发一版（口径状态仍是「默认口径」、平台与设置不变，
// 之后 Kumi 运行前的后台生成看到没变化就不会重发、不会把这两类冲掉）。
// 环境变量：W1_WS、W1_USER、W1_LANG（zh / en / ja）、W1_FEATURED（主推商品写法）、W1_GOAL（目标名）
const env = process.env;
const ws = env.W1_WS!;
const userId = env.W1_USER!;
const lang = (env.W1_LANG || "zh") as "zh" | "en" | "ja";
const TZ = "Asia/Shanghai";
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
const ctx = { workspaceId: ws, userId, role: "owner" as const };
const { getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { publishDefault } = await import("../server/ontology/publish.ts");
const { contextTemplateOf, contextTypeFromTemplate } = await import("../server/ontology/context/templates.ts");

const a = await getOntology(ctx as never, "core");
const d = ontologyData(a);
const basis = d.settings?.defaultBasis;
if (!d.published || !basis) throw new Error("公共本体还没按默认口径发布");
const def = structuredClone(d.published);
const has = (t: string) => def.types.some((x: { name: string }) => x.name === t);
let added = 0;
for (const id of ["goal", "monthly_featured"]) {
  if (has(id)) continue;
  def.types.push(contextTypeFromTemplate(contextTemplateOf(id)!, { locale: lang, has }));
  added++;
}
if (added) await publishDefault(ctx as never, def, { platforms: basis.platforms, expectV: d.v ?? 0 });

const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const irt = await loadInstanceRuntime(ws);
const roasMetric = (def.metrics ?? []).find((m) => "name" in m && m.name === "platform_roas");
const metricTitle = (roasMetric && "title" in roasMetric ? roasMetric.title : undefined) ?? "platform_roas";
const month = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(new Date());
const [yy, mm] = month.split("-").map(Number);
const monthEnd = `${month}-${String(new Date(Date.UTC(yy, mm, 0)).getUTCDate()).padStart(2, "0")}`;
// 两类是这次刚加的（空的）才写记录；已经有了说明这一语言跑过了，不重复写
if (added) {
  await insertObject(ctx as never, irt, "goal", { name: env.W1_GOAL!, metric: metricTitle, target_value: 2, direction: "at_least", start_date: `${month}-01`, end_date: monthEnd, source: env.W1_SOURCE ?? "" });
  await insertObject(ctx as never, irt, "monthly_featured", { product: env.W1_FEATURED!, reason: env.W1_REASON ?? "", start_date: `${month}-01`, end_date: monthEnd, source: env.W1_SOURCE ?? "" });
}

// 首页「今天」：删掉这一行，下次打开首页时重建并把全量检测排到现在
const { HomeToday } = await import("../server/db/entities.ts");
await repo(HomeToday).delete({ workspaceId: ws, userId });
await closeDb();
process.stdout.write(JSON.stringify({ ok: true, added, metricTitle }) + "\n");
process.exit(0);

export {};
