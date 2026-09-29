/** 只放行 http(s) 地址（授权页链接这类来自服务端、要渲染成 <a href> 的地址）；其余一律返回 null。 */
export function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}
