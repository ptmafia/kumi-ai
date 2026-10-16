// 先答后建：这个工作空间的默认口径是不是已经确认过（首页 AnswerFirst 取到 / 点了确认时写）。
// 确认只改口径状态、不改定义和版本，所以确认前算的卡片和确认后的数一样：出处里的「默认口径」确认后不再写（sources.ts）
let confirmed = false;

export const setBasisConfirmed = (v: boolean): void => {
  confirmed = v;
};
export const basisConfirmed = (): boolean => confirmed;
