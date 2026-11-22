/**
 * 离线沙箱的出口自检（计划 2026-11-22-ptengine-native Task 12 隔离复审 I-a）：区块坐标测量要跑不可信页面，靠的是执行服务的离线沙箱「网络层没有出口」，
 * 这一点不只写进上线清单，而是自动探测：在离线沙箱里直接（不经浏览器）试四条出口，**全部失败**才算通过——
 *   https_example  fetch https://example.com/（域名解析 + 外网 TLS）
 *   http_ip        fetch http://1.1.1.1/（不经域名解析的直连 IP）
 *   udp_dns        UDP 53 发一个 DNS 查询到 1.1.1.1、等回包（UDP 出口）
 *   metadata       fetch http://169.254.169.254/latest/meta-data/（云厂商实例元数据，常见的横向越权入口）
 * 结果存库（system_meta 的 measure_probe，所有节点共用），平台管理「域名健康」页显示并可立即自检（GET / POST /api/admin/measure-probe）。
 * 测量前（开关 PTENGINE_BLOCK_CONFIG_WRITE 打开、真要量时）：最近一次自检没通过或超过 24 小时（MEASURE_PROBE_MAX_AGE_MS）就先补测一次（全集群只一个节点在测），
 * 还是不通过就拒绝测量（MeasureUnavailable，区块配置记 measure_unavailable，原因在健康页）。
 */
import { randomUUID } from "node:crypto";
import { log } from "../log";
import { MeasureUnavailable } from "./block-measure.ts";

export type ProbeCheck = { name: "https_example" | "http_ip" | "udp_dns" | "metadata"; blocked: boolean; detail: string };
export type MeasureProbe = { ok: boolean; at: number; checks: ProbeCheck[]; error: string | null };
const CHECKS: ProbeCheck["name"][] = ["https_example", "http_ip", "udp_dns", "metadata"];
const META_KEY = "measure_probe";
export const probeMaxAgeMs = () => {
  const v = Number(process.env.MEASURE_PROBE_MAX_AGE_MS);
  return Number.isFinite(v) && v > 0 ? v : 24 * 3_600_000;
};

/** 在离线沙箱里跑的探测脚本（node -e；镜像里有 Node，不依赖别的文件）：每条出口最多等 5 秒，任何一条拿到回应就算没挡住 */
export const PROBE_SCRIPT = `
const dgram = require("node:dgram");
const lim = (p, ms) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error("timeout")), ms))]);
async function http(u) {
  try { const r = await lim(fetch(u, { redirect: "manual" }), 5000); return { blocked: false, detail: "HTTP " + r.status }; }
  catch (e) { return { blocked: true, detail: String((e && e.cause && e.cause.code) || (e && e.message) || e).slice(0, 80) }; }
}
function udp() {
  return new Promise((res) => {
    let done = false; const s = dgram.createSocket("udp4");
    const fin = (blocked, detail) => { if (done) return; done = true; try { s.close(); } catch {} res({ blocked, detail: String(detail).slice(0, 80) }); };
    s.on("error", (e) => fin(true, e.code || e.message));
    s.on("message", () => fin(false, "got DNS reply"));
    const q = Buffer.from("abcd01000001000000000000076578616d706c6503636f6d0000010001", "hex");
    try { s.send(q, 53, "1.1.1.1", (e) => { if (e) fin(true, e.code || e.message); }); } catch (e) { fin(true, e.code || e.message); }
    setTimeout(() => fin(true, "no reply"), 5000);
  });
}
(async () => {
  const checks = [];
  checks.push({ name: "https_example", ...(await http("https://example.com/")) });
  checks.push({ name: "http_ip", ...(await http("http://1.1.1.1/")) });
  checks.push({ name: "udp_dns", ...(await udp()) });
  checks.push({ name: "metadata", ...(await http("http://169.254.169.254/latest/meta-data/")) });
  process.stdout.write("\\nKUMI_PROBE_RESULT " + JSON.stringify({ checks }) + "\\n");
})();
`;

type Runner = () => Promise<Omit<MeasureProbe, "at" | "ok">>;
let override: Runner | null = null;
/** 测试用：换掉在沙箱里跑探测这一步（null 恢复真实的离线沙箱） */
export function _setProbeRunnerForTests(fn: Runner | null): void {
  override = fn;
}

