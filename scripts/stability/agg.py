#!/usr/bin/env python3 -I
# 汇总 /tmp/stab/runs.jsonl：每项能力 × 模型的成功率、P50/P95、失败类型
import json, sys, collections
import os
CAP = {1: "问数", 2: "新建场景本体", 3: "接入数据", 4: "记忆", 5: "确认卡", 6: "插话与取消", 7: "中断恢复", 8: "意图", 9: "三语", 10: "长会话", 11: "多场景选择", 13: "多语言（回答语言）"}
rows = [json.loads(l) for l in open(os.environ.get("STAB_ROOT", "/tmp/stab") + "/runs.jsonl")]
rows = [r for r in rows if r.get("tag") not in ("smoke", "A0-discard")]
def pct(xs, p):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return None
    k = min(len(xs) - 1, int(round((len(xs) - 1) * p)))
    return xs[k]
def s(ms): return "—" if ms is None else f"{ms/1000:.1f}s"
out = []
out.append("| 能力 | 模型 | 通过/次数 | 成功率 | 首字 P50 / P95 | 总耗时 P50 / P95 | 未命中缓存输入（合计） |")
out.append("|---|---|---|---|---|---|---|")
tot = collections.Counter()
for cap in sorted(CAP):
    for m in ("ds", "sonnet"):
        g = [r for r in rows if r["cap"] == cap and r["model"] == m]
        if not g: continue
        ok = sum(r["pass"] for r in g)
        tin = sum(r["tokens"]["input"] for r in g)
        tot[m] += tin
        out.append(f"| {cap} {CAP[cap]} | {'deepseek' if m=='ds' else 'sonnet'} | {ok}/{len(g)} | {ok/len(g)*100:.0f}% | {s(pct([r['firstTextMs'] for r in g],.5))} / {s(pct([r['firstTextMs'] for r in g],.95))} | {s(pct([r['totalMs'] for r in g],.5))} / {s(pct([r['totalMs'] for r in g],.95))} | {tin:,} |")
out.append("")
out.append(f"未命中缓存输入合计：deepseek {tot['ds']:,}，sonnet {tot['sonnet']:,}")
out.append("")
out.append("### 按用例")
out.append("| 用例 | 能力 | deepseek | sonnet | 失败类型（次数） |")
out.append("|---|---|---|---|---|")
for cid in dict.fromkeys(r["caseId"] for r in rows):
    g = [r for r in rows if r["caseId"] == cid]
    f = collections.Counter(t for r in g for t in r["failTypes"])
    def rate(m):
        x = [r for r in g if r["model"] == m]
        return f"{sum(r['pass'] for r in x)}/{len(x)}" if x else "—"
    out.append(f"| {cid} | {g[0]['cap']} | {rate('ds')} | {rate('sonnet')} | {'、'.join(f'{k}×{v}' for k,v in f.most_common())} |")
print("\n".join(out))
if "--fails" in sys.argv:
    print("\n### 失败明细")
    for r in rows:
        if r["pass"]: continue
        print(f"- {r['caseId']}#{r['repeat']} {r['model']} 会话 {r['sessionId']}：{r['reason'][:400]}")
