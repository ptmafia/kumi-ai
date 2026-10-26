// 「等你处理」（决策台）：shared/decisions.ts、server/decisions/、src/features/decisions/
const dict: Record<string, string> = {
  "decisions::确认": "Confirmation",
  "decisions::提问": "Question",
  "decisions::自动规则准备好的动作": "Action prepared by a rule",
  "decisions::评审": "Review",
  "decisions::成员请你开通": "Access request",
  "decisions::学到的团队说法": "Team knowledge to confirm",
  "decisions::建议补上": "Suggested addition",
  "decisions::停了的自动化": "Stopped automation",
  "decisions::口径还没认证": "Uncertified metric",
  "decisions::本体里要人看的变化": "Ontology change to review",
  "decisions::先放着，到时候再出现": "Set aside — it will come back later",
  "decisions::撤销": "Undo",
  "decisions::先不": "Not now",
  "这件事已经处理过了，或者已经不需要你定了": "This has already been handled, or no longer needs your decision.",
  "这件事正在处理，稍等一下": "This is being handled — one moment.",
  "这部分暂时取不到，稍后再试": "This part can't be loaded right now. Try again shortly.",
  "先写一句再提交": "Write a short note before submitting.",
  "找不到这次处理记录": "Couldn't find that decision.",
  "已经撤回过了": "Already undone.",
  "这一步不能撤回": "This step can't be undone.",
};
export default dict;
