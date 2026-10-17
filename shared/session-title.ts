// 会话标题截断（日文评审 #32）：服务端的临时标题（第一条输入）与模型生成的标题共用；前端判断「名字仍是临时名」也用它。
// 超长时在词组边界（空格、标点、括号）处截断并加「…」，总长度不超过 max（含「…」）。

/** 可以在它之后断开的字符：空白与中日英标点、右括号 / 右引号 */
const BREAK_AFTER = /[\s、。，,.!！?？:：;；)）」』】〉》\]]/u;

/** 临时标题的长度上限（按字） */
export const PROVISIONAL_TITLE_MAX = 32;

export function clipTitle(text: string, max: number): string {
  const t = (text || "").replace(/\s+/g, " ").trim();
  const chars = Array.from(t);
  if (chars.length <= max) return t;
  const room = chars.slice(0, max - 1);
  // 按字截会不会切开一个英文词 / 数字：不会时（截在中日文中间）空格不算断开点，只认标点——
  // 「Regina Pro 短靴各颜色库存件数」不能在 Pro 后面的空格处截成「Regina Pro…」，把要紧的中文全丢掉（乔布斯评审 P1-10）
  const word = /[\p{L}\p{N}]/u;
  const cjk = /[぀-ヿ㐀-鿿豈-﫿]/u;
  const splitsWord = (a: string | undefined, b: string | undefined) => !!a && !!b && word.test(a) && word.test(b) && !cjk.test(a) && !cjk.test(b);
  const spaceBreaks = splitsWord(room.at(-1), chars[room.length]);
  // 在后半段里找最后一个断开点；找不到（一整段没有标点的中日文、超长单词）就按字截断
  let cut = room.length;
  for (let i = room.length - 1; i >= Math.floor(max / 2); i--) {
    if (BREAK_AFTER.test(room[i]) && (spaceBreaks || !/\s/.test(room[i]))) {
      cut = i + 1;
      break;
    }
  }
  const head = room
    .slice(0, cut)
    .join("")
    .replace(/[\s、。，,.:：;；]+$/u, "");
  return head + "…";
}

/**
 * 标题里的 Markdown 符号去掉（走查 K-41：模型把正文的「## 结论」当标题返回，侧栏就显示成「## 结论」）。
 * 只去掉确定是格式的：行首的 #、>、列表符号，成对的 ** __ * _ `，链接 [文字](地址) 留文字。行中的 #、不成对的 * 不动。
 */
export function plainTitle(text: string): string {
  return (text || "")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w_])_(?!\s)([^_]+?)_(?!\w)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

/** 「新会话」第一次运行时的临时名：第一条输入去掉 Markdown 符号、按词组边界截到 32 字 */
export const provisionalTitle = (input: string) => clipTitle(plainTitle(input), PROVISIONAL_TITLE_MAX);

/** 「创建应用」会话的标题上限（按字）：比普通临时标题（32）短，侧栏与「制作中」列表一眼看完 */
export const APP_BUILD_TITLE_MAX = 24;

/** 描述里明说的应用名：「应用名叫「X」」「名字是《X》」「app called "X"」「アプリ名は「X」」；也认不带引号的「应用名：X」 */
const Q_OPEN = "[「『“\"《]";
const Q_BODY = "([^」』”\"》\\n]{1,60})";
const Q_CLOSE = "[」』”\"》]";
const quoted = (lead: string) => new RegExp(`${lead}\\s*${Q_OPEN}${Q_BODY}${Q_CLOSE}`, "iu");
const APP_NAME_PATTERNS: RegExp[] = [
  // 应用名叫「X」、应用的名字是「X」、app name: "X"、アプリ名は「X」
  quoted("(?:应用|應用|app|application|アプリ|ツール|工具)\\s*(?:的|の)?\\s*(?:名字|名称|名稱|名前|name|名)\\s*(?:叫做|叫|是|为|為|は|：|:|is|=)?"),
  // 应用叫「X」、an app called "X"
  quoted("(?:应用|應用|app|application|アプリ|工具)\\s*(?:叫做|叫|名为|名為|called|named)"),
  // 取名「X」、命名为「X」、名前は「X」
  quoted("(?:取名|起名|命名为|命名為|名字叫|名字是|名前は)\\s*(?:为|：|:)?"),
  /「([^」\n]{1,60})」\s*という(?:名前の)?アプリ/u,
  // 不带引号：应用名：X（到标点为止）
  /(?:应用名|應用名|应用名称|应用名字|アプリ名|app name)\s*(?:叫做|叫|是|为|は)?\s*[：:]\s*([^，。,.;；\n「」]{1,40})/iu,
];

export function appNameIn(description: string): string | null {
  const head = (description || "").slice(0, 2000);
  for (const re of APP_NAME_PATTERNS) {
    const m = re.exec(head);
    const name = m?.[1]?.replace(/\s+/g, " ").trim();
    if (name) return name;
  }
  return null;
}

/**
 * 「创建应用」会话的名字：用户给了应用名（对话框里填的，或描述里明说的）就用应用名；
 * 否则是描述的短标题——第一行去掉 Markdown 符号、按词组边界截到 24 字（与普通临时标题同一套截断规则）。
 */
export function appBuildTitle(description: string, name?: string | null): string {
  const given = (name ?? "").replace(/\s+/g, " ").trim() || appNameIn(description);
  if (given) return clipTitle(given, 40);
  const first = (description || "").split("\n").find((l) => l.trim()) ?? "";
  return clipTitle(plainTitle(first), APP_BUILD_TITLE_MAX);
}

/**
 * 入口按钮放进输入框的那句预填（src/features/home/kumiBuild.ts 的 prefill，三语，与 shared/i18n/locales/{en,ja}/home.ts 一致）。
 * 搭建会话取名时去掉它：「帮我新建一个应用：团队周报收集页」→「团队周报收集页」。
 */
const BUILD_PREFILLS = [
  "帮我新建一个场景本体，用来分析",
  "帮我新建一个本体",
  "帮我新建一个应用",
  "帮我接入数据：",
  "帮我接入 MCP 服务：",
  "帮我把这套做法写成技能：",
  "Help me create a new scenario ontology to analyze",
  "Help me create a new ontology",
  "Help me create a new app",
  "Help me connect data:",
  "シナリオ別オントロジーを作成したい。分析したいのは：",
  "新しいオントロジーを作成したい",
  "新しいアプリを作成したい",
  "データを接続したい：",
];

/** 搭建请求里要做的东西：去掉入口预填与它后面的标点、空白（只有预填时为空串） */
export function buildRequestTitle(input: string): string {
  let t = (input || "").replace(/\s+/g, " ").trim();
  const hit = BUILD_PREFILLS.find((p) => t.toLowerCase().startsWith(p.toLowerCase()));
  if (hit) t = t.slice(hit.length);
  return t.replace(/^[\s:：,，。.、;；]+/u, "").trim();
}
