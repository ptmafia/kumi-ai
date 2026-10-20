#!/bin/zsh
# 泛化验证（fix/generalize-check）：留出集 + 回归，各侧同时跑、各用独立假平台（启动前确认端口空闲）与独立副本
# （scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。不碰 3008、不读 .env。
# 用例脚本统一用本分支的 scripts/stability（S），被测服务按 STAB_W 指到各侧：
#   base   = main fc859644（提示里还有取自测试的例子）
#   aa     = base + load_skill 说明末尾一个空格（A/A，量噪声）
#   branch = fix/generalize-check（例子换成中性写法）
#   pre    = 0df39c9e（r14 之前的 main，只跑留出集：看 r14 / r15 的修复在没见过的问法上有没有用）
# 每轮：A 留出集（暂停 8、两期对比 4、上传人名 4）→ B 回归（REG=1 的侧）→ C 假平台 holdout 场景下的留出集排名 10 个，跑完 /__ctl/refresh 复原。
# 用法：S=<本分支 worktree> SIDES="base:<wt>:<port>:1 aa:<wt>:<port>:1 branch:<wt>:<port>:1 pre:<wt>:<port>:0" ROUNDS="1 2 3" zsh run.sh
SIDES=${SIDES:?}
S=${S:?}
ROUNDS=${ROUNDS:-"1 2 3"}
OUT=${OUT:-/tmp/fix-generalize-check/stab}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
A_CASES="H-pause@zh-1,H-pause@zh-2,H-pause@zh-3,H-pause@en,H-pause@es,H-pause@ja,H-pause@ko,H-pause@de,H-pair@zh-week,H-pair@zh-month,H-pair@en-week,H-pair@ja-month,H-upload@zh-ja,H-upload@zh-th,H-upload@zh-ar,H-upload@zh-vi"
# 回归：r14 / r15 的原用例与这次改到的说明涉及的用例（问数、排名、两周对比、暂停确认、上传名字、混写语言）
B_CASES="Q1-today,Q2-7days,Q3-rank,Q4-group,Q5-ambiguous,Q6-missing,W1-pause-approve,W2-pause-reject,W3-budget-approve,TD-pause,T-rank-pause,T-weekpair,T-claims-roas,T-claims-spend,ML-upload@zh-ko,ML-rank-es,ML-rank-de,ML-rank-ko,ML-rank-zh-en,ML-rank-ja-en,ML-spend-zh-en,ML-spend-ja-en,ML-pause@zh,ML-pause@en,ML-pause@ja,ML-pause@ko,ML-pause@es,ML-pause@de"
C_CASES="H-rank-zero@zh,H-rank-zero@en,H-rank-zero@ja,H-rank-zero@ko,H-rank-zero@es,H-rank-cpa@zh,H-rank-cpa@en,H-rank-cpa@ja,H-rank-cpa@ko,H-rank-cpa@es"
stab() { # name W PORT ROOT tag cases log
  (cd "$S" && STAB_ROOT="$4" STAB_W="$2" STAB_FAKE_URL="http://127.0.0.1:$3" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$5" --cases "$6" > "$7" 2>&1)
}
side() {
  local name=$1 W=$2 PORT=$3 REG=$4 ROOT="$OUT/root-$1"
  if lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then echo "$name：端口 $PORT 已被占用，不跑"; return; fi
  (cd "$S" && WT="$W" FAKE_PORT=$PORT nohup node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
  sleep 8
  local F="http://127.0.0.1:$PORT"
  for r in ${=ROUNDS}; do
    curl -s "$F/__ctl/refresh" > /dev/null
    (cd "$S" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="$F" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    stab "$name" "$W" "$PORT" "$ROOT" "$name-r$r" "$A_CASES" "$OUT/$name-r${r}A.log"
    [ "$REG" = 1 ] && stab "$name" "$W" "$PORT" "$ROOT" "$name-r$r" "$B_CASES" "$OUT/$name-r${r}B.log"
    curl -s "$F/__ctl/scenario?name=holdout" > "$OUT/$name-scenario-$r.json"
    stab "$name" "$W" "$PORT" "$ROOT" "$name-r$r" "$C_CASES" "$OUT/$name-r${r}C.log"
    curl -s "$F/__ctl/refresh" > /dev/null
    mv "$ROOT/runs.jsonl" "$OUT/$name-r$r.jsonl" 2>/dev/null
    echo "$name 第 $r 轮完成 $(date +%H:%M)"
  done
  rm -rf "$ROOT"
  # 停掉这一侧自己起的假平台：只停监听这个端口、工作目录是 S 的那个进程
  local pid=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | head -1)
  if [[ -n "$pid" && "$(lsof -a -p $pid -d cwd -Fn | grep '^n' | sed 's/^n//')" == "$(cd "$S" && pwd -P)" ]]; then kill "$pid"; fi
}
for s in ${=SIDES}; do
  IFS=: read -r n w p reg <<< "$s"
  side "$n" "$w" "$p" "$reg" &
done
wait
echo "完成：$OUT"
