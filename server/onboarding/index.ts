// 对话式上手的登记（server/onboarding/service.ts）：加载即登记，server/api.ts 导入一次。
//   - 运行结束：记第一次提问；上手会话里等着的那次运行（建「今天」规则、试一个、上传表格）结束就往下走；
//   - 成员离开：删掉他的那一行。
import { onRunFinished } from "../engine/run-hooks";
import { registerMemberRemoved } from "../ontology/owners.ts";
import { forgetOnboarding, onRunDone } from "./service.ts";

onRunFinished(async (e) => onRunDone(e));
registerMemberRemoved(async (ctx, userId) => forgetOnboarding(ctx.workspaceId, userId));
