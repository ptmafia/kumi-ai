// 排名正文的先后和名次对不上（真实复测 r14：日语「最差 3 个」卡片是 0.29、0.29、0.42，正文把 0.42 写成第 1 个）。
// compute_metric 排了名（ranking）时，正文里按出现先后数到的对象和 rows 的名次相反就重写。只按对象名（结果里的原文）认，
// 与回答的语言无关；名字认不全、同名分不开、几个数并列时不判断（宁可漏判）。纯函数，测试直接加载。

/** 一次排名结果：rows 的顺序就是名次（rank 1 在前） */
export type RankedRows = { metric: string; rows: { title: string; value: number }[] };

/** 名字末尾服务端加的区分后缀（「（同名 · 第 3 个）」「（日预算 150）」「（投放中）」）：模型常把它翻译或改写，按去掉后缀的名字认 */
export function baseTitle(title: string): string {
  const t = title.trim();
  // 中日界面全角括号、英文界面半角「 (…)」（server/ontology/metrics.ts 按界面语言加）
  const at = t.endsWith("）") ? t.lastIndexOf("（") : t.endsWith(")") ? t.lastIndexOf(" (") : -1;
  return at > 0 ? t.slice(0, at).trim() : t;
}

/** 两个数在回答里看起来一样（保留 3 位有效数字相同）：并列的几个谁先谁后都对 */
const tie = (a: number, b: number) => Number(a.toPrecision(3)) === Number(b.toPrecision(3));

/** 一次排名结果（compute_metric 的结果）里排好名的行；没排名、不到 2 行返回 null */
export function rankedRowsOf(result: unknown): RankedRows | null {
  const r = result as { ranking?: unknown; rows?: unknown; metric?: { title?: unknown; name?: unknown } } | null;
  if (!r || typeof r !== "object" || !r.ranking || !Array.isArray(r.rows)) return null;
  const rows: { title: string; value: number }[] = [];
  for (const row of r.rows as { group?: Record<string, unknown>; value?: unknown }[]) {
    const g = row?.group && typeof row.group === "object" ? Object.values(row.group) : [];
    if (g.length !== 1 || typeof row.value !== "number" || !Number.isFinite(row.value)) return null;
    const v = g[0] as { title?: unknown } | string;
    const title = typeof v === "string" ? v : typeof v?.title === "string" ? v.title : "";
    if (!title) return null;
    rows.push({ title, value: row.value });
  }
  if (rows.length < 2) return null;
  return { metric: String(r.metric?.title ?? r.metric?.name ?? ""), rows };
}

/**
 * 正文里排名对象的先后和名次对不上：返回结果里的名次顺序（提醒里照着写）；对得上、认不全或没法判断返回 null。
 * 只看每个对象名第一次出现的位置；去掉后缀后的名字有重复、互相包含（「【zt】【大组】」与「【zt】【大组】【再营销】」）时不判断。
 */
export function rankOrderMismatch(text: string, ranked: readonly RankedRows[]): string[] | null {
  for (const r of ranked) {
    const bases = r.rows.map((x) => baseTitle(x.title));
    if (bases.some((b) => b.length < 2)) continue;
    if (bases.some((b, i) => bases.some((o, j) => i !== j && o.includes(b)))) continue;
    const seen = r.rows.map((x, i) => ({ i, at: text.indexOf(bases[i]), value: x.value })).filter((x) => x.at >= 0);
    if (seen.length < 2) continue;
    seen.sort((a, b) => a.at - b.at);
    for (let k = 1; k < seen.length; k++) {
      const [a, b] = [seen[k - 1], seen[k]];
      if (a.i > b.i && !tie(a.value, b.value)) return r.rows.map((x) => x.title);
    }
  }
  return null;
}
