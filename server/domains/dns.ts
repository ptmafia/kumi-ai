// 域名检测用的 DNS 查询（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3、§4.3）。解析器可注入：
//   - 生产：node:dns 的 Resolver，指定公共解析器 1.1.1.1 / 8.8.8.8（绕开机房 DNS 的否定缓存：用户刚改完记录点「立即检测」不用等），
//     每次 5 秒超时、共试 2 次（同 Ptengine iam-service src/v2/domain/domain/clients/node-dns.ts）；
//   - 本地云与测试：KUMI_FAKE_DNS_FILE 指向一个 JSON（主机 → { txt, cname, a }），每次查询重新读文件，改完立即生效。
//     生产环境设置了这个变量就拒绝启动（server/config.ts），这里再拦一次。
// 查不到当成「没有这条记录」；解析器超时 / SERVFAIL / 拒绝等查询失败另记 failed，诊断时说「暂时查不到」而不是「没有设置」
// （判定以证书与域名服务的状态为准，DNS 结果只用来给出人话诊断与所有权验证）。
import { promises as dns } from "node:dns";
import { readFileSync } from "node:fs";
import { registrableDomain } from "./host.ts";
import { VERIFY_RECORD_PREFIX } from "../../shared/domains/api.ts";

export type DnsResolver = {
  resolveTxt(host: string): Promise<string[][]>;
  resolveCname(host: string): Promise<string[]>;
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
};

/**
 * 一次检测看到的记录：txt 是 _kumi-verify.<host> 与主域上同名记录的值（分段已拼接）；cname 是第一跳；a / aaaa 是 A / AAAA 记录
 * （有地址记录而没有 CNAME：可能做了拉平，或指向了别处）；failed = 有查询不是「没有记录」而是查询本身失败。
 */
export type DnsLookup = { txt: string[]; apexTxt: string[]; cname: string | null; a: string[]; aaaa: string[]; failed: boolean };

/** 「没有这条记录 / 没有这个名字」：正常结果，不算查询失败 */
const NO_RECORD = new Set(["ENODATA", "ENOTFOUND"]);

export const PUBLIC_RESOLVERS = ["1.1.1.1", "8.8.8.8"];
const TIMEOUT_MS = 5_000;
const TRIES = 2;

const norm = (h: string) => h.trim().toLowerCase().replace(/\.+$/, "");

type FakeRecords = Record<string, { txt?: (string | string[])[]; cname?: string; a?: string[]; aaaa?: string[]; servfail?: boolean }>;

/** 假 DNS 文件的解析器：主机名不分大小写、去尾点；没有的记录按 ENODATA 处理；"servfail": true 模拟这个名字查询失败 */
export function fileResolver(file: string): DnsResolver {
  const read = (host: string) => {
    const all = JSON.parse(readFileSync(file, "utf8") || "{}") as FakeRecords;
    const key = Object.keys(all).find((k) => norm(k) === norm(host));
    return key ? all[key] : undefined;
  };
  const get = <K extends "txt" | "cname" | "a" | "aaaa">(host: string, k: K) => {
    const rec = read(host);
    if (rec?.servfail) throw Object.assign(new Error(`query ESERVFAIL ${host}`), { code: "ESERVFAIL" });
    const v = rec?.[k];
    if (!v || (Array.isArray(v) && !v.length)) throw Object.assign(new Error(`query ENODATA ${host}`), { code: "ENODATA" });
    return v as NonNullable<FakeRecords[string][K]>;
  };
  return {
    async resolveTxt(host) {
      return get(host, "txt").map((v) => (Array.isArray(v) ? v : [v]));
    },
    async resolveCname(host) {
      return [get(host, "cname")];
    },
    async resolve4(host) {
      return get(host, "a");
    },
    async resolve6(host) {
      return get(host, "aaaa");
    },
  };
}

/** 添加前预估验证方式时的快速查询：在请求里同步跑，查不到就按新子域名处理（第一次检测会更正），所以短超时、只试一次 */
const QUICK_TIMEOUT_MS = 1_500;

/** 生产用的公共解析器（每次新建：不同请求之间不共享状态）；quick = 短超时只试一次 */
export function publicResolver(o: { quick?: boolean } = {}): DnsResolver {
  const r = new dns.Resolver(o.quick ? { timeout: QUICK_TIMEOUT_MS, tries: 1 } : { timeout: TIMEOUT_MS, tries: TRIES });
  r.setServers(PUBLIC_RESOLVERS);
  return r;
}

/** 当前环境的解析器：设置了 KUMI_FAKE_DNS_FILE 用文件（生产环境拒绝），否则公共解析器 */
export function dnsResolver(o: { quick?: boolean } = {}): DnsResolver {
  const file = String(process.env.KUMI_FAKE_DNS_FILE ?? "").trim();
  if (!file) return publicResolver(o);
  if (process.env.NODE_ENV === "production") throw new Error("KUMI_FAKE_DNS_FILE 只给本地云与测试用，生产环境不能设置：域名检测必须查公共 DNS");
  return fileResolver(file);
}


/**
 * 查一次检测要用的记录。TXT 同时查 _kumi-verify.<host> 与主域上的同名记录 _kumi-verify.<主域>（同 Ptengine：
 * 一个主域下多个子域名，可以只在主域上放记录）；值去掉首尾空白、按出现顺序去重。
 * txt 是主机名自己那条（_kumi-verify.<host>）的值，apexTxt 是主域上那条的值（根域名自己没有，恒为空）：
 * 主域上的记录可能属于同一主域下别的主机（别的工作空间接入了根域名、同空间的兄弟子域名），判「值不一致」只看主机名自己那条。
 */
export async function lookup(host: string, resolver: DnsResolver = dnsResolver()): Promise<DnsLookup> {
  const h = norm(host);
  const apex = registrableDomain(h);
  const names = [...new Set([`${VERIFY_RECORD_PREFIX}.${h}`, ...(apex && apex !== h ? [`${VERIFY_RECORD_PREFIX}.${apex}`] : [])])];
  let failed = false;
  const settle = <T>(p: Promise<T[]>): Promise<T[]> =>
    p.catch((e) => {
      if (!NO_RECORD.has(String(e?.code ?? ""))) failed = true;
      return [];
    });
  const [txts, cname, a, aaaa] = await Promise.all([
    Promise.all(names.map((n) => settle(resolver.resolveTxt(n)))),
    settle(resolver.resolveCname(h)),
    settle(resolver.resolve4(h)),
    settle(resolver.resolve6(h)),
  ]);
  const values = (list: string[][] | undefined) => [...new Set((list ?? []).map((chunks) => chunks.join("").trim()).filter(Boolean))];
  return { txt: values(txts[0]), apexTxt: values(txts[1]), cname: cname[0] ? norm(cname[0]) : null, a, aaaa, failed };
}
