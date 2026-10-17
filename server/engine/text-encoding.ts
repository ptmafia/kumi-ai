/**
 * 文字文件（CSV / TSV）的编码（审计 2026-10-17 第 2 项）：Excel「另存为 CSV」按系统的代码页存——中文 Windows 是 GBK、日文是 Shift_JIS、
 * 韩文是 CP949、西欧（西 / 德 / 法 / 葡…）是 Windows-1252、泰文是 Windows-874；「Unicode 文字」是 UTF-16。
 * 顺序：BOM → 没有 BOM 的 UTF-16（隔一个字节一个 0）→ 严格 UTF-8 → 各候选都解一遍，按「有没有替换符 / 私用区 / 控制字符」和
 * 「解出来像不像那种文字」打分，分高的赢。只用 Node 内置的 TextDecoder（WHATWG 编码，带完整 ICU），不加依赖。
 * 「像不像」：常用汉字、常用韩文音节、假名、夹在 ASCII 字母中间的西欧重音字母、连成串的泰文算加分；
 * 用错编码时会出现的东西（成串的西欧字母、半角片假名、生僻字）不加分或扣分。
 */

export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030" | "shift_jis" | "euc-kr" | "windows-1252" | "windows-874";

/** 候选（同分时靠前的赢：以前只认 GB18030 / Shift_JIS，保持中文优先） */
const CANDIDATES: TextEncoding[] = ["gb18030", "shift_jis", "euc-kr", "windows-1252", "windows-874"];

// 常用汉字（简体为主，含常见的业务用字；日文常用汉字大多也在里面）
// i18n-ignore：判断编码用的字表，不是界面文案
const COMMON_HAN = new Set(
  [...("的一是不了人我在有他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接它许八特觉望直服毛林题建南度统色字请交爱让认算论百吃义科怎元社术结六功指思非流每青管夫连远资队跟带花快条院变联言权往展该领传近留红治决周保达办运武半候七必城父强步完革深区即求品士转量空甚众技轻程告江语英基派满式李息写呢识极令黄德收脸钱党倒未持取设始版双历越史商千片容研像找友孩站广改议形委早房音火际则首单据导影失拿网香似斯专石若兵弟谁校读志飞观争究包组造落视济喜离虽坏兴" +
    "售销额费价格订单客户渠道店铺商品库存季度周月份预算投放广告点击转化率访问会员积分活动折扣优惠合计总计小计平均数量金额日期名称类别地区城市省份门店员工部门项目成本利润收入支出余额账户支付退款发货物流状态备注编号序号负责人电话邮箱地址链接来源标签渠道曝光展示花费回报新老增长下降同比环比目标完成实际计划男女年龄性别时间开始结束全部其他未知是否有无合計総売上金額日付顧客店舗商品在庫数量広告費用会員")],
);
// 常用韩文音节（约 300 个，覆盖日常和业务文字的大部分）
// i18n-ignore：同上
const COMMON_HANGUL = new Set([
  ..."이다의는에가하고지기사로서리자대으도일수을를한그어시나정해게아보인전요있주내없부상말들것만우비면적거오소장구국다니문여제마중개라야동성원및연러계트경신화관공무물실방드위세발명분생금회조학저기도통진간터현까데단건산결업점품판매출액합총월년매장고객주문가격상품재고광고비클릭전환율방문회원할인쿠폰캠페인채널지역도시날짜기간목표실적증감평균수량비용수익순이익담당자전화이메일주소비고번호상태배송완료취소환불결제카드현금신규기존남여나이성별시작종료전체기타예아니오있음없음총계소계합계매출액",
]);

const isAsciiLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

