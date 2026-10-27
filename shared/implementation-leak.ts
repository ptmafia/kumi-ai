// 给用户的正文里露出的实现细节（2026-10-14 走查 P1-1、复测第 14–16 条）：工具名（compute_metric）、字段名 / 英文标识
// （store.city、marketing_initiative、按community）、公共本体的内部标识「core」、返回字段（truncated: true）、技能文件路径、端口、
// 沙箱路径（/home/user/projects）、接口大小上限（256KB）。运行保护（server/engine/loop-guard.ts）发现后补一轮「重写整段回答」。
// 宁可漏判：代码块、链接、邮箱、文件名不算；用户自己的问题里写了的词不算（用户问「compute_metric 是什么」时可以照写）。
// 纯函数，测试直接加载。

/** 常见内部工具名（这次运行没装的也认）：与 JSON 伪调用同一份（shared/tool-markup.ts） */
import { KNOWN_TOOLS } from "./tool-markup.ts";

// i18n-ignore：按回答文字认
const CORE_FIXED = /`core`|\bcore\s*v\d+\b|(公共本体|共通オントロジー|shared ontology)\s*[（(]?\s*core\b|\bcore\s*(本体|オントロジー)/i;
/**
 * 写给模型的说明、系统用语（乔布斯评审 P0-4、P1-7）：把用户叫作「用户」的指令句（「用户要看时…」「用户问的是…」）、工具参数写法（sample: "all"）、
 * 「回答里写明…」「结尾给出下一步」这类对模型的要求，和「弹确认卡」。只认确定是说明的说法（回答里谈「网站用户」「新用户」不算）。
 */
// i18n-ignore：认我们自己写给模型的中文说明原句被照抄进回答（快路：命中即确定是漏了说明、补一轮重写；没命中只是不拦，不拿来做别的决定）
export const INSTRUCTION = /用户要(?:看|的话|最新|全部)[^。！？\n]{0,12}(?:时|的话)|用户(?:问的是|说的是|没说|没指定)|(?:用|写|按)\s*sample\s*[:：=]|\bsample\s*[:：=]\s*["“]?all|\bsample\.say\b|回答里(?:用一句话说明|说明一句|必须写)|(?:回答|正文)里不要写|结尾给出下一步|正文不用再提|弹(?:出)?(?:一张)?确认卡/;
/**
 * 系统用语（本体实测 2026-10-27 P0-5）：「本体搭建模式」「数据表资产」「集成搭建」——是写给模型的说明里的叫法，
 * 用户在界面上看不到「模式」「资产」这一层，回答里出现就请模型按业务说法重写（「我来改」「数据表」「接入数据」）。只认这几个确定的词。
 * 「场景本体」是界面上现在的叫法（新建场景本体、本体页），不算
 */
// i18n-ignore：认我们自己写给模型的系统用语被照抄进回答（命中即确定，没命中只是不拦）
export const SYSTEM_TERMS = /(?:本体)?搭建模式|数据表资产|集成搭建/;
// 内部 id（I8）：前缀 + 十六进制，十六进制可以数字开头（ontology_13317d52…、artifact_8c34…）
//（至少带一个 a–f：Meta 广告账户 act_245270797688710 这类纯数字编号是用户认得的业务编号，不算）
// i18n-ignore：按回答文字认内部 id 的前缀（结构：没命中就不算外露）
export const INTERNAL_ID = /\b(?:artifact|integration|skill|ontology|session|run|act|asset|agent|app|resource|scenario|folder)_(?=[0-9]*[a-f])[0-9a-f]{12,}\b|\b[a-z]{1,12}_(?=[0-9]*[a-f])[0-9a-f]{32}\b/;
// 本体对象的内部编号（shared/ontology/ids.ts objectId：「o」+ 20 位小写 base32；真实复测 r14 日语回答「活動番号 oa3sbgdpi3wtwn5lv6vs6」）。
// 至少带一个 2–7 的数字，免得认成 21 个字母的英文词；写一半的「oa3sbg…」不认（宁可漏判）
export const OBJECT_ID = /\bo(?=[a-z]*[2-7])[a-z2-7]{20}\b/;
/** 这个词整个是内部编号（对象编号或带前缀的内部 id）：外露重写的提醒里点名，让模型改用名字（真实复测 r15 日语：笼统的提醒重写后编号还在） */
export const isInternalId = (w: string): boolean => new RegExp(`^(?:${OBJECT_ID.source}|${INTERNAL_ID.source})$`).test(w);
// i18n-ignore：按回答文字认
const FIXED: RegExp[] = [
  /\btruncated\s*[:=]\s*(true|false)\b|\b(truncated|fetchedAt|asOf|groupBy|groupByTitles|sourceErrors|answerNotes|definitionHash|sourceLabel|provenance)\b/,
  /\b256\s?KB\b/i,
  /\b(localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}\b|(端口|ポート)\s*\d{2,5}|\bport\s+\d{2,5}\b/i,
  /\/home\/user\b|\/workspace\/|\/tmp\/[\w-]+/,
  /\breferences\/[\w.-]+\.md\b|\bSKILL\.md\b|\b(ontology-builder|integration-creator|app-creator|kumi-cards|skill-creator)\b/,
  /\bkumi\.[a-z]+(\.[a-zA-Z]+)*\s*\(/,
  // 卡片的内部语法与步骤标记（稳定性反馈 I6）：$ref / $calc、[step:调用号]
  /\$(?:ref|calc)\b|\[step:[^\]\s]{0,200}\]?/,
  // 工具结果的字段说法（真实复测 r7 q9：卡片说明写「合计 4,688 件为 6 个在售配色之和（tool total）」）
  /\btool\s+(?:totals?|results?|outputs?)\b|\btopTotal\b|#\/(?:rows|total|topTotal)\b/i,
  INTERNAL_ID,
  OBJECT_ID,
  // 公共本体的内部标识：反引号里的、「core v11」、「公共本体 core」「core 本体」
  CORE_FIXED,
];
/**
 * 过程话（工作卡片里工具调用之间的那一句）另外认的技术词（2026-10-14 用户截图：「sigma 在 WebGL 下画不出来，改用 SVG 兜底」
 * 「沙箱 /tmp 里的项目目录」）：前端 / 图形 / 数据库库名、渲染技术词、文件路径、沙箱 / 容器 / 依赖安装类词。
 * 只用于过程话（命中时卡片那一行写步骤的人话标签，原话收进详情）；最终回答仍按上面的规则核对（不因提到「SVG 文件」重写回答）。
 * 宁可漏判：只认确定是技术名的词，「图表」「组件」「表格」这类普通说法不算；用户问题里写了的词不算。
 */
// i18n-ignore：按过程话文字认
const PROCESS_LIBS =
  /(?<![\w.-])(sigma(?:\.js)?|graphology|d3(?:\.js)?|three\.js|echarts|recharts|chart\.js|plotly|vega(?:-lite)?|cytoscape|vis-network|leaflet|mapbox(?:-gl)?|deck\.gl|pixi(?:\.js)?|konva|react-dom|svelte|next\.js|nuxt|vite|webpack|esbuild|tailwind(?:css)?|typescript|node\.js|nodejs|npm|pnpm|yarn|npx|pip|conda|sqlite3?|postgres(?:ql)?|mysql|duckdb|redis|mongodb|prisma|drizzle|typeorm|pandas|numpy|matplotlib|playwright|puppeteer|docker|kubernetes|git)(?![\w-])/i;
// i18n-ignore：按过程话文字认
const PROCESS_TECH = /(?<![A-Za-z])(React|Vue|Angular|Node|WebGL2?|WebGPU|SVG|Canvas|DOM|CSS|HTML|JSX|TSX|WASM|WebAssembly|stdout|stderr|stack trace|node_modules|package(?:-lock)?\.json|pnpm-lock\.yaml|tsconfig\.json|Dockerfile)(?![A-Za-z])/;
// i18n-ignore：按过程话文字认
const PROCESS_CJK = /沙箱|沙盒|容器|项目目录|源码目录|工作目录|根目录|依赖包|安装依赖|依赖安装|装依赖|重装依赖|渲染器|渲染引擎|渲染方式|降级渲染|构建产物|编译报错|环境变量|命令行|サンドボックス|コンテナ|依存関係|依存パッケージ|ディレクトリ|レンダラー|ビルド成果物|環境変数|\b(?:sandbox|container|dependencies|directory|repo(?:sitory)?|build output|env vars?)\b/i;
/** 文件路径：/tmp、/home/…、~/…、./src/…、src/App.tsx 这类（日期「10/14」、比值「ROAS/CPA」不算） */
// i18n-ignore：按过程话文字认
const PROCESS_PATH = /(?<![\w/.])(?:\/(?:tmp|home|usr|var|etc|opt|root|mnt|srv|workspace|app|src|dist|build|public)\b(?:\/[\w.-]+)*|~\/[\w.-]+(?:\/[\w.-]+)*|\.{1,2}\/[\w.-]+(?:\/[\w.-]+)*|[\w-]+(?:\/[\w.-]+)*\/[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|css|html?|vue|svelte|py|sh|ya?ml|toml|lock|sql|env)\b)|(?<![A-Za-z])tmp(?![A-Za-z])/;

/** 汉字 / 假名 / 谚文的回答里单独出现的 core（按 Unicode 文字系统认，不按语言；#95） */
const CORE_CJK = /(^|[^A-Za-z])core([^A-Za-z]|$)/i;
/**
 * 英文标识的写法：store.city、marketing_initiative、kumi.ontology.metric（文件名、域名、版本号不算）。
 * 只是候选：认定外露要它是已知的名字（#32：工具名、本体里的名字、内部命名空间 kumi.），
 * 不然「d.h.」「p.ej.」这类缩写、用户自己的活动名「summer_sale」都会被当成字段名，整段误重写。
 */
const IDENT = /(?<![\w./@-])([a-z][a-z0-9]*(?:[._][a-z][a-z0-9]*)+)(?![\w(@-]|\.(?:md|csv|xlsx?|json|png|jpe?g|pdf|tsv|txt|html?|js|ts)\b)/g;

function strip(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ");
}

/** 不用空格分词的文字系统（汉字、假名、谚文）：英文名紧贴它们出现才像是露了字段名 */
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
const isCjk = (s: string) => new RegExp(`[${CJK}]`, "u").test(s);

/**
 * 正文里露出的实现细节（去重后的原词，最多 8 个）；没有返回 []。
 * tools：这次运行能用的工具名；names：本体里的英文名（类型、属性、指标……），中文 / 日文回答里紧贴汉字出现（「按community」）才算；
 * question：用户这次的问题（里面写了的词不算）；technical：在接入数据、建应用 / 技能、接 MCP（英文标识是在建的东西本身，不查）；
 * process：这是过程话（工作卡片里的一句），另外认库名、渲染技术词、文件路径、沙箱 / 容器 / 依赖安装类词（PROCESS_*）；
 * data：这是数据的值（卡片表格的文字格、选项里的业务名）——只认确定是实现细节的（工具名、内部语法、内部 id、路径、端口），
 * 不认英文标识 / core / 本体名（「summer_sale」「Core Pro」可能就是用户的活动名、产品名）。
 */
export function implementationLeaks(text: string, o: { tools?: Iterable<string>; names?: Iterable<string>; question?: string; technical?: boolean; process?: boolean; data?: boolean; /** 这是给用户的回答或卡片：另外认照抄进来的模型说明（INSTRUCTION；记忆、自动化的文字不认——那里写「用户说的是…」是正常的） */ answer?: boolean } = {}): string[] {
  const t = strip(text ?? "");
  if (!t.trim()) return [];
  // 用户问题里写了的词不算——只算用户自己打的字：消息末尾给模型的块（引用、附件、卡片动作、点名……里的内部 id）不算「问过」
  const asked = (o.question ?? "").replace(/<(references|attachments|card_action|app_message|review_result)>[\s\S]*?(?:<\/\1>|$)/g, " ").replace(/<mention\b[^>]*>[^<]*<\/mention>/g, " ").toLowerCase();
  const out = new Set<string>();
  const add = (w: string) => {
    const k = w.trim();
    if (k && !asked.includes(k.toLowerCase())) out.add(k);
  };
  const tools = new Set([...KNOWN_TOOLS, ...[...(o.tools ?? [])].filter((x) => x.includes("_"))]);
  for (const m of t.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) if (tools.has(m[0])) add(m[0]);
  for (const r of FIXED) {
    if (o.data && r === CORE_FIXED) continue;
    const m = r.exec(t);
    if (m) add(m[0]);
  }
  // 给模型的说明被照抄进回答（乔布斯评审 P0-4：「没放进这个比较（用户要看时用全部口径重算）」）、系统用语（「弹确认卡」）
  if (o.answer) {
    const m = INSTRUCTION.exec(t);
    if (m) add(m[0]);
    const g = new RegExp(SYSTEM_TERMS.source, "g");
    for (const x of t.matchAll(g)) add(x[0]);
  }
  if (o.data) return [...out].slice(0, 8);
  if (o.process)
    for (const r of [PROCESS_LIBS, PROCESS_TECH, PROCESS_CJK, PROCESS_PATH]) {
      const g = new RegExp(r.source, r.flags.includes("g") ? r.flags : r.flags + "g");
      for (const m of t.matchAll(g)) add(m[1] ?? m[0]);
    }
  const cjk = isCjk(t);
  // 日文回答里写了中文的「公共本体 / 场景本体 / 本体」（应为「共通オントロジー」等；「本体価格」这类日文词不算）
  if (/[\u3040-\u30ff]/.test(t)) {
    const m = /公共本体|场景本体|場景本体|本体(?=[（(「」、。\s]|$|を|の|に|で|は|が|v\d)/.exec(t);
    if (m) add(m[0]);
  }
  if (cjk && CORE_CJK.test(t.replace(/[A-Za-z]+core|core[A-Za-z]+/gi, " "))) add("core");
  // 接入数据、建应用 / 技能、接 MCP 时，动作名、字段名就是用户在建的东西（「读动作 list_notes」），不算外露
  const known = new Set([...(o.names ?? [])].filter((n) => /^[a-z][a-z0-9_]{2,}$/.test(n)));
  if (!o.technical)
    for (const m of t.matchAll(IDENT)) {
      const w = m[1];
      const last = w.slice(w.lastIndexOf(".") + 1);
      if (tools.has(w) || known.has(w) || w.startsWith("kumi.") || (w.includes(".") && known.has(last))) add(w);
    }
  if (cjk) {
    const near = new RegExp(`(?<=[${CJK}])([a-z][a-z0-9_]{2,})|([a-z][a-z0-9_]{2,})(?=[${CJK}])`, "gu");
    for (const m of t.matchAll(near)) {
      const w = m[1] ?? m[2];
      if (known.has(w)) add(w);
    }
  }
  return [...out].slice(0, 8);
}
