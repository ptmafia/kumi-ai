#!/usr/bin/env python3 -I
# 三列对比（基线 / 一个修复批 / 整体）：python3 -I compare3.py <基线> <修复批> <整体> [--per ds=3,sonnet=2] [--exclude-tags X]
#  - 整体那一列每个模型 × 用例只取前 N 次（按时间），多跑的（加测）不进主表，另列；--exclude-tags 的记录（加测）也不进主表
#  - 每项能力 × 模型：通过/次数（成功率）、总耗时 P50、未命中缓存输入；整体低于基线的标「↓ 低于基线」
#  - 每个用例：三列通过数与整体的失败类型
import json, sys, collections

CAP = {1: "问数", 2: "新建场景本体", 3: "接入数据", 4: "记忆", 5: "确认卡", 6: "插话与取消", 7: "中断恢复", 8: "意图", 9: "三语", 10: "长会话", 11: "多场景选择", 13: "多语言（回答语言）"}
MODEL = {"ds": "deepseek", "sonnet": "sonnet"}
args = sys.argv[1:]
per = {"ds": 3, "sonnet": 2}
excl = {"X"}
if "--per" in args:
    i = args.index("--per"); per = {k: int(v) for k, v in (x.split("=") for x in args[i + 1].split(","))}; del args[i:i + 2]
if "--exclude-tags" in args:
    i = args.index("--exclude-tags"); excl = set(args[i + 1].split(",")); del args[i:i + 2]
load = lambda p: [r for r in (json.loads(l) for l in open(p)) if r.get("tag") not in ("smoke", "A0-discard")]
base, mid, raw = load(args[0]), load(args[1]), load(args[2])
raw.sort(key=lambda r: r["at"])
seen = collections.Counter()
after, extra = [], []
for r in raw:
    k = (r["model"], r["caseId"])
    if r.get("tag") in excl or seen[k] >= per.get(r["model"], 99): extra.append(r); continue
    seen[k] += 1; after.append(r)

def p50(xs):
    xs = sorted(x for x in xs if x is not None)
    return xs[len(xs) // 2] if xs else None
def stat(rows):
    n = len(rows); ok = sum(r["pass"] for r in rows)
    return {"n": n, "ok": ok, "rate": ok / n if n else None, "p50": p50([r["totalMs"] for r in rows]), "inp": sum(r["tokens"]["input"] for r in rows)}
fr = lambda s: "—" if not s["n"] else f"{s['ok']}/{s['n']}（{s['rate'] * 100:.0f}%）"
fs = lambda ms: "—" if ms is None else f"{ms / 1000:.1f}s"

print("| 能力 | 模型 | 基线 | stab-a | 整体 | 整体 vs 基线 | 总耗时 P50 基线 / stab-a / 整体 | 未命中缓存输入 整体 |")
print("|---|---|---|---|---|---|---|---|")
for cap in sorted({r["cap"] for r in after}):
    for m in ("ds", "sonnet"):
        b, s, a = (stat([r for r in rows if r["cap"] == cap and r["model"] == m]) for rows in (base, mid, after))
        if not a["n"]: continue
        d = "—" if b["rate"] is None else ("↓ 低于基线" if a["rate"] < b["rate"] - 1e-9 else "↑" if a["rate"] > b["rate"] + 1e-9 else "持平")
        print(f"| {cap} {CAP.get(cap, '')} | {MODEL[m]} | {fr(b)} | {fr(s)} | {fr(a)} | {d} | {fs(b['p50'])} / {fs(s['p50'])} / {fs(a['p50'])} | {a['inp']:,} |")

print("\n| 用例 | 能力 | deepseek 基线 / stab-a / 整体 | sonnet 基线 / stab-a / 整体 | 整体失败类型（次数） |")
print("|---|---|---|---|---|")
ids = []
for r in after:
    if r["caseId"] not in ids: ids.append(r["caseId"])
def cnt(rows, cid, m):
    g = [r for r in rows if r["caseId"] == cid and r["model"] == m]
    return f"{sum(r['pass'] for r in g)}/{len(g)}" if g else "—"
for cid in ids:
    cap = next(r["cap"] for r in after if r["caseId"] == cid)
    fails = collections.Counter(t for r in after if r["caseId"] == cid and not r["pass"] for t in r["failTypes"])
    print(f"| {cid} | {cap} | {cnt(base, cid, 'ds')} / {cnt(mid, cid, 'ds')} / {cnt(after, cid, 'ds')} | {cnt(base, cid, 'sonnet')} / {cnt(mid, cid, 'sonnet')} / {cnt(after, cid, 'sonnet')} | {'、'.join(f'{k}×{v}' for k, v in fails.items())} |")

if extra:
    print("\n加测（不进主表）：")
    for (m, cid), g in sorted(collections.defaultdict(list, {k: [r for r in extra if (r['model'], r['caseId']) == k] for k in {(r['model'], r['caseId']) for r in extra}}).items()):
        print(f"- {MODEL[m]} {cid}：{sum(r['pass'] for r in g)}/{len(g)}" + ("（失败：" + "；".join(r["reason"][:80] for r in g if not r["pass"]) + "）" if any(not r["pass"] for r in g) else ""))
tot = lambda rows, m: sum(r["tokens"]["input"] for r in rows if r["model"] == m)
print(f"\n未命中缓存输入（主表 + 加测）：deepseek {tot(after, 'ds') + tot(extra, 'ds'):,}，sonnet {tot(after, 'sonnet') + tot(extra, 'sonnet'):,}")
