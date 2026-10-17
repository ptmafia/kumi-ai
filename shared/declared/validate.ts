/**
 * 声明字段的通用校验（设计 3.1 原则 3、4）：必填、枚举、阈值、引用能不能解析，以及退回。
 * 退回和 show_card / ask_user 同一套：工具里抛 Error，文字进工具结果给模型看。文字一律英文（设计 3.1 原则 5：
 * 给模型看的字段说明用英文，不随用户语言变化），所以不需要 i18n-ignore。
 * 取值类型不对（该是数却给了字符串）按 missing 退回：等于「没有声明一个能用的值」。
 */
import { THRESHOLD_CMPS, type DeclaredError, type DeclaredErrorCode, type Threshold } from "./types.ts";

export function declaredError(code: DeclaredErrorCode, field: string, hint: string): DeclaredError {
  return { code, field, hint };
}

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);

/** 必填：undefined / null / 空串 / 空数组算没写；0、false 算写了 */
export function checkRequired(field: string, v: unknown): DeclaredError | null {
  return isBlank(v) ? declaredError("missing", field, `Declare ${field}.`) : null;
}

/** 值在封闭集合里；optional 时没写不算错（但「没写」不能当成任何一个取值用） */
export function checkEnum<T extends string>(field: string, v: unknown, allowed: readonly T[], o: { optional?: boolean } = {}): DeclaredError | null {
  if (isBlank(v)) return o.optional ? null : declaredError("missing", field, `Declare ${field}: one of ${allowed.join(", ")}.`);
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? null : declaredError("enum", field, `${field} must be one of: ${allowed.join(", ")}.`);
}

/** 类型守卫：v 是不是 allowed 里的一个 */
export const isOneOf = <T extends string>(v: unknown, allowed: readonly T[]): v is T => typeof v === "string" && (allowed as readonly string[]).includes(v);

/** 阈值 {cmp, value}：cmp 在 THRESHOLD_CMPS 里，value 是有限数 */
export function checkThreshold(field: string, v: unknown, o: { optional?: boolean } = {}): DeclaredError | null {
  if (isBlank(v)) return o.optional ? null : declaredError("missing", field, `Declare ${field} as { cmp, value }.`);
  if (typeof v !== "object") return declaredError("missing", field, `Declare ${field} as { cmp, value }.`);
  const t = v as Partial<Threshold>;
  const cmp = checkEnum(`${field}.cmp`, t.cmp, THRESHOLD_CMPS);
  if (cmp) return cmp;
  return typeof t.value === "number" && Number.isFinite(t.value) ? null : declaredError("missing", `${field}.value`, `${field}.value must be a number.`);
}

/** 引用（$ref / $calc / id）能不能解析：由调用方解析，这里只出统一的原因码 */
export function checkRef(field: string, resolved: boolean, ref?: string): DeclaredError | null {
  if (resolved) return null;
  const what = ref ? ` "${String(ref).slice(0, 120)}"` : "";
  return declaredError("ref_unresolved", field, `The reference${what} in ${field} does not resolve; use an id or pointer from this run's results.`);
}

/** 第一个错误（按调用方给的顺序） */
export function firstError(...errs: Array<DeclaredError | null | undefined>): DeclaredError | null {
  return errs.find((e): e is DeclaredError => !!e) ?? null;
}

/** 退回文字：一行一项，「字段 (原因码): 修正说明」 */
export function declaredRefusalText(errs: DeclaredError[]): string {
  return ["Declared fields need fixing:", ...errs.map((e) => `- ${e.field} (${e.code}): ${e.hint}`)].join("\n");
}

/** 工具退回用的错误：message 进工具结果，errors 给服务端记录 / 测试 */
export class DeclaredRefusal extends Error {
  readonly errors: DeclaredError[];
  constructor(errors: DeclaredError[]) {
    super(declaredRefusalText(errors));
    this.name = "DeclaredRefusal";
    this.errors = errors;
  }
}

/** 有错误就抛 DeclaredRefusal；全是 null 不抛 */
export function refuseDeclared(errs: Array<DeclaredError | null | undefined>): void {
  const real = errs.filter((e): e is DeclaredError => !!e);
  if (real.length) throw new DeclaredRefusal(real);
}
