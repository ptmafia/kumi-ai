# Skill 脚本执行服务

本项目可连接你自己的隔离执行服务；它没有内置宿主机脚本执行器，也没有附带 Docker 沙箱实现。只读指令型、参考资料型 Skills 不需要执行服务。

## 设置

在「模型与设置」的执行服务设置中填写完整 POST 地址和可选 Bearer Token。若服务在本机运行，先在 `.env` 开启确切主机的内网白名单，再重启 Pi Studio。

例如服务地址 `http://127.0.0.1:4318/execute`，配合：

```dotenv
ALLOW_PRIVATE_INTEGRATIONS=true
PRIVATE_INTEGRATION_HOSTS=127.0.0.1
```

这不会启动 4318 端口的服务；你需要先提供实现下方接口的执行服务。

## 协议

Agent 必须先 load_skill，随后才可请求 run_skill_script，且 path 必须位于该 Skill 的 scripts/ 目录。用户在会话中批准后，Pi Studio 向配置地址发送：

```json
{
  "executionId": "act_唯一操作ID",
  "skill": "campaign-analysis",
  "path": "scripts/analyze.py",
  "args": ["--period", "7d"],
  "files": [
    { "path": "SKILL.md", "base64": "文件的Base64内容" },
    { "path": "scripts/analyze.py", "base64": "文件的Base64内容" }
  ]
}
```

Header 为 Content-Type: application/json；有密钥时附带 Authorization: Bearer。请求只携带当前已授权技能包，不含宿主机目录、模型密钥或其他工作空间数据。

执行服务返回 2xx 文本或 JSON 即作为工具结果；非 2xx 作为失败。建议返回：

```json
{
  "exitCode": 0,
  "stdout": "分析结果",
  "stderr": "",
  "artifacts": []
}
```

当前请求正文限制为 2 MB（含 Base64 膨胀），因此可执行包上限低于上传包上限。结果上限为 120 KB；连接最长 60 秒且受到 Agent 整体超时与取消信号控制。返回的 artifacts 仅是 JSON 元数据，本项目尚未实现执行产物下载接口。

## 执行服务的职责

服务必须验证自己的认证；独立校验所有文件路径；在临时隔离目录或容器内运行；配置 CPU、内存、时间、文件和输出限制；默认隔离网络与凭证；不要挂载宿主机业务目录。基于 executionId 实现去重，并允许查询不确定的执行结果。HTTP 请求取消本身不能保证远端进程已经停止，应由执行服务负责超时和清理。

Skill 的 compatibility 和依赖声明不会在本项目中自动安装。执行服务需提供确定的 Python、Node 或其他运行环境。带有脚本的 Skill 不能被解释为已经获得访问广告平台或其他业务系统的权限。
