#!/bin/zsh
# 前后对照：基线（main a63e01ee，/tmp/fix-r15-latency/base）与修后（工作分支）各跑 SCEN 的 N 次；两侧同时跑（各自进程、各自假平台）
OUT=/tmp/fix-r15-latency/bench-out
mkdir -p $OUT
export TSX_DISABLE_CACHE=1
FIX=/Users/nathan/Downloads/pi-agent-studio-local/.claude/worktrees/agent-abddaa2764fbf9f5e
BASE=/tmp/fix-r15-latency/base
run() {
  local side=$1 W=$2
  for i in ${=RUNS:-1 2 3}; do
    for s in ${=SCENS:-first conv}; do
      (cd $W && W=$W SCEN=$s node --import tsx $FIX/docs/product-review/r15-latency/bench.mts > $OUT/$side-$s-$i.txt 2>&1)
      echo "$side $s $i $(grep -o '"totalSec": [0-9.]*' $OUT/$side-$s-$i.txt)"
    done
  done
}
run base $BASE &
run fix $FIX &
wait
