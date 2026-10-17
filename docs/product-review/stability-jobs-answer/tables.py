"""稳定性对照的 Markdown 表：python3 -I tables.py base.jsonl after.jsonl"""
import json, re, statistics, sys
from collections import defaultdict

SOURCE = re.compile(r"实时查询|截至\s*\d|口径\s*v\d|v\d\s*·|· 实时 ·|只含 Meta|平台数据可能还在更新|本体\s*v\d|オントロジー\s*v\d|ontology v\d|基準\s*v\d|basis v\d")
INSTR = re.compile(r"用户要(?:看|的话|最新|全部)[^。！？\n]{0,12}(?:时|的话)|用户(?:问的是|说的是|没说|没指定)|(?:用|写|按)\s*sample\s*[:：=]|\bsample\s*[:：=]\s*[\"“]?all|\bsample\.say\b|回答里(?:用一句话说明|说明一句|必须写)|(?:回答|正文)里不要写|结尾给出下一步|正文不用再提|弹(?:出)?(?:一张)?确认卡")
BASES = ["ROAS", "转化价值", "转化数", "单次转化成本", "花费"]
CAPS = {1: "1 问数", 2: "2 从零搭场景", 3: "3 套数据包搭场景", 8: "8 意图"}


def load(p, skip_at=None):
    rows = [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()]
    return [r for r in rows if not (skip_at and r["at"] in skip_at)]


def rate(rs):
    n = len(rs)
    p = sum(1 for r in rs if r["pass"])
    return f"{p}/{n}（{p / n:.0%}）" if n else "—"


def names_bad(reply):
    return any(len(set(re.findall(re.escape(b) + r"（(平台口径|平台自报)）", reply))) >= 2 for b in BASES)


base = load(sys.argv[1], set(sys.argv[3:]))
after = load(sys.argv[2])
print("| 能力 | 基线 | 修后 |")
print("|---|---|---|")
for c, name in CAPS.items():
    b = [r for r in base if r["cap"] == c and "trig" not in (r.get("tag") or "")]
    a = [r for r in after if r["cap"] == c and "trig" not in (r.get("tag") or "")]
    print(f"| {name} | {rate(b)} | {rate(a)} |")
bt = [r for r in base if "trig" in (r.get("tag") or "")]
at = [r for r in after if "trig" in (r.get("tag") or "")]
print(f"| 触发用例（T-rank-zero、S-*） | {rate(bt)} | {rate(at)} |")
ball = [r for r in base]
aall = [r for r in after]
print(f"| 合计 | {rate(ball)} | {rate(aall)} |")
print()
print("| 用例 | 能力 | 基线 | 修后 | 总耗时 P50 基线 → 修后 |")
print("|---|---|---|---|---|")
cases = sorted({r["caseId"] for r in base + after}, key=lambda k: (min(r["cap"] for r in base + after if r["caseId"] == k), k))
for k in cases:
    b = [r for r in base if r["caseId"] == k]
    a = [r for r in after if r["caseId"] == k]
    cap = (b or a)[0]["cap"]
    t = lambda rs: f"{statistics.median([r['totalMs'] for r in rs]) / 1000:.1f}s" if rs else "—"
    print(f"| {k} | {cap} | {rate(b)} | {rate(a)} | {t(b)} → {t(a)} |")
print()
print("| 回答文字（runs 里每条回答的前 700 字） | 基线 | 修后 |")
print("|---|---|---|")
for label, fn in [
    ("念来源 / 口径版本 / 取数时间（「截至…实时查询」「平台口径 v1」「公共本体 v13」「只含 Meta」等）", lambda r: bool(SOURCE.search(r.get("reply") or ""))),
    ("给模型的说明漏进回答（「用户要看时…」「弹确认卡」等）", lambda r: bool(INSTR.search(r.get("reply") or ""))),
    ("同一指标两种括注叫法（「（平台口径）」和「（平台自报）」同时出现）", lambda r: names_bad(r.get("reply") or "")),
    ("出现「平台自报」", lambda r: "平台自报" in (r.get("reply") or "")),
]:
    print(f"| {label} | {sum(1 for r in base if fn(r))}/{len(base)} | {sum(1 for r in after if fn(r))}/{len(after)} |")
print(f"| 「平台口径」出现次数（合计） | {sum((r.get('reply') or '').count('平台口径') for r in base)} | {sum((r.get('reply') or '').count('平台口径') for r in after)} |")
