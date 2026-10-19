#!/bin/zsh
# r14-ui-text 加跑：ML-pause / ML-rank × 14 种非中文写法 × 2 次，三侧同时（独立假平台与副本）。结果 $OUT/<side>-r9.jsonl
OUT=${OUT:-/tmp/r14ui-stab}
export TSX_DISABLE_CACHE=1
CASES=""
for m in ML-pause ML-rank; do for l in en ja ko es de fr pt-BR th vi id zh-en ja-en ko-en es-en; do CASES="$CASES,$m@$l"; done; done
CASES=${CASES#,}
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-f-$1"
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-f.log" 2>&1) || { echo "$name 准备失败"; return; }
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 2 --tag "$name-focus" --cases "$CASES" > "$OUT/$name-focus.log" 2>&1)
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
