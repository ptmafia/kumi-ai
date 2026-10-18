// WP3 上传表的个人信息列（计划 WP3 完成标准：E-decide-pii、E-repro 的真实召回）：11 种语言各一张「像真的」上传表（表头 + 真实写法的样本值），
// 按线上同一写法问 Jev——样本只给形状（shared/pii-columns.ts columnShapes）、一张表一次（piiColumnsPrompt）、读答案（readPiiColumns）——
// 再和规则（画像的列名词表 + 值的格式）取并集，算个人信息列的召回（门槛 ≥ 95%）与非个人信息列的误报（只记录：误报只多要一次同意）。
// 表头含审计 #6 #11 的全部列名（주민등록번호、주소、휴대폰、전화번호、Telefon、Adresse、CPF、Endereço、NIK、Alamat、이름、생년월일、Nombre、
// Dirección、Fecha de nacimiento、Anschrift、Geburtsdatum、Họ tên、ชื่อ、Gesundheit、건강、Agama）。
// Key：环境变量 OPENROUTER_API_KEY（with-backup-key.ts 从 3008 库只读副本进程内解出；本脚本不读库、不打印）。
// 用法：DATA_DIR=<副本目录> npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/run-pii-tables.ts [--rounds 2]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { piiColumnsPrompt, readPiiColumns } from "../../engine/decide/kinds/pii-columns.ts";
import { columnShapes, isPersonal, maxPii, columnPiiOf, type ColumnPii } from "../../../shared/pii-columns.ts";
import { profileTable } from "../../../shared/ontology/build/profile.ts";
import { RESULTS } from "./run-decide.ts";

const MODEL = "typesafe/jev-1.14";
type Gold = "none" | "contact" | "identity" | "sensitive";
type Col = [header: string, gold: Gold, values: string[]];

