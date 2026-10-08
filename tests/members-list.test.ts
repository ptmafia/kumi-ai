// 成员页人多时：按名字 / 邮箱（含拼音）搜索、按角色筛选（带数量）、数量显示、超过一页「再显示」；待接受的邀请共用搜索、快过期的在前。
import test from "node:test";
import assert from "node:assert/strict";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { filterMembers, memberRoleOptions, filterInvites, MEMBER_PAGE, membersCountText } = await import("../src/features/settings/members/members.ts");
const { loadPinyin } = await import("../shared/match.ts");

const roles = ["editor", "member", "viewer"] as const;
const members = [
  { id: "o", name: "所有者", email: "owner@example.com", role: "owner" as const },
  ...Array.from({ length: 80 }, (_, i) => ({ id: "m" + i, name: i === 7 ? "周敏" : "成员 " + i, email: `m${String(i).padStart(3, "0")}@example.com`, role: roles[i % 3] })),
];

test("memberRoleOptions：全部 + 各角色（带数量，没有人的角色不列）", () => {
  const opts = memberRoleOptions(members);
  assert.deepEqual(opts.map((o: any) => [o.value, o.count]), [["all", 81], ["owner", 1], ["editor", 27], ["member", 27], ["viewer", 26]]);
  assert.deepEqual(memberRoleOptions(members.slice(0, 2)).map((o: any) => o.value), ["all", "owner", "editor"]);
});

test("filterMembers：所有者在最前、其余按名字；按名字 / 邮箱 / 拼音搜；角色筛选可叠加", async () => {
  await loadPinyin();
  assert.equal(filterMembers(members, "", "all")[0].id, "o");
  assert.deepEqual(filterMembers(members, "m007", "all").map((m: any) => m.id), ["m7"]);
  assert.deepEqual(filterMembers(members, "zhoumin", "all").map((m: any) => m.id), ["m7"]);
  assert.deepEqual(filterMembers(members, "OWNER@", "all").map((m: any) => m.id), ["o"]);
  assert.ok(filterMembers(members, "", "viewer").every((m: any) => m.role === "viewer"));
  assert.equal(filterMembers(members, "m00", "editor").length, 4, "m000、m003、m006、m009 里的编辑者");
  assert.equal(MEMBER_PAGE, 200, "200 人以内全部显示（docs/ui-lists.md），再多时分批「再显示」");
});

test("filterInvites：按邮箱搜、按角色筛；快过期的排前面", () => {
  const now = Date.now();
  const invites = [
    { id: "i1", email: "late@example.com", role: "editor" as const, createdAt: 0, expiresAt: now + 5 * 86400_000 },
    { id: "i2", email: "soon@example.com", role: "viewer" as const, createdAt: 0, expiresAt: now + 86400_000 },
    { id: "i3", email: "gone@example.com", role: "editor" as const, createdAt: 0, expiresAt: now - 1 },
  ];
  assert.deepEqual(filterInvites(invites, "", "all").map((i: any) => i.id), ["i3", "i2", "i1"]);
  assert.deepEqual(filterInvites(invites, "soon", "all").map((i: any) => i.id), ["i2"]);
  assert.deepEqual(filterInvites(invites, "", "editor").map((i: any) => i.id), ["i3", "i1"]);
});

test("membersCountText：成员 n · 待接受邀请 m", () => {
  assert.equal(membersCountText(81, 50), "成员 81 · 待接受邀请 50");
  assert.equal(membersCountText(3, 0), "成员 3");
});
