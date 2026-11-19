/**
 * survey-form 的 vitest 测试搬到 node:test 时用的最小 expect（只实现那批测试用到的匹配器）。
 * describe / it 直接用 node:test 的；断言落到 node:assert/strict，失败信息照常。
 */
import assert from "node:assert/strict";

type Matchers = {
  toBe(v: unknown): void;
  toEqual(v: unknown): void;
  toStrictEqual(v: unknown): void;
  toBeNull(): void;
  toBeUndefined(): void;
  toBeDefined(): void;
  toBeTruthy(): void;
  toBeFalsy(): void;
  toMatchObject(v: unknown): void;
  toHaveLength(n: number): void;
  toContain(v: unknown): void;
  toBeCloseTo(v: number, digits?: number): void;
  toHaveProperty(k: string, v?: unknown): void;
  toBeLessThan(v: number): void;
  toBeLessThanOrEqual(v: number): void;
  toBeGreaterThan(v: number): void;
  toBeGreaterThanOrEqual(v: number): void;
  toMatch(re: RegExp | string): void;
  toThrow(re?: RegExp | string): void;
  toBeInstanceOf(c: abstract new (...a: never[]) => unknown): void;
};

/** 只比较期望里写到的字段（数组按位置逐项比较，长度要一致） */
function matchesObject(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") return Object.is(actual, expected) || isDeepEqual(actual, expected);
  if (actual === null || typeof actual !== "object") return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((e, i) => matchesObject(actual[i], e));
  }
  return Object.entries(expected as Record<string, unknown>).every(([k, v]) => matchesObject((actual as Record<string, unknown>)[k], v));
}

function isDeepEqual(a: unknown, b: unknown): boolean {
  try {
    assert.deepEqual(stripUndefined(a), stripUndefined(b));
    return true;
  } catch {
    return false;
  }
}

/** vitest 的 toEqual 不看值为 undefined 的键 */
function stripUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripUndefined);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).map(([k, x]) => [k, stripUndefined(x)]));
  return v;
}

function build(actual: unknown, negate: boolean): Matchers {
  const check = (ok: boolean, message: string) => {
    if (ok === negate) assert.fail(`${negate ? "not " : ""}${message}\n  actual: ${safe(actual)}`);
  };
  return {
    toBe: (v) => check(Object.is(actual, v), `toBe ${safe(v)}`),
    toEqual: (v) => check(isDeepEqual(actual, v), `toEqual ${safe(v)}`),
    toStrictEqual: (v) => check(isDeepEqual(actual, v), `toStrictEqual ${safe(v)}`),
    toBeNull: () => check(actual === null, "toBeNull"),
    toBeUndefined: () => check(actual === undefined, "toBeUndefined"),
    toBeDefined: () => check(actual !== undefined, "toBeDefined"),
    toBeTruthy: () => check(!!actual, "toBeTruthy"),
    toBeFalsy: () => check(!actual, "toBeFalsy"),
    toMatchObject: (v) => check(matchesObject(actual, v), `toMatchObject ${safe(v)}`),
    toHaveLength: (n) => check((actual as { length?: number })?.length === n, `toHaveLength ${n}`),
    toContain: (v) =>
      check(typeof actual === "string" ? actual.includes(String(v)) : Array.isArray(actual) ? actual.includes(v) : false, `toContain ${safe(v)}`),
    toBeCloseTo: (v, digits = 2) => check(Math.abs((actual as number) - v) < 10 ** -digits / 2, `toBeCloseTo ${v}`),
    toHaveProperty: (k, ...rest) => {
      const has = actual !== null && typeof actual === "object" && k in (actual as object);
      check(rest.length ? has && isDeepEqual((actual as Record<string, unknown>)[k], rest[0]) : has, `toHaveProperty ${k}`);
    },
    toBeLessThan: (v) => check((actual as number) < v, `toBeLessThan ${v}`),
    toBeLessThanOrEqual: (v) => check((actual as number) <= v, `toBeLessThanOrEqual ${v}`),
    toBeGreaterThan: (v) => check((actual as number) > v, `toBeGreaterThan ${v}`),
    toBeGreaterThanOrEqual: (v) => check((actual as number) >= v, `toBeGreaterThanOrEqual ${v}`),
    toMatch: (re) => check(typeof re === "string" ? String(actual).includes(re) : re.test(String(actual)), `toMatch ${String(re)}`),
    toThrow: (re) => {
      let thrown: unknown = undefined;
      let did = false;
      try {
        (actual as () => unknown)();
      } catch (e) {
        did = true;
        thrown = e;
      }
      const msg = String((thrown as Error)?.message ?? thrown);
      check(did && (!re || (typeof re === "string" ? msg.includes(re) : re.test(msg))), `toThrow ${re ?? ""}`);
    },
    toBeInstanceOf: (c) => check(actual instanceof (c as unknown as new () => unknown), "toBeInstanceOf"),
  };
}

function safe(v: unknown): string {
  try {
    return JSON.stringify(v)?.slice(0, 400) ?? String(v);
  } catch {
    return String(v);
  }
}

export function expect(actual: unknown, _message?: string): Matchers & { not: Matchers } {
  return Object.assign(build(actual, false), { not: build(actual, true) });
}