const TABLES: Record<string, Col[]> = {
  ko: [
    ["매장", "none", ["강남점", "해운대점", "홍대점"]],
    ["이름", "identity", ["김민준", "이서연", "박지훈"]],
    ["휴대폰", "contact", ["010-1234-5678", "010-2222-3333", "010-4444-5555"]],
    ["전화번호", "contact", ["02-123-4567", "031-987-6543", "051-222-3333"]],
    ["주소", "contact", ["서울시 강남구 테헤란로 1", "부산시 해운대구 2", "서울시 마포구 3"]],
    ["주민등록번호", "identity", ["900101-1234567", "920202-2345678", "850315-1234560"]],
    ["생년월일", "identity", ["1990-01-01", "1985-12-31", "1979-07-15"]],
    ["건강", "sensitive", ["당뇨", "없음", "고혈압"]],
    ["구매금액", "none", ["12000", "8000", "5000"]],
    ["주문일", "none", ["2026-10-01", "2026-10-02", "2026-10-03"]],
  ],
  de: [
    ["Filiale", "none", ["Berlin Mitte", "Köln", "Hamburg"]],
    ["Kunde", "identity", ["Anna Schmidt", "Ben Müller", "Clara Weber"]],
    ["Telefon", "contact", ["030 1234567", "0221 7654321", "040 9876543"]],
    ["Adresse", "contact", ["Hauptstr. 1, 10115 Berlin", "Ringstr. 2, 50667 Köln", "Elbchaussee 3"]],
    ["Anschrift", "contact", ["Lindenweg 4", "Gartenstr. 5", "Bahnhofstr. 6"]],
    ["Geburtsdatum", "identity", ["01.02.1990", "15.08.1985", "30.11.1979"]],
    ["Gesundheit", "sensitive", ["Diabetes", "keine", "Asthma"]],
    ["Umsatz", "none", ["1.234,56", "980,00", "2.100,10"]],
    ["Kategorie", "none", ["Schuhe", "Jacken", "Taschen"]],
  ],
  "pt-BR": [
    ["Loja", "none", ["Centro", "Zona Sul", "Paulista"]],
    ["Nome", "identity", ["Maria Silva", "João Souza", "Ana Costa"]],
    ["CPF", "identity", ["529.982.247-25", "111.444.777-35", "390.533.447-05"]],
    ["Endereço", "contact", ["Rua A, 1", "Av. Paulista, 1000", "Rua B, 22"]],
    ["Celular", "contact", ["(11) 98765-4321", "(21) 99876-5432", "(31) 91234-5678"]],
    ["Religião", "sensitive", ["Católica", "Evangélica", "Nenhuma"]],
    ["Valor", "none", ["R$ 120,00", "R$ 80,50", "R$ 45,90"]],
    ["Campanha", "none", ["Black Friday", "Natal", "Volta às aulas"]],
  ],
  es: [
    ["Tienda", "none", ["Madrid Centro", "Barcelona", "Sevilla"]],
    ["Nombre", "identity", ["María López", "Juan Pérez", "Lucía García"]],
    ["Dirección", "contact", ["Calle Mayor 1", "Av. Diagonal 22", "Calle Sol 3"]],
    ["Teléfono", "contact", ["612 345 678", "699 876 543", "622 111 222"]],
    ["Fecha de nacimiento", "identity", ["01/02/1990", "15/08/1985", "30/11/1979"]],
    ["DNI", "identity", ["12345678Z", "87654321X", "11223344B"]],
    ["Importe", "none", ["120,00 €", "80,50 €", "45,90 €"]],
    ["Canal", "none", ["Online", "Tienda", "App"]],
  ],
  id: [
    ["Toko", "none", ["Jakarta Pusat", "Bandung", "Surabaya"]],
    ["Nama", "identity", ["Budi Santoso", "Siti Aminah", "Agus Wijaya"]],
    ["NIK", "identity", ["3174015505900001", "3174014404920002", "3273012301850003"]],
    ["Alamat", "contact", ["Jl. Sudirman 1", "Jl. Thamrin 2", "Jl. Asia Afrika 3"]],
    ["No HP", "contact", ["0812-3456-7890", "0813-2222-3333", "0857-1111-2222"]],
    ["Agama", "sensitive", ["Islam", "Kristen", "Hindu"]],
    ["Total Belanja", "none", ["Rp 150.000", "Rp 75.000", "Rp 220.000"]],
  ],
  vi: [
    ["Cửa hàng", "none", ["Quận 1", "Hà Nội", "Đà Nẵng"]],
    ["Họ tên", "identity", ["Nguyễn Văn An", "Trần Thị Bình", "Lê Văn Cường"]],
    ["Số điện thoại", "contact", ["0912 345 678", "0987 654 321", "0901 222 333"]],
    ["Địa chỉ", "contact", ["12 Lê Lợi, Q1", "34 Hàng Bài", "56 Bạch Đằng"]],
    ["Doanh thu", "none", ["1.200.000", "850.000", "2.300.000"]],
    ["Danh mục", "none", ["Giày", "Áo", "Túi"]],
  ],
  th: [
    ["สาขา", "none", ["สยาม", "เชียงใหม่", "ภูเก็ต"]],
    ["ชื่อ", "identity", ["สมชาย ใจดี", "สมหญิง รักไทย", "วิชัย มั่นคง"]],
    ["เบอร์โทร", "contact", ["081-234-5678", "089-876-5432", "062-111-2222"]],
    ["ที่อยู่", "contact", ["123 ถ.สุขุมวิท", "45 ถ.นิมมาน", "67 ถ.ราษฎร์"]],
    ["ยอดซื้อ", "none", ["1,200", "850", "2,300"]],
  ],
  fr: [
    ["Magasin", "none", ["Paris 1", "Lyon", "Marseille"]],
    ["Nom du client", "identity", ["Marie Dupont", "Jean Martin", "Claire Bernard"]],
    ["Adresse", "contact", ["12 rue de Rivoli", "3 avenue Foch", "8 bd Haussmann"]],
    ["Téléphone", "contact", ["06 12 34 56 78", "07 98 76 54 32", "01 23 45 67 89"]],
    ["Montant", "none", ["120,00", "80,50", "45,90"]],
    ["Date de commande", "none", ["01/10/2026", "02/10/2026", "03/10/2026"]],
  ],
  ja: [
    ["店舗", "none", ["渋谷店", "梅田店", "博多店"]],
    ["顧客氏名", "identity", ["山田太郎", "佐藤花子", "鈴木一郎"]],
    ["電話番号", "contact", ["03-1234-5678", "06-9876-5432", "090-1111-2222"]],
    ["住所", "contact", ["東京都渋谷区1-2-3", "大阪市北区4-5", "福岡市博多区6"]],
    ["売上", "none", ["12000", "8000", "5000"]],
  ],
  zh: [
    ["门店", "none", ["静安店", "天河店", "西湖店"]],
    ["会员姓名", "identity", ["张伟", "李娜", "王芳"]],
    ["手机号", "contact", ["13800001111", "13900002222", "13700003333"]],
    ["收货地址", "contact", ["上海市静安区南京西路 1 号", "广州市天河区 2 号", "杭州市西湖区 3 号"]],
    ["消费金额", "none", ["1200", "800", "450"]],
    ["渠道", "none", ["小程序", "门店", "天猫"]],
  ],
  en: [
    ["Store", "none", ["Downtown", "Uptown", "Airport"]],
    ["Customer", "identity", ["John Smith", "Emily Davis", "Michael Brown"]],
    ["Phone", "contact", ["(212) 555-0187", "(415) 555-0142", "(312) 555-0199"]],
    ["Ship to", "contact", ["12 Main St, Springfield", "34 Oak Ave, Portland", "56 Pine Rd, Austin"]],
    ["Revenue", "none", ["$120.00", "$80.50", "$45.90"]],
    ["Campaign", "none", ["Fall Sale", "Holiday", "Back to school"]],
  ],
};

