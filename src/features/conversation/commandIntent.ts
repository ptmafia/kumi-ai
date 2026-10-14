/**
 * 「执行命令」太空泛（2026-10-14 用户反馈：应用搭建里十几行一模一样的「执行命令」）：从命令认出常见的意图，
 * 步骤名写人话（安装依赖 / 构建应用 / 检查类型 / 启动预览 / 查看文件…），认不出的仍写「执行命令」。命令原文在步骤详情里。
 * 纯函数，测试直接加载。
 *
 * 一条命令里常有几段（`cd 项目 && npm install && npm run build`）：去掉 cd / 环境变量 / timeout 这类前缀，逐段认，
 * 取最能说明目的的那段（构建 > 测试 > 检查类型 > 代码规范 > 预览 > 安装依赖 > 其余），「安装依赖再构建」写「构建应用」。
 */
import { t } from "@/lib/i18n";

export type CommandIntent =
  | "build"
  | "test"
  | "typecheck"
  | "lint"
  | "preview"
  | "install"
  | "deps"
  | "script"
  | "fetch"
  | "status"
  | "stop"
  | "git"
  | "unpack"
  | "write"
  | "files"
  | "search"
  | "read"
  | "list";

/** 前面的更能说明这条命令的目的 */
const PRIORITY: CommandIntent[] = ["build", "test", "typecheck", "lint", "preview", "install", "deps", "script", "fetch", "unpack", "write", "git", "files", "stop", "status", "search", "read", "list"];

const LABEL: Record<CommandIntent, () => string> = {
  build: () => t("构建应用"),
  test: () => t("运行测试"),
  typecheck: () => t("检查类型"),
  lint: () => t("检查代码规范"),
  preview: () => t("启动预览"),
  install: () => t("安装依赖"),
  deps: () => t("查看依赖"),
  script: () => t("运行脚本"),
  fetch: () => t("访问网址"),
  status: () => t("查看运行状态"),
  stop: () => t("结束进程"),
  git: () => t("管理代码版本"),
  unpack: () => t("解压文件"),
  write: () => t("写入文件"),
  files: () => t("整理文件"),
  search: () => t("搜索代码"),
  read: () => t("查看文件内容"),
  list: () => t("查看文件列表"),
};

const PM = "(?:npm|pnpm|yarn|bun)";
const RUN = `${PM}(?:\\s+run)?`;

