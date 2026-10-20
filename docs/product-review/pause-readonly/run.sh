#!/bin/zsh
# pause-readonly 稳定性对照：三侧同时跑（基线 main fc859644、A/A = 基线 + load_skill 说明末尾一个空格、修后 fix/pause-readonly），
# 各用独立假平台与独立副本（scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。
# 用例脚本统一用修后分支的 scripts/stability（S，与基线相同），被测服务按 STAB_W 指到各侧。不碰 3008、不读 .env。
# 正式轮（ROUNDS，每轮每个用例 1 次）：能力 5（W1/W2/W3、TD-pause）、T-rank-pause、RO-pause（只读集成，fix/pause-readonly 新增）、ML-pause@15 种写法；
# 加跑轮（FOCUS_REPEATS > 0）：T-rank-pause 再跑 FOCUS_REPEATS 次。
SIDES=${SIDES:?}
S=${S:?}
ROUNDS=${ROUNDS:-"1 2"}
FOCUS_REPEATS=${FOCUS_REPEATS:-0}
OUT=${OUT:-/tmp/fix-pause-readonly-stab}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
# ONLY_ML=1：只跑 ML-pause@15 种写法（r15-actions 为 ML-pause 的语言偏差加跑）
if [ -n "$ONLY_ML" ]; then CASES=""; else CASES="W1-pause-approve,W2-pause-reject,W3-budget-approve,TD-pause,T-rank-pause,RO-pause"; fi
for l in zh en ja ko es de fr pt-BR th vi id zh-en ja-en ko-en es-en; do CASES="$CASES,ML-pause@$l"; done
CASES=${CASES#,}
# ONLY_RO=1：只跑 RO-pause（正式轮里 RO-pause 的取集成写法有误、作废后单独补跑；REPEATS 次 / 轮）
if [ -n "$ONLY_RO" ]; then CASES="RO-pause"; fi
REPEATS=${REPEATS:-1}
one() {
  local name=$1 W=$2 PORT=$3 ROOT=$4 r=$5 cases=$6 reps=$7
  curl -s "http://127.0.0.1:$PORT/__ctl/refresh" > /dev/null
  (cd "$S" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; return; }
  (cd "$S" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats $reps --tag "$name-r$r" --cases "$cases" > "$OUT/$name-r$r.log" 2>&1)
  mv "$ROOT/runs.jsonl" "$OUT/$name-r$r.jsonl" 2>/dev/null
  echo "$name 第 $r 轮完成 $(date +%H:%M)"
}
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  # 端口已被占用（可能是别的会话的假平台）就不跑：每侧必须用自己新起的假平台
  if lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then echo "$name 端口 $PORT 已被占用，不跑"; return; fi
  (cd "$S" && WT="$W" FAKE_PORT=$PORT nohup node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
  sleep 8
  for r in ${=ROUNDS}; do one "$name" "$W" "$PORT" "$ROOT" "$r" "$CASES" "$REPEATS"; done
  if [ "$FOCUS_REPEATS" -gt 0 ]; then one "$name" "$W" "$PORT" "$ROOT" f T-rank-pause "$FOCUS_REPEATS"; fi
  rm -rf "$ROOT"
}
for s in ${=SIDES}; do
  IFS=: read -r n w p <<< "$s"
  side "$n" "$w" "$p" &
done
wait
echo "完成：$OUT"