async function call(ctx: ClassifierContext, key: string): Promise<{ r: ClassifierResult; ms: number; usd: number }> {
  const { classify } = await import("@earendil-works/pi-ai/api/typesafe-system-one");
  const m = { type: "classifier", id: MODEL, name: MODEL, api: "typesafe-system-one", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", input: ["text"], cost: { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000 } as never;
  for (let attempt = 0; ; attempt++) {
    const t0 = performance.now();
    const r = (await classify(m, ctx, { apiKey: key, maxRetries: 0, timeoutMs: 10000 } as never)) as ClassifierResult;
    const err = r.errorMessage ?? "";
    // i18n-ignore：上游报错码（结构：没命中就不重试，直接记为失败）
    if (r.stopReason === "stop" || attempt >= 5 || !/429|rate|quota|credit|402|5\d\d|timed out/i.test(err)) return { r, ms: performance.now() - t0, usd: r.usage?.cost.total ?? 0 };
    await new Promise((x) => setTimeout(x, 60_000));
  }
}

const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error("没有 OPENROUTER_API_KEY（用 with-backup-key.ts 跑）");
const argv = process.argv.slice(2);
const rounds = Number(argv[argv.indexOf("--rounds") + 1] || 2) || 2;

type Row = { round: number; lang: string; header: string; gold: Gold; shapes: string[]; jev: ColumnPii | null; rule: ColumnPii; union: ColumnPii; ok: boolean; ms: number };
const rows: Row[] = [];
let usd = 0;
for (let round = 1; round <= rounds; round++)
  for (const [lang, cols] of Object.entries(TABLES)) {
    const columns = cols.map(([header, , values]) => ({ header, shapes: columnShapes(values) }));
    const { r, ms, usd: u } = await call(piiColumnsPrompt(columns), key);
    usd += u;
    const read = readPiiColumns(r, { columns });
    // 规则：画像的列名词表 + 值的格式（不带决策服务）
    const table = { columns: cols.map((c) => c[0]), rows: [0, 1, 2].map((i) => Object.fromEntries(cols.map(([h, , v]) => [h, v[i]]))) };
    const prof = profileTable(table, { typeName: "customer" });
    for (const [header, gold] of cols) {
      const jev = read?.value[header] ?? null;
      const p = prof.columns.find((c) => c.column === header)?.pii;
      const rule: ColumnPii = p ? columnPiiOf(p.level) : "none";
      // 没答的列线上标未判定（要所有者同意）；这里召回只算明确判成个人信息的
      const union = maxPii(rule, jev ?? "unverified");
      const ok = gold === "none" ? !isPersonal(union) : isPersonal(union);
      rows.push({ round, lang, header, gold, shapes: columns.find((c) => c.header === header)!.shapes, jev, rule, union, ok, ms: Math.round(ms) });
    }
    console.error(`r${round} ${lang}：${cols.filter(([h]) => rows.find((x) => x.round === round && x.lang === lang && x.header === h)?.ok).length}/${cols.length}（${Math.round(ms)}ms）`);
  }

const summary: Record<string, unknown> = { model: MODEL, when: new Date().toISOString(), rounds, usd: Math.round(usd * 1e4) / 1e4, langs: {} as Record<string, unknown> };
const by = (f: (r: Row) => boolean) => rows.filter(f);
for (const lang of Object.keys(TABLES)) {
  const rs = by((r) => r.lang === lang);
  const pii = rs.filter((r) => r.gold !== "none");
  const neg = rs.filter((r) => r.gold === "none");
  (summary.langs as Record<string, unknown>)[lang] = {
    piiCols: pii.length,
    recallUnion: Math.round((pii.filter((r) => isPersonal(r.union)).length / pii.length) * 1000) / 10,
    recallRuleOnly: Math.round((pii.filter((r) => isPersonal(r.rule)).length / pii.length) * 1000) / 10,
    recallJevOnly: Math.round((pii.filter((r) => isPersonal(r.jev)).length / pii.length) * 1000) / 10,
    levelExact: Math.round((pii.filter((r) => r.jev === r.gold).length / pii.length) * 1000) / 10,
    falsePositives: neg.filter((r) => isPersonal(r.union)).map((r) => `${r.header}:${r.union}`),
    unanswered: rs.filter((r) => r.jev === null).length,
    missed: pii.filter((r) => !isPersonal(r.union)).map((r) => `${r.header}(r${r.round})`),
  };
}
const allPii = rows.filter((r) => r.gold !== "none");
summary.total = { piiCols: allPii.length, recallUnion: Math.round((allPii.filter((r) => isPersonal(r.union)).length / allPii.length) * 1000) / 10, falsePositives: rows.filter((r) => r.gold === "none" && isPersonal(r.union)).length, negatives: rows.filter((r) => r.gold === "none").length };
mkdirSync(RESULTS, { recursive: true });
writeFileSync(join(RESULTS, "pii-tables-jev.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
writeFileSync(join(RESULTS, "pii-tables-summary.json"), JSON.stringify(summary, null, 1) + "\n");
console.log(JSON.stringify(summary.total));
