# 用法：python3 agg.py base.jsonl branch.jsonl —— 按用例的通过数、起草拿到草稿的次数、耗时 P50 / 最大（秒），起草的请求数 / 输出 token / 改稿 / 上游重试
import json, sys, statistics
def load(p): return [json.loads(l) for l in open(p) if l.strip()]
def med(xs): return round(statistics.median(xs) / 1000, 1) if xs else None
sides = dict(zip(["基线", "修后"], [load(p) for p in sys.argv[1:3]]))
ids = sorted({r["caseId"] for rs in sides.values() for r in rs})
print("| 用例 | 基线通过 | 修后通过 | 基线耗时 P50 / 最大 | 修后耗时 P50 / 最大 |\n|---|---|---|---|---|")
for cid in ids + ["合计"]:
    row = [cid]
    for rs in sides.values():
        xs = [r for r in rs if cid == "合计" or r["caseId"] == cid]
        row.append(f'{sum(r["pass"] for r in xs)}/{len(xs)}')
    for rs in sides.values():
        xs = [r["totalMs"] for r in rs if cid == "合计" or r["caseId"] == cid]
        row.append(f"{med(xs)} / {round(max(xs) / 1000, 1)}" if xs else "—")
    print("| " + " | ".join(row) + " |")
print()
print("| 侧 | 起草拿到草稿 | 起草耗时 P50 / 最大 | 每次起草的模型请求（均值） | 输出 token（均值） | 被规则退回 | 改稿 | 上游重试 | 失败类型 |\n|---|---|---|---|---|---|---|---|---|")
for name, rs in sides.items():
    ds = [r for r in rs if r["caseId"].startswith("ML-draft")]
    got = [r for r in ds if (r.get("extra") or {}).get("status") == 200]
    au = [(r.get("extra") or {}).get("audit") or {} for r in ds]
    req = [a.get("requests", a.get("attempts", 0)) for a in au if a]
    outt = [a.get("outputTokens", 0) for a in au if a]
    rej = sum(len(a.get("rejections") or []) for a in au)
    rev = sum(a.get("revisions") or 0 for a in au)
    up = sum(a.get("upstreamRetries") or 0 for a in au)
    fails = {}
    for r in ds:
        for t in r["failTypes"]: fails[t] = fails.get(t, 0) + 1
    ms = [r["totalMs"] for r in ds]
    print(f'| {name} | {len(got)}/{len(ds)} | {med(ms)} / {round(max(ms) / 1000, 1)} | {round(sum(req) / max(1, len(req)), 2)} | {round(sum(outt) / max(1, len(outt)))} | {rej} | {rev} | {up} | {fails} |')
