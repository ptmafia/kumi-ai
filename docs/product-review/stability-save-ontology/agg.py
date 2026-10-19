# 汇总：python3 -I agg.py <基线.jsonl> <A/A.jsonl> <修后.jsonl>
import json, sys, collections
names = ["base", "aa", "after"]
sides = {n: [json.loads(l) for l in open(p) if l.strip()] for n, p in zip(names, sys.argv[1:4])}
def grp(r):
    c = r["caseId"]
    if c.startswith("ML-upbuild"): return "ML-upbuild"
    return f"能力 {r['cap']}"
def save_stats(rs):
    calls = refused = desc = crash = 0
    loops = 0
    for r in rs:
        tools = r.get("tools") or []
        calls += sum(1 for t in tools if t.startswith("save_ontology"))
        refused += sum(1 for t in tools if t == "save_ontology!")
        errs = [e for e in ((r.get("extra") or {}).get("toolErrors") or []) if e.startswith("save_ontology")]
        desc += sum(1 for e in errs if "还没有业务说明" in e or "no business description" in e)
        crash += sum(1 for e in errs if "Cannot read properties" in e or "is not a function" in e)
        if "没保存" in (r.get("failTypes") or []): loops += 1
    return calls, refused, desc, crash, loops
print("| 分组 | 基线 | A/A | 修后 |\n|---|---|---|---|")
groups = ["能力 2", "能力 3", "ML-upbuild", "合计"]
for g in groups:
    cells = []
    for n in names:
        rs = [r for r in sides[n] if g == "合计" or grp(r) == g]
        cells.append(f"{sum(bool(r['pass']) for r in rs)}/{len(rs)}")
    print(f"| {g} | " + " | ".join(cells) + " |")
print("\nsave_ontology（调用 / 被退回 / 缺说明退回 / 崩溃 / 「没保存」失败）")
print("| 侧 | 调用 | 退回 | 缺说明退回 | 崩溃 | 没保存 |\n|---|---|---|---|---|---|")
for n in names:
    print(f"| {n} | " + " | ".join(str(x) for x in save_stats(sides[n])) + " |")
print("\n逐轮通过（按 repeat）")
for n in names:
    by = collections.defaultdict(lambda: [0, 0])
    for r in sides[n]:
        by[r["repeat"]][0] += bool(r["pass"]); by[r["repeat"]][1] += 1
    print(n, {k: f"{a}/{b}" for k, (a, b) in sorted(by.items())})
print("\n用例差异：")
pc = collections.defaultdict(lambda: {n: [0, 0] for n in names})
for n in names:
    for r in sides[n]:
        pc[r["caseId"]][n][0] += bool(r["pass"]); pc[r["caseId"]][n][1] += 1
for k, v in sorted(pc.items()):
    print(f"- {k}: " + " / ".join(f"{v[n][0]}/{v[n][1]}" for n in names))
print("\n失败原因：")
for n in names:
    c = collections.Counter(t for r in sides[n] if not r["pass"] for t in (r.get("failTypes") or ["?"]))
    print(n, dict(c))
