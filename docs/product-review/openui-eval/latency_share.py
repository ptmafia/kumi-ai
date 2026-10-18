# 从 WP5 稳定性原始记录（第 11–13 轮）看首张卡片耗时与输出 token 的分布。
# 用法：python3 -I docs/product-review/openui-eval/latency_share.py docs/product-review/stability-lang-wp5/r1[1-3]-*.jsonl
import collections
import json
import statistics as st
import sys

rows = []
for path in sys.argv[1:]:
    with open(path, encoding="utf-8") as f:
        for line in f:
            rows.append(json.loads(line))

by = collections.defaultdict(list)
for r in rows:
    tools = r.get("tools") or []
    if r.get("firstCardMs") and any(t.startswith("show_card") for t in tools):
        by[r["caseId"]].append(r)

print("| 用例 | n | 首张卡片 P50 ms | 总耗时 P50 ms | 输出 token P50 | 工具调用数 P50 | show_card 次数 P50 |")
print("|---|---:|---:|---:|---:|---:|---:|")
all_fc, all_out, all_sc = [], [], []
for k, v in sorted(by.items()):
    fc = [x["firstCardMs"] for x in v]
    out = [x["tokens"]["output"] for x in v]
    sc = [sum(1 for t in x["tools"] if t.startswith("show_card")) for x in v]
    all_fc += fc
    all_out += out
    all_sc += sc
    print(f"| {k} | {len(v)} | {int(st.median(fc))} | {int(st.median([x['totalMs'] for x in v]))} | {int(st.median(out))} | {st.median([len(x['tools']) for x in v])} | {st.median(sc)} |")
print(f"| 合计 | {len(all_fc)} | {int(st.median(all_fc))} | — | {int(st.median(all_out))} | — | {st.median(all_sc)} |")
