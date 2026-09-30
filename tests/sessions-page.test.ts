import test from "node:test";
import assert from "node:assert/strict";
import { filterSessions } from "../src/features/sessions/filter.ts";

const s = (id: string, name: string, updatedAt: number, archived = 0) => ({ id, name, updatedAt, archived }) as any;
const list = [s("a", "落地页 Landing", 1), s("b", "周报", 3), s("c", "落地页复盘", 2, 1)];

test("filterSessions：进行中与已归档分开，按更新时间倒序", () => {
  assert.deepEqual(filterSessions(list, { archived: false, query: "" }).map((x) => x.id), ["b", "a"]);
  assert.deepEqual(filterSessions(list, { archived: true, query: "" }).map((x) => x.id), ["c"]);
});

test("filterSessions：按名称搜索，不区分大小写，忽略首尾空白", () => {
  assert.deepEqual(filterSessions(list, { archived: false, query: " landing " }).map((x) => x.id), ["a"]);
  assert.deepEqual(filterSessions(list, { archived: true, query: "落地页" }).map((x) => x.id), ["c"]);
});
