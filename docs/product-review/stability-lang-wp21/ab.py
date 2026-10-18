# WP21 自动升档 A/B 汇总：各臂（effort off / low / high）的 runs.jsonl + 各臂自己的库副本（run_notice、kumi.decide.route、kumi.model.request）。
# 用法：python3 -I ab.py <臂名>=<STAB_ROOT> …  [--json out.json]
#   例：python3 -I ab.py off=/tmp/wp21/off low=/tmp/wp21/low high=/tmp/wp21/high --json summary.json
# 输出：按用例组的成功率、重写次数、卡片退回次数、工具出错次数、首字 / 总耗时（P50 / P90）、成本；按 Jev route 判定分组；逐用例配对（off 对 high）。
# 成本按 OpenRouter deepseek/deepseek-v4.1-flash-1017 实验当天（周日，UTC）的价：输入 $0.15/M、缓存读 $0.003/M、输出 $0.60/M；
# 工作日 UTC 01–04、06–10 点是两倍价。三个臂同一时段跑，相对比较不受影响。
import json, sqlite3, sys, statistics
from collections import defaultdict

PRICE = {"in": 0.15, "cr": 0.003, "out": 0.60}
args = [a for a in sys.argv[1:] if "=" in a]
out_json = sys.argv[sys.argv.index("--json") + 1] if "--json" in sys.argv else None
T_DEEP = {"T-weekdiff", "T-weektotal", "T-30d", "T-daypair", "T-daypair-spend", "T-site-7d", "T-claims-roas", "T-claims-spend"}


def group(r):
    c = r["caseId"]
    if c.startswith("RD-"):
        return "RD 路由 deep 标注集"
    if c in T_DEEP:
        return "T-* 对比点评（deep）"
    if c.startswith("ML-card"):
        return "ML-card（deep）"
    if r["cap"] in (2, 3):
        return "能力 2/3 搭建"
    if r["cap"] == 1:
        return "能力 1 问数"
    if r["cap"] == 8:
        return "能力 8 意图"
    if r["cap"] == 11:
        return "能力 11 多场景"
    if r["cap"] == 12:
        return "ML-* 多语言"
    return "其他"


def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    k = (len(xs) - 1) * q
    f = int(k)
    return round(xs[f] + (xs[min(f + 1, len(xs) - 1)] - xs[f]) * (k - f))


def load(name, root):
    rows = [json.loads(l) for l in open(root + "/runs.jsonl") if l.strip()]
    db = sqlite3.connect("file:" + root + "/data/kumi.sqlite?mode=ro", uri=True)
    for r in rows:
        ids = r.get("runIds") or []
        q = ",".join("?" * len(ids)) or "''"
        r["rewrites"] = db.execute(f"SELECT count(*) FROM events WHERE runId IN ({q}) AND type='run_notice' AND data LIKE '%重写回答%'", ids).fetchone()[0] if ids else 0
        r["notices"] = db.execute(f"SELECT count(*) FROM events WHERE runId IN ({q}) AND type='run_notice'", ids).fetchone()[0] if ids else 0
        route = db.execute("SELECT attributes FROM spans WHERE runId=? AND name='kumi.decide.route'", (ids[0],)).fetchone() if ids else None
        a = json.loads(route[0]) if route else {}
        r["route"] = a.get("value") or a.get("status") or "无"
        r["routeTop"] = a.get("top", "")
        # 修后（自动升档）才有：这次运行实际用的档位与等 route 的时间
        eff = db.execute("SELECT attributes FROM spans WHERE runId=? AND name='kumi.run.effort'", (ids[0],)).fetchone() if ids else None
        e = json.loads(eff[0]) if eff else {}
        r["effort"] = e.get("level", "无")
        r["effortWait"] = e.get("waitMs")
        reqs = db.execute(f"SELECT attributes FROM spans WHERE runId IN ({q}) AND name='kumi.model.request'", ids).fetchall() if ids else []
        r["requests"] = len(reqs)
        r["modelMs"] = sum(json.loads(x[0]).get("durationMs", 0) for x in reqs)
        t = r["tokens"]
        r["cost"] = (t["input"] * PRICE["in"] + t["cacheRead"] * PRICE["cr"] + t["output"] * PRICE["out"]) / 1e6
        r["cardRefusals"] = sum(1 for x in r.get("tools", []) if x == "show_card!")
        r["toolErrors"] = sum(1 for x in r.get("tools", []) if x.endswith("!"))
        r["arm"] = name
        r["group"] = group(r)
    return rows


