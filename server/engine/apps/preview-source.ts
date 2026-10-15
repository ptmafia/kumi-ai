// 预览的源码快照（2026-10-15 稳定性 P1-2）：执行环境被回收后磁盘是空的，「重新打开预览」时 Kumi 只能凭记忆重写项目。
// preview_app 打开预览时把项目源码存一份（与发布时的源码快照同一套规则：跳过依赖 / 缓存目录、隐藏目录、构建目录，
// 去掉 .env、私钥这类可能含凭据的文件），快照 sha 写进预览凭据（HMAC 签名，只有发起人能用）；回收后 restorePreviewSource
// 把它还原到原目录，再请 Kumi 重启服务。
//
// 打包在沙箱里一条命令完成（python3 zipfile，执行环境镜像自带），再一次读回：逐个文件读会让 preview_app 多等好几秒。
// 还原也一样：写一个 zip、一条命令解开。快照是内容寻址的正文（storeAssetBytes），没有资产引用，7 天后由保留期清理
// （server/engine/retention.ts）删掉；每次 preview_app 都会刷新。
import { posix } from "node:path";
import { randomBytes } from "node:crypto";
import { unzipSync, zipSync } from "fflate";
import type { ChordContext } from "../agent-types.ts";
import type { Context } from "../../store";
import { ASSET_ZIP_MAX_FILES, PROJECT_SKIP_DIRS, PROJECT_SKIP_FILES, readStoredBytes, storeAssetBytes, storedBytesExist } from "../assets";
import { captureExec } from "../sandbox-env";
import type { SandboxEnv } from "../sandbox";
import { projectRootOf, tooBroad, withoutSecrets } from "./project";

/** 源码合计上限（不含依赖与构建目录）：超过就不存快照（不影响预览） */
const SNAPSHOT_MAX_RAW_BYTES = 30 * 1024 * 1024;
/** 打出来的 zip 上限：要经执行服务一次读回（响应上限 4 MB，base64 后约 4/3） */
const SNAPSHOT_MAX_ZIP_BYTES = 2_800_000;
const BUILD_DIRS = ["dist", "build", "out"];

const sq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

const PACK_PY = [
  "import os,sys,zipfile",
  "root,out,maxf,maxb,maxz=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4]),int(sys.argv[5])",
  "skip=set(sys.argv[6].split(',')); skipf=set(sys.argv[7].split(',')); build=set(sys.argv[8].split(','))",
  "if not os.path.isdir(root): sys.stderr.write('no such directory'); sys.exit(2)",
  "n=0; total=0",
  "with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:",
  "    for d,dirs,files in os.walk(root):",
  "        top=os.path.abspath(d)==os.path.abspath(root)",
  "        dirs[:]=[x for x in dirs if x not in skip and not x.startswith('.') and not (top and x in build) and not os.path.islink(os.path.join(d,x))]",
  "        for f in files:",
  "            p=os.path.join(d,f)",
  "            if f in skipf or os.path.islink(p) or not os.path.isfile(p): continue",
  "            n+=1; total+=os.path.getsize(p)",
  "            if n>maxf or total>maxb: sys.stderr.write('too large'); sys.exit(3)",
  "            z.write(p,os.path.relpath(p,root))",
  "if os.path.getsize(out)>maxz: sys.stderr.write('too large'); sys.exit(3)",
  "print(n)",
].join("\n");

const UNPACK_PY = [
  "import os,sys,zipfile",
  "src,dest=sys.argv[1],sys.argv[2]",
  "os.makedirs(dest,exist_ok=True)",
  "with zipfile.ZipFile(src) as z:",
  "    names=[i for i in z.infolist() if not i.is_dir()]",
  "    z.extractall(dest,names)",
  "os.remove(src)",
  "print(len(names))",
].join("\n");

/** 沙箱里的临时文件（执行服务的 tempFile；本地执行器把它放在自己的根目录下）；拿不到时退回 /tmp */
async function tempZip(env: SandboxEnv, prefix: string, context: ChordContext): Promise<string> {
  const t = await env.createTempFile({ prefix, suffix: ".zip" }, context).catch(() => undefined);
  return t?.ok ? t.value : `/tmp/${prefix}${randomBytes(6).toString("hex")}.zip`;
}

