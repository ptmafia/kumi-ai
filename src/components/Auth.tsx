import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Field, Submit, Notice } from "./common";
import { post } from "@/api";
export default function Auth({
  setup,
  done,
}: {
  setup: boolean;
  done: () => void;
}) {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <main className="auth-page">
      {/* 深色故事面板：设计稿要求深色底（--primary，PT bg-strong token）配反白文字，
          用项目已对齐 PT token 的语义 utility 实现
          （bg-primary/text-primary-foreground = --primary/--primary-foreground，
          见 style.css :root），不硬编码色值。这是原生 <section>，不受「库组件不吃观感
          className」限制。 */}
      <section className="auth-story bg-primary text-primary-foreground">
        <div className="brand">
          <span className="brandmark">π</span>
          <div>
            Pi Studio
            <small className="text-primary-foreground/60">
              AGENT WORKSPACE
            </small>
          </div>
        </div>
        <div className="auth-copy">
          <span className="auth-eyebrow text-xs font-semibold tracking-[0.2em] text-primary-foreground/60">
            BUILD. CONNECT. RUN.
          </span>
          <h1 className="text-3xl font-semibold">
            把业务能力
            <br />
            交给你的 Agent。
          </h1>
          <p className="text-primary-foreground/70">
            从一句职责描述开始，连接技能、工具与记忆，
            <br />
            在每一次对话里完成真正的工作。
          </p>
          <div className="auth-features">
            <span className="rounded-full border border-primary-foreground/20 bg-primary-foreground/10 text-xs font-medium">
              Agent Skills
            </span>
            <span className="rounded-full border border-primary-foreground/20 bg-primary-foreground/10 text-xs font-medium">
              MCP
            </span>
            <span className="rounded-full border border-primary-foreground/20 bg-primary-foreground/10 text-xs font-medium">
              Pi Core
            </span>
          </div>
        </div>
        <p className="auth-foot text-primary-foreground/50">
          本地运行 · 数据自主保存 · 工作空间隔离
        </p>
      </section>
      <section className="auth-form">
        <div className="auth-box">
          <div className="mobile-brand brandmark">π</div>
          <Badge variant="information">本地工作台</Badge>
          <h2>{setup ? "创建你的初始账户" : "欢迎回来"}</h2>
          <p className="text-muted-foreground">
            {setup
              ? "这个账户将成为第一个工作空间的所有者。"
              : "登录后继续构建和运行你的 Agent。"}
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              try {
                await post("/auth/" + (setup ? "setup" : "login"), {
                  name,
                  email,
                  password,
                });
                done();
              } catch (e) {
                // 服务端消息本身已经说明原因（如「邮箱或密码不正确」「登录尝试过于
                // 频繁，请稍后重试」），这里只补一句「下一步该做什么」，不堆砌空话。
                const reason = (e as Error).message;
                setError(
                  setup
                    ? `创建账户失败：${reason}，请检查填写内容后重试。`
                    : `登录失败：${reason}，请确认邮箱与密码后重试。`,
                );
              } finally {
                setBusy(false);
              }
            }}
            className="form-section"
          >
            {setup && (
              <Field label="怎么称呼你">
                <Input
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={60}
                  placeholder="你的名字"
                />
              </Field>
            )}
            <Field label="邮箱">
              <Input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="you@company.com"
              />
            </Field>
            <Field
              label="密码"
              help={
                setup ? "至少 10 个字符，仅用于登录本地工作台。" : undefined
              }
            >
              <Input
                type="password"
                autoComplete={setup ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={setup ? 10 : 1}
                maxLength={128}
                placeholder={setup ? "设置登录密码" : "输入密码"}
              />
            </Field>
            {error && <Notice variant="destructive">{error}</Notice>}
            <Submit
              busy={busy}
              label={setup ? "创建账户并进入" : "登录工作台"}
            />
          </form>
          <div className="auth-note">
            <ShieldCheck size={15} />
            密码加密校验，模型密钥独立加密保存。
          </div>
        </div>
      </section>
    </main>
  );
}
