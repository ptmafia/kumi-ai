// 必须是每个评估脚本的第一个 import：server/store.ts 在加载时就读主密钥、建 DATA_DIR。
// 主密钥从 3008 的 data/.encryption-key 只读读入进程环境（不落盘、不打印），DATA_DIR 指向库副本所在的临时目录——
// 否则别的模块先加载 store.ts 时会在当前目录新建 ./data 和一把随机密钥。
import { readFileSync } from "node:fs";

process.env.DATA_DIR = process.env.DATA_DIR || "/tmp/jev-eval";
if (!process.env.KUMI_ENCRYPTION_KEY) process.env.KUMI_ENCRYPTION_KEY = readFileSync(process.env.JEV_KEYFILE || "/Users/nathan/Downloads/pi-agent-studio-local/data/.encryption-key").toString("base64");
