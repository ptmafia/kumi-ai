#!/bin/zsh
# r15 回答类修复的稳定性对照：三侧同时跑（基线 main a63e01ee、A/A = main + load_skill 说明末尾一个空格、修后 fix/r15-answers），
# 各用独立假平台（启动前先确认端口空闲）与独立副本（scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。
# 三侧用同一份用例脚本（本分支的 scripts/stability/cases.mjs、fake.mjs 复制到另两侧：ML-upload 加回答语言与第二轮、
# ML-rank / ML-card 加「列名是中文」、新用例 T-zero-list 与假平台场景 zerowide）。不碰 3008、不读 .env。
# 用法：SIDES="base:<wt>:47951 aa:<wt>:47952 branch:<wt>:47953" ROUNDS="1 2" zsh run.sh
#   A：--caps 1,3,4（能力 1 问数、3 上传建模、4 记忆——记忆定义的提示改了措辞）
#   B：--cases 两周对比（T-weekpair、T-daypair、T-claims-*）、ML-upload@zh-ko、ML-card@*、ML-rank-*
#   C：假平台打开 zerowide 场景，--cases T-zero-list，跑完 /__ctl/refresh 复原
SIDES=${SIDES:?}
ROUNDS=${ROUNDS:-"1 2"}
OUT=${OUT:-/tmp/fix-r15-answers-stab}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
B_CASES="T-weekpair,T-daypair,T-claims-roas,T-claims-spend,ML-upload@zh-ko,ML-card@es,ML-card@de,ML-card@ko,ML-rank-es,ML-rank-de,ML-rank-fr,ML-rank-pt,ML-rank-vi,ML-rank-id,ML-rank-ko,ML-rank-th,ML-rank-zh-en,ML-rank-ja-en"
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  if lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then echo "$name：端口 $PORT 已被占用，不跑"; return; fi
  (cd "$W" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
  sleep 8
  local F="http://127.0.0.1:$PORT"
  for r in ${=ROUNDS}; do
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="$F" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="$F" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --caps 1,3,4 > "$OUT/$name-r${r}A.log" 2>&1)
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="$F" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases "$B_CASES" > "$OUT/$name-r${r}B.log" 2>&1)
    curl -s "$F/__ctl/scenario?name=zerowide" > "$OUT/$name-scenario-$r.json"
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="$F" node --import tsx scripts/stability/stab.mjs --model ds --repeats 3 --tag "$name-r$r" --cases T-zero-list > "$OUT/$name-r${r}C.log" 2>&1)
    curl -s "$F/__ctl/refresh" > /dev/null
    mv "$ROOT/runs.jsonl" "$OUT/$name-r$r.jsonl" 2>/dev/null
    echo "$name 第 $r 轮完成 $(date +%H:%M)"
  done
  rm -rf "$ROOT"
  # 停掉这一侧自己起的假平台：只停监听这个端口、工作目录就是这一侧的那个进程
  local pid=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | head -1)
  if [[ -n "$pid" && "$(lsof -a -p $pid -d cwd -Fn | grep '^n' | sed 's/^n//')" == "$(cd "$W" && pwd -P)" ]]; then kill "$pid"; fi
}
for s in ${=SIDES}; do
  IFS=: read -r n w p <<< "$s"
  side "$n" "$w" "$p" &
done
wait
echo "完成：$OUT"
