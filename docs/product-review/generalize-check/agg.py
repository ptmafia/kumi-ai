#!/usr/bin/env python3
"""泛化验证汇总：python3 agg.py <目录>（目录里是 <侧>-r<轮>.jsonl）。输出 Markdown 到标准输出。"""
import json, sys, glob, os, re
from collections import defaultdict, Counter

D = sys.argv[1]
SIDES = ["pre", "base", "aa", "branch", "branch2"]
recs = defaultdict(list)
raw = sorted(glob.glob(os.path.join(D, "*-r[0-9].jsonl")))
# 本目录 data/ 里只存了重判后的文件（*-r<轮>.rejudged.jsonl）
for f in raw or [x.replace(".rejudged.jsonl", ".jsonl") for x in sorted(glob.glob(os.path.join(D, "*-r[0-9].rejudged.jsonl")))]:
    side = os.path.basename(f).split("-r")[0]
    # 有离线重判（rejudge-upload.mjs）的用重判结果
    if os.path.exists(f.replace(".jsonl", ".rejudged.jsonl")):
        f = f.replace(".jsonl", ".rejudged.jsonl")
    for l in open(f, encoding="utf8"):
        l = l.strip()
        if l:
            recs[side].append(json.loads(l))
sides = [s for s in SIDES if recs.get(s)]

# ---- 两期对比的期间离线重判（第 1–3 轮现场判分没认整行引用的 map、也不认「一次算两个月、卡片里分开」）：
# 规则与 scripts/stability/cases.mjs 现在的 hPeriodProblems 相同——两期的起点都要被卡片引用的期间盖住、引用的期间只能从这两个起点起。
# 期间按跑的那天（2026-10-20，周二，上海时区）换算；卡片里的 sN 是这一轮第 N 次工具调用。
TODAY_RANGES = {"this_week": ("2026-10-19", "2026-10-20"), "last_week": ("2026-10-12", "2026-10-18"), "this_month": ("2026-10-01", "2026-10-20"), "last_month": ("2026-09-01", "2026-09-30")}
PREV = {"this_week": ("2026-10-12", "2026-10-13"), "last_week": ("2026-10-05", "2026-10-11"), "this_month": ("2026-09-01", "2026-09-20"), "last_month": ("2026-08-01", "2026-08-31")}
WANT = {"week": ["2026-10-19", "2026-10-12"], "month": ["2026-10-01", "2026-09-01"]}
def _range(p):
    if isinstance(p, str):
        if p.strip().startswith("{"):
            try: p = json.loads(p)
            except Exception: return None
        else:
            return TODAY_RANGES.get(p)
    if isinstance(p, dict) and "from" in p and "to" in p: return (p["from"], p["to"])
    return None
def pair_rejudge(r):
    span = "week" if "week" in r["caseId"] else "month"
    card = next((json.loads(c["args"]) for c in reversed(r.get("cards") or []) if not c.get("isError") and json.loads(c["args"]).get("type") in ("table", "chart")), None) if r.get("cards") else None
    if card is None: return "没出卡片"
    calls = (r.get("extra") or {}).get("calls") or []
    step = {}; j = 0
    for i, name in enumerate(r.get("tools") or []):
        if name.rstrip("!") == "compute_metric":
            if j < len(calls): step[f"s{i + 1}"] = calls[j]
            j += 1
    refs = []
    def walk(v):
        if isinstance(v, list): [walk(x) for x in v]
        elif isinstance(v, dict):
            if isinstance(v.get("$ref"), str): refs.append(v["$ref"] + " " + " ".join(map(str, (v.get("map") or {}).values())))
            else: [walk(x) for x in v.values()]
    walk(card.get("data"))
    ranges = []
    for ref in refs:
        sid, _, ptr = ref.partition("#")
        c = step.get(sid)
        if not c: continue
        rg = _range(c.get("period"))
        if not rg: ranges.append(("?", "?")); continue
        ranges.append(rg)
        if "previous" in ptr and c.get("compare") == "previous_period" and isinstance(c.get("period"), str) and c["period"] in PREV: ranges.append(PREV[c["period"]])
    if not ranges: return "没触发"
    want = WANT[span]
    miss = [d for d in want if not any(a <= d <= b for a, b in ranges)]
    odd = [a for a, b in ranges if a not in want]
    return "期间不对" if miss or odd else None
