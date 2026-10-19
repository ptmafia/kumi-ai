#!/bin/zsh
# r14 加跑 2：ML-pause × 14 种非中文写法 × 3 次（修后 ML-pause 回答语言不对 4/30、基线 1/30，加跑看是不是噪声），三侧同时。结果 $OUT/<side>-r8.jsonl
OUT=${OUT:-/tmp/r14-stab}
export TSX_DISABLE_CACHE=1
CASES=""; for l in en ja ko es de fr pt-BR th vi id zh-en ja-en ko-en es-en; do CASES="$CASES,ML-pause@$l"; done; CASES=${CASES#,}
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-p-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$W" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake-p.log" 2>&1 &)
    sleep 5
  fi
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-p.log" 2>&1) || { echo "$name 准备失败"; return; }
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 3 --tag "$name-pause" --cases "$CASES" > "$OUT/$name-pause.log" 2>&1)
  mv "$ROOT/runs.jsonl" "$OUT/$name-r8.jsonl" 2>/dev/null
  rm -rf "$ROOT"
  echo "$name ML-pause 加跑完成 $(date +%H:%M)"
}
for s in ${=SIDES}; do
  IFS=: read -r n w p <<< "$s"
  side "$n" "$w" "$p" &
done
wait
echo "完成"
