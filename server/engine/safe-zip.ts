// 限量解压（安全审计 2026-10-16 F-1 / F-3）：服务端读 ZIP（XLSX、应用源码快照、发布的项目包…）统一走这里。
// 先只读中央目录（不解压）：条目数、单个条目与合计的解压后大小超过上限就拒绝，一个字节都不解；
// 通过以后流式解压，按实际解压出来的字节计数（目录里的大小可以造假），单个条目或合计一超就停。
// 技能包上传另有同样做法的流式限量（server/skills.ts，上限更小），不走这里。
import { Unzip, UnzipInflate, unzipSync } from "fflate";

const envInt = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : d;
};

/** 一个 ZIP 里最多多少个条目（含目录、被过滤掉的） */
export const ZIP_MAX_ENTRIES = envInt("ZIP_MAX_ENTRIES", 10_000);
/** 单个条目解压后的上限 */
export const ZIP_MAX_ENTRY_BYTES = envInt("ZIP_MAX_ENTRY_BYTES", 100 * 1024 * 1024);
/** 一个 ZIP 里要读的条目解压后合计上限 */
export const ZIP_MAX_EXPANDED_BYTES = envInt("ZIP_MAX_EXPANDED_BYTES", 200 * 1024 * 1024);

/** 超过上限或目录读不懂：调用方按「文件太大或格式异常」报给用户 */
export class ZipLimitError extends Error {
  constructor(public readonly reason: "entries" | "entry" | "total" | "format") {
    super("文件太大或格式异常");
    this.name = "ZipLimitError";
  }
}

export type ZipEntryInfo = { name: string; size: number; originalSize: number; compression: number };
export type SafeUnzipOptions = {
  /** 只解压哪些条目（不影响条目数的核对） */
  filter?: (f: ZipEntryInfo) => boolean;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
};

export function safeUnzip(bytes: Uint8Array, o: SafeUnzipOptions = {}): Record<string, Uint8Array> {
  const maxEntries = o.maxEntries ?? ZIP_MAX_ENTRIES;
  const maxEntry = o.maxEntryBytes ?? ZIP_MAX_ENTRY_BYTES;
  const maxTotal = o.maxTotalBytes ?? ZIP_MAX_EXPANDED_BYTES;
  // 第一遍：只读中央目录（filter 一律返回 false，什么都不解压），按目录里写的大小先拒掉明显超限的包
  let count = 0;
  let declared = 0;
  /** 目录里每个要读的条目写的解压后大小：第二遍实际解出来的不能比它多 */
  const sizes = new Map<string, number>();
  try {
    unzipSync(bytes, {
      filter: (f) => {
        if (++count > maxEntries) throw new ZipLimitError("entries");
        if (o.filter && !o.filter(f)) return false;
        if (f.compression !== 0 && f.compression !== 8) throw new ZipLimitError("format");
        const size = f.compression === 0 ? f.size : f.originalSize;
        if (size > maxEntry) throw new ZipLimitError("entry");
        declared += size;
        if (declared > maxTotal) throw new ZipLimitError("total");
        sizes.set(f.name, size);
        return false;
      },
    });
  } catch (e) {
    throw e instanceof ZipLimitError ? e : new ZipLimitError("format");
  }
  // 第二遍：流式解压，按**实际**解压出来的字节计数（目录里的大小可以造假），超了立即停
  const files: Record<string, Uint8Array> = {};
  let error: ZipLimitError | undefined;
  let entries = 0;
  let total = 0;
  try {
    const unzip = new Unzip((file) => {
      if (error) return;
      if (++entries > maxEntries) {
        error = new ZipLimitError("entries");
        return;
      }
      const info: ZipEntryInfo = { name: file.name, size: file.size ?? 0, originalSize: file.originalSize ?? 0, compression: file.compression };
      if (o.filter && !o.filter(info)) return;
      // 目录里没有的条目（只在本地头里出现）、压缩方式不认识：格式异常
      const limit = sizes.get(file.name);
      if (limit === undefined || (file.compression !== 0 && file.compression !== 8)) {
        error = new ZipLimitError("format");
        return;
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      file.ondata = (err, chunk, final) => {
        if (error) return;
        if (err) {
          error = new ZipLimitError("format");
          return;
        }
        size += chunk.length;
        total += chunk.length;
        // 比目录里写的多就是造假（第一遍核对的上限也就不作数了）：立即停
        if (size > limit || size > maxEntry || total > maxTotal) {
          error = new ZipLimitError(size > limit ? "format" : size > maxEntry ? "entry" : "total");
          file.terminate();
          return;
        }
        chunks.push(chunk);
        if (final) files[file.name] = join(chunks, size);
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    for (let off = 0; off < bytes.length && !error; off += CHUNK) unzip.push(bytes.subarray(off, off + CHUNK), off + CHUNK >= bytes.length);
  } catch (e) {
    throw e instanceof ZipLimitError ? e : new ZipLimitError("format");
  }
  if (error) throw error;
  return files;
}

function join(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) out.set(c, (at += c.length) - c.length);
  return out;
}

/** 流式解压每次喂进去的压缩字节数：一块最多解出约 1000 倍，超限能在这一块之后就停 */
const CHUNK = 16 * 1024;

/** 解压成 { "/路径": 内容 }，去掉目录条目（应用的构建产物、源码快照都是这个形状） */
export function safeUnzipFiles(bytes: Uint8Array, o: SafeUnzipOptions = {}): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [p, b] of Object.entries(safeUnzip(bytes, o))) if (!p.endsWith("/")) out[`/${p}`] = b;
  return out;
}
