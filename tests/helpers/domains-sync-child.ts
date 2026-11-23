/**
 * tests/domains-routes.test.ts 的「另一个节点」：独立进程连同一个 pg，到约定时刻后逐页「发布」到域名
 * （同一事务里改 landing_pages + bumpRoutesRev），每页发完调 syncDomainRoutes。最后一行输出每次同步的结果（JSON 数组）。
 * 用法：node --import tsx tests/helpers/domains-sync-child.ts <domainId> '<[{id,path}]>' <开始时刻毫秒>
 */
const [domainId, pagesJson, startAt] = process.argv.slice(2);
const { initDb, closeDb, repo } = await import("../../server/db/data-source.ts");
// 实体在 initDb 时才建好：取模块对象，用的时候再读
const E = await import("../../server/db/entities.ts");
const { transaction } = await import("../../server/store");
const { bumpRoutesRev, syncDomainRoutes } = await import("../../server/domains/routes.ts");
await initDb();
const wait = Number(startAt) - Date.now();
if (wait > 0) await new Promise((r) => setTimeout(r, wait));
const out: string[] = [];
for (const p of JSON.parse(pagesJson!) as { id: string; path: string }[]) {
  await transaction(async () => {
    await repo(E.LandingPages).update({ id: p.id }, { domainId: domainId!, path: p.path, publishedVersion: 1 });
    await bumpRoutesRev(domainId!);
  });
  out.push((await syncDomainRoutes(domainId!)).status);
}
await closeDb();
console.log(JSON.stringify(out));
export {};
