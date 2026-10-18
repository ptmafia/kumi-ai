import json, collections, sys
for side in ("base", "branch"):
    c = collections.Counter(); n = collections.Counter()
    for l in open(f"/tmp/stab17-{side}/runs.jsonl"):
        r = json.loads(l)
        g = "ML-build" if r["caseId"].startswith("ML-build") else r["caseId"]
        n[g] += 1; c[g] += r["pass"]
    print(side, {k: f"{c[k]}/{n[k]}" for k in sorted(n)}, sum(c.values()), "/", sum(n.values()))
