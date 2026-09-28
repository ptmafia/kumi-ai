/** 只接受最近一次请求结果的闸门：切换工作空间后，旧请求晚到的响应会被丢弃。 */
export function createLatestGate() {
  let seq = 0;
  return {
    begin: () => ++seq,
    isLatest: (token: number) => token === seq,
  };
}
