// 稳定性矩阵的运行环境（docs/product-review/stability-baseline-0932ccb2/report.md 开头的方法）：
//   1. 3008 库只读备份（better-sqlite3 只读打开 + backup，WAL 下也读全；不可用时 sqlite3 -readonly … .backup）进 $STAB_ROOT/data，只带上解密连接密钥要用的 .encryption-key（不带实例号）；
//   2. 门槛种子 scripts/gate/seed.ts（假平台 GATE_FAKE_URL 要先起：WT=<worktree> FAKE_PORT=47311 node --import tsx scripts/stability/fake.mjs）；
//   3. 所有者在副本里换成一次性密码（只写进副本库与 $STAB_ROOT/.onetime-pw，结束后连同副本一起删掉）。
// 不读 .env、不碰 3008 进程。用法（cwd = worktree）：STAB_ROOT=/tmp/stab node --import tsx scripts/stability/setup.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const ROOT = process.env.STAB_ROOT || "/tmp/stab";
const W = process.env.STAB_W || new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const SRC = process.env.GATE_DATA_SOURCE || "/Users/nathan/Downloads/pi-agent-studio-local/data";
const WS = process.env.GATE_WORKSPACE || "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const OWNER = process.env.GATE_OWNER || "usr_69c1a0fa43d643448e239241987b2069";
const FAKE = process.env.GATE_FAKE_URL || "http://127.0.0.1:47311";
const DATA = join(ROOT, "data");

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
// WAL 模式下（3008 在跑时库旁有 -wal / -shm）用 better-sqlite3 只读打开再 backup：读得到 WAL 里还没回写的页、不改源库；装不上时退回 sqlite3 CLI
try {
  const { default: Database } = await import(join(W, "node_modules/better-sqlite3/lib/index.js"));
  const src = new Database(join(SRC, "kumi.sqlite"), { readonly: true, fileMustExist: true });
  try {
    await src.backup(join(DATA, "kumi.sqlite"));
  } finally {
    src.close();
  }
} catch (e) {
  console.error("better-sqlite3 只读备份不可用，改用 sqlite3 CLI：", e instanceof Error ? e.message : e);
  execFileSync("sqlite3", ["-readonly", join(SRC, "kumi.sqlite"), `.backup '${join(DATA, "kumi.sqlite")}'`]);
}
if (existsSync(join(SRC, ".encryption-key"))) copyFileSync(join(SRC, ".encryption-key"), join(DATA, ".encryption-key"));
// 大内容（页面正文、版本快照、本体定义、超过 64 KB 的事件 / 提交等）在对象存储里，fs 驱动是 DATA_DIR/artifacts：一并复制
if (existsSync(join(SRC, "artifacts"))) cpSync(join(SRC, "artifacts"), join(DATA, "artifacts"), { recursive: true });
console.error("副本：", DATA);

const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
const env = Object.fromEntries(SYSTEM.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const r = spawnSync(process.execPath, ["--import", "tsx", join(W, "scripts/gate/seed.ts")], {
  cwd: W,
  env: { ...env, KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", DATA_DIR: DATA, GATE_WORKSPACE: WS, GATE_OWNER: OWNER, GATE_FAKE_URL: FAKE, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" },
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
if (r.status !== 0) {
  console.error(r.stderr.slice(-4000));
  process.exit(1);
}
writeFileSync(join(ROOT, "seed.out"), r.stdout, { mode: 0o600 });

// 一次性密码：只在副本里
const pw = randomBytes(18).toString("base64url");
const salt = randomBytes(16).toString("hex");
const db = new DatabaseSync(join(DATA, "kumi.sqlite"));
try {
  db.prepare("UPDATE users SET password = ? WHERE id = ?").run(`${salt}:${scryptSync(pw, salt, 64).toString("hex")}`, OWNER);
} finally {
  db.close();
}
writeFileSync(join(ROOT, ".onetime-pw"), pw, { mode: 0o600 });
console.error("种子完成；一次性密码写在", join(ROOT, ".onetime-pw"));
