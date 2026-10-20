#!/bin/zsh
# pg 全量：测试文件按序号分 4 组，每组各用一个独立库（kumi_r15lat_g1..4），组内串行
cd /Users/nathan/Downloads/pi-agent-studio-local/.claude/worktrees/agent-abddaa2764fbf9f5e
export TSX_DISABLE_CACHE=1
files=(tests/*.test.ts)
for g in 1 2 3 4; do
  grp=()
  for ((i = g; i <= ${#files}; i += 4)); do grp+=(${files[$i]}); done
  (TEST_DB=pg DB_SMOKE=1 TEST_PG_URL="postgres://postgres:postgres@127.0.0.1:5433/kumi_r15lat_g$g" node --import tsx --test --test-concurrency=1 $grp > /tmp/fix-r15-latency/pg-$g.log 2>&1; echo "组 $g 结束 $?") &
done
wait
grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/fix-r15-latency/pg-*.log
