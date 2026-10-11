// 自动规则的每日汇总邮件（本体 P1 计划 N5）：没配邮件服务不建任务；开关关掉不发；一天一封合并；按收件人的语言写。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser } from "./helpers/db.ts";

await setupTestDb("ontology-rule-mail");
after(teardownTestDb);
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Notifications, Users } = await import("../server/db/entities.ts");
const mail = await import("../server/mail.ts");
const sched = await import("../server/engine/scheduler.ts");
const { ensureDigestJob, sendDigest, digestLine, DIGEST_JOB } = await import("../server/ontology/rule-mail.ts");
const { notify } = await import("../server/assets/notifications.ts");

const ws = "ws_rule_mail";
const { userId: me } = await seedWorkspace({ workspaceId: ws, userId: "u_rm" });
await seedUser("u_rm_off");
await repo(Memberships).insert({ workspaceId: ws, userId: "u_rm_off", role: "member", ruleMail: 0 });
await seedUser("u_rm_en");
await repo(Memberships).insert({ workspaceId: ws, userId: "u_rm_en", role: "member" });
await repo(Users).update({ id: "u_rm_en" }, { locale: "en" });

const notice = (userId: string, title: string, items: string[]) =>
  notify({ workspaceId: ws, userId, actorId: "system", kind: "ontology_rule", assetId: "ontology_x", data: { name: "公共", assetKind: "ontology", ruleId: "r_" + title, runId: "rr", title, typeTitle: "广告活动", event: "enter", count: items.length, items: items.map((t, i) => ({ oid: "o" + i, title: t })) } });

test("没配邮件服务：不建汇总任务，也不发", async () => {
  mail._setMailSenderForTests(undefined);
  assert.equal(mail.mailConfigured(), false);
  await ensureDigestJob(ws, Date.now());
  assert.equal(await sched.getJob(ws, DIGEST_JOB, "digest"), null);
  assert.equal((await sendDigest(ws, 0)).sent, 0);
});

test("配了邮件服务：建任务（18:00）；一天的提醒每人合并成一封；关掉开关的人不发；按收件人语言写", async () => {
  const got: { to: string; subject: string; text: string; locale: string }[] = [];
  mail._setMailSenderForTests({ name: "fake", sendInvite: async () => ({ sent: false }), sendNotice: async (m) => (got.push(m), { sent: true }) });
  try {
    await ensureDigestJob(ws, Date.parse("2026-11-12T01:00:00Z"));
    const job = await sched.getJob(ws, DIGEST_JOB, "digest");
    assert.equal(Number(job!.nextRunAt), Date.parse("2026-11-12T18:00:00Z"));
    const since = Date.now() - 1000;
    await notice(me, "ROAS 连续走低", ["春季拉新 A", "品牌词 B"]);
    await notice(me, "预算快花完", ["双 11"]);
    await notice("u_rm_off", "ROAS 连续走低", ["春季拉新 A"]);
    await notice("u_rm_en", "ROAS 连续走低", ["Spring A"]);
    const r = await sendDigest(ws, since);
    assert.equal(r.sent, 2);
    assert.deepEqual(got.map((m) => m.to).sort(), ["u_rm@example.com", "u_rm_en@example.com"]);
    const mine = got.find((m) => m.to === "u_rm@example.com")!;
    assert.match(mine.subject, /2 条/);
    assert.match(mine.text, /ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B/);
    assert.match(mine.text, /预算快花完 · 1 个广告活动：双 11/);
    assert.match(mine.text, /#\/\?account=mail/);
    const en = got.find((m) => m.to === "u_rm_en@example.com")!;
    assert.equal(en.locale, "en");
    assert.doesNotMatch(en.subject, /[今天条]/);
    // 窗口之外的不再发
    got.length = 0;
    assert.equal((await sendDigest(ws, Date.now() + 1000)).sent, 0);
  } finally {
    mail._setMailSenderForTests(undefined);
    await repo(Notifications).delete({ workspaceId: ws });
  }
});

test("一行的写法：超过 5 个写「等」；整体指标没有类型", () => {
  const line = digestLine({ name: "", assetKind: "ontology", ruleId: "r", runId: "x", title: "T", typeTitle: "广告活动", event: "enter", count: 7, items: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ oid: String(i), title: "c" + i })) }, "zh");
  assert.equal(line, "T · 7 个广告活动：c1、c2、c3、c4、c5 等");
  assert.equal(digestLine({ name: "", assetKind: "ontology", ruleId: "r", runId: "x", title: "花费超了", event: "enter", count: 1, items: [{ oid: "metric:spend", title: "花费" }] }, "zh"), "花费超了：花费");
});
