// Agent 添加域名的确认卡数据（server/domains/tools.ts domain_add 的预览，前端 src/features/modules/DomainAddPreview.tsx）。
import type { DnsRecord, PtengineReg } from "./api.ts";

/**
 * host / unicode：规范化后的主机名（ascii / 显示用）；isApex：根域名（CNAME 要靠 DNS 服务商的拉平）；
 * profile：绑定的 Ptengine 档案（没绑为 null）；records：要加的两条 DNS 记录（同接入指引，服务端下发）；
 * registration：按档案的采集域名算的登记情况——covered 档案设置里已经有 domain / needs_action 要在档案设置里加上 domain / none 没绑档案。
 */
export type DomainAddPreviewData = {
  host: string;
  unicode: string;
  isApex: boolean;
  profile: { id: string; name: string } | null;
  records: DnsRecord[];
  registration: { state: PtengineReg; domain: string | null };
};
