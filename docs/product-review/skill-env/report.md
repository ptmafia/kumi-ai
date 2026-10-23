# 技能脚本环境变量

分支 feat/skill-env（HEAD 07c20c8d），已合入 main。截图 `shots/`（1440 / 390），走查脚本 `walk.mts`，真实模型记录 `real-*.jsonl`。

## 设计

- 声明：SKILL.md `metadata: { env: "OPENAI_API_KEY, SERPAPI_KEY" }`（字符串，符合 Agent Skills 规范 metadata 值为字符串）。名字 `^[A-Z_][A-Z0-9_]*$`，禁止系统变量（PATH / HOME / LD_* / NODE_OPTIONS / SKILL_NAME 等），最多 20 个。skill-creator 说明与 `validate_skill.py` 同步。
- 存储：`skill_env_values`（加密）、`skill_env_consents`；工作空间共用 + 个人，个人优先（参考 GitHub / Vercel）。接口 `GET /skills/:id/env` 只回是否已设置、谁、何时；`PUT` / `DELETE /skills/:id/env/:name`。
- 权限：共用值仅所有者可写删（与系统集成全空间凭据一致）；成员以上可写自己的；查看者不可；只能登录用户在界面操作；审计只记变量名与范围。
- 注入：只在执行声明了这些变量的技能的 `run_skill_script` 时放进 `/env/exec` 的 env；bash、其他技能、模型拿不到。输出交给模型前遮掉，值加入 `collectWorkspaceSecrets` 统一打码。
- 确认：首次带一组变量执行强制确认（Solo、免确认名单也不跳过），卡上写明变量名与「脚本可以访问外网」；按「技能内容摘要 + 变量名」按人记住，技能改了再问。
- 缺变量：不执行、不出卡，工具结果带结构化下一步 `skill_env`，回答下面「「X」需要环境变量 …」+「填写」就地打开抽屉，填好变「继续」。
- 给模型的说明：声明了变量的技能只能用 run_skill_script 执行、bash 读不到、不要让用户把值发在对话里；加载前不出注定失败的确认卡。

## 测试

`tests/skill-env.test.ts` 10 项（解析、加密不回明文、权限、个人优先、只注入给声明的技能、首次确认与记住、缺变量下一步、打码、说明、端到端）。真实模型（DeepSeek）：基线 2 次脚本拿不到 Key、用户无处可填；修后 4/4 走 run_skill_script、缺变量引导填写、填好一张确认卡、脚本拿到变量、记录无明文。I-ex-skill 基线 / 修后各 2 次通过。

## 边界

- 脚本拿到值后自行外传不在保护范围内（沙箱能上外网），因此首次需人确认；写进 `docs/SANDBOX.md`。
- 技能改版去掉某变量后旧值留库但不再注入，仍在打码清单。
- 原有小问题（未改）：上传技能的详情抽屉标题显示由标识转出的名字，列表显示正文标题。
