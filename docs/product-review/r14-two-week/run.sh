#!/bin/zsh
# r14 两周逐日对比稳定性对照：三侧同时跑（基线 main、A/A = main + load_skill 说明末尾一个空格、修后 fix/r14-two-week；stab/ 是合入 main 4f86754a 后的一组，stab-c0e018bd/、stab-6b1b568c/ 是合并前），
# 各用独立假平台与独立副本（scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。
# 不碰 3008、不读 .env。用法：SIDES="base:/tmp/r14tw-base:47931 aa:/tmp/r14tw-aa:47932 branch:<worktree>:47933" ROUNDS="1 2 3" zsh run.sh
# 每轮：--caps 1（能力 1）+ --cases T-weekpair,T-daypair,T-weekdiff,T-weektotal,ML-card@es,ML-card@de,ML-card@ko
SIDES=${SIDES:?}
ROUNDS=${ROUNDS:-"1 2 3"}
OUT=${OUT:-/tmp/r14tw-stab}
CASES=${CASES:-T-weekpair,T-daypair,T-weekdiff,T-weektotal,ML-card@es,ML-card@de,ML-card@ko}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$W" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
    sleep 5
  fi
  for r in ${=ROUNDS}; do
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --caps 1 > "$OUT/$name-r${r}A.log" 2>&1)
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases "$CASES" > "$OUT/$name-r${r}B.log" 2>&1)
    mv "$ROOT/runs.jsonl" "$OUT/$name-r$r.jsonl" 2>/dev/null
    echo "$name 第 $r 轮完成 $(date +%H:%M)"
  done
  rm -rf "$ROOT"
}
for s in ${=SIDES}; do
  IFS=: read -r n w p <<< "$s"
  side "$n" "$w" "$p" &
done
wait
echo "完成：$OUT"