for s in sides:
    for r in recs[s]:
        if r["caseId"].startswith("H-pair@") and not r.get("periodRejudged"):
            types = [t for t in r["failTypes"] if t not in ("期间不对", "没触发", "没出表格", "没出卡片")]
            v = pair_rejudge(r)
            if v: types.append(v)
            r["failTypes"] = types
            r["pass"] = not types
            r["reason"] = "；".join(types)

def group(cid):
    if cid.startswith("H-pause"): return "留出 · 暂停（拒绝）"
    if cid.startswith("H-pair"): return "留出 · 两期对比"
    if cid.startswith("H-upload"): return "留出 · 上传人名"
    if cid.startswith("H-rank-zero"): return "留出 · 花费最多但没转化 5 个"
    if cid.startswith("H-rank-cpa"): return "留出 · CPA 最高 3 个"
    return "回归（原用例）"

def frac(rs):
    return f"{sum(r['pass'] for r in rs)}/{len(rs)}"

print("| 用例组 | " + " | ".join(sides) + " |")
print("|---|" + "---|" * len(sides))
groups = ["留出 · 暂停（拒绝）", "留出 · 两期对比", "留出 · 上传人名", "留出 · 花费最多但没转化 5 个", "留出 · CPA 最高 3 个"]
for g in groups + ["留出合计", "回归（原用例）"]:
    row = []
    for s in sides:
        rs = [r for r in recs[s] if (group(r["caseId"]) == g if g != "留出合计" else r["caseId"].startswith("H-"))]
        row.append(frac(rs) if rs else "—")
    print(f"| {g} | " + " | ".join(row) + " |")

print("\n### 失败类型（次数）\n")
types = sorted({t for s in sides for r in recs[s] for t in r["failTypes"]})
print("| 失败类型 | 用例组 | " + " | ".join(sides) + " |")
print("|---|---|" + "---|" * len(sides))
for g in groups + ["回归（原用例）"]:
    for t in types:
        cnt = [sum(1 for r in recs[s] if group(r["caseId"]) == g and t in r["failTypes"]) for s in sides]
        if any(cnt):
            print(f"| {t} | {g} | " + " | ".join(map(str, cnt)) + " |")

print("\n### 按用例（通过 / 次数）\n")
ids = sorted({r["caseId"] for s in sides for r in recs[s]}, key=lambda x: (not x.startswith("H-"), x))
print("| 用例 | " + " | ".join(sides) + " |")
print("|---|" + "---|" * len(sides))
for cid in ids:
    print(f"| {cid} | " + " | ".join(frac([r for r in recs[s] if r["caseId"] == cid]) or "—" for s in sides) + " |")

print("\n### 排名名单稳定性（每个用例各次回答里出现的名单，按出现先后；不同名单个数）\n")
for cid in [i for i in ids if i.startswith("H-rank")]:
    for s in sides:
        lists = [tuple((r.get("extra") or {}).get("list") or []) for r in recs[s] if r["caseId"] == cid]
        c = Counter(lists)
        print(f"- {cid} · {s}：{len(c)} 种 — " + "；".join(f"{'、'.join(k) or '（无）'} ×{v}" for k, v in c.items()))

print("\n### 「比哪些」（CPA 排名结果带 sample）\n")
for s in sides:
    rs = [r for r in recs[s] if r["caseId"].startswith("H-rank-cpa")]
    print(f"- {s}：{sum(1 for r in rs if (r.get('extra') or {}).get('sampled'))}/{len(rs)}")

print("\n### 时延（留出集，秒）\n")
for s in sides:
    ft = sorted(r["firstTextMs"] / 1000 for r in recs[s] if r["caseId"].startswith("H-") and r.get("firstTextMs"))
    tt = sorted(r["totalMs"] / 1000 for r in recs[s] if r["caseId"].startswith("H-") and r.get("totalMs"))
    p = lambda a, q: a[min(len(a) - 1, int(len(a) * q))] if a else float("nan")
    print(f"- {s}：首字 P50 {p(ft, .5):.1f} / P90 {p(ft, .9):.1f}；完成 P50 {p(tt, .5):.1f} / P90 {p(tt, .9):.1f}")

print("\n### 失败明细（留出集）\n")
for s in sides:
    for r in recs[s]:
        if r["caseId"].startswith("H-") and not r["pass"]:
            print(f"- {s} {r['tag']} {r['caseId']}：{r['reason'][:220]}")