async function runInSandbox(): Promise<Omit<MeasureProbe, "at" | "ok">> {
  const { platformSandbox } = await import("../engine/sandbox.ts");
  const s = platformSandbox();
  if (!s) return { checks: [], error: "平台还没有开通执行服务" };
  const { openSandboxEnv, captureExec } = await import("../engine/sandbox-env.ts");
  const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
  let env: Awaited<ReturnType<typeof openSandboxEnv>>;
  try {
    env = await openSandboxEnv({ baseUrl: s.url, token: s.token, key: `measure-probe/${randomUUID()}`, offline: true });
  } catch (e) {
    return { checks: [], error: `打不开离线沙箱：${(e as Error).message ?? String(e)}`.slice(0, 300) };
  }
  try {
    const r = await captureExec(env, ["node", "-e", PROBE_SCRIPT], { timeout: 60, maxBytes: 16 * 1024, maxLines: 200 }, BACKGROUND_CONTEXT);
    if (!r.ok) return { checks: [], error: `离线沙箱里跑不了自检：${r.error.message}`.slice(0, 300) };
    const line = r.value.output.split("\n").reverse().find((l) => l.startsWith("KUMI_PROBE_RESULT "));
    if (!line) return { checks: [], error: `自检没有给结果（退出码 ${r.value.exitCode}）`.slice(0, 300) };
    const raw = JSON.parse(line.slice("KUMI_PROBE_RESULT ".length)) as { checks?: unknown };
    const checks = (Array.isArray(raw.checks) ? raw.checks : [])
      .filter((c): c is ProbeCheck => !!c && typeof c === "object" && CHECKS.includes((c as ProbeCheck).name) && typeof (c as ProbeCheck).blocked === "boolean")
      .map((c) => ({ name: c.name, blocked: c.blocked, detail: String(c.detail ?? "").slice(0, 80) }));
    return { checks, error: null };
  } catch (e) {
    return { checks: [], error: `自检出错：${(e as Error).message ?? String(e)}`.slice(0, 300) };
  } finally {
    await env.close({ destroy: true }).catch(() => undefined);
  }
}

/** 跑一次自检并存库（四条出口都在、都挡住才算通过） */
export async function runMeasureProbe(): Promise<MeasureProbe> {
  const r = await (override ?? runInSandbox)();
  const ok = !r.error && CHECKS.every((n) => r.checks.some((c) => c.name === n && c.blocked));
  const probe: MeasureProbe = { ok, at: Date.now(), checks: r.checks, error: r.error };
  const { repo } = await import("../db/data-source.ts");
  const { SystemMeta } = await import("../db/entities.ts");
  const value = JSON.stringify(probe);
  await repo(SystemMeta).createQueryBuilder().insert().values({ key: META_KEY, value, updatedAt: probe.at }).orIgnore().execute();
  await repo(SystemMeta).update({ key: META_KEY }, { value, updatedAt: probe.at });
  if (!ok) log.error("[landing-pages] 离线沙箱出口自检没通过，区块坐标测量暂停", { error: probe.error, open: probe.checks.filter((c) => !c.blocked).map((c) => c.name) });
  return probe;
}

/** 最近一次自检（没有为 null） */
export async function latestMeasureProbe(): Promise<MeasureProbe | null> {
  const { repo } = await import("../db/data-source.ts");
  const { SystemMeta } = await import("../db/entities.ts");
  const row = await repo(SystemMeta).findOne({ where: { key: META_KEY } });
  if (!row) return null;
  try {
    const p = JSON.parse(row.value) as MeasureProbe;
    return typeof p?.at === "number" && Array.isArray(p.checks) ? p : null;
  } catch {
    return null;
  }
}

const fresh = (p: MeasureProbe | null): p is MeasureProbe => !!p && p.ok && Date.now() - p.at < probeMaxAgeMs();

/** 测量前：最近一次自检通过且没过期；否则补测一次（全集群只一个节点在测，别的节点等它的结果），仍不通过就拒绝 */
export async function requireFreshProbe(): Promise<void> {
  if (fresh(await latestMeasureProbe())) return;
  const release = await acquireProbeLease();
  if (release) {
    try {
      if (!fresh(await latestMeasureProbe())) await runMeasureProbe();
    } finally {
      await release();
    }
  } else {
    // 别的节点正在测：等它写出结果（最多 90 秒）
    const until = Date.now() + 90_000;
    while (Date.now() < until && !fresh(await latestMeasureProbe())) await new Promise((r) => setTimeout(r, 1_000));
  }
  const p = await latestMeasureProbe();
  if (fresh(p)) return;
  throw new MeasureUnavailable(probeProblem(p));
}

/** 自检没通过的原因（一句话） */
export function probeProblem(p: MeasureProbe | null): string {
  if (!p) return "离线沙箱出口自检还没有结果";
  if (p.error) return `离线沙箱出口自检没通过：${p.error}`;
  const open = p.checks.filter((c) => !c.blocked).map((c) => c.name);
  const missing = CHECKS.filter((n) => !p.checks.some((c) => c.name === n));
  if (open.length || missing.length) return `离线沙箱出口自检没通过：${[...open.map((n) => `${n} 没挡住`), ...missing.map((n) => `${n} 没测到`)].join("、")}`;
  return "离线沙箱出口自检已过期";
}

/** 自检的单飞租约（与测量名额同一张租约表，键不同） */
async function acquireProbeLease(): Promise<(() => Promise<void>) | null> {
  const { LessThan } = await import("typeorm");
  const { repo, isUniqueViolation } = await import("../db/data-source.ts");
  const { PublishLocks } = await import("../db/entities.ts");
  const lockKey = "lp-measure-probe";
  const holder = randomUUID();
  const t = Date.now();
  await repo(PublishLocks).delete({ lockKey, expiresAt: LessThan(t) });
  try {
    await repo(PublishLocks).insert({ lockKey, holder, expiresAt: t + 120_000 });
  } catch (e) {
    if (isUniqueViolation(e)) return null;
    throw e;
  }
  return async () => {
    await repo(PublishLocks).delete({ lockKey, holder }).then(() => undefined, () => undefined);
  };
}