export type PreviewSnapshot = { root: string; sha: string; files: number };

/**
 * 给预览的项目存源码快照。projectDir：kumi-app.json 所在目录（应用预览），或服务所在目录（普通网页预览，构建目录取上一级）。
 * 存不了（目录太宽、太大、没有 python3、执行服务出错）返回 undefined——不影响预览。
 */
export async function snapshotPreviewSource(ctx: Context, env: SandboxEnv, projectDir: string, context: ChordContext): Promise<PreviewSnapshot | undefined> {
  const root = projectRootOf(projectDir);
  if (tooBroad(root, env.cwd)) return undefined;
  const tmp = await tempZip(env, "kumi-preview-snapshot-", context);
  try {
    const args = [root, tmp, String(ASSET_ZIP_MAX_FILES), String(SNAPSHOT_MAX_RAW_BYTES), String(SNAPSHOT_MAX_ZIP_BYTES), [...PROJECT_SKIP_DIRS].join(","), [...PROJECT_SKIP_FILES].join(","), BUILD_DIRS.join(",")];
    const r = await captureExec(env, `python3 -c ${sq(PACK_PY)} ${args.map(sq).join(" ")}`, { timeout: 60, maxBytes: 4000, maxLines: 20 }, context);
    if (!r.ok || r.value.exitCode !== 0) return undefined;
    const zip = await env.readBinaryFile(tmp, context);
    if (!zip.ok) return undefined;
    // 再过一遍凭据过滤（与发布的源码快照同一规则），重新打包后存
    const files: Record<string, Uint8Array> = {};
    for (const [p, b] of Object.entries(unzipSync(new Uint8Array(zip.value)))) if (!p.endsWith("/")) files[`/${p}`] = b;
    const kept = withoutSecrets(files);
    const count = Object.keys(kept).length;
    if (!count) return undefined;
    const sha = await storeAssetBytes(ctx, zipSync(Object.fromEntries(Object.entries(kept).map(([p, b]) => [p.slice(1), b])), { level: 6 }));
    return { root, sha, files: count };
  } catch {
    return undefined;
  } finally {
    await captureExec(env, `rm -f ${sq(tmp)}`, { timeout: 15, maxBytes: 1000, maxLines: 5 }, context).catch(() => undefined);
  }
}

export type RestoreResult = { restored: true; files: number } | { restored: false; reason: "present" | "no_snapshot" | "snapshot_missing" };

/**
 * 回收后还原：root 目录还在且不为空（项目没丢）就不动；否则把快照解到 root。快照被清掉了（超过保留期）如实返回 snapshot_missing。
 * 失败（执行服务出错、写不进去）抛 409，带人话。
 */
export async function restorePreviewSource(ctx: Context, env: SandboxEnv, snap: { root: string; sha?: string }, context: ChordContext): Promise<RestoreResult> {
  const root = posix.normalize(snap.root);
  const list = await env.listDir(root, context);
  if (list.ok && list.value.length) return { restored: false, reason: "present" };
  if (!snap.sha) return { restored: false, reason: "no_snapshot" };
  if (!storedBytesExist(ctx, snap.sha)) return { restored: false, reason: "snapshot_missing" };
  const bytes = await readStoredBytes(ctx, snap.sha);
  const tmp = await tempZip(env, "kumi-preview-restore-", context);
  const w = await env.writeFile(tmp, new Uint8Array(bytes), context);
  if (!w.ok) throw Object.assign(new Error(`写入源码快照失败：${w.error.message}`), { status: 409 });
  const r = await captureExec(env, `python3 -c ${sq(UNPACK_PY)} ${sq(tmp)} ${sq(root)}`, { timeout: 60, maxBytes: 4000, maxLines: 20 }, context);
  if (!r.ok || r.value.exitCode !== 0) throw Object.assign(new Error(`还原源码失败：${r.ok ? r.value.output.trim() : r.error.message}`), { status: 409 });
  return { restored: true, files: Number(r.value.output.trim().split("\n").pop()) || 0 };
}
