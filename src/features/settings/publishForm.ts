/** 设置 · 应用发布（Cloudflare Workers for Platforms）表单的纯函数。全部留空 = 关闭发布；令牌只写不读。 */
export type PublishForm = { accountId: string; namespace: string; urlTemplate: string; token: string };

export function validatePublishForm(f: PublishForm, o: { hasToken: boolean }): string | null {
  const a = f.accountId.trim(), n = f.namespace.trim(), t = f.urlTemplate.trim();
  if (!a && !n && !t) return null;
  if (!a || !n || !t) return "Account ID、Dispatch namespace、访问地址模板都要填（全部留空表示关闭发布）";
  if (!/^[a-f0-9]{32}$/i.test(a)) return "Account ID 是 32 位十六进制（Cloudflare 控制台右侧栏可以复制）";
  if (!/^[a-zA-Z0-9_-]+$/.test(n)) return "命名空间只含字母、数字、- 和 _";
  if (!/^https:\/\/\S+$/.test(t) || !t.includes("{name}")) return "访问地址模板要以 https:// 开头并包含 {name}，例如 https://{name}.apps.example.com/";
  if (!f.token.trim() && !o.hasToken) return "请填写 Cloudflare API 令牌";
  return null;
}

export function publishPayload(f: PublishForm): Record<string, string> {
  return {
    accountId: f.accountId.trim().toLowerCase(),
    namespace: f.namespace.trim(),
    urlTemplate: f.urlTemplate.trim(),
    ...(f.token.trim() ? { apiToken: f.token.trim() } : {}),
  };
}
