// 给用户的正文里露出的实现细节（2026-10-14 走查 P1-1、复测第 14–16 条）：工具名（compute_metric）、字段名 / 英文标识
// （store.city、marketing_initiative、按community）、公共本体的内部标识「core」、返回字段（truncated: true）、技能文件路径、端口、
// 沙箱路径（/home/user/projects）、接口大小上限（256KB）。运行保护（server/engine/loop-guard.ts）发现后补一轮「重写整段回答」。
// 宁可漏判：代码块、链接、邮箱、文件名不算；用户自己的问题里写了的词不算（用户问「compute_metric 是什么」时可以照写）。
// 纯函数，测试直接加载。

/** 常见内部工具名（这次运行没装的也认） */
const KNOWN_TOOLS = [
  "compute_metric", "show_card", "ask_user", "get_ontology", "save_ontology", "describe_ontology", "query_objects", "resolve_entity",
  "update_build_progress", "start_build", "end_build", "load_skill", "read_skill_file", "create_scenario", "publish_ontology", "sample_source",
  "apply_platform_pack", "preview_metric", "run_ontology_checks", "save_benchmark_questions", "list_sources", "propose_type_from_data",
  "report_ontology_gap", "search_assets", "read_reference", "query_table", "start_review",
];
// i18n-ignore：按回答文字认
const FIXED: RegExp[] = [
  /\btruncated\s*[:=]\s*(true|false)\b|\b(truncated|fetchedAt|asOf|groupBy|groupByTitles|sourceErrors|answerNotes|definitionHash|sourceLabel|provenance)\b/,
  /\b256\s?KB\b/i,
  /\b(localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}\b|(端口|ポート)\s*\d{2,5}|\bport\s+\d{2,5}\b/i,
  /\/home\/user\b|\/workspace\/|\/tmp\/[\w-]+/,
  /\breferences\/[\w.-]+\.md\b|\bSKILL\.md\b|\b(ontology-builder|integration-creator|app-creator|kumi-cards|skill-creator)\b/,
  /\bkumi\.[a-z]+(\.[a-zA-Z]+)*\s*\(/,
  // 公共本体的内部标识：反引号里的、「core v11」、「公共本体 core」「core 本体」
  /`core`|\bcore\s*v\d+\b|(公共本体|共通オントロジー|shared ontology)\s*[（(]?\s*core\b|\bcore\s*(本体|オントロジー)/i,
];
/** 中文 / 日文回答里单独出现的 core */
const CORE_CJK = /(^|[^A-Za-z])core([^A-Za-z]|$)/i;
/** 字段名 / 英文标识：store.city、marketing_initiative、kumi.ontology.metric（文件名、域名、版本号不算） */
const IDENT = /(?<![\w./@-])([a-z][a-z0-9]*(?:[._][a-z][a-z0-9]*)+)(?![\w(@-]|\.(?:md|csv|xlsx?|json|png|jpe?g|pdf|tsv|txt|html?|js|ts)\b)/g;
const NOT_IDENT = /^(e\.g|i\.e|etc|utm_[a-z_]+|vs)$/i;
const DOMAIN = /\.(com|cn|jp|io|net|org|app|dev|co|ai|me|tv)$/i;

function strip(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    // 步骤标记「[step:…]」由系统处理（界面不显示），不归这里管
    .replace(/\[step:[^\]]*\]/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ");
}

const isCjk = (s: string) => /[぀-ヿ㐀-鿿]/.test(s);

/**
 * 正文里露出的实现细节（去重后的原词，最多 8 个）；没有返回 []。
 * tools：这次运行能用的工具名；names：本体里的英文名（类型、属性、指标……），中文 / 日文回答里紧贴汉字出现（「按community」）才算；
 * question：用户这次的问题（里面写了的词不算）；technical：在接入数据、建应用 / 技能、接 MCP（英文标识是在建的东西本身，不查）。
 */
export function implementationLeaks(text: string, o: { tools?: Iterable<string>; names?: Iterable<string>; question?: string; technical?: boolean } = {}): string[] {
  const t = strip(text ?? "");
  if (!t.trim()) return [];
  const asked = (o.question ?? "").toLowerCase();
  const out = new Set<string>();
  const add = (w: string) => {
    const k = w.trim();
    if (k && !asked.includes(k.toLowerCase())) out.add(k);
  };
  const tools = new Set([...KNOWN_TOOLS, ...[...(o.tools ?? [])].filter((x) => x.includes("_"))]);
  for (const m of t.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) if (tools.has(m[0])) add(m[0]);
  for (const r of FIXED) {
    const m = r.exec(t);
    if (m) add(m[0]);
  }
  const cjk = isCjk(t);
  // 日文回答里写了中文的「公共本体 / 场景本体 / 本体」（应为「共通オントロジー」等；「本体価格」这类日文词不算）
  if (/[\u3040-\u30ff]/.test(t)) {
    const m = /公共本体|场景本体|場景本体|本体(?=[（(「」、。\s]|$|を|の|に|で|は|が|v\d)/.exec(t);
    if (m) add(m[0]);
  }
  if (cjk && CORE_CJK.test(t.replace(/[A-Za-z]+core|core[A-Za-z]+/gi, " "))) add("core");
  // 接入数据、建应用 / 技能、接 MCP 时，动作名、字段名就是用户在建的东西（「读动作 list_notes」），不算外露
  if (!o.technical) for (const m of t.matchAll(IDENT)) {
    const w = m[1];
    if (NOT_IDENT.test(w) || DOMAIN.test(w) || /^\d/.test(w)) continue;
    add(w);
  }
  if (cjk) {
    const names = new Set([...(o.names ?? [])].filter((n) => /^[a-z][a-z0-9_]{2,}$/.test(n)));
    for (const m of t.matchAll(/(?<=[぀-ヿ㐀-鿿])([a-z][a-z0-9_]{2,})|([a-z][a-z0-9_]{2,})(?=[぀-ヿ㐀-鿿])/g)) {
      const w = m[1] ?? m[2];
      if (names.has(w)) add(w);
    }
  }
  return [...out].slice(0, 8);
}
