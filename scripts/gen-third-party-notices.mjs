#!/usr/bin/env node
// 重新生成 THIRD_PARTY_NOTICES.txt：从 package.json 的 dependencies 与 devDependencies 出发，按 Node 的解析规则在已安装的
// node_modules 里走一遍传递依赖（dependencies、optionalDependencies、非可选且已安装的 peerDependencies），每个包取
// package.json 的 license 字段与包目录下的 LICENSE / LICENCE / COPYING / NOTICE 文件原文。仓库里自己的包（file: 依赖，
// 真实路径不在 node_modules 里）不收。npm 包以外的第三方内容（复制进仓库的组件、测试向量、字体轮廓）手写在
// scripts/third-party-notices/extra.txt，原样拼在最前面。
//
// 用法：先按锁文件装好依赖（npm run setup），再 `npm run gen:notices`；依赖有增删、升级后跑一次并提交结果。
// 只收集本机已安装的包：平台专属的可选二进制包（例如 esbuild 的各平台包）只会出现当前平台的那一个。
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv.includes("--stdout") ? null : join(root, "THIRD_PARTY_NOTICES.txt");
const RULE = "=".repeat(70);
const LICENSE_FILE = /^(licen[sc]e|copying|notice)([-._].*)?$/i;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** 从 fromDir 往上找 node_modules/<name>，返回包的真实目录；没装返回 null */
function resolvePackage(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) return realpathSync(dirname(candidate));
    if (dirname(dir) === dir) return null;
  }
}

const inNodeModules = (dir) => dir.split(sep).includes("node_modules");

function licenseOf(pkg) {
  const l = pkg.license ?? pkg.licenses;
  if (!l) return "(not specified)";
  if (typeof l === "string") return l;
  if (Array.isArray(l)) return l.map((x) => (typeof x === "string" ? x : x.type)).join(" OR ");
  return l.type ?? JSON.stringify(l);
}

const rootPkg = readJson(join(root, "package.json"));
const rootDeps = { ...rootPkg.dependencies, ...rootPkg.devDependencies };
/** 仓库里自己的包（file: / link: 依赖，例如 vendor/sentry-node-noop）：pnpm 会把它装进 node_modules，按声明排除 */
const firstParty = new Set(Object.entries(rootDeps).filter(([, spec]) => /^(file|link|workspace):/.test(String(spec))).map(([name]) => name));
/** 真实目录 → { name, version, dir, pkg } */
const found = new Map();
const queue = Object.keys(rootDeps).filter((name) => !firstParty.has(name)).map((name) => ({ name, from: root, required: true }));
const missing = [];
while (queue.length) {
  const { name, from, required } = queue.shift();
  const dir = resolvePackage(name, from);
  if (!dir) {
    if (required) missing.push(`${name}（被 ${from} 依赖）`);
    continue;
  }
  if (found.has(dir)) continue;
  const pkg = readJson(join(dir, "package.json"));
  found.set(dir, { name: pkg.name ?? name, version: pkg.version ?? "", dir, pkg, own: !inNodeModules(dir) });
  for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push({ name: dep, from: dir, required: true });
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) queue.push({ name: dep, from: dir, required: false });
  const optionalPeer = pkg.peerDependenciesMeta ?? {};
  for (const dep of Object.keys(pkg.peerDependencies ?? {})) if (!optionalPeer[dep]?.optional) queue.push({ name: dep, from: dir, required: false });
}
if (missing.length) {
  console.error(`有依赖没装上（先跑 npm run setup）：\n  ${missing.join("\n  ")}`);
  process.exit(1);
}

const packages = [...found.values()]
  .filter((p) => !p.own)
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }));
// 同名同版本（pnpm 按 peer 组合装了多份）只收一次
const seen = new Set();
const sections = [];
let withoutFile = 0;
for (const p of packages) {
  const key = `${p.name}@${p.version}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const files = readdirSync(p.dir)
    .filter((f) => LICENSE_FILE.test(f) && statSync(join(p.dir, f)).isFile())
    .sort();
  const lines = [RULE, `${p.name} ${p.version}`, `License metadata: ${licenseOf(p.pkg)}`];
  if (!files.length) {
    withoutFile++;
    const author = typeof p.pkg.author === "string" ? p.pkg.author : p.pkg.author?.name;
    const repo = typeof p.pkg.repository === "string" ? p.pkg.repository : p.pkg.repository?.url;
    if (author) lines.push(`Author: ${author}`);
    if (repo) lines.push(`Repository: ${repo.replace(/^git\+/, "")}`);
    lines.push("(no license file in the package; see the license metadata above)");
  }
  for (const f of files) lines.push(f, readFileSync(join(p.dir, f), "utf8").replace(/\r\n/g, "\n").trimEnd(), "");
  sections.push(lines.join("\n") + "\n\n");
}

const extraRaw = readFileSync(join(root, "scripts", "third-party-notices", "extra.txt"), "utf8").split("\n");
let i = 0;
while (i < extraRaw.length && (extraRaw[i].startsWith("#") || extraRaw[i].trim() === "")) i++;
const extra = extraRaw.slice(i).join("\n").trimEnd();

const text = [
  "Third-party notices",
  "",
  "This distribution uses the dependencies pinned in package.json and pnpm-lock.yaml.",
  "Installed package manifests remain authoritative for their licenses.",
  "The following notices are collected from local dependency license files",
  "(generated by scripts/gen-third-party-notices.mjs; do not edit by hand).",
  "",
  extra,
  "",
  "",
  sections.join(""),
].join("\n");

if (out) {
  writeFileSync(out, text.trimEnd() + "\n");
  console.log(`THIRD_PARTY_NOTICES.txt：${seen.size} 个包（${withoutFile} 个包里没有许可文件，只记 license 字段）`);
} else process.stdout.write(text);
