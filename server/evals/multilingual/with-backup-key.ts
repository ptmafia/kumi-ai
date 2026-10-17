// 给评估脚本一把 OpenRouter Key：从 3008 库的只读副本里，用服务端自己的 decrypt 在进程内解出（不打印、不落盘、不进子进程参数），
// 放进本进程的 OPENROUTER_API_KEY 后在同一进程里跑目标脚本。不读 .env、不碰 3008。
// 准备副本（用完删掉整个目录）：
//   mkdir -p /tmp/ml-key/data && sqlite3 -readonly <3008>/data/kumi.sqlite ".backup '/tmp/ml-key/data/kumi.sqlite'" && cp <3008>/data/.encryption-key /tmp/ml-key/data/
// 用法：DATA_DIR=/tmp/ml-key/data npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/run-decide.ts --variant jev
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dir = process.env.DATA_DIR;
if (!dir) throw new Error("DATA_DIR 要指向 3008 库只读副本所在的临时目录（含 kumi.sqlite 与 .encryption-key）");
const target = process.argv[2];
if (!target) throw new Error("用法：with-backup-key.ts <脚本> [参数…]");
delete process.env.KUMI_ENCRYPTION_KEY;
const { decrypt } = await import("../../store.ts");
const db = new DatabaseSync(join(dir, "kumi.sqlite"), { readOnly: true });
const rows = db.prepare("select config, secret from asset_providers where secret is not null").all() as { config: string; secret: string }[];
db.close();
let key = "";
// 评估用过的那条连接（deepseek-flash）优先，其余 OpenRouter 连接按顺序
const ordered = rows.map((r) => ({ c: JSON.parse(r.config) as { protocol?: string; model?: string }, s: r.secret })).filter((r) => r.c.protocol === "openrouter").sort((a, b) => Number(b.c.model === "~deepseek/deepseek-flash-latest") - Number(a.c.model === "~deepseek/deepseek-flash-latest"));
for (const r of ordered) {
  try {
    key = decrypt(r.s) ?? "";
  } catch {
    key = ""; // 换过主密钥的旧连接
  }
  if (key) break;
}
if (!key) throw new Error("副本里没有能解开的 OpenRouter 连接");
process.env.OPENROUTER_API_KEY = key;
const script = resolve(target);
process.argv.splice(1, 2, script);
await import(pathToFileURL(script).href);
