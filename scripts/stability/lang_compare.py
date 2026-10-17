#!/usr/bin/env python3 -I
# 多语言问数（能力 13，早期记录是能力 11；fix/reply-language）的对照表：python3 -I lang_compare.py <基线 runs.jsonl> <修后 runs.jsonl>
#  - 每种写法：回答语言对的次数、数字（排名）对的次数、两样都对的次数，基线与修后并排
#  - 失败类型：「回答语言不对」「数字不对」「排名不对」以外的（卡死、运行失败、实现细节外露……）单列
import json, sys, collections

LANGS = ["es", "de", "fr", "pt", "vi", "id", "ko", "th", "zh-en", "ja-en"]
APPROVE = ["en", "es", "de", "ko", "ja"]
NAME = {"en": "英语", "ja": "日语", "es": "西语", "de": "德语", "fr": "法语", "pt": "葡语", "vi": "越南语", "id": "印尼语", "ko": "韩语（含品牌名）", "th": "泰语", "zh-en": "中英混写", "ja-en": "日英混写"}
LANG_FAIL = "回答语言不对"
NUM_FAIL = {"数字不对", "排名不对"}

def load(p):
    return [r for r in (json.loads(l) for l in open(p)) if r.get("cap") in (11, 13) and str(r.get("caseId", "")).startswith("ML-")]
APPROVE_FAIL = {"写操作没出确认卡", "批准后写入次数不对"}

def stat(rows):
    n = len(rows)
    lang = sum(LANG_FAIL not in r["failTypes"] for r in rows)
    num = sum(not (NUM_FAIL & set(r["failTypes"])) for r in rows)
    ok = sum(r["pass"] for r in rows)
    other = collections.Counter(t for r in rows for t in r["failTypes"] if t != LANG_FAIL and t not in NUM_FAIL)
    return n, lang, num, ok, other

base, after = load(sys.argv[1]), load(sys.argv[2])
f = lambda a, n: f"{a}/{n}" if n else "—"
print("| 写法 | 回答语言对 基线 → 修后 | 数字 / 排名对 基线 → 修后 | 全部通过 基线 → 修后 | 修后其它失败 |")
print("|---|---|---|---|---|")
tot = {"b": [0, 0, 0, 0], "a": [0, 0, 0, 0]}
for l in LANGS:
    b = stat([r for r in base if r["caseId"].endswith("-" + l) and not r["caseId"].startswith("ML-approve-")])
    a = stat([r for r in after if r["caseId"].endswith("-" + l) and not r["caseId"].startswith("ML-approve-")])
    for k, s in (("b", b), ("a", a)):
        for i in range(4): tot[k][i] += s[i]
    other = "、".join(f"{t}×{c}" for t, c in a[4].items()) or ""
    print(f"| {NAME[l]} | {f(b[1], b[0])} → {f(a[1], a[0])} | {f(b[2], b[0])} → {f(a[2], a[0])} | {f(b[3], b[0])} → {f(a[3], a[0])} | {other} |")
b, a = tot["b"], tot["a"]
print(f"| **合计** | **{f(b[1], b[0])} → {f(a[1], a[0])}** | **{f(b[2], b[0])} → {f(a[2], a[0])}** | **{f(b[3], b[0])} → {f(a[3], a[0])}** | |")

ba = [r for r in base if r["caseId"].startswith("ML-approve-")]
aa = [r for r in after if r["caseId"].startswith("ML-approve-")]
if ba or aa:
    print("\n确认卡批准后的回答（ML-approve-*）")
    print("| 写法 | 批准后回答语言对 基线 → 修后 | 出卡且写入 1 次 基线 → 修后 | 全部通过 基线 → 修后 |")
    print("|---|---|---|---|")
    for l in APPROVE:
        b = [r for r in ba if r["caseId"] == "ML-approve-" + l]; a = [r for r in aa if r["caseId"] == "ML-approve-" + l]
        cell = lambda rows, k: f(sum(k(r) for r in rows), len(rows))
        lk = lambda r: LANG_FAIL not in r["failTypes"]
        wk = lambda r: not (APPROVE_FAIL & set(r["failTypes"]))
        pk = lambda r: r["pass"]
        print(f"| {NAME[l]} | {cell(b, lk)} → {cell(a, lk)} | {cell(b, wk)} → {cell(a, wk)} | {cell(b, pk)} → {cell(a, pk)} |")