/** 解出来的文字像不像话：越高越像。按字节数归一（双字节的字和单字节的字一样权重） */
export function readability(text: string): number {
  const chars = [...text];
  let score = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const c = ch.codePointAt(0)!;
    if (c < 0x80) continue;
    const prev = i > 0 ? chars[i - 1].codePointAt(0)! : 0;
    const next = i + 1 < chars.length ? chars[i + 1].codePointAt(0)! : 0;
    if (c === 0xfffd) score -= 20;
    else if (c >= 0xe000 && c <= 0xf8ff) score -= 10;
    else if (c >= 0x80 && c <= 0x9f) score -= 10;
    else if (c >= 0xff61 && c <= 0xff9f) score -= 3;
    else if (c >= 0x4e00 && c <= 0x9fff) score += COMMON_HAN.has(ch) ? 4 : 0;
    else if (c >= 0xac00 && c <= 0xd7a3) score += COMMON_HANGUL.has(ch) ? 4 : 0.5;
    else if ((c >= 0x3041 && c <= 0x3096) || (c >= 0x30a1 && c <= 0x30fa) || c === 0x30fc) score += 4;
    else if (c >= 0x3000 && c <= 0x303f) score += 1; // 全角标点
    else if (c >= 0xff01 && c <= 0xff5e) score += 1; // 全角字母数字
    else if ((c >= 0xc0 && c <= 0xff && c !== 0xd7 && c !== 0xf7) || c === 0x152 || c === 0x153 || c === 0x160 || c === 0x161 || c === 0x17d || c === 0x17e || c === 0x178) {
      // 西欧重音字母：真文字里一般夹在 ASCII 字母中间（Señor、Müller）；用错编码时是一串挨着的（Ã©Â…）
      score += isAsciiLetter(prev) || isAsciiLetter(next) ? 2 : -2;
    } else if (c >= 0x0e01 && c <= 0x0e5b) {
      // 泰文：真文字连成串，上下加的元音 / 声调符号只跟在辅音（或另一个上下符号）后面；用错编码时乱跳，扣分。一个字 1 分（单字节）
      const thai = (x: number) => x >= 0x0e01 && x <= 0x0e5b;
      const consonant = (x: number) => x >= 0x0e01 && x <= 0x0e2e;
      const mark = (x: number) => x === 0x0e31 || (x >= 0x0e34 && x <= 0x0e3a) || (x >= 0x0e47 && x <= 0x0e4e);
      if (!thai(prev) && !thai(next)) score -= 2;
      else if (mark(c)) score += consonant(prev) || mark(prev) ? 1 : -3;
      else score += 1;
    } else if (c === 0xa0 || c === 0xb0 || c === 0xb7 || c === 0x20ac || c === 0xa3 || c === 0xa5 || c === 0xa7 || c === 0xb2 || c === 0xb3 || c === 0xba || c === 0xaa || c === 0x2013 || c === 0x2014 || c === 0x2018 || c === 0x2019 || c === 0x201c || c === 0x201d || c === 0x2026) score += 0; // 常见符号：不加不减
    else score -= 1;
  }
  return score;
}

/** 没有 BOM 的 UTF-16：开头一段里奇数位（LE）或偶数位（BE）大多是 0 */
function utf16Guess(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  const n = Math.min(bytes.length, 4096) & ~1;
  if (n < 8) return null;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) evenZero++;
    if (bytes[i + 1] === 0) oddZero++;
  }
  const half = n / 2;
  if (oddZero / half > 0.6 && evenZero / half < 0.1) return "utf-16le";
  if (evenZero / half > 0.6 && oddZero / half < 0.1) return "utf-16be";
  return null;
}

/** 认出文字文件的编码 */
export function detectEncoding(bytes: Uint8Array): TextEncoding {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const u16 = utf16Guess(bytes);
  if (u16) return u16;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "utf-8";
  } catch {
    /* 不是 UTF-8 */
  }
  const head = bytes.subarray(0, 64 * 1024);
  let best: TextEncoding = CANDIDATES[0];
  let bestScore = -Infinity;
  for (const enc of CANDIDATES) {
    let text: string;
    try {
      text = new TextDecoder(enc).decode(head);
    } catch {
      continue;
    }
    const s = readability(text);
    if (s > bestScore) (best = enc), (bestScore = s);
  }
  return best;
}

/** 文字文件 → 字符串（按认出的编码；BOM 去掉） */
export function decodeText(bytes: Uint8Array, encoding: TextEncoding = detectEncoding(bytes)): string {
  return new TextDecoder(encoding).decode(bytes).replace(/^﻿/, "");
}
