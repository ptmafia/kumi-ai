/**
 * 每个会话当前在构建的第几步（update_build_progress 记下，进程内）：ask_user 修补搭建模式的提问表单时，
 * 模型没写 x-kumi-step 就用它（第 1 步定范围的题不要求数字）。多实例时别的实例没有记录，退回不推断。
 */
const MAX = 1000;
const steps = new Map<string, number>();

export function noteBuildStep(sessionId: string, step: number): void {
  steps.delete(sessionId);
  steps.set(sessionId, step);
  if (steps.size > MAX) steps.delete(steps.keys().next().value!);
}

export const buildStepOf = (sessionId: string): number | undefined => steps.get(sessionId);
