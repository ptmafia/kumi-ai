// 限制 F：展示层脱敏（server/redact.ts 的纯函数部分）。不碰数据库。
import test from "node:test";
import assert from "node:assert/strict";
import { makeRedactor, REDACTED } from "../server/redact.ts";

const SECRET = "s3cr3t-Value/with+chars=";

test("已知密钥：精确值被替换，其它文本不动", () => {
  const r = makeRedactor([SECRET]);
  assert.equal(r(`auth ${SECRET} end`), `auth ${REDACTED} end`);
  assert.equal(r("nothing secret here"), "nothing secret here");
});

test("已知密钥：短于 8 个字符的不参与精确替换（避免误伤普通单词）", () => {
  const r = makeRedactor(["abc", "json", "1234567"]);
  assert.equal(r("abc json 1234567 application"), "abc json 1234567 application");
});

test("已知密钥：按长度从长到短替换，长密钥不会被其中的短密钥拆碎", () => {
  const short = "abcdefgh";
  const long = "abcdefgh-ijklmnop";
  const r = makeRedactor([short, long]);
  assert.equal(r(`x ${long} y ${short} z`), `x ${REDACTED} y ${REDACTED} z`);
});

test("已知密钥：URL 编码形式与 base64 形式也被替换", () => {
  const r = makeRedactor([SECRET]);
  const enc = encodeURIComponent(SECRET);
  assert.notEqual(enc, SECRET);
  assert.equal(r(`?q=${enc}`), `?q=${REDACTED}`);
  const b64 = Buffer.from(SECRET).toString("base64");
  assert.ok(!r(`blob ${b64}`).includes(b64));
  const b64url = Buffer.from(SECRET).toString("base64url");
  assert.ok(!r(`blob ${b64url}`).includes(b64url));
});

test("已知密钥：出现在 JSON 文本里的转义形式也被替换", () => {
  const tricky = 'pa"ss\\word-12345';
  const r = makeRedactor([tricky]);
  const text = JSON.stringify({ auth: tricky });
  assert.ok(!text.includes(tricky), "前提：JSON 文本里是转义形式");
  const out = r(text) as string;
  assert.equal(JSON.parse(out).auth, REDACTED, "替换后仍是合法 JSON");
});

test("嵌套 JSON：只替换字符串叶子，保持形状，不改输入对象", () => {
  const input = {
    role: "toolResult",
    n: 3,
    ok: true,
    none: null,
    content: [{ type: "text", text: `{"auth":"Bearer ${SECRET}"}` }],
    details: { deep: [[`k=${SECRET}`]] },
  };
  const snapshot = JSON.parse(JSON.stringify(input));
  const out = makeRedactor([SECRET])(input) as any;
  assert.deepEqual(input, snapshot, "输入对象（模型那一侧的内存消息）不能被原地修改");
  assert.equal(out.n, 3);
  assert.equal(out.ok, true);
  assert.equal(out.none, null);
  assert.equal(out.role, "toolResult");
  assert.equal(out.content[0].type, "text");
  assert.ok(!JSON.stringify(out).includes(SECRET));
  assert.equal(out.details.deep[0][0], `k=${REDACTED}`);
});

test("不截断长文本", () => {
  const long = "x".repeat(50_000) + SECRET + "y".repeat(50_000);
  const out = makeRedactor([SECRET])(long) as string;
  assert.equal(out.length, 100_000 + REDACTED.length);
});

test("幂等：对已脱敏内容再脱敏一次结果不变", () => {
  const r = makeRedactor([SECRET]);
  const text =
    `Bearer abcdef1234567890abcdef ${SECRET} sk-abcdefghijklmnop Basic dXNlcjpwYXNzd29yZA== ` +
    "https://x.test/?token=abcdef123&page=2 ghp_abcdefghijklmnopqrstuvwxyz0123";
  const once = r(text);
  assert.equal(r(once), once);
});