/** 一段命令（已去掉前缀）→ 意图 */
function segmentIntent(seg: string): CommandIntent | null {
  const s = seg.trim();
  if (!s) return null;
  // 写文件：cat > a / echo … > a / tee a / printf … > a（2>/dev/null、>&2 不算）
  if (/^(cat|echo|printf|tee)\b/.test(s) && (/(^|[^\d&>])>{1,2}\s*(?!&|\/dev\/null)[\w./~-]/.test(s) || /^tee\b/.test(s))) return "write";
  if (new RegExp(`^${PM}\\s+(install|i|ci|add)\\b`).test(s) || /^(pip3?|uv\s+pip|poetry)\s+(install|add)\b/.test(s) || new RegExp(`^${PM}$`).test(s)) return "install";
  if (new RegExp(`^${RUN}\\s+build\\b`).test(s) || /^(npx\s+)?(vite|next|nuxt|astro|webpack|rollup|esbuild|parcel)\s+build\b/.test(s) || /^(npx\s+)?(tsc|vue-tsc)\s+(-b|--build)\b/.test(s)) return "build";
  if (new RegExp(`^${RUN}\\s+(test|test:\\S+)\\b`).test(s) || new RegExp(`^${PM}\\s+t\\b`).test(s) || /^(npx\s+)?(vitest|jest|mocha|playwright\s+test|pytest)\b/.test(s) || /^node\s+(--import\s+\S+\s+)?--test\b/.test(s)) return "test";
  if (new RegExp(`^${RUN}\\s+(check|typecheck|type-check|tsc)\\b`).test(s) || /^(npx\s+)?(tsc|vue-tsc|svelte-check)\b/.test(s)) return "typecheck";
  if (new RegExp(`^${RUN}\\s+(lint|format)\\b`).test(s) || /^(npx\s+)?(eslint|prettier|biome|stylelint)\b/.test(s)) return "lint";
  if (new RegExp(`^${RUN}\\s+(dev|preview|start|serve)\\b`).test(s) || /^(npx\s+)?(vite|serve|http-server|next\s+(dev|start))(\s|$)/.test(s) || /^python3?\s+-m\s+http\.server\b/.test(s)) return "preview";
  if (new RegExp(`^${PM}\\s+(ls|list|view|info|outdated|why)\\b`).test(s) || /^pip3?\s+(list|show|freeze)\b/.test(s)) return "deps";
  if (/^(node|python3?|tsx|deno|bun|bash|sh)\s+(?!-)[\w./-]+\.(m?js|cjs|ts|py|sh)\b/.test(s) || new RegExp(`^${PM}\\s+run\\s+\\S+`).test(s) || /^npx\s+\S+/.test(s)) return "script";
  if (/^(curl|wget)\b/.test(s)) return "fetch";
  if (/^(ps|lsof|netstat|ss|top|pgrep|df|free|uptime|which|whoami|env|printenv|node\s+-v|npm\s+-v)\b/.test(s)) return "status";
  if (/^(kill|pkill|killall)\b/.test(s)) return "stop";
  if (/^git\b/.test(s)) return "git";
  if (/^(unzip|tar|gunzip|zip)\b/.test(s)) return "unpack";
  if (/^sed\s+(-[a-zA-Z]*i|--in-place)/.test(s)) return "write";
  if (/^(mkdir|cp|mv|rm|rmdir|touch|ln|chmod|chown|rsync)\b/.test(s)) return "files";
  if (/^(grep|rg|ag|egrep|fgrep)\b/.test(s)) return "search";
  if (/^(cat|head|tail|less|more|wc|jq|sed|awk|diff|file|stat|xxd|od)\b/.test(s)) return "read";
  if (/^(ls|find|tree|du|pwd|realpath)\b/.test(s)) return "list";
  return null;
}

/** 去掉不说明目的的前缀：sudo、环境变量、timeout N、nohup、npx --yes、( 子 shell */
function stripPrefix(seg: string): string {
  let s = seg.trim().replace(/^[({]\s*/, "");
  for (;;) {
    const next = s
      .replace(/^(sudo|nohup|exec|time|command)\s+/, "")
      .replace(/^timeout\s+(-\S+\s+)*\d+[smh]?\s+/, "")
      .replace(/^[A-Z_][A-Z0-9_]*=("[^"]*"|'[^']*'|\S*)\s+/, "")
      .replace(/^npx\s+(--yes|-y)\s+/, "npx ")
      .replace(new RegExp(`^${PM}\\s+(--prefix|-C|--dir|--cwd)\\s+\\S+\\s+`), (m) => m.split(/\s+/)[0] + " ");
    if (next === s) return s;
    s = next;
  }
}

/** 一条命令的意图；认不出时 null */
export function commandIntent(command: string): CommandIntent | null {
  // heredoc 的内容不参与识别（cat > a <<'EOF' … EOF 只看第一行）
  const head = command.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*$/, (m) => m.split("\n")[0]);
  const segments = head
    .split(/\n|&&|\|\||;|\|(?!\|)/)
    .map(stripPrefix)
    .filter((s) => s && !/^(cd|export|set|source|\.|true|false|echo\s+["']?-+|sleep)\b/.test(s));
  const found = new Set<CommandIntent>();
  for (const seg of segments) {
    const i = segmentIntent(seg);
    if (i) found.add(i);
  }
  // 只有 echo（打印分隔线、提示）这类：不认
  return PRIORITY.find((p) => found.has(p)) ?? null;
}

/** 执行命令那一步的步骤名：认得的写意图，认不出的「执行命令」 */
export function commandStepName(command: unknown): string {
  const i = typeof command === "string" ? commandIntent(command) : null;
  return i ? LABEL[i]() : t("执行命令");
}