def summarize(rs):
    n = len(rs)
    if not n:
        return None
    return {
        "n": n,
        "pass": sum(r["pass"] for r in rs),
        "rate": round(100 * sum(r["pass"] for r in rs) / n, 1),
        "rewrites": sum(r["rewrites"] for r in rs),
        "cardRefusals": sum(r["cardRefusals"] for r in rs),
        "toolErrors": sum(r["toolErrors"] for r in rs),
        "first50": pct([r["firstTextMs"] for r in rs], 0.5),
        "first90": pct([r["firstTextMs"] for r in rs], 0.9),
        "total50": pct([r["totalMs"] for r in rs], 0.5),
        "total90": pct([r["totalMs"] for r in rs], 0.9),
        "outTok": round(statistics.mean(r["tokens"]["output"] for r in rs)),
        "cost": round(sum(r["cost"] for r in rs), 4),
        "costPer": round(sum(r["cost"] for r in rs) / n, 5),
    }


arms = {name: load(name, root) for name, root in (a.split("=", 1) for a in args)}
# --common：只比每个臂都跑过的用例（修后对照只跑了子集时用）
if "--common" in sys.argv:
    common = set.intersection(*({r["caseId"] for r in rs} for rs in arms.values()))
    arms = {n: [r for r in rs if r["caseId"] in common] for n, rs in arms.items()}
# 每个用例的 Jev 判定（三个臂所有运行里判出来的值取多数；全超时记 timeout）
votes = defaultdict(lambda: defaultdict(int))
for rs in arms.values():
    for r in rs:
        if r["route"] in ("deep", "normal", "fast"):
            votes[r["caseId"]][r["route"]] += 1
for rs in arms.values():
    for r in rs:
        v = votes.get(r["caseId"])
        r["routeCase"] = max(v.items(), key=lambda x: x[1])[0] if v else "timeout"
        r["deepClass"] = r["group"] in ("RD 路由 deep 标注集", "T-* 对比点评（deep）", "ML-card（deep）") or r["caseId"] in ("O1-xhs", "O2-member", "D1-meta-pack")
