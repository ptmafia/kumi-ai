# 应用即扩展 · 阶段 3（应用工具后端）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 应用声明的工具能被 Agent 调用：工具代码作为用户 Worker 的模块跑在 Workers for Platforms 上，只接受 Studio 签名调用、出网受白名单限制，并能用短期令牌回调 Studio 的能力清单。

**Spec:** `docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md` §8（含 2026-10-06 实测后的调整）

## Global Constraints
- 阶段 1、2 的约束仍然有效。
- 签名密钥 `CF_DISPATCH_SECRET`（Studio .env）= 分发 Worker 的 `STUDIO_DISPATCH_SECRET`；`STUDIO_PUBLIC_URL` 可选。
- 工具名 `^[a-z][a-z0-9_]{0,39}$`，每个应用 ≤ 20 个；network 是精确主机名，≤ 20 个。
- 写入类工具（effect:"write"）一律需审批。
- 结果 ≤ 256 KB；超时 `APP_TOOL_TIMEOUT_MS` 默认 30 s。

## Review Focus
1. 浏览器直接请求 `/__studio/tools/x`（无签名 / 签名错 / 过期 / 伪造 x-studio-verified）→ 403。
2. 工具代码 fetch 白名单外的主机 → 被 outbound 拦下（真实环境验证）。
3. 应用令牌只能调用它所属应用、所属用户、签发时的权限；过期后 401。
4. 撤销对某 Agent 的工具授权后，下次运行不再出现该工具。
5. 商店快照带上 tools.js，商店应用的工具同样可用。

### Task 1: manifest 的 tools / network
### Task 2: 应用令牌（app_tokens 表、签发、/api/apps/:ref/invoke 接受 Bearer app_…、脱敏）
### Task 3: 打包与分发（bundle 带 /.studio/tools.js、包装器 worker.js、分发 Worker 验签 + outbound、outbound Worker、初始化脚本、本地「边缘」测试环境：真实分发 Worker + 包装器 + tools.js 在 Node 里执行）
### Task 4: Studio 侧调用（签名请求、harness 工具编译、审批、toolAgents 接口）
### Task 5: 界面（授权页列工具、权限对话框里「给 Agent 用的工具」）
### Task 6: 技能说明与模板、真实验收（cloudflared 隧道提供 STUDIO_PUBLIC_URL）、文档、合并
