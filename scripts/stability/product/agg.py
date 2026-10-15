# 合并 /tmp/stab-product/runs-*.jsonl → runs.jsonl，按模块 / 用例出通过率表（每条 n 次里通过几次）
import json, glob, collections, sys
root = sys.argv[1] if len(sys.argv) > 1 else "/tmp/stab-product"
rows = []
for f in sorted(x for x in glob.glob(root + "/runs-*.jsonl") if "superseded" not in x and "dropped" not in x):
    for line in open(f):
        line = line.strip()
        if not line: continue
        try: r = json.loads(line)
        except Exception: continue
        r.setdefault("group", f.split("runs-")[1][:-6])
        rows.append(r)
with open(root + "/runs.jsonl", "w") as o:
    for r in rows: o.write(json.dumps(r, ensure_ascii=False) + "\n")
mod = collections.OrderedDict(); case = collections.OrderedDict()
for r in rows:
    if "ok" not in r: continue
    m = str(r.get("module", "?")); c = str(r.get("case", "?"))
    mod.setdefault(m, [0, 0]); case.setdefault((m, c), [0, 0])
    mod[m][1] += 1; case[(m, c)][1] += 1
    if r["ok"]: mod[m][0] += 1; case[(m, c)][0] += 1
print("| 模块 | 用例数 | 通过/次数 | 通过率 | 全部 3 次都过的用例 |")
print("|---|---|---|---|---|")
for m, (p, n) in mod.items():
    cs = [(k, v) for k, v in case.items() if k[0] == m]
    full = sum(1 for k, v in cs if v[0] == v[1])
    print(f"| {m} | {len(cs)} | {p}/{n} | {100*p/max(n,1):.0f}% | {full}/{len(cs)} |")
print()
print("失败用例：")
for (m, c), (p, n) in case.items():
    if p < n: print(f"- {m} / {c}: {p}/{n}")
