/**
 * 站内触达的后台任务种类（计划 2026-11-22-ptengine-native Task 29；登记在 server/index.ts）。单独一个叶子模块，service / publish / sync 互相引用时不绕圈。
 *   onsite_publish        发布 / 更新投放 / 跟着页面地址更新 / 放弃更新 / 停止（键 = 这条的资产 id；同一条的这些操作串行，server/onsite/publish.ts）
 *   onsite_sync           投放中 / 已排期的同步：状态（排期到期 Ptengine 停止、到开始时间转投放）与「在 Ptengine 里被改过」（键 = 资产 id，server/onsite/sync.ts）
 *   onsite_remote_delete  彻底删除后删 Ptengine 里 Kumi 建的记录（键 = 记录 id，server/onsite/remote-delete.ts）
 *   onsite_page_follow    页面换了地址 / 下线后当场没对齐上的，稍后再对齐一次（键 = 落地页 id，server/onsite/publish.ts followPageAddress）
 */
export const ONSITE_JOB = "onsite_publish";
export const ONSITE_SYNC_JOB = "onsite_sync";
export const ONSITE_REMOTE_DELETE_JOB = "onsite_remote_delete";
export const ONSITE_PAGE_FOLLOW_JOB = "onsite_page_follow";
