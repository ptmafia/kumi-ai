// 域名检测用的 DNS 查询（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3、§4.3）。解析器可注入：
//   - 生产：node:dns 的 Resolver，指定公共解析器 1.1.1.1 / 8.8.8.8（绕开机房 DNS 的否定缓存：用户刚改完记录点「立即检测」不用等），
//     每次 5 秒超时、共试 2 次（同 Ptengine iam-service src/v2/domain/domain/clients/node-dns.ts）；
//   - 本地云与测试：KUMI_FAKE_DNS_FILE 指向一个 JSON（主机 → { txt, cname, a }），每次查询重新读文件，改完立即生效。
//     生产环境设置了这个变量就拒绝启动（server/config.ts），这里再拦一次。
// 查不到、解析失败都当成「没有这条记录」（判定以证书与域名服务的状态为准，DNS 结果只用来给出人话诊断与所有权验证）。
import { promises as dns } from "node:dns";
import { readFileSync } from "node:fs";
import { registrableDomain } from "./host.ts";
import { VERIFY_RECORD_PREFIX } from "../../shared/domains/api.ts";

export type DnsResolver = {
  resolveTxt(host: string): Promise<string[][]>;
  resolveCname(host: string): Promise<string[]>;
  resolve4(host: string): Promise<string[]>;
};

/** 一次检测看到的记录：txt 是 _kumi-verify.<host> 与主域上同名记录的值（分段已拼接）；cname 是第一跳；a 是 A 记录 */
export type DnsLookup = { txt: string[]; cname: string | null; a: string[] };

export const PUBLIC_RESOLVERS = ["1.1.1.1", "8.8.8.8"];
const TIMEOUT_MS = 5_000;
const TRIES = 2;

const norm = (h: string) => h.trim().toLowerCase().replace(/\.+$/, "");

type FakeRecords = Record<string, { txt?: (string | string[])[]; cname?: string; a?: string[] }>;

/** 假 DNS 文件的解析器：主机名不分大小写、去尾点；没有的记录按 ENODATA 处理 */
export function fileResolver(file: string): DnsResolver {
  const read = (host: string) => {
    const all = JSON.parse(readFileSync(file, "utf8") || "{}") as FakeRecords;
    const key = Object.keys(all).find((k) => norm(k) === norm(host));
    return key ? all[key] : undefined;
  };
  const nodata = (host: string) => Object.assign(new Error(`queryX ENODATA ${host}`), { code: "ENODATA" });
  return {
    async resolveTxt(host) {
      const r = read(host)?.txt;
      if (!r?.length) throw nodata(host);
      return r.map((v) => (Array.isArray(v) ? v : [v]));
    },
    async resolveCname(host) {
      const r = read(host)?.cname;
      if (!r) throw nodata(host);
      return [r];
    },
    async resolve4(host) {
      const r = read(host)?.a;
      if (!r?.length) throw nodata(host);
      return r;
    },
  };
}

/** 生产用的公共解析器（每次新建：不同请求之间不共享状态） */
export function publicResolver(): DnsResolver {
  const r = new dns.Resolver({ timeout: TIMEOUT_MS, tries: TRIES });
  r.setServers(PUBLIC_RESOLVERS);
  return r;
}

/** 当前环境的解析器：设置了 KUMI_FAKE_DNS_FILE 用文件（生产环境拒绝），否则公共解析器 */
export function dnsResolver(): DnsResolver {
  const file = String(process.env.KUMI_FAKE_DNS_FILE ?? "").trim();
  if (!file) return publicResolver();
  if (process.env.NODE_ENV === "production") throw new Error("KUMI_FAKE_DNS_FILE 只给本地云与测试用，生产环境不能设置：域名检测必须查公共 DNS");
  return fileResolver(file);
}

const settle = async <T>(p: Promise<T>, fallback: T): Promise<T> => p.catch(() => fallback);

/**
 * 查一次检测要用的记录。TXT 同时查 _kumi-verify.<host> 与主域上的同名记录 _kumi-verify.<主域>（同 Ptengine：
 * 一个主域下多个子域名，可以只在主域上放记录）；值去掉首尾空白、按出现顺序去重。
 */
export async function lookup(host: string, resolver: DnsResolver = dnsResolver()): Promise<DnsLookup> {
  const h = norm(host);
  const apex = registrableDomain(h);
  const names = [...new Set([`${VERIFY_RECORD_PREFIX}.${h}`, ...(apex && apex !== h ? [`${VERIFY_RECORD_PREFIX}.${apex}`] : [])])];
  const [txts, cname, a] = await Promise.all([
    Promise.all(names.map((n) => settle(resolver.resolveTxt(n), [] as string[][]))),
    settle(resolver.resolveCname(h), [] as string[]),
    settle(resolver.resolve4(h), [] as string[]),
  ]);
  const txt = [...new Set(txts.flat().map((chunks) => chunks.join("").trim()).filter(Boolean))];
  return { txt, cname: cname[0] ? norm(cname[0]) : null, a };
}
