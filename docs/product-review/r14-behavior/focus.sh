#!/bin/zsh
# r14 加跑：记忆（ML-mem* 7 例）、中文问韩语客户表（ML-upload@zh-ko）、日语排名（ML-rank@ja、ML-rank@ja-en）× 3 次，三侧同时（独立假平台与副本）。
# 结果 $OUT/<side>-r9.jsonl。用法同 run.sh（SIDES=…）
OUT=${OUT:-/tmp/r14-stab}
export TSX_DISABLE_CACHE=1
CASES="ML-memdef@es,ML-memdef@ko,ML-memunit@es,ML-memunit@ko,ML-memsecret@es,ML-memsecret@ko,ML-memnum@es,ML-upload@zh-ko,ML-rank@ja,ML-rank@ja-en"
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-f-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$W" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake-f.log" 2>&1 &)
    sleep 5
  fi
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-f.log" 2>&1) || { echo "$name 准备失败"; return; }
  (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 3 --tag "$name-focus" --cases "$CASES" > "$OUT/$name-focus.log" 2>&1)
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
