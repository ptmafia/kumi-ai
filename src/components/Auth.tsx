import { useState } from "react";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Field, Submit } from "./common";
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
      <section className="auth-story">
        <div className="brand">
          <span className="brandmark">π</span>
          <div>
            Pi Studio<small>AGENT WORKSPACE</small>
          </div>
        </div>
        <div className="auth-copy">
          <span className="auth-eyebrow">BUILD. CONNECT. RUN.</span>
          <h1>
            把业务能力
            <br />
            交给你的 Agent。
          </h1>
          <p>
            从一句职责描述开始，连接技能、工具与记忆，
            <br />
            在每一次对话里完成真正的工作。
          </p>
          <div className="auth-features">
            <span>Agent Skills</span>
            <span>MCP</span>
            <span>Pi Core</span>
          </div>
        </div>
        <p className="auth-foot">本地运行 · 数据自主保存 · 工作空间隔离</p>
      </section>
      <section className="auth-form">
        <div className="auth-box">
          <div className="mobile-brand brandmark">π</div>
          <span className="tag blue">本地工作台</span>
          <h2>{setup ? "创建你的初始账户" : "欢迎回来"}</h2>
          <p className="muted">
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
                setError((e as Error).message);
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
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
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
