// カスタムドメイン（アセット種別 domain。docs/superpowers/specs/2026-11-22-domains.md、server/domains、src/features/domains）。
const dict: Record<string, string> = {
  "kind::域名": "ドメイン",
  "域名的名称就是主机名，不能修改": "ドメインの名前はホスト名そのものなので変更できません",
};
export default dict;