test("模式：常见密钥格式在不知道具体值时也被替换", () => {
  const r = makeRedactor([]);
  const cases: Array<[string, string]> = [
    ["sk-proj-abcdefghijklmnop", "sk-"],
    ["Authorization: Bearer abc.def-ghi_jkl-0123456789", "abc.def-ghi_jkl-0123456789"],
    ["authorization: bearer abc.def-ghi_jkl-0123456789", "abc.def-ghi_jkl-0123456789"],
    ["authorization: basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA=="],
    ["Authorization: Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA=="],
    [
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "eyJhbGciOiJIUzI1NiJ9",
    ],
    ["ghp_abcdefghijklmnopqrstuvwxyz0123", "ghp_"],
    ["github_pat_11ABCDEFG0123456789_abcdefghijklmnop", "github_pat_"],
    ["xoxb-1234567890-abcdefghij", "xoxb-"],
    ["AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
    ["kumi_" + "A".repeat(43), "kumi_AAAA"],
    ["https://h.test/cb?access_token=abc123xyz&x=1", "abc123xyz"],
    ["https://h.test/cb?api_key=abc123xyz", "abc123xyz"],
    ["https://h.test/cb?a=1&secret=abc123xyz", "abc123xyz"],
    ["https://h.test/cb?password=hunter2hunter2", "hunter2hunter2"],
    ["https://h.test/cb?key=abc123xyz", "abc123xyz"],
  ];
  for (const [text, leaked] of cases) {
    const out = r(text) as string;
    assert.ok(!out.includes(leaked), `${text} → ${out}`);
    assert.ok(out.includes(REDACTED), `${text} → ${out}`);
  }
  // Bearer / Basic 保留认证方式本身，只遮值
  assert.equal(r("Bearer abcdef1234567890abcdef"), `Bearer ${REDACTED}`);
  assert.equal(r("bearer abcdef1234567890abcdef"), `bearer ${REDACTED}`);
  assert.equal(r("?page=2&token=abcdef123&x=1"), `?page=2&token=${REDACTED}&x=1`);
});

test("正常文本不被误伤", () => {
  const r = makeRedactor(["short"]);
  const texts = [
    "The task-management plan is ready.",
    "desk-organizer and risk-assessment are words",
    "monkey=banana&turkey=yes",
    "https://example.test/search?q=hello&page=2",
    "Basic idea: keep it simple",
    "Bearer of bad news",
    "Bearer instruments are negotiable",
    "Bearer authentication-scheme-description",
    "Basic understanding of the domain",
    "basic configuration required",
    "https://api.test/items?sort_key=createdAt&page_token=CiAKGjBpNDd2Nmp2Zml2cXRwYjBpOXA&next_page_token=abc123def",
    "https://api.test/items?cursor=abc123def&pageToken=xyz789abc",
    // kumi_ 前缀但长度不是生成的 43 位，或嵌在更长的标识符里
    "kumi_" + "A".repeat(20),
    "kumi_" + "A".repeat(50),
    "x_kumi_" + "A".repeat(43) + "B",
    "email me at someone@example.test",
    "中文内容也不应该被改动：密钥、令牌这些词本身不是密钥。",
  ];
  for (const t of texts) assert.equal(r(t), t);
});

test("流式增量：密钥被拆成 3 字符一段，任何一段、任何拼接都不含原文，全文除 [已隐藏] 外不变", async () => {
  const { createStreamRedactor } = await import("../server/redact.ts");
  const r = makeRedactor([SECRET]);
  const full =
    `结果：{"seenAuthorization":"Bearer ${SECRET}","note":"token ghp_${"Q7".repeat(15)} ok"} 末尾没有空白`;
  const out: string[] = [];
  const s = createStreamRedactor(r, (c) => out.push(c));
  for (let i = 0; i < full.length; i += 3) {
    s.push(full.slice(i, i + 3));
    for (const c of out) assert.ok(!c.includes(SECRET), c);
  }
  s.flush();
  const joined = out.join("");
  assert.ok(!joined.includes(SECRET), joined);
  assert.ok(!joined.includes("Q7Q7Q7Q7Q7"), joined);
  assert.equal(joined, r(full), "发出的各段拼起来等于全文脱敏");
  assert.ok(out.length > 3, "仍是流式发出，不是攒到最后一次发");
});

test("流式增量：Bearer 前缀先发出、令牌后到也遮得住；不丢不乱序", async () => {
  const { createStreamRedactor } = await import("../server/redact.ts");
  const r = makeRedactor([]);
  const token = "abcdef0123456789abcdef0123";
  const out: string[] = [];
  const s = createStreamRedactor(r, (c) => out.push(c));
  for (const piece of ["Authorization: Bearer ", ...token.match(/.{1,2}/g)!, " 之后的普通文字"]) s.push(piece);
  s.flush();
  assert.equal(out.join(""), `Authorization: Bearer ${REDACTED} 之后的普通文字`);
  for (const c of out) assert.ok(!c.includes("0123456789"), c);
});

test("流式增量：没有边界的超长词按上限强制切出，flush 之后缓冲清空", async () => {
  const { createStreamRedactor } = await import("../server/redact.ts");
  const out: string[] = [];
  const s = createStreamRedactor(makeRedactor([]), (c) => out.push(c));
  const long = "x".repeat(1000);
  for (let i = 0; i < long.length; i += 5) s.push(long.slice(i, i + 5));
  assert.ok(out.join("").length >= 1000 - 128 - 5, "只留上限以内的尾巴");
  s.flush();
  assert.equal(out.join(""), long);
  s.push("next message ");
  s.flush();
  assert.equal(out.join(""), long + "next message ");
});

test("流式增量：中文标点（，。！？；：、）是断点——中文首句不等到 flush 才发", async () => {
  const { createStreamRedactor } = await import("../server/redact.ts");
  for (const p of ["，", "。", "！", "？", "；", "：", "、"]) {
    const out: string[] = [];
    const s = createStreamRedactor(makeRedactor([]), (c) => out.push(c));
    s.push(`好的${p}`);
    assert.equal(out.join(""), `好的${p}`, `「${p}」之前的文字立即发出`);
    s.push("我来查一下");
    assert.equal(out.join(""), `好的${p}`, "没有断点的尾巴仍留在缓冲里");
    s.flush();
    assert.equal(out.join(""), `好的${p}我来查一下`);
  }
  const out: string[] = [];
  const s = createStreamRedactor(makeRedactor([]), (c) => out.push(c));
  s.push("第一行\n第二");
  assert.equal(out.join(""), "第一行\n", "换行也是断点");
});

test("流式增量：密钥被切在两个 chunk、前后紧贴中文标点，任何切法都遮得住", async () => {
  const { createStreamRedactor } = await import("../server/redact.ts");
  const r = makeRedactor([SECRET]);
  const pat = "sk-" + "Ab3".repeat(8);
  for (const p of ["，", "。", "！", "？", "；", "：", "、"]) {
    for (const [secret, probe] of [
      [SECRET, SECRET.slice(0, 6)],
      [pat, "Ab3Ab3"],
    ] as const) {
      const full = `密钥是${p}${secret}${p}请妥善保管${p}`;
      // 两段切：切点走遍密钥内部及其前后每个位置
      for (let cut = 1; cut < full.length; cut++) {
        const out: string[] = [];
        const s = createStreamRedactor(r, (c) => out.push(c));
        s.push(full.slice(0, cut));
        const before = out.join("");
        s.push(full.slice(cut));
        s.flush();
        const joined = out.join("");
        assert.ok(!before.includes(probe), `切在 ${cut}：第一段发出的内容不含密钥前半截：${before}`);
        for (const c of out) assert.ok(!c.includes(probe), `切在 ${cut}：${c}`);
        assert.equal(joined, r(full), `切在 ${cut}：拼起来等于全文脱敏`);
        assert.ok(joined.includes(REDACTED));
      }
    }
  }
});