res = {"byGroup": {}, "byRoute": {}, "byRouteCase": {}, "byClass": {}, "paired": {}, "total": {}, "fails": {}}
print("按标注分两类（deep = RD / T-* / ML-card / 标 deep 的三条搭建；其余 = 能力 1/2/3/8/11 与 ML-* 的其余用例）")
print("| 类 | 臂 | n | 通过 | 成功率 | 重写 | 卡片退回 | 工具出错 | 首字P50 | 首字P90 | 总P50 | 总P90 | 平均输出tok | 成本$ |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for cls in ("deep", "其余"):
    for name, rs in arms.items():
        s = summarize([r for r in rs if r["deepClass"] == (cls == "deep")])
        if not s:
            continue
        res["byClass"].setdefault(cls, {})[name] = s
        print(f"| {cls} | {name} | {s['n']} | {s['pass']} | {s['rate']}% | {s['rewrites']} | {s['cardRefusals']} | {s['toolErrors']} | {s['first50']} | {s['first90']} | {s['total50']} | {s['total90']} | {s['outTok']} | {s['cost']} |")
print("\n按用例的 Jev route 多数判定（WP21 接入后真正会升档的是 deep 这一行）")
print("| route | 臂 | n | 通过 | 成功率 | 重写 | 卡片退回 | 首字P50 | 总P50 | 总P90 | 成本$ |")
print("|---|---|---|---|---|---|---|---|---|---|---|")
for rv in ("deep", "normal", "fast", "timeout"):
    for name, rs in arms.items():
        s = summarize([r for r in rs if r["routeCase"] == rv])
        if not s:
            continue
        res["byRouteCase"].setdefault(rv, {})[name] = s
        print(f"| {rv} | {name} | {s['n']} | {s['pass']} | {s['rate']}% | {s['rewrites']} | {s['cardRefusals']} | {s['first50']} | {s['total50']} | {s['total90']} | {s['cost']} |")
print()
groups = sorted({r["group"] for rs in arms.values() for r in rs})
cols = "n 通过 成功率 重写 卡片退回 工具出错 首字P50 首字P90 总P50 总P90 平均输出tok 成本$".split()
print("| 组 | 臂 | " + " | ".join(cols) + " |")
print("|" + "---|" * (len(cols) + 2))
for g in groups + ["合计"]:
    for name, rs in arms.items():
        s = summarize([r for r in rs if g == "合计" or r["group"] == g])
        if not s:
            continue
        res["byGroup"].setdefault(g, {})[name] = s
        print(f"| {g} | {name} | {s['n']} | {s['pass']} | {s['rate']}% | {s['rewrites']} | {s['cardRefusals']} | {s['toolErrors']} | {s['first50']} | {s['first90']} | {s['total50']} | {s['total90']} | {s['outTok']} | {s['cost']} |")

print("\n按 Jev route 判定（只看 shadow 记录的值；timeout = 500ms 预算内没出结果）")
print("| route | 臂 | n | 通过 | 成功率 | 重写 | 卡片退回 | 首字P50 | 总P50 | 总P90 | 成本$ |")
print("|---|---|---|---|---|---|---|---|---|---|---|")
for rv in sorted({r["route"] for rs in arms.values() for r in rs}):
    for name, rs in arms.items():
        s = summarize([r for r in rs if r["route"] == rv])
        if not s:
            continue
        res["byRoute"].setdefault(rv, {})[name] = s
        print(f"| {rv} | {name} | {s['n']} | {s['pass']} | {s['rate']}% | {s['rewrites']} | {s['cardRefusals']} | {s['first50']} | {s['total50']} | {s['total90']} | {s['cost']} |")

# 逐用例配对：每个臂对 off，用例在两边都跑过的，比通过次数
if "off" in arms:
    base = defaultdict(list)
    for r in arms["off"]:
        base[r["caseId"]].append(r)
    for name, rs in arms.items():
        if name == "off":
            continue
        mine = defaultdict(list)
        for r in rs:
            mine[r["caseId"]].append(r)
        better, worse, same = [], [], 0
        for c, xs in mine.items():
            if c not in base:
                continue
            # 比通过率（两边跑的轮数可以不同）
            a, b = sum(r["pass"] for r in base[c]) / len(base[c]), sum(r["pass"] for r in xs) / len(xs)
            if b > a:
                better.append(c)
            elif b < a:
                worse.append(c)
            else:
                same += 1
        res["paired"][name] = {"better": better, "worse": worse, "same": same}
        print(f"\n配对 {name} 对 off：{name} 通过更多 {len(better)} 个用例 {better}；更少 {len(worse)} 个 {worse}；持平 {same}")

for name, rs in arms.items():
    eff = defaultdict(int)
    waits = [r["effortWait"] for r in rs if r.get("effortWait") is not None]
    for r in rs:
        eff[r["effort"]] += 1
    if any(k != "无" for k in eff):
        res.setdefault("effort", {})[name] = {"levels": dict(eff), "wait50": pct(waits, 0.5), "wait90": pct(waits, 0.9)}
        print(f"\n{name} 实际档位（kumi.run.effort；无 = 代答的运行或不自动）：{dict(eff)}；等 route P50 {pct(waits, 0.5)} ms、P90 {pct(waits, 0.9)} ms")

for name, rs in arms.items():
    fl = defaultdict(int)
    for r in rs:
        for t in r.get("failTypes", []):
            fl[t] += 1
    res["fails"][name] = dict(sorted(fl.items(), key=lambda x: -x[1]))
    print(f"\n{name} 失败种类：", res["fails"][name])
if out_json:
    json.dump(res, open(out_json, "w"), ensure_ascii=False, indent=1)
