#!/bin/zsh
# r15-connect 加跑：往期摘要里写着「用户选择接入、确认卡超时待重新提交」时问没接的抖音（T-connect-history、ML-connect-history@es/@ko）
# 与不造摘要的对照（*-nohistory）× 4 次，三侧同时（独立假平台与副本）。结果 $OUT/<side>-r9.jsonl。用法同 run.sh（SIDES=…）
OUT=${OUT:-/tmp/fix-r15-connect-stab}
export TSX_DISABLE_CACHE=1
CASES="T-connect-history,ML-connect-history@es,ML-connect-history@ko,T-connect-nohistory,ML-connect-nohistory@es,ML-connect-nohistory@ko"
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-f-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$W" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake-f.log" 2>&1 &)
    sleep 5
  fi
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-f.log" 2>&1) || { echo "$name 准备失败"; return; }
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 4 --tag "$name-focus" --cases "$CASES" > "$OUT/$name-focus.log" 2>&1)
  mv "$ROOT/runs.jsonl" "$OUT/$name-r9.jsonl" 2>/dev/null
  rm -rf "$ROOT"
  echo "$name 加跑完成 $(date +%H:%M)"
}
for s in ${=SIDES}; do
  IFS=: read -r n w p <<< "$s"
  side "$n" "$w" "$p" &
done
wait
echo "完成"
