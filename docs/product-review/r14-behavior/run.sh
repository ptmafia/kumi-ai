#!/bin/zsh
# r14 行为类 P1 稳定性对照：三侧同时跑（基线 main 0df39c9e、A/A = main + load_skill 说明末尾一个空格、修后 fix/r14-behavior），
# 各用独立假平台与独立副本（scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。
# 三侧用同一份用例脚本（scripts/stability/cases.mjs，含新加的 ML-upload@zh-ko）。不碰 3008、不读 .env。
# 用法：SIDES="base:<wt>:47921 aa:<wt>:47922 branch:<wt>:47923" ROUNDS="1 2" zsh run.sh
# 用例：--caps 1,3,4,12,13（能力 1、上传建模、记忆、ML-* 15 种写法含 ML-upload、多语言问数 / 确认卡）
#      + --cases T-dup,T-week,T-color,T-handle（两张卡、两列挂反、同名几件的逐行核对，改动涉及的卡片核对）
SIDES=${SIDES:?}
ROUNDS=${ROUNDS:-"1 2"}
OUT=${OUT:-/tmp/r14-stab}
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
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --caps 1,3,4,12,13 > "$OUT/$name-r${r}A.log" 2>&1)
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases T-dup,T-week,T-color,T-handle > "$OUT/$name-r${r}B.log" 2>&1)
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
