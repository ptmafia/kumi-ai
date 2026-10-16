// 回答里关于确认卡的说法（运行保护 server/engine/loop-guard.ts 与会话读路径 server/engine/durable/read.ts 共用；纯函数、没有副作用）：
// - claimsConfirmCard：声称这一轮有一张确认卡（这一轮其实没出卡时是假的）；提议、条件句、以后的事不算；
// - claimsPendingConfirm：说还要确认才生效（这一轮的卡已经确认过时说错了）；
// - metaNarration：重写稿里提到之前的版本（「我上一条说…」）——重写结果不能这样写，有就不用这份重写稿；
// - stripCardClaims：只删掉上面两种说法的那一句，其余原样（重写稿不能用时，保留原回答的做法）。

/**
 * 回答声称有一张确认卡（「下面这张确认卡」「卡上列出了要删的…」「点下面的允许」）：运行就要结束时这一轮一定没有待确认的卡
 * （有卡的话运行停在等确认，不会走到这里），说了就是假的（演示走查 2026-10-15）。说的是已经确认过的卡（「你刚才在确认卡上允许了」）不算。
 */
// i18n-ignore：按回答文字认
const PHANTOM_CARD: RegExp[] = [
  /(下面|下方|下边|以下|下列)的?(这|那)?(一)?(张|个|份)?[^。！？!?\n]{0,6}确认卡/,
  /(这|那)(一)?张确认卡(里|上|中)[^。！？!?\n]{0,24}(列|写|标|会|有|勾|选)/,
  /(在|到)?(下面|下方|确认卡上)[^。！？!?\n]{0,6}点[「“"]?(允许|确认|同意)/,
  /\b(the|this) confirmation card (below|above)\b|\bconfirmation card below\b|\bthe card below (lists|shows)\b|\bclick (allow|approve) (below|on the card)\b/i,
  /下(の|にある)確認カード|確認カード(に|で)[^。！？!?\n]{0,12}(表示|記載|一覧|許可)/,
];
/**
 * 提议 / 条件 / 以后的事（「真要停投，我会把动作准备好、由你在确认卡上点确认」「要的话…到时候在确认卡上点确认」「如果要删，下面会出一张确认卡」）：
 * 说的是以后会有卡，不是声称这一轮已经出了卡（真实复测 2026-10-16 误判：全新会话里一句提议被当成假卡片，补了一轮重写）
 */
const OFFER_CARD = /如果|若是|假如|要是|真要|需要的话|要的话|的话|到时(候)?|届时|之后再|我会|我可以|可以帮|会(弹出|出一张|出现|给你)|\b(if|would|could|can|will|once|when you)\b|なら|たら|場合/i;
const PAST_CARD = /(已经|已|刚才|刚刚|之前)[^。！？!?\n]{0,8}(确认|允许|同意|点了)|\b(already|earlier|you (approved|allowed))\b|(しました|済み)/i;
export function claimsConfirmCard(text: string): boolean {
  for (const sentence of text.split(/[。！？!?\n]|\.(\s|$)/)) {
    const t = sentence?.trim();
    if (!t || PAST_CARD.test(t) || OFFER_CARD.test(t)) continue;
    if (PHANTOM_CARD.some((r) => r.test(t))) return true;
  }
  return false;
}

/**
 * 回答说还要确认才生效（「确认卡上核对一下就能生效」「等你确认后就会开始运行」）：这一轮的卡已经确认过时说错了（真实复测 2026-10-16：
 * update_rule 已允许、工具已回「已改好」，回答最后一句仍写「核对一下就能生效」）。说已经生效的不算。
 */
// i18n-ignore：按回答文字认
const PENDING_CONFIRM: RegExp[] = [
  /(确认|核对|允许|同意|点)(一下|好|完)?(之后|以后|后)?[^。！？!?\n]{0,6}(就能|就会|才会|才能|即可|就可以|便会)[^。！？!?\n]{0,6}(生效|开始运行|启用|运行)/,
  /(等|待)(你|您)[^。！？!?\n]{0,8}(确认|核对|允许|同意)/,
  /(确认|允许)(之后|以后|后)[^。！？!?\n]{0,10}(生效|开始运行|启用)/,
  /\b(once|after|when) you (confirm|approve|allow)\b|\bwill take effect (once|after|when)\b/i,
  /確認(後|したら|すると|いただければ)[^。！？!?\n]{0,10}(有効|反映|開始)/,
];
const DONE_EFFECT = /(已经|已)(生效|开始运行|改好|暂停|恢复|建好)|\b(is|are) (now )?(active|in effect)\b|有効になりました/i;
export function claimsPendingConfirm(text: string): boolean {
  for (const sentence of text.split(/[。！？!?\n]|\.(\s|$)/)) {
    const t = sentence?.trim();
    if (!t) continue;
    if (PENDING_CONFIRM.some((r) => r.test(t)) && !(DONE_EFFECT.test(t) && !/(就能|就会|才会|才能|即可)/.test(t))) return true;
  }
  return false;
}

/**
 * 回答里提到之前的版本、提醒或重写（真实复测 2026-10-16：重写稿开头「我上一条说「…」，但这一轮我还没有发起任何操作」）。
 * 「你刚才在确认卡上允许了」这类说用户做过的事不算
 */
// i18n-ignore：按回答文字认
const META: RegExp[] = [
  /我(在)?(上一条|上一版|上一轮|上一次|之前|刚才|前面)(的回答|的回复|回复|回答)?[^。！？!?\n]{0,6}(说|写|提到|讲)/,
  /(上一条|上一版|上一稿|前一版)(回答|回复|消息)?(里|中)?/,
  /(重写|改写|更正)(后|一下|如下|的回答)|(收到|按照?)(提醒|你的提醒)/,
  /\b(my (previous|last|earlier) (answer|reply|message|response)|i (said|wrote|mentioned) (earlier|before|above|previously)|as i said)\b/i,
  /(前の|先ほどの|さっきの)(回答|返信|メッセージ)|先ほど[^。！？!?\n]{0,8}(書き|言い|述べ)ました/,
];
export function metaNarration(text: string): boolean {
  return META.some((r) => r.test(text));
}

/** 删掉声称有确认卡、说还要确认才生效的那几句（按句子删，其余原样；删完多出的空行收掉） */
export function stripCardClaims(text: string): string {
  const parts = text.match(/[^。！？!?\n]+[。！？!?]*[）)」』]?|\n/g) ?? [];
  const kept = parts.filter((p) => p === "\n" || !(claimsConfirmCard(p) || claimsPendingConfirm(p)));
  return kept.join("").replace(/\n{3,}/g, "\n\n").trim();
}
