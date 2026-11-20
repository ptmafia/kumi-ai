// 对象存储的本地磁盘驱动（开发默认）：DATA_DIR/artifacts/<工作空间>/<sha>——与原来 storeAssetBytes 的布局一致，已有文件不用搬。
// 多节点生产不要用它（各节点磁盘不共享），改用 s3 驱动（docs/DEPLOY.md「对象存储」）。
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BlobDriver, BlobListItem } from "./store.ts";

export function fsDriver(root: string): BlobDriver {
  const path = (key: string) => join(root, ...key.split("/"));
  const driver: BlobDriver = {
    name: "fs",
    async put(key, bytes) {
      const target = path(key);
      await mkdir(join(target, ".."), { recursive: true, mode: 0o700 });
      // 临时文件名要带随机串：同一毫秒里并发写同样的内容时，只用 pid + 时间戳会撞名，后一个 rename 报 ENOENT
      const tmp = `${target}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
      await writeFile(tmp, bytes, { mode: 0o600 });
      await rename(tmp, target);
    },
    async get(key) {
      return readFile(path(key)).catch((e) => {
        if (e?.code === "ENOENT") return null;
        throw e;
      });
    },
    async stat(key) {
      const st = await stat(path(key)).catch(() => null);
      return st?.isFile() ? { mtimeMs: st.mtimeMs } : null;
    },
    async touch(key, bytes) {
      const t = new Date();
      // 查过之后刚被回收删掉（竞态）：重新写一份，免得提交一个已经不存在的 sha
      await utimes(path(key), t, t).catch(async (e) => {
        if (e?.code === "ENOENT") await driver.put(key, bytes);
        else throw e;
      });
    },
    async delete(key) {
      await unlink(path(key)).catch((e) => {
        if (e?.code !== "ENOENT") throw e;
      });
    },
    async *list(prefix) {
      const spaces = prefix ? [prefix.replace(/\/$/, "")] : (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => d.name);
      for (const ws of spaces) {
        for (const name of await readdir(join(root, ws)).catch(() => [] as string[])) {
          const st = await stat(join(root, ws, name)).catch(() => null);
          if (!st?.isFile()) continue;
          const item: BlobListItem = { key: `${ws}/${name}`, mtimeMs: st.mtimeMs };
          // 写到一半中断留下的临时文件：交给回收按时间删
          if (name.includes(".tmp-")) item.temp = true;
          yield item;
        }
      }
    },
    async deletePrefix(prefix) {
      await rm(path(prefix.replace(/\/$/, "")), { recursive: true, force: true });
    },
  };
  return driver;
}
