// 稳定性副本里给已发布的当前版本补多语言叫法（等价于发布时在后台生成；只在副本 DATA_DIR 里跑）
const W = process.env.WT!;
const { initDb, repo } = await import(W + "/server/db/data-source.ts");
await initDb();
const E = await import(W + "/server/db/entities.ts");
const { generateLabels } = await import(W + "/server/ontology/name-labels.ts");
const { parseStoredDef } = await import(W + "/shared/ontology/upgrade.ts");
const ws = process.env.WS!;
const owner = process.env.OWNER!;
const ctx = { workspaceId: ws, userId: owner, role: "owner", trusted: true } as never;
const assets = await repo(E.Assets).find({ where: { workspaceId: ws, kind: "ontology" } });
for (const a of assets) {
  if (a.deletedAt || !a.locatorId) continue;
  const d = await repo(E.AssetOntologies).findOne({ where: { id: a.locatorId } });
  if (!d || !d.v) continue;
  const row = await repo(E.OntoVersions).findOne({ where: { workspaceId: ws, ontologyId: a.id, v: d.v } });
  if (!row) continue;
  const t0 = Date.now();
  const l = await generateLabels(ctx, { ontologyId: a.id, v: Number(d.v), def: parseStoredDef(row.definition), layer: d.layer === "core" ? "core" : "scenario", title: a.name });
  console.log(a.name, "v" + d.v, l ? `${Object.keys(l.items).length} 条${l.incomplete ? "（没译全）" : ""}` : "没生成", `${Math.round((Date.now() - t0) / 1000)}s`);
}
process.exit(0);
