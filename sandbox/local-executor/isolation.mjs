/**
 * 本地执行器的命令隔离：用 Anthropic sandbox-runtime（@anthropic-ai/sandbox-runtime，macOS 用 sandbox-exec，Linux 用 bubblewrap）
 * 包裹每条命令。规则（docs/SANDBOX.md「本机开发」）：
 *   - 写：只能写这个会话的目录（以及 sandbox-runtime 自带的少数系统临时路径，如 /dev/null）；TMPDIR 指到会话目录下的 .tmp。
 *   - 读：屏蔽本机凭据目录（~/.ssh、~/.aws、~/.claude 等）、仓库的 .env 与 data/、执行器根目录下别的会话；其余可读（工具链要用）。
 *   - 网：经 sandbox-runtime 的代理，只放行白名单里的域名（默认常用包源与 GitHub，LOCAL_SANDBOX_ALLOWED_DOMAINS 追加）；
 *     本机回环放开（预览要在本机端口起服务、访问本机 Kumi）。
 * 不可用（平台不支持、缺依赖）时 ensureIsolation 抛错并给出安装提示；只有显式 LOCAL_EXECUTOR_UNSAFE=1 才允许无隔离运行。
 */
import { homedir, platform } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** 默认放行的出网域名：装依赖、拉代码要用的 */
export const DEFAULT_ALLOWED_DOMAINS = [
  "registry.npmjs.org",
  "*.npmjs.org",
  "registry.yarnpkg.com",
  "*.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "github.com",
  "*.github.com",
  "*.githubusercontent.com",
];

/** 默认屏蔽读取的本机凭据位置（~ 下） */
const HOME_SECRETS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".azure",
  ".kube",
  ".docker",
  ".config/gcloud",
  ".config/gh",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".claude",
  ".claude.json",
  ".codex",
  ".cloudflared",
  ".wrangler",
  ".config/.wrangler",
  "Library/Keychains",
];

const list = (v) =>
  String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** 是否显式允许无隔离运行 */
export const unsafeAllowed = (env = process.env) => env.LOCAL_EXECUTOR_UNSAFE === "1";

export const UNSAFE_WARNING =
  "警告：LOCAL_EXECUTOR_UNSAFE=1，本地执行器没有任何隔离——模型给出的命令以你的用户身份直接在本机执行，能读写你能读写的一切（包括 ~/.ssh、仓库 .env）、访问任何网络。只在你清楚风险时使用。";

/** 安装提示（按平台） */
export function installHint() {
  if (platform() === "darwin") return "macOS 自带 sandbox-exec；请确认依赖已安装（pnpm install 会装上 @anthropic-ai/sandbox-runtime）。";
  if (platform() === "linux")
    return "Linux 需要 bubblewrap、socat、ripgrep：sudo apt-get install bubblewrap socat ripgrep（或 dnf / pacman 同名包）；Ubuntu 24.04+ 还要 sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0。";
  return `当前平台（${platform()}）不支持本地隔离；请在 macOS / Linux 上开发，或用平台托管的执行服务。`;
}

let manager;
let init;

/** 初始化 sandbox-runtime（每个进程一次：代理是进程级的）。不可用时抛错，消息里带安装提示。 */
export function ensureIsolation(env = process.env) {
  init ??= (async () => {
    let mod;
    try {
      mod = await import("@anthropic-ai/sandbox-runtime");
    } catch (e) {
      throw new Error(`本地执行器需要 sandbox-runtime 做隔离，但加载失败：${e?.message || e}。${installHint()} 确实要无隔离运行时设 LOCAL_EXECUTOR_UNSAFE=1。`);
    }
    const sm = mod.SandboxManager;
    if (!sm.isSupportedPlatform()) throw new Error(`sandbox-runtime 不支持当前平台。${installHint()} 确实要无隔离运行时设 LOCAL_EXECUTOR_UNSAFE=1。`);
    const deps = sm.checkDependencies();
    if (deps.errors?.length) throw new Error(`sandbox-runtime 缺依赖：${deps.errors.join("；")}。${installHint()} 确实要无隔离运行时设 LOCAL_EXECUTOR_UNSAFE=1。`);
    await sm.initialize({
      network: {
        allowedDomains: [...DEFAULT_ALLOWED_DOMAINS, ...list(env.LOCAL_SANDBOX_ALLOWED_DOMAINS)],
        deniedDomains: [],
        allowLocalBinding: true,
      },
      filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
    });
    manager = sm;
    return { warnings: deps.warnings ?? [] };
  })();
  init.catch(() => {
    init = undefined;
  });
  return init;
}

/**
 * 一个执行器根目录的读写规则。rootDir = 执行器根（下面是各个会话），root = 本会话目录。
 * @param {{ rootDir: string; root: string; env?: Record<string, string | undefined> }} o
 */
export function filesystemPolicy(o) {
  const env = o.env ?? process.env;
  const home = homedir();
  const dataDir = resolve(env.DATA_DIR || join(process.cwd(), "data"));
  const denyRead = [
    ...HOME_SECRETS.map((p) => join(home, p)),
    // 仓库与当前目录的 .env（含 .env.local 等）、data/（数据库、主密钥、别的会话）
    ...new Set([REPO_ROOT, process.cwd()].flatMap((d) => [join(d, ".env"), join(d, ".env.*"), join(d, "data")])),
    dataDir,
    // 执行器根目录：别的会话的文件读不到（本会话目录在 allowRead 里重新放开）
    o.rootDir,
    ...list(env.LOCAL_SANDBOX_DENY_READ),
  ];
  return {
    denyRead: [...new Set(denyRead)],
    allowRead: [o.root],
    allowWrite: [o.root],
    denyWrite: [],
  };
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * 把一条命令包进沙箱，返回交给 `sh -c` 执行的字符串。command（经 bash）或 argv（直接启动程序）二选一。
 * TMPDIR 指到会话目录下的 .tmp（sandbox-runtime 默认会指到共享的系统临时目录）。
 */
export async function wrapCommand(o) {
  await ensureIsolation(o.env);
  const inner = o.argv ? o.argv.map(shq).join(" ") : o.command;
  const command = `export TMPDIR=${shq(o.tmp)}; ${inner}`;
  return manager.wrapWithSandbox(command, undefined, {
    filesystem: filesystemPolicy(o),
  });
}
