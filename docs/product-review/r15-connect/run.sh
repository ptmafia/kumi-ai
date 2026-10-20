#!/bin/zsh
# r15「连接 Meta」稳定性对照：三侧同时跑（基线 main a63e01ee、A/A = main + load_skill 说明末尾一个空格、修后 fix/r15-connect），
# 各用独立假平台与独立副本（scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。
# 三侧用同一份用例脚本（本分支的 scripts/stability/cases.mjs，含新加的 T-connect-history / ML-connect-history@es/@ko）。不碰 3008、不读 .env。
# 用法：SIDES="base:<dir>:47951 aa:<dir>:47952 branch:<dir>:47953" ROUNDS="1 2" zsh run.sh
# 每轮：A = --caps 1,3（能力 1 问数、能力 3 套数据包搭场景）；B = 往期对话相关 × 3 次（T-connect-history、ML-connect-history@es/@ko、ML-retr-hit/miss@es/@ko）
SIDES=${SIDES:?}
ROUNDS=${ROUNDS:-"1 2"}
OUT=${OUT:-/tmp/fix-r15-connect-stab}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
CASES_B="T-connect-history,ML-connect-history@es,ML-connect-history@ko,ML-retr-hit@es,ML-retr-hit@ko,ML-retr-miss@es,ML-retr-miss@ko"
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$W" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
    sleep 5
  fi
  for r in ${=ROUNDS}; do
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --caps 1,3 > "$OUT/$name-r${r}A.log" 2>&1)
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 3 --tag "$name-r$r" --cases "$CASES_B" > "$OUT/$name-r${r}B.log" 2>&1)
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
