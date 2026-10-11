/** 计费 B0 的导出桩：函数签名先定下来，让各任务可以先 import；真正的实现由对应任务替换。调用到了说明接线早于实现 */
export function notImplemented(name: string, task: string): never {
  throw new Error(`计费：${name} 还没有实现（${task}）`);
}
