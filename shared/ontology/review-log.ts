/**
 * 评审记录（「待处理」空了也查得到谁在什么时候认可了哪些改动）：前后端共用的类型。
 * 不另起存储：每次评审写一条审计 ontology.review（detail 带 changes / at / via / sessionId / reviewId），
 * 发布时把这一版用到的评审结论记进发布审计（detail.reviewed），版本与评审按「变更 id + 评审时间」对上。
 * 服务端读法见 server/ontology/review-log.ts。
 */
import type { ChangeKind, ChangeOp } from "./types.ts";
import type { ChangeSection } from "./changes.ts";

/** 怎么评审的：在确认卡上确认（搭建模式里能发布的人）、评审单、在本体页直接通过 / 退回 */
export type ReviewVia = "confirmed" | "review" | "direct";

/** 评审记录里的一条改动（业务名；title 是用户内容，owner 是所属类型的标题） */
export type ReviewLogItem = { id: string; op: ChangeOp["op"]; kind: ChangeKind; section: ChangeSection; name: string; type?: string; title: string; owner?: string };

export type ReviewLogEntry = {
  id: string;
  at: number;
  /** 旧记录（补记来源之前）可能没写结论：null */
  verdict: "approve" | "reject" | null;
  via: ReviewVia;
  /** 谁：确认卡 / 本页是操作的人；评审单是提交了结论的评审人 */
  by: string[];
  /** 确认卡所在的会话：只给能打开它的人 */
  sessionId?: string;
  sessionOpen?: boolean;
  reviewId?: string;
  comment?: string;
  /** 改了什么；旧记录没记具体条目时是空的，count 仍是条数 */
  items: ReviewLogItem[];
  count: number;
  /** 在哪个版本发布（还没发布 / 被退回：null） */
  v: number | null;
};

/** 版本历史里的一行：这一版里的改动由谁评审 / 确认（同一种方式、同一批人合成一项） */
export type VersionReview = { via: ReviewVia; verdict: "approve"; by: string[]; items: number; sessionId?: string; reviewId?: string };

/** 发布审计 detail.reviewed 里的一条（这一版用到的评审结论） */
export type PublishedReview = { id: string; at: number; by: string; verdict: "approve" | "reject"; via?: ReviewVia; sessionId?: string; reviewId?: string };
