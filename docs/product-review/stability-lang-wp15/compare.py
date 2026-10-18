"""WP15 稳定性对照汇总：成功率（按能力）、强制重写等补轮次数（run_notice）、首字与完成时间 P50 / P90。
用法：python3 compare.py base.jsonl branch.jsonl [更多成对的 base branch …]"""
import json, sys, statistics
from collections import defaultdict

def load(paths):
    return [json.loads(l) for p in paths for l in open(p) if l.strip()]

def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    return xs[min(len(xs) - 1, int(len(xs) * q))] if xs else None

def summary(rows):
    by = defaultdict(lambda: [0, 0])
    for r in rows:
        k = "ML" if str(r["caseId"]).startswith("ML-") else f"cap{r['cap']}"
        by[k][0] += r["pass"]
        by[k][1] += 1
    nud = defaultdict(int)
    for r in rows:
        for k, v in (r.get("nudges") or {}).items():
            nud[k] += v
    cases_rewritten = sum(1 for r in rows if (r.get("nudges") or {}).get("rewrite"))
    return {
        "n": len(rows),
        "pass": sum(r["pass"] for r in rows),
        "byCap": {k: f"{p}/{n}" for k, (p, n) in sorted(by.items())},
        "nudges": dict(nud),
        "runsWithRewrite": cases_rewritten,
        "firstText": [pct([r["firstTextMs"] for r in rows], 0.5), pct([r["firstTextMs"] for r in rows], 0.9)],
        "total": [pct([r["totalMs"] for r in rows], 0.5), pct([r["totalMs"] for r in rows], 0.9)],
    }

args = sys.argv[1:]
base, branch = load(args[0::2]), load(args[1::2])
print(json.dumps({"base": summary(base), "branch": summary(branch)}, ensure_ascii=False, indent=1))
# 用例级：哪些用例两边成功次数不同
cb, cr = defaultdict(lambda: [0, 0]), defaultdict(lambda: [0, 0])
for r in base: cb[r["caseId"]][0] += r["pass"]; cb[r["caseId"]][1] += 1
for r in branch: cr[r["caseId"]][0] += r["pass"]; cr[r["caseId"]][1] += 1
diff = [(k, cb[k], cr[k]) for k in sorted(set(cb) | set(cr)) if cb[k][0] != cr[k][0]]
print("用例差异（基线 → 修后）：")
for k, b, r in diff:
    print(f"  {k}: {b[0]}/{b[1]} → {r[0]}/{r[1]}")
